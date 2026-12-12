// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The instance `Decklight.init()` returns carries what JS_API lists, and the
// engine's own state, and nothing else (#1154).
//
// It used to be the runtime's service locator as well: thirty-odd underscore
// properties (the shapes editor, the selection, the speaker window's
// callbacks…) that the runtime's modules set on it to reach each other, and
// that any script on the page could reach too. Those are fields of the
// runtime object now (src/core/runtime.js). This reads every name the source
// puts on the instance and holds it to an allow-list, so a module that sets a
// new one on the instance has to say why here, or use the runtime instead.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const core = path.join(here, '../src/core');
const engine = readFileSync(path.join(core, 'engine.js'), 'utf8');
const spec = readFileSync(path.join(here, '../SPEC.md'), 'utf8');

/** The `const instance = { … }` literal in engine.js. */
function literal() {
  const at = engine.indexOf('const instance = {');
  assert.ok(at > 0, 'engine.js no longer builds the instance as a literal');
  return engine.slice(at, engine.indexOf('\n  };', at));
}

/**
 * The engine's own state and its own methods: underscore names, so not API,
 * but the instance's, not a service another module hands it. `_sections` and
 * `_records` are read by modules all over (and by fixreview.js and
 * deckcheck.js through a frame's `__decklight`); the rest are the engine
 * talking to itself.
 */
const ENGINE_OWN = new Set([
  // state
  '_sections', '_records', '_steps', '_listeners', '_scale', '_requestedStep', '_transitionTimer',
  // the literal's own methods
  '_emit', '_rescanFor', '_stepLabels', '_hasWrittenText', '_replayWriting', '_hidden', '_visibleFrom',
  '_activateSlide', '_updateChrome', '_updateHash', '_notify',
]);

/**
 * What JS_API names on the instance: the name each `instance.x` line starts
 * with, and, on a line whose first name is a method (`instance.next() /
 * .prev()`), the siblings after a slash. A namespace's members
 * (`instance.themePicker.open() / .close()`) are not the instance's.
 */
function apiNames() {
  const at = spec.indexOf('## JS_API');
  const block = spec.slice(at, spec.indexOf('```\n', spec.indexOf('```js', at) + 5));
  const names = new Set();
  for (const line of block.split('\n')) {
    const code = line.split('//')[0];
    const first = /^instance\.([A-Za-z]\w*)(\.?)/.exec(code);
    if (!first) continue;
    names.add(first[1]);
    if (first[2]) continue;
    for (const m of code.matchAll(/\s\/\s\.([A-Za-z]\w*)/g)) names.add(m[1]);
  }
  return names;
}

/** Every name the source puts on the instance, with where. */
function setNames() {
  const found = new Map();
  const add = (name, where) => { if (!found.has(name)) found.set(name, where); };
  const body = literal();
  for (const m of body.matchAll(/^ {4}([A-Za-z_]\w*)\s*[(,:]/gm)) add(m[1], 'the literal');
  for (const m of body.matchAll(/^ {4}((?:[A-Za-z_]\w*, )+[A-Za-z_]\w*),$/gm)) for (const n of m[1].split(', ')) add(n, 'the literal');
  for (const m of body.matchAll(/\bthis\.([A-Za-z_]\w*)\s*=[^=]/g)) add(m[1], 'a method of the literal');
  for (const file of readdirSync(core).filter((f) => f.endsWith('.js'))) {
    const text = readFileSync(path.join(core, file), 'utf8');
    for (const m of text.matchAll(/\binstance(?:\(\))?\??\.([A-Za-z_]\w*)\s*=[^=]/g)) add(m[1], file);
  }
  return found;
}

test('the instance carries what JS_API lists and the engine\'s own state, and nothing else', () => {
  const allowed = new Set([...apiNames(), 'root', 'stage', 'config', 'state', ...ENGINE_OWN]);
  assert.ok(apiNames().size > 30, `only ${apiNames().size} JS_API names parsed`);
  const names = setNames();
  assert.ok(names.size > 50, `only ${names.size} names found — the patterns have stopped matching`);
  const extra = [...names].filter(([n]) => !allowed.has(n)).map(([n, where]) => `${n} (${where})`);
  assert.deepEqual(extra, [],
    `set on the instance and neither API nor the engine's own: ${extra.join(', ')}. `
    + 'A service another module needs is a field of the runtime (src/core/runtime.js)');
});

test('only engine.js puts an underscore property on the instance', () => {
  const outside = [];
  for (const file of readdirSync(core).filter((f) => f.endsWith('.js') && f !== 'engine.js')) {
    const text = readFileSync(path.join(core, file), 'utf8');
    for (const m of text.matchAll(/\binstance(?:\(\))?\??\.(__?[A-Za-z]\w*)\s*=[^=]/g)) outside.push(`${file}: ${m[1]}`);
  }
  assert.deepEqual(outside, [], 'a module sets an underscore property on the instance; make it a field of the runtime');
});

test('every name the allow-list keeps for the engine is still set', () => {
  // a name that went keeps nothing honest: take it off the list
  const names = setNames();
  const gone = [...ENGINE_OWN].filter((n) => !names.has(n));
  assert.deepEqual(gone, [], `on the allow-list and set nowhere: ${gone.join(', ')}`);
});
