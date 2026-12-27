import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import LabTechDashboard from '../pages/LabTechDashboard';
import { GlobalNavigation } from '../components/navigation/GlobalNavigation';
import api from '../services/api';

let mockUser = {
  id: 61,
  firstName: 'Alemu',
  lastName: 'Tadesse',
  role: 'lab_technician',
  email: 'labtech@hospital.com',
};

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: mockUser,
    logout: vi.fn(),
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
vi.mock('../components/ProfileAvatar', () => ({ default: () => <div /> }));

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const { sampleLabTests } = vi.hoisted(() => ({
  sampleLabTests: [
    {
      id: 501,
      patient_id: 10245,
      patient_name: 'Abebe Kebede',
      patient_mrn: 'PAT-10245',
      patient_gender: 'male',
      patient_dob: '1992-05-12',
      patient_phone: '0912345678',
      doctor_name: 'Alemu T.',
      test_name: 'Complete Blood Count (CBC)',
      test_type: 'Hematology',
      priority: 'high',
      status: 'pending',
      requested_date: new Date().toISOString(),
      results: '',
    },
    {
      id: 502,
      patient_id: 10244,
      patient_name: 'Sara Mohammed',
      patient_mrn: 'PAT-10244',
      patient_gender: 'female',
      patient_dob: '1995-02-20',
      patient_phone: '0911223344',
      doctor_name: 'Hiwet M.',
      test_name: 'Blood Glucose',
      test_type: 'Clinical Chemistry',
      priority: 'normal',
      status: 'in_progress',
      requested_date: new Date().toISOString(),
      results: '',
    },
  ],
}));

vi.mock('../services/api', () => ({
  default: {
    get: vi.fn((url: string) => {
      if (url.startsWith('/lab-tests')) {
        return Promise.resolve({ data: { success: true, data: { labTests: sampleLabTests } } });
      }
      if (url === '/notifications') {
        return Promise.resolve({ data: { success: true, data: { notifications: [] } } });
      }
      return Promise.resolve({ data: { success: true, data: {} } });
    }),
    put: vi.fn().mockResolvedValue({ data: { success: true, data: { labTest: { ...sampleLabTests[0], status: 'in_progress' } } } }),
    post: vi.fn((url: string, body: any) => {
      const idMatch = url.match(/\/lab-tests\/(\d+)\/result/);
      if (idMatch) {
        const target = sampleLabTests.find((t) => t.id === Number(idMatch[1]));
        if (target) {
          target.results = body.results;
          target.status = body.action === 'draft' ? 'in_progress' : 'completed';
        }
      }
      return Promise.resolve({ data: { success: true, data: { result: { id: 901 } } } });
    }),
  },
}));

describe('Laboratory Technician Frontend Module', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUser = {
      id: 61,
      firstName: 'Alemu',
      lastName: 'Tadesse',
      role: 'lab_technician',
      email: 'labtech@hospital.com',
    };
  });

  it('shows exact sidebar menu for lab_technician', () => {
    render(
      <MemoryRouter initialEntries={['/lab-dashboard']}>
        <GlobalNavigation>
          <div>Lab Content</div>
        </GlobalNavigation>
      </MemoryRouter>
    );

    expect(screen.getAllByText('Dashboard').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Test Requests').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Sample Processing').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Results Entry').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Results History').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Lab Reports').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Patient Directory')).not.toBeInTheDocument();
  });

  it('renders split-screen Laboratory Dashboard, saves draft, and submits verified results', async () => {
    render(
      <MemoryRouter>
        <LabTechDashboard />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Laboratory Dashboard')).toBeInTheDocument();
      expect(screen.getByText('Test Requests')).toBeInTheDocument();
      expect(screen.getByText('Patient & Test Details')).toBeInTheDocument();
      expect(screen.getByText('Enter Results')).toBeInTheDocument();
      expect(screen.getByText('Recent Activity')).toBeInTheDocument();
      expect(screen.getByText('Lab Statistics (Today)')).toBeInTheDocument();
    });

    const hbInput = screen.getByLabelText(/Result for Hemoglobin \(Hb\)/i);
    await userEvent.type(hbInput, '14.2');

    // Range check banner confirms normal
    expect(screen.getByText(/Results are within normal range/i)).toBeInTheDocument();

    // Save Draft
    await userEvent.click(screen.getByRole('button', { name: /Save Draft/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/lab-tests/501/result',
        expect.objectContaining({
          action: 'draft',
          is_abnormal: false,
        })
      );
    });

    // Verify & Submit
    await userEvent.click(screen.getByRole('button', { name: /Verify & Submit/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/lab-tests/501/result',
        expect.objectContaining({
          action: 'submit',
          is_abnormal: false,
        })
      );
    });
  });
});
