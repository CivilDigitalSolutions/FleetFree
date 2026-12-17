// Opening a fleet, and keeping it in step while it is open.
//
//  - Which fleet: the team folder or "this browser" used last time, kept in
//    IndexedDB, or a new choice.
//  - Who: the name this person gave the first time they opened this fleet on
//    this computer, and the id their change file is named after.
//  - Keeping up: look for colleagues' changes every few seconds while the tab
//    is visible, and when it comes back into view.
//  - The publisher's jobs: write the read-only spreadsheet for viewers a short
//    while after changes stop, and now and then a snapshot so change files
//    stay small. The spreadsheet goes in the team folder, or in a file the
//    publisher chose anywhere on their computer (say a SharePoint library
//    that viewers can only read). That choice is a file handle, kept in this
//    browser for this fleet: it cannot be shared, so it is per computer.

import { Store } from './data/store.js';
import { createService, seedChanges } from './data/service.js';
import {
  folderBackend, browserBackend, inspectFolder, createTeamFolder, BROWSER_TEAM, supportsFolders,
} from './data/backends.js';
import { memberId, COLLECTIONS } from './data/ops.js';
import { idbGet, idbSet, idbDel } from './data/idb.js';
import { settings } from './data/queries.js';
import { publishedSheets } from './sheets/routes.js';
import { writeXlsx } from './sheets/xlsx.js';
import { today } from './core/dates.js';
import { setService, emitApiEvent } from './api.js';

const POLL_MS = 5000;
const PUBLISH_QUIET_MS = 15_000;
const PUBLISH_MIN_GAP_MS = 60_000;
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const RW = { mode: 'readwrite' };

export { supportsFolders };

/** Whether this browser can save the spreadsheet to a file the person chooses (Edge, Chrome). */
export const supportsSaveLocation = () => typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';

/** The publish failed because the browser needs the person's permission again for the chosen file. */
export class NeedsPermission extends Error {
  constructor(name) {
    super(`Fleet needs your permission to keep saving ${name}`);
    this.name = 'NeedsPermission';
  }
}

/** What was open last time: { kind: 'folder', handle, teamId, name } or { kind: 'browser' }. */
export const lastOpened = () => idbGet('last').catch(() => null);
export const forgetLast = () => idbDel('last').catch(() => {});

export async function pickFolder() {
  // id: the picker reopens in the folder chosen last time.
  return window.showDirectoryPicker({ id: 'fleet-team-folder', mode: 'readwrite' });
}

export { inspectFolder };

export async function identityFor(teamId) {
  return idbGet(`member:${teamId}`).catch(() => null);
}

export async function saveIdentity(teamId, name) {
  const me = { id: memberId(name), name: String(name).trim().slice(0, 80) };
  await idbSet(`member:${teamId}`, me);
  return me;
}

/**
 * Every record in a fleet as changes, so a fleet kept in this browser (or a
 * backup) can become the first change in a new team folder.
 */
export function stateToChanges(state) {
  const changes = [];
  for (const coll of COLLECTIONS) {
    for (const [key, fields] of state[coll]) changes.push([coll, key, { ...fields }]);
  }
  return changes;
}

export class Session extends EventTarget {
  constructor(store, backend) {
    super();
    this.store = store;
    this.backend = backend;
    this.timer = null;
    this.publishTimer = null;
    this.lastPublished = 0;
    this.publishError = null;
    this.busy = false;
    this.target = null; // { handle, name, chosenAt }: where the publisher chose to save the spreadsheet
    this.targetReady = idbGet(this.targetKey).then((t) => { this.target = t?.handle ? t : null; }).catch(() => {});
    this.service = createService(store, {
      emit: (ev) => queueMicrotask(() => this.changed(ev, 'local')),
    });
    store.addEventListener('remote', () => {
      for (const type of ['setup', 'plan', 'postings', 'offroad', 'assets']) this.changed({ type }, 'remote');
    });
    store.addEventListener('clashes', (e) => this.dispatchEvent(new CustomEvent('clashes', { detail: e.detail })));
    store.addEventListener('save-failed', (e) => this.dispatchEvent(new CustomEvent('status', { detail: { saveError: e.detail } })));
    store.addEventListener('saved', () => this.dispatchEvent(new CustomEvent('status', { detail: { saveError: null } })));
    setService(this.service);
  }

  get settings() { return settings(this.store.state); }
  get isPublisher() { return this.settings.publisher === this.store.me.id; }
  get targetKey() { return `publishTarget:${this.backend.key}:${this.store.me.id}`; }
  /** Whether this computer writes the spreadsheet: it is the publisher's, and there is somewhere to write it. */
  get canPublish() { return this.isPublisher && (this.backend.kind === 'folder' || !!this.target); }
  /** Where the spreadsheet is saved from this computer. */
  get saveLocation() {
    if (this.target) return { kind: 'chosen', name: this.target.name, chosenAt: this.target.chosenAt };
    if (this.backend.kind === 'folder') return { kind: 'folder', name: this.settings.publishFile };
    return { kind: 'none' };
  }

  /** Ask where to save the spreadsheet, then save it there now. Needs a click. */
  async chooseSaveLocation() {
    if (!supportsSaveLocation()) throw new Error('Choosing where to save needs Microsoft Edge or Google Chrome');
    let handle;
    try {
      handle = await window.showSaveFilePicker({
        id: 'fleet-published',
        suggestedName: this.target?.name || this.settings.publishFile,
        types: [{ description: 'Excel workbook', accept: { [XLSX_TYPE]: ['.xlsx'] } }],
      });
    } catch (e) {
      if (e.name === 'AbortError') return null;
      throw e;
    }
    const target = { handle, name: handle.name, chosenAt: new Date().toISOString() };
    await idbSet(this.targetKey, target);
    this.target = target;
    if (this.isPublisher) await this.publish();
    return target;
  }

  /** Go back to saving in the team folder (or, in this browser only, to not publishing). */
  async forgetSaveLocation() {
    await idbDel(this.targetKey).catch(() => {});
    this.target = null;
    clearTimeout(this.publishTimer);
    this.publishError = null;
    this.dispatchEvent(new CustomEvent('status', { detail: { publishError: null } }));
    if (this.canPublish) this.schedulePublish();
  }

  /** Give permission again for the chosen file, then publish. Needs a click. */
  async allowSaveLocation() {
    if (!this.target) return false;
    if ((await this.target.handle.requestPermission(RW)) !== 'granted') return false;
    await this.publish();
    return true;
  }

  changed(ev, source) {
    window.dispatchEvent(new CustomEvent('fleet:changed', { detail: { ...ev, source } }));
    if (ev.type === 'setup') emitApiEvent({ type: 'setup' });
    if (this.canPublish) this.schedulePublish();
  }

  start() {
    const tick = async () => {
      if (document.visibilityState === 'visible' && !this.busy) {
        this.busy = true;
        try {
          await this.store.refresh();
          await this.publisherChores();
        } catch (e) {
          this.dispatchEvent(new CustomEvent('status', { detail: { readError: e } }));
        } finally {
          this.busy = false;
        }
      }
      this.timer = setTimeout(tick, this.backend.kind === 'folder' ? POLL_MS : 60_000);
    };
    this.timer = setTimeout(tick, 500);
    this.onVisible = () => {
      if (document.visibilityState === 'visible') this.store.refresh().catch(() => {});
      else this.store.flush().catch(() => {});
    };
    document.addEventListener('visibilitychange', this.onVisible);
    this.onHide = () => { this.store.flush().catch(() => {}); };
    addEventListener('pagehide', this.onHide);
  }

  async stop() {
    clearTimeout(this.timer);
    clearTimeout(this.publishTimer);
    document.removeEventListener('visibilitychange', this.onVisible);
    removeEventListener('pagehide', this.onHide);
    await this.store.flush().catch(() => {});
    setService(null);
  }

  async publisherChores() {
    if (!this.isPublisher) return;
    if (this.store.snapshotDue()) await this.store.writeSnapshot();
  }

  schedulePublish() {
    clearTimeout(this.publishTimer);
    const wait = Math.max(PUBLISH_QUIET_MS, this.lastPublished + PUBLISH_MIN_GAP_MS - Date.now());
    this.publishTimer = setTimeout(() => this.publish().catch(() => {}), wait);
  }

  /** The read-only workbook, as bytes. */
  async workbook() {
    const { sheets } = publishedSheets(this.store.state, { today: today(), by: this.store.me.name });
    return writeXlsx(sheets);
  }

  /** Write the read-only workbook into the team folder (the publisher only). */
  async publish() {
    await this.targetReady;
    if (!this.isPublisher) throw new Error('Only the publisher writes the shared spreadsheet');
    if (!this.canPublish) throw new Error('Choose where to save the spreadsheet first');
    clearTimeout(this.publishTimer);
    const target = this.target;
    const name = target ? target.name : this.settings.publishFile;
    try {
      await this.store.flush();
      const bytes = await this.workbook();
      if (target) {
        // The browser keeps the permission while Fleet is open; after a
        // restart it may need asking again, which only a click can do.
        if ((await target.handle.queryPermission(RW)) !== 'granted') throw new NeedsPermission(name);
        const w = await target.handle.createWritable();
        try {
          await w.write(bytes);
          await w.close();
        } catch (e) {
          await w.abort().catch(() => {});
          throw e;
        }
      } else {
        await this.backend.writeFile(name, bytes);
      }
      this.lastPublished = Date.now();
      this.publishError = null;
      const where = target ? 'chosen' : 'folder';
      await idbSet(`published:${this.backend.key}`, { at: new Date().toISOString(), name, where }).catch(() => {});
      this.dispatchEvent(new CustomEvent('status', { detail: { published: { at: new Date(), name, where } } }));
    } catch (e) {
      const err = e.name === 'NotFoundError'
        ? Object.assign(new Error(`${name} has been moved or deleted. Choose where to save it again under Team and publishing.`), { cause: e })
        : e;
      this.publishError = err;
      this.dispatchEvent(new CustomEvent('status', { detail: { publishError: err, needsPermission: err instanceof NeedsPermission } }));
      // Usually the file is open in Excel on this computer, which locks it:
      // try again in a minute. A permission or a missing file waits for the person.
      if (!(err instanceof NeedsPermission) && e.name !== 'NotFoundError') {
        this.publishTimer = setTimeout(() => this.publish().catch(() => {}), PUBLISH_MIN_GAP_MS);
      }
      throw err;
    }
  }

  lastPublishedInfo() { return idbGet(`published:${this.backend.key}`).catch(() => null); }
}

/**
 * Open a team folder that already holds a fleet, as `me`.
 */
export async function openFolderSession(dir, team, me) {
  const backend = folderBackend(dir, team, me);
  const store = new Store(backend, me);
  await store.open();
  await idbSet('last', { kind: 'folder', handle: dir, teamId: team.id, name: dir.name }).catch(() => {});
  return new Session(store, backend);
}

/**
 * Start a new fleet in an empty folder. `from` is a fleet to copy in: the one
 * kept in this browser, or a backup.
 */
export async function createFolderSession(dir, { fleetName, myName, from = null }) {
  const team = await createTeamFolder(dir, fleetName);
  const me = await saveIdentity(team.id, myName);
  const session = await openFolderSession(dir, team, me);
  const { store } = session;
  if (from) store.commit('setup.copy', stateToChanges(from));
  else store.commit('setup.seed', seedChanges(() => store.newId(), fleetName));
  // Whoever starts the fleet publishes it until someone else is chosen.
  store.commit('settings.update', [['settings', 'main', { name: fleetName || 'Fleet', publisher: me.id }]]);
  await store.save();
  return session;
}

/** The fleet kept in this browser only. */
export async function openBrowserSession(myName = null) {
  let me = await identityFor(BROWSER_TEAM.id);
  if (!me) me = await saveIdentity(BROWSER_TEAM.id, myName || 'Me');
  const backend = browserBackend(me);
  const store = new Store(backend, me);
  await store.open();
  if (!store.state.settings.get('main')) {
    store.commit('setup.seed', seedChanges(() => store.newId(), 'Fleet'));
    store.commit('settings.update', [['settings', 'main', { publisher: me.id }]]);
  }
  await idbSet('last', { kind: 'browser' }).catch(() => {});
  return new Session(store, backend);
}

/** Whether this browser already holds a fleet of its own. */
export async function browserFleetExists() {
  const me = await identityFor(BROWSER_TEAM.id);
  if (!me) return false;
  return !!(await idbGet(`browser:changes:${me.id}`).catch(() => null));
}
