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
