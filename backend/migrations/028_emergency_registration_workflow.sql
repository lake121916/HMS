-- Migration 028: Emergency Patient Registration Workflow
-- Supports partial/minimal emergency registration, UNIDENTIFIED-XXX temporary IDs,
-- deferred emergency card billing, incomplete record tracking, and temporary-to-permanent linking.

DO $$
BEGIN
  -- 1. Allow nullable date_of_birth & unknown gender for emergency / unidentified intake
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'patients' AND column_name = 'date_of_birth' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE patients ALTER COLUMN date_of_birth DROP NOT NULL;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'patients' AND column_name = 'gender' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE patients ALTER COLUMN gender DROP NOT NULL;
  END IF;
END $$;

ALTER TABLE patients ALTER COLUMN gender SET DEFAULT 'unknown';

ALTER TABLE patients DROP CONSTRAINT IF EXISTS patients_gender_check;
ALTER TABLE patients
  ADD CONSTRAINT patients_gender_check
  CHECK (gender IS NULL OR gender IN ('male', 'female', 'other', 'unknown'));

ALTER TABLE patients DROP CONSTRAINT IF EXISTS patients_status_check;
ALTER TABLE patients
  ADD CONSTRAINT patients_status_check
  CHECK (status IS NULL OR status IN ('active', 'inactive', 'merged'));

-- 2. Add emergency tracking and temporary-to-permanent link columns on patients
ALTER TABLE patients ADD COLUMN IF NOT EXISTS is_unidentified BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS temporary_mrn VARCHAR(40);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS estimated_age INTEGER;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS registration_incomplete BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS missing_fields_note TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS linked_patient_id INTEGER REFERENCES patients(id) ON DELETE SET NULL;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS linked_at TIMESTAMP;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS linked_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_patients_temporary_mrn_unique
  ON patients (temporary_mrn)
  WHERE temporary_mrn IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_patients_incomplete_emergency
  ON patients (registration_incomplete, is_unidentified)
  WHERE registration_incomplete = true OR is_unidentified = true;

CREATE INDEX IF NOT EXISTS idx_patients_linked_patient
  ON patients (linked_patient_id)
  WHERE linked_patient_id IS NOT NULL;

CREATE SEQUENCE IF NOT EXISTS emergency_unidentified_seq START WITH 1 INCREMENT BY 1;

-- 3. Allow 'deferred' and 'waived' invoice statuses so emergency/CBHI/indigent auto-invoices never fail silently
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_status_check;
ALTER TABLE invoices
  ADD CONSTRAINT invoices_status_check
  CHECK (status IN ('pending', 'partial', 'paid', 'overdue', 'cancelled', 'deferred', 'waived'));

-- 4. Immutable temporary-to-permanent patient identity link audit table
CREATE TABLE IF NOT EXISTS patient_identity_links (
  id SERIAL PRIMARY KEY,
  temp_patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  permanent_patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  temporary_mrn VARCHAR(40),
  linked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reason TEXT,
  transferred_records JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_patient_identity_links_temp ON patient_identity_links(temp_patient_id);
CREATE INDEX IF NOT EXISTS idx_patient_identity_links_perm ON patient_identity_links(permanent_patient_id);
