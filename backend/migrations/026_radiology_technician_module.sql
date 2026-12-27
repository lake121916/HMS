-- =====================================================================
-- Migration 026: Radiology Technician & Radiologist Imaging Module
-- Alem Ketema Enat Hospital Management System
-- =====================================================================

-- 1. Extend users_role_check to support radiology_technician and radiologist
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (
  role IN (
    'super_admin',
    'admin',
    'receptionist',
    'doctor',
    'nurse',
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

-- 2. Ensure radiology_orders table exists and extend with technical, scheduling, identity verification, and radiologist reporting columns
CREATE TABLE IF NOT EXISTS radiology_orders (
    id                  SERIAL PRIMARY KEY,
    encounter_id        INTEGER REFERENCES patient_encounters(id) ON DELETE SET NULL,
    patient_id          INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    doctor_id           INTEGER NOT NULL REFERENCES doctors(id) ON DELETE RESTRICT,
    study_type          VARCHAR(100) NOT NULL,
    body_part           VARCHAR(100),
    clinical_indication TEXT,
    priority            VARCHAR(20) DEFAULT 'routine',
    status              VARCHAR(40) DEFAULT 'ordered',
    findings            TEXT,
    impression          TEXT,
    performed_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
    performed_at        TIMESTAMP,
    notes               TEXT,
    created_at          TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE radiology_orders DROP CONSTRAINT IF EXISTS radiology_orders_status_check;
ALTER TABLE radiology_orders ADD CONSTRAINT radiology_orders_status_check CHECK (
  status IN (
    'ordered',
    'scheduled',
    'identity_verified',
    'in_progress',
    'images_uploaded',
    'submitted_for_interpretation',
    'under_review',
    'completed',
    'cancelled'
  )
);

ALTER TABLE radiology_orders
  ADD COLUMN IF NOT EXISTS accession_number VARCHAR(50),
  ADD COLUMN IF NOT EXISTS modality VARCHAR(50),
  ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS imaging_room VARCHAR(100),
  ADD COLUMN IF NOT EXISTS scheduling_notes TEXT,
  ADD COLUMN IF NOT EXISTS patient_verified BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS patient_verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS patient_verified_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS verification_method VARCHAR(50),
  ADD COLUMN IF NOT EXISTS technician_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS exam_started_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS exam_completed_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS technical_details JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS radiologist_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS report_status VARCHAR(30) DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS recommendations TEXT,
  ADD COLUMN IF NOT EXISTS is_abnormal BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS critical_finding BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS verified_by INTEGER REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE radiology_orders DROP CONSTRAINT IF EXISTS radiology_orders_report_status_check;
ALTER TABLE radiology_orders ADD CONSTRAINT radiology_orders_report_status_check CHECK (
  report_status IN ('pending', 'draft', 'verified', 'amended')
);

CREATE INDEX IF NOT EXISTS idx_radiology_orders_status ON radiology_orders(status);
CREATE INDEX IF NOT EXISTS idx_radiology_orders_scheduled_at ON radiology_orders(scheduled_at);
CREATE INDEX IF NOT EXISTS idx_radiology_orders_accession ON radiology_orders(accession_number);
CREATE INDEX IF NOT EXISTS idx_radiology_orders_technician ON radiology_orders(technician_id);
CREATE INDEX IF NOT EXISTS idx_radiology_orders_radiologist ON radiology_orders(radiologist_id);

-- Backfill accession numbers for existing rows without one
UPDATE radiology_orders
SET accession_number = 'RAD-' || TO_CHAR(COALESCE(created_at, NOW()), 'YYYY') || '-' || LPAD(id::TEXT, 5, '0')
WHERE accession_number IS NULL;

-- 3. Radiology Images table (stores medical imaging files & view metadata)
CREATE TABLE IF NOT EXISTS radiology_images (
    id                 SERIAL PRIMARY KEY,
    radiology_order_id INTEGER NOT NULL REFERENCES radiology_orders(id) ON DELETE CASCADE,
    patient_id         INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
    uploaded_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
    file_name          VARCHAR(255) NOT NULL,
    mime_type          VARCHAR(100) NOT NULL,
    file_size          INTEGER NOT NULL,
    modality           VARCHAR(50),
    body_part          VARCHAR(100),
    view_position      VARCHAR(100),
    series_number      INTEGER DEFAULT 1,
    instance_number    INTEGER DEFAULT 1,
    image_data         BYTEA NOT NULL,
    notes              TEXT,
    ai_analysis        JSONB,
    created_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_radiology_images_order ON radiology_images(radiology_order_id);
CREATE INDEX IF NOT EXISTS idx_radiology_images_patient ON radiology_images(patient_id);

-- 4. Seed standard imaging services in services catalog
INSERT INTO services (name, category, description, unit_price, is_active)
SELECT v.name, 'radiology', v.description, v.unit_price, true
FROM (VALUES
  ('Chest X-Ray (PA/Lateral)', 'Standard two-view chest radiograph', 700.00),
  ('Extremity X-Ray', 'Digital radiograph of upper or lower extremity', 600.00),
  ('Spine X-Ray', 'Cervical, thoracic, or lumbar spine radiograph', 850.00),
  ('Abdominal X-Ray', 'Supine/erect abdominal radiograph', 650.00),
  ('Pelvic Ultrasound', 'Pelvic diagnostic ultrasonography', 1100.00),
  ('Obstetric Ultrasound', 'Antenatal fetal & obstetric ultrasound', 1000.00),
  ('CT Scan Chest/Abdomen', 'Multi-slice computed tomography scan', 4200.00),
  ('Echocardiography', 'Transthoracic cardiac ultrasound', 1800.00)
) AS v(name, description, unit_price)
WHERE NOT EXISTS (
  SELECT 1 FROM services s WHERE LOWER(s.name) = LOWER(v.name) AND s.category = 'radiology'
);
