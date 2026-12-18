// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The voices of a dialogue (SPEC DIALOGUE): `narration.voices` read, checked
// and written, and who performs each beat.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beatPerformers, deckVoices, performedBy, voicesConfigProblems } from '../shared/voice-marks.mjs';
import { configFindings } from '../shared/vocabulary.mjs';
import { setDeckConfig, deckSettings } from '../cli/runtime-link.mjs';
import { createVoicesView, onScreenSaid, performerSaid, voicesInNotes } from '../src/core/narration-voices-view.js';

const VOICES = {
  presenter: { dir: 'voices/me', onScreen: 'camera' },
  batchy: { name: 'Batchy', engine: 'elevenlabs', voice: 'George', style: 'friendly but grumpy', onScreen: { svg: 'batchy.svg' } },
  hugo: {},
};

test('a deck with no voices reads as none, so nothing about it changes', () => {
  assert.equal(deckVoices(undefined), null);
  assert.equal(deckVoices({ files: 'voices/me' }), null);
  assert.equal(deckVoices({ voices: {} }), null);
  assert.equal(beatPerformers('<p>Hello.</p>', null), null);
  assert.deepEqual(voicesConfigProblems({ files: 'voices/me' }), []);
});

test('narration.voices is read in config order, the first the default, a name defaulting to the id', () => {
  const v = deckVoices({ voices: { ...VOICES, 'Bad Id': { dir: 'x' }, broken: 'nope' } });
  assert.deepEqual(v.map((x) => x.id), ['presenter', 'batchy', 'hugo'], 'an entry that is not a voice is left out');
  assert.deepEqual(v[0], { id: 'presenter', name: 'presenter', dir: 'voices/me', onScreen: 'camera' });
  assert.deepEqual(v[1], { id: 'batchy', name: 'Batchy', engine: 'elevenlabs', voice: 'George', style: 'friendly but grumpy', onScreen: { svg: 'batchy.svg' } });
  assert.deepEqual(v.map(performedBy), ['recorded', 'ai', null]);
  assert.equal(performedBy({ engine: 'gemini' }), null, 'an engine with no voice performs nothing');
});

test('each beat is said by its voice, or by the default voice when nobody performs its own', () => {
  const voices = deckVoices({ voices: VOICES });
  const html = '<p>Hello. [click]</p><p data-voice="batchy">Hi. [click]</p><p data-voice="hugo">Me? [click]</p><p data-voice="zed">Who? [click]</p><p data-voice="presenter">Back.</p>';
  assert.deepEqual(beatPerformers(html, voices).map((b) => [b.id, b.said]),
    [['presenter', 'presenter'], ['batchy', 'batchy'], ['hugo', 'presenter'], ['zed', 'presenter'], ['presenter', 'presenter']]);
});

test('check: what narration.voices gets wrong, from the configuration block', () => {
  const problems = voicesConfigProblems({ voices: {
    ok: { dir: 'voices/me' }, 'Bad Id': {}, flat: 'x', both: { dir: 'd', engine: 'gemini', voice: 'Puck' }, novoice: { engine: 'gemini' }, empty: {},
  } });
  assert.equal(problems.length, 4);
  assert.match(problems[0], /"Bad Id" is not a voice id/);
  assert.match(problems[1], /"narration\.voices\.flat" is not an object/);
  assert.match(problems[2], /names the engine "gemini" but no "voice"/);
  assert.match(problems[3], /"narration\.voices\.empty" has no "dir" and no "engine": nobody performs it/);
  assert.match(voicesConfigProblems({ voices: [] })[0], /is not an object of voices/);
  const found = configFindings(JSON.stringify({ narration: { voices: { presenter: { dir: 'voices/me' }, hugo: {} } } }));
  assert.deepEqual(found.map((f) => [f.level, f.rule]), [['warn', 'config-value']]);
  assert.deepEqual(configFindings(JSON.stringify({ narration: { files: 'voices/me' } })), []);
});

const DECK = '<!DOCTYPE html><html><head><script type="application/json" data-decklight-config>{\n  "narration": { "files": "voices/me" }\n}</script></head><body><div class="decklight"><section><h1>a</h1></section></div></body></html>';
const configOf = (html) => JSON.parse(/data-decklight-config>([\s\S]*?)<\/script>/.exec(html)[1]);

test('the panel writes one voice at a time, adds them in order, and takes them all off', () => {
  let html = setDeckConfig(DECK, { 'narration.voices.presenter': { dir: 'voices/me' } });
  html = setDeckConfig(html, { 'narration.voices.batchy': { name: 'Batchy', engine: 'gemini', voice: 'Puck', style: 'warm', onScreen: { svg: 'b.svg' } } });
  html = setDeckConfig(html, { 'narration.voices.hugo': {} });
  assert.deepEqual(Object.keys(configOf(html).narration.voices), ['presenter', 'batchy', 'hugo']);
  assert.equal(configOf(html).narration.files, 'voices/me', 'the rest of narration is kept');
  html = setDeckConfig(html, { 'narration.voices.batchy': null });
  assert.deepEqual(Object.keys(configOf(html).narration.voices), ['presenter', 'hugo']);
  html = setDeckConfig(html, { 'narration.voices': null });
  assert.deepEqual(configOf(html).narration, { files: 'voices/me' });
  for (const [key, value] of [
    ['narration.voices.Bad', {}], ['narration.voices.x', { dir: '../out' }], ['narration.voices.x', { voice: '<b>' }],
    ['narration.voices.x', { colour: 'red' }], ['narration.voices.x', 'George'], ['narration.voices', {}],
  ]) assert.throws(() => setDeckConfig(DECK, { [key]: value }), `${key} = ${JSON.stringify(value)} is refused`);
  assert.ok(!('narration.voices' in deckSettings(DECK).values), 'Deck settings… lists no voices');
});

test('the voices view: who performs a voice, who is on screen, and voices only the notes name', () => {
  assert.equal(performerSaid({ dir: 'voices/me' }), 'your voice (voices/me)');
  assert.equal(performerSaid({ dir: 'voices/hugo' }), 'a recording (voices/hugo)');
  assert.equal(performerSaid({ engine: 'elevenlabs', voice: 'George' }, (e) => e.toUpperCase()), 'George · ELEVENLABS');
  assert.equal(performerSaid({}), 'performed by nobody yet');
  assert.deepEqual([{ onScreen: 'camera' }, { onScreen: { svg: 'x' } }, {}].map((v) => onScreenSaid(v)),
    ['your camera on screen', 'a character on screen', 'nobody on screen']);
  assert.equal(onScreenSaid({}, [{}, {}]), null, 'no voice sets a presence: the row says nothing about it');
  assert.equal(onScreenSaid({}, [{ onScreen: 'camera' }, {}]), 'nobody on screen');
  const section = (html) => ({ querySelector: () => ({ innerHTML: html }) });
  const sections = [section('<p>Hi.</p><p data-voice="batchy">Yo.</p>'), section('<p data-voice="hugo">Me.</p><p data-voice="zed">Z.</p>'), section('<p data-voice="hugo">Again.</p>')];
  assert.deepEqual(voicesInNotes(sections, ['presenter', 'batchy']), ['hugo', 'zed']);
});

test('linking a kept take preserves the voice identity, style, character and place (#1407)', async (t) => {
  const a = { ...VOICES.batchy, voiceId: 'v1', model: 'm', place: 'bottom-left' };
  const config = { narration: { voices: { a } } };
  let html = DECK;
  t.mock.method(globalThis, 'fetch', (_url, init) => {
    html = setDeckConfig(html, JSON.parse(init.body).set);
    return Promise.resolve(Response.json({ ok: true }));
  });
  const view = createVoicesView({ config, editBase: () => '', toast: () => {} });
  assert.equal(await view.give('a', { dir: 'voices/me' }, 'saved'), true);
  assert.deepEqual(configOf(html).narration.voices.a, { ...a, dir: 'voices/me' });
  assert.deepEqual(config.narration.voices.a, configOf(html).narration.voices.a);
});
