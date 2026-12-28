import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
  CalendarCheck2, Calendar, Clock, AlertTriangle, CheckCircle2, XCircle,
  Search, RefreshCw, Plus, UserCheck, Stethoscope, ArrowRight, Loader2, X,
  CalendarClock, Users
} from 'lucide-react';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { getHospitalSocket } from '../services/socket';
import { DashboardHeader, StatisticCard } from '../components/common/PremiumUI';
import { TablePagination, useClientPagination } from '../components/common/TablePagination';

type FilterTab = 'all' | 'overdue' | 'today' | 'upcoming' | 'scheduled' | 'checked_in' | 'completed' | 'missed' | 'cancelled';

interface FollowUpItem {
  id: number;
  patient_id: number;
  mrn: string;
  patient_name: string;
  patient_phone?: string | null;
  patient_gender?: string | null;
  doctor_id?: number | null;
  doctor_name?: string | null;
  department_name?: string | null;
  source_encounter_id?: number | null;
  source_encounter_number?: string | null;
  follow_up_encounter_id?: number | null;
  follow_up_encounter_number?: string | null;
  appointment_id?: number | null;
  appointment_status?: string | null;
  due_date: string;
  preferred_time?: string | null;
  reason: string;
  instructions?: string | null;
  priority: 'routine' | 'urgent' | 'high' | string;
  status: string;
  outcome_notes?: string | null;
  cancelled_reason?: string | null;
  is_overdue: boolean;
  is_today: boolean;
  created_at: string;
}

interface FollowUpSummary {
  total: number;
  today: number;
  overdue: number;
  upcoming: number;
  scheduled: number;
  checked_in: number;
  completed: number;
  missed: number;
  cancelled: number;
}

interface DoctorOption {
  id: number;
  name: string;
  department_name?: string;
}

interface PatientSearchOption {
  id: number;
  first_name: string;
  last_name: string;
  temporary_mrn?: string | null;
  phone?: string | null;
}

const addDaysIso = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const getInitials = (name?: string) => {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'PT';
  return `${parts[0][0] || ''}${parts[parts.length - 1]?.[0] || ''}`.toUpperCase();
};

const STATUS_META: Record<string, { label: string; badge: string }> = {
  pending_schedule: { label: 'Pending Slot', badge: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700' },
  scheduled: { label: 'Scheduled', badge: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800' },
  checked_in: { label: 'Checked In', badge: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800' },
  completed: { label: 'Completed', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800' },
  missed: { label: 'Missed', badge: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800' },
  cancelled: { label: 'Cancelled', badge: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800' },
};

const PRIORITY_META: Record<string, string> = {
  high: 'bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800',
  urgent: 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
  routine: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
};

const FollowUpsPage: React.FC = () => {
  const { user } = useAuth();
  const { showToast } = useToast();
  const navigate = useNavigate();

  const role = String(user?.role || '').toLowerCase();
  const canCreate = ['doctor', 'admin', 'super_admin'].includes(role);
  const canEdit = ['doctor', 'receptionist', 'admin', 'super_admin'].includes(role);
  const canCheckIn = ['receptionist', 'nurse', 'admin', 'super_admin'].includes(role);
  const canComplete = ['doctor', 'admin', 'super_admin'].includes(role);
  const canMarkMissed = ['receptionist', 'nurse', 'doctor', 'admin', 'super_admin'].includes(role);
  const canCancel = ['doctor', 'receptionist', 'admin', 'super_admin'].includes(role);
  const isDoctor = role === 'doctor';

  const [items, setItems] = useState<FollowUpItem[]>([]);
  const [summary, setSummary] = useState<FollowUpSummary>({
    total: 0, today: 0, overdue: 0, upcoming: 0,
    scheduled: 0, checked_in: 0, completed: 0, missed: 0, cancelled: 0
  });
  const [doctors, setDoctors] = useState<DoctorOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<FilterTab>('all');
  const [search, setSearch] = useState('');
  const [priorityFilter, setPriorityFilter] = useState<string>('all');
  const [showAllDoctors, setShowAllDoctors] = useState(false);

  // Modals
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [rescheduleItem, setRescheduleItem] = useState<FollowUpItem | null>(null);
  const [completeItem, setCompleteItem] = useState<FollowUpItem | null>(null);
  const [cancelItem, setCancelItem] = useState<FollowUpItem | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [checkingInId, setCheckingInId] = useState<number | null>(null);

  // Create form state
  const [patientQuery, setPatientQuery] = useState('');
  const [patientResults, setPatientResults] = useState<PatientSearchOption[]>([]);
  const [selectedPatient, setSelectedPatient] = useState<PatientSearchOption | null>(null);
  const [patientSearching, setPatientSearching] = useState(false);
  const [formDueDate, setFormDueDate] = useState(addDaysIso(7));
  const [formTime, setFormTime] = useState('09:00');
  const [formPriority, setFormPriority] = useState<'routine' | 'urgent' | 'high'>('routine');
  const [formDoctorId, setFormDoctorId] = useState('');
  const [formReason, setFormReason] = useState('');
  const [formInstructions, setFormInstructions] = useState('');
  const [formScheduleAppt, setFormScheduleAppt] = useState(true);

  // Action modal inputs
  const [actionNotes, setActionNotes] = useState('');
  const [cancelReason, setCancelReason] = useState('');

  const fetchFollowUps = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const params: Record<string, string | number> = { limit: 200 };
      if (['today', 'overdue', 'upcoming'].includes(tab)) {
        params.scope = tab;
      } else if (tab !== 'all') {
        params.status = tab;
      }
      if (priorityFilter !== 'all') params.priority = priorityFilter;
      if (search.trim()) params.search = search.trim();
      if (isDoctor && showAllDoctors) params.all = 'true';

      const res = await api.get('/follow-ups', { params });
      setItems(Array.isArray(res.data?.followUps) ? res.data.followUps : []);
      if (res.data?.summary) setSummary(res.data.summary);
    } catch (err: any) {
      showToast('error', err?.response?.data?.error || 'Failed to load follow-ups.');
    } finally {
      setLoading(false);
    }
  }, [tab, priorityFilter, search, isDoctor, showAllDoctors, showToast]);

  useEffect(() => {
    const t = setTimeout(() => fetchFollowUps(true), 120);
    return () => clearTimeout(t);
  }, [fetchFollowUps]);

  useEffect(() => {
    api.get('/follow-ups/doctors')
      .then((res) => setDoctors(Array.isArray(res.data?.doctors) ? res.data.doctors : []))
      .catch(() => setDoctors([]));
  }, []);

  // Live refresh via Socket.IO + 30s polling
  useEffect(() => {
    const interval = setInterval(() => fetchFollowUps(false), 30000);
    let socket: ReturnType<typeof getHospitalSocket> | null = null;
    try {
      if (user) {
        socket = getHospitalSocket(user);
        if (socket && typeof socket.on === 'function') {
          const onUpdate = () => fetchFollowUps(false);
          socket.on('follow_up:updated', onUpdate);
          return () => {
            clearInterval(interval);
            socket?.off('follow_up:updated', onUpdate);
          };
        }
      }
    } catch {
      // ignore socket failure
    }
    return () => clearInterval(interval);
  }, [user, fetchFollowUps]);

  // Debounced patient search inside Create modal
  useEffect(() => {
    if (!showCreateModal || selectedPatient || patientQuery.trim().length < 2) {
      setPatientResults([]);
      return;
    }
    const timer = setTimeout(async () => {
      setPatientSearching(true);
      try {
        const res = await api.get('/patients', { params: { search: patientQuery.trim(), limit: 10 } });
        const list = res.data?.patients || res.data?.data || (Array.isArray(res.data) ? res.data : []);
        setPatientResults(Array.isArray(list) ? list : []);
      } catch {
        setPatientResults([]);
      } finally {
        setPatientSearching(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [patientQuery, showCreateModal, selectedPatient]);

  const pagination = useClientPagination(items, 10);

  const tabs = useMemo(() => [
    { key: 'all' as FilterTab, label: 'All', count: summary.total },
    { key: 'overdue' as FilterTab, label: 'Overdue', count: summary.overdue, alert: summary.overdue > 0 },
    { key: 'today' as FilterTab, label: 'Today', count: summary.today },
    { key: 'upcoming' as FilterTab, label: 'Upcoming', count: summary.upcoming },
    { key: 'checked_in' as FilterTab, label: 'Checked In', count: summary.checked_in },
    { key: 'completed' as FilterTab, label: 'Completed', count: summary.completed },
    { key: 'missed' as FilterTab, label: 'Missed', count: summary.missed },
    { key: 'cancelled' as FilterTab, label: 'Cancelled', count: summary.cancelled },
  ], [summary]);

  const resetCreateForm = () => {
    setSelectedPatient(null);
    setPatientQuery('');
    setPatientResults([]);
    setFormDueDate(addDaysIso(7));
    setFormTime('09:00');
    setFormPriority('routine');
    setFormDoctorId('');
    setFormReason('');
    setFormInstructions('');
    setFormScheduleAppt(true);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPatient) {
      showToast('warning', 'Please search and select a patient.');
      return;
    }
    if (!formReason.trim()) {
      showToast('warning', 'Please provide a follow-up reason.');
      return;
    }
    setSubmitting(true);
    try {
      await api.post('/follow-ups', {
        patient_id: selectedPatient.id,
        doctor_id: formDoctorId ? Number(formDoctorId) : undefined,
        due_date: formDueDate,
        preferred_time: formTime || undefined,
        priority: formPriority,
        reason: formReason.trim(),
        instructions: formInstructions.trim() || undefined,
        schedule_appointment: formScheduleAppt,
      });
      showToast('success', 'Follow-up scheduled successfully.');
      setShowCreateModal(false);
      resetCreateForm();
      fetchFollowUps(false);
    } catch (err: any) {
      showToast('error', err?.response?.data?.error || 'Failed to schedule follow-up.');
    } finally {
      setSubmitting(false);
    }
  };

  const openReschedule = (item: FollowUpItem) => {
    setRescheduleItem(item);
    setFormDueDate(item.due_date);
    setFormTime(item.preferred_time || '09:00');
    setFormPriority((item.priority as 'routine' | 'urgent' | 'high') || 'routine');
    setFormDoctorId(item.doctor_id ? String(item.doctor_id) : '');
    setFormReason(item.reason);
    setFormInstructions(item.instructions || '');
  };

  const handleRescheduleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rescheduleItem) return;
    setSubmitting(true);
    try {
      await api.put(`/follow-ups/${rescheduleItem.id}`, {
        due_date: formDueDate,
        preferred_time: formTime || null,
        priority: formPriority,
        doctor_id: formDoctorId ? Number(formDoctorId) : null,
        reason: formReason.trim(),
        instructions: formInstructions.trim() || null,
      });
      showToast('success', 'Follow-up updated.');
      setRescheduleItem(null);
      fetchFollowUps(false);
    } catch (err: any) {
      showToast('error', err?.response?.data?.error || 'Failed to update follow-up.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckIn = async (item: FollowUpItem) => {
    setCheckingInId(item.id);
    try {
      const res = await api.post(`/follow-ups/${item.id}/check-in`);
      showToast('success', res.data?.message || 'Patient checked in for follow-up.');
      fetchFollowUps(false);
    } catch (err: any) {
      showToast('error', err?.response?.data?.error || 'Failed to check in patient.');
    } finally {
      setCheckingInId(null);
    }
  };

  const handleMarkMissed = async (item: FollowUpItem) => {
    try {
      await api.post(`/follow-ups/${item.id}/missed`, { outcome_notes: 'Did not attend scheduled follow-up visit.' });
      showToast('warning', `Marked follow-up for ${item.patient_name} as missed.`);
      fetchFollowUps(false);
    } catch (err: any) {
      showToast('error', err?.response?.data?.error || 'Failed to update status.');
    }
  };

  const handleCompleteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!completeItem) return;
    setSubmitting(true);
    try {
      await api.post(`/follow-ups/${completeItem.id}/complete`, { outcome_notes: actionNotes.trim() || 'Follow-up completed.' });
      showToast('success', 'Follow-up marked as completed.');
      setCompleteItem(null);
      setActionNotes('');
      fetchFollowUps(false);
    } catch (err: any) {
      showToast('error', err?.response?.data?.error || 'Failed to complete follow-up.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelItem) return;
    if (!cancelReason.trim()) {
      showToast('warning', 'Cancellation reason is required.');
      return;
    }
    setSubmitting(true);
    try {
      await api.post(`/follow-ups/${cancelItem.id}/cancel`, { reason: cancelReason.trim() });
      showToast('success', 'Follow-up cancelled.');
      setCancelItem(null);
      setCancelReason('');
      fetchFollowUps(false);
    } catch (err: any) {
      showToast('error', err?.response?.data?.error || 'Failed to cancel follow-up.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      <DashboardHeader
        title="Follow-Up Management"
        subtitle="Track scheduled return visits, overdue follow-ups, reception check-ins, and linked appointments"
        badge="Connected Workflow"
        icon={CalendarCheck2}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {isDoctor && (
              <button
                type="button"
                onClick={() => setShowAllDoctors((v) => !v)}
                className={`h-9 px-3 rounded-xl text-xs font-semibold border flex items-center gap-1.5 transition-colors cursor-pointer ${
                  showAllDoctors
                    ? 'bg-primary/10 text-primary border-primary/30'
                    : 'bg-card text-foreground border-border hover:bg-muted/60'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                {showAllDoctors ? 'All Doctors' : 'My Follow-Ups'}
              </button>
            )}
            <button
              type="button"
              onClick={() => fetchFollowUps(true)}
              className="h-9 px-3 rounded-xl bg-card border border-border text-xs font-semibold text-foreground hover:bg-muted/60 flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            {canCreate && (
              <button
                type="button"
                onClick={() => {
                  resetCreateForm();
                  setShowCreateModal(true);
                }}
                className="h-9 px-3.5 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                Schedule Follow-Up
              </button>
            )}
          </div>
        }
      />

      {/* KPI Grid */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5">
        <StatisticCard
          title="Overdue"
          value={summary.overdue}
          subtitle="Needs reschedule"
          icon={AlertTriangle}
          variant="rose"
          onClick={() => setTab('overdue')}
        />
        <StatisticCard
          title="Due Today"
          value={summary.today}
          subtitle="Expected arrivals"
          icon={Calendar}
          variant="amber"
          onClick={() => setTab('today')}
        />
        <StatisticCard
          title="Upcoming"
          value={summary.upcoming}
          subtitle="Future scheduled"
          icon={Clock}
          variant="blue"
          onClick={() => setTab('upcoming')}
        />
        <StatisticCard
          title="Checked In"
          value={summary.checked_in}
          subtitle="In triage / clinic"
          icon={UserCheck}
          variant="purple"
          onClick={() => setTab('checked_in')}
        />
        <StatisticCard
          title="Completed"
          value={summary.completed}
          subtitle="Closed follow-ups"
          icon={CheckCircle2}
          variant="teal"
          onClick={() => setTab('completed')}
        />
        <StatisticCard
          title="Missed"
          value={summary.missed}
          subtitle="No-show visits"
          icon={CalendarClock}
          variant="cyan"
          onClick={() => setTab('missed')}
        />
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {tabs.map((t) => {
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`px-3.5 py-1.5 rounded-full text-xs font-bold border transition-all flex items-center gap-1.5 cursor-pointer ${
                active
                  ? 'bg-primary text-primary-foreground border-primary shadow-sm'
                  : t.alert
                    ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                    : 'bg-card text-muted-foreground border-border hover:text-foreground hover:border-primary/30'
              }`}
            >
              <span>{t.label}</span>
              <span
                className={`px-1.5 py-0.5 rounded-full text-[10px] leading-none ${
                  active ? 'bg-white/20 text-white' : 'bg-muted text-foreground'
                }`}
              >
                {t.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Search & Filter Toolbar */}
      <div className="rounded-2xl border border-border bg-card shadow-2xs overflow-hidden">
        <div className="p-3.5 sm:p-4 border-b border-border flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search patient, MRN, phone, doctor, reason..."
              className="w-full h-9 pl-9 pr-3 rounded-xl border border-border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary"
            />
          </div>
          <div className="flex items-center gap-2">
            <select
              value={priorityFilter}
              onChange={(e) => setPriorityFilter(e.target.value)}
              className="h-9 px-3 rounded-xl border border-border bg-background text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25 focus:border-primary"
            >
              <option value="all">All Priorities</option>
              <option value="high">High Priority</option>
              <option value="urgent">Urgent</option>
              <option value="routine">Routine</option>
            </select>
          </div>
        </div>

        {/* Content */}
        {loading && items.length === 0 ? (
          <div className="py-16 flex flex-col items-center justify-center text-muted-foreground gap-2">
            <Loader2 className="w-7 h-7 animate-spin text-primary" />
            <p className="text-xs font-medium">Loading follow-ups...</p>
          </div>
        ) : items.length === 0 ? (
          <div className="py-16 text-center px-4">
            <CalendarCheck2 className="w-10 h-10 text-muted-foreground/40 mx-auto mb-2" />
            <p className="text-sm font-bold text-foreground">No follow-ups found</p>
            <p className="text-xs text-muted-foreground mt-1">
              Follow-ups scheduled from Doctor Consultations or here will appear in this worklist.
            </p>
          </div>
        ) : (
          <>
            {/* Mobile cards */}
            <div className="md:hidden divide-y divide-border">
              {pagination.paginatedItems.map((item) => {
                const stMeta = STATUS_META[item.status] || STATUS_META.scheduled;
                const isOpen = ['pending_schedule', 'scheduled', 'missed'].includes(item.status);
                const isActive = ['pending_schedule', 'scheduled', 'checked_in'].includes(item.status);
                return (
                  <div key={item.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-9 h-9 rounded-full bg-primary/10 text-primary border border-primary/20 flex items-center justify-center text-xs font-bold shrink-0">
                          {getInitials(item.patient_name)}
                        </div>
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-foreground truncate">{item.patient_name}</p>
                          <p className="text-[11px] text-muted-foreground">{item.mrn}{item.patient_phone ? ` · ${item.patient_phone}` : ''}</p>
                        </div>
                      </div>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${stMeta.badge}`}>
                        {stMeta.label}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-bold text-foreground flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-primary" /> {item.due_date}
                      </span>
                      {item.preferred_time && <span className="text-muted-foreground">{item.preferred_time}</span>}
                      {item.is_overdue && (
                        <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[9px] font-bold">OVERDUE</span>
                      )}
                      <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase ${PRIORITY_META[item.priority] || PRIORITY_META.routine}`}>
                        {item.priority}
                      </span>
                    </div>
                    <p className="text-xs text-foreground">{item.reason}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {item.doctor_name ? `Dr. ${item.doctor_name}` : 'Unassigned doctor'}
                      {item.appointment_id ? ` · Appt #${item.appointment_id}` : ''}
                    </p>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {isOpen && canCheckIn && (
                        <button
                          type="button"
                          disabled={checkingInId === item.id}
                          onClick={() => handleCheckIn(item)}
                          className="h-7 px-2.5 rounded-lg bg-primary text-primary-foreground text-[11px] font-semibold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          <ArrowRight className="w-3 h-3" /> Check In
                        </button>
                      )}
                      {isActive && canComplete && (
                        <button
                          type="button"
                          onClick={() => { setCompleteItem(item); setActionNotes(''); }}
                          className="h-7 px-2.5 rounded-lg bg-emerald-600 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          Complete
                        </button>
                      )}
                      {(isActive || item.status === 'missed') && canEdit && (
                        <button
                          type="button"
                          onClick={() => openReschedule(item)}
                          className="h-7 px-2.5 rounded-lg border border-border bg-card text-foreground text-[11px] font-semibold cursor-pointer"
                        >
                          Reschedule
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-muted/40 border-b border-border text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                    <th className="px-4 py-3">Patient</th>
                    <th className="px-4 py-3">Due Date</th>
                    <th className="px-4 py-3">Reason &amp; Instructions</th>
                    <th className="px-4 py-3">Assigned Doctor</th>
                    <th className="px-4 py-3">Status &amp; Links</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border text-xs">
                  {pagination.paginatedItems.map((item) => {
                    const stMeta = STATUS_META[item.status] || STATUS_META.scheduled;
                    const isOpen = ['pending_schedule', 'scheduled', 'missed'].includes(item.status);
                    const isActive = ['pending_schedule', 'scheduled', 'checked_in'].includes(item.status);
                    return (
                      <tr
                        key={item.id}
                        className={`hover:bg-muted/30 transition-colors ${item.is_overdue ? 'bg-rose-50/30 dark:bg-rose-950/10' : ''}`}
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2.5">
                            <div className="w-8 h-8 rounded-full bg-primary/10 text-primary border border-primary/20 flex items-center justify-center text-[11px] font-bold shrink-0">
                              {getInitials(item.patient_name)}
                            </div>
                            <div className="min-w-0">
                              <div className="font-bold text-foreground truncate">{item.patient_name}</div>
                              <div className="text-[11px] text-muted-foreground">
                                {item.mrn}{item.patient_phone ? ` · ${item.patient_phone}` : ''}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="font-bold text-foreground flex items-center gap-1.5">
                            <Calendar className="w-3.5 h-3.5 text-primary" />
                            {item.due_date}
                          </div>
                          <div className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5">
                            {item.preferred_time && <span>{item.preferred_time}</span>}
                            {item.is_overdue && (
                              <span className="px-1.5 py-0.5 rounded-full bg-rose-500 text-white text-[9px] font-bold">OVERDUE</span>
                            )}
                            {item.is_today && !item.is_overdue && isActive && (
                              <span className="px-1.5 py-0.5 rounded-full bg-amber-500 text-white text-[9px] font-bold">TODAY</span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 max-w-xs">
                          <div className="flex items-center gap-1.5 mb-0.5">
                            <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase ${PRIORITY_META[item.priority] || PRIORITY_META.routine}`}>
                              {item.priority}
                            </span>
                            <span className="font-semibold text-foreground truncate">{item.reason}</span>
                          </div>
                          {item.instructions && (
                            <p className="text-[11px] text-muted-foreground truncate">{item.instructions}</p>
                          )}
                          {item.cancelled_reason && (
                            <p className="text-[11px] text-rose-600 dark:text-rose-400 truncate">Cancelled: {item.cancelled_reason}</p>
                          )}
                          {item.outcome_notes && item.status === 'completed' && (
                            <p className="text-[11px] text-emerald-700 dark:text-emerald-400 truncate">Outcome: {item.outcome_notes}</p>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {item.doctor_name ? (
                            <div>
                              <div className="font-semibold text-foreground flex items-center gap-1">
                                <UserCheck className="w-3.5 h-3.5 text-primary" /> Dr. {item.doctor_name}
                              </div>
                              {item.department_name && (
                                <div className="text-[11px] text-muted-foreground">{item.department_name}</div>
                              )}
                            </div>
                          ) : (
                            <span className="text-muted-foreground italic">Unassigned</span>
                          )}
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className={`inline-flex px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${stMeta.badge}`}>
                            {stMeta.label}
                          </span>
                          <div className="text-[10px] text-muted-foreground mt-1 space-y-0.5">
                            {item.appointment_id && (
                              <div>Appt #{item.appointment_id} ({item.appointment_status || 'scheduled'})</div>
                            )}
                            {item.follow_up_encounter_number && (
                              <div className="text-indigo-600 dark:text-indigo-300 font-semibold">
                                Visit: {item.follow_up_encounter_number}
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5 justify-end flex-wrap">
                            {isOpen && canCheckIn && (
                              <button
                                type="button"
                                disabled={checkingInId === item.id}
                                onClick={() => handleCheckIn(item)}
                                className="h-7 px-2.5 rounded-lg bg-primary text-primary-foreground text-[11px] font-semibold hover:bg-primary/90 flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                title="Check patient in and queue for triage"
                              >
                                {checkingInId === item.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <ArrowRight className="w-3 h-3" />}
                                Check In
                              </button>
                            )}
                            {isActive && canComplete && (
                              <button
                                type="button"
                                onClick={() => { setCompleteItem(item); setActionNotes(''); }}
                                className="h-7 px-2.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 text-[11px] font-semibold cursor-pointer"
                              >
                                Complete
                              </button>
                            )}
                            {isDoctor && (
                              <button
                                type="button"
                                onClick={() => navigate(`/consultation?patient_id=${item.patient_id}`)}
                                className="h-7 px-2 rounded-lg border border-border bg-card text-foreground hover:bg-muted text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                                title="Open consultation chart"
                              >
                                <Stethoscope className="w-3 h-3" /> Chart
                              </button>
                            )}
                            {(isActive || item.status === 'missed') && canEdit && (
                              <button
                                type="button"
                                onClick={() => openReschedule(item)}
                                className="h-7 px-2 rounded-lg border border-border bg-card text-foreground hover:bg-muted text-[11px] font-semibold cursor-pointer"
                              >
                                Reschedule
                              </button>
                            )}
                            {['pending_schedule', 'scheduled'].includes(item.status) && canMarkMissed && (
                              <button
                                type="button"
                                onClick={() => handleMarkMissed(item)}
                                className="h-7 px-2 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 text-[11px] font-semibold cursor-pointer"
                              >
                                Missed
                              </button>
                            )}
                            {isActive && canCancel && (
                              <button
                                type="button"
                                onClick={() => { setCancelItem(item); setCancelReason(''); }}
                                className="h-7 px-2 rounded-lg border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 text-[11px] font-semibold cursor-pointer"
                              >
                                Cancel
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <TablePagination
              page={pagination.page}
              limit={pagination.limit}
              totalItems={pagination.totalItems}
              onPageChange={pagination.setPage}
              onLimitChange={pagination.setLimit}
              itemLabel="follow-ups"
            />
          </>
        )}
      </div>

      {/* Create Follow-Up Modal */}
      {showCreateModal && createPortal(
        <div className="fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div className="flex items-center gap-2">
                <CalendarCheck2 className="w-5 h-5 text-primary" />
                <h2 className="text-base font-bold text-foreground">Schedule Follow-Up</h2>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center text-muted-foreground cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateSubmit} className="p-5 space-y-4">
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">Patient *</label>
                {selectedPatient ? (
                  <div className="flex items-center justify-between p-2.5 rounded-xl border border-primary/30 bg-primary/5">
                    <div>
                      <p className="text-xs font-bold text-foreground">
                        {selectedPatient.first_name} {selectedPatient.last_name}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {selectedPatient.temporary_mrn || `PAT-${String(selectedPatient.id).padStart(4, '0')}`}
                        {selectedPatient.phone ? ` · ${selectedPatient.phone}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => { setSelectedPatient(null); setPatientQuery(''); }}
                      className="text-xs font-semibold text-primary hover:underline cursor-pointer"
                    >
                      Change
                    </button>
                  </div>
                ) : (
                  <div className="relative">
                    <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-2.5" />
                    <input
                      type="text"
                      value={patientQuery}
                      onChange={(e) => setPatientQuery(e.target.value)}
                      placeholder="Search patient by name, ID, or phone..."
                      className="w-full h-9 pl-9 pr-3 rounded-xl border border-border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-primary/25"
                    />
                    {(patientSearching || patientResults.length > 0) && (
                      <div className="absolute z-10 mt-1 w-full rounded-xl border border-border bg-card shadow-lg max-h-48 overflow-y-auto divide-y divide-border">
                        {patientSearching && (
                          <div className="p-3 text-xs text-muted-foreground flex items-center gap-2">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Searching...
                          </div>
                        )}
                        {patientResults.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => { setSelectedPatient(p); setPatientResults([]); }}
                            className="w-full px-3 py-2 text-left hover:bg-muted/60 text-xs cursor-pointer"
                          >
                            <div className="font-bold text-foreground">{p.first_name} {p.last_name}</div>
                            <div className="text-[11px] text-muted-foreground">
                              {p.temporary_mrn || `PAT-${String(p.id).padStart(4, '0')}`}{p.phone ? ` · ${p.phone}` : ''}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                {[{ label: '+3d', d: 3 }, { label: '+1w', d: 7 }, { label: '+2w', d: 14 }, { label: '+1m', d: 30 }, { label: '+3m', d: 90 }].map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => setFormDueDate(addDaysIso(p.d))}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border cursor-pointer ${
                      formDueDate === addDaysIso(p.d)
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-background text-muted-foreground border-border hover:border-primary/40'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Due Date *</label>
                  <input
                    type="date"
                    required
                    value={formDueDate}
                    onChange={(e) => setFormDueDate(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs text-foreground"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Preferred Time</label>
                  <input
                    type="time"
                    value={formTime}
                    onChange={(e) => setFormTime(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs text-foreground"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Priority</label>
                  <select
                    value={formPriority}
                    onChange={(e) => setFormPriority(e.target.value as 'routine' | 'urgent' | 'high')}
                    className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs text-foreground"
                  >
                    <option value="routine">Routine</option>
                    <option value="urgent">Urgent</option>
                    <option value="high">High Priority</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Assigned Doctor</label>
                  <select
                    value={formDoctorId}
                    onChange={(e) => setFormDoctorId(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs text-foreground"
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

              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">Reason *</label>
                <input
                  type="text"
                  required
                  value={formReason}
                  onChange={(e) => setFormReason(e.target.value)}
                  placeholder="e.g., Hypertension medication titration & BP check"
                  className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs text-foreground"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">Instructions</label>
                <textarea
                  rows={2}
                  value={formInstructions}
                  onChange={(e) => setFormInstructions(e.target.value)}
                  placeholder="Optional fasting/lab/medication instructions for the patient"
                  className="w-full p-3 rounded-xl border border-border bg-background text-xs text-foreground resize-none"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={formScheduleAppt}
                  onChange={(e) => setFormScheduleAppt(e.target.checked)}
                  className="rounded border-border text-primary focus:ring-primary"
                />
                Automatically create linked appointment in schedule
              </label>

              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="h-9 px-4 rounded-xl border border-border text-xs font-semibold text-foreground hover:bg-muted cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="h-9 px-4 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 flex items-center gap-1.5 disabled:opacity-60 cursor-pointer"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Schedule Follow-Up
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Reschedule Modal */}
      {rescheduleItem && createPortal(
        <div className="fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-md">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h2 className="text-base font-bold text-foreground">Reschedule Follow-Up</h2>
              <button
                type="button"
                onClick={() => setRescheduleItem(null)}
                className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center text-muted-foreground cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleRescheduleSubmit} className="p-5 space-y-3.5">
              <p className="text-xs text-muted-foreground">
                Patient: <span className="font-bold text-foreground">{rescheduleItem.patient_name}</span> ({rescheduleItem.mrn})
              </p>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">New Due Date *</label>
                  <input
                    type="date"
                    required
                    value={formDueDate}
                    onChange={(e) => setFormDueDate(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs text-foreground"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Time</label>
                  <input
                    type="time"
                    value={formTime}
                    onChange={(e) => setFormTime(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs text-foreground"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Priority</label>
                  <select
                    value={formPriority}
                    onChange={(e) => setFormPriority(e.target.value as 'routine' | 'urgent' | 'high')}
                    className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs text-foreground"
                  >
                    <option value="routine">Routine</option>
                    <option value="urgent">Urgent</option>
                    <option value="high">High Priority</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1">Doctor</label>
                  <select
                    value={formDoctorId}
                    onChange={(e) => setFormDoctorId(e.target.value)}
                    className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs text-foreground"
                  >
                    <option value="">Unassigned</option>
                    {doctors.map((d) => (
                      <option key={d.id} value={d.id}>Dr. {d.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">Reason *</label>
                <input
                  type="text"
                  required
                  value={formReason}
                  onChange={(e) => setFormReason(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs text-foreground"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">Instructions</label>
                <input
                  type="text"
                  value={formInstructions}
                  onChange={(e) => setFormInstructions(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-border bg-background text-xs text-foreground"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setRescheduleItem(null)}
                  className="h-9 px-4 rounded-xl border border-border text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="h-9 px-4 rounded-xl bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 flex items-center gap-1.5 cursor-pointer"
                >
                  {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Complete Modal */}
      {completeItem && createPortal(
        <div className="fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-md">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h2 className="text-base font-bold text-foreground">Complete Follow-Up</h2>
              <button type="button" onClick={() => setCompleteItem(null)} className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCompleteSubmit} className="p-5 space-y-3.5">
              <p className="text-xs text-muted-foreground">
                Closing follow-up for <span className="font-bold text-foreground">{completeItem.patient_name}</span> ({completeItem.due_date}).
              </p>
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">Outcome Notes</label>
                <textarea
                  rows={3}
                  value={actionNotes}
                  onChange={(e) => setActionNotes(e.target.value)}
                  placeholder="Summary of clinical progress, labs reviewed, or next steps..."
                  className="w-full p-3 rounded-xl border border-border bg-background text-xs text-foreground resize-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button type="button" onClick={() => setCompleteItem(null)} className="h-9 px-4 rounded-xl border border-border text-xs font-semibold cursor-pointer">Cancel</button>
                <button type="submit" disabled={submitting} className="h-9 px-4 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 flex items-center gap-1.5 cursor-pointer">
                  {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                  Mark Completed
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body
      )}

      {/* Cancel Modal */}
      {cancelItem && createPortal(
        <div className="fixed inset-0 z-[120] bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-2xl w-full max-w-md">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h2 className="text-base font-bold text-foreground">Cancel Follow-Up</h2>
              <button type="button" onClick={() => setCancelItem(null)} className="w-8 h-8 rounded-lg hover:bg-muted flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCancelSubmit} className="p-5 space-y-3.5">
              <p className="text-xs text-muted-foreground">
                Cancel follow-up for <span className="font-bold text-foreground">{cancelItem.patient_name}</span> ({cancelItem.due_date})? Any linked appointment will also be cancelled.
              </p>
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">Cancellation Reason *</label>
                <textarea
                  rows={3}
                  required
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Document why this follow-up is being cancelled..."
                  className="w-full p-3 rounded-xl border border-border bg-background text-xs text-foreground resize-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button type="button" onClick={() => setCancelItem(null)} className="h-9 px-4 rounded-xl border border-border text-xs font-semibold cursor-pointer">Keep</button>
                <button type="submit" disabled={submitting} className="h-9 px-4 rounded-xl bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 flex items-center gap-1.5 cursor-pointer">
                  {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <XCircle className="w-3.5 h-3.5" />}
                  Cancel Follow-Up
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

export default FollowUpsPage;
