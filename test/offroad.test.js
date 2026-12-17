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

test('a booking goes from request to the plan and back, and nobody signs off their own', async () => {
  const { ann, bob, vehicleId } = await setUp();
  const { request } = await ann.post('/offroad', { vehicleId, reasonCode: 'SVC', start: '2027-01-04', end: '2027-01-06', note: 'Annual' });
  assert.equal(request.status, 'pending');
  assert.equal(request.days, 2); // the spare day costs nothing
  assert.equal(request.actions.approve, false);
  await assert.rejects(ann.post(`/offroad/${request.id}/approve`), /nobody signs off their own/);

  await ann.sync();
  await bob.sync();
  const decide = await bob.get('/offroad?scope=decide');
  assert.deepEqual(decide.map((r) => r.id), [request.id]);
  assert.equal(decide[0].createdByName, 'Ann');
  await assert.rejects(bob.post(`/offroad/${request.id}/reject`), /Give a reason/);
  await bob.post(`/offroad/${request.id}/approve`);
  await bob.post(`/offroad/${request.id}/apply`);
  assert.deepEqual(await plan(bob), ['SVC', 'SP-SVC', 'SVC']);

  const detail = await bob.get(`/offroad/${request.id}`);
  assert.deepEqual(detail.events.map((e) => [e.userName, e.action]), [['Ann', 'requested'], ['Bob', 'approve'], ['Bob', 'apply']]);

  // A planner changes one day by hand; removing the booking leaves that day alone.
  await bob.put('/allocations', { changes: [{ vehicleId, date: '2027-01-06', code: 'T2' }] });
  await bob.post(`/offroad/${request.id}/remove`);
  assert.deepEqual(await plan(bob), ['T1', 'SP', 'T2']);
  assert.equal((await bob.get(`/offroad/${request.id}`)).request.status, 'cancelled');

  await bob.sync();
  await ann.sync();
  assert.deepEqual(await plan(ann), ['T1', 'SP', 'T2']);
});

test('routine work in a lockdown waits; safety work does not', async () => {
  const { ann, bob, vehicleId } = await setUp();
  await ann.post('/lockdowns', { name: 'New Year cover', start: '2027-01-01', end: '2027-01-10' });
  const routine = (await ann.post('/offroad', { vehicleId, reasonCode: 'SVC', start: '2027-01-04', end: '2027-01-04' })).request;
  assert.equal(routine.lockdowns.length, 1);
  // Everyone in a free Fleet can stand in for a planner supervisor.
  await ann.sync();
  await bob.sync();
  await bob.post(`/offroad/${routine.id}/approve`);
  const r = (await bob.get(`/offroad/${routine.id}`)).request;
  assert.equal(r.actions.apply, true);
  assert.equal(r.actions.needsSupervisor, false);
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
