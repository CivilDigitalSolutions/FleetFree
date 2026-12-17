// Fleet's API, answered inside the browser.
//
// The views were written against Fleet's server API, and they still call it:
// get('/plan?from=…'), put('/allocations', …). This module answers those same
// requests from the fleet in memory, with the same checks the server made,
// and records every change through store.commit(). So the views did not have
// to change, and the rules stay where they were tested.
//
// There are no accounts. Everyone who can open the team folder can edit, and
// the people who only need to look get the published spreadsheet instead.
// Changes still carry the name of whoever made them, so every off-road booking
// and plan change shows who did it.

import { isValidIso, daysBetween, eachDate, addDays, today as localToday } from '../core/dates.js';
import { assetStatus, unfitReasons } from '../core/assets-rules.js';
import {
  ACTION_RESULT, ACTIVE_STATUSES, STATUSES, STATUS_LABELS, offroadActions, offroadBreakdown,
  offroadPlan, validateRequestDates, lockdownsFor, reasonFor,
} from '../core/offroad-rules.js';
import {
  DUE_DATES, DUE_FIELDS, MAX_MILES, HISTORY_WEEKS, dueStatus, readingsByVehicle, serviceFor, usageHistory, weekOf, mileageKey,
} from '../core/tracker.js';
import { DEFAULT_AVAILABILITY_CODES, DEFAULT_POSTING_TYPES, DEFAULT_ASSET_TYPES } from '../core/defaults.js';
import {
  HttpError, bad, forbidden, notFound, conflict, str, optInt, id, colour, Download,
} from './http.js';
import { makeSnapshot, archivedBefore } from './ops.js';
import {
  buildArchive, archiveSheets, archiveProblem, countBefore, earliestDay, isArchive, KEEP_DAYS,
} from './archive.js';
import { writeXlsx } from '../sheets/xlsx.js';
import {
  readRange, listTeams, listCodes, codeIndex, listPostingTypes, listAssetTypes, offroadReasons,
  lockdownsBetween, holidaysBetween, listVehicles, findVehicle, allocationsBetween, allocationChanges,
  teamAvailability, assetsForVehicles, postingsBetween, settings, cellKey, codeAt, live, backupPublishers,
} from './queries.js';
import { spreadsheetRoutes } from '../sheets/routes.js';

export const MAX_CHANGES = 20_000;
const MAX_POSTING_CHANGES = 5000;
const MAX_POSTING_RANGE = 62;
const CATEGORIES = ['duty', 'spare', 'offroad', 'other'];
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,11}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function nonNegative(v, what) {
  const n = optInt(v);
  if (Number.isNaN(n) || (n != null && n < 0)) throw bad(`${what} must be a whole number`);
  return n;
}

function optDate(v, what) {
  if (v == null || v === '') return null;
  if (!isValidIso(v)) throw bad(`${what} must be YYYY-MM-DD`);
  return v;
}

const lower = (s) => String(s ?? '').toLowerCase();

/** The reference data a new fleet starts with, as store changes. */
export function seedChanges(newId, name = 'Fleet') {
  const changes = [['settings', 'main', { name: String(name).slice(0, 80) || 'Fleet' }]];
  DEFAULT_AVAILABILITY_CODES.forEach((c, i) => {
    const cid = newId();
    changes.push(['codes', cid, { id: cid, code: c.code, label: c.label, category: c.category, color: c.color, private: !!c.private, sortOrder: i }]);
  });
  DEFAULT_POSTING_TYPES.forEach((t, i) => {
    const tid = newId();
    changes.push(['postingTypes', tid, { id: tid, name: t.name, short: t.short, color: t.color, sortOrder: i, active: true }]);
  });
  DEFAULT_ASSET_TYPES.forEach((a, i) => {
    const aid = newId();
    changes.push(['assetTypes', aid, { id: aid, code: a.code, name: a.name, warnDays: a.warn_days, safetyCritical: a.safety_critical, sortOrder: i, active: true }]);
  });
  return changes;
}

/**
 * @param store   the Store
 * @param emit    (event) => void, told what changed: { type: 'plan' | 'setup' | ... }
 * @param today   () => ISO date, for tests
 */
export function createService(store, { emit = () => {}, today = localToday } = {}) {
  const routes = [];
  const on = (method, pattern, fn) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; })}$`);
    routes.push({ method, re, keys, fn });
  };
  const S = () => store.state;
  const commit = (what, changes) => store.commit(what, changes);

  const me = () => {
    const teamIds = listTeams(S()).map((t) => t.id);
    return {
      id: store.me.id,
      name: store.me.name,
      email: '',
      // Everyone with the folder edits everything. The roles below are what
      // the shared rules (offroad-rules.js) expect of a full editor.
      role: 'admin',
      teamId: null,
      teamIds,
      ledTeamIds: teamIds,
      plannerSupervisor: true,
    };
  };

  // ── Meta ─────────────────────────────────────────────────────────────────

  on('GET', '/meta', () => {
    const s = settings(S());
    return {
      organisation: { name: s.name, slug: slug(s.name) },
      user: me(),
      codes: listCodes(S()),
      postingTypes: listPostingTypes(S()),
      assetTypes: listAssetTypes(S()),
      offroadReasons: offroadReasons(),
      team: teamInfo(),
    };
  });

  const teamInfo = () => {
    const s = settings(S());
    const lastChange = new Map();
    for (const op of store.ops) lastChange.set(op.by, op.at);
    const members = [...store.members.values()].map((m) => ({ ...m, lastChange: lastChange.get(m.id) || null, you: m.id === store.me.id }));
    if (!members.some((m) => m.you)) members.push({ ...store.me, lastChange: null, you: true });
    return {
      kind: store.backend.kind,
      label: store.backend.label,
      me: store.me,
      members: members.sort((a, b) => a.name.localeCompare(b.name)),
      settings: s,
      isPublisher: s.publisher === store.me.id,
      isBackupPublisher: backupPublishers(s).includes(store.me.id),
      publisherName: s.publisher ? store.memberName(s.publisher) : null,
      backupPublishers: backupPublishers(s).map((id) => ({ id, name: store.memberName(id) })),
      snapshot: store.snapshot ? { madeAt: store.snapshot.madeAt, madeBy: store.memberName(store.snapshot.madeBy), gen: store.snapshot.gen } : null,
      pendingChanges: store.ops.length,
    };
  };

  on('GET', '/team', () => teamInfo());

  on('PUT', '/settings', ({ body: b = {} }) => {
    const cur = settings(S());
    const fields = {};
    if ('name' in b) {
      const name = str(b.name, 80);
      if (!name) throw bad('Give the fleet a name');
      fields.name = name;
    }
    if ('publisher' in b) {
      const p = b.publisher || null;
      if (p && !store.members.has(p) && p !== store.me.id) throw bad('Unknown team member');
      fields.publisher = p;
    }
    if ('backupPublishers' in b) {
      const list = (Array.isArray(b.backupPublishers) ? b.backupPublishers : String(b.backupPublishers || '').split(','))
        .map((x) => String(x).trim()).filter(Boolean);
      for (const p of list) if (!store.members.has(p) && p !== store.me.id) throw bad('Unknown team member');
      const primary = 'publisher' in fields ? fields.publisher : cur.publisher;
      fields.backupPublishers = [...new Set(list)].filter((p) => p !== primary).slice(0, 5).join(',');
    }
    if ('publishFile' in b) {
      let f = str(b.publishFile, 80).replace(/[\\/:*?"<>|]/g, '');
      if (!f) throw bad('Give the published file a name');
      if (!/\.xlsx$/i.test(f)) f += '.xlsx';
      fields.publishFile = f;
    }
    for (const [k, max] of [['publishWeeksBack', 8], ['publishWeeksAhead', 52]]) {
      if (k in b) {
        const n = optInt(b[k]);
        if (Number.isNaN(n) || n == null || n < 0 || n > max) throw bad(`Weeks must be between 0 and ${max}`);
        fields[k] = n;
      }
    }
    const changed = Object.fromEntries(Object.entries(fields).filter(([k, v]) => cur[k] !== v));
    if (Object.keys(changed).length) commit('settings.update', [['settings', 'main', changed]]);
    emit({ type: 'setup' });
    return { ok: true };
  });

  // ── The plan ─────────────────────────────────────────────────────────────

  on('GET', '/plan', async ({ query }) => {
    const { from, to } = readRange(query);
    const now = today();
    const before = archivedBefore(S());
    // Archived days come from the archive files, read-only.
    const P = before && from < before ? await withArchived(from, to) : S();
    const teams = listTeams(S());
    const vehicles = listVehicles(S());
    const active = new Set(vehicles.map((v) => v.id));
    const allocations = allocationsBetween(P, from, to)
      .filter((a) => active.has(a.vehicleId))
      .sort((a, b) => a.vehicleId - b.vehicleId || a.date.localeCompare(b.date))
      .map((a) => (a.note ? [a.vehicleId, a.date, a.code, a.note] : [a.vehicleId, a.date, a.code]));

    const available = teamAvailability(P, from, to);
    const dates = eachDate(from, to);
    const counts = {};
    const below = {};
    for (const t of teams) {
      counts[t.id] = dates.map((d) => available.get(`${t.id}|${d}`) ?? 0);
      if (t.minAvailable != null) {
        const short = dates.filter((d, i) => counts[t.id][i] < t.minAvailable);
        if (short.length) below[t.id] = short;
      }
    }
    const byVehicle = new Map();
    for (const a of assetsForVehicles(S(), [...active])) {
      if (!byVehicle.has(a.vehicleId)) byVehicle.set(a.vehicleId, []);
      byVehicle.get(a.vehicleId).push(a);
    }
    const unfit = {};
    for (const v of vehicles) {
      const reasons = unfitReasons(byVehicle.get(v.id) || [], now);
      if (reasons.length) unfit[v.id] = reasons;
    }
    // Each vehicle's items, one summary per item type, for the plan's item
    // columns: how many it carries, the worst state among them, and the
    // earliest expiry.
    const RANK = { expired: 3, due: 2, ok: 1 };
    const items = {};
    for (const [vid, list] of byVehicle) {
      const per = {};
      for (const a of list) {
        const st = assetStatus(a.expiresOn, a.warnDays, now);
        const p = per[a.assetTypeId] ??= { n: 0, status: null, next: null, positions: [] };
        p.n++;
        if (st && (RANK[st] > (RANK[p.status] || 0))) p.status = st;
        if (a.expiresOn && (!p.next || a.expiresOn < p.next)) p.next = a.expiresOn;
        if (a.position) p.positions.push(a.position);
      }
      items[vid] = per;
    }
    const itemTypes = listAssetTypes(S()).filter((t) => t.active)
      .map((t) => ({ id: t.id, code: t.code || t.name.slice(0, 3), name: t.name, safetyCritical: t.safetyCritical }));
    return {
      from, to, today: now, teams, vehicles, allocations, counts, below, unfit, items, itemTypes,
      // Miles to the next service, for the amber and red row flags.
      service: serviceMap(),
      trackerColumns: DUE_DATES.map(([field, label]) => ({ field, label })),
      archivedBefore: before,
      archiveMissing: P.archiveMissing || false,
      holidays: holidaysBetween(S(), from, to),
      lockdowns: lockdownsBetween(S(), from, to),
    };
  });

  const knownVehicleIds = () => new Set(live(S(), 'vehicles').map((v) => v.id));

  on('PUT', '/allocations', ({ body }) => {
    const changes = body?.changes;
    if (!Array.isArray(changes) || !changes.length) throw bad('No changes sent');
    if (changes.length > MAX_CHANGES) throw bad(`At most ${MAX_CHANGES} changes at a time`);
    const { byLower } = codeIndex(S());
    const known = knownVehicleIds();
    let min = null;
    let max = null;
    const cells = changes.map((ch, i) => {
      const vehicleId = Number(ch?.vehicleId);
      if (!known.has(vehicleId)) throw bad(`Change ${i + 1}: unknown vehicle`);
      if (!isValidIso(ch.date)) throw bad(`Change ${i + 1}: date must be YYYY-MM-DD`);
      notArchived(ch.date);
      const typed = str(ch.code, 20);
      let code = null;
      if (typed) {
        const found = byLower.get(typed.toLowerCase());
        if (!found) throw bad(`Change ${i + 1}: unknown code "${typed}"`);
        code = found.code;
      }
      if (!min || ch.date < min) min = ch.date;
      if (!max || ch.date > max) max = ch.date;
      return { vehicleId, date: ch.date, code, note: str(ch.note, 500) || null };
    });
    const { changes: out, set, cleared } = allocationChanges(S(), cells);
    commit('plan.update', out);
    emit({ type: 'plan', from: min, to: max });
    return { ok: true, set, cleared };
  });

  on('POST', '/allocations/pattern', ({ body: b = {} }) => {
    const { from, to } = readRange(b);
    notArchived(from);
    const vehicles = Array.isArray(b.vehicleIds) ? b.vehicleIds.map(Number) : [];
    if (!vehicles.length) throw bad('Choose at least one vehicle');
    const pattern = Array.isArray(b.pattern) ? b.pattern.map((p) => str(p, 20)) : [];
    if (!pattern.length || pattern.length > 366) throw bad('The pattern must have between 1 and 366 days');
    const offset = Number.isInteger(b.offset) ? b.offset : 0;
    const { byLower } = codeIndex(S());
    const resolved = pattern.map((p) => {
      if (!p) return null;
      const found = byLower.get(p.toLowerCase());
      if (!found) throw bad(`Unknown code "${p}"`);
      return found.code;
    });
    const known = knownVehicleIds();
    for (const v of vehicles) if (!known.has(v)) throw bad('Unknown vehicle');
    const cells = [];
    for (const vehicleId of vehicles) {
      for (const date of eachDate(from, to)) {
        const i = ((daysBetween(from, date) + offset) % resolved.length + resolved.length) % resolved.length;
        if (resolved[i] != null) cells.push({ vehicleId, date, code: resolved[i], note: null });
      }
    }
    if (cells.length > MAX_CHANGES) throw bad(`That would change ${cells.length} cells; the limit is ${MAX_CHANGES}`);
    const { changes, set, cleared } = allocationChanges(S(), cells, { overwrite: b.overwrite !== false });
    commit('plan.pattern', changes);
    emit({ type: 'plan', from, to });
    return { ok: true, set, cleared };
  });

  // ── Teams ────────────────────────────────────────────────────────────────

  on('GET', '/teams', () => listTeams(S()));

  const teamBody = (b = {}, exceptId = null) => {
    const name = str(b.name, 80);
    if (!name) throw bad('Give the team a name');
    if (live(S(), 'teams').some((t) => t.id !== exceptId && lower(t.name) === lower(name))) {
      throw conflict(`There is already a team called ${name}`);
    }
    return {
      name,
      sortOrder: nonNegative(b.sortOrder, 'Sort order') ?? 0,
      establishment: nonNegative(b.establishment, 'Establishment') ?? 0,
      minAvailable: nonNegative(b.minAvailable, 'Minimum available'),
      color: colour(b.color),
    };
  };

  on('POST', '/teams', ({ body }) => {
    const fields = teamBody(body);
    const tid = store.newId();
    commit('team.create', [['teams', tid, { id: tid, ...fields }]]);
    emit({ type: 'setup' });
    return { id: tid };
  });

  const mustExist = (coll, rid, what) => {
    const r = S()[coll].get(String(rid));
    if (!r || r.deleted) throw notFound(`No such ${what}`);
    return r;
  };

  on('PUT', '/teams/:id', ({ params, body }) => {
    const tid = id(params.id);
    mustExist('teams', tid, 'team');
    commit('team.update', [['teams', tid, teamBody(body, tid)]]);
    emit({ type: 'setup' });
    return { ok: true };
  });

  on('DELETE', '/teams/:id', ({ params }) => {
    const tid = id(params.id);
    mustExist('teams', tid, 'team');
    if (listVehicles(S()).some((v) => v.teamId === tid)) throw conflict('Move this team\'s vehicles to another team first');
    commit('team.delete', [['teams', tid, { deleted: true }]]);
    emit({ type: 'setup' });
    return { ok: true };
  });

  // ── Vehicles ─────────────────────────────────────────────────────────────

  on('GET', '/vehicles', ({ query }) => listVehicles(S(), { includeRetired: query.all === '1' }));

  on('GET', '/vehicles/:id', ({ params }) => {
    const v = findVehicle(S(), id(params.id));
    if (!v) throw notFound('No such vehicle');
    return v;
  });

  const vehicleBody = (b = {}, exceptId = null) => {
    const fleetNumber = str(b.fleetNumber, 40);
    if (!fleetNumber) throw bad('Give the vehicle a fleet number');
    const teamId = b.teamId == null || b.teamId === '' ? null : id(b.teamId, 'team');
    if (teamId) mustExist('teams', teamId, 'team');
    // Registrations are stored as written on the plate, without spaces, so
    // "AB12 CDE" and "ab12cde" are the same vehicle.
    const registration = str(b.registration, 20).replace(/\s+/g, '').toUpperCase() || null;
    const others = live(S(), 'vehicles').filter((v) => v.id !== exceptId);
    if (others.some((v) => lower(v.fleetNumber) === lower(fleetNumber))) throw conflict(`Fleet number ${fleetNumber} is already in use`);
    if (registration && others.some((v) => lower(v.registration) === lower(registration))) {
      throw conflict(`Registration ${registration} is already on another vehicle`);
    }
    return {
      fleetNumber,
      registration,
      make: str(b.make, 60) || null,
      model: str(b.model, 60) || null,
      vehicleType: str(b.vehicleType, 60) || null,
      identifier: str(b.identifier ?? b.vin, 40) || null,
      vin: null, // replaced by identifier
      location: str(b.location, 80) || null,
      teamId,
      sortOrder: nonNegative(b.sortOrder, 'Sort order') ?? 0,
      inServiceOn: optDate(b.inServiceOn, 'In service date'),
      active: b.active !== false,
      restricted: !!b.restricted,
      note: str(b.note, 1000) || null,
    };
  };

  on('POST', '/vehicles', ({ body }) => {
    const fields = vehicleBody(body);
    const vid = store.newId();
    commit('vehicle.create', [['vehicles', vid, { id: vid, ...fields }]]);
    emit({ type: 'setup' });
    return { id: vid };
  });

  // Vehicles are never deleted: one that leaves the fleet is retired, so its
  // history stays.
  on('PUT', '/vehicles/:id', ({ params, body }) => {
    const vid = id(params.id);
    mustExist('vehicles', vid, 'vehicle');
    commit('vehicle.update', [['vehicles', vid, vehicleBody(body, vid)]]);
    emit({ type: 'setup' });
    emit({ type: 'plan' });
    return { ok: true };
  });

  // ── The tracker: service mileage, due dates, weekly mileage ─────────────

  const serviceMap = () => {
    const readings = readingsByVehicle(S());
    const out = {};
    for (const v of listVehicles(S())) {
      const s = serviceFor(v, readings.get(v.id));
      if (s.toGo != null) out[v.id] = { toGo: s.toGo, status: s.status, mileage: s.mileage, serviceMileage: s.serviceMileage };
    }
    return out;
  };

  const trackerRow = (v, readings, now, week = weekOf(now)) => {
    const list = readings.get(v.id) || [];
    // The last HISTORY_WEEKS weeks before this one, and the reading before
    // them, so each week's miles used can be worked out.
    const from = addDays(weekOf(now), -7 * (HISTORY_WEEKS + 1));
    const weekly = {};
    for (const r of list) if (r.week >= from) weekly[r.week] = r.miles;
    return {
      ...v,
      weekly,
      service: serviceFor(v, list),
      thisWeek: list.find((r) => r.week === week)?.miles ?? null,
      lastWeek: list.filter((r) => r.week < week).at(-1) ?? null,
      due: Object.fromEntries(DUE_FIELDS.map((f) => [f, dueStatus(v[f], now)])),
    };
  };

  // Every vehicle with its tracker figures. `week` picks the week whose
  // mileage is shown for entry (this week unless given).
  on('GET', '/tracker', ({ query }) => {
    const now = today();
    const readings = readingsByVehicle(S());
    const week = query.week && isValidIso(query.week) ? weekOf(query.week) : weekOf(now);
    if (week > weekOf(now)) throw bad('That week has not started');
    return {
      today: now,
      thisWeek: weekOf(now),
      week,
      historyWeeks: Array.from({ length: HISTORY_WEEKS }, (_, i) => addDays(weekOf(now), -7 * (HISTORY_WEEKS - i))),
      teams: listTeams(S()),
      columns: DUE_DATES.map(([field, label]) => ({ field, label })),
      vehicles: listVehicles(S(), { includeRetired: query.retired === '1' }).map((v) => trackerRow(v, readings, now, week)),
    };
  });

  // One or more tracker fields of a vehicle; anything not sent is left alone.
  on('PATCH', '/vehicles/:id/tracker', ({ params, body: b = {} }) => {
    const vid = id(params.id);
    mustExist('vehicles', vid, 'vehicle');
    const out = {};
    const has = (k) => Object.hasOwn(b, k);
    if (has('serviceMileage')) {
      const n = nonNegative(b.serviceMileage, 'Service mileage');
      if (n != null && n > MAX_MILES) throw bad('Service mileage is too large');
      out.serviceMileage = n;
    }
    for (const [f, label] of DUE_DATES) if (has(f)) out[f] = optDate(b[f], label);
    if (has('otherLabel')) out.otherLabel = str(b.otherLabel, 40) || null;
    if (has('note')) out.note = str(b.note, 1000) || null;
    if (has('location')) out.location = str(b.location, 80) || null;
    if (has('identifier')) out.identifier = str(b.identifier, 40) || null;
    if (!Object.keys(out).length) throw bad('Nothing to change');
    commit('vehicle.tracker', [['vehicles', vid, out]]);
    emit({ type: 'setup' });
    emit({ type: 'plan' });
    const row = trackerRow(findVehicle(S(), vid), readingsByVehicle(S()), today(), b.week && isValidIso(b.week) ? weekOf(b.week) : undefined);
    return { ok: true, vehicle: row };
  });

  // The mileage for a week (this week unless one is given). Blank clears it.
  on('PUT', '/mileage', ({ body: b = {} }) => {
    const vid = id(b.vehicleId, 'vehicle');
    mustExist('vehicles', vid, 'vehicle');
    const date = b.week == null || b.week === '' ? today() : b.week;
    if (!isValidIso(date)) throw bad('Week must be YYYY-MM-DD');
    const week = weekOf(date);
    if (week > weekOf(today())) throw bad('Mileage cannot be recorded for a week that has not started');
    const miles = nonNegative(b.miles, 'Mileage');
    if (miles != null && miles > MAX_MILES) throw bad('Mileage is too large');
    const key = mileageKey(vid, week);
    commit('mileage.record', [['mileage', key, miles == null
      ? { deleted: true }
      : { miles, at: new Date().toISOString(), by: store.me.id, deleted: false }]]);
    emit({ type: 'plan' });
    emit({ type: 'mileage', vehicleId: vid });
    const list = readingsByVehicle(S()).get(vid) || [];
    // Odometers only go up: say so if this reading does not fit its neighbours.
    let warning = null;
    if (miles != null) {
      const before = list.filter((r) => r.week < week).at(-1);
      const after = list.find((r) => r.week > week);
      if (before && miles < before.miles) warning = `That is lower than the ${before.miles.toLocaleString()} recorded for the week of ${before.week}`;
      else if (after && miles > after.miles) warning = `That is higher than the ${after.miles.toLocaleString()} recorded for the week of ${after.week}`;
    }
    const v = findVehicle(S(), vid);
    return { ok: true, week, warning, service: serviceFor(v, list) };
  });

  on('GET', '/vehicles/:id/mileage', ({ params }) => {
    const vid = id(params.id);
    const v = findVehicle(S(), vid);
    if (!v) throw notFound('No such vehicle');
    const list = readingsByVehicle(S()).get(vid) || [];
    return {
      vehicle: trackerRow(v, readingsByVehicle(S()), today()),
      history: usageHistory(list).map((r) => ({ ...r, byName: r.by ? store.memberName(r.by) : null })),
    };
  });

  // ── Plan codes ───────────────────────────────────────────────────────────

  on('GET', '/codes', () => listCodes(S()));

  const codeBody = (b = {}) => {
    const label = str(b.label, 80);
    if (!label) throw bad('Give the code a label');
    const category = CATEGORIES.includes(b.category) ? b.category : null;
    if (!category) throw bad(`Category must be one of ${CATEGORIES.join(', ')}`);
    return { label, category, color: colour(b.color, '#d0d7de'), private: !!b.private, sortOrder: nonNegative(b.sortOrder, 'Sort order') ?? 0 };
  };
  const findCode = (code) => live(S(), 'codes').find((c) => c.code === code);

  on('POST', '/codes', ({ body }) => {
    const code = str(body?.code, 12);
    if (!CODE_RE.test(code)) throw bad('Codes are up to 12 letters, digits and hyphens');
    if (live(S(), 'codes').some((c) => lower(c.code) === lower(code))) throw conflict(`The code ${code} already exists`);
    const fields = codeBody(body);
    const cid = store.newId();
    commit('code.create', [['codes', cid, { id: cid, code, ...fields }]]);
    emit({ type: 'setup' });
    return { code };
  });

  // Renaming a code renames it on every plan cell too, as the server's
  // ON UPDATE CASCADE did.
  on('PUT', '/codes/:code', ({ params, body }) => {
    const old = str(params.code, 12);
    const c = findCode(old);
    if (!c) throw notFound('No such code');
    const code = str(body?.code ?? old, 12);
    if (!CODE_RE.test(code)) throw bad('Codes are up to 12 letters, digits and hyphens');
    if (code !== old && live(S(), 'codes').some((x) => x.id !== c.id && lower(x.code) === lower(code))) {
      throw conflict(`The code ${code} already exists`);
    }
    const changes = [['codes', c.id, { code, ...codeBody(body) }]];
    if (code !== old) {
      for (const [key, a] of S().alloc) if (a.code === old) changes.push(['alloc', key, { code }]);
    }
    commit('code.update', changes);
    emit({ type: 'setup' });
    emit({ type: 'plan' });
    return { code };
  });

  on('DELETE', '/codes/:code', ({ params }) => {
    const code = str(params.code, 12);
    const c = findCode(code);
    if (!c) throw notFound('No such code');
    let n = 0;
    for (const a of S().alloc.values()) if (a.code === code) n++;
    if (n) throw conflict(`"${code}" is on the plan ${n} time(s); change those cells first`);
    commit('code.delete', [['codes', c.id, { deleted: true }]]);
    emit({ type: 'setup' });
    return { ok: true };
  });

  // ── Operational lockdowns ────────────────────────────────────────────────

  on('GET', '/lockdowns', ({ query }) => {
    const { from, to } = query.from ? readRange(query, 3660) : { from: '1900-01-01', to: '2999-12-31' };
    return lockdownsBetween(S(), from, to);
  });

  const lockdownBody = (b = {}) => {
    const name = str(b.name, 120);
    if (!name) throw bad('Give the lockdown a name');
    const start = optDate(b.start, 'Start');
    const end = optDate(b.end, 'End');
    if (!start || !end) throw bad('Give a start and an end date');
    if (end < start) throw bad('The end must be on or after the start');
    const teamId = b.teamId == null || b.teamId === '' ? null : id(b.teamId, 'team');
    if (teamId) mustExist('teams', teamId, 'team');
    return { name, start, end, teamId, note: str(b.note, 500) || null };
  };

  on('POST', '/lockdowns', ({ body }) => {
    const fields = lockdownBody(body);
    const lid = store.newId();
    commit('lockdown.create', [['lockdowns', lid, { id: lid, ...fields }]]);
    emit({ type: 'setup' });
    return { id: lid };
  });

  on('PUT', '/lockdowns/:id', ({ params, body }) => {
    const lid = id(params.id);
    mustExist('lockdowns', lid, 'lockdown');
    commit('lockdown.update', [['lockdowns', lid, lockdownBody(body)]]);
    emit({ type: 'setup' });
    return { ok: true };
  });

  on('DELETE', '/lockdowns/:id', ({ params }) => {
    const lid = id(params.id);
    mustExist('lockdowns', lid, 'lockdown');
    commit('lockdown.delete', [['lockdowns', lid, { deleted: true }]]);
    emit({ type: 'setup' });
    return { ok: true };
  });

  // ── Public holidays ──────────────────────────────────────────────────────

  on('PUT', '/holidays/:date', ({ params, body }) => {
    const date = optDate(params.date, 'Date');
    if (!date) throw bad('Date must be YYYY-MM-DD');
    const name = str(body?.name, 80);
    if (!name) throw bad('Give the holiday a name');
    commit('holiday.set', [['holidays', date, { date, name, deleted: false }]]);
    emit({ type: 'setup' });
    emit({ type: 'plan' });
    return { ok: true };
  });

  on('DELETE', '/holidays/:date', ({ params }) => {
    const date = optDate(params.date, 'Date');
    if (S().holidays.get(date)) commit('holiday.delete', [['holidays', date, { deleted: true }]]);
    emit({ type: 'setup' });
    emit({ type: 'plan' });
    return { ok: true };
  });

  // ── Posting types and postings ───────────────────────────────────────────

  on('GET', '/posting-types', () => listPostingTypes(S()));

  const postingTypeBody = (b = {}, exceptId = null) => {
    const name = str(b.name, 80);
    if (!name) throw bad('Give the posting type a name');
    if (live(S(), 'postingTypes').some((t) => t.id !== exceptId && lower(t.name) === lower(name))) {
      throw conflict(`There is already a posting type called ${name}`);
    }
    const sortOrder = optInt(b.sortOrder);
    if (Number.isNaN(sortOrder)) throw bad('Sort order must be a whole number');
    return { name, short: str(b.short, 6).toUpperCase() || null, color: colour(b.color, '#d0d7de'), sortOrder: sortOrder ?? 0, active: b.active !== false };
  };

  on('POST', '/posting-types', ({ body }) => {
    const fields = postingTypeBody(body);
    const tid = store.newId();
    commit('posting-type.create', [['postingTypes', tid, { id: tid, ...fields }]]);
    emit({ type: 'setup' });
    return { id: tid };
  });

  on('PUT', '/posting-types/:id', ({ params, body }) => {
    const tid = id(params.id);
    mustExist('postingTypes', tid, 'posting type');
    commit('posting-type.update', [['postingTypes', tid, postingTypeBody(body, tid)]]);
    emit({ type: 'setup' });
    return { ok: true };
  });

  on('GET', '/postings', async ({ query }) => {
    const { from, to } = readRange(query, MAX_POSTING_RANGE);
    const active = new Set(listVehicles(S()).map((v) => v.id));
    const before = archivedBefore(S());
    const P = before && from < before ? await withArchived(from, to) : S();
    return {
      from,
      to,
      teamIds: null,
      archivedBefore: before,
      types: listPostingTypes(S()),
      postings: postingsBetween(P, from, to).filter((p) => active.has(p.vehicleId))
        .map((p) => ({ ...p, canEdit: !before || p.date >= before })),
    };
  });

  on('PUT', '/postings', ({ body }) => {
    const changes = body?.changes;
    if (!Array.isArray(changes) || !changes.length) throw bad('No changes sent');
    if (changes.length > MAX_POSTING_CHANGES) throw bad(`At most ${MAX_POSTING_CHANGES} changes at a time`);
    const active = new Set(listVehicles(S()).map((v) => v.id));
    const typeIds = new Set(listPostingTypes(S()).filter((t) => t.active).map((t) => t.id));
    let min = null;
    let max = null;
    const out = [];
    for (const [i, ch] of changes.entries()) {
      const vehicleId = Number(ch?.vehicleId);
      if (!active.has(vehicleId)) throw bad(`Change ${i + 1}: unknown vehicle`);
      if (!isValidIso(ch.date)) throw bad(`Change ${i + 1}: date must be YYYY-MM-DD`);
      notArchived(ch.date);
      const typeId = ch.typeId == null || ch.typeId === '' ? null : Number(ch.typeId);
      if (typeId != null && !typeIds.has(typeId)) throw bad(`Change ${i + 1}: unknown posting type`);
      const time = str(ch.time, 5);
      if (time && !TIME_RE.test(time)) throw bad(`Change ${i + 1}: time must be HH:MM`);
      const detail = str(ch.detail, 200);
      out.push(['post', cellKey(vehicleId, ch.date), { typeId, time: time || null, detail: detail || null }]);
      if (!min || ch.date < min) min = ch.date;
      if (!max || ch.date > max) max = ch.date;
    }
    commit('postings.update', out);
    emit({ type: 'postings', from: min, to: max });
    return { ok: true, count: changes.length };
  });

  // ── Tracked items ────────────────────────────────────────────────────────

  on('GET', '/asset-types', () => listAssetTypes(S()));

  const assetTypeBody = (b = {}, exceptId = null) => {
    const code = str(b.code, 12);
    if (!CODE_RE.test(code)) throw bad('Codes are up to 12 letters, digits and hyphens');
    const name = str(b.name, 80);
    if (!name) throw bad('Give the item type a name');
    if (live(S(), 'assetTypes').some((t) => t.id !== exceptId && lower(t.code) === lower(code))) {
      throw conflict(`There is already an item type with the code ${code}`);
    }
    const warnDays = optInt(b.warnDays);
    if (Number.isNaN(warnDays) || (warnDays != null && (warnDays < 0 || warnDays > 3660))) {
      throw bad('Warning period must be a number of days');
    }
    const sortOrder = optInt(b.sortOrder);
    if (Number.isNaN(sortOrder)) throw bad('Sort order must be a whole number');
    return { code, name, warnDays: warnDays ?? 60, safetyCritical: !!b.safetyCritical, sortOrder: sortOrder ?? 0, active: b.active !== false };
  };

  on('POST', '/asset-types', ({ body }) => {
    const fields = assetTypeBody(body);
    const tid = store.newId();
    commit('item-type.create', [['assetTypes', tid, { id: tid, ...fields }]]);
    emit({ type: 'setup' });
    return { id: tid };
  });

  on('PUT', '/asset-types/:id', ({ params, body }) => {
    const tid = id(params.id);
    mustExist('assetTypes', tid, 'item type');
    commit('item-type.update', [['assetTypes', tid, assetTypeBody(body, tid)]]);
    emit({ type: 'setup' });
    return { ok: true };
  });

  const withStatus = (a) => ({ ...a, status: a.removedOn ? null : assetStatus(a.expiresOn, a.warnDays, today()) });

  on('GET', '/vehicles/:id/assets', ({ params, query }) => {
    const v = findVehicle(S(), id(params.id));
    if (!v) throw notFound('No such vehicle');
    return assetsForVehicles(S(), [v.id], { includeRemoved: query.all === '1' }).map(withStatus);
  });

  const assetBody = (b = {}) => ({
    position: str(b.position, 60) || null,
    serialNumber: str(b.serialNumber, 80) || null,
    fittedOn: optDate(b.fittedOn, 'Fitted date'),
    lastCheckedOn: optDate(b.lastCheckedOn, 'Last checked date'),
    expiresOn: optDate(b.expiresOn, 'Expiry date'),
    note: str(b.note, 500) || null,
  });

  on('POST', '/vehicles/:id/assets', ({ params, body }) => {
    const v = findVehicle(S(), id(params.id));
    if (!v) throw notFound('No such vehicle');
    const typeId = id(body?.assetTypeId, 'item type');
    if (!listAssetTypes(S()).some((t) => t.id === typeId && t.active)) throw bad('Unknown item type');
    const aid = store.newId();
    commit('item.create', [['assets', aid, { id: aid, vehicleId: v.id, assetTypeId: typeId, ...assetBody(body), removedOn: null }]]);
    emit({ type: 'assets', vehicleId: v.id });
    return { id: aid };
  });

  const loadAsset = (aid) => {
    const a = S().assets.get(String(aid));
    if (!a || a.deleted) throw notFound('No such item');
    return a;
  };

  on('PUT', '/assets/:id', ({ params, body }) => {
    const a = loadAsset(id(params.id));
    if (a.removedOn) throw bad('That item has been taken off the vehicle');
    commit('item.update', [['assets', a.id, assetBody(body)]]);
    emit({ type: 'assets', vehicleId: a.vehicleId });
    return { ok: true };
  });

  // Taken off, not deleted: when a tyre was fitted and when it came off is
  // exactly what an investigation asks for.
  on('POST', '/assets/:id/remove', ({ params, body }) => {
    const a = loadAsset(id(params.id));
    if (a.removedOn) throw bad('That item has already been taken off');
    const date = optDate(body?.date, 'Date') || today();
    commit('item.remove', [['assets', a.id, { removedOn: date }]]);
    emit({ type: 'assets', vehicleId: a.vehicleId });
    return { ok: true };
  });

  on('GET', '/assets/due', ({ query }) => {
    const within = optInt(query.within);
    if (Number.isNaN(within) || (within != null && (within < 0 || within > 3660))) throw bad('within must be a number of days');
    const now = today();
    const vehicles = new Map(listVehicles(S()).map((v) => [v.id, v]));
    const items = assetsForVehicles(S(), [...vehicles.keys()])
      .filter((a) => a.expiresOn && a.expiresOn <= addDays(now, within ?? a.warnDays))
      .sort((a, b) => a.expiresOn.localeCompare(b.expiresOn)
        || vehicles.get(a.vehicleId).fleetNumber.localeCompare(vehicles.get(b.vehicleId).fleetNumber, 'en', { numeric: true }))
      .map((a) => ({ ...withStatus(a), fleetNumber: vehicles.get(a.vehicleId).fleetNumber, teamId: vehicles.get(a.vehicleId).teamId }));
    return { today: now, until: within != null ? addDays(now, within) : null, items };
  });

  // ── Off-road bookings ────────────────────────────────────────────────────

  const requestOut = (r) => {
    const v = findVehicle(S(), r.vehicleId);
    return {
      id: r.id,
      vehicleId: r.vehicleId,
      fleetNumber: v?.fleetNumber ?? '?',
      teamId: v?.teamId ?? null,
      restricted: !!v?.restricted,
      reasonCode: r.reasonCode,
      start: r.start,
      end: r.end,
      days: r.days ?? 0,
      note: r.note ?? null,
      status: r.status,
      createdAt: r.createdAt,
      createdBy: r.createdBy,
      createdByName: store.memberName(r.createdBy),
      decidedBy: r.decidedBy ?? null,
      decidedAt: r.decidedAt ?? null,
      decisionNote: r.decisionNote ?? null,
      appliedAt: r.appliedAt ?? null,
      appliedCode: r.appliedCode ?? null,
    };
  };

  const withActions = (rows) => {
    if (!rows.length) return rows;
    const from = rows.reduce((m, r) => (r.start < m ? r.start : m), rows[0].start);
    const to = rows.reduce((m, r) => (r.end > m ? r.end : m), rows[0].end);
    const lockdowns = lockdownsBetween(S(), from, to);
    return rows.map((r) => {
      const held = lockdownsFor(lockdowns, r.teamId, r.start, r.end);
      return { ...r, statusLabel: STATUS_LABELS[r.status], reason: reasonFor(r.reasonCode), lockdowns: held, actions: offroadActions(r) };
    });
  };

  const getRequest = (rid) => {
    const r = S().offroad.get(String(rid));
    return r && !r.deleted && r.id != null ? r : null;
  };

  const breakdownFor = (vehicle, start, end) => {
    const { byCode } = codeIndex(S());
    const team = vehicle.teamId ? listTeams(S()).find((t) => t.id === vehicle.teamId) : null;
    const holidays = holidaysBetween(S(), start, end);
    const held = lockdownsFor(lockdownsBetween(S(), start, end), vehicle.teamId, start, end);
    const available = vehicle.teamId ? teamAvailability(S(), start, end, vehicle.teamId) : new Map();
    const result = offroadBreakdown({
      dates: eachDate(start, end),
      codeAt: (d) => codeAt(S(), vehicle.id, d),
      info: (code) => byCode.get(code),
      teamAvailable: vehicle.teamId ? (d) => available.get(`${vehicle.teamId}|${d}`) ?? 0 : null,
      minAvailable: team?.minAvailable ?? null,
      holidayAt: (d) => holidays[d] || null,
      lockdownAt: (d) => held.find((l) => l.start <= d && l.end >= d)?.name || null,
    });
    return { ...result, codes: byCode };
  };

  const clashesWith = (vehicleId, start, end, exceptId = null) => live(S(), 'offroad')
    .filter((r) => r.vehicleId === vehicleId && ACTIVE_STATUSES.includes(r.status) && r.start <= end && r.end >= start && r.id !== exceptId)
    .sort((a, b) => a.start.localeCompare(b.start))
    .map((r) => ({ id: r.id, reasonCode: r.reasonCode, start: r.start, end: r.end, status: r.status }));

  const eventChange = (requestId, action, note = null) => {
    const eid = store.newId();
    return ['offroadEvents', eid, { id: eid, requestId, at: new Date().toISOString(), userId: store.me.id, userName: store.me.name, action, note }];
  };

  on('GET', '/offroad', ({ query }) => {
    const scope = ['current', 'mine', 'all'].includes(query.scope) ? query.scope : 'all';
    const status = query.status && STATUSES.includes(query.status) ? query.status : null;
    let rows = live(S(), 'offroad');
    if (scope === 'mine') rows = rows.filter((r) => r.createdBy === store.me.id);
    // Off the road now or later, and anything from an earlier version still to put on the plan.
    if (scope === 'current') rows = rows.filter((r) => ACTIVE_STATUSES.includes(r.status) && r.end >= today());
    if (status) rows = rows.filter((r) => r.status === status);
    if (query.vehicleId) {
      const vid = id(query.vehicleId, 'vehicle');
      rows = rows.filter((r) => r.vehicleId === vid);
    }
    if (query.from && isValidIso(query.from)) rows = rows.filter((r) => r.end >= query.from);
    if (query.to && isValidIso(query.to)) rows = rows.filter((r) => r.start <= query.to);
    if (scope === 'current') rows.sort((a, b) => a.start.localeCompare(b.start) || a.id - b.id);
    else rows.sort((a, b) => b.start.localeCompare(a.start) || b.id - a.id);
    return withActions(rows.slice(0, 500).map(requestOut));
  });

  // What marking a vehicle off the road would do, before it is done.
  on('GET', '/offroad/preview', ({ query }) => {
    const { vehicle, reason } = readBooking(query);
    const { allocatedDays, coverWarnings, alreadyOffDays } = breakdownFor(vehicle, query.start, query.end);
    const team = vehicle.teamId ? listTeams(S()).find((t) => t.id === vehicle.teamId) : null;
    const lockdowns = lockdownsFor(lockdownsBetween(S(), query.start, query.end), vehicle.teamId, query.start, query.end);
    return {
      allocatedDays, coverWarnings, alreadyOffDays,
      teamName: team?.name ?? null,
      minAvailable: team?.minAvailable ?? null,
      clashes: clashesWith(vehicle.id, query.start, query.end),
      lockdowns: reason.urgency === 'routine' ? lockdowns.map((l) => l.name) : [],
    };
  });

  on('GET', '/offroad/:id', ({ params }) => {
    const raw = getRequest(id(params.id));
    if (!raw) throw notFound('No such booking');
    const [r] = withActions([requestOut(raw)]);
    const vehicle = findVehicle(S(), r.vehicleId);
    const { days, allocatedDays, coverWarnings, alreadyOffDays } = vehicle
      ? breakdownFor(vehicle, r.start, r.end)
      : { days: [], allocatedDays: 0, coverWarnings: 0, alreadyOffDays: 0 };
    const events = live(S(), 'offroadEvents')
      .filter((e) => e.requestId === r.id)
      .sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id)
      .map((e) => ({ at: e.at, userName: e.userName, action: e.action, note: e.note ?? null }));
    return { request: r, days, allocatedDays, coverWarnings, alreadyOffDays, clashes: clashesWith(r.vehicleId, r.start, r.end, r.id), events };
  });

  // The plan changes that put a booking on the plan, and what they replace.
  const planChanges = (vehicle, reasonCode, rid, start, end) => {
    const { days, codes } = breakdownFor(vehicle, start, end);
    if (!codes.has(reasonCode)) throw conflict(`The plan code ${reasonCode} no longer exists; add it again under Manage → Plan codes`);
    const plan = offroadPlan(days, reasonCode, (x) => codes.has(x));
    // [date, previous code, previous note, code written]: what removal restores.
    const snapshot = plan.map(({ date, code: written }) => {
      const prev = S().alloc.get(cellKey(vehicle.id, date));
      return [date, prev?.code ?? null, prev?.note ?? null, written];
    });
    const changes = plan.map((cell) => ['alloc', cellKey(vehicle.id, cell.date), { code: cell.code, note: `Off road #${String(rid).slice(-6)}` }]);
    return { changes, snapshot };
  };

  const readBooking = (b) => {
    const vehicle = findVehicle(S(), id(b.vehicleId, 'vehicle'));
    if (!vehicle || !vehicle.active) throw bad('Unknown vehicle');
    const err = validateRequestDates(b.start, b.end, isValidIso, daysBetween);
    if (err) throw bad(err);
    const reason = reasonFor(b.reasonCode);
    if (!reason) throw bad('Choose a reason');
    notArchived(b.start);
    return { vehicle, reason };
  };

  // Marking a vehicle off the road puts it straight on the plan: no approval.
  on('POST', '/offroad', ({ body: b = {} }) => {
    const { vehicle, reason } = readBooking(b);
    const { allocatedDays } = breakdownFor(vehicle, b.start, b.end);
    const clashes = clashesWith(vehicle.id, b.start, b.end);
    const rid = store.newId();
    const note = str(b.note, 500) || null;
    const now = new Date().toISOString();
    const { changes, snapshot } = planChanges(vehicle, reason.code, rid, b.start, b.end);
    commit('offroad.mark', [
      ...changes,
      ['offroad', rid, {
        id: rid, vehicleId: vehicle.id, reasonCode: reason.code, start: b.start, end: b.end, days: allocatedDays,
        note, status: 'applied', createdAt: now, createdBy: store.me.id,
        appliedBy: store.me.id, appliedAt: now, appliedCode: reason.code, appliedSnapshot: snapshot,
      }],
      eventChange(rid, 'marked', note),
    ]);
    if (changes.length) emit({ type: 'plan', from: b.start, to: b.end });
    emit({ type: 'offroad' });
    const [request] = withActions([requestOut(getRequest(rid))]);
    return { request, clashes };
  });

  on('POST', '/offroad/:id/:action', ({ params, body }) => {
    const action = params.action;
    if (!Object.hasOwn(ACTION_RESULT, action)) throw notFound('Unknown action');
    const raw = getRequest(id(params.id));
    if (!raw) throw notFound('No such booking');
    const [r] = withActions([requestOut(raw)]);
    if (!r.actions[action]) throw conflict(action === 'remove' ? 'This vehicle is already back on the road' : 'That booking is already on the plan or cancelled');
    const note = str(body?.note, 500) || null;
    const now = new Date().toISOString();
    const changes = [];
    let planChanged = false;

    if (action === 'apply') {
      const vehicle = findVehicle(S(), r.vehicleId);
      if (!vehicle) throw bad('Unknown vehicle');
      notArchived(r.start);
      const plan = planChanges(vehicle, r.reasonCode, r.id, r.start, r.end);
      changes.push(...plan.changes);
      changes.push(['offroad', r.id, { status: 'applied', appliedBy: store.me.id, appliedAt: now, appliedCode: r.reasonCode, appliedSnapshot: plan.snapshot }]);
      planChanged = plan.changes.length > 0;
    } else if (action === 'remove') {
      for (const [date, prevCode, prevNote, written] of raw.appliedSnapshot || []) {
        // Only days that still show this booking are restored: if a planner
        // has changed a day since, their change stands.
        if (codeAt(S(), r.vehicleId, date) !== (written ?? raw.appliedCode)) continue;
        changes.push(['alloc', cellKey(r.vehicleId, date), { code: prevCode ?? null, note: prevCode ? prevNote ?? null : null }]);
        planChanged = true;
      }
      changes.push(['offroad', r.id, { status: 'cancelled', removedBy: store.me.id, removedAt: now }]);
    } else {
      changes.push(['offroad', r.id, { status: ACTION_RESULT[action] }]);
    }
    changes.push(eventChange(r.id, action, note));
    commit(`offroad.${action}`, changes);
    if (planChanged) emit({ type: 'plan', from: r.start, to: r.end });
    emit({ type: 'offroad' });
    const [request] = withActions([requestOut(getRequest(r.id))]);
    return { request };
  });

  // ── Archive ──────────────────────────────────────────────────────────────

  const notArchived = (date) => {
    const before = archivedBefore(S());
    if (before && date < before) throw bad(`Days before ${before} are archived and can no longer be changed`);
  };

  const archiveCache = new Map(); // file name -> archive, read once
  async function archives() {
    const names = (await store.backend.listArchives?.().catch(() => [])) || [];
    const out = [];
    for (const name of names) {
      if (!archiveCache.has(name)) {
        try {
          const a = await store.backend.readArchive(name);
          if (isArchive(a)) archiveCache.set(name, a);
        } catch { /* half-synced, most likely: try again next time */ }
      }
      if (archiveCache.has(name)) out.push(archiveCache.get(name));
    }
    return out;
  }

  /**
   * The live fleet with the archived plan and postings between from and to
   * laid back in, for reading only. archiveMissing: some archived days in the
   * range are in no archive this computer can see yet (still syncing).
   */
  async function withArchived(from, to) {
    const all = await archives();
    const list = all.filter((a) => a.from <= to && a.before > from);
    const alloc = new Map(S().alloc);
    const post = new Map(S().post);
    for (const a of list) {
      for (const [vid, d, code, note] of a.alloc) if (d >= from && d <= to) alloc.set(cellKey(vid, d), note ? { code, note } : { code });
      for (const [vid, d, typeId, time, detail] of a.post) if (d >= from && d <= to) post.set(cellKey(vid, d), { typeId, time, detail });
    }
    // No archive file visible at all: OneDrive has not brought them down yet.
    return { ...S(), alloc, post, archiveMissing: !all.length };
  }

  /** A sensible date to archive up to: 1 January of this year, or of last year if this one is too recent. */
  const suggestedCutoff = () => {
    const now = today();
    let y = Number(now.slice(0, 4));
    while (y > 1970 && `${y}-01-01` > addDays(now, -KEEP_DAYS)) y--;
    return `${y}-01-01`;
  };

  on('GET', '/archive', async () => {
    const s = S();
    const suggested = suggestedCutoff();
    return {
      archivedBefore: archivedBefore(s),
      earliest: earliestDay(s),
      live: { plan: s.alloc.size, postings: s.post.size },
      keepDays: KEEP_DAYS,
      latestAllowed: addDays(today(), -KEEP_DAYS),
      suggested,
      suggestedCounts: countBefore(s, suggested),
      archives: (await archives()).map((a) => ({
        from: a.from, before: a.before, madeAt: a.madeAt, madeBy: a.madeBy?.name ?? null, counts: a.counts,
      })),
    };
  });

  on('GET', '/archive/count', ({ query }) => {
    const before = String(query.before || '');
    return { ...countBefore(S(), before), problem: archiveProblem(S(), before, today()) };
  });

  // Write the archive files, then move archivedBefore on, which drops those
  // days from the live fleet on every computer.
  on('POST', '/archive', async ({ body }) => {
    const before = String(body?.before || '');
    const problem = archiveProblem(S(), before, today());
    if (problem) throw bad(problem);
    if (!store.backend.writeArchive) throw bad('This fleet cannot keep archives');
    const { archive, name, base } = buildArchive(S(), {
      before, fleet: { id: store.backend.key, name: settings(S()).name }, by: { id: store.me.id, name: store.me.name },
    });
    await store.backend.writeArchive(name, JSON.stringify(archive));
    let workbook = true;
    try {
      await store.backend.writeArchive(`${base}.xlsx`, await writeXlsx(archiveSheets(archive)));
    } catch {
      workbook = false; // the JSON file is the record; the workbook is a convenience
    }
    archiveCache.set(name, archive);
    commit('archive.make', [['settings', 'main', { archivedBefore: before }]]);
    emit({ type: 'plan' });
    emit({ type: 'postings' });
    emit({ type: 'setup' });
    return { ok: true, name, base, workbook, counts: archive.counts, from: archive.from, before };
  });

  // ── Backup ───────────────────────────────────────────────────────────────

  // The whole fleet as one file, in the same form as a snapshot, so "Start
  // from a backup" can open it.
  on('GET', '/backup', () => {
    const snap = makeSnapshot({ state: S(), upTo: store.upTo || {}, by: store.me.id });
    const name = `${slug(settings(S()).name)}-backup-${today()}.json`;
    return new Download(JSON.stringify(snap), { filename: name, type: 'application/json' });
  });

  // ── History ──────────────────────────────────────────────────────────────

  on('GET', '/audit', ({ query }) => {
    const limit = Math.min(Math.max(optInt(query.limit) || 200, 1), 500);
    const before = optInt(query.before);
    const all = store.ops.map((op, i) => ({ id: i + 1, op }));
    const upto = before && !Number.isNaN(before) ? all.filter((x) => x.id < before) : all;
    return upto.slice(-limit).reverse().map(({ id: rid, op }) => ({
      id: rid,
      at: op.at,
      userName: store.memberName(op.by),
      action: op.what || 'change',
      details: { records: op.changes.length },
    }));
  });

  // ── Spreadsheets ─────────────────────────────────────────────────────────

  spreadsheetRoutes({ on, store, commit, emit, today });

  // ── Dispatch ─────────────────────────────────────────────────────────────

  async function handle(method, path, { body, file } = {}) {
    const url = new URL(path, 'http://fleet.local');
    const query = Object.fromEntries(url.searchParams);
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      // A copy, so a view can never change the fleet by changing what it was given.
      const result = await r.fn({ params, query, body: body === undefined ? undefined : structuredClone(body), file });
      return result;
    }
    throw new HttpError(404, `Not found: ${method} ${url.pathname}`);
  }

  return { handle, routes };
}

export const slug = (name) => String(name || 'fleet').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'fleet';
