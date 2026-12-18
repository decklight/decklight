// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Who says a beat (SPEC DIALOGUE). A notes paragraph names its voice,
// `<p data-voice="batchy">`, and a person typing notes writes `@batchy:` at
// the start of the paragraph. One reading of both, for the runtime, the edit
// server and the tools.
//
// The mark is never part of the notes' TEXT. Every reader that flattens notes
// to words (`notesPlain`, `readNotes`, `cleanNotes`) drops attributes, as it
// always did, so what is spoken, captioned and hashed does not know a mark is
// there, and a deck without marks reads exactly as before. The voices are read
// beside the text, by `notesVoices`. Only the text a person EDITS carries the
// typed form, and only between `draftVoices` (reading) and `typedVoice`
// (writing back).

import { notesMarks, hasWords, CLICK_MARK } from './sentences.mjs';
import { TONES } from './tone-cue.mjs';

/** A voice id: a lowercase word, the same in every language of the deck. */
const ID = '[a-z][a-z0-9-]*';
export const isVoiceId = (id) => new RegExp(`^${ID}$`).test(String(id ?? ''));

// an element that names a voice, in notes markup
const MARKED = /<[a-z][a-z0-9]*\b[^>]*?\sdata-voice\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi;

// How a mark travels through text between the markup and a paragraph's first
// characters: never written to a deck, never shown.
const SENTINEL = new RegExp(`⟨VOICE (${ID})⟩`, 'g');
const LEADING_SENTINEL = new RegExp(`^⟨VOICE (${ID})⟩\\s*`);
export const voiceSentinel = (id) => (isVoiceId(id) ? `⟨VOICE ${id}⟩` : '');

/** Notes markup with the sentinel of its voice after each element that names one. */
export const voiceTags = (html) => String(html ?? '')
  .replace(MARKED, (m, a, b) => m + voiceSentinel(a ?? b));

/** The `data-voice` values in notes markup that are not voice ids, as written. */
export const badVoiceIds = (html) => [...String(html ?? '').matchAll(MARKED)]
  .map((m) => m[1] ?? m[2]).filter((id) => !isVoiceId(id));

const TYPED = new RegExp(`^@(${ID}):[ \\t]*`);
const ESCAPED = new RegExp(`^\\\\(@${ID}:)`);

/**
 * A paragraph as typed: `@batchy: words` is batchy's, `\@batchy: words` is the
 * words `@batchy: words`, and anything else is itself with no voice named.
 */
export function typedVoice(paragraph) {
  const p = String(paragraph ?? '');
  const mark = TYPED.exec(p);
  if (mark) return { voice: mark[1], text: p.slice(mark[0].length) };
  return { voice: null, text: p.replace(ESCAPED, '$1') };
}

/**
 * Editable text with the sentinels in it (`notesPlain(..., { voices: true })`,
 * or `voiceTags` then a flattening), as a person types it: each mark `@id: `
 * at the start of its paragraph, and a paragraph that only LOOKS marked
 * escaped, so that saving it back names no voice the deck did not have.
 * Paragraphs are a blank line apart, as in the notes editor.
 */
export const draftVoices = (text) => String(text ?? '')
  .replace(SENTINEL, '\n\n$&')
  .split(/\n[ \t]*\n/)
  .map((p) => {
    const t = p.trim();
    const mark = LEADING_SENTINEL.exec(t);
    if (mark) return `@${mark[1]}: ${t.slice(mark[0].length)}`.trim();
    return TYPED.test(t) ? `\\${t}` : p;
  })
  .join('\n\n');

/** The voices a typed text names, one per paragraph that starts `@voice:`, in order. */
export const typedMarks = (text) => String(text ?? '').split(/\n[ \t]*\n/)
  .map((p) => typedVoice(p.trim()).voice).filter(Boolean);

// a marker's angle brackets written as entities, as `markBrackets` reads them (tools/deck-html.mjs)
const brackets = (s) => String(s ?? '')
  .replace(/&(?:#10216|#x27e8|lang);/gi, '⟨')
  .replace(/&(?:#10217|#x27e9|rang);/gi, '⟩');

/**
 * The turns of each beat (SPEC DIALOGUE): one list per ⟨CLICK⟩ segment, empties
 * kept, of `{ voice, text }` in order, where a mark inside a beat starts a
 * turn. `text` is the notes text with voice sentinels in it, as `voiceTags`
 * leaves markup or `notesPlain(…, { voices: true })` flattens it, with the
 * sentinel taken out and nothing else changed: each reader cleans it as it
 * cleans a beat. A turn has words; a wordless chunk (a `[pause]`) goes with
 * the turn around it. A mark holds until the next one, as in `notesVoices`.
 */
export function segmentTurns(text, { fallback = null } = {}) {
  let current = fallback;
  return String(text ?? '').split(CLICK_MARK).map((part) => {
    const turns = [];
    let lead = '';
    const add = (chunk) => {
      const last = turns[turns.length - 1];
      if (!hasWords(chunk.replace(/<[^>]+>/g, ' '))) {
        if (last) last.text += chunk; else lead += chunk;
        return;
      }
      if (last && last.voice === current) last.text += chunk;
      else { turns.push({ voice: current, text: lead + chunk }); lead = ''; }
    };
    let at = 0;
    for (const m of part.matchAll(SENTINEL)) {
      add(part.slice(at, m.index));
      current = m[1];
      at = m.index + m[0].length;
    }
    add(part.slice(at));
    return turns;
  });
}

/**
 * Who says each ⟨CLICK⟩ segment of a slide's notes markup: one entry per ⟨CLICK⟩ segment,
 * empties kept, so entry k is build step k (the runtime's rule, `notesSegsOf`).
 *
 * A mark holds until the next one, across beats, to the end of the slide; a
 * slide starts on `fallback`, the deck's default voice (null when the caller
 * has none to name). `voice` is who says the beat's first words, and `voices`
 * everyone who says words in it, in order: more than one is a beat in two
 * voices, which only turns can say.
 */
export function notesVoices(html, { fallback = null } = {}) {
  let current = fallback;
  return notesMarks(voiceTags(brackets(html))).split(CLICK_MARK).map((part) => {
    const voices = [];
    const start = current;
    let at = 0;
    const says = (chunk) => {
      if (hasWords(chunk.replace(/<[^>]+>/g, ' ')) && voices[voices.length - 1] !== current) voices.push(current);
    };
    for (const m of part.matchAll(SENTINEL)) {
      says(part.slice(at, m.index));
      current = m[1];
      at = m.index + m[0].length;
    }
    says(part.slice(at));
    return { voice: voices.length ? voices[0] : start, voices };
  });
}

// ── the voices of the deck ──────────────────────────────────────────────────

/** What a voice can be performed by, as a saved AI voice's identity (PRESENTING_VOICE). */
const AI_FIELDS = ['engine', 'voice', 'voiceId', 'model', 'style'];

/**
 * The deck's `narration.voices`, read: one entry per voice, in config order,
 * so the first is the default voice. Null when the deck has none, which is
 * every deck that predates voices and must stay exactly as it was.
 *
 * Each entry is `{ id, name, dir, engine, voice, voiceId, model, style,
 * onScreen }`: `name` is the id when the deck gives none, and a field the deck
 * does not set is absent. An entry whose id is not a voice id, or that is not
 * an object, is left out here and reported by `voicesConfigProblems`.
 */
export function deckVoices(narration) {
  const raw = narration?.voices;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = [];
  for (const [id, v] of Object.entries(raw)) {
    if (!isVoiceId(id) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    const entry = { id, name: typeof v.name === 'string' && v.name.trim() ? v.name.trim() : id };
    if (typeof v.dir === 'string' && v.dir.trim()) entry.dir = v.dir.trim();
    for (const k of AI_FIELDS) if (typeof v[k] === 'string' && v[k].trim()) entry[k] = v[k].trim();
    if (v.onScreen != null) entry.onScreen = v.onScreen;
    out.push(entry);
  }
  return out.length ? out : null;
}

/** A recording folder and an AI performer may coexist. */
export const hasAi = (entry) => !!(entry?.engine && (entry.voice || entry.voiceId));

/** Who performs a voice: `recorded` (a track of its own), `ai` (an engine's voice), or null for nobody. */
export const performedBy = (entry) => (entry?.dir ? 'recorded' : hasAi(entry) ? 'ai' : null);

/**
 * The voice that says each beat of a slide, as the deck can perform it: the
 * beat's own voice when the deck lists it, else the default voice (SPEC
 * DIALOGUE: a voice with no performer is read by the default voice). One entry
 * per ⟨CLICK⟩ segment, as `notesVoices`: `{ id, said, entry }`, where `id` is
 * the voice written in the notes, `said` the voice that performs it and
 * `entry` that voice's config. Null for a deck with no voices.
 */
export function beatPerformers(html, voices) {
  if (!voices?.length) return null;
  return notesVoices(html, { fallback: voices[0].id }).map(({ voice }) => performerOf(voices, voice));
}

/**
 * The speaker label of voice `id` (DIALOGUE, `"labels": true`): its name in
 * the deck's voices, else the id as written. What goes before its words,
 * `Batchy: …`, in captions, subtitles and the transcript.
 */
export const voiceLabel = (voices, id) => (voices?.find((v) => v.id === id)?.name ?? id ?? '');

/** Whether a deck's narration config asks for speaker labels: only `true`, and only with voices. */
export const wantsLabels = (narration) => narration?.labels === true && !!deckVoices(narration);

/** The voice of the deck that performs voice `id`: `{ id, said, entry }`, as `beatPerformers`. */
export function performerOf(voices, id) {
  const own = voices.find((v) => v.id === id);
  const entry = own && performedBy(own) ? own : voices[0];
  return { id, said: entry.id, entry };
}

/**
 * When the speaker changes in a file of a joined track (DIALOGUE): `[{ at,
 * said }]`, seconds into the file, for beat file `segment` (1-based) of a
 * slide's manifest `entry`, or for the whole slide's file with no segment.
 * A beat in turns changes at each turn; a whole slide at each beat, as far as
 * the beats' lengths (`dur`) are written, and `gap` apart.
 */
export function trackCues(entry, segment = null, gap = 0.35, details = false) {
  const beats = entry?.voices ?? [];
  const out = [];
  let t = 0;
  for (const [j, b] of (segment ? [beats[segment - 1]] : beats).entries()) {
    if (!b) break;
    const k = segment || j + 1;
    const lines = b.turns?.length ? b.turns : [b];
    for (const [i, line] of lines.entries()) {
      const cue = { at: Math.round((t + (line.at ?? 0)) * 1000) / 1000, said: line.said ?? null };
      if (details) Object.assign(cue, { beat: k, turn: lines.length > 1 ? i + 1 : null, face: line.face,
        file: line.file ?? entry.segments?.[k - 1]?.file ?? entry.file });
      out.push(cue);
    }
    if (!(b.dur > 0)) break;
    t += b.dur + gap;
  }
  return out;
}

/**
 * Who is on screen for a beat said by voice `said` (DIALOGUE): the voice's
 * own presence when any voice of the deck sets one (`onScreen`), else the
 * deck's own character, which is the default voice's and listens while
 * another voice speaks. Returns
 *   { kind: 'camera' }                  the face filmed with its recording
 *   { kind: 'character', art }          its character (`art`: the svg ref, or null for the deck's)
 *   { kind: 'nobody' }                  no one
 *   { kind: 'deck', listening }         the deck as it is (a deck with no presence per voice)
 * and null for a deck with no voices, which is shown exactly as before.
 */
export function beatPresence(voices, said, filmed = false) {
  if (!voices?.length) return null;
  if (filmed) return { kind: 'camera' };
  if (!voices.some((v) => v.onScreen != null)) return { kind: 'deck', listening: said != null && said !== voices[0].id };
  const on = voices.find((v) => v.id === said)?.onScreen;
  if (on === 'camera') return { kind: 'camera' };
  if (on && typeof on === 'object') return { kind: 'character', art: typeof on.svg === 'string' ? on.svg : null };
  return { kind: 'nobody' };
}

/**
 * The style an AI voice of the deck is asked for: a built-in tone named by
 * its label is its words for that engine (ElevenLabs is given the short cue
 * its audio tags read), anything else is said as written. The live voice and
 * the joined track (tools/dialogue-track.mjs) ask with the same words, so a
 * sentence heard live is the clip the track reuses.
 */
export function voiceStyle(entry) {
  const tone = TONES.find(([label]) => label === entry?.style);
  return tone ? (entry.engine === 'elevenlabs' ? tone[2] : tone[1]) : (entry?.style ?? '');
}

/**
 * What a deck's `narration.voices` gets wrong, as sentences: the shape the
 * deck boots on regardless, so each is a warning. Empty for a deck with none.
 */
export function voicesConfigProblems(narration) {
  const raw = narration?.voices;
  if (raw == null) return [];
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return ['"narration.voices" is not an object of voices ({ "presenter": { … } }): the deck has one voice'];
  }
  const out = [];
  for (const [id, v] of Object.entries(raw)) {
    if (!isVoiceId(id)) { out.push(`"narration.voices": "${id}" is not a voice id (a lowercase word, such as "batchy"): it is ignored`); continue; }
    if (!v || typeof v !== 'object' || Array.isArray(v)) { out.push(`"narration.voices.${id}" is not an object ({ "dir": … } or { "engine": …, "voice": … }): it is ignored`); continue; }
    const recorded = typeof v.dir === 'string' && v.dir.trim();
    const ai = typeof v.engine === 'string' && v.engine.trim();
    if (ai && !(v.voice || v.voiceId)) out.push(`"narration.voices.${id}" names the engine "${v.engine}" but no "voice": ${recorded ? 'only its recording performs it' : 'nobody performs it, so the default voice says its beats'}`);
    else if (!recorded && !ai) out.push(`"narration.voices.${id}" has no "dir" and no "engine": nobody performs it, so the default voice says its beats`);
  }
  return out;
}

/**
 * What a slide's voice marks get wrong, as `{ rule, text }`. `voices` is the
 * deck's `narration.voices` as written (an object keyed by id), or null when
 * it has none; its first entry is the default voice, which says what no mark
 * claims. The CLI's `decklight check` and the open deck's Check deck… both
 * report these.
 *
 * A voice inside a beat starts a turn (SPEC DIALOGUE), which is not a
 * problem: each turn is said by its voice. A voice the deck does not list has
 * nobody to perform it, so the default voice says its beats.
 */
export function voiceMarkProblems(notesHtml, voices) {
  const out = [];
  if (!notesHtml) return out;
  const ids = voices && typeof voices === 'object' && !Array.isArray(voices) ? Object.keys(voices) : [];
  const listed = voices && ids.length ? voices : null;
  const fallback = ids[0] ?? null;
  const name = (v) => v ?? "the deck's default voice";
  for (const id of new Set(badVoiceIds(notesHtml))) {
    out.push({ rule: 'unknown-voice', text: `data-voice="${id}" is not a voice id (a lowercase word, such as "batchy"): the mark is ignored` });
  }
  const beats = notesVoices(notesHtml, { fallback });
  const named = new Set(beats.flatMap((b) => b.voices).filter((v) => v != null && !ids.includes(v)));
  for (const id of named) {
    const why = listed ? "which the deck's narration.voices does not list" : 'and the deck has no narration.voices, so nobody performs it';
    out.push({ rule: 'unknown-voice', text: `the notes name the voice "${id}", ${why}: ${name(fallback)} says its beats` });
  }
  return out;
}
