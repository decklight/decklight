// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * The joined track of a dialogue (DIALOGUE): one ordinary track folder,
 * `voices/dialogue` (`voices-<lang>/dialogue` in a translation), in which
 * every beat is its own voice's audio, so everything downstream (playback,
 * captions, video, bundle, publish, renumbering) reads a deck in several
 * voices as a single track.
 *
 * Each beat file is copied from the recorded track of the voice that says it,
 * or synthesized with its AI voice through the shared clip cache (the key is
 * the text and the engine's voice, never a voice id of the deck, so two decks
 * share clips). A slide file is its beats joined with DIALOGUE_GAP seconds
 * between them. The manifest says `"recorder": "dialogue"` and keeps, per
 * slide, the beats' words (`beats`, as your own voice's track keeps them) and
 * per beat who it is written for, who says it, and from what (`voices`), so a
 * rebuild redoes only the beats whose words, voice or source moved, and
 * `narrate --check` can say which and why.
 *
 * A deck with no `narration.voices` never reaches this module.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync, copyFileSync } from 'node:fs';
import { join, extname, dirname, resolve } from 'node:path';
import { readNotes, cleanNotes, isHiddenSection, sectionBodies } from './deck-html.mjs';
import { slideNotes, slideTexts, manifestHash, markerPauses } from './narration-manifest.mjs';
import { readWav, joinWav } from './narration-synth.mjs';
import { writeFileAtomic } from './atomic-write.mjs';
import { run as runBounded, CODEC_MS } from './exec.mjs';
import { CLICK_MARK, hasWords, writtenMarks } from '../shared/sentences.mjs';
import { notesVoices, performedBy, voiceStyle } from '../shared/voice-marks.mjs';
import { deckFamily, tracksRoot } from './deck-family.mjs';

/** Seconds between two beats in a slide file: the gap the browser's recorder already leaves. */
export const DIALOGUE_GAP = 0.35;

/** What a joined track's manifest says it is. */
export const DIALOGUE_RECORDER = 'dialogue';

/** Is this manifest a dialogue's joined track? */
export const isDialogueTrack = (manifest) => manifest?.recorder === DIALOGUE_RECORDER;

/** The joined track's folder, relative to the deck: beside the deck's other recordings. */
export const dialogueDir = (deckPath) => `${tracksRoot(deckFamily(deckPath))}/dialogue`;

const nn = (n) => String(n).padStart(2, '0');
const sha16 = (data) => createHash('sha256').update(data).digest('hex').slice(0, 16);

/**
 * Each slide's beats with the voice each is written for: `{ text, voice,
 * voices }` per beat that has words, in file order, so beat k is
 * `slide-NN-KK` (or `slide-NN` alone when the slide has one beat). [] for a
 * slide with nothing to say. `fallback` is the default voice's id, which
 * says what no mark claims. Index i is slide i+1.
 *
 * The words come from the same reader the synthesis core voices
 * (`cleanNotes`, ⟨PAUSE⟩ kept), the voice from the shared reader; both cut
 * the notes at the same ⟨CLICK⟩, so the two lists line up part for part.
 */
export function dialogueBeats(html, fallback) {
  return slideNotes(html).map((raw) => {
    if (!raw) return [];
    const parts = readNotes(raw).split(CLICK_MARK);
    const who = notesVoices(raw, { fallback });
    const out = [];
    parts.forEach((part, j) => {
      const text = cleanNotes(part, { marks: true });
      if (!hasWords(text)) return;
      const v = who[j] ?? { voice: fallback, voices: [fallback] };
      out.push({ text, voice: v.voice ?? fallback, voices: v.voices.length ? v.voices : [v.voice ?? fallback] });
    });
    return out;
  });
}

/** The file of beat k (1-based) of slide n, in a slide of `count` beats. */
const beatFile = (n, k, count, ext = 'wav') => (count > 1 ? `slide-${nn(n)}-${nn(k)}.${ext}` : `slide-${nn(n)}.${ext}`);

/**
 * Where beat k of slide n of a recorded track is, read off that track's
 * manifest: `{ file, words }`, or null when it holds no take of that beat.
 * Matched by FILE NUMBER, not by position in `segments`, and in whatever
 * format the track was saved in. `words` is the beat as it was read, when the
 * track kept the script (your own voice, #850).
 */
export function recordedBeat(manifest, n, k, count) {
  const entry = manifest?.slides?.[n - 1];
  if (!entry?.file) return null;
  const words = Array.isArray(entry.beats) ? entry.beats[k - 1] ?? null : null;
  if (count === 1) {
    // a slide of one beat is its slide file, or its only segment
    if (entry.segments?.length > 1) return null;
    return { file: entry.file, words };
  }
  const want = new RegExp(`^slide-${nn(n)}-${nn(k)}\\.\\w+$`);
  const seg = (entry.segments ?? []).find((s) => want.test(s?.file ?? ''));
  return seg ? { file: seg.file, words } : null;
}

/**
 * Who says one beat and from what, before anything is built: `{ said, source }`
 * where `source` is `{ dir, file, take }` for a recording (take: a hash of the
 * audio, so a new take of the same words is a new source) or `{ engine,
 * voice, voiceId?, model?, style }` for an AI voice; null source when nobody
 * can say it. A voice with no performer, or a recorded voice with no take of
 * this beat, is read by the default voice (voices[0]).
 */
export function beatSource({ beat, n, k, count, voices, deckDir, readTrackAt }) {
  const byId = new Map(voices.map((v) => [v.id, v]));
  const tryVoice = (entry) => {
    const how = performedBy(entry);
    if (how === 'ai') {
      return {
        said: entry.id,
        source: {
          engine: entry.engine, voice: entry.voice ?? entry.voiceId, ...(entry.voiceId ? { voiceId: entry.voiceId } : {}),
          ...(entry.model ? { model: entry.model } : {}), style: voiceStyle(entry),
        },
      };
    }
    if (how === 'recorded') {
      const abs = resolve(deckDir, entry.dir);
      const at = recordedBeat(readTrackAt(abs), n, k, count);
      if (!at || !existsSync(join(abs, at.file))) return null;
      return {
        said: entry.id,
        source: { dir: entry.dir, file: at.file, take: sha16(readFileSync(join(abs, at.file))) },
        words: at.words,
      };
    }
    return null;
  };
  const own = byId.get(beat.voice);
  return (own && tryVoice(own)) || tryVoice(voices[0]) || { said: null, source: null };
}

/** The key one beat is built under: its words, who says it, and from what. */
export const beatKey = (text, said, source) => sha16(JSON.stringify([text, said, source]));

/** The fields a joined track's slide hash is taken under: none of an engine's. */
const HEADER = {};

/**
 * The slide hash a joined track's entry carries: over its words alone, so
 * every reader that asks "is this folder still the deck's notes?"
 * (`staleSlides`, video, the track list) reads it as any other track. A voice
 * moved is the joined track's own question (`dialogueDrift`).
 */
export const dialogueSlideHash = (text) => manifestHash(HEADER, text);

/**
 * How a joined track differs from the deck now, beat by beat: `{ slide, beat,
 * why, ... }` for each beat out of step, where why is
 *   'missing'  nobody's audio is there (a recorded voice with no take, and a
 *              default voice that cannot read it either)
 *   'text'     the words changed since it was built
 *   'voice'    the words did not, the voice they are written for did (was → now)
 *   'source'   who performs that voice changed, or its take was recorded again
 *   'take'     the recording it is copied from reads other words than the notes
 * `voices` is `deckVoices(config.narration)`; `range` (1-based) limits it.
 * Each also says `said` (who performs it now), `source`, and `mixed` (the
 * voices of a beat that two voices speak in, else null).
 */
export function dialogueDrift({ manifest, html, voices, deckDir, readTrackAt, range = null }) {
  const beats = dialogueBeats(html, voices[0].id);
  const texts = slideTexts(html);
  const out = [];
  beats.forEach((list, i) => {
    const n = i + 1;
    if (range && (n < range.from || n > range.to)) return;
    const entry = manifest?.slides?.[i] ?? null;
    list.forEach((beat, j) => {
      const k = j + 1;
      const { said, source, words } = beatSource({ beat, n, k, count: list.length, voices, deckDir, readTrackAt });
      const at = entry?.voices?.[j];
      const base = { slide: n, beat: k, count: list.length, voice: beat.voice, said, source, mixed: beat.voices.length > 1 ? beat.voices : null };
      if (!source) { out.push({ ...base, why: 'missing' }); return; }
      // a recording that reads other words than the notes now: only the
      // microphone fixes it, whatever the joined track holds
      if (source.dir && words != null && words !== beat.text) { out.push({ ...base, why: 'take' }); return; }
      if (!entry || !at || at.missing) { out.push({ ...base, why: 'missing' }); return; }
      if (entry.beats?.[j] !== beat.text) { out.push({ ...base, why: 'text' }); return; }
      if (at.voice !== beat.voice) { out.push({ ...base, why: 'voice', was: at.voice, now: beat.voice }); return; }
      if (at.key !== beatKey(beat.text, said, source)) out.push({ ...base, why: 'source', was: at.said, now: said });
    });
    // a slide whose file says other words than the notes, beats aside: a
    // ⟨CLICK⟩ moved without any beat's words changing
    if (entry && list.length && entry.hash !== dialogueSlideHash(texts[i]) && !out.some((d) => d.slide === n)) {
      out.push({ slide: n, beat: 0, count: list.length, why: 'text' });
    }
  });
  return out;
}

/** Decode or resample audio into WAV of a given format, through ffmpeg. */
function toWav(audio, ext, { run, dir, rate = null, channels = null }) {
  const src = join(dir, `.dialogue-in.${ext}`);
  const dst = join(dir, '.dialogue-out.wav');
  writeFileSync(src, audio);
  try {
    run('ffmpeg', ['-y', '-i', src, ...(rate ? ['-ar', String(rate)] : []), ...(channels ? ['-ac', String(channels)] : []),
      '-c:a', 'pcm_s16le', dst], { stdio: 'ignore', timeout: CODEC_MS, why: 'the decoder is stuck on this beat — retry' });
    return readFileSync(dst);
  } finally { rmSync(src, { force: true }); rmSync(dst, { force: true }); }
}

/**
 * Beats joined into one slide file, DIALOGUE_GAP between them. Two voices
 * rarely share a sample format (a microphone at 48 kHz, an engine at 24), so
 * beats unlike the first are resampled to it with ffmpeg; without ffmpeg
 * that is a refusal that says so, never a file of mismatched samples.
 */
export function joinBeats(wavs, { run, dir, haveFfmpeg }) {
  const joined = joinWav(wavs, wavs.map((_, j) => (j < wavs.length - 1 ? DIALOGUE_GAP : 0)));
  if (joined) return joined;
  if (!haveFfmpeg) throw new Error('the voices of a slide are recorded at different sample rates; joining them needs ffmpeg (brew install ffmpeg)');
  const f = readWav(wavs[0]);
  const same = wavs.map((w) => toWav(w, 'wav', { run, dir, rate: f.rate, channels: f.channels }));
  const out = joinWav(same, same.map((_, j) => (j < same.length - 1 ? DIALOGUE_GAP : 0)));
  if (!out) throw new Error('the beats of a slide could not be brought to one sample format');
  return out;
}

/**
 * Build (or refresh) the joined track.
 *
 *   html, deckPath   the deck as it is now
 *   voices           deckVoices(config.narration): non-empty
 *   dir              the joined track's folder, absolute
 *   range            { from, to }, 1-based: outside it every entry stands
 *   only             a voice id: only beats said by it are rebuilt; the rest stand
 *   voicerFor        (sourceOfAnAiVoice) → { voiceText, synthExt } (createVoicer, one per voice), async
 *   haveFfmpeg       whether ffmpeg is on this machine
 *   force            rebuild every beat in range
 *
 * Returns `{ manifest, built, kept, missing: [{ slide, beat, voice }] }`. The
 * manifest is written after every slide, so an interrupted build resumes.
 */
export async function buildDialogueTrack({
  html, deckPath, voices, dir, range = null, only = null, voicerFor, haveFfmpeg = true,
  run = runBounded, log = console.log, force = false, readTrackAt = readTrackFile,
}) {
  if (!voices?.length) throw new Error('this deck lists no voices (narration.voices): it has no joined track');
  const deckDir = dirname(resolve(deckPath));
  const beats = dialogueBeats(html, voices[0].id);
  const holds = markerPauses(html);
  const texts = slideTexts(html);
  const hidden = sectionBodies(html).map(isHiddenSection);
  const prev = readTrackAt(dir);
  const prior = isDialogueTrack(prev) ? prev : null;
  if (prev && !prior && prev.slides?.some(Boolean)) {
    throw new Error(`${dir} holds a track of one voice; a dialogue's joined track needs a folder of its own`);
  }
  const span = range ?? { from: 1, to: beats.length };
  mkdirSync(dir, { recursive: true });

  const entries = beats.map((_, i) => prior?.slides?.[i] ?? null);
  // the filmed face's settings come with its clips: from the track of the
  // voice whose presence is the camera, else the first recorded voice that has them
  const faceFrom = [...voices.filter((v) => v.dir && v.onScreen === 'camera'), ...voices.filter((v) => v.dir)]
    .map((v) => readTrackAt(resolve(deckDir, v.dir))).find((m) => m && (m.faceKey || m.faceZoom != null || m.faceCrop || m.faceSpill != null));
  const faceSettings = faceFrom ? Object.fromEntries(['faceKey', 'faceZoom', 'faceCrop', 'faceSpill']
    .filter((k) => faceFrom[k] != null).map((k) => [k, faceFrom[k]])) : {};
  const manifestOf = () => ({
    recorder: DIALOGUE_RECORDER, gap: DIALOGUE_GAP, ...faceSettings,
    // who performed each voice when it was built: what --check and the panel name
    voices: Object.fromEntries(voices.map((v) => [v.id, { name: v.name, ...(v.dir ? { dir: v.dir } : {}),
      ...(v.engine ? { engine: v.engine, voice: v.voice ?? v.voiceId } : {}) }])),
    slides: entries.slice(0, beats.length),
  });
  const save = () => writeFileAtomic(join(dir, 'manifest.json'), JSON.stringify(manifestOf(), null, 1));

  let built = 0;
  let kept = 0;
  const missing = [];
  for (let i = 0; i < beats.length; i++) {
    const n = i + 1;
    if (n < span.from || n > span.to) continue;
    const list = beats[i];
    if (hidden[i] || !list.length) {
      // nothing to say: no files, and the numbering stays
      if (entries[i]) for (const f of filesOf(entries[i])) rmSync(join(dir, f), { force: true });
      entries[i] = null;
      continue;
    }
    const was = prior?.slides?.[i] ?? null;
    const sameShape = was?.voices?.length === list.length;
    const records = [];
    const wavs = [];
    let changed = !sameShape;
    for (let j = 0; j < list.length; j++) {
      const k = j + 1;
      const beat = list[j];
      const file = beatFile(n, k, list.length);
      const { said, source } = beatSource({ beat, n, k, count: list.length, voices, deckDir, readTrackAt });
      const key = source ? beatKey(beat.text, said, source) : null;
      const before = sameShape ? was.voices[j] : null;
      const onDisk = existsSync(join(dir, file));
      // --only: another voice's beat stands as it was built, whatever moved
      const notMine = only && said !== only && (before?.said ?? said) !== only;
      if (notMine && before && onDisk && !before.missing) {
        records.push(before);
        wavs.push(readFileSync(join(dir, file)));
        continue;
      }
      if (!force && before && !before.missing && before.key === key && onDisk && before.voice === beat.voice) {
        records.push(before);
        wavs.push(readFileSync(join(dir, file)));
        kept++;
        continue;
      }
      changed = true;
      if (!source || notMine) {
        rmSync(join(dir, file), { force: true });
        rmSync(join(dir, file.replace(/\.wav$/, '.visemes.json')), { force: true });
        records.push({ voice: beat.voice, said, missing: true });
        missing.push({ slide: n, beat: k, voice: beat.voice });
        wavs.push(null);
        continue;
      }
      let wav;
      let filmed = false;
      if (source.dir) {
        const abs = resolve(deckDir, source.dir);
        const audio = readFileSync(join(abs, source.file));
        const ext = extname(source.file).slice(1).toLowerCase();
        if (ext === 'wav') wav = audio;
        else if (haveFfmpeg) wav = toWav(audio, ext, { run, dir });
        else throw new Error(`${source.dir}/${source.file} is ${ext}; copying it into the joined track needs ffmpeg (brew install ffmpeg)`);
        // its lip-sync travels with it: cut from this very audio
        const sidecar = join(abs, source.file.replace(/\.\w+$/, '.visemes.json'));
        const to = join(dir, file.replace(/\.wav$/, '.visemes.json'));
        if (ext === 'wav' && existsSync(sidecar)) copyFileSync(sidecar, to);
        else rmSync(to, { force: true });
        // …and the face filmed with it (FACE_LAYOUT): the beat's own clip,
        // which a voice whose presence is the camera shows on this beat
        const clip = join(abs, source.file.replace(/\.\w+$/, '.mp4'));
        const clipTo = join(dir, file.replace(/\.wav$/, '.mp4'));
        filmed = existsSync(clip);
        if (filmed) copyFileSync(clip, clipTo);
        else rmSync(clipTo, { force: true });
      } else {
        const voicer = await voicerFor(source);
        const out = await voicer.voiceText(beat.text, holds[i], `slide ${n} beat ${k}`);
        wav = out.ext === 'wav' ? out.wav
          : haveFfmpeg ? toWav(out.wav, out.ext, { run, dir })
            : (() => { throw new Error(`${source.engine} speaks ${out.ext}; the joined track is WAV, which needs ffmpeg (brew install ffmpeg)`); })();
        rmSync(join(dir, file.replace(/\.wav$/, '.visemes.json')), { force: true });
        rmSync(join(dir, file.replace(/\.wav$/, '.mp4')), { force: true });
      }
      writeFileSync(join(dir, file), wav);
      writeFileSync(join(dir, file.replace(/\.wav$/, '.txt')), writtenMarks(beat.text));
      records.push({ voice: beat.voice, said, source, key, ...(filmed ? { face: true } : {}) });
      wavs.push(wav);
      built++;
      log(`  slide ${nn(n)} beat ${k}: ${said}${said !== beat.voice ? ` (for ${beat.voice})` : ''} → ${file}`);
    }
    // the slide's words as every reader of a track reads them (a [pause]
    // between beats included), so the slide hash is theirs
    const text = texts[i];
    const slideFile = `slide-${nn(n)}.wav`;
    const entry = { file: slideFile, hash: dialogueSlideHash(text), beats: list.map((b) => b.text), voices: records };
    if (list.length > 1) entry.segments = list.map((_, j) => ({ file: beatFile(n, j + 1, list.length) }));
    // a slide in several beats is its beats joined; one with a beat missing
    // has no slide file, rather than one that skips a line
    if (list.length > 1 && (changed || !existsSync(join(dir, slideFile)))) {
      rmSync(join(dir, `slide-${nn(n)}.visemes.json`), { force: true });
      if (wavs.every(Boolean)) {
        writeFileSync(join(dir, slideFile), joinBeats(wavs, { run, dir, haveFfmpeg }));
        writeFileSync(join(dir, `slide-${nn(n)}.txt`), writtenMarks(text));
      } else rmSync(join(dir, slideFile), { force: true });
    }
    if (!wavs.every(Boolean)) entry.incomplete = true;
    // a slide with a filmed beat is a filmed slide, which the deck and the
    // video look for its beat clips on; no slide clip is made, since the
    // other voices' beats have no face to join
    if (records.some((r) => r.face)) entry.face = true;
    // beats a slide no longer has: a beat file past the end is not this slide
    for (const f of filesOf(was ?? {})) if (!filesOf(entry).includes(f)) rmSync(join(dir, f), { force: true });
    entries[i] = entry;
    save();
  }
  // slides the deck no longer has
  for (let i = beats.length; i < (prior?.slides?.length ?? 0); i++) {
    for (const f of filesOf(prior.slides[i] ?? {})) rmSync(join(dir, f), { force: true });
  }
  save();
  return { manifest: manifestOf(), built, kept, missing };
}

/** The audio files a joined track's entry names. */
const filesOf = (entry) => [entry?.file, ...(entry?.segments ?? []).map((s) => s.file)].filter(Boolean)
  .flatMap((f) => [f, f.replace(/\.wav$/, '.mp4')]);

/** A track's manifest, or null. */
export function readTrackFile(dir) {
  try {
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    return m && Array.isArray(m.slides) ? m : null;
  } catch { return null; }
}
