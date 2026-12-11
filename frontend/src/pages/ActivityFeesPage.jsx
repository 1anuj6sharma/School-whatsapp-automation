import React, { useState, useEffect } from 'react';
import {
  Calendar,
  Plus,
  Send,
  Loader2,
  Trash2,
  Edit2,
  CheckCircle,
  AlertCircle,
  Users,
  IndianRupee,
  Layers,
  Sparkles,
  RefreshCw,
  X,
  FileText,
  Clock,
  ChevronRight,
  GraduationCap,
  Search,
  Eye,
  Download,
} from 'lucide-react';
import { api } from '../services/api';
import { sortClassesAscending } from '../utils/classSort';
import { ACADEMIC_YEARS, DEFAULT_ACADEMIC_YEAR, getLocalDateString } from '../utils/academicYears';

export function ActivityFeesPage({ showToast }) {
  const [academicYear, setAcademicYear] = useState(DEFAULT_ACADEMIC_YEAR);
  const [activities, setActivities] = useState([]);
  const [classes, setClasses] = useState([]);
  const [allStudents, setAllStudents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Modal State: Create / Edit (Event-Based Student Selection)
  const [showModal, setShowModal] = useState(false);
  const [editingActivity, setEditingActivity] = useState(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [selectedStudentIds, setSelectedStudentIds] = useState([]);
  const [studentFilterClassId, setStudentFilterClassId] = useState('');
  const [studentSearch, setStudentSearch] = useState('');
  const [saving, setSaving] = useState(false);

  // Participants Viewer Modal
  const [viewingParticipantsActivity, setViewingParticipantsActivity] = useState(null);
  const [participantStatusFilter, setParticipantStatusFilter] = useState('ALL');
  const [participantSearch, setParticipantSearch] = useState('');

  // Modal State: Post Confirmation
  const [postingActivity, setPostingActivity] = useState(null);
  const [postingLoading, setPostingLoading] = useState(false);
  const [clearingSection, setClearingSection] = useState(false);

  // Fetch Activities and Classes
  const loadData = async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);

    try {
      const [actData, clsData, stData] = await Promise.all([
        api.getActivityFees(academicYear),
        api.getFeeClasses(true),
        api.getFeeStudents({ academic_year: academicYear }),
      ]);
      setActivities(Array.isArray(actData) ? actData : actData?.results || []);
      setClasses(sortClassesAscending(Array.isArray(clsData) ? clsData : clsData?.results || []));
      const stList = stData?.students || (Array.isArray(stData) ? stData : []);
      setAllStudents(Array.isArray(stList) ? stList : []);
    } catch (err) {
      console.error('Failed to load activities:', err);
      showToast?.({ type: 'error', title: 'Error', message: 'Failed to load activity fees data.' });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [academicYear]);

  // Handle Open Create Modal (Event-Based: start with 0 students so admin chooses exact participants)
  const handleOpenCreateModal = () => {
    setEditingActivity(null);
    setTitle('');
    setDescription('');
    setAmount('');
    setSelectedStudentIds([]);
    setStudentFilterClassId('');
    setStudentSearch('');
    setShowModal(true);
  };

  // Handle Open Edit Modal
  const handleOpenEditModal = (act) => {
    if (act.is_posted) {
      showToast?.({
        type: 'warning',
        title: 'Already Posted',
        message: 'This activity fee has already been posted to student ledgers and cannot be edited.',
      });
      return;
    }
    setEditingActivity(act);
    setTitle(act.title || '');
    setDescription(act.description || '');
    setAmount(act.amount || '');
    setSelectedStudentIds((act.students_summary || []).map((s) => s.id));
    setStudentFilterClassId('');
    setStudentSearch('');
    setShowModal(true);
  };

  // Save Activity (Create or Patch)
  const handleSaveActivity = async (e) => {
    e.preventDefault();
    if (!title.trim() || !amount || Number(amount) <= 0) {
      showToast?.({ type: 'error', title: 'Validation Error', message: 'Please enter valid title and amount.' });
      return;
    }
    if (selectedStudentIds.length === 0) {
      showToast?.({ type: 'error', title: 'Students Required', message: 'Please select at least one participating student for this event.' });
      return;
    }

    const derivedClassIds = Array.from(
      new Set(
        allStudents
          .filter((s) => selectedStudentIds.includes(s.id) && s.class_id)
          .map((s) => s.class_id)
      )
    );

    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        description: description.trim(),
        amount: Number(amount),
        due_date: editingActivity?.due_date || getLocalDateString(),
        academic_year: academicYear,
        student_ids: selectedStudentIds,
        class_ids: derivedClassIds,
      };

      if (editingActivity) {
        await api.updateActivityFee(editingActivity.id, payload);
        showToast?.({ type: 'success', title: 'Updated', message: 'Activity fee updated successfully.' });
      } else {
        await api.createActivityFee(payload);
        showToast?.({ type: 'success', title: 'Created', message: 'New activity fee created successfully.' });
      }

      setShowModal(false);
      loadData(true);
    } catch (err) {
      showToast?.({ type: 'error', title: 'Save Failed', message: err.message || 'Could not save activity fee.' });
    } finally {
      setSaving(false);
    }
  };

  // Delete Activity
  const handleDeleteActivity = async (act) => {
    if (act.is_posted) {
      showToast?.({
        type: 'warning',
        title: 'Cannot Delete',
        message: 'Posted activity fees cannot be deleted. Ledger entries have already been written.',
      });
      return;
    }
    if (!window.confirm(`Are you sure you want to delete '${act.title}'?`)) return;

    try {
      await api.deleteActivityFee(act.id);
      showToast?.({ type: 'success', title: 'Deleted', message: 'Activity fee deleted.' });
      setActivities((prev) => prev.filter((a) => a.id !== act.id));
    } catch (err) {
      showToast?.({ type: 'error', title: 'Delete Failed', message: err.message });
    }
  };

  // Clear All Activity Fees Data (Section Only)
  const handleClearActivitySection = async () => {
    if (
      !window.confirm(
        `Clear ALL Activity & Event Fees data for ${academicYear}?\n\nThis will ONLY delete Activity Fees and their activity ledger postings.\nTuition Billing, Counter Receipts, Students, Classes, and WhatsApp Broadcast data will NOT be touched.`
      )
    ) {
      return;
    }
    setClearingSection(true);
    try {
      const res = await api.clearFeesSectionData({ section: 'activities', academic_year: academicYear });
      showToast?.({ type: 'success', title: 'Activity Fees Cleared', message: res.message });
      loadData(true);
    } catch (err) {
      showToast?.({ type: 'error', title: 'Clear Failed', message: err.message || 'Could not clear activity fees.' });
    } finally {
      setClearingSection(false);
    }
  };

  // Post Activity Fee to Ledgers
  const handlePostActivity = async () => {
    if (!postingActivity) return;
    setPostingLoading(true);

    try {
      const res = await api.postActivityFee(postingActivity.id, {
        operator_name: 'School Administrator',
      });

      showToast?.({
        type: 'success',
        title: 'Fees Posted to Ledgers',
        message: res.message || `Successfully billed ₹${Number(res.total_billed).toLocaleString('en-IN')} across ${res.posted_count} students.`,
      });
      setPostingActivity(null);
      loadData(true);
    } catch (err) {
      showToast?.({ type: 'error', title: 'Posting Failed', message: err.message || 'Could not post activity fee.' });
    } finally {
      setPostingLoading(false);
    }
  };

  // Metrics
  const totalHeads = activities.length;
  const postedCount = activities.filter((a) => a.is_posted).length;
  const pendingCount = activities.filter((a) => !a.is_posted).length;
  const totalBilledSum = activities.reduce((acc, a) => {
    if (a.is_posted) {
      return acc + (Number(a.amount || 0) * (a.target_students_count || 0));
    }
    return acc;
  }, 0);

  return (
    <div className="space-y-6">
      {/* ─── Page Header ───────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200/90 shadow-2xs">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
              PHASE 2: ADDITIONAL BILLING HEADS
            </span>
            <span className="text-xs font-semibold text-slate-500">Academic Year: {academicYear}</span>
          </div>
          <h1 className="text-xl font-black text-slate-900 tracking-tight mt-1 flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-amber-600" />
            <span>Activity &amp; Event Fee Creator</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Class-wise charges for sports days, science fairs, annual functions &amp; excursions. Auto-credited to Revenue Account 4020.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Academic Year Dropdown */}
          <div className="flex items-center gap-1.5 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700">
            <Calendar className="w-3.5 h-3.5 text-slate-400" />
            <select
              value={academicYear}
              onChange={(e) => setAcademicYear(e.target.value)}
              className="bg-transparent outline-hidden cursor-pointer"
            >
              {ACADEMIC_YEARS.map((yr) => (
                <option key={yr} value={yr}>
                  {yr}
                </option>
              ))}
            </select>
          </div>

          <button
            onClick={() => loadData(true)}
            className="p-2 text-slate-500 hover:text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl transition-colors cursor-pointer"
            title="Refresh Activities"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-amber-600' : ''}`} />
          </button>

          {activities.length > 0 && (
            <button
              type="button"
              onClick={handleClearActivitySection}
              disabled={clearingSection}
              className="px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
              title="Delete all Activity Fees data for this year only"
            >
              {clearingSection ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              <span>Clear Activity Data</span>
            </button>
          )}

          <button
            onClick={handleOpenCreateModal}
            className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Create Activity Fee</span>
          </button>
        </div>
      </div>

      {/* ─── Metric Cards ──────────────────────────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <Layers className="w-4 h-4 text-amber-600" />
            <span>Total Activity Heads</span>
          </div>
          {loading ? (
            <div className="h-7 w-16 bg-slate-200 animate-pulse rounded mt-1" />
          ) : (
            <p className="text-xl font-bold text-slate-900 mt-1">{totalHeads}</p>
          )}
          <p className="text-[11px] text-slate-400 mt-0.5">Configured for {academicYear}</p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <CheckCircle className="w-4 h-4 text-emerald-600" />
            <span>Posted to Ledgers</span>
          </div>
          {loading ? (
            <div className="h-7 w-16 bg-emerald-100 animate-pulse rounded mt-1" />
          ) : (
            <p className="text-xl font-bold text-slate-900 mt-1">{postedCount}</p>
          )}
          <p className="text-[11px] text-emerald-600 font-medium mt-0.5">Active billing applied</p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <Clock className="w-4 h-4 text-amber-600" />
            <span>Drafts Pending Posting</span>
          </div>
          {loading ? (
            <div className="h-7 w-16 bg-amber-100 animate-pulse rounded mt-1" />
          ) : (
            <p className="text-xl font-bold text-slate-900 mt-1">{pendingCount}</p>
          )}
          <p className="text-[11px] text-slate-400 mt-0.5">Ready for rollout</p>
        </div>

        <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <IndianRupee className="w-4 h-4 text-indigo-600" />
            <span>Total Activity Billed</span>
          </div>
          {loading ? (
            <div className="h-7 w-24 bg-indigo-100 animate-pulse rounded mt-1" />
          ) : (
            <p className="text-xl font-bold text-indigo-700 mt-1">₹{totalBilledSum.toLocaleString('en-IN')}</p>
          )}
          <p className="text-[11px] text-slate-400 mt-0.5">Credited to Account 4020</p>
        </div>
      </div>

      {/* ─── Activities Table ──────────────────────────────────────────────── */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Configured Extracurricular &amp; Event Charges</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Class-wise activity fees with automated double-entry ledger posting
            </p>
          </div>
          <div className="text-xs text-slate-500">
            Total <span className="font-bold text-slate-800">{activities.length}</span> activities
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white font-semibold text-[11px] tracking-wide uppercase">
                <th className="py-3 px-4">Activity Name &amp; Purpose</th>
                <th className="py-3 px-4 text-center">Fee Per Student</th>
                <th className="py-3 px-4">Assigned Classes</th>
                <th className="py-3 px-4 text-center">Eligible Students</th>
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4 text-center">Ledger Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan="7" className="py-12 text-center text-slate-400">
                    <Loader2 className="w-6 h-6 animate-spin mx-auto text-amber-600 mb-2" />
                    <span>Loading activity fees...</span>
                  </td>
                </tr>
              ) : activities.length === 0 ? (
                <tr>
                  <td colSpan="7" className="py-12 text-center text-slate-400">
                    <Sparkles className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                    <p className="text-sm font-bold text-slate-700">No Activity Fees Configured Yet</p>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Create class-wise events (Annual Day, Science Fair, Picnic) to bill extracurricular fees.
                    </p>
                    <button
                      onClick={handleOpenCreateModal}
                      className="mt-3 px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Create First Activity Fee</span>
                    </button>
                  </td>
                </tr>
              ) : (
                activities.map((act) => {
                  const classList = act.classes || [];
                  return (
                    <tr key={act.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-slate-900">{act.title}</div>
                        {act.description && (
                          <div className="text-[11px] text-slate-500 line-clamp-1 mt-0.5">{act.description}</div>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-center font-bold text-slate-900">
                        ₹{Number(act.amount).toLocaleString('en-IN')}
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex flex-wrap gap-1 max-w-xs">
                          {classList.length === 0 ? (
                            <span className="text-[11px] text-slate-400 italic">No classes assigned</span>
                          ) : (
                            <>
                              {classList.slice(0, 4).map((cls) => (
                                <span
                                  key={cls.id}
                                  className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200"
                                >
                                  {cls.name} {cls.section ? `(${cls.section})` : ''}
                                </span>
                              ))}
                              {classList.length > 4 && (
                                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                                  +{classList.length - 4} more
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-center">
                        <button
                          type="button"
                          onClick={() => {
                            setParticipantStatusFilter('ALL');
                            setParticipantSearch('');
                            setViewingParticipantsActivity(act);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 transition-colors cursor-pointer"
                          title="View participating students and Paid / Unpaid status for this event"
                        >
                          <Users className="w-3 h-3" />
                          <span>{act.target_students_count || 0} students</span>
                        </button>
                      </td>

                      <td className="py-3.5 px-4 text-slate-600 font-mono text-[11px]">
                        {act.due_date}
                      </td>

                      <td className="py-3.5 px-4 text-center">
                        {act.is_posted ? (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle className="w-3 h-3" />
                            <span>Posted to Ledger</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                            <Clock className="w-3 h-3" />
                            <span>Draft (Unposted)</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {!act.is_posted ? (
                            <>
                              <button
                                onClick={() => setPostingActivity(act)}
                                className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold shadow-2xs flex items-center gap-1 transition-all cursor-pointer"
                                title="Post Activity Fee to Student Accounts"
                              >
                                <Send className="w-3 h-3" />
                                <span>Post Fees</span>
                              </button>
                              <button
                                onClick={() => handleOpenEditModal(act)}
                                className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-lg cursor-pointer"
                                title="Edit Activity"
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => handleDeleteActivity(act)}
                                className="p-1.5 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer"
                                title="Delete Activity"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          ) : (
                            <span className="text-[11px] font-semibold text-slate-400">
                              Posted by {act.posted_by || 'Admin'}
                            </span>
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
      </div>

      {/* ─── Modal 1: Create / Edit Activity Fee ───────────────────────────── */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="px-6 py-4 bg-gradient-to-r from-amber-600 to-amber-700 text-white flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Sparkles className="w-5 h-5 text-amber-200" />
                <h3 className="font-bold text-base">
                  {editingActivity ? 'Edit Activity Fee' : 'Create New Activity / Event Fee'}
                </h3>
              </div>
              <button
                onClick={() => setShowModal(false)}
                className="p-1.5 rounded-lg text-amber-100 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveActivity} className="p-6 overflow-y-auto space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Activity Title <span className="text-rose-500">*</span>:
                </label>
                <input
                  type="text"
                  placeholder="e.g. Annual Sports Day 2026, Science Fair, School Picnic"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-amber-600 outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Description / Notes:</label>
                <textarea
                  placeholder="Optional details, requirements, or inclusions for this fee..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 focus:bg-white focus:border-amber-600 outline-hidden resize-none"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Amount Per Student (₹) <span className="text-rose-500">*</span>:
                </label>
                <div className="relative">
                  <IndianRupee className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="number"
                    step="0.01"
                    placeholder="e.g. 500"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    required
                    className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 focus:bg-white focus:border-amber-600 outline-hidden"
                  />
                </div>
              </div>

              {/* Event-Based Participating Students Selection */}
              {(() => {
                const filteredModalStudents = allStudents.filter((st) => {
                  const matchClass = !studentFilterClassId || String(st.class_id) === String(studentFilterClassId);
                  const q = studentSearch.trim().toLowerCase();
                  const matchQuery =
                    !q ||
                    (st.student_name || '').toLowerCase().includes(q) ||
                    (st.whatsapp_number || '').toLowerCase().includes(q) ||
                    (st.class_name || '').toLowerCase().includes(q);
                  return matchClass && matchQuery;
                });
                const filteredIds = filteredModalStudents.map((s) => s.id);
                const allFilteredSelected =
                  filteredIds.length > 0 && filteredIds.every((id) => selectedStudentIds.includes(id));

                return (
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs font-bold text-slate-700">
                        Participating Students for This Event{' '}
                        <span className="ml-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-black">
                          {selectedStudentIds.length} Selected
                        </span>
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (allFilteredSelected) {
                              setSelectedStudentIds((prev) => prev.filter((id) => !filteredIds.includes(id)));
                            } else {
                              setSelectedStudentIds((prev) => Array.from(new Set([...prev, ...filteredIds])));
                            }
                          }}
                          className="text-[11px] font-bold text-amber-700 hover:underline cursor-pointer"
                        >
                          {allFilteredSelected ? `Deselect Shown (${filteredIds.length})` : `Select Shown (${filteredIds.length})`}
                        </button>
                        {selectedStudentIds.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setSelectedStudentIds([])}
                            className="text-[11px] font-bold text-rose-600 hover:underline cursor-pointer"
                          >
                            Clear All
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Class Filter & Search */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          placeholder="Search student or mobile..."
                          value={studentSearch}
                          onChange={(e) => setStudentSearch(e.target.value)}
                          className="w-full pl-8 pr-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 outline-hidden focus:border-amber-500"
                        />
                      </div>
                      <select
                        value={studentFilterClassId}
                        onChange={(e) => setStudentFilterClassId(e.target.value)}
                        className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 outline-hidden cursor-pointer"
                      >
                        <option value="">All Classes ({allStudents.length} students)</option>
                        {classes.map((cls) => (
                          <option key={cls.id} value={cls.id}>
                            {cls.name} {cls.section ? `(${cls.section})` : ''}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Student Checkboxes */}
                    <div className="max-h-52 overflow-y-auto p-2.5 bg-slate-50 border border-slate-200 rounded-xl space-y-1.5">
                      {filteredModalStudents.length === 0 ? (
                        <p className="text-xs text-slate-400 text-center py-6">
                          No fee students match your filter. Add/import Fee Students first.
                        </p>
                      ) : (
                        filteredModalStudents.map((st) => {
                          const isChecked = selectedStudentIds.includes(st.id);
                          return (
                            <label
                              key={st.id}
                              className={`flex items-center justify-between gap-2 p-2 rounded-lg border text-xs cursor-pointer transition-all ${
                                isChecked
                                  ? 'bg-amber-50 border-amber-300 text-amber-950 font-bold'
                                  : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      setSelectedStudentIds((prev) => Array.from(new Set([...prev, st.id])));
                                    } else {
                                      setSelectedStudentIds((prev) => prev.filter((id) => id !== st.id));
                                    }
                                  }}
                                  className="w-3.5 h-3.5 text-amber-600 rounded-sm shrink-0"
                                />
                                <span className="truncate">{st.student_name}</span>
                              </div>
                              <div className="flex items-center gap-2 shrink-0 text-[10px]">
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">
                                  {st.class_name}
                                </span>
                                <span className="font-mono text-slate-400">{st.whatsapp_number}</span>
                              </div>
                            </label>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Accounting Info Box */}
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-[11px] text-slate-600 space-y-1">
                <span className="font-bold text-slate-800 block">Double-Entry Posting Protocol:</span>
                <p>• <strong>Debit:</strong> Student Receivables (Account 1100-xxx) establishes the legal due.</p>
                <p>• <strong>Credit:</strong> Activity &amp; Event Fee Revenue (Account 4020) earns income.</p>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 cursor-pointer"
                >
                  {saving ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <span>{editingActivity ? 'Update Activity' : 'Create Activity'}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ─── Modal 2: Post Confirmation Dialog ─────────────────────────────── */}
      {postingActivity && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="px-5 py-4 bg-emerald-600 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Send className="w-5 h-5" />
                <h3 className="font-bold text-sm">Post Activity Fee to Ledgers</h3>
              </div>
              <button
                onClick={() => setPostingActivity(null)}
                className="p-1 rounded-lg hover:bg-emerald-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <p className="text-slate-600 leading-relaxed">
                You are about to bill <strong>{postingActivity.title}</strong> to all eligible students in the assigned classes.
              </p>

              <div className="p-3 bg-emerald-50/70 border border-emerald-200 rounded-xl space-y-2">
                <div className="flex justify-between">
                  <span className="text-slate-600">Charge Per Student:</span>
                  <span className="font-bold text-slate-900">₹{Number(postingActivity.amount).toLocaleString('en-IN')}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Target Students:</span>
                  <span className="font-bold text-emerald-800">{postingActivity.target_students_count || 0} students</span>
                </div>
                <div className="flex justify-between border-t border-emerald-200/80 pt-1.5 font-black text-sm text-slate-900">
                  <span>Estimated Total Billing:</span>
                  <span className="text-emerald-700">
                    ₹{(Number(postingActivity.amount) * (postingActivity.target_students_count || 0)).toLocaleString('en-IN')}
                  </span>
                </div>
              </div>

              <p className="text-[11px] text-slate-500">
                This process is <strong>idempotent</strong>: any student already charged for this event will not be double-charged.
              </p>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setPostingActivity(null)}
                  className="px-4 py-2 border border-slate-200 rounded-xl font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handlePostActivity}
                  disabled={postingLoading}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl font-bold shadow-xs flex items-center gap-1.5 cursor-pointer"
                >
                  {postingLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <>
                      <CheckCircle className="w-4 h-4" />
                      <span>Confirm &amp; Post to Ledgers</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─── Modal 3: Event Participants & Paid/Unpaid Status Viewer ────────── */}
      {viewingParticipantsActivity && (() => {
        const allParticipants = viewingParticipantsActivity.students_summary || [];
        const paidCount = allParticipants.filter((s) => s.payment_status === 'PAID').length;
        const partialCount = allParticipants.filter((s) => s.payment_status === 'PARTIAL').length;
        const unpaidCount = allParticipants.filter((s) => s.payment_status === 'UNPAID' || s.payment_status === 'NOT_POSTED').length;
        const qTerm = participantSearch.trim().toLowerCase();
        const filteredParticipants = allParticipants.filter((st) => {
          const matchesStatus =
            participantStatusFilter === 'ALL'
              ? true
              : participantStatusFilter === 'PAID'
              ? st.payment_status === 'PAID'
              : st.payment_status !== 'PAID';
          const matchesSearch =
            !qTerm ||
            (st.student_name || '').toLowerCase().includes(qTerm) ||
            (st.class_name || '').toLowerCase().includes(qTerm) ||
            (st.whatsapp_number || '').includes(qTerm);
          return matchesStatus && matchesSearch;
        });

        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-xl max-h-[85vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
              <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Users className="w-5 h-5 text-amber-400" />
                  <div>
                    <h3 className="font-bold text-sm">{viewingParticipantsActivity.title} — Participants &amp; Fee Status</h3>
                    <p className="text-[11px] text-slate-300">
                      {allParticipants.length} enrolled &bull; {paidCount} Paid &bull; {partialCount + unpaidCount} Pending &bull; ₹{Number(viewingParticipantsActivity.amount).toLocaleString('en-IN')}/student
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setViewingParticipantsActivity(null)}
                  className="p-1 rounded-lg hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Filter Tabs & Quick Search */}
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setParticipantStatusFilter('ALL')}
                    className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                      participantStatusFilter === 'ALL'
                        ? 'bg-slate-900 text-white'
                        : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    All ({allParticipants.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setParticipantStatusFilter('PAID')}
                    className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                      participantStatusFilter === 'PAID'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-white text-emerald-700 border border-emerald-200 hover:bg-emerald-50'
                    }`}
                  >
                    Paid ({paidCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setParticipantStatusFilter('UNPAID')}
                    className={`px-2.5 py-1 rounded-lg cursor-pointer transition-colors ${
                      participantStatusFilter === 'UNPAID'
                        ? 'bg-rose-600 text-white'
                        : 'bg-white text-rose-700 border border-rose-200 hover:bg-rose-50'
                    }`}
                  >
                    Unpaid ({partialCount + unpaidCount})
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.exportActivityParticipantsExcel(viewingParticipantsActivity.id, {
                          status: participantStatusFilter,
                          search: participantSearch.trim() || undefined,
                        });
                      } catch (err) {
                        showToast?.({ type: 'error', title: 'Export Failed', message: err.message || 'Could not export Excel.' });
                      }
                    }}
                    disabled={filteredParticipants.length === 0}
                    className="px-2.5 py-1 rounded-lg cursor-pointer transition-colors bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1 disabled:opacity-50"
                    title="Download participant details as Excel (.xlsx)"
                  >
                    <Download className="w-3 h-3" />
                    <span>Export Excel</span>
                  </button>
                </div>

                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Filter student..."
                    value={participantSearch}
                    onChange={(e) => setParticipantSearch(e.target.value)}
                    className="w-full sm:w-44 pl-8 pr-2.5 py-1 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 outline-hidden"
                  />
                </div>
              </div>

              <div className="p-4 overflow-y-auto divide-y divide-slate-100 text-xs">
                {filteredParticipants.length === 0 ? (
                  <p className="py-8 text-center text-slate-400">
                    No matching students in this category.
                  </p>
                ) : (
                  filteredParticipants.map((st, idx) => {
                    const pStatus = st.payment_status || (viewingParticipantsActivity.is_posted ? 'UNPAID' : 'NOT_POSTED');
                    const paidNum = Number(st.paid || 0);
                    const dueNum = Number(st.due ?? viewingParticipantsActivity.amount ?? 0);
                    return (
                      <div key={st.id} className="py-2.5 px-2 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-6 h-6 rounded-full bg-amber-100 text-amber-800 text-[10px] font-black flex items-center justify-center shrink-0">
                            {idx + 1}
                          </span>
                          <div className="min-w-0">
                            <div className="font-bold text-slate-900 truncate flex items-center gap-1.5">
                              <span>{st.student_name}</span>
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold text-[10px]">
                                {st.class_name}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500 font-mono">
                              {st.whatsapp_number}
                              {st.receipt_number && (
                                <span className="ml-2 text-emerald-700 font-semibold">
                                  &bull; {st.receipt_number} ({st.payment_mode || 'CASH'})
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          {pStatus === 'PAID' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                              <CheckCircle className="w-3 h-3" />
                              <span>PAID ₹{paidNum.toLocaleString('en-IN')}</span>
                            </span>
                          ) : pStatus === 'PARTIAL' ? (
                            <div className="space-y-0.5">
                              <span className="inline-block px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                                PARTIAL (Paid ₹{paidNum.toLocaleString('en-IN')})
                              </span>
                              <div className="text-[10px] font-bold text-rose-700">
                                Due: ₹{dueNum.toLocaleString('en-IN')}
                              </div>
                            </div>
                          ) : pStatus === 'NOT_POSTED' ? (
                            <span className="inline-block px-2.5 py-1 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
                              NOT POSTED (₹{dueNum.toLocaleString('en-IN')})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                              <AlertCircle className="w-3 h-3" />
                              <span>UNPAID (Due ₹{dueNum.toLocaleString('en-IN')})</span>
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="p-3 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[11px] text-slate-500">
                <span>
                  Collected: <strong className="text-emerald-700">₹{allParticipants.reduce((sum, s) => sum + Number(s.paid || 0), 0).toLocaleString('en-IN')}</strong>
                  {' '}&bull; Pending: <strong className="text-rose-700">₹{allParticipants.reduce((sum, s) => sum + Number(s.due || 0), 0).toLocaleString('en-IN')}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => setViewingParticipantsActivity(null)}
                  className="px-4 py-1.5 bg-slate-800 text-white rounded-xl text-xs font-bold cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
