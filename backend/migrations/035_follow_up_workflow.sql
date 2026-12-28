-- ============================================================================
-- Migration 035: Full Follow-Up Management Workflow
-- Alem Ketema Enat General Hospital Management System (AKEH-HMS)
-- ============================================================================
-- Reuses existing patients, doctors, patient_encounters, and appointments.
-- Every scheduled follow-up can link directly to a real appointments record
-- and transition cleanly: scheduled -> checked_in -> completed (or missed/cancelled).
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS follow_ups (
  id SERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  doctor_id INTEGER REFERENCES doctors(id) ON DELETE SET NULL,
  source_encounter_id INTEGER REFERENCES patient_encounters(id) ON DELETE SET NULL,
  follow_up_encounter_id INTEGER REFERENCES patient_encounters(id) ON DELETE SET NULL,
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  due_date DATE NOT NULL,
  preferred_time VARCHAR(20),
  reason TEXT NOT NULL,
  instructions TEXT,
  priority VARCHAR(20) NOT NULL DEFAULT 'routine'
    CHECK (LOWER(priority) IN ('routine', 'urgent', 'high')),
  status VARCHAR(30) NOT NULL DEFAULT 'scheduled'
    CHECK (LOWER(status) IN ('pending_schedule', 'scheduled', 'checked_in', 'completed', 'missed', 'cancelled')),
  outcome_notes TEXT,
  cancelled_reason TEXT,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_follow_ups_patient_due
  ON follow_ups (patient_id, due_date DESC);

CREATE INDEX IF NOT EXISTS idx_follow_ups_doctor_status_due
  ON follow_ups (doctor_id, status, due_date ASC);

CREATE INDEX IF NOT EXISTS idx_follow_ups_source_encounter
  ON follow_ups (source_encounter_id);

COMMIT;
