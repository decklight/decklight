// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `npm run verify` runs the two big render pages as GROUPS of modes, not as
// whole files (test/verify.mjs `NARRATION_GROUPS`; engine-render's groups are
// the folders of test/engine/, each with an index of its modes) — each
// group a harness with its own budget, so a failure names a concern.
//
// The cost of that split is a list to keep: a mode added to the page and not
// to a group is a harness nobody runs. It happened — ⟨PAUSE⟩'s `pausemark`
// (#560) and `recordseg&pause` sat unrun for two releases, green because they
// were never asked. Nothing failed; the mode simply never ran, which is the
// one test outcome no suite reports. So the lists are compared here, where a
// drift is a red unit test the moment the mode is written.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DECLARED, ENGINE_DIR, ENGINE_FRAMES, ENGINE_GROUPS, ENGINE_MODES, GROUP_NAMES, MODES } from './engine-modes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(path.join(here, f), 'utf8');
const quoted = (s) => [...s.matchAll(/'([^']+)'/g)].map((m) => m[1]);
const block = (src, name) => quoted(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\n\\};`).exec(src)[1]);
const modesOf = (src) => quoted(/const MODES = \[([\s\S]*?)\];/.exec(src)[1]);

test('every narration-render mode runs in verify, and every mode verify names exists', () => {
  const grouped = block(read('verify.mjs'), 'NARRATION_GROUPS');
  const modes = modesOf(read('narration-render.mjs'));
  assert.deepEqual(modes.filter((m) => !grouped.includes(m)), [],
    'these modes are in narration-render.mjs and in no verify group — nothing runs them');
  assert.deepEqual(grouped.filter((m) => !modes.includes(m)), [],
    'verify asks narration-render for modes it does not have — a rename left the group behind');
  assert.deepEqual(grouped.filter((m, i) => grouped.indexOf(m) !== i), [],
    'a mode listed in two groups is run twice and owned by neither');
});

// engine-render has no second list to drift from: a mode is the line of its
// group's index (test/engine/<group>/modes.js) that names its file, and its
// group is that folder. What can still go wrong is a line naming a file that
// is not there, a file no line names (checks nothing loads), a folder the page
// never loads the index of, and a folder verify runs no harness for.
test('every engine-render mode has its file, and every mode file is in its group\'s index', () => {
  const named = [...Object.values(ENGINE_MODES), ...Object.values(ENGINE_FRAMES)];
  assert.deepEqual(named.filter((f) => !existsSync(path.join(ENGINE_DIR, f))), [],
    'an index in test/engine/ names these files, and they do not exist');
  const files = readdirSync(ENGINE_DIR, { withFileTypes: true }).filter((d) => d.isDirectory())
    .flatMap((d) => readdirSync(path.join(ENGINE_DIR, d.name)).filter((f) => f !== 'modes.js').map((f) => `${d.name}/${f}`));
  assert.deepEqual(files.filter((f) => !named.includes(f)), [],
    'no index names these files — nothing loads them');
  assert.deepEqual(MODES.filter((m, i) => MODES.indexOf(m) !== i), [], 'a mode in two groups');
});

test('every folder of test/engine/ is a group the page loads, and says so', () => {
  const folders = readdirSync(ENGINE_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  assert.deepEqual([...GROUP_NAMES].sort(), folders.sort(),
    'ENGINE_GROUPS in test/engine.html and the folders of test/engine/ must match');
  for (const g of GROUP_NAMES) assert.equal(DECLARED[g], g, `test/engine/${g}/modes.js names another group`);
});

test('every engine-render group is a harness verify runs', () => {
  const listed = quoted(/const HARNESSES = \[([\s\S]*?)\n\];/.exec(read('verify.mjs'))[1])
    .filter((h) => h.startsWith('engine-render:')).map((h) => h.slice('engine-render:'.length));
  assert.deepEqual(Object.keys(ENGINE_GROUPS).sort(), listed.sort(),
    'the folders of test/engine/ and the engine-render:<group> entries of HARNESSES must match');
});
