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
 * Who says each beat of a slide's notes markup: one entry per ⟨CLICK⟩ segment,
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
