import React, { useState, useEffect, useCallback } from 'react';
import {
  BookOpen,
  Search,
  RefreshCw,
  IndianRupee,
  Banknote,
  Smartphone,
  Hash,
  Eye,
  ChevronLeft,
  ChevronRight,
  Users,
  Calendar,
  X,
} from 'lucide-react';
import {MentorReceiptModal} from '../../components/mentor/MentorReceiptModal';
import { mentorApi } from '../../services/mentorApi';
import { normalizeMentorOptions, validateDateRange } from './mentorFilterHelpers';

const formatINR = (val) => {
  const num = Number(val) || 0;
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  });
};

export default function MentorPassbookPage() {
  const [payments, setPayments] = useState([]);
  const [summary, setSummary] = useState({
    total_received: 0,
    cash_total: 0,
    online_total: 0,
    payment_count: 0,
  });
  const [mentorNames, setMentorNames] = useState([]);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [modeFilter, setModeFilter] = useState('');
  const [mentorFilter, setMentorFilter] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [selectedReceipt, setSelectedReceipt] = useState(null);

  const dateRangeError = validateDateRange(dateFrom, dateTo);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  const fetchPayments = useCallback(async () => {
    if (dateRangeError) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await mentorApi.getPayments({
        search: debouncedSearch.trim(),
        payment_mode: modeFilter || 'ALL',
        mentor_name: mentorFilter,
        date_from: dateFrom,
        date_to: dateTo,
        page,
        page_size: 20,
      });
      setPayments(res?.payments || res?.results || []);
      setSummary(
        res?.summary
          ? {
              total_received: res.summary.total_received || 0,
              cash_total: res.summary.cash_total || 0,
              online_total: res.summary.online_total || 0,
              payment_count: res.summary.count ?? res.summary.payment_count ?? 0,
            }
          : {
              total_received: 0,
              cash_total: 0,
              online_total: 0,
              payment_count: 0,
            }
      );
      setTotalPages(res?.pagination?.total_pages || res?.total_pages || 1);
      setTotalCount(res?.pagination?.total_count ?? res?.count ?? 0);
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to load mentor passbook.');
    } finally {
      setLoading(false);
    }
  }, [debouncedSearch, modeFilter, mentorFilter, dateFrom, dateTo, page, dateRangeError]);

  const fetchMentorNames = useCallback(async () => {
    try {
      const res = await mentorApi.getMentorNames();
      const rawNames = res?.names || res?.mentor_names || [];
      if (Array.isArray(rawNames)) {
        const normalized = normalizeMentorOptions(rawNames);
        setMentorNames(normalized);
        setMentorFilter((prev) => {
          if (!prev) return '';
          const match = normalized.find((n) => n.toLowerCase() === prev.trim().toLowerCase());
          return match || '';
        });
      }
    } catch (err) {
      console.error('Failed to load mentor names:', err);
    }
  }, []);

  useEffect(() => {
    fetchMentorNames();
  }, [fetchMentorNames]);

  useEffect(() => {
    fetchPayments();
  }, [fetchPayments]);

  const handleClearFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setModeFilter('');
    setMentorFilter('');
    setDateFrom('');
    setDateTo('');
    setPage(1);
  };

  const hasActiveFilters = Boolean(search || modeFilter || mentorFilter || dateFrom || dateTo);

  return (
    <div className="space-y-4 sm:space-y-6 pb-8">
      {/* Header Card (COA style) */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
              <BookOpen className="w-5 h-5 text-emerald-600" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg sm:text-xl font-bold text-slate-900">Mentor Passbook</h1>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-slate-100 text-slate-700 border border-slate-200">
                  {totalCount} {totalCount === 1 ? 'Entry' : 'Entries'}
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                Complete history of mentor payments.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              fetchPayments();
              fetchMentorNames();
            }}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 transition-colors min-h-[40px] w-full sm:w-auto"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* 4 Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Total Received</span>
            <IndianRupee className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-lg sm:text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">
            ₹{formatINR(summary.total_received)}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Cash Total</span>
            <Banknote className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-lg sm:text-2xl font-extrabold text-emerald-700 mt-1 tabular-nums">
            ₹{formatINR(summary.cash_total)}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Online Total</span>
            <Smartphone className="w-4 h-4 text-indigo-600" />
          </div>
          <p className="text-lg sm:text-2xl font-extrabold text-indigo-700 mt-1 tabular-nums">
            ₹{formatINR(summary.online_total)}
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Payments</span>
            <Hash className="w-4 h-4 text-slate-500" />
          </div>
          <p className="text-lg sm:text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">
            {summary.payment_count}
          </p>
        </div>
      </div>

      {/* Filters Card */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {/* Search */}
          <div className="relative lg:col-span-2">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search mentor, receipt #, note, UTR..."
              className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 text-base sm:text-sm text-slate-900 outline-none min-h-[44px]"
            />
          </div>

          {/* Mentor Filter */}
          <div className="relative">
            <Users className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <select
              value={mentorFilter}
              onChange={(e) => {
                setMentorFilter(e.target.value);
                setPage(1);
              }}
              className="w-full pl-10 pr-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 text-base sm:text-sm text-slate-900 outline-none min-h-[44px]"
            >
              <option value="">All Mentors</option>
              {mentorNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>

          {/* Mode Filter */}
          <select
            value={modeFilter}
            onChange={(e) => {
              setModeFilter(e.target.value);
              setPage(1);
            }}
            className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 text-base sm:text-sm text-slate-900 outline-none min-h-[44px]"
          >
            <option value="">All Modes</option>
            <option value="CASH">Cash</option>
            <option value="ONLINE">Online / UPI</option>
          </select>

          {/* Date Range */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="relative">
              <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none hidden sm:block" />
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setPage(1);
                }}
                aria-label="From date"
                className="w-full sm:pl-8 px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-base sm:text-xs text-slate-900 outline-none min-h-[44px]"
              />
            </div>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              aria-label="To date"
              className="w-full px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-base sm:text-xs text-slate-900 outline-none min-h-[44px]"
            />
          </div>
        </div>

        {(dateRangeError || hasActiveFilters) && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {dateRangeError ? (
              <p className="text-xs font-semibold text-rose-600">{dateRangeError}</p>
            ) : (
              <span />
            )}
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleClearFilters}
                className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                Clear filters
              </button>
            )}
          </div>
        )}
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold">
          {errorMsg}
        </div>
      )}

      {/* Mobile Card List (< 768px) */}
      <div className="md:hidden space-y-3">
        {payments.length === 0 && !loading ? (
          <div className="bg-white rounded-2xl border border-slate-200/80 p-8 text-center text-xs text-slate-500 space-y-2">
            <p>{hasActiveFilters ? 'No mentor payments match the filters' : 'No mentor payments yet.'}</p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleClearFilters}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                Clear filters
              </button>
            )}
          </div>
        ) : (
          payments.map((p) => (
            <div
              key={p.id}
              className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 space-y-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-mono font-bold text-slate-500">{p.receipt_number}</p>
                  <p className="text-sm font-bold text-slate-900 truncate">{p.mentor_name}</p>
                  {p.mobile_number && (
                    <p className="text-[11px] font-medium text-slate-600">{p.mobile_number}</p>
                  )}
                  <p className="text-[11px] text-slate-500">{p.payment_date}</p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-base font-extrabold text-emerald-700 tabular-nums">
                    ₹{formatINR(p.amount)}
                  </p>
                  <span
                    className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                      p.payment_mode === 'CASH'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                    }`}
                  >
                    {p.payment_mode === 'CASH' ? 'Cash' : 'Online'}
                  </span>
                </div>
              </div>

              {(p.reference_number || p.note) && (
                <div className="text-xs text-slate-600 bg-slate-50 rounded-xl p-2.5 space-y-0.5">
                  {p.reference_number && <p>Ref: {p.reference_number}</p>}
                  {p.note && <p>{p.note}</p>}
                </div>
              )}

              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setSelectedReceipt(p)}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 min-h-[44px]"
                >
                  <Eye className="w-3.5 h-3.5" />
                  View Receipt
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Desktop Table (>= 768px) */}
      <div className="hidden md:block bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-900 text-white text-[11px] font-bold uppercase tracking-wider">
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Receipt #</th>
                <th className="py-3 px-4">Mentor Name</th>
                <th className="py-3 px-4">Mobile</th>
                <th className="py-3 px-4">Mode</th>
                <th className="py-3 px-4">Ref / Note</th>
                <th className="py-3 px-4 text-right">Amount</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {payments.length === 0 && !loading ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500 text-xs">
                    <div className="space-y-2">
                      <p>{hasActiveFilters ? 'No mentor payments match the filters' : 'No mentor payments yet.'}</p>
                      {hasActiveFilters && (
                        <button
                          type="button"
                          onClick={handleClearFilters}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                          Clear filters
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                payments.map((p) => (
                  <tr key={p.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">{p.payment_date}</td>
                    <td className="py-3 px-4 text-xs font-mono font-bold text-slate-800 whitespace-nowrap">
                      {p.receipt_number}
                    </td>
                    <td className="py-3 px-4 font-semibold text-slate-900">{p.mentor_name}</td>
                    <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                      {p.mobile_number}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          p.payment_mode === 'CASH'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                        }`}
                      >
                        {p.payment_mode === 'CASH' ? 'Cash' : 'Online'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-500 max-w-[240px] truncate">
                      {p.reference_number ? `Ref: ${p.reference_number}` : ''}
                      {p.reference_number && p.note ? ' • ' : ''}
                      {p.note || (!p.reference_number ? '—' : '')}
                    </td>
                    <td className="py-3 px-4 text-right font-extrabold text-emerald-700 tabular-nums whitespace-nowrap">
                      ₹{formatINR(p.amount)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => setSelectedReceipt(p)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        View Receipt
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between bg-white rounded-2xl border border-slate-200/80 px-4 py-3 text-xs text-slate-600">
          <span>
            Page <strong>{page}</strong> of <strong>{totalPages}</strong> ({totalCount} total)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 disabled:opacity-40 font-semibold"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              Prev
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 disabled:opacity-40 font-semibold"
            >
              Next
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Receipt Modal */}
      <MentorReceiptModal
        receipt={selectedReceipt}
        onClose={() => setSelectedReceipt(null)}
      />
    </div>
  );
}
