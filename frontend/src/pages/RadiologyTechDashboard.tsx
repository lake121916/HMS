/**
 * Radiology Dashboard & Technician Workbench
 * Split-screen diagnostic imaging workspace:
 *   - 4 KPI summary cards (Pending Reports, Today's Studies, In Progress, Completed Today)
 *   - Left: Radiology Worklist table with pill filters (All, Pending, In Progress, Completed)
 *   - Right: Interactive Imaging Viewer (zoom, contrast, invert, carousel, upload) + Radiology Report editor
 *   - Modals: Patient Identity Verification, Exam Scheduling, Fullscreen Lightbox, QR Wristband Scanner
 */
import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { getHospitalSocket } from '../services/socket';
import PatientIdentityBanner from '../components/PatientIdentityBanner';
import { StatusToast } from '../components/common/PremiumUI';
import { TablePagination, useClientPagination } from '../components/common/TablePagination';
import { AuthenticatedRadiologyImage, openAuthenticatedPdf } from '../components/radiology/AuthenticatedRadiologyImage';
import {
  Scan,
  RefreshCw,
  Calendar,
  ShieldCheck,
  Upload,
  Play,
  Search,
  CheckCircle2,
  Trash2,
  FileText,
  X,
  Image as ImageIcon,
  ChevronRight,
  ChevronLeft,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Contrast,
  ListChecks,
  Check,
  Download,
} from 'lucide-react';

export interface RadiologyOrder {
  id: number;
  accession_number?: string;
  encounter_id?: number;
  patient_id: number;
  patient_name: string;
  patient_mrn?: string;
  patient_dob?: string;
  patient_gender?: string;
  patient_phone?: string;
  patient_blood_type?: string;
  patient_allergies?: string;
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
  scheduling_notes?: string;
  patient_verified?: boolean;
  patient_verified_at?: string;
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
  invoice_status?: string;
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
  url: string;
  created_at: string;
}

export type RadiologyTechSection = 'dashboard' | 'requests' | 'worklist' | 'scheduling' | 'uploads' | 'history';

const SECTION_META: Record<RadiologyTechSection, { title: string; subtitle: string; defaultTab: string }> = {
  dashboard: {
    title: 'Radiology Dashboard',
    subtitle: 'Manage medical imaging examinations, upload scans, and submit diagnostic reports',
    defaultTab: 'all',
  },
  requests: {
    title: 'Imaging Requests',
    subtitle: 'New imaging requests from doctors · Verify patient identity and accept or schedule studies',
    defaultTab: 'pending',
  },
  worklist: {
    title: 'Imaging Worklist',
    subtitle: 'Process assigned examinations · Perform procedures, upload scans, and submit reports',
    defaultTab: 'in_progress',
  },
  scheduling: {
    title: 'Appointments & Scheduling',
    subtitle: 'Schedule imaging examinations when required · Assign imaging room, modality, and time slot',
    defaultTab: 'pending',
  },
  uploads: {
    title: 'Imaging Uploads',
    subtitle: 'Upload and manage examination images · Attach DICOM, X-Ray, Ultrasound, CT, and MRI scans',
    defaultTab: 'all',
  },
  history: {
    title: 'Imaging History',
    subtitle: 'Review completed examinations, diagnostic findings, and official PDF reports',
    defaultTab: 'completed',
  },
};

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

const IMAGING_ROOMS = [
  'X-Ray Room 1 (Digital)',
  'X-Ray Room 2 (Portable)',
  'Ultrasound Suite A',
  'Ultrasound Suite B',
  'CT Scanner Room',
  'MRI Suite',
  'Fluoroscopy Room',
];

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

const RadiologyTechDashboard: React.FC<{ section?: RadiologyTechSection }> = ({ section = 'dashboard' }) => {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const meta = SECTION_META[section] || SECTION_META.dashboard;

  const [orders, setOrders] = useState<RadiologyOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  const [activeTab, setActiveTab] = useState<string>(meta.defaultTab);
  const [search, setSearch] = useState('');

  // Selected study in split-screen Imaging Viewer & Report Panel
  const [selectedOrder, setSelectedOrder] = useState<RadiologyOrder | null>(null);
  const [orderImages, setOrderImages] = useState<RadiologyImageMeta[]>([]);
  const [activeImgIdx, setActiveImgIdx] = useState(0);
  const [loadingImages, setLoadingImages] = useState(false);

  // Viewer Controls
  const [zoom, setZoom] = useState(1);
  const [invertColors, setInvertColors] = useState(false);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  // Patient QR Wristband Context
  const [verifiedPatient, setVerifiedPatient] = useState<any | null>(null);

  // Modals: Verify ID, Schedule, Upload Image
  const [verifyOrder, setVerifyOrder] = useState<RadiologyOrder | null>(null);
  const [verifyMethod, setVerifyMethod] = useState<'two_identifier' | 'qr_wristband' | 'mrn_dob'>('two_identifier');
  const [verifyNotes, setVerifyNotes] = useState('');

  const [scheduleOrder, setScheduleOrder] = useState<RadiologyOrder | null>(null);
  const [scheduleForm, setScheduleForm] = useState({
    scheduled_at: '',
    imaging_room: 'X-Ray Room 1 (Digital)',
    modality: 'X-Ray',
    scheduling_notes: '',
  });

  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadPreview, setUploadPreview] = useState<string | null>(null);
  const [uploadViewPosition, setUploadViewPosition] = useState('PA / AP');
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploadingImage, setUploadingImage] = useState(false);

  // Right-panel Radiology Report & Technical Details state
  const [showTechParams, setShowTechParams] = useState(false);
  const [reportForm, setReportForm] = useState({
    findings: '',
    impression: 'Normal Study',
    recommendations: '',
    is_abnormal: false,
    critical_finding: false,
  });
  const [techForm, setTechForm] = useState({
    views: 'PA & Lateral',
    equipment: 'Digital Radiography Unit 1',
    kvp: '110',
    mas: '4.5',
    contrast_used: false,
    contrast_agent: '',
    contrast_volume: '',
    radiation_dose_msv: '0.1',
    image_quality: 'Optimal',
    tech_notes: '',
  });

  const showNotice = (type: 'success' | 'error', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 4500);
  };

  const urlPatientId = searchParams.get('patient_id');

  useEffect(() => {
    setActiveTab(SECTION_META[section]?.defaultTab || 'all');
  }, [section]);

  useEffect(() => {
    if (urlPatientId) {
      loadPatientContext(parseInt(urlPatientId, 10));
    }
  }, [urlPatientId]);

  const loadPatientContext = async (pid: number) => {
    try {
      const res = await api.get(`/patients/${pid}`);
      if (res.data?.success && res.data.data) {
        const p = res.data.data;
        setVerifiedPatient(p);
        setSearch(`${p.first_name} ${p.last_name}`);
        setActiveTab('all');
        showNotice('success', `Patient context loaded: ${p.first_name} ${p.last_name}`);
      }
    } catch {
      // ignore
    }
  };

  const selectOrderForViewer = async (order: RadiologyOrder) => {
    setSelectedOrder(order);
    setActiveImgIdx(0);
    setZoom(1);
    setInvertColors(false);
    setReportForm({
      findings: order.findings || '',
      impression: order.impression || 'Normal Study',
      recommendations: order.recommendations || '',
      is_abnormal: Boolean(order.is_abnormal),
      critical_finding: Boolean(order.critical_finding),
    });
    const existingTech = order.technical_details || {};
    setTechForm({
      views: existingTech.views || (order.modality === 'Ultrasound' ? 'Multi-planar Survey' : 'PA & Lateral'),
      equipment: existingTech.equipment || order.imaging_room || 'Digital Radiography Unit 1',
      kvp: existingTech.kvp || (order.modality === 'X-Ray' ? '110' : ''),
      mas: existingTech.mas || (order.modality === 'X-Ray' ? '4.5' : ''),
      contrast_used: Boolean(existingTech.contrast_used),
      contrast_agent: existingTech.contrast_agent || '',
      contrast_volume: existingTech.contrast_volume || '',
      radiation_dose_msv: existingTech.radiation_dose_msv || (order.modality === 'X-Ray' ? '0.1' : ''),
      image_quality: existingTech.image_quality || 'Optimal',
      tech_notes: existingTech.tech_notes || order.notes || '',
    });

    setLoadingImages(true);
    try {
      const res = await api.get(`/radiology-orders/${order.id}`);
      const detailOrder = res.data?.data?.order;
      if (detailOrder) {
        setSelectedOrder(detailOrder);
        setReportForm({
          findings: detailOrder.findings || '',
          impression: detailOrder.impression || 'Normal Study',
          recommendations: detailOrder.recommendations || '',
          is_abnormal: Boolean(detailOrder.is_abnormal),
          critical_finding: Boolean(detailOrder.critical_finding),
        });
      }
      setOrderImages(res.data?.data?.images || []);
    } catch {
      setOrderImages([]);
    } finally {
      setLoadingImages(false);
    }
  };

  const fetchOrders = async (preserveSelected = true) => {
    setLoading(true);
    try {
      const res = await api.get('/radiology-orders');
      const list: RadiologyOrder[] = res.data?.data?.orders || [];
      setOrders(list);
      if (list.length > 0) {
        const current = preserveSelected && selectedOrder
          ? list.find((o) => o.id === selectedOrder.id) || list[0]
          : list[0];
        await selectOrderForViewer(current);
      } else {
        setSelectedOrder(null);
        setOrderImages([]);
      }
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Failed to load radiology requests');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOrders(false);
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

    const refresh = () => fetchOrders(true);
    socket.on('new-radiology-order', refresh);
    socket.on('radiology-report-ready', refresh);
    return () => {
      socket?.off('new-radiology-order', refresh);
      socket?.off('radiology-report-ready', refresh);
    };
  }, [user]);

  const openVerifyModal = (order: RadiologyOrder) => {
    setVerifyOrder(order);
    setVerifyMethod(verifiedPatient?.id === order.patient_id ? 'qr_wristband' : 'two_identifier');
    setVerifyNotes('');
  };

  const handleConfirmVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyOrder) return;
    setSubmitting(true);
    try {
      await api.post(`/radiology-orders/${verifyOrder.id}/verify-patient`, {
        verification_method: verifyMethod,
        verified_patient_id: verifyOrder.patient_id,
        notes: verifyNotes || undefined,
      });
      showNotice('success', `Patient identity verified for ${verifyOrder.patient_name}`);
      setVerifyOrder(null);
      await fetchOrders(true);
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Patient verification failed');
    } finally {
      setSubmitting(false);
    }
  };

  const openScheduleModal = (order: RadiologyOrder) => {
    const defaultDt = order.scheduled_at
      ? new Date(order.scheduled_at).toISOString().slice(0, 16)
      : new Date(Date.now() + 30 * 60000).toISOString().slice(0, 16);
    setScheduleOrder(order);
    setScheduleForm({
      scheduled_at: defaultDt,
      imaging_room: order.imaging_room || 'X-Ray Room 1 (Digital)',
      modality: order.modality || 'X-Ray',
      scheduling_notes: order.scheduling_notes || '',
    });
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scheduleOrder) return;
    setSubmitting(true);
    try {
      await api.put(`/radiology-orders/${scheduleOrder.id}/schedule`, scheduleForm);
      showNotice('success', `Exam scheduled in ${scheduleForm.imaging_room}`);
      setScheduleOrder(null);
      await fetchOrders(true);
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Scheduling failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStartProcedure = async (order: RadiologyOrder) => {
    if (!order.patient_verified) {
      openVerifyModal(order);
      showNotice('error', 'Please verify patient identity before starting the imaging procedure.');
      return;
    }
    setSubmitting(true);
    try {
      await api.put(`/radiology-orders/${order.id}/start`, {
        modality: order.modality,
        imaging_room: order.imaging_room,
      });
      showNotice('success', `Imaging procedure started for ${order.study_type}`);
      await fetchOrders(true);
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Could not start procedure');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadFile(file);
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onloadend = () => setUploadPreview(reader.result as string);
      reader.readAsDataURL(file);
    } else {
      setUploadPreview(null);
    }
  };

  const handleUploadImage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedOrder || !uploadFile) return;
    setUploadingImage(true);
    try {
      const formData = new FormData();
      formData.append('file', uploadFile);
      formData.append('view_position', uploadViewPosition);
      formData.append('modality', selectedOrder.modality || 'X-Ray');
      if (selectedOrder.body_part) formData.append('body_part', selectedOrder.body_part);
      if (uploadNotes) formData.append('notes', uploadNotes);

      const res = await api.post(`/radiology-orders/${selectedOrder.id}/images`, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      const newImg = res.data?.data?.image;
      if (newImg) {
        setOrderImages((prev) => {
          const next = [...prev, newImg];
          setActiveImgIdx(next.length - 1);
          return next;
        });
      }
      setUploadFile(null);
      setUploadPreview(null);
      setUploadNotes('');
      setShowUploadModal(false);
      showNotice('success', `Uploaded "${uploadFile.name}"`);
      await fetchOrders(true);
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Failed to upload image');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleDeleteImage = async (imageId: number) => {
    if (!selectedOrder) return;
    try {
      await api.delete(`/radiology-orders/${selectedOrder.id}/images/${imageId}`);
      setOrderImages((prev) => prev.filter((img) => img.id !== imageId));
      setActiveImgIdx(0);
      showNotice('success', 'Image removed');
      await fetchOrders(true);
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Failed to remove image');
    }
  };

  const handleSubmitOrSaveDraft = async (action: 'submit' | 'draft') => {
    if (!selectedOrder) return;
    if (action === 'draft') {
      setSubmitting(true);
      try {
        await api.put(`/radiology-orders/${selectedOrder.id}/report`, {
          findings: reportForm.findings,
          impression: reportForm.impression,
          recommendations: reportForm.recommendations,
          is_abnormal: reportForm.is_abnormal,
          critical_finding: reportForm.critical_finding,
          notes: techForm.tech_notes,
          action: 'draft',
        });
        showNotice('success', 'Draft saved.');
        await fetchOrders(true);
      } catch (err: any) {
        showNotice('error', err.response?.data?.message || 'Failed to save draft');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!selectedOrder.patient_verified) {
      openVerifyModal(selectedOrder);
      showNotice('error', 'Verify patient identity before submitting the examination.');
      return;
    }
    if (orderImages.length === 0) {
      setShowUploadModal(true);
      showNotice('error', 'Upload at least one diagnostic image before submitting results.');
      return;
    }
    if (!reportForm.findings.trim() || !reportForm.impression.trim()) {
      showNotice('error', 'Please enter Findings and Impression before submitting the report.');
      return;
    }

    setSubmitting(true);
    try {
      await api.post(`/radiology-orders/${selectedOrder.id}/submit`, {
        technical_details: techForm,
        findings: reportForm.findings,
        impression: reportForm.impression,
        recommendations: reportForm.recommendations,
        is_abnormal: reportForm.is_abnormal,
        critical_finding: reportForm.critical_finding,
        notes: techForm.tech_notes,
      });
      showNotice('success', `Report & images for ${selectedOrder.study_type} submitted to requesting doctor!`);
      await fetchOrders(true);
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Submission failed');
    } finally {
      setSubmitting(false);
    }
  };

  // KPI Metrics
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

  const activeImage = orderImages[activeImgIdx] || null;
  const isSelectedCompleted = selectedOrder?.status === 'completed';

  return (
    <div className="space-y-5">
      {toast && (
        <StatusToast type={toast.type} message={toast.msg} onClose={() => setToast(null)} />
      )}

      {/* ── Page Header ─────────────────────────────────────────────────── */}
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
            onClick={() => fetchOrders(true)}
            disabled={loading}
            className="h-9 w-9 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-50 flex items-center justify-center transition shadow-2xs cursor-pointer"
            title="Refresh Worklist"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin text-blue-600' : ''}`} />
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

      {/* ── Active Patient Banner (if scanned) ─────────────────────────── */}
      {verifiedPatient && (
        <PatientIdentityBanner
          patient={{
            id: verifiedPatient.id,
            mrn: verifiedPatient.mrn || `AKEH-PAT-${verifiedPatient.id}`,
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

      {/* ── Main 2-Column Split Workspace ──────────────────────────────── */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* LEFT COLUMN (8 cols): Radiology Worklist Card */}
        <div className="xl:col-span-8 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-xs overflow-hidden">
          {/* Card Header + Filter Pills */}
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

          {/* Search Strip */}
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

          {/* Worklist Table */}
          {loading ? (
            <div className="p-10 text-center text-xs text-slate-400">Loading radiology worklist...</div>
          ) : filteredOrders.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-400">No radiology examinations matching your filter.</div>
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
                          <td className="py-3.5 pl-5 pr-2 font-bold text-slate-700 dark:text-slate-300">
                            {rowNum}
                          </td>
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
                              <div>
                                <div className="font-semibold text-slate-800 dark:text-slate-200 leading-snug">
                                  {order.study_type}
                                </div>
                                {order.scheduled_at && (
                                  <div className="text-[10px] text-indigo-600 dark:text-indigo-400">
                                    Sched: {new Date(order.scheduled_at).toLocaleDateString()} {order.imaging_room ? `· ${order.imaging_room}` : ''}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5 px-3 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            Dr. {order.doctor_name || 'Physician'}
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
                            <button
                              type="button"
                              onClick={() => selectOrderForViewer(order)}
                              className="px-3.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold transition shadow-2xs cursor-pointer"
                            >
                              View
                            </button>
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
              {selectedOrder && !isSelectedCompleted && (
                <button
                  type="button"
                  onClick={() => setShowUploadModal(true)}
                  className="px-2.5 py-1 rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Upload className="w-3 h-3" /> Upload Image
                </button>
              )}
            </div>

            <div className="p-3">
              <div className="relative bg-slate-950 rounded-xl overflow-hidden border border-slate-800">
                {/* Viewer Overlay Header */}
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

                {/* Image Display Canvas */}
                <div className="h-64 flex items-center justify-center overflow-auto px-8 pb-3 relative">
                  {loadingImages ? (
                    <div className="text-xs text-slate-400">Loading image...</div>
                  ) : !activeImage ? (
                    <div className="text-center text-slate-400 space-y-2">
                      <Scan className="w-10 h-10 mx-auto opacity-40" />
                      <p className="text-xs">No diagnostic images uploaded yet</p>
                      {selectedOrder && !isSelectedCompleted && (
                        <button
                          type="button"
                          onClick={() => setShowUploadModal(true)}
                          className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Upload className="w-3 h-3" /> Upload Scan
                        </button>
                      )}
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

                  {orderImages.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={() => setActiveImgIdx((i) => (i - 1 + orderImages.length) % orderImages.length)}
                        className="absolute left-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-slate-800/80 hover:bg-slate-700 text-white flex items-center justify-center cursor-pointer"
                        title="Previous Image"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setActiveImgIdx((i) => (i + 1) % orderImages.length)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-slate-800/80 hover:bg-slate-700 text-white flex items-center justify-center cursor-pointer"
                        title="Next Image"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>

                {/* Stored Image Strip (if any) */}
                {orderImages.length > 0 && (
                  <div className="px-3 py-2 bg-slate-900 border-t border-slate-800 flex items-center justify-between gap-2 text-[11px] text-slate-300">
                    <span className="truncate">
                      Image {activeImgIdx + 1} of {orderImages.length}: {activeImage?.view_position || activeImage?.file_name}
                    </span>
                    {!isSelectedCompleted && activeImage && (
                      <button
                        type="button"
                        onClick={() => handleDeleteImage(activeImage.id)}
                        className="text-rose-400 hover:text-rose-300 inline-flex items-center gap-1 cursor-pointer shrink-0"
                        title="Remove image"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Card 2: Radiology Report & Technician Actions */}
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
                Select a study from the Radiology Worklist to view or submit its report.
              </div>
            ) : (
              <div className="p-4 space-y-3 text-xs">
                {/* Technician Quick Workflow Strip: Verify ID · Schedule · Start Exam */}
                {!isSelectedCompleted && (
                  <div className="flex items-center gap-1.5 flex-wrap pb-2 border-b border-slate-100 dark:border-slate-800">
                    {!selectedOrder.patient_verified ? (
                      <button
                        type="button"
                        onClick={() => openVerifyModal(selectedOrder)}
                        className="px-2.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" /> Verify ID
                      </button>
                    ) : (
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 text-[11px] font-bold inline-flex items-center gap-1">
                        <ShieldCheck className="w-3.5 h-3.5" /> ID Verified
                      </span>
                    )}

                    <button
                      type="button"
                      onClick={() => openScheduleModal(selectedOrder)}
                      className="px-2.5 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Calendar className="w-3.5 h-3.5" /> Schedule
                    </button>

                    {['ordered', 'identity_verified', 'scheduled'].includes(selectedOrder.status) && (
                      <button
                        type="button"
                        onClick={() => handleStartProcedure(selectedOrder)}
                        disabled={submitting}
                        className="px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <Play className="w-3.5 h-3.5" /> Start Exam
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setShowTechParams((v) => !v)}
                      className="ml-auto px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 text-[10px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {showTechParams ? 'Hide Tech Params' : 'Tech Params'}
                    </button>
                  </div>
                )}

                {showTechParams && !isSelectedCompleted && (
                  <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700 space-y-2">
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Views</label>
                        <input
                          type="text"
                          value={techForm.views}
                          onChange={(e) => setTechForm((f) => ({ ...f, views: e.target.value }))}
                          className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">kVp</label>
                        <input
                          type="text"
                          value={techForm.kvp}
                          onChange={(e) => setTechForm((f) => ({ ...f, kvp: e.target.value }))}
                          className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 mb-0.5">mAs</label>
                        <input
                          type="text"
                          value={techForm.mas}
                          onChange={(e) => setTechForm((f) => ({ ...f, mas: e.target.value }))}
                          className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                        />
                      </div>
                    </div>
                    <input
                      type="text"
                      value={techForm.tech_notes}
                      onChange={(e) => setTechForm((f) => ({ ...f, tech_notes: e.target.value }))}
                      placeholder="Technical exam notes / patient positioning..."
                      className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px]"
                    />
                  </div>
                )}

                <div>
                  <label className="block font-bold text-slate-800 dark:text-slate-200 mb-1">
                    Findings <span className="text-rose-500">*</span>
                  </label>
                  <textarea
                    rows={4}
                    readOnly={isSelectedCompleted}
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
                    readOnly={isSelectedCompleted}
                    list="radtech-impression-presets"
                    value={reportForm.impression}
                    onChange={(e) => setReportForm((f) => ({ ...f, impression: e.target.value }))}
                    placeholder="Normal Study"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                  <datalist id="radtech-impression-presets">
                    {IMPRESSION_PRESETS.map((p) => (
                      <option key={p} value={p} />
                    ))}
                  </datalist>
                </div>

                {!isSelectedCompleted ? (
                  <>
                    <div className="flex items-center gap-4 text-[11px]">
                      <label className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={reportForm.is_abnormal}
                          onChange={(e) => setReportForm((f) => ({ ...f, is_abnormal: e.target.checked }))}
                        />
                        Abnormal Finding
                      </label>
                      <label className="flex items-center gap-1.5 font-bold text-rose-600 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={reportForm.critical_finding}
                          onChange={(e) =>
                            setReportForm((f) => ({
                              ...f,
                              critical_finding: e.target.checked,
                              is_abnormal: e.target.checked ? true : f.is_abnormal,
                            }))
                          }
                        />
                        Critical Alert
                      </label>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 pt-1">
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleSubmitOrSaveDraft('submit')}
                        className="py-2.5 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-xs inline-flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
                      >
                        <Check className="w-4 h-4" />
                        {submitting ? 'Submitting...' : 'Submit Report'}
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => handleSubmitOrSaveDraft('draft')}
                        className="py-2.5 px-3 rounded-xl bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-blue-700 dark:text-blue-300 font-bold text-xs inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Save Draft
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="pt-2 flex items-center justify-between gap-2 border-t border-slate-100 dark:border-slate-800">
                    <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Released to Dr. {selectedOrder.doctor_name}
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
                      <Download className="w-3.5 h-3.5" /> PDF Report
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Modal 1: Patient Identity Verification ─────────────────────── */}
      {verifyOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="bg-card border border-border w-full max-w-md rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-teal-600" />
                <h3 className="font-bold text-sm text-foreground">Verify Patient Identity</h3>
              </div>
              <button onClick={() => setVerifyOrder(null)} className="text-muted-foreground hover:text-foreground cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleConfirmVerify} className="p-5 space-y-4 text-xs">
              <div className="p-3.5 rounded-xl bg-secondary/50 border border-border space-y-1.5">
                <div className="font-bold text-sm text-foreground">{verifyOrder.patient_name}</div>
                <div className="font-mono text-primary font-semibold">
                  MRN: {verifyOrder.patient_mrn || `AKEH-PAT-${verifyOrder.patient_id}`}
                </div>
                <div className="text-muted-foreground">
                  DOB: {verifyOrder.patient_dob ? new Date(verifyOrder.patient_dob).toLocaleDateString() : 'N/A'} · Gender: {verifyOrder.patient_gender || 'N/A'}
                </div>
                <div className="text-muted-foreground">
                  Ordered Study: <span className="font-semibold text-foreground">{verifyOrder.study_type}</span>
                </div>
              </div>

              <div>
                <label className="block font-bold text-foreground mb-1">Verification Method</label>
                <select
                  value={verifyMethod}
                  onChange={(e) => setVerifyMethod(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                >
                  <option value="two_identifier">Two-Identifier Check (Full Name + DOB / MRN)</option>
                  <option value="qr_wristband">QR Wristband Scan Match</option>
                  <option value="mrn_dob">Hospital Card / MRN & Date of Birth</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-foreground mb-1">Verification Notes (Optional)</label>
                <textarea
                  rows={2}
                  value={verifyNotes}
                  onChange={(e) => setVerifyNotes(e.target.value)}
                  placeholder="Confirmed patient name, date of birth, and pregnancy/allergy screening..."
                  className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setVerifyOrder(null)}
                  className="px-4 py-2 rounded-xl bg-secondary text-foreground font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {submitting ? 'Verifying...' : 'Confirm Identity Match'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal 2: Schedule Examination ──────────────────────────────── */}
      {scheduleOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="bg-card border border-border w-full max-w-md rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Calendar className="w-5 h-5 text-indigo-600" />
                <h3 className="font-bold text-sm text-foreground">Schedule Imaging Examination</h3>
              </div>
              <button onClick={() => setScheduleOrder(null)} className="text-muted-foreground hover:text-foreground cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveSchedule} className="p-5 space-y-4 text-xs">
              <div className="p-3 rounded-xl bg-secondary/40 border border-border">
                <div className="font-bold text-foreground">{scheduleOrder.study_type}</div>
                <div className="text-muted-foreground">Patient: {scheduleOrder.patient_name}</div>
              </div>

              <div>
                <label className="block font-bold text-foreground mb-1">Scheduled Date & Time *</label>
                <input
                  type="datetime-local"
                  required
                  value={scheduleForm.scheduled_at}
                  onChange={(e) => setScheduleForm((f) => ({ ...f, scheduled_at: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-foreground mb-1">Imaging Modality</label>
                  <select
                    value={scheduleForm.modality}
                    onChange={(e) => setScheduleForm((f) => ({ ...f, modality: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                  >
                    <option value="X-Ray">X-Ray</option>
                    <option value="Ultrasound">Ultrasound</option>
                    <option value="CT">CT Scan</option>
                    <option value="MRI">MRI</option>
                    <option value="Fluoroscopy">Fluoroscopy</option>
                    <option value="Mammography">Mammography</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-foreground mb-1">Imaging Room</label>
                  <select
                    value={scheduleForm.imaging_room}
                    onChange={(e) => setScheduleForm((f) => ({ ...f, imaging_room: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                  >
                    {IMAGING_ROOMS.map((room) => (
                      <option key={room} value={room}>{room}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-foreground mb-1">Patient Preparation / Scheduling Notes</label>
                <textarea
                  rows={2}
                  value={scheduleForm.scheduling_notes}
                  onChange={(e) => setScheduleForm((f) => ({ ...f, scheduling_notes: e.target.value }))}
                  placeholder="e.g. Fasting 6 hours prior to abdominal ultrasound..."
                  className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setScheduleOrder(null)}
                  className="px-4 py-2 rounded-xl bg-secondary text-foreground font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold cursor-pointer disabled:opacity-50"
                >
                  {submitting ? 'Saving...' : 'Save Schedule'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal 3: Upload Diagnostic Image ───────────────────────────── */}
      {showUploadModal && selectedOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-xs">
          <div className="bg-card border border-border w-full max-w-md rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Upload className="w-5 h-5 text-blue-600" />
                <h3 className="font-bold text-sm text-foreground">Upload Diagnostic Image</h3>
              </div>
              <button onClick={() => setShowUploadModal(false)} className="text-muted-foreground hover:text-foreground cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleUploadImage} className="p-5 space-y-4 text-xs">
              <label className="flex flex-col items-center justify-center p-5 border-2 border-dashed border-border rounded-xl hover:border-blue-500 transition cursor-pointer bg-background">
                <Upload className="w-7 h-7 text-muted-foreground mb-1.5" />
                <span className="font-bold text-primary">
                  {uploadFile ? uploadFile.name : 'Choose X-Ray / Ultrasound / CT / MRI image'}
                </span>
                <span className="text-[10px] text-muted-foreground mt-0.5">PNG, JPG, WebP, BMP, or DICOM (.dcm) up to 15 MB</span>
                <input
                  type="file"
                  className="sr-only"
                  accept="image/*,.dcm,.dicom"
                  onChange={handleFileSelect}
                />
              </label>

              {uploadPreview && (
                <div className="bg-black rounded-xl p-2 flex justify-center">
                  <img src={uploadPreview} alt="Preview" className="max-h-40 object-contain rounded" />
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-foreground mb-1">View / Projection</label>
                  <input
                    type="text"
                    value={uploadViewPosition}
                    onChange={(e) => setUploadViewPosition(e.target.value)}
                    placeholder="e.g. PA, Lateral, Axial"
                    className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-foreground mb-1">Image Notes</label>
                  <input
                    type="text"
                    value={uploadNotes}
                    onChange={(e) => setUploadNotes(e.target.value)}
                    placeholder="Optional annotation"
                    className="w-full px-3 py-2 rounded-xl border border-border bg-background text-foreground"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowUploadModal(false)}
                  className="px-4 py-2 rounded-xl bg-secondary text-foreground font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!uploadFile || uploadingImage}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold cursor-pointer"
                >
                  {uploadingImage ? 'Uploading...' : 'Store Image'}
                </button>
              </div>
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

export default RadiologyTechDashboard;
