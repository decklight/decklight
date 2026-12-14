// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Dragging an element by its handle (src/core/element-move.js): where a drop
// would put it, and the line drawn there. The drag itself is the `move*`
// engine harness modes'; this is its geometry. The move in the file is
// element-move.test.mjs's.

import test from 'node:test';
import assert from 'node:assert/strict';
import { dropTarget, sideBySide } from '../src/core/element-move.js';

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const BASE = rect(0, 0, 1280, 720);

// a title, a paragraph and a list, one above the other, at slots 0, 1, 2
const STACK = [rect(100, 100, 600, 60), rect(100, 200, 800, 100), rect(100, 340, 700, 200)];
const drop = (from, x, y, rects = STACK, base = BASE) => dropTarget({ rects, slots: rects.map((_, i) => i), from, base, x, y });

test('no peers: no drop', () => {
  assert.equal(dropTarget({ rects: [], slots: [], from: 0, base: BASE, x: 10, y: 10 }), null);
});

test('boxes side by side overlap most of their height; boxes stacked do not', () => {
  assert.ok(sideBySide(rect(0, 0, 100, 100), rect(120, 10, 100, 100)));
  assert.ok(!sideBySide(rect(0, 0, 100, 100), rect(0, 120, 100, 100)));
  assert.ok(!sideBySide(rect(0, 0, 100, 100), rect(120, 60, 100, 100)), 'overlapping by 40%: not a row');
  assert.ok(!sideBySide(rect(0, 0, 100, 100), null));
});

test('a drop on the top half of a peer goes before it, on the bottom half after it', () => {
  assert.equal(drop(0, 400, 210).to, 0, 'the title over the paragraph\'s top: back where it was');
  assert.equal(drop(0, 400, 290).to, 1, 'the title under the paragraph');
  assert.equal(drop(0, 400, 530).to, 2, 'the title last');
  assert.equal(drop(2, 400, 110).to, 0, 'the list first');
});

test('the line across a stack sits midway in the gap, as wide as the widest peer', () => {
  assert.deepEqual(drop(0, 400, 290).at, { left: 100, top: 320, width: 800, height: 0, row: false });
});

test('past the first or the last peer, the line sits 8px out from it', () => {
  assert.equal(drop(2, 400, 105).at.top, 92);
  assert.equal(drop(0, 400, 535).at.top, 548);
});

test('a drop far from every peer goes beside the nearest one', () => {
  assert.equal(drop(0, 1200, 700).to, 2);
  assert.equal(drop(2, -500, -500).to, 0);
});

test('the line is in the root\'s coordinates', () => {
  const d = drop(0, 400, 290, STACK, rect(50, 20, 1280, 720));
  assert.equal(d.at.left, 50);
  assert.equal(d.at.top, 300);
});

// two columns of a split layout, at slots 1 and 2, under a title at slot 0
const SPLIT = [rect(100, 200, 500, 300), rect(680, 200, 500, 300)];
const dropSplit = (from, x, y) => dropTarget({ rects: SPLIT, slots: [1, 2], from, base: BASE, x, y });

test('between columns, left or right of a peer\'s middle decides, and the line runs down', () => {
  assert.equal(dropSplit(1, 1000, 300).to, 2, 'the left column to the right of the right one');
  const d = dropSplit(2, 200, 300);
  assert.equal(d.to, 1);
  assert.deepEqual(d.at, { left: 92, top: 200, width: 0, height: 300, row: true });
});

test('the line between two columns sits midway in their gutter', () => {
  assert.equal(dropSplit(0, 700, 300).at.left, 640);
  assert.equal(dropSplit(0, 500, 300).at.left, 640);
});
