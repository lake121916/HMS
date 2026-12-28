import React, { useCallback, useEffect, useState } from 'react';
import {
  Calendar, Clock, CheckCircle2, XCircle, Loader2, Plus,
  AlertTriangle, UserCheck, CalendarCheck2, RefreshCw
} from 'lucide-react';
import api from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';

export interface FollowUpRecord {
  id: number;
  patient_id: number;
  doctor_id?: number | null;
  source_encounter_id?: number | null;
  follow_up_encounter_id?: number | null;
  appointment_id?: number | null;
  due_date: string;
  preferred_time?: string | null;
  reason: string;
  instructions?: string | null;
  priority: 'routine' | 'urgent' | 'high' | string;
  status: 'pending_schedule' | 'scheduled' | 'checked_in' | 'completed' | 'missed' | 'cancelled' | string;
  outcome_notes?: string | null;
  cancelled_reason?: string | null;
  is_overdue?: boolean;
  is_today?: boolean;
  doctor_name?: string | null;
  department_name?: string | null;
  source_encounter_number?: string | null;
  follow_up_encounter_number?: string | null;
  appointment_status?: string | null;
}

interface DoctorOption {
  id: number;
  name: string;
  specialization?: string;
  department_name?: string;
}

interface FollowUpPanelProps {
  patientId: number;
  encounterId: number;
  defaultReason?: string;
  defaultInstructions?: string;
  disabled?: boolean;
  onFollowUpChange?: (summary: string) => void;
}

const addDaysIso = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const STATUS_BADGE: Record<string, string> = {
  pending_schedule: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
  scheduled: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800',
  checked_in: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800',
  completed: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
  missed: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
  cancelled: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800',
};

const STATUS_LABEL: Record<string, string> = {
  pending_schedule: 'Pending Slot',
  scheduled: 'Scheduled',
  checked_in: 'Checked In',
  completed: 'Completed',
  missed: 'Missed',
  cancelled: 'Cancelled',
};

const PRIORITY_BADGE: Record<string, string> = {
  high: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
  urgent: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
  routine: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
};

export const FollowUpPanel: React.FC<FollowUpPanelProps> = ({
  patientId,
  encounterId,
  defaultReason = '',
  defaultInstructions = '',
  disabled = false,
  onFollowUpChange,
}) => {
  const { user } = useAuth();
  const { showToast } = useToast();
  const role = String(user?.role || '').toLowerCase();
  const canCreate = !disabled && ['doctor', 'admin', 'super_admin'].includes(role);
  const canComplete = ['doctor', 'admin', 'super_admin'].includes(role);
  const canCancel = ['doctor', 'receptionist', 'admin', 'super_admin'].includes(role);

  const [items, setItems] = useState<FollowUpRecord[]>([]);
  const [doctors, setDoctors] = useState<DoctorOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [cancelTargetId, setCancelTargetId] = useState<number | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [actionLoadingId, setActionLoadingId] = useState<number | null>(null);

  const [dueDate, setDueDate] = useState<string>(addDaysIso(7));
  const [preferredTime, setPreferredTime] = useState<string>('09:00');
  const [priority, setPriority] = useState<'routine' | 'urgent' | 'high'>('routine');
  const [doctorId, setDoctorId] = useState<string>('');
  const [reason, setReason] = useState<string>(defaultReason);
  const [instructions, setInstructions] = useState<string>(defaultInstructions);
  const [scheduleAppointment, setScheduleAppointment] = useState<boolean>(true);

  const fetchFollowUps = useCallback(async () => {
    if (!patientId) return;
    setLoading(true);
    try {
      const res = await api.get('/follow-ups', {
        params: { patient_id: patientId, limit: 25 }
      });
      setItems(Array.isArray(res.data?.followUps) ? res.data.followUps : []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, [patientId]);

  useEffect(() => {
    fetchFollowUps();
  }, [fetchFollowUps]);

  useEffect(() => {
    api.get('/follow-ups/doctors')
      .then((res) => setDoctors(Array.isArray(res.data?.doctors) ? res.data.doctors : []))
      .catch(() => setDoctors([]));
  }, []);

  useEffect(() => {
    if (!reason && defaultReason) setReason(defaultReason);
  }, [defaultReason]);

  const handleSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dueDate) {
      showToast('warning', 'Please select a follow-up date.');
      return;
    }
    if (!reason.trim()) {
      showToast('warning', 'Please enter a follow-up reason.');
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        patient_id: patientId,
        source_encounter_id: encounterId,
        doctor_id: doctorId ? Number(doctorId) : undefined,
        due_date: dueDate,
        preferred_time: preferredTime || undefined,
        priority,
        reason: reason.trim(),
        instructions: instructions.trim() || undefined,
        schedule_appointment: scheduleAppointment,
      };
      const res = await api.post('/follow-ups', payload);
      const created: FollowUpRecord | undefined = res.data?.followUp;
      showToast('success', `Follow-up scheduled for ${dueDate}${created?.appointment_id ? ' & appointment booked' : ''}.`);
      setShowForm(false);
      setInstructions('');
      if (onFollowUpChange) {
        onFollowUpChange(`Follow-up on ${dueDate}${preferredTime ? ` at ${preferredTime}` : ''}: ${reason.trim()}`);
      }
      await fetchFollowUps();
    } catch (err: any) {
      const msg = err?.response?.data?.error || 'Failed to schedule follow-up.';
      showToast('error', msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleComplete = async (id: number) => {
    setActionLoadingId(id);
    try {
      await api.post(`/follow-ups/${id}/complete`, { outcome_notes: 'Completed during clinical review.' });
      showToast('success', 'Follow-up marked as completed.');
      await fetchFollowUps();
    } catch (err: any) {
      showToast('error', err?.response?.data?.error || 'Failed to complete follow-up.');
    } finally {
      setActionLoadingId(null);
    }
  };

  const handleCancel = async (id: number) => {
    if (!cancelReason.trim()) {
      showToast('warning', 'Please provide a cancellation reason.');
      return;
    }
    setActionLoadingId(id);
    try {
      await api.post(`/follow-ups/${id}/cancel`, { reason: cancelReason.trim() });
      showToast('success', 'Follow-up cancelled.');
      setCancelTargetId(null);
      setCancelReason('');
      await fetchFollowUps();
    } catch (err: any) {
      showToast('error', err?.response?.data?.error || 'Failed to cancel follow-up.');
    } finally {
      setActionLoadingId(null);
    }
  };

  const encounterFollowUps = items.filter(
    (f) => f.source_encounter_id === encounterId || f.follow_up_encounter_id === encounterId
  );
  const otherFollowUps = items.filter(
    (f) => f.source_encounter_id !== encounterId && f.follow_up_encounter_id !== encounterId
  );

  return (
    <div className="rounded-xl border border-slate-200 dark:border-navy-800 bg-white dark:bg-navy-950/60 p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-7 h-7 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
            <CalendarCheck2 className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs font-bold text-slate-900 dark:text-white leading-tight">
              Structured Follow-Up Scheduling
            </h4>
            <p className="text-[10px] text-slate-500 dark:text-slate-400">
              Links directly to Appointments, Reception &amp; Doctor worklists
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={fetchFollowUps}
            className="h-7 w-7 rounded-lg border border-slate-200 dark:border-navy-700 text-slate-500 hover:text-primary hover:border-primary/40 flex items-center justify-center transition-colors cursor-pointer"
            title="Refresh follow-ups"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {canCreate && (
            <button
              type="button"
              onClick={() => setShowForm((v) => !v)}
              className="h-7 px-2.5 rounded-lg bg-primary text-white text-[11px] font-semibold hover:bg-primary/90 flex items-center gap-1 transition-colors cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {showForm ? 'Close' : 'Schedule Follow-Up'}
            </button>
          )}
        </div>
      </div>

      {showForm && canCreate && (
        <form onSubmit={handleSchedule} className="rounded-xl border border-primary/20 bg-primary/[0.03] dark:bg-primary/5 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide mr-1">Quick:</span>
            {[
              { label: '+3 Days', days: 3 },
              { label: '+1 Week', days: 7 },
              { label: '+2 Weeks', days: 14 },
              { label: '+1 Month', days: 30 },
              { label: '+3 Months', days: 90 },
            ].map((preset) => {
              const target = addDaysIso(preset.days);
              const active = dueDate === target;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setDueDate(target)}
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border transition-colors cursor-pointer ${
                    active
                      ? 'bg-primary text-white border-primary'
                      : 'bg-white dark:bg-navy-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-navy-700 hover:border-primary/40'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <div>
              <label className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300 mb-0.5">
                Due Date *
              </label>
              <input
                type="date"
                required
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 text-[11px] text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary"
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300 mb-0.5">
                Preferred Time
              </label>
              <input
                type="time"
                value={preferredTime}
                onChange={(e) => setPreferredTime(e.target.value)}
                className="w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 text-[11px] text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary"
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300 mb-0.5">
                Priority
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'routine' | 'urgent' | 'high')}
                className="w-full h-8 px-2 rounded-lg border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 text-[11px] text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary"
              >
                <option value="routine">Routine</option>
                <option value="urgent">Urgent</option>
                <option value="high">High Priority</option>
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300 mb-0.5">
                Assigned Doctor
              </label>
              <select
                value={doctorId}
                onChange={(e) => setDoctorId(e.target.value)}
                className="w-full h-8 px-2 rounded-lg border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 text-[11px] text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary"
              >
                <option value="">Default (Me)</option>
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    Dr. {d.name}{d.department_name ? ` — ${d.department_name}` : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div>
              <label className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300 mb-0.5">
                Follow-Up Reason *
              </label>
              <input
                type="text"
                required
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g., Reassess BP control & review lab panel"
                className="w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 text-[11px] text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary"
              />
            </div>
            <div>
              <label className="block text-[10px] font-semibold text-slate-600 dark:text-slate-300 mb-0.5">
                Patient Instructions
              </label>
              <input
                type="text"
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="e.g., Return fasting with medication list"
                className="w-full h-8 px-2.5 rounded-lg border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 text-[11px] text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <label className="flex items-center gap-2 text-[11px] text-slate-600 dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={scheduleAppointment}
                onChange={(e) => setScheduleAppointment(e.target.checked)}
                className="rounded border-slate-300 text-primary focus:ring-primary"
              />
              Also create linked appointment in hospital schedule
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="h-7 px-3 rounded-lg border border-slate-200 dark:border-navy-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-navy-800 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="h-7 px-3 rounded-lg bg-primary text-white text-[11px] font-semibold hover:bg-primary/90 disabled:opacity-60 flex items-center gap-1.5 cursor-pointer"
              >
                {submitting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Calendar className="w-3 h-3" />}
                Save Follow-Up
              </button>
            </div>
          </div>
        </form>
      )}

      {loading && items.length === 0 ? (
        <div className="text-[11px] text-slate-500 flex items-center gap-1.5 py-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" /> Loading follow-ups...
        </div>
      ) : items.length === 0 ? (
        <p className="text-[11px] text-slate-400 italic py-1">
          No follow-up visits scheduled for this patient yet.
        </p>
      ) : (
        <div className="space-y-2">
          {[...encounterFollowUps, ...otherFollowUps].slice(0, 5).map((item) => {
            const isActive = ['pending_schedule', 'scheduled', 'checked_in'].includes(item.status);
            const isThisEncounter = item.source_encounter_id === encounterId || item.follow_up_encounter_id === encounterId;
            return (
              <div
                key={item.id}
                className={`rounded-lg border p-2.5 text-[11px] space-y-1.5 ${
                  item.is_overdue
                    ? 'border-amber-300 bg-amber-50/60 dark:border-amber-800 dark:bg-amber-950/20'
                    : 'border-slate-200 dark:border-navy-800 bg-slate-50/60 dark:bg-navy-900/40'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${STATUS_BADGE[item.status] || STATUS_BADGE.scheduled}`}>
                      {STATUS_LABEL[item.status] || item.status}
                    </span>
                    {item.is_overdue && (
                      <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-amber-500 text-white flex items-center gap-0.5">
                        <AlertTriangle className="w-2.5 h-2.5" /> OVERDUE
                      </span>
                    )}
                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${PRIORITY_BADGE[item.priority] || PRIORITY_BADGE.routine}`}>
                      {item.priority}
                    </span>
                    <span className="font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1">
                      <Calendar className="w-3 h-3 text-primary" />
                      {item.due_date}
                    </span>
                    {item.preferred_time && (
                      <span className="text-slate-500 flex items-center gap-0.5">
                        <Clock className="w-3 h-3" /> {item.preferred_time}
                      </span>
                    )}
                    {isThisEncounter && (
                      <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded bg-primary/10 text-primary">
                        This Visit
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    {isActive && canComplete && (
                      <button
                        type="button"
                        disabled={actionLoadingId === item.id}
                        onClick={() => handleComplete(item.id)}
                        className="px-2 py-0.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 text-[10px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3 h-3" /> Complete
                      </button>
                    )}
                    {isActive && canCancel && (
                      <button
                        type="button"
                        disabled={actionLoadingId === item.id}
                        onClick={() => {
                          setCancelTargetId(cancelTargetId === item.id ? null : item.id);
                          setCancelReason('');
                        }}
                        className="px-2 py-0.5 rounded border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 text-[10px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <XCircle className="w-3 h-3" /> Cancel
                      </button>
                    )}
                  </div>
                </div>
                <p className="text-slate-700 dark:text-slate-200 font-medium">{item.reason}</p>
                <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-500 dark:text-slate-400">
                  {item.doctor_name && (
                    <span className="flex items-center gap-1">
                      <UserCheck className="w-3 h-3" /> Dr. {item.doctor_name}
                    </span>
                  )}
                  {item.appointment_id && (
                    <span>Appt #{item.appointment_id} ({item.appointment_status || 'scheduled'})</span>
                  )}
                  {item.follow_up_encounter_number && (
                    <span className="text-indigo-600 dark:text-indigo-300 font-semibold">
                      Checked-In Visit: {item.follow_up_encounter_number}
                    </span>
                  )}
                  {item.instructions && <span className="italic">“{item.instructions}”</span>}
                </div>
                {item.cancelled_reason && (
                  <p className="text-[10px] text-rose-600 dark:text-rose-400">
                    Cancelled reason: {item.cancelled_reason}
                  </p>
                )}
                {cancelTargetId === item.id && (
                  <div className="flex items-center gap-1.5 pt-1">
                    <input
                      type="text"
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      placeholder="Reason for cancellation..."
                      className="flex-1 h-7 px-2 rounded border border-rose-300 bg-white dark:bg-navy-900 text-[11px] focus:outline-none focus:ring-1 focus:ring-rose-400"
                    />
                    <button
                      type="button"
                      disabled={actionLoadingId === item.id}
                      onClick={() => handleCancel(item.id)}
                      className="h-7 px-2.5 rounded bg-rose-600 text-white text-[10px] font-semibold hover:bg-rose-700 cursor-pointer disabled:opacity-50"
                    >
                      Confirm
                    </button>
                  </div>
                )}
              </div>
            );
          })}
          {items.length > 5 && (
            <p className="text-[10px] text-slate-400">
              Showing 5 of {items.length} follow-ups. View all in the Follow-Ups page.
            </p>
          )}
        </div>
      )}
    </div>
  );
};

export default FollowUpPanel;
