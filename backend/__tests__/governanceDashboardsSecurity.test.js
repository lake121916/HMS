const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

jest.mock('../src/config/database', () => ({
  query: jest.fn(),
  connect: jest.fn(),
}));

const pool = require('../src/config/database');
const superAdminRoutes = require('../src/routes/superAdminDashboard');
const adminRoutes = require('../src/routes/admin');
const medicalDirectorRoutes = require('../src/routes/medicalDirector');
const pharmacyRoutes = require('../src/routes/pharmacy');
const authRoutes = require('../src/routes/auth');

const JWT_SECRET = process.env.JWT_SECRET || 'hms_jwt_secret_alem_ketema_enat_2024_change_in_production';
const sign = (id, role, email) => jwt.sign({ id, role, email }, JWT_SECRET, { expiresIn: '1h' });

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  app.use('/api/admin', superAdminRoutes);
  app.use('/api/admin', adminRoutes);
  app.use('/api/medical-director', medicalDirectorRoutes);
  app.use('/api/pharmacy', pharmacyRoutes);
  return app;
}

describe('Governance Dashboards RBAC & Security Separation', () => {
  const app = buildApp();
  const saTok = sign(1, 'super_admin', 'superadmin@hospital.com');
  const adminTok = sign(2, 'admin', 'admin@hospital.com');
  const mdTok = sign(38, 'hospital_manager', 'manager@hospital.com');
  const doctorTok = sign(10, 'doctor', 'doctor@hospital.com');
  const nurseTok = sign(20, 'nurse', 'nurse@hospital.com');
  const opdTok = sign(51, 'opd_coordinator', 'opd@hospital.com');

  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockImplementation(async (sql) => {
      const s = String(sql);
      if (s.includes('SELECT id, role, is_active, email FROM users WHERE id = $1')) {
        return { rows: [{ id: 1, role: 'super_admin', is_active: true, email: 'superadmin@hospital.com' }] };
      }
      if (s.includes('SELECT id, role FROM users WHERE id = $1')) {
        return { rows: [{ id: 1, role: 'super_admin' }] };
      }
      if (s.includes('SELECT COUNT(*) FROM') || s.includes('COUNT(*)::int')) {
        return { rows: [{ count: 5, total_users: 10, active_users: 8, inactive_users: 2, locked_accounts: 0, recent_active_users: 3, size_pretty: '25 MB', size_bytes: 26214400 }] };
      }
      return { rows: [] };
    });
  });

  test('1. Super Admin can access Super Admin dashboard endpoints', async () => {
    for (const url of [
      '/api/admin/dashboard/overview',
      '/api/admin/dashboard/system-health',
      '/api/admin/dashboard/security-overview?range=7d',
      '/api/admin/dashboard/recent-activities',
      '/api/admin/roles',
      '/api/admin/system-settings',
    ]) {
      const res = await request(app).get(url).set('Authorization', `Bearer ${saTok}`);
      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
    }
  });

  test('2. Medical Director (hospital_manager) can access Medical Director dashboard endpoints', async () => {
    for (const url of [
      '/api/medical-director/dashboard/overview',
      '/api/medical-director/dashboard/hospital-statistics',
      '/api/medical-director/dashboard/opd-statistics',
      '/api/medical-director/dashboard/admission-statistics',
      '/api/medical-director/dashboard/financial-statistics',
      '/api/medical-director/dashboard/department-performance',
      '/api/medical-director/dashboard/pending-approvals',
      '/api/medical-director/dashboard/subsystem-oversight',
    ]) {
      const res = await request(app).get(url).set('Authorization', `Bearer ${mdTok}`);
      expect(res.statusCode).toBe(200);
      expect(res.body.success).toBe(true);
    }
  });

  test('3 & 4 & 7 & 8. Medical Director cannot access Super Admin dashboard, audit logs, roles, system settings, or backup', async () => {
    const blockedGets = [
      '/api/admin/dashboard/overview',
      '/api/admin/dashboard/system-health',
      '/api/admin/dashboard/security-overview',
      '/api/admin/dashboard/recent-activities',
      '/api/admin/audit-logs',
      '/api/admin/audit-logs/export',
      '/api/admin/roles',
      '/api/admin/system-settings',
      '/api/admin/users',
    ];
    for (const url of blockedGets) {
      const res = await request(app).get(url).set('Authorization', `Bearer ${mdTok}`);
      expect(res.statusCode).toBe(403);
    }

    const putSettings = await request(app)
      .put('/api/admin/system-settings')
      .set('Authorization', `Bearer ${mdTok}`)
      .send({ variance_threshold: 999 });
    expect(putSettings.statusCode).toBe(403);

    const backupRes = await request(app)
      .post('/api/admin/system/backup-verify')
      .set('Authorization', `Bearer ${mdTok}`);
    expect(backupRes.statusCode).toBe(403);
  });

  test('5. Medical Director APIs reject unauthorized roles (including super_admin, doctor, nurse, opd_coordinator)', async () => {
    for (const tok of [saTok, doctorTok, nurseTok, opdTok]) {
      const res = await request(app)
        .get('/api/medical-director/dashboard/overview')
        .set('Authorization', `Bearer ${tok}`);
      expect(res.statusCode).toBe(403);
    }
  });

  test('6. Medical Director cannot delete users', async () => {
    const res = await request(app)
      .delete('/api/admin/users/5')
      .set('Authorization', `Bearer ${mdTok}`);
    expect(res.statusCode).toBe(403);
  });

  test('9. Medical Director cannot perform pharmacy dispensing', async () => {
    const res = await request(app)
      .post('/api/pharmacy/dispense')
      .set('Authorization', `Bearer ${mdTok}`)
      .send({ prescription_id: 1, quantity: 1 });
    expect(res.statusCode).toBe(403);
  });

  test('10. Unauthenticated requests are rejected with 401', async () => {
    const r1 = await request(app).get('/api/admin/dashboard/overview');
    const r2 = await request(app).get('/api/medical-director/dashboard/overview');
    expect(r1.statusCode).toBe(401);
    expect(r2.statusCode).toBe(401);
  });

  test('11. Public registration cannot create super_admin account (and admin cannot create super_admin)', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'hacker@test.com', password: 'Password123!', role: 'super_admin' });
    expect([400, 403, 404]).toContain(res.statusCode);

    const adminCreateSa = await request(app)
      .post('/api/admin/users')
      .set('Authorization', `Bearer ${adminTok}`)
      .send({ email: 'escalate@test.com', password: 'Password123!', role: 'super_admin' });
    expect(adminCreateSa.statusCode).toBe(403);
  });

  test('12. Lower-privilege admin cannot modify or reset super_admin account', async () => {
    const editRes = await request(app)
      .put('/api/admin/users/1')
      .set('Authorization', `Bearer ${adminTok}`)
      .send({ is_active: false });
    expect(editRes.statusCode).toBe(403);

    const resetRes = await request(app)
      .put('/api/admin/users/1/reset-password')
      .set('Authorization', `Bearer ${adminTok}`)
      .send({ newPassword: 'NewPassword123!' });
    expect(resetRes.statusCode).toBe(403);
  });
});
