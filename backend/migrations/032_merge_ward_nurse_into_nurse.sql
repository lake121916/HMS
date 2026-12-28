-- Migration 032: Merge ward_nurse into unified nurse role (Triage, Vitals & Ward Care)
-- Preserves all accounts and history; no user is deleted.

-- 1. Migrate any ward_nurse user accounts into unified nurse role & bump authz_version
UPDATE users
SET role = 'nurse',
    authz_version = COALESCE(authz_version, 1) + 1,
    updated_at = NOW()
WHERE role = 'ward_nurse';

-- 2. Ensure migrated nurse accounts have a profile row in nurses table
INSERT INTO nurses (user_id, first_name, last_name, email, phone, license_number, is_available)
SELECT u.id,
       COALESCE(NULLIF(u.first_name, ''), split_part(u.email, '@', 1)),
       COALESCE(NULLIF(u.last_name, ''), 'Nurse'),
       u.email,
       COALESCE(u.phone, ''),
       'NUR-' || u.id::text,
       true
FROM users u
WHERE u.role = 'nurse'
  AND NOT EXISTS (SELECT 1 FROM nurses n WHERE n.user_id = u.id)
ON CONFLICT DO NOTHING;

-- 3. Merge all ward_nurse permissions into nurse role_permissions
INSERT INTO role_permissions (role_key, permission_key)
SELECT 'nurse', permission_key
FROM role_permissions
WHERE role_key = 'ward_nurse'
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- Ensure nurse has admissions:discharge
INSERT INTO role_permissions (role_key, permission_key)
VALUES ('nurse', 'admissions:discharge')
ON CONFLICT (role_key, permission_key) DO NOTHING;

-- 4. Remove deprecated ward_nurse role_permissions rows
DELETE FROM role_permissions WHERE role_key = 'ward_nurse';

-- 5. Audit the role consolidation
INSERT INTO permission_change_audit
  (scope, target_role, affected_user_count, previous_permissions, new_permissions, added_permissions, removed_permissions, reason)
VALUES (
  'role',
  'nurse',
  (SELECT COUNT(*)::int FROM users WHERE role = 'nurse'),
  '[]'::jsonb,
  COALESCE((SELECT jsonb_agg(permission_key ORDER BY permission_key) FROM role_permissions WHERE role_key = 'nurse'), '[]'::jsonb),
  '["admissions:discharge"]'::jsonb,
  '[]'::jsonb,
  'Merged ward_nurse, nurse, and triage into one unified nurse role'
);
