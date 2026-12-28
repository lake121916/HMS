const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');

const clinicalRoles = ['doctor', 'nurse', 'lab_technician', 'pharmacist', 'admin', 'super_admin', 'hospital_manager'];

router.post('/encounters', authenticate, authorize('doctor', 'admin', 'super_admin'), async (req, res) => {
  try {
    const { patient_id, appointment_id, chief_complaint, examination_notes, assessment, treatment_plan, status } = req.body;
    let doctorId = req.body.doctor_id;
    if (req.user.role === 'doctor') {
      const doctor = await pool.query('SELECT id FROM doctors WHERE user_id = $1', [req.user.id]);
      doctorId = doctor.rows[0]?.id;
    }
    if (!patient_id || !doctorId) return res.status(400).json({ success: false, message: 'patient_id and doctor are required' });
    const result = await pool.query(
      `INSERT INTO patient_encounters (patient_id, encounter_type, status, created_by)
       VALUES ($1, 'outpatient', $2, $3)
       RETURNING *`,
      [patient_id, status === 'signed' ? 'completed' : 'in_consultation', req.user.id]
    );
    const enc = result.rows[0];
    await pool.query(
      `INSERT INTO doctor_consultations (encounter_id, patient_id, doctor_id, consultation_notes, diagnosis, treatment_plan, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [enc.id, patient_id, doctorId, [chief_complaint, examination_notes].filter(Boolean).join('\n') || null, assessment || null, treatment_plan || null, status === 'signed' ? 'completed' : 'in_progress']
    );
    res.status(201).json({ success: true, data: { encounter: enc } });
  } catch (error) {
    console.error('Encounter error:', error);
    res.status(500).json({ success: false, message: 'Unable to save encounter' });
  }
});

router.get('/encounters/:patientId', authenticate, authorize(...clinicalRoles), async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT pe.*, dc.consultation_notes, dc.diagnosis, dc.treatment_plan,
              d.first_name || ' ' || d.last_name AS doctor_name
       FROM patient_encounters pe
       LEFT JOIN doctor_consultations dc ON dc.encounter_id = pe.id
       LEFT JOIN doctors d ON d.id = dc.doctor_id
       WHERE pe.patient_id = $1
       ORDER BY pe.created_at DESC`,
      [req.params.patientId]
    );
    res.json({ success: true, data: { encounters: result.rows } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Unable to load encounters' });
  }
});

router.post('/referrals', authenticate, authorize('doctor', 'admin', 'super_admin', 'receptionist'), async (req, res) => {
  try {
    const { patient_id, referring_facility, referring_clinician, clinical_summary, urgency, receiving_department_id, assigned_doctor_id, reason } = req.body;
    if (!patient_id || (!clinical_summary && !reason)) return res.status(400).json({ success: false, message: 'patient_id and clinical_summary or reason are required' });
    const effectiveReason = reason || clinical_summary || 'Clinical OPD Referral';
    const result = await pool.query(
      `INSERT INTO opd_referrals (
        patient_id, receiving_facility, reason, clinical_summary, urgency,
        receiving_department_id, referring_doctor_id, created_by
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [patient_id, referring_facility || null, effectiveReason, clinical_summary || null, urgency || 'routine', receiving_department_id || null, assigned_doctor_id || null, req.user.id]
    );
    res.status(201).json({ success: true, data: { referral: result.rows[0] } });
  } catch (error) {
    console.error('Referral error:', error);
    res.status(500).json({ success: false, message: 'Unable to create referral' });
  }
});

router.get('/referrals', authenticate, authorize(...clinicalRoles, 'receptionist'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT r.*, p.first_name || ' ' || p.last_name AS patient_name
      FROM opd_referrals r
      JOIN patients p ON p.id = r.patient_id
      ORDER BY r.created_at DESC
    `);
    res.json({ success: true, data: { referrals: result.rows } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Unable to load referrals' });
  }
});

router.post('/triage', authenticate, authorize('doctor', 'nurse', 'receptionist', 'admin', 'super_admin'), async (req, res) => {
  try {
    const { patient_id, patient_name, symptoms, triage_level, arrival_source, assigned_department_id, assigned_doctor_id, notes } = req.body;
    if (!patient_id || !patient_name || !symptoms || !triage_level) {
      return res.status(400).json({ success: false, message: 'patient_id, patient_name, symptoms, and triage_level are required' });
    }
    const encRes = await pool.query(
      `INSERT INTO patient_encounters (patient_id, encounter_type, status, created_by)
       VALUES ($1, $2, 'in_triage', $3) RETURNING id`,
      [patient_id, ['critical', 'emergency'].includes(String(triage_level).toLowerCase()) ? 'emergency' : 'outpatient', req.user.id]
    );
    const result = await pool.query(
      `INSERT INTO triage_assessments (encounter_id, patient_id, chief_complaint, preliminary_observations, priority, assessed_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        encRes.rows[0].id,
        patient_id,
        symptoms,
        notes || `${patient_name} (${arrival_source || 'walk_in'})`,
        String(triage_level).toLowerCase() === 'critical' ? 'emergency' : String(triage_level).toLowerCase(),
        req.user.id
      ]
    );
    res.status(201).json({ success: true, data: { triageCase: result.rows[0] } });
  } catch (error) {
    console.error('Triage error:', error);
    res.status(500).json({ success: false, message: 'Unable to create triage case' });
  }
});

router.get('/triage', authenticate, authorize('doctor', 'nurse', 'receptionist', 'admin', 'super_admin'), async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT ta.*, p.first_name || ' ' || p.last_name AS patient_name, d.name AS department_name
      FROM triage_assessments ta
      JOIN patient_encounters pe ON pe.id = ta.encounter_id
      LEFT JOIN patients p ON p.id = ta.patient_id
      LEFT JOIN encounter_assignments ea ON ea.encounter_id = pe.id
      LEFT JOIN departments d ON d.id = ea.department_id
      WHERE UPPER(pe.status) NOT IN ('COMPLETED', 'DISCHARGED', 'CANCELLED')
      ORDER BY CASE LOWER(ta.priority) WHEN 'emergency' THEN 1 WHEN 'critical' THEN 1 WHEN 'urgent' THEN 2 ELSE 3 END, ta.created_at
    `);
    res.json({ success: true, data: { triageCases: result.rows } });
  } catch (error) {
    res.status(500).json({ success: false, message: 'Unable to load triage queue' });
  }
});

module.exports = router;
