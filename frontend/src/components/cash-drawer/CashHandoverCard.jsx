import React, { useEffect, useMemo, useState } from 'react';
import { Home, Building2, AlertTriangle, Wallet, CheckCircle2 } from 'lucide-react';
import { api } from '../../services/api';
import { DENOMINATIONS } from '../CashDenominationGrid';
import { triggerIsolatedReceiptPrint, triggerIsolatedCustomSlipPrint } from '../../utils/printHelper';
import { CashHandoverSlip } from './CashHandoverSlip';
import { HdfcBankDepositSlip } from './HdfcBankDepositSlip';
import { CashHandoverModal } from './CashHandoverModal';

const formatINR = (val) => {
  const num = Number(val) || 0;
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  });
};

export function CashHandoverCard({
  selectedDate,
  academicYear,
  operatorName,
  operatorNotes,
  denominationCounts,
  countedFromNotes = 0,
  onlineTotal = 0,
  studentCash = 0,
  mentorCash = 0,
  studentOnline = 0,
  mentorOnline = 0,
  closing = null,
  handovers = [],
  onHandoversChanged,
  modalDestination = null,
  onOpenModal,
  onCloseModal,
}) {
  const [internalModalDest, setInternalModalDest] = useState(null);
  const activeDest = modalDestination !== undefined ? modalDestination : internalModalDest;

  const openModal = (dest) => {
    if (onOpenModal) onOpenModal(dest);
    else setInternalModalDest(dest);
  };

  const closeModal = () => {
    if (onCloseModal) onCloseModal();
    else setInternalModalDest(null);
  };

  const [slipOpen, setSlipOpen] = useState(false);
  const [homeSlipData, setHomeSlipData] = useState(null);
  const [bankSlipOpen, setBankSlipOpen] = useState(false);
  const [bankSlipData, setBankSlipData] = useState(null);
  const [bankConfig, setBankConfig] = useState(null);
  const [generatedAt, setGeneratedAt] = useState('');

  useEffect(() => {
    setSlipOpen(false);
    setBankSlipOpen(false);
    setHomeSlipData(null);
    setBankSlipData(null);
  }, [selectedDate]);

  const isSubmitted = Boolean(closing);
  const isSigned = Boolean(
    closing &&
      (closing.principal_signed_by || '').trim() &&
      ['APPROVED', 'FLAGGED'].includes(closing.status)
  );

  const homeHandover = useMemo(
    () => handovers.find((h) => h.destination === 'HOME') || null,
    [handovers]
  );
  const bankHandover = useMemo(
    () => handovers.find((h) => h.destination === 'BANK') || null,
    [handovers]
  );

  const closingHasDenoms = Boolean(
    closing?.denominations && Object.keys(closing.denominations).length > 0
  );
  const effectiveCountedDenoms = closingHasDenoms ? closing.denominations : denominationCounts;

  const hasCountMismatch = useMemo(() => {
    return DENOMINATIONS.some((d) => {
      const key = String(d);
      const liveCount = Number(denominationCounts?.[key] ?? denominationCounts?.[d] ?? 0) || 0;
      const savedClosingCount = Number(closing?.denominations?.[key] ?? closing?.denominations?.[d] ?? 0) || 0;
      const handedTotal =
        (Number(homeHandover?.denominations?.[key] || 0) || 0) +
        (Number(bankHandover?.denominations?.[key] || 0) || 0);
      if (closingHasDenoms && liveCount !== savedClosingCount) return true;
      if (liveCount < handedTotal) return true;
      return false;
    });
  }, [denominationCounts, closing, closingHasDenoms, homeHandover, bankHandover]);

  const handleSaveAndPrint = async (destination, payloadDenoms) => {
    const res = await api.saveCashHandover({
      closing_date: selectedDate,
      academic_year: academicYear,
      destination,
      denominations: payloadDenoms,
    });

    const saved = res.handover;
    if (onHandoversChanged && Array.isArray(res.handovers)) {
      onHandoversChanged(res.handovers);
    }

    if (destination === 'BANK') {
      const cfg = await api.getBankDepositSlipConfig();
      setBankConfig(cfg);
      setSlipOpen(false);
      setBankSlipData(saved);
      setBankSlipOpen(true);

      const prevTitle = document.title;
      document.title = `HDFC-Cash-Deposit-Slip-${selectedDate}`;
      const restore = () => {
        document.title = prevTitle;
        window.removeEventListener('afterprint', restore);
      };
      window.addEventListener('afterprint', restore);

      triggerIsolatedCustomSlipPrint('printable-bank-deposit-slip', {
        width: '29.7cm',
        height: '21cm',
      });
      setTimeout(() => {
        document.title = prevTitle;
      }, 1800);
      return;
    }

    // HOME slip
    const nowStr = new Date().toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
    setGeneratedAt(nowStr);
    setBankSlipOpen(false);
    setHomeSlipData(saved);
    setSlipOpen(true);

    const prevTitle = document.title;
    document.title = `Cash-Handover-${selectedDate}-Home`;
    const restore = () => {
      document.title = prevTitle;
      window.removeEventListener('afterprint', restore);
    };
    window.addEventListener('afterprint', restore);

    triggerIsolatedReceiptPrint('printable-receipt');
    setTimeout(() => {
      document.title = prevTitle;
    }, 1800);
  };

  const handleRemoveHandover = async (destination) => {
    const res = await api.deleteCashHandover({
      date: selectedDate,
      academic_year: academicYear,
      destination,
    });
    if (onHandoversChanged && Array.isArray(res.handovers)) {
      onHandoversChanged(res.handovers);
    }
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
            Click Home or Bank to enter denominations and print the slip
          </p>
        </div>

        {/* Home / Bank Buttons */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => openModal('HOME')}
            className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-[0.99] ${
              homeHandover
                ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <Home className="w-4 h-4 shrink-0" />
            <span>Home</span>
            {homeHandover && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
          </button>
          <button
            type="button"
            onClick={() => openModal('BANK')}
            className={`min-h-[44px] px-3 py-2 rounded-xl border text-xs font-bold flex items-center justify-center gap-1.5 transition-all cursor-pointer active:scale-[0.99] ${
              bankHandover
                ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <Building2 className="w-4 h-4 shrink-0" />
            <span>Bank</span>
            {bankHandover && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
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

        {/* Sign-off Gate Notice */}
        {!isSigned && (
          <div className="flex items-start gap-1.5 text-[11px] font-semibold text-amber-700 bg-amber-50 p-2.5 rounded-xl border border-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              {isSubmitted
                ? 'Print Slip is available after the Principal signs off the closing.'
                : 'Submit the drawer closing first. Print Slip is available after the Principal signs off.'}
            </span>
          </div>
        )}
      </div>

      {/* Handover Popup */}
      <CashHandoverModal
        isOpen={Boolean(activeDest)}
        destination={activeDest || 'HOME'}
        countedDenominations={effectiveCountedDenoms}
        savedHandover={activeDest === 'BANK' ? bankHandover : homeHandover}
        otherHandover={activeDest === 'BANK' ? homeHandover : bankHandover}
        isSubmitted={isSubmitted}
        isSigned={isSigned}
        hasCountMismatch={hasCountMismatch}
        onSaveAndPrint={handleSaveAndPrint}
        onRemoveHandover={handleRemoveHandover}
        onClose={closeModal}
      />

      {/* Home Handover Slip (from saved entry) */}
      <CashHandoverSlip
        isOpen={slipOpen && Boolean(homeSlipData)}
        selectedDate={selectedDate}
        generatedAt={generatedAt}
        operatorName={operatorName}
        operatorNotes={operatorNotes}
        handoverTarget="HOME"
        bankDetails={{}}
        denominationCounts={homeSlipData?.denominations || {}}
        coinsTotal={0}
        cashTotal={Number(homeSlipData?.total_amount || 0)}
        onlineTotal={onlineTotal}
        studentCash={studentCash}
        mentorCash={mentorCash}
        studentOnline={studentOnline}
        mentorOnline={mentorOnline}
      />

      {/* Pre-filled HDFC Bank Cash Deposit Slip (from saved entry) */}
      <HdfcBankDepositSlip
        isOpen={bankSlipOpen && Boolean(bankSlipData)}
        selectedDate={selectedDate}
        bankConfig={bankConfig}
        denominationCounts={bankSlipData?.denominations || {}}
        coinsTotal={0}
        cashTotal={Number(bankSlipData?.total_amount || 0)}
      />
    </>
  );
}
