// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render's modes and verify's groups of them, read off the indexes the
// page itself loads a mode's file by: test/engine/<group>/modes.js, one per
// group, classic scripts that call engineModes(group, modes, frames). The
// groups are the list test/engine.html loads those indexes from.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ENGINE_DIR = path.join(here, 'engine');

/** The groups, in the page's order: `const ENGINE_GROUPS = [...]` in test/engine.html. */
export const GROUP_NAMES = [...(/const ENGINE_GROUPS = \[([^\]]*)\]/.exec(readFileSync(path.join(here, 'engine.html'), 'utf8'))?.[1] ?? '')
  .matchAll(/'([^']+)'/g)].map((m) => m[1]);

/** mode (with any `&` variant) → its file, relative to test/engine/ */
export const ENGINE_MODES = /** @type {Record<string, string>} */ ({});
/** pages a mode opens in a frame → their file; never run on their own */
export const ENGINE_FRAMES = /** @type {Record<string, string>} */ ({});
/** verify's groups: each group's modes, in its index's order */
export const ENGINE_GROUPS = /** @type {Record<string, string[]>} */ ({});
/** the group each index file says it is, by the folder it sits in */
export const DECLARED = /** @type {Record<string, string>} */ ({});

for (const folder of GROUP_NAMES) {
  const engineModes = (/** @type {string} */ group, /** @type {Record<string, string>} */ modes, frames = {}) => {
    DECLARED[folder] = group;
    ENGINE_GROUPS[folder] = Object.keys(modes);
    for (const [m, f] of Object.entries(modes)) ENGINE_MODES[m] = `${folder}/${f}`;
    for (const [m, f] of Object.entries(frames)) ENGINE_FRAMES[m] = `${folder}/${f}`;
  };
  vm.runInNewContext(readFileSync(path.join(ENGINE_DIR, folder, 'modes.js'), 'utf8'), { engineModes });
}

/** Every mode engine-render drives, group by group. */
export const MODES = Object.keys(ENGINE_MODES);
