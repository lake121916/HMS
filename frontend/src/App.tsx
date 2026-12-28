import React, { Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext';
import ErrorBoundary from './components/ErrorBoundary';
import { reloadOnDynamicImportError } from './utils/chunkRecovery';

// Retry wrapper for Vite lazy-loaded route chunks after HMR/deploy invalidation
function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch {
      await new Promise((r) => setTimeout(r, 200));
      try {
        return await factory();
      } catch (retryErr) {
        if (reloadOnDynamicImportError(retryErr)) {
          // Keep Suspense fallback mounted while the browser reloads into the authenticated route
          return new Promise<{ default: T }>(() => {});
        }
        throw retryErr;
      }
    }
  });
}

// Layout & Security components
import Layout from './components/Layout';
import InactivityLock from './components/security/InactivityLock';
import { ROLE_DASHBOARD_ROUTES, getDashboardRouteForRole } from './utils/roleRoutes';

// Page loading fallback
const PageFallback: React.FC = () => (
  <div className="flex flex-col items-center justify-center min-h-[50vh] p-8 text-center">
    <div className="w-10 h-10 border-4 border-teal-600 border-t-transparent rounded-full animate-spin mb-3" />
    <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Loading module…</p>
  </div>
);

// Public pages
const HomePage = lazyWithRetry(() => import('./pages/public/HomePage'));
const AboutPage = lazyWithRetry(() => import('./pages/public/AboutPage'));
const ServicesPage = lazyWithRetry(() => import('./pages/public/ServicesPage'));
const DepartmentsPage = lazyWithRetry(() => import('./pages/public/DepartmentsPage'));
const DoctorsPublicPage = lazyWithRetry(() => import('./pages/public/DoctorsPublicPage'));
const ContactPage = lazyWithRetry(() => import('./pages/public/ContactPage'));
const SearchResults = lazyWithRetry(() => import('./pages/public/SearchResults'));
const GalleryPage = lazyWithRetry(() => import('./pages/public/GalleryPage'));
const NewsPage = lazyWithRetry(() => import('./pages/public/NewsPage'));

// Auth pages
const LoginPage = lazyWithRetry(() => import('./pages/LoginPage'));
const UnauthorizedPage = lazyWithRetry(() => import('./pages/UnauthorizedPage'));

// Protected HMS pages
const DashboardPage = lazyWithRetry(() => import('./pages/DashboardPage'));
const DoctorDashboardPage = lazyWithRetry(() => import('./pages/DoctorDashboardPage'));
const PatientsPage = lazyWithRetry(() => import('./pages/PatientsPage'));
const DoctorsPage = lazyWithRetry(() => import('./pages/DoctorsPage'));
const AppointmentsPage = lazyWithRetry(() => import('./pages/AppointmentsPage'));
const FollowUpsPage = lazyWithRetry(() => import('./pages/FollowUpsPage'));
const VitalsPage = lazyWithRetry(() => import('./pages/VitalsPage'));
const PrescriptionsPage = lazyWithRetry(() => import('./pages/PrescriptionsPage'));
const LabTestsPage = lazyWithRetry(() => import('./pages/LabTestsPage'));
const AdmissionsPage = lazyWithRetry(() => import('./pages/AdmissionsPage'));
const InvoicesPage = lazyWithRetry(() => import('./pages/InvoicesPage'));
const PaymentsPage = lazyWithRetry(() => import('./pages/PaymentsPage'));
const ReceptionPage = lazyWithRetry(() => import('./pages/ReceptionPage'));
const MedicinesPage = lazyWithRetry(() => import('./pages/MedicinesPage'));
const InventoryPage = lazyWithRetry(() => import('./pages/InventoryPage'));
const BedsPage = lazyWithRetry(() => import('./pages/BedsPage'));
const ReportsPage = lazyWithRetry(() => import('./pages/ReportsPage'));
const AdminPage = lazyWithRetry(() => import('./pages/AdminPage'));
const RoleDescriptionsPage = lazyWithRetry(() => import('./pages/admin/RoleDescriptionsPage'));
const SuperAdminDashboardPage = lazyWithRetry(() => import('./pages/admin/SuperAdminDashboardPage'));
const MedicalDirectorDashboardPage = lazyWithRetry(() => import('./pages/medicalDirector/MedicalDirectorDashboardPage'));
const CashierDashboard = lazyWithRetry(() => import('./pages/CashierDashboard'));
const InsurancePage = lazyWithRetry(() => import('./pages/InsurancePage'));
const BloodBankPage = lazyWithRetry(() => import('./pages/BloodBankPage'));
const AuditPage = lazyWithRetry(() => import('./pages/AuditPage'));
const RadiologyPage = lazyWithRetry(() => import('./pages/RadiologyPage'));
const FinanceReportsPage = lazyWithRetry(() => import('./pages/FinanceReportsPage'));

// ── Workflow pages ───────────────────────────────────────────────────────────
const ReceptionistWorkflow = lazyWithRetry(() => import('./pages/ReceptionistWorkflow'));
const EmergencyDepartmentPage = lazyWithRetry(() => import('./pages/EmergencyDepartmentPage'));
const TriageDashboard = lazyWithRetry(() => import('./pages/TriageDashboard'));
const DoctorConsultationPage = lazyWithRetry(() => import('./pages/DoctorConsultationPage'));
const LabTechDashboard = lazyWithRetry(() => import('./pages/LabTechDashboard'));
const RadiologyTechDashboard = lazyWithRetry(() => import('./pages/RadiologyTechDashboard'));
const PharmacyDashboard = lazyWithRetry(() => import('./pages/PharmacyDashboard'));
const CashierWorkflow = lazyWithRetry(() => import('./pages/CashierWorkflow'));
const ServicesAdminPage = lazyWithRetry(() => import('./pages/ServicesAdminPage'));
const DepartmentsAdminPage = lazyWithRetry(() => import('./pages/DepartmentsAdminPage'));
const OPDQueueDisplay = lazyWithRetry(() => import('./pages/OPDQueueDisplay'));
const DocumentVerificationPage = lazyWithRetry(() => import('./pages/DocumentVerificationPage'));
const DoctorShiftManagementPage = lazyWithRetry(() => import('./pages/DoctorShiftManagementPage'));
const BirthCertificatesPage = lazyWithRetry(() => import('./pages/board/BirthCertificatesPage'));
const DeathCertificatesPage = lazyWithRetry(() => import('./pages/board/DeathCertificatesPage'));
const ScholarshipsPage = lazyWithRetry(() => import('./pages/board/ScholarshipsPage'));
const SpecializationPage = lazyWithRetry(() => import('./pages/board/SpecializationPage'));
const TrainingDevelopmentPage = lazyWithRetry(() => import('./pages/board/TrainingDevelopmentPage'));
const BoardMembersPage = lazyWithRetry(() => import('./pages/board/BoardMembersPage'));
const BoardMeetingsPage = lazyWithRetry(() => import('./pages/board/BoardMeetingsPage'));
const BoardReportsPage = lazyWithRetry(() => import('./pages/board/BoardReportsPage'));
const QueueCommandCenter = lazyWithRetry(() => import('./pages/QueueCommandCenter'));
const MyProfilePage = lazyWithRetry(() => import('./pages/MyProfilePage'));
const SettingsPage = lazyWithRetry(() => import('./pages/SettingsPage'));
const ChangePasswordPage = lazyWithRetry(() => import('./pages/ChangePasswordPage'));
const OPDDashboardPage = lazyWithRetry(() => import('./pages/opd/OPDDashboardPage'));
const ReceptionVisitHistoryPage = lazyWithRetry(() => import('./pages/ReceptionVisitHistoryPage'));
const OPDSmartQueuePage = lazyWithRetry(() => import('./pages/opd/OPDSmartQueuePage'));
const OPDVitalsCompletedPage = lazyWithRetry(() => import('./pages/opd/OPDVitalsCompletedPage'));
const OPDAssignmentPage = lazyWithRetry(() => import('./pages/opd/OPDAssignmentPage'));
const OPDDoctorQueuesPage = lazyWithRetry(() => import('./pages/opd/OPDDoctorQueuesPage'));
const OPDDepartmentOverviewPage = lazyWithRetry(() => import('./pages/opd/OPDDepartmentOverviewPage'));
const OPDDoctorAvailabilityPage = lazyWithRetry(() => import('./pages/opd/OPDDoctorAvailabilityPage'));
const OPDStaffRosterPage = lazyWithRetry(() => import('./pages/opd/OPDStaffRosterPage'));
const OPDReportsPage = lazyWithRetry(() => import('./pages/opd/OPDReportsPage'));
const OPDOperationalAnalyticsPage = lazyWithRetry(() => import('./pages/opd/OPDOperationalAnalyticsPage'));
const OPDAssignmentAuditPage = lazyWithRetry(() => import('./pages/opd/OPDAssignmentAuditPage'));

// ── Role permission map ──────────────────────────────────────────────────────
const ALL_PAGES = [
  'dashboard', 'super-admin-dashboard', 'medical-director-dashboard', 'doctor-dashboard', 'patients', 'doctors', 'appointments', 'follow-ups',
  'vitals', 'prescriptions', 'lab-tests', 'admissions', 'invoices', 'payments',
  'reception', 'medicines', 'inventory', 'beds', 'reports', 'admin',
  'departments-admin', 'cashier', 'cashier-dashboard', 'insurance', 'blood-bank', 'audit', 'radiology',
  'finance-reports', 'reception-workflow', 'emergency', 'triage', 'nurse',
  'consultation', 'lab-dashboard', 'radiology-technician', 'pharmacy', 'cashier-workflow',
  'services-admin', 'shifts', 'queue-management', 'qr-scanner', 'qr-audit', 'visit-history',
  'birth-certificates', 'death-certificates', 'scholarships', 'specializations',
  'training', 'board-members', 'board-meetings', 'board-reports',
  'opd-dashboard', 'opd-smart-queue', 'opd-vitals-completed', 'opd-assignment',
  'opd-doctor-queues', 'opd-departments', 'opd-doctor-availability',
  'opd-staff-roster', 'opd-reports', 'opd-analytics', 'opd-assignment-audit'
];

const ROLE_PERMISSIONS: Record<string, string[]> = {
  super_admin: ALL_PAGES.filter((p) => p !== 'medical-director-dashboard'),
  admin: ALL_PAGES.filter((p) => p !== 'super-admin-dashboard' && p !== 'medical-director-dashboard'),
  finance_officer: ['dashboard', 'invoices', 'payments', 'finance-reports', 'reports', 'cashier'],
  hospital_manager: [
    'medical-director-dashboard',
    'dashboard',
    'emergency',
    'queue-management',
    'departments-admin',
    'doctors',
    'admissions',
    'beds',
    'finance-reports',
    'reports',
    'services-admin',
    'shifts',
    'qr-scanner',
    'visit-history',
    'follow-ups',
    'opd-dashboard',
    'opd-smart-queue',
    'opd-vitals-completed',
    'opd-assignment',
    'opd-doctor-queues',
    'opd-departments',
    'opd-doctor-availability',
    'opd-staff-roster',
    'opd-reports',
    'opd-analytics',
    'opd-assignment-audit',
    'birth-certificates', 'death-certificates', 'scholarships', 'specializations',
    'training', 'board-members', 'board-meetings', 'board-reports'
  ],
  opd_coordinator: [
    'opd-dashboard',
    'opd-smart-queue',
    'opd-vitals-completed',
    'opd-assignment',
    'opd-doctor-queues',
    'opd-departments',
    'opd-doctor-availability',
    'opd-staff-roster',
    'opd-reports',
    'opd-analytics',
    'opd-assignment-audit',
    'follow-ups',
    'queue-management'
  ],
  opd_manager: [
    'opd-dashboard',
    'opd-smart-queue',
    'opd-vitals-completed',
    'opd-assignment',
    'opd-doctor-queues',
    'opd-departments',
    'opd-doctor-availability',
    'opd-staff-roster',
    'opd-reports',
    'opd-analytics',
    'opd-assignment-audit',
    'follow-ups',
    'queue-management'
  ],
  receptionist:     ['dashboard', 'patients', 'visit-history', 'appointments', 'follow-ups', 'admissions', 'reception', 'reception-workflow', 'emergency', 'vitals', 'queue-management'],
  doctor:           ['dashboard', 'shifts', 'doctor-dashboard', 'patients', 'doctors', 'appointments', 'follow-ups', 'vitals', 'prescriptions', 'lab-tests', 'admissions', 'radiology', 'consultation', 'emergency', 'medicines', 'queue-management'],
  nurse:            ['dashboard', 'shifts', 'patients', 'appointments', 'follow-ups', 'vitals', 'admissions', 'triage', 'emergency', 'nurse', 'queue-management'],
  lab_technician:   ['dashboard', 'shifts', 'lab-tests', 'lab-dashboard', 'emergency', 'patients'],
  radiology_technician: ['dashboard', 'shifts', 'radiology', 'radiology-technician', 'emergency', 'patients'],
  pharmacist:       ['dashboard', 'shifts', 'prescriptions', 'medicines', 'inventory', 'pharmacy', 'emergency', 'queue-management'],
  cashier:          ['dashboard', 'invoices', 'payments', 'cashier', 'cashier-dashboard', 'finance-reports', 'cashier-workflow', 'emergency'],
};

const DEFAULT_ROUTE_BY_ROLE: Record<string, string> = ROLE_DASHBOARD_ROUTES;

// ── Auth guard ───────────────────────────────────────────────────────────────
const ProtectedRoute: React.FC<{ children: React.ReactNode; page?: string }> = ({ children, page }) => {
  const { user, isAuthenticated, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-background">
        <div className="text-center">
          <div className="w-10 h-10 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-3" />
          <p className="text-sm text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) return <Navigate to="/login" replace />;

  // Page-level role check: redirect to role dashboard (or unauthorized if role has no route access)
  if (page && user) {
    const allowed = ROLE_PERMISSIONS[user.role] || [];
    if (!allowed.includes(page)) {
      const fallback = getDashboardRouteForRole(user.role);
      const fallbackPage = fallback.replace(/^\//, '');
      if (!allowed.length || (page === fallbackPage)) {
        return <Navigate to="/unauthorized" replace />;
      }
      return <Navigate to={fallback} replace />;
    }
  }

  return <>{children}</>;
};

const DefaultLandingRoute: React.FC = () => {
  const { user } = useAuth();
  const target = DEFAULT_ROUTE_BY_ROLE[user?.role || ''] || '/dashboard';
  return <Navigate to={target} replace />;
};

function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <Router>
          <Suspense fallback={<PageFallback />}>
            <Routes>
              {/* ── Public website ── */}
              <Route path="/home" element={<HomePage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/services" element={<ServicesPage />} />
              <Route path="/departments" element={<DepartmentsPage />} />
              <Route path="/our-doctors" element={<DoctorsPublicPage />} />
              <Route path="/contact" element={<ContactPage />} />
              <Route path="/search" element={<SearchResults />} />
              <Route path="/gallery" element={<GalleryPage />} />
              <Route path="/news" element={<NewsPage />} />

              {/* ── Public Document Verification ── */}
              <Route path="/verify/:token" element={<DocumentVerificationPage />} />

              {/* ── Public OPD Waiting Room TV Display ── */}
              <Route path="/queue-display" element={<OPDQueueDisplay />} />
              <Route path="/opd-display" element={<OPDQueueDisplay />} />

              {/* ── Auth ── */}
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<Navigate to="/login" replace />} />
              <Route path="/unauthorized" element={<UnauthorizedPage />} />

              {/* ── Protected HMS portal (role-guarded with Inactivity Lock) ── */}
              <Route path="/" element={
                <ProtectedRoute>
                  <InactivityLock timeoutMinutes={5} warningSeconds={60}>
                    <Layout />
                  </InactivityLock>
                </ProtectedRoute>
              }>
                <Route index element={<DefaultLandingRoute />} />
                <Route path="dashboard" element={
                  <ProtectedRoute page="dashboard"><DashboardPage /></ProtectedRoute>
                } />
                <Route path="doctor" element={
                  <ProtectedRoute page="doctor-dashboard"><DoctorDashboardPage /></ProtectedRoute>
                } />
                <Route path="patients" element={
                  <ProtectedRoute page="patients"><PatientsPage /></ProtectedRoute>
                } />
                <Route path="patients/new" element={
                  <ProtectedRoute page="patients"><PatientsPage /></ProtectedRoute>
                } />
                <Route path="patients/:id" element={
                  <ProtectedRoute page="patients"><PatientsPage /></ProtectedRoute>
                } />
                <Route path="doctors" element={
                  <ProtectedRoute page="doctors"><DoctorsPage /></ProtectedRoute>
                } />
                <Route path="appointments" element={
                  <ProtectedRoute page="appointments"><AppointmentsPage /></ProtectedRoute>
                } />
                <Route path="appointments/new" element={
                  <ProtectedRoute page="appointments"><AppointmentsPage /></ProtectedRoute>
                } />
                <Route path="follow-ups" element={
                  <ProtectedRoute page="follow-ups"><FollowUpsPage /></ProtectedRoute>
                } />
                <Route path="vitals" element={
                  <ProtectedRoute page="vitals"><VitalsPage /></ProtectedRoute>
                } />
                <Route path="prescriptions" element={
                  <ProtectedRoute page="prescriptions"><PrescriptionsPage /></ProtectedRoute>
                } />
                <Route path="lab-tests" element={
                  <ProtectedRoute page="lab-tests"><LabTestsPage /></ProtectedRoute>
                } />
                <Route path="admissions" element={
                  <ProtectedRoute page="admissions"><AdmissionsPage /></ProtectedRoute>
                } />
                <Route path="invoices" element={
                  <ProtectedRoute page="invoices"><InvoicesPage /></ProtectedRoute>
                } />
                <Route path="invoices/new" element={
                  <ProtectedRoute page="invoices"><InvoicesPage /></ProtectedRoute>
                } />
                <Route path="reception" element={
                  <ProtectedRoute page="reception"><ReceptionPage /></ProtectedRoute>
                } />
                <Route path="payments" element={
                  <ProtectedRoute page="payments"><PaymentsPage /></ProtectedRoute>
                } />
                <Route path="cashier" element={
                  <ProtectedRoute page="cashier"><CashierDashboard /></ProtectedRoute>
                } />
                <Route path="cashier-dashboard" element={
                  <ProtectedRoute page="cashier-dashboard"><CashierDashboard /></ProtectedRoute>
                } />
                <Route path="insurance" element={
                  <ProtectedRoute page="insurance"><InsurancePage /></ProtectedRoute>
                } />
                <Route path="blood-bank" element={
                  <ProtectedRoute page="blood-bank"><BloodBankPage /></ProtectedRoute>
                } />
                <Route path="audit" element={
                  <ProtectedRoute page="audit"><AuditPage /></ProtectedRoute>
                } />
                <Route path="radiology" element={
                  <ProtectedRoute page="radiology"><RadiologyPage /></ProtectedRoute>
                } />
                <Route path="finance-reports" element={
                  <ProtectedRoute page="finance-reports"><FinanceReportsPage /></ProtectedRoute>
                } />
                <Route path="medicines" element={
                  <ProtectedRoute page="medicines"><MedicinesPage /></ProtectedRoute>
                } />
                <Route path="inventory" element={
                  <ProtectedRoute page="inventory"><InventoryPage /></ProtectedRoute>
                } />
                <Route path="beds" element={
                  <ProtectedRoute page="beds"><BedsPage /></ProtectedRoute>
                } />
                <Route path="reports" element={
                  <ProtectedRoute page="reports"><ReportsPage /></ProtectedRoute>
                } />
                <Route path="admin/dashboard" element={
                  <ProtectedRoute page="super-admin-dashboard"><SuperAdminDashboardPage /></ProtectedRoute>
                } />
                <Route path="medical-director/dashboard" element={
                  <ProtectedRoute page="medical-director-dashboard"><MedicalDirectorDashboardPage /></ProtectedRoute>
                } />
                <Route path="admin" element={
                  <ProtectedRoute page="admin"><AdminPage /></ProtectedRoute>
                } />
                <Route path="admin/users" element={
                  <ProtectedRoute page="admin"><AdminPage initialTab="users" /></ProtectedRoute>
                } />
                <Route path="admin/roles" element={
                  <ProtectedRoute page="admin"><RoleDescriptionsPage /></ProtectedRoute>
                } />
                <Route path="departments-admin" element={
                  <ProtectedRoute page="departments-admin"><DepartmentsAdminPage /></ProtectedRoute>
                } />

            {/* ── New Workflow Routes ──────────────────────────────── */}
            <Route path="reception-workflow" element={
              <ProtectedRoute page="reception-workflow"><ReceptionistWorkflow /></ProtectedRoute>
            } />
            <Route path="emergency" element={
              <ProtectedRoute page="emergency"><EmergencyDepartmentPage /></ProtectedRoute>
            } />
            <Route path="visit-history" element={
              <ProtectedRoute page="visit-history"><ReceptionVisitHistoryPage /></ProtectedRoute>
            } />
            <Route path="nurse" element={
              <ProtectedRoute page="nurse"><TriageDashboard /></ProtectedRoute>
            } />
            <Route path="triage" element={
              <ProtectedRoute page="triage"><TriageDashboard /></ProtectedRoute>
            } />
            <Route path="opd-coordinator" element={
              <ProtectedRoute page="opd-dashboard"><OPDDashboardPage /></ProtectedRoute>
            } />
            <Route path="queue-management" element={
              <ProtectedRoute page="queue-management"><QueueCommandCenter /></ProtectedRoute>
            } />
            <Route path="opd" element={
              <ProtectedRoute page="opd-dashboard"><OPDDashboardPage /></ProtectedRoute>
            } />
            <Route path="opd-dashboard" element={
              <ProtectedRoute page="opd-dashboard"><OPDDashboardPage /></ProtectedRoute>
            } />
            <Route path="opd/smart-queue" element={
              <ProtectedRoute page="opd-smart-queue"><OPDSmartQueuePage /></ProtectedRoute>
            } />
            <Route path="opd/vitals-completed" element={
              <ProtectedRoute page="opd-vitals-completed"><OPDVitalsCompletedPage /></ProtectedRoute>
            } />
            <Route path="opd/assignment" element={
              <ProtectedRoute page="opd-assignment"><OPDAssignmentPage /></ProtectedRoute>
            } />
            <Route path="assignment" element={
              <ProtectedRoute page="opd-assignment"><OPDAssignmentPage /></ProtectedRoute>
            } />
            <Route path="opd/doctor-queues" element={
              <ProtectedRoute page="opd-doctor-queues"><OPDDoctorQueuesPage /></ProtectedRoute>
            } />
            <Route path="opd/departments" element={
              <ProtectedRoute page="opd-departments"><OPDDepartmentOverviewPage /></ProtectedRoute>
            } />
            <Route path="opd/doctor-availability" element={
              <ProtectedRoute page="opd-doctor-availability"><OPDDoctorAvailabilityPage /></ProtectedRoute>
            } />
            <Route path="opd/staff-roster" element={
              <ProtectedRoute page="opd-staff-roster"><OPDStaffRosterPage /></ProtectedRoute>
            } />
            <Route path="opd/reports" element={
              <ProtectedRoute page="opd-reports"><OPDReportsPage /></ProtectedRoute>
            } />
            <Route path="opd/analytics" element={
              <ProtectedRoute page="opd-analytics"><OPDOperationalAnalyticsPage /></ProtectedRoute>
            } />
            <Route path="opd/assignment-audit" element={
              <ProtectedRoute page="opd-assignment-audit"><OPDAssignmentAuditPage /></ProtectedRoute>
            } />
            <Route path="consultation" element={
              <ProtectedRoute page="consultation"><DoctorConsultationPage /></ProtectedRoute>
            } />
            <Route path="lab-dashboard" element={
              <ProtectedRoute page="lab-dashboard"><LabTechDashboard section="dashboard" /></ProtectedRoute>
            } />
            <Route path="lab/requests" element={
              <ProtectedRoute page="lab-dashboard"><LabTechDashboard section="requests" /></ProtectedRoute>
            } />
            <Route path="lab/processing" element={
              <ProtectedRoute page="lab-dashboard"><LabTechDashboard section="processing" /></ProtectedRoute>
            } />
            <Route path="lab/entry" element={
              <ProtectedRoute page="lab-dashboard"><LabTechDashboard section="entry" /></ProtectedRoute>
            } />
            <Route path="lab/history" element={
              <ProtectedRoute page="lab-dashboard"><LabTechDashboard section="history" /></ProtectedRoute>
            } />
            <Route path="lab/reports" element={
              <ProtectedRoute page="lab-dashboard"><LabTechDashboard section="reports" /></ProtectedRoute>
            } />
            <Route path="radiology-technician" element={
              <ProtectedRoute page="radiology-technician"><RadiologyTechDashboard section="dashboard" /></ProtectedRoute>
            } />
            <Route path="radiology/requests" element={
              <ProtectedRoute page="radiology-technician"><RadiologyTechDashboard section="requests" /></ProtectedRoute>
            } />
            <Route path="radiology/worklist" element={
              <ProtectedRoute page="radiology-technician"><RadiologyTechDashboard section="worklist" /></ProtectedRoute>
            } />
            <Route path="radiology/scheduling" element={
              <ProtectedRoute page="radiology-technician"><RadiologyTechDashboard section="scheduling" /></ProtectedRoute>
            } />
            <Route path="radiology/uploads" element={
              <ProtectedRoute page="radiology-technician"><RadiologyTechDashboard section="uploads" /></ProtectedRoute>
            } />
            <Route path="radiology/history" element={
              <ProtectedRoute page="radiology-technician"><RadiologyTechDashboard section="history" /></ProtectedRoute>
            } />
            <Route path="pharmacy" element={
              <ProtectedRoute page="pharmacy"><PharmacyDashboard /></ProtectedRoute>
            } />
            <Route path="cashier-workflow" element={
              <ProtectedRoute page="cashier-workflow"><CashierWorkflow /></ProtectedRoute>
            } />
            <Route path="shifts" element={
              <ProtectedRoute page="shifts"><DoctorShiftManagementPage /></ProtectedRoute>
            } />
            <Route path="services-admin" element={
              <ProtectedRoute page="services-admin"><ServicesAdminPage /></ProtectedRoute>
            } />

                {/* ── Board & Administrative Services Routes ────────── */}
                <Route path="board/birth-certificates" element={
                  <ProtectedRoute page="birth-certificates"><BirthCertificatesPage /></ProtectedRoute>
                } />
                <Route path="board/death-certificates" element={
                  <ProtectedRoute page="death-certificates"><DeathCertificatesPage /></ProtectedRoute>
                } />
                <Route path="board/scholarships" element={
                  <ProtectedRoute page="scholarships"><ScholarshipsPage /></ProtectedRoute>
                } />
                <Route path="board/specializations" element={
                  <ProtectedRoute page="specializations"><SpecializationPage /></ProtectedRoute>
                } />
                <Route path="board/training" element={
                  <ProtectedRoute page="training"><TrainingDevelopmentPage /></ProtectedRoute>
                } />
                <Route path="board/members" element={
                  <ProtectedRoute page="board-members"><BoardMembersPage /></ProtectedRoute>
                } />
                <Route path="board/meetings" element={
                  <ProtectedRoute page="board-meetings"><BoardMeetingsPage /></ProtectedRoute>
                } />
                <Route path="board/reports" element={
                  <ProtectedRoute page="board-reports"><BoardReportsPage /></ProtectedRoute>
                } />
                <Route path="my-profile" element={
                  <ProtectedRoute><MyProfilePage /></ProtectedRoute>
                } />
                <Route path="settings" element={
                  <ProtectedRoute><SettingsPage /></ProtectedRoute>
                } />
                <Route path="change-password" element={
                  <ProtectedRoute><ChangePasswordPage /></ProtectedRoute>
                } />
              </Route>
            </Routes>
          </Suspense>
        </Router>
      </AuthProvider>
    </ErrorBoundary>
  );
}

export default App;
