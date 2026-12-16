// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// An AI voice picked for one voice of the deck (SPEC DIALOGUE, #1393): the
// pick has a roster of its own, and the live voice is never written to.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPerformerPick } from '../src/core/narration-performer.js';

const liveVoice = () => Object.freeze({
  liveEngine: 'elevenlabs', liveModel: 'eleven_v4', liveCaveat: null, liveMenu: ['the menu'],
  liveVoices: [['Gilles', 'cloned']], liveStylable: true, liveAudioTags: true,
  liveCfg: Object.freeze({ voice: 'Gilles', tone: 'Keynote', style: 'x' }),
});

test('with no pick under way the picker shows the live voice', () => {
  const live = liveVoice();
  const picking = createPerformerPick(live);
  assert.equal(picking.now, null);
  assert.equal(picking.roster, live);
});

test('a pick starts on the live engine, takes on another, and the live voice stands (it is frozen here)', () => {
  const live = liveVoice();
  const picking = createPerformerPick(live);
  picking.start({ id: 'batchy', name: 'Batchy', entry: { engine: 'gemini', voice: 'Puck', style: 'Deadpan' } });
  assert.equal(picking.roster.liveEngine, 'elevenlabs');
  assert.equal(picking.roster.liveMenu, null, 'the engines are asked for again');
  assert.equal(picking.roster.liveCfg.voice, null, 'the voice it has is of another engine: none is marked');
  picking.adopt({ engine: 'gemini', model: 'gemini-tts', voices: [['Puck', 'upbeat']], stylable: true });
  assert.deepEqual(picking.roster.liveVoices, [['Puck', 'upbeat']]);
  assert.deepEqual([picking.roster.liveCfg.voice, picking.roster.liveCfg.tone], ['Puck', 'Deadpan'], 'on its own engine, it is');
  assert.deepEqual(picking.performer({ voice: 'Kore', voiceId: 'Kore', tone: 'Keynote', style: 'Read in a confident tone' }),
    { engine: 'gemini', voice: 'Kore', style: 'Keynote' }, 'a built-in tone by its label, an id only when it says more than the name');
  assert.deepEqual(picking.performer({ voice: 'Kore', voiceId: 'k1', tone: 'Custom', style: 'like a pirate' }),
    { engine: 'gemini', voice: 'Kore', voiceId: 'k1', style: 'like a pirate' });
  assert.deepEqual(picking.performer({ voice: 'Kore', tone: 'plain', style: '' }), { engine: 'gemini', voice: 'Kore' });
  assert.equal(live.liveEngine, 'elevenlabs');
});

test('a pick ends with the picker, and a live voice with no engine leaves the choice of one', () => {
  const picking = createPerformerPick({ ...liveVoice(), liveEngine: 'browser' });
  picking.start({ id: 'hugo', name: 'hugo', entry: { engine: 'gemini', voice: 'Puck', style: 'typed by hand' } });
  assert.equal(picking.roster.liveEngine, null, 'the browser\'s own voice cannot be a performer');
  assert.deepEqual(picking.roster.liveVoices, []);
  for (const view of ['voices', 'tones', 'custom', 'engines', 'langs', 'library']) { picking.at(view); assert.ok(picking.now, view); }
  picking.adopt({ engine: 'gemini' });
  assert.equal(picking.roster.liveCfg.tone, 'Custom');
  picking.at('studio');
  assert.equal(picking.now, null);
});
