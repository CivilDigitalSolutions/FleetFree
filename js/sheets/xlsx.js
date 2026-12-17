// Reading and writing .xlsx workbooks without a spreadsheet library.
//
// The libraries that do this in full are large and bring their own security
// advisories,
// and the plan, vehicle and item sheets need very little of the format: cell
// values, sheet names and which numbers are dates. That much is a few hundred
// lines, on top of the hardened ZIP and XML readers next to this file.
//
// Written workbooks hold values only. Text goes in as inline strings, never as
// formulas, so nothing in an export is ever evaluated when it is opened.

import { readZip, readText, writeZip, ZipError } from './zip.js';
import { parseXml, kids, kid, find, escapeXml, XmlError } from './xml.js';
import { isoDate } from '../core/dates.js';

export class SheetError extends Error {}

const MAX_ROWS = 100_000;
const MAX_COLS = 2_000;
const MAX_CELLS = 2_000_000;

// ── Cell references ────────────────────────────────────────────────────────

export function columnName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

function columnIndex(ref) {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

// ── Dates ──────────────────────────────────────────────────────────────────

// Excel's built-in number formats that are dates or times.
const DATE_FORMAT_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function isDateFormat(code) {
  // Drop quoted text, escaped characters and colour/condition brackets, then
  // look for a day, month or year token.
  const bare = code.replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[[^\]]*\]/g, '');
  return /[dmy]/i.test(bare) && !/^[#0.,%\s]*$/.test(bare);
}

/** An Excel serial day number as an ISO date (the time of day is dropped). */
export function serialToIso(serial, date1904 = false) {
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  return isoDate(new Date(epoch + Math.floor(serial) * 864e5));
}

// ── Reading ────────────────────────────────────────────────────────────────

const readPart = (zip, name) => readText(zip, name);

function resolveTarget(target) {
  // Targets are relative to xl/, or absolute from the package root.
  const t = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  const parts = [];
  for (const p of t.split('/')) {
    if (p === '..') parts.pop();
    else if (p && p !== '.') parts.push(p);
  }
  return parts.join('/');
}

async function sharedStrings(zip) {
  if (!zip.has('xl/sharedStrings.xml')) return [];
  const doc = parseXml(await readPart(zip, 'xl/sharedStrings.xml'), { keepText: (n) => n === 't' });
  const sst = kid(doc, 'sst');
  // Rich text keeps its words in runs; phonetic guides (rPh) are not part of
  // the value.
  return kids(sst, 'si').map((si) =>
    kids(si, 't').map((t) => t.text).join('') + kids(si, 'r').map((r) => kids(r, 't').map((t) => t.text).join('')).join(''));
}

async function dateStyles(zip) {
  const dates = new Set();
  if (!zip.has('xl/styles.xml')) return dates;
  const doc = parseXml(await readPart(zip, 'xl/styles.xml'), { keepText: () => false });
  const ss = kid(doc, 'styleSheet');
  const custom = new Map(kids(kid(ss, 'numFmts'), 'numFmt').map((f) => [Number(f.attrs.numFmtId), f.attrs.formatCode || '']));
  kids(kid(ss, 'cellXfs'), 'xf').forEach((xf, i) => {
    const id = Number(xf.attrs.numFmtId || 0);
    if (DATE_FORMAT_IDS.has(id) || (custom.has(id) && isDateFormat(custom.get(id)))) dates.add(i);
  });
  return dates;
}

function cellText(c, strings) {
  const t = c.attrs.t;
  const v = kid(c, 'v');
  if (t === 'inlineStr') {
    const is = kid(c, 'is');
    return kids(is, 't').map((x) => x.text).join('') + kids(is, 'r').map((r) => kids(r, 't').map((x) => x.text).join('')).join('');
  }
  if (!v) return null;
  if (t === 's') {
    const s = strings[Number(v.text)];
    return s ?? null;
  }
  return v.text;
}

function readSheetRows(xml, strings, dates, date1904) {
  const doc = parseXml(xml, { keepText: (n) => n === 'v' || n === 't' });
  const data = find(doc, 'sheetData');
  const rows = [];
  let cells = 0;
  let nextRow = 0;
  for (const r of kids(data, 'row')) {
    const ri = r.attrs.r ? Number(r.attrs.r) - 1 : nextRow;
    if (!Number.isInteger(ri) || ri < 0 || ri >= MAX_ROWS) throw new SheetError(`A sheet can have at most ${MAX_ROWS} rows`);
    nextRow = ri + 1;
    const row = [];
    let nextCol = 0;
    for (const c of kids(r, 'c')) {
      const ci = c.attrs.r ? columnIndex(c.attrs.r) : nextCol;
      if (ci < 0 || ci >= MAX_COLS) throw new SheetError(`A sheet can have at most ${MAX_COLS} columns`);
      nextCol = ci + 1;
      if (++cells > MAX_CELLS) throw new SheetError('The sheet has too many cells to import');
      const t = c.attrs.t;
      const raw = cellText(c, strings);
      let value = null;
      if (raw == null || raw === '') value = null;
      else if (t === 'e') value = null;
      else if (t === 'b') value = raw === '1';
      else if (t === 's' || t === 'str' || t === 'inlineStr') value = raw;
      else if (t === 'd') value = raw.slice(0, 10);
      else {
        const n = Number(raw);
        if (!Number.isFinite(n)) value = raw;
        else if (dates.has(Number(c.attrs.s || 0))) value = serialToIso(n, date1904);
        else value = n;
      }
      row[ci] = value;
    }
    rows[ri] = row;
  }
  for (let i = 0; i < rows.length; i++) {
    rows[i] = rows[i] || [];
    for (let j = 0; j < rows[i].length; j++) if (rows[i][j] === undefined) rows[i][j] = null;
  }
  return rows;
}

/**
 * Read every sheet of a workbook.
 * @returns {{ name: string, rows: (string|number|boolean|null)[][] }[]}
 * Cells formatted as dates come back as "YYYY-MM-DD" strings.
 */
export async function readXlsx(buf) {
  try {
    const zip = readZip(buf);
    if (!zip.has('xl/workbook.xml')) throw new SheetError('This file is not an Excel workbook');
    const wb = parseXml(await readPart(zip, 'xl/workbook.xml'), { keepText: () => false });
    const workbook = kid(wb, 'workbook');
    const pr = kid(workbook, 'workbookPr');
    const date1904 = pr?.attrs.date1904 === '1' || pr?.attrs.date1904 === 'true';

    const rels = new Map();
    if (zip.has('xl/_rels/workbook.xml.rels')) {
      const doc = parseXml(await readPart(zip, 'xl/_rels/workbook.xml.rels'), { keepText: () => false });
      for (const r of kids(kid(doc, 'Relationships'), 'Relationship')) rels.set(r.attrs.Id, r.attrs.Target);
    }
    const strings = await sharedStrings(zip);
    const dates = await dateStyles(zip);

    const out = [];
    const sheets = kids(kid(workbook, 'sheets'), 'sheet');
    for (const [i, s] of sheets.entries()) {
      const target = rels.get(s.attrs.id);
      const path = target ? resolveTarget(target) : `xl/worksheets/sheet${i + 1}.xml`;
      if (!zip.has(path)) continue; // a chart sheet, or a dangling reference
      out.push({ name: s.attrs.name || `Sheet${i + 1}`, rows: readSheetRows(await readPart(zip, path), strings, dates, date1904) });
    }
    if (!out.length) throw new SheetError('The workbook has no sheets');
    return out;
  } catch (e) {
    if (e instanceof ZipError || e instanceof XmlError) throw new SheetError(e.message);
    throw e;
  }
}

// ── Writing ────────────────────────────────────────────────────────────────

const SHEET_NAME_BAD = /[\\/?*[\]:]/g;

function cellXml(ref, v, style) {
  const s = style ? ` s="${style}"` : '';
  if (v == null || v === '') return '';
  if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${s}><v>${v}</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}"${s} t="b"><v>${v ? 1 : 0}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${escapeXml(v)}</t></is></c>`;
}

function sheetXml({ rows, widths = [], freeze = null, headerRows = 1 }) {
  const cols = widths.length
    ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';
  let pane = '';
  if (freeze && (freeze.rows || freeze.cols)) {
    const top = `${columnName(freeze.cols || 0)}${(freeze.rows || 0) + 1}`;
    const attrs = [
      freeze.cols ? `xSplit="${freeze.cols}"` : '',
      freeze.rows ? `ySplit="${freeze.rows}"` : '',
    ].filter(Boolean).join(' ');
    const active = freeze.rows && freeze.cols ? 'bottomRight' : freeze.rows ? 'bottomLeft' : 'topRight';
    pane = `<pane ${attrs} topLeftCell="${top}" activePane="${active}" state="frozen"/>`;
  }
  const body = rows.map((row, r) => {
    const style = r < headerRows ? 1 : 0;
    const cells = (row || []).map((v, c) => cellXml(`${columnName(c)}${r + 1}`, v, style)).join('');
    return `<row r="${r + 1}">${cells}</row>`;
  }).join('');
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + `<sheetViews><sheetView workbookViewId="0">${pane}</sheetView></sheetViews>`
    + `${cols}<sheetData>${body}</sheetData></worksheet>`;
}

/**
 * Build a workbook.
 * @param {{ name: string, rows: any[][], widths?: number[], freeze?: {rows?: number, cols?: number} }[]} sheets
 * The first row of each sheet is the header, written in bold.
 * @returns {Promise<Uint8Array>}
 */
export function writeXlsx(sheets) {
  const names = sheets.map((s, i) => (String(s.name).replace(SHEET_NAME_BAD, ' ').trim().slice(0, 31) || `Sheet${i + 1}`));
  const files = [
    {
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        + names.map((n, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
        + '</Types>',
    },
    {
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        + '</Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        + `<sheets>${names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>`
        + '</workbook>',
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + names.map((n, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
        + `<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`
        + '</Relationships>',
    },
    {
      name: 'xl/styles.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
        + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
        + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
        + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
        + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
        + '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>'
        + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
        + '</styleSheet>',
    },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s) })),
  ];
  return writeZip(files);
}
