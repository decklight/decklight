// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The speaker view's state object (SPEC PRESENTING). The popup itself is a
// document.write'n window — not something node can open — but the state it
// renders from is a pure function of the instance, so that much is testable
// here. Covers the ⟨CLICK⟩ segmentation and the phone-remote QR (#39), which
// must be offered only when a remote is actually running.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speakerState, notesSegments, speakerKeyAction, stepFontSize, storedFontSize, FONT_SIZES } from '../src/core/speaker.js';

// A deck stripped to what speakerState reads. `_sections: []` keeps it free of
// the DOM: the optional chain on the missing section yields no notes aside,
// which is exactly the "slide without notes" case.
const fakeDeck = (over = {}) => ({
  state: { slide: 1, step: 0, totalSlides: 3 },
  _records: [{ groups: [] }, { groups: [] }, { groups: [] }],
  _sections: [],
  _stepLabels: () => [],
  ...over,
});

test('notesSegments splits on the CLICK marker', () => {
  assert.deepEqual(notesSegments(''), ['']);
  assert.deepEqual(notesSegments('<p>one</p>'), ['<p>one</p>']);
  const two = notesSegments('<p>one</p>⟨CLICK⟩<p>two</p>');
  assert.equal(two.length, 2);
  assert.match(two[1], /two/);
});

test('notesSegments cuts where narration cuts, on every spelling, and shows a hold as a cue', () => {
  assert.equal(notesSegments('<p>one</p>[click]<p>two</p><click></click><p>three</p>&lt;CLICK&gt;<p>four</p>').length, 4);
  const [seg] = notesSegments('<p>Look. [pause] Now <slow>slowly</slow>.</p>');
  assert.match(seg, /Look\. <span class="cue">PAUSE<\/span> Now <span class="cue tag">slow<\/span>slowly\./,
    'an old <slow> is the [slow] tag, shown like any other');
});

test('an audio tag shows as a cue — direction to read, not words to say — and [1] stays prose', () => {
  const [seg] = notesSegments('<p>[whispers] Here it is. See [1]. [long pause]</p>');
  assert.match(seg, /<span class="cue tag">whispers<\/span> Here it is\. See \[1\]\./);
  assert.equal(seg.match(/<span class="cue">PAUSE<\/span>/g)?.length, 2, '[long pause] is two holds');
});

test('the QR is offered only when a remote is actually running', () => {
  // no dev server, or a dev server started without --remote
  assert.equal(speakerState(fakeDeck(), 'deck.html').qr, null);
  assert.equal(speakerState(fakeDeck(), 'deck.html', { remoteQr: null }).qr, null);

  const url = 'http://192.168.1.4:8788/deck/remote/qr.svg';
  assert.equal(speakerState(fakeDeck(), 'deck.html', { remoteQr: url }).qr, url);
  // …and it comes from the runtime, not from the instance a page script can write
  assert.equal(speakerState(fakeDeck({ __remoteQr: url }), 'deck.html').qr, null);
});

test('speakerState: a line you say yourself while the narration waits for it, else null (DIALOGUE)', () => {
  assert.equal(speakerState(fakeDeck(), 'deck.html').yourLine, null);
  const line = { words: 'And who reads them?', next: 'Batchy' };
  assert.deepEqual(speakerState(fakeDeck(), 'deck.html', { yourLine: line }).yourLine, line);
});

test('state carries the position the popup renders from', () => {
  const st = speakerState(fakeDeck(), 'deck.html');
  assert.equal(st.slide, 1);
  assert.equal(st.totalSlides, 3);
  assert.equal(st.url, 'deck.html');
  // nothing to step through on this slide → the next hash is the next slide
  assert.equal(st.nextHash, '/2/0');
});

test('the last slide points its next-hash at itself, not past the deck', () => {
  const st = speakerState(fakeDeck({ state: { slide: 3, step: 0, totalSlides: 3 } }), 'd');
  assert.equal(st.nextHash, '/3/0');
});

test('the transcript is read in the speaker view, not in a card over the slides', async () => {
  // Notes had four places to be read; the transcript card over the deck was
  // the one a presenter cannot use while presenting (ROADMAP section 3). The
  // popup's script view is built from source text, so these are source checks;
  // the view itself is driven in a real browser.
  const { readFileSync } = await import('node:fs');
  const src = (f) => readFileSync(new URL(`../src/core/${f}`, import.meta.url), 'utf8');
  const speaker = src('speaker.js') + src('speaker-popup.js');   // the popup's document is its own module
  assert.match(speaker, /<button id="script"/, 'the speaker view has a script button');
  assert.match(speaker, /window\.__decklightSpeakerScript = /, 'the deck can turn the script view on');
  assert.match(speaker, /transcript: \(\) => instance\.transcript\?\.data\?\.\(\)/, 'the bridge carries the transcript');
  assert.match(speaker, /goto: \(n\) => instance\.goto\(n, 0/, 'and a slide to go to from it');
  assert.doesNotMatch(src('hud.js'), /decklight-transcript/, 'the card over the slides is gone');
  assert.match(src('palette-rows.js'), /label: 'Download the transcript \(\.md\)'/, 'export needs no second window');
});

test('the speaker window sends on every key a clicker sends, and keeps S for its own mode', () => {
  for (const key of ['ArrowRight', 'ArrowLeft', ' ', 'PageDown', 'PageUp', 'Home', 'End', 'b', 'B', '.']) {
    assert.equal(speakerKeyAction({ key }), 'deck', key);
  }
  assert.equal(speakerKeyAction({ key: 'ArrowRight', shiftKey: true }), 'deck', '⇧→ is the deck\'s too');
  assert.equal(speakerKeyAction({ key: 's' }), 'toggle');
  assert.equal(speakerKeyAction({ key: 'Enter', altKey: true }), 'toggle');
  assert.equal(speakerKeyAction({ key: 'r', metaKey: true }), null, 'the browser keeps its chords');
  assert.equal(speakerKeyAction({ key: 'x' }), null);
  // the popup carries it as source: it must stand alone
  assert.equal(new Function(`return (${speakerKeyAction.toString()})`)()({ key: 'PageDown' }), 'deck');
});

test('A− / A+ step the notes\' type size along the ladder, held at either end', () => {
  assert.equal(stepFontSize(FONT_SIZES, 16, 1), 18);
  assert.equal(stepFontSize(FONT_SIZES, 16, -1), 14);
  assert.equal(stepFontSize(FONT_SIZES, 48, 1), 48, 'the biggest stays the biggest');
  assert.equal(stepFontSize(FONT_SIZES, 11, -1), 11, 'the smallest stays the smallest');
  assert.equal(stepFontSize(FONT_SIZES, 15, 1), 16, 'off the ladder: to the neighbour that way');
  assert.equal(stepFontSize(FONT_SIZES, 15, -1), 14);
  assert.equal(stepFontSize(FONT_SIZES, 'junk', 1, 13), 14, 'unreadable starts from the fallback');
  // the popup carries it as source: it must close over nothing
  assert.equal(new Function(`return (${stepFontSize.toString()})`)()([10, 20], 10, 1), 20);
});

test('a remembered size is used only when the ladder could have made it', () => {
  assert.equal(storedFontSize('24', 16), 24);
  assert.equal(storedFontSize(null, 16), 16);
  assert.equal(storedFontSize('900', 16), 16);
  assert.equal(storedFontSize('abc', 13), 13);
});

test('+ and − in the speaker window size the notes, never reach the deck', () => {
  for (const key of ['+', '=']) assert.equal(speakerKeyAction({ key }), 'bigger', key);
  for (const key of ['-', '_']) assert.equal(speakerKeyAction({ key }), 'smaller', key);
  assert.equal(speakerKeyAction({ key: '=', metaKey: true }), null, '⌘= stays the browser\'s zoom');
});
