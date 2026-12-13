// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// One mode that never reports is a FAIL line for that mode, not the end of the
// harness (#1156): resultsFrom returns a failed result instead of exiting, and
// engine-render goes on to the modes after it and prints its summary.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resultsFrom, resultsOrExit, modeResults, NO_MARKER } from './harness.mjs';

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

test('harness: a Chrome that cannot start is a failed result naming it, not a throw', () => {
  const was = process.env.CHROME;
  process.env.CHROME = join(here, 'no-such-chrome.exe');
  try {
    const r = modeResults('file:///nowhere.html', { who: 'test' }, 'ENGINE', 'mode=x');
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
