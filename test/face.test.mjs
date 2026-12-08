// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Your face, filmed while you record the deck: where a slide places it
// (FACE_LAYOUT), the clips the server makes of it, the manifest that says a
// slide was filmed, and the frames `decklight video` composes it into.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { have } from './helpers.mjs';
import { parseFaceLayout, faceLayout, faceValue, placeFaceAtBeat, FACE_CORNER } from '../shared/face-layout.mjs';
import { characterSettings, chooseFace } from '../src/core/face-placement.js';
import { wavSeconds, faceClipArgs, faceJoinArgs, writeFaceClip, joinFaceClips } from '../tools/face-clip.mjs';
import { extractFaces, faceFor, segmentArgs, FACE_CORNER_PX } from '../tools/video.mjs';
import { recorderManifest } from '../tools/narration-manifest.mjs';
import { faceKeyParams, sampleFaceKey } from '../shared/face-key.mjs';
import { narrateMain } from '../cli/narrate.mjs';
import { recordUrl } from '../cli/record.mjs';
import { videoExportProblem } from '../cli/edit.mjs';

// ── FACE_LAYOUT ─────────────────────────────────────────────────────────────
test('data-face: no attribute, or nothing it understands, is the corner', () => {
  assert.deepEqual(faceLayout(null), FACE_CORNER);
  assert.deepEqual(faceLayout(''), FACE_CORNER);
  assert.deepEqual(faceLayout('sideways'), FACE_CORNER);
  assert.deepEqual(parseFaceLayout('sideways 1.4').bad, ['sideways', '1.4'], 'a zoom with no full before it is not read either');
});

test('data-face: a slide-wide value, with a bounded zoom', () => {
  assert.equal(faceValue(faceLayout('hide 2:overlay 0.75', 2)), 'overlay 0.75');
  assert.deepEqual(faceLayout('full'), { kind: 'full', zoom: 1 });
  assert.deepEqual(faceLayout('full 1.4'), { kind: 'full', zoom: 1.4 });
  assert.deepEqual(faceLayout('FULL 1.5x'), { kind: 'full', zoom: 1.5 }, 'any case, and 1.5x as a person writes it');
  assert.deepEqual(faceLayout('full ×2', 3), { kind: 'full', zoom: 2 }, 'every beat of the slide');
  assert.deepEqual(faceLayout('full 9'), { kind: 'full', zoom: 4 }, 'clamped: a 9× crop is a blur');
  assert.deepEqual(faceLayout('full 0.5'), { kind: 'full', zoom: 0.5 }, 'the face can stand below the top of the frame');
  assert.deepEqual(faceLayout('hide'), { kind: 'hide', zoom: 1 });
});

test('data-face: each beat value holds until the next one', () => {
  const attr = 'hide 3:full 1.5 4:corner';
  assert.deepEqual([1, 2, 3, 4, 5].map((b) => faceLayout(attr, b).kind), ['hide', 'hide', 'full', 'corner', 'corner']);
  assert.equal(faceLayout(attr, 3).zoom, 1.5);
  // a beat-only attribute leaves the beats before it in the corner
  assert.deepEqual([1, 2].map((b) => faceLayout('2:full', b).kind), ['corner', 'full']);
  // out of order, or the same beat twice: sorted, the later one wins
  assert.deepEqual(parseFaceLayout('4:hide 2:full 2:corner').rules.map((r) => [r.from, r.kind]), [[2, 'corner'], [4, 'hide']]);
});

test('data-face: a named corner moves the medallion for the slide, and a bare corner is the deck\'s', () => {
  assert.deepEqual(faceLayout('top-right'), { kind: 'corner', zoom: 1, at: 'tr' });
  assert.deepEqual(faceLayout('hide 2:bottom-left', 2), { kind: 'corner', zoom: 1, at: 'bl' });
  assert.deepEqual(faceLayout('corner'), FACE_CORNER, 'no corner named: wherever the deck keeps it');
  assert.deepEqual(faceLayout('top-right 1.4', 1, 2), { kind: 'corner', zoom: 1.4, at: 'tr' });
  assert.equal(faceLayout('corner 1', 1, 2).zoom, 1);
  assert.equal(faceLayout(null, 1, 2).zoom, 2);
  assert.equal(faceLayout('full', 1, 2).zoom, 1);
});

test('faceValue writes back what faceLayout reads, the default as no attribute', () => {
  assert.equal(faceValue(FACE_CORNER), '');
  assert.equal(faceValue({ kind: 'corner', at: 'tl' }), 'top-left');
  assert.equal(faceValue({ kind: 'full', zoom: 1 }), 'full');
  assert.equal(faceValue({ kind: 'full', zoom: 3 }), 'full 3');
  assert.equal(faceValue({ kind: 'full', zoom: 9 }), 'full 4', 'clamped as the reader clamps it');
  assert.equal(faceValue({ kind: 'hide' }), 'hide');
  for (const v of ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'full 2.5', 'hide']) {
    assert.equal(faceValue(faceLayout(v)), v, `${v} round-trips`);
  }
});

test('saving one placement preserves the other beats and their zoom inheritance', () => {
  const prior = 'corner 1 3:overlay 0.75 5:top-right';
  assert.equal(placeFaceAtBeat(prior, 3, 'hide'), 'corner 1 3:hide 5:top-right');
  assert.equal(placeFaceAtBeat(prior, 2, ''), 'corner 1 2:corner 3:overlay 0.75 5:top-right');
  assert.equal(placeFaceAtBeat(prior, 1, ''), '3:overlay 0.75 5:top-right');
  assert.throws(() => placeFaceAtBeat('unknown', 1, 'full'), /unrecognised/);
});

test('character defaults cascade by field and auto tries full size before shrinking or hiding', () => {
  const settings = characterSettings([{ size: 132, corner: 'bottom-left', ringColor: 'var(--brand-ring)' },
    { size: 180, position: 'auto', minSize: 90, margin: 20, cornerOrder: ['top-right', 'top-left'], shape: 'square' }]);
  assert.equal(settings.ringColor, 'var(--brand-ring)');
  assert.equal(settings.size, 180);
  assert.equal(settings.position, 'auto');
  assert.equal(characterSettings([]).size, 220);
  assert.equal(characterSettings([{ position: 'auto' }, { corner: 'tl' }]).position, 'tl');
  const box = (left, top, right, bottom) => ({ left, top, right, bottom, what: 'a diagram' });
  assert.equal(chooseFace([], settings).at, 'tr');
  const left = chooseFace([box(1100, 0, 1280, 200)], settings);
  assert.equal(left.at, 'tl');
  assert.equal(chooseFace([], settings, left).at, 'tl');
  const narrow = chooseFace([box(140, 0, 1140, 200)], settings);
  assert.equal(narrow.size, 120);
  assert.equal(chooseFace([box(0, 0, 1280, 720)], settings).kind, 'hide');
  assert.equal(faceLayout('3:full', 1, 1, 'auto').kind, 'auto');
  assert.equal(faceLayout('auto 3:full', 3).kind, 'full');
  assert.equal(faceValue(faceLayout('bottom-left 132px')), 'bottom-left 132px');
  assert.equal(placeFaceAtBeat('auto 4:hide', 2, 'bottom-left 132px'), 'auto 2:bottom-left 132px 4:hide');
});

// ── the clips ───────────────────────────────────────────────────────────────
/** A 16-bit mono WAV of `secs` of silence at `rate`. */
function wav(secs, rate = 24000) {
  const data = Math.round(secs * rate) * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(data, 40);
  return b;
}

test('wavSeconds reads a WAV\'s length off its header, and nothing else', () => {
  assert.equal(wavSeconds(wav(1.5)), 1.5);
  assert.equal(wavSeconds(wav(2, 48000)), 2);
  assert.equal(wavSeconds(Buffer.from('not a wav at all')), null);
  assert.equal(wavSeconds(null), null);
});

test('a filmed beat is cut or held to its WAV, silent, at one frame rate', () => {
  const a = faceClipArgs({ input: 'take', out: 'slide-02-01.mp4', seconds: 3.2 });
  assert.ok(a.includes('-an'), 'the voice is the WAV\'s, never the camera\'s');
  assert.equal(a[a.indexOf('-t') + 1], '3.200');
  assert.match(a[a.indexOf('-vf') + 1], /fps=25,.*tpad=stop_mode=clone:stop_duration=3\.200/);
  assert.equal(a.at(-1), 'slide-02-01.mp4');
  // the beats are joined as they are: made alike, they need no re-encode
  const j = faceJoinArgs({ list: 'l.txt', out: 'slide-02.mp4' });
  assert.deepEqual(j.slice(j.indexOf('-i'), j.indexOf('-i') + 4), ['-i', 'l.txt', '-c', 'copy']);
});

test('with ffmpeg: a take comes out as long as its beat, and the beats join into the slide', { skip: !have('ffmpeg') || !have('ffprobe') }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'decklight-face-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const at = (f) => path.join(dir, f);
  // a take longer than the beat, at another frame rate, in the container Chrome films in
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30', '-t', '2.4', '-c:v', 'libvpx', '-f', 'webm', at('a.webm')]);
  // …and one shorter than its beat
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=30', '-t', '0.6', '-c:v', 'libvpx', '-f', 'webm', at('b.webm')]);
  const { writeFileSync } = await import('node:fs');
  writeFileSync(at('slide-01-01.wav'), wav(1.6));
  writeFileSync(at('slide-01-02.wav'), wav(1.2));
  await writeFaceClip({ bytes: readFileSync(at('a.webm')), out: at('slide-01-01.mp4'), wav: at('slide-01-01.wav') });
  await writeFaceClip({ bytes: readFileSync(at('b.webm')), out: at('slide-01-02.mp4'), wav: at('slide-01-02.wav') });
  await joinFaceClips({ parts: [at('slide-01-01.mp4'), at('slide-01-02.mp4')], out: at('slide-01.mp4') });
  const secs = (f) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', at(f)]).toString());
  // within a frame (1/25 s) of the WAV: cut, held, and summed
  assert.ok(Math.abs(secs('slide-01-01.mp4') - 1.6) <= 0.041, `cut: ${secs('slide-01-01.mp4')}`);
  assert.ok(Math.abs(secs('slide-01-02.mp4') - 1.2) <= 0.041, `held: ${secs('slide-01-02.mp4')}`);
  assert.ok(Math.abs(secs('slide-01.mp4') - 2.8) <= 0.081, `joined: ${secs('slide-01.mp4')}`);
  const streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', at('slide-01.mp4')]).toString().trim();
  assert.equal(streams, 'video', 'no sound in a face clip');
});

// ── the manifest ────────────────────────────────────────────────────────────
test('screen colours project to transparent, neutral pixels stay opaque', () => {
  const frame = Buffer.alloc(8 * 4);
  const left = [160,176,94,255], right = [78,130,60,255], skin = [210,170,120,255];
  [left,skin,skin,skin,skin,skin,skin,right].forEach((rgba,i) => frame.set(rgba,4*i));
  assert.equal(sampleFaceKey(frame, 8, 1), '#a0b05e');
  const { channel, low, high } = faceKeyParams('#a0b05e');
  assert.equal(channel, 1);
  const excess = ([r,g,b]) => g - Math.max(r,b);
  for (const pixel of [left,right]) assert.ok(excess(pixel) >= high);
  for (const pixel of [skin,[255,255,255],[135,135,135],[40,32,24]]) assert.ok(excess(pixel) <= low);
  const wall = Buffer.concat([Buffer.from(skin), frame, Buffer.from(skin)]);
  assert.equal(sampleFaceKey(wall, 10, 1), null);
  assert.equal(sampleFaceKey(wall, 10, 1, { left: 10, right: 10, top: 0, bottom: 0 }), '#a0b05e');
  frame.set(skin, 0);
  assert.equal(sampleFaceKey(frame, 8, 1), null);
  frame.set([100,140,156,255], 0);
  frame.set([40,80,151,255], 28);
  assert.equal(sampleFaceKey(frame, 8, 1), '#648c9c');
  frame[3] = 0;
  assert.equal(sampleFaceKey(frame, 8, 1), null, 'already transparent pixels cannot establish the screen colour');
  assert.equal(faceKeyParams('blue').channel, 2);
  for (const invalid of ['#ff0066', '#00ffff', '#bbbbbb', 'auto', null]) assert.equal(faceKeyParams(invalid), null);
});

test('narrate sets a track key, a retake preserves it, and off removes only the key', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'decklight-face-key-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const deck = path.join(dir, 'slides.html');
  const track = path.join(dir, 'me');
  mkdirSync(track);
  writeFileSync(deck, '<section>One</section>');
  const file = path.join(track, 'manifest.json');
  const original = { voice: null, slides: [{ face: true }] };
  writeFileSync(file, JSON.stringify(original));
  const change = (key) => narrateMain(['--dir', 'me', '--face-key', key, deck]);
  const read = () => JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(await change('green'), 0);
  assert.deepEqual(read(), { ...original, faceKey: 'green' });
  const retake = recorderManifest({ prev: read(), header: {}, texts: ['hello'], range: { from: 1, to: 1 }, recorded: { 1: {} } });
  assert.equal(retake.faceKey, 'green');
  assert.equal(await change('#cccccc'), 2);
  assert.equal(read().faceKey, 'green');
  assert.equal(await change('off'), 0);
  assert.deepEqual(read(), original);
});

test('the recorder\'s manifest says which slides were filmed', () => {
  const header = { engine: null, model: null, voice: null, style: null };
  const m = recorderManifest({ prev: null, header, texts: ['a', 'b'], range: { from: 1, to: 2 },
    recorded: { 1: { segments: [1, 2], face: true }, 2: { segments: [] } }, recorder: 'mic' });
  assert.equal(m.slides[0].face, true);
  assert.equal('face' in m.slides[1], false, 'an unfilmed slide says nothing, as it always has');
});

// ── the export ──────────────────────────────────────────────────────────────
const DECK = '<div class="decklight"><section data-face="full 1.4"><h1>a</h1></section>'
  + '<section><h1>b</h1></section><section class="x" data-face="hide 2:corner"><h1>c</h1></section></div>';

test('extractFaces reads each slide\'s own data-face, not one in its content', () => {
  const html = DECK.replace('<h1>b</h1>', '<p data-face="full">b</p>');
  assert.deepEqual(extractFaces(html), ['full 1.4', null, 'hide 2:corner']);
});

test('faceFor: a filmed slide\'s clip beside its audio, placed as the slide says for that beat', () => {
  const faces = extractFaces(DECK);
  const narration = { dir: '/n', slides: [{ face: true }, null, { face: true }] };
  const all = () => true;
  assert.deepEqual(faceFor({ slide: 1, audio: 'slide-01.wav' }, { narration, faces, exists: all }),
    { clip: path.join('/n', 'slide-01.mp4'), kind: 'full', zoom: 1.4 });
  // beat 1 of slide 3 is hidden: no face composed into that frame
  assert.equal(faceFor({ slide: 3, audio: 'slide-03-01.wav' }, { narration, faces, exists: all }), null);
  assert.deepEqual(faceFor({ slide: 3, audio: 'slide-03-02.wav' }, { narration, faces, exists: all }),
    { clip: path.join('/n', 'slide-03-02.mp4'), kind: 'corner', zoom: 1 });
  assert.equal(faceFor({ slide: 3, audio: 'slide-03-02.wav' }, { narration, faces, defaultCorner: 'tl', exists: all }).at, 'tl');
  assert.equal(faceFor({ slide: 3, audio: 'slide-03-02.wav' }, {
    narration, faces: [null, null, 'bottom-left'], defaultCorner: 'tl', exists: all,
  }).at, 'bl');
  // not filmed, silent, or the clip is gone: nothing
  assert.equal(faceFor({ slide: 2, audio: 'slide-02.wav' }, { narration, faces, exists: all }), null);
  assert.equal(faceFor({ slide: 1, audio: null }, { narration, faces, exists: all }), null);
  assert.equal(faceFor({ slide: 1, audio: 'slide-01.wav' }, { narration, faces, exists: () => false }), null);
  // a clip `decklight lipsync` rendered is not your face: only a filmed slide composes one
  assert.equal(faceFor({ slide: 1, audio: 'slide-01.wav' }, { narration: { dir: '/n', slides: [{}] }, faces, exists: all }), null);
});

test('segmentArgs: a face segment composes the clip; a plain one is as it was', () => {
  const base = { frame: 'f.png', audio: 'a.wav', duration: 3, pad: 0.4, fps: 30, out: 's.mp4' };
  const plain = segmentArgs(base);
  assert.ok(!plain.includes('-filter_complex'));
  assert.deepEqual(segmentArgs({ ...base, face: null, size: { w: 1280, h: 720 } }), plain, 'no face, no change');

  const corner = segmentArgs({ ...base, face: { clip: 'c.mp4', kind: 'corner', zoom: 1 }, size: { w: 1280, h: 720 } });
  const g = corner[corner.indexOf('-filter_complex') + 1];
  const { size: d, margin: m } = FACE_CORNER_PX;
  assert.match(g, new RegExp(`overlay=${1280 - d - m}:${720 - d - m}`), 'bottom right, where the deck puts it');
  assert.match(g, /geq=.*hypot/, 'cut round');
  const topLeft = segmentArgs({ ...base, face: { clip: 'c.mp4', kind: 'corner', zoom: 1, at: 'tl' }, size: { w: 1280, h: 720 } });
  assert.match(topLeft[topLeft.indexOf('-filter_complex') + 1], new RegExp(`overlay=${m}:${m}:`), 'the corner the slide names');
  assert.match(g, /\[1:a\]apad=pad_dur=0\.4\[a\]/);
  assert.deepEqual(corner.slice(corner.indexOf('-map'), corner.indexOf('-map') + 4), ['-map', '[v]', '-map', '[a]']);
  assert.equal(corner[corner.indexOf('-t') + 1], '3.000');

  const full = segmentArgs({ ...base, face: { clip: 'c.mp4', kind: 'full', zoom: 1.5 }, size: { w: 1280, h: 720 } });
  const gf = full[full.indexOf('-filter_complex') + 1];
  assert.match(gf, /scale=1920:1080,crop=1280:720:\(iw-1280\)\/2:\(ih-720\)\*0\.4/);
  assert.doesNotMatch(gf, /overlay/, 'the slide steps aside');
});

// ── the doors ───────────────────────────────────────────────────────────────
test('narrate --mic --camera opens the recorder with the camera on', () => {
  assert.equal(recordUrl(8788, '/talk.html', null, null, null, null, null, true), 'http://127.0.0.1:8788/talk.html?record&camera');
  assert.equal(recordUrl(8788, '/talk.html', null, null, null, null, null), 'http://127.0.0.1:8788/talk.html?record');
});

test('the export card\'s Face is on or off, and nothing else', () => {
  assert.equal(videoExportProblem({ face: 'on' }, '/x'), null);
  assert.equal(videoExportProblem({ face: 'off' }, '/x'), null);
  assert.match(videoExportProblem({ face: 'maybe' }, '/x'), /face must be on, off/);
});

test('the export card says who is on screen: a character is viseme or off, and nothing else', () => {
  assert.equal(videoExportProblem({ character: 'viseme' }, '/x'), null);
  assert.equal(videoExportProblem({ character: 'off' }, '/x'), null);
  assert.match(videoExportProblem({ character: 'video' }, '/x'), /character must be viseme, off/);
});
