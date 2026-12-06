// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// An element pasted onto a slide (PRESENTING_EDITING, the clipboard): cleaned
// on the server first, whatever it came from, then its ids and diagram names
// made its own, then placed where a new block lands. A template slide refuses.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizePasted, relativeAssets } from '../cli/paste.mjs';
import { pasteSlideElement } from '../cli/edit.mjs';

const DECK = `<div class="decklight">
  <section>
    <h2>One</h2>
    <p id="intro">First</p>
    <svg viewBox="0 0 100 50"><g data-node="box"><rect/></g></svg>
  </section>
  <section data-layout="split">
    <h2>Two</h2>
    <div><p>Left</p></div>
    <div><p>Right</p></div>
  </section>
  <section data-template="acme/divider"><h2>Three</h2></section>
</div>`;

test('nothing that runs is ever kept, and each kind left out is named once', () => {
  const { html, dropped } = sanitizePasted(`<div class="x" onclick="a()"><p onmouseover="b()">Hi</p>
    <a href="javascript:alert(1)">l</a> <a href=" JaVaScRiPt:x">m</a> <a href="data:text/html,<b>">n</a>
    <img src="a.png" onerror="c()"><iframe src="https://e/"></iframe><iframe srcdoc="<b>">x</iframe>
    <object data="x"></object><embed src="y"><script>d()</script><style>p{}</style><link rel="stylesheet" href="z">
    <svg><script>e()</script><a xlink:href="javascript:f()">s</a></svg><form action="/x"><input></form>
    <div style="background: url(javascript:g())">s</div><div style="color: red">kept</div><!-- <script>h()</script> --></div>`);
  for (const bad of ['onclick', 'onmouseover', 'onerror', 'javascript:', 'data:text/html', '<iframe', 'srcdoc', '<object', '<embed', '<script', '<style', '<link', '<form', 'url(javascript']) {
    assert.ok(!html.toLowerCase().includes(bad.toLowerCase()), `${bad} left in: ${html}`);
  }
  assert.match(html, /<div style="color: red">kept<\/div>/, 'a style that only styles stays');
  assert.match(html, /<img src="a\.png">/, 'the picture stays, without its handler');
  for (const said of ['a script', 'a style block', 'a frame', 'an embedded object', 'a linked file', 'a form', 'an onclick handler', 'an onerror handler', 'a javascript: link', 'a data: link', 'a style that runs code']) {
    assert.ok(dropped.includes(said), `${said} not said: ${dropped}`);
  }
  assert.equal(new Set(dropped).size, dropped.length, 'each said once');
  assert.deepEqual(sanitizePasted('<p class="lead">Plain <em>words</em> <a href="https://x.example/">ok</a> <img src="https://cdn.example/p.png"></p>').dropped, [],
    'words, emphasis, an http link and an absolute picture are content');
});

test('the files a paste points at, relative ones only', () => {
  assert.deepEqual(relativeAssets('<img src="assets/a.png"><img src=b.png><img src="https://x/y.png"><a href="#top">t</a><a href="/abs">a</a><img src="assets/a.png?v=2">'),
    ['assets/a.png', 'b.png']);
});

test('a paste lands after the element, its id and diagram names its own, every other byte kept', () => {
  const out = pasteSlideElement(DECK, 1, { index: 1, markup: '<p id="intro" class="lead">Pasted <strong>here</strong></p>' });
  assert.equal(out.index, 2);
  assert.equal(out.markup, '<p class="lead">Pasted <strong>here</strong></p>', 'an id the page would have twice goes');
  assert.equal(out.html, DECK.replace('<p id="intro">First</p>\n', '<p id="intro">First</p>\n    <p class="lead">Pasted <strong>here</strong></p>\n'));
  const svg = pasteSlideElement(DECK, 1, { index: 2, markup: '<svg viewBox="0 0 100 50"><g data-node="box"><rect/></g></svg>' });
  assert.match(svg.markup, /data-node="box-2"/, 'a copied diagram on the same slide is a second diagram, not a second view');
  const last = pasteSlideElement(DECK, 1, { index: null, markup: '<p>At the end</p>' });
  assert.match(last.html, /<svg[\s\S]*?<\/svg>\n    <p>At the end<\/p>\n  <\/section>/, 'nothing selected: last on the slide');
});

test('with a column selected, the paste lands inside it; on a template slide it is refused', () => {
  const into = pasteSlideElement(DECK, 2, { index: 1, path: [0], markup: '<p>Also left</p>' });
  assert.equal(into.index, 1);
  assert.deepEqual(into.path, [1]);
  assert.match(into.html, /<div><p>Left<\/p><p>Also left<\/p><\/div>|<div><p>Left<\/p>\s*<p>Also left<\/p>\s*<\/div>/);
  assert.throws(() => pasteSlideElement(DECK, 3, { markup: '<p>x</p>' }), (e) => e.status === 409 && /template's slots/.test(e.message));
});

test('what cleans to nothing, or is nothing, is refused with what was left out', () => {
  assert.throws(() => pasteSlideElement(DECK, 1, { markup: '<script>x()</script>' }), (e) => e.status === 400 && /nothing left to paste: a script was left out/.test(e.message));
  assert.throws(() => pasteSlideElement(DECK, 1, { markup: '   ' }), /nothing to paste/);
  const r = pasteSlideElement(DECK, 1, { index: 1, markup: '<p onclick="x()">Hi</p>' });
  assert.deepEqual(r.dropped, ['an onclick handler']);
});

// ── the rebuild from an allowlist (PRESENTING_EDITING, the clipboard) ──────

import { DROPPED_ELEMENTS, stillRuns, pasteSection } from '../cli/paste.mjs';
import { executableAttributes } from '../cli/audit.mjs';
import { htmlTokens } from '../tools/deck-html.mjs';

const NAMES = DROPPED_ELEMENTS.map(([t]) => t);
const ANY_DROPPED = new RegExp(`<\\/?(?:${NAMES.join('|')})(?![a-z0-9])`, 'i');
/** What a browser would find in `html` that a paste never keeps: a dropped element's tag, or an attribute that runs. */
const runsIn = (html) => {
  const bad = [];
  if (ANY_DROPPED.test(html)) bad.push('a dropped tag');
  if (executableAttributes(html).length) bad.push('an executable attribute');
  for (const t of htmlTokens(html)) {
    if ((t.type === 'start' || t.type === 'end') && NAMES.includes(t.name)) bad.push(`<${t.name}>`);
    if (t.type === 'start' && t.attrs.some((a) => a.name.startsWith('on') || a.name === 'srcdoc')) bad.push('a handler');
  }
  return bad;
};

test('a tag split around another element is not a tag once that element is gone', () => {
  for (const payload of [
    '<scr<script>x</script>ipt>alert(1)</scr</script>ipt>',
    '<section><scr<iframe></iframe>ipt>alert(1)</script x></section>',
  ]) {
    const { html, dropped } = sanitizePasted(payload);
    assert.ok(!/<script/i.test(html), `a script in: ${html}`);
    assert.deepEqual(runsIn(html), [], html);
    assert.ok(dropped.includes('a script'), `"a script" not said: ${dropped}`);
  }
  const slide = pasteSection('<section><scr<iframe></iframe>ipt>alert(1)</script x></section>');
  assert.ok(!/<script/i.test(slide.section));
});

test('an end tag with anything after its name still goes', () => {
  for (const close of ['</script x>', '</SCRIPT\n>', '</script/>', '</script\t>', '</ScRiPt foo="bar">']) {
    const { html, dropped } = sanitizePasted(`<p>a${close}b</p>`);
    assert.equal(html, '<p>ab</p>', close);
    assert.deepEqual(dropped, ['a script'], close);
  }
});

test('split-tag permutations of every dropped element leave no dropped element and nothing that runs', () => {
  // nested in itself and in each other, an attribute or whitespace in the end tag
  const inners = (b) => [`<${b}></${b}>`, `</${b}>`, `<${b} x="1">y</${b.toUpperCase()} >`, `<!--c-->`];
  const closes = (a) => [`</${a} x>`, `</${a.toUpperCase()}\n>`, `</${a}/>`];
  let cases = 0;
  for (const a of NAMES) {
    for (const b of NAMES) {
      for (let cut = 1; cut < a.length; cut++) {
        const [head, tail] = [a.slice(0, cut), a.slice(cut)];
        for (const inner of inners(b)) {
          for (const close of closes(a)) {
            const closeSplit = `</${head}${inner}${tail}>`;
            const payload = `<div><${head}${inner}${tail} src="x" onerror="alert(1)">alert(1)${close}${closeSplit}`
              + `<img src=x onerror=alert(1)><a href="jav&#x61;script:alert(1)">l</a></div>`;
            let out;
            assert.doesNotThrow(() => { out = sanitizePasted(payload); }, payload);
            assert.deepEqual(runsIn(out.html), [], `${payload}\n→ ${out.html}`);
            if (cases++ % 7 === 0) assert.equal(sanitizePasted(out.html).html, out.html, `cleaning twice changes nothing: ${payload}`);
          }
        }
      }
    }
  }
  assert.ok(cases > 10000, `${cases} cases`);
});

test('markup a parser reads two ways is written one way', () => {
  // a title holds words wherever it lands, so nothing inside it can end it early
  const t = sanitizePasted('<svg><title><p title="</title><img src=x onerror=alert(1)>">x</p></title></svg>').html;
  assert.deepEqual(runsIn(t), [], t);
  // a quote is a quote only after `=`; a value never carries a `<`
  for (const odd of ['<p a"b><script>x()</script>">', '<p title="a<script>b">c</p>', '<img src=x/onerror=alert(1)>', '<p/onclick=alert(1)>x</p>',
    '<svg><set attributeName="href" to="javascript:alert(1)"/><animate attributeName="href" values="0;jav&#x09;ascript:alert(1)"/></svg>',
    '<a href=" &#14;javascript:alert(1)">x</a>', '<a href="javascript&colon;alert(1)">x</a>', '<math><mi xlink:href="data:text/html,x">m</mi></math>',
    '<style><img src=x onerror=alert(1)></style>', '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>',
    '<!--><img src=x onerror=alert(1)>-->', '<!--x--!><img src=x onerror=alert(1)>', '<textarea><img src=x onerror=alert(1)></textarea>']) {
    const { html } = sanitizePasted(odd);
    assert.deepEqual(runsIn(html), [], `${odd}\n→ ${html}`);
    assert.ok(!/<[a-z]+[^>]*\son[a-z]+\s*=/i.test(html), `${odd}\n→ ${html}`);
  }
});

/** What an editor's own copy puts on the clipboard: kept exactly, nothing said. */
const NORMAL = {
  slide: `<section data-layout="split" class="dark" data-transition="fade">
      <h2>Why it <em>matters</em></h2>
      <div class="column"><p class="lead">Ship it on Monday &amp; tell the team.</p></div>
      <div class="column"><p data-build="2">Then say it <strong>twice</strong>.</p></div>
      <aside class="notes"><p>Pause here. ⟨CLICK⟩ Then the second column.</p></aside>
    </section>`,
  list: `<ul class="steps" data-build="each">
  <li>Read the brief</li>
  <li data-build="2">Write a <code>&lt;section&gt;</code></li>
  <li><a href="https://example.com/guide?a=1&amp;b=2" target="_blank" rel="noopener">The guide</a></li>
</ul>`,
  table: `<table class="compare">
  <thead><tr><th scope="col">Plan</th><th scope="col" style="text-align: right">Price</th></tr></thead>
  <tbody>
    <tr><td>Free</td><td style="text-align: right">$0</td></tr>
    <tr><td colspan="2" data-build="2"><mark>Everything else</mark></td></tr>
  </tbody>
</table>`,
  picture: '<figure><img src="https://cdn.example.com/photos/harbour.jpg" alt="The harbour at dawn" width="1200" height="800" loading="lazy"><figcaption>The harbour, 6 am</figcaption></figure>',
  diagram: `<svg viewBox="0 0 400 200" role="img" aria-label="Request flow" class="diagram">
  <title>Request flow</title>
  <defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z"/></marker></defs>
  <g data-node="client" data-build="1"><rect x="10" y="70" width="100" height="60" rx="8"/><text x="60" y="105" text-anchor="middle">Client</text></g>
  <g data-node="server" data-build="2"><rect x="290" y="70" width="100" height="60" rx="8" style="fill: var(--accent)"/><text x="340" y="105" text-anchor="middle">Server</text></g>
  <path data-edge="client-server" d="M110,100 L290,100" marker-end="url(#arrow)" stroke-dasharray="4 2"/>
  <use href="#arrow" xlink:href="#arrow"/>
</svg>`,
};

test('a normal paste is unchanged, byte for byte', () => {
  for (const [what, markup] of Object.entries(NORMAL)) {
    assert.deepEqual(sanitizePasted(markup), { html: markup, dropped: [] }, what);
  }
  assert.equal(pasteSection(NORMAL.slide).section, NORMAL.slide.trim());
  for (const what of ['list', 'table', 'picture']) {
    assert.equal(pasteSlideElement(DECK, 2, { index: 0, markup: NORMAL[what] }).markup, NORMAL[what], what);
  }
});

test('markup that still runs after cleaning is named, so the paste is refused rather than written', () => {
  for (const bad of ['<script>x()</script>', '<p onclick="x()">a</p>', '<a href="javascript:x()">a</a>', '<iframe src="https://x/"></iframe>', '<!-- x -->', '<blink>x</blink>']) {
    assert.ok(stillRuns(bad), bad);
  }
  for (const markup of Object.values(NORMAL)) assert.equal(stillRuns(markup), null);
});
