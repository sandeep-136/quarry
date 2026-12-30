/* Results to CSV, safe to open in a spreadsheet.

   A cell that starts with =, +, - or @ is treated as a formula by Excel and Sheets, and
   country names or capitals are free text that comes from outside this page, so a value
   like "=cmd" must not become a formula. The fix is the usual one: prefix those cells
   with a single quote, then quote anything that needs quoting. */

const DANGEROUS = /^[=+\-@\t\r]/;

export function csvCell(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (DANGEROUS.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsv(columns, rows) {
  const lines = [columns.map(csvCell).join(',')];
  for (const row of rows) lines.push(row.map(csvCell).join(','));
  return lines.join('\r\n');
}
