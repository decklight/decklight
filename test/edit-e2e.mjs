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
  let up = false;
  for (let i = 0; i < 150 && !up; i++) {
    try { up = (await fetch(`http://127.0.0.1:${port}/deck/ping`)).ok; } catch { /* not yet */ }
    if (!up) await new Promise((r) => setTimeout(r, 100));
  }
  if (!up) throw new Error(`the edit server for ${name} never answered on ${port}:\n${log.join('').slice(-1500)}`);
  return {
    url, file,
    read: () => readFileSync(file, 'utf8'),
    reset: () => writeFileSync(file, FIXTURES[name]),
    log: () => log.join(''),
    saves: (re) => (log.join('').match(re) ?? []).length,
  };
}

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

const browser = await playwright.chromium.launch({ executablePath: chrome, args: process.env.CI ? ['--no-sandbox'] : [] });
const errors = [];
async function open(srv, hash) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(srv.url + hash);
  await page.waitForSelector(ACTIVE);
  await page.locator('.eb-add').waitFor();
  await wait(1200);
  await page.keyboard.press('Escape');   // a fresh browser opens on the editing tour
  await wait(250);
  return page;
}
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
  await page.waitForFunction((selector) => {
    const active = document.querySelector(selector);
    return active && active !== window.__slideBeforeUndo;
  }, ACTIVE, { timeout: 10000 });
  await page.waitForSelector('.eb-add');
}
async function menuRow(page, label) {
  await page.locator('.decklight-ctxmenu .cm-row', { hasText: label }).first().click();
  await wait(350);
}
async function chooseFile(page, click) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null), click()]);
  if (chooser) await chooser.setFiles(path.join(dir, 'picture.png'));
  return !!chooser;
}

async function scenario(name, fn) {
  try { await fn(); } catch (e) { check(name, 'ran to the end', false, e.message.split('\n')[0]); }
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
      await page.waitForSelector(ACTIVE);
      check('editor load', 'presenter starts while ping is held', order.length === 0 && !await page.locator('.eb-add').count());
      await route.continue();
    });
    await page.goto(srv.url);
    await page.locator('.eb-add').waitFor();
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
    await viewer.waitForSelector(ACTIVE);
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
    await fromDisk.locator('.eb-add').waitFor();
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
    await offline.waitForSelector(ACTIVE);
    await offline.keyboard.press('ArrowRight');
    check('editor load', 'bundled demo presents offline with zero network requests', network.length === 0, network);
    await offline.close();
  });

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
    await page.waitForFunction(() => {
      const h = document.querySelector('.decklight-stage > section.active h2');
      return h?.textContent === 'Go later' && h.querySelectorAll('.dl-write-letter').length === 7;
    });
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
    await badge.waitFor();
    check('writing', 'the clipped badge names the overflowing heading', /a heading runs \d+px/.test(await badge.getAttribute('title')));
    await badge.click();
    const overflowRows = page.locator('.decklight-deckcheck .dc-row[data-rule="overflow"]');
    await overflowRows.first().waitFor();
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
  });

  const text = await serve('text');
  const diagram = await serve('diagram');

  // 1 · a bullet session: a new point by Enter, one moved by Control-Shift-↓,
  //     the author's <b> kept, one write, one undo
  await scenario('bullets', async () => {
    text.reset(); await wait(400);
    const page = await open(text, '#/1/3');
    const original = text.read();
    const before = text.saves(/element content saved/g);
    await page.locator(`${ACTIVE} > ul > li`).first().dblclick(); await wait(500);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Queues decouple.');
    await page.keyboard.press('Control+Shift+ArrowDown'); await wait(250);
    check('bullets', 'nothing written while typing', text.read() === original);
    await page.keyboard.press(`${MOD}+Enter`); await wait(1500);
    const s = section(text.read(), 1);
    const points = [...s.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
    check('bullets', 'the new point, moved one place down', points.length === 4 && points[2] === 'Queues decouple.', points);
    check('bullets', 'the author\'s <b> survives', points.filter((p) => p.startsWith('<b>')).length === 3, points);
    check('bullets', 'no browser furniture in the file', !/<br>|&nbsp;|<div|style=|contenteditable|dl-editing/.test(s));
    check('bullets', 'one write for the session', text.saves(/element content saved/g) - before === 1);
    await page.keyboard.press(`${MOD}+z`); await wait(1500);
    check('bullets', 'one undo takes it back', text.read() === original);
    await page.close();
  });

  // 2 · a link with ⌘K / Ctrl+K on words of the title
  await scenario('link', async () => {
    text.reset(); await wait(400);
    const page = await open(text, '#/1/0');
    const h2 = page.locator(`${ACTIVE} > h2`);
    await h2.dblclick(); await wait(400);
    await page.evaluate((sel) => {
      const t = document.querySelector(sel).firstChild;
      const r = document.createRange(); r.setStart(t, 8); r.setEnd(t, 13);   // "queue"
      const s = getSelection(); s.removeAllRanges(); s.addRange(r);
    }, `${ACTIVE} > h2`);
    await page.keyboard.press(`${MOD}+k`); await wait(300);
    await page.keyboard.type('example.com/queues');
    await page.keyboard.press('Enter'); await wait(200);
    await page.keyboard.press('Enter'); await wait(1500);
    const title = (section(text.read(), 1).match(/<h2>[\s\S]*?<\/h2>/) ?? [''])[0];
    check('link', 'the title carries the link, the rest as it was', title === '<h2>Why the <a href="https://example.com/queues">queue</a></h2>', title);
    await page.close();
  });

  // 3 · Add ▾: a table typed across cells with Tab, a chart's number typed in
  //     the Data tab, a picture resized by a corner
  await scenario('add', async () => {
    text.reset(); await wait(400);
    const page = await open(text, '#/2/0');
    const add = async (label) => {
      await page.keyboard.press('Escape'); await wait(150);
      await page.click('.eb-add'); await wait(300);
      await menuRow(page, new RegExp(`^${label}$`)); await wait(700);
    };
    await add('Table');
    await page.keyboard.type('Name');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Score');
    await page.keyboard.press(`${MOD}+Enter`); await wait(1200);
    check('add', 'a table typed with Tab: each cell replaced', /<th>Name<\/th><th>Score<\/th>/.test(section(text.read(), 2)),
      (section(text.read(), 2).match(/<thead>[\s\S]*?<\/thead>/) ?? [''])[0]);
    await add('Chart');
    await page.keyboard.press('Escape'); await wait(200);
    await page.click(`${ACTIVE} .chart`); await wait(300);
    await page.keyboard.press('i'); await wait(500);
    await page.locator('.ins-tab', { hasText: /^Data$/ }).click(); await wait(600);
    const bars = () => page.locator(`${ACTIVE} .chart svg rect`).evaluateAll((rs) => rs.map((r) => r.getAttribute('height')).join());
    const was = await bars();
    await page.locator('.dg-num').first().fill('9'); await wait(300);
    check('add', 'the chart redraws as its number is typed', (await bars()) !== was);
    await page.keyboard.press('Tab'); await wait(1500);
    check('add', 'the chart\'s JSON has the number', /"data": \[9, 5, 2\]/.test(section(text.read(), 2)));
    await page.keyboard.press('i'); await wait(200);
    await page.keyboard.press('Escape'); await wait(150);
    await page.click('.eb-add'); await wait(300);
    const chose = await chooseFile(page, () => menuRow(page, /^Picture$/));
    check('add', 'Picture opens a file chooser', chose);
    await wait(2500);
    await page.goto(text.url + '#/2/0'); await wait(1500);
    await page.locator(`${ACTIVE} img`).first().click(); await wait(400);
    const se = await page.locator('.dl-pic-handle.dl-pic-se').boundingBox();
    if (se) {
      await page.mouse.move(se.x + se.width / 2, se.y + se.height / 2); await page.mouse.down();
      for (let i = 1; i <= 8; i++) { await page.mouse.move(se.x + i * 10, se.y + i * 10); await wait(20); }
      await page.mouse.up(); await wait(1500);
    }
    check('add', 'a resized picture has a width', /<img[^>]* width="\d+"/.test(section(text.read(), 2)), (section(text.read(), 2).match(/<img[^>]*>/) ?? ['no img'])[0]);
    await page.close();
  });

  // 4 · a background picture, then a bullet edited on that slide: the edit
  //     lands on the bullet clicked, not the element after it
  await scenario('background', async () => {
    text.reset(); await wait(400);
    const page = await open(text, '#/1/0');
    const box = await page.locator(ACTIVE).boundingBox();
    await page.mouse.click(box.x + 20, box.y + box.height - 20, { button: 'right' }); await wait(300);
    await menuRow(page, /^Slide ▸$/);
    const chose = await chooseFile(page, () => menuRow(page, /^Background picture/));
    await wait(1800);
    check('background', 'written on the slide', chose && /^[^>]*data-background-image="assets\/picture[^"]*"/.test(section(text.read(), 1)), section(text.read(), 1).slice(0, 120));
    check('background', 'drawn without a reload', await page.locator(`${ACTIVE} > .slide-bg`).count() === 1);
    await page.goto(text.url + '#/1/3'); await wait(1500);
    const before = section(text.read(), 1);
    await page.locator(`${ACTIVE} > ul > li`).nth(1).dblclick(); await wait(500);
    await page.keyboard.press('End'); await page.keyboard.type(' Always.');
    await page.keyboard.press(`${MOD}+Enter`); await wait(1500);
    const after = section(text.read(), 1);
    check('background', 'the second bullet, and nothing else', after === before.replace('Absorbed, not dropped.', 'Absorbed, not dropped. Always.'),
      (after.match(/<ul[\s\S]*?<\/ul>/) ?? [''])[0]);
    await page.close();
  });

  // 5 · a selected element moved by Control-Shift-↑
  await scenario('move', async () => {
    text.reset(); await wait(400);
    const page = await open(text, '#/1/3');
    await page.click(`${ACTIVE} > ul`, { position: { x: 4, y: 4 } }); await wait(300);
    await page.keyboard.press('Control+Shift+ArrowUp'); await wait(1500);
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
    let up = false;
    for (let i = 0; i < 150 && !up; i++) {
      try { up = (await fetch(`http://127.0.0.1:${port}/deck/ping`)).ok; } catch { /* not yet */ }
      if (!up) await wait(100);
    }
    if (!up) throw new Error(`the agents server never answered:\n${log.join('').slice(-1500)}`);
    const page = await open({ url: `http://127.0.0.1:${port}/agents.html` }, '#/2/0');
    // the page's own requests, with the token the page carries
    const call = (ep, body) => page.evaluate(async ([ep, body]) => {
      const token = document.querySelector('meta[name="decklight-token"]')?.content;
      const r = await fetch(ep, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', 'x-decklight-token': token }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, j: await r.json().catch(() => ({})) };
    }, [ep, body]);
    const settled = async () => {
      for (let i = 0; i < 100; i++) {
        const p = (await call('/deck/ping')).j;
        if (!p.agentBusy && p.agentAsks?.at(-1)?.state === 'done') return p;
        await wait(150);
      }
      return null;
    };
    const askInCard = async (words) => {
      await page.locator('.decklight-agent textarea').fill(words);
      await page.locator('.decklight-agent textarea').press(`${MOD}+Enter`);
    };
    const pickIfAsked = async (row) => {
      const r = page.locator('.decklight-choice .narr-row', { hasText: row });
      try { await r.first().waitFor({ timeout: 3000 }); await r.first().click(); await wait(300); return true; } catch { return false; }
    };

    // Ask an agent, with Claude: the folder question first, then the run
    await page.keyboard.press('a'); await wait(500);
    check('agents', 'the card says what Claude may do', /Claude Code edits files in this folder and runs only decklight commands/.test(await page.locator('.decklight-agent .agent-perm').innerText()));
    await askInCard('retitle the second slide');
    check('agents', 'the first run in a cloned folder asks', await pickIfAsked('Yes, I trust this folder'));
    await pickIfAsked('Not now');   // Decklight's skill offer, if it comes
    // an ask is held for review by default (#907): the edit is the candidate, the file as it was
    const p1 = await settled();
    check('agents', 'Claude\'s edit is held for review', p1?.agentAsks?.at(-1)?.ok === true && !!p1?.candidate && /<h2>Beta<\/h2>/.test(readFileSync(deckFile, 'utf8')), p1?.agentAsks?.at(-1));
    const c1 = calls().at(-1);
    check('agents', 'Claude runs in its narrow mode', c1?.name === 'claude' && c1.argv.includes('acceptEdits') && !c1.argv.some((a) => /bypass|skip-permissions/.test(a)), c1?.argv);
    check('agents', 'with none of the server\'s keys', c1 && !['ELEVENLABS_API_KEY', 'GH_TOKEN', 'NPM_TOKEN', 'GEMINI_API_KEY'].some((k) => c1.env.includes(k)), c1?.env);
    // a commit subject, asked of Claude: something uncommitted for it to describe
    writeFileSync(deckFile, readFileSync(deckFile, 'utf8').replace('<h2>Gamma</h2>', '<h2>Gamma, by hand</h2>'));
    await wait(1200);
    const said = await call('/deck/edit/commit/subject', {});
    check('agents', 'Claude writes a commit subject', said.j.ok === true && /retitle/.test(said.j.subject ?? '') && calls().at(-1)?.name === 'claude', said.j);

    // one other agent: the card's own switch makes it the saved one, then it runs
    await page.goto(`http://127.0.0.1:${port}/agents.html#/2/0`); await wait(1500);
    await page.keyboard.press('Escape'); await wait(200);
    if (!(await page.locator('.decklight-agent textarea').count())) { await page.keyboard.press('a'); await wait(500); }
    await page.locator('.decklight-agent select').selectOption('gemini'); await wait(500);
    check('agents', 'the card says what Gemini may do, and offers the opt-in', /Gemini CLI edits files in this folder; runs no commands/.test(await page.locator('.decklight-agent .agent-perm').innerText())
      && await page.locator('.decklight-agent .agent-perm-wide').isVisible());
    await askInCard('retitle the second slide');
    await pickIfAsked('Not now');
    const p2 = await settled();
    const c2 = calls().at(-1);
    check('agents', 'Gemini\'s edit is held for review', p2?.agentAsks?.at(-1)?.agent === 'gemini' && p2?.agentAsks?.at(-1)?.ok === true && !!p2?.candidate, p2?.agentAsks?.at(-1));
    check('agents', 'Gemini runs in auto_edit, never yolo', c2?.name === 'gemini' && c2.argv.includes('auto_edit') && !c2.argv.includes('yolo'), c2?.argv);
    check('agents', 'Gemini gets its own key and no other', c2 && c2.env.includes('GEMINI_API_KEY') && !['ELEVENLABS_API_KEY', 'GH_TOKEN', 'NPM_TOKEN'].some((k) => c2.env.includes(k)), c2?.env);
    check('agents', 'a request naming the other agent is refused', (await call('/deck/edit/agent', { prompt: 'x', agent: 'claude' })).status === 403);

    // the agent review, its quick fix held for review, and a commit subject: all Gemini's
    const reviewed = await call('/deck/edit/review', {});
    check('agents', 'the agent review starts', reviewed.j.ok === true && reviewed.j.agent === 'gemini', reviewed.j);
    let findings = [];
    for (let i = 0; i < 60 && !findings.length; i++) { await wait(200); findings = (await call('/deck/edit/review')).j.findings ?? []; }
    check('agents', 'the review finds what the agent said', findings.length === 1 && findings[0].rule === 'topic-title', findings);
    check('agents', 'its fix prompt carries the finding fenced', /<<<BEGIN REVIEW FINDING>>>/.test(findings[0]?.prompt ?? ''));
    if (findings[0]) {
      const fixed = await call('/deck/edit/agent', { prompt: findings[0].prompt, slide: findings[0].slide, message: 'review: fix', review: true, rule: 'topic-title' });
      check('agents', 'the quick fix runs', fixed.j.ok === true && fixed.j.agent === 'gemini', fixed.j);
      const p = await settled();
      check('agents', 'and is held for review', !!p?.candidate, p?.agentAsks?.at(-1));
    }
    // something uncommitted for the subject to describe
    writeFileSync(deckFile, readFileSync(deckFile, 'utf8').replace('<h2>Alpha</h2>', '<h2>Alpha, by hand</h2>'));
    await wait(1200);
    const subject = await call('/deck/edit/commit/subject', {});
    check('agents', 'a commit subject is written by the agent', subject.j.ok === true && typeof subject.j.subject === 'string' && /retitle/.test(subject.j.subject), subject.j);
    check('agents', 'every question went to Gemini, read-only', calls().slice(3).every((c) => c.name === 'gemini'), calls().map((c) => c.name));
    await page.close();
  });

  // 6 · a connector drawn from a box's dot; the box moved, the wire following
  //     in the same write; one undo for both; Route ▸ Elbow
  await scenario('diagram', async () => {
    diagram.reset(); await wait(400);
    const page = await open(diagram, '#/1/0');
    const rects = page.locator(`${ACTIVE} svg rect`);
    const a = await rects.nth(0).boundingBox();
    const b = await rects.nth(1).boundingBox();
    await page.mouse.click(a.x + 24, a.y + 24); await wait(400);
    const dots = await page.locator('.dl-wire-dot').evaluateAll((ds) => ds.map((d) => { const r = d.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
    check('diagram', 'a selected box shows four connection dots', dots.length === 4, dots.length);
    const from = dots.sort((p, q) => q.x - p.x)[0];
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    for (let i = 1; i <= 12; i++) { await page.mouse.move(from.x + ((b.x + 24 - from.x) * i) / 12, from.y + ((b.y + 24 - from.y) * i) / 12); await wait(20); }
    await page.mouse.up(); await wait(1500);
    const wire = () => (diagram.read().match(/<(line|path|polyline)\b[^>]*data-from[^>]*>/) ?? [''])[0];
    check('diagram', 'both boxes named, a wire joining them', (diagram.read().match(/data-node="/g) ?? []).length === 2 && /data-to="/.test(wire()), wire());
    const joined = wire();
    const moves = diagram.saves(/diagram moved/g);
    await page.keyboard.press('Escape'); await wait(200);
    await page.mouse.click(b.x + 24, b.y + 24); await wait(300);
    await page.mouse.move(b.x + 24, b.y + 24); await page.mouse.down();
    for (let i = 1; i <= 12; i++) { await page.mouse.move(b.x + 24, b.y + 24 + i * 10); await wait(20); }
    await page.keyboard.down(NO_SNAP);   // the guides would snap the drop: the move is exact without them
    await page.mouse.up();
    await page.keyboard.up(NO_SNAP); await wait(1500);
    check('diagram', 'the wire followed the box', wire() !== joined && /data-from/.test(wire()), wire());
    check('diagram', 'one write for the box and its wire', diagram.saves(/diagram moved/g) - moves === 1);
    await page.keyboard.press('Escape'); await wait(200);
    await page.keyboard.press(`${MOD}+z`); await wait(1800);
    check('diagram', 'one undo puts both back', wire() === joined, wire());
    // ?decklight-test: the travel check below reads the runtime's driver (src/core/runtime.js)
    await page.goto(diagram.url + '?decklight-test#/1/0'); await wait(1500);
    await page.keyboard.press('Escape'); await wait(200);
    const w = await page.locator(`${ACTIVE} svg [data-from]`).boundingBox();
    await page.mouse.click(w.x + w.width / 2, w.y + w.height / 2, { button: 'right' }); await wait(400);
    await menuRow(page, /^Wire ▸$/);
    const heads = await page.locator('.decklight-ctxmenu .cm-head').allTextContents();
    check('diagram', 'Wire ▸ is one submenu: Route, Arrows and Line as headed groups', heads.join() === 'Route,Arrows,Line', heads);
    await menuRow(page, /Elbow$/); await wait(1200);
    check('diagram', 'Wire ▸ Elbow writes an elbow', /data-route="elbow"/.test(wire()), wire());
    // Line ▸ Dashed: the dashes inline in its style, and they survive the next re-route (SVG_DIAGRAMS)
    await page.keyboard.press('Escape'); await wait(200);
    const mid = await page.locator(`${ACTIVE} svg [data-from]`).evaluate((p) => {
      const q = p.getPointAtLength(p.getTotalLength() / 2); const m = p.getScreenCTM();
      return { x: m.a * q.x + m.c * q.y + m.e, y: m.b * q.x + m.d * q.y + m.f };
    });
    await page.mouse.click(mid.x, mid.y, { button: 'right' }); await wait(400);
    await menuRow(page, /^Wire ▸$/);
    await menuRow(page, /^Dashed$/); await wait(1200);
    check('diagram', 'Wire ▸ Line ▸ Dashed writes its dashes inline', /style="[^"]*stroke-dasharray: 6 4/.test(wire()), wire());
    await page.keyboard.press('Escape'); await wait(200);
    await page.mouse.click(mid.x, mid.y, { button: 'right' }); await wait(400);
    await menuRow(page, /^Wire ▸$/);
    await menuRow(page, /^Curved$/); await wait(1200);
    check('diagram', 'a dashed wire stays dashed when its route changes', /data-route="curve"/.test(wire()) && /stroke-dasharray: 6 4/.test(wire()), wire());
    // Wire ▸ Send a token along it (BUILD_ENTRANCES, travel): the wire named, a step that sends a token
    // along it written last in its svg; the slide steps to its click and the token is on its way
    await page.keyboard.press('Escape'); await wait(200);
    const mid2 = await page.locator(`${ACTIVE} svg [data-from]`).evaluate((p) => {
      const q = p.getPointAtLength(p.getTotalLength() / 2); const m = p.getScreenCTM();
      return { x: m.a * q.x + m.c * q.y + m.e, y: m.b * q.x + m.d * q.y + m.f };
    });
    await page.mouse.click(mid2.x, mid2.y, { button: 'right' }); await wait(400);
    await menuRow(page, /^Wire ▸$/);
    await menuRow(page, /^Send a token along it$/); await wait(1200);
    const named = (wire().match(/data-wire="([^"]+)"/) ?? [])[1];
    check('diagram', 'Send a token along it: the wire named, a travel step naming it in its svg', !!named
      && new RegExp(`<g data-build="travel" data-along-wire="${named}"></g>\\s*</svg>`).test(section(diagram.read(), 1)), section(diagram.read(), 1).slice(-300));
    const shown = await page.evaluate(() => {
      const d = document.querySelector('.decklight').__decklight;
      const g = document.querySelector('.decklight-stage > section.active g[data-build="travel"]');
      const travel = window.Decklight.__runtime(d.root).travel;
      return { step: d.state.step, steps: d._records[d.state.slide - 1].groups.length, tok: !!travel.tokenOf(g) };
    });
    check('diagram', '… on a click of its own, the slide stepped to it, its token drawn', shown.step === 1 && shown.steps === 1 && shown.tok, JSON.stringify(shown));
    // the whole diagram duplicated from its canvas by ⌘D: a second diagram, its node names its own
    await page.goto(diagram.url + '#/1/0'); await wait(1500);
    await page.keyboard.press('Escape'); await wait(200);
    const svgBox = await page.locator(`${ACTIVE} svg`).boundingBox();
    await page.mouse.click(svgBox.x + svgBox.width / 2, svgBox.y + svgBox.height - 12); await wait(300);
    const before = diagram.read();
    await page.keyboard.press(`${MOD}+d`); await wait(1500);
    const names = (diagram.read().match(/data-node="([^"]+)"/g) ?? []);
    check('diagram', '⌘D on the canvas: a second diagram after it, its names its own',
      (section(diagram.read(), 1).match(/<svg\b/g) ?? []).length === 2 && new Set(names).size === names.length && names.length === 4, names);
    check('diagram', 'shown in place, the copy selected', await page.locator(`${ACTIVE} > svg`).count() === 2
      && await page.locator(`${ACTIVE} > svg`).nth(1).evaluate((n) => n.classList.contains('dl-selected')));
    await page.keyboard.press('Escape'); await wait(200);
    await page.keyboard.press(`${MOD}+z`); await wait(1800);
    check('diagram', 'one undo takes the copy back', diagram.read() === before);
    await page.close();
  });

  // 7 · the element menu: the same short list on a paragraph as on anything,
  //     a table's rows behind one Table ▸; Duplicate and ⌘D one write each
  await scenario('menus', async () => {
    text.reset(); await wait(400);
    const page = await open(text, '#/1/3');
    const labels = () => page.locator('.decklight-ctxmenu .cm-row').evaluateAll((rs) => rs.map((r) => r.firstChild?.textContent ?? ''));
    const box = await page.locator(`${ACTIVE} > ul`).boundingBox();
    await page.mouse.click(box.x + 6, box.y + 6, { button: 'right' }); await wait(400);
    const rows = (await labels()).filter((t) => t !== 'Writing tools…');
    check('menus', 'the top level on a list', JSON.stringify(rows) === JSON.stringify(['Inspect', 'Colors…', 'Type…', 'Copy style', 'Paste style', 'Build: fade-up ▸', 'Animate ▸', 'Move up', 'Move down', 'Duplicate', 'Copy', 'Cut', 'Paste', 'Remove', 'Edit content (HTML)', 'Open in your editor', 'Turn into ▸', 'Slide ▸']), rows);
    const original = text.read();
    await menuRow(page, /^Duplicate/); await wait(1500);
    const lists = section(text.read(), 1).match(/<ul data-build="fade-up">[\s\S]*?<\/ul>/g) ?? [];
    check('menus', 'Duplicate: the list copied right after itself', lists.length === 2 && lists[0] === lists[1]
      && /<\/ul>\n {6}<ul data-build="fade-up">/.test(section(text.read(), 1)), section(text.read(), 1).slice(0, 400));
    check('menus', 'one write', text.saves(/element duplicated/g) === 1);
    await page.keyboard.press(`${MOD}+z`); await wait(1800);
    check('menus', 'one undo takes it back', text.read() === original);
    // ⌘D on the selected title, shown at once, nothing reloaded
    await page.goto(text.url + '#/1/3'); await wait(1500);
    await page.keyboard.press('Escape'); await wait(200);
    await page.locator(`${ACTIVE} > h2`).click(); await wait(300);
    const marker = await page.evaluate(() => { window.__noReload = true; return true; });
    await page.keyboard.press(`${MOD}+d`); await wait(1500);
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
    const menuOn = async () => { const b = await img.boundingBox(); await page.mouse.click(b.x + 10, b.y + 10, { button: 'right' }); await wait(400); };
    await menuOn();
    const top = await page.locator('.decklight-ctxmenu .cm-row').evaluateAll((rs) => rs.map((r) => r.firstChild?.textContent ?? ''));
    check('caption', 'the picture\'s rows behind one Picture ▸, just above Slide ▸', top.at(-2) === 'Picture ▸' && !top.includes('Add caption'), top);
    await menuRow(page, /^Picture ▸$/);
    const sub = await page.locator('.decklight-ctxmenu .cm-row').allTextContents();
    // then how it sits in its frame: Fit and Corners, the ones it has ticked
    check('caption', 'Picture ▸: Replace…, Add caption, Use as slide background, Reset size, then Fit and Corners',
      sub.join('|') === '← back|Replace…|Add caption|Use as slide background|Reset size|✓ Whole picture|Fill a 16:9 frame|Fill a 4:3 frame|Fill a 3:2 frame|Fill a square frame|✓ Square|Rounded|More rounded|Circle', sub);
    await menuRow(page, /^Add caption$/); await wait(400);
    check('caption', 'the caption is in edit at once, nothing written', await page.locator(`${ACTIVE} figure > figcaption[contenteditable]`).count() === 1 && picture.read() === original);
    await page.keyboard.press('Escape'); await wait(800);
    check('caption', 'Esc writes nothing and puts the picture back', picture.read() === original && await page.locator(`${ACTIVE} > img`).count() === 1);
    await menuOn();
    await menuRow(page, /^Picture ▸$/);
    await menuRow(page, /^Add caption$/); await wait(400);
    await page.keyboard.type('Queue depth');
    await page.keyboard.press('Enter'); await wait(1500);
    check('caption', 'one write: the figure and the words typed', /<figure>\n {8}<img src="picture.png" alt="the queue" width="200">\n {8}<figcaption>Queue depth<\/figcaption>\n {6}<\/figure>/.test(picture.read())
      && picture.saves(/picture changed/g) === 1, section(picture.read(), 1));
    await page.keyboard.press(`${MOD}+z`); await wait(1800);
    check('caption', 'one undo takes the caption back', picture.read() === original);
    for (const [name, stem] of [['Capture d’écran.png', 'capture-d-cran'], ['スクリーンショット.png', 'image']]) {
      // A drop reloads the document. The next one must wait for the editing tools on that page.
      await page.locator('.eb-add').waitFor();
      await page.locator(ACTIVE).evaluate((slide, { name, bytes }) => {
        const payload = new DataTransfer();
        payload.items.add(new File([Uint8Array.from(bytes)], name, { type: 'image/png' }));
        slide.dispatchEvent(new DragEvent('drop', { dataTransfer: payload, bubbles: true, cancelable: true }));
      }, { name, bytes: [...PNG] });
      const placed = await page.waitForFunction(({ active, stem }) => [...(document.querySelector(active)?.querySelectorAll('img') ?? [])]
        .some((img) => img.getAttribute('src')?.startsWith('assets/' + stem)), { active: ACTIVE, stem }, { timeout: 10000 }).then(() => true, () => false);
      check('unicode', name + ' landed as a deck asset and appeared on the slide', placed);
    }
    await page.close();
  });

  // 9 · New slide offers the same kinds from every door: the palette, the overview's N
  await scenario('newslide', async () => {
    text.reset(); await wait(400);
    const page = await open(text, '#/1/0');
    const kinds = () => page.locator('.decklight-ctxmenu .cm-list[aria-label="New slide"] .cm-row').allTextContents();
    await page.keyboard.press('/'); await wait(300);
    await page.keyboard.type('new slide'); await wait(200);
    await page.keyboard.press('Enter'); await wait(400);
    const listed = await kinds();
    check('newslide', 'the palette\'s New slide… opens the kinds, Title and bullets ready',
      listed[0] === 'Title and bullets' && listed.length === 6 && await page.locator('.decklight-ctxmenu .cm-row.cm-selected').textContent() === 'Title and bullets', listed);
    await page.keyboard.press('Enter'); await wait(1500);
    check('newslide', '⏎ adds Title and bullets after this slide', (text.read().match(/<section\b/g) ?? []).length === 3 && /<li>/.test(section(text.read(), 2)), section(text.read(), 2).slice(0, 200));
    await page.keyboard.press('Escape'); await wait(300);   // its title was in edit
    await page.keyboard.press('o'); await wait(500);
    await page.keyboard.press('n'); await wait(400);
    check('newslide', 'the overview\'s N opens the same kinds', (await kinds()).length === 6);
    await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await wait(1500);
    check('newslide', 'a pick adds that kind, the overview still up', (text.read().match(/<section\b/g) ?? []).length === 4
      && await page.locator('.decklight-overview-grid').count() === 1 && await page.locator('.decklight-stage [contenteditable="true"]').count() === 0);
    await page.close();
  });

  // 10 · ⌘K while typing with no words selected: neither a link box nor the palette
  await scenario('linkchord', async () => {
    text.reset(); await wait(400);
    const page = await open(text, '#/1/0');
    await page.locator(`${ACTIVE} > h2`).dblclick(); await wait(400);
    await page.keyboard.press('End');
    await page.keyboard.press(`${MOD}+k`); await wait(400);
    const said = await page.locator('.decklight-toast').allTextContents();
    check('linkchord', 'no link box, no palette, and it says what to do', await page.locator('.dl-link').count() === 0
      && await page.locator('.decklight-palette').count() === 0 && said.some((t) => t === 'select words to link'), said);
    await page.keyboard.press('Escape'); await wait(300);
    await page.keyboard.press(`${MOD}+k`); await wait(300);
    check('linkchord', 'not typing, ⌘K is the palette, its hint saying both',
      /links the selected words/.test(await page.locator('.decklight-palette .pal-hint').textContent().catch(() => '')));
    await page.close();
  });

  // 11 · the file changed from outside (an editor, git): one slide's markup is
  //      swapped in place and the author taken to it; a slide put in above
  //      reloads, and a locked page lands on the same content, not the number
  await scenario('outside', async () => {
    const srv = await serve('outside');
    const page = await open(srv, '#/1/0');
    await page.evaluate(() => { window.__marker = 'kept'; });
    writeFileSync(path.join(dir, 'outside.html'), FIXTURES.outside.replace('<h2>Gamma</h2>', '<h2>Gamma, edited</h2>'));
    await page.waitForFunction((sel) => /Gamma, edited/.test(document.querySelector(sel)?.textContent ?? ''), ACTIVE, { timeout: 5000 }).catch(() => {});
    const title = await page.locator(`${ACTIVE} > h2`).textContent().catch(() => '');
    check('outside', 'one slide changed: no reload, the page kept', await page.evaluate(() => window.__marker) === 'kept');
    check('outside', 'swapped in place, and the author is on it', title === 'Gamma, edited', title);
    await wait(400);
    check('outside', 'the hash follows', /^#\/3\//.test(await page.evaluate(() => location.hash)), await page.evaluate(() => location.hash));
    check('outside', 'the server says which slide and what', /slide 3 changed: the title · in place/.test(srv.log()), srv.log().slice(-400));
    // a presenter: the deck locked, on Beta; a slide is put in above it
    await page.keyboard.press('Home'); await wait(300);
    await page.keyboard.press('ArrowRight'); await wait(400);
    await page.evaluate(() => fetch('/deck/edit/lock', { method: 'POST', headers: { 'content-type': 'application/json', 'x-decklight-token': document.querySelector('meta[name="decklight-token"]').content }, body: JSON.stringify({ locked: true }) }));
    await wait(500);
    writeFileSync(path.join(dir, 'outside.html'), srv.read().replace('    <section>\n      <h2>Beta</h2>', '    <section>\n      <h2>Inserted</h2>\n    </section>\n    <section>\n      <h2>Beta</h2>'));
    await page.waitForFunction(() => !window.__marker, null, { timeout: 5000 }).catch(() => {});
    await page.waitForSelector(ACTIVE); await wait(800);
    const landed = await page.locator(`${ACTIVE} > h2`).textContent().catch(() => '');
    check('outside', 'a slide put in above reloads', await page.evaluate(() => window.__marker) === undefined);
    check('outside', 'and a locked page lands on the same content', landed === 'Beta' && /^#\/3\//.test(await page.evaluate(() => location.hash)), `${landed} ${await page.evaluate(() => location.hash)}`);
    check('outside', 'the server says a slide was added', /reload × \d+ — slide 2 added/.test(srv.log()), srv.log().slice(-400));
    const withSlides = srv.read();
    writeFileSync(path.join(dir, 'outside.html'), withSlides.replace(/<section\b[^>]*>[\s\S]*?<\/section>/g, ''));
    await page.waitForSelector('.decklight-empty', { timeout: 10000 });
    check('outside', 'removing every slide reloads into the empty state', await page.locator(ACTIVE).count() === 0);
    writeFileSync(path.join(dir, 'outside.html'), withSlides);
    await page.waitForSelector(ACTIVE, { timeout: 10000 });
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
    ed.reset(); await wait(400);
    const page = await open(ed, '#/1/3');
    const asked = [];
    page.on('dialog', (d) => { asked.push(d.message()); d.dismiss(); });
    const recorded = async () => {
      for (let i = 0; i < 40 && !existsSync(said); i++) await wait(100);
      try { const args = JSON.parse(readFileSync(said, 'utf8')); rmSync(said); return args; } catch { return null; }
    };
    // the list, by the element menu (a right-click on a point is the list's)
    const li = await page.locator(`${ACTIVE} > ul > li`).nth(1).boundingBox();
    await page.mouse.click(li.x + li.width - 3, li.y + li.height / 2, { button: 'right' }); await wait(400);
    await menuRow(page, /^Open in your editor$/); await wait(600);
    const rows = await page.locator('.decklight-choice .narr-row-label').allTextContents();
    check('editor', 'first use asks which editor, a command of your own among them', rows.some((r) => r.startsWith('A command of your own')), rows);
    await page.locator('.decklight-choice .narr-row', { hasText: 'A command of your own' }).click(); await wait(800);
    check('editor', 'a command of your own is not offered on the page', asked.length === 0
      && !existsSync(path.join(dir, 'config', 'decklight', 'editor.json')), asked);
    await page.keyboard.press('Escape'); await wait(300);
    // set where decklight runs, then the element menu again
    execFileSync(process.execPath, [path.join(root, 'cli/decklight.mjs'), 'config', 'editor', `"${recorder}" {file} {line} {column}`],
      { env: { ...process.env, XDG_CONFIG_HOME: path.join(dir, 'config') }, stdio: 'ignore' });
    await page.mouse.click(li.x + li.width - 3, li.y + li.height / 2, { button: 'right' }); await wait(400);
    await menuRow(page, /^Open in your editor$/); await wait(1500);
    const lines = ed.read().split('\n');
    const line = (re) => lines.findIndex((l) => re.test(l)) + 1;
    let args = await recorded();
    const ulLine = line(/<ul data-build/);
    check('editor', 'the element opens at its own line and column, in the deck file',
      args?.[0] === path.join(dir, 'text.html') && args?.[1] === String(ulLine) && args?.[2] === String(lines[ulLine - 1].indexOf('<ul') + 1), [args, ulLine]);
    check('editor', 'the choice is remembered beside the voice settings',
      existsSync(path.join(dir, 'config', 'decklight', 'editor.json')));
    // the palette's row: the slide's <section>, no question this time
    await page.keyboard.press('Escape'); await wait(200);
    await page.keyboard.press('/'); await wait(300);
    await page.keyboard.type('open this slide in your editor'); await wait(200);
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
    ties.reset(); await wait(400);
    const page = await open(ties, '#/1/0');
    const original = ties.read();
    const saves = () => ties.saves(/build order saved/g);
    const rows = () => page.locator('.decklight-inspector .bl-row');
    const labels = () => rows().evaluateAll((rs) => rs.map((r) => [...r.querySelectorAll('.bl-label')].map((l) => l.textContent).join('+')));
    const keys = (re, n = 1) => [...(section(ties.read(), n).match(re) ?? [''])[0].matchAll(/<(?:tr|li)(?: data-build-order="(\d+)")?>/g)].map((m) => m[1] ?? '-').join(' ');
    await page.keyboard.press('i'); await wait(500);
    await page.locator('.ins-tab[data-tab="builds"]').click(); await wait(500);
    check('ties', 'each body row a row of the tab, named by its first words', JSON.stringify(await labels())
      === JSON.stringify(['Tools fail Retry budget', 'Models guess Schema checks', 'Loops repeat Step limit', 'Costs grow Token cap']), await labels());
    const was = saves();
    const first = await rows().nth(0).boundingBox();
    await rows().nth(1).dragTo(rows().nth(0), { targetPosition: { x: first.width / 2, y: first.height / 2 } }); await wait(1500);
    check('ties', 'dropped onto the first: one key on both, the rest renumbered', keys(/<tbody>[\s\S]*?<\/tbody>/) === '1 1 2 3', keys(/<tbody>[\s\S]*?<\/tbody>/));
    check('ties', 'one write', saves() - was === 1, saves() - was);
    check('ties', 'nothing else in the file changed', ties.read().replace(/ data-build-order="\d+"/g, '') === original);
    check('ties', 'the rows and the beats follow: three clicks, the second beat on the third row',
      (await rows().count()) === 3 && /Loops\./.test(await rows().nth(2).locator('.bl-beat').textContent()) && /Tools fail Retry budget\+Models guess/.test((await labels())[0]), await labels());
    // the deck as printed counts each slide's [click]s against its clicks (what check reads): the tie is one click
    const print = await browser.newPage();
    await print.goto(`${ties.url}?print`); await wait(1500);
    const stamp = await print.evaluate(() => document.querySelector('section')?.getAttribute('data-click-mismatch'));
    await print.close();
    await page.keyboard.press(`${MOD}+z`); await wait(1500);
    check('ties', 'one undo takes it back', ties.read() === original);
    // Build ▸ on a cell of the second row: Arrive with the one before, then On its own click
    await page.goto(ties.url + '#/1/4'); await wait(1500);
    const menuOn = async (cell) => {
      const box = await page.locator(`${ACTIVE} td`, { hasText: cell }).boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' }); await wait(400);
      await menuRow(page, /^Build/);
    };
    await menuOn('Models guess');
    await menuRow(page, /^Arrive with the one before$/); await wait(1200);
    check('ties', 'Build ▸ Arrive with the one before ties the row to the one above', keys(/<tbody>[\s\S]*?<\/tbody>/) === '1 1 2 3', keys(/<tbody>[\s\S]*?<\/tbody>/));
    await page.goto(ties.url + '#/1/3'); await wait(1500);
    await menuOn('Models guess');
    await menuRow(page, /^On its own click$/); await wait(1200);
    check('ties', 'On its own click puts the file back as it was', ties.read() === original, keys(/<tbody>[\s\S]*?<\/tbody>/));
    check('ties', 'the runtime counted the tie as one click against the four beats', stamp === '4 3', stamp);
    // a list's points, the same way
    await page.goto(ties.url + '#/2/0'); await wait(1500);
    await page.keyboard.press('i'); await wait(300);
    if (!(await page.locator('.ins-tab[data-tab="builds"]').count())) { await page.keyboard.press('i'); await wait(400); }
    await page.locator('.ins-tab[data-tab="builds"]').click(); await wait(500);
    check('ties', 'each point a row of its own', JSON.stringify(await labels()) === JSON.stringify(['Alpha one', 'Beta two', 'Gamma three']), await labels());
    const second = await rows().nth(1).boundingBox();
    await rows().nth(2).dragTo(rows().nth(1), { targetPosition: { x: second.width / 2, y: second.height / 2 } }); await wait(1500);
    check('ties', 'the third point dropped onto the second: one key on both', keys(/<ul[\s\S]*?<\/ul>/, 2) === '1 2 2', keys(/<ul[\s\S]*?<\/ul>/, 2));
    await page.close();
  });

  // 12 · a conversation (DECK_ANATOMY): Add ▾ › Conversation places the
  //      starter, its first turn typed in place; a tool's turn, coloured as
  //      code, typed as its words; Turn ▸ changes a turn's speaker and kind,
  //      adds one after and removes one, each one write that one undo takes back
  await scenario('turns', async () => {
    text.reset(); await wait(400);
    const page = await open(text, '#/2/0');
    const original = text.read();
    await page.click('.eb-add'); await wait(300);
    await menuRow(page, /^Conversation$/); await wait(900);
    await page.keyboard.type('Where is my order 4417?');
    await page.keyboard.press(`${MOD}+Enter`); await wait(1500);
    const talk = () => (section(text.read(), 2).match(/<div class="conversation"[\s\S]*?<\/div>/) ?? [''])[0];
    const turns = () => [...talk().matchAll(/<p ([^>]*)>([\s\S]*?)<\/p>/g)].map((m) => `${m[1]} | ${m[2]}`);
    check('turns', 'Add places the conversation, its first turn typed over the placeholder',
      /^<div class="conversation" data-build(="")?>/.test(talk()) && turns()[0] === 'data-role="user" | Where is my order 4417?' && turns().length === 4, talk().slice(0, 160));
    // a tool's answer is coloured as code on the page, and typed as its words
    await page.keyboard.press('Escape'); await wait(200);
    const tool = page.locator(`${ACTIVE} .conversation > [data-role="tool"]`);
    check('turns', 'a tool\'s JSON is coloured as code on the page', await tool.locator('[class^="hljs-"]').count() > 0);
    await tool.dblclick(); await wait(400);
    await page.keyboard.press(`${MOD}+a`);
    await page.keyboard.type('{ "status": "delayed" }');
    await page.keyboard.press(`${MOD}+Enter`); await wait(1500);
    check('turns', 'typed as its words: the file has them, never the colouring', turns()[2] === 'data-role="tool" data-name="look_up" | { "status": "delayed" }' && !/hljs|turn-code/.test(text.read()), turns()[2]);
    await page.waitForFunction(() => !!document.querySelector('.decklight-stage > section.active .conversation > [data-role="tool"] [class^="hljs-"]'), null, { timeout: 4000 }).catch(() => {});
    check('turns', 'and coloured again once written', await tool.locator('[class^="hljs-"]').count() > 0);
    // Turn ▸ on the last turn: a thought, said by the planner; one added after it; one removed
    const turnMenu = async (n) => {
      await page.keyboard.press('Escape'); await wait(200);
      const box = await page.locator(`${ACTIVE} .conversation > p`).nth(n).boundingBox();
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' }); await wait(400);
      await menuRow(page, /^Turn ▸$/);
    };
    const before = text.read();
    const writes = () => text.saves(/conversation turn: /g);
    const was = writes();
    await turnMenu(3);
    const offered = await page.locator('.decklight-ctxmenu .cm-row').allTextContents();
    check('turns', 'Turn ▸ offers who speaks, the kinds, add and remove, its own ticked',
      ['✓ agent', 'user', 'tool', 'system', '✓ Speech', 'Thought', 'Tool call', 'Add a turn after', 'Remove this turn'].every((l) => offered.includes(l)), offered);
    await menuRow(page, /^Thought$/); await wait(1500);
    check('turns', 'a kind: data-kind on that turn', turns()[3] === 'data-role="agent" data-kind="thought" | The agent\'s answer', turns()[3]);
    await turnMenu(3);
    await menuRow(page, /^system$/); await wait(1500);
    check('turns', 'a speaker: data-role on that turn', turns()[3].startsWith('data-role="system" data-kind="thought"'), turns()[3]);
    await turnMenu(0);
    await menuRow(page, /^Add a turn after$/); await wait(1500);
    check('turns', 'a turn added after: the agent answers the user', turns().length === 5 && turns()[1] === 'data-role="agent" | New turn', turns());
    await turnMenu(1);
    await menuRow(page, /^Remove this turn$/); await wait(1500);
    check('turns', 'a turn removed', turns().length === 4 && !turns().some((t) => /New turn/.test(t)), turns());
    check('turns', 'one write each', writes() - was === 4, writes() - was);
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
    const writes = () => fc.saves(/element content saved/g);
    await page.click(`${ACTIVE} .chart`); await wait(300);
    await page.keyboard.press('i'); await wait(500);
    await page.locator('.ins-tab', { hasText: /^Data$/ }).click(); await wait(800);
    const was = writes();
    await page.selectOption('.dg-select[data-key="now"]', { label: 'Wed' }); await wait(1500);
    check('forecast', 'now picked: "now" names the label', json().now === 'Wed', JSON.stringify(json().now));
    check('forecast', 'and drawn', await page.locator(`${ACTIVE} .chart .chart-now`).count() === 1);
    await page.locator('.dg-now-label').fill('today'); await page.keyboard.press('Enter'); await wait(1500);
    check('forecast', 'its words: { at, label }', JSON.stringify(json().now) === '{"at":"Wed","label":"today"}', JSON.stringify(json().now));
    await page.locator('.dg-threshold-y').fill('6.5');
    await page.locator('.dg-threshold-label').fill('capacity'); await page.keyboard.press('Enter'); await wait(1500);
    check('forecast', 'a threshold typed: its y and its words', JSON.stringify(json().threshold) === '{"y":6.5,"label":"capacity"}', JSON.stringify(json().threshold));
    await page.selectOption('.dg-select[data-key="dash-0"]', { label: 'Wed' }); await wait(1500);
    check('forecast', 'the line dashed from a label', json().series[0].dashFrom === 'Wed' && await page.locator(`${ACTIVE} .chart .chart-dashed`).count() > 0);
    await page.locator('.dg-add-band-series').click(); await wait(1500);
    check('forecast', 'a band series added, a copy of the line to widen', JSON.stringify(json().series[1]) === '{"name":"range","type":"band","band":{"low":[3,4,6,7],"high":[3,4,6,7]}}', JSON.stringify(json().series[1]));
    const label = page.locator('.dg-label[data-row="2"]');
    await label.fill('Wednesday'); await label.press('Enter');
    for (let i = 0; i < 50 && json().now.at !== 'Wednesday'; i++) await wait(100);
    check('forecast', 'a row renamed carries the now and the dash', json().now.at === 'Wednesday' && json().series[0].dashFrom === 'Wednesday', JSON.stringify(json()));
    const n = writes() - was;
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
    text.reset(); await wait(400);
    const page = await open(text, '#/1/3');
    const original = text.read();
    const saves = () => text.saves(/layout saved/g);
    const was = saves();
    const ring = await page.evaluate(() => document.querySelector('.decklight').__decklight.layoutRing(1));
    await page.click('.eb-layout'); await wait(600);
    const cells = await page.locator('.decklight-layout-picker .dl-lp-cell').count();
    check('layout', 'one cell per layout the slide can take', cells === ring.length && cells > 1, `${cells} cells, ring ${ring}`);
    check('layout', 'no More layouts without a design system', await page.locator('.dl-lp-more').count() === 0);
    check('layout', 'the current one is marked', await page.locator('.dl-lp-cell[aria-selected="true"]').getAttribute('aria-label') === 'layout auto, current');
    await page.keyboard.press('ArrowRight'); await wait(400);
    check('layout', 'the slide previews the focused layout', await page.locator(`.decklight-stage > section.dl-layout-preview[data-layout="${ring[1]}"]`).count() === 1);
    check('layout', 'a preview writes nothing', text.read() === original && saves() === was);
    await page.keyboard.press('Escape'); await wait(300);
    check('layout', 'Escape closes and puts the slide back', await page.locator('.decklight-layout-picker, .dl-layout-preview, .dl-layout-previewed').count() === 0);
    // the large preview (#1241): space opens it, the arrows walk it, space or Esc goes back to the row
    await page.click('.eb-layout'); await wait(600);
    await page.keyboard.press('ArrowRight'); await wait(250);
    await page.keyboard.press(' '); await wait(400);
    const look = page.locator('.decklight-layout-look');
    const lookName = () => look.locator('.dl-ll-name').textContent().catch(() => '');
    check('layout', 'space opens the large preview of the focused tile', await look.count() === 1 && (await lookName()).endsWith(ring[1]), await lookName());
    const box = await look.locator('.dl-ll-slide').boundingBox();
    check('layout', 'as large as the window allows, at the deck\'s ratio', !!box && box.width > 900 && Math.abs(box.width / box.height - 16 / 9) < 0.02, JSON.stringify(box));
    check('layout', 'the slide is drawn in it', await look.locator('.dl-ll-slide section').count() === 1);
    await page.keyboard.press('ArrowRight'); await wait(300);
    check('layout', '→ shows the next tile, and the row follows', (await lookName()).endsWith(ring[2 % ring.length])
      && (await page.locator('.dl-lp-cell.dl-lp-focus').getAttribute('aria-label')) === `layout ${ring[2 % ring.length]}`, await lookName());
    await page.keyboard.press('ArrowLeft'); await wait(300);
    await page.keyboard.press(' '); await wait(250);
    check('layout', 'space goes back to the row, on the same tile', await look.count() === 0 && await page.locator('.decklight-layout-picker').count() === 1
      && (await page.locator('.dl-lp-cell.dl-lp-focus').getAttribute('aria-label')) === `layout ${ring[1]}`);
    check('layout', 'the hint names it', /space: larger preview/.test(await page.locator('.dl-lp-foot').textContent()));
    await page.keyboard.press(' '); await wait(300);
    await page.keyboard.press('Escape'); await wait(250);
    check('layout', 'Esc closes the preview, and the picker stays', await look.count() === 0 && await page.locator('.decklight-layout-picker').count() === 1);
    await page.keyboard.press('Escape'); await wait(250);
    check('layout', 'a second Esc closes the picker', await page.locator('.decklight-layout-picker').count() === 0);
    check('layout', 'the large preview writes nothing', text.read() === original && saves() === was);
    await page.click('.eb-layout'); await wait(600);
    await page.keyboard.press('ArrowRight'); await wait(250);
    await page.keyboard.press('Enter'); await wait(1500);
    check('layout', '⏎ writes the layout into the file', new RegExp(`<section data-layout="${ring[1]}">`).test(text.read()), (text.read().match(/<section[^>]*>/) ?? [''])[0]);
    check('layout', 'one write', saves() - was === 1, saves() - was);
    check('layout', 'the bar names it', (await page.locator('.eb-layout .eb-label').textContent()) === `Layout · ${ring[1]}`);
    await page.keyboard.press(`${MOD}+z`); await wait(1500);
    check('layout', 'one undo takes it back', text.read() === original);
    // ⏎ in the large preview chooses, as on the tile: one write, one undo
    const before = saves();
    await page.click('.eb-layout'); await wait(600);
    await page.keyboard.press('ArrowRight'); await wait(250);
    await page.keyboard.press(' '); await wait(400);
    await page.keyboard.press('Enter'); await wait(1500);
    check('layout', '⏎ in the large preview writes that layout, once', new RegExp(`<section data-layout="${ring[1]}">`).test(text.read()) && saves() - before === 1, saves() - before);
    check('layout', 'and closes it', await page.locator('.decklight-layout-look, .decklight-layout-picker').count() === 0);
    await page.keyboard.press(`${MOD}+z`); await wait(1500);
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
        await page.waitForSelector(ACTIVE, { timeout: 15000 });
        pages.push(page);
      }
      await wait(1500);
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
      const seen = await pages[0].waitForFunction((sel) => /Alpha, edited/.test(document.querySelector(sel)?.textContent ?? ''), ACTIVE, { timeout: 6000 }).then(() => true, () => false);
      check('tabs', 'the first tab still hears the file change', seen);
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
