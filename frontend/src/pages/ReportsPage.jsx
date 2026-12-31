import React, { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  FileText,
  Search,
  Printer,
  Eye,
  X,
  RefreshCw,
  Calendar,
  IndianRupee,
  Receipt,
  ChevronLeft,
  ChevronRight,
  Loader2,
  CheckCircle2,
} from 'lucide-react';
import { api } from '../services/api';
import { LoadingSpinner } from '../components/LoadingSpinner';
import { CashDetailsTables, CashDetailsSummary } from '../components/CashDetailsTables';
import { FeeReceiptSlip, buildFeeReceiptDisplay, getValidFatherName, formatAllocationLabel, getClassOnlyDisplay, getReceiptSchoolName } from '../components/FeeReceiptSlip';
import { PrintReceiptNumberDialog } from '../components/PrintReceiptNumberDialog';
import { getPrintPortalContainer, triggerIsolatedReceiptPrint } from '../utils/printHelper';
import { useAcademicSession } from '../context/AcademicSessionContext';

const formatINR = (val) => {
  const n = Number(val || 0);
  if (Number.isNaN(n)) return '₹0.00';
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

export function ReportsPage({ showToast }) {
  const { academicYear } = useAcademicSession();
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [paymentMode, setPaymentMode] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);

  const [receipts, setReceipts] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [totalAmount, setTotalAmount] = useState('0.00');
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [selectedReceipt, setSelectedReceipt] = useState(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [showPrintNumDialog, setShowPrintNumDialog] = useState(false);
  const [printReceiptNumber, setPrintReceiptNumber] = useState('');

  // Debounce search input
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  const fetchReceipts = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.getFeeReceipts({
        academic_year: academicYear,
        search: debouncedSearch,
        payment_mode: paymentMode,
        date_from: dateFrom,
        date_to: dateTo,
        page,
        page_size: 50,
      });
      setReceipts(Array.isArray(res?.results) ? res.results : []);
      setTotalCount(Number(res?.total_count || 0));
      setTotalAmount(res?.total_amount || '0.00');
      setTotalPages(Number(res?.total_pages || 1));
    } catch (err) {
      setError(err.message || 'Failed to load fee receipts.');
    } finally {
      setLoading(false);
    }
  }, [academicYear, debouncedSearch, paymentMode, dateFrom, dateTo, page]);

  useEffect(() => {
    setPage(1);
  }, [academicYear]);

  useEffect(() => {
    fetchReceipts();
  }, [fetchReceipts]);

  const handleOpenReceipt = async (row) => {
    setLoadingDetail(true);
    try {
      const detail = await api.getFeeReceiptDetail(row.session_id);
      setSelectedReceipt(detail);
    } catch (err) {
      showToast?.({
        type: 'error',
        title: 'Could Not Open Receipt',
        message: err.message || 'Failed to load saved receipt details.',
      });
    } finally {
      setLoadingDetail(false);
    }
  };

  const handlePrintReceipt = () => {
    setShowPrintNumDialog(true);
  };

  const handleConfirmPrint = (typedNo) => {
    setPrintReceiptNumber(typedNo);
    setShowPrintNumDialog(false);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const clearAfter = () => {
          setPrintReceiptNumber('');
          window.removeEventListener('afterprint', clearAfter);
        };
        window.addEventListener('afterprint', clearAfter);
        triggerIsolatedReceiptPrint('printable-receipt');
        setTimeout(() => setPrintReceiptNumber(''), 3000);
      });
    });
  };

  const handleResetFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setPaymentMode('ALL');
    setDateFrom('');
    setDateTo('');
    setPage(1);
  };

  return (
    <div className="max-w-7xl mx-auto space-y-4 sm:space-y-6">
      {/* Top Summary & Controls */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center text-emerald-700 shrink-0">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">Issued Fee Receipts Archive</h2>
            <p className="text-xs text-slate-500">
              Read-only archive of saved student fee receipts for viewing and exact slip reprinting.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={fetchReceipts}
            disabled={loading}
            className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Receipts Found</p>
            <p className="text-2xl font-black text-slate-900 mt-1 tabular-nums">{totalCount}</p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-slate-100 flex items-center justify-center text-slate-600">
            <Receipt className="w-5 h-5" />
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Amount Collected</p>
            <p className="text-2xl font-black text-emerald-700 mt-1 tabular-nums">{formatINR(totalAmount)}</p>
          </div>
          <div className="w-10 h-10 rounded-xl bg-emerald-50 flex items-center justify-center text-emerald-700">
            <IndianRupee className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Filters Card */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-2xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="lg:col-span-2 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search receipt no, student name, SR no, mobile..."
              className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div>
            <select
              value={paymentMode}
              onChange={(e) => {
                setPaymentMode(e.target.value);
                setPage(1);
              }}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="ALL">All Modes</option>
              <option value="CASH">Cash (1010)</option>
              <option value="ONLINE">Online / UPI (1020)</option>
            </select>
          </div>

          <div className="relative">
            <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              aria-label="From date"
              className="w-full pl-8 pr-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div className="flex items-center gap-2">
            <div className="relative flex-1">
              <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setPage(1);
                }}
                aria-label="To date"
                className="w-full pl-8 pr-2.5 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            {(search || paymentMode !== 'ALL' || dateFrom || dateTo) && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="px-2.5 py-2 text-xs font-bold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-xl transition-all cursor-pointer shrink-0"
                title="Clear filters"
              >
                Clear
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Receipts Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xs overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-bold text-slate-800">
            Student Fee Receipts ({totalCount})
          </h3>
          {totalPages > 1 && (
            <span className="text-xs font-medium text-slate-500">
              Page {page} of {totalPages}
            </span>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-900 text-slate-200 text-[11px] font-bold uppercase tracking-wider">
                <th className="py-3 px-4">Receipt No</th>
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Student &amp; SR No</th>
                <th className="py-3 px-4">Class</th>
                <th className="py-3 px-4">Category</th>
                <th className="py-3 px-4">Mode</th>
                <th className="py-3 px-4 text-right">Amount Paid</th>
                <th className="py-3 px-4 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={8} className="py-12">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <LoadingSpinner size="md" />
                      <span className="text-xs font-medium text-slate-500">Loading saved receipts...</span>
                    </div>
                  </td>
                </tr>
              ) : error ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-rose-600 font-semibold">
                    {error}
                  </td>
                </tr>
              ) : receipts.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-500 font-medium">
                    No verified fee receipts found for the selected filters.
                  </td>
                </tr>
              ) : (
                receipts.map((r) => (
                  <tr key={r.session_id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-4 font-mono font-bold text-slate-900 whitespace-nowrap">
                      #{r.receipt_number}
                    </td>
                    <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{r.date}</td>
                    <td className="py-3 px-4">
                      <div className="font-bold text-slate-900">{r.student_name}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {r.admission_number || '—'}
                        {r.whatsapp_number ? ` • ${r.whatsapp_number}` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-slate-700">
                      <div className="font-semibold">{r.class_name || '—'}</div>
                      {r.parent_name && <div className="text-[11px] text-slate-500">{r.parent_name}</div>}
                    </td>
                    <td className="py-3 px-4 text-slate-700">{r.fee_category || '—'}</td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold ${
                          r.payment_mode === 'ONLINE'
                            ? 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                            : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        }`}
                      >
                        {r.payment_mode === 'ONLINE' ? 'Online / UPI' : 'Cash'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                      {formatINR(r.amount_paid)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleOpenReceipt(r)}
                        disabled={loadingDetail}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-[11px] font-bold transition-all cursor-pointer disabled:opacity-50"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>View / Print</span>
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between bg-slate-50">
            <span className="text-xs text-slate-600">
              Showing page <strong>{page}</strong> of <strong>{totalPages}</strong>
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || loading}
                className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                Prev
              </button>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages || loading}
                className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 flex items-center gap-1 cursor-pointer"
              >
                Next
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Receipt View & Reprint Modal */}
      {selectedReceipt && (() => {
        const rcpDisplay = buildFeeReceiptDisplay(selectedReceipt);
        const hasCash = selectedReceipt.payment_mode !== 'ONLINE' && Boolean(selectedReceipt.cash_denominations);
        return (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-lg overflow-hidden my-auto">
              {/* Modal Header */}
              <div className="bg-slate-900 px-5 py-4 flex items-center justify-between text-white">
                <div className="flex items-center gap-2.5">
                  <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                      {getReceiptSchoolName(selectedReceipt)}
                    </p>
                    <h3 className="text-sm font-bold">
                      System Receipt #{selectedReceipt.receipt_number}
                    </h3>
                    <p className="text-[11px] text-slate-300">
                      {selectedReceipt.date} • {selectedReceipt.payment_mode === 'ONLINE' ? 'Online / UPI' : 'Cash'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedReceipt(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* On-screen-only Archived Copy notice for old receipts without snapshot */}
              {selectedReceipt.is_archived_fallback && (
                <div className="px-5 py-2 bg-amber-50 border-b border-amber-200 text-[11px] font-medium text-amber-800">
                  Archived copy - some details unavailable
                </div>
              )}

              {/* Modal Body */}
              <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto text-xs">
                {(() => {
                  const fatherName = getValidFatherName(selectedReceipt);
                  const payerName = selectedReceipt.is_archived_fallback ? '' : String(selectedReceipt.payer_name || '').trim();
                  return (
                <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3.5 rounded-xl border border-slate-200">
                  <div>
                    <span className="text-[10px] font-bold uppercase text-slate-400">Student Name</span>
                    <p className="font-bold text-slate-900">{selectedReceipt.student_name}</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase text-slate-400">SR No</span>
                    <p className="font-mono font-bold text-slate-900">{rcpDisplay.srNo}</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase text-slate-400">Mobile No</span>
                    <p className="font-mono font-semibold text-slate-800">{selectedReceipt.whatsapp_number || '—'}</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase text-slate-400">Class</span>
                    <p className="font-semibold text-slate-800">{getClassOnlyDisplay(selectedReceipt)}</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase text-slate-400">Father&apos;s Name</span>
                    <p className="font-semibold text-slate-800">{fatherName}</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase text-slate-400">Category</span>
                    <p className="font-semibold text-slate-800">{rcpDisplay.displayCategory}</p>
                  </div>
                  <div>
                    <span className="text-[10px] font-bold uppercase text-slate-400">Collected By</span>
                    <p className="font-semibold text-slate-800">{selectedReceipt.collected_by || '—'}</p>
                  </div>
                  {payerName && (
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-400">Payer</span>
                      <p className="font-semibold text-slate-800">{payerName}</p>
                    </div>
                  )}
                </div>
                  );
                })()}

                {/* Amount Paid */}
                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="bg-emerald-50 px-4 py-3 flex items-center justify-between">
                    <span className="font-bold text-emerald-900 uppercase">Amount Paid</span>
                    <span className="text-lg font-black font-mono text-emerald-800">
                      ₹{Number(selectedReceipt.amount_paid || 0).toLocaleString('en-IN')}
                    </span>
                  </div>
                </div>

                {/* Payment Allocation */}
                {rcpDisplay.hasAllocation && (
                  <div className="rounded-xl border border-slate-200 p-3.5 space-y-1.5">
                    <div className="text-[11px] font-bold uppercase text-slate-500">Payment Allocation</div>
                    {rcpDisplay.tuitionAllocRows.map((row, idx) => (
                      <div key={idx} className="flex justify-between text-slate-700">
                        <span>{formatAllocationLabel(row.label)}</span>
                        <span className="font-mono font-semibold text-slate-900">
                          ₹{Number(row.amount || 0).toLocaleString('en-IN')}
                        </span>
                      </div>
                    ))}
                    {rcpDisplay.latePenaltyPaid > 0 && (
                      <div className="flex justify-between text-slate-700">
                        <span>Late Payment Paid</span>
                        <span className="font-mono font-semibold text-slate-900">
                          ₹{rcpDisplay.latePenaltyPaid.toLocaleString('en-IN')}
                        </span>
                      </div>
                    )}
                  </div>
                )}

                {/* Due Summary */}
                <div className="rounded-xl border border-slate-200 p-3.5 space-y-1.5 bg-white">
                  {Number(selectedReceipt.discount_amount || 0) > 0 && (
                    <div className="flex justify-between text-slate-600">
                      <span>10% Advance Discount</span>
                      <span className="font-mono font-semibold text-slate-900">
                        -₹{Number(selectedReceipt.discount_amount).toLocaleString('en-IN')}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-600">
                    <span>Late Payment Due</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {rcpDisplay.latePenaltyDue !== null ? `₹${rcpDisplay.latePenaltyDue.toLocaleString('en-IN')}` : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Total Tuition Due</span>
                    <span className="font-mono font-semibold text-slate-900">
                      {rcpDisplay.totalTuitionDue !== null ? `₹${rcpDisplay.totalTuitionDue.toLocaleString('en-IN')}` : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between font-bold text-slate-900 pt-1.5 border-t border-slate-200">
                    <span>Total Due</span>
                    <span className="font-mono">
                      {rcpDisplay.totalDue !== null ? `₹${rcpDisplay.totalDue.toLocaleString('en-IN')}` : '—'}
                    </span>
                  </div>
                </div>

                {/* Cash Denominations */}
                {hasCash && (
                  <div className="rounded-xl border border-slate-200 p-3.5 space-y-2">
                    <CashDetailsTables receipt={selectedReceipt} variant="screen" showSummary={false} />
                    <CashDetailsSummary receipt={selectedReceipt} variant="screen" />
                  </div>
                )}

                {selectedReceipt.note && (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 text-slate-700">
                    <span className="font-bold whitespace-nowrap">Add Reference:</span> {selectedReceipt.note}
                  </div>
                )}
              </div>

              {/* Modal Footer */}
              <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setSelectedReceipt(null)}
                  className="px-4 py-2 border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handlePrintReceipt}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
                >
                  <Printer className="w-4 h-4" />
                  <span>Print Receipt</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Print Receipt Number Prompt (ephemeral, never stored) */}
      <PrintReceiptNumberDialog
        isOpen={showPrintNumDialog}
        systemReceiptNumber={selectedReceipt?.receipt_number}
        onCancel={() => setShowPrintNumDialog(false)}
        onConfirm={handleConfirmPrint}
      />

      {/* Isolated 10.4 x 14.5 cm Slip Print Portal */}
      {getPrintPortalContainer() && selectedReceipt && createPortal(
        <FeeReceiptSlip receipt={selectedReceipt} id="printable-receipt" printReceiptNumber={printReceiptNumber} />,
        getPrintPortalContainer()
      )}
    </div>
  );
}
export default ReportsPage;
