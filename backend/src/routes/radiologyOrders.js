/**
 * Radiology Orders & Imaging Workflow Routes
 * Covers the complete Radiology Technician + Radiologist + Requesting Doctor lifecycle:
 *   1. Doctor places imaging request -> notifies Radiology Technicians
 *   2. Radiology Technician verifies patient identity (QR / two-identifier)
 *   3. Radiology Technician schedules examination when necessary (date/time/room)
 *   4. Radiology Technician performs imaging procedure & uploads/stores images
 *   5. Radiology Technician records technical exam details & submits to Radiologist
 *   6. Radiologist reviews images & exam details, prepares & verifies diagnostic report
 *   7. Verified report & images delivered to requesting Doctor & Patient Portal
 */
const express = require('express');
const router = express.Router();
const multer = require('multer');
const pool = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const socketService = require('../services/socketService');
const { notifyRoles, notifyUsers, notifyPatientUser, resolvePatientSummary } = require('../services/notificationService');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }, // 15MB max per medical image
  fileFilter: (req, file, cb) => {
    const allowedMimes = [
      'image/png',
      'image/jpeg',
      'image/jpg',
      'image/webp',
      'image/bmp',
      'application/dicom',
      'application/octet-stream'
    ];
    const ext = (file.originalname || '').toLowerCase();
    const hasAllowedExt = /\.(png|jpe?g|webp|bmp|dcm|dicom)$/i.test(ext);
    if (allowedMimes.includes(file.mimetype) || hasAllowedExt) {
      return cb(null, true);
    }
    cb(new Error('Unsupported imaging file format. Allowed: PNG, JPG, WebP, BMP, DICOM (.dcm).'));
  }
});

const ALLOWED_IMAGE_UPLOAD_ROLES = ['radiology_technician', 'admin', 'super_admin'];
const VIEW_ROLES = ['doctor', 'radiology_technician', 'nurse', 'admin', 'super_admin', 'hospital_manager', 'patient'];

function inferModality(studyType = '') {
  const s = String(studyType).toLowerCase();
  if (s.includes('mri')) return 'MRI';
  if (s.includes('ct')) return 'CT';
  if (s.includes('ultrasound') || s.includes('sonogram') || s.includes('echo')) return 'Ultrasound';
  if (s.includes('mammo')) return 'Mammography';
  if (s.includes('fluoro')) return 'Fluoroscopy';
  if (s.includes('x-ray') || s.includes('xray') || s.includes('radiograph')) return 'X-Ray';
  return 'X-Ray';
}

async function logRadiologyHistory(clientOrPool, orderId, fromStatus, toStatus, userId, notes = null) {
  try {
    await clientOrPool.query(
      `INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
       VALUES ('radiology_order', $1, $2, $3, $4, $5)`,
      [orderId, fromStatus || null, toStatus, userId || null, notes]
    );
  } catch (err) {
    // Non-fatal if workflow_status_history isn't present in an isolated mock
    console.warn('Radiology workflow history warning:', err.message);
  }
}

// ── GET /api/radiology-orders/stats — Dashboard KPI summary ──────────────────
router.get(
  '/stats',
  authenticate,
  authorize('doctor', 'radiology_technician', 'admin', 'super_admin', 'hospital_manager'),
  async (req, res) => {
    try {
      const [statsRes, imgRes] = await Promise.all([
        pool.query(`
          SELECT
            COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status IN ('ordered', 'identity_verified'))::int AS ordered,
            COUNT(*) FILTER (WHERE status = 'scheduled')::int AS scheduled,
            COUNT(*) FILTER (WHERE status IN ('in_progress', 'images_uploaded'))::int AS in_progress,
            COUNT(*) FILTER (WHERE status IN ('submitted_for_interpretation', 'under_review'))::int AS awaiting_radiologist,
            COUNT(*) FILTER (WHERE status = 'completed')::int AS completed,
            COUNT(*) FILTER (WHERE priority IN ('urgent', 'stat') AND status NOT IN ('completed', 'cancelled'))::int AS urgent_pending,
            COUNT(*) FILTER (WHERE DATE(scheduled_at) = CURRENT_DATE AND status = 'scheduled')::int AS today_scheduled
          FROM radiology_orders
        `),
        pool.query(`SELECT COUNT(*)::int AS total_images FROM radiology_images`)
      ]);

      res.json({
        success: true,
        data: {
          ...statsRes.rows[0],
          total_images: imgRes.rows[0]?.total_images || 0
        }
      });
    } catch (err) {
      console.error('Error fetching radiology stats:', err);
      res.status(500).json({ success: false, message: 'Server error' });
    }
  }
);

// ── GET /api/radiology-orders — List radiology orders ────────────────────────
router.get('/', authenticate, authorize(...VIEW_ROLES), async (req, res) => {
  try {
    const { patient_id, encounter_id, status, modality, priority, scheduled_date, search, scope } = req.query;
    let where = 'WHERE 1=1';
    const params = [];
    let idx = 1;

    if (req.user.role === 'patient') {
      const patRes = await pool.query('SELECT id FROM patients WHERE user_id = $1 LIMIT 1', [req.user.id]);
      if (!patRes.rows.length) {
        return res.json({ success: true, data: { orders: [] } });
      }
      where += ` AND ro.patient_id = $${idx++}`;
      params.push(patRes.rows[0].id);
    } else if (req.user.role === 'doctor' && !patient_id && !encounter_id && scope !== 'all') {
      const doc = await pool.query('SELECT id FROM doctors WHERE user_id = $1 LIMIT 1', [req.user.id]);
      if (doc.rows.length) {
        where += ` AND ro.doctor_id = $${idx++}`;
        params.push(doc.rows[0].id);
      }
    }

    if (patient_id && req.user.role !== 'patient') {
      if (!/^\d+$/.test(String(patient_id))) {
        return res.status(400).json({ success: false, message: 'Invalid patient_id parameter' });
      }
      where += ` AND ro.patient_id = $${idx++}`;
      params.push(Number(patient_id));
    }
    if (encounter_id) {
      if (!/^\d+$/.test(String(encounter_id))) {
        return res.status(400).json({ success: false, message: 'Invalid encounter_id parameter' });
      }
      where += ` AND ro.encounter_id = $${idx++}`;
      params.push(Number(encounter_id));
    }
    if (status) {
      const statuses = String(status).split(',').map(s => s.trim()).filter(Boolean);
      if (statuses.length === 1) {
        where += ` AND ro.status = $${idx++}`;
        params.push(statuses[0]);
      } else if (statuses.length > 1) {
        where += ` AND ro.status = ANY($${idx++}::varchar[])`;
        params.push(statuses);
      }
    }
    if (modality) {
      where += ` AND LOWER(COALESCE(ro.modality, '')) = LOWER($${idx++})`;
      params.push(modality);
    }
    if (priority) {
      where += ` AND LOWER(ro.priority) = LOWER($${idx++})`;
      params.push(priority);
    }
    if (scheduled_date) {
      where += ` AND DATE(ro.scheduled_at) = $${idx++}::date`;
      params.push(scheduled_date);
    }
    if (search) {
      where += ` AND (
        p.first_name || ' ' || p.last_name ILIKE $${idx}
        OR ro.study_type ILIKE $${idx}
        OR COALESCE(ro.body_part, '') ILIKE $${idx}
        OR COALESCE(ro.accession_number, '') ILIKE $${idx}
        OR ('AKEH-PAT-' || p.id::text) ILIKE $${idx}
      )`;
      params.push(`%${search.trim()}%`);
      idx++;
    }

    const result = await pool.query(`
      SELECT ro.*,
             p.first_name || ' ' || p.last_name AS patient_name,
             COALESCE(p.temporary_mrn, 'AKEH-PAT-' || p.id::text) AS patient_mrn,
             p.date_of_birth AS patient_dob,
             p.gender AS patient_gender,
             p.phone AS patient_phone,
             p.blood_type AS patient_blood_type,
             p.allergies AS patient_allergies,
             pe.encounter_type,
             (LOWER(COALESCE(pe.encounter_type, '')) = 'emergency' OR LOWER(COALESCE(ro.priority, 'routine')) = 'stat') AS is_emergency,
             d.first_name || ' ' || d.last_name AS doctor_name,
             d.specialization AS doctor_specialization,
             COALESCE(NULLIF(TRIM(COALESCE(tech.first_name,'') || ' ' || COALESCE(tech.last_name,'')), ''), tech.email) AS technician_name,
             COALESCE(NULLIF(TRIM(COALESCE(rad.first_name,'') || ' ' || COALESCE(rad.last_name,'')), ''), rad.email) AS radiologist_name,
             COALESCE(NULLIF(TRIM(COALESCE(perf.first_name,'') || ' ' || COALESCE(perf.last_name,'')), ''), perf.email) AS performed_by_name,
             perf.email AS performed_by_email,
             COALESCE(img.image_count, 0)::int AS image_count,
             inv.status AS invoice_status
      FROM radiology_orders ro
      JOIN patients p ON p.id = ro.patient_id
      LEFT JOIN patient_encounters pe ON pe.id = ro.encounter_id
      LEFT JOIN doctors d ON d.id = ro.doctor_id
      LEFT JOIN users tech ON tech.id = ro.technician_id
      LEFT JOIN users rad ON rad.id = ro.radiologist_id
      LEFT JOIN users perf ON perf.id = ro.performed_by
      LEFT JOIN (
        SELECT radiology_order_id, COUNT(*) AS image_count
        FROM radiology_images
        GROUP BY radiology_order_id
      ) img ON img.radiology_order_id = ro.id
      LEFT JOIN LATERAL (
        SELECT i.status
        FROM invoice_items ii
        JOIN invoices i ON i.id = ii.invoice_id
        WHERE ii.source_type = 'radiology_order' AND ii.source_id = ro.id
        LIMIT 1
      ) inv ON true
      ${where}
      ORDER BY
        CASE ro.priority WHEN 'stat' THEN 1 WHEN 'urgent' THEN 2 ELSE 3 END,
        ro.created_at DESC
    `, params);

    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data: { orders: result.rows } });
  } catch (err) {
    console.error('Error listing radiology orders:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── GET /api/radiology-orders/:id — Single radiology order with images ───────
router.get('/:id', authenticate, authorize(...VIEW_ROLES), async (req, res) => {
  try {
    if (!/^\d+$/.test(String(req.params.id))) {
      return res.status(400).json({ success: false, message: 'Invalid radiology order ID' });
    }
    const orderRes = await pool.query(`
      SELECT ro.*,
             p.first_name || ' ' || p.last_name AS patient_name,
             COALESCE(p.temporary_mrn, 'AKEH-PAT-' || p.id::text) AS patient_mrn,
             p.date_of_birth AS patient_dob,
             p.gender AS patient_gender,
             p.phone AS patient_phone,
             p.blood_type AS patient_blood_type,
             p.allergies AS patient_allergies,
             pe.encounter_type,
             (LOWER(COALESCE(pe.encounter_type, '')) = 'emergency' OR LOWER(COALESCE(ro.priority, 'routine')) = 'stat') AS is_emergency,
             p.user_id AS patient_user_id,
             d.first_name || ' ' || d.last_name AS doctor_name,
             d.specialization AS doctor_specialization,
             COALESCE(NULLIF(TRIM(COALESCE(tech.first_name,'') || ' ' || COALESCE(tech.last_name,'')), ''), tech.email) AS technician_name,
             COALESCE(NULLIF(TRIM(COALESCE(rad.first_name,'') || ' ' || COALESCE(rad.last_name,'')), ''), rad.email) AS radiologist_name,
             COALESCE(NULLIF(TRIM(COALESCE(ver.first_name,'') || ' ' || COALESCE(ver.last_name,'')), ''), ver.email) AS verifier_name
      FROM radiology_orders ro
      JOIN patients p ON p.id = ro.patient_id
      LEFT JOIN patient_encounters pe ON pe.id = ro.encounter_id
      LEFT JOIN doctors d ON d.id = ro.doctor_id
      LEFT JOIN users tech ON tech.id = ro.technician_id
      LEFT JOIN users rad ON rad.id = ro.radiologist_id
      LEFT JOIN users ver ON ver.id = ro.verified_by
      WHERE ro.id = $1
    `, [req.params.id]);

    if (!orderRes.rows.length) {
      return res.status(404).json({ success: false, message: 'Radiology order not found' });
    }

    const order = orderRes.rows[0];
    if (req.user.role === 'patient' && Number(order.patient_user_id) !== Number(req.user.id)) {
      return res.status(403).json({ success: false, message: 'Forbidden - Access denied' });
    }

    const [imagesRes, historyRes] = await Promise.all([
      pool.query(`
        SELECT ri.id, ri.radiology_order_id, ri.patient_id, ri.file_name, ri.mime_type,
               ri.file_size, ri.modality, ri.body_part, ri.view_position,
               ri.series_number, ri.instance_number, ri.notes, ri.ai_analysis, ri.created_at,
               COALESCE(NULLIF(TRIM(COALESCE(u.first_name,'') || ' ' || COALESCE(u.last_name,'')), ''), u.email) AS uploaded_by_name
        FROM radiology_images ri
        LEFT JOIN users u ON u.id = ri.uploaded_by
        WHERE ri.radiology_order_id = $1
        ORDER BY ri.series_number ASC, ri.instance_number ASC, ri.created_at ASC
      `, [req.params.id]),
      pool.query(`
        SELECT wsh.*, u.email AS changed_by_email,
               COALESCE(NULLIF(TRIM(COALESCE(u.first_name,'') || ' ' || COALESCE(u.last_name,'')), ''), u.email) AS changed_by_name
        FROM workflow_status_history wsh
        LEFT JOIN users u ON u.id = wsh.changed_by
        WHERE wsh.entity_type = 'radiology_order' AND wsh.entity_id = $1
        ORDER BY wsh.created_at ASC
      `, [req.params.id]).catch(() => ({ rows: [] }))
    ]);

    const images = imagesRes.rows.map((img) => ({
      ...img,
      url: `/api/radiology-orders/${order.id}/images/${img.id}`
    }));

    res.set('Cache-Control', 'no-store');
    res.json({
      success: true,
      data: {
        order,
        images,
        history: historyRes.rows
      }
    });
  } catch (err) {
    console.error('Error fetching radiology order:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── POST /api/radiology-orders — Doctor creates imaging request (auto-bills) ─
router.post('/', authenticate, authorize('doctor', 'admin', 'super_admin'), async (req, res) => {
  try {
    const {
      patient_id,
      encounter_id,
      study_type,
      modality,
      body_part,
      clinical_indication,
      priority,
      notes,
      scheduled_at
    } = req.body;

    if (!patient_id || !study_type) {
      return res.status(400).json({ success: false, message: 'patient_id and study_type are required' });
    }

    let doctorId = req.body.doctor_id;
    if (req.user.role === 'doctor') {
      const doc = await pool.query('SELECT id FROM doctors WHERE user_id = $1', [req.user.id]);
      doctorId = doc.rows[0]?.id;
    }
    if (!doctorId) {
      const fallbackDoc = await pool.query('SELECT id FROM doctors ORDER BY id ASC LIMIT 1');
      doctorId = fallbackDoc.rows[0]?.id;
    }

    const resolvedModality = modality || inferModality(study_type);
    const initialStatus = scheduled_at ? 'scheduled' : 'ordered';
    let resolvedPriority = priority || 'routine';
    if (encounter_id && (!priority || String(priority).toLowerCase() === 'routine')) {
      const encTypeRes = await pool.query(`SELECT encounter_type FROM patient_encounters WHERE id = $1`, [encounter_id]).catch(() => ({ rows: [] }));
      if (String(encTypeRes.rows?.[0]?.encounter_type || '').toLowerCase() === 'emergency') {
        resolvedPriority = 'stat';
      }
    }

    const result = await pool.query(
      `INSERT INTO radiology_orders
         (patient_id, encounter_id, doctor_id, study_type, modality, body_part,
          clinical_indication, priority, notes, scheduled_at, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [
        patient_id,
        encounter_id || null,
        doctorId,
        study_type,
        resolvedModality,
        body_part || null,
        clinical_indication || null,
        resolvedPriority,
        notes || null,
        scheduled_at || null,
        initialStatus
      ]
    );

    let order = result.rows[0];
    const accessionNumber = `RAD-${new Date().getFullYear()}-${String(order.id).padStart(5, '0')}`;
    const updatedAcc = await pool.query(
      `UPDATE radiology_orders SET accession_number = $1 WHERE id = $2 RETURNING *`,
      [accessionNumber, order.id]
    ).catch(() => null);
    if (updatedAcc?.rows?.[0]) order = updatedAcc.rows[0];

    await logRadiologyHistory(pool, order.id, null, initialStatus, req.user.id, `Imaging requested: ${study_type}`);

    // Update encounter status (keep 'in_consultation' when patient has an active inpatient admission)
    if (encounter_id) {
      await pool.query(
        `UPDATE patient_encounters SET status = 'services_ordered', updated_at = NOW()
         WHERE id = $1
           AND LOWER(status) = 'in_consultation'
           AND NOT EXISTS (
             SELECT 1 FROM admissions a
             WHERE (a.encounter_id = patient_encounters.id OR a.patient_id = patient_encounters.patient_id)
               AND LOWER(COALESCE(a.status, '')) IN ('requested', 'bed_assigned', 'admitted')
           )`,
        [encounter_id]
      );
    }

    // Notify Radiology Technicians
    resolvePatientSummary(patient_id).then((pat) => {
      try {
        socketService.emitToRole('radiology_technician', 'new-radiology-order', {
          order,
          patientId: patient_id,
          patientName: pat.name,
          studyType: study_type,
          modality: resolvedModality,
          priority: priority || 'routine',
          timestamp: new Date().toISOString()
        });
      } catch (_) {}

      notifyRoles({
        roles: ['radiology_technician'],
        patientId: patient_id,
        type: ['stat', 'urgent'].includes(String(resolvedPriority).toLowerCase()) ? 'alert' : 'lab_result',
        title: String(resolvedPriority).toLowerCase() === 'stat' ? 'EMERGENCY / STAT Radiology Request' : 'New Radiology Imaging Request',
        message: `${study_type}${body_part ? ` (${body_part})` : ''} ordered for ${pat.name} — Priority: ${String(resolvedPriority).toUpperCase()}.`,
        metadata: { radiology_order_id: order.id, accession_number: accessionNumber, is_radiology: true, priority: resolvedPriority },
        excludeUserId: req.user.id
      }).catch(() => {});
    }).catch(() => {});

    res.status(201).json({
      success: true,
      data: { order }
    });
  } catch (err) {
    console.error('Error creating radiology order:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── POST /api/radiology-orders/:id/verify-patient — Verify patient identity ──
router.post(
  '/:id/verify-patient',
  authenticate,
  authorize('radiology_technician', 'admin', 'super_admin'),
  async (req, res) => {
    try {
      const { verification_method = 'two_identifier', verified_patient_id, qr_token, notes } = req.body;
      const existing = await pool.query('SELECT * FROM radiology_orders WHERE id = $1', [req.params.id]);
      if (!existing.rows.length) {
        return res.status(404).json({ success: false, message: 'Radiology order not found' });
      }
      const order = existing.rows[0];

      if (verified_patient_id && Number(verified_patient_id) !== Number(order.patient_id)) {
        return res.status(409).json({
          success: false,
          code: 'PATIENT_IDENTITY_MISMATCH',
          message: `Patient identity mismatch! Order belongs to Patient #${order.patient_id}, but scanned/selected Patient #${verified_patient_id}.`
        });
      }

      if (qr_token) {
        const qrRes = await pool.query(
          `SELECT patient_id FROM patient_qr_identities WHERE token = $1 AND is_active = true LIMIT 1`,
          [qr_token]
        ).catch(() => ({ rows: [] }));
        if (qrRes.rows.length && Number(qrRes.rows[0].patient_id) !== Number(order.patient_id)) {
          return res.status(409).json({
            success: false,
            code: 'QR_IDENTITY_MISMATCH',
            message: 'Scanned wristband QR belongs to a different patient.'
          });
        }
      }

      const nextStatus = order.status === 'ordered' ? 'identity_verified' : order.status;
      const updated = await pool.query(
        `UPDATE radiology_orders SET
           patient_verified = true,
           patient_verified_by = $1,
           patient_verified_at = NOW(),
           verification_method = $2,
           status = $3,
           updated_at = NOW()
         WHERE id = $4 RETURNING *`,
        [req.user.id, verification_method, nextStatus, req.params.id]
      );

      await logRadiologyHistory(
        pool,
        order.id,
        order.status,
        nextStatus,
        req.user.id,
        `Patient identity verified via ${verification_method}${notes ? `: ${notes}` : ''}`
      );

      res.json({
        success: true,
        message: 'Patient identity verified successfully',
        data: { order: updated.rows[0] }
      });
    } catch (err) {
      console.error('Error verifying radiology patient:', err);
      res.status(500).json({ success: false, message: 'Server error' });
    }
  }
);

// ── PUT /api/radiology-orders/:id/schedule — Schedule imaging exam ───────────
router.put(
  '/:id/schedule',
  authenticate,
  authorize('radiology_technician', 'admin', 'super_admin'),
  async (req, res) => {
    try {
      const { scheduled_at, imaging_room, modality, scheduling_notes } = req.body;
      if (!scheduled_at) {
        return res.status(400).json({ success: false, message: 'scheduled_at date and time are required' });
      }

      const existing = await pool.query('SELECT * FROM radiology_orders WHERE id = $1', [req.params.id]);
      if (!existing.rows.length) {
        return res.status(404).json({ success: false, message: 'Radiology order not found' });
      }
      const order = existing.rows[0];
      if (['completed', 'cancelled'].includes(order.status)) {
        return res.status(400).json({ success: false, message: `Cannot schedule an order with status "${order.status}"` });
      }

      const nextStatus = ['ordered', 'identity_verified', 'scheduled'].includes(order.status) ? 'scheduled' : order.status;
      const updated = await pool.query(
        `UPDATE radiology_orders SET
           scheduled_at = $1,
           imaging_room = COALESCE($2, imaging_room),
           modality = COALESCE($3, modality),
           scheduling_notes = COALESCE($4, scheduling_notes),
           status = $5,
           updated_at = NOW()
         WHERE id = $6 RETURNING *`,
        [scheduled_at, imaging_room || null, modality || null, scheduling_notes || null, nextStatus, req.params.id]
      );

      await logRadiologyHistory(
        pool,
        order.id,
        order.status,
        nextStatus,
        req.user.id,
        `Scheduled for ${new Date(scheduled_at).toLocaleString()}${imaging_room ? ` in ${imaging_room}` : ''}`
      );

      notifyPatientUser({
        patientId: order.patient_id,
        type: 'lab_result',
        title: 'Radiology Examination Scheduled',
        message: `Your ${order.study_type} is scheduled for ${new Date(scheduled_at).toLocaleString()}${imaging_room ? ` (${imaging_room})` : ''}.`,
        metadata: { radiology_order_id: order.id, scheduled_at }
      }).catch(() => {});

      res.json({
        success: true,
        message: 'Imaging examination scheduled',
        data: { order: updated.rows[0] }
      });
    } catch (err) {
      console.error('Error scheduling radiology exam:', err);
      res.status(500).json({ success: false, message: 'Server error' });
    }
  }
);

// ── PUT /api/radiology-orders/:id/start — Start imaging procedure ────────────
router.put(
  '/:id/start',
  authenticate,
  authorize('radiology_technician', 'admin', 'super_admin'),
  async (req, res) => {
    try {
      const { modality, imaging_room, confirm_identity, verification_method } = req.body || {};
      const existing = await pool.query('SELECT * FROM radiology_orders WHERE id = $1', [req.params.id]);
      if (!existing.rows.length) {
        return res.status(404).json({ success: false, message: 'Radiology order not found' });
      }
      const order = existing.rows[0];
      if (['completed', 'cancelled'].includes(order.status)) {
        return res.status(400).json({ success: false, message: `Cannot start an order with status "${order.status}"` });
      }

      const isVerified = Boolean(order.patient_verified) || Boolean(confirm_identity);
      if (!isVerified) {
        return res.status(400).json({
          success: false,
          code: 'PATIENT_NOT_VERIFIED',
          message: 'Patient identity must be verified before starting the imaging procedure.'
        });
      }

      const updated = await pool.query(
        `UPDATE radiology_orders SET
           status = 'in_progress',
           technician_id = $1,
           modality = COALESCE($2, modality),
           imaging_room = COALESCE($3, imaging_room),
           exam_started_at = COALESCE(exam_started_at, NOW()),
           patient_verified = true,
           patient_verified_by = COALESCE(patient_verified_by, $1),
           patient_verified_at = COALESCE(patient_verified_at, NOW()),
           verification_method = COALESCE(verification_method, $4),
           updated_at = NOW()
         WHERE id = $5 RETURNING *`,
        [req.user.id, modality || null, imaging_room || null, verification_method || 'two_identifier', req.params.id]
      );

      await logRadiologyHistory(pool, order.id, order.status, 'in_progress', req.user.id, 'Imaging procedure started by Radiology Technician');

      res.json({
        success: true,
        message: 'Imaging procedure started',
        data: { order: updated.rows[0] }
      });
    } catch (err) {
      console.error('Error starting radiology exam:', err);
      res.status(500).json({ success: false, message: 'Server error' });
    }
  }
);

// ── POST /api/radiology-orders/:id/images — Upload & store medical images ────
router.post(
  '/:id/images',
  authenticate,
  authorize(...ALLOWED_IMAGE_UPLOAD_ROLES),
  (req, res, next) => {
    upload.single('file')(req, res, (err) => {
      if (err) {
        return res.status(400).json({ success: false, message: err.message });
      }
      next();
    });
  },
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ success: false, message: 'Medical image file is required' });
      }

      const existing = await pool.query('SELECT * FROM radiology_orders WHERE id = $1', [req.params.id]);
      if (!existing.rows.length) {
        return res.status(404).json({ success: false, message: 'Radiology order not found' });
      }
      const order = existing.rows[0];
      if (order.status === 'cancelled') {
        return res.status(400).json({ success: false, message: 'Cannot upload images to a cancelled order' });
      }

      const { view_position, modality, body_part, notes, series_number, instance_number } = req.body;
      const countRes = await pool.query(
        'SELECT COUNT(*)::int AS cnt FROM radiology_images WHERE radiology_order_id = $1',
        [order.id]
      );
      const nextInstance = instance_number ? parseInt(instance_number, 10) : (countRes.rows[0].cnt + 1);

      const insertRes = await pool.query(
        `INSERT INTO radiology_images
           (radiology_order_id, patient_id, uploaded_by, file_name, mime_type, file_size,
            modality, body_part, view_position, series_number, instance_number, image_data, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING id, radiology_order_id, patient_id, uploaded_by, file_name, mime_type, file_size,
                   modality, body_part, view_position, series_number, instance_number, notes, created_at`,
        [
          order.id,
          order.patient_id,
          req.user.id,
          req.file.originalname,
          req.file.mimetype || 'image/png',
          req.file.size,
          modality || order.modality || inferModality(order.study_type),
          body_part || order.body_part || null,
          view_position || 'Standard View',
          series_number ? parseInt(series_number, 10) : 1,
          nextInstance,
          req.file.buffer,
          notes || null
        ]
      );

      const nextStatus = ['ordered', 'scheduled', 'identity_verified', 'in_progress'].includes(order.status)
        ? 'images_uploaded'
        : order.status;

      await pool.query(
        `UPDATE radiology_orders SET
           status = $1,
           technician_id = COALESCE(technician_id, $2),
           exam_started_at = COALESCE(exam_started_at, NOW()),
           updated_at = NOW()
         WHERE id = $3`,
        [nextStatus, req.user.id, order.id]
      );

      if (nextStatus !== order.status) {
        await logRadiologyHistory(pool, order.id, order.status, nextStatus, req.user.id, `Image uploaded: ${req.file.originalname}`);
      }

      const image = {
        ...insertRes.rows[0],
        url: `/api/radiology-orders/${order.id}/images/${insertRes.rows[0].id}`
      };

      res.status(201).json({
        success: true,
        message: 'Diagnostic image uploaded and stored',
        data: { image }
      });
    } catch (err) {
      console.error('Error uploading radiology image:', err);
      res.status(500).json({ success: false, message: 'Server error' });
    }
  }
);

// ── GET /api/radiology-orders/:id/images/:imageId — Stream stored image ──────
router.get('/:id/images/:imageId', authenticate, authorize(...VIEW_ROLES), async (req, res) => {
  try {
    const imgRes = await pool.query(
      `SELECT ri.*, p.user_id AS patient_user_id
       FROM radiology_images ri
       JOIN patients p ON p.id = ri.patient_id
       WHERE ri.id = $1 AND ri.radiology_order_id = $2`,
      [req.params.imageId, req.params.id]
    );
    if (!imgRes.rows.length) {
      return res.status(404).json({ success: false, message: 'Image not found' });
    }
    const img = imgRes.rows[0];
    if (req.user.role === 'patient' && Number(img.patient_user_id) !== Number(req.user.id)) {
      return res.status(403).json({ success: false, message: 'Forbidden - Access denied' });
    }

    res.set({
      'Content-Type': img.mime_type || 'application/octet-stream',
      'Content-Disposition': `inline; filename="${encodeURIComponent(img.file_name || `image-${img.id}`)}"`,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff'
    });
    res.send(img.image_data);
  } catch (err) {
    console.error('Error streaming radiology image:', err);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ── DELETE /api/radiology-orders/:id/images/:imageId — Remove unverified image
router.delete(
  '/:id/images/:imageId',
  authenticate,
  authorize('radiology_technician', 'admin', 'super_admin'),
  async (req, res) => {
    try {
      const orderRes = await pool.query('SELECT status, report_status FROM radiology_orders WHERE id = $1', [req.params.id]);
      if (!orderRes.rows.length) {
        return res.status(404).json({ success: false, message: 'Radiology order not found' });
      }
      if (orderRes.rows[0].status === 'completed' || orderRes.rows[0].report_status === 'verified') {
        return res.status(400).json({ success: false, message: 'Cannot delete images after Radiologist verification' });
      }

      const delRes = await pool.query(
        'DELETE FROM radiology_images WHERE id = $1 AND radiology_order_id = $2 RETURNING id',
        [req.params.imageId, req.params.id]
      );
      if (!delRes.rows.length) {
        return res.status(404).json({ success: false, message: 'Image not found' });
      }

      res.json({ success: true, message: 'Image removed' });
    } catch (err) {
      console.error('Error deleting radiology image:', err);
      res.status(500).json({ success: false, message: 'Server error' });
    }
  }
);

// ── POST /api/radiology-orders/:id/images/:imageId/analyze — Optional AI CNN ─
router.post(
  '/:id/images/:imageId/analyze',
  authenticate,
  authorize('radiology_technician', 'doctor', 'admin', 'super_admin'),
  async (req, res) => {
    try {
      const imgRes = await pool.query(
        'SELECT * FROM radiology_images WHERE id = $1 AND radiology_order_id = $2',
        [req.params.imageId, req.params.id]
      );
      if (!imgRes.rows.length) {
        return res.status(404).json({ success: false, message: 'Image not found' });
      }
      const img = imgRes.rows[0];
      const imageType = req.body?.image_type || (img.modality || 'xray').toLowerCase();
      const analysisType = req.body?.analysis_type || 'pneumonia_detection';

      const form = new FormData();
      const blob = new Blob([img.image_data], { type: img.mime_type || 'image/png' });
      form.append('file', blob, img.file_name || 'scan.png');
      form.append('image_type', imageType);
      form.append('analysis_type', analysisType);

      const fastApiUrl = process.env.IMAGE_ANALYSIS_URL || 'http://localhost:8001/analyze';
      const apiResponse = await fetch(fastApiUrl, { method: 'POST', body: form });
      if (!apiResponse.ok) {
        return res.status(503).json({
          success: false,
          message: 'Medical Image Analysis Microservice unavailable. Proceed with Radiologist manual interpretation.'
        });
      }

      const aiData = await apiResponse.json();
      await pool.query('UPDATE radiology_images SET ai_analysis = $1 WHERE id = $2', [JSON.stringify(aiData), img.id]);
      res.json({ success: true, data: aiData });
    } catch (err) {
      return res.status(503).json({
        success: false,
        message: 'Medical Image Analysis Service is offline. Proceed with Radiologist manual interpretation.'
      });
    }
  }
);

// ── POST /api/radiology-orders/:id/submit — Technician completes & releases to requesting doctor
router.post(
  '/:id/submit',
  authenticate,
  authorize('radiology_technician', 'admin', 'super_admin'),
  async (req, res) => {
    try {
      const {
        technical_details = {},
        findings,
        impression,
        recommendations,
        is_abnormal = false,
        critical_finding = false,
        notes
      } = req.body;
      const existing = await pool.query('SELECT * FROM radiology_orders WHERE id = $1', [req.params.id]);
      if (!existing.rows.length) {
        return res.status(404).json({ success: false, message: 'Radiology order not found' });
      }
      const order = existing.rows[0];

      if (!order.patient_verified) {
        return res.status(400).json({
          success: false,
          code: 'PATIENT_NOT_VERIFIED',
          message: 'Patient identity must be verified before submitting the examination.'
        });
      }

      const imgCountRes = await pool.query(
        'SELECT COUNT(*)::int AS cnt FROM radiology_images WHERE radiology_order_id = $1',
        [order.id]
      );
      if ((imgCountRes.rows[0]?.cnt || 0) === 0) {
        return res.status(400).json({
          success: false,
          code: 'IMAGES_REQUIRED',
          message: 'At least one diagnostic image must be uploaded before submitting results.'
        });
      }

      const mergedTechDetails = {
        ...(order.technical_details || {}),
        ...(typeof technical_details === 'object' && technical_details !== null ? technical_details : {})
      };

      const updated = await pool.query(
        `UPDATE radiology_orders SET
           status = 'completed',
           report_status = 'verified',
           technical_details = $1::jsonb,
           findings = COALESCE($2, findings),
           impression = COALESCE($3, impression),
           recommendations = COALESCE($4, recommendations),
           is_abnormal = $5,
           critical_finding = $6,
           notes = COALESCE($7, notes),
           technician_id = COALESCE(technician_id, $8),
           performed_by = $8,
           performed_at = COALESCE(performed_at, NOW()),
           exam_completed_at = COALESCE(exam_completed_at, NOW()),
           submitted_at = NOW(),
           verified_by = $8,
           verified_at = NOW(),
           updated_at = NOW()
         WHERE id = $9 RETURNING *`,
        [
          JSON.stringify(mergedTechDetails),
          findings || null,
          impression || null,
          recommendations || null,
          Boolean(is_abnormal || critical_finding),
          Boolean(critical_finding),
          notes || null,
          req.user.id,
          req.params.id
        ]
      );

      const submittedOrder = updated.rows[0];
      await logRadiologyHistory(
        pool,
        order.id,
        order.status,
        'completed',
        req.user.id,
        'Examination completed, images uploaded & results delivered to requesting doctor'
      );

      resolvePatientSummary(order.patient_id).then(async (pat) => {
        const title = critical_finding ? 'CRITICAL Radiology Results Ready' : 'Radiology Results Ready';
        const summaryText = impression || findings || `${imgCountRes.rows[0].cnt} image(s) uploaded`;
        const message = `${order.study_type} (${order.accession_number || '#' + order.id}) for ${pat.name} — ${summaryText}`;

        if (order.doctor_id) {
          const docRes = await pool.query('SELECT user_id FROM doctors WHERE id = $1 LIMIT 1', [order.doctor_id]);
          const docUserId = docRes?.rows?.[0]?.user_id;
          if (docUserId) {
            await notifyUsers({
              userIds: [docUserId],
              patientId: order.patient_id,
              type: critical_finding ? 'alert' : 'lab_result',
              title,
              message,
              metadata: { radiology_order_id: order.id, is_radiology: true, critical_finding: Boolean(critical_finding) },
              excludeUserId: req.user.id
            }).catch(() => {});

            try {
              socketService.emitToUser(docUserId, 'radiology-report-ready', {
                radiologyOrderId: order.id,
                studyType: order.study_type,
                patientName: pat.name,
                imageCount: imgCountRes.rows[0].cnt,
                impression: summaryText,
                criticalFinding: Boolean(critical_finding),
                timestamp: new Date().toISOString()
              });
              if (critical_finding) {
                socketService.emitToUser(docUserId, 'critical-alert', {
                  type: 'critical_radiology_finding',
                  patientId: order.patient_id,
                  patientName: pat.name,
                  testName: order.study_type,
                  severity: 'critical',
                  message,
                  timestamp: new Date().toISOString()
                });
              }
            } catch (_) {}
          }
        }

        await notifyPatientUser({
          patientId: order.patient_id,
          type: 'lab_result',
          title: 'Radiology Results Available',
          message: `Your diagnostic imaging results for ${order.study_type} are now available.`,
          metadata: { radiology_order_id: order.id }
        }).catch(() => {});
      }).catch(() => {});

      res.json({
        success: true,
        message: 'Imaging results & images submitted to requesting doctor',
        data: { order: submittedOrder }
      });
    } catch (err) {
      console.error('Error submitting radiology exam:', err);
      res.status(500).json({ success: false, message: 'Server error' });
    }
  }
);

// ── PUT /api/radiology-orders/:id/report — Prepare & verify radiology report ─
router.put(
  '/:id/report',
  authenticate,
  authorize('radiology_technician', 'doctor', 'admin', 'super_admin'),
  async (req, res) => {
    try {
      const {
        findings,
        impression,
        recommendations,
        is_abnormal = false,
        critical_finding = false,
        action = 'verify',
        notes
      } = req.body;

      const existing = await pool.query('SELECT * FROM radiology_orders WHERE id = $1', [req.params.id]);
      if (!existing.rows.length) {
        return res.status(404).json({ success: false, message: 'Radiology order not found' });
      }
      const order = existing.rows[0];

      if (action === 'verify' && (!findings?.trim() || !impression?.trim())) {
        return res.status(400).json({
          success: false,
          message: 'Diagnostic findings and impression are required to verify and release a radiology report.'
        });
      }

      const isVerify = action === 'verify';
      const nextStatus = isVerify ? 'completed' : 'under_review';
      const nextReportStatus = isVerify ? 'verified' : 'draft';

      const updated = await pool.query(
        `UPDATE radiology_orders SET
           status = $1,
           report_status = $2,
           findings = COALESCE($3, findings),
           impression = COALESCE($4, impression),
           recommendations = COALESCE($5, recommendations),
           is_abnormal = $6,
           critical_finding = $7,
           notes = COALESCE($8, notes),
           radiologist_id = $9,
           verified_by = CASE WHEN $10 THEN $9 ELSE verified_by END,
           verified_at = CASE WHEN $10 THEN NOW() ELSE verified_at END,
           performed_at = CASE WHEN $10 THEN COALESCE(performed_at, NOW()) ELSE performed_at END,
           updated_at = NOW()
         WHERE id = $11 RETURNING *`,
        [
          nextStatus,
          nextReportStatus,
          findings || null,
          impression || null,
          recommendations || null,
          Boolean(is_abnormal || critical_finding),
          Boolean(critical_finding),
          notes || null,
          req.user.id,
          isVerify,
          req.params.id
        ]
      );

      const updatedOrder = updated.rows[0];
      await logRadiologyHistory(
        pool,
        order.id,
        order.status,
        nextStatus,
        req.user.id,
        isVerify ? 'Diagnostic radiology report verified and released to requesting doctor' : 'Radiologist saved draft report'
      );

      if (isVerify) {
        resolvePatientSummary(updatedOrder.patient_id).then(async (pat) => {
          const title = critical_finding ? 'CRITICAL Radiology Report Verified' : 'Radiology Report Verified & Ready';
          const message = `${updatedOrder.study_type} (${updatedOrder.accession_number || '#' + updatedOrder.id}) for ${pat.name} — Impression: ${impression}`;

          if (updatedOrder.doctor_id) {
            const docRes = await pool.query('SELECT user_id FROM doctors WHERE id = $1 LIMIT 1', [updatedOrder.doctor_id]);
            const docUserId = docRes?.rows?.[0]?.user_id;
            if (docUserId) {
              await notifyUsers({
                userIds: [docUserId],
                patientId: updatedOrder.patient_id,
                type: critical_finding ? 'alert' : 'lab_result',
                title,
                message,
                metadata: { radiology_order_id: updatedOrder.id, is_radiology: true, critical_finding: Boolean(critical_finding) },
                excludeUserId: req.user.id
              });

              try {
                socketService.emitToUser(docUserId, 'radiology-report-ready', {
                  radiologyOrderId: updatedOrder.id,
                  studyType: updatedOrder.study_type,
                  patientName: pat.name,
                  impression,
                  criticalFinding: Boolean(critical_finding),
                  timestamp: new Date().toISOString()
                });
                if (critical_finding) {
                  socketService.emitToUser(docUserId, 'critical-alert', {
                    type: 'critical_radiology_finding',
                    patientId: updatedOrder.patient_id,
                    patientName: pat.name,
                    testName: updatedOrder.study_type,
                    severity: 'critical',
                    message,
                    timestamp: new Date().toISOString()
                  });
                }
              } catch (_) {}
            }
          }

          await notifyPatientUser({
            patientId: updatedOrder.patient_id,
            type: 'lab_result',
            title: 'Radiology Report Available',
            message: `Your diagnostic imaging report for ${updatedOrder.study_type} has been verified and is now available.`,
            metadata: { radiology_order_id: updatedOrder.id }
          });
        }).catch(() => {});
      }

      res.json({
        success: true,
        message: isVerify ? 'Radiology report verified and released to requesting doctor' : 'Radiology report draft saved',
        data: { order: updatedOrder }
      });
    } catch (err) {
      console.error('Error saving radiology report:', err);
      res.status(500).json({ success: false, message: 'Server error' });
    }
  }
);

// ── PUT /api/radiology-orders/:id — General / legacy update ──────────────────
router.put(
  '/:id',
  authenticate,
  authorize('radiology_technician', 'admin', 'super_admin', 'doctor'),
  async (req, res) => {
    try {
      const { status, findings, impression, notes } = req.body;
      const existing = await pool.query('SELECT * FROM radiology_orders WHERE id = $1', [req.params.id]);
      if (!existing.rows.length) return res.status(404).json({ success: false, message: 'Not found' });

      const result = await pool.query(
        `UPDATE radiology_orders SET
           status = COALESCE($1, status),
           findings = COALESCE($2, findings),
           impression = COALESCE($3, impression),
           notes = COALESCE($4, notes),
           performed_by = CASE WHEN $1 = 'completed' THEN $5 ELSE performed_by END,
           performed_at = CASE WHEN $1 = 'completed' THEN NOW() ELSE performed_at END,
           updated_at = NOW()
         WHERE id = $6 RETURNING *`,
        [status || null, findings || null, impression || null, notes || null, req.user.id, req.params.id]
      );
      const updatedOrder = result.rows[0];
      if (status && status !== existing.rows[0].status) {
        await logRadiologyHistory(pool, updatedOrder.id, existing.rows[0].status, status, req.user.id, notes || null);
      }

      res.json({ success: true, data: { order: updatedOrder } });
    } catch (err) {
      console.error('Error updating radiology order:', err);
      res.status(500).json({ success: false, message: 'Server error' });
    }
  }
);

// ── DELETE /api/radiology-orders/:id — Admin only ────────────────────────────
router.delete('/:id', authenticate, authorize('admin', 'super_admin'), async (req, res) => {
  try {
    await pool.query('DELETE FROM radiology_orders WHERE id = $1', [req.params.id]);
    res.json({ success: true, message: 'Deleted' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

module.exports = router;
