import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryFolder, memoryKv, person } from './helpers.js';
import { Store } from '../js/data/store.js';

async function twoPeople() {
  const folder = memoryFolder();
  const ann = await person(folder, 'Ann', 'ann-aaaa', { seed: true });
  await ann.sync();
  const bob = await person(folder, 'Bob', 'bob-bbbb');
  await ann.sync();
  return { folder, ann, bob };
}

async function oneVehicle(p) {
  const { id: teamId } = await p.post('/teams', { name: 'North', minAvailable: 1 });
  const { id: vehicleId } = await p.post('/vehicles', { fleetNumber: 'V1', registration: 'ab12 cde', teamId });
  return { teamId, vehicleId };
}

test('a colleague sees changes once the folder has synced', async () => {
  const { ann, bob } = await twoPeople();
  const { vehicleId } = await oneVehicle(ann);
  assert.equal((await bob.get('/vehicles')).length, 0);
  await ann.sync();
  await bob.sync();
  const [v] = await bob.get('/vehicles');
  assert.equal(v.id, vehicleId);
  assert.equal(v.registration, 'AB12CDE');
  const meta = await bob.get('/meta');
  assert.equal(meta.organisation.name, 'Test Fleet');
  assert.deepEqual(meta.team.members.map((m) => m.name), ['Ann', 'Bob']);
});

test('two people planning different cells at once both keep their changes', async () => {
  const { ann, bob } = await twoPeople();
  const { vehicleId } = await oneVehicle(ann);
  await ann.sync();
  await bob.sync();
  await ann.put('/allocations', { changes: [{ vehicleId, date: '2026-12-18', code: 't1' }] });
  await bob.put('/allocations', { changes: [{ vehicleId, date: '2026-12-19', code: 'SP' }] });
  await ann.sync();
  await bob.sync();
  await ann.sync();
  for (const p of [ann, bob]) {
    const plan = await p.get('/plan?from=2026-12-18&to=2026-12-19');
    assert.deepEqual(plan.allocations, [[vehicleId, '2026-12-18', 'T1'], [vehicleId, '2026-12-19', 'SP']]);
    // T1 counts as available, spare does not.
    assert.deepEqual(Object.values(plan.counts)[0], [1, 0]);
    assert.ok(Object.values(plan.below)[0].includes('2026-12-19'));
  }
});

test('the same cell changed by two people: everyone agrees, and both are told', async () => {
  const { ann, bob } = await twoPeople();
  const { vehicleId } = await oneVehicle(ann);
  await ann.sync();
  await bob.sync();
  const clashes = { ann: [], bob: [] };
  ann.store.addEventListener('clashes', (e) => clashes.ann.push(...e.detail));
  bob.store.addEventListener('clashes', (e) => clashes.bob.push(...e.detail));
  await ann.put('/allocations', { changes: [{ vehicleId, date: '2026-12-18', code: 'T1' }] });
  await new Promise((r) => setTimeout(r, 5));
  await bob.put('/allocations', { changes: [{ vehicleId, date: '2026-12-18', code: 'T2' }] });
  await ann.sync();
  await bob.sync();
  await ann.sync();
  const a = await ann.get('/plan?from=2026-12-18&to=2026-12-18');
  const b = await bob.get('/plan?from=2026-12-18&to=2026-12-18');
  assert.deepEqual(a.allocations, b.allocations);
  assert.equal(a.allocations[0][2], 'T2');
  assert.equal(clashes.ann.length, 1);
  assert.equal(clashes.bob.length, 1);
  // Acknowledged clashes are not raised again.
  await ann.store.acknowledgeClashes(clashes.ann);
  clashes.ann.length = 0;
  ann.store.rebuild();
  assert.equal(clashes.ann.length, 0);
});

test('a change survives the folder refusing a write, and is written once it can be', async () => {
  const folder = memoryFolder();
  const me = { id: 'ann-aaaa', name: 'Ann' };
  const kv = memoryKv();
  const backend = folder.backendFor(me);
  let refuse = true;
  const real = backend.saveMine;
  backend.saveMine = async (f) => { if (refuse) throw new Error('offline'); return real(f); };
  const store = new Store(backend, me, { kv });
  await store.open();
  store.commit('test', [['teams', '1', { id: 1, name: 'North' }]]);
  await assert.rejects(store.save());
  assert.equal(folder.files.size, 0);
  // The browser closes. Next time, the journal in IndexedDB still has it.
  clearTimeout(store.saveTimer);
  refuse = false;
  const again = new Store(backend, me, { kv });
  await again.open();
  assert.equal(again.state.teams.get('1').name, 'North');
  await again.save();
  assert.equal(folder.files.get('changes-ann-aaaa.json').ops.length, 1);
});

test('the publisher\'s snapshot lets change files shrink, without losing anything', async () => {
  const { folder, ann, bob } = await twoPeople();
  const { vehicleId } = await oneVehicle(ann);
  await ann.put('/settings', { publisher: 'ann-aaaa' });
  await ann.sync();
  await bob.sync();
  await bob.put('/allocations', { changes: [{ vehicleId, date: '2026-12-20', code: 'T1' }] });
  await bob.sync();
  await ann.sync();
  const snap = await ann.store.writeSnapshot();
  assert.equal(snap.gen, 1);
  assert.ok(snap.upTo['bob-bbbb'] >= 1);
  // Recent changes stay in their files for two weeks; a store that trims at
  // once (this-browser mode) drops them straight away.
  assert.ok(folder.files.get('changes-bob-bbbb.json').ops.length >= 1);
  bob.store.backend.trimNow = true;
  await bob.sync();
  await bob.store.save();
  assert.equal(folder.files.get('changes-bob-bbbb.json').ops.length, 0);
  // Someone joining later builds the same fleet from the snapshot.
  const cat = await person(folder, 'Cat', 'cat-cccc');
  const plan = await cat.get('/plan?from=2026-12-20&to=2026-12-20');
  assert.deepEqual(plan.allocations, [[vehicleId, '2026-12-20', 'T1']]);
  // And Bob carries on numbering where he left off.
  await bob.put('/allocations', { changes: [{ vehicleId, date: '2026-12-21', code: 'T1' }] });
  assert.ok(bob.store.lastSeq > snap.upTo['bob-bbbb']);
});
