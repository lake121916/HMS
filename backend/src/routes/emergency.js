const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');
const socketService = require('../services/socketService');
const { notifyRoles, notifyUsers, resolvePatientSummary } = require('../services/notificationService');
const { findEmergencyDepartmentAndDoctors } = require('../utils/emergencyRouting');
const { writeAuditLog } = require('../utils/auditLogger');

const EMERGENCY_ESI_PRIORITIES = ['resuscitation', 'emergency', 'urgent', 'less_urgent', 'non_urgent', 'normal', 'critical'];

function normalizeEsiPriority(raw) {
  const val = String(raw || '').toLowerCase().trim();
  if (val === 'critical') return 'emergency';
  if (val === 'normal' || val === 'routine') return 'non_urgent';
  if (EMERGENCY_ESI_PRIORITIES.includes(val)) return val;
  return null;
}

function isCriticalEsi(priority) {
  const p = String(priority || '').toLowerCase().trim();
  return p === 'resuscitation' || p === 'emergency' || p === 'critical';
}

function computeSafeBmi(weightVal, heightVal) {
  const w = weightVal !== undefined && weightVal !== null && weightVal !== '' ? Number(weightVal) : null;
  const h = heightVal !== undefined && heightVal !== null && heightVal !== '' ? Number(heightVal) : null;
  if (!w || !h || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const heightCm = h < 3 ? h * 100 : h;
  const bmi = +(w / Math.pow(heightCm / 100, 2)).toFixed(2);
  return Number.isFinite(bmi) && bmi > 0 && bmi < 1000 ? bmi : null;
}

function classifyEmergencyBucket(row) {
  const st = String(row.status || '').toUpperCase();
  const disp = String(row.disposition_type || '').toLowerCase();
  const hasActiveAdm = Boolean(row.active_admission_id);

  if (st === 'TRANSFERRED' || disp === 'transferred_facility') return 'transferred';
  if (['DISCHARGED', 'COMPLETED', 'PAID'].includes(st)) return 'discharged';
  if (st === 'CANCELLED' || st === 'NO_SHOW') return 'cancelled';
  if (hasActiveAdm) return 'admitted';
  if (['REGISTERED', 'WAITING_FOR_TRIAGE'].includes(st)) return 'waiting_for_triage';
  if (st === 'IN_TRIAGE') return 'in_triage';
  if (['WAITING_FOR_CONSULTATION', 'WAITING_FOR_DOCTOR', 'DOCTOR_ASSIGNED', 'DEPARTMENT_ASSIGNED', 'WAITING_FOR_OPD_COORDINATOR', 'WAITING_FOR_VITALS', 'RECORDING_VITALS', 'VITALS_COMPLETED', 'TRIAGE_COMPLETED'].includes(st)) {
    return 'awaiting_doctor';
  }
  return 'in_treatment';
}

const ESCALATION_THRESHOLDS_MIN = {
  resuscitation: Math.max(1, parseInt(process.env.ED_ESCALATE_RESUSCITATION_MIN || '2', 10) || 2),
  emergency: Math.max(1, parseInt(process.env.ED_ESCALATE_EMERGENCY_MIN || '5', 10) || 5),
  critical: Math.max(1, parseInt(process.env.ED_ESCALATE_EMERGENCY_MIN || '5', 10) || 5),
  urgent: Math.max(1, parseInt(process.env.ED_ESCALATE_URGENT_MIN || '15', 10) || 15),
  less_urgent: Math.max(1, parseInt(process.env.ED_ESCALATE_ROUTINE_MIN || '30', 10) || 30),
  non_urgent: Math.max(1, parseInt(process.env.ED_ESCALATE_ROUTINE_MIN || '30', 10) || 30),
  normal: Math.max(1, parseInt(process.env.ED_ESCALATE_ROUTINE_MIN || '30', 10) || 30)
};

function getEscalationThresholdMinutes(priority) {
  const key = String(priority || 'emergency').toLowerCase().trim();
  return ESCALATION_THRESHOLDS_MIN[key] || ESCALATION_THRESHOLDS_MIN.emergency;
}

function mapClinicalStatusLabel(encounterStatus, hasActiveAdmission) {
  const st = String(encounterStatus || '').toUpperCase();
  if (st === 'TRANSFERRED') return 'Transferred';
  if (['DISCHARGED', 'COMPLETED', 'PAID'].includes(st)) return 'Discharged';
  if (hasActiveAdmission) return 'Admitted';
  if (['REGISTERED', 'WAITING_FOR_TRIAGE'].includes(st)) return 'Awaiting Triage';
  if (st === 'IN_TRIAGE') return 'Triage In Progress';
  if (['WAITING_FOR_CONSULTATION', 'WAITING_FOR_DOCTOR', 'DOCTOR_ASSIGNED', 'DEPARTMENT_ASSIGNED', 'WAITING_FOR_OPD_COORDINATOR', 'WAITING_FOR_VITALS', 'RECORDING_VITALS', 'VITALS_COMPLETED', 'TRIAGE_COMPLETED'].includes(st)) {
    return 'Awaiting Emergency Doctor';
  }
  return 'Treatment In Progress';
}

function mapAlertStatusLabel(alertStatus) {
  const st = String(alertStatus || '').toLowerCase();
  if (st === 'active') return 'New';
  if (st === 'acknowledged' || st === 'in_assessment') return 'Acknowledged';
  if (st === 'escalated') return 'Escalated';
  if (st === 'resolved') return 'Resolved';
  return 'New';
}

function decorateAlertRow(row) {
  if (!row) return null;
  const effectivePriority = String(row.triage_priority || row.priority || 'emergency').toLowerCase().trim();
  const thresholdMin = getEscalationThresholdMinutes(effectivePriority);
  const waitSince = row.triage_assessed_at && ['WAITING_FOR_CONSULTATION', 'WAITING_FOR_DOCTOR'].includes(String(row.encounter_status || '').toUpperCase())
    ? row.triage_assessed_at
    : row.created_at;
  const waitMs = Math.max(0, Date.now() - new Date(waitSince).getTime());
  const waitMinutes = Math.floor(waitMs / 60000);
  const isResolved = String(row.status || '').toLowerCase() === 'resolved';
  const isOverdue = !isResolved && waitMinutes >= thresholdMin;
  return {
    ...row,
    effective_priority: effectivePriority,
    escalation_threshold_minutes: thresholdMin,
    wait_since: waitSince,
    wait_minutes: waitMinutes,
    is_overdue: isOverdue,
    alert_status_label: mapAlertStatusLabel(row.status),
    clinical_status_label: mapClinicalStatusLabel(row.encounter_status, Boolean(row.active_admission_id))
  };
}

// Query helper to fetch fully hydrated alert record
async function getHydratedAlert(clientOrPool, alertId) {
  const query = `
    SELECT 
      ea.*,
      pe.encounter_number,
      pe.status AS encounter_status,
      (pe.created_at AT TIME ZONE 'UTC') AS encounter_created_at,
      COALESCE(p.temporary_mrn, CONCAT('PAT-', LPAD(p.id::text, 4, '0'))) AS mrn,
      p.temporary_mrn,
      p.is_unidentified,
      p.first_name,
      p.last_name,
      p.date_of_birth,
      p.gender,
      p.phone,
      p.blood_type,
      p.allergies,
      d.name AS department_name,
      u_ack.first_name || ' ' || u_ack.last_name AS acknowledged_by_name,
      u_ass.first_name || ' ' || u_ass.last_name AS in_assessment_by_name,
      u_res.first_name || ' ' || u_res.last_name AS resolved_by_name,
      COALESCE(ea_assign.doctor_id, pe.emergency_claimed_by) AS assigned_doctor_id,
      dr.user_id AS assigned_doctor_user_id,
      NULLIF(TRIM(COALESCE(dr.first_name, '') || ' ' || COALESCE(dr.last_name, '')), '') AS assigned_doctor_name,
      adm.id AS active_admission_id,
      adm.status AS active_admission_status,
      ta.priority AS triage_priority,
      (ta.assessed_at AT TIME ZONE 'UTC') AS triage_assessed_at,
      ta.temperature,
      ta.blood_pressure_systolic,
      ta.blood_pressure_diastolic,
      ta.heart_rate,
      ta.respiratory_rate,
      ta.oxygen_saturation,
      ta.chief_complaint,
      ta.preliminary_observations
    FROM emergency_alerts ea
    JOIN patient_encounters pe ON pe.id = ea.encounter_id
    JOIN patients p ON p.id = ea.patient_id
    LEFT JOIN departments d ON d.id = ea.department_id
    LEFT JOIN users u_ack ON u_ack.id = ea.acknowledged_by
    LEFT JOIN users u_ass ON u_ass.id = ea.in_assessment_by
    LEFT JOIN users u_res ON u_res.id = ea.resolved_by
    LEFT JOIN LATERAL (
      SELECT doctor_id FROM encounter_assignments
      WHERE encounter_id = ea.encounter_id
      ORDER BY assigned_at DESC NULLS LAST, id DESC
      LIMIT 1
    ) ea_assign ON true
    LEFT JOIN doctors dr ON dr.id = COALESCE(ea_assign.doctor_id, pe.emergency_claimed_by)
    LEFT JOIN LATERAL (
      SELECT id, status FROM admissions
      WHERE (encounter_id = ea.encounter_id OR patient_id = ea.patient_id)
        AND LOWER(COALESCE(status, '')) IN ('requested', 'bed_assigned', 'admitted')
      ORDER BY id DESC LIMIT 1
    ) adm ON true
    LEFT JOIN LATERAL (
      SELECT priority, assessed_at, temperature, blood_pressure_systolic, blood_pressure_diastolic,
             heart_rate, respiratory_rate, oxygen_saturation,
             chief_complaint, preliminary_observations
      FROM triage_assessments
      WHERE encounter_id = ea.encounter_id
      ORDER BY assessed_at DESC NULLS LAST, id DESC
      LIMIT 1
    ) ta ON true
    WHERE ea.id = $1
  `;
  const res = await clientOrPool.query(query, [alertId]);
  return decorateAlertRow(res.rows[0] || null);
}

// ── 1. GET /api/emergency/active ──────────────────────────────────────────────
router.get(
  '/active',
  authenticate,
  authorize('doctor', 'nurse', 'opd_coordinator', 'admin', 'super_admin', 'hospital_manager', 'receptionist'),
  async (req, res) => {
    try {
      // Auto-escalate unacknowledged alerts based on priority-specific hospital thresholds
      const activeAlertsRes = await pool.query(
        `SELECT ea.id, ea.priority, ea.patient_id, ea.encounter_id, ea.created_at,
                ta.priority AS triage_priority
         FROM emergency_alerts ea
         LEFT JOIN LATERAL (
           SELECT priority FROM triage_assessments
           WHERE encounter_id = ea.encounter_id
           ORDER BY assessed_at DESC NULLS LAST, id DESC
           LIMIT 1
         ) ta ON true
         WHERE ea.status = 'active'`
      );

      for (const row of activeAlertsRes.rows || []) {
        const effPrio = row.triage_priority || row.priority || 'emergency';
        const thresholdMin = getEscalationThresholdMinutes(effPrio);
        const ageMs = Date.now() - new Date(row.created_at).getTime();
        if (ageMs > thresholdMin * 60 * 1000) {
          const upd = await pool.query(
            `UPDATE emergency_alerts 
             SET status = 'escalated', 
                 escalation_level = escalation_level + 1,
                 last_escalated_at = NOW(),
                 updated_at = NOW()
             WHERE id = $1 AND status = 'active'
             RETURNING id`,
            [row.id]
          );
          if (upd.rows.length) {
            await pool.query(
              `INSERT INTO emergency_audit_logs (alert_id, action, notes)
               VALUES ($1, 'escalated', $2)`,
              [row.id, `System auto-escalation: ${String(effPrio).toUpperCase()} alert unacknowledged beyond ${thresholdMin}m threshold`]
            ).catch(() => {});
          }
        }
      }

      const query = `
        SELECT 
          ea.*,
          pe.encounter_number,
          pe.status AS encounter_status,
          (pe.created_at AT TIME ZONE 'UTC') AS encounter_created_at,
          COALESCE(p.temporary_mrn, CONCAT('PAT-', LPAD(p.id::text, 4, '0'))) AS mrn,
          p.temporary_mrn,
          p.is_unidentified,
          p.first_name,
          p.last_name,
          p.date_of_birth,
          p.gender,
          p.phone,
          p.blood_type,
          p.allergies,
          d.name AS department_name,
          u_ack.first_name || ' ' || u_ack.last_name AS acknowledged_by_name,
          u_ass.first_name || ' ' || u_ass.last_name AS in_assessment_by_name,
          COALESCE(ea_assign.doctor_id, pe.emergency_claimed_by) AS assigned_doctor_id,
          dr.user_id AS assigned_doctor_user_id,
          NULLIF(TRIM(COALESCE(dr.first_name, '') || ' ' || COALESCE(dr.last_name, '')), '') AS assigned_doctor_name,
          adm.id AS active_admission_id,
          adm.status AS active_admission_status,
          ta.priority AS triage_priority,
          (ta.assessed_at AT TIME ZONE 'UTC') AS triage_assessed_at,
          ta.temperature,
          ta.blood_pressure_systolic,
          ta.blood_pressure_diastolic,
          ta.heart_rate,
          ta.respiratory_rate,
          ta.oxygen_saturation,
          ta.chief_complaint,
          ta.preliminary_observations
        FROM emergency_alerts ea
        JOIN patient_encounters pe ON pe.id = ea.encounter_id
        JOIN patients p ON p.id = ea.patient_id
        LEFT JOIN departments d ON d.id = ea.department_id
        LEFT JOIN users u_ack ON u_ack.id = ea.acknowledged_by
        LEFT JOIN users u_ass ON u_ass.id = ea.in_assessment_by
        LEFT JOIN LATERAL (
          SELECT doctor_id FROM encounter_assignments
          WHERE encounter_id = ea.encounter_id
          ORDER BY assigned_at DESC NULLS LAST, id DESC
          LIMIT 1
        ) ea_assign ON true
        LEFT JOIN doctors dr ON dr.id = COALESCE(ea_assign.doctor_id, pe.emergency_claimed_by)
        LEFT JOIN LATERAL (
          SELECT id, status FROM admissions
          WHERE (encounter_id = ea.encounter_id OR patient_id = ea.patient_id)
            AND LOWER(COALESCE(status, '')) IN ('requested', 'bed_assigned', 'admitted')
          ORDER BY id DESC LIMIT 1
        ) adm ON true
        LEFT JOIN LATERAL (
          SELECT priority, assessed_at, temperature, blood_pressure_systolic, blood_pressure_diastolic,
                 heart_rate, respiratory_rate, oxygen_saturation,
                 chief_complaint, preliminary_observations
          FROM triage_assessments
          WHERE encounter_id = ea.encounter_id
          ORDER BY assessed_at DESC NULLS LAST, id DESC
          LIMIT 1
        ) ta ON true
        WHERE ea.status IN ('active', 'acknowledged', 'in_assessment', 'escalated')
        ORDER BY 
          CASE LOWER(COALESCE(ta.priority, ea.priority))
               WHEN 'resuscitation' THEN 1
               WHEN 'emergency' THEN 2
               WHEN 'critical' THEN 2
               WHEN 'urgent' THEN 3
               WHEN 'less_urgent' THEN 4
               ELSE 5 END,
          ea.created_at ASC
      `;

      const result = await pool.query(query);
      const decorated = (result.rows || []).map(decorateAlertRow);
      res.json({
        success: true,
        count: decorated.length,
        thresholds: ESCALATION_THRESHOLDS_MIN,
        data: decorated
      });
    } catch (err) {
      console.error('Error fetching active emergency alerts:', err);
      res.status(500).json({ success: false, message: 'Server error retrieving emergency queue' });
    }
  }
);

// ── 2. POST /api/emergency/alerts ─────────────────────────────────────────────
router.post(
  '/alerts',
  authenticate,
  authorize('nurse', 'doctor', 'admin', 'super_admin', 'hospital_manager', 'receptionist'),
  async (req, res) => {
    const { encounter_id, patient_id, department_id, priority = 'emergency', reason } = req.body;
    if (!encounter_id || !patient_id || !reason) {
      return res.status(400).json({
        success: false,
        message: 'encounter_id, patient_id, and reason are required'
      });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const encCheck = await client.query('SELECT id, patient_id FROM patient_encounters WHERE id = $1', [encounter_id]);
      if (!encCheck.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Encounter not found' });
      }

      // Check if active alert already exists for this encounter
      const existing = await client.query(
        `SELECT id FROM emergency_alerts 
         WHERE encounter_id = $1 AND status IN ('active', 'acknowledged', 'in_assessment', 'escalated')`,
        [encounter_id]
      );

      let alertId;
      if (existing.rows.length) {
        alertId = existing.rows[0].id;
        await client.query(
          `UPDATE emergency_alerts 
           SET priority = $1, reason = $2, updated_at = NOW() 
           WHERE id = $3`,
          [priority, reason, alertId]
        );
      } else {
        const ins = await client.query(
          `INSERT INTO emergency_alerts 
             (encounter_id, patient_id, department_id, priority, reason, status, created_by)
           VALUES ($1, $2, $3, $4, $5, 'active', $6)
           RETURNING id`,
          [encounter_id, patient_id, department_id || null, priority, reason, req.user.id]
        );
        alertId = ins.rows[0].id;
      }

      await client.query(
        `INSERT INTO emergency_audit_logs (alert_id, action, performed_by, notes)
         VALUES ($1, 'created', $2, $3)`,
        [alertId, req.user.id, `Emergency alert flagged: ${priority}. Reason: ${reason}`]
      );

      await client.query('COMMIT');

      const hydrated = await getHydratedAlert(pool, alertId);

      // Broadcast via socket
      const alertPayload = {
        type: 'emergency_alert',
        alert: hydrated,
        timestamp: new Date().toISOString()
      };
      socketService.emitToRole('doctor', 'emergency:alert', alertPayload);
      socketService.emitToRole('nurse', 'emergency:alert', alertPayload);
      socketService.emitToRole('super_admin', 'emergency:alert', alertPayload);
      socketService.emitToRole('admin', 'emergency:alert', alertPayload);
      socketService.emitToRole('hospital_manager', 'emergency:alert', alertPayload);
      socketService.broadcast('emergency:alert', alertPayload);

      resolvePatientSummary(patient_id).then((pat) => {
        notifyRoles({
          roles: ['doctor', 'nurse', 'opd_coordinator', 'hospital_manager', 'admin', 'super_admin'],
          patientId: patient_id,
          type: 'alert',
          title: 'CODE RED Emergency Alert',
          message: `${pat.name}: ${reason} (Priority: ${priority}).`,
          metadata: { emergency_alert_id: alertId, encounter_id, priority },
          excludeUserId: req.user.id
        }).catch(() => {});
      }).catch(() => {});

      res.status(201).json({
        success: true,
        message: 'Emergency alert created and broadcast to clinical team',
        data: hydrated
      });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Error creating emergency alert:', err);
      res.status(500).json({ success: false, message: 'Server error creating emergency alert' });
    } finally {
      client.release();
    }
  }
);

// ── 3. PUT /api/emergency/alerts/:id/acknowledge ──────────────────────────────
router.put(
  '/alerts/:id/acknowledge',
  authenticate,
  authorize('doctor', 'nurse', 'admin', 'super_admin', 'hospital_manager'),
  async (req, res) => {
    const { id } = req.params;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const alertRes = await client.query('SELECT * FROM emergency_alerts WHERE id = $1 FOR UPDATE', [id]);
      if (!alertRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Emergency alert not found' });
      }

      const alert = alertRes.rows[0];
      if (alert.status === 'resolved') {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'Cannot acknowledge a resolved emergency alert' });
      }

      await client.query(
        `UPDATE emergency_alerts 
         SET status = 'acknowledged', 
             acknowledged_by = $1, 
             acknowledged_at = NOW(), 
             updated_at = NOW()
         WHERE id = $2`,
        [req.user.id, id]
      );

      await client.query(
        `INSERT INTO emergency_audit_logs (alert_id, action, performed_by, notes)
         VALUES ($1, 'acknowledged', $2, 'Emergency alert acknowledged by clinician')`,
        [id, req.user.id]
      );

      await client.query('COMMIT');

      const hydrated = await getHydratedAlert(pool, id);

      const payload = {
        type: 'emergency_acknowledged',
        alert: hydrated,
        acknowledgedBy: req.user.id,
        timestamp: new Date().toISOString()
      };
      socketService.broadcast('emergency:acknowledged', payload);

      res.json({
        success: true,
        message: 'Emergency acknowledged successfully',
        data: hydrated
      });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Error acknowledging emergency alert:', err);
      res.status(500).json({ success: false, message: 'Server error acknowledging alert' });
    } finally {
      client.release();
    }
  }
);

// ── 4. PUT /api/emergency/alerts/:id/begin-assessment ─────────────────────────
router.put(
  '/alerts/:id/begin-assessment',
  authenticate,
  authorize('doctor', 'admin', 'super_admin'),
  async (req, res) => {
    const { id } = req.params;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const alertRes = await client.query('SELECT * FROM emergency_alerts WHERE id = $1 FOR UPDATE', [id]);
      if (!alertRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Emergency alert not found' });
      }

      await client.query(
        `UPDATE emergency_alerts 
         SET status = 'in_assessment', 
             in_assessment_by = $1, 
             in_assessment_at = NOW(),
             acknowledged_by = COALESCE(acknowledged_by, $1),
             acknowledged_at = COALESCE(acknowledged_at, NOW()),
             updated_at = NOW()
         WHERE id = $2`,
        [req.user.id, id]
      );

      await client.query(
        `INSERT INTO emergency_audit_logs (alert_id, action, performed_by, notes)
         VALUES ($1, 'assessment_started', $2, 'Doctor commenced immediate clinical assessment')`,
        [id, req.user.id]
      );

      await client.query('COMMIT');

      const hydrated = await getHydratedAlert(pool, id);

      const payload = {
        type: 'emergency_in_assessment',
        alert: hydrated,
        doctor: req.user.id,
        timestamp: new Date().toISOString()
      };
      socketService.broadcast('emergency:in_assessment', payload);

      res.json({
        success: true,
        message: 'Emergency assessment commenced',
        data: hydrated
      });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Error starting emergency assessment:', err);
      res.status(500).json({ success: false, message: 'Server error commencing assessment' });
    } finally {
      client.release();
    }
  }
);

// ── 5. PUT /api/emergency/alerts/:id/escalate ─────────────────────────────────
router.put(
  '/alerts/:id/escalate',
  authenticate,
  authorize('doctor', 'nurse', 'admin', 'super_admin', 'hospital_manager'),
  async (req, res) => {
    const { id } = req.params;
    const { reason = 'Clinician escalated emergency call' } = req.body;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const alertRes = await client.query('SELECT * FROM emergency_alerts WHERE id = $1 FOR UPDATE', [id]);
      if (!alertRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Emergency alert not found' });
      }

      await client.query(
        `UPDATE emergency_alerts 
         SET status = 'escalated', 
             escalation_level = escalation_level + 1,
             last_escalated_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [id]
      );

      await client.query(
        `INSERT INTO emergency_audit_logs (alert_id, action, performed_by, notes)
         VALUES ($1, 'escalated', $2, $3)`,
        [id, req.user.id, reason]
      );

      await client.query('COMMIT');

      const hydrated = await getHydratedAlert(pool, id);

      const payload = {
        type: 'emergency_escalated',
        alert: hydrated,
        escalatedBy: req.user.id,
        reason,
        timestamp: new Date().toISOString()
      };
      socketService.broadcast('emergency:escalated', payload);

      res.json({
        success: true,
        message: 'Emergency alert escalated',
        data: hydrated
      });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Error escalating emergency alert:', err);
      res.status(500).json({ success: false, message: 'Server error escalating alert' });
    } finally {
      client.release();
    }
  }
);

// ── 6. PUT /api/emergency/alerts/:id/resolve ──────────────────────────────────
router.put(
  '/alerts/:id/resolve',
  authenticate,
  authorize('doctor', 'admin', 'super_admin', 'hospital_manager'),
  async (req, res) => {
    const { id } = req.params;
    const { resolution_notes } = req.body;

    if (!resolution_notes) {
      return res.status(400).json({ success: false, message: 'resolution_notes is required to close emergency' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const alertRes = await client.query('SELECT * FROM emergency_alerts WHERE id = $1 FOR UPDATE', [id]);
      if (!alertRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Emergency alert not found' });
      }

      await client.query(
        `UPDATE emergency_alerts 
         SET status = 'resolved', 
             resolved_by = $1, 
             resolved_at = NOW(),
             resolution_notes = $2,
             updated_at = NOW()
         WHERE id = $3`,
        [req.user.id, resolution_notes, id]
      );

      await client.query(
        `INSERT INTO emergency_audit_logs (alert_id, action, performed_by, notes)
         VALUES ($1, 'resolved', $2, $3)`,
        [id, req.user.id, `Resolution: ${resolution_notes}`]
      );

      await client.query('COMMIT');

      const hydrated = await getHydratedAlert(pool, id);

      const payload = {
        type: 'emergency_resolved',
        alert: hydrated,
        resolvedBy: req.user.id,
        timestamp: new Date().toISOString()
      };
      socketService.broadcast('emergency:resolved', payload);

      res.json({
        success: true,
        message: 'Emergency resolved and closed',
        data: hydrated
      });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Error resolving emergency alert:', err);
      res.status(500).json({ success: false, message: 'Server error resolving alert' });
    } finally {
      client.release();
    }
  }
);

// ── 7. GET /api/emergency/alerts/:id/history ──────────────────────────────────
router.get(
  '/alerts/:id/history',
  authenticate,
  authorize('doctor', 'nurse', 'admin', 'super_admin', 'hospital_manager'),
  async (req, res) => {
    try {
      const { id } = req.params;
      const result = await pool.query(
        `SELECT 
           eal.*,
           u.first_name || ' ' || u.last_name AS performed_by_name,
           u.role AS performed_by_role
         FROM emergency_audit_logs eal
         LEFT JOIN users u ON u.id = eal.performed_by
         WHERE eal.alert_id = $1
         ORDER BY eal.created_at ASC`,
        [id]
      );

      res.json({
        success: true,
        data: result.rows
      });
    } catch (err) {
      console.error('Error retrieving emergency history:', err);
      res.status(500).json({ success: false, message: 'Server error retrieving emergency audit history' });
    }
  }
);

// ── 8. GET /api/emergency/dashboard — Dedicated Emergency Department board ────
const ED_VIEW_ROLES = [
  'super_admin', 'admin', 'hospital_manager', 'receptionist',
  'nurse', 'doctor', 'lab_technician', 'radiology_technician',
  'pharmacist', 'cashier'
];

router.get('/dashboard', authenticate, authorize(...ED_VIEW_ROLES), async (req, res) => {
  try {
    const {
      search = '',
      priority = 'all',
      bucket = 'all',
      date_range = 'all',
      limit = 200
    } = req.query;

    const params = [];
    let dateClause = '';
    const dr = String(date_range || 'all').toLowerCase();
    if (dr === 'today') {
      dateClause = `AND (pe.created_at >= CURRENT_DATE OR pe.updated_at >= CURRENT_DATE OR UPPER(pe.status) NOT IN ('COMPLETED','DISCHARGED','CANCELLED','PAID','NO_SHOW','TRANSFERRED'))`;
    } else if (dr === '7d') {
      dateClause = `AND (pe.created_at >= NOW() - INTERVAL '7 days' OR UPPER(pe.status) NOT IN ('COMPLETED','DISCHARGED','CANCELLED','PAID','NO_SHOW','TRANSFERRED'))`;
    } else if (dr === '30d') {
      dateClause = `AND (pe.created_at >= NOW() - INTERVAL '30 days' OR UPPER(pe.status) NOT IN ('COMPLETED','DISCHARGED','CANCELLED','PAID','NO_SHOW','TRANSFERRED'))`;
    }

    const lim = Math.min(300, Math.max(10, parseInt(limit, 10) || 200));
    params.push(lim);

    const rowsRes = await pool.query(`
      SELECT
        pe.id,
        pe.encounter_number,
        pe.patient_id,
        pe.encounter_type,
        pe.intake_pathway,
        pe.billing_status,
        pe.status,
        pe.arrival_method,
        pe.arrival_notes,
        pe.disposition_type,
        pe.disposition_notes,
        pe.transfer_facility,
        pe.transfer_reason,
        pe.transfer_handover,
        pe.transfer_confirmed_at,
        pe.disposed_at,
        pe.emergency_claimed_by,
        pe.emergency_claimed_at,
        (pe.created_at AT TIME ZONE 'UTC') AS created_at,
        (pe.updated_at AT TIME ZONE 'UTC') AS updated_at,
        p.first_name,
        p.last_name,
        p.date_of_birth,
        p.estimated_age,
        p.gender,
        p.phone,
        p.blood_type,
        p.allergies,
        p.is_unidentified,
        p.temporary_mrn,
        p.registration_incomplete,
        COALESCE(p.temporary_mrn, CONCAT('PAT-', LPAD(p.id::text, 4, '0'))) AS mrn,
        ta.id AS triage_id,
        ta.priority AS triage_priority,
        ta.chief_complaint,
        ta.warning_signs,
        ta.preliminary_observations,
        ta.fast_track_stabilization,
        (ta.assessed_at AT TIME ZONE 'UTC') AS triage_assessed_at,
        COALESCE(v.temperature, ta.temperature) AS temperature,
        COALESCE(v.blood_pressure_systolic, ta.blood_pressure_systolic) AS blood_pressure_systolic,
        COALESCE(v.blood_pressure_diastolic, ta.blood_pressure_diastolic) AS blood_pressure_diastolic,
        COALESCE(v.heart_rate, ta.heart_rate) AS heart_rate,
        COALESCE(v.respiratory_rate, ta.respiratory_rate) AS respiratory_rate,
        COALESCE(v.oxygen_saturation, ta.oxygen_saturation) AS oxygen_saturation,
        COALESCE(v.pain_score, ta.pain_score) AS pain_score,
        COALESCE(ea.doctor_id, pe.emergency_claimed_by) AS assigned_doctor_id,
        NULLIF(TRIM(COALESCE(dr.first_name, '') || ' ' || COALESCE(dr.last_name, '')), '') AS assigned_doctor_name,
        d.name AS department_name,
        alert.id AS active_alert_id,
        alert.status AS active_alert_status,
        alert.priority AS active_alert_priority,
        alert.escalation_level,
        adm.id AS active_admission_id,
        adm.status AS active_admission_status,
        COALESCE(b.ward, adm.requested_ward) AS active_admission_ward,
        b.bed_number AS active_admission_bed_number,
        COALESCE((SELECT COUNT(*)::int FROM lab_tests lt WHERE lt.encounter_id = pe.id), 0) AS lab_count,
        COALESCE((SELECT COUNT(*)::int FROM lab_tests lt WHERE lt.encounter_id = pe.id AND lt.status = 'completed'), 0) AS lab_completed_count,
        COALESCE((SELECT COUNT(*)::int FROM radiology_orders ro WHERE ro.encounter_id = pe.id), 0) AS radiology_count,
        COALESCE((SELECT COUNT(*)::int FROM radiology_orders ro WHERE ro.encounter_id = pe.id AND ro.status = 'completed'), 0) AS radiology_completed_count,
        COALESCE((SELECT COUNT(*)::int FROM prescriptions pr WHERE pr.encounter_id = pe.id), 0) AS rx_count,
        COALESCE((SELECT COUNT(*)::int FROM prescriptions pr WHERE pr.encounter_id = pe.id AND pr.is_dispensed = true), 0) AS rx_dispensed_count,
        COALESCE((SELECT SUM(total_amount)::numeric(12,2) FROM invoices inv WHERE inv.encounter_id = pe.id AND inv.status = 'deferred'), 0) AS deferred_amount,
        ref_active.id AS active_referral_id,
        ref_active.status AS active_referral_status,
        ref_active.receiving_facility AS active_referral_facility
      FROM patient_encounters pe
      JOIN patients p ON p.id = pe.patient_id
      LEFT JOIN LATERAL (
        SELECT * FROM triage_assessments
        WHERE encounter_id = pe.id
        ORDER BY assessed_at DESC NULLS LAST, id DESC
        LIMIT 1
      ) ta ON true
      LEFT JOIN LATERAL (
        SELECT * FROM vitals
        WHERE encounter_id = pe.id
        ORDER BY recorded_at DESC NULLS LAST, id DESC
        LIMIT 1
      ) v ON true
      LEFT JOIN LATERAL (
        SELECT department_id, doctor_id FROM encounter_assignments
        WHERE encounter_id = pe.id
        ORDER BY assigned_at DESC NULLS LAST, id DESC
        LIMIT 1
      ) ea ON true
      LEFT JOIN doctors dr ON dr.id = COALESCE(ea.doctor_id, pe.emergency_claimed_by)
      LEFT JOIN departments d ON d.id = ea.department_id
      LEFT JOIN LATERAL (
        SELECT id, status, priority, escalation_level
        FROM emergency_alerts
        WHERE encounter_id = pe.id AND status IN ('active', 'acknowledged', 'in_assessment', 'escalated')
        ORDER BY created_at DESC LIMIT 1
      ) alert ON true
      LEFT JOIN LATERAL (
        SELECT id, status, requested_ward, bed_id
        FROM admissions
        WHERE (encounter_id = pe.id OR patient_id = pe.patient_id)
          AND LOWER(COALESCE(status, '')) IN ('requested', 'bed_assigned', 'admitted')
        ORDER BY id DESC LIMIT 1
      ) adm ON true
      LEFT JOIN beds b ON b.id = adm.bed_id
      LEFT JOIN LATERAL (
        SELECT id, status, receiving_facility
        FROM opd_referrals
        WHERE encounter_id = pe.id
          AND LOWER(status) IN ('pending', 'awaiting_acceptance', 'accepted', 'transport_arranged', 'in_progress')
        ORDER BY id DESC LIMIT 1
      ) ref_active ON true
      WHERE (LOWER(COALESCE(pe.encounter_type, '')) = 'emergency' OR LOWER(COALESCE(pe.intake_pathway, '')) = 'emergency' OR alert.id IS NOT NULL)
        ${dateClause}
      ORDER BY
        CASE LOWER(COALESCE(ta.priority, 'pending'))
          WHEN 'resuscitation' THEN 1
          WHEN 'emergency' THEN 2
          WHEN 'critical' THEN 2
          WHEN 'urgent' THEN 3
          WHEN 'less_urgent' THEN 4
          WHEN 'non_urgent' THEN 5
          WHEN 'normal' THEN 5
          ELSE 6
        END,
        pe.created_at ASC
      LIMIT $1
    `, params);

    const enriched = rowsRes.rows.map((r) => {
      const effectiveBucket = classifyEmergencyBucket(r);
      const effectivePriority = r.triage_priority ? normalizeEsiPriority(r.triage_priority) || r.triage_priority : null;
      const isCritical = isCriticalEsi(effectivePriority) || isCriticalEsi(r.active_alert_priority);
      const canSeeClinical = !['receptionist', 'cashier'].includes(req.user.role);
      return {
        ...r,
        status: String(r.status || '').toLowerCase(),
        allergies: canSeeClinical ? r.allergies : undefined,
        bucket: effectiveBucket,
        effective_priority: effectivePriority || 'pending_assessment',
        is_critical: isCritical && !['discharged', 'transferred', 'cancelled'].includes(effectiveBucket),
        wait_minutes: Math.max(0, Math.round((Date.now() - new Date(r.created_at).getTime()) / 60000))
      };
    });

    const summary = {
      total_active: enriched.filter((e) => !['discharged', 'transferred', 'cancelled'].includes(e.bucket)).length,
      waiting_for_triage: enriched.filter((e) => e.bucket === 'waiting_for_triage').length,
      in_triage: enriched.filter((e) => e.bucket === 'in_triage').length,
      awaiting_doctor: enriched.filter((e) => e.bucket === 'awaiting_doctor').length,
      in_treatment: enriched.filter((e) => e.bucket === 'in_treatment').length,
      critical: enriched.filter((e) => e.is_critical).length,
      admitted: enriched.filter((e) => e.bucket === 'admitted').length,
      discharged_recent: enriched.filter((e) => e.bucket === 'discharged').length,
      transferred_recent: enriched.filter((e) => e.bucket === 'transferred').length,
      unidentified_count: enriched.filter((e) => e.is_unidentified && !['discharged', 'transferred', 'cancelled'].includes(e.bucket)).length
    };

    const q = String(search || '').trim().toLowerCase();
    const prioFilter = String(priority || 'all').toLowerCase().trim();
    const bucketFilter = String(bucket || 'all').toLowerCase().trim();

    const filtered = enriched.filter((item) => {
      if (bucketFilter && bucketFilter !== 'all') {
        if (bucketFilter === 'active') {
          if (['discharged', 'transferred', 'cancelled'].includes(item.bucket)) return false;
        } else if (bucketFilter === 'critical') {
          if (!item.is_critical) return false;
        } else if (bucketFilter === 'discharged_transferred') {
          if (!['discharged', 'transferred'].includes(item.bucket)) return false;
        } else if (item.bucket !== bucketFilter) {
          return false;
        }
      }

      if (prioFilter && prioFilter !== 'all') {
        if (prioFilter === 'critical') {
          if (!item.is_critical) return false;
        } else if (item.effective_priority !== prioFilter) {
          return false;
        }
      }

      if (q) {
        const hay = [
          item.first_name,
          item.last_name,
          item.mrn,
          item.temporary_mrn,
          item.encounter_number,
          item.phone,
          item.chief_complaint
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });

    const recentActivitiesRes = await pool.query(`
      SELECT
        eal.id,
        eal.alert_id,
        eal.action,
        eal.notes,
        eal.created_at,
        TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS actor_name,
        u.role AS actor_role,
        ea.encounter_id,
        pe.encounter_number,
        CONCAT(p.first_name, ' ', p.last_name) AS patient_name
      FROM emergency_audit_logs eal
      JOIN emergency_alerts ea ON ea.id = eal.alert_id
      JOIN patient_encounters pe ON pe.id = ea.encounter_id
      JOIN patients p ON p.id = ea.patient_id
      LEFT JOIN users u ON u.id = eal.performed_by
      ORDER BY eal.created_at DESC
      LIMIT 15
    `).catch(() => ({ rows: [] }));

    res.json({
      success: true,
      data: {
        summary,
        encounters: filtered,
        recentActivities: recentActivitiesRes.rows,
        generatedAt: new Date().toISOString()
      }
    });
  } catch (err) {
    console.error('Error loading emergency dashboard:', err);
    res.status(500).json({ success: false, message: 'Failed to load Emergency Department dashboard' });
  }
});

// ── 9. GET /api/emergency/encounters/:encounterId/summary ─────────────────────
router.get(
  '/encounters/:encounterId/summary',
  authenticate,
  authorize(...ED_VIEW_ROLES),
  async (req, res) => {
    try {
      const encounterId = parseInt(req.params.encounterId, 10);
      if (!Number.isInteger(encounterId) || encounterId < 1) {
        return res.status(400).json({ success: false, message: 'Invalid encounter ID' });
      }

      const encRes = await pool.query(`
        SELECT pe.*,
               (pe.created_at AT TIME ZONE 'UTC') AS created_at,
               (pe.updated_at AT TIME ZONE 'UTC') AS updated_at,
               p.first_name, p.last_name, p.date_of_birth, p.estimated_age, p.gender,
               p.phone, p.address, p.blood_type, p.allergies, p.medical_history,
               p.emergency_contact_name, p.emergency_contact_phone,
               p.is_unidentified, p.temporary_mrn, p.registration_incomplete, p.missing_fields_note,
               COALESCE(p.temporary_mrn, CONCAT('PAT-', LPAD(p.id::text, 4, '0'))) AS mrn,
               NULLIF(TRIM(COALESCE(dr.first_name, '') || ' ' || COALESCE(dr.last_name, '')), '') AS assigned_doctor_name,
               COALESCE(ea.doctor_id, pe.emergency_claimed_by) AS assigned_doctor_id,
               d.name AS department_name
        FROM patient_encounters pe
        JOIN patients p ON p.id = pe.patient_id
        LEFT JOIN LATERAL (
          SELECT doctor_id, department_id FROM encounter_assignments
          WHERE encounter_id = pe.id ORDER BY assigned_at DESC NULLS LAST, id DESC LIMIT 1
        ) ea ON true
        LEFT JOIN doctors dr ON dr.id = COALESCE(ea.doctor_id, pe.emergency_claimed_by)
        LEFT JOIN departments d ON d.id = ea.department_id
        WHERE pe.id = $1
      `, [encounterId]);

      if (!encRes.rows.length) {
        return res.status(404).json({ success: false, message: 'Emergency encounter not found' });
      }

      const encounter = encRes.rows[0];
      const canSeeClinical = !['receptionist', 'cashier'].includes(req.user.role);

      const [triageRes, vitalsRes, labsRes, radRes, rxRes, admRes, invRes, alertAuditRes, historyRes] = await Promise.all([
        pool.query(`
          SELECT ta.*, (ta.assessed_at AT TIME ZONE 'UTC') AS assessed_at,
                 TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS assessed_by_name
          FROM triage_assessments ta
          LEFT JOIN users u ON u.id = ta.assessed_by
          WHERE ta.encounter_id = $1
          ORDER BY ta.assessed_at DESC NULLS LAST, ta.id DESC
        `, [encounterId]),
        pool.query(`
          SELECT v.*, (v.recorded_at AT TIME ZONE 'UTC') AS recorded_at,
                 TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS nurse_name
          FROM vitals v
          LEFT JOIN nurses n ON n.id = v.nurse_id
          LEFT JOIN users u ON u.id = n.user_id
          WHERE v.encounter_id = $1
          ORDER BY v.recorded_at DESC NULLS LAST, v.id DESC
          LIMIT 30
        `, [encounterId]),
        canSeeClinical
          ? pool.query(`
              SELECT lt.*, lr.results, lr.reference_range, lr.is_abnormal, lr.result_date
              FROM lab_tests lt
              LEFT JOIN LATERAL (
                SELECT results, reference_range, is_abnormal, result_date
                FROM lab_results WHERE lab_test_id = lt.id
                ORDER BY result_date DESC, id DESC LIMIT 1
              ) lr ON true
              WHERE lt.encounter_id = $1
              ORDER BY lt.requested_date DESC
            `, [encounterId])
          : Promise.resolve({ rows: [] }),
        canSeeClinical
          ? pool.query(`
              SELECT ro.id, ro.accession_number, ro.study_type, ro.modality, ro.body_part,
                     ro.priority, ro.status, ro.report_status, ro.findings, ro.impression, ro.created_at
              FROM radiology_orders ro
              WHERE ro.encounter_id = $1
              ORDER BY ro.created_at DESC
            `, [encounterId])
          : Promise.resolve({ rows: [] }),
        canSeeClinical
          ? pool.query(`
              SELECT id, medication_name, dosage, frequency, duration, quantity, quantity_dispensed,
                     status, workflow_status, is_dispensed, priority, prescribed_date
              FROM prescriptions
              WHERE encounter_id = $1
              ORDER BY prescribed_date DESC
            `, [encounterId])
          : Promise.resolve({ rows: [] }),
        pool.query(`
          SELECT a.id, a.status, a.requested_ward, a.requested_bed_type, a.priority,
                 a.admission_date, a.discharge_date, a.diagnosis,
                 b.ward, b.bed_number, b.bed_type
          FROM admissions a
          LEFT JOIN beds b ON b.id = a.bed_id
          WHERE a.encounter_id = $1 OR (a.patient_id = $2 AND LOWER(COALESCE(a.status, '')) IN ('requested', 'bed_assigned', 'admitted'))
          ORDER BY a.id DESC
        `, [encounterId, encounter.patient_id]),
        pool.query(`
          SELECT id, total_amount, subtotal, discount, status, intake_pathway, notes, created_at
          FROM invoices
          WHERE encounter_id = $1
          ORDER BY created_at DESC
        `, [encounterId]),
        pool.query(`
          SELECT eal.id, eal.action, eal.notes, eal.created_at,
                 TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS actor_name,
                 u.role AS actor_role
          FROM emergency_audit_logs eal
          JOIN emergency_alerts ea ON ea.id = eal.alert_id
          LEFT JOIN users u ON u.id = eal.performed_by
          WHERE ea.encounter_id = $1
          ORDER BY eal.created_at DESC
        `, [encounterId]).catch(() => ({ rows: [] })),
        pool.query(`
          SELECT wsh.id, wsh.from_status, wsh.to_status, wsh.notes, wsh.created_at,
                 TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) AS changed_by_name,
                 u.role AS changed_by_role
          FROM workflow_status_history wsh
          LEFT JOIN users u ON u.id = wsh.changed_by
          WHERE wsh.entity_type = 'encounter' AND wsh.entity_id = $1
          ORDER BY wsh.created_at DESC
          LIMIT 40
        `, [encounterId]).catch(() => ({ rows: [] }))
      ]);

      if (!canSeeClinical) {
        encounter.allergies = undefined;
        encounter.medical_history = undefined;
      }

      res.json({
        success: true,
        data: {
          encounter: { ...encounter, status: String(encounter.status || '').toLowerCase() },
          triageHistory: canSeeClinical ? triageRes.rows : [],
          vitalsHistory: canSeeClinical ? vitalsRes.rows : [],
          labOrders: labsRes.rows,
          radiologyOrders: radRes.rows,
          prescriptions: rxRes.rows,
          admissions: admRes.rows,
          invoices: invRes.rows,
          emergencyAudit: alertAuditRes.rows,
          workflowHistory: historyRes.rows
        }
      });
    } catch (err) {
      console.error('Error loading emergency encounter summary:', err);
      res.status(500).json({ success: false, message: 'Server error loading emergency summary' });
    }
  }
);

// ── 10. POST /api/emergency/encounters/:encounterId/triage (5-level ESI) ─────
router.post(
  '/encounters/:encounterId/triage',
  authenticate,
  authorize('nurse', 'doctor', 'admin', 'super_admin', 'hospital_manager'),
  async (req, res) => {
    const encounterId = parseInt(req.params.encounterId, 10);
    if (!Number.isInteger(encounterId) || encounterId < 1) {
      return res.status(400).json({ success: false, message: 'Invalid encounter ID' });
    }

    const {
      priority,
      chief_complaint,
      warning_signs,
      preliminary_observations,
      fast_track_stabilization = false,
      temperature,
      blood_pressure_systolic,
      blood_pressure_diastolic,
      heart_rate,
      respiratory_rate,
      oxygen_saturation,
      weight,
      height,
      pain_score,
      blood_glucose
    } = req.body || {};

    const normalizedPriority = normalizeEsiPriority(priority);
    if (!normalizedPriority) {
      return res.status(400).json({
        success: false,
        message: 'Valid triage priority is required: resuscitation, emergency, urgent, less_urgent, or non_urgent'
      });
    }

    const complaintText = String(chief_complaint || '').trim() || (fast_track_stabilization ? 'Fast-track stabilization — full history deferred' : '');
    if (!complaintText) {
      return res.status(400).json({ success: false, message: 'Chief complaint is required (or enable fast-track stabilization for immediate life-saving care).' });
    }

    const toNum = (v) => (v === undefined || v === null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
    const toInt = (v) => (v === undefined || v === null || v === '' ? null : (Number.isFinite(parseInt(String(v), 10)) ? parseInt(String(v), 10) : null));

    const parsedTemp = toNum(temperature);
    const parsedSys = toInt(blood_pressure_systolic);
    const parsedDia = toInt(blood_pressure_diastolic);
    const parsedHR = toInt(heart_rate);
    const parsedRR = toInt(respiratory_rate);
    const parsedSpO2 = toNum(oxygen_saturation);
    const parsedWeight = toNum(weight);
    const parsedHeight = toNum(height);
    const parsedPain = toInt(pain_score);
    const parsedGlucose = toNum(blood_glucose);
    const bmi = computeSafeBmi(parsedWeight, parsedHeight);
    const isCritical = isCriticalEsi(normalizedPriority);
    const warningText = Array.isArray(warning_signs) ? warning_signs.filter(Boolean).join(', ') : (warning_signs ? String(warning_signs).trim() : null);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const encRes = await client.query('SELECT * FROM patient_encounters WHERE id = $1 FOR UPDATE', [encounterId]);
      if (!encRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Emergency encounter not found' });
      }
      const enc = encRes.rows[0];
      const fromStatus = enc.status;

      // Always INSERT a new triage assessment so previous clinical reassessments are preserved
      const triRes = await client.query(`
        INSERT INTO triage_assessments (
          encounter_id, patient_id, temperature, blood_pressure_systolic, blood_pressure_diastolic,
          heart_rate, respiratory_rate, oxygen_saturation, weight, height,
          pain_score, bmi, chief_complaint, warning_signs, preliminary_observations,
          priority, fast_track_stabilization, assessed_by, assessed_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,NOW())
        RETURNING *
      `, [
        encounterId, enc.patient_id, parsedTemp, parsedSys, parsedDia,
        parsedHR, parsedRR, parsedSpO2, parsedWeight, parsedHeight,
        parsedPain, bmi, complaintText, warningText, preliminary_observations || null,
        normalizedPriority, Boolean(fast_track_stabilization), req.user.id
      ]);

      // Always append a new timestamped vitals row (never silently overwrite historical vitals)
      const hasVitals = [parsedTemp, parsedSys, parsedDia, parsedHR, parsedRR, parsedSpO2, parsedWeight, parsedHeight, parsedGlucose, parsedPain].some((v) => v !== null);
      if (hasVitals) {
        await client.query(`
          INSERT INTO vitals (
            patient_id, encounter_id, nurse_id, temperature, blood_pressure_systolic, blood_pressure_diastolic,
            heart_rate, respiratory_rate, oxygen_saturation, weight, height, blood_glucose, pain_score, bmi, notes, recorded_at
          ) VALUES (
            $1, $2, (SELECT id FROM nurses WHERE user_id = $3 LIMIT 1),
            $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, NOW()
          )
        `, [
          enc.patient_id, encounterId, req.user.id,
          parsedTemp, parsedSys, parsedDia, parsedHR, parsedRR,
          parsedSpO2, parsedWeight, parsedHeight, parsedGlucose, parsedPain, bmi,
          [warningText ? `Warning signs: ${warningText}` : null, preliminary_observations || null].filter(Boolean).join(' | ') || null
        ]);
      }

      // Escalate or update emergency alert ONLY when clinical assessment determines Resuscitation / Emergency
      let alertRecord = null;
      const existingAlert = await client.query(
        `SELECT * FROM emergency_alerts WHERE encounter_id = $1 AND status IN ('active','acknowledged','in_assessment','escalated') ORDER BY id DESC LIMIT 1`,
        [encounterId]
      );

      if (isCritical) {
        const reasonText = warningText ? `${complaintText} [Warning: ${warningText}]` : complaintText;
        if (existingAlert.rows.length) {
          const upd = await client.query(
            `UPDATE emergency_alerts
             SET priority = $1::varchar, reason = $2,
                 status = CASE WHEN $1::text = 'resuscitation' THEN 'escalated' ELSE status END,
                 escalation_level = CASE WHEN $1::text = 'resuscitation' THEN escalation_level + 1 ELSE escalation_level END,
                 last_escalated_at = CASE WHEN $1::text = 'resuscitation' THEN NOW() ELSE last_escalated_at END,
                 updated_at = NOW()
             WHERE id = $3 RETURNING *`,
            [normalizedPriority, reasonText, existingAlert.rows[0].id]
          );
          alertRecord = upd.rows[0];
        } else {
          const ins = await client.query(
            `INSERT INTO emergency_alerts (encounter_id, patient_id, priority, reason, status, created_by)
             VALUES ($1, $2, $3, $4, 'active', $5) RETURNING *`,
            [encounterId, enc.patient_id, normalizedPriority, reasonText, req.user.id]
          );
          alertRecord = ins.rows[0];
        }

        await client.query(
          `INSERT INTO emergency_audit_logs (alert_id, action, performed_by, notes, metadata)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            alertRecord.id,
            normalizedPriority === 'resuscitation' ? 'escalated' : 'triaged_critical',
            req.user.id,
            `Clinical triage assigned ${normalizedPriority.toUpperCase()}: ${reasonText}`,
            JSON.stringify({ priority: normalizedPriority, fast_track_stabilization: Boolean(fast_track_stabilization), warning_signs: warningText })
          ]
        );
      } else if (existingAlert.rows.length) {
        await client.query(
          `INSERT INTO emergency_audit_logs (alert_id, action, performed_by, notes, metadata)
           VALUES ($1, 'triaged_non_critical', $2, $3, $4)`,
          [
            existingAlert.rows[0].id,
            req.user.id,
            `Clinical triage assessed as ${normalizedPriority.toUpperCase()} — routed to Emergency Doctor Worklist`,
            JSON.stringify({ priority: normalizedPriority })
          ]
        );
      }

      // Route to Emergency Doctor Worklist if not already in consultation / completed
      const upperFrom = String(fromStatus || '').toUpperCase();
      if (['REGISTERED', 'WAITING_FOR_TRIAGE', 'IN_TRIAGE', 'WAITING_FOR_VITALS', 'RECORDING_VITALS', 'VITALS_COMPLETED'].includes(upperFrom)) {
        await client.query(
          `UPDATE patient_encounters SET status = 'WAITING_FOR_CONSULTATION', updated_at = NOW() WHERE id = $1`,
          [encounterId]
        );
        await client.query(
          `INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
           VALUES ('encounter', $1, $2, 'WAITING_FOR_CONSULTATION', $3, $4)`,
          [encounterId, fromStatus, req.user.id, `Emergency triage (${normalizedPriority.toUpperCase()})${fast_track_stabilization ? ' — fast-track stabilization' : ''}`]
        );
      }

      await client.query('COMMIT');

      const pat = await resolvePatientSummary(enc.patient_id).catch(() => ({ name: `Patient #${enc.patient_id}` }));
      const encLabel = enc.encounter_number || `#${encounterId}`;

      try {
        socketService.broadcast('encounter:status_changed', {
          encounter_id: encounterId,
          to_status: 'WAITING_FOR_CONSULTATION',
          priority: normalizedPriority,
          timestamp: new Date().toISOString()
        });
        if (isCritical && alertRecord) {
          socketService.broadcast('emergency:alert', {
            type: 'emergency_alert',
            alert: { ...alertRecord, encounter_number: encLabel },
            timestamp: new Date().toISOString()
          });
        }
      } catch (_) {}

      findEmergencyDepartmentAndDoctors(pool)
        .then(({ doctorUserIds }) => {
          const title = isCritical
            ? `CRITICAL (${normalizedPriority.toUpperCase()}) Emergency Escalation`
            : `Emergency Patient Ready for Doctor (${normalizedPriority.replace('_', ' ').toUpperCase()})`;
          const message = `${pat.name} (${encLabel}): ${complaintText}${warningText ? ` — Warning signs: ${warningText}` : ''}.`;
          const metadata = { encounter_id: encounterId, priority: normalizedPriority, stage: 'emergency_doctor' };
          if (doctorUserIds.length > 0) {
            notifyUsers({
              userIds: doctorUserIds,
              patientId: enc.patient_id,
              type: isCritical ? 'alert' : 'system',
              title,
              message,
              metadata,
              excludeUserId: req.user.id
            }).catch(() => {});
          } else {
            notifyRoles({
              roles: ['doctor'],
              patientId: enc.patient_id,
              type: isCritical ? 'alert' : 'system',
              title,
              message,
              metadata,
              excludeUserId: req.user.id
            }).catch(() => {});
          }
          if (isCritical) {
            notifyRoles({
              roles: ['nurse', 'hospital_manager'],
              patientId: enc.patient_id,
              type: 'alert',
              title,
              message,
              metadata,
              excludeUserId: req.user.id
            }).catch(() => {});
          }
        })
        .catch(() => {});

      await writeAuditLog({
        req,
        res,
        action: 'EMERGENCY_TRIAGE_COMPLETED',
        entityType: 'encounter',
        entityId: encounterId,
        newValues: { priority: normalizedPriority, chief_complaint: complaintText, warning_signs: warningText, fast_track_stabilization: Boolean(fast_track_stabilization) }
      });

      res.json({
        success: true,
        message: isCritical
          ? `CRITICAL triage (${normalizedPriority.toUpperCase()}) escalated immediately to Emergency Doctors!`
          : `Emergency triage saved (${normalizedPriority.replace('_', ' ')}) and routed to Emergency Doctor Worklist.`,
        data: { triage: triRes.rows[0], alert: alertRecord, priority: normalizedPriority }
      });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Emergency triage error:', err);
      res.status(500).json({ success: false, message: 'Failed to save emergency triage assessment' });
    } finally {
      client.release();
    }
  }
);

// ── 11. POST /api/emergency/encounters/:encounterId/claim — Atomic Doctor Claim ─
router.post(
  '/encounters/:encounterId/claim',
  authenticate,
  authorize('doctor', 'admin', 'super_admin', 'hospital_manager'),
  async (req, res) => {
    const encounterId = parseInt(req.params.encounterId, 10);
    if (!Number.isInteger(encounterId) || encounterId < 1) {
      return res.status(400).json({ success: false, message: 'Invalid encounter ID' });
    }

    const { doctor_id, force_reassign = false, reason } = req.body || {};
    const canForce = ['admin', 'super_admin', 'hospital_manager'].includes(req.user.role) && Boolean(force_reassign);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      let resolvedDoctorId = doctor_id ? parseInt(doctor_id, 10) : null;
      if (req.user.role === 'doctor') {
        const docRes = await client.query('SELECT id, first_name, last_name, department_id FROM doctors WHERE user_id = $1 LIMIT 1', [req.user.id]);
        if (!docRes.rows.length) {
          await client.query('ROLLBACK');
          return res.status(403).json({ success: false, message: 'No doctor profile linked to this account.' });
        }
        resolvedDoctorId = docRes.rows[0].id;
      }

      if (!resolvedDoctorId) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: 'doctor_id is required when claiming on behalf of a physician.' });
      }

      const encRes = await client.query('SELECT * FROM patient_encounters WHERE id = $1 FOR UPDATE', [encounterId]);
      if (!encRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Emergency encounter not found' });
      }
      const enc = encRes.rows[0];
      const upperStatus = String(enc.status || '').toUpperCase();
      if (['COMPLETED', 'DISCHARGED', 'TRANSFERRED', 'CANCELLED'].includes(upperStatus)) {
        await client.query('ROLLBACK');
        return res.status(400).json({ success: false, message: `Cannot claim encounter in status: ${enc.status}` });
      }

      const existingAssign = await client.query(`
        SELECT ea.*, TRIM(COALESCE(d.first_name,'') || ' ' || COALESCE(d.last_name,'')) AS doctor_name
        FROM encounter_assignments ea
        LEFT JOIN doctors d ON d.id = ea.doctor_id
        WHERE ea.encounter_id = $1
        FOR UPDATE OF ea
      `, [encounterId]);

      const currentDoctorId = existingAssign.rows[0]?.doctor_id || enc.emergency_claimed_by;
      if (currentDoctorId && Number(currentDoctorId) !== Number(resolvedDoctorId) && !canForce) {
        const docNameRes = await client.query(`SELECT first_name, last_name FROM doctors WHERE id = $1`, [currentDoctorId]);
        const claimedName = docNameRes.rows[0]
          ? `Dr. ${docNameRes.rows[0].first_name} ${docNameRes.rows[0].last_name}`.trim()
          : `Doctor #${currentDoctorId}`;
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          code: 'ALREADY_CLAIMED',
          message: `This emergency patient has already been claimed by ${claimedName}. Coordinate directly or ask an authorized administrator to reassign.`,
          data: {
            claimed_by_doctor_id: currentDoctorId,
            claimed_by_name: claimedName,
            claimed_at: enc.emergency_claimed_at || existingAssign.rows[0]?.assigned_at || null
          }
        });
      }

      const claimingDocRes = await client.query(`SELECT id, first_name, last_name, department_id FROM doctors WHERE id = $1`, [resolvedDoctorId]);
      if (!claimingDocRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Target doctor not found' });
      }
      const claimingDoc = claimingDocRes.rows[0];
      const claimingName = `Dr. ${claimingDoc.first_name} ${claimingDoc.last_name}`.trim();

      await client.query(`
        INSERT INTO encounter_assignments (encounter_id, patient_id, department_id, doctor_id, assigned_by, notes, assigned_at)
        VALUES ($1, $2, $3, $4, $5, 'Atomically claimed in Emergency Department', NOW())
        ON CONFLICT (encounter_id) DO UPDATE SET
          doctor_id = EXCLUDED.doctor_id,
          department_id = COALESCE(EXCLUDED.department_id, encounter_assignments.department_id),
          assigned_by = EXCLUDED.assigned_by,
          notes = EXCLUDED.notes,
          assigned_at = NOW()
      `, [encounterId, enc.patient_id, claimingDoc.department_id || null, resolvedDoctorId, req.user.id]);

      const nextStatus = ['COMPLETED', 'DISCHARGED', 'TRANSFERRED', 'CANCELLED'].includes(upperStatus)
        ? enc.status
        : 'IN_CONSULTATION';

      await client.query(`
        UPDATE patient_encounters
        SET emergency_claimed_by = $1,
            emergency_claimed_at = NOW(),
            status = $2,
            updated_at = NOW()
        WHERE id = $3
      `, [resolvedDoctorId, nextStatus, encounterId]);

      if (nextStatus !== enc.status) {
        await client.query(`
          INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
          VALUES ('encounter', $1, $2, $3, $4, $5)
        `, [encounterId, enc.status, nextStatus, req.user.id, `Claimed atomically by ${claimingName}`]);
      }

      // Mark active emergency alert as in_assessment
      const alertRes = await client.query(`
        UPDATE emergency_alerts
        SET status = 'in_assessment',
            in_assessment_by = $1,
            in_assessment_at = COALESCE(in_assessment_at, NOW()),
            acknowledged_by = COALESCE(acknowledged_by, $1),
            acknowledged_at = COALESCE(acknowledged_at, NOW()),
            updated_at = NOW()
        WHERE encounter_id = $2 AND status IN ('active', 'acknowledged', 'escalated')
        RETURNING id
      `, [req.user.id, encounterId]);

      if (alertRes.rows.length) {
        await client.query(`
          INSERT INTO emergency_audit_logs (alert_id, action, performed_by, notes)
          VALUES ($1, 'claimed', $2, $3)
        `, [alertRes.rows[0].id, req.user.id, `Emergency encounter claimed by ${claimingName}`]);
      }

      await client.query('COMMIT');

      await writeAuditLog({
        req,
        res,
        action: currentDoctorId && Number(currentDoctorId) !== Number(resolvedDoctorId) ? 'EMERGENCY_ENCOUNTER_REASSIGNED' : 'EMERGENCY_ENCOUNTER_CLAIMED',
        entityType: 'encounter',
        entityId: encounterId,
        oldValues: currentDoctorId ? { doctor_id: currentDoctorId } : null,
        newValues: { doctor_id: resolvedDoctorId, doctor_name: claimingName, status: nextStatus, reason: reason || null }
      });

      try {
        socketService.broadcast('encounter:status_changed', {
          encounter_id: encounterId,
          to_status: nextStatus,
          claimed_by: resolvedDoctorId,
          timestamp: new Date().toISOString()
        });
      } catch (_) {}

      res.json({
        success: true,
        message: `Emergency patient claimed by ${claimingName}. Consultation is now In Progress.`,
        data: {
          encounter_id: encounterId,
          doctor_id: resolvedDoctorId,
          doctor_name: claimingName,
          status: nextStatus.toLowerCase()
        }
      });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Emergency claim error:', err);
      res.status(500).json({ success: false, message: 'Failed to claim emergency patient' });
    } finally {
      client.release();
    }
  }
);

// ── 12. POST /api/emergency/encounters/:encounterId/disposition ───────────────
router.post(
  '/encounters/:encounterId/disposition',
  authenticate,
  authorize('doctor', 'admin', 'super_admin', 'hospital_manager'),
  async (req, res) => {
    const encounterId = parseInt(req.params.encounterId, 10);
    if (!Number.isInteger(encounterId) || encounterId < 1) {
      return res.status(400).json({ success: false, message: 'Invalid encounter ID' });
    }

    const {
      disposition_type,
      disposition_notes,
      transfer_facility,
      transfer_reason,
      transfer_handover
    } = req.body || {};

    const validTypes = ['discharged_home', 'transferred_facility', 'continuing_care'];
    if (!validTypes.includes(disposition_type)) {
      return res.status(400).json({
        success: false,
        message: 'disposition_type must be discharged_home, transferred_facility, or continuing_care. Use the Admissions module to request inpatient admission.'
      });
    }

    if (disposition_type === 'transferred_facility' && (!String(transfer_facility || '').trim() || !String(transfer_reason || '').trim())) {
      return res.status(400).json({
        success: false,
        message: 'Receiving facility name and clinical reason are required for inter-facility transfer.'
      });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const encRes = await client.query('SELECT * FROM patient_encounters WHERE id = $1 FOR UPDATE', [encounterId]);
      if (!encRes.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ success: false, message: 'Emergency encounter not found' });
      }
      const enc = encRes.rows[0];

      // Guard against premature discharge while inpatient admission is active
      if (disposition_type === 'discharged_home') {
        const activeAdm = await client.query(`
          SELECT id, status, requested_ward FROM admissions
          WHERE (encounter_id = $1 OR patient_id = $2)
            AND LOWER(COALESCE(status, '')) IN ('requested', 'bed_assigned', 'admitted')
          LIMIT 1
        `, [encounterId, enc.patient_id]);
        if (activeAdm.rows.length) {
          await client.query('ROLLBACK');
          return res.status(409).json({
            success: false,
            code: 'ACTIVE_INPATIENT_ADMISSION',
            message: `Cannot discharge home from Emergency while an active inpatient admission (#${activeAdm.rows[0].id} — ${activeAdm.rows[0].status}) exists. Keep encounter In Progress until inpatient discharge.`
          });
        }
      }

      const nextStatus =
        disposition_type === 'discharged_home'
          ? 'DISCHARGED'
          : disposition_type === 'transferred_facility'
          ? 'TRANSFERRED'
          : 'IN_CONSULTATION';

      await client.query(`
        UPDATE patient_encounters
        SET status = $1,
            disposition_type = $2::varchar,
            disposition_notes = $3,
            transfer_facility = COALESCE($4, transfer_facility),
            transfer_reason = COALESCE($5, transfer_reason),
            transfer_handover = COALESCE($6, transfer_handover),
            transfer_confirmed_by = CASE WHEN $2::text = 'transferred_facility' THEN $7::int ELSE transfer_confirmed_by END,
            transfer_confirmed_at = CASE WHEN $2::text = 'transferred_facility' THEN NOW() ELSE transfer_confirmed_at END,
            disposed_by = $7::int,
            disposed_at = NOW(),
            updated_at = NOW()
        WHERE id = $8
      `, [
        nextStatus,
        disposition_type,
        disposition_notes || null,
        disposition_type === 'transferred_facility' ? String(transfer_facility).trim() : null,
        disposition_type === 'transferred_facility' ? String(transfer_reason).trim() : null,
        disposition_type === 'transferred_facility' ? (transfer_handover ? String(transfer_handover).trim() : null) : null,
        req.user.id,
        encounterId
      ]);

      await client.query(`
        INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
        VALUES ('encounter', $1, $2, $3, $4, $5)
      `, [
        encounterId,
        enc.status,
        nextStatus,
        req.user.id,
        disposition_type === 'transferred_facility'
          ? `Transferred to ${String(transfer_facility).trim()} — ${String(transfer_reason).trim()}`
          : disposition_type === 'discharged_home'
          ? `Discharged home from Emergency${disposition_notes ? `: ${disposition_notes}` : ''}`
          : `Continuing emergency treatment${disposition_notes ? `: ${disposition_notes}` : ''}`
      ]);

      // Resolve linked emergency alert when discharged or transferred
      if (disposition_type === 'discharged_home' || disposition_type === 'transferred_facility') {
        const resolvedAlert = await client.query(`
          UPDATE emergency_alerts
          SET status = 'resolved',
              resolved_by = $1,
              resolved_at = NOW(),
              resolution_notes = $2,
              updated_at = NOW()
          WHERE encounter_id = $3 AND status != 'resolved'
          RETURNING id
        `, [
          req.user.id,
          disposition_type === 'transferred_facility'
            ? `Transferred to ${String(transfer_facility).trim()}`
            : (disposition_notes || 'Patient stabilized and discharged home'),
          encounterId
        ]);
        if (resolvedAlert.rows.length) {
          await client.query(`
            INSERT INTO emergency_audit_logs (alert_id, action, performed_by, notes)
            VALUES ($1, $2, $3, $4)
          `, [
            resolvedAlert.rows[0].id,
            disposition_type === 'transferred_facility' ? 'transferred' : 'discharged',
            req.user.id,
            disposition_notes || (transfer_reason ? `Transferred to ${transfer_facility}: ${transfer_reason}` : 'Emergency disposition completed')
          ]);
        }
      }

      await client.query('COMMIT');

      await writeAuditLog({
        req,
        res,
        action: disposition_type === 'transferred_facility' ? 'EMERGENCY_PATIENT_TRANSFERRED' : disposition_type === 'discharged_home' ? 'EMERGENCY_PATIENT_DISCHARGED' : 'EMERGENCY_CONTINUING_CARE',
        entityType: 'encounter',
        entityId: encounterId,
        newValues: { disposition_type, status: nextStatus, transfer_facility: transfer_facility || null, transfer_reason: transfer_reason || null }
      });

      const pat = await resolvePatientSummary(enc.patient_id).catch(() => ({ name: `Patient #${enc.patient_id}` }));
      const encLabel = enc.encounter_number || `#${encounterId}`;
      if (disposition_type !== 'continuing_care') {
        notifyRoles({
          roles: ['nurse', 'receptionist', 'cashier', 'hospital_manager'],
          patientId: enc.patient_id,
          type: disposition_type === 'discharged_home' ? 'discharge' : 'system',
          title: disposition_type === 'transferred_facility' ? 'Emergency Patient Transferred' : 'Emergency Patient Discharged',
          message:
            disposition_type === 'transferred_facility'
              ? `${pat.name} (${encLabel}) transferred to ${String(transfer_facility).trim()}. Reason: ${String(transfer_reason).trim()}.`
              : `${pat.name} (${encLabel}) discharged home from Emergency. Reconcile any deferred billing at Cashier.`,
          metadata: { encounter_id: encounterId, disposition_type },
          excludeUserId: req.user.id
        }).catch(() => {});
      }

      try {
        socketService.broadcast('encounter:status_changed', {
          encounter_id: encounterId,
          to_status: nextStatus,
          disposition_type,
          timestamp: new Date().toISOString()
        });
      } catch (_) {}

      res.json({
        success: true,
        message:
          disposition_type === 'transferred_facility'
            ? `Transfer to ${String(transfer_facility).trim()} recorded. Full emergency history preserved.`
            : disposition_type === 'discharged_home'
            ? 'Emergency patient discharged home. Record preserved and billing ready for reconciliation.'
            : 'Encounter kept In Progress for continuing emergency treatment.',
        data: { encounter_id: encounterId, status: nextStatus.toLowerCase(), disposition_type }
      });
    } catch (err) {
      await client.query('ROLLBACK');
      console.error('Emergency disposition error:', err);
      res.status(500).json({ success: false, message: 'Failed to record emergency disposition' });
    } finally {
      client.release();
    }
  }
);

module.exports = router;
