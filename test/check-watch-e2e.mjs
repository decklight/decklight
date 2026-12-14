// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `decklight check --watch` against a REAL Chrome: persistentRenderer opens one
// page through tools/cdp.mjs (Node 22's WebSocket client) and keeps it across
// runs. test/check-watch.test.mjs injects a fake opener, so without this file
// nothing ever drives that page. Run by hand — `node test/check-watch-e2e.mjs`
// — and in CI by the `video + cdp end to end` step of `unit tests · Ubuntu ·
// node 24`. With no Chrome it says SKIP and exits 0, except when CI is set: a
// gating job that skipped would be a green tick for nothing.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome } from '../tools/chrome.mjs';
import { persistentRenderer } from '../cli/check-watch.mjs';
import { checkOnce } from '../cli/check.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skip = (why) => {
  console.log(`check-watch-e2e: SKIP — ${why}`);
  process.exit(process.env.CI ? 1 : 0);
};
const bin = findChrome();
if (!bin) skip('no Chrome found (install one, or point $CHROME at it)');

const dir = mkdtempSync(join(tmpdir(), 'check-watch-e2e-'));
const src = join(dir, 'deck.html');
const href = (p) => pathToFileURL(join(root, p)).href;
// Slide two holds far more than a slide can: only a rendered page can say so
// (engine.js checkOverflow stamps data-overflow), so the finding proves the
// page was opened, loaded the runtime and was read back.
const deck = (items) => `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${href('dist/decklight.css')}"></head><body>
<div class="decklight">
  <section><h2>One</h2><p>Fits.</p></section>
  <section><h2>Two</h2><ul>${Array.from({ length: items }, (_, i) => `<li>point ${i + 1}</li>`).join('')}</ul></section>
</div>
<script src="${href('dist/decklight.js')}"></script>
<script>Decklight.init();</script></body></html>`;

const renderer = persistentRenderer(bin);
const render = (url, wait) => renderer.render(url, wait);
try {
  writeFileSync(src, deck(60));
  const first = await checkOnce(src, 'deck.html', { render, wait: 3000 });
  const rules = (r) => r.findings.map((f) => `${f.rule}@${f.slide ?? '-'}`);
  assert.equal(first.slides, 2);
  assert.ok(!first.findings.some((f) => f.rule === 'render-failed' || f.rule === 'not-rendered'),
    `the page rendered (${rules(first)})`);
  assert.ok(first.findings.some((f) => f.rule === 'overflow' && f.slide === 2),
    `slide two is found clipped (${rules(first)})`);

  // the save a watch reacts to: the same page, checked again
  writeFileSync(src, deck(2));
  const second = await checkOnce(src, 'deck.html', { render, wait: 3000 });
  assert.ok(!second.findings.some((f) => f.rule === 'overflow' || f.rule === 'render-failed'),
    `after the fix nothing is clipped (${rules(second)})`);
  console.log('check-watch-e2e: OK — one Chrome over CDP found the clipped slide, then saw it fixed');
} finally {
  await renderer.close();
  rmSync(dir, { recursive: true, force: true });
}
