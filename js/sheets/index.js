// What an imported file holds, whatever it is, and how to read its cells.

import { readXlsx, SheetError } from './xlsx.js';
import { parseCsv } from './csv.js';
import { isoDate } from '../core/dates.js';

export { SheetError } from './xlsx.js';
export { writeXlsx } from './xlsx.js';
export { writeCsv } from './csv.js';

const u32le = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const u32be = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;

/**
 * The sheets in a file: an .xlsx workbook, or a CSV file as a single sheet.
 * Decided by the bytes, not the name, so a renamed file is read for what it is.
 * @param {Uint8Array} buf
 */
export async function readWorkbook(buf) {
  if (!(buf instanceof Uint8Array) || !buf.length) throw new SheetError('The file is empty');
  if (buf.length >= 4 && (u32le(buf, 0) === 0x04034b50 || u32le(buf, 0) === 0x06054b50)) {
    return readXlsx(buf);
  }
  if (buf.length >= 8 && u32be(buf, 0) === 0xd0cf11e0) {
    throw new SheetError('This is an old-style .xls file. Save it as .xlsx or .csv and try again');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: false }).decode(buf).replace(/^\uFEFF/, '');
  } catch {
    throw new SheetError('This file is not a spreadsheet. Choose an .xlsx or .csv file');
  }
  // eslint-disable-next-line no-control-regex
  if (text.includes('\u0000') || /[\u0001-\u0008\u000e-\u001f]/.test(text.slice(0, 4096))) {
    throw new SheetError('This file is not a spreadsheet. Choose an .xlsx or .csv file');
  }
  try {
    return [{ name: 'CSV', rows: parseCsv(text) }];
  } catch (e) {
    throw new SheetError(e.message);
  }
}

/** The sheet with one of these names, or the first. */
export function pickSheet(sheets, names) {
  const wanted = names.map((n) => n.toLowerCase());
  return sheets.find((s) => wanted.includes(String(s.name).trim().toLowerCase())) || sheets[0];
}

// ── Cell values ────────────────────────────────────────────────────────────

/** A cell as trimmed text; '' when empty. */
export const text = (v) => (v == null ? '' : String(v).trim());

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const month = (s) => MONTHS[String(s).slice(0, 3).toLowerCase()];

function ymd(y, m, d) {
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return isoDate(dt);
}

/**
 * A cell as an ISO date, or null if it is not one. Accepts what people type in
 * a British organisation's sheet: 2026-12-15, 15/12/2026, 15.12.26,
 * 15 Dec 2026, Tue 15 Dec 2026, Dec 15 2026; and an Excel day number when
 * `serial` is set (a date cell with its format lost).
 */
export function dateCell(v, { serial = false } = {}) {
  if (v == null) return null;
  if (typeof v === 'number') {
    if (serial && v > 20000 && v < 80000) {
      return isoDate(new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 864e5));
    }
    return null;
  }
  const s = String(v).trim().replace(/^(mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/i, '');
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ].*)?$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (m) return ymd(+m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s/-]+([a-z]{3,9})\.?[\s/,-]*(\d{2}|\d{4})$/i);
  if (m && month(m[2])) return ymd(+m[3], month(m[2]), +m[1]);
  m = s.match(/^([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{2}|\d{4})$/i);
  if (m && month(m[1])) return ymd(+m[3], month(m[1]), +m[2]);
  return null;
}

/** A yes/no cell: true, false, or undefined when blank or unrecognised. */
export function yesNo(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v === 1 ? true : v === 0 ? false : undefined;
  const s = text(v).toLowerCase();
  if (['y', 'yes', 'true', '1', 'x', '✓'].includes(s)) return true;
  if (['n', 'no', 'false', '0'].includes(s)) return false;
  return undefined;
}

/**
 * Find the header row in the first rows of a sheet: the first row in which
 * `isHeader` recognises a cell. Returns the row index and, for each wanted
 * column, its index (absent if the sheet does not have it).
 */
export function findColumns(rows, columns, { required = [], scan = 20 } = {}) {
  for (let r = 0; r < Math.min(rows.length, scan); r++) {
    const row = rows[r] || [];
    const found = {};
    row.forEach((v, i) => {
      const h = text(v).toLowerCase().replace(/[._:]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!h) return;
      for (const [key, re] of Object.entries(columns)) {
        if (!(key in found) && re.test(h)) {
          found[key] = i;
          break;
        }
      }
    });
    if (required.every((k) => k in found)) return { headerRow: r, cols: found };
  }
  return null;
}
