// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Where a filmed face shows on a slide, and from which beat (FACE_LAYOUT):
// the `data-face` attribute on a <section>. ONE reader, for the two places
// that place the face: the deck's character overlay (src/core/character.js,
// which bundles this the way src/core/review.js bundles review-anchor.mjs)
// and `decklight video`, which composes it into the frames. Written twice,
// a slide would be full screen in the deck and in the corner of its video.
//
//   data-face="full"                  your face fills the screen, the slide steps aside
//   data-face="full 1.4"              …zoomed in 1.4×, on the face
//   data-face="hide"                  no face on this slide; the voice still plays
//   data-face="top-right"             the medallion, in that corner for this slide
//                                     (top-left, top-right, bottom-left, bottom-right)
//   data-face="hide 3:full 1.5 4:corner"
//                                     hidden for beats 1-2, full screen at 1.5× from
//                                     beat 3, the medallion again from beat 4
//
// A beat is a [click] beat of the slide's notes, counted the way the recorder
// counts them ("beat 3 of 4") and numbered like its files (slide-NN-03.wav).
// A value holds until the next one. No attribute, or one that says nothing
// this understands, is the corner: the medallion, as the deck has always
// shown it.
//
// No imports and no DOM.

export const FACE_KINDS = ['corner', 'hide', 'full', 'overlay', 'auto'];
export const FACE_ZOOM_MAX = 4;
export const FACE_ZOOM_MIN = 0.5;
export const validFaceZoom = (v) => Number.isFinite(v) && v >= FACE_ZOOM_MIN && v <= FACE_ZOOM_MAX;
const clampZoom = (v) => Math.min(FACE_ZOOM_MAX, Math.max(FACE_ZOOM_MIN, v));

/** `corner`, the default, at no zoom. */
export const FACE_CORNER = Object.freeze({ kind: 'corner', zoom: 1 });

/**
 * The medallion's four named corners, and the short form the character's
 * `pos-*` classes use. A named corner is `corner` in a place of its own; a
 * bare `corner` is wherever the deck puts the character.
 */
export const FACE_CORNERS = Object.freeze({ 'top-left': 'tl', 'top-right': 'tr', 'bottom-left': 'bl', 'bottom-right': 'br' });

/**
 * `data-face` → its rules, earliest beat first: `[{ from, kind, zoom }]`, and
 * the tokens it could not read (for a check that wants to say so).
 */
export function parseFaceLayout(attr) {
  const rules = [];
  const bad = [];
  let from = 1;
  for (const raw of String(attr ?? '').trim().split(/\s+/).filter(Boolean)) {
    const tok = raw.toLowerCase();
    const at = /^(\d+):(.*)$/.exec(tok);
    const word = at ? at[2] : tok;
    if (at) from = Math.max(1, Number(at[1]));
    // Keep an omitted corner zoom distinct from an explicit 1× override.
    const zoom = /^[x×]?(\d+(?:\.\d+)?)[x×]?$/.exec(word);
    if (zoom && !at) {
      const last = rules.find((r) => r.from === from);
      if (last && last.kind !== 'hide' && last.kind !== 'auto') { last.zoom = clampZoom(Number(zoom[1])); continue; }
      bad.push(raw);
      continue;
    }
    const pixels = /^(\d+)px$/.exec(word);
    const current = rules.find((r) => r.from === from);
    if (!at && pixels && current?.kind === 'corner' && Number(pixels[1]) > 0) {
      current.size = Number(pixels[1]);
      continue;
    }
    const named = Object.hasOwn(FACE_CORNERS, word) && FACE_CORNERS[word];
    if (!named && !FACE_KINDS.includes(word)) { bad.push(raw); continue; }
    const rule = named ? { from, kind: 'corner', at: named } : { from, kind: word };
    // a later rule for the same beat replaces the earlier one
    const same = rules.findIndex((r) => r.from === from);
    if (same >= 0) rules[same] = rule; else rules.push(rule);
  }
  rules.sort((a, b) => a.from - b.from);
  return { rules, bad };
}

/** How the face shows on `beat` (1-based) of a slide whose section says `attr`. */
export function faceLayout(attr, beat = 1, cornerZoom = 1, defaultKind = 'corner') {
  const { rules } = parseFaceLayout(attr);
  const rule = rules.filter((r) => r.from <= (beat ?? 1)).at(-1);
  const kind = rule?.kind ?? defaultKind;
  const zoom = rule?.zoom ?? ((kind === 'corner' || kind === 'auto') && validFaceZoom(cornerZoom) ? cornerZoom : 1);
  return { kind, zoom, ...(rule?.size ? { size: rule.size } : {}), ...(rule?.at ? { at: rule.at } : {}) };
}

/**
 * One placement for a whole slide, written back as `data-face` (the V panel’s
 * placement controls): '' for the default corner, which is no attribute at all.
 * The inverse of faceLayout for a slide-wide value.
 * @param {{ kind?: string, zoom?: number, at?: string, size?: number, explicitZoom?: boolean }} [rule]
 */
export function faceValue({ kind, zoom = 1, at, size, explicitZoom = false } = {}) {
  if (kind === 'hide' || kind === 'auto') return kind;
  const z = clampZoom(Number(zoom) || 1);
  if (kind === 'full' || kind === 'overlay') return z === 1 ? kind : `${kind} ${z}`;
  const name = Object.keys(FACE_CORNERS).find((k) => FACE_CORNERS[k] === at);
  const value = z === 1 && !explicitZoom ? name ?? '' : `${name ?? 'corner'} ${z}`;
  return size ? `${value || 'corner'} ${size}px` : value;
}

/** Change one beat's placement without flattening later authored changes. */
export function placeFaceAtBeat(attr, beat, value) {
  const { rules, bad } = parseFaceLayout(attr);
  if (bad.length) throw new Error('Review the unrecognised slide placement before changing it.');
  const other = rules.filter((r) => r.from !== beat);
  const values = other.map((rule) => ({
    from: rule.from, value: faceValue({ ...rule, explicitZoom: rule.zoom != null }) || 'corner',
  }));
  if (beat !== 1 || value) values.push({ from: beat, value: value || 'corner' });
  return values.sort((a, b) => a.from - b.from)
    .map((r) => (r.from === 1 ? '' : r.from + ':') + r.value).join(' ');
}
