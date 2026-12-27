-- =====================================================================
-- Migration 027: Inpatient Admission Officer & Ward Nurse Workflow
-- Alem Ketema Enat Hospital Management System
-- =====================================================================

-- 1. Extend users_role_check to support admission_officer and ward_nurse
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (
  role IN (
    'super_admin',
    'admin',
    'receptionist',
    'doctor',
    'nurse',
    'admission_officer',
    'ward_nurse',
    'lab_technician',
    'radiology_technician',
    'radiologist',
    'pharmacist',
    'cashier',
    'hospital_manager',
    'opd_coordinator',
    'opd_manager',
    'finance_officer',
    'patient'
  )
);

-- 2. Extend admissions table for 3-stage admission lifecycle:
--    Doctor creates 'requested' -> Admission Officer assigns/reserves bed ('bed_assigned') -> Ward Nurse confirms arrival ('admitted')
ALTER TABLE admissions
  ADD COLUMN IF NOT EXISTS encounter_id INTEGER REFERENCES patient_encounters(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS priority VARCHAR(20) DEFAULT 'routine',
  ADD COLUMN IF NOT EXISTS requested_ward VARCHAR(100),
  ADD COLUMN IF NOT EXISTS requested_bed_type VARCHAR(50),
  ADD COLUMN IF NOT EXISTS admission_notes TEXT,
  ADD COLUMN IF NOT EXISTS requested_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS requested_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS processed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS processed_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS arrival_confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS arrival_confirmed_at TIMESTAMP;

ALTER TABLE admissions DROP CONSTRAINT IF EXISTS admissions_status_check;
ALTER TABLE admissions ADD CONSTRAINT admissions_status_check CHECK (
  status IN ('requested', 'bed_assigned', 'admitted', 'discharged', 'transferred', 'cancelled')
);

-- 3. Extend beds status check to include cleaning and reserved states
ALTER TABLE beds DROP CONSTRAINT IF EXISTS beds_status_check;
ALTER TABLE beds ADD CONSTRAINT beds_status_check CHECK (
  status IN ('available', 'occupied', 'reserved', 'cleaning', 'maintenance')
);

CREATE INDEX IF NOT EXISTS idx_admissions_status ON admissions(status);
CREATE INDEX IF NOT EXISTS idx_admissions_bed_id ON admissions(bed_id);
CREATE INDEX IF NOT EXISTS idx_admissions_encounter ON admissions(encounter_id);
