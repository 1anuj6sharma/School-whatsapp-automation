import React, { useState, useEffect, useMemo } from 'react';
import { Home, Building2, Printer, AlertTriangle, Wallet } from 'lucide-react';
import { triggerIsolatedReceiptPrint } from '../../utils/printHelper';
import { CashHandoverSlip } from './CashHandoverSlip';

const IFSC_REGEX = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const CUSTOMER_ID_REGEX = /^[A-Za-z0-9-/]+$/;

const formatINR = (val) => {
  const num = Number(val) || 0;
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  });
};

export function CashHandoverCard({
  selectedDate,
  operatorName,
  operatorNotes,
  denominationCounts,
  coinsTotal = 0,
  countedFromNotes = 0,
  onlineTotal = 0,
  studentCash = 0,
  mentorCash = 0,
  studentOnline = 0,
  mentorOnline = 0,
}) {
  const [handoverTarget, setHandoverTarget] = useState('HOME'); // 'HOME' | 'BANK'
  const [bankName, setBankName] = useState('');
  const [ifscCode, setIfscCode] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [touched, setTouched] = useState({ bankName: false, ifscCode: false, customerId: false });
  const [attemptedSubmit, setAttemptedSubmit] = useState(false);

  const [printing, setPrinting] = useState(false);
  const [slipOpen, setSlipOpen] = useState(false);
  const [generatedAt, setGeneratedAt] = useState('');

  // Reset Bank fields when page date changes
  useEffect(() => {
    setBankName('');
    setIfscCode('');
    setCustomerId('');
    setTouched({ bankName: false, ifscCode: false, customerId: false });
    setAttemptedSubmit(false);
  }, [selectedDate]);

  const trimmedBankName = bankName.trim();
  const normalizedIfsc = ifscCode.trim().toUpperCase();
  const trimmedCustomerId = customerId.trim();

  const bankErrors = useMemo(() => {
    const errors = {};
    if (!trimmedBankName) {
      errors.bankName = 'Bank Name is required.';
    }
    if (!normalizedIfsc) {
      errors.ifscCode = 'IFSC Code is required.';
    } else if (!IFSC_REGEX.test(normalizedIfsc)) {
      errors.ifscCode = 'Enter a valid 11-character IFSC (e.g. SBIN0001234).';
    }
    if (!trimmedCustomerId) {
      errors.customerId = 'Customer ID is required.';
    } else if (!CUSTOMER_ID_REGEX.test(trimmedCustomerId)) {
      errors.customerId = 'Use only letters, digits, hyphen (-), or slash (/).';
    }
    return errors;
  }, [trimmedBankName, normalizedIfsc, trimmedCustomerId]);

  const isBankValid = Object.keys(bankErrors).length === 0;
  const hasCash = Number(countedFromNotes) > 0;
  const canPrint = hasCash && (handoverTarget === 'HOME' || isBankValid) && !printing;

  const handlePrintSlip = () => {
    if (handoverTarget === 'BANK' && !isBankValid) {
      setAttemptedSubmit(true);
      return;
    }
    if (!hasCash || printing) return;

    setPrinting(true);
    const nowStr = new Date().toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    setGeneratedAt(nowStr);
    setSlipOpen(true);

    const prevTitle = document.title;
    const targetLabel = handoverTarget === 'BANK' ? 'Bank' : 'Home';
    document.title = `Cash-Handover-${selectedDate}-${targetLabel}`;

    const restore = () => {
      document.title = prevTitle;
      setPrinting(false);
      window.removeEventListener('afterprint', restore);
    };
    window.addEventListener('afterprint', restore);

    triggerIsolatedReceiptPrint('printable-receipt');

    setTimeout(() => {
      document.title = prevTitle;
      setPrinting(false);
    }, 1800);
  };

  return (
    <>
      <div className="bg-white rounded-2xl border border-slate-200/90 p-5 space-y-4 shadow-xs">
        {/* Header */}
        <div>
          <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center gap-1.5">
            <Wallet className="w-4 h-4 text-emerald-600" />
            <span>Cash Handover Details</span>
          </h3>
          <p className="text-xs text-slate-500 mt-1">
            Choose where today&apos;s cash goes and print the slip
          </p>
        </div>

        {/* Home / Bank Segmented Selector */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setHandoverTarget('HOME')}
            className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-[0.99] ${
              handoverTarget === 'HOME'
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <Home className="w-4 h-4 shrink-0" />
            <span>Home</span>
          </button>
          <button
            type="button"
            onClick={() => setHandoverTarget('BANK')}
            className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-[0.99] ${
              handoverTarget === 'BANK'
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <Building2 className="w-4 h-4 shrink-0" />
            <span>Bank</span>
          </button>
        </div>

        {/* Read-only Summary Strip */}
        <div
          className="bg-slate-50 border border-slate-200 rounded-xl p-3 grid grid-cols-2 gap-2 text-xs"
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          <div className="min-w-0">
            <span className="text-[11px] text-slate-500 block">Cash Counted:</span>
            <span className="font-bold text-slate-900 font-mono">₹{formatINR(countedFromNotes)}</span>
          </div>
          <div className="min-w-0 text-right">
            <span className="text-[11px] text-slate-500 block">Online Payments:</span>
            <span className="font-bold text-slate-900 font-mono">₹{formatINR(onlineTotal)}</span>
          </div>
        </div>

        {/* Bank Fields */}
        {handoverTarget === 'BANK' && (
          <div className="space-y-3 pt-1">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Bank Name <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={bankName}
                onChange={(e) => {
                  setBankName(e.target.value);
                  if (!touched.bankName) setTouched((t) => ({ ...t, bankName: true }));
                }}
                onBlur={() => setTouched((t) => ({ ...t, bankName: true }))}
                placeholder="e.g. State Bank of India"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 text-base sm:text-xs text-slate-900 outline-none transition-all"
              />
              {(touched.bankName || attemptedSubmit) && bankErrors.bankName && (
                <p className="text-[11px] text-rose-600 font-medium mt-1">{bankErrors.bankName}</p>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                IFSC Code <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                maxLength={11}
                value={ifscCode}
                onChange={(e) => {
                  setIfscCode(e.target.value.toUpperCase());
                  if (!touched.ifscCode) setTouched((t) => ({ ...t, ifscCode: true }));
                }}
                onBlur={() => setTouched((t) => ({ ...t, ifscCode: true }))}
                placeholder="e.g. SBIN0001234"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 text-base sm:text-xs font-mono uppercase text-slate-900 outline-none transition-all"
              />
              {(touched.ifscCode || attemptedSubmit) && bankErrors.ifscCode && (
                <p className="text-[11px] text-rose-600 font-medium mt-1">{bankErrors.ifscCode}</p>
              )}
            </div>

            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Customer ID <span className="text-rose-500">*</span>
              </label>
              <input
                type="text"
                value={customerId}
                onChange={(e) => {
                  setCustomerId(e.target.value);
                  if (!touched.customerId) setTouched((t) => ({ ...t, customerId: true }));
                }}
                onBlur={() => setTouched((t) => ({ ...t, customerId: true }))}
                placeholder="e.g. CUST-10293"
                className="w-full min-h-[44px] px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 text-base sm:text-xs font-mono text-slate-900 outline-none transition-all"
              />
              {(touched.customerId || attemptedSubmit) && bankErrors.customerId && (
                <p className="text-[11px] text-rose-600 font-medium mt-1">{bankErrors.customerId}</p>
              )}
            </div>
          </div>
        )}

        {/* Zero cash warning */}
        {!hasCash && (
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-amber-700 bg-amber-50 p-2.5 rounded-xl border border-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Enter cash denominations above before printing a handover slip.</span>
          </div>
        )}

        {/* Print Slip Button */}
        <button
          type="button"
          onClick={handlePrintSlip}
          disabled={!canPrint}
          className={`w-full min-h-[44px] py-2.5 px-4 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-all active:scale-[0.99] ${
            canPrint
              ? 'bg-slate-900 hover:bg-slate-800 text-white shadow-xs cursor-pointer'
              : 'bg-slate-200 text-slate-400 cursor-not-allowed'
          }`}
        >
          <Printer className="w-4 h-4" />
          <span>{printing ? 'Preparing Slip...' : 'Print Slip'}</span>
        </button>
        <p className="text-[10px] text-slate-400 text-center">
          Set paper size 10.4 x 14.5 cm, margins None, scale 100%.
        </p>
      </div>

      <CashHandoverSlip
        isOpen={slipOpen}
        selectedDate={selectedDate}
        generatedAt={generatedAt}
        operatorName={operatorName}
        operatorNotes={operatorNotes}
        handoverTarget={handoverTarget}
        bankDetails={{
          bankName: trimmedBankName,
          ifscCode: normalizedIfsc,
          customerId: trimmedCustomerId,
        }}
        denominationCounts={denominationCounts}
        coinsTotal={coinsTotal}
        cashTotal={countedFromNotes}
        onlineTotal={onlineTotal}
        studentCash={studentCash}
        mentorCash={mentorCash}
        studentOnline={studentOnline}
        mentorOnline={mentorOnline}
      />
    </>
  );
}
