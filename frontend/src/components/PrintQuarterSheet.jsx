import React from 'react';
import { SLIP_PRINT_CONFIG } from '../utils/printConfig';

export const SCHOOL_NAME = 'Wonder World School, Firozabad';

/**
 * Shared slip print wrapper.
 * Renders a 9.44cm x 11.36cm receipt box centred horizontally and vertically
 * inside a 10.4cm x 14.5cm page wrapper, with inner padding of 0.30cm (X) and 0.25cm (Y).
 */
export function PrintQuarterSheet({
  id = 'printable-receipt',
  subtitle,
  metaLeft,
  metaRight,
  children,
}) {
  const {
    PAPER_WIDTH_CM,
    PAPER_HEIGHT_CM,
    RECEIPT_WIDTH_CM,
    RECEIPT_HEIGHT_CM,
    RECEIPT_PADDING_X_CM,
    RECEIPT_PADDING_Y_CM,
  } = SLIP_PRINT_CONFIG;

  return (
    <div
      id={id}
      className="print-quarter-sheet bg-white text-slate-900 font-sans"
      style={{
        width: `${PAPER_WIDTH_CM}cm`,
        height: `${PAPER_HEIGHT_CM}cm`,
        overflow: 'visible',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        margin: 0,
        padding: 0,
        boxSizing: 'border-box',
        pageBreakInside: 'avoid',
        breakInside: 'avoid',
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      <div
        data-receipt-box="true"
        className="border border-slate-400 rounded bg-white"
        style={{
          width: `${RECEIPT_WIDTH_CM}cm`,
          height: `${RECEIPT_HEIGHT_CM}cm`,
          padding: `${RECEIPT_PADDING_Y_CM}cm ${RECEIPT_PADDING_X_CM}cm`,
          boxSizing: 'border-box',
          boxShadow: 'none',
          pageBreakInside: 'avoid',
          breakInside: 'avoid',
        }}
      >
        <div data-receipt-content="true" className="w-full">
          {/* Shared Header */}
          <div
            className="text-center pb-[0.6mm]"
            style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
          >
            <div className="text-[10pt] font-black uppercase text-black leading-tight pb-[0.5mm] border-b border-slate-400">
              {SCHOOL_NAME}
            </div>
            {subtitle && (
              <div className="text-[6.5pt] font-bold uppercase tracking-wide text-slate-700 mt-[0.5mm] leading-tight">
                {subtitle}
              </div>
            )}
            {(metaLeft || metaRight) && (
              <div className="flex justify-between items-center mt-[0.6mm] text-[6.5pt] font-mono font-bold text-black bg-slate-100 border border-slate-300 px-[1.8mm] py-[0.4mm] rounded-xs leading-tight">
                <span>{metaLeft}</span>
                <span>{metaRight}</span>
              </div>
            )}
          </div>

          {children}
        </div>
      </div>
    </div>
  );
}
