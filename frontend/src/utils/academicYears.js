/**
 * Multi-Year Academic Year Utility
 * Supports dynamic rolling years as well as extensive past and future calendar years.
 */

export const SESSION_MIN_START_YEAR = 2020;

export function getIstDateParts(d = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
  };
}

export const sessionFromStartYear = (startYear) => {
  const y = Number(startYear);
  if (!Number.isInteger(y) || y < 1900 || y > 9998) return null;
  return `${y}-${y + 1}`;
};

export const parseSession = (value) => {
  const m = String(value || '').trim().match(/^(\d{4})-(\d{4})$/);
  if (!m) return null;
  const startYear = Number(m[1]);
  const endYear = Number(m[2]);
  if (endYear !== startYear + 1) return null;
  return { startYear, endYear, label: `${startYear}-${endYear}` };
};

export const getCurrentSession = (now = new Date()) => {
  // Indian Academic Session YYYY-(YYYY+1): 1 April YYYY 00:00 IST through 31 March YYYY+1 23:59:59 IST
  const { year, month } = getIstDateParts(now);
  const startYear = month >= 4 ? year : year - 1;
  return `${startYear}-${startYear + 1}`;
};

export const getMaxSessionStartYear = (now = new Date()) => {
  const cur = parseSession(getCurrentSession(now));
  return (cur ? cur.startYear : 2026) + 10;
};

export const isValidSession = (value, now = new Date()) => {
  const parsed = parseSession(value);
  if (!parsed) return false;
  return parsed.startYear >= SESSION_MIN_START_YEAR && parsed.startYear <= getMaxSessionStartYear(now);
};

export const getSessionRange = (session) => {
  const parsed = parseSession(session);
  if (!parsed) return null;
  return {
    startYear: parsed.startYear,
    endYear: parsed.endYear,
    startLabel: `1 Apr ${parsed.startYear}`,
    endLabel: `31 Mar ${parsed.endYear}`,
    rangeText: `1 Apr ${parsed.startYear} - 31 Mar ${parsed.endYear}`,
  };
};

export const generateAcademicYears = () => {
  const currentYear = getIstDateParts(new Date()).year;
  const start = Math.min(2023, currentYear - 2);
  const end = Math.max(2035, currentYear + 8);
  const list = [];
  for (let y = start; y <= end; y++) {
    list.push(`${y}-${y + 1}`);
  }
  return list;
};

export const getLocalDateString = (d = new Date()) => {
  const { year, month, day } = getIstDateParts(d);
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

export const getCurrentAcademicYear = (d = new Date()) => getCurrentSession(d);

export const ACADEMIC_YEARS = generateAcademicYears();
export const DEFAULT_ACADEMIC_YEAR = getCurrentSession();

export const ANNUAL_DISCOUNT_WINDOW_START = { month: 4, day: 1 }; // 1 April
export const ANNUAL_DISCOUNT_WINDOW_END = { month: 5, day: 9 };   // 9 May (inclusive)

export const isAnnualDiscountOpen = (session, today = new Date()) => {
  const startYear = parseInt(String(session || '').slice(0, 4), 10);
  if (Number.isNaN(startYear)) return false;
  const { year, month, day } = getIstDateParts(today);
  if (year !== startYear) return false;
  const mmdd = month * 100 + day;
  const startMmdd = ANNUAL_DISCOUNT_WINDOW_START.month * 100 + ANNUAL_DISCOUNT_WINDOW_START.day;
  const endMmdd = ANNUAL_DISCOUNT_WINDOW_END.month * 100 + ANNUAL_DISCOUNT_WINDOW_END.day;
  return mmdd >= startMmdd && mmdd <= endMmdd;
};

export const getAnnualDiscountWindowMessage = (session, today = new Date()) => {
  const startYear = parseInt(String(session || '').slice(0, 4), 10);
  if (Number.isNaN(startYear)) return 'Available 1 Apr – 9 May';
  if (isAnnualDiscountOpen(session, today)) {
    return `Open until 9 May ${startYear}`;
  }
  const { year, month, day } = getIstDateParts(today);
  if (year < startYear || (year === startYear && month * 100 + day < 401)) {
    return `Opens on 1 Apr ${startYear} (1 Apr – 9 May ${startYear})`;
  }
  return `Closed for ${session} (was open 1 Apr – 9 May ${startYear})`;
};

const SHORT_MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

export const formatIST = (value) => {
  if (!value) return '';
  let date = null;

  if (value instanceof Date) {
    date = value;
  } else if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return '';

    // Match backend UTC strftime("%d-%b-%Y %I:%M %p"), e.g. "17-Dec-2026 11:37 AM"
    const dmyMatch = s.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (dmyMatch) {
      const day = Number(dmyMatch[1]);
      const monthIdx = SHORT_MONTHS[dmyMatch[2].toLowerCase()];
      const year = Number(dmyMatch[3]);
      let hour = Number(dmyMatch[4]);
      const minute = Number(dmyMatch[5]);
      const meridiem = dmyMatch[6].toUpperCase();
      if (monthIdx !== undefined) {
        if (meridiem === 'PM' && hour < 12) hour += 12;
        if (meridiem === 'AM' && hour === 12) hour = 0;
        date = new Date(Date.UTC(year, monthIdx, day, hour, minute, 0));
      }
    } else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(s)) {
      // Timezone-less ISO string -> treat as UTC
      date = new Date(`${s.replace(' ', 'T')}Z`);
    } else {
      // ISO with Z or explicit offset
      date = new Date(s);
    }
  }

  if (!date || Number.isNaN(date.getTime())) return '';

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.day}-${map.month}-${map.year} ${map.hour}:${map.minute} ${String(map.dayPeriod || '').toUpperCase()}`;
};
