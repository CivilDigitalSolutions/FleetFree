// Backup publishers: who can be one, and when one steps in.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryFolder, person } from './helpers.js';
import { Session } from '../js/session.js';

async function threePeople() {
  const folder = memoryFolder();
  const ann = await person(folder, 'Ann', 'ann-aaaa', { seed: true });
  await ann.sync();
  const bob = await person(folder, 'Bob', 'bob-bbbb');
  const cat = await person(folder, 'Cat', 'cat-cccc');
  await bob.sync();
  await cat.sync();
  await ann.sync();
  return { ann, bob, cat };
}

test('backup publishers are kept in order, without the publisher', async () => {
  const { ann, bob } = await threePeople();
  await ann.put('/settings', { publisher: 'ann-aaaa', backupPublishers: ['cat-cccc', 'ann-aaaa', 'bob-bbbb', 'cat-cccc'] });
  const t = await ann.get('/team');
  assert.deepEqual(t.backupPublishers.map((b) => b.id), ['cat-cccc', 'bob-bbbb']);
  assert.equal(t.isPublisher, true);
  assert.equal(t.isBackupPublisher, false);
  await ann.sync();
  await bob.sync();
  const tb = await bob.get('/team');
  assert.equal(tb.isBackupPublisher, true);
  assert.equal(tb.publisherName, 'Ann');
  await assert.rejects(ann.put('/settings', { backupPublishers: ['nobody-zzzz'] }), /Unknown team member/);
});

// standbyCheck on its own, with the clock and the folder given.
function standby({ rank = 0, publisher = 'ann-aaaa', published, ops }) {
  const calls = [];
  const fake = {
    lastStandbyCheck: 0,
    settings: { publisher },
    backupRank: rank,
    store: { ops: ops.map((at) => ({ at: new Date(at).toISOString() })) },
    publishedModified: async () => published,
    publish: async () => { calls.push('publish'); },
  };
  return { run: (now) => Session.prototype.standbyCheck.call(fake, now), calls, fake };
}

const MIN = 60_000;
const T = Date.parse('2026-12-17T09:00:00Z');

test('a backup waits while the publisher keeps the spreadsheet up to date', async () => {
  // A quiet day, then a change at 09:00: the publisher has a few minutes.
  const s = standby({ published: T - 24 * 60 * MIN, ops: [T] });
  await s.run(T + 15_000);
  await s.run(T + 5 * MIN);
  assert.deepEqual(s.calls, []);
});

test('a backup publishes once a change has waited 10 minutes', async () => {
  const s = standby({ published: T - 60 * MIN, ops: [T, T + 2 * MIN] });
  await s.run(T + 11 * MIN);
  assert.deepEqual(s.calls, ['publish']);
});

test('the second backup waits twice as long', async () => {
  const s = standby({ rank: 1, published: T - 60 * MIN, ops: [T] });
  await s.run(T + 11 * MIN);
  assert.deepEqual(s.calls, []);
  s.fake.lastStandbyCheck = 0;
  await s.run(T + 21 * MIN);
  assert.deepEqual(s.calls, ['publish']);
});

test('nothing to do when the spreadsheet already has every change', async () => {
  const s = standby({ published: T + MIN, ops: [T - 30 * MIN, T] });
  await s.run(T + 60 * MIN);
  assert.deepEqual(s.calls, []);
});
