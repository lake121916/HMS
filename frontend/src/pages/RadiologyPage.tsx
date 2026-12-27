/**
 * Radiology Dashboard
 * Split-screen Radiology & Diagnostic Imaging workspace matching the hospital clinical UI:
 *   - 4 KPI cards (Pending Reports, Today's Studies, In Progress, Completed Today)
 *   - Left: Radiology Worklist table with pill filters (All, Pending, In Progress, Completed)
 *   - Right: Interactive Imaging Viewer (zoom, contrast, invert, fullscreen, carousel) + Radiology Report panel
 *   - Supports ordering imaging studies (Doctor / Super Admin) and reviewing/submitting reports (Radiology Tech)
 */
import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useRoleAccess } from '../hooks/useRoleAccess';
import { getHospitalSocket } from '../services/socket';
import { StatusToast } from '../components/common/PremiumUI';
import { TablePagination, useClientPagination } from '../components/common/TablePagination';
import { AuthenticatedRadiologyImage, openAuthenticatedPdf } from '../components/radiology/AuthenticatedRadiologyImage';
import {
  Scan,
  Plus,
  Search,
  Trash2,
  X,
  CheckCircle2,
  RefreshCw,
  FileText,
  ZoomIn,
  ZoomOut,
  Contrast,
  Sparkles,
  ShieldCheck,
  Image as ImageIcon,
  Download,
  Calendar,
  ChevronRight,
  ChevronLeft,
  Maximize2,
  ListChecks,
  Check,
} from 'lucide-react';

interface RadiologyOrder {
  id: number;
  accession_number?: string;
  encounter_id?: number;
  patient_id: number;
  patient_name: string;
  patient_mrn?: string;
  patient_dob?: string;
  patient_gender?: string;
  doctor_id: number;
  doctor_name?: string;
  doctor_specialization?: string;
  study_type: string;
  modality?: string;
  body_part?: string;
  clinical_indication?: string;
  priority: string;
  status: string;
  scheduled_at?: string;
  imaging_room?: string;
  patient_verified?: boolean;
  verification_method?: string;
  technician_name?: string;
  radiologist_name?: string;
  technical_details?: Record<string, any>;
  findings?: string;
  impression?: string;
  recommendations?: string;
  report_status?: string;
  is_abnormal?: boolean;
  critical_finding?: boolean;
  image_count?: number;
  notes?: string;
  created_at: string;
  verified_at?: string;
}

interface RadiologyImageMeta {
  id: number;
  radiology_order_id: number;
  file_name: string;
  mime_type: string;
  file_size: number;
  modality?: string;
  body_part?: string;
  view_position?: string;
  notes?: string;
  ai_analysis?: any;
  url: string;
  created_at: string;
}

const PRIORITY_STYLES: Record<string, string> = {
  stat: 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300',
  urgent: 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300',
  high: 'bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300',
  routine: 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-300',
  normal: 'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-300',
  low: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300',
};

const STATUS_STYLES: Record<string, string> = {
  ordered: 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
  identity_verified: 'bg-teal-50 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300',
  scheduled: 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
  in_progress: 'bg-sky-50 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300',
  images_uploaded: 'bg-sky-50 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300',
  submitted_for_interpretation: 'bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300',
  under_review: 'bg-violet-50 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300',
  completed: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
  cancelled: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
};

const STATUS_LABELS: Record<string, string> = {
  ordered: 'Pending',
  identity_verified: 'Verified',
  scheduled: 'Scheduled',
  in_progress: 'In Progress',
  images_uploaded: 'In Progress',
  submitted_for_interpretation: 'Submitted',
  under_review: 'In Progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

const IMPRESSION_PRESETS = [
  'Normal Study',
  'No acute cardiopulmonary abnormality',
  'Mild degenerative changes',
  'Fracture / Dislocation detected',
  'Consolidation / Infectious process suspected',
  'Follow-up imaging recommended',
];

function formatPriorityLabel(p?: string) {
  const val = (p || 'routine').toLowerCase();
  if (val === 'stat') return 'STAT';
  if (val === 'urgent' || val === 'high') return 'High';
  if (val === 'low') return 'Low';
  return 'Normal';
}

const RadiologyPage: React.FC = () => {
  const { user } = useAuth();
  const { can } = useRoleAccess();
  const [searchParams] = useSearchParams();

  const canEditReport = ['radiology_technician', 'super_admin', 'admin'].includes(user?.role || '');
  const [orders, setOrders] = useState<RadiologyOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  const [activeTab, setActiveTab] = useState<string>('all');
  const [search, setSearch] = useState('');

  // Order Modal (Doctor / Admin)
  const [showOrderModal, setShowOrderModal] = useState(false);
  const [orderForm, setOrderForm] = useState({
    patient_id: '',
    study_type: 'Chest X-Ray (PA/Lateral)',
    modality: 'X-Ray',
    body_part: 'Chest',
    clinical_indication: '',
    priority: 'routine',
    notes: '',
  });

  // Right-side Split-Screen Viewer & Report State
  const [selectedOrder, setSelectedOrder] = useState<RadiologyOrder | null>(null);
  const [selectedImages, setSelectedImages] = useState<RadiologyImageMeta[]>([]);
  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  // Image Viewer Controls
  const [zoom, setZoom] = useState(1);
  const [invertColors, setInvertColors] = useState(false);
  const [runningAi, setRunningAi] = useState(false);

  // Report Form
  const [reportForm, setReportForm] = useState({
    findings: '',
    impression: 'Normal Study',
    recommendations: '',
    is_abnormal: false,
    critical_finding: false,
  });

  const showNotice = (type: 'success' | 'error', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 4500);
  };

  const rawPatientId = searchParams.get('patient_id');
  const urlPatientId = rawPatientId && /^\d+$/.test(rawPatientId) ? rawPatientId : null;
  const rawOrderId = searchParams.get('order_id');
  const urlOrderId = rawOrderId && /^\d+$/.test(rawOrderId) ? Number(rawOrderId) : null;

  const selectOrderForViewer = async (order: RadiologyOrder) => {
    setSelectedOrder(order);
    setSelectedImages([]);
    setActiveImageIdx(0);
    setZoom(1);
    setInvertColors(false);
    setReportForm({
      findings: order.findings || '',
      impression: order.impression || 'Normal Study',
      recommendations: order.recommendations || '',
      is_abnormal: Boolean(order.is_abnormal),
      critical_finding: Boolean(order.critical_finding),
    });

    setLoadingDetail(true);
    try {
      const res = await api.get(`/radiology-orders/${order.id}`);
      const detailOrder = res.data?.data?.order || order;
      setSelectedOrder(detailOrder);
      setSelectedImages(res.data?.data?.images || []);
      setReportForm({
        findings: detailOrder.findings || '',
        impression: detailOrder.impression || 'Normal Study',
        recommendations: detailOrder.recommendations || '',
        is_abnormal: Boolean(detailOrder.is_abnormal),
        critical_finding: Boolean(detailOrder.critical_finding),
      });
    } catch {
      // keep summary order if detail endpoint fails
    } finally {
      setLoadingDetail(false);
    }
  };

  const fetchOrders = async (preserveSelected = true) => {
    setLoading(true);
    try {
      const qs = urlPatientId ? `?patient_id=${urlPatientId}` : '';
      const res = await api.get(`/radiology-orders${qs}`);
      const list: RadiologyOrder[] = res.data?.data?.orders || [];
      setOrders(list);
      if (list.length > 0) {
        const requestedOrder = urlOrderId ? list.find((o) => o.id === urlOrderId) : null;
        const current = requestedOrder
          ? requestedOrder
          : preserveSelected && selectedOrder
          ? list.find((o) => o.id === selectedOrder.id) || list[0]
          : list[0];
        await selectOrderForViewer(current);
      } else {
        setSelectedOrder(null);
        setSelectedImages([]);
      }
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Failed to load radiology studies');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOrders(false);
  }, [urlPatientId, urlOrderId]);

  useEffect(() => {
    if (!user) return;
    let socket: ReturnType<typeof getHospitalSocket> | null = null;
    try {
      socket = getHospitalSocket(user);
    } catch {
      return;
    }
    if (!socket || typeof socket.on !== 'function') return;

    const refresh = () => fetchOrders(true);
    socket.on('radiology-submitted', refresh);
    socket.on('radiology-report-ready', refresh);
    socket.on('new-radiology-order', refresh);
    return () => {
      socket?.off('radiology-submitted', refresh);
      socket?.off('radiology-report-ready', refresh);
      socket?.off('new-radiology-order', refresh);
    };
  }, [user]);

  const handleOrderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      await api.post('/radiology-orders', {
        ...orderForm,
        patient_id: parseInt(orderForm.patient_id, 10),
      });
      setShowOrderModal(false);
      showNotice('success', 'Radiology imaging request created and sent to Radiology Technician.');
      await fetchOrders(false);
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Failed to create radiology order');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveReport = async (action: 'draft' | 'verify') => {
    if (!selectedOrder) return;
    if (action === 'verify' && (!reportForm.findings.trim() || !reportForm.impression.trim())) {
      showNotice('error', 'Please enter both Findings and Impression before submitting.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.put(`/radiology-orders/${selectedOrder.id}/report`, {
        ...reportForm,
        action,
      });
      const updated = res.data?.data?.order;
      if (updated) setSelectedOrder((prev) => (prev ? { ...prev, ...updated } : updated));
      showNotice(
        'success',
        action === 'verify'
          ? 'Radiology report submitted and released to the requesting doctor!'
          : 'Radiology report draft saved.'
      );
      await fetchOrders(true);
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Failed to save radiology report');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRunAiOnImage = async () => {
    const img = selectedImages[activeImageIdx];
    if (!selectedOrder || !img) return;
    setRunningAi(true);
    try {
      const res = await api.post(`/radiology-orders/${selectedOrder.id}/images/${img.id}/analyze`, {
        image_type: (img.modality || selectedOrder.modality || 'xray').toLowerCase(),
      });
      const ai = res.data?.data;
      setSelectedImages((prev) =>
        prev.map((item, idx) => (idx === activeImageIdx ? { ...item, ai_analysis: ai } : item))
      );
      showNotice('success', `AI assist completed: ${ai?.prediction || 'Analysis ready'}`);
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'AI microservice unavailable.');
    } finally {
      setRunningAi(false);
    }
  };

  const handleDelete = async (id: number) => {
    if (!window.confirm('Are you sure you want to delete this radiology order?')) return;
    try {
      await api.delete(`/radiology-orders/${id}`);
      showNotice('success', 'Radiology order deleted');
      fetchOrders(false);
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Failed to delete order');
    }
  };

  // KPIs
  const todayStr = new Date().toDateString();
  const pendingCount = orders.filter((o) => ['ordered', 'identity_verified', 'scheduled'].includes(o.status)).length;
  const todaysStudiesCount = orders.filter((o) => new Date(o.created_at).toDateString() === todayStr).length;
  const inProgressCount = orders.filter((o) => ['in_progress', 'images_uploaded', 'under_review', 'submitted_for_interpretation'].includes(o.status)).length;
  const completedCount = orders.filter((o) => o.status === 'completed').length;
  const completedTodayCount = orders.filter(
    (o) => o.status === 'completed' && o.verified_at && new Date(o.verified_at).toDateString() === todayStr
  ).length || completedCount;

  const filteredOrders = orders.filter((o) => {
    if (activeTab === 'pending' && !['ordered', 'identity_verified', 'scheduled'].includes(o.status)) return false;
    if (activeTab === 'in_progress' && !['in_progress', 'images_uploaded', 'under_review', 'submitted_for_interpretation'].includes(o.status)) return false;
    if (activeTab === 'completed' && o.status !== 'completed') return false;

    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      o.patient_name?.toLowerCase().includes(q) ||
      (o.patient_mrn || '').toLowerCase().includes(q) ||
      (o.accession_number || '').toLowerCase().includes(q) ||
      o.study_type?.toLowerCase().includes(q) ||
      (o.doctor_name || '').toLowerCase().includes(q)
    );
  });

  const {
    page,
    limit,
    setPage,
    setLimit,
    totalItems,
    paginatedItems: paginatedOrders,
  } = useClientPagination(filteredOrders, 8);

  const activeImage = selectedImages[activeImageIdx] || null;
  const isEditableStudy = canEditReport && selectedOrder && selectedOrder.status !== 'completed' && selectedOrder.status !== 'cancelled';

  return (
    <div className="space-y-5">
      {toast && <StatusToast type={toast.type} message={toast.msg} onClose={() => setToast(null)} />}

      {/* ── Page Header ─────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Radiology Dashboard
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
            Review medical imaging examinations, inspect stored scans, and view diagnostic reports
          </p>
        </div>

        <div className="flex items-center gap-2">
          {can('radiology:create') && (
            <button
              type="button"
              onClick={() => {
                setOrderForm({
                  patient_id: urlPatientId || '',
                  study_type: 'Chest X-Ray (PA/Lateral)',
                  modality: 'X-Ray',
                  body_part: 'Chest',
                  clinical_indication: '',
                  priority: 'routine',
                  notes: '',
                });
                setShowOrderModal(true);
              }}
              className="h-9 px-4 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold shadow-xs transition flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Order Imaging Study</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => fetchOrders(true)}
            disabled={loading}
            className="h-9 w-9 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-blue-600' : ''}`} />
          </button>
        </div>
      </div>

      {/* ── 4 Clean KPI Cards (matching reference mockup) ─────────────── */}
      <div className="grid grid-cols-1 min-[400px]:grid-cols-2 xl:grid-cols-4 gap-3.5">
        <button
          type="button"
          onClick={() => setActiveTab('pending')}
          className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:shadow-md hover:border-blue-300 transition flex items-center justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-sm shrink-0">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <div className="text-2xl font-black text-slate-900 dark:text-white leading-none">{pendingCount}</div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-1">Pending Reports</div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-sky-600 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('all')}
          className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:shadow-md hover:border-cyan-300 transition flex items-center justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-full bg-teal-500 text-white flex items-center justify-center shadow-sm shrink-0">
              <Calendar className="w-5 h-5" />
            </div>
            <div>
              <div className="text-2xl font-black text-slate-900 dark:text-white leading-none">{todaysStudiesCount}</div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-1">Today's Studies</div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-sky-600 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('in_progress')}
          className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:shadow-md hover:border-indigo-300 transition flex items-center justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-full bg-indigo-500 text-white flex items-center justify-center shadow-sm shrink-0">
              <ImageIcon className="w-5 h-5" />
            </div>
            <div>
              <div className="text-2xl font-black text-slate-900 dark:text-white leading-none">{inProgressCount}</div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-1">In Progress</div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-sky-600 shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('completed')}
          className="text-left bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 p-4 shadow-xs hover:shadow-md hover:border-emerald-300 transition flex items-center justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-sm shrink-0">
              <Check className="w-5 h-5 stroke-[2.75]" />
            </div>
            <div>
              <div className="text-2xl font-black text-slate-900 dark:text-white leading-none">{completedTodayCount}</div>
              <div className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-1">Completed Today</div>
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-sky-600 shrink-0" />
        </button>
      </div>

      {/* ── Main 2-Column Split Workspace ──────────────────────────────── */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN (8 cols): Radiology Worklist */}
        <div className="xl:col-span-8 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <ListChecks className="w-5 h-5 text-blue-600 shrink-0" />
              <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                Radiology Worklist
              </h2>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {[
                { id: 'all', label: `All (${orders.length})` },
                { id: 'pending', label: `Pending (${pendingCount})` },
                { id: 'in_progress', label: `In Progress (${inProgressCount})` },
                { id: 'completed', label: `Completed (${completedCount})` },
              ].map((pill) => {
                const isActive = activeTab === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setActiveTab(pill.id)}
                    className={`px-3 py-1.5 rounded-full text-xs font-bold transition cursor-pointer ${
                      isActive
                        ? 'bg-blue-600 text-white shadow-xs'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                    }`}
                  >
                    {pill.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="px-5 py-2.5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by patient name, PAT-ID, procedure, or requesting doctor..."
                className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>

          {loading ? (
            <div className="p-10 text-center text-xs text-slate-400">Loading radiology studies...</div>
          ) : filteredOrders.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">No radiology studies matching the selected filters.</div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 dark:border-slate-800 text-[11px] font-bold text-slate-600 dark:text-slate-400 bg-slate-50/40 dark:bg-slate-900">
                      <th className="py-3 pl-5 pr-2 text-left">#</th>
                      <th className="py-3 px-3 text-left">Patient</th>
                      <th className="py-3 px-3 text-left">Procedure</th>
                      <th className="py-3 px-3 text-left whitespace-nowrap">Requesting Doctor</th>
                      <th className="py-3 px-3 text-left">Priority</th>
                      <th className="py-3 px-3 text-left whitespace-nowrap">Requested At</th>
                      <th className="py-3 px-3 text-left">Status</th>
                      <th className="py-3 pl-3 pr-5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                    {paginatedOrders.map((order, idx) => {
                      const rowNum = (page - 1) * limit + idx + 1;
                      const isSelected = selectedOrder?.id === order.id;
                      const patCode = order.patient_mrn || `PAT-${order.patient_id}`;
                      const requestedLabel = new Date(order.created_at).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      });

                      return (
                        <tr
                          key={order.id}
                          onClick={() => selectOrderForViewer(order)}
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-blue-50/70 dark:bg-blue-950/30'
                              : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                          }`}
                        >
                          <td className="py-3.5 pl-5 pr-2 font-bold text-slate-700 dark:text-slate-300">{rowNum}</td>
                          <td className="py-3.5 px-3">
                            <div className="font-bold text-slate-900 dark:text-white leading-snug">
                              {order.patient_name}
                            </div>
                            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 flex items-center gap-1">
                              <span>{patCode}</span>
                              {order.patient_verified && (
                                <span title="Identity Verified" className="inline-flex">
                                  <ShieldCheck className="w-3 h-3 text-emerald-600 inline" />
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-3.5 px-3">
                            <div className="flex items-center gap-2">
                              <span className="w-7 h-7 rounded-lg bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 flex items-center justify-center shrink-0 border border-blue-100 dark:border-blue-900">
                                <Scan className="w-3.5 h-3.5" />
                              </span>
                              <span className="font-semibold text-slate-800 dark:text-slate-200">
                                {order.study_type}
                              </span>
                            </div>
                          </td>
                          <td className="py-3.5 px-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            Dr. {order.doctor_name || 'Clinician'}
                          </td>
                          <td className="py-3.5 px-3">
                            <span className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold ${PRIORITY_STYLES[(order.priority || 'routine').toLowerCase()] || PRIORITY_STYLES.routine}`}>
                              {formatPriorityLabel(order.priority)}
                            </span>
                          </td>
                          <td className="py-3.5 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap text-[11px]">
                            {requestedLabel}
                          </td>
                          <td className="py-3.5 px-3">
                            <span className={`inline-block px-2.5 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${STATUS_STYLES[order.status] || 'bg-slate-100 text-slate-700'}`}>
                              {STATUS_LABELS[order.status] || order.status}
                            </span>
                          </td>
                          <td className="py-3.5 pl-3 pr-5 text-right" onClick={(e) => e.stopPropagation()}>
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => selectOrderForViewer(order)}
                                className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold transition shadow-2xs cursor-pointer"
                              >
                                View
                              </button>
                              {can('radiology:delete') && (
                                <button
                                  type="button"
                                  onClick={() => handleDelete(order.id)}
                                  className="p-1.5 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-900/20 rounded-lg cursor-pointer"
                                  title="Delete Order"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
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
                page={page}
                limit={limit}
                totalItems={totalItems}
                onPageChange={setPage}
                onLimitChange={setLimit}
                itemLabel="studies"
              />
            </>
          )}
        </div>

        {/* RIGHT COLUMN (4 cols): Imaging Viewer + Radiology Report */}
        <div className="xl:col-span-4 space-y-5">
          {/* Card 1: Imaging Viewer */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ImageIcon className="w-4 h-4 text-blue-600" />
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">Imaging Viewer</h3>
              </div>
              {activeImage && canEditReport && (
                <button
                  type="button"
                  onClick={handleRunAiOnImage}
                  disabled={runningAi}
                  className="px-2.5 py-1 rounded-lg bg-violet-50 hover:bg-violet-100 text-violet-700 dark:bg-violet-950/50 dark:text-violet-300 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className="w-3 h-3" /> {runningAi ? 'Analyzing...' : 'AI Assist'}
                </button>
              )}
            </div>

            <div className="p-3">
              <div className="relative bg-slate-950 rounded-xl overflow-hidden border border-slate-800">
                <div className="px-3 py-2 flex items-center justify-between text-white bg-gradient-to-b from-black/80 to-transparent">
                  <div className="min-w-0">
                    <div className="text-xs font-bold truncate">
                      {selectedOrder ? selectedOrder.study_type : 'No Study Selected'}
                    </div>
                    <div className="text-[10px] font-mono text-slate-300">
                      {selectedOrder ? (selectedOrder.patient_mrn || `PAT-${selectedOrder.patient_id}`) : '—'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 text-slate-200 shrink-0">
                    <span className="text-[10px] font-mono mr-1">Zoom: {Math.round(zoom * 100)}%</span>
                    <button
                      type="button"
                      onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}
                      className="p-1 rounded hover:bg-white/15 cursor-pointer"
                      title="Zoom In"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))}
                      className="p-1 rounded hover:bg-white/15 cursor-pointer"
                      title="Zoom Out"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setInvertColors((v) => !v)}
                      className={`p-1 rounded cursor-pointer ${invertColors ? 'bg-blue-600 text-white' : 'hover:bg-white/15'}`}
                      title="Invert Contrast"
                    >
                      <Contrast className="w-3.5 h-3.5" />
                    </button>
                    {activeImage && (
                      <button
                        type="button"
                        onClick={() => setLightboxUrl(activeImage.url)}
                        className="p-1 rounded hover:bg-white/15 cursor-pointer"
                        title="Fullscreen"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="h-64 flex items-center justify-center overflow-auto px-8 pb-3 relative">
                  {loadingDetail ? (
                    <div className="text-xs text-slate-400">Loading study images...</div>
                  ) : !activeImage ? (
                    <div className="text-center text-slate-400">
                      <Scan className="w-10 h-10 mx-auto mb-2 opacity-40" />
                      <p className="text-xs">No images uploaded for this study yet.</p>
                    </div>
                  ) : (
                    <AuthenticatedRadiologyImage
                      url={activeImage.url}
                      alt={activeImage.file_name}
                      mimeType={activeImage.mime_type}
                      className="max-h-full max-w-full object-contain transition-transform duration-150"
                      style={{
                        transform: `scale(${zoom})`,
                        filter: invertColors ? 'invert(1)' : undefined,
                      }}
                    />
                  )}

                  {selectedImages.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setActiveImageIdx((i) => (i - 1 + selectedImages.length) % selectedImages.length)}
                        className="absolute left-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-slate-800/80 hover:bg-slate-700 text-white flex items-center justify-center cursor-pointer"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveImageIdx((i) => (i + 1) % selectedImages.length)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-slate-800/80 hover:bg-slate-700 text-white flex items-center justify-center cursor-pointer"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>

                {activeImage?.ai_analysis && (
                  <div className="px-3 py-2 bg-violet-950/80 border-t border-violet-800 text-[11px] text-violet-100">
                    <span className="font-bold">AI Assist:</span> {activeImage.ai_analysis.prediction} ({((activeImage.ai_analysis.confidence || 0) * 100).toFixed(1)}%)
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Card 2: Radiology Report */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileText className="w-4 h-4 text-blue-600" />
                <h3 className="text-sm font-extrabold text-slate-900 dark:text-white">Radiology Report</h3>
              </div>
              {selectedOrder && (
                <span className="text-[10px] font-mono text-slate-500">
                  {selectedOrder.accession_number || `RAD-${selectedOrder.id}`}
                </span>
              )}
            </div>

            {!selectedOrder ? (
              <div className="p-6 text-center text-xs text-slate-400">
                Select a study from the Radiology Worklist to inspect its report.
              </div>
            ) : isEditableStudy ? (
              <div className="p-4 space-y-3 text-xs">
                <div>
                  <label className="block font-bold text-slate-800 dark:text-slate-200 mb-1">
                    Findings <span className="text-rose-500">*</span>
                  </label>
                  <textarea
                    rows={4}
                    value={reportForm.findings}
                    onChange={(e) => setReportForm((f) => ({ ...f, findings: e.target.value }))}
                    placeholder="No acute cardiopulmonary abnormality. Lungs are clear. Cardiomediastinal silhouette is within normal limits."
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-800 dark:text-slate-200 mb-1">
                    Impression <span className="text-rose-500">*</span>
                  </label>
                  <input
                    type="text"
                    list="rad-impression-presets"
                    value={reportForm.impression}
                    onChange={(e) => setReportForm((f) => ({ ...f, impression: e.target.value }))}
                    placeholder="Normal Study"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <datalist id="rad-impression-presets">
                    {IMPRESSION_PRESETS.map((p) => (
                      <option key={p} value={p} />
                    ))}
                  </datalist>
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleSaveReport('verify')}
                    className="py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-xs inline-flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    {submitting ? 'Submitting...' : 'Submit Report'}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleSaveReport('draft')}
                    className="py-2.5 px-3 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-blue-700 dark:text-blue-300 font-bold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    Save Draft
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-4 space-y-3 text-xs">
                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">Findings</label>
                  <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-200 whitespace-pre-line">
                    {selectedOrder.findings || 'Examination in progress — findings pending completion.'}
                  </div>
                </div>
                <div>
                  <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">Impression</label>
                  <div className="p-3 rounded-xl bg-blue-50/50 dark:bg-blue-950/30 border border-blue-200/70 dark:border-blue-900 font-semibold text-slate-900 dark:text-white">
                    {selectedOrder.impression || 'Pending'}
                  </div>
                </div>
                {selectedOrder.status === 'completed' && (
                  <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800">
                    <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Verified Report
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        openAuthenticatedPdf(
                          `/api/documents/radiology-report/${selectedOrder.id}/pdf`,
                          `RadiologyReport-${selectedOrder.id}.pdf`
                        )
                      }
                      className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" /> Official PDF
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Modal: Doctor Order Imaging Study ──────────────────────────── */}
      {showOrderModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="bg-card border border-border w-full max-w-md rounded-2xl shadow-2xl overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <span className="font-bold text-sm text-foreground">Order Radiology Examination</span>
              <button onClick={() => setShowOrderModal(false)} className="text-muted-foreground hover:text-foreground cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleOrderSubmit} className="p-5 space-y-3.5 text-xs">
              <div>
                <label className="block font-bold text-foreground mb-1">Patient ID *</label>
                <input
                  type="number"
                  required
                  placeholder="e.g. 1"
                  value={orderForm.patient_id}
                  onChange={(e) => setOrderForm({ ...orderForm, patient_id: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-foreground mb-1">Modality</label>
                  <select
                    value={orderForm.modality}
                    onChange={(e) => setOrderForm({ ...orderForm, modality: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                  >
                    <option value="X-Ray">X-Ray</option>
                    <option value="Ultrasound">Ultrasound</option>
                    <option value="CT">CT Scan</option>
                    <option value="MRI">MRI</option>
                    <option value="Mammography">Mammography</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-foreground mb-1">Priority</label>
                  <select
                    value={orderForm.priority}
                    onChange={(e) => setOrderForm({ ...orderForm, priority: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                  >
                    <option value="routine">Routine</option>
                    <option value="urgent">Urgent</option>
                    <option value="stat">STAT / Emergency</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-bold text-foreground mb-1">Study Type *</label>
                <input
                  type="text"
                  required
                  value={orderForm.study_type}
                  onChange={(e) => setOrderForm({ ...orderForm, study_type: e.target.value })}
                  placeholder="e.g. Chest X-Ray (PA/Lateral)"
                  className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                />
              </div>
              <div>
                <label className="block font-bold text-foreground mb-1">Body Part</label>
                <input
                  type="text"
                  value={orderForm.body_part}
                  onChange={(e) => setOrderForm({ ...orderForm, body_part: e.target.value })}
                  placeholder="e.g. Chest, Abdomen"
                  className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                />
              </div>
              <div>
                <label className="block font-bold text-foreground mb-1">Clinical Indication</label>
                <textarea
                  rows={2}
                  value={orderForm.clinical_indication}
                  onChange={(e) => setOrderForm({ ...orderForm, clinical_indication: e.target.value })}
                  placeholder="Suspected pathology, symptoms..."
                  className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl text-xs cursor-pointer disabled:opacity-50"
              >
                {submitting ? 'Submitting...' : 'Submit Imaging Request'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ── Lightbox Image Preview ─────────────────────────────────────── */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-[110] bg-black/90 flex items-center justify-center p-4"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="absolute top-4 right-4 p-2 rounded-full bg-white/10 text-white hover:bg-white/20 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="max-w-4xl max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
            <AuthenticatedRadiologyImage
              url={lightboxUrl}
              alt="Diagnostic radiograph preview"
              className="max-h-[85vh] max-w-full object-contain rounded-lg"
            />
          </div>
        </div>
      )}
    </div>
  );
};

export default RadiologyPage;
