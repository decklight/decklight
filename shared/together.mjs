// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Two presenters of a dialogue on screen at once (SPEC DIALOGUE): which two
// voices, where each one stands, and what the one who is not speaking shows.
// ONE reader for the deck (src/core/character-pair.js, face-placement.js) and
// `decklight video`, so an export shows the two where the deck does.
//
//   "narration": { "together": true, "voices": {
//     "presenter": { "dir": "voices/me", "onScreen": "camera", "place": "bottom-right" },
//     "batchy": { …, "onScreen": { "svg": "#batchy" }, "place": "bottom-left 160px" } } }
//   <section data-together>                        both, on this slide
//   <section data-together="off">                  whoever speaks, alone
//   <section data-together="batchy:top-left">      both, Batchy in that corner
//
// No DOM.

import { FACE_CORNERS, parseFaceLayout } from './face-layout.mjs';
import { deckVoices, isVoiceId } from './voice-marks.mjs';

const pad = (n) => String(n).padStart(2, '0');
/** The corner across from `at`, on the same edge of the slide. */
export const across = (at) => at[0] + (at[1] === 'l' ? 'r' : 'l');

/** A voice's `place`, in the words of `data-face`: `{ at, size }`, or null when it is not a corner. */
export function parsePlace(text) {
  const { rules, bad } = parseFaceLayout(text);
  const [r] = rules;
  return !bad.length && rules.length === 1 && r.from === 1 && r.kind === 'corner' && r.at && r.zoom == null
    ? { at: r.at, ...(r.size ? { size: r.size } : {}) } : null;
}

/**
 * `data-together` read: `{ on, places, bad }`. `on` is null without the
 * attribute (the deck's `narration.together` decides), `places` is by voice
 * id, `bad` the words that are neither.
 */
export function parseTogether(attr) {
  const out = { on: attr == null ? null : true, places: {}, bad: [] };
  let last = null;
  for (const word of String(attr ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean)) {
    const m = /^([^:]+):(.+)$/.exec(word);
    const at = m && isVoiceId(m[1]) && Object.hasOwn(FACE_CORNERS, m[2]) && FACE_CORNERS[m[2]];
    const px = /^([1-9]\d*)px$/.exec(word);
    if (at) out.places[last = m[1]] = { at };
    else if (px && last) { out.places[last] = { ...out.places[last], size: Number(px[1]) }; last = null; }
    else if (word === 'off') out.on = false;
    else if (word !== 'on') out.bad.push(word);
  }
  return out;
}

/**
 * The two voices that can share the screen: the first two of the deck someone
 * is on screen for, as `[{ id, name, kind: 'camera' | 'character', art, place }]`,
 * or null when fewer than two are.
 */
export function screenPair(narration) {
  const seen = onScreenVoices(narration).slice(0, 2);
  return seen.length < 2 ? null : seen;
}

/** Every voice of the deck someone is on screen for, in config order, as `screenPair` gives them. */
export function onScreenVoices(narration) {
  const seen = (deckVoices(narration) ?? []).filter((v) => v.onScreen === 'camera' || (v.onScreen && typeof v.onScreen === 'object'));
  return seen.map((v) => ({
    id: v.id, name: v.name, ...(v.dir ? { dir: v.dir } : {}),
    ...(v.onScreen === 'camera' ? { kind: 'camera' } : { kind: 'character', art: typeof v.onScreen.svg === 'string' ? v.onScreen.svg : null }),
    place: parsePlace(narration.voices[v.id].place),
  }));
}

/**
 * `p` (voice-marks `beatPresence`) for a beat said by `said`, with the pair
 * when that voice is one of it: `pair: { slot, sides }`. Any other voice with
 * a place of its own is the only one of its `sides`. A voice you say
 * yourself (`yours`) is not filmed while you say it.
 */
export function withPair(p, narration, said, yours = null, turn = 0, filmedPartner = (_side) => false) {
  if (!p) return p;
  let sides = screenPair(narration) ?? [];
  if (!sides.some((s) => s.id === said)) sides = onScreenVoices(narration).filter((s) => s.id === said && s.place);
  const slot = sides.findIndex((s) => s.id === said);
  if (slot < 0) return p;
  sides = sides.map((s, i) => {
    if (s.id === yours) return s.kind === 'camera' ? { ...s, kind: 'nobody' } : s;
    if (s.kind === 'camera' || (i === slot ? p.kind === 'camera' : filmedPartner(s))) {
      return { ...s, kind: 'camera', ...(turn ? { turn } : {}) };
    }
    return s;
  });
  return { ...p, pair: { slot, sides } };
}

/** Are the two given one corner? Then they take turns in it: whoever speaks is shown there. */
export const shares = (wanted) => !!wanted[0]?.at && wanted[0].at === wanted[1]?.at;

/**
 * Where the two stand, as `[{ at, size }, …]`, before anything is measured.
 * `wanted` is what each was given (or null), `first` the corner the slide or
 * the deck gives the presenter. Of the two, one with no corner of its own
 * keeps out of the other's; both given the same one share it (`shares`). A
 * size is held to what two can have one above the other.
 */
export function pairCorners(wanted, first, cfg) {
  const a = wanted[0]?.at ?? (wanted[1]?.at === first ? across(first) : first);
  const b = wanted[1]?.at ?? across(a);
  const most = Math.floor((720 - 3 * cfg.margin) / 2);
  return [a, b].map((at, i) => ({ at, size: Math.min(wanted[i]?.size ?? cfg.size, most) }));
}

/**
 * The clip a filmed face rests on while the other one speaks: `{ stem, end }`,
 * the last frame (`end`) of the latest beat voice `id` is filmed on before
 * `beat` of `slide`, else the first frame of the next one; null when it is
 * filmed nowhere. `manifest` is the joined track's, or the voice's own folder's.
 */
export function restingClip(manifest, id, slide, beat, turn = 0) {
  const joined = manifest?.recorder === 'dialogue';
  let before = null;
  for (const [i, entry] of (manifest?.slides ?? []).entries()) {
    if (!entry) continue;
    const files = entry.segments?.length ? entry.segments : [{ file: entry.file ?? `slide-${pad(i + 1)}.wav` }];
    const clips = [];
    function add(file) {
      const match = /^(slide-\d+(?:-(\d+)(?:-t(\d+))?)?)\.\w+$/.exec(file ?? '');
      if (match) clips.push({ stem: match[1], k: Number(match[2] ?? 1), t: Number(match[3] ?? 0) });
    }
    for (const [k, item] of files.entries()) {
      const voice = entry.voices?.[k];
      if (joined ? voice?.said === id && voice.face : item?.face ?? entry.face) add(item?.file);
      if (joined) for (const t of voice?.turns ?? []) if (t.said === id && t.face) add(t.file);
    }
    if (!joined) for (const t of entry.turns ?? []) if (t.face) add(t.file);
    for (const clip of clips.sort((a, b) => a.k - b.k || a.t - b.t)) {
      if (i + 1 > slide || (i + 1 === slide && (clip.k > beat || (clip.k === beat && clip.t >= turn)))) {
        return before ?? { stem: clip.stem, end: false };
      }
      before = { stem: clip.stem, end: true };
    }
  }
  return before;
}

/** What a deck's `narration.together` and its voices' places get wrong, as sentences. */
export function togetherProblems(narration) {
  const out = [];
  if (narration?.together !== undefined && typeof narration.together !== 'boolean') out.push('"narration.together" is true or false: anything else is read as false');
  for (const v of deckVoices(narration) ?? []) {
    const place = narration.voices[v.id].place;
    if (place !== undefined && !parsePlace(place)) {
      out.push(`"narration.voices.${v.id}.place" is not a corner (${Object.keys(FACE_CORNERS).join(', ')}), with a size such as "bottom-left 160px" if it has one: it is ignored`);
    }
  }
  if (narration?.together === true && !screenPair(narration)) {
    out.push('"narration.together" needs two voices with someone on screen ("onScreen"): whoever speaks is shown alone');
  }
  return out;
}

/** What one slide's `data-together` gets wrong, as sentences. */
export function togetherMarkProblems(attr, narration) {
  if (attr == null) return [];
  const { on, places, bad } = parseTogether(attr);
  const out = [];
  if (bad.length) out.push(`data-together does not read ${bad.map((b) => `"${b}"`).join(', ')}: it takes on, off, or a voice and its corner, such as "batchy:bottom-left 160px"`);
  const pair = screenPair(narration);
  if (on && !pair) out.push('data-together needs two voices with someone on screen ("onScreen"): whoever speaks is shown alone');
  for (const id of Object.keys(places)) {
    if (pair && !pair.some((s) => s.id === id)) out.push(`data-together places "${id}", which is not one of the two on screen (${pair.map((s) => s.id).join(' and ')})`);
  }
  return out;
}
