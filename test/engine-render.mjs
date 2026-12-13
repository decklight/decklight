#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * Headless verification of engine.js's overlay + keyboard-nav system
 * (test/engine.html drives the real bundled engine). This is the interaction
 * the DOM-only render harness can't reach — the safety net for splitting the
 * overlay / theme-picker / palette machinery out of engine.js.
 *
 * file:// + ES modules + fetch() need --allow-file-access-from-files.
 *
 * Takes a mode list on argv, defaulting to all of them, so `verify` can run it
 * as several harnesses on an ordinary budget each rather than as one that has
 * to be widened every time a mode is added. `narration-render` was split the
 * same way and for the same reason (#439).
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { modeResults } from './harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = path.join(here, 'engine.html');

let bad = 0;
/** Every mode this harness drives, grouped by concern (see test/verify.mjs). */
export const MODES = [
  'themepicker', 'markedread', 'dsrecommended', 'fonts', 'fontslegacy', 'fontswrite', 'dslook', 'bleed', 'bleedoff', 'added', 'browse', 'nobrowse', 'wizard',
  'palette', 'paletteinput', 'settings', 'decksettings', 'findreplace', 'deckcheck', 'display', 'exclusive', 'presenterkeys', 'touchmenu', 'a11y', 'contextmenu', 'commit', 'agentlog', 'enhance', 'reviewpanel', 'agentreview', 'designsystems', 'marketplaces', 'skeys', 'skeys&nosrv', 'speaker',
  'narration', 'nonarration', 'panel',
  'chromescale',
  'chapterslabel', 'chapterslabel&numbers', 'chapterslabel&capture', 'chapterslabel&capture&label',
  'chapterslabel&capture=print', 'chapterslabel&capture=print&label', 'chapterslabel&print', 'chapterslabel&print&label',
  'restore', 'historydetails', 'historycaptions', 'historychanges', 'historybuilds', 'escapeall', 'hidden', 'hidden&all', 'emptydeck', 'emptydeck&print', 'videoslide', 'videoslide&print', 'shiftarrows', 'chapters', 'chaptersplaylist',
  'exportpptx', 'exportreconnect', 'exportfail', 'exportvideo', 'exportmodule', 'publish',
  'inspector', 'inspectortabs', 'slidesettings', 'slidemorph', 'sourcesedit',
  'decktheme', 'palettecategories', 'paletteplain', 'overviewedit', 'overviewplain', 'authoring', 'emphasis', 'pasteclean', 'editbar', 'codeedit', 'mathedit', 'editor', 'notessave', 'notesinplace', 'notesbuilds', 'notesreopen', 'notesreopenstale', 'colors', 'dscolors', 'copystyle', 'brandthemes', 'brandoffconfig', 'brandunlocked', 'designroles', 'inspectpick', 'labeledit', 'typingdock', 'notesauto', 'notesautofail', 'heldreload', 'savefail', 'slideinplace', 'outsideedit', 'esckeeps', 'pinch', 'debugreload', 'lockmode', 'clipbadge', 'notrustmode', 'editingtour', 'editingtourwelcome', 'welcomekeys',
  'bgindex',
  'addmenu', 'addcolumn', 'addpaste', 'turninto', 'blockresize', 'elementpaste', 'slidepaste', 'addslidekinds',
  'listkeys', 'listplain', 'tablekeys', 'tablemenu', 'listmove', 'neworderpoint', 'buildsettings', 'buildorder', 'multiselect', 'drawstages', 'buildpanel', 'buildselect', 'buildreselect', 'waitinghidden',
  'linedraw', 'dasheddraw', 'drawfill', 'nestedfills', 'rolefills', 'dstemplates', 'dsedit', 'concepts', 'conceptsfind',
  'movemenu', 'movekeys', 'movedrag', 'moveinplace', 'movereselect', 'moveatdepth',
  'links',
  'pictureresize', 'picturefit', 'picturealt', 'picturebg', 'picturepaste', 'pictureslidetab',
  'chartdata', 'codeoptions', 'videooptions', 'terminaloptions', 'figureoptions',
  'shapedrag', 'shapeadd', 'shaperesize', 'shapeorder', 'canvas', 'severalshapes', 'shapegroup', 'groupbuild',
  'connectors', 'connectmenu', 'wirelabel', 'linestyle', 'guides', 'connectdraw',
  'dupkeys',
];

// A typo in a mode name would otherwise run NOTHING and exit 0, which is the
// one failure a verification step must never have.
const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const unknown = only.filter((m) => !MODES.includes(m));
if (unknown.length) {
  console.error(`engine-render: no such mode(s): ${unknown.join(', ')}`);
  process.exit(2);
}
const running = only.length ? only : MODES;

const started = Date.now();
// `&crash` (from the flags, `--crash=<mode>`) makes that mode's page throw
// before it reports: what test/harness-loop.test.mjs uses to prove one dead
// mode is reported and the modes after it still run (#1156).
const crash = process.argv.find((a) => a.startsWith('--crash='))?.slice('--crash='.length);
// One browser for every mode, a fresh page (and storage) for each (#1157).
const pageUrl = pathToFileURL(page).href;
for (const mode of running) {
  // A page that never reports, a Chrome that dies or a page that runs out of
  // wall clock is a FAIL line for this mode, not the end of the harness.
  const r = await modeResults(`${pageUrl}?mode=${mode}&decklight-test${mode === crash ? '&crash' : ''}`,
    { budget: 30000, fileAccess: true, who: 'engine-render' }, 'ENGINE', `mode=${mode}`);
  const ok = r.PASS === true;
  if (!ok) bad++;
  const flags = Object.entries(r)
    .filter(([k, v]) => typeof v === 'boolean')
    .map(([k, v]) => `${k}=${v}`).join(' ');
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(11)} ${flags}${r.exception ? ` · ${r.exception.split('\n')[0]}` : ''}`);
}
console.log(`\nengine-render: ${running.length} mode(s) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
if (bad) { console.error('engine-render: FAILED'); process.exit(1); }
console.log('engine-render: PASS');
