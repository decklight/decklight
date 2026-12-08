// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// A slide's own settings, written on its <section> tag (setSlideAttrs, the
// inspector's Slide tab, PRESENTING_EDITING): each in its place, its quote
// kept, every other byte of the deck untouched, and anything the vocabulary
// does not list refused before a byte is written.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setSlideAttrs, SLIDE_ATTR_NAMES } from '../cli/edit.mjs';
import { ATTRIBUTES } from '../shared/vocabulary.mjs';
import { ATTRIBUTE_DOCS } from '../cli/vocabulary-docs.mjs';
import { SLIDE_FIELDS, BACKGROUND_FIELDS, TITLE_FIELDS, NARRATION_FIELDS, TRANSITIONS, POSITIONS, parseClock, clockText, writeFor, fieldValue, dimValue, morphEdits, stepChoices } from '../src/core/slide-settings.js';
import { stepRuns } from '../shared/steps.mjs';

const DECK = `<!doctype html>
<html><body>
  <div class="decklight">
    <section class='intro' data-transition='fade'>
      <h2>One</h2>
    </section>
    <section
      data-layout="centered"
      data-pin="120">
      <h2>Two</h2>
    </section>
  </div>
</body></html>
`;

const tagOf = (html, n) => html.match(/<section\b[^>]*>/g)[n - 1];

test('a value is written where the attribute stands, its quote kept, or added last', () => {
  const out = setSlideAttrs(DECK, 1, { 'data-transition': 'flip', 'data-module': 'Words' });
  assert.equal(tagOf(out, 1), `<section class='intro' data-transition='flip' data-module="Words">`);
  assert.equal(out.replace(tagOf(out, 1), ''), DECK.replace(tagOf(DECK, 1), ''), 'every other byte of the deck is the same');
});

test('a tag over several lines keeps its lines; null takes one off with the space before it', () => {
  const out = setSlideAttrs(DECK, 2, { 'data-pin': 'none' });
  assert.equal(tagOf(out, 2), '<section\n      data-layout="centered"\n      data-pin="none">');
  assert.equal(tagOf(setSlideAttrs(DECK, 2, { 'data-pin': null }), 2), '<section\n      data-layout="centered">');
  assert.equal(setSlideAttrs(DECK, 2, { 'data-module': null }), DECK, 'taking off what is not there changes nothing');
});

test('true writes it bare, in place of a value it had', () => {
  assert.equal(tagOf(setSlideAttrs(DECK, 2, { 'data-pin': true }), 2), '<section\n      data-layout="centered"\n      data-pin>');
  const morph = setSlideAttrs(DECK, 1, { 'data-auto-animate': true });
  assert.equal(tagOf(morph, 1), `<section class='intro' data-transition='fade' data-auto-animate>`);
  assert.equal(setSlideAttrs(morph, 1, { 'data-auto-animate': true }), morph, 'the same again changes nothing');
});

test('a chapter name is text, escaped the one way every attribute is', () => {
  const out = setSlideAttrs(DECK, 1, { 'data-module': 'Q&A: "the end"' });
  assert.match(tagOf(out, 1), / data-module="Q&amp;A: &quot;the end&quot;">$/);
  for (const bad of ['', ' padded ', 'two\nlines', 'x'.repeat(121)]) {
    assert.throws(() => setSlideAttrs(DECK, 1, { 'data-module': bad }), /not a value data-module takes/, JSON.stringify(bad));
  }
});

test('each value is the one shape its attribute takes', () => {
  const ok = {
    'data-transition': ['none', 'fade', 'slide', 'scale', 'flip'],
    'data-timing': ['1', '90', '3600'],
    'data-pin': [true, 'none', '120', '99.5'],
    'data-background-size': ['cover', 'contain'],
    'data-background-position': ['center', 'top left', '50% 20%'],
    'data-background-dim': ['0', '0.4', '1'],
    'data-background-video': ['media/loop.mp4'],
    'data-narration-pause': ['0.5', '2'],
    'data-video-hold': ['12'],
  };
  for (const [name, values] of Object.entries(ok)) for (const v of values) assert.doesNotThrow(() => setSlideAttrs(DECK, 1, { [name]: v }), `${name}=${v}`);
  const bad = {
    'data-transition': ['spin', true, 3],
    'data-timing': ['0', '-1', '1.5', 'soon', true],
    'data-pin': ['top', '-4'],
    'data-background-size': ['50%'],
    'data-background-position': ['center; color: red', 'middle'],
    'data-background-dim': ['1.5', '-0.1', '40%'],
    'data-background-video': ['https://x.invalid/a.mp4', '/abs.mp4', '../up.mp4'],
    'data-auto-animate': ['yes', ''],
    'data-narration-pause': ['61'],
  };
  for (const [name, values] of Object.entries(bad)) {
    for (const v of values) assert.throws(() => setSlideAttrs(DECK, 1, { [name]: v }), /not a value/, `${name}=${JSON.stringify(v)}`);
  }
});

test('a name it does not write is refused, and a refusal writes nothing at all', () => {
  for (const name of ['data-layout', 'data-template', 'data-hidden', 'data-background-image', 'data-face', 'class', 'onclick', '__proto__']) {
    assert.throws(() => setSlideAttrs(DECK, 1, { [name]: 'x' }), /not a slide attribute this server writes/, name);
  }
  assert.throws(() => setSlideAttrs(DECK, 1, { 'data-transition': 'flip', 'data-timing': 'soon' }), /not a value/,
    'one bad value in a set refuses the whole set');
  assert.throws(() => setSlideAttrs(DECK, 1, {}), /bad set/);
  assert.throws(() => setSlideAttrs(DECK, 3, { 'data-transition': 'flip' }), /no slide 3/);
});

test('every name it writes is a slide attribute the vocabulary lists', () => {
  const listed = new Set(ATTRIBUTES.map((a) => a.name));
  for (const name of SLIDE_ATTR_NAMES) {
    assert.ok(listed.has(name), `${name} is not in ATTRIBUTES`);
    assert.match(ATTRIBUTE_DOCS[name]?.on ?? '', /\bsection\b/, `${name} is not documented as a slide's`);
  }
});

// ── the Slide tab's side: src/ cannot import cli/, so this holds them together

test('every field of the Slide tab writes an attribute the server writes, or goes through its own route', () => {
  for (const f of [...SLIDE_FIELDS, ...BACKGROUND_FIELDS, ...TITLE_FIELDS, ...NARRATION_FIELDS]) {
    if (f.route === 'hidden') { assert.equal(f.attr, 'data-hidden'); continue; }
    assert.ok(SLIDE_ATTR_NAMES.includes(f.attr), `${f.attr} is not in the server's allow-list`);
  }
  const vocab = ATTRIBUTES.find((a) => a.name === 'data-transition').values;
  assert.deepEqual(TRANSITIONS, vocab, 'the transitions offered are the ones the vocabulary lists');
});

test('a planned time is typed as m:ss or seconds, and stored in whole seconds', () => {
  assert.equal(parseClock('1:30'), 90);
  assert.equal(parseClock(' 0:45 '), 45);
  assert.equal(parseClock('90'), 90);
  assert.equal(parseClock(''), null);
  assert.equal(parseClock('0:00'), null, 'no time is no time');
  for (const bad of ['soon', '1:5', '1:60', '-3', '1.5', '1:30:00']) assert.ok(Number.isNaN(parseClock(bad)), bad);
  assert.equal(clockText(90), '1:30');
  assert.equal(clockText(605), '10:05');
});

test('what a field\'s input writes: the value, null for empty or the deck\'s, nothing when unchanged, words when wrong', () => {
  const by = Object.fromEntries(SLIDE_FIELDS.map((f) => [f.key, f]));
  assert.deepEqual(writeFor(by.transition, 'flip', ''), { set: { 'data-transition': 'flip' } });
  assert.deepEqual(writeFor(by.transition, '', 'flip'), { set: { 'data-transition': null } });
  assert.equal(writeFor(by.transition, 'flip', 'flip'), null);
  assert.match(writeFor(by.transition, 'spin', '').error, /not a transition/);
  assert.deepEqual(writeFor(by.timing, '2:00', '1:30'), { set: { 'data-timing': '120' } });
  assert.deepEqual(writeFor(by.timing, '', '1:30'), { set: { 'data-timing': null } });
  assert.equal(writeFor(by.timing, '90', '1:30'), null, 'the same time typed another way changes nothing');
  assert.match(writeFor(by.timing, 'soon', '').error, /m:ss/);
  assert.deepEqual(writeFor(by.chapter, '  Words ', ''), { set: { 'data-module': 'Words' } });
  assert.deepEqual(writeFor(by.chapter, '', 'Words'), { set: { 'data-module': null } });
  assert.match(writeFor(by.chapter, 'x'.repeat(121), '').error, /120/);
  assert.deepEqual(writeFor(by.hidden, true, false), { set: { 'data-hidden': true } });
  assert.equal(writeFor(by.hidden, true, true), null);
});

test('what a field reads off a slide', () => {
  const sec = (attrs) => ({ getAttribute: (n) => (Object.hasOwn(attrs, n) ? attrs[n] : null) });
  const by = Object.fromEntries(SLIDE_FIELDS.map((f) => [f.key, f]));
  assert.equal(fieldValue(sec({ 'data-timing': '75' }), by.timing), '1:15');
  assert.equal(fieldValue(sec({}), by.timing), '');
  assert.equal(fieldValue(sec({ 'data-transition': 'zoom' }), by.transition), '', 'a value the vocabulary does not list reads as the deck\'s');
  assert.equal(fieldValue(sec({ 'data-hidden': '' }), by.hidden), true);
  assert.equal(fieldValue(sec({ 'data-module': 'Words' }), by.chapter), 'Words');
});

test('the background\'s fields write what the server takes: nine places, fill or whole, a dim from 0 to 1', () => {
  const by = Object.fromEntries(BACKGROUND_FIELDS.map((f) => [f.key, f]));
  const DECK1 = '<div class="decklight"><section data-background-image="a.png"><h2>A</h2></section></div>';
  for (const p of POSITIONS) {
    const w = writeFor(by.position, p, 'x');
    assert.doesNotThrow(() => setSlideAttrs(DECK1, 1, w.set), `position ${p || 'center'}`);
  }
  assert.equal(POSITIONS.length, 9);
  assert.deepEqual(writeFor(by.position, '', 'top'), { set: { 'data-background-position': null } }, 'the centre is the default: no attribute');
  assert.deepEqual(writeFor(by.fit, 'contain', ''), { set: { 'data-background-size': 'contain' } });
  assert.deepEqual(writeFor(by.fit, '', 'contain'), { set: { 'data-background-size': null } }, 'fill is the default');
  assert.equal(dimValue(40), '0.4');
  assert.equal(dimValue(0), null, 'no dim is no attribute');
  assert.equal(dimValue(140), '1');
  assert.deepEqual(writeFor(by.dim, 50, 40), { set: { 'data-background-dim': '0.5' } });
  assert.equal(writeFor(by.dim, 40, 40), null);
  for (const pct of [0, 5, 35, 100]) {
    const w = writeFor(by.dim, pct, 50);
    if (w.set['data-background-dim'] !== null) assert.doesNotThrow(() => setSlideAttrs(DECK1, 1, w.set), `dim ${pct}%`);
  }
  const sec = (attrs) => ({ getAttribute: (n) => (Object.hasOwn(attrs, n) ? attrs[n] : null) });
  assert.equal(fieldValue(sec({ 'data-background-dim': '0.35' }), by.dim), 35);
  assert.equal(fieldValue(sec({}), by.dim), 0);
});

test('a background video is a path beside the deck, typed; the server refuses any other', () => {
  const by = Object.fromEntries(BACKGROUND_FIELDS.map((f) => [f.key, f]));
  const DECK1 = '<div class="decklight"><section><h2>A</h2></section></div>';
  for (const ok of ['media/loop.mp4', 'loop.webm', 'clips/a b.mp4']) {
    const w = writeFor(by.video, ok, '');
    assert.deepEqual(w, { set: { 'data-background-video': ok } });
    assert.doesNotThrow(() => setSlideAttrs(DECK1, 1, w.set), ok);
  }
  for (const bad of ['https://x.invalid/a.mp4', '/abs.mp4', '../up.mp4', 'a/../../b.mp4', 'data:video/mp4;base64,AA', 'a.mp4?x=1']) {
    assert.match(writeFor(by.video, bad, '').error ?? '', /beside the deck/, bad);
  }
  assert.deepEqual(writeFor(by.video, '', 'media/loop.mp4'), { set: { 'data-background-video': null } });
});

// ── morph, title and narration ─────────────────────────────────────────────

const morphOf = (marked, n, on, total = 6) => morphEdits((k) => marked.includes(k), n, on, total);

test('morph ticked: this slide and the one before carry it, written once each', () => {
  assert.deepEqual(morphOf([], 3, true), { edits: [{ slide: 3, set: { 'data-auto-animate': true } }, { slide: 2, set: { 'data-auto-animate': true } }], breaks: [] });
  assert.deepEqual(morphOf([2], 3, true).edits, [{ slide: 3, set: { 'data-auto-animate': true } }], 'the one that has it already is not written');
  assert.deepEqual(morphOf([2, 3], 3, true).edits, []);
  assert.deepEqual(morphOf([], 1, true).edits, [], 'the first slide has nothing before it');
});

test('morph unticked: the pair parts, and only what nothing else pairs with is taken off', () => {
  const off = (k) => ({ slide: k, set: { 'data-auto-animate': null } });
  // 2 ↔ 3 alone: both go
  assert.deepEqual(morphOf([2, 3], 3, false), { edits: [off(3), off(2)], breaks: [] });
  // 1 ↔ 2 ↔ 3: slide 2 still morphs from 1, so it keeps it
  assert.deepEqual(morphOf([1, 2, 3], 3, false), { edits: [off(3)], breaks: [] });
  // 2 ↔ 3 ↔ 4: slide 4 morphs from 3, so 2 is the one taken off and 4 keeps its morph
  assert.deepEqual(morphOf([2, 3, 4], 3, false), { edits: [off(2)], breaks: [] });
  // 1 ↔ 2 ↔ 3 ↔ 4: no way to part 2 and 3 alone; 3 goes, and 4's morph with it, said
  assert.deepEqual(morphOf([1, 2, 3, 4], 3, false), { edits: [off(3)], breaks: [4] });
  // not morphing: nothing to take off
  assert.deepEqual(morphOf([3], 3, false).edits, []);
  assert.deepEqual(morphOf([3, 4], 3, false).edits, [], 'morphing into the next slide is not morphing from the previous one');
  // the last slide has no next to keep
  assert.deepEqual(morphOf([5, 6], 6, false).edits, [off(6), off(5)]);
});

test('pin title: the deck\'s, off, pinned at the default height or at one typed', () => {
  const pin = TITLE_FIELDS.find((f) => f.key === 'pin');
  const sec = (v) => ({ getAttribute: (n) => (n === 'data-pin' ? v : null) });
  assert.deepEqual(fieldValue(sec(null), pin), { mode: '', y: '' });
  assert.deepEqual(fieldValue(sec('none'), pin), { mode: 'none', y: '' });
  assert.deepEqual(fieldValue(sec(''), pin), { mode: 'pin', y: '' });
  assert.deepEqual(fieldValue(sec('120'), pin), { mode: 'pin', y: '120' });
  const was = { mode: '', y: '' };
  assert.deepEqual(writeFor(pin, { mode: 'none', y: '' }, was), { set: { 'data-pin': 'none' } });
  assert.deepEqual(writeFor(pin, { mode: 'pin', y: '' }, was), { set: { 'data-pin': true } }, 'pinned with no height is the attribute bare');
  assert.deepEqual(writeFor(pin, { mode: 'pin', y: '96' }, was), { set: { 'data-pin': '96' } });
  assert.deepEqual(writeFor(pin, { mode: '', y: '' }, { mode: 'pin', y: '96' }), { set: { 'data-pin': null } });
  assert.equal(writeFor(pin, { mode: 'pin', y: '96' }, { mode: 'pin', y: '96' }), null);
  assert.match(writeFor(pin, { mode: 'pin', y: 'high' }, was).error, /design px/);
  const DECK1 = '<div class="decklight"><section><h2>A</h2></section></div>';
  for (const v of [{ mode: 'none' }, { mode: 'pin', y: '' }, { mode: 'pin', y: '96.5' }]) assert.doesNotThrow(() => setSlideAttrs(DECK1, 1, writeFor(pin, v, was).set));
});

test('subtitle auto or none; narration pauses in seconds, empty the deck\'s', () => {
  const sub = TITLE_FIELDS.find((f) => f.key === 'subtitle');
  assert.deepEqual(writeFor(sub, 'none', ''), { set: { 'data-subtitle': 'none' } });
  assert.deepEqual(writeFor(sub, '', 'none'), { set: { 'data-subtitle': null } });
  const by = Object.fromEntries(NARRATION_FIELDS.map((f) => [f.key, f]));
  assert.deepEqual(writeFor(by.pause, '1.5', ''), { set: { 'data-narration-pause': '1.5' } });
  assert.deepEqual(writeFor(by.beat, '0.50', ''), { set: { 'data-narration-beat-pause': '0.5' } }, 'written as the number it is');
  assert.deepEqual(writeFor(by.sentence, '2 s', ''), { set: { 'data-narration-sentence-pause': '2' } });
  assert.deepEqual(writeFor(by.pause, '', '1.5'), { set: { 'data-narration-pause': null } });
  assert.equal(writeFor(by.pause, '', ''), null);
  assert.equal(writeFor(by.pause, '1.50', '1.5'), null);
  assert.match(writeFor(by.pause, '61', '').error, /0 to 60/);
  assert.match(writeFor(by.pause, '-1', '').error, /seconds/);
  assert.deepEqual(writeFor(by.videohold, '120', ''), { set: { 'data-video-hold': '120' } });
  const DECK1 = '<div class="decklight"><section><h2>A</h2></section></div>';
  for (const f of NARRATION_FIELDS) assert.doesNotThrow(() => setSlideAttrs(DECK1, 1, writeFor(f, '0.25', '').set), f.attr);
  const sec = (v) => ({ getAttribute: () => v });
  assert.equal(fieldValue(sec('0.500'), by.beat), '0.5');
  assert.equal(fieldValue(sec(null), by.beat), '');
});

// ── a run's Step (DECK_ANATOMY, #1188) ─────────────────────────────────────

test('the Step field lists its run\'s groups, what an absent one means first, and shows only in a run', () => {
  const steps = stepRuns([{}, { steps: 'Foundation, Tools, The agent' }, {}, { step: 'Tools' }, { module: true }]);
  assert.equal(stepChoices(steps, 1), null, 'a slide in no run has no Step');
  assert.equal(stepChoices(steps, 5), null, 'nor one past the chapter that ends it');
  assert.deepEqual(stepChoices(steps, 2), [['', 'the first: Foundation'], ['Foundation', 'Foundation'], ['Tools', 'Tools'], ['The agent', 'The agent']]);
  assert.deepEqual(stepChoices(steps, 3)[0], ['', 'continues: Foundation']);
  assert.deepEqual(stepChoices(steps, 4)[0], ['', 'continues: Foundation'], 'what the slide before is in, whatever this one says');
  const step = SLIDE_FIELDS.find((f) => f.key === 'step');
  assert.equal(step.attr, 'data-step');
  assert.equal(step.when(null, null), false);
  assert.equal(step.when(null, steps.at[1]), true);
});

test('a Step written is one of the run\'s groups or none, and the server takes exactly that', () => {
  const step = { ...SLIDE_FIELDS.find((f) => f.key === 'step'), choices: [['', 'continues: A'], ['A', 'A'], ['Fresh context', 'Fresh context']] };
  assert.deepEqual(writeFor(step, 'Fresh context', ''), { set: { 'data-step': 'Fresh context' } });
  assert.deepEqual(writeFor(step, '', 'Fresh context'), { set: { 'data-step': null } });
  assert.equal(writeFor(step, 'A', 'A'), null);
  assert.match(writeFor(step, 'Elsewhere', '').error, /not a group of this run/);
  const D = '<div class="decklight"><section data-steps="A, Fresh context"><h2>A</h2></section><section><h2>B</h2></section></div>';
  assert.match(setSlideAttrs(D, 2, { 'data-step': 'Fresh context' }), /<section data-step="Fresh context">/);
  assert.match(setSlideAttrs(D, 1, { 'data-steps-count': true, 'data-steps': 'A, B' }), /<section data-steps="A, B" data-steps-count>/);
  assert.match(setSlideAttrs(D, 2, { 'data-steps-end': true }), /<section data-steps-end>/);
  assert.throws(() => setSlideAttrs(D, 2, { 'data-step': 'two\nlines' }), /not a value data-step takes/);
  assert.throws(() => setSlideAttrs(D, 2, { 'data-step': 'x'.repeat(61) }), /not a value data-step takes/);
  assert.throws(() => setSlideAttrs(D, 1, { 'data-steps': ' , ' }), /not a value data-steps takes/, 'a run names one group at least');
});
