import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import {
  Calendar,
  IndianRupee,
  ShieldCheck,
  CheckCircle,
  AlertTriangle,
  Clock,
  Printer,
  X,
  Loader2,
  RefreshCw,
  FileText,
  Calculator,
  UserCheck,
  Flag,
  ArrowRight,
  TrendingUp,
  Receipt,
  Eye,
  History,
  Trash2,
} from 'lucide-react';
import { api } from '../services/api';
import { ACADEMIC_YEARS, DEFAULT_ACADEMIC_YEAR, getLocalDateString, formatIST } from '../utils/academicYears';
import { getPrintPortalContainer, triggerPortalPrint } from '../utils/printHelper';
import { CashHandoverCard } from '../components/cash-drawer/CashHandoverCard';

const DENOMINATION_DEFS = [
  { key: '500', label: '₹500 Notes', value: 500 },
  { key: '200', label: '₹200 Notes', value: 200 },
  { key: '100', label: '₹100 Notes', value: 100 },
  { key: '50', label: '₹50 Notes', value: 50 },
  { key: '20', label: '₹20 Notes', value: 20 },
  { key: '10', label: '₹10 Notes / Coins', value: 10 },
  { key: '5', label: '₹5 Coins / Notes', value: 5 },
  { key: '2', label: '₹2 Coins', value: 2 },
  { key: '1', label: '₹1 Coins', value: 1 },
];

const INITIAL_DENOMINATION_COUNTS = Object.fromEntries(
  DENOMINATION_DEFS.map((d) => [d.key, 0])
);

export function CashDrawerPage({ showToast }) {
  const [academicYear, setAcademicYear] = useState(DEFAULT_ACADEMIC_YEAR);
  const [selectedDate, setSelectedDate] = useState(() => getLocalDateString());
  const [summaryData, setSummaryData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  // Sub-tabs: 'DRAWER' | 'HISTORY'
  const [viewTab, setViewTab] = useState('DRAWER');
  const [historyList, setHistoryList] = useState([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Denominations State
  const [denominationCounts, setDenominationCounts] = useState(INITIAL_DENOMINATION_COUNTS);
  const [coinsTotal, setCoinsTotal] = useState(0);
  const [operatorNotes, setOperatorNotes] = useState('');
  const [operatorName, setOperatorName] = useState('Fee Counter Operator');
  const [submitting, setSubmitting] = useState(false);

  // Principal Sign-off Modal
  const [showSignModal, setShowSignModal] = useState(false);
  const [principalName, setPrincipalName] = useState('Principal');
  const [principalRemarks, setPrincipalRemarks] = useState('');
  const [signingStatus, setSigningStatus] = useState('APPROVED');
  const [signing, setSigning] = useState(false);

  // Print Slip Preview Modal
  const [showPrintSlip, setShowPrintSlip] = useState(false);
  const [clearingDrawer, setClearingDrawer] = useState(false);

  // Cash Handover (Home / Bank)
  const [handovers, setHandovers] = useState([]);
  const [handoverModalDest, setHandoverModalDest] = useState(null);

  // Fetch Day Summary
  const loadDaySummary = async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);

    try {
      const [data, handoverRes] = await Promise.all([
        api.getCashDrawerSummary({
          date: selectedDate,
          academic_year: academicYear,
        }),
        api.getCashHandovers({
          date: selectedDate,
          academic_year: academicYear,
        }).catch(() => ({ handovers: [] })),
      ]);
      setSummaryData(data);
      setHandovers(Array.isArray(handoverRes?.handovers) ? handoverRes.handovers : []);

      // If existing closing exists, initialize denominations
      if (data.closing?.denominations) {
        const d = data.closing.denominations;
        setDenominationCounts(
          Object.fromEntries(DENOMINATION_DEFS.map((den) => [den.key, Number(d[den.key] || 0)]))
        );
        setCoinsTotal(Number(d['coins'] || 0));
        setOperatorNotes(data.closing.closing_notes || '');
      } else {
        // Reset denominations on date change
        setDenominationCounts(INITIAL_DENOMINATION_COUNTS);
        setCoinsTotal(0);
        setOperatorNotes('');
      }
    } catch (err) {
      console.error('Failed to load cash drawer summary:', err);
      showToast?.({ type: 'error', title: 'Error', message: 'Could not fetch cash drawer summary.' });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  // Fetch History
  const loadHistory = async () => {
    setLoadingHistory(true);
    try {
      const list = await api.getCashDrawerHistory(academicYear);
      setHistoryList(Array.isArray(list) ? list : list?.results || []);
    } catch (err) {
      console.error('Failed to load history:', err);
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    if (viewTab === 'DRAWER') {
      loadDaySummary();
    } else {
      loadHistory();
    }
  }, [selectedDate, academicYear, viewTab]);

  // Denominations Total Calculation
  const countedFromNotes =
    DENOMINATION_DEFS.reduce(
      (sum, den) => sum + (denominationCounts[den.key] || 0) * den.value,
      0
    ) + Number(coinsTotal || 0);

  const expectedDrawerCash = summaryData ? Number(summaryData.system_cash_collected ?? summaryData.expected_drawer_cash ?? 0) : 0;
  const studentCash = Number(summaryData?.student_cash_collected || 0);
  const mentorCash = Number(summaryData?.mentor_cash_collected || 0);
  const studentOnline = Number(summaryData?.student_online_collected || 0);
  const mentorOnline = Number(summaryData?.mentor_online_collected || 0);
  const postClosingMentorAmount = Number(summaryData?.post_closing_mentor_amount || 0);
  const hasPostClosingMentor = Boolean(summaryData?.closing) && postClosingMentorAmount > 0;
  const reconciliationExpectedCash = hasPostClosingMentor
    ? Number(summaryData.closing.system_cash_collected || 0)
    : expectedDrawerCash;
  const variance = countedFromNotes - reconciliationExpectedCash;

  // Submit Day-End Closing
  const handleSubmitClosing = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const payload = {
        date: selectedDate,
        academic_year: academicYear,
        physical_cash_counted: countedFromNotes,
        denominations: {
          ...denominationCounts,
          coins: Number(coinsTotal || 0),
        },
        operator_name: operatorName,
        closing_notes: operatorNotes,
      };

      await api.submitCashDrawerClosing(payload);
      showToast?.({
        type: 'success',
        title: 'Drawer Closing Submitted',
        message: `Day-end cash drawer report for ${selectedDate} submitted for Principal sign-off.`,
      });
      loadDaySummary(true);
    } catch (err) {
      showToast?.({ type: 'error', title: 'Submission Failed', message: err.message });
    } finally {
      setSubmitting(false);
    }
  };

  // Principal Sign-Off
  const handlePrincipalSign = async () => {
    if (!summaryData?.closing?.id) return;
    setSigning(true);
    try {
      await api.signCashDrawerClosing(summaryData.closing.id, {
        principal_name: principalName,
        principal_remarks: principalRemarks,
        status: signingStatus,
      });

      showToast?.({
        type: 'success',
        title: 'Signed & Approved',
        message: `Day-end closing report signed by ${principalName}.`,
      });
      setShowSignModal(false);
      loadDaySummary(true);
    } catch (err) {
      showToast?.({ type: 'error', title: 'Sign-off Failed', message: err.message });
    } finally {
      setSigning(false);
    }
  };

  // Clear All Drawer Closings (Section Only)
  const handleClearDrawerSection = async () => {
    if (
      !window.confirm(
        `Clear ALL Day-End Cash Drawer Closing reports for ${academicYear}?\n\nThis will ONLY delete Drawer Closing reports.\nVerified payment receipts, Students, Fee Slabs, Activities, and WhatsApp Broadcast data will NOT be touched.`
      )
    ) {
      return;
    }
    setClearingDrawer(true);
    try {
      const res = await api.clearFeesSectionData({ section: 'cash_drawer', academic_year: academicYear });
      showToast?.({ type: 'success', title: 'Drawer Closings Cleared', message: res.message });
      if (viewTab === 'DRAWER') loadDaySummary(true);
      else loadHistory();
    } catch (err) {
      showToast?.({ type: 'error', title: 'Clear Failed', message: err.message || 'Could not clear drawer closings.' });
    } finally {
      setClearingDrawer(false);
    }
  };

  const handleDeleteSingleClosing = async (closing) => {
    if (!window.confirm(`Delete Cash Drawer Closing report for ${closing.date}?`)) return;
    try {
      const res = await api.deleteCashDrawerClosing(closing.id);
      showToast?.({ type: 'success', title: 'Report Deleted', message: res.message });
      loadHistory();
      if (closing.date === selectedDate) loadDaySummary(true);
    } catch (err) {
      showToast?.({ type: 'error', title: 'Delete Failed', message: err.message || 'Could not delete closing report.' });
    }
  };

  return (
    <div className="space-y-6">
      {/* ─── Header ────────────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200/90 shadow-2xs">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
              PHASE 2: PRINCIPAL CASH OVERSIGHT
            </span>
            <span className="text-xs font-semibold text-slate-500">Academic Year: {academicYear}</span>
          </div>
          <h1 className="text-xl font-black text-slate-900 tracking-tight mt-1 flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-600" />
            <span>Day-End Cash Drawer Closing Report</span>
          </h1>
          <p className="text-xs text-slate-500 mt-0.5">
            Physical counter cash reconciliation vs verified OTP receipts. Signed by Operator and Principal.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Sub-tab switcher */}
          <div className="flex items-center bg-slate-100 p-1 rounded-xl text-xs font-bold text-slate-600">
            <button
              onClick={() => setViewTab('DRAWER')}
              className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                viewTab === 'DRAWER' ? 'bg-white text-slate-900 shadow-2xs' : 'hover:text-slate-900'
              }`}
            >
              Today's Drawer
            </button>
            <button
              onClick={() => setViewTab('HISTORY')}
              className={`px-3 py-1.5 rounded-lg transition-all cursor-pointer ${
                viewTab === 'HISTORY' ? 'bg-white text-slate-900 shadow-2xs' : 'hover:text-slate-900'
              }`}
            >
              Closing History
            </button>
          </div>

          {/* Date Picker */}
          {viewTab === 'DRAWER' && (
            <div className="flex items-center gap-1.5 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-700">
              <Calendar className="w-3.5 h-3.5 text-slate-400" />
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="bg-transparent outline-hidden cursor-pointer"
              />
            </div>
          )}

          <button
            onClick={() => loadDaySummary(true)}
            className="p-2 text-slate-500 hover:text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl transition-colors cursor-pointer"
            title="Refresh Drawer"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-emerald-600' : ''}`} />
          </button>

          <button
            onClick={() => setShowPrintSlip(true)}
            disabled={!summaryData}
            className="px-4 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <Printer className="w-4 h-4" />
            <span>Print Closing Slip</span>
          </button>

          <button
            type="button"
            onClick={handleClearDrawerSection}
            disabled={clearingDrawer}
            className="px-3 py-2 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
            title="Clear all Day-End Cash Drawer Closing reports only"
          >
            {clearingDrawer ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
            <span>Clear Closings</span>
          </button>
        </div>
      </div>

      {viewTab === 'DRAWER' ? (
        <>
          {/* ─── Metric Cards ──────────────────────────────────────────────── */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                <Receipt className="w-4 h-4 text-emerald-600" />
                <span>Physical Cash Collected Today</span>
              </div>
              {loading || !summaryData ? (
                <div className="h-7 w-24 bg-emerald-100 animate-pulse rounded mt-1" />
              ) : (
                <p className="text-xl font-bold text-emerald-700 mt-1">
                  ₹{Number(summaryData?.system_cash_collected || 0).toLocaleString('en-IN')}
                </p>
              )}
              <p className="text-[11px] text-emerald-600 font-medium mt-0.5 break-words">
                {loading || !summaryData
                  ? 'Fetching cash receipts...'
                  : `Today's cash receipts (1010) • ${summaryData?.total_receipts_count || 0} verified today`}
              </p>
            </div>

            <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                <Calculator className="w-4 h-4 text-indigo-600" />
                <span>Expected Cash (Today Only)</span>
              </div>
              {loading || !summaryData ? (
                <div className="h-7 w-24 bg-indigo-100 animate-pulse rounded mt-1" />
              ) : (
                <p className="text-xl font-bold text-indigo-700 mt-1">
                  ₹{expectedDrawerCash.toLocaleString('en-IN')}
                </p>
              )}
              <p className="text-[11px] text-slate-400 mt-0.5">Matches today&apos;s drawer count &amp; variance</p>
            </div>

            <div className="bg-white p-4 rounded-2xl border border-slate-200/90 shadow-2xs">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
                <TrendingUp className="w-4 h-4 text-amber-600" />
                <span>Online / Bank Today (1020)</span>
              </div>
              {loading || !summaryData ? (
                <div className="h-7 w-24 bg-slate-200 animate-pulse rounded mt-1" />
              ) : (
                <p className="text-xl font-bold text-slate-900 mt-1">
                  ₹{Number(summaryData?.system_online_collected || 0).toLocaleString('en-IN')}
                </p>
              )}
              <p className="text-[11px] text-slate-400 mt-0.5">Today&apos;s UPI / Bank settlements (Non-Drawer)</p>
            </div>

            <div
              onClick={() => setViewTab('HISTORY')}
              className="bg-slate-50/90 hover:bg-slate-100/80 p-4 rounded-2xl border border-slate-200 shadow-2xs transition-colors cursor-pointer"
              title="Click to inspect full daily Closing History"
            >
              <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-600">
                <span className="flex items-center gap-1.5">
                  <History className="w-4 h-4 text-slate-600" />
                  <span>Cumulative &amp; Prior Cash</span>
                </span>
                <span className="text-[10px] font-bold text-emerald-700 flex items-center gap-0.5">
                  History <ArrowRight className="w-3 h-3" />
                </span>
              </div>
              {loading || !summaryData ? (
                <div className="h-7 w-24 bg-slate-200 animate-pulse rounded mt-1" />
              ) : (
                <p className="text-xl font-bold text-slate-900 mt-1">
                  ₹{Number(summaryData?.cumulative_cash_total || 0).toLocaleString('en-IN')}
                </p>
              )}
              <p className="text-[11px] text-slate-500 mt-0.5">
                {loading || !summaryData
                  ? 'Calculating cumulative cash...'
                  : Number(summaryData?.previous_closing_cash || 0) > 0
                  ? `Last closed: ₹${Number(summaryData.previous_closing_cash).toLocaleString('en-IN')} (${summaryData.previous_closing_date || 'prior'})`
                  : 'All-time counter cash • Separate from today'}
              </p>
            </div>
          </div>

          {/* ─── Reconciliation & Denomination Counter Form ─────────────────── */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Left 2 Cols: Physical Cash Denominations */}
            <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200/90 p-5 space-y-5 shadow-xs">
              <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2">
                  <Calculator className="w-5 h-5 text-emerald-600" />
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Physical Cash Denomination Counter</h2>
                    <p className="text-xs text-slate-500">Count physical currency notes currently in the cash drawer</p>
                  </div>
                </div>

                <div className="text-right">
                  <span className="text-[10px] text-slate-400 block uppercase font-bold tracking-wider">Physical Counted</span>
                  <span className="text-lg font-black text-slate-900 font-mono">
                    ₹{countedFromNotes.toLocaleString('en-IN')}
                  </span>
                </div>
              </div>

              {/* Denominations Grid */}
              <form onSubmit={handleSubmitClosing} className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {DENOMINATION_DEFS.map((den) => {
                    const count = denominationCounts[den.key] || 0;
                    return (
                      <div key={den.key} className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                        <div className="flex justify-between items-center mb-1 text-xs font-bold text-slate-700">
                          <span>{den.label}</span>
                          <span className="text-slate-400 font-mono text-[11px]">
                            ₹{(count * den.value).toLocaleString('en-IN')}
                          </span>
                        </div>
                        <input
                          type="number"
                          min="0"
                          value={count || ''}
                          placeholder="0"
                          title={`Count of ₹${den.value}`}
                          onChange={(e) => {
                            const val = Math.max(0, parseInt(e.target.value, 10) || 0);
                            setDenominationCounts((prev) => ({ ...prev, [den.key]: val }));
                          }}
                          className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-900 outline-hidden"
                        />
                      </div>
                    );
                  })}

                  {Number(coinsTotal || 0) > 0 && (
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                      <div className="flex justify-between items-center mb-1 text-xs font-bold text-slate-700">
                        <span>Other Coins (₹)</span>
                        <span className="text-slate-400 font-mono text-[11px]">
                          ₹{Number(coinsTotal || 0).toLocaleString('en-IN')}
                        </span>
                      </div>
                      <input
                        type="number"
                        min="0"
                        value={coinsTotal || ''}
                        placeholder="Coins ₹"
                        title="Other loose coins amount in ₹"
                        onChange={(e) => setCoinsTotal(Math.max(0, parseFloat(e.target.value) || 0))}
                        className="w-full px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-900 outline-hidden"
                      />
                    </div>
                  )}
                </div>

                {/* Operator Notes & Name */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Operator Name:</label>
                    <input
                      type="text"
                      value={operatorName}
                      onChange={(e) => setOperatorName(e.target.value)}
                      required
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 outline-hidden"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Closing Notes / Remarks:</label>
                    <input
                      type="text"
                      placeholder="e.g. Clean drawer, handed over ₹15,000 cash to Principal"
                      value={operatorNotes}
                      onChange={(e) => setOperatorNotes(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 outline-hidden"
                    />
                  </div>
                </div>

                {/* Submit Button */}
                <div className="pt-2 flex items-center justify-between">
                  <div className="text-xs text-slate-500">
                    Last Saved:{' '}
                    <span className="font-semibold text-slate-800">
                      {summaryData?.closing ? `${summaryData.closing.status}` : 'Not submitted yet'}
                    </span>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-xs flex items-center gap-2 cursor-pointer transition-all"
                  >
                    {submitting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <>
                        <ShieldCheck className="w-4 h-4" />
                        <span>Submit Drawer Closing for Principal</span>
                      </>
                    )}
                  </button>
                </div>
              </form>

              {/* Cash Handover Summary (visible only when >= 1 handover saved for selected date) */}
              {handovers.length > 0 && (() => {
                const homeEntry = handovers.find((h) => h.destination === 'HOME');
                const bankEntry = handovers.find((h) => h.destination === 'BANK');
                const closingDenoms = summaryData?.closing?.denominations;
                const baseDenoms =
                  closingDenoms && Object.keys(closingDenoms).length > 0
                    ? closingDenoms
                    : denominationCounts;
                const countedCashTotal =
                  DENOMINATION_DEFS.reduce(
                    (sum, den) => sum + (Number(baseDenoms?.[den.key] || 0) * den.value),
                    0
                  ) + Number(baseDenoms?.coins ?? coinsTotal ?? 0);
                const homeAmt = Number(homeEntry?.total_amount || 0);
                const bankAmt = Number(bankEntry?.total_amount || 0);
                const remainingAmt = Math.max(0, countedCashTotal - homeAmt - bankAmt);
                const remainingLines = DENOMINATION_DEFS.map((den) => {
                  const totalCount = Number(baseDenoms?.[den.key] || 0);
                  const usedCount =
                    Number(homeEntry?.denominations?.[den.key] || 0) +
                    Number(bankEntry?.denominations?.[den.key] || 0);
                  const rem = Math.max(0, totalCount - usedCount);
                  return rem > 0 ? `₹${den.value} x ${rem}` : null;
                }).filter(Boolean);

                return (
                  <div
                    className="mt-4 pt-4 border-t border-slate-200 space-y-3"
                    style={{ fontVariantNumeric: 'tabular-nums' }}
                  >
                    <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider">
                      Cash Handover Summary
                    </h4>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                        <span className="text-[11px] text-slate-500 block">Cash counted</span>
                        <span className="font-bold text-slate-900 font-mono text-sm">
                          ₹{countedCashTotal.toLocaleString('en-IN')}
                        </span>
                      </div>

                      <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 flex items-start justify-between gap-1.5">
                        <div className="min-w-0">
                          <span className="text-[11px] text-slate-500 block whitespace-nowrap">Handed to Home</span>
                          <span className="font-bold text-slate-900 font-mono text-sm">
                            ₹{homeAmt.toLocaleString('en-IN')}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setHandoverModalDest('HOME')}
                          className="text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 underline cursor-pointer shrink-0 whitespace-nowrap"
                        >
                          Edit / Reprint
                        </button>
                      </div>

                      <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 flex items-start justify-between gap-1.5">
                        <div className="min-w-0">
                          <span className="text-[11px] text-slate-500 block whitespace-nowrap">Handed to Bank</span>
                          <span className="font-bold text-slate-900 font-mono text-sm">
                            ₹{bankAmt.toLocaleString('en-IN')}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setHandoverModalDest('BANK')}
                          className="text-[11px] font-semibold text-emerald-700 hover:text-emerald-800 underline cursor-pointer shrink-0 whitespace-nowrap"
                        >
                          Edit / Reprint
                        </button>
                      </div>

                      <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                        <span className="text-[11px] text-slate-500 block">Remaining in drawer</span>
                        <span className="font-bold text-slate-900 font-mono text-sm">
                          ₹{remainingAmt.toLocaleString('en-IN')}
                        </span>
                        {remainingLines.length > 0 && (
                          <span className="text-[10px] text-slate-500 block mt-0.5 leading-snug">
                            {remainingLines.join(', ')}
                          </span>
                        )}
                      </div>
                    </div>

                    {remainingAmt === 0 ? (
                      <p className="text-xs font-semibold text-emerald-700">All cash handed over</p>
                    ) : (
                      <p className="text-xs font-medium text-amber-700">
                        ₹{remainingAmt.toLocaleString('en-IN')} still in drawer
                      </p>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* Right 1 Col: Reconciliation & Sign-off Status Card */}
            <div className="space-y-4">
              <div className="bg-white rounded-2xl border border-slate-200/90 p-5 space-y-4 shadow-xs">
                <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-600" />
                  <span>Drawer Reconciliation</span>
                </h3>

                <div className="space-y-2.5 text-xs">
                  <div className="flex justify-between text-slate-600 items-center">
                    <span>Expected Cash (Today):</span>
                    {loading || !summaryData ? (
                      <div className="h-4 w-16 bg-slate-200 animate-pulse rounded" />
                    ) : (
                      <span className="font-bold text-slate-900 font-mono">₹{reconciliationExpectedCash.toLocaleString('en-IN')}</span>
                    )}
                  </div>
                  <div className="flex justify-between text-slate-600 items-center">
                    <span>Physical Cash Counted:</span>
                    {loading || !summaryData ? (
                      <div className="h-4 w-16 bg-slate-200 animate-pulse rounded" />
                    ) : (
                      <span className="font-bold text-slate-900 font-mono">₹{countedFromNotes.toLocaleString('en-IN')}</span>
                    )}
                  </div>

                  <div className="pt-2 border-t border-slate-200">
                    <div className="flex justify-between items-center">
                      <span className="font-bold text-slate-800">Variance / Difference:</span>
                      {loading || !summaryData ? (
                        <div className="h-5 w-16 bg-slate-200 animate-pulse rounded-lg" />
                      ) : (
                        <span
                          className={`text-sm font-black font-mono px-2 py-0.5 rounded-lg ${
                            variance === 0
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : variance < 0
                              ? 'bg-rose-50 text-rose-700 border border-rose-200'
                              : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                          }`}
                        >
                          {variance >= 0 ? `+₹${variance.toLocaleString('en-IN')}` : `-₹${Math.abs(variance).toLocaleString('en-IN')}`}
                        </span>
                      )}
                    </div>

                    <div className="mt-2">
                      {loading || !summaryData ? (
                        <div className="h-8 w-full bg-slate-100 animate-pulse rounded-xl" />
                      ) : variance === 0 ? (
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-700 bg-emerald-50/60 p-2 rounded-xl border border-emerald-200">
                          <CheckCircle className="w-4 h-4 shrink-0" />
                          <span>Drawer Perfectly Balanced! Zero discrepancy.</span>
                        </div>
                      ) : variance < 0 ? (
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-700 bg-rose-50/60 p-2 rounded-xl border border-rose-200">
                          <AlertTriangle className="w-4 h-4 shrink-0" />
                          <span>Cash Shortage: ₹{Math.abs(variance).toLocaleString('en-IN')} missing from drawer!</span>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-indigo-700 bg-indigo-50/60 p-2 rounded-xl border border-indigo-200">
                          <TrendingUp className="w-4 h-4 shrink-0" />
                          <span>Cash Excess: ₹{variance.toLocaleString('en-IN')} surplus in drawer.</span>
                        </div>
                      )}
                      {hasPostClosingMentor && (
                        <div className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-amber-800 bg-amber-50 p-2 rounded-xl border border-amber-200 break-words">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          <span>Mentor payment of ₹{postClosingMentorAmount.toLocaleString('en-IN')} was added after closing</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Principal Sign-Off Status */}
                <div className="pt-3 border-t border-slate-200 space-y-2.5">
                  <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block">
                    Principal Sign-Off Status
                  </span>

                  {summaryData?.closing?.principal_signed_by ? (
                    <div className="p-3 bg-emerald-50/80 rounded-xl border border-emerald-200 space-y-1 text-xs">
                      <div className="flex items-center gap-1.5 text-emerald-800 font-bold">
                        <CheckCircle className="w-4 h-4 text-emerald-600" />
                        <span>Signed by {summaryData.closing.principal_signed_by}</span>
                      </div>
                      <p className="text-[11px] text-slate-600">
                        Status: <strong className="text-emerald-700">{summaryData.closing.status}</strong> on{' '}
                        {formatIST(summaryData.closing.signed_at) || '—'}
                      </p>
                      {summaryData.closing.principal_remarks && (
                        <p className="text-[11px] text-slate-500 italic mt-1">
                          "{summaryData.closing.principal_remarks}"
                        </p>
                      )}
                    </div>
                  ) : summaryData?.closing ? (
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-amber-700 bg-amber-50 p-2.5 rounded-xl border border-amber-200 text-xs font-semibold">
                        <Clock className="w-4 h-4 shrink-0" />
                        <span>Report submitted. Awaiting Principal review &amp; signature.</span>
                      </div>
                      <button
                        onClick={() => {
                          setSigningStatus(variance !== 0 ? 'FLAGGED' : 'APPROVED');
                          setShowSignModal(true);
                        }}
                        className="w-full py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer shadow-xs"
                      >
                        <UserCheck className="w-4 h-4 text-emerald-400" />
                        <span>Sign as Principal</span>
                      </button>
                    </div>
                  ) : (
                    <div className="text-xs text-slate-400 italic">
                      Submit drawer closing above before requesting Principal sign-off.
                    </div>
                  )}
                </div>
              </div>

              {/* Cash Handover Details Card */}
              <CashHandoverCard
                selectedDate={selectedDate}
                academicYear={academicYear}
                operatorName={operatorName}
                operatorNotes={operatorNotes}
                denominationCounts={denominationCounts}
                coinsTotal={coinsTotal}
                countedFromNotes={countedFromNotes}
                onlineTotal={Number(summaryData?.system_online_collected || 0)}
                studentCash={studentCash}
                mentorCash={mentorCash}
                studentOnline={studentOnline}
                mentorOnline={mentorOnline}
                closing={summaryData?.closing || null}
                handovers={handovers}
                onHandoversChanged={setHandovers}
                modalDestination={handoverModalDest}
                onOpenModal={setHandoverModalDest}
                onCloseModal={() => setHandoverModalDest(null)}
              />
            </div>
          </div>

          {/* ─── Day's Transaction Receipts Table ────────────────────────────── */}
          <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Verified Payment Receipts for {selectedDate}</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Transactions verifying physical cash collection against issued vouchers
                </p>
              </div>
              <span className="text-xs font-bold text-slate-600">
                {summaryData?.receipts?.length || 0} Receipts
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-900 text-white font-semibold text-[11px] tracking-wide uppercase">
                    <th className="py-3 px-4">Time</th>
                    <th className="py-3 px-4">Receipt #</th>
                    <th className="py-3 px-4">Student Name</th>
                    <th className="py-3 px-4">Class &amp; Fee Head</th>
                    <th className="py-3 px-4 text-center">Payment Mode</th>
                    <th className="py-3 px-4 text-right">Amount Received</th>
                    <th className="py-3 px-4 text-center">Discount / Concession</th>
                    <th className="py-3 px-4">Operator</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!summaryData?.receipts || summaryData.receipts.length === 0 ? (
                    <tr>
                      <td colSpan="8" className="py-10 text-center text-slate-400">
                        No receipts recorded on {selectedDate}.
                      </td>
                    </tr>
                  ) : (
                    summaryData.receipts.map((r, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3 px-4 font-mono text-slate-500 text-[11px]">{r.time}</td>
                        <td className="py-3 px-4 font-mono font-bold text-slate-900">{r.receipt_number}</td>
                        <td className="py-3 px-4 font-bold text-slate-900">{r.student_name}</td>
                        <td className="py-3 px-4 text-slate-600">
                          <div>{r.class_name} {r.section ? `(${r.section})` : ''}</div>
                          {r.fee_category && (
                            <span className="text-[10px] font-semibold text-slate-400 block">{r.fee_category}</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              r.payment_mode === 'CASH'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                            }`}
                          >
                            {r.payment_mode === 'ONLINE' ? 'ONLINE / BANK' : (r.payment_mode || 'CASH')}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-black text-slate-900 font-mono">
                          ₹{Number(r.amount).toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 px-4 text-center">
                          {Number(r.discount_amount) > 0 ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                              -₹{Number(r.discount_amount).toLocaleString('en-IN')} (10% Advance)
                            </span>
                          ) : (
                            <span className="text-slate-400 text-[11px]">-</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-600 text-[11px]">{r.collected_by}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : (
        /* ─── Closing History & Audit Log ─────────────────────────────────── */
        <div className="bg-white rounded-2xl border border-slate-200/90 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Historical Day-End Cash Drawer Closings</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Audit trail of daily cash reconciliation reports signed by Principal
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold">
                Total Closed Cash: ₹{historyList.reduce((s, c) => s + Number(c.system_cash_collected || 0), 0).toLocaleString('en-IN')}
              </span>
              <span className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 font-bold">
                Total Online: ₹{historyList.reduce((s, c) => s + Number(c.system_online_collected || 0), 0).toLocaleString('en-IN')}
              </span>
              <span className="text-slate-500 ml-1">
                Total <span className="font-bold text-slate-800">{historyList.length}</span> daily reports
              </span>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-900 text-white font-semibold text-[11px] tracking-wide uppercase">
                  <th className="py-3 px-4">Closing Date</th>
                  <th className="py-3 px-4 text-right">Opening Bal</th>
                  <th className="py-3 px-4 text-right">Cash Collected</th>
                  <th className="py-3 px-4 text-right">Physical Counted</th>
                  <th className="py-3 px-4 text-center">Variance</th>
                  <th className="py-3 px-4 text-center">Status</th>
                  <th className="py-3 px-4">Operator</th>
                  <th className="py-3 px-4">Principal Sign-Off</th>
                  <th className="py-3 px-4 text-center">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loadingHistory ? (
                  <tr>
                    <td colSpan="9" className="py-10 text-center text-slate-400">
                      <Loader2 className="w-5 h-5 animate-spin mx-auto text-emerald-600 mb-1" />
                      <span>Loading closing history...</span>
                    </td>
                  </tr>
                ) : historyList.length === 0 ? (
                  <tr>
                    <td colSpan="9" className="py-12 text-center text-slate-400">
                      No cash drawer closings recorded yet.
                    </td>
                  </tr>
                ) : (
                  historyList.map((c) => {
                    const varNum = Number(c.variance || 0);
                    return (
                      <tr key={c.id} className="hover:bg-slate-50/80 transition-colors">
                        <td className="py-3 px-4 font-mono font-bold text-slate-900">{c.date}</td>
                        <td className="py-3 px-4 text-right font-mono text-slate-600">
                          ₹{Number(c.opening_balance).toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-emerald-700">
                          ₹{Number(c.system_cash_collected).toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                          ₹{Number(c.physical_cash_counted).toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              varNum === 0
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : varNum < 0
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                            }`}
                          >
                            {varNum === 0 ? 'Balanced' : `₹${varNum.toLocaleString('en-IN')}`}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-center">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              c.status === 'APPROVED'
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : c.status === 'FLAGGED'
                                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                                : 'bg-amber-50 text-amber-700 border border-amber-200'
                            }`}
                          >
                            {c.status}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-slate-600 text-[11px]">{c.operator_name}</td>
                        <td className="py-3 px-4 text-[11px]">
                          {c.principal_signed_by ? (
                            <span className="font-bold text-slate-800">{c.principal_signed_by}</span>
                          ) : (
                            <span className="text-amber-600 italic">Pending</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-center">
                          <div className="flex items-center justify-center gap-2">
                            <button
                              onClick={() => {
                                setSelectedDate(c.date);
                                setViewTab('DRAWER');
                              }}
                              className="text-emerald-700 hover:underline font-bold text-[11px] cursor-pointer"
                            >
                              View Day
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteSingleClosing(c)}
                              className="p-1 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg cursor-pointer"
                              title="Delete Closing Report"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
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
      )}

      {/* ─── Modal 1: Principal Sign-off Dialog ────────────────────────────── */}
      {showSignModal && summaryData?.closing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserCheck className="w-5 h-5 text-emerald-400" />
                <h3 className="font-bold text-sm">Principal Drawer Sign-Off &amp; Approval</h3>
              </div>
              <button
                onClick={() => setShowSignModal(false)}
                className="p-1 rounded-lg hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-1.5">
                <div className="flex justify-between">
                  <span className="text-slate-500">Date:</span>
                  <span className="font-bold text-slate-900">{selectedDate}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Expected Cash (Today):</span>
                  <span className="font-bold text-slate-900">
                    ₹{expectedDrawerCash.toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Physical Cash Counted:</span>
                  <span className="font-bold text-slate-900">
                    ₹{countedFromNotes.toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Variance:</span>
                  <span className={`font-bold ${variance === 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {variance === 0
                      ? 'Balanced (₹0)'
                      : variance >= 0
                      ? `+₹${variance.toLocaleString('en-IN')}`
                      : `-₹${Math.abs(variance).toLocaleString('en-IN')}`}
                  </span>
                </div>
              </div>

              {(Number(summaryData.closing.system_cash_collected) !== Number(summaryData.system_cash_collected) ||
                countedFromNotes !== Number(summaryData.closing.physical_cash_counted)) && (
                <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-xl text-[11px] text-amber-900">
                  Note: New receipts or note count changes occurred after last closing submission (Saved system cash: ₹
                  {Number(summaryData.closing.system_cash_collected).toLocaleString('en-IN')} &rarr; Live: ₹
                  {Number(summaryData.system_cash_collected).toLocaleString('en-IN')}). Re-submit closing if drawer was recounted.
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Principal Name:</label>
                <input
                  type="text"
                  value={principalName}
                  onChange={(e) => setPrincipalName(e.target.value)}
                  required
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-900 outline-hidden"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Decision / Status:</label>
                <select
                  value={signingStatus}
                  onChange={(e) => setSigningStatus(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-bold text-slate-800 outline-hidden cursor-pointer"
                >
                  <option value="APPROVED">Approve &amp; Sign-Off (Cash Handed Over)</option>
                  <option value="FLAGGED">Flag Discrepancy for Audit</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Principal Remarks:</label>
                <textarea
                  placeholder="Optional notes regarding physical count or handover..."
                  value={principalRemarks}
                  onChange={(e) => setPrincipalRemarks(e.target.value)}
                  rows={2}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-900 outline-hidden resize-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowSignModal(false)}
                  className="px-4 py-2 border border-slate-200 rounded-xl font-bold text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handlePrincipalSign}
                  disabled={signing}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl font-bold shadow-xs flex items-center gap-1.5 cursor-pointer"
                >
                  {signing ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <>
                      <CheckCircle className="w-4 h-4" />
                      <span>Confirm &amp; Sign Report</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─── Modal 2: Official Printable Closing Slip ────────────────────────── */}
      {showPrintSlip && summaryData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg max-h-[90vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between bg-slate-900 text-white">
              <span className="font-bold text-xs uppercase tracking-wider">Day-End Cash Drawer Closing Slip</span>
              <button
                onClick={() => setShowPrintSlip(false)}
                className="p-1 rounded-lg hover:bg-white/10 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4 text-slate-900 font-sans">
              {/* Slip Header */}
              <div className="text-center pb-3 border-b border-dashed border-slate-300">
                <h2 className="text-base font-black uppercase tracking-wide">Wonder World School, Firozabad</h2>
                <p className="text-xs text-slate-500 mt-0.5">Fee Counter Cash Drawer Closing Slip</p>
                <p className="text-xs font-bold font-mono mt-1 text-slate-800">
                  Date: {summaryData.date_display} ({summaryData.academic_year})
                </p>
              </div>

              {/* Financial Figures */}
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-600">Today&apos;s Physical Cash Collected (1010):</span>
                  <span className="font-mono font-bold text-emerald-700">
                    ₹{Number(summaryData.system_cash_collected).toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Today&apos;s Online / Bank Collected (1020):</span>
                  <span className="font-mono font-bold text-indigo-700">
                    ₹{Number(summaryData.system_online_collected || 0).toLocaleString('en-IN')}
                  </span>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-1 font-bold">
                  <span>Expected Physical Cash (Today):</span>
                  <span className="font-mono">₹{expectedDrawerCash.toLocaleString('en-IN')}</span>
                </div>
                <div className="flex justify-between font-bold">
                  <span>Physical Cash Counted:</span>
                  <span className="font-mono">₹{countedFromNotes.toLocaleString('en-IN')}</span>
                </div>
                <div className="flex justify-between border-t border-dashed border-slate-300 pt-1 font-black">
                  <span>Today&apos;s Variance:</span>
                  <span className={`font-mono ${variance === 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                    {variance >= 0 ? `+₹${variance}` : `-₹${Math.abs(variance)}`}
                  </span>
                </div>
                {Number(summaryData.cumulative_cash_total || 0) > 0 && (
                  <div className="flex justify-between text-[11px] text-slate-500 pt-1 border-t border-slate-100">
                    <span>Cumulative Cash Till Date (All Days):</span>
                    <span className="font-mono font-semibold">₹{Number(summaryData.cumulative_cash_total).toLocaleString('en-IN')}</span>
                  </div>
                )}
              </div>

              {/* Denominations Breakdown */}
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200 text-[11px] space-y-1">
                <span className="font-bold text-slate-700 block">Currency Denominations Counted:</span>
                <div className="grid grid-cols-3 gap-1 text-slate-600 font-mono">
                  {DENOMINATION_DEFS.map((den) => (
                    <span key={den.key}>
                      ₹{den.value} x {denominationCounts[den.key] || 0}
                    </span>
                  ))}
                </div>
                {Number(coinsTotal || 0) > 0 && (
                  <div className="text-slate-600 font-mono pt-1 border-t border-slate-200">
                    Other Coins: ₹{coinsTotal}
                  </div>
                )}
              </div>

              {/* Signature Lines */}
              <div className="pt-8 grid grid-cols-2 gap-6 text-center text-xs">
                <div>
                  <div className="border-t border-slate-400 pt-1 font-bold text-slate-800">
                    {operatorName || 'Fee Counter Operator'}
                  </div>
                  <span className="text-[10px] text-slate-400">Cashier Signature</span>
                </div>
                <div>
                  <div className="border-t border-slate-400 pt-1 font-bold text-slate-800">
                    {summaryData.closing?.principal_signed_by || 'Principal'}
                  </div>
                  <span className="text-[10px] text-slate-400">Principal Signature</span>
                </div>
              </div>

              <div className="pt-4 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowPrintSlip(false)}
                  className="px-4 py-2 border border-slate-200 rounded-xl font-bold text-xs text-slate-600 hover:bg-slate-50 cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => triggerPortalPrint()}
                  className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>Print Slip (1-Page A4)</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Isolated 1-Page Quarter-A4 4-Part Closing Slip Print Portal */}
      {getPrintPortalContainer() && showPrintSlip && summaryData && createPortal(
        <div
          id="printable-slip"
          className="text-slate-900 font-sans border border-dashed border-slate-500 p-2.5 bg-white"
          style={{ width: '96mm', maxHeight: '136mm', pageBreakInside: 'avoid', breakInside: 'avoid' }}
        >
          {/* Part 1: School & Closing Slip Header */}
          <div className="text-center pb-1.5 border-b border-slate-300">
            <div className="text-[11px] font-black uppercase tracking-wide leading-tight">
              Wonder World School, Firozabad
            </div>
            <div className="text-[8px] font-bold uppercase tracking-wider text-slate-500">
              Day-End Cash Drawer Closing Slip
            </div>
            <div className="text-[9px] font-bold font-mono mt-0.5 text-slate-800 bg-slate-100 px-1.5 py-0.5 rounded inline-block">
              {summaryData.date_display} ({summaryData.academic_year})
            </div>
          </div>

          {/* Part 2: Today's Drawer Cash & Online Figures */}
          <div className="py-1.5 border-b border-slate-200 text-[9px] space-y-0.5">
            <div className="flex justify-between">
              <span className="text-slate-600">Today&apos;s Cash (1010):</span>
              <span className="font-mono font-bold text-emerald-700">₹{Number(summaryData.system_cash_collected).toLocaleString('en-IN')}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Today&apos;s Online (1020):</span>
              <span className="font-mono font-bold text-indigo-700">₹{Number(summaryData.system_online_collected || 0).toLocaleString('en-IN')}</span>
            </div>
            <div className="flex justify-between border-t border-dotted border-slate-300 pt-0.5 font-bold">
              <span>Expected Today:</span>
              <span className="font-mono">₹{expectedDrawerCash.toLocaleString('en-IN')}</span>
            </div>
            <div className="flex justify-between font-bold">
              <span>Physical Counted:</span>
              <span className="font-mono">₹{countedFromNotes.toLocaleString('en-IN')}</span>
            </div>
            <div className="flex justify-between font-black">
              <span>Today&apos;s Variance:</span>
              <span className={`font-mono ${variance === 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                {variance >= 0 ? `+₹${variance}` : `-₹${Math.abs(variance)}`}
              </span>
            </div>
            {Number(summaryData.cumulative_cash_total || 0) > 0 && (
              <div className="flex justify-between text-[8px] text-slate-500">
                <span>Cumulative Cash:</span>
                <span className="font-mono">₹{Number(summaryData.cumulative_cash_total).toLocaleString('en-IN')}</span>
              </div>
            )}
          </div>

          {/* Part 3: Currency Denominations */}
          <div className="py-1.5 border-b border-slate-200 text-[8px]">
            <div className="font-bold text-slate-700 mb-0.5">Denominations Counted:</div>
            <div className="grid grid-cols-3 gap-x-1 gap-y-0.5 font-mono text-slate-700">
              {DENOMINATION_DEFS.map((den) => (
                <span key={den.key}>
                  ₹{den.value}x{denominationCounts[den.key] || 0}
                </span>
              ))}
              {Number(coinsTotal || 0) > 0 && <span>Coins: ₹{coinsTotal}</span>}
            </div>
          </div>

          {/* Part 4: Signatures */}
          <div className="pt-5 grid grid-cols-2 gap-3 text-center text-[8px]">
            <div>
              <div className="border-t border-slate-400 pt-0.5 font-bold truncate">
                {operatorName || 'Fee Counter Operator'}
              </div>
              <span className="text-[7px] text-slate-500">Cashier Signature</span>
            </div>
            <div>
              <div className="border-t border-slate-400 pt-0.5 font-bold truncate">
                {summaryData.closing?.principal_signed_by || 'Principal'}
              </div>
              <span className="text-[7px] text-slate-500">Principal Signature</span>
            </div>
          </div>
        </div>,
        getPrintPortalContainer()
      )}
    </div>
  );
}
