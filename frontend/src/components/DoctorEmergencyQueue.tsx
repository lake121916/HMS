import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { getHospitalSocket } from '../services/socket';
import { playEmergencyAlertSound, setEmergencyMuted, isEmergencyMuted } from '../utils/emergencyAudio';
import {
  AlertOctagon, Clock, Volume2, VolumeX, ArrowUpRight,
  Wifi, WifiOff, Stethoscope, Check, X, ChevronDown, ChevronUp,
  UserCheck, ShieldAlert
} from 'lucide-react';

export interface EmergencyAlertItem {
  id: number;
  encounter_id: number;
  encounter_number: string;
  encounter_status?: string;
  clinical_status_label?: string;
  alert_status_label?: string;
  patient_id: number;
  mrn?: string;
  temporary_mrn?: string | null;
  is_unidentified?: boolean;
  first_name: string;
  last_name: string;
  date_of_birth?: string;
  gender?: string;
  phone?: string;
  blood_type?: string;
  allergies?: string;
  department_id?: number;
  department_name?: string;
  priority: string;
  triage_priority?: string | null;
  effective_priority?: string;
  reason: string;
  status: 'active' | 'acknowledged' | 'in_assessment' | 'escalated' | 'resolved';
  escalation_level: number;
  escalation_threshold_minutes?: number;
  is_overdue?: boolean;
  wait_since?: string;
  wait_minutes?: number;
  assigned_doctor_id?: number | null;
  assigned_doctor_user_id?: number | null;
  assigned_doctor_name?: string | null;
  acknowledged_by?: number;
  acknowledged_by_name?: string;
  acknowledged_at?: string;
  in_assessment_by?: number;
  in_assessment_by_name?: string;
  in_assessment_at?: string;
  temperature?: number;
  blood_pressure_systolic?: number;
  blood_pressure_diastolic?: number;
  heart_rate?: number;
  respiratory_rate?: number;
  oxygen_saturation?: number;
  chief_complaint?: string;
  preliminary_observations?: string;
  created_at: string;
}

interface Props {
  onSelectEncounter?: (encounterId: number) => void;
  onClaimed?: () => void;
  activeEncounterId?: number;
  hideWhenNormal?: boolean;
}

const getPriorityVisual = (rawPriority?: string | null) => {
  const p = String(rawPriority || 'emergency').toLowerCase().trim();
  if (p === 'resuscitation' || p === 'emergency' || p === 'critical') {
    return {
      tier: 'critical' as const,
      label: p === 'resuscitation' ? 'Resuscitation' : 'Critical',
      border: 'border-l-4 border-l-rose-600',
      badge: 'bg-rose-600 text-white',
      timer: 'text-rose-700 bg-rose-50 dark:bg-rose-950/50 dark:text-rose-300 border-rose-200 dark:border-rose-800',
      dot: 'bg-rose-600',
    };
  }
  if (p === 'urgent') {
    return {
      tier: 'urgent' as const,
      label: 'Urgent',
      border: 'border-l-4 border-l-amber-500',
      badge: 'bg-amber-500 text-white',
      timer: 'text-amber-800 bg-amber-50 dark:bg-amber-950/50 dark:text-amber-300 border-amber-200 dark:border-amber-800',
      dot: 'bg-amber-500',
    };
  }
  return {
    tier: 'normal' as const,
    label: p === 'less_urgent' ? 'Less Urgent' : 'Emergency Info',
    border: 'border-l-4 border-l-primary',
    badge: 'bg-primary text-primary-foreground',
    timer: 'text-primary bg-primary/10 border-primary/25',
    dot: 'bg-primary',
  };
};

const getAlertStatusBadge = (status: string, label?: string) => {
  const s = String(status || '').toLowerCase();
  if (s === 'escalated') {
    return { text: label || 'Escalated', cls: 'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800' };
  }
  if (s === 'acknowledged' || s === 'in_assessment') {
    return { text: label || 'Acknowledged', cls: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800' };
  }
  if (s === 'resolved') {
    return { text: label || 'Resolved', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800' };
  }
  return { text: label || 'New', cls: 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' };
};

export const DoctorEmergencyQueue: React.FC<Props> = ({
  onSelectEncounter,
  onClaimed,
  activeEncounterId,
  hideWhenNormal = false,
}) => {
  const { user } = useAuth();
  const { showToast } = useToast();
  const [alerts, setAlerts] = useState<EmergencyAlertItem[]>([]);
  const [isMuted, setIsMuted] = useState(isEmergencyMuted());
  const [socketConnected, setSocketConnected] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [actionLoading, setActionLoading] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());

  const [resolvingAlert, setResolvingAlert] = useState<EmergencyAlertItem | null>(null);
  const [resolutionNotes, setResolutionNotes] = useState('');

  const [escalatingAlert, setEscalatingAlert] = useState<EmergencyAlertItem | null>(null);
  const [escalationReason, setEscalationReason] = useState('Condition deteriorating / immediate senior physician assistance required');

  const canResolve = ['doctor', 'admin', 'super_admin', 'hospital_manager'].includes(user?.role || '');
  const canClaim = ['doctor', 'admin', 'super_admin', 'hospital_manager'].includes(user?.role || '');

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const fetchActiveAlerts = async () => {
    try {
      const res = await api.get('/emergency/active');
      if (res.data?.success) {
        setAlerts(res.data.data || []);
      }
    } catch {
      // Keep existing state on transient errors
    }
  };

  useEffect(() => {
    fetchActiveAlerts();
    const pollInterval = setInterval(fetchActiveAlerts, 12000);

    const socket = getHospitalSocket(user);
    if (socket) {
      setSocketConnected(socket.connected);
      const onConnect = () => setSocketConnected(true);
      const onDisconnect = () => setSocketConnected(false);
      const onEmergencyAlert = () => {
        playEmergencyAlertSound();
        fetchActiveAlerts();
      };
      const onEmergencyUpdated = () => {
        fetchActiveAlerts();
      };

      socket.on('connect', onConnect);
      socket.on('disconnect', onDisconnect);
      socket.on('emergency:alert', onEmergencyAlert);
      socket.on('emergency:acknowledged', onEmergencyUpdated);
      socket.on('emergency:in_assessment', onEmergencyUpdated);
      socket.on('emergency:escalated', onEmergencyAlert);
      socket.on('emergency:resolved', onEmergencyUpdated);
      socket.on('encounter:status_changed', onEmergencyUpdated);

      return () => {
        clearInterval(pollInterval);
        socket.off('connect', onConnect);
        socket.off('disconnect', onDisconnect);
        socket.off('emergency:alert', onEmergencyAlert);
        socket.off('emergency:acknowledged', onEmergencyUpdated);
        socket.off('emergency:in_assessment', onEmergencyUpdated);
        socket.off('emergency:escalated', onEmergencyAlert);
        socket.off('emergency:resolved', onEmergencyUpdated);
        socket.off('encounter:status_changed', onEmergencyUpdated);
      };
    }

    return () => clearInterval(pollInterval);
  }, [user?.id, user?.role]);

  const handleAcknowledge = async (alertId: number) => {
    setActionLoading(alertId);
    try {
      await api.put(`/emergency/alerts/${alertId}/acknowledge`);
      showToast('success', 'Alert acknowledged — emergency remains active until resolved.');
      await fetchActiveAlerts();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to acknowledge alert');
    } finally {
      setActionLoading(null);
    }
  };

  // Atomic Open & Treat: prevents two doctors from claiming the same emergency encounter
  const handleOpenAndTreat = async (alertItem: EmergencyAlertItem) => {
    const ownedByMe = Boolean(alertItem.assigned_doctor_user_id && Number(alertItem.assigned_doctor_user_id) === Number(user?.id));
    const ownedByOther = Boolean(alertItem.assigned_doctor_id && !ownedByMe);

    if (ownedByOther) {
      showToast('warning', `Already assigned to Dr. ${String(alertItem.assigned_doctor_name || '').replace(/^Dr\.\s*/i, '')}. Opening read-only view.`);
      onSelectEncounter?.(alertItem.encounter_id);
      return;
    }

    setActionLoading(alertItem.id);
    try {
      if (canClaim && !ownedByMe && user?.role === 'doctor') {
        const claimRes = await api.post(`/emergency/encounters/${alertItem.encounter_id}/claim`);
        showToast('success', claimRes.data?.message || 'Emergency case claimed and opened.');
      } else if (alertItem.status === 'active') {
        await api.put(`/emergency/alerts/${alertItem.id}/acknowledge`).catch(() => {});
      }
      onSelectEncounter?.(alertItem.encounter_id);
      onClaimed?.();
      await fetchActiveAlerts();
    } catch (err: any) {
      if (err?.response?.status === 409) {
        showToast('warning', err?.response?.data?.message || 'Another doctor has already claimed this emergency patient.');
        await fetchActiveAlerts();
      } else {
        showToast('error', err?.response?.data?.message || 'Unable to claim emergency case');
      }
    } finally {
      setActionLoading(null);
    }
  };

  const handleEscalateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!escalatingAlert || !escalationReason.trim()) return;
    setActionLoading(escalatingAlert.id);
    try {
      await api.put(`/emergency/alerts/${escalatingAlert.id}/escalate`, { reason: escalationReason.trim() });
      showToast('success', 'Emergency alert escalated to senior clinical team.');
      setEscalatingAlert(null);
      await fetchActiveAlerts();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to escalate alert');
    } finally {
      setActionLoading(null);
    }
  };

  const handleResolveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resolvingAlert || !resolutionNotes.trim()) return;
    setActionLoading(resolvingAlert.id);
    try {
      await api.put(`/emergency/alerts/${resolvingAlert.id}/resolve`, {
        resolution_notes: resolutionNotes.trim(),
      });
      showToast('success', 'Alert resolved. Clinical encounter status and consultation remain unchanged.');
      setResolvingAlert(null);
      setResolutionNotes('');
      await fetchActiveAlerts();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to resolve emergency alert');
    } finally {
      setActionLoading(null);
    }
  };

  const toggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    setEmergencyMuted(next);
    if (!next) playEmergencyAlertSound();
  };

  const formatElapsed = (isoTime: string) => {
    const diffMs = Math.max(0, now - new Date(isoTime).getTime());
    const totalSecs = Math.floor(diffMs / 1000);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    if (mins >= 60) {
      const hrs = Math.floor(mins / 60);
      return `${hrs}h ${mins % 60}m`;
    }
    return `${mins}m ${String(secs).padStart(2, '0')}s`;
  };

  const newCount = alerts.filter((a) => a.status === 'active').length;
  const criticalCount = alerts.filter((a) => getPriorityVisual(a.effective_priority || a.triage_priority || a.priority).tier === 'critical').length;
  const overdueCount = alerts.filter((a) => a.is_overdue).length;

  if (alerts.length === 0) {
    if (hideWhenNormal) return null;
    return (
      <div className="bg-card border border-border rounded-xl px-3.5 py-2 flex items-center justify-between text-xs text-muted-foreground">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-emerald-500" />
          <span className="font-semibold text-foreground">Emergency Alerts:</span>
          <span>0 active alerts</span>
        </div>
        <button
          type="button"
          onClick={toggleMute}
          className="inline-flex items-center gap-1 text-[11px] hover:text-foreground cursor-pointer"
        >
          {isMuted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5 text-emerald-600" />}
          <span>{isMuted ? 'Muted' : 'Sound On'}</span>
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-xl bg-card border border-border shadow-xs overflow-hidden">
      {/* Compact Header Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-slate-50/90 dark:bg-navy-900/90 border-b border-border">
        <div className="flex items-center gap-2 flex-wrap">
          <div className="w-6 h-6 rounded-lg bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
            <AlertOctagon className="w-3.5 h-3.5" />
          </div>
          <span className="text-xs font-extrabold text-foreground tracking-tight">
            Emergency Alerts ({alerts.length})
          </span>
          {criticalCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold">
              {criticalCount} Critical
            </span>
          )}
          {newCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 text-[10px] font-bold">
              {newCount} New
            </span>
          )}
          {overdueCount > 0 && (
            <span className="px-2 py-0.5 rounded-full bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800 text-[10px] font-bold">
              {overdueCount} Overdue
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-semibold text-muted-foreground px-2 py-0.5 rounded-md bg-background border border-border">
            {socketConnected ? <Wifi className="w-3 h-3 text-emerald-500" /> : <WifiOff className="w-3 h-3 text-amber-500" />}
            {socketConnected ? 'Live' : 'Polling'}
          </span>
          <button
            type="button"
            onClick={toggleMute}
            className="h-7 px-2 rounded-lg border border-border bg-background hover:bg-muted text-[11px] font-semibold text-foreground inline-flex items-center gap-1 cursor-pointer"
            title={isMuted ? 'Unmute Emergency Alert Chime' : 'Mute Emergency Alert Chime'}
          >
            {isMuted ? <VolumeX className="w-3.5 h-3.5 text-muted-foreground" /> : <Volume2 className="w-3.5 h-3.5 text-primary" />}
            <span className="hidden sm:inline">{isMuted ? 'Unmute' : 'Mute'}</span>
          </button>
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            className="h-7 px-2 rounded-lg border border-border bg-background hover:bg-muted text-[11px] font-semibold text-foreground inline-flex items-center gap-1 cursor-pointer"
          >
            {collapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
            <span>{collapsed ? 'Show' : 'Hide'}</span>
          </button>
        </div>
      </div>

      {/* Compact Alert Rows */}
      {!collapsed && (
        <div className="divide-y divide-border max-h-[240px] overflow-y-auto">
          {alerts.map((alert) => {
            const vis = getPriorityVisual(alert.effective_priority || alert.triage_priority || alert.priority);
            const alertBadge = getAlertStatusBadge(alert.status, alert.alert_status_label);
            const isSelected = activeEncounterId === alert.encounter_id;
            const idLabel = alert.temporary_mrn || alert.mrn || `PAT-${String(alert.patient_id).padStart(4, '0')}`;
            const ownedByMe = Boolean(alert.assigned_doctor_user_id && Number(alert.assigned_doctor_user_id) === Number(user?.id));
            const ownedByOther = Boolean(alert.assigned_doctor_id && !ownedByMe);
            const doctorLabel = alert.assigned_doctor_name
              ? `Dr. ${alert.assigned_doctor_name.replace(/^Dr\.\s*/i, '')}`
              : null;
            const waitIso = alert.wait_since || alert.created_at;

            return (
              <div
                key={alert.id}
                className={`px-3.5 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2 transition-colors ${vis.border} ${
                  isSelected ? 'bg-primary/[0.06]' : 'hover:bg-muted/35'
                }`}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  {/* Line 1: Priority · Alert Status · Clinical Status · Wait Timer · Overdue */}
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide ${vis.badge}`}>
                      {vis.label}
                    </span>
                    <span className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${alertBadge.cls}`}>
                      Alert: {alertBadge.text}
                    </span>
                    {alert.clinical_status_label && (
                      <span className="px-1.5 py-0.5 rounded bg-muted text-foreground border border-border text-[10px] font-semibold">
                        {alert.clinical_status_label}
                      </span>
                    )}
                    {alert.escalation_level > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-800 dark:bg-purple-950/50 dark:text-purple-300 text-[10px] font-bold">
                        L{alert.escalation_level}
                      </span>
                    )}
                    <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-bold ${
                      alert.is_overdue
                        ? 'bg-rose-600 text-white border-rose-700'
                        : vis.timer
                    }`}>
                      <Clock className="w-3 h-3" />
                      {formatElapsed(waitIso)}
                      {alert.is_overdue && alert.escalation_threshold_minutes ? ` (>${alert.escalation_threshold_minutes}m)` : ''}
                    </span>
                  </div>

                  {/* Line 2: Patient Name, ID, Complaint, Responsible Doctor */}
                  <div className="flex items-center gap-2 flex-wrap text-xs">
                    <span className="font-bold text-foreground">
                      {alert.first_name} {alert.last_name}
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-primary bg-primary/10 px-1.5 py-0.5 rounded">
                      {idLabel}
                    </span>
                    <span className="text-[11px] text-muted-foreground font-mono">
                      {alert.encounter_number}
                    </span>
                    <span className="text-[11px] text-muted-foreground truncate max-w-[320px]" title={alert.reason || alert.chief_complaint || ''}>
                      — {alert.reason || alert.chief_complaint || 'Emergency assessment required'}
                    </span>
                    {doctorLabel && (
                      <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                        ownedByMe
                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                          : 'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200'
                      }`}>
                        <UserCheck className="w-3 h-3" />
                        {ownedByMe ? `You (${doctorLabel})` : `Assigned: ${doctorLabel}`}
                      </span>
                    )}
                  </div>
                </div>

                {/* Compact Action Buttons */}
                <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                  {alert.status === 'active' && (
                    <button
                      type="button"
                      onClick={() => handleAcknowledge(alert.id)}
                      disabled={actionLoading === alert.id}
                      className="h-7 px-2.5 rounded-lg border border-primary/30 bg-primary/10 hover:bg-primary/15 text-primary text-[11px] font-bold inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                    >
                      <Check className="w-3 h-3" /> Acknowledge
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => handleOpenAndTreat(alert)}
                    disabled={actionLoading === alert.id}
                    className={`h-7 px-2.5 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 transition disabled:opacity-50 cursor-pointer ${
                      ownedByOther
                        ? 'border border-border bg-background hover:bg-muted text-foreground'
                        : 'bg-primary hover:bg-primary/90 text-primary-foreground shadow-2xs'
                    }`}
                  >
                    <Stethoscope className="w-3.5 h-3.5" />
                    <span>{ownedByOther ? 'View Case' : ownedByMe ? 'Open Case' : 'Open & Treat'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setEscalatingAlert(alert);
                      setEscalationReason('Condition deteriorating / immediate senior physician assistance required');
                    }}
                    disabled={actionLoading === alert.id}
                    className="h-7 px-2 rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-300 text-[11px] font-bold inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                  >
                    <ArrowUpRight className="w-3 h-3" /> Escalate
                  </button>

                  {canResolve && (
                    <button
                      type="button"
                      onClick={() => {
                        setResolvingAlert(alert);
                        setResolutionNotes('');
                      }}
                      disabled={actionLoading === alert.id}
                      className="h-7 px-2 rounded-lg border border-border bg-background hover:bg-muted text-muted-foreground hover:text-foreground text-[11px] font-semibold disabled:opacity-50 cursor-pointer"
                    >
                      Resolve Alert
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Escalation Modal (portal above z-[80] navbar) */}
      {escalatingAlert && createPortal(
        <div
          className="fixed inset-0 z-[120] bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setEscalatingAlert(null)}
        >
          <div
            className="bg-card border border-border text-foreground rounded-2xl max-w-md w-full p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <h3 className="text-sm font-extrabold flex items-center gap-2">
                <ArrowUpRight className="w-4 h-4 text-amber-600" /> Escalate Emergency Alert
              </h3>
              <button type="button" onClick={() => setEscalatingAlert(null)} className="p-1 rounded-lg text-muted-foreground hover:text-foreground cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleEscalateSubmit} className="mt-3 space-y-3 text-xs">
              <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200">
                <strong>{escalatingAlert.first_name} {escalatingAlert.last_name}</strong> ({escalatingAlert.temporary_mrn || escalatingAlert.mrn || escalatingAlert.encounter_number})
              </div>
              <div>
                <label className="block font-bold mb-1">Clinical Reason for Escalation *</label>
                <textarea
                  rows={3}
                  required
                  value={escalationReason}
                  onChange={(e) => setEscalationReason(e.target.value)}
                  className="w-full p-2.5 rounded-xl border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/35"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setEscalatingAlert(null)} className="h-9 px-3.5 rounded-xl border border-border font-semibold hover:bg-muted cursor-pointer">
                  Cancel
                </button>
                <button type="submit" disabled={actionLoading === escalatingAlert.id || !escalationReason.trim()} className="h-9 px-4 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold disabled:opacity-50 cursor-pointer">
                  Confirm Escalation
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Resolve Alert Modal (portal above z-[80] navbar) */}
      {resolvingAlert && createPortal(
        <div
          className="fixed inset-0 z-[120] bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setResolvingAlert(null)}
        >
          <div
            className="bg-card border border-border text-foreground rounded-2xl max-w-lg w-full p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 border-b border-border">
              <h3 className="text-sm font-extrabold">Resolve Emergency Alert</h3>
              <button type="button" onClick={() => setResolvingAlert(null)} className="p-1 rounded-lg text-muted-foreground hover:text-foreground cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleResolveSubmit} className="mt-3 space-y-3 text-xs">
              <div className="p-2.5 rounded-xl bg-blue-50 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-200 flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-primary shrink-0 mt-0.5" />
                <span>Resolving this alert closes the notification only. It does <strong>not</strong> discharge the patient or finalize the clinical consultation.</span>
              </div>

              <div className="p-2.5 rounded-xl bg-muted/50 border border-border">
                <strong>Patient:</strong> {resolvingAlert.first_name} {resolvingAlert.last_name} ({resolvingAlert.temporary_mrn || resolvingAlert.mrn || resolvingAlert.encounter_number})
                <br />
                <strong>Alert Reason:</strong> {resolvingAlert.reason}
              </div>

              <div>
                <label className="block font-bold mb-1">Resolution Notes *</label>
                <textarea
                  rows={3}
                  required
                  value={resolutionNotes}
                  onChange={(e) => setResolutionNotes(e.target.value)}
                  placeholder="Document how the immediate alert condition was addressed..."
                  className="w-full p-2.5 rounded-xl border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/35"
                />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setResolvingAlert(null)} className="h-9 px-3.5 rounded-xl border border-border font-semibold hover:bg-muted cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={actionLoading === resolvingAlert.id || !resolutionNotes.trim()}
                  className="h-9 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-bold disabled:opacity-50 cursor-pointer"
                >
                  Confirm Alert Resolution
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
};
