#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * `npm run test:impact` — which tests does THIS change actually need?
 *
 * The suites are not the same shape, and the honest answer differs per suite.
 * Measured on a laptop (2026-08-27, 85 unit files / 19 harnesses):
 *
 *   unit    `npm test`        ~48s wall — 319s of work, run in parallel by node
 *   render  `npm run verify`  ~200s wall — strictly serial, one browser at a time
 *
 * So this script does NOT try to pick unit tests. 38 of the 85 files finish
 * under 0.3s and node already overlaps them 6.6×; selecting a subset would save
 * seconds and risk missing the one file that mattered. The unit suite is cheap
 * enough to always be right, and being right is what a test picker is for.
 *
 * The render harnesses are the opposite: serial, minutes long, and each one
 * pinned to a subsystem you can name. The five narration groups together are ~100s — a third
 * of the suite — and a change to `cli/pdf.mjs` has no business waiting for it.
 * That is the decision worth automating, so that is the only one made here.
 *
 * THE FALLBACK IS THE WHOLE SUITE. A path this map does not recognise selects
 * everything, loudly, and says why. A test picker that guesses "probably
 * nothing" on an unfamiliar path is worse than no picker: it turns an unrun
 * suite into a green line. Same rule as the ingredients label — unchecked is
 * its own answer and never a pass.
 *
 * This is a DEVELOPER shortcut for the edit-run loop, not a CI gate. CI keeps
 * running everything, because the map is a claim about the code and the map can
 * be wrong; the full suite is what notices.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './args.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..');

/** narration-render's five concerns, as verify runs them (see test/verify.mjs). */
const NARRATION = ['narration-render:live', 'narration-render:picker', 'narration-render:recorded', 'narration-render:segments', 'narration-render:record'];
/** engine-render's concerns, likewise (see test/verify.mjs). */
const ENGINE = ['engine-render:themes', 'engine-render:palette', 'engine-render:narration', 'engine-render:navigation', 'engine-render:handover', 'engine-render:sources', 'engine-render:typing', 'engine-render:blocks', 'engine-render:diagrams', 'engine-render:builds'];

/** Every harness `verify` knows, in its running order. */
export const ALL = [
  'render', 'player-render',
  'narration-render:live', 'narration-render:picker', 'narration-render:recorded', 'narration-render:segments', 'narration-render:record',
  'record-render', 'review-render',
  'character-render', 'engine-render:themes', 'engine-render:palette', 'engine-render:narration', 'engine-render:navigation', 'engine-render:handover', 'engine-render:sources', 'engine-render:typing', 'engine-render:blocks', 'engine-render:diagrams', 'engine-render:builds', 'pin-render', 'overflow-render', 'split-render', 'fit-render', 'lines-render', 'figure-render', 'steps-render', 'travel-render', 'conversation-render', 'print-visibility-render', 'drawing-rules-render',
  'strict-render', 'shot-render', 'plugin-render', 'extension-check-render',
  'deckfile-render', 'pdf-render', 'pptx-render', 'import-render', 'starter-render', 'theme-config-render', 'perf-render', 'edit-e2e', 'contrast', 'palette-rules',
];

/**
 * The two lint harnesses read `themes/` and `shared/`, never the built runtime —
 * so a change to `src/` does not implicate them, and a change to a theme does.
 * Kept as a named set because "every harness except the ones that never open a
 * browser" is the distinction the rules below keep needing.
 */
const LINT = ['contrast', 'palette-rules'];
const BROWSER = ALL.filter((h) => !LINT.includes(h));

/**
 * changed path → the harnesses that could see it.
 *
 * Ordered, first match wins, so the broad "this is core" rules sit at the top.
 * Every entry carries WHY, because the cost of this file being subtly wrong is
 * a harness that stops running and nobody noticing for a month.
 */
const RULES = [
  // ── everything the built bundle rests on ────────────────────────────────
  // Each browser harness loads dist/decklight.js, so these reach all of them.
  [/^src\/core\/(engine|palette-rows|palette-panel|settings-panel|messages|slide-finder|touch-chrome|overview|help-card|log-panel|blackout|slide-layout|export-cards|zoom|layout-variants|keys|display|brand-logo)\.js$/, BROWSER,
    'the engine every harness boots, the palette rows it offers, and the chrome around it that moved out of engine.js (#1151)'],
  [/^src\/core\/overlay\.js$/, BROWSER, 'the overlay contract every dialog registers through'],
  [/^src\/index\.js$/, BROWSER, 'the bundle entry'],
  [/^src\/decklight\.css$/, BROWSER, 'one stylesheet, every rendered deck'],
  [/^build\.mjs$/, ALL, 'the build that produces what the harnesses load'],
  [/^test\/harness\.mjs$/, ALL, 'the shared dump/assert helper'],
  // the engine page's own scripts: its fake server and the reader of its
  // groups' indexes are every group's (a file in a group's folder, its index
  // included, is that group's: see forPath)
  [/^test\/engine\/[a-z-]+\.js$|^test\/engine-modes\.mjs$/, ENGINE, 'the engine page\'s fake server and the reader of its mode indexes'],
  [/^package\.json$/, ALL, 'scripts, deps and packed files'],
  [/^(shared\/edit-routes\.mjs|cli\/edit-route-contract\.mjs|src\/core\/(request-timeout|session)\.js)$/, ALL, 'editor request routing and timeouts'],

  // ── subsystems, each with a harness that is about it ────────────────────
  [/^src\/core\/narration(-(?!workspace)[a-z-]+)?\.js$/, [...NARRATION, 'record-render', 'character-render'],
    'narration drives playback, the recorder and the character overlay'],
  [/^src\/core\/character\.js$/, ['character-render', ...NARRATION], 'the talking head'],
  [/^src\/core\/character-art\.js$/, ['character-render'], 'the head it draws'],
  [/^src\/core\/review\.js$/, ['review-render'], 'the review overlay and its anchor resolver'],
  [/^src\/core\/print-visibility\.js$/, ['print-visibility-render', 'pdf-render', 'pptx-render', 'engine-render:builds'],
    'a still finishes the deck\'s own CSS entrances and names what print still does not show: the PDF, the pptx pictures, and the engine\'s loops left alone'],
  [/^src\/core\/drawing-rules\.js$|^shared\/design-system-rules\.mjs$|^cli\/drawing-fixes\.mjs$/, ['drawing-rules-render', 'edit-e2e'],
    'a design system\'s drawing rules: each slide measured, what check reads off the print view, and the quick fixes\' edits'],
  [/^src\/core\/overflow\.js$/, ['overflow-render', 'pin-render', 'engine-render:typing', 'engine-render:sources'], 'the overflow guardrail, the pinned-title case, and what clipped says: write mode\'s badge (clipbadge) and the inspector\'s fit row'],
  [/^src\/core\/fit-visual\.js$/, ['overflow-render', 'split-render', 'pin-render', 'pdf-render'], 'a wrapped or split-column diagram shrinking under a long title: the guardrail it answers to, the split and pinned layouts it fits in, and the printed page'],
  [/^src\/core\/(builds-panel|buildlist|build-edit)\.js$/, ['engine-render:builds', 'engine-render:sources', 'engine-render:blocks'], 'the inspector\'s Builds tab and what it writes (buildpanel, buildsettings, buildorder, drawstages, buildselect, contextmenu) and the tab bar it sits in (inspector, inspectortabs)'],
  [/^src\/core\/several\.js$/, ['engine-render:blocks', 'edit-e2e'], 'several selected: the menu, keys and inspector acting on all of them (multiselect)'],
  [/^src\/core\/(block-kind|turn-into)\.js$/, ['engine-render:blocks', 'edit-e2e'], 'Turn into ▸, one block or several joined into one (turninto, multiselect)'],
  [/^src\/core\/annotate\.js$/, [...ENGINE, 'render'], 'ink rides the engine scale'],
  [/^src\/core\/themes\.js$/, ['render', 'contrast', 'theme-config-render'], 'theme picking, the theme a deck opens on, and the contrast gate behind it'],
  [/^src\/core\/(editmode(-[a-z]+)?|history|templates|authoring|links|colorpicker|editbar)\.js$/, [...ENGINE, 'edit-e2e'], 'the author surfaces the engine harness drives, and the real-server pass'],
  [/^src\/core\/list-(edit|session)\.js$/, [...ENGINE, 'edit-e2e'], 'lists and tables typed in like a document: the engine harness drives the keys, the real server writes them'],
  [/^src\/core\/(add-content|element-move|pictures|chartgrid|chartdata|options-tab|shapes|connectors|edit-commit|outside-edit)\.js$/, [...ENGINE, 'edit-e2e'], 'editing a slide in place: the engine harness and the real-server pass'],
  [/^cli\/edit-(slides|address)\.mjs$|^tools\/starters\.mjs$/, ['edit-e2e'], 'the edit routes and where they land in the file, read back by the real-server pass'],
  [/^cli\/outside-edit\.mjs$/, ['edit-e2e'], 'an outside edit, swapped in place or reloaded: the real-server pass writes the file under a page'],
  [/^test\/edit-e2e\.mjs$/, ['edit-e2e'], 'the real-server pass itself'],
  [/^src\/core\/hud\.js$/, ENGINE, 'clock and progress live on the engine'],
  [/^src\/core\/slide-media\.js$/, [...ENGINE, 'pdf-render'], 'a slide\'s own videos: the engine harness steps through them, print shows their first frame'],
  [/^src\/core\/finder\.js$/, [...ENGINE, 'review-render'], 'slide titles: the finder names them, review anchors by them'],
  [/^(src\/core\/steps\.js|shared\/steps\.mjs)$/, ['steps-render', 'pdf-render', ...ENGINE], 'a run\'s strip: drawn, numbered, printed, and folded in the finder'],
  [/^src\/core\/travel\.js$/, ['travel-render', 'engine-render:builds', 'engine-render:diagrams', 'edit-e2e'], 'a token along a wire: its trip, its end state, print and the overview; the Builds tab row and Wire ▸ that add and set it'],
  [/^src\/core\/conversation(-menu)?\.js$|^shared\/conversation\.mjs$/, ['conversation-render', 'pdf-render', 'engine-render:blocks', 'edit-e2e'], 'a conversation: its bubbles, its scroll to the newest turn, its printed page, and Turn ▸'],
  [/^src\/core\/figure\.js$/, ['figure-render', 'starter-render', 'pdf-render'], 'figures: their clamp and their count, the starter\'s figures slide, and the printed page'],
  [/^src\/terminal\//, ['player-render'], 'the cast player'],
  [/^src\/code\/fit\.js$/, ['fit-render', 'pdf-render', 'lines-render'], 'data-fit, the print view pdf reads it from, and the gutter a line walk keeps for its callouts'],
  [/^src\/code\/code\.js$/, ['render', 'lines-render'], 'code blocks render in the smoke deck, and how a line walk ends and names its steps'],
  [/^src\/code\//, ['render'], 'code blocks render in the smoke deck'],
  [/^src\/core\//, BROWSER, 'an unmapped core module — assume every harness'],

  // ── the CLI and tools, each spawned by the harness that tests it ────────
  [/^cli\/audit\.mjs$/, ['strict-render'], 'the ingredients label and --strict stripping'],
  [/^cli\/check-watch\.mjs$/, [], 'decklight check --watch: its unit test drives it, no harness spawns it'],
  [/^cli\/bundle\.mjs$/, ['strict-render', 'render'], 'bundling, and the deck it produces'],
  [/^cli\/plugin\.mjs$/, ['plugin-render'], 'presenter plugins'],
  [/^cli\/import\.mjs$/, ['import-render'], 'deck import'],
  [/^cli\/(init|starter-full)\.mjs$/, ['starter-render'], 'the starter deck init writes, walked in every theme'],
  [/^cli\/deckfile\.mjs$/, ['deckfile-render'], 'the .decklight container'],
  [/^cli\/pdf\.mjs$/, ['pdf-render', 'print-visibility-render'], 'PDF export, and what it says about a slide that prints with a hole'],
  [/^shared\/invisible-in-print\.mjs$/, ['print-visibility-render', 'pdf-render'], 'the sentence pdf, check and the Check deck panel say about a slide that prints with a hole'],
  [/^cli\/pptx-export\.mjs$/, ['pptx-render', 'lines-render'], 'PowerPoint export, and the printed page it asks for (capture=print)'],
  [/^tools\/pptx-write\.mjs$/, ['pptx-render'], 'the file the PowerPoint export writes'],
  [/^cli\/(edit|shot|edit-(agents|banner|bridges|cadence|catalogs|lock|recordings|reload|remote|review))\.mjs$/, ['shot-render'], 'the deck server and editMain\'s sections (#1152), and the screenshot containment it asserts'],
  [/^cli\/(comments|review-anchor|review-store|review-remote|review-submit)\.mjs$/, ['review-render'],
    'the CLI half of review — the harness cross-checks the browser against it'],
  [/^cli\/(units|marketplace|loader|pin)\.mjs$/, ['pin-render', 'extension-check-render'],
    'unit pinning and the admission check'],
  [/^tools\/extension-check\.mjs$/, ['extension-check-render'], 'the admission gate itself'],
  [/^shared\/(theme-check|color|brand-palette)\.mjs$/, ALL, 'theme linting, generation, and styling in the browser and CLI'],
  [/^tools\/chrome\.mjs$/, ALL, 'every harness starts a browser through it'],
  [/^tools\/render-theme\.mjs$/, ['pdf-render', 'pptx-render', 'shot-render'], 'the theme a render is told to open on'],
  [/^shared\/review-anchor\.mjs$/, ['review-render'], 'the anchor resolver both halves share'],
  [/^shared\/code-options\.mjs$/, ['engine-render:blocks', 'edit-e2e', 'lines-render'], 'a code block\'s settings: the Options tab shows them, the edit server writes them, and the runtime reads its callouts'],
  [/^shared\/vocabulary\.mjs$/, ['engine-render:palette'], 'the authoring vocabulary: Check deck… reads it off the live page'],
  [/^tools\/(tts-engines|local-voice|voiceover-server|lipsync)\.mjs$/, [...NARRATION, 'record-render'],
    'the voice bridge narration talks to'],
  [/^themes\//, ['render', 'starter-render', ...LINT], 'a theme, the gates that read every theme, and the full starter walked in each'],
  [/^demo\//, ['render'], 'the smoke deck itself'],

  [/^shared\//, ALL, 'a shared module can affect the runtime and CLI'],

  // ── things no harness reads ────────────────────────────────────────────
  // Named explicitly rather than left to the fallback, so "nothing" is a
  // decision on the record and not an omission.
  [/^(docs|\.github|\.claude)\//, [], 'not read by any harness'],
  [/^(SPEC|README|CONTRIBUTING|CLAUDE|CHANGELOG)\.md$/, [], 'prose'],
  [/^test\/.*\.test\.mjs$/, [], 'a unit test — the unit suite covers it'],
  [/^test\/fixtures\/big-deck\.mjs$/, ['perf-render'], 'the long deck perf-render times'],
  [/^cli\/(editor-support|vocabulary-docs)\.mjs$/, [], 'the .vscode/ files init and vscode write: no browser reads them, the unit suite does'],
];

/** Which harnesses a single path implicates, and why. */
export function forPath(p) {
  for (const [re, harnesses, why] of RULES) {
    if (re.test(p)) return { harnesses, why };
  }
  // One engine mode's file (test/engine/<group>/<file>.js) is its group's.
  const g = /^test\/engine\/([a-z]+)\//.exec(p);
  if (g && ENGINE.includes(`engine-render:${g[1]}`)) return { harnesses: [`engine-render:${g[1]}`], why: 'a mode file of that group' };
  // A harness fixture is about its own harness; `foo-render.mjs` / `foo.html`.
  const m =/^test\/([a-z-]+?)(?:-render)?\.(?:mjs|html)$/.exec(p);
  if (m) {
    // `narration.html` is the fixture for all five narration groups
    const hits = ALL.filter((h) => h === m[1] || h === `${m[1]}-render` || h.startsWith(`${m[1]}-render:`));
    if (hits.length) return { harnesses: hits, why: hits.length > 1 ? 'its own harnesses' : 'its own harness' };
  }
  return { harnesses: ALL, why: 'UNMAPPED — falling back to everything' };
}

/** What changed: committed against the base, plus whatever is uncommitted. */
function changedFiles(base) {
  const git = (...a) => {
    try { return execFileSync('git', a, { cwd: repo, encoding: 'utf8' }); } catch { return ''; }
  };
  // A base that does not resolve makes `git diff` fail, and a swallowed failure
  // here would report "nothing changed" — the one answer that must never be
  // wrong. `origin/main` is missing in more checkouts than you would think: a
  // clone whose remote is named something else, or one fetched shallow.
  try {
    execFileSync('git', ['rev-parse', '--verify', `${base}^{commit}`],
      { cwd: repo, stdio: 'ignore' });
  } catch {
    process.stdout.write(`test:impact: cannot resolve "${base}" — `
      + `pass --since <ref> with a ref this clone has (or fetch it).\n`);
    process.exit(2);
  }
  const out = new Set();
  // `...` is deliberate: the merge base, so a stale branch does not report
  // every file main moved under it as something this change touched.
  for (const l of git('diff', '--name-only', `${base}...HEAD`).split('\n')) if (l.trim()) out.add(l.trim());
  for (const l of git('status', '--porcelain').split('\n')) {
    const f = l.slice(3).trim();
    if (f) out.add(f.includes(' -> ') ? f.split(' -> ')[1] : f);
  }
  return [...out];
}

// ── the command ───────────────────────────────────────────────────────────
// Guarded so the map above can be imported and asserted (test/test-impact.test.mjs)
// without this file running a suite as a side effect of being read.
if (!isMain(import.meta.url)) { /* imported for the map — the CLI below is inert */ } else {
const args = process.argv.slice(2);
const run = args.includes('--run');
const baseArg = args.indexOf('--since');
const base = baseArg !== -1 ? args[baseArg + 1] : 'origin/main';
// `i !== baseArg + 1` drops --since's VALUE, and only when --since is present:
// with no flag `baseArg` is -1 and the guard would silently eat argv[0], which
// is the first path somebody asked about.
const paths = args.filter((a, i) => !a.startsWith('--') && !(baseArg !== -1 && i === baseArg + 1));

if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(`decklight test:impact — which tests this change needs

  npm run test:impact                 what would run, against origin/main
  npm run test:impact -- --run        run it
  npm run test:impact -- --since main compare against another ref
  npm run test:impact -- src/core/review.js   ask about explicit paths

The unit suite ALWAYS runs: it is ~48s and parallel, so picking a subset saves
little and can be wrong. Only the render harnesses (~200s, serial) are selected.
An unrecognised path selects every harness. CI always runs everything.
`);
  process.exit(0);
}

const files = paths.length ? paths : changedFiles(base);
if (!files.length) {
  process.stdout.write(`test:impact: nothing changed against ${base} — nothing to run\n`);
  process.exit(0);
}

const picked = new Map();     // harness → the reasons it was picked
let unmapped = false;
for (const f of files) {
  const { harnesses, why } = forPath(f);
  if (why.startsWith('UNMAPPED')) unmapped = true;
  for (const h of harnesses) {
    if (!picked.has(h)) picked.set(h, new Set());
    picked.get(h).add(`${f} — ${why}`);
  }
}
const selected = ALL.filter((h) => picked.has(h));

// Measured on a laptop; a rough shape so the report can say what it saves.
const COST = {
  'narration-render:live': 25, 'narration-render:picker': 12, 'narration-render:recorded': 12,
  'narration-render:segments': 12, 'narration-render:record': 40, 'extension-check-render': 23, render: 20,
  // engine-render's ten, roughly a second a mode plus a browser start
  'engine-render:themes': 6, 'engine-render:palette': 5, 'engine-render:narration': 4,
  'engine-render:navigation': 4, 'engine-render:handover': 4,
  'engine-render:sources': 3, 'engine-render:typing': 2, 'engine-render:blocks': 2, 'engine-render:diagrams': 1, 'engine-render:builds': 3,
  'pdf-render': 10, 'split-render': 9, 'fit-render': 8, 'lines-render': 4, 'figure-render': 3, 'conversation-render': 3, 'steps-render': 3, 'travel-render': 3, 'print-visibility-render': 6, 'review-render': 8, 'pin-render': 7, 'record-render': 7,
  'strict-render': 6, 'overflow-render': 6, 'plugin-render': 6, 'deckfile-render': 4,
  'shot-render': 4, 'pptx-render': 6, 'edit-e2e': 30, 'player-render': 3, 'character-render': 2, 'import-render': 2, 'starter-render': 12, 'theme-config-render': 3, 'perf-render': 20,
  contrast: 1, 'palette-rules': 1,
};
const cost = (list) => list.reduce((n, h) => n + (COST[h] ?? 10), 0);

process.stdout.write(`\n─── test:impact ${'─'.repeat(52)}\n`);
process.stdout.write(`${files.length} changed file${files.length === 1 ? '' : 's'} against ${base}\n\n`);
for (const f of files.slice(0, 20)) process.stdout.write(`  ${f}\n`);
if (files.length > 20) process.stdout.write(`  … and ${files.length - 20} more\n`);

process.stdout.write(`\nunit suite     ALWAYS — npm test (~48s, parallel)\n`);
if (!selected.length) {
  process.stdout.write(`render         none — nothing changed that a harness reads\n`);
} else {
  process.stdout.write(`render         ${selected.length} of ${ALL.length} harnesses`
    + ` (~${cost(selected)}s of ~${cost(ALL)}s)\n`);
  for (const h of selected) {
    const [first] = [...picked.get(h)];
    process.stdout.write(`  ${h.padEnd(24)} ${first}\n`);
  }
}
if (unmapped) {
  process.stdout.write(`\n! an unmapped path selected everything. If that path has a harness that\n`
    + `  is really about it, add a rule to tools/test-impact.mjs.\n`);
}
if (!run) {
  process.stdout.write(`\n(--run to run it; CI still runs everything)\n`);
  process.exit(0);
}

process.stdout.write(`\n─── npm test ${'─'.repeat(55)}\n`);
const unit = spawnSync('npm', ['test'], { cwd: repo, stdio: 'inherit', shell: process.platform === 'win32' });
let bad = unit.status !== 0;
if (selected.length) {
  const verify = spawnSync('npm', ['run', 'verify'], {
    cwd: repo,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, VERIFY_ONLY: selected.join(',') },
  });
  bad = bad || verify.status !== 0;
}
process.exit(bad ? 1 : 0);
}
