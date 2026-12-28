const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const { notifyRoles, notifyUsers, notifyPatientUser, resolvePatientSummary } = require('../services/notificationService');
const { notifyBedAvailableForPendingRequests } = require('../services/bedWaitlistNotifier');

// Keep consultation status separate from admission status:
// when a patient is admitted to a ward, any linked encounter/consultation
// remains 'in_progress' / 'IN_CONSULTATION' (never auto-finalized) so the
// doctor can continue documenting progress notes, prescriptions, and orders.
async function keepLinkedConsultationInProgress(client, admission, userId, note) {
  if (!admission || !admission.encounter_id) return;
  try {
    await client.query(
      `INSERT INTO doctor_consultations (encounter_id, patient_id, doctor_id, status, updated_at)
       VALUES ($1, $2, $3, 'in_progress', NOW())
       ON CONFLICT (encounter_id) DO UPDATE SET updated_at = NOW()`,
      [admission.encounter_id, admission.patient_id, admission.admitting_doctor_id || null]
    );
    const encRes = await client.query(
      `SELECT status FROM patient_encounters WHERE id = $1`,
      [admission.encounter_id]
    );
    const fromStatus = encRes.rows[0]?.status;
    const upperFrom = String(fromStatus || '').toUpperCase();
    if (
      fromStatus &&
      !['IN_CONSULTATION', 'COMPLETED', 'DISCHARGED', 'CANCELLED', 'PAID', 'NO_SHOW'].includes(upperFrom)
    ) {
      await client.query(
        `UPDATE patient_encounters SET status = 'IN_CONSULTATION', updated_at = NOW() WHERE id = $1`,
        [admission.encounter_id]
      );
      await client.query(
        `INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
         VALUES ('encounter', $1, $2, 'IN_CONSULTATION', $3, $4)`,
        [admission.encounter_id, fromStatus, userId, note]
      );
    }
  } catch (err) {
    // Do not break bed assignment/arrival confirmation if encounter record is minimal in mocks/legacy data
    console.warn('keepLinkedConsultationInProgress skipped:', err.message);
  }
}

// GET all admissions (including requested, bed_assigned, admitted, discharged)
router.get('/', authenticate, async (req, res) => {
  try {
    const { status, patient_id, encounter_id, limit = 50, offset = 0 } = req.query;
    let query = `
      SELECT a.*,
        p.first_name || ' ' || p.last_name AS patient_name,
        p.phone AS patient_phone,
        p.gender AS patient_gender,
        p.date_of_birth AS patient_dob,
        d.first_name || ' ' || d.last_name AS doctor_name,
        d.specialization,
        b.bed_number, b.ward, b.bed_type, b.status AS bed_status,
        TRIM(COALESCE(req_u.first_name, '') || ' ' || COALESCE(req_u.last_name, '')) AS requested_by_name,
        TRIM(COALESCE(proc_u.first_name, '') || ' ' || COALESCE(proc_u.last_name, '')) AS processed_by_name,
        TRIM(COALESCE(arr_u.first_name, '') || ' ' || COALESCE(arr_u.last_name, '')) AS arrival_confirmed_by_name
      FROM admissions a
      JOIN patients p ON a.patient_id = p.id
      LEFT JOIN doctors d ON a.admitting_doctor_id = d.id
      LEFT JOIN beds b ON a.bed_id = b.id
      LEFT JOIN users req_u ON a.requested_by = req_u.id
      LEFT JOIN users proc_u ON a.processed_by = proc_u.id
      LEFT JOIN users arr_u ON a.arrival_confirmed_by = arr_u.id
      WHERE 1=1
    `;
    let countWhere = ' WHERE 1=1';
    const filterParams = [];
    let idx = 1;
    if (status) {
      query += ` AND a.status = $${idx}`;
      countWhere += ` AND status = $${idx}`;
      filterParams.push(status);
      idx++;
    }
    if (patient_id) {
      query += ` AND a.patient_id = $${idx}`;
      countWhere += ` AND patient_id = $${idx}`;
      filterParams.push(patient_id);
      idx++;
    }
    if (encounter_id) {
      query += ` AND a.encounter_id = $${idx}`;
      countWhere += ` AND encounter_id = $${idx}`;
      filterParams.push(encounter_id);
      idx++;
    }
    query += ` ORDER BY
      CASE a.status
        WHEN 'requested' THEN 1
        WHEN 'bed_assigned' THEN 2
        WHEN 'admitted' THEN 3
        ELSE 4
      END,
      COALESCE(a.requested_at, a.admission_date, a.created_at) DESC
      LIMIT $${idx++} OFFSET $${idx++}`;
    const queryParams = [...filterParams, limit, offset];

    const result = await pool.query(query, queryParams);
    const countRes = await pool.query(
      `SELECT COUNT(*) FROM admissions${countWhere}`,
      filterParams
    );

    res.json({
      success: true,
      data: { admissions: result.rows, total: parseInt(countRes.rows[0].count, 10) }
    });
  } catch (error) {
    console.error('Error fetching admissions:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// GET single admission
router.get('/:id', authenticate, async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT a.*, p.first_name || ' ' || p.last_name AS patient_name,
        d.first_name || ' ' || d.last_name AS doctor_name,
        b.bed_number, b.ward, b.bed_type, b.status AS bed_status
       FROM admissions a
       JOIN patients p ON a.patient_id = p.id
       LEFT JOIN doctors d ON a.admitting_doctor_id = d.id
       LEFT JOIN beds b ON a.bed_id = b.id
       WHERE a.id = $1`,
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ success: false, message: 'Admission not found' });
    res.json({ success: true, data: { admission: result.rows[0] } });
  } catch (error) {
    console.error('Error fetching admission:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// POST create admission / admission request
// - Doctor creates admission request ('requested') -> notifies nurse directly
// - Ward Nurse / Admin assigning a bed directly -> reserves bed ('bed_assigned') or admits immediately
router.post(
  '/',
  authenticate,
  authorize('admin', 'doctor', 'nurse', 'receptionist', 'super_admin', 'hospital_manager'),
  async (req, res) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const {
        patient_id,
        bed_id,
        admitting_doctor_id,
        encounter_id,
        diagnosis,
        treatment_plan,
        priority = 'routine',
        requested_ward,
        requested_bed_type,
        admission_notes,
        request_only = false,
      } = req.body;

      const parsedPatientId = Number(patient_id);
      if (!patient_id || !Number.isInteger(parsedPatientId) || parsedPatientId <= 0) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'A valid patient_id is required.' });
      }

      // Lock patient row to serialize concurrent admission checks for the same patient
      const patientLock = await client.query(
        'SELECT id, first_name, last_name FROM patients WHERE id = $1 FOR UPDATE',
        [parsedPatientId]
      );
      if (!patientLock.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Patient not found.' });
      }

      // Enforce invariant: one patient can have multiple historical admissions,
      // but AT MOST ONE active inpatient admission ('requested', 'bed_assigned', 'admitted').
      const activeAdmCheck = await client.query(
        `SELECT a.id, a.status, a.requested_ward, a.bed_id, b.bed_number
         FROM admissions a
         LEFT JOIN beds b ON b.id = a.bed_id
         WHERE a.patient_id = $1
           AND LOWER(COALESCE(a.status, '')) IN ('requested', 'bed_assigned', 'admitted')
         ORDER BY a.id ASC
         LIMIT 1`,
        [parsedPatientId]
      );
      if (activeAdmCheck.rows.length > 0) {
        const existingAdmission = activeAdmCheck.rows[0];
        const statusLabel = String(existingAdmission.status || '').replace(/_/g, ' ');
        const locationDetail = existingAdmission.bed_number
          ? ` (Bed ${existingAdmission.bed_number})`
          : existingAdmission.requested_ward
          ? ` (${existingAdmission.requested_ward})`
          : '';
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          code: 'DUPLICATE_ACTIVE_ADMISSION',
          message: `Patient already has an active inpatient admission #${existingAdmission.id} (${statusLabel}${locationDetail}). Discharge or cancel it before creating a new admission.`,
          data: { existingAdmission },
        });
      }

      let resolvedDoctorId = admitting_doctor_id || null;
      if (!resolvedDoctorId && req.user.role === 'doctor') {
        const docRow = await client.query('SELECT id FROM doctors WHERE user_id = $1 LIMIT 1', [req.user.id]);
        resolvedDoctorId = docRow.rows[0]?.id || null;
      }

      const isRequest =
        request_only === true ||
        !bed_id ||
        req.user.role === 'doctor';

      if (isRequest && !bed_id) {
        const result = await client.query(
          `INSERT INTO admissions (
             patient_id, bed_id, admitting_doctor_id, encounter_id,
             diagnosis, treatment_plan, priority, requested_ward, requested_bed_type,
             admission_notes, requested_by, requested_at, status
           )
           VALUES ($1, NULL, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW(), 'requested') RETURNING *`,
          [
            patient_id,
            resolvedDoctorId,
            encounter_id || null,
            diagnosis || null,
            treatment_plan || null,
            priority || 'routine',
            requested_ward || null,
            requested_bed_type || 'general',
            admission_notes || null,
            req.user.id,
          ]
        );

        await client.query('COMMIT');
        const created = result.rows[0];

        resolvePatientSummary(patient_id).then((pat) => {
          notifyRoles({
            roles: ['nurse'],
            patientId: patient_id,
            type: priority === 'emergency' || priority === 'urgent' ? 'alert' : 'admission',
            title: 'New Admission Request from Doctor',
            message: `${pat.name} requires inpatient admission${requested_ward ? ` (${requested_ward})` : ''}${diagnosis ? ` — ${diagnosis}` : ''}. Check bed availability and assign a bed.`,
            metadata: { admission_id: created.id, priority, requested_ward },
            excludeUserId: req.user.id,
          }).catch(() => {});
        }).catch(() => {});

        return res.status(201).json({ success: true, data: { admission: created } });
      }

      // Direct bed assignment path (Ward Nurse / Admin)
      if (bed_id) {
        const bedCheck = await client.query('SELECT id, ward, bed_number, status FROM beds WHERE id = $1 FOR UPDATE', [bed_id]);
        if (!bedCheck.rows.length) {
          await client.query('ROLLBACK');
          return res.status(404).json({ success: false, message: 'Selected bed not found' });
        }
        if (bedCheck.rows[0].status !== 'available') {
          await client.query('ROLLBACK');
          return res.status(409).json({ success: false, message: `Bed ${bedCheck.rows[0].bed_number} is currently ${bedCheck.rows[0].status}` });
        }
      }

      const initialStatus = bed_id ? 'bed_assigned' : 'admitted';
      const result = await client.query(
        `INSERT INTO admissions (
           patient_id, bed_id, admitting_doctor_id, encounter_id,
           diagnosis, treatment_plan, priority, requested_ward, requested_bed_type,
           admission_notes, requested_by, processed_by, processed_at, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11, NOW(), $12) RETURNING *`,
        [
          patient_id,
          bed_id || null,
          resolvedDoctorId,
          encounter_id || null,
          diagnosis || null,
          treatment_plan || null,
          priority || 'routine',
          requested_ward || null,
          requested_bed_type || null,
          admission_notes || null,
          req.user.id,
          initialStatus,
        ]
      );

      let bedInfo = null;
      if (bed_id) {
        const bedUpd = await client.query(
          `UPDATE beds SET status = 'reserved', updated_at = NOW() WHERE id = $1 RETURNING id, ward, bed_number`,
          [bed_id]
        );
        bedInfo = bedUpd.rows[0];
      }

      await client.query('COMMIT');
      const created = result.rows[0];

      resolvePatientSummary(patient_id).then((pat) => {
        const bedLabel = bedInfo ? `${bedInfo.ward} — Bed ${bedInfo.bed_number}` : 'Assigned Ward';
        notifyRoles({
          roles: ['nurse'],
          patientId: patient_id,
          type: 'admission',
          title: 'Bed Reserved — Incoming Ward Patient',
          message: `${pat.name} assigned to ${bedLabel}. Please prepare bed and confirm arrival.`,
          metadata: { admission_id: created.id, bed_id },
          excludeUserId: req.user.id,
        }).catch(() => {});

        notifyPatientUser({
          patientId: patient_id,
          type: 'admission',
          title: 'Inpatient Admission & Bed Assigned',
          message: `You have been assigned to ${bedLabel}${diagnosis ? ` (${diagnosis})` : ''}.`,
          metadata: { admission_id: created.id, bed_id },
        }).catch(() => {});
      }).catch(() => {});

      res.status(201).json({ success: true, data: { admission: created } });
    } catch (error) {
      await client.query('ROLLBACK');
      if (error && error.code === '23505') {
        return res.status(409).json({
          success: false,
          code: 'DUPLICATE_ACTIVE_ADMISSION',
          message: 'Patient already has an active inpatient admission. Discharge or cancel it before creating a new admission.',
        });
      }
      console.error('Error creating admission:', error);
      res.status(500).json({ success: false, message: 'Server error' });
    } finally {
      client.release();
    }
  }
);

// PUT /api/admissions/:id/assign-bed — Ward Nurse checks bed availability, assigns bed, and optionally confirms admission immediately
router.put(
  '/:id/assign-bed',
  authenticate,
  authorize('nurse', 'admin', 'super_admin', 'hospital_manager'),
  async (req, res) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { bed_id, notes, confirm_now = false } = req.body;
      if (!bed_id) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'bed_id is required' });
      }

      const admRes = await client.query('SELECT * FROM admissions WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!admRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Admission record not found' });
      }
      const existing = admRes.rows[0];
      if (!['requested', 'bed_assigned'].includes(existing.status)) {
        await client.query('ROLLBACK');
        const msg = existing.status === 'admitted'
          ? 'This patient is already admitted to a ward bed. Refresh the admissions list to view the current status.'
          : `Cannot assign bed when admission status is: ${existing.status}`;
        return res.status(400).json({ success: false, message: msg });
      }

      const bedRes = await client.query('SELECT * FROM beds WHERE id = $1 FOR UPDATE', [bed_id]);
      if (!bedRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Bed not found' });
      }
      const bed = bedRes.rows[0];
      if (bed.status !== 'available' && Number(existing.bed_id) !== Number(bed_id)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ success: false, message: `Bed ${bed.bed_number} is currently ${bed.status}` });
      }

      // Free old reserved bed if reassigning
      if (existing.bed_id && Number(existing.bed_id) !== Number(bed_id)) {
        await client.query(`UPDATE beds SET status = 'available', updated_at = NOW() WHERE id = $1 AND status = 'reserved'`, [existing.bed_id]);
      }

      const shouldConfirmNow = Boolean(confirm_now);
      const nextBedStatus = shouldConfirmNow ? 'occupied' : 'reserved';
      const nextAdmStatus = shouldConfirmNow ? 'admitted' : 'bed_assigned';

      await client.query(`UPDATE beds SET status = $1, updated_at = NOW() WHERE id = $2`, [nextBedStatus, bed_id]);
      const updatedRes = await client.query(
        shouldConfirmNow
          ? `UPDATE admissions
             SET bed_id = $1,
                 status = 'admitted',
                 admission_date = NOW(),
                 processed_by = $2,
                 processed_at = NOW(),
                 arrival_confirmed_by = $2,
                 arrival_confirmed_at = NOW(),
                 admission_notes = COALESCE($3, admission_notes),
                 updated_at = NOW()
             WHERE id = $4 RETURNING *`
          : `UPDATE admissions
             SET bed_id = $1,
                 status = 'bed_assigned',
                 processed_by = $2,
                 processed_at = NOW(),
                 admission_notes = COALESCE($3, admission_notes),
                 updated_at = NOW()
             WHERE id = $4 RETURNING *`,
        [bed_id, req.user.id, notes || null, req.params.id]
      );

      const updated = updatedRes.rows[0];
      if (shouldConfirmNow) {
        await keepLinkedConsultationInProgress(
          client,
          updated,
          req.user.id,
          'Patient admitted to ward — consultation remains In Progress until discharge'
        );
      }

      await client.query('COMMIT');

      resolvePatientSummary(existing.patient_id).then(async (pat) => {
        const bedLabel = `${bed.ward} — Bed ${bed.bed_number}`;
        notifyRoles({
          roles: ['nurse'],
          patientId: existing.patient_id,
          type: 'admission',
          title: shouldConfirmNow ? 'Patient Admitted — Bed Occupied' : 'Incoming Ward Admission — Bed Assigned',
          message: shouldConfirmNow
            ? `${pat.name} admitted directly to ${bedLabel}; bed is now occupied.`
            : `${pat.name} assigned to ${bedLabel}. Prepare room and confirm patient arrival.`,
          metadata: { admission_id: updated.id, bed_id: bed.id, ward: bed.ward, bed_number: bed.bed_number, status: nextAdmStatus },
          excludeUserId: req.user.id,
        }).catch(() => {});

        // Notify ONLY the admitting/requesting doctor if recorded
        const targetDoctorUserId = existing.admitting_doctor_id
          ? (await pool.query('SELECT user_id FROM doctors WHERE id = $1 LIMIT 1', [existing.admitting_doctor_id]).catch(() => ({ rows: [] }))).rows?.[0]?.user_id
          : existing.requested_by;
        if (targetDoctorUserId) {
          await notifyUsers({
            userIds: [targetDoctorUserId],
            patientId: existing.patient_id,
            type: 'admission',
            title: shouldConfirmNow ? 'Patient Admitted to Ward' : 'Admission Bed Assigned',
            message: shouldConfirmNow
              ? `${pat.name} has been admitted to ${bedLabel} (bed occupied).`
              : `${pat.name} has been assigned to ${bedLabel}.`,
            metadata: { admission_id: updated.id, bed_id: bed.id, status: nextAdmStatus },
            excludeUserId: req.user.id,
          }).catch(() => {});
        }

        notifyPatientUser({
          patientId: existing.patient_id,
          type: 'admission',
          title: shouldConfirmNow ? 'Admitted to Hospital Ward' : 'Hospital Bed Assigned',
          message: shouldConfirmNow
            ? `You have been admitted to ${bedLabel}.`
            : `Bed assigned for your admission: ${bedLabel}.`,
          metadata: { admission_id: updated.id, bed_id: bed.id },
        }).catch(() => {});
      }).catch(() => {});

      res.json({ success: true, data: { admission: updated, bed: { ...bed, status: nextBedStatus } } });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Error assigning bed:', error);
      res.status(500).json({ success: false, message: 'Server error' });
    } finally {
      client.release();
    }
  }
);

// PUT /api/admissions/:id/confirm-arrival — Ward Nurse receives patient, confirms arrival & occupies bed
router.put(
  '/:id/confirm-arrival',
  authenticate,
  authorize('nurse', 'admin', 'super_admin', 'hospital_manager'),
  async (req, res) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const admRes = await client.query('SELECT * FROM admissions WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!admRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Admission record not found' });
      }
      const existing = admRes.rows[0];
      if (!['bed_assigned', 'requested'].includes(existing.status)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: `Arrival already processed (status: ${existing.status})` });
      }
      if (!existing.bed_id) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Cannot confirm ward arrival before a Ward Nurse assigns a bed.' });
      }

      const bedUpd = await client.query(
        `UPDATE beds SET status = 'occupied', updated_at = NOW() WHERE id = $1 RETURNING id, ward, bed_number`,
        [existing.bed_id]
      );
      const bed = bedUpd.rows[0];

      const updatedRes = await client.query(
        `UPDATE admissions
         SET status = 'admitted',
             admission_date = NOW(),
             arrival_confirmed_by = $1,
             arrival_confirmed_at = NOW(),
             updated_at = NOW()
         WHERE id = $2 RETURNING *`,
        [req.user.id, req.params.id]
      );

      const updated = updatedRes.rows[0];
      await keepLinkedConsultationInProgress(
        client,
        updated,
        req.user.id,
        'Patient ward arrival confirmed — consultation remains In Progress until discharge'
      );

      await client.query('COMMIT');

      resolvePatientSummary(existing.patient_id).then(async (pat) => {
        const bedLabel = bed ? `${bed.ward} — Bed ${bed.bed_number}` : `Bed #${existing.bed_id}`;
        notifyRoles({
          roles: ['nurse'],
          patientId: existing.patient_id,
          type: 'admission',
          title: 'Ward Arrival Confirmed',
          message: `${pat.name} has arrived in ${bedLabel}; bed is now occupied.`,
          metadata: { admission_id: updated.id, bed_id: existing.bed_id },
          excludeUserId: req.user.id,
        }).catch(() => {});

        if (existing.admitting_doctor_id) {
          const docUser = await pool.query('SELECT user_id FROM doctors WHERE id = $1 LIMIT 1', [existing.admitting_doctor_id]).catch(() => ({ rows: [] }));
          const docUserId = docUser.rows?.[0]?.user_id;
          if (docUserId) {
            await notifyUsers({
              userIds: [docUserId],
              patientId: existing.patient_id,
              type: 'admission',
              title: 'Patient Admitted to Ward',
              message: `${pat.name} arrived and is settled in ${bedLabel}.`,
              metadata: { admission_id: updated.id, bed_id: existing.bed_id },
              excludeUserId: req.user.id,
            }).catch(() => {});
          }
        }
      }).catch(() => {});

      res.json({ success: true, data: { admission: updated, bed } });
    } catch (error) {
      await client.query('ROLLBACK');
      console.error('Error confirming ward arrival:', error);
      res.status(500).json({ success: false, message: 'Server error' });
    } finally {
      client.release();
    }
  }
);

// PUT discharge patient
router.put('/:id/discharge', authenticate, authorize('admin', 'doctor', 'nurse', 'super_admin', 'hospital_manager'), async (req, res) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { discharge_summary, total_charges, mark_cleaning = true } = req.body;

    const admRes = await client.query('SELECT * FROM admissions WHERE id = $1', [req.params.id]);
    if (admRes.rows.length === 0) return res.status(404).json({ success: false, message: 'Admission not found' });

    const result = await client.query(
      `UPDATE admissions SET status = 'discharged', discharge_date = NOW(),
        discharge_summary = $1, total_charges = $2, updated_at = NOW()
       WHERE id = $3 RETURNING *`,
      [discharge_summary || null, total_charges || 0, req.params.id]
    );

    const nextBedStatus = mark_cleaning ? 'cleaning' : 'available';
    let freedBed = null;
    if (admRes.rows[0].bed_id) {
      const freedRes = await client.query(
        `UPDATE beds SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
        [nextBedStatus, admRes.rows[0].bed_id]
      );
      freedBed = freedRes.rows?.[0] || null;
    }

    await client.query('COMMIT');

    const admRow = admRes.rows[0];
    // Note: intentionally do NOT finalize doctor_consultations or patient_encounters here.
    // Admission status and consultation status are separate; the doctor completes final
    // documentation and explicitly finalizes the consultation after discharge.
    resolvePatientSummary(admRow.patient_id).then(async (pat) => {
      notifyRoles({
        roles: ['nurse', 'cashier'],
        patientId: admRow.patient_id,
        type: 'discharge',
        title: 'Inpatient Discharged',
        message: `${pat.name} has been discharged${admRow.bed_id ? ` — bed marked ${nextBedStatus}` : ''}.`,
        metadata: { admission_id: admRow.id, bed_id: admRow.bed_id },
        excludeUserId: req.user.id
      }).catch(() => {});

      const targetDocUserId = admRow.admitting_doctor_id
        ? (await pool.query('SELECT user_id FROM doctors WHERE id = $1 LIMIT 1', [admRow.admitting_doctor_id]).catch(() => ({ rows: [] }))).rows?.[0]?.user_id
        : admRow.requested_by;
      if (targetDocUserId) {
        await notifyUsers({
          userIds: [targetDocUserId],
          patientId: admRow.patient_id,
          type: 'discharge',
          title: 'Patient Discharged — Ready to Finalize Consultation',
          message: `${pat.name} has been discharged from inpatient care. You may now complete final clinical documentation and finalize the encounter.`,
          metadata: { admission_id: admRow.id, encounter_id: admRow.encounter_id || null },
          excludeUserId: req.user.id
        }).catch(() => {});
      }

      notifyPatientUser({
        patientId: admRow.patient_id,
        type: 'discharge',
        title: 'Hospital Discharge Completed',
        message: 'Your inpatient discharge summary has been finalized.',
        metadata: { admission_id: admRow.id }
      }).catch(() => {});
    }).catch(() => {});

    if (freedBed && nextBedStatus === 'available') {
      notifyBedAvailableForPendingRequests(freedBed, req.user.id).catch(() => {});
    }

    res.json({ success: true, data: { admission: result.rows[0] } });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error discharging patient:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  } finally {
    client.release();
  }
});

// PUT update admission
router.put('/:id', authenticate, authorize('admin', 'doctor', 'nurse', 'super_admin', 'hospital_manager'), async (req, res) => {
  try {
    const { diagnosis, treatment_plan, bed_id } = req.body;
    const result = await pool.query(
      `UPDATE admissions SET
        diagnosis = COALESCE($1, diagnosis),
        treatment_plan = COALESCE($2, treatment_plan),
        bed_id = COALESCE($3, bed_id),
        updated_at = NOW()
       WHERE id = $4 RETURNING *`,
      [diagnosis || null, treatment_plan || null, bed_id || null, req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ success: false, message: 'Admission not found' });
    res.json({ success: true, data: { admission: result.rows[0] } });
  } catch (error) {
    if (error && error.code === '23505') {
      return res.status(409).json({
        success: false,
        code: 'DUPLICATE_ACTIVE_ADMISSION',
        message: 'Patient already has an active inpatient admission.',
      });
    }
    console.error('Error updating admission:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

module.exports = router;
