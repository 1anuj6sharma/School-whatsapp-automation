import React from 'react';
import { CheckCircle } from 'lucide-react';
import { DENOMINATIONS } from './CashDenominationGrid';

function buildAllDenominationRows(counts) {
  return DENOMINATIONS.map((denom) => {
    const count = Number(counts?.[denom]) || 0;
    return {
      denom,
      count,
      subtotal: denom * count,
    };
  });
}

function DenominationTable({ title, lines, totalAmount, isPrint, headerTone = 'emerald' }) {
  const totalCount = lines.reduce((sum, l) => sum + l.count, 0);

  if (isPrint) {
    return (
      <div className="min-w-0" style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}>
        <div className="text-[6.5pt] font-bold uppercase text-slate-700 mb-[0.5mm] leading-tight">
          {title}
        </div>
        <table className="w-full border-collapse border border-slate-400 text-[6.5pt] leading-[1.15] text-black bg-white tabular-nums">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-400">
              <th className="py-[0.35mm] px-[1.2mm] text-left font-bold whitespace-nowrap">Note / Coin</th>
              <th className="py-[0.35mm] px-[1.2mm] text-center font-bold whitespace-nowrap">Count</th>
              <th className="py-[0.35mm] px-[1.2mm] text-right font-bold whitespace-nowrap">Amount</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((row) => (
              <tr
                key={row.denom}
                className={`border-b border-slate-300 text-black ${row.count > 0 ? 'font-semibold' : ''}`}
              >
                <td className="py-[0.25mm] px-[1.2mm] text-left whitespace-nowrap">₹{row.denom}</td>
                <td className="py-[0.25mm] px-[1.2mm] text-center whitespace-nowrap">{row.count > 0 ? row.count : '—'}</td>
                <td className="py-[0.25mm] px-[1.2mm] text-right whitespace-nowrap">
                  {row.count > 0 ? `₹${row.subtotal.toLocaleString('en-IN')}` : '—'}
                </td>
              </tr>
            ))}
            <tr className="border-t border-slate-500 bg-slate-100 font-bold text-black">
              <td className="py-[0.35mm] px-[1.2mm] text-left whitespace-nowrap">Total</td>
              <td className="py-[0.35mm] px-[1.2mm] text-center whitespace-nowrap">{totalCount}</td>
              <td className="py-[0.35mm] px-[1.2mm] text-right whitespace-nowrap">₹{Number(totalAmount || 0).toLocaleString('en-IN')}</td>
            </tr>
          </tbody>
        </table>
      </div>
    );
  }

  const headerClass =
    headerTone === 'amber'
      ? 'bg-amber-50 border-b border-amber-200/80 text-amber-900'
      : 'bg-emerald-50 border-b border-emerald-200/80 text-emerald-900';

  return (
    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden min-w-0">
      <div className={`px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider ${headerClass}`}>
        {title}
      </div>
      <table className="w-full border-collapse text-xs text-slate-800 tabular-nums">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] text-slate-500">
            <th className="py-1 px-2.5 text-left font-semibold h-6 whitespace-nowrap">Note / Coin</th>
            <th className="py-1 px-2.5 text-center font-semibold h-6 whitespace-nowrap">Count</th>
            <th className="py-1 px-2.5 text-right font-semibold h-6 whitespace-nowrap">Amount</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((row) => (
            <tr
              key={row.denom}
              className={`border-b border-slate-100 h-6 text-slate-800 ${row.count > 0 ? 'font-semibold' : ''}`}
            >
              <td className="py-0.5 px-2.5 text-left font-medium whitespace-nowrap">₹{row.denom}</td>
              <td className="py-0.5 px-2.5 text-center whitespace-nowrap">{row.count > 0 ? row.count : '—'}</td>
              <td className="py-0.5 px-2.5 text-right whitespace-nowrap">
                {row.count > 0 ? `₹${row.subtotal.toLocaleString('en-IN')}` : '—'}
              </td>
            </tr>
          ))}
          <tr className="border-t border-slate-300 bg-slate-50/60 font-bold text-slate-900 h-6">
            <td className="py-1 px-2.5 text-left whitespace-nowrap">Total</td>
            <td className="py-1 px-2.5 text-center whitespace-nowrap">{totalCount}</td>
            <td className="py-1 px-2.5 text-right whitespace-nowrap">₹{Number(totalAmount || 0).toLocaleString('en-IN')}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function CashDetailsSummary({ receipt, variant = 'modal' }) {
  if (!receipt || receipt.payment_mode === 'ONLINE' || !receipt.cash_denominations) {
    return null;
  }

  const denoms = receipt.cash_denominations;
  const totalReceived = Number(denoms.total_received || 0);
  const amountPaid = Number(denoms.amount_paid ?? receipt.amount_paid ?? 0);
  const totalReturned = Number(denoms.total_returned || 0);
  const hasReturned = totalReturned > 0;
  const isMatched = Math.round((totalReceived - amountPaid - totalReturned) * 100) === 0;

  const summaryText = hasReturned
    ? `Cash Received ₹${totalReceived.toLocaleString('en-IN')} − Fee Paid ₹${amountPaid.toLocaleString('en-IN')} = Cash Returned ₹${totalReturned.toLocaleString('en-IN')}`
    : `Cash Received ₹${totalReceived.toLocaleString('en-IN')} = Fee Paid ₹${amountPaid.toLocaleString('en-IN')}`;

  if (variant === 'print') {
    return (
      <div
        className="px-[2mm] py-[0.8mm] bg-slate-100 border border-slate-300 rounded-xs text-[6.8pt] leading-[1.25] font-semibold text-black text-center tabular-nums"
        style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
      >
        {summaryText}
      </div>
    );
  }

  return (
    <div className="px-3 py-2 rounded-xl bg-emerald-50/70 border border-emerald-200/90 text-xs font-medium text-slate-700 flex items-center justify-center gap-1.5 tabular-nums">
      {isMatched && <CheckCircle className="w-3.5 h-3.5 text-emerald-600 shrink-0" />}
      <span>{summaryText}</span>
    </div>
  );
}

export function CashDetailsTables({ receipt, variant = 'modal', showSummary = true }) {
  if (!receipt || receipt.payment_mode === 'ONLINE' || !receipt.cash_denominations) {
    return null;
  }

  const denoms = receipt.cash_denominations;
  const receivedLines = buildAllDenominationRows(denoms.received);
  const returnedLines = buildAllDenominationRows(denoms.returned);

  const totalReceived = Number(denoms.total_received || 0);
  const totalReturned = Number(denoms.total_returned || 0);
  const hasReturned = totalReturned > 0;

  if (variant === 'print') {
    return (
      <div
        className="text-black bg-white space-y-[1mm]"
        style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
      >
        <div className="text-[7pt] font-bold uppercase text-slate-800 border-b border-slate-300 pb-[0.5mm] leading-tight">
          CASH DETAILS
        </div>
        <div className={hasReturned ? 'grid grid-cols-2 gap-[2mm]' : 'w-full'}>
          <DenominationTable
            title="CASH RECEIVED"
            lines={receivedLines}
            totalAmount={totalReceived}
            isPrint={true}
          />
          {hasReturned && (
            <DenominationTable
              title="CASH RETURNED"
              lines={returnedLines}
              totalAmount={totalReturned}
              isPrint={true}
            />
          )}
        </div>
        {showSummary && <CashDetailsSummary receipt={receipt} variant="print" />}
      </div>
    );
  }

  return (
    <div className="space-y-2.5 text-left">
      <div className="text-[10px] font-bold uppercase tracking-wider text-slate-700">
        CASH DETAILS
      </div>
      <div className={hasReturned ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : 'w-full'}>
        <DenominationTable
          title="CASH RECEIVED"
          lines={receivedLines}
          totalAmount={totalReceived}
          isPrint={false}
          headerTone="emerald"
        />
        {hasReturned && (
          <DenominationTable
            title="CASH RETURNED"
            lines={returnedLines}
            totalAmount={totalReturned}
            isPrint={false}
            headerTone="amber"
          />
        )}
      </div>
      {showSummary && <CashDetailsSummary receipt={receipt} variant="modal" />}
    </div>
  );
}
