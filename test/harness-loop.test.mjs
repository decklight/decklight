// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// One mode that never reports is a FAIL line for that mode, not the end of the
// harness (#1156): resultsFrom returns a failed result instead of exiting, and
// engine-render goes on to the modes after it and prints its summary.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dumpDom, resultsFrom, resultsOrExit, modeResults, NO_MARKER } from './harness.mjs';

const here = dirname(fileURLToPath(import.meta.url));

test('harness: a page with no results marker is a failed result, and the process carries on', () => {
  const r = resultsFrom('<html><body><pre id="test-sink"></pre></body></html>', 'ENGINE', 'mode=contextmenu');
  assert.equal(r.PASS, false);
  assert.equal(r.crashed, true);
  assert.equal(r.exception, `${NO_MARKER} (mode=contextmenu)`);
  // still here: had it called process.exit, node:test would have reported this file as cancelled
});

test('harness: a page with its marker gives back the object it wrote', () => {
  const html = '<pre id="test-sink">DECKLIGHT-ENGINE-RESULTS {"PASS":true,"opened":true}</pre>';
  assert.deepEqual(resultsFrom(html, 'ENGINE'), { PASS: true, opened: true });
  assert.deepEqual(resultsOrExit(html, 'ENGINE'), { PASS: true, opened: true });
});

test('harness: a page reporting its own timedOut is not taken for a hung dump', () => {
  // narration's livetimeout mode reports timedOut: true when it passes
  const r = resultsFrom('<pre>DECKLIGHT-NARRATION-RESULTS {"timedOut":true,"PASS":true}</pre>', 'NARRATION');
  assert.equal(r.PASS, true);
  assert.equal(r.hung, undefined);
});

test('harness: resultsOrExit says what it always said and exits 1', () => {
  const url = pathToFileURL(join(here, 'harness.mjs')).href;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { resultsOrExit } from ${JSON.stringify(url)}; resultsOrExit('<p></p>', 'STRICT', 'a deck'); console.log('carried on');`],
  { encoding: 'utf8' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /^strict-render: no results marker found in rendered DOM \(a deck\)$/m);
  assert.doesNotMatch(res.stdout, /carried on/);
});

test('harness: a Chrome that cannot start is a failed result naming it, not a throw', async () => {
  const was = process.env.CHROME;
  process.env.CHROME = join(here, 'no-such-chrome.exe');
  try {
    const r = await modeResults('file:///nowhere.html', { who: 'test' }, 'ENGINE', 'mode=x');
    assert.equal(r.PASS, false);
    assert.equal(r.crashed, true);
    assert.match(r.exception, /\(mode=x\)$/);
  } finally {
    if (was === undefined) delete process.env.CHROME; else process.env.CHROME = was;
  }
});

test('engine-render: one mode that dies before reporting fails alone, and the modes after it still run', async (t) => {
  const { findChrome } = await import('../tools/chrome.mjs');
  if (!findChrome() || !existsSync(join(here, '..', 'dist', 'decklight.js'))) { t.skip('needs Chrome and a built dist/'); return; }
  const res = spawnSync(process.execPath, [join(here, 'engine-render.mjs'), 'a11y', 'contextmenu', 'commit', '--crash=contextmenu'],
    { encoding: 'utf8', timeout: 300_000 });
  const lines = res.stdout.split('\n');
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.ok(lines.some((l) => /^ok\s+a11y\b/.test(l)), res.stdout);
  assert.ok(lines.some((l) => /^FAIL contextmenu\b.*no results marker found in rendered DOM/.test(l)), res.stdout);
  assert.ok(lines.some((l) => /^ok\s+commit\b/.test(l)), res.stdout);
  assert.match(res.stdout, /engine-render: 3 mode\(s\) in /);
  assert.match(res.stderr, /engine-render: FAILED/);
});

// One browser serves every page now (#1157), so what a process per page gave
// for free has to be shown: a mode's storage never reaches the next, in either
// order, and a page that never finishes is closed alone.
const chromeAndPage = async (t) => {
  const { findChrome } = await import('../tools/chrome.mjs');
  if (!findChrome()) { t.skip('needs Chrome'); return null; }
  const dir = mkdtempSync(join(tmpdir(), 'decklight-harness-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'storage.html');
  writeFileSync(file, `<!doctype html><body><script>
const mode = new URLSearchParams(location.search).get('mode');
if (mode === 'spin') for (;;) {}
const found = localStorage.getItem('decklight-shared');
localStorage.setItem('decklight-shared', mode);
document.body.insertAdjacentHTML('beforeend', '<pre>DECKLIGHT-STORE-RESULTS ' + JSON.stringify({ PASS: true, found }) + '</pre>');
</script></body>`);
  return pathToFileURL(file).href;
};

test('harness: a page never sees the storage the page before it wrote, in either order', async (t) => {
  const url = await chromeAndPage(t);
  if (!url) return;
  const opts = { fileAccess: true, budget: 1000, who: 'test' };
  for (const [first, second] of [['a', 'b'], ['b', 'a']]) {
    const one = await modeResults(`${url}?mode=${first}`, opts, 'STORE');
    const two = await modeResults(`${url}?mode=${second}`, opts, 'STORE');
    assert.equal(one.PASS, true, JSON.stringify(one));
    assert.equal(one.found, null, `${first} found ${one.found}`);
    assert.equal(two.found, null, `${second} found what ${first} wrote`);
  }
});

test('harness: a page that never finishes is a hung result, and the next page still renders', async (t) => {
  const url = await chromeAndPage(t);
  if (!url) return;
  const stuck = await modeResults(`${url}?mode=spin`, { fileAccess: true, budget: 1000, timeout: 3000, who: 'test' }, 'STORE', 'spin');
  assert.equal(stuck.PASS, false);
  assert.equal(stuck.hung, true);
  assert.match(stuck.exception, /^timed out after 3s \(spin\)$/);
  const next = await modeResults(`${url}?mode=after`, { fileAccess: true, budget: 1000, who: 'test' }, 'STORE');
  assert.equal(next.PASS, true, JSON.stringify(next));
});

// Every harness page was written against the window `--dump-dom` gives it, and
// a Chrome release can change what a window opened over CDP gets: Chrome 159
// added an infobar that took 56px off the height and failed two modes on CI
// only (#1157). Asked of whatever Chrome this machine has, every run.
test('harness: a page sees the same viewport as it did under --dump-dom', async (t) => {
  const url = await chromeAndPage(t);
  if (!url) return;
  const file = fileURLToPath(url).replace(/storage\.html$/, 'size.html');
  writeFileSync(file, `<!doctype html><body><script>
document.body.insertAdjacentHTML('beforeend', '<pre>DECKLIGHT-SIZE-RESULTS ' + JSON.stringify({ PASS: true, w: innerWidth, h: innerHeight }) + '</pre>');
</script></body>`);
  const size = pathToFileURL(file).href;
  const was = resultsFrom(dumpDom(size, { budget: 500, quietStderr: true }), 'SIZE');
  const now = await modeResults(size, { budget: 500 }, 'SIZE');
  assert.deepEqual([now.w, now.h], [was.w, was.h]);
});
