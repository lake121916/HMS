import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { GlobalNavigation } from '../components/navigation/GlobalNavigation';
import api from '../services/api';

const mockNavigate = vi.fn();
const mockLogout = vi.fn();
const mockDoctorUser = {
  id: 55,
  firstName: 'Selam',
  lastName: 'Bekele',
  role: 'doctor',
  email: 'doctor@hospital.et',
};
const socketListeners: Record<string, ((payload: any) => void)[]> = {};

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  };
});

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: mockDoctorUser,
    logout: mockLogout,
  }),
}));

vi.mock('../services/socket', () => ({
  getHospitalSocket: () => ({
    on: (event: string, cb: (payload: any) => void) => {
      socketListeners[event] = socketListeners[event] || [];
      socketListeners[event].push(cb);
    },
    off: (event: string, cb: (payload: any) => void) => {
      socketListeners[event] = (socketListeners[event] || []).filter((fn) => fn !== cb);
    },
  }),
}));

const liveNotif = {
  id: 901,
  user_id: 55,
  patient_id: 34,
  type: 'system',
  title: 'New Patient Assigned',
  message: 'Azanaw Nega has been assigned to your consultation queue (OPD-001 · Internal Medicine).',
  is_read: false,
  created_at: new Date().toISOString(),
};

vi.mock('../services/api', () => ({
  default: {
    get: vi.fn((url: string) => {
      if (url === '/notifications') {
        return Promise.resolve({ data: { success: true, data: { notifications: [] } } });
      }
      return Promise.resolve({ data: { success: true, data: {} } });
    }),
    post: vi.fn().mockResolvedValue({ data: { success: true, data: {} } }),
    put: vi.fn().mockResolvedValue({ data: { success: true, data: {} } }),
  },
}));

vi.mock('../components/common/PrinterSettingsModal', () => ({ default: () => null }));
vi.mock('../components/WristbandScannerModal', () => ({ default: () => null }));
vi.mock('../components/CriticalAlertChimeModal', () => ({ default: () => null }));
vi.mock('../components/ProfileAvatar', () => ({ default: () => <div /> }));

describe('GlobalNavigation Doctor live OPD assignment notification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.keys(socketListeners).forEach((k) => delete socketListeners[k]);
  });

  it('displays live notification:new for assigned patient and navigates doctor to /consultation?patient_id=34 on click', async () => {
    render(
      <MemoryRouter initialEntries={['/doctor']}>
        <GlobalNavigation>
          <div>Doctor Workspace</div>
        </GlobalNavigation>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/notifications');
    });

    expect(socketListeners['notification:new']).toBeDefined();

    await act(async () => {
      socketListeners['notification:new'].forEach((cb) =>
        cb({
          notification: { ...liveNotif },
        })
      );
    });

    expect(screen.getByText('1')).toBeInTheDocument();

    const bellButton = screen.getByRole('button', { name: /notifications/i });
    await userEvent.click(bellButton);

    expect(screen.getByText('New Patient Assigned')).toBeInTheDocument();
    expect(screen.getByText(/Azanaw Nega has been assigned/i)).toBeInTheDocument();

    // Even if a subsequent /notifications poll returns stale is_read: false during navigation,
    // clicking the notification marks it read and clears the unread badge immediately.
    (api.get as any).mockImplementation((url: string) => {
      if (url === '/notifications') {
        return Promise.resolve({ data: { success: true, data: { notifications: [{ ...liveNotif, is_read: false }] } } });
      }
      return Promise.resolve({ data: { success: true, data: {} } });
    });

    await userEvent.click(screen.getByText('New Patient Assigned'));
    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith('/notifications/901/read');
      expect(mockNavigate).toHaveBeenCalledWith('/consultation?patient_id=34');
    });

    // Simulate socket refresh triggered on consultation start
    await act(async () => {
      socketListeners['encounter:status_changed'].forEach((cb) => cb({}));
    });

    expect(bellButton.querySelector('span')).toBeNull();
  });
});
