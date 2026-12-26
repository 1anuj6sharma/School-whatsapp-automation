import React from 'react';
import { createPortal } from 'react-dom';
import { getPrintPortalContainer } from '../../utils/printHelper';
import { PrintQuarterSheet } from '../PrintQuarterSheet';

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
    <PrintQuarterSheet
      id="printable-receipt"
      subtitle="CASH HANDOVER SLIP"
      metaLeft={`Date: ${selectedDate}`}
      metaRight={`Generated: ${generatedAt}`}
    >
      {/* Details Box */}
      <div
        className="border border-slate-300 rounded-xs px-[2mm] py-[1.2mm] mt-[1mm] bg-slate-50 text-[6.5pt] leading-[1.25] space-y-[0.5mm]"
        style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
      >
        <div className="flex justify-between gap-2">
          <span className="text-slate-600">Operator Name:</span>
          <span className="font-bold text-black text-right">{operatorName || 'Fee Counter Operator'}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-slate-600">Cash Taken To:</span>
          <span className="font-bold text-black text-right">{isBank ? 'Bank' : 'Home'}</span>
        </div>
        {isBank && (
          <div className="pt-[0.8mm] mt-[0.8mm] border-t border-slate-300 grid grid-cols-3 gap-[1.5mm] text-[6.5pt] leading-[1.2]">
            <div className="min-w-0">
              <span className="text-slate-500 block">Bank Name</span>
              <span className="font-bold text-black break-words">{bankDetails?.bankName}</span>
            </div>
            <div className="min-w-0">
              <span className="text-slate-500 block">IFSC Code</span>
              <span className="font-mono font-bold text-black break-words">{bankDetails?.ifscCode}</span>
            </div>
            <div className="min-w-0">
              <span className="text-slate-500 block">Customer ID</span>
              <span className="font-mono font-bold text-black break-words">{bankDetails?.customerId}</span>
            </div>
          </div>
        )}
      </div>

      {/* Two-Column Body: Denomination Table (Left) + Summaries (Right) */}
      <div
        className="grid grid-cols-12 gap-[2mm] mt-[1.5mm] items-start"
        style={{ pageBreakInside: 'avoid', breakInside: 'avoid', fontVariantNumeric: 'tabular-nums' }}
      >
        {/* Left: Cash Denomination + Online Payments */}
        <div className="col-span-5 space-y-[1.2mm]">
          <div>
            <div className="text-[6.5pt] font-bold uppercase text-slate-800 mb-[0.5mm] leading-tight">
              CASH DENOMINATION
            </div>
            <table className="w-full border-collapse border border-slate-300 text-[6.5pt] leading-[1.2]">
              <thead>
                <tr className="bg-slate-100 border-b border-slate-300 text-slate-700">
                  <th className="py-[0.5mm] px-[1mm] text-left font-bold border-r border-slate-300">Note</th>
                  <th className="py-[0.5mm] px-[1mm] text-center font-bold border-r border-slate-300">Qty</th>
                  <th className="py-[0.5mm] px-[1mm] text-right font-bold">Amt</th>
                </tr>
              </thead>
              <tbody>
                {activeRows.map((row) => (
                  <tr key={row.key} className="border-b border-slate-200">
                    <td className="py-[0.4mm] px-[1mm] font-semibold text-black border-r border-slate-200 whitespace-nowrap">{row.label}</td>
                    <td className="py-[0.4mm] px-[1mm] text-center text-black border-r border-slate-200 whitespace-nowrap">{row.count}</td>
                    <td className="py-[0.4mm] px-[1mm] text-right font-medium text-black whitespace-nowrap">₹{formatINR(row.amount)}</td>
                  </tr>
                ))}
                {extraCoins > 0 && (
                  <tr className="border-b border-slate-200">
                    <td className="py-[0.4mm] px-[1mm] font-semibold text-black border-r border-slate-200">Coins</td>
                    <td className="py-[0.4mm] px-[1mm] text-center text-black border-r border-slate-200">—</td>
                    <td className="py-[0.4mm] px-[1mm] text-right font-medium text-black">₹{formatINR(extraCoins)}</td>
                  </tr>
                )}
              </tbody>
              <tfoot>
                <tr className="bg-slate-100 border-t border-slate-500 font-bold text-black">
                  <td className="py-[0.5mm] px-[1mm] border-r border-slate-300">Total</td>
                  <td className="py-[0.5mm] px-[1mm] text-center border-r border-slate-300">{totalNoteCount}</td>
                  <td className="py-[0.5mm] px-[1mm] text-right whitespace-nowrap">₹{formatINR(cashTotal)}</td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="border border-slate-300 rounded-xs px-[1.5mm] py-[1mm] bg-slate-50 text-[6.5pt] leading-[1.2]">
            <span className="font-bold uppercase text-slate-700 block">ONLINE PAYMENTS (UPI / Bank)</span>
            <span className="font-mono font-bold text-black">₹{formatINR(onlineTotal)}</span>
          </div>
        </div>

        {/* Right: Day Collection Summary */}
        <div className="col-span-7 space-y-[1mm]">
          <div className="text-[6.5pt] font-bold uppercase text-slate-800 leading-tight">
            DAY COLLECTION SUMMARY
          </div>

          <div className="grid grid-cols-2 gap-[1.5mm] text-[6.5pt] leading-[1.2]">
            <div className="border border-slate-300 rounded-xs overflow-hidden">
              <div className="bg-slate-100 border-b border-slate-300 px-[1.5mm] py-[0.6mm] font-bold uppercase text-slate-800">
                FROM STUDENTS
              </div>
              <div className="p-[1.2mm] space-y-[0.5mm]">
                <div className="flex justify-between">
                  <span className="text-slate-600">Cash</span>
                  <span className="font-mono font-medium text-black">₹{formatINR(sCash)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Online</span>
                  <span className="font-mono font-medium text-black">₹{formatINR(sOnline)}</span>
                </div>
                <div className="flex justify-between border-t border-slate-300 pt-[0.5mm] font-bold text-black">
                  <span>Total</span>
                  <span className="font-mono">₹{formatINR(sTotal)}</span>
                </div>
              </div>
            </div>

            <div className="border border-slate-300 rounded-xs overflow-hidden">
              <div className="bg-slate-100 border-b border-slate-300 px-[1.5mm] py-[0.6mm] font-bold uppercase text-slate-800">
                FROM MENTORS
              </div>
              <div className="p-[1.2mm] space-y-[0.5mm]">
                <div className="flex justify-between">
                  <span className="text-slate-600">Cash</span>
                  <span className="font-mono font-medium text-black">₹{formatINR(mCash)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">Online</span>
                  <span className="font-mono font-medium text-black">₹{formatINR(mOnline)}</span>
                </div>
                <div className="flex justify-between border-t border-slate-300 pt-[0.5mm] font-bold text-black">
                  <span>Total</span>
                  <span className="font-mono">₹{formatINR(mTotal)}</span>
                </div>
              </div>
            </div>
          </div>

          <div className="bg-slate-100 border border-slate-400 rounded-xs px-[1.8mm] py-[1mm] flex justify-between items-center text-[6.5pt] leading-[1.2]">
            <div>
              <span className="font-bold uppercase text-black block">TOTAL COLLECTED TODAY</span>
              <span className="text-[6.5pt] text-slate-600 font-mono">
                Cash ₹{formatINR(collectionCashTotal)} • Online ₹{formatINR(collectionOnlineTotal)}
              </span>
            </div>
            <span className="text-[8pt] font-black font-mono text-black">₹{formatINR(collectionGrandTotal)}</span>
          </div>
          <div className="text-[6.5pt] text-slate-500 text-right leading-tight">
            As per records for {selectedDate}
          </div>
        </div>
      </div>

      {/* Summary Strip */}
      <div
        className="border border-slate-400 rounded-xs p-[1.2mm] mt-[1.5mm] grid grid-cols-3 gap-[1.5mm] text-[6.5pt] leading-[1.2]"
        style={{ pageBreakInside: 'avoid', breakInside: 'avoid', fontVariantNumeric: 'tabular-nums' }}
      >
        <div className="bg-slate-100 border border-slate-400 rounded-xs px-[1.5mm] py-[0.8mm]">
          <span className="text-[6.5pt] font-bold uppercase text-slate-600 block">Total Cash</span>
          <span className="text-[8pt] font-black font-mono text-black">₹{formatINR(cashTotal)}</span>
        </div>
        <div className="border border-slate-300 rounded-xs px-[1.5mm] py-[0.8mm]">
          <span className="text-[6.5pt] font-bold uppercase text-slate-600 block">Total Online</span>
          <span className="text-[8pt] font-bold font-mono text-black">₹{formatINR(onlineTotal)}</span>
        </div>
        <div className="border border-slate-300 rounded-xs px-[1.5mm] py-[0.8mm]">
          <span className="text-[6.5pt] font-bold uppercase text-slate-600 block">Grand Total</span>
          <span className="text-[8pt] font-bold font-mono text-black">₹{formatINR(grandTotal)}</span>
        </div>
      </div>

      {/* Optional Closing Notes */}
      {operatorNotes?.trim() && (
        <div
          className="text-[6.5pt] leading-[1.2] text-black bg-slate-50 border border-slate-300 rounded-xs px-[1.5mm] py-[0.8mm] mt-[1mm] break-words"
          style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
        >
          <span className="font-bold">Notes:</span> {operatorNotes.trim()}
        </div>
      )}

      {/* Footer & Signatures */}
      <div className="pt-[3.5mm] space-y-[1mm]" style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}>
        <div className="flex justify-between items-end text-[6.5pt] text-black">
          <div className="border-t border-slate-500 pt-[0.8mm] w-[28mm] text-center font-semibold">
            Cash Handler / Operator
          </div>
          <div className="border-t border-slate-500 pt-[0.8mm] w-[30mm] text-center font-semibold">
            {isBank ? 'Bank Officer / Depositor' : 'Received By'}
          </div>
        </div>
        <div className="text-center text-[6pt] text-slate-500">
          This is a computer-generated slip.
        </div>
      </div>
    </PrintQuarterSheet>,
    container
  );
}
