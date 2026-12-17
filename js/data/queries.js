// Reads over the fleet in memory: the counterpart of Fleet's SQL queries.
// Every function takes the store's state, so the same reads serve the app,
// the spreadsheet import and export, and the published read-only workbook.

import { shortCode, OFFROAD_REASONS } from '../core/defaults.js';
import { DUE_FIELDS } from '../core/tracker.js';
import { isValidIso, daysBetween, eachDate } from '../core/dates.js';
import { bad } from './http.js';

export const MAX_RANGE_DAYS = 400;

const byOrder = (a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
const live = (state, coll) => [...state[coll].values()].filter((r) => !r.deleted && r.id != null);

export function readRange(q, max = MAX_RANGE_DAYS) {
  const { from, to } = q || {};
  if (!isValidIso(from) || !isValidIso(to)) throw bad('from and to must be YYYY-MM-DD dates');
  if (to < from) throw bad('to must not be before from');
  if (daysBetween(from, to) + 1 > max) throw bad(`A range is limited to ${max} days`);
  return { from, to };
}

export const cellKey = (vehicleId, date) => `${vehicleId}|${date}`;
export function splitCellKey(key) {
  const i = key.indexOf('|');
  return { vehicleId: Number(key.slice(0, i)), date: key.slice(i + 1) };
}

// ── Settings ───────────────────────────────────────────────────────────────

export const DEFAULT_SETTINGS = {
  name: 'Fleet',
  publisher: null,
  // Backup publishers, as member ids joined with commas (each change sets
  // whole fields, so a list is kept as one). A backup publishes only when the
  // publisher's Fleet has not, or when they press "Sync and publish now".
  backupPublishers: '',
  publishFile: 'Fleet-plan.xlsx',
  publishWeeksBack: 1,
  publishWeeksAhead: 8,
};

export const settings = (state) => ({ ...DEFAULT_SETTINGS, ...(state.settings.get('main') || {}) });

/** The backup publishers' member ids, in order, without the publisher. */
export const backupPublishers = (s) => String(s.backupPublishers || '').split(',').filter((x) => x && x !== s.publisher);

// ── Reference data ─────────────────────────────────────────────────────────

export function listTeams(state) {
  const vehicles = live(state, 'vehicles').filter((v) => v.active !== false);
  return live(state, 'teams')
    .sort((a, b) => byOrder(a, b) || a.name.localeCompare(b.name))
    .map((t) => ({
      id: t.id,
      name: t.name,
      sortOrder: t.sortOrder ?? 0,
      establishment: t.establishment ?? 0,
      minAvailable: t.minAvailable ?? null,
      color: t.color ?? null,
      // Team leaders and supervisors belonged to sign-in accounts, which a
      // free, account-free Fleet does not have.
      leaderId: null,
      supervisorIds: [],
      vehicles: vehicles.filter((v) => v.teamId === t.id).length,
    }));
}

export function listCodes(state) {
  return live(state, 'codes')
    .sort((a, b) => byOrder(a, b) || a.code.localeCompare(b.code))
    .map((c) => ({ id: c.id, code: c.code, label: c.label, category: c.category, color: c.color, private: !!c.private, sortOrder: c.sortOrder ?? 0 }));
}

export function codeIndex(state) {
  const codes = listCodes(state);
  return { codes, byLower: new Map(codes.map((x) => [x.code.toLowerCase(), x])), byCode: new Map(codes.map((x) => [x.code, x])) };
}

export function listPostingTypes(state) {
  return live(state, 'postingTypes')
    .sort((a, b) => (b.active !== false) - (a.active !== false) || byOrder(a, b) || a.name.localeCompare(b.name))
    .map((t) => ({ id: t.id, name: t.name, short: shortCode(t), color: t.color, sortOrder: t.sortOrder ?? 0, active: t.active !== false }));
}

export function listAssetTypes(state) {
  return live(state, 'assetTypes')
    .sort((a, b) => (b.active !== false) - (a.active !== false) || byOrder(a, b) || a.name.localeCompare(b.name))
    .map((t) => ({ id: t.id, code: t.code, name: t.name, warnDays: t.warnDays ?? 60, safetyCritical: !!t.safetyCritical, sortOrder: t.sortOrder ?? 0, active: t.active !== false }));
}

export const offroadReasons = () => OFFROAD_REASONS.map((r) => ({ ...r }));

export function lockdownsBetween(state, from, to) {
  return live(state, 'lockdowns')
    .filter((l) => l.start <= to && l.end >= from)
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((l) => ({ id: l.id, name: l.name, start: l.start, end: l.end, teamId: l.teamId ?? null, note: l.note ?? null }));
}

export function holidaysBetween(state, from, to) {
  const out = {};
  for (const [date, h] of [...state.holidays.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (!h.deleted && h.name && date >= from && date <= to) out[date] = h.name;
  }
  return out;
}

// ── Vehicles ───────────────────────────────────────────────────────────────

const vehicleOut = (v) => ({
  id: v.id,
  fleetNumber: v.fleetNumber,
  registration: v.registration ?? null,
  make: v.make ?? null,
  model: v.model ?? null,
  vehicleType: v.vehicleType ?? null,
  // A custom identifier of the team's own (it replaced the VIN, which it keeps).
  identifier: v.identifier ?? v.vin ?? null,
  location: v.location ?? null,
  teamId: v.teamId ?? null,
  sortOrder: v.sortOrder ?? 0,
  inServiceOn: v.inServiceOn ?? null,
  active: v.active !== false,
  restricted: !!v.restricted,
  note: v.note ?? null,
  serviceMileage: Number.isFinite(v.serviceMileage) ? v.serviceMileage : null,
  ...Object.fromEntries(DUE_FIELDS.map((f) => [f, v[f] ?? null])),
  otherLabel: v.otherLabel ?? null,
});

export function findVehicle(state, vehicleId) {
  const v = state.vehicles.get(String(vehicleId));
  return v && !v.deleted && v.id != null ? vehicleOut(v) : null;
}

/** Vehicles in plan order: by team, then each team's own order, then fleet number. */
export function listVehicles(state, { includeRetired = false } = {}) {
  const rank = new Map(listTeams(state).map((t, i) => [t.id, i]));
  return live(state, 'vehicles')
    .map(vehicleOut)
    .filter((v) => includeRetired || v.active)
    .sort((a, b) => (rank.get(a.teamId) ?? 1e9) - (rank.get(b.teamId) ?? 1e9)
      || a.sortOrder - b.sortOrder
      || a.fleetNumber.localeCompare(b.fleetNumber, 'en', { numeric: true }));
}

/**
 * What someone without the right to see detail may see of a vehicle: in this
 * version, the read-only published workbook. Restricted vehicles keep their
 * fleet number and team, so the plan still adds up, and lose everything that
 * would identify them on the road.
 */
export function vehicleFor(v, canSeeDetail) {
  if (canSeeDetail || !v.restricted) return v;
  return {
    id: v.id, fleetNumber: v.fleetNumber, teamId: v.teamId, sortOrder: v.sortOrder,
    inServiceOn: v.inServiceOn, active: v.active, restricted: true,
    registration: null, make: null, model: null, vehicleType: null, identifier: null, location: null, note: null,
  };
}

// ── The plan ───────────────────────────────────────────────────────────────

/** Plan cells between two dates: [{ vehicleId, date, code, note }]. */
export function allocationsBetween(state, from, to) {
  const out = [];
  for (const [key, a] of state.alloc) {
    if (!a.code) continue;
    const { vehicleId, date } = splitCellKey(key);
    if (date < from || date > to) continue;
    out.push({ vehicleId, date, code: a.code, note: a.note ?? null });
  }
  return out;
}

export const codeAt = (state, vehicleId, date) => state.alloc.get(cellKey(vehicleId, date))?.code || null;

/**
 * Plan changes as store changes. Later entries for the same cell win, as they
 * would if typed one after another. With overwrite false, only empty cells
 * are filled.
 */
export function allocationChanges(state, cells, { overwrite = true } = {}) {
  const last = new Map();
  for (const cell of cells) last.set(cellKey(cell.vehicleId, cell.date), cell);
  const changes = [];
  let set = 0;
  let cleared = 0;
  for (const [key, cell] of last) {
    const cur = state.alloc.get(key);
    if (!overwrite && cur?.code) continue;
    if (cell.code == null) {
      if (!cur?.code) continue;
      changes.push(['alloc', key, { code: null, note: null }]);
      cleared++;
    } else {
      if (cur?.code === cell.code && (cur.note ?? null) === (cell.note ?? null)) continue;
      changes.push(['alloc', key, { code: cell.code, note: cell.note ?? null }]);
      set++;
    }
  }
  return { changes, set, cleared };
}

/**
 * How many of each team's vehicles are available, per day: planned to a duty
 * code, or not planned at all. A vehicle has no rest days, so an empty cell is
 * a vehicle ready to use.
 *
 * @returns Map "teamId|date" -> count
 */
export function teamAvailability(state, from, to, teamId = null) {
  const { byCode } = codeIndex(state);
  const dates = eachDate(from, to);
  const out = new Map();
  for (const v of listVehicles(state)) {
    if (v.teamId == null || (teamId != null && v.teamId !== teamId)) continue;
    for (const d of dates) {
      if (v.inServiceOn && v.inServiceOn > d) continue;
      const code = codeAt(state, v.id, d);
      const available = !code || byCode.get(code)?.category === 'duty';
      const k = `${v.teamId}|${d}`;
      out.set(k, (out.get(k) || 0) + (available ? 1 : 0));
    }
  }
  return out;
}

// ── Tracked items ──────────────────────────────────────────────────────────

/** Tracked items with their types; on the vehicles given, or all. */
export function assetsForVehicles(state, vehicleIds = null, { includeRemoved = false } = {}) {
  const types = new Map(live(state, 'assetTypes').map((t) => [t.id, t]));
  const wanted = vehicleIds ? new Set(vehicleIds) : null;
  return live(state, 'assets')
    .filter((a) => (includeRemoved || !a.removedOn) && (!wanted || wanted.has(a.vehicleId)) && types.has(a.assetTypeId))
    .map((a) => {
      const t = types.get(a.assetTypeId);
      return {
        id: a.id,
        vehicleId: a.vehicleId,
        assetTypeId: a.assetTypeId,
        typeName: t.name,
        typeCode: t.code,
        warnDays: t.warnDays ?? 60,
        safetyCritical: !!t.safetyCritical,
        typeSort: t.sortOrder ?? 0,
        position: a.position ?? null,
        serialNumber: a.serialNumber ?? null,
        fittedOn: a.fittedOn ?? null,
        lastCheckedOn: a.lastCheckedOn ?? null,
        expiresOn: a.expiresOn ?? null,
        note: a.note ?? null,
        removedOn: a.removedOn ?? null,
      };
    })
    .sort((a, b) => a.vehicleId - b.vehicleId
      || (a.removedOn ? 1 : 0) - (b.removedOn ? 1 : 0)
      || a.typeSort - b.typeSort || a.typeName.localeCompare(b.typeName)
      || String(a.position ?? '').localeCompare(String(b.position ?? '')) || a.id - b.id)
    .map(({ typeSort, ...a }) => a);
}

// ── Postings ───────────────────────────────────────────────────────────────

export function postingsBetween(state, from, to) {
  const out = [];
  for (const [key, p] of state.post) {
    if (p.typeId == null && !p.time && !p.detail) continue;
    const { vehicleId, date } = splitCellKey(key);
    if (date < from || date > to) continue;
    out.push({ vehicleId, date, typeId: p.typeId ?? null, time: p.time ?? null, detail: p.detail ?? null });
  }
  return out.sort((a, b) => a.vehicleId - b.vehicleId || a.date.localeCompare(b.date));
}

export { live };
