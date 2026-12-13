#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * Run every render/lint harness and report ALL of them.
 *
 * `verify` used to be a shell `&&` chain, which meant the first harness to
 * fail hid the six behind it — including engine-render, the overlay safety
 * net. That is exactly backwards for a verification step: the moment it has
 * something to tell you is the moment it stops telling you the rest, and one
 * environment-specific failure (a headless Chrome that will not autoplay
 * video, say) makes a whole suite look like it ran when it never started.
 *
 * So: run them all, print a summary naming each, and exit non-zero if any
 * failed. Same coverage, same exit code, no silence.
 */

import './temp-root.mjs';   // first: the run's scratch goes in one directory, removed at exit
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseShard, shardOf } from './verify-shard.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Every harness runs against a config home of its OWN.
 *
 * Four of them spawn the CLI, and a command reads the unit library from the
 * config home: `import` resolves its adapter for a `.pptx` from there, and
 * `--no-trust` would load the plugin library. On an ephemeral CI runner that home
 * is empty and none of this mattered — which is exactly why it went unnoticed
 * until `verify` ran on a real Mac (#309), where the home belongs to a person
 * and holds their marketplaces, plugins and credentials.
 *
 * A verification step whose result depends on what the developer running it
 * happens to have installed is not verifying the thing it names. So: one
 * scratch home for the run, inherited by every harness, removed afterwards.
 */
const HOME = mkdtempSync(path.join(tmpdir(), 'decklight-verify-home-'));
const env = { ...process.env, DECKLIGHT_HOME: HOME };

/**
 * narration-render is one page, 1,487 lines and 38 modes, and it has outgrown
 * its budget twice (3× → 5×). The modes fall into five concerns that share
 * almost nothing, so verify runs them as five harnesses over the same script
 * — `narration-render.mjs` already takes a mode list — each with an ordinary
 * budget. The next budget breach names a CONCERN, and a failure line says
 * which of the five it came from rather than "narration-render".
 *
 * `narration-render` on its own is kept as an alias for all five, so
 * tools/test-impact.mjs and anyone's muscle memory keep working.
 */
const NARRATION_GROUPS = {
  live: ['healthy', 'livecache', 'livetimeout', 'livetimeout&stop', 'pause', 'sentpause', 'pausedefaults', 'pausenav', 'pausemark', 'aliases', 'audiotags', 'audiotagsv4', 'flaky', 'dead', 'keys', 'modules', 'xss', 'stalebridge', 'foreignport', 'askingbridge', 'enginebar', 'filmrow', 'writeface', 'writeface&filmed', 'writeface&filmed&workspace', 'writeface&off', 'writeface&nosrv', 'writeface&empty', 'writeface&print', 'writeface&capture', 'endoftalk', 'voicelangs', 'switch', 'hint', 'hint&print', 'hint&capture', 'hint&midtalk', 'captions', 'captions&embedded', 'captions&dead', 'edited'],
  picker: ['roster', 'elevenlabsv3', 'engineback', 'enginegone', 'scroll', 'sayshelves', 'filter', 'off', 'realsay'],
  recorded: ['recorded', 'manifest', 'expired', 'plainrec', 'plainpause', 'segmanifest', 'segsigned', 'bundledaudio'],
  segments: ['segoverflow', 'segments', 'segfold', 'segmiss', 'segnav', 'beatpause', 'segpause', 'segpause&live'],
  record: ['trackvoice&case=named', 'trackvoice&case=beat', 'trackvoice&case=renamed', 'trackvoice&case=legacy', 'trackvoice&case=set', 'trackvoice&case=removed', 'trackvoice&case=delete',
    'record', 'record&flakethree', 'record&dead', 'record&default', 'record&dir', 'record&nosrv', 'reccount', 'recordseg', 'recordseg&pause', 'recordseg&badconfig', 'micwarn&record', 'micoffstep&record'],
};
const NARRATION_HARNESSES = Object.keys(NARRATION_GROUPS).map((g) => `narration-render:${g}`);

/**
 * engine-render went the same way, for the same reason and by the same route.
 *
 * It drives one page through every overlay the engine owns, and the page keeps
 * gaining them: 22 modes, each a cold headless Chrome. On the Windows runner
 * that is ~2.5× the wall clock it costs here, and the harness reached its 180s
 * budget — a cap it had already brushed once. Widening it again would only move
 * the date; the modes fall into concerns that share nothing, so they run as
 * concerns.
 *
 * The payoff is the failure line: `engine-render:sources FAILED` names what
 * broke, where `engine-render FAILED` named a file.
 */
const ENGINE_GROUPS = {
  themes: [
    'decktheme',
    'themepicker',
    'markedread',
    'dsrecommended',
    'fonts',
    'fontslegacy',
    'fontswrite',
    'dslook',
    'bleed',
    'bleedoff',
    'added',
    'browse',
    'nobrowse',
    'wizard',
  ],
  palette: [
    'palette',
    'paletteinput',
    'palettecategories',
    'paletteplain',
    'settings',
    'decksettings',
    'findreplace',
    'deckcheck',
    'display',
    'exclusive',
    'presenterkeys',
    'touchmenu',
    'a11y',
    'contextmenu',
    'commit',
    'agentlog',
    'enhance',
    'reviewpanel',
    'agentreview',
    'designsystems',
    'marketplaces',
    'skeys',
    'skeys&nosrv',
    'speaker',
  ],
  narration: [
    'narration',
    'nonarration',
    'panel',
  ],
  navigation: [
    'overviewedit',
    'overviewplain',
    'restore',
    'historydetails',
    'historycaptions',
    'historychanges',
    'historybuilds',
    'escapeall',
    'hidden',
    'hidden&all',
    'emptydeck',
    'emptydeck&print',
    'videoslide',
    'videoslide&print',
    'shiftarrows',
    'chapters',
    'chaptersplaylist',
    'chapterslabel',
    'chapterslabel&numbers',
    'chapterslabel&capture',
    'chapterslabel&capture&label',
    'chapterslabel&capture=print',
    'chapterslabel&capture=print&label',
    'chapterslabel&print',
    'chapterslabel&print&label',
    'pinch',
    'chromescale',
  ],
  handover: [
    'exportpptx',
    'exportreconnect',
    'exportfail',
    'exportvideo',
    'exportmodule',
    'publish',
  ],
  sources: [
    'inspector',
    'inspectortabs',
    'slidesettings',
    'slidemorph',
    'sourcesedit',
  ],
  // write mode and words: the bar, typing and its emphasis, notes and their saving, lists and tables
  typing: [
    'lockmode',
    'clipbadge',
    'notrustmode',
    'authoring',
    'emphasis',
    'pasteclean',
    'editbar',
    'codeedit',
    'mathedit',
    'editor',
    'notessave',
    'notesinplace',
    'notesbuilds',
    'notesauto',
    'notesautofail',
    'heldreload',
    'savefail',
    'slideinplace',
    'outsideedit',
    'esckeeps',
    'debugreload',
    'notesreopen',
    'notesreopenstale',
    'typingdock',
    'editingtour',
    'editingtourwelcome',
    'welcomekeys',
    'links',
    'listkeys',
    'listplain',
    'tablekeys',
    'tablemenu',
    'listmove',
    'neworderpoint',
  ],
  // what is on a slide: selecting, moving, adding and pasting, pictures and options, colours and brands, the Builds tab
  blocks: [
    'colors',
    'dscolors',
    'copystyle',
    'brandthemes',
    'brandoffconfig',
    'brandunlocked',
    'designroles',
    'inspectpick',
    'movemenu',
    'movekeys',
    'movedrag',
    'moveinplace',
    'movereselect',
    'moveatdepth',
    'bgindex',
    'addmenu',
    'turninto',
    'addcolumn',
    'addpaste',
    'addslidekinds',
    'multiselect',
    'pictureresize',
    'picturefit',
    'blockresize',
    'elementpaste',
    'slidepaste',
    'picturealt',
    'picturebg',
    'picturepaste',
    'pictureslidetab',
    'chartdata',
    'codeoptions',
    'videooptions',
    'terminaloptions',
    'figureoptions',
    'dupkeys',
  ],
  // inside a diagram: its shapes, wires, labels and concepts
  diagrams: [
    'labeledit',
    'concepts',
    'conceptsfind',
    'shapedrag',
    'shapeadd',
    'shaperesize',
    'shapeorder',
    'canvas',
    'severalshapes',
    'shapegroup',
    'groupbuild',
    'connectors',
    'connectmenu',
    'wirelabel',
    'linestyle',
    'guides',
  ],
  builds: [
    'linedraw',
    'dasheddraw',
    'drawfill',
    'nestedfills',
    'rolefills',
    'dstemplates',
    'dsedit',
    'connectdraw',
    'buildsettings',
    'buildorder',
    'drawstages',
    'buildpanel',
    'buildselect',
    'buildreselect',
    'waitinghidden',
  ],
};
const ENGINE_HARNESSES = Object.keys(ENGINE_GROUPS).map((g) => `engine-render:${g}`);

/** Which script owns which groups — what `name.split(':')` below looks up. */
const GROUPS = { 'narration-render': NARRATION_GROUPS, 'engine-render': ENGINE_GROUPS };

const HARNESSES = [
  'render',
  'player-render',
  // spelled out, not spread: test/test-impact.test.mjs reads this list out of
  // the source, and tools/test-impact.mjs must carry the same five
  'narration-render:live',
  'narration-render:picker',
  'narration-render:recorded',
  'narration-render:segments',
  'narration-render:record',
  'record-render',
  'review-render',
  'character-render',
  'engine-render:themes',
  'engine-render:palette',
  'engine-render:narration',
  'engine-render:navigation',
  'engine-render:handover',
  'engine-render:sources',
  'engine-render:typing',
  'engine-render:blocks',
  'engine-render:diagrams',
  'engine-render:builds',
  'pin-render',
  'overflow-render',
  'split-render',
  'fit-render',
  'lines-render',
  'figure-render',
  'steps-render',
  'travel-render',
  'conversation-render',
  'print-visibility-render',
  'strict-render',
  'shot-render',
  'plugin-render',
  'extension-check-render',
  'deckfile-render',
  'pdf-render',
  'pptx-render',
  'import-render',
  'starter-render',
  'theme-config-render',
  'edit-e2e',
  'contrast',
  'palette-rules',
];

/**
 * A harness that HANGS must name itself.
 *
 * The first attempt to run this on a macOS runner (#309) died to the job's own
 * 30-minute limit, and a cancelled job's logs are unrecoverable — so the run
 * said only that `npm run verify` had not finished, with no way to tell a slow
 * harness from a stuck one. That is the `--test-timeout` lesson from the
 * Windows unit job, one directory over. Ten minutes is far above the slowest
 * legitimate harness (pdf-render, ~9s here) and far below any job limit.
 */
const HARNESS_TIMEOUT_MS = Number(process.env.VERIFY_TIMEOUT_MS ?? 10 * 60 * 1000);

/**
 * Harnesses whose budget is a SUM rather than a page load.
 *
 * Almost every harness renders one deck and asserts about it, so the cap can be
 * tight and a slow one is a stuck one. `narration-render` is not that shape: it
 * boots a fresh browser per MODE — seventeen of them, each with a stubbed voice
 * bridge, several waiting on real timers — so its cost grows every time
 * narration gains a behaviour worth pinning, and on the Windows runner (~3×
 * slower than a laptop here) it reached the 180s the release jobs set. It did
 * not hang: the log shows sixteen modes passing and the seventeenth cut off
 * mid-run, which is the failure mode a shared cap produces when one member has
 * a different growth curve.
 *
 * A multiplier rather than a raised floor for everyone: the point of a tight
 * cap is that a HANG names itself quickly, and that stays true for the other
 * sixteen harnesses. If this list grows past a couple of entries, the answer is
 * to split the harness rather than to keep widening the exception.
 *
 * The ×3 above was sized when this harness had SEVENTEEN modes. It now has
 * thirty-six, and the run that forced this number up was not a hang either:
 * every mode it reached passed, and it was killed on total elapsed with modes
 * still to go — the same shape as before, one doubling later. At the ~18s per
 * mode that runner managed, thirty-six of them need about 650s against a 540s
 * cap, so ×5 is headroom rather than a new floor.
 *
 * THE REAL ANSWER IS TO SPLIT THIS HARNESS, and that is now overdue rather
 * than hypothetical: a single browser-per-mode harness that has doubled once
 * will double again, and each doubling is another number edited here instead
 * of a cost removed. Written down as debt rather than quietly paid a third
 * time.
 */
// `narration-render:record` carried 4× while each of its six modes started a
// Chrome of its own: the Windows runner (VERIFY_TIMEOUT_MS 180s) killed it at
// 180s. With the modes sharing one browser (#1363) it takes 14s there, 18–32s
// on a laptop alone or in verify: the ordinary budget is ten times that, so it
// carries none now (#1157).
// `record-render` is the other shape again: it runs on the REAL clock, because
// an AudioContext cannot be fast-forwarded, so its cost is the wall time of
// every take it records plus a cold browser per mode — a wall clock, not a
// page load, and one that has grown with each beat and mode its fixture
// gained (twenty-nine checks now). It took 97s on one Windows runner and was
// killed at 180.7s on the next, HAVING PASSED: its log printed `PASS (176.8s)`
// and the cap fell 0.7s later (#892). ×2 is that slow runner's figure with
// room, and still names a hang inside six minutes. Measured again for #1157:
// 135s on the Windows runner, 102s on Ubuntu, 164s on a laptop alone and
// 155–168s in verify. One browser for its modes did not shorten it: the time
// is the takes themselves. So it keeps its ×2.
const BUDGET = { 'record-render': 2 };
const budgetFor = (name) => HARNESS_TIMEOUT_MS * (BUDGET[name] ?? 1);

/**
 * Harnesses this run must NOT pretend to have run.
 *
 * One caller: the hosted-macOS job, which drives `chrome-headless-shell`
 * because that is the only build a GitHub macOS runner can start (#309). Old
 * headless refuses `fetch()` over `file://` whatever `--allow-file-access-from-
 * files` says, and two harnesses are about exactly that — `player-render` loads
 * its cast fixtures that way, and `shot-render` asserts that the danger it
 * exists to contain IS REAL, which on this binary it is not.
 *
 * Named, never silent, and reported in the summary as skipped rather than
 * passed: a run that quietly dropped a harness would make "all 17 passed" a
 * sentence about the list rather than about the code.
 */
const ALIASES = { 'narration-render': NARRATION_HARNESSES, 'engine-render': ENGINE_HARNESSES };
const expandAlias = (names) => names.flatMap((n) => ALIASES[n] ?? [n]);
const SKIP = new Set(expandAlias((process.env.VERIFY_SKIP ?? '').split(',').map((s) => s.trim()).filter(Boolean)));
for (const name of SKIP) {
  if (!HARNESSES.includes(name)) {
    process.stdout.write(`verify: VERIFY_SKIP names "${name}", which is not a harness\n`);
    process.exit(2);
  }
}

/**
 * Run only these harnesses — the door `tools/test-impact.mjs` comes in by.
 *
 * The opposite of VERIFY_SKIP and deliberately a different word: SKIP subtracts
 * from a full run and its result is still "verify", ONLY selects a subset and
 * its result is NOT. So a restricted run says so in the summary, and nothing
 * that reads this output can mistake `ok` for "the suite passed" — the same
 * rule the ingredients label follows, where unchecked is its own answer.
 *
 * It shares SKIP's validation because a typo naming no harness would otherwise
 * run NOTHING and exit 0, which is the one failure a verification step must
 * never have.
 */
const ONLY = expandAlias((process.env.VERIFY_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean));
for (const name of ONLY) {
  if (!HARNESSES.includes(name)) {
    process.stdout.write(`verify: VERIFY_ONLY names "${name}", which is not a harness\n`);
    process.exit(2);
  }
}

/**
 * One shard of the suite — `VERIFY_SHARD=i/n`, the door CI's Windows matrix
 * comes in by. Three of them finish in the time one of the slow harnesses used
 * to take alone there. Like ONLY, a shard is NOT a full verify and its summary
 * says so; unlike ONLY, the n shards together are the suite exactly, which
 * test/verify-shard.test.mjs holds to. A malformed spec exits 2 before anything
 * runs, for the same reason a typo in ONLY does.
 */
let SHARD = null;
if (process.env.VERIFY_SHARD) {
  try {
    SHARD = parseShard(process.env.VERIFY_SHARD);
  } catch (e) {
    process.stdout.write(`verify: ${e.message}\n`);
    process.exit(2);
  }
}
const CHOSEN = ONLY.length ? HARNESSES.filter((h) => ONLY.includes(h)) : HARNESSES;
const SELECTED = SHARD ? shardOf(CHOSEN, SHARD) : CHOSEN;
const PARTIAL = ONLY.length ? 'SELECTION' : SHARD ? `SHARD ${SHARD.index}/${SHARD.count}` : '';

const secs = (ms) => `${(ms / 1000).toFixed(1)}s`;
// wide enough for the longest harness name, so the timings stay a column —
// they are the report on machines nobody can attach to
const NAME_W = Math.max(...HARNESSES.map((h) => h.length)) + 1;
/**
 * Harnesses run side by side, up to JOBS at once (#1157).
 *
 * One after another, the suite cost the sum of every harness — twenty minutes
 * on a Windows laptop — while the machine sat mostly idle: a harness is one
 * Node process driving one headless page at a time. Each harness already runs
 * in its own process, against its own config home (below), and every server
 * one starts asks for a free port, so nothing they share needs a queue.
 *
 * `VERIFY_JOBS` sets the number; the default is half the machine's cores, at
 * most six. `VERIFY_JOBS=1` is the old serial run, output streamed as it comes.
 */
const CORES = os.availableParallelism?.() ?? os.cpus().length;
const JOBS = Math.max(1, Number(process.env.VERIFY_JOBS) || Math.min(6, Math.floor(CORES / 2)));

/**
 * Harnesses that run ALONE, after the side-by-side pool has finished.
 *
 * These measure the real clock: `record-render` records takes in real time
 * (an AudioContext cannot be fast-forwarded), and the recorder modes of
 * `narration-render:record` carry budgets of their own. A busy machine is
 * exactly what turns them into timeouts that pass when rerun alone, so they
 * get the machine to themselves.
 *
 * `edit-e2e` used to be here: with fixed sleeps it took ~350s in the pool and
 * failed one run in two (#1157). Now that it waits on what happened (#1158) it
 * runs in the pool, started first as the longest pole: ~250s beside the rest,
 * three runs of three green, and the whole verify 443–499s against 568s with
 * it alone after the pool (12-thread Windows laptop).
 */
const ALONE = new Set(['record-render', 'narration-render:record']);
/** The pool's long poles, started first (see below). */
const FIRST = ['edit-e2e', 'narration-render:live', 'engine-render:navigation', 'engine-render:blocks', 'engine-render:typing', 'engine-render:palette'];

/** Run one harness to the end or to its budget; its output comes back whole. */
function runHarness(name, { stream }) {
  // `narration-render:picker` is narration-render.mjs handed that group's modes
  const [script, group] = name.split(':');
  const modes = group ? GROUPS[script][group] : [];
  // its own config home, so two harnesses running at once never share one
  const home = path.join(HOME, name.replace(/[^\w-]/g, '_'));
  mkdirSync(home, { recursive: true });
  const at = Date.now();
  return new Promise((done) => {
    const child = spawn(process.execPath, [path.join(here, `${script}.mjs`), ...modes],
      // VERIFY_SHARED tells a harness with a wall-clock assertion of its own
      // that it is sharing the machine (pptx-render)
      { stdio: stream ? 'inherit' : ['ignore', 'pipe', 'pipe'],
        env: { ...env, DECKLIGHT_HOME: home, ...(JOBS > 1 && !ALONE.has(name) ? { VERIFY_SHARED: String(JOBS) } : {}) } });
    const out = [];
    child.stdout?.on('data', (c) => out.push(c));
    child.stderr?.on('data', (c) => out.push(c));
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, budgetFor(name));
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ name, ok: code === 0 && !timedOut, ms: Date.now() - at, timedOut, out: Buffer.concat(out).toString('utf8') });
    });
  });
}

/** Kill a harness AND the browsers it started: on Windows a child outlives its parent. */
function killTree(child) {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
  else child.kill('SIGKILL');
}

const header = (name) => `\n─── ${name} ${'─'.repeat(Math.max(0, 60 - name.length))}\n`;
/** One harness's block, printed whole when it finishes, so two never interleave. */
function report({ name, ms, timedOut, out }, { stream }) {
  if (!stream) process.stdout.write(header(name) + out);
  // The budget is named in the message, because "KILLED after 180s" reads as a
  // hang and this cap is a policy — the reader needs to know which they hit.
  if (timedOut) process.stdout.write(`\n${name}: KILLED after ${secs(ms)} — its budget is ${secs(budgetFor(name))}\n`);
}

const byName = new Map();
const toRun = [];
for (const name of SELECTED) {
  if (SKIP.has(name)) {
    byName.set(name, { name, ok: true, skipped: true, ms: 0 });
    process.stdout.write(`\n─── ${name} — SKIPPED by VERIFY_SKIP ${'─'.repeat(Math.max(0, 30 - name.length))}\n`);
  } else toRun.push(name);
}
const stream = JOBS === 1;
const started = Date.now();
if (!stream) process.stdout.write(`verify: ${toRun.length} harnesses, ${JOBS} at a time (VERIFY_JOBS)\n`);
// The longest first: a pool that starts its long poles last ends with one
// worker running and the rest idle.
const pool = toRun.filter((n) => !ALONE.has(n))
  .sort((a, b) => Number(FIRST.includes(b)) - Number(FIRST.includes(a)));
await Promise.all(Array.from({ length: Math.min(JOBS, pool.length) }, async () => {
  for (let name; (name = pool.shift());) {
    if (stream) process.stdout.write(header(name));
    const r = await runHarness(name, { stream });
    report(r, { stream });
    byName.set(name, r);
  }
}));
for (const name of toRun.filter((n) => ALONE.has(n))) {
  if (stream) process.stdout.write(header(name));
  const r = await runHarness(name, { stream });
  report(r, { stream });
  byName.set(name, r);
}
const results = SELECTED.map((n) => byName.get(n));

rmSync(HOME, { recursive: true, force: true });

const failed = results.filter((r) => !r.ok);
process.stdout.write(`\n─── verify${PARTIAL ? ` (${PARTIAL} — not the whole suite)` : ''} ${'─'.repeat(56)}\n`);
// The timings are the report, not decoration: this suite runs on machines
// nobody can attach to, and "which harness costs the time" is otherwise a
// question only a cancelled log could have answered.
for (const { name, ok, ms, timedOut, skipped } of results) {
  process.stdout.write(`${skipped ? 'SKIP' : ok ? 'ok  ' : 'FAIL'} ${name.padEnd(NAME_W)} `
    + `${skipped ? '      —' : secs(ms).padStart(7)}${timedOut ? '  (timed out)' : ''}\n`);
}
process.stdout.write(`     ${'total'.padEnd(NAME_W)} ${secs(results.reduce((a, r) => a + r.ms, 0)).padStart(7)}\n`);
// side by side, the sum is not what anyone waited: say both
if (!stream) process.stdout.write(`     ${'wall clock'.padEnd(NAME_W)} ${secs(Date.now() - started).padStart(7)}\n`);

if (failed.length) {
  process.stdout.write(`\nverify: ${failed.length} of ${results.length} harnesses FAILED — ${failed.map((f) => f.name).join(', ')}\n`);
  process.exit(1);
}
const ran = results.filter((r) => !r.skipped).length;
// "all N passed" is a sentence about the SUITE, and under VERIFY_ONLY or
// VERIFY_SHARD it would be a sentence about a list somebody chose. Say which it
// is, and name what was not run — a selection that reads like a full pass is
// how a green line comes to mean less than the reader thinks.
process.stdout.write(PARTIAL
  ? `\nverify: ${ran} harness${ran === 1 ? '' : 'es'} of ${PARTIAL} passed — `
    + `${HARNESSES.length - results.length} not run (this is not a full verify)\n`
  : `\nverify: all ${ran} harnesses passed`
    + `${ran < results.length ? ` · ${results.length - ran} skipped by VERIFY_SKIP: ${[...SKIP].join(', ')}` : ''}\n`);
