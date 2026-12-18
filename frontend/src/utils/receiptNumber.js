const RECEIPT_NUMBER_REGEX = /^[A-Za-z0-9/_-]+$/;
const TRAILING_DIGITS_REGEX = /^(.*?)(\d+)$/;
export const MAX_RECEIPT_LENGTH = 30;

export function validateReceiptNumber(raw) {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) {
    return { cleaned: '', error: 'Receipt number is required.' };
  }
  if (cleaned.length > MAX_RECEIPT_LENGTH) {
    return { cleaned, error: `Receipt number must be at most ${MAX_RECEIPT_LENGTH} characters.` };
  }
  if (!RECEIPT_NUMBER_REGEX.test(cleaned)) {
    return {
      cleaned,
      error: 'Only letters, digits, hyphen (-), slash (/), and underscore (_) are allowed (no spaces).',
    };
  }
  return { cleaned, error: null };
}

export function getNextReceiptNumber(lastUsed) {
  const cleaned = String(lastUsed ?? '').trim();
  if (!cleaned) return '';
  const match = cleaned.match(TRAILING_DIGITS_REGEX);
  if (!match) return '';
  const [, prefix, digits] = match;
  const nextNum = parseInt(digits, 10) + 1;
  const padded = String(nextNum).padStart(digits.length, '0');
  const candidate = `${prefix}${padded}`;
  if (candidate.length > MAX_RECEIPT_LENGTH) return '';
  return candidate;
}
