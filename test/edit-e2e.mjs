#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * Write mode against a REAL edit server, with real input, read back from the
 * deck FILE (PRESENTING_EDITING).
 *
 * Every other editing harness (engine-render's authoring group) runs the page
 * against a fake fetch: it proves what the page POSTED, and nothing about what
 * the server then did to the author's file. The bugs that lived in that gap
 * were real. A bullet saved through the list session turned the author's own
 * `<b>` into `<strong>`; Tab into a table cell typed after its placeholder
 * instead of over it; an Enter in a bullet straight after a link replaced the
 * words just linked. Each passed the fake-server harness, and each was found
 * by driving a real server and reading the file.
 *
 * So this harness starts `cli/edit.mjs` on a scratch copy of a fixture deck,
 * drives the page with Playwright's real keyboard and mouse (Control or ⌘ as
 * the platform has it), and after each gesture asserts on the FILE: what was
 * written, that nothing else changed, that one gesture is one write and one
 * undo takes it back.
 *
 * Playwright is an OPTIONAL dependency, as for cross-engine; the browser is the
 * system Chrome every other harness uses (tools/chrome.mjs), so nothing is
 * downloaded. A machine without Playwright skips by name, except under
 * EDIT_E2E_STRICT, which CI sets: a job that skipped silently would be a green
 * tick for nothing.
 */

import './temp-root.mjs';   // first: the run's scratch goes in one directory, removed at exit
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome } from '../tools/chrome.mjs';
import { nextFreePort } from '../cli/port-conflict.mjs';
import { writeFakeBin } from './helpers.mjs';
import { captureMotion } from '../tools/video.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const STRICT = process.env.EDIT_E2E_STRICT === '1';

const skip = (why) => {
  if (STRICT) {
    console.error(`edit-e2e: ${why}`);
    console.error('  EDIT_E2E_STRICT is set, so this is a failure rather than a skip.');
    process.exit(1);
  }
  console.log(`edit-e2e: SKIP — ${why}`);
  process.exit(0);
};

if (!existsSync(path.join(root, 'dist', 'decklight.js'))) skip('dist/decklight.js is missing — npm run build');
let playwright;
try { playwright = await import('playwright'); } catch { skip('playwright is not installed — npm install --include=optional'); }
const chrome = findChrome();
if (!chrome) skip('no Chrome found — install one, or point $CHROME at it');

// ── the fixtures: decks as data, the shapes each scenario needs ─────────────
const deckOf = (slides) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <script type="application/json" data-decklight-config>
  { "decklight": "0.10.0", "theme": "aurora" }
  </script>
</head>
<body>
  <div class="decklight">
${slides}
  </div>
</body>
</html>
`;
const FIXTURES = {
  writing: deckOf(`    <section>
      <h2 data-write="out" style="--dl-write-step: 100ms; --dl-write-hold: 100ms; --dl-write-fade: 100ms">Go now</h2>
      <div style="--dl-write-step: 100ms; --cf-write-fade: 1s; --cf-write-delay: 300ms; --dl-write-fade-ease: ease-in-out">
        <h3 data-write="out" style="--dl-write-delay: 200ms; --dl-write-letter-in: 400ms; --dl-write-letter-ease: ease-out;
          --dl-write-hold: 200ms; --dl-write-fade: 400ms">ABC</h3>
        <p data-write>X</p>
      </div>
      <p data-write-after>Then speak</p>
    </section>
    <section data-template="example/divider">
      <h2 data-slot="title">Café noir</h2>
      <p data-slot="title" data-write="off">Plain words</p>
    </section>
    <section>
      <h2 data-write="out" style="width:250px;height:50px;overflow:hidden;font:40px/50px sans-serif">A title that wraps onto several lines</h2>
    </section>`).replace('</head>', `<script type="application/json" data-design-system-meta="example">{"version":"1"}</script>
    <template data-design-system-templates="example">
      <template data-template="divider"><div data-slot="title" data-write></div></template>
    </template></head>`),
  // bullets the author wrote with <b>, a list that builds, and a title
  text: deckOf(`    <section>
      <h2>Why the queue</h2>
      <ul data-build="fade-up">
        <li><b>Producers.</b> Never wait for consumers.</li>
        <li><b>Bursts.</b> Absorbed, not dropped.</li>
        <li><b>Retries.</b> Cheap.</li>
      </ul>
      <aside class="notes">Notes. [click] One. [click] Two. [click] Three.</aside>
    </section>
    <section>
      <h2>Empty</h2>
      <aside class="notes">Notes.</aside>
    </section>`),
  // two boxes, no wire yet
  diagram: deckOf(`    <section>
      <h2>Two boxes</h2>
      <svg viewBox="0 0 800 400" width="800" role="img" aria-label="two boxes" data-static-ok>
        <g>
          <rect x="60" y="60" width="200" height="90" rx="10" style="fill: var(--d-fill-1); stroke: var(--d-stroke)" stroke-width="2"/>
          <text x="160" y="112" text-anchor="middle" font-size="22" style="fill: var(--d-text)">Client</text>
        </g>
        <g>
          <rect x="520" y="60" width="200" height="90" rx="10" style="fill: var(--d-fill-2); stroke: var(--d-stroke)" stroke-width="2"/>
          <text x="620" y="112" text-anchor="middle" font-size="22" style="fill: var(--d-text)">Server</text>
        </g>
      </svg>
      <aside class="notes">Notes.</aside>
    </section>`),
};
// a picture on a slide, for its own menu and a caption
FIXTURES.picture = deckOf(`    <section>
      <h2>Throughput</h2>
      <img src="picture.png" alt="the queue" width="200">
      <aside class="notes">Notes.</aside>
    </section>`);
// three slides, for the file to change under the page (outside)
FIXTURES.outside = deckOf(`    <section>
      <h2>Alpha</h2>
      <aside class="notes">Notes.</aside>
    </section>
    <section>
      <h2>Beta</h2>
      <ul><li>one</li></ul>
      <aside class="notes">Notes.</aside>
    </section>
    <section>
      <h2>Gamma</h2>
      <aside class="notes">Notes.</aside>
    </section>`);
// a four-row table that builds and a list that builds, for the Builds tab's ties (#1187)
FIXTURES.ties = deckOf(`    <section>
      <h2>Tools fail, models guess and loops repeat</h2>
      <table data-build="fade-up">
        <thead><tr><th>Risk</th><th>Bound</th></tr></thead>
        <tbody>
          <tr><td>Tools fail</td><td>Retry budget</td></tr>
          <tr><td>Models guess</td><td>Schema checks</td></tr>
          <tr><td>Loops repeat</td><td>Step limit</td></tr>
          <tr><td>Costs grow</td><td>Token cap</td></tr>
        </tbody>
      </table>
      <aside class="notes">Intro. [click] Tools. [click] Models. [click] Loops. [click] Costs.</aside>
    </section>
    <section>
      <h2>Three points</h2>
      <ul data-build>
        <li>Alpha one</li>
        <li>Beta two</li>
        <li>Gamma three</li>
      </ul>
      <aside class="notes">Notes.</aside>
    </section>`);
// a line chart with no rules yet, for the Data tab's now, threshold, dashes and band series (CHARTS, #1189)
FIXTURES.forecast = deckOf(`    <section>
      <h2>Load</h2>
      <div class="chart" data-chart="line">
        <script type="application/json">
        { "labels": ["Mon", "Tue", "Wed", "Thu"],
          "series": [ { "name": "load", "data": [3, 4, 6, 7] } ] }
        </script>
      </div>
      <aside class="notes">Notes.</aside>
    </section>`);
// a 4×4 PNG, for the picture a file chooser is handed
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEUlEQVR4nGNgYGD4z4AKMFAAKX0B/9g5w2kAAAAASUVORK5CYII=', 'base64');

// ── the server, one per fixture ────────────────────────────────────────────
// the real path: on macOS the temp folder is /var/… and /private/var/…, and the
// server serves only what lives under its own working directory, compared as written
const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'decklight-edit-e2e-')));
writeFileSync(path.join(dir, 'picture.png'), PNG);
const servers = [];
let nextPort = 8930;
async function serve(name, env = {}, flags = []) {
  const file = path.join(dir, `${name}.html`);
  writeFileSync(file, FIXTURES[name]);
  const port = await nextFreePort(nextPort);
  nextPort = port + 1;
  const log = [];
  const child = spawn(process.execPath, [path.join(root, 'cli', 'edit.mjs'), `${name}.html`, '--port', String(port), '--no-git', ...flags],
    { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DECKLIGHT_NO_UPDATE_CHECK: '1', ...env } });
  child.stdout.on('data', (b) => log.push(String(b)));
  child.stderr.on('data', (b) => log.push(String(b)));
  servers.push(child);
  const url = `http://127.0.0.1:${port}/${name}.html`;
  await answers(port, `the edit server for ${name}`, log);
  return {
    url, file,
    read: () => readFileSync(file, 'utf8'),
    reset: () => writeFileSync(file, FIXTURES[name]),
    log: () => log.join(''),
    saves: (re) => (log.join('').match(re) ?? []).length,
    heard: () => heard(log),
  };
}
/** A server just started answers its ping; the error carries the end of its log. */
async function answers(port, who, log) {
  try {
    await until(`${who} to answer on ${port}`, async () => (await fetch(`http://127.0.0.1:${port}/deck/ping`)).ok, { timeout: 15000 });
  } catch (e) { throw new Error(`${e.message}\n${log.join('').slice(-1500)}`); }
}
/** What the server's file watcher said, one line per change it saw (cli/edit-reload.mjs). */
const heard = (log) => log.join('').match(/^ {2}changed → .*$/gm) ?? [];

// ── the checks ──────────────────────────────────────────────────────────────
let bad = 0;
const results = [];
const check = (scenario, name, ok, detail = '') => {
  if (!ok) bad++;
  results.push(`${ok ? 'ok  ' : 'FAIL'} ${scenario.padEnd(10)} ${name}${ok ? '' : `\n       ${String(detail).replace(/\s+/g, ' ').slice(0, 400)}`}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const section = (html, n) => html.split(/<section\b/)[n] ?? '';
const ACTIVE = '.decklight-stage > section.active';

// ── waiting on what happened, never on the clock (#1158) ───────────────────
// A fixed sleep is too short on a loaded machine and too long on a quiet one.
// Every wait here names what it waits for, and a timed-out one says that and
// the last value it saw.
const LOOK_EVERY = 40;
const LOAD = 30_000;   // a page loading from nothing; every other wait is about one change
const shown = (v) => { try { return JSON.stringify(v)?.slice(0, 300) ?? String(v); } catch { return String(v); } };
/**
 * Look until `look()` gives a value `ok` accepts (truthy, by default), and
 * give that value back. Timed out, it throws, naming the condition and the
 * last value seen; `soft` gives the last value back instead, for a check
 * that is about to judge it and say so by name.
 */
async function until(what, look, { timeout = 10_000, ok = Boolean, soft = false } = {}) {
  const end = Date.now() + timeout;
  let last;
  for (;;) {
    try { last = await look(); if (ok(last)) return last; } catch (e) { last = `(threw) ${String(e.message).split('\n')[0]}`; }
    if (Date.now() > end) {
      if (soft) return last;
      throw new Error(`waited ${timeout / 1000}s for ${what}; last saw ${shown(last)}`);
    }
    await wait(LOOK_EVERY);   // between looks, not instead of one
  }
}
/** The page's requests to the edit server still unanswered (the event stream never is, so it is not counted). */
function watchRequests(page) {
  const open = new Set();
  const ours = (r) => { try { const p = new URL(r.url()).pathname; return p.startsWith('/deck/') && p !== '/deck/events'; } catch { return false; } };
  page.on('request', (r) => { if (ours(r)) open.add(r); });
  page.on('requestfinished', (r) => open.delete(r));
  page.on('requestfailed', (r) => open.delete(r));
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) open.clear(); });
  page.inFlight = () => [...open].map((r) => `${r.method()} ${new URL(r.url()).pathname}`);
  // the event stream answered, once per document that leads it (shared-events.js)
  let streams = 0;
  page.on('response', (r) => { try { if (new URL(r.url()).pathname === '/deck/events') streams++; } catch { /* not a URL */ } });
  page.streams = () => streams;
  return page;
}
const answered = (page, what) => until(`${what}: the page's requests answered`, () => page.inFlight(), { ok: (l) => Array.isArray(l) && !l.length });
/**
 * THE EDIT WAS SAVED. Do what writes the deck, then wait until it has landed:
 * the server's watcher has seen the file change and said what it sent the
 * pages, a page it sent a reload has loaded again with its editing bar, and
 * the page has no request left in flight. Gives back what the server said.
 */
async function writes(srv, page, act, what = 'the write', { maybe = false } = {}) {
  const from = srv.heard().length;
  const streams = page.streams();
  const before = srv.read();
  await page.evaluate(() => { window.__beforeWrite = true; });
  await act();
  // `maybe`: a gesture that may or may not write (an element placed, which
  // some kinds write at once); the file is judged once its requests are in
  if (maybe) { await answered(page, what); if (srv.read() === before) return null; }
  const said = await until(`${what} to reach the file (the server's watcher saying so)`, () => srv.heard().slice(from).at(-1));
  if (/reload ×/.test(said)) await reloaded(page, what, streams);
  await answered(page, what);
  return said;
}
/** A write the harness makes itself (a fixture put back, an outside edit): the server has seen it. */
function rewrite(srv, put, what = 'the file written') {
  const from = srv.heard().length;
  put();
  return until(`${what}: the server's watcher saying so`, () => srv.heard().slice(from).at(-1));
}
const reset = (srv) => rewrite(srv, () => srv.reset(), `${path.basename(srv.file)} put back`);
/**
 * A page the server sent a reload has loaded again: its editing bar up, and
 * its event stream answered (`streams`: the count before), so the next change
 * to the file reaches it.
 */
async function reloaded(page, what, streams) {
  await until(`the page to load again after ${what}`,
    () => page.evaluate(() => !window.__beforeWrite && document.readyState === 'complete' && !!document.querySelector('.eb-add')), { timeout: LOAD });
  await until(`the reloaded page's event stream to answer, after ${what}`, () => page.streams() > streams, { timeout: LOAD });
}
/**
 * THE PAGE IS UP: the slide shown, the editing bar mounted, the event stream
 * answered (an outside change is heard from then on), and the editing tour,
 * which a first visit to the first slide shows once the server answers
 * (onboarding.js), up and put away; else Escape closes nothing.
 */
async function ready(page, go, { escape = true } = {}) {
  const streams = page.streams();
  // a new address that differs only by its hash is the same document: no load, no new stream
  await page.evaluate(() => { window.__samePage = true; });
  await go();
  // a whole page load: 30s, as Playwright gives one, for a machine running verify beside this
  await seen(page.locator(ACTIVE), { timeout: LOAD, what: 'the slide to show' });
  await seen(page.locator('.eb-add'), { timeout: LOAD, what: 'the editing bar to mount' });
  if (!(await page.evaluate(() => window.__samePage === true))) {
    await until("the page's event stream to answer", () => page.streams() > streams, { timeout: LOAD });
  }
  const due = await page.evaluate(() => {
    const d = document.querySelector('.decklight')?.__decklight;
    return d?.state.slide === 1 && d.state.step === 0 && localStorage.getItem('decklight-onboarded-tour') !== '1';
  });
  if (due) await overlay(page, '.wel-tour', 'the editing tour');
  if (due || escape) await page.keyboard.press('Escape');
  if (due) await seen(page.locator('.decklight-welcome'), { state: 'detached', what: 'the editing tour to close on Escape' });
  return page;
}
/**
 * An element shows (or, with `state: 'detached'`, goes). Playwright's own
 * timeout says only "locator.waitFor": this one names the element and says
 * how many matched when the time ran out.
 */
async function seen(loc, { state = 'visible', timeout = 15000, what = `${loc} ${state === 'detached' ? 'to go' : 'to show'}` } = {}) {
  try { await loc.waitFor({ state, timeout }); } catch {
    const matched = await loc.count().catch(() => '?');
    throw new Error(`waited ${timeout / 1000}s for ${what}; ${matched} matched`);
  }
  return loc;
}
/** THE OVERLAY IS OPEN: a menu, a card, a picker, by its selector; the error names it. */
async function overlay(page, sel, what = sel) {
  await seen(page.locator(sel).first(), { timeout: 10000, what: `${what} to open (${sel})` });
  return page.locator(sel);
}
/** THE PAGE PATCHED IN PLACE: what `look` reads on the page, until `ok` accepts it. */
const onPage = (page, what, look, arg, opts) => until(what, () => page.evaluate(look, arg), opts);
/**
 * A text in edit, the caret in it, and what it read to start answered: a
 * list's session reads its source first, and a key pressed before that lands
 * in the old point (list-session.js).
 */
async function typing(page) {
  await onPage(page, 'a text in edit, the caret in it', () => ({ editing: document.activeElement?.isContentEditable === true, focus: document.activeElement?.tagName }), undefined, { ok: (a) => a.editing });
  await answered(page, 'the edit starting');
}

const launch = () => playwright.chromium.launch({ executablePath: chrome, args: process.env.CI ? ['--no-sandbox'] : [] });
let browser = await launch();
const errors = [];
const scenarioPages = new Set();
async function open(srv, hash) {
  const page = watchRequests(await browser.newPage({ viewport: { width: 1280, height: 800 } }));
  scenarioPages.add(page);
  page.on('pageerror', (e) => errors.push(e.message));
  return ready(page, () => page.goto(srv.url + hash));   // Escape: a fresh browser opens on the editing tour
}
/** The same page, at another address: up as `open` leaves it. */
const reopen = (page, url) => ready(page, () => page.goto(url), { escape: false });
const MOD = 'ControlOrMeta';
/** The key that turns a drag's snapping off: ⌘ on a Mac, Control elsewhere. */
const NO_SNAP = process.platform === 'darwin' ? 'Meta' : 'Control';
// A file change either replaces the active slide or reloads the document.
async function undoAndWait(page) {
  await page.locator(ACTIVE).evaluate((slide) => { window.__slideBeforeUndo = slide; });
  const [response] = await Promise.all([
    page.waitForResponse((res) => res.request().method() === 'POST' && new URL(res.url()).pathname === '/deck/edit/undo', { timeout: 10000 }),
    page.keyboard.press(MOD + '+z'),
  ]);
  if (!response.ok()) throw new Error('Undo returned HTTP ' + response.status());
  await onPage(page, 'the slide redrawn by the undo', (selector) => {
    const active = document.querySelector(selector);
    return active && active !== window.__slideBeforeUndo;
  }, ACTIVE);
  await seen(page.locator('.eb-add'), { what: 'the editing bar back after the undo' });
}
// a row of the open element menu, by its label: Playwright waits for it to be there
async function menuRow(page, label) {
  await page.locator('.decklight-ctxmenu .cm-row', { hasText: label }).first().click();
}
/** Right-click at a point, and wait for the element menu to open. */
async function menuAt(page, x, y) {
  await page.mouse.click(x, y, { button: 'right' });
  await overlay(page, '.decklight-ctxmenu', 'the element menu');
}
async function chooseFile(page, click) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => { throw new Error('waited 5s for a file chooser to open'); }),
    click(),
  ]);
  await chooser.setFiles(path.join(dir, 'picture.png'));
  return true;
}

// Each scenario has a ceiling: one that runs past it fails by name, its pages
// closed so whatever it was waiting on gives up, and the next one runs. Alone
// on a quiet laptop the longest takes about 10s; 90s leaves room for a machine
// so busy (the rest of `npm run verify` and more beside it) that a whole run
// takes six times as long, and the three that do more (a bundle, an agent's
// runs, a recorded motion) get twice that. A browser that died is started
// again, so a crash fails the scenario it happened in, not every one after it.
const ONLY = process.env.E2E_ONLY?.split(',');   // while working on some: E2E_ONLY=bullets,link
/** A failure's first line and, for a Playwright timeout, the end of its call log: what the action was waiting on. */
function failure(e) {
  const [first, ...rest] = e.message.split('\n');
  const log = rest.map((l) => l.trim()).filter((l) => l.startsWith('- ')).slice(-2);
  return [first, ...log].join('\n       ');
}
async function scenario(name, fn, ceiling = 90_000) {
  if (ONLY && !ONLY.includes(name)) return;
  if (!browser.isConnected()) browser = await launch();
  const t0 = Date.now();
  let timer;
  const over = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`took longer than its ${ceiling / 1000}s ceiling`)), ceiling); });
  try { await Promise.race([fn(), over]); } catch (e) { check(name, 'ran to the end', false, failure(e)); } finally {
    clearTimeout(timer);
    for (const p of scenarioPages) await p.close().catch(() => { /* closed by the scenario already */ });
    scenarioPages.clear();
    if (process.env.E2E_TIMES) console.log(`  ${name.padEnd(12)} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
}

try {
  await scenario('editor load', async () => {
    const editorPath = '/decklight-edit.js';
    FIXTURES['delivery-write'] = FIXTURES.diagram;
    FIXTURES['delivery-view'] = FIXTURES.text;
    FIXTURES['delivery-file'] = FIXTURES.text;
    const isEditor = (url) => new URL(url).pathname === editorPath;
    const instrumentListeners = () => {
      const addListener = document.addEventListener;
      const addWindowListener = window.addEventListener;
      window.__editorClipboardListeners = [];
      window.__editorPointerListeners = [];
      const fromEditor = () => new Error().stack.includes('/decklight-edit.js?');
      window.addEventListener = function (event, ...args) {
        if (['pointercancel', 'pointermove', 'pointerup'].includes(event) && fromEditor()) window.__editorPointerListeners.push(event);
        return addWindowListener.call(this, event, ...args);
      };
      document.addEventListener = function (event, ...args) {
        if (['cut', 'copy', 'paste'].includes(event) && fromEditor()) window.__editorClipboardListeners.push(event);
        return addListener.call(this, event, ...args);
      };
    };
    const srv = await serve('delivery-write');
    const page = await browser.newPage();
    await page.addInitScript(instrumentListeners);
    page.on('pageerror', (error) => errors.push(error.message));
    const order = [];
    page.on('response', (res) => { if (new URL(res.url()).pathname === '/deck/ping') order.push('ping'); });
    page.on('request', (req) => { if (isEditor(req.url())) order.push('editor'); });
    await page.route('**/deck/ping', async (route) => {
      await seen(page.locator(ACTIVE), { what: 'the slide to show while ping is held' });
      check('editor load', 'presenter starts while ping is held', order.length === 0 && !await page.locator('.eb-add').count());
      await route.continue();
    });
    await page.goto(srv.url);
    await seen(page.locator('.eb-add'));
    check('editor load', 'the edit bar appears after the authenticated ping and editor request', order.join(',') === 'ping,editor', order);
    check('editor load', 'the editor registers clipboard and diagram listeners in write mode',
      await page.evaluate(() => window.__editorClipboardListeners.length >= 3 && window.__editorPointerListeners.length >= 3));
    await page.close();

    const noTrust = await serve('delivery-view', {}, ['--no-trust']);
    const viewer = await browser.newPage();
    viewer.on('pageerror', (error) => errors.push(error.message));
    const viewerScripts = [];
    viewer.on('request', (req) => { if (req.resourceType() === 'script') viewerScripts.push(new URL(req.url()).pathname); });
    await viewer.addInitScript(instrumentListeners);
    await viewer.goto(noTrust.url);
    await seen(viewer.locator(ACTIVE), { what: 'the no-trust page to show a slide' });
    await viewer.keyboard.press('Escape');
    await viewer.keyboard.press('ArrowRight');
    const refused = await viewer.request.get(new URL(editorPath, noTrust.url).href);
    check('editor load', 'no-trust does not request the editor and does not serve the asset',
      !viewerScripts.includes(editorPath) && refused.status() === 404, viewerScripts);
    check('editor load', 'no-trust has no editor clipboard listeners',
      await viewer.evaluate(() => window.__editorClipboardListeners.length === 0));
    check('editor load', 'no-trust has no window pointer listeners from diagram editing',
      await viewer.evaluate(() => window.__editorPointerListeners.length === 0));
    await viewer.close();

    const local = await serve('delivery-file');
    const base = new URL(local.url).origin;
    const js = readFileSync(path.join(root, 'dist', 'decklight.js'));
    writeFileSync(path.join(dir, 'delivery-presenter.js'), js);
    writeFileSync(local.file, local.read().replace('"theme": "aurora"',
      '"theme": "aurora", "edit": { "url": ' + JSON.stringify(base) + ' }')
      .replace('</head>', '<script src="delivery-presenter.js" data-decklight-runtime="js"></script></head>'));
    const fromDisk = await browser.newPage();
    fromDisk.on('pageerror', (error) => errors.push(error.message));
    const editorRequests = [];
    fromDisk.on('request', (req) => { if (isEditor(req.url())) editorRequests.push(req.url()); });
    await fromDisk.goto(pathToFileURL(local.file).href);
    await fromDisk.getByRole('button', { name: 'Open served deck' }).click();
    await seen(fromDisk.locator('.eb-add'));
    check('editor load', 'opening the served copy from disk loads the editor from the matching loopback server',
      editorRequests.length === 1 && new URL(editorRequests[0]).origin === base, editorRequests);
    await fromDisk.close();

    const bundled = path.join(dir, 'standalone.html');
    execFileSync(process.execPath, [path.join(root, 'cli/decklight.mjs'), 'bundle', path.join(root, 'demo/intro.html'), '-o', bundled], { stdio: 'pipe' });
    const offline = await browser.newPage({ offline: true });
    offline.on('pageerror', (error) => errors.push(error.message));
    const network = [];
    offline.on('request', (req) => { if (/^https?:/.test(req.url())) network.push(req.url()); });
    await offline.goto(pathToFileURL(bundled).href);
    await seen(offline.locator(ACTIVE), { what: 'the bundled demo to show a slide' });
    await offline.keyboard.press('ArrowRight');
    check('editor load', 'bundled demo presents offline with zero network requests', network.length === 0, network);
    await offline.close();
  }, 180_000);

  await scenario('writing', async () => {
    const srv = await serve('writing');
    const page = await open(srv, '#/1/0');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const heading = page.locator(`${ACTIVE} h2`);
    check('writing', 'the preview has characters and reads like the source', await heading.textContent() === 'Go now'
      && await heading.locator('.dl-write-letter').count() === 5);
    await heading.dblclick();
    const typing = await heading.evaluate((el) => el.isContentEditable && el.innerHTML === 'Go now');
    check('writing', 'write mode puts the whole plain sentence under the caret', typing);
    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.insertText('Go later');
    await page.keyboard.press('Enter');
    await onPage(page, 'the title to replay as "Go later", seven letters', () => {
      const h = document.querySelector('.decklight-stage > section.active h2');
      return { title: h?.textContent ?? null, letters: h?.querySelectorAll('.dl-write-letter').length ?? 0 };
    }, undefined, { ok: (t) => t.title === 'Go later' && t.letters === 7 });
    const saved = srv.read();
    check('writing', 'the effect replays and the saved title contains only plain text',
      /data-write="out"[^>]*>Go later<\/h2>/.test(saved) && !/class="[^"]*\bdl-write-(?:letter|source|visual)\b/.test(saved));
    const showsAllWriting = (sec) => sec.querySelector('h3')?.textContent === 'ABC'
      && [...sec.querySelectorAll('.dl-write-letter, .dl-write-out, [data-write-after]')]
        .every((el) => getComputedStyle(el).opacity === '1' && !el.getAnimations().length);
    await page.keyboard.press('o');
    check('writing', 'the overview thumbnail shows the completed text', await page.locator('.ov-clone').first().evaluate(showsAllWriting));
    await page.keyboard.press('Escape');
    const badge = page.locator('.sn-clip');
    check('writing', 'fitting titles have no clipped badge', await badge.count() === 0);
    await page.evaluate(() => document.querySelector('.decklight').__decklight.goto(3));
    await seen(badge);
    check('writing', 'the clipped badge names the overflowing heading', /a heading runs \d+px/.test(await badge.getAttribute('title')));
    await badge.click();
    const overflowRows = page.locator('.decklight-deckcheck .dc-row[data-rule="overflow"]');
    await seen(overflowRows.first());
    check('writing', 'Check deck lists only the title that is cut off', await overflowRows.count() === 1
      && await overflowRows.locator('.dc-where').textContent() === '3' && /a heading runs \d+px/.test(await overflowRows.textContent()));
    await page.close();

    const movie = await browser.newPage({ viewport: { width: 960, height: 600 }, reducedMotion: 'no-preference' });
    const frames = [];
    let firstFrame, writtenFrame;
    await captureMotion({ navigate: (url) => movie.goto(url), evaluate: (js) => movie.evaluate(js), screenshot: () => movie.screenshot() }, {
      url: srv.url + '?capture', slide: 1, to: 0, count: 15, fps: 10,
      frameAt: async (index, png) => {
        if (index === 0) firstFrame = png;
        if (index === 7) writtenFrame = png;
        frames.push(await movie.evaluate(() => {
          const select = (s) => document.querySelector(s);
          const opacity = (el) => Number(getComputedStyle(el).opacity);
          return {
            visible: [...document.querySelectorAll('h2 .dl-write-letter')].filter((l) => getComputedStyle(l).opacity === '1').length,
            fade: opacity(select('h2 .dl-write-visual')),
            letters: Array.from(document.querySelectorAll('h3 .dl-write-letter'), opacity),
            title: opacity(select('h3 .dl-write-visual')),
            legacy: opacity(select('p[data-write] .dl-write-letter')),
            follow: opacity(select('[data-write-after]')),
          };
        }));
      },
    });
    check('writing', 'the default reveals letters instantly and keeps its original fade-out timing',
      frames[0]?.visible === 1 && frames[2]?.visible === 2 && frames[4]?.visible === 4
      && frames[7]?.visible === 7 && frames[9]?.fade === 1 && frames[10]?.fade === 0 && !firstFrame.equals(writtenFrame),
      JSON.stringify(frames));
    check('writing', 'Exact frames show the 200ms wait and overlapping ease-out fades',
      frames[1]?.letters.join() === '0,0,0' && frames[2]?.letters.join() === '0,0,0'
      && frames[3]?.letters[0] > 0.25 && frames[3].letters[0] < 1
      && frames[4]?.letters[0] > 0.5 && frames[4].letters[0] < 1
      && frames[4].letters[1] === frames[3].letters[0] && frames[4].letters[2] === 0,
      JSON.stringify(frames.slice(1, 5)));
    check('writing', 'the delayed title holds for 200ms after its last letter and eases out',
      frames[7]?.letters[2] < 1 && frames[8]?.letters[2] === 1 && frames[10]?.title === 1
      && frames[11]?.title > 0.75 && frames[11].title < 1 && frames[12]?.title === 0.5 && frames[14]?.title === 0,
      JSON.stringify(frames.slice(7)));
    check('writing', 'the follower waits for the writer with the inherited legacy delay and fade-in',
      frames[2]?.legacy === 0 && frames[3]?.legacy === 0 && frames[8]?.legacy === 0.5
      && frames[12]?.follow === 0 && frames[13]?.follow === 1,
      JSON.stringify(frames));
    await movie.goto(srv.url + '?capture=live#/2/0');
    const slot = await movie.locator(`${ACTIVE} h2`).evaluate((el) => ({
      text: el.textContent, visibleTree: el.querySelector('.dl-write-visual')?.getAttribute('aria-hidden'),
      accent: [...el.querySelectorAll('.dl-write-letter')].some((c) => c.getAttribute('data-dl-write-glyph') === 'é'),
      plain: !el.parentElement.querySelector('[data-write="off"] .dl-write-letter'),
    }));
    check('writing', 'a template default is inherited, opt-out works, and a grapheme stays whole', slot.text === 'Café noir'
      && slot.visibleTree === 'true' && slot.accent && slot.plain, JSON.stringify(slot));
    await movie.goto(srv.url + '?capture#/1/0');
    check('writing', 'a still shows both titles as plain text', await movie.locator(ACTIVE).evaluate((sec) =>
      sec.querySelector('h2').innerHTML === 'Go later' && sec.querySelector('h3').innerHTML === 'ABC'
      && [...sec.querySelectorAll('h2, h3')].every((el) => getComputedStyle(el).opacity === '1')));
    await movie.emulateMedia({ reducedMotion: 'reduce' });
    await movie.goto(srv.url + '?capture=live#/1/0');
    check('writing', 'reduced motion shows letters, titles and followers immediately',
      await movie.locator(ACTIVE).evaluate(showsAllWriting));
    await movie.close();
  }, 180_000);

  const text = await serve('text');
  const diagram = await serve('diagram');

  // 1 · a bullet session: a new point by Enter, one moved by Control-Shift-↓,
  //     the author's <b> kept, one write, one undo
  await scenario('bullets', async () => {
    await reset(text);
    const page = await open(text, '#/1/3');
    const original = text.read();
    const before = text.saves(/element content saved/g);
    await page.locator(`${ACTIVE} > ul > li`).first().dblclick(); await typing(page);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Queues decouple.');
    await page.keyboard.press('Control+Shift+ArrowDown');
    check('bullets', 'nothing written while typing', text.read() === original);
    await writes(text, page, () => page.keyboard.press(`${MOD}+Enter`), 'the bullet session kept');
    const s = section(text.read(), 1);
    const points = [...s.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
    check('bullets', 'the new point, moved one place down', points.length === 4 && points[2] === 'Queues decouple.', points);
    check('bullets', 'the author\'s <b> survives', points.filter((p) => p.startsWith('<b>')).length === 3, points);
    check('bullets', 'no browser furniture in the file', !/<br>|&nbsp;|<div|style=|contenteditable|dl-editing/.test(s));
    check('bullets', 'one write for the session', text.saves(/element content saved/g) - before === 1);
    await undoAndWait(page);
    check('bullets', 'one undo takes it back', text.read() === original);
    await page.close();
  });

  // 2 · a link with ⌘K / Ctrl+K on words of the title
  await scenario('link', async () => {
    await reset(text);
    const page = await open(text, '#/1/0');
    const h2 = page.locator(`${ACTIVE} > h2`);
    await h2.dblclick(); await typing(page);
    await page.evaluate((sel) => {
      const t = document.querySelector(sel).firstChild;
      const r = document.createRange(); r.setStart(t, 8); r.setEnd(t, 13);   // "queue"
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    }, `${ACTIVE} > h2`);
    await page.keyboard.press(`${MOD}+k`);
    await overlay(page, '.dl-link', 'the link box');
    await page.keyboard.type('example.com/queues');
    await page.keyboard.press('Enter');
    await seen(page.locator('.dl-link'), { state: 'detached' });
    await writes(text, page, () => page.keyboard.press('Enter'), 'the linked title kept');
    const title = (section(text.read(), 1).match(/<h2>[\s\S]*?<\/h2>/) ?? [''])[0];
    check('link', 'the title carries the link, the rest as it was', title === '<h2>Why the <a href="https://example.com/queues">queue</a></h2>', title);
    await page.close();
  });

  // 3 · Add ▾: a table typed across cells with Tab, a chart's number typed in
  //     the Data tab, a picture resized by a corner
  await scenario('add', async () => {
    await reset(text);
    const page = await open(text, '#/2/0');
    // Add ▾ › a kind: placed, and whatever it writes at once landed
    const add = (label, placed) => writes(text, page, async () => {
      await page.keyboard.press('Escape');
      await page.click('.eb-add');
      await menuRow(page, new RegExp(`^${label}$`));
      await placed();
    }, `${label} placed`, { maybe: true });
    await add('Table', () => typing(page));
    await page.keyboard.type('Name');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Score');
    await writes(text, page, () => page.keyboard.press(`${MOD}+Enter`), 'the table typed');
    check('add', 'a table typed with Tab: each cell replaced', /<th>Name<\/th><th>Score<\/th>/.test(section(text.read(), 2)),
      (section(text.read(), 2).match(/<thead>[\s\S]*?<\/thead>/) ?? [''])[0]);
    await add('Chart', () => seen(page.locator(`${ACTIVE} .chart svg rect`).first()));
    await page.keyboard.press('Escape');
    await page.click(`${ACTIVE} .chart`);
    await page.keyboard.press('i');
    await overlay(page, '.decklight-inspector', 'the inspector');
    await page.locator('.ins-tab', { hasText: /^Data$/ }).click();
    const bars = () => page.locator(`${ACTIVE} .chart svg rect`).evaluateAll((rs) => rs.map((r) => r.getAttribute('height')).join());
    const was = await bars();
    await page.locator('.dg-num').first().fill('9');
    const redrawn = await until('the chart to redraw as its number is typed', bars, { ok: (b) => b !== was, soft: true });
    check('add', 'the chart redraws as its number is typed', redrawn !== was, redrawn);
    await writes(text, page, () => page.keyboard.press('Tab'), 'the chart\'s number');
    check('add', 'the chart\'s JSON has the number', /"data": \[9, 5, 2\]/.test(section(text.read(), 2)));
    await page.keyboard.press('i');
    await page.keyboard.press('Escape');
    await page.click('.eb-add');
    let chose = false;
    await writes(text, page, async () => { chose = await chooseFile(page, () => menuRow(page, /^Picture$/)); }, 'the picture placed');
    check('add', 'Picture opens a file chooser', chose);
    await reopen(page, text.url + '#/2/0');
    await page.locator(`${ACTIVE} img`).first().click();
    const handle = page.locator('.dl-pic-handle.dl-pic-se');
    await seen(handle);
    const se = await handle.boundingBox();
    await page.mouse.move(se.x + se.width / 2, se.y + se.height / 2); await page.mouse.down();
    await page.mouse.move(se.x + 80, se.y + 80, { steps: 8 });
    await writes(text, page, () => page.mouse.up(), 'the picture resized');
    check('add', 'a resized picture has a width', /<img[^>]* width="\d+"/.test(section(text.read(), 2)), (section(text.read(), 2).match(/<img[^>]*>/) ?? ['no img'])[0]);
    await page.close();
  });

  // 4 · a background picture, then a bullet edited on that slide: the edit
  //     lands on the bullet clicked, not the element after it
  await scenario('background', async () => {
    await reset(text);
    const page = await open(text, '#/1/0');
    const box = await page.locator(ACTIVE).boundingBox();
    await menuAt(page, box.x + 20, box.y + box.height - 20);
    await menuRow(page, /^Slide ▸$/);
    let chose = false;
    await writes(text, page, async () => { chose = await chooseFile(page, () => menuRow(page, /^Background picture/)); }, 'the background picture');
    check('background', 'written on the slide', chose && /^[^>]*data-background-image="assets\/picture[^"]*"/.test(section(text.read(), 1)), section(text.read(), 1).slice(0, 120));
    check('background', 'drawn without a reload', await onPage(page, 'the background drawn', (sel) => document.querySelectorAll(sel).length, `${ACTIVE} > .slide-bg`, { ok: (n) => n === 1, soft: true }) === 1);
    await reopen(page, text.url + '#/1/3');
    const before = section(text.read(), 1);
    await page.locator(`${ACTIVE} > ul > li`).nth(1).dblclick(); await typing(page);
    await page.keyboard.press('End'); await page.keyboard.type(' Always.');
    await writes(text, page, () => page.keyboard.press(`${MOD}+Enter`), 'the bullet kept');
    const after = section(text.read(), 1);
    check('background', 'the second bullet, and nothing else', after === before.replace('Absorbed, not dropped.', 'Absorbed, not dropped. Always.'),
      (after.match(/<ul[\s\S]*?<\/ul>/) ?? [''])[0]);
    await page.close();
  });

  // 5 · a selected element moved by Control-Shift-↑
  await scenario('move', async () => {
    await reset(text);
    const page = await open(text, '#/1/3');
    await page.click(`${ACTIVE} > ul`, { position: { x: 4, y: 4 } });
    await seen(page.locator(`${ACTIVE} > ul.dl-selected`));
    await writes(text, page, () => page.keyboard.press('Control+Shift+ArrowUp'), 'the list moved');
    check('move', 'the list moved above the title', /^[^>]*>\s*<ul/.test(section(text.read(), 1)), section(text.read(), 1).slice(0, 120));
    await page.close();
  });

  // 6 · agents (PRESENTING_EDITING, agents): a stub `claude` and a stub
  //     `gemini`, in a folder `decklight <git url>` would have cloned. The
  //     first ask asks about the folder; each agent runs in its narrow mode,
  //     with none of the server's keys but its own; switching agents is the
  //     card's own step, and a request naming the other is refused; an
  //     agent review, its quick fix (held for review) and a commit subject
  //     all go through the agent the card shows.
  await scenario('agents', async () => {
    const at = path.join(dir, 'agents');
    const bin = path.join(at, 'bin');
    execFileSync('git', ['init', '-q', at]);
    for (const [k, v] of [['user.email', 'e2e@example.invalid'], ['user.name', 'e2e'], ['commit.gpgsign', 'false']]) execFileSync('git', ['-C', at, 'config', k, v]);
    execFileSync(process.execPath, ['-e', `require('fs').mkdirSync(${JSON.stringify(bin)}, { recursive: true })`]);
    const deckFile = path.join(at, 'agents.html');
    writeFileSync(deckFile, FIXTURES.outside);
    writeFileSync(path.join(at, '.gitignore'), 'bin/\nhome/\nagent-calls.jsonl\n');
    execFileSync('git', ['-C', at, 'add', '-A']);
    execFileSync('git', ['-C', at, 'commit', '-q', '-m', 'start']);
    const stub = (name) => `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const argv = process.argv.slice(2);
const prompt = argv.find((a) => a.length > 60) ?? '';
appendFileSync('agent-calls.jsonl', JSON.stringify({ name: ${JSON.stringify(name)}, argv: argv.filter((a) => a !== prompt), env: Object.keys(process.env), prompt }) + '\\n');
if (prompt.startsWith('Edit the Decklight deck file')) {
  const html = readFileSync('agents.html', 'utf8');
  writeFileSync('agents.html', html.replace(/<h2>Beta[^<]*<\\/h2>/, '<h2>Beta, by ${name}</h2>'));
  console.log('retitled Beta');
} else if (prompt.includes('Answer with JSON and nothing else')) {
  console.log(JSON.stringify([{ slide: 1, rule: 'topic-title', message: 'The title names a topic.', fix: 'Say what the slide shows.' }]));
} else console.log('deck: retitle the second slide');
`;
    writeFakeBin(bin, 'claude', stub('claude'));
    writeFakeBin(bin, 'gemini', stub('gemini'));
    const calls = () => { try { return readFileSync(path.join(at, 'agent-calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
    const port = await nextFreePort(nextPort);
    nextPort = port + 1;
    const log = [];
    const child = spawn(process.execPath, [path.join(root, 'cli', 'edit.mjs'), 'agents.html', '--port', String(port), '--git', '--cloned'], {
      cwd: at, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, DECKLIGHT_HOME: path.join(at, 'home'), DECKLIGHT_NO_UPDATE_CHECK: '1',
        ELEVENLABS_API_KEY: 'e2e-voice-key', GH_TOKEN: 'e2e-gh', NPM_TOKEN: 'e2e-npm', GEMINI_API_KEY: 'e2e-gemini' },
    });
    servers.push(child);
    child.stdout.on('data', (b) => log.push(String(b)));
    child.stderr.on('data', (b) => log.push(String(b)));
    await answers(port, 'the agents server', log);
    // what `writes` and `rewrite` read of a server
    const srv = { file: deckFile, read: () => readFileSync(deckFile, 'utf8'), heard: () => heard(log) };
    const page = await open({ url: `http://127.0.0.1:${port}/agents.html` }, '#/2/0');
    // the page's own requests, with the token the page carries
    const call = (ep, body) => page.evaluate(async ([ep, body]) => {
      const token = document.querySelector('meta[name="decklight-token"]')?.content;
      const r = await fetch(ep, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', 'x-decklight-token': token }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, j: await r.json().catch(() => ({})) };
    }, [ep, body]);
    const ping = async () => (await call('/deck/ping')).j;
    const asks = async () => (await ping()).agentAsks?.length ?? 0;
    // the run asked after `n` asks has finished: the server's ping, null if it never did
    const settled = async (n) => {
      const done = (p) => !p?.agentBusy && (p?.agentAsks?.length ?? 0) > n && p.agentAsks.at(-1).state === 'done';
      const p = await until('the agent\'s run to finish', ping, { ok: done, timeout: 15000, soft: true });
      return done(p) ? p : null;
    };
    const askInCard = async (words) => {
      await page.locator('.decklight-agent textarea').fill(words);
      await page.locator('.decklight-agent textarea').press(`${MOD}+Enter`);
    };
    // A question before the run (the folder, Decklight's skill), answered by
    // its row; false when the run went ahead without asking it
    const pickIfAsked = async (row, n) => {
      const r = page.locator('.decklight-choice .narr-row', { hasText: row });
      const state = await until(`"${row}" offered, or the run under way`, async () => {
        if (await r.count()) return 'asked';
        const p = await ping();
        return p.agentBusy || (p.agentAsks?.length ?? 0) > n ? 'running' : null;
      });
      if (state !== 'asked') return false;
      await r.first().click();
      await seen(r.first(), { state: 'detached' });
      return true;
    };

    // Ask an agent, with Claude: the folder question first, then the run
    await page.keyboard.press('a');
    await overlay(page, '.decklight-agent textarea', 'the agent card');
    check('agents', 'the card says what Claude may do', /Claude Code edits files in this folder and runs only decklight commands/.test(await page.locator('.decklight-agent .agent-perm').innerText()));
    const n1 = await asks();
    await askInCard('retitle the second slide');
    check('agents', 'the first run in a cloned folder asks', await pickIfAsked('Yes, I trust this folder', n1));
    await pickIfAsked('Not now', n1);   // Decklight's skill offer, if it comes
    // an ask is held for review by default (#907): the edit is the candidate, the file as it was
    const p1 = await settled(n1);
    check('agents', 'Claude\'s edit is held for review', p1?.agentAsks?.at(-1)?.ok === true && !!p1?.candidate && /<h2>Beta<\/h2>/.test(readFileSync(deckFile, 'utf8')), p1?.agentAsks?.at(-1));
    const c1 = calls().at(-1);
    check('agents', 'Claude runs in its narrow mode', c1?.name === 'claude' && c1.argv.includes('acceptEdits') && !c1.argv.some((a) => /bypass|skip-permissions/.test(a)), c1?.argv);
    check('agents', 'with none of the server\'s keys', c1 && !['ELEVENLABS_API_KEY', 'GH_TOKEN', 'NPM_TOKEN', 'GEMINI_API_KEY'].some((k) => c1.env.includes(k)), c1?.env);
    // a commit subject, asked of Claude: something uncommitted for it to describe
    await rewrite(srv, () => writeFileSync(deckFile, srv.read().replace('<h2>Gamma</h2>', '<h2>Gamma, by hand</h2>')), 'Gamma retitled by hand');
    const said = await call('/deck/edit/commit/subject', {});
    check('agents', 'Claude writes a commit subject', said.j.ok === true && /retitle/.test(said.j.subject ?? '') && calls().at(-1)?.name === 'claude', said.j);

    // one other agent: the card's own switch makes it the saved one, then it runs
    await reopen(page, `http://127.0.0.1:${port}/agents.html#/2/0`);
    await page.keyboard.press('Escape');
    // the card a reload finds open is open again by the time the bar is (editmode.js)
    if (!(await page.locator('.decklight-agent textarea').count())) await page.keyboard.press('a');
    await page.locator('.decklight-agent select').selectOption('gemini');
    await seen(page.locator('.decklight-agent .agent-perm', { hasText: 'Gemini CLI' }));
    check('agents', 'the card says what Gemini may do, and offers the opt-in', /Gemini CLI edits files in this folder; runs no commands/.test(await page.locator('.decklight-agent .agent-perm').innerText())
      && await page.locator('.decklight-agent .agent-perm-wide').isVisible());
    const n2 = await asks();
    await askInCard('retitle the second slide');
    await pickIfAsked('Not now', n2);
    const p2 = await settled(n2);
    const c2 = calls().at(-1);
    check('agents', 'Gemini\'s edit is held for review', p2?.agentAsks?.at(-1)?.agent === 'gemini' && p2?.agentAsks?.at(-1)?.ok === true && !!p2?.candidate, p2?.agentAsks?.at(-1));
    check('agents', 'Gemini runs in auto_edit, never yolo', c2?.name === 'gemini' && c2.argv.includes('auto_edit') && !c2.argv.includes('yolo'), c2?.argv);
    check('agents', 'Gemini gets its own key and no other', c2 && c2.env.includes('GEMINI_API_KEY') && !['ELEVENLABS_API_KEY', 'GH_TOKEN', 'NPM_TOKEN'].some((k) => c2.env.includes(k)), c2?.env);
    check('agents', 'a request naming the other agent is refused', (await call('/deck/edit/agent', { prompt: 'x', agent: 'claude' })).status === 403);

    // the agent review, its quick fix held for review, and a commit subject: all Gemini's
    const reviewed = await call('/deck/edit/review', {});
    check('agents', 'the agent review starts', reviewed.j.ok === true && reviewed.j.agent === 'gemini', reviewed.j);
    const findings = await until('the review\'s findings', async () => (await call('/deck/edit/review')).j.findings ?? [],
      { ok: (f) => f.length > 0, timeout: 12000, soft: true });
    check('agents', 'the review finds what the agent said', findings.length === 1 && findings[0].rule === 'topic-title', findings);
    check('agents', 'its fix prompt carries the finding fenced', /<<<BEGIN REVIEW FINDING>>>/.test(findings[0]?.prompt ?? ''));
    if (findings[0]) {
      const n3 = await asks();
      const fixed = await call('/deck/edit/agent', { prompt: findings[0].prompt, slide: findings[0].slide, message: 'review: fix', review: true, rule: 'topic-title' });
      check('agents', 'the quick fix runs', fixed.j.ok === true && fixed.j.agent === 'gemini', fixed.j);
      const p = await settled(n3);
      check('agents', 'and is held for review', !!p?.candidate, p?.agentAsks?.at(-1));
    }
    // something uncommitted for the subject to describe
    await rewrite(srv, () => writeFileSync(deckFile, srv.read().replace('<h2>Alpha</h2>', '<h2>Alpha, by hand</h2>')), 'Alpha retitled by hand');
    const subject = await call('/deck/edit/commit/subject', {});
    check('agents', 'a commit subject is written by the agent', subject.j.ok === true && typeof subject.j.subject === 'string' && /retitle/.test(subject.j.subject), subject.j);
    check('agents', 'every question went to Gemini, read-only', calls().slice(3).every((c) => c.name === 'gemini'), calls().map((c) => c.name));
    await page.close();
  }, 180_000);

  // 6 · a connector drawn from a box's dot; the box moved, the wire following
  //     in the same write; one undo for both; Route ▸ Elbow
  await scenario('diagram', async () => {
    await reset(diagram);
    const page = await open(diagram, '#/1/0');
    const rects = page.locator(`${ACTIVE} svg rect`);
    const a = await rects.nth(0).boundingBox();
    const b = await rects.nth(1).boundingBox();
    await page.mouse.click(a.x + 24, a.y + 24);
    await seen(page.locator('.dl-wire-dot').nth(3));
    const dots = await page.locator('.dl-wire-dot').evaluateAll((ds) => ds.map((d) => { const r = d.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
    check('diagram', 'a selected box shows four connection dots', dots.length === 4, dots.length);
    const from = dots.sort((p, q) => q.x - p.x)[0];
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(b.x + 24, b.y + 24, { steps: 12 });
    await writes(diagram, page, () => page.mouse.up(), 'the wire drawn');
    const wire = () => (diagram.read().match(/<(line|path|polyline)\b[^>]*data-from[^>]*>/) ?? [''])[0];
    check('diagram', 'both boxes named, a wire joining them', (diagram.read().match(/data-node="/g) ?? []).length === 2 && /data-to="/.test(wire()), wire());
    const joined = wire();
    const moves = diagram.saves(/diagram moved/g);
    await page.keyboard.press('Escape');
    await seen(page.locator('.dl-wire-dot').first(), { state: 'detached' });
    await page.mouse.click(b.x + 24, b.y + 24);
    await seen(page.locator('.dl-wire-dot').nth(3));   // selected: its dots up
    await page.mouse.move(b.x + 24, b.y + 24); await page.mouse.down();
    await page.mouse.move(b.x + 24, b.y + 24 + 120, { steps: 12 });
    await page.keyboard.down(NO_SNAP);   // the guides would snap the drop: the move is exact without them
    await writes(diagram, page, async () => { await page.mouse.up(); await page.keyboard.up(NO_SNAP); }, 'the box moved');
    check('diagram', 'the wire followed the box', wire() !== joined && /data-from/.test(wire()), wire());
    check('diagram', 'one write for the box and its wire', diagram.saves(/diagram moved/g) - moves === 1);
    await page.keyboard.press('Escape');
    await undoAndWait(page);
    check('diagram', 'one undo puts both back', wire() === joined, wire());
    // ?decklight-test: the travel check below reads the runtime's driver (src/core/runtime.js)
    await reopen(page, diagram.url + '?decklight-test#/1/0');
    await page.keyboard.press('Escape');
    // a right-click on the wire, then Wire ▸ and a row of it: one write
    const wireMenu = async (at) => {
      await page.keyboard.press('Escape');
      await menuAt(page, at.x, at.y);
      await menuRow(page, /^Wire ▸$/);
    };
    const pick = (row, what) => writes(diagram, page, () => menuRow(page, row), what);
    const w = await page.locator(`${ACTIVE} svg [data-from]`).boundingBox();
    await menuAt(page, w.x + w.width / 2, w.y + w.height / 2);
    await menuRow(page, /^Wire ▸$/);
    await seen(page.locator('.decklight-ctxmenu .cm-head').first());
    const heads = await page.locator('.decklight-ctxmenu .cm-head').allTextContents();
    check('diagram', 'Wire ▸ is one submenu: Route, Arrows and Line as headed groups', heads.join() === 'Route,Arrows,Line', heads);
    await pick(/Elbow$/, 'Wire ▸ Elbow');
    check('diagram', 'Wire ▸ Elbow writes an elbow', /data-route="elbow"/.test(wire()), wire());
    // Line ▸ Dashed: the dashes inline in its style, and they survive the next re-route (SVG_DIAGRAMS)
    const midpoint = () => page.locator(`${ACTIVE} svg [data-from]`).evaluate((p) => {
      const q = p.getPointAtLength(p.getTotalLength() / 2); const m = p.getScreenCTM();
      return { x: m.a * q.x + m.c * q.y + m.e, y: m.b * q.x + m.d * q.y + m.f };
    });
    await page.keyboard.press('Escape');
    const mid = await midpoint();
    await wireMenu(mid);
    await pick(/^Dashed$/, 'Wire ▸ Line ▸ Dashed');
    check('diagram', 'Wire ▸ Line ▸ Dashed writes its dashes inline', /style="[^"]*stroke-dasharray: 6 4/.test(wire()), wire());
    await wireMenu(mid);
    await pick(/^Curved$/, 'Wire ▸ Curved');
    check('diagram', 'a dashed wire stays dashed when its route changes', /data-route="curve"/.test(wire()) && /stroke-dasharray: 6 4/.test(wire()), wire());
    // Wire ▸ Send a token along it (BUILD_ENTRANCES, travel): the wire named, a step that sends a token
    // along it written last in its svg; the slide steps to its click and the token is on its way
    await page.keyboard.press('Escape');
    await wireMenu(await midpoint());
    await pick(/^Send a token along it$/, 'Wire ▸ Send a token along it');
    const named = (wire().match(/data-wire="([^"]+)"/) ?? [])[1];
    check('diagram', 'Send a token along it: the wire named, a travel step naming it in its svg', !!named
      && new RegExp(`<g data-build="travel" data-along-wire="${named}"></g>\\s*</svg>`).test(section(diagram.read(), 1)), section(diagram.read(), 1).slice(-300));
    const travelling = () => {
      const d = document.querySelector('.decklight').__decklight;
      const g = document.querySelector('.decklight-stage > section.active g[data-build="travel"]');
      const travel = window.Decklight.__runtime(d.root).travel;
      return { step: d.state.step, steps: d._records[d.state.slide - 1].groups.length, tok: !!(g && travel.tokenOf(g)) };
    };
    const shown = await onPage(page, 'the slide stepped to the token\'s click, its token drawn', travelling, undefined,
      { ok: (s) => s.step === 1 && s.steps === 1 && s.tok, soft: true });
    check('diagram', '… on a click of its own, the slide stepped to it, its token drawn', shown.step === 1 && shown.steps === 1 && shown.tok, JSON.stringify(shown));
    // the whole diagram duplicated from its canvas by ⌘D: a second diagram, its node names its own
    await reopen(page, diagram.url + '#/1/0');
    await page.keyboard.press('Escape');
    const svgBox = await page.locator(`${ACTIVE} svg`).boundingBox();
    await page.mouse.click(svgBox.x + svgBox.width / 2, svgBox.y + svgBox.height - 12);
    await seen(page.locator(`${ACTIVE} > svg.dl-selected`));
    const before = diagram.read();
    await writes(diagram, page, () => page.keyboard.press(`${MOD}+d`), 'the diagram duplicated');
    const names = (diagram.read().match(/data-node="([^"]+)"/g) ?? []);
    check('diagram', '⌘D on the canvas: a second diagram after it, its names its own',
      (section(diagram.read(), 1).match(/<svg\b/g) ?? []).length === 2 && new Set(names).size === names.length && names.length === 4, names);
    const copy = await onPage(page, 'the copy drawn after the diagram and selected', (sel) => {
      const svgs = document.querySelectorAll(sel + ' > svg');
      return { svgs: svgs.length, selected: svgs[1]?.classList.contains('dl-selected') ?? false };
    }, ACTIVE, { ok: (c) => c.svgs === 2 && c.selected, soft: true });
    check('diagram', 'shown in place, the copy selected', copy.svgs === 2 && copy.selected, copy);
    await page.keyboard.press('Escape');
    await undoAndWait(page);
    check('diagram', 'one undo takes the copy back', diagram.read() === before);
    await page.close();
  });

  // 7 · the element menu: the same short list on a paragraph as on anything,
  //     a table's rows behind one Table ▸; Duplicate and ⌘D one write each
  await scenario('menus', async () => {
    await reset(text);
    const page = await open(text, '#/1/3');
    const labels = () => page.locator('.decklight-ctxmenu .cm-row').evaluateAll((rs) => rs.map((r) => r.firstChild?.textContent ?? ''));
    const box = await page.locator(`${ACTIVE} > ul`).boundingBox();
    await menuAt(page, box.x + 6, box.y + 6);
    const rows = (await labels()).filter((t) => t !== 'Writing tools…');
    check('menus', 'the top level on a list', JSON.stringify(rows) === JSON.stringify(['Inspect', 'Colors…', 'Type…', 'Copy style', 'Paste style', 'Build: fade-up ▸', 'Animate ▸', 'Move up', 'Move down', 'Duplicate', 'Copy', 'Cut', 'Paste', 'Remove', 'Edit content (HTML)', 'Open in your editor', 'Turn into ▸', 'Slide ▸']), rows);
    const original = text.read();
    await writes(text, page, () => menuRow(page, /^Duplicate/), 'Duplicate');
    const lists = section(text.read(), 1).match(/<ul data-build="fade-up">[\s\S]*?<\/ul>/g) ?? [];
    check('menus', 'Duplicate: the list copied right after itself', lists.length === 2 && lists[0] === lists[1]
      && /<\/ul>\n {6}<ul data-build="fade-up">/.test(section(text.read(), 1)), section(text.read(), 1).slice(0, 400));
    check('menus', 'one write', text.saves(/element duplicated/g) === 1);
    await undoAndWait(page);
    check('menus', 'one undo takes it back', text.read() === original);
    // ⌘D on the selected title, shown at once, nothing reloaded
    await reopen(page, text.url + '#/1/3');
    await page.keyboard.press('Escape');
    await page.locator(`${ACTIVE} > h2`).click();
    await seen(page.locator(`${ACTIVE} > h2.dl-selected`));
    const marker = await page.evaluate(() => { window.__noReload = true; return true; });
    await writes(text, page, () => page.keyboard.press(`${MOD}+d`), '⌘D on the title');
    check('menus', '⌘D on the title: two titles in the file and on the page, no reload',
      (section(text.read(), 1).match(/<h2>Why the queue<\/h2>/g) ?? []).length === 2
      && await page.locator(`${ACTIVE} > h2`).count() === 2 && marker && await page.evaluate(() => window.__noReload === true));
    await page.close();
  });

  // 8 · a picture's menu: one Picture ▸; a caption typed is ONE write, and Esc writes nothing
  await scenario('caption', async () => {
    const picture = await serve('picture');
    const page = await open(picture, '#/1/0');
    const original = picture.read();
    const img = page.locator(`${ACTIVE} > img`);
    const menuOn = async () => { const b = await img.boundingBox(); await menuAt(page, b.x + 10, b.y + 10); };
    await menuOn();
    const top = await page.locator('.decklight-ctxmenu .cm-row').evaluateAll((rs) => rs.map((r) => r.firstChild?.textContent ?? ''));
    check('caption', 'the picture\'s rows behind one Picture ▸, just above Slide ▸', top.at(-2) === 'Picture ▸' && !top.includes('Add caption'), top);
    await menuRow(page, /^Picture ▸$/);
    await seen(page.locator('.decklight-ctxmenu .cm-row', { hasText: 'Replace…' }));
    const sub = await page.locator('.decklight-ctxmenu .cm-row').allTextContents();
    // then how it sits in its frame: Fit and Corners, the ones it has ticked
    check('caption', 'Picture ▸: Replace…, Add caption, Use as slide background, Reset size, then Fit and Corners',
      sub.join('|') === '← back|Replace…|Add caption|Use as slide background|Reset size|✓ Whole picture|Fill a 16:9 frame|Fill a 4:3 frame|Fill a 3:2 frame|Fill a square frame|✓ Square|Rounded|More rounded|Circle', sub);
    await menuRow(page, /^Add caption$/); await typing(page);
    check('caption', 'the caption is in edit at once, nothing written', await page.locator(`${ACTIVE} figure > figcaption[contenteditable]`).count() === 1 && picture.read() === original);
    await page.keyboard.press('Escape');
    await seen(page.locator(`${ACTIVE} > img`));
    await answered(page, 'Esc on the caption');
    check('caption', 'Esc writes nothing and puts the picture back', picture.read() === original && await page.locator(`${ACTIVE} > img`).count() === 1);
    await menuOn();
    await menuRow(page, /^Picture ▸$/);
    await menuRow(page, /^Add caption$/); await typing(page);
    await page.keyboard.type('Queue depth');
    await writes(picture, page, () => page.keyboard.press('Enter'), 'the caption typed');
    check('caption', 'one write: the figure and the words typed', /<figure>\n {8}<img src="picture.png" alt="the queue" width="200">\n {8}<figcaption>Queue depth<\/figcaption>\n {6}<\/figure>/.test(picture.read())
      && picture.saves(/picture changed/g) === 1, section(picture.read(), 1));
    await undoAndWait(page);
    check('caption', 'one undo takes the caption back', picture.read() === original);
    for (const [name, stem] of [['Capture d’écran.png', 'capture-d-cran'], ['スクリーンショット.png', 'image']]) {
      // A drop reloads the document. The next one must wait for the editing tools on that page.
      await seen(page.locator('.eb-add'));
      await page.locator(ACTIVE).evaluate((slide, { name, bytes }) => {
        const payload = new DataTransfer();
        payload.items.add(new File([Uint8Array.from(bytes)], name, { type: 'image/png' }));
        slide.dispatchEvent(new DragEvent('drop', { dataTransfer: payload, bubbles: true, cancelable: true }));
      }, { name, bytes: [...PNG] });
      const srcs = await onPage(page, `${name} on the slide`, (active) => [...(document.querySelector(active)?.querySelectorAll('img') ?? [])].map((img) => img.getAttribute('src')),
        ACTIVE, { ok: (l) => Array.isArray(l) && l.some((src) => src?.startsWith('assets/' + stem)), soft: true });
      check('unicode', name + ' landed as a deck asset and appeared on the slide', Array.isArray(srcs) && srcs.some((src) => src?.startsWith('assets/' + stem)), srcs);
    }
    await page.close();
  });

  // 9 · New slide offers the same kinds from every door: the palette, the overview's N
  await scenario('newslide', async () => {
    await reset(text);
    const page = await open(text, '#/1/0');
    const kindsSel = '.decklight-ctxmenu .cm-list[aria-label="New slide"] .cm-row';
    const kinds = () => page.locator(kindsSel).allTextContents();
    await page.keyboard.press('/');
    await overlay(page, '.decklight-palette', 'the palette');
    await page.keyboard.type('new slide');
    await seen(page.locator('.decklight-palette .pal-row.narr-sel', { hasText: /New slide/ }));
    await page.keyboard.press('Enter');
    await overlay(page, kindsSel, 'the New slide kinds');
    const listed = await kinds();
    check('newslide', 'the palette\'s New slide… opens the kinds, Title and bullets ready',
      listed[0] === 'Title and bullets' && listed.length === 6 && await page.locator('.decklight-ctxmenu .cm-row.cm-selected').textContent() === 'Title and bullets', listed);
    await writes(text, page, () => page.keyboard.press('Enter'), 'Title and bullets added');
    check('newslide', '⏎ adds Title and bullets after this slide', (text.read().match(/<section\b/g) ?? []).length === 3 && /<li>/.test(section(text.read(), 2)), section(text.read(), 2).slice(0, 200));
    await page.keyboard.press('Escape');   // its title was in edit
    await page.keyboard.press('o');
    await overlay(page, '.decklight-overview-grid', 'the overview');
    await page.keyboard.press('n');
    await overlay(page, kindsSel, 'the overview\'s New slide kinds');
    check('newslide', 'the overview\'s N opens the same kinds', (await kinds()).length === 6);
    await page.keyboard.press('ArrowDown');
    await writes(text, page, () => page.keyboard.press('Enter'), 'a kind picked in the overview');
    check('newslide', 'a pick adds that kind, the overview still up', (text.read().match(/<section\b/g) ?? []).length === 4
      && await page.locator('.decklight-overview-grid').count() === 1 && await page.locator('.decklight-stage [contenteditable="true"]').count() === 0);
    await page.close();
  });

  // 10 · ⌘K while typing with no words selected: neither a link box nor the palette
  await scenario('linkchord', async () => {
    await reset(text);
    const page = await open(text, '#/1/0');
    await page.locator(`${ACTIVE} > h2`).dblclick(); await typing(page);
    await page.keyboard.press('End');
    await page.keyboard.press(`${MOD}+k`);
    await seen(page.locator('.decklight-toast', { hasText: 'select words to link' }));
    const said = await page.locator('.decklight-toast').allTextContents();
    check('linkchord', 'no link box, no palette, and it says what to do', await page.locator('.dl-link').count() === 0
      && await page.locator('.decklight-palette').count() === 0 && said.some((t) => t === 'select words to link'), said);
    await page.keyboard.press('Escape');
    await onPage(page, 'the title out of edit', () => document.activeElement?.isContentEditable !== true);
    await page.keyboard.press(`${MOD}+k`);
    const hint = await overlay(page, '.decklight-palette .pal-hint', 'the palette\'s hint');
    check('linkchord', 'not typing, ⌘K is the palette, its hint saying both', /links the selected words/.test(await hint.first().textContent()));
    await page.close();
  });

  // 11 · the file changed from outside (an editor, git): one slide's markup is
  //      swapped in place and the author taken to it; a slide put in above
  //      reloads, and a locked page lands on the same content, not the number
  await scenario('outside', async () => {
    const srv = await serve('outside');
    const page = await open(srv, '#/1/0');
    await page.evaluate(() => { window.__marker = 'kept'; });
    await rewrite(srv, () => writeFileSync(srv.file, FIXTURES.outside.replace('<h2>Gamma</h2>', '<h2>Gamma, edited</h2>')), 'Gamma retitled outside');
    const title = await onPage(page, 'the edited slide swapped in, and shown', (sel) => document.querySelector(sel + ' > h2')?.textContent ?? null, ACTIVE,
      { ok: (t) => t === 'Gamma, edited', soft: true });
    check('outside', 'one slide changed: no reload, the page kept', await page.evaluate(() => window.__marker) === 'kept');
    check('outside', 'swapped in place, and the author is on it', title === 'Gamma, edited', title);
    const hash = await onPage(page, 'the hash to follow', () => location.hash, undefined, { ok: (h) => /^#\/3\//.test(h), soft: true });
    check('outside', 'the hash follows', /^#\/3\//.test(hash), hash);
    check('outside', 'the server says which slide and what', /slide 3 changed: the title · in place/.test(srv.log()), srv.log().slice(-400));
    // a presenter: the deck locked, on Beta; a slide is put in above it
    const at = () => page.evaluate(() => { const d = document.querySelector('.decklight').__decklight; return `${d.state.slide}/${d.state.step}`; });
    await page.keyboard.press('Home');
    await until('the first slide', at, { ok: (h) => h === '1/0' });
    await page.keyboard.press('ArrowRight');
    await until('the second slide', at, { ok: (h) => h === '2/0' });
    await page.evaluate(() => fetch('/deck/edit/lock', { method: 'POST', headers: { 'content-type': 'application/json', 'x-decklight-token': document.querySelector('meta[name="decklight-token"]').content }, body: JSON.stringify({ locked: true }) }));
    // the page follows the lock on the stream, and says so (editmode-lock.js)
    await seen(page.locator('.decklight-toast', { hasText: 'deck locked' }));
    const streams = page.streams();
    await rewrite(srv, () => writeFileSync(srv.file, srv.read().replace('    <section>\n      <h2>Beta</h2>', '    <section>\n      <h2>Inserted</h2>\n    </section>\n    <section>\n      <h2>Beta</h2>')), 'a slide put in above');
    await onPage(page, 'the page to load again', () => !window.__marker && document.readyState === 'complete' && !!document.querySelector('.decklight-stage > section.active'), undefined, { timeout: LOAD });
    await until('the reloaded page\'s event stream to answer', () => page.streams() > streams, { timeout: LOAD });
    const landed = await onPage(page, 'the page to land on Beta', (sel) => document.querySelector(sel + ' > h2')?.textContent ?? null, ACTIVE, { ok: (t) => t === 'Beta', soft: true });
    check('outside', 'a slide put in above reloads', await page.evaluate(() => window.__marker) === undefined);
    check('outside', 'and a locked page lands on the same content', landed === 'Beta' && /^#\/3\//.test(await page.evaluate(() => location.hash)), `${landed} ${await page.evaluate(() => location.hash)}`);
    check('outside', 'the server says a slide was added', /reload × \d+ — slide 2 added/.test(srv.log()), srv.log().slice(-400));
    const withSlides = srv.read();
    // each reload must have its stream up before the next write, or the page never hears it
    const emptied = page.streams();
    await rewrite(srv, () => writeFileSync(srv.file, withSlides.replace(/<section\b[^>]*>[\s\S]*?<\/section>/g, '')), 'every slide removed');
    await seen(page.locator('.decklight-empty'), { timeout: LOAD, what: 'the empty state, every slide gone' });
    await until('the empty page\'s event stream to answer', () => page.streams() > emptied, { timeout: LOAD });
    check('outside', 'removing every slide reloads into the empty state', await page.locator(ACTIVE).count() === 0);
    await rewrite(srv, () => writeFileSync(srv.file, withSlides), 'the slides put back');
    await seen(page.locator(ACTIVE), { timeout: LOAD, what: 'a slide again, the slides put back' });
    check('outside', 'restoring the slides reloads out of the empty state', await page.locator('.decklight-empty').count() === 0);
    await page.evaluate(() => fetch('/deck/edit/lock', { method: 'POST', headers: { 'content-type': 'application/json', 'x-decklight-token': document.querySelector('meta[name="decklight-token"]').content }, body: JSON.stringify({ locked: false }) }));
    await page.close();
  });

  // 12 · Open in your editor: the page asks which editor and lists a command
  //      of your own without offering it (one is set at the terminal); set
  //      there, a script that writes down what it was given, the element and
  //      the slide open at their lines in the deck file
  await scenario('editor', async () => {
    if (process.platform === 'win32') return;   // the recorder is a shebang script
    const recorder = path.join(dir, 'record-editor.mjs');
    const said = path.join(dir, 'editor-args.json');
    writeFileSync(recorder, `#!${process.execPath}\nimport { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(said)}, JSON.stringify(process.argv.slice(2)));\n`);
    chmodSync(recorder, 0o755);
    const ed = await serve('text', { XDG_CONFIG_HOME: path.join(dir, 'config'), VISUAL: '', EDITOR: '' });
    await reset(ed);
    const page = await open(ed, '#/1/3');
    const asked = [];
    page.on('dialog', (d) => { asked.push(d.message()); d.dismiss(); });
    const recorded = async () => {
      await until('the editor command to run', () => existsSync(said), { timeout: 5000, soft: true });
      try { const args = JSON.parse(readFileSync(said, 'utf8')); rmSync(said); return args; } catch { return null; }
    };
    // the list, by the element menu (a right-click on a point is the list's)
    const li = await page.locator(`${ACTIVE} > ul > li`).nth(1).boundingBox();
    await menuAt(page, li.x + li.width - 3, li.y + li.height / 2);
    await menuRow(page, /^Open in your editor$/);
    await overlay(page, '.decklight-choice .narr-row-label', 'the editor question');
    const rows = await page.locator('.decklight-choice .narr-row-label').allTextContents();
    check('editor', 'first use asks which editor, a command of your own among them', rows.some((r) => r.startsWith('A command of your own')), rows);
    await page.locator('.decklight-choice .narr-row', { hasText: 'A command of your own' }).click();
    await answered(page, 'a command of your own picked');
    check('editor', 'a command of your own is not offered on the page', asked.length === 0
      && !existsSync(path.join(dir, 'config', 'decklight', 'editor.json')), asked);
    await page.keyboard.press('Escape');
    await seen(page.locator('.decklight-choice'), { state: 'detached' });
    // set where decklight runs, then the element menu again
    execFileSync(process.execPath, [path.join(root, 'cli/decklight.mjs'), 'config', 'editor', `"${recorder}" {file} {line} {column}`],
      { env: { ...process.env, XDG_CONFIG_HOME: path.join(dir, 'config') }, stdio: 'ignore' });
    await menuAt(page, li.x + li.width - 3, li.y + li.height / 2);
    await menuRow(page, /^Open in your editor$/);
    const lines = ed.read().split('\n');
    const line = (re) => lines.findIndex((l) => re.test(l)) + 1;
    let args = await recorded();
    const ulLine = line(/<ul data-build/);
    check('editor', 'the element opens at its own line and column, in the deck file',
      args?.[0] === path.join(dir, 'text.html') && args?.[1] === String(ulLine) && args?.[2] === String(lines[ulLine - 1].indexOf('<ul') + 1), [args, ulLine]);
    check('editor', 'the choice is remembered beside the voice settings',
      existsSync(path.join(dir, 'config', 'decklight', 'editor.json')));
    // the palette's row: the slide's <section>, no question this time
    await page.keyboard.press('Escape');
    await page.keyboard.press('/');
    await overlay(page, '.decklight-palette', 'the palette');
    await page.keyboard.type('open this slide in your editor');
    await seen(page.locator('.decklight-palette .pal-row.narr-sel', { hasText: /in your editor/i }));
    await page.keyboard.press('Enter');
    args = await recorded();
    check('editor', 'the palette opens the slide at its <section>, without asking again',
      asked.length === 0 && args?.[1] === String(line(/<section>/)) && args?.[2] === String(lines[line(/<section>/) - 1].indexOf('<section') + 1), args);
    check('editor', 'nothing written to the deck', ed.read() === FIXTURES.text);
    await page.close();
  });

  // 13 · the Builds tab's ties (#1187): a table's body rows and a list's points
  //      are rows of their own, named by their first words; one dropped onto
  //      another, or Build ▸'s Arrive with the one before, shares a key and
  //      renumbers the rest, in one write that one undo takes back; On its own
  //      click puts the file back as it was
  await scenario('ties', async () => {
    const ties = await serve('ties');
    await reset(ties);
    const page = await open(ties, '#/1/0');
    const original = ties.read();
    const saves = () => ties.saves(/build order saved/g);
    const rows = () => page.locator('.decklight-inspector .bl-row');
    const labels = () => rows().evaluateAll((rs) => rs.map((r) => [...r.querySelectorAll('.bl-label')].map((l) => l.textContent).join('+')));
    const keys = (re, n = 1) => [...(section(ties.read(), n).match(re) ?? [''])[0].matchAll(/<(?:tr|li)(?: data-build-order="(\d+)")?>/g)].map((m) => m[1] ?? '-').join(' ');
    const buildsTab = async () => {
      await page.locator('.ins-tab[data-tab="builds"]').click();
      await seen(rows().first());
    };
    await page.keyboard.press('i');
    await overlay(page, '.decklight-inspector', 'the inspector');
    await buildsTab();
    check('ties', 'each body row a row of the tab, named by its first words', JSON.stringify(await labels())
      === JSON.stringify(['Tools fail Retry budget', 'Models guess Schema checks', 'Loops repeat Step limit', 'Costs grow Token cap']), await labels());
    const was = saves();
    const first = await rows().nth(0).boundingBox();
    await writes(ties, page, () => rows().nth(1).dragTo(rows().nth(0), { targetPosition: { x: first.width / 2, y: first.height / 2 } }), 'a row dropped onto the first');
    check('ties', 'dropped onto the first: one key on both, the rest renumbered', keys(/<tbody>[\s\S]*?<\/tbody>/) === '1 1 2 3', keys(/<tbody>[\s\S]*?<\/tbody>/));
    check('ties', 'one write', saves() - was === 1, saves() - was);
    check('ties', 'nothing else in the file changed', ties.read().replace(/ data-build-order="\d+"/g, '') === original);
    const followed = await until('the rows and the beats to follow', async () => ({ n: await rows().count(), labels: await labels(), beat: await rows().nth(2).locator('.bl-beat').textContent().catch(() => '') }),
      { ok: (r) => r.n === 3 && /Loops\./.test(r.beat) && /Tools fail Retry budget\+Models guess/.test(r.labels[0]), soft: true });
    check('ties', 'the rows and the beats follow: three clicks, the second beat on the third row',
      followed.n === 3 && /Loops\./.test(followed.beat) && /Tools fail Retry budget\+Models guess/.test(followed.labels[0]), followed);
    // the deck as printed counts each slide's [click]s against its clicks (what check reads): the tie is one click
    const print = await browser.newPage();
    scenarioPages.add(print);
    await print.goto(`${ties.url}?print`);
    const stamp = await onPage(print, 'the printed slide stamped with its clicks', () => document.querySelector('section')?.getAttribute('data-click-mismatch') ?? null, undefined, { soft: true });
    await print.close();
    await undoAndWait(page);
    check('ties', 'one undo takes it back', ties.read() === original);
    // Build ▸ on a cell of the second row: Arrive with the one before, then On its own click
    const menuOn = async (cell) => {
      const box = await page.locator(`${ACTIVE} td`, { hasText: cell }).boundingBox();
      await menuAt(page, box.x + box.width / 2, box.y + box.height / 2);
      await menuRow(page, /^Build/);
    };
    await reopen(page, ties.url + '#/1/4');
    await menuOn('Models guess');
    await writes(ties, page, () => menuRow(page, /^Arrive with the one before$/), 'Arrive with the one before');
    check('ties', 'Build ▸ Arrive with the one before ties the row to the one above', keys(/<tbody>[\s\S]*?<\/tbody>/) === '1 1 2 3', keys(/<tbody>[\s\S]*?<\/tbody>/));
    await reopen(page, ties.url + '#/1/3');
    await menuOn('Models guess');
    await writes(ties, page, () => menuRow(page, /^On its own click$/), 'On its own click');
    check('ties', 'On its own click puts the file back as it was', ties.read() === original, keys(/<tbody>[\s\S]*?<\/tbody>/));
    check('ties', 'the runtime counted the tie as one click against the four beats', stamp === '4 3', stamp);
    // a list's points, the same way
    await reopen(page, ties.url + '#/2/0');
    // the inspector a reload finds open is open again by the time the bar is (editmode.js)
    if (!(await page.locator('.decklight-inspector').count())) await page.keyboard.press('i');
    await overlay(page, '.decklight-inspector', 'the inspector');
    await buildsTab();
    const points = await until('the list\'s points as rows', labels, { ok: (l) => l.length === 3, soft: true });
    check('ties', 'each point a row of its own', JSON.stringify(points) === JSON.stringify(['Alpha one', 'Beta two', 'Gamma three']), points);
    const second = await rows().nth(1).boundingBox();
    await writes(ties, page, () => rows().nth(2).dragTo(rows().nth(1), { targetPosition: { x: second.width / 2, y: second.height / 2 } }), 'a point dropped onto the second');
    check('ties', 'the third point dropped onto the second: one key on both', keys(/<ul[\s\S]*?<\/ul>/, 2) === '1 2 2', keys(/<ul[\s\S]*?<\/ul>/, 2));
    await page.close();
  });

  // 12 · a conversation (DECK_ANATOMY): Add ▾ › Conversation places the
  //      starter, its first turn typed in place; a tool's turn, coloured as
  //      code, typed as its words; Turn ▸ changes a turn's speaker and kind,
  //      adds one after and removes one, each one write that one undo takes back
  await scenario('turns', async () => {
    await reset(text);
    const page = await open(text, '#/2/0');
    const original = text.read();
    await writes(text, page, async () => {
      await page.click('.eb-add');
      await menuRow(page, /^Conversation$/);
      await typing(page);
    }, 'the conversation placed', { maybe: true });
    await page.keyboard.type('Where is my order 4417?');
    await writes(text, page, () => page.keyboard.press(`${MOD}+Enter`), 'the first turn typed');
    const talk = () => (section(text.read(), 2).match(/<div class="conversation"[\s\S]*?<\/div>/) ?? [''])[0];
    const turns = () => [...talk().matchAll(/<p ([^>]*)>([\s\S]*?)<\/p>/g)].map((m) => `${m[1]} | ${m[2]}`);
    check('turns', 'Add places the conversation, its first turn typed over the placeholder',
      /^<div class="conversation" data-build(="")?>/.test(talk()) && turns()[0] === 'data-role="user" | Where is my order 4417?' && turns().length === 4, talk().slice(0, 160));
    // a tool's answer is coloured as code on the page, and typed as its words
    await page.keyboard.press('Escape');
    const tool = page.locator(`${ACTIVE} .conversation > [data-role="tool"]`);
    const coloured = () => onPage(page, 'the tool\'s turn coloured as code', () => document.querySelectorAll('.decklight-stage > section.active .conversation > [data-role="tool"] [class^="hljs-"]').length,
      undefined, { ok: (n) => n > 0, soft: true });
    check('turns', 'a tool\'s JSON is coloured as code on the page', await coloured() > 0);
    await tool.dblclick(); await typing(page);
    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.type('{ "status": "delayed" }');
    await writes(text, page, () => page.keyboard.press(`${MOD}+Enter`), 'the tool\'s turn typed');
    check('turns', 'typed as its words: the file has them, never the colouring', turns()[2] === 'data-role="tool" data-name="look_up" | { "status": "delayed" }' && !/hljs|turn-code/.test(text.read()), turns()[2]);
    check('turns', 'and coloured again once written', await coloured() > 0);
    // Turn ▸ on the last turn: a thought, said by the planner; one added after it; one removed
    const turnMenu = async (n) => {
      await page.keyboard.press('Escape');
      const box = await page.locator(`${ACTIVE} .conversation > p`).nth(n).boundingBox();
      await menuAt(page, box.x + box.width / 2, box.y + box.height / 2);
      await menuRow(page, /^Turn ▸$/);
      await seen(page.locator('.decklight-ctxmenu .cm-row', { hasText: 'Remove this turn' }));
    };
    const pick = (row, what) => writes(text, page, () => menuRow(page, row), what);
    const before = text.read();
    const writes_ = () => text.saves(/conversation turn: /g);
    const was = writes_();
    await turnMenu(3);
    const offered = await page.locator('.decklight-ctxmenu .cm-row').allTextContents();
    check('turns', 'Turn ▸ offers who speaks, the kinds, add and remove, its own ticked',
      ['✓ agent', 'user', 'tool', 'system', '✓ Speech', 'Thought', 'Tool call', 'Add a turn after', 'Remove this turn'].every((l) => offered.includes(l)), offered);
    await pick(/^Thought$/, 'Turn ▸ Thought');
    check('turns', 'a kind: data-kind on that turn', turns()[3] === 'data-role="agent" data-kind="thought" | The agent\'s answer', turns()[3]);
    await turnMenu(3);
    await pick(/^system$/, 'Turn ▸ system');
    check('turns', 'a speaker: data-role on that turn', turns()[3].startsWith('data-role="system" data-kind="thought"'), turns()[3]);
    await turnMenu(0);
    await pick(/^Add a turn after$/, 'Turn ▸ Add a turn after');
    check('turns', 'a turn added after: the agent answers the user', turns().length === 5 && turns()[1] === 'data-role="agent" | New turn', turns());
    await turnMenu(1);
    await pick(/^Remove this turn$/, 'Turn ▸ Remove this turn');
    check('turns', 'a turn removed', turns().length === 4 && !turns().some((t) => /New turn/.test(t)), turns());
    check('turns', 'one write each', writes_() - was === 4, writes_() - was);
    for (let i = 0; i < 4; i++) { await page.keyboard.press('Escape'); await undoAndWait(page); }
    check('turns', 'one undo each takes them back', text.read() === before);
    for (let i = 0; i < 3; i++) await undoAndWait(page);
    check('turns', 'and the two typings and the conversation itself', text.read() === original);
    await page.close();
  });

  // 13 · a forecast from the Data tab (CHARTS): the now rule picked and worded,
  //      a threshold typed, the line dashed from a label, a band series added,
  //      a row renamed carrying what named it; each one write, one undo each
  await scenario('forecast', async () => {
    const fc = await serve('forecast');
    const page = await open(fc, '#/1/0');
    const original = fc.read();
    const json = () => JSON.parse((fc.read().match(/<script type="application\/json">([\s\S]*?)<\/script>/) ?? ['', '{}'])[1]);
    const writes_ = () => fc.saves(/element content saved/g);
    const drawn = (sel) => onPage(page, `${sel} drawn`, (s) => document.querySelectorAll(s).length, `${ACTIVE} .chart ${sel}`, { ok: (n) => n > 0, soft: true });
    await page.click(`${ACTIVE} .chart`);
    await page.keyboard.press('i');
    await overlay(page, '.decklight-inspector', 'the inspector');
    await page.locator('.ins-tab', { hasText: /^Data$/ }).click();
    await seen(page.locator('.dg-select[data-key="now"]'));
    const was = writes_();
    await writes(fc, page, () => page.selectOption('.dg-select[data-key="now"]', { label: 'Wed' }), 'now picked');
    check('forecast', 'now picked: "now" names the label', json().now === 'Wed', JSON.stringify(json().now));
    check('forecast', 'and drawn', await drawn('.chart-now') === 1);
    await page.locator('.dg-now-label').fill('today');
    await writes(fc, page, () => page.keyboard.press('Enter'), 'the now rule worded');
    check('forecast', 'its words: { at, label }', JSON.stringify(json().now) === '{"at":"Wed","label":"today"}', JSON.stringify(json().now));
    await page.locator('.dg-threshold-y').fill('6.5');
    // leaving the y for its words writes the y
    await writes(fc, page, () => page.locator('.dg-threshold-label').fill('capacity'), 'the threshold\'s y', { maybe: true });
    await writes(fc, page, () => page.keyboard.press('Enter'), 'the threshold typed');
    check('forecast', 'a threshold typed: its y and its words', JSON.stringify(json().threshold) === '{"y":6.5,"label":"capacity"}', JSON.stringify(json().threshold));
    await writes(fc, page, () => page.selectOption('.dg-select[data-key="dash-0"]', { label: 'Wed' }), 'the line dashed');
    check('forecast', 'the line dashed from a label', json().series[0].dashFrom === 'Wed' && await drawn('.chart-dashed') > 0);
    await writes(fc, page, () => page.locator('.dg-add-band-series').click(), 'a band series added');
    check('forecast', 'a band series added, a copy of the line to widen', JSON.stringify(json().series[1]) === '{"name":"range","type":"band","band":{"low":[3,4,6,7],"high":[3,4,6,7]}}', JSON.stringify(json().series[1]));
    const label = page.locator('.dg-label[data-row="2"]');
    await label.fill('Wednesday');
    await writes(fc, page, () => label.press('Enter'), 'a row renamed');
    check('forecast', 'a row renamed carries the now and the dash', json().now.at === 'Wednesday' && json().series[0].dashFrom === 'Wednesday', JSON.stringify(json()));
    const n = writes_() - was;
    check('forecast', 'one write each: now, its words, the y, its words, the dash, the band series, the label', n === 7, n);
    for (let i = 0; i < n; i++) {
      await page.evaluate(() => document.activeElement?.blur());
      await undoAndWait(page);
    }
    check('forecast', 'one undo each takes them all back', fc.read() === original, fc.read().match(/<script type="application\/json">([\s\S]*?)<\/script>/)?.[1]);
    await page.close();
  });

  // 14 · the layout picker (PRESENTING_EDITING): one cell per layout the ring
  //      offers, a preview that writes nothing, Escape that puts the slide
  //      back, ⏎ that writes once, one undo
  await scenario('layout', async () => {
    await reset(text);
    const page = await open(text, '#/1/3');
    const original = text.read();
    const saves = () => text.saves(/layout saved/g);
    const was = saves();
    const ring = await page.evaluate(() => document.querySelector('.decklight').__decklight.layoutRing(1));
    const picker = async () => { await page.click('.eb-layout'); await overlay(page, '.decklight-layout-picker .dl-lp-cell', 'the layout picker'); };
    const focused = (name) => seen(page.locator(`.dl-lp-cell.dl-lp-focus[aria-label="layout ${name}"]`));
    const gone = (sel) => seen(page.locator(sel).first(), { state: 'detached' });
    await picker();
    const cells = await page.locator('.decklight-layout-picker .dl-lp-cell').count();
    check('layout', 'one cell per layout the slide can take', cells === ring.length && cells > 1, `${cells} cells, ring ${ring}`);
    check('layout', 'no More layouts without a design system', await page.locator('.dl-lp-more').count() === 0);
    check('layout', 'the current one is marked', await page.locator('.dl-lp-cell[aria-selected="true"]').getAttribute('aria-label') === 'layout auto, current');
    await page.keyboard.press('ArrowRight');
    const preview = `.decklight-stage > section.dl-layout-preview[data-layout="${ring[1]}"]`;
    await overlay(page, preview, `the slide previewing layout ${ring[1]}`);
    check('layout', 'the slide previews the focused layout', await page.locator(preview).count() === 1);
    check('layout', 'a preview writes nothing', text.read() === original && saves() === was);
    await page.keyboard.press('Escape');
    await gone('.decklight-layout-picker, .dl-layout-preview, .dl-layout-previewed');
    check('layout', 'Escape closes and puts the slide back', await page.locator('.decklight-layout-picker, .dl-layout-preview, .dl-layout-previewed').count() === 0);
    // the large preview (#1241): space opens it, the arrows walk it, space or Esc goes back to the row
    await picker();
    await page.keyboard.press('ArrowRight');
    await focused(ring[1]);
    await page.keyboard.press(' ');
    const look = page.locator('.decklight-layout-look');
    const lookName = () => look.locator('.dl-ll-name').textContent().catch(() => '');
    const named = (name) => until(`the large preview to show ${name}`, lookName, { ok: (t) => t.endsWith(name), soft: true });
    await overlay(page, '.decklight-layout-look .dl-ll-slide section', 'the large preview');
    check('layout', 'space opens the large preview of the focused tile', await look.count() === 1 && (await named(ring[1])).endsWith(ring[1]), await lookName());
    const box = await look.locator('.dl-ll-slide').boundingBox();
    check('layout', 'as large as the window allows, at the deck\'s ratio', !!box && box.width > 900 && Math.abs(box.width / box.height - 16 / 9) < 0.02, JSON.stringify(box));
    check('layout', 'the slide is drawn in it', await look.locator('.dl-ll-slide section').count() === 1);
    await page.keyboard.press('ArrowRight');
    const next = ring[2 % ring.length];
    check('layout', '→ shows the next tile, and the row follows', (await named(next)).endsWith(next)
      && (await page.locator('.dl-lp-cell.dl-lp-focus').getAttribute('aria-label')) === `layout ${next}`, await lookName());
    await page.keyboard.press('ArrowLeft');
    await named(ring[1]);
    await page.keyboard.press(' ');
    await gone('.decklight-layout-look');
    check('layout', 'space goes back to the row, on the same tile', await look.count() === 0 && await page.locator('.decklight-layout-picker').count() === 1
      && (await page.locator('.dl-lp-cell.dl-lp-focus').getAttribute('aria-label')) === `layout ${ring[1]}`);
    check('layout', 'the hint names it', /space: larger preview/.test(await page.locator('.dl-lp-foot').textContent()));
    await page.keyboard.press(' ');
    await overlay(page, '.decklight-layout-look', 'the large preview');
    await page.keyboard.press('Escape');
    await gone('.decklight-layout-look');
    check('layout', 'Esc closes the preview, and the picker stays', await look.count() === 0 && await page.locator('.decklight-layout-picker').count() === 1);
    await page.keyboard.press('Escape');
    await gone('.decklight-layout-picker');
    check('layout', 'a second Esc closes the picker', await page.locator('.decklight-layout-picker').count() === 0);
    check('layout', 'the large preview writes nothing', text.read() === original && saves() === was);
    await picker();
    await page.keyboard.press('ArrowRight');
    await focused(ring[1]);
    await writes(text, page, () => page.keyboard.press('Enter'), 'the layout chosen');
    check('layout', '⏎ writes the layout into the file', new RegExp(`<section data-layout="${ring[1]}">`).test(text.read()), (text.read().match(/<section[^>]*>/) ?? [''])[0]);
    check('layout', 'one write', saves() - was === 1, saves() - was);
    const barSays = await until('the bar to name the layout', () => page.locator('.eb-layout .eb-label').textContent(), { ok: (t) => t === `Layout · ${ring[1]}`, soft: true });
    check('layout', 'the bar names it', barSays === `Layout · ${ring[1]}`, barSays);
    await undoAndWait(page);
    check('layout', 'one undo takes it back', text.read() === original);
    // ⏎ in the large preview chooses, as on the tile: one write, one undo
    const before = saves();
    await picker();
    await page.keyboard.press('ArrowRight');
    await focused(ring[1]);
    await page.keyboard.press(' ');
    await overlay(page, '.decklight-layout-look', 'the large preview');
    await writes(text, page, () => page.keyboard.press('Enter'), 'the layout chosen in the large preview');
    check('layout', '⏎ in the large preview writes that layout, once', new RegExp(`<section data-layout="${ring[1]}">`).test(text.read()) && saves() - before === 1, saves() - before);
    await gone('.decklight-layout-look, .decklight-layout-picker');
    check('layout', 'and closes it', await page.locator('.decklight-layout-look, .decklight-layout-picker').count() === 0);
    await undoAndWait(page);
    check('layout', 'one undo takes that back too', text.read() === original);
    await page.close();
  });

  // Many tabs of one deck (#1240): one browser profile shares six sockets per
  // origin, and every tab used to pin one to /deck/events. Seven tabs share
  // one stream, so an editor read from the last still gets an answer, and a
  // change to the file still reaches the first.
  await scenario('tabs', async () => {
    const srv = await serve('outside');
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const pages = [];
    try {
      for (let i = 0; i < 7; i++) {
        const page = await ctx.newPage();
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(srv.url + '#/1/0', { timeout: 15000 });
        await seen(page.locator(ACTIVE), { timeout: 15000, what: `tab ${i + 1}'s slide to show` });
        pages.push(page);
      }
      // every tab up with its editing bar: each has asked the server what it asks on load
      for (const page of pages) await seen(page.locator('.eb-add'), { timeout: 15000 });
      const last = pages[6];
      const read = await last.evaluate(async () => {
        const t0 = performance.now();
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 6000);
        try {
          const token = document.querySelector('meta[name="decklight-token"]').content;
          const r = await fetch('/deck/edit/element/source?slide=1&index=0', {
            headers: { 'x-decklight-token': token }, signal: ctl.signal,
          });
          return { status: r.status, ms: Math.round(performance.now() - t0) };
        } catch (e) { return { error: String(e), ms: Math.round(performance.now() - t0) }; } finally { clearTimeout(timer); }
      });
      check('tabs', 'seven tabs open, and an editor read from the last answers', read.status === 200, JSON.stringify(read));
      await pages[0].evaluate(() => { window.__marker = 'kept'; });
      writeFileSync(path.join(dir, 'outside.html'), FIXTURES.outside.replace('<h2>Alpha</h2>', '<h2>Alpha, edited</h2>'));
      const heading = await onPage(pages[0], 'the first tab to show the change', (sel) => document.querySelector(sel)?.textContent ?? '', ACTIVE,
        { ok: (t) => /Alpha, edited/.test(t), timeout: 6000, soft: true });
      check('tabs', 'the first tab still hears the file change', /Alpha, edited/.test(heading), heading);
    } finally {
      await ctx.close().catch(() => {});
    }
  });
} finally {
  await browser.close().catch(() => {});
  // Wait for the servers to be gone before removing the folder they run in:
  // `kill()` only asks, and Windows refuses (EPERM) to remove a folder a live
  // process still has as its working directory, which threw from here and lost
  // every result above.
  await Promise.all(servers.map((s) => new Promise((done) => {
    if (s.exitCode !== null || s.signalCode !== null) return done();
    s.once('exit', done);
    s.kill();
  })));
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

for (const e of errors) { bad++; results.push(`FAIL page error  ${e.split('\n')[0]}`); }
console.log(results.join('\n'));
console.log(`\nedit-e2e: ${bad ? `FAILED (${bad})` : 'PASS'}`);
process.exit(bad ? 1 : 0);
