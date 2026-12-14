// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// A table typed into in place (src/core/list-session.js): which cells a
// session writes, and a column's width while its edge is dragged. The session
// itself is the `listkeys` and `table*` engine harness modes'; these are its
// pure parts.

import test from 'node:test';
import assert from 'node:assert/strict';
import { changedCells, dragWidth } from '../src/core/list-session.js';

/** Rows of cells as the session sees them: `innerHTML`, `isConnected`, `parentElement`. */
function table(...rows) {
  const trs = rows.map((cells) => {
    const tr = { cells: [] };
    tr.cells = cells.map((innerHTML) => ({ innerHTML, isConnected: true, parentElement: tr }));
    return tr;
  });
  return { rows: trs, cellsOf: (tr) => tr.cells, at: (r, c) => trs[r].cells[c] };
}

test('nothing edited writes nothing', () => {
  const t = table(['a', 'b']);
  assert.deepEqual(changedCells(new Map(), { ...t, added: [] }), []);
});

test('a cell left as it was is not written; one changed is, by row and column', () => {
  const t = table(['Name', 'Score'], ['Ada', '10']);
  t.at(1, 1).innerHTML = '12';
  const cells = new Map([[t.at(0, 0), 'Name'], [t.at(1, 1), '10']]);
  assert.deepEqual(changedCells(cells, { ...t, added: [] }), [{ row: 1, col: 1, html: '12' }]);
});

test('a cell emptied in a row that was there is written empty', () => {
  const t = table(['Ada', '10']);
  t.at(0, 1).innerHTML = '';
  assert.deepEqual(changedCells(new Map([[t.at(0, 1), '10']]), { ...t, added: [] }), [{ row: 0, col: 1, html: '' }]);
});

test('an added row writes the cells typed in, not its empty ones', () => {
  const t = table(['Ada', '10'], ['Zoë', '']);
  const cells = new Map([[t.at(1, 0), ''], [t.at(1, 1), '']]);
  assert.deepEqual(changedCells(cells, { ...t, added: [t.rows[1]] }), [{ row: 1, col: 0, html: 'Zoë' }]);
});

test('a cell gone from the page is passed over', () => {
  const t = table(['a', 'b']);
  t.at(0, 0).innerHTML = 'changed';
  t.at(0, 0).isConnected = false;
  assert.deepEqual(changedCells(new Map([[t.at(0, 0), 'a']]), { ...t, added: [] }), []);
});

test('what the browser adds is cleaned: a style only stays when the cell had one', () => {
  const t = table(['x', 'y']);
  t.at(0, 0).innerHTML = '<b style="color: red">x</b>';
  t.at(0, 1).innerHTML = '<b style="color: red">y</b>';
  const cells = new Map([[t.at(0, 0), 'x'], [t.at(0, 1), '<b style="color: red">old</b>']]);
  assert.deepEqual(changedCells(cells, { ...t, added: [] }), [
    { row: 0, col: 0, html: '<b>x</b>' },
    { row: 0, col: 1, html: '<b style="color: red">y</b>' },
  ]);
});

test('a column dragged is as wide as the press moved it, in percent of the table', () => {
  const d = { start: 100, x: 500, min: 40, max: 760, table: 800 };
  assert.equal(dragWidth(d, 500), 12.5);
  assert.equal(dragWidth(d, 600), 25);
  assert.equal(dragWidth(d, 450), 6.25);
});

test('a column dragged never goes past the drag\'s limits', () => {
  const d = { start: 100, x: 500, min: 40, max: 760, table: 800 };
  assert.equal(dragWidth(d, -10_000), 5);
  assert.equal(dragWidth(d, 10_000), 95);
});
