// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Where a slide's title pins (PRESENTING): the rules, not the measuring. The
// measured layout is photographed by the render harnesses.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoPinY, pinYFor } from '../src/core/slide-layout.js';

/** A section with these attributes, holding real content (a list) or not. */
function section(attrs = {}, { content = true } = {}) {
  return {
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    hasAttribute: (k) => k in attrs,
    querySelectorAll: () => (content ? [{ closest: () => null }] : []),
  };
}

test('a deck pins by default at 99, and only slides with real content', () => {
  assert.equal(autoPinY(section(), { pinTitles: true }), 99);
  assert.equal(autoPinY(section({}, { content: false }), { pinTitles: true }), null, 'a title card stays centred');
  assert.equal(autoPinY(section(), { pinTitles: 120 }), 120, 'a deck may name its own Y');
  assert.equal(autoPinY(section(), { pinTitles: false }), null);
});

test('data-pin on the slide wins over the deck', () => {
  assert.equal(autoPinY(section({ 'data-pin': 'none' }), { pinTitles: true }), null);
  assert.equal(autoPinY(section({ 'data-pin': '140' }), { pinTitles: true }), 140);
  assert.equal(autoPinY(section({ 'data-pin': '' }, { content: false }), { pinTitles: false }), 99,
    'a bare data-pin forces the pin even with pinning off');
});

test('data-layout wins over data-pin, and a template owns its own geometry', () => {
  assert.equal(pinYFor(section({ 'data-layout': 'pinned' }, { content: false }), { pinTitles: false }), 99);
  assert.equal(pinYFor(section({ 'data-layout': 'pinned', 'data-pin': '150' }), {}), 150);
  assert.equal(pinYFor(section({ 'data-layout': 'centered', 'data-pin': '' }), { pinTitles: true }), null);
  assert.equal(pinYFor(section({ 'data-layout': 'top' }), { pinTitles: true }), null);
  assert.equal(pinYFor(section({ 'data-layout': 'split' }), { pinTitles: true }), 99, 'a split keeps the deck\'s pin');
  assert.equal(pinYFor(section({ 'data-template': 'acme/title', 'data-layout': 'pinned' }), { pinTitles: true }), null);
});
