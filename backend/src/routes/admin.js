const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const bcrypt = require('bcryptjs');
const { authenticate, authorize } = require('../middleware/auth');
const { sendSuccess, sendError, handleAsync } = require('../utils/response');
const { writeAuditLog } = require('../utils/auditLogger');
const { invalidateUserCache } = require('../services/permissionService');

// ── Shared Staff Registration & Update Validation Helpers ────────────────────
const VALID_STAFF_ROLES = [
  'super_admin', 'admin', 'receptionist', 'doctor', 'nurse',
  'lab_technician', 'radiology_technician', 'pharmacist',
  'cashier', 'hospital_manager', 'opd_coordinator'
];
const VALID_GENDERS = ['male', 'female', 'other'];
const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const NAME_REGEX = /^[\p{L}][\p{L}\s'.-]{1,59}$/u;
const LICENSE_REGEX = /^[A-Za-z0-9][A-Za-z0-9\-/]{2,39}$/;

function isValidPhone(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!/^[+\d\s().-]+$/.test(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, '');
  // Ethiopian local: 09XXXXXXXX or 07XXXXXXXX (10 digits)
  if (/^0[79]\d{8}$/.test(digits)) return true;
  // Ethiopian intl: 2519XXXXXXXX or 2517XXXXXXXX (12 digits)
  if (/^251[79]\d{8}$/.test(digits)) return true;
  // General international E.164 range (9-15 digits)
  return digits.length >= 9 && digits.length <= 15;
}

function validatePasswordStrength(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return 'Password is required.';
  }
  if (password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (password.length > 128) {
    return 'Password must not exceed 128 characters.';
  }
  if (!/[A-Z]/.test(password)) {
    return 'Password must include at least one uppercase letter.';
  }
  if (!/[a-z]/.test(password)) {
    return 'Password must include at least one lowercase letter.';
  }
  if (!/\d/.test(password)) {
    return 'Password must include at least one number.';
  }
  return null;
}

function parsePositiveIntParam(raw) {
  const str = String(raw ?? '').trim();
  if (!/^\d+$/.test(str)) return null;
  const num = parseInt(str, 10);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function sendValidationErrors(res, errors) {
  return res.status(400).json({
    success: false,
    message: errors[0]?.message || 'Validation failed',
    errors
  });
}

function validateStaffFields({
  isCreate,
  email,
  password,
  role,
  firstName,
  lastName,
  phone,
  gender,
  address,
  emergencyContact,
  departmentId,
  specialization,
  licenseNumber,
  qualification,
  experienceYears,
  consultationFee
}) {
  const errors = [];
  const push = (field, message) => errors.push({ field, message });

  if (isCreate) {
    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!cleanEmail) {
      push('email', 'Email address is required.');
    } else if (cleanEmail.length > 254 || !EMAIL_REGEX.test(cleanEmail)) {
      push('email', 'Please enter a valid email address (e.g. staff.name@hospital.et).');
    }

    const pwErr = validatePasswordStrength(password);
    if (pwErr) push('password', pwErr);

    if (!role || typeof role !== 'string' || !role.trim()) {
      push('role', 'Role is required.');
    } else if (!VALID_STAFF_ROLES.includes(role.trim())) {
      push('role', `Invalid staff role "${role}".`);
    }
  } else {
    if (role !== undefined && role !== null && role !== '') {
      if (!VALID_STAFF_ROLES.includes(String(role).trim())) {
        push('role', `Invalid staff role "${role}".`);
      }
    }
    if (password !== undefined && password !== null && String(password) !== '') {
      const pwErr = validatePasswordStrength(String(password));
      if (pwErr) push('password', pwErr);
    }
  }

  if (firstName !== undefined && firstName !== null && String(firstName).trim() !== '') {
    const fn = String(firstName).trim();
    if (!NAME_REGEX.test(fn)) {
      push('firstName', 'First name must be 2–60 letters (spaces, apostrophes, hyphens allowed).');
    }
  } else if (isCreate) {
    push('firstName', 'First name is required.');
  } else if (firstName !== undefined) {
    push('firstName', 'First name cannot be empty.');
  }

  if (lastName !== undefined && lastName !== null && String(lastName).trim() !== '') {
    const ln = String(lastName).trim();
    if (!NAME_REGEX.test(ln)) {
      push('lastName', 'Last name must be 2–60 letters (spaces, apostrophes, hyphens allowed).');
    }
  } else if (isCreate) {
    push('lastName', 'Last name is required.');
  } else if (lastName !== undefined) {
    push('lastName', 'Last name cannot be empty.');
  }

  if (phone !== undefined && phone !== null && String(phone).trim() !== '') {
    if (!isValidPhone(String(phone))) {
      push('phone', 'Enter a valid phone number (e.g. +251 91 123 4567 or 0911234567).');
    }
  }

  if (gender !== undefined && gender !== null && String(gender).trim() !== '') {
    if (!VALID_GENDERS.includes(String(gender).trim().toLowerCase())) {
      push('gender', 'Gender must be male, female, or other.');
    }
  }

  if (address !== undefined && address !== null && String(address).trim().length > 255) {
    push('address', 'Address must not exceed 255 characters.');
  }

  if (emergencyContact !== undefined && emergencyContact !== null && String(emergencyContact).trim() !== '') {
    const ec = String(emergencyContact).trim();
    if (ec.length < 3 || ec.length > 200) {
      push('emergencyContact', 'Emergency contact must be between 3 and 200 characters.');
    }
  }

  if (departmentId !== undefined && departmentId !== null && String(departmentId).trim() !== '') {
    const depId = parsePositiveIntParam(departmentId);
    if (!depId) {
      push('departmentId', 'Selected department ID is invalid.');
    }
  }

  if (licenseNumber !== undefined && licenseNumber !== null && String(licenseNumber).trim() !== '') {
    const lic = String(licenseNumber).trim();
    if (!LICENSE_REGEX.test(lic)) {
      push('licenseNumber', 'License number must be 3–40 letters, digits, hyphens, or slashes.');
    }
  }

  if (qualification !== undefined && qualification !== null && String(qualification).trim() !== '') {
    const q = String(qualification).trim();
    if (q.length < 2 || q.length > 100) {
      push('qualification', 'Qualification must be between 2 and 100 characters.');
    }
  }

  if (specialization !== undefined && specialization !== null && String(specialization).trim() !== '') {
    const s = String(specialization).trim();
    if (s.length < 2 || s.length > 100) {
      push('specialization', 'Specialization must be between 2 and 100 characters.');
    }
  }

  if (experienceYears !== undefined && experienceYears !== null && String(experienceYears).trim() !== '') {
    const expStr = String(experienceYears).trim();
    if (!/^\d+$/.test(expStr)) {
      push('experienceYears', 'Experience years must be a whole number.');
    } else {
      const exp = parseInt(expStr, 10);
      if (exp < 0 || exp > 70) {
        push('experienceYears', 'Experience years must be between 0 and 70.');
      }
    }
  }

  if (consultationFee !== undefined && consultationFee !== null && String(consultationFee).trim() !== '') {
    const fee = Number(consultationFee);
    if (!Number.isFinite(fee) || fee < 0 || fee > 100000) {
      push('consultationFee', 'Consultation fee must be a valid amount between 0 and 100,000 ETB.');
    }
  }

  return errors;
}

// ── Users ────────────────────────────────────────────────────────────────────

// GET all users (with optional role filter)
router.get('/users', authenticate, authorize('super_admin', 'admin'), handleAsync(async (req, res) => {
  const { role, search } = req.query;
  let q = `
    SELECT u.id, u.email, u.role, u.is_active, u.failed_login_attempts, u.locked_until, u.last_login, u.created_at,
      (u.profile_photo IS NOT NULL) AS has_profile_photo, u.profile_photo_updated_at,
      u.phone, u.gender, u.address, u.emergency_contact,
      COALESCE(
        u.first_name || ' ' || u.last_name,
        (SELECT d.first_name || ' ' || d.last_name FROM doctors d WHERE d.user_id = u.id LIMIT 1),
        (SELECT n.first_name || ' ' || n.last_name FROM nurses n WHERE n.user_id = u.id LIMIT 1),
        (SELECT p.first_name || ' ' || p.last_name FROM patients p WHERE p.user_id = u.id LIMIT 1),
        split_part(u.email, '@', 1)
      ) AS full_name,
      COALESCE(
        u.first_name,
        (SELECT d.first_name FROM doctors d WHERE d.user_id = u.id LIMIT 1),
        (SELECT n.first_name FROM nurses n WHERE n.user_id = u.id LIMIT 1),
        split_part(u.email, '@', 1)
      ) AS first_name,
      COALESCE(
        u.last_name,
        (SELECT d.last_name FROM doctors d WHERE d.user_id = u.id LIMIT 1),
        (SELECT n.last_name FROM nurses n WHERE n.user_id = u.id LIMIT 1),
        ''
      ) AS last_name,
      COALESCE(
        (SELECT dep.name FROM doctors d JOIN departments dep ON dep.id = d.department_id WHERE d.user_id = u.id LIMIT 1),
        (SELECT dep.name FROM nurses n JOIN departments dep ON dep.id = n.department_id WHERE n.user_id = u.id LIMIT 1),
        NULL
      ) AS department_name,
      COALESCE(
        (SELECT d.department_id FROM doctors d WHERE d.user_id = u.id LIMIT 1),
        (SELECT n.department_id FROM nurses n WHERE n.user_id = u.id LIMIT 1),
        NULL
      ) AS department_id,
      (SELECT d.specialization FROM doctors d WHERE d.user_id = u.id LIMIT 1) AS specialization,
      (SELECT d.consultation_fee FROM doctors d WHERE d.user_id = u.id LIMIT 1) AS consultation_fee,
      (SELECT d.qualification FROM doctors d WHERE d.user_id = u.id LIMIT 1) AS qualification,
      (SELECT d.experience_years FROM doctors d WHERE d.user_id = u.id LIMIT 1) AS experience_years,
      (SELECT d.license_number FROM doctors d WHERE d.user_id = u.id LIMIT 1) AS license_number,
      COALESCE(u.phone, (SELECT d.phone FROM doctors d WHERE d.user_id = u.id LIMIT 1), (SELECT n.phone FROM nurses n WHERE n.user_id = u.id LIMIT 1)) AS phone
    FROM users u WHERE 1=1
  `;
  const params = [];
  let idx = 1;
  if (role) { q += ` AND u.role = $${idx++}`; params.push(role); }
  if (search) { q += ` AND (u.email ILIKE $${idx++} OR u.role ILIKE $${idx-1} OR u.first_name ILIKE $${idx-1} OR u.last_name ILIKE $${idx-1} OR u.phone ILIKE $${idx-1})`; params.push(`%${search}%`); }
  q += ' ORDER BY u.created_at DESC';

  const result = await pool.query(q, params);
  res.json({ success: true, data: { users: result.rows } });
}));

// GET single user
router.get('/users/:id', authenticate, authorize('super_admin', 'admin'), handleAsync(async (req, res) => {
  const userId = parsePositiveIntParam(req.params.id);
  if (!userId) return sendError(res, 'Invalid user ID', 400);
  const result = await pool.query('SELECT id, email, role, is_active, first_name, last_name, phone, gender, address, emergency_contact, last_login, created_at FROM users WHERE id = $1', [userId]);
  if (!result.rows.length) return sendError(res, 'User not found', 404);
  res.json({ success: true, data: { user: result.rows[0] } });
}));

// POST create new user
router.post('/users', authenticate, authorize('super_admin', 'admin'), handleAsync(async (req, res) => {
  const {
    email, password, role, is_active,
    firstName, lastName, phone, gender, address, emergencyContact,
    departmentId, specialization, licenseNumber, qualification, experienceYears, consultationFee
  } = req.body || {};

  // Always enforce super_admin privilege check BEFORE payload validation
  if (role === 'super_admin' && req.user.role !== 'super_admin') {
    return sendError(res, 'Only super administrators can create super admin accounts', 403);
  }

  const validationErrors = validateStaffFields({
    isCreate: true,
    email, password, role, firstName, lastName, phone, gender, address, emergencyContact,
    departmentId, specialization, licenseNumber, qualification, experienceYears, consultationFee
  });
  if (validationErrors.length > 0) {
    return sendValidationErrors(res, validationErrors);
  }

  const cleanEmail = email.toLowerCase().trim();
  const cleanRole = role.trim();
  const cleanFirst = firstName.trim();
  const cleanLast = lastName.trim();
  const cleanPhone = phone && String(phone).trim() ? String(phone).trim() : null;
  const cleanGender = gender && String(gender).trim() ? String(gender).trim().toLowerCase() : 'other';
  const cleanAddress = address && String(address).trim() ? String(address).trim() : null;
  const cleanEmergencyContact = emergencyContact && String(emergencyContact).trim() ? String(emergencyContact).trim() : null;
  const cleanDeptId = departmentId !== undefined && departmentId !== null && String(departmentId).trim() !== ''
    ? parsePositiveIntParam(departmentId)
    : null;
  const cleanLicense = licenseNumber && String(licenseNumber).trim() ? String(licenseNumber).trim() : null;
  const cleanSpec = specialization && String(specialization).trim() ? String(specialization).trim() : null;
  const cleanQual = qualification && String(qualification).trim() ? String(qualification).trim() : null;
  const cleanExp = experienceYears !== undefined && experienceYears !== null && String(experienceYears).trim() !== ''
    ? parseInt(String(experienceYears).trim(), 10)
    : null;
  const cleanFee = consultationFee !== undefined && consultationFee !== null && String(consultationFee).trim() !== ''
    ? parseFloat(String(consultationFee))
    : null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existing = await client.query('SELECT id FROM users WHERE LOWER(email) = $1', [cleanEmail]);
    if (existing.rows.length > 0) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false,
        message: 'A user account with this email already exists.',
        errors: [{ field: 'email', message: 'This email address is already registered.' }]
      });
    }

    if (cleanDeptId) {
      const deptCheck = await client.query('SELECT id FROM departments WHERE id = $1', [cleanDeptId]);
      if (!deptCheck.rows.length) {
        await client.query('ROLLBACK');
        return sendValidationErrors(res, [{ field: 'departmentId', message: 'Selected department does not exist.' }]);
      }
    }

    if (cleanLicense && cleanRole === 'doctor') {
      const dupLic = await client.query(
        'SELECT id FROM doctors WHERE LOWER(license_number) = LOWER($1) AND LOWER(email) <> $2 LIMIT 1',
        [cleanLicense, cleanEmail]
      );
      if (dupLic.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          message: 'This doctor license number is already registered.',
          errors: [{ field: 'licenseNumber', message: 'License number is already in use by another doctor.' }]
        });
      }
    } else if (cleanLicense && cleanRole === 'nurse') {
      const dupLic = await client.query(
        'SELECT id FROM nurses WHERE LOWER(license_number) = LOWER($1) LIMIT 1',
        [cleanLicense]
      );
      if (dupLic.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          message: 'This nurse license number is already registered.',
          errors: [{ field: 'licenseNumber', message: 'License number is already in use by another nurse.' }]
        });
      }
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const result = await client.query(
      `INSERT INTO users (email, password_hash, role, is_active, first_name, last_name, phone, gender, address, emergency_contact)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, email, role, is_active, first_name, last_name, phone, gender, address, emergency_contact, created_at`,
      [
        cleanEmail, hashedPassword, cleanRole, is_active !== undefined ? Boolean(is_active) : true,
        cleanFirst, cleanLast, cleanPhone, cleanGender, cleanAddress, cleanEmergencyContact
      ]
    );
    const newUser = result.rows[0];

    // If role is doctor, create or link doctor profile
    if (cleanRole === 'doctor') {
      const spec = cleanSpec || 'General Physician';
      const license = cleanLicense || `DOC-${Date.now().toString().slice(-6)}-${newUser.id}`;
      const fee = cleanFee !== null ? cleanFee : 250;
      const exp = cleanExp !== null ? cleanExp : 1;

      const docCheck = await client.query('SELECT id FROM doctors WHERE LOWER(email) = $1', [cleanEmail]);
      if (docCheck.rows.length > 0) {
        await client.query(
          `UPDATE doctors SET
            user_id = $1,
            first_name = COALESCE($2, first_name),
            last_name = COALESCE($3, last_name),
            department_id = COALESCE($4, department_id),
            specialization = COALESCE($5, specialization),
            phone = COALESCE($6, phone),
            qualification = COALESCE($7, qualification),
            experience_years = COALESCE($8, experience_years),
            consultation_fee = COALESCE($9, consultation_fee),
            license_number = COALESCE($10, license_number)
           WHERE id = $11`,
          [newUser.id, cleanFirst, cleanLast, cleanDeptId, spec, cleanPhone, cleanQual, exp, fee, cleanLicense, docCheck.rows[0].id]
        );
      } else {
        await client.query(
          `INSERT INTO doctors (user_id, first_name, last_name, specialization, phone, email, department_id, license_number, qualification, experience_years, consultation_fee, is_available)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, true)`,
          [newUser.id, cleanFirst, cleanLast, spec, cleanPhone || '', cleanEmail, cleanDeptId, license, cleanQual || 'MD', exp, fee]
        );
      }
    } else if (cleanRole === 'nurse') {
      const license = cleanLicense || `NUR-${Date.now().toString().slice(-6)}-${newUser.id}`;
      await client.query(
        `INSERT INTO nurses (user_id, first_name, last_name, phone, email, department_id, license_number, is_available)
         VALUES ($1, $2, $3, $4, $5, $6, $7, true)`,
        [newUser.id, cleanFirst, cleanLast, cleanPhone || '', cleanEmail, cleanDeptId, license]
      );
    }

    await writeAuditLog({
      db: client,
      req,
      res,
      action: 'STAFF_CREATED',
      entityType: 'user',
      entityId: newUser.id,
      newValues: {
        email: newUser.email,
        role: newUser.role,
        is_active: newUser.is_active,
        first_name: newUser.first_name,
        last_name: newUser.last_name,
        department_id: cleanDeptId
      }
    });

    await client.query('COMMIT');
    res.status(201).json({ success: true, data: { user: newUser } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') {
      const detail = String(err.detail || '').toLowerCase();
      const field = detail.includes('license') ? 'licenseNumber' : 'email';
      return res.status(409).json({
        success: false,
        message: field === 'licenseNumber'
          ? 'This license number is already registered.'
          : 'A user account with this email already exists.',
        errors: [{ field, message: field === 'licenseNumber' ? 'Duplicate license number.' : 'Duplicate email address.' }]
      });
    }
    throw err;
  } finally {
    client.release();
  }
}));

// PUT update user role, status, or password
router.put('/users/:id', authenticate, authorize('super_admin', 'admin'), handleAsync(async (req, res) => {
  const targetUserId = parsePositiveIntParam(req.params.id);
  if (!targetUserId) return sendError(res, 'Invalid user ID', 400);

  const {
    role, is_active, password,
    firstName, lastName, phone, gender, address, emergencyContact,
    departmentId, specialization, licenseNumber, qualification, experienceYears, consultationFee
  } = req.body || {};

  const targetCheck = await pool.query('SELECT id, role, is_active, email FROM users WHERE id = $1', [targetUserId]);
  if (!targetCheck.rows.length) return sendError(res, 'User not found', 404);
  if ((role === 'super_admin' || targetCheck.rows[0].role === 'super_admin') && req.user.role !== 'super_admin') {
    return sendError(res, 'Only super administrators can manage super admin accounts', 403);
  }
  if (is_active === false && targetUserId === req.user.id) {
    return sendError(res, 'Cannot deactivate your own account', 400);
  }

  const validationErrors = validateStaffFields({
    isCreate: false,
    password, role, firstName, lastName, phone, gender, address, emergencyContact,
    departmentId, specialization, licenseNumber, qualification, experienceYears, consultationFee
  });
  if (validationErrors.length > 0) {
    return sendValidationErrors(res, validationErrors);
  }

  const cleanRole = role ? String(role).trim() : null;
  const cleanFirst = firstName !== undefined ? String(firstName).trim() : null;
  const cleanLast = lastName !== undefined ? String(lastName).trim() : null;
  const cleanPhone = phone !== undefined ? (String(phone || '').trim() || null) : null;
  const cleanGender = gender !== undefined ? (String(gender || '').trim().toLowerCase() || null) : null;
  const cleanAddress = address !== undefined ? (String(address || '').trim() || null) : null;
  const cleanEmergencyContact = emergencyContact !== undefined ? (String(emergencyContact || '').trim() || null) : null;
  const cleanDeptId = departmentId !== undefined && departmentId !== null && String(departmentId).trim() !== ''
    ? parsePositiveIntParam(departmentId)
    : null;
  const cleanLicense = licenseNumber !== undefined && licenseNumber !== null && String(licenseNumber).trim() !== ''
    ? String(licenseNumber).trim()
    : null;
  const cleanSpec = specialization !== undefined && specialization !== null && String(specialization).trim() !== ''
    ? String(specialization).trim()
    : null;
  const cleanQual = qualification !== undefined && qualification !== null && String(qualification).trim() !== ''
    ? String(qualification).trim()
    : null;
  const cleanExp = experienceYears !== undefined && experienceYears !== null && String(experienceYears).trim() !== ''
    ? parseInt(String(experienceYears).trim(), 10)
    : null;
  const cleanFee = consultationFee !== undefined && consultationFee !== null && String(consultationFee).trim() !== ''
    ? parseFloat(String(consultationFee))
    : null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (cleanDeptId) {
      const deptCheck = await client.query('SELECT id FROM departments WHERE id = $1', [cleanDeptId]);
      if (!deptCheck.rows.length) {
        await client.query('ROLLBACK');
        return sendValidationErrors(res, [{ field: 'departmentId', message: 'Selected department does not exist.' }]);
      }
    }

    const effectiveRole = cleanRole || targetCheck.rows[0].role;
    if (cleanLicense && effectiveRole === 'doctor') {
      const dupLic = await client.query(
        'SELECT id FROM doctors WHERE LOWER(license_number) = LOWER($1) AND (user_id IS NULL OR user_id <> $2) LIMIT 1',
        [cleanLicense, targetUserId]
      );
      if (dupLic.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          message: 'This doctor license number is already in use.',
          errors: [{ field: 'licenseNumber', message: 'License number is already assigned to another doctor.' }]
        });
      }
    } else if (cleanLicense && effectiveRole === 'nurse') {
      const dupLic = await client.query(
        'SELECT id FROM nurses WHERE LOWER(license_number) = LOWER($1) AND (user_id IS NULL OR user_id <> $2) LIMIT 1',
        [cleanLicense, targetUserId]
      );
      if (dupLic.rows.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          success: false,
          message: 'This nurse license number is already in use.',
          errors: [{ field: 'licenseNumber', message: 'License number is already assigned to another nurse.' }]
        });
      }
    }

    let passwordHash = null;
    if (password && String(password) !== '') {
      passwordHash = await bcrypt.hash(String(password), 10);
    }

    const result = await client.query(
      `UPDATE users SET
        role = COALESCE($1, role),
        is_active = COALESCE($2, is_active),
        password_hash = COALESCE($3, password_hash),
        first_name = COALESCE($4, first_name),
        last_name = COALESCE($5, last_name),
        phone = CASE WHEN $11::boolean THEN $6 ELSE phone END,
        gender = COALESCE($7, gender),
        address = CASE WHEN $12::boolean THEN $8 ELSE address END,
        emergency_contact = CASE WHEN $13::boolean THEN $9 ELSE emergency_contact END,
        updated_at = NOW()
      WHERE id = $10 RETURNING id, email, role, is_active, first_name, last_name, phone, gender, address, emergency_contact`,
      [
        cleanRole, is_active !== undefined ? Boolean(is_active) : null, passwordHash,
        cleanFirst, cleanLast, cleanPhone, cleanGender, cleanAddress, cleanEmergencyContact,
        targetUserId,
        phone !== undefined, address !== undefined, emergencyContact !== undefined
      ]
    );
    const updatedUser = result.rows[0];

    // If role is doctor, update or create doctor record
    if (effectiveRole === 'doctor') {
      const docCheck = await client.query('SELECT id FROM doctors WHERE user_id = $1', [targetUserId]);
      if (docCheck.rows.length > 0) {
        await client.query(
          `UPDATE doctors SET
            first_name = COALESCE($1, first_name),
            last_name = COALESCE($2, last_name),
            department_id = COALESCE($3, department_id),
            specialization = COALESCE($4, specialization),
            phone = COALESCE($5, phone),
            qualification = COALESCE($6, qualification),
            license_number = COALESCE($7, license_number),
            experience_years = COALESCE($8, experience_years),
            consultation_fee = COALESCE($9, consultation_fee),
            is_available = CASE WHEN $11 = false THEN false ELSE is_available END,
            updated_at = NOW()
          WHERE id = $10`,
          [cleanFirst, cleanLast, cleanDeptId, cleanSpec, cleanPhone, cleanQual, cleanLicense, cleanExp, cleanFee, docCheck.rows[0].id, updatedUser.is_active]
        );
      } else if (cleanRole === 'doctor') {
        const fName = cleanFirst || updatedUser.first_name || updatedUser.email.split('@')[0];
        const lName = cleanLast || updatedUser.last_name || 'Doctor';
        const license = cleanLicense || `DOC-${Date.now().toString().slice(-6)}-${targetUserId}`;
        await client.query(
          `INSERT INTO doctors (user_id, first_name, last_name, specialization, phone, email, department_id, license_number, qualification, experience_years, consultation_fee, is_available)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, true)`,
          [targetUserId, fName, lName, cleanSpec || 'General Physician', cleanPhone || '', updatedUser.email, cleanDeptId, license, cleanQual || 'MD', cleanExp !== null ? cleanExp : 1, cleanFee !== null ? cleanFee : 250]
        );
      }
    } else if (effectiveRole === 'nurse') {
      const nurseCheck = await client.query('SELECT id FROM nurses WHERE user_id = $1', [targetUserId]);
      if (nurseCheck.rows.length > 0) {
        await client.query(
          `UPDATE nurses SET
            first_name = COALESCE($1, first_name),
            last_name = COALESCE($2, last_name),
            department_id = COALESCE($3, department_id),
            phone = COALESCE($4, phone),
            license_number = COALESCE($5, license_number),
            is_available = CASE WHEN $7 = false THEN false ELSE is_available END,
            updated_at = NOW()
          WHERE id = $6`,
          [cleanFirst, cleanLast, cleanDeptId, cleanPhone, cleanLicense, nurseCheck.rows[0].id, updatedUser.is_active]
        );
      }
    }

    const statusChanged = targetCheck.rows[0].is_active !== updatedUser.is_active;
    if (statusChanged || (cleanRole && cleanRole !== targetCheck.rows[0].role) || passwordHash) {
      invalidateUserCache(updatedUser.id);
    }
    await writeAuditLog({
      db: client,
      req,
      res,
      action: statusChanged
        ? (updatedUser.is_active ? 'STAFF_REACTIVATED' : 'STAFF_DEACTIVATED')
        : 'STAFF_UPDATED',
      entityType: 'user',
      entityId: updatedUser.id,
      oldValues: { role: targetCheck.rows[0].role, is_active: targetCheck.rows[0].is_active },
      newValues: { role: updatedUser.role, is_active: updatedUser.is_active, email: updatedUser.email }
    });

    await client.query('COMMIT');
    res.json({ success: true, data: { user: updatedUser } });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err.code === '23505') {
      return res.status(409).json({
        success: false,
        message: 'Duplicate license number or email address.',
        errors: [{ field: 'licenseNumber', message: 'Value is already in use by another staff member.' }]
      });
    }
    throw err;
  } finally {
    client.release();
  }
}));

// DELETE user (super_admin only — blocked if user has linked hospital activity; prefer deactivation)
router.delete('/users/:id', authenticate, authorize('super_admin'), handleAsync(async (req, res) => {
  const targetUserId = parsePositiveIntParam(req.params.id);
  if (!targetUserId) return sendError(res, 'Invalid user ID', 400);
  if (targetUserId === req.user.id) return sendError(res, 'Cannot delete your own account', 400);

  const linkRes = await pool.query(
    `SELECT
       (SELECT COUNT(*) FROM patient_encounters WHERE created_by = $1) AS encounter_count,
       (SELECT COUNT(*) FROM triage_assessments WHERE assessed_by = $1) AS triage_count,
       (SELECT COUNT(*) FROM audit_logs WHERE user_id = $1) AS audit_count,
       (SELECT COUNT(*) FROM doctors d JOIN appointments a ON a.doctor_id = d.id WHERE d.user_id = $1) AS appt_count`,
    [targetUserId]
  );
  const links = linkRes.rows[0] || {};
  const totalLinks =
    parseInt(links.encounter_count || 0, 10) +
    parseInt(links.triage_count || 0, 10) +
    parseInt(links.audit_count || 0, 10) +
    parseInt(links.appt_count || 0, 10);

  if (totalLinks > 0) {
    return sendError(
      res,
      'Cannot permanently delete staff account: user has linked hospital, clinical, or audit records. Deactivate the account instead to preserve system integrity and audit history.',
      400
    );
  }

  const result = await pool.query('DELETE FROM users WHERE id = $1 RETURNING id, email, role', [targetUserId]);
  if (!result.rows.length) return sendError(res, 'User not found', 404);
  invalidateUserCache(result.rows[0].id);

  await writeAuditLog({
    req,
    res,
    action: 'STAFF_DELETED',
    entityType: 'user',
    entityId: result.rows[0].id,
    oldValues: { email: result.rows[0].email, role: result.rows[0].role }
  });

  res.json({ success: true, message: 'User deleted' });
}));

// PUT reset user password (admin)
router.put('/users/:id/reset-password', authenticate, authorize('super_admin', 'admin'), handleAsync(async (req, res) => {
  const targetUserId = parsePositiveIntParam(req.params.id);
  if (!targetUserId) return sendError(res, 'Invalid user ID', 400);

  const { newPassword } = req.body || {};
  const targetCheck = await pool.query('SELECT id, role FROM users WHERE id = $1', [targetUserId]);
  if (!targetCheck.rows.length) return sendError(res, 'User not found', 404);
  if (targetCheck.rows[0].role === 'super_admin' && req.user.role !== 'super_admin') {
    return sendError(res, 'Only super administrators can reset passwords for super admin accounts', 403);
  }
  const pwErr = validatePasswordStrength(newPassword);
  if (pwErr) return sendValidationErrors(res, [{ field: 'newPassword', message: pwErr }]);

  const hash = await bcrypt.hash(newPassword, 10);
  await pool.query('UPDATE users SET password_hash = $1, failed_login_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE id = $2', [hash, targetUserId]);
  invalidateUserCache(targetUserId);

  await writeAuditLog({
    req,
    res,
    action: 'PASSWORD_RESET',
    entityType: 'user',
    entityId: targetUserId,
    newValues: { role: targetCheck.rows[0].role }
  });

  res.json({ success: true, message: 'Password reset successfully' });
}));

// POST unlock user account (admin)
router.post('/users/:id/unlock', authenticate, authorize('super_admin', 'admin'), handleAsync(async (req, res) => {
  const targetUserId = parsePositiveIntParam(req.params.id);
  if (!targetUserId) return sendError(res, 'Invalid user ID', 400);

  const result = await pool.query(
    'UPDATE users SET failed_login_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE id = $1 RETURNING id, email',
    [targetUserId]
  );
  if (!result.rows.length) return sendError(res, 'User not found', 404);
  res.json({ success: true, message: `Account ${result.rows[0].email} unlocked successfully`, data: { user: result.rows[0] } });
}));

// ── Departments ───────────────────────────────────────────────────────────────

router.get('/departments', authenticate, authorize('super_admin', 'admin', 'hospital_manager', 'opd_coordinator', 'receptionist', 'doctor', 'nurse'), handleAsync(async (req, res) => {
  const result = await pool.query(
    `SELECT dep.*, 
      d.first_name || ' ' || d.last_name AS head_doctor_name,
      COUNT(DISTINCT doc.id) AS doctor_count
     FROM departments dep
     LEFT JOIN doctors d ON d.id = dep.head_doctor_id
     LEFT JOIN doctors doc ON doc.department_id = dep.id
     GROUP BY dep.id, d.first_name, d.last_name
     ORDER BY dep.name`
  );
  res.json({ success: true, data: { departments: result.rows } });
}));

router.post('/departments', authenticate, authorize('super_admin', 'admin', 'hospital_manager'), handleAsync(async (req, res) => {
  const { name, description } = req.body || {};
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName || cleanName.length < 2 || cleanName.length > 100) {
    return sendValidationErrors(res, [{ field: 'name', message: 'Department name must be between 2 and 100 characters.' }]);
  }
  const dup = await pool.query('SELECT id FROM departments WHERE LOWER(name) = LOWER($1)', [cleanName]);
  if (dup.rows.length > 0) {
    return res.status(409).json({
      success: false,
      message: 'A department with this name already exists.',
      errors: [{ field: 'name', message: 'Department name already exists.' }]
    });
  }
  const result = await pool.query(
    'INSERT INTO departments (name, description) VALUES ($1, $2) RETURNING *',
    [cleanName, description && String(description).trim() ? String(description).trim() : null]
  );
  res.status(201).json({ success: true, data: { department: result.rows[0] } });
}));

router.put('/departments/:id', authenticate, authorize('super_admin', 'admin', 'hospital_manager'), handleAsync(async (req, res) => {
  const deptId = parsePositiveIntParam(req.params.id);
  if (!deptId) return sendError(res, 'Invalid department ID', 400);

  const { name, description, head_doctor_id } = req.body || {};
  const cleanName = name !== undefined ? String(name || '').trim() : null;
  if (name !== undefined && (!cleanName || cleanName.length < 2 || cleanName.length > 100)) {
    return sendValidationErrors(res, [{ field: 'name', message: 'Department name must be between 2 and 100 characters.' }]);
  }
  if (cleanName) {
    const dup = await pool.query('SELECT id FROM departments WHERE LOWER(name) = LOWER($1) AND id <> $2', [cleanName, deptId]);
    if (dup.rows.length > 0) {
      return res.status(409).json({
        success: false,
        message: 'A department with this name already exists.',
        errors: [{ field: 'name', message: 'Department name already exists.' }]
      });
    }
  }
  const cleanHeadDocId = head_doctor_id !== undefined && head_doctor_id !== null && String(head_doctor_id).trim() !== ''
    ? parsePositiveIntParam(head_doctor_id)
    : null;
  if (head_doctor_id !== undefined && head_doctor_id !== null && String(head_doctor_id).trim() !== '' && !cleanHeadDocId) {
    return sendValidationErrors(res, [{ field: 'head_doctor_id', message: 'Invalid head doctor ID.' }]);
  }

  const result = await pool.query(
    `UPDATE departments SET
      name = COALESCE($1, name),
      description = COALESCE($2, description),
      head_doctor_id = COALESCE($3, head_doctor_id),
      updated_at = NOW()
    WHERE id = $4 RETURNING *`,
    [cleanName, description !== undefined ? (String(description || '').trim() || null) : null, cleanHeadDocId, deptId]
  );
  if (!result.rows.length) return sendError(res, 'Department not found', 404);
  res.json({ success: true, data: { department: result.rows[0] } });
}));

router.delete('/departments/:id', authenticate, authorize('super_admin', 'admin', 'hospital_manager'), handleAsync(async (req, res) => {
  const deptId = parsePositiveIntParam(req.params.id);
  if (!deptId) return sendError(res, 'Invalid department ID', 400);
  const result = await pool.query('DELETE FROM departments WHERE id = $1 RETURNING id', [deptId]);
  if (!result.rows.length) return sendError(res, 'Department not found', 404);
  res.json({ success: true, message: 'Department deleted' });
}));

// ── Audit Logs ────────────────────────────────────────────────────────────────

router.get('/audit-logs', authenticate, authorize('super_admin'), handleAsync(async (req, res) => {
  const { limit = 100, offset = 0, search, action, user_id, start_date, end_date } = req.query;
  let where = ' WHERE 1=1';
  const params = [];
  let idx = 1;
  if (action) { where += ` AND al.action ILIKE $${idx++}`; params.push(`%${action}%`); }
  if (user_id) { where += ` AND al.user_id = $${idx++}`; params.push(parseInt(user_id, 10)); }
  if (start_date) { where += ` AND al.timestamp >= $${idx++}`; params.push(start_date); }
  if (end_date) { where += ` AND al.timestamp <= $${idx++}`; params.push(end_date); }
  if (search) {
    where += ` AND (al.action ILIKE $${idx} OR al.entity_type ILIKE $${idx} OR COALESCE(u.email,'') ILIKE $${idx} OR COALESCE(al.ip_address,'') ILIKE $${idx})`;
    params.push(`%${search}%`);
    idx++;
  }
  const result = await pool.query(
    `SELECT al.*, u.email AS user_email, u.role AS user_role
     FROM audit_logs al
     LEFT JOIN users u ON al.user_id = u.id
     ${where}
     ORDER BY al.timestamp DESC LIMIT $${idx++} OFFSET $${idx++}`,
    [...params, limit, offset]
  );
  const countRes = await pool.query(
    `SELECT COUNT(*) FROM audit_logs al LEFT JOIN users u ON al.user_id = u.id${where}`,
    params
  );
  res.json({ success: true, data: { logs: result.rows, total: parseInt(countRes.rows[0].count, 10) } });
}));

// ── System Stats ──────────────────────────────────────────────────────────────

router.get('/stats', authenticate, authorize('super_admin', 'admin', 'hospital_manager'), handleAsync(async (req, res) => {
  const results = await Promise.all([
    pool.query('SELECT COUNT(*) FROM users'),
    pool.query('SELECT COUNT(*) FROM users WHERE is_active = true'),
    pool.query('SELECT role, COUNT(*) FROM users GROUP BY role ORDER BY COUNT(*) DESC'),
    pool.query('SELECT COUNT(*) FROM patients'),
    pool.query('SELECT COUNT(*) FROM doctors'),
    pool.query('SELECT COUNT(*) FROM departments'),
  ]);
  res.json({
    success: true,
    data: {
      totalUsers: parseInt(results[0].rows[0].count),
      activeUsers: parseInt(results[1].rows[0].count),
      byRole: results[2].rows,
      totalPatients: parseInt(results[3].rows[0].count),
      totalDoctors: parseInt(results[4].rows[0].count),
      totalDepartments: parseInt(results[5].rows[0].count),
    }
  });
}));


// GET /api/admin/audit-logs/export — Secure CSV Export with Formula Injection Escaping
function sanitizeCsvCell(val) {
  if (val === null || val === undefined) return '';
  let str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  // Formula injection defense: cells starting with =, +, -, @, \t, \r are prepended with '
  if (/^[=+\-@\t\r]/.test(str)) {
    str = "'" + str;
  }
  // Standard CSV escaping: wrap in quotes if contains comma, quote, or newline
  if (/[",\n\r]/.test(str)) {
    str = '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

router.get('/audit-logs/export', authenticate, authorize('super_admin'), handleAsync(async (req, res) => {
  const { start_date, end_date, action, entity_type, user_id } = req.query;
  let query = `
    SELECT al.id, al.timestamp, al.user_id, u.email AS user_email, u.role AS user_role,
           al.action, al.entity_type, al.entity_id, al.ip_address,
           al.old_values, al.new_values
    FROM audit_logs al
    LEFT JOIN users u ON al.user_id = u.id
    WHERE 1=1
  `;
  const params = [];
  let idx = 1;

  if (start_date) {
    query += ` AND al.timestamp >= $${idx++}`;
    params.push(start_date);
  }
  if (end_date) {
    query += ` AND al.timestamp <= $${idx++}`;
    params.push(end_date);
  }
  if (action) {
    query += ` AND al.action ILIKE $${idx++}`;
    params.push(`%${action}%`);
  }
  if (entity_type) {
    query += ` AND al.entity_type ILIKE $${idx++}`;
    params.push(`%${entity_type}%`);
  }
  if (user_id) {
    query += ` AND al.user_id = $${idx++}`;
    params.push(parseInt(user_id, 10));
  }

  query += ' ORDER BY al.timestamp DESC LIMIT 10000';

  const result = await pool.query(query, params);
  const rows = result.rows;

  // Build CSV content
  const headers = [
    'Log ID',
    'Timestamp (UTC)',
    'User ID',
    'User Email',
    'User Role',
    'Action',
    'Entity Type',
    'Entity ID',
    'IP Address',
    'Old Values',
    'New Values'
  ];

  const csvLines = [headers.map(sanitizeCsvCell).join(',')];

  for (const row of rows) {
    const line = [
      row.id,
      row.timestamp ? new Date(row.timestamp).toISOString() : '',
      row.user_id || '',
      row.user_email || 'System',
      row.user_role || '',
      row.action,
      row.entity_type,
      row.entity_id || '',
      row.ip_address || '',
      row.old_values ? JSON.stringify(row.old_values) : '',
      row.new_values ? JSON.stringify(row.new_values) : ''
    ].map(sanitizeCsvCell).join(',');

    csvLines.push(line);
  }

  // Auditing the audit export event
  await pool.query(
    `INSERT INTO audit_logs (user_id, action, entity_type, ip_address, new_values, timestamp)
     VALUES ($1, 'EXPORT_AUDIT_LOG_CSV', 'audit_logs', $2, $3, NOW())`,
    [
      req.user.id,
      req.ip || '127.0.0.1',
      JSON.stringify({ rowCount: rows.length, filters: { start_date, end_date, action, entity_type } })
    ]
  );

  const filename = `hospital_audit_log_${new Date().toISOString().split('T')[0]}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.status(200).send(csvLines.join('\r\n'));
}));

module.exports = router;
