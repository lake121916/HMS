-- ============================================================================
-- Migration 033: Complete Emergency Department Workflow
-- Alem Ketema Enat General Hospital Management System (AKEH-HMS)
-- ============================================================================
-- Safely extends existing tables without duplicating modules or modifying data:
--   1. patient_encounters: arrival metadata, atomic doctor claim, disposition
--      and transfer-to-facility tracking; adds TRANSFERRED status.
--   2. triage_assessments: 5-level ESI triage priorities (resuscitation,
--      emergency, urgent, less_urgent, non_urgent) + backward compatibility
--      ('normal', 'critical'), warning_signs, fast_track_stabilization.
--   3. lab_tests: allow 'stat' and 'emergency' priority values.
--   4. prescriptions: add priority column for Emergency / STAT pharmacy routing.
--   5. Performance indexes for Emergency Department board & priority queues.
-- ============================================================================

BEGIN;

-- 1. patient_encounters extensions
ALTER TABLE patient_encounters
  ADD COLUMN IF NOT EXISTS arrival_method VARCHAR(50),
  ADD COLUMN IF NOT EXISTS arrival_notes TEXT,
  ADD COLUMN IF NOT EXISTS disposition_type VARCHAR(40),
  ADD COLUMN IF NOT EXISTS disposition_notes TEXT,
  ADD COLUMN IF NOT EXISTS transfer_facility VARCHAR(200),
  ADD COLUMN IF NOT EXISTS transfer_reason TEXT,
  ADD COLUMN IF NOT EXISTS transfer_handover TEXT,
  ADD COLUMN IF NOT EXISTS transfer_confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS transfer_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS disposed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS disposed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS emergency_claimed_by INTEGER REFERENCES doctors(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS emergency_claimed_at TIMESTAMPTZ;

ALTER TABLE patient_encounters DROP CONSTRAINT IF EXISTS patient_encounters_status_check;
ALTER TABLE patient_encounters
  ADD CONSTRAINT patient_encounters_status_check CHECK (
    UPPER(status::text) = ANY (ARRAY[
      'REGISTERED', 'WAITING_FOR_TRIAGE', 'IN_TRIAGE', 'TRIAGE_COMPLETED',
      'WAITING_FOR_VITALS', 'RECORDING_VITALS', 'VITALS_COMPLETED',
      'WAITING_FOR_OPD_COORDINATOR', 'DEPARTMENT_ASSIGNED', 'DOCTOR_ASSIGNED',
      'WAITING_FOR_DOCTOR', 'WAITING_FOR_CONSULTATION', 'IN_CONSULTATION',
      'PENDING_INVESTIGATION', 'REFERRED', 'TRANSFERRED', 'FOLLOW_UP_REQUIRED',
      'SERVICES_ORDERED', 'BILLING_GENERATED', 'PAYMENT_PENDING', 'PAID',
      'COMPLETED', 'DISCHARGED', 'CANCELLED', 'NO_SHOW'
    ])
  );

-- 2. triage_assessments 5-level ESI triage protocol + critical warning signs
ALTER TABLE triage_assessments
  ADD COLUMN IF NOT EXISTS warning_signs TEXT,
  ADD COLUMN IF NOT EXISTS fast_track_stabilization BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE triage_assessments DROP CONSTRAINT IF EXISTS triage_assessments_priority_check;
ALTER TABLE triage_assessments
  ADD CONSTRAINT triage_assessments_priority_check CHECK (
    LOWER(priority::text) = ANY (ARRAY[
      'resuscitation', 'emergency', 'urgent', 'less_urgent', 'non_urgent',
      'normal', 'critical'
    ])
  );

-- 3. lab_tests priority widening for emergency / STAT orders
ALTER TABLE lab_tests DROP CONSTRAINT IF EXISTS lab_tests_priority_check;
ALTER TABLE lab_tests
  ADD CONSTRAINT lab_tests_priority_check CHECK (
    LOWER(priority::text) = ANY (ARRAY[
      'low', 'normal', 'routine', 'high', 'urgent', 'emergency', 'stat'
    ])
  );

-- 4. prescriptions priority column for pharmacy emergency routing
ALTER TABLE prescriptions
  ADD COLUMN IF NOT EXISTS priority VARCHAR(20) NOT NULL DEFAULT 'routine';

ALTER TABLE prescriptions DROP CONSTRAINT IF EXISTS prescriptions_priority_check;
ALTER TABLE prescriptions
  ADD CONSTRAINT prescriptions_priority_check CHECK (
    LOWER(priority::text) = ANY (ARRAY['routine', 'normal', 'urgent', 'emergency', 'stat'])
  );

-- 5. Indexes for Emergency Department board & ancillary priority queues
CREATE INDEX IF NOT EXISTS idx_encounters_emergency_status
  ON patient_encounters (encounter_type, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_prescriptions_priority_status
  ON prescriptions (priority, status);

CREATE INDEX IF NOT EXISTS idx_lab_tests_priority_status
  ON lab_tests (priority, status);

COMMIT;
