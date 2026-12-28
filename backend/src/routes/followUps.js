/**
 * Follow-Up Management Route
 * Alem Ketema Enat General Hospital Management System (AKEH-HMS)
 *
 * Reuses existing patients, doctors, patient_encounters, doctor_consultations,
 * appointments, notifications, and audit_logs — zero duplicate scheduling systems.
 */

const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const socketService = require('../services/socketService');
const { notifyRoles, notifyUsers, resolvePatientSummary } = require('../services/notificationService');
const { writeAuditLog } = require('../utils/auditLogger');

const VIEW_ROLES = ['doctor', 'receptionist', 'nurse', 'opd_coordinator', 'hospital_manager', 'admin', 'super_admin'];
const CREATE_ROLES = ['doctor', 'admin', 'super_admin'];
const EDIT_ROLES = ['doctor', 'receptionist', 'admin', 'super_admin'];
const CHECK_IN_ROLES = ['receptionist', 'nurse', 'admin', 'super_admin'];
const COMPLETE_ROLES = ['doctor', 'admin', 'super_admin'];
const MISSED_ROLES = ['receptionist', 'nurse', 'doctor', 'admin', 'super_admin'];
const CANCEL_ROLES = ['doctor', 'receptionist', 'admin', 'super_admin'];

const ALLOWED_PRIORITIES = ['routine', 'urgent', 'high'];
const ALLOWED_STATUSES = ['pending_schedule', 'scheduled', 'checked_in', 'completed', 'missed', 'cancelled'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const FOLLOW_UP_SELECT = `
  SELECT
    f.id,
    f.patient_id,
    f.doctor_id,
    f.source_encounter_id,
    f.follow_up_encounter_id,
    f.appointment_id,
    TO_CHAR(f.due_date, 'YYYY-MM-DD') AS due_date,
    f.preferred_time,
    f.reason,
    f.instructions,
    f.priority,
    f.status,
    f.outcome_notes,
    f.cancelled_reason,
    f.completed_at,
    f.cancelled_at,
    f.created_by,
    f.created_at,
    f.updated_at,
    (f.status IN ('pending_schedule', 'scheduled') AND f.due_date < CURRENT_DATE) AS is_overdue,
    (f.due_date = CURRENT_DATE) AS is_today,
    COALESCE(p.temporary_mrn, CONCAT('PAT-', LPAD(p.id::text, 4, '0'))) AS mrn,
    p.first_name AS patient_first_name,
    p.last_name AS patient_last_name,
    TRIM(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')) AS patient_name,
    p.phone AS patient_phone,
    p.gender AS patient_gender,
    TO_CHAR(p.date_of_birth, 'YYYY-MM-DD') AS patient_dob,
    TRIM(COALESCE(doc.first_name, '') || ' ' || COALESCE(doc.last_name, '')) AS doctor_name,
    doc.user_id AS doctor_user_id,
    doc.specialization AS doctor_specialization,
    dept.name AS department_name,
    se.encounter_number AS source_encounter_number,
    se.encounter_type AS source_encounter_type,
    fe.encounter_number AS follow_up_encounter_number,
    fe.status AS follow_up_encounter_status,
    a.status AS appointment_status,
    (a.appointment_date AT TIME ZONE 'UTC') AS appointment_date,
    TRIM(COALESCE(cu.first_name, '') || ' ' || COALESCE(cu.last_name, '')) AS created_by_name
  FROM follow_ups f
  JOIN patients p ON p.id = f.patient_id
  LEFT JOIN doctors doc ON doc.id = f.doctor_id
  LEFT JOIN departments dept ON dept.id = doc.department_id
  LEFT JOIN patient_encounters se ON se.id = f.source_encounter_id
  LEFT JOIN patient_encounters fe ON fe.id = f.follow_up_encounter_id
  LEFT JOIN appointments a ON a.id = f.appointment_id
  LEFT JOIN users cu ON cu.id = f.created_by
`;

function toNullableInt(val) {
  if (val === undefined || val === null || val === '') return null;
  const n = parseInt(String(val), 10);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function normalizePriority(raw) {
  const val = String(raw || 'routine').trim().toLowerCase();
  return ALLOWED_PRIORITIES.includes(val) ? val : 'routine';
}

function toAppointmentTimestamp(dueDate, preferredTime) {
  const timePart = preferredTime && TIME_RE.test(preferredTime) ? preferredTime : '09:00';
  return `${dueDate} ${timePart}:00`;
}

async function resolveDoctorForUser(db, userId) {
  if (!userId) return null;
  const res = await db.query(
    `SELECT id, user_id, first_name, last_name, department_id
     FROM doctors WHERE user_id = $1 LIMIT 1`,
    [userId]
  );
  return res.rows[0] || null;
}

async function getHydratedFollowUp(db, id) {
  const res = await db.query(`${FOLLOW_UP_SELECT} WHERE f.id = $1 LIMIT 1`, [id]);
  return res.rows[0] || null;
}

function emitFollowUpUpdate(payload) {
  try {
    if (typeof socketService.emitToRole !== 'function') return;
    const roles = ['doctor', 'receptionist', 'nurse', 'opd_coordinator', 'hospital_manager', 'admin', 'super_admin'];
    for (const r of roles) {
      socketService.emitToRole(r, 'follow_up:updated', payload);
    }
  } catch (err) {
    console.warn('Non-fatal follow_up socket emit warning:', err.message);
  }
}

/**
 * GET /api/follow-ups/doctors
 * Active doctors list for assigning follow-ups.
 */
router.get('/doctors', authenticate, authorize(...VIEW_ROLES), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT d.id,
              d.user_id,
              TRIM(COALESCE(d.first_name, '') || ' ' || COALESCE(d.last_name, '')) AS name,
              d.specialization,
              dept.name AS department_name
       FROM doctors d
       LEFT JOIN departments dept ON dept.id = d.department_id
       WHERE COALESCE(d.is_available, true) = true OR d.id IS NOT NULL
       ORDER BY d.first_name ASC, d.last_name ASC`
    );
    res.json({ doctors: result.rows });
  } catch (err) {
    console.error('GET /api/follow-ups/doctors error:', err.message);
    res.status(500).json({ error: 'Failed to load doctors list' });
  }
});

/**
 * GET /api/follow-ups
 * List follow-ups with filters and real DB summary counts.
 */
router.get('/', authenticate, authorize(...VIEW_ROLES), async (req, res) => {
  try {
    const {
      status,
      doctor_id,
      patient_id,
      encounter_id,
      scope = 'all',
      search,
      priority,
      page = '1',
      limit = '50'
    } = req.query;

    const conditions = ['1=1'];
    const params = [];
    let idx = 1;

    const userRole = String(req.user?.role || '').toLowerCase();
    const patientIdFilter = toNullableInt(patient_id);
    const encounterIdFilter = toNullableInt(encounter_id);
    const doctorIdFilter = toNullableInt(doctor_id);

    // Doctor default scope: own follow-ups, unless inspecting a specific patient/encounter chart
    let scopedDoctorId = doctorIdFilter;
    if (!scopedDoctorId && userRole === 'doctor' && !patientIdFilter && !encounterIdFilter && req.query.all !== 'true') {
      const ownDoc = await resolveDoctorForUser(pool, req.user.id);
      if (ownDoc) scopedDoctorId = ownDoc.id;
    }

    if (scopedDoctorId) {
      conditions.push(`f.doctor_id = $${idx++}::int`);
      params.push(scopedDoctorId);
    }
    if (patientIdFilter) {
      conditions.push(`f.patient_id = $${idx++}::int`);
      params.push(patientIdFilter);
    }
    if (encounterIdFilter) {
      conditions.push(`(f.source_encounter_id = $${idx}::int OR f.follow_up_encounter_id = $${idx}::int)`);
      params.push(encounterIdFilter);
      idx++;
    }

    const summaryWhere = conditions.join(' AND ');
    const summaryParams = [...params];

    // List-level filters
    if (status && ALLOWED_STATUSES.includes(String(status).toLowerCase())) {
      conditions.push(`LOWER(f.status) = $${idx++}::varchar`);
      params.push(String(status).toLowerCase());
    }

    if (priority && ALLOWED_PRIORITIES.includes(String(priority).toLowerCase())) {
      conditions.push(`LOWER(f.priority) = $${idx++}::varchar`);
      params.push(String(priority).toLowerCase());
    }

    const scopeKey = String(scope || 'all').toLowerCase();
    if (scopeKey === 'today') {
      conditions.push(`f.due_date = CURRENT_DATE AND f.status IN ('pending_schedule', 'scheduled', 'checked_in')`);
    } else if (scopeKey === 'overdue') {
      conditions.push(`f.due_date < CURRENT_DATE AND f.status IN ('pending_schedule', 'scheduled')`);
    } else if (scopeKey === 'upcoming') {
      conditions.push(`f.due_date > CURRENT_DATE AND f.status IN ('pending_schedule', 'scheduled')`);
    }

    if (search && String(search).trim()) {
      const term = `%${String(search).trim()}%`;
      conditions.push(`(
        p.first_name ILIKE $${idx}::text OR
        p.last_name ILIKE $${idx}::text OR
        CONCAT(p.first_name, ' ', p.last_name) ILIKE $${idx}::text OR
        COALESCE(p.temporary_mrn, CONCAT('PAT-', LPAD(p.id::text, 4, '0'))) ILIKE $${idx}::text OR
        COALESCE(p.phone, '') ILIKE $${idx}::text OR
        COALESCE(f.reason, '') ILIKE $${idx}::text OR
        COALESCE(doc.first_name || ' ' || doc.last_name, '') ILIKE $${idx}::text OR
        COALESCE(se.encounter_number, '') ILIKE $${idx}::text
      )`);
      params.push(term);
      idx++;
    }

    const pageNum = Math.max(1, parseInt(String(page), 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(String(limit), 10) || 50));
    const offset = (pageNum - 1) * limitNum;

    const whereClause = conditions.join(' AND ');

    const [rowsRes, countRes, summaryRes] = await Promise.all([
      pool.query(
        `${FOLLOW_UP_SELECT}
         WHERE ${whereClause}
         ORDER BY
           CASE
             WHEN f.status IN ('pending_schedule', 'scheduled') AND f.due_date < CURRENT_DATE THEN 0
             WHEN f.status IN ('pending_schedule', 'scheduled') AND f.due_date = CURRENT_DATE THEN 1
             WHEN f.status = 'checked_in' THEN 2
             WHEN f.status IN ('pending_schedule', 'scheduled') AND f.due_date > CURRENT_DATE THEN 3
             WHEN f.status = 'missed' THEN 4
             ELSE 5
           END ASC,
           f.due_date ASC,
           f.created_at DESC
         LIMIT $${idx}::int OFFSET $${idx + 1}::int`,
        [...params, limitNum, offset]
      ),
      pool.query(
        `SELECT COUNT(*)::int AS total
         FROM follow_ups f
         JOIN patients p ON p.id = f.patient_id
         LEFT JOIN doctors doc ON doc.id = f.doctor_id
         LEFT JOIN patient_encounters se ON se.id = f.source_encounter_id
         WHERE ${whereClause}`,
        params
      ),
      pool.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE f.due_date = CURRENT_DATE AND f.status IN ('pending_schedule', 'scheduled', 'checked_in'))::int AS today,
           COUNT(*) FILTER (WHERE f.due_date < CURRENT_DATE AND f.status IN ('pending_schedule', 'scheduled'))::int AS overdue,
           COUNT(*) FILTER (WHERE f.due_date > CURRENT_DATE AND f.status IN ('pending_schedule', 'scheduled'))::int AS upcoming,
           COUNT(*) FILTER (WHERE f.status IN ('pending_schedule', 'scheduled'))::int AS scheduled,
           COUNT(*) FILTER (WHERE f.status = 'checked_in')::int AS checked_in,
           COUNT(*) FILTER (WHERE f.status = 'completed')::int AS completed,
           COUNT(*) FILTER (WHERE f.status = 'missed')::int AS missed,
           COUNT(*) FILTER (WHERE f.status = 'cancelled')::int AS cancelled
         FROM follow_ups f
         WHERE ${summaryWhere}`,
        summaryParams
      )
    ]);

    res.json({
      followUps: rowsRes.rows,
      total: countRes.rows[0]?.total || 0,
      page: pageNum,
      limit: limitNum,
      summary: summaryRes.rows[0] || {
        total: 0, today: 0, overdue: 0, upcoming: 0,
        scheduled: 0, checked_in: 0, completed: 0, missed: 0, cancelled: 0
      },
      scopedDoctorId: scopedDoctorId || null
    });
  } catch (err) {
    console.error('GET /api/follow-ups error:', err.message);
    res.status(500).json({ error: 'Failed to load follow-ups' });
  }
});

/**
 * GET /api/follow-ups/:id
 */
router.get('/:id', authenticate, authorize(...VIEW_ROLES), async (req, res) => {
  try {
    const id = toNullableInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid follow-up ID' });

    const row = await getHydratedFollowUp(pool, id);
    if (!row) return res.status(404).json({ error: 'Follow-up not found' });

    res.json({ followUp: row });
  } catch (err) {
    console.error('GET /api/follow-ups/:id error:', err.message);
    res.status(500).json({ error: 'Failed to load follow-up' });
  }
});

/**
 * POST /api/follow-ups
 * Schedule a new follow-up (and linked appointment by default).
 */
router.post('/', authenticate, authorize(...CREATE_ROLES), async (req, res) => {
  const client = await pool.connect();
  try {
    const patientId = toNullableInt(req.body.patient_id ?? req.body.patientId);
    const sourceEncounterId = toNullableInt(req.body.source_encounter_id ?? req.body.encounter_id ?? req.body.encounterId);
    const dueDate = String(req.body.due_date ?? req.body.dueDate ?? '').trim();
    const preferredTimeRaw = req.body.preferred_time ?? req.body.preferredTime;
    const preferredTime = preferredTimeRaw && TIME_RE.test(String(preferredTimeRaw).trim())
      ? String(preferredTimeRaw).trim()
      : null;
    const reason = String(req.body.reason || '').trim();
    const instructions = String(req.body.instructions || '').trim() || null;
    const priority = normalizePriority(req.body.priority);
    const scheduleAppointment = req.body.schedule_appointment !== false && req.body.scheduleAppointment !== false;
    const syncConsultation = req.body.sync_consultation !== false;

    if (!patientId) return res.status(400).json({ error: 'Valid patient_id is required' });
    if (!DATE_RE.test(dueDate)) return res.status(400).json({ error: 'Valid due_date (YYYY-MM-DD) is required' });
    if (!reason) return res.status(400).json({ error: 'Follow-up reason is required' });

    let doctorId = toNullableInt(req.body.doctor_id ?? req.body.doctorId);
    if (!doctorId && String(req.user?.role || '').toLowerCase() === 'doctor') {
      const ownDoc = await resolveDoctorForUser(client, req.user.id);
      if (ownDoc) doctorId = ownDoc.id;
    }

    await client.query('BEGIN');

    // Verify patient exists
    const patRes = await client.query(
      `SELECT id, first_name, last_name, temporary_mrn FROM patients WHERE id = $1 LIMIT 1`,
      [patientId]
    );
    if (!patRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Patient not found' });
    }

    // Duplicate prevention: one open follow-up per patient + due_date + source_encounter
    const dupRes = await client.query(
      `SELECT id, status, TO_CHAR(due_date, 'YYYY-MM-DD') AS due_date
       FROM follow_ups
       WHERE patient_id = $1::int
         AND due_date = $2::date
         AND COALESCE(source_encounter_id, -1) = COALESCE($3::int, -1)
         AND status IN ('pending_schedule', 'scheduled', 'checked_in')
       LIMIT 1`,
      [patientId, dueDate, sourceEncounterId]
    );
    if (dupRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: `An active follow-up already exists for this patient on ${dueDate} (#${dupRes.rows[0].id}).`,
        existing_id: dupRes.rows[0].id
      });
    }

    let doctorUserId = null;
    if (doctorId) {
      const docRes = await client.query(
        `SELECT id, user_id FROM doctors WHERE id = $1 LIMIT 1`,
        [doctorId]
      );
      if (!docRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Assigned doctor not found' });
      }
      doctorUserId = docRes.rows[0].user_id;
    }

    // Optionally create a real linked appointments row
    let appointmentId = null;
    const status = (scheduleAppointment && doctorId) ? 'scheduled' : 'pending_schedule';
    if (scheduleAppointment && doctorId) {
      const apptRes = await client.query(
        `INSERT INTO appointments (patient_id, doctor_id, appointment_date, status, reason, notes)
         VALUES ($1::int, $2::int, $3::timestamp, 'scheduled', $4::text, $5::text)
         RETURNING id`,
        [
          patientId,
          doctorId,
          toAppointmentTimestamp(dueDate, preferredTime),
          `Follow-up: ${reason}`,
          instructions
        ]
      );
      appointmentId = apptRes.rows[0]?.id || null;
    }

    const insertRes = await client.query(
      `INSERT INTO follow_ups (
         patient_id, doctor_id, source_encounter_id, appointment_id,
         due_date, preferred_time, reason, instructions, priority, status, created_by
       )
       VALUES (
         $1::int, $2::int, $3::int, $4::int,
         $5::date, $6::varchar, $7::text, $8::text, $9::varchar, $10::varchar, $11::int
       )
       RETURNING id`,
      [
        patientId, doctorId, sourceEncounterId, appointmentId,
        dueDate, preferredTime, reason, instructions, priority, status, req.user.id
      ]
    );
    const followUpId = insertRes.rows[0].id;

    // Sync plain-text follow_up_instructions on doctor_consultations if present
    if (sourceEncounterId && syncConsultation) {
      const summaryLine = `Follow-up scheduled for ${dueDate}${preferredTime ? ` at ${preferredTime}` : ''}: ${reason}${instructions ? ` — ${instructions}` : ''}`;
      await client.query(
        `UPDATE doctor_consultations
         SET follow_up_instructions = CASE
               WHEN COALESCE(TRIM(follow_up_instructions), '') = '' THEN $2::text
               WHEN follow_up_instructions LIKE '%' || $3::text || '%' THEN follow_up_instructions
               ELSE follow_up_instructions || ' | ' || $2::text
             END
         WHERE encounter_id = $1::int`,
        [sourceEncounterId, summaryLine, dueDate]
      ).catch(() => {});
    }

    await writeAuditLog({
      db: client,
      req,
      res,
      action: 'FOLLOW_UP_CREATED',
      entityType: 'follow_up',
      entityId: followUpId,
      newValues: {
        patient_id: patientId,
        doctor_id: doctorId,
        source_encounter_id: sourceEncounterId,
        appointment_id: appointmentId,
        due_date: dueDate,
        preferred_time: preferredTime,
        priority,
        status,
        reason
      }
    });

    await client.query('COMMIT');

    const hydrated = await getHydratedFollowUp(pool, followUpId);
    const patSummary = await resolvePatientSummary(patientId);
    const patLabel = `${patSummary.name || hydrated?.patient_name || 'Patient'} (${hydrated?.mrn || `PAT-${patientId}`})`;

    // Notify Reception + ONLY the assigned doctor (never broadcast to all doctors)
    await notifyRoles({
      roles: ['receptionist'],
      patientId,
      type: 'appointment',
      title: priority === 'urgent' || priority === 'high' ? 'Urgent Follow-Up Scheduled' : 'Follow-Up Scheduled',
      message: `${patLabel} scheduled for follow-up on ${dueDate}${preferredTime ? ` at ${preferredTime}` : ''}: ${reason}`,
      metadata: { follow_up_id: followUpId, due_date: dueDate, appointment_id: appointmentId },
      excludeUserId: req.user.id,
      refreshRoles: true
    });

    if (doctorUserId && Number(doctorUserId) !== Number(req.user.id)) {
      await notifyUsers({
        userIds: [doctorUserId],
        patientId,
        type: 'appointment',
        title: 'Follow-Up Assigned to You',
        message: `${patLabel} has a follow-up scheduled for ${dueDate}${preferredTime ? ` at ${preferredTime}` : ''}: ${reason}`,
        metadata: { follow_up_id: followUpId, due_date: dueDate, appointment_id: appointmentId }
      });
    }

    emitFollowUpUpdate({ action: 'created', followUp: hydrated });

    res.status(201).json({
      message: 'Follow-up scheduled successfully',
      followUp: hydrated
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /api/follow-ups error:', err.message);
    res.status(500).json({ error: 'Failed to schedule follow-up' });
  } finally {
    client.release();
  }
});

/**
 * PUT /api/follow-ups/:id
 * Update or reschedule a follow-up (keeps linked appointment in sync).
 */
router.put('/:id', authenticate, authorize(...EDIT_ROLES), async (req, res) => {
  const client = await pool.connect();
  try {
    const id = toNullableInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid follow-up ID' });

    await client.query('BEGIN');

    const existingRes = await client.query(
      `SELECT * FROM follow_ups WHERE id = $1::int FOR UPDATE`,
      [id]
    );
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Follow-up not found' });
    }
    const existing = existingRes.rows[0];

    if (['completed', 'cancelled'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Cannot modify a ${existing.status} follow-up.` });
    }

    const oldDueDate = existing.due_date instanceof Date
      ? existing.due_date.toISOString().slice(0, 10)
      : String(existing.due_date).slice(0, 10);

    const newDueDate = req.body.due_date !== undefined ? String(req.body.due_date).trim() : oldDueDate;
    if (!DATE_RE.test(newDueDate)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Invalid due_date format (expected YYYY-MM-DD)' });
    }

    let newPreferredTime = existing.preferred_time;
    if (req.body.preferred_time !== undefined) {
      const t = String(req.body.preferred_time || '').trim();
      newPreferredTime = t && TIME_RE.test(t) ? t : null;
    }

    const newReason = req.body.reason !== undefined ? String(req.body.reason).trim() : existing.reason;
    if (!newReason) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Follow-up reason cannot be empty' });
    }

    const newInstructions = req.body.instructions !== undefined
      ? (String(req.body.instructions || '').trim() || null)
      : existing.instructions;

    const newPriority = req.body.priority !== undefined
      ? normalizePriority(req.body.priority)
      : existing.priority;

    const newDoctorId = req.body.doctor_id !== undefined
      ? toNullableInt(req.body.doctor_id)
      : existing.doctor_id;

    let doctorUserId = null;
    if (newDoctorId) {
      const docRes = await client.query(`SELECT id, user_id FROM doctors WHERE id = $1::int LIMIT 1`, [newDoctorId]);
      if (!docRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Selected doctor not found' });
      }
      doctorUserId = docRes.rows[0].user_id;
    }

    const dateOrTimeChanged = newDueDate !== oldDueDate || newPreferredTime !== existing.preferred_time;
    let newStatus = existing.status;
    if (existing.status === 'missed' && dateOrTimeChanged) {
      newStatus = newDoctorId ? 'scheduled' : 'pending_schedule';
    } else if (existing.status === 'pending_schedule' && newDoctorId) {
      newStatus = 'scheduled';
    }

    let appointmentId = existing.appointment_id;
    if (appointmentId && newDoctorId) {
      await client.query(
        `UPDATE appointments
         SET doctor_id = $2::int,
             appointment_date = $3::timestamp,
             reason = $4::text,
             notes = $5::text,
             status = CASE WHEN $6::boolean THEN 'rescheduled' ELSE status END,
             updated_at = NOW()
         WHERE id = $1::int`,
        [
          appointmentId,
          newDoctorId,
          toAppointmentTimestamp(newDueDate, newPreferredTime),
          `Follow-up: ${newReason}`,
          newInstructions,
          Boolean(dateOrTimeChanged)
        ]
      );
    } else if (!appointmentId && newDoctorId && req.body.schedule_appointment !== false) {
      const apptRes = await client.query(
        `INSERT INTO appointments (patient_id, doctor_id, appointment_date, status, reason, notes)
         VALUES ($1::int, $2::int, $3::timestamp, 'scheduled', $4::text, $5::text)
         RETURNING id`,
        [
          existing.patient_id,
          newDoctorId,
          toAppointmentTimestamp(newDueDate, newPreferredTime),
          `Follow-up: ${newReason}`,
          newInstructions
        ]
      );
      appointmentId = apptRes.rows[0]?.id || null;
      if (newStatus === 'pending_schedule') newStatus = 'scheduled';
    }

    await client.query(
      `UPDATE follow_ups
       SET doctor_id = $2::int,
           appointment_id = $3::int,
           due_date = $4::date,
           preferred_time = $5::varchar,
           reason = $6::text,
           instructions = $7::text,
           priority = $8::varchar,
           status = $9::varchar,
           updated_at = NOW()
       WHERE id = $1::int`,
      [
        id, newDoctorId, appointmentId, newDueDate, newPreferredTime,
        newReason, newInstructions, newPriority, newStatus
      ]
    );

    await writeAuditLog({
      db: client,
      req,
      res,
      action: dateOrTimeChanged ? 'FOLLOW_UP_RESCHEDULED' : 'FOLLOW_UP_UPDATED',
      entityType: 'follow_up',
      entityId: id,
      oldValues: {
        due_date: oldDueDate,
        preferred_time: existing.preferred_time,
        doctor_id: existing.doctor_id,
        status: existing.status,
        priority: existing.priority
      },
      newValues: {
        due_date: newDueDate,
        preferred_time: newPreferredTime,
        doctor_id: newDoctorId,
        status: newStatus,
        priority: newPriority
      }
    });

    await client.query('COMMIT');

    const hydrated = await getHydratedFollowUp(pool, id);
    const patLabel = `${hydrated?.patient_name || 'Patient'} (${hydrated?.mrn || `PAT-${existing.patient_id}`})`;

    if (dateOrTimeChanged) {
      if (doctorUserId && Number(doctorUserId) !== Number(req.user.id)) {
        await notifyUsers({
          userIds: [doctorUserId],
          patientId: existing.patient_id,
          type: 'appointment',
          title: 'Follow-Up Rescheduled',
          message: `${patLabel} follow-up moved from ${oldDueDate} to ${newDueDate}${newPreferredTime ? ` at ${newPreferredTime}` : ''}.`,
          metadata: { follow_up_id: id, due_date: newDueDate }
        });
      }
      if (String(req.user.role).toLowerCase() !== 'receptionist') {
        await notifyRoles({
          roles: ['receptionist'],
          patientId: existing.patient_id,
          type: 'appointment',
          title: 'Follow-Up Rescheduled',
          message: `${patLabel} follow-up moved from ${oldDueDate} to ${newDueDate}${newPreferredTime ? ` at ${newPreferredTime}` : ''}.`,
          metadata: { follow_up_id: id, due_date: newDueDate },
          excludeUserId: req.user.id
        });
      }
    }

    emitFollowUpUpdate({ action: 'updated', followUp: hydrated });

    res.json({
      message: dateOrTimeChanged ? 'Follow-up rescheduled' : 'Follow-up updated',
      followUp: hydrated
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('PUT /api/follow-ups/:id error:', err.message);
    res.status(500).json({ error: 'Failed to update follow-up' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/follow-ups/:id/check-in
 * Checks the patient in for their follow-up, creates a new outpatient encounter
 * queued for triage, links it to the follow-up, and confirms the appointment.
 */
router.post('/:id/check-in', authenticate, authorize(...CHECK_IN_ROLES), async (req, res) => {
  const client = await pool.connect();
  try {
    const id = toNullableInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid follow-up ID' });

    await client.query('BEGIN');

    const existingRes = await client.query(
      `SELECT * FROM follow_ups WHERE id = $1::int FOR UPDATE`,
      [id]
    );
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Follow-up not found' });
    }
    const existing = existingRes.rows[0];

    if (existing.status === 'checked_in' && existing.follow_up_encounter_id) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        error: 'Patient is already checked in for this follow-up.',
        encounter_id: existing.follow_up_encounter_id
      });
    }
    if (['completed', 'cancelled'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Cannot check in a ${existing.status} follow-up.` });
    }

    const encInsert = await client.query(
      `INSERT INTO patient_encounters (
         patient_id, encounter_type, status, intake_pathway, billing_status, arrival_notes, created_by
       )
       VALUES ($1::int, 'outpatient', 'waiting_for_triage', 'follow_up', 'pending', $2::text, $3::int)
       RETURNING id`,
      [
        existing.patient_id,
        `Follow-up visit (#${id}): ${existing.reason}`,
        req.user.id
      ]
    );
    const newEncounterId = encInsert.rows[0].id;
    const encNumber = `ENC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(newEncounterId).padStart(4, '0')}`;
    await client.query(
      `UPDATE patient_encounters SET encounter_number = $1::varchar WHERE id = $2::int`,
      [encNumber, newEncounterId]
    );

    await client.query(
      `UPDATE follow_ups
       SET follow_up_encounter_id = $2::int,
           status = 'checked_in',
           updated_at = NOW()
       WHERE id = $1::int`,
      [id, newEncounterId]
    );

    if (existing.appointment_id) {
      await client.query(
        `UPDATE appointments SET status = 'confirmed', updated_at = NOW() WHERE id = $1::int`,
        [existing.appointment_id]
      );
    }

    await writeAuditLog({
      db: client,
      req,
      res,
      action: 'FOLLOW_UP_CHECKED_IN',
      entityType: 'follow_up',
      entityId: id,
      oldValues: { status: existing.status },
      newValues: {
        status: 'checked_in',
        follow_up_encounter_id: newEncounterId,
        encounter_number: encNumber
      }
    });

    await client.query('COMMIT');

    const hydrated = await getHydratedFollowUp(pool, id);
    const patLabel = `${hydrated?.patient_name || 'Patient'} (${hydrated?.mrn || `PAT-${existing.patient_id}`})`;

    await notifyRoles({
      roles: ['nurse'],
      patientId: existing.patient_id,
      type: 'system',
      title: 'Follow-Up Patient Waiting for Triage',
      message: `${patLabel} checked in for follow-up (${encNumber}): ${existing.reason}`,
      metadata: { follow_up_id: id, encounter_id: newEncounterId, encounter_number: encNumber, stage: 'triage' },
      excludeUserId: req.user.id,
      refreshRoles: true
    });

    if (hydrated?.doctor_user_id) {
      await notifyUsers({
        userIds: [hydrated.doctor_user_id],
        patientId: existing.patient_id,
        type: 'appointment',
        title: 'Follow-Up Patient Checked In',
        message: `${patLabel} has arrived for their follow-up (${encNumber}) and is queued for triage.`,
        metadata: { follow_up_id: id, encounter_id: newEncounterId, encounter_number: encNumber }
      });
    }

    emitFollowUpUpdate({ action: 'checked_in', followUp: hydrated });

    res.json({
      message: `Patient checked in and sent to triage (${encNumber})`,
      followUp: hydrated,
      encounter: { id: newEncounterId, encounter_number: encNumber }
    });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /api/follow-ups/:id/check-in error:', err.message);
    res.status(500).json({ error: 'Failed to check in follow-up patient' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/follow-ups/:id/complete
 */
router.post('/:id/complete', authenticate, authorize(...COMPLETE_ROLES), async (req, res) => {
  const client = await pool.connect();
  try {
    const id = toNullableInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid follow-up ID' });

    const outcomeNotes = String(req.body.outcome_notes ?? req.body.notes ?? '').trim() || null;

    await client.query('BEGIN');

    const existingRes = await client.query(`SELECT * FROM follow_ups WHERE id = $1::int FOR UPDATE`, [id]);
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Follow-up not found' });
    }
    const existing = existingRes.rows[0];

    if (['completed', 'cancelled'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Follow-up is already ${existing.status}.` });
    }

    await client.query(
      `UPDATE follow_ups
       SET status = 'completed',
           outcome_notes = COALESCE($2::text, outcome_notes),
           completed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1::int`,
      [id, outcomeNotes]
    );

    if (existing.appointment_id) {
      await client.query(
        `UPDATE appointments SET status = 'completed', updated_at = NOW() WHERE id = $1::int`,
        [existing.appointment_id]
      );
    }

    await writeAuditLog({
      db: client,
      req,
      res,
      action: 'FOLLOW_UP_COMPLETED',
      entityType: 'follow_up',
      entityId: id,
      oldValues: { status: existing.status },
      newValues: { status: 'completed', outcome_notes: outcomeNotes }
    });

    await client.query('COMMIT');

    const hydrated = await getHydratedFollowUp(pool, id);
    await notifyRoles({
      roles: ['receptionist'],
      patientId: existing.patient_id,
      type: 'appointment',
      title: 'Follow-Up Completed',
      message: `${hydrated?.patient_name || 'Patient'} follow-up (#${id}) marked completed.`,
      metadata: { follow_up_id: id },
      excludeUserId: req.user.id,
      refreshRoles: false
    });

    emitFollowUpUpdate({ action: 'completed', followUp: hydrated });

    res.json({ message: 'Follow-up marked as completed', followUp: hydrated });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /api/follow-ups/:id/complete error:', err.message);
    res.status(500).json({ error: 'Failed to complete follow-up' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/follow-ups/:id/missed
 */
router.post('/:id/missed', authenticate, authorize(...MISSED_ROLES), async (req, res) => {
  const client = await pool.connect();
  try {
    const id = toNullableInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid follow-up ID' });

    const note = String(req.body.outcome_notes ?? req.body.reason ?? '').trim() || 'Patient did not attend scheduled follow-up';

    await client.query('BEGIN');

    const existingRes = await client.query(`SELECT * FROM follow_ups WHERE id = $1::int FOR UPDATE`, [id]);
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Follow-up not found' });
    }
    const existing = existingRes.rows[0];

    if (!['pending_schedule', 'scheduled'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Cannot mark a ${existing.status} follow-up as missed.` });
    }

    await client.query(
      `UPDATE follow_ups
       SET status = 'missed',
           outcome_notes = $2::text,
           updated_at = NOW()
       WHERE id = $1::int`,
      [id, note]
    );

    if (existing.appointment_id) {
      await client.query(
        `UPDATE appointments SET status = 'cancelled', notes = COALESCE(notes || E'\\n', '') || $2::text, updated_at = NOW() WHERE id = $1::int`,
        [existing.appointment_id, `[Missed] ${note}`]
      );
    }

    await writeAuditLog({
      db: client,
      req,
      res,
      action: 'FOLLOW_UP_MISSED',
      entityType: 'follow_up',
      entityId: id,
      oldValues: { status: existing.status },
      newValues: { status: 'missed', outcome_notes: note }
    });

    await client.query('COMMIT');

    const hydrated = await getHydratedFollowUp(pool, id);
    const patLabel = `${hydrated?.patient_name || 'Patient'} (${hydrated?.mrn || `PAT-${existing.patient_id}`})`;

    if (hydrated?.doctor_user_id && Number(hydrated.doctor_user_id) !== Number(req.user.id)) {
      await notifyUsers({
        userIds: [hydrated.doctor_user_id],
        patientId: existing.patient_id,
        type: 'appointment',
        title: 'Follow-Up Missed',
        message: `${patLabel} missed their follow-up scheduled for ${hydrated.due_date}.`,
        metadata: { follow_up_id: id }
      });
    }
    await notifyRoles({
      roles: ['receptionist'],
      patientId: existing.patient_id,
      type: 'appointment',
      title: 'Missed Follow-Up — Needs Reschedule',
      message: `${patLabel} missed their follow-up on ${hydrated?.due_date}. Please contact patient to reschedule.`,
      metadata: { follow_up_id: id },
      excludeUserId: req.user.id,
      refreshRoles: false
    });

    emitFollowUpUpdate({ action: 'missed', followUp: hydrated });

    res.json({ message: 'Follow-up marked as missed', followUp: hydrated });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /api/follow-ups/:id/missed error:', err.message);
    res.status(500).json({ error: 'Failed to mark follow-up as missed' });
  } finally {
    client.release();
  }
});

/**
 * POST /api/follow-ups/:id/cancel
 */
router.post('/:id/cancel', authenticate, authorize(...CANCEL_ROLES), async (req, res) => {
  const client = await pool.connect();
  try {
    const id = toNullableInt(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid follow-up ID' });

    const cancelledReason = String(req.body.reason ?? req.body.cancelled_reason ?? '').trim();
    if (!cancelledReason) {
      return res.status(400).json({ error: 'A cancellation reason is required' });
    }

    await client.query('BEGIN');

    const existingRes = await client.query(`SELECT * FROM follow_ups WHERE id = $1::int FOR UPDATE`, [id]);
    if (!existingRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Follow-up not found' });
    }
    const existing = existingRes.rows[0];

    if (['completed', 'cancelled'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: `Follow-up is already ${existing.status}.` });
    }

    await client.query(
      `UPDATE follow_ups
       SET status = 'cancelled',
           cancelled_reason = $2::text,
           cancelled_at = NOW(),
           updated_at = NOW()
       WHERE id = $1::int`,
      [id, cancelledReason]
    );

    if (existing.appointment_id) {
      await client.query(
        `UPDATE appointments SET status = 'cancelled', notes = COALESCE(notes || E'\\n', '') || $2::text, updated_at = NOW() WHERE id = $1::int`,
        [existing.appointment_id, `[Cancelled] ${cancelledReason}`]
      );
    }

    await writeAuditLog({
      db: client,
      req,
      res,
      action: 'FOLLOW_UP_CANCELLED',
      entityType: 'follow_up',
      entityId: id,
      oldValues: { status: existing.status },
      newValues: { status: 'cancelled', cancelled_reason: cancelledReason }
    });

    await client.query('COMMIT');

    const hydrated = await getHydratedFollowUp(pool, id);
    const patLabel = `${hydrated?.patient_name || 'Patient'} (${hydrated?.mrn || `PAT-${existing.patient_id}`})`;

    if (hydrated?.doctor_user_id && Number(hydrated.doctor_user_id) !== Number(req.user.id)) {
      await notifyUsers({
        userIds: [hydrated.doctor_user_id],
        patientId: existing.patient_id,
        type: 'appointment',
        title: 'Follow-Up Cancelled',
        message: `${patLabel} follow-up on ${hydrated.due_date} was cancelled: ${cancelledReason}`,
        metadata: { follow_up_id: id }
      });
    }
    if (String(req.user.role).toLowerCase() !== 'receptionist') {
      await notifyRoles({
        roles: ['receptionist'],
        patientId: existing.patient_id,
        type: 'appointment',
        title: 'Follow-Up Cancelled',
        message: `${patLabel} follow-up on ${hydrated?.due_date} was cancelled: ${cancelledReason}`,
        metadata: { follow_up_id: id },
        excludeUserId: req.user.id,
        refreshRoles: false
      });
    }

    emitFollowUpUpdate({ action: 'cancelled', followUp: hydrated });

    res.json({ message: 'Follow-up cancelled', followUp: hydrated });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('POST /api/follow-ups/:id/cancel error:', err.message);
    res.status(500).json({ error: 'Failed to cancel follow-up' });
  } finally {
    client.release();
  }
});

module.exports = router;
