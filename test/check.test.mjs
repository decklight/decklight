// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `decklight check`: the two halves that decide what a deck's problems ARE —
// the file half (pure, with `exists` injected) and the render half (pure over a
// dumped DOM string). Neither needs Chrome, which is the whole point of them
// being separate functions: the lint an agent runs after every edit is checked
// here in milliseconds, and only the Chrome invocation itself is left to the
// render harnesses.
import { locateElement, nodeAt } from '../cli/edit-address.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildClicks, buildSteps, checkMain, clickSegments, foldRepeats, formatFindings, localAsset, parseTree,
  renderFindings, sectionRanges, staticFindings,
} from '../cli/check.mjs';

/** A minimal deck: `sections` is the markup between the head and the tail. */
const deck = (sections) => `<!doctype html>
<html><head><link rel="stylesheet" href="../dist/decklight.css"></head>
<body><div class="decklight">
${sections}
</div></body></html>`;

/** No filesystem in these tests: every path is present unless a test says otherwise. */
const everything = { dir: '/decks', exists: () => true };

const rules = (findings) => findings.map((f) => f.rule);
const only = (findings, rule) => findings.filter((f) => f.rule === rule);

// ── the file half ────────────────────────────────────────────────────────────


test('an empty deck receives a deck-level error', () => {
  const issues = staticFindings('<!doctype html><div class="decklight"><!-- <section>Parked</section> --></div>');
  const empty = issues.find((finding) => finding.rule === 'empty-deck');
  assert.equal(empty?.level, 'error');
  assert.match(empty.message, /no slides yet/);
});

test('a <section> that never closes is an error, named on its own slide', () => {
  const html = deck(`  <section>
    <h2>Open forever</h2>
  <section><h2>Swallowed</h2></section>`);
  const found = only(staticFindings(html, everything), 'unclosed-section');
  assert.equal(found.length, 1, 'one unclosed section, one finding');
  assert.equal(found[0].slide, 1);
  assert.equal(found[0].level, 'error');
  assert.equal(found[0].title, 'Open forever', 'the finding carries the slide heading for the report');
  assert.match(found[0].message, /never closed/);
});

test('a deck file with no doctype is a hint, once, for the deck; one with it, or a page that is no deck, is not (#1190)', () => {
  const slides = '<div class="decklight">\n  <section><h2>Table</h2><table><tr><td>a</td></tr></table></section>\n</div>\n';
  const found = only(staticFindings(slides, everything), 'no-doctype');
  assert.equal(found.length, 1);
  assert.equal(found[0].level, 'hint', 'never a failed run: every server and render adds it');
  assert.equal(found[0].slide, null, 'the deck’s, not a slide’s');
  assert.match(found[0].message, /quirks mode/);
  for (const ok of [deck('  <section><h2>A</h2></section>'), `﻿<!-- mine -->\n<!DOCTYPE html>\n${slides}`, '<p>no deck here</p>']) {
    assert.deepEqual(only(staticFindings(ok, everything), 'no-doctype'), [], ok.slice(0, 30));
  }
});

test('a concept shape that also sets its own fill is a warning: the concept paints over it (SVG_DIAGRAMS)', () => {
  const html = deck(`  <section><h2>Boxes</h2>
    <svg viewBox="0 0 10 10">
      <rect data-concept="agent" fill="#f00" width="2" height="2"/>
      <rect data-concept="agent" style="stroke: #000; fill: var(--d-fill-2)" width="2" height="2"/>
      <circle data-concept="wire" fill="none" r="1"/>
      <g data-concept="tools"><rect width="1" height="1"/></g>
      <rect data-concept="plain" width="2" height="2"/>
    </svg>
  </section>`);
  const found = only(staticFindings(html, everything), 'concept-fill');
  assert.equal(found.length, 2, 'the two shapes with a fill of their own; fill="none" is the outline rule, a bare shape is fine');
  assert.equal(found[0].level, 'warn');
  assert.equal(found[0].slide, 1);
  assert.match(found[0].message, /fill="#f00"/);
  assert.match(found[1].message, /fill: var\(--d-fill-2\) in its style/, 'the fill it found is quoted');
  assert.match(found[0].message, /Detach from concept/);
  assert.deepEqual(found.map((f) => f.at), [{ path: [1, 0], tag: 'rect' }, { path: [1, 1], tag: 'rect' }],
    'each carries its element: the path below the section, title included');
  assert.ok(found[0].message.startsWith('<rect data-concept="agent"> (1st of 2)'), found[0].message);
  assert.ok(found[1].message.startsWith('<rect data-concept="agent"> (2nd of 2)'), found[1].message);
});

test('two concept-fill findings on one slide never read as one row: a class names it, else its place (#1033)', () => {
  const html = deck(`  <section><h2>Context Management</h2>
    <svg viewBox="0 0 300 100">
      <rect x="50" y="75" style="fill: var(--cf-fill-1); stroke: currentColor" data-concept="full"/>
      <rect x="50" y="75" class="cm-grow" style="fill: var(--cf-accent)" data-concept="full"/>
      <rect x="50" y="75" fill="none" class="cm-flash" style="stroke: currentColor" data-concept="full"/>
    </svg>
  </section>`);
  const found = only(staticFindings(html, everything), 'concept-fill');
  assert.equal(found.length, 2);
  assert.match(found[0].message, /^<rect data-concept="full"> also carries fill: var\(--cf-fill-1\) in its style/);
  assert.match(found[1].message, /^<rect class="cm-grow" data-concept="full"> also carries fill: var\(--cf-accent\) in its style/);
  assert.notEqual(found[0].message, found[1].message);
  const lines = formatFindings(found, { slides: 1 }).join('\n');
  assert.match(lines, /class="cm-grow"/, 'decklight check prints the same names');
});

test('findings that would read alike fold into one row that says how many it stands for', () => {
  const at = (i) => ({ path: [i], tag: 'p' });
  const f = (msg, i) => ({ level: 'warn', rule: 'r', slide: 2, title: 'T', message: msg, at: at(i) });
  const folded = foldRepeats([f('same', 0), f('other', 1), f('same', 2)]);
  assert.equal(folded.length, 2);
  assert.equal(folded[0].count, 2);
  assert.equal(folded[0].message, 'same (2 alike here)');
  assert.deepEqual(folded[0].ats, [at(0), at(2)], 'a Fix it on the row reaches both');
  assert.equal(folded[1].count, undefined);
});

test('a local asset that is not on disk is an error; one that is, is silent', () => {
  const html = deck(`  <section data-background-image="bg/hero.jpg">
    <h2>Pictures</h2>
    <img src="assets/logo.png">
    <img src="assets/there%20is%20one.png">
    <img src="https://cdn.example/remote.png">
    <img src="#later">
    <video src="clips/demo.mp4"></video>
  </section>`);
  const probed = [];
  const exists = (p) => { probed.push(p); return !p.includes('logo.png'); };
  const found = only(staticFindings(html, { dir: '/decks', exists }), 'missing-asset');

  assert.equal(found.length, 1, 'only the missing one is reported');
  assert.equal(found[0].slide, 1);
  assert.match(found[0].message, /assets\/logo\.png/, 'the refusal names the path as the author wrote it');
  assert.match(found[0].message, /<img src>/);
  // %20 is how a browser spells a space in a filename; it opens the decoded one
  assert.ok(probed.some((p) => p.endsWith('there is one.png')), `%20 was decoded before the lookup: ${probed}`);
  assert.ok(probed.some((p) => p.endsWith('hero.jpg')), 'data-background-image is an asset too');
  assert.ok(probed.some((p) => p.endsWith('demo.mp4')));
  assert.ok(!probed.some((p) => p.includes('remote.png')), 'a URL with a scheme is nobody’s local file');
  assert.ok(!probed.some((p) => p.includes('later')), 'an in-page anchor is not a file');
});

test('what is local and what is somewhere else', () => {
  assert.equal(localAsset('assets/a.png'), 'assets/a.png');
  assert.equal(localAsset('assets/a.png?v=3#x'), 'assets/a.png', 'a cache-buster is not part of the name');
  assert.equal(localAsset('a%20b.png'), 'a b.png');
  assert.equal(localAsset('https://x/y.png'), null);
  assert.equal(localAsset('data:image/png;base64,AAA'), null);
  assert.equal(localAsset('blob:https://x/1'), null);
  assert.equal(localAsset('//cdn/y.png'), null, 'protocol-relative is still somebody else’s server');
  assert.equal(localAsset('#anchor'), null);
  assert.equal(localAsset(''), null);
});

test('⟨CLICK⟩ segments and build steps: agreement is silent, disagreement names both numbers', () => {
  // segments = clicks + 1 (src/core/narration.js notesSegsOf keeps every part),
  // so four segments narrate three build steps: two list items and a leaf.
  const agree = deck(`  <section>
    <h2>In step</h2>
    <ul data-build><li>one</li><li>two</li></ul>
    <p data-build="fade-up">a leaf build is one step</p>
    <aside class="notes"><p>a</p><p>⟨CLICK⟩</p><p>b</p><p>⟨CLICK⟩</p><p>c</p><p>⟨CLICK⟩</p><p>d</p></aside>
  </section>`);
  assert.deepEqual(only(staticFindings(agree, everything), 'clicks-vs-builds'), []);

  const drift = deck(`  <section>
    <h2>Out of step</h2>
    <ul data-build><li>one</li><li>two</li><li>three</li><li>four</li></ul>
    <aside class="notes"><p>a</p><p>⟨CLICK⟩</p><p>b</p><p>⟨CLICK⟩</p><p>c</p></aside>
  </section>`);
  const found = only(staticFindings(drift, everything), 'clicks-vs-builds');
  assert.equal(found.length, 1);
  assert.equal(found[0].level, 'warn', 'a count that disagrees is worth saying, not worth failing on');
  assert.match(found[0].message, /^2 \[click\] markers, 4 build clicks: the notes want 4 \[click\]s, one per build click/,
    'the two numbers by the names the author knows them by, then what the count should be (#929)');
  assert.doesNotMatch(found[0].message, /segment/, 'segments are the runtime\'s word, and read as markers');

  // notes without a single ⟨CLICK⟩ make no claim about the builds at all
  const quiet = deck(`  <section>
    <h2>No beats</h2>
    <ul data-build><li>one</li><li>two</li></ul>
    <aside class="notes"><p>just talking</p></aside>
  </section>`);
  assert.deepEqual(only(staticFindings(quiet, everything), 'clicks-vs-builds'), []);
});

test('build steps are counted the way src/core/builds.js counts them', () => {
  const steps = (html) => buildSteps(parseTree(html));
  assert.equal(steps('<ul data-build><li>a</li><li>b</li><li>c</li></ul>'), 3, 'a container steps by child');
  assert.equal(steps('<p data-build>one</p>'), 1, 'a leaf is one step');
  assert.equal(steps('<img data-build src="x.png">'), 1, 'a leaf with no children at all');
  assert.equal(steps('<ul data-build><li>a</li><li data-build-stay>chrome</li></ul>'), 1,
    'data-build-stay is exempt (SPEC BUILD_AUTHORING)');
  assert.equal(steps('<div data-build><p>only child</p></div>'), 1,
    'a div with one eligible child is a leaf, not a container');
  assert.equal(steps('<div data-build><p>a</p><p>b</p></div>'), 2);
  assert.equal(steps('<table data-build><tbody><tr><td>a</td></tr><tr><td>b</td></tr></tbody></table>'), 2,
    'a table steps by row, never by its tbody');
  assert.equal(steps('<ul data-build><li>a<li>b</ul>'), 2,
    'unclosed <li> is legal HTML and still two steps');
  assert.equal(steps('<ul><li>a</li></ul>'), 0, 'no data-build, no steps');
  // a widget whose steps only the runtime can count is excluded from the
  // comparison entirely, rather than guessed at
  const provider = deck(`  <section>
    <h2>Code</h2>
    <pre data-lines="1|2|3"><code>a</code></pre>
    <aside class="notes"><p>a</p><p>⟨CLICK⟩</p><p>b</p></aside>
  </section>`);
  assert.deepEqual(only(staticFindings(provider, everything), 'clicks-vs-builds'), [],
    'a build provider contributes steps no file reader can count');

  // a chart is the same shape without the provider API: initCharts moves the
  // authored data-build onto a generated <svg> whose series groups are the steps
  const chart = deck(`  <section>
    <h2>Chart</h2>
    <div class="chart" data-chart="line" data-build="draw">
      <script type="application/json">{ "series": [{ "data": [1] }, { "data": [2] }] }</script>
    </div>
    <aside class="notes">Charts. ⟨CLICK⟩ p50 draws. ⟨CLICK⟩ p99 draws.</aside>
  </section>`);
  assert.deepEqual(only(staticFindings(chart, everything), 'clicks-vs-builds'), [],
    'an empty chart div is not one build step — the series are, once the svg exists');
});

test('steps tied by data-build-order are one click — the count the presenter will make (#526)', () => {
  // A + A' advance together, then B: two clicks, three segments — exactly right
  const tied = (notes) => deck(`  <section>
    <h2>Tie count</h2>
    <ul>
      <li data-build data-build-order="1">A</li>
      <li data-build data-build-order="1">A'</li>
      <li data-build data-build-order="2">B</li>
    </ul>
    <aside class="notes">${notes}</aside>
  </section>`);
  assert.equal(buildSteps(parseTree(tied(''))), 3, 'three steps…');
  assert.equal(buildClicks(parseTree(tied(''))), 2, '…in two clicks');
  assert.deepEqual(only(staticFindings(tied('<p>Intro.</p><p>⟨CLICK⟩</p><p>A and A prime together.</p><p>⟨CLICK⟩</p><p>B.</p>'), everything), 'clicks-vs-builds'), []);
  // four segments still warn, and the number printed is the click count, with the tie explained
  const found = only(staticFindings(tied('<p>a</p><p>⟨CLICK⟩</p><p>b</p><p>⟨CLICK⟩</p><p>c</p><p>⟨CLICK⟩</p><p>d</p>'), everything), 'clicks-vs-builds');
  assert.equal(found.length, 1);
  assert.match(found[0].message, /^3 \[click\] markers, 2 build clicks \(3 build steps, tied by data-build-order\)/);
  // auto steps never merge, even at equal keys (computeGroups' own rule)
  assert.equal(buildClicks(parseTree('<ul data-build><li>a</li><li>b</li></ul><p data-build>c</p>')), 3);
  // explicit keys reorder as well as tie: a container child and a leaf sharing one key are one click
  assert.equal(buildClicks(parseTree('<ul data-build><li data-build-order="2">a</li><li data-build-order="1">b</li></ul><p data-build data-build-order="1">c</p>')), 2);
});

test('a staged stroke counts one step per stop — its count is in the attribute, unlike a provider’s (#526)', () => {
  const svg = (line) => `<svg data-build="draw"><defs><marker id="a"></marker></defs>${line}<g><rect/><text>x</text></g></svg>`;
  const stops = '<line x1="0" y1="0" x2="700" y2="0" data-draw-stops="300 500 700" marker-end="url(#a)"/>';
  assert.equal(buildSteps(parseTree(svg(stops))), 4, 'three stops and one group');
  assert.equal(buildClicks(parseTree(svg(stops))), 4);
  assert.equal(buildClicks(parseTree('<line data-build="draw" data-draw-stops="25% 50% 100%"/>')), 3, 'a leaf stroke with stops');
  assert.equal(buildClicks(parseTree('<svg><line data-draw-stops="1 2"/></svg>')), 2, 'outside any build container it is still its own provider');
  assert.equal(buildClicks(parseTree('<line data-build="draw" data-draw-stops=""/>')), 1, 'no stops parsed: one draw step, as the runtime falls back to');
  const slide = deck(`  <section>
    <h2>Progress</h2>
    ${svg(stops)}
    <aside class="notes"><p>a</p><p>⟨CLICK⟩</p><p>b</p><p>⟨CLICK⟩</p><p>c</p><p>⟨CLICK⟩</p><p>d</p><p>⟨CLICK⟩</p><p>e</p></aside>
  </section>`);
  assert.deepEqual(only(staticFindings(slide, everything), 'clicks-vs-builds'), [], 'four clicks, five segments: in step');
});

test('clickSegments follows the runtime rule: every part kept, empties included', () => {
  assert.equal(clickSegments('<p>one</p>'), 1);
  assert.equal(clickSegments('<p>one</p>⟨CLICK⟩<p>two</p>'), 2);
  assert.equal(clickSegments('⟨CLICK⟩<p>one</p>'), 2, 'a leading ⟨CLICK⟩ is still a beat for the builds');
  assert.equal(clickSegments(''), 0, 'no notes is not a disagreement');
  assert.equal(clickSegments(null), 0);
});

test('clickSegments counts every spelling of a click — the runtime cuts on each', () => {
  assert.equal(clickSegments('<p>one</p><p>[click]</p><p>two</p><click></click><p>three</p><p>&lt;CLICK&gt;</p><p>four</p>'), 4);
});

test('clickSegments counts a ⟨CLICK⟩ whose brackets are written as entities, as the browser does', () => {
  assert.equal(clickSegments('<p>one</p><p>&#10216;CLICK&#10217;</p><p>two</p><p>&lang;CLICK&rang;</p><p>three</p>'), 3);
});

test('a data-markdown slide is an error — the feature was removed and the slide comes up empty', () => {
  const html = deck(`  <section><h2>Fine</h2></section>
  <section data-markdown><script type="text/template"># Hello</script></section>`);
  const found = only(staticFindings(html, everything), 'markdown-slide');
  assert.equal(found.length, 1);
  assert.equal(found[0].slide, 2);
  assert.equal(found[0].level, 'error');
  assert.match(found[0].message, /markdown slides are not rendered/);
  assert.equal(found[0].title, 'slide 2',
    'a slide with no heading falls back to its number — never to the remnant of its own open tag');
  assert.match(found[0].message, /DECK_ANATOMY/, 'the SPEC pointer is a mnemonic, never a number');
});

test('the ingredients label rides along: a warning per item, with what strict would do', () => {
  const html = deck(`  <section>
    <h2>Homebrew</h2>
    <img src="a.png" onerror="alert(1)">
    <script>fetch('//evil')</script>
  </section>`);
  const found = staticFindings(html, everything);
  assert.equal(only(found, 'unaccounted-script').length, 1);
  assert.equal(only(found, 'executable-attribute').length, 1);
  for (const f of [...only(found, 'unaccounted-script'), ...only(found, 'executable-attribute')]) {
    assert.equal(f.level, 'warn', 'a deck may legitimately carry its own script — this is an inventory');
    assert.equal(f.slide, 1, 'attributed to the slide it sits on');
    assert.match(f.message, /--no-trust --strict would strip this/);
  }
});

test('a finding outside every section belongs to the head, not to the last slide', () => {
  const html = deck(`  <section><h2>Only slide</h2></section>`)
    .replace('</head>', '  <script src="analytics.js"></script>\n</head>');
  const found = only(staticFindings(html, { dir: '/decks', exists: () => false }), 'missing-asset');
  const head = found.find((f) => f.message.includes('analytics.js'));
  assert.ok(head, 'the head script is checked like any other local asset');
  assert.equal(head.slide, null);
  assert.equal(head.title, 'head');
});

test('slide ranges stop at the section’s own close, so the page tail is nobody’s slide', () => {
  const html = deck('  <section><h2>A</h2></section>\n  <section><h2>B</h2></section>');
  const ranges = sectionRanges(html);
  assert.equal(ranges.length, 2);
  assert.ok(ranges[0].end <= ranges[1].start, 'the ranges do not overlap');
  assert.ok(ranges[1].end < html.length, 'the last slide does not own </body>');
});

// ── the render half ──────────────────────────────────────────────────────────

test('a clipped slide in the dumped DOM is an error, by slide number', () => {
  const dom = '<section><h2>Fine</h2></section>'
    + '<section data-overflow="true"><h2>Too much</h2></section>'
    + '<section data-split-conflict><h2>Fighting</h2></section>';
  const found = renderFindings(dom, { slides: 3 });
  assert.deepEqual(rules(found), ['overflow', 'split-conflict']);
  assert.equal(found[0].slide, 2);
  assert.equal(found[0].level, 'error');
  assert.equal(found[0].title, 'Too much');
  assert.match(found[0].message, /clipped/);
  assert.equal(found[1].slide, 3);
  assert.equal(found[1].level, 'warn');
  assert.match(found[1].message, /COMPARISON_SLIDES/);
  // a bare mark (an older runtime), and a figure with nothing named: neither is invented
  // (the runtime today names what is cut too, #1183: tested below)
  assert.match(renderFindings('<section data-overflow data-overflow-by="42"></section>')[0].message,
    /\(42 px over\)/);
  assert.deepEqual(renderFindings('<section><h2>Clean</h2></section>', { slides: 1 }), []);
});

test('a slide the runtime marked crowded is a warning that says why and points at SLIDE_DENSITY', () => {
  const found = renderFindings('<section><h2>Fine</h2></section>'
    + '<section data-dense="7 bullets · type shrunk to 0.85em"><h2>Busy</h2></section>', { slides: 2 });
  assert.deepEqual(rules(found), ['dense']);
  assert.equal(found[0].slide, 2);
  assert.equal(found[0].level, 'warn', 'crowded is advice: it never fails the run');
  assert.equal(found[0].title, 'Busy');
  assert.match(found[0].message, /^crowded: 7 bullets · type shrunk to 0\.85em/);
  assert.match(found[0].message, /SLIDE_DENSITY/);
  assert.match(found[0].message, /data-dense-ok/);
});

test('a label the runtime saw on several slides in different colours is a hint, never a failure', () => {
  const dom = '<div class="decklight" data-concept-hints="Rate%20limiter~2,5,7~rate-limiter~3|Agent~1,2~agent~2">'
    + '<section><h2>A</h2></section><section><h2>B</h2></section></div>';
  const found = renderFindings(dom, { slides: 2 });
  assert.deepEqual(found.map((f) => [f.level, f.rule, f.slide]), [['hint', 'concept-suggestion', null], ['hint', 'concept-suggestion', null]]);
  assert.match(found[0].message, /^"Rate limiter" is on slides 2, 5 and 7 in 3 colours/);
  assert.match(found[0].message, /data-concept="rate-limiter"/);
  assert.match(found[1].message, /^"Agent" is on slides 1 and 2 in 2 colours/);
  // a hint is counted on its own, after the errors and warnings
  const lines = formatFindings(found, { slides: 2 });
  assert.ok(lines.some((l) => /^ {2}hint {3}"Agent"/.test(l)));
  assert.equal(lines.at(-1), '0 errors, 0 warnings, 2 hints');
  // and with none, the summary reads as it always has
  assert.equal(formatFindings([{ level: 'warn', rule: 'dense', slide: 1, title: 'x', message: 'm' }]).at(-1), '0 errors, 1 warning');
});

test('fewer sections on the page than in the file means the runtime never mounted', () => {
  const found = renderFindings('<section><h2>A</h2></section>', { slides: 4 });
  assert.equal(found.length, 1);
  assert.equal(found[0].rule, 'not-rendered');
  assert.equal(found[0].level, 'error');
  assert.equal(found[0].slide, null, 'a deck that did not render is not one slide’s fault');
  assert.match(found[0].message, /4 sections in the file, 1 on the page/);
});

test('a clipped slide is reported with what is cut and by how much, as the runtime named it (#1183)', () => {
  const [named] = renderFindings('<section data-overflow="a diagram" data-overflow-by="77"><h2>A</h2></section>', { slides: 1 });
  assert.equal(named.rule, 'overflow');
  assert.equal(named.level, 'error');
  assert.match(named.message, /^content is clipped: a diagram runs 77px past what the slide shows/);
  // a deck on an older runtime: a bare mark, and no figure made up for it
  const [bare] = renderFindings('<section data-overflow><h2>A</h2></section>', { slides: 1 });
  assert.match(bare.message, /^content is clipped — it does not fit the slide/);
});

// ── output ───────────────────────────────────────────────────────────────────

test('findings print grouped by slide, each line saying error or warn, with a count at the end', () => {
  const findings = [
    ...renderFindings('<section><h2>A</h2></section><section data-overflow><h2>B</h2></section>', { slides: 2 }),
    ...staticFindings(deck(`  <section>
      <h2>B</h2>
      <ul data-build><li>a</li><li>b</li><li>c</li></ul>
      <aside class="notes"><p>x</p><p>⟨CLICK⟩</p><p>y</p></aside>
    </section>`), everything),
  ];
  const lines = formatFindings(findings, { slides: 2 });
  assert.equal(lines[0], 'slide 1  "B"', 'the heading names the slide the way the finder does');
  assert.match(lines[1], /^ {2}warn {2} 1 \[click\] marker, 3 build clicks/);
  assert.ok(lines.some((l) => l === 'slide 2  "B"'));
  assert.ok(lines.some((l) => /^ {2}error {2}content is clipped/.test(l)));
  assert.equal(lines.at(-1), '1 error, 1 warning');
  // nothing wrong is a sentence, not an empty page
  assert.deepEqual(formatFindings([], { slides: 12 }), ['no findings — 12 slides checked']);
  assert.deepEqual(formatFindings([], { slides: 1 }), ['no findings — 1 slide checked']);
  // colour is opt-in and never changes the words
  const plain = formatFindings(findings, { slides: 2 }).join('\n');
  const painted = formatFindings(findings, { color: true, slides: 2 }).join('\n');
  assert.ok(painted.includes('\x1b['), 'colour is applied when asked for');
  assert.equal(painted.replace(/\x1b\[[0-9;]*m/g, ''), plain);
});

test('every finding is the same JSON shape, for the agent that reads --json', () => {
  const findings = staticFindings(deck('  <section data-markdown><h2>Gone</h2></section>'), everything);
  const parsed = JSON.parse(JSON.stringify(findings));
  assert.ok(parsed.length);
  for (const f of parsed) {
    assert.deepEqual(Object.keys(f), ['level', 'rule', 'slide', 'title', 'message']);
    assert.ok(['error', 'warn'].includes(f.level));
    assert.equal(typeof f.rule, 'string');
    assert.equal(typeof f.message, 'string');
  }
});

// ── the command itself ───────────────────────────────────────────────────────

/** Run `checkMain` with stdout/stderr captured, so a refusal can be read here. */
async function run(args) {
  const out = [], err = [];
  const log = console.log, error = console.error;
  console.log = (...a) => out.push(a.join(' '));
  console.error = (...a) => err.push(a.join(' '));
  try { return { code: await checkMain(args), out: out.join('\n'), err: err.join('\n') }; }
  finally { console.log = log; console.error = error; }
}

test('--help says what it checks, who it is for, and exits 0', async () => {
  const { code, out } = await run(['--help']);
  assert.equal(code, 0);
  assert.match(out, /usage: decklight check <deck\.html>/);
  assert.match(out, /agent/, 'who runs this after every edit');
  assert.match(out, /before a talk/, 'and who runs it before standing up');
  for (const flag of ['--no-render', '--json', '--wait']) assert.ok(out.includes(flag), `${flag} is documented`);
  assert.match(out, /exit 1 if anything is an error/);
});

test('a deck that is not there is a refusal naming the file, not a stack', async () => {
  const { code, err } = await run(['no-such-talk.html', '--no-render']);
  assert.equal(code, 1);
  assert.match(err, /decklight check: no such deck: no-such-talk\.html/);
});

test('no deck at all prints the usage rather than guessing', async () => {
  const { code, err } = await run(['--no-render']);
  assert.equal(code, 1);
  assert.match(err, /needs a deck/);
  assert.match(err, /usage: decklight check/);
});

test('a staged stroke with data-build-order ties its stops to the elements sharing those keys (#524)', () => {
  const svg = `<svg data-build="draw">
    <line data-draw-stops="327 522 747" data-build-order="1"/>
    <g data-build="fade-up" data-build-self data-build-order="1"><rect/></g>
    <g data-build="fade-up" data-build-self data-build-order="2"><rect/></g>
    <g data-build="fade-up" data-build-self data-build-order="3"><rect/></g>
  </svg>`;
  assert.equal(buildSteps(parseTree(svg)), 6, 'three stops and three boxes…');
  assert.equal(buildClicks(parseTree(svg)), 3, '…in three clicks');
  assert.equal(buildClicks(parseTree(svg.replace(' data-build-order="1"/>', '/>'))), 6, 'without the order the stops keep their own places');
});

test('the deck init scaffolds passes its own lint — one [click] beat per build, plus the one before', async () => {
  const { mkdtempSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const { rmTemp } = await import('./helpers.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'dl-scaffold-'));
  try {
    const { fileURLToPath } = await import('node:url');
    const cli = fileURLToPath(new URL('../cli/decklight.mjs', import.meta.url));
    const r = spawnSync(process.execPath, [cli, 'init', '--dir', join(dir, 'talk'), 'My Talk', '--no-git'], { encoding: 'utf8', input: '' });
    assert.equal(r.status, 0, r.stderr);
    const html = readFileSync(join(dir, 'talk', 'deck.html'), 'utf8');
    assert.deepEqual(only(staticFindings(html, { dir: join(dir, 'talk'), exists: () => true }), 'clicks-vs-builds'), [],
      'a new deck that warns in its own check teaches the wrong count — and the last build played in silence');
  } finally { rmTemp(dir); }
});

// ── whether a slide's diagram builds ──────────────────────────────────────────

test('an SVG diagram with no build is a hint; a built one, a drawn one, a chart, an icon and an opt-out are not', () => {
  const shapes = '<rect/><rect/><path d="M0 0"/><text>API</text>';
  const html = deck(`  <section><h2>Still</h2><svg viewBox="0 0 10 10">${shapes}</svg></section>
  <section><h2>Drawn</h2><svg data-build="draw">${shapes}</svg></section>
  <section><h2>Grouped</h2><svg><g data-build><g>${shapes}</g><g><rect/></g></g></svg></section>
  <section><h2>Chart</h2><div class="chart" data-chart="bar"><svg>${shapes}</svg></div></section>
  <section><h2>Icon</h2><p>See <svg><path d="M0 0"/></svg> here</p></section>
  <section><h2>Meant</h2><svg data-static-ok>${shapes}</svg></section>
  <section data-static-ok><h2>Meant too</h2><svg>${shapes}</svg></section>
  <section><h2>Illustration</h2><svg><rect/><rect/><path d="M0 0"/><circle/></svg></section>
  <section><h2>Bullets build, the diagram does not</h2><ul data-build><li>a</li><li>b</li></ul><svg>${shapes}</svg><svg>${shapes}</svg></section>`);
  const found = only(staticFindings(html, everything), 'static-diagram');
  assert.deepEqual(found.map((f) => f.slide), [1, 9], 'an illustration with no words is drawn, not explained: no build asked of it');
  assert.ok(found.every((f) => f.level === 'hint'));
  assert.match(found[1].message, /^2 SVG diagrams with no build/, 'one hint per slide, counting its still diagrams');
  assert.match(found[0].message, /data-static-ok/);
});

test('the likely cause of a [click] count that is out of step is named: an empty build group, a lead [click] (#929)', () => {
  // slide 7 of the deck that prompted this: a graphic removed, its <g> left behind
  const emptyGroup = deck(`  <section>
    <h2>Agents</h2>
    <svg viewBox="0 0 10 10"><g data-build data-build-order="1"><rect width="1" height="1"/></g><g data-build data-build-order="2"></g></svg>
    <aside class="notes">Arrive. [click] The box.</aside>
  </section>`);
  const [seven] = only(staticFindings(emptyGroup, everything), 'clicks-vs-builds');
  assert.match(seven.message, /^1 \[click\] marker, 2 build clicks/);
  assert.match(seven.message, /likely an empty build group/);

  // slide 56: notes that open on a [click], so the first beat says nothing
  const lead = deck(`  <section>
    <h2>Steps</h2>
    <ul data-build><li>a</li><li>b</li></ul>
    <aside class="notes">[click] A. [click] B. [click] And then.</aside>
  </section>`);
  const [fiftySix] = only(staticFindings(lead, everything), 'clicks-vs-builds');
  assert.match(fiftySix.message, /^3 \[click\] markers, 2 build clicks/);
  assert.match(fiftySix.message, /likely a \[click\] with nothing before it/);

  // a [click] waiting on a slide with no builds at all is a mismatch too
  const none = deck(`  <section>
    <h2>Quote</h2>
    <blockquote>Said once.</blockquote>
    <aside class="notes">One. [click] Two.</aside>
  </section>`);
  const [quote] = only(staticFindings(none, everything), 'clicks-vs-builds');
  assert.match(quote.message, /^1 \[click\] marker, 0 build clicks: there is no build for a \[click\] to reveal/);

  // and a title with neither says nothing
  const title = deck(`  <section>
    <h1>Title</h1>
    <aside class="notes">Welcome.</aside>
  </section>`);
  assert.deepEqual(only(staticFindings(title, everything), 'clicks-vs-builds'), []);
});

test('the render half reports a character cover-up with its slide and explicit fix', () => {
  const found = renderFindings('<section><h2>Intro</h2></section><section data-face-warning="the narrator covers a table; try data-face=&quot;hide&quot;"><h2>Prices</h2></section>');
  const [cover] = only(found, 'face-cover');
  assert.equal(cover.slide, 2);
  assert.equal(cover.title, 'Prices');
  assert.equal(cover.level, 'warn');
  assert.match(cover.message, /a table.*data-face="hide"/);
});

test('the render half reports the [click] count the engine stamped, providers included (#929)', () => {
  const found = renderFindings('<section><h2>Fine</h2></section>'
    + '<section data-click-mismatch="2 3 empty-build"><h2>Code</h2><pre data-lines="1|2|3"></pre></section>', { slides: 2 });
  const clicks = found.filter((f) => f.rule === 'clicks-vs-builds');
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].slide, 2);
  assert.equal(clicks[0].level, 'warn');
  assert.match(clicks[0].message, /^2 \[click\] markers, 3 build clicks.*likely an empty build group/);
  assert.deepEqual(renderFindings('<section data-click-mismatch="3 3"></section>').filter((f) => f.rule === 'clicks-vs-builds'), [],
    'a stamp that agrees with itself is no finding');
});

test('in Chrome, the [click] count is the browser\'s: a provider counts, and the file\'s estimate is replaced (#929)', async (t) => {
  const { mkdtempSync, writeFileSync, existsSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, resolve } = await import('node:path');
  const { findChrome } = await import('../tools/chrome.mjs');
  const dist = resolve(import.meta.dirname, '..', 'dist');
  if (!findChrome() || !existsSync(join(dist, 'decklight.js'))) { t.skip('needs Chrome and a built dist/'); return; }
  const dir = mkdtempSync(join(tmpdir(), 'dl-clicks-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'deck.html');
  writeFileSync(file, `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${join(dist, 'decklight.css')}"></head><body><div class="decklight">
  <section><h1>Title</h1><aside class="notes">Welcome.</aside></section>
  <section><h2>Forty-three</h2><ul data-build><li>a</li><li>b</li><li>c</li></ul>
    <aside class="notes">Intro. [click] A. [click] B.</aside></section>
  <section><h2>Code</h2><pre data-lines="1|2|3"><code>one
two
three</code></pre>
    <aside class="notes">Code. [click] Line two.</aside></section>
  <section><h2>Ends lit</h2><pre data-lines="1|2|3" data-lines-end="all" data-callouts="One|Two|Three" data-callouts-keep><code>one
two
three</code></pre>
    <aside class="notes">Code. [click] One. [click] Two. [click] Three, and the whole of it.</aside></section>
</div><script src="${join(dist, 'decklight.js')}"></script><script>Decklight.init({});</script></body></html>`);
  const json = async (args) => JSON.parse((await run([file, '--json', ...args])).out)
    .filter((f) => f.rule === 'clicks-vs-builds').map((f) => `${f.slide}: ${f.message.split(':')[0]}`);
  const rendered = await json([]);
  assert.equal(rendered.length, 2, `one finding a slide, not the file's and the browser's both: ${JSON.stringify(rendered)}`);
  assert.ok(!rendered.some((f) => f.startsWith('4:')), 'a walk that ends lit costs no click of its own (#1186), nor do its callouts (#1182)');
  assert.equal(rendered[0], '2: 2 [click] markers, 3 build clicks');
  assert.match(rendered[1], /^3: 1 \[click\] marker, \d+ build clicks$/, 'code stepping counted by the runtime');
  assert.deepEqual(await json(['--no-render']), ['2: 2 [click] markers, 3 build clicks'],
    'from the file alone, a provider\'s steps cannot be counted, so that slide is left out');
});

test('Fix it and Explain further name the element a finding is about, every one a folded row stands for (#1033)', async () => {
  const { agentPrompt, explainPrompt } = await import('../src/core/deckcheck.js');
  const f = { level: 'warn', slide: 3, title: 'T', rule: 'concept-fill', message: 'm', at: { path: [1, 1], tag: 'rect' } };
  assert.match(agentPrompt(f), /The element: the <rect> at element path 1\.1 /);
  assert.match(explainPrompt(f), /the <rect> at element path 1\.1 /);
  const folded = { ...f, ats: [{ path: [1, 0], tag: 'rect' }, { path: [1, 2], tag: 'rect' }] };
  assert.match(agentPrompt(folded), /The 2 elements: the <rect> at element path 1\.0, the <rect> at element path 1\.2/);
  assert.doesNotMatch(agentPrompt({ ...f, at: undefined }), /element path/, 'a finding about no one element says nothing of one');
});

test('code sized by hand is a warning that names data-fit (#1185)', () => {
  const html = deck(`  <section><h2>Pre</h2><pre style="font-size: 1.4em"><code>SELECT 1;</code></pre></section>
  <section style="font-size:30px"><h2>Section</h2><pre data-fit><code>SELECT 1;</code></pre></section>
  <section style="font-size:30px"><h2>No code</h2><p>words</p></section>
  <section><h2>Fitted</h2><pre data-fit="fill" style="color: red"><code>SELECT 1;</code></pre></section>`);
  const found = only(staticFindings(html, everything), 'code-font-size');
  assert.deepEqual(found.map((f) => f.slide), [1, 2], 'a section with no code, and a block with no size, are left alone');
  assert.ok(found.every((f) => f.level === 'warn' && /data-fit/.test(f.message) && /data-fit="fill"/.test(f.message)));
  assert.match(found[0].message, /<pre> sets font-size: 1\.4em/);
  assert.deepEqual(found[0].at, { path: [1], tag: 'pre' }, 'the block is named, for Fix it');
  assert.match(found[1].message, /the slide sets font-size: 30px and holds code/);
});

test('callouts past the last line step are a warning, and cost no click of their own (#1182)', () => {
  const html = deck(`  <section><h2>Fine</h2><pre data-lines="1|2" data-callouts="One|Two|"><code>a
b</code></pre><aside class="notes">Code. [click] One. [click] Two.</aside></section>
  <section><h2>Too many</h2><pre data-lines="1|2" data-callouts="One|Two|Three"><code>a
b</code></pre></section>
  <section><h2>No steps</h2><pre data-callouts="One"><code>a</code></pre></section>
  <section><h2>Aside</h2><pre id="q" data-lines="1|2"><code>a
b</code></pre><aside class="callouts" data-for="q"><p>One</p><p data-step="3">Three</p></aside></section>
  <section><h2>Nothing to label</h2><pre data-lines="1"><code>a</code></pre><aside class="callouts" data-for="nope"><p>One</p></aside></section>
  <section><h2>By order</h2><pre data-lines="1|2"><code>a
b</code></pre><aside class="callouts"><p>One</p><p>Two</p></aside></section>`);
  const all = staticFindings(html, everything);
  const found = only(all, 'code-callouts');
  assert.deepEqual(found.map((f) => f.slide), [2, 3, 4, 5], 'one label a step reads clean, in the attribute or in an aside');
  assert.match(found[0].message, /3 callouts for 2 line steps — a label past step 2 is never shown/);
  assert.deepEqual(found[0].at, { path: [1], tag: 'pre' });
  assert.match(found[1].message, /give the block data-lines/);
  assert.match(found[2].message, /labels step 3, and its block has 2 line steps/);
  assert.match(found[3].message, /for "nope", and no block with data-lines on this slide has that id/);
  assert.ok(!all.some((f) => f.slide === 1 && f.rule === 'clicks-vs-builds'), 'the walk with its callouts takes the clicks its notes have');
});

test('a framed web page is a warning: blank in no-trust mode, in a video export and offline', () => {
  const html = deck(`  <section><h2>Live</h2><iframe src="https://status.example.com/board" title="Status"></iframe></section>
  <section><h2>Ours</h2><iframe src="local/page.html" title="Ours"></iframe></section>`);
  const found = only(staticFindings(html, everything), 'web-page');
  assert.equal(found.length, 1, 'a page beside the deck is the deck’s own');
  assert.equal(found[0].slide, 1);
  assert.equal(found[0].level, 'warn');
  assert.match(found[0].message, /status\.example\.com is blank in no-trust mode, in a video export and offline/);
});

// ── figures (DECK_ANATOMY, #1181) ───────────────────────────────────────────

test('a figure that builds is one click, value and label together; a row of them builds one a click', () => {
  const one = '<div class="figure" data-build><p data-figure>94%</p><p>of requests</p><small>since March</small></div>';
  assert.equal(buildClicks(parseTree(one)), 1, 'never a click for the value, one for the label');
  const row = `<div class="figures" data-build>${['$1.2M', '94%', '3×'].map((v) => `<div class="figure"><p data-figure>${v}</p><p>label</p></div>`).join('')}</div>`;
  assert.equal(buildClicks(parseTree(row)), 3);
  const html = deck(`  <section><h2>Row</h2>${row}<aside class="notes">Three. [click] One. [click] Two. [click] Three.</aside></section>`);
  assert.deepEqual(only(staticFindings(html, everything), 'clicks-vs-builds'), [], 'a [click] beat a figure');
});

test('a figure whose value is more than a few characters is a warning: a sentence is not a figure', () => {
  const html = deck(`  <section><div class="figure"><p data-figure data-count>$12.5M</p><p>a year</p></div></section>
  <section><div class="figure"><p data-figure>Most of our requests</p><p>never reach the database</p></div></section>
  <section><div class="figure"><p data-figure>3&times;</p><p>faster</p></div><div class="figure"><p data-figure> <strong>1,500,000</strong> </p></div></section>`);
  const found = only(staticFindings(html, everything), 'figure-long');
  assert.deepEqual(found.map((f) => f.slide), [2, 3]);
  assert.equal(found[0].level, 'warn');
  assert.match(found[0].message, /the figure's value "Most of our requests" is 20 characters — a figure is a number and its unit \(94%, \$1\.2M, 3×\), at most 8: put the words in its label/);
  assert.deepEqual(found[0].at, { path: [0, 0], tag: 'p' });
  assert.match(found[1].message, /"1,500,000" is 9 characters/, 'read as a reader sees it: tags out, spaces trimmed');
});

test('a chart is read as the runtime reads it: what it refuses is an error, what it draws without a warning (#1189)', () => {
  const chart = (json, type = 'line') => `<div class="chart" data-chart="${type}"><script type="application/json">${JSON.stringify(json)}</script></div>`;
  const fine = { labels: ['Q1', 'Q2', 'Q3'], now: 'Q2', threshold: { y: 5, label: 'alert' },
    series: [{ name: 's', data: [1, 2, 3], dashFrom: 'Q2', band: { low: [1, 1, 2], high: [1, 3, 4] }, markers: [{ at: 'Q3', label: 'x' }] }] };
  const html = deck(`  <section><h2>Fine</h2>${chart(fine)}${chart({ labels: ['a'], series: [{ data: [1] }] }, 'bar')}</section>
  <section><h2>Refused</h2>${chart({ ...fine, series: [{ data: [1], band: { low: 1 } }] })}<div class="chart" data-chart="bar"><script type="application/json">{ not json }</script></div></section>
  <section><h2>Drawn without</h2>${chart({ ...fine, now: 'Q9', series: [{ ...fine.series[0], dashFrom: 7, band: { low: [1], high: [2, 3, 4] } }] })}</section>`);
  const found = only(staticFindings(html, everything), 'chart');
  assert.deepEqual(found.map((f) => [f.slide, f.level]), [[2, 'error'], [2, 'error'], [3, 'warn'], [3, 'warn'], [3, 'warn']], 'a fine chart says nothing');
  assert.match(found[0].message, /error box instead of a chart: series 1: "band" must be/);
  assert.match(found[1].message, /invalid JSON/);
  assert.deepEqual(found[0].at, { path: [1], tag: 'div' }, 'the chart is named, for Fix it');
  assert.match(found.slice(2).map((f) => f.message).join('\n'), /band's "low" has 1 value for 3 labels[^]*"dashFrom": 7 names no label[^]*"now": "Q9" names no label/);
});

test('parked slides are reported and checker addresses match implied list closes', () => {
  const html = '<div class="decklight"><!-- <section>Parked</section> -->'
    + '<section><ul><li class="build">Short<li class="build" data-figure>Words that are too long for a figure</ul></section></div>';
  const findings = staticFindings(html);
  assert.match(findings.find((item) => item.rule === 'parked-slide').message, /not shown, not numbered/);
  const target = findings.find((item) => item.rule === 'figure-long');
  assert.equal(target.slide, 1);
  assert.deepEqual(target.at, { path: [0, 1], tag: 'li' });
  const [index, ...path] = target.at.path;
  const { seg, r } = locateElement(html, target.slide, index);
  const el = seg.slice(r.start, r.end);
  const hit = nodeAt(el, path, { slide: target.slide, index, tag: target.at.tag });
  assert.equal(el.slice(hit.start, hit.end), '<li class="build" data-figure>Words that are too long for a figure');
});
