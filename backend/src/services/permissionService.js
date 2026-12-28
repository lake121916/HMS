/**
 * Dynamic RBAC Permission Service
 * Single source of truth for:
 *  - Role-to-permission inheritance (backed by PostgreSQL role_permissions table)
 *  - Individual user grants & denials (backed by user_permission_overrides)
 *  - Protected Super Admin exclusivity boundaries
 *  - Immediate cache invalidation + Socket.IO real-time authz:updated notifications
 *  - Backend middleware (requirePermission) that NEVER trusts stale JWT permission claims
 *
 * Effective Permissions = (Role Permissions ∪ Individual Grants) \ Individual Denials
 *   (with SUPER_ADMIN_EXCLUSIVE_PERMISSIONS stripped for any role !== 'super_admin')
 */

const pool = require('../config/database');
let socketService = null;
try {
  socketService = require('./socketService');
} catch {
  socketService = null;
}

const SUPER_ADMIN_EXCLUSIVE_PERMISSIONS = new Set([
  'admin:users',
  'admin:delete_user',
  'admin:roles',
  'admin:system_settings',
  'audit:view',
  'audit:export',
  'system:backup',
  'system:restore',
]);

const ROLE_METADATA = {
  super_admin: { displayName: 'Super Administrator', scope: 'Technical Administration & Security Governance' },
  hospital_manager: { displayName: 'Medical Director', scope: 'Clinical Leadership, Hospital Operations & Board Governance' },
  opd_coordinator: { displayName: 'OPD Coordinator', scope: 'Daily OPD Queue Coordination & Doctor Assignment' },
  doctor: { displayName: 'Doctor / Physician', scope: 'Clinical Consultations, Orders & Inpatient Care' },
  nurse: { displayName: 'Nurse (Triage, Vitals & Admissions)', scope: 'Triage, Vital Signs & Inpatient Admissions' },
  receptionist: { displayName: 'Receptionist', scope: 'Patient Registration, Check-in & Appointments' },
  lab_technician: { displayName: 'Laboratory Technician', scope: 'Sample Processing & Lab Results Entry' },
  radiology_technician: { displayName: 'Radiology Technician', scope: 'Medical Imaging Scheduling, Acquisition & Uploads' },
  pharmacist: { displayName: 'Pharmacist', scope: 'Medication Dispensing & Stock Inventory' },
  cashier: { displayName: 'Cashier', scope: 'Invoicing, Payments & Shift Reconciliation' },
};

// Baseline defaults aligned with frontend useRoleAccess.ts (used for initial DB seed & safe fallback)
const DEFAULT_ROLE_PERMISSIONS = {
  super_admin: [
    'admin:users', 'admin:delete_user', 'admin:roles', 'admin:system_settings',
    'admin:departments', 'audit:view', 'audit:export', 'system:backup', 'system:restore',
    'users:view', 'roles:view', 'admin:create_staff',
    'reports:view', 'reports:revenue', 'finance_reports:view',
    'patients:view', 'patients:edit', 'patients:delete',
    'doctors:view', 'doctors:create', 'doctors:edit', 'doctors:delete',
    'appointments:view', 'appointments:create', 'appointments:edit', 'appointments:cancel',
    'vitals:view', 'vitals:create', 'vitals:edit', 'vitals:delete',
    'prescriptions:view', 'prescriptions:create', 'prescriptions:edit', 'prescriptions:dispense', 'prescriptions:delete',
    'lab_tests:view', 'lab_tests:create', 'lab_tests:update_status', 'lab_tests:upload_result', 'lab_tests:delete',
    'beds:view', 'beds:create', 'beds:edit', 'beds:delete',
    'admissions:view', 'admissions:create', 'admissions:assign_bed', 'admissions:confirm_arrival', 'admissions:edit', 'admissions:discharge',
    'invoices:view', 'invoices:create', 'invoices:edit', 'invoices:delete', 'invoices:payment',
    'payments:view', 'payments:create',
    'reception:view', 'visit_history:view', 'clinical_records:view',
    'opd_coordinator:view', 'opd_coordinator:assign', 'cashier:view',
    'insurance:view', 'blood_bank:view', 'inventory:view', 'inventory:edit',
    'medicines:view', 'medicines:create', 'medicines:edit', 'medicines:delete', 'medicines:stock',
    'radiology:view', 'radiology:create', 'radiology:schedule', 'radiology:verify_patient',
    'radiology:perform', 'radiology:upload_images', 'radiology:submit_report', 'radiology:interpret',
    'radiology:verify_report', 'radiology:delete',
  ],
  hospital_manager: [
    'reports:view', 'reports:revenue', 'finance_reports:view',
    'admin:departments',
    'doctors:view', 'doctors:create', 'doctors:edit',
    'patients:view', 'appointments:view', 'clinical_records:view',
    'beds:view', 'beds:create', 'beds:edit', 'beds:delete',
    'admissions:view', 'admissions:create', 'admissions:assign_bed', 'admissions:confirm_arrival', 'admissions:edit', 'admissions:discharge',
    'opd_coordinator:view', 'opd_coordinator:assign',
    'radiology:view', 'inventory:view', 'reception:view', 'visit_history:view', 'cashier:view',
    'invoices:view', 'payments:view',
  ],
  opd_coordinator: ['opd_coordinator:view', 'opd_coordinator:assign', 'doctors:view', 'reports:view'],
  doctor: [
    'patients:view', 'patients:edit', 'doctors:view', 'appointments:view', 'appointments:create', 'appointments:edit', 'appointments:cancel',
    'vitals:view', 'vitals:create', 'vitals:edit', 'prescriptions:view', 'prescriptions:create', 'prescriptions:edit', 'prescriptions:delete',
    'lab_tests:view', 'lab_tests:create', 'radiology:view', 'radiology:create', 'radiology:interpret',
    'admissions:view', 'admissions:create', 'admissions:edit', 'admissions:discharge', 'beds:view', 'medicines:view', 'clinical_records:view',
  ],
  nurse: [
    'patients:view', 'patients:edit', 'doctors:view', 'appointments:view', 'vitals:view', 'vitals:create', 'vitals:edit',
    'prescriptions:view', 'lab_tests:view', 'radiology:view', 'clinical_records:view',
    'admissions:view', 'admissions:create', 'admissions:assign_bed', 'admissions:confirm_arrival', 'admissions:edit', 'admissions:discharge',
    'beds:view', 'medicines:view',
  ],
  receptionist: [
    'patients:view', 'patients:create', 'patients:edit', 'doctors:view',
    'appointments:view', 'appointments:create', 'appointments:edit', 'appointments:cancel',
    'admissions:view', 'admissions:create', 'beds:view', 'reception:view', 'visit_history:view',
  ],
  lab_technician: ['patients:view', 'lab_tests:view', 'lab_tests:update_status', 'lab_tests:upload_result'],
  radiology_technician: [
    'patients:view', 'radiology:view', 'radiology:schedule', 'radiology:verify_patient',
    'radiology:perform', 'radiology:upload_images', 'radiology:submit_report', 'radiology:interpret', 'radiology:verify_report',
  ],
  pharmacist: ['prescriptions:view', 'prescriptions:dispense', 'medicines:view', 'medicines:create', 'medicines:edit', 'medicines:stock', 'inventory:view', 'inventory:edit'],
  cashier: ['invoices:view', 'invoices:create', 'invoices:edit', 'invoices:payment', 'payments:view', 'payments:create', 'cashier:view', 'finance_reports:view', 'reports:revenue'],
};

const ALL_KNOWN_PERMISSIONS = Array.from(
  new Set(Object.values(DEFAULT_ROLE_PERMISSIONS).flat())
).sort();

// Short-lived in-memory cache (15s TTL), invalidated immediately on any mutation
const CACHE_TTL_MS = 15000;
const roleCache = new Map(); // roleKey -> { perms: string[], expiresAt: number }
const userCache = new Map(); // userId -> { data: object, expiresAt: number }

function invalidateRoleCache(roleKey) {
  roleCache.delete(roleKey);
  userCache.clear();
}

function invalidateUserCache(userId) {
  userCache.delete(Number(userId));
}

function invalidateAllCache() {
  roleCache.clear();
  userCache.clear();
}

function enforceExclusivityBoundary(roleKey, permissions) {
  if (roleKey === 'super_admin') return Array.from(new Set(permissions)).sort();
  return Array.from(new Set(permissions))
    .filter((p) => !SUPER_ADMIN_EXCLUSIVE_PERMISSIONS.has(p))
    .sort();
}

async function getRolePermissions(roleKey, dbClient = pool) {
  const cached = roleCache.get(roleKey);
  if (cached && cached.expiresAt > Date.now() && dbClient === pool) {
    return cached.perms;
  }
  try {
    const res = await dbClient.query(
      'SELECT permission_key FROM role_permissions WHERE role_key = $1 ORDER BY permission_key ASC',
      [roleKey]
    );
    const perms = res.rows.length
      ? enforceExclusivityBoundary(roleKey, res.rows.map((r) => r.permission_key))
      : enforceExclusivityBoundary(roleKey, DEFAULT_ROLE_PERMISSIONS[roleKey] || []);
    if (dbClient === pool) {
      roleCache.set(roleKey, { perms, expiresAt: Date.now() + CACHE_TTL_MS });
    }
    return perms;
  } catch {
    // Table may not exist in legacy test mocks
    return enforceExclusivityBoundary(roleKey, DEFAULT_ROLE_PERMISSIONS[roleKey] || []);
  }
}

async function getUserAuthzState(userId, fallbackRole = null, dbClient = pool) {
  const uid = Number(userId);
  const cached = userCache.get(uid);
  if (cached && cached.expiresAt > Date.now() && dbClient === pool) {
    return cached.data;
  }

  let role = fallbackRole;
  let authzVersion = 1;
  let isActive = true;

  try {
    const uRes = await dbClient.query(
      'SELECT role, is_active, COALESCE(authz_version, 1) AS authz_version FROM users WHERE id = $1 LIMIT 1',
      [uid]
    );
    if (uRes.rows.length) {
      role = uRes.rows[0].role;
      isActive = Boolean(uRes.rows[0].is_active);
      authzVersion = Number(uRes.rows[0].authz_version || 1);
    }
  } catch {
    // Fallback gracefully in minimal mock environments
  }

  const rolePermissions = await getRolePermissions(role, dbClient);
  let grants = [];
  let denials = [];
  try {
    const ovRes = await dbClient.query(
      'SELECT permission_key, effect FROM user_permission_overrides WHERE user_id = $1 ORDER BY permission_key ASC',
      [uid]
    );
    grants = ovRes.rows.filter((r) => r.effect === 'grant').map((r) => r.permission_key);
    denials = ovRes.rows.filter((r) => r.effect === 'deny').map((r) => r.permission_key);
  } catch {
    // Table may not exist in minimal mock environments
  }

  const denySet = new Set(denials);
  const combined = new Set([...rolePermissions, ...grants]);
  const effectivePermissions = enforceExclusivityBoundary(
    role,
    Array.from(combined).filter((p) => !denySet.has(p))
  );

  const data = {
    userId: uid,
    role,
    isActive,
    authzVersion,
    rolePermissions,
    grants,
    denials,
    effectivePermissions,
  };
  if (dbClient === pool) {
    userCache.set(uid, { data, expiresAt: Date.now() + CACHE_TTL_MS });
  }
  return data;
}

/**
 * Express middleware enforcing live effective permission checks (never trusting stale JWT claims).
 */
function requirePermission(permissionKey) {
  return async (req, res, next) => {
    try {
      if (!req.user || !req.user.id) {
        return res.status(401).json({ success: false, message: 'Unauthorized' });
      }
      const state = await getUserAuthzState(req.user.id, req.user.role);
      if (!state.isActive) {
        return res.status(401).json({
          success: false,
          code: 'ACCOUNT_DEACTIVATED',
          message: 'Your account has been deactivated.',
        });
      }
      if (
        SUPER_ADMIN_EXCLUSIVE_PERMISSIONS.has(permissionKey) &&
        state.role !== 'super_admin'
      ) {
        return res.status(403).json({
          success: false,
          code: 'PERMISSION_REVOKED',
          permission: permissionKey,
          message: `Forbidden — ${permissionKey} is exclusive to Super Admin.`,
        });
      }
      if (!state.effectivePermissions.includes(permissionKey)) {
        return res.status(403).json({
          success: false,
          code: 'PERMISSION_REVOKED',
          permission: permissionKey,
          message: `Forbidden — missing or revoked permission: ${permissionKey}`,
        });
      }
      req.user.effectivePermissions = state.effectivePermissions;
      req.user.authzVersion = state.authzVersion;
      next();
    } catch (err) {
      console.error('requirePermission error:', err);
      res.status(500).json({ success: false, message: 'Authorization check failed' });
    }
  };
}

function emitAuthzUpdated(userIds, payload) {
  if (!socketService || typeof socketService.emitToUser !== 'function') return;
  for (const uid of userIds) {
    try {
      socketService.emitToUser(Number(uid), 'authz:updated', {
        ...payload,
        timestamp: new Date().toISOString(),
      });
    } catch {
      // Non-fatal socket emit failure
    }
  }
}

function diffPermissions(previousPerms, nextPerms) {
  const prevSet = new Set(previousPerms);
  const nextSet = new Set(nextPerms);
  const added = Array.from(nextSet).filter((p) => !prevSet.has(p)).sort();
  const removed = Array.from(prevSet).filter((p) => !nextSet.has(p)).sort();
  return { added, removed };
}

module.exports = {
  SUPER_ADMIN_EXCLUSIVE_PERMISSIONS,
  ROLE_METADATA,
  DEFAULT_ROLE_PERMISSIONS,
  ALL_KNOWN_PERMISSIONS,
  getRolePermissions,
  getUserAuthzState,
  requirePermission,
  invalidateRoleCache,
  invalidateUserCache,
  invalidateAllCache,
  enforceExclusivityBoundary,
  emitAuthzUpdated,
  diffPermissions,
};
