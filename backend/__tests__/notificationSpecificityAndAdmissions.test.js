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
  billConsultation: jest.fn().mockResolvedValue({}),
}));

const pool = require('../src/config/database');
const socketService = require('../src/services/socketService');
const encountersRoutes = require('../src/routes/encounters');
const admissionsRoutes = require('../src/routes/admissions');
const bedsRoutes = require('../src/routes/beds');

const JWT_SECRET = process.env.JWT_SECRET || 'hms_test_jwt_secret';
const signToken = (payload) => jwt.sign(payload, JWT_SECRET, { expiresIn: '1h' });

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/encounters', encountersRoutes);
  app.use('/api/admissions', admissionsRoutes);
  app.use('/api/beds', bedsRoutes);
  return app;
}

describe('Notification Specificity & Admission/Ward Nurse Workflow', () => {
  const opdToken = signToken({ id: 51, role: 'opd_coordinator', email: 'opd@hospital.com' });
  const doctorToken = signToken({ id: 10, role: 'doctor', email: 'dr.desta@hospital.com' });
  const nurseToken = signToken({ id: 81, role: 'nurse', email: 'nurse@hospital.com' });
  const managerToken = signToken({ id: 38, role: 'hospital_manager', email: 'manager@hospital.com' });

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

  it('runs simplified Doctor admission request -> Ward Nurse bed assignment & confirmation -> Bed available notification', async () => {
    const mockClient = {
      query: jest.fn(async (sql) => {
        const s = String(sql).trim();
        if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
        if (s.includes('FROM patients WHERE id = $1 FOR UPDATE')) {
          return { rows: [{ id: 42, first_name: 'Abebe', last_name: 'Kebede' }] };
        }
        if (s.includes('FROM admissions a') && s.includes('LEFT JOIN beds b') && s.includes('IN (\'requested\', \'bed_assigned\', \'admitted\')')) {
          return { rows: [] };
        }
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
    const notifiedUserIds = [];
    pool.query.mockImplementation(async (sql, params) => {
      const s = String(sql);
      if (s.includes('FROM users WHERE id = $1')) {
        const uid = params[0];
        const role = uid === 10 ? 'doctor' : 'nurse';
        return { rows: [{ id: uid, role, is_active: true }] };
      }
      if (s.includes('SELECT first_name, last_name, user_id FROM patients')) {
        return { rows: [{ first_name: 'Abebe', last_name: 'Kebede', user_id: null }] };
      }
      if (s.includes('SELECT user_id FROM doctors WHERE id')) {
        return { rows: [{ user_id: 10 }] };
      }
      if (s.includes('FROM admissions a') && s.includes("a.status = 'requested'")) {
        return {
          rows: [{
            id: 301,
            patient_id: 42,
            admitting_doctor_id: 5,
            requested_by: 10,
            requested_ward: 'Medical Ward A',
            requested_bed_type: 'general',
            priority: 'routine',
            doctor_user_id: 10,
          }]
        };
      }
      if (s.includes('SELECT status, ward, bed_number FROM beds WHERE id = $1')) {
        return { rows: [{ status: 'cleaning', ward: 'Medical Ward A', bed_number: 'A-12' }] };
      }
      if (s.includes('UPDATE beds SET') && s.includes('RETURNING *')) {
        return { rows: [{ id: 12, ward: 'Medical Ward A', bed_number: 'A-12', bed_type: 'general', status: 'available' }] };
      }
      if (s.includes('FROM users') && s.includes('LOWER(role) = ANY')) {
        notifiedRolesTargets.push(...params[0]);
        return { rows: [{ id: 99, role: params[0][0] }] };
      }
      if (s.includes('INSERT INTO notifications')) {
        notifiedUserIds.push(params[0]);
        return { rows: [{ id: 1, user_id: params[0], title: params[3], message: params[4] }] };
      }
      return { rows: [] };
    });

    // 1. Doctor creates admission request -> notifies ward_nurse directly (no admission_officer)
    const reqRes = await request(app)
      .post('/api/admissions')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ patient_id: 42, diagnosis: 'Severe Pneumonia', requested_ward: 'Medical Ward A', request_only: true });
    expect(reqRes.statusCode).toBe(201);

    // 2. Nurse assigns bed AND confirms admission immediately -> bed occupied
    const assignRes = await request(app)
      .put('/api/admissions/301/assign-bed')
      .set('Authorization', `Bearer ${nurseToken}`)
      .send({ bed_id: 12, confirm_now: true });
    expect(assignRes.statusCode).toBe(200);
    expect(assignRes.body.data.bed.status).toBe('occupied');

    // 3. Nurse cannot manage beds directly (403); Medical Director marks bed available -> notifies waiting requesting doctor (user 10)
    const nurseBedBlocked = await request(app)
      .put('/api/beds/12')
      .set('Authorization', `Bearer ${nurseToken}`)
      .send({ status: 'available' });
    expect(nurseBedBlocked.statusCode).toBe(403);

    const bedRes = await request(app)
      .put('/api/beds/12')
      .set('Authorization', `Bearer ${managerToken}`)
      .send({ status: 'available' });
    expect(bedRes.statusCode).toBe(200);

    await new Promise((r) => setTimeout(r, 40));
    expect(notifiedRolesTargets).toContain('nurse');
    expect(notifiedRolesTargets).not.toContain('ward_nurse');
    expect(notifiedRolesTargets).not.toContain('admission_officer');
    expect(notifiedUserIds).toContain(10);
  });

  it.each(['requested', 'bed_assigned', 'admitted'])(
    'blocks duplicate active inpatient admission when patient already has status "%s"',
    async (activeStatus) => {
      const mockClient = {
        query: jest.fn(async (sql) => {
          const s = String(sql).trim();
          if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
          if (s.includes('FROM patients WHERE id = $1 FOR UPDATE')) {
            return { rows: [{ id: 530, first_name: 'Abebe', last_name: 'Kebede' }] };
          }
          if (s.includes('FROM admissions a') && s.includes('IN (\'requested\', \'bed_assigned\', \'admitted\')')) {
            return {
              rows: [{
                id: 1,
                status: activeStatus,
                requested_ward: 'General Medical Ward',
                bed_id: activeStatus === 'requested' ? null : 1,
                bed_number: activeStatus === 'requested' ? null : 'G-101',
              }],
            };
          }
          return { rows: [] };
        }),
        release: jest.fn(),
      };
      pool.connect.mockResolvedValue(mockClient);
      pool.query.mockImplementation(async (sql) => {
        if (String(sql).includes('FROM users WHERE id = $1')) {
          return { rows: [{ id: 10, role: 'doctor', is_active: true }] };
        }
        return { rows: [] };
      });

      const res = await request(app)
        .post('/api/admissions')
        .set('Authorization', `Bearer ${doctorToken}`)
        .send({ patient_id: 530, diagnosis: 'Duplicate check', requested_ward: 'General Medical Ward', request_only: true });

      expect(res.statusCode).toBe(409);
      expect(res.body.code).toBe('DUPLICATE_ACTIVE_ADMISSION');
      expect(res.body.data.existingAdmission.id).toBe(1);
    }
  );

  it('allows a new admission when prior admissions are historical (discharged) and maps PG 23505 to 409', async () => {
    // 1. No active rows (only discharged historical rows exist in DB) -> succeeds 201
    let insertShouldThrow23505 = false;
    const mockClient = {
      query: jest.fn(async (sql) => {
        const s = String(sql).trim();
        if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
        if (s.includes('FROM patients WHERE id = $1 FOR UPDATE')) {
          return { rows: [{ id: 530, first_name: 'Abebe', last_name: 'Kebede' }] };
        }
        if (s.includes('FROM admissions a') && s.includes('IN (\'requested\', \'bed_assigned\', \'admitted\')')) {
          return { rows: [] };
        }
        if (s.includes('SELECT id FROM doctors WHERE user_id')) return { rows: [{ id: 1 }] };
        if (s.includes('INSERT INTO admissions')) {
          if (insertShouldThrow23505) {
            const err = new Error('duplicate key value violates unique constraint "idx_admissions_one_active_per_patient"');
            err.code = '23505';
            throw err;
          }
          return { rows: [{ id: 405, patient_id: 530, status: 'requested', requested_ward: 'Medical Ward B' }] };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    pool.connect.mockResolvedValue(mockClient);
    pool.query.mockImplementation(async (sql) => {
      if (String(sql).includes('FROM users WHERE id = $1')) {
        return { rows: [{ id: 10, role: 'doctor', is_active: true }] };
      }
      if (String(sql).includes('SELECT first_name, last_name, user_id FROM patients')) {
        return { rows: [{ first_name: 'Abebe', last_name: 'Kebede', user_id: null }] };
      }
      return { rows: [] };
    });

    const okRes = await request(app)
      .post('/api/admissions')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ patient_id: 530, diagnosis: 'Readmission after discharge', requested_ward: 'Medical Ward B', request_only: true });
    expect(okRes.statusCode).toBe(201);
    expect(okRes.body.data.admission.id).toBe(405);

    // 2. Concurrent race caught by partial unique index (PG 23505) -> 409 DUPLICATE_ACTIVE_ADMISSION
    insertShouldThrow23505 = true;
    const raceRes = await request(app)
      .post('/api/admissions')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ patient_id: 530, diagnosis: 'Concurrent race', requested_ward: 'Medical Ward B', request_only: true });
    expect(raceRes.statusCode).toBe(409);
    expect(raceRes.body.code).toBe('DUPLICATE_ACTIVE_ADMISSION');
  });

  it('blocks consultation finalization while patient has an active inpatient admission', async () => {
    const mockClient = {
      query: jest.fn(async (sql) => {
        const s = String(sql).trim();
        if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
        if (s.includes('FROM patient_encounters WHERE id = $1 FOR UPDATE')) {
          return { rows: [{ id: 210, patient_id: 530, status: 'IN_CONSULTATION', encounter_number: 'ENC-210' }] };
        }
        if (s.includes('FROM admissions a') && s.includes("IN ('requested', 'bed_assigned', 'admitted')")) {
          return {
            rows: [{
              id: 1,
              status: 'admitted',
              requested_ward: 'General Medical Ward',
              bed_id: 1,
              encounter_id: 210,
              ward: 'General Medical Ward',
              bed_number: 'G-101',
            }],
          };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    pool.connect.mockResolvedValue(mockClient);
    pool.query.mockImplementation(async (sql) => {
      if (String(sql).includes('FROM users WHERE id = $1')) {
        return { rows: [{ id: 10, role: 'doctor', is_active: true }] };
      }
      return { rows: [] };
    });

    const res = await request(app)
      .post('/api/encounters/210/complete-consultation')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ diagnosis: 'Pneumonia', consultation_notes: 'Trying to finalize while admitted' });

    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('ACTIVE_INPATIENT_ADMISSION');
    expect(res.body.message).toMatch(/remain In Progress/i);
  });

  it('saves progress notes as in_progress during admission, keeps consultation separate on discharge, and allows finalization after discharge', async () => {
    const executedSql = [];
    const mockClient = {
      query: jest.fn(async (sql) => {
        const s = String(sql).trim();
        executedSql.push(s);
        if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
        if (s.includes('FROM patient_encounters WHERE id = $1 FOR UPDATE')) {
          return { rows: [{ id: 210, patient_id: 530, status: 'IN_CONSULTATION', encounter_number: 'ENC-210' }] };
        }
        if (s.includes('SELECT id, status, doctor_id FROM doctor_consultations')) {
          return { rows: [{ id: 77, status: 'in_progress', doctor_id: 1 }] };
        }
        if (s.includes('SELECT id, status FROM doctor_consultations')) {
          return { rows: [{ id: 77, status: 'in_progress' }] };
        }
        if (s.includes('SELECT id FROM doctors WHERE user_id')) {
          return { rows: [{ id: 1 }] };
        }
        if (s.includes('INSERT INTO doctor_consultations') && s.includes("'in_progress'")) {
          return { rows: [{ id: 77, encounter_id: 210, patient_id: 530, status: 'in_progress', consultation_notes: 'Day 2 progress note' }] };
        }
        if (s.includes('INSERT INTO doctor_consultations') && s.includes("'completed'")) {
          return { rows: [{ id: 77, encounter_id: 210, patient_id: 530, status: 'completed', diagnosis: 'Recovered Pneumonia' }] };
        }
        if (s.includes('FROM admissions WHERE id = $1')) {
          return { rows: [{ id: 1, patient_id: 530, encounter_id: 210, bed_id: 1, admitting_doctor_id: 1, status: 'admitted' }] };
        }
        if (s.includes("UPDATE admissions SET status = 'discharged'")) {
          return { rows: [{ id: 1, patient_id: 530, encounter_id: 210, bed_id: 1, status: 'discharged' }] };
        }
        if (s.includes('FROM admissions a') && s.includes("IN ('requested', 'bed_assigned', 'admitted')")) {
          return { rows: [] };
        }
        if (s.includes('SELECT status FROM patient_encounters WHERE id = $1')) {
          return { rows: [{ status: 'IN_CONSULTATION' }] };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    pool.connect.mockResolvedValue(mockClient);
    pool.query.mockImplementation(async (sql, params) => {
      const s = String(sql);
      if (s.includes('FROM users WHERE id = $1')) {
        const uid = params[0];
        return { rows: [{ id: uid, role: uid === 10 ? 'doctor' : 'nurse', is_active: true }] };
      }
      if (s.includes('SELECT first_name, last_name, user_id FROM patients')) {
        return { rows: [{ first_name: 'Abebe', last_name: 'Kebede', user_id: null }] };
      }
      if (s.includes('SELECT user_id FROM doctors WHERE id')) {
        return { rows: [{ user_id: 10 }] };
      }
      return { rows: [] };
    });

    // 1. Save progress notes while admitted -> stays 'in_progress'
    const saveRes = await request(app)
      .post('/api/encounters/210/save-progress')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ consultation_notes: 'Day 2 progress note', diagnosis: 'Pneumonia' });
    expect(saveRes.statusCode).toBe(200);
    expect(saveRes.body.data.consultation_status).toBe('in_progress');

    // 2. Discharge patient -> MUST NOT auto-finalize doctor_consultations or patient_encounters
    executedSql.length = 0;
    const dischargeRes = await request(app)
      .put('/api/admissions/1/discharge')
      .set('Authorization', `Bearer ${nurseToken}`)
      .send({ discharge_summary: 'Stable on room air' });
    expect(dischargeRes.statusCode).toBe(200);
    expect(dischargeRes.body.data.admission.status).toBe('discharged');
    expect(executedSql.some((s) => s.includes('UPDATE doctor_consultations'))).toBe(false);
    expect(executedSql.some((s) => s.includes('UPDATE patient_encounters'))).toBe(false);

    // 3. After discharge (no active admission rows) -> doctor can finalize consultation
    const finalizeRes = await request(app)
      .post('/api/encounters/210/complete-consultation')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({ diagnosis: 'Recovered Pneumonia', consultation_notes: 'Final summary after discharge' });
    expect(finalizeRes.statusCode).toBe(200);
    expect(finalizeRes.body.data.consultation.status).toBe('completed');
  });

  it('keeps linked consultation in_progress and encounter IN_CONSULTATION when Ward Nurse confirms arrival', async () => {
    const executedSql = [];
    const mockClient = {
      query: jest.fn(async (sql) => {
        const s = String(sql).trim();
        executedSql.push(s);
        if (s === 'BEGIN' || s === 'COMMIT' || s === 'ROLLBACK') return { rows: [] };
        if (s.includes('FROM admissions WHERE id = $1 FOR UPDATE')) {
          return { rows: [{ id: 1, patient_id: 530, encounter_id: 210, bed_id: 1, admitting_doctor_id: 1, status: 'bed_assigned' }] };
        }
        if (s.includes('UPDATE beds SET status')) {
          return { rows: [{ id: 1, ward: 'General Medical Ward', bed_number: 'G-101' }] };
        }
        if (s.includes('UPDATE admissions')) {
          return { rows: [{ id: 1, patient_id: 530, encounter_id: 210, bed_id: 1, admitting_doctor_id: 1, status: 'admitted' }] };
        }
        if (s.includes('SELECT status FROM patient_encounters WHERE id = $1')) {
          return { rows: [{ status: 'WAITING_FOR_CONSULTATION' }] };
        }
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    pool.connect.mockResolvedValue(mockClient);
    pool.query.mockImplementation(async (sql, params) => {
      const s = String(sql);
      if (s.includes('FROM users WHERE id = $1')) {
        return { rows: [{ id: params[0], role: 'nurse', is_active: true }] };
      }
      if (s.includes('SELECT first_name, last_name, user_id FROM patients')) {
        return { rows: [{ first_name: 'Abebe', last_name: 'Kebede', user_id: null }] };
      }
      if (s.includes('SELECT user_id FROM doctors WHERE id')) {
        return { rows: [{ user_id: 10 }] };
      }
      return { rows: [] };
    });

    const res = await request(app)
      .put('/api/admissions/1/confirm-arrival')
      .set('Authorization', `Bearer ${nurseToken}`);

    expect(res.statusCode).toBe(200);
    expect(executedSql.some((s) => s.includes('INSERT INTO doctor_consultations') && s.includes("'in_progress'"))).toBe(true);
    expect(executedSql.some((s) => s.includes("UPDATE patient_encounters SET status = 'IN_CONSULTATION'"))).toBe(true);
  });
});
