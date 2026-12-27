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

jest.mock('../src/services/billingService', () => ({
  createBillingItem: jest.fn().mockResolvedValue({}),
}));

const pool = require('../src/config/database');
const socketService = require('../src/services/socketService');
const encountersRoutes = require('../src/routes/encounters');
const admissionsRoutes = require('../src/routes/admissions');

const JWT_SECRET = process.env.JWT_SECRET || 'hms_test_jwt_secret';
const signToken = (payload) => jwt.sign(payload, JWT_SECRET, { expiresIn: '1h' });

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/encounters', encountersRoutes);
  app.use('/api/admissions', admissionsRoutes);
  return app;
}

describe('Notification Specificity & Admission/Ward Nurse Workflow', () => {
  const opdToken = signToken({ id: 51, role: 'opd_coordinator', email: 'opd@hospital.com' });
  const doctorToken = signToken({ id: 10, role: 'doctor', email: 'dr.desta@hospital.com' });
  const admissionToken = signToken({ id: 71, role: 'admission_officer', email: 'admission@hospital.com' });
  const wardNurseToken = signToken({ id: 81, role: 'ward_nurse', email: 'wardnurse@hospital.com' });

  const app = buildApp();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('notifies ONLY the assigned doctor (Dr. Desta) on OPD assignment, never other doctors', async () => {
    const mockClient = {
      query: jest.fn(async (sql) => {
        const s = String(sql).trim();
        if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
        if (s.includes('FROM patient_encounters')) {
          return { rows: [{ id: 501, patient_id: 42, encounter_number: 'ENC-501', status: 'WAITING_FOR_OPD_COORDINATOR' }] };
        }
        if (s.includes('FROM doctors WHERE id')) {
          return { rows: [{ id: 1, user_id: 10, first_name: 'Awoke', last_name: 'Desta', is_available: true, department_id: 2 }] };
        }
        if (s.includes('FROM departments WHERE id')) {
          return { rows: [{ id: 2, name: 'Internal Medicine' }] };
        }
        if (s.includes('FROM encounter_assignments')) return { rows: [] };
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    pool.connect.mockResolvedValue(mockClient);

    const insertedNotifs = [];
    pool.query.mockImplementation(async (sql, params) => {
      const s = String(sql);
      if (s.includes('FROM users WHERE id = $1')) {
        return { rows: [{ id: 51, role: 'opd_coordinator', email: 'opd@hospital.com', is_active: true }] };
      }
      if (s.includes('SELECT first_name, last_name FROM patients')) {
        return { rows: [{ first_name: 'Aster', last_name: 'Mulugeta' }] };
      }
      if (s.includes('INSERT INTO notifications')) {
        const row = { id: 901, user_id: params[0], patient_id: params[1], type: params[2], title: params[3], message: params[4] };
        insertedNotifs.push(row);
        return { rows: [row] };
      }
      return { rows: [] };
    });

    const res = await request(app)
      .post('/api/encounters/501/coordinator-assign')
      .set('Authorization', `Bearer ${opdToken}`)
      .send({ department_id: 2, doctor_id: 1 });

    expect(res.statusCode).toBe(200);
    // Only Dr. Desta (user_id 10) received a DB notification
    expect(insertedNotifs.map((n) => n.user_id)).toEqual([10]);
    expect(socketService.emitToUser).toHaveBeenCalledWith(10, 'patient:assigned', expect.objectContaining({ doctor_id: 1 }));
    // Other doctors were NOT broadcast to
    expect(socketService.broadcast).not.toHaveBeenCalledWith('patient:assigned', expect.anything());
    expect(socketService.emitToRole).not.toHaveBeenCalledWith('doctor', expect.anything(), expect.anything());
  });

  it('runs Doctor admission request -> Admission Officer bed assignment -> Ward Nurse arrival confirmation', async () => {
    const mockClient = {
      query: jest.fn(async (sql) => {
        const s = String(sql).trim();
        if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
        if (s.includes('SELECT id FROM doctors WHERE user_id')) return { rows: [{ id: 1 }] };
        if (s.includes('INSERT INTO admissions')) {
          return { rows: [{ id: 301, patient_id: 42, admitting_doctor_id: 1, status: 'requested', requested_ward: 'Medical Ward A' }] };
        }
        if (s.includes('FROM admissions WHERE id = $1 FOR UPDATE')) {
          return { rows: [{ id: 301, patient_id: 42, admitting_doctor_id: 1, status: 'bed_assigned', bed_id: 12 }] };
        }
        if (s.includes('FROM beds WHERE id = $1 FOR UPDATE')) {
          return { rows: [{ id: 12, ward: 'Medical Ward A', bed_number: 'A-104', status: 'available' }] };
        }
        if (s.includes('UPDATE beds SET status')) {
          return { rows: [{ id: 12, ward: 'Medical Ward A', bed_number: 'A-104' }] };
        }
        if (s.includes('UPDATE admissions')) {
          return { rows: [{ id: 301, patient_id: 42, bed_id: 12, status: 'bed_assigned' }] };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    pool.connect.mockResolvedValue(mockClient);

    const notifiedRolesTargets = [];
    pool.query.mockImplementation(async (sql, params) => {
      const s = String(sql);
      if (s.includes('FROM users WHERE id = $1')) {
        const uid = params[0];
        const role = uid === 10 ? 'doctor' : uid === 71 ? 'admission_officer' : 'ward_nurse';
        return { rows: [{ id: uid, role, is_active: true }] };
      }
      if (s.includes('SELECT first_name, last_name, user_id FROM patients')) {
        return { rows: [{ first_name: 'Abebe', last_name: 'Kebede', user_id: null }] };
      }
      if (s.includes('SELECT user_id FROM doctors WHERE id')) {
        return { rows: [{ user_id: 10 }] };
      }
      if (s.includes('FROM users') && s.includes('LOWER(role) = ANY')) {
        notifiedRolesTargets.push(...params[0]);
        return { rows: [{ id: 99, role: params[0][0] }] };
      }
      if (s.includes('INSERT INTO notifications')) {
        return { rows: [{ id: 1, user_id: params[0], title: params[3], message: params[4] }] };
      }
      return { rows: [] };
    });

    // 1. Doctor creates admission request -> notifies admission_officer
    const reqRes = await request(app)
      .post('/api/admissions')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ patient_id: 42, diagnosis: 'Severe Pneumonia', requested_ward: 'Medical Ward A', request_only: true });
    expect(reqRes.statusCode).toBe(201);

    // 2. Admission Officer assigns bed -> notifies ward_nurse
    const assignRes = await request(app)
      .put('/api/admissions/301/assign-bed')
      .set('Authorization', `Bearer ${admissionToken}`)
      .send({ bed_id: 12 });
    expect(assignRes.statusCode).toBe(200);

    // 3. Ward Nurse confirms arrival -> notifies admission_officer
    const arrivalRes = await request(app)
      .put('/api/admissions/301/confirm-arrival')
      .set('Authorization', `Bearer ${wardNurseToken}`)
      .send({});
    expect(arrivalRes.statusCode).toBe(200);

    await new Promise((r) => setTimeout(r, 30));
    expect(notifiedRolesTargets).toContain('admission_officer');
    expect(notifiedRolesTargets).toContain('ward_nurse');
  });
});
