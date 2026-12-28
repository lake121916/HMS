const pool = require('../config/database');
const { notifyRoles, notifyUsers, resolvePatientSummary } = require('./notificationService');

/**
 * When a bed becomes available (via discharge or manual status update to 'available'),
 * notify the requesting/admitting doctor(s) for any pending admission requests matching
 * the ward (and bed type when specified), plus ward nurses.
 */
async function notifyBedAvailableForPendingRequests(bed, excludeUserId = null) {
  if (!bed || !bed.id || String(bed.status || '').toLowerCase() !== 'available') {
    return { notifiedDoctors: 0, pendingCount: 0 };
  }

  const wardName = String(bed.ward || '').trim();
  const bedType = String(bed.bed_type || '').trim();

  const pendingRes = await pool.query(
    `SELECT a.id, a.patient_id, a.admitting_doctor_id, a.requested_by, a.requested_ward, a.requested_bed_type, a.priority,
            d.user_id AS doctor_user_id
     FROM admissions a
     LEFT JOIN doctors d ON d.id = a.admitting_doctor_id
     WHERE a.status = 'requested'
       AND a.bed_id IS NULL
       AND (a.requested_ward IS NULL OR TRIM(a.requested_ward) = '' OR LOWER(TRIM(a.requested_ward)) = LOWER($1))
       AND (a.requested_bed_type IS NULL OR TRIM(a.requested_bed_type) = '' OR LOWER(TRIM(a.requested_bed_type)) = 'general' OR LOWER(TRIM(a.requested_bed_type)) = LOWER($2))
     ORDER BY
       CASE LOWER(COALESCE(a.priority, 'routine'))
         WHEN 'emergency' THEN 1
         WHEN 'urgent' THEN 2
         ELSE 3
       END,
       a.requested_at ASC
     LIMIT 10`,
    [wardName, bedType]
  );

  const pendingRows = pendingRes?.rows || [];
  const bedLabel = `${wardName || 'Ward'} — Bed ${bed.bed_number || bed.id}`;

  if (pendingRows.length === 0) {
    await notifyRoles({
      roles: ['ward_nurse'],
      type: 'admission',
      title: 'Ward Bed Ready & Available',
      message: `${bedLabel} is now available for inpatient admission.`,
      metadata: { bed_id: bed.id, ward: wardName, bed_number: bed.bed_number },
      excludeUserId,
    }).catch(() => {});
    return { notifiedDoctors: 0, pendingCount: 0 };
  }

  const doctorIdsNotified = new Set();
  for (const reqRow of pendingRows) {
    const targetUserId = reqRow.doctor_user_id || reqRow.requested_by;
    if (targetUserId && !doctorIdsNotified.has(Number(targetUserId))) {
      doctorIdsNotified.add(Number(targetUserId));
      const pat = await resolvePatientSummary(reqRow.patient_id).catch(() => ({ name: `Patient #${reqRow.patient_id}` }));
      await notifyUsers({
        userIds: [targetUserId],
        patientId: reqRow.patient_id,
        type: 'admission',
        title: 'Suitable Bed Now Available',
        message: `${bedLabel} is now available for your pending admission request (${pat.name}). Ward Nurse can assign and confirm admission.`,
        metadata: { admission_id: reqRow.id, bed_id: bed.id, ward: wardName, bed_number: bed.bed_number },
        excludeUserId,
      }).catch(() => {});
    }
  }

  await notifyRoles({
    roles: ['ward_nurse'],
    type: 'admission',
    title: 'Bed Available for Pending Admission',
    message: `${bedLabel} is now available — ${pendingRows.length} pending admission request(s) waiting for this ward.`,
    metadata: { bed_id: bed.id, ward: wardName, bed_number: bed.bed_number, pending_count: pendingRows.length },
    excludeUserId,
  }).catch(() => {});

  return { notifiedDoctors: doctorIdsNotified.size, pendingCount: pendingRows.length };
}

module.exports = { notifyBedAvailableForPendingRequests };
