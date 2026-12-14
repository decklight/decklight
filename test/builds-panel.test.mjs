// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The Builds tab (src/core/builds-panel.js) names each step in words: what an
// element reads as, and what kind of thing it is when it reads as nothing.
// The tab itself is the `builds` engine harness mode's; these are its pure parts.

import test from 'node:test';
import assert from 'node:assert/strict';
import { EFFECTS, wordsOf, whatIs, describe } from '../src/core/builds-panel.js';
import { h } from './fake-nodes.mjs';

// ── wordsOf ────────────────────────────────────────────────────────────────

test('an empty element reads as nothing', () => {
  assert.equal(wordsOf(h('div')), '');
});

test('table cells read apart, not run together', () => {
  const row = h('tr', {}, h('td', {}, 'Tools fail'), h('td', {}, 'Retry budget'));
  assert.equal(wordsOf(h('table', {}, row)).replace(/\s+/g, ' ').trim(), 'Tools fail Retry budget');
});

test('inline markup reads as one run of words', () => {
  assert.equal(wordsOf(h('p', {}, 'Ship ', h('b', {}, 'weekly'), ', not monthly')), 'Ship weekly, not monthly');
});

test('notes and scripts are not read', () => {
  const slide = h('section', {}, h('h2', {}, 'Plan'), h('aside', { class: 'notes' }, 'say this'), h('script', {}, 'x()'), h('style', {}, 'p{}'), h('template', {}, 'later'));
  assert.equal(wordsOf(slide).trim(), 'Plan');
});

test('text in another script is read as written', () => {
  assert.equal(wordsOf(h('li', {}, 'Résumé — 日本語のテキスト')), 'Résumé — 日本語のテキスト');
});

// ── whatIs ─────────────────────────────────────────────────────────────────

test('no element is a step', () => {
  assert.equal(whatIs(null), 'step');
  assert.equal(whatIs({}), 'step');
});

test('a picture is named by the first words of its alt text', () => {
  assert.equal(whatIs(h('img', { alt: 'A team around a whiteboard in Lyon' })), 'picture: A team around a…');
  assert.equal(whatIs(h('img', { alt: 'Équipe' })), 'picture: Équipe');
  assert.equal(whatIs(h('img')), 'picture');
  assert.equal(whatIs(h('img', { alt: '' })), 'picture');
});

test('a chart, on the element or a child of it, is a chart', () => {
  assert.equal(whatIs(h('div', { 'data-chart': 'bar' }, 'Revenue')), 'chart');
  assert.equal(whatIs(h('figure', {}, h('div', { 'data-chart': 'line' }))), 'chart');
});

test('a diagram counts the strokes it draws', () => {
  assert.equal(whatIs(h('svg')), 'diagram');
  assert.equal(whatIs(h('svg', {}, h('path', { class: 'draw-stroke' }))), 'diagram · 1 stroke');
  assert.equal(whatIs(h('svg', {}, h('path', { class: 'draw-stroke' }), h('g', {}, h('line', { class: 'draw-stroke' })))), 'diagram · 2 strokes');
});

test('a code block is code, whatever it says', () => {
  assert.equal(whatIs(h('pre', {}, h('code', {}, 'const x = 1;'))), 'code');
});

test('anything else is named by its first six words', () => {
  assert.equal(whatIs(h('p', {}, 'one two three four five six seven')), 'one two three four five six…');
  assert.equal(whatIs(h('h2', {}, '  Plan  ')), 'Plan');
});

test('a wordless element is named by what it holds, or by its tag', () => {
  assert.equal(whatIs(h('div', {}, h('img'))), 'picture');
  const shape = h('rect');
  h('svg', {}, shape);
  assert.equal(whatIs(shape), 'a shape');
  assert.equal(whatIs(h('hr')), 'hr');
});

// ── describe ───────────────────────────────────────────────────────────────

test('a step with no style fades in, and is named by what it is', () => {
  const el = h('li', {}, 'First point');
  assert.deepEqual(describe({ el }), { label: 'First point', effect: 'fade', owner: null, el, container: null });
});

test('a step keeps the style it was given', () => {
  const el = h('p', { 'data-build-style': 'zoom' }, 'Big news');
  assert.equal(describe({ el }).effect, 'zoom');
});

test('a stage of a code block is a lines step, labelled as its provider says', () => {
  const el = h('pre');
  const out = describe({ kind: 'provider', el, sub: 1, provider: { label: (n) => `draw lines ${n}` } });
  assert.deepEqual(out, { label: 'draw lines 2', effect: 'lines', owner: 'code', el });
});

test('a stage of a diagram is a draw step, without the word "draw"', () => {
  const el = h('svg');
  assert.deepEqual(describe({ kind: 'provider', el, sub: 0, provider: { label: (n) => `draw stage ${n}` } }), { label: 'stage 1', effect: 'draw', owner: 'stroke', el });
  assert.equal(describe({ kind: 'provider', el, sub: 2, provider: {} }).label, 'stage 3');
});

test('none is the last effect offered: a real step that arrives at once', () => {
  assert.equal(EFFECTS.at(-1), 'none');
  assert.equal(new Set(EFFECTS).size, EFFECTS.length);
});
