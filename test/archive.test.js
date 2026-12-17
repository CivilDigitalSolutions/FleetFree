// The year-end archive: old plan days leave the live fleet but stay readable.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryFolder, person } from './helpers.js';
import { makeSnapshot, merge } from '../js/data/ops.js';
import { readWorkbook } from '../js/sheets/index.js';

async function fleet() {
  const folder = memoryFolder();
  const ann = await person(folder, 'Ann', 'ann-aaaa', { seed: true });
  const { id: teamId } = await ann.post('/teams', { name: 'North', minAvailable: 1 });
  const { id: v1 } = await ann.post('/vehicles', { fleetNumber: 'V1', registration: 'AB12 CDE', teamId });
  const { id: v2 } = await ann.post('/vehicles', { fleetNumber: 'V2', teamId });
  const code = (await ann.get('/meta')).codes[0].code;
  await ann.put('/allocations', {
    changes: [
      { vehicleId: v1, date: '2025-03-03', code },
      { vehicleId: v2, date: '2025-12-31', code, note: 'Year end' },
      { vehicleId: v1, date: '2026-02-02', code },
    ],
  });
  const { types } = await ann.get('/postings?from=2026-01-05&to=2026-01-05');
  await ann.put('/postings', { changes: [{ vehicleId: v1, date: '2025-06-02', typeId: types[0].id, time: '08:00', detail: 'Patrol' }] });
  await ann.sync();
  const bob = await person(folder, 'Bob', 'bob-bbbb');
  await bob.sync();
  return { folder, ann, bob, v1, v2, code };
}

test('archiving writes the files, then drops those days from the live fleet', async () => {
  const { folder, ann, v1, code } = await fleet();
  const status = await ann.get('/archive');
  assert.equal(status.suggested, '2026-01-01');
  assert.deepEqual(status.suggestedCounts, { alloc: 2, post: 1 });

  const r = await ann.post('/archive', { before: '2026-01-01' });
  assert.equal(r.name, 'archive-2025-03-03-to-2025-12-31.json');
  assert.deepEqual(r.counts, { plan: 2, postings: 1 });
  assert.ok(folder.archives.has('archive-2025-03-03-to-2025-12-31.json'));
  assert.ok(folder.archives.has('archive-2025-03-03-to-2025-12-31.xlsx'));

  // Gone from the live fleet, and so from any snapshot made now.
  const keys = [...ann.store.state.alloc.keys()];
  assert.ok(keys.every((k) => k.split('|')[1] >= '2026-01-01'), keys.join());
  assert.equal(ann.store.state.post.size, 0);
  const snap = makeSnapshot({ state: ann.store.state, upTo: ann.store.upTo, by: 'ann-aaaa' });
  assert.ok(!JSON.stringify(snap).includes('2025-03-03'));

  // Still shown on the plan, read from the archive.
  const plan = await ann.get('/plan?from=2025-03-03&to=2025-03-09');
  assert.equal(plan.archivedBefore, '2026-01-01');
  assert.deepEqual(plan.allocations.find((a) => a[1] === '2025-03-03'), [v1, '2025-03-03', code]);
  const posts = await ann.get('/postings?from=2025-06-02&to=2025-06-02');
  assert.equal(posts.postings.length, 1);
  assert.equal(posts.postings[0].canEdit, false);

  // And the workbook is readable.
  const wb = await readWorkbook(folder.archives.get('archive-2025-03-03-to-2025-12-31.xlsx'));
  const sheet = wb.find((s) => s.name === 'Plan');
  assert.equal(sheet.rows[0][3], '2025-03-03');
  assert.equal(wb.find((s) => s.name === 'Postings').rows[1][4], '08:00');
});

test('archived days cannot be changed, and the date only moves forward', async () => {
  const { ann, v1, code } = await fleet();
  await ann.post('/archive', { before: '2026-01-01' });
  await assert.rejects(ann.put('/allocations', { changes: [{ vehicleId: v1, date: '2025-05-05', code }] }), /archived/);
  await assert.rejects(ann.post('/allocations/pattern', { from: '2025-12-29', to: '2026-01-04', vehicleIds: [v1], pattern: [code] }), /archived/);
  await assert.rejects(ann.post('/archive', { before: '2025-06-01' }), /archived already/);
  await assert.rejects(ann.post('/archive', { before: '2026-12-01' }), /last 90 days/);
});

test('a colleague drops the days too, including a change they made offline', async () => {
  const { ann, bob, v2, code } = await fleet();
  // Bob, not yet synced, changes a 2025 day; Ann archives 2025.
  await bob.put('/allocations', { changes: [{ vehicleId: v2, date: '2025-11-11', code }] });
  await ann.post('/archive', { before: '2026-01-01' });
  await ann.sync();
  await bob.sync();
  await ann.sync();
  for (const p of [ann, bob]) {
    const old = [...p.store.state.alloc.keys()].filter((k) => k.split('|')[1] < '2026-01-01');
    assert.deepEqual(old, [], p.store.me.name);
  }
  // Built from scratch from everyone's files, the answer is the same.
  const files = [ann, bob].map((p) => ({ member: p.store.me, ops: p.store.myOps }));
  const fresh = merge({ files });
  assert.ok([...fresh.state.alloc.keys()].every((k) => k.split('|')[1] >= '2026-01-01'));
  assert.equal(fresh.state.settings.get('main').archivedBefore, '2026-01-01');
});

test('a second archive carries on from the first', async () => {
  const { ann, v1, code } = await fleet();
  await ann.post('/archive', { before: '2026-01-01' });
  await ann.put('/allocations', { changes: [{ vehicleId: v1, date: '2026-03-03', code }] });
  const r = await ann.post('/archive', { before: '2026-07-01' });
  assert.equal(r.name, 'archive-2026-01-01-to-2026-06-30.json');
  const plan = await ann.get('/plan?from=2025-12-29&to=2026-03-08');
  const dates = plan.allocations.map((a) => a[1]).sort();
  assert.deepEqual(dates, ['2025-12-31', '2026-02-02', '2026-03-03']);
  assert.equal((await ann.get('/archive')).archives.length, 2);
});
