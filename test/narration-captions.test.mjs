// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Closed captions (narration-captions.js, SPEC PRESENTING), loaded on their
// own: a fake deck, a fake root and the few calls they make into the page.
// No browser.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createCaptions } from '../src/core/narration-captions.js';

// What the module reaches on the page: its address (the per-deck setting's
// key), storage (absent here: readPref falls back), and one element it makes.
const fakeEl = () => {
  const cls = new Set(), props = {}, attrs = {};
  return {
    textContent: '', removed: false, className: '', props, attrs,
    classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), contains: (c) => cls.has(c) },
    style: { setProperty: (k, v) => { props[k] = v; } },
    setAttribute: (k, v) => { attrs[k] = v; },
    remove() { this.removed = true; },
  };
};
globalThis.location = { pathname: '/deck.html' };
globalThis.document = { createElement: fakeEl };

const SEGS = ['The first beat.', 'The second beat.'];
function make(over = {}) {
  const handlers = {};
  const toasts = [], logs = [], appended = [];
  let hints = 0;
  const instance = { state: { slide: 1, step: 0 }, on: (ev, fn) => { (handlers[ev] ??= []).push(fn); } };
  const root = { appendChild: (el) => { appended.push(el); } };
  const captions = createCaptions({
    root, instance, params: null, printMode: false,
    toast: (t, ms, opts) => toasts.push({ t, opts }),
    debugLog: (a, t) => logs.push(`${a}: ${t}`),
    speaking: () => false,
    notesDisplaySegs: () => SEGS,
    buildSteps: () => 2,
    dismissHint: () => { hints++; },
    ...over,
  });
  return { captions, instance, handlers, toasts, logs, appended, hints: () => hints };
}

beforeEach(() => { globalThis.localStorage = undefined; });

test('off by default: no bar until C, then the step\'s own words', () => {
  const t = make();
  assert.equal(t.captions.isOn(), false);
  assert.equal(t.appended.length, 0);
  t.captions.toggleCaptions();
  assert.equal(t.captions.isOn(), true);
  assert.equal(t.appended.length, 1);
  const bar = t.appended[0];
  assert.equal(bar.className, 'decklight-captions');
  assert.equal(bar.attrs['aria-live'], 'polite');
  assert.equal(bar.textContent, 'The first beat.');
  assert.equal(t.hints(), 1, 'the voice-over hint gives way: same corner');
  assert.deepEqual(t.toasts.map((x) => x.t), ['captions on']);
  assert.equal(t.toasts[0].opts.aside, true, 'a presenter-only aside');
});

test('the bar follows the deck, and is blank while the live voice owns it', () => {
  let live = false;
  const t = make({ speaking: () => live });
  t.captions.toggleCaptions();
  const bar = t.appended[0];
  t.instance.state.step = 1;
  for (const fn of t.handlers.build) fn();
  assert.equal(bar.textContent, 'The second beat.');
  live = true;
  for (const fn of t.handlers.slide) fn();
  assert.equal(bar.textContent, '', 'the sentence chain fills it, not the segment');
  t.captions.setCaption('a sentence the voice says');
  assert.equal(bar.textContent, 'a sentence the voice says');
});

test('C again takes the bar away', () => {
  const t = make();
  t.captions.toggleCaptions();
  t.captions.toggleCaptions();
  assert.equal(t.captions.isOn(), false);
  assert.equal(t.appended[0].removed, true);
  assert.deepEqual(t.toasts.map((x) => x.t), ['captions on', 'captions off']);
});

test('the size steps through its four names, held at either end', () => {
  const t = make();
  t.captions.toggleCaptions();
  const bar = t.appended[0];
  assert.equal(t.captions.CAPTION_SIZES[t.captions.sizeIndex()][0], 'medium');
  t.captions.changeCaptionSize(1);
  assert.equal(t.captions.sizeIndex(), 2);
  assert.equal(bar.props['--cap-size'], '1.3');
  t.captions.changeCaptionSize(5);
  assert.equal(t.captions.sizeIndex(), 3, 'held at extra large');
  t.captions.changeCaptionSize(-9);
  assert.equal(t.captions.sizeIndex(), 0, 'held at small');
  assert.deepEqual(t.logs.filter((l) => l.includes('caption size')),
    ['narr: caption size large', 'narr: caption size extra large', 'narr: caption size small']);
});

test('a preview has no say: C does nothing in an embedded thumbnail', () => {
  const t = make({ params: new URLSearchParams('embedded') });
  t.captions.toggleCaptions();
  assert.equal(t.captions.isOn(), false);
  assert.equal(t.appended.length, 0);
  const shown = make({ params: new URLSearchParams('embedded&captions') });
  assert.equal(shown.captions.isOn(), true, 'unless the parent passes &captions');
});
