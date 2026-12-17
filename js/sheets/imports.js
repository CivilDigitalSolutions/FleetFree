// Importing an organisation's own spreadsheets: its vehicle list, its plan and
// the items it tracks on each vehicle.
//
// Every import is read in full and checked before anything is written. The
// same function produces the preview and the changes, and the changes are
// recorded as one, so what was previewed is what is written and a file with
// any problem in it changes nothing at all.
//
// Blank cells never wipe what the app already holds, except in a plan import
// with mode "replace", where a blank cell means "nothing planned that day".

import { bad } from '../data/http.js';
import { daysBetween } from '../core/dates.js';
import { allocationChanges, codeIndex, live, codeAt } from '../data/queries.js';
import { newId } from '../data/ops.js';
import { pickSheet, findColumns, text, dateCell, yesNo, SheetError } from './index.js';

export const IMPORT_KINDS = ['vehicles', 'plan', 'items'];
export const MAX_PLAN_CHANGES = 20_000;
export const MAX_PLAN_DAYS = 400;
const MAX_LISTED = 200;

// Column headings, matched after lower-casing and collapsing spaces. The first
// heading that matches a key takes it.
const FLEET = /^(fleet|vehicle|call ?sign|asset)( (no|number|num|#|id|ref))?$|^fleet ?no$/;
const REG = /^(reg|registration|vrm|vrn|plate|number plate|reg(istration)? (no|number|mark))$/;

export const VEHICLE_COLUMNS = {
  fleetNumber: FLEET,
  registration: REG,
  make: /^(make|manufacturer)$/,
  model: /^model$/,
  vehicleType: /^(type|vehicle type|body|body type|class)$/,
  identifier: /^(identifier|custom id|custom identifier|id|reference|own ref|vin|chassis|chassis (no|number))$/,
  location: /^(location|site|based at|current location|where kept)$/,
  team: /^(team|depot|base|station|group)$/,
  sortOrder: /^(sort|sort order|order)$/,
  inServiceOn: /^(in service|in service (on|from|date)|commissioned)$/,
  active: /^(active|in fleet|status)$/,
  restricted: /^(restricted|covert|protected)$/,
  note: /^(note|notes|comment|comments)$/,
};

const PLAN_COLUMNS = { fleetNumber: FLEET, registration: REG };

export const ITEM_COLUMNS = {
  fleetNumber: FLEET,
  type: /^(item|item type|item code|type|asset type|kind)$/,
  position: /^(position|location|pos|where|fitted at)$/,
  serialNumber: /^(serial|serial (no|number|#)|s\/n|sn)$/,
  fittedOn: /^(fitted|fitted (on|date)|date fitted|installed|installed on)$/,
  lastCheckedOn: /^(last checked|checked|last check|checked on|inspected|last inspected|last inspection)$/,
  expiresOn: /^(expires|expiry|expiry date|expires on|due|due date|next due|renewal|valid until)$/,
  note: /^(note|notes|comment|comments)$/,
};

// How a changed field is named in a preview.
const LABELS = {
  registration: 'registration', make: 'make', model: 'model', vehicleType: 'type', identifier: 'identifier', location: 'location',
  teamId: 'team', newTeam: 'team', sortOrder: 'sort order', inServiceOn: 'in service date',
  active: 'active', restricted: 'restricted', note: 'note', position: 'position',
  serialNumber: 'serial number', fittedOn: 'fitted', lastCheckedOn: 'last checked', expiresOn: 'expires',
};
const labels = (keys) => keys.map((k) => LABELS[k] || k).join(', ');

const normReg = (s) => s.replace(/\s+/g, '').toUpperCase();
const lower = (s) => s.toLowerCase();

/**
 * Collects what a preview reports, keeping the lists to a readable length.
 * The counts are of every row, listed or not, so the person can check that
 * the whole file was read. A problem naming its row ("Row 7: …") is also
 * listed against that row, so the preview can show it in place.
 */
const ROW_OF = /^Row (\d+): /;
function report() {
  const problemRows = new Set();
  const r = {
    rows: [],
    errors: [],
    warnings: [],
    errorCount: 0,
    counts: { create: 0, update: 0, unchanged: 0, skip: 0, problem: 0 },
    row(row, action, label, detail = '') {
      r.counts[action] = (r.counts[action] || 0) + 1;
      if (r.rows.length < MAX_LISTED) r.rows.push({ row, action, label, detail });
    },
    error(msg) {
      r.errorCount++;
      if (r.errors.length < MAX_LISTED) r.errors.push(msg);
      const m = ROW_OF.exec(msg);
      if (m) {
        const row = Number(m[1]);
        if (!problemRows.has(row)) { problemRows.add(row); r.counts.problem++; }
        if (r.rows.length < MAX_LISTED) r.rows.push({ row, action: 'problem', label: '', detail: msg.slice(m[0].length) });
      }
    },
    warn(msg) {
      if (r.warnings.length < MAX_LISTED) r.warnings.push(msg);
    },
  };
  return r;
}

const finish = (r, kind, sheet, summary) => ({
  kind,
  sheet: sheet.name,
  summary,
  rows: r.rows.sort((a, b) => a.row - b.row),
  errors: r.errors,
  errorCount: r.errorCount,
  warnings: r.warnings,
  counts: r.counts,
  rowsRead: Object.values(r.counts).reduce((a, b) => a + b, 0),
});

function needSheet(sheets, names) {
  const sheet = pickSheet(sheets, names);
  if (!sheet || !sheet.rows.length) throw new SheetError('The sheet is empty');
  return sheet;
}

/** A date cell, or an error noted against the row. */
function dateField(v, what, rowNo, r) {
  if (v == null || text(v) === '') return undefined;
  const d = dateCell(v, { serial: true });
  if (!d) r.error(`Row ${rowNo}: ${what} "${text(v)}" is not a date`);
  return d || undefined;
}

// ── Vehicles ───────────────────────────────────────────────────────────────

/**
 * Create vehicles that are new and update those whose fleet number is already
 * known. Only the columns the sheet has are touched, and only where the cell
 * has something in it.
 */
export function importVehicles(state, sheets, { apply, createTeams = false }) {
  const sheet = needSheet(sheets, ['vehicles', 'vehicle', 'fleet', 'fleet list']);
  const found = findColumns(sheet.rows, VEHICLE_COLUMNS, { required: ['fleetNumber'] });
  if (!found) throw new SheetError('No "Fleet number" column was found in the first 20 rows');
  const { headerRow, cols } = found;
  const r = report();

  const existing = live(state, 'vehicles').map((v) => ({
    id: v.id, fleetNumber: v.fleetNumber, registration: v.registration ?? null, make: v.make ?? null,
    model: v.model ?? null, vehicleType: v.vehicleType ?? null, identifier: v.identifier ?? v.vin ?? null,
    location: v.location ?? null, teamId: v.teamId ?? null,
    sortOrder: v.sortOrder ?? 0, inServiceOn: v.inServiceOn ?? null, active: v.active !== false,
    restricted: !!v.restricted, note: v.note ?? null,
  }));
  const byFleet = new Map(existing.map((v) => [lower(v.fleetNumber), v]));
  const byReg = new Map(existing.filter((v) => v.registration).map((v) => [lower(v.registration), v]));
  const teams = live(state, 'teams');
  const teamByName = new Map(teams.map((t) => [lower(t.name), t]));
  const newTeams = new Map();

  const seenFleet = new Map();
  const seenReg = new Map();
  const plans = [];
  const get = (row, key) => (key in cols ? row[cols[key]] : undefined);

  for (let i = headerRow + 1; i < sheet.rows.length; i++) {
    const row = sheet.rows[i] || [];
    const rowNo = i + 1;
    const fleetNumber = text(get(row, 'fleetNumber')).slice(0, 40);
    if (!fleetNumber) {
      if (row.some((v) => text(v))) r.error(`Row ${rowNo}: no fleet number`);
      continue;
    }
    const key = lower(fleetNumber);
    if (seenFleet.has(key)) {
      r.error(`Row ${rowNo}: fleet number ${fleetNumber} is also on row ${seenFleet.get(key)}`);
      continue;
    }
    seenFleet.set(key, rowNo);
    const errorsBefore = r.errorCount;
    const current = byFleet.get(key);

    // What the sheet says, field by field; undefined means "leave alone".
    const want = {};
    const t = (k, max) => {
      const s = text(get(row, k));
      if (s.length > max) r.warn(`Row ${rowNo}: ${k} cut to ${max} characters`);
      return s ? s.slice(0, max) : undefined;
    };
    const reg = t('registration', 20);
    if (reg !== undefined) {
      want.registration = normReg(reg);
      const rk = lower(want.registration);
      const other = byReg.get(rk);
      if (seenReg.has(rk)) r.error(`Row ${rowNo}: registration ${want.registration} is also on row ${seenReg.get(rk)}`);
      else if (other && other !== current) r.error(`Row ${rowNo}: registration ${want.registration} belongs to ${other.fleetNumber}`);
      seenReg.set(rk, rowNo);
    }
    for (const [k, max] of [['make', 60], ['model', 60], ['vehicleType', 60], ['identifier', 40], ['location', 80], ['note', 1000]]) {
      const v = t(k, max);
      if (v !== undefined) want[k] = v;
    }

    const teamName = t('team', 80);
    if (teamName !== undefined) {
      const team = teamByName.get(lower(teamName));
      if (team) want.teamId = team.id;
      else if (createTeams) {
        if (!newTeams.has(lower(teamName))) newTeams.set(lower(teamName), teamName);
        want.newTeam = lower(teamName);
      } else r.error(`Row ${rowNo}: there is no team called "${teamName}"`);
    }
    const sort = get(row, 'sortOrder');
    if (text(sort)) {
      const n = Number(text(sort));
      if (!Number.isInteger(n) || n < 0) r.error(`Row ${rowNo}: sort order must be a whole number`);
      else want.sortOrder = n;
    }
    const inService = dateField(get(row, 'inServiceOn'), 'In service date', rowNo, r);
    if (inService) want.inServiceOn = inService;
    const activeCell = get(row, 'active');
    if (text(activeCell)) {
      const s = lower(text(activeCell));
      const a = s === 'active' || s === 'in service' ? true : s === 'retired' || s === 'disposed' ? false : yesNo(activeCell);
      if (a === undefined) r.error(`Row ${rowNo}: Active should be yes or no`);
      else want.active = a;
    }
    const restrictedCell = get(row, 'restricted');
    if (text(restrictedCell)) {
      const v = yesNo(restrictedCell);
      if (v === undefined) r.error(`Row ${rowNo}: Restricted should be yes or no`);
      else want.restricted = v;
    }
    if (r.errorCount > errorsBefore) continue;

    if (!current) {
      plans.push({ create: true, fleetNumber, want });
      r.row(rowNo, 'create', fleetNumber);
      continue;
    }
    const changed = Object.keys(want).filter((k) => (k === 'newTeam' ? true : (current[k] ?? null) !== want[k]));
    // A fleet number matched without regard to case keeps the spelling the
    // app already has.
    if (!changed.length) {
      r.row(rowNo, 'unchanged', current.fleetNumber);
      continue;
    }
    plans.push({ id: current.id, fleetNumber: current.fleetNumber, want, current });
    r.row(rowNo, 'update', current.fleetNumber, labels(changed));
  }

  const summary = {
    create: plans.filter((p) => p.create).length,
    update: plans.filter((p) => !p.create).length,
    unchanged: r.rows.filter((x) => x.action === 'unchanged').length,
    newTeams: [...newTeams.values()],
  };
  const result = finish(r, 'vehicles', sheet, summary);
  if (!apply) return result;
  if (r.errorCount) throw bad(`The file has ${r.errorCount} problem${r.errorCount === 1 ? '' : 's'}. Nothing was imported`);

  const changes = [];
  const teamIds = new Map();
  let nextSort = Math.max(0, ...teams.map((t) => t.sortOrder ?? 0)) + 1;
  for (const [key, name] of newTeams) {
    const tid = newId();
    changes.push(['teams', tid, { id: tid, name: name.slice(0, 80), sortOrder: nextSort++, establishment: 0, minAvailable: null, color: null }]);
    teamIds.set(key, tid);
  }
  for (const p of plans) {
    const w = { ...p.want };
    if (w.newTeam) {
      w.teamId = teamIds.get(w.newTeam);
      delete w.newTeam;
    }
    if (p.create) {
      const vid = newId();
      changes.push(['vehicles', vid, {
        id: vid, fleetNumber: p.fleetNumber, registration: null, make: null, model: null, vehicleType: null,
        identifier: null, location: null, teamId: null, sortOrder: 0, inServiceOn: null, active: true, restricted: false, note: null, ...w,
      }]);
    } else {
      // Only the fields the sheet changes, so a colleague's edit to another
      // field of the same vehicle is not overwritten.
      changes.push(['vehicles', p.id, w]);
    }
  }
  return { ...result, changes };
}

// ── The plan ───────────────────────────────────────────────────────────────

/**
 * A grid: one row per vehicle, named by fleet number or registration, and one
 * column per date, holding plan codes.
 *
 * mode "merge" (the default) sets the cells that have a code and leaves the
 * rest. mode "replace" also clears, for the vehicles and dates in the sheet,
 * every cell the sheet leaves blank.
 */
export function importPlan(state, sheets, { apply, mode = 'merge' }) {
  if (!['merge', 'replace'].includes(mode)) throw bad('mode must be merge or replace');
  const sheet = needSheet(sheets, ['plan', 'rota', 'schedule']);
  const r = report();

  // The date row: whichever of the first 20 rows has the most dates in it.
  let dateRow = -1;
  let best = 0;
  sheet.rows.slice(0, 20).forEach((row, i) => {
    const n = (row || []).filter((v) => dateCell(v, { serial: true })).length;
    if (n > best) {
      best = n;
      dateRow = i;
    }
  });
  if (dateRow < 0) throw new SheetError('No row of dates was found in the first 20 rows');
  const found = findColumns(sheet.rows, PLAN_COLUMNS, { required: ['fleetNumber'] })
    || findColumns(sheet.rows, PLAN_COLUMNS, { required: ['registration'] });
  if (!found) throw new SheetError('No "Fleet number" or "Registration" column was found in the first 20 rows');
  const { cols } = found;

  const dateCols = [];
  const seenDates = new Map();
  (sheet.rows[dateRow] || []).forEach((v, ci) => {
    if (ci === cols.fleetNumber || ci === cols.registration) return;
    const d = dateCell(v, { serial: true });
    if (!d) return;
    if (seenDates.has(d)) {
      r.warn(`${d} has more than one column; only the first is used`);
      return;
    }
    seenDates.set(d, ci);
    dateCols.push({ ci, date: d });
  });
  if (!dateCols.length) throw new SheetError('No row of dates was found in the first 20 rows');
  const dates = dateCols.map((d) => d.date).sort();
  const from = dates[0];
  const to = dates[dates.length - 1];
  if (daysBetween(from, to) + 1 > MAX_PLAN_DAYS) {
    throw new SheetError(`The dates run from ${from} to ${to}; import at most ${MAX_PLAN_DAYS} days at a time`);
  }

  const vehicles = live(state, 'vehicles').map((v) => ({ id: v.id, fleetNumber: v.fleetNumber, registration: v.registration ?? null, active: v.active !== false }));
  const byFleet = new Map(vehicles.map((v) => [lower(v.fleetNumber), v]));
  const byReg = new Map(vehicles.filter((v) => v.registration).map((v) => [lower(v.registration), v]));
  const { byLower } = codeIndex(state);
  const now = { get: (k) => { const i = k.indexOf('|'); return codeAt(state, k.slice(0, i), k.slice(i + 1)); } };

  const unknownCodes = new Map();
  let masked = 0;
  const seenVehicles = new Map();
  const cells = [];
  let set = 0;
  let cleared = 0;
  let unchanged = 0;
  let vehiclesTouched = 0;

  for (let i = Math.max(dateRow, found.headerRow) + 1; i < sheet.rows.length; i++) {
    const row = sheet.rows[i] || [];
    const rowNo = i + 1;
    const fleet = 'fleetNumber' in cols ? text(row[cols.fleetNumber]) : '';
    const reg = 'registration' in cols ? text(row[cols.registration]) : '';
    if (!fleet && !reg) continue; // blank rows, team headings, totals
    const v = (fleet && byFleet.get(lower(fleet))) || (reg && byReg.get(lower(normReg(reg))));
    const label = fleet || reg;
    // A row naming no known vehicle and planning nothing is a heading or a
    // total, not a mistake worth a warning.
    if (!v && dateCols.every(({ ci }) => !text(row[ci]))) continue;
    if (!v) {
      r.warn(`Row ${rowNo}: no vehicle ${label}; row skipped`);
      r.row(rowNo, 'skip', label, 'unknown vehicle');
      continue;
    }
    if (!v.active) {
      r.warn(`Row ${rowNo}: ${v.fleetNumber} is retired; row skipped`);
      r.row(rowNo, 'skip', v.fleetNumber, 'retired');
      continue;
    }
    if (seenVehicles.has(v.id)) {
      r.error(`Row ${rowNo}: ${v.fleetNumber} is also on row ${seenVehicles.get(v.id)}`);
      continue;
    }
    seenVehicles.set(v.id, rowNo);

    let rowSet = 0;
    let rowCleared = 0;
    for (const { ci, date } of dateCols) {
      const typed = text(row[ci]);
      const was = now.get(`${v.id}|${date}`) ?? null;
      if (!typed) {
        if (mode === 'replace' && was) {
          cells.push({ vehicleId: v.id, date, code: null });
          rowCleared++;
        }
        continue;
      }
      if (typed === '*') {
        masked++;
        continue;
      }
      const code = byLower.get(lower(typed));
      if (!code) {
        const u = unknownCodes.get(typed) || { n: 0, row: rowNo };
        u.n++;
        unknownCodes.set(typed, u);
        continue;
      }
      if (was === code.code) {
        unchanged++;
        continue;
      }
      cells.push({ vehicleId: v.id, date, code: code.code, note: null });
      rowSet++;
    }
    set += rowSet;
    cleared += rowCleared;
    if (rowSet || rowCleared) vehiclesTouched++;
    r.row(rowNo, rowSet || rowCleared ? 'update' : 'unchanged', v.fleetNumber,
      [rowSet && `${rowSet} set`, rowCleared && `${rowCleared} cleared`].filter(Boolean).join(', '));
  }

  for (const [code, u] of unknownCodes) {
    r.error(`There is no code "${code}" (${u.n} cell${u.n === 1 ? '' : 's'}, first on row ${u.row}). Add it under Manage → Codes, or correct the sheet`);
  }
  if (masked) r.warn(`${masked} cell${masked === 1 ? ' shows' : 's show'} "*" (a private code you could not see when exporting); left as they are`);
  if (cells.length > MAX_PLAN_CHANGES) {
    r.error(`The file would change ${cells.length} cells; import at most ${MAX_PLAN_CHANGES} at a time`);
  }

  const result = finish(r, 'plan', sheet, {
    from, to, days: dates.length, vehicles: vehiclesTouched, set, cleared, unchanged, mode,
  });
  if (!apply) return result;
  if (r.errorCount) throw bad(`The file has ${r.errorCount} problem${r.errorCount === 1 ? '' : 's'}. Nothing was imported`);
  return { ...result, changes: allocationChanges(state, cells).changes };
}

// ── Items on vehicles ──────────────────────────────────────────────────────

/**
 * Items fitted to vehicles. A row is the same item as one already recorded if
 * it is on the same vehicle, of the same type, in the same position — or, if
 * the vehicle has several of that type without positions, with the same
 * serial number. Anything else is a new item.
 */
export function importItems(state, sheets, { apply }) {
  const sheet = needSheet(sheets, ['items', 'item', 'assets', 'equipment']);
  const found = findColumns(sheet.rows, ITEM_COLUMNS, { required: ['fleetNumber', 'type'] });
  if (!found) throw new SheetError('No "Fleet number" and "Item type" columns were found in the first 20 rows');
  const { headerRow, cols } = found;
  const r = report();

  const vehicles = live(state, 'vehicles');
  const byFleet = new Map(vehicles.map((v) => [lower(v.fleetNumber), v]));
  const types = live(state, 'assetTypes').map((t) => ({ id: t.id, code: t.code, name: t.name, active: t.active !== false }));
  const typeBy = new Map();
  for (const t of types) {
    typeBy.set(lower(t.name), t);
    typeBy.set(lower(t.code), t);
  }
  const items = live(state, 'assets').filter((a) => !a.removedOn).map((a) => ({
    id: a.id, vehicleId: a.vehicleId, typeId: a.assetTypeId, position: a.position ?? null,
    serialNumber: a.serialNumber ?? null, fittedOn: a.fittedOn ?? null, lastCheckedOn: a.lastCheckedOn ?? null,
    expiresOn: a.expiresOn ?? null, note: a.note ?? null,
  }));
  const onVehicle = new Map();
  for (const a of items) {
    const k = `${a.vehicleId}|${a.typeId}`;
    if (!onVehicle.has(k)) onVehicle.set(k, []);
    onVehicle.get(k).push(a);
  }

  const get = (row, key) => (key in cols ? row[cols[key]] : undefined);
  const claimed = new Map();
  const plans = [];
  for (let i = headerRow + 1; i < sheet.rows.length; i++) {
    const row = sheet.rows[i] || [];
    const rowNo = i + 1;
    const fleet = text(get(row, 'fleetNumber'));
    const typeName = text(get(row, 'type'));
    if (!fleet && !typeName) {
      if (row.some((v) => text(v))) r.error(`Row ${rowNo}: no fleet number or item type`);
      continue;
    }
    const errorsBefore = r.errorCount;
    const v = byFleet.get(lower(fleet));
    if (!fleet) r.error(`Row ${rowNo}: no fleet number`);
    else if (!v) r.error(`Row ${rowNo}: no vehicle ${fleet}`);
    const type = typeBy.get(lower(typeName));
    if (!typeName) r.error(`Row ${rowNo}: no item type`);
    else if (!type) r.error(`Row ${rowNo}: there is no item type "${typeName}". Add it under Manage → Items, or correct the sheet`);
    else if (!type.active) r.error(`Row ${rowNo}: item type "${type.name}" is no longer in use`);

    const want = {};
    const position = text(get(row, 'position')).slice(0, 60);
    if (position) want.position = position;
    const serial = text(get(row, 'serialNumber')).slice(0, 80);
    if (serial) want.serialNumber = serial;
    for (const [k, what] of [['fittedOn', 'Fitted date'], ['lastCheckedOn', 'Last checked date'], ['expiresOn', 'Expiry date']]) {
      const d = dateField(get(row, k), what, rowNo, r);
      if (d) want[k] = d;
    }
    const note = text(get(row, 'note')).slice(0, 500);
    if (note) want.note = note;
    if (r.errorCount > errorsBefore) continue;

    const label = `${v.fleetNumber} ${type.code}${position ? ` (${position})` : ''}`;
    const candidates = (onVehicle.get(`${v.id}|${type.id}`) || []).filter((a) => !claimed.has(a.id));
    let match = candidates.filter((a) => lower(a.position || '') === lower(position));
    if (match.length > 1 && serial) match = match.filter((a) => lower(a.serialNumber || '') === lower(serial));
    if (!match.length && !position && serial) {
      match = candidates.filter((a) => lower(a.serialNumber || '') === lower(serial));
    }
    if (match.length > 1) {
      r.error(`Row ${rowNo}: ${v.fleetNumber} has ${match.length} ${type.name} items${position ? ` at ${position}` : ' with no position'}; give a position or serial number to say which`);
      continue;
    }
    const a = match[0];
    if (a) {
      claimed.set(a.id, rowNo);
      const changed = Object.keys(want).filter((k) => (a[k] ?? null) !== want[k]);
      if (!changed.length) {
        r.row(rowNo, 'unchanged', label);
        continue;
      }
      plans.push({ id: a.id, vehicleId: v.id, item: want });
      r.row(rowNo, 'update', label, labels(changed));
    } else {
      plans.push({ create: true, vehicleId: v.id, typeId: type.id, item: want });
      r.row(rowNo, 'create', label);
    }
  }

  const result = finish(r, 'items', sheet, {
    create: plans.filter((p) => p.create).length,
    update: plans.filter((p) => !p.create).length,
    unchanged: r.rows.filter((x) => x.action === 'unchanged').length,
  });
  if (!apply) return result;
  if (r.errorCount) throw bad(`The file has ${r.errorCount} problem${r.errorCount === 1 ? '' : 's'}. Nothing was imported`);

  const changes = [];
  for (const p of plans) {
    if (p.create) {
      const aid = newId();
      changes.push(['assets', aid, {
        id: aid, vehicleId: p.vehicleId, assetTypeId: p.typeId, position: null, serialNumber: null,
        fittedOn: null, lastCheckedOn: null, expiresOn: null, note: null, removedOn: null, ...p.item,
      }]);
    } else {
      changes.push(['assets', p.id, p.item]);
    }
  }
  return { ...result, changes };
}
