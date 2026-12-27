import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Users,
  CheckCircle2,
  Clock,
  Stethoscope,
  ListChecks,
  Search,
  RefreshCw,
  User as UserIcon,
  Phone,
  Heart,
  Droplets,
  Thermometer,
  Wind,
  Activity,
  X,
  Check,
  ChevronLeft,
  ChevronRight,
  FileText,
  History,
  AlertTriangle,
  Eye,
  ShieldCheck,
  ClipboardCheck,
} from 'lucide-react';
import { opdApi, formatDateTime } from './opdApi';
import { useToast } from '../../contexts/ToastContext';
import { useRoleAccess } from '../../hooks/useRoleAccess';
import { useAuth } from '../../contexts/AuthContext';
import { getHospitalSocket } from '../../services/socket';

type TopQueueTab = 'queue' | 'in_consultation' | 'completed' | 'all';
type DetailSubTab = 'vitals' | 'triage' | 'history';

const PRE_VITALS_STATUSES = new Set([
  'REGISTERED',
  'WAITING_FOR_TRIAGE',
  'IN_TRIAGE',
  'WAITING_FOR_VITALS',
  'RECORDING_VITALS',
]);

const computeAgeLabel = (dob?: string | null): string | null => {
  if (!dob) return null;
  const b = new Date(dob);
  if (Number.isNaN(b.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - b.getFullYear();
  const m = now.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < b.getDate())) age--;
  return age >= 0 ? `${age} years` : null;
};

const formatWaitMinutes = (mins?: number | null): string => {
  const m = Math.max(0, Number(mins || 0));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
};

const STATUS_BADGE_MAP: Record<string, { label: string; cls: string }> = {
  VITALS_COMPLETED: { label: 'Waiting', cls: 'bg-blue-50 text-blue-700 border border-blue-200' },
  TRIAGE_COMPLETED: { label: 'Waiting', cls: 'bg-blue-50 text-blue-700 border border-blue-200' },
  WAITING_FOR_OPD_COORDINATOR: { label: 'Waiting', cls: 'bg-blue-50 text-blue-700 border border-blue-200' },
  DEPARTMENT_ASSIGNED: { label: 'With Doctor', cls: 'bg-amber-50 text-amber-700 border border-amber-200' },
  DOCTOR_ASSIGNED: { label: 'With Doctor', cls: 'bg-amber-50 text-amber-700 border border-amber-200' },
  WAITING_FOR_CONSULTATION: { label: 'With Doctor', cls: 'bg-amber-50 text-amber-700 border border-amber-200' },
  WAITING_FOR_DOCTOR: { label: 'With Doctor', cls: 'bg-amber-50 text-amber-700 border border-amber-200' },
  IN_CONSULTATION: { label: 'In Consultation', cls: 'bg-emerald-50 text-emerald-700 border border-emerald-200' },
  COMPLETED: { label: 'Completed', cls: 'bg-emerald-100 text-emerald-800 border border-emerald-200' },
  DISCHARGED: { label: 'Completed', cls: 'bg-emerald-100 text-emerald-800 border border-emerald-200' },
  CANCELLED: { label: 'Cancelled', cls: 'bg-slate-100 text-slate-600 border border-slate-200' },
};

const getStatusSortRank = (rawStatus?: string | null): number => {
  const sc = String(rawStatus || '').trim().toUpperCase();
  if (['WAITING_FOR_OPD_COORDINATOR', 'VITALS_COMPLETED', 'TRIAGE_COMPLETED'].includes(sc)) return 1;
  if (['DEPARTMENT_ASSIGNED', 'DOCTOR_ASSIGNED', 'WAITING_FOR_CONSULTATION', 'WAITING_FOR_DOCTOR'].includes(sc)) return 2;
  if (['IN_CONSULTATION', 'PENDING_INVESTIGATION', 'SERVICES_ORDERED', 'FOLLOW_UP_REQUIRED', 'REFERRED'].includes(sc)) return 3;
  return 4;
};

const PRIORITY_BADGE_MAP: Record<string, string> = {
  emergency: 'bg-rose-100 text-rose-700 border border-rose-200',
  critical: 'bg-rose-100 text-rose-700 border border-rose-200',
  urgent: 'bg-rose-100 text-rose-700 border border-rose-200',
  high: 'bg-rose-100 text-rose-700 border border-rose-200',
  normal: 'bg-blue-50 text-blue-700 border border-blue-200',
  routine: 'bg-blue-50 text-blue-700 border border-blue-200',
  low: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
};

const OPDSmartQueuePage: React.FC = () => {
  const { showToast } = useToast();
  const { can } = useRoleAccess();
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const requestedEncounterId = searchParams.get('encounter_id');

  const [dashboardData, setDashboardData] = useState<any>(null);
  const [encounters, setEncounters] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [allDoctors, setAllDoctors] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Filters
  const [topTab, setTopTab] = useState<TopQueueTab>('queue');
  const [departmentFilter, setDepartmentFilter] = useState('');
  const [priorityFilter, setPriorityFilter] = useState(searchParams.get('priority') || '');
  const [search, setSearch] = useState(searchParams.get('search') || '');
  const [page, setPage] = useState(1);
  const pageSize = 6;

  // Right Panel: Patient Details & Assignment
  const [selectedEnc, setSelectedEnc] = useState<any | null>(null);
  const [detailTab, setDetailTab] = useState<DetailSubTab>('vitals');
  const [prevVisits, setPrevVisits] = useState<any[]>([]);
  const [loadingVisits, setLoadingVisits] = useState(false);

  const [assignDeptId, setAssignDeptId] = useState('');
  const [assignDoctorId, setAssignDoctorId] = useState('');
  const [assigning, setAssigning] = useState(false);

  // Optional Full Journey modal
  const [selectedJourney, setSelectedJourney] = useState<any>(null);
  const [journeyLoading, setJourneyLoading] = useState(false);

  const loadPatientVisits = async (patientId: number) => {
    setLoadingVisits(true);
    try {
      const res = await opdApi.getPreviousVisits(patientId);
      setPrevVisits(res.data?.data?.visits || []);
    } catch {
      setPrevVisits([]);
    } finally {
      setLoadingVisits(false);
    }
  };

  const selectPatientForPanel = (enc: any, deptsList = departments) => {
    setSelectedEnc(enc);
    setDetailTab('vitals');
    const initialDept = enc.assigned_department_id
      ? String(enc.assigned_department_id)
      : deptsList[0]?.id
      ? String(deptsList[0].id)
      : '';
    setAssignDeptId(initialDept);
    setAssignDoctorId(enc.assigned_doctor_id ? String(enc.assigned_doctor_id) : '');
    if (enc.patient_id) {
      loadPatientVisits(enc.patient_id);
    }
  };

  const loadAll = async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      else setRefreshing(true);

      const [dashRes, smartRes, optsRes] = await Promise.all([
        opdApi.getDashboard(),
        opdApi.getSmartQueue({ page: 1, limit: 200, sort: 'waiting_first' }),
        opdApi.getAssignmentOptions(),
      ]);

      if (dashRes.data?.success) {
        setDashboardData(dashRes.data.data);
      }

      const depts = optsRes.data?.data?.departments || [];
      const docs = optsRes.data?.data?.allDoctors || [];
      setDepartments(depts);
      setAllDoctors(docs);

      const raw = smartRes.data?.data?.encounters || [];
      const list = raw.filter(
        (item: any) => !PRE_VITALS_STATUSES.has(String(item.status_code || item.status || '').toUpperCase())
      );
      setEncounters(list);

      if (list.length > 0) {
        const fromParam = requestedEncounterId
          ? list.find((item: any) => String(item.id) === String(requestedEncounterId))
          : null;
        const current = selectedEnc ? list.find((item: any) => item.id === selectedEnc.id) : null;
        if (fromParam && (!selectedEnc || String(selectedEnc.id) !== String(fromParam.id))) {
          selectPatientForPanel(fromParam, depts);
        } else if (current) {
          setSelectedEnc(current);
        } else if (!selectedEnc) {
          const preferred =
            list.find((item: any) =>
              ['WAITING_FOR_OPD_COORDINATOR', 'VITALS_COMPLETED', 'TRIAGE_COMPLETED'].includes(item.status_code)
            ) || list[0];
          selectPatientForPanel(preferred, depts);
        }
      } else {
        setSelectedEnc(null);
      }
    } catch (err: any) {
      if (!silent) {
        showToast('error', err?.response?.data?.message || 'Failed to load Patient Queue');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadAll();
    const timer = setInterval(() => loadAll(true), 30000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!user) return;
    let socket: ReturnType<typeof getHospitalSocket> | null = null;
    try {
      socket = getHospitalSocket(user);
    } catch {
      return;
    }
    if (!socket || typeof socket.on !== 'function') return;
    const refresh = () => loadAll(true);
    socket.on('opd-queue-update', refresh);
    socket.on('patient:assigned', refresh);
    return () => {
      socket?.off('opd-queue-update', refresh);
      socket?.off('patient:assigned', refresh);
    };
  }, [user]);

  const deptDoctors = useMemo(() => {
    if (!assignDeptId) return allDoctors;
    return allDoctors.filter((d) => String(d.department_id) === String(assignDeptId));
  }, [allDoctors, assignDeptId]);

  const handleAssign = async () => {
    if (!selectedEnc) return;
    if (!assignDeptId || !assignDoctorId) {
      showToast('warning', 'Please select both a Department and a Doctor before assigning.');
      return;
    }
    setAssigning(true);
    try {
      const isAlreadyAssigned = Boolean(selectedEnc.assigned_doctor_id);
      if (isAlreadyAssigned) {
        await opdApi.reassignPatient({
          encounter_id: selectedEnc.id,
          department_id: Number(assignDeptId),
          doctor_id: Number(assignDoctorId),
          priority: (selectedEnc.triage_priority || 'normal').toLowerCase(),
          reason: 'Updated assignment from Patient Queue',
        });
      } else {
        await opdApi.assignPatient({
          encounter_id: selectedEnc.id,
          department_id: Number(assignDeptId),
          doctor_id: Number(assignDoctorId),
          priority: (selectedEnc.triage_priority || 'normal').toLowerCase(),
        });
      }
      const doc = allDoctors.find((d) => String(d.id) === String(assignDoctorId));
      showToast(
        'success',
        `Assigned ${selectedEnc.first_name} ${selectedEnc.last_name} to Dr. ${doc?.first_name || ''} ${doc?.last_name || ''}.`
      );
      await loadAll(true);
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to assign department and doctor');
    } finally {
      setAssigning(false);
    }
  };

  const openJourney = async (encounterId: number) => {
    try {
      setJourneyLoading(true);
      const res = await opdApi.getEncounterJourney(encounterId);
      if (res.data?.success) {
        setSelectedJourney(res.data.data);
      }
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to load patient journey');
    } finally {
      setJourneyLoading(false);
    }
  };

  const queueTabCounts = useMemo(() => {
    const queue = encounters.filter((e) => {
      const sc = String(e.status_code || e.status || '').toUpperCase();
      return !['COMPLETED', 'DISCHARGED', 'CANCELLED', 'IN_CONSULTATION'].includes(sc);
    }).length;
    const inConsultation = encounters.filter(
      (e) => String(e.status_code || e.status || '').toUpperCase() === 'IN_CONSULTATION'
    ).length;
    const completed = encounters.filter((e) =>
      ['COMPLETED', 'DISCHARGED'].includes(String(e.status_code || e.status || '').toUpperCase())
    ).length;
    return { queue, inConsultation, completed, all: encounters.length };
  }, [encounters]);

  const filteredEncounters = useMemo(() => {
    const filtered = encounters.filter((e) => {
      const sc = String(e.status_code || e.status || '').toUpperCase();
      if (topTab === 'queue') {
        if (['COMPLETED', 'DISCHARGED', 'CANCELLED', 'IN_CONSULTATION'].includes(sc)) return false;
      } else if (topTab === 'in_consultation') {
        if (sc !== 'IN_CONSULTATION') return false;
      } else if (topTab === 'completed') {
        if (!['COMPLETED', 'DISCHARGED'].includes(sc)) return false;
      }

      if (departmentFilter && String(e.assigned_department_id) !== String(departmentFilter)) return false;
      if (priorityFilter && String(e.triage_priority || 'normal').toLowerCase() !== priorityFilter) return false;

      const q = search.trim().toLowerCase();
      if (!q) return true;
      const fullName = `${e.first_name || ''} ${e.last_name || ''}`.toLowerCase();
      const patIdStr = `pat-${e.patient_id}`.toLowerCase();
      return (
        fullName.includes(q) ||
        patIdStr.includes(q) ||
        String(e.patient_id).includes(q) ||
        String(e.encounter_number || '').toLowerCase().includes(q)
      );
    });

    return [...filtered].sort((a, b) => {
      const rankDiff = getStatusSortRank(a.status_code || a.status) - getStatusSortRank(b.status_code || b.status);
      if (rankDiff !== 0) return rankDiff;
      return new Date(a.arrival_time || a.created_at || 0).getTime() - new Date(b.arrival_time || b.created_at || 0).getTime();
    });
  }, [encounters, topTab, departmentFilter, priorityFilter, search]);

  const totalItems = filteredEncounters.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedEncounters = filteredEncounters.slice((safePage - 1) * pageSize, safePage * pageSize);

  const s = dashboardData?.summary || {};
  const totalToday = s.totalPatientsToday ?? encounters.length;
  const checkedInCount = encounters.length;
  const waitingCount = s.waitingAssignment ?? queueTabCounts.queue;
  const completedCount = s.completedConsultations ?? queueTabCounts.completed;

  const selectedAge = selectedEnc ? computeAgeLabel(selectedEnc.date_of_birth) : null;
  const selectedGender = selectedEnc?.gender
    ? selectedEnc.gender.charAt(0).toUpperCase() + selectedEnc.gender.slice(1)
    : null;

  return (
    <div className="space-y-5">
      {/* ── Page Title ──────────────────────────────────────────────── */}
      <div>
        <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
          OPD Coordinator
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
          Patient Queue
        </p>
      </div>

      {/* ── Row 1: 4 Pastel KPI Cards Matching Screenshot ────────────── */}
      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => { setTopTab('all'); setPage(1); }}
          className="text-left rounded-2xl bg-blue-50/90 dark:bg-blue-950/30 border border-blue-200/70 dark:border-blue-900 p-4 shadow-2xs hover:shadow-md transition flex items-center gap-4 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Total Today</div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">{totalToday}</div>
            <div className="text-[11px] font-semibold text-blue-700 dark:text-blue-400 mt-0.5">OPD visits logged</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setTopTab('queue'); setPage(1); }}
          className="text-left rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900 p-4 shadow-2xs hover:shadow-md transition flex items-center gap-4 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <CheckCircle2 className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Checked In</div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">{checkedInCount}</div>
            <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">Triage &amp; Vitals ready</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setTopTab('queue'); setPage(1); }}
          className="text-left rounded-2xl bg-sky-50/90 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-900 p-4 shadow-2xs hover:shadow-md transition flex items-center gap-4 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <Clock className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Waiting</div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">{waitingCount}</div>
            <div className="text-[11px] font-semibold text-sky-700 dark:text-sky-400 mt-0.5">Awaiting assignment</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setTopTab('completed'); setPage(1); }}
          className="text-left rounded-2xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900 p-4 shadow-2xs hover:shadow-md transition flex items-center gap-4 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <CheckCircle2 className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Completed</div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">{completedCount}</div>
            <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">Consultations finished</div>
          </div>
        </button>
      </div>

      {/* ── Main 2-Column Split Workspace ────────────────────────────── */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN (7 cols): Pills + Filters + Formatted Queue Table */}
        <div className="xl:col-span-7 space-y-3.5">
          {/* 4 Queue View Pills */}
          <div className="flex flex-wrap items-center gap-2">
            {[
              { key: 'queue', label: `Patient Queue (${queueTabCounts.queue})`, icon: Users },
              { key: 'in_consultation', label: `In Consultation (${queueTabCounts.inConsultation})`, icon: Stethoscope },
              { key: 'completed', label: `Completed (${queueTabCounts.completed})`, icon: CheckCircle2 },
              { key: 'all', label: 'All Patients', icon: ListChecks },
            ].map((tab) => {
              const Icon = tab.icon;
              const active = topTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => {
                    setTopTab(tab.key as TopQueueTab);
                    setPage(1);
                  }}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer ${
                    active
                      ? 'bg-blue-600 text-white shadow-xs'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Search + Dropdowns + Refresh */}
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search patient by name or ID..."
                className="w-full h-10 pl-9 pr-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <select
              value={departmentFilter}
              onChange={(e) => {
                setDepartmentFilter(e.target.value);
                setPage(1);
              }}
              className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <option value="">All Departments</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>

            <select
              value={priorityFilter}
              onChange={(e) => {
                setPriorityFilter(e.target.value);
                setPage(1);
              }}
              className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
            >
              <option value="">All Priority</option>
              <option value="emergency">Emergency</option>
              <option value="urgent">Urgent</option>
              <option value="normal">Normal</option>
              <option value="low">Low</option>
            </select>

            <button
              type="button"
              onClick={() => loadAll(true)}
              disabled={refreshing}
              className="h-10 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-xs disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>

          {/* Patient Queue Table Card */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                    <th className="py-3 pl-4 pr-2">#</th>
                    <th className="py-3 px-2.5">Patient</th>
                    <th className="py-3 px-2.5">Visit No.</th>
                    <th className="py-3 px-2.5">Priority</th>
                    <th className="py-3 px-2.5 whitespace-nowrap">Wait Time</th>
                    <th className="py-3 px-2.5">Status</th>
                    <th className="py-3 pl-2 pr-4 text-right"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {loading && encounters.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-slate-400">
                        Loading OPD patient queue...
                      </td>
                    </tr>
                  ) : pagedEncounters.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-slate-400">
                        No triage-completed patients awaiting OPD coordination.
                      </td>
                    </tr>
                  ) : (
                    pagedEncounters.map((enc, idx) => {
                      const isSelected = selectedEnc?.id === enc.id;
                      const rowNum = (safePage - 1) * pageSize + idx + 1;
                      const statusKey = String(enc.status_code || enc.status || '').toUpperCase();
                      const statusMeta = STATUS_BADGE_MAP[statusKey] || {
                        label: statusKey.replace(/_/g, ' '),
                        cls: 'bg-slate-100 text-slate-700',
                      };
                      const priorityKey = String(enc.triage_priority || 'normal').toLowerCase();
                      const priorityLabel = priorityKey.charAt(0).toUpperCase() + priorityKey.slice(1);

                      return (
                        <tr
                          key={enc.id}
                          onClick={() => selectPatientForPanel(enc)}
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-blue-50/90 dark:bg-blue-950/40'
                              : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="py-3 pl-4 pr-2 font-bold text-slate-600 dark:text-slate-300">
                            {rowNum}
                          </td>
                          <td className="py-3 px-2.5 whitespace-nowrap">
                            <div className="flex items-center gap-2.5">
                              <div className="w-7 h-7 rounded-full bg-blue-100 dark:bg-blue-950 text-blue-600 dark:text-blue-300 flex items-center justify-center shrink-0">
                                <UserIcon className="w-3.5 h-3.5" />
                              </div>
                              <span className="font-bold text-slate-900 dark:text-white">
                                {enc.first_name} {enc.last_name}
                              </span>
                            </div>
                          </td>
                          <td className="py-3 px-2.5 font-mono text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {enc.encounter_number || `PAT-${enc.patient_id}`}
                          </td>
                          <td className="py-3 px-2.5 whitespace-nowrap">
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                                PRIORITY_BADGE_MAP[priorityKey] || PRIORITY_BADGE_MAP.normal
                              }`}
                            >
                              {priorityLabel}
                            </span>
                          </td>
                          <td className="py-3 px-2.5 font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                            {formatWaitMinutes(enc.waiting_duration_minutes)}
                          </td>
                          <td className="py-3 px-2.5 whitespace-nowrap">
                            <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${statusMeta.cls}`}>
                              {statusMeta.label}
                            </span>
                          </td>
                          <td className="py-3 pl-2 pr-4 text-right text-slate-400">
                            <ChevronRight className="w-4 h-4 inline" />
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Footer Pagination */}
            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-300">
              <span>
                Showing {totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1}–
                {Math.min(safePage * pageSize, totalItems)} of {totalItems} patients
              </span>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="w-7 h-7 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                {Array.from({ length: Math.min(5, totalPages) }, (_, i) => i + 1).map((pNum) => (
                  <button
                    key={pNum}
                    type="button"
                    onClick={() => setPage(pNum)}
                    className={`w-7 h-7 rounded-lg text-xs font-bold flex items-center justify-center cursor-pointer ${
                      safePage === pNum
                        ? 'bg-blue-600 text-white'
                        : 'border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {pNum}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="w-7 h-7 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (5 cols): Patient Details + Clinical Tabs + Assignment */}
        <div className="xl:col-span-5 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
          <div className="px-4 py-3 bg-blue-700 text-white flex items-center justify-between">
            <div className="flex items-center gap-2">
              <UserIcon className="w-4 h-4" />
              <h2 className="text-sm font-extrabold">Patient Details</h2>
            </div>
            {selectedEnc && (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => openJourney(selectedEnc.id)}
                  className="px-2 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                  title="View full patient journey"
                >
                  <Eye className="w-3 h-3" /> Journey
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedEnc(null)}
                  className="p-1 rounded-lg hover:bg-white/15 cursor-pointer"
                  aria-label="Close patient details"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>

          {!selectedEnc ? (
            <div className="p-10 text-center text-slate-400 text-xs">
              <UserIcon className="w-10 h-10 mx-auto mb-2 opacity-30" />
              Select a patient from the queue to inspect triage &amp; vitals and assign a doctor.
            </div>
          ) : (
            <div className="p-4 space-y-4">
              {/* Patient Identity Card */}
              <div className="flex items-center gap-3.5">
                <div className="w-16 h-16 rounded-full bg-gradient-to-br from-blue-600 to-indigo-600 text-white flex items-center justify-center font-extrabold text-lg shrink-0 shadow-sm">
                  {selectedEnc.first_name?.[0]}
                  {selectedEnc.last_name?.[0]}
                </div>
                <div className="min-w-0 space-y-1">
                  <h3 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white leading-tight truncate">
                    {selectedEnc.first_name} {selectedEnc.last_name}
                  </h3>
                  <span className="inline-block px-2.5 py-0.5 rounded-full bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 font-mono text-[11px] font-bold">
                    {selectedEnc.encounter_number || `PAT-${selectedEnc.patient_id}`}
                  </span>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-600 dark:text-slate-300">
                    {(selectedGender || selectedAge) && (
                      <span>
                        {[selectedGender, selectedAge].filter(Boolean).join(' · ')}
                      </span>
                    )}
                    {selectedEnc.phone && (
                      <span className="inline-flex items-center gap-1">
                        <Phone className="w-3 h-3 text-slate-400" />
                        {selectedEnc.phone}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* 3 Clinical Sub-tabs: Vitals | Triage | Medical History */}
              <div className="grid grid-cols-3 border-b border-slate-200 dark:border-slate-800">
                {[
                  { key: 'vitals', label: 'Vitals', icon: Activity },
                  { key: 'triage', label: 'Triage', icon: FileText },
                  { key: 'history', label: 'Medical History', icon: History },
                ].map((t) => {
                  const Icon = t.icon;
                  const active = detailTab === t.key;
                  return (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setDetailTab(t.key as DetailSubTab)}
                      className={`py-2 px-2 text-xs font-bold inline-flex items-center justify-center gap-1.5 border-b-2 transition cursor-pointer ${
                        active
                          ? 'border-blue-600 bg-blue-600 text-white rounded-t-xl'
                          : 'border-transparent text-slate-600 dark:text-slate-300 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      <span className="truncate">{t.label}</span>
                    </button>
                  );
                })}
              </div>

              {/* Sub-tab 1: Vitals (5-tile row + Chief Complaint & Triage Assessment strip) */}
              {detailTab === 'vitals' && (
                <div className="space-y-3">
                  <div className="grid grid-cols-5 gap-1.5">
                    <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 p-2 text-center">
                      <Heart className="w-3.5 h-3.5 text-rose-500 mx-auto mb-1" />
                      <div className="text-[10px] font-bold text-slate-500">BP</div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white leading-tight mt-0.5">
                        {selectedEnc.blood_pressure_systolic && selectedEnc.blood_pressure_diastolic
                          ? `${selectedEnc.blood_pressure_systolic}/${selectedEnc.blood_pressure_diastolic}`
                          : '—'}
                      </div>
                      <div className="text-[9px] text-slate-400">mmHg</div>
                    </div>

                    <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 p-2 text-center">
                      <Activity className="w-3.5 h-3.5 text-rose-500 mx-auto mb-1" />
                      <div className="text-[10px] font-bold text-slate-500">HR</div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white leading-tight mt-0.5">
                        {selectedEnc.heart_rate ?? '—'}
                      </div>
                      <div className="text-[9px] text-slate-400">bpm</div>
                    </div>

                    <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 p-2 text-center">
                      <Thermometer className="w-3.5 h-3.5 text-amber-500 mx-auto mb-1" />
                      <div className="text-[10px] font-bold text-slate-500">Temp</div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white leading-tight mt-0.5">
                        {selectedEnc.temperature ? `${selectedEnc.temperature}°C` : '—'}
                      </div>
                      <div className="text-[9px] text-slate-400">°C</div>
                    </div>

                    <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 p-2 text-center">
                      <Wind className="w-3.5 h-3.5 text-sky-500 mx-auto mb-1" />
                      <div className="text-[10px] font-bold text-slate-500">RR</div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white leading-tight mt-0.5">
                        {selectedEnc.respiratory_rate ?? '—'}
                      </div>
                      <div className="text-[9px] text-slate-400">/min</div>
                    </div>

                    <div className="rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200/80 dark:border-slate-800 p-2 text-center">
                      <Droplets className="w-3.5 h-3.5 text-blue-600 mx-auto mb-1" />
                      <div className="text-[10px] font-bold text-slate-500">SpO₂</div>
                      <div className="text-xs font-extrabold text-slate-900 dark:text-white leading-tight mt-0.5">
                        {selectedEnc.oxygen_saturation ? `${selectedEnc.oxygen_saturation}%` : '—'}
                      </div>
                      <div className="text-[9px] text-slate-400">%</div>
                    </div>
                  </div>

                  {/* Chief Complaint & Triage Assessment Strip */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    <div className="rounded-xl bg-blue-50/70 dark:bg-slate-950 border border-blue-100 dark:border-slate-800 p-2.5 flex items-start gap-2">
                      <ClipboardCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                      <div className="min-w-0">
                        <div className="font-bold text-slate-800 dark:text-slate-100">Chief Complaint</div>
                        <div className="text-slate-600 dark:text-slate-300 truncate mt-0.5">
                          {selectedEnc.chief_complaint || 'Not recorded'}
                        </div>
                      </div>
                    </div>

                    <div className="rounded-xl bg-blue-50/70 dark:bg-slate-950 border border-blue-100 dark:border-slate-800 p-2.5">
                      <div className="font-bold text-slate-800 dark:text-slate-100">Triage Assessment</div>
                      <div className="text-slate-600 dark:text-slate-300 truncate mt-0.5 capitalize">
                        {selectedEnc.preliminary_observations ||
                          `Stable – ${selectedEnc.triage_priority || 'Routine'}`}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Sub-tab 2: Triage */}
              {detailTab === 'triage' && (
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-700 dark:text-slate-200">Triage Priority</span>
                    <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 font-bold capitalize">
                      {selectedEnc.triage_priority || 'Normal'}
                    </span>
                  </div>
                  <div>
                    <span className="font-bold text-slate-700 dark:text-slate-200">Chief Complaint: </span>
                    <span className="text-slate-600 dark:text-slate-300">
                      {selectedEnc.chief_complaint || 'Not recorded'}
                    </span>
                  </div>
                  {selectedEnc.preliminary_observations && (
                    <div>
                      <span className="font-bold text-slate-700 dark:text-slate-200">Observations: </span>
                      <span className="text-slate-600 dark:text-slate-300">
                        {selectedEnc.preliminary_observations}
                      </span>
                    </div>
                  )}
                  <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] text-slate-500">
                    <div>Pain Score: <strong>{selectedEnc.pain_score ?? '—'}/10</strong></div>
                    <div>BMI: <strong>{selectedEnc.bmi ?? '—'}</strong></div>
                  </div>
                </div>
              )}

              {/* Sub-tab 3: Medical History & Previous Visits */}
              {detailTab === 'history' && (
                <div className="space-y-2.5 text-xs">
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5">
                    <div>
                      <span className="font-bold text-slate-700 dark:text-slate-200">Blood Type: </span>
                      <span className="text-slate-600 dark:text-slate-300">{selectedEnc.blood_type || 'Unknown'}</span>
                    </div>
                    {selectedEnc.allergies && (
                      <div className="text-rose-700 dark:text-rose-400 font-semibold flex items-center gap-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Allergies: {selectedEnc.allergies}
                      </div>
                    )}
                    {selectedEnc.medical_history && (
                      <div>
                        <span className="font-bold text-slate-700 dark:text-slate-200">Past History: </span>
                        <span className="text-slate-600 dark:text-slate-300">{selectedEnc.medical_history}</span>
                      </div>
                    )}
                  </div>

                  <div className="max-h-28 overflow-y-auto space-y-1.5">
                    {loadingVisits ? (
                      <p className="text-slate-400">Loading prior visits...</p>
                    ) : prevVisits.length === 0 ? (
                      <p className="text-slate-400">No prior visits recorded.</p>
                    ) : (
                      prevVisits.slice(0, 4).map((v) => (
                        <div
                          key={v.id}
                          className="p-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2"
                        >
                          <div className="truncate">
                            <span className="font-bold text-slate-800 dark:text-slate-100">
                              {v.department_name || 'OPD'}
                            </span>{' '}
                            {v.doctor_name ? `· Dr. ${v.doctor_name}` : ''}
                            <div className="text-[10px] text-slate-400">{formatDateTime(v.created_at)}</div>
                          </div>
                          <span className="px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 text-[10px] font-bold shrink-0">
                            {v.status}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* Department & Doctor Assignment Section Matching Screenshot */}
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Department <span className="text-rose-500">*</span>
                    </label>
                    <select
                      value={assignDeptId}
                      onChange={(e) => {
                        setAssignDeptId(e.target.value);
                        setAssignDoctorId('');
                      }}
                      className="w-full h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-semibold text-slate-800 dark:text-slate-100"
                    >
                      <option value="">Select department...</option>
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">
                      Doctor <span className="text-rose-500">*</span>
                    </label>
                    <select
                      value={assignDoctorId}
                      onChange={(e) => setAssignDoctorId(e.target.value)}
                      className="w-full h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-semibold text-slate-800 dark:text-slate-100"
                    >
                      <option value="">Select doctor...</option>
                      {deptDoctors.map((doc) => (
                        <option key={doc.id} value={doc.id} disabled={!doc.is_available || doc.is_on_leave}>
                          Dr. {doc.first_name} {doc.last_name} ({doc.active_workload}/{doc.max_active_patients})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {can('opd_coordinator:assign') && (
                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <button
                      type="button"
                      onClick={() => setSelectedEnc(null)}
                      className="py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 text-slate-700 dark:text-slate-200 text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" /> Cancel
                    </button>
                    <button
                      type="button"
                      disabled={assigning || !assignDeptId || !assignDoctorId}
                      onClick={handleAssign}
                      className="py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {assigning ? 'Assigning...' : selectedEnc.assigned_doctor_id ? 'Reassign' : 'Assign'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Journey & Assignment History Modal */}
      {(selectedJourney || journeyLoading) && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-card border border-border rounded-2xl shadow-2xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-primary" />
                <h3 className="text-base font-extrabold text-foreground">Patient Journey &amp; Assignment History</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedJourney(null)}
                className="p-1.5 rounded-lg hover:bg-muted cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-5 text-xs">
              {journeyLoading ? (
                <div className="py-10 text-center text-muted-foreground">Loading patient journey...</div>
              ) : (
                selectedJourney && (
                  <>
                    <div className="p-3.5 rounded-xl bg-muted/40 border border-border grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <div>
                        <div className="text-muted-foreground">Patient</div>
                        <div className="font-bold text-foreground">
                          {selectedJourney.encounter.first_name} {selectedJourney.encounter.last_name}
                        </div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">Encounter #</div>
                        <div className="font-mono font-bold">{selectedJourney.encounter.encounter_number}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">Stage</div>
                        <div className="font-bold text-primary">{selectedJourney.encounter.current_workflow_stage}</div>
                      </div>
                      <div>
                        <div className="text-muted-foreground">Assigned To</div>
                        <div className="font-bold">
                          {selectedJourney.encounter.assigned_doctor_name
                            ? `Dr. ${selectedJourney.encounter.assigned_doctor_name}`
                            : 'Unassigned'}
                        </div>
                      </div>
                    </div>

                    <div>
                      <h4 className="font-extrabold uppercase tracking-wider text-[11px] text-muted-foreground mb-2">
                        Workflow Status Timeline
                      </h4>
                      <div className="space-y-2 border-l-2 border-primary/30 pl-4">
                        {(selectedJourney.workflowHistory || []).map((w: any) => (
                          <div key={w.id} className="bg-muted/20 border border-border rounded-xl p-2.5">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-bold text-foreground">
                                {w.from_status || 'START'} → {w.to_status}
                              </span>
                              <span className="text-[11px] text-muted-foreground">{formatDateTime(w.created_at)}</span>
                            </div>
                            {w.notes && <div className="text-muted-foreground mt-0.5">{w.notes}</div>}
                          </div>
                        ))}
                      </div>
                    </div>

                    <div>
                      <h4 className="font-extrabold uppercase tracking-wider text-[11px] text-muted-foreground mb-2">
                        OPD Assignment &amp; Reassignment Audit
                      </h4>
                      <div className="space-y-2">
                        {(selectedJourney.assignmentHistory || []).map((ah: any) => (
                          <div key={ah.id} className="p-3 rounded-xl border border-border bg-card">
                            <div className="flex items-center justify-between">
                              <span className="font-bold capitalize text-primary">{ah.action}</span>
                              <span className="text-muted-foreground">{formatDateTime(ah.performed_at)}</span>
                            </div>
                            <div className="mt-1">
                              To <span className="font-semibold">{ah.to_department_name}</span> / Dr. {ah.to_doctor_name}
                              {ah.from_doctor_name ? ` (from Dr. ${ah.from_doctor_name})` : ''}
                            </div>
                            {ah.reason && <div className="text-muted-foreground mt-0.5">Reason: {ah.reason}</div>}
                          </div>
                        ))}
                        {(selectedJourney.assignmentHistory || []).length === 0 && (
                          <div className="text-muted-foreground">No assignment history recorded for this encounter yet.</div>
                        )}
                      </div>
                    </div>
                  </>
                )
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default OPDSmartQueuePage;
