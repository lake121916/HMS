import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRightLeft, Printer, CheckCircle2, XCircle, Loader2, ShieldAlert,
  Truck, Building2, Phone, Clock, AlertTriangle, Send, History
} from 'lucide-react';
import api from '../../services/api';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';

interface ReferralRecord {
  id: number;
  patient_id: number;
  encounter_id: number;
  referral_source?: string;
  priority: string;
  urgency?: string;
  status: string;
  receiving_facility?: string;
  specialty?: string;
  reason?: string;
  clinical_findings?: string;
  diagnosis?: string;
  icd_code?: string;
  treatment_provided?: string;
  relevant_lab_summary?: string;
  relevant_radiology_summary?: string;
  notes?: string;
  receiving_contact_person?: string;
  receiving_contact_phone?: string;
  accepted_by_facility?: boolean;
  accepted_at?: string;
  accepted_notes?: string;
  transport_mode?: string;
  escort_name?: string;
  transport_status?: string;
  transport_notes?: string;
  handover_summary?: string;
  transfer_confirmed_by_name?: string;
  transfer_confirmed_at?: string;
  cancelled_by_name?: string;
  cancelled_at?: string;
  cancellation_reason?: string;
  referring_doctor_name?: string;
  referring_doctor_specialization?: string;
  coordinated_by_name?: string;
  created_at: string;
}

interface EmergencyReferralPanelProps {
  encounterId: number;
  patientId: number;
  defaultDiagnosis?: string;
  defaultIcdCode?: string;
  defaultTreatment?: string;
  defaultNotes?: string;
  onUpdated?: () => void;
}

const STATUS_BADGE: Record<string, string> = {
  pending: 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:border-amber-800',
  awaiting_acceptance: 'bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-950/50 dark:text-blue-200 dark:border-blue-800',
  accepted: 'bg-indigo-100 text-indigo-800 border-indigo-300 dark:bg-indigo-950/50 dark:text-indigo-200 dark:border-indigo-800',
  transport_arranged: 'bg-cyan-100 text-cyan-800 border-cyan-300 dark:bg-cyan-950/50 dark:text-cyan-200 dark:border-cyan-800',
  transferred: 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-800',
  cancelled: 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/50 dark:text-rose-200 dark:border-rose-800',
};

const escHtml = (value: unknown) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export const EmergencyReferralPanel: React.FC<EmergencyReferralPanelProps> = ({
  encounterId,
  patientId,
  defaultDiagnosis = '',
  defaultIcdCode = '',
  defaultTreatment = '',
  defaultNotes = '',
  onUpdated,
}) => {
  const { user } = useAuth();
  const { showToast } = useToast();
  const role = user?.role || '';
  const canInitiate = ['doctor', 'admin', 'super_admin'].includes(role);
  const canCoordinate = ['doctor', 'nurse', 'receptionist', 'admin', 'super_admin', 'hospital_manager'].includes(role);
  const canConfirmTransfer = ['doctor', 'nurse', 'admin', 'super_admin', 'hospital_manager'].includes(role);
  const canCancel = ['doctor', 'admin', 'super_admin', 'hospital_manager'].includes(role);

  const [loading, setLoading] = useState(true);
  const [referrals, setReferrals] = useState<ReferralRecord[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const [form, setForm] = useState({
    receiving_facility: '',
    specialty: '',
    priority: 'emergency',
    reason: '',
    diagnosis: defaultDiagnosis,
    icd_code: defaultIcdCode,
    clinical_findings: '',
    treatment_provided: defaultTreatment,
    relevant_lab_summary: '',
    relevant_radiology_summary: '',
    notes: defaultNotes,
    receiving_contact_person: '',
    receiving_contact_phone: '',
  });

  const [coordForm, setCoordForm] = useState({
    receiving_contact_person: '',
    receiving_contact_phone: '',
    accepted_by_facility: false,
    accepted_notes: '',
    transport_mode: 'hospital_ambulance',
    escort_name: '',
    transport_status: 'arranged',
    transport_notes: '',
  });

  const [handoverSummary, setHandoverSummary] = useState('');
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [showCancelBox, setShowCancelBox] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [printingId, setPrintingId] = useState<number | null>(null);

  const loadReferrals = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get(`/referrals/encounter/${encounterId}`);
      const list: ReferralRecord[] = res.data?.data?.referrals || [];
      setReferrals(list);
      const active = list.find((r) => !['transferred', 'cancelled', 'completed'].includes(String(r.status).toLowerCase()));
      if (active) {
        setCoordForm({
          receiving_contact_person: active.receiving_contact_person || '',
          receiving_contact_phone: active.receiving_contact_phone || '',
          accepted_by_facility: Boolean(active.accepted_by_facility),
          accepted_notes: active.accepted_notes || '',
          transport_mode: active.transport_mode || 'hospital_ambulance',
          escort_name: active.escort_name || '',
          transport_status: active.transport_status || 'arranged',
          transport_notes: active.transport_notes || '',
        });
      }
    } catch {
      setReferrals([]);
    } finally {
      setLoading(false);
    }
  }, [encounterId]);

  useEffect(() => {
    loadReferrals();
  }, [loadReferrals]);

  useEffect(() => {
    setForm((prev) => ({
      ...prev,
      diagnosis: prev.diagnosis || defaultDiagnosis,
      icd_code: prev.icd_code || defaultIcdCode,
      treatment_provided: prev.treatment_provided || defaultTreatment,
    }));
  }, [defaultDiagnosis, defaultIcdCode, defaultTreatment]);

  const activeReferral = referrals.find(
    (r) => !['transferred', 'cancelled', 'completed'].includes(String(r.status).toLowerCase())
  );

  const handleInitiate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await api.post('/referrals/emergency', {
        patient_id: patientId,
        encounter_id: encounterId,
        ...form,
      });
      showToast('success', res.data?.message || 'Emergency referral initiated');
      await loadReferrals();
      onUpdated?.();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to initiate referral');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCoordinate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeReferral || submitting) return;
    setSubmitting(true);
    try {
      const res = await api.put(`/referrals/${activeReferral.id}/coordinate`, coordForm);
      showToast('success', res.data?.message || 'Coordination saved');
      await loadReferrals();
      onUpdated?.();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to update coordination');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeReferral || !confirmChecked || submitting) return;
    setSubmitting(true);
    try {
      const res = await api.post(`/referrals/${activeReferral.id}/confirm-transfer`, {
        handover_summary: handoverSummary.trim() || undefined,
        escort_name: coordForm.escort_name || undefined,
        transport_mode: coordForm.transport_mode || undefined,
        transport_notes: coordForm.transport_notes || undefined,
      });
      showToast('success', res.data?.message || 'Physical transfer confirmed — status is now Transferred');
      setConfirmChecked(false);
      setHandoverSummary('');
      await loadReferrals();
      onUpdated?.();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to confirm physical transfer');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancel = async () => {
    if (!activeReferral || cancelReason.trim().length < 3 || submitting) return;
    setSubmitting(true);
    try {
      const res = await api.post(`/referrals/${activeReferral.id}/cancel`, {
        cancellation_reason: cancelReason.trim(),
      });
      showToast('success', res.data?.message || 'Referral cancelled');
      setShowCancelBox(false);
      setCancelReason('');
      await loadReferrals();
      onUpdated?.();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to cancel referral');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePrintDocument = async (referralId: number) => {
    setPrintingId(referralId);
    try {
      const res = await api.get(`/referrals/${referralId}/document`);
      const { hospital, referral, snapshot } = res.data?.data || {};
      if (!referral) throw new Error('Referral document data unavailable');

      const win = window.open('', '_blank', 'width=860,height=920');
      if (!win) {
        showToast('error', 'Popup blocked — allow popups to print the referral document.');
        return;
      }

      const v = snapshot?.latestVitals;
      const vitalsText = v
        ? [
            v.blood_pressure_systolic ? `BP: ${v.blood_pressure_systolic}/${v.blood_pressure_diastolic} mmHg` : null,
            v.heart_rate ? `HR: ${v.heart_rate} bpm` : null,
            v.respiratory_rate ? `RR: ${v.respiratory_rate}/min` : null,
            v.oxygen_saturation ? `SpO2: ${v.oxygen_saturation}%` : null,
            v.temperature ? `Temp: ${v.temperature}°C` : null,
          ].filter(Boolean).join('  |  ')
        : 'Not recorded';

      const labText = referral.relevant_lab_summary || snapshot?.labSummary || 'None recorded';
      const radText = referral.relevant_radiology_summary || snapshot?.radSummary || 'None recorded';

      win.document.write(`<!doctype html><html><head><title>Referral Letter #${escHtml(referral.id)}</title>
        <style>
          body{font-family:Arial,Helvetica,sans-serif;color:#0f172a;margin:32px;line-height:1.45;font-size:13px}
          .hdr{border-bottom:3px solid #0b4bb3;padding-bottom:12px;margin-bottom:18px;display:flex;justify-content:space-between;align-items:flex-end}
          h1{margin:0;color:#0b4bb3;font-size:20px}
          .sub{color:#475569;font-size:12px}
          .badge{background:#dc2626;color:#fff;padding:3px 10px;border-radius:12px;font-weight:bold;font-size:11px;text-transform:uppercase}
          .grid{display:grid;grid-template-columns:1fr 1fr;gap:8px 18px;background:#f8fafc;border:1px solid #cbd5e1;padding:12px;border-radius:8px;margin-bottom:14px}
          .sec{margin-bottom:12px}
          .sec h3{margin:0 0 4px;font-size:12px;text-transform:uppercase;color:#0b4bb3;letter-spacing:.04em;border-bottom:1px solid #e2e8f0;padding-bottom:2px}
          .box{white-space:pre-wrap;background:#fff;border:1px solid #e2e8f0;padding:8px 10px;border-radius:6px}
          .sig{margin-top:28px;display:flex;justify-content:space-between;gap:24px}
          .sig div{flex:1;border-top:1px solid #334155;padding-top:6px;font-size:12px}
          @media print{.noprint{display:none}}
        </style></head><body>
        <div class="noprint" style="text-align:right;margin-bottom:12px">
          <button onclick="window.print()" style="background:#0b4bb3;color:#fff;border:none;padding:8px 16px;border-radius:6px;cursor:pointer;font-weight:bold">Print Referral Letter</button>
        </div>
        <div class="hdr">
          <div>
            <h1>${escHtml(hospital?.name || 'Alem Ketema Enat General Hospital')}</h1>
            <div class="sub">${escHtml(hospital?.department || 'Emergency Department')} · ${escHtml(hospital?.location || 'Alem Ketema, Ethiopia')}</div>
          </div>
          <div style="text-align:right">
            <span class="badge">${escHtml(referral.priority || referral.urgency || 'EMERGENCY')} REFERRAL</span>
            <div class="sub" style="margin-top:4px">Ref #${escHtml(referral.id)} · ${escHtml(new Date(referral.created_at).toLocaleString())}</div>
          </div>
        </div>
        <div class="grid">
          <div><strong>Patient Name:</strong> ${escHtml(referral.first_name)} ${escHtml(referral.last_name)}</div>
          <div><strong>Patient ID / MRN:</strong> ${escHtml(referral.mrn)}</div>
          <div><strong>Sex / Age:</strong> ${escHtml(referral.gender || 'Unknown')} / ${escHtml(referral.date_of_birth ? String(referral.date_of_birth).slice(0, 10) : (referral.estimated_age ? `~${referral.estimated_age} yrs` : 'Unknown'))}</div>
          <div><strong>Encounter #:</strong> ${escHtml(referral.encounter_number || `#${referral.encounter_id}`)}</div>
          <div><strong>Blood Group:</strong> ${escHtml(referral.blood_type || 'Unknown')}</div>
          <div><strong>Allergies:</strong> <span style="color:#b91c1c;font-weight:bold">${escHtml(referral.allergies || 'None recorded')}</span></div>
          <div><strong>Receiving Facility:</strong> ${escHtml(referral.receiving_facility)}</div>
          <div><strong>Required Specialty:</strong> ${escHtml(referral.specialty || 'Emergency / Specialist Care')}</div>
        </div>
        <div class="sec"><h3>Diagnosis &amp; ICD-10</h3><div class="box">${escHtml(referral.diagnosis || snapshot?.diagnosis || 'Pending final diagnosis')}${referral.icd_code ? ` (${escHtml(referral.icd_code)})` : ''}</div></div>
        <div class="sec"><h3>Reason for Referral</h3><div class="box">${escHtml(referral.reason)}</div></div>
        <div class="sec"><h3>Clinical Findings &amp; Latest Vitals</h3><div class="box"><strong>Vitals:</strong> ${escHtml(vitalsText)}\n${escHtml(referral.clinical_findings || referral.clinical_summary || '')}</div></div>
        <div class="sec"><h3>Treatment &amp; Stabilization Provided</h3><div class="box">${escHtml(referral.treatment_provided || snapshot?.treatment_plan || 'Initial emergency stabilization provided')}</div></div>
        <div class="sec"><h3>Laboratory Results</h3><div class="box">${escHtml(labText)}</div></div>
        <div class="sec"><h3>Radiology / Imaging Reports</h3><div class="box">${escHtml(radText)}</div></div>
        <div class="sec"><h3>Coordination &amp; Transport</h3><div class="box">Status: ${escHtml(String(referral.status).replace(/_/g, ' ').toUpperCase())} | Accepted: ${referral.accepted_by_facility ? 'YES' : 'Pending'} | Contact: ${escHtml(referral.receiving_contact_person || '—')} ${escHtml(referral.receiving_contact_phone || '')}\nTransport: ${escHtml(referral.transport_mode || 'TBD')} | Escort: ${escHtml(referral.escort_name || 'TBD')}\nHandover: ${escHtml(referral.handover_summary || 'Pending physical transfer confirmation')}</div></div>
        <div class="sig">
          <div><strong>Referring Physician:</strong> ${escHtml(referral.referring_doctor_name ? `Dr. ${referral.referring_doctor_name}` : 'Attending Physician')}<br/>${escHtml(referral.referring_doctor_specialization || '')} ${escHtml(referral.referring_doctor_phone || '')}</div>
          <div><strong>Receiving Facility / Handover Signature:</strong><br/>Date &amp; Time: ________________________</div>
        </div>
      </body></html>`);
      win.document.close();
    } catch (err: any) {
      showToast('error', err?.response?.data?.message || 'Failed to generate printable referral document');
    } finally {
      setPrintingId(null);
    }
  };

  if (loading) {
    return (
      <div className="py-10 text-center text-xs text-muted-foreground flex items-center justify-center gap-2">
        <Loader2 className="w-4 h-4 animate-spin text-primary" /> Loading referral records...
      </div>
    );
  }

  return (
    <div className="space-y-4 text-xs">
      {/* Active Referral Card */}
      {activeReferral ? (
        <div className="space-y-4">
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <div>
              <strong>Patient remains under Alem Ketema Enat Hospital responsibility.</strong>
              <p className="mt-0.5 text-[11px]">
                Encounter status will only change to <strong>Transferred</strong> after physical handover is confirmed below. Do not pause urgent stabilization while coordinating transport.
              </p>
            </div>
          </div>

          <div className="p-4 rounded-xl border border-border bg-background space-y-3">
            <div className="flex items-start justify-between gap-2 flex-wrap">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-extrabold text-sm text-foreground flex items-center gap-1.5">
                    <Building2 className="w-4 h-4 text-primary" /> {activeReferral.receiving_facility}
                  </span>
                  <span className={`px-2 py-0.5 rounded-full border text-[10px] font-extrabold uppercase ${STATUS_BADGE[activeReferral.status] || STATUS_BADGE.pending}`}>
                    {activeReferral.status.replace(/_/g, ' ')}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-extrabold uppercase">
                    {activeReferral.priority}
                  </span>
                </div>
                <p className="text-muted-foreground mt-1">
                  Specialty: <strong className="text-foreground">{activeReferral.specialty || '—'}</strong> · Ref #{activeReferral.id} · Issued {new Date(activeReferral.created_at).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => handlePrintDocument(activeReferral.id)}
                disabled={printingId === activeReferral.id}
                className="h-8 px-3 rounded-lg bg-primary hover:bg-primary/90 text-primary-foreground font-bold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {printingId === activeReferral.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
                <span>Print Referral Letter</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-border">
              <div><span className="text-muted-foreground font-semibold">Reason:</span> <span className="text-foreground">{activeReferral.reason}</span></div>
              <div><span className="text-muted-foreground font-semibold">Diagnosis:</span> <span className="text-foreground">{activeReferral.diagnosis || '—'} {activeReferral.icd_code ? `(${activeReferral.icd_code})` : ''}</span></div>
              {activeReferral.treatment_provided && (
                <div className="sm:col-span-2"><span className="text-muted-foreground font-semibold">Treatment Provided:</span> <span className="text-foreground">{activeReferral.treatment_provided}</span></div>
              )}
              {activeReferral.relevant_lab_summary && (
                <div className="sm:col-span-2"><span className="text-muted-foreground font-semibold">Lab Summary:</span> <pre className="whitespace-pre-wrap font-sans text-foreground mt-0.5">{activeReferral.relevant_lab_summary}</pre></div>
              )}
              {activeReferral.relevant_radiology_summary && (
                <div className="sm:col-span-2"><span className="text-muted-foreground font-semibold">Radiology Summary:</span> <pre className="whitespace-pre-wrap font-sans text-foreground mt-0.5">{activeReferral.relevant_radiology_summary}</pre></div>
              )}
            </div>
          </div>

          {/* Step 2: Coordination — Acceptance & Transportation */}
          {canCoordinate && (
            <form onSubmit={handleCoordinate} className="p-4 rounded-xl border border-border bg-muted/30 space-y-3">
              <h4 className="font-extrabold text-sm text-foreground flex items-center gap-1.5">
                <Truck className="w-4 h-4 text-primary" /> Coordinate Receiving Acceptance &amp; Transport
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-semibold mb-1">Receiving Contact Person</label>
                  <input value={coordForm.receiving_contact_person} onChange={(e) => setCoordForm((f) => ({ ...f, receiving_contact_person: e.target.value }))} placeholder="Dr. / Coordinator name" className="w-full h-9 px-3 rounded-lg border border-border bg-background" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Contact Phone</label>
                  <input value={coordForm.receiving_contact_phone} onChange={(e) => setCoordForm((f) => ({ ...f, receiving_contact_phone: e.target.value }))} placeholder="+251..." className="w-full h-9 px-3 rounded-lg border border-border bg-background" />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Transport Mode</label>
                  <select value={coordForm.transport_mode} onChange={(e) => setCoordForm((f) => ({ ...f, transport_mode: e.target.value }))} className="w-full h-9 px-3 rounded-lg border border-border bg-background">
                    <option value="hospital_ambulance">Hospital Ambulance</option>
                    <option value="regional_ambulance">Regional / Red Cross Ambulance</option>
                    <option value="private_vehicle">Private Vehicle</option>
                    <option value="air_ambulance">Air Ambulance</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold mb-1">Escorting Clinician</label>
                  <input value={coordForm.escort_name} onChange={(e) => setCoordForm((f) => ({ ...f, escort_name: e.target.value }))} placeholder="Nurse / Doctor escort" className="w-full h-9 px-3 rounded-lg border border-border bg-background" />
                </div>
              </div>
              <label className="flex items-center gap-2 font-bold text-indigo-800 dark:text-indigo-200 cursor-pointer">
                <input type="checkbox" checked={coordForm.accepted_by_facility} onChange={(e) => setCoordForm((f) => ({ ...f, accepted_by_facility: e.target.checked }))} />
                <span>Receiving facility has accepted the patient</span>
              </label>
              <button type="submit" disabled={submitting} className="h-9 px-4 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-bold inline-flex items-center gap-1.5 cursor-pointer">
                <Phone className="w-3.5 h-3.5" /> Save Coordination Update
              </button>
            </form>
          )}

          {/* Step 3: Confirm Physical Transfer */}
          {canConfirmTransfer && (
            <form onSubmit={handleConfirmTransfer} className="p-4 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/25 space-y-3">
              <h4 className="font-extrabold text-sm text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" /> Confirm Physical Transfer &amp; Handover
              </h4>
              <textarea
                rows={2}
                value={handoverSummary}
                onChange={(e) => setHandoverSummary(e.target.value)}
                placeholder="Handover summary: departure condition, IV lines/O2, escort clinician, printed documents handed over..."
                className="w-full p-2.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-background"
              />
              <label className="flex items-start gap-2 font-semibold text-emerald-900 dark:text-emerald-200 cursor-pointer">
                <input type="checkbox" checked={confirmChecked} onChange={(e) => setConfirmChecked(e.target.checked)} className="mt-0.5" />
                <span>I confirm the patient has physically departed and clinical handover is complete. This updates the encounter status to <strong>Transferred</strong> and preserves the complete record.</span>
              </label>
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="submit"
                  disabled={!confirmChecked || submitting}
                  className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowRightLeft className="w-3.5 h-3.5" /> Confirm Physical Transfer
                </button>
                {canCancel && (
                  <button
                    type="button"
                    onClick={() => setShowCancelBox((v) => !v)}
                    className="h-9 px-3 rounded-lg border border-rose-300 text-rose-700 dark:text-rose-300 font-bold hover:bg-rose-50 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <XCircle className="w-3.5 h-3.5" /> Cancel Referral
                  </button>
                )}
              </div>

              {showCancelBox && canCancel && (
                <div className="pt-2 border-t border-emerald-200 space-y-2">
                  <input
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="Mandatory documented reason for cancelling referral..."
                    className="w-full h-9 px-3 rounded-lg border border-rose-300 bg-background"
                  />
                  <button
                    type="button"
                    disabled={cancelReason.trim().length < 3 || submitting}
                    onClick={handleCancel}
                    className="h-8 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold cursor-pointer"
                  >
                    Confirm Cancellation
                  </button>
                </div>
              )}
            </form>
          )}
        </div>
      ) : canInitiate ? (
        <form onSubmit={handleInitiate} className="p-4 rounded-xl border border-border bg-background space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <h4 className="font-extrabold text-sm text-foreground flex items-center gap-1.5">
              <ArrowRightLeft className="w-4 h-4 text-primary" /> Refer Emergency Patient
            </h4>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
              Doctor Authorized · Auto-attaches Lab &amp; Radiology
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block font-semibold mb-1">Receiving Hospital / Facility *</label>
              <input required value={form.receiving_facility} onChange={(e) => setForm((f) => ({ ...f, receiving_facility: e.target.value }))} placeholder="e.g., Tikur Anbessa Specialized Hospital" className="w-full h-9 px-3 rounded-lg border border-border bg-background" />
            </div>
            <div>
              <label className="block font-semibold mb-1">Required Specialty / Service *</label>
              <input required value={form.specialty} onChange={(e) => setForm((f) => ({ ...f, specialty: e.target.value }))} placeholder="e.g., Neurosurgery / ICU / Cardiology" className="w-full h-9 px-3 rounded-lg border border-border bg-background" />
            </div>
            <div>
              <label className="block font-semibold mb-1">Referral Priority *</label>
              <select value={form.priority} onChange={(e) => setForm((f) => ({ ...f, priority: e.target.value }))} className="w-full h-9 px-3 rounded-lg border border-border bg-background">
                <option value="resuscitation">Resuscitation (Immediate)</option>
                <option value="emergency">Emergency</option>
                <option value="urgent">Urgent</option>
                <option value="routine">Routine</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">ICD-10 Code (optional)</label>
              <input value={form.icd_code} onChange={(e) => setForm((f) => ({ ...f, icd_code: e.target.value }))} placeholder="e.g., I21.9" className="w-full h-9 px-3 rounded-lg border border-border bg-background" />
            </div>
          </div>

          <div>
            <label className="block font-semibold mb-1">Referral Reason *</label>
            <input required value={form.reason} onChange={(e) => setForm((f) => ({ ...f, reason: e.target.value }))} placeholder="Clinical justification for specialized care unavailable at AKEH..." className="w-full h-9 px-3 rounded-lg border border-border bg-background" />
          </div>

          <div>
            <label className="block font-semibold mb-1">Clinical Findings &amp; Examination</label>
            <textarea rows={2} value={form.clinical_findings} onChange={(e) => setForm((f) => ({ ...f, clinical_findings: e.target.value }))} placeholder="Key physical findings, GCS, hemodynamic status..." className="w-full p-2.5 rounded-lg border border-border bg-background" />
          </div>

          <div>
            <label className="block font-semibold mb-1">Treatment &amp; Stabilization Already Provided</label>
            <textarea rows={2} value={form.treatment_provided} onChange={(e) => setForm((f) => ({ ...f, treatment_provided: e.target.value }))} placeholder="IV fluids, oxygen, medications given prior to transfer..." className="w-full p-2.5 rounded-lg border border-border bg-background" />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block font-semibold mb-1">Relevant Lab Results <span className="font-normal text-muted-foreground">(auto-filled if blank)</span></label>
              <textarea rows={2} value={form.relevant_lab_summary} onChange={(e) => setForm((f) => ({ ...f, relevant_lab_summary: e.target.value }))} className="w-full p-2 rounded-lg border border-border bg-background" />
            </div>
            <div>
              <label className="block font-semibold mb-1">Radiology Reports <span className="font-normal text-muted-foreground">(auto-filled if blank)</span></label>
              <textarea rows={2} value={form.relevant_radiology_summary} onChange={(e) => setForm((f) => ({ ...f, relevant_radiology_summary: e.target.value }))} className="w-full p-2 rounded-lg border border-border bg-background" />
            </div>
          </div>

          <div className="p-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800 text-blue-900 dark:text-blue-200 flex items-center gap-2 text-[11px]">
            <AlertTriangle className="w-3.5 h-3.5 text-blue-600 shrink-0" />
            <span>Submitting this referral keeps the patient under AKEH care until physical transfer &amp; handover are confirmed.</span>
          </div>

          <button type="submit" disabled={submitting} className="w-full h-10 rounded-xl bg-primary hover:bg-primary/90 disabled:opacity-60 text-primary-foreground font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer">
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
            <span>Submit Emergency Referral Request</span>
          </button>
        </form>
      ) : (
        <div className="p-4 rounded-xl border border-border bg-muted/40 text-muted-foreground">
          No active referral for this encounter. Only an authorized physician can initiate a clinical referral.
        </div>
      )}

      {/* Referral History */}
      {referrals.length > 0 && (
        <div className="space-y-2">
          <h4 className="font-extrabold text-sm text-foreground flex items-center gap-1.5">
            <History className="w-4 h-4 text-primary" /> Referral History ({referrals.length})
          </h4>
          {referrals.map((r) => (
            <div key={r.id} className="p-3 rounded-xl border border-border bg-background flex items-start justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-bold text-foreground">#{r.id} → {r.receiving_facility || 'External Facility'}</span>
                  <span className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${STATUS_BADGE[r.status] || STATUS_BADGE.pending}`}>
                    {r.status.replace(/_/g, ' ')}
                  </span>
                </div>
                <div className="text-[11px] text-muted-foreground flex items-center gap-1.5">
                  <Clock className="w-3 h-3" /> {new Date(r.created_at).toLocaleString()} {r.specialty ? `· ${r.specialty}` : ''}
                </div>
                {r.cancellation_reason && (
                  <div className="text-[11px] text-rose-700 dark:text-rose-300 font-semibold">Cancelled: {r.cancellation_reason}</div>
                )}
                {r.transfer_confirmed_at && (
                  <div className="text-[11px] text-emerald-700 dark:text-emerald-300 font-semibold">
                    Transferred {new Date(r.transfer_confirmed_at).toLocaleString()} {r.transfer_confirmed_by_name ? `by ${r.transfer_confirmed_by_name}` : ''}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => handlePrintDocument(r.id)}
                className="h-7 px-2.5 rounded-lg border border-border hover:bg-muted font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
              >
                <Printer className="w-3 h-3" /> Print
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default EmergencyReferralPanel;
