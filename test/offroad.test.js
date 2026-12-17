import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryFolder, person } from './helpers.js';

async function setUp() {
  const folder = memoryFolder();
  const ann = await person(folder, 'Ann', 'ann-aaaa', { seed: true });
  const { id: teamId } = await ann.post('/teams', { name: 'North', minAvailable: 1 });
  const { id: vehicleId } = await ann.post('/vehicles', { fleetNumber: 'V1', teamId });
  await ann.put('/allocations', {
    changes: [
      { vehicleId, date: '2027-01-04', code: 'T1' },
      { vehicleId, date: '2027-01-05', code: 'SP' },
      { vehicleId, date: '2027-01-06', code: 'T1', note: 'Kept' },
    ],
  });
  await ann.sync();
  const bob = await person(folder, 'Bob', 'bob-bbbb');
  await ann.sync();
  return { ann, bob, vehicleId };
}

const plan = async (p) => (await p.get('/plan?from=2027-01-04&to=2027-01-06')).allocations.map((a) => a[2]);

test('marking a vehicle off the road puts it straight on the plan, and back on the road restores it', async () => {
  const { ann, bob, vehicleId } = await setUp();
  const preview = await ann.get(`/offroad/preview?vehicleId=${vehicleId}&reasonCode=SVC&start=2027-01-04&end=2027-01-06`);
  assert.equal(preview.allocatedDays, 2); // the spare day costs nothing
  assert.equal(preview.coverWarnings, 2, 'North needs 1 and V1 is its only vehicle');

  const { request } = await ann.post('/offroad', { vehicleId, reasonCode: 'SVC', start: '2027-01-04', end: '2027-01-06', note: 'Annual' });
  assert.equal(request.status, 'applied');
  assert.equal(request.statusLabel, 'Off the road');
  assert.deepEqual(request.actions, { apply: false, withdraw: false, remove: true });
  assert.deepEqual(await plan(ann), ['SVC', 'SP-SVC', 'SVC']);

  await ann.sync();
  await bob.sync();
  assert.deepEqual(await plan(bob), ['SVC', 'SP-SVC', 'SVC']);
  assert.deepEqual((await bob.get('/offroad?scope=current')).map((r) => r.id), [request.id]);

  // A planner changes one day by hand; back on the road leaves that day alone.
  // The person who marked it can do this too: there is no approval.
  await ann.put('/allocations', { changes: [{ vehicleId, date: '2027-01-06', code: 'T2' }] });
  await ann.post(`/offroad/${request.id}/remove`);
  assert.deepEqual(await plan(ann), ['T1', 'SP', 'T2']);
  const detail = await ann.get(`/offroad/${request.id}`);
  assert.equal(detail.request.statusLabel, 'Back on the road');
  assert.deepEqual(detail.events.map((e) => [e.userName, e.action]), [['Ann', 'marked'], ['Ann', 'remove']]);
  await assert.rejects(ann.post(`/offroad/${request.id}/remove`), /already back on the road/);
  assert.deepEqual(await ann.get('/offroad?scope=current'), []);

  await ann.sync();
  await bob.sync();
  assert.deepEqual(await plan(bob), ['T1', 'SP', 'T2']);
});

test('routine work in a lockdown is flagged, not held up', async () => {
  const { ann, vehicleId } = await setUp();
  await ann.post('/lockdowns', { name: 'New Year cover', start: '2027-01-01', end: '2027-01-10' });
  const p = await ann.get(`/offroad/preview?vehicleId=${vehicleId}&reasonCode=SVC&start=2027-01-04&end=2027-01-04`);
  assert.deepEqual(p.lockdowns, ['New Year cover']);
  const { request } = await ann.post('/offroad', { vehicleId, reasonCode: 'SVC', start: '2027-01-04', end: '2027-01-04' });
  assert.equal(request.status, 'applied');
  assert.equal(request.lockdowns.length, 1);
});

test('a booking left waiting by an earlier version can still go on the plan or be cancelled', async () => {
  const { ann, vehicleId } = await setUp();
  const rid = ann.store.newId();
  ann.store.commit('test', [['offroad', rid, {
    id: rid, vehicleId, reasonCode: 'MOT', start: '2027-01-04', end: '2027-01-04', days: 1, status: 'pending',
    createdAt: new Date().toISOString(), createdBy: 'bob-bbbb',
  }]]);
  const [old] = await ann.get('/offroad?scope=current');
  assert.equal(old.statusLabel, 'Not on the plan yet');
  assert.deepEqual(old.actions, { apply: true, withdraw: true, remove: false });
  await ann.post(`/offroad/${rid}/apply`);
  assert.equal((await plan(ann))[0], 'MOT');
});

test('bookings are checked like the server checked them', async () => {
  const { ann, vehicleId } = await setUp();
  await assert.rejects(ann.post('/offroad', { vehicleId, reasonCode: 'SVC', start: '2027-01-06', end: '2027-01-04' }), /on or after/);
  await assert.rejects(ann.post('/offroad', { vehicleId, reasonCode: 'NOPE', start: '2027-01-04', end: '2027-01-04' }), /reason/);
  await assert.rejects(ann.post('/offroad', { vehicleId, reasonCode: 'SVC', start: '2027-01-01', end: '2027-12-31' }), /up to 180 days/);
  await assert.rejects(ann.post('/offroad', { vehicleId: 999, reasonCode: 'SVC', start: '2027-01-04', end: '2027-01-04' }), /Unknown vehicle/);
});

test('set-up keeps the rules the database used to enforce', async () => {
  const { ann, vehicleId } = await setUp();
  await assert.rejects(ann.post('/vehicles', { fleetNumber: 'v1' }), /already in use/);
  await assert.rejects(ann.post('/teams', { name: 'north' }), /already a team/);
  await assert.rejects(ann.post('/codes', { code: 't1', label: 'x', category: 'duty' }), /already exists/);
  await assert.rejects(ann.del('/codes/T1'), /on the plan/);
  const teams = await ann.get('/teams');
  await assert.rejects(ann.del(`/teams/${teams[0].id}`), /Move this team/);

  // Renaming a code renames it on the plan.
  await ann.put('/codes/T1', { code: 'N1', label: 'North 1', category: 'duty', color: '#8ecae6' });
  assert.deepEqual(await plan(ann), ['N1', 'SP', 'N1']);

  // Holidays can be removed and added again on the same date.
  await ann.put('/holidays/2027-01-05', { name: 'Bank holiday' });
  await ann.del('/holidays/2027-01-05');
  await ann.put('/holidays/2027-01-05', { name: 'Again' });
  assert.deepEqual((await ann.get('/plan?from=2027-01-04&to=2027-01-06')).holidays, { '2027-01-05': 'Again' });

  // A tracked item that expires flags the vehicle unfit.
  const [ext] = (await ann.get('/asset-types')).filter((t) => t.code === 'EXT');
  await ann.post(`/vehicles/${vehicleId}/assets`, { assetTypeId: ext.id, position: 'Cab', expiresOn: '2026-12-01' });
  assert.match((await ann.get('/plan?from=2027-01-04&to=2027-01-06')).unfit[vehicleId][0], /Fire extinguisher \(Cab\) expired/);
  const due = await ann.get('/assets/due');
  assert.equal(due.items[0].status, 'expired');
});
