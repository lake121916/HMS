import React, { useState, useEffect, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import {
  Users, Calendar, Stethoscope, Building2, Bed,
  DollarSign, FileText, GraduationCap,
  HeartPulse, FlaskConical, Pill, Scan, CheckCircle2, Clock,
  AlertTriangle, BarChart2, Globe, Activity,
  Bell, Zap, ShieldCheck, Database, Server, ChevronRight,
} from 'lucide-react';
import {
  ResponsiveContainer, LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid,
  PieChart, Pie, Cell, BarChart, Bar,
} from 'recharts';
import {
  GovKpiCard, GovErrorBanner, formatEtb, formatUptime,
} from '../../components/governance/GovernanceDashboardUI';

type MdTab =
  | 'overview' | 'hospital' | 'opd' | 'appointments' | 'patients'
  | 'nursing' | 'laboratory' | 'pharmacy' | 'radiology' | 'help';

type PerfSubTab = 'patient_trend' | 'admissions' | 'appointments' | 'bed_occupancy';

function formatRelativeTime(iso?: string): string {
  if (!iso) return '';
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.max(0, Math.floor(diffMs / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function formatShortDay(isoDay: string): string {
  const d = new Date(`${isoDay}T00:00:00`);
  if (Number.isNaN(d.getTime())) return isoDay;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export const MedicalDirectorDashboardPage: React.FC = () => {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const rawTab = (searchParams.get('tab') || 'overview') as MdTab;
  const activeTab: MdTab = [
    'overview', 'hospital', 'opd', 'appointments', 'patients',
    'nursing', 'laboratory', 'pharmacy', 'radiology', 'help',
  ].includes(rawTab)
    ? rawTab
    : 'overview';

  const [daysRange, setDaysRange] = useState<number>(30);
  const [perfTab, setPerfTab] = useState<PerfSubTab>('patient_trend');

  const [overview, setOverview] = useState<any>(null);
  const [hospitalStats, setHospitalStats] = useState<any>(null);
  const [opdStats, setOpdStats] = useState<any>(null);
  const [admStats, setAdmStats] = useState<any>(null);
  const [finStats, setFinStats] = useState<any>(null);
  const [deptPerf, setDeptPerf] = useState<any[]>([]);
  const [approvals, setApprovals] = useState<any>(null);
  const [oversight, setOversight] = useState<any>(null);

  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setError(null);
    const endpoints = [
      { key: 'overview', url: '/medical-director/dashboard/overview' },
      { key: 'hospital', url: `/medical-director/dashboard/hospital-statistics?days=${daysRange}` },
      { key: 'opd', url: '/medical-director/dashboard/opd-statistics' },
      { key: 'admissions', url: '/medical-director/dashboard/admission-statistics' },
      { key: 'finance', url: '/medical-director/dashboard/financial-statistics' },
      { key: 'departments', url: '/medical-director/dashboard/department-performance' },
      { key: 'approvals', url: '/medical-director/dashboard/pending-approvals' },
      { key: 'oversight', url: '/medical-director/dashboard/subsystem-oversight' },
    ];
    const results = await Promise.allSettled(endpoints.map((ep) => api.get(ep.url)));
    const errors: string[] = [];
    results.forEach((r, idx) => {
      const label = endpoints[idx].key;
      if (r.status === 'fulfilled') {
        const payload = r.value.data?.data;
        if (label === 'overview') setOverview(payload || null);
        if (label === 'hospital') setHospitalStats(payload || null);
        if (label === 'opd') setOpdStats(payload || null);
        if (label === 'admissions') setAdmStats(payload || null);
        if (label === 'finance') setFinStats(payload || null);
        if (label === 'departments') setDeptPerf(payload?.departments || []);
        if (label === 'approvals') setApprovals(payload || null);
        if (label === 'oversight') setOversight(payload || null);
      } else {
        const err: any = r.reason;
        const status = err?.response?.status;
        const msg = err?.response?.data?.message || err?.message || 'Request failed';
        errors.push(`${label}${status ? ` (${status})` : ''}: ${msg}`);
      }
    });
    if (errors.length > 0) setError(`Some telemetry failed to load — ${errors.join(' · ')}`);
  }, [daysRange]);

  useEffect(() => {
    loadData();
    const id = setInterval(() => loadData(), 30000);
    return () => clearInterval(id);
  }, [loadData]);

  const hosp = overview?.hospital || {};
  const inp = overview?.inpatient || {};
  const app = overview?.approvals || {};
  const fin = overview?.financial || {};
  const sys = overview?.systemStatus || {};
  const recentActivities: any[] = overview?.recentActivities || [];

  const displayName = `${user?.firstName || 'Abebe'} ${user?.lastName || 'Bekele'}`.trim();

  // Build unified trend dataset across selected range
  const trendMap = new Map<string, { day: string; label: string; opd: number; inpatient: number; discharges: number; appointments: number; registrations: number }>();
  const ensureDay = (day: string) => {
    if (!trendMap.has(day)) {
      trendMap.set(day, { day, label: formatShortDay(day), opd: 0, inpatient: 0, discharges: 0, appointments: 0, registrations: 0 });
    }
    return trendMap.get(day)!;
  };
  (hospitalStats?.visitTrend || []).forEach((r: any) => { ensureDay(r.day).opd = r.count; });
  (hospitalStats?.admissionTrend || []).forEach((r: any) => { ensureDay(r.day).inpatient = r.count; });
  (hospitalStats?.dischargeTrend || []).forEach((r: any) => { ensureDay(r.day).discharges = r.count; });
  (hospitalStats?.appointmentTrend || []).forEach((r: any) => { ensureDay(r.day).appointments = r.count; });
  (hospitalStats?.registrationTrend || []).forEach((r: any) => { ensureDay(r.day).registrations = r.count; });
  const trendData = Array.from(trendMap.values()).sort((a, b) => a.day.localeCompare(b.day));

  // Real OPD vs Inpatient distribution donut
  const totalOpdCount = trendData.reduce((acc, d) => acc + d.opd, 0);
  const totalInpCount = trendData.reduce((acc, d) => acc + d.inpatient, 0);
  const distBase = totalOpdCount + totalInpCount;
  const opdPct = distBase > 0 ? Math.round((totalOpdCount / distBase) * 100) : 0;
  const inpPct = distBase > 0 ? 100 - opdPct : 0;
  const distributionData = distBase > 0
    ? [
        { name: 'OPD', value: totalOpdCount, color: '#1d4ed8' },
        { name: 'Inpatient', value: totalInpCount, color: '#10b981' },
      ]
    : [{ name: 'No Data', value: 1, color: '#cbd5e1' }];

  // Build real Pending Approvals list matching reference card
  const approvalItems: { title: string; subtitle: string; badge: string; badgeCls: string; icon: React.ElementType; iconCls: string; to: string }[] = [];
  if ((approvals?.birthCertificates?.length || 0) > 0) {
    const b = approvals.birthCertificates[0];
    approvalItems.push({
      title: 'Birth Certificate Request',
      subtitle: `${b.baby_name || b.registration_number || 'Maternity'} — ${formatRelativeTime(b.created_at)}`,
      badge: `${app.pending_birth_certificates || approvals.birthCertificates.length} Pending`,
      badgeCls: 'bg-blue-100 text-blue-700',
      icon: FileText,
      iconCls: 'bg-blue-100 text-blue-600',
      to: '/board/birth-certificates',
    });
  } else {
    approvalItems.push({
      title: 'Birth Certificate Request',
      subtitle: 'Birth records & certifications',
      badge: (app.pending_birth_certificates || 0) > 0 ? `${app.pending_birth_certificates} Pending` : 'Clear',
      badgeCls: (app.pending_birth_certificates || 0) > 0 ? 'bg-blue-100 text-blue-700' : 'bg-emerald-50 text-emerald-700',
      icon: FileText,
      iconCls: 'bg-blue-100 text-blue-600',
      to: '/board/birth-certificates',
    });
  }
  if ((approvals?.deathCertificates?.length || 0) > 0) {
    const d = approvals.deathCertificates[0];
    approvalItems.push({
      title: 'Death Record Review',
      subtitle: `${d.patient_name || d.record_number || 'Records'} — ${formatRelativeTime(d.created_at)}`,
      badge: `${app.pending_death_certificates || approvals.deathCertificates.length} Pending`,
      badgeCls: 'bg-rose-100 text-rose-700',
      icon: AlertTriangle,
      iconCls: 'bg-rose-100 text-rose-600',
      to: '/board/death-certificates',
    });
  } else {
    approvalItems.push({
      title: 'Death Record Review',
      subtitle: 'Clinical verification queue',
      badge: (app.pending_death_certificates || 0) > 0 ? `${app.pending_death_certificates} Pending` : 'Clear',
      badgeCls: (app.pending_death_certificates || 0) > 0 ? 'bg-rose-100 text-rose-700' : 'bg-emerald-50 text-emerald-700',
      icon: AlertTriangle,
      iconCls: 'bg-rose-100 text-rose-600',
      to: '/board/death-certificates',
    });
  }
  if ((approvals?.scholarships?.length || 0) > 0) {
    const s = approvals.scholarships[0];
    approvalItems.push({
      title: 'Scholarship Application',
      subtitle: `${s.applicant_name || 'Academic'} — ${formatRelativeTime(s.created_at)}`,
      badge: `${app.pending_scholarships || approvals.scholarships.length} Pending`,
      badgeCls: 'bg-emerald-100 text-emerald-700',
      icon: GraduationCap,
      iconCls: 'bg-emerald-100 text-emerald-600',
      to: '/board/scholarships',
    });
  } else {
    approvalItems.push({
      title: 'Scholarship Application',
      subtitle: 'Staff academic governance',
      badge: (app.pending_scholarships || 0) > 0 ? `${app.pending_scholarships} Pending` : 'Clear',
      badgeCls: (app.pending_scholarships || 0) > 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-emerald-50 text-emerald-700',
      icon: GraduationCap,
      iconCls: 'bg-emerald-100 text-emerald-600',
      to: '/board/scholarships',
    });
  }

  return (
    <div className="space-y-4 pb-8">
      {error && <GovErrorBanner message={error} />}

      {/* ── EXECUTIVE DASHBOARD (MATCHING REFERENCE DESIGN) ────── */}
      {activeTab === 'overview' && (
        <div className="space-y-4">
          {/* 1. Blue Welcome Hero Banner with Blended Hospital Building Photo */}
          <div className="relative overflow-hidden rounded-2xl bg-gradient-to-r from-[#0b47a1] via-[#1971c2] to-[#3b82f6] text-white shadow-sm min-h-[104px] flex items-center">
            <img
              src="/images/hospital.jpg.webp"
              alt=""
              aria-hidden="true"
              className="hidden sm:block absolute right-0 top-0 h-full w-[48%] object-cover opacity-85 mix-blend-normal pointer-events-none select-none"
              style={{
                WebkitMaskImage: 'linear-gradient(to left, rgba(0,0,0,1) 55%, rgba(0,0,0,0) 100%)',
                maskImage: 'linear-gradient(to left, rgba(0,0,0,1) 55%, rgba(0,0,0,0) 100%)',
              }}
            />
            <div className="relative z-10 flex items-center gap-4 px-6 py-5">
              <div className="w-11 h-11 rounded-full bg-white/15 flex items-center justify-center shrink-0">
                <Activity className="w-7 h-7 text-white" strokeWidth={2.5} />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight leading-tight">
                  Welcome, Dr. {displayName}
                </h1>
                <p className="text-xs sm:text-sm italic text-blue-100 mt-0.5">
                  Alem Ketema Enat Hospital
                </p>
              </div>
            </div>
          </div>

          {/* 2. 5 Pastel Executive KPI Cards */}
          <div className="grid grid-cols-1 min-[460px]:grid-cols-2 lg:grid-cols-5 gap-3.5">
            {[
              {
                label: 'Total Beds',
                value: inp.total_beds ?? 0,
                pill: `${inp.available_beds ?? 0} free`,
                icon: Bed,
                bg: 'bg-gradient-to-br from-[#f2f7ff] to-[#e4efff] border-[#d3e4ff]',
                iconCls: 'text-[#1d63dc]',
                pillCls: 'text-emerald-700',
              },
              {
                label: 'Total Staff',
                value: hosp.total_staff ?? 0,
                pill: `${hosp.total_doctors ?? 0} docs`,
                icon: Users,
                bg: 'bg-gradient-to-br from-[#f0fdf6] to-[#ddf8ea] border-[#c8eed8]',
                iconCls: 'text-[#16a34a]',
                pillCls: 'text-emerald-700',
              },
              {
                label: 'Appointments Today',
                value: hosp.todays_appointments ?? 0,
                pill: `${hosp.total_departments ?? 0} depts`,
                icon: Calendar,
                bg: 'bg-gradient-to-br from-[#f8f3ff] to-[#efe4ff] border-[#e0cdfd]',
                iconCls: 'text-[#7c3aed]',
                pillCls: 'text-purple-700',
              },
              {
                label: 'OPD Patients Today',
                value: hosp.todays_visits ?? 0,
                pill: `${opdPct}% share`,
                icon: Users,
                bg: 'bg-gradient-to-br from-[#effcf9] to-[#dcf5ef] border-[#c3eadf]',
                iconCls: 'text-[#0d9488]',
                pillCls: 'text-teal-700',
              },
              {
                label: 'Inpatients',
                value: inp.current_admissions ?? 0,
                pill: `${inp.bed_occupancy_rate ?? 0}% occ.`,
                icon: Bed,
                bg: 'bg-gradient-to-br from-[#fff7ee] to-[#ffebd6] border-[#fed7aa]',
                iconCls: 'text-[#ea580c]',
                pillCls: 'text-orange-700',
              },
            ].map((card) => {
              const Icon = card.icon;
              return (
                <div
                  key={card.label}
                  className={`rounded-2xl border ${card.bg} px-4 py-3.5 shadow-2xs flex items-center gap-3 dark:from-navy-900 dark:to-navy-800 dark:border-navy-700`}
                >
                  <div className={`shrink-0 ${card.iconCls}`}>
                    <Icon className="w-8 h-8" strokeWidth={2} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-2xl font-black text-slate-900 dark:text-white leading-none">
                      {card.value}
                    </div>
                    <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 mt-1 truncate">
                      {card.label}
                    </div>
                  </div>
                  <div className={`text-[11px] font-bold shrink-0 self-end ${card.pillCls}`}>
                    {card.pill}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 3. Main 2-Column Executive Grid */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
            {/* Left (~8 cols): Hospital Performance */}
            <div className="xl:col-span-8 rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 shadow-2xs overflow-hidden">
              <div className="bg-[#0b47a1] px-5 py-3 flex items-center justify-between gap-2 text-white">
                <div className="flex items-center gap-2 font-bold text-sm">
                  <BarChart2 className="w-4 h-4" />
                  <span>Hospital Performance</span>
                </div>
                <select
                  value={daysRange}
                  onChange={(e) => setDaysRange(Number(e.target.value))}
                  aria-label="Date range"
                  className="bg-white/20 hover:bg-white/25 text-white text-xs font-semibold px-3 py-1 rounded-lg border border-white/25 outline-none cursor-pointer"
                >
                  <option value={7} className="text-slate-900">Last 7 Days</option>
                  <option value={14} className="text-slate-900">Last 14 Days</option>
                  <option value={30} className="text-slate-900">Last 30 Days</option>
                </select>
              </div>

              {/* Inner tabs */}
              <div className="px-5 pt-2 border-b border-slate-100 dark:border-navy-800 flex items-center gap-6 overflow-x-auto text-xs">
                {[
                  { id: 'patient_trend' as const, label: 'Patient Trend' },
                  { id: 'admissions' as const, label: 'Admissions' },
                  { id: 'appointments' as const, label: 'Appointments' },
                  { id: 'bed_occupancy' as const, label: 'Bed Occupancy' },
                ].map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setPerfTab(t.id)}
                    className={`py-2.5 border-b-2 -mb-px whitespace-nowrap transition cursor-pointer ${
                      perfTab === t.id
                        ? 'border-[#0b47a1] text-[#0b47a1] dark:text-blue-400 font-bold'
                        : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 font-semibold'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <div className="p-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
                {/* Left chart */}
                <div className="md:col-span-8">
                  {perfTab === 'patient_trend' && (
                    <>
                      <div className="flex items-center justify-center gap-5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-2">
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded-full bg-[#1d4ed8]" /> OPD
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <span className="w-2.5 h-2.5 rounded-full bg-[#10b981]" /> Inpatient
                        </span>
                      </div>
                      <div className="h-52 w-full">
                        {trendData.length === 0 ? (
                          <div className="h-full flex items-center justify-center text-xs text-muted-foreground">No visits recorded in this period.</div>
                        ) : (
                          <ResponsiveContainer width="100%" height="100%">
                            <LineChart data={trendData} margin={{ top: 8, right: 12, left: -20, bottom: 0 }}>
                              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                              <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                              <YAxis tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} allowDecimals={false} />
                              <Tooltip />
                              <Line type="monotone" dataKey="opd" stroke="#1d4ed8" strokeWidth={2.5} dot={{ r: 3.5, fill: '#1d4ed8' }} name="OPD Visits" />
                              <Line type="monotone" dataKey="inpatient" stroke="#10b981" strokeWidth={2.5} dot={{ r: 3.5, fill: '#10b981' }} name="Inpatient Admissions" />
                            </LineChart>
                          </ResponsiveContainer>
                        )}
                      </div>
                    </>
                  )}

                  {perfTab === 'admissions' && (
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={trendData} margin={{ top: 8, right: 12, left: -20, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                          <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} />
                          <YAxis tick={{ fontSize: 10, fill: '#64748b' }} allowDecimals={false} />
                          <Tooltip />
                          <Bar dataKey="inpatient" fill="#1d4ed8" radius={[4, 4, 0, 0]} name="Admissions" />
                          <Bar dataKey="discharges" fill="#10b981" radius={[4, 4, 0, 0]} name="Discharges" />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}

                  {perfTab === 'appointments' && (
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <LineChart data={trendData} margin={{ top: 8, right: 12, left: -20, bottom: 0 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                          <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} />
                          <YAxis tick={{ fontSize: 10, fill: '#64748b' }} allowDecimals={false} />
                          <Tooltip />
                          <Line type="monotone" dataKey="appointments" stroke="#7c3aed" strokeWidth={2.5} dot={{ r: 3.5 }} name="Appointments" />
                        </LineChart>
                      </ResponsiveContainer>
                    </div>
                  )}

                  {perfTab === 'bed_occupancy' && (
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={admStats?.wards || []} margin={{ top: 8, right: 12, left: -20, bottom: 10 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                          <XAxis dataKey="ward" tick={{ fontSize: 10, fill: '#64748b' }} />
                          <YAxis tick={{ fontSize: 10, fill: '#64748b' }} allowDecimals={false} />
                          <Tooltip />
                          <Bar dataKey="available_beds" fill="#10b981" radius={[4, 4, 0, 0]} name="Available" />
                          <Bar dataKey="occupied_beds" fill="#ea580c" radius={[4, 4, 0, 0]} name="Occupied" />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  )}
                </div>

                {/* Right Donut: Patient Distribution */}
                <div className="md:col-span-4 flex flex-col items-center">
                  <h3 className="text-xs font-bold text-slate-800 dark:text-slate-100 mb-1">
                    Patient Distribution
                  </h3>
                  <div className="relative h-40 w-40">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={distributionData}
                          dataKey="value"
                          innerRadius={48}
                          outerRadius={68}
                          paddingAngle={2}
                          startAngle={90}
                          endAngle={-270}
                        >
                          {distributionData.map((entry) => (
                            <Cell key={entry.name} fill={entry.color} stroke="none" />
                          ))}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                      <span className="text-xl font-black text-slate-900 dark:text-white leading-none">
                        {distBase > 0 ? `${opdPct}%` : '0%'}
                      </span>
                      <span className="text-[10px] font-bold text-slate-500 mt-0.5">OPD</span>
                    </div>
                  </div>
                  <div className="w-full max-w-[160px] space-y-1.5 mt-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#1d4ed8]" /> OPD
                      </span>
                      <span className="font-bold text-slate-800 dark:text-white">{opdPct}%</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                        <span className="w-2.5 h-2.5 rounded-full bg-[#10b981]" /> Inpatient
                      </span>
                      <span className="font-bold text-slate-800 dark:text-white">{inpPct}%</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Right (~4 cols): Pending Approvals + Quick Actions */}
            <div className="xl:col-span-4 space-y-4">
              {/* Pending Approvals & Board Governance */}
              <div className="rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 shadow-2xs overflow-hidden">
                <div className="bg-[#0b47a1] px-4 py-3 flex items-center justify-between text-white">
                  <div className="flex items-center gap-2 font-bold text-xs sm:text-sm truncate">
                    <Bell className="w-4 h-4 shrink-0" />
                    <span className="truncate">Pending Approvals &amp; Board Governance</span>
                  </div>
                  <Link to="/board/meetings" className="text-[11px] font-semibold text-blue-100 hover:text-white whitespace-nowrap shrink-0">
                    View All →
                  </Link>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-navy-800">
                  {approvalItems.map((item) => {
                    const Icon = item.icon;
                    return (
                      <Link
                        key={item.title}
                        to={item.to}
                        className="px-4 py-3 flex items-center gap-3 hover:bg-slate-50 dark:hover:bg-navy-800/50 transition"
                      >
                        <div className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${item.iconCls}`}>
                          <Icon className="w-4 h-4" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-bold text-slate-900 dark:text-white truncate">{item.title}</div>
                          <div className="text-[11px] text-slate-500 truncate">{item.subtitle}</div>
                        </div>
                        <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold shrink-0 ${item.badgeCls}`}>
                          {item.badge}
                        </span>
                        <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                      </Link>
                    );
                  })}
                </div>
              </div>

              {/* Quick Actions */}
              <div className="rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 shadow-2xs overflow-hidden">
                <div className="bg-[#0b47a1] px-4 py-2.5 flex items-center gap-2 text-white font-bold text-xs sm:text-sm">
                  <Zap className="w-4 h-4" />
                  <span>Quick Actions</span>
                </div>
                <div className="p-3 grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { label: 'View Reports', icon: BarChart2, to: '/reports' },
                    { label: 'Manage Departments', icon: Building2, to: '/departments-admin' },
                    { label: 'Manage Doctors', icon: Stethoscope, to: '/doctors' },
                    { label: 'Admissions', icon: Calendar, to: '/admissions' },
                  ].map((qa) => {
                    const Icon = qa.icon;
                    return (
                      <Link
                        key={qa.label}
                        to={qa.to}
                        className="flex flex-col items-center justify-center gap-1.5 rounded-xl border border-slate-200/80 dark:border-navy-700 bg-[#f6f9ff] dark:bg-navy-800 hover:bg-blue-50 hover:border-blue-300 px-2 py-3 text-center transition"
                      >
                        <Icon className="w-5 h-5 text-[#1971c2]" />
                        <span className="text-[10px] font-bold text-slate-700 dark:text-slate-200 leading-tight">{qa.label}</span>
                      </Link>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* 4. Bottom Row: Recent Activities + System Status */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Recent Activities */}
            <div className="xl:col-span-7 rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 shadow-2xs overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-100 dark:border-navy-800 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                  <Clock className="w-4 h-4 text-slate-600" />
                  <span>Recent Activities</span>
                </div>
                <Link to="/reports" className="text-xs font-bold text-[#1971c2] hover:underline">
                  View All →
                </Link>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-navy-800">
                {recentActivities.length === 0 ? (
                  <div className="px-5 py-6 text-xs text-muted-foreground text-center">No recent operational events recorded.</div>
                ) : (
                  recentActivities.slice(0, 4).map((act, idx) => {
                    const dotColor =
                      act.kind === 'admission'
                        ? 'bg-emerald-500'
                        : act.kind === 'patient'
                        ? 'bg-orange-500'
                        : 'bg-blue-600';
                    return (
                      <div key={`${act.kind}-${idx}`} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-3 min-w-0">
                          <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${dotColor}`} />
                          <span className="font-medium text-slate-800 dark:text-slate-200 truncate">{act.title}</span>
                        </div>
                        <span className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                          {formatRelativeTime(act.ts)}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* System Status */}
            <div className="xl:col-span-5 rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 shadow-2xs overflow-hidden">
              <div className="px-5 py-3 border-b border-slate-100 dark:border-navy-800 flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>System Status</span>
                </div>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" /> All Systems Normal
                </span>
              </div>
              <div className="p-4 grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
                {[
                  { label: 'Database', value: sys.database || 'Online', icon: Database, bg: 'bg-[#eef5ff] border-[#d3e4ff]', iconCls: 'text-[#1d63dc]', valCls: 'text-slate-700' },
                  { label: 'Server', value: sys.server || 'Online', icon: Server, bg: 'bg-[#eefcf4] border-[#c8eed8]', iconCls: 'text-[#16a34a]', valCls: 'text-slate-700' },
                  { label: 'Security', value: sys.security || 'Active', icon: ShieldCheck, bg: 'bg-[#f5f0ff] border-[#e0cdfd]', iconCls: 'text-[#7c3aed]', valCls: 'text-slate-700' },
                  { label: 'Uptime', value: formatUptime(sys.uptimeSeconds), icon: Clock, bg: 'bg-[#eefcf9] border-[#c3eadf]', iconCls: 'text-[#0d9488]', valCls: 'text-slate-700' },
                ].map((s) => {
                  const Icon = s.icon;
                  return (
                    <div key={s.label} className={`rounded-xl border ${s.bg} dark:bg-navy-800 dark:border-navy-700 px-2 py-3 flex flex-col items-center justify-center`}>
                      <Icon className={`w-6 h-6 mb-1.5 ${s.iconCls}`} />
                      <div className="text-[11px] font-bold text-slate-900 dark:text-white">{s.label}</div>
                      <div className={`text-[10px] font-semibold capitalize mt-0.5 ${s.valCls} dark:text-slate-300`}>{s.value}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── HOSPITAL OVERVIEW ──────────────────────────────────── */}
      {activeTab === 'hospital' && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-gradient-to-r from-[#0b47a1] via-[#1971c2] to-[#3b82f6] text-white px-6 py-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
            <div className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center"><Globe className="w-5 h-5" /></div>
              <div>
                <h1 className="text-lg sm:text-xl font-extrabold">Hospital Overview &amp; Financials</h1>
                <p className="text-xs text-blue-100">Revenue, department utilization &amp; inpatient bed capacity (ETB)</p>
              </div>
            </div>
            <Link to="/finance-reports" className="px-3.5 py-2 rounded-xl bg-white/20 hover:bg-white/30 text-xs font-bold border border-white/25 transition">
              Full Financial Reports →
            </Link>
          </div>

          <div className="grid grid-cols-1 min-[480px]:grid-cols-2 lg:grid-cols-5 gap-3.5">
            {[
              { label: "Today's Revenue", val: formatEtb(fin.todays_revenue), icon: DollarSign, bg: 'from-[#f0fdf6] to-[#ddf8ea] border-[#c8eed8]', ic: 'text-[#16a34a]' },
              { label: 'Monthly Revenue', val: formatEtb(fin.monthly_revenue), icon: BarChart2, bg: 'from-[#f2f7ff] to-[#e4efff] border-[#d3e4ff]', ic: 'text-[#1d63dc]' },
              { label: 'Outstanding Invoices', val: `${fin.outstanding_invoices_count ?? 0}`, sub: formatEtb(fin.outstanding_invoices_amount), icon: AlertTriangle, bg: 'from-[#fff7ee] to-[#ffebd6] border-[#fed7aa]', ic: 'text-[#ea580c]' },
              { label: 'Insurance Revenue', val: formatEtb(fin.insurance_revenue), icon: FileText, bg: 'from-[#f8f3ff] to-[#efe4ff] border-[#e0cdfd]', ic: 'text-[#7c3aed]' },
              { label: 'Waived Payments', val: formatEtb(fin.waived_payments), icon: DollarSign, bg: 'from-[#f1f5f9] to-[#e2e8f0] border-[#cbd5e1]', ic: 'text-[#475569]' },
            ].map((k) => {
              const Icon = k.icon;
              return (
                <div key={k.label} className={`rounded-2xl border bg-gradient-to-br ${k.bg} dark:from-navy-900 dark:to-navy-800 dark:border-navy-700 p-4 flex items-center gap-3`}>
                  <Icon className={`w-7 h-7 shrink-0 ${k.ic}`} />
                  <div className="min-w-0">
                    <div className="text-lg font-black text-slate-900 dark:text-white truncate">{k.val}</div>
                    <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300 truncate">{k.label}</div>
                    {k.sub && <div className="text-[10px] font-bold text-orange-700 truncate">{k.sub}</div>}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            <div className="xl:col-span-7 rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 overflow-hidden shadow-2xs">
              <div className="bg-[#0b47a1] px-5 py-3 text-white font-bold text-sm flex items-center gap-2">
                <BarChart2 className="w-4 h-4" /> Monthly Revenue Trend (ETB)
              </div>
              <div className="p-5 h-64">
                {(finStats?.monthlyRevenueTrend || []).length === 0 ? (
                  <div className="h-full flex items-center justify-center text-xs text-muted-foreground">No monthly revenue data yet.</div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={finStats.monthlyRevenueTrend} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="month" tick={{ fontSize: 10, fill: '#64748b' }} />
                      <YAxis tick={{ fontSize: 10, fill: '#64748b' }} />
                      <Tooltip />
                      <Bar dataKey="revenue" fill="#1d4ed8" radius={[6, 6, 0, 0]} name="Revenue (ETB)" />
                    </BarChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>

            <div className="xl:col-span-5 rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 overflow-hidden shadow-2xs">
              <div className="bg-[#0b47a1] px-5 py-3 text-white font-bold text-sm flex items-center gap-2">
                <DollarSign className="w-4 h-4" /> Revenue by Payment Method
              </div>
              <div className="p-5 space-y-3">
                {(finStats?.byPaymentMethod || []).length === 0 ? (
                  <div className="py-10 text-center text-xs text-muted-foreground">No payments recorded yet.</div>
                ) : (
                  (() => {
                    const max = Math.max(...finStats.byPaymentMethod.map((m: any) => Number(m.total || 0)), 1);
                    const palette = ['bg-[#1d4ed8]', 'bg-[#10b981]', 'bg-[#7c3aed]', 'bg-[#ea580c]'];
                    return finStats.byPaymentMethod.map((m: any, i: number) => {
                      const pct = Math.round((Number(m.total || 0) / max) * 100);
                      return (
                        <div key={m.method} className="space-y-1 text-xs">
                          <div className="flex items-center justify-between">
                            <span className="font-bold capitalize text-slate-800 dark:text-slate-100">
                              {String(m.method).replace(/_/g, ' ')} <span className="text-muted-foreground font-normal">({m.count} txns)</span>
                            </span>
                            <span className="font-black text-[#0b47a1] dark:text-blue-400">{formatEtb(m.total)}</span>
                          </div>
                          <div className="h-2.5 rounded-full bg-slate-100 dark:bg-navy-800 overflow-hidden">
                            <div className={`h-full rounded-full ${palette[i % palette.length]}`} style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      );
                    });
                  })()
                )}
              </div>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 overflow-hidden shadow-2xs">
            <div className="bg-[#0b47a1] px-5 py-3 text-white flex items-center justify-between">
              <span className="font-bold text-sm flex items-center gap-2"><Building2 className="w-4 h-4" /> Department Performance</span>
              <Link to="/departments-admin" className="text-xs font-semibold text-blue-100 hover:text-white">Manage Departments →</Link>
            </div>
            <div className="overflow-x-auto p-4">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-navy-700 text-[11px] uppercase text-slate-500">
                    <th className="py-2 pr-3">Department</th>
                    <th className="py-2 pr-3 text-right">Doctors</th>
                    <th className="py-2 pr-3 text-right">Available</th>
                    <th className="py-2 pr-3 text-right">Active Queue</th>
                    <th className="py-2 pr-3 text-right">Completed</th>
                    <th className="py-2 pr-3 text-right">Total</th>
                    <th className="py-2 w-36">Availability</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                  {deptPerf.map((d) => {
                    const availPct = d.doctor_count > 0 ? Math.round((d.available_doctors / d.doctor_count) * 100) : 0;
                    return (
                      <tr key={d.id} className="hover:bg-blue-50/40 dark:hover:bg-navy-800/40">
                        <td className="py-2.5 pr-3 font-bold text-slate-800 dark:text-slate-100">{d.name}</td>
                        <td className="py-2.5 pr-3 text-right">{d.doctor_count}</td>
                        <td className="py-2.5 pr-3 text-right text-emerald-600 font-bold">{d.available_doctors}</td>
                        <td className="py-2.5 pr-3 text-right"><span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 font-bold">{d.active_queue}</span></td>
                        <td className="py-2.5 pr-3 text-right">{d.completed_encounters}</td>
                        <td className="py-2.5 pr-3 text-right font-black">{d.total_encounters}</td>
                        <td className="py-2.5">
                          <div className="flex items-center gap-2">
                            <div className="flex-1 h-2 rounded-full bg-slate-100 dark:bg-navy-800 overflow-hidden">
                              <div className="h-full rounded-full bg-emerald-500" style={{ width: `${availPct}%` }} />
                            </div>
                            <span className="text-[10px] font-bold text-slate-500 w-8 text-right">{availPct}%</span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 overflow-hidden shadow-2xs">
            <div className="bg-[#0b47a1] px-5 py-3 text-white flex items-center justify-between">
              <span className="font-bold text-sm flex items-center gap-2"><Bed className="w-4 h-4" /> Ward-Wise Bed Occupancy</span>
              <Link to="/beds" className="text-xs font-semibold text-blue-100 hover:text-white">Open Bed Board →</Link>
            </div>
            <div className="overflow-x-auto p-4">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-navy-700 text-[11px] uppercase text-slate-500">
                    <th className="py-2 pr-3">Ward</th>
                    <th className="py-2 pr-3 text-right">Total</th>
                    <th className="py-2 pr-3 text-right">Available</th>
                    <th className="py-2 pr-3 text-right">Occupied</th>
                    <th className="py-2 pr-3 text-right">Reserved</th>
                    <th className="py-2 pr-3 text-right">Maintenance</th>
                    <th className="py-2 w-40">Occupancy Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-navy-800">
                  {(admStats?.wards || []).map((w: any) => (
                    <tr key={w.ward} className="hover:bg-blue-50/40 dark:hover:bg-navy-800/40">
                      <td className="py-2.5 pr-3 font-bold text-slate-800 dark:text-slate-100">{w.ward}</td>
                      <td className="py-2.5 pr-3 text-right font-semibold">{w.total_beds}</td>
                      <td className="py-2.5 pr-3 text-right text-emerald-600 font-bold">{w.available_beds}</td>
                      <td className="py-2.5 pr-3 text-right text-rose-600 font-bold">{w.occupied_beds}</td>
                      <td className="py-2.5 pr-3 text-right">{w.reserved_beds}</td>
                      <td className="py-2.5 pr-3 text-right">{w.maintenance_beds}</td>
                      <td className="py-2.5">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-2 rounded-full bg-slate-100 dark:bg-navy-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${w.occupancy_rate >= 85 ? 'bg-rose-500' : w.occupancy_rate >= 50 ? 'bg-amber-500' : 'bg-[#1d63dc]'}`}
                              style={{ width: `${Math.min(100, w.occupancy_rate || 0)}%` }}
                            />
                          </div>
                          <span className="text-[11px] font-bold w-10 text-right">{w.occupancy_rate}%</span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ── OPD OVERSIGHT (READ-ONLY) ──────────────────────────── */}
      {activeTab === 'opd' && (() => {
        const p = opdStats?.pipeline || {};
        const opdStages = [
          { key: 'registered', label: 'Registered', count: p.registered ?? 0, bg: 'from-[#f2f7ff] to-[#e4efff] border-[#d3e4ff]', text: 'text-[#1d63dc]' },
          { key: 'waiting_for_triage', label: 'Waiting Triage', count: p.waiting_for_triage ?? 0, bg: 'from-[#fff7ee] to-[#ffebd6] border-[#fed7aa]', text: 'text-[#ea580c]' },
          { key: 'in_triage', label: 'In Triage', count: p.in_triage ?? 0, bg: 'from-[#f8f3ff] to-[#efe4ff] border-[#e0cdfd]', text: 'text-[#7c3aed]' },
          { key: 'vitals_stage', label: 'Vitals Queue', count: p.vitals_stage ?? 0, bg: 'from-[#effcf9] to-[#dcf5ef] border-[#c3eadf]', text: 'text-[#0d9488]' },
          { key: 'waiting_for_opd', label: 'Waiting OPD', count: p.waiting_for_opd ?? 0, bg: 'from-[#f2f7ff] to-[#e4efff] border-[#d3e4ff]', text: 'text-[#0b47a1]' },
          { key: 'waiting_for_consultation', label: 'Waiting Doctor', count: p.waiting_for_consultation ?? 0, bg: 'from-[#fff7ee] to-[#ffebd6] border-[#fed7aa]', text: 'text-[#c2410c]' },
          { key: 'in_consultation', label: 'In Consultation', count: p.in_consultation ?? 0, bg: 'from-[#effcf9] to-[#dcf5ef] border-[#c3eadf]', text: 'text-[#0f766e]' },
          { key: 'completed', label: 'Completed', count: p.completed ?? 0, bg: 'from-[#f0fdf6] to-[#ddf8ea] border-[#c8eed8]', text: 'text-[#16a34a]' },
        ];
        return (
          <div className="space-y-4">
            <div className="rounded-2xl bg-gradient-to-r from-[#0b47a1] via-[#1971c2] to-[#3b82f6] text-white px-6 py-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
              <div className="flex items-center gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center"><Activity className="w-5 h-5" /></div>
                <div>
                  <h1 className="text-lg sm:text-xl font-extrabold">OPD Workflow Oversight (Read-Only)</h1>
                  <p className="text-xs text-blue-100">Reception → Triage → Vitals → OPD Coordinator → Doctor Consultation</p>
                </div>
              </div>
              <Link to="/opd-dashboard" className="px-3.5 py-2 rounded-xl bg-white/20 hover:bg-white/30 text-xs font-bold border border-white/25 transition">
                Open OPD Coordinator View →
              </Link>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
              {opdStages.map((s) => (
                <div key={s.key} className={`rounded-2xl border bg-gradient-to-br ${s.bg} dark:from-navy-900 dark:to-navy-800 dark:border-navy-700 p-4`}>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">{s.label}</div>
                  <div className={`text-3xl font-black mt-1 ${s.text}`}>{s.count}</div>
                </div>
              ))}
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 overflow-hidden shadow-2xs">
              <div className="bg-[#0b47a1] px-5 py-3 text-white font-bold text-sm flex items-center gap-2">
                <BarChart2 className="w-4 h-4" /> Encounters by Pipeline Stage
              </div>
              <div className="p-5 h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={opdStages} margin={{ top: 8, right: 12, left: -16, bottom: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} angle={-15} textAnchor="end" interval={0} />
                    <YAxis tick={{ fontSize: 10, fill: '#64748b' }} allowDecimals={false} />
                    <Tooltip />
                    <Bar dataKey="count" fill="#1971c2" radius={[6, 6, 0, 0]} name="Patients" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="px-5 py-3 bg-blue-50/60 dark:bg-navy-800/50 border-t border-slate-100 dark:border-navy-800 text-xs text-slate-600 dark:text-slate-300">
                Daily queue assignments remain managed exclusively by the <strong className="text-slate-900 dark:text-white">OPD Coordinator</strong> to preserve triage &amp; vitals workflow integrity.
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── APPOINTMENTS OVERSIGHT ─────────────────────────────── */}
      {activeTab === 'appointments' && (() => {
        const a = oversight?.appointments || {};
        const pieData = [
          { name: 'Completed', value: a.completed_appointments || 0, color: '#10b981' },
          { name: 'Upcoming', value: a.upcoming_appointments || 0, color: '#1d4ed8' },
          { name: 'Cancelled', value: a.cancelled_appointments || 0, color: '#f59e0b' },
          { name: 'Missed', value: a.missed_appointments || 0, color: '#ef4444' },
        ].filter((x) => x.value > 0);
        return (
          <div className="space-y-4">
            <div className="rounded-2xl bg-gradient-to-r from-[#0b47a1] via-[#1971c2] to-[#3b82f6] text-white px-6 py-4 flex items-center gap-3.5 shadow-sm">
              <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center"><Calendar className="w-5 h-5" /></div>
              <div>
                <h1 className="text-lg sm:text-xl font-extrabold">Appointment Oversight</h1>
                <p className="text-xs text-blue-100">Monitor scheduling volume, completion rate, cancellations &amp; missed visits</p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
              <GovKpiCard label="Total" value={a.total_appointments ?? 0} icon={Calendar} tone="slate" />
              <GovKpiCard label="Today" value={a.todays_appointments ?? 0} icon={Calendar} tone="blue" />
              <GovKpiCard label="Upcoming" value={a.upcoming_appointments ?? 0} icon={Clock} tone="cyan" />
              <GovKpiCard label="Completed" value={a.completed_appointments ?? 0} icon={CheckCircle2} tone="emerald" />
              <GovKpiCard label="Cancelled" value={a.cancelled_appointments ?? 0} icon={AlertTriangle} tone="amber" />
              <GovKpiCard label="Missed / No-Show" value={a.missed_appointments ?? 0} icon={AlertTriangle} tone="rose" />
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
              <div className="xl:col-span-7 rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 overflow-hidden shadow-2xs">
                <div className="bg-[#0b47a1] px-5 py-3 text-white font-bold text-sm">Appointment Volume Trend ({daysRange} Days)</div>
                <div className="p-5 h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={trendData} margin={{ top: 8, right: 12, left: -20, bottom: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                      <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} />
                      <YAxis tick={{ fontSize: 10, fill: '#64748b' }} allowDecimals={false} />
                      <Tooltip />
                      <Line type="monotone" dataKey="appointments" stroke="#7c3aed" strokeWidth={2.5} dot={{ r: 3.5 }} name="Appointments" />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>
              <div className="xl:col-span-5 rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 overflow-hidden shadow-2xs">
                <div className="bg-[#0b47a1] px-5 py-3 text-white font-bold text-sm">Status Distribution</div>
                <div className="p-5 h-60 flex items-center justify-center">
                  {pieData.length === 0 ? (
                    <span className="text-xs text-muted-foreground">No appointment records yet.</span>
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={pieData} dataKey="value" nameKey="name" innerRadius={48} outerRadius={75} paddingAngle={3}>
                          {pieData.map((entry) => <Cell key={entry.name} fill={entry.color} />)}
                        </Pie>
                        <Tooltip />
                      </PieChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── PATIENT OVERVIEW ───────────────────────────────────── */}
      {activeTab === 'patients' && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-gradient-to-r from-[#0b47a1] via-[#1971c2] to-[#3b82f6] text-white px-6 py-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
            <div className="flex items-center gap-3.5">
              <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center"><Users className="w-5 h-5" /></div>
              <div>
                <h1 className="text-lg sm:text-xl font-extrabold">Patient Governance Overview</h1>
                <p className="text-xs text-blue-100">Read-only aggregated statistics preserving patient confidentiality</p>
              </div>
            </div>
            <Link to="/visit-history" className="px-3.5 py-2 rounded-xl bg-white/20 hover:bg-white/30 text-xs font-bold border border-white/25 transition">
              Open Visit History →
            </Link>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <GovKpiCard label="Total Registered Patients" value={hosp.total_patients ?? 0} icon={Users} tone="blue" />
            <GovKpiCard label="Today's Visits" value={hosp.todays_visits ?? 0} icon={HeartPulse} tone="emerald" />
            <GovKpiCard label="Current Inpatients" value={inp.current_admissions ?? 0} icon={Bed} tone="indigo" />
          </div>

          <div className="rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 overflow-hidden shadow-2xs">
            <div className="bg-[#0b47a1] px-5 py-3 text-white font-bold text-sm">Patient Registrations &amp; Visits ({daysRange} Days)</div>
            <div className="p-5 h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={trendData} margin={{ top: 8, right: 12, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: '#64748b' }} />
                  <YAxis tick={{ fontSize: 10, fill: '#64748b' }} allowDecimals={false} />
                  <Tooltip />
                  <Line type="monotone" dataKey="registrations" stroke="#1d4ed8" strokeWidth={2.5} dot={{ r: 3.5 }} name="New Registrations" />
                  <Line type="monotone" dataKey="opd" stroke="#10b981" strokeWidth={2.5} dot={{ r: 3.5 }} name="Visits" />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* ── SUBSYSTEM READ-ONLY OVERSIGHT PANELS ───────────────── */}
      {(['nursing', 'laboratory', 'pharmacy', 'radiology'] as const).includes(activeTab as any) && (() => {
        const configs: Record<string, {
          title: string; subtitle: string; icon: React.ElementType; note: string;
          cards: { label: string; value: number; icon: React.ElementType; tone: 'blue' | 'emerald' | 'amber' | 'rose' | 'indigo' | 'cyan' | 'slate'; color: string }[];
        }> = {
          nursing: {
            title: 'Nursing Oversight (Read-Only)',
            subtitle: 'Unified triage, vital signs & inpatient admission staffing and activity',
            icon: HeartPulse,
            note: 'Nurses handle triage, vital signs, and inpatient admission processing. Bed/ward administration stays with Medical Director and Super Admin.',
            cards: [
              { label: 'Total Nurses', value: oversight?.nursing?.total_nurses ?? 0, icon: HeartPulse, tone: 'blue', color: '#1d4ed8' },
              { label: 'Active Nurses', value: oversight?.nursing?.active_nurses ?? 0, icon: Users, tone: 'indigo', color: '#6366f1' },
              { label: 'Vitals Recorded Today', value: oversight?.nursing?.vitals_recorded_today ?? 0, icon: CheckCircle2, tone: 'emerald', color: '#10b981' },
              { label: 'Triage Today', value: oversight?.nursing?.triage_today ?? 0, icon: Clock, tone: 'cyan', color: '#0d9488' },
            ],
          },
          laboratory: {
            title: 'Laboratory Oversight (Read-Only)',
            subtitle: 'Diagnostic turnaround & queue workload monitoring',
            icon: FlaskConical,
            note: 'Laboratory Technicians execute all sample processing and results entry. This dashboard provides read-only governance visibility.',
            cards: [
              { label: 'Total Requests', value: oversight?.laboratory?.total_requests ?? 0, icon: FlaskConical, tone: 'slate', color: '#475569' },
              { label: 'Pending', value: oversight?.laboratory?.pending_tests ?? 0, icon: Clock, tone: 'amber', color: '#f59e0b' },
              { label: 'In Progress', value: oversight?.laboratory?.in_progress_tests ?? 0, icon: FlaskConical, tone: 'blue', color: '#1d4ed8' },
              { label: 'Completed', value: oversight?.laboratory?.completed_tests ?? 0, icon: CheckCircle2, tone: 'emerald', color: '#10b981' },
              { label: 'Delayed (>24h)', value: oversight?.laboratory?.delayed_tests ?? 0, icon: AlertTriangle, tone: 'rose', color: '#ef4444' },
            ],
          },
          pharmacy: {
            title: 'Pharmacy Oversight (Read-Only)',
            subtitle: 'Inventory health, expiry alerts & dispensing volume',
            icon: Pill,
            note: 'Medical Director has oversight visibility only and cannot dispense medications or process pharmacy sales.',
            cards: [
              { label: 'Medicines Catalog', value: oversight?.pharmacy?.total_medicines ?? 0, icon: Pill, tone: 'blue', color: '#1d4ed8' },
              { label: 'Low-Stock Items', value: oversight?.pharmacy?.low_stock_items ?? 0, icon: AlertTriangle, tone: 'amber', color: '#f59e0b' },
              { label: 'Expired Batches', value: oversight?.pharmacy?.expired_batches ?? 0, icon: AlertTriangle, tone: 'rose', color: '#ef4444' },
              { label: 'Pending Rx', value: oversight?.pharmacy?.pending_prescriptions ?? 0, icon: Clock, tone: 'indigo', color: '#6366f1' },
              { label: 'Dispensed Today', value: oversight?.pharmacy?.dispensed_today ?? 0, icon: CheckCircle2, tone: 'emerald', color: '#10b981' },
            ],
          },
          radiology: {
            title: 'Radiology Oversight (Read-Only)',
            subtitle: 'Imaging examination queue & reporting turnaround',
            icon: Scan,
            note: 'Radiology Technicians manage scheduling, imaging acquisition, and uploads. This panel is read-only oversight.',
            cards: [
              { label: 'Total Requests', value: oversight?.radiology?.total_requests ?? 0, icon: Scan, tone: 'slate', color: '#475569' },
              { label: 'Pending Exams', value: oversight?.radiology?.pending_exams ?? 0, icon: Clock, tone: 'amber', color: '#f59e0b' },
              { label: 'In Progress', value: oversight?.radiology?.in_progress_exams ?? 0, icon: Scan, tone: 'blue', color: '#1d4ed8' },
              { label: 'Completed', value: oversight?.radiology?.completed_exams ?? 0, icon: CheckCircle2, tone: 'emerald', color: '#10b981' },
              { label: 'Critical Findings', value: oversight?.radiology?.critical_findings ?? 0, icon: AlertTriangle, tone: 'rose', color: '#ef4444' },
            ],
          },
        };
        const cfg = configs[activeTab];
        const BannerIcon = cfg.icon;
        const chartData = cfg.cards.map((c) => ({ name: c.label, value: c.value, fill: c.color }));
        return (
          <div className="space-y-4">
            <div className="rounded-2xl bg-gradient-to-r from-[#0b47a1] via-[#1971c2] to-[#3b82f6] text-white px-6 py-4 flex items-center gap-3.5 shadow-sm">
              <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center"><BannerIcon className="w-5 h-5" /></div>
              <div>
                <h1 className="text-lg sm:text-xl font-extrabold">{cfg.title}</h1>
                <p className="text-xs text-blue-100">{cfg.subtitle}</p>
              </div>
            </div>

            <div className={`grid grid-cols-1 min-[480px]:grid-cols-2 ${cfg.cards.length === 4 ? 'lg:grid-cols-4' : 'lg:grid-cols-5'} gap-3.5`}>
              {cfg.cards.map((c) => (
                <GovKpiCard key={c.label} label={c.label} value={c.value} icon={c.icon} tone={c.tone} />
              ))}
            </div>

            <div className="rounded-2xl border border-slate-200 dark:border-navy-700 bg-white dark:bg-navy-900 overflow-hidden shadow-2xs">
              <div className="bg-[#0b47a1] px-5 py-3 text-white font-bold text-sm flex items-center gap-2">
                <BarChart2 className="w-4 h-4" /> Operational Snapshot
              </div>
              <div className="p-5 h-60">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartData} margin={{ top: 8, right: 12, left: -16, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#64748b' }} />
                    <YAxis tick={{ fontSize: 10, fill: '#64748b' }} allowDecimals={false} />
                    <Tooltip />
                    <Bar dataKey="value" radius={[6, 6, 0, 0]} name="Count">
                      {chartData.map((d) => <Cell key={d.name} fill={d.fill} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="px-5 py-3 bg-blue-50/60 dark:bg-navy-800/50 border-t border-slate-100 dark:border-navy-800 text-xs text-slate-600 dark:text-slate-300">
                {cfg.note}
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── HELP & SUPPORT ─────────────────────────────────────── */}
      {activeTab === 'help' && (
        <div className="space-y-4">
          <div className="rounded-2xl bg-gradient-to-r from-[#0b47a1] via-[#1971c2] to-[#3b82f6] text-white px-6 py-4 flex items-center gap-3.5 shadow-sm">
            <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center"><ShieldCheck className="w-5 h-5" /></div>
            <div>
              <h1 className="text-lg sm:text-xl font-extrabold">Medical Director Governance Guide</h1>
              <p className="text-xs text-blue-100">Role responsibilities, boundaries &amp; quick governance links</p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <div className="rounded-2xl border border-[#d3e4ff] bg-gradient-to-br from-[#f2f7ff] to-[#e4efff] dark:from-navy-900 dark:to-navy-800 dark:border-navy-700 p-5 space-y-2">
              <div className="font-extrabold text-sm text-[#0b47a1] dark:text-blue-400">Official Role Key</div>
              <p className="text-slate-700 dark:text-slate-300">Medical Director operates strictly under the <code className="font-mono font-bold">hospital_manager</code> role key across APIs, database, and UI.</p>
            </div>
            <div className="rounded-2xl border border-[#c8eed8] bg-gradient-to-br from-[#f0fdf6] to-[#ddf8ea] dark:from-navy-900 dark:to-navy-800 dark:border-navy-700 p-5 space-y-2">
              <div className="font-extrabold text-sm text-[#16a34a] dark:text-emerald-400">Clinical Governance Scope</div>
              <p className="text-slate-700 dark:text-slate-300">Departments, doctor profiles, bed &amp; ward administration, admissions oversight, hospital analytics, financial reports, birth/death certificates, board meetings, scholarships, specializations, and staff training.</p>
            </div>
            <div className="rounded-2xl border border-[#e0cdfd] bg-gradient-to-br from-[#f8f3ff] to-[#efe4ff] dark:from-navy-900 dark:to-navy-800 dark:border-navy-700 p-5 space-y-2">
              <div className="font-extrabold text-sm text-[#7c3aed] dark:text-purple-400">Strict Role Separation</div>
              <p className="text-slate-700 dark:text-slate-300">User accounts, role/permission editing, security audit logs, and system settings remain exclusively under <strong>Super Admin</strong>.</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link to="/board/reports" className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0b47a1] text-white text-xs font-bold hover:bg-[#093c8a]">
              <Globe className="w-3.5 h-3.5" /> Executive Board Reports
            </Link>
            <Link to="/finance-reports" className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-slate-200 bg-white dark:bg-navy-900 text-xs font-bold hover:bg-slate-50">
              <DollarSign className="w-3.5 h-3.5" /> Financial Reports
            </Link>
          </div>
        </div>
      )}
    </div>
  );
};

export default MedicalDirectorDashboardPage;
