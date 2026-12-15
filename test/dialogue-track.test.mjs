// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The joined track of a dialogue (SPEC DIALOGUE): each beat copied from its
// voice's recording or synthesized with its AI voice, the slide its beats
// joined, rebuilt only where the words, the voice or the source moved.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  dialogueBeats, recordedBeat, buildDialogueTrack, dialogueDrift, DIALOGUE_GAP, isDialogueTrack, dialogueDir,
} from '../tools/dialogue-track.mjs';
import { readWav } from '../tools/narration-synth.mjs';
import { staleSlides, slideTexts, trackDrift } from '../tools/narration-manifest.mjs';
import { deckVoices } from '../shared/voice-marks.mjs';

/** A mono 16-bit WAV of `n` samples of value `v` at `rate`. */
function wav(n, v = 1, rate = 24000) {
  const data = Buffer.alloc(2 * n);
  for (let i = 0; i < n; i++) data.writeInt16LE(v, 2 * i);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const deck = (notes) => `<div class="decklight">${notes.map((n) => `<section><h2>s</h2><aside class="notes">${n}</aside></section>`).join('')}</div>`;

const SLIDES = [
  // slide 1: presenter, then Batchy, a wordless segment between them
  '<p>Welcome to the talk.</p>[click][pause][click]<p data-voice="batchy">I keep your messages.</p>',
  // slide 2: one beat, Batchy's
  '<p data-voice="batchy">Only me here.</p>',
  // slide 3: nothing to say
  '',
];

const VOICES = deckVoices({
  voices: {
    presenter: { dir: 'voices/me' },
    batchy: { name: 'Batchy', engine: 'gemini', voice: 'Puck', style: 'Warm senior engineer' },
  },
});

/** A deck folder with the presenter's recording of slide 1 beat 1. */
function setup({ presenterBeats = { 1: [1] } } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'dl-dialogue-'));
  const me = join(root, 'voices/me');
  mkdirSync(me, { recursive: true });
  const slides = [];
  for (const [n, beats] of Object.entries(presenterBeats)) {
    const s = String(n).padStart(2, '0');
    const segs = beats.map((k) => `slide-${s}-${String(k).padStart(2, '0')}.wav`);
    for (const f of segs) writeFileSync(join(me, f), wav(480, 7));
    writeFileSync(join(me, `slide-${s}.wav`), wav(960, 7));
    slides[Number(n) - 1] = { file: `slide-${s}.wav`, hash: 'x', segments: segs.map((file) => ({ file })), beats: ['Welcome to the talk.', 'I keep your messages.'] };
  }
  writeFileSync(join(me, 'manifest.json'), JSON.stringify({ recorder: 'mic', slides }));
  writeFileSync(join(root, 'talk.html'), deck(SLIDES));
  return root;
}

/** A voicer that speaks every text as 240 samples, and counts what it was asked. */
function fakeVoicer(calls) {
  return (source) => Promise.resolve({
    voiceText: (text) => {
      calls.push({ engine: source.engine, voice: source.voice, style: source.style, text });
      return Promise.resolve({ wav: wav(240, 3), ext: 'wav' });
    },
  });
}

test('beats are numbered over the segments with words, each with the voice it is written for', () => {
  const beats = dialogueBeats(deck(SLIDES), 'presenter');
  assert.deepEqual(beats[0].map((b) => [b.text, b.voice]), [['Welcome to the talk.', 'presenter'], ['I keep your messages.', 'batchy']],
    'the [pause]-only segment is no beat, and the voice after it is still batchy');
  assert.deepEqual(beats[1].map((b) => b.voice), ['batchy']);
  assert.deepEqual(beats[2], []);
});

test('a recorded beat is found by its file number, and a one-beat slide is its slide file', () => {
  const m = { slides: [{ file: 'slide-01.wav', segments: [{ file: 'slide-01-02.wav' }, { file: 'slide-01-01.wav' }] }, { file: 'slide-02.m4a' }] };
  assert.equal(recordedBeat(m, 1, 1, 2).file, 'slide-01-01.wav');
  assert.equal(recordedBeat(m, 1, 2, 2).file, 'slide-01-02.wav');
  assert.equal(recordedBeat(m, 2, 1, 1).file, 'slide-02.m4a');
  assert.equal(recordedBeat(m, 2, 1, 2), null, 'a slide recorded whole has no take of one of two beats');
});

test('the joined track copies a recording, synthesizes an AI voice, and joins the slide with the gap', async () => {
  const root = setup();
  const dir = join(root, 'voices/dialogue');
  const calls = [];
  const { manifest, built, missing } = await buildDialogueTrack({
    html: deck(SLIDES), deckPath: join(root, 'talk.html'), voices: VOICES, dir, voicerFor: fakeVoicer(calls), log: () => {},
  });
  assert.ok(isDialogueTrack(manifest));
  assert.equal(built, 3);
  assert.deepEqual(missing, []);
  assert.deepEqual(calls.map((c) => [c.engine, c.voice, c.text]), [['gemini', 'Puck', 'I keep your messages.'], ['gemini', 'Puck', 'Only me here.']]);
  assert.match(calls[0].style, /warm, welcoming/, 'a tone label is sent as its words, as the live voice sends it');
  assert.deepEqual(readFileSync(join(dir, 'slide-01-01.wav')), wav(480, 7), "the presenter's take, byte for byte");
  const slide = readWav(readFileSync(join(dir, 'slide-01.wav')));
  assert.equal(slide.data.length / 2, 480 + Math.round(24000 * DIALOGUE_GAP) + 240, 'two beats with the gap between them');
  assert.ok(existsSync(join(dir, 'slide-02.wav')) && !existsSync(join(dir, 'slide-02-01.wav')), 'a one-beat slide is its slide file');
  assert.equal(manifest.slides[2], null);
  assert.deepEqual(manifest.slides[0].voices.map((v) => [v.voice, v.said, !!v.source.dir]), [['presenter', 'presenter', true], ['batchy', 'batchy', false]]);
  // every reader of an ordinary track finds it in step with the notes
  assert.deepEqual(staleSlides(manifest, slideTexts(deck(SLIDES))).stale, []);
  assert.deepEqual(trackDrift(manifest, deck(SLIDES)).drift, []);
  rmSync(root, { recursive: true, force: true });
});

test('a rebuild redoes only what moved: the words, the voice, or a new take', async () => {
  const root = setup({ presenterBeats: { 1: [1, 2] } });
  const dir = join(root, 'voices/dialogue');
  const deckPath = join(root, 'talk.html');
  const args = { deckPath, voices: VOICES, dir, log: () => {}, readTrackAt: undefined };
  delete args.readTrackAt;
  await buildDialogueTrack({ ...args, html: deck(SLIDES), voicerFor: fakeVoicer([]) });
  const again = [];
  const r = await buildDialogueTrack({ ...args, html: deck(SLIDES), voicerFor: fakeVoicer(again) });
  assert.equal(r.built, 0, 'nothing moved, nothing is rebuilt');
  assert.equal(again.length, 0);

  // the voice of slide 1's second beat changes, its words do not
  const moved = ['<p>Welcome to the talk.</p>[click][pause][click]<p>I keep your messages.</p>', SLIDES[1], ''];
  const drift = dialogueDrift({ manifest: r.manifest, html: deck(moved), voices: VOICES, deckDir: root, readTrackAt: (d) => JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8')) });
  assert.deepEqual(drift.map((d) => [d.slide, d.beat, d.why, d.was, d.now]), [[1, 2, 'voice', 'batchy', 'presenter']]);

  // a new take of the presenter's beat is a new source
  writeFileSync(join(root, 'voices/me/slide-01-01.wav'), wav(600, 9));
  const calls = [];
  const r2 = await buildDialogueTrack({ ...args, html: deck(SLIDES), voicerFor: fakeVoicer(calls) });
  assert.equal(r2.built, 1);
  assert.equal(calls.length, 0, "Batchy's line is not voiced again");
  assert.deepEqual(readFileSync(join(dir, 'slide-01-01.wav')), wav(600, 9));
  rmSync(root, { recursive: true, force: true });
});

test('a recorded voice with no take is read by the default voice, and a beat nobody can say is missing', async () => {
  const root = setup({ presenterBeats: {} });
  const dir = join(root, 'voices/dialogue');
  const { manifest, missing } = await buildDialogueTrack({
    html: deck(SLIDES), deckPath: join(root, 'talk.html'), voices: VOICES, dir, voicerFor: fakeVoicer([]), log: () => {},
  });
  assert.deepEqual(missing, [{ slide: 1, beat: 1, voice: 'presenter' }]);
  assert.ok(manifest.slides[0].incomplete);
  assert.ok(!existsSync(join(dir, 'slide-01.wav')), 'no slide file that skips a line');
  assert.ok(existsSync(join(dir, 'slide-01-02.wav')), "Batchy's beat is there");

  // with the AI voice first, the presenter's untaken beat is read by it
  const aiFirst = deckVoices({ voices: { batchy: { engine: 'gemini', voice: 'Puck' }, presenter: { dir: 'voices/me' } } });
  const calls = [];
  const marked = [SLIDES[0].replace('<p>Welcome', '<p data-voice="presenter">Welcome'), SLIDES[1], ''];
  const r = await buildDialogueTrack({
    html: deck(marked), deckPath: join(root, 'talk.html'), voices: aiFirst, dir: join(root, 'voices/other'), voicerFor: fakeVoicer(calls), log: () => {},
  });
  assert.deepEqual(r.missing, []);
  assert.deepEqual(r.manifest.slides[0].voices.map((v) => [v.voice, v.said]), [['presenter', 'batchy'], ['batchy', 'batchy']]);
  rmSync(root, { recursive: true, force: true });
});

test('--only rebuilds one voice and leaves the other as it was built', async () => {
  const root = setup();
  const dir = join(root, 'voices/dialogue');
  const deckPath = join(root, 'talk.html');
  await buildDialogueTrack({ html: deck(SLIDES), deckPath, voices: VOICES, dir, voicerFor: fakeVoicer([]), log: () => {} });
  writeFileSync(join(root, 'voices/me/slide-01-01.wav'), wav(600, 9));
  const calls = [];
  const r = await buildDialogueTrack({ html: deck(SLIDES), deckPath, voices: VOICES, dir, only: 'batchy', force: true, voicerFor: fakeVoicer(calls), log: () => {} });
  assert.equal(calls.length, 2, "every Batchy beat, forced");
  assert.deepEqual(readFileSync(join(dir, 'slide-01-01.wav')), wav(480, 7), "the presenter's beat stands, new take or not");
  assert.equal(r.missing.length, 0);
  rmSync(root, { recursive: true, force: true });
});

test('two voices in other sample formats need ffmpeg to join, and say so', async () => {
  const root = setup();
  writeFileSync(join(root, 'voices/me/slide-01-01.wav'), wav(480, 7, 48000));
  await assert.rejects(buildDialogueTrack({
    html: deck(SLIDES), deckPath: join(root, 'talk.html'), voices: VOICES, dir: join(root, 'voices/dialogue'),
    voicerFor: fakeVoicer([]), haveFfmpeg: false, log: () => {},
  }), /different sample rates; joining them needs ffmpeg/);
  rmSync(root, { recursive: true, force: true });
});

test('a folder holding a track of one voice is never taken over', async () => {
  const root = setup();
  await assert.rejects(buildDialogueTrack({
    html: deck(SLIDES), deckPath: join(root, 'talk.html'), voices: VOICES, dir: join(root, 'voices/me'), voicerFor: fakeVoicer([]), log: () => {},
  }), /a track of one voice/);
  rmSync(root, { recursive: true, force: true });
});

test('the joined track sits beside the deck family\'s recordings', () => {
  const root = mkdtempSync(join(tmpdir(), 'dl-dialogue-family-'));
  writeFileSync(join(root, 'talk.html'), '<html lang="en"><div class="decklight"></div></html>');
  writeFileSync(join(root, 'talk.fr.html'), '<html lang="fr"><div class="decklight"></div></html>');
  assert.equal(dialogueDir(join(root, 'talk.html')), 'voices/dialogue');
  assert.equal(dialogueDir(join(root, 'talk.fr.html')), 'voices-fr/dialogue');
  rmSync(root, { recursive: true, force: true });
});

test('an edit that gives a beat to another voice strands the joined track, and only it', async () => {
  const { recordingImpact } = await import('../tools/recording-impact.mjs');
  const before = deck(SLIDES);
  const after = deck([SLIDES[0].replace('data-voice="batchy"', 'data-voice="presenter"'), SLIDES[1], '']);
  const impact = recordingImpact(before, after, {
    dirsOf: () => ['voices/dialogue', 'voices/me'],
    recordedSlides: () => [1, 2],
    voiced: (dir) => dir === 'voices/dialogue',
  });
  assert.deepEqual(impact.stale, [{ dir: 'voices/dialogue', slides: [1] }], "the presenter's own recording reads the same words");
});

test('narrate --check reports by voice: who performs each, what is out of date and why, and the voices nobody performs', async () => {
  const { checkDialogue } = await import('../cli/narrate-dialogue.mjs');
  const root = setup();
  const cfg = { narration: { voices: { presenter: { dir: 'voices/me' }, batchy: { name: 'Batchy', engine: 'gemini', voice: 'Puck' } } } };
  const notes = [...SLIDES.slice(0, 2), '<p>Not recorded yet.</p><p data-voice="hugo">Who am I?</p>'];
  const html = `<script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>${deck(notes)}`;
  writeFileSync(join(root, 'talk.html'), html);
  const lines = [];
  const { code, dirs } = checkDialogue({ deckPath: join(root, 'talk.html'), html, log: (l) => lines.push(l) });
  const out = lines.join('\n');
  assert.equal(code, 1);
  assert.match(out, /^voices\/dialogue\/ {2}2 voices: 3 beats to re-voice, 1 beat to record/);
  assert.match(out, /presenter · your voice \(voices\/me\)\n {4}slide 1, beat 1: not in the joined track yet/);
  assert.match(out, /slide 3, beat 1: not recorded\n {6}decklight narrate \S+talk\.html --mic --dir voices\/me --slides 3/);
  assert.match(out, /batchy · Puck · gemini\n {4}slide 1, beat 2: not in the joined track yet\n {6}decklight narrate \S+ --only batchy --slides 1/);
  assert.match(out, /hugo: written in the notes of slide 3, performed by nobody \(presenter reads it\)/);
  assert.match(out, /slide 3, beat 1 is said by two voices \(presenter, hugo\)/);
  assert.match(out, /add "voices\/dialogue" to narration.files/);
  assert.deepEqual(dirs, ['voices/dialogue', 'voices/me'], 'the folders it spoke for are not checked again as one voice');
  rmSync(root, { recursive: true, force: true });
});
