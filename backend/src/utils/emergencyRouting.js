/**
 * Emergency Intake Routing Helper
 * Routes every emergency arrival directly to the Emergency Department
 * and notifies Emergency Doctors specifically (plus Nurses for rapid triage/vitals).
 */

const { notifyUsers, notifyRoles } = require('../services/notificationService');

async function findEmergencyDepartmentAndDoctors(db) {
  const deptRes = await db.query(
    `SELECT id, name
     FROM departments
     WHERE LOWER(name) LIKE '%emerg%'
     ORDER BY id ASC
     LIMIT 1`
  );
  const emergencyDept = deptRes?.rows?.[0] || null;

  const docsRes = await db.query(
    `SELECT d.id AS doctor_id,
            d.user_id,
            d.department_id,
            TRIM(COALESCE(d.first_name, '') || ' ' || COALESCE(d.last_name, '')) AS doctor_name,
            d.specialization
     FROM doctors d
     LEFT JOIN users u ON u.id = d.user_id
     WHERE (
       ($1::int IS NOT NULL AND d.department_id = $1::int)
       OR LOWER(COALESCE(d.specialization, '')) LIKE '%emerg%'
     )
       AND d.user_id IS NOT NULL
       AND COALESCE(u.is_active, true) = true
     ORDER BY CASE WHEN d.department_id = $1::int THEN 0 ELSE 1 END, d.id ASC`,
    [emergencyDept ? emergencyDept.id : null]
  );

  return {
    department: emergencyDept,
    doctors: docsRes?.rows || [],
    doctorUserIds: Array.from(new Set((docsRes?.rows || []).map((r) => Number(r.user_id)).filter((n) => n > 0)))
  };
}

/**
 * Ensures an emergency encounter has an encounter_assignments entry pointing to
 * the Emergency Department (leaving doctor_id NULL so any ED doctor can atomically claim it)
 * and notifies Emergency Doctors specifically.
 *
 * Non-fatal: never delays or rolls back life-saving emergency registration.
 */
async function assignEmergencyToDepartment(client, { encounterId, assignedBy, notes }) {
  try {
    const deptRes = await client.query(
      `SELECT id, name FROM departments WHERE LOWER(name) LIKE '%emerg%' ORDER BY id ASC LIMIT 1`
    );
    const dept = deptRes?.rows?.[0] || null;
    if (!dept) return null;

    const existing = await client.query(
      `SELECT id, department_id, doctor_id FROM encounter_assignments WHERE encounter_id = $1 LIMIT 1`,
      [encounterId]
    );
    if (existing?.rows?.length) {
      if (!existing.rows[0].department_id) {
        await client.query(
          `UPDATE encounter_assignments SET department_id = $1 WHERE id = $2`,
          [dept.id, existing.rows[0].id]
        );
      }
      return dept;
    }

    await client.query(
      `INSERT INTO encounter_assignments (encounter_id, department_id, doctor_id, assigned_by, notes, assigned_at)
       VALUES ($1, $2, NULL, $3, $4, NOW())`,
      [
        encounterId,
        dept.id,
        assignedBy || null,
        notes || 'Auto-routed on emergency arrival to Emergency Department doctor queue'
      ]
    );
    return dept;
  } catch (err) {
    console.warn('Non-fatal assignEmergencyToDepartment warning:', err.message);
    return null;
  }
}

async function notifyEmergencyArrival(db, {
  encounterId,
  encounterNumber,
  patientId,
  displayName,
  temporaryMrn = null,
  chiefComplaint = null,
  excludeUserId = null
}) {
  try {
    const { department, doctorUserIds } = await findEmergencyDepartmentAndDoctors(db);
    const encLabel = encounterNumber || `#${encounterId}`;
    const deptLabel = department?.name || 'Emergency Department';
    const detailText = chiefComplaint ? ` — ${chiefComplaint}` : '';
    const metadata = {
      encounter_id: encounterId,
      encounter_number: encounterNumber,
      department_id: department?.id || null,
      department_name: deptLabel,
      priority: 'emergency',
      temporary_mrn: temporaryMrn || null,
      stage: 'emergency_doctor'
    };

    // 1. Notify Emergency Doctors specifically (never spam unrelated specialty doctors)
    if (doctorUserIds.length > 0) {
      await notifyUsers({
        userIds: doctorUserIds,
        patientId,
        type: 'alert',
        title: 'Emergency Patient Arrived — ED Doctor',
        message: `${displayName} (${encLabel}) arrived at ${deptLabel}${detailText}. Ready for immediate evaluation & atomic claim.`,
        metadata,
        excludeUserId
      });
    } else {
      // Fallback only if no Emergency Doctor is configured in the DB
      await notifyRoles({
        roles: ['doctor'],
        patientId,
        type: 'alert',
        title: 'Emergency Patient Arrived — ED Doctor',
        message: `${displayName} (${encLabel}) arrived at ${deptLabel}${detailText}. Ready for immediate evaluation.`,
        metadata,
        excludeUserId
      });
    }

    // 2. Simultaneously alert Nursing (for rapid vitals/triage) & Medical Director (oversight)
    await notifyRoles({
      roles: ['nurse', 'hospital_manager'],
      patientId,
      type: 'alert',
      title: 'Emergency Arrival — Triage & Vitals',
      message: `${displayName} (${encLabel}) arrived at ${deptLabel} (fees deferred)${detailText}. Routed to Emergency Doctor queue.`,
      metadata: { ...metadata, stage: 'triage' },
      excludeUserId
    });
  } catch (err) {
    console.warn('Non-fatal notifyEmergencyArrival warning:', err.message);
  }
}

module.exports = {
  findEmergencyDepartmentAndDoctors,
  assignEmergencyToDepartment,
  notifyEmergencyArrival
};
