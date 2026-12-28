-- ============================================================================
-- Migration 034: Emergency Referral & Physical Transfer Workflow
-- Alem Ketema Enat General Hospital Management System (AKEH-HMS)
-- ============================================================================
-- Extends existing opd_referrals table (no duplicate referral table created).
-- Preserves full history, coordination/transport metadata, handover &
-- physical transfer confirmation, and documented referral cancellations.
-- ============================================================================

BEGIN;

ALTER TABLE opd_referrals
  ADD COLUMN IF NOT EXISTS referral_source VARCHAR(30) NOT NULL DEFAULT 'opd',
  ADD COLUMN IF NOT EXISTS priority VARCHAR(30) NOT NULL DEFAULT 'routine',
  ADD COLUMN IF NOT EXISTS diagnosis TEXT,
  ADD COLUMN IF NOT EXISTS icd_code VARCHAR(30),
  ADD COLUMN IF NOT EXISTS clinical_findings TEXT,
  ADD COLUMN IF NOT EXISTS treatment_provided TEXT,
  ADD COLUMN IF NOT EXISTS relevant_lab_summary TEXT,
  ADD COLUMN IF NOT EXISTS relevant_radiology_summary TEXT,
  ADD COLUMN IF NOT EXISTS receiving_contact_person VARCHAR(150),
  ADD COLUMN IF NOT EXISTS receiving_contact_phone VARCHAR(60),
  ADD COLUMN IF NOT EXISTS accepted_by_facility BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS accepted_notes TEXT,
  ADD COLUMN IF NOT EXISTS coordinated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS transport_mode VARCHAR(60),
  ADD COLUMN IF NOT EXISTS escort_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS transport_status VARCHAR(40),
  ADD COLUMN IF NOT EXISTS transport_notes TEXT,
  ADD COLUMN IF NOT EXISTS handover_summary TEXT,
  ADD COLUMN IF NOT EXISTS transfer_confirmed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS transfer_confirmed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS departure_vitals JSONB,
  ADD COLUMN IF NOT EXISTS cancelled_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;

ALTER TABLE opd_referrals DROP CONSTRAINT IF EXISTS opd_referrals_status_check;
ALTER TABLE opd_referrals
  ADD CONSTRAINT opd_referrals_status_check CHECK (
    LOWER(status::text) = ANY (ARRAY[
      'pending', 'awaiting_acceptance', 'accepted', 'transport_arranged',
      'in_progress', 'transferred', 'completed', 'cancelled'
    ])
  );

CREATE INDEX IF NOT EXISTS idx_opd_referrals_encounter
  ON opd_referrals (encounter_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_opd_referrals_source_status
  ON opd_referrals (referral_source, status, created_at DESC);

COMMIT;
