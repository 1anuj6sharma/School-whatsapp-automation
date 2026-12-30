import React, { useState, useEffect, useMemo } from 'react';
import {
  UserCheck,
  IndianRupee,
  Banknote,
  Smartphone,
  Calendar,
  FileText,
  Hash,
  CheckCircle2,
  AlertCircle,
  Sparkles,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import {CashDenominationGrid, 
  createEmptyDenomCounts,
  computeDenominationTotal,
  DENOMINATIONS,
} from '../../components/CashDenominationGrid';
import {MentorReceiptModal} from '../../components/mentor/MentorReceiptModal';
import { mentorApi } from '../../services/mentorApi';
import { getLocalDateString } from '../../utils/academicYears';

const formatINR = (val) => {
  const num = Number(val) || 0;
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  });
};

const buildSuggestedChange = (changeAmount) => {
  const result = createEmptyDenomCounts();
  let remaining = Math.round(Number(changeAmount) || 0);
  if (remaining <= 0) return result;

  for (const d of DENOMINATIONS) {
    if (remaining >= d.value) {
      const count = Math.floor(remaining / d.value);
      result[String(d.value)] = count;
      remaining -= count * d.value;
    }
  }
  return result;
};

export default function MentorPaymentPage({ onNavigate }) {
  const [mentorName, setMentorName] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [mentorSuggestions, setMentorSuggestions] = useState([]);
  const [amount, setAmount] = useState('');
  const [paymentMode, setPaymentMode] = useState('CASH');
  const [paymentDate, setPaymentDate] = useState(() => getLocalDateString());
  const [referenceNumber, setReferenceNumber] = useState('');
  const [note, setNote] = useState('');

  const [cashReceivedCounts, setCashReceivedCounts] = useState(() => createEmptyDenomCounts());
  const [cashReturnedCounts, setCashReturnedCounts] = useState(() => createEmptyDenomCounts());

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [receiptPayment, setReceiptPayment] = useState(null);

  const loadMentorNames = async () => {
    try {
      const res = await mentorApi.getMentorNames();
      if (Array.isArray(res?.mentor_names)) {
        setMentorSuggestions(res.mentor_names);
      }
    } catch (err) {
      console.error('Failed to load mentor names:', err);
    }
  };

  useEffect(() => {
    loadMentorNames();
  }, []);

  const parsedAmount = useMemo(() => {
    const n = parseFloat(amount);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0;
  }, [amount]);

  const totalCashReceived = useMemo(
    () => computeDenominationTotal(cashReceivedCounts),
    [cashReceivedCounts]
  );

  const totalCashReturned = useMemo(
    () => computeDenominationTotal(cashReturnedCounts),
    [cashReturnedCounts]
  );

  const expectedCashReturn = useMemo(() => {
    if (paymentMode !== 'CASH' || parsedAmount <= 0) return 0;
    const diff = totalCashReceived - parsedAmount;
    return diff > 0 ? Math.round(diff * 100) / 100 : 0;
  }, [paymentMode, parsedAmount, totalCashReceived]);

  const cashReturnRemaining = useMemo(() => {
    if (expectedCashReturn <= 0) return 0;
    return Math.round((expectedCashReturn - totalCashReturned) * 100) / 100;
  }, [expectedCashReturn, totalCashReturned]);

  const isCashValid = useMemo(() => {
    if (paymentMode !== 'CASH') return true;
    if (parsedAmount <= 0) return false;
    if (totalCashReceived < parsedAmount) return false;
    if (expectedCashReturn > 0 && Math.abs(cashReturnRemaining) > 0.001) return false;
    if (expectedCashReturn === 0 && totalCashReturned > 0) return false;
    return true;
  }, [paymentMode, parsedAmount, totalCashReceived, expectedCashReturn, cashReturnRemaining, totalCashReturned]);

  const canSubmit = useMemo(() => {
    if (!mentorName.trim()) return false;
    if (parsedAmount <= 0) return false;
    if (!paymentDate) return false;
    if (paymentMode === 'CASH' && !isCashValid) return false;
    return !submitting;
  }, [mentorName, parsedAmount, paymentDate, paymentMode, isCashValid, submitting]);

  const handleModeChange = (mode) => {
    setPaymentMode(mode);
    setErrorMsg('');
    if (mode !== 'CASH') {
      setCashReceivedCounts(createEmptyDenomCounts());
      setCashReturnedCounts(createEmptyDenomCounts());
    } else {
      setReferenceNumber('');
    }
  };

  const handleSuggestReturn = () => {
    if (expectedCashReturn <= 0) return;
    setCashReturnedCounts(buildSuggestedChange(expectedCashReturn));
  };

  const handleResetForm = () => {
    setMentorName('');
    setMobileNumber('');
    setAmount('');
    setPaymentMode('CASH');
    setPaymentDate(getLocalDateString());
    setReferenceNumber('');
    setNote('');
    setCashReceivedCounts(createEmptyDenomCounts());
    setCashReturnedCounts(createEmptyDenomCounts());
    setErrorMsg('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canSubmit) return;

    setSubmitting(true);
    setErrorMsg('');
    try {
      const payload = {
        mentor_name: mentorName.trim(),
        mobile_number: mobileNumber.trim(),
        amount: parsedAmount,
        payment_mode: paymentMode,
        payment_date: paymentDate,
        note: paymentMode === 'ONLINE' ? note.trim() : '',
      };
      if (paymentMode === 'ONLINE') {
        payload.reference_number = referenceNumber.trim();
      } else {
        payload.cash_denominations = {
          received: cashReceivedCounts,
          returned: expectedCashReturn > 0 ? cashReturnedCounts : createEmptyDenomCounts(),
        };
      }

      const saved = await mentorApi.createPayment(payload);
      setReceiptPayment(saved);
      handleResetForm();
      loadMentorNames();
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to save mentor payment.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4 sm:space-y-6 pb-8">
      {/* Header Card (COA style) */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 sm:p-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-center shrink-0">
              <UserCheck className="w-5 h-5 text-emerald-600" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg sm:text-xl font-bold text-slate-900">Mentor Payment</h1>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-bold uppercase tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200">
                  Direct Receipt
                </span>
              </div>
              <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
                Record mentor payments in Cash or Online / UPI and generate an instant sequential receipt.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleResetForm}
            className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-slate-700 transition-colors min-h-[40px] w-full sm:w-auto"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Reset Form
          </button>
        </div>
      </div>

      {/* Main Form */}
      <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-6 items-start">
        {/* Left Column: Payment Details */}
        <div className="lg:col-span-6 bg-white rounded-2xl border border-slate-200/80 shadow-sm p-4 sm:p-6 space-y-4">
          <h2 className="text-sm font-bold uppercase tracking-wider text-slate-700 flex items-center gap-2">
            <IndianRupee className="w-4 h-4 text-emerald-600" />
            Payment Details
          </h2>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Mentor Name */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Mentor Name <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              list="mentor-name-suggestions"
              value={mentorName}
              onChange={(e) => setMentorName(e.target.value)}
              placeholder="Enter mentor name"
              required
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm text-slate-900 outline-none transition-all min-h-[44px]"
            />
            <datalist id="mentor-name-suggestions">
              {mentorSuggestions.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            {mentorSuggestions.length > 0 && (
              <p className="text-[11px] text-slate-400 mt-1">
                Start typing to pick a previously recorded mentor or enter a new name.
              </p>
            )}
          </div>

          {/* Mobile Number */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Mobile Number<span className="text-rose-500">*</span>
            </label>
            <input
              type="tel"
              inputMode="tel"
              value={mobileNumber}
              onChange={(e) => setMobileNumber(e.target.value)}
              placeholder="Enter mentor mobile number"
              required
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm text-slate-900 outline-none transition-all min-h-[44px]"
            />
          </div>

          {/* Amount & Date */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Amount (₹) <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-sm">
                  ₹
                </span>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  required
                  className="w-full pl-8 pr-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm font-bold text-slate-900 outline-none transition-all min-h-[44px]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Payment Date <span className="text-rose-500">*</span>
              </label>
              <div className="relative">
                <Calendar className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="date"
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                  required
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm text-slate-900 outline-none transition-all min-h-[44px]"
                />
              </div>
            </div>
          </div>

          {/* Payment Mode */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Payment Mode <span className="text-rose-500">*</span>
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => handleModeChange('CASH')}
                className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border text-xs sm:text-sm font-bold transition-all min-h-[44px] ${
                  paymentMode === 'CASH'
                    ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                <Banknote className="w-4 h-4" />
                Cash
              </button>
              <button
                type="button"
                onClick={() => handleModeChange('ONLINE')}
                className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border text-xs sm:text-sm font-bold transition-all min-h-[44px] ${
                  paymentMode === 'ONLINE'
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                <Smartphone className="w-4 h-4" />
                Online / UPI
              </button>
            </div>
          </div>

          {/* Reference Number (Online only) */}
          {paymentMode === 'ONLINE' && (
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Reference / UTR Number (Optional)
              </label>
              <div className="relative">
                <Hash className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  placeholder="UPI / Bank transaction reference"
                  className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 text-sm text-slate-900 outline-none transition-all min-h-[44px]"
                />
              </div>
            </div>
          )}

          {/* Add Reference (Online only) */}
          {paymentMode === 'ONLINE' && (
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              Add Reference
            </label>
            <div className="relative">
              <FileText className="w-4 h-4 text-slate-400 absolute left-3.5 top-3 pointer-events-none" />
              <textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="e.g. Monthly mentor settlement, workshop advance..."
                className="w-full pl-10 pr-3.5 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 focus:ring-2 focus:ring-emerald-500/20 text-sm text-slate-900 outline-none transition-all resize-none"
              />
            </div>
          </div>
          )}

          {/* Submit Button */}
          <div className="pt-2">
            <button
              type="submit"
              disabled={!canSubmit}
              className={`w-full py-3 px-4 rounded-xl font-bold text-sm flex items-center justify-center gap-2 transition-all min-h-[46px] ${
                canSubmit
                  ? 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm'
                  : 'bg-slate-200 text-slate-400 cursor-not-allowed'
              }`}
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Saving Receipt...
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  Save Payment &amp; Generate Receipt
                </>
              )}
            </button>
          </div>
        </div>

        {/* Right Column: Cash Denomination Counters (Cash mode only) */}
        <div className="lg:col-span-6 space-y-4">
          {paymentMode === 'CASH' ? (
            <>
              <CashDenominationGrid
                title="Cash Received"
                badgeLabel="Total Received"
                counts={cashReceivedCounts}
                onChange={setCashReceivedCounts}
                accentColor="emerald"
              />

              {/* Cash validation / status banner */}
              {parsedAmount > 0 && totalCashReceived < parsedAmount && (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>
                    Cash received (₹{formatINR(totalCashReceived)}) is less than amount payable (₹{formatINR(parsedAmount)}).
                    Short by ₹{formatINR(parsedAmount - totalCashReceived)}.
                  </span>
                </div>
              )}

              {parsedAmount > 0 && totalCashReceived === parsedAmount && totalCashReturned === 0 && (
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>Exact cash received (₹{formatINR(totalCashReceived)}). Cash verified.</span>
                </div>
              )}

              {/* Cash Returned Denomination Counter */}
              {expectedCashReturn > 0 && (
                <div className="space-y-2.5">
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-amber-900">
                      Cash to return: ₹{formatINR(expectedCashReturn)}
                      <span className="ml-2 font-normal text-amber-700">
                        (Returned: ₹{formatINR(totalCashReturned)} • Remaining: ₹{formatINR(Math.max(0, cashReturnRemaining))})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={handleSuggestReturn}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold transition-colors"
                    >
                      <Sparkles className="w-3 h-3" />
                      Suggest cash return
                    </button>
                  </div>

                  <CashDenominationGrid
                    title="Cash Returned Denomination Counter"
                    badgeLabel="Total Returned"
                    counts={cashReturnedCounts}
                    onChange={setCashReturnedCounts}
                    accentColor="amber"
                  />

                  {Math.abs(cashReturnRemaining) <= 0.001 ? (
                    <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>Cash verified: Received ₹{formatINR(totalCashReceived)} − Paid ₹{formatINR(parsedAmount)} = Returned ₹{formatINR(totalCashReturned)}.</span>
                    </div>
                  ) : (
                    <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-center gap-2">
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>
                        {cashReturnRemaining > 0
                          ? `Still need to return ₹${formatINR(cashReturnRemaining)} in denominations.`
                          : `Returned ₹${formatINR(Math.abs(cashReturnRemaining))} extra. Please adjust denominations.`}
                      </span>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm p-6 text-center space-y-2">
              <div className="w-11 h-11 rounded-xl bg-indigo-50 border border-indigo-200 flex items-center justify-center mx-auto">
                <Smartphone className="w-5 h-5 text-indigo-600" />
              </div>
              <h3 className="text-sm font-bold text-slate-900">Online / UPI Payment Selected</h3>
              <p className="text-xs text-slate-500 max-w-sm mx-auto">
                Cash denomination counters are hidden for Online / UPI payments. Enter the amount, optional UTR/reference number, and click Save Payment &amp; Generate Receipt.
              </p>
            </div>
          )}
        </div>
      </form>

      {/* Success / Receipt Modal */}
      <MentorReceiptModal
        receipt={receiptPayment}
        onClose={() => {
          setReceiptPayment(null);
          handleResetForm();
        }}
        onOpenPassbook={
          onNavigate
            ? () => {
                setReceiptPayment(null);
                handleResetForm();
                onNavigate('mentor-passbook');
              }
            : undefined
        }
      />
    </div>
  );
}
