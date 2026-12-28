/**
 * Referral Management Route (Internal and External Referrals)
 * Alem Ketema Enat Hospital Management System
 */

const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const socketService = require('../services/socketService');
const { notifyRoles, notifyUsers, notifyPatientUser, resolvePatientSummary } = require('../services/notificationService');
const { writeAuditLog } = require('../utils/auditLogger');

const clinicalRoles = ['doctor', 'nurse', 'receptionist', 'admin', 'super_admin', 'hospital_manager'];
const TRANSFER_CONFIRM_ROLES = ['doctor', 'nurse', 'admin', 'super_admin', 'hospital_manager'];
const REFERRAL_PRIORITIES = ['resuscitation', 'emergency', 'urgent', 'routine'];

async function buildEncounterClinicalSnapshot(clientOrPool, encounterId) {
  const [consultRes, labsRes, radRes, rxRes, vitalsRes] = await Promise.all([
    clientOrPool.query(
      `SELECT diagnosis, icd_code, consultation_notes, treatment_plan
       FROM doctor_consultations WHERE encounter_id = $1 LIMIT 1`,
      [encounterId]
    ).catch(() => ({ rows: [] })),
    clientOrPool.query(
      `SELECT lt.test_name, lt.priority, lt.status, lr.results, lr.reference_range, lr.is_abnormal
       FROM lab_tests lt
       LEFT JOIN LATERAL (
         SELECT results, reference_range, is_abnormal
         FROM lab_results WHERE lab_test_id = lt.id
         ORDER BY result_date DESC, id DESC LIMIT 1
       ) lr ON true
       WHERE lt.encounter_id = $1
       ORDER BY lt.requested_date DESC`,
      [encounterId]
    ).catch(() => ({ rows: [] })),
    clientOrPool.query(
      `SELECT accession_number, study_type, modality, priority, status, report_status, findings, impression
       FROM radiology_orders WHERE encounter_id = $1 ORDER BY created_at DESC`,
      [encounterId]
    ).catch(() => ({ rows: [] })),
    clientOrPool.query(
      `SELECT medication_name, dosage, frequency, duration, status, priority
       FROM prescriptions WHERE encounter_id = $1 ORDER BY prescribed_date DESC`,
      [encounterId]
    ).catch(() => ({ rows: [] })),
    clientOrPool.query(
      `SELECT temperature, blood_pressure_systolic, blood_pressure_diastolic,
              heart_rate, respiratory_rate, oxygen_saturation, pain_score, blood_glucose,
              (recorded_at AT TIME ZONE 'UTC') AS recorded_at
       FROM vitals WHERE encounter_id = $1 ORDER BY recorded_at DESC, id DESC LIMIT 1`,
      [encounterId]
    ).catch(() => ({ rows: [] }))
  ]);

  const consult = consultRes.rows[0] || {};
  const labSummary = labsRes.rows
    .map((l) => `${l.test_name} [${l.status}]${l.results ? `: ${l.results}${l.is_abnormal ? ' (ABNORMAL)' : ''}` : ''}`)
    .join('\n');
  const radSummary = radRes.rows
    .map((r) => `${r.study_type} [${r.status}]${r.impression ? `: ${r.impression}` : (r.findings ? `: ${r.findings}` : '')}`)
    .join('\n');
  const rxSummary = rxRes.rows
    .map((p) => `${p.medication_name} ${p.dosage} ${p.frequency}${p.duration ? ` x ${p.duration}` : ''} (${p.status})`)
    .join('\n');

  return {
    diagnosis: consult.diagnosis || null,
    icd_code: consult.icd_code || null,
    treatment_plan: consult.treatment_plan || null,
    consultation_notes: consult.consultation_notes || null,
    labSummary: labSummary || null,
    radSummary: radSummary || null,
    rxSummary: rxSummary || null,
    labs: labsRes.rows,
    radiology: radRes.rows,
    prescriptions: rxRes.rows,
    latestVitals: vitalsRes.rows[0] || null
  };
}

/**
 * 1. GET /api/referrals
 * List referrals with optional filtering by patient, department, status, or type
 */
router.get('/', authenticate, authorize(...clinicalRoles), async (req, res) => {
  try {
    const { patient_id, department_id, status, type, urgency } = req.query;
    let query = `
      SELECT r.*,
             p.first_name AS patient_first_name, p.last_name AS patient_last_name,
             p.phone AS patient_phone, p.date_of_birth, p.gender,
             doc.first_name || ' ' || doc.last_name AS referring_doctor_name,
             d.name AS receiving_department_name
      FROM opd_referrals r
      JOIN patients p ON p.id = r.patient_id
      LEFT JOIN doctors doc ON doc.id = r.referring_doctor_id
      LEFT JOIN departments d ON d.id = r.receiving_department_id
      WHERE 1=1
    `;
    const params = [];
    let idx = 1;

    if (patient_id) {
      query += ` AND r.patient_id = $${idx++}`;
      params.push(patient_id);
    }
    if (department_id) {
      query += ` AND r.receiving_department_id = $${idx++}`;
      params.push(department_id);
    }
    if (status) {
      query += ` AND r.status = $${idx++}`;
      params.push(status);
    }
    if (type) {
      query += ` AND r.referral_type = $${idx++}`;
      params.push(type);
    }
    if (urgency) {
      query += ` AND r.urgency = $${idx++}`;
      params.push(urgency);
    }

    query += ` ORDER BY
      CASE r.urgency WHEN 'emergency' THEN 1 WHEN 'urgent' THEN 2 ELSE 3 END,
      r.created_at DESC`;

    const result = await pool.query(query, params);
    res.json({ success: true, data: { referrals: result.rows } });
  } catch (error) {
    console.error('Error fetching referrals:', error);
    res.status(500).json({ success: false, message: 'Server error: ' + error.message });
  }
});

/**
 * 2. POST /api/referrals
 * Create a new clinical referral (Internal or External)
 */
router.post('/', authenticate, authorize('doctor', 'admin', 'super_admin'), async (req, res) => {
  try {
    const {
      patient_id,
      encounter_id,
      referral_type = 'internal',
      urgency = 'routine',
      referring_doctor_id,
      receiving_department_id,
      receiving_facility,
      specialty,
      reason,
      clinical_summary,
      follow_up_date,
      notes
    } = req.body;

    if (!patient_id || !reason) {
      return res.status(400).json({ success: false, message: 'patient_id and reason are required' });
    }

    let doctorId = referring_doctor_id;
    if (!doctorId && req.user.role === 'doctor') {
      const docRes = await pool.query('SELECT id FROM doctors WHERE user_id = $1', [req.user.id]);
      doctorId = docRes.rows[0]?.id || null;
    }

    const insertRes = await pool.query(`
      INSERT INTO opd_referrals (
        patient_id, encounter_id, referral_type, urgency,
        referring_doctor_id, receiving_department_id, receiving_facility,
        specialty, reason, clinical_summary, follow_up_date, notes, created_by
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      RETURNING *
    `, [
      patient_id,
      encounter_id || null,
      referral_type,
      urgency,
      doctorId,
      receiving_department_id || null,
      receiving_facility || null,
      specialty || null,
      reason,
      clinical_summary || null,
      follow_up_date || null,
      notes || null,
      req.user.id
    ]);

    const created = insertRes.rows[0];

    // If linked to an encounter, optionally update status history
    if (encounter_id) {
      await pool.query(`
        INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
        VALUES ('encounter', $1, NULL, 'REFERRED', $2, $3)
      `, [encounter_id, req.user.id, `Referral created: ${referral_type} to ${receiving_facility || 'Department ' + receiving_department_id}`]);
    }

    socketService.broadcast('opd-referral-created', {
      referralId: created.id,
      patientId: patient_id,
      referralType: referral_type,
      urgency
    });

    resolvePatientSummary(patient_id).then(async (pat) => {
      if (receiving_department_id) {
        const deptDocsRes = await pool.query(
          'SELECT user_id FROM doctors WHERE department_id = $1 AND user_id IS NOT NULL',
          [receiving_department_id]
        ).catch(() => ({ rows: [] }));
        const targetDocUserIds = deptDocsRes.rows.map((r) => r.user_id).filter(Boolean);
        if (targetDocUserIds.length > 0) {
          await notifyUsers({
            userIds: targetDocUserIds,
            patientId: patient_id,
            type: urgency === 'emergency' ? 'alert' : 'system',
            title: `Department Referral Received`,
            message: `${pat.name} referred (${urgency}): ${reason}.`,
            metadata: { referral_id: created.id, referral_type, receiving_department_id, urgency },
            excludeUserId: req.user.id
          }).catch(() => {});
        }
      }
      notifyRoles({
        roles: ['opd_coordinator', 'receptionist'],
        patientId: patient_id,
        type: urgency === 'emergency' ? 'alert' : 'system',
        title: `New ${referral_type === 'external' ? 'External' : 'Internal'} Referral`,
        message: `${pat.name} referred (${urgency}): ${reason}.`,
        metadata: { referral_id: created.id, referral_type, urgency },
        excludeUserId: req.user.id
      }).catch(() => {});
      notifyPatientUser({
        patientId: patient_id,
        type: 'system',
        title: 'Clinical Referral Issued',
        message: `A ${referral_type} referral has been created for your care (${reason}).`,
        metadata: { referral_id: created.id }
      }).catch(() => {});
    }).catch(() => {});

    res.status(201).json({
      success: true,
      message: `${referral_type.toUpperCase()} referral recorded successfully`,
      data: { referral: created }
    });
  } catch (error) {
    console.error('Error creating referral:', error);
    res.status(500).json({ success: false, message: 'Server error: ' + error.message });
  }
});

/**
 * 3. GET /api/referrals/stats
 * Aggregate referral statistics for OPD reporting
 */
router.get('/stats', authenticate, authorize(...clinicalRoles), async (req, res) => {
  try {
    const statsRes = await pool.query(`
      SELECT
        COUNT(*) AS total_referrals,
        COUNT(*) FILTER (WHERE referral_type = 'internal') AS internal_count,
        COUNT(*) FILTER (WHERE referral_type = 'external') AS external_count,
        COUNT(*) FILTER (WHERE urgency = 'emergency') AS emergency_count,
        COUNT(*) FILTER (WHERE status = 'pending') AS pending_count,
        COUNT(*) FILTER (WHERE status = 'completed') AS completed_count
      FROM opd_referrals
      WHERE created_at >= CURRENT_DATE - INTERVAL '30 days'
    `);

    res.json({ success: true, data: { stats: statsRes.rows[0] } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * 4. PUT /api/referrals/:id/status
 * Update referral status (e.g. accepted, in_progress, completed, cancelled)
 */
router.put('/:id/status', authenticate, authorize('doctor', 'nurse', 'admin', 'super_admin'), async (req, res) => {
  try {
    const { status, notes } = req.body;
    if (!status) return res.status(400).json({ success: false, message: 'status is required' });

    const updateRes = await pool.query(`
      UPDATE opd_referrals
      SET status = $1,
          notes = COALESCE($2, notes),
          updated_at = NOW()
      WHERE id = $3
      RETURNING *
    `, [status, notes || null, req.params.id]);

    if (!updateRes.rows.length) {
      return res.status(404).json({ success: false, message: 'Referral not found' });
    }

    const updatedRef = updateRes.rows[0];
    resolvePatientSummary(updatedRef.patient_id).then(async (pat) => {
      if (updatedRef.referring_doctor_id) {
        const docRes = await pool.query('SELECT user_id FROM doctors WHERE id = $1 LIMIT 1', [updatedRef.referring_doctor_id]);
        const docUserId = docRes?.rows?.[0]?.user_id;
        if (docUserId) {
          await notifyUsers({
            userIds: [docUserId],
            patientId: updatedRef.patient_id,
            type: 'system',
            title: 'Referral Status Updated',
            message: `Referral for ${pat.name} is now "${status}".`,
            metadata: { referral_id: updatedRef.id, status },
            excludeUserId: req.user.id
          });
        }
      }
      await notifyPatientUser({
        patientId: updatedRef.patient_id,
        type: 'system',
        title: 'Referral Status Updated',
        message: `Your referral status has been updated to: ${status}.`,
        metadata: { referral_id: updatedRef.id, status }
      });
    }).catch(() => {});

    res.json({ success: true, message: 'Referral status updated', data: { referral: updatedRef } });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

/**
 * 5. GET /api/referrals/encounter/:encounterId
 * List all referrals (active + historical/cancelled) for an encounter
 */
router.get('/encounter/:encounterId', authenticate, authorize(...clinicalRoles), async (req, res) => {
  try {
    const encounterId = parseInt(req.params.encounterId, 10);
    if (!Number.isInteger(encounterId) || encounterId < 1) {
      return res.status(400).json({ success: false, message: 'Invalid encounter ID' });
    }

    const result = await pool.query(`
      SELECT r.*,
             (r.created_at AT TIME ZONE 'UTC') AS created_at,
             (r.updated_at AT TIME ZONE 'UTC') AS updated_at,
             NULLIF(TRIM(COALESCE(doc.first_name,'') || ' ' || COALESCE(doc.last_name,'')), '') AS referring_doctor_name,
             doc.specialization AS referring_doctor_specialization,
             NULLIF(TRIM(COALESCE(cu.first_name,'') || ' ' || COALESCE(cu.last_name,'')), '') AS coordinated_by_name,
             NULLIF(TRIM(COALESCE(tu.first_name,'') || ' ' || COALESCE(tu.last_name,'')), '') AS transfer_confirmed_by_name,
             NULLIF(TRIM(COALESCE(xu.first_name,'') || ' ' || COALESCE(xu.last_name,'')), '') AS cancelled_by_name
      FROM opd_referrals r
      LEFT JOIN doctors doc ON doc.id = r.referring_doctor_id
      LEFT JOIN users cu ON cu.id = r.coordinated_by
      LEFT JOIN users tu ON tu.id = r.transfer_confirmed_by
      LEFT JOIN users xu ON xu.id = r.cancelled_by
      WHERE r.encounter_id = $1
      ORDER BY r.created_at DESC, r.id DESC
    `, [encounterId]);

    res.json({ success: true, data: { referrals: result.rows } });
  } catch (error) {
    console.error('Error fetching encounter referrals:', error);
    res.status(500).json({ success: false, message: 'Failed to load encounter referrals' });
  }
});

/**
 * 6. POST /api/referrals/emergency
 * Doctor-initiated Emergency Referral (does NOT mark patient as Transferred yet!)
 */
router.post('/emergency', authenticate, authorize('doctor', 'admin', 'super_admin'), async (req, res) => {
  const {
    patient_id,
    encounter_id,
    receiving_facility,
    specialty,
    priority = 'emergency',
    reason,
    clinical_findings,
    diagnosis,
    icd_code,
    treatment_provided,
    relevant_lab_summary,
    relevant_radiology_summary,
    clinical_summary,
    notes,
    receiving_contact_person,
    receiving_contact_phone
  } = req.body || {};

  const parsedPatientId = parseInt(patient_id, 10);
  const parsedEncounterId = parseInt(encounter_id, 10);
  if (!Number.isInteger(parsedPatientId) || !Number.isInteger(parsedEncounterId)) {
    return res.status(400).json({ success: false, message: 'Valid patient_id and encounter_id are required' });
  }
  if (!String(receiving_facility || '').trim()) {
    return res.status(400).json({ success: false, message: 'Receiving hospital / healthcare facility is required' });
  }
  if (!String(specialty || '').trim()) {
    return res.status(400).json({ success: false, message: 'Required specialty or service is required' });
  }
  if (!String(reason || '').trim()) {
    return res.status(400).json({ success: false, message: 'Referral reason is required' });
  }

  const normalizedPriority = REFERRAL_PRIORITIES.includes(String(priority || '').toLowerCase())
    ? String(priority).toLowerCase()
    : 'emergency';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const encRes = await client.query('SELECT * FROM patient_encounters WHERE id = $1 FOR UPDATE', [parsedEncounterId]);
    if (!encRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Emergency encounter not found' });
    }
    const enc = encRes.rows[0];
    const upperStatus = String(enc.status || '').toUpperCase();
    if (['DISCHARGED', 'TRANSFERRED', 'CANCELLED'].includes(upperStatus)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: `Cannot initiate referral for encounter in status: ${enc.status}` });
    }

    // Prevent duplicate active referral for the same encounter
    const activeRef = await client.query(
      `SELECT id, receiving_facility, status FROM opd_referrals
       WHERE encounter_id = $1
         AND LOWER(status) IN ('pending', 'awaiting_acceptance', 'accepted', 'transport_arranged', 'in_progress')
       LIMIT 1`,
      [parsedEncounterId]
    );
    if (activeRef.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        code: 'ACTIVE_REFERRAL_EXISTS',
        message: `An active referral (#${activeRef.rows[0].id} to ${activeRef.rows[0].receiving_facility} — ${activeRef.rows[0].status}) already exists for this encounter. Coordinate or cancel it before creating another.`,
        data: { activeReferral: activeRef.rows[0] }
      });
    }

    let doctorId = req.body.referring_doctor_id ? parseInt(req.body.referring_doctor_id, 10) : null;
    if (req.user.role === 'doctor') {
      const docRes = await client.query('SELECT id FROM doctors WHERE user_id = $1 LIMIT 1', [req.user.id]);
      if (!docRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(403).json({ success: false, message: 'Only a registered physician can clinically authorize an emergency referral.' });
      }
      doctorId = docRes.rows[0].id;
    }

    const snap = await buildEncounterClinicalSnapshot(client, parsedEncounterId);
    const resolvedUrgency = ['resuscitation', 'emergency'].includes(normalizedPriority) ? 'emergency' : normalizedPriority;

    const insRes = await client.query(`
      INSERT INTO opd_referrals (
        patient_id, encounter_id, referral_type, referral_source, urgency, priority,
        referring_doctor_id, receiving_facility, specialty, reason,
        clinical_findings, diagnosis, icd_code, treatment_provided,
        relevant_lab_summary, relevant_radiology_summary, clinical_summary,
        notes, receiving_contact_person, receiving_contact_phone, status, created_by
      ) VALUES (
        $1, $2, 'external', 'emergency', $3, $4,
        $5, $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14, $15,
        $16, $17, $18, 'pending', $19
      ) RETURNING *
    `, [
      parsedPatientId,
      parsedEncounterId,
      resolvedUrgency,
      normalizedPriority,
      doctorId,
      String(receiving_facility).trim(),
      String(specialty).trim(),
      String(reason).trim(),
      clinical_findings || snap.consultation_notes || null,
      diagnosis || snap.diagnosis || null,
      icd_code || snap.icd_code || null,
      treatment_provided || snap.treatment_plan || snap.rxSummary || null,
      relevant_lab_summary || snap.labSummary || null,
      relevant_radiology_summary || snap.radSummary || null,
      clinical_summary || snap.consultation_notes || null,
      notes || null,
      receiving_contact_person || null,
      receiving_contact_phone || null,
      req.user.id
    ]);

    const referral = insRes.rows[0];

    // Keep encounter under hospital responsibility (DO NOT mark TRANSFERRED!)
    await client.query(`
      INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
      VALUES ('encounter', $1, $2, $3, $4, $5)
    `, [
      parsedEncounterId,
      enc.status,
      enc.status,
      req.user.id,
      `Emergency referral #${referral.id} initiated to ${String(receiving_facility).trim()} (${String(specialty).trim()}) — patient remains under hospital care until physical transfer confirmed`
    ]);

    const alertRow = await client.query(
      `SELECT id FROM emergency_alerts WHERE encounter_id = $1 ORDER BY id DESC LIMIT 1`,
      [parsedEncounterId]
    ).catch(() => ({ rows: [] }));
    if (alertRow.rows.length) {
      await client.query(
        `INSERT INTO emergency_audit_logs (alert_id, action, performed_by, notes, metadata)
         VALUES ($1, 'referral_initiated', $2, $3, $4)`,
        [
          alertRow.rows[0].id,
          req.user.id,
          `Referral #${referral.id} initiated to ${String(receiving_facility).trim()} (${normalizedPriority.toUpperCase()})`,
          JSON.stringify({ referral_id: referral.id, receiving_facility, specialty, priority: normalizedPriority })
        ]
      ).catch(() => {});
    }

    await client.query('COMMIT');

    await writeAuditLog({
      req,
      res,
      action: 'EMERGENCY_REFERRAL_CREATED',
      entityType: 'referral',
      entityId: referral.id,
      newValues: { encounter_id: parsedEncounterId, patient_id: parsedPatientId, receiving_facility, specialty, priority: normalizedPriority, status: 'pending' }
    });

    const pat = await resolvePatientSummary(parsedPatientId).catch(() => ({ name: `Patient #${parsedPatientId}` }));
    notifyRoles({
      roles: ['nurse', 'receptionist', 'hospital_manager'],
      patientId: parsedPatientId,
      type: ['resuscitation', 'emergency'].includes(normalizedPriority) ? 'alert' : 'system',
      title: `Emergency Referral Initiated (${normalizedPriority.toUpperCase()})`,
      message: `${pat.name} (${enc.encounter_number || '#' + parsedEncounterId}) referred to ${String(receiving_facility).trim()} for ${String(specialty).trim()}. Coordinate acceptance & transport — patient stays under hospital care until transfer confirmation.`,
      metadata: { referral_id: referral.id, encounter_id: parsedEncounterId, priority: normalizedPriority },
      excludeUserId: req.user.id
    }).catch(() => {});

    try {
      socketService.broadcast('emergency:referral_updated', {
        referral_id: referral.id,
        encounter_id: parsedEncounterId,
        status: 'pending',
        timestamp: new Date().toISOString()
      });
    } catch (_) {}

    res.status(201).json({
      success: true,
      message: 'Emergency referral initiated. Patient remains under Alem Ketema Enat Hospital care until handover & physical transfer are confirmed.',
      data: { referral }
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error creating emergency referral:', error);
    res.status(500).json({ success: false, message: 'Failed to initiate emergency referral' });
  } finally {
    client.release();
  }
});

/**
 * 7. PUT /api/referrals/:id/coordinate
 * Coordinate receiving-facility acceptance and ambulance/transport logistics
 * (Does NOT mark patient as Transferred!)
 */
router.put('/:id/coordinate', authenticate, authorize(...clinicalRoles), async (req, res) => {
  const referralId = parseInt(req.params.id, 10);
  if (!Number.isInteger(referralId) || referralId < 1) {
    return res.status(400).json({ success: false, message: 'Invalid referral ID' });
  }

  const {
    receiving_contact_person,
    receiving_contact_phone,
    accepted_by_facility,
    accepted_notes,
    transport_mode,
    escort_name,
    transport_status,
    transport_notes,
    status: requestedStatus
  } = req.body || {};

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const curRes = await client.query('SELECT * FROM opd_referrals WHERE id = $1 FOR UPDATE', [referralId]);
    if (!curRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Referral not found' });
    }
    const cur = curRes.rows[0];
    if (['transferred', 'cancelled'].includes(String(cur.status).toLowerCase())) {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: `Cannot update coordination for a ${cur.status} referral.` });
    }

    const isAccepted = accepted_by_facility !== undefined ? Boolean(accepted_by_facility) : Boolean(cur.accepted_by_facility);
    const nextTransportStatus = transport_status || cur.transport_status || (transport_mode ? 'arranged' : null);

    let nextStatus = cur.status;
    if (nextTransportStatus && ['arranged', 'dispatched', 'en_route'].includes(String(nextTransportStatus).toLowerCase())) {
      nextStatus = 'transport_arranged';
    } else if (isAccepted) {
      nextStatus = 'accepted';
    } else if (requestedStatus && ['awaiting_acceptance', 'accepted', 'transport_arranged', 'pending'].includes(requestedStatus)) {
      nextStatus = requestedStatus;
    } else {
      nextStatus = 'awaiting_acceptance';
    }

    const updRes = await client.query(`
      UPDATE opd_referrals
      SET receiving_contact_person = COALESCE($1, receiving_contact_person),
          receiving_contact_phone = COALESCE($2, receiving_contact_phone),
          accepted_by_facility = $3::boolean,
          accepted_at = CASE WHEN $3::boolean = true THEN COALESCE(accepted_at, NOW()) ELSE accepted_at END,
          accepted_notes = COALESCE($4, accepted_notes),
          transport_mode = COALESCE($5, transport_mode),
          escort_name = COALESCE($6, escort_name),
          transport_status = COALESCE($7, transport_status),
          transport_notes = COALESCE($8, transport_notes),
          coordinated_by = $9::int,
          status = $10::varchar,
          updated_at = NOW()
      WHERE id = $11::int
      RETURNING *
    `, [
      receiving_contact_person || null,
      receiving_contact_phone || null,
      isAccepted,
      accepted_notes || null,
      transport_mode || null,
      escort_name || null,
      nextTransportStatus || null,
      transport_notes || null,
      req.user.id,
      nextStatus,
      referralId
    ]);

    const updated = updRes.rows[0];
    if (cur.encounter_id) {
      await client.query(`
        INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
        VALUES ('encounter', $1, NULL, 'REFERRAL_COORDINATION', $2, $3)
      `, [
        cur.encounter_id,
        req.user.id,
        `Referral #${referralId} updated to ${nextStatus}${isAccepted ? ' (accepted by receiving facility)' : ''}${transport_mode ? ` — transport: ${transport_mode}` : ''}`
      ]).catch(() => {});
    }

    await client.query('COMMIT');

    await writeAuditLog({
      req,
      res,
      action: 'EMERGENCY_REFERRAL_COORDINATED',
      entityType: 'referral',
      entityId: referralId,
      oldValues: { status: cur.status, accepted_by_facility: cur.accepted_by_facility },
      newValues: { status: nextStatus, accepted_by_facility: isAccepted, transport_mode: transport_mode || cur.transport_mode, transport_status: nextTransportStatus }
    });

    try {
      socketService.broadcast('emergency:referral_updated', {
        referral_id: referralId,
        encounter_id: cur.encounter_id,
        status: nextStatus,
        timestamp: new Date().toISOString()
      });
    } catch (_) {}

    res.json({
      success: true,
      message: `Referral coordination saved (${nextStatus.replace(/_/g, ' ')}). Patient remains under hospital care until physical transfer is confirmed.`,
      data: { referral: updated }
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error coordinating referral:', error);
    res.status(500).json({ success: false, message: 'Failed to update referral coordination' });
  } finally {
    client.release();
  }
});

/**
 * 8. POST /api/referrals/:id/confirm-transfer
 * Confirm physical handover & transfer → NOW updates encounter status to TRANSFERRED
 */
router.post('/:id/confirm-transfer', authenticate, authorize(...TRANSFER_CONFIRM_ROLES), async (req, res) => {
  const referralId = parseInt(req.params.id, 10);
  if (!Number.isInteger(referralId) || referralId < 1) {
    return res.status(400).json({ success: false, message: 'Invalid referral ID' });
  }

  const { handover_summary, escort_name, transport_mode, transport_notes } = req.body || {};

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const refRes = await client.query('SELECT * FROM opd_referrals WHERE id = $1 FOR UPDATE', [referralId]);
    if (!refRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Referral not found' });
    }
    const ref = refRes.rows[0];
    if (String(ref.status).toLowerCase() === 'cancelled') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Cannot confirm transfer for a cancelled referral.' });
    }
    if (String(ref.status).toLowerCase() === 'transferred') {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'Physical transfer has already been confirmed for this referral.' });
    }

    // Snapshot departure vitals (append-only history preserved)
    let departureVitals = null;
    if (ref.encounter_id) {
      const vitRes = await client.query(`
        SELECT temperature, blood_pressure_systolic, blood_pressure_diastolic,
               heart_rate, respiratory_rate, oxygen_saturation, pain_score, blood_glucose, recorded_at
        FROM vitals WHERE encounter_id = $1 ORDER BY recorded_at DESC, id DESC LIMIT 1
      `, [ref.encounter_id]);
      departureVitals = vitRes.rows[0] || null;
    }

    const finalHandover = String(handover_summary || ref.handover_summary || 'Patient handed over physically with printed referral documentation and clinical summary').trim();

    const updRefRes = await client.query(`
      UPDATE opd_referrals
      SET status = 'transferred',
          handover_summary = $1,
          escort_name = COALESCE($2, escort_name),
          transport_mode = COALESCE($3, transport_mode),
          transport_notes = COALESCE($4, transport_notes),
          transport_status = 'en_route',
          departure_vitals = $5::jsonb,
          transfer_confirmed_by = $6::int,
          transfer_confirmed_at = NOW(),
          updated_at = NOW()
      WHERE id = $7::int
      RETURNING *
    `, [
      finalHandover,
      escort_name || null,
      transport_mode || null,
      transport_notes || null,
      departureVitals ? JSON.stringify(departureVitals) : null,
      req.user.id,
      referralId
    ]);

    if (ref.encounter_id) {
      const encRes = await client.query('SELECT status, encounter_number FROM patient_encounters WHERE id = $1 FOR UPDATE', [ref.encounter_id]);
      const fromStatus = encRes.rows[0]?.status;
      await client.query(`
        UPDATE patient_encounters
        SET status = 'TRANSFERRED',
            disposition_type = 'transferred_facility',
            transfer_facility = $1,
            transfer_reason = $2,
            transfer_handover = $3,
            transfer_confirmed_by = $4::int,
            transfer_confirmed_at = NOW(),
            disposed_by = $4::int,
            disposed_at = NOW(),
            updated_at = NOW()
        WHERE id = $5::int
      `, [ref.receiving_facility, ref.reason, finalHandover, req.user.id, ref.encounter_id]);

      await client.query(`
        INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
        VALUES ('encounter', $1, $2, 'TRANSFERRED', $3, $4)
      `, [
        ref.encounter_id,
        fromStatus,
        req.user.id,
        `Physical transfer confirmed to ${ref.receiving_facility} (Referral #${referralId}). Handover: ${finalHandover}`
      ]);

      const resolvedAlert = await client.query(`
        UPDATE emergency_alerts
        SET status = 'resolved',
            resolved_by = $1::int,
            resolved_at = NOW(),
            resolution_notes = $2,
            updated_at = NOW()
        WHERE encounter_id = $3 AND status != 'resolved'
        RETURNING id
      `, [req.user.id, `Transferred to ${ref.receiving_facility} (Referral #${referralId})`, ref.encounter_id]);

      if (resolvedAlert.rows.length) {
        await client.query(`
          INSERT INTO emergency_audit_logs (alert_id, action, performed_by, notes)
          VALUES ($1, 'transferred', $2, $3)
        `, [resolvedAlert.rows[0].id, req.user.id, `Physical transfer confirmed to ${ref.receiving_facility}. ${finalHandover}`]);
      }
    }

    await client.query('COMMIT');

    await writeAuditLog({
      req,
      res,
      action: 'EMERGENCY_REFERRAL_TRANSFER_CONFIRMED',
      entityType: 'referral',
      entityId: referralId,
      oldValues: { status: ref.status },
      newValues: { status: 'transferred', encounter_id: ref.encounter_id, receiving_facility: ref.receiving_facility, handover_summary: finalHandover }
    });

    const pat = await resolvePatientSummary(ref.patient_id).catch(() => ({ name: `Patient #${ref.patient_id}` }));
    notifyRoles({
      roles: ['doctor', 'nurse', 'receptionist', 'cashier', 'hospital_manager'],
      patientId: ref.patient_id,
      type: 'system',
      title: 'Physical Transfer Confirmed — Transferred',
      message: `${pat.name} physically transferred to ${ref.receiving_facility} (Referral #${referralId}). Complete medical history preserved.`,
      metadata: { referral_id: referralId, encounter_id: ref.encounter_id, status: 'transferred' },
      excludeUserId: req.user.id
    }).catch(() => {});

    try {
      socketService.broadcast('encounter:status_changed', {
        encounter_id: ref.encounter_id,
        to_status: 'TRANSFERRED',
        referral_id: referralId,
        timestamp: new Date().toISOString()
      });
      socketService.broadcast('emergency:referral_updated', {
        referral_id: referralId,
        encounter_id: ref.encounter_id,
        status: 'transferred',
        timestamp: new Date().toISOString()
      });
    } catch (_) {}

    res.json({
      success: true,
      message: `Physical transfer to ${ref.receiving_facility} confirmed. Encounter status updated to Transferred and full history preserved.`,
      data: { referral: updRefRes.rows[0], encounter_status: 'transferred' }
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error confirming transfer:', error);
    res.status(500).json({ success: false, message: 'Failed to confirm physical transfer' });
  } finally {
    client.release();
  }
});

/**
 * 9. POST /api/referrals/:id/cancel
 * Cancel an un-transferred referral with a documented reason
 */
router.post('/:id/cancel', authenticate, authorize('doctor', 'admin', 'super_admin', 'hospital_manager'), async (req, res) => {
  const referralId = parseInt(req.params.id, 10);
  const cancellationReason = String(req.body?.cancellation_reason || req.body?.reason || '').trim();
  if (!Number.isInteger(referralId) || referralId < 1) {
    return res.status(400).json({ success: false, message: 'Invalid referral ID' });
  }
  if (cancellationReason.length < 3) {
    return res.status(400).json({ success: false, message: 'A documented cancellation reason (at least 3 characters) is required.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const refRes = await client.query('SELECT * FROM opd_referrals WHERE id = $1 FOR UPDATE', [referralId]);
    if (!refRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'Referral not found' });
    }
    const ref = refRes.rows[0];
    if (String(ref.status).toLowerCase() === 'transferred') {
      await client.query('ROLLBACK');
      return res.status(400).json({ success: false, message: 'Cannot cancel a referral after physical transfer has been confirmed.' });
    }
    if (String(ref.status).toLowerCase() === 'cancelled') {
      await client.query('ROLLBACK');
      return res.status(409).json({ success: false, message: 'This referral is already cancelled.' });
    }

    const updRes = await client.query(`
      UPDATE opd_referrals
      SET status = 'cancelled',
          cancelled_by = $1::int,
          cancelled_at = NOW(),
          cancellation_reason = $2,
          updated_at = NOW()
      WHERE id = $3::int
      RETURNING *
    `, [req.user.id, cancellationReason, referralId]);

    if (ref.encounter_id) {
      await client.query(`
        INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
        VALUES ('encounter', $1, NULL, 'REFERRAL_CANCELLED', $2, $3)
      `, [ref.encounter_id, req.user.id, `Referral #${referralId} cancelled: ${cancellationReason}. Patient remains under hospital care.`]).catch(() => {});
    }

    await client.query('COMMIT');

    await writeAuditLog({
      req,
      res,
      action: 'EMERGENCY_REFERRAL_CANCELLED',
      entityType: 'referral',
      entityId: referralId,
      oldValues: { status: ref.status },
      newValues: { status: 'cancelled', cancellation_reason: cancellationReason }
    });

    const pat = await resolvePatientSummary(ref.patient_id).catch(() => ({ name: `Patient #${ref.patient_id}` }));
    notifyRoles({
      roles: ['nurse', 'receptionist', 'doctor'],
      patientId: ref.patient_id,
      type: 'system',
      title: 'Emergency Referral Cancelled',
      message: `Referral #${referralId} for ${pat.name} cancelled: ${cancellationReason}. Patient remains under hospital care.`,
      metadata: { referral_id: referralId, encounter_id: ref.encounter_id },
      excludeUserId: req.user.id
    }).catch(() => {});

    try {
      socketService.broadcast('emergency:referral_updated', {
        referral_id: referralId,
        encounter_id: ref.encounter_id,
        status: 'cancelled',
        timestamp: new Date().toISOString()
      });
    } catch (_) {}

    res.json({
      success: true,
      message: 'Referral cancelled with documented reason. Patient remains under hospital care.',
      data: { referral: updRes.rows[0] }
    });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error cancelling referral:', error);
    res.status(500).json({ success: false, message: 'Failed to cancel referral' });
  } finally {
    client.release();
  }
});

/**
 * 10. GET /api/referrals/:id/document
 * Printable Referral Document payload
 */
router.get('/:id/document', authenticate, authorize(...clinicalRoles), async (req, res) => {
  try {
    const referralId = parseInt(req.params.id, 10);
    if (!Number.isInteger(referralId) || referralId < 1) {
      return res.status(400).json({ success: false, message: 'Invalid referral ID' });
    }

    const refRes = await pool.query(`
      SELECT r.*,
             (r.created_at AT TIME ZONE 'UTC') AS created_at,
             p.first_name, p.last_name, p.date_of_birth, p.estimated_age, p.gender,
             p.phone, p.address, p.blood_type, p.allergies, p.is_unidentified, p.temporary_mrn,
             COALESCE(p.temporary_mrn, CONCAT('PAT-', LPAD(p.id::text, 4, '0'))) AS mrn,
             pe.encounter_number, pe.encounter_type, pe.arrival_method,
             (pe.created_at AT TIME ZONE 'UTC') AS arrival_time,
             NULLIF(TRIM(COALESCE(doc.first_name,'') || ' ' || COALESCE(doc.last_name,'')), '') AS referring_doctor_name,
             doc.specialization AS referring_doctor_specialization,
             doc.phone AS referring_doctor_phone,
             NULLIF(TRIM(COALESCE(tu.first_name,'') || ' ' || COALESCE(tu.last_name,'')), '') AS transfer_confirmed_by_name
      FROM opd_referrals r
      JOIN patients p ON p.id = r.patient_id
      LEFT JOIN patient_encounters pe ON pe.id = r.encounter_id
      LEFT JOIN doctors doc ON doc.id = r.referring_doctor_id
      LEFT JOIN users tu ON tu.id = r.transfer_confirmed_by
      WHERE r.id = $1
    `, [referralId]);

    if (!refRes.rows.length) {
      return res.status(404).json({ success: false, message: 'Referral not found' });
    }
    const referral = refRes.rows[0];
    const snap = referral.encounter_id ? await buildEncounterClinicalSnapshot(pool, referral.encounter_id) : null;

    res.json({
      success: true,
      data: {
        hospital: {
          name: 'Alem Ketema Enat General Hospital',
          department: referral.referral_source === 'emergency' ? 'Emergency Department' : 'Outpatient Department',
          location: 'Alem Ketema, North Shewa, Amhara, Ethiopia'
        },
        referral,
        snapshot: snap,
        generatedAt: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error('Error loading referral document:', error);
    res.status(500).json({ success: false, message: 'Failed to generate referral document' });
  }
});

module.exports = router;
