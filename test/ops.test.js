import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  merge, makeSnapshot, cleanOp, opsToKeep, newId, memberId, isMemberId, stateToJSON, KEEP_AFTER_SNAPSHOT_MS,
} from '../js/data/ops.js';

const op = (seq, at, changes, what = 'test') => ({ seq, at, what, changes });
const file = (id, ops) => ({ member: { id, name: id }, ops });

test('every computer builds the same fleet, whatever order the files are read in', () => {
  const a = file('ann-aaaa', [
    op(1, '2026-12-17T10:00:00.000Z', [['vehicles', '1', { id: 1, fleetNumber: 'V1', make: 'Ford' }]]),
    op(2, '2026-12-17T10:05:00.000Z', [['vehicles', '1', { model: 'Transit' }]]),
  ]);
  const b = file('bob-bbbb', [
    op(1, '2026-12-17T10:03:00.000Z', [['vehicles', '1', { make: 'Vauxhall' }]]),
  ]);
  const one = stateToJSON(merge({ files: [a, b] }).state);
  const two = stateToJSON(merge({ files: [b, a] }).state);
  assert.deepEqual(one, two);
  assert.deepEqual(one.vehicles['1'], { id: 1, fleetNumber: 'V1', make: 'Vauxhall', model: 'Transit' });
});

test('changes to different fields of one record both survive', () => {
  const { state } = merge({
    files: [
      file('ann-aaaa', [op(1, '2026-12-17T10:00:00.000Z', [['vehicles', '1', { id: 1, make: 'Ford' }]])]),
      file('bob-bbbb', [op(1, '2026-12-17T10:00:01.000Z', [['vehicles', '1', { model: 'Transit' }]])]),
    ],
  });
  assert.equal(state.vehicles.get('1').make, 'Ford');
  assert.equal(state.vehicles.get('1').model, 'Transit');
});

test('the later change to a field wins, and a clash is noted for the people involved', () => {
  const files = [
    file('ann-aaaa', [op(1, '2026-12-17T10:00:00.000Z', [['alloc', '1|2026-12-18', { code: 'T1' }]])]),
    file('bob-bbbb', [op(1, '2026-12-17T10:00:30.000Z', [['alloc', '1|2026-12-18', { code: 'SP' }]])]),
  ];
  const forAnn = merge({ files, me: 'ann-aaaa' });
  assert.equal(forAnn.state.alloc.get('1|2026-12-18').code, 'SP');
  assert.equal(forAnn.clashes.length, 1);
  assert.equal(forAnn.clashes[0].earlier.value, 'T1');
  assert.equal(forAnn.clashes[0].later.by, 'bob-bbbb');
  // Someone else entirely is not bothered with it.
  assert.equal(merge({ files, me: 'cat-cccc' }).clashes.length, 0);
});

test('changes far apart in time are not a clash', () => {
  const files = [
    file('ann-aaaa', [op(1, '2026-12-17T10:00:00.000Z', [['alloc', '1|2026-12-18', { code: 'T1' }]])]),
    file('bob-bbbb', [op(1, '2026-12-17T11:00:00.000Z', [['alloc', '1|2026-12-18', { code: 'SP' }]])]),
  ];
  assert.equal(merge({ files, me: 'ann-aaaa' }).clashes.length, 0);
});

test('a deleted record stays deleted when an out-of-date computer edits it', () => {
  const { state } = merge({
    files: [
      file('ann-aaaa', [
        op(1, '2026-12-17T10:00:00.000Z', [['teams', '5', { id: 5, name: 'North' }]]),
        op(2, '2026-12-17T10:10:00.000Z', [['teams', '5', { deleted: true }]]),
      ]),
      file('bob-bbbb', [op(1, '2026-12-17T10:20:00.000Z', [['teams', '5', { name: 'North depot' }]])]),
    ],
  });
  assert.equal(state.teams.get('5').deleted, true);
});

test('a snapshot plus the changes after it gives the same fleet as every change', () => {
  const ops = Array.from({ length: 30 }, (_, i) => op(i + 1, `2026-12-17T10:${String(i).padStart(2, '0')}:00.000Z`,
    [['alloc', `1|2026-12-${String(10 + (i % 5)).padStart(2, '0')}`, { code: `C${i}` }]]));
  const full = merge({ files: [file('ann-aaaa', ops)] });
  const firstHalf = merge({ files: [file('ann-aaaa', ops.slice(0, 15))] });
  const snap = makeSnapshot({ state: firstHalf.state, upTo: firstHalf.upTo, by: 'ann-aaaa' });
  // The file still holds all its changes: those in the snapshot are skipped.
  const fromSnap = merge({ snapshot: JSON.parse(JSON.stringify(snap)), files: [file('ann-aaaa', ops)] });
  assert.deepEqual(stateToJSON(fromSnap.state), stateToJSON(full.state));
  assert.equal(fromSnap.ops.length, 15);
});

test('nothing from a file can reach an object prototype or an unknown collection', () => {
  const evil = JSON.parse('{"seq":1,"at":"2026-12-17T10:00:00.000Z","changes":[["vehicles","1",{"__proto__":{"polluted":true},"fleetNumber":"V1"}],["users","1",{"x":1}],["__proto__","x",{"y":1}]]}');
  const clean = cleanOp(evil, 'ann-aaaa');
  assert.equal(clean.changes.length, 1);
  const { state } = merge({ files: [file('ann-aaaa', [evil])] });
  assert.equal(state.vehicles.get('1').fleetNumber, 'V1');
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(state.vehicles.get('1')), Object.prototype);
});

test('malformed changes are skipped, not fatal', () => {
  const { state, ops } = merge({
    files: [file('ann-aaaa', [
      null, 'nonsense', { seq: 0, at: 'x', changes: [] }, { seq: 2, at: 'not a date', changes: [] },
      op(3, '2026-12-17T10:00:00.000Z', [['teams', '1', { id: 1, name: 'A' }], 'junk', ['teams']]),
      op(3, '2026-12-17T10:00:00.000Z', [['teams', '1', { name: 'duplicate seq ignored' }]]),
    ])],
  });
  assert.equal(ops.length, 1);
  assert.equal(state.teams.get('1').name, 'A');
});

test('a file with a bad member id is ignored', () => {
  const { members } = merge({ files: [{ member: { id: '../../etc', name: 'x' }, ops: [] }, file('ok-1234', [])] });
  assert.deepEqual([...members.keys()], ['ok-1234']);
});

test('changes stay in their file for two weeks after the snapshot holds them', () => {
  const now = Date.parse('2026-12-31T00:00:00.000Z');
  const ops = [op(1, '2026-12-01T00:00:00.000Z', []), op(2, '2026-12-30T00:00:00.000Z', []), op(3, '2026-12-01T00:00:00.000Z', [])];
  const snap = { upTo: { 'ann-aaaa': 2 } };
  assert.deepEqual(opsToKeep(ops, snap, 'ann-aaaa', now).map((o) => o.seq), [2, 3]);
  assert.deepEqual(opsToKeep(ops, null, 'ann-aaaa', now).map((o) => o.seq), [1, 2, 3]);
  assert.ok(KEEP_AFTER_SNAPSHOT_MS >= 7 * 864e5);
});

test('ids are unique safe integers, and member ids are file-name safe', () => {
  const ids = new Set(Array.from({ length: 5000 }, () => newId()));
  assert.equal(ids.size, 5000);
  for (const i of ids) assert.ok(Number.isSafeInteger(i));
  const m = memberId('Sarah O\'Brien-Smith');
  assert.match(m, /^sarah-o-brien-smith-[a-z0-9]{4}$/);
  assert.ok(isMemberId(m));
  assert.ok(isMemberId(memberId('')));
  assert.ok(!isMemberId('../x'));
});
