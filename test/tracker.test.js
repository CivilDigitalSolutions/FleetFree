// The vehicle tracker: service countdown, due dates, weekly mileage.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryFolder, person } from './helpers.js';
import { dueStatus, serviceStatus, usageHistory } from '../js/core/tracker.js';
import { today, addDays, startOfWeek } from '../js/core/dates.js';

async function setUp() {
  const folder = memoryFolder();
  const ann = await person(folder, 'Ann', 'ann-aaaa', { seed: true });
  const { id: teamId } = await ann.post('/teams', { name: 'North' });
  const { id: vid } = await ann.post('/vehicles', { fleetNumber: 'V1', teamId, identifier: 'Unit 7', location: 'Depot A' });
  return { folder, ann, vid };
}

test('identifier and location replace the VIN, and a VIN already kept shows as the identifier', async () => {
  const { ann, vid } = await setUp();
  let [v] = (await ann.get('/tracker')).vehicles;
  assert.equal(v.identifier, 'Unit 7');
  assert.equal(v.location, 'Depot A');
  ann.store.commit('test', [['vehicles', String(vid), { identifier: undefined, vin: 'WDB123' }]]);
  delete ann.store.state.vehicles.get(String(vid)).identifier;
  [v] = (await ann.get('/tracker')).vehicles;
  assert.equal(v.identifier, 'WDB123');
});

test('the service countdown flags amber under 1000 miles and red when due', async () => {
  const { ann, vid } = await setUp();
  await ann.patch(`/vehicles/${vid}/tracker`, { serviceMileage: 60000 });
  let r = await ann.put('/mileage', { vehicleId: vid, miles: 58500 });
  assert.equal(r.service.toGo, 1500);
  assert.equal(r.service.status, 'ok');
  r = await ann.put('/mileage', { vehicleId: vid, miles: 59200 });
  assert.equal(r.service.toGo, 800);
  assert.equal(r.service.status, 'due');
  const plan = await ann.get(`/plan?from=${today()}&to=${today()}`);
  assert.deepEqual(plan.service[vid], { toGo: 800, status: 'due', mileage: 59200, serviceMileage: 60000 });
  assert.equal(serviceStatus(0), 'overdue');
  assert.equal(serviceStatus(999), 'due');
  assert.equal(serviceStatus(1000), 'ok');
});

test('due dates and notes are kept per field, and flagged by how near they are', async () => {
  const { ann, vid } = await setUp();
  const now = today();
  await ann.patch(`/vehicles/${vid}/tracker`, { motDueOn: addDays(now, 10), redFireDueOn: addDays(now, -1), otherLabel: 'Tail lift LOLER', otherDueOn: addDays(now, 90) });
  await ann.patch(`/vehicles/${vid}/tracker`, { note: 'Rear camera faulty', pncDueOn: addDays(now, 200) });
  const [v] = (await ann.get('/tracker')).vehicles;
  assert.equal(v.note, 'Rear camera faulty');
  assert.equal(v.otherLabel, 'Tail lift LOLER');
  assert.equal(v.due.motDueOn, 'due');
  assert.equal(v.due.redFireDueOn, 'overdue');
  assert.equal(v.due.otherDueOn, 'ok');
  assert.equal(v.due.brakeFluidDueOn, null);
  await assert.rejects(ann.patch(`/vehicles/${vid}/tracker`, { motDueOn: '2027-02-30' }), /MOT must be YYYY-MM-DD/);
  // Editing the vehicle itself leaves the tracker alone.
  await ann.put(`/vehicles/${vid}`, { fleetNumber: 'V1', teamId: v.teamId, identifier: 'Unit 8' });
  const [after] = (await ann.get('/tracker')).vehicles;
  assert.equal(after.motDueOn, addDays(now, 10));
  assert.equal(after.identifier, 'Unit 8');
  assert.equal(dueStatus(null, now), null);
});

test('weekly mileage builds a history of use, and odd readings are pointed out', async () => {
  const { ann, folder, vid } = await setUp();
  const monday = startOfWeek(today());
  await ann.put('/mileage', { vehicleId: vid, week: addDays(monday, -14), miles: 10000 });
  await ann.put('/mileage', { vehicleId: vid, week: addDays(monday, -7) + '', miles: 10400 });
  // Any day in the week counts for that week.
  await ann.put('/mileage', { vehicleId: vid, week: addDays(monday, 2), miles: 10950 });
  const r = await ann.put('/mileage', { vehicleId: vid, week: addDays(monday, -3), miles: 9000 });
  assert.match(r.warning, /lower than the 10,000/);
  await ann.put('/mileage', { vehicleId: vid, week: addDays(monday, -7), miles: 10400 });
  await assert.rejects(ann.put('/mileage', { vehicleId: vid, week: addDays(monday, 7), miles: 11000 }), /not started/);

  const { history } = await ann.get(`/vehicles/${vid}/mileage`);
  assert.deepEqual(history.map((h) => [h.week, h.miles, h.used]), [
    [monday, 10950, 550],
    [addDays(monday, -7), 10400, 400],
    [addDays(monday, -14), 10000, null],
  ]);
  assert.equal(history[0].byName, 'Ann');

  // Blank clears a week's reading; a colleague sees the same history.
  await ann.put('/mileage', { vehicleId: vid, week: monday, miles: '' });
  await ann.sync();
  const bob = await person(folder, 'Bob', 'bob-bbbb');
  await bob.sync();
  const seen = (await bob.get(`/vehicles/${vid}/mileage`)).history.map((h) => h.miles);
  assert.deepEqual(seen, [10400, 10000]);
  const [row] = (await bob.get('/tracker')).vehicles;
  assert.equal(row.thisWeek, null);
  assert.equal(row.lastWeek.miles, 10400);
});

test('weeks without a reading spread the use over the gap', () => {
  const h = usageHistory([{ week: '2026-11-02', miles: 1000 }, { week: '2026-11-23', miles: 1900 }]);
  assert.deepEqual(h.map((x) => [x.used, x.weeks, x.perWeek]), [[900, 3, 300], [null, null, null]]);
});

test('the tracker and mileage go into the export, and the published copy leaves out notes and restricted vehicles', async () => {
  const { ann, vid } = await setUp();
  const { id: hidden } = await ann.post('/vehicles', { fleetNumber: 'V9', restricted: true });
  await ann.patch(`/vehicles/${vid}/tracker`, { serviceMileage: 20000, motDueOn: '2027-03-01', note: 'Private note' });
  await ann.put('/mileage', { vehicleId: vid, miles: 19500 });
  await ann.patch(`/vehicles/${hidden}/tracker`, { motDueOn: '2027-04-01' });
  const { trackerSheet, mileageSheet, vehicleSheet } = await import('../js/sheets/routes.js');
  const full = trackerSheet(ann.store.state);
  const head = full.rows[0];
  const v1 = full.rows.find((r) => r[0] === 'V1');
  assert.equal(v1[head.indexOf('Miles to service')], 500);
  assert.equal(v1[head.indexOf('MOT')], '2027-03-01');
  assert.equal(v1[head.indexOf('Notes')], 'Private note');
  assert.equal(v1[head.indexOf('Identifier')], 'Unit 7');
  const pub = trackerSheet(ann.store.state, { detail: false });
  assert.ok(!pub.rows[0].includes('Notes') && !pub.rows[0].includes('Identifier'));
  assert.ok(!pub.rows.some((r) => r[0] === 'V9'));
  assert.deepEqual(mileageSheet(ann.store.state).rows[1].slice(0, 1), ['V1']);
  const vs = vehicleSheet(ann.store.state);
  assert.deepEqual(vs.rows[0].slice(5, 7), ['Identifier', 'Location']);
  assert.deepEqual(vs.rows.find((r) => r[0] === 'V1').slice(5, 7), ['Unit 7', 'Depot A']);
});

test('the tracker carries the last 17 weeks of readings, for its history columns', async () => {
  const { ann, vid } = await setUp();
  const monday = startOfWeek(today());
  await ann.put('/mileage', { vehicleId: vid, week: addDays(monday, -7 * 20), miles: 1000 });
  await ann.put('/mileage', { vehicleId: vid, week: addDays(monday, -7 * 17), miles: 2000 });
  await ann.put('/mileage', { vehicleId: vid, week: addDays(monday, -7), miles: 9000 });
  const t = await ann.get('/tracker');
  assert.equal(t.historyWeeks.length, 17);
  assert.equal(t.historyWeeks[0], addDays(monday, -7 * 17));
  assert.equal(t.historyWeeks.at(-1), addDays(monday, -7));
  const [row] = t.vehicles;
  assert.deepEqual(row.weekly, { [addDays(monday, -7 * 17)]: 2000, [addDays(monday, -7)]: 9000 });
});
