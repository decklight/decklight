// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Find and replace's panel (src/core/find-replace.js): how many matches the
// slides show across formatting, which a search of the file cannot reach, and
// the words it says them in. The search and the replace are the file's
// (cli/find-replace.mjs, tested in find-replace.test.mjs); the panel itself is
// the `findreplace` engine harness mode's.

import test from 'node:test';
import assert from 'node:assert/strict';
import { acrossFormatting, plural, escapeRe } from '../src/core/find-replace.js';
import { h, installWalker } from './fake-nodes.mjs';

const slide = (...blocks) => h('section', {}, ...blocks);

test('an empty or blank search finds nothing across formatting', (t) => {
  installWalker(t);
  const deck = [slide(h('p', {}, h('b', {}, 'quar'), 'ter'))];
  assert.equal(acrossFormatting(deck, ''), 0);
  assert.equal(acrossFormatting(deck, '   '), 0);
});

test('a word split by formatting is counted; one inside a single run is not', (t) => {
  installWalker(t);
  const deck = [
    slide(h('p', {}, 'Our ', h('b', {}, 'quar'), 'ter was good')),
    slide(h('p', {}, 'Each quarter, plainly')),
  ];
  assert.equal(acrossFormatting(deck, 'quarter'), 1);
});

test('blocks are read one at a time: words never join across two points', (t) => {
  installWalker(t);
  assert.equal(acrossFormatting([slide(h('li', {}, 'quar'), h('li', {}, 'ter'))], 'quarter'), 0);
});

test('a block that holds other blocks is left to them', (t) => {
  installWalker(t);
  const deck = [slide(h('li', {}, h('p', {}, h('i', {}, 'road'), 'map')))];
  assert.equal(acrossFormatting(deck, 'roadmap'), 1);
});

test('notes, scripts and the engine\'s own marks are never searched', (t) => {
  installWalker(t);
  const deck = [slide(
    h('aside', { class: 'notes' }, h('p', {}, h('b', {}, 'quar'), 'ter')),
    h('div', { class: 'decklight-steps' }, h('p', {}, h('b', {}, 'quar'), 'ter')),
  )];
  assert.equal(acrossFormatting(deck, 'quarter'), 0);
});

test('code is searched only when asked', (t) => {
  installWalker(t);
  const deck = [slide(h('pre', {}, h('code', {}, h('p', {}, h('span', {}, 'ret'), 'ry()'))))];
  assert.equal(acrossFormatting(deck, 'retry'), 0);
  assert.equal(acrossFormatting(deck, 'retry', { code: true }), 1);
});

test('case is ignored unless asked', (t) => {
  installWalker(t);
  const deck = [slide(h('p', {}, h('b', {}, 'Quar'), 'ter'))];
  assert.equal(acrossFormatting(deck, 'quarter'), 1);
  assert.equal(acrossFormatting(deck, 'quarter', { caseSensitive: true }), 0);
});

test('a whole word does not match inside a longer one, in any script', (t) => {
  installWalker(t);
  assert.equal(acrossFormatting([slide(h('p', {}, h('b', {}, 'quar'), 'ters'))], 'quarter', { wholeWord: true }), 0);
  assert.equal(acrossFormatting([slide(h('p', {}, h('b', {}, 'quar'), 'ter.'))], 'quarter', { wholeWord: true }), 1);
  // é is a letter: "étéx" is not the word "été"
  assert.equal(acrossFormatting([slide(h('p', {}, h('b', {}, 'é'), 'téx'))], 'été', { wholeWord: true }), 0);
  assert.equal(acrossFormatting([slide(h('p', {}, h('b', {}, 'é'), 'té'))], 'été', { wholeWord: true }), 1);
});

test('what is searched for is text, not a pattern', (t) => {
  installWalker(t);
  const deck = [slide(h('p', {}, h('b', {}, '$1'), '.5 (net)'))];
  assert.equal(acrossFormatting(deck, '$1.5 (net)'), 1);
  assert.equal(acrossFormatting(deck, '.*'), 0);
});

test('escapeRe makes every pattern character literal', () => {
  const s = 'a.b*c+d?e^f$g{h}i(j)k|l[m]n\\o';
  assert.ok(new RegExp(`^${escapeRe(s)}$`).test(s));
  assert.equal(escapeRe(''), '');
  assert.equal(escapeRe('naïve'), 'naïve');
});

test('plural counts in words', () => {
  assert.equal(plural(0, 'match'), '0 matches');
  assert.equal(plural(1, 'match'), '1 match');
  assert.equal(plural(2, 'match'), '2 matches');
  assert.equal(plural(1, 'slide'), '1 slide');
  assert.equal(plural(3, 'slide'), '3 slides');
});
