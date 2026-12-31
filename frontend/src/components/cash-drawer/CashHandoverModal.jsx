import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  Home,
  Loader2,
  Minus,
  Plus,
  Printer,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  DENOMINATIONS,
  computeDenominationTotal,
  createEmptyDenomCounts,
} from '../CashDenominationGrid';

const DENOM_ROW_1 = [500, 200, 100, 50, 20];
const DENOM_ROW_2 = [10, 5, 2, 1];

const formatINR = (val) => {
  const num = Number(val) || 0;
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  });
};

const normalizeCounts = (raw) => {
  const base = createEmptyDenomCounts();
  DENOMINATIONS.forEach((d) => {
    base[d] = Math.max(0, parseInt(raw?.[d] ?? raw?.[String(d)] ?? 0, 10) || 0);
  });
  return base;
};

export function CashHandoverModal({
  isOpen,
  destination, // 'HOME' | 'BANK'
  countedDenominations,
  otherHandover,
  savedHandover,
  isSubmitted,
  isSigned,
  hasCountMismatch,
  onSaveAndPrint,
  onRemoveHandover,
  onClose,
}) {
  const isBank = destination === 'BANK';
  const dialogRef = useRef(null);
  const firstInputRef = useRef(null);
  const inputRefs = useRef({});
  const openerRef = useRef(null);

  const initialCounts = useMemo(
    () => (savedHandover ? normalizeCounts(savedHandover.denominations) : createEmptyDenomCounts()),
    [savedHandover, destination, isOpen]
  );

  const [counts, setCounts] = useState(initialCounts);
  const [touchedOver, setTouchedOver] = useState({});
  const [submitting, setSubmitting] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Sync counts & capture opener focus whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    openerRef.current = document.activeElement;
    setCounts(initialCounts);
    setTouchedOver({});
    setErrorMsg('');
    setConfirmDiscard(false);
    setConfirmRemove(false);

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusTimer = setTimeout(() => {
      const target = firstInputRef.current || dialogRef.current;
      if (target && typeof target.focus === 'function') {
        target.focus();
      }
    }, 30);

    return () => {
      clearTimeout(focusTimer);
      document.body.style.overflow = prevOverflow;
      const opener = openerRef.current;
      if (opener && typeof opener.focus === 'function') {
        opener.focus();
      }
    };
  }, [isOpen, initialCounts]);

  const isDirty = useMemo(
    () => DENOMINATIONS.some((d) => (Number(counts[d]) || 0) !== (Number(initialCounts[d]) || 0)),
    [counts, initialCounts]
  );

  const availableByDenom = useMemo(() => {
    const map = {};
    DENOMINATIONS.forEach((d) => {
      const counted = Math.max(0, parseInt(countedDenominations?.[d] ?? countedDenominations?.[String(d)] ?? 0, 10) || 0);
      const otherUsed = Math.max(
        0,
        parseInt(otherHandover?.denominations?.[d] ?? otherHandover?.denominations?.[String(d)] ?? 0, 10) || 0
      );
      map[d] = Math.max(0, counted - otherUsed);
    });
    return map;
  }, [countedDenominations, otherHandover]);

  const countedTotal = useMemo(() => computeDenominationTotal(countedDenominations), [countedDenominations]);
  const availableTotal = useMemo(() => computeDenominationTotal(availableByDenom), [availableByDenom]);
  const currentTotal = useMemo(() => computeDenominationTotal(counts), [counts]);

  const hasOverLimit = useMemo(
    () => DENOMINATIONS.some((d) => (Number(counts[d]) || 0) > (availableByDenom[d] || 0)),
    [counts, availableByDenom]
  );

  const attemptClose = () => {
    if (submitting || removing) return;
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  // Esc + Focus trap
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (confirmDiscard) {
          setConfirmDiscard(false);
        } else if (confirmRemove) {
          setConfirmRemove(false);
        } else {
          attemptClose();
        }
        return;
      }
      if (e.key === 'Tab' && dialogRef.current) {
        const focusable = Array.from(
          dialogRef.current.querySelectorAll(
            'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, confirmDiscard, confirmRemove, isDirty, submitting, removing]);

  if (!isOpen) return null;

  const updateCount = (denom, rawValue) => {
    setErrorMsg('');
    setConfirmDiscard(false);
    if (rawValue === '' || rawValue === null || rawValue === undefined) {
      setCounts((prev) => ({ ...prev, [denom]: 0 }));
      return;
    }
    const digitsOnly = String(rawValue).replace(/\D/g, '');
    const parsed = digitsOnly === '' ? 0 : Math.max(0, parseInt(digitsOnly, 10));
    const safeVal = Number.isNaN(parsed) ? 0 : parsed;
    if (safeVal > (availableByDenom[denom] || 0)) {
      setTouchedOver((prev) => ({ ...prev, [denom]: true }));
    }
    setCounts((prev) => ({ ...prev, [denom]: safeVal }));
  };

  const stepCount = (denom, delta) => {
    setErrorMsg('');
    setConfirmDiscard(false);
    const current = Number(counts[denom]) || 0;
    const next = Math.max(0, current + delta);
    if (next > (availableByDenom[denom] || 0)) {
      setTouchedOver((prev) => ({ ...prev, [denom]: true }));
    }
    setCounts((prev) => ({ ...prev, [denom]: next }));
  };

  const handleInputKeyDown = (e, denom) => {
    if (['-', '+', '.', 'e', 'E'].includes(e.key)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const idx = DENOMINATIONS.indexOf(denom);
      if (idx >= 0 && idx < DENOMINATIONS.length - 1) {
        const nextEl = inputRefs.current[DENOMINATIONS[idx + 1]];
        if (nextEl) {
          nextEl.focus();
          nextEl.select();
        }
      }
    }
  };

  const canSubmit = isSigned && !hasCountMismatch && !hasOverLimit && currentTotal > 0 && !submitting && !removing;

  const handlePrintClick = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setErrorMsg('');
    try {
      const payloadDenoms = {};
      DENOMINATIONS.forEach((d) => {
        payloadDenoms[String(d)] = Number(counts[d]) || 0;
      });
      await onSaveAndPrint(destination, payloadDenoms);
    } catch (err) {
      setErrorMsg(err?.message || 'Could not save handover.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveClick = async () => {
    if (removing || submitting) return;
    setRemoving(true);
    setErrorMsg('');
    try {
      await onRemoveHandover(destination);
      onClose();
    } catch (err) {
      setErrorMsg(err?.message || 'Could not remove handover.');
    } finally {
      setRemoving(false);
    }
  };

  const renderCell = (denom, index) => {
    const qty = Number(counts[denom]) || 0;
    const avail = availableByDenom[denom] || 0;
    const isOver = qty > avail;
    const showOverMsg = isOver && (touchedOver[denom] || qty > 0);
    const subtotal = denom * qty;

    return (
      <div
        key={denom}
        className={`rounded-xl border px-1.5 py-2 flex flex-col items-center gap-1 transition-colors ${isOver
            ? 'bg-rose-50/70 border-rose-300'
            : qty > 0
              ? 'bg-emerald-50/50 border-emerald-300'
              : 'bg-slate-50/70 border-slate-200/80'
          }`}
      >
        <span className="text-[11px] font-bold text-slate-800 leading-none">₹{denom}</span>

        <div className="flex items-center gap-0.5 w-full justify-center">
          <button
            type="button"
            tabIndex={-1}
            onClick={() => stepCount(denom, -1)}
            disabled={qty <= 0 || submitting}
            aria-label={`Decrease ₹${denom}`}
            className="hidden sm:flex w-6 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 items-center justify-center text-slate-600 cursor-pointer shrink-0 active:scale-[0.97]"
          >
            <Minus className="w-2.5 h-2.5" />
          </button>

          <input
            ref={(el) => {
              inputRefs.current[denom] = el;
              if (index === 0) firstInputRef.current = el;
            }}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            aria-label={`₹${denom} handover count`}
            value={qty}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => handleInputKeyDown(e, denom)}
            onChange={(e) => updateCount(denom, e.target.value)}
            className={`w-full sm:w-12 min-h-[44px] sm:min-h-[32px] sm:h-8 text-center bg-white border rounded-lg text-base sm:text-xs font-bold text-slate-900 outline-hidden font-mono min-w-0 ${isOver ? 'border-rose-400 focus:border-rose-500' : 'border-slate-200 focus:border-emerald-500'
              }`}
          />

          <button
            type="button"
            tabIndex={-1}
            onClick={() => stepCount(denom, 1)}
            disabled={qty >= avail || submitting}
            aria-label={`Increase ₹${denom}`}
            className="hidden sm:flex w-6 h-8 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 items-center justify-center text-slate-600 cursor-pointer shrink-0 active:scale-[0.97]"
          >
            <Plus className="w-2.5 h-2.5" />
          </button>
        </div>

        <span className="text-[10px] font-mono font-semibold text-slate-600 leading-none">
          ₹{subtotal.toLocaleString('en-IN')}
        </span>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/40 backdrop-blur-xs animate-fade-in"
      onClick={attemptClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="cash-handover-modal-title"
        tabIndex={-1}
        className="w-full max-w-[calc(100vw-24px)] sm:max-w-2xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden max-h-[90dvh] flex flex-col outline-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Sticky Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 border-b border-slate-100 bg-slate-50/70 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-8 h-8 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
              {isBank ? <Building2 className="w-4 h-4" /> : <Home className="w-4 h-4" />}
            </span>
            <h3
              id="cash-handover-modal-title"
              className="text-base sm:text-lg font-bold text-slate-900 tracking-tight truncate"
            >
              {isBank ? 'Cash to Bank' : 'Cash to Home'}
            </h3>
          </div>
          <button
            type="button"
            onClick={attemptClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors shrink-0 cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-4 sm:p-5 overflow-y-auto text-slate-900 flex-1 space-y-3.5">
          {/* Soft Summary Band */}
          <div
            className="grid grid-cols-1 sm:grid-cols-3 gap-2 bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs"
            style={{ fontVariantNumeric: 'tabular-nums' }}
          >
            <div>
              <span className="text-[11px] text-slate-500 block">Counted in drawer</span>
              <span className="font-bold text-slate-900 font-mono text-sm">₹{formatINR(countedTotal)}</span>
            </div>
            <div>
              <span className="text-[11px] text-slate-500 block">Available to hand over</span>
              <span className="font-bold text-slate-900 font-mono text-sm">₹{formatINR(availableTotal)}</span>
            </div>
            <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1.5">
              <span className="text-[11px] font-semibold text-emerald-700 block">
                {isBank ? 'Total to Bank' : 'Total to Home'}
              </span>
              <span className="font-black text-emerald-800 font-mono text-sm">₹{formatINR(currentTotal)}</span>
            </div>
          </div>

          {/* Gate / Mismatch Warnings */}
          {!isSigned && (
            <div className="flex items-start gap-2 text-xs font-semibold text-amber-800 bg-amber-50 p-3 rounded-xl border border-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {isSubmitted
                  ? 'Print Slip is available after the Principal signs off the closing.'
                  : 'Submit the drawer closing and obtain Principal sign-off before printing a handover slip.'}
              </span>
            </div>
          )}

          {isSigned && hasCountMismatch && (
            <div className="flex items-start gap-2 text-xs font-semibold text-amber-800 bg-amber-50 p-3 rounded-xl border border-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Page denomination counts differ from the signed closing or are below already handed-over notes. Re-submit and sign off before printing.
              </span>
            </div>
          )}

          {errorMsg && (
            <div className="flex items-start gap-2 text-xs font-semibold text-rose-700 bg-rose-50 p-3 rounded-xl border border-rose-200">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Denomination Grid */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800">Select Notes &amp; Coins</span>
              <button
                type="button"
                onClick={() => {
                  setCounts(createEmptyDenomCounts());
                  setTouchedOver({});
                  setErrorMsg('');
                }}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Clear</span>
              </button>
            </div>

            {/* Phone (< 640px): 3x3 grid */}
            <div className="grid grid-cols-3 gap-2 sm:hidden">
              {DENOMINATIONS.map((d, idx) => renderCell(d, idx))}
            </div>

            {/* Desktop (>= 640px): 5 + 4 grid */}
            <div className="hidden sm:block space-y-2">
              <div className="grid grid-cols-5 gap-2">
                {DENOM_ROW_1.map((d, idx) => renderCell(d, idx))}
              </div>
              <div className="grid grid-cols-4 gap-2">
                {DENOM_ROW_2.map((d, idx) => renderCell(d, idx + DENOM_ROW_1.length))}
              </div>
            </div>
          </div>

          {/* Unsaved discard confirmation */}
          {confirmDiscard && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs">
              <span className="font-semibold text-amber-900">Discard unsaved changes?</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDiscard(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
                >
                  Keep Editing
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-semibold cursor-pointer"
                >
                  Discard
                </button>
              </div>
            </div>
          )}

          {/* Remove confirmation */}
          {confirmRemove && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-rose-50 border border-rose-200 rounded-xl p-3 text-xs">
              <span className="font-semibold text-rose-900">Remove this handover and return notes to the drawer?</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmRemove(false)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleRemoveClick}
                  disabled={removing}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-semibold cursor-pointer inline-flex items-center gap-1"
                >
                  {removing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Confirm Remove</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="px-4 sm:px-6 py-3 border-t border-slate-100 bg-slate-50/70 shrink-0 flex flex-wrap items-center justify-between gap-2">
          <div>
            {savedHandover && !confirmRemove && (
              <button
                type="button"
                onClick={() => setConfirmRemove(true)}
                disabled={submitting || removing}
                className="text-xs font-semibold text-rose-600 hover:text-rose-700 inline-flex items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove this handover</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={attemptClose}
              disabled={submitting || removing}
              className="min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold cursor-pointer active:scale-[0.99]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handlePrintClick}
              disabled={!canSubmit}
              title={!isSigned ? 'Print Slip is available after the Principal signs off the closing.' : undefined}
              className={`min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-all active:scale-[0.99] ${canSubmit
                  ? 'bg-slate-900 hover:bg-slate-800 text-white shadow-xs cursor-pointer'
                  : 'bg-slate-200 text-slate-400 cursor-not-allowed'
                }`}
            >
              {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Printer className="w-4 h-4" />}
              <span>{submitting ? 'Saving...' : 'Print Slip'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
