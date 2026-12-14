#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * How a long deck feels (#1162): `node test/perf-render.mjs [N]`.
 *
 * A deck of N slides (200 by default, test/fixtures/big-deck.mjs) is loaded
 * in headless Chrome on the REAL clock — virtual time makes a timer measure
 * nothing — and timed where a presenter and an author would feel it: the load,
 * a jump to the last slide, stepping, the overview (which clones every slide
 * on each press of O, src/core/overview.js), a sync after an edit, and whether
 * the heap comes back after the overview is closed.
 *
 * Each measure is taken in three fresh pages and judged on its median, so one
 * slow run on a noisy runner does not fail it. The budgets are in BUDGETS
 * below, one place, and generous on purpose: the point is to catch a tenfold
 * regression, not a 10% one. Counts (the nodes the overview adds) say more
 * than times where a count tells the story, and a runner cannot make them
 * noisy.
 *
 * Prints a table, writes perf-results.json (PERF_OUT to put it elsewhere),
 * exits 1 naming every measure over its budget. PERF_BUDGET=name=value,…
 * overrides budgets for one run (how a budget's failure is shown).
 */
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromeBin } from '../tools/chrome.mjs';
import { launchBrowser } from '../tools/cdp.mjs';
import { bigDeckSlides } from './fixtures/big-deck.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const N = Number(process.argv[2] ?? 200);
const RUNS = 3;
const STEPS = 50;
const OVERVIEW_CYCLES = 5;

/**
 * The budgets, for N = 200. CI's Ubuntu and Windows runners measured about
 * the same, and a 12-thread Windows laptop about twice as slow, so a time is
 * budgeted at about twice the laptop's median (four times CI's), rounded up:
 * it runs in every contributor's verify too, and must not fail there at
 * random. A count is the same on every machine, so it gets twice the count.
 * Medians at 200 slides, CI Ubuntu / CI Windows / laptop (#1162):
 *
 *   readyMs 377 / 297 / 528     overviewOpenMs 75 / 72 / 152
 *   gotoLastMs 11 / 8 / 25      overviewNodes 3463 everywhere
 *   nextMedianMs 0.2 everywhere overviewCloseMs 7 / 5 / 13
 *   nextWorstMs 11 / 6 / 19     syncMs 74 / 54 / 149
 *   heapLoadMB 3.1, heapRetainedMB 0.3 everywhere
 *
 * A measure that grows with the deck (`perSlide`) is judged, for another N,
 * against its budget scaled linearly; one that should not (a step) as is.
 * nextMedianMs is 2ms, not 0.4: below that is the timer's own grain.
 */
const BUDGETS = {
  readyMs:            { max: 1500, perSlide: true,  what: 'navigation to the ready event' },
  gotoLastMs:         { max: 60,   perSlide: true,  what: 'goto(N) from slide 1' },
  nextMedianMs:       { max: 2,    perSlide: false, what: `median of ${STEPS} next()` },
  nextWorstMs:        { max: 50,   perSlide: false, what: `worst of ${STEPS} next()` },
  overviewOpenMs:     { max: 350,  perSlide: true,  what: 'O until the last cell is laid out' },
  overviewNodes:      { max: 7000, perSlide: true,  what: 'DOM nodes the overview adds' },
  overviewCloseMs:    { max: 30,   perSlide: true,  what: 'O again until the grid is gone' },
  syncMs:             { max: 350,  perSlide: true,  what: 'sync() after one slide\'s text changes' },
  heapLoadMB:         { max: 8,    perSlide: true,  what: 'JS heap after load (after a GC)' },
  heapRetainedMB:     { max: 1.5,  perSlide: false, what: `heap kept after ${OVERVIEW_CYCLES} overview open/close (after a GC)` },
};
/** Recorded, not judged: the baseline the overview's count is read against. */
const INFO = { idleNodes: 'DOM nodes of the idle deck', heapAfterOverviewMB: `JS heap after ${OVERVIEW_CYCLES} overview cycles (after a GC)` };

for (const pair of (process.env.PERF_BUDGET ?? '').split(',').filter(Boolean)) {
  const [k, v] = pair.split('=');
  if (!BUDGETS[k] || !Number.isFinite(Number(v))) { console.error(`perf-render: PERF_BUDGET names "${pair}", not name=number`); process.exit(2); }
  BUDGETS[k] = { ...BUDGETS[k], max: Number(v), perSlide: false, overridden: true };
}
const budgetOf = (k) => BUDGETS[k].perSlide ? BUDGETS[k].max * Math.max(1, N / 200) : BUDGETS[k].max;

const dir = mkdtempSync(path.join(tmpdir(), 'decklight-perf-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
const file = path.join(dir, 'deck.html');
const href = (p) => pathToFileURL(path.join(root, p)).href;
writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8"><title>perf ${N}</title>
<link rel="stylesheet" href="${href('dist/decklight.css')}">
<link rel="stylesheet" href="${href('themes/aurora.css')}"></head>
<body><div class="decklight">
${bigDeckSlides(N)}
</div>
<script src="${href('dist/decklight.js')}"></script>
<script>
// ready fires inside init, synchronously: the listener goes on first
document.querySelector('.decklight').addEventListener('decklight:ready', () => { window.__readyMs = performance.now(); }, { once: true });
window.__deck = Decklight.init();
</script></body></html>`);

// In the page: every measure is the work plus the layout it forces, since a
// frame the presenter waits for is both.
const MEASURE = `(async () => {
  const deck = window.__deck, root = deck.root;
  const layout = () => document.body.getBoundingClientRect();
  const time = (fn) => { const t = performance.now(); fn(); layout(); return performance.now() - t; };
  const nodes = () => document.getElementsByTagName('*').length;
  const key = (k) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  const frame = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)));
  const m = { readyMs: window.__readyMs };
  await frame();
  m.gotoLastMs = time(() => deck.goto(${N}));
  await frame();
  deck.goto(1); await frame();
  const steps = [];
  for (let i = 0; i < ${STEPS}; i++) steps.push(time(() => deck.next()));
  steps.sort((a, b) => a - b);
  m.nextMedianMs = steps[Math.floor(steps.length / 2)];
  m.nextWorstMs = steps[steps.length - 1];
  deck.goto(1); await frame();
  m.idleNodes = nodes();
  // A first visit's welcome card takes the first key until it goes; the gotos
  // above have put it away, and the cell count checked below says if they had not.
  let t = performance.now();
  key('o');
  const cells = document.querySelectorAll('.decklight-overview-grid .ov-cell');
  cells[cells.length - 1]?.getBoundingClientRect();
  m.overviewOpenMs = performance.now() - t;
  m.overviewCells = cells.length;
  m.overviewNodes = nodes() - m.idleNodes;
  await frame();
  m.overviewCloseMs = time(() => key('o'));
  m.overviewClosed = !document.querySelector('.decklight-overview-grid');
  await frame();
  const h2 = deck._sections[Math.floor(${N} / 2)].querySelector('h2');
  h2.textContent += ' changed';
  m.syncMs = time(() => deck.sync());
  return m;
})()`;

const cycleOverview = `(async () => {
  const key = (k) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
  const frame = () => new Promise((ok) => requestAnimationFrame(() => setTimeout(ok, 0)));
  for (let i = 0; i < ${OVERVIEW_CYCLES}; i++) { key('o'); await frame(); key('o'); await frame(); }
  return !document.querySelector('.decklight-overview-grid');
})()`;

const MB = (b) => b / 1048576;
async function heap(page) {
  await page.send('HeapProfiler.enable');
  await page.send('HeapProfiler.collectGarbage');
  const { usedSize } = await page.send('Runtime.getHeapUsage');
  return MB(usedSize);
}

const bin = chromeBin('perf-render');
const browser = await launchBrowser(bin, { args: ['--allow-file-access-from-files', '--window-size=1280,720'] });
process.on('exit', () => browser.kill());
const runs = [];
try {
  for (let i = 0; i < RUNS; i++) {
    const page = await browser.newPage({ w: 1280, h: 720, isolated: true });
    try {
      await page.navigate(pathToFileURL(file).href);
      const errors = await page.evaluate('window.__deck ? null : "Decklight.init did not run"');
      if (errors) throw new Error(errors);
      const heapLoadMB = await heap(page);
      const m = await page.evaluate(MEASURE);
      if (m.overviewCells !== N) throw new Error(`the overview showed ${m.overviewCells} cells, not ${N}: the O key did not open it`);
      if (!m.overviewClosed) throw new Error('the overview did not close on the second O');
      if (!await page.evaluate(cycleOverview)) throw new Error('the overview was left open after its cycles');
      const heapAfterOverviewMB = await heap(page);
      runs.push({ ...m, heapLoadMB, heapAfterOverviewMB, heapRetainedMB: Math.max(0, heapAfterOverviewMB - heapLoadMB) });
    } finally { await page.close(); }
  }
} catch (e) {
  console.error(`perf-render: ${e.message}`);
  await browser.close();
  process.exit(1);
}
await browser.close();

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const result = {};
for (const k of [...Object.keys(BUDGETS), ...Object.keys(INFO)]) result[k] = median(runs.map((r) => r[k]));

const fmt = (k, v) => (k.endsWith('Nodes') ? String(Math.round(v)) : v.toFixed(1));
const W = 20;
const over = [];
console.log(`perf-render: ${N} slides, median of ${RUNS} runs\n`);
console.log(`     ${'measure'.padEnd(W)} ${'median'.padStart(9)} ${'budget'.padStart(9)}  runs`);
for (const k of Object.keys(BUDGETS)) {
  const b = budgetOf(k), v = result[k], bad = v > b;
  if (bad) over.push(k);
  console.log(`${bad ? 'FAIL' : 'ok  '} ${k.padEnd(W)} ${fmt(k, v).padStart(9)} ${fmt(k, b).padStart(9)}  ${runs.map((r) => fmt(k, r[k])).join(' / ')}${BUDGETS[k].overridden ? '  (PERF_BUDGET)' : ''}`);
}
for (const k of Object.keys(INFO)) console.log(`     ${k.padEnd(W)} ${fmt(k, result[k]).padStart(9)} ${'—'.padStart(9)}  ${INFO[k]}`);

const out = process.env.PERF_OUT ?? path.join(root, 'perf-results.json');
writeFileSync(out, JSON.stringify({
  slides: N, runs: RUNS, median: result,
  budgets: Object.fromEntries(Object.keys(BUDGETS).map((k) => [k, budgetOf(k)])),
  what: Object.fromEntries([...Object.entries(BUDGETS).map(([k, b]) => [k, b.what]), ...Object.entries(INFO)]),
  over, each: runs, node: process.version, platform: process.platform,
}, null, 2) + '\n');
console.log(`\nwritten to ${path.relative(process.cwd(), out) || out}`);

if (over.length) {
  for (const k of over) console.error(`perf-render: ${k} (${BUDGETS[k].what}) is ${fmt(k, result[k])}, over its budget of ${fmt(k, budgetOf(k))}`);
  console.error('perf-render: FAILED');
  process.exit(1);
}
console.log('perf-render: PASS');
