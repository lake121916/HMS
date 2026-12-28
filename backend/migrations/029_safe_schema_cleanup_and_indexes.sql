-- Migration 029: Safe Schema Cleanup & High-Impact Foreign Key Indexes
-- Drops only confirmed dead/zero-reference tables and unreferenced legacy columns,
-- and adds missing leading indexes on hot clinical & billing foreign keys.
-- Preserves all active UI modules (Board, Training, Scholarships, Specializations,
-- Vital Certificates, Insurance, Blood Bank, Telegram, QR identities, Audits, Pharmacy, Cashier).

-- 1. Drop confirmed unused / retired tables
DROP TABLE IF EXISTS public_appointment_requests;
DROP TABLE IF EXISTS public_contact_messages;
DROP TABLE IF EXISTS opd_coordinator_departments;
DROP TABLE IF EXISTS procedure_orders;

-- 2. Drop confirmed unreferenced legacy columns
ALTER TABLE radiology_orders DROP COLUMN IF EXISTS exposure_details;
ALTER TABLE radiology_orders DROP COLUMN IF EXISTS technician_notes;
ALTER TABLE radiology_orders DROP COLUMN IF EXISTS image_urls;
ALTER TABLE radiology_orders DROP COLUMN IF EXISTS submitted_for_review_at;
ALTER TABLE radiology_orders DROP COLUMN IF EXISTS radiologist_report;

ALTER TABLE notifications DROP COLUMN IF EXISTS sent_via_email;
ALTER TABLE notifications DROP COLUMN IF EXISTS sent_via_sms;

-- 3. Add missing leading indexes on hot clinical & billing foreign keys
CREATE INDEX IF NOT EXISTS idx_admissions_admitting_doctor_id ON admissions(admitting_doctor_id);
CREATE INDEX IF NOT EXISTS idx_admissions_requested_by ON admissions(requested_by);
CREATE INDEX IF NOT EXISTS idx_admissions_processed_by ON admissions(processed_by);
CREATE INDEX IF NOT EXISTS idx_batch_dispensations_invoice_id ON batch_dispensations(invoice_id);
CREATE INDEX IF NOT EXISTS idx_batch_dispensations_invoice_item_id ON batch_dispensations(invoice_item_id);
CREATE INDEX IF NOT EXISTS idx_billing_events_invoice_id ON billing_events(invoice_id);
CREATE INDEX IF NOT EXISTS idx_billing_events_invoice_item_id ON billing_events(invoice_item_id);
CREATE INDEX IF NOT EXISTS idx_clinical_handovers_encounter_id ON clinical_handovers(encounter_id);
CREATE INDEX IF NOT EXISTS idx_consultation_addenda_encounter_id ON consultation_addenda(encounter_id);
CREATE INDEX IF NOT EXISTS idx_consultation_addenda_doctor_id ON consultation_addenda(doctor_id);
CREATE INDEX IF NOT EXISTS idx_clinical_audit_events_consultation_id ON clinical_audit_events(consultation_id);
CREATE INDEX IF NOT EXISTS idx_cashier_shifts_handed_over_to ON cashier_shifts(handed_over_to);
CREATE INDEX IF NOT EXISTS idx_radiology_images_order_id ON radiology_images(radiology_order_id);
CREATE INDEX IF NOT EXISTS idx_radiology_orders_technician_id ON radiology_orders(technician_id);
CREATE INDEX IF NOT EXISTS idx_notifications_patient_id ON notifications(patient_id);
CREATE INDEX IF NOT EXISTS idx_invoices_waived_by ON invoices(waived_by);
CREATE INDEX IF NOT EXISTS idx_emergency_alerts_patient_id ON emergency_alerts(patient_id);
CREATE INDEX IF NOT EXISTS idx_emergency_alerts_encounter_id ON emergency_alerts(encounter_id);
