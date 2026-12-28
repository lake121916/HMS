import React, { useState, useEffect } from 'react';
import api from '../services/api';
import {
  Plus, Search, X, LogOut, Bed, Users, CheckCircle2,
  ArrowRightLeft, RefreshCw, Clock, UserCheck, ClipboardCheck,
} from 'lucide-react';
import { useRoleAccess } from '../hooks/useRoleAccess';
import { useAuth } from '../contexts/AuthContext';
import { DashboardHeader, StatisticCard, StatusToast } from '../components/common/PremiumUI';
import { TablePagination, useClientPagination } from '../components/common/TablePagination';

interface Admission {
  id: number;
  patient_id: number;
  patient_name: string;
  patient_phone?: string;
  doctor_name?: string;
  specialization?: string;
  bed_id?: number;
  bed_number?: string;
  ward?: string;
  bed_type?: string;
  priority?: string;
  requested_ward?: string;
  requested_bed_type?: string;
  admission_notes?: string;
  requested_by_name?: string;
  processed_by_name?: string;
  arrival_confirmed_by_name?: string;
  admission_date?: string;
  requested_at?: string;
  discharge_date?: string;
  status: string;
  diagnosis?: string;
  treatment_plan?: string;
  total_charges?: number;
}

interface AvailableBed {
  id: number;
  ward: string;
  bed_number: string;
  bed_type: string;
  daily_rate: number;
  status: string;
}

const statusConfig: Record<string, { label: string; bg: string; text: string; border: string }> = {
  requested:    { label: 'Pending Request', bg: 'bg-amber-500/10', text: 'text-amber-700 dark:text-amber-300', border: 'border-amber-500/30' },
  bed_assigned: { label: 'Bed Assigned (Incoming)', bg: 'bg-blue-500/10', text: 'text-blue-700 dark:text-blue-300', border: 'border-blue-500/30' },
  admitted:     { label: 'Admitted in Ward', bg: 'bg-cyan-500/10', text: 'text-cyan-700 dark:text-cyan-300', border: 'border-cyan-500/30' },
  discharged:   { label: 'Discharged', bg: 'bg-emerald-500/10', text: 'text-emerald-700 dark:text-emerald-300', border: 'border-emerald-500/30' },
  transferred:  { label: 'Transferred', bg: 'bg-indigo-500/10', text: 'text-indigo-700 dark:text-indigo-300', border: 'border-indigo-500/30' },
  cancelled:    { label: 'Cancelled', bg: 'bg-rose-500/10', text: 'text-rose-700 dark:text-rose-300', border: 'border-rose-500/30' },
};

const inp = 'w-full px-4 py-2.5 bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-700/80 rounded-xl text-sm focus:ring-2 focus:ring-cyan-500 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 outline-none transition';
const lbl = 'block text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 mb-1.5';

const AdmissionsPage: React.FC = () => {
  const { user } = useAuth();
  const { can } = useRoleAccess();

  const [admissions, setAdmissions] = useState<Admission[]>([]);
  const [availableBeds, setAvailableBeds] = useState<AvailableBed[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [toast, setToast] = useState<{ type: 'success' | 'error'; msg: string } | null>(null);

  // Create Admission / Request Modal
  const [showModal, setShowModal] = useState(false);
  const [formData, setFormData] = useState({
    patient_id: '',
    bed_id: '',
    admitting_doctor_id: '',
    requested_ward: 'General Medical Ward',
    requested_bed_type: 'general',
    priority: 'routine',
    diagnosis: '',
    treatment_plan: '',
    admission_notes: '',
  });

  // Assign Bed Modal (Nurse)
  const [assignModalAdm, setAssignModalAdm] = useState<Admission | null>(null);
  const [selectedBedId, setSelectedBedId] = useState('');
  const [assignNotes, setAssignNotes] = useState('');
  const [confirmNowOnAssign, setConfirmNowOnAssign] = useState(true);
  const [assignSubmitting, setAssignSubmitting] = useState(false);

  // Discharge Modal
  const [showDischargeModal, setShowDischargeModal] = useState(false);
  const [selectedAdmission, setSelectedAdmission] = useState<Admission | null>(null);
  const [dischargeData, setDischargeData] = useState({ discharge_summary: '', total_charges: '' });

  const showNotice = (type: 'success' | 'error', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 4500);
  };

  useEffect(() => {
    fetchAdmissions();
  }, [statusFilter]);

  const fetchAdmissions = async () => {
    setLoading(true);
    try {
      const params = statusFilter ? `?status=${statusFilter}` : '';
      const [admRes, bedsRes] = await Promise.all([
        api.get(`/admissions${params}`),
        api.get('/beds?status=available'),
      ]);
      setAdmissions(admRes.data?.data?.admissions || []);
      setAvailableBeds(bedsRes.data?.data?.beds || []);
    } catch {
      showNotice('error', 'Failed to load admissions');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitRequestOrAdmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/admissions', {
        patient_id: parseInt(formData.patient_id, 10),
        bed_id: formData.bed_id ? parseInt(formData.bed_id, 10) : undefined,
        admitting_doctor_id: formData.admitting_doctor_id ? parseInt(formData.admitting_doctor_id, 10) : undefined,
        requested_ward: formData.requested_ward,
        requested_bed_type: formData.requested_bed_type,
        priority: formData.priority,
        diagnosis: formData.diagnosis,
        treatment_plan: formData.treatment_plan,
        admission_notes: formData.admission_notes,
        request_only: user?.role === 'doctor' || !formData.bed_id,
      });
      setShowModal(false);
      showNotice(
        'success',
        formData.bed_id
          ? 'Bed assigned & Ward Nurse notified!'
          : 'Admission request submitted to Ward Nurse!'
      );
      fetchAdmissions();
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Failed to save admission');
    }
  };

  const handleAssignBed = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignModalAdm || !selectedBedId || assignSubmitting) return;
    setAssignSubmitting(true);
    try {
      await api.put(`/admissions/${assignModalAdm.id}/assign-bed`, {
        bed_id: parseInt(selectedBedId, 10),
        notes: assignNotes,
        confirm_now: confirmNowOnAssign,
      });
      setAssignModalAdm(null);
      setSelectedBedId('');
      setAssignNotes('');
      showNotice(
        'success',
        confirmNowOnAssign
          ? 'Admission confirmed & bed marked Occupied. Doctor has been notified!'
          : 'Bed reserved & assigned! Confirm patient arrival once settled.'
      );
      fetchAdmissions();
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Failed to assign bed');
      // Refresh admissions so stale rows (e.g. already admitted elsewhere or double-click) update immediately
      setAssignModalAdm(null);
      fetchAdmissions();
    } finally {
      setAssignSubmitting(false);
    }
  };

  const handleConfirmArrival = async (adm: Admission) => {
    try {
      await api.put(`/admissions/${adm.id}/confirm-arrival`, {});
      showNotice('success', `Ward arrival confirmed for ${adm.patient_name}. Bed is now marked occupied.`);
      fetchAdmissions();
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Failed to confirm ward arrival');
    }
  };

  const handleDischarge = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.put(`/admissions/${selectedAdmission?.id}/discharge`, {
        discharge_summary: dischargeData.discharge_summary,
        total_charges: dischargeData.total_charges ? parseFloat(dischargeData.total_charges) : 0,
      });
      setShowDischargeModal(false);
      showNotice('success', 'Patient discharged and bed queued for cleaning.');
      fetchAdmissions();
    } catch (err: any) {
      showNotice('error', err.response?.data?.message || 'Failed to discharge patient');
    }
  };

  const filtered = admissions.filter(
    (a) =>
      (a.patient_name || '').toLowerCase().includes(search.toLowerCase()) ||
      (a.ward || a.requested_ward || '').toLowerCase().includes(search.toLowerCase()) ||
      (a.diagnosis || '').toLowerCase().includes(search.toLowerCase())
  );

  const { page, limit, setPage, setLimit, totalItems, paginatedItems } = useClientPagination(filtered, 10);

  const pendingReqCount = admissions.filter((a) => a.status === 'requested').length;
  const bedAssignedCount = admissions.filter((a) => a.status === 'bed_assigned').length;
  const admittedCount = admissions.filter((a) => a.status === 'admitted').length;

  return (
    <div className="space-y-6 pb-8">
      {toast && <StatusToast type={toast.type} message={toast.msg} onClose={() => setToast(null)} />}

      <DashboardHeader
        badge="Inpatient Care & Bed Coordination"
        title="Admissions & Ward Workflow"
        subtitle="Doctor requests admission → Nurse checks bed availability, assigns bed, and confirms admission (Occupied)."
        icon={Bed}
        actions={
          <div className="flex items-center gap-2">
            <button
              onClick={fetchAdmissions}
              className="p-2.5 bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-700 rounded-xl text-slate-600 dark:text-slate-300 cursor-pointer"
              title="Refresh"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            {can('admissions:create') && user?.role !== 'nurse' && (
              <button
                onClick={() => {
                  setFormData({
                    patient_id: '',
                    bed_id: '',
                    admitting_doctor_id: '',
                    requested_ward: 'General Medical Ward',
                    requested_bed_type: 'general',
                    priority: 'routine',
                    diagnosis: '',
                    treatment_plan: '',
                    admission_notes: '',
                  });
                  setShowModal(true);
                }}
                className="flex items-center gap-2 px-4 py-2.5 bg-primary hover:bg-primary/90 text-primary-foreground rounded-xl font-bold text-xs shadow-sm cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                {user?.role === 'doctor' ? 'Request Admission' : 'New Admission'}
              </button>
            )}
          </div>
        }
      />

      {/* 4 Telemetry Cards */}
      <div className="grid grid-cols-1 min-[420px]:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatisticCard title="Pending Requests" value={pendingReqCount} icon={Clock} variant="amber" subtitle="Awaiting Ward Nurse" />
        <StatisticCard title="Bed Reserved (Incoming)" value={bedAssignedCount} icon={UserCheck} variant="blue" subtitle="Awaiting Ward Nurse arrival" />
        <StatisticCard title="Admitted Inpatients" value={admittedCount} icon={Users} variant="cyan" subtitle="Occupied ward beds" />
        <StatisticCard title="Available Beds" value={availableBeds.length} icon={CheckCircle2} variant="teal" subtitle="Ready to assign" />
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search patient name, ward, or diagnosis..."
            className="w-full pl-10 pr-4 py-2.5 bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-700 rounded-xl text-xs sm:text-sm outline-none focus:ring-2 focus:ring-primary/30"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-4 py-2.5 bg-white dark:bg-navy-900 border border-slate-200 dark:border-navy-700 rounded-xl text-xs sm:text-sm font-semibold cursor-pointer"
        >
          <option value="">All Workflow Stages</option>
          <option value="requested">Pending Admission Requests</option>
          <option value="bed_assigned">Bed Assigned (Incoming to Ward)</option>
          <option value="admitted">Admitted in Ward</option>
          <option value="discharged">Discharged</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </div>

      {/* Table */}
      <div className="bg-card rounded-2xl border border-border shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-navy-950/50 border-b border-border text-[11px] font-bold uppercase text-slate-500">
                <th className="py-3.5 px-4">Patient</th>
                <th className="py-3.5 px-4">Ward &amp; Bed</th>
                <th className="py-3.5 px-4">Admitting Doctor</th>
                <th className="py-3.5 px-4">Diagnosis</th>
                <th className="py-3.5 px-4">Stage / Status</th>
                <th className="py-3.5 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border text-xs">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-muted-foreground">Loading admissions...</td>
                </tr>
              ) : paginatedItems.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-muted-foreground">No admissions found</td>
                </tr>
              ) : (
                paginatedItems.map((a) => {
                  const conf = statusConfig[a.status] || statusConfig.admitted;
                  return (
                    <tr key={a.id} className="hover:bg-slate-50/70 dark:hover:bg-navy-800/40">
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-foreground">{a.patient_name}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {a.patient_phone || `Patient #${a.patient_id}`}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">
                        {a.bed_number ? (
                          <div>
                            <div className="font-bold text-blue-700 dark:text-blue-300">
                              {a.ward} · Bed {a.bed_number}
                            </div>
                            <div className="text-[11px] text-muted-foreground capitalize">{a.bed_type}</div>
                          </div>
                        ) : (
                          <div>
                            <div className="font-semibold text-amber-700 dark:text-amber-300">
                              Requested: {a.requested_ward || 'Any Ward'}
                            </div>
                            <div className="text-[11px] text-muted-foreground capitalize">
                              Type: {a.requested_bed_type || 'general'}
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-slate-700 dark:text-slate-300">
                        {a.doctor_name ? `Dr. ${a.doctor_name}` : a.requested_by_name || '—'}
                      </td>
                      <td className="py-3.5 px-4 max-w-[220px] truncate text-slate-600 dark:text-slate-300">
                        {a.diagnosis || 'Pending clinical evaluation'}
                      </td>
                      <td className="py-3.5 px-4">
                        <span className={`inline-block px-2.5 py-1 rounded-full text-[11px] font-bold border ${conf.bg} ${conf.text} ${conf.border}`}>
                          {conf.label}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {can('admissions:assign_bed') && ['requested', 'bed_assigned'].includes(a.status) && (
                            <button
                              type="button"
                              onClick={() => {
                                setAssignModalAdm(a);
                                setSelectedBedId(a.bed_id ? String(a.bed_id) : '');
                                setAssignNotes('');
                              }}
                              className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <ArrowRightLeft className="w-3 h-3" />
                              {a.bed_id ? 'Change Bed' : 'Assign Bed'}
                            </button>
                          )}

                          {can('admissions:confirm_arrival') && a.status === 'bed_assigned' && (
                            <button
                              type="button"
                              onClick={() => handleConfirmArrival(a)}
                              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <ClipboardCheck className="w-3 h-3" />
                              Confirm Arrival
                            </button>
                          )}

                          {can('admissions:discharge') && a.status === 'admitted' && (
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedAdmission(a);
                                setDischargeData({ discharge_summary: '', total_charges: '' });
                                setShowDischargeModal(true);
                              }}
                              className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                            >
                              <LogOut className="w-3 h-3" /> Discharge
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <TablePagination
          page={page}
          limit={limit}
          totalItems={totalItems}
          onPageChange={setPage}
          onLimitChange={setLimit}
          itemLabel="admissions"
        />
      </div>

      {/* Create Admission / Request Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-navy-900 rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h3 className="font-bold text-base">
                {user?.role === 'doctor' ? 'Request Inpatient Admission' : 'Create / Process Admission'}
              </h3>
              <button onClick={() => setShowModal(false)} className="text-slate-400 hover:text-slate-600 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSubmitRequestOrAdmit} className="p-5 space-y-3.5 text-xs">
              <div>
                <label className={lbl}>Patient ID *</label>
                <input
                  type="number"
                  required
                  value={formData.patient_id}
                  onChange={(e) => setFormData({ ...formData, patient_id: e.target.value })}
                  className={inp}
                  placeholder="Enter patient ID"
                />
                {formData.patient_id && (() => {
                  const existingActive = admissions.find(
                    (a) =>
                      String(a.patient_id) === String(formData.patient_id).trim() &&
                      ['requested', 'bed_assigned', 'admitted'].includes(String(a.status || '').toLowerCase())
                  );
                  return existingActive ? (
                    <p className="mt-1.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300">
                      Warning: Patient #{existingActive.patient_id} already has active admission #{existingActive.id} ({existingActive.status.replace(/_/g, ' ')}). Only one active inpatient admission is allowed per patient.
                    </p>
                  ) : null;
                })()}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={lbl}>Requested Ward</label>
                  <input
                    value={formData.requested_ward}
                    onChange={(e) => setFormData({ ...formData, requested_ward: e.target.value })}
                    className={inp}
                  />
                </div>
                <div>
                  <label className={lbl}>Bed Type</label>
                  <select
                    value={formData.requested_bed_type}
                    onChange={(e) => setFormData({ ...formData, requested_bed_type: e.target.value })}
                    className={inp}
                  >
                    <option value="general">General</option>
                    <option value="icu">ICU</option>
                    <option value="maternity">Maternity</option>
                    <option value="pediatric">Pediatric</option>
                    <option value="vip">VIP Suite</option>
                  </select>
                </div>
              </div>
              {can('admissions:assign_bed') && (
                <div>
                  <label className={lbl}>Reserve Available Bed (Optional)</label>
                  <select
                    value={formData.bed_id}
                    onChange={(e) => setFormData({ ...formData, bed_id: e.target.value })}
                    className={inp}
                  >
                    <option value="">Leave pending (Ward Nurse assigns when bed available)</option>
                    {availableBeds.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.ward} — Bed {b.bed_number} ({b.bed_type})
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <div>
                <label className={lbl}>Admission Diagnosis *</label>
                <input
                  required
                  value={formData.diagnosis}
                  onChange={(e) => setFormData({ ...formData, diagnosis: e.target.value })}
                  className={inp}
                  placeholder="Primary indication for inpatient admission"
                />
              </div>
              <div>
                <label className={lbl}>Treatment / Ward Instructions</label>
                <textarea
                  rows={2}
                  value={formData.treatment_plan}
                  onChange={(e) => setFormData({ ...formData, treatment_plan: e.target.value })}
                  className={inp}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowModal(false)} className="px-4 py-2 rounded-xl border border-border font-bold">
                  Cancel
                </button>
                <button type="submit" className="px-5 py-2 rounded-xl bg-blue-600 text-white font-bold cursor-pointer">
                  Submit
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Assign Bed & Confirm Admission Modal (Ward Nurse) */}
      {assignModalAdm && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-navy-900 rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h3 className="font-bold text-base">Assign Ward Bed &amp; Confirm Admission</h3>
              <button onClick={() => setAssignModalAdm(null)} className="text-slate-400 hover:text-slate-600 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleAssignBed} className="p-5 space-y-4 text-xs">
              <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900">
                <div className="font-bold text-slate-900 dark:text-white">{assignModalAdm.patient_name}</div>
                <div className="text-slate-600 dark:text-slate-300 mt-0.5">
                  Requested: {assignModalAdm.requested_ward || 'General'} ({assignModalAdm.requested_bed_type || 'general'})
                </div>
                {assignModalAdm.diagnosis && (
                  <div className="text-slate-500 mt-0.5">Dx: {assignModalAdm.diagnosis}</div>
                )}
              </div>

              <div>
                <label className={lbl}>Select Available Bed *</label>
                <select
                  required
                  value={selectedBedId}
                  onChange={(e) => setSelectedBedId(e.target.value)}
                  className={inp}
                >
                  <option value="">Choose an available bed...</option>
                  {availableBeds.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.ward} — Bed {b.bed_number} ({b.bed_type} · ETB {b.daily_rate}/day)
                    </option>
                  ))}
                </select>
                {availableBeds.length === 0 && (
                  <p className="mt-1 text-rose-600 font-semibold">
                    No available beds right now. Request stays pending — the requesting doctor will be notified automatically once a bed becomes available.
                  </p>
                )}
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmNowOnAssign}
                  onChange={(e) => setConfirmNowOnAssign(e.target.checked)}
                />
                <span>Confirm admission immediately and mark bed as <strong>Occupied</strong></span>
              </label>

              <div>
                <label className={lbl}>Allocation Notes</label>
                <input
                  value={assignNotes}
                  onChange={(e) => setAssignNotes(e.target.value)}
                  placeholder="Optional ward handoff remarks..."
                  className={inp}
                />
              </div>

              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setAssignModalAdm(null)} className="px-4 py-2 rounded-xl border border-border font-bold">
                  Cancel
                </button>
                <button type="submit" disabled={!selectedBedId || assignSubmitting} className="px-5 py-2 rounded-xl bg-blue-600 disabled:opacity-50 text-white font-bold cursor-pointer">
                  {assignSubmitting ? 'Saving...' : confirmNowOnAssign ? 'Assign & Confirm Admission' : 'Reserve & Assign Bed'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Discharge Modal */}
      {showDischargeModal && selectedAdmission && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-navy-900 rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <h3 className="font-bold text-base">Discharge Patient</h3>
              <button onClick={() => setShowDischargeModal(false)} className="text-slate-400 hover:text-slate-600 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleDischarge} className="p-5 space-y-3.5 text-xs">
              <div>
                <label className={lbl}>Discharge Summary *</label>
                <textarea
                  required
                  rows={3}
                  value={dischargeData.discharge_summary}
                  onChange={(e) => setDischargeData({ ...dischargeData, discharge_summary: e.target.value })}
                  className={inp}
                />
              </div>
              <div>
                <label className={lbl}>Total Ward Charges (ETB)</label>
                <input
                  type="number"
                  step="0.01"
                  value={dischargeData.total_charges}
                  onChange={(e) => setDischargeData({ ...dischargeData, total_charges: e.target.value })}
                  className={inp}
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowDischargeModal(false)} className="px-4 py-2 rounded-xl border border-border font-bold">
                  Cancel
                </button>
                <button type="submit" className="px-5 py-2 rounded-xl bg-rose-600 text-white font-bold cursor-pointer">
                  Confirm Discharge
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdmissionsPage;
