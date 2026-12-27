/**
 * Shared Role-Based Dashboard Route Map
 * Single source of truth for default landing dashboards across all hospital roles.
 */

export const ROLE_DASHBOARD_ROUTES: Record<string, string> = {
  super_admin: '/dashboard',
  admin: '/dashboard',
  hospital_manager: '/dashboard',
  finance_officer: '/finance-reports',
  opd_coordinator: '/opd-dashboard',
  opd_manager: '/opd-dashboard',
  doctor: '/doctor',
  nurse: '/nurse',
  admission_officer: '/admissions',
  ward_nurse: '/beds',
  receptionist: '/reception',
  lab_technician: '/lab-dashboard',
  radiology_technician: '/radiology-technician',
  pharmacist: '/pharmacy',
  cashier: '/cashier',
};

export function getDashboardRouteForRole(role?: string | null): string {
  if (!role) return '/dashboard';
  return ROLE_DASHBOARD_ROUTES[role] || '/dashboard';
}
