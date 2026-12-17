// Spreadsheets in and out, and the read-only workbook published for viewers.
//
// An export holds everything, as the team sees it. The published workbook is
// for the people who only look, so it is masked the way Fleet always masked
// detail from people without the right to see it: private codes show as "*"
// (explained on the Key sheet), restricted vehicles keep their fleet number
// and team but nothing that would identify them on the road, and bookings and
// items on restricted vehicles are left out.

import { addDays, eachDate } from '../core/dates.js';
import { assetStatus } from '../core/assets-rules.js';
import { STATUS_LABELS, reasonFor } from '../core/offroad-rules.js';
import { DUE_DATES, readingsByVehicle, serviceFor, usageHistory } from '../core/tracker.js';
import { bad, Download, str } from '../data/http.js';
import {
  listTeams, listCodes, listVehicles, vehicleFor, readRange, assetsForVehicles, allocationsBetween,
  postingsBetween, listPostingTypes, live, settings, codeAt,
} from '../data/queries.js';
import { readWorkbook, writeXlsx, writeCsv, SheetError } from './index.js';
import { importVehicles, importPlan, importItems, IMPORT_KINDS } from './imports.js';

export const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const CSV = 'text/csv; charset=utf-8';

const yes = (b) => (b ? 'yes' : 'no');
const STATUS = { expired: 'Expired', due: 'Due', ok: 'In date' };
const CATEGORY = { duty: 'Duty', spare: 'Spare', offroad: 'Off road', other: 'Other' };

const VEHICLE_HEAD = ['Fleet number', 'Registration', 'Make', 'Model', 'Type', 'Identifier', 'Location', 'Team',
  'Sort order', 'In service', 'Active', 'Restricted', 'Note'];
const ITEM_HEAD = ['Fleet number', 'Item type', 'Item', 'Position', 'Serial number', 'Fitted',
  'Last checked', 'Expires', 'Status', 'Note'];
const PLAN_HEAD = ['Fleet number', 'Registration', 'Team'];

const teamNames = (state) => new Map(listTeams(state).map((t) => [t.id, t.name]));

// ── Sheets ─────────────────────────────────────────────────────────────────

export function planSheet(state, from, to, { detail = true } = {}) {
  const teamName = teamNames(state);
  const privateCodes = new Set(listCodes(state).filter((x) => x.private).map((x) => x.code));
  const cell = new Map(allocationsBetween(state, from, to)
    .map((a) => [`${a.vehicleId}|${a.date}`, !detail && privateCodes.has(a.code) ? '*' : a.code]));
  const dates = eachDate(from, to);
  return {
    name: 'Plan',
    rows: [
      [...PLAN_HEAD, ...dates],
      ...listVehicles(state).map((raw) => {
        const v = vehicleFor(raw, detail);
        return [v.fleetNumber, v.registration, teamName.get(v.teamId) ?? null,
          ...dates.map((d) => cell.get(`${v.id}|${d}`) ?? null)];
      }),
    ],
    widths: [14, 12, 16, ...dates.map(() => 11)],
    freeze: { rows: 1, cols: 3 },
  };
}

export function vehicleSheet(state, { detail = true } = {}) {
  const teamName = teamNames(state);
  return {
    name: 'Vehicles',
    rows: [
      VEHICLE_HEAD,
      ...listVehicles(state, { includeRetired: true }).map((raw) => {
        const v = vehicleFor(raw, detail);
        return [v.fleetNumber, v.registration, v.make, v.model, v.vehicleType, v.identifier, v.location,
          teamName.get(v.teamId) ?? null, v.sortOrder, v.inServiceOn, yes(v.active), yes(v.restricted), v.note];
      }),
    ],
    widths: [14, 12, 14, 14, 14, 16, 18, 16, 10, 12, 8, 10, 30],
    freeze: { rows: 1, cols: 1 },
  };
}

/**
 * The tracker: a row per vehicle with its service mileage and due dates.
 * Published without notes or identifiers, and without restricted vehicles.
 */
export function trackerSheet(state, { detail = true } = {}) {
  const teamName = teamNames(state);
  const readings = readingsByVehicle(state);
  const vehicles = listVehicles(state).filter((v) => detail || !v.restricted);
  const head = ['Fleet number', 'Registration', 'Team', 'Location', ...(detail ? ['Identifier'] : []),
    'Latest mileage', 'Week of', 'Service at (miles)', 'Miles to service',
    ...DUE_DATES.map(([f, label]) => (f === 'otherDueOn' ? 'Other' : label)), 'Other: what', ...(detail ? ['Notes'] : [])];
  return {
    name: 'Tracker',
    rows: [
      head,
      ...vehicles.map((v) => {
        const s = serviceFor(v, readings.get(v.id));
        return [v.fleetNumber, v.registration, teamName.get(v.teamId) ?? null, v.location, ...(detail ? [v.identifier] : []),
          s.mileage, s.mileageWeek, s.serviceMileage, s.toGo,
          ...DUE_DATES.map(([f]) => v[f]), v.otherLabel, ...(detail ? [v.note] : [])];
      }),
    ],
    widths: [14, 12, 16, 18, ...(detail ? [14] : []), 12, 12, 12, 12, ...DUE_DATES.map(() => 13), 18, ...(detail ? [40] : [])],
    freeze: { rows: 1, cols: 1 },
  };
}

/** Every weekly mileage reading, with the miles used since the one before. */
export function mileageSheet(state) {
  const readings = readingsByVehicle(state);
  const rows = [];
  for (const v of listVehicles(state, { includeRetired: true })) {
    for (const r of usageHistory(readings.get(v.id) || []).reverse()) {
      rows.push([v.fleetNumber, v.registration, r.week, r.miles, r.used, r.weeks]);
    }
  }
  return {
    name: 'Mileage',
    rows: [['Fleet number', 'Registration', 'Week of', 'Mileage', 'Miles used', 'Over weeks'], ...rows],
    widths: [14, 12, 12, 12, 12, 10],
    freeze: { rows: 1, cols: 1 },
  };
}

export function itemSheet(state, today, { detail = true, dueOnly = false } = {}) {
  const vehicles = listVehicles(state, { includeRetired: !dueOnly }).filter((v) => detail || !v.restricted);
  const order = new Map(vehicles.map((v, i) => [v.id, i]));
  const fleet = new Map(vehicles.map((v) => [v.id, v.fleetNumber]));
  let items = assetsForVehicles(state, vehicles.map((v) => v.id)).map((a) => ({ ...a, status: assetStatus(a.expiresOn, a.warnDays, today) }));
  if (dueOnly) items = items.filter((a) => a.status === 'due' || a.status === 'expired').sort((a, b) => a.expiresOn.localeCompare(b.expiresOn));
  else items.sort((a, b) => order.get(a.vehicleId) - order.get(b.vehicleId));
  return {
    name: dueOnly ? 'Items due' : 'Items',
    rows: [
      ITEM_HEAD,
      ...items.map((a) => [fleet.get(a.vehicleId), a.typeCode, a.typeName, a.position, a.serialNumber,
        a.fittedOn, a.lastCheckedOn, a.expiresOn, STATUS[a.status] ?? null, a.note]),
    ],
    widths: [14, 10, 22, 18, 18, 12, 12, 12, 10, 30],
    freeze: { rows: 1, cols: 1 },
  };
}

export function keySheet(state, { published = false } = {}) {
  const codes = listCodes(state);
  const rows = [['Code', 'Meaning', 'Kind', 'Private'],
    ...codes.map((x) => [x.code, published && x.private ? 'Unavailable' : x.label, CATEGORY[x.category] ?? x.category, yes(x.private)])];
  if (published) rows.push(['*', 'Unavailable: a private code', 'Other', 'yes']);
  return { name: 'Key', rows, widths: [10, 30, 10, 8], freeze: { rows: 1 } };
}

/** What each vehicle is doing on one day: the plan code and the posting. */
function daySheet(state, date, { detail = true } = {}) {
  const teamName = teamNames(state);
  const codes = new Map(listCodes(state).map((c) => [c.code, c]));
  const types = new Map(listPostingTypes(state).map((t) => [t.id, t]));
  const posting = new Map(postingsBetween(state, date, date).map((p) => [p.vehicleId, p]));
  return {
    name: 'Today',
    rows: [
      ['Fleet number', 'Registration', 'Team', 'Plan', 'Meaning', 'Posting', 'Time', 'Detail'],
      ...listVehicles(state).map((raw) => {
        const v = vehicleFor(raw, detail);
        const code = codeAt(state, v.id, date);
        const c = code ? codes.get(code) : null;
        const masked = !detail && c?.private;
        const p = posting.get(v.id);
        return [v.fleetNumber, v.registration, teamName.get(v.teamId) ?? null,
          masked ? '*' : code, masked ? 'Unavailable' : c?.label ?? null,
          p?.typeId ? types.get(p.typeId)?.name ?? null : null, p?.time ?? null,
          raw.restricted && !detail ? null : p?.detail ?? null];
      }),
    ],
    widths: [14, 12, 16, 8, 24, 16, 8, 30],
    freeze: { rows: 1, cols: 1 },
  };
}

function offroadSheet(state, from, { detail = true } = {}) {
  const vehicles = new Map(listVehicles(state, { includeRetired: true }).map((v) => [v.id, v]));
  const teamName = teamNames(state);
  const privateCodes = new Set(listCodes(state).filter((x) => x.private).map((x) => x.code));
  const rows = live(state, 'offroad')
    .filter((r) => r.end >= from && ['pending', 'approved', 'applied', 'cancel_requested'].includes(r.status))
    .filter((r) => vehicles.has(r.vehicleId) && (detail || !vehicles.get(r.vehicleId).restricted))
    .sort((a, b) => a.start.localeCompare(b.start));
  return {
    name: 'Off road',
    rows: [
      ['Fleet number', 'Team', 'Reason', 'From', 'To', 'Status'],
      ...rows.map((r) => {
        const v = vehicles.get(r.vehicleId);
        const masked = !detail && privateCodes.has(r.reasonCode);
        return [v.fleetNumber, teamName.get(v.teamId) ?? null, masked ? 'Unavailable' : reasonFor(r.reasonCode)?.label ?? r.reasonCode,
          r.start, r.end, STATUS_LABELS[r.status] ?? r.status];
      }),
    ],
    widths: [14, 16, 28, 12, 12, 26],
    freeze: { rows: 1, cols: 1 },
  };
}

/** Monday of the week containing `iso`. */
export function mondayOf(iso) {
  const day = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return addDays(iso, -((day + 6) % 7));
}

/**
 * The read-only workbook for viewers. Replaced each time it is published, so
 * it always opens on the current plan.
 */
export function publishedSheets(state, { today, by, at = new Date() }) {
  const s = settings(state);
  const from = addDays(mondayOf(today), -7 * s.publishWeeksBack);
  const to = addDays(mondayOf(today), 7 * (s.publishWeeksAhead + 1) - 1);
  const opts = { detail: false };
  return {
    from,
    to,
    sheets: [
      planSheet(state, from, to, opts),
      { ...daySheet(state, today, opts), name: 'Today' },
      offroadSheet(state, today, opts),
      itemSheet(state, today, { ...opts, dueOnly: true }),
      trackerSheet(state, opts),
      keySheet(state, { published: true }),
      {
        name: 'About',
        rows: [
          ['About this file'],
          ['Fleet', s.name],
          ['Published', at.toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })],
          ['Published by', by],
          ['Plan from', from],
          ['Plan to', to],
          [],
          ['This file is read-only. It is replaced automatically when the fleet team makes changes, so do not edit it: your changes would be lost.'],
          ['Private codes show as * and restricted vehicles show only their fleet number and team.'],
        ],
        widths: [16, 60],
      },
    ],
  };
}

// ── Routes ─────────────────────────────────────────────────────────────────

const formatOf = (q) => {
  const f = q.format || 'xlsx';
  if (!['xlsx', 'csv'].includes(f)) throw bad('format must be xlsx or csv');
  return f;
};

async function file(sheets, format, base, prefix) {
  const name = `${prefix}-${base}`;
  if (format === 'csv') {
    if (sheets.length !== 1) throw bad('A CSV file holds one sheet: choose one sheet');
    return new Download(writeCsv(sheets[0].rows), { filename: `${name}.csv`, type: CSV });
  }
  return new Download(await writeXlsx(sheets), { filename: `${name}.xlsx`, type: XLSX });
}

/** Next Monday, or today if it is one. */
function weekStart(today) {
  const day = new Date(`${today}T00:00:00Z`).getUTCDay();
  return addDays(today, (8 - day) % 7);
}

const asBadRequest = (e) => {
  if (e instanceof SheetError) throw bad(e.message);
  throw e;
};

export function spreadsheetRoutes({ on, store, commit, emit, today }) {
  const S = () => store.state;
  const prefix = () => settings(S()).name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'fleet';

  on('GET', '/export', async ({ query }) => {
    const sheet = query.sheet || 'all';
    if (!['all', 'plan', 'vehicles', 'items', 'tracker', 'mileage'].includes(sheet)) throw bad('sheet must be all, plan, vehicles, items, tracker or mileage');
    const format = formatOf(query);
    const needsDates = sheet === 'all' || sheet === 'plan';
    const { from, to } = needsDates ? readRange(query) : {};
    const sheets = [];
    if (needsDates) sheets.push(planSheet(S(), from, to));
    if (sheet === 'all' || sheet === 'vehicles') sheets.push(vehicleSheet(S()));
    if (sheet === 'all' || sheet === 'items') sheets.push(itemSheet(S(), today()));
    if (sheet === 'all' || sheet === 'tracker') sheets.push(trackerSheet(S()));
    if (sheet === 'all' || sheet === 'mileage') sheets.push(mileageSheet(S()));
    if (sheet === 'all') sheets.push(keySheet(S()));
    const base = sheet === 'all' ? `fleet-${from}-to-${to}` : needsDates ? `plan-${from}-to-${to}` : `${sheet}-${today()}`;
    return file(sheets, format, base, prefix());
  });

  on('GET', '/import/template', async ({ query }) => {
    const kind = query.kind;
    if (!IMPORT_KINDS.includes(kind)) throw bad(`kind must be ${IMPORT_KINDS.join(', ')}`);
    const format = formatOf(query);
    let sheet;
    if (kind === 'vehicles') sheet = { name: 'Vehicles', rows: [VEHICLE_HEAD], freeze: { rows: 1 } };
    else if (kind === 'items') sheet = { name: 'Items', rows: [ITEM_HEAD], freeze: { rows: 1 } };
    else {
      const start = weekStart(today());
      sheet = planSheet(S(), start, addDays(start, 27));
      sheet.rows = sheet.rows.map((row, i) => (i === 0 ? row : row.slice(0, PLAN_HEAD.length)));
    }
    return file([sheet], format, `${kind}-template`, prefix());
  });

  // Import a spreadsheet: ?kind=vehicles|plan|items &dryRun=1 &mode=merge|replace &createTeams=1
  on('POST', '/import', async ({ query, file: upload }) => {
    const kind = query.kind;
    if (!IMPORT_KINDS.includes(kind)) throw bad(`kind must be ${IMPORT_KINDS.join(', ')}`);
    const apply = query.dryRun !== '1';
    if (!upload) throw bad('Choose a spreadsheet file');
    if (upload.size > MAX_IMPORT_BYTES) throw bad('The file is larger than 10 MB');
    const bytes = new Uint8Array(await upload.arrayBuffer());
    const sheets = await readWorkbook(bytes).catch(asBadRequest);
    const run = { vehicles: importVehicles, plan: importPlan, items: importItems }[kind];
    let result;
    try {
      result = run(S(), sheets, { apply, createTeams: query.createTeams === '1', mode: query.mode || 'merge' });
    } catch (e) {
      asBadRequest(e);
    }
    const { changes = [], ...out } = result;
    if (apply && changes.length) {
      commit(`import.${kind}`, changes);
      if (kind === 'vehicles') emit({ type: 'setup' });
      if (kind === 'plan') emit({ type: 'plan', from: out.summary.from, to: out.summary.to });
      if (kind === 'items') emit({ type: 'assets' });
    }
    return { ...out, dryRun: !apply, filename: str(upload.name, 200) };
  });
}
