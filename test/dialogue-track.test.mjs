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

test('a recorded voice with no take is read by nobody, and a voice with no performer by the default voice', async () => {
  const root = setup({ presenterBeats: {} });
  const dir = join(root, 'voices/dialogue');
  const { manifest, missing } = await buildDialogueTrack({
    html: deck(SLIDES), deckPath: join(root, 'talk.html'), voices: VOICES, dir, voicerFor: fakeVoicer([]), log: () => {},
  });
  assert.deepEqual(missing, [{ slide: 1, beat: 1, voice: 'presenter' }]);
  assert.ok(manifest.slides[0].incomplete);
  assert.ok(!existsSync(join(dir, 'slide-01.wav')), 'no slide file that skips a line');
  assert.ok(existsSync(join(dir, 'slide-01-02.wav')), "Batchy's beat is there");

  // with the AI voice first, the presenter's untaken beat is still nobody's: no other voice reads a recorded voice's line (#1397)
  const marked = [SLIDES[0].replace('<p>Welcome', '<p data-voice="presenter">Welcome'), SLIDES[1], ''];
  const aiFirst = deckVoices({ voices: { batchy: { engine: 'gemini', voice: 'Puck' }, presenter: { dir: 'voices/me' } } });
  const calls = [];
  const r = await buildDialogueTrack({
    html: deck(marked), deckPath: join(root, 'talk.html'), voices: aiFirst, dir: join(root, 'voices/other'), voicerFor: fakeVoicer(calls), log: () => {},
  });
  assert.deepEqual(r.missing, [{ slide: 1, beat: 1, voice: 'presenter' }]);
  assert.ok(calls.every((c) => !/Welcome/.test(JSON.stringify(c))), "Batchy's voice is never asked for the presenter's line");

  // a voice the deck lists with no performer, and one it does not list, are read by the default voice
  for (const voices of [
    deckVoices({ voices: { batchy: { engine: 'gemini', voice: 'Puck' }, presenter: {} } }),
    deckVoices({ voices: { batchy: { engine: 'gemini', voice: 'Puck' } } }),
  ]) {
    const read = await buildDialogueTrack({
      html: deck(marked), deckPath: join(root, 'talk.html'), voices, dir: join(root, 'voices/read' + voices.length), voicerFor: fakeVoicer([]), log: () => {},
    });
    assert.deepEqual(read.missing, []);
    assert.deepEqual(read.manifest.slides[0].voices.map((v) => [v.voice, v.said]), [['presenter', 'batchy'], ['batchy', 'batchy']]);
  }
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
  assert.match(out, /presenter · your voice \(voices\/me\) · 1 of 3 lines recorded, 0 filmed\n {4}slide 1, beat 1: your take, voice only/);
  assert.match(out, /slide 3, beat 1: not recorded\n {6}decklight narrate \S+talk\.html --mic --dir voices\/me --slides 3/);
  assert.match(out, /batchy · Puck · gemini · 0 of 2 lines recorded, 0 filmed[\s\S]*?slide 1, beat 2: not in the joined track yet\n {6}decklight narrate \S+ --only batchy --slides 1/);
  assert.match(out, /hugo: written in the notes of slide 3, performed by nobody \(presenter reads it\)/);
  assert.doesNotMatch(out, /said by two voices/, 'a beat in two voices is two turns, not a problem');
  assert.match(out, /add "voices\/dialogue" to narration.files/);
  assert.deepEqual(dirs, ['voices/dialogue', 'voices/me'], 'the folders it spoke for are not checked again as one voice');
  rmSync(root, { recursive: true, force: true });
});

test('decklight narrate cuts the lip-sync of the joined track it built; --no-face does not', async () => {
  const { narrateDialogue } = await import('../cli/narrate-dialogue.mjs');
  const root = setup();
  const cfg = { narration: { voices: { presenter: { dir: 'voices/me' } } } };
  const deckPath = join(root, 'talk.html');
  writeFileSync(deckPath, `<script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>${deck(['<p>Welcome to the talk.</p>[click]'])}`);
  writeFileSync(join(root, 'voices/me/manifest.json'), JSON.stringify({ recorder: 'mic', slides: [{ file: 'slide-01.wav', hash: 'x' }] }));
  const asked = [];
  const lipsync = async ({ dir }) => { asked.push(dir); assert.ok(existsSync(join(dir, 'slide-01.wav')), 'after the audio'); };
  assert.equal(await narrateDialogue({ deckPath, argv: [], log: () => {}, lipsync }), 0);
  assert.deepEqual(asked, [join(root, 'voices/dialogue')]);
  assert.equal(await narrateDialogue({ deckPath, argv: ['--no-face'], log: () => {}, lipsync }), 0);
  assert.equal(asked.length, 1);
  rmSync(root, { recursive: true, force: true });
});

test('a translation keeps its own voices, and a voice recorded in the source has no performer there', async () => {
  const { translationVoices } = await import('../cli/translate.mjs');
  const { deckConfig } = await import('../cli/runtime-link.mjs');
  const withVoices = (voices) => `<html lang="fr"><script type="application/json" data-decklight-config>${JSON.stringify({ narration: { voices } })}</script><div class="decklight"></div></html>`;
  const source = { presenter: { dir: 'voices/me', onScreen: 'camera' }, batchy: { name: 'Batchy', engine: 'gemini', voice: 'Puck' } };
  const first = translationVoices(withVoices(source), null);
  assert.deepEqual(deckConfig(first).narration.voices, { presenter: { onScreen: 'camera' }, batchy: source.batchy },
    'the recording is English; the AI voice is copied');
  // the French deck gave the presenter its own take, and Batchy a French voice
  const mine = { presenter: { dir: 'voices-fr/me', onScreen: 'camera' }, batchy: { name: 'Batchy', engine: 'gemini', voice: 'Zephyr' } };
  const again = translationVoices(withVoices(source), withVoices(mine));
  assert.deepEqual(deckConfig(again).narration.voices, mine, 'regenerated, the translation keeps what it chose');
  const plain = '<html><div class="decklight"></div></html>';
  assert.equal(translationVoices(plain, null), plain, 'a deck with no voices is left as it is');
});

test('a video of a dialogue names every engine that speaks in it, and exports from its rebuilt joined track', async () => {
  const { disclosureLine, trackEngines, dialogueTrackFor } = await import('../tools/video.mjs');
  assert.equal(disclosureLine(['elevenlabs', 'gemini', 'elevenlabs'], 'en'), 'Narrated by an AI voice (ElevenLabs, Gemini)');
  assert.equal(disclosureLine('piper', 'en'), 'Narrated by an AI voice (Piper)', 'one engine reads as it did');
  const track = { recorder: 'dialogue', slides: [{ voices: [{ source: { dir: 'voices/me' } }, { source: { engine: 'gemini' } }] }, { voices: [{ source: { engine: 'say' } }] }] };
  assert.deepEqual(trackEngines(track), ['gemini', 'say']);
  assert.deepEqual(trackEngines(track, { from: 1, to: 1 }), ['gemini']);
  assert.deepEqual(trackEngines({ recorder: 'dialogue', slides: [{ voices: [{ source: { dir: 'voices/me' } }] }] }), [], 'all recordings: nothing to disclose');
  assert.deepEqual(trackEngines({ engine: 'piper', slides: [] }), ['piper']);

  // two recorded voices: the joined track is built before the export, and a beat with nobody's audio stops it
  const root = setup({ presenterBeats: { 1: [1, 2] } });
  mkdirSync(join(root, 'voices/batchy'), { recursive: true });
  writeFileSync(join(root, 'voices/batchy/slide-02.wav'), wav(300, 5));
  writeFileSync(join(root, 'voices/batchy/manifest.json'), JSON.stringify({ recorder: 'mic', slides: [null, { file: 'slide-02.wav' }] }));
  const cfg = { narration: { voices: { presenter: { dir: 'voices/me' }, batchy: { dir: 'voices/batchy' } } } };
  const html = `<script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>${deck(SLIDES)}`;
  writeFileSync(join(root, 'talk.html'), html);
  // slide 1 beat 2 is batchy's, and batchy has no take of it: nobody else reads it, and the export stops there
  await assert.rejects(dialogueTrackFor(join(root, 'talk.html'), html, { log: () => {} }), /no audio for slide 1 beat 2 \(batchy\)/);
  writeFileSync(join(root, 'voices/batchy/slide-01-02.wav'), wav(300, 6));
  writeFileSync(join(root, 'voices/batchy/manifest.json'), JSON.stringify({ recorder: 'mic', slides: [
    { file: 'slide-01.wav', segments: [{ file: 'slide-01-01.wav' }, { file: 'slide-01-02.wav' }] }, { file: 'slide-02.wav' }] }));
  const dir = await dialogueTrackFor(join(root, 'talk.html'), html, { log: () => {} });
  assert.equal(dir, join(root, 'voices/dialogue'));
  assert.ok(existsSync(join(dir, 'slide-01.wav')) && existsSync(join(dir, 'slide-02.wav')));
  const plain = deck(SLIDES);
  assert.equal(await dialogueTrackFor(join(root, 'talk.html'), plain), null, 'a deck with no voices exports as it did');
  rmSync(join(root, 'voices/batchy/slide-02.wav'));
  await assert.rejects(dialogueTrackFor(join(root, 'talk.html'), html, { log: () => {} }), /no audio for slide 2 beat 1 \(batchy\)/);
  rmSync(root, { recursive: true, force: true });
});

test('whoever speaks is on screen: the voice\'s presence, else the deck\'s character, which listens to the others', async () => {
  const { beatPresence } = await import('../shared/voice-marks.mjs');
  const { dialoguePresence } = await import('../tools/video.mjs');
  const own = deckVoices({ voices: { presenter: { dir: 'voices/me', onScreen: 'camera' }, batchy: { engine: 'gemini', voice: 'Puck', onScreen: { svg: 'batchy.svg' } }, hugo: { engine: 'say', voice: 'Fred' } } });
  assert.deepEqual(beatPresence(own, 'presenter'), { kind: 'camera' });
  assert.deepEqual(beatPresence(own, 'batchy'), { kind: 'character', art: 'batchy.svg' });
  assert.deepEqual(beatPresence(own, 'hugo'), { kind: 'nobody' }, 'a voice with no presence, in a deck where voices have one');
  assert.deepEqual(beatPresence(VOICES, 'presenter'), { kind: 'deck', listening: false }, 'no presence per voice: the deck as it is');
  assert.deepEqual(beatPresence(VOICES, 'batchy'), { kind: 'deck', listening: true }, 'and its character rests while another voice speaks');
  assert.equal(beatPresence(null, 'batchy'), null);

  const cfg = { narration: { voices: { presenter: { dir: 'voices/me', onScreen: 'camera' }, batchy: { engine: 'gemini', voice: 'Puck', onScreen: { svg: 'batchy.svg' } } } } };
  const html = `<script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>`;
  const track = { recorder: 'dialogue', slides: [{ voices: [{ said: 'presenter' }, { said: 'batchy' }] }, { voices: [{ said: 'batchy' }] }] };
  const of = await dialoguePresence(html, track);
  assert.deepEqual(of({ slide: 1, audio: 'slide-01-01.wav' }), { kind: 'camera' });
  assert.deepEqual(of({ slide: 1, audio: 'slide-01-02.wav' }), { kind: 'character', art: 'batchy.svg' });
  assert.deepEqual(of({ slide: 2, audio: 'slide-02.wav' }), { kind: 'character', art: 'batchy.svg' });
  assert.equal((await dialoguePresence(html, { engine: 'piper', slides: [] }))({ slide: 1, audio: 'slide-01.wav' }), null, 'any other track: as before');
});

test('the joined track carries the face filmed with a recorded beat, and its screen settings', async () => {
  const root = setup({ presenterBeats: { 1: [1, 2] } });
  writeFileSync(join(root, 'voices/me/slide-01-01.mp4'), 'film');
  const m = JSON.parse(readFileSync(join(root, 'voices/me/manifest.json'), 'utf8'));
  writeFileSync(join(root, 'voices/me/manifest.json'), JSON.stringify({ ...m, faceKey: 'green', faceZoom: 1.2 }));
  const dir = join(root, 'voices/dialogue');
  const { manifest } = await buildDialogueTrack({
    html: deck(SLIDES), deckPath: join(root, 'talk.html'), voices: VOICES, dir, voicerFor: fakeVoicer([]), log: () => {},
  });
  assert.equal(readFileSync(join(dir, 'slide-01-01.mp4'), 'utf8'), 'film');
  assert.ok(manifest.slides[0].face && manifest.slides[0].voices[0].face && !manifest.slides[0].voices[1].face);
  assert.ok(!existsSync(join(dir, 'slide-01.mp4')), 'no slide clip: the other voice has no face to join');
  assert.equal(manifest.faceKey, 'green');
  assert.equal(manifest.faceZoom, 1.2);
  rmSync(root, { recursive: true, force: true });
});

test('who is on screen is read by file number: a wordless segment between two voices shifts nothing', async () => {
  const { dialoguePresence } = await import('../tools/video.mjs');
  const { segmentFileIndex } = await import('../src/core/narration.js');
  const root = setup();
  const dir = join(root, 'voices/dialogue');
  const voices = deckVoices({ voices: { presenter: { dir: 'voices/me', onScreen: 'camera' }, batchy: { name: 'Batchy', engine: 'gemini', voice: 'Puck', onScreen: { svg: 'batchy.svg' } } } });
  const { manifest } = await buildDialogueTrack({
    html: deck(SLIDES), deckPath: join(root, 'talk.html'), voices, dir, voicerFor: fakeVoicer([]), log: () => {},
  });
  // the runtime's file numbers for slide 1's three segments: the middle one has none
  assert.deepEqual(segmentFileIndex(['Welcome to the talk.', '⟨PAUSE⟩', 'I keep your messages.']), [1, null, 2]);
  const cfg = { narration: { voices: { presenter: { dir: 'voices/me', onScreen: 'camera' }, batchy: { engine: 'gemini', voice: 'Puck', onScreen: { svg: 'batchy.svg' } } } } };
  const of = await dialoguePresence(`<script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>`, manifest);
  assert.deepEqual(of({ slide: 1, audio: 'slide-01-01.wav' }), { kind: 'camera' });
  assert.deepEqual(of({ slide: 1, audio: 'slide-01-02.wav' }), { kind: 'character', art: 'batchy.svg' });
  rmSync(root, { recursive: true, force: true });
});

test('a joined track\'s slide with no builds is exported beat by beat, with its gaps, so who is on screen follows each beat', async () => {
  const { splitDialogueBeats } = await import('../tools/video.mjs');
  const narration = { recorder: 'dialogue', gap: 0.35, slides: [{ file: 'slide-01.wav', segments: [{ file: 'slide-01-01.wav' }, { file: 'slide-01-02.wav' }] }, { file: 'slide-02.wav' }] };
  const durations = { 'slide-01.wav': 3.35, 'slide-01-01.wav': 1, 'slide-01-02.wav': 2, 'slide-02.wav': 1 };
  const plan = [{ slide: 1, step: 99, audio: 'slide-01.wav', duration: 3.85, pad: 0.5 }, { slide: 2, step: 99, audio: 'slide-02.wav', duration: 1.5, pad: 0.5 }];
  const split = splitDialogueBeats(plan, narration, durations);
  assert.deepEqual(split, [
    { slide: 1, step: 99, audio: 'slide-01-01.wav', duration: 1.35, pad: 0.35 },
    { slide: 1, step: 99, audio: 'slide-01-02.wav', duration: 2.5, pad: 0.5 },
    plan[1],
  ]);
  assert.equal(split.slice(0, 2).reduce((n, p) => n + p.duration, 0), 3.85, 'the slide keeps its length');
  assert.equal(splitDialogueBeats(plan, { ...narration, recorder: 'mic' }, durations), plan, 'any other track: as before');
});

test('the bundled character listens: a listening pose beside its mouth shapes, shown by the same rule', async () => {
  const { DEFAULT_CHARACTER_SVG, LISTENING } = await import('../src/core/character-art.js');
  assert.equal(LISTENING, 'listening');
  assert.match(DEFAULT_CHARACTER_SVG, /<g data-mouth="listening">/);
  const css = readFileSync(new URL('../src/decklight.css', import.meta.url), 'utf8');
  assert.match(css, /\[data-viseme="listening"\] \[data-mouth="listening"\]/);
});

test('a beat in turns: each turn from its voice, joined a sentence pause apart, each also a file with its script, timed in the manifest', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dl-dialogue-'));
  const me = join(root, 'voices/me');
  mkdirSync(me, { recursive: true });
  // slide 1, one beat: the presenter asks, Batchy answers, the presenter closes
  const notes = ['<p>Who are you?</p><p data-voice="batchy">A broker.</p><p data-voice="presenter">Thanks.</p>'];
  const cfg = { narration: { sentencePause: 0.5, voices: { presenter: { dir: 'voices/me' }, batchy: { name: 'Batchy', engine: 'gemini', voice: 'Puck' } } } };
  const html = `<script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>${deck(notes)}`;
  writeFileSync(join(root, 'talk.html'), html);
  const voices = deckVoices(cfg.narration);
  const [[beat]] = dialogueBeats(html, 'presenter');
  assert.deepEqual(beat.turns.map((t) => [t.voice, t.text]), [['presenter', 'Who are you?'], ['batchy', 'A broker.'], ['presenter', 'Thanks.']]);
  writeFileSync(join(me, 'slide-01-01-t1.wav'), wav(2400, 7));
  writeFileSync(join(me, 'slide-01-01-t3.wav'), wav(1200, 7));
  const take = (words) => JSON.stringify({ recorder: 'mic', slides: [{ file: 'slide-01.wav', hash: 'x', turns: [
    { file: 'slide-01-01-t1.wav', words: 'Who are you?' }, { file: 'slide-01-01-t3.wav', words } ] }] });
  writeFileSync(join(me, 'manifest.json'), take('Thanks.'));
  const dir = join(root, 'voices/dialogue');
  const calls = [];
  const { manifest, built } = await buildDialogueTrack({ html, deckPath: join(root, 'talk.html'), voices, dir, voicerFor: fakeVoicer(calls), log: () => {} });
  assert.equal(built, 1);
  assert.deepEqual(calls.map((c) => c.text), ['A broker.'], 'only the AI voice is synthesized, and only its turn');
  const rec = manifest.slides[0].voices[0];
  assert.deepEqual(rec.turns, [
    { voice: 'presenter', said: 'presenter', at: 0, dur: 0.1, file: 'slide-01-01-t1.wav' },
    { voice: 'batchy', said: 'batchy', at: 0.6, dur: 0.01, file: 'slide-01-01-t2.wav' },
    { voice: 'presenter', said: 'presenter', at: 1.11, dur: 0.05, file: 'slide-01-01-t3.wav' },
  ], 'each turn starts after the one before and the deck\'s sentence pause');
  assert.equal(rec.dur, 1.16);
  const joined = readWav(readFileSync(join(dir, 'slide-01.wav')));
  assert.equal(joined.data.length / 2, 2400 + 12000 + 240 + 12000 + 1200, 'the beat file is its turns joined, 0.5 s apart');
  assert.equal(readFileSync(join(dir, 'slide-01-01-t2.txt'), 'utf8'), 'A broker.', 'a turn carries its own script, for the subtitles');
  assert.deepEqual(dialogueDrift({ manifest, html, voices, deckDir: root, readTrackAt: (d) => JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8')) }), []);

  // a take of a turn whose words changed is the microphone's to fix, and says which turn
  writeFileSync(join(me, 'manifest.json'), take('Thank you.'));
  const drift = dialogueDrift({ manifest, html, voices, deckDir: root, readTrackAt: (d) => JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8')) });
  assert.deepEqual(drift.map((d) => [d.slide, d.beat, d.why, d.turn, d.said]), [[1, 1, 'take', 3, 'presenter']]);
  // …and a turn nobody recorded leaves the beat unsaid, named for its voice
  rmSync(join(me, 'slide-01-01-t3.wav'));
  const gone = dialogueDrift({ manifest, html, voices, deckDir: root, readTrackAt: (d) => JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8')) });
  assert.deepEqual(gone.map((d) => [d.why, d.voice, d.source]), [['missing', 'presenter', null]]);
  rmSync(root, { recursive: true, force: true });
});

test('the video plays a beat in turns turn by turn, each with its speaker, and the turn files are cleaned with the slide', async () => {
  const { splitDialogueBeats, dialoguePresence } = await import('../tools/video.mjs');
  const narration = { recorder: 'dialogue', gap: 0.35, slides: [{ file: 'slide-01.wav', voices: [{ said: 'presenter', dur: 1.16, turns: [
    { said: 'presenter', at: 0, dur: 0.1, file: 'slide-01-01-t1.wav' },
    { said: 'batchy', at: 0.6, dur: 0.01, file: 'slide-01-01-t2.wav' },
    { said: 'presenter', at: 1.11, dur: 0.05, file: 'slide-01-01-t3.wav' }] }] }] };
  const durations = { 'slide-01.wav': 1.16, 'slide-01-01-t1.wav': 0.1, 'slide-01-01-t2.wav': 0.01, 'slide-01-01-t3.wav': 0.05 };
  const plan = splitDialogueBeats([{ slide: 1, audio: 'slide-01.wav', duration: 2.16, pad: 1 }], narration, durations);
  assert.deepEqual(plan.map((p) => [p.audio, p.duration, p.pad]), [
    ['slide-01-01-t1.wav', 0.6, 0.5], ['slide-01-01-t2.wav', 0.51, 0.5], ['slide-01-01-t3.wav', 1.05, 1]]);
  const cfg = { narration: { voices: { presenter: { dir: 'voices/me', onScreen: 'camera' }, batchy: { engine: 'gemini', voice: 'Puck', onScreen: 'nobody' } } } };
  const html = `<script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>${deck(['x'])}`;
  const presenceOf = await dialoguePresence(html, narration);
  assert.deepEqual(plan.map((p) => presenceOf(p).kind), ['camera', 'nobody', 'camera']);
});

test('trackCues: when the speaker changes inside a file of the joined track', async () => {
  const { trackCues } = await import('../shared/voice-marks.mjs');
  const entry = { voices: [
    { said: 'presenter', dur: 1 },
    { said: 'presenter', dur: 2, turns: [{ said: 'presenter', at: 0, dur: 0.5 }, { said: 'batchy', at: 0.75, dur: 1.25 }] },
  ] };
  assert.deepEqual(trackCues(entry, 2), [{ at: 0, said: 'presenter' }, { at: 0.75, said: 'batchy' }], 'a beat file: its turns');
  assert.deepEqual(trackCues(entry, null, 0.35), [{ at: 0, said: 'presenter' }, { at: 1.35, said: 'presenter' }, { at: 2.1, said: 'batchy' }], 'the whole slide: its beats, a gap apart');
  assert.deepEqual(trackCues({ voices: [{ said: 'a' }, { said: 'b' }] }), [{ at: 0, said: 'a' }], 'with no lengths written, only the first beat is known');
});

test('speaker labels in the video\'s subtitles: only with "labels": true, the voice a turn or a beat is written for, named', async () => {
  const { dialogueLabels } = await import('../tools/video.mjs');
  const narration = { recorder: 'dialogue', slides: [
    { file: 'slide-01.wav', segments: [{ file: 'slide-01-01.wav' }, { file: 'slide-01-02.wav' }], voices: [
      { voice: 'presenter', said: 'presenter' },
      { voice: 'presenter', said: 'presenter', turns: [{ voice: 'presenter', said: 'presenter', file: 'slide-01-02-t1.wav' }, { voice: 'batchy', said: 'batchy', file: 'slide-01-02-t2.wav' }] }] },
    { file: 'slide-02.wav', voices: [{ voice: 'hugo', said: 'presenter' }] },
  ] };
  const html = (labels) => `<script type="application/json" data-decklight-config>${JSON.stringify({ narration: { ...(labels === undefined ? {} : { labels }),
    voices: { presenter: { dir: 'voices/me' }, batchy: { name: 'Batchy', engine: 'gemini', voice: 'Puck' } } } })}</script>${deck(['x', 'y'])}`;
  const on = await dialogueLabels(html(true), narration);
  assert.deepEqual(['slide-01-01.wav', 'slide-01-02-t1.wav', 'slide-01-02-t2.wav'].map((audio) => on({ slide: 1, audio })), ['presenter: ', 'presenter: ', 'Batchy: ']);
  assert.equal(on({ slide: 1, audio: 'slide-01.wav' }), '', 'a whole slide in several voices names nobody');
  assert.equal(on({ slide: 2, audio: 'slide-02.wav' }), 'hugo: ', 'the voice written, even when another performs it');
  for (const labels of [undefined, false, 'yes']) {
    const off = await dialogueLabels(html(labels), narration);
    assert.equal(off({ slide: 1, audio: 'slide-01-02-t2.wav' }), '', `labels ${labels}: nothing before the words`);
  }
  assert.equal((await dialogueLabels(html(true), { recorder: 'mic', slides: [] }))({ slide: 1, audio: 'slide-01.wav' }), '', 'any other track: nothing');
});

/** A voicer whose every take is told apart: the nth call says n samples of n. */
function numberedVoicer(calls) {
  return (source, { fresh = false } = {}) => Promise.resolve({
    voiceText: (text) => {
      calls.push([text, fresh]);
      return Promise.resolve({ wav: wav(240 + calls.length, calls.length), ext: 'wav' });
    },
  });
}

test('one line of an AI voice said again: a fresh take of it alone, and the beats beside it stand as they are (#1391)', async () => {
  const root = setup();
  const dir = join(root, 'voices/dialogue');
  const calls = [];
  const args = { deckPath: join(root, 'talk.html'), voices: VOICES, dir, voicerFor: numberedVoicer(calls), log: () => {} };
  await buildDialogueTrack({ ...args, html: deck(SLIDES) });
  const bytes = (f) => readFileSync(join(dir, f));
  const was = { mine: bytes('slide-01-01.wav'), theirs: bytes('slide-01-02.wav'), whole: bytes('slide-01.wav'), other: bytes('slide-02.wav') };
  calls.length = 0;
  calls.push(null, null, null);   // so the new take is unlike the first
  const redo = { slide: 1, beat: 2 };
  const r = await buildDialogueTrack({ ...args, html: deck(SLIDES), range: { from: 1, to: 1 }, redo });
  assert.equal(r.built, 1);
  assert.deepEqual(calls.slice(3), [['I keep your messages.', true]], 'asked for afresh, never of the clip cache');
  assert.deepEqual(bytes('slide-01-01.wav'), was.mine);
  assert.deepEqual(bytes('slide-02.wav'), was.other);
  assert.notDeepEqual(bytes('slide-01-02.wav'), was.theirs);
  assert.notDeepEqual(bytes('slide-01.wav'), was.whole, 'the slide is joined again around it');
  const again = await buildDialogueTrack({ ...args, html: deck(SLIDES) });
  assert.equal(again.built, 0, 'the new take is in step: a rebuild keeps it');

  // a beat beside it whose words moved is left as it is, and still out of step
  const moved = ['<p>Welcome, all.</p>[click][pause][click]<p data-voice="batchy">I keep your messages.</p>', SLIDES[1], ''];
  const ai = deckVoices({ voices: { presenter: { engine: 'gemini', voice: 'Kore' }, batchy: { engine: 'gemini', voice: 'Puck' } } });
  const dir2 = join(root, 'voices/other');
  await buildDialogueTrack({ ...args, voices: ai, dir: dir2, html: deck(SLIDES) });
  const r2 = await buildDialogueTrack({ ...args, voices: ai, dir: dir2, html: deck(moved), range: { from: 1, to: 1 }, redo });
  assert.equal(r2.built, 1);
  const readTrackAt = (d) => JSON.parse(readFileSync(join(d, 'manifest.json'), 'utf8'));
  assert.deepEqual(dialogueDrift({ manifest: r2.manifest, html: deck(moved), voices: ai, deckDir: root, readTrackAt }).map((d) => [d.slide, d.beat, d.why]), [[1, 1, 'text']]);
  assert.deepEqual(staleSlides(r2.manifest, slideTexts(deck(moved))).stale, [1], 'the slide still says the old words, and reads so');
  rmSync(root, { recursive: true, force: true });
});

test('one turn of a beat said again: the other turns are the files the beat was made of (#1391)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dl-dialogue-'));
  const html = deck(['<p>Who are you?</p><p data-voice="batchy">A broker.</p><p data-voice="presenter">Thanks.</p>']);
  const voices = deckVoices({ voices: { presenter: { engine: 'gemini', voice: 'Kore' }, batchy: { engine: 'gemini', voice: 'Puck' } } });
  const dir = join(root, 'voices/dialogue');
  const calls = [];
  const args = { html, deckPath: join(root, 'talk.html'), voices, dir, voicerFor: numberedVoicer(calls), log: () => {} };
  await buildDialogueTrack(args);
  const turn = (t) => readFileSync(join(dir, `slide-01-01-t${t}.wav`));
  const was = [1, 2, 3].map(turn);
  calls.length = 0;
  for (let i = 0; i < 4; i++) calls.push(null);   // so the new take is unlike the first
  await buildDialogueTrack({ ...args, range: { from: 1, to: 1 }, redo: { slide: 1, beat: 1, turn: 2 } });
  assert.deepEqual(calls.slice(4), [['A broker.', true]]);
  assert.deepEqual([turn(1), turn(3)], [was[0], was[2]]);
  assert.notDeepEqual(turn(2), was[1]);
  rmSync(root, { recursive: true, force: true });
});

test('a line beside a turn nobody recorded is refused, and what was built stays (#1391)', async () => {
  const root = setup();
  const dir = join(root, 'voices/dialogue');
  const args = { deckPath: join(root, 'talk.html'), voices: VOICES, dir, voicerFor: fakeVoicer([]), log: () => {} };
  await buildDialogueTrack({ ...args, html: deck(SLIDES) });
  const turned = deck([SLIDES[0], '<p data-voice="presenter">Ask.</p><p data-voice="batchy">Only me here.</p>', '']);
  await assert.rejects(buildDialogueTrack({ ...args, html: turned, range: { from: 2, to: 2 }, redo: { slide: 2, beat: 1, turn: 2 } }), /nobody has recorded yet/);
  assert.ok(existsSync(join(dir, 'slide-02.wav')));
  rmSync(root, { recursive: true, force: true });
});

test('a take replaces only its own line and removal or changed words return it to its AI voice (#1407)', async (t) => {
  const root = setup();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const me = join(root, 'voices/me');
  const cfg = { voices: { a: { engine: 'say', voice: 'Alex', onScreen: {} }, b: { engine: 'say', voice: 'Sam' } } };
  const notes = ['Welcome to the talk. [click] <p data-voice="b">Hi.</p>', 'Two.', 'Three.'];
  const html = () => `<script type="application/json" data-decklight-config>${JSON.stringify({ narration: cfg })}</script>${deck(notes)}`;
  const dir = join(root, 'voices/dialogue'), deckPath = join(root, 'talk.html');
  const calls = [];
  const build = () => buildDialogueTrack({ html: html(), deckPath, voices: deckVoices(cfg), dir, voicerFor: fakeVoicer(calls), log: () => {} });
  await build();
  calls.length = 0;
  cfg.voices.a.dir = 'voices/me';
  const { manifest, built, kept } = await build();
  assert.deepEqual([built, kept, calls.length], [1, 3, 0]);
  assert.deepEqual(manifest.slides.map((s) => s.voices[0].source.voice ?? 'me'), ['me', 'Alex', 'Alex']);
  assert.deepEqual(readFileSync(join(dir, 'slide-01-01.wav')), wav(480, 7));
  notes[0] = notes[0].replace('Welcome to the talk.', 'New words.');
  assert.equal((await build()).built, 1);
  assert.deepEqual(calls.map((x) => [x.voice, x.text]), [['Alex', 'New words.']]);
  const { checkDialogue } = await import('../cli/narrate-dialogue.mjs');
  const log = [];
  assert.equal(checkDialogue({ html: html(), deckPath, log: (s) => log.push(s) }).code, 0);
  assert.match(log.join('\n'), /your take, out of date: the AI voice says it · character/);
  notes[0] = notes[0].replace('New words.', 'Welcome to the talk.');
  await build();
  rmSync(join(me, 'slide-01-01.wav'));
  assert.equal((await build()).built, 1);
  assert.equal(calls.at(-1).voice, 'Alex');
});

test('two filmed turns alternate with a partner, and a later AI line shows the character (#1407)', async (t) => {
  const { dialoguePresence, faceFor } = await import('../tools/video.mjs');
  const { restingClip } = await import('../shared/together.mjs');
  const root = setup({ presenterBeats: {} });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const me = join(root, 'voices/me'), dir = join(root, 'voices/dialogue');
  const cfg = { together: true, voices: { a: { dir: 'voices/me', engine: 'say', voice: 'Alex', onScreen: { svg: '#a' } },
    b: { engine: 'say', voice: 'Sam', onScreen: {} } } };
  const html = `<script type="application/json" data-decklight-config>${JSON.stringify({ narration: cfg })}</script>`
    + deck(['<p>One.</p><p data-voice="b">Two.</p><p data-voice="a">Three.</p><p data-voice="b">Four.</p>', 'Five.']);
  const turns = [1, 3].map((n) => {
    const stem = `slide-01-01-t${n}`;
    writeFileSync(join(me, stem + '.wav'), wav(240, n));
    writeFileSync(join(me, stem + '.mp4'), 'film ' + n);
    return { file: stem + '.wav', words: n === 1 ? 'One.' : 'Three.', face: true };
  });
  const save = () => writeFileSync(join(me, 'manifest.json'), JSON.stringify({ recorder: 'mic', slides: [{ turns }] }));
  save();
  const calls = [];
  const deckPath = join(root, 'talk.html');
  const build = () => buildDialogueTrack({ html, deckPath, voices: deckVoices(cfg), dir, voicerFor: fakeVoicer(calls), log: () => {} });
  const { manifest } = await build();
  assert.deepEqual(calls.map((x) => x.text), ['Two.', 'Four.', 'Five.']);
  const presence = await dialoguePresence(html, manifest);
  const frames = manifest.slides[0].voices[0].turns.map((line) => ({ slide: 1, audio: line.file }));
  assert.deepEqual(frames.map((p) => presence(p).kind), ['camera', 'character', 'camera', 'character']);
  for (const i of [0, 2]) {
    const face = faceFor(frames[i], { narration: { ...manifest, dir }, faces: [] });
    assert.equal(readFileSync(face.clip, 'utf8'), 'film ' + (i + 1));
    const side = presence(frames[i + 1]).pair.sides[0];
    assert.equal(side.kind, 'camera');
    assert.deepEqual(restingClip(manifest, 'a', 1, 1, side.turn), { stem: 'slide-01-01-t' + (i + 1), end: true });
  }
  assert.equal(presence({ slide: 2, audio: 'slide-02.wav' }).art, '#a');
  const { checkDialogue } = await import('../cli/narrate-dialogue.mjs');
  const log = [];
  assert.equal(checkDialogue({ html, deckPath, log: (s) => log.push(s) }).code, 0);
  assert.match(log.join('\n'), /2 of 3 lines recorded, 2 filmed/);
  assert.match(log.join('\n'), /slide 1, beat 1, turn 3: your take, filmed/);
  delete turns[1].face;
  save();
  const retake = await build();
  assert.equal(retake.built, 1);
  assert.equal(calls.length, 3, "the partner’s saved turns still play without its engine");
  assert.ok(!existsSync(join(dir, 'slide-01-01-t3.mp4')));
  assert.equal((await dialoguePresence(html, retake.manifest))(frames[2]).art, '#a');
});
