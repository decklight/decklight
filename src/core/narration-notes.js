// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The speaker notes as the narration reads them (SPEC PRESENTING): an
// `aside.notes` cut into its ⟨CLICK⟩ segments, as plain text, as the draft the
// recorder edits. Pure but for reading the DOM it is handed. Part of the
// narration; narration.js re-exports these, so they are reached by the same
// names as before.

import { canonMarks, writtenMarks, stripAudioTags, stripPauses, hasWords, CLICK_MARK, PAUSE_MARK } from '../../shared/sentences.mjs';
import { clickMismatch } from '../../shared/click-match.mjs';
import { draftVoices, performerOf, segmentTurns, typedVoice, voiceSentinel } from '../../shared/voice-marks.mjs';
// One segmentation per notes element, and it is the same segmentation nearly
// every time it is asked for. `notesSegsOf` is reached on every slide change,
// on every build step, and once per sentence by the lookahead worker — each
// one a DOM walk, a `textContent` serialization, a split and a whitespace pass
// over every segment, to re-derive a list that has not changed since the last
// slide turn.
const notesCache = new WeakMap();

/**
 * The ⟨CLICK⟩ segments of one `aside.notes`, memoized on the element.
 *
 * Validated by the notes' own markup rather than invalidated by whoever wrote
 * them — markup, not text, since a `<pause>` element changes what the notes
 * say without changing their text. A compare of one string is cheaper than
 * the walk and split it saves, and the
 * edit server rewrites notes under a LIVE deck (dev mode re-renders a slide
 * in place), so a cache that had to be told would be a cache that goes stale
 * exactly when someone is watching.
 *
 * Every part of the split is kept, empties included — segment k must line up
 * with build step k. `notesSegments` in tools/ drops them because it is naming
 * files; that difference is the contract asserted in test/narration.test.mjs.
 */
/**
 * The turns of each beat of a slide's notes (DIALOGUE), for a deck whose
 * voices are `voices`: for a beat in which a second voice speaks,
 * `[{ text, id, said, entry }]` in order, each turn's words (spaced as
 * `notesSegsOf` spaces a beat) and who performs it; null for a beat in one
 * voice. One list per ⟨CLICK⟩ segment, as `notesSegsOf`.
 */
const turnsCache = new WeakMap();
export function notesTurnsOf(aside, voices) {
  if (!aside || !voices?.length) return [];
  const html = aside.innerHTML;
  const hit = turnsCache.get(aside);
  if (hit && hit.html === html && hit.voices === voices) return hit.turns;
  const turns = segmentTurns(notesPlain(aside, { voices: true }), { fallback: voices[0].id })
    .map((list) => (list.length > 1 ? list.map((t) => ({ text: t.text.replace(/\s+/g, ' ').trim(), ...performerOf(voices, t.voice) })) : null));
  turnsCache.set(aside, { html, voices, turns });
  return turns;
}

export function notesSegsOf(aside) {
  const html = aside?.innerHTML ?? '';
  const hit = aside && notesCache.get(aside);
  if (hit && hit.html === html) return hit.segs;
  const segs = notesPlain(aside).split(CLICK_MARK).map((s) => s.replace(/\s+/g, ' ').trim());
  if (aside) notesCache.set(aside, { html, segs });
  return segs;
}

// What visible content is, for a build step: words, or anything that paints.
const PAINTS = 'img, picture, video, canvas, iframe, object, embed, '
  + 'path, rect, circle, ellipse, line, polyline, polygon, text, image, use, foreignObject';
const paintsNothing = (el) => !el.textContent.trim() && !el.matches(PAINTS) && !el.querySelector(PAINTS);

/**
 * Do this slide's [click] markers match its build clicks, counted from the
 * live deck: `{ markers, clicks, cause }` when they disagree, else null
 * (shared/click-match.mjs has the rule and the sentence, #929).
 *
 * The clicks are the engine's own `record.groups`, so a provider's steps
 * (code stepping, a terminal, a chart, a staged stroke) count as they will be
 * presented, which no reading of the file can do. The likely cause is named
 * when it is one of the two that occur: a group whose every step paints
 * nothing, or a marker with nothing said before it.
 */
export function slideClickMatch(sec, record) {
  const segs = notesSegsOf(sec?.querySelector(':scope > aside.notes'));
  if (!segs.some(hasWords)) return null;
  const groups = record?.groups ?? [];
  const steps = record?.steps ?? [];
  const empty = groups.some((g) => g.length && g.every((k) => steps[k]?.kind === 'dom' && steps[k].el && paintsNothing(steps[k].el)));
  const lead = segs.length > 1 && !hasWords(segs[0]);
  return clickMismatch({ markers: segs.length - 1, clicks: groups.length, cause: empty ? 'empty-build' : lead ? 'lead-click' : null });
}

/**
 * A notes element's text with every marker in its canonical form — what
 * `textContent` would say, if `textContent` could see a marker ELEMENT.
 *
 * A `<pause>` or `<click>` written in a deck's HTML is an element with no
 * text of its own (an unclosed one wraps the words after it, which stay
 * words), so it is read here as the marker it names — and an old `<slow>` as
 * the `[slow]` audio tag. Text spellings — `[pause]`, an escaped `<click>` —
 * are canonical after `canonMarks`. The
 * file-reading twin is `readNotes` in tools/deck-html.mjs, and the two must
 * agree or the deck and its recording disagree about where a beat is.
 *
 * `voices` leaves the sentinel of a `data-voice` element where it opens (SPEC
 * DIALOGUE), for the one reader that shows marks, `notesDraft`. Every other
 * reading is of the words, and a mark is not one.
 */
export function notesPlain(node, { blocks = false, voices = false } = {}) {
  let out = '';
  const walk = (el) => {
    for (const c of el.childNodes) {
      if (c.nodeType === 3 || c.nodeType === 4) { out += c.data; continue; }
      if (c.nodeType !== 1) continue;
      const tag = c.localName;
      if (tag === 'pause') out += PAUSE_MARK;
      else if (tag === 'click') out += CLICK_MARK;
      else if (tag === 'slow') out += '[slow]';
      else if (blocks && tag === 'br') out += '\n';
      const block = blocks && BLOCKS.has(tag);
      if (block) out += '\n\n';
      if (voices) out += voiceSentinel(c.getAttribute?.('data-voice'));
      walk(c);
      if (block) out += '\n\n';
    }
  };
  if (node) walk(node);
  return canonMarks(out);
}
// the elements a paragraph break is made of, for `notesDraft`
const BLOCKS = new Set(['p', 'div', 'li', 'ul', 'ol', 'blockquote', 'pre', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'tr']);

/**
 * A notes element split into beats for display. Unlike `notesSegsOf`, this
 * keeps the author's blank-line paragraph boundaries; unlike `notesDraft`,
 * it stays in canonical marker form for the recorder and captions.
 */
export function notesDisplaySegsOf(aside) {
  return notesPlain(aside, { blocks: true }).split(CLICK_MARK)
    .map((beat) => beat.split(/\n[ \t]*\n/)
      .map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n'));
}

/** The displayed transcript for one build step, with paragraph breaks kept. */
export function captionText(segs, step, steps) {
  const beats = step < steps ? [segs?.[step]] : (segs ?? []).slice(step);
  return beats.map((beat) => stripAudioTags(stripPauses(beat ?? ''))
    .split(/\n[ \t]*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n'))
    .filter(Boolean).join('\n\n').trim();
}

/**
 * A notes element as the notes editor shows it: each beat's paragraphs kept
 * apart by a blank line — the author's own layout, which the narration's
 * flattened `notesSegsOf` has no use for but a person editing it does — and a
 * `⟨CLICK⟩` line between beats. Saving writes a paragraph back per blank-line
 * block (`notesTextToAside`), so opening and saving changes nothing. A
 * paragraph that names its voice starts `@voice:` (SPEC DIALOGUE), which is
 * how saving reads it back.
 */
export function notesDraft(aside) {
  return draftVoices(notesPlain(aside, { blocks: true, voices: true })).split(CLICK_MARK)
    .map((beat) => beat.split(/\n[ \t]*\n/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n'))
    .join('\n\n⟨CLICK⟩\n\n').trim();
}

/**
 * A slide's notes with one beat's words replaced, as the author writes them
 * (`[click]`, `[pause]`): what the mic recorder's edit sends the notes route.
 * `draft` is `notesDraft` of the slide, `seg` the beat's ⟨CLICK⟩ segment.
 *
 * Words only. A `[click]` typed into a beat would move a build, which a take
 * cannot follow (a recorded beat is cut where → was pressed), and a beat
 * emptied of words is no longer a beat to read: both come back as `why`, the
 * reason, and nothing is written.
 */
// a beat's words as the card shows them to be read: one line, and no @voice: mark, which is not said
const readWords = (words) => words.split(/\n[ \t]*\n/).map((p) => typedVoice(p.trim()).text)
  .join(' ').replace(/\s+/g, ' ').trim();

export function notesWithBeat(draft, seg, text) {
  const words = canonMarks(String(text ?? '')).trim();
  if (words.includes(CLICK_MARK)) return { why: 'a [click] moves a build, and the takes cannot follow it: change the split in the notes card (S), then record the slide again.' };
  if (!hasWords(words)) return { why: 'a beat needs words to read: to drop it, edit the notes card (S).' };
  const segs = String(draft ?? '').split(CLICK_MARK).map((t) => t.trim());
  if (!Number.isInteger(seg) || seg < 0 || seg >= segs.length) return { why: 'the notes changed under the recorder: close it and open it again.' };
  segs[seg] = words;
  return { text: writtenMarks(segs.join('\n\n⟨CLICK⟩\n\n').trim()), read: readWords(words) };
}
