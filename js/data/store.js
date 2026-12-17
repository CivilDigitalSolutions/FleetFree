// The fleet in memory, and keeping it in step with the team.
//
//  - commit() records a change: it is applied at once, kept in IndexedDB
//    straight away (so nothing is lost if the folder cannot be written), and
//    written to this person's change file about a second later.
//  - refresh() looks for colleagues' changes (every few seconds while Fleet is
//    open and visible) and rebuilds the fleet when there are any.
//  - The publisher also keeps the snapshot up to date, so change files can be
//    trimmed, and (see publish.js) writes the read-only spreadsheet.

import {
  merge, applyOp, cleanOp, makeSnapshot, pickSnapshot, opsToKeep, newId,
} from './ops.js';
import { changeFile } from './backends.js';
import { idbGet, idbSet } from './idb.js';

const IDB = { get: idbGet, set: idbSet };

const SAVE_DELAY = 1200;
// The publisher writes a new snapshot after this many changes, or once a week.
const SNAPSHOT_EVERY_OPS = 400;
const SNAPSHOT_EVERY_MS = 7 * 24 * 3600_000;

export class Store extends EventTarget {
  /** kv: where the journal is kept; IndexedDB unless a test gives another. */
  constructor(backend, me, { kv = IDB } = {}) {
    super();
    this.kv = kv;
    this.backend = backend;
    this.me = me; // { id, name }
    this.state = null;
    this.ops = []; // changes applied on top of the snapshot, oldest first
    this.members = new Map();
    this.snapshot = null;
    this.upTo = {};
    this.myOps = [];
    this.lastSeq = 0;
    this.version = 0;
    this.saveTimer = null;
    this.saving = null;
    this.saveError = null;
    this.saveState = 'saved';
    this.data = null;
    this.ackClashes = new Set();
  }

  get journalKey() { return `journal:${this.backend.key}:${this.me.id}`; }

  async open() {
    this.ackClashes = new Set((await this.kv.get(`clashes-seen:${this.backend.key}`)) || []);
    const data = await this.backend.load();
    const disk = data.files.find((f) => f.member.id === this.me.id);
    const journal = await this.kv.get(this.journalKey);
    const top = (f) => Math.max(f?.lastSeq || 0, ...((f?.ops || []).map((o) => o.seq || 0)));
    // The journal is newer when the last write to the folder did not happen,
    // for example because the browser was closed straight after a change.
    const journalAhead = top(journal) > top(disk);
    const mine = journalAhead ? journal : disk;
    this.myOps = (mine?.ops || []).slice();
    // Numbering carries on from the highest change this person ever made,
    // even if every one of them has since been trimmed into the snapshot.
    const inSnapshot = pickSnapshot(data.snapshots)?.upTo?.[this.me.id] || 0;
    this.lastSeq = Math.max(top(mine), inSnapshot);
    this.rebuild(data);
    // Write straight away if the folder is behind, or if this person has no
    // file yet, so colleagues see them in the team.
    if (journalAhead || !disk) this.scheduleSave(0);
    return this;
  }

  /** Rebuild the fleet from what the backend holds, with this person's own changes from memory. */
  rebuild(data = this.data) {
    this.data = data;
    const files = data.files.filter((f) => f.member.id !== this.me.id);
    files.push({ member: this.me, ops: this.myOps });
    this.snapshot = pickSnapshot(data.snapshots);
    const result = merge({ snapshot: this.snapshot, files, me: this.me.id });
    this.state = result.state;
    this.ops = result.ops;
    this.upTo = result.upTo;
    this.members = result.members;
    for (const s of data.snapshots) {
      if (s.madeBy && !this.members.has(s.madeBy)) this.members.set(s.madeBy, { id: s.madeBy, name: s.madeBy });
    }
    this.version++;
    this.trimMine();
    const fresh = result.clashes.filter((c) => !this.ackClashes.has(clashKey(c)));
    if (fresh.length) this.dispatchEvent(new CustomEvent('clashes', { detail: fresh }));
  }

  /** Drop changes the snapshot holds, once they are old enough. */
  trimMine() {
    const keep = opsToKeep(this.myOps, this.snapshot, this.me.id, this.backend.trimNow ? Infinity : Date.now());
    if (keep.length !== this.myOps.length) {
      this.myOps = keep;
      this.scheduleSave();
    }
  }

  /**
   * Record a change. `changes` is [[collection, recordKey, fields], ...].
   * Returns the change as recorded.
   */
  commit(what, changes) {
    if (!changes.length) return null;
    const op = { seq: ++this.lastSeq, at: new Date().toISOString(), what, changes };
    this.myOps.push(op);
    applyOp(this.state, cleanOp(op, this.me.id));
    this.ops.push({ ...op, by: this.me.id });
    this.upTo[this.me.id] = op.seq;
    this.version++;
    this.kv.set(this.journalKey, changeFile(this.me, this.myOps, this.lastSeq)).catch(() => {});
    this.scheduleSave();
    this.setSaveState(this.saveError ? 'failed' : 'pending');
    return op;
  }

  /**
   * Where your changes are, for the save indicator:
   *   'saved'   every change is written to the folder (or this browser)
   *   'pending' the latest are in this browser, about to be written
   *   'saving'  being written now
   *   'failed'  the last write failed; they are safe in this browser, and
   *             Fleet tries again every 15 seconds
   */
  setSaveState(state) {
    this.saveState = state;
    this.dispatchEvent(new CustomEvent('save-state', { detail: { state, at: this.savedAt || null, error: this.saveError || null } }));
  }

  newId() { return newId(); }

  scheduleSave(delay = SAVE_DELAY) {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save().catch(() => {}), delay);
  }

  async save() {
    clearTimeout(this.saveTimer);
    if (this.saving) await this.saving;
    const file = changeFile(this.me, this.myOps, this.lastSeq);
    const upTo = this.lastSeq;
    this.saving = (async () => {
      if (!this.saveError) this.setSaveState('saving');
      try {
        await this.backend.saveMine(file);
        await this.kv.set(this.journalKey, file).catch(() => {});
        this.savedSeq = upTo;
        this.savedAt = new Date();
        if (this.saveError) {
          this.saveError = null;
          this.dispatchEvent(new CustomEvent('saved', { detail: { recovered: true } }));
        }
        this.setSaveState(this.savedSeq >= this.lastSeq ? 'saved' : 'pending');
      } catch (e) {
        this.saveError = e;
        this.dispatchEvent(new CustomEvent('save-failed', { detail: e }));
        this.setSaveState('failed');
        // Kept in IndexedDB meanwhile; try again shortly.
        this.scheduleSave(15_000);
        throw e;
      } finally {
        this.saving = null;
      }
    })();
    return this.saving;
  }

  /** Save now if anything is waiting: before the page closes, or before publishing. */
  async flush() {
    if (this.saveTimer || this.saving) await this.save();
  }

  /** Look for colleagues' changes. Resolves true when there were some. */
  async refresh() {
    const data = await this.backend.poll();
    if (!data) return false;
    const before = this.version;
    this.rebuild(data);
    this.dispatchEvent(new CustomEvent('remote', { detail: { before } }));
    return true;
  }

  /** Whether the publisher should write a new snapshot now. */
  snapshotDue(now = Date.now()) {
    const changes = this.ops.reduce((n, op) => n + op.changes.length, 0);
    if (this.ops.some((op) => op.what === 'archive.make')) return true; // so the snapshot sheds the archived days soon
    if (changes >= SNAPSHOT_EVERY_OPS * 10 || this.ops.length >= SNAPSHOT_EVERY_OPS) return true;
    if (!this.ops.length) return false;
    const madeAt = this.snapshot ? Date.parse(this.snapshot.madeAt) : 0;
    return now - madeAt > SNAPSHOT_EVERY_MS;
  }

  async writeSnapshot() {
    await this.flush();
    // From a fresh merge, so the snapshot is exactly what every computer computes.
    this.rebuild();
    const snap = makeSnapshot({
      state: this.state,
      upTo: this.upTo,
      by: this.me.id,
      gen: (this.snapshot?.gen || 0) + 1,
    });
    await this.backend.saveSnapshot(snap);
    this.data = { ...this.data, snapshots: [...this.data.snapshots.filter((s) => s.madeBy !== this.me.id), snap] };
    this.rebuild();
    return snap;
  }

  async acknowledgeClashes(clashes) {
    for (const c of clashes) this.ackClashes.add(clashKey(c));
    await this.kv.set(`clashes-seen:${this.backend.key}`, [...this.ackClashes].slice(-500)).catch(() => {});
  }

  memberName(id) {
    if (id === this.me.id) return this.me.name;
    return this.members.get(id)?.name || id || '';
  }
}

const clashKey = (c) => `${c.coll}|${c.rec}|${c.field}|${c.later.by}|${c.later.at}`;
