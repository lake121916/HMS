const request = require('supertest');
const jwt = require('jsonwebtoken');

const mockClient = {
  query: jest.fn(),
  release: jest.fn()
};

jest.mock('../src/config/database', () => ({
  query: jest.fn().mockResolvedValue({ rows: [{ count: 1 }] }),
  connect: jest.fn().mockResolvedValue(mockClient),
  on: jest.fn()
}));

jest.mock('../src/services/billingService', () => ({
  getOrCreateInvoice: jest.fn().mockResolvedValue({ id: 301, total_amount: 50, status: 'pending' }),
  createBillingItem: jest.fn().mockResolvedValue({ id: 302 }),
  billConsultation: jest.fn().mockResolvedValue({ id: 303 }),
  getEncounterBilling: jest.fn().mockResolvedValue({ invoice: { id: 301 }, items: [] })
}));

jest.mock('../src/services/socketService', () => ({
  init: jest.fn(),
  broadcast: jest.fn(),
  emitToUser: jest.fn()
}));

jest.mock('../src/services/notificationService', () => ({
  notifyDoctorPatientAssigned: jest.fn().mockResolvedValue([]),
  notifyRoles: jest.fn().mockResolvedValue([]),
  notifyUsers: jest.fn().mockResolvedValue([]),
  notifyPatientUser: jest.fn().mockResolvedValue([]),
  resolvePatientSummary: jest.fn().mockResolvedValue({ id: 42, name: 'Abebe Bikila', mrn: 'PAT-0042' })
}));

const app = require('../src/server');
const pool = require('../src/config/database');

const JWT_SECRET = process.env.JWT_SECRET || 'secret';
const tokenFor = (role, id = 201) =>
  jwt.sign({ id, email: `${role}@hospital.com`, role }, JWT_SECRET, { expiresIn: '1h' });

describe('Emergency Patient Registration Workflow', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockReset();
    mockClient.query.mockReset();
    pool.connect.mockResolvedValue(mockClient);
    pool.query.mockResolvedValue({ rows: [] });
    mockClient.query.mockResolvedValue({ rows: [] });
  });

  test('1. Existing patient emergency check-in routes directly to waiting_for_triage with deferred billing', async () => {
    const receptionistToken = tokenFor('receptionist', 201);

    mockClient.query.mockImplementation((sql) => {
      const text = String(sql);
      if (text.includes('FROM patients WHERE id = $1')) {
        return Promise.resolve({
          rows: [{ id: 42, first_name: 'Abebe', last_name: 'Bikila', gender: 'male', status: 'active' }]
        });
      }
      if (text.includes('FROM patient_qr_identities')) {
        return Promise.resolve({
          rows: [{ id: 9, patient_id: 42, token: 'tok', status: 'active' }]
        });
      }
      if (text.includes('INSERT INTO patient_encounters')) {
        return Promise.resolve({
          rows: [{ id: 801, patient_id: 42, encounter_type: 'emergency', status: 'waiting_for_triage', billing_status: 'deferred' }]
        });
      }
      if (text.includes('INSERT INTO invoices')) {
        return Promise.resolve({
          rows: [{ id: 901, patient_id: 42, status: 'deferred', total_amount: 50 }]
        });
      }
      if (text.includes('INSERT INTO emergency_alerts')) {
        return Promise.resolve({
          rows: [{ id: 501, encounter_id: 801, priority: 'emergency', status: 'active' }]
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const res = await request(app)
      .post('/api/patients/emergency-register')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        mode: 'existing',
        existing_patient_id: 42,
        chief_complaint: 'Acute trauma collapse'
      });

    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.mode).toBe('existing');
    expect(res.body.data.encounter.status).toBe('waiting_for_triage');
    expect(res.body.data.encounter.billing_status).toBe('deferred');
    expect(res.body.data.invoice.status).toBe('deferred');
  });

  test('2. Identified minimal emergency registration accepts partial info without DOB or last name', async () => {
    const receptionistToken = tokenFor('receptionist', 201);

    mockClient.query.mockImplementation((sql) => {
      const text = String(sql);
      if (text.includes('INSERT INTO users')) {
        return Promise.resolve({ rows: [{ id: 77 }] });
      }
      if (text.includes('INSERT INTO patients')) {
        return Promise.resolve({
          rows: [{
            id: 88,
            first_name: 'Hanna',
            last_name: 'Patient',
            estimated_age: 29,
            gender: 'female',
            phone: '0911223344',
            registration_incomplete: true,
            is_unidentified: false
          }]
        });
      }
      if (text.includes('FROM patients WHERE id = $1')) {
        return Promise.resolve({
          rows: [{ id: 88, first_name: 'Hanna', last_name: 'Patient', registration_incomplete: true }]
        });
      }
      if (text.includes('INSERT INTO patient_qr_identities')) {
        return Promise.resolve({
          rows: [{ id: 12, patient_id: 88, status: 'active', token: 'tok-88' }]
        });
      }
      if (text.includes('INSERT INTO patient_encounters')) {
        return Promise.resolve({
          rows: [{ id: 802, patient_id: 88, encounter_type: 'emergency', status: 'waiting_for_triage', billing_status: 'deferred' }]
        });
      }
      if (text.includes('INSERT INTO invoices')) {
        return Promise.resolve({
          rows: [{ id: 902, patient_id: 88, status: 'deferred', total_amount: 50 }]
        });
      }
      if (text.includes('INSERT INTO emergency_alerts')) {
        return Promise.resolve({
          rows: [{ id: 502, encounter_id: 802, priority: 'emergency', status: 'active' }]
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const res = await request(app)
      .post('/api/patients/emergency-register')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        mode: 'identified',
        first_name: 'Hanna',
        estimated_age: 29,
        gender: 'female',
        phone: '0911223344',
        chief_complaint: 'Severe asthmatic attack'
      });

    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.patient.registration_incomplete).toBe(true);
    expect(res.body.data.encounter.status).toBe('waiting_for_triage');
    expect(res.body.data.invoice.status).toBe('deferred');
  });

  test('3. Unidentified/unconscious emergency patient assigns UNIDENTIFIED-001 ID and enters emergency triage immediately', async () => {
    const receptionistToken = tokenFor('receptionist', 201);

    mockClient.query.mockImplementation((sql) => {
      const text = String(sql);
      if (text.includes('AS max_num')) {
        return Promise.resolve({ rows: [{ max_num: 0 }] });
      }
      if (text.includes('AS seq_val')) {
        return Promise.resolve({ rows: [{ seq_val: 1 }] });
      }
      if (text.includes('INSERT INTO users')) {
        return Promise.resolve({ rows: [{ id: 78 }] });
      }
      if (text.includes('INSERT INTO patients')) {
        return Promise.resolve({
          rows: [{
            id: 89,
            first_name: 'Unidentified',
            last_name: 'UNIDENTIFIED-001',
            gender: 'unknown',
            is_unidentified: true,
            temporary_mrn: 'UNIDENTIFIED-001',
            registration_incomplete: true
          }]
        });
      }
      if (text.includes('FROM patients WHERE id = $1')) {
        return Promise.resolve({
          rows: [{ id: 89, first_name: 'Unidentified', last_name: 'UNIDENTIFIED-001', temporary_mrn: 'UNIDENTIFIED-001', is_unidentified: true }]
        });
      }
      if (text.includes('INSERT INTO patient_qr_identities')) {
        return Promise.resolve({
          rows: [{ id: 13, patient_id: 89, status: 'active', token: 'tok2' }]
        });
      }
      if (text.includes('INSERT INTO patient_encounters')) {
        return Promise.resolve({
          rows: [{ id: 803, patient_id: 89, encounter_type: 'emergency', status: 'waiting_for_triage', billing_status: 'deferred' }]
        });
      }
      if (text.includes('INSERT INTO invoices')) {
        return Promise.resolve({
          rows: [{ id: 903, patient_id: 89, status: 'deferred', total_amount: 50 }]
        });
      }
      if (text.includes('INSERT INTO emergency_alerts')) {
        return Promise.resolve({
          rows: [{ id: 503, encounter_id: 803, priority: 'emergency', status: 'active' }]
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const res = await request(app)
      .post('/api/patients/emergency-register')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        mode: 'unidentified',
        gender: 'unknown',
        chief_complaint: 'Unconscious RTA trauma'
      });

    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.tempMrn).toBe('UNIDENTIFIED-001');
    expect(res.body.data.patient.is_unidentified).toBe(true);
    expect(res.body.data.encounter.status).toBe('waiting_for_triage');
  });

  test('4. POST /api/encounters with encounter_type emergency skips Cashier gate directly into WAITING_FOR_TRIAGE', async () => {
    const receptionistToken = tokenFor('receptionist', 201);

    mockClient.query.mockImplementation((sql) => {
      const text = String(sql);
      if (text.includes('FROM patients WHERE id = $1')) {
        return Promise.resolve({ rows: [{ id: 42, first_name: 'Abebe', last_name: 'Bikila' }] });
      }
      if (text.includes('INSERT INTO patient_encounters')) {
        return Promise.resolve({
          rows: [{ id: 810, patient_id: 42, encounter_type: 'emergency', status: 'WAITING_FOR_TRIAGE', billing_status: 'deferred' }]
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const res = await request(app)
      .post('/api/encounters')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        patient_id: 42,
        encounter_type: 'emergency',
        chief_complaint: 'Acute respiratory distress'
      });

    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.encounter.status).toBe('WAITING_FOR_TRIAGE');
    expect(res.body.data.invoice.status).toBe('deferred');
  });

  test('5. Temporary emergency record links to permanent patient preserving encounters & enforces RBAC', async () => {
    const cashierToken = tokenFor('cashier', 301);
    const forbiddenRes = await request(app)
      .post('/api/patients/89/link-permanent')
      .set('Authorization', `Bearer ${cashierToken}`)
      .send({ permanent_patient_id: 42 });
    expect(forbiddenRes.statusCode).toBe(403);

    const receptionistToken = tokenFor('receptionist', 201);
    mockClient.query.mockImplementation((sql) => {
      const text = String(sql);
      if (text.includes('SELECT * FROM patients WHERE id = ANY')) {
        return Promise.resolve({
          rows: [
            { id: 42, first_name: 'Abebe', last_name: 'Bikila', status: 'active', is_unidentified: false },
            { id: 89, first_name: 'Unidentified', last_name: 'UNIDENTIFIED-001', status: 'active', is_unidentified: true, temporary_mrn: 'UNIDENTIFIED-001', registration_incomplete: true }
          ]
        });
      }
      if (text.includes('FROM patients WHERE id = $1')) {
        return Promise.resolve({
          rows: [{ id: 42, first_name: 'Abebe', last_name: 'Bikila', status: 'active' }]
        });
      }
      if (text.includes('UPDATE patient_encounters SET patient_id')) {
        return Promise.resolve({ rowCount: 1 });
      }
      if (text.includes('FROM patient_qr_identities')) {
        return Promise.resolve({ rows: [{ id: 19, patient_id: 42, token: 'perm-tok', status: 'active' }] });
      }
      if (text.includes('INSERT INTO patient_identity_links')) {
        return Promise.resolve({
          rows: [{ id: 5, temp_patient_id: 89, permanent_patient_id: 42, temporary_mrn: 'UNIDENTIFIED-001' }]
        });
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    });

    const linkRes = await request(app)
      .post('/api/patients/89/link-permanent')
      .set('Authorization', `Bearer ${receptionistToken}`)
      .send({
        permanent_patient_id: 42,
        reason: 'National ID verified after emergency stabilization'
      });

    expect(linkRes.statusCode).toBe(200);
    expect(linkRes.body.success).toBe(true);
    expect(linkRes.body.data.permanentPatient.mrn).toBe('PAT-0042');
    expect(linkRes.body.data.temporaryMrn).toBe('UNIDENTIFIED-001');
    expect(linkRes.body.data.transferredRecords.patient_encounters).toBe(1);
  });
});
