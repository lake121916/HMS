import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import api from '../../services/api';
import { useToast } from '../../contexts/ToastContext';
import { GovSectionCard } from './GovernanceDashboardUI';
import {
  ShieldCheck, Lock, AlertTriangle, CheckCircle2, ArrowRight,
  UserCog, History, X, Search,
} from 'lucide-react';

interface RoleEntry {
  roleKey: string;
  displayName: string;
  scope: string;
  permissions: string[];
  totalUsers: number;
  activeUsers: number;
}

interface StaffUser {
  id: number;
  email: string;
  role: string;
  full_name?: string;
  is_active: boolean;
}

export const DynamicPermissionsPanel: React.FC = () => {
  const { showToast } = useToast();
  const [roles, setRoles] = useState<RoleEntry[]>([]);
  const [allPermissions, setAllPermissions] = useState<string[]>([]);
  const [exclusiveSet, setExclusiveSet] = useState<Set<string>>(new Set());
  const [selectedRoleKey, setSelectedRoleKey] = useState<string>('hospital_manager');
  const [draftPerms, setDraftPerms] = useState<string[]>([]);
  const [permSearch, setPermSearch] = useState('');
  const [loading, setLoading] = useState(true);

  // Confirmation dialog state
  const [showConfirm, setShowConfirm] = useState(false);
  const [changeReason, setChangeReason] = useState('');
  const [saving, setSaving] = useState(false);

  // Individual user override state
  const [staffUsers, setStaffUsers] = useState<StaffUser[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string>('');
  const [userState, setUserState] = useState<{
    user: StaffUser;
    rolePermissions: string[];
    grants: string[];
    denials: string[];
    effectivePermissions: string[];
    authzVersion: number;
  } | null>(null);
  const [draftGrants, setDraftGrants] = useState<string[]>([]);
  const [draftDenials, setDraftDenials] = useState<string[]>([]);
  const [overrideReason, setOverrideReason] = useState('');
  const [savingUser, setSavingUser] = useState(false);

  // Immutable audit history
  const [auditRows, setAuditRows] = useState<any[]>([]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [rolesRes, usersRes, auditRes] = await Promise.all([
        api.get('/admin/roles'),
        api.get('/admin/users'),
        api.get('/admin/permissions/audit?limit=30'),
      ]);
      const rd = rolesRes.data?.data || {};
      const loadedRoles: RoleEntry[] = rd.roles || [];
      setRoles(loadedRoles);
      setAllPermissions(rd.allPermissions || []);
      setExclusiveSet(new Set(rd.superAdminExclusivePermissions || []));
      setStaffUsers(usersRes.data?.data?.users || []);
      setAuditRows(auditRes.data?.data?.audit || []);

      const active = loadedRoles.find((r) => r.roleKey === selectedRoleKey) || loadedRoles[0];
      if (active) {
        setSelectedRoleKey(active.roleKey);
        setDraftPerms([...active.permissions]);
      }
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to load dynamic RBAC data');
    } finally {
      setLoading(false);
    }
  }, [selectedRoleKey, showToast]);

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedRole = roles.find((r) => r.roleKey === selectedRoleKey) || null;
  const prevPerms = selectedRole?.permissions || [];
  const addedPerms = draftPerms.filter((p) => !prevPerms.includes(p)).sort();
  const removedPerms = prevPerms.filter((p) => !draftPerms.includes(p)).sort();
  const hasRoleChanges = addedPerms.length > 0 || removedPerms.length > 0;

  const selectRole = (roleKey: string) => {
    setSelectedRoleKey(roleKey);
    const r = roles.find((x) => x.roleKey === roleKey);
    setDraftPerms(r ? [...r.permissions] : []);
  };

  const toggleRolePerm = (perm: string) => {
    if (selectedRoleKey !== 'super_admin' && exclusiveSet.has(perm)) return;
    if (selectedRoleKey === 'super_admin' && (perm === 'admin:roles' || perm === 'admin:users')) return;
    setDraftPerms((prev) => (prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]));
  };

  const handleConfirmSaveRole = async () => {
    if (!selectedRole || !changeReason.trim()) {
      showToast('error', 'Please enter a reason for this permission change.');
      return;
    }
    setSaving(true);
    try {
      const res = await api.put(`/admin/roles/${selectedRole.roleKey}/permissions`, {
        permissions: draftPerms,
        reason: changeReason.trim(),
      });
      showToast('success', res.data?.message || 'Role permissions synchronized.');
      setShowConfirm(false);
      setChangeReason('');
      await loadAll();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to update role permissions');
    } finally {
      setSaving(false);
    }
  };

  const loadUserOverrides = async (uid: string) => {
    setSelectedUserId(uid);
    if (!uid) {
      setUserState(null);
      return;
    }
    try {
      const res = await api.get(`/admin/users/${uid}/permissions`);
      const d = res.data?.data;
      setUserState(d);
      setDraftGrants([...(d?.grants || [])]);
      setDraftDenials([...(d?.denials || [])]);
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to load user overrides');
    }
  };

  const cycleUserOverride = (perm: string) => {
    if (!userState) return;
    if (userState.user.role !== 'super_admin' && exclusiveSet.has(perm)) return;
    const isInherited = userState.rolePermissions.includes(perm);
    const isGranted = draftGrants.includes(perm);
    const isDenied = draftDenials.includes(perm);

    if (isInherited) {
      // Inherited -> toggle Deny
      setDraftDenials(isDenied ? draftDenials.filter((p) => p !== perm) : [...draftDenials, perm]);
      setDraftGrants(draftGrants.filter((p) => p !== perm));
    } else {
      // Not inherited -> toggle Grant
      setDraftGrants(isGranted ? draftGrants.filter((p) => p !== perm) : [...draftGrants, perm]);
      setDraftDenials(draftDenials.filter((p) => p !== perm));
    }
  };

  const saveUserOverrides = async () => {
    if (!userState) return;
    if (!overrideReason.trim()) {
      showToast('error', 'Please document a reason for the individual override.');
      return;
    }
    setSavingUser(true);
    try {
      await api.put(`/admin/users/${userState.user.id}/permissions`, {
        grants: draftGrants,
        denials: draftDenials,
        reason: overrideReason.trim(),
      });
      showToast('success', `Saved permission overrides for ${userState.user.email}.`);
      setOverrideReason('');
      await loadUserOverrides(String(userState.user.id));
      await loadAll();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to save user overrides');
    } finally {
      setSavingUser(false);
    }
  };

  const filteredPermissions = allPermissions.filter(
    (p) => !permSearch.trim() || p.toLowerCase().includes(permSearch.trim().toLowerCase())
  );

  const previewEffective = userState
    ? Array.from(new Set([...userState.rolePermissions, ...draftGrants])).filter(
        (p) => !draftDenials.includes(p) && (userState.user.role === 'super_admin' || !exclusiveSet.has(p))
      ).sort()
    : [];

  return (
    <div className="space-y-5">
      {/* 1. Role Permission Editor */}
      <GovSectionCard
        title="Dynamic Role-Permission Management"
        subtitle="Changes are persisted transactionally, increment users.authz_version, invalidate cached tokens immediately, and emit live Socket.IO updates."
        actions={
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={permSearch}
                onChange={(e) => setPermSearch(e.target.value)}
                placeholder="Filter permissions..."
                className="pl-8 pr-3 py-1.5 rounded-xl border border-border bg-background text-xs"
              />
            </div>
            <button
              type="button"
              disabled={!hasRoleChanges || saving}
              onClick={() => setShowConfirm(true)}
              className="px-3.5 py-1.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold disabled:opacity-40 cursor-pointer"
            >
              Review &amp; Save ({addedPerms.length + removedPerms.length})
            </button>
          </div>
        }
      >
        {loading ? (
          <p className="text-xs text-muted-foreground py-6 text-center">Loading roles &amp; permissions...</p>
        ) : (
          <div className="space-y-4">
            {/* Role selector pills */}
            <div className="flex flex-wrap gap-2">
              {roles.map((r) => (
                <button
                  key={r.roleKey}
                  type="button"
                  onClick={() => selectRole(r.roleKey)}
                  className={`px-3 py-2 rounded-xl border text-left transition cursor-pointer ${
                    selectedRoleKey === r.roleKey
                      ? 'bg-primary/10 border-primary text-primary'
                      : 'bg-muted/20 border-border hover:bg-muted/50'
                  }`}
                >
                  <div className="text-xs font-bold">{r.displayName}</div>
                  <div className="text-[10px] text-muted-foreground font-mono">
                    {r.roleKey} · {r.activeUsers}/{r.totalUsers} users
                  </div>
                </button>
              ))}
            </div>

            {selectedRole && (
              <div className="p-3 rounded-xl bg-muted/30 border border-border text-xs flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-bold">{selectedRole.displayName}</span>{' '}
                  <span className="text-muted-foreground">— {selectedRole.scope}</span>
                </div>
                <div className="flex items-center gap-2 text-[11px]">
                  <span>Affected users: <strong>{selectedRole.totalUsers}</strong></span>
                  <span className="text-emerald-600 font-semibold">+{addedPerms.length} added</span>
                  <span className="text-rose-600 font-semibold">−{removedPerms.length} removed</span>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-96 overflow-y-auto pr-1">
              {filteredPermissions.map((perm) => {
                const checked = draftPerms.includes(perm);
                const isExclusive = exclusiveSet.has(perm);
                const locked =
                  (selectedRoleKey !== 'super_admin' && isExclusive) ||
                  (selectedRoleKey === 'super_admin' && (perm === 'admin:roles' || perm === 'admin:users'));
                const isAdded = checked && !prevPerms.includes(perm);
                const isRemoved = !checked && prevPerms.includes(perm);

                return (
                  <label
                    key={perm}
                    className={`flex items-center gap-2 p-2 rounded-lg border text-[11px] font-mono transition ${
                      locked
                        ? 'opacity-60 bg-muted/30 border-border cursor-not-allowed'
                        : isAdded
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-400 cursor-pointer'
                        : isRemoved
                        ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-400 cursor-pointer'
                        : checked
                        ? 'bg-primary/5 border-primary/40 cursor-pointer'
                        : 'border-border hover:bg-muted/30 cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={locked}
                      onChange={() => toggleRolePerm(perm)}
                      className="rounded"
                    />
                    <span className="truncate flex-1">{perm}</span>
                    {isExclusive && (
                      <span title="Super Admin Exclusive"><Lock className="w-3 h-3 text-amber-600 shrink-0" /></span>
                    )}
                  </label>
                );
              })}
            </div>

            <div className="flex justify-end">
              <Link to="/admin/roles" className="text-xs font-semibold text-primary hover:underline inline-flex items-center gap-1">
                Detailed Role Descriptions <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>
        )}
      </GovSectionCard>

      {/* 2. Individual User Permission Overrides */}
      <GovSectionCard
        title="Individual User Permission Overrides"
        subtitle="Effective Permissions = Role Permissions + Individual Grants − Individual Denials. Super Admin exclusivity cannot be bypassed."
      >
        <div className="flex flex-col sm:flex-row gap-3 mb-4 text-xs">
          <select
            value={selectedUserId}
            onChange={(e) => loadUserOverrides(e.target.value)}
            className="flex-1 px-3 py-2 rounded-xl border border-border bg-background"
          >
            <option value="">Select a staff account to inspect or override...</option>
            {staffUsers
              .filter((u) => u.role !== 'patient')
              .map((u) => (
                <option key={u.id} value={u.id}>
                  {u.full_name || u.email} — {u.role === 'hospital_manager' ? 'Medical Director' : u.role} ({u.email})
                </option>
              ))}
          </select>
          {userState && (
            <div className="px-3 py-2 rounded-xl bg-muted/40 border border-border font-mono text-[11px] flex items-center gap-2">
              <UserCog className="w-3.5 h-3.5 text-primary" />
              authz_version: v{userState.authzVersion} · {previewEffective.length} effective
            </div>
          )}
        </div>

        {userState && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2 text-[11px]">
              <span className="px-2 py-0.5 rounded bg-muted border border-border">Inherited: {userState.rolePermissions.length}</span>
              <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-300">Grants: {draftGrants.length}</span>
              <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300">Denials: {draftDenials.length}</span>
              <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 border border-blue-300">Effective: {previewEffective.length}</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-64 overflow-y-auto pr-1">
              {filteredPermissions.map((perm) => {
                const isExclusive = exclusiveSet.has(perm);
                const locked = userState.user.role !== 'super_admin' && isExclusive;
                const inherited = userState.rolePermissions.includes(perm);
                const granted = draftGrants.includes(perm);
                const denied = draftDenials.includes(perm);
                return (
                  <button
                    key={perm}
                    type="button"
                    disabled={locked}
                    onClick={() => cycleUserOverride(perm)}
                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px] font-mono text-left transition ${
                      locked
                        ? 'opacity-50 cursor-not-allowed border-border'
                        : denied
                        ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-400 text-rose-700 cursor-pointer'
                        : granted
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-400 text-emerald-700 cursor-pointer'
                        : inherited
                        ? 'bg-blue-50/60 dark:bg-blue-950/20 border-blue-300 cursor-pointer'
                        : 'border-border hover:bg-muted/30 cursor-pointer'
                    }`}
                  >
                    <span className="truncate">{perm}</span>
                    <span className="text-[9px] uppercase font-bold shrink-0">
                      {denied ? 'DENY' : granted ? 'GRANT' : inherited ? 'ROLE' : '—'}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col sm:flex-row gap-2 pt-2">
              <input
                type="text"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="Reason for individual permission override (required for audit log)..."
                className="flex-1 px-3 py-2 rounded-xl border border-border bg-background text-xs"
              />
              <button
                type="button"
                disabled={savingUser}
                onClick={saveUserOverrides}
                className="px-4 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold cursor-pointer disabled:opacity-50"
              >
                {savingUser ? 'Saving...' : 'Save User Overrides'}
              </button>
            </div>
          </div>
        )}
      </GovSectionCard>

      {/* 3. Immutable Permission Change Audit History */}
      <GovSectionCard
        title="Permission Change Audit History"
        subtitle="Append-only PostgreSQL audit table (permission_change_audit) protected by immutability trigger"
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-border text-[11px] uppercase text-muted-foreground">
                <th className="py-2 pr-3">Actor</th>
                <th className="py-2 pr-3">Scope / Target</th>
                <th className="py-2 pr-3">Affected</th>
                <th className="py-2 pr-3">Added / Removed</th>
                <th className="py-2 pr-3">Reason</th>
                <th className="py-2">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {auditRows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-muted-foreground">
                    <History className="w-5 h-5 mx-auto mb-1 opacity-40" />
                    No permission changes recorded yet.
                  </td>
                </tr>
              ) : (
                auditRows.map((row) => (
                  <tr key={row.id} className="hover:bg-muted/20">
                    <td className="py-2 pr-3 font-medium">{row.actor_email || 'System'}</td>
                    <td className="py-2 pr-3 font-mono text-[11px]">
                      {row.scope === 'role' ? `role:${row.target_role}` : `user:${row.target_user_email || row.target_user_id}`}
                    </td>
                    <td className="py-2 pr-3">{row.affected_user_count}</td>
                    <td className="py-2 pr-3">
                      <span className="text-emerald-600 font-semibold">+{(row.added_permissions || []).length}</span>{' / '}
                      <span className="text-rose-600 font-semibold">−{(row.removed_permissions || []).length}</span>
                    </td>
                    <td className="py-2 pr-3 text-muted-foreground max-w-[240px] truncate">{row.reason}</td>
                    <td className="py-2 text-muted-foreground whitespace-nowrap">
                      {new Date(row.created_at).toLocaleString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </GovSectionCard>

      {/* Confirmation Modal */}
      {showConfirm && selectedRole && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                {removedPerms.length > 0 ? (
                  <AlertTriangle className="w-5 h-5 text-amber-500" />
                ) : (
                  <ShieldCheck className="w-5 h-5 text-primary" />
                )}
                <h3 className="font-bold text-sm">Confirm Role Permission Synchronization</h3>
              </div>
              <button type="button" onClick={() => setShowConfirm(false)} className="text-muted-foreground hover:text-foreground cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2 p-3 rounded-xl bg-muted/40 border border-border">
                <div>Affected Role: <strong className="font-mono">{selectedRole.displayName}</strong></div>
                <div>Affected Users: <strong>{selectedRole.totalUsers}</strong></div>
                <div>Previous Count: <strong>{prevPerms.length}</strong></div>
                <div>New Count: <strong>{draftPerms.length}</strong></div>
              </div>

              {addedPerms.length > 0 && (
                <div>
                  <div className="font-bold text-emerald-700 mb-1 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" /> Permissions Being Added ({addedPerms.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {addedPerms.map((p) => (
                      <span key={p} className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-mono text-[10px]">+{p}</span>
                    ))}
                  </div>
                </div>
              )}

              {removedPerms.length > 0 && (
                <div>
                  <div className="font-bold text-rose-700 mb-1 flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" /> Permissions Being Revoked ({removedPerms.length})
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {removedPerms.map((p) => (
                      <span key={p} className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-mono text-[10px]">−{p}</span>
                    ))}
                  </div>
                  <p className="mt-1.5 text-[11px] text-rose-700">
                    Revoked permissions will be immediately denied on backend APIs and synchronized to all {selectedRole.totalUsers} active user session(s).
                  </p>
                </div>
              )}

              <div>
                <label className="block font-bold mb-1">Reason for Change (Required for Audit Log) *</label>
                <textarea
                  rows={2}
                  required
                  value={changeReason}
                  onChange={(e) => setChangeReason(e.target.value)}
                  placeholder="Explain the security or operational reason for this permission change..."
                  className="w-full px-3 py-2 rounded-xl border border-border bg-background"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowConfirm(false)} className="px-4 py-2 rounded-xl border border-border font-semibold cursor-pointer">
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving || !changeReason.trim()}
                  onClick={handleConfirmSaveRole}
                  className="px-4 py-2 rounded-xl bg-primary text-primary-foreground font-bold disabled:opacity-50 cursor-pointer"
                >
                  {saving ? 'Synchronizing...' : 'Confirm & Synchronize'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DynamicPermissionsPanel;
