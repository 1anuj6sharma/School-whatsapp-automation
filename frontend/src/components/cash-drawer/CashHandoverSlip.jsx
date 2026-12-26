import React from 'react';
import { createPortal } from 'react-dom';
import { getPrintPortalContainer } from '../../utils/printHelper';

const SLIP_DENOMINATIONS = [
  { key: '500', label: '₹500', value: 500 },
  { key: '200', label: '₹200', value: 200 },
  { key: '100', label: '₹100', value: 100 },
  { key: '50', label: '₹50', value: 50 },
  { key: '20', label: '₹20', value: 20 },
  { key: '10', label: '₹10', value: 10 },
  { key: '5', label: '₹5', value: 5 },
  { key: '2', label: '₹2', value: 2 },
  { key: '1', label: '₹1', value: 1 },
];

const formatINR = (val) => {
  const num = Number(val) || 0;
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  });
};

export function CashHandoverSlip({
  isOpen,
  selectedDate,
  generatedAt,
  operatorName,
  operatorNotes,
  handoverTarget,
  bankDetails,
  denominationCounts,
  coinsTotal = 0,
  cashTotal,
  onlineTotal,
  studentCash = 0,
  mentorCash = 0,
  studentOnline = 0,
  mentorOnline = 0,
}) {
  if (!isOpen) return null;

  const container = getPrintPortalContainer();
  if (!container) return null;

  const activeRows = SLIP_DENOMINATIONS.map((d) => {
    const count = Number(denominationCounts?.[d.key] || 0);
    return {
      ...d,
      count,
      amount: count * d.value,
    };
  }).filter((row) => row.count > 0);

  const totalNoteCount = activeRows.reduce((sum, r) => sum + r.count, 0);
  const extraCoins = Number(coinsTotal || 0);
  const grandTotal = Number(cashTotal || 0) + Number(onlineTotal || 0);
  const sCash = Number(studentCash || 0);
  const sOnline = Number(studentOnline || 0);
  const sTotal = sCash + sOnline;
  const mCash = Number(mentorCash || 0);
  const mOnline = Number(mentorOnline || 0);
  const mTotal = mCash + mOnline;
  const collectionCashTotal = sCash + mCash;
  const collectionOnlineTotal = sOnline + mOnline;
  const collectionGrandTotal = sTotal + mTotal;
  const isBank = handoverTarget === 'BANK';

  return createPortal(
    <div
      id="printable-receipt"
      className="mx-auto text-slate-900 font-sans border border-slate-400 rounded-md p-5 bg-white"
      style={{
        width: '180mm',
        maxWidth: '100%',
        pageBreakInside: 'avoid',
        breakInside: 'avoid',
      }}
    >
      {/* 1. Header */}
      <div className="text-center pb-2.5" style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}>
        <div className="text-base font-black uppercase tracking-wide text-black pb-1 border-b border-slate-400">
          Wonder World School, Firozabad
        </div>
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-700 mt-1">
          CASH HANDOVER SLIP
        </div>
        <div className="flex justify-between items-center mt-2 text-[10px] font-mono font-bold text-black bg-slate-100 border border-slate-300 px-3 py-1 rounded">
          <span>Date: {selectedDate}</span>
          <span>Generated: {generatedAt}</span>
        </div>
      </div>

      {/* 2. Details Box */}
      <div
        className="border border-slate-300 rounded p-3 my-2.5 bg-slate-50 text-[11px] space-y-1.5"
        style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
      >
        <div className="flex justify-between gap-4">
          <span className="text-slate-600">Operator Name:</span>
          <span className="font-bold text-black text-right">{operatorName || 'Fee Counter Operator'}</span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-slate-600">Cash Taken To:</span>
          <span className="font-bold text-black text-right">{isBank ? 'Bank' : 'Home'}</span>
        </div>
        {isBank && (
          <div className="pt-1.5 mt-1.5 border-t border-slate-300 grid grid-cols-3 gap-3 text-[10px]">
            <div>
              <span className="text-slate-500 block">Bank Name</span>
              <span className="font-bold text-black">{bankDetails?.bankName}</span>
            </div>
            <div>
              <span className="text-slate-500 block">IFSC Code</span>
              <span className="font-mono font-bold text-black">{bankDetails?.ifscCode}</span>
            </div>
            <div>
              <span className="text-slate-500 block">Customer ID</span>
              <span className="font-mono font-bold text-black">{bankDetails?.customerId}</span>
            </div>
          </div>
        )}
      </div>

      {/* 3. Cash Denomination Table */}
      <div className="my-2.5" style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}>
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-800 mb-1">
          CASH DENOMINATION
        </div>
        <table className="w-full border-collapse border border-slate-300 text-[11px]" style={{ fontVariantNumeric: 'tabular-nums' }}>
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-slate-700">
              <th className="py-1.5 px-2.5 text-left font-bold border-r border-slate-300">Note / Coin</th>
              <th className="py-1.5 px-2.5 text-center font-bold border-r border-slate-300">Count</th>
              <th className="py-1.5 px-2.5 text-right font-bold">Amount</th>
            </tr>
          </thead>
          <tbody>
            {activeRows.map((row) => (
              <tr key={row.key} className="border-b border-slate-200">
                <td className="py-1 px-2.5 font-semibold text-black border-r border-slate-200">{row.label}</td>
                <td className="py-1 px-2.5 text-center text-black border-r border-slate-200">{row.count}</td>
                <td className="py-1 px-2.5 text-right font-medium text-black">₹{formatINR(row.amount)}</td>
              </tr>
            ))}
            {extraCoins > 0 && (
              <tr className="border-b border-slate-200">
                <td className="py-1 px-2.5 font-semibold text-black border-r border-slate-200">Loose Coins</td>
                <td className="py-1 px-2.5 text-center text-black border-r border-slate-200">—</td>
                <td className="py-1 px-2.5 text-right font-medium text-black">₹{formatINR(extraCoins)}</td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr className="bg-slate-100 border-t-2 border-slate-400 font-bold text-black">
              <td className="py-1.5 px-2.5 border-r border-slate-300">Total</td>
              <td className="py-1.5 px-2.5 text-center border-r border-slate-300">{totalNoteCount}</td>
              <td className="py-1.5 px-2.5 text-right">₹{formatINR(cashTotal)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* 4. Online Payments Box */}
      <div
        className="border border-slate-300 rounded px-3 py-2 my-2 bg-slate-50 flex justify-between items-center text-[11px]"
        style={{ pageBreakInside: 'avoid', breakInside: 'avoid', fontVariantNumeric: 'tabular-nums' }}
      >
        <span className="font-bold uppercase tracking-wide text-slate-700">
          ONLINE PAYMENTS — Total Online Payments (UPI / Bank)
        </span>
        <span className="font-mono font-bold text-black">₹{formatINR(onlineTotal)}</span>
      </div>

      {/* 5. Day Collection Summary (Students + Mentors) */}
      <div className="my-2" style={{ pageBreakInside: 'avoid', breakInside: 'avoid', fontVariantNumeric: 'tabular-nums' }}>
        <div className="text-[10px] font-bold uppercase tracking-wider text-slate-800 mb-1">
          DAY COLLECTION SUMMARY
        </div>
        <div className="grid grid-cols-2 gap-2.5 text-[10px]">
          <div className="border border-slate-300 rounded overflow-hidden">
            <div className="bg-slate-100 border-b border-slate-300 px-2.5 py-1 font-bold uppercase tracking-wide text-slate-800">
              FROM STUDENTS (FEES)
            </div>
            <div className="p-2 space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-600">Cash</span>
                <span className="font-mono font-medium text-black">₹{formatINR(sCash)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Online</span>
                <span className="font-mono font-medium text-black">₹{formatINR(sOnline)}</span>
              </div>
              <div className="flex justify-between border-t border-slate-300 pt-1 mt-1 font-bold text-black">
                <span>Total</span>
                <span className="font-mono">₹{formatINR(sTotal)}</span>
              </div>
            </div>
          </div>

          <div className="border border-slate-300 rounded overflow-hidden">
            <div className="bg-slate-100 border-b border-slate-300 px-2.5 py-1 font-bold uppercase tracking-wide text-slate-800">
              FROM MENTORS
            </div>
            <div className="p-2 space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-600">Cash</span>
                <span className="font-mono font-medium text-black">₹{formatINR(mCash)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-600">Online</span>
                <span className="font-mono font-medium text-black">₹{formatINR(mOnline)}</span>
              </div>
              <div className="flex justify-between border-t border-slate-300 pt-1 mt-1 font-bold text-black">
                <span>Total</span>
                <span className="font-mono">₹{formatINR(mTotal)}</span>
              </div>
            </div>
          </div>
        </div>

        <div className="mt-2 bg-slate-100 border border-slate-400 rounded px-3 py-1.5 flex justify-between items-center text-[11px]">
          <div>
            <span className="font-bold uppercase tracking-wide text-black block">TOTAL COLLECTED TODAY</span>
            <span className="text-[9px] text-slate-600 font-mono">
              Cash ₹{formatINR(collectionCashTotal)} • Online ₹{formatINR(collectionOnlineTotal)}
            </span>
          </div>
          <span className="text-sm font-black font-mono text-black">₹{formatINR(collectionGrandTotal)}</span>
        </div>
        <div className="text-[8px] text-slate-500 mt-1 text-right">
          As per records for {selectedDate}
        </div>
      </div>

      {/* 6. Summary Box */}
      <div
        className="border border-slate-400 rounded p-2.5 my-2.5 grid grid-cols-3 gap-2 text-[11px]"
        style={{ pageBreakInside: 'avoid', breakInside: 'avoid', fontVariantNumeric: 'tabular-nums' }}
      >
        <div className="bg-slate-100 border border-slate-400 rounded px-2.5 py-1.5">
          <span className="text-[9px] font-bold uppercase text-slate-600 block">Total Cash</span>
          <span className="text-sm font-black font-mono text-black">₹{formatINR(cashTotal)}</span>
        </div>
        <div className="border border-slate-300 rounded px-2.5 py-1.5">
          <span className="text-[9px] font-bold uppercase text-slate-600 block">Total Online</span>
          <span className="text-sm font-bold font-mono text-black">₹{formatINR(onlineTotal)}</span>
        </div>
        <div className="border border-slate-300 rounded px-2.5 py-1.5">
          <span className="text-[9px] font-bold uppercase text-slate-600 block">Grand Total</span>
          <span className="text-sm font-bold font-mono text-black">₹{formatINR(grandTotal)}</span>
        </div>
      </div>

      {/* 6. Optional Closing Notes */}
      {operatorNotes?.trim() && (
        <div
          className="text-[10px] text-black bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 my-2 break-words"
          style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
        >
          <span className="font-bold">Closing Notes / Remarks:</span> {operatorNotes.trim()}
        </div>
      )}

      {/* 8. Footer & Signatures */}
      <div className="pt-5 space-y-1.5" style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}>
        <div className="flex justify-between items-end text-[10px] text-black">
          <div className="border-t border-slate-500 pt-1 w-40 text-center font-semibold">
            Cash Handler / Operator
          </div>
          <div className="border-t border-slate-500 pt-1 w-44 text-center font-semibold">
            {isBank ? 'Bank Officer / Depositor' : 'Received By'}
          </div>
        </div>
        <div className="text-center text-[8px] text-slate-500 pt-1">
          This is a computer-generated slip.
        </div>
      </div>
    </div>,
    container
  );
}
