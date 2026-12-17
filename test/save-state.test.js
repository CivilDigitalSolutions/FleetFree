// The save indicator's states, as the store reports them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryFolder, memoryKv } from './helpers.js';
import { Store } from '../js/data/store.js';

test('saved, then on its way, then saved; red while the folder cannot be written', async () => {
  const folder = memoryFolder();
  const me = { id: 'ann-aaaa', name: 'Ann' };
  const backend = folder.backendFor(me);
  const store = new Store(backend, me, { kv: memoryKv() });
  await store.open();
  await store.flush();
  const seen = [];
  store.addEventListener('save-state', (e) => seen.push(e.detail.state));
  assert.equal(store.saveState, 'saved');

  store.commit('test', [['teams', '1', { name: 'North' }]]);
  assert.equal(store.saveState, 'pending');
  await store.save();
  assert.equal(store.saveState, 'saved');
  assert.ok(store.savedAt instanceof Date);

  // OneDrive paused, say: the write fails, and the change stays in the browser.
  const realSave = backend.saveMine;
  backend.saveMine = async () => { throw new Error('The folder is not available'); };
  store.commit('test', [['teams', '1', { name: 'North team' }]]);
  await store.save().catch(() => {});
  assert.equal(store.saveState, 'failed');
  store.commit('test', [['teams', '1', { minAvailable: 2 }]]);
  assert.equal(store.saveState, 'failed', 'stays red until a write works');

  backend.saveMine = realSave;
  await store.save();
  assert.equal(store.saveState, 'saved');
  clearTimeout(store.saveTimer);

  assert.deepEqual(seen, ['pending', 'saving', 'saved', 'pending', 'saving', 'failed', 'failed', 'saved']);
});
