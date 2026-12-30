import React, { useState, useEffect } from 'react';
import { Home, Building2, Printer, AlertTriangle, Wallet } from 'lucide-react';
import { api } from '../../services/api';
import { triggerIsolatedReceiptPrint, triggerIsolatedCustomSlipPrint } from '../../utils/printHelper';
import { CashHandoverSlip } from './CashHandoverSlip';
import { HdfcBankDepositSlip } from './HdfcBankDepositSlip';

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
  const [printing, setPrinting] = useState(false);
  const [slipOpen, setSlipOpen] = useState(false);
  const [bankSlipOpen, setBankSlipOpen] = useState(false);
  const [bankConfig, setBankConfig] = useState(null);
  const [bankConfigError, setBankConfigError] = useState('');
  const [generatedAt, setGeneratedAt] = useState('');

  useEffect(() => {
    setBankConfigError('');
  }, [selectedDate, handoverTarget]);

  const hasCash = Number(countedFromNotes) > 0;
  const canPrint = hasCash && !printing;

  const handlePrintSlip = async () => {
    if (!hasCash || printing) return;

    if (handoverTarget === 'BANK') {
      setPrinting(true);
      setBankConfigError('');
      try {
        const cfg = await api.getBankDepositSlipConfig();
        setBankConfig(cfg);
        setSlipOpen(false);
        setBankSlipOpen(true);

        const prevTitle = document.title;
        document.title = `HDFC-Cash-Deposit-Slip-${selectedDate}`;

        const restore = () => {
          document.title = prevTitle;
          setPrinting(false);
          window.removeEventListener('afterprint', restore);
        };
        window.addEventListener('afterprint', restore);

        triggerIsolatedCustomSlipPrint('printable-bank-deposit-slip', {
          width: '29.7cm',
          height: '21cm',
        });

        setTimeout(() => {
          document.title = prevTitle;
          setPrinting(false);
        }, 1800);
      } catch (err) {
        setBankConfigError(err.message || 'Could not load bank configuration.');
        setPrinting(false);
      }
      return;
    }

    // Home option — exact existing flow unchanged
    setPrinting(true);
    const nowStr = new Date().toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    setGeneratedAt(nowStr);
    setBankSlipOpen(false);
    setSlipOpen(true);

    const prevTitle = document.title;
    document.title = `Cash-Handover-${selectedDate}-Home`;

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

        {/* Missing Bank Env Config Error */}
        {handoverTarget === 'BANK' && bankConfigError && (
          <div className="flex items-start gap-1.5 text-[11px] font-semibold text-rose-700 bg-rose-50 p-2.5 rounded-xl border border-rose-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{bankConfigError}</span>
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
      </div>

      {/* Home Handover Slip */}
      <CashHandoverSlip
        isOpen={slipOpen}
        selectedDate={selectedDate}
        generatedAt={generatedAt}
        operatorName={operatorName}
        operatorNotes={operatorNotes}
        handoverTarget="HOME"
        bankDetails={{}}
        denominationCounts={denominationCounts}
        coinsTotal={coinsTotal}
        cashTotal={countedFromNotes}
        onlineTotal={onlineTotal}
        studentCash={studentCash}
        mentorCash={mentorCash}
        studentOnline={studentOnline}
        mentorOnline={mentorOnline}
      />

      {/* Pre-filled HDFC Bank Cash Deposit Slip */}
      <HdfcBankDepositSlip
        isOpen={bankSlipOpen}
        selectedDate={selectedDate}
        bankConfig={bankConfig}
        denominationCounts={denominationCounts}
        coinsTotal={coinsTotal}
        cashTotal={countedFromNotes}
      />
    </>
  );
}
