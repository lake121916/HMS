import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, renderHook } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import RadiologyTechDashboard from '../pages/RadiologyTechDashboard';
import RadiologyPage from '../pages/RadiologyPage';
import { GlobalNavigation } from '../components/navigation/GlobalNavigation';
import { useRoleAccess } from '../hooks/useRoleAccess';
import { getDashboardRouteForRole } from '../utils/roleRoutes';
import api from '../services/api';

let mockUser = {
  id: 46,
  firstName: 'Bereket',
  lastName: 'Teshome',
  role: 'radiology_technician',
  email: 'radtech@hospital.com',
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

const { sampleOrders } = vi.hoisted(() => ({
  sampleOrders: [
    {
      id: 301,
      accession_number: 'RAD-2026-00301',
      patient_id: 42,
      patient_name: 'Abebe Bikila',
      patient_mrn: 'AKEH-PAT-42',
      patient_dob: '1988-04-10',
      patient_gender: 'male',
      doctor_id: 12,
      doctor_name: 'Awoke Desta',
      study_type: 'Chest X-Ray (PA/Lateral)',
      modality: 'X-Ray',
      body_part: 'Chest',
      clinical_indication: 'Rule out pneumonia',
      priority: 'urgent',
      status: 'ordered',
      patient_verified: false,
      image_count: 0,
      created_at: new Date().toISOString(),
    },
    {
      id: 302,
      accession_number: 'RAD-2026-00302',
      patient_id: 43,
      patient_name: 'Almaz Tessema',
      patient_mrn: 'AKEH-PAT-43',
      doctor_id: 12,
      doctor_name: 'Awoke Desta',
      study_type: 'Abdominal Ultrasound',
      modality: 'Ultrasound',
      body_part: 'Abdomen',
      clinical_indication: 'Right upper quadrant pain',
      priority: 'routine',
      status: 'submitted_for_interpretation',
      patient_verified: true,
      verification_method: 'two_identifier',
      technician_name: 'Bereket Teshome',
      technical_details: { views: 'Multi-planar', image_quality: 'Optimal' },
      image_count: 2,
      created_at: new Date().toISOString(),
    },
  ],
}));

vi.mock('../services/api', () => ({
  default: {
    get: vi.fn((url: string) => {
      if (url.startsWith('/radiology-orders/302')) {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              order: sampleOrders[1],
              images: [],
            },
          },
        });
      }
      if (url.startsWith('/radiology-orders')) {
        return Promise.resolve({ data: { success: true, data: { orders: sampleOrders } } });
      }
      if (url === '/notifications') {
        return Promise.resolve({ data: { success: true, data: { notifications: [] } } });
      }
      return Promise.resolve({ data: { success: true, data: {} } });
    }),
    post: vi.fn().mockResolvedValue({ data: { success: true, data: { order: { ...sampleOrders[0], patient_verified: true } } } }),
    put: vi.fn().mockResolvedValue({ data: { success: true, data: { order: { ...sampleOrders[1], status: 'completed' } } } }),
    delete: vi.fn().mockResolvedValue({ data: { success: true } }),
  },
}));

describe('Radiology Technician & Radiologist Frontend Module', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('routes radiology_technician to dedicated dashboard and grants radiology permissions', () => {
    expect(getDashboardRouteForRole('radiology_technician')).toBe('/radiology-technician');

    mockUser = { ...mockUser, role: 'radiology_technician' };
    const techAccess = renderHook(() => useRoleAccess());
    expect(techAccess.result.current.can('radiology:verify_patient')).toBe(true);
    expect(techAccess.result.current.can('radiology:schedule')).toBe(true);
    expect(techAccess.result.current.can('radiology:upload_images')).toBe(true);
    expect(techAccess.result.current.can('radiology:verify_report')).toBe(true);
  });

  it('renders GlobalNavigation sidebar correctly for radiology_technician without exposing Patient Directory', () => {
    mockUser = { ...mockUser, role: 'radiology_technician' };
    render(
      <MemoryRouter initialEntries={['/radiology-technician']}>
        <GlobalNavigation>
          <div>Tech Body</div>
        </GlobalNavigation>
      </MemoryRouter>
    );
    expect(screen.getAllByText('Dashboard').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Imaging Requests').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Imaging Worklist').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Appointments & Scheduling').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Imaging Uploads').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Imaging History').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('Patient Directory')).not.toBeInTheDocument();
  });

  it('renders RadiologyTechDashboard and allows verifying patient identity', async () => {
    mockUser = {
      id: 46,
      firstName: 'Bereket',
      lastName: 'Teshome',
      role: 'radiology_technician',
      email: 'radiology@hospital.com',
    };

    render(
      <MemoryRouter>
        <RadiologyTechDashboard />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Radiology Dashboard')).toBeInTheDocument();
      expect(screen.getAllByText('Chest X-Ray (PA/Lateral)').length).toBeGreaterThanOrEqual(1);
    });

    // Open Verify ID modal
    await userEvent.click(screen.getByRole('button', { name: /Verify ID/i }));
    expect(screen.getByText('Verify Patient Identity')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Confirm Identity Match/i }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/radiology-orders/301/verify-patient',
        expect.objectContaining({ verified_patient_id: 42 })
      );
    });
  });

  it('renders RadiologyPage for radiology_technician and submits verified diagnostic report', async () => {
    mockUser = {
      id: 46,
      firstName: 'Bereket',
      lastName: 'Teshome',
      role: 'radiology_technician',
      email: 'radiology@hospital.com',
    };

    render(
      <MemoryRouter>
        <RadiologyPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Radiology Dashboard')).toBeInTheDocument();
      expect(screen.getByText('Abdominal Ultrasound')).toBeInTheDocument();
    });

    const viewButtons = screen.getAllByRole('button', { name: /^View$/i });
    await userEvent.click(viewButtons[1]);

    await waitFor(() => {
      expect(screen.getByText('Radiology Report')).toBeInTheDocument();
    });

    await userEvent.type(
      screen.getByPlaceholderText(/No acute cardiopulmonary abnormality/i),
      'Mild hepatomegaly without focal mass.'
    );
    const impressionInput = screen.getByPlaceholderText(/Normal Study/i);
    await userEvent.clear(impressionInput);
    await userEvent.type(impressionInput, 'Mild fatty liver infiltration.');

    await userEvent.click(screen.getByRole('button', { name: /Submit Report/i }));

    await waitFor(() => {
      expect(api.put).toHaveBeenCalledWith(
        '/radiology-orders/302/report',
        expect.objectContaining({
          findings: 'Mild hepatomegaly without focal mass.',
          impression: 'Mild fatty liver infiltration.',
          action: 'verify',
        })
      );
    });
  });
});
