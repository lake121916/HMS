import React, { useEffect, useState } from 'react';
import {
  UserCheck,
  Link2,
  Search,
  Loader2,
  X,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  FileEdit
} from 'lucide-react';
import api from '../services/api';
import { useDebouncedValue } from '../hooks/useDebouncedValue';
import { useToast } from '../contexts/ToastContext';

interface EditablePatient {
  id: number;
  mrn?: string;
  temporary_mrn?: string | null;
  is_unidentified?: boolean;
  registration_incomplete?: boolean;
  missing_fields_note?: string | null;
  first_name?: string;
  last_name?: string;
  date_of_birth?: string | null;
  estimated_age?: number | null;
  gender?: string | null;
  phone?: string | null;
  address?: string | null;
  blood_type?: string | null;
  emergency_contact_name?: string | null;
  emergency_contact_phone?: string | null;
  insurance_number?: string | null;
}

interface EmergencyCompletionModalProps {
  isOpen: boolean;
  patient: EditablePatient | null;
  onClose: () => void;
  onCompleted: () => void;
}

const EmergencyCompletionModal: React.FC<EmergencyCompletionModalProps> = ({
  isOpen,
  patient,
  onClose,
  onCompleted
}) => {
  const { showToast } = useToast();
  const [tab, setTab] = useState<'complete' | 'link'>('complete');

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [estimatedAge, setEstimatedAge] = useState('');
  const [gender, setGender] = useState('unknown');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [bloodType, setBloodType] = useState('');
  const [emergencyContactName, setEmergencyContactName] = useState('');
  const [emergencyContactPhone, setEmergencyContactPhone] = useState('');
  const [insuranceNumber, setInsuranceNumber] = useState('');
  const [saving, setSaving] = useState(false);

  const [linkQuery, setLinkQuery] = useState('');
  const debouncedLinkQuery = useDebouncedValue(linkQuery, 200);
  const [linkCandidates, setLinkCandidates] = useState<EditablePatient[]>([]);
  const [searchingCandidates, setSearchingCandidates] = useState(false);
  const [selectedPermanentId, setSelectedPermanentId] = useState<number | null>(null);
  const [linkReason, setLinkReason] = useState('Patient identity confirmed after emergency stabilization');
  const [mergeMissingFields, setMergeMissingFields] = useState(true);
  const [linking, setLinking] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (!isOpen || !patient) return;
    setTab('complete');
    setErrorMsg('');
    setSelectedPermanentId(null);
    setLinkQuery('');
    setLinkCandidates([]);

    const placeholderFirst = ['unidentified', 'emergency'].includes(String(patient.first_name || '').toLowerCase());
    const placeholderLast = /^UNIDENTIFIED-/i.test(String(patient.last_name || '')) ||
      ['emergency patient', 'pending id', 'walk-in', 'patient'].includes(String(patient.last_name || '').toLowerCase());

    setFirstName(placeholderFirst ? '' : patient.first_name || '');
    setLastName(placeholderLast ? '' : patient.last_name || '');
    setDateOfBirth(patient.date_of_birth ? String(patient.date_of_birth).slice(0, 10) : '');
    setEstimatedAge(patient.estimated_age !== null && patient.estimated_age !== undefined ? String(patient.estimated_age) : '');
    setGender(patient.gender || 'unknown');
    setPhone(patient.phone || '');
    setAddress(patient.address || '');
    setBloodType(patient.blood_type === 'Unknown' ? '' : patient.blood_type || '');
    setEmergencyContactName(patient.emergency_contact_name || '');
    setEmergencyContactPhone(patient.emergency_contact_phone || '');
    setInsuranceNumber(patient.insurance_number || '');
  }, [isOpen, patient]);

  useEffect(() => {
    if (!isOpen || tab !== 'link' || !patient) return;
    const q = debouncedLinkQuery.trim();
    if (!q) {
      setLinkCandidates([]);
      return;
    }
    let cancelled = false;
    const runSearch = async () => {
      setSearchingCandidates(true);
      try {
        const res = await api.get(`/patients?search=${encodeURIComponent(q)}&limit=10`);
        if (!cancelled) {
          const rows: EditablePatient[] = res.data?.data?.patients || [];
          setLinkCandidates(rows.filter((r) => r.id !== patient.id && !r.is_unidentified));
        }
      } catch {
        if (!cancelled) setLinkCandidates([]);
      } finally {
        if (!cancelled) setSearchingCandidates(false);
      }
    };
    runSearch();
    return () => {
      cancelled = true;
    };
  }, [isOpen, tab, debouncedLinkQuery, patient]);

  if (!isOpen || !patient) return null;

  const tempBadge = patient.temporary_mrn || patient.mrn || `PAT-${String(patient.id).padStart(4, '0')}`;

  const handleSaveDemographics = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setErrorMsg('');

    if (!firstName.trim()) {
      setErrorMsg('First name is required to complete the identity profile.');
      return;
    }

    setSaving(true);
    try {
      await api.put(`/patients/${patient.id}`, {
        firstName: firstName.trim(),
        lastName: lastName.trim() || undefined,
        dateOfBirth: dateOfBirth || null,
        estimatedAge: estimatedAge ? parseInt(estimatedAge, 10) : null,
        gender,
        phone: phone.trim() || undefined,
        address: address.trim() || undefined,
        bloodType: bloodType || undefined,
        emergencyContactName: emergencyContactName.trim() || undefined,
        emergencyContactPhone: emergencyContactPhone.trim() || undefined,
        insuranceNumber: insuranceNumber.trim() || undefined
      });
      showToast('success', 'Patient demographics updated without creating duplicate encounters.');
      onCompleted();
      onClose();
    } catch (err: any) {
      const msg = err?.response?.data?.message || 'Failed to update patient demographics';
      setErrorMsg(msg);
      showToast('error', msg);
    } finally {
      setSaving(false);
    }
  };

  const handleLinkPermanent = async () => {
    if (!selectedPermanentId || linking) return;
    setLinking(true);
    setErrorMsg('');
    try {
      const res = await api.post(`/patients/${patient.id}/link-permanent`, {
        permanent_patient_id: selectedPermanentId,
        reason: linkReason.trim() || 'Temporary emergency record linked to permanent profile',
        merge_missing_fields: mergeMissingFields
      });
      const permMrn = res.data?.data?.permanentPatient?.mrn || `PAT-${selectedPermanentId}`;
      showToast(
        'success',
        `Linked ${tempBadge} to ${permMrn}. All encounters, vitals, orders & billing preserved.`
      );
      onCompleted();
      onClose();
    } catch (err: any) {
      const msg = err?.response?.data?.message || 'Failed to link temporary record';
      setErrorMsg(msg);
      showToast('error', msg);
    } finally {
      setLinking(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="emergency-completion-title"
    >
      <div className="w-full max-w-2xl bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden my-4">
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 id="emergency-completion-title" className="text-base font-extrabold">
                Complete Emergency Record or Link Permanent Patient
              </h2>
              <span className="px-2.5 py-0.5 rounded-full bg-amber-500/20 border border-amber-400/50 text-amber-200 text-[11px] font-bold">
                {tempBadge}
              </span>
            </div>
            <p className="text-xs text-slate-300 mt-0.5">
              Updates demographics in-place or merges temporary clinical history cleanly without duplicate encounters.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving || linking}
            className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tab Bar */}
        <div className="px-6 pt-4 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setTab('complete');
              setErrorMsg('');
            }}
            className={`px-4 py-2 text-xs font-bold border-b-2 transition inline-flex items-center gap-1.5 cursor-pointer ${
              tab === 'complete'
                ? 'border-primary text-primary'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <FileEdit className="w-3.5 h-3.5" />
            <span>Complete Demographics In-Place</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTab('link');
              setErrorMsg('');
            }}
            className={`px-4 py-2 text-xs font-bold border-b-2 transition inline-flex items-center gap-1.5 cursor-pointer ${
              tab === 'link'
                ? 'border-primary text-primary'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Link to Existing Permanent Patient</span>
          </button>
        </div>

        <div className="p-6 space-y-4 max-h-[75vh] overflow-y-auto">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}

          {tab === 'complete' ? (
            <form onSubmit={handleSaveDemographics} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    First Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    placeholder="First name"
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Father / Last Name
                  </label>
                  <input
                    type="text"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    placeholder="Last name"
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Date of Birth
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
                    Estimated Age (Years)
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
                    Sex
                  </label>
                  <select
                    value={gender}
                    onChange={(e) => setGender(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  >
                    <option value="unknown">Unknown</option>
                    <option value="male">Male</option>
                    <option value="female">Female</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Phone Number
                  </label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="0911223344"
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Blood Group
                  </label>
                  <select
                    value={bloodType}
                    onChange={(e) => setBloodType(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  >
                    <option value="">Unknown / Select</option>
                    {['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'].map((bg) => (
                      <option key={bg} value={bg}>{bg}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    CBHI / Insurance Number
                  </label>
                  <input
                    type="text"
                    value={insuranceNumber}
                    onChange={(e) => setInsuranceNumber(e.target.value)}
                    placeholder="Optional"
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Emergency Contact Name
                  </label>
                  <input
                    type="text"
                    value={emergencyContactName}
                    onChange={(e) => setEmergencyContactName(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Emergency Contact Phone
                  </label>
                  <input
                    type="tel"
                    value={emergencyContactPhone}
                    onChange={(e) => setEmergencyContactPhone(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Residential Address (Kebele / Woreda)
                  </label>
                  <input
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder="City, Subcity, Kebele..."
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-9 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="h-9 px-5 rounded-xl bg-primary hover:bg-primary/90 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                  <span>Save &amp; Update Patient Profile</span>
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800 text-xs text-blue-900 dark:text-blue-200 flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                <span>
                  Linking transfers all encounters, triage assessments, vitals, orders, prescriptions, invoices, and alerts from <strong>{tempBadge}</strong> onto the permanent patient record with a complete audit log and zero duplicate encounters.
                </span>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={linkQuery}
                  onChange={(e) => setLinkQuery(e.target.value)}
                  placeholder="Search permanent patient by name, phone, or PAT-XXXX..."
                  className="w-full h-10 pl-10 pr-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-sm"
                />
              </div>

              <div className="space-y-2 max-h-48 overflow-y-auto">
                {searchingCandidates ? (
                  <div className="py-4 text-center text-xs text-slate-500">
                    <Loader2 className="w-4 h-4 animate-spin inline mr-1.5" /> Searching permanent records...
                  </div>
                ) : linkQuery.trim() && linkCandidates.length === 0 ? (
                  <p className="text-xs text-slate-500 py-2">
                    No matching permanent patient records found. You can complete demographics on the first tab instead.
                  </p>
                ) : (
                  linkCandidates.map((cand) => {
                    const selected = selectedPermanentId === cand.id;
                    return (
                      <button
                        key={cand.id}
                        type="button"
                        onClick={() => setSelectedPermanentId(cand.id)}
                        className={`w-full text-left px-3.5 py-2.5 rounded-xl border flex items-center justify-between gap-3 transition cursor-pointer ${
                          selected
                            ? 'border-primary bg-blue-50/70 dark:bg-blue-950/40'
                            : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <div>
                          <div className="text-sm font-bold text-slate-900 dark:text-white">
                            {cand.first_name} {cand.last_name}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {cand.mrn || `PAT-${String(cand.id).padStart(4, '0')}`} · {cand.phone || 'No phone'} · {cand.gender || 'unknown'}
                          </div>
                        </div>
                        {selected && <UserCheck className="w-4 h-4 text-primary shrink-0" />}
                      </button>
                    );
                  })
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Verification / Merge Audit Reason
                </label>
                <input
                  type="text"
                  value={linkReason}
                  onChange={(e) => setLinkReason(e.target.value)}
                  className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs"
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={mergeMissingFields}
                  onChange={(e) => setMergeMissingFields(e.target.checked)}
                />
                <span>Backfill missing blood type, allergies, or emergency contact onto the permanent profile</span>
              </label>

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-9 px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!selectedPermanentId || linking}
                  onClick={handleLinkPermanent}
                  className="h-9 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {linking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Link2 className="w-3.5 h-3.5" />}
                  <span>Link Temporary Record to Permanent Patient</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default EmergencyCompletionModal;
