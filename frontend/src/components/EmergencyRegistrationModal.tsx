import React, { useEffect, useState } from 'react';
import {
  Siren,
  Search,
  UserCheck,
  UserPlus,
  HelpCircle,
  Loader2,
  X,
  ArrowRight,
  Clock,
  ShieldAlert,
  Phone,
  CheckCircle2,
  AlertTriangle
} from 'lucide-react';
import api from '../services/api';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useToast } from '../contexts/ToastContext';

interface SearchPatient {
  id: number;
  mrn?: string;
  temporary_mrn?: string | null;
  is_unidentified?: boolean;
  first_name: string;
  last_name: string;
  date_of_birth?: string | null;
  estimated_age?: number | null;
  gender?: string | null;
  phone?: string | null;
  active_encounter_id?: number | null;
  active_encounter_number?: string | null;
  active_encounter_status?: string | null;
}

export interface EmergencyRegistrationSuccessPayload {
  mode: 'existing' | 'identified' | 'unidentified';
  patient: any;
  encounter: any;
  invoice?: any;
  qr?: any;
  tempMrn?: string | null;
  existingActiveEncounter?: boolean;
}

interface EmergencyRegistrationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (payload: EmergencyRegistrationSuccessPayload) => void;
}

const EmergencyRegistrationModal: React.FC<EmergencyRegistrationModalProps> = ({
  isOpen,
  onClose,
  onSuccess
}) => {
  const { showToast } = useToast();
  const [searchQuery, setSearchQuery] = useState('');
  const debouncedSearch = useDebouncedValue(searchQuery, 200);
  const [searchResults, setSearchResults] = useState<SearchPatient[]>([]);
  const [searching, setSearching] = useState(false);

  const [mode, setMode] = useState<'identified' | 'unidentified'>('identified');
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [estimatedAge, setEstimatedAge] = useState('');
  const [gender, setGender] = useState<'unknown' | 'male' | 'female' | 'other'>('unknown');
  const [phone, setPhone] = useState('');
  const [emergencyContactName, setEmergencyContactName] = useState('');
  const [emergencyContactPhone, setEmergencyContactPhone] = useState('');
  const [arrivalMethod, setArrivalMethod] = useState('walk_in');
  const [chiefComplaint, setChiefComplaint] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [checkingInPatientId, setCheckingInPatientId] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [duplicateMatches, setDuplicateMatches] = useState<SearchPatient[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg('');
    setDuplicateMatches([]);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const q = debouncedSearch.trim();
    if (!q) {
      setSearchResults([]);
      return;
    }
    let cancelled = false;
    const runSearch = async () => {
      setSearching(true);
      try {
        const res = await api.get(`/patients?search=${encodeURIComponent(q)}&limit=8`);
        if (!cancelled) {
          setSearchResults(res.data?.data?.patients || []);
        }
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    };
    runSearch();
    return () => {
      cancelled = true;
    };
  }, [isOpen, debouncedSearch]);

  if (!isOpen) return null;

  const resetForm = () => {
    setSearchQuery('');
    setSearchResults([]);
    setMode('identified');
    setFirstName('');
    setLastName('');
    setDateOfBirth('');
    setEstimatedAge('');
    setGender('unknown');
    setPhone('');
    setEmergencyContactName('');
    setEmergencyContactPhone('');
    setArrivalMethod('walk_in');
    setChiefComplaint('');
    setErrorMsg('');
    setDuplicateMatches([]);
  };

  const handleClose = () => {
    if (submitting || checkingInPatientId) return;
    resetForm();
    onClose();
  };

  const handleExistingEmergencyCheckIn = async (patient: SearchPatient) => {
    if (checkingInPatientId || submitting) return;
    setCheckingInPatientId(patient.id);
    setErrorMsg('');
    try {
      const idemKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `emg-existing-${patient.id}-${Date.now()}`;
      const res = await api.post(
        '/patients/emergency-register',
        {
          mode: 'existing',
          existing_patient_id: patient.id,
          arrival_method: arrivalMethod,
          chief_complaint: chiefComplaint.trim() || undefined,
          idempotency_key: idemKey
        },
        { headers: { 'X-Idempotency-Key': idemKey } }
      );
      const payload = res.data?.data as EmergencyRegistrationSuccessPayload;
      showToast(
        'success',
        `${patient.first_name} ${patient.last_name} sent immediately to Emergency Triage (${payload.encounter?.encounter_number || 'Active'})`
      );
      resetForm();
      onSuccess(payload);
    } catch (err: any) {
      const msg = err?.response?.data?.message || 'Failed to check in patient for emergency triage';
      setErrorMsg(msg);
      showToast('error', msg);
    } finally {
      setCheckingInPatientId(null);
    }
  };

  const handleEmergencySubmit = async (allowDuplicate = false) => {
    if (submitting || checkingInPatientId) return;
    setErrorMsg('');

    if (mode === 'identified') {
      const hasMinimalDetail = Boolean(
        firstName.trim() ||
        lastName.trim() ||
        phone.trim() ||
        chiefComplaint.trim() ||
        dateOfBirth ||
        estimatedAge.trim()
      );
      if (!hasMinimalDetail) {
        setErrorMsg('Enter any known detail (name, phone, age/DOB, or emergency complaint) or switch to Unidentified / Unconscious mode.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const idemKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `emg-new-${Date.now()}`;

      const body =
        mode === 'unidentified'
          ? {
              mode: 'unidentified',
              estimated_age: estimatedAge ? parseInt(estimatedAge, 10) : null,
              gender,
              arrival_method: arrivalMethod,
              chief_complaint: chiefComplaint.trim() || 'Unconscious / Unknown Emergency Arrival',
              idempotency_key: idemKey
            }
          : {
              mode: 'identified',
              first_name: firstName.trim() || undefined,
              last_name: lastName.trim() || undefined,
              date_of_birth: dateOfBirth || null,
              estimated_age: estimatedAge ? parseInt(estimatedAge, 10) : null,
              gender,
              phone: phone.trim() || undefined,
              emergency_contact_name: emergencyContactName.trim() || undefined,
              emergency_contact_phone: emergencyContactPhone.trim() || undefined,
              arrival_method: arrivalMethod,
              chief_complaint: chiefComplaint.trim() || undefined,
              allow_duplicate: allowDuplicate,
              idempotency_key: idemKey
            };

      const res = await api.post('/patients/emergency-register', body, {
        headers: { 'X-Idempotency-Key': idemKey }
      });

      const payload = res.data?.data as EmergencyRegistrationSuccessPayload;
      const badgeLabel = payload.tempMrn || payload.patient?.mrn || `PAT-${payload.patient?.id}`;
      showToast(
        'success',
        `Emergency patient ${badgeLabel} queued in Emergency Triage (${payload.encounter?.encounter_number || ''}). Fees deferred.`
      );
      resetForm();
      onSuccess(payload);
    } catch (err: any) {
      const code = err?.response?.data?.code;
      const msg = err?.response?.data?.message || 'Emergency registration failed';
      if (err?.response?.status === 409 && code === 'DUPLICATE_PATIENT') {
        setDuplicateMatches(err.response.data?.data?.duplicates || []);
        setErrorMsg(msg);
      } else {
        setErrorMsg(msg);
        showToast('error', msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[130] bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="emergency-intake-modal-title"
    >
      <div className="w-full max-w-3xl bg-white dark:bg-slate-900 rounded-2xl border border-rose-200 dark:border-rose-900/60 shadow-2xl overflow-hidden my-4">
        {/* Urgent Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-rose-600 via-rose-600 to-orange-600 text-white flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 border border-white/25 flex items-center justify-center shrink-0">
              <Siren className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 id="emergency-intake-modal-title" className="text-base sm:text-lg font-extrabold tracking-tight">
                Fast Emergency Patient Intake
              </h2>
              <p className="text-xs text-rose-100 mt-0.5">
                Immediate triage routing — missing demographics &amp; registration fees are deferred until stabilized.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition cursor-pointer shrink-0"
            aria-label="Close Emergency Intake"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-5 max-h-[82vh] overflow-y-auto">
          {/* Clinical Non-Delay Guarantee */}
          <div className="px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/70 flex items-center gap-2.5 text-xs text-amber-900 dark:text-amber-200">
            <ShieldAlert className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span>
              <strong>Zero-Delay Protocol:</strong> Emergency treatment is never delayed by ID verification, incomplete demographics, or payment. Auto-creates emergency encounter &amp; alerts triage nurses immediately.
            </span>
          </div>

          {errorMsg && (
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-800 dark:text-rose-200 space-y-2.5">
              <div className="flex items-start gap-2 font-semibold">
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
              {duplicateMatches.length > 0 && (
                <div className="space-y-2 pt-1">
                  {duplicateMatches.map((dup) => (
                    <div
                      key={dup.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white dark:bg-slate-900 border border-rose-200/80 dark:border-rose-800"
                    >
                      <div className="text-xs">
                        <span className="font-bold text-slate-900 dark:text-white">
                          {dup.first_name} {dup.last_name}
                        </span>{' '}
                        <span className="text-slate-500">({dup.temporary_mrn || dup.mrn || `PAT-${dup.id}`})</span>
                        {dup.phone && <span className="text-slate-500"> · {dup.phone}</span>}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleExistingEmergencyCheckIn(dup)}
                        disabled={Boolean(checkingInPatientId)}
                        className="h-7 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>Use Existing &amp; Send to Triage</span>
                      </button>
                    </div>
                  ))}
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => handleEmergencySubmit(true)}
                      disabled={submitting}
                      className="text-[11px] font-bold text-rose-700 dark:text-rose-300 underline cursor-pointer"
                    >
                      Not the same person — create separate emergency record anyway
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Step 1: Quick Search Existing Patient */}
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-full bg-blue-600 text-white text-[11px] font-extrabold flex items-center justify-center">
                  1
                </span>
                <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                  Quick Search Existing Patient Before Creating New Record
                </h3>
              </div>
              {searching && (
                <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                  <Loader2 className="w-3 h-3 animate-spin" /> Searching...
                </span>
              )}
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search by Name, Phone, PAT-ID, or UNIDENTIFIED-001..."
                aria-label="Quick search existing patient for emergency"
                className="w-full h-10 pl-10 pr-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-rose-500/30"
              />
            </div>

            {searchQuery.trim() && (
              <div className="space-y-1.5 max-h-44 overflow-y-auto">
                {!searching && searchResults.length === 0 ? (
                  <p className="text-xs text-slate-500 px-1">
                    No matching patient found. Register below using minimal details or Unidentified ID.
                  </p>
                ) : (
                  searchResults.map((pat) => {
                    const idLabel = pat.temporary_mrn || pat.mrn || `PAT-${String(pat.id).padStart(4, '0')}`;
                    const isBusy = checkingInPatientId === pat.id;
                    return (
                      <div
                        key={pat.id}
                        className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-700"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-bold text-slate-900 dark:text-white truncate">
                              {pat.first_name} {pat.last_name}
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-[10px] font-bold text-slate-700 dark:text-slate-300">
                              {idLabel}
                            </span>
                            {pat.active_encounter_status && (
                              <span className="px-2 py-0.5 rounded-full bg-amber-50 dark:bg-amber-950/50 border border-amber-200 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                                Active: {pat.active_encounter_status}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 flex items-center gap-2 mt-0.5">
                            <span className="capitalize">{pat.gender || 'unknown'}</span>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1">
                              <Phone className="w-3 h-3" /> {pat.phone || 'No phone'}
                            </span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleExistingEmergencyCheckIn(pat)}
                          disabled={Boolean(checkingInPatientId) || submitting}
                          className="h-8 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                        >
                          {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowRight className="w-3.5 h-3.5" />}
                          <span>Emergency Triage Now</span>
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* Step 2: New Emergency Patient (Identified Minimal vs Unidentified) */}
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-full bg-rose-600 text-white text-[11px] font-extrabold flex items-center justify-center">
                  2
                </span>
                <h3 className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white">
                  Or Fast-Register New Emergency Patient
                </h3>
              </div>

              <div className="inline-flex p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                <button
                  type="button"
                  onClick={() => {
                    setMode('identified');
                    setErrorMsg('');
                    setDuplicateMatches([]);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer ${
                    mode === 'identified'
                      ? 'bg-white dark:bg-slate-900 text-rose-600 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                  }`}
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Identified (Minimal Info)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('unidentified');
                    setErrorMsg('');
                    setDuplicateMatches([]);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer ${
                    mode === 'unidentified'
                      ? 'bg-rose-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                  }`}
                >
                  <HelpCircle className="w-3.5 h-3.5" />
                  <span>Unidentified / Unconscious</span>
                </button>
              </div>
            </div>

            {mode === 'identified' ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    First Name <span className="text-slate-400 font-normal">(if known)</span>
                  </label>
                  <input
                    type="text"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    placeholder="e.g., Abebe"
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Father / Last Name <span className="text-slate-400 font-normal">(if known)</span>
                  </label>
                  <input
                    type="text"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    placeholder="e.g., Bikila"
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Estimated Age (Years) <span className="text-slate-400 font-normal">(or DOB below)</span>
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={130}
                    value={estimatedAge}
                    onChange={(e) => setEstimatedAge(e.target.value)}
                    placeholder="e.g., 35"
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Date of Birth <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="date"
                    max={new Date().toISOString().split('T')[0]}
                    value={dateOfBirth}
                    onChange={(e) => setDateOfBirth(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Sex <span className="text-slate-400 font-normal">(if known)</span>
                  </label>
                  <select
                    value={gender}
                    onChange={(e) => setGender(e.target.value as any)}
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  >
                    <option value="unknown">Unknown / Pending</option>
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Available Contact Phone <span className="text-slate-400 font-normal">(patient or companion)</span>
                  </label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="e.g., 0911223344"
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Accompanying / Relative Name <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="text"
                    value={emergencyContactName}
                    onChange={(e) => setEmergencyContactName(e.target.value)}
                    placeholder="Companion / relative name"
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Emergency Contact Phone <span className="text-slate-400 font-normal">(optional)</span>
                  </label>
                  <input
                    type="tel"
                    value={emergencyContactPhone}
                    onChange={(e) => setEmergencyContactPhone(e.target.value)}
                    placeholder="Relative phone"
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-rose-200 dark:border-rose-800/70 bg-rose-50/60 dark:bg-rose-950/25 p-4 space-y-3.5">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-600 text-white text-[11px] font-extrabold">
                      AUTO ID: UNIDENTIFIED-XXX
                    </div>
                    <p className="text-xs text-slate-700 dark:text-slate-300 mt-1.5">
                      System will assign a sequential temporary ID (e.g., <strong>UNIDENTIFIED-001</strong>), create an emergency encounter, place the patient at #1 in Emergency Triage, and defer fees. You can complete demographics or link to a permanent patient later.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Approximate Age <span className="text-slate-400 font-normal">(optional)</span>
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={130}
                      value={estimatedAge}
                      onChange={(e) => setEstimatedAge(e.target.value)}
                      placeholder="e.g., 40"
                      className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Apparent Sex <span className="text-slate-400 font-normal">(optional)</span>
                    </label>
                    <select
                      value={gender}
                      onChange={(e) => setGender(e.target.value as any)}
                      className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
                    >
                      <option value="unknown">Unknown / Undetermined</option>
                      <option value="male">Male</option>
                      <option value="female">Female</option>
                      <option value="other">Other</option>
                    </select>
                  </div>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Arrival Method <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <select
                  value={arrivalMethod}
                  onChange={(e) => setArrivalMethod(e.target.value)}
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                >
                  <option value="walk_in">Walk-In</option>
                  <option value="ambulance">Ambulance</option>
                  <option value="brought_by_family">Brought by Family</option>
                  <option value="referral">External Referral</option>
                  <option value="police">Police / Rescue</option>
                  <option value="unknown">Unknown</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Presenting Emergency / Brief Note <span className="text-slate-400 font-normal">(optional — visible immediately to triage nurse)</span>
                </label>
                <input
                  type="text"
                  value={chiefComplaint}
                  onChange={(e) => setChiefComplaint(e.target.value)}
                  placeholder={
                    mode === 'unidentified'
                      ? 'e.g., Unconscious road traffic accident arrival'
                      : 'e.g., Severe chest pain / acute trauma / high fever'
                  }
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <Clock className="w-4 h-4 text-amber-500 shrink-0" />
            <span>Registration fee (50 ETB) automatically deferred</span>
          </div>

          <div className="flex items-center gap-2.5 ml-auto">
            <button
              type="button"
              onClick={handleClose}
              disabled={submitting || Boolean(checkingInPatientId)}
              className="h-10 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => handleEmergencySubmit(false)}
              disabled={submitting || Boolean(checkingInPatientId)}
              className="h-10 px-5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs sm:text-sm font-extrabold shadow-md shadow-rose-600/20 inline-flex items-center gap-2 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Sending to Triage...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    {mode === 'unidentified'
                      ? 'Assign UNIDENTIFIED ID & Send to Triage'
                      : 'Register & Send to Emergency Triage'}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default EmergencyRegistrationModal;
