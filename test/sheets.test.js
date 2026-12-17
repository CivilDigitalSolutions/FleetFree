import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryFolder, person, fakeFile } from './helpers.js';
import { writeXlsx, readXlsx } from '../js/sheets/xlsx.js';
import { readZip, writeZip, crc32 } from '../js/sheets/zip.js';
import { readWorkbook } from '../js/sheets/index.js';
import { publishedSheets } from '../js/sheets/routes.js';

test('a workbook written here reads back the same', async () => {
  const bytes = await writeXlsx([
    { name: 'Plan', rows: [['Fleet number', 'Note'], ['V1', 'Café & <tea>'], ['V2', 42]], freeze: { rows: 1 } },
    { name: 'Bad/name*', rows: [['x']] },
  ]);
  const sheets = await readXlsx(bytes);
  assert.deepEqual(sheets.map((s) => s.name), ['Plan', 'Bad name']);
  assert.deepEqual(sheets[0].rows, [['Fleet number', 'Note'], ['V1', 'Café & <tea>'], ['V2', 42]]);
});

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('a zip that lies about its size is refused', async () => {
  const bytes = await writeZip([{ name: 'a.txt', data: 'x'.repeat(10000) }]);
  // Declare 10 bytes where 10000 inflate: central directory "uncompressed" at offset 24.
  const view = new DataView(bytes.buffer);
  const central = bytes.length - 22 - 46 - 'a.txt'.length;
  view.setUint32(central + 24, 10, true);
  const zip = readZip(bytes);
  await assert.rejects(zip.read('a.txt'), /damaged/);
});

test('a zip with a wrong checksum is refused', async () => {
  const bytes = await writeZip([{ name: 'a.txt', data: 'hello' }]);
  const view = new DataView(bytes.buffer);
  const central = bytes.length - 22 - 46 - 'a.txt'.length;
  view.setUint32(central + 16, 12345, true);
  await assert.rejects(readZip(bytes).read('a.txt'), /damaged/);
});

test('things that are not spreadsheets are refused politely', async () => {
  await assert.rejects(readWorkbook(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])), /old-style \.xls/);
  await assert.rejects(readWorkbook(new Uint8Array([0x00, 0x01, 0x02, 0x03])), /not a spreadsheet/);
  await assert.rejects(readWorkbook(new Uint8Array([])), /empty/);
  const csv = await readWorkbook(new TextEncoder().encode('﻿Fleet number,Reg\nV1,AB12CDE\n'));
  assert.deepEqual(csv[0].rows.slice(0, 2), [['Fleet number', 'Reg'], ['V1', 'AB12CDE']]);
});

async function fleet() {
  const ann = await person(memoryFolder(), 'Ann', 'ann-aaaa', { seed: true });
  await ann.post('/teams', { name: 'North' });
  return ann;
}

test('vehicles import: previewed first, then applied as one change', async () => {
  const ann = await fleet();
  const csv = new TextEncoder().encode('Fleet No,Registration,Team,Make\nV1,ab12 cde,North,Ford\nV2,,South,Vauxhall\n');
  await assert.rejects(ann.upload('/import?kind=vehicles', fakeFile(csv, 'v.csv')), /1 problem/);
  const preview = await ann.upload('/import?kind=vehicles&dryRun=1&createTeams=1', fakeFile(csv, 'v.csv'));
  assert.equal(preview.dryRun, true);
  assert.deepEqual(preview.summary.newTeams, ['South']);
  assert.equal((await ann.get('/vehicles')).length, 0);
  const before = ann.store.ops.length;
  await ann.upload('/import?kind=vehicles&createTeams=1', fakeFile(csv, 'v.csv'));
  assert.equal(ann.store.ops.length, before + 1);
  const vehicles = await ann.get('/vehicles');
  assert.deepEqual(vehicles.map((v) => [v.fleetNumber, v.registration, v.make]), [['V1', 'AB12CDE', 'Ford'], ['V2', null, 'Vauxhall']]);
  // Importing again only changes what differs.
  const again = await ann.upload('/import?kind=vehicles&dryRun=1', fakeFile(new TextEncoder().encode('Fleet No,Make\nV1,Ford\nV2,Ford\n')));
  assert.deepEqual(again.rows.map((r) => r.action), ['unchanged', 'update']);
});

test('plan export and import round-trip', async () => {
  const ann = await fleet();
  const [north] = await ann.get('/teams');
  const { id: vehicleId } = await ann.post('/vehicles', { fleetNumber: 'V1', teamId: north.id });
  await ann.put('/allocations', { changes: [{ vehicleId, date: '2027-01-04', code: 'T1' }, { vehicleId, date: '2027-01-05', code: 'SP' }] });
  const dl = await ann.get('/export?sheet=plan&from=2027-01-04&to=2027-01-05');
  assert.equal(dl.filename, 'test-fleet-plan-2027-01-04-to-2027-01-05.xlsx');
  const [sheet] = await readXlsx(dl.data);
  assert.deepEqual(sheet.rows[1], ['V1', null, 'North', 'T1', 'SP']);

  // Change a cell in the "spreadsheet" and import it.
  sheet.rows[1][4] = 'T2';
  const edited = await writeXlsx([sheet]);
  const result = await ann.upload('/import?kind=plan', fakeFile(edited));
  assert.equal(result.summary.set, 1);
  assert.equal(result.summary.unchanged, 1);
  const plan = await ann.get('/plan?from=2027-01-04&to=2027-01-05');
  assert.deepEqual(plan.allocations.map((a) => a[2]), ['T1', 'T2']);
});

test('the published workbook hides private codes and restricted vehicles', async () => {
  const ann = await fleet();
  const [north] = await ann.get('/teams');
  const { id: open } = await ann.post('/vehicles', { fleetNumber: 'V1', registration: 'AB12CDE', teamId: north.id });
  const { id: covert } = await ann.post('/vehicles', { fleetNumber: 'V9', registration: 'ZZ99ZZZ', make: 'Unmarked', teamId: north.id, restricted: true });
  await ann.put('/allocations', { changes: [{ vehicleId: open, date: '2026-12-17', code: 'RTC' }, { vehicleId: covert, date: '2026-12-17', code: 'T1' }] });
  await ann.put('/postings', { changes: [{ vehicleId: covert, date: '2026-12-17', typeId: (await ann.get('/posting-types'))[0].id, detail: 'Obs at 12 High St' }] });
  await ann.post('/offroad', { vehicleId: covert, reasonCode: 'REP', start: '2026-12-20', end: '2026-12-21' });

  const { sheets, from, to } = publishedSheets(ann.store.state, { today: '2026-12-17', by: 'Ann' });
  assert.equal(from, '2026-12-07'); // a week back from Monday 14 Dec
  assert.equal(to, '2027-02-14'); // eight weeks ahead, to a Sunday
  const byName = Object.fromEntries(sheets.map((s) => [s.name, s.rows]));
  const text = JSON.stringify(sheets);
  assert.ok(!text.includes('ZZ99ZZZ'));
  assert.ok(!text.includes('Unmarked'));
  assert.ok(!text.includes('High St'));
  assert.ok(!text.includes('Collision'));
  const head = byName.Plan[0];
  const col = head.indexOf('2026-12-17');
  assert.deepEqual(byName.Plan.slice(1).map((r) => [r[0], r[1], r[col]]), [['V1', 'AB12CDE', '*'], ['V9', null, 'T1']]);
  assert.equal(byName['Off road'].length, 1); // the restricted vehicle's booking is left out
  assert.ok(byName.Key.some((r) => r[0] === '*'));
  // And it is a real workbook.
  const bytes = await writeXlsx(sheets);
  assert.equal((await readXlsx(bytes)).length, sheets.length);
});
