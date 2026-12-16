// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * The lines of a dialogue that are saved with the deck (SPEC DIALOGUE): for
 * one line (a beat, or a turn of a beat in turns), the file that says it now.
 * First the joined track's, when it is in step with the deck; else the take
 * in its voice's own folder; else nothing, and the line is generated as it is
 * said, or waits for a recording.
 *
 * Read off manifests alone, with no hash of the audio and no file system, so
 * a deck opened with no edit server behind it (a static copy, a bundle) plays
 * its saved lines exactly as one opened with `decklight` does. The joined
 * track's builder (tools/dialogue-track.mjs) reads a recorded track with the
 * same two functions.
 */

import { performedBy, voiceStyle } from './voice-marks.mjs';

const nn = (n) => String(n).padStart(2, '0');

/**
 * A line's words, as two readers of the same notes agree on them. The deck in
 * the browser reads its notes off the DOM and a manifest was written from the
 * file, so the two differ in how a pause or a slowed stretch is spelled and in
 * white space, never in the words: those are left out before comparing.
 */
const MARKS = /⟨[^⟩]*⟩|\[\/?(?:slow|pause|click)\]/gi;
export const lineWords = (s) => String(s ?? '').replace(MARKS, ' ').replace(/\s+/g, ' ').trim();
const sameWords = (a, b) => lineWords(a) === lineWords(b);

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
 * Where turn t of beat k of slide n of a recorded track is: `{ file }` from
 * its manifest's `turns` (`slide-NN-KK-tT.wav`), or null with no take of it.
 */
export function recordedTurn(manifest, n, k, t) {
  const entry = manifest?.slides?.[n - 1];
  const want = new RegExp(`^slide-${nn(n)}-${nn(k)}-t${t}\\.\\w+$`);
  const hit = (entry?.turns ?? []).find((x) => want.test(x?.file ?? ''));
  return hit ? { file: hit.file, words: hit.words ?? null } : null;
}

/** What an AI voice of the deck is asked for: its engine, voice and style. */
export const aiSource = (entry) => ({
  engine: entry.engine, voice: entry.voice ?? entry.voiceId, ...(entry.voiceId ? { voiceId: entry.voiceId } : {}),
  ...(entry.model ? { model: entry.model } : {}), style: voiceStyle(entry),
});

const dirKey = (dir) => String(dir ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');

/** Is `source`, as a joined track recorded it, still who performs the voice `entry`? */
function sameSource(source, entry) {
  if (!source || !entry) return false;
  const how = performedBy(entry);
  if (how === 'recorded') return !!source.dir && dirKey(source.dir) === dirKey(entry.dir);
  if (how !== 'ai' || source.dir) return false;
  const now = aiSource(entry);
  return ['engine', 'voice', 'voiceId', 'model', 'style'].every((f) => (source[f] ?? '') === (now[f] ?? ''));
}

/**
 * The joined track's files for one beat, when what it holds is in step with
 * the deck: the same words, written for the same voice, performed by the same
 * performer. `beat` is `{ n, k, count, text, voice, parts }`: slide n, beat k
 * of `count` (both counted over the beats that have words), its words, the
 * voice it is written for, and who says it: one `{ said, entry }`, or one per
 * turn of a beat in turns. Returns one file name per part, or null.
 */
export function joinedBeat(manifest, { n, k, count, text, voice, parts }) {
  const entry = manifest?.slides?.[n - 1];
  const rec = entry?.voices?.[k - 1];
  if (!entry || !rec || rec.missing || !parts?.length) return null;
  if (!sameWords(entry.beats?.[k - 1], text) || rec.voice !== voice) return null;
  if (parts.length > 1) {
    const from = rec.source?.turns;
    if (from?.length !== parts.length || rec.turns?.length !== parts.length) return null;
    const ok = parts.every((p, i) => from[i].said === p.said && sameSource(from[i], p.entry) && rec.turns[i].file);
    return ok ? rec.turns.map((t) => t.file) : null;
  }
  if (rec.source?.turns || rec.said !== parts[0].said || !sameSource(rec.source, parts[0].entry)) return null;
  const file = count > 1 ? entry.segments?.[k - 1]?.file ?? `slide-${nn(n)}-${nn(k)}.wav` : entry.file;
  return file ? [file] : null;
}

/**
 * The take of one line in its voice's own folder (`manifest` is that
 * folder's), when it reads the words the notes have now: its file name, or
 * null. `turn` (1-based) is the line's turn in a beat in turns. A track that
 * kept no script is taken at its word.
 */
export function ownTake(manifest, { n, k, count, text, turn = null }) {
  const at = turn ? recordedTurn(manifest, n, k, turn) : recordedBeat(manifest, n, k, count);
  if (!at) return null;
  return at.words == null || sameWords(at.words, text) ? at.file : null;
}
