// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The inspector (src/core/inspector.js) says what the selection is: an
// element by its tag, class and size, a crumb of the path to a node, and the
// build step that shows it. The panel itself is the `inspector` engine harness
// mode's; these are its pure parts.

import test from 'node:test';
import assert from 'node:assert/strict';
import { describe, crumbLabel, buildStepOf } from '../src/core/inspector.js';
import { h } from './fake-nodes.mjs';

// ── describe ───────────────────────────────────────────────────────────────

test('an element is its tag, and its first class that is not the engine\'s', () => {
  assert.equal(describe(h('p')), 'p');
  assert.equal(describe(h('figure', { class: 'diagram wide' })), 'figure.diagram');
  assert.equal(describe(h('div', { class: 'dl-fit dl-x callout' })), 'div.callout');
  assert.equal(describe(h('div', { class: '  ' })), 'div');
});

test('a list counts its own points, not a nested list\'s', () => {
  const inner = h('ul', {}, h('li', {}, 'a'), h('li', {}, 'b'));
  assert.equal(describe(h('ul', {}, h('li', {}, 'one', inner), h('li', {}, 'two'))), 'ul · 2 items');
  assert.equal(describe(h('ol')), 'ol · 0 items');
});

test('a table counts its rows; a diagram its nodes', () => {
  assert.equal(describe(h('table', { class: 'compare' }, h('tr'), h('tr'), h('tr'))), 'table.compare · 3 rows');
  assert.equal(describe(h('svg', {}, h('g', {}, h('path'), h('circle')))), 'svg · 3 nodes');
});

// ── crumbLabel ─────────────────────────────────────────────────────────────

test('a leaf is its words, quoted', () => {
  assert.equal(crumbLabel(h('b', {}, '  Revenue   up  ')), '"Revenue up"');
  assert.equal(crumbLabel(h('em', {}, 'été 2026 ☀')), '"été 2026 ☀"');
});

test('a leaf\'s words past 18 characters are cut at 17, with an ellipsis', () => {
  assert.equal(crumbLabel(h('span', {}, 'eighteen chars ok')), '"eighteen chars ok"');
  assert.equal(crumbLabel(h('span', {}, 'exactly 18 chars!!')), '"exactly 18 chars!!"');
  assert.equal(crumbLabel(h('span', {}, 'nineteen characters')), '"nineteen characte…"');
});

test('an element with children, or no words, is what it is, without its size', () => {
  assert.equal(crumbLabel(h('ul', { class: 'steps' }, h('li', {}, 'a'))), 'ul.steps');
  assert.equal(crumbLabel(h('div', { class: 'spacer' })), 'div.spacer');
});

// ── buildStepOf ────────────────────────────────────────────────────────────

const slideWith = () => {
  const a = h('li', {}, 'first');
  const b = h('li', {}, 'second', h('b', {}, 'deep'));
  const c = h('p', {}, 'third');
  const list = h('ul', {}, a, b);
  const section = h('section', {}, list, c, h('h2', {}, 'title'));
  // steps a and b on click 1 and 2; c on click 4 (3 is an empty one)
  const rec = { steps: [{ el: a }, { el: b }, { el: c }], groups: [[0], [1], [], [2]] };
  return { a, b, c, list, section, rec };
};

test('no record, or no clicks, and everything is always there', () => {
  const { a } = slideWith();
  assert.equal(buildStepOf(undefined, a), 'always');
  assert.equal(buildStepOf({ steps: [], groups: [] }, a), 'always');
});

test('a step, or a node inside it, appears on its click', () => {
  const { a, b, c, rec } = slideWith();
  assert.equal(buildStepOf(rec, a), 'appears on step 1');
  assert.equal(buildStepOf(rec, b.children[0]), 'appears on step 2');
  assert.equal(buildStepOf(rec, c), 'appears on step 4');
});

test('an element that holds steps says which', () => {
  const { list, section, rec } = slideWith();
  assert.equal(buildStepOf(rec, list), 'holds steps 1–2');
  assert.equal(buildStepOf(rec, section), 'holds steps 1–4');
  const one = { steps: [{ el: list.children[1] }], groups: [[0]] };
  assert.equal(buildStepOf(one, list), 'holds step 1');
});

test('what no step touches is always there', () => {
  const { section, rec } = slideWith();
  assert.equal(buildStepOf(rec, section.children[2]), 'always');
});

test('a step whose element is gone is passed over', () => {
  const { a } = slideWith();
  assert.equal(buildStepOf({ steps: [{ el: null }, {}], groups: [[0, 1]] }, a), 'always');
});
