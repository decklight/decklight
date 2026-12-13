#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * An imported deck has to actually present.
 *
 * The unit tests prove the XML maps to the markup we intended. They cannot
 * prove the markup is a deck the runtime accepts — a mis-nested list, a stray
 * tag from someone else's file, or a slide too full to fit are all things that
 * only show up once a browser has the file. So: convert the fixture for real,
 * open it, and ask the engine what it got.
 *
 * `[data-overflow]` is asserted absent for the same reason the authoring skill
 * tells agents to assert it: an imported slide that silently clips is the exact
 * failure an importer is most likely to introduce, since the content was laid
 * out for somebody else's template.
 */
import { execFileSync } from 'node:child_process';
import fs, { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dumpPage, resultsOrExit } from './harness.mjs';
import { linkRuntime } from '../cli/runtime-link.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, '../cli/decklight.mjs');
const FIXTURE = path.resolve(here, 'fixtures/sample.pptx');

const dir = mkdtempSync(path.join(tmpdir(), 'decklight-import-render-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const deck = path.join(dir, 'imported.html');
execFileSync('node', [CLI, 'import', FIXTURE, '-o', deck], { stdio: ['ignore', 'ignore', 'ignore'] });
// The imported deck is slides plus a configuration block (#520): served, the
// package's runtime is referenced into it on the way out (`linkRuntime`, the
// same function the servers apply); loaded over file:// as this harness does,
// those references must be beside it — exactly what a person gets by copying
// decklight's own files next to the deck. The default output shape is what
// renders here, not --inline.
const pkg = path.resolve(here, '..');
for (const [from, to] of [['dist/decklight.js', 'decklight.js'], ['dist/decklight.css', 'decklight.css'], ['themes/midnight.css', 'themes/midnight.css']]) {
  fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
  fs.copyFileSync(path.join(pkg, from), path.join(dir, to));
}

// The probe rides in the deck the importer actually wrote — no second
// template. It goes in at the LAST </body>: the inlined runtime contains that
// string too, and a naive replace injects the probe into the middle of the
// engine's own source, which breaks the page in a way that looks like the
// importer's fault.
const source = linkRuntime(readFileSync(deck, 'utf8'));
const at = source.lastIndexOf('</body>');
const html = (source.slice(0, at) + `<pre id="test-sink">running…</pre>
<script>
const errors = [];
window.addEventListener('error', (e) => errors.push(String(e.message)));
const warns = [];
const realWarn = console.warn.bind(console);
console.warn = (...a) => { warns.push(a.join(' ')); realWarn(...a); };
setTimeout(() => {
  const root = document.querySelector('.decklight');
  const sections = [...document.querySelectorAll('.decklight-stage > section')];
  // walk the whole deck: overflow is stamped on activation, so a slide nobody
  // visits is a slide nobody checked
  const deckApi = root && root.__decklight; // the deck booted itself from its configuration block
  for (let i = 1; i <= sections.length; i++) deckApi.goto(i, 999);
  setTimeout(() => {
    document.getElementById('test-sink').textContent = 'DECKLIGHT-IMPORT-RESULTS ' + JSON.stringify({
      slides: sections.length,
      // HIDDEN_SLIDES: the fixture's hidden slide is KEPT, marked, and never landed on
      hidden: sections.filter((s) => s.hasAttribute('data-hidden')).length,
      landedOnHidden: (() => { deckApi.goto(sections.length, 0); return sections[deckApi.state.slide - 1].hasAttribute('data-hidden'); })(),
      titleIsH1: !!sections[0].querySelector('h1'),
      notes: sections.filter((s) => s.querySelector('aside.notes')).length,
      buildList: !!document.querySelector('ul[data-build]'),
      nestedInsideLi: !!document.querySelector('li > ul > li'),
      table: !!document.querySelector('table th'),
      // SmartArt crossed as a real diagram: drawn, themed, and with its ids
      // namespaced by the engine — an arrow marker referenced by a raw #id
      // would be repainted by whichever inline svg defined that id last.
      diagram: !!document.querySelector('section svg rect'),
      diagramSteps: sections[2].querySelectorAll('svg rect').length,
      // the OTHER kind: boxes and arrows somebody drew, on their own slide
      drawn: sections[3].querySelectorAll('svg rect, svg ellipse').length,
      drawnArrows: sections[3].querySelectorAll('svg line').length,
      drawnNoStrayBullets: !sections[3].querySelector('ul, ol'),
      diagramThemed: (() => {
        const r = document.querySelector('section svg rect');
        return !!r && getComputedStyle(r).fill !== 'none' && !/^(rgb\(0, 0, 0\))?$/.test(getComputedStyle(r).fill);
      })(),
      diagramIdsNamespaced: (() => {
        const m = document.querySelector('section svg marker');
        return !!m && m.id !== 'dgm-arrow' && m.id.endsWith('dgm-arrow');
      })(),
      imageInlined: (document.querySelector('img') || {}).src?.startsWith('data:') ?? false,
      overflow: [...document.querySelectorAll('[data-overflow]')].length,
      errors: errors.length ? errors.join(' | ') : 'none',
      overflowWarns: warns.filter((w) => /overflows/.test(w)).length,
    });
  }, 200);
}, 300);
</script>` + source.slice(at));
const probe = path.join(dir, 'probe.html');
writeFileSync(probe, html);

// resultsOrExit anchors on the `{` that must follow the marker, so it reads the
// <pre> the page filled in rather than the script source that names the marker
const dom = await dumpPage(`file://${probe}`, { fileAccess: true, budget: 6000, quietStderr: true, who: 'import-render' });
const r = resultsOrExit(dom, 'IMPORT', 'the converted fixture');

let bad = 0;
const check = (label, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label.padEnd(38)} ${got}${ok ? '' : ` (expected ${want})`}`);
};

check('slides, the hidden one kept (HIDDEN_SLIDES)', r.slides, 5);
check('exactly one carries data-hidden', r.hidden, 1);
check('a jump onto the hidden one lands beside it', r.landedOnHidden, false);
check('the title slide is an h1', r.titleIsH1, true);
check('speaker notes came across', r.notes, 1);
check('the build list steps', r.buildList, true);
check('sublists nest inside their <li>', r.nestedInsideLi, true);
check('the table has a header row', r.table, true);
check('SmartArt came across as a diagram', r.diagram, true);
check('one box per step', r.diagramSteps, 4);
check('a drawn diagram keeps its shapes', r.drawn, 3);
check('…and the arrows between them', r.drawnArrows, 2);
check('…with the words in the boxes, not beside them', r.drawnNoStrayBullets, true);
check('the diagram takes the theme', r.diagramThemed, true);
check('its ids are namespaced by the engine', r.diagramIdsNamespaced, true);
check('the image is inlined as data:', r.imageInlined, true);
check('no slide overflows', r.overflow, 0);
check('the engine never warned about overflow', r.overflowWarns, 0);
check('no runtime errors', r.errors, 'none');

if (bad) { console.error('import-render: FAILED'); process.exit(1); }
console.log('import-render: PASS');
