// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The touch chrome's rules (PRESENTING_CHROME) that are decisions rather than
// looks: when the prompt to turn the phone shows, that it is said once a
// visit, which buttons a browser gets, and what the ⋯ menu runs. The cluster
// itself is drawn and photographed by the render harnesses.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTouchChrome } from '../src/core/touch-chrome.js';

const saved = {};
for (const k of ['document', 'window', 'sessionStorage']) saved[k] = Object.getOwnPropertyDescriptor(globalThis, k);
afterEach(() => {
  for (const [k, d] of Object.entries(saved)) {
    if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
  }
});

/** Just enough of an element for what touch-chrome.js builds. */
function el(tag) {
  const node = {
    tag, className: '', textContent: '', innerHTML: '', attrs: {}, children: [], parent: null, listeners: {}, style: {},
    setAttribute(k, v) { node.attrs[k] = v; },
    addEventListener(type, f) { node.listeners[type] = f; },
    appendChild(child) { child.parent = node; node.children.push(child); return child; },
    remove() {
      if (!node.parent) return;
      node.parent.children.splice(node.parent.children.indexOf(node), 1);
      node.parent = null;
    },
    querySelector(sel) {
      if (sel === '.tm-row') return node.children.find((c) => c.className === 'tm-row') ?? null;
      // a row's two spans, written through innerHTML: hand back a stand-in that keeps the text
      node.spans ??= {};
      return (node.spans[sel] ??= { textContent: '' });
    },
    focus() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 40, width: 40 }),
  };
  return node;
}

/**
 * A phone (or not), and a deck that is 16:9 unless told otherwise.
 * `fullscreen` is whether the browser can put an element in fullscreen.
 */
function harness({ width = 390, height = 844, coarse = true, ratio = [16, 9], printMode = false, embedded = false,
  fullscreen = true, tracks = false, storage = new Map() } = {}) {
  const root = el('main');
  if (fullscreen) root.requestFullscreen = () => Promise.resolve();
  globalThis.document = {
    createElement: el, addEventListener() {}, fullscreenEnabled: fullscreen,
    documentElement: {},
  };
  const resize = [];
  globalThis.window = {
    innerWidth: width, innerHeight: height,
    matchMedia: (q) => ({ matches: q === '(pointer: coarse)' && coarse }),
    addEventListener: (type, f) => { if (type === 'resize') resize.push(f); },
  };
  globalThis.sessionStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)) };
  const ran = [];
  const touch = createTouchChrome({
    root, printMode, embedded,
    deck: () => ({ config: { width: ratio[0], height: ratio[1] } }),
    narration: () => ({ status: () => ({ hasTracks: tracks, narrating: false }), playDefault: () => ran.push('sound') }),
    menu: [['Overview', 'every slide', () => ran.push('overview')], ['Help', 'every key', () => ran.push('help')]],
    toggleFullscreen: () => ran.push('fullscreen'),
  });
  const turn = (w, h) => { globalThis.window.innerWidth = w; globalThis.window.innerHeight = h; resize.forEach((f) => f()); };
  const prompt = () => root.children.find((c) => c.className === 'decklight-rotate-hint') ?? null;
  const cluster = () => root.children.find((c) => c.className === 'decklight-touch-controls');
  return { touch, root, ran, turn, prompt, cluster, storage };
}

test('a wide deck on a phone held upright says to turn it, and turning it takes the prompt away', () => {
  const h = harness();
  h.touch.mount();
  assert.ok(h.prompt(), 'upright: the prompt shows');
  h.turn(844, 390);
  assert.equal(h.prompt(), null, 'turned: gone');
});

test('the prompt is said once a visit: dismissed, it does not come back on the next upright', () => {
  const storage = new Map();
  const h = harness({ storage });
  h.touch.mount();
  h.turn(844, 390);
  h.turn(390, 844);
  assert.equal(h.prompt(), null);
  assert.equal(storage.get('decklight-rotate-said'), '1');
});

test('no prompt where turning would not help, or where nobody is holding a phone', () => {
  for (const [why, opts] of [
    ['a portrait deck', { ratio: [9, 16] }],
    ['a mouse, not a finger', { coarse: false }],
    ['a landscape screen', { width: 844, height: 390 }],
    ['a preview in another page', { embedded: true }],
  ]) {
    const h = harness(opts);
    h.touch.mount();
    assert.equal(h.prompt(), null, why);
  }
});

test('the cluster: ⋯ always, fullscreen only where the browser has it, sound only with a track', () => {
  const plain = harness({ fullscreen: false, tracks: false });
  plain.touch.mount();
  assert.deepEqual(plain.cluster().children.map((b) => b.attrs['aria-label']),
    ['More: overview, find a slide, notes, commands, help']);
  const full = harness({ fullscreen: true, tracks: true });
  full.touch.mount();
  assert.deepEqual(full.cluster().children.map((b) => b.attrs['aria-label']),
    ['More: overview, find a slide, notes, commands, help', 'Fullscreen', 'Play narration']);
});

test('⋯ opens the menu of rows it was given, and a row runs and closes it', () => {
  const h = harness({ coarse: false });
  h.touch.mount();
  const more = h.cluster().children[0];
  more.listeners.click({ stopPropagation() {} });
  assert.equal(h.touch.menuOpen(), true);
  const menu = h.root.children.find((c) => c.className === 'decklight-touch-menu');
  const rows = menu.children[0].children;
  assert.deepEqual(rows.map((r) => r.spans['.tm-label'].textContent), ['Overview', 'Help']);
  rows[1].listeners.click({ stopPropagation() {} });
  assert.deepEqual(h.ran, ['help']);
  assert.equal(h.touch.menuOpen(), false);
});
