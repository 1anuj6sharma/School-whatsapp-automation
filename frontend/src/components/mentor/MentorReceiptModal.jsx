import React from 'react';
import { createPortal } from 'react-dom';
import { CheckCircle, IndianRupee, Printer, BookOpen, X } from 'lucide-react';
import { CashDetailsTables, CashDetailsSummary } from '../CashDetailsTables';
import { getPrintPortalContainer, triggerPortalPrint } from '../../utils/printHelper';

export function MentorReceiptModal({ receipt, onClose, onOpenPassbook }) {
  if (!receipt) return null;

  const hasCashDetails =
    receipt.payment_mode !== 'ONLINE' && Boolean(receipt.cash_denominations);
  const hasCashReturned =
    hasCashDetails && Number(receipt.cash_denominations?.total_returned || 0) > 0;

  return (
    <>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-4">
        <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-[calc(100vw-24px)] sm:max-w-lg max-h-[90dvh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
          <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-emerald-600 text-white shrink-0">
            <div className="flex items-center gap-2">
              <CheckCircle className="w-5 h-5" />
              <h3 className="text-sm font-bold">Payment Verified &amp; Recorded</h3>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg hover:bg-emerald-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="px-4 sm:px-5 py-4 space-y-3.5 text-center overflow-y-auto flex-1">
            <div className="flex items-center justify-center gap-3">
              <div className="w-10 h-10 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center shadow-xs shrink-0">
                <IndianRupee className="w-5 h-5" />
              </div>
              <div className="text-left">
                <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block leading-tight">
                  Official Receipt Number
                </span>
                <h2 className="text-base font-black text-slate-900 font-mono leading-tight">
                  {receipt.receipt_number}
                </h2>
              </div>
            </div>

            <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 text-left text-xs space-y-2">
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 shrink-0">Mentor Name:</span>
                <span className="font-bold text-slate-900 text-right">{receipt.mentor_name}</span>
              </div>
              {receipt.mobile_number && (
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 shrink-0">Mobile Number:</span>
                  <span className="font-semibold text-slate-800 text-right">{receipt.mobile_number}</span>
                </div>
              )}
              <div className="flex justify-between items-center gap-2">
                <span className="text-slate-500 shrink-0">Payment Mode:</span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    receipt.payment_mode === 'ONLINE'
                      ? 'bg-indigo-100 text-indigo-800'
                      : 'bg-emerald-100 text-emerald-800'
                  }`}
                >
                  {receipt.payment_mode === 'ONLINE' ? 'ONLINE / UPI / BANK' : 'CASH'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-500 shrink-0">Date:</span>
                <span className="text-slate-700 font-medium">{receipt.date || receipt.payment_date}</span>
              </div>
              <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wide text-emerald-900">
                  Amount Paid
                </span>
                <span className="text-base font-black font-mono text-emerald-700 tabular-nums">
                  ₹{Number(receipt.amount || 0).toLocaleString('en-IN')}
                </span>
              </div>
              {receipt.reference_number && (
                <div className="flex justify-between gap-3 text-[11px]">
                  <span className="text-slate-500 shrink-0">Reference No:</span>
                  <span className="font-mono font-semibold text-slate-800 text-right break-words">
                    {receipt.reference_number}
                  </span>
                </div>
              )}
              {receipt.note && (
                <div className="flex justify-between gap-3 pt-1 border-t border-slate-200/70 text-[11px]">
                  <span className="text-slate-500 shrink-0">Note / Purpose:</span>
                  <span className="font-semibold text-slate-800 text-right break-words">
                    {receipt.note}
                  </span>
                </div>
              )}
            </div>

            {hasCashDetails && (
              <div className="space-y-2.5">
                <CashDetailsTables
                  receipt={{ ...receipt, amount_paid: receipt.amount }}
                  variant="modal"
                  showSummary={true}
                />
              </div>
            )}
          </div>

          <div className="px-4 sm:px-5 py-3 border-t border-slate-100 bg-slate-50/70 flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => triggerPortalPrint()}
              className="flex-1 min-h-[44px] sm:min-h-0 py-2 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              <span>Print Receipt</span>
            </button>
            {onOpenPassbook && (
              <button
                type="button"
                onClick={onOpenPassbook}
                className="min-h-[44px] sm:min-h-0 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Mentor Passbook</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] sm:min-h-0 px-4 py-2 border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 rounded-xl text-xs font-bold cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>

      {getPrintPortalContainer() &&
        createPortal(
          <div
            id="printable-receipt"
            className="mx-auto text-slate-900 font-sans border border-slate-400 rounded-md p-4 bg-white"
            style={{
              width: hasCashDetails ? '180mm' : '115mm',
              maxWidth: '100%',
              pageBreakInside: 'avoid',
              breakInside: 'avoid',
            }}
          >
            <div className="text-center pb-2" style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}>
              <div className="text-base font-black uppercase tracking-wide text-black pb-1 border-b border-slate-400">
                Wonder World School, Firozabad
              </div>
              <div className="text-[9px] font-bold uppercase tracking-wider text-slate-600 mt-1">
                MENTOR PAYMENT RECEIPT
              </div>
              <div className="flex justify-between items-center mt-2 text-[10px] font-mono font-bold text-black bg-slate-100 border border-slate-300 px-2.5 py-1 rounded">
                <span>Receipt No: {receipt.receipt_number}</span>
                <span>Date: {receipt.date || receipt.payment_date}</span>
              </div>
            </div>

            <div
              className={
                hasCashDetails && !hasCashReturned
                  ? 'flex items-start border-y border-slate-300 py-2.5 my-2'
                  : 'border-y border-slate-300 py-2.5 my-2 space-y-3'
              }
              style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
            >
              <div
                className={
                  hasCashDetails && !hasCashReturned
                    ? 'w-[46%] pr-3.5 border-r border-slate-300 text-[10px] space-y-1.5'
                    : 'w-full text-[10px] space-y-1.5'
                }
              >
                <div className="text-[10px] font-bold uppercase tracking-wider text-slate-800 border-b border-slate-300 pb-0.5">
                  MENTOR &amp; PAYMENT
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-600">Mentor Name</span>
                  <span className="font-bold text-black text-right">{receipt.mentor_name}</span>
                </div>
                {receipt.mobile_number && (
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-600">Mobile</span>
                    <span className="font-semibold text-black text-right">{receipt.mobile_number}</span>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <span className="text-slate-600">Payment Mode</span>
                  <span className="font-bold text-black text-right">
                    {receipt.payment_mode === 'ONLINE' ? 'Online / UPI / Bank' : 'Cash'}
                  </span>
                </div>
                {receipt.reference_number && (
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-600">Reference No</span>
                    <span className="font-mono font-bold text-black text-right">{receipt.reference_number}</span>
                  </div>
                )}
                <div className="mt-2 p-2 bg-slate-100 border-2 border-slate-700 rounded flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wide text-black">AMOUNT PAID</span>
                  <span className="text-sm font-black font-mono text-black">
                    ₹{Number(receipt.amount || 0).toLocaleString('en-IN')}
                  </span>
                </div>
                {receipt.note && (
                  <div className="text-[9px] text-black bg-slate-50 border border-slate-300 rounded px-2 py-1 break-words">
                    <span className="font-bold">Note:</span> {receipt.note}
                  </div>
                )}
              </div>

              {hasCashDetails && (
                <div
                  className={
                    hasCashDetails && !hasCashReturned
                      ? 'w-[54%] pl-3.5'
                      : 'w-full pt-2 border-t border-slate-200'
                  }
                >
                  <CashDetailsTables
                    receipt={{ ...receipt, amount_paid: receipt.amount }}
                    variant="print"
                    showSummary={false}
                  />
                </div>
              )}
            </div>

            <div className="space-y-2 text-[9px]" style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}>
              {hasCashDetails && (
                <CashDetailsSummary
                  receipt={{ ...receipt, amount_paid: receipt.amount }}
                  variant="print"
                />
              )}
              <div className="pt-6 flex justify-between items-end text-[9px] text-black">
                <div className="border-t border-slate-500 pt-1 w-32 text-center font-semibold">
                  Mentor / Payer
                </div>
                <div className="border-t border-slate-500 pt-1 w-36 text-center font-semibold">
                  Authorised Cashier
                </div>
              </div>
              <div className="text-center text-[8px] text-slate-500 pt-1">
                This is a computer-generated receipt.
              </div>
            </div>
          </div>,
          getPrintPortalContainer()
        )}
    </>
  );
}
