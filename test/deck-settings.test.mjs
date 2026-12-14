// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Deck settings… (src/core/deck-settings.js): what a save writes, and a logo
// as the configuration holds it. The card itself is the `decksettings` engine
// harness mode's; these are its pure parts.

import test from 'node:test';
import assert from 'node:assert/strict';
import { DECK_FIELDS, deckChanges, logoOf } from '../src/core/deck-settings.js';

const KEYS = DECK_FIELDS.map((f) => f.key).filter((k) => k !== 'title');
/** A deck as the server read it: every key at `values`, and its title. */
function loadedDeck(values = {}, title = 'Quarterly review') {
  return { title, values: { ...Object.fromEntries(KEYS.map((k) => [k, null])), ...values } };
}
const draftOf = (loaded, values = {}, title = loaded.title) => ({ title, values: { ...loaded.values, ...values } });

test('nothing changed: nothing to write', () => {
  const loaded = loadedDeck({ transition: 'fade', slideNumber: 'n/N' });
  assert.deepEqual(deckChanges(loaded, draftOf(loaded)), { set: null, title: undefined });
});

test('only the keys that differ from the file are written', () => {
  const loaded = loadedDeck({ transition: 'fade', controls: true });
  const out = deckChanges(loaded, draftOf(loaded, { transition: 'slide' }));
  assert.deepEqual(out, { set: { transition: 'slide' }, title: undefined });
});

test('a value set back to nothing is written as null, which takes the key off the file', () => {
  const loaded = loadedDeck({ chapterLabel: true });
  assert.deepEqual(deckChanges(loaded, draftOf(loaded, { chapterLabel: null })).set, { chapterLabel: null });
});

test('an object value compares by its contents, not its identity', () => {
  const logo = { src: 'logo.svg', position: 'top-right' };
  const loaded = loadedDeck({ logo });
  assert.equal(deckChanges(loaded, draftOf(loaded, { logo: { ...logo } })).set, null);
  assert.deepEqual(deckChanges(loaded, draftOf(loaded, { logo: { ...logo, height: 40 } })).set, { logo: { ...logo, height: 40 } });
});

test('the title is trimmed, and written only when it differs', () => {
  const loaded = loadedDeck();
  assert.equal(deckChanges(loaded, draftOf(loaded, {}, '  Quarterly review  ')).title, undefined);
  assert.equal(deckChanges(loaded, draftOf(loaded, {}, ' Q3 review ')).title, 'Q3 review');
});

test('an emptied title is written as empty', () => {
  const loaded = loadedDeck();
  assert.equal(deckChanges(loaded, draftOf(loaded, {}, '   ')).title, '');
});

test('a title in another script is kept as typed', () => {
  const loaded = loadedDeck();
  assert.equal(deckChanges(loaded, draftOf(loaded, {}, 'Revue trimestrielle — été 2026 ☀️')).title, 'Revue trimestrielle — été 2026 ☀️');
});

test('a pause is a number of seconds from 0 to 60', () => {
  const loaded = loadedDeck();
  for (const ok of [0, 0.5, 60]) {
    assert.deepEqual(deckChanges(loaded, draftOf(loaded, { 'narration.slidePause': ok })).set, { 'narration.slidePause': ok }, `${ok}`);
  }
  for (const bad of [-1, 61, Number.NaN, Infinity, '2', '1,5']) {
    const out = deckChanges(loaded, draftOf(loaded, { 'narration.beatPause': bad }));
    assert.equal(out.error, 'between beats is a number of seconds, 0 to 60', String(bad));
  }
});

test('a pause cleared to null is allowed: the deck goes back to the default', () => {
  const loaded = loadedDeck({ 'narration.sentencePause': 0.4 });
  assert.deepEqual(deckChanges(loaded, draftOf(loaded, { 'narration.sentencePause': null })).set, { 'narration.sentencePause': null });
});

test('a logo with no picture is no logo', () => {
  assert.equal(logoOf({}), null);
  assert.equal(logoOf({ onLight: '  ', onDark: '', src: ' ', height: '40', position: 'top-left' }), null);
});

test('a logo keeps its pictures, trimmed', () => {
  assert.deepEqual(logoOf({ onLight: ' light.svg ', onDark: 'dark.svg' }), { onLight: 'light.svg', onDark: 'dark.svg' });
  assert.deepEqual(logoOf({ src: 'assets/marque-été.png' }), { src: 'assets/marque-été.png' });
});

test('a logo height is a whole number, and one that is not a number is left out', () => {
  assert.deepEqual(logoOf({ src: 'l.svg', height: ' 37.6 ' }), { src: 'l.svg', height: 38 });
  assert.deepEqual(logoOf({ src: 'l.svg', height: '4,5' }), { src: 'l.svg' });
  assert.deepEqual(logoOf({ src: 'l.svg', height: '' }), { src: 'l.svg' });
});

test('the default corner is not written; any other corner is', () => {
  assert.deepEqual(logoOf({ src: 'l.svg', position: 'bottom-left' }), { src: 'l.svg' });
  assert.deepEqual(logoOf({ src: 'l.svg', position: 'top-right' }), { src: 'l.svg', position: 'top-right' });
});
