import '@testing-library/jest-dom';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import DoctorConsultationPage from '../pages/DoctorConsultationPage';

const socketListeners: Record<string, ((payload?: any) => void)[]> = {};

vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 4, firstName: 'Awoke', lastName: 'Desta', role: 'doctor', email: 'doctor@hospital.com' },
  }),
}));

vi.mock('../services/socket', () => ({
  getHospitalSocket: () => ({
    connected: true,
    on: (event: string, cb: (payload?: any) => void) => {
      socketListeners[event] = socketListeners[event] || [];
      socketListeners[event].push(cb);
    },
    off: (event: string, cb: (payload?: any) => void) => {
      socketListeners[event] = (socketListeners[event] || []).filter((fn) => fn !== cb);
    },
  }),
}));

vi.mock('../components/DoctorEmergencyQueue', () => ({
  DoctorEmergencyQueue: () => null,
}));

vi.mock('../components/WristbandScannerModal', () => ({
  default: () => null,
}));

const encounterRow = {
  id: 701,
  encounter_number: 'ENC-2026-0701',
  patient_id: 42,
  first_name: 'Abebe',
  last_name: 'Bikila',
  gender: 'male',
  status: 'in_consultation',
  department_name: 'General Medicine',
};

vi.mock('../services/api', () => ({
  default: {
    get: vi.fn((url: string) => {
      if (url === '/encounters/doctor-queue') {
        return Promise.resolve({ data: { success: true, data: { encounters: [encounterRow] } } });
      }
      if (url === '/encounters/701') {
        return Promise.resolve({
          data: {
            success: true,
            data: {
              encounter: encounterRow,
              prescriptions: [],
              labTests: [],
              radiologyOrders: [],
              procedureOrders: [],
              billing: { invoice: null, items: [] },
            },
          },
        });
      }
      if (url === '/services') {
        return Promise.resolve({ data: { success: true, data: { services: [] } } });
      }
      if (url.includes('/allergies')) {
        return Promise.resolve({ data: { success: true, data: { allergies: [] } } });
      }
      if (url.includes('/consultations/')) {
        return Promise.resolve({ data: { success: true, data: { addenda: [] } } });
      }
      if (url.startsWith('/admissions')) {
        return Promise.resolve({ data: { success: true, data: { admissions: [] } } });
      }
      return Promise.resolve({ data: { success: true, data: {} } });
    }),
    post: vi.fn().mockResolvedValue({ data: { success: true, data: {} } }),
    put: vi.fn().mockResolvedValue({ data: { success: true, data: {} } }),
  },
}));

describe('DoctorConsultationPage clinical section tabs', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.keys(socketListeners).forEach((k) => delete socketListeners[k]);
  });

  it('switches to Prescriptions, Lab Tests, Radiology, and Admission (without Procedures or Billing or Order-Billing calls) even with ?patient_id=42 and queue socket updates', async () => {
    const api = (await import('../services/api')).default;
    render(
      <MemoryRouter initialEntries={['/consultation?patient_id=42']}>
        <DoctorConsultationPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getAllByText('Abebe Bikila').length).toBeGreaterThanOrEqual(1);
    });

    // Procedures and Billing tabs must not exist
    expect(screen.queryByRole('button', { name: /^Procedures/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Billing/i })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Prescriptions/i }));
    expect(screen.getByText(/Add Prescription/i)).toBeInTheDocument();

    // Simulate live socket queue refresh while doctor is on another tab
    await act(async () => {
      (socketListeners['opd-queue-update'] || []).forEach((cb) => cb());
    });
    expect(screen.getByText(/Add Prescription/i)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Lab Tests/i }));
    expect(screen.getByText(/Order Laboratory Test/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /\+ Order Lab Test/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Order & Bill/i })).not.toBeInTheDocument();

    await userEvent.type(screen.getByPlaceholderText(/Complete Blood Count/i), 'Complete Blood Count (CBC)');
    await userEvent.click(screen.getByRole('button', { name: /\+ Order Lab Test/i }));
    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith(
        '/lab-tests',
        expect.objectContaining({ patient_id: 42, encounter_id: 701, test_name: 'Complete Blood Count (CBC)' })
      );
    });
    expect(api.post).not.toHaveBeenCalledWith('/invoices/clinical', expect.anything());

    await userEvent.click(screen.getByRole('button', { name: /Radiology/i }));
    expect(screen.getByText(/Order Radiology Examination/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /\+ Order Radiology/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Order & Bill/i })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /^Admission/i }));
    expect(screen.getByText(/Request Inpatient Admission/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Send Admission Request/i })).toBeInTheDocument();
  });
});
