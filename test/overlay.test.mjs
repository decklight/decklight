// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The shared overlay mechanics: wrap-around selection, and the typeahead
// keyboard the palette, the slide finder and the font picker all use.
//
// The keyboard was written out three times inside init(), which is how the
// interesting rule — Escape clears the query before it closes the list — came
// to be a thing three copies had to agree on with nothing checking that they
// did.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

import { createOverlays, isImeKey, selectInList, typeaheadKeydown } from '../src/core/overlay.js';

const row = () => ({
  _cls: new Set(),
  classList: {
    toggle(c, on) { if (on) this._owner._cls.add(c); else this._owner._cls.delete(c); },
  },
  scrollIntoView() { this.scrolled = true; },
});
function rows(n) {
  return Array.from({ length: n }, () => {
    const r = row();
    r.classList._owner = r;
    return r;
  });
}

test('selection wraps in both directions and marks exactly one row', () => {
  const list = rows(3);
  assert.equal(selectInList(list, 1, 'sel'), 1);
  assert.deepEqual(list.map((r) => r._cls.has('sel')), [false, true, false]);
  assert.equal(selectInList(list, 3, 'sel'), 0, 'past the end wraps to the top');
  assert.equal(selectInList(list, -1, 'sel'), 2, 'and before the start to the bottom');
  assert.deepEqual(list.map((r) => r._cls.has('sel')), [false, false, true]);
});

test('a list that should not chase its selection is not scrolled', () => {
  const list = rows(2);
  selectInList(list, 1, 'sel', { scroll: false });
  assert.ok(!list[1].scrolled);
});

// ── the typeahead keyboard ─────────────────────────────────────────────────

function harness(query = '') {
  const calls = [];
  const opts = {
    query,
    onMove: (d) => calls.push(`move ${d}`),
    onCommit: () => calls.push('commit'),
    onType: (c) => calls.push(`type ${c}`),
    onBackspace: () => calls.push('backspace'),
    onClear: () => calls.push('clear'),
    onClose: () => calls.push('close'),
  };
  return { calls, press: (key) => typeaheadKeydown({ key }, opts) };
}

test('arrows move, Enter commits, printable characters type', () => {
  const h = harness();
  for (const k of ['ArrowDown', 'ArrowUp', 'Enter', 'a', 'Z', ' ']) assert.equal(h.press(k), true, k);
  assert.deepEqual(h.calls, ['move 1', 'move -1', 'commit', 'type a', 'type Z', 'type  ']);
});

test('Escape clears a query first, and only closes once it is empty', () => {
  // four characters typed into the wrong list should cost four characters,
  // not the list — and the second Escape is pressed without thinking
  const typed = harness('chart');
  assert.equal(typed.press('Escape'), true);
  assert.deepEqual(typed.calls, ['clear']);

  const empty = harness('');
  empty.press('Escape');
  assert.deepEqual(empty.calls, ['close']);
});

test('a list with no query at all takes the movement half and drops the rest', () => {
  // the font picker: nothing to type into
  const calls = [];
  const opts = { onMove: (d) => calls.push(`move ${d}`), onCommit: () => calls.push('commit'), onClose: () => calls.push('close') };
  assert.equal(typeaheadKeydown({ key: 'ArrowDown' }, opts), true);
  assert.equal(typeaheadKeydown({ key: 'x' }, opts), false, 'a printable key is not consumed');
  assert.equal(typeaheadKeydown({ key: 'Backspace' }, opts), false, 'nor is backspace');
  assert.equal(typeaheadKeydown({ key: 'Escape' }, opts), true);
  assert.deepEqual(calls, ['move 1', 'close']);
});

test('an unhandled key is reported as not consumed, so the deck can drop it', () => {
  const h = harness('q');
  assert.equal(h.press('F5'), false);
  assert.equal(h.press('Shift'), false, 'a modifier name is longer than one character');
  assert.deepEqual(h.calls, []);
});

test('composition owns Enter and Escape, including Safari’s confirming key', () => {
  let picks = 0;
  let closes = 0;
  const actions = { onCommit: () => picks++, onClose: () => closes++ };
  assert.equal(isImeKey({ keyCode: 229 }), true);
  assert.equal(typeaheadKeydown({ key: 'Enter', isComposing: true }, actions), false);
  assert.equal(typeaheadKeydown({ key: 'Escape', isComposing: false, keyCode: 229 }, actions), false);
  assert.deepEqual([picks, closes], [0, 0]);
  assert.equal(typeaheadKeydown({ key: 'Enter' }, actions), true);
  assert.equal(typeaheadKeydown({ key: 'Escape' }, actions), true);
  assert.deepEqual([picks, closes], [1, 1]);
});

test('local Enter and Escape handlers on text fields guard IME composition', () => {
  const root = new URL('../src/core/', import.meta.url);
  const fields = /^(?:box|c|diffEl|filter|input|label|model|n|root|ta|test|title|y)$/;
  const failures = [];
  for (const file of readdirSync(root).filter((entry) => entry.endsWith('.js'))) {
    const source = readFileSync(new URL(file, root), 'utf8');
    for (const callback of source.matchAll(/^(\s*)(?:const \w+ = \([^)]+\) => )?(\w+)\.addEventListener\('keydown', \(e\) => \{([^\n]*)(?:\n)?/gm)) {
      if (!fields.test(callback[2])) continue;
      const indent = callback[1].split('\n').at(-1);
      const body = callback[3].includes('});') ? callback[3] : source.slice(callback.index + callback[0].length).split('\n' + indent + '});')[0];
      if (!/e\.key === '(?:Enter|Escape)'/.test(body) || !/\b(?:save|close|start|commit|preventDefault|blur|flush|submit)\b/.test(body)) continue;
      if (!body.includes('isImeKey(e)')) failures.push(file + ' (' + callback[2] + ')');
    }
  }
  assert.deepEqual(failures, []);
});

// ── the registry ───────────────────────────────────────────────────────────

/** An overlay that can be opened and closed, and records when it was closed. */
function overlay(extra = {}) {
  const o = { open: false, closedBy: 0 };
  return Object.assign(o, {
    isOpen: () => o.open,
    close: () => { o.open = false; o.closedBy++; },
    keydown: () => false,
  }, extra);
}

test('the first registered overlay that is open owns the keyboard', () => {
  const overlays = createOverlays();
  const a = overlays.register(overlay());
  const b = overlays.register(overlay());
  assert.equal(overlays.active(), undefined, 'nothing open, nothing active');
  b.open = true;
  assert.equal(overlays.active(), b);
  a.open = true;
  assert.equal(overlays.active(), a, 'registration order is priority');
});

test('an overlay registered first: true outranks every one registered before it', () => {
  // the fix review (#907) is drawn over the agent panel the ask docked open,
  // and the panel, registered earlier, must not keep the arrows
  const overlays = createOverlays();
  const panel = overlays.register(overlay({ panel: true, modal: false }));
  const review = overlays.register(overlay({ first: true }));
  panel.open = true;
  assert.equal(overlays.active(), panel);
  review.open = true;
  assert.equal(overlays.active(), review);
});

test('a panel that lets the deck keys through gives way to any other overlay that is up', () => {
  // Narration beside the slide lets K and H through to the deck; the commit
  // window or history they open, registered later, must own the keyboard
  const overlays = createOverlays();
  let aside = true;
  const panel = overlays.register(overlay({ panel: true, modal: () => !aside }));
  const dialog = overlays.register(overlay());
  panel.open = true;
  assert.equal(overlays.active(), panel, 'alone, the panel is the active overlay');
  dialog.open = true;
  assert.equal(overlays.active(), dialog, 'the dialog over it takes the keys');
  aside = false;
  assert.equal(overlays.active(), panel, 'a panel that holds the keyboard keeps registration order');
  aside = true;
  const other = overlays.register(overlay({ panel: true, modal: false }));
  dialog.open = false; other.open = true;
  assert.equal(overlays.active(), panel, 'between two panels aside, registration order still decides');
});

test('opening() clears the pickers and leaves every other overlay alone', () => {
  // A picker has no business under whatever opens next; a typing surface has
  // every business staying — ⌘K reaches the commit window from inside the notes
  // editor, and the sentence in the editor must survive the commit.
  const overlays = createOverlays();
  const picker = overlays.register(overlay({ transient: true }));
  const menu = overlays.register(overlay({ transient: true }));
  const editor = overlays.register(overlay());
  const docked = overlays.register(overlay({ modal: false }));
  for (const o of [picker, menu, editor, docked]) o.open = true;
  overlays.opening();
  assert.deepEqual([picker.open, menu.open, editor.open, docked.open], [false, false, true, true]);
  assert.equal(picker.closedBy, 1);
});

test('opening(keep) spares the picker that is itself opening', () => {
  const overlays = createOverlays();
  const picker = overlays.register(overlay({ transient: true }));
  const other = overlays.register(overlay({ transient: true }));
  picker.open = other.open = true;
  overlays.opening(picker);
  assert.equal(picker.open, true, 'the one opening is not the one being cleared');
  assert.equal(other.open, false);
});

test('opening() does not close a picker that is already closed', () => {
  const overlays = createOverlays();
  const picker = overlays.register(overlay({ transient: true }));
  overlays.opening();
  assert.equal(picker.closedBy, 0, 'close() has side effects (it removes DOM) and is not called idly');
});
