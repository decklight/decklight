// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Every module in src/core, cli and tools is imported by some unit test, or
// is named below with the reason it is not. A new module comes with a test,
// or with its reason here, where review sees it. The list is the debt: one
// that gains a test comes off it (a name left here after that fails), and so
// does one that is deleted.
//
// "Imported" is by file name: a test that imports `../src/core/zoom.js`, or
// `./zoom.js` from a helper in test/, counts for src/core/zoom.js.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('..', import.meta.url);
const DIRS = ['src/core', 'cli', 'tools'];

// why a module has no unit test of its own, said once for each kind
const PAGE = 'page code: runs in a real page under the render harnesses (npm run verify); no pure part split out yet';
const EDITOR = 'editor page code (dist/decklight-edit.js): driven by edit-e2e and the engine harness\'s edit modes; no pure part split out yet';
const NARRATION = 'narration page code: needs a browser\'s audio, media or camera; driven by narration-render and the engine harness\'s narration modes';
const SERVER = 'edit server: run against a real deck by edit-e2e and review-render';

const UNTESTED = {
  'src/core/add-content.js': EDITOR,
  'src/core/aiicon.js': PAGE,
  'src/core/asset-upload.js': EDITOR,
  'src/core/blackout.js': PAGE,
  'src/core/bleed.js': PAGE,
  'src/core/block-resize.js': EDITOR,
  'src/core/brand-logo.js': PAGE,
  'src/core/build-edit.js': EDITOR,
  'src/core/character-pair.js': 'drawn overlays in a browser: voices&together in test/narration-render.mjs',
  'src/core/choice.js': PAGE,
  'src/core/concept-analysis.js': PAGE,
  'src/core/concept-tools.js': EDITOR,
  'src/core/conversation-menu.js': EDITOR,
  'src/core/density.js': PAGE,
  'src/core/display.js': PAGE,
  'src/core/durations.js': 'constants only: how long toasts and pauses last',
  'src/core/edit-commit.js': EDITOR,
  'src/core/editbar.js': EDITOR,
  'src/core/editmode-agent.js': EDITOR,
  'src/core/editmode-commit.js': EDITOR,
  'src/core/editmode-content.js': EDITOR,
  'src/core/editmode-context.js': EDITOR,
  'src/core/editmode-element.js': EDITOR,
  'src/core/editmode-fixes.js': EDITOR,
  'src/core/editmode-history.js': EDITOR,
  'src/core/editmode-notes.js': EDITOR,
  'src/core/editmode-reload.js': EDITOR,
  'src/core/editmode-slideops.js': EDITOR,
  'src/core/editmode-wizard.js': EDITOR,
  'src/core/editmode.js': EDITOR,
  'src/core/editor-connection.js': PAGE,
  'src/core/editor-entry.js': 'the editor bundle\'s entry: wiring only, loaded by every edit harness',
  'src/core/editor-tools.js': EDITOR,
  'src/core/element-path.js': PAGE,
  'src/core/export-cards.js': PAGE,
  'src/core/facecam.js': NARRATION,
  'src/core/film.js': PAGE,
  'src/core/fit-visual.js': PAGE,
  'src/core/fonts.js': PAGE,
  'src/core/hud.js': PAGE,
  'src/core/install-editor.js': EDITOR,
  'src/core/layout-variants.js': PAGE,
  'src/core/letter-writing.js': PAGE,
  'src/core/log-panel.js': PAGE,
  'src/core/narration-camera.js': NARRATION,
  'src/core/narration-face.js': NARRATION,
  'src/core/narration-live.js': NARRATION,
  'src/core/narration-on-screen.js': NARRATION,
  'src/core/narration-panel.js': NARRATION,
  'src/core/narration-plan-card.js': NARRATION,
  'src/core/narration-recorder.js': NARRATION,
  'src/core/narration-studio.js': NARRATION,
  'src/core/narration-synth-recorder.js': NARRATION,
  'src/core/narration-tracks.js': NARRATION,
  'src/core/narration-wav.js': NARRATION,
  'src/core/narration-workspace.js': NARRATION,
  'src/core/open-in-editor.js': EDITOR,
  'src/core/overview.js': PAGE,
  'src/core/palette-panel.js': PAGE,
  'src/core/phone-clicker.js': PAGE,
  'src/core/reader-panels.js': PAGE,
  'src/core/runtime-state.js': PAGE,
  'src/core/runtime.js': 'the runtime\'s entry: wiring only, loaded by every render harness',
  'src/core/settings-panel.js': PAGE,
  'src/core/several.js': EDITOR,
  'src/core/slide-attrs.js': PAGE,
  'src/core/slide-facts.js': PAGE,
  'src/core/slide-finder.js': PAGE,
  'src/core/sources.js': PAGE,
  'src/core/speaker-popup.js': PAGE,
  'src/core/steps.js': PAGE,
  'src/core/themes.js': PAGE,
  'src/core/thinking.js': PAGE,
  'src/core/turn-into.js': EDITOR,
  'src/core/zoom.js': PAGE,
  'cli/design-system-deps.mjs': SERVER,
  'cli/edit-banner.mjs': SERVER,
  'cli/edit-cadence.mjs': SERVER,
  'cli/edit-errors.mjs': SERVER,
  'cli/edit-job-worker.mjs': 'a worker thread edit-jobs.mjs starts: run whenever an edit job is, by edit-e2e and review-render',
  'cli/edit-jobs.mjs': SERVER,
  'cli/edit-reload.mjs': SERVER,
  'cli/edit-remote.mjs': SERVER,
  'cli/migrate-writing.mjs': 'a migration `decklight check` runs on an old deck; no deck in the tests is that old',
  'cli/open-browser.mjs': 'opens the person\'s own browser: a test would launch one',
  'cli/review-routes.mjs': SERVER,
  'tools/cdp.mjs': 'drives a real Chrome: every render harness runs on it',
  'tools/extension-check-runner.mjs': 'drives a real Chrome with the extension loaded: extension-check-render',
  'tools/mouth-file.mjs': 'reads lip-sync files the narration harnesses record',
  'tools/narration-props.mjs': 'browser-side recording props, run inside the page by the narration harnesses',
  'tools/released-runtimes.mjs': 'fetches the published runtimes from npm: a test would need the network',
  'tools/site-clip.mjs': 'records the decklight.io clip: run by hand, not shipped',
  'tools/video-cache.mjs': 'the video tool\'s cache, run by video-e2e',
  'tools/voiceover.mjs': 'calls a speech service: a test would need the network and a key',
};

/** Every module under DIRS, as `dir/name.ext`. */
function modules() {
  return DIRS.flatMap((dir) => readdirSync(new URL(dir, ROOT), { recursive: true })
    .map((f) => String(f).split('\\').join('/'))
    .filter((f) => /\.m?js$/.test(f))
    .map((f) => `${dir}/${f}`));
}

/** All the unit tests' text, and the test/ helpers they share. */
function testText() {
  const dir = fileURLToPath(new URL('test/', ROOT));
  return readdirSync(dir)
    .filter((f) => f.endsWith('.test.mjs') || ['helpers.mjs', 'fake-nodes.mjs'].includes(f))
    .map((f) => readFileSync(join(dir, f), 'utf8'))
    .join('\n');
}

const imported = (text, path) => text.includes(`/${path}'`) || text.includes(`/${path}"`);

test('every module has a unit test, or a reason it has none', () => {
  const text = testText();
  const missing = modules().filter((m) => !imported(text, m) && !Object.hasOwn(UNTESTED, m));
  assert.deepEqual(missing, [], `no unit test imports ${missing.join(', ')}: add one, or a reason to UNTESTED in test/untested-modules.test.mjs`);
});

test('the list names no module that has a test, or is gone', () => {
  const text = testText();
  const all = new Set(modules());
  const stale = Object.keys(UNTESTED).filter((m) => !all.has(m) || imported(text, m));
  assert.deepEqual(stale, [], `take these off UNTESTED: ${stale.join(', ')}`);
});

test('every reason says something', () => {
  for (const [m, why] of Object.entries(UNTESTED)) assert.ok(typeof why === 'string' && why.length > 10, m);
});
