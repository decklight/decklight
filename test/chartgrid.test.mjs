// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The Data tab (src/core/chartgrid.js): what typing in one cell of the grid
// makes of the chart's JSON. The splices themselves are chartdata.js's
// (chartdata.test.mjs); this is which one a cell calls, and what a cell does
// with a number that is not one. The grid itself is the `chartgrid` engine
// harness mode's.

import test from 'node:test';
import assert from 'node:assert/strict';
import { cellEdit } from '../src/core/chartgrid.js';

const BAR = '{"type":"bar","labels":["Q1","Q2"],"series":[{"name":"Rev","data":[10,20]}]}';
const dataOf = (r) => JSON.parse(r.next).series[0].data;

const LINE = `{ "labels": ["Mon", "Tue", "Wed"],
  "series": [ { "name": "load", "data": [1, 2, 3] },
              { "name": "normal", "type": "band", "band": { "low": [0, 1, 2], "high": [2, 3, 4] } } ] }`;

test('a number typed in a cell is written as typed', () => {
  for (const [typed, written] of [['15', 15], [' 2.5 ', 2.5], ['-3', -3], ['1e3', 1000]]) {
    const r = cellEdit(BAR, { row: 0, col: 0, value: typed });
    assert.deepEqual({ ok: r.ok, number: r.number }, { ok: true, number: true }, typed);
    assert.deepEqual(dataOf(r), [written, 20], typed);
  }
});

test('a cleared cell is a gap: JSON null', () => {
  const r = cellEdit(BAR, { row: 1, col: 0, value: '', was: '20' });
  assert.equal(r.ok, true);
  assert.deepEqual(dataOf(r), [10, null]);
});

test('a comma decimal is not a number: the cell keeps what it held when the caret came in', () => {
  const r = cellEdit(BAR, { row: 0, col: 0, value: '1,5', was: '10' });
  assert.equal(r.ok, false);
  assert.equal(r.number, true);
  assert.equal(r.next, BAR, 'what it held: the file as it was');
});

test('a number half typed (19 on the way to 19o) is not written; what the cell held is', () => {
  const r = cellEdit(BAR, { row: 0, col: 0, value: '19o', was: '10' });
  assert.equal(r.ok, false);
  assert.deepEqual(dataOf(r), [10, 20]);
});

test('a bad number in a cell that was empty leaves it a gap', () => {
  assert.deepEqual(dataOf(cellEdit(BAR, { row: 0, col: 0, value: 'abc', was: '' })), [null, 20]);
});

test('a bad number over a bad number changes nothing', () => {
  assert.deepEqual(cellEdit(BAR, { row: 0, col: 0, value: '1,5', was: 'x' }), { next: null, ok: false, number: true });
});

test('a series name and a row label take any words, in any script', () => {
  const name = cellEdit(BAR, { row: -1, col: 0, value: 'Revenu été' });
  assert.deepEqual({ ok: name.ok, number: name.number }, { ok: true, number: false });
  assert.equal(JSON.parse(name.next).series[0].name, 'Revenu été');
  assert.deepEqual(JSON.parse(cellEdit(BAR, { row: 1, col: -1, value: 'T2 ☀' }).next).labels, ['Q1', 'T2 ☀']);
  assert.deepEqual(JSON.parse(cellEdit(BAR, { row: 0, col: -1, value: '' }).next).labels, ['', 'Q2']);
});

test('a band\'s edge is its own list', () => {
  const r = cellEdit(LINE, { row: 1, col: 1, part: 'high', value: '9' });
  assert.deepEqual(JSON.parse(r.next).series[1].band, { low: [0, 1, 2], high: [2, 9, 4] });
  assert.equal(cellEdit(LINE, { row: 0, col: 1, part: 'low', value: '1,5', was: '0' }).next, LINE);
});

test('a marker\'s words tick its row', () => {
  const r = cellEdit(LINE, { row: 2, col: 0, part: 'label', value: 'pic' });
  assert.deepEqual({ ok: r.ok, number: r.number }, { ok: true, number: false });
  assert.deepEqual(JSON.parse(r.next).series[0].markers, [{ at: 'Wed', label: 'pic' }]);
});

test('a cell past the grid\'s edge is refused by the splice', () => {
  assert.throws(() => cellEdit(BAR, { row: 5, col: 0, value: '1' }), /no such cell/);
  assert.throws(() => cellEdit(BAR, { row: 0, col: 3, value: '1' }), /no such cell/);
});
