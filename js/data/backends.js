// Where a fleet is kept.
//
//  - A team folder: a folder on this computer that OneDrive or SharePoint
//    syncs, opened through the File System Access API (Edge and Chrome). Each
//    person writes only their own changes-<id>.json; the publisher also writes
//    snapshot-<id>.json and the published spreadsheet. Nothing leaves this
//    computer through Fleet: OneDrive does the syncing.
//
//  - This browser only: everything in IndexedDB, for one person, or to try
//    Fleet out. Works in any modern browser.
//
// Both look the same to the store:
//   load()          -> { team, snapshot, snapshots, files: [{ member, ops, lastSeq }] }
//   poll()          -> the same, or null when nothing has changed
//   saveMine(file)  -> write this person's change file
//   saveSnapshot(s) -> write this person's snapshot
//   writeFile(name, bytes)
//   writeArchive(name, data), listArchives(), readArchive(name)
//     archive files: in the team folder's Archive folder, which the sync
//     never reads, or in this browser

import { CHANGES_FORMAT, FORMAT_VERSION, isMemberId, isSnapshot } from './ops.js';
import { idbGet, idbSet, idbKeys } from './idb.js';

export const TEAM_FILE = 'fleet-team.json';
export const ARCHIVE_DIR = 'Archive';
export const ARCHIVE_RE = /^archive-.+\.json$/;
export const TEAM_FORMAT = 'fleet-team';
const CHANGES_RE = /^changes-([a-z0-9-]{1,40})\.json$/;
const SNAPSHOT_RE = /^snapshot-([a-z0-9-]{1,40})\.json$/;

export const supportsFolders = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

/** A change file's contents, checked enough to be safe to merge. */
export function readChangeFile(obj, expectId = null) {
  if (obj?.format !== CHANGES_FORMAT || obj.version !== FORMAT_VERSION) return null;
  const id = obj.member?.id;
  if (!isMemberId(id) || (expectId && id !== expectId)) return null;
  return {
    member: { id, name: String(obj.member.name || id).slice(0, 80) },
    ops: Array.isArray(obj.ops) ? obj.ops : [],
    lastSeq: Number.isInteger(obj.lastSeq) ? obj.lastSeq : 0,
  };
}

export const changeFile = (member, ops, lastSeq) => ({
  format: CHANGES_FORMAT, version: FORMAT_VERSION, member, lastSeq, ops,
});

export const newTeamFile = (name) => ({
  format: TEAM_FORMAT,
  version: FORMAT_VERSION,
  id: crypto.randomUUID(),
  name: String(name || 'Fleet').slice(0, 80),
  createdAt: new Date().toISOString(),
});

const isTeamFile = (o) => o?.format === TEAM_FORMAT && typeof o.id === 'string' && /^[0-9a-f-]{36}$/.test(o.id);

// ── Team folder ────────────────────────────────────────────────────────────

async function readJson(handle) {
  const file = await handle.getFile();
  return { lastModified: file.lastModified, json: JSON.parse(await file.text()) };
}

async function writeHandle(handle, data) {
  const w = await handle.createWritable();
  try {
    await w.write(data);
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
}

/** What a folder holds: a Fleet team folder, an empty folder, or something else. */
export async function inspectFolder(dir) {
  let team = null;
  let fleetFiles = 0;
  let other = 0;
  for await (const h of dir.values()) {
    if (h.kind !== 'file') continue;
    if (h.name === TEAM_FILE) {
      try { team = (await readJson(h)).json; } catch { team = 'unreadable'; }
    } else if (CHANGES_RE.test(h.name) || SNAPSHOT_RE.test(h.name)) fleetFiles++;
    else other++;
  }
  if (team && team !== 'unreadable' && isTeamFile(team)) return { kind: 'team', team };
  if (team === 'unreadable') return { kind: 'unreadable' };
  if (fleetFiles) return { kind: 'damaged' };
  return { kind: other ? 'other' : 'empty' };
}

export async function createTeamFolder(dir, name) {
  const team = newTeamFile(name);
  const h = await dir.getFileHandle(TEAM_FILE, { create: true });
  await writeHandle(h, JSON.stringify(team, null, 2));
  return team;
}

export function folderBackend(dir, team, me) {
  // name -> { lastModified, parsed }
  const seen = new Map();
  let myLastWrite = 0;

  async function scan(force) {
    let changed = force;
    const present = new Set();
    for await (const h of dir.values()) {
      if (h.kind !== 'file') continue;
      const c = CHANGES_RE.exec(h.name);
      const s = SNAPSHOT_RE.exec(h.name);
      if (!c && !s) continue;
      present.add(h.name);
      let file;
      try { file = await h.getFile(); } catch { continue; }
      const prev = seen.get(h.name);
      if (prev && prev.lastModified === file.lastModified) continue;
      // Our own change file is only ever written by us: what is in memory is
      // newer than what is on disk, so it is never read back after the first time.
      if (prev && c && c[1] === me.id) continue;
      let parsed;
      try {
        const json = JSON.parse(await file.text());
        parsed = c ? readChangeFile(json, c[1]) : isSnapshot(json) ? json : null;
      } catch {
        // Half-downloaded by OneDrive, most likely: keep the last good copy
        // and look again next time.
        continue;
      }
      if (!parsed) continue;
      seen.set(h.name, { lastModified: file.lastModified, parsed, kind: c ? 'changes' : 'snapshot' });
      changed = true;
    }
    for (const name of [...seen.keys()]) {
      if (!present.has(name)) {
        seen.delete(name);
        changed = true;
      }
    }
    if (!changed) return null;
    const all = [...seen.values()];
    return {
      team,
      snapshots: all.filter((x) => x.kind === 'snapshot').map((x) => x.parsed),
      files: all.filter((x) => x.kind === 'changes').map((x) => x.parsed),
    };
  }

  const write = async (name, data) => {
    const h = await dir.getFileHandle(name, { create: true });
    await writeHandle(h, data);
    return (await h.getFile()).lastModified;
  };

  return {
    kind: 'folder',
    key: `folder:${team.id}`,
    label: dir.name,
    trimNow: false,
    load: () => scan(true),
    poll: () => scan(false),
    async saveMine(file) {
      const name = `changes-${me.id}.json`;
      myLastWrite = await write(name, JSON.stringify(file));
      seen.set(name, { lastModified: myLastWrite, parsed: readChangeFile(file), kind: 'changes' });
    },
    async saveSnapshot(snap) {
      const name = `snapshot-${me.id}.json`;
      const lastModified = await write(name, JSON.stringify(snap));
      seen.set(name, { lastModified, parsed: snap, kind: 'snapshot' });
    },
    writeFile: (name, bytes) => write(name, bytes),
    async writeArchive(name, data) {
      const sub = await dir.getDirectoryHandle(ARCHIVE_DIR, { create: true });
      await writeHandle(await sub.getFileHandle(name, { create: true }), data);
    },
    async listArchives() {
      let sub;
      try { sub = await dir.getDirectoryHandle(ARCHIVE_DIR); } catch { return []; }
      const names = [];
      for await (const h of sub.values()) if (h.kind === 'file' && ARCHIVE_RE.test(h.name)) names.push(h.name);
      return names.sort();
    },
    async readArchive(name) {
      const sub = await dir.getDirectoryHandle(ARCHIVE_DIR);
      return JSON.parse(await (await (await sub.getFileHandle(name)).getFile()).text());
    },
    /** When a file in the folder was last written, or null if it is not there. */
    async fileModified(name) {
      try {
        return (await (await dir.getFileHandle(name)).getFile()).lastModified;
      } catch {
        return null;
      }
    },
    async permission(ask = false) {
      const opts = { mode: 'readwrite' };
      if ((await dir.queryPermission(opts)) === 'granted') return true;
      return ask ? (await dir.requestPermission(opts)) === 'granted' : false;
    },
  };
}

// ── This browser only ──────────────────────────────────────────────────────

export const BROWSER_TEAM = { format: TEAM_FORMAT, version: FORMAT_VERSION, id: '00000000-0000-4000-8000-000000000000', name: 'Fleet' };

export function browserBackend(me) {
  const fileKey = `browser:changes:${me.id}`;
  const snapKey = 'browser:snapshot';
  return {
    kind: 'browser',
    key: 'browser',
    label: 'This browser',
    // Nobody else reads these changes, so once in a snapshot they can go.
    trimNow: true,
    async load() {
      const mine = readChangeFile(await idbGet(fileKey), me.id);
      const snap = await idbGet(snapKey);
      return { team: BROWSER_TEAM, snapshots: isSnapshot(snap) ? [snap] : [], files: mine ? [mine] : [] };
    },
    poll: async () => null,
    saveMine: (file) => idbSet(fileKey, file),
    saveSnapshot: (snap) => idbSet(snapKey, snap),
    async writeFile(name, bytes) {
      // There is no folder to write to: hand the file to the browser instead.
      const url = URL.createObjectURL(new Blob([bytes]));
      const a = Object.assign(document.createElement('a'), { href: url, download: name, hidden: true });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    },
    // Archives stay in this browser too; a copy of each is downloaded to keep.
    async writeArchive(name, data) {
      if (ARCHIVE_RE.test(name)) await idbSet(`browser:archive:${name}`, data);
      this.writeFile(name, data);
    },
    async listArchives() {
      return (await idbKeys()).filter((k) => typeof k === 'string' && k.startsWith('browser:archive:'))
        .map((k) => k.slice('browser:archive:'.length)).sort();
    },
    async readArchive(name) {
      return JSON.parse(await idbGet(`browser:archive:${name}`));
    },
    fileModified: async () => null,
    permission: async () => true,
  };
}
