/**
 * Global Navigation Component
 * Alem Ketema Enat Hospital Management System
 *
 * Single reusable global navigation component, fully controlled by user role and screen size.
 *
 * Responsibilities:
 * - Desktop: Collapsible left sidebar with role-filtered links, workload badges, and collapse toggle.
 * - Universal: Responsive top bar with hospital branding, duty status, notifications, and profile menu.
 * - Mobile: Slide-over navigation drawer with complete module hierarchy, duty toggle, and logout.
 */

import React, { useState, useEffect } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { useRoleAccess } from '../../hooks/useRoleAccess';
import { useTheme } from '../../contexts/ThemeContext';
import { useToast } from '../../contexts/ToastContext';
import { getDashboardRouteForRole } from '../../utils/roleRoutes';
import CriticalAlertChimeModal from '../CriticalAlertChimeModal';
import ProfileAvatar from '../ProfileAvatar';
import HospitalLogo from '../HospitalLogo';
import { SuperAdminSidebar } from './SuperAdminSidebar';
import { MedicalDirectorSidebar } from './MedicalDirectorSidebar';
import api from '../../services/api';
import { getHospitalSocket } from '../../services/socket';
import { getUserDisplayName, getUserInitials } from '../../utils/format';
import {
  Home, Users, User, Stethoscope, Calendar, Clock, LogOut, Menu, X,
  Activity, Pill, FlaskConical, Bed, FileText, Shield, ShieldCheck,
  BarChart2, CreditCard, Settings, Bell,
  Palette, Sun, Moon,
  UserCheck, Building2, Receipt, Package, Scan,
  ChevronLeft, ChevronRight, ChevronDown, Lock, ArrowLeftRight,
  Baby, GraduationCap, BookOpen, Landmark, History, ClipboardList, Upload, Siren, CalendarCheck2
} from 'lucide-react';

export interface NavItem {
  id: string;
  name: string;
  href: string;
  icon: React.ElementType;
  group: 'Daily Workbench' | 'Records & Schedule' | 'Duty & Account' | string;
  permission?: string;
  translationKey: string;
  children?: NavItem[];
}

interface Notification {
  id: number;
  user_id?: number;
  patient_id?: number;
  title: string;
  message: string;
  type: string;
  is_read: boolean;
  created_at: string;
}

export interface GlobalNavigationProps {
  children?: React.ReactNode;
}

export const GlobalNavigation: React.FC<GlobalNavigationProps> = ({ children }) => {
  const { user, logout } = useAuth();
  const { showToast } = useToast();
  const { isDark, setIsDark } = useTheme();
  const { can } = useRoleAccess();
  const location = useLocation();
  const navigate = useNavigate();

  // Navigation UI States
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const [expandedMenus, setExpandedMenus] = useState<Record<string, boolean>>({
    institutional_affairs: location.pathname.startsWith('/board')
  });
  const [notifOpen, setNotifOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [currentDate, setCurrentDate] = useState<Date>(() => new Date());

  // Notifications State
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const seenNotifIdsRef = React.useRef<Set<number>>(new Set());
  const locallyReadIdsRef = React.useRef<Set<number>>(new Set());
  const unreadCount = notifications.filter((n: Notification) => !n.is_read).length;

  useEffect(() => {
    locallyReadIdsRef.current.clear();
  }, [user?.id]);

  useEffect(() => {
    notifications.forEach((n) => {
      if (n?.id) seenNotifIdsRef.current.add(n.id);
    });
  }, [notifications]);

  // Live Workload State
  const [workloadCounts, setWorkloadCounts] = useState({
    triage: 0,
    doctorQueue: 0,
    labPending: 0,
    radiologyPending: 0,
    pharmacyPending: 0,
    cashierPending: 0,
    activeAdmissions: 0
  });

  // Close mobile drawer on route change & auto-expand active submenu parent
  useEffect(() => {
    setSidebarOpen(false);
    if (location.pathname.startsWith('/board')) {
      setExpandedMenus(prev => (prev.institutional_affairs ? prev : { ...prev, institutional_affairs: true }));
    }
  }, [location.pathname]);

  // Poll notifications & workload metrics
  useEffect(() => {
    fetchNotifications();
    fetchWorkloadMetrics();
    const interval = setInterval(() => {
      setCurrentDate(new Date());
      fetchNotifications();
      fetchWorkloadMetrics();
    }, 60000);
    return () => clearInterval(interval);
  }, [user]);

  // Real-time Socket.IO subscription for live bell notifications & queue counts
  useEffect(() => {
    if (!user) return;
    let socket: ReturnType<typeof getHospitalSocket> | null = null;
    try {
      socket = getHospitalSocket(user);
    } catch {
      return;
    }
    if (!socket || typeof socket.on !== 'function') return;

    const handleNewNotification = (payload: any) => {
      const incoming = payload?.notification as Notification | undefined;
      if (incoming && incoming.id) {
        if (incoming.user_id && Number(incoming.user_id) !== Number(user.id)) {
          return;
        }
        const normalizedIncoming = locallyReadIdsRef.current.has(Number(incoming.id))
          ? { ...incoming, is_read: true }
          : incoming;
        const isFirstSeen = !seenNotifIdsRef.current.has(normalizedIncoming.id);
        seenNotifIdsRef.current.add(normalizedIncoming.id);
        setNotifications(prev => {
          if (prev.some(n => n.id === normalizedIncoming.id)) return prev;
          return [normalizedIncoming, ...prev];
        });
        if (isFirstSeen && !normalizedIncoming.is_read) {
          const toastKind = normalizedIncoming.type === 'alert' ? 'warning' : 'info';
          showToast(toastKind, `${normalizedIncoming.title}: ${normalizedIncoming.message}`, 6000);
        }
      } else {
        fetchNotifications();
      }
      fetchWorkloadMetrics();
    };

    const handleQueueOrAssignment = (payload: any) => {
      if (
        payload?.doctor_user_id &&
        Number(payload.doctor_user_id) !== Number(user.id) &&
        user.role === 'doctor'
      ) {
        return;
      }
      fetchNotifications();
      fetchWorkloadMetrics();
    };

    const handleBroadcastRefresh = () => {
      fetchNotifications();
      fetchWorkloadMetrics();
    };

    socket.on('notification:new', handleNewNotification);
    socket.on('patient:assigned', handleQueueOrAssignment);
    socket.on('lab-result-ready', handleQueueOrAssignment);
    socket.on('opd-queue-update', handleQueueOrAssignment);
    socket.on('new-lab-order', handleBroadcastRefresh);
    socket.on('new-radiology-order', handleBroadcastRefresh);
    socket.on('radiology-submitted', handleBroadcastRefresh);
    socket.on('radiology-report-ready', handleBroadcastRefresh);
    socket.on('new-prescription-order', handleBroadcastRefresh);
    socket.on('emergency:alert', handleBroadcastRefresh);
    socket.on('opd-referral-created', handleBroadcastRefresh);
    socket.on('encounter:status_changed', handleBroadcastRefresh);

    return () => {
      socket?.off('notification:new', handleNewNotification);
      socket?.off('patient:assigned', handleQueueOrAssignment);
      socket?.off('lab-result-ready', handleQueueOrAssignment);
      socket?.off('opd-queue-update', handleQueueOrAssignment);
      socket?.off('new-lab-order', handleBroadcastRefresh);
      socket?.off('new-radiology-order', handleBroadcastRefresh);
      socket?.off('radiology-submitted', handleBroadcastRefresh);
      socket?.off('radiology-report-ready', handleBroadcastRefresh);
      socket?.off('new-prescription-order', handleBroadcastRefresh);
      socket?.off('emergency:alert', handleBroadcastRefresh);
      socket?.off('opd-referral-created', handleBroadcastRefresh);
      socket?.off('encounter:status_changed', handleBroadcastRefresh);
    };
  }, [user]);

  // Click outside listener for popovers
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target || typeof target.closest !== 'function') return;
      if (!target.closest('[data-notif-panel]')) setNotifOpen(false);
      if (!target.closest('[data-profile-panel]')) setProfileOpen(false);
    };
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  const fetchNotifications = async () => {
    try {
      const res = await api.get('/notifications');
      const list = (res.data.data.notifications || []).map((item: Notification) =>
        locallyReadIdsRef.current.has(Number(item.id))
          ? { ...item, is_read: true }
          : item
      );
      setNotifications(list);
    } catch {
      // offline or unauthenticated fallback
    }
  };

  const fetchWorkloadMetrics = async () => {
    if (!user) return;
    try {
      const workloadRes = await api.get('/workload/summary');
      const w = workloadRes.data?.data?.counts || {};
      setWorkloadCounts({
        triage: Number(w.triage || 0),
        doctorQueue: Number(w.doctorQueue || 0),
        labPending: Number(w.labPending || 0),
        radiologyPending: Number(w.radiologyPending || 0),
        pharmacyPending: Number(w.pharmacyPending || 0),
        cashierPending: Number(w.cashierPending || 0),
        activeAdmissions: Number(w.activeAdmissions || 0)
      });
    } catch {
      // workload metrics offline fallback
    }
  };

  const markAllRead = async () => {
    try {
      notifications.forEach(n => {
        if (n?.id != null) locallyReadIdsRef.current.add(Number(n.id));
      });
      setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
      await api.put('/notifications/read-all');
    } catch (e) {
      console.error(e);
    }
  };

  const formatNotificationTitle = (n: Notification): string => {
    if (n.title === 'ABNORMAL Lab Result Available') return 'Abnormal Lab Result';
    if (n.title === 'Lab Result Available') return 'Lab Result Ready';
    return n.title;
  };

  const formatNotificationSummary = (n: Notification): string => {
    const msg = (n.message || '').trim();
    const legacyMatch = msg.match(/(?:result recorded for|Lab result for)\s+(.+?)\s*\(Patient:\s*([^)]+)\)/i);
    if (legacyMatch) {
      return `${legacyMatch[1].trim()} — ${legacyMatch[2].trim()}`;
    }
    return msg;
  };

  const getNotificationRoute = (n: Notification): string | null => {
    const role = user?.role;
    const titleLower = String(n.title || '').toLowerCase();
    const messageLower = String(n.message || '').toLowerCase();
    const combined = `${titleLower} ${messageLower}`;

    if (combined.includes('follow-up') || combined.includes('follow up')) {
      return '/follow-ups';
    }

    if (role === 'nurse') {
      if (combined.includes('emergency') || combined.includes('resuscitation')) {
        return '/emergency';
      }
      if (n.type === 'admission' || n.type === 'discharge' || combined.includes('admission') || combined.includes('discharge')) {
        return '/admissions';
      }
      return '/vitals';
    }

    if (role === 'opd_coordinator') {
      if (n.type === 'alert' || combined.includes('emergency') || combined.includes('critical')) {
        return '/opd/smart-queue';
      }
      return '/opd/assignment';
    }

    if (role === 'lab_technician') {
      if (combined.includes('radiology') || combined.includes('scan') || combined.includes('x-ray') || combined.includes('ultrasound')) {
        return '/radiology';
      }
      return '/lab-tests';
    }

    if (role === 'radiology_technician') {
      return '/radiology-technician';
    }

    if (role === 'pharmacist') {
      if (combined.includes('stock') || combined.includes('inventory') || combined.includes('batch')) {
        return '/inventory';
      }
      return '/prescriptions';
    }

    if (role === 'cashier') {
      return '/cashier-workflow';
    }

    if (role === 'receptionist') {
      if (n.type === 'appointment') return '/appointments';
      return '/reception-workflow';
    }

    switch (n.type) {
      case 'lab_result':
        if (combined.includes('radiology')) {
          return '/radiology';
        }
        return n.patient_id
          ? `/lab-tests?patient_id=${n.patient_id}&open_result=1`
          : '/lab-tests';
      case 'appointment':
        return '/appointments';
      case 'prescription':
        return '/prescriptions';
      case 'payment':
        return '/payments';
      case 'admission':
      case 'discharge':
        return '/admissions';
      case 'system':
      case 'alert':
        if (role === 'doctor') {
          return n.patient_id
            ? `/consultation?patient_id=${n.patient_id}`
            : '/consultation';
        }
        if (role === 'hospital_manager' || role === 'admin' || role === 'super_admin') {
          return '/opd/smart-queue';
        }
        return null;
      default:
        return null;
    }
  };

  const handleNotificationClick = async (n: Notification) => {
    if (n?.id != null) {
      locallyReadIdsRef.current.add(Number(n.id));
    }
    if (!n.is_read) {
      setNotifications(prev => prev.map(item => (Number(item.id) === Number(n.id) ? { ...item, is_read: true } : item)));
    }
    setNotifOpen(false);
    if (!n.is_read && n?.id != null) {
      await api.put(`/notifications/${n.id}/read`).catch(() => {});
    }
    const target = getNotificationRoute(n);
    if (target) {
      navigate(target);
    }
  };

  const formatRoleName = (role?: string) => {
    if (!role) return '';
    if (role === 'hospital_manager') return 'Medical Director';
    if (role === 'opd_coordinator') return 'OPD Coordinator';
    if (role === 'super_admin') return 'Super Admin';
    if (role === 'doctor') return 'Doctor';
    if (role === 'nurse') return 'Nurse';
    if (role === 'admission_officer') return 'Admission Officer';
    if (role === 'pharmacist') return 'Pharmacist';
    if (role === 'lab_technician') return 'Lab Technician';
    if (role === 'radiology_technician') return 'Radiology Technician';
    if (role === 'cashier') return 'Cashier';
    if (role === 'receptionist') return 'Receptionist';
    return role.replace(/_/g, ' ');
  };

  const allBoardItems: NavItem[] = [
    { id: 'board_birth_certs', name: 'Birth Records & Certs', href: '/board/birth-certificates', icon: Baby, group: 'Duty & Account', translationKey: 'nav.birth_certs' },
    { id: 'board_death_certs', name: 'Death Records & Certs', href: '/board/death-certificates', icon: FileText, group: 'Duty & Account', translationKey: 'nav.death_certs' },
    { id: 'board_scholarships', name: 'Medical Scholarships', href: '/board/scholarships', icon: GraduationCap, group: 'Duty & Account', translationKey: 'nav.scholarships' },
    { id: 'board_specializations', name: 'Clinical Specializations', href: '/board/specializations', icon: Stethoscope, group: 'Duty & Account', translationKey: 'nav.specializations' },
    { id: 'board_training', name: 'Training & Development', href: '/board/training', icon: BookOpen, group: 'Duty & Account', translationKey: 'nav.training' },
    { id: 'board_members', name: 'Hospital Board Members', href: '/board/members', icon: Users, group: 'Duty & Account', translationKey: 'nav.board_members' },
    { id: 'board_meetings', name: 'Board Governance Meetings', href: '/board/meetings', icon: Calendar, group: 'Duty & Account', translationKey: 'nav.board_meetings' },
    { id: 'board_reports', name: 'Executive Board Reports', href: '/board/reports', icon: BarChart2, group: 'Duty & Account', translationKey: 'nav.board_reports' }
  ];

  const INSTITUTIONAL_AFFAIRS_ITEM: NavItem = {
    id: 'institutional_affairs',
    name: 'Institutional Affairs',
    href: '/board',
    icon: Landmark,
    group: 'Duty & Account',
    translationKey: 'nav.institutional_affairs',
    children: allBoardItems
  };

  const allUserMgmtItems: NavItem[] = [
    { id: 'user_management', name: 'Staff Management', href: '/admin/users', icon: Users, group: 'Records & Schedule', permission: 'admin:users', translationKey: 'nav.users' },
    { id: 'role_descriptions', name: 'Staff Roles & Access', href: '/admin/roles', icon: ShieldCheck, group: 'Records & Schedule', permission: 'admin:users', translationKey: 'nav.roles' }
  ];

  const getNavigationByRole = (role: string): NavItem[] => {
    switch (role) {
      case 'receptionist':
        return [
          { id: 'reception_dashboard', name: 'Dashboard', href: '/reception', icon: Home, group: 'Daily Workbench', translationKey: 'nav.dashboard' },
          { id: 'reception_workflow', name: 'Patient Intake', href: '/reception-workflow', icon: UserCheck, group: 'Daily Workbench', translationKey: 'nav.reception' },
          { id: 'emergency_dept', name: 'Emergency Dept', href: '/emergency', icon: Siren, group: 'Daily Workbench', translationKey: 'nav.emergency' },
          { id: 'patients', name: 'Patient Directory', href: '/patients', icon: Users, group: 'Records & Schedule', permission: 'patients:view', translationKey: 'nav.patients' },
          { id: 'visit_history', name: 'Visit History', href: '/visit-history', icon: History, group: 'Records & Schedule', permission: 'visit_history:view', translationKey: 'nav.visit_history' },
          { id: 'appointments', name: 'Appointments', href: '/appointments', icon: Calendar, group: 'Records & Schedule', permission: 'appointments:view', translationKey: 'nav.appointments' },
          { id: 'follow_ups', name: 'Follow-Ups', href: '/follow-ups', icon: CalendarCheck2, group: 'Records & Schedule', translationKey: 'nav.follow_ups' }
        ];

      case 'nurse':
        return [
          { id: 'nurse_dashboard', name: 'Dashboard', href: '/nurse', icon: Home, group: 'Daily Workbench', translationKey: 'nav.dashboard' },
          { id: 'emergency_dept', name: 'Emergency Dept', href: '/emergency', icon: Siren, group: 'Daily Workbench', translationKey: 'nav.emergency' },
          { id: 'vitals', name: 'Vital Signs & Triage', href: '/vitals', icon: Activity, group: 'Daily Workbench', permission: 'vitals:view', translationKey: 'nav.vitals' },
          { id: 'admissions', name: 'Inpatient Admissions', href: '/admissions', icon: Bed, group: 'Daily Workbench', permission: 'admissions:view', translationKey: 'nav.admissions' },
          { id: 'follow_ups', name: 'Follow-Ups', href: '/follow-ups', icon: CalendarCheck2, group: 'Records & Schedule', translationKey: 'nav.follow_ups' },
          { id: 'shifts', name: 'Staff Shifts & Roster', href: '/shifts', icon: Clock, group: 'Duty & Account', translationKey: 'nav.shifts' }
        ];

      case 'doctor':
        return [
          { id: 'doctor_dashboard', name: 'Dashboard', href: '/doctor', icon: Home, group: 'Daily Workbench', translationKey: 'nav.dashboard' },
          { id: 'emergency_dept', name: 'Emergency Dept', href: '/emergency', icon: Siren, group: 'Daily Workbench', translationKey: 'nav.emergency' },
          { id: 'consultation', name: 'Clinical Consultations', href: '/consultation', icon: Stethoscope, group: 'Daily Workbench', translationKey: 'nav.consultations' },
          { id: 'prescriptions', name: 'Prescriptions', href: '/prescriptions', icon: Pill, group: 'Records & Schedule', permission: 'prescriptions:view', translationKey: 'nav.prescriptions' },
          { id: 'lab_tests', name: 'Laboratory Orders', href: '/lab-tests', icon: FlaskConical, group: 'Records & Schedule', permission: 'lab_tests:view', translationKey: 'nav.lab_tests' },
          { id: 'radiology', name: 'Radiology & Imaging', href: '/radiology', icon: Scan, group: 'Records & Schedule', permission: 'radiology:view', translationKey: 'nav.radiology' },
          { id: 'admissions', name: 'Admissions', href: '/admissions', icon: Bed, group: 'Records & Schedule', permission: 'admissions:view', translationKey: 'nav.admissions' },
          { id: 'appointments', name: 'Appointments', href: '/appointments', icon: Calendar, group: 'Records & Schedule', permission: 'appointments:view', translationKey: 'nav.appointments' },
          { id: 'follow_ups', name: 'Follow-Ups', href: '/follow-ups', icon: CalendarCheck2, group: 'Records & Schedule', translationKey: 'nav.follow_ups' },
          { id: 'shifts', name: 'Staff Shifts & Roster', href: '/shifts', icon: Clock, group: 'Duty & Account', translationKey: 'nav.shifts' }
        ];

      case 'lab_technician':
        return [
          { id: 'lab_dashboard', name: 'Dashboard', href: '/lab-dashboard', icon: Home, group: 'Daily Workbench', translationKey: 'nav.dashboard' },
          { id: 'emergency_dept', name: 'Emergency Dept', href: '/emergency', icon: Siren, group: 'Daily Workbench', translationKey: 'nav.emergency' },
          { id: 'lab_requests', name: 'Test Requests', href: '/lab/requests', icon: FlaskConical, group: 'Daily Workbench', permission: 'lab_tests:view', translationKey: 'nav.lab_requests' },
          { id: 'lab_processing', name: 'Sample Processing', href: '/lab/processing', icon: ClipboardList, group: 'Daily Workbench', permission: 'lab_tests:view', translationKey: 'nav.lab_processing' },
          { id: 'lab_entry', name: 'Results Entry', href: '/lab/entry', icon: FileText, group: 'Daily Workbench', permission: 'lab_tests:view', translationKey: 'nav.lab_entry' },
          { id: 'lab_history', name: 'Results History', href: '/lab/history', icon: History, group: 'Records & Schedule', permission: 'lab_tests:view', translationKey: 'nav.lab_history' },
          { id: 'lab_reports', name: 'Lab Reports', href: '/lab/reports', icon: BarChart2, group: 'Records & Schedule', permission: 'lab_tests:view', translationKey: 'nav.lab_reports' },
          { id: 'shifts', name: 'Staff Shifts & Roster', href: '/shifts', icon: Clock, group: 'Duty & Account', translationKey: 'nav.shifts' }
        ];

      case 'radiology_technician':
        return [
          { id: 'radtech_dashboard', name: 'Dashboard', href: '/radiology-technician', icon: Home, group: 'Daily Workbench', translationKey: 'nav.dashboard' },
          { id: 'emergency_dept', name: 'Emergency Dept', href: '/emergency', icon: Siren, group: 'Daily Workbench', translationKey: 'nav.emergency' },
          { id: 'radtech_requests', name: 'Imaging Requests', href: '/radiology/requests', icon: ClipboardList, group: 'Daily Workbench', translationKey: 'nav.radiology_requests' },
          { id: 'radtech_worklist', name: 'Imaging Worklist', href: '/radiology/worklist', icon: Scan, group: 'Daily Workbench', translationKey: 'nav.radiology_worklist' },
          { id: 'radtech_scheduling', name: 'Appointments & Scheduling', href: '/radiology/scheduling', icon: Calendar, group: 'Daily Workbench', translationKey: 'nav.radiology_scheduling' },
          { id: 'radtech_uploads', name: 'Imaging Uploads', href: '/radiology/uploads', icon: Upload, group: 'Records & Schedule', translationKey: 'nav.radiology_uploads' },
          { id: 'radtech_history', name: 'Imaging History', href: '/radiology/history', icon: History, group: 'Records & Schedule', translationKey: 'nav.radiology_history' },
          { id: 'shifts', name: 'Staff Shifts & Roster', href: '/shifts', icon: Clock, group: 'Duty & Account', translationKey: 'nav.shifts' }
        ];

      case 'pharmacist':
        return [
          { id: 'pharmacy_dashboard', name: 'Dashboard', href: '/pharmacy', icon: Home, group: 'Daily Workbench', translationKey: 'nav.dashboard' },
          { id: 'emergency_dept', name: 'Emergency Dept', href: '/emergency', icon: Siren, group: 'Daily Workbench', translationKey: 'nav.emergency' },
          { id: 'prescriptions', name: 'Prescriptions', href: '/prescriptions', icon: Pill, group: 'Records & Schedule', permission: 'prescriptions:view', translationKey: 'nav.prescriptions' },
          { id: 'medicines', name: 'Pharmaceutical Catalog', href: '/medicines', icon: Pill, group: 'Records & Schedule', permission: 'medicines:view', translationKey: 'nav.medicines' },
          { id: 'inventory', name: 'Stock & Inventory', href: '/inventory', icon: Package, group: 'Records & Schedule', permission: 'inventory:view', translationKey: 'nav.inventory' },
          { id: 'shifts', name: 'Staff Shifts & Roster', href: '/shifts', icon: Clock, group: 'Duty & Account', translationKey: 'nav.shifts' }
        ];

      case 'cashier':
        return [
          { id: 'cashier_dashboard', name: 'Dashboard', href: '/cashier', icon: Home, group: 'Daily Workbench', translationKey: 'nav.dashboard' },
          { id: 'emergency_dept', name: 'Emergency Dept', href: '/emergency', icon: Siren, group: 'Daily Workbench', translationKey: 'nav.emergency' },
          { id: 'cashier_pos', name: 'Cashier POS & Register', href: '/cashier-workflow', icon: Receipt, group: 'Daily Workbench', translationKey: 'nav.cashier' },
          { id: 'invoices', name: 'Patient Invoices', href: '/invoices', icon: FileText, group: 'Records & Schedule', permission: 'invoices:view', translationKey: 'nav.invoices' },
          { id: 'payments', name: 'Payment Transactions', href: '/payments', icon: CreditCard, group: 'Records & Schedule', permission: 'payments:view', translationKey: 'nav.payments' },
          { id: 'finance_reports', name: 'Financial Reports', href: '/finance-reports', icon: BarChart2, group: 'Duty & Account', permission: 'finance_reports:view', translationKey: 'nav.finance_reports' }
        ];

      case 'opd_coordinator':
        return [
          { id: 'opd_dashboard', name: 'Dashboard', href: '/opd-dashboard', icon: Home, group: 'Daily Workbench', permission: 'opd_coordinator:view', translationKey: 'nav.opd_dashboard' },
          { id: 'opd_smart_queue', name: 'Patient Queue', href: '/opd/smart-queue', icon: Users, group: 'Daily Workbench', permission: 'opd_coordinator:view', translationKey: 'nav.queue_management' },
          { id: 'opd_assignment_queue', name: 'Patient Transfers', href: '/opd/assignment', icon: ArrowLeftRight, group: 'Daily Workbench', permission: 'opd_coordinator:assign', translationKey: 'nav.opd_coordinator' },
          { id: 'opd_reports', name: 'Reports', href: '/opd/reports', icon: BarChart2, group: 'Records & Schedule', permission: 'opd_coordinator:view', translationKey: 'nav.reports' },
          { id: 'follow_ups', name: 'Follow-Ups', href: '/follow-ups', icon: CalendarCheck2, group: 'Records & Schedule', translationKey: 'nav.follow_ups' },
          { id: 'shifts', name: 'Staff Shifts & Roster', href: '/shifts', icon: Clock, group: 'Duty & Account', translationKey: 'nav.shifts' }
        ];

      case 'hospital_manager':
        return [
          { id: 'dashboard', name: 'Dashboard', href: '/dashboard', icon: Home, group: 'Daily Workbench', translationKey: 'nav.dashboard' },
          { id: 'shifts', name: 'Staff Shifts & Rosters', href: '/shifts', icon: Clock, group: 'Records & Schedule', translationKey: 'nav.shifts' },
          { id: 'departments_admin', name: 'Hospital Departments', href: '/departments-admin', icon: Building2, group: 'Records & Schedule', permission: 'admin:departments', translationKey: 'nav.departments' },
          { id: 'admissions', name: 'Inpatient Admissions', href: '/admissions', icon: Bed, group: 'Records & Schedule', permission: 'admissions:view', translationKey: 'nav.admissions' },
          { id: 'beds', name: 'Ward & Bed Management', href: '/beds', icon: Bed, group: 'Records & Schedule', permission: 'beds:view', translationKey: 'nav.beds' },
          INSTITUTIONAL_AFFAIRS_ITEM,
          { id: 'reports', name: 'Operational Analytics', href: '/reports', icon: BarChart2, group: 'Duty & Account', permission: 'reports:view', translationKey: 'nav.reports' },
          { id: 'finance_reports', name: 'Financial Reports', href: '/finance-reports', icon: BarChart2, group: 'Duty & Account', permission: 'finance_reports:view', translationKey: 'nav.finance_reports' }
        ];

      case 'super_admin':
        return [
          { id: 'dashboard', name: 'Dashboard', href: '/dashboard', icon: Home, group: 'Daily Workbench', translationKey: 'nav.dashboard' },
          ...allUserMgmtItems,
          { id: 'shifts', name: 'Staff Shifts & Rosters', href: '/shifts', icon: Clock, group: 'Records & Schedule', translationKey: 'nav.shifts' },
          { id: 'departments_admin', name: 'Hospital Departments', href: '/departments-admin', icon: Building2, group: 'Records & Schedule', permission: 'admin:departments', translationKey: 'nav.departments' },
          { id: 'services_admin', name: 'Clinical Services', href: '/services-admin', icon: Package, group: 'Records & Schedule', permission: 'admin:departments', translationKey: 'nav.services' },
          INSTITUTIONAL_AFFAIRS_ITEM,
          { id: 'audit', name: 'Audit Trail & Security', href: '/audit', icon: Shield, group: 'Duty & Account', permission: 'audit:view', translationKey: 'nav.audit' },
          { id: 'reports', name: 'Operational Analytics', href: '/reports', icon: BarChart2, group: 'Duty & Account', permission: 'reports:view', translationKey: 'nav.reports' },
          { id: 'finance_reports', name: 'Financial Reports', href: '/finance-reports', icon: BarChart2, group: 'Duty & Account', permission: 'finance_reports:view', translationKey: 'nav.finance_reports' }
        ];

      default:
        return [];
    }
  };

  const getWorkloadBadge = (itemId: string, href: string): number | null => {
    const role = user?.role || '';
    if (role === 'nurse' && (itemId === 'nurse_dashboard' || href === '/nurse')) {
      return workloadCounts.triage > 0 ? workloadCounts.triage : null;
    }
    if (role === 'doctor' && (itemId === 'consultation' || href === '/consultation')) {
      return workloadCounts.doctorQueue > 0 ? workloadCounts.doctorQueue : null;
    }
    if (role === 'lab_technician' && (itemId === 'lab_dashboard' || href === '/lab-dashboard')) {
      return workloadCounts.labPending > 0 ? workloadCounts.labPending : null;
    }
    if (role === 'radiology_technician' && (itemId === 'radtech_requests' || itemId === 'radtech_dashboard')) {
      return workloadCounts.radiologyPending > 0 ? workloadCounts.radiologyPending : null;
    }
    if (role === 'pharmacist' && (itemId === 'pharmacy_dashboard' || href === '/pharmacy')) {
      return workloadCounts.pharmacyPending > 0 ? workloadCounts.pharmacyPending : null;
    }
    if (role === 'cashier' && (itemId === 'cashier_pos' || href === '/cashier-workflow')) {
      return workloadCounts.cashierPending > 0 ? workloadCounts.cashierPending : null;
    }
    return null;
  };

  const navItems = getNavigationByRole(user?.role || '').filter(item => {
    if (!item.permission) return true;
    return can(item.permission);
  });

  const isCollapsed = sidebarCollapsed && !sidebarHovered;

  const isPathActive = (pathname: string, href: string) =>
    pathname === href || (href !== '/' && pathname.startsWith(`${href}/`));

  const renderNavLinks = (isDrawer = false) => {
    if (user?.role === 'super_admin') {
      return (
        <SuperAdminSidebar
          isCollapsed={isCollapsed}
          isDrawer={isDrawer}
          onNavigate={() => setSidebarOpen(false)}
          onLogout={() => { logout(); navigate('/login'); }}
        />
      );
    }
    if (user?.role === 'hospital_manager') {
      return (
        <MedicalDirectorSidebar
          isCollapsed={isCollapsed}
          isDrawer={isDrawer}
          onNavigate={() => setSidebarOpen(false)}
          onLogout={() => { logout(); navigate('/login'); }}
        />
      );
    }
    let lastGroup = '';

    return (
      <nav className="p-3 space-y-1">
        {navItems.map((item, idx) => {
          const Icon = item.icon;
          const hasChildren = !!(item.children && item.children.length > 0);
          const showGroupHeader =
            (!isCollapsed || isDrawer) &&
            item.group !== lastGroup &&
            (idx > 0 || item.group !== 'Daily Workbench');
          lastGroup = item.group;

          const groupDivider = showGroupHeader ? (
            <div className="pt-3 pb-1.5 px-3">
              <div className="h-px mb-2.5" style={{ backgroundColor: 'var(--sidebar-border)' }} />
              <span
                className="text-[10px] font-bold uppercase tracking-wider"
                style={{ color: 'var(--sidebar-fg-muted)' }}
              >
                {item.group}
              </span>
            </div>
          ) : null;

          if (hasChildren && item.children) {
            const visibleChildren = item.children.filter(child => !child.permission || can(child.permission));
            if (visibleChildren.length === 0) return null;

            const hasActiveChild = visibleChildren.some(
              child => isPathActive(location.pathname, child.href)
            );
            const isExpanded = !!expandedMenus[item.id];

            return (
              <React.Fragment key={item.id}>
                {groupDivider}
                <div className="relative group">
                  <button
                    type="button"
                    onClick={() => setExpandedMenus(prev => ({ ...prev, [item.id]: !prev[item.id] }))}
                    aria-expanded={isExpanded}
                    style={{
                      backgroundColor: hasActiveChild ? 'rgba(255, 255, 255, 0.22)' : undefined,
                      color: hasActiveChild ? 'var(--sidebar-active-fg)' : 'var(--sidebar-fg-muted)',
                    }}
                    className={`relative w-full flex items-center gap-3 px-3 py-2.5 rounded-xl font-semibold text-xs transition-all cursor-pointer hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--sidebar-fg)] ${
                      hasActiveChild ? 'font-bold shadow-sm ring-1 ring-teal-300/35' : ''
                    }`}
                    title={isCollapsed && !isDrawer ? item.name : undefined}
                  >
                    {hasActiveChild && (
                      <span className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full bg-teal-300 dark:bg-teal-400 shadow-[0_0_8px_rgba(45,212,191,0.5)]" />
                    )}
                    <Icon className={`w-4 h-4 shrink-0 transition-transform group-hover:scale-105 ${hasActiveChild ? 'text-teal-200 dark:text-teal-300' : ''}`} />
                    {(!isCollapsed || isDrawer) && (
                      <>
                        <span className="truncate flex-1 text-left">{item.name}</span>
                        <span
                          className="px-1.5 py-0.5 rounded-md text-[10px] font-bold"
                          style={{ backgroundColor: 'var(--sidebar-hover-bg)', color: 'var(--sidebar-fg)' }}
                        >
                          {visibleChildren.length}
                        </span>
                        <ChevronDown className={`w-3.5 h-3.5 shrink-0 transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`} />
                      </>
                    )}
                  </button>

                  {/* Nested Submenus (Expanded Desktop Sidebar or Mobile Drawer) */}
                  {isExpanded && (!isCollapsed || isDrawer) && (
                    <div
                      className="mt-1 ml-3.5 pl-2.5 space-y-1 border-l"
                      style={{ borderColor: 'var(--sidebar-border)' }}
                    >
                      {visibleChildren.map(child => {
                        const ChildIcon = child.icon;
                        const isChildActive = isPathActive(location.pathname, child.href);
                        return (
                          <Link
                            key={child.id}
                            to={child.href}
                            onClick={() => isDrawer && setSidebarOpen(false)}
                            style={{
                              backgroundColor: isChildActive ? 'rgba(255, 255, 255, 0.22)' : undefined,
                              color: isChildActive ? 'var(--sidebar-active-fg)' : 'var(--sidebar-fg-muted)',
                            }}
                            className={`relative flex items-center gap-2.5 px-2.5 py-2 rounded-xl font-medium text-[11px] transition-all cursor-pointer hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--sidebar-fg)] ${
                              isChildActive ? 'font-bold shadow-xs ring-1 ring-teal-300/30' : ''
                            }`}
                          >
                            {isChildActive && (
                              <span className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full bg-teal-300 dark:bg-teal-400" />
                            )}
                            <ChildIcon className={`w-3.5 h-3.5 shrink-0 ${isChildActive ? 'text-teal-200 dark:text-teal-300' : ''}`} />
                            <span className="truncate">{child.name}</span>
                          </Link>
                        );
                      })}
                    </div>
                  )}

                  {/* Hover Flyout Submenu when Desktop Sidebar is Collapsed */}
                  {isCollapsed && !isDrawer && (
                    <div className="hidden group-hover:flex flex-col absolute left-full top-0 ml-2 w-60 p-2 bg-popover text-popover-foreground rounded-2xl shadow-xl border border-border z-50 space-y-1">
                      <div className="px-2.5 py-1.5 text-[11px] font-extrabold text-primary border-b border-border mb-0.5">
                        {item.name}
                      </div>
                      {visibleChildren.map(child => {
                        const ChildIcon = child.icon;
                        const isChildActive = isPathActive(location.pathname, child.href);
                        return (
                          <Link
                            key={child.id}
                            to={child.href}
                            className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                              isChildActive
                                ? 'bg-primary/10 text-primary'
                                : 'text-muted-foreground hover:text-foreground hover:bg-muted/60'
                            }`}
                          >
                            <ChildIcon className="w-3.5 h-3.5 shrink-0 text-primary" />
                            <span className="truncate">{child.name}</span>
                          </Link>
                        );
                      })}
                    </div>
                  )}
                </div>
              </React.Fragment>
            );
          }

          const isActive = isPathActive(location.pathname, item.href);
          const badgeCount = getWorkloadBadge(item.id, item.href);

          return (
            <React.Fragment key={item.id}>
              {groupDivider}
              <Link
                to={item.href}
                onClick={() => isDrawer && setSidebarOpen(false)}
                style={{
                  backgroundColor: isActive ? 'rgba(255, 255, 255, 0.22)' : undefined,
                  color: isActive ? 'var(--sidebar-active-fg)' : 'var(--sidebar-fg-muted)',
                }}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-xl font-medium text-xs transition-all relative group cursor-pointer hover:bg-[var(--sidebar-hover-bg)] hover:text-[var(--sidebar-fg)] ${
                  isActive ? 'font-bold shadow-sm ring-1 ring-teal-300/35' : ''
                }`}
                title={isCollapsed && !isDrawer ? item.name : undefined}
              >
                {isActive && (
                  <span className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full bg-teal-300 dark:bg-teal-400 shadow-[0_0_8px_rgba(45,212,191,0.5)]" />
                )}
                <Icon className={`w-4 h-4 shrink-0 transition-transform ${isActive ? 'scale-105 text-teal-200 dark:text-teal-300' : 'group-hover:scale-105'}`} />
                {(!isCollapsed || isDrawer) && (
                  <span className="truncate">{item.name}</span>
                )}
                {badgeCount !== null && (
                  <span
                    className="ml-auto px-1.5 py-0.5 rounded-full text-[10px] font-black shrink-0"
                    style={{
                      backgroundColor: isActive ? 'var(--sidebar-logo-bg)' : 'var(--sidebar-active-bg)',
                      color: isActive ? 'var(--sidebar-logo-fg)' : 'var(--sidebar-fg)',
                    }}
                  >
                    {badgeCount}
                  </span>
                )}

                {/* Collapsed Tooltip */}
                {isCollapsed && !isDrawer && (
                  <div className="hidden group-hover:flex absolute left-full ml-3 px-3 py-1.5 bg-popover text-popover-foreground text-xs font-bold rounded-xl shadow-xl border border-border whitespace-nowrap z-50 pointer-events-none items-center gap-2">
                    <span>{item.name}</span>
                    {badgeCount !== null && (
                      <span className="px-1.5 py-0.5 rounded-full text-[10px] bg-primary text-primary-foreground font-mono">
                        {badgeCount}
                      </span>
                    )}
                  </div>
                )}
              </Link>
            </React.Fragment>
          );
        })}
      </nav>
    );
  };

  return (
    <>
      {/* ── DESKTOP COLLAPSIBLE SIDEBAR (>= lg, sits cleanly below top bar) ── */}
      <aside
        onMouseEnter={() => sidebarCollapsed && setSidebarHovered(true)}
        onMouseLeave={() => sidebarCollapsed && setSidebarHovered(false)}
        className={`hidden lg:flex flex-col fixed top-16 bottom-0 left-0 z-40 brand-sidebar border-r transition-all duration-300 select-none shadow-sm ${
          isCollapsed ? 'w-[72px]' : 'w-64'
        }`}
      >
        {/* Role Header Strip & Floating Collapse Toggle */}
        <div
          className="px-4 py-3 flex items-center justify-between border-b shrink-0 relative"
          style={{ borderColor: 'var(--sidebar-border)' }}
        >
          {!isCollapsed ? (
            <div className="min-w-0 leading-tight">
              <span
                className="block text-[10px] font-bold uppercase tracking-wider truncate"
                style={{ color: 'var(--sidebar-fg-muted)' }}
              >
                Workspace
              </span>
              <span
                className="block text-xs font-extrabold capitalize truncate mt-0.5"
                style={{ color: 'var(--sidebar-fg)' }}
              >
                {formatRoleName(user?.role)}
              </span>
            </div>
          ) : (
            <div className="w-full flex justify-center">
              <span
                className="text-[10px] font-black uppercase tracking-wider"
                style={{ color: 'var(--sidebar-fg-muted)' }}
              >
                Menu
              </span>
            </div>
          )}

          {/* Floating Circular Collapse Toggle */}
          <button
            type="button"
            onClick={() => setSidebarCollapsed(prev => !prev)}
            className="hidden lg:flex items-center justify-center absolute -right-3.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-card text-foreground border border-border shadow-md hover:scale-105 transition cursor-pointer z-50"
            title={sidebarCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
            aria-label={sidebarCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
          >
            {sidebarCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />}
          </button>
        </div>

        {/* Scrollable Navigation List */}
        <div className="flex-1 overflow-y-auto no-scrollbar py-2">
          {renderNavLinks(false)}
        </div>

        {/* Sidebar Footer with Logout */}
        <div
          className="p-3 border-t shrink-0"
          style={{ borderColor: 'var(--sidebar-border)' }}
        >
          <button
            type="button"
            onClick={() => { logout(); navigate('/login'); }}
            className={`w-full flex items-center ${isCollapsed ? 'justify-center' : 'justify-center gap-2.5'} px-3 py-2.5 rounded-xl bg-transparent hover:bg-[var(--sidebar-hover-bg)] text-red-300 hover:text-red-200 [html[data-brand='minimal']:not(.dark)_&]:text-red-600 [html[data-brand='minimal']:not(.dark)_&]:hover:text-red-700 transition cursor-pointer text-xs font-bold`}
            title="Logout"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {!isCollapsed && <span className="truncate">Logout</span>}
          </button>
        </div>
      </aside>

      {/* ── TOP NAVIGATION BAR (All screen sizes, full width) ──────── */}
      <header
        className="sticky top-0 z-[80] h-14 sm:h-16 px-3 sm:px-5 bg-card/95 backdrop-blur-md border-b border-border shadow-2xs transition-all duration-300"
      >
        <div className="h-full flex items-center justify-between gap-2 sm:gap-4">
          {/* Left: Logo + Hospital Name + Clean Global Search Bar */}
          <div className="flex items-center gap-3 lg:gap-5 min-w-0 flex-1">
            {/* Mobile Enhanced Hospital Logo & Wordmark (< sm) */}
            <Link to={getDashboardRouteForRole(user?.role)} className="sm:hidden flex items-center gap-2.5 min-w-0 select-none group">
              <HospitalLogo size="md" />
              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 leading-tight min-w-0">
                <span className="font-hospital text-[14px] font-extrabold tracking-tight">
                  <span className="text-foreground">Alem Ketema </span>
                  <span className="bg-gradient-to-r from-primary to-blue-500 bg-clip-text text-transparent">Enat Hospital</span>
                </span>
                <span className="text-[11px] font-semibold text-primary/80 dark:text-blue-300/90 truncate">
                  - Health Management System
                </span>
              </div>
            </Link>

            {/* Desktop Enhanced Hospital Logo & Inline Name Branding (>= sm) */}
            <Link
              to={getDashboardRouteForRole(user?.role)}
              className="hidden sm:flex items-center gap-3 py-1 group min-w-0 shrink"
            >
              <HospitalLogo
                size="base"
                className="shadow-sm group-hover:shadow-md group-hover:border-primary/50 group-hover:scale-105 transition-all"
              />
              <div className="flex items-baseline gap-2 min-w-0 leading-none">
                <span className="font-hospital text-lg md:text-xl xl:text-[21px] font-extrabold tracking-tight whitespace-nowrap">
                  <span className="text-foreground">Alem Ketema </span>
                  <span className="bg-gradient-to-r from-primary via-blue-600 to-blue-500 dark:from-blue-400 dark:to-blue-300 bg-clip-text text-transparent">
                    Enat Hospital
                  </span>
                </span>
                <span className="hidden xl:inline text-primary/50 dark:text-blue-400/60 font-bold text-base md:text-lg shrink-0">-</span>
                <span className="hidden xl:inline font-hospital text-xs md:text-sm xl:text-[15px] font-semibold tracking-wide text-primary/85 dark:text-blue-300/90 truncate">
                  Health Management System
                </span>
              </div>
            </Link>
          </div>

          {/* Right Action Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">

            {/* Current Date & Time Indicator on Nav Bar (>= md) */}
            <div
              className="hidden md:flex items-center gap-2.5 pr-3 mr-1 border-r border-border text-slate-800 dark:text-slate-100 shrink-0 select-none"
              title={currentDate.toLocaleString()}
            >
              <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <div className="leading-tight">
                <span className="block text-xs font-bold whitespace-nowrap">
                  {new Intl.DateTimeFormat('en-US', {
                    month: 'short',
                    day: 'numeric',
                    year: 'numeric',
                  }).format(currentDate)}
                </span>
                <span className="block text-[10px] font-medium text-muted-foreground whitespace-nowrap">
                  {new Intl.DateTimeFormat('en-US', {
                    weekday: 'short',
                    hour: '2-digit',
                    minute: '2-digit',
                  }).format(currentDate)}
                </span>
              </div>
            </div>

            {/* Notification Bell */}
            <div className="relative shrink-0" data-notif-panel>
              <button
                type="button"
                onClick={() => setNotifOpen(!notifOpen)}
                className={`relative h-9 w-9 rounded-full flex items-center justify-center transition cursor-pointer shrink-0 border ${
                  notifOpen
                    ? 'bg-primary/10 border-primary/50 text-primary shadow-xs ring-2 ring-primary/20'
                    : 'bg-secondary/70 hover:bg-secondary border-border/80 hover:border-primary/40 text-primary'
                }`}
                aria-label="Notifications"
                title="Notifications"
              >
                <Bell className="w-4 h-4 text-primary" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 w-4 h-4 bg-rose-500 text-white text-[10px] rounded-full flex items-center justify-center font-bold leading-none animate-pulse">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-1.5rem)] bg-popover text-popover-foreground rounded-2xl shadow-2xl border border-border z-[90] overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-3 border-b border-border">
                    <span className="text-xs font-bold text-foreground">Notifications</span>
                    {unreadCount > 0 && (
                      <button onClick={markAllRead} className="text-[11px] text-primary hover:underline cursor-pointer">Mark all read</button>
                    )}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-border">
                    {notifications.length === 0 ? (
                      <p className="text-xs text-muted-foreground text-center py-6">No notifications</p>
                    ) : (
                      notifications.map(n => {
                        const target = getNotificationRoute(n);
                        return (
                          <button
                            key={n.id}
                            type="button"
                            onClick={() => handleNotificationClick(n)}
                            className={`w-full text-left px-3.5 py-2.5 text-xs transition hover:bg-accent/60 cursor-pointer block ${
                              !n.is_read ? 'bg-primary/5' : ''
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="font-bold text-foreground truncate">
                                {formatNotificationTitle(n)}
                              </p>
                              {!n.is_read && (
                                <span className="w-2 h-2 rounded-full bg-primary shrink-0" />
                              )}
                            </div>
                            <p className="text-muted-foreground mt-0.5 truncate">
                              {formatNotificationSummary(n)}
                            </p>
                            <div className="flex items-center justify-between mt-1">
                              <span className="text-[10px] text-muted-foreground">
                                {new Date(n.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </span>
                              {target && (
                                <span className="text-[10px] font-semibold text-primary">
                                  View Details →
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Account Management — Circular Blue Initials Avatar + Name + Chevron + Clean Dropdown */}
            <div className="relative shrink-0" data-profile-panel>
              <button
                type="button"
                onClick={() => {
                  setNotifOpen(false);
                  setProfileOpen(prev => !prev);
                }}
                className={`group flex items-center gap-2.5 py-1 pl-1 pr-2 rounded-full transition-all cursor-pointer shrink-0 active:scale-[0.98] ${
                  profileOpen
                    ? 'bg-blue-50/90 dark:bg-slate-800/80 ring-2 ring-blue-500/20'
                    : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/60'
                }`}
                title="Account Management"
                aria-label="Account Management"
                aria-expanded={profileOpen}
              >
                <ProfileAvatar
                  userId={user?.id || 0}
                  hasPhoto={!!user?.profilePhotoUpdatedAt}
                  photoVersion={user?.profilePhotoUpdatedAt}
                  initials={getUserInitials(user)}
                  className="w-9 h-9 rounded-full bg-blue-600 text-white flex items-center justify-center font-bold text-xs tracking-wide shrink-0 shadow-xs transition-transform group-hover:scale-[1.03]"
                />
                <span className="hidden lg:block text-sm font-bold text-slate-800 dark:text-slate-100 group-hover:text-blue-700 dark:group-hover:text-blue-300 truncate max-w-[160px] transition-colors">
                  {getUserDisplayName(user)}
                </span>
                <ChevronDown className={`hidden sm:block w-4 h-4 text-slate-600 dark:text-slate-300 group-hover:text-blue-600 transition-transform duration-200 ${profileOpen ? 'rotate-180 text-blue-600' : ''}`} />
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2.5 w-72 max-w-[calc(100vw-1.5rem)] bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 border border-slate-200/80 dark:border-slate-800 rounded-2xl shadow-2xl p-2 z-[110]">
                  {/* Header Block */}
                  <div className="flex items-center gap-3.5 px-3 py-3">
                    <ProfileAvatar
                      userId={user?.id || 0}
                      hasPhoto={!!user?.profilePhotoUpdatedAt}
                      photoVersion={user?.profilePhotoUpdatedAt}
                      initials={getUserInitials(user)}
                      className="w-12 h-12 rounded-full bg-blue-600 text-white flex items-center justify-center font-extrabold text-base tracking-wide shrink-0 shadow-xs"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight truncate">
                        {getUserDisplayName(user)}
                      </p>
                      <p className="text-xs font-semibold text-blue-700 dark:text-blue-400 mt-0.5 truncate">
                        {formatRoleName(user?.role)}
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                        {user?.email}
                      </p>
                    </div>
                  </div>

                  <div className="h-px bg-slate-100 dark:bg-slate-800 my-1.5 mx-1" />

                  <div className="space-y-0.5">
                    <Link
                      to="/my-profile"
                      onClick={() => setProfileOpen(false)}
                      className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-blue-50 dark:hover:bg-blue-950/40 hover:text-blue-700 dark:hover:text-blue-300 cursor-pointer transition-colors"
                    >
                      <User className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                      <span>My Profile</span>
                    </Link>

                    <Link
                      to="/settings"
                      onClick={() => setProfileOpen(false)}
                      className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-blue-50 dark:hover:bg-blue-950/40 hover:text-blue-700 dark:hover:text-blue-300 cursor-pointer transition-colors"
                    >
                      <Settings className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                      <span>Settings</span>
                    </Link>

                    <Link
                      to="/change-password"
                      onClick={() => setProfileOpen(false)}
                      className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-slate-800 dark:text-slate-100 hover:bg-blue-50 dark:hover:bg-blue-950/40 hover:text-blue-700 dark:hover:text-blue-300 cursor-pointer transition-colors"
                    >
                      <Lock className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                      <span>Change Password</span>
                    </Link>
                  </div>

                  <div className="h-px bg-slate-100 dark:bg-slate-800 my-1.5 mx-1" />

                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      logout();
                      navigate('/login');
                    }}
                    className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 text-left cursor-pointer transition-colors"
                  >
                    <LogOut className="w-4 h-4 text-rose-500 shrink-0" />
                    <span>Logout</span>
                  </button>
                </div>
              )}
            </div>

            {/* Mobile Drawer Trigger (< lg, on right so Logo sits first on left) */}
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden flex items-center justify-center w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-secondary border border-border text-primary active:scale-95 transition cursor-pointer shrink-0"
              aria-label="Open Navigation Menu"
            >
              <Menu className="w-4 h-4 sm:w-5 sm:h-5" />
            </button>
          </div>
        </div>
      </header>

      {/* ── MOBILE SLIDE-OVER NAVIGATION DRAWER (< lg) ──────────────── */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-[95] lg:hidden flex">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-black/50 backdrop-blur-xs transition-opacity"
            onClick={() => setSidebarOpen(false)}
          />

          {/* Drawer Content */}
          <div className="relative w-72 max-w-[85vw] brand-sidebar h-full flex flex-col shadow-2xl border-r z-10">
            {/* Drawer Header */}
            <div
              className="h-16 px-4 flex items-center justify-between border-b shrink-0"
              style={{ borderColor: 'var(--sidebar-border)' }}
            >
              <div className="flex items-center gap-2.5">
                <HospitalLogo size="sm" alt="Alem Ketema Enat Hospital" className="border-white/30" />
                <span className="font-hospital font-extrabold text-sm truncate" style={{ color: 'var(--sidebar-fg)' }}>
                  Alem Ketema HMS
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="p-1.5 rounded-lg hover:bg-[var(--sidebar-hover-bg)] cursor-pointer"
                style={{ color: 'var(--sidebar-fg-muted)' }}
                aria-label="Close Navigation Menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Drawer User Card */}
            <div
              className="px-4 py-3 border-b flex items-center gap-3 shrink-0"
              style={{ borderColor: 'var(--sidebar-border)', backgroundColor: 'var(--sidebar-hover-bg)' }}
            >
              <ProfileAvatar
                userId={user?.id || 0}
                hasPhoto={!!user?.profilePhotoUpdatedAt}
                photoVersion={user?.profilePhotoUpdatedAt}
                initials={getUserInitials(user)}
                className="w-9 h-9 rounded-xl bg-white/20 text-white flex items-center justify-center font-extrabold text-xs shrink-0 shadow-xs"
              />
              <div className="min-w-0 flex-1 leading-tight">
                <span className="block text-xs font-extrabold truncate" style={{ color: 'var(--sidebar-fg)' }}>
                  {user?.firstName} {user?.lastName}
                </span>
                <span className="block text-[10px] font-bold uppercase tracking-wider truncate" style={{ color: 'var(--sidebar-fg-muted)' }}>
                  {formatRoleName(user?.role)}
                </span>
              </div>
            </div>

            {/* Navigation Links */}
            <div className="flex-1 overflow-y-auto py-2">
              {renderNavLinks(true)}
            </div>

            {/* Drawer Theme & Appearance Quick Switcher */}
            <div
              className="p-3 border-t space-y-2.5 shrink-0"
              style={{ borderColor: 'var(--sidebar-border)', backgroundColor: 'var(--sidebar-hover-bg)' }}
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-bold flex items-center gap-1.5" style={{ color: 'var(--sidebar-fg)' }}>
                  <Palette className="w-3.5 h-3.5" />
                  <span>Appearance</span>
                </span>
                <button
                  type="button"
                  onClick={() => setIsDark(!isDark)}
                  style={{ backgroundColor: 'var(--sidebar-active-bg)', color: 'var(--sidebar-active-fg)' }}
                  className="px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-colors"
                >
                  {isDark ? (
                    <>
                      <Sun className="w-3.5 h-3.5 text-amber-300" />
                      <span>Light</span>
                    </>
                  ) : (
                    <>
                      <Moon className="w-3.5 h-3.5" />
                      <span>Dark</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Drawer Footer with Logout */}
            <div className="p-3 border-t space-y-2 shrink-0" style={{ borderColor: 'var(--sidebar-border)' }}>
              <button
                type="button"
                onClick={() => { setSidebarOpen(false); logout(); navigate('/login'); }}
                className="w-full py-2.5 px-3 rounded-xl bg-transparent hover:bg-[var(--sidebar-hover-bg)] text-red-300 hover:text-red-200 [html[data-brand='minimal']:not(.dark)_&]:text-red-600 [html[data-brand='minimal']:not(.dark)_&]:hover:text-red-700 text-xs font-bold flex items-center justify-center gap-2 cursor-pointer transition-colors"
              >
                <LogOut className="w-4 h-4" />
                <span>Logout</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── MAIN CONTENT WORKSPACE WRAPPER ─────────────────────────── */}
      <div className={`transition-all duration-300 min-w-0 ${
        isCollapsed ? 'lg:pl-[72px]' : 'lg:pl-64'
      }`}>
        {children}
      </div>

      {/* ── Universal Modals ────────────────────────────────────────── */}
      <CriticalAlertChimeModal />
    </>
  );
};

export default GlobalNavigation;
