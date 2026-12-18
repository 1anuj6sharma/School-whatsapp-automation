export function normalizeMentorOptions(names = []) {
  const map = new Map();
  for (const raw of names) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!map.has(key)) {
      map.set(key, trimmed);
    }
  }
  return Array.from(map.values()).sort((a, b) =>
    a.localeCompare(b, 'en', { sensitivity: 'base' })
  );
}

export function normalizeModeValue(mode) {
  const val = String(mode ?? '').trim().toLowerCase();
  if (!val || val === 'all') return '';
  if (val.includes('online') || val.includes('upi') || val.includes('bank')) return 'online';
  if (val.includes('cash')) return 'cash';
  return val;
}

export function toIstDateKey(value) {
  if (!value) return '';
  const s = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(s) && !/[Zz]|[+-]\d{2}:?\d{2}$/.test(s) ? `${s.replace(' ', 'T')}Z` : s);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export function validateDateRange(dateFrom, dateTo) {
  if (dateFrom && dateTo && dateFrom > dateTo) {
    return 'From date must not be after To date';
  }
  return '';
}

export function filterMentorPayments(rows = [], filters = {}) {
  const searchTerm = String(filters.search ?? '').trim().toLowerCase();
  const mentorKey = String(filters.mentorName ?? '').trim().toLowerCase();
  const modeKey = normalizeModeValue(filters.paymentMode);
  const dateFrom = String(filters.dateFrom ?? '').trim();
  const dateTo = String(filters.dateTo ?? '').trim();

  return rows.filter((row) => {
    if (searchTerm) {
      const hay = [
        row.mentor_name,
        row.mobile_number,
        row.receipt_number,
        row.note,
        row.reference_number,
      ]
        .map((v) => String(v ?? '').toLowerCase())
        .join(' ');
      if (!hay.includes(searchTerm)) return false;
    }

    if (mentorKey) {
      const rowMentor = String(row.mentor_name ?? '').trim().toLowerCase();
      if (rowMentor !== mentorKey) return false;
    }

    if (modeKey) {
      if (normalizeModeValue(row.payment_mode) !== modeKey) return false;
    }

    if (dateFrom || dateTo) {
      const rowDate = toIstDateKey(row.payment_date || row.created_at);
      if (!rowDate) return false;
      if (dateFrom && rowDate < dateFrom) return false;
      if (dateTo && rowDate > dateTo) return false;
    }

    return true;
  });
}
