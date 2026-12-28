const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../src/config/database', () => ({
  query: jest.fn(),
  connect: jest.fn(),
}));

jest.mock('../src/services/socketService', () => ({
  emitToUser: jest.fn(),
  emitToRole: jest.fn(),
  broadcast: jest.fn(),
}));

const pool = require('../src/config/database');
const socketService = require('../src/services/socketService');
const permService = require('../src/services/permissionService');
const { authenticate, requirePermission } = require('../src/middleware/auth');
const authRoutes = require('../src/routes/auth');
const superAdminRoutes = require('../src/routes/superAdminDashboard');

const JWT_SECRET = process.env.JWT_SECRET || 'hms_jwt_secret_alem_ketema_enat_2024_change_in_production';
const REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'hms_refresh_secret_alem_ketema_enat_2024_change_in_production';

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', superAdminRoutes);
  app.get('/api/protected-reports', authenticate, requirePermission('reports:view'), (req, res) => {
    res.json({ success: true, ok: true });
  });
  return app;
}

describe('Dynamic Permission Synchronization & Revocation', () => {
  const app = buildApp();

  // Stateful in-memory DB simulation
  let rolePerms;
  let userOverrides;
  let users;
  let auditRows;

  beforeEach(() => {
    jest.clearAllMocks();
    permService.invalidateAllCache();

    rolePerms = {
      super_admin: [...permService.DEFAULT_ROLE_PERMISSIONS.super_admin],
      hospital_manager: ['reports:view', 'admin:departments'],
      doctor: ['patients:view', 'prescriptions:create'],
    };
    userOverrides = new Map(); // userId -> [{ permission_key, effect }]
    users = new Map([
      [1, { id: 1, email: 'superadmin@hospital.com', role: 'super_admin', is_active: true, authz_version: 1 }],
      [38, { id: 38, email: 'manager1@hospital.com', role: 'hospital_manager', is_active: true, authz_version: 1 }],
      [39, { id: 39, email: 'manager2@hospital.com', role: 'hospital_manager', is_active: true, authz_version: 1 }],
      [10, { id: 10, email: 'doc@hospital.com', role: 'doctor', is_active: true, authz_version: 1 }],
    ]);
    auditRows = [];

    const handleSql = async (sql, params = []) => {
      const s = String(sql).trim();
      if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
      if (s.includes('SELECT role, is_active, COALESCE(authz_version, 1) AS authz_version FROM users WHERE id = $1')) {
        const u = users.get(Number(params[0]));
        return { rows: u ? [u] : [] };
      }
      if (s.includes('SELECT id, email, role FROM users WHERE id = $1 FOR UPDATE')) {
        const u = users.get(Number(params[0]));
        return { rows: u ? [u] : [] };
      }
      if (s.includes('SELECT * FROM users WHERE id = $1')) {
        const u = users.get(Number(params[0]));
        return { rows: u ? [u] : [] };
      }
      if (s.includes('SELECT permission_key FROM role_permissions WHERE role_key = $1')) {
        const list = rolePerms[params[0]] || [];
        return { rows: list.map((p) => ({ permission_key: p })) };
      }
      if (s.includes('DELETE FROM role_permissions WHERE role_key = $1')) {
        rolePerms[params[0]] = [];
        return { rows: [] };
      }
      if (s.includes('INSERT INTO role_permissions')) {
        if (!rolePerms[params[0]]) rolePerms[params[0]] = [];
        rolePerms[params[0]].push(params[1]);
        return { rows: [] };
      }
      if (s.includes('UPDATE users') && s.includes('authz_version = COALESCE(authz_version, 1) + 1') && s.includes('WHERE role = $1')) {
        const affected = [];
        for (const u of users.values()) {
          if (u.role === params[0]) {
            u.authz_version += 1;
            affected.push({ id: u.id });
          }
        }
        return { rows: affected };
      }
      if (s.includes('UPDATE users SET authz_version = COALESCE(authz_version, 1) + 1') && s.includes('WHERE id = $1')) {
        const u = users.get(Number(params[0]));
        if (u) u.authz_version += 1;
        return { rows: u ? [u] : [] };
      }
      if (s.includes('SELECT permission_key, effect FROM user_permission_overrides WHERE user_id = $1')) {
        return { rows: userOverrides.get(Number(params[0])) || [] };
      }
      if (s.includes('DELETE FROM user_permission_overrides WHERE user_id = $1')) {
        userOverrides.set(Number(params[0]), []);
        return { rows: [] };
      }
      if (s.includes('INSERT INTO user_permission_overrides')) {
        const effect = s.includes("'grant'") ? 'grant' : 'deny';
        const list = userOverrides.get(Number(params[0])) || [];
        list.push({ permission_key: params[1], effect });
        userOverrides.set(Number(params[0]), list);
        return { rows: [] };
      }
      if (s.includes('INSERT INTO permission_change_audit')) {
        auditRows.push({
          actor_user_id: params[0],
          scope: s.includes("'role'") ? 'role' : 'user',
          target_role: params[1],
          previous_permissions: JSON.parse(params[3]),
          new_permissions: JSON.parse(params[4]),
          added_permissions: JSON.parse(params[5]),
          removed_permissions: JSON.parse(params[6]),
          reason: params[7],
        });
        return { rows: [{ id: auditRows.length }] };
      }
      if (s.includes('INSERT INTO audit_logs')) return { rows: [] };
      if (s.includes('FROM permission_change_audit pca')) {
        return { rows: auditRows };
      }
      return { rows: [] };
    };

    pool.query.mockImplementation(handleSql);
    pool.connect.mockResolvedValue({ query: handleSql, release: jest.fn() });
  });

  const signToken = (id, role, authzVersion = 1) =>
    jwt.sign({ id, role, authzVersion }, JWT_SECRET, { expiresIn: '1h' });

  test('1, 2, 3, 4, 8, 10: removing & adding role permissions updates all role users, rejects stale JWTs, enforces backend revocation, emits socket updates, and writes immutable audit', async () => {
    const saTok = signToken(1, 'super_admin', 1);
    const md1OldTok = signToken(38, 'hospital_manager', 1);

    // Before revocation: Medical Director has reports:view
    const beforeRes = await request(app)
      .get('/api/protected-reports')
      .set('Authorization', `Bearer ${md1OldTok}`);
    expect(beforeRes.statusCode).toBe(200);

    // Super Admin revokes reports:view and adds beds:view on hospital_manager
    const updRes = await request(app)
      .put('/api/admin/roles/hospital_manager/permissions')
      .set('Authorization', `Bearer ${saTok}`)
      .send({ permissions: ['admin:departments', 'beds:view'], reason: 'Quarterly audit reduction' });

    expect(updRes.statusCode).toBe(200);
    expect(updRes.body.data.affectedUserCount).toBe(2);
    expect(updRes.body.data.removedPermissions).toEqual(['reports:view']);
    expect(updRes.body.data.addedPermissions).toEqual(['beds:view']);

    // Real-time Socket.IO event sent to BOTH affected users (38 & 39)
    expect(socketService.emitToUser).toHaveBeenCalledWith(38, 'authz:updated', expect.objectContaining({ scope: 'role', roleKey: 'hospital_manager' }));
    expect(socketService.emitToUser).toHaveBeenCalledWith(39, 'authz:updated', expect.objectContaining({ scope: 'role', roleKey: 'hospital_manager' }));

    // Audit record captured exact diff and reason
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0].previous_permissions).toEqual(['admin:departments', 'reports:view']);
    expect(auditRows[0].new_permissions).toEqual(['admin:departments', 'beds:view']);
    expect(auditRows[0].removed_permissions).toEqual(['reports:view']);
    expect(auditRows[0].added_permissions).toEqual(['beds:view']);
    expect(auditRows[0].reason).toBe('Quarterly audit reduction');

    // Old JWT (authzVersion 1 < live 2) is immediately rejected as stale
    const staleRes = await request(app)
      .get('/api/protected-reports')
      .set('Authorization', `Bearer ${md1OldTok}`);
    expect(staleRes.statusCode).toBe(401);
    expect(staleRes.body.code).toBe('AUTHZ_VERSION_STALE');

    // Even with a refreshed JWT (authzVersion 2), revoked permission is DENIED (403 PERMISSION_REVOKED)
    const md1NewTok = signToken(38, 'hospital_manager', 2);
    const revokedRes = await request(app)
      .get('/api/protected-reports')
      .set('Authorization', `Bearer ${md1NewTok}`);
    expect(revokedRes.statusCode).toBe(403);
    expect(revokedRes.body.code).toBe('PERMISSION_REVOKED');
  });

  test('5: refresh token reissues JWT with latest authzVersion and fresh effective permissions', async () => {
    users.get(38).authz_version = 4;
    const refreshTok = jwt.sign({ id: 38, authzVersion: 1 }, REFRESH_SECRET, { expiresIn: '7d' });

    const res = await request(app)
      .post('/api/auth/refresh')
      .send({ refreshToken: refreshTok });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.authzVersion).toBe(4);
    expect(res.body.data.permissions).toEqual(['admin:departments', 'reports:view']);
    const decoded = jwt.verify(res.body.data.token, JWT_SECRET);
    expect(decoded.authzVersion).toBe(4);
  });

  test('6: individual grants & denials follow (Role + Grants - Denials) and block Super Admin exclusive escalation', async () => {
    const saTok = signToken(1, 'super_admin', 1);

    // Block granting Super Admin exclusive permission to doctor
    const escRes = await request(app)
      .put('/api/admin/users/10/permissions')
      .set('Authorization', `Bearer ${saTok}`)
      .send({ grants: ['audit:view'], denials: [], reason: 'Attempted escalation' });
    expect(escRes.statusCode).toBe(403);
    expect(escRes.body.code).toBe('PRIVILEGE_ESCALATION_BLOCKED');

    // Valid grant (reports:view) & denial (prescriptions:create) on doctor 10
    const ovRes = await request(app)
      .put('/api/admin/users/10/permissions')
      .set('Authorization', `Bearer ${saTok}`)
      .send({ grants: ['reports:view'], denials: ['prescriptions:create'], reason: 'Temporary rotation' });
    expect(ovRes.statusCode).toBe(200);
    expect(ovRes.body.data.effectivePermissions).toEqual(['patients:view', 'reports:view']);

    // Doctor 10 with updated token can now access reports:view via individual grant
    const docNewTok = signToken(10, 'doctor', 2);
    const okRes = await request(app)
      .get('/api/protected-reports')
      .set('Authorization', `Bearer ${docNewTok}`);
    expect(okRes.statusCode).toBe(200);
  });

  test('blocks Super Admin privilege escalation on role update and prevents self-lockout', async () => {
    const saTok = signToken(1, 'super_admin', 1);

    const escRole = await request(app)
      .put('/api/admin/roles/hospital_manager/permissions')
      .set('Authorization', `Bearer ${saTok}`)
      .send({ permissions: ['admin:users'], reason: 'Invalid grant' });
    expect(escRole.statusCode).toBe(403);
    expect(escRole.body.code).toBe('PRIVILEGE_ESCALATION_BLOCKED');

    const lockout = await request(app)
      .put('/api/admin/roles/super_admin/permissions')
      .set('Authorization', `Bearer ${saTok}`)
      .send({ permissions: ['reports:view'], reason: 'Remove own admin:roles' });
    expect(lockout.statusCode).toBe(400);
  });
});
