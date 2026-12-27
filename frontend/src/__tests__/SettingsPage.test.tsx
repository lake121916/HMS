import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import SettingsPage from '../pages/SettingsPage';
import { GlobalNavigation } from '../components/navigation/GlobalNavigation';

const mockNavigate = vi.fn();
const mockLogout = vi.fn();
const mockAuthUser = {
  id: 61,
  firstName: 'Alemu',
  lastName: 'Tadesse',
  role: 'radiology_technician',
  email: 'alemu.tadesse@akehospital.et',
};

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: mockAuthUser,
    logout: mockLogout,
  }),
}));

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));

vi.mock('../services/socket', () => ({
  getHospitalSocket: () => ({
    on: vi.fn(),
    off: vi.fn(),
  }),
}));

vi.mock('../components/WristbandScannerModal', () => ({ default: () => null }));
vi.mock('../components/common/PrinterSettingsModal', () => ({ default: () => null }));
vi.mock('../components/CriticalAlertChimeModal', () => ({ default: () => null }));
vi.mock('../components/ProfileAvatar', () => ({
  default: ({ initials, className }: { initials: string; className: string }) => (
    <div className={className}>{initials}</div>
  ),
}));

vi.mock('../services/api', () => ({
  default: {
    get: vi.fn().mockResolvedValue({ data: { success: true, data: { notifications: [] } } }),
  },
}));

describe('SettingsPage & Header Account Menu', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('removes Workstation Settings icon from top nav bar and shows Settings inside Account menu', async () => {
    render(
      <MemoryRouter>
        <GlobalNavigation>
          <div>Body</div>
        </GlobalNavigation>
      </MemoryRouter>
    );

    expect(screen.queryByLabelText(/Workstation Settings/i)).not.toBeInTheDocument();

    const accountBtn = screen.getByLabelText(/Account Management/i);
    await userEvent.click(accountBtn);

    expect(screen.getByText('My Profile')).toBeInTheDocument();
    expect(screen.getByText('Settings').closest('a')).toHaveAttribute('href', '/settings');
    expect(screen.getByText('Change Password').closest('a')).toHaveAttribute('href', '/change-password');
    expect(screen.getAllByText('Logout').length).toBeGreaterThanOrEqual(1);
  });

  it('renders SettingsPage matching layout with My Profile, Change Password, Appearance, Notifications, and Hospital brand', async () => {
    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>
    );

    expect(screen.getByText('Settings')).toBeInTheDocument();
    expect(screen.getByText('Manage your account and workspace preferences.')).toBeInTheDocument();
    expect(screen.getByText('My Profile')).toBeInTheDocument();
    expect(screen.getByText('Change Password')).toBeInTheDocument();
    expect(screen.getByText('Appearance')).toBeInTheDocument();
    expect(screen.getByText('Notifications')).toBeInTheDocument();
    expect(screen.getByText('Alem Ketema Enat Hospital')).toBeInTheDocument();
    expect(screen.getByText('Reliable Care. Better Health.')).toBeInTheDocument();

    await userEvent.click(screen.getByText('Appearance'));
    expect(screen.getByText('Light Mode')).toBeInTheDocument();
    expect(screen.getByText('Dark Mode')).toBeInTheDocument();

    await userEvent.click(screen.getByText('Notifications'));
    expect(screen.getByText('Clinical Alert Chimes')).toBeInTheDocument();
  });
});
