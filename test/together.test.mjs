// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0
// Two presenters on screen at once (SPEC DIALOGUE): who they are, where they stand, what the listener shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pairCorners, parsePlace, parseTogether, restingClip, screenPair, togetherMarkProblems, togetherProblems, withPair } from '../shared/together.mjs';
import { beatPresence, deckVoices } from '../shared/voice-marks.mjs';
import { createFacePlacement } from '../src/core/face-placement.js';
import { byVoiceSaid, screenByVoice } from '../src/core/narration-together.js';
import { dialoguePresence, pairOnBeat } from '../tools/video.mjs';
import { DECK_SETTINGS } from '../cli/runtime-link.mjs';

const voices = {
  presenter: { name: 'Gilles', dir: 'voices/me', onScreen: 'camera' },
  guide: { engine: 'gemini', voice: 'Kore' },
  batchy: { name: 'Batchy', engine: 'gemini', voice: 'Puck', onScreen: { svg: '#batchy' }, place: 'top-left 160px' },
  extra: { engine: 'gemini', voice: 'Zephyr', onScreen: {} },
};
const cfg = { margin: 32, size: 220 };
const element = (attrs = {}) => ({ getAttribute: (k) => attrs[k] ?? null, hasAttribute: (k) => k in attrs });

test('the two on screen are the first two voices someone is on screen for', () => {
  assert.deepEqual(screenPair({ voices }).map((s) => [s.id, s.kind, s.art ?? null, s.place]), [
    ['presenter', 'camera', null, null], ['batchy', 'character', '#batchy', { at: 'tl', size: 160 }]]);
  assert.equal(screenPair({ voices: { presenter: voices.presenter, guide: voices.guide } }), null);
  assert.equal(screenPair({}), null);
});

test('a beat carries the pair only when its voice is one of the two; what it said before is untouched', () => {
  const narration = { voices };
  const p = beatPresence(deckVoices(narration), 'batchy');
  assert.deepEqual({ ...withPair(p, narration, 'batchy'), pair: undefined }, { ...p, pair: undefined });
  assert.equal(withPair(p, narration, 'batchy').pair.slot, 1);
  const third = beatPresence(deckVoices(narration), 'extra');
  assert.equal(withPair(third, narration, 'extra'), third);
  assert.equal(withPair(null, narration, 'batchy'), null);
  assert.equal(withPair(p, narration, 'batchy', 'presenter').pair.sides[0].kind, 'nobody', 'a line you say yourself is not filmed');
});

test('data-together and place are read in the words of data-face', () => {
  assert.deepEqual(parseTogether(null), { on: null, places: {}, bad: [] });
  assert.equal(parseTogether('').on, true);
  assert.equal(parseTogether('off').on, false);
  assert.deepEqual(parseTogether('presenter:top-left batchy:bottom-right 160px').places, { presenter: { at: 'tl' }, batchy: { at: 'br', size: 160 } });
  assert.deepEqual(parseTogether('batchy:middle 90px').bad, ['batchy:middle', '90px']);
  assert.deepEqual(parsePlace('bottom-left 160px'), { at: 'bl', size: 160 });
  for (const bad of ['full', 'middle', '', null, '2:top-left']) assert.equal(parsePlace(bad), null);
});

test('the two never share a corner, and never overlap however large', () => {
  const corners = ['tl', 'tr', 'bl', 'br'];
  const box = ({ at, size }) => {
    const left = at[1] === 'l' ? cfg.margin : 1280 - cfg.margin - size;
    const top = at[0] === 't' ? cfg.margin : 720 - cfg.margin - size;
    return { left, top, right: left + size, bottom: top + size };
  };
  for (const a of [null, ...corners]) for (const b of [null, ...corners]) for (const first of corners) {
    const [p, q] = pairCorners([a && { at: a, size: 700 }, b && { at: b, size: 700 }], first, cfg);
    if (a) assert.equal(p.at, a);
    const x = box(p), y = box(q);
    assert.ok(x.right <= y.left || y.right <= x.left || x.bottom <= y.top || y.bottom <= x.top, `${a} ${b} ${first}`);
  }
  assert.deepEqual(pairCorners([null, null], 'br', cfg), [{ at: 'br', size: 220 }, { at: 'bl', size: 220 }]);
});

test('a filmed voice rests on the last frame it spoke, else on the first one it will', () => {
  const m = { recorder: 'dialogue', slides: [
    { segments: [{ file: 'slide-01-01.wav' }, { file: 'slide-01-02.wav' }, { file: 'slide-01-03.wav' }],
      voices: [{ said: 'batchy' }, { said: 'presenter', face: true }, { said: 'batchy' }] },
    { file: 'slide-02.wav', voices: [{ said: 'batchy' }] },
    { file: 'slide-03.wav', voices: [{ said: 'presenter', face: true }] }] };
  assert.deepEqual(restingClip(m, 'presenter', 1, 1), { stem: 'slide-01-02', end: false });
  assert.deepEqual(restingClip(m, 'presenter', 1, 3), { stem: 'slide-01-02', end: true });
  assert.deepEqual(restingClip(m, 'presenter', 2, 1), { stem: 'slide-01-02', end: true });
  assert.equal(restingClip(m, 'batchy', 1, 2), null);
  assert.equal(restingClip(null, 'presenter', 1, 1), null);
  const own = { slides: [null, { face: true }] };
  assert.deepEqual(restingClip(own, 'presenter', 1, 1), { stem: 'slide-02', end: false });
});

test('what the settings and a slide get wrong is said', () => {
  assert.deepEqual(togetherProblems({ together: true, voices }), []);
  assert.deepEqual(togetherProblems({}), []);
  assert.match(togetherProblems({ together: 'yes', voices })[0], /true or false/);
  assert.match(togetherProblems({ together: true, voices: { presenter: voices.presenter } })[0], /needs two voices/);
  assert.match(togetherProblems({ voices: { presenter: { ...voices.presenter, place: 'middle' } } })[0], /not a corner/);
  assert.deepEqual(togetherMarkProblems('batchy:top-left', { voices }), []);
  assert.deepEqual(togetherMarkProblems(null, {}), []);
  assert.match(togetherMarkProblems('guide:top-left', { voices })[0], /not one of the two/);
  assert.match(togetherMarkProblems('', {})[0], /needs two voices/);
});

test('the deck stands the two only where it is asked to, and full, over the slide and hidden are for one', () => {
  globalThis.document ??= { querySelector: () => null, querySelectorAll: () => [] };
  const sections = [element(), element({ 'data-together': 'off' }), element({ 'data-face': 'full' }), element({ 'data-face': 'top-left 120px' })];
  const placement = (narration) => createFacePlacement({ root: { addEventListener() {} }, on() {}, _sections: sections, _records: sections.map(() => ({ groups: [] })) }, { narration });
  const on = placement({ voices, together: true, character: { position: 'br' } });
  assert.deepEqual(on.pair(1, 1), [{ kind: 'corner', zoom: 1, at: 'br', size: 220 }, { kind: 'corner', zoom: 1, at: 'tl', size: 160 }]);
  assert.equal(on.pair(2, 1), null);
  assert.equal(on.pair(3, 1), null);
  assert.deepEqual(on.pair(4, 1).map((p) => p.at), ['tl', 'tr'], 'the slide\'s corner is the first presenter\'s, and the second moves across');
  assert.equal(placement({ voices, character: { position: 'br' } }).pair(1, 1), null, 'a deck that does not ask');
  assert.equal(on.pairWarning(2), null);
});

test('the video draws the one who listens, and a filmed speaker whose beat has no film', async () => {
  const html = `<script type="application/json" data-decklight-config>${JSON.stringify({ narration: { voices, together: true } })}</script>`;
  const narration = { recorder: 'dialogue', slides: [{ segments: [{ file: 'slide-01-01.wav' }, { file: 'slide-01-02.wav' }], voices: [{ said: 'presenter' }, { said: 'batchy' }] }] };
  const of = await dialoguePresence(html, narration);
  const pairs = [[[{ at: 'br' }, { at: 'tl' }], [{ at: 'br' }, { at: 'bl' }]]];
  const clipOf = () => ({ file: 'x.mp4', end: true });
  const one = { slide: 1, step: 0, audio: 'slide-01-01.wav' }, two = { slide: 1, step: 1, audio: 'slide-01-02.wav' };
  assert.deepEqual(pairOnBeat(one, of(one), pairs, { clipOf }).resting.map((r) => [r.side.id, r.at.at]), [['batchy', 'tl']]);
  const second = pairOnBeat(two, of(two), pairs, { clipOf });
  assert.equal(second.place.at, 'bl');
  assert.deepEqual(second.resting.map((r) => [r.side.id, r.clip.end]), [['presenter', true]]);
  assert.deepEqual(pairOnBeat(one, of(one), pairs, { clipOf, filmed: () => false }).resting.map((r) => r.side.id), ['presenter', 'batchy']);
  assert.deepEqual(pairOnBeat(two, of(two), pairs, { clipOf: () => null }).resting, []);
  assert.equal(pairOnBeat(one, of(one), [[null, null]], { clipOf }), null);
  assert.equal(pairOnBeat(one, of(one), undefined, { clipOf }), null, 'a deck built with an older runtime');
});

test('the panel says who is on screen, voice by voice', () => {
  assert.equal(screenByVoice({ voices }), true);
  assert.equal(screenByVoice({ voices: { guide: voices.guide } }), false, 'then the one choice for the whole deck stays');
  assert.equal(screenByVoice(undefined), false);
  assert.equal(byVoiceSaid({ voices, together: true }), 'Gilles and Batchy');
  assert.equal(byVoiceSaid({ voices }), 'Whoever speaks');
});

test('the panel may write the setting', () => {
  assert.ok(DECK_SETTINGS['narration.together'].ok(true));
  assert.ok(!DECK_SETTINGS['narration.together'].ok('yes'));
});
