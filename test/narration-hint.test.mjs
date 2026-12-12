// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The voice-over hint (narration-hint.js, SPEC PRESENTING), loaded on its
// own: a fake root, the few page calls it makes, and node's mock timers for
// its fade-in delay and its time on screen. No browser.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVoiceoverHint } from '../src/core/narration-hint.js';

const fakeEl = (tag) => {
  const cls = new Set(), attrs = {}, listeners = {};
  return {
    tag, type: '', className: '', textContent: '', children: [], attrs, removed: false, offsetWidth: 0,
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), contains: (c) => cls.has(c) },
    setAttribute: (k, v) => { attrs[k] = v; },
    append(...kids) { this.children.push(...kids); },
    addEventListener: (ev, fn) => { listeners[ev] = fn; },
    click: () => listeners.click?.(),
    remove() { this.removed = true; },
  };
};
globalThis.location = { pathname: '/deck.html' };
globalThis.document = { createElement: fakeEl };

function make(over = {}) {
  const appended = [], logged = [], debug = [];
  let played = 0;
  const hint = createVoiceoverHint({
    root: { appendChild: (el) => appended.push(el) },
    params: null, printMode: false, openedMidTalk: false,
    logOnly: (t) => logged.push(t),
    debugLog: (a, t) => debug.push(`${a}: ${t}`),
    playDefaultVoice: () => { played++; },
    hasTracks: true, captionsOn: false, speaking: () => false,
    ...over,
  });
  return { hint, appended, logged, debug, played: () => played };
}

test('a deck with a track shows the pill once the slide has landed, then lets it go', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = make();
  assert.equal(h.appended.length, 0, 'not at once');
  t.mock.timers.tick(900);
  assert.equal(h.appended.length, 1);
  const pill = h.appended[0];
  assert.equal(pill.className, 'decklight-narr-hint');
  assert.equal(pill.attrs['aria-label'], 'Play this deck’s voice-over');
  assert.equal(pill.classList.contains('show'), true);
  assert.equal(h.logged.length, 1, 'said in the log, not toasted');
  t.mock.timers.tick(12000);
  assert.equal(pill.classList.contains('show'), false, 'fades on its own');
  t.mock.timers.tick(260);
  assert.equal(pill.removed, true);
});

test('clicking the pill plays the deck\'s own voice and takes the pill away', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = make();
  t.mock.timers.tick(900);
  h.appended[0].click();
  assert.equal(h.played(), 1);
  assert.equal(h.appended[0].classList.contains('show'), false);
});

test('no pill when the deck is already speaking, has no track, or the caption bar holds the corner', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const over of [{ speaking: () => true }, { hasTracks: false }, { captionsOn: true }, { printMode: true },
    { params: new URLSearchParams('embedded') }]) {
    const h = make(over);
    t.mock.timers.tick(900);
    assert.equal(h.appended.length, 0, JSON.stringify(Object.keys(over)));
  }
});

test('once the voice has been used here, dismissing is safe and the pill goes for good', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = make();
  h.hint.dismissHint();                   // nothing on screen yet: a no-op
  t.mock.timers.tick(900);
  h.hint.narrationUsedHere();
  assert.equal(h.appended[0].classList.contains('show'), false);
});
