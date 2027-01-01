const bcrypt = require('bcryptjs');
const pool = require('../config/database');
const { sendSuccess, sendError, handleAsync } = require('../utils/response');
const patientQrService = require('../services/patientQrService');
const socketService = require('../services/socketService');
const { notifyRoles, resolvePatientSummary } = require('../services/notificationService');
const { assignEmergencyToDepartment, notifyEmergencyArrival } = require('../utils/emergencyRouting');
const { writeAuditLog } = require('../utils/auditLogger');
const {
  claimIdempotencyKey,
  completeIdempotencyKey,
  releaseIdempotencyKey
} = require('../utils/idempotency');

const UPDATABLE_PATIENT_FIELDS = new Set([
  'first_name', 'last_name', 'date_of_birth', 'estimated_age', 'gender', 'phone', 'email',
  'address', 'blood_type', 'allergies', 'emergency_contact_name',
  'emergency_contact_phone', 'insurance_number', 'medical_history', 'status',
  'is_unidentified', 'registration_incomplete', 'missing_fields_note'
]);

const normalizePhoneVariants = (rawPhone) => {
  const raw = String(rawPhone || '').trim();
  if (!raw) return [];
  const variants = new Set([raw]);
  if (raw.startsWith('09') || raw.startsWith('07')) {
    variants.add(`+251${raw.slice(1)}`);
    variants.add(`251${raw.slice(1)}`);
  } else if (raw.startsWith('+2519') || raw.startsWith('+2517')) {
    variants.add(`0${raw.slice(5)}`);
    variants.add(raw.slice(1));
  } else if (raw.startsWith('2519') || raw.startsWith('2517')) {
    variants.add(`+${raw}`);
    variants.add(`0${raw.slice(3)}`);
  }
  return Array.from(variants);
};

const findDuplicatePatients = async (
  db,
  { phone, first_name, last_name, date_of_birth, insurance_number, recentOnly = false }
) => {
  const params = [];
  const conditions = [];

  if (!recentOnly) {
    if (phone && String(phone).trim().length >= 8) {
      const variants = normalizePhoneVariants(phone);
      params.push(variants);
      const pArr = `$${params.length}`;
      conditions.push(`phone = ANY(${pArr})`);
    }

    if (first_name && last_name && date_of_birth) {
      params.push(String(first_name).trim());
      const fn = `$${params.length}`;
      params.push(String(last_name).trim());
      const ln = `$${params.length}`;
      params.push(date_of_birth);
      const dob = `$${params.length}`;
      conditions.push(`(LOWER(first_name) = LOWER(${fn}) AND LOWER(last_name) = LOWER(${ln}) AND date_of_birth = ${dob}::date)`);
    }

    if (insurance_number && String(insurance_number).trim().length >= 4) {
      params.push(String(insurance_number).trim());
      const ins = `$${params.length}`;
      conditions.push(`(insurance_number = ${ins} AND insurance_number IS NOT NULL AND insurance_number != '')`);
    }
  } else if (first_name && last_name && date_of_birth) {
    params.push(String(first_name).trim());
    const fn = `$${params.length}`;
    params.push(String(last_name).trim());
    const ln = `$${params.length}`;
    params.push(date_of_birth);
    const dob = `$${params.length}`;
    params.push(phone ? String(phone).trim() : '');
    const ph = `$${params.length}`;
    conditions.push(`(LOWER(first_name) = LOWER(${fn}) AND LOWER(last_name) = LOWER(${ln}) AND date_of_birth = ${dob}::date AND COALESCE(phone, '') = ${ph} AND created_at >= NOW() - INTERVAL '2 minutes')`);
  }

  if (conditions.length === 0) return [];

  const query = `
    SELECT id, first_name, last_name, date_of_birth, estimated_age, gender, phone, email,
           insurance_number, temporary_mrn, is_unidentified, registration_incomplete, created_at
    FROM patients
    WHERE COALESCE(status, 'active') != 'merged'
      AND (${conditions.join(' OR ')})
    LIMIT 5
  `;

  const result = await db.query(query, params);
  const rows = result?.rows || [];
  const phoneVariants = normalizePhoneVariants(phone);

  return rows.map((row) => {
    const reasons = [];
    if (phone && row.phone && phoneVariants.some((v) => row.phone === v || row.phone.includes(v))) {
      reasons.push('Phone number match');
    }
    if (
      first_name && last_name && row.first_name && row.last_name &&
      row.first_name.toLowerCase() === String(first_name).trim().toLowerCase() &&
      row.last_name.toLowerCase() === String(last_name).trim().toLowerCase()
    ) {
      reasons.push('Full name match');
    }
    if (date_of_birth && row.date_of_birth) {
      const d1 = new Date(row.date_of_birth).toISOString().slice(0, 10);
      const d2 = new Date(date_of_birth).toISOString().slice(0, 10);
      if (d1 === d2) reasons.push('Date of birth match');
    }
    if (insurance_number && row.insurance_number === insurance_number) {
      reasons.push('Insurance/CBHI number match');
    }

    return {
      id: row.id,
      mrn: patientQrService.formatMrn(row.id),
      first_name: row.first_name,
      last_name: row.last_name,
      phone: row.phone,
      date_of_birth: row.date_of_birth,
      gender: row.gender,
      insurance_number: row.insurance_number,
      created_at: row.created_at,
      match_reasons: reasons.length ? reasons : ['Demographic similarity']
    };
  });
};

// Helper function to convert camelCase to snake_case
const toSnakeCase = (obj) => {
  const result = {};
  for (const key in obj) {
    const snakeKey = key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
    result[snakeKey] = obj[key];
  }
  return result;
};

// Capitalize the first letter of each word in a person's name
const capitalizePersonName = (value) => {
  return String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/(^|\s)([a-z\u00e0-\u00ff])/g, (_, sep, ch) => `${sep}${ch.toUpperCase()}`);
};

// Build parameterized WHERE clause restricting patient search to Name, PID, and Phone only
const buildPatientSearchClause = (rawInput, params, alias = 'p') => {
  const col = (name) => (alias ? `${alias}.${name}` : name);
  const rawSearch = String(rawInput || '').trim();
  const patMatch = rawSearch.match(/^(?:PAT-?|PID-?|#)?(\d+)$/i);
  const numericPart = patMatch ? patMatch[1] : null;

  let altPhone = null;
  if (rawSearch.startsWith('09') || rawSearch.startsWith('07')) {
    altPhone = `+251${rawSearch.slice(1)}`;
  } else if (rawSearch.startsWith('+2519') || rawSearch.startsWith('+2517')) {
    altPhone = `0${rawSearch.slice(5)}`;
  } else if (rawSearch.startsWith('2519') || rawSearch.startsWith('2517')) {
    altPhone = `0${rawSearch.slice(4)}`;
  }

  params.push(`%${rawSearch}%`);
  const sIdx = params.length;

  let searchClause = `(${col('first_name')} ILIKE $${sIdx} OR ${col('last_name')} ILIKE $${sIdx} OR ${col('phone')} ILIKE $${sIdx} OR (${col('first_name')} || ' ' || ${col('last_name')}) ILIKE $${sIdx} OR ${col('id')}::text ILIKE $${sIdx} OR COALESCE(${col('temporary_mrn')}, '') ILIKE $${sIdx})`;

  if (numericPart) {
    params.push(parseInt(numericPart, 10));
    searchClause += ` OR ${col('id')} = $${params.length}`;
  }

  if (altPhone) {
    params.push(`%${altPhone}%`);
    searchClause += ` OR ${col('phone')} ILIKE $${params.length}`;
  }

  return searchClause;
};

// Shared filter builder for list & count queries to avoid filter drift
const buildPatientWhereClause = ({ search, gender, bloodType, status, registrationDate }, params) => {
  const clauses = ['1=1'];

  if (search && String(search).trim()) {
    clauses.push(`(${buildPatientSearchClause(search, params, 'p')})`);
  }

  if (gender && gender !== 'all') {
    params.push(String(gender).trim().toLowerCase());
    clauses.push(`LOWER(p.gender) = $${params.length}`);
  }

  if (bloodType && bloodType !== 'all') {
    params.push(String(bloodType).trim());
    clauses.push(`p.blood_type = $${params.length}`);
  }

  if (status && status !== 'all') {
    const normalizedStatus = String(status).trim().toLowerCase();
    params.push(normalizedStatus);
    clauses.push(`COALESCE(p.status, 'active') = $${params.length}`);
  } else if (!status) {
    clauses.push(`COALESCE(p.status, 'active') != 'merged'`);
  }

  if (registrationDate && registrationDate !== 'all') {
    switch (registrationDate) {
      case 'today':
        clauses.push('p.created_at >= CURRENT_DATE');
        break;
      case '7d':
        clauses.push("p.created_at >= NOW() - INTERVAL '7 days'");
        break;
      case '30d':
        clauses.push("p.created_at >= NOW() - INTERVAL '30 days'");
        break;
      case 'year':
        clauses.push("p.created_at >= DATE_TRUNC('year', CURRENT_DATE)");
        break;
      default:
        if (/^\d{4}-\d{2}-\d{2}$/.test(String(registrationDate))) {
          params.push(String(registrationDate));
          clauses.push(`p.created_at::date = $${params.length}::date`);
        }
        break;
    }
  }

  return clauses.join(' AND ');
};

const resolvePatientSortClause = (sortBy, sortOrder) => {
  const dir = String(sortOrder || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
  switch (sortBy) {
    case 'patient':
      return `p.first_name ${dir}, p.last_name ${dir}, p.id ${dir}`;
    case 'contact':
      return `COALESCE(p.phone, '') ${dir}, p.id DESC`;
    case 'dob':
      return `p.date_of_birth ${dir}, p.id DESC`;
    case 'gender':
      return `p.gender ${dir}, p.id DESC`;
    case 'blood_type':
      return `COALESCE(p.blood_type, 'ZZZ') ${dir}, p.id DESC`;
    case 'last_visit':
      return `last_visit ${dir} NULLS LAST, p.created_at DESC`;
    case 'status':
      return `COALESCE(p.status, 'active') ${dir}, p.id DESC`;
    default:
      return 'last_visit DESC NULLS LAST, p.created_at DESC, p.id DESC';
  }
};

const ADMIN_ONLY_PATIENT_ROLES = ['receptionist', 'cashier'];

const sanitizePatientRowForRole = (row, role) => {
  if (!row || !ADMIN_ONLY_PATIENT_ROLES.includes(role)) return row;
  const { medical_history, allergies, ...safeRow } = row;
  return safeRow;
};

const getAllPatients = handleAsync(async (req, res) => {
  const pageNum = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const offset = (pageNum - 1) * limitNum;
  const { search, gender, bloodType, status, registrationDate, sortBy, sortOrder } = req.query;

  const params = [];
  const whereSql = buildPatientWhereClause({ search, gender, bloodType, status, registrationDate }, params);
  const orderSql = resolvePatientSortClause(sortBy, sortOrder);

  const query = `
    SELECT
      p.*,
      COALESCE(p.temporary_mrn, CONCAT('PAT-', LPAD(p.id::text, 4, '0'))) AS mrn,
      COALESCE(p.status, 'active') AS status,
      COALESCE((SELECT COUNT(*)::int FROM patient_encounters pe WHERE pe.patient_id = p.id), 0) AS encounter_count,
      (SELECT MAX(pe.created_at) FROM patient_encounters pe WHERE pe.patient_id = p.id) AS last_encounter_at,
      active_enc.id AS active_encounter_id,
      active_enc.encounter_number AS active_encounter_number,
      active_enc.status AS active_encounter_status,
      active_enc.encounter_type AS active_encounter_type,
      NULLIF(
        GREATEST(
          COALESCE((SELECT MAX(COALESCE(pe.updated_at, pe.created_at)) FROM patient_encounters pe WHERE pe.patient_id = p.id), TO_TIMESTAMP(0)),
          COALESCE((SELECT MAX(a.appointment_date) FROM appointments a WHERE a.patient_id = p.id AND a.status != 'cancelled'), TO_TIMESTAMP(0))
        ),
        TO_TIMESTAMP(0)
      ) AS last_visit
    FROM patients p
    LEFT JOIN users u ON u.id = p.user_id
    LEFT JOIN LATERAL (
      SELECT id, encounter_number, status, encounter_type
      FROM patient_encounters pe
      WHERE pe.patient_id = p.id
        AND UPPER(COALESCE(pe.status, '')) NOT IN (
          'COMPLETED', 'DISCHARGED', 'CANCELLED', 'PAID', 'NO_SHOW', 'REFERRED'
        )
      ORDER BY pe.created_at DESC
      LIMIT 1
    ) active_enc ON true
    WHERE ${whereSql}
    ORDER BY ${orderSql}
    LIMIT $${params.length + 1} OFFSET $${params.length + 2}
  `;

  const result = await pool.query(query, [...params, limitNum, offset]);

  const countParams = [];
  const countWhereSql = buildPatientWhereClause({ search, gender, bloodType, status, registrationDate }, countParams);
  const countQuery = `
    SELECT COUNT(*)
    FROM patients p
    LEFT JOIN users u ON u.id = p.user_id
    WHERE ${countWhereSql}
  `;

  const countResult = await pool.query(countQuery, countParams);
  const total = parseInt(countResult.rows[0].count, 10) || 0;

  sendSuccess(res, {
    patients: result.rows.map((row) => sanitizePatientRowForRole(row, req.user?.role)),
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.max(1, Math.ceil(total / limitNum))
    }
  });
});

const getPatientById = handleAsync(async (req, res) => {
  const { id } = req.params;

  const result = await pool.query(
    'SELECT * FROM patients WHERE id = $1',
    [id]
  );

  if (result.rows.length === 0) {
    return sendError(res, 'Patient not found', 404);
  }

  const patient = result.rows[0];
  if (req.user?.role === 'patient' && patient.user_id !== req.user.id) {
    return sendError(res, 'Access denied: you can only view your own patient record', 403);
  }

  sendSuccess(res, sanitizePatientRowForRole(patient, req.user?.role));
});

const checkDuplicatePatient = handleAsync(async (req, res) => {
  const data = toSnakeCase(req.body);
  const { phone, first_name, last_name, date_of_birth, insurance_number } = data;

  const hasCriteria =
    (phone && String(phone).trim().length >= 8) ||
    (first_name && last_name && date_of_birth) ||
    (insurance_number && String(insurance_number).trim().length >= 4);

  if (!hasCriteria) {
    return sendSuccess(res, { duplicates: [], count: 0, has_duplicates: false }, 'No search criteria provided');
  }

  const duplicates = await findDuplicatePatients(pool, {
    phone,
    first_name,
    last_name,
    date_of_birth,
    insurance_number
  });

  sendSuccess(res, {
    duplicates,
    count: duplicates.length,
    has_duplicates: duplicates.length > 0
  }, duplicates.length > 0 ? 'Potential duplicate patient records found' : 'No duplicate records found');
});

const registerPatient = handleAsync(async (req, res) => {
  const data = toSnakeCase(req.body);
  const {
    first_name, last_name, date_of_birth, estimated_age, gender, phone, email,
    address, blood_type, allergies, emergency_contact_name,
    emergency_contact_phone, insurance_number, medical_history,
    intake_pathway = 'self_pay', waiver_reason, allow_duplicate,
    is_unidentified = false, chief_complaint, missing_fields_note,
    password  // optional: admin may supply a real password
  } = data;

  const normalizedPathway = String(intake_pathway || 'self_pay').toLowerCase().trim();
  const isEmergencyIntake = normalizedPathway === 'emergency' || is_unidentified === true || is_unidentified === 'true';

  if (!isEmergencyIntake && (!first_name || !last_name || !date_of_birth || !gender)) {
    return sendError(res, 'first_name, last_name, date_of_birth, and gender are required', 400);
  }

  const parsedEstimatedAge =
    estimated_age !== undefined && estimated_age !== null && String(estimated_age).trim() !== ''
      ? Math.max(0, Math.min(130, parseInt(estimated_age, 10)))
      : null;

  const effectiveDob = date_of_birth && !isNaN(Date.parse(date_of_birth)) ? date_of_birth : null;
  const effectiveGender = gender && ['male', 'female', 'other', 'unknown'].includes(String(gender).toLowerCase())
    ? String(gender).toLowerCase()
    : (isEmergencyIntake ? 'unknown' : null);

  const idempotencyKey = req.get('X-Idempotency-Key') || data.idempotency_key || null;
  const idem = claimIdempotencyKey('patient_reg', req.user?.id, idempotencyKey);
  if (idem.conflict) {
    if (idem.reason === 'in_progress') {
      return res.status(409).json({
        success: false,
        code: 'SUBMISSION_IN_PROGRESS',
        message: 'Patient registration is already being processed. Please wait to avoid duplicate records.'
      });
    }
    return res.status(409).json({
      success: false,
      code: 'DUPLICATE_SUBMISSION',
      message: 'Duplicate submission prevented: this patient registration was already completed.',
      data: idem.data || undefined
    });
  }

  const formattedFirstName = first_name && String(first_name).trim()
    ? capitalizePersonName(first_name)
    : (is_unidentified ? 'Unidentified' : 'Emergency');
  const formattedLastName = last_name && String(last_name).trim()
    ? capitalizePersonName(last_name)
    : (is_unidentified ? 'Pending ID' : (phone ? 'Patient' : 'Walk-In'));

  // Handle email: if patient has no email, generate a unique internal clinical account identifier
  const cleanFirst = String(formattedFirstName).toLowerCase().replace(/[^a-z0-9]/g, '');
  const cleanLast = String(formattedLastName).toLowerCase().replace(/[^a-z0-9]/g, '');
  const randomSuffix = Math.random().toString(36).substring(2, 7);
  const effectiveEmail = (email && String(email).trim())
    ? String(email).toLowerCase().trim()
    : `pat.${cleanFirst || 'patient'}.${cleanLast || 'record'}.${Date.now().toString(36)}.${randomSuffix}@hospital.local`;

  // Check if email already taken
  const existing = await pool.query('SELECT id FROM users WHERE email = $1', [effectiveEmail]);
  if (existing.rows.length > 0) {
    releaseIdempotencyKey(idem.compositeKey);
    return sendError(res, 'An account with this email already exists', 409);
  }

  // Use provided password or generate a secure random one
  const rawPassword = password || Math.random().toString(36).slice(-10) + 'A1!';
  const hashedPassword = await bcrypt.hash(rawPassword, 10);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Serialize concurrent registrations for the same patient identity or phone
    const lockSeed = `patient_reg:${formattedFirstName.toLowerCase()}|${formattedLastName.toLowerCase()}|${effectiveDob || parsedEstimatedAge || 'emergency'}`;
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockSeed]);

    const allowDup = allow_duplicate === true || allow_duplicate === 'true';
    const shouldCheckDup = !isEmergencyIntake || Boolean(phone && String(phone).trim().length >= 8) || Boolean(first_name && last_name && effectiveDob);
    const duplicates = shouldCheckDup
      ? await findDuplicatePatients(client, {
          phone,
          first_name: formattedFirstName,
          last_name: formattedLastName,
          date_of_birth: effectiveDob,
          insurance_number,
          recentOnly: allowDup
        })
      : [];

    if (duplicates.length > 0) {
      await client.query('ROLLBACK');
      releaseIdempotencyKey(idem.compositeKey);
      const top = duplicates[0];
      return res.status(409).json({
        success: false,
        code: allowDup ? 'DUPLICATE_SUBMISSION' : 'DUPLICATE_PATIENT',
        message: allowDup
          ? `Duplicate submission blocked: ${top.first_name} ${top.last_name} (${top.mrn}) was just registered.`
          : `Potential duplicate patient found: ${top.first_name} ${top.last_name} (${top.mrn}). Select the existing record or confirm distinct individual.`,
        data: { duplicates }
      });
    }

    const userResult = await client.query(
      'INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id',
      [effectiveEmail, hashedPassword, 'patient']
    );
    const userId = userResult.rows[0].id;

    let generatedTempMrn = null;
    let resolvedLastName = formattedLastName;
    if (is_unidentified) {
      generatedTempMrn = await patientQrService.generateNextUnidentifiedId(client);
      if (!last_name || !String(last_name).trim()) {
        resolvedLastName = generatedTempMrn;
      }
    }

    const isIncompleteEmergency = isEmergencyIntake && (
      Boolean(is_unidentified) ||
      !first_name || !String(first_name).trim() ||
      !last_name || !String(last_name).trim() ||
      (!effectiveDob && (parsedEstimatedAge === null || Number.isNaN(parsedEstimatedAge))) ||
      !effectiveGender || effectiveGender === 'unknown' ||
      !phone || !String(phone).trim()
    );

    const patientResult = isEmergencyIntake
      ? await client.query(
          `INSERT INTO patients (
            user_id, first_name, last_name, date_of_birth, estimated_age, gender, phone, email, address, blood_type,
            allergies, emergency_contact_name, emergency_contact_phone, insurance_number, medical_history,
            is_unidentified, temporary_mrn, registration_incomplete, missing_fields_note
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19) RETURNING *`,
          [
            userId, formattedFirstName, resolvedLastName, effectiveDob,
            Number.isFinite(parsedEstimatedAge) ? parsedEstimatedAge : null,
            effectiveGender, phone || null, effectiveEmail, address || null, blood_type || null,
            allergies || null, emergency_contact_name || null, emergency_contact_phone || null,
            insurance_number || null, medical_history || null,
            Boolean(is_unidentified), generatedTempMrn, isIncompleteEmergency,
            missing_fields_note || (isIncompleteEmergency ? 'Registered under emergency fast-track; complete remaining demographics after stabilization' : null)
          ]
        )
      : await client.query(
          `INSERT INTO patients (user_id, first_name, last_name, date_of_birth, gender, phone, email, address, blood_type,
            allergies, emergency_contact_name, emergency_contact_phone, insurance_number, medical_history)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
          [userId, formattedFirstName, resolvedLastName, effectiveDob, effectiveGender, phone || null,
            effectiveEmail, address || null, blood_type || null, allergies || null,
            emergency_contact_name || null, emergency_contact_phone || null,
            insurance_number || null, medical_history || null]
        );

    const patientRow = patientResult.rows[0];
    const qrIdentity = await patientQrService.ensurePatientQrIdentity(client, {
      patientId: patientRow.id,
      actorUserId: req.user.id,
      req
    });

    // ── AUTOMATIC INVOICE & ENCOUNTER GENERATION (3 INTAKE PATHWAYS) ────────
    let autoInvoice = null;
    let initialEncounter = null;
    let emergencyAlertRecord = null;
    try {
      const pathway = String(intake_pathway || 'self_pay').toLowerCase().trim();
      let invStatus = 'pending';
      let invNotes = 'Automatic Patient Registration Fee';
      let waiverReasonText = null;
      let waivedById = null;
      let waivedAtDate = null;

      if (pathway === 'cbhi') {
        invStatus = 'waived';
        invNotes = `CBHI Registration Fee Waiver - Verified Member: ${insurance_number || 'Kebele Booklet'}. Reason: ${waiver_reason || 'CBHI Membership Card Verified'}`;
        waiverReasonText = waiver_reason || 'CBHI Membership Card Verified';
        waivedById = req.user.id;
        waivedAtDate = new Date();
      } else if (pathway === 'indigent') {
        invStatus = 'waived';
        invNotes = `Indigent Registration Fee Waiver - Approved Eligibility. Reason: ${waiver_reason || 'Indigent Eligibility Verified & Approved'}`;
        waiverReasonText = waiver_reason || 'Indigent Eligibility Verified & Approved';
        waivedById = req.user.id;
        waivedAtDate = new Date();
      } else if (pathway === 'emergency') {
        invStatus = 'deferred';
        invNotes = 'Emergency Intake - Card Fee Deferred until Clinical Stabilization';
      }

      const autoInvoiceRes = await client.query(
        `INSERT INTO invoices (patient_id, subtotal, tax, discount, total_amount, status, notes, intake_pathway, waiver_reason, waived_by, waived_at)
         VALUES ($1, 50.00, 0.00, 0.00, 50.00, $2, $3, $4, $5, $6, $7)
         RETURNING *`,
        [patientRow.id, invStatus, invNotes, pathway, waiverReasonText, waivedById, waivedAtDate]
      );
      if (autoInvoiceRes && autoInvoiceRes.rows && autoInvoiceRes.rows.length) {
        autoInvoice = autoInvoiceRes.rows[0];
        await client.query(
          `INSERT INTO invoice_items 
             (invoice_id, patient_id, description, quantity, unit_price, source_type, source_id)
           VALUES ($1, $2, 'Patient Registration Fee', 1, 50.00, 'other', $3)`,
          [autoInvoice.id, patientRow.id, autoInvoice.id]
        );
      }

      // Automatically create the initial clinical encounter based on pathway
      const encType = pathway === 'emergency' ? 'emergency' : 'outpatient';
      // Emergency, CBHI, and Indigent proceed directly to Triage queue; Self-Pay awaits cashier clearance or triage authorization
      const isWaivedPathway = pathway === 'cbhi' || pathway === 'indigent';
      const encStatus = pathway === 'emergency' || isWaivedPathway ? 'waiting_for_triage' : 'registered';
      const billStatus = isWaivedPathway ? 'waived' : (pathway === 'emergency' ? 'deferred' : 'pending');

      const encRes = await client.query(
        `INSERT INTO patient_encounters (patient_id, encounter_type, status, created_by, intake_pathway, billing_status)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [patientRow.id, encType, encStatus, req.user.id, pathway, billStatus]
      );

      if (encRes.rows.length) {
        initialEncounter = encRes.rows[0];
        const encNumber = `ENC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(initialEncounter.id).padStart(4, '0')}`;
        await client.query(
          `UPDATE patient_encounters SET encounter_number = $1 WHERE id = $2`,
          [encNumber, initialEncounter.id]
        );
        initialEncounter.encounter_number = encNumber;

        if (autoInvoice) {
          await client.query('UPDATE invoices SET encounter_id = $1 WHERE id = $2', [initialEncounter.id, autoInvoice.id]);
          autoInvoice.encounter_id = initialEncounter.id;
        }

        await client.query(
          `INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
           VALUES ('encounter', $1, NULL, $2, $3, $4)`,
          [initialEncounter.id, encStatus, req.user.id, `Patient registered via ${pathway.toUpperCase()} pathway`]
        );

        if (pathway === 'emergency') {
          try {
            await assignEmergencyToDepartment(client, {
              encounterId: initialEncounter.id,
              assignedBy: req.user.id,
              notes: 'Auto-routed on emergency arrival directly to Emergency Department doctor queue'
            });
            const alertReason = chief_complaint
              ? String(chief_complaint).trim()
              : `Emergency ${patientRow.temporary_mrn || patientQrService.formatMrn(patientRow.id)} arrival — routed to Emergency Doctor`;
            const alRes = await client.query(
              `INSERT INTO emergency_alerts (encounter_id, patient_id, priority, reason, status, created_by)
               VALUES ($1, $2, 'emergency', $3, 'active', $4) RETURNING *`,
              [initialEncounter.id, patientRow.id, alertReason, req.user.id]
            );
            emergencyAlertRecord = alRes.rows?.[0] || null;
          } catch (_) {
            // Non-blocking if alert table is mocked in tests
          }
        }
      }
    } catch (invErr) {
      console.warn('Auto invoice/encounter creation deferred:', invErr.message);
    }

    await client.query('COMMIT');

    if (normalizedPathway === 'emergency' && initialEncounter) {
      if (emergencyAlertRecord) {
        try {
          socketService.broadcast('emergency:alert', {
            type: 'emergency_alert',
            alert: {
              ...emergencyAlertRecord,
              encounter_number: initialEncounter.encounter_number,
              first_name: patientRow.first_name,
              last_name: patientRow.last_name,
              gender: patientRow.gender,
              phone: patientRow.phone
            },
            timestamp: new Date().toISOString()
          });
        } catch (_) {}
      }
      const displayName = patientRow.temporary_mrn
        ? `${patientRow.temporary_mrn} (${patientRow.first_name} ${patientRow.last_name})`
        : `${patientRow.first_name} ${patientRow.last_name}`.trim();
      notifyEmergencyArrival(pool, {
        encounterId: initialEncounter.id,
        encounterNumber: initialEncounter.encounter_number,
        patientId: patientRow.id,
        displayName,
        temporaryMrn: patientRow.temporary_mrn || null,
        chiefComplaint: chief_complaint ? String(chief_complaint).trim() : null,
        excludeUserId: req.user.id
      }).catch(() => {});
    }

    // Return both top-level and nested .patient for compatibility with all frontend workflows
    const computedMrn = patientRow.mrn || patientRow.temporary_mrn || patientQrService.formatMrn(patientRow.id);
    const responseData = {
      ...patientRow,
      mrn: computedMrn,
      patient: {
        ...patientRow,
        mrn: computedMrn
      },
      invoice: autoInvoice,
      registration_invoice: autoInvoice,
      encounter: initialEncounter,
      qr: qrIdentity
    };
    if (!password) {
      responseData.generated_password = rawPassword;
      responseData.password_note = 'Share this password with the patient. They should change it upon first login.';
    }

    completeIdempotencyKey(idem.compositeKey, {
      patient: patientRow,
      encounter: initialEncounter
    });

    await writeAuditLog({
      req,
      res,
      action: 'PATIENT_REGISTERED',
      entityType: 'patient',
      entityId: patientRow.id,
      newValues: {
        mrn: patientQrService.formatMrn(patientRow.id),
        first_name: patientRow.first_name,
        last_name: patientRow.last_name,
        gender: patientRow.gender,
        date_of_birth: patientRow.date_of_birth,
        phone: patientRow.phone,
        intake_pathway,
        encounter_id: initialEncounter?.id || null,
        encounter_number: initialEncounter?.encounter_number || null
      }
    });

    sendSuccess(res, responseData, 'Patient registered successfully', 201);
  } catch (err) {
    await client.query('ROLLBACK');
    releaseIdempotencyKey(idem.compositeKey);
    throw err;
  } finally {
    client.release();
  }
});

const updatePatient = handleAsync(async (req, res) => {
  const { id } = req.params;
  const rawUpdates = toSnakeCase(req.body);
  const updates = {};

  for (const [key, val] of Object.entries(rawUpdates)) {
    if (UPDATABLE_PATIENT_FIELDS.has(key) && val !== undefined) {
      updates[key] = val;
    }
  }

  if (Object.keys(updates).length === 0) {
    return sendError(res, 'No valid patient fields provided for update', 400);
  }

  if (typeof updates.first_name === 'string' && updates.first_name.trim()) {
    updates.first_name = capitalizePersonName(updates.first_name);
  }
  if (typeof updates.last_name === 'string' && updates.last_name.trim()) {
    updates.last_name = capitalizePersonName(updates.last_name);
  }
  if (updates.date_of_birth === '') {
    updates.date_of_birth = null;
  }
  if (updates.estimated_age !== undefined) {
    updates.estimated_age =
      updates.estimated_age === null || updates.estimated_age === ''
        ? null
        : parseInt(updates.estimated_age, 10);
  }
  if (typeof updates.gender === 'string') {
    updates.gender = updates.gender.toLowerCase();
  }

  const existingRes = await pool.query('SELECT * FROM patients WHERE id = $1', [id]);
  if (existingRes.rows.length === 0) {
    return sendError(res, 'Patient not found', 404);
  }
  const previousRow = existingRes.rows[0];

  // Auto-resolve temporary/unidentified/incomplete flags once core demographics are completed
  const nextFirst = updates.first_name ?? previousRow.first_name;
  const nextLast = updates.last_name ?? previousRow.last_name;
  const nextDob = 'date_of_birth' in updates ? updates.date_of_birth : previousRow.date_of_birth;
  const nextEstAge = 'estimated_age' in updates ? updates.estimated_age : previousRow.estimated_age;
  const nextGender = updates.gender ?? previousRow.gender;
  const nextPhone = 'phone' in updates ? updates.phone : previousRow.phone;

  const stillPlaceholderName =
    !nextFirst ||
    ['unidentified', 'emergency'].includes(String(nextFirst).trim().toLowerCase()) ||
    !nextLast ||
    /^UNIDENTIFIED-/i.test(String(nextLast).trim()) ||
    ['emergency patient', 'pending id', 'walk-in', 'patient'].includes(String(nextLast).trim().toLowerCase());

  if (previousRow.is_unidentified && !stillPlaceholderName && !('is_unidentified' in updates)) {
    updates.is_unidentified = false;
  }

  if (!('registration_incomplete' in updates) && (previousRow.registration_incomplete || previousRow.is_unidentified)) {
    const hasAgeOrDob = Boolean(nextDob) || (nextEstAge !== null && nextEstAge !== undefined && nextEstAge !== '');
    const hasKnownGender = Boolean(nextGender) && String(nextGender).toLowerCase() !== 'unknown';
    const hasPhone = Boolean(nextPhone && String(nextPhone).trim());
    updates.registration_incomplete = Boolean(stillPlaceholderName || !hasAgeOrDob || !hasKnownGender || !hasPhone);
    if (!updates.registration_incomplete && !('missing_fields_note' in updates)) {
      updates.missing_fields_note = null;
    }
  }

  const setClause = Object.keys(updates)
    .map((key, index) => `${key} = $${index + 2}`)
    .join(', ');

  const values = [id, ...Object.values(updates)];

  const result = await pool.query(
    `UPDATE patients SET ${setClause}, updated_at = CURRENT_TIMESTAMP WHERE id = $1 RETURNING *`,
    values
  );

  const updatedRow = result.rows[0];
  const oldValues = {};
  const newValues = {};
  for (const field of Object.keys(updates)) {
    if (String(previousRow[field] ?? '') !== String(updatedRow[field] ?? '')) {
      oldValues[field] = previousRow[field] ?? null;
      newValues[field] = updatedRow[field] ?? null;
    }
  }

  await writeAuditLog({
    req,
    res,
    action: 'PATIENT_UPDATED',
    entityType: 'patient',
    entityId: updatedRow.id,
    oldValues,
    newValues
  });

  sendSuccess(res, sanitizePatientRowForRole(updatedRow, req.user?.role), 'Patient updated successfully');
});

const getPatientHistory = handleAsync(async (req, res) => {
  const { id } = req.params;

  const patientResult = await pool.query(
    'SELECT * FROM patients WHERE id = $1',
    [id]
  );

  if (patientResult.rows.length === 0) {
    return sendError(res, 'Patient not found', 404);
  }

  if (req.user?.role === 'patient' && patientResult.rows[0].user_id !== req.user.id) {
    return sendError(res, 'Access denied: you can only view your own medical history', 403);
  }

  const diagnoses = await pool.query(
    'SELECT * FROM diagnoses WHERE patient_id = $1 ORDER BY diagnosis_date DESC',
    [id]
  );

  const prescriptions = await pool.query(
    'SELECT * FROM prescriptions WHERE patient_id = $1 ORDER BY prescribed_date DESC',
    [id]
  );

  const labTests = await pool.query(
    'SELECT * FROM lab_tests WHERE patient_id = $1 ORDER BY requested_date DESC',
    [id]
  );

  const admissions = await pool.query(
    'SELECT * FROM admissions WHERE patient_id = $1 ORDER BY admission_date DESC',
    [id]
  );

  sendSuccess(res, {
    patient: patientResult.rows[0],
    diagnoses: diagnoses.rows,
    prescriptions: prescriptions.rows,
    labTests: labTests.rows,
    admissions: admissions.rows
  });
});

const deletePatient = handleAsync(async (req, res) => {
  const { id } = req.params;

  if (req.user?.role !== 'super_admin') {
    return sendError(res, 'Access denied. Only Super Admin may permanently delete patient records.', 403);
  }

  // Check if patient has any clinical encounters, prescriptions, lab tests, or invoices
  const linkCheck = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM patient_encounters WHERE patient_id = $1) AS encounter_count,
       (SELECT COUNT(*) FROM prescriptions WHERE patient_id = $1) AS prescription_count,
       (SELECT COUNT(*) FROM lab_tests WHERE patient_id = $1) AS lab_count,
       (SELECT COUNT(*) FROM invoices WHERE patient_id = $1) AS invoice_count`,
    [id]
  );

  const row = linkCheck.rows[0];
  const totalLinked = parseInt(row.encounter_count || 0) +
    parseInt(row.prescription_count || 0) +
    parseInt(row.lab_count || 0) +
    parseInt(row.invoice_count || 0);

  if (totalLinked > 0) {
    return sendError(
      res,
      `Cannot delete patient record: patient has linked clinical encounters (${row.encounter_count}), prescriptions (${row.prescription_count}), lab tests (${row.lab_count}), or billing records (${row.invoice_count}). Medical and financial records must be preserved.`,
      400
    );
  }

  const result = await pool.query(
    'DELETE FROM patients WHERE id = $1 RETURNING *',
    [id]
  );

  if (result.rows.length === 0) {
    return sendError(res, 'Patient not found', 404);
  }

  const deletedRow = result.rows[0];
  await writeAuditLog({
    req,
    res,
    action: 'PATIENT_DELETED',
    entityType: 'patient',
    entityId: deletedRow.id,
    oldValues: {
      first_name: deletedRow.first_name,
      last_name: deletedRow.last_name,
      phone: deletedRow.phone
    }
  });

  sendSuccess(res, null, 'Patient deleted successfully');
});

const lookupPatientByIdentifier = handleAsync(async (req, res) => {
  const { identifier } = req.body;
  if (!identifier || typeof identifier !== 'string') {
    return sendError(res, 'identifier string is required', 400);
  }

  const raw = identifier.trim();

  // Try extracting numeric ID if formatted as PAT-000123 or #123
  let numericId = null;
  const patMatch = raw.match(/^(?:PAT-?|#)?(\d+)$/i);
  if (patMatch) {
    numericId = parseInt(patMatch[1], 10);
  }

  // Check 1: By barcode log or temporary emergency MRN (e.g. UNIDENTIFIED-001 or TEMP-...)
  let patientId = null;
  let linkedFromTempMrn = null;
  const barcodeRes = await pool.query(
    'SELECT patient_id FROM patient_wristband_logs WHERE wristband_barcode = $1 LIMIT 1',
    [raw]
  );
  if (barcodeRes.rows.length > 0) {
    patientId = barcodeRes.rows[0].patient_id;
  } else if (/^(?:UNIDENTIFIED|TEMP)-/i.test(raw)) {
    const tempRes = await pool.query(
      'SELECT id, status, linked_patient_id, temporary_mrn FROM patients WHERE temporary_mrn ILIKE $1 LIMIT 1',
      [raw]
    );
    if (tempRes.rows.length > 0) {
      const matched = tempRes.rows[0];
      if (matched.status === 'merged' && matched.linked_patient_id) {
        patientId = matched.linked_patient_id;
        linkedFromTempMrn = matched.temporary_mrn;
      } else {
        patientId = matched.id;
      }
    }
  } else if (numericId) {
    patientId = numericId;
  }

  let patient = null;
  if (patientId) {
    const pRes = await pool.query('SELECT * FROM patients WHERE id = $1', [patientId]);
    if (pRes.rows.length > 0) {
      patient = pRes.rows[0];
      if (patient.status === 'merged' && patient.linked_patient_id) {
        linkedFromTempMrn = patient.temporary_mrn || linkedFromTempMrn;
        const permRes = await pool.query('SELECT * FROM patients WHERE id = $1', [patient.linked_patient_id]);
        if (permRes.rows.length > 0) {
          patient = permRes.rows[0];
        }
      }
    }
  }

  // If still not found, search by phone, email, or insurance
  if (!patient) {
    const searchRes = await pool.query(
      `SELECT * FROM patients 
       WHERE phone = $1 OR email = $1 
       LIMIT 1`,
      [raw]
    );
    if (searchRes.rows.length > 0) {
      patient = searchRes.rows[0];
    }
  }

  if (!patient) {
    return sendError(res, `No patient record found for identifier "${raw}"`, 404);
  }

  // Fetch active / recent encounters
  let activeEncounters = [];
  try {
    const encRes = await pool.query(
      `SELECT pe.*, d.name AS department_name
       FROM patient_encounters pe
       LEFT JOIN departments d ON d.id = pe.department_id
       WHERE pe.patient_id = $1
       ORDER BY pe.started_at DESC LIMIT 3`,
      [patient.id]
    );
    activeEncounters = encRes.rows;
  } catch (e) {
    // Encounters optional if table empty
  }

  // Fetch verified allergies
  let allergies = [];
  try {
    const allergyRes = await pool.query(
      `SELECT * FROM patient_allergies WHERE patient_id = $1`,
      [patient.id]
    );
    allergies = allergyRes.rows;
  } catch (e) {
    // Optional
  }

  // Log / Update wristband verification audit
  const effectiveBarcode = raw.startsWith('PAT-') ? raw : `PAT-${String(patient.id).padStart(4, '0')}`;
  try {
    await pool.query(
      `UPDATE patient_wristband_logs
       SET verified_count = verified_count + 1,
           last_verified_at = NOW(),
           last_verified_by = $1
       WHERE patient_id = $2`,
      [req.user?.id || null, patient.id]
    );
  } catch (e) {
    // Non-fatal
  }

  sendSuccess(res, {
    patient: {
      ...patient,
      mrn: `PAT-${String(patient.id).padStart(4, '0')}`
    },
    activeEncounters,
    allergies,
    scannedAt: new Date().toISOString(),
    scannedBy: req.user ? { id: req.user.id, email: req.user.email, role: req.user.role } : null
  });
});

const withPatientQrTransaction = async (req, patientId, regenerate = false) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const qr = await patientQrService.ensurePatientQrIdentity(client, {
      patientId,
      actorUserId: req.user.id,
      req,
      regenerate
    });
    if (!qr) {
      await client.query('ROLLBACK');
      return null;
    }
    await client.query('COMMIT');
    return qr;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
};

const getPatientQr = handleAsync(async (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isSafeInteger(patientId) || patientId < 1) {
    return sendError(res, 'Invalid patient ID', 400);
  }
  const qr = await withPatientQrTransaction(req, patientId);
  if (!qr) return sendError(res, 'Patient not found', 404);
  sendSuccess(res, qr, 'Patient QR identity ready');
});

const regeneratePatientQr = handleAsync(async (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isSafeInteger(patientId) || patientId < 1) {
    return sendError(res, 'Invalid patient ID', 400);
  }
  const qr = await withPatientQrTransaction(req, patientId, true);
  if (!qr) return sendError(res, 'Patient not found', 404);
  sendSuccess(res, qr, 'Patient QR identity regenerated');
});

const scanPatientQr = handleAsync(async (req, res) => {
  const { qrContent, department, device_id } = req.body;
  if (typeof qrContent !== 'string' || qrContent.length > 128) {
    return sendError(res, 'A valid patient QR code is required', 400);
  }

  const raw = qrContent.trim();
  const tokenMatch = raw.match(/^(?:AKEH:PATIENT:(?:v1:)?)?([A-Za-z0-9_-]{43,64})$/);
  const mrnMatch = raw.match(/^\*?(?:PAT-|TEMP-)?0*(\d+)\*?$/i);

  if (!tokenMatch && !mrnMatch) {
    await patientQrService.logQrAction(pool, {
      actorUserId: req.user.id,
      action: 'scan_rejected',
      outcome: 'rejected',
      rejectionReason: 'Invalid patient QR code',
      req
    });
    return sendError(res, 'Invalid patient QR code', 400);
  }

  const client = await pool.connect();
  let row;
  try {
    await client.query('BEGIN');
    if (tokenMatch) {
      const token = tokenMatch[1];
      const tokenHash = patientQrService.hashToken(token);
      const identityResult = await client.query(
        `SELECT i.id AS identity_id, i.status, i.is_active, i.expires_at, i.revocation_reason, i.revoked_at,
                p.id, p.first_name, p.last_name,
                p.date_of_birth, p.gender, p.blood_type, p.allergies, p.phone,
                p.is_unidentified, p.temporary_mrn, p.profile_photo_updated_at,
                (i.is_active = true) AS is_active_check,
                (i.expires_at > CURRENT_TIMESTAMP) AS not_expired_check
         FROM patient_qr_identities i
         JOIN patients p ON p.id = i.patient_id
         WHERE (i.token_hash = $1 OR i.token = $2)
         LIMIT 1
         FOR SHARE OF i`,
        [tokenHash, token]
      );
      if (!identityResult.rows.length) {
        await patientQrService.logQrAction(client, {
          actorUserId: req.user.id,
          action: 'scan_rejected',
          outcome: 'rejected',
          rejectionReason: 'Patient QR code is invalid, expired, or revoked',
          department,
          deviceId: device_id,
          req
        });
        await client.query('COMMIT');
        return sendError(res, 'Patient QR code is invalid, expired, or revoked', 404);
      }
      row = identityResult.rows[0];
    } else {
      const patientId = parseInt(mrnMatch[1], 10);
      const patientResult = await client.query(
        `SELECT p.id, p.first_name, p.last_name,
                p.date_of_birth, p.gender, p.blood_type, p.allergies, p.phone,
                p.is_unidentified, p.temporary_mrn, p.profile_photo_updated_at
         FROM patients p
         WHERE p.id = $1
         LIMIT 1`,
        [patientId]
      );
      if (!patientResult.rows.length) {
        await patientQrService.logQrAction(client, {
          actorUserId: req.user.id,
          action: 'scan_rejected',
          outcome: 'rejected',
          rejectionReason: 'Patient record not found for scanned identifier',
          department,
          deviceId: device_id,
          req
        });
        await client.query('COMMIT');
        return sendError(res, 'Patient record not found for scanned identifier', 404);
      }
      const p = patientResult.rows[0];
      const identRes = await client.query(
        `SELECT id, status FROM patient_qr_identities WHERE patient_id = $1 AND is_active = true LIMIT 1`,
        [p.id]
      );
      row = { ...p, identity_id: identRes.rows[0]?.id || null, status: identRes.rows[0]?.status || 'active' };
    }

    const patientId = row.id || row.patient_id;

    const isExpired = row.status === 'expired' || (row.expires_at && new Date(row.expires_at) < new Date());
    if (isExpired) {
      await patientQrService.logQrAction(client, {
        patientId,
        identityId: row.identity_id,
        actorUserId: req.user.id,
        action: 'scan_rejected',
        outcome: 'rejected',
        rejectionReason: 'Token expired',
        department,
        deviceId: device_id,
        req
      });
      await client.query('COMMIT');
      return sendError(res, 'Patient QR code has expired', 410);
    }

    if (row.status === 'revoked' || row.status === 'replaced' || row.is_active === false) {
      await patientQrService.logQrAction(client, {
        patientId,
        identityId: row.identity_id,
        actorUserId: req.user.id,
        action: 'scan_rejected',
        outcome: 'rejected',
        rejectionReason: `Attempted scan of ${row.status || 'inactive'} QR token`,
        department,
        deviceId: device_id,
        req
      });
      await client.query('COMMIT');
      return sendError(res, `Patient QR code has been revoked. Reason: ${row.revocation_reason || 'Replaced or deactivated'}`, 404);
    }

    await patientQrService.logQrAction(client, {
      patientId: row.id,
      identityId: row.identity_id,
      actorUserId: req.user.id,
      action: 'scan_succeeded',
      outcome: 'success',
      department: department || (req.user?.role ? req.user.role.toUpperCase() : 'GENERAL'),
      deviceId: device_id || 'DEFAULT',
      req
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  const clinicalRoles = ['doctor', 'nurse', 'admin', 'super_admin'];
  const receptionistRoles = ['receptionist', 'hospital_manager'];
  const pharmacyRoles = ['pharmacist'];
  const labRoles = ['lab_technician'];

  const effectiveId = row.id || row.patient_id;
  const effectiveMrn = row.is_unidentified && row.temporary_mrn
    ? row.temporary_mrn
    : patientQrService.formatMrn(effectiveId);

  const patient = {
    id: effectiveId,
    mrn: effectiveMrn,
    first_name: row.first_name,
    last_name: row.last_name
  };

  if (clinicalRoles.includes(req.user.role)) {
    patient.gender = row.gender;
    patient.date_of_birth = row.date_of_birth;
    patient.blood_type = row.blood_type;
    patient.allergies = row.allergies;
    patient.phone = row.phone;
    patient.patient_photo_user_id = row.user_id || effectiveId;
  } else if (receptionistRoles.includes(req.user.role)) {
    patient.gender = row.gender;
    patient.date_of_birth = row.date_of_birth;
    patient.phone = row.phone;
  } else if (pharmacyRoles.includes(req.user.role)) {
    patient.allergies = row.allergies;
    patient.date_of_birth = row.date_of_birth;
  } else if (labRoles.includes(req.user.role)) {
    patient.gender = row.gender;
    patient.date_of_birth = row.date_of_birth;
  }

  sendSuccess(res, {
    patient,
    identity_status: 'active',
    verified_at: new Date().toISOString()
  }, 'Patient QR verified successfully');
});

const confirmPatientIdentity = handleAsync(async (req, res) => {
  const {
    patient_id,
    encounter_id,
    department,
    verification_method,
    identifiers_confirmed,
    status,
    notes
  } = req.body;

  const patientId = Number(patient_id);
  if (!Number.isSafeInteger(patientId) || patientId < 1) {
    return sendError(res, 'Valid patient ID is required', 400);
  }

  const verification = await patientQrService.recordTwoIdentifierVerification(pool, {
    patientId,
    encounterId: encounter_id ? Number(encounter_id) : null,
    actorUserId: req.user.id,
    department: department || req.user.role,
    verificationMethod: verification_method || 'two_identifier_verbal',
    identifiersConfirmed: Array.isArray(identifiers_confirmed) ? identifiers_confirmed : ['full_name', 'dob'],
    status: status || 'confirmed',
    notes: notes || null
  });

  sendSuccess(res, { verification }, 'Patient identity verification recorded');
});

const reportIdentityMismatch = handleAsync(async (req, res) => {
  const { scanned_patient_id, department, mismatch_details } = req.body;
  if (!scanned_patient_id || !mismatch_details) {
    return sendError(res, 'Scanned patient ID and mismatch details are required', 400);
  }

  const report = await patientQrService.reportIdentityMismatch(pool, {
    scannedPatientId: Number(scanned_patient_id),
    actorUserId: req.user.id,
    department: department || req.user.role,
    mismatchDetails: String(mismatch_details).trim(),
    req
  });

  sendSuccess(res, { report }, 'Patient identity mismatch alert filed and escalated');
});

const revokePatientQr = handleAsync(async (req, res) => {
  const patientId = Number(req.params.id);
  const { reason, identity_id } = req.body;
  if (!Number.isSafeInteger(patientId) || patientId < 1) {
    return sendError(res, 'Invalid patient ID', 400);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const revoked = await patientQrService.revokePatientQrIdentity(client, {
      patientId,
      identityId: identity_id ? Number(identity_id) : null,
      actorUserId: req.user.id,
      reason: reason || 'Revoked by authorized hospital staff',
      req
    });
    if (!revoked) {
      await client.query('ROLLBACK');
      return sendError(res, 'No active QR identity found for this patient', 404);
    }
    await client.query('COMMIT');
    sendSuccess(res, { revoked }, 'Patient QR identity successfully revoked');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

const replacePatientQr = handleAsync(async (req, res) => {
  const patientId = Number(req.params.id);
  const { reason, printer_id } = req.body;
  if (!Number.isSafeInteger(patientId) || patientId < 1) {
    return sendError(res, 'Invalid patient ID', 400);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const replacement = await patientQrService.replacePatientQrIdentity(client, {
      patientId,
      actorUserId: req.user.id,
      reason: reason || 'Damaged or lost wristband replacement',
      printerId: printer_id || 'THERMAL-MAIN-DESK',
      req
    });
    await client.query('COMMIT');
    sendSuccess(res, replacement, 'Replacement wristband issued and old identity revoked');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

const getPatientQrHistory = handleAsync(async (req, res) => {
  const patientId = Number(req.params.id);
  if (!Number.isSafeInteger(patientId) || patientId < 1) {
    return sendError(res, 'Invalid patient ID', 400);
  }

  const history = await patientQrService.getPatientQrHistory(pool, patientId);
  sendSuccess(res, history, 'Patient QR history retrieved');
});

const getQrAuditStats = handleAsync(async (req, res) => {
  const { startDate, endDate, department } = req.query;
  const stats = await patientQrService.getQrAuditStats(pool, { startDate, endDate, department });
  sendSuccess(res, stats, 'QR audit statistics retrieved');
});

const getQrAuditEvents = handleAsync(async (req, res) => {
  const { startDate, endDate, department, action, limit, offset } = req.query;
  const eventsData = await patientQrService.getQrAuditEvents(pool, {
    startDate,
    endDate,
    department,
    action,
    limit: limit ? parseInt(limit, 10) : 25,
    offset: offset ? parseInt(offset, 10) : 0
  });
  sendSuccess(res, eventsData, 'QR audit event logs retrieved');
});

const registerEmergencyUnidentified = handleAsync(async (req, res) => {
  const { estimated_age, gender, condition_description, department_id } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await patientQrService.registerEmergencyUnidentifiedPatient(client, {
      actorUserId: req.user.id,
      departmentId: department_id ? Number(department_id) : 1,
      estimatedAge: estimated_age || null,
      gender: gender || 'unknown',
      conditionDescription: condition_description || 'Emergency Trauma Unidentified Arrival',
      req
    });
    await client.query('COMMIT');
    await writeAuditLog({
      req,
      res,
      action: 'PATIENT_REGISTERED',
      entityType: 'patient',
      entityId: result?.patient?.id || null,
      newValues: {
        intake_pathway: 'emergency_unidentified',
        estimated_age: estimated_age || null,
        gender: gender || 'unknown',
        department_id: department_id ? Number(department_id) : 1
      }
    });
    sendSuccess(res, result, 'Emergency unidentified patient registered and wristband issued', 201);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

const recordWristbandPrinted = handleAsync(async (req, res) => {
  const patientId = parseInt(req.params.id, 10);
  const { encounter_id, barcode, printer_id, print_reason, print_type, replacement_reason } = req.body;

  const effectiveBarcode = barcode || `PAT-${String(patientId).padStart(4, '0')}`;

  const logRes = await pool.query(
    `INSERT INTO patient_wristband_logs (
      patient_id, encounter_id, wristband_barcode, printed_by, printer_id,
      print_reason, print_type, replacement_reason, printed_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
    RETURNING *`,
    [
      patientId,
      encounter_id || null,
      effectiveBarcode,
      req.user?.id || null,
      printer_id || 'THERMAL-DEFAULT',
      print_reason || 'initial',
      print_type || 'initial',
      replacement_reason || null
    ]
  );

  sendSuccess(res, {
    message: 'Wristband print event recorded',
    log: logRes.rows[0]
  });
});

const emergencyRegisterPatient = handleAsync(async (req, res) => {
  const data = toSnakeCase(req.body || {});
  const mode = String(data.mode || (data.existing_patient_id ? 'existing' : 'identified')).toLowerCase().trim();
  const existingPatientId = data.existing_patient_id ? parseInt(data.existing_patient_id, 10) : null;
  const parsedEstimatedAge =
    data.estimated_age !== undefined && data.estimated_age !== null && String(data.estimated_age).trim() !== ''
      ? Math.max(0, Math.min(130, parseInt(data.estimated_age, 10)))
      : null;
  const effectiveDob = data.date_of_birth && !isNaN(Date.parse(data.date_of_birth)) ? data.date_of_birth : null;
  const effectiveGender = data.gender && ['male', 'female', 'other', 'unknown'].includes(String(data.gender).toLowerCase())
    ? String(data.gender).toLowerCase()
    : 'unknown';
  const chiefComplaint = String(data.chief_complaint || data.condition_description || '').trim();
  const arrivalMethod = data.arrival_method ? String(data.arrival_method).trim().slice(0, 50) : null;
  const arrivalNotes = data.arrival_notes ? String(data.arrival_notes).trim().slice(0, 1000) : null;
  const allowDup = data.allow_duplicate === true || data.allow_duplicate === 'true';

  if (mode === 'existing' && (!Number.isSafeInteger(existingPatientId) || existingPatientId < 1)) {
    return sendError(res, 'Valid existing_patient_id is required for existing emergency check-in', 400);
  }

  if (mode === 'identified') {
    const hasAnyField = Boolean(
      (data.first_name && String(data.first_name).trim()) ||
      (data.last_name && String(data.last_name).trim()) ||
      (data.phone && String(data.phone).trim()) ||
      chiefComplaint ||
      parsedEstimatedAge !== null ||
      effectiveDob
    );
    if (!hasAnyField) {
      return sendError(res, 'Provide at least one detail (name, phone, approximate age/DOB, or chief complaint) or use Unidentified mode', 400);
    }
  }

  const idempotencyKey = req.get('X-Idempotency-Key') || data.idempotency_key || null;
  const idem = claimIdempotencyKey('emergency_reg', req.user?.id, idempotencyKey);
  if (idem.conflict) {
    if (idem.reason === 'in_progress') {
      return res.status(409).json({
        success: false,
        code: 'SUBMISSION_IN_PROGRESS',
        message: 'Emergency intake is already being processed.'
      });
    }
    return res.status(200).json({
      success: true,
      message: 'Emergency registration already completed.',
      data: idem.data || {}
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    let patientRow = null;
    let encounter = null;
    let invoice = null;
    let qrIdentity = null;
    let existingActiveEncounter = false;
    let alertRecord = null;
    let tempId = null;

    if (mode === 'existing' && existingPatientId) {
      const pRes = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [existingPatientId]);
      if (!pRes.rows.length) {
        await client.query('ROLLBACK');
        releaseIdempotencyKey(idem.compositeKey);
        return sendError(res, 'Existing patient record not found', 404);
      }
      patientRow = pRes.rows[0];
      if (patientRow.status === 'merged' && patientRow.linked_patient_id) {
        const permRes = await client.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [patientRow.linked_patient_id]);
        if (permRes.rows.length) {
          patientRow = permRes.rows[0];
        }
      }

      const activeEncRes = await client.query(
        `SELECT * FROM patient_encounters
         WHERE patient_id = $1
           AND UPPER(COALESCE(status, '')) NOT IN ('COMPLETED', 'DISCHARGED', 'CANCELLED', 'PAID', 'NO_SHOW', 'REFERRED')
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [patientRow.id]
      );

      if (activeEncRes.rows.length) {
        encounter = activeEncRes.rows[0];
        existingActiveEncounter = true;
        const curStatus = String(encounter.status || '').toUpperCase();
        const nextStatus = curStatus === 'REGISTERED' ? 'waiting_for_triage' : encounter.status;
        const updEnc = await client.query(
          `UPDATE patient_encounters
           SET encounter_type = 'emergency',
               intake_pathway = 'emergency',
               billing_status = COALESCE(NULLIF(billing_status, 'pending'), 'deferred'),
               status = $2,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1 RETURNING *`,
          [encounter.id, nextStatus]
        );
        encounter = updEnc.rows[0];

        if (curStatus === 'REGISTERED') {
          await client.query(
            `INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
             VALUES ('encounter', $1, $2, 'waiting_for_triage', $3, 'Upgraded to immediate Emergency Triage queue')`,
            [encounter.id, encounter.status, req.user.id]
          );
        }
      }
    } else {
      const formattedFirstName = mode === 'unidentified'
        ? 'Unidentified'
        : (data.first_name && String(data.first_name).trim() ? capitalizePersonName(data.first_name) : 'Emergency');

      if (mode === 'unidentified') {
        tempId = await patientQrService.generateNextUnidentifiedId(client);
      }

      const formattedLastName = mode === 'unidentified'
        ? tempId
        : (data.last_name && String(data.last_name).trim()
            ? capitalizePersonName(data.last_name)
            : (data.phone ? 'Patient' : 'Walk-In'));

      if (mode === 'identified' && !allowDup) {
        const dupCandidates = await findDuplicatePatients(client, {
          phone: data.phone,
          first_name: data.first_name ? formattedFirstName : null,
          last_name: data.last_name ? formattedLastName : null,
          date_of_birth: effectiveDob
        });
        if (dupCandidates.length > 0) {
          await client.query('ROLLBACK');
          releaseIdempotencyKey(idem.compositeKey);
          const top = dupCandidates[0];
          return res.status(409).json({
            success: false,
            code: 'DUPLICATE_PATIENT',
            message: `Existing patient matched: ${top.first_name} ${top.last_name} (${top.mrn}). Use this existing patient for faster emergency check-in, or confirm creating a separate record.`,
            data: { duplicates: dupCandidates }
          });
        }
      }

      const randomSuffix = Math.random().toString(36).substring(2, 7);
      const effectiveEmail = `emg.${Date.now().toString(36)}.${randomSuffix}@hospital.local`;
      const hashedPassword = await bcrypt.hash(Math.random().toString(36).slice(-10) + 'A1!', 10);
      const userResult = await client.query(
        'INSERT INTO users (email, password_hash, role) VALUES ($1, $2, $3) RETURNING id',
        [effectiveEmail, hashedPassword, 'patient']
      );
      const userId = userResult.rows[0].id;

      const missingNotes = [];
      if (mode === 'unidentified') missingNotes.push('Identity unknown');
      if (!data.first_name && mode !== 'unidentified') missingNotes.push('First name');
      if (!data.last_name && mode !== 'unidentified') missingNotes.push('Last name');
      if (!effectiveDob && parsedEstimatedAge === null) missingNotes.push('DOB/Age');
      if (effectiveGender === 'unknown') missingNotes.push('Sex');
      if (!data.phone) missingNotes.push('Contact phone');
      missingNotes.push('Full demographics/address & deferred fee');

      const insPat = await client.query(
        `INSERT INTO patients (
          user_id, first_name, last_name, date_of_birth, estimated_age, gender,
          phone, email, blood_type, allergies, emergency_contact_name, emergency_contact_phone,
          is_unidentified, temporary_mrn, registration_incomplete, missing_fields_note
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, true, $15)
        RETURNING *`,
        [
          userId,
          formattedFirstName,
          formattedLastName,
          effectiveDob,
          Number.isFinite(parsedEstimatedAge) ? parsedEstimatedAge : null,
          effectiveGender,
          data.phone ? String(data.phone).trim() : null,
          effectiveEmail,
          data.blood_type || null,
          data.allergies || (mode === 'unidentified' ? 'Unknown (Emergency Trauma)' : null),
          data.emergency_contact_name || null,
          data.emergency_contact_phone || null,
          mode === 'unidentified',
          tempId,
          missingNotes.join(', ')
        ]
      );
      patientRow = insPat.rows[0];
    }

    qrIdentity = await patientQrService.ensurePatientQrIdentity(client, {
      patientId: patientRow.id,
      actorUserId: req.user.id,
      req
    });

    if (!encounter) {
      const encRes = await client.query(
        `INSERT INTO patient_encounters (patient_id, encounter_type, status, created_by, intake_pathway, billing_status, arrival_method, arrival_notes)
         VALUES ($1, 'emergency', 'waiting_for_triage', $2, 'emergency', 'deferred', $3, $4)
         RETURNING *`,
        [patientRow.id, req.user.id, arrivalMethod, arrivalNotes]
      );
      encounter = encRes.rows[0];
      const encNumber = `ENC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(encounter.id).padStart(4, '0')}`;
      await client.query(`UPDATE patient_encounters SET encounter_number = $1 WHERE id = $2`, [encNumber, encounter.id]);
      encounter.encounter_number = encNumber;

      await client.query(
        `INSERT INTO workflow_status_history (entity_type, entity_id, from_status, to_status, changed_by, notes)
         VALUES ('encounter', $1, NULL, 'waiting_for_triage', $2, $3)`,
        [
          encounter.id,
          req.user.id,
          mode === 'unidentified'
            ? `Unidentified emergency arrival (${tempId}) routed immediately to emergency triage (billing deferred)`
            : `Fast emergency intake routed immediately to emergency triage (billing deferred)`
        ]
      );

      // Defer 50 ETB registration card fee cleanly without blocking triage
      try {
        const invRes = await client.query(
          `INSERT INTO invoices (patient_id, encounter_id, subtotal, tax, discount, total_amount, status, notes, intake_pathway)
           VALUES ($1, $2, 50.00, 0.00, 0.00, 50.00, 'deferred', $3, 'emergency')
           RETURNING *`,
          [
            patientRow.id,
            encounter.id,
            mode === 'unidentified'
              ? `Emergency Unidentified (${tempId}) - Card Fee Deferred until Clinical Stabilization`
              : 'Emergency Fast-Track Intake - Card Fee Deferred until Clinical Stabilization'
          ]
        );
        invoice = invRes.rows[0];
        if (invoice) {
          await client.query(
            `INSERT INTO invoice_items (invoice_id, patient_id, description, quantity, unit_price, source_type, source_id)
             VALUES ($1, $2, 'Patient Registration Fee (Deferred)', 1, 50.00, 'other', $3)`,
            [invoice.id, patientRow.id, invoice.id]
          );
        }
      } catch (invErr) {
        console.warn('Deferred emergency invoice warning:', invErr.message);
      }
    }

    // Create/ensure active emergency alert
    try {
      const existingAlert = await client.query(
        `SELECT * FROM emergency_alerts WHERE encounter_id = $1 AND status != 'resolved' LIMIT 1`,
        [encounter.id]
      );
      if (existingAlert.rows.length) {
        alertRecord = existingAlert.rows[0];
      } else {
        const displayId = tempId || patientQrService.formatMrn(patientRow.id);
        const alertReason = chiefComplaint || `Emergency walk-in arrival (${displayId}) — immediate triage required`;
        const alertIns = await client.query(
          `INSERT INTO emergency_alerts (encounter_id, patient_id, department_id, priority, reason, status, created_by)
           VALUES ($1, $2, $3, 'emergency', $4, 'active', $5) RETURNING *`,
          [encounter.id, patientRow.id, data.department_id ? parseInt(data.department_id, 10) : null, alertReason, req.user.id]
        );
        alertRecord = alertIns.rows[0];
      }
    } catch (alErr) {
      console.warn('Emergency alert creation skipped:', alErr.message);
    }

    // Create or update preliminary triage entry with emergency priority & chief complaint when provided so queue renders priority #1
    if (chiefComplaint) {
      try {
        const existingTri = await client.query('SELECT id FROM triage_assessments WHERE encounter_id = $1 LIMIT 1', [encounter.id]);
        if (!existingTri.rows.length) {
          await client.query(
            `INSERT INTO triage_assessments (encounter_id, patient_id, chief_complaint, preliminary_observations, priority, assessed_by)
             VALUES ($1, $2, $3, $4, 'emergency', $5)`,
            [
              encounter.id,
              patientRow.id,
              chiefComplaint,
              mode === 'unidentified' ? `Temporary ID: ${tempId}` : 'Emergency Reception Fast-Track Arrival',
              req.user.id
            ]
          );
        }
      } catch (triErr) {
        console.warn('Emergency triage stub creation skipped:', triErr.message);
      }
    }

    await client.query('COMMIT');

    const resolvedMrn = patientRow.temporary_mrn || patientQrService.formatMrn(patientRow.id);
    const enrichedPatient = { ...patientRow, mrn: resolvedMrn };
    const responsePayload = {
      mode,
      tempMrn: patientRow.temporary_mrn || null,
      temporary_id: patientRow.temporary_mrn || null,
      existingActiveEncounter,
      patient: enrichedPatient,
      encounter,
      invoice,
      alert: alertRecord,
      qr: qrIdentity
    };

    completeIdempotencyKey(idem.compositeKey, responsePayload);

    await writeAuditLog({
      req,
      res,
      action: mode === 'unidentified' ? 'EMERGENCY_UNIDENTIFIED_REGISTERED' : mode === 'existing' ? 'EMERGENCY_EXISTING_CHECKIN' : 'EMERGENCY_IDENTIFIED_REGISTERED',
      entityType: 'patient',
      entityId: patientRow.id,
      newValues: {
        mode,
        mrn: resolvedMrn,
        temporary_mrn: patientRow.temporary_mrn || null,
        encounter_id: encounter.id,
        encounter_number: encounter.encounter_number,
        billing_status: 'deferred',
        registration_incomplete: Boolean(patientRow.registration_incomplete)
      }
    });

    if (alertRecord) {
      try {
        socketService.broadcast('emergency:alert', {
          type: 'emergency_alert',
          alert: {
            ...alertRecord,
            encounter_number: encounter.encounter_number,
            first_name: patientRow.first_name,
            last_name: patientRow.last_name,
            gender: patientRow.gender,
            phone: patientRow.phone
          },
          timestamp: new Date().toISOString()
        });
      } catch (_) {}
    }

    notifyRoles({
      roles: ['nurse', 'doctor', 'hospital_manager'],
      patientId: patientRow.id,
      type: 'alert',
      title: mode === 'unidentified' ? `Emergency Arrival: ${tempId}` : 'Emergency Patient Sent to Triage',
      message: `${patientRow.first_name} ${patientRow.last_name} (${resolvedMrn}) — ${encounter.encounter_number} is in Emergency Triage (${chiefComplaint || 'Immediate assessment needed'}; fees deferred).`,
      metadata: {
        encounter_id: encounter.id,
        encounter_number: encounter.encounter_number,
        priority: 'emergency',
        temporary_mrn: patientRow.temporary_mrn || null,
        stage: 'triage'
      },
      excludeUserId: req.user.id
    }).catch(() => {});

    sendSuccess(res, responsePayload, 'Emergency patient routed to Emergency Triage immediately', mode === 'existing' ? 200 : 201);
  } catch (err) {
    await client.query('ROLLBACK');
    releaseIdempotencyKey(idem.compositeKey);
    throw err;
  } finally {
    client.release();
  }
});

const getIncompleteEmergencyPatients = handleAsync(async (req, res) => {
  const result = await pool.query(`
    SELECT
      p.*,
      COALESCE(p.temporary_mrn, CONCAT('PAT-', LPAD(p.id::text, 4, '0'))) AS mrn,
      CONCAT('PAT-', LPAD(p.id::text, 4, '0')) AS permanent_mrn,
      latest_enc.id AS latest_encounter_id,
      latest_enc.encounter_number AS latest_encounter_number,
      latest_enc.status AS latest_encounter_status,
      latest_enc.encounter_type AS latest_encounter_type,
      latest_enc.created_at AS latest_encounter_at,
      inv.id AS deferred_invoice_id,
      inv.total_amount AS deferred_amount,
      inv.status AS deferred_invoice_status
    FROM patients p
    LEFT JOIN LATERAL (
      SELECT id, encounter_number, status, encounter_type, created_at
      FROM patient_encounters pe
      WHERE pe.patient_id = p.id
      ORDER BY pe.created_at DESC
      LIMIT 1
    ) latest_enc ON true
    LEFT JOIN LATERAL (
      SELECT id, total_amount, status
      FROM invoices i
      WHERE i.patient_id = p.id AND i.status = 'deferred'
      ORDER BY i.created_at DESC
      LIMIT 1
    ) inv ON true
    WHERE COALESCE(p.status, 'active') != 'merged'
      AND (p.is_unidentified = true OR p.registration_incomplete = true OR p.temporary_mrn IS NOT NULL)
    ORDER BY p.is_unidentified DESC, p.created_at DESC
    LIMIT 100
  `);

  const rows = result.rows.map((row) => sanitizePatientRowForRole(row, req.user?.role));
  sendSuccess(res, { patients: rows, count: rows.length }, 'Incomplete emergency registrations retrieved');
});

const linkTemporaryIdentity = handleAsync(async (req, res) => {
  const tempPatientId = parseInt(req.params.id, 10);
  const data = toSnakeCase(req.body || {});
  const permanentPatientId = parseInt(data.permanent_patient_id, 10);
  const reason = String(data.reason || 'Temporary emergency record linked to verified permanent patient record').trim();
  const mergeMissingFields = data.merge_missing_fields !== false;

  if (!Number.isSafeInteger(tempPatientId) || tempPatientId < 1 || !Number.isSafeInteger(permanentPatientId) || permanentPatientId < 1) {
    return sendError(res, 'Valid temporary and permanent patient IDs are required', 400);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await patientQrService.linkTemporaryPatientToPermanent(client, {
      tempPatientId,
      permanentPatientId,
      actorUserId: req.user.id,
      reason,
      mergeMissingFields,
      req
    });
    await client.query('COMMIT');

    await writeAuditLog({
      req,
      res,
      action: 'PATIENT_IDENTITY_LINKED',
      entityType: 'patient',
      entityId: permanentPatientId,
      oldValues: {
        temp_patient_id: tempPatientId,
        temporary_mrn: result.temporaryMrn
      },
      newValues: {
        permanent_patient_id: permanentPatientId,
        permanent_mrn: result.permanentPatient.mrn,
        reason,
        transferred_records: result.transferredRecords
      }
    });

    resolvePatientSummary(permanentPatientId).then((pat) => {
      notifyRoles({
        roles: ['nurse', 'doctor', 'receptionist'],
        patientId: permanentPatientId,
        type: 'system',
        title: 'Emergency Identity Linked',
        message: `Temporary record ${result.temporaryMrn || '#' + tempPatientId} has been linked to ${pat.name} (${result.permanentPatient.mrn}). All clinical & billing records preserved.`,
        metadata: {
          temp_patient_id: tempPatientId,
          temporary_mrn: result.temporaryMrn,
          permanent_patient_id: permanentPatientId
        },
        excludeUserId: req.user.id
      }).catch(() => {});
    }).catch(() => {});

    sendSuccess(res, result, 'Temporary emergency record successfully linked to permanent patient profile');
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.statusCode) {
      return sendError(res, err.message, err.statusCode);
    }
    throw err;
  } finally {
    client.release();
  }
});

module.exports = {
  getAllPatients,
  getPatientById,
  checkDuplicatePatient,
  registerPatient,
  updatePatient,
  getPatientHistory,
  deletePatient,
  lookupPatientByIdentifier,
  recordWristbandPrinted,
  getPatientQr,
  regeneratePatientQr,
  scanPatientQr,
  confirmPatientIdentity,
  reportIdentityMismatch,
  revokePatientQr,
  replacePatientQr,
  getPatientQrHistory,
  getQrAuditStats,
  getQrAuditEvents,
  registerEmergencyUnidentified,
  emergencyRegisterPatient,
  getIncompleteEmergencyPatients,
  linkTemporaryIdentity
};
