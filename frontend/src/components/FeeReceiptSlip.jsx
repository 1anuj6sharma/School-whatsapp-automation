import React from 'react';
import { CashDetailsTables, CashDetailsSummary } from './CashDetailsTables';
import { PrintQuarterSheet, SCHOOL_NAME } from './PrintQuarterSheet';

const FATHER_PLACEHOLDERS = new Set(['', 'N/A', 'NA', '-', '—', 'NONE', 'NULL']);

export const RECEIPT_SCHOOL_NAMES = {
  DEFAULT: 'WONDER WORLD SCHOOL, FIROZABAD',
  ACADEMY: 'WONDER WORLD SCHOOL ACADEMY, FIROZABAD',
};

export function getReceiptSchoolName(receiptOrClass) {
  if (receiptOrClass && typeof receiptOrClass === 'object') {
    if (receiptOrClass.is_archived_fallback) {
      return RECEIPT_SCHOOL_NAMES.DEFAULT;
    }
    const savedName = String(receiptOrClass.school_name || '').trim().toUpperCase();
    if (savedName === RECEIPT_SCHOOL_NAMES.ACADEMY) {
      return RECEIPT_SCHOOL_NAMES.ACADEMY;
    }
    const cls = String(receiptOrClass.class_only || receiptOrClass.class_name || '').trim();
    if (!cls) return RECEIPT_SCHOOL_NAMES.DEFAULT;
    return getReceiptSchoolName(cls);
  }

  const raw = String(receiptOrClass || '').trim();
  if (!raw) return RECEIPT_SCHOOL_NAMES.DEFAULT;
  const upper = raw.toUpperCase();
  if (
    upper === 'GENERAL' ||
    ['PLAY', 'NURSERY', 'NURSURY', 'LKG', 'UKG', 'KG', 'PREP'].some((k) => upper.includes(k))
  ) {
    return RECEIPT_SCHOOL_NAMES.DEFAULT;
  }

  const mNum = upper.match(/\b([1-9]\d*)(?:ST|ND|RD|TH)?\b/);
  if (mNum) {
    const grade = parseInt(mNum[1], 10);
    return grade >= 9 && grade <= 12 ? RECEIPT_SCHOOL_NAMES.ACADEMY : RECEIPT_SCHOOL_NAMES.DEFAULT;
  }

  const mRom = upper.match(/\b(XII|XI|IX|X|VIII|VII|VI|IV|V|III|II|I)\b/);
  if (mRom && ['IX', 'X', 'XI', 'XII'].includes(mRom[1])) {
    return RECEIPT_SCHOOL_NAMES.ACADEMY;
  }

  return RECEIPT_SCHOOL_NAMES.DEFAULT;
}

export function getValidFatherName(receipt) {
  if (!receipt || receipt.is_archived_fallback) return '';
  const raw = String(receipt.parent_name || '').trim();
  if (!raw || FATHER_PLACEHOLDERS.has(raw.toUpperCase())) return '';
  return raw;
}

export function formatAllocationLabel(label) {
  return String(label || '').replace(/penalty/gi, 'Payment');
}

export function getClassOnlyDisplay(receipt) {
  if (!receipt) return '—';
  const classOnly = String(receipt.class_only || '').trim();
  if (classOnly) return classOnly;
  const raw = String(receipt.class_name || '').trim();
  if (!raw) return '—';
  const sec = String(receipt.class_section || '').trim();
  if (sec) {
    const suffix = ` (${sec})`;
    if (raw.endsWith(suffix)) {
      return raw.slice(0, -suffix.length).trim() || '—';
    }
  }
  return raw;
}

export function buildFeeReceiptDisplay(receipt, fallbackStudent = null) {
  const srRaw = String(receipt?.admission_number || fallbackStudent?.admission_number || '').trim();
  const srNo = srRaw || '—';

  const rawCat = String(receipt?.fee_category || receipt?.quarter || '').trim();
  const displayCategory =
    rawCat.toUpperCase() === 'OTHER' || rawCat.toUpperCase() === 'TUITION FEE (OTHER)'
      ? 'Tuition Fee'
      : rawCat.replace(/\s*\(OTHER\)\s*$/i, '') || '—';

  const hasPenaltyField =
    (receipt?.remaining_penalty_balance !== undefined && receipt?.remaining_penalty_balance !== null) ||
    (receipt?.late_penalty !== undefined && receipt?.late_penalty !== null);
  const latePenaltyDue = hasPenaltyField
    ? Number(receipt?.remaining_penalty_balance ?? receipt?.late_penalty ?? 0)
    : null;

  const hasTuitionField =
    (receipt?.base_due !== undefined && receipt?.base_due !== null) ||
    (receipt?.tuition_balance !== undefined && receipt?.tuition_balance !== null) ||
    (receipt?.total_due_with_late_fees !== undefined && receipt?.total_due_with_late_fees !== null) ||
    (receipt?.new_due_balance !== undefined && receipt?.new_due_balance !== null);

  let totalTuitionDue = null;
  if (hasTuitionField) {
    if (receipt?.base_due !== undefined && receipt?.base_due !== null) {
      totalTuitionDue = Number(receipt.base_due);
    } else if (receipt?.tuition_balance !== undefined && receipt?.tuition_balance !== null) {
      totalTuitionDue = Math.max(0, Number(receipt.tuition_balance) - Number(latePenaltyDue || 0));
    } else {
      totalTuitionDue = Math.max(
        0,
        Number(receipt?.total_due_with_late_fees ?? receipt?.new_due_balance ?? 0) - Number(latePenaltyDue || 0)
      );
    }
  }

  const totalDue =
    latePenaltyDue !== null && totalTuitionDue !== null ? latePenaltyDue + totalTuitionDue : null;

  const rawAlloc = Array.isArray(receipt?.payment_allocation) ? receipt.payment_allocation : [];
  const tuitionAllocRows = rawAlloc.filter((r) => !/late penalty/i.test(String(r?.label || '')));
  const latePenaltyPaid = rawAlloc
    .filter((r) => /late penalty/i.test(String(r?.label || '')))
    .reduce((sum, r) => sum + Number(r?.amount || 0), 0);

  return {
    srNo,
    displayCategory,
    latePenaltyDue,
    totalTuitionDue,
    totalDue,
    tuitionAllocRows,
    latePenaltyPaid,
    hasAllocation: tuitionAllocRows.length > 0 || latePenaltyPaid > 0,
  };
}

/**
 * Shared 10.4 x 14.5 cm (9.44 x 11.36 cm box) Fee Receipt Slip used by both
 * Cash & OTP Counter and Reports reprint.
 */
export function FeeReceiptSlip({ receipt, fallbackStudent = null, id = 'printable-receipt', printReceiptNumber = '' }) {
  if (!receipt) return null;

  const isOnline = receipt.payment_mode === 'ONLINE';
  const hasCashDetails = !isOnline && Boolean(receipt.cash_denominations);
  const rcpDisplay = buildFeeReceiptDisplay(receipt, fallbackStudent);
  const fatherName = getValidFatherName(receipt);
  const classOnlyDisplay = getClassOnlyDisplay(receipt);
  const resolvedSchoolName = getReceiptSchoolName(receipt);
  const payerName = receipt.is_archived_fallback ? '' : String(receipt.payer_name || '').trim();
  const cleanPrintNo = String(printReceiptNumber || '').trim();
  const sysNo = receipt.receipt_number;
  const metaLeftText = cleanPrintNo
    ? `Sys Rec no: ${sysNo}, Receipt No: ${cleanPrintNo}`
    : `Sys Rec no: ${sysNo}`;

  if (isOnline) {
    return (
      <PrintQuarterSheet
        id={id}
        schoolName={resolvedSchoolName}
        subtitle="OFFICIAL FEE RECEIPT (OTP VERIFIED)"
        metaLeft={metaLeftText}
        metaRight={`Date: ${receipt.date}`}
        isOnline={true}
        isFeeReceipt={true}
      >
        {/* TOP ZONE: Student & Payment + Due Summary + Payment Allocation */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--rcpt-section-gap, 0.26cm)',
          }}
        >
          <div
            className="border-t border-slate-300 pt-[1.2mm] text-[6.8pt] leading-[1.25]"
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--rcpt-row-gap, 0.15cm)',
            }}
          >
            <div className="text-[7.2pt] font-bold uppercase text-slate-800 border-b border-slate-300 pb-[0.6mm] mb-[0.3mm]">
              STUDENT &amp; PAYMENT
            </div>
            <div className="flex justify-between items-start gap-2">
              <span className="text-slate-600 shrink-0">Student Name</span>
              <span className="font-bold text-black text-right min-w-0 break-words">{receipt.student_name}</span>
            </div>
            <div className="flex justify-between items-start gap-2">
              <span className="text-slate-600 shrink-0">SR No</span>
              <span className="font-mono font-bold text-black text-right min-w-0 break-words">{rcpDisplay.srNo}</span>
            </div>
            {receipt.whatsapp_number && (
              <div className="flex justify-between items-start gap-2">
                <span className="text-slate-600 shrink-0">Mobile No</span>
                <span className="font-mono font-bold text-black text-right min-w-0 break-words">{receipt.whatsapp_number}</span>
              </div>
            )}
            <div className="flex justify-between items-start gap-2">
              <span className="text-slate-600 shrink-0">Class</span>
              <span className="font-bold text-black text-right min-w-0 break-words">
                {classOnlyDisplay}
              </span>
            </div>
            <div className="flex justify-between items-start gap-2">
              <span className="text-slate-600 shrink-0">Father&apos;s Name</span>
              <span className="font-bold text-black text-right min-w-0 break-words">{fatherName}</span>
            </div>
            <div className="flex justify-between items-start gap-2">
              <span className="text-slate-600 shrink-0">Category</span>
              <span className="font-bold text-black text-right min-w-0 break-words">{rcpDisplay.displayCategory}</span>
            </div>
            <div className="flex justify-between items-start gap-2">
              <span className="text-slate-600 shrink-0">Payment Mode</span>
              <span className="font-bold text-black text-right min-w-0 break-words">Online / UPI</span>
            </div>
            {receipt.reference_number && (
              <div className="flex justify-between items-start gap-2">
                <span className="text-slate-600 shrink-0">Reference / UTR</span>
                <span className="font-mono font-bold text-black text-right min-w-0 break-words">{receipt.reference_number}</span>
              </div>
            )}

            {/* Highlighted AMOUNT PAID box */}
            <div className="my-[0.8mm] px-[2mm] py-[0.9mm] bg-slate-100 border border-slate-700 rounded-xs flex items-center justify-between">
              <span className="text-[7pt] font-bold uppercase text-black">AMOUNT PAID</span>
              <span className="text-[9pt] font-black font-mono text-black">
                ₹{Number(receipt.amount_paid || 0).toLocaleString('en-IN')}
              </span>
            </div>

            {Number(receipt.discount_amount || 0) > 0 && (
              <div className="flex justify-between text-[7pt] text-slate-700">
                <span>10% Advance Discount</span>
                <span className="font-mono font-semibold text-black">-₹{Number(receipt.discount_amount).toLocaleString('en-IN')}</span>
              </div>
            )}
            {rcpDisplay.hasAllocation && (
              <div
                className="pt-[1.1mm] mt-[1.0mm] border-t border-dotted border-slate-300 text-[6.5pt] leading-[1.25]"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 'var(--rcpt-row-gap, 0.15cm)',
                }}
              >
                <div className="font-bold uppercase text-slate-700 pb-[0.2mm]">PAYMENT ALLOCATION</div>
                {rcpDisplay.tuitionAllocRows.map((row, idx) => (
                  <div key={idx} className="flex justify-between gap-2 text-slate-700">
                    <span className="min-w-0 break-words">{formatAllocationLabel(row.label)}</span>
                    <span className="font-mono font-semibold text-black shrink-0">₹{Number(row.amount || 0).toLocaleString('en-IN')}</span>
                  </div>
                ))}
                {rcpDisplay.latePenaltyPaid > 0 && (
                  <div className="flex justify-between gap-2 text-slate-700">
                    <span>Late Payment Paid</span>
                    <span className="font-mono font-semibold text-black shrink-0">
                      ₹{rcpDisplay.latePenaltyPaid.toLocaleString('en-IN')}
                    </span>
                  </div>
                )}
              </div>
            )}
            <div className="flex justify-between text-[7pt] text-slate-700 pt-[1.0mm] mt-[0.6mm] border-t border-dotted border-slate-300">
              <span>Late Payment Due</span>
              <span className="font-mono font-semibold text-black">
                {rcpDisplay.latePenaltyDue !== null ? `₹${rcpDisplay.latePenaltyDue.toLocaleString('en-IN')}` : '—'}
              </span>
            </div>
            <div className="flex justify-between text-[7pt] text-slate-700">
              <span>Total Tuition Due</span>
              <span className="font-mono font-semibold text-black">
                {rcpDisplay.totalTuitionDue !== null ? `₹${rcpDisplay.totalTuitionDue.toLocaleString('en-IN')}` : '—'}
              </span>
            </div>
            <div className="flex justify-between text-[7pt] text-slate-800 pt-[0.6mm] border-t border-dotted border-slate-300">
              <span className="font-bold">Total Due</span>
              <span className="font-mono font-bold text-black">
                {rcpDisplay.totalDue !== null ? `₹${rcpDisplay.totalDue.toLocaleString('en-IN')}` : '—'}
              </span>
            </div>
            {Number(receipt.activity_due || 0) > 0 && (
              <div className="flex justify-between text-[7pt] text-slate-700">
                <span>Activity Fee Due</span>
                <span className="font-mono font-bold text-black">₹{Number(receipt.activity_due).toLocaleString('en-IN')}</span>
              </div>
            )}
          </div>
        </div>

        {/* MIDDLE ZONE: Flexible spacer */}
        <div style={{ flex: '1 1 auto', minHeight: '0.15cm' }} />

        {/* BOTTOM ZONE: MODE / By, 20-25mm signing space, signature lines */}
        <div
          className="shrink-0 space-y-[0.8mm] text-[6.5pt] leading-[1.2]"
          style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}
        >
          <div className="flex justify-between items-center text-slate-700 pt-[0.8mm] border-t border-dotted border-slate-300">
            <span className="font-bold uppercase text-black">MODE: ONLINE / UPI (1020)</span>
            <span>By: {receipt.collected_by || 'Counter'}</span>
          </div>
          {receipt.note && (
            <div className="text-[6.5pt] text-black bg-slate-50 border border-slate-300 rounded-xs px-[1.5mm] py-[0.5mm] break-words">
              <span className="font-bold whitespace-nowrap">Add Reference:</span> {receipt.note}
            </div>
          )}
          {/* Reserved 20-25mm clear blank signing space above the signature lines (payer name sits just above left line if entered) */}
          <div
            style={{
              height: 'var(--rcpt-sign-space, 2.2cm)',
              display: 'flex',
              alignItems: 'flex-end',
              justifyContent: 'flex-start',
            }}
          >
            {payerName && (
              <div
                className="w-[26mm] text-center font-bold text-[6.2pt] text-black leading-[1.1] pb-[0.6mm] break-words"
                style={{
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                }}
              >
                {payerName}
              </div>
            )}
          </div>
          <div className="flex justify-between items-end text-[6.5pt] text-black">
            <div className="border-t border-slate-500 pt-[0.6mm] w-[26mm] text-center font-semibold">
              Parent / Payer
            </div>
            <div className="border-t border-slate-500 pt-[0.6mm] w-[28mm] text-center font-semibold">
              Authorised Cashier
            </div>
          </div>
        </div>
      </PrintQuarterSheet>
    );
  }

  // Cash at Counter (1010) — exact original layout, updated labels & optional Father's Name / Payer
  return (
    <PrintQuarterSheet
      id={id}
      schoolName={resolvedSchoolName}
      subtitle="OFFICIAL FEE RECEIPT (OTP VERIFIED)"
      metaLeft={metaLeftText}
      metaRight={`Date: ${receipt.date}`}
      isFeeReceipt={true}
    >
      {/* Student & Payment */}
      <div className="border-t border-slate-300 pt-[0.9mm] mt-[0.8mm] space-y-[0.35mm] text-[6.8pt] leading-[1.15]">
        <div className="text-[7.2pt] font-bold uppercase text-slate-800 border-b border-slate-300 pb-[0.3mm]">
          STUDENT &amp; PAYMENT
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-slate-600">Student Name</span>
          <span className="font-bold text-black text-right">{receipt.student_name}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-slate-600">SR No</span>
          <span className="font-mono font-bold text-black text-right break-words">{rcpDisplay.srNo}</span>
        </div>
        {receipt.whatsapp_number && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-600">Mobile No</span>
            <span className="font-mono font-bold text-black text-right">{receipt.whatsapp_number}</span>
          </div>
        )}
        <div className="flex justify-between gap-2">
          <span className="text-slate-600">Class</span>
          <span className="font-bold text-black text-right">
            {classOnlyDisplay}
          </span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-slate-600">Father&apos;s Name</span>
          <span className="font-bold text-black text-right break-words">{fatherName}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-slate-600">Category</span>
          <span className="font-bold text-black text-right">{rcpDisplay.displayCategory}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-slate-600">Payment Mode</span>
          <span className="font-bold text-black text-right">Cash</span>
        </div>
        {receipt.reference_number && (
          <div className="flex justify-between gap-2">
            <span className="text-slate-600">Reference / UTR</span>
            <span className="font-mono font-bold text-black text-right">{receipt.reference_number}</span>
          </div>
        )}

        {/* Highlighted AMOUNT PAID box */}
        <div className="my-[1.2mm] px-[2mm] py-[0.5mm] bg-slate-100 border border-slate-700 rounded-xs flex items-center justify-between">
          <span className="text-[7pt] font-bold uppercase text-black">AMOUNT PAID</span>
          <span className="text-[9pt] font-black font-mono text-black">
            ₹{Number(receipt.amount_paid || 0).toLocaleString('en-IN')}
          </span>
        </div>

        {Number(receipt.discount_amount || 0) > 0 && (
          <div className="flex justify-between text-[7pt] text-slate-700">
            <span>10% Advance Discount</span>
            <span className="font-mono font-semibold text-black">-₹{Number(receipt.discount_amount).toLocaleString('en-IN')}</span>
          </div>
        )}
        {rcpDisplay.hasAllocation && (
          <div className="pt-[1.2mm] mt-[1.3mm] border-t border-dotted border-slate-300 space-y-[0.25mm] text-[6.5pt] leading-[1.15]">
            <div className="font-bold uppercase text-slate-700">PAYMENT ALLOCATION</div>
            {rcpDisplay.tuitionAllocRows.map((row, idx) => (
              <div key={idx} className="flex justify-between text-slate-700">
                <span>{formatAllocationLabel(row.label)}</span>
                <span className="font-mono font-semibold text-black">₹{Number(row.amount || 0).toLocaleString('en-IN')}</span>
              </div>
            ))}
            {rcpDisplay.latePenaltyPaid > 0 && (
              <div className="flex justify-between text-slate-700">
                <span>Late Payment Paid</span>
                <span className="font-mono font-semibold text-black">
                  ₹{rcpDisplay.latePenaltyPaid.toLocaleString('en-IN')}
                </span>
              </div>
            )}
          </div>
        )}
        <div className="flex justify-between text-[7pt] text-slate-700 pt-[1.1mm] mt-[1.1mm] border-t border-dotted border-slate-300">
          <span>Late Payment Due</span>
          <span className="font-mono font-semibold text-black">
            {rcpDisplay.latePenaltyDue !== null ? `₹${rcpDisplay.latePenaltyDue.toLocaleString('en-IN')}` : '—'}
          </span>
        </div>
        <div className="flex justify-between text-[7pt] text-slate-700">
          <span>Total Tuition Due</span>
          <span className="font-mono font-semibold text-black">
            {rcpDisplay.totalTuitionDue !== null ? `₹${rcpDisplay.totalTuitionDue.toLocaleString('en-IN')}` : '—'}
          </span>
        </div>
        <div className="flex justify-between text-[7pt] text-slate-800 pt-[0.4mm] border-t border-dotted border-slate-300">
          <span className="font-bold">Total Due</span>
          <span className="font-mono font-bold text-black">
            {rcpDisplay.totalDue !== null ? `₹${rcpDisplay.totalDue.toLocaleString('en-IN')}` : '—'}
          </span>
        </div>
        {Number(receipt.activity_due || 0) > 0 && (
          <div className="flex justify-between text-[7pt] text-slate-700">
            <span>Activity Fee Due</span>
            <span className="font-mono font-bold text-black">₹{Number(receipt.activity_due).toLocaleString('en-IN')}</span>
          </div>
        )}
      </div>

      {/* Cash Details */}
      {hasCashDetails && (
        <div className="pt-[1.1mm] mt-[1.1mm] border-t border-slate-300">
          <CashDetailsTables receipt={receipt} variant="print" showSummary={false} />
        </div>
      )}

      {/* Footer */}
      <div className="pt-[1.0mm] mt-[1.0mm] space-y-[0.5mm] text-[6.5pt] leading-[1.1]" style={{ pageBreakInside: 'avoid', breakInside: 'avoid' }}>
        {hasCashDetails && <CashDetailsSummary receipt={receipt} variant="print" />}

        <div className="flex justify-between items-center text-slate-700 pt-[0.2mm]">
          <span className="font-bold uppercase text-black">MODE: CASH (1010)</span>
          <span>By: {receipt.collected_by || 'Counter'}</span>
        </div>
        {receipt.note && (
          <div className="text-[6.5pt] text-black bg-slate-50 border border-slate-300 rounded-xs px-[1.5mm] py-[0.4mm] break-words">
            <span className="font-bold whitespace-nowrap">Add Reference:</span> {receipt.note}
          </div>
        )}
        <div className="pt-[1.8mm] flex justify-between items-end text-[6.5pt] text-black">
          <div className="flex flex-col items-center w-[26mm]">
            {payerName && (
              <div
                className="w-full text-center font-bold text-[6.2pt] text-black leading-[1.1] pb-[0.5mm] break-words"
                style={{
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                }}
              >
                {payerName}
              </div>
            )}
            <div className="border-t border-slate-500 pt-[0.5mm] w-full text-center font-semibold">
              Parent / Payer
            </div>
          </div>
          <div className="border-t border-slate-500 pt-[0.5mm] w-[28mm] text-center font-semibold">
            Authorised Cashier
          </div>
        </div>
      </div>
    </PrintQuarterSheet>
  );
}
