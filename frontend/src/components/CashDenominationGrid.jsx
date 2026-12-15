import React, { useRef } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';

export const DENOMINATIONS = [500, 200, 100, 50, 20, 10, 5, 2, 1];

const DENOM_ROW_1 = [500, 200, 100, 50, 20];
const DENOM_ROW_2 = [10, 5, 2, 1];

export const createEmptyDenomCounts = () =>
  DENOMINATIONS.reduce((acc, d) => {
    acc[d] = 0;
    return acc;
  }, {});

export const computeDenominationTotal = (counts) =>
  DENOMINATIONS.reduce((sum, d) => sum + d * (Number(counts?.[d]) || 0), 0);

export const formatDenominationLines = (counts) =>
  DENOMINATIONS.filter((d) => (Number(counts?.[d]) || 0) > 0).map((d) => ({
    denom: d,
    count: Number(counts[d]),
    subtotal: d * Number(counts[d]),
  }));

export function CashDenominationGrid({
  title,
  badgeLabel,
  badgeTone = 'emerald',
  counts,
  onChange,
  onClear,
  banner = null,
  footer = null,
}) {
  const inputRefs = useRef({});
  const total = computeDenominationTotal(counts);

  const updateCount = (denom, rawValue) => {
    if (rawValue === '' || rawValue === null || rawValue === undefined) {
      onChange({ ...counts, [denom]: 0 });
      return;
    }
    const digitsOnly = String(rawValue).replace(/\D/g, '');
    const parsed = digitsOnly === '' ? 0 : Math.max(0, parseInt(digitsOnly, 10));
    onChange({ ...counts, [denom]: Number.isNaN(parsed) ? 0 : parsed });
  };

  const stepCount = (denom, delta) => {
    const current = Number(counts?.[denom]) || 0;
    const next = Math.max(0, current + delta);
    onChange({ ...counts, [denom]: next });
  };

  const handleKeyDown = (e, denom) => {
    if (['-', '+', '.', 'e', 'E'].includes(e.key)) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const idx = DENOMINATIONS.indexOf(denom);
      if (idx >= 0 && idx < DENOMINATIONS.length - 1) {
        const nextDenom = DENOMINATIONS[idx + 1];
        const nextEl = inputRefs.current[nextDenom];
        if (nextEl) {
          nextEl.focus();
          nextEl.select();
        }
      }
    }
  };

  const badgeClass =
    badgeTone === 'amber'
      ? 'bg-amber-100 text-amber-800 border border-amber-200'
      : 'bg-emerald-100 text-emerald-800 border border-emerald-200';

  const renderCell = (denom) => {
    const qty = Number(counts?.[denom]) || 0;
    const subtotal = denom * qty;
    return (
      <div
        key={denom}
        className={`rounded-xl border px-1.5 py-1.5 flex flex-col items-center gap-1 transition-colors ${
          qty > 0 ? 'bg-emerald-50/50 border-emerald-300' : 'bg-slate-50/70 border-slate-200/80'
        }`}
      >
        <span className="text-[11px] font-bold text-slate-800 leading-none">
          ₹{denom}
        </span>

        <div className="flex items-center gap-0.5 w-full justify-center">
          <button
            type="button"
            tabIndex={-1}
            onClick={() => stepCount(denom, -1)}
            disabled={qty <= 0}
            aria-label={`Decrease ₹${denom}`}
            className="hidden sm:flex w-5 h-6 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-40 items-center justify-center text-slate-600 cursor-pointer shrink-0"
          >
            <Minus className="w-2.5 h-2.5" />
          </button>

          <input
            ref={(el) => {
              inputRefs.current[denom] = el;
            }}
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            aria-label={`₹${denom} count`}
            value={qty}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => handleKeyDown(e, denom)}
            onChange={(e) => updateCount(denom, e.target.value)}
            className="w-full sm:w-10 h-9 sm:h-6 text-center bg-white border border-slate-200 rounded-lg text-base sm:text-[11px] font-bold text-slate-900 focus:border-emerald-500 outline-hidden font-mono min-w-0"
          />

          <button
            type="button"
            tabIndex={-1}
            onClick={() => stepCount(denom, 1)}
            aria-label={`Increase ₹${denom}`}
            className="hidden sm:flex w-5 h-6 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 items-center justify-center text-slate-600 cursor-pointer shrink-0"
          >
            <Plus className="w-2.5 h-2.5" />
          </button>
        </div>

        <span className="text-[10px] font-mono font-semibold text-slate-500 leading-none">
          ₹{subtotal.toLocaleString('en-IN')}
        </span>
      </div>
    );
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 p-3 sm:p-3.5 space-y-2.5 shadow-xs">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div className="flex items-center justify-between sm:justify-start gap-2 min-w-0">
          <h4 className="text-xs font-bold text-slate-900 truncate">{title}</h4>
          <button
            type="button"
            onClick={onClear}
            className="text-[10px] font-semibold text-slate-500 hover:text-slate-800 inline-flex items-center gap-0.5 cursor-pointer shrink-0"
          >
            <RotateCcw className="w-2.5 h-2.5" />
            <span>Clear</span>
          </button>
        </div>
        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold font-mono shrink-0 w-fit ${badgeClass}`}>
          {badgeLabel}: ₹{total.toLocaleString('en-IN')}
        </span>
      </div>

      {banner}

      {/* Phone (< 640px): clean 3x3 grid with no orphan cell */}
      <div className="grid grid-cols-3 gap-2 sm:hidden">
        {DENOMINATIONS.map(renderCell)}
      </div>

      {/* Tablet & Desktop (>= 640px): 5 + 4 two-row grid */}
      <div className="hidden sm:block space-y-1.5">
        <div className="grid grid-cols-5 gap-1.5">
          {DENOM_ROW_1.map(renderCell)}
        </div>
        <div className="grid grid-cols-4 gap-1.5">
          {DENOM_ROW_2.map(renderCell)}
        </div>
      </div>

      {footer}
    </div>
  );
}
