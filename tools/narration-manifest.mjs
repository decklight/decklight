// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * A narration track's manifest.json — what the synthesis core writes
 * (tools/narration-synth.mjs, behind `decklight narrate`) and
 * the deck's own synthesized recorder now writes too (#535), so the two are
 * interchangeable to everything that reads one: `decklight video`, the export
 * dialog, the narration picker.
 *
 *   { engine, model, voice, style, slides: [{ file, hash, segments: [{ file }] } | null] }
 *
 * `hash` is the CLIP KEY shortened — the same key the on-disk clip cache files
 * a sentence under — computed over the slide's whole cleaned notes, so "is
 * this folder still the deck's notes?" (`video`, #536) and "has anyone paid
 * for these words?" (the cache) are one definition, never two.
 */

import { createHash } from 'node:crypto';
import { cacheKey } from './tts-cache.mjs';
import { readsAudioTags } from './elevenlabs-tts.mjs';
import { sectionBodies, NOTES_ASIDE, cleanNotes, readNotes, isHiddenSection, notesSegments } from './deck-html.mjs';
import { deckConfig } from '../cli/runtime-link.mjs';
import { PAUSE_MARK } from '../shared/sentences.mjs';

/**
 * Each slide's notes as WRITTEN — the notes aside's markup, or a markdown
 * Note: block, ⟨CLICK⟩ markers and all; '' for a hidden slide (no file, and
 * the numbering stays) or one with no notes. Index i is slide i+1. The raw
 * form is what the ⟨CLICK⟩ beats are cut from (tools/narration-synth.mjs), so
 * every marker comes back in its canonical form (`readNotes`): entity
 * brackets, `[click]`, `<pause>` and the rest, the way the runtime reads them.
 */
export function slideNotes(html) {
  return sectionBodies(html).map((sec) => {
    if (isHiddenSection(sec)) return '';
    const aside = sec.match(NOTES_ASIDE);
    if (aside) return readNotes(aside[1]);
    const md = sec.match(/^Note:\s*$([\s\S]*?)(?=^Rehearse:\s*$|<\/script>)/m);
    return md ? readNotes(md[1]) : '';
  });
}

/**
 * Each slide's narration text, from the deck FILE — exactly what the
 * synthesis core voices (tools/narration-synth.mjs): the notes, ⟨CLICK⟩
 * markers removed, whitespace collapsed; '' for a hidden slide or one with no
 * notes. Index i is slide i+1.
 *
 * ⟨PAUSE⟩ markers STAY (#560). A recording bakes the hold into its audio, so
 * a take made before a marker was added — or moved — is not the deck's take
 * any more, and this is the text the hash is taken over. A slide with no
 * marker reads exactly as it did before markers existed: no track churns.
 */
export const slideTexts = (html) => slideNotes(html).map((raw) => (raw ? cleanNotes(raw, { marks: true }) : ''));

/**
 * Each slide's narration text as this file read it before it decoded entities
 * beyond `&lt; &gt; &amp;` — `&mdash;` was the letters of its name, and a
 * marker written with entity brackets was not a marker.
 *
 * Only the DECK's recorder (`recorder: 'deck'`) needs it: it voiced the
 * browser's reading, which always decoded, but was stamped over this one, so a
 * slide of it whose stamp matches this text is still these words — not stale
 * because the reader got better. A track the synthesis core voiced from this
 * text spoke the entity's name, and being flagged is the fix.
 */
export const priorSlideTexts = (html) => sectionBodies(html).map((sec) => {
  if (isHiddenSection(sec)) return '';
  const raw = sec.match(NOTES_ASIDE)?.[1] ?? sec.match(/^Note:\s*$([\s\S]*?)(?=^Rehearse:\s*$|<\/script>)/m)?.[1];
  return raw ? raw.replace(/⟨CLICK⟩/g, ' ').replace(/⟨PAUSE⟩/g, ` ${PAUSE_MARK} `).replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim() : '';
});

/**
 * The built-in beat pause, mirrored from the runtime (src/core/narration.js
 * `BEAT_PAUSE_S`), which the CLI may not import; test/narration-manifest
 * pins the two together, the way test/video pins the slide pause.
 */
export const BEAT_PAUSE_DEFAULT = 0.5;

/**
 * Seconds one ⟨PAUSE⟩ holds on each slide: two beat pauses (#560), resolved
 * the way the runtime's `pauseFor` resolves every narration pause — the
 * section's `data-narration-beat-pause`, else the configuration block's
 * `narration.beatPause`, else the default; a value that is not a finite
 * number ≥ 0 falls through to the next tier. Read off the section's OPEN tag,
 * so the attribute in a slide's content is never mistaken for the slide's.
 * Index i is slide i+1.
 */
export function markerPauses(html) {
  const cfg = deckConfig(html)?.narration?.beatPause;
  const deck = typeof cfg === 'number' && Number.isFinite(cfg) && cfg >= 0 ? cfg : BEAT_PAUSE_DEFAULT;
  return sectionBodies(html).map((sec) => {
    const raw = sec.slice(0, sec.indexOf('>')).match(/\sdata-narration-beat-pause="([^"]*)"/)?.[1];
    const n = raw != null && raw.trim() !== '' ? Number(raw) : NaN;
    return 2 * (Number.isFinite(n) && n >= 0 ? n : deck);
  });
}

/**
 * Each slide's sentence pause in seconds, as the runtime reads it
 * (`sentencePauseFor`): the slide's `data-narration-sentence-pause`, else
 * `narration.sentencePause`, else 0.25. The pause between the turns of a beat
 * in a dialogue (DIALOGUE), so the joined track keeps the live timing.
 */
export function sentencePauses(html) {
  const cfg = deckConfig(html)?.narration?.sentencePause;
  const deck = typeof cfg === 'number' && Number.isFinite(cfg) && cfg >= 0 ? cfg : 0.25;
  return sectionBodies(html).map((sec) => {
    const raw = sec.slice(0, sec.indexOf('>')).match(/\sdata-narration-sentence-pause="([^"]*)"/)?.[1];
    const n = raw != null && raw.trim() !== '' ? Number(raw) : NaN;
    return Number.isFinite(n) && n >= 0 ? n : deck;
  });
}

/**
 * The key fields for a manifest header, the way `clipKey` derives them from
 * an engine object (tools/tts-cache.mjs) — spelled out per engine here
 * because a manifest is written where no engine object exists: the author
 * server writing the deck recorder's take knows only what the bridge said of
 * itself. The traits are the engines' own (tools/tts-engines.mjs):
 *   piper      voiceIsFixed — the model IS the voice, and it is what is keyed
 *   say, sapi  modelIsDefaultVoice — the spoken voice is keyed, the boot voice is not
 *   elevenlabs voice and model both; a delivery style only on eleven_v3 / v4
 *   chirp      voice and its one model; no style
 *   gemini     voice and model; the one engine every style reaches
 * `format` is the audio's extension, wav unless a header says otherwise —
 * ElevenLabs alone can be told to speak mp3.
 */
export function manifestKey({ engine, model, voice, voiceId, style, format, lang } = {}, text) {
  const e = engine ?? '';
  const fixed = e === 'piper';
  const defaultVoice = e === 'say' || e === 'sapi';
  const stylable = e === 'gemini' || (e === 'elevenlabs' && readsAudioTags(model));
  return cacheKey({
    engine: e,
    model: fixed || defaultVoice ? undefined : (model ?? undefined),
    format: format ?? 'wav',
    voice: fixed ? model : (voiceId ?? voice ?? (defaultVoice ? model : undefined)),
    style: stylable ? style : undefined,
    text,
    // the language the engine was told, when the header records one
    lang: lang || undefined,
  });
}

/** The manifest's per-slide hash: the clip key, shortened (voiceover.mjs `slideHash`). */
export const manifestHash = (header, text) => manifestKey(header, text).slice(0, 16);

/**
 * The hash a manifest written before the key carried `model` used
 * (voiceover.mjs `legacyHash`): accepted for a header that predates the
 * field, so a folder recorded then is not flagged for a formula change.
 */
export const legacyHash = ({ engine, voice, style } = {}, text) => createHash('sha256')
  .update(`${engine}|${voice}|${style}|${text}`).digest('hex').slice(0, 16);

/** Record a voice identity without changing what the existing hashes vouch for. */
export function withTrackVoice(manifest, { voice, voiceId }) {
  const before = manifest.voiceId ?? manifest.voice;
  const changed = before !== (voiceId ?? voice);
  return {
    ...manifest, voice, ...(voiceId ? { voiceId } : {}),
    slides: changed ? manifest.slides.map((entry) => (entry?.hash && !Object.hasOwn(entry, 'hashVoice')
      ? { ...entry, hashVoice: before ?? null } : entry)) : manifest.slides,
  };
}

/** Does this manifest slide entry vouch for `text`, under its header? */
export function entryMatches(header, entry, text) {
  if (!entry?.hash) return true;   // a hand-recorded take carries no hash to disagree
  if (Object.hasOwn(entry, 'hashVoice')) {
    // A legacy take can keep its original notes hash after the voice is identified.
    header = { ...header, voice: entry.hashVoice, voiceId: undefined };
  }
  if (entry.hash === manifestHash(header, text)) return true;
  return header?.model === undefined && entry.hash === legacyHash(header, text);
}

/**
 * The slides of `manifest` whose audio was voiced from other notes than
 * `texts` — 1-based, within `range` (default: every slide the manifest has).
 * `hashless` counts the entries with no hash at all, which are exempt and
 * worth one line rather than a verdict. `prior` (`priorSlideTexts`) lets a
 * deck-recorded slide stamped under the old reading of the file stand.
 */
export function staleSlides(manifest, texts, range = null, prior = null) {
  const out = { stale: [], hashless: 0 };
  const slides = manifest?.slides ?? [];
  for (let i = 0; i < slides.length; i++) {
    const n = i + 1;
    if (range && (n < range.from || n > range.to)) continue;
    const entry = slides[i];
    if (!entry) continue;
    if (!entry.hash) { out.hashless++; continue; }
    if (entryMatches(manifest, entry, texts[i] ?? '')) continue;
    if (manifest.recorder === 'deck' && prior?.[i] && entryMatches(manifest, entry, prior[i])) continue;
    out.stale.push(n);
  }
  return out;
}

/**
 * Each slide's beats as a reader is shown them: the ⟨CLICK⟩ segments with
 * words, ⟨PAUSE⟩ kept, or the whole slide as one beat when it is not
 * segmented; [] for a slide with nothing to say. Index i is slide i+1.
 *
 * What your own voice's manifest records per slide (#850). A hash says THAT
 * the notes moved; this says how: a recorded beat is cut where you pressed →,
 * so moving a ⟨CLICK⟩ changes nothing you hear, and the one fix is to read
 * those beats again. A synthesized track is re-voiced from the notes, so
 * its hash is all it needs.
 */
export const slideBeats = (html) => slideNotes(html).map((raw) => {
  if (!raw) return [];
  const segs = notesSegments(raw, { marks: true });
  if (segs) return segs;
  const text = cleanNotes(raw, { marks: true });
  return text ? [text] : [];
});

/**
 * How a slide recorded in your own voice differs from its notes now: null in
 * step; `{ why: 'text' }` when the words moved; `{ why: 'clicks', was, now }`
 * when the words are the same and only the ⟨CLICK⟩ split moved (`was`/`now`
 * the beat counts). `undefined` when the entry carries no record of what was
 * read (anything recorded before #850): unknown, which is never a verdict.
 */
export function scriptDrift(entry, beats) {
  if (!Array.isArray(entry?.beats)) return undefined;
  const was = entry.beats.map(String);
  const now = (beats ?? []).map(String);
  if (was.length === now.length && was.every((b, k) => b === now[k])) return null;
  const words = (list) => list.join(' ').replace(/\s+/g, ' ').trim();
  if (words(was) === words(now)) return { why: 'clicks', was: was.length, now: now.length };
  return { why: 'text' };
}

/**
 * Every slide of `manifest` out of step with the deck: `drift` lists
 * `{ slide, why, was?, now? }`, from the beats a take of your own voice
 * recorded, else from the notes hash; `unknown` counts the slides that carry
 * neither (recorded by hand before either existed), which are left alone.
 */
export function trackDrift(manifest, html) {
  const out = { drift: [], unknown: 0 };
  const beats = slideBeats(html);
  const texts = slideTexts(html);
  const prior = priorSlideTexts(html);
  const slides = manifest?.slides ?? [];
  for (let i = 0; i < slides.length; i++) {
    const entry = slides[i];
    if (!entry) continue;
    const d = scriptDrift(entry, beats[i]);
    if (d) { out.drift.push({ slide: i + 1, ...d }); continue; }
    if (d === null) continue;
    if (!entry.hash) { out.unknown++; continue; }
    if (entryMatches(manifest, entry, texts[i] ?? '')) continue;
    if (manifest.recorder === 'deck' && prior[i] && entryMatches(manifest, entry, prior[i])) continue;
    out.drift.push({ slide: i + 1, why: 'text' });
  }
  return out;
}

/**
 * What a re-record of `slides` takes, as a line to paste: your own voice at
 * the microphone, or the track's engine from the notes.
 */
export function rerecordLine(deck, dir, slides, { mine = false } = {}) {
  const range = slides.length === 1 ? String(slides[0]) : `${Math.min(...slides)}-${Math.max(...slides)}`;
  return `decklight narrate ${deck}${mine ? ' --mic' : ''} --slides ${range} --dir ${dir}`;
}

/**
 * The manifest the deck recorder writes, after each slide of a take (#535):
 * `recorded` maps slide number → its beat file numbers; every slide inside
 * `range` not in it has no notes and is null; every slide outside it keeps
 * `prev`'s entry — a ranged re-record is a surgical redo, the same promise
 * `voiceover --slides` makes. Files are wav: the recorder stitches WAV.
 */
export function recorderManifest({ prev, header, texts, range, recorded, recorder = 'deck', beats = null }) {
  const total = Math.max(texts.length, prev?.slides?.length ?? 0);
  const slides = [];
  for (let i = 0; i < total; i++) {
    const n = i + 1;
    if (n < range.from || n > range.to) { slides.push(prev?.slides?.[i] ?? null); continue; }
    const take = recorded[n];
    if (!take) { slides.push(null); continue; }
    const nn = String(n).padStart(2, '0');
    const entry = { file: `slide-${nn}.wav`, hash: manifestHash(header, texts[i] ?? '') };
    const segs = (take.segments ?? []).filter((k) => Number.isInteger(k) && k > 0);
    if (segs.length) entry.segments = segs.map((k) => ({ file: `slide-${nn}-${String(k).padStart(2, '0')}.wav` }));
    // your own voice: the beats as you read them, which is what tells a moved
    // ⟨CLICK⟩ from changed words (scriptDrift)
    if (beats) entry.beats = beats[i] ?? [];
    // …and filmed with it: slide-NN.mp4 (and one per beat) is your face, which
    // `decklight lipsync` must not render over and `decklight video` shows
    if (take.face) entry.face = true;
    slides.push(entry);
  }
  const { engine, model, voice, voiceId, style, format } = header;
  return { engine, model, voice, ...(voiceId ? { voiceId } : {}), style, ...(format ? { format } : {}), recorder,
    ...(prev?.faceCrop ? { faceCrop: prev.faceCrop } : {}), ...(prev?.faceSpill != null ? { faceSpill: prev.faceSpill } : {}),
    ...(prev?.faceKey ? { faceKey: prev.faceKey } : {}), ...(prev?.faceZoom != null ? { faceZoom: prev.faceZoom } : {}), slides };
}
