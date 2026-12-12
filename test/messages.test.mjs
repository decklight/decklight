// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The message rules that are decisions rather than looks (SPEC PRESENTING,
// PRESENTING_CHROME): what is an error and how long it stays, how many stack
// at once and which one gives way, what a print or a capture draws (nothing)
// and logs (everything), and how much the log keeps. The toasts themselves are
// pinned headlessly by the render harnesses.

import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createMessages } from '../src/core/messages.js';

const realSetTimeout = globalThis.setTimeout;
afterEach(() => { globalThis.setTimeout = realSetTimeout; });

/** Just enough of an element for what messages.js builds. */
function el(tag) {
  const node = {
    tag, className: '', textContent: '', attrs: {}, children: [], parent: null,
    classList: {
      add: (c) => { node.className = `${node.className} ${c}`.trim(); },
      remove: (c) => { node.className = node.className.split(' ').filter((x) => x !== c).join(' '); },
      contains: (c) => node.className.split(' ').includes(c),
    },
    setAttribute(k, v) { node.attrs[k] = v; },
    addEventListener() {},
    appendChild(child) { child.parent = node; node.children.push(child); return child; },
    append(...kids) { for (const k of kids) if (typeof k === 'object') node.appendChild(k); },
    remove() {
      if (!node.parent) return;
      node.parent.children.splice(node.parent.children.indexOf(node), 1);
      node.parent = null;
    },
  };
  return node;
}

/** A deck root, and timers that run only when the test says so. */
function harness({ quiet = false } = {}) {
  globalThis.document = { createElement: el, createTextNode: (t) => ({ nodeValue: t }) };
  globalThis.requestAnimationFrame = (f) => f();
  const timers = [];
  globalThis.setTimeout = (f, ms) => { timers.push({ f, ms }); return timers.length; };
  const root = el('main');
  const m = createMessages({ root, quiet });
  const rows = () => root.children[0]?.children ?? [];
  return { m, root, rows, timers };
}

test('an error says so by its first words, gets its own look, and stays up long enough to read', () => {
  const { m, rows, timers } = harness();
  m.toast('could not save the deck — the disk is full');
  m.toast('saved');
  assert.match(rows()[0].className, /decklight-toast-error/);
  assert.equal(rows()[0].attrs.role, 'alert');
  assert.doesNotMatch(rows()[1].className, /error/);
  assert.deepEqual(timers.map((t) => t.ms), [7000, 3200]);
  m.toast('the voice is quieter', 1000, { error: true });
  assert.equal(timers.at(-1).ms, 7000, 'an error asked for is held as long as one said');
});

test('an aside is drawn as one, unless it is an error', () => {
  const { m, rows } = harness();
  m.toast('clock on', 1500, { aside: true });
  m.toast('failed to start the clock', 1500, { aside: true });
  assert.match(rows()[0].className, /decklight-toast-aside/);
  assert.doesNotMatch(rows()[1].className, /aside/);
});

test('beyond four at once the oldest goes early, never one that asks', () => {
  const { m, rows } = harness();
  m.actionToast('this deck is behind its design system', [['Update', () => true]]);
  for (const n of [1, 2, 3, 4, 5]) m.toast(`message ${n}`);
  const texts = rows().map((r) => r.children[0]?.textContent ?? r.textContent);
  assert.equal(rows().length, 4);
  assert.equal(texts[0], 'this deck is behind its design system');
  assert.deepEqual(texts.slice(1), ['message 3', 'message 4', 'message 5']);
});

test('a print or a capture draws nothing, and still logs every message', () => {
  const { m, root, timers } = harness({ quiet: true });
  m.toast('hello');
  const ask = m.actionToast('update?', [['Update', () => true]]);
  const run = m.progressToast('exporting slide 1 of 3');
  run.update('exporting slide 2 of 3');
  run.done('exported');
  ask.close();
  assert.equal(root.children.length, 0);
  assert.equal(timers.length, 0);
  assert.deepEqual(m.messages().map((e) => e.text), ['hello', 'update?', 'exporting slide 1 of 3']);
});

test('a progress toast logs its first line and its last, not every one between', () => {
  const { m, rows } = harness();
  const run = m.progressToast('exporting slide 1 of 3');
  run.update('exporting slide 2 of 3');
  run.update('exporting slide 3 of 3');
  run.done('exported 3 slides');
  run.update('too late');
  assert.deepEqual(m.messages().map((e) => e.text), ['exporting slide 1 of 3', 'exported 3 slides']);
  assert.equal(rows()[0].textContent, 'exported 3 slides');
});

test('a message logged only is kept and not shown', () => {
  const { m, root } = harness();
  m.logOnly('the voice paused for the video');
  assert.equal(root.children.length, 0);
  assert.equal(m.messages()[0].text, 'the voice paused for the video');
});

test('the log keeps the last two hundred', () => {
  const { m } = harness({ quiet: true });
  for (let i = 1; i <= 205; i++) m.logOnly(`message ${i}`);
  assert.equal(m.messages().length, 200);
  assert.equal(m.messages()[0].text, 'message 6');
});
