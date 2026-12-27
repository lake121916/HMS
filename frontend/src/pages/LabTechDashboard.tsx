/**
 * Laboratory Technician Dashboard
 * - Split-screen Laboratory Worklist + Patient & Test Details + Structured Parameter Results Entry
 * - Real-time sample processing, draft saving, verification & submission, Recent Activity & Lab Statistics
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { getHospitalSocket } from '../services/socket';
import {
  FlaskConical,
  RefreshCw,
  CheckCircle2,
  Search,
  AlertCircle,
  Printer,
  Droplets,
  Clock,
  ChevronRight,
  User as UserIcon,
  Phone,
  TestTube2,
  Save,
  Check,
  Plus,
  Trash2,
  BarChart3,
  Trophy,
  Play,
  ArrowRight,
  Microscope,
  HeartPulse,
  ShieldAlert,
} from 'lucide-react';
import PatientIdentityBanner from '../components/PatientIdentityBanner';
import { StatusToast } from '../components/common/PremiumUI';
import { TablePagination, useClientPagination } from '../components/common/TablePagination';
import { openAuthenticatedPdf } from '../components/radiology/AuthenticatedRadiologyImage';
import { getUserDisplayName } from '../utils/format';

export type LabDashboardSection =
  | 'dashboard'
  | 'requests'
  | 'processing'
  | 'entry'
  | 'history'
  | 'reports';

export interface LabTest {
  id: number;
  patient_id?: number;
  patient_name: string;
  patient_mrn?: string;
  patient_gender?: string;
  patient_dob?: string;
  patient_phone?: string;
  doctor_name?: string;
  technician_name?: string;
  test_name: string;
  test_type?: string;
  priority: string;
  status: string;
  workflow_status?: string;
  requested_date: string;
  updated_at?: string;
  result_date?: string;
  results?: string;
  reference_range?: string;
  is_abnormal?: boolean;
  result_notes?: string;
  notes?: string;
  encounter_id?: number;
  payment_status?: string;
}

interface ResultParamRow {
  parameter: string;
  result: string;
  unit: string;
  referenceRange: string;
}

const PRIORITY_STYLES: Record<string, string> = {
  emergency: 'bg-rose-100 text-rose-700 border border-rose-200',
  urgent: 'bg-rose-100 text-rose-700 border border-rose-200',
  high: 'bg-rose-100 text-rose-700 border border-rose-200',
  normal: 'bg-blue-100 text-blue-700 border border-blue-200',
  routine: 'bg-blue-100 text-blue-700 border border-blue-200',
  low: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
};

const STATUS_STYLES: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800 border border-amber-200',
  in_progress: 'bg-sky-100 text-sky-700 border border-sky-200',
  completed: 'bg-emerald-100 text-emerald-700 border border-emerald-200',
  cancelled: 'bg-slate-100 text-slate-600 border border-slate-200',
};

const STATUS_LABELS: Record<string, string> = {
  pending: 'Pending',
  in_progress: 'In Process',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

const formatPriorityLabel = (p?: string): string => {
  const v = (p || 'normal').toLowerCase();
  if (v === 'routine' || v === 'normal') return 'Normal';
  if (v === 'emergency') return 'Emergency';
  if (v === 'urgent') return 'Urgent';
  if (v === 'high') return 'High';
  if (v === 'low') return 'Low';
  return p || 'Normal';
};

const formatDateTimeShort = (iso?: string): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const computeAge = (dob?: string): string | null => {
  if (!dob) return null;
  const birth = new Date(dob);
  if (Number.isNaN(birth.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const m = today.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
  return age >= 0 ? `${age}Y` : null;
};

const inferCategory = (testName?: string, testType?: string): string => {
  const name = (testName || '').toLowerCase();
  const type = (testType || '').toLowerCase();
  if (name.includes('cbc') || name.includes('hemoglobin') || name.includes('blood count') || type.includes('hematol')) {
    return 'Hematology';
  }
  if (
    name.includes('glucose') ||
    name.includes('lft') ||
    name.includes('rft') ||
    name.includes('liver') ||
    name.includes('renal') ||
    name.includes('creatinine') ||
    name.includes('lipid') ||
    name.includes('crp') ||
    type.includes('chem')
  ) {
    return 'Clinical Chemistry';
  }
  if (
    name.includes('malaria') ||
    name.includes('hiv') ||
    name.includes('culture') ||
    name.includes('widal') ||
    name.includes('h. pylori') ||
    name.includes('afb') ||
    type.includes('micro') ||
    type.includes('serol')
  ) {
    return 'Microbiology';
  }
  if (name.includes('urine') || name.includes('stool') || type.includes('urine') || type.includes('stool')) {
    return 'Urinalysis & Microscopy';
  }
  if (!testType) return 'General Laboratory';
  return testType.charAt(0).toUpperCase() + testType.slice(1);
};

const getDefaultParametersForTest = (test: LabTest): ResultParamRow[] => {
  const name = (test.test_name || '').toLowerCase();
  if (name.includes('cbc') || name.includes('complete blood')) {
    return [
      { parameter: 'Hemoglobin (Hb)', result: '', unit: 'g/dL', referenceRange: '13.0 - 17.0' },
      { parameter: 'WBC', result: '', unit: '×10³/µL', referenceRange: '4.0 - 11.0' },
      { parameter: 'Platelets', result: '', unit: '×10³/µL', referenceRange: '150 - 450' },
      { parameter: 'RBC', result: '', unit: '×10⁶/µL', referenceRange: '4.5 - 5.9' },
    ];
  }
  if (name.includes('glucose') || name.includes('blood sugar') || name.includes('fbs')) {
    return [
      { parameter: 'Fasting Blood Glucose', result: '', unit: 'mg/dL', referenceRange: '70 - 100' },
    ];
  }
  if (name.includes('urine')) {
    return [
      { parameter: 'Appearance / Color', result: '', unit: '—', referenceRange: 'Clear / Straw' },
      { parameter: 'pH', result: '', unit: '—', referenceRange: '4.5 - 8.0' },
      { parameter: 'Protein', result: '', unit: '—', referenceRange: 'Negative' },
      { parameter: 'Glucose', result: '', unit: '—', referenceRange: 'Negative' },
    ];
  }
  if (name.includes('lft') || name.includes('liver')) {
    return [
      { parameter: 'ALT (SGPT)', result: '', unit: 'U/L', referenceRange: '7 - 56' },
      { parameter: 'AST (SGOT)', result: '', unit: 'U/L', referenceRange: '10 - 40' },
      { parameter: 'Total Bilirubin', result: '', unit: 'mg/dL', referenceRange: '0.1 - 1.2' },
      { parameter: 'Albumin', result: '', unit: 'g/dL', referenceRange: '3.5 - 5.0' },
    ];
  }
  if (name.includes('rft') || name.includes('renal') || name.includes('kidney')) {
    return [
      { parameter: 'Serum Creatinine', result: '', unit: 'mg/dL', referenceRange: '0.6 - 1.3' },
      { parameter: 'BUN / Urea', result: '', unit: 'mg/dL', referenceRange: '7 - 20' },
    ];
  }
  if (name.includes('crp')) {
    return [
      { parameter: 'C-Reactive Protein', result: '', unit: 'mg/L', referenceRange: '0.0 - 5.0' },
    ];
  }
  if (name.includes('malaria')) {
    return [
      { parameter: 'Malaria Parasite (Smear/RDT)', result: '', unit: 'Qual', referenceRange: 'Negative' },
    ];
  }
  if (name.includes('hiv')) {
    return [
      { parameter: 'HIV 1/2 Antibody', result: '', unit: 'Qual', referenceRange: 'Non-Reactive' },
    ];
  }
  return [
    {
      parameter: test.test_name || 'Measured Value',
      result: '',
      unit: '—',
      referenceRange: test.reference_range || 'Normal',
    },
  ];
};

/** Parse stored string back into rows if serialized cleanly, or fallback to single row */
const parseStoredResults = (test: LabTest): ResultParamRow[] => {
  const presets = getDefaultParametersForTest(test);
  if (!test.results || !test.results.trim()) {
    return presets;
  }

  // Format emitted by this workbench: "Param: Value Unit (Ref: Range)" per line
  const lines = test.results
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return presets;

  const parsed: ResultParamRow[] = [];
  for (const line of lines) {
    const match = line.match(/^([^:]+):\s*(.+?)(?:\s+\(Ref:\s*([^)]+)\))?$/i);
    if (match) {
      const paramName = match[1].trim();
      const valueAndUnit = match[2].trim();
      const refFromLine = match[3]?.trim();
      const matchingPreset = presets.find(
        (p) => p.parameter.toLowerCase() === paramName.toLowerCase()
      );
      let val = valueAndUnit;
      let unit = matchingPreset?.unit || '—';
      if (matchingPreset && matchingPreset.unit !== '—' && valueAndUnit.endsWith(` ${matchingPreset.unit}`)) {
        val = valueAndUnit.slice(0, -(matchingPreset.unit.length + 1)).trim();
      }
      parsed.push({
        parameter: paramName,
        result: val,
        unit,
        referenceRange: refFromLine || matchingPreset?.referenceRange || test.reference_range || '—',
      });
    }
  }

  if (parsed.length > 0) return parsed;

  // Legacy plain text stored in lab_results
  return [
    {
      parameter: test.test_name || 'Result',
      result: test.results.trim(),
      unit: '—',
      referenceRange: test.reference_range || '—',
    },
  ];
};

const evaluateRangeAbnormal = (rows: ResultParamRow[]): boolean => {
  for (const r of rows) {
    const valStr = r.result.trim();
    if (!valStr) continue;
    const numericVal = Number(valStr);
    const rangeMatch = r.referenceRange.match(/(-?\d+(?:\.\d+)?)\s*[-–]\s*(-?\d+(?:\.\d+)?)/);
    if (!Number.isNaN(numericVal) && rangeMatch) {
      const low = Number(rangeMatch[1]);
      const high = Number(rangeMatch[2]);
      if (numericVal < low || numericVal > high) return true;
    }
    if (/positive|reactive|high|abnormal|critical|detected/i.test(valStr) &&
        !/non-?reactive/i.test(valStr)) {
      return true;
    }
  }
  return false;
};

const getTestIcon = (testName?: string) => {
  const name = (testName || '').toLowerCase();
  if (name.includes('cbc') || name.includes('crp') || name.includes('hemoglobin')) {
    return Droplets;
  }
  if (name.includes('malaria') || name.includes('stool')) {
    return Microscope;
  }
  if (name.includes('rft') || name.includes('lft') || name.includes('heart')) {
    return HeartPulse;
  }
  return TestTube2;
};

const SECTION_META: Record<LabDashboardSection, { title: string; subtitle: string; defaultFilter: 'all' | 'pending' | 'in_progress' | 'completed' }> = {
  dashboard: {
    title: 'Laboratory Dashboard',
    subtitle: 'Manage samples and record test results',
    defaultFilter: 'all',
  },
  requests: {
    title: 'Laboratory Dashboard',
    subtitle: 'Review incoming doctor test requests and begin processing',
    defaultFilter: 'pending',
  },
  processing: {
    title: 'Laboratory Dashboard',
    subtitle: 'Track active bench specimens and ongoing sample analysis',
    defaultFilter: 'in_progress',
  },
  entry: {
    title: 'Laboratory Dashboard',
    subtitle: 'Enter structured parameters, verify reference ranges, and submit reports',
    defaultFilter: 'in_progress',
  },
  history: {
    title: 'Laboratory Dashboard',
    subtitle: 'Review completed diagnostic examinations and historical results',
    defaultFilter: 'completed',
  },
  reports: {
    title: 'Laboratory Dashboard',
    subtitle: 'Daily department productivity, category breakdown, and official PDF certificates',
    defaultFilter: 'completed',
  },
};

const LabTechDashboard: React.FC<{ section?: LabDashboardSection }> = ({ section = 'dashboard' }) => {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const [tests, setTests] = useState<LabTest[]>([]);
  const [selected, setSelected] = useState<LabTest | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'pending' | 'in_progress' | 'completed'>(
    SECTION_META[section].defaultFilter
  );
  const [verifiedPatient, setVerifiedPatient] = useState<any | null>(null);

  // Structured parameter entry + notes
  const [paramRows, setParamRows] = useState<ResultParamRow[]>([]);
  const [manualAbnormal, setManualAbnormal] = useState(false);
  const [technicianNotes, setTechnicianNotes] = useState('');
  const [showNotesField, setShowNotesField] = useState(false);

  const urlPatientId = searchParams.get('patient_id');

  const showToast = (type: 'success' | 'error', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 4500);
  };

  useEffect(() => {
    setFilter(SECTION_META[section].defaultFilter);
  }, [section]);

  useEffect(() => {
    if (urlPatientId) {
      loadPatientForLab(parseInt(urlPatientId, 10));
    }
  }, [urlPatientId]);

  const loadPatientForLab = async (pid: number) => {
    try {
      const res = await api.get(`/patients/${pid}`);
      if (res.data?.success && res.data.data) {
        const p = res.data.data;
        setVerifiedPatient(p);
        const fullName = `${p.first_name} ${p.last_name}`;
        setSearch(fullName);
        setFilter('all');
        showToast('success', `Identified patient: ${fullName}. Displaying lab orders.`);
      }
    } catch {
      // ignore non-fatal lookup
    }
  };

  const selectTest = (test: LabTest) => {
    setSelected(test);
    setParamRows(parseStoredResults(test));
    setManualAbnormal(Boolean(test.is_abnormal));
    setTechnicianNotes(test.result_notes || '');
    setShowNotesField(Boolean(test.result_notes));
  };

  const fetchTests = async () => {
    setLoading(true);
    try {
      const res = await api.get('/lab-tests');
      const list: LabTest[] = res.data?.data?.labTests || [];
      setTests(list);
      if (list.length > 0) {
        const current = selected ? list.find((item) => item.id === selected.id) : null;
        if (current) {
          selectTest(current);
        } else {
          const preferred =
            list.find((item) => item.status === 'pending' || item.status === 'in_progress') ||
            list[0];
          selectTest(preferred);
        }
      } else {
        setSelected(null);
      }
    } catch {
      showToast('error', 'Failed to load lab tests');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTests();
  }, []);

  useEffect(() => {
    const socket = getHospitalSocket();
    if (!socket) return;
    const onRefresh = () => fetchTests();
    socket.on('new-lab-order', onRefresh);
    socket.on('notification:new', onRefresh);
    return () => {
      socket.off('new-lab-order', onRefresh);
      socket.off('notification:new', onRefresh);
    };
  }, []);

  const markInProgress = async (id: number) => {
    try {
      await api.put(`/lab-tests/${id}`, { status: 'in_progress' });
      showToast('success', 'Sample processing started');
      await fetchTests();
    } catch {
      showToast('error', 'Failed to start sample processing');
    }
  };

  const autoAbnormal = useMemo(() => evaluateRangeAbnormal(paramRows), [paramRows]);
  const isFlaggedAbnormal = manualAbnormal || autoAbnormal;
  const hasAnyEnteredValue = paramRows.some((r) => r.result.trim().length > 0);

  const submitResult = async (action: 'draft' | 'submit') => {
    if (!selected) return;
    const filledRows = paramRows.filter((r) => r.result.trim().length > 0);
    if (filledRows.length === 0) {
      showToast('error', 'Please enter at least one parameter result value before saving.');
      return;
    }

    const serializedResults = filledRows
      .map((r) => {
        const unitPart = r.unit && r.unit !== '—' ? ` ${r.unit}` : '';
        const refPart = r.referenceRange && r.referenceRange !== '—' ? ` (Ref: ${r.referenceRange})` : '';
        return `${r.parameter}: ${r.result.trim()}${unitPart}${refPart}`;
      })
      .join('\n');

    const serializedRef = filledRows
      .map((r) => `${r.parameter}: ${r.referenceRange}`)
      .join('; ');

    setSubmitting(true);
    try {
      await api.post(`/lab-tests/${selected.id}/result`, {
        results: serializedResults,
        reference_range: serializedRef,
        is_abnormal: isFlaggedAbnormal,
        notes: technicianNotes.trim(),
        action,
      });

      if (action === 'draft') {
        showToast('success', `Draft saved for ${selected.test_name}. Test remains In Process.`);
      } else {
        showToast(
          'success',
          `Verified & submitted results for ${selected.test_name}! Dispatched to requesting doctor.`
        );
      }
      await fetchTests();
    } catch (err: any) {
      showToast('error', err.response?.data?.message || 'Failed to save lab result');
    } finally {
      setSubmitting(false);
    }
  };

  // Telemetry counts
  const pendingCount = tests.filter((t) => t.status === 'pending').length;
  const inProcessCount = tests.filter((t) => t.status === 'in_progress').length;
  const completedCount = tests.filter((t) => t.status === 'completed').length;
  const urgentCount = tests.filter(
    (t) =>
      ['urgent', 'high', 'emergency'].includes((t.priority || '').toLowerCase()) &&
      !['completed', 'cancelled'].includes(t.status)
  ).length;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tests.filter((t) => {
      if (filter !== 'all' && t.status !== filter) return false;
      if (!q) return true;
      return (
        (t.patient_name || '').toLowerCase().includes(q) ||
        (t.patient_mrn || '').toLowerCase().includes(q) ||
        (t.test_name || '').toLowerCase().includes(q) ||
        (t.doctor_name || '').toLowerCase().includes(q)
      );
    });
  }, [tests, filter, search]);

  const {
    page,
    limit,
    setPage,
    setLimit,
    totalItems,
    paginatedItems: paginatedTests,
  } = useClientPagination(filtered, 8);

  // Recent Activity items computed from live records
  const recentActivity = useMemo(() => {
    const sorted = [...tests].sort((a, b) => {
      const ta = new Date(a.result_date || a.updated_at || a.requested_date || 0).getTime();
      const tb = new Date(b.result_date || b.updated_at || b.requested_date || 0).getTime();
      return tb - ta;
    });
    return sorted.slice(0, 4).map((t) => {
      const patCode = t.patient_mrn || `PAT-${t.patient_id || t.id}`;
      const ts = formatDateTimeShort(t.result_date || t.updated_at || t.requested_date);
      let text = `${t.test_name} ordered for ${patCode}.`;
      if (t.status === 'completed') {
        text = `${t.test_name} results verified for ${patCode}${t.technician_name ? ` by ${t.technician_name}` : ''}.`;
      } else if (t.status === 'in_progress') {
        text = `${t.test_name} sample started / in process for ${patCode}.`;
      }
      return { id: t.id, ts, text, test: t };
    });
  }, [tests]);

  // Category distribution for Lab Statistics (Today) donut
  const categoryStats = useMemo(() => {
    const counts: Record<string, number> = {
      Hematology: 0,
      'Clinical Chemistry': 0,
      Microbiology: 0,
      Others: 0,
    };
    for (const t of tests) {
      const cat = inferCategory(t.test_name, t.test_type);
      if (cat === 'Hematology') counts.Hematology++;
      else if (cat === 'Clinical Chemistry') counts['Clinical Chemistry']++;
      else if (cat === 'Microbiology') counts.Microbiology++;
      else counts.Others++;
    }
    const total = tests.length || 1;
    const palette = [
      { key: 'Hematology', color: '#3b82f6', dot: 'bg-blue-500' },
      { key: 'Clinical Chemistry', color: '#1d4ed8', dot: 'bg-blue-700' },
      { key: 'Microbiology', color: '#10b981', dot: 'bg-emerald-500' },
      { key: 'Others', color: '#06b6d4', dot: 'bg-cyan-500' },
    ];
    let offset = 0;
    const segments = palette.map((p) => {
      const count = counts[p.key] || 0;
      const pct = tests.length > 0 ? Math.round((count / total) * 100) : 0;
      const dash = tests.length > 0 ? (count / total) * 100 : 0;
      const seg = { ...p, count, pct, dash, offset };
      offset += dash;
      return seg;
    });
    const onTimeRate = tests.length > 0 ? Math.round((completedCount / tests.length) * 100) : 100;
    return { segments, onTimeRate };
  }, [tests, completedCount]);

  const meta = SECTION_META[section];
  const selectedPatCode = selected ? selected.patient_mrn || `PAT-${selected.patient_id || selected.id}` : '';
  const selectedAge = selected ? computeAge(selected.patient_dob) : null;
  const selectedGenderShort = selected?.patient_gender
    ? selected.patient_gender.charAt(0).toUpperCase()
    : null;

  return (
    <div className="space-y-5">
      {toast && (
        <StatusToast
          type={toast.type}
          message={toast.msg}
          onClose={() => setToast(null)}
        />
      )}

      {/* ── Header Row ────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            {meta.title}
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            {meta.subtitle}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={fetchTests}
            disabled={loading}
            className="h-9 w-9 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-50 flex items-center justify-center transition shadow-2xs cursor-pointer"
            title="Refresh Laboratory Worklist"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin text-blue-600' : ''}`} />
          </button>
        </div>
      </div>

      {/* ── 4 Top KPI Cards Matching Screenshot ───────────────────────── */}
      <div className="grid grid-cols-1 min-[400px]:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => {
            setFilter('pending');
            setPage(1);
          }}
          className={`text-left bg-white dark:bg-slate-900 rounded-2xl border p-4 shadow-xs hover:shadow-md transition flex items-center justify-between gap-3 cursor-pointer ${
            filter === 'pending'
              ? 'border-blue-500 ring-2 ring-blue-100 dark:ring-blue-900/40'
              : 'border-slate-200/80 dark:border-slate-800 hover:border-blue-300'
          }`}
        >
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
              <FlaskConical className="w-5 h-5" />
            </div>
            <div>
              <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-none">
                {pendingCount}
              </div>
              <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 mt-1">
                Pending Tests
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-blue-500 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => {
            setFilter('in_progress');
            setPage(1);
          }}
          className={`text-left bg-white dark:bg-slate-900 rounded-2xl border p-4 shadow-xs hover:shadow-md transition flex items-center justify-between gap-3 cursor-pointer ${
            filter === 'in_progress'
              ? 'border-emerald-500 ring-2 ring-emerald-100 dark:ring-emerald-900/40'
              : 'border-slate-200/80 dark:border-slate-800 hover:border-emerald-300'
          }`}
        >
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-sm shrink-0">
              <Droplets className="w-5 h-5" />
            </div>
            <div>
              <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-none">
                {inProcessCount}
              </div>
              <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 mt-1">
                In Process
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-blue-500 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => {
            setFilter('completed');
            setPage(1);
          }}
          className={`text-left bg-white dark:bg-slate-900 rounded-2xl border p-4 shadow-xs hover:shadow-md transition flex items-center justify-between gap-3 cursor-pointer ${
            filter === 'completed'
              ? 'border-indigo-500 ring-2 ring-indigo-100 dark:ring-indigo-900/40'
              : 'border-slate-200/80 dark:border-slate-800 hover:border-indigo-300'
          }`}
        >
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-full bg-indigo-500 text-white flex items-center justify-center shadow-sm shrink-0">
              <CheckCircle2 className="w-5 h-5" />
            </div>
            <div>
              <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-none">
                {completedCount}
              </div>
              <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 mt-1">
                Completed Today
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-blue-500 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => {
            setFilter('all');
            setSearch('');
            setPage(1);
          }}
          className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:shadow-md hover:border-teal-300 transition flex items-center justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-full bg-teal-500 text-white flex items-center justify-center shadow-sm shrink-0">
              <Clock className="w-5 h-5" />
            </div>
            <div>
              <div className="text-2xl font-extrabold text-slate-900 dark:text-white leading-none">
                {urgentCount}
              </div>
              <div className="text-xs font-semibold text-slate-500 dark:text-slate-400 mt-1">
                Urgent Tests
              </div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-blue-500 shrink-0" />
        </button>
      </div>

      {/* Patient Identity Banner when scanned via Wristband */}
      {verifiedPatient && (
        <PatientIdentityBanner
          patient={{
            id: verifiedPatient.id,
            mrn: verifiedPatient.mrn || `PAT-${verifiedPatient.id}`,
            first_name: verifiedPatient.first_name,
            last_name: verifiedPatient.last_name,
            gender: verifiedPatient.gender,
            date_of_birth: verifiedPatient.date_of_birth,
            blood_type: verifiedPatient.blood_type,
            allergies: verifiedPatient.allergies,
            encounter: verifiedPatient.encounter,
          }}
          onClearContext={() => {
            setVerifiedPatient(null);
            setSearch('');
          }}
        />
      )}

      {/* ── Main 2-Column Split Workspace ─────────────────────────────── */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* ── LEFT COLUMN: Test Requests + Recent Activity ── */}
        <div className="xl:col-span-7 space-y-5">
          {/* Test Requests Table Card */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
            {/* Card Header + Status Pills */}
            <div className="p-4 sm:p-5 border-b border-slate-100 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <FlaskConical className="w-5 h-5 text-blue-600" />
                  <h2 className="text-base sm:text-lg font-extrabold text-slate-900 dark:text-white">
                    Test Requests
                  </h2>
                </div>

                {/* Pill Filter Buttons matching screenshot */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {[
                    { key: 'all', label: `All (${tests.length})` },
                    { key: 'pending', label: `Pending (${pendingCount})` },
                    { key: 'in_progress', label: `In Process (${inProcessCount})` },
                    { key: 'completed', label: `Completed (${completedCount})` },
                  ].map((tab) => {
                    const active = filter === tab.key;
                    return (
                      <button
                        key={tab.key}
                        type="button"
                        onClick={() => {
                          setFilter(tab.key as typeof filter);
                          setPage(1);
                        }}
                        className={`px-3 py-1.5 rounded-full text-xs font-bold transition cursor-pointer ${
                          active
                            ? 'bg-blue-600 text-white shadow-xs'
                            : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        {tab.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Search row */}
              <div className="relative">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Search patient, PAT ID, test name, or doctor..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
              </div>
            </div>

            {/* 8-Column Table Matching Mockup */}
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-100 dark:border-slate-800 text-[11px] font-bold text-slate-500 dark:text-slate-400 uppercase tracking-wider bg-slate-50/60 dark:bg-slate-950/40">
                    <th className="py-3 pl-5 pr-2 w-10">#</th>
                    <th className="py-3 px-3">Patient</th>
                    <th className="py-3 px-3">Test / Panel</th>
                    <th className="py-3 px-3">Requesting Doctor</th>
                    <th className="py-3 px-3">Priority</th>
                    <th className="py-3 px-3">Requested At</th>
                    <th className="py-3 px-3">Status</th>
                    <th className="py-3 pl-3 pr-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                  {loading && tests.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-400">
                        Loading laboratory test requests...
                      </td>
                    </tr>
                  ) : paginatedTests.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-12 text-center text-slate-400">
                        No laboratory requests match the current filter.
                      </td>
                    </tr>
                  ) : (
                    paginatedTests.map((t, idx) => {
                      const isSelected = selected?.id === t.id;
                      const patCode = t.patient_mrn || `PAT-${t.patient_id || t.id}`;
                      const PanelIcon = getTestIcon(t.test_name);
                      const rowNum = (page - 1) * limit + idx + 1;
                      const priorityKey = (t.priority || 'normal').toLowerCase();

                      return (
                        <tr
                          key={t.id}
                          onClick={() => selectTest(t)}
                          className={`transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-blue-50/80 dark:bg-blue-950/30'
                              : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="py-3.5 pl-5 pr-2 font-bold text-slate-700 dark:text-slate-300">
                            {rowNum}
                          </td>
                          <td className="py-3.5 px-3">
                            <div className="font-bold text-slate-900 dark:text-white leading-snug">
                              {t.patient_name}
                            </div>
                            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                              {patCode}
                            </div>
                          </td>
                          <td className="py-3.5 px-3">
                            <div className="flex items-center gap-2">
                              <span className="w-7 h-7 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 flex items-center justify-center shrink-0 border border-blue-100 dark:border-blue-900">
                                <PanelIcon className="w-3.5 h-3.5" />
                              </span>
                              <div>
                                <div className="font-semibold text-slate-800 dark:text-slate-200 leading-snug">
                                  {t.test_name}
                                </div>
                                {t.is_abnormal && (
                                  <span className="text-[10px] font-bold text-rose-600">
                                    Abnormal Flag
                                  </span>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5 px-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {t.doctor_name ? `Dr. ${t.doctor_name}` : 'Attending MD'}
                          </td>
                          <td className="py-3.5 px-3">
                            <span
                              className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                                PRIORITY_STYLES[priorityKey] || PRIORITY_STYLES.normal
                              }`}
                            >
                              {formatPriorityLabel(t.priority)}
                            </span>
                          </td>
                          <td className="py-3.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap text-[11px]">
                            {formatDateTimeShort(t.requested_date)}
                          </td>
                          <td className="py-3.5 px-3">
                            <div className="flex flex-col items-start gap-1">
                              <span
                                className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${
                                  STATUS_STYLES[t.status] || 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {STATUS_LABELS[t.status] || t.status}
                              </span>
                              {t.payment_status === 'UNPAID' && (
                                <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700">
                                  Payment Required
                                </span>
                              )}
                            </div>
                          </td>
                          <td
                            className="py-3.5 pl-3 pr-5 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1.5">
                              {t.status === 'pending' && t.payment_status !== 'UNPAID' && (
                                <button
                                  type="button"
                                  onClick={() => markInProgress(t.id)}
                                  className="px-2.5 py-1.5 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-700 text-[11px] font-bold transition cursor-pointer"
                                  title="Mark Sample In Process"
                                >
                                  Start
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => selectTest(t)}
                                className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold transition shadow-2xs cursor-pointer"
                              >
                                View
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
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
              itemLabel="lab tests"
            />
          </div>

          {/* Recent Activity Card Matching Screenshot */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-blue-600" />
                <h2 className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white">
                  Recent Activity
                </h2>
              </div>
              <button
                type="button"
                onClick={() => navigate('/lab/history')}
                className="inline-flex items-center gap-1 text-xs font-bold text-blue-600 hover:text-blue-700 cursor-pointer"
              >
                <span>View All</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="p-4 sm:px-5 space-y-2.5">
              {recentActivity.length === 0 ? (
                <p className="text-xs text-slate-400 py-2">
                  No recent laboratory activity recorded yet.
                </p>
              ) : (
                recentActivity.map((act) => (
                  <button
                    key={act.id}
                    type="button"
                    onClick={() => selectTest(act.test)}
                    className="w-full text-left flex items-start gap-3 py-1.5 px-2 -mx-2 rounded-xl hover:bg-slate-50 dark:hover:bg-slate-800/50 transition cursor-pointer"
                  >
                    <span className="mt-1.5 w-2 h-2 rounded-full bg-blue-600 shrink-0" />
                    <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap min-w-[105px]">
                      {act.ts}
                    </span>
                    <span className="text-xs text-slate-700 dark:text-slate-200 leading-snug">
                      {act.text}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>

        {/* ── RIGHT COLUMN: Patient & Test Details + Enter Results + Lab Statistics ── */}
        <div className="xl:col-span-5 space-y-5">
          {/* Card 1: Patient & Test Details */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <UserIcon className="w-4 h-4 text-blue-600" />
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Patient &amp; Test Details
                </h2>
              </div>
              {selected && (
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                    PRIORITY_STYLES[(selected.priority || 'normal').toLowerCase()] || PRIORITY_STYLES.normal
                  }`}
                >
                  <AlertCircle className="w-3 h-3" />
                  {formatPriorityLabel(selected.priority)} Priority
                </span>
              )}
            </div>

            {selected ? (
              <div className="p-4 space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-12 h-12 rounded-full bg-sky-100 dark:bg-sky-900/40 text-sky-700 dark:text-sky-300 flex items-center justify-center shrink-0">
                    <UserIcon className="w-6 h-6" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm sm:text-base font-extrabold text-slate-900 dark:text-white truncate">
                      {selected.patient_name}
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                      {selectedPatCode}
                      {(selectedGenderShort || selectedAge) &&
                        ` • ${[selectedGenderShort, selectedAge].filter(Boolean).join('/')}`}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                      <Phone className="w-3 h-3 text-slate-400" />
                      <span>{selected.patient_phone || 'Phone not recorded'}</span>
                    </div>
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1">
                  <div className="text-xs sm:text-sm text-slate-800 dark:text-slate-100">
                    <span className="font-bold">Test:</span>{' '}
                    <span className="font-semibold">{selected.test_name}</span>
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      Category:{' '}
                      <strong className="text-slate-700 dark:text-slate-200">
                        {inferCategory(selected.test_name, selected.test_type)}
                      </strong>
                    </span>
                    <div className="flex items-center gap-1.5">
                      {selected.status === 'pending' && selected.payment_status !== 'UNPAID' && (
                        <button
                          type="button"
                          onClick={() => markInProgress(selected.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[11px] font-bold cursor-pointer"
                        >
                          <Play className="w-3 h-3" /> Start Sample
                        </button>
                      )}
                      {selected.status === 'completed' && (
                        <button
                          type="button"
                          onClick={() =>
                            openAuthenticatedPdf(
                              `/documents/lab-result/${selected.id}/pdf`,
                              `Lab_Certificate_${selected.id}.pdf`
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[11px] font-bold cursor-pointer"
                        >
                          <Printer className="w-3 h-3" /> Certificate PDF
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div className="p-6 text-center text-xs text-slate-400">
                Select a laboratory test from Test Requests to view patient details.
              </div>
            )}
          </div>

          {/* Card 2: Enter Results (Structured Parameter Entry) */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <TestTube2 className="w-4 h-4 text-blue-600" />
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Enter Results
                </h2>
              </div>
              {selected && (
                <button
                  type="button"
                  onClick={() =>
                    setParamRows((prev) => [
                      ...prev,
                      { parameter: '', result: '', unit: '—', referenceRange: '—' },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 text-[11px] font-bold cursor-pointer"
                >
                  <Plus className="w-3 h-3" /> Add Parameter
                </button>
              )}
            </div>

            {selected ? (
              <div className="p-4 space-y-3">
                {/* Parameter Table Matching Mockup */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-800/80 border-b border-slate-200 dark:border-slate-700 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                        <th className="py-2 px-2.5">Parameter</th>
                        <th className="py-2 px-2 w-24">Result</th>
                        <th className="py-2 px-2">Unit</th>
                        <th className="py-2 px-2.5">Reference Range</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {paramRows.map((row, idx) => (
                        <tr key={idx} className="bg-white dark:bg-slate-900">
                          <td className="py-2 px-2.5 font-semibold text-slate-800 dark:text-slate-200">
                            {row.parameter || (
                              <input
                                value={row.parameter}
                                onChange={(e) => {
                                  const next = [...paramRows];
                                  next[idx] = { ...next[idx], parameter: e.target.value };
                                  setParamRows(next);
                                }}
                                placeholder="Parameter name"
                                className="w-full px-1.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                              />
                            )}
                          </td>
                          <td className="py-1.5 px-2">
                            <input
                              value={row.result}
                              onChange={(e) => {
                                const next = [...paramRows];
                                next[idx] = { ...next[idx], result: e.target.value };
                                setParamRows(next);
                              }}
                              placeholder="Value"
                              aria-label={`Result for ${row.parameter || `parameter ${idx + 1}`}`}
                              className="w-full px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                          </td>
                          <td className="py-2 px-2 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            {row.unit}
                          </td>
                          <td className="py-2 px-2.5 text-slate-600 dark:text-slate-300 whitespace-nowrap">
                            <div className="flex items-center justify-between gap-1">
                              <span>{row.referenceRange}</span>
                              {paramRows.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setParamRows((prev) => prev.filter((_, i) => i !== idx))
                                  }
                                  className="text-slate-300 hover:text-rose-500 cursor-pointer"
                                  title="Remove Row"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Normal / Abnormal Range Status Banner */}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  {isFlaggedAbnormal ? (
                    <div className="flex items-center gap-2 text-xs font-semibold text-rose-700 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 px-3 py-1.5 rounded-xl flex-1">
                      <ShieldAlert className="w-4 h-4 shrink-0" />
                      <span>Abnormal result flagged — clinician alert enabled</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 px-3 py-1.5 rounded-xl flex-1">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>
                        {hasAnyEnteredValue
                          ? 'Results are within normal range'
                          : 'Enter parameter values to auto-check range'}
                      </span>
                    </div>
                  )}

                  <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={manualAbnormal}
                      onChange={(e) => setManualAbnormal(e.target.checked)}
                      className="rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                    />
                    Mark Abnormal
                  </label>
                </div>

                {/* Optional Notes Toggle */}
                <div>
                  {showNotesField ? (
                    <input
                      value={technicianNotes}
                      onChange={(e) => setTechnicianNotes(e.target.value)}
                      placeholder="Optional technician notes / specimen remarks..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => setShowNotesField(true)}
                      className="text-[11px] font-semibold text-blue-600 hover:underline cursor-pointer"
                    >
                      + Add technician notes / specimen comment
                    </button>
                  )}
                </div>

                {/* Save Draft & Verify & Submit Buttons Matching Screenshot */}
                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={submitting || selected.payment_status === 'UNPAID'}
                    onClick={() => submitResult('draft')}
                    className="py-2.5 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-800 dark:text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 disabled:opacity-50 transition cursor-pointer"
                  >
                    <Save className="w-4 h-4 text-blue-600" />
                    <span>Save Draft</span>
                  </button>
                  <button
                    type="button"
                    disabled={submitting || selected.payment_status === 'UNPAID'}
                    onClick={() => submitResult('submit')}
                    className="py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-50 transition cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    <span>{submitting ? 'Submitting...' : 'Verify & Submit'}</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-8 text-center text-xs text-slate-400">
                <FlaskConical className="w-8 h-8 mx-auto mb-2 opacity-30" />
                Select a test from Test Requests to enter results.
              </div>
            )}
          </div>

          {/* Card 3: Lab Statistics (Today) Matching Screenshot */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-blue-600" />
                <h2 className="text-sm font-extrabold text-slate-900 dark:text-white">
                  Lab Statistics (Today)
                </h2>
              </div>
              <span className="text-[11px] font-semibold text-slate-400">
                {getUserDisplayName(user)}
              </span>
            </div>

            <div className="p-4 flex flex-col sm:flex-row items-center gap-4">
              {/* Donut Chart + Category Legend */}
              <div className="flex items-center gap-3.5 flex-1">
                <svg viewBox="0 0 36 36" className="w-20 h-20 -rotate-90 shrink-0">
                  <circle
                    cx="18"
                    cy="18"
                    r="14"
                    fill="transparent"
                    stroke="#e2e8f0"
                    strokeWidth="6"
                  />
                  {categoryStats.segments.map(
                    (seg) =>
                      seg.dash > 0 && (
                        <circle
                          key={seg.key}
                          cx="18"
                          cy="18"
                          r="14"
                          fill="transparent"
                          stroke={seg.color}
                          strokeWidth="6"
                          strokeDasharray={`${seg.dash * 0.8796} ${100 * 0.8796}`}
                          strokeDashoffset={`${-seg.offset * 0.8796}`}
                        />
                      )
                  )}
                </svg>

                <div className="space-y-1.5 text-xs flex-1 min-w-0">
                  {categoryStats.segments.map((seg) => (
                    <div key={seg.key} className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${seg.dot}`} />
                        <span className="text-slate-600 dark:text-slate-300 truncate font-medium">
                          {seg.key}
                        </span>
                      </div>
                      <span className="font-bold text-slate-900 dark:text-white shrink-0">
                        {seg.pct}%
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Right Delivery / Completion Metric Box */}
              <div className="w-full sm:w-32 rounded-xl bg-blue-50/80 dark:bg-blue-950/30 border border-blue-100 dark:border-blue-900 p-3 text-center shrink-0">
                <Trophy className="w-5 h-5 text-blue-600 mx-auto mb-1" />
                <div className="text-xl font-extrabold text-blue-700 dark:text-blue-300 leading-none">
                  {categoryStats.onTimeRate}%
                </div>
                <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 mt-1 leading-tight">
                  On-Time Result Delivery
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

    </div>
  );
};

export default LabTechDashboard;
