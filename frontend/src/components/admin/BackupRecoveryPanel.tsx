import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Database, Download, ShieldCheck, RotateCcw, Trash2, Plus, RefreshCw,
  CheckCircle2, AlertTriangle, Loader2, X, Copy, Check, HardDrive, Clock,
  Search, FileJson, Archive, Eye
} from 'lucide-react';
import api from '../../services/api';
import { useToast } from '../../contexts/ToastContext';

interface BackupRecord {
  id: number;
  backup_code: string;
  backup_type: 'full_snapshot' | 'selected_tables' | 'schema_metadata';
  status: 'completed' | 'verified' | 'restored' | 'failed';
  included_tables: string[];
  row_counts: Record<string, number>;
  total_rows: number;
  size_bytes: number;
  checksum_sha256: string;
  storage_mode: string;
  notes?: string | null;
  last_verified_at?: string | null;
  last_restored_at?: string | null;
  created_at: string;
  created_by_name?: string | null;
  created_by_email?: string | null;
}

interface BackupSummary {
  database_size: string;
  total_backups: number;
  verified_backups: number;
  last_backup_at?: string | null;
  last_restored_at?: string | null;
}

interface TableInfo {
  name: string;
  rowCount: number;
  sizeBytes: number;
  restorable: boolean;
  protectedNote?: string | null;
}

interface BackupRecoveryPanelProps {
  onQuickIntegrityCheck?: () => void;
  verifyingQuick?: boolean;
  lastQuickSnapshot?: any;
}

const formatBytes = (bytes: number): string => {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

const STATUS_BADGE: Record<string, string> = {
  completed: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800',
  verified: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
  restored: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800',
  failed: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
};

const TYPE_LABEL: Record<string, string> = {
  full_snapshot: 'Full Snapshot',
  selected_tables: 'Selected Tables',
  schema_metadata: 'Schema Only',
};

export const BackupRecoveryPanel: React.FC<BackupRecoveryPanelProps> = ({
  onQuickIntegrityCheck,
  verifyingQuick = false,
  lastQuickSnapshot,
}) => {
  const { showToast } = useToast();

  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [summary, setSummary] = useState<BackupSummary>({
    database_size: '—',
    total_backups: 0,
    verified_backups: 0,
    last_backup_at: null,
    last_restored_at: null,
  });
  const [tables, setTables] = useState<TableInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [tablesLoading, setTablesLoading] = useState(false);

  // Create Backup modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [backupType, setBackupType] = useState<'full_snapshot' | 'selected_tables' | 'schema_metadata'>('full_snapshot');
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [tableSearch, setTableSearch] = useState('');
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);

  // Row action states
  const [verifyingId, setVerifyingId] = useState<number | null>(null);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BackupRecord | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Restore modal
  const [restoreTarget, setRestoreTarget] = useState<BackupRecord | null>(null);
  const [restoreTables, setRestoreTables] = useState<string[]>([]);
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [restoring, setRestoring] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<{
    totalRows: number;
    tables: Record<string, { snapshotRows: number; restoredRows: number; mode?: string; skipped?: string }>;
  } | null>(null);

  const loadBackups = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/admin/backups');
      setBackups(res.data?.data?.backups || []);
      if (res.data?.data?.summary) setSummary(res.data.data.summary);
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to load backup history.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  const loadTables = useCallback(async () => {
    setTablesLoading(true);
    try {
      const res = await api.get('/admin/backups/tables');
      setTables(res.data?.data?.tables || []);
    } catch {
      setTables([]);
    } finally {
      setTablesLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBackups();
  }, [loadBackups]);

  const openCreateModal = () => {
    setBackupType('full_snapshot');
    setSelectedTables([]);
    setTableSearch('');
    setNotes('');
    setShowCreateModal(true);
    if (tables.length === 0) loadTables();
  };

  const filteredTables = useMemo(() => {
    const q = tableSearch.trim().toLowerCase();
    if (!q) return tables;
    return tables.filter((t) => t.name.toLowerCase().includes(q));
  }, [tables, tableSearch]);

  const toggleTable = (name: string) => {
    setSelectedTables((prev) =>
      prev.includes(name) ? prev.filter((t) => t !== name) : [...prev, name]
    );
  };

  const handleCreateBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (backupType === 'selected_tables' && selectedTables.length === 0) {
      showToast('warning', 'Please select at least one table to back up.');
      return;
    }
    setCreating(true);
    try {
      const res = await api.post('/admin/backups', {
        backupType,
        tables: backupType === 'selected_tables' ? selectedTables : undefined,
        notes: notes.trim() || undefined,
      });
      showToast('success', res.data?.message || 'Backup created successfully.');
      setShowCreateModal(false);
      await loadBackups();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to create backup.');
    } finally {
      setCreating(false);
    }
  };

  const handleVerify = async (backup: BackupRecord) => {
    setVerifyingId(backup.id);
    try {
      const res = await api.post(`/admin/backups/${backup.id}/verify`);
      showToast('success', res.data?.message || 'Checksum verification passed.');
      await loadBackups();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Backup verification failed.');
      await loadBackups();
    } finally {
      setVerifyingId(null);
    }
  };

  const handleDownload = async (backup: BackupRecord, format: 'gz' | 'json') => {
    const key = `${backup.id}-${format}`;
    setDownloadingKey(key);
    try {
      const res = await api.get(`/admin/backups/${backup.id}/download`, {
        params: { format },
        responseType: 'blob',
      });
      const url = window.URL.createObjectURL(new Blob([res.data]));
      const a = document.createElement('a');
      a.href = url;
      a.download = format === 'json' ? `${backup.backup_code}.json` : `${backup.backup_code}.json.gz`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      showToast('success', `Downloaded ${a.download}`);
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to download backup.');
    } finally {
      setDownloadingKey(null);
    }
  };

  const openRestoreModal = (backup: BackupRecord) => {
    setRestoreTarget(backup);
    const protectedSet = new Set(['audit_logs', 'system_backups', 'refresh_tokens', 'schema_migrations', 'users']);
    const restorable = (backup.included_tables || []).filter((t) => !protectedSet.has(t));
    setRestoreTables(restorable);
    setConfirmPhrase('');
    setDryRunResult(null);
  };

  const handleDryRun = async () => {
    if (!restoreTarget || restoreTables.length === 0) {
      showToast('warning', 'Select at least one table to preview.');
      return;
    }
    setRestoring(true);
    try {
      const res = await api.post(`/admin/backups/${restoreTarget.id}/restore`, {
        tables: restoreTables,
        dryRun: true,
      });
      setDryRunResult(res.data?.data || null);
      showToast('info', res.data?.message || 'Dry-run preview ready.');
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Dry-run preview failed.');
    } finally {
      setRestoring(false);
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget) return;
    const expected = `RESTORE ${restoreTarget.backup_code}`;
    if (confirmPhrase.trim() !== expected) {
      showToast('warning', `Type exactly "${expected}" to confirm recovery.`);
      return;
    }
    setRestoring(true);
    try {
      const res = await api.post(`/admin/backups/${restoreTarget.id}/restore`, {
        tables: restoreTables,
        confirmPhrase: confirmPhrase.trim(),
        dryRun: false,
      });
      showToast('success', res.data?.message || 'Recovery completed successfully.');
      setRestoreTarget(null);
      await loadBackups();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Recovery failed and was rolled back.');
    } finally {
      setRestoring(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.delete(`/admin/backups/${deleteTarget.id}`);
      showToast('success', `Backup ${deleteTarget.backup_code} deleted.`);
      setDeleteTarget(null);
      await loadBackups();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to delete backup.');
    } finally {
      setDeleting(false);
    }
  };

  const copyChecksum = (b: BackupRecord) => {
    navigator.clipboard.writeText(b.checksum_sha256).catch(() => {});
    setCopiedId(b.id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <div className="space-y-5">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground">Total Snapshots</span>
            <Archive className="w-4 h-4 text-primary" />
          </div>
          <p className="text-2xl font-black text-foreground mt-1.5">{summary.total_backups}</p>
          <p className="text-[11px] text-muted-foreground mt-0.5">{summary.verified_backups} verified / restored</p>
        </div>
        <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground">Database Size</span>
            <HardDrive className="w-4 h-4 text-teal-600" />
          </div>
          <p className="text-2xl font-black text-foreground mt-1.5">{summary.database_size}</p>
          <p className="text-[11px] text-muted-foreground mt-0.5">Live PostgreSQL (Neon)</p>
        </div>
        <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground">Last Backup</span>
            <Clock className="w-4 h-4 text-amber-500" />
          </div>
          <p className="text-sm font-bold text-foreground mt-2">
            {summary.last_backup_at ? new Date(summary.last_backup_at).toLocaleString() : 'Never'}
          </p>
          <p className="text-[11px] text-muted-foreground mt-0.5">Gzipped + SHA-256</p>
        </div>
        <div className="rounded-2xl border border-border bg-card p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground">Last Recovery</span>
            <RotateCcw className="w-4 h-4 text-indigo-600" />
          </div>
          <p className="text-sm font-bold text-foreground mt-2">
            {summary.last_restored_at ? new Date(summary.last_restored_at).toLocaleString() : 'None recorded'}
          </p>
          <p className="text-[11px] text-muted-foreground mt-0.5">Transactional upsert</p>
        </div>
      </div>

      {/* Main Panel */}
      <div className="rounded-2xl border border-border bg-card shadow-2xs overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm sm:text-base font-extrabold text-foreground flex items-center gap-2">
              <Database className="w-4 h-4 text-primary" />
              Backup &amp; Recovery Center
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              Create compressed snapshots, verify SHA-256 integrity, download JSON/gzip archives, and run safe dry-run or transactional recovery.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {onQuickIntegrityCheck && (
              <button
                type="button"
                onClick={onQuickIntegrityCheck}
                disabled={verifyingQuick}
                className="h-9 px-3 rounded-xl border border-border bg-background text-xs font-semibold text-foreground hover:bg-muted flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <ShieldCheck className={`w-3.5 h-3.5 text-emerald-600 ${verifyingQuick ? 'animate-spin' : ''}`} />
                {verifyingQuick ? 'Checking...' : 'Quick Metadata Check'}
              </button>
            )}
            <button
              type="button"
              onClick={loadBackups}
              disabled={loading}
              className="h-9 px-3 rounded-xl border border-border bg-background text-xs font-semibold text-foreground hover:bg-muted flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={openCreateModal}
              className="h-9 px-4 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Create Backup
            </button>
          </div>
        </div>

        {/* Security Notice */}
        <div className="mx-4 sm:mx-5 mt-4 p-3 rounded-xl border border-blue-200 bg-blue-50/70 dark:border-blue-900 dark:bg-blue-950/30 text-[11px] text-blue-900 dark:text-blue-200 flex items-start gap-2">
          <ShieldCheck className="w-4 h-4 text-primary shrink-0 mt-0.5" />
          <div>
            <strong>Security Guarantee:</strong> Database credentials, password hashes, and refresh tokens are never included in backups. Arbitrary SQL execution is disabled, and recovery uses safe non-destructive <code className="font-mono">ON CONFLICT DO UPDATE</code> transactions while protecting immutable <code className="font-mono">audit_logs</code> and <code className="font-mono">users</code>.
          </div>
        </div>

        {lastQuickSnapshot && (
          <div className="mx-4 sm:mx-5 mt-3 p-3.5 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/20 text-xs">
            <div className="font-bold text-emerald-800 dark:text-emerald-300 mb-1.5">
              Latest Quick Metadata Check ({new Date(lastQuickSnapshot.verifiedAt).toLocaleString()})
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div>Users: <strong>{lastQuickSnapshot.users}</strong></div>
              <div>Patients: <strong>{lastQuickSnapshot.patients}</strong></div>
              <div>Encounters: <strong>{lastQuickSnapshot.encounters}</strong></div>
              <div>Admissions: <strong>{lastQuickSnapshot.admissions}</strong></div>
              <div>Invoices: <strong>{lastQuickSnapshot.invoices}</strong></div>
              <div>Payments: <strong>{lastQuickSnapshot.payments}</strong></div>
              <div>Audit Logs: <strong>{lastQuickSnapshot.audit_logs}</strong></div>
              <div>DB Size: <strong>{lastQuickSnapshot.database_size}</strong></div>
            </div>
          </div>
        )}

        {/* History Table */}
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-muted/40 border-y border-border text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                <th className="px-4 py-3">Backup</th>
                <th className="px-4 py-3">Type</th>
                <th className="px-4 py-3">Scope</th>
                <th className="px-4 py-3">Size &amp; Checksum</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {loading && backups.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-muted-foreground">
                    <Loader2 className="w-5 h-5 animate-spin text-primary mx-auto mb-2" />
                    Loading backups...
                  </td>
                </tr>
              ) : backups.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-muted-foreground">
                    <Database className="w-9 h-9 mx-auto mb-2 opacity-40" />
                    <p className="font-bold text-foreground">No snapshots created yet</p>
                    <p className="text-[11px] mt-0.5">Click <strong>Create Backup</strong> to capture your first verified PostgreSQL snapshot.</p>
                  </td>
                </tr>
              ) : (
                backups.map((b) => (
                  <tr key={b.id} className="hover:bg-muted/30 transition-colors">
                    <td className="px-4 py-3">
                      <div className="font-mono font-bold text-foreground">{b.backup_code}</div>
                      {b.notes && <div className="text-[11px] text-muted-foreground truncate max-w-[180px]" title={b.notes}>{b.notes}</div>}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="font-semibold text-foreground">{TYPE_LABEL[b.backup_type] || b.backup_type}</span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="font-semibold text-foreground">{b.included_tables?.length || 0} tables</div>
                      <div className="text-[11px] text-muted-foreground">{(b.total_rows || 0).toLocaleString()} rows</div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="font-semibold text-foreground">{formatBytes(b.size_bytes)}</div>
                      <button
                        type="button"
                        onClick={() => copyChecksum(b)}
                        className="inline-flex items-center gap-1 text-[10px] font-mono text-muted-foreground hover:text-primary cursor-pointer"
                        title={`SHA-256: ${b.checksum_sha256}`}
                      >
                        <span>{b.checksum_sha256.slice(0, 12)}…</span>
                        {copiedId === b.id ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      </button>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold border capitalize ${STATUS_BADGE[b.status] || STATUS_BADGE.completed}`}>
                        {b.status}
                      </span>
                      {b.last_verified_at && (
                        <div className="text-[10px] text-emerald-600 dark:text-emerald-400 mt-0.5">
                          Verified {new Date(b.last_verified_at).toLocaleDateString()}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="text-foreground">{new Date(b.created_at).toLocaleString()}</div>
                      <div className="text-[10px] text-muted-foreground">{b.created_by_name || b.created_by_email || 'Super Admin'}</div>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1 justify-end">
                        <button
                          type="button"
                          disabled={verifyingId === b.id}
                          onClick={() => handleVerify(b)}
                          title="Verify SHA-256 integrity"
                          className="h-7 px-2 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          {verifyingId === b.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <ShieldCheck className="w-3 h-3" />}
                          Verify
                        </button>
                        <button
                          type="button"
                          disabled={downloadingKey === `${b.id}-json`}
                          onClick={() => handleDownload(b, 'json')}
                          title="Download JSON"
                          className="h-7 w-7 rounded-lg border border-border bg-background hover:bg-muted text-foreground inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
                        >
                          {downloadingKey === `${b.id}-json` ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileJson className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          disabled={downloadingKey === `${b.id}-gz`}
                          onClick={() => handleDownload(b, 'gz')}
                          title="Download compressed .json.gz"
                          className="h-7 w-7 rounded-lg border border-border bg-background hover:bg-muted text-foreground inline-flex items-center justify-center cursor-pointer disabled:opacity-50"
                        >
                          {downloadingKey === `${b.id}-gz` ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                        </button>
                        {b.backup_type !== 'schema_metadata' && (
                          <button
                            type="button"
                            onClick={() => openRestoreModal(b)}
                            title="Recover / Restore from this snapshot"
                            className="h-7 px-2 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Restore
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(b)}
                          title="Delete snapshot"
                          className="h-7 w-7 rounded-lg border border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100 inline-flex items-center justify-center cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Create Backup Modal */}
      {showCreateModal && createPortal(
        <div className="fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                <Database className="w-5 h-5 text-primary" /> Create Database Backup
              </h3>
              <button type="button" onClick={() => setShowCreateModal(false)} className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateBackup} className="p-5 space-y-4 text-xs">
              <div>
                <label className="block font-bold mb-1.5">Backup Scope</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {[
                    { id: 'full_snapshot', title: 'Full Snapshot', desc: 'All allowlisted tables + data' },
                    { id: 'selected_tables', title: 'Selected Tables', desc: 'Choose specific tables' },
                    { id: 'schema_metadata', title: 'Schema Only', desc: 'Structure + row counts' },
                  ].map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setBackupType(opt.id as any)}
                      className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                        backupType === opt.id
                          ? 'border-primary bg-primary/10 text-foreground'
                          : 'border-border bg-background hover:bg-muted/40'
                      }`}
                    >
                      <div className="font-bold">{opt.title}</div>
                      <div className="text-[10px] text-muted-foreground mt-0.5">{opt.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {backupType === 'selected_tables' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="font-bold">Select Tables ({selectedTables.length} chosen)</label>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => setSelectedTables(tables.map((t) => t.name))} className="text-[11px] font-semibold text-primary hover:underline cursor-pointer">Select All</button>
                      <button type="button" onClick={() => setSelectedTables([])} className="text-[11px] font-semibold text-muted-foreground hover:underline cursor-pointer">Clear</button>
                    </div>
                  </div>
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={tableSearch}
                      onChange={(e) => setTableSearch(e.target.value)}
                      placeholder="Filter tables..."
                      className="w-full h-8 pl-8 pr-3 rounded-lg border border-border bg-background text-xs"
                    />
                  </div>
                  <div className="max-h-48 overflow-y-auto rounded-xl border border-border divide-y divide-border">
                    {tablesLoading ? (
                      <div className="p-4 text-center text-muted-foreground">Loading tables...</div>
                    ) : (
                      filteredTables.map((t) => (
                        <label key={t.name} className="flex items-center justify-between px-3 py-2 hover:bg-muted/40 cursor-pointer">
                          <span className="flex items-center gap-2 font-mono text-[11px]">
                            <input
                              type="checkbox"
                              checked={selectedTables.includes(t.name)}
                              onChange={() => toggleTable(t.name)}
                            />
                            {t.name}
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            {t.rowCount.toLocaleString()} rows · {formatBytes(t.sizeBytes)}
                          </span>
                        </label>
                      ))
                    )}
                  </div>
                </div>
              )}

              <div>
                <label className="block font-bold mb-1">Backup Note (optional)</label>
                <input
                  type="text"
                  maxLength={500}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="e.g., Pre-migration backup before monthly close"
                  className="w-full h-9 px-3 rounded-xl border border-border bg-background"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button type="button" onClick={() => setShowCreateModal(false)} className="h-9 px-4 rounded-xl border border-border font-semibold cursor-pointer">Cancel</button>
                <button
                  type="submit"
                  disabled={creating}
                  className="h-9 px-4 rounded-xl bg-primary text-primary-foreground font-bold hover:bg-primary/90 flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                >
                  {creating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Database className="w-3.5 h-3.5" />}
                  {creating ? 'Creating Snapshot...' : 'Create Snapshot'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Restore Modal */}
      {restoreTarget && createPortal(
        <div className="fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h3 className="text-base font-bold text-foreground flex items-center gap-2">
                <RotateCcw className="w-5 h-5 text-indigo-600" /> Safe Recovery: {restoreTarget.backup_code}
              </h3>
              <button type="button" onClick={() => setRestoreTarget(null)} className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs">
              <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
                <div>
                  Recovery runs inside a PostgreSQL transaction using non-destructive <strong>upsert</strong> (<code className="font-mono">ON CONFLICT DO UPDATE</code>). If any table fails, the entire recovery rolls back automatically. Protected tables (<code className="font-mono">audit_logs</code>, <code className="font-mono">users</code>, <code className="font-mono">system_backups</code>) are excluded.
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="font-bold">Tables to Recover ({restoreTables.length})</label>
                  <button
                    type="button"
                    onClick={handleDryRun}
                    disabled={restoring || restoreTables.length === 0}
                    className="h-7 px-3 rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-700 font-bold hover:bg-indigo-100 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Eye className="w-3 h-3" /> Preview (Dry Run)
                  </button>
                </div>
                <div className="max-h-40 overflow-y-auto rounded-xl border border-border divide-y divide-border">
                  {(restoreTarget.included_tables || [])
                    .filter((t) => !['audit_logs', 'system_backups', 'refresh_tokens', 'schema_migrations', 'users'].includes(t))
                    .map((t) => (
                      <label key={t} className="flex items-center justify-between px-3 py-1.5 hover:bg-muted/40 cursor-pointer">
                        <span className="flex items-center gap-2 font-mono text-[11px]">
                          <input
                            type="checkbox"
                            checked={restoreTables.includes(t)}
                            onChange={() =>
                              setRestoreTables((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]))
                            }
                          />
                          {t}
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          {(restoreTarget.row_counts?.[t] || 0).toLocaleString()} rows
                        </span>
                      </label>
                    ))}
                </div>
              </div>

              {dryRunResult && (
                <div className="p-3 rounded-xl border border-emerald-300 bg-emerald-50/60 dark:border-emerald-800 dark:bg-emerald-950/20">
                  <div className="font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    Dry-Run Verified: {dryRunResult.totalRows.toLocaleString()} row(s) ready to recover
                  </div>
                </div>
              )}

              <div>
                <label className="block font-bold mb-1">
                  Type <code className="font-mono px-1 py-0.5 rounded bg-muted">RESTORE {restoreTarget.backup_code}</code> to confirm *
                </label>
                <input
                  type="text"
                  value={confirmPhrase}
                  onChange={(e) => setConfirmPhrase(e.target.value)}
                  placeholder={`RESTORE ${restoreTarget.backup_code}`}
                  className="w-full h-9 px-3 rounded-xl border border-border bg-background font-mono"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button type="button" onClick={() => setRestoreTarget(null)} className="h-9 px-4 rounded-xl border border-border font-semibold cursor-pointer">Cancel</button>
                <button
                  type="button"
                  disabled={restoring || confirmPhrase.trim() !== `RESTORE ${restoreTarget.backup_code}`}
                  onClick={handleConfirmRestore}
                  className="h-9 px-4 rounded-xl bg-indigo-600 text-white font-bold hover:bg-indigo-700 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {restoring ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                  {restoring ? 'Recovering...' : 'Execute Recovery'}
                </button>
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Delete Snapshot Modal */}
      {deleteTarget && createPortal(
        <div className="fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-sm p-5 space-y-4 text-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-foreground">Delete Snapshot?</h3>
                <p className="text-muted-foreground font-mono mt-0.5">{deleteTarget.backup_code}</p>
              </div>
              <button type="button" onClick={() => setDeleteTarget(null)} className="w-7 h-7 rounded-lg hover:bg-muted flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-muted-foreground">
              This removes the stored snapshot file only. Live PostgreSQL hospital tables are never affected.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDeleteTarget(null)} className="h-9 px-4 rounded-xl border border-border font-semibold cursor-pointer">Cancel</button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDelete}
                className="h-9 px-4 rounded-xl bg-rose-600 text-white font-bold hover:bg-rose-700 disabled:opacity-60 cursor-pointer"
              >
                {deleting ? 'Deleting...' : 'Delete Snapshot'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};

export default BackupRecoveryPanel;
