// Changes, and how everyone's changes combine into one fleet.
//
// Each person writes their changes to their own file, and nobody else ever
// writes to it. That is what lets OneDrive or SharePoint sync the folder
// without ever making a "conflict copy": no file has two writers.
//
// A change ("op") is one thing someone did: set these fields on these records.
//
//   { seq: 12, at: "2026-12-17T15:04:05.123Z", by: "tom-k3x9", what: "plan.update",
//     changes: [["alloc", "1734000000000123|2026-12-18", { code: "T1", note: null }]] }
//
// There is no delete: removing a record sets `deleted: true`, so a computer
// that has been offline for a week cannot bring it back by accident, and a
// plan cell that was cleared can be filled again later.
//
// Building the fleet: start from the newest snapshot, apply every change it
// does not already hold in (time, author, sequence) order, field by field. The
// later change to a field wins. Every computer sorts the same changes the same
// way, so every computer ends up with the same fleet.

export const CHANGES_FORMAT = 'fleet-changes';
export const SNAPSHOT_FORMAT = 'fleet-snapshot';
export const FORMAT_VERSION = 1;

/** The kinds of record a change may touch. Anything else in a file is ignored. */
export const COLLECTIONS = [
  'settings', 'teams', 'vehicles', 'codes', 'postingTypes', 'assetTypes', 'assets',
  'lockdowns', 'holidays', 'offroad', 'offroadEvents', 'alloc', 'post',
  'mileage', // one reading per vehicle per week, "vehicleId|monday"
];
const KNOWN = new Set(COLLECTIONS);

// Field names that would reach an object's prototype, and so could change how
// the app itself behaves, are never accepted from a file.
const UNSAFE = new Set(['__proto__', 'prototype', 'constructor']);

/** Two changes by different people to the same field this close together are a clash. */
export const CLASH_MS = 2 * 60_000;

// ── Identifiers ────────────────────────────────────────────────────────────

let lastId = 0;
/**
 * A new record id: the time in milliseconds × 1000 plus a random 0–999. Still a
 * safe integer, so ids stay numbers, and two people would have to create a
 * record in the same millisecond and draw the same number to collide.
 */
export function newId(now = Date.now()) {
  let id = now * 1000 + Math.floor(Math.random() * 1000);
  if (id <= lastId) id = lastId + 1;
  lastId = id;
  return id;
}

/** A short, file-name-safe id for a person on one computer: "sarah-p2k7". */
export function memberId(name) {
  const base = String(name || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'member';
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `${base}-${[...bytes].map((b) => chars[b % chars.length]).join('')}`;
}

export const isMemberId = (s) => typeof s === 'string' && /^[a-z0-9-]{1,40}$/.test(s);

// ── State ──────────────────────────────────────────────────────────────────

/** The fleet: for each collection, a Map from record key to record. */
export function emptyState() {
  return Object.fromEntries(COLLECTIONS.map((c) => [c, new Map()]));
}

export function stateToJSON(state) {
  return Object.fromEntries(COLLECTIONS.map((c) => [c, Object.fromEntries(state[c])]));
}

export function stateFromJSON(obj) {
  const state = emptyState();
  if (!obj || typeof obj !== 'object') return state;
  for (const c of COLLECTIONS) {
    const recs = obj[c];
    if (!recs || typeof recs !== 'object') continue;
    for (const [key, fields] of Object.entries(recs)) {
      const clean = cleanFields(fields);
      if (clean) state[c].set(key, clean);
    }
  }
  return state;
}

function cleanFields(fields) {
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return null;
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if (UNSAFE.has(k)) continue;
    out[k] = v;
  }
  return out;
}

// ── Changes ────────────────────────────────────────────────────────────────

export const compareOps = (a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1
  : a.by < b.by ? -1 : a.by > b.by ? 1
    : a.seq - b.seq);

/** A change read from a file, made safe; null if it is not one. */
export function cleanOp(op, by) {
  if (!op || typeof op !== 'object') return null;
  if (!Number.isInteger(op.seq) || op.seq < 1) return null;
  if (typeof op.at !== 'string' || Number.isNaN(Date.parse(op.at))) return null;
  if (!Array.isArray(op.changes)) return null;
  const changes = [];
  for (const ch of op.changes) {
    if (!Array.isArray(ch) || ch.length !== 3) continue;
    const [coll, rec, fields] = ch;
    if (!KNOWN.has(coll)) continue;
    if (typeof rec !== 'string' && typeof rec !== 'number') continue;
    const clean = cleanFields(fields);
    if (clean) changes.push([coll, String(rec), clean]);
  }
  return {
    seq: op.seq,
    at: op.at,
    by,
    what: typeof op.what === 'string' ? op.what.slice(0, 80) : '',
    changes,
  };
}

const sameValue = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

// ── The archive ────────────────────────────────────────────────────────────
//
// The plan and postings before `settings.archivedBefore` have been moved into
// archive files (see archive.js) and are no longer part of the live fleet.
// Every computer drops them as it applies the change that moves the date on,
// and ignores any change to those days that arrives later (someone who was
// offline, say): an archived period is closed. The date only ever moves
// forward, so two people archiving at once cannot bring old days back.

/** Collections keyed "vehicleId|date", which the archive takes. */
export const DATED = ['alloc', 'post'];
const DATED_SET = new Set(DATED);
export const dateOfKey = (key) => key.slice(key.indexOf('|') + 1);
export const archivedBefore = (state) => state.settings.get('main')?.archivedBefore || null;

/** Drop the dated records before `before` from the live fleet. */
export function pruneArchived(state, before) {
  if (!before) return 0;
  let n = 0;
  for (const coll of DATED) {
    for (const key of [...state[coll].keys()]) {
      if (dateOfKey(key) < before) { state[coll].delete(key); n++; }
    }
  }
  return n;
}

/**
 * Apply one change to the fleet, in place.
 *
 * With `prov`, a Map that remembers who last set each field, it also notes
 * clashes: a field two different people set within CLASH_MS of each other to
 * different values, where one of them is `me`.
 */
export function applyOp(state, op, { prov = null, clashes = null, me = null } = {}) {
  const before = archivedBefore(state);
  let moved = null;
  for (let [coll, rec, fields] of op.changes) {
    if (before && DATED_SET.has(coll) && dateOfKey(rec) < before) continue; // an archived day
    if (coll === 'settings' && rec === 'main' && 'archivedBefore' in fields) {
      const want = fields.archivedBefore;
      if (typeof want !== 'string' || (before && want <= before)) {
        fields = { ...fields };
        delete fields.archivedBefore; // never backwards
      } else moved = want;
    }
    const m = state[coll];
    let r = m.get(rec);
    if (!r) {
      r = {};
      m.set(rec, r);
    }
    for (const [field, value] of Object.entries(fields)) {
      if (prov) {
        const k = `${coll}\u0000${rec}\u0000${field}`;
        const p = prov.get(k);
        if (clashes && p && p.by !== op.by && (p.by === me || op.by === me)
          && Math.abs(Date.parse(op.at) - Date.parse(p.at)) < CLASH_MS && !sameValue(p.value, value)) {
          clashes.push({
            coll, rec, field,
            earlier: { by: p.by, at: p.at, value: p.value },
            later: { by: op.by, at: op.at, value },
          });
        }
        prov.set(k, { by: op.by, at: op.at, value });
      }
      r[field] = value;
    }
  }
  if (moved) pruneArchived(state, moved);
}

/**
 * Build the fleet from a snapshot and everyone's change files.
 *
 * @param snapshot  { upTo: { memberId: seq }, state } or null
 * @param files     [{ member: { id, name }, ops: [...] }]
 * @param me        this person's member id, for clash notes
 * @returns { state, clashes, ops, upTo, members }
 *   ops   — the changes applied on top of the snapshot, in order
 *   upTo  — for each member, the highest change number seen
 */
export function merge({ snapshot = null, files = [], me = null } = {}) {
  const state = stateFromJSON(snapshot?.state);
  const base = snapshot?.upTo && typeof snapshot.upTo === 'object' ? snapshot.upTo : {};
  const upTo = {};
  for (const [k, v] of Object.entries(base)) if (isMemberId(k) && Number.isInteger(v)) upTo[k] = v;

  const members = new Map();
  const ops = [];
  for (const f of files) {
    const id = f?.member?.id;
    if (!isMemberId(id)) continue;
    members.set(id, { id, name: String(f.member.name || id).slice(0, 80) });
    const after = Number.isInteger(base[id]) ? base[id] : 0;
    const seen = new Set();
    for (const raw of Array.isArray(f.ops) ? f.ops : []) {
      const op = cleanOp(raw, id);
      if (!op || op.seq <= after || seen.has(op.seq)) continue;
      seen.add(op.seq);
      ops.push(op);
      if (!(op.seq <= (upTo[id] ?? 0))) upTo[id] = op.seq;
    }
  }
  ops.sort(compareOps);

  const prov = new Map();
  const clashes = [];
  for (const op of ops) applyOp(state, op, { prov, clashes, me });
  return { state, clashes, ops, upTo, members };
}

/** A snapshot of the fleet, to store so change files can be trimmed. */
export function makeSnapshot({ state, upTo, by, gen = 1, at = new Date().toISOString() }) {
  return { format: SNAPSHOT_FORMAT, version: FORMAT_VERSION, gen, madeBy: by, madeAt: at, upTo: { ...upTo }, state: stateToJSON(state) };
}

/** Whether a parsed file is a snapshot this version can read. */
export const isSnapshot = (o) => o?.format === SNAPSHOT_FORMAT && o.version === FORMAT_VERSION
  && o.upTo && typeof o.upTo === 'object' && o.state && typeof o.state === 'object';

/** The snapshot to build from: the highest generation, then the newest. */
export function pickSnapshot(snapshots) {
  return snapshots.filter(isSnapshot).sort((a, b) => (b.gen || 0) - (a.gen || 0)
    || String(b.madeAt).localeCompare(String(a.madeAt)))[0] || null;
}

/** How long a change stays in its author's file after a snapshot holds it. */
export const KEEP_AFTER_SNAPSHOT_MS = 14 * 24 * 3600_000;

/**
 * The changes a person keeps in their own file. They may drop those the
 * snapshot already holds, once old enough that every computer will long since
 * have seen them. Keeping two weeks means a slow sync, or two snapshots made at
 * once, can never lose a change.
 */
export function opsToKeep(ops, snapshot, me, now = Date.now()) {
  const upTo = snapshot?.upTo?.[me];
  if (!Number.isInteger(upTo)) return ops;
  return ops.filter((op) => !(op.seq <= upTo && now - Date.parse(op.at) > KEEP_AFTER_SNAPSHOT_MS));
}
