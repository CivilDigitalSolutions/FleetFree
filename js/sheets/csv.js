// CSV, for organisations whose sheet lives in something other than Excel.

/** RFC 4180, with a byte-order mark dropped and any line ending accepted. */
export function parseCsv(text, { maxRows = 100_000, maxCols = 2_000 } = {}) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  const endRow = () => {
    row.push(field);
    if (row.length > maxCols) throw new Error(`A sheet can have at most ${maxCols} columns`);
    rows.push(row);
    if (rows.length > maxRows) throw new Error(`A sheet can have at most ${maxRows} rows`);
    row = [];
    field = '';
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      endRow();
    } else field += ch;
  }
  if (field !== '' || row.length) endRow();
  return rows.map((r) => r.map((v) => unguard(v.trim()) || null));
}

// A cell that starts with one of these is a formula to Excel, LibreOffice and
// Google Sheets, even in a CSV file. An export prefixes it with an apostrophe,
// which every spreadsheet shows as plain text.
const FORMULA_START = /^[=+\-@\t\r]/;

const guard = (s) => (FORMULA_START.test(s) ? `'${s}` : s);
const unguard = (s) => (s.length > 1 && s[0] === "'" && FORMULA_START.test(s.slice(1)) ? s.slice(1) : s);

function field(v) {
  if (v == null) return '';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = guard(String(v));
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A CSV document, with a byte-order mark so Excel reads it as UTF-8. */
export function writeCsv(rows) {
  return `﻿${rows.map((r) => (r || []).map(field).join(',')).join('\r\n')}\r\n`;
}
