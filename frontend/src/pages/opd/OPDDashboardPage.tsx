import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Users,
  CheckCircle2,
  Clock,
  Bed,
  PieChart as PieChartIcon,
  Zap,
  ArrowLeftRight,
  Stethoscope,
  FileBarChart2,
  ChevronUp,
  ChevronDown,
  Info,
  ArrowRight,
  User as UserIcon,
} from 'lucide-react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { opdApi } from './opdApi';
import { useToast } from '../../contexts/ToastContext';
import { useAuth } from '../../contexts/AuthContext';
import { getHospitalSocket } from '../../services/socket';

const PRE_VITALS_STATUSES = new Set([
  'REGISTERED',
  'WAITING_FOR_TRIAGE',
  'IN_TRIAGE',
  'WAITING_FOR_VITALS',
  'RECORDING_VITALS',
]);

const DEPT_COLORS = ['#2563eb', '#10b981', '#f59e0b', '#8b5cf6', '#06b6d4', '#ec4899'];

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

const formatWaitMinutes = (mins?: number | null): string => {
  const m = Math.max(0, Number(mins || 0));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
};

const OPDDashboardPage: React.FC = () => {
  const { showToast } = useToast();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [dashboardData, setDashboardData] = useState<any>(null);
  const [recentEncounters, setRecentEncounters] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [trendRange, setTrendRange] = useState<'today' | 'week' | 'month'>('today');
  const [awaitingCollapsed, setAwaitingCollapsed] = useState(false);

  const loadAll = async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const [dashRes, smartRes] = await Promise.all([
        opdApi.getDashboard(),
        opdApi.getSmartQueue({ page: 1, limit: 50, sort: 'waiting_first' }),
      ]);
      if (dashRes.data?.success) {
        setDashboardData(dashRes.data.data);
      }
      const raw = smartRes.data?.data?.encounters || [];
      const filtered = raw.filter(
        (e: any) => !PRE_VITALS_STATUSES.has(String(e.status_code || e.status || '').toUpperCase())
      );
      setRecentEncounters(filtered);
    } catch (err: any) {
      if (!silent) {
        showToast('error', err?.response?.data?.message || 'Failed to load OPD Coordinator Dashboard');
      }
    } finally {
      setLoading(false);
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

  const s = dashboardData?.summary || {};
  const totalOpdToday = s.totalPatientsToday ?? recentEncounters.length;
  const checkedInCount =
    (s.vitalsCompleted ?? 0) + (s.assignedToDoctors ?? 0) + (s.completedConsultations ?? 0) ||
    recentEncounters.length;
  const awaitingAssignmentCount =
    s.waitingAssignment ??
    recentEncounters.filter((e) =>
      ['WAITING_FOR_OPD_COORDINATOR', 'VITALS_COMPLETED', 'TRIAGE_COMPLETED'].includes(
        String(e.status_code || e.status || '').toUpperCase()
      )
    ).length;
  const inConsultationCount = s.inConsultation ?? 0;

  const flowTrendData = useMemo(() => {
    const raw = dashboardData?.patientFlowTrend?.[trendRange] || [];
    if (raw.length > 0) return raw;
    return [
      { label: '8AM', totalVisits: 0, completed: 0 },
      { label: '10AM', totalVisits: 0, completed: 0 },
      { label: '12PM', totalVisits: 0, completed: 0 },
      { label: '2PM', totalVisits: 0, completed: 0 },
      { label: '4PM', totalVisits: 0, completed: 0 },
    ];
  }, [dashboardData, trendRange]);

  const deptLoadData = useMemo(() => {
    const rows = dashboardData?.departmentPerformance || [];
    const active = rows
      .map((d: any) => ({
        id: d.id,
        name: d.name,
        value: Number(d.patient_volume_today || d.waiting_patients || d.active_consultations || 0),
      }))
      .filter((d: any) => d.value > 0);
    const total = active.reduce((sum: number, d: any) => sum + d.value, 0);
    const list =
      active.length > 0
        ? active.slice(0, 5)
        : rows.slice(0, 4).map((d: any) => ({ id: d.id, name: d.name, value: 0 }));
    return {
      total,
      items: list.map((d: any, idx: number) => ({
        ...d,
        color: DEPT_COLORS[idx % DEPT_COLORS.length],
        pct: total > 0 ? Math.round((d.value / total) * 100) : 0,
      })),
    };
  }, [dashboardData]);

  const awaitingPatients = useMemo(
    () =>
      recentEncounters.filter((e) =>
        ['WAITING_FOR_OPD_COORDINATOR', 'VITALS_COMPLETED', 'TRIAGE_COMPLETED'].includes(
          String(e.status_code || e.status || '').toUpperCase()
        )
      ),
    [recentEncounters]
  );

  const visibleRecentRows = useMemo(
    () =>
      [...recentEncounters]
        .sort((a, b) => {
          const rankDiff = getStatusSortRank(a.status_code || a.status) - getStatusSortRank(b.status_code || b.status);
          if (rankDiff !== 0) return rankDiff;
          return new Date(a.arrival_time || a.created_at || 0).getTime() - new Date(b.arrival_time || b.created_at || 0).getTime();
        })
        .slice(0, 5),
    [recentEncounters]
  );

  return (
    <div className="space-y-5">
      {/* ── Page Header ──────────────────────────────────────────────── */}
      <div>
        <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
          OPD Coordinator Dashboard
        </h1>
        <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
          Monitor patient flow and manage OPD operations
        </p>
      </div>

      {/* ── Row 1: 4 Pastel KPI Cards ────────────────────────────────── */}
      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => navigate('/opd/smart-queue')}
          className="text-left rounded-2xl bg-blue-50/90 dark:bg-blue-950/30 border border-blue-200/70 dark:border-blue-900 p-4 shadow-2xs hover:shadow-md transition flex items-center gap-4 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Total OPD Today</div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">
              {loading && !dashboardData ? '—' : totalOpdToday}
            </div>
            <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
              ↑ Active OPD encounters
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/opd/smart-queue')}
          className="text-left rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900 p-4 shadow-2xs hover:shadow-md transition flex items-center gap-4 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <CheckCircle2 className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Checked In</div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">
              {loading && !dashboardData ? '—' : checkedInCount}
            </div>
            <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
              ↑ Triage &amp; Vitals completed
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/opd/smart-queue')}
          className="text-left rounded-2xl bg-sky-50/90 dark:bg-sky-950/30 border border-sky-200/70 dark:border-sky-900 p-4 shadow-2xs hover:shadow-md transition flex items-center gap-4 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
            <Clock className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Awaiting Assignment</div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">
              {loading && !dashboardData ? '—' : awaitingAssignmentCount}
            </div>
            <div className="text-[11px] font-semibold text-sky-700 dark:text-sky-400 mt-0.5">
              Ready for doctor allocation
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => navigate('/opd/doctor-queues')}
          className="text-left rounded-2xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-900 p-4 shadow-2xs hover:shadow-md transition flex items-center gap-4 cursor-pointer"
        >
          <div className="w-12 h-12 rounded-full bg-amber-500 text-white flex items-center justify-center shadow-sm shrink-0">
            <Bed className="w-5 h-5" />
          </div>
          <div>
            <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">In Consultation</div>
            <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">
              {loading && !dashboardData ? '—' : inConsultationCount}
            </div>
            <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 mt-0.5">
              Active doctor visits
            </div>
          </div>
        </button>
      </div>

      {/* ── Row 2: Patient Flow Trend | Department Load | Quick Actions ── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* Patient Flow Trend */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-blue-600" />
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">Patient Flow Trend</h2>
            </div>
            <div className="inline-flex items-center rounded-xl bg-slate-100 dark:bg-slate-800 p-0.5 text-[11px] font-bold">
              {[
                { key: 'today', label: 'Today' },
                { key: 'week', label: 'This Week' },
                { key: 'month', label: 'This Month' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setTrendRange(opt.key as 'today' | 'week' | 'month')}
                  className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                    trendRange === opt.key
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-center gap-5 text-[11px] font-bold text-slate-600 dark:text-slate-300 mb-2">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-blue-600" /> Total Visits
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" /> Completed
            </span>
          </div>

          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={flowTrendData} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    fontSize: '12px',
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="totalVisits"
                  name="Total Visits"
                  stroke="#2563eb"
                  strokeWidth={2.5}
                  dot={{ r: 3.5, fill: '#2563eb' }}
                  activeDot={{ r: 5 }}
                />
                <Line
                  type="monotone"
                  dataKey="completed"
                  name="Completed"
                  stroke="#10b981"
                  strokeWidth={2.5}
                  dot={{ r: 3.5, fill: '#10b981' }}
                  activeDot={{ r: 5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Department Load */}
        <div className="lg:col-span-4 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs flex flex-col">
          <div className="flex items-center gap-2 mb-3">
            <PieChartIcon className="w-4 h-4 text-blue-600" />
            <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">Department Load</h2>
          </div>

          <div className="flex-1 grid grid-cols-12 gap-2 items-center">
            <div className="col-span-6 h-40 relative flex items-center justify-center">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={
                      deptLoadData.total > 0
                        ? deptLoadData.items
                        : [{ name: 'No active load', value: 1, color: '#e2e8f0' }]
                    }
                    dataKey="value"
                    nameKey="name"
                    innerRadius={38}
                    outerRadius={60}
                    paddingAngle={deptLoadData.total > 0 ? 2 : 0}
                  >
                    {(deptLoadData.total > 0
                      ? deptLoadData.items
                      : [{ color: '#e2e8f0' }]
                    ).map((entry: any, index: number) => (
                      <Cell key={`cell-${index}`} fill={entry.color} stroke="none" />
                    ))}
                  </Pie>
                  {deptLoadData.total > 0 && <Tooltip />}
                </PieChart>
              </ResponsiveContainer>
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                <span className="text-lg font-extrabold text-slate-900 dark:text-white leading-none">
                  {deptLoadData.total}
                </span>
                <span className="text-[10px] font-semibold text-slate-500 mt-0.5">Total</span>
              </div>
            </div>

            <div className="col-span-6 space-y-2 text-xs">
              {deptLoadData.items.length === 0 ? (
                <p className="text-slate-400">No departments configured.</p>
              ) : (
                deptLoadData.items.map((dept: any) => (
                  <div key={dept.id} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: dept.color }}
                      />
                      <span className="font-semibold text-slate-700 dark:text-slate-200 truncate">
                        {dept.name}
                      </span>
                    </span>
                    <span className="font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap text-[11px]">
                      {dept.value} ({dept.pct}%)
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Quick Actions */}
        <div className="lg:col-span-3 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden flex flex-col">
          <div className="px-4 py-3 bg-blue-700 text-white flex items-center gap-2">
            <Zap className="w-4 h-4" />
            <h2 className="text-sm font-extrabold">Quick Actions</h2>
          </div>

          <div className="p-3 grid grid-cols-2 gap-2.5 flex-1">
            {[
              {
                label: 'Manage Patient Queue',
                icon: Users,
                to: '/opd/smart-queue',
              },
              {
                label: 'Patient Transfers',
                icon: ArrowLeftRight,
                to: '/opd/assignment',
              },
              {
                label: 'Doctor Queues',
                icon: Stethoscope,
                to: '/opd/doctor-queues',
              },
              {
                label: 'OPD Reports',
                icon: FileBarChart2,
                to: '/opd/reports',
              },
            ].map((act) => {
              const Icon = act.icon;
              return (
                <Link
                  key={act.to}
                  to={act.to}
                  className="rounded-xl border border-blue-100 dark:border-slate-800 bg-blue-50/60 dark:bg-slate-950/60 hover:bg-blue-100/70 dark:hover:bg-slate-800 p-3 flex flex-col items-center justify-center text-center gap-1.5 transition"
                >
                  <Icon className="w-5 h-5 text-blue-600" />
                  <span className="text-[11px] font-bold text-slate-800 dark:text-slate-100 leading-tight">
                    {act.label}
                  </span>
                </Link>
              );
            })}
          </div>
        </div>
      </div>

      {/* ── Row 3: Recent OPD Patients | Patients Awaiting Assignment ──── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Recent OPD Patients */}
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-blue-600" />
              <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">Recent OPD Patients</h2>
            </div>
            <Link
              to="/opd/smart-queue"
              className="text-xs font-bold text-blue-600 hover:underline inline-flex items-center gap-1"
            >
              <span>View All</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-100 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-50/60 dark:bg-slate-950/40">
                  <th className="py-2.5 pl-4 pr-2">#</th>
                  <th className="py-2.5 px-2.5">Patient</th>
                  <th className="py-2.5 px-2.5">Visit No.</th>
                  <th className="py-2.5 px-2.5">Department</th>
                  <th className="py-2.5 px-2.5">Status</th>
                  <th className="py-2.5 px-2.5">Wait Time</th>
                  <th className="py-2.5 pl-2.5 pr-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {visibleRecentRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400">
                      No patients dispatched from Triage/Vitals to OPD yet.
                    </td>
                  </tr>
                ) : (
                  visibleRecentRows.map((enc, idx) => {
                    const statusKey = String(enc.status_code || enc.status || '').toUpperCase();
                    const statusMeta = STATUS_BADGE_MAP[statusKey] || {
                      label: statusKey.replace(/_/g, ' '),
                      cls: 'bg-slate-100 text-slate-700',
                    };
                    return (
                      <tr key={enc.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 pl-4 pr-2 font-bold text-slate-600 dark:text-slate-300">
                          {idx + 1}
                        </td>
                        <td className="py-2.5 px-2.5 font-bold text-slate-900 dark:text-white whitespace-nowrap">
                          {enc.first_name} {enc.last_name}
                        </td>
                        <td className="py-2.5 px-2.5 font-mono text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {enc.encounter_number || `PAT-${enc.patient_id}`}
                        </td>
                        <td className="py-2.5 px-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {enc.assigned_department_name || '—'}
                        </td>
                        <td className="py-2.5 px-2.5 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${statusMeta.cls}`}>
                            {statusMeta.label}
                          </span>
                        </td>
                        <td className="py-2.5 px-2.5 font-semibold text-slate-700 dark:text-slate-200 whitespace-nowrap">
                          {formatWaitMinutes(enc.waiting_duration_minutes)}
                        </td>
                        <td className="py-2.5 pl-2.5 pr-4 text-right">
                          <button
                            type="button"
                            onClick={() => navigate(`/opd/smart-queue?encounter_id=${enc.id}`)}
                            className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold cursor-pointer"
                          >
                            View
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Patients Awaiting Assignment */}
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
          <div className="px-4 py-3 bg-blue-700 text-white flex items-center justify-between">
            <div className="flex items-center gap-2">
              <UserIcon className="w-4 h-4" />
              <h2 className="text-sm font-extrabold">Patients Awaiting Assignment</h2>
              <span className="px-2 py-0.5 rounded-full bg-white text-blue-700 text-[11px] font-extrabold">
                {awaitingAssignmentCount}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setAwaitingCollapsed((v) => !v)}
              className="p-1 rounded-lg hover:bg-white/15 cursor-pointer"
              aria-label="Toggle awaiting assignment panel"
            >
              {awaitingCollapsed ? <ChevronDown className="w-4 h-4" /> : <ChevronUp className="w-4 h-4" />}
            </button>
          </div>

          {!awaitingCollapsed && (
            <div className="p-4 bg-gradient-to-br from-blue-50/70 to-sky-50/40 dark:from-slate-900 dark:to-slate-950 space-y-3">
              <div className="flex items-start gap-2.5 text-xs text-slate-700 dark:text-slate-200">
                <Info className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                <p className="leading-relaxed">
                  Select a patient from the queue to view details, check vital signs, and assign the appropriate
                  department and doctor.
                </p>
              </div>

              {awaitingPatients.length > 0 ? (
                <div className="space-y-2">
                  {awaitingPatients.slice(0, 3).map((p) => (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-blue-100 dark:border-slate-800 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 dark:text-white truncate">
                          {p.first_name} {p.last_name}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {p.encounter_number} · {p.chief_complaint || 'Vitals recorded'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => navigate(`/opd/smart-queue?encounter_id=${p.id}`)}
                        className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold shrink-0 cursor-pointer"
                      >
                        Assign →
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="pt-1 flex justify-end">
                  <Link
                    to="/opd/smart-queue"
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
                  >
                    <span>Open Patient Queue</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default OPDDashboardPage;
