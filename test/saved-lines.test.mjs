// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The lines of a dialogue saved with the deck (SPEC DIALOGUE, #1397): which
// file says a line now, read off manifests alone, as the deck in the browser
// reads them with no edit server behind it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { joinedBeat, lineWords, ownTake, recordedBeat } from '../shared/saved-lines.mjs';
import { deckVoices, performerOf } from '../shared/voice-marks.mjs';
import { buildDialogueTrack } from '../tools/dialogue-track.mjs';

const VOICES = deckVoices({ voices: {
  presenter: { dir: 'voices/me' },
  batchy: { name: 'Batchy', engine: 'gemini', voice: 'Puck', style: 'friendly but grumpy' },
} });
const part = (id, voices = VOICES) => performerOf(voices, id);
const beat = (over = {}) => ({ n: 1, k: 2, count: 2, text: 'It keeps your messages.', voice: 'batchy', parts: [part('batchy')], ...over });

const wav = (n) => {
  const data = Buffer.alloc(n * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(24000, 24); head.writeUInt32LE(48000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
};

test('two readers of the same notes agree on a line\'s words', () => {
  // the file's reader keeps ⟨PAUSE⟩ and writes a slowed stretch as ⟨SLOW⟩; the DOM's writes [slow]
  assert.equal(lineWords('Welcome. ⟨PAUSE⟩  Glad you came.'), 'Welcome. Glad you came.');
  assert.equal(lineWords('[slow]Welcome.[/slow] Glad you came.'), lineWords('⟨SLOW⟩Welcome.⟨/SLOW⟩ Glad you came.'));
  assert.equal(lineWords('  One\n two  '), 'One two');
  // an audio tag is part of what the voice is asked for: it is a word here
  assert.notEqual(lineWords('[laughs] Hello.'), lineWords('Hello.'));
  assert.notEqual(lineWords('Hello there.'), lineWords('Hello.'));
});

test('a joined track built by the builder is in step for the deck it was built from', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dl-saved-'));
  mkdirSync(join(root, 'voices/me'), { recursive: true });
  writeFileSync(join(root, 'voices/me/slide-01-01.wav'), wav(400));
  writeFileSync(join(root, 'voices/me/manifest.json'), JSON.stringify({ recorder: 'mic', slides: [
    { file: 'slide-01.wav', segments: [{ file: 'slide-01-01.wav' }], beats: ['Welcome &amp; hello. ⟨PAUSE⟩', 'It keeps your messages.'] }] }));
  const notes = '<p>Welcome &amp; hello. [pause] [click]</p><p data-voice="batchy">It keeps your messages.</p>';
  const html = `<div class="decklight"><section><h2>One</h2><p data-build>b</p><aside class="notes">${notes}</aside></section>`
    + '<section><h2>Two</h2><aside class="notes"><p data-voice="batchy">Only me here.</p></aside></section></div>';
  const { manifest } = await buildDialogueTrack({
    html, deckPath: join(root, 'talk.html'), voices: VOICES, dir: join(root, 'voices/dialogue'), log: () => {},
    voicerFor: () => Promise.resolve({ voiceText: () => Promise.resolve({ wav: wav(240), ext: 'wav' }) }),
  });
  // as the browser reads the same notes: entities decoded by the DOM, the pause an element it writes as ⟨PAUSE⟩
  assert.deepEqual(joinedBeat(manifest, { n: 1, k: 1, count: 2, text: 'Welcome & hello. ⟨PAUSE⟩', voice: 'presenter', parts: [part('presenter')] }), ['slide-01-01.wav']);
  assert.deepEqual(joinedBeat(manifest, beat()), ['slide-01-02.wav']);
  assert.deepEqual(joinedBeat(manifest, beat({ n: 2, k: 1, count: 1, text: 'Only me here.' })), ['slide-02.wav'], 'a slide of one beat is its slide file');

  // out of step: other words, written for another voice, performed by another performer
  assert.equal(joinedBeat(manifest, beat({ text: 'It keeps all your messages.' })), null);
  assert.equal(joinedBeat(manifest, beat({ voice: 'presenter' })), null);
  const moved = deckVoices({ voices: { presenter: { dir: 'voices/me' }, batchy: { engine: 'gemini', voice: 'Kore', style: 'friendly but grumpy' } } });
  assert.equal(joinedBeat(manifest, beat({ parts: [part('batchy', moved)] })), null, 'another voice of the engine');
  const restyled = deckVoices({ voices: { presenter: { dir: 'voices/me' }, batchy: { engine: 'gemini', voice: 'Puck', style: 'cheerful' } } });
  assert.equal(joinedBeat(manifest, beat({ parts: [part('batchy', restyled)] })), null, 'another style');
  const recorded = deckVoices({ voices: { presenter: { dir: 'voices/me' }, batchy: { dir: 'voices/batchy' } } });
  assert.equal(joinedBeat(manifest, beat({ parts: [part('batchy', recorded)] })), null, 'a recording where an AI voice was');
  assert.equal(joinedBeat(manifest, { n: 1, k: 1, count: 2, text: 'Welcome & hello.', voice: 'presenter',
    parts: [part('presenter', deckVoices({ voices: { presenter: { dir: 'voices/other' }, batchy: VOICES[1] } }))] }), null, 'another folder');
  assert.equal(joinedBeat(null, beat()), null);
  assert.equal(joinedBeat(manifest, beat({ n: 3 })), null, 'a slide it does not have');
  assert.equal(joinedBeat({ slides: [{ ...manifest.slides[0], voices: [manifest.slides[0].voices[0], { ...manifest.slides[0].voices[1], missing: true }] }] }, beat()), null, 'a beat it could not build');
  rmSync(root, { recursive: true, force: true });
});

test('a beat in turns is in step turn by turn, and plays from its turns\' files', () => {
  const rec = { voice: 'presenter', said: 'presenter',
    source: { turns: [{ said: 'presenter', dir: 'voices/me', file: 'slide-01-02-t1.wav', take: 'a' },
      { said: 'batchy', engine: 'gemini', voice: 'Puck', style: 'friendly but grumpy' }] },
    turns: [{ said: 'presenter', at: 0, dur: 1, file: 'slide-01-02-t1.wav' }, { said: 'batchy', at: 1.25, dur: 1, file: 'slide-01-02-t2.wav' }] };
  const manifest = { recorder: 'dialogue', slides: [{ file: 'slide-01.wav', beats: ['Hello.', 'Ask a thing Hi, I am Batchy.'],
    segments: [{ file: 'slide-01-01.wav' }, { file: 'slide-01-02.wav' }], voices: [{ voice: 'presenter', said: 'presenter', source: { dir: 'voices/me' } }, rec] }] };
  const turns = { n: 1, k: 2, count: 2, text: 'Ask a thing Hi, I am Batchy.', voice: 'presenter', parts: [part('presenter'), part('batchy')] };
  assert.deepEqual(joinedBeat(manifest, turns), ['slide-01-02-t1.wav', 'slide-01-02-t2.wav']);
  assert.equal(joinedBeat(manifest, { ...turns, parts: [part('presenter')] }), null, 'built in turns, one voice now');
  assert.equal(joinedBeat(manifest, { ...turns, parts: [part('batchy'), part('presenter')] }), null, 'the turns changed hands');
  assert.equal(joinedBeat(manifest, { n: 1, k: 1, count: 2, text: 'Hello.', voice: 'presenter', parts: [part('presenter'), part('batchy')] }), null, 'built whole, in turns now');
});

test('a voice\'s own take says a line when it reads the words the notes have now', () => {
  const mine = { recorder: 'mic', slides: [{ file: 'slide-01.wav', segments: [{ file: 'slide-01-01.wav' }, { file: 'slide-01-02.m4a' }],
    beats: ['Hello from me.', 'And again.'], turns: [{ file: 'slide-01-03-t1.wav', words: 'Ask a thing' }] }, { file: 'slide-02.wav' }] };
  assert.equal(ownTake(mine, { n: 1, k: 1, count: 3, text: 'Hello from me.' }), 'slide-01-01.wav');
  assert.equal(ownTake(mine, { n: 1, k: 2, count: 3, text: 'And  again. ⟨PAUSE⟩' }), 'slide-01-02.m4a', 'in whatever format it was saved');
  assert.equal(ownTake(mine, { n: 1, k: 1, count: 3, text: 'Hello from us.' }), null, 'recorded from other words');
  assert.equal(ownTake(mine, { n: 1, k: 3, count: 3, text: 'Third.' }), null, 'no take of that beat');
  assert.equal(ownTake(mine, { n: 1, k: 3, count: 3, text: 'Ask a thing', turn: 1 }), 'slide-01-03-t1.wav');
  assert.equal(ownTake(mine, { n: 1, k: 3, count: 3, text: 'Ask a thing', turn: 3 }), null);
  assert.equal(ownTake(mine, { n: 2, k: 1, count: 1, text: 'Anything.' }), 'slide-02.wav', 'a track that kept no script is taken at its word');
  assert.equal(ownTake(null, { n: 1, k: 1, count: 1, text: 'Hello.' }), null);
  assert.deepEqual(recordedBeat(mine, 2, 1, 1), { file: 'slide-02.wav', words: null });
});

test('the deck in the browser finds the joined track and each voice\'s takes, and plays a line from the first that is in step', async () => {
  const { createSavedLines, joinedDirs } = await import('../src/core/narration-saved.js');
  // where the joined track may be: a listed one first, a translation's own root, then voices/dialogue
  assert.deepEqual(joinedDirs('/talks/talk.html', 'en'), ['voices/dialogue']);
  assert.deepEqual(joinedDirs('/talks/talk.fr.html', 'fr-CA'), ['voices-fr/dialogue', 'voices/dialogue']);
  assert.deepEqual(joinedDirs('/talks/talk.old.html', 'en'), ['voices/dialogue'], 'a name that is not the deck\'s language is not one');
  assert.deepEqual(joinedDirs('/talk.html', 'en', ['voices/me', './takes/dialogue/', 'voices/dialogue']), ['takes/dialogue', 'voices/dialogue']);

  const joined = { recorder: 'dialogue', slides: [{ file: 'slide-01.wav', beats: ['Hello.', 'It keeps your messages.'],
    segments: [{ file: 'slide-01-01.wav' }, { file: 'slide-01-02.wav' }],
    voices: [{ voice: 'presenter', said: 'presenter', source: { dir: 'voices/me', file: 'slide-01-01.wav', take: 'a' } },
      { voice: 'batchy', said: 'batchy', source: { engine: 'gemini', voice: 'Puck', style: 'friendly but grumpy' } }] }] };
  const mine = { recorder: 'mic', slides: [{ file: 'slide-01.wav', segments: [{ file: 'slide-01-01.wav' }], beats: ['Hello again.', ''] }] };
  const files = { 'voices/dialogue/manifest.json': joined, 'voices/me/manifest.json': mine };
  const asked = [];
  const was = { location: globalThis.location, document: globalThis.document };
  globalThis.location = { pathname: '/talk.html' };
  globalThis.document = { documentElement: { lang: 'en' } };
  try {
    const lines = createSavedLines({
      voices: () => VOICES, tracks: () => [],
      loadManifest: (url) => { asked.push(url); return files[url] ? Promise.resolve(files[url]) : Promise.reject(new Error('404')); },
      audioUrl: (url) => url,
    });
    const hello = (text) => ({ n: 1, k: 1, count: 2, text, voice: 'presenter', parts: [{ text, ...part('presenter') }] });
    assert.equal(lines.fileOf(hello('Hello.')), null, 'nothing is called saved before it is read');
    assert.equal(lines.version, 0);
    await lines.load();
    await lines.load();
    assert.deepEqual(asked, ['voices/dialogue/manifest.json', 'voices/me/manifest.json'], 'read once, the unlisted joined track included');
    assert.equal(lines.version, 1);
    assert.equal(lines.joinedDir, 'voices/dialogue');
    // in step in the joined track: its file, and the beat's own number for what is beside it
    assert.deepEqual(lines.fileOf(hello('Hello.')), { from: 'joined', dir: 'voices/dialogue', file: 'slide-01-01.wav', url: 'voices/dialogue/slide-01-01.wav', seg: 1 });
    // the words moved, and the voice's own folder has a take of the new ones
    assert.deepEqual(lines.fileOf(hello('Hello again.')), { from: 'take', dir: 'voices/me', file: 'slide-01-01.wav', url: 'voices/me/slide-01-01.wav', seg: 1 });
    // neither holds these words: nothing is saved for the line
    assert.equal(lines.fileOf(hello('Hello, all.')), null);
    // an AI voice has no folder of its own: out of step in the joined track is not saved
    const batchy = (text) => ({ n: 1, k: 2, count: 2, text, voice: 'batchy', parts: [{ text, ...part('batchy') }] });
    assert.equal(lines.fileOf(batchy('It keeps your messages.')).url, 'voices/dialogue/slide-01-02.wav');
    assert.equal(lines.fileOf(batchy('It keeps them.')), null);
    // a deck with no voices reads nothing
    const none = createSavedLines({ voices: () => null, tracks: () => [], loadManifest: () => { throw new Error('never asked'); }, audioUrl: (u) => u });
    await none.load();
    assert.equal(none.joinedDir, null);
  } finally {
    globalThis.location = was.location;
    globalThis.document = was.document;
  }
});

test('a mixed voice takes over live before the join, and leaves saved partner turns playable (#1407)', async (t) => {
  const { createSavedLines } = await import('../src/core/narration-saved.js');
  const voices = deckVoices({ voices: {
    a: { dir: 'voices/me', engine: 'say', voice: 'Alex', onScreen: {} }, b: { engine: 'say', voice: 'Sam' },
  } });
  const parts = ['One.', 'Two.', 'Three.', 'Four.'].map((text, i) => ({ text, ...part(i % 2 ? 'b' : 'a', voices) }));
  const files = parts.map((p, i) => ({ file: `slide-01-01-t${i + 1}.wav`, said: p.said }));
  const sources = parts.map((p) => ({ said: p.said, engine: 'say', voice: p.entry.voice }));
  const beat = { n: 1, k: 1, count: 1, voice: 'a', parts, text: parts.map((p) => p.text).join(' ') };
  const joined = { recorder: 'dialogue', slides: [{ beats: [beat.text], voices: [{ voice: 'a', source: { turns: sources }, turns: files }] }] };
  const turns = [0, 2].map((i) => ({ file: files[i].file, words: parts[i].text, face: true }));
  const mine = { recorder: 'mic', slides: [{ turns }] };
  const was = { location: globalThis.location, document: globalThis.document };
  t.after(() => Object.assign(globalThis, was));
  globalThis.location = { pathname: '/talk.html' };
  globalThis.document = { documentElement: { lang: 'en' } };
  const lines = createSavedLines({ voices: () => voices, tracks: () => [],
    loadManifest: (url) => Promise.resolve(url.includes('dialogue') ? joined : mine), audioUrl: (url) => url });
  await lines.load();
  assert.deepEqual(parts.map((_, i) => lines.fileOf(beat, i).from), ['take', 'joined', 'take', 'joined']);
  assert.equal(lines.fileOf(beat, 0).film, 'voices/me/slide-01-01-t1.mp4');
  assert.equal(lines.fileOf(beat, 2).film, 'voices/me/slide-01-01-t3.mp4');
  assert.equal(lines.restOf('a', 'voices/me', 1, 1, 4).stem, 'slide-01-01-t3');
  turns[0].words = 'Old.';
  assert.equal(lines.lineOf(beat, 0).stale, true);
  assert.equal(lines.fileOf(beat, 0).from, 'joined', 'the saved AI performance is current');
  sources[2] = { said: 'a', dir: 'voices/me', file: files[2].file };
  turns.pop();
  assert.equal(lines.fileOf(beat, 2), null, 'the removed take cannot come back from the joined copy');
  assert.equal(lines.fileOf(beat, 3).from, 'joined');
});
