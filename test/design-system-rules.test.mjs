// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// A design system's drawing rules (SPEC DESIGN_SYSTEM_RULES, #1403): the
// `rules` block of the manifest, the gate that holds the package itself to
// it, what `decklight check` reads of the runtime's marks, and the quick
// fixes' closed set. What a browser measures is test/drawing-rules-render.mjs;
// this is everything decidable without one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackage, readManifest } from '../shared/design-system-format.mjs';
import {
  rulesOf, rulesShapeProblems, nearestWeight, weightNumber, fontShorthandWeight, isPillCorner, withinLimit, framePerUnit,
  declarationProblem, encodeDrawing, readDrawing, drawingMessage,
} from '../shared/design-system-rules.mjs';
import { readPackage, reportLines } from '../cli/design-system.mjs';
import { designSystemMeta } from '../cli/design-system-refs.mjs';
import { renderFindings, checkEntry } from '../cli/check.mjs';
import { applyDrawingFixes } from '../cli/drawing-fixes.mjs';
import { BATCH_RULES } from '../cli/check-fixes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(here, 'fixtures', 'design-systems');
const RULES = { weights: [400, 500, 600, 800], radius: { max: 4 }, stroke: { max: 2 }, shadow: 'none' };

/** A fixture package in memory with `rules` in its manifest, and `css` appended to its stylesheet. */
const withRules = (name, rules, { css = '', manifest = (m) => m } = {}) => {
  const { files } = readPackage(path.join(FIX, name));
  const copy = new Map([...files].map(([k, v]) => [k, { ...v }]));
  const m = manifest({ ...JSON.parse(copy.get('design-system.json').text), ...(rules === undefined ? {} : { rules }) });
  const text = JSON.stringify(m, null, 2);
  copy.get('design-system.json').text = text;
  if (css) copy.get('design-system.css').text += `\n${css}\n`;
  return { manifest: text, files: copy };
};
const ruleIds = (r) => r.problems.map((p) => p.rule);

// ── the manifest block ───────────────────────────────────────────────────────

test('rules: every key is optional, and a package that states none is unchanged', () => {
  assert.deepEqual(rulesShapeProblems({}), []);
  assert.equal(rulesOf({}), null);
  assert.equal(rulesOf({ rules: {} }), null);
  const r = checkPackage(withRules('ok', undefined));
  assert.equal(r.ok, true);
  assert.equal(r.summary.rules, null);
  assert.ok(!('rules' in designSystemMeta({ manifest: JSON.parse(withRules('ok', undefined).manifest), summary: r.summary })));
});

test('rules: normalised, frame width 1920 unless stated, weights in order', () => {
  assert.deepEqual(rulesOf({ rules: { weights: [600, 400], radius: { max: 4 } } }),
    { frameWidth: 1920, weights: [400, 600], radius: 4, stroke: null, shadow: null, box: null });
  assert.equal(rulesOf({ rules: { frameWidth: 1280, stroke: { max: 2 } } }).frameWidth, 1280);
  assert.equal(framePerUnit({ frameWidth: 1920 }), 1.5);
  assert.equal(framePerUnit({ frameWidth: 1280 }), 1);
});

test('rules: a malformed block is refused as manifest-field, each key saying what it takes', () => {
  const bad = [
    [{ weights: [] }, /weights must be/],
    [{ weights: [400, 400] }, /weights must be/],
    [{ weights: [0, 400] }, /weights must be/],
    [{ weights: ['bold'] }, /weights must be/],
    [{ radius: 4 }, /radius must be \{ "max"/],
    [{ radius: { max: -1 } }, /radius must be/],
    [{ stroke: { max: '2' } }, /stroke must be/],
    [{ frameWidth: 0 }, /frameWidth must be/],
    [{ shadow: 'soft' }, /shadow states one thing, "none"/],
    [{ box: 'cf tile' }, /box must be the class/],
    [{ weigths: [400] }, /"weigths" is not a rule/],
    [[400], /rules must be an object/],
  ];
  for (const [rules, said] of bad) {
    const { problems } = readManifest(withRules('ok', rules).manifest);
    const p = problems.find((x) => x.rule === 'manifest-field' && said.test(x.msg));
    assert.ok(p, `${JSON.stringify(rules)} → ${problems.map((x) => x.msg).join(' | ')}`);
    assert.equal(rulesOf({ rules }), null);
  }
});

// ── small arithmetic the gate, the page and the fixes share ─────────────────

test('weights: read from a declaration, snapped to the nearest, the heavier on a tie', () => {
  assert.equal(weightNumber('bold'), 700);
  assert.equal(weightNumber('normal'), 400);
  assert.equal(weightNumber('650'), 650);
  assert.equal(weightNumber('bolder'), null);
  assert.equal(weightNumber('var(--w)'), null);
  assert.equal(fontShorthandWeight('700 16px/1.2 Inter'), 700);
  assert.equal(fontShorthandWeight('italic bold 1em serif'), 700);
  assert.equal(fontShorthandWeight('16px Inter'), null);
  assert.equal(nearestWeight(700, [400, 500, 600, 800]), 800);
  assert.equal(nearestWeight(700, [400, 600]), 600);
  assert.equal(nearestWeight(900, [400, 600]), 600);
  assert.equal(nearestWeight(450, [400, 500]), 500);
  assert.equal(nearestWeight(100, [400, 500]), 400);
});

test('corners: a pill is not a corner, and a fix never comes out over the limit', () => {
  assert.equal(isPillCorner(20, 200, 40), true);
  assert.equal(isPillCorner(19.6, 200, 40), true);
  assert.equal(isPillCorner(9, 200, 80), false);
  // 4 frame px at 1.5 frame px a unit, in a diagram scaled 1.4×
  const rx = withinLimit(4, 1.4 * 1.5);
  assert.equal(rx, 1.9);
  assert.ok(rx * 1.4 * 1.5 <= 4);
  assert.equal(withinLimit(2, 1.5), 1.3);
});

// ── the gate ─────────────────────────────────────────────────────────────────

test('gate: one declaration at a time, in frame pixels', () => {
  const rules = rulesOf({ rules: RULES });
  const said = (prop, value) => declarationProblem(prop, value, rules, 'acme')?.rule ?? null;
  assert.equal(said('font-weight', '700'), 'rules-weight');
  assert.equal(said('font-weight', 'bold'), 'rules-weight');
  assert.equal(said('font-weight', '600'), null);
  assert.equal(said('font-weight', 'inherit'), null);
  assert.equal(said('font', '700 1em Inter'), 'rules-weight');
  assert.equal(said('font', '1em Inter'), null);
  // 2px is 3 frame px, under 4.5; 4px is 6
  assert.equal(said('border-radius', '2px'), null);
  assert.equal(said('border-radius', '4px'), 'rules-radius');
  assert.equal(said('border-top-left-radius', '12px'), 'rules-radius');
  assert.equal(said('border-radius', '999px'), null);
  assert.equal(said('border-radius', '50%'), null);
  assert.equal(said('border-radius', '.4em'), null);
  assert.equal(said('border', '1px solid red'), null);
  assert.equal(said('border', '3px solid red'), 'rules-stroke');
  assert.equal(said('border-left-width', '2px'), 'rules-stroke');
  assert.equal(said('stroke-width', '3'), 'rules-stroke');
  assert.equal(said('stroke-width', '1'), null);
  assert.equal(said('box-shadow', '0 2px 8px rgba(0,0,0,.3)'), 'rules-shadow');
  assert.equal(said('box-shadow', 'none'), null);
  assert.equal(said('box-shadow', 'var(--shadow)'), null);
  assert.equal(said('filter', 'drop-shadow(0 2px 4px black)'), 'rules-shadow');
  assert.equal(said('filter', 'blur(2px)'), null);
  assert.match(declarationProblem('border-radius', '12px', rules, 'acme').msg, /18 px corner — acme's corner is at most 4 px \(of a 1920 px frame\)/);
});

test('gate: a package is refused for what its own stylesheet draws outside its rules, by file and line', () => {
  const pkg = withRules('ok', { ...RULES, box: 'acme-tile' }, { css: '.decklight .acme-tile { font-weight: 700; border-radius: 12px; border: 3px solid currentColor; box-shadow: 0 2px 8px #0006; }' });
  const r = checkPackage(pkg);
  assert.equal(r.ok, false);
  const mine = r.problems.filter((p) => /^rules-/.test(p.rule));
  assert.deepEqual(mine.map((p) => p.rule).sort(), ['rules-radius', 'rules-shadow', 'rules-stroke', 'rules-weight']);
  for (const p of mine) {
    assert.equal(p.file, 'design-system.css');
    assert.ok(p.line > 1, `${p.rule} names a line`);
  }
});

test('gate: a face is a file, not a drawing, and a value the package does not state is not judged', () => {
  const css = '@font-face { font-family: Acme; font-weight: 900; src: url(assets/acme.woff2); }\n.decklight .acme-x { font-weight: var(--acme-w); border-radius: 1em; }';
  const r = checkPackage(withRules('ok', RULES, { css }));
  assert.deepEqual(ruleIds(r).filter((id) => /^rules-/.test(id)), []);
});

test('gate: rules.box names a class the stylesheet styles', () => {
  const missing = checkPackage(withRules('ok', { box: 'acme-tile' }));
  assert.deepEqual(ruleIds(missing).filter((id) => /^rules-/.test(id)), ['rules-box']);
  assert.equal(missing.problems.find((p) => p.rule === 'rules-box').file, 'design-system.json');
  const there = checkPackage(withRules('ok', { box: 'acme-tile' }, { css: '.decklight .acme-tile { padding: 1em; }' }));
  assert.deepEqual(ruleIds(there).filter((id) => /^rules-/.test(id)), []);
  // a longer class is another class
  const near = checkPackage(withRules('ok', { box: 'acme-tile' }, { css: '.decklight .acme-tile-wide { padding: 1em; }' }));
  assert.deepEqual(ruleIds(near).filter((id) => /^rules-/.test(id)), ['rules-box']);
});

test('gate: the themes drawn from the palette keep to the rules too', () => {
  // the roles fixture's themes take the engine's defaults: a 700 heading, a 10px block and a shadow
  const r = checkPackage(withRules('roles', { weights: [400, 600], radius: { max: 4 }, shadow: 'none' }));
  const themes = r.problems.filter((p) => /^rules-/.test(p.rule) && /^theme acme-dark /.test(p.msg));
  assert.deepEqual(themes.map((p) => p.rule).sort(), ['rules-radius', 'rules-shadow', 'rules-weight']);
  assert.match(themes.find((p) => p.rule === 'rules-shadow').msg, /state "--shadow": "none"/);
  // …and one that states them passes
  const stated = checkPackage(withRules('roles', { weights: [400, 600], radius: { max: 4 }, shadow: 'none' }, {
    manifest: (m) => ({ ...m, themes: m.themes.map((t) => ({ ...t, tokens: { ...t.tokens, '--heading-weight': '600', '--block-radius': '2px', '--shadow': 'none' } })) }),
  }));
  assert.deepEqual(stated.problems.filter((p) => /^rules-/.test(p.rule) && /^theme /.test(p.msg)).map((p) => p.msg), []);
});

test('gate: a package that keeps to its rules passes, says them, and tells the page', () => {
  const pkg = withRules('ok', { ...RULES, box: 'acme-tile' }, { css: '.decklight .acme-tile { font-weight: 600; border: 1px solid currentColor; border-radius: 2px; }' });
  const r = checkPackage(pkg);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.summary.rules, { frameWidth: 1920, weights: [400, 500, 600, 800], radius: 4, stroke: 2, shadow: 'none', box: 'acme-tile' });
  assert.ok(reportLines('ok', r).some((l) => /rules\s+weights 400, 500, 600, 800 · corner ≤ 4 px · border ≤ 2 px · no shadows · box \.acme-tile \(of a 1920 px frame\)/.test(l)));
  const manifest = JSON.parse(pkg.manifest);
  assert.deepEqual(designSystemMeta({ manifest, summary: r.summary }).rules, r.summary.rules);
  assert.deepEqual(checkEntry('acme@mkt', { manifest, summary: r.summary }).rules, r.summary.rules);
});

// ── what check reads off the render ─────────────────────────────────────────

test('check: a slide\'s data-drawing becomes its findings, warnings and hints as the rule says', () => {
  const held = { who: 'acme', rules: rulesOf({ rules: { ...RULES, box: 'acme-tile' } }) };
  const marks = encodeDrawing([
    { rule: 'type-weight', message: drawingMessage('type-weight', [{ said: '“Gateway” at 700 (font-weight="700" on <text>)' }], held) },
    { rule: 'box-align', message: drawingMessage('box-align', [{ said: '“Gateway” sits 5 px left of its box\'s centre' }], held) },
  ]);
  assert.ok(!/[<>"|]/.test(marks.replace(/\|/, '')), 'nothing in the attribute a dumped tag would trip on');
  const dom = `<div class="decklight"><section><h2>One</h2></section><section data-drawing="${marks}"><h2>Two</h2></section></div>`;
  const found = renderFindings(dom, { slides: 2 });
  assert.deepEqual(found.map((f) => [f.level, f.rule, f.slide]), [['warn', 'type-weight', 2], ['hint', 'box-align', 2]]);
  assert.equal(found[0].message, '“Gateway” at 700 (font-weight="700" on <text>) — acme draws 400, 500, 600 or 800');
  assert.deepEqual(readDrawing('nonsense:x|type-weight:'), []);
});

test('check: more than three offenders are counted, not listed', () => {
  const held = { who: 'acme', rules: rulesOf({ rules: RULES }) };
  const items = ['a', 'b', 'c', 'd', 'e'].map((x) => ({ said: `“${x}” at 700 (<b>)` }));
  assert.equal(drawingMessage('type-weight', items, held), '“a” at 700 (<b>), “b” at 700 (<b>), “c” at 700 (<b>) and 2 more — acme draws 400, 500, 600 or 800');
});

// ── the quick fixes ─────────────────────────────────────────────────────────

const DECK = `<!doctype html><div class="decklight">
<section><h2>One</h2>
<svg viewBox="0 0 640 360"><rect x="1" y="2" width="200" height="80" rx="9" ry="9" stroke-width="3"/><text font-weight="700">Gateway</text></svg>
<p>Plain <span style="color: red; font-weight: 700">heavy</span></p>
</section>
<section><h2>Two</h2><div style="border: 4px solid; border-radius: 10px">Box</div></section>
</div>`;
const at = (slide, index, p, tag, kind, name, value) => ({ slide, index, path: p, tag, kind, name, value });

test('fix: each edit sets one attribute or one style declaration where the page measured it', () => {
  const r = applyDrawingFixes(DECK, 'box-radius', [at(1, 1, [0], 'rect', 'attr', 'rx', '1.9'), at(1, 1, [0], 'rect', 'attr', 'ry', '1.9'), at(2, 1, [], 'div', 'style', 'border-radius', '2.6px')]);
  assert.match(r.html, /<rect x="1" y="2" width="200" height="80" rx="1.9" ry="1.9" stroke-width="3"\/>/);
  assert.match(r.html, /<div style="border: 4px solid; border-radius: 2.6px">Box<\/div>/);
  assert.deepEqual([r.count, r.slides], [3, [1, 2]]);
  const w = applyDrawingFixes(DECK, 'type-weight', [at(1, 1, [1], 'text', 'attr', 'font-weight', '800'), at(1, 2, [0], 'span', 'style', 'font-weight', '800')]);
  assert.match(w.html, /<text font-weight="800">Gateway<\/text>/);
  assert.match(w.html, /<span style="color: red; font-weight: 800">heavy<\/span>/);
  const s = applyDrawingFixes(DECK, 'box-stroke', [at(1, 1, [0], 'rect', 'attr', 'stroke-width', '0.9'), at(2, 1, [], 'div', 'style', 'border-width', '1.3px')]);
  assert.match(s.html, /stroke-width="0.9"/);
  assert.match(s.html, /<div style="border: 4px solid; border-radius: 10px; border-width: 1.3px">/);
});

test('fix: a closed set — a rule writes only its own names, plain numbers, and one slide when told so', () => {
  const refuse = (rule, edits, opts) => assert.throws(() => applyDrawingFixes(DECK, rule, edits, opts), (e) => e.code !== 'STALE');
  refuse('type-weight', [at(1, 1, [0], 'rect', 'attr', 'rx', '2')]);
  refuse('box-radius', [at(1, 1, [0], 'rect', 'attr', 'onload', '2')]);
  refuse('box-radius', [at(1, 1, [0], 'rect', 'attr', 'rx', '2" onload="x')]);
  refuse('box-radius', [at(1, 1, [0], 'rect', 'style', 'border-radius', 'url(x)')]);
  refuse('type-weight', [at(1, 1, [1], 'text', 'attr', 'font-weight', 'bold')]);
  refuse('box-radius', [at(1, 1, [0], 'rect', 'script', 'rx', '2')]);
  refuse('off-role', [at(1, 1, [0], 'rect', 'attr', 'rx', '2')]);
  refuse('box-radius', []);
  refuse('box-radius', [at(2, 1, [], 'div', 'style', 'border-radius', '2px')], { slide: 1 });
  // an attribute is a diagram's: never written on an HTML element
  refuse('type-weight', [at(1, 2, [0], 'span', 'attr', 'font-weight', '800')]);
});

test('fix: a path the file no longer has is stale, and nothing is half written', () => {
  assert.throws(() => applyDrawingFixes(DECK, 'box-radius', [at(1, 1, [0], 'rect', 'attr', 'rx', '2'), at(1, 1, [7], 'rect', 'attr', 'rx', '2')]), (e) => e.code === 'STALE');
  assert.throws(() => applyDrawingFixes(DECK, 'box-radius', [at(1, 1, [0], 'circle', 'attr', 'rx', '2')]), (e) => e.code === 'STALE');
});

test('fix: the three rules are batchable, with off-role', () => {
  assert.deepEqual(BATCH_RULES, ['off-role', 'type-weight', 'box-radius', 'box-stroke']);
});

// ── which rules a deck is held to (the page's half that needs no layout) ────

test('page: a deck is held to each design system that states rules, cleaned of what is not one', async () => {
  const { heldRules } = await import('../src/core/drawing-rules.js');
  const systems = new Map([
    ['plain', { name: 'plain', rules: null }],
    ['acme', { name: 'acme', rules: { frameWidth: 1920, weights: [400, 600], radius: 4, stroke: null, shadow: 'none', box: 'acme-tile' } }],
    ['odd', { name: 'odd', rules: { frameWidth: -5, weights: 'bold', radius: 'big', stroke: 2, shadow: 'soft', box: 'a b' } }],
    ['empty', { name: 'empty', rules: { weights: [] } }],
  ]);
  const held = heldRules({}, systems);
  assert.deepEqual(held.map((h) => h.who), ['acme', 'odd']);
  assert.deepEqual(held[0].rules, { frameWidth: 1920, weights: [400, 600], radius: 4, stroke: null, shadow: 'none', box: 'acme-tile' });
  // what was told wrongly is no rule, and the frame falls back to 1920
  assert.deepEqual(held[1].rules, { frameWidth: 1920, weights: null, radius: null, stroke: 2, shadow: null, box: null });
});

test('page: "brandThemesOnly": false stands the rules down, as it does off-role', async () => {
  const { heldRules } = await import('../src/core/drawing-rules.js');
  const systems = new Map([['acme', { name: 'acme', rules: { weights: [400] } }]]);
  assert.equal(heldRules({ brandThemesOnly: false }, systems).length, 0);
  assert.equal(heldRules({ brandThemesOnly: true }, systems).length, 1);
  assert.equal(heldRules(undefined, systems).length, 1);
});
