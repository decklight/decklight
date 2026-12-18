#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * A design system's drawing rules, measured on the slide (SPEC
 * DESIGN_SYSTEM_RULES, #1403), as a browser lays it out.
 *
 * A deck held to a design system that states weights, a corner, a border and
 * no shadows: the print view marks each slide with what the DECK drew
 * outside them (`data-drawing`), which is what `decklight check` reads; the
 * live deck's Check deck… lists the same rows, with the edits a quick fix
 * would make; and those edits, applied to the file, clear the rows.
 *
 * What only a render can show: an SVG corner judged at the size it reaches
 * on the slide (`rx="9"` in a diagram scaled up is not 9 px), a weight where
 * the cascade leaves it, and whose value it is (the theme's 700 on a heading
 * is not the deck's to fix).
 */
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dumpPage, resultsOrExit } from './harness.mjs';
import { renderFindings } from '../cli/check.mjs';
import { applyDrawingFixes } from '../cli/drawing-fixes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const dir = mkdtempSync(path.join(tmpdir(), 'decklight-drawing-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));

const RULES = { frameWidth: 1920, weights: [400, 500, 600, 800], radius: 4, stroke: 2, shadow: 'none', box: 'acme-tile' };
const META = { name: 'acme', version: '1.0.0', title: 'Acme', palette: [], recommendedThemes: [], recommendedFonts: [], templates: [] };

const deckFile = ({ rules = RULES, config = '' } = {}) => {
  const file = path.join(dir, `deck-${rules ? 'rules' : 'none'}${config ? '-unlocked' : ''}.html`);
  writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${path.join(root, 'dist/decklight.css')}">
<link rel="stylesheet" href="${path.join(root, 'themes/aurora.css')}">
<style data-design-system="acme" data-design-system-version="1.0.0">
.decklight .acme-tile { border: 1px solid currentColor; border-radius: 2px; font-weight: 600; }
.decklight .acme-heavy { font-weight: 900; }
</style>
<script type="application/json" data-design-system-meta="acme">${JSON.stringify({ ...META, ...(rules ? { rules } : {}) })}</script>
<template data-design-system-templates="acme"></template>
<style>
.callout { border: 3px solid currentColor; border-radius: 12px; box-shadow: 0 4px 12px rgba(0, 0, 0, .4); font-weight: 700; }
</style>
</head>
<body><div class="decklight">
<section><h1>Cover</h1><p class="acme-heavy">The design system's own 900</p></section>
<section><h2>Request path</h2>
<svg viewBox="0 0 640 360" id="diagram">
  <rect id="gateway" x="40" y="40" width="200" height="80" rx="9" fill="none" stroke="currentColor" stroke-width="3"/>
  <text id="gateway-label" x="120" y="80" text-anchor="middle" dominant-baseline="central" font-weight="700" fill="currentColor">Gateway</text>
  <rect id="cache" x="320" y="40" width="200" height="80" rx="1" fill="none" stroke="currentColor" stroke-width="1"/>
  <text id="cache-label" x="420" y="80" text-anchor="middle" dominant-baseline="central" fill="currentColor">Cache</text>
  <rect id="pill" x="40" y="200" width="200" height="40" rx="20" fill="none" stroke="currentColor" stroke-width="1"/>
  <rect id="hairline" x="320" y="200" width="200" height="80" fill="none" stroke="currentColor" stroke-width="1" vector-effect="non-scaling-stroke"/>
</svg></section>
<section><h2>Boxes</h2>
<p>Plain, with <b id="bold">bold words</b> and <span id="heavy" style="font-weight: 700">a heavy span</span>.</p>
<div class="callout" id="callout">A callout from the deck's own stylesheet</div>
<div id="inline" style="border: 4px solid currentColor; border-radius: 10px; padding: 8px">Styled in place</div>
<div class="acme-tile">The brand's own tile</div></section>
<section><h2>On brand</h2>
<p>Words at <span style="font-weight: 600">an allowed weight</span>.</p>
<svg viewBox="0 0 640 200"><rect x="220" y="40" width="200" height="80" rx="1" fill="none" stroke="currentColor" stroke-width="0.8"/>
<text x="320" y="80" text-anchor="middle" dominant-baseline="central" fill="currentColor">Centred</text></svg></section>
</div>
<pre id="test-sink">running…</pre>
<script src="${path.join(root, 'dist/decklight.js')}"></script>
<script>
const deck = Decklight.init({ hash: true, transition: 'none'${config} });
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const out = { url: location.search };
const drawing = () => deck.check().filter((f) => /^(type-weight|box-)/.test(f.rule)).map((f) => ({ rule: f.rule, level: f.level, slide: f.slide, message: f.message, edits: f.drawingEdits ?? null }));
(async () => {
  await wait(400);
  // the scale the diagram's own units reach on the slide, in deck units
  const svg = document.getElementById('diagram');
  out.width = deck.config.width;
  if (!location.search) {
    deck.goto(2, 0); await wait(200);
    const sec = svg.closest('section');
    out.scale = svg.getBoundingClientRect().width / 640 / (sec.getBoundingClientRect().width / sec.offsetWidth);
    out.rows = drawing();
    // what the quick fixes would write, written here as the server would: the rows go
    for (const row of out.rows) {
      for (const e of row.edits ?? []) {
        const top = deck._sections[e.slide - 1].children[e.index];
        const el = e.path.reduce((n, i) => n.children[i], top);
        out.addressed = (out.addressed ?? []).concat(el.tagName.toLowerCase() === e.tag);
        if (e.kind === 'attr') el.setAttribute(e.name, e.value); else el.style.setProperty(e.name, e.value);
      }
    }
    out.after = drawing();
  }
  document.getElementById('test-sink').textContent = 'DECKLIGHT-DRAWING-RESULTS ' + JSON.stringify(out);
})();
</script></body></html>`);
  return file;
};

let bad = 0;
const check = (label, ok, detail) => {
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label.padEnd(72)} ${detail}`);
};
const dump = (file, query) => dumpPage(`file://${file}${query}`, { fileAccess: true, budget: 6000, quietStderr: true, who: 'drawing-rules-render' });
const by = (list, rule, slide) => list.find((f) => f.rule === rule && f.slide === slide);
// the page reports through a <pre>, so its words come back as markup
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const read = (r) => { for (const list of [r.rows, r.after]) for (const f of list ?? []) f.message = unesc(f.message); return r; };
// print and the live stage lay a diagram out at slightly different sizes: the same words, other figures
const figures = (s) => s.replace(/[\d.]+/g, 'N');
const num = (text, re) => Number(re.exec(text ?? '')?.[1]);

// ── the print view: what `decklight check` reads ─────────────────────────────
{
  const file = deckFile();
  const html = await dump(file, '?print');
  resultsOrExit(html, 'DRAWING', '?print');
  const found = renderFindings(html, { slides: 4 }).filter((f) => /^(type-weight|box-)/.test(f.rule));
  const said = (rule, slide) => by(found, rule, slide)?.message ?? '';
  check('print: a cover on the theme\'s weight and the design system\'s own is not reported', !found.some((f) => f.slide === 1), found.filter((f) => f.slide === 1).map((f) => f.rule).join() || 'none');
  check('print: a weight an SVG attribute sets is named with its source', /“Gateway” at 700 \(font-weight="700" on <text>\) — acme draws 400, 500, 600 or 800/.test(said('type-weight', 2)), said('type-weight', 2));
  const corner = num(said('box-radius', 2), /has ([\d.]+) px corners/);
  const scaled = num(said('box-radius', 2), /scaled ([\d.]+)×/);
  check('print: an SVG corner is judged at the size it reaches on the slide', scaled > 1 && Math.abs(corner - 9 * scaled * 1.5) < 0.6 && /rx="9"/.test(said('box-radius', 2)), said('box-radius', 2));
  check('print: only the corner over the limit is named: not the small one, not the pill', !/Cache|and \d+ more/.test(said('box-radius', 2)) && said('box-radius', 2).split('<rect>').length === 2, said('box-radius', 2));
  const border = num(said('box-stroke', 2), /has a border of ([\d.]+) px/);
  check('print: an SVG border is judged at its size on the slide, a non-scaling one at its own', Math.abs(border - 3 * scaled * 1.5) < 0.6 && said('box-stroke', 2).split(' has a ').length === 2, said('box-stroke', 2));
  check('print: a label off its box\'s centre is a hint, one centred is not', by(found, 'box-align', 2)?.level === 'hint' && /“Gateway” sits [\d.]+ px left of/.test(said('box-align', 2)) && !/Cache/.test(said('box-align', 2)), said('box-align', 2));
  check('print: boxes with text drawn by hand point at the box component, as a hint', by(found, 'box-component', 2)?.level === 'hint' && /2 boxes with text are drawn by hand — acme has a box component, class="acme-tile"/.test(said('box-component', 2)), said('box-component', 2));
  check('print: <b>, a style attribute and the deck\'s <style> are each named as the source', /\(<b>\)/.test(said('type-weight', 3)) && /style on <span>/.test(said('type-weight', 3)) && /the deck's <style>/.test(said('type-weight', 3)), said('type-weight', 3));
  check('print: HTML corners and borders in frame pixels, by source', /\.callout .* has 18 px corners \(the deck's <style>\)/.test(said('box-radius', 3)) && /has 15 px corners \(style on <div>\)/.test(said('box-radius', 3))
    && /has a border of 4\.5 px/.test(said('box-stroke', 3)) && /has a border of 6 px/.test(said('box-stroke', 3)), `${said('box-radius', 3)} | ${said('box-stroke', 3)}`);
  check('print: a shadow from the deck\'s stylesheet is reported', /\.callout .* has box-shadow \(the deck's <style>\) — acme draws no shadows/.test(said('box-shadow', 3)), said('box-shadow', 3));
  check('print: the four that are drawn wrong warn', ['type-weight', 'box-radius', 'box-stroke', 'box-shadow'].every((r) => by(found, r, 3)?.level === 'warn'), found.filter((f) => f.slide === 3).map((f) => `${f.rule}:${f.level}`).join(' '));
  check('print: a slide that keeps to the rules carries nothing', !found.some((f) => f.slide === 4), found.filter((f) => f.slide === 4).map((f) => f.message).join(' | ') || 'none');

  // ── the live deck: the same rows, and the edits a quick fix makes
  const r = read(resultsOrExit(await dump(file, ''), 'DRAWING', 'live'));
  const live = (rule, slide) => by(r.rows, rule, slide);
  check('live: Check deck… lists the same findings, in the same words', found.every((f) => figures(live(f.rule, f.slide)?.message ?? '') === figures(f.message)) && r.rows.length === found.length,
    `${r.rows.length} rows live, ${found.length} in print`);
  const rx = live('box-radius', 2)?.edits?.find((e) => e.name === 'rx');
  check('live: the corner fix writes an rx that comes out at the limit at the diagram\'s scale', !!rx && Number(rx.value) * r.scale * 1.5 <= 4.001 && Number(rx.value) * r.scale * 1.5 > 3.6, `rx ${rx?.value} × ${r.scale.toFixed(3)} × 1.5 = ${(Number(rx?.value) * r.scale * 1.5).toFixed(2)}`);
  const sw = live('box-stroke', 2)?.edits?.[0];
  check('live: the border fix does the same for stroke-width', sw?.name === 'stroke-width' && Number(sw.value) * r.scale * 1.5 <= 2.001, `stroke-width ${sw?.value}`);
  const fw = live('type-weight', 2)?.edits?.[0];
  check('live: the weight fix takes the nearest weight, the heavier on a tie', fw?.kind === 'attr' && fw.value === '800', JSON.stringify(fw));
  check('live: a fix rewrites attributes only: the deck\'s <style> and <b> are left to the agent',
    live('type-weight', 3).edits.length === 1 && live('type-weight', 3).edits[0].kind === 'style' && live('box-radius', 3).edits.length === 1 && !live('box-shadow', 3).edits && !live('box-align', 2).edits,
    `${live('type-weight', 3).edits.length} weight, ${live('box-radius', 3).edits.length} corner`);
  check('live: every edit addresses the element it measured', r.addressed.every(Boolean), `${r.addressed.length} edits`);
  const left = (rule, slide) => by(r.after, rule, slide);
  check('live: with the fixes in, the diagram\'s rows are gone, without a reload', !left('type-weight', 2) && !left('box-radius', 2) && !left('box-stroke', 2), r.after.filter((f) => f.slide === 2).map((f) => f.rule).join() || 'none');
  check('live: …and what the deck\'s <style> and <b> set stays on its row, with no quick fix', !!left('type-weight', 3) && !left('type-weight', 3).edits && /\(<b>\)/.test(left('type-weight', 3).message) && !/style on/.test(left('type-weight', 3).message)
    && !!left('box-radius', 3) && !left('box-radius', 3).edits, left('type-weight', 3)?.message ?? 'gone');

  // ── the same edits on the FILE, as the server applies them
  const before = readFileSync(file, 'utf8');
  const fixed = ['type-weight', 'box-radius', 'box-stroke'].reduce((html2, rule) => applyDrawingFixes(html2, rule, r.rows.filter((f) => f.rule === rule).flatMap((f) => f.edits ?? [])).html, before);
  check('file: the fixes land on the elements the page measured', new RegExp(`id="gateway"[^>]*rx="${rx.value}"`).test(fixed) && new RegExp(`id="gateway"[^>]*stroke-width="${sw.value}"`).test(fixed)
    && /id="gateway-label"[^>]*font-weight="800"/.test(fixed) && /id="heavy" style="font-weight: 800"/.test(fixed) && /id="cache"[^>]*rx="1"/.test(fixed), 'gateway, its label, the heavy span');
  const was = before.split('\n'); const now = fixed.split('\n');
  // each line that changed, by the last id on it (the heavy span shares its line with the <b>)
  const moved = now.map((line, i) => (line === was[i] ? null : [...line.matchAll(/id="([\w-]+)"/g)].at(-1)?.[1] ?? '?')).filter(Boolean);
  check('file: nothing else in the file moves', now.length === was.length && moved.join() === 'gateway,gateway-label,heavy,inline', moved.join());
}

// ── a deck with no rules, or one that stands its brand down, is not measured ─
for (const [label, opts] of [['a design system that states no rules', { rules: null }], ['"brandThemesOnly": false', { config: ', brandThemesOnly: false' }]]) {
  const file = deckFile(opts);
  const html = await dump(file, '?print');
  const r = read(resultsOrExit(await dump(file, ''), 'DRAWING', label));
  check(`${label}: no mark in print, no row live`, !/data-drawing=/.test(html) && r.rows.length === 0, `${(html.match(/data-drawing=/g) ?? []).length} marks, ${r.rows.length} rows`);
}

if (bad) {
  console.error(`\ndrawing-rules-render: ${bad} check${bad === 1 ? '' : 's'} failed`);
  process.exit(1);
}
console.log('\ndrawing-rules-render: all checks passed');
