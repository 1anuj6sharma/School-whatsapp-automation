import React from 'react';

export const SCHOOL_NAME = 'Wonder World School, Firozabad';

/**
 * Shared quarter-A4 (105mm x 148.5mm max) print wrapper.
 * Positions the receipt in the top-left quarter of an A4 portrait page
 * with 4mm outer padding and a 97mm inner bordered card.
 */
export function PrintQuarterSheet({
  id = 'printable-receipt',
  subtitle,
  metaLeft,
  metaRight,
  children,
}) {
  return (
    <div
      id={id}
      className="print-quarter-sheet bg-white text-slate-900 font-sans"
      style={{
        width: '105mm',
        maxHeight: '148.5mm',
        padding: '3mm',
        boxSizing: 'border-box',
        pageBreakInside: 'avoid',
        breakInside: 'avoid',
        fontVariantNumeric: 'tabular-nums',
      }}
    >
      <div
        className="w-full border border-slate-400 rounded bg-white p-[2.2mm] flex flex-col justify-between"
        style={{
          boxSizing: 'border-box',
          pageBreakInside: 'avoid',
          breakInside: 'avoid',
        }}
      >
        {/* Shared Header */}
        <div
          className="text-center pb-[1mm]"
          style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
        >
          <div className="text-[10.5pt] font-black uppercase text-black leading-tight pb-[0.8mm] border-b border-slate-400">
            {SCHOOL_NAME}
          </div>
          {subtitle && (
            <div className="text-[6.8pt] font-bold uppercase tracking-wide text-slate-700 mt-[0.8mm] leading-tight">
              {subtitle}
            </div>
          )}
          {(metaLeft || metaRight) && (
            <div className="flex justify-between items-center mt-[1mm] text-[6.8pt] font-mono font-bold text-black bg-slate-100 border border-slate-300 px-[2mm] py-[0.6mm] rounded-xs leading-tight">
              <span>{metaLeft}</span>
              <span>{metaRight}</span>
            </div>
          )}
        </div>

        {children}
      </div>
    </div>
  );
}
