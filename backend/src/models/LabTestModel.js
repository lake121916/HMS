const pool = require('../config/database');

class LabTestModel {
  static async findAll({ patientId, doctorId, status, role, userId }) {
    let query = `
      SELECT lt.*, p.first_name||' '||p.last_name AS patient_name,
        COALESCE(p.temporary_mrn, 'PAT-' || p.id) AS patient_mrn,
        p.gender AS patient_gender,
        p.date_of_birth AS patient_dob,
        p.phone AS patient_phone,
        pe.encounter_type,
        (LOWER(COALESCE(pe.encounter_type, '')) = 'emergency' OR LOWER(COALESCE(lt.priority, '')) IN ('stat', 'emergency')) AS is_emergency,
        d.first_name||' '||d.last_name AS doctor_name,
        lr.results, lr.reference_range, lr.is_abnormal, lr.result_date, lr.notes AS result_notes,
        u_tech.first_name||' '||u_tech.last_name AS technician_name
      FROM lab_tests lt
      JOIN patients p ON lt.patient_id = p.id
      LEFT JOIN patient_encounters pe ON lt.encounter_id = pe.id
      LEFT JOIN doctors d ON lt.doctor_id = d.id
      LEFT JOIN lab_results lr ON lr.id = (
        SELECT id FROM lab_results WHERE lab_test_id = lt.id ORDER BY result_date DESC, id DESC LIMIT 1
      )
      LEFT JOIN users u_tech ON lr.technician_id = u_tech.id
      WHERE 1=1
    `;
    const params = [];
    let idx = 1;

    if (role === 'patient') {
      const pat = await pool.query('SELECT id FROM patients WHERE user_id=$1', [userId]);
      if (!pat.rows.length) return [];
      query += ` AND lt.patient_id=$${idx++}`;
      params.push(pat.rows[0].id);
    } else if (role === 'doctor') {
      const doc = await pool.query('SELECT id FROM doctors WHERE user_id=$1', [userId]);
      if (doc.rows.length) {
        query += ` AND lt.doctor_id=$${idx++}`;
        params.push(doc.rows[0].id);
      }
    } else if (patientId) {
      query += ` AND lt.patient_id=$${idx++}`;
      params.push(patientId);
    }

    if (status) {
      query += ` AND lt.status=$${idx++}`;
      params.push(status);
    }

    query += ` ORDER BY
      CASE LOWER(COALESCE(lt.priority, 'normal'))
        WHEN 'stat' THEN 1 WHEN 'emergency' THEN 1 WHEN 'urgent' THEN 2 WHEN 'high' THEN 3 ELSE 4
      END,
      lt.requested_date DESC`;
    const result = await pool.query(query, params);
    return result.rows;
  }

  static async findById(id) {
    const result = await pool.query('SELECT * FROM lab_tests WHERE id = $1', [id]);
    return result.rows[0] || null;
  }

  static async create({ patientId, doctorId, testName, testType, priority, notes, encounterId }) {
    const result = await pool.query(
      `INSERT INTO lab_tests (patient_id, doctor_id, test_name, test_type, priority, notes, status, encounter_id)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending', $7) RETURNING *`,
      [patientId, doctorId || null, testName, testType || null, priority || 'normal', notes || null, encounterId || null]
    );
    return result.rows[0];
  }

  static async updateStatus(id, { status, workflowStatus, notes }) {
    const result = await pool.query(
      `UPDATE lab_tests SET status=COALESCE($1, status), workflow_status=COALESCE($2, workflow_status), notes=COALESCE($3, notes), updated_at=NOW()
       WHERE id=$4 RETURNING *`,
      [status || null, workflowStatus, notes || null, id]
    );
    return result.rows[0];
  }

  static async addResult({ labTestId, technicianId, results, referenceRange, isAbnormal, notes, action = 'submit' }) {
    const isDraft = action === 'draft';
    const existingRes = await pool.query(
      'SELECT id FROM lab_results WHERE lab_test_id = $1 ORDER BY result_date DESC, id DESC LIMIT 1',
      [labTestId]
    );

    let resResult;
    if (existingRes.rows.length > 0) {
      resResult = await pool.query(
        `UPDATE lab_results
         SET technician_id=$1, results=$2, reference_range=$3, is_abnormal=$4, notes=$5, result_date=NOW(), updated_at=NOW()
         WHERE id=$6 RETURNING *`,
        [technicianId, results, referenceRange || null, isAbnormal || false, notes || null, existingRes.rows[0].id]
      );
    } else {
      resResult = await pool.query(
        `INSERT INTO lab_results (lab_test_id, technician_id, results, reference_range, is_abnormal, notes)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [labTestId, technicianId, results, referenceRange || null, isAbnormal || false, notes || null]
      );
    }

    const nextStatus = isDraft ? 'in_progress' : 'completed';
    const nextWorkflowStatus = isDraft ? 'in_progress' : 'ready';
    await pool.query(
      `UPDATE lab_tests SET status=$1, workflow_status=$2, updated_at=NOW() WHERE id=$3`,
      [nextStatus, nextWorkflowStatus, labTestId]
    );
    return resResult.rows[0];
  }
}

module.exports = LabTestModel;
