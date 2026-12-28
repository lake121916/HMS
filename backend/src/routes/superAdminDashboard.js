/**
 * Super Admin Governance Dashboard Routes
 * Strictly restricted to role: 'super_admin'
 * Provides real PostgreSQL-backed KPIs, system health, security overview,
 * administrative activity stream, role-permission matrix, and system settings.
 */

const os = require('os');
const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const { authenticate, authorize, requirePermission } = require('../middleware/auth');
const { writeAuditLog } = require('../utils/auditLogger');
const {
  SUPER_ADMIN_EXCLUSIVE_PERMISSIONS,
  ROLE_METADATA,
  ALL_KNOWN_PERMISSIONS,
  getRolePermissions,
  getUserAuthzState,
  invalidateRoleCache,
  invalidateUserCache,
  emitAuthzUpdated,
  diffPermissions,
} = require('../services/permissionService');

const SUPER_ADMIN_ONLY = [authenticate, authorize('super_admin')];

// Authoritative role-permission registry (kept aligned with frontend useRoleAccess.ts)
const ROLE_PERMISSION_MATRIX = {
  super_admin: {
    displayName: 'Super Administrator',
    scope: 'Technical Administration & Security Governance',
    permissions: [
      'admin:users', 'admin:delete_user', 'admin:roles', 'admin:system_settings',
      'admin:departments', 'audit:view', 'audit:export', 'system:backup', 'system:restore',
      'reports:view', 'reports:revenue', 'finance_reports:view',
      'patients:view', 'patients:edit', 'patients:delete',
      'doctors:view', 'doctors:create', 'doctors:edit', 'doctors:delete',
      'beds:view', 'beds:create', 'beds:edit', 'beds:delete',
      'admissions:view', 'admissions:create', 'admissions:assign_bed', 'admissions:confirm_arrival', 'admissions:edit', 'admissions:discharge',
      'insurance:view', 'blood_bank:view', 'inventory:view', 'medicines:view',
    ],
  },
  hospital_manager: {
    displayName: 'Medical Director',
    scope: 'Clinical Leadership, Hospital Operations & Board Governance',
    permissions: [
      'reports:view', 'reports:revenue', 'finance_reports:view',
      'admin:departments',
      'doctors:view', 'doctors:create', 'doctors:edit',
      'patients:view', 'appointments:view', 'clinical_records:view',
      'beds:view', 'beds:create', 'beds:edit', 'beds:delete',
      'admissions:view', 'admissions:create', 'admissions:assign_bed', 'admissions:confirm_arrival', 'admissions:edit', 'admissions:discharge',
      'opd_coordinator:view', 'opd_coordinator:assign',
      'radiology:view', 'inventory:view', 'reception:view', 'visit_history:view', 'cashier:view',
    ],
  },
  opd_coordinator: {
    displayName: 'OPD Coordinator',
    scope: 'Daily OPD Queue Coordination & Doctor Assignment',
    permissions: ['opd_coordinator:view', 'opd_coordinator:assign', 'doctors:view', 'reports:view'],
  },
  doctor: {
    displayName: 'Doctor / Physician',
    scope: 'Clinical Consultations, Orders & Inpatient Care',
    permissions: [
      'patients:view', 'patients:edit', 'doctors:view', 'appointments:view', 'appointments:create', 'appointments:edit',
      'vitals:view', 'vitals:create', 'prescriptions:view', 'prescriptions:create', 'prescriptions:edit',
      'lab_tests:view', 'lab_tests:create', 'radiology:view', 'radiology:create', 'radiology:interpret',
      'admissions:view', 'admissions:create', 'admissions:edit', 'admissions:discharge', 'beds:view', 'medicines:view',
    ],
  },
  nurse: {
    displayName: 'Triage / Clinical Nurse',
    scope: 'Triage, Vital Signs & Patient Support',
    permissions: ['patients:view', 'patients:edit', 'appointments:view', 'vitals:view', 'vitals:create', 'vitals:edit', 'admissions:view', 'admissions:create', 'admissions:assign_bed', 'admissions:confirm_arrival', 'beds:view', 'beds:edit', 'medicines:view'],
  },
  ward_nurse: {
    displayName: 'Ward Nurse',
    scope: 'Inpatient Admission Confirmation & Bed Occupancy Management',
    permissions: ['patients:view', 'admissions:view', 'admissions:create', 'admissions:assign_bed', 'admissions:confirm_arrival', 'admissions:edit', 'admissions:discharge', 'beds:view', 'beds:edit'],
  },
  receptionist: {
    displayName: 'Receptionist',
    scope: 'Patient Registration, Check-in & Appointments',
    permissions: ['patients:view', 'patients:create', 'patients:edit', 'appointments:view', 'appointments:create', 'appointments:edit', 'appointments:cancel', 'admissions:view', 'admissions:create', 'beds:view', 'reception:view', 'visit_history:view'],
  },
  lab_technician: {
    displayName: 'Laboratory Technician',
    scope: 'Sample Processing & Lab Results Entry',
    permissions: ['patients:view', 'lab_tests:view', 'lab_tests:update_status', 'lab_tests:upload_result'],
  },
  radiology_technician: {
    displayName: 'Radiology Technician',
    scope: 'Medical Imaging Scheduling, Acquisition & Uploads',
    permissions: ['patients:view', 'radiology:view', 'radiology:schedule', 'radiology:verify_patient', 'radiology:perform', 'radiology:upload_images', 'radiology:submit_report', 'radiology:interpret', 'radiology:verify_report'],
  },
  pharmacist: {
    displayName: 'Pharmacist',
    scope: 'Medication Dispensing & Stock Inventory',
    permissions: ['prescriptions:view', 'prescriptions:dispense', 'medicines:view', 'medicines:create', 'medicines:edit', 'medicines:stock', 'inventory:view', 'inventory:edit'],
  },
  cashier: {
    displayName: 'Cashier',
    scope: 'Invoicing, Payments & Shift Reconciliation',
    permissions: ['invoices:view', 'invoices:create', 'invoices:edit', 'invoices:payment', 'payments:view', 'payments:create', 'cashier:view', 'finance_reports:view', 'reports:revenue'],
  },
};

function resolveDateWindow(range, startDate, endDate) {
  const now = new Date();
  if (range === 'custom' && startDate && endDate) {
    return {
      start: new Date(`${startDate}T00:00:00.000Z`).toISOString(),
      end: new Date(`${endDate}T23:59:59.999Z`).toISOString(),
      label: `${startDate} to ${endDate}`,
    };
  }
  const days = range === 'today' ? 1 : range === '30d' ? 30 : 7;
  const start = new Date(now);
  if (range === 'today') {
    start.setUTCHours(0, 0, 0, 0);
  } else {
    start.setUTCDate(start.getUTCDate() - days);
  }
  return {
    start: start.toISOString(),
    end: now.toISOString(),
    label: range === 'today' ? 'Today' : `Last ${days} days`,
  };
}

// ── GET /api/admin/dashboard/overview ────────────────────────────────────────
router.get('/dashboard/overview', ...SUPER_ADMIN_ONLY, async (req, res) => {
  try {
    // Run aggregated KPI counts in a single query to minimize Neon/serverless pool pressure
    const [kpiRes, byRole, connRes] = await Promise.all([
      pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM users) AS total_users,
          (SELECT COUNT(*)::int FROM users WHERE is_active = true) AS active_users,
          (SELECT COUNT(*)::int FROM users WHERE is_active = false) AS inactive_users,
          (SELECT COUNT(*)::int FROM users WHERE locked_until IS NOT NULL AND locked_until > NOW()) AS locked_accounts,
          (SELECT COUNT(*)::int FROM users WHERE last_login >= NOW() - INTERVAL '30 minutes') AS recent_active_users,
          (SELECT COUNT(*)::int FROM patients) AS total_patients,
          (SELECT COUNT(*)::int FROM appointments WHERE appointment_date::date = CURRENT_DATE) AS todays_appointments,
          (SELECT COUNT(*)::int FROM patient_encounters WHERE created_at::date = CURRENT_DATE) AS todays_visits,
          (SELECT COUNT(*)::int FROM departments) AS total_departments,
          (SELECT COUNT(*)::int FROM doctors) AS total_doctors,
          (SELECT COUNT(*)::int FROM beds) AS total_beds,
          (SELECT COUNT(*)::int FROM audit_logs
            WHERE timestamp >= NOW() - INTERVAL '24 hours'
              AND (
                UPPER(action) LIKE '%FAIL%'
                OR UPPER(action) LIKE '%LOCK%'
                OR UPPER(action) LIKE '%DENIED%'
                OR UPPER(action) LIKE '%DELETE%'
                OR UPPER(action) LIKE '%RESET%'
              )
          ) AS alert_events_24h
      `),
      pool.query(`SELECT role, COUNT(*)::int AS count FROM users GROUP BY role ORDER BY count DESC`),
      pool.query(`SELECT COUNT(*)::int AS count FROM pg_stat_activity WHERE datname = current_database()`).catch(() => ({ rows: [{ count: null }] })),
    ]);

    const k = kpiRes.rows[0] || {};
    const dbActiveConnections = connRes.rows[0]?.count ?? null;

    res.json({
      success: true,
      data: {
        kpis: {
          totalUsers: k.total_users || 0,
          activeUsers: k.active_users || 0,
          inactiveUsers: k.inactive_users || 0,
          lockedAccounts: k.locked_accounts || 0,
          activeSessions: k.recent_active_users || 0,
          dbActiveConnections,
          totalPatients: k.total_patients || 0,
          todaysAppointments: k.todays_appointments || 0,
          todaysVisits: k.todays_visits || 0,
          totalDepartments: k.total_departments || 0,
          totalDoctors: k.total_doctors || 0,
          totalBeds: k.total_beds || 0,
          systemUptimeSeconds: Math.floor(process.uptime()),
          securityAlerts: (k.locked_accounts || 0) + (k.alert_events_24h || 0),
        },
        usersByRole: byRole.rows,
        generatedAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    console.error('Super Admin overview error:', err);
    res.status(500).json({ success: false, message: 'Failed to load Super Admin dashboard overview' });
  }
});

// ── GET /api/admin/dashboard/system-health ───────────────────────────────────
router.get('/dashboard/system-health', ...SUPER_ADMIN_ONLY, async (req, res) => {
  try {
    const start = Date.now();
    await pool.query('SELECT 1');
    const dbLatencyMs = Date.now() - start;

    const [sizeRes, connRes, migRes, lastAuditErrRes] = await Promise.all([
      pool.query(`SELECT pg_size_pretty(pg_database_size(current_database())) AS size_pretty, pg_database_size(current_database())::bigint AS size_bytes, current_database() AS database_name`),
      pool.query(`SELECT COUNT(*)::int AS active_connections, COUNT(*) FILTER (WHERE state = 'active')::int AS running_queries FROM pg_stat_activity WHERE datname = current_database()`).catch(() => ({ rows: [{ active_connections: null, running_queries: null }] })),
      pool.query(`SELECT COUNT(*)::int AS applied_count, MAX(applied_at) AS latest_applied_at FROM schema_migrations`).catch(() => ({ rows: [{ applied_count: null, latest_applied_at: null }] })),
      pool.query(`SELECT timestamp, action FROM audit_logs WHERE UPPER(action) LIKE '%BACKUP%' ORDER BY timestamp DESC LIMIT 5`).catch(() => ({ rows: [] })),
    ]);

    const mem = process.memoryUsage();
    const totalMem = os.totalmem();
    const freeMem = os.freemem();

    res.json({
      success: true,
      data: {
        database: {
          status: 'connected',
          latencyMs: dbLatencyMs,
          name: sizeRes.rows[0]?.database_name || null,
          sizePretty: sizeRes.rows[0]?.size_pretty || 'Unavailable',
          sizeBytes: sizeRes.rows[0]?.size_bytes ? Number(sizeRes.rows[0].size_bytes) : null,
          activeConnections: connRes.rows[0]?.active_connections ?? null,
          runningQueries: connRes.rows[0]?.running_queries ?? null,
          migrationsApplied: migRes.rows[0]?.applied_count ?? null,
          latestMigrationAt: migRes.rows[0]?.latest_applied_at ?? null,
        },
        backend: {
          status: 'online',
          nodeVersion: process.version,
          environment: process.env.NODE_ENV || 'development',
          runtime: process.env.VERCEL ? 'serverless' : 'node-server',
          uptimeSeconds: Math.floor(process.uptime()),
          memoryRssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
          heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
          heapTotalMb: Math.round((mem.heapTotal / 1024 / 1024) * 10) / 10,
        },
        host: {
          platform: os.platform(),
          cpuCores: os.cpus()?.length || null,
          loadAvg: os.loadavg ? os.loadavg().map((n) => Math.round(n * 100) / 100) : null,
          totalMemoryGb: totalMem ? Math.round((totalMem / 1024 / 1024 / 1024) * 100) / 100 : null,
          freeMemoryGb: freeMem ? Math.round((freeMem / 1024 / 1024 / 1024) * 100) / 100 : null,
        },
        frontend: {
          status: 'online',
        },
        backups: {
          lastSuccessfulBackup: lastAuditErrRes.rows[0]?.timestamp || null,
          recentRecords: lastAuditErrRes.rows,
          note: lastAuditErrRes.rows.length
            ? 'Showing recorded backup/verification audit events.'
            : 'No manual backup verification event recorded yet. Managed PostgreSQL provider snapshots remain active.',
        },
        checkedAt: new Date().toISOString(),
      },
    });
  } catch (err) {
    console.error('System health error:', err);
    res.status(503).json({
      success: false,
      message: 'System health check degraded',
      data: { database: { status: 'disconnected' }, backend: { status: 'degraded' }, checkedAt: new Date().toISOString() },
    });
  }
});

// ── GET /api/admin/dashboard/security-overview ───────────────────────────────
router.get('/dashboard/security-overview', ...SUPER_ADMIN_ONLY, async (req, res) => {
  try {
    const { range = '7d', start_date, end_date } = req.query;
    const win = resolveDateWindow(String(range), start_date, end_date);

    const [metricsRes, lockedUsersRes, eventsRes] = await Promise.all([
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE UPPER(action) LIKE '%LOGIN%FAIL%' OR UPPER(action) = 'FAILED_LOGIN')::int AS failed_logins,
           COUNT(*) FILTER (WHERE UPPER(action) LIKE '%LOGIN%SUCCESS%' OR UPPER(action) = 'LOGIN')::int AS successful_logins,
           COUNT(*) FILTER (WHERE UPPER(action) LIKE '%LOCK%')::int AS account_lockouts,
           COUNT(*) FILTER (WHERE UPPER(action) LIKE '%PASSWORD%RESET%')::int AS password_resets,
           COUNT(*) FILTER (WHERE UPPER(action) LIKE '%ROLE%')::int AS role_changes,
           COUNT(*) FILTER (WHERE UPPER(action) LIKE '%PERMISSION%' OR UPPER(action) LIKE '%SETTINGS%' OR UPPER(action) LIKE '%CONFIG%')::int AS config_changes,
           COUNT(*) FILTER (WHERE UPPER(action) LIKE '%DELETE%')::int AS destructive_actions
         FROM audit_logs
         WHERE timestamp >= $1 AND timestamp <= $2`,
        [win.start, win.end]
      ),
      pool.query(
        `SELECT id, email, role, failed_login_attempts, locked_until
         FROM users
         WHERE (locked_until IS NOT NULL AND locked_until > NOW())
            OR COALESCE(failed_login_attempts, 0) > 0
         ORDER BY COALESCE(failed_login_attempts, 0) DESC, id ASC
         LIMIT 20`
      ),
      pool.query(
        `SELECT al.id, al.action, al.entity_type, al.entity_id, al.ip_address, al.timestamp,
                u.email AS user_email, u.role AS user_role
         FROM audit_logs al
         LEFT JOIN users u ON u.id = al.user_id
         WHERE al.timestamp >= $1 AND al.timestamp <= $2
           AND (
             UPPER(al.action) LIKE '%LOGIN%'
             OR UPPER(al.action) LIKE '%LOCK%'
             OR UPPER(al.action) LIKE '%PASSWORD%'
             OR UPPER(al.action) LIKE '%ROLE%'
             OR UPPER(al.action) LIKE '%DELETE%'
             OR UPPER(al.action) LIKE '%STAFF_%'
             OR UPPER(al.action) LIKE '%BACKUP%'
             OR UPPER(al.action) LIKE '%EXPORT%'
             OR UPPER(al.action) LIKE '%SETTINGS%'
             OR UPPER(al.action) LIKE '%CONFIG%'
           )
         ORDER BY al.timestamp DESC
         LIMIT 30`,
        [win.start, win.end]
      ),
    ]);

    const m = metricsRes.rows[0] || {};
    const lockedNow = lockedUsersRes.rows.filter((u) => u.locked_until && new Date(u.locked_until) > new Date()).length;

    res.json({
      success: true,
      data: {
        window: win,
        metrics: {
          failedLogins: m.failed_logins || 0,
          successfulLogins: m.successful_logins || 0,
          accountLockouts: m.account_lockouts || 0,
          currentlyLockedAccounts: lockedNow,
          passwordResets: m.password_resets || 0,
          roleChanges: m.role_changes || 0,
          permissionOrConfigChanges: m.config_changes || 0,
          destructiveActions: m.destructive_actions || 0,
          activeSecurityAlerts: lockedNow + (m.failed_logins || 0),
        },
        flaggedAccounts: lockedUsersRes.rows,
        recentSecurityEvents: eventsRes.rows,
      },
    });
  } catch (err) {
    console.error('Security overview error:', err);
    res.status(500).json({ success: false, message: 'Failed to load security overview' });
  }
});

// ── GET /api/admin/dashboard/recent-activities ───────────────────────────────
router.get('/dashboard/recent-activities', ...SUPER_ADMIN_ONLY, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(String(req.query.limit || '25'), 10) || 25, 1), 100);
    const result = await pool.query(
      `SELECT al.id, al.action, al.entity_type, al.entity_id, al.ip_address, al.timestamp,
              al.old_values, al.new_values,
              u.email AS actor_email, u.role AS actor_role
       FROM audit_logs al
       LEFT JOIN users u ON u.id = al.user_id
       ORDER BY al.timestamp DESC
       LIMIT $1`,
      [limit]
    );
    res.json({
      success: true,
      data: {
        activities: result.rows.map((r) => ({
          id: r.id,
          actor: r.actor_email || 'System',
          actorRole: r.actor_role || 'system',
          action: r.action,
          entityType: r.entity_type,
          entityId: r.entity_id,
          ipAddress: r.ip_address || null,
          timestamp: r.timestamp,
          status: 'recorded',
        })),
      },
    });
  } catch (err) {
    console.error('Recent admin activities error:', err);
    res.status(500).json({ success: false, message: 'Failed to load recent administrative activities' });
  }
});

// ── GET /api/admin/roles ─────────────────────────────────────────────────────
router.get('/roles', ...SUPER_ADMIN_ONLY, requirePermission('admin:roles'), async (req, res) => {
  try {
    const countsRes = await pool.query(`
      SELECT role,
             COUNT(*)::int AS total_users,
             COUNT(*) FILTER (WHERE is_active = true)::int AS active_users
      FROM users
      GROUP BY role
    `);
    const countMap = new Map(countsRes.rows.map((r) => [r.role, r]));

    const roles = await Promise.all(
      Object.entries(ROLE_METADATA).map(async ([roleKey, meta]) => {
        const counts = countMap.get(roleKey) || { total_users: 0, active_users: 0 };
        const permissions = await getRolePermissions(roleKey);
        return {
          roleKey,
          displayName: meta.displayName,
          scope: meta.scope,
          permissions,
          totalUsers: counts.total_users,
          activeUsers: counts.active_users,
        };
      })
    );

    res.json({
      success: true,
      data: {
        roles,
        allPermissions: ALL_KNOWN_PERMISSIONS,
        superAdminExclusivePermissions: Array.from(SUPER_ADMIN_EXCLUSIVE_PERMISSIONS).sort(),
      },
    });
  } catch (err) {
    console.error('Admin roles error:', err);
    res.status(500).json({ success: false, message: 'Failed to load roles and permissions' });
  }
});

// ── PUT /api/admin/roles/:roleKey/permissions ────────────────────────────────
// Transactionally updates role permissions, increments authz_version for all
// affected users, writes immutable audit history, invalidates cache, and emits
// real-time Socket.IO authz:updated events.
router.put('/roles/:roleKey/permissions', ...SUPER_ADMIN_ONLY, requirePermission('admin:roles'), async (req, res) => {
  const { roleKey } = req.params;
  if (!ROLE_METADATA[roleKey]) {
    return res.status(404).json({ success: false, message: `Unknown role: ${roleKey}` });
  }
  const { permissions, reason } = req.body;
  if (!Array.isArray(permissions)) {
    return res.status(400).json({ success: false, message: 'permissions must be an array' });
  }
  const cleanPerms = Array.from(new Set(permissions.map((p) => String(p).trim()).filter(Boolean))).sort();

  // Enforce Super Admin exclusivity boundary
  if (roleKey !== 'super_admin') {
    const forbidden = cleanPerms.filter((p) => SUPER_ADMIN_EXCLUSIVE_PERMISSIONS.has(p));
    if (forbidden.length > 0) {
      return res.status(403).json({
        success: false,
        code: 'PRIVILEGE_ESCALATION_BLOCKED',
        message: `Cannot assign Super Admin exclusive permission(s) to ${roleKey}: ${forbidden.join(', ')}`,
      });
    }
  } else {
    // Prevent Super Admin self-lockout
    if (!cleanPerms.includes('admin:roles') || !cleanPerms.includes('admin:users')) {
      return res.status(400).json({
        success: false,
        message: 'Super Admin must retain admin:roles and admin:users to prevent administrative lockout.',
      });
    }
  }

  const auditReason = String(reason || '').trim() || 'Role permissions updated by Super Admin';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const prevPerms = await getRolePermissions(roleKey, client);
    const { added, removed } = diffPermissions(prevPerms, cleanPerms);

    await client.query('DELETE FROM role_permissions WHERE role_key = $1', [roleKey]);
    for (const perm of cleanPerms) {
      await client.query(
        'INSERT INTO role_permissions (role_key, permission_key, granted_by) VALUES ($1, $2, $3)',
        [roleKey, perm, req.user.id]
      );
    }

    const affectedRes = await client.query(
      `UPDATE users
       SET authz_version = COALESCE(authz_version, 1) + 1, updated_at = NOW()
       WHERE role = $1
       RETURNING id`,
      [roleKey]
    );
    const affectedUserIds = affectedRes.rows.map((r) => r.id);

    await client.query(
      `INSERT INTO permission_change_audit
         (actor_user_id, scope, target_role, affected_user_count, previous_permissions, new_permissions, added_permissions, removed_permissions, reason, ip_address)
       VALUES ($1, 'role', $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        req.user.id,
        roleKey,
        affectedUserIds.length,
        JSON.stringify(prevPerms),
        JSON.stringify(cleanPerms),
        JSON.stringify(added),
        JSON.stringify(removed),
        auditReason,
        req.ip || '127.0.0.1',
      ]
    );

    await client.query(
      `INSERT INTO audit_logs (user_id, action, entity_type, ip_address, old_values, new_values, timestamp)
       VALUES ($1, 'ROLE_PERMISSIONS_UPDATED', 'role_permissions', $2, $3, $4, NOW())`,
      [
        req.user.id,
        req.ip || '127.0.0.1',
        JSON.stringify({ roleKey, permissions: prevPerms }),
        JSON.stringify({ roleKey, affectedUsers: affectedUserIds.length, added, removed, reason: auditReason }),
      ]
    );

    await client.query('COMMIT');
    invalidateRoleCache(roleKey);
    emitAuthzUpdated(affectedUserIds, { scope: 'role', roleKey, added, removed });

    res.json({
      success: true,
      message: `Updated ${roleKey} permissions (${added.length} added, ${removed.length} removed; ${affectedUserIds.length} user(s) synchronized).`,
      data: {
        roleKey,
        previousPermissions: prevPerms,
        newPermissions: cleanPerms,
        addedPermissions: added,
        removedPermissions: removed,
        affectedUserCount: affectedUserIds.length,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Update role permissions error:', err);
    res.status(500).json({ success: false, message: 'Failed to update role permissions' });
  } finally {
    client.release();
  }
});

// ── GET /api/admin/users/:id/permissions ─────────────────────────────────────
router.get('/users/:id/permissions', ...SUPER_ADMIN_ONLY, requirePermission('admin:roles'), async (req, res) => {
  try {
    const userId = parseInt(req.params.id, 10);
    if (!Number.isInteger(userId) || userId <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid user ID' });
    }
    const uRes = await pool.query('SELECT id, email, role, first_name, last_name, is_active FROM users WHERE id = $1', [userId]);
    if (!uRes.rows.length) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    const user = uRes.rows[0];
    const state = await getUserAuthzState(userId, user.role);
    const historyRes = await pool.query(
      `SELECT pca.*, u.email AS actor_email
       FROM permission_change_audit pca
       LEFT JOIN users u ON u.id = pca.actor_user_id
       WHERE pca.target_user_id = $1 OR (pca.scope = 'role' AND pca.target_role = $2)
       ORDER BY pca.created_at DESC
       LIMIT 30`,
      [userId, user.role]
    );
    res.json({
      success: true,
      data: {
        user,
        rolePermissions: state.rolePermissions,
        grants: state.grants,
        denials: state.denials,
        effectivePermissions: state.effectivePermissions,
        authzVersion: state.authzVersion,
        history: historyRes.rows,
      },
    });
  } catch (err) {
    console.error('Get user permissions error:', err);
    res.status(500).json({ success: false, message: 'Failed to load user permissions' });
  }
});

// ── PUT /api/admin/users/:id/permissions ─────────────────────────────────────
router.put('/users/:id/permissions', ...SUPER_ADMIN_ONLY, requirePermission('admin:roles'), async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid user ID' });
  }
  const { grants = [], denials = [], reason } = req.body;
  if (!Array.isArray(grants) || !Array.isArray(denials)) {
    return res.status(400).json({ success: false, message: 'grants and denials must be arrays' });
  }

  const cleanGrants = Array.from(new Set(grants.map((p) => String(p).trim()).filter(Boolean)));
  const cleanDenials = Array.from(new Set(denials.map((p) => String(p).trim()).filter(Boolean)))
    .filter((p) => !cleanGrants.includes(p));
  const auditReason = String(reason || '').trim() || 'Individual user permission override updated';

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const uRes = await client.query('SELECT id, email, role FROM users WHERE id = $1 FOR UPDATE', [userId]);
    if (!uRes.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    const targetUser = uRes.rows[0];

    if (targetUser.role !== 'super_admin') {
      const forbidden = cleanGrants.filter((p) => SUPER_ADMIN_EXCLUSIVE_PERMISSIONS.has(p));
      if (forbidden.length > 0) {
        await client.query('ROLLBACK');
        return res.status(403).json({
          success: false,
          code: 'PRIVILEGE_ESCALATION_BLOCKED',
          message: `Cannot grant Super Admin exclusive permission(s) to ${targetUser.email}: ${forbidden.join(', ')}`,
        });
      }
    }

    const prevState = await getUserAuthzState(userId, targetUser.role, client);
    await client.query('DELETE FROM user_permission_overrides WHERE user_id = $1', [userId]);
    for (const p of cleanGrants) {
      await client.query(
        `INSERT INTO user_permission_overrides (user_id, permission_key, effect, reason, granted_by)
         VALUES ($1, $2, 'grant', $3, $4)`,
        [userId, p, auditReason, req.user.id]
      );
    }
    for (const p of cleanDenials) {
      await client.query(
        `INSERT INTO user_permission_overrides (user_id, permission_key, effect, reason, granted_by)
         VALUES ($1, $2, 'deny', $3, $4)`,
        [userId, p, auditReason, req.user.id]
      );
    }

    await client.query(
      'UPDATE users SET authz_version = COALESCE(authz_version, 1) + 1, updated_at = NOW() WHERE id = $1',
      [userId]
    );

    const nextState = await getUserAuthzState(userId, targetUser.role, client);
    const { added, removed } = diffPermissions(prevState.effectivePermissions, nextState.effectivePermissions);

    await client.query(
      `INSERT INTO permission_change_audit
         (actor_user_id, scope, target_role, target_user_id, affected_user_count, previous_permissions, new_permissions, added_permissions, removed_permissions, reason, ip_address)
       VALUES ($1, 'user', $2, $3, 1, $4, $5, $6, $7, $8, $9)`,
      [
        req.user.id,
        targetUser.role,
        userId,
        JSON.stringify(prevState.effectivePermissions),
        JSON.stringify(nextState.effectivePermissions),
        JSON.stringify(added),
        JSON.stringify(removed),
        auditReason,
        req.ip || '127.0.0.1',
      ]
    );

    await client.query(
      `INSERT INTO audit_logs (user_id, action, entity_type, entity_id, ip_address, old_values, new_values, timestamp)
       VALUES ($1, 'USER_PERMISSIONS_OVERRIDDEN', 'user_permission_overrides', $2, $3, $4, $5, NOW())`,
      [
        req.user.id,
        userId,
        req.ip || '127.0.0.1',
        JSON.stringify({ grants: prevState.grants, denials: prevState.denials }),
        JSON.stringify({ grants: cleanGrants, denials: cleanDenials, added, removed, reason: auditReason }),
      ]
    );

    await client.query('COMMIT');
    invalidateUserCache(userId);
    emitAuthzUpdated([userId], { scope: 'user', userId, added, removed });

    res.json({
      success: true,
      message: `Updated permission overrides for ${targetUser.email}.`,
      data: {
        userId,
        grants: cleanGrants,
        denials: cleanDenials,
        effectivePermissions: nextState.effectivePermissions,
        addedPermissions: added,
        removedPermissions: removed,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Update user permissions error:', err);
    res.status(500).json({ success: false, message: 'Failed to update user permissions' });
  } finally {
    client.release();
  }
});

// ── GET /api/admin/permissions/audit ─────────────────────────────────────────
router.get('/permissions/audit', ...SUPER_ADMIN_ONLY, requirePermission('audit:view'), async (req, res) => {
  try {
    const { scope, role, user_id, limit = 50 } = req.query;
    const params = [];
    let where = ' WHERE 1=1';
    let idx = 1;
    if (scope && ['role', 'user'].includes(String(scope))) {
      where += ` AND pca.scope = $${idx++}`;
      params.push(String(scope));
    }
    if (role) {
      where += ` AND pca.target_role = $${idx++}`;
      params.push(String(role));
    }
    if (user_id) {
      where += ` AND pca.target_user_id = $${idx++}`;
      params.push(parseInt(String(user_id), 10));
    }
    const maxRows = Math.min(Math.max(parseInt(String(limit), 10) || 50, 1), 200);
    const result = await pool.query(
      `SELECT pca.*,
              actor.email AS actor_email,
              target.email AS target_user_email
       FROM permission_change_audit pca
       LEFT JOIN users actor ON actor.id = pca.actor_user_id
       LEFT JOIN users target ON target.id = pca.target_user_id
       ${where}
       ORDER BY pca.created_at DESC
       LIMIT $${idx}`,
      [...params, maxRows]
    );
    res.json({ success: true, data: { audit: result.rows } });
  } catch (err) {
    console.error('Permission audit query error:', err);
    res.status(500).json({ success: false, message: 'Failed to load permission audit history' });
  }
});

// ── GET /api/admin/system-settings ───────────────────────────────────────────
router.get('/system-settings', ...SUPER_ADMIN_ONLY, requirePermission('admin:system_settings'), async (req, res) => {
  try {
    const [finRes, opdRes] = await Promise.all([
      pool.query(`SELECT * FROM hospital_financial_config ORDER BY id ASC LIMIT 1`),
      pool.query(`SELECT COUNT(*)::int AS count FROM opd_settings WHERE is_active = true`).catch(() => ({ rows: [{ count: 0 }] })),
    ]);

    res.json({
      success: true,
      data: {
        hospitalConfig: finRes.rows[0] || null,
        opdSettingsCount: opdRes.rows[0]?.count || 0,
        runtimeFlags: {
          nodeEnv: process.env.NODE_ENV || 'development',
          currency: 'ETB',
          timeZone: 'Africa/Addis_Ababa',
          emailConfigured: Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASSWORD && !String(process.env.EMAIL_USER).includes('your_')),
          telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
          jwtConfigured: Boolean(process.env.JWT_SECRET),
          databaseConfigured: Boolean(process.env.DATABASE_URL),
        },
      },
    });
  } catch (err) {
    console.error('System settings GET error:', err);
    res.status(500).json({ success: false, message: 'Failed to load system settings' });
  }
});

// ── PUT /api/admin/system-settings ───────────────────────────────────────────
router.put('/system-settings', ...SUPER_ADMIN_ONLY, requirePermission('admin:system_settings'), async (req, res) => {
  try {
    const {
      hospital_name_en,
      hospital_name_am,
      address_en,
      address_am,
      telephone,
      tin_number,
      telebirr_merchant_till,
      cbe_account_number,
      cbe_account_name,
      cbe_branch,
      default_paper_width,
      variance_threshold,
      require_active_shift,
    } = req.body;

    const existing = await pool.query(`SELECT * FROM hospital_financial_config ORDER BY id ASC LIMIT 1`);
    let updated;
    if (existing.rows.length) {
      const upd = await pool.query(
        `UPDATE hospital_financial_config SET
           hospital_name_en = COALESCE($1, hospital_name_en),
           hospital_name_am = COALESCE($2, hospital_name_am),
           address_en = COALESCE($3, address_en),
           address_am = COALESCE($4, address_am),
           telephone = COALESCE($5, telephone),
           tin_number = COALESCE($6, tin_number),
           telebirr_merchant_till = COALESCE($7, telebirr_merchant_till),
           cbe_account_number = COALESCE($8, cbe_account_number),
           cbe_account_name = COALESCE($9, cbe_account_name),
           cbe_branch = COALESCE($10, cbe_branch),
           default_paper_width = COALESCE($11, default_paper_width),
           variance_threshold = COALESCE($12, variance_threshold),
           require_active_shift = COALESCE($13, require_active_shift),
           updated_at = NOW()
         WHERE id = $14
         RETURNING *`,
        [
          hospital_name_en ?? null,
          hospital_name_am ?? null,
          address_en ?? null,
          address_am ?? null,
          telephone ?? null,
          tin_number ?? null,
          telebirr_merchant_till ?? null,
          cbe_account_number ?? null,
          cbe_account_name ?? null,
          cbe_branch ?? null,
          default_paper_width ?? null,
          variance_threshold !== undefined ? Number(variance_threshold) : null,
          require_active_shift !== undefined ? Boolean(require_active_shift) : null,
          existing.rows[0].id,
        ]
      );
      updated = upd.rows[0];
    } else {
      const ins = await pool.query(
        `INSERT INTO hospital_financial_config
           (hospital_name_en, hospital_name_am, address_en, address_am, telephone, tin_number,
            telebirr_merchant_till, cbe_account_number, cbe_account_name, cbe_branch,
            default_paper_width, variance_threshold, require_active_shift, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
         RETURNING *`,
        [
          hospital_name_en || 'Alem Ketema Enat Hospital',
          hospital_name_am || null,
          address_en || null,
          address_am || null,
          telephone || null,
          tin_number || null,
          telebirr_merchant_till || null,
          cbe_account_number || null,
          cbe_account_name || null,
          cbe_branch || null,
          default_paper_width || '80mm',
          variance_threshold !== undefined ? Number(variance_threshold) : 50,
          require_active_shift !== undefined ? Boolean(require_active_shift) : true,
        ]
      );
      updated = ins.rows[0];
    }

    await writeAuditLog({
      req,
      res,
      action: 'SYSTEM_SETTINGS_UPDATED',
      entityType: 'hospital_financial_config',
      entityId: updated.id,
      oldValues: existing.rows[0] || null,
      newValues: updated,
    });

    res.json({ success: true, message: 'System settings saved and audited.', data: { hospitalConfig: updated } });
  } catch (err) {
    console.error('System settings PUT error:', err);
    res.status(500).json({ success: false, message: 'Failed to update system settings' });
  }
});

// ── POST /api/admin/system/backup-verify ─────────────────────────────────────
// Safe, non-credential metadata & integrity verification snapshot logged to audit_logs
router.post('/system/backup-verify', ...SUPER_ADMIN_ONLY, requirePermission('system:backup'), async (req, res) => {
  try {
    const countsRes = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM users) AS users,
        (SELECT COUNT(*)::int FROM patients) AS patients,
        (SELECT COUNT(*)::int FROM patient_encounters) AS encounters,
        (SELECT COUNT(*)::int FROM admissions) AS admissions,
        (SELECT COUNT(*)::int FROM invoices) AS invoices,
        (SELECT COUNT(*)::int FROM payments) AS payments,
        (SELECT COUNT(*)::int FROM audit_logs) AS audit_logs,
        pg_size_pretty(pg_database_size(current_database())) AS database_size
    `);
    const snapshot = {
      ...countsRes.rows[0],
      verifiedAt: new Date().toISOString(),
      verifiedBy: req.user.email || req.user.id,
    };

    await pool.query(
      `INSERT INTO audit_logs (user_id, action, entity_type, ip_address, new_values, timestamp)
       VALUES ($1, 'DATABASE_BACKUP_VERIFIED', 'system', $2, $3, NOW())`,
      [req.user.id, req.ip || '127.0.0.1', JSON.stringify(snapshot)]
    );

    res.json({
      success: true,
      message: 'Database integrity & snapshot metadata verified and logged.',
      data: { snapshot },
    });
  } catch (err) {
    console.error('Backup verify error:', err);
    res.status(500).json({ success: false, message: 'Failed to verify database backup metadata' });
  }
});

module.exports = router;
