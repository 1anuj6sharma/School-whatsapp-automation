import React, { useState, useEffect, useRef } from 'react';
import { Printer, X, Hash } from 'lucide-react';

const PRINT_RCP_REGEX = /^[A-Za-z0-9/_-]+$/;

/**
 * Ephemeral prompt asking for the physical/printed receipt number right before printing.
 * The typed number is NEVER persisted anywhere; it disappears on close/cancel/print.
 */
export function PrintReceiptNumberDialog({
  isOpen,
  systemReceiptNumber,
  onConfirm,
  onCancel,
}) {
  const [value, setValue] = useState('');
  const [touched, setTouched] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => {
    if (isOpen) {
      setValue('');
      setTouched(false);
      setSubmitAttempted(false);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel?.();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  const trimmed = value.trim();
  let errorMsg = '';
  if (!trimmed) {
    if (submitAttempted) {
      errorMsg = 'Please enter a receipt number to print.';
    }
  } else if (trimmed.length > 20) {
    errorMsg = 'Receipt number must be at most 20 characters.';
  } else if (!PRINT_RCP_REGEX.test(trimmed)) {
    errorMsg = 'Only letters, digits, hyphen (-), slash (/), and underscore (_) are allowed (no spaces).';
  }

  const isValid = Boolean(trimmed) && trimmed.length <= 20 && PRINT_RCP_REGEX.test(trimmed);

  const handleSubmit = (e) => {
    e.preventDefault();
    setSubmitAttempted(true);
    setTouched(true);
    if (!isValid) return;
    onConfirm?.(trimmed);
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel?.();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="print-receipt-num-title"
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-sm overflow-hidden animate-in fade-in zoom-in-95 duration-150"
      >
        <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-slate-900 text-white">
          <div className="flex items-center gap-2">
            <Printer className="w-4 h-4 text-emerald-400" />
            <h3 id="print-receipt-num-title" className="text-sm font-bold">
              Receipt number for printing
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Cancel"
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-5 space-y-3">
          <div>
            <label
              htmlFor="print-receipt-number-input"
              className="block text-xs font-bold text-slate-700 mb-1.5"
            >
              Receipt Number
            </label>
            <div className="relative">
              <Hash className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={inputRef}
                id="print-receipt-number-input"
                type="text"
                maxLength={20}
                autoFocus
                autoComplete="off"
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  if (!touched) setTouched(true);
                }}
                placeholder="Enter receipt number"
                className={`w-full pl-9 pr-3 py-2 min-h-[44px] bg-white border rounded-xl text-base sm:text-sm font-mono font-bold text-slate-900 outline-hidden ${
                  errorMsg ? 'border-rose-400 focus:border-rose-500' : 'border-slate-300 focus:border-emerald-600'
                }`}
              />
            </div>
            {errorMsg && (touched || submitAttempted) && (
              <p className="text-[11px] font-semibold text-rose-600 mt-1">{errorMsg}</p>
            )}
            <p className="text-[11px] text-slate-500 mt-1.5">
              This number is only printed on the receipt. It is not saved.
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
              System receipt number: {systemReceiptNumber || '—'}
            </p>
          </div>

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 min-h-[40px] border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 rounded-xl text-xs font-bold cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!isValid}
              className="px-4 py-2 min-h-[40px] bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Print Receipt</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
