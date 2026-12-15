/**
 * Multi-Year Academic Year Utility
 * Supports dynamic rolling years as well as extensive past and future calendar years.
 */

export const generateAcademicYears = () => {
  const currentYear = new Date().getFullYear();
  const start = Math.min(2023, currentYear - 2);
  const end = Math.max(2035, currentYear + 8);
  const list = [];
  for (let y = start; y <= end; y++) {
    list.push(`${y}-${y + 1}`);
  }
  return list;
};

export const getLocalDateString = (d = new Date()) => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

export const getCurrentAcademicYear = (d = new Date()) => {
  // Indian Academic Year: April (month 3) through March (month 2)
  const y = d.getFullYear();
  const startYear = d.getMonth() >= 3 ? y : y - 1;
  return `${startYear}-${startYear + 1}`;
};

export const ACADEMIC_YEARS = generateAcademicYears();
export const DEFAULT_ACADEMIC_YEAR = getCurrentAcademicYear();

export const ANNUAL_DISCOUNT_WINDOW_START = { month: 4, day: 1 }; // 1 April
export const ANNUAL_DISCOUNT_WINDOW_END = { month: 5, day: 9 };   // 9 May (inclusive)

function getIstDateParts(d = new Date()) {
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
