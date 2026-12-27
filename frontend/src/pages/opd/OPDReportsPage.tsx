import React, { useEffect, useMemo, useState } from 'react';
import {
  FileText,
  Download,
  Printer,
  RefreshCw,
  Users,
  CheckCircle2,
  Clock,
  Bed,
  BarChart2,
  PieChart as PieChartIcon,
  Info,
  ArrowRight,
  Calendar,
  TrendingUp,
  Stethoscope,
  Building2,
  ClipboardList,
} from 'lucide-react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  PieChart,
  Pie,
  Cell,
} from 'recharts';
import { opdApi, downloadAuthorizedExport } from './opdApi';
import { useToast } from '../../contexts/ToastContext';
import { TablePagination, useClientPagination } from '../../components/common/TablePagination';

type ReportTab = 'overview' | 'patient_stats' | 'department' | 'doctor' | 'trends';

const DEPT_COLORS = ['#2563eb', '#10b981', '#f59e0b', '#8b5cf6', '#06b6d4', '#ec4899'];

const OPDReportsPage: React.FC = () => {
  const { showToast } = useToast();
  const today = new Date().toISOString().slice(0, 10);

  const [activeTab, setActiveTab] = useState<ReportTab>('overview');
  const [trendRange, setTrendRange] = useState<'today' | 'week' | 'month'>('today');

  // Overview analytics & dashboard metrics
  const [dashboardData, setDashboardData] = useState<any>(null);
  const [analyticsData, setAnalyticsData] = useState<any>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);

  // Detailed report table state (used on Patient Statistics / Department Report / Doctor Report / Visit Trends)
  const [reportType, setReportType] = useState('daily');
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [departmentId, setDepartmentId] = useState('');
  const [doctorId, setDoctorId] = useState('');
  const [status, setStatus] = useState('');
  const [departments, setDepartments] = useState<any[]>([]);
  const [doctors, setDoctors] = useState<any[]>([]);
  const [report, setReport] = useState<{ title: string; columns: any[]; rows: any[] }>({
    title: 'Daily OPD Activity Report',
    columns: [],
    rows: [],
  });
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);

  const loadOverview = async () => {
    try {
      setOverviewLoading(true);
      const weekAgo = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
      const [dashRes, analyticsRes, optsRes] = await Promise.allSettled([
        opdApi.getDashboard(),
        opdApi.getAnalytics({ startDate: weekAgo, endDate: today }),
        opdApi.getAssignmentOptions(),
      ]);

      let anyOk = false;
      if (dashRes.status === 'fulfilled' && dashRes.value.data?.success) {
        setDashboardData(dashRes.value.data.data);
        anyOk = true;
      }
      if (analyticsRes.status === 'fulfilled' && analyticsRes.value.data?.success) {
        setAnalyticsData(analyticsRes.value.data.data);
        anyOk = true;
      }
      if (optsRes.status === 'fulfilled' && optsRes.value.data?.success) {
        setDepartments(optsRes.value.data.data.departments || []);
        setDoctors(optsRes.value.data.data.allDoctors || []);
        anyOk = true;
      }

      if (!anyOk) {
        const firstErr: any =
          dashRes.status === 'rejected'
            ? dashRes.reason
            : analyticsRes.status === 'rejected'
            ? analyticsRes.reason
            : optsRes.status === 'rejected'
            ? optsRes.reason
            : null;
        showToast('error', firstErr?.response?.data?.message || 'Failed to load OPD report overview');
      }
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to load OPD report overview');
    } finally {
      setOverviewLoading(false);
    }
  };

  const loadReport = async (overrideType?: string) => {
    const targetType = overrideType || reportType;
    try {
      setLoading(true);
      const res = await opdApi.getReports({
        reportType: targetType,
        startDate,
        endDate,
        departmentId: departmentId || undefined,
        doctorId: doctorId || undefined,
        status: status || undefined,
      });
      if (res.data?.success) {
        setReport({
          title: res.data.data.title,
          columns: res.data.data.columns || [],
          rows: res.data.data.rows || [],
        });
      }
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to generate OPD report');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOverview();
  }, []);

  const selectTab = (tab: ReportTab) => {
    setActiveTab(tab);
    if (tab === 'patient_stats') setReportType('daily');
    else if (tab === 'department') setReportType('department');
    else if (tab === 'doctor') setReportType('doctor_workload');
    else if (tab === 'trends') setReportType('waiting_time');
  };

  useEffect(() => {
    if (activeTab !== 'overview') {
      loadReport();
    }
  }, [activeTab, reportType, startDate, endDate, departmentId, doctorId, status]);

  const { page, setPage, limit, setLimit, totalItems, paginatedItems } = useClientPagination(report.rows, 15);

  const handleQuickDownload = async (key: string, rType: string, rStart: string, rEnd: string) => {
    try {
      setDownloadingKey(key);
      await downloadAuthorizedExport(
        '/opd-coordinator/reports/export',
        { reportType: rType, startDate: rStart, endDate: rEnd },
        `akeh-${rType}-${rEnd}.csv`
      );
      showToast('success', 'Report downloaded successfully.');
    } catch {
      showToast('error', 'Failed to download report.');
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleExportCsv = async () => {
    try {
      setExporting(true);
      await downloadAuthorizedExport(
        '/opd-coordinator/reports/export',
        {
          reportType,
          startDate,
          endDate,
          departmentId: departmentId || undefined,
          doctorId: doctorId || undefined,
          status: status || undefined,
        },
        `akeh-${reportType}-${startDate}.csv`
      );
      showToast('success', 'Report exported as Excel-compatible CSV');
    } catch {
      showToast('error', 'Failed to export CSV report');
    } finally {
      setExporting(false);
    }
  };

  const summary = dashboardData?.summary || {};
  const pf = analyticsData?.patientFlow || {};
  const wt = analyticsData?.waitingTimeAnalytics || {};

  const totalOpdVisits = pf.total_daily_patients ?? summary.totalPatientsToday ?? 0;
  const completedVisits = summary.completedConsultations ?? pf.completed_encounters ?? 0;
  const avgWaitMin = wt.totalOpdJourneyMin || wt.vitalsToAssignmentMin || 0;
  const referredStageCount = useMemo(() => {
    const stages = pf.stageBreakdown || [];
    const matched = stages.find((s: any) => String(s.stage).toUpperCase() === 'REFERRED');
    return matched ? Number(matched.count || 0) : Number(summary.followUpRequired || 0);
  }, [pf.stageBreakdown, summary.followUpRequired]);

  const visitsTrendData = useMemo(() => {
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

  const visitsByDepartment = useMemo(() => {
    const rows = analyticsData?.departmentAnalytics || dashboardData?.departmentPerformance || [];
    const positive = rows
      .map((d: any) => ({
        id: d.id,
        name: d.name,
        value: Number(d.patient_volume || d.patient_volume_today || d.waiting_patients || 0),
      }))
      .filter((d: any) => d.value > 0);
    const total = positive.reduce((sum: number, d: any) => sum + d.value, 0);
    const list =
      positive.length > 0
        ? positive.slice(0, 5)
        : rows.slice(0, 4).map((d: any) => ({ id: d.id, name: d.name, value: 0 }));
    return {
      total,
      items: list.map((d: any, idx: number) => ({
        ...d,
        color: DEPT_COLORS[idx % DEPT_COLORS.length],
        pct: total > 0 ? Math.round((d.value / total) * 100) : 0,
      })),
    };
  }, [analyticsData, dashboardData]);

  const topDepartment = useMemo(() => {
    if (!visitsByDepartment.items.length) return null;
    return [...visitsByDepartment.items].sort((a, b) => b.value - a.value)[0];
  }, [visitsByDepartment]);

  const todayDisplay = new Date().toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const yesterdayStr = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const yesterdayDisplay = new Date(Date.now() - 86400000).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const timeDisplay = new Date().toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });

  const recentReports = [
    {
      key: 'daily',
      name: 'OPD Daily Report',
      reportType: 'daily',
      period: todayDisplay,
      generatedOn: timeDisplay,
      start: today,
      end: today,
    },
    {
      key: 'department',
      name: 'Department-wise Report',
      reportType: 'department',
      period: todayDisplay,
      generatedOn: timeDisplay,
      start: today,
      end: today,
    },
    {
      key: 'waiting_time',
      name: 'Patient Flow Report',
      reportType: 'waiting_time',
      period: yesterdayDisplay,
      generatedOn: timeDisplay,
      start: yesterdayStr,
      end: today,
    },
  ];

  return (
    <div className="space-y-5">
      {/* ── Page Header ──────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            OPD Reports
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            View and analyze OPD performance
          </p>
        </div>

        {activeTab !== 'overview' && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={exporting}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" /> {exporting ? 'Exporting...' : 'Export CSV'}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" /> Print PDF
            </button>
          </div>
        )}
      </div>

      {/* ── 5 Top Report Category Pills Matching Screenshot ──────────── */}
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        {[
          { key: 'overview', label: 'Overview', icon: BarChart2 },
          { key: 'patient_stats', label: 'Patient Statistics', icon: Users },
          { key: 'department', label: 'Department Report', icon: Building2 },
          { key: 'doctor', label: 'Doctor Report', icon: Stethoscope },
          { key: 'trends', label: 'Visit Trends', icon: TrendingUp },
        ].map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => selectTab(tab.key as ReportTab)}
              className={`px-4 py-2 rounded-xl text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition cursor-pointer ${
                active
                  ? 'bg-blue-600 text-white shadow-xs'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* ── TAB 1: OVERVIEW (EXACT MATCH TO MOCKUP IMAGE) ──────────────── */}
      {activeTab === 'overview' && (
        <div className="space-y-4">
          {/* 4 Pastel KPI Cards */}
          <div className="grid grid-cols-1 min-[420px]:grid-cols-2 xl:grid-cols-4 gap-3.5">
            <div className="rounded-2xl bg-blue-50/90 dark:bg-blue-950/30 border border-blue-200/70 dark:border-blue-900 p-4 shadow-2xs flex items-center gap-4">
              <div className="w-12 h-12 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
                <Users className="w-5 h-5" />
              </div>
              <div>
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Total OPD Visits</div>
                <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">
                  {overviewLoading && !dashboardData ? '—' : totalOpdVisits}
                </div>
                <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                  ↑ Live OPD volume
                </div>
              </div>
            </div>

            <div className="rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-900 p-4 shadow-2xs flex items-center gap-4">
              <div className="w-12 h-12 rounded-full bg-emerald-600 text-white flex items-center justify-center shadow-sm shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div>
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Completed Visits</div>
                <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">
                  {overviewLoading && !dashboardData ? '—' : completedVisits}
                </div>
                <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5">
                  ↑ Consultations finished
                </div>
              </div>
            </div>

            <div className="rounded-2xl bg-indigo-50/90 dark:bg-indigo-950/30 border border-indigo-200/70 dark:border-indigo-900 p-4 shadow-2xs flex items-center gap-4">
              <div className="w-12 h-12 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-sm shrink-0">
                <Clock className="w-5 h-5" />
              </div>
              <div>
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Average Wait Time</div>
                <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">
                  {overviewLoading && !analyticsData ? '—' : `${avgWaitMin} min`}
                </div>
                <div className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-400 mt-0.5">
                  Mean OPD turnaround
                </div>
              </div>
            </div>

            <div className="rounded-2xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-200/70 dark:border-amber-900 p-4 shadow-2xs flex items-center gap-4">
              <div className="w-12 h-12 rounded-full bg-amber-500 text-white flex items-center justify-center shadow-sm shrink-0">
                <Bed className="w-5 h-5" />
              </div>
              <div>
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">Bed Referrals</div>
                <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-tight">
                  {overviewLoading && !analyticsData ? '—' : referredStageCount}
                </div>
                <div className="text-[11px] font-semibold text-amber-700 dark:text-amber-400 mt-0.5">
                  Follow-up / referred
                </div>
              </div>
            </div>
          </div>

          {/* Middle Row: OPD Visits Trend (7 cols) + Visits by Department (5 cols) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
            <div className="lg:col-span-7 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2">
                  <BarChart2 className="w-4 h-4 text-blue-600" />
                  <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">OPD Visits Trend</h2>
                </div>
                <div className="flex items-center gap-2">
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
                  <button
                    type="button"
                    onClick={() => selectTab('trends')}
                    className="w-8 h-8 rounded-lg border border-slate-200 dark:border-slate-700 flex items-center justify-center text-slate-500 hover:bg-slate-50 cursor-pointer"
                    title="Open full Visit Trends report"
                  >
                    <Calendar className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="h-52 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={visitsTrendData} margin={{ top: 8, right: 12, left: -18, bottom: 0 }}>
                    <defs>
                      <linearGradient id="opdVisitGradient" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#2563eb" stopOpacity={0.22} />
                        <stop offset="95%" stopColor="#2563eb" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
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
                    <Area
                      type="monotone"
                      dataKey="totalVisits"
                      name="OPD Visits"
                      stroke="#2563eb"
                      strokeWidth={2.5}
                      fillOpacity={1}
                      fill="url(#opdVisitGradient)"
                      dot={{ r: 3.5, fill: '#2563eb' }}
                      activeDot={{ r: 5 }}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="lg:col-span-5 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs flex flex-col">
              <div className="flex items-center gap-2 mb-3">
                <PieChartIcon className="w-4 h-4 text-blue-600" />
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">Visits by Department</h2>
              </div>

              <div className="flex-1 grid grid-cols-12 gap-2 items-center">
                <div className="col-span-6 h-48 relative flex items-center justify-center">
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie
                        data={
                          visitsByDepartment.total > 0
                            ? visitsByDepartment.items
                            : [{ name: 'No visits', value: 1, color: '#e2e8f0' }]
                        }
                        dataKey="value"
                        nameKey="name"
                        innerRadius={44}
                        outerRadius={68}
                        paddingAngle={visitsByDepartment.total > 0 ? 2 : 0}
                      >
                        {(visitsByDepartment.total > 0
                          ? visitsByDepartment.items
                          : [{ color: '#e2e8f0' }]
                        ).map((entry: any, idx: number) => (
                          <Cell key={`dept-${idx}`} fill={entry.color} stroke="none" />
                        ))}
                      </Pie>
                      {visitsByDepartment.total > 0 && <Tooltip />}
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
                    <span className="text-xl font-extrabold text-slate-900 dark:text-white leading-none">
                      {visitsByDepartment.total}
                    </span>
                    <span className="text-[11px] font-semibold text-slate-500 mt-0.5">Total</span>
                  </div>
                </div>

                <div className="col-span-6 space-y-2.5 text-xs">
                  {visitsByDepartment.items.length === 0 ? (
                    <p className="text-slate-400">No department data available.</p>
                  ) : (
                    visitsByDepartment.items.map((dept: any) => (
                      <div key={dept.id} className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-2 min-w-0">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: dept.color }}
                          />
                          <span className="font-semibold text-slate-700 dark:text-slate-200 truncate">
                            {dept.name}
                          </span>
                        </span>
                        <span className="font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                          {dept.pct}%
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Bottom Row: Recent OPD Reports (7 cols) + Report Insights (5 cols) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
            <div className="lg:col-span-7 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <FileText className="w-4 h-4 text-blue-600" />
                  <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">Recent OPD Reports</h2>
                </div>
                <button
                  type="button"
                  onClick={() => selectTab('patient_stats')}
                  className="text-xs font-bold text-blue-600 hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <span>View All Reports</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400 bg-slate-50/70 dark:bg-slate-950/40">
                      <th className="py-2.5 pl-4 pr-2">Report Name</th>
                      <th className="py-2.5 px-3">Period</th>
                      <th className="py-2.5 px-3">Generated On</th>
                      <th className="py-2.5 pl-3 pr-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {recentReports.map((rep) => (
                      <tr key={rep.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-3 pl-4 pr-2 font-bold text-slate-900 dark:text-white whitespace-nowrap">
                          <span className="inline-flex items-center gap-2">
                            <FileText className="w-4 h-4 text-blue-600 shrink-0" />
                            <span>{rep.name}</span>
                          </span>
                        </td>
                        <td className="py-3 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {rep.period}
                        </td>
                        <td className="py-3 px-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {rep.generatedOn}
                        </td>
                        <td className="py-3 pl-3 pr-4 text-right">
                          <button
                            type="button"
                            disabled={downloadingKey === rep.key}
                            onClick={() => handleQuickDownload(rep.key, rep.reportType, rep.start, rep.end)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-[11px] font-bold cursor-pointer"
                          >
                            <Download className="w-3 h-3" />
                            <span>{downloadingKey === rep.key ? 'Downloading...' : 'Download'}</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="lg:col-span-5 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
              <div className="px-4 py-3 bg-blue-700 text-white flex items-center gap-2">
                <Info className="w-4 h-4" />
                <h2 className="text-sm font-extrabold">Report Insights</h2>
              </div>

              <div className="p-4 bg-gradient-to-br from-blue-50/70 to-sky-50/40 dark:from-slate-900 dark:to-slate-950 flex items-center justify-between gap-4">
                <div className="space-y-3 text-xs text-slate-700 dark:text-slate-200 flex-1">
                  <div className="flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                    <span>
                      <strong>{totalOpdVisits}</strong> total OPD visits recorded today, with{' '}
                      <strong>{completedVisits}</strong> consultations completed.
                    </span>
                  </div>
                  <div className="flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                    <span>
                      {topDepartment && topDepartment.value > 0 ? (
                        <>
                          <strong>{topDepartment.name}</strong> accounts for{' '}
                          <strong>{topDepartment.pct}%</strong> of tracked department visits.
                        </>
                      ) : (
                        'Department distribution updates automatically as OPD visits are assigned.'
                      )}
                    </span>
                  </div>
                  <div className="flex items-start gap-2">
                    <CheckCircle2 className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                    <span>
                      Average OPD turnaround wait time is <strong>{avgWaitMin} minutes</strong>.
                    </span>
                  </div>
                </div>

                <div className="hidden sm:flex w-20 h-24 rounded-2xl bg-blue-100/80 dark:bg-blue-950/40 border border-blue-200/70 dark:border-blue-800 items-center justify-center shrink-0">
                  <ClipboardList className="w-10 h-10 text-blue-600" />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── TABS 2–5: LIVE QUERYABLE & EXPORTABLE POSTGRESQL REPORT TABLES ── */}
      {activeTab !== 'overview' && (
        <div className="space-y-4">
          {activeTab === 'patient_stats' && (
            <div className="flex flex-wrap gap-2 print:hidden">
              {[
                { id: 'daily', label: 'Daily OPD Activity' },
                { id: 'weekly', label: 'Weekly OPD' },
                { id: 'monthly', label: 'Monthly OPD' },
                { id: 'assignment', label: 'Patient Assignment Log' },
                { id: 'emergency', label: 'Emergency Activity' },
              ].map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => setReportType(sub.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                    reportType === sub.id
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {sub.label}
                </button>
              ))}
            </div>
          )}

          {/* Filters */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl p-4 shadow-xs grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 print:hidden">
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Start Date</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">End Date</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Department</label>
              <select
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">All Departments</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Doctor</label>
              <select
                value={doctorId}
                onChange={(e) => setDoctorId(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">All Doctors</option>
                {doctors.map((d) => (
                  <option key={d.id} value={d.id}>
                    Dr. {d.first_name} {d.last_name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Patient Status</label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">All Statuses</option>
                <option value="WAITING_FOR_OPD_COORDINATOR">Ready for Assignment</option>
                <option value="WAITING_FOR_CONSULTATION">Waiting Consultation</option>
                <option value="IN_CONSULTATION">In Consultation</option>
                <option value="COMPLETED">Completed</option>
              </select>
            </div>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => loadReport()}
                className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Run Report
              </button>
            </div>
          </div>

          {/* Report Data Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white">{report.title}</h2>
                <p className="text-xs text-slate-500">
                  Alem Ketema Enat Hospital • Period: {startDate} to {endDate} • {report.rows.length} record(s)
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-blue-600 text-white">
                    {report.columns.map((col) => (
                      <th key={col.key} className="py-3 px-4 font-bold whitespace-nowrap">
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {loading ? (
                    <tr>
                      <td colSpan={Math.max(1, report.columns.length)} className="py-10 text-center text-slate-400">
                        Generating report from database...
                      </td>
                    </tr>
                  ) : paginatedItems.length === 0 ? (
                    <tr>
                      <td colSpan={Math.max(1, report.columns.length)} className="py-10 text-center text-slate-400">
                        No records found for this date range and filter selection.
                      </td>
                    </tr>
                  ) : (
                    paginatedItems.map((row, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        {report.columns.map((col) => (
                          <td key={col.key} className="py-2.5 px-4 text-slate-800 dark:text-slate-100">
                            {row[col.key] !== null && row[col.key] !== undefined && row[col.key] !== ''
                              ? String(row[col.key])
                              : '—'}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <TablePagination
              page={page}
              limit={limit}
              totalItems={totalItems}
              onPageChange={setPage}
              onLimitChange={setLimit}
              itemLabel="records"
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default OPDReportsPage;
