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
  schoolName = SCHOOL_NAME,
  subtitle,
  metaLeft,
  metaRight,
  isOnline = false,
  isFeeReceipt = false,
  showBorder = true,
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
        className={showBorder ? 'border border-slate-400 rounded bg-white' : 'bg-white'}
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
        <div
          data-receipt-content="true"
          data-online-receipt={isOnline ? 'true' : undefined}
          data-fee-receipt={isFeeReceipt ? 'true' : undefined}
          className="w-full"
          style={
            isOnline
              ? {
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  boxSizing: 'border-box',
                  '--rcpt-row-gap': '0.15cm',
                  '--rcpt-section-gap': '0.26cm',
                  '--rcpt-sign-space': '2.2cm',
                }
              : undefined
          }
        >
          {/* Shared Header */}
          <div
            className={isOnline ? 'text-center shrink-0' : 'text-center pb-[0.6mm]'}
            style={{
              paddingBottom: isOnline ? 'var(--rcpt-section-gap, 0.26cm)' : undefined,
              pageBreakInside: 'avoid',
              breakInside: 'avoid',
            }}
          >
            <div
              className={`${
                String(schoolName || '').length > 32 ? 'text-[8.6pt] whitespace-nowrap' : 'text-[10pt]'
              } font-black uppercase text-black leading-tight border-b border-slate-400 ${
                isOnline ? 'pb-[1mm]' : 'pb-[0.5mm]'
              }`}
            >
              {schoolName}
            </div>
            {subtitle && (
              <div
                className={`text-[6.5pt] font-bold uppercase tracking-wide text-slate-700 leading-tight ${
                  isOnline ? 'mt-[1mm]' : 'mt-[0.5mm]'
                }`}
              >
                {subtitle}
              </div>
            )}
            {(metaLeft || metaRight) && (
              <div
                className={`flex justify-between items-center text-[6.5pt] font-mono font-bold text-black bg-slate-100 border border-slate-300 px-[1.8mm] rounded-xs leading-tight ${
                  isOnline ? 'mt-[1.2mm] py-[0.7mm]' : 'mt-[0.6mm] py-[0.4mm]'
                }`}
              >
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
