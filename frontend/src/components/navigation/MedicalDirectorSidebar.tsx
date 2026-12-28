import React from 'react';
import { MEDICAL_DIRECTOR_NAV_ITEMS } from './MedicalDirectorNavigation';
import { SuperAdminSidebar } from './SuperAdminSidebar';

interface MedicalDirectorSidebarProps {
  isCollapsed: boolean;
  isDrawer?: boolean;
  onNavigate?: () => void;
  onLogout: () => void;
}

export const MedicalDirectorSidebar: React.FC<MedicalDirectorSidebarProps> = (props) => (
  <SuperAdminSidebar {...props} items={MEDICAL_DIRECTOR_NAV_ITEMS} />
);

export default MedicalDirectorSidebar;
