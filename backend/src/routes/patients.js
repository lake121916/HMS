const express = require('express');
const router = express.Router();
const { body } = require('express-validator');
const rateLimit = require('express-rate-limit');
const patientController = require('../controllers/patientController');
const validate = require('../middleware/validation');
const { authenticate, authorize } = require('../middleware/auth');

const qrRoles = [
  'super_admin', 'admin', 'hospital_manager', 'receptionist',
  'doctor', 'nurse', 'lab_technician', 'radiology_technician', 'pharmacist', 'cashier'
];
const qrScanLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many patient QR scans. Please try again later.' }
});
const patientViewRoles = [
  'super_admin', 'admin', 'hospital_manager', 'receptionist',
  'doctor', 'nurse', 'admission_officer', 'ward_nurse', 'lab_technician', 'radiology_technician'
];

router.get('/', authenticate, authorize(...patientViewRoles), patientController.getAllPatients);

// Duplicate Patient Detection (OPD Patient Registration Safety)
router.post(
  '/check-duplicate',
  authenticate,
  authorize(...patientViewRoles),
  patientController.checkDuplicatePatient
);

// Identifier / Wristband lookup (must precede /:id)
router.post(
  '/lookup-by-identifier',
  authenticate,
  authorize(...patientViewRoles),
  patientController.lookupPatientByIdentifier
);

// Patient QR Scan Endpoint (Universal across all authorized roles)
router.post(
  '/scan',
  authenticate,
  authorize(...qrRoles),
  qrScanLimiter,
  [body('qrContent').isString().trim().notEmpty().isLength({ max: 160 }).withMessage('Valid patient QR content is required')],
  validate,
  patientController.scanPatientQr
);

// Two-Identifier Clinical Safety Verification Confirmation (Phase 3)
router.post(
  '/qr/confirm-verification',
  authenticate,
  authorize(...qrRoles),
  [body('patient_id').isInt({ min: 1 }).withMessage('Valid patient ID is required')],
  validate,
  patientController.confirmPatientIdentity
);

// Report Patient Identity Mismatch (Phase 3)
router.post(
  '/qr/report-mismatch',
  authenticate,
  authorize(...qrRoles),
  [
    body('scanned_patient_id').isInt({ min: 1 }).withMessage('Valid scanned patient ID is required'),
    body('mismatch_details').isString().trim().notEmpty().withMessage('Mismatch description is required')
  ],
  validate,
  patientController.reportIdentityMismatch
);

// QR Audit Monitoring Dashboard Aggregates (Phase 12)
router.get(
  '/qr/audit-stats',
  authenticate,
  authorize('super_admin', 'admin', 'hospital_manager'),
  patientController.getQrAuditStats
);

// QR Audit Event Logs (Phase 12)
router.get(
  '/qr/audit-events',
  authenticate,
  authorize('super_admin', 'admin', 'hospital_manager'),
  patientController.getQrAuditEvents
);

// Emergency Unidentified Patient Registration (Phase 15)
router.post(
  '/emergency-unidentified',
  authenticate,
  authorize('nurse', 'doctor', 'receptionist', 'admin', 'super_admin'),
  patientController.registerEmergencyUnidentified
);

// Fast Emergency Registration / Existing Patient Emergency Check-In
router.post(
  '/emergency-register',
  authenticate,
  authorize('receptionist', 'nurse', 'doctor', 'admin', 'super_admin'),
  [
    body('mode').optional().isIn(['existing', 'identified', 'unidentified']).withMessage('Invalid emergency mode'),
    body('existingPatientId').optional({ nullable: true }).isInt({ min: 1 }),
    body('existing_patient_id').optional({ nullable: true }).isInt({ min: 1 }),
    body('gender').optional({ checkFalsy: true }).custom((val) => {
      if (!['male', 'female', 'other', 'unknown'].includes(String(val).toLowerCase())) {
        throw new Error('Invalid gender value');
      }
      return true;
    }),
    body('estimatedAge').optional({ nullable: true, checkFalsy: true }).isInt({ min: 0, max: 130 }),
    body('estimated_age').optional({ nullable: true, checkFalsy: true }).isInt({ min: 0, max: 130 })
  ],
  validate,
  patientController.emergencyRegisterPatient
);

// Unresolved / Incomplete Emergency Registrations queue for delayed completion or permanent linking
router.get(
  '/emergency/incomplete',
  authenticate,
  authorize('receptionist', 'nurse', 'doctor', 'admin', 'super_admin'),
  patientController.getIncompleteEmergencyPatients
);

// QR Lifecycle Management: Revoke, Replace & History
router.post(
  '/:id/qr/revoke',
  authenticate,
  authorize('receptionist', 'nurse', 'doctor', 'admin', 'super_admin'),
  patientController.revokePatientQr
);

router.post(
  '/:id/qr/replace',
  authenticate,
  authorize('receptionist', 'nurse', 'doctor', 'admin', 'super_admin'),
  patientController.replacePatientQr
);

router.get(
  '/:id/qr/history',
  authenticate,
  authorize(...patientViewRoles),
  patientController.getPatientQrHistory
);

router.post(
  '/:id/qr/regenerate',
  authenticate,
  authorize('super_admin', 'admin'),
  patientController.regeneratePatientQr
);
router.get('/:id/qr', authenticate, authorize(...patientViewRoles), patientController.getPatientQr);
router.post('/:id/qr', authenticate, authorize(...patientViewRoles), patientController.getPatientQr);

router.get('/:id', authenticate, authorize(...patientViewRoles), patientController.getPatientById);
router.get(
  '/:id/history',
  authenticate,
  authorize('doctor', 'nurse', 'admin', 'super_admin', 'hospital_manager', 'patient'),
  patientController.getPatientHistory
);

// Link temporary emergency patient record to permanent patient record
router.post(
  '/:id/link-permanent',
  authenticate,
  authorize('receptionist', 'nurse', 'doctor', 'admin', 'super_admin'),
  [
    body('permanentPatientId').optional().isInt({ min: 1 }),
    body('permanent_patient_id').optional().isInt({ min: 1 }),
    body().custom((_, { req }) => {
      const targetId = req.body.permanent_patient_id || req.body.permanentPatientId;
      if (!Number.isSafeInteger(Number(targetId)) || Number(targetId) < 1) {
        throw new Error('Valid permanent patient ID is required');
      }
      return true;
    }),
    body('reason').optional().isString().trim().isLength({ max: 500 })
  ],
  validate,
  patientController.linkTemporaryIdentity
);

// Record wristband printed event
router.post('/:id/wristband-printed', authenticate, authorize('receptionist', 'nurse', 'doctor', 'admin', 'super_admin'), patientController.recordWristbandPrinted);

const isEmergencyCreateRequest = (req) => {
  const pathway = String(req.body?.intakePathway || req.body?.intake_pathway || '').toLowerCase().trim();
  return pathway === 'emergency' || req.body?.isUnidentified === true || req.body?.is_unidentified === true;
};

router.post(
  '/',
  authenticate,
  authorize('receptionist', 'admin', 'super_admin', 'nurse'),
  [
    body('firstName').custom((value, { req }) => {
      const name = value || req.body.first_name;
      if (isEmergencyCreateRequest(req)) return true;
      if (!name || !String(name).trim()) throw new Error('First name is required');
      return true;
    }),
    body('lastName').custom((value, { req }) => {
      const name = value || req.body.last_name;
      if (isEmergencyCreateRequest(req)) return true;
      if (!name || !String(name).trim()) throw new Error('Last name is required');
      return true;
    }),
    body('dateOfBirth').custom((value, { req }) => {
      const dob = value || req.body.date_of_birth;
      if (isEmergencyCreateRequest(req)) {
        if (dob && isNaN(Date.parse(dob))) throw new Error('Valid date of birth is required if provided');
        return true;
      }
      if (!dob || isNaN(Date.parse(dob))) throw new Error('Valid date of birth is required');
      return true;
    }),
    body('gender').custom((value, { req }) => {
      const g = (value || req.body.gender || '').toLowerCase();
      if (isEmergencyCreateRequest(req)) {
        if (g && !['male', 'female', 'other', 'unknown'].includes(g)) throw new Error('Valid gender is required');
        return true;
      }
      if (!['male', 'female', 'other'].includes(g)) throw new Error('Valid gender is required');
      return true;
    }),
    body('email').custom((value, { req }) => {
      const em = value || req.body.email;
      if (em && String(em).trim()) {
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
        if (!emailRegex.test(String(em).trim())) {
          throw new Error('Valid email address is required if provided');
        }
      }
      return true;
    })
  ],
  validate,
  patientController.registerPatient
);

router.put(
  '/:id',
  authenticate,
  authorize('super_admin', 'admin', 'receptionist', 'doctor', 'nurse'),
  [
    body('firstName').optional().notEmpty().withMessage('First name cannot be empty').trim(),
    body('lastName').optional({ checkFalsy: true }).trim(),
    body('email').optional({ checkFalsy: true }).isEmail().withMessage('Valid email is required').normalizeEmail(),
    body('phone').optional({ checkFalsy: true }).custom((val) => {
      const cleaned = String(val || '').replace(/[\s()-]/g, '');
      if (!/^\+?[0-9]{7,16}$/.test(cleaned)) {
        throw new Error('Valid phone number is required');
      }
      return true;
    }),
    body('dateOfBirth').optional({ nullable: true, checkFalsy: true }).isISO8601().withMessage('Valid date of birth required'),
    body('estimatedAge').optional({ nullable: true, checkFalsy: true }).isInt({ min: 0, max: 130 }),
    body('gender').optional({ checkFalsy: true }).custom((val) => {
      if (!['male', 'female', 'other', 'unknown'].includes(String(val).toLowerCase())) {
        throw new Error('Invalid gender value');
      }
      return true;
    }),
    body('bloodType').optional().isIn(['A+','A-','B+','B-','AB+','AB-','O+','O-','Unknown','']).withMessage('Invalid blood type'),
    body('allergies').optional().isString().trim().isLength({ max: 500 }),
    body('medicalHistory').optional().isString().trim().isLength({ max: 2000 }),
  ],
  validate,
  patientController.updatePatient
);

router.delete(
  '/:id',
  authenticate,
  authorize('super_admin'),
  patientController.deletePatient
);

module.exports = router;
