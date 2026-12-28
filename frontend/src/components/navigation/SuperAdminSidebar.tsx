import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { SUPER_ADMIN_NAV_ITEMS, type GovernanceNavItem } from './SuperAdminNavigation';

interface GovernanceSidebarProps {
  isCollapsed: boolean;
  isDrawer?: boolean;
  onNavigate?: () => void;
  onLogout: () => void;
  items?: GovernanceNavItem[];
}

function isItemActive(pathname: string, search: string, href: string): boolean {
  if (href === '#logout') return false;
  const [itemPath, itemQuery] = href.split('?');
  if (itemQuery) {
    return pathname === itemPath && search === `?${itemQuery}`;
  }
  if (itemPath === '/admin/dashboard' || itemPath === '/medical-director/dashboard') {
    return pathname === itemPath && (!search || search === '?tab=overview');
  }
  return pathname === itemPath || (itemPath !== '/' && pathname.startsWith(`${itemPath}/`));
}

export const SuperAdminSidebar: React.FC<GovernanceSidebarProps> = ({
  isCollapsed,
  isDrawer = false,
  onNavigate,
  onLogout,
  items = SUPER_ADMIN_NAV_ITEMS,
}) => {
  const location = useLocation();
  let lastGroup = '';

  return (
    <nav className="p-3 space-y-1" aria-label="Super Admin Navigation">
      {items.map((item, idx) => {
        const Icon = item.icon;
        const active = isItemActive(location.pathname, location.search, item.href);
        const showGroupHeader = (!isCollapsed || isDrawer) && item.group !== lastGroup && idx > 0;
        lastGroup = item.group;

        return (
          <React.Fragment key={item.id}>
            {showGroupHeader && (
              <div className="pt-3 pb-1 px-3">
                <div className="h-px mb-2" style={{ backgroundColor: 'var(--sidebar-border)' }} />
                <span className="text-[10px] font-bold uppercase tracking-widest opacity-60">
                  {item.group}
                </span>
              </div>
            )}
            {item.action === 'logout' ? (
              <button
                type="button"
                onClick={() => {
                  onNavigate?.();
                  onLogout();
                }}
                title={isCollapsed && !isDrawer ? item.label : undefined}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all hover:bg-red-500/15 text-red-200 cursor-pointer ${
                  isCollapsed && !isDrawer ? 'justify-center px-2' : ''
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {(!isCollapsed || isDrawer) && <span className="truncate">{item.label}</span>}
              </button>
            ) : (
              <Link
                to={item.href}
                onClick={onNavigate}
                title={isCollapsed && !isDrawer ? item.label : undefined}
                className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all ${
                  active
                    ? 'bg-primary text-primary-foreground shadow-sm'
                    : 'hover:bg-white/10 opacity-90 hover:opacity-100'
                } ${isCollapsed && !isDrawer ? 'justify-center px-2' : ''}`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {(!isCollapsed || isDrawer) && <span className="truncate">{item.label}</span>}
              </Link>
            )}
          </React.Fragment>
        );
      })}
    </nav>
  );
};

export default SuperAdminSidebar;
