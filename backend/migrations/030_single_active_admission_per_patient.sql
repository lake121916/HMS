-- Migration 030: Enforce Single Active Inpatient Admission Per Patient
-- Allows multiple historical admissions (discharged, transferred, cancelled),
-- while guaranteeing at the database level that a patient can have AT MOST ONE
-- active admission ('requested', 'bed_assigned', or 'admitted').

-- 1. Safely reconcile any existing duplicate active rows before creating the unique index.
--    Keep the highest-priority active record (admitted > bed_assigned > requested, then oldest id)
--    and mark extra duplicates as 'cancelled' (preserving historical audit trail without deleting).
WITH ranked_active AS (
  SELECT id,
         patient_id,
         ROW_NUMBER() OVER (
           PARTITION BY patient_id
           ORDER BY
             CASE LOWER(COALESCE(status, ''))
               WHEN 'admitted' THEN 1
               WHEN 'bed_assigned' THEN 2
               WHEN 'requested' THEN 3
               ELSE 4
             END ASC,
             id ASC
         ) AS rn
  FROM admissions
  WHERE LOWER(COALESCE(status, '')) IN ('requested', 'bed_assigned', 'admitted')
)
UPDATE admissions a
SET status = 'cancelled',
    admission_notes = TRIM(COALESCE(a.admission_notes, '') || ' [Auto-cancelled: duplicate active admission]'),
    updated_at = NOW()
FROM ranked_active r
WHERE a.id = r.id
  AND r.rn > 1;

-- 2. Partial unique index preventing concurrent or duplicate active admissions per patient
CREATE UNIQUE INDEX IF NOT EXISTS idx_admissions_one_active_per_patient
  ON admissions (patient_id)
  WHERE LOWER(COALESCE(status, '')) IN ('requested', 'bed_assigned', 'admitted');
