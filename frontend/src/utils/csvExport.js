/**
 * Escapes a single cell value for RFC 4180 CSV output.
 */
export function escapeCsvCell(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Generates and downloads a UTF-8 BOM CSV file in the browser.
 */
export function downloadCsv(headers, rows, filename) {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const dataLines = rows.map((row) => row.map(escapeCsvCell).join(','));
  const csvContent = '\uFEFF' + [headerLine, ...dataLines].join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * Separates combined class + section strings (e.g. "Class 5 (A)" or "Class 5 - A")
 * into distinct { className, section } values, preferring explicit fields when present.
 */
export function splitClassAndSection(row) {
  if (row?.fee_class_name !== undefined || row?.section !== undefined) {
    return {
      className: row.fee_class_name ?? row.class_name ?? '',
      section: row.section ?? '',
    };
  }
  const raw = String(row?.class_name || '').trim();
  if (!raw) return { className: '', section: '' };

  const parenMatch = raw.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (parenMatch) {
    return { className: parenMatch[1].trim(), section: parenMatch[2].trim() };
  }

  const dashIdx = raw.lastIndexOf(' - ');
  if (dashIdx !== -1) {
    return {
      className: raw.slice(0, dashIdx).trim(),
      section: raw.slice(dashIdx + 3).trim(),
    };
  }

  return { className: raw, section: '' };
}
