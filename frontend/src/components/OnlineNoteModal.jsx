import React from 'react';
import { FileText, X } from 'lucide-react';

/**
 * Centered popup modal displaying the operator note recorded during an Online/UPI payment.
 */
export function OnlineNoteModal({ entry, onClose }) {
  if (!entry) return null;
  const noteText = (entry.note || '').trim();

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-sm overflow-hidden animate-in fade-in zoom-in-95 duration-150"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 bg-indigo-600 text-white flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4" />
            <h4 className="text-xs font-bold">Online Payment Note</h4>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-white/15 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-xs">
          {(entry.reference_no || entry.receipt_number) && (
            <div className="flex items-center justify-between text-[11px] text-slate-500">
              <span>Receipt / Ref:</span>
              <span className="font-mono font-bold text-slate-800">
                {entry.reference_no || entry.receipt_number}
              </span>
            </div>
          )}

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-800 whitespace-pre-wrap break-words min-h-[56px] flex items-center">
            {noteText ? (
              <span className="font-medium leading-relaxed">{noteText}</span>
            ) : (
              <span className="text-slate-400 italic">No note available</span>
            )}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
