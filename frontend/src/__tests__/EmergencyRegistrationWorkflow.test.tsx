import '@testing-library/jest-dom/vitest';
import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import ReceptionistWorkflow from '../pages/ReceptionistWorkflow';

vi.mock('../services/api', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  },
}));

vi.mock('../contexts/ToastContext', () => ({
  useToast: () => ({
    showToast: vi.fn(),
  }),
}));

import api from '../services/api';

describe('Emergency Patient Registration Frontend Workflow', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const mockGet = api.get as unknown as ReturnType<typeof vi.fn>;
    mockGet.mockImplementation((url: string) => {
      if (url.startsWith('/patients/emergency/incomplete')) {
        return Promise.resolve({
          data: {
            data: {
              patients: [
                {
                  id: 89,
                  mrn: 'UNIDENTIFIED-001',
                  temporary_mrn: 'UNIDENTIFIED-001',
                  is_unidentified: true,
                  registration_incomplete: true,
                  first_name: 'Unidentified',
                  last_name: 'UNIDENTIFIED-001',
                  gender: 'unknown',
                },
              ],
            },
          },
        });
      }
      if (url.startsWith('/patients')) {
        return Promise.resolve({
          data: {
            data: {
              patients: [
                {
                  id: 42,
                  mrn: 'PAT-0042',
                  first_name: 'Abebe',
                  last_name: 'Bikila',
                  date_of_birth: '1988-02-14',
                  gender: 'male',
                  phone: '0911223344',
                },
              ],
            },
          },
        });
      }
      if (url.startsWith('/encounters')) {
        return Promise.resolve({ data: { data: { encounters: [] } } });
      }
      if (url.startsWith('/invoices')) {
        return Promise.resolve({ data: { data: { invoices: [] } } });
      }
      return Promise.resolve({ data: { data: {} } });
    });
  });

  it('displays Emergency Intake action and pending emergency follow-up queue, and supports quick existing check-in + unidentified ID registration', async () => {
    const user = userEvent.setup();
    const mockPost = api.post as unknown as ReturnType<typeof vi.fn>;
    mockPost.mockResolvedValue({
      data: {
        success: true,
        data: {
          mode: 'unidentified',
          tempMrn: 'UNIDENTIFIED-002',
          patient: { id: 90, first_name: 'Unidentified', last_name: 'UNIDENTIFIED-002', mrn: 'UNIDENTIFIED-002' },
          encounter: { id: 805, encounter_number: 'ENC-20261227-0805', status: 'waiting_for_triage' },
        },
      },
    });

    render(
      <MemoryRouter>
        <ReceptionistWorkflow />
      </MemoryRouter>
    );

    const emergencyBtn = await screen.findByRole('button', { name: /Emergency Intake/i });
    expect(emergencyBtn).toBeInTheDocument();

    // Unidentified follow-up bar is visible so staff can complete info later
    expect(await screen.findByText(/Pending Profile Completion \/ Identity Linking/i)).toBeInTheDocument();
    expect(screen.getAllByText(/UNIDENTIFIED-001/).length).toBeGreaterThan(0);

    // Open Fast Emergency Intake modal
    await user.click(emergencyBtn);
    expect(await screen.findByText(/Fast Emergency Patient Intake/i)).toBeInTheDocument();

    // Search for existing patient before registering new one
    const searchInput = screen.getByLabelText(/Quick search existing patient for emergency/i);
    await user.type(searchInput, 'Abebe');

    await waitFor(() => {
      expect(screen.getByText('Abebe Bikila')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Emergency Triage Now/i })).toBeInTheDocument();

    // Switch to Unidentified / Unconscious mode and submit directly without DOB or ID
    await user.click(screen.getByRole('button', { name: /Unidentified \/ Unconscious/i }));
    await user.click(screen.getByRole('button', { name: /Assign UNIDENTIFIED ID & Send to Triage/i }));

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        '/patients/emergency-register',
        expect.objectContaining({ mode: 'unidentified' }),
        expect.any(Object)
      );
    });
  });

  it('allows opening Complete Demographics / Link Permanent Patient modal from the follow-up queue', async () => {
    const user = userEvent.setup();
    const mockPut = api.put as unknown as ReturnType<typeof vi.fn>;
    mockPut.mockResolvedValue({ data: { success: true, data: { id: 89 } } });

    render(
      <MemoryRouter>
        <ReceptionistWorkflow />
      </MemoryRouter>
    );

    const completeLinkBtn = await screen.findByRole('button', { name: /UNIDENTIFIED-001/i });
    await user.click(completeLinkBtn);

    expect(await screen.findByText(/Complete Emergency Record or Link Permanent Patient/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Link to Existing Permanent Patient/i })).toBeInTheDocument();

    const firstNameInput = screen.getByPlaceholderText('First name');
    await user.type(firstNameInput, 'Selamawit');
    await user.click(screen.getByRole('button', { name: /Save & Update Patient Profile/i }));

    await waitFor(() => {
      expect(mockPut).toHaveBeenCalledWith(
        '/patients/89',
        expect.objectContaining({ firstName: 'Selamawit' })
      );
    });
  });
});
