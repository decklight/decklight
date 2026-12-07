// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// sectionChildRanges: the raw-position top-level-child walker element edit
// mode (#112) addresses elements by. Deliberately hostile fixtures — nested
// same-name tags, self-closing SVG children, void elements, comments, and a
// quoted `>` in an attribute — since a naive same-tag-name counter gets every
// one of them wrong.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deleteSlide, locateSlide, sectionChildRanges, isHiddenSection, sectionBodies, slideName, slideNamesPhrase, SLIDES_TAIL } from '../tools/deck-html.mjs';
import { slideCalled } from '../src/core/deckcheck.js';

// sectionChildRanges takes `parts[idx]` exactly as locateSlide hands it back —
// this helper is what every real caller (cli/edit.mjs) does first.
function ranges(deckHtml, slide) {
  const { parts, idx } = locateSlide(deckHtml, slide);
  const seg = parts[idx];
  return sectionChildRanges(seg).map((r) => ({ tag: r.tag, text: seg.slice(r.start, r.end) }));
}

test('flat children, title included as a raw child (not filtered as chrome)', () => {
  const deck = '<section><h2>Title</h2><ul><li>one</li></ul></section>';
  assert.deepEqual(ranges(deck, 1), [
    { tag: 'h2', text: '<h2>Title</h2>' },
    { tag: 'ul', text: '<ul><li>one</li></ul>' },
  ]);
});

test('a nested div of the SAME tag name ends at its own close, not the outer one', () => {
  const deck = '<section><div><div>inner</div> after</div><p>next</p></section>';
  const r = ranges(deck, 1);
  assert.equal(r.length, 2);
  assert.equal(r[0].text, '<div><div>inner</div> after</div>');
  assert.equal(r[1].text, '<p>next</p>');
});

test('self-closing SVG children never open a nesting level', () => {
  const deck = '<section><svg><g><circle/><path d="M0 0"/></g></svg><h2>t</h2></section>';
  const r = ranges(deck, 1);
  assert.equal(r.length, 2);
  assert.equal(r[0].tag, 'svg');
  assert.equal(r[0].text, '<svg><g><circle/><path d="M0 0"/></g></svg>');
  assert.equal(r[1].tag, 'h2');
});

test('void elements (br, img) close themselves without a matching close tag', () => {
  const deck = '<section><p>a<br>b</p><img src="x.png"><h2>t</h2></section>';
  const r = ranges(deck, 1);
  assert.deepEqual(r.map((x) => x.tag), ['p', 'img', 'h2']);
  assert.equal(r[1].text, '<img src="x.png">');
});

test('a comment between children is not a child itself', () => {
  const deck = '<section><h2>t</h2><!-- a note --><p>x</p></section>';
  const r = ranges(deck, 1);
  assert.deepEqual(r.map((x) => x.tag), ['h2', 'p']);
});

test('a quoted `>` inside an attribute does not end the tag early', () => {
  const deck = '<section><div data-note="a > b">x</div><h2>t</h2></section>';
  const r = ranges(deck, 1);
  assert.equal(r[0].text, '<div data-note="a > b">x</div>');
  assert.equal(r[1].tag, 'h2');
});

test('<script>/<style> bodies are opaque — embedded JSON is never tag-parsed', () => {
  const deck = '<section><script>const spec = { html: "<div>" };</script><h2>t</h2></section>';
  const r = ranges(deck, 1);
  assert.equal(r.length, 2);
  assert.equal(r[0].tag, 'script');
  assert.equal(r[0].text, '<script>const spec = { html: "<div>" };</script>');
  assert.equal(r[1].tag, 'h2');
});

test('an aside (notes) is a raw child too, at its own index', () => {
  const deck = '<section><h2>t</h2><aside class="notes"><p>hi</p></aside></section>';
  const r = ranges(deck, 1);
  assert.deepEqual(r.map((x) => x.tag), ['h2', 'aside']);
});

test('ranges are directly spliceable: slice(0,start)+repl+slice(end) round-trips', () => {
  const { parts, idx } = locateSlide('<section><h2>old</h2><p>keep</p></section>', 1);
  const seg = parts[idx];
  const [h2] = sectionChildRanges(seg);
  const rewritten = seg.slice(0, h2.start) + '<h2>new</h2>' + seg.slice(h2.end);
  parts[idx] = rewritten;
  assert.equal(parts.join(''), '<section><h2>new</h2><p>keep</p></section>');
});

test('malformed <section> tag throws, like locateSlide throwing on a bad index', () => {
  assert.throws(() => sectionChildRanges('no angle bracket here'), /malformed <section> tag/);
});

test('the Node and runtime escapes are the same function, spelled twice', async () => {
  // src/ bundles into a zero-dependency artifact, so it cannot import
  // tools/escape.mjs and keeps its own copy. Two copies is the layering's
  // price; two BEHAVIOURS is how this area got into trouble in the first
  // place — four escapes existed, two of them named escapeHtml, escaping
  // three different sets. This fails the moment one side grows a character
  // the other does not.
  const { escapeHtml: node } = await import('../tools/escape.mjs');
  const { escapeHtml: runtime } = await import('../src/core/escape.js');

  const corpus = [
    'plain text', 'a & b', '<script>alert(1)</script>', 'say "hi"',
    "it's fine", '<a href="x">', 'a&amp;b already escaped', '&<>"\'',
    '', '1 < 2 && 3 > 2', 'ünïcødé — em dash', '</style><img onerror=x>',
  ];
  for (const s of corpus) {
    assert.equal(runtime(s), node(s), `escapes disagree on ${JSON.stringify(s)}`);
  }

  // and the contract itself: safe in text and in a double-quoted attribute
  assert.equal(node('<a href="x">&'), '&lt;a href=&quot;x&quot;&gt;&amp;');
  assert.equal(node('&lt;'), '&amp;lt;', 'ampersand first, or escapes double-escape');
});


test('isHiddenSection reads the open tag and nothing else', () => {
  const bodies = sectionBodies('<section data-hidden><p>data-hidden</p></section><section><p data-hidden>x</p></section><section data-hidden="true"></section>');
  assert.deepEqual(bodies.map(isHiddenSection), [true, false, true], 'the attribute counts on the section, not on a child');
});

test('slideName calls a slide by its heading, else a few words, and never by its number', () => {
  const name = (html) => slideName(sectionBodies(html)[0]);
  assert.equal(name('<section><h2>The <em>Freshness</em> Problem</h2><p>x</p></section>'), '"The Freshness Problem"');
  assert.equal(name('<section><p>lead</p><h3>Later heading</h3></section>'), '"Later heading"', 'any h1-h3, wherever it sits');
  assert.equal(name('<section><svg role="img" aria-label="Kafka to agents"><text>k</text></svg></section>'), 'the "Kafka to agents" diagram');
  assert.equal(name('<section><p>Thank you all for coming tonight, truly</p><aside class="notes">said, not shown</aside></section>'),
    'the slide "Thank you all for coming…"', 'the opening words, never the notes');
  assert.equal(name('<section data-layout="split"></section>'), 'the split slide');
  assert.equal(name('<section></section>'), 'an empty slide');
  const long = name(`<section><h2>${'word '.repeat(20)}</h2></section>`);
  assert.ok(long.length <= 42 && long.endsWith('…"'), long);
  assert.doesNotMatch([long, name('<section></section>')].join(' '), /slide \d/);
});

test('slideNamesPhrase joins two names and counts the rest; SLIDES_TAIL finds any of them', () => {
  assert.equal(slideNamesPhrase(['"A"']), '"A"');
  assert.equal(slideNamesPhrase(['"A"', '"B"', '"A"']), '"A" and "B"');
  assert.equal(slideNamesPhrase(['"A"', 'the split slide', '"C"']), '"A" and 2 other slides');
  assert.equal(slideNamesPhrase([]), '');
  for (const tail of ['on slides 2 and 3', 'on the deck', 'on "A"', 'on "A" and the slide "b c"', 'on the "k" diagram and 4 other slides', 'on an untitled slide']) {
    assert.equal(`fix: off-role ${tail}`.replace(SLIDES_TAIL, ''), 'fix: off-role', tail);
  }
});

test('the page names a finding\'s slide by its title too, and a number-only title as untitled', () => {
  assert.equal(slideCalled({ slide: 4, title: 'Pricing' }), '"Pricing"');
  assert.equal(slideCalled({ slide: 4, title: 'slide 4' }), 'an untitled slide');
  assert.equal(slideCalled({ slide: 4 }), 'an untitled slide');
  assert.match(slideCalled({ slide: 4, title: 'a very long opening line that runs well past forty characters' }), /^"[^"]{1,40}…"$/);
});

test('slide operations use only real stage children and preserve the bytes outside the target', () => {
  const one = '<SECTION data-title="a > b"><h2>One</h2><section>Nested</section></SECTION>';
  const two = '<section><pre>&lt;/section&gt;</pre><h2>Two</h2></section>';
  const parked = '<!-- <section><h2>Parked</h2></section> -->';
  const other = '<script type="application/json">"<section>"</script>'
    + '<style>.example::before { content: "<section>"; }</style>'
    + '<template><section>Template</section></template>';
  const before = '<div class="decklight"><div class="decklight-stage">' + one + parked + other;
  const after = '</div><section>Outside the stage</section></div>';
  const deck = before + two + after;
  assert.equal(sectionBodies(deck).length, 2);
  assert.deepEqual(ranges(deck, 1).map(({ tag }) => tag), ['h2', 'section']);
  assert.deepEqual(ranges(deck, 2).map(({ tag }) => tag), ['pre', 'h2']);
  assert.equal(deleteSlide(deck, 2), before + after);
  const { parts } = locateSlide(deck, 2);
  assert.equal(parts.join(''), deck);
});
