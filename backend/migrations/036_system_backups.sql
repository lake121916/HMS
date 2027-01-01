-- ============================================================================
-- Migration 036: Real Backup & Recovery Snapshot Storage
-- Alem Ketema Enat General Hospital Management System (AKEH-HMS)
-- ============================================================================
-- Stores gzipped JSON snapshots of allowlisted PostgreSQL tables with
-- SHA-256 checksums, verification timestamps, and recovery history.
-- Pure Node.js + PostgreSQL (no pg_dump binary or DB credential exposure).
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS system_backups (
  id SERIAL PRIMARY KEY,
  backup_code VARCHAR(40) UNIQUE NOT NULL,
  backup_type VARCHAR(30) NOT NULL DEFAULT 'full_snapshot'
    CHECK (backup_type IN ('full_snapshot', 'selected_tables', 'schema_metadata')),
  status VARCHAR(30) NOT NULL DEFAULT 'completed'
    CHECK (status IN ('completed', 'verified', 'restored', 'failed')),
  included_tables JSONB NOT NULL DEFAULT '[]'::jsonb,
  row_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_rows INTEGER NOT NULL DEFAULT 0,
  payload_gzip BYTEA,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  checksum_sha256 VARCHAR(64) NOT NULL,
  storage_mode VARCHAR(30) NOT NULL DEFAULT 'database_compressed',
  notes TEXT,
  last_verified_at TIMESTAMPTZ,
  last_restored_at TIMESTAMPTZ,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_system_backups_created_at
  ON system_backups (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_system_backups_status
  ON system_backups (status);

COMMIT;
