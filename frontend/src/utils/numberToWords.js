const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen',
];

const TENS = [
  '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety',
];

function twoDigitsToWords(n) {
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return `${TENS[t]}${o ? ` ${ONES[o]}` : ''}`;
}

function threeDigitsToWords(n) {
  const h = Math.floor(n / 100);
  const rem = n % 100;
  if (!h) return twoDigitsToWords(rem);
  return `${ONES[h]} Hundred${rem ? ` ${twoDigitsToWords(rem)}` : ''}`;
}

function integerToIndianWords(num) {
  if (num === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(num / 10000000);
  num %= 10000000;
  const lakh = Math.floor(num / 100000);
  num %= 100000;
  const thousand = Math.floor(num / 1000);
  num %= 1000;

  if (crore > 0) parts.push(`${integerToIndianWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (num > 0) parts.push(threeDigitsToWords(num));

  return parts.join(' ').trim();
}

/**
 * Convert a numeric INR amount into Indian Rupees in words.
 * Example: 7000 -> "Rupees Seven Thousand Only"
 */
export function numberToIndianRupeesWords(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n <= 0) return 'Rupees Zero Only';
  const whole = Math.floor(n);
  const paise = Math.round((n - whole) * 100);
  const rupeePart = `Rupees ${integerToIndianWords(whole)}`;
  if (paise > 0) {
    return `${rupeePart} and ${twoDigitsToWords(paise)} Paise Only`;
  }
  return `${rupeePart} Only`;
}
