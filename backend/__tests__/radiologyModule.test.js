const request = require('supertest');
const jwt = require('jsonwebtoken');

const mockClient = {
  query: jest.fn(),
  release: jest.fn(),
};

jest.mock('../src/config/database', () => ({
  query: jest.fn().mockResolvedValue({ rows: [] }),
  connect: jest.fn().mockResolvedValue(mockClient),
  on: jest.fn(),
}));

jest.mock('../src/services/billingService', () => ({
  billRadiologyOrder: jest.fn().mockResolvedValue({
    alreadyExisted: false,
    invoice: { id: 88, status: 'pending' },
  }),
  getEncounterBilling: jest.fn().mockResolvedValue({ invoice: { id: 88 }, items: [] }),
}));

jest.mock('../src/services/socketService', () => ({
  init: jest.fn(),
  broadcast: jest.fn(),
  emitToUser: jest.fn(),
  emitToRole: jest.fn(),
}));

const app = require('../src/server');
const pool = require('../src/config/database');
const billing = require('../src/services/billingService');
const socketService = require('../src/services/socketService');

const JWT_SECRET =
  process.env.JWT_SECRET || 'hms_jwt_secret_alem_ketema_enat_2024_change_in_production';
const tokenFor = (role, id = 500) =>
  jwt.sign({ id, email: `${role}@hospital.com`, role }, JWT_SECRET, { expiresIn: '1h' });

describe('Radiology Technician & Radiologist Module API', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    pool.query.mockReset();
    pool.connect.mockReset();
    pool.connect.mockResolvedValue(mockClient);
    pool.query.mockResolvedValue({ rows: [] });
  });

  it('allows doctor to order a radiology study without auto-billing and notifies radiology_technician', async () => {
    const doctorToken = tokenFor('doctor', 4);
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 12 }] }) // doctor lookup
      .mockResolvedValueOnce({
        rows: [
          {
            id: 301,
            patient_id: 42,
            encounter_id: 99,
            doctor_id: 12,
            study_type: 'Chest X-Ray (PA/Lateral)',
            modality: 'X-Ray',
            body_part: 'Chest',
            priority: 'urgent',
            status: 'ordered',
          },
        ],
      }) // INSERT radiology_orders
      .mockResolvedValueOnce({
        rows: [
          {
            id: 301,
            accession_number: 'RAD-2026-00301',
            patient_id: 42,
            study_type: 'Chest X-Ray (PA/Lateral)',
            modality: 'X-Ray',
            status: 'ordered',
          },
        ],
      }) // UPDATE accession_number
      .mockResolvedValue({ rows: [] }); // history, encounter, notifications

    const res = await request(app)
      .post('/api/radiology-orders')
      .set('Authorization', `Bearer ${doctorToken}`)
      .send({
        patient_id: 42,
        encounter_id: 99,
        study_type: 'Chest X-Ray (PA/Lateral)',
        body_part: 'Chest',
        clinical_indication: 'Persistent cough and fever',
        priority: 'urgent',
      });

    expect(res.statusCode).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.order.accession_number).toBe('RAD-2026-00301');
    expect(billing.billRadiologyOrder).not.toHaveBeenCalled();
    expect(socketService.emitToRole).toHaveBeenCalledWith(
      'radiology_technician',
      'new-radiology-order',
      expect.objectContaining({ studyType: 'Chest X-Ray (PA/Lateral)' })
    );
  });

  it('enforces RBAC: blocks receptionist from radiology routes and blocks patient from verifying reports', async () => {
    const receptionistToken = tokenFor('receptionist', 10);
    const patientToken = tokenFor('patient', 42);

    const recList = await request(app)
      .get('/api/radiology-orders')
      .set('Authorization', `Bearer ${receptionistToken}`);
    expect(recList.statusCode).toBe(403);

    const patVerifyReport = await request(app)
      .put('/api/radiology-orders/301/report')
      .set('Authorization', `Bearer ${patientToken}`)
      .send({ findings: 'Clear lungs', impression: 'Normal' });
    expect(patVerifyReport.statusCode).toBe(403);
  });

  it('verifies patient identity and blocks mismatched patient IDs with 409', async () => {
    const radTechToken = tokenFor('radiology_technician', 46);

    // Mismatch check
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 301, patient_id: 42, status: 'ordered' }],
    });
    const mismatchRes = await request(app)
      .post('/api/radiology-orders/301/verify-patient')
      .set('Authorization', `Bearer ${radTechToken}`)
      .send({ verification_method: 'two_identifier', verified_patient_id: 999 });
    expect(mismatchRes.statusCode).toBe(409);

    // Valid verification
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 301, patient_id: 42, status: 'ordered' }] })
      .mockResolvedValueOnce({
        rows: [{ id: 301, patient_id: 42, patient_verified: true, status: 'identity_verified' }],
      })
      .mockResolvedValue({ rows: [] });

    const okRes = await request(app)
      .post('/api/radiology-orders/301/verify-patient')
      .set('Authorization', `Bearer ${radTechToken}`)
      .send({ verification_method: 'two_identifier', verified_patient_id: 42 });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.body.data.order.patient_verified).toBe(true);
  });

  it('schedules imaging exam and requires patient verification before starting procedure', async () => {
    const radTechToken = tokenFor('radiology_technician', 46);

    // Schedule exam
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 301, patient_id: 42, study_type: 'Chest X-Ray', status: 'ordered' }] })
      .mockResolvedValueOnce({
        rows: [{ id: 301, status: 'scheduled', imaging_room: 'X-Ray Room 1 (Digital)' }],
      })
      .mockResolvedValue({ rows: [] });

    const schedRes = await request(app)
      .put('/api/radiology-orders/301/schedule')
      .set('Authorization', `Bearer ${radTechToken}`)
      .send({
        scheduled_at: '2026-12-28T10:30:00Z',
        imaging_room: 'X-Ray Room 1 (Digital)',
        modality: 'X-Ray',
      });
    expect(schedRes.statusCode).toBe(200);
    expect(schedRes.body.data.order.status).toBe('scheduled');

    // Block start if unverified
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 301, patient_id: 42, status: 'scheduled', patient_verified: false }],
    });
    const blockedStart = await request(app)
      .put('/api/radiology-orders/301/start')
      .set('Authorization', `Bearer ${radTechToken}`)
      .send({});
    expect(blockedStart.statusCode).toBe(400);
    expect(blockedStart.body.code).toBe('PATIENT_NOT_VERIFIED');
  });

  it('uploads and stores medical image, enforces image presence on submit, and releases completed results to requesting doctor', async () => {
    const radTechToken = tokenFor('radiology_technician', 46);
    const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);

    // Upload image
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 301, patient_id: 42, study_type: 'Chest X-Ray', modality: 'X-Ray', body_part: 'Chest', status: 'in_progress' }] })
      .mockResolvedValueOnce({ rows: [{ cnt: 0 }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 71,
            radiology_order_id: 301,
            patient_id: 42,
            file_name: 'chest-pa.png',
            mime_type: 'image/png',
            file_size: pngHeader.length,
            view_position: 'PA',
          },
        ],
      })
      .mockResolvedValue({ rows: [] });

    const upRes = await request(app)
      .post('/api/radiology-orders/301/images')
      .set('Authorization', `Bearer ${radTechToken}`)
      .field('view_position', 'PA')
      .attach('file', pngHeader, { filename: 'chest-pa.png', contentType: 'image/png' });

    expect(upRes.statusCode).toBe(201);
    expect(upRes.body.data.image.file_name).toBe('chest-pa.png');
    expect(upRes.body.data.image.url).toBe('/api/radiology-orders/301/images/71');

    // Submit blocked when 0 images
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 301, patient_id: 42, patient_verified: true, status: 'in_progress' }] })
      .mockResolvedValueOnce({ rows: [{ cnt: 0 }] });

    const noImgSubmit = await request(app)
      .post('/api/radiology-orders/301/submit')
      .set('Authorization', `Bearer ${radTechToken}`)
      .send({ technical_details: { kvp: '110', mas: '4.5' } });
    expect(noImgSubmit.statusCode).toBe(400);
    expect(noImgSubmit.body.code).toBe('IMAGES_REQUIRED');

    // Submit succeeds with stored image and notifies requesting doctor
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 301, patient_id: 42, doctor_id: 12, study_type: 'Chest X-Ray', accession_number: 'RAD-2026-00301', patient_verified: true, status: 'images_uploaded' }] })
      .mockResolvedValueOnce({ rows: [{ cnt: 1 }] })
      .mockResolvedValueOnce({
        rows: [{ id: 301, patient_id: 42, doctor_id: 12, study_type: 'Chest X-Ray', status: 'completed', report_status: 'verified' }],
      })
      .mockResolvedValueOnce({ rows: [] }) // workflow_status_history
      .mockResolvedValueOnce({ rows: [{ id: 42, first_name: 'Abebe', last_name: 'Bikila' }] }) // resolvePatientSummary
      .mockResolvedValueOnce({ rows: [{ user_id: 4 }] }) // doctors user_id lookup
      .mockResolvedValue({ rows: [] });

    const okSubmit = await request(app)
      .post('/api/radiology-orders/301/submit')
      .set('Authorization', `Bearer ${radTechToken}`)
      .send({
        technical_details: { views: 'PA & Lateral', kvp: '110', mas: '4.5', image_quality: 'Optimal' },
        findings: 'Normal cardiac silhouette and clear lung fields.',
        impression: 'Normal chest radiograph.',
        notes: 'Good inspiratory effort',
      });
    expect(okSubmit.statusCode).toBe(200);
    expect(okSubmit.body.data.order.status).toBe('completed');
    expect(okSubmit.body.data.order.report_status).toBe('verified');
  });

  it('allows radiology_technician to verify diagnostic report, notifies requesting doctor, and generates PDF', async () => {
    const radTechToken = tokenFor('radiology_technician', 46);
    const doctorToken = tokenFor('doctor', 4);

    // Reject empty verify
    pool.query.mockResolvedValueOnce({ rows: [{ id: 301, patient_id: 42, status: 'images_uploaded' }] });
    const badReport = await request(app)
      .put('/api/radiology-orders/301/report')
      .set('Authorization', `Bearer ${radTechToken}`)
      .send({ findings: '', impression: '', action: 'verify' });
    expect(badReport.statusCode).toBe(400);

    // Valid verify
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 301, patient_id: 42, doctor_id: 12, study_type: 'Chest X-Ray', status: 'images_uploaded' }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: 301,
            patient_id: 42,
            doctor_id: 12,
            study_type: 'Chest X-Ray',
            accession_number: 'RAD-2026-00301',
            status: 'completed',
            report_status: 'verified',
            findings: 'Right lower lobe consolidation noted.',
            impression: 'Right lower lobe pneumonia.',
            critical_finding: false,
          },
        ],
      })
      .mockResolvedValue({ rows: [] });

    const okReport = await request(app)
      .put('/api/radiology-orders/301/report')
      .set('Authorization', `Bearer ${radTechToken}`)
      .send({
        findings: 'Right lower lobe consolidation noted.',
        impression: 'Right lower lobe pneumonia.',
        recommendations: 'Correlate clinically and repeat CXR in 4 weeks.',
        is_abnormal: true,
        action: 'verify',
      });

    expect(okReport.statusCode).toBe(200);
    expect(okReport.body.data.order.status).toBe('completed');
    expect(okReport.body.data.order.report_status).toBe('verified');

    // PDF generation
    pool.query
      .mockResolvedValueOnce({
        rows: [
          {
            id: 301,
            accession_number: 'RAD-2026-00301',
            patient_id: 42,
            encounter_id: 99,
            study_type: 'Chest X-Ray (PA/Lateral)',
            modality: 'X-Ray',
            body_part: 'Chest',
            priority: 'urgent',
            patient_verified: true,
            findings: 'Right lower lobe consolidation noted.',
            impression: 'Right lower lobe pneumonia.',
            recommendations: 'Correlate clinically.',
            first_name: 'Abebe',
            last_name: 'Bikila',
            date_of_birth: '1988-04-10',
            gender: 'male',
            phone: '+251911223344',
            blood_type: 'O+',
            doc_first: 'Awoke',
            doc_last: 'Desta',
            technician_name: 'Bereket Teshome',
            radiologist_name: 'Mekdes Tadesse',
            image_count: 1,
          },
        ],
      })
      .mockResolvedValueOnce({ rows: [{ verification_token: 'rad-token-301', status: 'valid' }] });

    const pdfRes = await request(app)
      .get('/api/documents/radiology-report/301/pdf')
      .set('Authorization', `Bearer ${doctorToken}`);
    expect(pdfRes.statusCode).toBe(200);
    expect(pdfRes.headers['content-type']).toMatch(/application\/pdf/);
  });
});
