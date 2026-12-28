/**
 * Medical Director Governance Dashboard Routes
 * Role key: 'hospital_manager' (Display name: Medical Director)
 * Strictly restricted to 'hospital_manager' — completely separate from 'super_admin'
 * technical/security administration and without direct clinical order/dispensing rights.
 */

const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticate, authorize } = require('../middleware/auth');

const MEDICAL_DIRECTOR_ONLY = [authenticate, authorize('hospital_manager')];

// ── GET /api/medical-director/dashboard/overview ─────────────────────────────
router.get('/dashboard/overview', ...MEDICAL_DIRECTOR_ONLY, async (req, res) => {
  try {
    const [
      hospitalRes,
      opdRes,
      inpatientRes,
      financeRes,
      approvalsRes,
      recentActRes,
    ] = await Promise.all([
      pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM patients) AS total_patients,
          (SELECT COUNT(*)::int FROM users WHERE role != 'patient' AND is_active = true) AS total_staff,
          (SELECT COUNT(*)::int FROM patient_encounters WHERE created_at::date = CURRENT_DATE) AS todays_visits,
          (SELECT COUNT(*)::int FROM appointments WHERE appointment_date::date = CURRENT_DATE) AS todays_appointments,
          (SELECT COUNT(*)::int FROM doctors) AS total_doctors,
          (SELECT COUNT(*)::int FROM doctors WHERE is_available = true) AS available_doctors,
          (SELECT COUNT(*)::int FROM departments) AS total_departments
      `),
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE UPPER(status) IN ('REGISTERED', 'WAITING_FOR_TRIAGE', 'WAITING_FOR_OPD_COORDINATOR', 'WAITING_FOR_CONSULTATION', 'WAITING_FOR_DOCTOR'))::int AS waiting_patients,
          COUNT(*) FILTER (WHERE UPPER(status) IN ('IN_TRIAGE', 'WAITING_FOR_VITALS', 'RECORDING_VITALS'))::int AS in_triage,
          COUNT(*) FILTER (WHERE UPPER(status) IN ('WAITING_FOR_OPD_COORDINATOR', 'VITALS_COMPLETED', 'TRIAGE_COMPLETED'))::int AS waiting_for_opd,
          COUNT(*) FILTER (WHERE UPPER(status) IN ('IN_CONSULTATION', 'SERVICES_ORDERED', 'PENDING_INVESTIGATION'))::int AS under_consultation,
          COUNT(*) FILTER (WHERE UPPER(status) IN ('COMPLETED', 'DISCHARGED', 'PAID'))::int AS completed_consultations
        FROM patient_encounters
      `),
      pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM beds) AS total_beds,
          (SELECT COUNT(*)::int FROM beds WHERE LOWER(status) = 'available') AS available_beds,
          (SELECT COUNT(*)::int FROM beds WHERE LOWER(status) = 'occupied') AS occupied_beds,
          (SELECT COUNT(*)::int FROM beds WHERE LOWER(status) = 'reserved') AS reserved_beds,
          (SELECT COUNT(*)::int FROM beds WHERE LOWER(status) IN ('maintenance', 'cleaning')) AS maintenance_beds,
          (SELECT COUNT(*)::int FROM admissions WHERE LOWER(status) = 'admitted') AS current_admissions,
          (SELECT COUNT(*)::int FROM admissions WHERE LOWER(status) = 'requested') AS pending_admission_requests,
          (SELECT COUNT(*)::int FROM admissions WHERE LOWER(status) = 'discharged' AND discharge_date::date = CURRENT_DATE) AS todays_discharges
      `),
      pool.query(`
        SELECT
          COALESCE((SELECT SUM(amount) FROM payments WHERE payment_date::date = CURRENT_DATE), 0)::numeric AS todays_revenue,
          COALESCE((SELECT SUM(amount) FROM payments WHERE date_trunc('month', payment_date) = date_trunc('month', CURRENT_DATE)), 0)::numeric AS monthly_revenue,
          (SELECT COUNT(*)::int FROM invoices WHERE LOWER(status) IN ('pending', 'partial', 'unpaid')) AS outstanding_invoices_count,
          COALESCE((SELECT SUM(total_amount) FROM invoices WHERE LOWER(status) IN ('pending', 'partial', 'unpaid')), 0)::numeric AS outstanding_invoices_amount,
          COALESCE((SELECT SUM(insurance_covered_amount) FROM invoices WHERE COALESCE(insurance_covered_amount, 0) > 0), 0)::numeric AS insurance_revenue,
          COALESCE((SELECT SUM(total_amount) FROM invoices WHERE waived_at IS NOT NULL OR LOWER(status) = 'waived'), 0)::numeric AS waived_payments
      `),
      pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM birth_records WHERE LOWER(COALESCE(certificate_status, '')) IN ('pending', 'pending_verification', 'draft', 'submitted')) AS pending_birth_certificates,
          (SELECT COUNT(*)::int FROM death_records WHERE LOWER(COALESCE(document_status, '')) IN ('pending', 'pending_medical_verification', 'verified', 'draft')) AS pending_death_certificates,
          (SELECT COUNT(*)::int FROM board_meetings WHERE LOWER(COALESCE(status, '')) = 'scheduled') AS pending_board_approvals,
          (SELECT COUNT(*)::int FROM scholarship_applications WHERE LOWER(COALESCE(status, '')) IN ('submitted', 'under_review', 'shortlisted', 'pending')) AS pending_scholarships,
          (SELECT COUNT(*)::int FROM specialization_applications WHERE LOWER(COALESCE(status, '')) IN ('submitted', 'dept_review', 'hr_review', 'board_review', 'pending')) AS pending_specializations,
          (SELECT COUNT(*)::int FROM training_programs WHERE LOWER(COALESCE(status, '')) IN ('scheduled', 'pending', 'planned')) AS pending_training_requests
      `),
      pool.query(`
        (
          SELECT 'appointment' AS kind,
                 'New appointment booked for ' || p.first_name || ' ' || p.last_name AS title,
                 a.created_at AS ts
          FROM appointments a
          JOIN patients p ON p.id = a.patient_id
          ORDER BY a.created_at DESC
          LIMIT 3
        )
        UNION ALL
        (
          SELECT 'admission' AS kind,
                 'Admission (' || REPLACE(COALESCE(ad.status, 'requested'), '_', ' ') || ') for ' || p.first_name || ' ' || p.last_name AS title,
                 COALESCE(ad.updated_at, ad.created_at) AS ts
          FROM admissions ad
          JOIN patients p ON p.id = ad.patient_id
          ORDER BY COALESCE(ad.updated_at, ad.created_at) DESC
          LIMIT 3
        )
        UNION ALL
        (
          SELECT 'patient' AS kind,
                 'New patient registered: ' || p.first_name || ' ' || p.last_name AS title,
                 p.created_at AS ts
          FROM patients p
          ORDER BY p.created_at DESC
          LIMIT 3
        )
        ORDER BY ts DESC
        LIMIT 6
      `).catch(() => ({ rows: [] })),
    ]);

    const inp = inpatientRes.rows[0] || {};
    const totalBeds = inp.total_beds || 0;
    const occupancyRate = totalBeds > 0 ? Math.round(((inp.occupied_beds || 0) / totalBeds) * 1000) / 10 : 0;

    res.json({
      success: true,
      data: {
        hospital: hospitalRes.rows[0] || {},
        opd: opdRes.rows[0] || {},
        inpatient: {
          ...inp,
          bed_occupancy_rate: occupancyRate,
        },
        financial: financeRes.rows[0] || {},
        approvals: approvalsRes.rows[0] || {},
        recentActivities: recentActRes.rows || [],
        systemStatus: {
          database: 'online',
          server: 'online',
          security: 'active',
          uptimeSeconds: Math.floor(process.uptime()),
        },
        generatedAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    console.error('Medical Director overview error:', err);
    res.status(500).json({ success: false, message: 'Failed to load Medical Director dashboard overview' });
  }
});

// ── GET /api/medical-director/dashboard/hospital-statistics ──────────────────
router.get('/dashboard/hospital-statistics', ...MEDICAL_DIRECTOR_ONLY, async (req, res) => {
  try {
    const days = Math.min(Math.max(parseInt(String(req.query.days || '30'), 10) || 30, 7), 90);
    const interval = `${days - 1} days`;
    const [regTrend, visitTrend, admTrend, disTrend, apptTrend] = await Promise.all([
      pool.query(
        `SELECT created_at::date::text AS day, COUNT(*)::int AS count
         FROM patients
         WHERE created_at >= CURRENT_DATE - $1::interval
         GROUP BY 1 ORDER BY 1 ASC`,
        [interval]
      ),
      pool.query(
        `SELECT created_at::date::text AS day, COUNT(*)::int AS count
         FROM patient_encounters
         WHERE created_at >= CURRENT_DATE - $1::interval
         GROUP BY 1 ORDER BY 1 ASC`,
        [interval]
      ),
      pool.query(
        `SELECT COALESCE(admission_date, created_at)::date::text AS day, COUNT(*)::int AS count
         FROM admissions
         WHERE COALESCE(admission_date, created_at) >= CURRENT_DATE - $1::interval
         GROUP BY 1 ORDER BY 1 ASC`,
        [interval]
      ),
      pool.query(
        `SELECT discharge_date::date::text AS day, COUNT(*)::int AS count
         FROM admissions
         WHERE discharge_date IS NOT NULL AND discharge_date >= CURRENT_DATE - $1::interval
         GROUP BY 1 ORDER BY 1 ASC`,
        [interval]
      ),
      pool.query(
        `SELECT appointment_date::date::text AS day, COUNT(*)::int AS count
         FROM appointments
         WHERE appointment_date >= CURRENT_DATE - $1::interval
         GROUP BY 1 ORDER BY 1 ASC`,
        [interval]
      ),
    ]);

    res.json({
      success: true,
      data: {
        days,
        registrationTrend: regTrend.rows,
        visitTrend: visitTrend.rows,
        admissionTrend: admTrend.rows,
        dischargeTrend: disTrend.rows,
        appointmentTrend: apptTrend.rows,
      },
    });
  } catch (err) {
    console.error('Hospital statistics error:', err);
    res.status(500).json({ success: false, message: 'Failed to load hospital statistics' });
  }
});

// ── GET /api/medical-director/dashboard/opd-statistics ───────────────────────
router.get('/dashboard/opd-statistics', ...MEDICAL_DIRECTOR_ONLY, async (req, res) => {
  try {
    const [pipelineRes, byStatusRes] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE UPPER(status) = 'REGISTERED')::int AS registered,
          COUNT(*) FILTER (WHERE UPPER(status) = 'WAITING_FOR_TRIAGE')::int AS waiting_for_triage,
          COUNT(*) FILTER (WHERE UPPER(status) = 'IN_TRIAGE')::int AS in_triage,
          COUNT(*) FILTER (WHERE UPPER(status) IN ('WAITING_FOR_VITALS', 'RECORDING_VITALS'))::int AS vitals_stage,
          COUNT(*) FILTER (WHERE UPPER(status) IN ('WAITING_FOR_OPD_COORDINATOR', 'VITALS_COMPLETED', 'TRIAGE_COMPLETED'))::int AS waiting_for_opd,
          COUNT(*) FILTER (WHERE UPPER(status) IN ('WAITING_FOR_CONSULTATION', 'WAITING_FOR_DOCTOR', 'DOCTOR_ASSIGNED', 'DEPARTMENT_ASSIGNED'))::int AS waiting_for_consultation,
          COUNT(*) FILTER (WHERE UPPER(status) = 'IN_CONSULTATION')::int AS in_consultation,
          COUNT(*) FILTER (WHERE UPPER(status) IN ('COMPLETED', 'DISCHARGED', 'PAID'))::int AS completed
        FROM patient_encounters
      `),
      pool.query(`
        SELECT UPPER(status) AS status, COUNT(*)::int AS count
        FROM patient_encounters
        GROUP BY 1
        ORDER BY 2 DESC
      `),
    ]);
    res.json({
      success: true,
      data: {
        pipeline: pipelineRes.rows[0] || {},
        byStatus: byStatusRes.rows,
      },
    });
  } catch (err) {
    console.error('OPD statistics error:', err);
    res.status(500).json({ success: false, message: 'Failed to load OPD statistics' });
  }
});

// ── GET /api/medical-director/dashboard/admission-statistics ─────────────────
router.get('/dashboard/admission-statistics', ...MEDICAL_DIRECTOR_ONLY, async (req, res) => {
  try {
    const [wardRes, admStatusRes] = await Promise.all([
      pool.query(`
        SELECT
          ward,
          COUNT(*)::int AS total_beds,
          COUNT(*) FILTER (WHERE LOWER(status) = 'available')::int AS available_beds,
          COUNT(*) FILTER (WHERE LOWER(status) = 'occupied')::int AS occupied_beds,
          COUNT(*) FILTER (WHERE LOWER(status) = 'reserved')::int AS reserved_beds,
          COUNT(*) FILTER (WHERE LOWER(status) IN ('maintenance', 'cleaning')) AS maintenance_beds
        FROM beds
        GROUP BY ward
        ORDER BY ward ASC
      `),
      pool.query(`
        SELECT LOWER(status) AS status, COUNT(*)::int AS count
        FROM admissions
        GROUP BY 1
        ORDER BY 2 DESC
      `),
    ]);

    res.json({
      success: true,
      data: {
        wards: wardRes.rows.map((w) => ({
          ...w,
          occupancy_rate: w.total_beds > 0 ? Math.round((w.occupied_beds / w.total_beds) * 1000) / 10 : 0,
        })),
        admissionsByStatus: admStatusRes.rows,
      },
    });
  } catch (err) {
    console.error('Admission statistics error:', err);
    res.status(500).json({ success: false, message: 'Failed to load admission statistics' });
  }
});

// ── GET /api/medical-director/dashboard/financial-statistics ─────────────────
router.get('/dashboard/financial-statistics', ...MEDICAL_DIRECTOR_ONLY, async (req, res) => {
  try {
    const [summaryRes, methodRes, monthlyRes, invStatusRes, cashierRes] = await Promise.all([
      pool.query(`
        SELECT
          COALESCE((SELECT SUM(amount) FROM payments WHERE payment_date::date = CURRENT_DATE), 0)::numeric AS daily_revenue,
          COALESCE((SELECT SUM(amount) FROM payments WHERE date_trunc('month', payment_date) = date_trunc('month', CURRENT_DATE)), 0)::numeric AS monthly_revenue,
          COALESCE((SELECT SUM(amount) FROM payments WHERE date_trunc('year', payment_date) = date_trunc('year', CURRENT_DATE)), 0)::numeric AS annual_revenue,
          COALESCE((SELECT SUM(insurance_covered_amount) FROM invoices WHERE COALESCE(insurance_covered_amount, 0) > 0), 0)::numeric AS insurance_revenue,
          COALESCE((SELECT SUM(total_amount) FROM invoices WHERE LOWER(status) IN ('pending', 'partial', 'unpaid')), 0)::numeric AS outstanding_amount,
          (SELECT COUNT(*)::int FROM invoices WHERE LOWER(status) IN ('pending', 'partial', 'unpaid')) AS outstanding_count,
          COALESCE((SELECT SUM(total_amount) FROM invoices WHERE waived_at IS NOT NULL OR LOWER(status) = 'waived'), 0)::numeric AS waived_amount
      `),
      pool.query(`
        SELECT COALESCE(LOWER(payment_method), 'other') AS method,
               COUNT(*)::int AS count,
               COALESCE(SUM(amount), 0)::numeric AS total
        FROM payments
        GROUP BY 1
        ORDER BY 3 DESC
      `),
      pool.query(`
        SELECT TO_CHAR(date_trunc('month', payment_date), 'YYYY-MM') AS month,
               COALESCE(SUM(amount), 0)::numeric AS revenue
        FROM payments
        WHERE payment_date >= CURRENT_DATE - INTERVAL '11 months'
        GROUP BY 1
        ORDER BY 1 ASC
      `),
      pool.query(`
        SELECT LOWER(status) AS status, COUNT(*)::int AS count, COALESCE(SUM(total_amount), 0)::numeric AS total
        FROM invoices
        GROUP BY 1
        ORDER BY 2 DESC
      `),
      pool.query(`
        SELECT COALESCE(u.email, 'Unassigned') AS cashier_email,
               COUNT(p.id)::int AS transactions,
               COALESCE(SUM(p.amount), 0)::numeric AS total_collected
        FROM payments p
        LEFT JOIN users u ON u.id = p.received_by
        GROUP BY 1
        ORDER BY 3 DESC
        LIMIT 10
      `),
    ]);

    res.json({
      success: true,
      data: {
        currency: 'ETB',
        summary: summaryRes.rows[0] || {},
        byPaymentMethod: methodRes.rows,
        monthlyRevenueTrend: monthlyRes.rows,
        invoicesByStatus: invStatusRes.rows,
        cashierSummary: cashierRes.rows,
      },
    });
  } catch (err) {
    console.error('Financial statistics error:', err);
    res.status(500).json({ success: false, message: 'Failed to load financial statistics' });
  }
});

// ── GET /api/medical-director/dashboard/department-performance ───────────────
router.get('/dashboard/department-performance', ...MEDICAL_DIRECTOR_ONLY, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT
        dep.id,
        dep.name,
        dep.description,
        COUNT(DISTINCT d.id)::int AS doctor_count,
        COUNT(DISTINCT d.id) FILTER (WHERE d.is_available = true)::int AS available_doctors,
        (
          SELECT COUNT(*)::int
          FROM encounter_assignments ea
          JOIN patient_encounters pe ON pe.id = ea.encounter_id
          WHERE ea.department_id = dep.id
        ) AS total_encounters,
        (
          SELECT COUNT(*)::int
          FROM encounter_assignments ea
          JOIN patient_encounters pe ON pe.id = ea.encounter_id
          WHERE ea.department_id = dep.id
            AND UPPER(pe.status) IN ('COMPLETED', 'DISCHARGED', 'PAID')
        ) AS completed_encounters,
        (
          SELECT COUNT(*)::int
          FROM encounter_assignments ea
          JOIN patient_encounters pe ON pe.id = ea.encounter_id
          WHERE ea.department_id = dep.id
            AND UPPER(pe.status) IN ('WAITING_FOR_CONSULTATION', 'WAITING_FOR_DOCTOR', 'IN_CONSULTATION')
        ) AS active_queue
      FROM departments dep
      LEFT JOIN doctors d ON d.department_id = dep.id
      GROUP BY dep.id, dep.name, dep.description
      ORDER BY dep.name ASC
    `);

    res.json({ success: true, data: { departments: result.rows } });
  } catch (err) {
    console.error('Department performance error:', err);
    res.status(500).json({ success: false, message: 'Failed to load department performance' });
  }
});

// ── GET /api/medical-director/dashboard/pending-approvals ────────────────────
router.get('/dashboard/pending-approvals', ...MEDICAL_DIRECTOR_ONLY, async (req, res) => {
  try {
    const [births, deaths, scholarships, specializations, meetings, trainings] = await Promise.all([
      pool.query(`
        SELECT id, registration_number, baby_name, mother_name, certificate_status AS status, created_at
        FROM birth_records
        WHERE LOWER(COALESCE(certificate_status, '')) IN ('pending', 'pending_verification', 'draft', 'submitted')
        ORDER BY created_at DESC LIMIT 10
      `),
      pool.query(`
        SELECT id, record_number, patient_name, immediate_cause, document_status AS status, created_at
        FROM death_records
        WHERE LOWER(COALESCE(document_status, '')) IN ('pending', 'pending_medical_verification', 'verified', 'draft')
        ORDER BY created_at DESC LIMIT 10
      `),
      pool.query(`
        SELECT id, application_number, applicant_name, education_level, status, created_at
        FROM scholarship_applications
        WHERE LOWER(COALESCE(status, '')) IN ('submitted', 'under_review', 'shortlisted', 'pending')
        ORDER BY created_at DESC LIMIT 10
      `),
      pool.query(`
        SELECT id, application_number, applicant_name, current_position, status, created_at
        FROM specialization_applications
        WHERE LOWER(COALESCE(status, '')) IN ('submitted', 'dept_review', 'hr_review', 'board_review', 'pending')
        ORDER BY created_at DESC LIMIT 10
      `),
      pool.query(`
        SELECT id, meeting_number, title, meeting_date, status
        FROM board_meetings
        WHERE LOWER(COALESCE(status, '')) = 'scheduled'
        ORDER BY meeting_date ASC LIMIT 10
      `),
      pool.query(`
        SELECT id, program_code, title, category, start_date, status
        FROM training_programs
        WHERE LOWER(COALESCE(status, '')) IN ('scheduled', 'pending', 'planned')
        ORDER BY start_date ASC LIMIT 10
      `),
    ]);

    res.json({
      success: true,
      data: {
        birthCertificates: births.rows,
        deathCertificates: deaths.rows,
        scholarships: scholarships.rows,
        specializations: specializations.rows,
        boardMeetings: meetings.rows,
        trainingPrograms: trainings.rows,
      },
    });
  } catch (err) {
    console.error('Pending approvals error:', err);
    res.status(500).json({ success: false, message: 'Failed to load pending approvals' });
  }
});

// ── GET /api/medical-director/dashboard/subsystem-oversight ──────────────────
// Read-only governance oversight across Nursing, Lab, Pharmacy, Radiology, Appointments
router.get('/dashboard/subsystem-oversight', ...MEDICAL_DIRECTOR_ONLY, async (req, res) => {
  try {
    const [nursing, lab, pharmacy, radiology, appointments] = await Promise.all([
      pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM nurses) AS total_nurses,
          (SELECT COUNT(*)::int FROM users WHERE role = 'nurse' AND is_active = true) AS active_nurses,
          (SELECT COUNT(*)::int FROM vitals WHERE recorded_at::date = CURRENT_DATE) AS vitals_recorded_today,
          (SELECT COUNT(*)::int FROM triage_assessments WHERE assessed_at::date = CURRENT_DATE) AS triage_today
      `),
      pool.query(`
        SELECT
          COUNT(*)::int AS total_requests,
          COUNT(*) FILTER (WHERE LOWER(status) IN ('ordered', 'pending', 'sample_collected'))::int AS pending_tests,
          COUNT(*) FILTER (WHERE LOWER(status) = 'in_progress')::int AS in_progress_tests,
          COUNT(*) FILTER (WHERE LOWER(status) = 'completed')::int AS completed_tests,
          COUNT(*) FILTER (WHERE LOWER(status) NOT IN ('completed', 'cancelled') AND requested_date < NOW() - INTERVAL '24 hours')::int AS delayed_tests
        FROM lab_tests
      `),
      pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM medicines) AS total_medicines,
          (SELECT COUNT(*)::int FROM inventory WHERE quantity <= COALESCE(reorder_level, 10)) AS low_stock_items,
          (SELECT COUNT(*)::int FROM medication_batches WHERE expiry_date < CURRENT_DATE AND quantity_available > 0) AS expired_batches,
          (SELECT COUNT(*)::int FROM prescriptions WHERE is_dispensed = false AND LOWER(COALESCE(status, '')) NOT IN ('cancelled', 'dispensed')) AS pending_prescriptions,
          (SELECT COUNT(*)::int FROM prescriptions WHERE is_dispensed = true AND dispensed_at::date = CURRENT_DATE) AS dispensed_today
      `),
      pool.query(`
        SELECT
          COUNT(*)::int AS total_requests,
          COUNT(*) FILTER (WHERE LOWER(status) IN ('ordered', 'scheduled', 'identity_verified'))::int AS pending_exams,
          COUNT(*) FILTER (WHERE LOWER(status) IN ('in_progress', 'images_uploaded', 'under_review', 'submitted_for_interpretation'))::int AS in_progress_exams,
          COUNT(*) FILTER (WHERE LOWER(status) = 'completed')::int AS completed_exams,
          COUNT(*) FILTER (WHERE critical_finding = true)::int AS critical_findings
        FROM radiology_orders
      `),
      pool.query(`
        SELECT
          COUNT(*)::int AS total_appointments,
          COUNT(*) FILTER (WHERE appointment_date::date = CURRENT_DATE)::int AS todays_appointments,
          COUNT(*) FILTER (WHERE LOWER(status) IN ('scheduled', 'confirmed'))::int AS upcoming_appointments,
          COUNT(*) FILTER (WHERE LOWER(status) = 'completed')::int AS completed_appointments,
          COUNT(*) FILTER (WHERE LOWER(status) = 'cancelled')::int AS cancelled_appointments,
          COUNT(*) FILTER (WHERE LOWER(status) IN ('no_show', 'missed'))::int AS missed_appointments
        FROM appointments
      `),
    ]);

    res.json({
      success: true,
      data: {
        nursing: nursing.rows[0] || {},
        laboratory: lab.rows[0] || {},
        pharmacy: pharmacy.rows[0] || {},
        radiology: radiology.rows[0] || {},
        appointments: appointments.rows[0] || {},
        generatedAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    console.error('Subsystem oversight error:', err);
    res.status(500).json({ success: false, message: 'Failed to load subsystem oversight summaries' });
  }
});

module.exports = router;
