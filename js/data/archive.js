// The year-end archive: moving old plan days out of the live fleet.
//
// A fleet keeps everything, but every plan cell and posting is in the snapshot
// every computer reads, so after a few years it slows. Archiving moves the
// plan and postings before a date into two files in the team folder's
// Archive folder:
//
//   archive-2025-01-01-to-2025-12-31.json   for Fleet: read back to show
//                                           those days, read-only, on the plan
//   archive-2025-01-01-to-2025-12-31.xlsx   for people: the plan and postings
//
// Each archive stands alone: it carries the vehicles, teams, codes and posting
// types as they were, so it still reads correctly after vehicles are retired
// or codes renamed. Off-road bookings, items and set-up stay in the live
// fleet; they are small.
//
// The files are written first. Only then does the change go out that moves
// settings.archivedBefore on, which makes every computer drop those days
// (see ops.js). If writing fails, nothing is dropped.

import { DATED, dateOfKey, archivedBefore } from './ops.js';
import { listVehicles, listTeams, listCodes, listPostingTypes } from './queries.js';
import { addDays } from '../core/dates.js';

export const ARCHIVE_FORMAT = 'fleet-archive';
export const ARCHIVE_VERSION = 1;
/** The live fleet always keeps at least this many days before today. */
export const KEEP_DAYS = 90;

/** The earliest plan or posting day in the live fleet, or null. */
export function earliestDay(state) {
  let first = null;
  for (const coll of DATED) {
    for (const key of state[coll].keys()) {
      const d = dateOfKey(key);
      if (!first || d < first) first = d;
    }
  }
  return first;
}

/** How many plan cells and postings the live fleet holds before `before`. */
export function countBefore(state, before) {
  const n = { alloc: 0, post: 0 };
  for (const coll of DATED) for (const key of state[coll].keys()) if (dateOfKey(key) < before) n[coll]++;
  return n;
}

/** Why `before` cannot be archived to, or null if it can. */
export function archiveProblem(state, before, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(before || '')) return 'Choose the date to archive up to';
  const done = archivedBefore(state);
  if (done && before <= done) return `Everything before ${done} is archived already`;
  if (before > addDays(today, -KEEP_DAYS)) return `Keep at least the last ${KEEP_DAYS} days in the live fleet: choose a date on or before ${addDays(today, -KEEP_DAYS)}`;
  const n = countBefore(state, before);
  if (!n.alloc && !n.post) return 'There is nothing in the plan before that date';
  return null;
}

const fileBase = (from, before) => `archive-${from}-to-${addDays(before, -1)}`;

/**
 * The archive of everything dated before `before`, as an object to save as
 * JSON, with its file name. `fleet` is { id, name }; `by` is { id, name }.
 */
export function buildArchive(state, { before, fleet, by, at = new Date().toISOString() }) {
  const from = archivedBefore(state) || earliestDay(state) || before;
  const alloc = [];
  const post = [];
  for (const [key, r] of state.alloc) {
    const d = dateOfKey(key);
    if (d >= before || r.code == null || r.code === '') continue;
    const vid = Number(key.slice(0, key.indexOf('|')));
    alloc.push(r.note ? [vid, d, r.code, r.note] : [vid, d, r.code]);
  }
  for (const [key, r] of state.post) {
    const d = dateOfKey(key);
    if (d >= before || r.typeId == null) continue;
    const vid = Number(key.slice(0, key.indexOf('|')));
    post.push([vid, d, r.typeId, r.time ?? null, r.detail ?? null]);
  }
  const byDate = (a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : a[0] - b[0]);
  alloc.sort(byDate);
  post.sort(byDate);
  const archive = {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    fleet: { id: fleet.id, name: fleet.name },
    from,
    before,
    madeAt: at,
    madeBy: by,
    counts: { plan: alloc.length, postings: post.length },
    vehicles: listVehicles(state, { includeRetired: true }).map((v) => ({
      id: v.id, fleetNumber: v.fleetNumber, registration: v.registration ?? null, teamId: v.teamId ?? null, restricted: !!v.restricted,
    })),
    teams: listTeams(state).map((t) => ({ id: t.id, name: t.name })),
    codes: listCodes(state).map((c) => ({ code: c.code, label: c.label, category: c.category, color: c.color, private: !!c.private })),
    postingTypes: listPostingTypes(state).map((t) => ({ id: t.id, name: t.name })),
    alloc,
    post,
  };
  return { archive, name: `${fileBase(from, before)}.json`, base: fileBase(from, before) };
}

export const isArchive = (o) => o?.format === ARCHIVE_FORMAT && o.version === ARCHIVE_VERSION
  && typeof o.before === 'string' && Array.isArray(o.alloc) && Array.isArray(o.post);

/** The archive as a workbook for people: the plan, a day per column, and the postings. */
export function archiveSheets(a) {
  const vehicles = new Map(a.vehicles.map((v) => [v.id, v]));
  const teams = new Map(a.teams.map((t) => [t.id, t.name]));
  const types = new Map(a.postingTypes.map((t) => [t.id, t.name]));
  const dates = [];
  for (let d = a.from; d < a.before; d = addDays(d, 1)) dates.push(d);
  const col = new Map(dates.map((d, i) => [d, i]));
  const rows = new Map();
  for (const [vid, d, code] of a.alloc) {
    if (!rows.has(vid)) rows.set(vid, new Array(dates.length).fill(null));
    rows.get(vid)[col.get(d)] = code;
  }
  const order = [...rows.keys()].sort((x, y) => String(vehicles.get(x)?.fleetNumber ?? x).localeCompare(String(vehicles.get(y)?.fleetNumber ?? y), undefined, { numeric: true }));
  const plan = {
    name: 'Plan',
    rows: [
      ['Fleet number', 'Registration', 'Team', ...dates],
      ...order.map((vid) => {
        const v = vehicles.get(vid);
        return [v?.fleetNumber ?? `Vehicle ${vid}`, v?.registration ?? null, teams.get(v?.teamId) ?? null, ...rows.get(vid)];
      }),
    ],
    widths: [14, 12, 16, ...dates.map(() => 11)],
    freeze: { rows: 1, cols: 3 },
  };
  const postings = {
    name: 'Postings',
    rows: [
      ['Date', 'Fleet number', 'Registration', 'Posting', 'Time', 'Detail'],
      ...a.post.map(([vid, d, typeId, time, detail]) => {
        const v = vehicles.get(vid);
        return [d, v?.fleetNumber ?? `Vehicle ${vid}`, v?.registration ?? null, types.get(typeId) ?? null, time, detail];
      }),
    ],
    widths: [12, 14, 12, 18, 8, 40],
    freeze: { rows: 1, cols: 0 },
  };
  const key = {
    name: 'Key',
    rows: [['Code', 'Meaning', 'Kind'], ...a.codes.map((c) => [c.code, c.label, c.category])],
    widths: [10, 30, 14],
  };
  const about = {
    name: 'About',
    rows: [
      ['About this archive'],
      ['Fleet', a.fleet.name],
      ['Covers', `${a.from} to ${addDays(a.before, -1)}`],
      ['Archived', a.madeAt.slice(0, 16).replace('T', ' ')],
      ['By', a.madeBy?.name ?? ''],
      ['Plan cells', a.counts.plan],
      ['Postings', a.counts.postings],
      [],
      ['Fleet shows these days, read-only, on its plan. This copy is for people.'],
    ],
    widths: [14, 60],
  };
  return [plan, postings, key, about];
}
