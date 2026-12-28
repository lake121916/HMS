import {
  Home, Globe, Building2, Stethoscope, ArrowLeftRight, Calendar,
  Users, ClipboardList, Bed, HeartPulse, FlaskConical, Pill,
  Scan, DollarSign, FileText, Landmark, GraduationCap, Award,
  BookOpen, BarChart2, HelpCircle,
} from 'lucide-react';
import type { GovernanceNavItem } from './SuperAdminNavigation';

export const MEDICAL_DIRECTOR_NAV_ITEMS: GovernanceNavItem[] = [
  { id: 'md_dashboard', label: 'Executive Dashboard', href: '/medical-director/dashboard', icon: Home, group: 'Executive' },
  { id: 'md_hospital', label: 'Hospital Overview', href: '/medical-director/dashboard?tab=hospital', icon: Globe, group: 'Executive' },
  { id: 'md_departments', label: 'Department Management', href: '/departments-admin', icon: Building2, group: 'Clinical Leadership' },
  { id: 'md_doctors', label: 'Doctor Management', href: '/doctors', icon: Stethoscope, group: 'Clinical Leadership' },
  { id: 'md_opd', label: 'OPD Oversight', href: '/medical-director/dashboard?tab=opd', icon: ArrowLeftRight, group: 'Operations Oversight' },
  { id: 'md_appointments', label: 'Appointment Oversight', href: '/medical-director/dashboard?tab=appointments', icon: Calendar, group: 'Operations Oversight' },
  { id: 'md_patients', label: 'Patient Overview', href: '/medical-director/dashboard?tab=patients', icon: Users, group: 'Operations Oversight' },
  { id: 'md_admissions', label: 'Admission Management', href: '/admissions', icon: ClipboardList, group: 'Inpatient Care' },
  { id: 'md_beds', label: 'Bed Management', href: '/beds', icon: Bed, group: 'Inpatient Care' },
  { id: 'md_nursing', label: 'Nursing Oversight', href: '/medical-director/dashboard?tab=nursing', icon: HeartPulse, group: 'Department Oversight' },
  { id: 'md_lab', label: 'Laboratory Oversight', href: '/medical-director/dashboard?tab=laboratory', icon: FlaskConical, group: 'Department Oversight' },
  { id: 'md_pharmacy', label: 'Pharmacy Oversight', href: '/medical-director/dashboard?tab=pharmacy', icon: Pill, group: 'Department Oversight' },
  { id: 'md_radiology', label: 'Radiology Oversight', href: '/medical-director/dashboard?tab=radiology', icon: Scan, group: 'Department Oversight' },
  { id: 'md_finance', label: 'Financial Reports', href: '/finance-reports', icon: DollarSign, group: 'Governance' },
  { id: 'md_certificates', label: 'Birth & Death Certificates', href: '/board/birth-certificates', icon: FileText, group: 'Board & Approvals' },
  { id: 'md_board', label: 'Board Management', href: '/board/meetings', icon: Landmark, group: 'Board & Approvals' },
  { id: 'md_scholarships', label: 'Scholarship Management', href: '/board/scholarships', icon: GraduationCap, group: 'Board & Approvals' },
  { id: 'md_specializations', label: 'Specialization Management', href: '/board/specializations', icon: Award, group: 'Board & Approvals' },
  { id: 'md_training', label: 'Training & Development', href: '/board/training', icon: BookOpen, group: 'Board & Approvals' },
  { id: 'md_reports', label: 'Reports & Analytics', href: '/reports', icon: BarChart2, group: 'Analytics' },
  { id: 'md_help', label: 'Help & Support', href: '/medical-director/dashboard?tab=help', icon: HelpCircle, group: 'Account' },
];
