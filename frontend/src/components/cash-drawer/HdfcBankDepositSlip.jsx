import React from 'react';
import { createPortal } from 'react-dom';
import { getPrintPortalContainer } from '../../utils/printHelper';
import { numberToIndianRupeesWords } from '../../utils/numberToWords';

const formatRupees = (val) => {
  const num = Number(val) || 0;
  if (num <= 0) return '';
  return num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 !== 0 ? 2 : 0,
    maximumFractionDigits: 2,
  });
};

function DigitBoxes({ value = '', count = 14, cellWidth = '4mm', cellHeight = '4mm', fontSize = '7pt' }) {
  const chars = String(value || '').split('');
  return (
    <div style={{ display: 'inline-flex' }}>
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          style={{
            width: cellWidth,
            height: cellHeight,
            border: '1px solid #1e293b',
            borderLeftWidth: idx === 0 ? '1px' : '0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: 'monospace',
            fontWeight: 700,
            fontSize,
            color: '#000',
            lineHeight: 1,
            boxSizing: 'border-box',
          }}
        >
          {chars[idx] || ''}
        </div>
      ))}
    </div>
  );
}

function DateBoxes({ selectedDate = '' }) {
  const parts = String(selectedDate || '').split('-');
  const yyyy = parts[0] || '';
  const mm = parts[1] || '';
  const dd = parts[2] || '';
  const slots = [
    { val: dd[0] || '', ph: 'D' },
    { val: dd[1] || '', ph: 'D', gapAfter: true },
    { val: mm[0] || '', ph: 'M' },
    { val: mm[1] || '', ph: 'M', gapAfter: true },
    { val: yyyy[0] || '', ph: 'Y' },
    { val: yyyy[1] || '', ph: 'Y' },
    { val: yyyy[2] || '', ph: 'Y' },
    { val: yyyy[3] || '', ph: 'Y' },
  ];
  return (
    <div style={{ display: 'inline-flex', alignItems: 'center' }}>
      {slots.map((s, idx) => (
        <div
          key={idx}
          style={{
            width: '3.2mm',
            height: '3.6mm',
            border: '1px solid #1e293b',
            marginRight: s.gapAfter ? '0.7mm' : '0',
            borderLeftWidth: idx === 0 || slots[idx - 1]?.gapAfter ? '1px' : '0',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: 'monospace',
            fontWeight: 700,
            fontSize: '6.8pt',
            color: s.val ? '#000' : '#94a3b8',
            boxSizing: 'border-box',
          }}
        >
          {s.val || s.ph}
        </div>
      ))}
    </div>
  );
}

function HdfcLogo() {
  return (
    <div style={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-start' }}>
      <div style={{ display: 'inline-flex', alignItems: 'stretch', height: '4.4mm' }}>
        {/* Official HDFC Bank square emblem: red frame with white cross + blue center */}
        <svg width="16" height="16" viewBox="0 0 16 16" style={{ width: '4.4mm', height: '4.4mm', display: 'block', flexShrink: 0 }}>
          <rect x="0" y="0" width="16" height="16" fill="#ed1c24" />
          <rect x="6.5" y="0" width="3" height="16" fill="#ffffff" />
          <rect x="0" y="6.5" width="16" height="3" fill="#ffffff" />
          <rect x="3.5" y="3.5" width="9" height="9" fill="#ffffff" />
          <rect x="5" y="5" width="6" height="6" fill="#004c8f" />
        </svg>
        <div
          style={{
            backgroundColor: '#004c8f',
            color: '#ffffff',
            fontWeight: 900,
            fontSize: '7.8pt',
            letterSpacing: '0.4pt',
            padding: '0 1.8mm',
            display: 'flex',
            alignItems: 'center',
            lineHeight: 1,
          }}
        >
          HDFC BANK
        </div>
      </div>
      <span style={{ fontSize: '4.6pt', color: '#334155', marginTop: '0.3mm', fontWeight: 600 }}>
        We understand your world
      </span>
    </div>
  );
}

/**
 * Pre-filled HDFC Bank Cash Deposit Slip (Front + Back on ONE single page)
 * Size: 9.6" x 7.2" inside A4 Landscape, matching the attached reference slip.
 */
export function HdfcBankDepositSlip({
  isOpen,
  id = 'printable-bank-deposit-slip',
  selectedDate,
  bankConfig,
  denominationCounts = {},
  coinsTotal = 0,
  cashTotal = 0,
}) {
  const portalEl = getPrintPortalContainer();
  if (!portalEl || !isOpen || !bankConfig) return null;

  const accountNumber = String(bankConfig.account_number || '');
  const accountHolderName = String(bankConfig.account_holder_name || '');
  const contactNumber = String(bankConfig.contact_number || '');

  const c500 = Number(denominationCounts[500] || 0);
  const c200 = Number(denominationCounts[200] || 0);
  const c100 = Number(denominationCounts[100] || 0);
  const c50 = Number(denominationCounts[50] || 0);
  const c20 = Number(denominationCounts[20] || 0);
  const c10 = Number(denominationCounts[10] || 0);
  const c5 = Number(denominationCounts[5] || 0);
  const c2 = Number(denominationCounts[2] || 0);
  const c1 = Number(denominationCounts[1] || 0);

  const amt500 = 500 * c500;
  const amt200 = 200 * c200;
  const amt100 = 100 * c100;
  const amt50 = 50 * c50;
  const amt20 = 20 * c20;
  const amt10 = 10 * c10;
  const amtOthers = 5 * c5 + 2 * c2 + 1 * c1 + (Number(coinsTotal) || 0);

  const totalFormatted = formatRupees(cashTotal);
  const amountWords = numberToIndianRupeesWords(cashTotal);

  const denomRows = [
    { label: '500x', count: c500 > 0 ? String(c500) : '', amount: formatRupees(amt500) },
    { label: '200x', count: c200 > 0 ? String(c200) : '', amount: formatRupees(amt200) },
    { label: '100x', count: c100 > 0 ? String(c100) : '', amount: formatRupees(amt100) },
    { label: '50X', count: c50 > 0 ? String(c50) : '', amount: formatRupees(amt50) },
    { label: '20x', count: c20 > 0 ? String(c20) : '', amount: formatRupees(amt20) },
    { label: '10x', count: c10 > 0 ? String(c10) : '', amount: formatRupees(amt10) },
    { label: '', count: '', amount: '' },
    { label: 'Others', count: '', amount: formatRupees(amtOthers) },
  ];

  const halfPageStyle = {
    width: '9.6in',
    height: '3.55in',
    backgroundColor: '#ffffff',
    color: '#0f172a',
    boxSizing: 'border-box',
    padding: '1.8mm 2.8mm',
    fontFamily: 'Arial, Helvetica, sans-serif',
    fontSize: '6pt',
    lineHeight: 1.15,
  };

  return createPortal(
    <div
      id={id}
      className="bg-white"
      style={{
        width: '29.7cm',
        height: '21cm',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        margin: 0,
        padding: 0,
        boxSizing: 'border-box',
        pageBreakInside: 'avoid',
        breakInside: 'avoid',
      }}
    >
      {/* ─── TOP HALF: FRONT (CUSTOMER COPY + BANK COPY) ─── */}
      <div style={{ ...halfPageStyle, display: 'flex', borderBottom: '0.8pt dashed #64748b' }}>
        {/* LEFT PANEL: CUSTOMER COPY (~35%) */}
        <div
          style={{
            width: '35%',
            paddingRight: '2.8mm',
            borderRight: '0.8pt dashed #64748b',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            boxSizing: 'border-box',
          }}
        >
          <div>


            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <HdfcLogo />
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: '6pt', fontWeight: 700 }}>Deposit Slip / जमा पर्ची</div>
                <div style={{ fontSize: '5pt', color: '#475569' }}>(Customer Copy / ग्राहक प्रति)</div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '1.2mm', marginTop: '0.7mm' }}>
              <span style={{ fontSize: '5.5pt', fontWeight: 600 }}>Date / तारीख</span>
              <DateBoxes selectedDate={selectedDate} />
            </div>

            <div style={{ marginTop: '0.9mm' }}>
              <div style={{ fontSize: '5.5pt', fontWeight: 600, marginBottom: '0.3mm' }}>Account Number / खाता संख्या</div>
              <DigitBoxes value={accountNumber} count={14} cellWidth="4mm" cellHeight="3.9mm" />
            </div>

            <div style={{ marginTop: '0.7mm' }}>
              <div style={{ fontSize: '5.2pt', color: '#334155', marginBottom: '0.3mm' }}>Credit Card Number / क्रेडिट कार्ड संख्या*</div>
              <DigitBoxes value="" count={16} cellWidth="3.4mm" cellHeight="3.3mm" />
            </div>

            <div style={{ marginTop: '1mm', display: 'flex', alignItems: 'baseline', gap: '1.5mm', borderBottom: '0.6pt solid #334155', paddingBottom: '0.4mm' }}>
              <span style={{ fontSize: '5.5pt', fontWeight: 600, whiteSpace: 'nowrap' }}>Name / नाम :</span>
              <span style={{ fontSize: '6.6pt', fontWeight: 700, color: '#000' }}>{accountHolderName}</span>
            </div>

            <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', marginTop: '1mm', fontSize: '5.5pt' }}>
              <thead>
                <tr style={{ backgroundColor: '#f8fafc' }}>
                  <th style={{ border: '1px solid #1e293b', padding: '0.4mm', textAlign: 'left', width: '48%' }}>
                    Cash/Cheque Details / रोकड़/चेकों का विवरण
                  </th>
                  <th style={{ border: '1px solid #1e293b', padding: '0.4mm', textAlign: 'center', width: '24%' }}>
                    Cheque No. / चेक नं.
                  </th>
                  <th style={{ border: '1px solid #1e293b', padding: '0.4mm 1.5mm', textAlign: 'right', width: '28%' }}>
                    Rupees / रुपये
                  </th>
                </tr>
              </thead>
              <tbody>
                {[0, 1, 2, 3, 4].map((rowIdx) => (
                  <tr key={rowIdx}>
                    <td style={{ border: '1px solid #1e293b', padding: '0.4mm 0.8mm', height: '3.2mm', fontWeight: rowIdx === 0 ? 700 : 400 }}>
                      {rowIdx === 0 ? 'Cash' : ''}
                    </td>
                    <td style={{ border: '1px solid #1e293b', padding: '0.4mm 0.8mm', height: '3.2mm' }} />
                    <td style={{ border: '1px solid #1e293b', padding: '0.4mm 1.5mm', height: '3.2mm', textAlign: 'right', fontFamily: 'monospace', fontWeight: rowIdx === 0 ? 700 : 400 }}>
                      {rowIdx === 0 ? totalFormatted : ''}
                    </td>
                  </tr>
                ))}
                <tr>
                  <td colSpan={2} style={{ border: '1px solid #1e293b', padding: '0.4mm 0.8mm', textAlign: 'right', fontWeight: 700 }}>
                    Total Rs. / कुल राशि
                  </td>
                  <td style={{ border: '1px solid #1e293b', padding: '0.4mm 1.5mm', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700 }}>
                    {totalFormatted}
                  </td>
                </tr>
              </tbody>
            </table>

            <div style={{ marginTop: '0.9mm', fontSize: '5.5pt', borderBottom: '0.6pt solid #334155', paddingBottom: '0.4mm', minHeight: '5.8mm' }}>
              <span style={{ fontWeight: 600 }}>Rupees (In Words) / रुपये (शब्दों में) : </span>
              <span style={{ fontWeight: 700, color: '#000' }}>{amountWords}</span>
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: '2.5mm', fontSize: '5pt' }}>
              <div style={{ borderTop: '0.6pt solid #334155', paddingTop: '0.4mm', width: '45%', textAlign: 'center' }}>
                Depositor&apos;s Signature / जमाकर्ता के हस्ताक्षर
              </div>
              <div style={{ borderTop: '0.6pt solid #334155', paddingTop: '0.4mm', width: '45%', textAlign: 'center' }}>
                Teller&apos;s Signature / टेलर के हस्ताक्षर
              </div>
            </div>

          </div>
        </div>

        {/* RIGHT PANEL: BANK COPY (~65%) */}
        <div
          style={{
            width: '65%',
            paddingLeft: '2.8mm',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            boxSizing: 'border-box',
          }}
        >
          <div>

            {/* Top Row: 4 blocks matching original PDF */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1.5mm' }}>
              {/* Block 1: Logo + Contact Boxes + PAN Boxes */}
              <div style={{ width: '28%' }}>
                <HdfcLogo />
                <div style={{ marginTop: '0.8mm' }}>
                  <div style={{ fontSize: '5.2pt', fontWeight: 600, marginBottom: '0.2mm' }}>Contact No./संपर्क नं.:</div>
                  <DigitBoxes value={contactNumber} count={10} cellWidth="3.3mm" cellHeight="3.3mm" fontSize="6.5pt" />
                </div>
                <div style={{ marginTop: '0.7mm' }}>
                  <div style={{ fontSize: '5pt', marginBottom: '0.2mm' }}>PAN No.*/पैन नं.*</div>
                  <DigitBoxes value="" count={10} cellWidth="3.3mm" cellHeight="3.2mm" />
                </div>
              </div>

              {/* Block 2: Deposit Type Checkboxes */}
              <div style={{ width: '17%', fontSize: '5pt', lineHeight: 1.35, paddingTop: '0.5mm' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.8mm', fontWeight: 700 }}>
                  <span style={{ display: 'inline-flex', width: '2.4mm', height: '2.4mm', border: '0.7pt solid #000', alignItems: 'center', justifyContent: 'center', fontSize: '5pt' }}>✓</span>
                  <span>Cash / रोकड़</span>
                </div>
                <div>☐ Local Cheque / स्थानीय चेक</div>
                <div>☐ Outstation Cheque / बाहरी चेक</div>
                <div>☐ Credit Card Payment / क्रेडिट कार्ड भुगतान</div>
              </div>

              {/* Block 3: For NRO Account */}
              <div style={{ width: '18%', fontSize: '4.6pt', lineHeight: 1.3, paddingTop: '0.5mm', borderLeft: '0.5pt solid #cbd5e1', paddingLeft: '1.2mm' }}>
                <div style={{ fontWeight: 700 }}>For NRO Account / एन.आर.ओ. खाते के लिए</div>
                <div>☐ Dividend / Interest Warrant / लाभांश / ब्याज अधिपत्र</div>
                <div>☐ Rent / Pension / Sale Proceeds of Assets / किराया / पेंशन / संपत्ति की बिक्री से आय</div>
              </div>

              {/* Block 4: Bank Copy Title + Date + Account No + Credit Card */}
              <div style={{ width: '37%' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '5.5pt', fontWeight: 600 }}>Date / तारीख</span>
                  <DateBoxes selectedDate={selectedDate} />
                  <div style={{ textAlign: 'right', fontSize: '5.5pt', fontWeight: 700 }}>
                    Deposit Slip / जमा पर्ची
                    <span style={{ display: 'block', fontSize: '4.6pt', fontWeight: 400 }}>(Bank Copy / बैंक प्रति)</span>
                  </div>
                </div>
                <div style={{ marginTop: '0.7mm' }}>
                  <div style={{ fontSize: '5.2pt', fontWeight: 600, marginBottom: '0.2mm' }}>Account Number / खाता संख्या</div>
                  <DigitBoxes value={accountNumber} count={14} cellWidth="3.3mm" cellHeight="3.5mm" fontSize="6.5pt" />
                </div>
                <div style={{ marginTop: '0.5mm' }}>
                  <div style={{ fontSize: '4.8pt', color: '#334158', marginBottom: '0.2mm' }}>Credit Card Number / क्रेडिट कार्ड संख्या*</div>
                  <DigitBoxes value="" count={16} cellWidth="2.9mm" cellHeight="3mm" />
                </div>
              </div>
            </div>

            <div style={{ marginTop: '0.9mm', display: 'flex', alignItems: 'baseline', gap: '1.5mm', borderBottom: '0.6pt solid #334155', paddingBottom: '0.3mm' }}>
              <span style={{ fontSize: '5.5pt', fontWeight: 600, whiteSpace: 'nowrap' }}>Name / नाम :</span>
              <span style={{ fontSize: '6.6pt', fontWeight: 700, color: '#000' }}>{accountHolderName}</span>
            </div>

            {/* Middle Split: Vertical Cheque Label + Cheque Table (left) + Cash Denomination Table + Vertical Cash Label (right) */}
            <div style={{ display: 'flex', gap: '1.5mm', marginTop: '0.9mm', alignItems: 'stretch' }}>
              {/* Vertical label: Cheque Details */}
              <div
                style={{
                  writingMode: 'vertical-rl',
                  transform: 'rotate(180deg)',
                  fontSize: '4.8pt',
                  fontWeight: 700,
                  color: '#334155',
                  textAlign: 'center',
                  borderLeft: '0.5pt solid #94a3b8',
                  paddingLeft: '0.5mm',
                }}
              >
                Cheque Details / चेक विवरण
              </div>

              <div style={{ width: '49%', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', boxSizing: 'border-box' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: '5.2pt' }}>
                  <thead>
                    <tr style={{ backgroundColor: '#f8fafc' }}>
                      <th style={{ border: '1px solid #1e293b', padding: '0.4mm', textAlign: 'left', width: '50%' }}>
                        Bank &amp; Branch / बैंक एवं शाखा
                      </th>
                      <th style={{ border: '1px solid #1e293b', padding: '0.4mm', textAlign: 'center', width: '25%' }}>
                        City / शहर
                      </th>
                      <th style={{ border: '1px solid #1e293b', padding: '0.4mm', textAlign: 'center', width: '25%' }}>
                        Cheque No. / चेक नं.
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {[0, 1, 2, 3].map((idx) => (
                      <tr key={idx}>
                        <td style={{ border: '1px solid #1e293b', height: '3.3mm' }} />
                        <td style={{ border: '1px solid #1e293b', height: '3.3mm' }} />
                        <td style={{ border: '1px solid #1e293b', height: '3.3mm' }} />
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div style={{ marginTop: '0.9mm', fontSize: '5.5pt', borderBottom: '0.6pt solid #334155', paddingBottom: '0.4mm', minHeight: '5.8mm' }}>
                  <span style={{ fontWeight: 600 }}>Rupees (In Words) / रुपये (शब्दों में) : </span>
                  <span style={{ fontWeight: 700, color: '#000' }}>{amountWords}</span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: '3mm', fontSize: '5pt' }}>
                  <div style={{ borderTop: '0.6pt solid #334155', paddingTop: '0.4mm', width: '45%', textAlign: 'center' }}>
                    Depositor&apos;s Signature / जमाकर्ता के हस्ताक्षर
                  </div>
                  <div style={{ borderTop: '0.6pt solid #334155', paddingTop: '0.4mm', width: '45%', textAlign: 'center' }}>
                    Teller&apos;s Signature / टेलर के हस्ताक्षर
                  </div>
                </div>
              </div>

              <div style={{ width: '44%', boxSizing: 'border-box' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: '5.4pt', boxSizing: 'border-box' }}>
                  <colgroup>
                    <col style={{ width: '26%' }} />
                    <col style={{ width: '20%' }} />
                    <col style={{ width: '54%' }} />
                  </colgroup>
                  <thead>
                    <tr style={{ backgroundColor: '#f8fafc' }}>
                      <th colSpan={2} style={{ border: '1px solid #1e293b', padding: '0.4mm', textAlign: 'center', width: '46%' }}>
                        Denomination / मूल्य वर्ग
                      </th>
                      <th style={{ border: '1px solid #1e293b', padding: '0.4mm 2mm', textAlign: 'right', width: '54%' }}>
                        Rupees / रुपये
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {denomRows.map((row, idx) => (
                      <tr key={idx}>
                        <td style={{ border: '1px solid #1e293b', padding: '0.25mm 0.8mm', height: '2.8mm', fontWeight: 600, width: '26%', textAlign: 'center' }}>
                          {row.label}
                        </td>
                        <td style={{ border: '1px solid #1e293b', padding: '0.25mm 0.5mm', height: '2.8mm', textAlign: 'center', fontFamily: 'monospace', fontWeight: 700, width: '20%' }}>
                          {row.count}
                        </td>
                        <td style={{ border: '1px solid #1e293b', padding: '0.25mm 2mm', height: '2.8mm', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, width: '54%', whiteSpace: 'nowrap' }}>
                          {row.amount}
                        </td>
                      </tr>
                    ))}
                    <tr>
                      <td colSpan={2} style={{ border: '1px solid #1e293b', padding: '0.35mm 0.6mm', fontWeight: 700, textAlign: 'center', lineHeight: 1.1 }}>
                        Total Rupees<br />कुल राशि :
                      </td>
                      <td style={{ border: '1px solid #1e293b', padding: '0.4mm 2mm', textAlign: 'right', fontFamily: 'monospace', fontWeight: 700, whiteSpace: 'nowrap' }}>
                        {totalFormatted}
                      </td>
                    </tr>
                  </tbody>
                </table>
                <div style={{ fontSize: '4.4pt', color: '#334155', marginTop: '0.3mm', textAlign: 'center', lineHeight: 1.2 }}>
                  <div>*For Cash Deposits greater Than Rs.49,999/- mention PAN No.</div>
                  <div>*रु. 49,999/- से अधिक नकद जमा करने के लिए पैन नं. का उल्लेख करें</div>
                </div>
              </div>

              {/* Vertical label: Cash Details */}
              <div
                style={{
                  writingMode: 'vertical-rl',
                  fontSize: '4.8pt',
                  fontWeight: 700,
                  color: '#334155',
                  textAlign: 'center',
                }}
              >
                Cash Details / नकद विवरण
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* ─── BOTTOM HALF: BACK (CONDITIONS & INSTRUCTIONS) ON THE SAME PAGE ─── */}
      <div style={{ ...halfPageStyle, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', gap: '3mm', fontSize: '4.9pt', lineHeight: 1.22, alignItems: 'stretch' }}>
          <div style={{ width: '49%' }}>
            <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '6pt', marginBottom: '0.6mm' }}>CONDITIONS</div>
            <ol style={{ paddingLeft: '3mm', margin: 0 }}>
              <li>Items deposited are subject to subsequent verification and scrutiny for any discrepancies which will be notified to the account holder.</li>
              <li>This pay-in-slip is only record of deposits over the counter and does not purport to be a credit advice. Credits will be reflected in the statement of account.</li>
              <li>Items drawn on other bank/branches in the city will be sent for clearing as per clearing house rules/directives.</li>
              <li>Items payable outside city of deposit will be sent for collection and proceeds credited on realisation.</li>
              <li>The Bank acts only as the account holder&apos;s collecting agent and assumes no responsibility for the realisation of the items.</li>
              <li>PAN Number must be mentioned in the space provided for all Cash deposits greater than Rs.49,999/-.</li>
              <li>For NRO Accounts: Please provide proof of eligibility of funds for cash/cheque being deposited in the NRO Account.</li>
              <li>Collection of Foreign Currency Cheques/DD/postal Order: Subject to clearing rules of respective Payee country.</li>
            </ol>
            <div style={{ marginTop: '0.8mm', fontWeight: 700 }}>Instruction</div>
            <div>• Please quote your Account Number/Credit Card Number on reverse of the cheque • Use separate slips for cash/transfer cheques/local &amp; outstation cheques • Ensure name matches account title.</div>

            <div style={{ border: '0.6pt solid #334155', padding: '1mm 1.5mm', fontSize: '4.9pt', lineHeight: 1.28, width: '100%', boxSizing: 'border-box', marginTop: '1mm' }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '1mm' }}>
                <span>Purpose:</span>
                <span style={{ flex: 1, borderBottom: '0.5pt solid #64748b', height: '2.1mm' }} />
              </div>
              <div style={{ marginTop: '0.4mm' }}>
                I confirm that the cash deposit is not towards payment for job offers, claiming lottery winnings / awards / gift / inheritance.
              </div>
              <div style={{ display: 'flex', gap: '2mm', marginTop: '1.6mm' }}>
                <div style={{ flex: 1, display: 'flex', alignItems: 'baseline', gap: '0.8mm' }}>
                  <span style={{ whiteSpace: 'nowrap' }}>Signature of Depositor:</span>
                  <span style={{ flex: 1, borderBottom: '0.5pt solid #64748b', height: '2.1mm' }} />
                </div>
                <div style={{ flex: 1, display: 'flex', alignItems: 'baseline', gap: '0.8mm' }}>
                  <span style={{ whiteSpace: 'nowrap' }}>Name of Depositor:</span>
                  <span style={{ flex: 1, borderBottom: '0.5pt solid #64748b', height: '2.1mm' }} />
                </div>
              </div>
              <div style={{ display: 'flex', gap: '2mm', marginTop: '1mm' }}>
                <div style={{ flex: 1, display: 'flex', alignItems: 'baseline', gap: '0.8mm' }}>
                  <span style={{ whiteSpace: 'nowrap' }}>Relationship with A/c Holder:</span>
                  <span style={{ flex: 1, borderBottom: '0.5pt solid #64748b', height: '2.1mm' }} />
                </div>
                <div style={{ flex: 1, display: 'flex', alignItems: 'baseline', gap: '0.8mm' }}>
                  <span style={{ whiteSpace: 'nowrap' }}>Contact No.:</span>
                  <span style={{ flex: 1, borderBottom: '0.5pt solid #64748b', height: '2.1mm' }} />
                </div>
              </div>
            </div>
          </div>

          {/* Center fold code matching PDF */}
          <div
            style={{
              writingMode: 'vertical-rl',
              transform: 'rotate(180deg)',
              fontSize: '4.2pt',
              color: '#475569',
              textAlign: 'center',
              borderLeft: '0.8pt dashed #64748b',
              paddingLeft: '1mm',
            }}
          >
          </div>

          <div style={{ width: '49%' }}>
            <div style={{ textAlign: 'center', fontWeight: 700, fontSize: '6pt', marginBottom: '0.6mm' }}>शर्तें</div>
            <ol style={{ paddingLeft: '3mm', margin: 0 }}>
              <li>जमा वस्तुएँ बाद के सत्यापन और जाँच के अधीन हैं। किसी भी विसंगति की सूचना खाताधारक को दी जाएगी।</li>
              <li>यह पे-इन-स्लिप केवल काउंटर पर जमा का रिकॉर्ड है, क्रेडिट सलाह नहीं है।</li>
              <li>शहर के अन्य बैंकों के चेक क्लियरिंग हाउस के नियमों के अनुसार भेजे जाएंगे।</li>
              <li>बाहरी चेक संग्रहण हेतु भेजे जाएंगे और वसूली पर खाते में जमा होंगे।</li>
              <li>बैंक केवल संग्रहण एजेंट के रूप में कार्य करता है।</li>
              <li>₹49,999/- से अधिक नकद जमा के लिए पैन नंबर लिखना अनिवार्य है।</li>
              <li>एन.आर.ओ. खातों के लिए पात्रता प्रमाण संलग्न करें।</li>
              <li>विदेशी मुद्रा चेक/डीडी संबंधित देश के क्लियरिंग नियमों के अधीन हैं।</li>
            </ol>
            <div style={{ marginTop: '0.8mm', fontWeight: 700 }}>निर्देश</div>
            <div>• कृपया चेक के पीछे अपना खाता/क्रेडिट कार्ड नंबर लिखें • नकद एवं चेकों के लिए अलग पर्ची का उपयोग करें • सुनिश्चित करें कि चेक पर लिखा नाम खाता शीर्षक से मेल खाता हो।</div>
          </div>
        </div>

      </div>
    </div>,
    portalEl
  );
}
