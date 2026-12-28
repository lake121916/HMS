import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
  Siren, Search, RefreshCw, Clock, Activity, Stethoscope, AlertOctagon,
  Bed, CheckCircle2, ArrowRightLeft, UserPlus, FlaskConical, Scan, Pill,
  Receipt, ShieldAlert, Heart, Thermometer, Wind, X, UserCheck, Link2,
  ClipboardList, LogOut, Loader2, History, AlertTriangle
} from 'lucide-react';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { getHospitalSocket } from '../services/socket';
import { useToast } from '../contexts/ToastContext';
import EmergencyRegistrationModal from '../components/EmergencyRegistrationModal';
import EmergencyCompletionModal from '../components/EmergencyCompletionModal';
import EmergencyReferralPanel from '../components/emergency/EmergencyReferralPanel';
import { DashboardHeader, StatisticCard } from '../components/common/PremiumUI';
import { TablePagination, useClientPagination } from '../components/common/TablePagination';

const AVATAR_TONES = [
  'bg-blue-500/12 text-blue-600 dark:text-blue-300 border-blue-500/20',
  'bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 border-indigo-500/20',
  'bg-sky-500/12 text-sky-600 dark:text-sky-300 border-sky-500/20',
  'bg-violet-500/12 text-violet-600 dark:text-violet-300 border-violet-500/20',
];

const getInitials = (first?: string, last?: string) =>
  `${(first || '').trim()[0] || ''}${(last || '').trim()[0] || ''}`.toUpperCase() || 'PT';

type BucketKey =
  | 'all'
  | 'waiting_for_triage'
  | 'in_triage'
  | 'awaiting_doctor'
  | 'in_treatment'
  | 'critical'
  | 'admitted'
  | 'discharged_transferred';

interface EmergencySummary {
  total_active: number;
  waiting_for_triage: number;
  in_triage: number;
  awaiting_doctor: number;
  in_treatment: number;
  critical: number;
  admitted: number;
  discharged_recent: number;
  transferred_recent: number;
  unidentified_count: number;
}

interface EmergencyEncounterRow {
  id: number;
  encounter_number: string;
  patient_id: number;
  mrn: string;
  temporary_mrn?: string | null;
  is_unidentified?: boolean;
  registration_incomplete?: boolean;
  first_name: string;
  last_name: string;
  date_of_birth?: string | null;
  estimated_age?: number | null;
  gender?: string | null;
  phone?: string | null;
  blood_type?: string | null;
  allergies?: string | null;
  status: string;
  bucket: string;
  billing_status?: string | null;
  arrival_method?: string | null;
  arrival_notes?: string | null;
  effective_priority: string;
  is_critical: boolean;
  chief_complaint?: string | null;
  warning_signs?: string | null;
  fast_track_stabilization?: boolean;
  temperature?: number | null;
  blood_pressure_systolic?: number | null;
  blood_pressure_diastolic?: number | null;
  heart_rate?: number | null;
  respiratory_rate?: number | null;
  oxygen_saturation?: number | null;
  pain_score?: number | null;
  assigned_doctor_id?: number | null;
  assigned_doctor_name?: string | null;
  active_admission_id?: number | null;
  active_admission_status?: string | null;
  active_admission_ward?: string | null;
  active_admission_bed_number?: string | null;
  lab_count: number;
  lab_completed_count: number;
  radiology_count: number;
  radiology_completed_count: number;
  rx_count: number;
  rx_dispensed_count: number;
  deferred_amount: string | number;
  active_referral_id?: number | null;
  active_referral_status?: string | null;
  active_referral_facility?: string | null;
  wait_minutes: number;
  transfer_facility?: string | null;
  created_at: string;
  updated_at: string;
}

interface ActivityItem {
  id: number;
  action: string;
  notes?: string;
  actor_name?: string;
  actor_role?: string;
  encounter_number?: string;
  patient_name?: string;
  created_at: string;
}

const ESI_META: Record<string, { label: string; badge: string; dot: string; desc: string }> = {
  resuscitation: {
    label: 'Resuscitation (ESI-1)',
    badge: 'bg-red-600 text-white border-red-700',
    dot: 'bg-white',
    desc: 'Immediate life-saving intervention'
  },
  emergency: {
    label: 'Emergency (ESI-2)',
    badge: 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/60 dark:text-rose-200 dark:border-rose-800',
    dot: 'bg-rose-600',
    desc: 'High-risk, unstable or severe pain'
  },
  urgent: {
    label: 'Urgent (ESI-3)',
    badge: 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800',
    dot: 'bg-amber-500',
    desc: 'Stable, needs multiple resources'
  },
  less_urgent: {
    label: 'Less Urgent (ESI-4)',
    badge: 'bg-sky-100 text-sky-800 border-sky-300 dark:bg-sky-950/60 dark:text-sky-200 dark:border-sky-800',
    dot: 'bg-sky-500',
    desc: 'Low acuity, single resource'
  },
  non_urgent: {
    label: 'Non-Urgent (ESI-5)',
    badge: 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800',
    dot: 'bg-emerald-500',
    desc: 'Minor complaint / routine evaluation'
  },
  pending_assessment: {
    label: 'Pending Triage',
    badge: 'bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    dot: 'bg-slate-400',
    desc: 'Priority not yet clinically assigned'
  }
};

const WARNING_SIGN_OPTIONS = [
  'Airway compromise',
  'Severe respiratory distress',
  'Shock / hypotension',
  'Altered consciousness',
  'Active severe bleeding',
  'Acute chest pain',
  'Stroke signs (FAST)',
  'Seizure activity'
];

const formatWait = (mins: number) => {
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h < 24 ? `${h}h ${m}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
};

const formatAge = (dob?: string | null, est?: number | null) => {
  if (dob) {
    const d = new Date(dob);
    if (!Number.isNaN(d.getTime())) {
      const yrs = Math.floor((Date.now() - d.getTime()) / (365.25 * 24 * 3600 * 1000));
      if (yrs >= 0 && yrs < 130) return `${yrs}y`;
    }
  }
  if (est !== null && est !== undefined) return `~${est}y`;
  return 'Age N/A';
};

const BUCKET_LABEL: Record<string, string> = {
  waiting_for_triage: 'Waiting Triage',
  in_triage: 'In Triage',
  awaiting_doctor: 'Awaiting Doctor',
  in_treatment: 'In Treatment',
  admitted: 'Admitted (In Progress)',
  discharged: 'Discharged Home',
  transferred: 'Transferred Out',
  cancelled: 'Cancelled'
};

const EmergencyDepartmentPage: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { showToast } = useToast();

  const role = user?.role || '';
  const canRegister = ['receptionist', 'nurse', 'doctor', 'admin', 'super_admin'].includes(role);
  const canTriage = ['nurse', 'doctor', 'admin', 'super_admin', 'hospital_manager'].includes(role);
  const canDoctorAct = ['doctor', 'admin', 'super_admin', 'hospital_manager'].includes(role);
  const canSeeClinical = !['receptionist', 'cashier'].includes(role);

  const [loading, setLoading] = useState(true);
  const [summary, setSummary] = useState<EmergencySummary>({
    total_active: 0,
    waiting_for_triage: 0,
    in_triage: 0,
    awaiting_doctor: 0,
    in_treatment: 0,
    critical: 0,
    admitted: 0,
    discharged_recent: 0,
    transferred_recent: 0,
    unidentified_count: 0
  });
  const [rows, setRows] = useState<EmergencyEncounterRow[]>([]);
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [socketLive, setSocketLive] = useState(false);

  const [bucket, setBucket] = useState<BucketKey>('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [dateRange, setDateRange] = useState('all');
  const [search, setSearch] = useState('');

  const [showEmergencyModal, setShowEmergencyModal] = useState(false);
  const [completionTarget, setCompletionTarget] = useState<any | null>(null);

  // Patient Drawer state
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detail, setDetail] = useState<any | null>(null);
  const [drawerTab, setDrawerTab] = useState<'overview' | 'triage' | 'orders' | 'referral' | 'disposition' | 'audit'>('overview');

  // Triage form state
  const [triageSaving, setTriageSaving] = useState(false);
  const [triageForm, setTriageForm] = useState({
    priority: 'urgent',
    chief_complaint: '',
    warning_signs: [] as string[],
    preliminary_observations: '',
    fast_track_stabilization: false,
    temperature: '',
    blood_pressure_systolic: '',
    blood_pressure_diastolic: '',
    heart_rate: '',
    respiratory_rate: '',
    oxygen_saturation: '',
    pain_score: '',
    blood_glucose: ''
  });

  // Claim / Disposition state
  const [claimingId, setClaimingId] = useState<number | null>(null);
  const [dispSaving, setDispSaving] = useState(false);
  const [dispType, setDispType] = useState<'discharged_home' | 'transferred_facility' | 'continuing_care'>('discharged_home');
  const [dispNotes, setDispNotes] = useState('');
  const [transferFacility, setTransferFacility] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferHandover, setTransferHandover] = useState('');

  const fetchDashboard = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await api.get('/emergency/dashboard', {
        params: {
          bucket,
          priority: priorityFilter,
          date_range: dateRange,
          search: search.trim() || undefined
        }
      });
      const data = res.data?.data;
      if (data) {
        setSummary(data.summary);
        setRows(data.encounters || []);
        setActivities(data.recentActivities || []);
        setLastUpdated(data.generatedAt || new Date().toISOString());
      }
    } catch (err: any) {
      if (!silent) {
        showToast('error', err?.response?.data?.message || 'Failed to load Emergency Department queue');
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, [bucket, priorityFilter, dateRange, search, showToast]);

  const fetchSummary = useCallback(async (encId: number) => {
    setDetailLoading(true);
    try {
      const res = await api.get(`/emergency/encounters/${encId}/summary`);
      setDetail(res.data?.data || null);
      const latestTriage = res.data?.data?.triageHistory?.[0];
      const enc = res.data?.data?.encounter;
      setTriageForm({
        priority: latestTriage?.priority && ESI_META[latestTriage.priority] ? latestTriage.priority : 'urgent',
        chief_complaint: latestTriage?.chief_complaint || '',
        warning_signs: latestTriage?.warning_signs
          ? String(latestTriage.warning_signs).split(',').map((s: string) => s.trim()).filter(Boolean)
          : [],
        preliminary_observations: '',
        fast_track_stabilization: Boolean(latestTriage?.fast_track_stabilization),
        temperature: '',
        blood_pressure_systolic: '',
        blood_pressure_diastolic: '',
        heart_rate: '',
        respiratory_rate: '',
        oxygen_saturation: '',
        pain_score: '',
        blood_glucose: ''
      });
      setDispNotes(enc?.disposition_notes || '');
      setTransferFacility(enc?.transfer_facility || '');
      setTransferReason(enc?.transfer_reason || '');
      setTransferHandover(enc?.transfer_handover || '');
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to load emergency patient details');
    } finally {
      setDetailLoading(false);
    }
  }, [showToast]);

  const latestFetchRef = useRef(fetchDashboard);
  latestFetchRef.current = fetchDashboard;

  useEffect(() => {
    fetchDashboard(false);
  }, [fetchDashboard]);

  useEffect(() => {
    const interval = window.setInterval(() => latestFetchRef.current(true), 15000);
    const socket = getHospitalSocket(user);
    const onLive = () => latestFetchRef.current(true);
    const onConn = () => setSocketLive(true);
    const onDisc = () => setSocketLive(false);

    if (socket) {
      setSocketLive(socket.connected);
      socket.on('connect', onConn);
      socket.on('disconnect', onDisc);
      socket.on('emergency:alert', onLive);
      socket.on('emergency:acknowledged', onLive);
      socket.on('emergency:in_assessment', onLive);
      socket.on('emergency:escalated', onLive);
      socket.on('emergency:resolved', onLive);
      socket.on('encounter:status_changed', onLive);
      socket.on('emergency:referral_updated', onLive);
    }

    return () => {
      window.clearInterval(interval);
      if (socket) {
        socket.off('connect', onConn);
        socket.off('disconnect', onDisc);
        socket.off('emergency:alert', onLive);
        socket.off('emergency:acknowledged', onLive);
        socket.off('emergency:in_assessment', onLive);
        socket.off('emergency:escalated', onLive);
        socket.off('emergency:resolved', onLive);
        socket.off('encounter:status_changed', onLive);
        socket.off('emergency:referral_updated', onLive);
      }
    };
  }, [user?.id, user?.role]);

  const openEncounterDrawer = (encId: number, defaultTab: 'overview' | 'triage' | 'orders' | 'referral' | 'disposition' | 'audit' = 'overview') => {
    setSelectedId(encId);
    setDrawerTab(defaultTab);
    fetchSummary(encId);
  };

  const handleClaimPatient = async (enc: EmergencyEncounterRow) => {
    if (claimingId) return;
    setClaimingId(enc.id);
    try {
      const res = await api.post(`/emergency/encounters/${enc.id}/claim`);
      showToast('success', res.data?.message || 'Patient claimed successfully');
      await fetchDashboard(true);
      if (selectedId === enc.id) await fetchSummary(enc.id);
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Unable to claim emergency patient');
      fetchDashboard(true);
    } finally {
      setClaimingId(null);
    }
  };

  const handleSubmitTriage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || triageSaving) return;
    setTriageSaving(true);
    try {
      const res = await api.post(`/emergency/encounters/${selectedId}/triage`, {
        priority: triageForm.priority,
        chief_complaint: triageForm.chief_complaint,
        warning_signs: triageForm.warning_signs,
        preliminary_observations: triageForm.preliminary_observations,
        fast_track_stabilization: triageForm.fast_track_stabilization,
        temperature: triageForm.temperature || null,
        blood_pressure_systolic: triageForm.blood_pressure_systolic || null,
        blood_pressure_diastolic: triageForm.blood_pressure_diastolic || null,
        heart_rate: triageForm.heart_rate || null,
        respiratory_rate: triageForm.respiratory_rate || null,
        oxygen_saturation: triageForm.oxygen_saturation || null,
        pain_score: triageForm.pain_score || null,
        blood_glucose: triageForm.blood_glucose || null
      });
      showToast('success', res.data?.message || 'Emergency triage saved');
      await Promise.all([fetchDashboard(true), fetchSummary(selectedId)]);
      setDrawerTab('overview');
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to save emergency triage');
    } finally {
      setTriageSaving(false);
    }
  };

  const handleSubmitDisposition = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedId || dispSaving) return;
    setDispSaving(true);
    try {
      const res = await api.post(`/emergency/encounters/${selectedId}/disposition`, {
        disposition_type: dispType,
        disposition_notes: dispNotes.trim() || undefined,
        transfer_facility: dispType === 'transferred_facility' ? transferFacility.trim() : undefined,
        transfer_reason: dispType === 'transferred_facility' ? transferReason.trim() : undefined,
        transfer_handover: dispType === 'transferred_facility' ? transferHandover.trim() : undefined
      });
      showToast('success', res.data?.message || 'Emergency disposition recorded');
      await Promise.all([fetchDashboard(true), fetchSummary(selectedId)]);
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to record emergency disposition');
    } finally {
      setDispSaving(false);
    }
  };

  const toggleWarningSign = (label: string) => {
    setTriageForm((prev) => ({
      ...prev,
      warning_signs: prev.warning_signs.includes(label)
        ? prev.warning_signs.filter((x) => x !== label)
        : [...prev.warning_signs, label]
    }));
  };

  useEffect(() => {
    if (selectedId === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedId(null);
        setDetail(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedId]);

  const edPag = useClientPagination(rows, 10);

  const tabs: { key: BucketKey; label: string; count: number; accent?: string }[] = useMemo(() => [
    { key: 'all', label: 'All ED Patients', count: summary.total_active },
    { key: 'critical', label: 'Critical', count: summary.critical, accent: 'text-rose-600' },
    { key: 'waiting_for_triage', label: 'Waiting Triage', count: summary.waiting_for_triage },
    { key: 'in_triage', label: 'In Triage', count: summary.in_triage },
    { key: 'awaiting_doctor', label: 'Awaiting Doctor', count: summary.awaiting_doctor },
    { key: 'in_treatment', label: 'In Treatment', count: summary.in_treatment },
    { key: 'admitted', label: 'Admitted', count: summary.admitted },
    { key: 'discharged_transferred', label: 'Discharged / Transferred', count: summary.discharged_recent + summary.transferred_recent }
  ], [summary]);

  return (
    <div className="space-y-5">
      {/* Shared HMS Dashboard Header */}
      <DashboardHeader
        title="Emergency Department"
        subtitle={
          lastUpdated
            ? `Zero-delay pathway connecting Reception, Triage, Doctors, Lab, Radiology, Pharmacy, Admissions & Billing · Updated ${new Date(lastUpdated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
            : 'Zero-delay pathway connecting Reception, Triage, Doctors, Lab, Radiology, Pharmacy, Admissions & Billing.'
        }
        badge={socketLive ? 'Live' : 'Auto-Sync'}
        icon={Siren}
        actions={
          <>
            <button
              type="button"
              onClick={() => fetchDashboard(false)}
              disabled={loading}
              className="h-10 px-3.5 rounded-xl bg-card hover:bg-muted border border-border text-foreground text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 text-primary ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            {canRegister && (
              <button
                type="button"
                onClick={() => setShowEmergencyModal(true)}
                className="h-10 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs sm:text-sm font-bold shadow-sm transition active:scale-95 inline-flex items-center gap-2 cursor-pointer"
              >
                <UserPlus className="w-4 h-4" />
                <span>Emergency Intake</span>
              </button>
            )}
          </>
        }
      />

      {/* Shared HMS StatisticCard KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6 gap-3.5">
        <StatisticCard
          title="Active ED Cases"
          value={summary.total_active}
          icon={Siren}
          variant="blue"
          subtitle="Total open emergency"
          onClick={() => setBucket('all')}
          className={bucket === 'all' ? 'ring-2 ring-primary/35 border-primary/40' : ''}
        />
        <StatisticCard
          title="Critical (ESI 1–2)"
          value={summary.critical}
          icon={AlertOctagon}
          variant="rose"
          subtitle="Immediate attention"
          onClick={() => setBucket('critical')}
          className={bucket === 'critical' ? 'ring-2 ring-rose-500/35 border-rose-400/50' : ''}
        />
        <StatisticCard
          title="Waiting Triage"
          value={summary.waiting_for_triage}
          icon={Clock}
          variant="amber"
          subtitle="Awaiting nurse intake"
          onClick={() => setBucket('waiting_for_triage')}
          className={bucket === 'waiting_for_triage' ? 'ring-2 ring-amber-500/35 border-amber-400/50' : ''}
        />
        <StatisticCard
          title="Awaiting Doctor"
          value={summary.awaiting_doctor}
          icon={Stethoscope}
          variant="purple"
          subtitle="Ready for claim"
          onClick={() => setBucket('awaiting_doctor')}
          className={bucket === 'awaiting_doctor' ? 'ring-2 ring-violet-500/35 border-violet-400/50' : ''}
        />
        <StatisticCard
          title="In Treatment"
          value={summary.in_treatment}
          icon={Activity}
          variant="cyan"
          subtitle="Active consultation"
          onClick={() => setBucket('in_treatment')}
          className={bucket === 'in_treatment' ? 'ring-2 ring-primary/35 border-primary/40' : ''}
        />
        <StatisticCard
          title="Admitted (Active)"
          value={summary.admitted}
          icon={Bed}
          variant="teal"
          subtitle="Inpatient bed pathway"
          onClick={() => setBucket('admitted')}
          className={bucket === 'admitted' ? 'ring-2 ring-teal-500/35 border-teal-400/50' : ''}
        />
      </div>

      {/* Zero-Delay Connected Module Links */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground mr-1">Connected Modules:</span>
        {[
          { label: 'Lab Orders', href: '/lab-tests', icon: FlaskConical, show: canSeeClinical },
          { label: 'Radiology', href: '/radiology', icon: Scan, show: canSeeClinical },
          { label: 'Pharmacy', href: '/prescriptions', icon: Pill, show: canSeeClinical },
          { label: 'Admissions', href: '/admissions', icon: Bed, show: ['nurse', 'doctor', 'hospital_manager', 'admin', 'super_admin', 'receptionist'].includes(role) },
          { label: 'Cashier / Deferred Fees', href: '/cashier-workflow', icon: Receipt, show: ['cashier', 'admin', 'super_admin'].includes(role) }
        ].filter((m) => m.show).map((mod) => {
          const Icon = mod.icon;
          return (
            <button
              key={mod.href}
              type="button"
              onClick={() => navigate(mod.href)}
              className="h-8 px-3 rounded-full bg-card border border-border hover:border-primary/50 hover:text-primary text-xs font-semibold text-foreground inline-flex items-center gap-1.5 transition cursor-pointer shadow-2xs"
            >
              <Icon className="w-3.5 h-3.5 text-primary" />
              <span>{mod.label}</span>
            </button>
          );
        })}
      </div>

      {/* Queue Filter Pill Tabs (matches ReceptionistWorkflow) */}
      <div className="flex flex-wrap items-center gap-2">
        {tabs.map((t) => {
          const active = bucket === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => { setBucket(t.key); edPag.setPage(1); }}
              className={`px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap inline-flex items-center gap-2 transition cursor-pointer ${
                active
                  ? 'bg-primary text-primary-foreground shadow-sm shadow-primary/20'
                  : 'bg-card border border-border text-foreground hover:bg-muted'
              }`}
            >
              <span className={!active && t.accent ? t.accent : ''}>{t.label}</span>
              <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${
                active ? 'bg-white/25 text-white' : 'bg-muted text-muted-foreground'
              }`}>
                {t.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Search & Filters Toolbar (matches PatientsPage) */}
      <div className="bg-card border border-border rounded-2xl p-2.5 shadow-sm flex flex-col md:flex-row gap-2.5">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-muted-foreground absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => { setSearch(e.target.value); edPag.setPage(1); }}
            placeholder="Search by name, PAT-ID, UNIDENTIFIED-XXX, encounter #, phone, or complaint..."
            className="w-full h-11 pl-10 pr-9 rounded-xl border border-border bg-background text-xs sm:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/35 transition"
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-muted-foreground hover:text-foreground cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <select
          value={priorityFilter}
          onChange={(e) => { setPriorityFilter(e.target.value); edPag.setPage(1); }}
          className="h-11 px-3.5 rounded-xl border border-border bg-background text-xs font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/35"
        >
          <option value="all">All Triage Priorities</option>
          <option value="critical">Critical (ESI 1–2)</option>
          <option value="resuscitation">Resuscitation (ESI-1)</option>
          <option value="emergency">Emergency (ESI-2)</option>
          <option value="urgent">Urgent (ESI-3)</option>
          <option value="less_urgent">Less Urgent (ESI-4)</option>
          <option value="non_urgent">Non-Urgent (ESI-5)</option>
          <option value="pending_assessment">Pending Triage</option>
        </select>
        <select
          value={dateRange}
          onChange={(e) => { setDateRange(e.target.value); edPag.setPage(1); }}
          className="h-11 px-3.5 rounded-xl border border-border bg-background text-xs font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/35"
        >
          <option value="all">All Dates</option>
          <option value="today">Today &amp; Active</option>
          <option value="7d">Last 7 Days &amp; Active</option>
          <option value="30d">Last 30 Days &amp; Active</option>
        </select>
      </div>

      {/* Main Grid: Queue + Recent ED Activity */}
      <div className="grid grid-cols-1 xl:grid-cols-4 gap-4">
        <div className="xl:col-span-3 bg-card border border-border rounded-2xl shadow-sm overflow-hidden">
          {loading ? (
            <div className="p-12 text-center text-muted-foreground text-sm flex items-center justify-center gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-primary" /> Loading Emergency Department queue...
            </div>
          ) : rows.length === 0 ? (
            <div className="p-12 text-center text-muted-foreground">
              <Siren className="w-10 h-10 mx-auto mb-2 opacity-25 text-primary" />
              <p className="font-semibold text-foreground">No emergency patients match the current filter</p>
              <p className="text-xs mt-1">New emergency arrivals appear here automatically with zero delay.</p>
            </div>
          ) : (
            <>
              {/* Mobile Cards (< sm) */}
              <div className="sm:hidden p-3 space-y-3">
                {edPag.paginatedItems.map((r, idx) => {
                  const meta = ESI_META[r.effective_priority] || ESI_META.pending_assessment;
                  return (
                    <div
                      key={r.id}
                      className={`p-3.5 rounded-2xl border space-y-2.5 ${
                        r.is_critical ? 'bg-rose-50/70 dark:bg-rose-950/20 border-rose-200 dark:border-rose-800' : 'bg-background border-border'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className={`w-9 h-9 rounded-full border flex items-center justify-center font-bold text-xs shrink-0 ${AVATAR_TONES[(r.patient_id + idx) % AVATAR_TONES.length]}`}>
                            {getInitials(r.first_name, r.last_name)}
                          </div>
                          <div className="min-w-0">
                            <div className="font-bold text-sm text-foreground truncate">{r.first_name} {r.last_name}</div>
                            <div className="text-[11px] font-mono text-muted-foreground">{r.mrn} · {formatWait(r.wait_minutes)}</div>
                          </div>
                        </div>
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold shrink-0 ${meta.badge}`}>
                          <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                          {meta.label.split(' ')[0]}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span className="font-semibold text-foreground">{BUCKET_LABEL[r.bucket] || r.status}</span>
                        <span>{r.assigned_doctor_name ? `Dr. ${r.assigned_doctor_name.replace(/^Dr\.\s*/i, '')}` : 'Unassigned'}</span>
                      </div>
                      <div className="flex items-center gap-2 pt-1.5 border-t border-border">
                        {canDoctorAct && !r.assigned_doctor_id && !['discharged', 'transferred', 'cancelled'].includes(r.bucket) && (
                          <button
                            type="button"
                            disabled={claimingId === r.id}
                            onClick={() => handleClaimPatient(r)}
                            className="flex-1 h-8 rounded-lg bg-primary text-primary-foreground text-[11px] font-bold cursor-pointer"
                          >
                            {claimingId === r.id ? '...' : 'Claim'}
                          </button>
                        )}
                        {canTriage && ['waiting_for_triage', 'in_triage'].includes(r.bucket) && (
                          <button
                            type="button"
                            onClick={() => openEncounterDrawer(r.id, 'triage')}
                            className="flex-1 h-8 rounded-lg bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                          >
                            Triage
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEncounterDrawer(r.id, 'overview')}
                          className="flex-1 h-8 rounded-lg border border-border bg-card text-foreground text-[11px] font-bold cursor-pointer"
                        >
                          Open
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop Table (>= sm) */}
              <div className="hidden sm:block overflow-x-auto">
                <table className="w-full min-w-[820px] border-collapse text-xs">
                  <thead>
                    <tr className="bg-primary text-primary-foreground">
                      <th className="px-4 py-3.5 text-left font-bold tracking-wide whitespace-nowrap">Patient &amp; Arrival</th>
                      <th className="px-4 py-3.5 text-left font-bold tracking-wide whitespace-nowrap">ESI Priority</th>
                      <th className="px-4 py-3.5 text-left font-bold tracking-wide whitespace-nowrap">Status / Wait</th>
                      {canSeeClinical && <th className="px-4 py-3.5 text-left font-bold tracking-wide whitespace-nowrap">Latest Vitals &amp; Flags</th>}
                      <th className="px-4 py-3.5 text-left font-bold tracking-wide whitespace-nowrap">Orders / Doctor</th>
                      <th className="px-4 py-3.5 text-right font-bold tracking-wide whitespace-nowrap">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {edPag.paginatedItems.map((r, idx) => {
                      const meta = ESI_META[r.effective_priority] || ESI_META.pending_assessment;
                      return (
                        <tr
                          key={r.id}
                          className={`transition-colors hover:bg-primary/[0.03] ${
                            r.is_critical ? 'bg-rose-50/70 dark:bg-rose-950/20' : ''
                          }`}
                        >
                          <td className="px-4 py-3.5">
                            <div className="flex items-center gap-3">
                              <div className={`w-9 h-9 rounded-full border flex items-center justify-center font-bold text-xs shrink-0 ${AVATAR_TONES[(r.patient_id + idx) % AVATAR_TONES.length]}`}>
                                {getInitials(r.first_name, r.last_name)}
                              </div>
                              <div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-bold text-sm text-foreground">{r.first_name} {r.last_name}</span>
                                  {r.is_unidentified && (
                                    <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-extrabold">TEMP ID</span>
                                  )}
                                  {r.registration_incomplete && !r.is_unidentified && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">Incomplete</span>
                                  )}
                                </div>
                                <div className="text-[11px] text-muted-foreground mt-0.5">
                                  <span className="font-mono font-semibold text-primary">{r.mrn}</span>
                                  {' · '}{formatAge(r.date_of_birth, r.estimated_age)} · <span className="capitalize">{r.gender || 'unknown'}</span>
                                  {' · '}<span className="font-mono">{r.encounter_number}</span>
                                </div>
                                <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                                  {r.arrival_method && (
                                    <span className="px-1.5 py-0.5 rounded bg-muted text-[10px] font-semibold capitalize">
                                      {r.arrival_method.replace(/_/g, ' ')}
                                    </span>
                                  )}
                                  {Number(r.deferred_amount) > 0 && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 border border-amber-200 text-amber-800 dark:text-amber-300 text-[10px] font-semibold">
                                      Fee Deferred ({Number(r.deferred_amount).toFixed(0)} ETB)
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="px-4 py-3.5">
                            <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[11px] font-extrabold ${meta.badge}`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${meta.dot}`} />
                              {meta.label}
                            </span>
                            {r.chief_complaint && (
                              <p className="text-[11px] text-muted-foreground mt-1 max-w-[180px] truncate" title={r.chief_complaint}>
                                {r.chief_complaint}
                              </p>
                            )}
                          </td>

                          <td className="px-4 py-3.5">
                            <div className="font-bold text-foreground">{BUCKET_LABEL[r.bucket] || r.status}</div>
                            <div className="text-[11px] text-muted-foreground inline-flex items-center gap-1 mt-0.5">
                              <Clock className="w-3 h-3" /> {formatWait(r.wait_minutes)}
                            </div>
                            {r.active_admission_id && (
                              <div className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 mt-0.5">
                                Bed: {r.active_admission_bed_number ? `${r.active_admission_ward} #${r.active_admission_bed_number}` : `Pending (${r.active_admission_ward || 'Ward'})`}
                              </div>
                            )}
                            {r.active_referral_id && (
                              <div className="text-[10px] font-bold text-indigo-700 dark:text-indigo-300 mt-0.5">
                                Referral: {String(r.active_referral_status || 'pending').replace(/_/g, ' ')} → {r.active_referral_facility}
                              </div>
                            )}
                            {r.transfer_facility && !r.active_referral_id && (
                              <div className="text-[10px] font-semibold text-indigo-700 dark:text-indigo-300 mt-0.5">
                                → {r.transfer_facility}
                              </div>
                            )}
                          </td>

                          {canSeeClinical && (
                            <td className="px-4 py-3.5">
                              <div className="text-[11px] text-foreground space-y-0.5">
                                <div>
                                  {r.blood_pressure_systolic ? `BP ${r.blood_pressure_systolic}/${r.blood_pressure_diastolic || '—'}` : 'BP —'}
                                  {' · '}
                                  {r.heart_rate ? `HR ${r.heart_rate}` : 'HR —'}
                                  {' · '}
                                  {r.oxygen_saturation ? `SpO₂ ${r.oxygen_saturation}%` : 'SpO₂ —'}
                                </div>
                                {r.temperature && <div className="text-muted-foreground">Temp {r.temperature}°C</div>}
                              </div>
                              {r.allergies && r.allergies.toLowerCase() !== 'none' && (
                                <span className="mt-1 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 text-[10px] font-bold">
                                  <AlertTriangle className="w-3 h-3" /> {r.allergies}
                                </span>
                              )}
                            </td>
                          )}

                          <td className="px-4 py-3.5">
                            <div className="font-semibold text-foreground">
                              {r.assigned_doctor_name ? `Dr. ${r.assigned_doctor_name.replace(/^Dr\.\s*/i, '')}` : <span className="text-amber-600">Unassigned</span>}
                            </div>
                            {canSeeClinical && (
                              <div className="flex items-center gap-2 mt-1 text-[10px] text-muted-foreground">
                                <span title="Lab completed / total">Lab {r.lab_completed_count}/{r.lab_count}</span>
                                <span title="Radiology completed / total">Rad {r.radiology_completed_count}/{r.radiology_count}</span>
                                <span title="Prescriptions dispensed / total">Rx {r.rx_dispensed_count}/{r.rx_count}</span>
                              </div>
                            )}
                          </td>

                          <td className="px-4 py-3.5 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1.5">
                              {canDoctorAct && !r.assigned_doctor_id && !['discharged', 'transferred', 'cancelled'].includes(r.bucket) && (
                                <button
                                  type="button"
                                  disabled={claimingId === r.id}
                                  onClick={() => handleClaimPatient(r)}
                                  className="h-8 px-2.5 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <UserCheck className="w-3.5 h-3.5" />
                                  <span>{claimingId === r.id ? '...' : 'Claim'}</span>
                                </button>
                              )}
                              {canTriage && ['waiting_for_triage', 'in_triage'].includes(r.bucket) && (
                                <button
                                  type="button"
                                  onClick={() => openEncounterDrawer(r.id, 'triage')}
                                  className="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Activity className="w-3.5 h-3.5" />
                                  <span>Triage</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEncounterDrawer(r.id, 'overview')}
                                className="h-8 px-2.5 rounded-lg border border-border bg-background hover:bg-muted text-foreground text-[11px] font-bold cursor-pointer"
                              >
                                Open
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <TablePagination
                page={edPag.page}
                limit={edPag.limit}
                totalItems={edPag.totalItems}
                onPageChange={edPag.setPage}
                onLimitChange={edPag.setLimit}
                itemLabel="emergency patients"
              />
            </>
          )}
        </div>

        {/* Recent Emergency Activity Feed */}
        <div className="bg-card border border-border rounded-2xl p-4 shadow-sm space-y-3 h-fit">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-extrabold text-foreground flex items-center gap-2">
              <History className="w-4 h-4 text-primary" /> Recent ED Activity
            </h2>
          </div>
          {activities.length === 0 ? (
            <p className="text-xs text-muted-foreground py-6 text-center">No recent emergency audit events yet.</p>
          ) : (
            <div className="space-y-2.5 max-h-[520px] overflow-y-auto pr-1">
              {activities.map((act) => (
                <div key={act.id} className="p-2.5 rounded-xl bg-muted/50 border border-border/70 text-xs space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-foreground capitalize">{act.action.replace(/_/g, ' ')}</span>
                    <span className="text-[10px] text-muted-foreground">
                      {new Date(act.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <div className="text-[11px] font-medium text-primary">
                    {act.patient_name} · <span className="font-mono">{act.encounter_number}</span>
                  </div>
                  {act.notes && <p className="text-[11px] text-muted-foreground leading-snug">{act.notes}</p>}
                  {act.actor_name && (
                    <div className="text-[10px] text-muted-foreground">By {act.actor_name} ({act.actor_role})</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Emergency Encounter Detail Drawer (portal above z-[80] top navbar) */}
      {selectedId !== null && createPortal(
        <div
          className="fixed inset-0 z-[120] bg-slate-950/55 backdrop-blur-xs flex justify-end"
          onClick={() => { setSelectedId(null); setDetail(null); }}
        >
          <div
            className="w-full max-w-2xl bg-card border-l border-border h-full flex flex-col shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-card border-b border-border flex items-start justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary border border-primary/20 flex items-center justify-center font-bold text-xs shrink-0">
                  {detail?.encounter ? getInitials(detail.encounter.first_name, detail.encounter.last_name) : <Siren className="w-5 h-5" />}
                </div>
                <div className="min-w-0">
                  <h2 className="text-lg font-extrabold text-foreground truncate">
                    {detail?.encounter ? `${detail.encounter.first_name} ${detail.encounter.last_name}` : 'Loading...'}
                  </h2>
                  {detail?.encounter && (
                    <p className="text-xs text-muted-foreground mt-0.5 font-mono truncate">
                      {detail.encounter.mrn} · {detail.encounter.encounter_number} · {String(detail.encounter.status).replace(/_/g, ' ').toUpperCase()}
                    </p>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => { setSelectedId(null); setDetail(null); }}
                className="w-8 h-8 rounded-lg hover:bg-muted text-muted-foreground hover:text-foreground flex items-center justify-center cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Drawer Tabs */}
            <div className="flex gap-1 px-4 py-2 border-b border-border bg-muted/40 overflow-x-auto shrink-0">
              {[
                { key: 'overview', label: 'Overview', show: true },
                { key: 'triage', label: 'ESI Triage & Vitals', show: canTriage },
                { key: 'orders', label: 'Orders & Billing', show: true },
                { key: 'referral', label: 'Refer Patient', show: canTriage || role === 'receptionist' },
                { key: 'disposition', label: 'Disposition', show: canDoctorAct },
                { key: 'audit', label: 'Audit Log', show: true }
              ].filter((t) => t.show).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setDrawerTab(t.key as any)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap cursor-pointer ${
                    drawerTab === t.key ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-muted'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-xs">
              {detailLoading || !detail ? (
                <div className="py-12 text-center text-muted-foreground flex items-center justify-center gap-2">
                  <Loader2 className="w-5 h-5 animate-spin text-primary" /> Loading patient emergency chart...
                </div>
              ) : (
                <>
                  {/* Allergy Alert */}
                  {canSeeClinical && detail.encounter.allergies && detail.encounter.allergies.toLowerCase() !== 'none' && (
                    <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-800 text-red-800 dark:text-red-200 flex items-center gap-2 font-bold">
                      <AlertOctagon className="w-4 h-4 text-red-600 shrink-0" />
                      <span>Allergy Alert: {detail.encounter.allergies}</span>
                    </div>
                  )}

                  {/* Quick Actions Strip */}
                  <div className="flex flex-wrap gap-2">
                    {canDoctorAct && (
                      <button
                        type="button"
                        onClick={() => navigate(`/consultation?patient_id=${detail.encounter.patient_id}`)}
                        className="h-9 px-3.5 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Stethoscope className="w-3.5 h-3.5" /> Open Doctor Consultation (ICD-10 / Orders)
                      </button>
                    )}
                    {canRegister && (detail.encounter.is_unidentified || detail.encounter.registration_incomplete) && (
                      <button
                        type="button"
                        onClick={() => setCompletionTarget(detail.encounter)}
                        className="h-9 px-3.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Link2 className="w-3.5 h-3.5" /> Complete / Link Identity
                      </button>
                    )}
                  </div>

                  {drawerTab === 'overview' && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 p-3.5 rounded-xl bg-muted/40 border border-border">
                        <div><div className="text-muted-foreground">Age / Sex</div><div className="font-bold text-foreground mt-0.5">{formatAge(detail.encounter.date_of_birth, detail.encounter.estimated_age)} · <span className="capitalize">{detail.encounter.gender || 'unknown'}</span></div></div>
                        <div><div className="text-muted-foreground">Arrival Method</div><div className="font-bold text-foreground mt-0.5 capitalize">{(detail.encounter.arrival_method || 'Not recorded').replace(/_/g, ' ')}</div></div>
                        <div><div className="text-muted-foreground">Billing Status</div><div className="font-bold text-amber-700 dark:text-amber-300 mt-0.5 uppercase">{detail.encounter.billing_status || 'deferred'}</div></div>
                        <div><div className="text-muted-foreground">Phone</div><div className="font-bold text-foreground mt-0.5">{detail.encounter.phone || '—'}</div></div>
                        <div><div className="text-muted-foreground">Assigned Doctor</div><div className="font-bold text-foreground mt-0.5">{detail.encounter.assigned_doctor_name || 'Unassigned'}</div></div>
                        <div><div className="text-muted-foreground">Blood Group</div><div className="font-bold text-foreground mt-0.5">{detail.encounter.blood_type || 'Unknown'}</div></div>
                      </div>

                      {canSeeClinical && (
                        <>
                          <div>
                            <h3 className="font-extrabold text-sm text-foreground mb-2">Vitals History (Preserved / Append-Only)</h3>
                            {detail.vitalsHistory.length === 0 ? (
                              <p className="text-muted-foreground">No vital signs recorded yet.</p>
                            ) : (
                              <div className="space-y-2">
                                {detail.vitalsHistory.map((v: any) => (
                                  <div key={v.id} className="p-3 rounded-xl border border-border bg-background flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex flex-wrap gap-3 text-[11px] font-semibold">
                                      {v.blood_pressure_systolic && <span className="inline-flex items-center gap-1"><Heart className="w-3 h-3 text-rose-500" /> {v.blood_pressure_systolic}/{v.blood_pressure_diastolic} mmHg</span>}
                                      {v.heart_rate && <span>HR {v.heart_rate}</span>}
                                      {v.oxygen_saturation && <span className="inline-flex items-center gap-1"><Wind className="w-3 h-3 text-blue-500" /> SpO₂ {v.oxygen_saturation}%</span>}
                                      {v.temperature && <span className="inline-flex items-center gap-1"><Thermometer className="w-3 h-3 text-amber-500" /> {v.temperature}°C</span>}
                                      {v.respiratory_rate && <span>RR {v.respiratory_rate}</span>}
                                      {v.pain_score !== null && v.pain_score !== undefined && <span>Pain {v.pain_score}/10</span>}
                                    </div>
                                    <div className="text-[10px] text-muted-foreground">
                                      {new Date(v.recorded_at).toLocaleString()} {v.nurse_name ? `· ${v.nurse_name}` : ''}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          <div>
                            <h3 className="font-extrabold text-sm text-foreground mb-2">Triage Assessments</h3>
                            {detail.triageHistory.length === 0 ? (
                              <p className="text-muted-foreground">No clinical triage assessment recorded yet.</p>
                            ) : (
                              <div className="space-y-2">
                                {detail.triageHistory.map((t: any) => {
                                  const meta = ESI_META[t.priority] || ESI_META.pending_assessment;
                                  return (
                                    <div key={t.id} className="p-3 rounded-xl border border-border bg-background space-y-1">
                                      <div className="flex items-center justify-between gap-2 flex-wrap">
                                        <span className={`px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${meta.badge}`}>{meta.label}</span>
                                        <span className="text-[10px] text-muted-foreground">{new Date(t.assessed_at).toLocaleString()}</span>
                                      </div>
                                      <div className="font-semibold text-foreground">{t.chief_complaint}</div>
                                      {t.warning_signs && <div className="text-rose-700 dark:text-rose-300 font-semibold">Warning signs: {t.warning_signs}</div>}
                                      {t.preliminary_observations && <div className="text-muted-foreground">{t.preliminary_observations}</div>}
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {drawerTab === 'triage' && canTriage && (
                    <form onSubmit={handleSubmitTriage} className="space-y-4">
                      <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 flex items-start gap-2">
                        <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>Every submission appends a new timestamped vitals &amp; triage entry — previous records are never overwritten.</span>
                      </div>

                      <div>
                        <label className="block font-bold text-foreground mb-1.5">Hospital Triage Priority (ESI 5-Level) *</label>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          {(['resuscitation', 'emergency', 'urgent', 'less_urgent', 'non_urgent'] as const).map((p) => {
                            const m = ESI_META[p];
                            const active = triageForm.priority === p;
                            return (
                              <button
                                key={p}
                                type="button"
                                onClick={() => setTriageForm((f) => ({ ...f, priority: p }))}
                                className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
                                  active ? `${m.badge} ring-2 ring-primary/30` : 'bg-background border-border hover:bg-muted'
                                }`}
                              >
                                <div className="font-extrabold text-xs">{m.label}</div>
                                <div className="text-[10px] opacity-85 mt-0.5">{m.desc}</div>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <label className="flex items-center gap-2 font-semibold text-foreground cursor-pointer">
                        <input
                          type="checkbox"
                          checked={triageForm.fast_track_stabilization}
                          onChange={(e) => setTriageForm((f) => ({ ...f, fast_track_stabilization: e.target.checked }))}
                          className="rounded"
                        />
                        <span>Fast-track stabilization (do not delay life-saving treatment for complete routine documentation)</span>
                      </label>

                      <div>
                        <label className="block font-bold text-foreground mb-1">Chief Complaint {!triageForm.fast_track_stabilization && '*'}</label>
                        <input
                          type="text"
                          value={triageForm.chief_complaint}
                          onChange={(e) => setTriageForm((f) => ({ ...f, chief_complaint: e.target.value }))}
                          placeholder="e.g., Acute chest pain radiating to left arm"
                          className="w-full h-10 px-3 rounded-xl border border-border bg-background"
                        />
                      </div>

                      <div>
                        <label className="block font-bold text-foreground mb-1.5">Critical Warning Signs</label>
                        <div className="flex flex-wrap gap-1.5">
                          {WARNING_SIGN_OPTIONS.map((w) => {
                            const on = triageForm.warning_signs.includes(w);
                            return (
                              <button
                                key={w}
                                type="button"
                                onClick={() => toggleWarningSign(w)}
                                className={`px-2.5 py-1 rounded-full border text-[11px] font-semibold cursor-pointer ${
                                  on ? 'bg-rose-600 text-white border-rose-700' : 'bg-background border-border text-foreground hover:bg-muted'
                                }`}
                              >
                                {w}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                        {[
                          { key: 'temperature', label: 'Temp (°C)', placeholder: '37.0' },
                          { key: 'blood_pressure_systolic', label: 'BP Sys', placeholder: '120' },
                          { key: 'blood_pressure_diastolic', label: 'BP Dia', placeholder: '80' },
                          { key: 'heart_rate', label: 'HR (bpm)', placeholder: '80' },
                          { key: 'respiratory_rate', label: 'RR (/min)', placeholder: '16' },
                          { key: 'oxygen_saturation', label: 'SpO₂ (%)', placeholder: '98' },
                          { key: 'pain_score', label: 'Pain (0–10)', placeholder: '0' },
                          { key: 'blood_glucose', label: 'Glucose', placeholder: '100' }
                        ].map((field) => (
                          <div key={field.key}>
                            <label className="block text-[10px] font-bold text-muted-foreground mb-1">{field.label}</label>
                            <input
                              type="number"
                              step="any"
                              value={(triageForm as any)[field.key]}
                              onChange={(e) => setTriageForm((f) => ({ ...f, [field.key]: e.target.value }))}
                              placeholder={field.placeholder}
                              className="w-full h-9 px-2.5 rounded-lg border border-border bg-background"
                            />
                          </div>
                        ))}
                      </div>

                      <div>
                        <label className="block font-bold text-foreground mb-1">Clinical Observations / Notes</label>
                        <textarea
                          rows={2}
                          value={triageForm.preliminary_observations}
                          onChange={(e) => setTriageForm((f) => ({ ...f, preliminary_observations: e.target.value }))}
                          className="w-full p-2.5 rounded-xl border border-border bg-background"
                          placeholder="Immediate nursing observations..."
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={triageSaving}
                        className="w-full h-10 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer"
                      >
                        {triageSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                        <span>Save Triage &amp; Route to Emergency Doctor</span>
                      </button>
                    </form>
                  )}

                  {drawerTab === 'orders' && (
                    <div className="space-y-4">
                      {canSeeClinical && (
                        <>
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <h3 className="font-extrabold text-sm flex items-center gap-1.5"><FlaskConical className="w-4 h-4 text-primary" /> Lab Orders ({detail.labOrders.length})</h3>
                              <button type="button" onClick={() => navigate('/lab-tests')} className="text-primary font-bold hover:underline cursor-pointer">Open Lab Module →</button>
                            </div>
                            {detail.labOrders.length === 0 ? <p className="text-muted-foreground">No lab orders yet.</p> : detail.labOrders.map((l: any) => (
                              <div key={l.id} className="p-2.5 rounded-xl border border-border flex items-center justify-between gap-2">
                                <div><span className="font-bold">{l.test_name}</span> <span className="text-[10px] uppercase font-bold text-rose-600 ml-1">{l.priority}</span>{l.results && <div className="text-muted-foreground mt-0.5">Result: {l.results}</div>}</div>
                                <span className="px-2 py-0.5 rounded bg-muted font-bold capitalize">{l.status}</span>
                              </div>
                            ))}
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <h3 className="font-extrabold text-sm flex items-center gap-1.5"><Scan className="w-4 h-4 text-primary" /> Radiology Orders ({detail.radiologyOrders.length})</h3>
                              <button type="button" onClick={() => navigate('/radiology')} className="text-primary font-bold hover:underline cursor-pointer">Open Radiology →</button>
                            </div>
                            {detail.radiologyOrders.length === 0 ? <p className="text-muted-foreground">No imaging orders yet.</p> : detail.radiologyOrders.map((ro: any) => (
                              <div key={ro.id} className="p-2.5 rounded-xl border border-border flex items-center justify-between gap-2">
                                <div><span className="font-bold">{ro.study_type}</span> <span className="text-[10px] uppercase font-bold text-rose-600 ml-1">{ro.priority}</span>{ro.impression && <div className="text-muted-foreground mt-0.5">Impression: {ro.impression}</div>}</div>
                                <span className="px-2 py-0.5 rounded bg-muted font-bold capitalize">{ro.status}</span>
                              </div>
                            ))}
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <h3 className="font-extrabold text-sm flex items-center gap-1.5"><Pill className="w-4 h-4 text-primary" /> Prescriptions ({detail.prescriptions.length})</h3>
                              <button type="button" onClick={() => navigate('/prescriptions')} className="text-primary font-bold hover:underline cursor-pointer">Open Pharmacy →</button>
                            </div>
                            {detail.prescriptions.length === 0 ? <p className="text-muted-foreground">No prescriptions yet.</p> : detail.prescriptions.map((rx: any) => (
                              <div key={rx.id} className="p-2.5 rounded-xl border border-border flex items-center justify-between gap-2">
                                <div><span className="font-bold">{rx.medication_name}</span> {rx.dosage} · {rx.frequency} <span className="text-[10px] uppercase font-bold text-rose-600 ml-1">{rx.priority}</span></div>
                                <span className="px-2 py-0.5 rounded bg-muted font-bold">{rx.status}</span>
                              </div>
                            ))}
                          </div>
                        </>
                      )}

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <h3 className="font-extrabold text-sm flex items-center gap-1.5"><Bed className="w-4 h-4 text-primary" /> Admissions ({detail.admissions.length})</h3>
                          <button type="button" onClick={() => navigate('/admissions')} className="text-primary font-bold hover:underline cursor-pointer">Open Admissions →</button>
                        </div>
                        {detail.admissions.length === 0 ? <p className="text-muted-foreground">No admission requests.</p> : detail.admissions.map((a: any) => (
                          <div key={a.id} className="p-2.5 rounded-xl border border-border flex items-center justify-between gap-2">
                            <div><span className="font-bold">#{a.id} — {a.requested_ward || a.ward || 'Ward'}</span>{a.bed_number && <span> (Bed {a.bed_number})</span>}</div>
                            <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold capitalize">{a.status}</span>
                          </div>
                        ))}
                      </div>

                      <div className="space-y-1.5">
                        <h3 className="font-extrabold text-sm flex items-center gap-1.5"><Receipt className="w-4 h-4 text-primary" /> Invoices &amp; Deferred Billing ({detail.invoices.length})</h3>
                        {detail.invoices.length === 0 ? <p className="text-muted-foreground">No invoices recorded.</p> : detail.invoices.map((inv: any) => (
                          <div key={inv.id} className="p-2.5 rounded-xl border border-border flex items-center justify-between gap-2">
                            <div><span className="font-bold">Invoice #{inv.id}</span> · {Number(inv.total_amount).toFixed(2)} ETB</div>
                            <span className={`px-2 py-0.5 rounded font-bold uppercase text-[10px] ${
                              inv.status === 'deferred' ? 'bg-amber-100 text-amber-800' : inv.status === 'paid' ? 'bg-emerald-100 text-emerald-800' : 'bg-muted'
                            }`}>{inv.status}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {drawerTab === 'referral' && detail?.encounter && (
                    <EmergencyReferralPanel
                      encounterId={detail.encounter.id}
                      patientId={detail.encounter.patient_id}
                      onUpdated={() => {
                        fetchDashboard(true);
                        if (selectedId) fetchSummary(selectedId);
                      }}
                    />
                  )}

                  {drawerTab === 'disposition' && canDoctorAct && (
                    <form onSubmit={handleSubmitDisposition} className="space-y-4">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {[
                          { key: 'discharged_home', label: 'Discharge Home', icon: LogOut, desc: 'Stabilized; record discharge instructions' },
                          { key: 'transferred_facility', label: 'Transfer to Facility', icon: ArrowRightLeft, desc: 'External referral with handover' },
                          { key: 'continuing_care', label: 'Continue ED Treatment', icon: Activity, desc: 'Keep encounter In Progress' }
                        ].map((opt) => {
                          const Icon = opt.icon;
                          const active = dispType === opt.key;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => setDispType(opt.key as any)}
                              className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                                active ? 'border-primary bg-primary/10 ring-2 ring-primary/25' : 'border-border bg-background hover:bg-muted'
                              }`}
                            >
                              <div className="font-extrabold flex items-center gap-1.5"><Icon className="w-4 h-4 text-primary" /> {opt.label}</div>
                              <div className="text-[10px] text-muted-foreground mt-0.5">{opt.desc}</div>
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          onClick={() => navigate(`/consultation?patient_id=${detail.encounter.patient_id}`)}
                          className="p-3 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-left hover:bg-emerald-50 cursor-pointer"
                        >
                          <div className="font-extrabold text-emerald-800 dark:text-emerald-200 flex items-center gap-1.5"><Bed className="w-4 h-4" /> Inpatient Admission</div>
                          <div className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80 mt-0.5">Request bed via Consultation → Ward Nurse</div>
                        </button>
                      </div>

                      {dispType === 'transferred_facility' && (
                        <div className="space-y-3 p-3.5 rounded-xl bg-indigo-50/60 dark:bg-indigo-950/25 border border-indigo-200 dark:border-indigo-800">
                          <div>
                            <label className="block font-bold mb-1">Receiving Facility *</label>
                            <input
                              type="text"
                              required
                              value={transferFacility}
                              onChange={(e) => setTransferFacility(e.target.value)}
                              placeholder="e.g., Tikur Anbessa Specialized Hospital"
                              className="w-full h-9 px-3 rounded-lg border border-border bg-background"
                            />
                          </div>
                          <div>
                            <label className="block font-bold mb-1">Clinical Reason for Transfer *</label>
                            <input
                              type="text"
                              required
                              value={transferReason}
                              onChange={(e) => setTransferReason(e.target.value)}
                              placeholder="e.g., Requires neurosurgical intervention / ICU ventilator"
                              className="w-full h-9 px-3 rounded-lg border border-border bg-background"
                            />
                          </div>
                          <div>
                            <label className="block font-bold mb-1">Handover &amp; Transport Arrangements</label>
                            <textarea
                              rows={2}
                              value={transferHandover}
                              onChange={(e) => setTransferHandover(e.target.value)}
                              placeholder="Ambulance dispatch, escort clinician, receiving contact..."
                              className="w-full p-2.5 rounded-lg border border-border bg-background"
                            />
                          </div>
                        </div>
                      )}

                      <div>
                        <label className="block font-bold mb-1">
                          {dispType === 'discharged_home' ? 'Final Assessment & Discharge Instructions' : 'Disposition Notes'}
                        </label>
                        <textarea
                          rows={3}
                          value={dispNotes}
                          onChange={(e) => setDispNotes(e.target.value)}
                          placeholder="Clinical summary, follow-up instructions, warning signs to return for..."
                          className="w-full p-2.5 rounded-xl border border-border bg-background"
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={dispSaving}
                        className="w-full h-10 rounded-xl bg-primary hover:bg-primary/90 disabled:opacity-60 text-primary-foreground font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer"
                      >
                        {dispSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                        <span>Confirm Emergency Disposition</span>
                      </button>
                    </form>
                  )}

                  {drawerTab === 'audit' && (
                    <div className="space-y-4">
                      <div>
                        <h3 className="font-extrabold text-sm mb-2 flex items-center gap-1.5"><ClipboardList className="w-4 h-4 text-primary" /> Workflow Status History</h3>
                        <div className="space-y-1.5">
                          {detail.workflowHistory.length === 0 ? <p className="text-muted-foreground">No history yet.</p> : detail.workflowHistory.map((h: any) => (
                            <div key={h.id} className="p-2.5 rounded-xl border border-border bg-background">
                              <div className="flex justify-between gap-2">
                                <span className="font-bold">{h.from_status ? `${h.from_status} → ` : ''}{h.to_status}</span>
                                <span className="text-[10px] text-muted-foreground">{new Date(h.created_at).toLocaleString()}</span>
                              </div>
                              {h.notes && <div className="text-muted-foreground mt-0.5">{h.notes}</div>}
                              {h.changed_by_name && <div className="text-[10px] text-muted-foreground">{h.changed_by_name} ({h.changed_by_role})</div>}
                            </div>
                          ))}
                        </div>
                      </div>

                      <div>
                        <h3 className="font-extrabold text-sm mb-2">Emergency Audit Logs</h3>
                        <div className="space-y-1.5">
                          {detail.emergencyAudit.length === 0 ? <p className="text-muted-foreground">No emergency audit events yet.</p> : detail.emergencyAudit.map((a: any) => (
                            <div key={a.id} className="p-2.5 rounded-xl border border-border bg-background">
                              <div className="flex justify-between gap-2">
                                <span className="font-bold capitalize">{a.action.replace(/_/g, ' ')}</span>
                                <span className="text-[10px] text-muted-foreground">{new Date(a.created_at).toLocaleString()}</span>
                              </div>
                              {a.notes && <div className="text-muted-foreground mt-0.5">{a.notes}</div>}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      <EmergencyRegistrationModal
        isOpen={showEmergencyModal}
        onClose={() => setShowEmergencyModal(false)}
        onSuccess={({ encounter }) => {
          setShowEmergencyModal(false);
          fetchDashboard(true);
          if (encounter?.id) openEncounterDrawer(encounter.id, canTriage ? 'triage' : 'overview');
        }}
      />

      <EmergencyCompletionModal
        isOpen={Boolean(completionTarget)}
        patient={completionTarget}
        onClose={() => setCompletionTarget(null)}
        onCompleted={() => {
          fetchDashboard(true);
          if (selectedId) fetchSummary(selectedId);
        }}
      />
    </div>
  );
};

export default EmergencyDepartmentPage;
