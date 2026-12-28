-- Migration 031: Dynamic RBAC Permission Synchronization & Revocation
-- Adds safe, additive tables for DB-backed role permissions, individual user overrides,
-- authorization version tracking on users, and immutable permission change audit history.
-- Preserves all existing users, roles, and historical audit logs.

-- 1. Authorization revision column on users (invalidates stale JWTs immediately on permission change)
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS authz_version INTEGER NOT NULL DEFAULT 1;

-- 2. Role-to-permission table (source of truth for dynamic role permissions)
CREATE TABLE IF NOT EXISTS role_permissions (
  role_key VARCHAR(64) NOT NULL,
  permission_key VARCHAR(128) NOT NULL,
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (role_key, permission_key)
);

CREATE INDEX IF NOT EXISTS idx_role_permissions_role_key ON role_permissions (role_key);

-- 3. Individual user permission overrides (grant or deny on top of inherited role permissions)
CREATE TABLE IF NOT EXISTS user_permission_overrides (
  id SERIAL PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_key VARCHAR(128) NOT NULL,
  effect VARCHAR(10) NOT NULL CHECK (effect IN ('grant', 'deny')),
  reason TEXT,
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, permission_key)
);

CREATE INDEX IF NOT EXISTS idx_user_perm_overrides_user_id ON user_permission_overrides (user_id);

-- 4. Immutable permission change audit history (append-only)
CREATE TABLE IF NOT EXISTS permission_change_audit (
  id SERIAL PRIMARY KEY,
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  scope VARCHAR(16) NOT NULL CHECK (scope IN ('role', 'user')),
  target_role VARCHAR(64),
  target_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  affected_user_count INTEGER NOT NULL DEFAULT 0,
  previous_permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  new_permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  added_permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  removed_permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  reason TEXT NOT NULL DEFAULT 'Administrative update',
  ip_address VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_perm_audit_created_at ON permission_change_audit (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_perm_audit_target_role ON permission_change_audit (target_role);
CREATE INDEX IF NOT EXISTS idx_perm_audit_target_user ON permission_change_audit (target_user_id);

-- Prevent modification or deletion of permission_change_audit rows
CREATE OR REPLACE FUNCTION prevent_permission_audit_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'permission_change_audit is append-only and cannot be modified or deleted';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_permission_audit_immutable ON permission_change_audit;
CREATE TRIGGER trg_permission_audit_immutable
  BEFORE UPDATE OR DELETE ON permission_change_audit
  FOR EACH ROW
  EXECUTE FUNCTION prevent_permission_audit_mutation();
