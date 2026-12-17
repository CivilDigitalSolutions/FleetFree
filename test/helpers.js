// Test doubles: a shared folder held in memory, and a key/value store in place
// of IndexedDB. Several stores on one memory folder behave like several
// people's computers syncing one SharePoint folder, except that "syncing" is
// instant unless a test holds it back.

import { Store } from '../js/data/store.js';
import { createService, seedChanges } from '../js/data/service.js';
import { readChangeFile } from '../js/data/backends.js';
import { isSnapshot } from '../js/data/ops.js';

export function memoryKv() {
  const m = new Map();
  return { get: async (k) => structuredClone(m.get(k)), set: async (k, v) => { m.set(k, structuredClone(v)); }, map: m };
}

export function memoryFolder() {
  const files = new Map(); // name -> parsed JSON
  const versions = new Map(); // name -> write count, standing in for lastModified
  let clock = 0;
  const put = (name, value) => { files.set(name, structuredClone(value)); versions.set(name, ++clock); };
  const read = () => ({
    team: { id: 'test' },
    snapshots: [...files].filter(([n]) => n.startsWith('snapshot-')).map(([, v]) => structuredClone(v)).filter(isSnapshot),
    files: [...files].filter(([n]) => n.startsWith('changes-')).map(([, v]) => readChangeFile(structuredClone(v))).filter(Boolean),
  });
  return {
    files,
    written: new Map(), // name -> bytes, for published files
    archives: new Map(), // name -> text or bytes, the Archive folder
    put,
    backendFor(me, { trimNow = false } = {}) {
      const mine = `changes-${me.id}.json`;
      // Like the real folder backend: a file counts as changed when its own
      // version moves, and this person's own file is never read back.
      const signature = () => [...versions].filter(([n]) => n !== mine).map(([n, v]) => `${n}:${v}`).sort().join(',');
      let seen = null;
      const folder = this;
      return {
        kind: 'folder',
        key: 'folder:test',
        label: 'Test folder',
        trimNow,
        async load() { seen = signature(); return read(); },
        async poll() {
          const now = signature();
          if (now === seen) return null;
          seen = now;
          return read();
        },
        async saveMine(file) { put(mine, file); },
        async saveSnapshot(snap) { put(`snapshot-${me.id}.json`, snap); seen = signature(); },
        async writeFile(name, bytes) { folder.written.set(name, bytes); },
        async writeArchive(name, data) { folder.archives.set(name, data); },
        async listArchives() { return [...folder.archives.keys()].filter((n) => n.endsWith('.json')).sort(); },
        async readArchive(name) { return JSON.parse(folder.archives.get(name)); },
        permission: async () => true,
      };
    },
  };
}

/** A person on their own computer: a store and its in-browser API. */
export async function person(folder, name, id, { today = () => '2026-12-17', seed = false } = {}) {
  const me = { id, name };
  const store = new Store(folder.backendFor(me), me, { kv: memoryKv() });
  await store.open();
  if (seed) store.commit('setup.seed', seedChanges(() => store.newId(), 'Test Fleet'));
  const events = [];
  const api = createService(store, { emit: (e) => events.push(e), today });
  const call = (method) => (path, body) => api.handle(method, path, { body });
  return {
    store,
    api,
    events,
    get: call('GET'),
    post: call('POST'),
    put: call('PUT'),
    patch: call('PATCH'),
    del: call('DELETE'),
    upload: (path, file) => api.handle('POST', path, { file }),
    /** Write this person's changes to the folder and read everyone else's. */
    async sync() { await store.save(); await store.refresh(); },
  };
}

/** A File-like object for imports. */
export const fakeFile = (bytes, name = 'upload.xlsx') => ({
  name,
  size: bytes.length,
  arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
});
