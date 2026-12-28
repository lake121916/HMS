import type { ElementType } from 'react';
import {
  Home, Users, ShieldCheck, Shield, Settings, Building2,
  CreditCard, HeartHandshake, Droplets, Database, Activity,
  BarChart2, LayoutGrid, HelpCircle, Sliders,
} from 'lucide-react';

export interface GovernanceNavItem {
  id: string;
  label: string;
  href: string;
  icon: ElementType;
  group: string;
  action?: 'logout';
}

export const SUPER_ADMIN_NAV_ITEMS: GovernanceNavItem[] = [
  { id: 'sa_dashboard', label: 'Dashboard', href: '/admin/dashboard', icon: Home, group: 'Governance' },
  { id: 'sa_users', label: 'User Management', href: '/admin/users', icon: Users, group: 'Access & Security' },
  { id: 'sa_roles', label: 'Role & Permission Management', href: '/admin/dashboard?tab=roles', icon: ShieldCheck, group: 'Access & Security' },
  { id: 'sa_audit', label: 'Security & Audit Logs', href: '/audit', icon: Shield, group: 'Access & Security' },
  { id: 'sa_settings', label: 'System Settings', href: '/admin/dashboard?tab=settings', icon: Settings, group: 'Configuration' },
  { id: 'sa_hospital_config', label: 'Hospital Configuration', href: '/admin/dashboard?tab=hospital-config', icon: Sliders, group: 'Configuration' },
  { id: 'sa_departments', label: 'Department Configuration', href: '/departments-admin', icon: Building2, group: 'Configuration' },
  { id: 'sa_cashier_config', label: 'Cashier Configuration', href: '/admin/dashboard?tab=cashier-config', icon: CreditCard, group: 'Configuration' },
  { id: 'sa_insurance', label: 'Insurance Management', href: '/insurance', icon: HeartHandshake, group: 'Subsystems' },
  { id: 'sa_blood_bank', label: 'Blood Bank Administration', href: '/blood-bank', icon: Droplets, group: 'Subsystems' },
  { id: 'sa_backup', label: 'Backup & Recovery', href: '/admin/dashboard?tab=backup', icon: Database, group: 'Infrastructure' },
  { id: 'sa_health', label: 'System Health', href: '/admin/dashboard?tab=health', icon: Activity, group: 'Infrastructure' },
  { id: 'sa_reports', label: 'Reports & Export', href: '/reports', icon: BarChart2, group: 'Operations' },
  { id: 'sa_all_modules', label: 'All Modules', href: '/admin/dashboard?tab=modules', icon: LayoutGrid, group: 'Operations' },
  { id: 'sa_help', label: 'Help & Support', href: '/admin/dashboard?tab=help', icon: HelpCircle, group: 'Account' },
];
