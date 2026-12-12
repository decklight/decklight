// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The deck's voice, and everything that hangs off it: the two narration
// sources (recorded files, live synthesis through the local bridge), the
// sentence pipeline and its lookahead buffer, pause and speed, the captions
// that are the same words in text, the lip-synced character, the V picker
// (tracks → voices → tones → character) with its audition clips, and the
// synthesized pass that records the whole deck offline.
//
// It is one subject even though it is several dialogs: every one of them
// reads or writes the same playback state, and the caption bar is literally
// the sentence the voice is speaking. Splitting them further would mean
// exporting that state, which is how it came to be tangled through
// engine.js in the first place.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { createCharacter, concatTimelines } from './character.js';
import { createFilmRecorder, cameraUnavailable, refusal as cameraRefusal } from './film.js';
import { createFaceCam, hasCamera } from './facecam.js';
import { BROWSER_ENGINE, browserPing, speakSentence } from './browser-voice.js';
import { CROP_EDGES, NO_CROP, validFaceCrop, sampleFaceKey, SAMPLE_WIDTH, SAMPLE_HEIGHT, NO_SCREEN } from '../../shared/face-key.mjs';
import { createFacePlacement, faceAttribute } from './face-placement.js';
import { faceLayout, faceValue, parseFaceLayout, placeFaceAtBeat, validFaceZoom, FACE_CORNERS, FACE_ZOOM_MIN, FACE_ZOOM_MAX } from '../../shared/face-layout.mjs';
import { createDock } from './dock.js';
import { workspaceButton, workspaceChoice, workspaceGroup, workspaceHeader, workspaceSegments, workspaceSelect } from './narration-workspace.js';
import { splitSentences, speechRuns, stripPauses, spoken, canonMarks, writtenMarks, stripAudioTags, hasWords, voicedPauses, CLICK_MARK, PAUSE_MARK } from '../../shared/sentences.mjs';
import { rangeLabel } from './ranges.js';
import { createLiveClipCache } from './live-clip-cache.js';
import { withTimeout, retrying, failureReason, notSavedLine, slidesPhrase, TTS_TIMEOUT_MS } from './take-retry.js';
import { slideTitle, slideBody } from './finder.js';
import { thinking } from './thinking.js';
import { escapeHtml } from '../../shared/escape.mjs';
import { mountOverlay, isImeKey, closeOnBackdrop, selectInList } from './overlay.js';
import { readPref, readJson, writePref, writeJson } from './prefs.js';
import {
  manifestSegmentUrl, manifestSlideUrl, expiryState, timeLeft, stampOf, resignCommand, trackKey,
} from './voicetrack.js';
import { UNDO_CHORD } from './undo-chord.js';
import { TONES, cutNote } from '../../shared/tone-cue.mjs';
import { clickMismatch, clickCounts, clickCountsShort, clickCause } from '../../shared/click-match.mjs';
import { deckFetch } from './session.js';
import { TOAST, TIMER } from './durations.js';

/**
 * Should the "this deck has a voice-over" pill show on this load?
 *
 * Pure, and exported, because it is a six-way "never here" rule and every one
 * of those cases is a place the pill would be wrong rather than merely
 * unnecessary: it must not print, must not appear in the theme picker's and
 * slide finder's embedded previews, must not tell you to press V under
 * `?voiceover` (which starts on the first gesture anyway), must not land on
 * top of the captions bar — same corner — and must never nag a viewer who has
 * already used the voice on this deck. Nor may it be photographed into a
 * render (`?capture` — every frame of a `decklight video` is a fresh load that
 * has never used the voice, #548), nor greet a load the URL sent past the
 * first build of the first slide, which is a talk in progress, not a first
 * view — the rule onboarding already keeps. Testing that as a function beats
 * booting six headless decks to watch nothing happen five times.
 */
export function hintApplies({
  hasTracks, used, printMode, embedded, capture, openedMidTalk, voiceover, captionsOn, narrating,
} = {}) {
  return !!hasTracks && !used && !printMode && !embedded && !capture && !openedMidTalk
    && !voiceover && !captionsOn && !narrating;
}

/**
 * Seconds a slide holds after its narration, from `data-narration-pause="2"`.
 *
 * The finite sibling of `data-narration="hold"` (PRESENTING): hold is a pause
 * with no end, this one has a number on it. Anything that is not a
 * non-negative finite number — absent, empty, negative, a typo — reads as no
 * pause, silently. A deck that mistypes it gets the behaviour it had before
 * the attribute existed, which is the only failure mode worth having for a
 * timing hint: nothing about the deck breaks, it simply does not breathe.
 *
 * Pure and exported so the parse rule is unit-testable without booting a deck.
 */
export function pauseSeconds(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Seconds between SENTENCES of live narration — the breath a reader takes at
 * a full stop, which a chain of separately synthesized clips otherwise lacks.
 *
 * A default (0.25s) that can be overridden, and overridden to ZERO: the
 * slide's `data-narration-sentence-pause` wins when present (so "0" means
 * no pause, unlike pauseSeconds' absent-means-none), then the deck's
 * `narration.sentencePause`, then the default. Anything unparseable falls
 * through to the next tier rather than to silence, so a typo in a config
 * costs the default breath, not the feature.
 */
export const SENTENCE_PAUSE_S = 0.25;
/**
 * The built-in rhythm: half a second between builds, a full second before the
 * slide turns. A deck that says nothing breathes like a person reading it —
 * the pauses are opt-OUT ("0" on a slide, or 0 in the deck config), not
 * opt-in, because a deck that talks straight through its own punctuation is
 * the behaviour nobody asks for on purpose.
 */
export const BEAT_PAUSE_S = 0.5;
export const SLIDE_PAUSE_S = 1;
/**
 * Three tiers, one rule, every narration pause: the slide's attribute wins
 * when present (and "0" means zero), then the deck's `narration.<key>`,
 * then the built-in default. A value that does not parse falls through to
 * the next tier rather than to silence — a typo costs the default, never the
 * feature.
 */
export function pauseFor(attr, cfg, dflt) {
  if (attr !== undefined && attr !== null && String(attr).trim() !== '') {
    const n = Number(attr);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  if (typeof cfg === 'number' && Number.isFinite(cfg) && cfg >= 0) return cfg;
  return dflt;
}
export const sentencePauseFor = (attr, cfg) => pauseFor(attr, cfg, SENTENCE_PAUSE_S);

/**
 * Wire narration to a deck.
 *
 * `ctx` carries the engine's furniture (`root`, `stage`, `config`, `params`,
 * `printMode`, `toast`, `logOnly`, `debugLog`, `overlays`, `instance`) plus two
 * callbacks into chrome the engine owns and narration invalidates:
 * `syncSoundBtn` (the mute button in the controls) and `updateDebugState` (the
 * D panel's status line). `downloadFromUrl` is the engine's download helper,
 * shared with the transcript.
 *
 * `editBase` is a THUNK, not a string: the edit server's URL is only known
 * after editmode's probe answers, and editmode is built after this. It returns
 * the prefix to post to — **`''` for a same-origin server, which is the common
 * case and is not the same as absent** — or `null` when the deck is not being
 * authored, which is what sends the synthesized recorder's output back down the download path.
 */
/**
 * `config.narration` as a list of TRACKS.
 *
 * A string is one track; an array is passed through as authored. The string
 * form used to drop everything beside the directory — so
 * `narration: { files: 'voiceover', ext: 'wav' }` produced `{label, dir}` with
 * no `ext`, and the deck went looking for `slide-01.m4a`. That line is not a
 * hypothetical: it is what the synthesized recorder prints on its own done card and what
 * SPEC tells authors to write, so the documented way to play back a recording
 * resolved the wrong extension and failed as a missing file.
 *
 * `ext` and `segments` are read off the TRACK (`narrSet.ext`), which is why they
 * have to be copied onto the one this form builds rather than left on the
 * config object nothing consults.
 */
/**
 * Which FILE each runtime segment was written as. The tool↔runtime contract.
 *
 * These two split the same notes differently, and the difference is silent:
 * `notesSegs` (the runtime) keeps every part of the ⟨CLICK⟩ split, empties
 * included, because segment k must line up with build step k. `notesSegments`
 * (tools/voiceover.mjs, tools/deck-html.mjs) drops empties and gives up below
 * two, because it is naming files. So for `⟨CLICK⟩ A ⟨CLICK⟩ B` the runtime sees
 * three segments and the disk holds two files — and mapping step k to file k+1
 * plays the wrong beat over the wrong build with nothing to notice it by.
 *
 * Returns an array parallel to `segs` whose entry k is the 1-BASED file number
 * for that segment, or null where the segment produced no file. Returns null
 * when the tool would have produced no files at all, which is the signal to use
 * the whole-slide recording instead.
 *
 * Pure, and the single place either side may compute this.
 */
export function segmentFileIndex(segs) {
  // a segment of nothing but ⟨PAUSE⟩ (or audio tags) has no words to record, so no file
  const parts = (segs ?? []).map((t) => (hasWords(t) ? spoken(t) : ''));
  // the tool's own `parts.length > 1 ? parts : null` — one segment is not a
  // segmented slide, it is a slide
  if (parts.filter(Boolean).length < 2) return null;
  let file = 0;
  return parts.map((t) => (t ? ++file : null));
}

/**
 * The beats to capture for one slide, in order — the recording plan.
 *
 * The mic recorder's unit is a ⟨CLICK⟩ SEGMENT, not a build step, because the
 * files are per segment: a slide with three beats over one build writes three
 * files, and recording per step would write two and leave the third missing.
 * The step each beat is filmed at is `min(k, steps)`, which is where playback
 * puts it — surplus beats sit on the last step with nothing left to reveal.
 *
 * `file` is the 1-based file number from `segmentFileIndex`, or **null** for a
 * slide the tool would not have segmented at all (fewer than two beats with
 * words in them). That slide is one take, `slide-NN.wav`, exactly as the synthesized recorder and
 * tools/voiceover.mjs write it — a single-beat slide is not a segmented slide.
 *
 * Empty segments are dropped: `⟨CLICK⟩ A` is a beat before any words, and there
 * is nothing to read aloud for it.
 *
 * Pure, and the one place the recorder decides what it is recording.
 */
/**
 * Fold a name or a locale down to what somebody actually types.
 *
 * Accents go (nobody types the é in Amélie to find her), case goes, and `-`
 * becomes `_` so `fr-CA` and `fr_CA` are the same query. Everything the voice
 * filter compares passes through here, on both sides.
 */
const foldVoiceText = (s) => String(s ?? '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/-/g, '_')
  .toLowerCase();

/**
 * The picker's filter box, parsed. Terms are whitespace-separated and ANDed.
 *
 * A bare term matches the NAME OR THE LOCALE, because both are obvious first
 * attempts: somebody hunting a French voice types `fr`, and somebody hunting
 * Karen types `kar`, and a box that served only one of them would be wrong
 * half the time. `lang:fr` drops the name half for when the union is noisy —
 * `fr` alone also finds Fred and Frederik.
 */
export function parseVoiceQuery(query) {
  return foldVoiceText(query).split(/\s+/).filter(Boolean)
    .map((t) => (t.startsWith('lang:') ? { lang: t.slice(5) } : { any: t }))
    // `lang:` with nothing after it is somebody mid-type, not a filter that
    // should empty the list under them
    .filter((t) => t.lang !== '');
}

/** Does this voice survive the filter? An empty filter keeps everything. */
export function voiceMatches(name, locale, query, langs = []) {
  const terms = Array.isArray(query) ? query : parseVoiceQuery(query);
  if (!terms.length) return true;
  const n = foldVoiceText(name);
  const l = foldVoiceText(locale);
  // A locale term anchors — `lang:en` must not match `zh_HK` through some
  // stray "en" in the middle of a tag. A voice whose engine names its
  // languages (ElevenLabs: `['en', 'es']`) matches on those too.
  return terms.every((t) => (t.lang !== undefined
    ? l.startsWith(t.lang) || (langs ?? []).some((c) => c.startsWith(t.lang))
    : n.includes(t.any) || l.includes(t.any)));
}

/**
 * What the live voice's row says about language, for a deck that is not in
 * English: the language the engine is told, or that it is told none — a
 * French deck read by a voice nobody told is the thing worth seeing before
 * the room hears it. Nothing for an English deck, which is told nothing.
 */
export function liveLangNote(told, deck) {
  if (told) return ` · ${langName(told)}`;
  return deck && deck !== 'en' ? ` · not told the deck is ${langName(deck)}` : '';
}

/** A language code as a presenter reads it: 'es' → 'Spanish'. The code itself if the browser has no name for it. */
export function langName(code) {
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code; } catch { return code; }
}

/**
 * The languages ElevenLabs' multilingual voices speak, most-asked first — what
 * the language list offers beyond the ones the account's voices already
 * speak, so a deck translated into a language no voice of yours speaks still
 * has somewhere to go (the voice library).
 */
export const ELEVENLABS_LANGS = ['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'pl', 'ja', 'zh', 'ko', 'hi', 'ar',
  'ru', 'tr', 'sv', 'da', 'no', 'fi', 'cs', 'el', 'ro', 'hu', 'uk', 'id', 'ms', 'vi', 'fil', 'ta', 'bg', 'hr', 'sk'];

export function recordPlan(segs, steps = 0, displaySegs = segs) {
  const parts = (segs ?? []).map((t) => String(t ?? '').replace(/\s+/g, ' ').trim());
  const shown = (displaySegs ?? []).map((t) => String(t ?? '').trim());
  const index = segmentFileIndex(parts);
  // ⟨PAUSE⟩ stays in the text a reader is shown — it is their cue to hold —
  // but a beat of nothing else is not a take
  if (!index) {
    const text = parts.filter(Boolean).join(' ');
    return hasWords(text) ? [{ seg: 0, step: 0, file: null, text: shown[0] || text }] : [];
  }
  return parts
    .map((text, k) => (hasWords(text) ? { seg: k, step: Math.min(k, steps), file: index[k], text: shown[k] || text } : null))
    .filter(Boolean);
}

/**
 * One buffer of mic audio as the 16-bit little-endian PCM every other part of
 * this toolchain speaks: `stitchWav` frames it, tools/lipsync.mjs reads it,
 * tools/video.mjs muxes it, and every TTS engine already returns it.
 *
 * Clamped before scaling, because a Web Audio sample is nominally -1..1 and
 * genuinely is not: a hot input overshoots, and a bare `s * 32768` wraps at the
 * Int16 boundary — the loudest moment of a take turning into a burst of noise
 * exactly where it is most audible.
 */
export function floatToPcm16(samples) {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, Math.round(s * (s < 0 ? 32768 : 32767)), true);
  }
  return out;
}

/**
 * Where a recording should go, and what to call it in the picker.
 *
 * A TRACK IS A FOLDER. A deck carries as many as you have voices — four cloned
 * ones, the system voice, two takes of your own — and `N` is the switcher. So
 * the one thing a recorder must not do is write them all into the same place,
 * which is what a single `voiceover` default guaranteed: record a second voice
 * and the first was gone, with nothing said.
 *
 * The voice names the folder because it is the only thing that distinguishes
 * one take from another to the person doing it. `taken` is the folders that
 * already hold audio (the edit server can see them; the deck cannot), and a
 * collision takes the next free suffix rather than overwriting or refusing —
 * the proposal is editable on the card, so a wrong guess costs a keystroke.
 *
 * `root` is `voices`, or `voices-fr` for the French of a deck that has
 * another language beside it: two languages recorded in one voice never share
 * a folder. The edit server says which (it can see the other file).
 */
export function proposeTrack({ engine, voice, mine = false, root = 'voices' } = {}, taken = []) {
  const slug = (t) => String(t ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 40);
  const base = mine ? `${root}/me` : `${root}/${slug(voice) || slug(engine) || 'take'}`;
  const used = new Set(taken);
  let dir = base;
  for (let n = 2; used.has(dir); n++) dir = `${base}-${n}`;
  const nth = dir === base ? '' : `, take ${dir.slice(base.length + 1)}`;
  const label = mine
    ? `My voice${nth}`
    : `${voice || 'Narration'}${engine ? ` · ${engine}` : ''}${nth}`;
  return { dir, label };
}

export function narrationTracks(narration) {
  const f = narration?.files;
  if (!f) return [];
  if (Array.isArray(f)) return f;
  const track = { label: 'Narration', dir: f };
  // Only when authored: `undefined` here would still be `undefined` on the
  // track, but writing the keys unconditionally makes every track object look
  // like it opted in to something it never mentioned.
  if (narration.ext !== undefined) track.ext = narration.ext;
  if (narration.segments !== undefined) track.segments = narration.segments;
  return [track];
}

/**
 * The pure core of the recorder and the live voice, at module scope.
 *
 * These lived inside createNarration and nothing about them needed to: no
 * deck, no DOM, no state. What that cost was that the only way to assert any
 * of them was a browser harness — thirty-seven modes of one, at that. A
 * sentence boundary and a WAV header are unit tests, and now they are.
 */

// splitSentences lives in shared/sentences.mjs, shared with a video's subtitles.
export { splitSentences };

/**
 * What one build step SAYS, and where it holds (#560): the step's ⟨CLICK⟩
 * segments flattened into sentences, with the ⟨PAUSE⟩ markers counted around
 * them instead of spoken.
 *
 * `before[i]` / `after[i]` count the markers held before and after sentence
 * i; `bare` counts markers in a segment with no words to hang them on (a beat
 * that is nothing but a hold). `segStarts` marks the sentences that begin a
 * segment, as it always has; `segRuns` says which segment (an index into
 * `texts`) each run of sentences came from, so the recorder can cut beat files
 * without re-splitting the text a second, possibly different, way — on the
 * LAST step the list is every remaining segment (#350), and the flattening has
 * to be undone to write one file per segment. A segment with no sentences has
 * no run, which is exactly how `segmentFileIndex` numbers them: skipped, never
 * numbered.
 *
 * Markers are placed by `speechRuns` (shared/sentences.mjs); the ones a segment
 * leads with hold before its first sentence — after the build it narrates is
 * revealed, which is why they are `before` and not the previous segment's
 * `after`.
 */
export function stepPlan(texts) {
  const sentences = [], before = [], after = [], segStarts = new Set(), segRuns = [];
  let bare = 0;
  texts.forEach((t, k) => {
    const { lead, runs } = speechRuns(t ?? '');
    const from = sentences.length;
    let pending = lead;   // markers waiting for this segment's next sentence
    for (const run of runs) {
      const part = splitSentences(run.text);
      if (!part.length) { pending += run.pause; continue; }  // a run of bare punctuation
      for (const s of part) { sentences.push(s); before.push(0); after.push(0); }
      before[sentences.length - part.length] += pending;
      pending = 0;
      after[sentences.length - 1] += run.pause;
    }
    if (sentences.length > from) {
      segStarts.add(from);
      segRuns.push({ seg: k, from, count: sentences.length - from });
    }
    // markers with no sentence of their own segment to hold around: after the
    // step's words so far, or — with none — a hold of their own
    if (pending && sentences.length) after[sentences.length - 1] += pending;
    else bare += pending;
  });
  return { sentences, segStarts, segRuns, before, after, bare };
}

/**
 * The in-memory key for one live sentence — voice, style and the TEXT (#537).
 *
 * The position (`slide|step|index`) is kept for a human reading a debug log,
 * but it is the text's hash that decides a hit: a window that did not reload
 * after a notes edit (a second tab, a speaker window whose live-reload socket
 * died, a deck open from file:// while the source is edited) used to replay
 * the clip first fetched for that POSITION, transcript current and audio
 * stale — and a recording stitched from that window would have kept the old
 * clips. The on-disk clip cache (tools/tts-cache.mjs) keys by text already;
 * this brings the in-memory layer in line. One definition, exported: the
 * character's viseme/video caches and the recorder's stitching take the same
 * key from the same call.
 */
export function liveClipKey(sl, step, i, text, voice, style) {
  return `${sl}|s${step}|n${i}|${voice}|${style}|t${textHash(text)}`;
}
/**
 * What a synthesized recording actually cost, in one line: how many of its
 * clips came back from a cache and how many the engine was asked for (#565).
 *
 * The number people want before they do it again. A clip is REUSED whether it
 * was already in this window (the lookahead warmed it, or the deck played it)
 * or the bridge served it from its own disk cache — either way nothing was
 * billed. SENT is what reached the engine, and the spend is what the bridge
 * priced those at: `$0` on a free or offline engine (say, piper), never blank.
 * '' when nothing was voiced at all, which is the mic recorder's whole case.
 */
export function clipTallyLine({ reused = 0, sent = 0, cost = 0 } = {}, engine = null) {
  const clips = reused + sent;
  if (!clips) return '';
  const spend = cost > 0 ? `~$${cost.toFixed(cost < 0.01 ? 4 : 3)}` : '$0';
  return `${clips} clip${clips === 1 ? '' : 's'} · ${reused} reused · ${sent} sent to ${engine ?? 'the engine'} · ${spend}`;
}

/** FNV-1a over the normalized sentence — short, stable, no crypto needed. */
export function textHash(text) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  let h = 0x811c9dc5;
  for (let k = 0; k < s.length; k++) { h ^= s.charCodeAt(k); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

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
 */
export function notesPlain(node, { blocks = false } = {}) {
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
 * block (`notesTextToAside`), so opening and saving changes nothing.
 */
export function notesDraft(aside) {
  return notesPlain(aside, { blocks: true }).split(CLICK_MARK)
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
export function notesWithBeat(draft, seg, text) {
  const words = canonMarks(String(text ?? '')).trim();
  if (words.includes(CLICK_MARK)) return { why: 'a [click] moves a build, and the takes cannot follow it: change the split in the notes card (S), then record the slide again.' };
  if (!hasWords(words)) return { why: 'a beat needs words to read: to drop it, edit the notes card (S).' };
  const segs = String(draft ?? '').split(CLICK_MARK).map((t) => t.trim());
  if (!Number.isInteger(seg) || seg < 0 || seg >= segs.length) return { why: 'the notes changed under the recorder: close it and open it again.' };
  segs[seg] = words;
  return { text: writtenMarks(segs.join('\n\n⟨CLICK⟩\n\n').trim()), read: words.replace(/\s+/g, ' ').trim() };
}

/** `47s`, `1m05s` — how the recorder's progress line says how long it has been. */
export function fmtTime(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

/**
 * One RIFF/WAVE container round `chunks` of 16-bit mono PCM at `rate`.
 * A wrong field here is a file every player refuses; the header is 44 bytes
 * and every one of them is asserted in test/narration.test.mjs.
 */
export function stitchWav(chunks, rate) {
  const dataLen = chunks.reduce((n, c) => n + c.length, 0);
  const h = new DataView(new ArrayBuffer(44));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) h.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); h.setUint32(4, 36 + dataLen, true); w(8, 'WAVE');
  w(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
  h.setUint32(24, rate, true); h.setUint32(28, rate * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true);
  w(36, 'data'); h.setUint32(40, dataLen, true);
  return new Blob([h.buffer, ...chunks], { type: 'audio/wav' });
}

/**
 * A WAV the recorders wrote, read back: `{ rate, pcm }` for 16-bit mono PCM,
 * else null. Walks the chunks rather than assuming a 44-byte header, because
 * a beat file that was re-saved by an editor can carry a LIST chunk before
 * its data. What a partial re-record keeps of the beats it does not redo.
 */
export function wavPcm(buf) {
  const v = new DataView(buf);
  const id = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (buf.byteLength < 12 || id(0) !== 'RIFF' || id(8) !== 'WAVE') return null;
  let rate = 0, pcm16 = false;
  for (let o = 12; o + 8 <= buf.byteLength;) {
    const len = v.getUint32(o + 4, true);
    if (id(o) === 'fmt ' && len >= 16) {
      rate = v.getUint32(o + 12, true);
      pcm16 = v.getUint16(o + 8, true) === 1 && v.getUint16(o + 10, true) === 1 && v.getUint16(o + 22, true) === 16;
    } else if (id(o) === 'data') {
      if (!pcm16 || !rate) return null;
      return { rate, pcm: new Uint8Array(buf, o + 8, Math.min(len, buf.byteLength - o - 8)) };
    }
    o += 8 + len + (len & 1);
  }
  return null;
}

/** `?beats=3` or `3-4` → `{ from, to }`, 1-based and inclusive; anything else → null. */
export function beatSpan(text) {
  const m = /^(\d+)(?:-(\d+))?$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const from = Number(m[1]);
  const to = m[2] ? Number(m[2]) : from;
  return from >= 1 && to >= from ? { from, to } : null;
}

/** `seconds` of 16-bit mono silence at `rate` — the gap between beats. */
export const silencePcm = (rate, seconds) => new Uint8Array(2 * Math.round(rate * seconds));

/** Why the microphone would not open, said so a person can fix it. */
export function micWhy(e) {
  const n = e?.name ?? '';
  if (n === 'NotAllowedError' || n === 'SecurityError') {
    return 'the microphone was blocked. Allow it for this page (the ⚙ or 🎤 in the address bar), then open the recorder again from the V panel (My voice)';
  }
  if (n === 'NotFoundError' || n === 'OverconstrainedError') {
    return 'no microphone was found. Plug one in, or pick one as the system input, then open the recorder again from the V panel (My voice)';
  }
  if (n === 'NotReadableError') {
    return 'the microphone is busy — another app (a call, a recorder) is holding it. Close it and open the recorder again from the V panel (My voice)';
  }
  return `the microphone could not be opened (${escapeHtml(String(e?.message || n || e))}).`;
}


export function createNarration({
  root, stage, config, params, printMode, toast, logOnly, debugLog, overlays, instance, runtime,
  openedMidTalk = false, rangePicker = null, chapters = () => [],
  syncSoundBtn, updateDebugState, downloadFromUrl, editBase = () => null,
  editReady = () => Promise.resolve(), openWriting = () => null,
  editNotes = () => null, exportVideo = () => null,
}) {
  // estimated $ across live-bridge calls (the x-tts-cost response header);
  // the D panel reads it back through status()
  let ttsSpend = 0;
  // The CURRENT synthesized recording's tally (#565), or null between runs:
  // `seen` is the clip keys this run has already counted, so a sentence the
  // viseme pass asks for again is not counted twice. Per run, never the
  // session's cumulative `ttsSpend` — the question is what THIS take cost.
  let recTally = null;
  // ── narration (V) + picker (N) — SPEC PRESENTING ────────────────────────────────
  // Two sources, one V toggle. RECORDED: pre-rendered per-slide audio
  // (tools/voiceover.mjs, or the synthesized recorder below; config.narration.files = '<dir>' or
  // [{ label, dir, ext }, …] — ext defaults to 'm4a', the synthesized recorder recordings are
  // 'wav'). LIVE: synthesized on the fly per slide through the local bridge
  // (`decklight tts`) — pick a voice and, on an engine that can be told HOW
  // to say it (gemini, always; elevenlabs only on a tag model — v3, v4),
  // a delivery tone in the picker; responses are cached per (slide, voice,
  // style) and the next slide is prefetched while the current one plays. N
  // opens the picker (tracks → voices → tones → custom-tone input); choice
  // persists per deck.
  // the synthesized recorder, live voice only: downloads every slide's narration as slide-NN.wav
  // STITCHED FROM THE SENTENCE CACHE (already-heard clips are free; only
  // unheard sentences synthesize), so the deck can later run RECORDED with
  // that set instead of depending on the bridge.
  const narrKey = 'decklight-narration:' + location.pathname;
  // Same origin by convention (#520): a deck never spells a port. Served by
  // `open`, `/deck/tts` (and the sibling routes derived below) is proxied to the
  // voice bridge author started; opened from disk there is no origin to speak
  // of, and the bridge's own default port is the one thing left to assume. A
  // bridge answers no page directly (SPEC PRESENTING_VOICE), so from disk the
  // probe finds none and the deck plays its recorded tracks or the browser's
  // own voice. `narration.liveUrl` in the config still overrides both.
  const LIVE_URL = config.narration?.liveUrl
    ?? (/^https?:$/.test(location.protocol) ? `${location.origin}${EDIT_ROUTES.postTts.path}` : 'http://127.0.0.1:8787/tts');
  // keep in sync with tools/gemini-tts.mjs GEMINI_VOICES
  const GEMINI_VOICES = [
    ['Zephyr', 'bright'], ['Puck', 'upbeat'], ['Charon', 'informative'],
    ['Kore', 'firm'], ['Fenrir', 'excitable'], ['Leda', 'youthful'],
    ['Orus', 'firm'], ['Aoede', 'breezy'], ['Callirrhoe', 'easy-going'],
    ['Autonoe', 'bright'], ['Enceladus', 'breathy'], ['Iapetus', 'clear'],
    ['Umbriel', 'easy-going'], ['Algieba', 'smooth'], ['Despina', 'smooth'],
    ['Erinome', 'clear'], ['Algenib', 'gravelly'], ['Rasalgethi', 'informative'],
    ['Laomedeia', 'upbeat'], ['Achernar', 'soft'], ['Alnilam', 'firm'],
    ['Schedar', 'even'], ['Gacrux', 'mature'], ['Pulcherrima', 'forward'],
    ['Achird', 'friendly'], ['Zubenelgenubi', 'casual'], ['Vindemiatrix', 'gentle'],
    ['Sadachbia', 'lively'], ['Sadaltager', 'knowledgeable'], ['Sulafat', 'warm'],
  ];
  // What the bridge can ACTUALLY speak. We ship the Gemini roster because it is
  // also Chirp's, but the bridge may be running piper — one local model, not
  // thirty star names — and a picker offering 29 voices that silently do nothing
  // is a lie. /ping tells us; until it answers, the built-in roster stands.
  // Everything else of the bridge's is under its `/tts/` — on the bridge
  // itself and, served, on the deck's own origin — so each is the live URL
  // plus a word.
  const TTS = LIVE_URL.replace(/\/$/, '');
  const PING_URL = `${TTS}/ping`;
  const VOICES_INSTALL_URL = `${TTS}/voices/install`;
  // The bridge speaks with ONE engine, but it can be told to speak with another
  // (SPEC `NARRATION`) — so which one is a choice the deck can make, not just a
  // fact it reads. These two are the same route in its read and write forms.
  const ENGINES_URL = `${TTS}/engines`;
  // `?engine=` on the bridge's GETs: THIS tab's engine, never a switch of the
  // bridge — one bridge serves every tab, each on the engine its voice is on
  const forEngine = (url, name) => (name ? `${url}${url.includes('?') ? '&' : '?'}engine=${encodeURIComponent(name)}` : url);
  async function bridgeVoice({ engine, voice, voiceId, roster = false }) {
    const query = new URLSearchParams();
    if (voice) query.set('voice', voice);
    if (voiceId) query.set('voiceId', voiceId);
    if (roster) query.set('roster', '1');
    const r = await deckFetch(forEngine(`${TTS}/voice?${query}`, engine));
    const answer = await r.json().catch(() => null);
    if (!r.ok || !answer) throw new Error(answer?.error ?? 'the voice bridge could not identify the voice');
    return answer;
  }
  let liveVoices = GEMINI_VOICES;
  let liveStylable = true;  // only gemini takes a delivery instruction
  let liveAudioTags = false; // ElevenLabs v3/v4 act on [whispers]; any other voice has them taken out
  let liveEngine = null;
  // the language the bridge's engine is told with every sentence, or null
  let liveLang = null;
  let liveModel = null;   // what the bridge said it speaks with — an export voices with the same
  let liveCaveat = null;   // the engine's standing note — say's Siri hint rides here
  // Which collapsed voice shelves this OPEN of the picker has unfolded. Never
  // persisted, cleared on close: a tail of 140 foreign voices should be one
  // row again tomorrow.
  const narrExpanded = new Set();
  let livePing = null;
  // Did a bridge ever answer? `livePing` is a promise and Space cannot wait on
  // one: a keypress has to decide NOW whether this deck has a voice. So the
  // answer is recorded as it lands, and until it does an un-probed bridge
  // simply means Space keeps advancing — the honest reading of "we do not know
  // yet", and never a swallowed keypress.
  let liveFound = false;
  // The menu, and whether we have asked for it. Not cached across picker opens
  // like the roster is: a presenter who exported a key and restarted the bridge
  // must see that on the next open, not the answer from before they fixed it.
  let liveMenu = null;
  // The browser's own synthesizer, when it has one — the engine of last resort
  // (SPEC PRESENTING_BROWSER_VOICE)
  const browserSynth = () => (typeof speechSynthesis !== 'undefined' ? speechSynthesis : null);
  const onBrowser = () => liveEngine === BROWSER_ENGINE;
  function probeLive() {
    livePing ??= askBridge()
      // no bridge: the browser speaks, if it can — never instead of a bridge
      .then((p) => p ?? browserPing(browserSynth(), {
        deckLang: (document.documentElement.lang || '').toLowerCase().split('-')[0] || null,
      }))
      .then(async (p) => {
        if (!p) return null;
        liveFound = true;
        // A saved voice the LIVE bridge cannot speak is stale, not a choice: it
        // was picked for a different engine (the Gemini roster is the default,
        // and an ElevenLabs key knows none of those names). Sending it anyway
        // makes the first V a failure for a setting nobody remembers making, so
        // the roster wins and the first voice — for ElevenLabs, one of YOURS —
        // takes over. Said out loud, because a voice changing on its own is
        // exactly the kind of thing that should never be silent. adoptBridge
        // holds that rule, because a mid-session engine swap needs it too.
        adoptBridge(p);
        debugLog('tts', `bridge: ${p.engine} · ${p.model} · ${liveVoices.length} voice(s)`
          + (liveStylable ? '' : ' · no style'));
        return p;
      })
      .catch(() => null); // no bridge — the picker still works, V just warns
    return livePing;
  }
  /**
   * Ask the bridge about the engine this deck's live voice was picked on.
   *
   * A voice name belongs to an engine — `Alnilam` is Gemini's, an ElevenLabs
   * voice is yours — so the two are saved together, and the next session asks
   * for both: `/ping?engine=`. That NAMES the engine for this tab; it switches
   * nothing for anyone else. It used to switch the bridge (POST /engine), and
   * one bridge serves every tab — so a second tab restoring ITS engine on load
   * silently took the voice from the first. An engine this machine cannot run
   * any more (no key, no model) is said out loud, and the deck speaks with
   * what the bridge has.
   */
  async function askBridge() {
    // a voice saved on the browser's engine is not one to ask a bridge for
    const want = narrSet?.live && liveCfg.engine !== BROWSER_ENGINE ? liveCfg.engine : null;
    try {
      const r = await deckFetch(forEngine(PING_URL, want));
      if (r.ok) return await r.json();
      if (!want || r.status !== 409) return null;
      const j = await r.json().catch(() => ({}));
      const plain = await deckFetch(PING_URL).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      if (plain) toast(`${want}: ${j.why ?? j.error ?? 'unavailable'} — speaking with ${plain.engine}`, TOAST.long);
      return plain;
    } catch { return null; } // no bridge — the picker still works, V just warns
  }
  /**
   * Take on what the bridge just told us about itself.
   *
   * Shared by the /ping probe and by a swap, because a swap raises exactly the
   * same question a first probe does — is the voice we hold still speakable? —
   * and only more often. piper answers one voice, ElevenLabs answers yours, and
   * a name kept from the previous engine would fail on the next sentence.
   */
  function adoptBridge(p) {
    if (!p) return null;
    liveEngine = p.engine ?? null;
    liveModel = p.model ?? null;
    liveCaveat = typeof p.caveat === 'string' ? p.caveat : null;
    if (Array.isArray(p.voices) && p.voices.length) liveVoices = p.voices;
    liveStylable = p.stylable !== false;
    liveAudioTags = p.audioTags === true;
    liveLang = typeof p.lang === 'string' && p.lang ? p.lang : null;
    if (liveVoices.length && !liveVoices.some(([n]) => n === liveCfg.voice)) {
      const was = liveCfg.voice;
      liveCfg = { ...liveCfg, voice: liveVoices[0][0], defaultVoice: true };
      persistNarr();
      debugLog('tts', `voice ${was} is not on this bridge — using ${liveCfg.voice}`);
      if (narrSet?.live) toast(`voice ${was} → ${liveCfg.voice} (this bridge speaks its own roster)`, TOAST.short);
    }
    useLiveVoice();
    return p;
  }

  // Each built-in tone carries the same tone twice (shared/tone-cue.mjs): a
  // Gemini-shaped instruction, and a short cue for ElevenLabs, which reads a
  // bracketed tag rather than a prompt. toneStyle() picks the one the live
  // engine can act on.
  const toneStyle = ([, geminiText, tag]) => (liveEngine === 'elevenlabs' ? tag : geminiText);
  /**
   * The style the live voice speaks with NOW. A built-in tone is resolved
   * from its label every time, never from the text saved when it was picked:
   * a tone chosen on Gemini and then voiced by ElevenLabs used to go on
   * sending the Gemini sentence, cut to a forty-character fragment in front
   * of every line (#1005). A custom tone is what was typed.
   */
  const liveStyle = () => {
    const t = TONES.find(([label]) => label === liveCfg.tone);
    return t ? toneStyle(t) : (liveCfg.style ?? '');
  };
  /** Said once a session, the first time a tone will not reach ElevenLabs whole. */
  let toneCutSaid = false;
  const toneCut = (style) => (liveEngine === 'elevenlabs' && liveAudioTags ? cutNote(style) : null);
  const sayToneCut = () => {
    const note = toneCutSaid ? null : toneCut(liveStyle());
    if (!note) return;
    toneCutSaid = true;
    toast(`tone ${note}`, TOAST.long);
    debugLog('tts', `tone ${note}: ${liveStyle()}`);
  };
  const narrSets = [...narrationTracks(config.narration)];
  const LIVE_TRACK = { live: true };
  let liveCfg = { voice: 'Alnilam', tone: TONES[0][0], style: TONES[0][1], defaultVoice: true };
  /**
   * OFF until somebody picks, even on a deck that ships a recorded track.
   *
   * This used to be `narrSets[0]`, and a deck that merely CARRIED narration
   * arrived with it selected. That is the wrong default twice over. A deck is
   * opened to be read far more often than to be played, so the common case
   * paid for the rare one; and it made "chosen" indistinguishable from
   * "shipped", which is the distinction every other decision here needs —
   * ⎵ takes the key only once a voice is genuinely chosen (see voiceInPlay),
   * and it cannot tell a deliberate choice from a default it inherited.
   *
   * A track SAVED for this deck is a choice, and it is restored as one.
   */
  let narrSet = null;
  try {
    const saved = readJson(narrKey);
    if (saved?.live?.voice) { liveCfg = saved.live; narrSet = LIVE_TRACK; }
    else if (!saved?.off) {
      // `track` is the key a manifest track can also be named by; `dir` is what
      // every deck saved before manifests existed and still reads back
      const want = saved?.track ?? saved?.dir;
      const hit = narrSets.find((t) => trackKey(t) === want);
      if (hit) narrSet = hit;
    }
  } catch { /* ignore */ }
  let narrating = false, narrAudio = null;
  let recordedBeat = null;
  function showRecordedBeat() {
    if (character.mode !== 'off' && recordedBeat?.track === narrSet && recordedBeat.slide === instance.state.slide) {
      const { track, slide, segment, url, beat } = recordedBeat;
      character.attachAudio(narrAudio);
      character.beginSlide(track, slide, segment, url, beat);
    }
  }
  // voice speed — YouTube's ⇧< / ⇧> in 0.25× steps, clamped 0.25–2×,
  // persisted per deck; applies to live and recorded narration alike
  const narrRateKey = 'decklight-narr-rate:' + location.pathname;
  let narrRate = 1;
  try {
    const v = parseFloat(readPref(narrRateKey) ?? '');
    if (v >= 0.25 && v <= 2) narrRate = v;
  } catch { /* ignore */ }
  function changeNarrRate(delta) {
    narrRate = Math.round(Math.min(2, Math.max(0.25, narrRate + delta)) * 100) / 100;
    writePref(narrRateKey, String(narrRate));
    if (narrAudio) narrAudio.playbackRate = narrRate;
    toast(`voice speed ${narrRate}×`, undefined, { aside: true });
    debugLog('narr', `rate ${narrRate}×`);
    updateDebugState();
  }
  // Animated lip-synced character (SPEC PRESENTING): an overlay whose mouth follows
  // the narration. Live mode rides the sentence pipeline below (prefetch in
  // the lookahead worker, beginSentence per clip); recorded mode loads
  // slide-NN sidecar files. Chosen in the V panel (who is on screen).
  const showFaceKey = 'decklight-show-my-face';
  let showMyFace = readPref(showFaceKey) !== 'off';
  const placement = createFacePlacement(instance, config);
  const character = createCharacter({
    placement, currentBeat: () => instance.state,
    showFilmed: () => showMyFace,
    root, config, debugLog, toast, onModeChange: refreshWritePreview,
    async filmedSettingsFor(track, slide) {
      const known = knownOf(track);
      if (known?.faces) return known.faces.includes(slide) ? known : null;
      if (!track.dir) return null;
      const m = await loadManifest(track.dir + '/manifest.json').catch(() => null);
      return m?.slides?.[slide - 1]?.face === true ? m : null;
    },
  });
  // Make my portrait (V → Who is on screen): a few seconds from the camera become the
  // talking head's portrait, prepared and kept by the lip-sync bridge.
  const film = createFilmRecorder({
    root, bridge: character.bridge, debugLog,
    seconds: Number(config.narration?.character?.filmSeconds) || 8,
    onUse: ({ name, steady }) => {
      charProbed = false;
      character.probe().then(() => {
        const eng = character.bridgeInfo?.engines?.video?.includes('wav2lip') ? 'wav2lip' : character.bridgeInfo?.engines?.video?.[0];
        if (eng) character.setMode('video', { engine: eng, portrait: name });
        toast(`🎥 your talking head is “${name}”${steady ? '' : ' — your head moved, so the whole face is redrawn (softer): retake it holding still for a sharper one'}${narrating ? '' : ' · V starts narration'}`, steady ? 4000 : 9000);
      });
    },
  });
  overlays.register({ isOpen: film.isOpen, close: film.close, keydown: film.keydown });
  // liveClipKey (position, voice, style, and the sentence's text hash) →
  // PROMISE of a blob URL. Caching the promise (not the resolved URL) dedups
  // concurrent misses: the prefetch and a play (or the synthesized recorder's
  // pass) for the same sentence share one POST instead of racing two and
  // leaking the loser's blob URL. Failures evict themselves so a bridge
  // hiccup isn't cached forever. The text is in the key, so an edited
  // sentence is a miss and its untouched neighbours stay hits (#537).
  const liveCache = createLiveClipCache();
  let cacheVoice = null;
  let releaseLiveClip = null;
  let finishLiveAudio = null;
  let liveMediaAttached = false;
  function stopLiveClip() {
    if (finishLiveAudio) {
      narrAudio?.pause();
      finishLiveAudio();
      finishLiveAudio = null;
    }
    if (liveMediaAttached) {
      narrAudio?.removeAttribute?.('src');
      narrAudio?.load?.();
      liveMediaAttached = false;
    }
    releaseLiveClip?.();
    releaseLiveClip = null;
  }
  function notesText(sl) {
    const t = notesPlain(instance._sections?.[sl - 1]?.querySelector('aside.notes'));
    return spoken(t.replaceAll(CLICK_MARK, ' '));
  }
  // Build-synced narration: the ⟨CLICK⟩ markers that already segment the
  // notes for the speaker view segment the AUDIO too — segment k narrates
  // build step k (0 = arrival, before any build), exactly like a presenter
  // reading the notes and clicking between segments.
  function notesSegs(sl) {
    return notesSegsOf(instance._sections?.[sl - 1]?.querySelector('aside.notes'));
  }
  function notesDisplaySegs(sl) {
    return notesDisplaySegsOf(instance._sections?.[sl - 1]?.querySelector('aside.notes'));
  }
  const notesDraftOf = (sl) => notesDraft(instance._sections?.[sl - 1]?.querySelector('aside.notes'));
  const liveVoiceRequest = () => ({
    engine: liveEngine, model: liveModel, voice: liveCfg.voice, style: liveStyle(), audioTags: liveAudioTags,
  });
  // resolves { url, blob }: playback needs the object URL, the the synthesized recorder stitcher
  // needs the raw bytes — one cache serves both
  function synthLive(text, key, label, request, position) {
    // an audio tag is direction for a voice that can act on it; any other is
    // sent the words alone, and a sentence that was ONLY direction is no clip
    // (cached as nothing, so the prefetch window moves past it)
    if (!request.audioTags) text = stripAudioTags(text);
    if (!text || !text.trim()) {
      return liveCache.load(key, position, () => null);
    }
    // Counted once per clip, for the recording this call belongs to: a hit
    // here never reaches the bridge, so it is reuse; a miss is classified
    // when the bridge answers, by the header it sends.
    // The browser's voice has no clip to fetch: the sentence IS the clip, and
    // playLive speaks it. Nothing is billed and nothing can be stitched.
    if (request.engine === BROWSER_ENGINE) {
      return liveCache.load(key, position, () => ({ speech: text }));
    }
    const tally = recTally;
    const counts = tally && !tally.seen.has(key);
    if (counts) tally.seen.add(key);
    if (!liveCache.has(key)) {
      sayToneCut();
      const p = liveCache.load(key, position, async (ctl) => {
        const t0 = Date.now();
        try {
          // A sentence that does not answer in TTS_TIMEOUT_MS has failed
          // (#1253): one stuck connection used to hold a whole take for as
          // long as the browser kept it open — 7.5 minutes, once.
          const { res, blob } = await withTimeout((async () => {
            let res;
            try {
              res = await deckFetch(LIVE_URL, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ text, voice: request.voice, style: request.style,
                  ...(request.voiceId ? { voiceId: request.voiceId } : {}),
                  ...(request.engine ? { engine: request.engine } : {}) }),
                signal: ctl.signal,
              });
            } catch (e) {
              // no answer at all: the bridge is not there, or dropped us
              const err = e instanceof Error ? e : new Error(String(e));
              err.tts = true;
              throw err;
            }
            if (!res.ok) {
              const err = new Error(await res.text().catch(() => '') || String(res.status));
              err.status = res.status;
              throw err;
            }
            return { res, blob: await res.blob() };
          })(), TTS_TIMEOUT_MS, () => ctl?.abort());
          const cost = parseFloat(res.headers?.get?.('x-tts-cost') ?? '') || 0;
          if (cost) ttsSpend += cost;
          // The bridge says which clips it synthesized and which it replayed
          // from its own disk cache (`x-tts-cached`, tools/voiceover-server.mjs)
          if (counts) {
            if (res.headers?.get?.('x-tts-cached') === '1') tally.reused++;
            else { tally.sent++; tally.cost += cost; }
          }
          debugLog('tts', `${label} · ${request.voice} · ${text.length} chars → ${((Date.now() - t0) / 1000).toFixed(1)}s`
            + (cost ? ` · ~$${cost.toFixed(4)}` : ''));
          // a take whose length did not fit its text, sampled again by the
          // bridge (`x-tts-take`): named here with its slide, worth a listen
          const take = res.headers?.get?.('x-tts-take');
          if (take) debugLog('tts', `${label} · retried: ${decodeURIComponent(take)}`);
          return { url: URL.createObjectURL(blob), blob };
        } catch (e) {
          debugLog('tts', `${label} · ${request.voice} FAILED after ${((Date.now() - t0) / 1000).toFixed(1)}s`
            + `${e?.status ? ` · ${e.status}` : e?.timedOut ? ' · timed out' : ''} (${String(e.message || e)})`);
          throw e;
        }
      });
      p.catch(() => { if (counts) tally.seen.delete(key); }); // a retry counts again
      return p;
    }
    if (counts) tally.reused++;
    return liveCache.get(key);
  }
  // The live player's unit is a SENTENCE: each ⟨CLICK⟩ segment splits into
  // sentences and every sentence is its own TTS call and cache entry — so
  // the first audio of a beat arrives after one short synthesis, not after
  // the whole paragraph renders.
  /** Build steps this slide has: 0 = arrival, then one per `data-build` group. */
  const buildSteps = (sl) => (instance._records?.[sl - 1]?.groups.length ?? 0);

  /**
   * What step `step` of slide `sl` actually SPEAKS.
   *
   * Normally one segment — segment k narrates build step k. But a slide can
   * carry more ⟨CLICK⟩ markers than it has builds (#350), and the commonest
   * case is a slide with no `data-build` at all: one step, and every segment
   * after the first used to be dead text. Never synthesized, never spoken,
   * never mentioned — while the speaker view went on displaying it, so the
   * presenter read a cue the deck would never say.
   *
   * The surplus rides on the LAST step instead. There is nothing left to
   * reveal, so the marker becomes a beat rather than a build trigger — which is
   * the same call `tools/video.mjs` makes for a count that does not line up:
   * render the slide the old way rather than bake in a wrong sync. Speaking it
   * is what preserves the author's words; the warning below is what tells them
   * the two counts disagree.
   *
   * `segStarts` marks which sentences begin a folded segment, so the synthesized recorder
   * stitcher can put a segment-sized silence there rather than a sentence one —
   * a recorded take breathes exactly where the live one does. The ⟨PAUSE⟩
   * holds ride along as counts (stepPlan) — the sentences never contain one —
   * except on a voice that holds a `[pause]` itself (ElevenLabs v3/v4,
   * `audioTags`): there each is sent as that tag, inside the sentence, and
   * decklight holds nothing (`voicedPauses`).
   */
  function stepAudio(sl, step, audioTags = liveAudioTags) {
    const segs = notesSegs(sl);
    const beats = step < buildSteps(sl) ? [segs[step]] : segs.slice(step);
    return stepPlan(audioTags ? beats.map(voicedPauses) : beats);
  }
  const stepSentences = (sl, step) => stepAudio(sl, step).sentences;

  /**
   * Say once, per slide, that its notes ask for more beats than it has builds.
   *
   * The words are now spoken rather than dropped, so this is no longer a
   * report of lost content — but the two counts still disagree, and that is
   * nearly always an authoring slip worth seeing. It goes to the message log
   * (`I`) and the debug log, never a toast: it is a note about the deck, not
   * something the presenter must act on mid-sentence.
   */
  const warnedSegs = new Set();
  function warnSegOverflow(sl) {
    if (warnedSegs.has(sl)) return;
    const segs = notesSegs(sl).length;
    const steps = buildSteps(sl) + 1;
    if (segs <= steps) return;
    warnedSegs.add(sl);
    const msg = `slide ${sl}: ${segs} [click] segments but ${steps} build step${steps === 1 ? '' : 's'}`
      + ` — the last ${segs - steps} ${segs - steps === 1 ? 'is' : 'are'} spoken on the final step`;
    logOnly?.(msg);
    debugLog('narr', msg);
  }

  const voiceKey = (request) => JSON.stringify([request.engine, request.model, request.voiceId ?? request.voice, request.style, request.audioTags]);
  const sentenceKey = (sl, step, i, text, request = liveVoiceRequest()) =>
    JSON.stringify([voiceKey(request), liveClipKey(sl, step, i, text, request.voiceId ?? request.voice, request.style)]);
  function useLiveVoice() {
    const voice = voiceKey(liveVoiceRequest());
    if (cacheVoice !== voice) {
      cacheVoice = voice;
      liveCache.protect([]);
      liveCache.abortPending(voice);
    }
  }
  /**
   * The clip for sentence `i` of slide `sl`'s step `step`, synthesized or
   * cached.
   *
   * `text` is that sentence, for the callers that already hold the step's
   * sentence list — which every loop that walks a step does. Without it this
   * re-segments the whole slide to fetch ONE sentence, once per sentence.
   */
  function fetchLiveSentence(sl, step, i, text, request = liveVoiceRequest()) {
    const sentence = text ?? stepSentences(sl, step)[i] ?? '';
    const position = { slot: [sl, step, i].join(':'), voice: voiceKey(request) };
    return synthLive(sentence, sentenceKey(sl, step, i, sentence, request), `slide ${sl} seg ${step} #${i + 1}`, request, position);
  }
  // data-narration="hold": an interactive slide (quiz, exercise, live
  // demo) — narration plays whatever notes it has and builds still sync,
  // but the deck NEVER auto-advances off it; the presenter moves on
  // manually and narration resumes on the next slide.
  const narrationHolds = (sl) => instance._sections[sl - 1]?.dataset.narration === 'hold';
  // data-narration-pause="2": the same idea with an end to it — the slide
  // holds that many seconds after its last sentence before the deck moves on.
  // A diagram the room has to actually look at, a punchline, the beat before a
  // new section. `hold` wins on a slide carrying both: infinite beats finite.
  // Each pause resolves the same way (pauseFor): the slide's attribute, else
  // the deck's `narration: { slidePause, beatPause, sentencePause }`, else the
  // built-in default — 1s before the slide turns, 0.5s between builds, 0.25s
  // between sentences.
  const narrationPause = (sl) => pauseFor(
    instance._sections[sl - 1]?.dataset.narrationPause, config.narration?.slidePause, SLIDE_PAUSE_S);
  // data-narration-beat-pause="0.5": the same breath BETWEEN builds — each
  // bullet lands, holds, and only then does the voice reveal the next. The
  // slide-end pause never applied here: builds revealed the instant a beat's
  // audio ended, which reads as the deck talking over its own punctuation.
  // Honored at play time for live and recorded tracks alike — never baked
  // into a recording, exactly like its end-of-slide sibling.
  const beatPause = (sl) => pauseFor(
    instance._sections[sl - 1]?.dataset.narrationBeatPause, config.narration?.beatPause, BEAT_PAUSE_S);
  // data-narration-sentence-pause="0.5" · narration: { sentencePause } · 0.25s:
  // the breath between two sentences of one beat. See sentencePauseFor.
  const sentencePause = (sl) => sentencePauseFor(
    instance._sections[sl - 1]?.dataset.narrationSentencePause, config.narration?.sentencePause);
  // ⟨PAUSE⟩ in the notes (#560): a let-it-sink-in hold of TWO beats, so it
  // scales with the deck's own rhythm and a slide that says beat-pause "0"
  // says no holds either. Unlike the beat pause it sits INSIDE a beat, so a
  // recording bakes it (stitchSlideWav) while the live voice holds it here.
  const markerPause = (sl) => 2 * beatPause(sl);
  /**
   * Hold `seconds`, the way every narration pause holds: P stops the clock
   * rather than eating the wait (paused time is not spent time), and a stale
   * generation — manual navigation, V — ends it. Resolves false when the
   * caller must not go on.
   */
  async function holdFor(seconds, stale) {
    if (!(seconds > 0)) return !narrPaused && !stale();
    for (let left = seconds * 1000; left > 0;) {
      if (stale()) return false;
      const t0 = Date.now();
      await new Promise((r) => setTimeout(r, Math.min(150, left)));
      if (!narrPaused) left -= Date.now() - t0;
    }
    return !narrPaused && !stale();
  }
  // ── lookahead buffer ──────────────────────────────────────────────────
  // While live narration is ON, keep the next LIVE_LOOKAHEAD segments
  // synthesized in the background. Low priority by construction: ONE
  // buffer request in flight at a time (plus a small yield between calls),
  // so a foreground play never waits behind a burst — and since buffer and
  // playback share the promise cache, reaching a segment mid-synthesis
  // just awaits the same promise. The loop re-derives its window from the
  // CURRENT position each iteration, so navigation, voice/tone changes
  // (new cache keys) and toggling V off all just work; results land in the
  // (voice, tone) cache and the loop moves on to the next hole.
  const LIVE_LOOKAHEAD = 10; // sentences ahead of the playhead
  const BUFFER_WORKERS = 3;  // parallel low-priority synths
  let bufferGen = 0;
  // the next `count` sentences from the current position, inclusive of the
  // current segment (its unspoken sentences matter), across slide boundaries
  function upcomingSentences(count) {
    const out = [];
    let sl = instance.state.slide;
    let step = instance.state.step;
    if (!sl) return out;
    while (out.length < count && sl <= instance.state.totalSlides) {
      const max = buildSteps(sl);
      for (; step <= max && out.length < count; step++) {
        // stepSentences, not `segs[step]`: the last step may carry more than
        // its own segment, and a lookahead that under-counted would leave the
        // folded sentences to synthesize one at a time as they are reached.
        // The sentences ride along: the key needs their text, and this is
        // the one segmentation of the step for the whole window.
        const sentences = stepSentences(sl, step);
        for (let i = 0; i < sentences.length && out.length < count; i++) out.push([sl, step, i, sentences[i]]);
      }
      sl += 1;
      step = 0;
    }
    return out;
  }
  async function fillLiveBuffer() {
    const gen = ++bufferGen; // newest fill wins; stale workers exit
    const failures = new Set();
    const worker = async () => {
      while (gen === bufferGen && narrating && narrSet?.live) {
        // find+start is synchronous within a worker's turn, and synthLive
        // registers the promise before awaiting — workers never double-fetch
        const window = upcomingSentences(LIVE_LOOKAHEAD).map((parts) => ({ parts, key: sentenceKey(...parts) }));
        liveCache.protect(window.map(({ key }) => key));
        const hole = window.find(({ key }) => !failures.has(key) && !liveCache.has(key));
        if (!hole) return; // window full — the next slide/build event re-arms
        const { parts: [sl, step, i, text], key } = hole;
        try {
          const clip = await fetchLiveSentence(sl, step, i, text);
          if (gen !== bufferGen) return;
          // the character's lip-sync data prefetches through the SAME
          // window: hand the sentence's audio promise to the controller so
          // visemes/video for the next 10 sentences warm alongside the voice
          if (character.mode !== 'off' && !onBrowser()) {
            character.prefetchSentence(key, Promise.resolve(clip), stripAudioTags(text));
          }
        } catch {
          failures.add(key); // keep this window moving; playback can retry the failed sentence
        }
        await new Promise((r) => setTimeout(r, 30)); // yield to foreground
      }
    };
    await Promise.all(Array.from({ length: BUFFER_WORKERS }, worker));
  }

  // When a segment finishes, reveal the next build; after the last step,
  // move to the next slide. Guarded on (slide, step) so any manual
  // navigation mid-clip silently wins over the pending advance.
  // ONE generation counter for every audio chain, live or recorded. The modes
  // are mutually exclusive at any instant, and sharing the counter is what
  // makes a track switch cancel whatever was in flight — two counters would
  // leave each mode blind to the other's cancellation, which is exactly the
  // bug that appears when the V picker swaps live→recorded mid-sentence.
  let segGen = 0; // cancels pending silent-beat timers and stale onended
  let narrPaused = false;     // P — freezes audio, captions and auto-advance
  let chainActive = false; // a chain (sentences or segment files) is running for chainGen
  let chainGen = 0;
  // Which position the shared element's src was loaded FOR: the chain
  // generation and the slide. A paused element is only resumed mid-file when
  // it still belongs to what is on screen — after navigating while paused it
  // holds the slide you LEFT, and resuming it would play that file before the
  // new position's chain swaps it out (#925). The generation covers every
  // chain (each step bumps it); the slide covers a whole-slide track, whose
  // file spans the slide's builds and whose navigation bumps nothing.
  let narrAudioAt = null;
  const positionKey = () => `${segGen}:${instance.state.slide}`;
  function toggleNarrPause() {
    if (!narrating) { toast('narration is off — ⎵ starts it'); return; }
    narrPaused = !narrPaused;
    if (narrPaused) {
      narrAudio?.pause();
      if (onBrowser()) browserSynth()?.pause();
      // Chrome stays paused even with nothing speaking — the next sentence
      // would queue silent — so resuming always resumes, then re-arms as usual
    } else if (onBrowser() && (browserSynth()?.resume(), browserSynth()?.speaking)) {
      // mid-sentence: the chain is still waiting on this utterance
    } else if (narrAudio?.src && narrAudio.paused && !narrAudio.ended && narrAudioAt === positionKey()) {
      // resume mid-sentence — or start a file parked by navigating while paused
      narrAudio.play().catch(() => { /* autoplay policy */ });
    } else if (!chainActive) {
      // nothing parked for this position (paused on a silent beat, or the
      // element still holds the slide you left) — re-arm whichever track is on
      playSlideFile();
    } // else: the parked chain's pause-gate resumes on its own
    toast(narrPaused ? '⏸ narration paused — ⎵ resumes' : '▶ narration resumed');
    debugLog('narr', narrPaused ? 'paused' : 'resumed');
    updateDebugState();
  }
  /** Which kind of chain is entitled to advance the deck right now. */
  const modeNow = () => (narrSet?.live ? 'live' : narrSet ? 'file' : null);

  /**
   * The audio finished — move the deck the way a presenter would.
   *
   * `mode` is the chain declaring WHICH playback armed this advance, and the
   * staleness guard compares it against the mode that holds the deck NOW. That
   * replaces the old `!narrSet?.live` clause, which did double duty: it made
   * this function inert for recorded tracks (gone on purpose — recorded chains
   * may drive builds now) and it killed a live chain whose pending advance
   * survived a switch to a recorded track (kept, as the mode comparison — a
   * chain from the mode you switched away from must not move the deck the mode
   * you switched to is standing on). The shared segGen bump does the same job;
   * both stay, because the guard states the invariant where a counter three
   * functions away merely implies it.
   *
   * `endOfSlide` says the audio that just finished was the WHOLE slide, not one
   * step's segment — the recorded track's case for a slide with builds but no
   * ⟨CLICK⟩ in its notes. Stepping into the builds there would replay nothing
   * (there are no more files), so the advance skips to the next slide, the same
   * call tools/video.mjs makes when it renders such a slide at LAST_STEP.
   */
  async function advanceFrom(sl, step, { mode = 'live', endOfSlide = false } = {}) {
    const gen = segGen;
    const stale = () => gen !== segGen || !narrating || modeNow() !== mode
      || instance.state.slide !== sl || instance.state.step !== step;
    if (narrPaused || stale()) return;
    // The hold both pauses share. Waited rather than slept through: P must
    // HOLD it, not eat it — a bare timer firing while paused would come back
    // to the narrPaused guard and drop the advance on the floor, leaving the
    // deck parked when the presenter resumes. Same shape as the sentence
    // chain's pause gate, and the same segGen guard as the silent beats,
    // so manual navigation mid-pause still wins. Paused time is not spent
    // time: the hold stops with the deck and picks up where it left off,
    // rather than quietly running out behind a ⏸. Returns false when the
    // wait went stale and the caller must not advance.
    const held = async (seconds, what) => {
      if (seconds > 0) debugLog('narr', `slide ${sl} — holding ${seconds}s before ${what}`);
      return holdFor(seconds, stale);
    };
    const rec = instance._records[sl - 1];
    if (!endOfSlide && step < (rec ? rec.groups.length : 0)) {
      if (!(await held(beatPause(sl), 'the next build'))) return;
      instance.next();
      return;
    }
    // a preview is of one slide: it ends where the slide does
    if (previewOf != null) {
      const mine = previewOf === sl;
      previewOf = null;
      if (mine) {
        stopNarration(`preview of slide ${sl} over · ⎵ plays on from here, V changes it`);
        // previewed from the export's round trip: back in the panel, with its way back
        if (workspaceTab) renderNarr(narrView);
        else if (previewBack) openNarrPicker('tracks');
        return;
      }
    }
    if (narrationHolds(sl)) return;
    // The talk is over. Said, and the voice handed back — it used to stay
    // "on" in silence, and P then read as the thing that was broken.
    if (sl >= instance.state.totalSlides) return stopNarration(END_OF_TALK);
    if (!(await held(narrationPause(sl), 'the next slide'))) return;
    instance.goto(sl + 1, 0);
  }
  const END_OF_TALK = '🔚 end of the talk — narration off · Home goes back to the start';
  /**
   * Is there anything for the live voice to say from (sl, step) to the end of
   * the deck? Pressing P on the last build of the last slide used to switch
   * the voice "on" and then say nothing, for ever.
   */
  function liveLeft(sl, step) {
    for (let s = sl; s <= instance.state.totalSlides; s++) {
      if (!notesText(s)) continue;
      for (let st = s === sl ? step : 0; st <= buildSteps(s); st++) {
        if (stepAudio(s, st).sentences.length) return true;
      }
    }
    return false;
  }
  async function playLive() {
    const sl = instance.state.slide, step = instance.state.step;
    const gen = ++segGen;
    stopLiveClip();
    useLiveVoice();
    if (!sl) return;
    // a sentence from the position we just left is still in the speakers:
    // the clip path replaces its src, the browser has to be told
    if (onBrowser()) browserSynth()?.cancel();
    fillLiveBuffer(); // (re-)arm the lookahead from the new position
    if (!notesText(sl)) {
      if (narrationHolds(sl)) { debugLog('narr', `hold on slide ${sl} — manual advance`); return; }
      // nothing to say on this slide at all — skip it after a short beat
      setTimeout(() => {
        if (gen !== segGen || !narrating || !narrSet?.live) return;
        if (instance.state.slide !== sl) return;
        if (sl < instance.state.totalSlides) instance.goto(sl + 1, 0);
        else stopNarration(END_OF_TALK);
      }, 400);
      return;
    }
    warnSegOverflow(sl);
    const { sentences, before, after, bare } = stepAudio(sl, step);
    const stale = () => gen !== segGen || !narrating || !narrSet?.live || instance.state.slide !== sl || instance.state.step !== step;
    if (!sentences.length) {
      // a build beat with no words — reveal the next step after a pause, or
      // after the hold its ⟨PAUSE⟩ markers ask for
      if (!bare) { setTimeout(() => { if (gen === segGen) advanceFrom(sl, step); }, 600); return; }
      chainGen = gen;
      chainActive = true;
      try {
        if (await holdFor(bare * markerPause(sl), stale)) await advanceFrom(sl, step);
      } finally {
        if (chainGen === gen) chainActive = false;
      }
      return;
    }
    // speak the segment SENTENCE BY SENTENCE: each sentence is one cached
    // clip (short time-to-first-audio), the caption follows the spoken
    // sentence, and the build advances only after the segment's last one
    chainGen = gen;
    chainActive = true;
    let spoke = 0;
    let saidTimeout = false;
    try {
      for (let i = 0; i < sentences.length; i++) {
        while (narrPaused) { // P holds the chain between sentences too
          if (stale()) return;
          await new Promise((r) => setTimeout(r, TIMER.pausePoll));
        }
        if (stale()) return;
        // ⟨PAUSE⟩ at the head of the beat: the build has landed, let it sit
        if (before[i] && !(await holdFor(before[i] * markerPause(sl), stale))) return;
        const key = sentenceKey(sl, step, i, sentences[i]);
        const release = liveCache.hold(key, 'playback');
        releaseLiveClip = release;
        let clip;
        try {
          clip = await fetchLiveSentence(sl, step, i, sentences[i]);
        } catch (err) {
          release();
          if (stale()) return;
          if (err?.timedOut && i < sentences.length - 1) {
            if (!saidTimeout) toast('The voice did not answer in time. Continuing with the next sentence.');
            saidTimeout = true;
            continue;
          }
          // The VOICE IS THE CLOCK. If it cannot speak, the deck must not keep
          // moving: auto-advancing in silence would walk the talk past slides
          // nobody has heard, and the presenter — watching the slides, not the
          // console — would have no idea why. Stop, and say what happened.
          debugLog('narr', `sentence failed (slide ${sl} seg ${step} #${i + 1}) — narration stopped`);
          stopNarration(liveFailure(err));
          return;
        }
        if (stale() || !clip) { release(); if (stale()) return; continue; }
        const said = stripAudioTags(sentences[i]);
        setCaption(said); // captions follow the voice, not the notes — and a tag is not a word
        let blocked = false;
        if (clip.speech != null) {
          // The browser's own voice: no clip and no element, the sentence goes
          // straight to the speakers — and there is no sound for lip-sync to read
          try {
            await speakSentence(browserSynth(), SpeechSynthesisUtterance, { text: clip.speech, voice: liveCfg.voice, rate: narrRate });
          } catch (err) {
            if (stale()) { release(); return; }
            if (!String(err?.message ?? err).endsWith('not-allowed')) {
              debugLog('narr', `browser voice failed (slide ${sl} seg ${step} #${i + 1}) — narration stopped`);
              stopNarration(liveFailure(err));
              return;
            }
            blocked = true;
          }
          if (stale()) return;
        } else {
          narrAudio ??= new Audio();
          // character is strictly opt-in: with mode 'off' narration runs with
          // zero lip-sync footprint. When on, begin* is fire-and-forget —
          // audio never waits on lip-sync; a late timeline lands mid-sentence
          // and the fallback animates until it does.
          if (character.mode !== 'off') {
            character.attachAudio(narrAudio);
            character.beginSentence(key, clip, said, { slide: sl, beat: step + 1 });
          }
          // Both handlers cleared BEFORE the src moves: narrAudio is one shared
          // element across live and recorded playback, and a handler left behind
          // by the other mode fires against this mode's audio. The recorded
          // path's onerror surviving into a live sentence would report a bridge
          // clip as a missing file; a stale onended is a promise resolved by an
          // ending it was never waiting for.
          narrAudio.onended = null;
          narrAudio.onerror = null;
          narrAudio.src = clip.url;
          liveMediaAttached = true;
          narrAudioAt = positionKey();
          narrAudio.playbackRate = narrRate;
          const ended = await new Promise((done) => {
            finishLiveAudio = () => done(false);
            narrAudio.onended = () => done(true);
            narrAudio.play().catch(() => { blocked = true; done(true); });
          });
          if (ended && releaseLiveClip === release) finishLiveAudio = null;
        }
        release();
        if (releaseLiveClip === release) releaseLiveClip = null;
        if (stale()) return;
        if (blocked) {
          // the browser refused to play unprompted — the audio exists, so this
          // is one click away, and the deck waits rather than running on mute
          stopNarration('🔇 the browser blocked audio — click the deck once, then V — the slides wait for the voice');
          return;
        }
        spoke++;
        // The breath at the full stop. Between sentences only — the beat and
        // slide pauses own what comes after the last one — and gated exactly
        // like them, so P holds it and a keypress mid-breath wins.
        // A ⟨PAUSE⟩ after this sentence holds on top of it — and after the
        // LAST one too, before the beat pause, which is the author's to spend.
        const hold = (i < sentences.length - 1 ? sentencePause(sl) : 0) + after[i] * markerPause(sl);
        if ((i < sentences.length - 1 || hold > 0) && !(await holdFor(hold, stale))) return;
      }
      if (stale()) return;
      // Nothing spoken, but words to speak: the audio never played, so the deck
      // must not move on. (A segment with no words at all is a legitimate silent
      // beat and still advances.)
      if (!spoke && sentences.length) {
        stopNarration('🔇 the voice did not play — auto-advance stopped · press the tilde key for messages');
        return;
      }
      // awaited, so chainActive stays true across the slide's pause — P
      // during the beat then parks THIS chain (which resumes on its own)
      // instead of looking like nothing is running and re-speaking the slide.
      await advanceFrom(sl, step);
    } finally {
      if (chainGen === gen) chainActive = false;
    }
  }
  // What went wrong, in the presenter's words — and what to do about it. The
  // bridge throws the HTTP status; a dead bridge throws a TypeError from fetch.
  function liveFailure(err) {
    const s = String(err?.message ?? err);
    if (err?.timedOut) return '🔇 the voice did not answer in time — auto-advance stopped';
    if (s.startsWith('browser:')) {
      return `🔇 the browser's voice failed (${s.slice(9).trim()}) — auto-advance stopped · press the tilde key for messages`;
    }
    if (s.startsWith('429')) {
      return '🔇 voice quota exceeded (429) — auto-advance stopped · a free engine: decklight <deck> --tts-engine chirp';
    }
    if (/^\d{3}/.test(s)) {
      return `🔇 voice bridge error ${s.slice(0, 3)} — auto-advance stopped · press the tilde key for messages`;
    }
    return '🔇 voice bridge unreachable — auto-advance stopped · open the deck with: decklight <deck.html>';
  }
  // ── manifest tracks — SPEC PRESENTING ────────────────────────────────────────────
  // A track can NAME its files instead of living in a directory. That is the
  // whole of what presigned hosting needs: the signature rides in each file's
  // query string, which a `dir` prefix has nowhere to put. See voicetrack.js.
  const manifests = new Map();           // url -> promise of the parsed manifest
  const resolvedManifests = new Map();   // url -> data, for callers that cannot await
  const badManifests = new Set();        // asked once, failed; not re-asked on every re-render
  let loaded = null;                     // { track, data } for the selected manifest track

  /**
   * A recorded file `decklight bundle --audio` carried inside the deck, by the
   * URL this track would otherwise play — so a bundle sent alone still speaks.
   * Decoded once into a blob URL: a media element and the character's fetch
   * both take one, and it is a short key where the data: URI is megabytes.
   */
  const bundledAudios = new Map();
  function bundledAudio(url) {
    if (!url) return url;
    if (bundledAudios.has(url)) return bundledAudios.get(url);
    let out = url;
    for (const el of document.querySelectorAll('script[type="application/json"][data-decklight-audio]')) {
      if (el.getAttribute('data-decklight-audio') !== url) continue;
      try {
        const m = /^data:([^;,]+);base64,(.*)$/s.exec(JSON.parse(el.textContent));
        if (m) {
          const bin = atob(m[2]);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          out = URL.createObjectURL(new Blob([bytes], { type: m[1] }));
        }
      } catch { /* a damaged block plays the path, which says what is missing */ }
      break;
    }
    bundledAudios.set(url, out);
    return out;
  }
  /** A manifest `decklight bundle` inlined, because fetch is dead on file://. */
  function bundledManifest(url) {
    for (const el of document.querySelectorAll('script[type="application/json"][data-decklight-voices]')) {
      if (el.getAttribute('data-decklight-voices') !== url) continue;
      try { return JSON.parse(el.textContent); } catch { return null; }
    }
    return null;
  }
  function loadManifest(url) {
    if (!manifests.has(url)) {
      const inline = bundledManifest(url);
      manifests.set(url, inline ? Promise.resolve(inline)
        : deckFetch(url)
          .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
          // a bucket hiccup must not be cached forever — evict, so V retries
          .catch((e) => { manifests.delete(url); throw e; }));
      manifests.get(url).then((d) => resolvedManifests.set(url, d)).catch(() => { /* reported at use */ });
    }
    return manifests.get(url);
  }
  /**
   * The ☁ row's small print: where the audio lives, and for how long.
   *
   * The picker is the natural place to learn a track has days left rather than
   * hours — so opening it fetches what it needs and re-renders when the answer
   * lands, the same shape as the character view probing its bridge.
   */
  function manifestFlavor(t) {
    const data = resolvedManifests.get(t.manifest);
    if (!data) {
      if (badManifests.has(t.manifest)) return 'hosted — the voice list did not load';
      loadManifest(t.manifest)
        .catch(() => badManifests.add(t.manifest))
        .then(() => { if (narrEl && narrView === 'tracks') renderNarr('tracks'); });
      return 'hosted — checking…';
    }
    const exp = expiryState(data);
    if (!exp.at) return 'hosted · no expiry';
    return exp.expired
      ? `EXPIRED ${stampOf(exp.at)} — re-sign to play`
      : `signed · ${timeLeft(exp.msLeft)}`;
  }
  /**
   * Fetch the selected track's manifest and check its signatures BEFORE the
   * first clip, the same posture as probing the live bridge: finding out from
   * a failed slide is finding out too late. Returns false having already said
   * why, so the caller just stops.
   */
  async function ensureTrack() {
    const track = narrSet;
    if (track?.dir && !knownOf(track)) {
      await readFaceTrack(track);
      if (track !== narrSet) return false;
    }
    syncCamera();
    if (!narrSet || narrSet.live || !narrSet.manifest) {
      loaded = null;
      drivesBuilds = resolveDrivesBuilds();
      return true;
    }
    if (loaded?.track !== narrSet) {
      try {
        loaded = { track: narrSet, data: await loadManifest(narrSet.manifest) };
      } catch (e) {
        loaded = null;
        stopNarration(`🔇 could not load the voice list for “${narrSet.label}”`
          + ` (${narrSet.manifest} — ${e.message}) — auto-advance stopped`);
        return false;
      }
    }
    const exp = expiryState(loaded.data);
    if (exp.expired) {
      stopNarration(`🔇 the signed voices for “${narrSet.label}” expired ${stampOf(exp.at)}`
        + ` — auto-advance stopped · re-sign: ${resignCommand(loaded.data)}`);
      return false;
    }
    drivesBuilds = resolveDrivesBuilds();
    return true;
  }

  /**
   * Does THIS track carry per-segment audio — the files that let a recording
   * pace the builds instead of the presenter?
   *
   * Answered ONCE per track, here, and never by probing per slide. A HEAD
   * request would be wrong in exactly the deployments this must not break:
   * `fetch` is dead on `file://` (which is why bundledManifest exists at all),
   * and a `dir` pointing at a public bucket works today *precisely because*
   * <audio> does no CORS preflight — a probe against that bucket fails without
   * CORS headers and would report "no segments" for a track that has them. And
   * a media element cannot report an HTTP status, so a 404 is indistinguishable
   * from silence anyway.
   *
   * The ladder, in order:
   *   1. `segments: false` — never. The escape hatch for a folder holding stale
   *      slide-NN-KK files from an earlier recording.
   *   2. a manifest that declares them. Already written by tools/voiceover.mjs,
   *      already inlined by `decklight bundle`, already read by tools/video.mjs
   *      — no new config and no new I/O.
   *   3. a directory track that opted in with `segments: true`. Opt-in because
   *      the runtime cannot see the folder and must not guess — and because a
   *      the synthesized recorder track must NOT become self-driving by accident: stitchSlideWav
   *      bakes `data-narration-pause` into the WAV, and advanceFrom honours the
   *      same pause again, so every beat would play twice.
   *   4. otherwise no — today's behaviour, byte for byte.
   */
  function resolveDrivesBuilds() {
    segFallback.clear();
    if (!narrSet || narrSet.live) return false;
    if (narrSet.segments === false) return false;
    if (narrSet.manifest) {
      const data = loaded?.data;
      const slides = data?.slides ?? [];
      const signed = Boolean(expiryState(data).at);
      // A SIGNED manifest that advertises segments is advertising audio
      // tools/publish-voices.mjs never uploaded — it walks slides[i].file only
      // and spreads the rest of the entry through untouched. Those segments
      // would 403 on every beat, so they are only believed when each carries
      // its own signed url.
      return slides.some((e) => Array.isArray(e?.segments) && e.segments.length
        && (!signed || e.segments.every((sg) => sg?.url)));
    }
    return narrSet.segments === true;
  }
  // Per-slide, cleared with the track: a slide whose FIRST segment could not be
  // played falls back to its whole-slide file and stays there, rather than
  // re-failing on every step.
  const segFallback = new Set();
  let drivesBuilds = false;

  /**
   * The audio files step `step` of slide `sl` plays, in order — or null when
   * this slide has none and the whole-slide file should play instead.
   *
   * The recorded twin of `stepAudio`, fold and all: on the LAST step it returns
   * every remaining segment rather than one, so the surplus a slide carries
   * beyond its build count is chained back to back (#350). That is why this
   * needs no `segments.length === builds + 1` equality guard where
   * tools/video.mjs has one — video cannot chain within a single still, and the
   * player can.
   *
   * An empty array is a legitimate silent beat, exactly as in playLive.
   */
  function stepFiles(sl, step) {
    if (!drivesBuilds || segFallback.has(sl)) return null;
    const segs = notesSegs(sl);
    const index = segmentFileIndex(segs);
    if (!index) return null;
    const last = step >= buildSteps(sl);
    const from = Math.min(step, index.length);
    const files = (last ? index.slice(from) : index.slice(from, from + 1))
      .filter((n) => n !== null)
      // The NUMBER travels with the url, not just the url: the character's
      // viseme sidecar is named after it (slide-NN-KK.visemes.json), and
      // deriving it back out of a signed url is not possible at all.
      .map((n) => ({
        file: n,
        url: bundledAudio(narrSet.manifest
          ? manifestSegmentUrl(loaded?.data, narrSet.manifest, sl, n)
          : `${narrSet.dir}/slide-${String(sl).padStart(2, '0')}-${String(n).padStart(2, '0')}.${narrSet.ext ?? 'm4a'}`),
      }));
    // A manifest that ran out of segments is the authority saying this slide
    // was recorded whole — not an error, just a different shape.
    return files.every((f) => f.url) ? files : null;
  }
  /** Where slide n plays from, for either kind of track — null for silence. */
  /**
   * The audio files a beat-paced track plays from (sl, step) to the end of the
   * next slide — what a talking head with no clips beside the track asks the
   * bridge for ahead of time, in playing order.
   */
  function upcomingFiles(sl, step) {
    const urls = [];
    for (const s of [sl, sl + 1]) {
      if (s > instance.state.totalSlides || !notesText(s)) continue;
      for (let st = s === sl ? step : 0; st <= buildSteps(s); st++) {
        const files = stepFiles(s, st);
        if (files === null) { const u = slideFileUrl(s); if (u) urls.push(u); break; }
        urls.push(...files.map((f) => f.url));
      }
    }
    return [...new Set(urls)];
  }
  function slideFileUrl(n, track = narrSet, manifest = loaded?.data) {
    if (track.manifest) return bundledAudio(manifestSlideUrl(manifest, track.manifest, n));
    // state.slide and the files are BOTH 1-based (slide-01 = first section).
    // ext defaults to the pre-render tool's .m4a; the synthesized recorder-recorded sets are .wav.
    return bundledAudio(`${track.dir}/slide-${String(n).padStart(2, '0')}.${track.ext ?? 'm4a'}`);
  }
  /**
   * The router. Three shapes of track, one entry point — every caller
   * (`slide`, `build`, V, the picker) goes through here and none of them needs
   * to know which shape is selected.
   */
  function playSlideFile() {
    if (!instance.state.totalSlides) {
      if (narrating) stopNarration();
      return;
    }
    if (!narrSet) return;
    if (narrSet.live) return playLive();
    bufferGen++;
    stopLiveClip();
    liveCache.protect([]);
    liveCache.abortPending();
    if (drivesBuilds) return playRecorded();
    return playWholeSlide();
  }

  /**
   * One file for the whole slide — the recorded track decklight has always
   * played, unchanged.
   *
   * `selfDriving` is the one addition: a track whose segments pace the deck
   * still meets slides that were recorded whole (no ⟨CLICK⟩ in the notes, or a
   * manifest that lists no segments for them). Those must not park the deck at
   * the end of their file — they advance the SLIDE when it ends, which is the
   * `endOfSlide` call tools/video.mjs makes for the same shape.
   */
  function playWholeSlide({ selfDriving = false, gen = segGen } = {}) {
    const sl = instance.state.slide, step = instance.state.step;
    // A slide with nothing to say has no file, and that is NOT a failure: the
    // pre-render tool only emits audio for slides that have notes (the showcase
    // is 30 slides and 20 clips). Warning here would fire ten times on a deck
    // that is behaving perfectly — so only a slide that SHOULD speak can complain.
    if (!notesText(sl)) { narrAudio?.pause(); return; }
    const file = slideFileUrl(sl);
    // a manifest is the authority on what exists: no entry, nothing to play
    if (!file) { narrAudio?.pause(); return; }
    narrAudio ??= new Audio();
    // same hygiene as the live chain: the element is shared, and a live
    // sentence's onended must not be resolved by a recorded slide finishing
    narrAudio.onended = null;
    narrAudio.onerror = null;
    narrAudio.src = file;
    narrAudioAt = positionKey();
    narrAudio.playbackRate = narrRate;
    recordedBeat = { track: narrSet, slide: sl, segment: null, url: file, beat: step + 1 };
    showRecordedBeat();
    if (character.mode !== 'off') {
      // no clips beside the track? the bridge starts on the next slide's now
      const next = sl < instance.state.totalSlides && notesText(sl + 1) ? slideFileUrl(sl + 1) : null;
      character.prefetchFiles(narrSet, sl, [file, next].filter(Boolean));
    }
    if (selfDriving) {
      // The generation the CALLER was on, not the one this reads when the file
      // ends: navigation during playback bumps segGen, and an advance armed
      // before it must not fire after it.
      narrAudio.onended = () => { if (gen === segGen) advanceFrom(sl, step, { mode: 'file', endOfSlide: true }); };
    }
    // The same split playRecorded makes: NotAllowedError is autoplay policy
    // and a click fixes it; any other rejection is the SOURCE failing, and
    // telling somebody to click the deck at a missing file sends them to fix
    // the wrong thing. onerror usually reports source failures first — the
    // dedupe keeps one failure from toasting twice.
    let saidFailed = false;
    narrAudio.onerror = () => { saidFailed = true; fileFailed(sl, file); };
    // Navigating while paused stays paused: the file is parked on the new
    // slide, and ⎵ starts it (#925). The other two paths hold at their gates.
    if (narrPaused) return;
    narrAudio.play().catch((e) => {
      if (e?.name === 'NotAllowedError') toast('🔇 the browser blocked audio — click the deck once, then V');
      else if (!saidFailed) fileFailed(sl, file);
    });
  }

  /**
   * A recorded file that would not load — the one place it is reported, so the
   * whole-slide path and the segment chain say the same thing about it.
   *
   * A track with no file for this slide used to fail in total silence: with
   * nothing on screen, an unnarrated slide is indistinguishable from a broken
   * one. `fatal` is the difference between the two callers: a whole-slide file
   * missing costs this slide's audio and the deck plays on, while a segment
   * missing mid-slide stops the deck, because on a self-pacing track the voice
   * is the clock and the next build is waiting on a beat that will never come.
   */
  function fileFailed(sl, file, { fatal = false } = {}) {
    debugLog('narr', `no audio: ${file}`);
    const exp = narrSet?.manifest ? expiryState(loaded?.data) : null;
    if (exp?.at) {
      // A SIGNED file that will not load is the clock running out — a 403 for
      // a lapsed or revoked signature. A media element never reports the
      // status, so the deck cannot prove it; what it CAN do is stop (the
      // voice is the clock) and name the one command that fixes the only
      // cause worth naming.
      debugLog('narr', 'signed url failed — a media element cannot report the status');
      stopNarration(`🔇 slide ${sl} of “${narrSet.label}” would not load`
        + ` (signed until ${stampOf(exp.at)}) — auto-advance stopped`
        + ` · re-sign: ${resignCommand(loaded?.data)}`);
      return;
    }
    if (fatal) {
      stopNarration(`🔇 no audio for slide ${sl} (${file}) — auto-advance stopped`
        + ' · press the tilde key for messages');
      return;
    }
    toast(`🔇 no narration for slide ${sl} (${file}) · press the tilde key for messages`);
  }

  /**
   * The recorded voice pacing the deck: the segments belonging to THIS step,
   * played back to back, and then the same advanceFrom the live chain awaits.
   *
   * Structurally playLive with the fetch removed — same silent-slide skip, same
   * pause gate between clips, same staleness guard, same `finally`. Kept
   * parallel deliberately: these two are the only things that move the deck on
   * their own, and a divergence between them is a bug that only shows up in one
   * of the two modes.
   */
  async function playRecorded() {
    const sl = instance.state.slide, step = instance.state.step;
    const gen = ++segGen;
    if (!notesText(sl)) {
      if (narrationHolds(sl)) { debugLog('narr', `hold on slide ${sl} — manual advance`); return; }
      // nothing to say on this slide at all — skip it after a short beat
      setTimeout(() => {
        if (gen !== segGen || !narrating || modeNow() !== 'file') return;
        if (instance.state.slide !== sl) return;
        if (sl < instance.state.totalSlides) instance.goto(sl + 1, 0);
        else stopNarration(END_OF_TALK);
      }, 400);
      return;
    }
    warnSegOverflow(sl);
    const files = stepFiles(sl, step);
    // recorded whole — one file, then the next slide
    if (!files) { playWholeSlide({ selfDriving: true, gen }); return; }
    if (!files.length) {
      // a build beat with no words — reveal the next step after a pause
      setTimeout(() => { if (gen === segGen) advanceFrom(sl, step, { mode: 'file' }); }, 600);
      return;
    }
    const stale = () => gen !== segGen || !narrating || modeNow() !== 'file'
      || instance.state.slide !== sl || instance.state.step !== step;
    chainGen = gen;
    chainActive = true;
    try {
      for (let i = 0; i < files.length; i++) {
        while (narrPaused) { // P holds the chain between segments too
          if (stale()) return;
          await new Promise((r) => setTimeout(r, TIMER.pausePoll));
        }
        if (stale()) return;
        narrAudio ??= new Audio();
        recordedBeat = { track: narrSet, slide: sl, segment: files[i].file, url: files[i].url, beat: step + 1 };
        showRecordedBeat();
        if (i === 0 && character.mode !== 'off') character.prefetchFiles(narrSet, sl, upcomingFiles(sl, step));
        // both cleared before the src moves — see playLive
        narrAudio.onended = null;
        narrAudio.onerror = null;
        narrAudio.src = files[i].url;
        narrAudioAt = positionKey();
        narrAudio.playbackRate = narrRate;
        const how = await new Promise((done) => {
          narrAudio.onended = () => done('ended');
          // `error` is the ONLY 404 signal a media element gives — it cannot
          // report an HTTP status — and it is raced against play() because a
          // resolved play() does not mean anything was heard.
          narrAudio.onerror = () => done('error');
          // A rejected play() is two different failures wearing one shape:
          // NotAllowedError is autoplay policy (fixable with a click), and
          // anything else is the source itself, which is the missing-file path.
          narrAudio.play().catch((e) => done(e?.name === 'NotAllowedError' ? 'blocked' : 'error'));
        });
        if (stale()) return;
        if (how === 'blocked') {
          stopNarration('🔇 the browser blocked audio — click the deck once, then V — the slides wait for the voice');
          return;
        }
        if (how === 'error') {
          // The FIRST segment of a slide missing means this slide was probably
          // recorded whole while its neighbours were not — a mixed folder is
          // the normal state of a deck being re-recorded slide by slide. Take
          // the whole-slide file and stay there for this slide.
          if (step === 0 && i === 0) {
            debugLog('narr', `no segments for slide ${sl} — falling back to the whole-slide file`);
            segFallback.add(sl);
            playWholeSlide({ selfDriving: true, gen });
            return;
          }
          // Past the first beat there is nothing to fall back TO: the segments
          // already spoke, and replaying the whole slide would repeat them. The
          // voice is the clock, so the deck stops rather than walking on in
          // silence — and names the file, because that is the fix.
          fileFailed(sl, files[i].url, { fatal: true });
          return;
        }
      }
      if (stale()) return;
      // awaited, so chainActive stays true across the slide's pause — see playLive
      await advanceFrom(sl, step, { mode: 'file' });
    } finally {
      if (chainGen === gen) chainActive = false;
    }
  }
  // the one teardown: V, and the bridge giving up, must leave the same state
  function stopNarration(msg = 'narration off') {
    narrating = false;
    previewOf = null;
    segGen++; // cancel any pending silent-beat advance
    bufferGen++;  // stop the lookahead loop
    stopLiveClip();
    liveCache.protect([]);
    liveCache.abortPending();
    narrPaused = false;
    narrAudio?.pause();
    if (onBrowser()) browserSynth()?.cancel();
    character.stop();
    // The live voice OWNS the caption bar while it speaks (updateCaption blanks
    // it and the sentence chain fills it) — so when the voice goes, for any
    // reason, the bar has to be handed back. It used to keep whatever the chain
    // left: the last sentence spoken, or nothing at all when the bridge failed
    // before its first clip — captions on, a slide full of notes, and an empty
    // bar until the next navigation.
    updateCaption();
    toast(msg);
    debugLog('narr', msg);
    syncSoundBtn();
  }
  /**
   * ⎵ (and P) — the whole verb: start, pause, resume.
   *
   * These used to be two keys and three states: V started and stopped, P froze
   * and unfroze, and which one you wanted depended on a mode you could not see.
   * Space is the verb now, and it means the obvious thing at every point —
   * nothing playing starts it, something playing pauses it, something paused
   * resumes it. Stopping outright is no longer a key: pausing is what a
   * presenter actually wants mid-talk, and the picker (V) is where a track is
   * turned off.
   */
  function playPause() {
    if (narrating) return toggleNarrPause();
    return toggleNarration();
  }
  /**
   * Is the voice IN PLAY right now? The question ⎵ asks before taking the key.
   *
   * Deliberately narrower than "does this deck have narration". That was the
   * first rule, and it had a failure mode much worse than the one it was
   * guarding against: a deck that merely CARRIES a track gave ⎵ to the voice,
   * so a presenter giving a live talk from a narrated deck — advancing by hand,
   * as people do — would press ⎵ to move on and start the narration talking
   * over themselves, in front of an audience. An unexpected pause is a stumble;
   * an unexpected voice is a derailment.
   *
   * So the rule is CHOSEN, not merely present. A deck now arrives with
   * narration off however much audio it ships (see narrSet), which is what
   * makes the distinction real: `narrSet` is non-null only because somebody
   * picked a track in V's panel, or picked one on a previous visit and had it
   * restored. Both are deliberate, and after a deliberate choice ⎵ starting
   * the voice is the obvious reading of the key rather than a derailment —
   * which was the other half of the original complaint, that picking a voice
   * and pressing ⎵ advanced the slide instead of speaking.
   *
   * A deck that merely CARRIES a track still keeps ⎵ for the deck, because
   * carrying is no longer choosing. P remains the unconditional verb from any
   * state, and the 🔇 Off row hands ⎵ back.
   */
  const voiceInPlay = () => narrating || narrPaused || !!narrSet;
  /** The deck's own voice, for a gesture that is itself the choice (playDefault, below; the hint). */
  function playDefaultVoice() {
    if (narrating) return toggleNarration();   // the button stops it too
    if (!narrSet) {
      narrSet = narrSets[0] ?? (liveFound ? LIVE_TRACK : null);
      refreshWritePreview();
    }
    if (narrSet) toggleNarration();
  }
  async function toggleNarration() {
    if (!instance.state.totalSlides && !narrating) return;
    // V is the picker now, so a deck with nothing chosen says so rather than
    // silently opening a different overlay than the key advertises.
    if (!narrSet) {
      toast(narrSets.length || liveFound
        ? 'no voice chosen — V picks one'
        : 'no narration here — V shows what is available');
      return;
    }
    if (narrating) return stopNarration();
    // However the voice was started — V, the touch sound button, the pill, the
    // ?voiceover gesture — this viewer now knows the deck talks. The hint has
    // done its job here, for good.
    narrationUsedHere();
    // Ask the bridge who it is BEFORE speaking, not just when the picker opens:
    // the saved voice may belong to another engine entirely, and finding that
    // out from a failed sentence is finding out too late. One request, ever —
    // probeLive caches the promise — and a bridge that does not answer just
    // leaves the built-in roster in place, exactly as before.
    if (narrSet.live && !liveLeft(instance.state.slide, instance.state.step)) {
      toast(instance.state.slide >= instance.state.totalSlides
        ? 'nothing left to say — this is the end of the talk · ← goes back, Home starts over'
        : 'nothing left to say from here — the rest of the deck has no notes', TOAST.read);
      return;
    }
    if (narrSet.live) await probeLive();
    // and the recorded equivalent: a manifest track's file list and its
    // signatures are settled before the first clip, not discovered by it
    if (!await ensureTrack()) return;
    narrating = true;
    const what = narrSet.live ? `⚡ ${liveCfg.voice} · ${liveCfg.tone}` : narrSet.label;
    toast(`🔊 ${what} — ⎵ pauses · V picks`);
    debugLog('narr', `on — ${what}`);
    playSlideFile();
    syncSoundBtn();
  }
  // A paused chain is parked before it starts the next clip. The overlay
  // still follows navigation, including builds on a whole-slide track.
  function placePausedCharacter() {
    if (!narrPaused || character.mode === 'off') return;
    const { slide, step } = instance.state;
    character.placeAt(slide, step + 1);
  }

  instance.on('notes', ({ slide }) => {
    const voice = voiceKey(liveVoiceRequest());
    const window = narrating && narrSet?.live ? upcomingSentences(LIVE_LOOKAHEAD).map((parts) => sentenceKey(...parts)) : [];
    liveCache.protect(window);
    liveCache.invalidate((slot, key, cachedVoice) => {
      const [sl, step, i] = slot.split(':').map(Number);
      if (sl !== slide) return false;
      const text = stepSentences(sl, step)[i];
      return cachedVoice !== voice || text === undefined || key !== sentenceKey(sl, step, i, text);
    });
    if (narrating && narrSet?.live) fillLiveBuffer();
  });
  instance.on('slide', () => {
    if (!narrating) return;
    placePausedCharacter();
    playSlideFile();
  });
  // builds re-sync the live voice too — whether the advance came from the
  // narration itself or from the presenter pressing → mid-sentence
  // Builds re-sync the voice — whether the advance came from the narration
  // itself or from the presenter pressing → mid-sentence. Conditional on the
  // track pacing itself: an unconditional call would make a PLAIN recorded
  // track restart its whole-slide file on every →.
  instance.on('build', () => {
    if (!narrating) return;
    placePausedCharacter();
    if (narrSet?.live) playLive();
    else if (drivesBuilds) playRecorded();
  });

  // ── closed captions (C) — SPEC PRESENTING ────────────────────────────────────────
  // YouTube-style captions: the CURRENT notes segment (the same text the
  // live voice speaks) in a bar at the bottom, synced to slide/step. Works
  // with narration on or off — it's the deck's transcript, and "on" means
  // shown: whenever no voice is speaking the bar carries the step's own text
  // (stopNarration hands it back). Persists per deck.
  const captionsKey = 'decklight-captions:' + location.pathname;
  // A slide-finder or theme-picker preview is a thumbnail of wherever the
  // cursor happens to be, not the deck being presented — so it shows no
  // caption bar, the way the voice-over hint already keeps out of it
  // (`hintApplies`), even though it reads the same per-deck setting as the
  // deck behind it (#490). The setting itself is the parent's: a preview
  // neither reads it as on nor writes it.
  //
  // Except where the parent says so. The history's preview is not a thumbnail
  // but a version you are reading, and its notes are part of what changed: a
  // parent that shows captions passes `&captions` (and a `captions` message
  // when C flips them), and the bar carries THAT version's words.
  const embeddedPreview = !!params?.has('embedded');
  let captionsOn = false;
  captionsOn = embeddedPreview ? !!params.has('captions') : readPref(captionsKey) === '1';
  let captionEl = null;
  function setCaption(text) {
    if (!captionEl) return;
    captionEl.textContent = text;
    captionEl.classList.toggle('show', !!text);
  }
  function updateCaption() {
    if (!captionEl) return;
    // while the live voice speaks, the sentence chain owns the caption —
    // never flash the whole segment; the next spoken sentence fills it
    if (narrating && narrSet?.live) { setCaption(''); return; }
    // stepSentences, not the raw segment: on the last step this is every
    // segment the slide has no build for, and a caption that showed only the
    // first would go quiet exactly where the voice does not (#350).
    setCaption(captionText(notesDisplaySegs(instance.state.slide), instance.state.step,
      buildSteps(instance.state.slide)));
  }
  function showCaptions() {
    captionEl = document.createElement('div');
    captionEl.className = 'decklight-captions';
    captionEl.setAttribute('aria-live', 'polite');
    paintCaptionSize();
    root.appendChild(captionEl);
    updateCaption();
  }
  // How big the captions are, per deck (PRESENTING_VOICE): four named steps,
  // so the panel can say which one it is rather than a number nobody chose.
  const CAPTION_SIZES = [['small', 0.8], ['medium', 1], ['large', 1.3], ['extra large', 1.65]];
  const captionSizeKey = 'decklight-caption-size:' + location.pathname;
  const savedSize = CAPTION_SIZES.findIndex(([name]) => name === readPref(captionSizeKey));
  let captionSize = savedSize >= 0 ? savedSize : 1;
  function paintCaptionSize() { captionEl?.style.setProperty('--cap-size', String(CAPTION_SIZES[captionSize][1])); }
  function changeCaptionSize(delta) {
    const next = Math.min(CAPTION_SIZES.length - 1, Math.max(0, captionSize + delta));
    if (next === captionSize) return;
    captionSize = next;
    writePref(captionSizeKey, CAPTION_SIZES[captionSize][0]);
    paintCaptionSize();
    debugLog('narr', `caption size ${CAPTION_SIZES[captionSize][0]}`);
  }
  function toggleCaptions() {
    if (embeddedPreview) return; // a preview has no captions to toggle, and no say over the deck's
    captionsOn = !captionsOn;
    writePref(captionsKey, captionsOn ? '1' : '0');
    if (captionsOn) { showCaptions(); dismissHint(); }  // same corner — one of them goes
    else { captionEl?.remove(); captionEl = null; }
    toast(`captions ${captionsOn ? 'on' : 'off'}`, undefined, { aside: true });
    debugLog('narr', `captions ${captionsOn ? 'on' : 'off'}`);
  }
  instance.on('slide', updateCaption);
  instance.on('build', updateCaption);
  if (captionsOn && !printMode) showCaptions();
  if (embeddedPreview && typeof window !== 'undefined') {
    window.addEventListener('message', (e) => {
      const m = e.data && e.data.__decklightPreview;
      if (!m || e.source !== window.parent || typeof m.captions !== 'boolean' || m.captions === captionsOn) return;
      captionsOn = m.captions;
      if (captionsOn) showCaptions();
      else { captionEl?.remove(); captionEl = null; }
    });
  }

  // ── the voice-over hint — SPEC PRESENTING ────────────────────────────────────────
  // A deck with a recorded track tells you so, once. Until now the only
  // proactive surface was the touch sound button, which CSS shows on
  // `pointer: coarse` alone — so a viewer on a laptop could only discover the
  // voice by pressing a key nobody had mentioned, or by the author writing the
  // hint into a slide by hand (demo/intro.html does exactly that). The pill
  // fades in bottom-center, fades out on its own, and never comes back once
  // the voice has been used here — per deck path, the same shape as every
  // other narration preference.
  const HINT_TEXT = '🔊 this deck has a voice-over — click to hear it, V for the voices';
  const HINT_AFTER = 900;    // let the slide land first; the pill is an aside
  const HINT_FOR = 12000;    // read it twice over, then it leaves
  const narrUsedKey = 'decklight-narr-used:' + location.pathname;
  let narrUsed = false;
  narrUsed = readPref(narrUsedKey) === '1';
  let hintEl = null;
  function dismissHint() {
    if (!hintEl) return;
    const el = hintEl;
    hintEl = null;
    el.classList.remove('show');
    setTimeout(() => el.remove(), TIMER.fade);   // after the fade
  }
  /** The voice has been heard on this deck: retire the hint, now and later. */
  function narrationUsedHere() {
    dismissHint();
    if (narrUsed) return;
    narrUsed = true;
    writePref(narrUsedKey, '1');
  }
  function showHint() {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'decklight-narr-hint';
    // the text carries a bare "V"; the accessible name spells out what it does
    el.setAttribute('aria-label', 'Play this deck’s voice-over');
    const kbd = document.createElement('kbd');
    kbd.textContent = 'V';
    el.append('🔊 this deck has a voice-over — click to hear it, ', kbd, ' for the voices');
    // Clicking is itself the user gesture, so the audio that follows is not
    // subject to the autoplay policy the ?voiceover arm exists to satisfy.
    // And clicking is CHOOSING, like the touch sound button: the deck's own
    // voice plays, where the plain toggle said "no voice chosen" to the one
    // person who had just asked for it.
    el.addEventListener('click', () => { dismissHint(); playDefaultVoice(); });
    hintEl = el;
    root.appendChild(el);
    // Reading a layout property flushes the pending style with opacity:0, which
    // is what gives the transition something to start FROM. The toasts nearby
    // do this with requestAnimationFrame, but a frame is not owed to us — in a
    // background tab, or a headless render, rAF may never run and the pill
    // would sit at opacity 0 forever: mounted, correct, and invisible.
    void el.offsetWidth;
    el.classList.add('show');
    // no toast: the pill is already on screen saying this. The log keeps it so
    // a viewer who looked away can still find out (I).
    logOnly?.(HINT_TEXT);
    debugLog('narr', 'voice-over hint shown');
    setTimeout(dismissHint, HINT_FOR);
  }
  if (hintApplies({
    hasTracks: narrSets.length > 0,
    used: narrUsed,
    printMode,
    embedded: !!params?.has('embedded'),
    capture: !!params?.has('capture'),
    openedMidTalk,
    voiceover: !!params?.has('voiceover'),
    captionsOn,
  })) {
    // the deck may have started speaking on its own in the meantime
    setTimeout(() => { if (!narrating) showHint(); }, HINT_AFTER);
  }

  // N: narration picker — tracks → live voices → tones → custom tone
  let narrEl = null, narrSel = 0, narrView = 'tracks', narrRows = [], liveDraft = null;
  let workspaceTab = null;
  const scriptEdits = new Map();
  const priorScripts = new Map();
  const placementEdits = new Map();
  const footageEdits = new Map();
  const workspaceDock = createDock({
    root, getEl: () => workspaceTab ? narrEl : null, reflow: () => runtime.reflow?.(),
    name: 'Narration', narrowBottom: true, open: () => openNarrPicker('workspace'), close: () => closeNarrPicker(), tab: false,
  });
  const resizeWorkspace = () => workspaceDock.reserveGutter();
  // the row a route opens the home view on (openNarrPicker), until a key or the pointer chooses another
  let narrLand = null;
  // Where the panel was opened FROM (the export card's Change…): { said, run }.
  // Esc, V and its ‹ Back row go back there. An answer does not: switching
  // from your filmed recording to an AI voice and a cartoon is two answers,
  // and the first one used to send you back to the export halfway through.
  let narrReturn = null;
  function donePanel() {
    const back = narrReturn;
    closeNarrPicker();
    back?.run();
  }
  /** An answer given: with somewhere to go back to, the panel stays open for the next one; else it closes. */
  function answered() {
    if (workspaceTab && narrEl) switchWorkspace(workspaceTab);
    else if (narrReturn && narrEl) renderNarr('tracks');
    else closeNarrPicker();
  }
  // A preview started from a round trip leaves the panel to play the slide;
  // the next time the panel opens (the preview ending, or V) the way back is still there.
  let previewBack = null;
  // the tickers of rows that are waiting on something (`busy`), stopped on every re-render and close
  let busyStops = [];
  const stopBusyRows = () => { busyStops.forEach((stop) => stop()); busyStops = []; };
  // engines whose `model` is a model, not a default voice (the engine bar names it)
  const MODEL_ENGINES = new Set(['elevenlabs', 'gemini', 'chirp']);
  function persistNarr() {
    try {
      writeJson(narrKey, narrSet?.live
        // the engine rides with the voice, because a voice name is only a
        // name on the engine it came from (askBridge)
        ? { live: { ...liveCfg, engine: liveEngine ?? liveCfg.engine } }
        // `off` is written rather than left implied. An empty payload already
        // reads back as off today, but only by accident of nothing matching;
        // recording the choice means a later change to what "no choice" means
        // cannot quietly start a deck talking that somebody switched off.
        : narrSet
          // dir stays in the payload so a deck rolled back to an older runtime
          // still finds its track; `track` is the one that also names a manifest
          ? { track: trackKey(narrSet), dir: narrSet.dir }
          : { off: true });
    } catch { /* ignore */ }
    refreshWritePreview();
  }
  function applyLive(toneLabel, styleText) {
    liveCfg = { voice: liveDraft ?? liveCfg.voice, tone: toneLabel, style: styleText };
    useLiveVoice();
    narrSet = LIVE_TRACK;
    syncCamera();
    persistNarr();
    if (workspaceTab) {
      // in the panel, choosing is using: the voice is the deck's now, and the
      // panel stays open on who speaks
      toast(`⚡ AI voice: ${liveCfg.voice} · ${liveCfg.tone}`);
      toneCutSaid = false;
      switchWorkspace('Voice');
      if (narrating) playSlideFile();
      return;
    }
    closeNarrPicker();
    if (!narrating) narrating = true;
    toast(`⚡ live voice: ${liveCfg.voice} · ${liveCfg.tone} — V stops`);
    debugLog('narr', `live config — ${liveCfg.voice} · ${liveCfg.tone}`);
    // a different tone is a new thing to be told about
    toneCutSaid = false;
    setTimeout(sayToneCut, 2000);
    playSlideFile();
  }
  /**
   * Move the selection, and scroll to it only when the KEYBOARD moved it.
   *
   * The card scrolls (`max-height: 70vh`) and the voices view is long — 30
   * names on the cloud engines, 184 on a Mac's own — so ↓ used to walk the
   * highlight straight off the bottom of a list that never moved: past row ~15
   * you were choosing blind.
   *
   * But the rows also select on HOVER, and scrolling there would be a list that
   * jerks under the cursor — a row half off the edge would pull itself into
   * view and drag the row under the mouse out from under it. So the two callers
   * ask for different things, which is why this is a parameter and not simply
   * `selectInList`'s default.
   */
  function selectNarrRow(i, { scroll = false } = {}) {
    if (!narrRows.length) return;
    narrSel = selectInList(narrEl.querySelectorAll('.narr-row'), i, 'narr-sel', { scroll });
  }
  function commitNarrRow() { narrRows[narrSel]?.commit(); }
  function narrBack() {
    if (workspaceTab && ['tracks', 'card', 'voices', 'charvideo'].includes(narrView) && !narrConfirm && !narrDelete) {
      switchWorkspace(workspaceTab);
      return;
    }
    if (narrView === 'custom') renderNarr('tones');
    else if (narrView === 'tones') renderNarr('voices');
    else if (narrView === 'engines' || narrView === 'langs' || narrView === 'library') renderNarr('voices');
    else if (narrView === 'charvideo') renderNarr('tracks');
    else if (narrView === 'trackvoice') { narrVoiceChoice = null; renderNarr('card'); }
    else if (narrView === 'card' && (narrConfirm || narrDelete)) { narrConfirm = null; narrDelete = null; narrSel = 0; renderNarr('card'); }
    else if (narrView === 'face') renderNarr(narrFace?.from ?? 'tracks');
    else if (narrView === 'card' || narrView === 'voices') renderNarr('tracks');
    else donePanel();
  }
  let charProbed = false; // one bridge probe per picker open
  function filmRow(bi, what = 'my portrait') {
    const why = bi.film ? cameraUnavailable() : bi.filmWhy;
    return {
      text: `Make ${what}…`,
      flavor: why ?? 'a few seconds on camera become your talking head · no photo needed',
      blocked: why ?? null,
      commit: () => {
        if (why) return toast(`make my portrait: ${why}`, TOAST.error);
        closeNarrPicker();
        film.open();
      },
    };
  }
  // ── who is on screen ─────────────────────────────────────────────────────
  const ON_SCREEN = 'who is on screen';
  const filmedOf = (track) => knownOf(track)?.faces ?? [];
  function syncCamera() {
    character.setCamera(showMyFace && filmedOf(narrSet).length > 0);
  }
  function onScreen() {
    if (character.camera) return 'camera';
    return { off: 'nobody', viseme: 'cartoon', video: 'head' }[character.mode];
  }
  const ON_SCREEN_SAID = { nobody: 'slides only', camera: 'my camera', cartoon: 'a cartoon character', head: 'a talking head of me' };
  function applyCharacter(m, opts) {
    character.setMode(m, opts);
    answered();
    const now = onScreen();
    toast(now === 'nobody' ? 'nobody on screen · slides only'
      : now === 'cartoon' ? `🎭 a cartoon character is on screen · its lips follow the voice${narrating ? '' : ' · ⎵ plays'}`
        : now === 'camera' ? `📹 your camera is on screen, on the slides you filmed${narrating ? '' : ' · ⎵ plays'}`
          : `🎥 a talking head of you is on screen · ${character.engine} · ${character.portrait}${narrating ? '' : ' · ⎵ plays'}`);
  }
  // fill the screen: the narrator centre stage, the slide out of the way (SPEC PRESENTING)
  function applySolo(v) {
    if (character.mode === 'off') {
      toast('nobody is on screen yet · V → Who is on screen');
      return;
    }
    character.setSolo(v);
    closeNarrPicker();
    toast(v ? '🎭 the narrator fills the screen on every slide · V → Who is on screen brings the slides back'
      : 'the slides are back');
  }
  /** Where the narrator shows on the slide in front of you, in words: the Where… row's line. */
  function whereSaid() {
    if (character.solo) return 'fills the screen on every slide';
    const sl = instance.state.slide;
    const at = placement.resolve(sl, instance.state.step + 1);
    return `slide ${sl}: ${at.kind === 'hide' ? 'hidden' : at.kind === 'overlay' ? 'over the slide' : at.kind === 'full' ? `full screen${at.zoom !== 1 ? ` at ${at.zoom}×` : ''}`
      : `in the ${cornerSaid(at.at ?? deckCorner())} corner`}`;
  }
  /** The rows of the second question, onto the home view. */
  function onScreenRows() {
    // availability comes from the lipsync bridge; probe once per picker
    // open and re-render when the answer lands
    if (!charProbed) {
      charProbed = true;
      character.probe().then(() => { if (narrEl && narrView === 'tracks') renderNarr('tracks'); });
    }
    const bi = character.bridgeInfo;
    const vids = bi?.engines?.video ?? [];
    const now = onScreen();
    // drawn as the voices are (a radio, a name, a line under it), so the two
    // questions read as two of the same thing; a row that cannot be chosen
    // says why on that line
    const row = (kind, { flavor, blocked, ...extra }) => ({
      group: ON_SCREEN, voice: true, screen: kind, cur: now === kind,
      sub: { text: blocked || flavor || '' }, blocked: blocked || null, ...extra,
    });
    narrRows.push(row('nobody', { text: 'Nobody', flavor: 'slides only', commit: () => applyCharacter('off') }));
    narrRows.push(row('cartoon', {
      text: 'A cartoon character',
      flavor: bi?.engines?.viseme ? 'drawn · its lips follow the words'
        : 'drawn · its lips are read from the voice (Rhubarb, not running here, makes them more exact)',
      commit: () => applyCharacter('viseme'),
    }));
    // What stands in the way, said plainly — "run: decklight lipsync" used to
    // be the answer to everything here, and on its own it gives no video.
    const LIPS_SETUP = 'decklight lipsync --wav2lip-dir <Wav2Lip> --wav2lip-ckpt <wav2lip_gan.pth> --python <its python> --portrait me=<photo> --save';
    const videoWhy = !bi ? 'the lip-sync bridge is not running' : (bi.videoWhy ?? 'no Wav2Lip or SadTalker set up');
    // Wav2Lip is there and only the portrait is missing: filming is the fix
    const filmFirst = !vids.length && bi?.film === true;
    const heads = vids.length * Math.max(1, bi?.portraits?.length ?? 0);
    narrRows.push(row('head', {
      text: `A talking head of me${heads > 1 ? '…' : ''}`,
      flavor: !vids.length ? ''
        : now === 'camera' ? 'made from your portrait · it fills in the slides you did not film'
          : 'made from your portrait, on your own computer',
      blocked: vids.length ? null : filmFirst ? 'no portrait yet · Make my portrait… makes one' : `${videoWhy} · set it up once: ${LIPS_SETUP}, then restart decklight`,
      // Make my portrait: the bridge says whether it can take a film (Wav2Lip
      // and ffmpeg there); the browser, whether it has a camera to give one.
      acts: bi && 'film' in bi ? [{ text: 'Make my portrait…', run: filmRow(bi).commit }] : [],
      commit: () => {
        if (heads > 1) renderNarr('charvideo');
        else if (vids.length) applyCharacter('video', { engine: vids[0], portrait: bi?.portraits?.[0] ?? 'default' });
        else if (filmFirst) toast('a talking head needs a portrait · Make my portrait… makes one', TOAST.sentence);
        else toast(`a talking head: ${videoWhy} — set it up once with ${LIPS_SETUP}, then restart decklight`, TOAST.instructions);
      },
    }));
    // where: one control for whoever is on screen (it was Solo for the
    // character and Place my face… on your voice's card)
    if (now !== 'nobody') {
      narrRows.push({
        group: ON_SCREEN,
        sub: true,
        text: 'Where…',
        flavor: whereSaid(),
        commit: () => openFacePlacement(),
      });
    }
  }
  // Preview this slide: the two answers together, on the slide in front of
  // you, from its first beat to its last and no further (advanceFrom stops it).
  let previewOf = null;
  async function previewSlide() {
    if (!workspaceTab && narrReturn) previewBack = narrReturn;
    if (!workspaceTab) closeNarrPicker();
    if (!narrSet) { toast('choose who speaks first · V', TOAST.normal); return; }
    if (narrating) stopNarration('preview · from the top of the slide');
    const sl = instance.state.slide;
    if (instance.state.step !== 0) instance.goto(sl, 0);
    await toggleNarration();
    previewOf = narrating ? sl : null;
  }
  // ▶ voice preview: speaks a short test sentence through the live bridge
  // in the row's voice (neutral tone), so voices can be auditioned before
  // committing. TWO caches (voice → promise of a blob URL): the DEFAULT
  // sentence's cache is permanent — once an entry resolves it is never
  // invalidated — while the custom cache holds exactly one sentence and is
  // swapped out (old blobs freed) when the user's text changes. After any
  // preview plays, the remaining 29 voices prefetch sequentially in the
  // background, so auditioning the roster becomes instant.
  const PREVIEW_DEFAULT = 'Hey, this is Decklight';
  let previewText = PREVIEW_DEFAULT;
  // The voices filter, and whether the box still holds the keyboard. Filtering
  // re-renders the whole view on every keystroke, which destroys the input —
  // so who has focus is state, not something the DOM can be asked afterwards.
  let narrFilter = '';
  let narrFilterFocus = false;
  // the deck's language, applied to the filter ONCE per open (then yours to change)
  let langDefaulted = false;
  // the ElevenLabs voice library: the language and text searched, the answer,
  // and the voice one ⏎ has armed to add (a second ⏎ adds it — it changes the account)
  let libLang = null, libSearch = '', libResult = null, libArmed = null;
  const LIBRARY_URL = `${TTS}/voices/library`;
  /** The deck's own language, two letters — `<html lang>`, else null. */
  const deckLang = () => (document.documentElement.lang || '').toLowerCase().split('-')[0] || null;
  /** Does this roster know its voices' languages? (ElevenLabs does — the 4th element.) */
  const rosterHasLangs = () => liveVoices.some((v) => Array.isArray(v[3]));
  let previewAudio = null;
  const previewDefaultCache = new Map();
  let previewCustomCache = new Map();
  let previewCustomText = null;
  const previewPrefetching = new Set(); // texts with a prefetch loop running
  function previewCacheFor(text) {
    if (text === PREVIEW_DEFAULT) return previewDefaultCache;
    if (text !== previewCustomText) {
      // new custom sentence: retire the old bucket and free its audio
      for (const p of previewCustomCache.values()) p.then((u) => URL.revokeObjectURL(u)).catch(() => {});
      previewCustomCache = new Map();
      previewCustomText = text;
    }
    return previewCustomCache;
  }
  const previewKey = (voice, style, engine = liveEngine) => `${engine}|${voice}|${style || ''}`;
  function ensurePreviewIn(cache, voice, text, style = '', engine = liveEngine) {
    const key = previewKey(voice, style, engine);
    if (!cache.has(key)) {
      const p = (async () => {
        const t0 = Date.now();
        const res = await deckFetch(LIVE_URL, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text, voice, style, ...(engine ? { engine } : {}) }),
        });
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        const cost = parseFloat(res.headers?.get?.('x-tts-cost') ?? '') || 0;
        if (cost) ttsSpend += cost;
        debugLog('tts', `preview ${voice}${style ? ' (styled)' : ''} · ${((Date.now() - t0) / 1000).toFixed(1)}s`
          + (cost ? ` · ~$${cost.toFixed(4)}` : ''));
        return URL.createObjectURL(blob);
      })();
      // failures self-evict so a retry can succeed; resolved entries stay
      p.catch(() => { if (cache.get(key) === p) cache.delete(key); });
      cache.set(key, p);
    }
    return cache.get(key);
  }
  async function prefetchPreviews(text, list, tag) {
    const runKey = `${tag}|${text}`;
    if (previewPrefetching.has(runKey)) return;
    previewPrefetching.add(runKey);
    const isDefault = text === PREVIEW_DEFAULT;
    const cache = isDefault ? previewDefaultCache : previewCustomCache;
    try {
      debugLog('narr', `preview prefetch ${tag} (${isDefault ? 'default' : 'custom'} sentence)`);
      // sequential on purpose: the bridge synthesizes serially and a burst
      // of parallel POSTs would just queue-jump the presenter's own clicks
      for (const { voice, style } of list) {
        if (!isDefault && previewCustomText !== text) return; // superseded
        if (cache.has(previewKey(voice, style))) continue;
        await ensurePreviewIn(cache, voice, text, style).catch(() => { /* background — no toast */ });
      }
      debugLog('narr', `preview prefetch ${tag} complete`);
    } finally {
      previewPrefetching.delete(runKey);
    }
  }
  // spec: { voice, style, prefetch } — voice rows preview neutral delivery
  // and warm the whole roster; tone rows preview the drafted voice in that
  // delivery style and warm the other tones for the same voice.
  function previewClip({ voice, style = '', prefetch, engine = liveEngine }, btn) {
    const text = previewText.trim();
    if (!text) return;
    if (engine === BROWSER_ENGINE) {
      // nothing to fetch or warm: the browser speaks the audition itself
      browserSynth()?.cancel();
      speakSentence(browserSynth(), SpeechSynthesisUtterance, { text, voice })
        .catch(() => toast('the browser could not speak that voice'));
      debugLog('narr', `preview ${voice} · browser`);
      return;
    }
    const cache = previewCacheFor(text);
    if (btn) btn.textContent = '…';
    ensurePreviewIn(cache, voice, text, style, engine).then((url) => {
      if (btn?.isConnected) btn.textContent = '▶';
      previewAudio ??= new Audio();
      previewAudio.src = url;
      previewAudio.play().catch(() => { /* autoplay policy */ });
      debugLog('narr', `preview ${voice}${style ? ' · styled' : ''}`);
      if (prefetch === 'voices') {
        // The VISIBLE rows, not the whole roster (and not GEMINI_VOICES,
        // #348: the built-in list is only the pre-ping fallback). liveVoices
        // on a Mac is ~184 names, most of them folded behind the novelty and
        // other-language toggles — warming those was six minutes of
        // background `say` for shelves nobody had opened. Expanding a shelf
        // re-renders, and the next ▶ warms what it revealed.
        const visible = narrRows.filter((r) => r.preview).map((r) => ({ voice: r.preview.voice, style: '' }));
        prefetchPreviews(text, visible, 'voices');
      } else if (prefetch === 'tones') {
        prefetchPreviews(text, TONES.map((t) => ({ voice, style: toneStyle(t) })), `tones:${voice}`);
      }
    }).catch(() => {
      if (btn?.isConnected) btn.textContent = '▶';
      toast('live voice bridge unreachable — open the deck with: decklight <deck.html>');
      debugLog('narr', `preview ${voice} failed`);
    });
  }
  function openLibrary(lang) {
    if (libLang !== lang) { libResult = null; libSearch = ''; }
    libLang = lang || null;
    libArmed = null;
    renderNarr('library');
  }
  /** A library voice onto the account — the presenter's second ⏎ — then picked, like any voice. */
  async function addLibraryVoice(v) {
    libArmed = null;
    toast(`adding “${v.name}” to your ElevenLabs voices…`, TOAST.short);
    try {
      const r = await deckFetch(LIBRARY_URL + '/add', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ engine: liveEngine, owner: v.owner, id: v.id, name: v.name }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error ?? `the bridge answered ${r.status}`);
      if (Array.isArray(j.voices) && j.voices.length) liveVoices = j.voices;
      debugLog('tts', `library: added ${v.name} (${v.id})`);
      toast(`“${v.name}” is one of your ElevenLabs voices now`, TOAST.normal);
      liveDraft = v.name;
      if (liveStylable) renderNarr('tones');
      else applyLive(liveEngine ?? 'plain', '');
    } catch (e) {
      toast(`“${v.name}” was not added — ${String(e.message ?? e)}`, TOAST.error);
      if (narrEl && narrView === 'library') renderNarr('library');
    }
  }
  /**
   * What the server knows of each track beside the deck (cli/edit.mjs
   * tracksRoute): who voiced it, which slides it holds, and which of them are
   * out of step with the notes (#850). Asked on every open of the panel.
   */
  const narrKnown = new Map();   // track dir → { dir, engine, voice, style, mine, drift, slides, … }
  const dirKey = (dir) => String(dir ?? '').replace(/^\.\//, '').replace(/\/+$/, '');
  async function readFaceTrack(t) {
    if (!t?.dir || knownOf(t)) return;
    const m = await loadManifest(t.dir + '/manifest.json').catch(() => null);
    if (!Array.isArray(m?.slides) || knownOf(t)) return;
    const faces = m.slides.flatMap((s, i) => s?.face ? [i + 1] : []);
    if (m.recorder === 'mic' || faces.length) narrKnown.set(dirKey(t.dir), {
      dir: t.dir, mine: true, faces, faceKey: m.faceKey, faceZoom: m.faceZoom, faceCrop: m.faceCrop, faceSpill: m.faceSpill,
      slides: m.slides.flatMap((s, i) => s ? [i + 1] : []),
    });
  }
  function rememberTracks(tracks) {
    for (const t of tracks) {
      narrKnown.set(dirKey(t.dir), t);
      if (t.mine && !narrSets.some((s) => dirKey(s.dir) === dirKey(t.dir))) {
        const track = { dir: t.dir, label: 'Myself', ext: t.ext, segments: t.segments };
        narrSets.push(track);
        const saved = readJson(narrKey);
        if (!narrSet && !saved?.off && (saved?.track ?? saved?.dir) === trackKey(track)) narrSet = track;
      }
    }
    syncCamera();
    refreshWritePreview();
  }
  const knownOf = (t) => (t?.dir ? narrKnown.get(dirKey(t.dir)) ?? null : null);
  /** Your own voice: the recorder says so in the manifest; `voices/me` before one is read. */
  const isMine = (t) => (knownOf(t) ? knownOf(t).mine === true : /^voices(?:-[a-z0-9-]+)?\/me$/.test(dirKey(t?.dir)));
  /** A track's slides out of step with the notes, in slide order. */
  const driftOf = (t) => knownOf(t)?.drift ?? [];
  const missingTrackVoice = (k) => !!(k?.engine && !k.voice && !k.voiceId);
  /**
   * The fix is named for what it costs (#919): your own voice is
   * RE-RECORDED, which is you at the microphone; an AI voice's recording is
   * REGENERATED, which is an engine paid per character. The two never share
   * a word, and "record" is never said of an engine.
   */
  /** `slide 32`, `slides 29, 30, 32`, and past six, how many more. */
  function slidesSaid(list) {
    if (list.length === 1) return `slide ${list[0]}`;
    const shown = list.slice(0, 6).join(', ');
    return `slides ${shown}${list.length > 6 ? ` and ${list.length - 6} more` : ''}`;
  }
  /** Why each slide drifted, said once: what a fix row's flavor reads. */
  function driftWhy(t, drift) {
    const clicks = drift.filter((d) => d.why === 'clicks');
    const words = drift.length - clicks.length;
    const parts = [];
    if (words) parts.push(words === drift.length ? 'the notes changed' : `${words} with new notes`);
    if (clicks.length) {
      const one = clicks.length === 1 && clicks[0].was !== clicks[0].now ? ` (${clicks[0].was} beats → ${clicks[0].now})` : '';
      parts.push(`${clicks.length === drift.length ? 'the [click] moved' : `${clicks.length} with a moved [click]`}${one}`);
      // A recorded beat is cut where you pressed →: the marker alone cannot move a build
      if (isMine(t)) parts.push('read those beats again');
    }
    return parts.join(' · ');
  }
  /** The characters a re-voice of `slides` sends, roughly: their notes as spoken. */
  const voiceChars = (slides) => slides.reduce((n, sl) => n + (notesText(sl) ?? '').length, 0);
  /** The engines' names as their makers write them; one this does not know reads as its id. */
  const ENGINE_NAMES = { elevenlabs: 'ElevenLabs', gemini: 'Gemini', chirp: 'Google Chirp', piper: 'Piper', kokoro: 'Kokoro', say: 'macOS say' };
  const engineName = (e) => ENGINE_NAMES[e] ?? e;
  /**
   * A track's name, without what the row already says elsewhere: the engine
   * proposeTrack appends to the label (`Chris · elevenlabs`) is on the line
   * under it, and a label that is only the folder (`voices/gilles`) names the
   * voice the manifest records instead.
   */
  function voiceName(t) {
    const k = knownOf(t);
    const dir = dirKey(t.dir);
    let name = String(t.label ?? '').trim();
    if (!name || (dir && dirKey(name) === dir)) name = k?.voice || dir.split('/').pop() || 'Narration';
    if (k?.engine) {
      const at = name.toLowerCase().lastIndexOf(` · ${k.engine.toLowerCase()}`);
      if (at > 0) name = name.slice(0, at) + name.slice(at + 3 + k.engine.length);
    }
    return /^my voice$/i.test(name) || (isMine(t) && name === 'Narration') ? 'Myself' : name;
  }
  /** The line under a recorded voice's name: what made it, and whether it still matches the notes. */
  function voiceLine(t) {
    if (t.manifest) {
      const f = manifestFlavor(t);
      return { text: f, warn: /^EXPIRED/.test(f) };
    }
    const k = knownOf(t);
    const drift = driftOf(t);
    const n = k?.slides?.length ?? k?.files;
    const parts = [];
    if (!isMine(t) && k?.engine) parts.push(engineName(k.engine));
    if (missingTrackVoice(k)) parts.push('voice not recorded');
    // an AI voice is saved with the deck, or needs a connection: said on
    // every one of them, where a section header used to say it for all
    if (!isMine(t)) parts.push('saved with the deck');
    if (drift.length) {
      parts.push(drift.length === 1 ? `slide ${drift[0].slide} out of date`
        : `${drift.length}${n ? ` of ${n}` : ''} slides out of date`);
    } else if (n != null) parts.push(`${n} slide${n === 1 ? '' : 's'}, up to date`);
    else if (isMine(t)) parts.push('saved with the deck');
    // the 2D character's lip-sync, out of step with this audio (#1244)
    const lips = lipsStale(t);
    if (lips) parts.push(`lip-sync out of date in ${lips} file${lips === 1 ? '' : 's'}`);
    else if (lipsOf(t)?.job?.running) parts.push('making lip-sync…');
    return { text: parts.join(' · '), warn: missingTrackVoice(k) || drift.length > 0 || lips > 0 };
  }
  /**
   * The fix, on the row itself: Re-record for your own voice, Regenerate for
   * an AI one. Where it cannot be done here, the button opens the card, whose
   * fix row says why.
   */
  function fixAct(t) {
    const drift = driftOf(t);
    // the audio is current and only its lip-sync is not: cut it again (#1244)
    if (!drift.length && lipsStale(t)) {
      return { text: 'Update lip-sync', warn: true, run: () => (editBase() == null ? openVoiceCard(t) : updateLipsync(dirKey(t.dir))) };
    }
    if (!drift.length) return null;
    const slides = drift.map((d) => d.slide);
    if (isMine(t)) {
      return {
        text: 'Re-record',
        warn: true,
        run: () => {
          if (micUnavailable()) return openVoiceCard(t);
          closeNarrPicker();
          openMicRecorder({ dir: dirKey(t.dir), label: t.label, only: slides });
        },
      };
    }
    return { text: 'Regenerate', warn: true, run: () => (revoiceWhy(t) ? openVoiceCard(t) : armRevoice(t, slides)) };
  }
  /** Who the deck speaks with, in words: the line under the panel's title. */
  function nowSaid() {
    if (!narrSet) return 'nobody · the deck is silent';
    if (narrSet.live) return `${liveCfg.voice} · AI voice · needs a connection`;
    return `${voiceName(narrSet)} · ${isMine(narrSet) ? 'your voice' : 'AI voice'} · saved with the deck`;
  }
  /** The tags a voice carries: whose voice it is, and how it arrives. */
  const TAGS = { mine: 'your voice', ai: 'AI voice', recorded: 'saved with the deck', live: 'needs a connection' };
  function tagEls(tags) {
    return tags.map((k) => Object.assign(document.createElement('span'), {
      className: `narr-tag narr-tag-${k}`, textContent: TAGS[k],
    }));
  }
  function cardTags(card, tags) {
    const line = Object.assign(document.createElement('div'), { className: 'narr-tags' });
    line.append(...tagEls(tags));
    card.appendChild(line);
  }
  /**
   * The top of a recorder's card: its title, whose voice and how it arrives,
   * and where you are in it: plan, then record (your voice) or generate (an
   * AI voice), then review. Both recorders share it, so they read as one flow.
   */
  function recTop(title, kind, step) {
    const names = ['plan', kind === 'mine' ? 'record' : 'generate', 'review'];
    return `<div class="narr-head">${title}</div>
      <div class="narr-tags">${[kind, 'recorded'].map((k) => `<span class="narr-tag narr-tag-${k}">${TAGS[k]}</span>`).join('')}</div>
      <ol class="narr-steps">${names.map((n, i) => `<li${i === step ? ' class="narr-step-on" aria-current="step"' : ''}>${i + 1}. ${n}</li>`).join('')}</ol>`;
  }
  /** A card's facts, as a short list: [what, value, warn?]. */
  function cardFacts(card, facts) {
    const dl = Object.assign(document.createElement('dl'), { className: 'narr-facts' });
    for (const [k, v, warn] of facts) {
      const row = Object.assign(document.createElement('div'), { className: warn ? 'narr-fact-warn' : '' });
      row.append(Object.assign(document.createElement('dt'), { textContent: k }),
        Object.assign(document.createElement('dd'), { textContent: v }));
      dl.appendChild(row);
    }
    card.appendChild(dl);
  }
  let narrCardOf = null;     // the voice whose card is open: a track, or LIVE_TRACK
  let narrConfirm = null;    // a re-voice waiting for its yes
  let narrDelete = null;     // a voice waiting for its yes to be deleted: { t, files, bytes, pending, error }
  let narrVoiceChoice = null;
  /** Make `t` the voice that plays — the row's ⏎ — and, asked to, start it. */
  function useVoice(t, { play = false } = {}) {
    narrSet = t;
    syncCamera();
    persistNarr();
    // chosen from the export card, the panel stays open for who is on screen; asked to play, it closes
    if (play) closeNarrPicker(); else answered();
    toast(t.live ? `⚡ AI voice: ${liveCfg.voice}` : `🔊 voice: ${voiceName(t)}`);
    // switching voices mid-narration: a track may need its manifest first
    if (narrating) {
      if (t.live) playSlideFile();
      else ensureTrack().then((ok) => { if (ok) playSlideFile(); });
    } else if (play) playPause();
  }
  function openVoiceCard(t) {
    narrCardOf = t;
    narrConfirm = null;
    narrDelete = null;
    renderNarr('card');
  }
  /** Why `t` cannot be re-voiced here, or null: it has to say who voiced it, and a bridge has to speak. */
  function revoiceWhy(t) {
    const k = knownOf(t);
    if (!k) return editBase() == null ? 'needs write mode — it writes the recording' : 'reading the recording…';
    if (!k.engine) return 'this recording does not say which voice made it';
    return null;
  }
  /**
   * A track's 2D-character lip-sync, as the server found it (#1244):
   * `{ of, stale, why, job }`, or null when the deck plays no 2D character.
   */
  const lipsOf = (t) => (character.mode === 'viseme' ? knownOf(t)?.lipsync ?? null : null);
  /** Files whose lip-sync is not their audio's, and no job is already remaking them. */
  const lipsStale = (t) => {
    const l = lipsOf(t);
    return l && l.stale > 0 && !l.job?.running ? l.stale : 0;
  };
  let rhubarbSaid = false;   // "Rhubarb is not installed" is said once a session
  let lipsWatch = null;
  /**
   * Bring a track's lip-sync up to date: the edit server cuts every sidecar
   * that is missing or another recording's with Rhubarb, in the background,
   * and this follows its progress on the card. `quiet`: started by a
   * recording rather than asked for — nothing to say when nothing is stale.
   */
  async function updateLipsync(dir, { quiet = false } = {}) {
    const base = editBase();
    if (base == null) return;
    let j = null;
    try {
      const r = await deckFetch(`${base}${EDIT_ROUTES.postNarrationLipsync.path}?dir=${encodeURIComponent(dir)}`, { method: 'POST' });
      j = await r.json();
    } catch { /* server gone: the export remakes what is missing */ }
    if (!j) return;
    if (!j.ok) {
      if (j.rhubarb === false && quiet && rhubarbSaid) return;
      if (j.rhubarb === false) rhubarbSaid = true;
      toast(j.error ?? 'lip-sync could not be made', TOAST.linger);
      return;
    }
    if (!j.total) { if (!quiet) toast('lip-sync is up to date'); return; }
    toast(`lip-sync: cutting ${j.total} file${j.total === 1 ? '' : 's'} with Rhubarb — this takes a while`, TOAST.read);
    watchLipsync(dir);
  }
  /** Poll the track list while a lip-sync job runs; the card repaints with its progress. */
  function watchLipsync(dir) {
    clearInterval(lipsWatch);
    lipsWatch = setInterval(async () => {
      rememberTracks(await knownTracks());
      const l = narrKnown.get(dirKey(dir))?.lipsync;
      if (narrEl && narrView === 'card' && !narrConfirm) renderNarr('card');
      if (l?.job?.running) return;
      clearInterval(lipsWatch);
      lipsWatch = null;
      if (l?.job?.error) toast(`lip-sync not made: ${l.job.error}`, TOAST.linger);
      else if (l?.job) toast(`lip-sync: ${l.job.made} file${l.job.made === 1 ? '' : 's'} made`);
    }, 3000);
  }
  /** The card's lip-sync line: up to date, being made, or how many files are not. */
  function lipsFact(t) {
    const l = lipsOf(t);
    if (!l || !l.of) return null;
    if (l.job?.running) return ['lip-sync', `making it: ${l.job.done} of ${l.job.total} files`];
    if (!l.stale) return ['lip-sync', 'made from this recording'];
    return ['lip-sync', `out of date in ${l.stale} of ${l.of} file${l.of === 1 ? '' : 's'} (${l.why})`, true];
  }
  /** The one action that brings it up to date. */
  function lipsRow(t) {
    const n = lipsStale(t);
    const why = editBase() == null ? 'needs write mode — it writes the lip-sync files' : null;
    return {
      text: `Update lip-sync (${n} file${n === 1 ? '' : 's'})`,
      flavor: why ? '' : 'cut again from the audio with Rhubarb · nothing is re-recorded',
      blocked: why,
      commit: () => (why ? toast(why, TOAST.read) : updateLipsync(dirKey(t.dir))),
    };
  }
  async function chooseTrackVoice(t, { slides = null, onSaved = null } = {}) {
    const k = knownOf(t);
    if (!missingTrackVoice(k)) return;
    narrCardOf = t;
    narrConfirm = null;
    const choice = narrVoiceChoice = { t, slides, onSaved, voices: null, error: null, saving: false };
    renderNarr('trackvoice');
    try {
      const { voices } = await bridgeVoice({ engine: k.engine, roster: true });
      choice.voices = voices;
      if (!voices?.length) choice.error = `No voices available on ${engineName(k.engine)}`;
    } catch (e) {
      choice.error = e.message;
    }
    if (narrEl && narrVoiceChoice === choice) renderNarr('trackvoice');
  }

  async function saveTrackVoice(choice, picked) {
    if (choice.saving) return;
    const { t, slides, onSaved } = choice;
    const k = knownOf(t);
    const base = editBase();
    if (!missingTrackVoice(k) || base == null) return;
    choice.saving = true;
    choice.error = null;
    renderNarr('trackvoice');
    try {
      const r = await deckFetch(`${base}${EDIT_ROUTES.postNarrationRecord.path}?slide=1&kind=voice&dir=${encodeURIComponent(dirKey(t.dir))}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ engine: k.engine, voice: picked.name, voiceId: picked.id }),
      });
      const saved = await r.json();
      if (!r.ok || !saved.ok) throw new Error(saved.error ?? 'the voice could not be saved');
      narrKnown.set(dirKey(t.dir), { ...k, voice: saved.voice, voiceId: saved.voiceId });
      if (!narrEl || narrVoiceChoice !== choice) return;
      narrVoiceChoice = null;
      if (onSaved) { closeNarrPicker(); onSaved(); }
      else if (slides) armRevoice(t, slides);
      else renderNarr('card');
    } catch (e) {
      choice.saving = false;
      choice.error = e.message;
      if (narrEl && narrVoiceChoice === choice) renderNarr('trackvoice');
    }
  }

  function armRevoice(t, slides, beat = null) {
    if (missingTrackVoice(knownOf(t))) return chooseTrackVoice(t, beat ? { onSaved: () => armRevoice(t, slides, beat) } : { slides });
    narrCardOf = t;
    narrConfirm = { t, slides, beat };
    narrSel = 0;   // the yes, first
    renderNarr('card');
  }

  async function confirmRevoice(confirm) {
    if (confirm.pending) return;
    const { t, slides } = confirm;
    const k = knownOf(t);
    if (!k?.engine || recEl) return;
    if (missingTrackVoice(k)) return chooseTrackVoice(t, { slides });
    confirm.pending = true;
    confirm.error = null;
    renderNarr('card');
    try {
      const resolved = await bridgeVoice(k);
      if (!narrEl || narrConfirm !== confirm) return;
      if (!resolved.voice && !resolved.voiceId) throw new Error('the voice bridge returned no voice');
      if (confirm.beat) {
        await regenerateWorkspaceBeat(confirm, { ...resolved, style: k.style ?? '' });
        if (narrConfirm === confirm) { narrConfirm = null; switchWorkspace('Script'); }
      } else {
        closeNarrPicker();
        await revoiceTrack(t, slides, k, resolved);
      }
    } catch (e) {
      confirm.error = e.message;
    } finally {
      confirm.pending = false;
      if (narrEl && narrConfirm === confirm) renderNarr('card');
    }
  }
  // ── Where… (FACE_LAYOUT): where whoever is on screen shows on a slide ──
  // Placement belongs to the slide, whichever voice plays it: written to the
  // slide's data-face (or the deck's default corner), read by the one reader
  // the deck and the video share.
  let narrFace = null;
  const writePreviewKey = 'decklight-face-preview:' + location.pathname;
  let writePreviewOn = readPref(writePreviewKey) !== 'off';
  let writing = false;
  const currentFaceTrack = () => knownOf(narrSet);
  const canPreviewFace = () => writing && (character.mode === 'viseme' || !!currentFaceTrack()?.faces?.length);

  function refreshWritePreview() {
    if ((writing || workspaceTab === 'Presenter') && narrFace?.track) {
      const slides = filmedOf(narrFace.track);
      const slide = slides.includes(narrFace.slide) ? narrFace.slide : slides[0];
      if (showMyFace && slide) {
        const clip = narrFace.track.dir + '/slide-' + String(slide).padStart(2, '0') + '.mp4';
        character.showWritePreview('filmed', narrFace, clip, narrFace.faceKey);
      } else character.showWritePreview(null);
      return;
    }
    if ((!writePreviewOn || !canPreviewFace()) && !(workspaceTab === 'Presenter' && narrFace)) {
      character.showWritePreview(null);
      return;
    }
    const { slide, step } = instance.state;
    const filmed = showMyFace && currentFaceTrack()?.faces?.includes(slide);
    const kind = filmed ? 'filmed' : character.mode === 'viseme' ? 'viseme' : null;
    let at = placement.resolve(slide, step + 1, kind === 'filmed' ? currentFaceTrack()?.faceZoom : 1);
    if (narrFace?.slide === slide) {
      if (narrFace.scope === 'slide') at = narrFace;
      else if (at.kind === 'corner' && !at.at) at = { ...at, at: narrFace.at };
    }
    character.showWritePreview(kind, at);
  }
  async function setWriteMode(on) {
    writing = on;
    refreshWritePreview();
    if (!on) return;
    const tracks = await knownTracks();
    rememberTracks(tracks);
  }
  function toggleWritePreview() {
    writePreviewOn = !writePreviewOn;
    writePref(writePreviewKey, writePreviewOn ? null : 'off');
    refreshWritePreview();
  }
  instance.on('slide', refreshWritePreview);
  instance.on('build', refreshWritePreview);
  instance.on('rescan', refreshWritePreview);

  const CORNER_ORDER = ['tl', 'tr', 'bl', 'br'];
  const deckCorner = () => {
    const cfg = placement.settings();
    return cfg.position === 'auto' ? cfg.order[0] : cfg.position;
  };
  const cornerSaid = (at) => Object.keys(FACE_CORNERS).find((k) => FACE_CORNERS[k] === at).replace('-', ' ');
  function cropControls(card, initial, onCrop) {
    let crop = validFaceCrop(initial) ? initial : NO_CROP;
    const group = document.createElement('fieldset');
    group.className = 'face-crop-controls';
    const legend = document.createElement('legend');
    legend.textContent = 'Crop camera edges (%)';
    group.append(legend);
    for (const edge of CROP_EDGES) {
      const label = document.createElement('label');
      label.textContent = edge;
      const input = document.createElement('input');
      Object.assign(input, { type: 'number', min: '0', max: '99', step: '1', value: String(crop[edge]) });
      input.addEventListener('input', () => {
        const next = { ...crop, [edge]: input.valueAsNumber };
        const valid = validFaceCrop(next);
        input.setCustomValidity(valid ? '' : 'Leave part of the camera frame visible.');
        if (valid) { crop = next; onCrop(crop); }
      });
      input.addEventListener('change', () => {
        input.value = String(crop[edge]);
        input.setCustomValidity('');
      });
      label.append(input);
      group.append(label);
    }
    card.append(group);
  }
  function openFacePlacement(from = 'tracks', scope = 'slide', track = null) {
    const slide = instance.state.slide;
    const attr = scope === 'slide' ? faceAttribute(instance._sections?.[slide - 1]) : null;
    const beat = instance.state.step + 1;
    const initial = faceLayout(attr, beat, knownOf(track)?.faceZoom, placement.settings().position === 'auto' ? 'auto' : 'corner');
    const rule = parseFaceLayout(attr).rules.filter((r) => r.from <= beat).at(-1);
    narrFace = {
      ...initial, from, scope, slide, track, beat,
      faceKey: knownOf(track)?.faceKey ?? null, cornerZoom: knownOf(track)?.faceZoom ?? 1,
      faceCrop: knownOf(track)?.faceCrop ?? NO_CROP, faceSpill: knownOf(track)?.faceSpill !== false,
      explicitZoom: rule?.zoom != null, at: initial.at ?? deckCorner(),
      byBeat: parseFaceLayout(attr).rules.some((r) => r.from > 1),
    };
    if (workspaceTab) {
      narrFace.editKey = [slide, beat, track?.dir ?? '', attr ?? ''].join('/');
      Object.assign(narrFace, placementEdits.get(narrFace.editKey), footageEdits.get(track?.dir));
      if (narrFace.kind === 'corner' && !narrFace.explicitZoom) narrFace.zoom = narrFace.cornerZoom;
    }
    renderNarr('face');
  }
  async function saveFootage(dir, changes) {
    const base = editBase();
    if (base == null) throw new Error('Open the deck in write mode to change the recording.');
    const response = await deckFetch(base + EDIT_ROUTES.postNarrationFaceKey.path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dir: dirKey(dir), ...changes }),
    });
    const saved = await response.json();
    if (!response.ok || !saved.ok) throw new Error(saved.error || 'The camera settings could not be saved.');
    const k = knownOf({ dir });
    if (k) Object.assign(k, { faceKey: saved.faceKey, faceZoom: saved.faceZoom, faceCrop: saved.faceCrop, faceSpill: saved.faceSpill });
    manifests.delete(dir + '/manifest.json');
    refreshWritePreview();
  }
  async function saveFace(slides, face, placement, atBeat = null) {
    const draft = narrFace;
    const base = editBase();
    if (base == null || draft.saving || draft.sampling) return;
    draft.saving = true;
    const editingWorkspace = !!workspaceTab;
    if (editingWorkspace) renderNarr('face');
    const isDefault = draft.scope === 'deck';
    const path = isDefault ? EDIT_ROUTES.postConfig.path : EDIT_ROUTES.postSlideFace.path;
    const corner = draft.kind === 'auto' ? 'auto' : draft.at;
    const payload = isDefault ? { set: { 'narration.character.position': corner } } : { slides, face, ...(atBeat ? { atBeat } : {}) };
    try {
      if (draft.track && (!editingWorkspace || !placement)) {
        const k = knownOf(draft.track);
        const changes = {};
        if (draft.faceKey !== (k.faceKey ?? null)) changes.key = draft.faceKey ?? 'off';
        if (draft.faceSpill !== (k.faceSpill !== false)) changes.spill = draft.faceSpill;
        if (CROP_EDGES.some((edge) => draft.faceCrop[edge] !== (k.faceCrop ?? NO_CROP)[edge])) changes.crop = draft.faceCrop;
        if (draft.cornerZoom !== (k.faceZoom ?? 1)) changes.zoom = draft.cornerZoom;
        if (Object.keys(changes).length) await saveFootage(draft.track.dir, changes);
        if (!placement) {
          if (workspaceTab) toast('Footage settings saved for all filmed slides', TOAST.short);
          if (!workspaceTab && narrFace === draft && narrEl) renderNarr(draft.from);
          return;
        }
      }
      const r = await deckFetch(base + path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? r.status);
    } catch (e) {
      toast(`could not save placement: ${e.message}`, TOAST.long);
      return;
    } finally {
      draft.saving = false;
      if (workspaceTab && narrFace === draft && narrEl) renderNarr('face');
    }
    if (isDefault) {
      config.narration ??= {};
      config.narration.character ??= {};
      config.narration.character.position = corner;
    } else {
      for (const n of slides) {
        const sec = instance._sections?.[n - 1];
        const value = atBeat == null ? face : placeFaceAtBeat(sec?.getAttribute('data-face'), atBeat, face);
        if (value) sec?.setAttribute('data-face', value); else sec?.removeAttribute('data-face');
      }
    }
    refreshWritePreview();
    toast(`placement saved · ${UNDO_CHORD} undoes it`, TOAST.normal);
    if (narrEl && narrFace === draft) renderNarr(workspaceTab ? 'face' : draft.from);
  }
  /** The live voice into a folder: the synthesized recorder, offered where a voice is added or kept. */
  function saveLiveRow() {
    const why = onBrowser() ? "the browser's voice cannot be saved — it needs the voice bridge"
      : liveEngine ? null : 'choose an AI voice first · Change voice…';
    return {
      text: 'Save with the deck…',
      flavor: why ? '' : `generates a recording of ${liveCfg.voice} · it then plays anywhere, no connection needed`,
      blocked: why,
      commit: () => {
        if (why) return toast(why, TOAST.read);
        closeNarrPicker();
        openRecordDialog();
      },
    };
  }
  /** The rows every voice's card ends with: hear it from here, and choose it. */
  function voiceTail(t) {
    narrRows.push({
      text: `Listen from slide ${instance.state.slide}`,
      commit: () => useVoice(t, { play: true }),
    });
    if (t !== narrSet) {
      narrRows.push({
        text: 'Use this voice',
        flavor: narrSet ? `instead of ${narrSet.live ? liveCfg.voice : voiceName(narrSet)}` : 'the deck is silent now',
        commit: () => useVoice(t),
      });
    }
  }
  /**
   * Deleting a recorded voice: what would go is asked of the server first, so
   * the card can say it (how many files, how much) before anything is
   * touched. The yes deletes the folder and the deck's listing of it; the
   * deck reloads without it.
   */
  async function armDeleteVoice(t) {
    const base = editBase();
    if (base == null) return toast('needs write mode: deleting a voice removes its files', TOAST.read);
    const del = narrDelete = { t, files: null, bytes: null, pending: true, error: null };
    // Cancel is the row selected: a stray ⏎ must not be the one that deletes
    narrSel = 1;
    renderNarr('card');
    try {
      const r = await deckFetch(`${base}${EDIT_ROUTES.postNarrationDelete.path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir: dirKey(t.dir), dry: true }),
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error ?? 'the server did not say what it holds');
      Object.assign(del, { files: j.files, bytes: j.bytes });
    } catch (e) { del.error = String(e.message || e); }
    del.pending = false;
    if (narrEl && narrDelete === del) renderNarr('card');
  }
  async function confirmDeleteVoice(del) {
    if (del.pending || del.error || del.files == null) return;
    del.pending = true;
    renderNarr('card');
    const { t } = del;
    const name = voiceName(t);
    try {
      // the voice stops before its files go; it is un-chosen only once they have
      if (t === narrSet && (narrating || narrPaused)) stopNarration();
      const r = await deckFetch(`${editBase()}${EDIT_ROUTES.postNarrationDelete.path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir: dirKey(t.dir) }),
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error ?? 'the voice was not deleted');
      if (t === narrSet) { narrSet = null; syncCamera(); persistNarr(); }
      if (narrFace?.track === t) { narrFace = null; character.showWritePreview(null); }
      if (narrSets.includes(t)) narrSets.splice(narrSets.indexOf(t), 1);
      narrKnown.delete(dirKey(t.dir));
      narrDelete = null;
      toast(`🗑 ${name} deleted: ${j.files} file${j.files === 1 ? '' : 's'} removed from ${j.dir}/`, TOAST.long);
      if (!narrEl) return;
      if (workspaceTab) switchWorkspace('Voice');
      else renderNarr('tracks');
    } catch (e) {
      del.pending = false;
      del.error = String(e.message || e);
      if (narrEl && narrDelete === del) renderNarr('card');
    }
  }
  const sizeSaid = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB`
    : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);

  const workspaceTrack = () => narrSet ?? narrSets.find((t) => filmedOf(t).includes(instance.state.slide))
    ?? narrSets.find(isMine) ?? narrSets[0] ?? null;

  function workspaceCamera() {
    if (filmedOf(narrSet).length) return narrSet;
    return narrSets.find((t) => filmedOf(t).includes(instance.state.slide)) ?? narrSets.find((t) => filmedOf(t).length);
  }

  // The Record button's own choices: open or not, and how much of the deck a take covers.
  let recordMenu = false, recordScope = 'this';
  const SCREEN_SAID = { camera: 'My camera', cartoon: 'Cartoon character', head: 'Talking head', nobody: 'Nobody' };

  function switchWorkspace(tab) {
    narrConfirm = null;
    workspaceTab = tab;
    if (tab === 'Presenter') {
      const camera = workspaceCamera();
      openFacePlacement('studio', 'slide', showMyFace && (!narrSet || narrSet === camera) ? camera : null);
    } else renderNarr('studio');
  }

  /**
   * Record from the panel. The panel stays where it is and the recorder takes
   * its place, so the slide being narrated is in view for the whole take.
   * `setup` opens the recorder's own card first (microphone, folder, count-in)
   * instead of starting at once.
   */
  async function workspaceRecord({ beat = null, scope = 'this', setup = false } = {}) {
    const sl = instance.state.slide;
    const back = workspaceTab, panel = narrEl;
    await editReady();
    rememberTracks(await knownTracks());
    if (panel !== narrEl || workspaceTab !== back || sl !== instance.state.slide) return;
    const voice = workspaceTrack();
    const t = isMine(voice) ? voice : narrSets.find(isMine);
    recordMenu = false;
    renderNarr(narrView);
    priorWorkspaceRange = recRange;
    const last = instance.state.totalSlides;
    recRange = scope === 'all' ? null : scope === 'rest' && sl < last ? `${sl}-${last}` : String(sl);
    micRedo = beat == null ? null : { sl, i: beat };
    openMicRecorder({
      dir: t?.dir, label: t?.label, only: scope === 'this' ? [sl] : null, workspace: back, autostart: !setup,
      again: !!knownOf(t)?.slides?.includes(sl),
    });
  }

  // One thing plays at a time in the panel: a beat, a slide, a voice heard on this slide.
  let beatPlayer = null;
  function stopBeat() {
    if (!beatPlayer) return;
    try { beatPlayer.audio.pause(); } catch { /* already gone */ }
    if (beatPlayer.btn.isConnected) beatPlayer.btn.textContent = '▶';
    beatPlayer = null;
  }
  function listenButton(label, url) {
    const btn = workspaceButton('▶', async () => {
      if (beatPlayer?.btn === btn) return stopBeat();
      stopBeat();
      const src = await url();
      if (!src) return toast('Nothing is recorded here yet.', TOAST.normal);
      const audio = new Audio(src);
      beatPlayer = { audio, btn };
      btn.textContent = '■';
      audio.addEventListener('ended', () => { if (beatPlayer?.audio === audio) stopBeat(); });
      audio.play().catch((e) => {
        if (beatPlayer?.audio === audio) stopBeat();
        toast('Could not play it: ' + String(e?.message ?? e), TOAST.long);
      });
    });
    btn.className = 'nw-listen';
    btn.setAttribute('aria-label', label);
    return btn;
  }
  async function savedSlideUrl(slide, t) {
    if (!t || t.live) return null;
    if (!t.manifest) return slideFileUrl(slide, t);
    try { return slideFileUrl(slide, t, await loadManifest(t.manifest)); } catch { return null; }
  }
  const savedBeatUrl = (slide, t, file, ext) => new URL(
    `${t.dir}/slide-${String(slide).padStart(2, '0')}-${String(file).padStart(2, '0')}.${ext}?t=${Date.now()}`, location.href).href;

  /** What the chosen voice holds for a slide, in a word: the chip on each beat. */
  function beatStatus(t, slide) {
    if (!t) return { text: 'no voice yet', kind: 'none' };
    if (t.live) return { text: 'spoken live', kind: 'ok' };
    const known = knownOf(t);
    if (known?.slides && !known.slides.includes(slide)) return { text: 'not recorded', kind: 'none' };
    const drift = driftOf(t).filter((d) => d.slide === slide);
    if (drift.length) return { text: 'out of date', kind: 'old', why: driftWhy(t, drift) };
    return { text: 'recorded', kind: 'ok' };
  }
  const beatNow = (count) => Math.min(instance.state.step, count - 1);

  /** A beat's words into the slide's notes. Throws with the reason when they cannot be saved. */
  async function saveBeatWords(slide, i, text) {
    const next = notesWithBeat(notesDraftOf(slide), i, text);
    if (next.why) throw new Error(next.why);
    if (!priorScripts.has(slide)) priorScripts.set(slide, notesSegs(slide).slice());
    const r = await deckFetch(editBase() + EDIT_ROUTES.postSlideNotes.path, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slide, text: next.text }) });
    if (!r.ok) throw new Error(await r.text());
    if (scriptEdits.get(slide + '/' + i) === text) scriptEdits.delete(slide + '/' + i);
  }
  /**
   * Words typed and not yet saved are saved before the panel moves on: to
   * another slide, or closed. A box that is removed while it has the caret
   * never says it was left, so leaving the box cannot be the only way.
   */
  function flushScript() {
    if (editBase() == null) return;
    for (const [key, text] of [...scriptEdits]) {
      const [slide, i] = key.split('/').map(Number);
      saveBeatWords(slide, i, text).catch((e) => toast(`Slide ${slide}, beat ${i + 1} was not saved: ${e.message}`, TOAST.read));
    }
  }

  /**
   * The slide, one beat per row: its words (edited in place, saved when you
   * leave the box), what the chosen voice holds for it, a way to hear it and
   * the way to do it again.
   */
  function workspaceScript(body, slide) {
    const t = workspaceTrack();
    const raw = notesDraftOf(slide);
    const parts = raw.split(CLICK_MARK);
    const plan = recordPlan(notesSegs(slide), buildSteps(slide));
    const why = editBase() == null ? 'Open the deck in write mode to edit the script.' : '';
    const recorded = knownOf(t);
    const segmented = !!(recorded?.segments || t?.segments);
    const ext = t?.ext ?? recorded?.ext ?? 'wav';
    const held = !!t && !t.live && (recorded?.slides ? recorded.slides.includes(slide) : !!recorded || !!t.manifest);
    const canRetake = plan.length > 1 && recorded?.slides?.includes(slide) && segmented;
    const rules = parseFaceLayout(instance._sections[slide - 1].getAttribute('data-face')).rules;
    let status = beatStatus(t, slide);
    const repaints = [];
    const list = document.createElement('ol');
    list.className = 'nw-beats';
    body.append(list);
    parts.forEach((part, i) => {
      const item = document.createElement('li');
      item.className = 'nw-beat';
      item.classList.toggle('cur', i === beatNow(parts.length));
      const key = slide + '/' + i;
      let original = writtenMarks(part.trim());
      const take = plan.findIndex((b) => b.seg === i);
      const number = workspaceButton(String(i + 1), () => instance.goto(slide, Math.min(i, buildSteps(slide))));
      number.className = 'nw-beat-n';
      number.setAttribute('aria-label', 'Show the slide at beat ' + (i + 1));
      const field = document.createElement('textarea');
      field.value = scriptEdits.get(key) ?? original;
      field.setAttribute('aria-label', 'Script for beat ' + (i + 1));
      field.placeholder = 'What you say here';
      field.readOnly = !!why;
      if (why) field.title = why;
      field.rows = 2;
      const chip = document.createElement('span');
      const paint = ({ text, kind, why: title }) => {
        chip.className = 'nw-chip ' + kind;
        chip.textContent = text;
        chip.title = title ?? '';
      };
      const repaint = () => paint(field.value === original ? status : { text: 'not saved yet', kind: 'old' });
      repaint();
      repaints.push(repaint);
      let saving = false;
      const save = async () => {
        if (saving || why || field.value === original) return;
        const latest = notesDraftOf(slide);
        if (writtenMarks((latest.split(CLICK_MARK)[i] ?? '').trim()) !== original) return toast('This beat changed elsewhere. Reopen Narration to review it.', TOAST.long);
        const text = field.value;
        saving = true;
        paint({ text: 'saving…', kind: 'none' });
        try {
          await saveBeatWords(slide, i, text);
          original = writtenMarks(canonMarks(text.trim()));
          rememberTracks(await knownTracks());
          // the take no longer matches the words: every beat of the slide says so
          status = beatStatus(workspaceTrack(), slide);
          if (!held) paint({ text: 'words saved', kind: 'ok' });
          repaints.forEach((again) => { if (!held && again === repaint) return; again(); });
        } catch (e) {
          if (chip.isConnected) paint({ text: 'not saved', kind: 'old', why: e.message });
          toast(e.message, TOAST.long);
        } finally { saving = false; }
      };
      field.addEventListener('input', () => {
        if (field.value === original) scriptEdits.delete(key); else scriptEdits.set(key, field.value);
        repaint();
      });
      // leaving the box saves it; `change` covers a box left without a blur reaching it
      field.addEventListener('blur', save);
      field.addEventListener('change', save);
      const meta = document.createElement('div');
      meta.className = 'nw-beat-meta';
      meta.append(chip);
      const rule = rules.find((r) => r.from === i + 1);
      if (rule) meta.append(Object.assign(document.createElement('small'), { textContent: 'on screen · ' + (faceValue(rule) || 'corner') }));
      meta.append(Object.assign(document.createElement('span'), { className: 'nw-gap' }));
      if (held && take >= 0) {
        const file = plan[take].file;
        if (segmented && t.dir && file != null && plan.length > 1) {
          meta.append(listenButton('Listen to beat ' + (i + 1), () => savedBeatUrl(slide, t, file, ext)));
        } else if (plan.length === 1) meta.append(listenButton('Listen to this slide', () => savedSlideUrl(slide, t)));
      }
      if (canRetake && take >= 0 && !isMine(t) && recorded?.engine && ext === 'wav' && notesSegs(slide).every(hasWords)) {
        meta.append(workspaceButton('Regenerate…', () => armRevoice(t, [slide], { file: plan[take].file, seg: i }), revoiceWhy(t)));
      }
      if (canRetake && take >= 0 && isMine(t)) meta.append(workspaceButton('Retake', () => workspaceRecord({ beat: take }), micUnavailable()));
      item.append(number, field, meta);
      list.append(item);
    });
    const more = document.createElement('div');
    more.className = 'nw-more';
    if (t && !isMine(t) && !t.live) more.append(workspaceButton('Regenerate slide…', () => armRevoice(t, [slide]), revoiceWhy(t)));
    if (openWriting()) more.append(workspaceButton('Writing tools…', () => { closeNarrPicker(); openWriting()?.(); }));
    if (more.childElementCount) body.append(more);
  }

  async function regenerateWorkspaceBeat(confirm, request) {
    const { t, slides: [slide], beat } = confirm;
    const words = notesSegs(slide)[beat.seg];
    const args = { words, before: priorScripts.get(slide) ?? notesSegs(slide) };
    const query = new URLSearchParams({ slide, seg: beat.file, kind: 'synth-beat', dir: dirKey(t.dir) });
    const post = async (payload) => {
      const r = await deckFetch(editBase() + `${EDIT_ROUTES.postNarrationRecord.path}?` + query, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      const reply = await r.json();
      if (!r.ok || !reply.ok) throw new Error(reply.error ?? 'Could not save this beat.');
      return reply;
    };
    const { hash } = await post(args);
    if (!narrEl || narrConfirm !== confirm) return;
    const take = await stitchSlideWav(slide, recRun, request, beat.file);
    if (!narrEl || narrConfirm !== confirm) return;
    const wav = take?.segments.find((seg) => seg.file === beat.file)?.wav;
    if (!wav) throw new Error('The voice returned no audio for this beat.');
    const encoded = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(wav);
    });
    if (!narrEl || narrConfirm !== confirm) return;
    await post({ ...args, hash, wav: encoded });
    priorScripts.delete(slide);
    rememberTracks(await knownTracks());
    toast('Regenerated beat ' + (beat.seg + 1) + ' on slide ' + slide, TOAST.short);
  }

  /**
   * Who speaks: nobody, your own voice, the AI voices saved with the deck and
   * the one that is generated as you present. Picking one is using it.
   */
  function workspaceVoice(body, slide) {
    const list = document.createElement('div');
    list.className = 'nw-choices';
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', 'Who speaks');
    body.append(list);
    const heading = (text) => list.append(Object.assign(document.createElement('h3'), { textContent: text }));
    const record = () => { recordMenu = true; switchWorkspace('Script'); };
    list.append(workspaceChoice({
      name: 'Nobody', line: 'The deck is silent', checked: !narrSet,
      pick: () => { stopNarration(); narrSet = null; syncCamera(); persistNarr(); renderNarr('studio'); },
    }));
    const row = (t) => {
      const line = voiceLine(t);
      const actions = [listenButton('Listen to ' + voiceName(t) + ' on this slide', () => savedSlideUrl(slide, t))];
      if (driftOf(t).length) { const fix = fixAct(t); actions.push(workspaceButton(fix.text, fix.run)); }
      actions.push(workspaceButton('Manage…', () => openVoiceCard(t)));
      return workspaceChoice({ name: voiceName(t), line: line.text, warn: line.warn, checked: t === narrSet, pick: () => useVoice(t), actions });
    };
    const mine = narrSets.filter(isMine);
    heading('Mine');
    if (!mine.length) {
      list.append(workspaceChoice({
        name: 'My voice', line: 'Not recorded yet · read the script into your microphone', checked: false, pick: record,
        actions: [workspaceButton('Record…', record, micUnavailable())],
      }));
    }
    for (const t of mine) list.append(row(t));
    heading('AI voices');
    for (const t of narrSets) if (!isMine(t)) list.append(row(t));
    const save = saveLiveRow();
    list.append(workspaceChoice({
      name: liveCfg.voice ?? 'AI voice',
      line: (liveEngine ? engineName(liveEngine) + ' · ' : '') + 'needs a connection while you present',
      checked: !!narrSet?.live,
      pick: () => (liveFound ? useVoice(LIVE_TRACK) : renderNarr('voices')),
      actions: [workspaceButton('Change…', () => renderNarr('voices')),
        ...(narrSet?.live && !save.blocked ? [workspaceButton('Save with the deck…', save.commit)] : [])],
    }));
    const more = workspaceButton('More AI voices…', () => renderNarr('voices'));
    more.className = 'nw-link';
    list.append(more);
  }

  // The presenter on the slide, while its placement is edited: dragged to a
  // corner, and resized from the handle on its inner side.
  let placeEl = null;
  function removePlaceHandle() { placeEl?.remove(); placeEl = null; }
  function placeHandle(draft, update) {
    // the one that is showing: the cartoon and the filmed presenter are separate overlays
    const shown = () => [...root.querySelectorAll(':scope > .decklight-character')].find((c) => c.getBoundingClientRect().width > 0);
    let el = shown();
    if (!['corner', 'overlay'].includes(draft.kind) || editBase() == null) return removePlaceHandle();
    if (!placeEl) {
      placeEl = document.createElement('div');
      placeEl.className = 'nw-place';
      placeEl.append(Object.assign(document.createElement('span'), { className: 'nw-place-size', title: 'Drag to resize' }));
      root.append(placeEl);
    }
    const handle = placeEl;
    const fit = () => {
      if (placeEl !== handle) return;
      el = shown() ?? el;
      handle.hidden = !el?.isConnected;
      if (handle.hidden) return;
      const r = el.getBoundingClientRect(), o = root.getBoundingClientRect();
      Object.assign(handle.style, { left: r.left - o.left + 'px', top: r.top - o.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      handle.dataset.corner = draft.at;
      handle.title = draft.kind === 'corner' ? 'Drag to another corner' : '';
    };
    fit();
    setTimeout(fit, 320);   // the presenter eases into its place; the handle follows it there
    handle.onpointerdown = (down) => {
      down.preventDefault();
      if (!el) return;
      const sizing = down.target.classList.contains('nw-place-size');
      const o = root.getBoundingClientRect();
      const px = (name) => parseFloat(root.style.getPropertyValue(name)) || 0;
      const midX = o.left + px('--nw-left') + px('--nw-width') / 2, midY = o.top + px('--nw-top') + px('--nw-height') / 2;
      const box = el.getBoundingClientRect();
      const anchorX = draft.at.endsWith('l') ? box.left : box.right, anchorY = draft.at.startsWith('t') ? box.top : box.bottom;
      const reach = Math.hypot(down.clientX - anchorX, down.clientY - anchorY) || 1;
      const zoom = draft.zoom;
      handle.setPointerCapture?.(down.pointerId);
      handle.onpointermove = (move) => {
        if (sizing) {
          const next = Math.round(Math.min(FACE_ZOOM_MAX, Math.max(FACE_ZOOM_MIN,
            zoom * Math.hypot(move.clientX - anchorX, move.clientY - anchorY) / reach)) * 20) / 20;
          if (next === draft.zoom) return;
          draft.zoom = next; draft.explicitZoom = true;
        } else {
          if (draft.kind !== 'corner') return;
          const at = (move.clientY < midY ? 't' : 'b') + (move.clientX < midX ? 'l' : 'r');
          if (at === draft.at) return;
          draft.at = at;
        }
        update();
      };
      handle.onpointerup = handle.onpointercancel = () => {
        handle.onpointermove = null;
        if (draft === narrFace) renderNarr('face');
      };
    };
  }

  /** What the Record button opens: voice or voice and face, how much, then go. */
  function workspaceRecordMenu(card, slide) {
    const menu = workspaceGroup(card, 'Record');
    menu.className = 'nw-record';
    const blocked = micUnavailable();
    if (blocked) {
      menu.append(Object.assign(document.createElement('p'), { textContent: blocked }));
      return;
    }
    const camera = camAvailable();
    const face = camera && micPrefs().face;
    const setFace = (on) => {
      cameraAsked = null;   // a click is newer than ?camera
      writeJson(MIC_PREFS, { ...readJson(MIC_PREFS, {}), face: on });
      renderNarr(narrView);
    };
    const how = document.createElement('div');
    how.className = 'nw-choices';
    how.setAttribute('role', 'radiogroup');
    how.setAttribute('aria-label', 'What to record');
    how.append(
      workspaceChoice({ name: 'My voice', line: 'Microphone only', checked: !face, pick: () => setFace(false) }),
      workspaceChoice({
        name: 'My voice and my face', line: camera ? 'Microphone and camera, filmed while you read' : 'No camera was found',
        checked: face, pick: () => setFace(true), unavailable: !camera && 'No camera was found',
      }));
    const empty = !notesText(slide) && 'This slide has no words yet';
    const scope = recordScope === 'this' && empty ? 'rest' : recordScope;
    const prefs = micPrefs();
    const setup = document.createElement('p');
    setup.className = 'nw-how';
    setup.append((prefs.countIn ? prefs.countIn + ' s count-in' : 'No count-in') + ' · one take per ' + prefs.takes,
      workspaceButton('Microphone and setup…', () => workspaceRecord({ scope, setup: true })));
    const start = workspaceButton('Start recording', () => workspaceRecord({ scope }));
    start.className = 'nw-primary';
    menu.append(how,
      workspaceSegments('How much to record', [['this', 'This slide', empty], ['rest', 'From here on'], ['all', 'Whole deck']], scope,
        (id) => { recordScope = id; renderNarr(narrView); }),
      setup, start);
  }

  function autoChoice(container, draft) {
    if (draft.kind !== 'auto') return;
    const picked = placement.resolve(draft.slide, draft.beat, draft.zoom, draft);
    const label = picked.kind === 'hide' ? 'Hidden' : cornerSaid(picked.at) + ' · ' + picked.size + 'px';
    const note = document.createElement('p');
    note.textContent = label + ' — ' + picked.reason;
    container.append(note);
    if (draft.scope === 'slide') container.append(workspaceButton('Use this placement', () =>
      saveFace([draft.slide], faceValue(picked), true, draft.byBeat ? draft.beat : null),
      editBase() == null ? 'Open the deck in write mode to save changes.' : ''));
    return picked;
  }

  function workspacePresenter(body, slide) {
    const t = workspaceCamera();
    const camera = !!t;
    const draft = narrFace;
    const source = draft?.track ? 'camera' : onScreen();
    const bridge = character.bridgeInfo;
    const engines = bridge?.engines?.video ?? [];
    const choose = (value) => {
      if (camera) {
        showMyFace = value === 'camera'; writePref(showFaceKey, showMyFace ? null : 'off');
        if (value === 'camera' && narrSet !== t) useVoice(t);
        syncCamera();
      }
      if (value === 'head') {
        if (engines.length * Math.max(1, bridge.portraits?.length ?? 0) > 1) return renderNarr('charvideo');
        character.setMode('video', { engine: engines[0], portrait: bridge.portraits?.[0] ?? 'default' });
      } else if (value !== 'camera') character.setMode(value === 'cartoon' ? 'viseme' : 'off');
      switchWorkspace('Presenter');
    };
    const who = document.createElement('div');
    who.className = 'nw-choices';
    who.setAttribute('role', 'radiogroup');
    who.setAttribute('aria-label', 'Who is on screen');
    const filmed = camera ? filmedOf(t).length : 0;
    const film = () => {
      cameraAsked = null;
      writeJson(MIC_PREFS, { ...readJson(MIC_PREFS, {}), face: true });
      recordMenu = true;
      camProbe().then(() => { if (narrEl && recordMenu) renderNarr(narrView); });
      switchWorkspace('Script');
    };
    who.append(
      workspaceChoice({ name: 'Nobody', line: 'Slides only', checked: source === 'nobody', pick: () => choose('nobody') }),
      workspaceChoice({
        name: 'My camera', checked: source === 'camera', pick: camera ? () => choose('camera') : film,
        line: camera ? `Filmed with ${voiceName(t)} · ${filmed} slide${filmed === 1 ? '' : 's'}` : 'Filmed while you record your own voice',
        actions: camera ? [] : [workspaceButton('Record…', film, micUnavailable())],
      }),
      workspaceChoice({ name: 'A cartoon character', line: 'Its lips follow any voice', checked: source === 'cartoon', pick: () => choose('cartoon') }),
      workspaceChoice({
        name: 'A talking head of me', line: engines.length ? 'Made from a portrait' : 'Needs the lip-sync bridge',
        checked: source === 'head', pick: () => choose('head'), unavailable: !engines.length && 'Needs the lip-sync bridge',
      }));
    body.append(who);
    if (character.solo && (source === 'cartoon' || source === 'head')) {
      body.append(workspaceButton('Use slide placement instead of full-screen solo', () => { character.setSolo(false); renderNarr('face'); }));
    }
    if (source === 'cartoon') {
      const art = workspaceGroup(body, 'Character artwork', 'Deck');
      const cfg = config.narration?.character ?? {};
      if (cfg.sprites) art.append('Deck sprite set');
      else {
        const choices = [['', 'Decklight character']];
        for (const svg of document.querySelectorAll('svg[id]')) {
          if (!/^[A-Za-z_][\w-]{0,127}$/.test(svg.id) || !svg.querySelector('[data-mouth]') || svg.closest('.decklight-character')) continue;
          choices.push(['#' + svg.id, svg.querySelector('title')?.textContent || svg.id]);
        }
        const custom = !!cfg.svg && !choices.some(([ref]) => ref === cfg.svg);
        if (custom) choices.push(['current', 'Configured deck artwork']);
        art.append(workspaceSelect('Artwork', choices, custom ? 'current' : cfg.svg ?? '', async (ref) => {
          if (ref === 'current') return;
          try {
            const r = await deckFetch(editBase() + EDIT_ROUTES.postConfig.path, { method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ set: { 'narration.character.svg': ref } }) });
            if (!r.ok) throw new Error('Could not save character artwork.');
            config.narration ??= {}; config.narration.character ??= {};
            config.narration.character.svg = ref;
            character.setArtwork(ref);
          } catch (e) { toast(e.message, TOAST.normal); }
          if (workspaceTab === 'Presenter' && narrView === 'face') renderNarr('face');
        }));
        art.querySelector('select').disabled = editBase() == null || choices.length === 1;
      }
    }
    if (source === 'head') body.append(workspaceButton('Choose portrait…', () => renderNarr('charvideo')));
    if (bridge?.film) body.append(workspaceButton('Make my portrait…', filmRow(bridge).commit));
    if (source === 'nobody' || !draft) { character.previewFace(null); refreshWritePreview(); removePlaceHandle(); return; }
    const disabled = editBase() == null ? 'Open the deck in write mode to save changes.' : draft.saving ? 'Saving changes' : draft.sampling ? 'Sampling the screen' : '';
    const group = workspaceGroup(body, 'Where I am', draft.byBeat ? 'Slide ' + slide + ' · from beat ' + draft.beat : 'Slide ' + slide);
    const update = () => {
      const { kind, zoom, explicitZoom, at, byBeat, faceKey, faceCrop, faceSpill, cornerZoom } = draft;
      placementEdits.set(draft.editKey, { kind, zoom, explicitZoom, at, byBeat });
      if (draft.track) footageEdits.set(draft.track.dir, { faceKey, faceCrop, faceSpill, cornerZoom });
      character.previewFace(draft);
      refreshWritePreview();
      placeHandle(draft, update);
    };
    const steps = buildSteps(slide);
    if (steps) group.append(workspaceSelect('Apply from', Array.from({ length: steps + 1 }, (_, step) =>
      [String(step), step ? 'Beat ' + (step + 1) : 'Start of slide']), String(draft.byBeat ? draft.beat - 1 : 0), (value) => {
      const step = Number(value);
      instance.goto(slide, step);
      openFacePlacement('studio', 'slide', draft.track);
      narrFace.byBeat = step > 0;
      renderNarr('face');
    }));
    const placements = [['auto', 'Auto'], ['corner', 'Corner'], ['overlay', 'Over the slide'], ['full', 'Only me'], ['hide', 'Hidden']];
    group.append(workspaceSegments('Layout', placements, draft.kind, (kind) => {
      draft.kind = kind;
      if (!draft.explicitZoom) draft.zoom = kind === 'corner' ? draft.cornerZoom : 1;
      renderNarr('face');
    }));
    autoChoice(group, draft);
    if (['corner', 'overlay'].includes(draft.kind) && !disabled) {
      group.append(Object.assign(document.createElement('p'), { className: 'nw-hint',
        textContent: draft.kind === 'corner' ? 'Drag the presenter on the slide to another corner, or its handle to resize.' : 'Drag the handle on the slide to resize.' }));
    }
    if (draft.kind === 'corner') group.append(workspaceSelect('Corner', CORNER_ORDER.map((id) => [id, cornerSaid(id)]), draft.at,
      (at) => { draft.at = at; update(); }));
    if (draft.kind !== 'hide' && draft.kind !== 'auto') {
      const label = document.createElement('label');
      const zoom = Object.assign(document.createElement('input'), { type: 'number', min: FACE_ZOOM_MIN, max: FACE_ZOOM_MAX, step: '0.05', value: draft.zoom });
      zoom.addEventListener('input', () => {
        if (validFaceZoom(zoom.valueAsNumber)) { draft.zoom = zoom.valueAsNumber; draft.explicitZoom = true; update(); }
      });
      zoom.addEventListener('change', () => { zoom.value = draft.zoom; });
      const slider = Object.assign(document.createElement('input'), { type: 'range', min: FACE_ZOOM_MIN, max: FACE_ZOOM_MAX, step: 0.05, value: draft.zoom });
      slider.setAttribute('aria-label', 'Presenter zoom');
      slider.addEventListener('input', () => { zoom.value = slider.value; zoom.dispatchEvent(new Event('input')); });
      zoom.addEventListener('input', () => { slider.value = draft.zoom; });
      label.append('Size (×)', zoom); group.append(label, slider);
    }
    const save = (slides, beat) => saveFace(slides, faceValue(draft.kind === 'corner' && !draft.explicitZoom ? { ...draft, zoom: 1 } : draft), true, beat);
    group.append(workspaceButton('Save placement', () => save([slide], draft.byBeat ? draft.beat : 1), disabled));
    if (rangePicker) group.append(workspaceButton('Use on other slides…', () => rangePicker.open({
      title: 'apply placement to which slides?', total: instance.state.totalSlides, slide, chapters: chapters(), current: String(slide),
      onPick: (range) => {
        if (draft !== narrFace) return;
        const [first, last] = range ? range.split('-').map(Number) : [1, instance.state.totalSlides];
        const list = Array.from({ length: (last ?? first) - first + 1 }, (_, i) => first + i);
        save(list, 1);
      },
    }), disabled));
    if (!draft.track) { update(); return; }   // the character, shown where it is being placed
    const footage = workspaceGroup(body, 'Clean up the footage', 'All filmed slides');
    if (!filmedOf(t).includes(slide)) footage.append(Object.assign(document.createElement('p'), { textContent: 'Previewing footage from slide ' + filmedOf(t)[0] }));
    const check = (text, on, change) => {
      const label = document.createElement('label');
      const input = Object.assign(document.createElement('input'), { type: 'checkbox', checked: on });
      input.addEventListener('change', () => change(input.checked));
      label.append(input, text); footage.append(label);
      return input;
    };
    const size = document.createElement('label');
    const cornerSize = Object.assign(document.createElement('input'), { type: 'number', min: FACE_ZOOM_MIN, max: FACE_ZOOM_MAX, step: 0.05, value: draft.cornerZoom });
    cornerSize.addEventListener('change', () => {
      if (validFaceZoom(cornerSize.valueAsNumber)) {
        draft.cornerZoom = cornerSize.valueAsNumber;
        if (draft.kind === 'corner' && !draft.explicitZoom) draft.zoom = draft.cornerZoom;
        renderNarr('face');
      } else cornerSize.value = draft.cornerZoom;
    });
    size.append('Default corner zoom (×)', cornerSize); footage.append(size);
    const key = check('Remove green or blue screen', !!draft.faceKey, async (enabled) => {
      if (!enabled) draft.faceKey = null;
      else {
        key.disabled = true;
        draft.sampling = true;
        try {
          const query = new URLSearchParams({ dir: draft.track.dir, crop: JSON.stringify(draft.faceCrop) });
          const r = await deckFetch(editBase() + `${EDIT_ROUTES.getNarrationFaceKey.path}?` + query);
          const result = await r.json();
          if (!r.ok || !result.key) throw new Error(result.error || 'Could not sample the screen.');
          draft.faceKey = result.key;
        } catch (e) { toast(e.message, TOAST.read); }
        finally { draft.sampling = false; }
      }
      if (draft === narrFace) renderNarr('face');
    });
    key.disabled = !!disabled || !!draft.sampling;
    if (draft.faceKey) check('Suppress colour spill', draft.faceSpill, (v) => { draft.faceSpill = v; update(); });
    cropControls(footage, draft.faceCrop, (v) => { draft.faceCrop = v; update(); });
    footage.append(workspaceButton('Save footage settings', () => saveFace([], '', false), disabled || (draft.sampling && 'Sampling the screen')));
    update();
  }

  function renderNarr(view) {
    const cameFrom = narrView;
    const customTone = liveCfg.tone === 'Custom' ? liveCfg.style : '';
    if (cameFrom === 'face' && view !== 'face') {
      narrFace = null;
      character.previewFace(null);
      refreshWritePreview();
    }
    // The same view again — an answer from the server or the bridge, or a
    // toggle — keeps the row you were on: a late answer that put the
    // highlight back on the current voice would send your next → to the
    // wrong card.
    const keepSel = cameFrom === view && (view === 'tracks' || view === 'card' || view === 'face') ? narrSel : -1;
    narrView = view;
    narrEl.classList.toggle('narr-face-previewing', view === 'face' && !!narrFace?.track && writing);
    // ARRIVING here means you are looking for something, so the box takes the
    // keyboard. Re-rendering because you typed does not re-decide that — it is
    // already true, and re-deciding would fight the ArrowDown that just left.
    if (view === 'voices' && cameFrom !== 'voices') narrFilterFocus = true;
    const card = narrEl.querySelector('.narr-card');
    stopBusyRows();   // a row that was waiting is about to be replaced
    card.innerHTML = '';
    if (workspaceTab) {
      const { slide, totalSlides: total } = instance.state;
      const section = instance._sections[slide - 1];
      const slideName = section ? slideTitle(section, slide - 1, slideBody(section)) : '';
      const studio = view === 'studio' || view === 'face';
      stopBeat();
      if (view !== 'face') removePlaceHandle();
      const exportIt = exportVideo();
      const extra = narrReturn ? workspaceButton('‹ ' + narrReturn.said, donePanel)
        : exportIt ? workspaceButton('Export video…', () => { closeNarrPicker(); exportIt(); }) : null;
      if (extra) extra.className = 'nw-export';
      const header = workspaceHeader(card, {
        slide, total, slideName, open: workspaceTab, choose: switchWorkspace,
        speaks: narrSet ? (narrSet.live ? liveCfg.voice ?? 'AI voice' : voiceName(narrSet)) : 'Nobody',
        onScreen: SCREEN_SAID[view === 'face' && narrFace?.track ? 'camera' : onScreen()] ?? 'Nobody',
        goto: (n) => instance.goto(n, 0), controls: workspaceDock.controls(donePanel), extra,
      });
      workspaceDock.wireHeader(header);
      if (studio) {
        narrRows = [];
        const body = document.createElement('div');
        body.className = 'nw-body';
        card.append(body);
        if (workspaceTab === 'Presenter') workspacePresenter(body, slide);
        else if (workspaceTab === 'Voice') workspaceVoice(body, slide);
        else workspaceScript(body, slide);
        if (recordMenu) workspaceRecordMenu(card, slide);
        const player = document.createElement('footer');
        player.className = 'nw-player';
        player.append(workspaceButton(previewOf === slide ? 'Stop' : 'Play slide', async () => {
          if (previewOf != null) stopNarration('Preview stopped');
          else await previewSlide();
          if (workspaceTab) renderNarr(narrView);
        }, !narrSet && 'Choose who speaks first'));
        const record = workspaceButton('Record', () => {
          recordMenu = !recordMenu;
          if (recordMenu) camProbe().then(() => { if (narrEl && recordMenu && workspaceTab) renderNarr(narrView); });
          renderNarr(narrView);
        });
        record.className = 'nw-record-button';
        record.setAttribute('aria-expanded', String(recordMenu));
        player.append(record, Object.assign(document.createElement('span'), { className: 'nw-gap' }));
        player.append(workspaceSelect('Captions', [['off', 'Captions off'], ...CAPTION_SIZES.map(([name], i) => [String(i), 'Captions ' + name])],
          captionsOn ? String(captionSize) : 'off', (v) => {
            if (captionsOn !== (v !== 'off')) toggleCaptions();
            if (v !== 'off') changeCaptionSize(Number(v) - captionSize);
            renderNarr(narrView);
          }));
        player.append(workspaceSelect('Speed', [...new Set([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, narrRate])].sort((a,b) => a-b).map((v) => [String(v), v + '×']),
          String(narrRate), (v) => { changeNarrRate(Number(v) - narrRate); renderNarr(narrView); }));
        card.append(player);
        return;
      }
      const back = workspaceButton('‹ Back', () => switchWorkspace(workspaceTab));
      back.className = 'nw-back';
      card.append(back);
    }
    const head = document.createElement('div');
    head.className = 'narr-head';
    card.appendChild(head);
    narrRows = [];
    if (view === 'tracks') {
      // ONE panel, two questions: WHO SPEAKS and WHO IS ON SCREEN. The first
      // used to be asked as how a voice arrives (recorded, live) before whose
      // it is, behind an "Add a voice" door with three more doors in it; the
      // second lived in three places under three names (Character, your face,
      // Solo). Now a voice is yours or an AI's, and whether it is saved with
      // the deck or needs a connection is a line under its name, with the
      // button that takes it from one to the other. A row that has a fix
      // carries it as a named button; the › at its right opens its card (→
      // too), and the row itself selects (⏎, a click).
      head.textContent = `narration · slide ${instance.state.slide}`;
      // opened from the export card: the way back to it, as it was left, at
      // the top, where it is still in sight after both answers in a tall panel
      if (narrReturn) narrRows.push({ text: `‹ ${narrReturn.said}`, flavor: 'Esc', back: true, commit: donePanel });
      card.appendChild(Object.assign(document.createElement('div'), {
        className: 'narr-now', textContent: `speaking now: ${nowSaid()}`,
      }));
      // recordings that are only in the wrong place (#916): the deck was
      // reordered outside the slide ops, and the server read from each one's
      // words which slide it belongs to — offered, never done unasked
      for (const d of narrKnown.values()) {
        if (!d.realign?.moves?.length) continue;
        narrRows.push({
          text: `↔ ${d.realign.said} — move them?`,
          flavor: `${d.dir}/ · ${UNDO_CHORD} puts them back`,
          commit: () => realignTrack(d.dir),
        });
      }
      // SILENT first, and checked on a deck nobody has chosen for. It is the
      // state the deck arrives in, so it reads as the top of a list of
      // choices rather than an escape hatch at the bottom of one — and it is
      // the row that hands ⎵ back to the deck (see voiceInPlay).
      const WHO = 'who speaks';
      narrRows.push({
        group: WHO,
        voice: true,
        text: 'Nobody',
        sub: { text: 'the deck is silent' },
        status: { text: narrSets.length || liveFound ? '⎵ advances the deck' : '' },
        cur: !narrSet,
        commit: () => {
          const spoke = narrating || narrPaused;
          narrSet = null;
          syncCamera();
          persistNarr();
          answered();
          // stopNarration toasts and resets the character; with nothing
          // playing there is nothing to stop, so the row says so itself
          if (spoke) stopNarration('🔇 narration off');
          else toast('🔇 narration off');
        },
      });
      const trackRow = (t) => ({
        group: WHO,
        how: 'recorded',
        voice: true,
        text: voiceName(t),
        tags: [isMine(t) ? 'mine' : 'ai'],
        sub: voiceLine(t),
        acts: [fixAct(t)].filter(Boolean),
        cur: t === narrSet,
        commit: () => useVoice(t),
        manage: () => openVoiceCard(t),
      });
      // Your own voice first, and there before it exists: the row is where
      // it gets recorded, which is what "Add a voice" used to be a door to.
      const mine = narrSets.filter((t) => isMine(t));
      for (const t of mine) {
        const voice = trackRow(t);
        voice.acts.push({ text: 'Record myself…', run: () => {
          closeNarrPicker();
          openMicRecorder({ dir: dirKey(t.dir), label: t.label });
        } });
        narrRows.push(voice);
        const count = filmedOf(t).length;
        if (count) {
          const k = knownOf(t);
          narrRows.push({ group: WHO, sub: true, text: 'My face…',
            flavor: [showMyFace ? 'shown with my voice' : 'hidden', `${count} slide${count === 1 ? '' : 's'} filmed`,
              k.faceKey ? 'green screen keyed out' : 'room background', `${k.faceZoom ?? 1}× in the corner`].join(' · '),
            commit: () => openFacePlacement('tracks', 'slide', t),
          });
        }
      }
      if (!mine.length) {
        const record = () => {
          const why = micUnavailable();
          if (why) return toast(why, TOAST.read);
          closeNarrPicker();
          openMicRecorder();
        };
        narrRows.push({
          group: WHO,
          me: true,
          voice: true,
          text: 'Myself',
          tags: ['mine'],
          sub: { text: micUnavailable() || 'not recorded yet · read the script into your microphone' },
          acts: [{ text: 'Record myself…', run: record }],
          commit: record,
        });
      }
      narrSets.filter((t) => !isMine(t)).forEach((t) => narrRows.push(trackRow(t)));
      // The AI voice that is not saved: generated as you present. It is a
      // voice like the others; what sets it apart is said under its name
      // (needs a connection) with the button that ends it (Save with the
      // deck). Before a bridge has said what it speaks, its name would be a
      // guess, so the row says what it is and picking it goes to the roster.
      const named = !!(liveEngine || narrSet?.live || onBrowser());
      const save = saveLiveRow();
      narrRows.push({
        group: WHO,
        how: 'live',
        voice: true,
        text: named ? liveCfg.voice : 'An AI voice',
        tags: ['ai'],
        sub: { text: liveEngine ? `${engineName(liveEngine)}${onBrowser() ? '' : liveLangNote(liveLang, deckLang())} · needs a connection while you present`
          : onBrowser() ? "the browser's own voice · no voice service running" : 'not connected yet · choose a voice' },
        acts: [
          { text: named ? 'Change…' : 'Choose…', run: () => renderNarr('voices') },
          // offered where it can be done; the card says why where it cannot
          ...(save.blocked ? [] : [{ text: 'Save with the deck', run: save.commit }]),
        ],
        cur: !!narrSet?.live,
        commit: () => (named ? useVoice(LIVE_TRACK) : renderNarr('voices')),
        manage: () => openVoiceCard(LIVE_TRACK),
      });
      // The filmed presenter belongs to their voice. Other narrators have their own list.
      if (!character.camera) onScreenRows();
      // Hear and see the two answers together, on the slide in front of you
      narrRows.push({
        text: `▶ Preview slide ${instance.state.slide}`,
        flavor: narrSet ? 'as the audience gets it: the voice, and who is on screen · stops at the end of the slide' : '',
        blocked: narrSet ? null : 'choose who speaks first',
        commit: () => (narrSet ? previewSlide() : toast('choose who speaks first', TOAST.normal)),
      });
      // …and the way on, where a video can be made: it carries these two answers
      const exportIt = exportVideo();
      if (exportIt && !narrReturn) {
        narrRows.push({
          text: 'Export video…',
          flavor: 'with this narrator',
          commit: () => { closeNarrPicker(); exportIt(); },
        });
      }
      const OPTIONS = 'options';
      // The two knobs that used to be keys and nothing else. They stay keys —
      // C and < / > still work — but a panel that claims to hold everything
      // about the voice cannot leave them out of it. Drawn as the controls
      // they are: a switch, and a stepper that ← → turn.
      narrRows.push({
        group: OPTIONS,
        text: 'Captions',
        flavor: 'the words on screen as they are spoken · C',
        switch: captionsOn,
        commit: () => { toggleCaptions(); renderNarr('tracks'); },
      });
      if (captionsOn) {
        // only while there are captions to size: a control for something
        // switched off is a question with no answer on screen
        const size = (d) => { changeCaptionSize(d); renderNarr('tracks'); };
        narrRows.push({
          group: OPTIONS,
          text: 'Caption size',
          flavor: '← smaller · → larger',
          sub: true,
          stepper: { value: CAPTION_SIZES[captionSize][0], less: () => size(-1), more: () => size(1) },
          commit: () => size(captionSize === CAPTION_SIZES.length - 1 ? -captionSize : 1),
        });
      }
      const speed = (d) => { changeNarrRate(d); renderNarr('tracks'); };
      narrRows.push({
        group: OPTIONS,
        text: 'Speed',
        flavor: '< slower · > faster',
        stepper: { value: `${narrRate}×`, less: () => speed(-0.25), more: () => speed(0.25) },
        commit: () => speed(narrRate >= 2 ? -1.75 : 0.25),
      });
      // The script the voice reads: given ElevenLabs v4's audio tags, or
      // written for the ear, or matched to the slide. It writes the deck, so it needs the edit server;
      // said in place.
      narrRows.push({
        group: OPTIONS,
        text: 'Writing tools…',
        flavor: openWriting() ? 'improve the script: audio tags · write for the ear · match the slide' : '',
        blocked: openWriting() ? null : 'needs write mode — it writes the notes',
        commit: () => { const go = openWriting(); if (!go) { toast('the writing tools need write mode — they write the notes', TOAST.long); return; } closeNarrPicker(); go(); },
      });
    } else if (view === 'trackvoice' && narrVoiceChoice) {
      const choice = narrVoiceChoice;
      head.textContent = 'Which voice made this recording?';
      cardFacts(card, [
        ['voice', 'voice not recorded', true],
        ['choice', 'saved in the track’s manifest'],
        ...(choice.error ? [['could not set voice', choice.error, true]] : []),
      ]);
      narrRows.push({ text: 'Cancel', flavor: 'Esc', commit: narrBack });
      if (!choice.voices && !choice.error) {
        narrRows.push({ text: 'Loading voices…', blocked: true, commit: () => {} });
      }
      for (const picked of choice.voices ?? []) {
        narrRows.push({
          text: picked.name, flavor: picked.flavor, blocked: choice.saving,
          commit: () => saveTrackVoice(choice, picked),
        });
      }
    } else if (view === 'card' && narrConfirm) {
      // A regeneration is paid per character, so it asks once, inside the
      // card, with the figure — and Esc or Cancel leaves without spending anything.
      const confirm = narrConfirm;
      const { t, slides } = confirm;
      const k = knownOf(t);
      const scope = confirm.beat ? 'beat ' + (confirm.beat.seg + 1) + ' on slide ' + slides[0] : slidesSaid(slides);
      head.textContent = `regenerate ${scope} as ${k?.voice ?? voiceName(t)}?`;
      cardTags(card, ['ai', 'recorded']);
      if (confirm.error) cardFacts(card, [['could not regenerate', confirm.error, true]]);
      narrRows.push({
        text: `Regenerate ${scope}`,
        flavor: confirm.beat ? 'Only this passage is sent to the voice service. The other beat recordings are kept.' : `about ${voiceChars(slides).toLocaleString()} characters on ${k?.engine ? engineName(k.engine) : 'its engine'} · only ${slides.length === 1 ? 'that slide is' : 'those slides are'} replaced`,
        blocked: confirm.pending,
        commit: () => confirmRevoice(confirm),
      });
      narrRows.push({
        text: 'Cancel',
        flavor: 'Esc',
        commit: () => { narrConfirm = null; narrSel = 0; renderNarr('card'); },
      });
    } else if (view === 'card' && narrDelete) {
      // Deleting cannot be taken back, so it asks once, inside the card, with
      // what goes: Esc or Cancel leaves the files where they are.
      const del = narrDelete;
      const where = `${dirKey(del.t.dir)}/`;
      head.textContent = `delete ${voiceName(del.t)}?`;
      cardTags(card, [isMine(del.t) ? 'mine' : 'ai', 'recorded']);
      cardFacts(card, [
        ['folder', where],
        del.files != null ? ['deletes', `${del.files} file${del.files === 1 ? '' : 's'} (${sizeSaid(del.bytes)}): every take, beat, footage and lip-sync file in it`] : null,
        ['deck', 'stops listing this voice'],
        ['undo', 'none for the files: they are deleted from the disk, not moved to the trash', true],
        del.error ? ['could not delete', del.error, true] : null,
      ].filter(Boolean));
      narrRows.push({
        text: del.files != null ? `Delete ${del.files} file${del.files === 1 ? '' : 's'}` : 'Delete',
        flavor: del.error ? '' : `removes ${where} from the disk`,
        blocked: del.pending ? 'working…' : null,
        commit: () => confirmDeleteVoice(del),
      });
      narrRows.push({
        text: 'Cancel',
        flavor: 'Esc',
        commit: () => { narrDelete = null; narrSel = 0; renderNarr('card'); },
      });
    } else if (view === 'card' && narrCardOf === LIVE_TRACK) {
      head.textContent = liveEngine || onBrowser() ? liveCfg.voice : 'live voice';
      cardTags(card, ['ai', 'live']);
      cardFacts(card, [
        ['made with', liveEngine ? `${engineName(liveEngine)}, voice “${liveCfg.voice}”`
          : onBrowser() ? "the browser's own voice" : 'no voice service has answered yet'],
        ['saved', 'not yet: it is generated each time you present'],
        ['needs', 'a connection to the voice service while you present'],
        ...(narrSet?.live ? [['playing', 'this is the voice the deck plays']] : []),
      ]);
      narrRows.push({
        text: 'Change voice…',
        flavor: liveEngine ? liveCfg.voice : 'pick an engine and a voice',
        commit: () => renderNarr('voices'),
      });
      if (liveEngine && liveStylable) {
        narrRows.push({
          text: 'Change tone…',
          flavor: customTone || liveCfg.tone,
          ellipsizeFlavor: !!customTone,
          title: customTone,
          commit: () => { liveDraft = liveCfg.voice; renderNarr('tones'); },
        });
      }
      narrRows.push(saveLiveRow());
      voiceTail(LIVE_TRACK);
    } else if (view === 'card' && narrCardOf) {
      const t = narrCardOf;
      const k = knownOf(t);
      const mine = isMine(t);
      const drift = driftOf(t);
      const slides = drift.map((d) => d.slide);
      head.textContent = voiceName(t);
      cardTags(card, [mine ? 'mine' : 'ai', 'recorded']);
      const n = k?.slides?.length ?? k?.files;
      cardFacts(card, [
        ['made with', mine ? 'your microphone'
          : k?.engine ? `${engineName(k.engine)}${k.voice ? `, voice “${k.voice}”` : ''}`
            : t.manifest ? 'hosted elsewhere' : 'not recorded in the track'],
        ...(missingTrackVoice(k) ? [['voice', 'voice not recorded', true]] : []),
        ['saved in', t.manifest ? 'hosted, not in the deck folder' : `${dirKey(t.dir)}/, beside the deck`],
        ...(t.manifest ? [['signature', manifestFlavor(t)]] : []),
        ...(n != null ? [['covers', `${n} slide${n === 1 ? '' : 's'}`]] : []),
        drift.length
          ? ['out of date', `${slidesSaid(slides)}: ${driftWhy(t, drift)}`, true]
          : k ? ['freshness', 'up to date with the notes'] : null,
        lipsFact(t),
        ...(t === narrSet ? [['playing', 'this is the voice the deck plays']] : []),
      ].filter(Boolean));
      // The fix, first, and only when there is one to make
      if (drift.length && mine) {
        narrRows.push({
          text: `Re-record ${slidesSaid(slides)}`,
          flavor: 'only the slides that changed',
          blocked: micUnavailable() || null,
          commit: () => {
            const why = micUnavailable();
            if (why) return toast(why, TOAST.read);
            closeNarrPicker();
            openMicRecorder({ dir: dirKey(t.dir), label: t.label, only: slides });
          },
        });
      } else if (drift.length) {
        const why = revoiceWhy(t);
        narrRows.push({
          text: `Regenerate ${slidesSaid(slides)}`,
          flavor: why ? '' : missingTrackVoice(k) ? 'choose the track’s voice first'
            : `~${voiceChars(slides).toLocaleString()} characters · the same voice and style`,
          blocked: why,
          commit: () => (why ? toast(why, TOAST.read) : armRevoice(t, slides)),
        });
      }
      if (missingTrackVoice(k)) {
        narrRows.push({
          text: 'Set the track’s voice…',
          flavor: 'saves the voice in the manifest without generating audio',
          commit: () => chooseTrackVoice(t),
        });
      }
      // …and the lip-sync's, which costs nothing but time: Rhubarb, here (#1244)
      if (lipsStale(t)) narrRows.push(lipsRow(t));
      if (mine) {
        narrRows.push({
          text: 'Record other slides…',
          flavor: 'the whole deck, a range, or this slide',
          commit: () => {
            const why = micUnavailable();
            if (why) return toast(why, TOAST.read);
            closeNarrPicker();
            openMicRecorder({ dir: dirKey(t.dir), label: t.label });
          },
        });
      } else if (!t.manifest && rangePicker) {
        const why = revoiceWhy(t);
        narrRows.push({
          text: 'Regenerate other slides…',
          flavor: why ? '' : 'pick a range',
          blocked: why,
          commit: () => (why ? toast(why, TOAST.read) : rangePicker.open({
            title: 'regenerate which slides?',
            total: instance.state.totalSlides, slide: instance.state.slide, chapters: chapters(),
            current: null,
            onPick: (range) => {
              const m = /^(\d+)(?:-(\d+))?$/.exec(range ?? '');
              const from = m ? Number(m[1]) : 1;
              const to = m ? Number(m[2] ?? m[1]) : instance.state.totalSlides;
              const picked = [];
              for (let sl = from; sl <= to; sl++) if (notesText(sl)) picked.push(sl);
              if (picked.length && narrEl) armRevoice(t, picked);
            },
          })),
        });
      }
      voiceTail(t);
      // the last row, and never the first one selected: it asks before it deletes
      // only where it can be done: a deck opened without its edit server has no files to delete
      if (!t.manifest && editBase() != null) {
        narrRows.push({
          text: 'Delete this voice…',
          flavor: `removes ${dirKey(t.dir)}/ from the disk`,
          commit: () => armDeleteVoice(t),
        });
      }
    } else if (view === 'face' && narrFace) {
      // Where… (FACE_LAYOUT): where whoever is on screen shows. A slide's own
      // place is written to its data-face; the default corner, for every slide
      // without one, to the deck's config. Nothing is filmed again: it only
      // says how what you already have is shown. The deck previews the draft
      // as you change it, under the panel.
      const draft = narrFace;
      const { slide, scope, from } = draft;
      const isDefault = scope === 'deck';
      const now = onScreen();
      const filmed = filmedOf(draft.track);
      const whom = now === 'cartoon' ? 'the character' : now === 'head' ? 'the talking head' : now === 'camera' ? 'my camera' : 'the narrator';
      head.textContent = isDefault ? `where ${whom} shows · the default corner` : `where ${whom} shows · slide ${slide}`;
      if (draft.track) head.textContent = 'My face';
      character.previewFace(draft);
      refreshWritePreview();
      const change = (values) => {
        draft.placed = true;
        if (values.kind && draft.kind !== values.kind && !draft.explicitZoom) {
          draft.zoom = values.kind === 'corner' ? draft.cornerZoom : 1;
        }
        Object.assign(draft, values);
        renderNarr('face');
      };
      const sketch = Object.assign(document.createElement('div'), { className: 'narr-face-sketch' });
      sketch.setAttribute('role', 'group');
      sketch.setAttribute('aria-label', 'Slide placement preview');
      const previewButton = (label, className, selected, choose) => {
        const button = Object.assign(document.createElement('button'), { type: 'button', className, textContent: label });
        button.setAttribute('aria-pressed', String(selected));
        button.addEventListener('click', () => {
          choose();
          narrEl?.querySelector(`button[aria-label="${button.getAttribute('aria-label')}"]`)?.focus();
        });
        return button;
      };
      const picked = autoChoice(card, draft);
      for (const at of CORNER_ORDER) {
        const corner = previewButton('', `narr-face-dot narr-face-at-${at}`,
          (picked ?? draft).kind === 'corner' && (picked ?? draft).at === at, () => change({ kind: 'corner', at }));
        corner.setAttribute('aria-label', cornerSaid(at));
        sketch.appendChild(corner);
      }
      if (draft.kind === 'full' || draft.kind === 'overlay') {
        const full = Object.assign(document.createElement('span'), {
          className: 'narr-face-full-preview', textContent: `${draft.zoom}×`,
        });
        full.style.setProperty('--preview-size', `${32 + 18 * draft.zoom}px`);
        sketch.appendChild(full);
      }
      card.appendChild(sketch);
      cardFacts(card, [
        ...(draft.track ? [['footage', filmed.includes(slide) ? 'filmed with this slide' : 'preview from slide ' + filmed[0]]] : []),
        ...(draft.byBeat ? [['now', 'it changes beat by beat; saving sets one place for the whole slide', true]] : []),
        ['saved', isDefault ? 'in the deck: every slide without a place of its own uses it'
          : 'in the deck, slide by slide · nothing is filmed or recorded again'],
        ...(character.solo ? [['but', 'the narrator fills the screen on every slide now, so a slide\'s own place waits', true]] : []),
      ]);
      if (draft.track) {
        const current = draft.cornerZoom;
        const toggleKey = async () => {
          if (draft.sampling) return;
          if (draft.faceKey) draft.faceKey = null;
          else {
            draft.sampling = true;
            try {
              const url = editBase() + `${EDIT_ROUTES.getNarrationFaceKey.path}?dir=` + encodeURIComponent(draft.track.dir)
                + '&crop=' + encodeURIComponent(JSON.stringify(draft.faceCrop));
              const response = await deckFetch(url);
              const result = await response.json();
              if (!response.ok || !result.ok) throw new Error(result.error || 'Could not sample the footage.');
              draft.faceKey = result.key;
            } catch (e) { if (narrFace === draft) toast(e.message, TOAST.sentence); }
            finally { draft.sampling = false; }
          }
          if (narrFace === draft && narrEl) renderNarr('face');
        };
        const blocked = editBase() == null ? 'open the deck in write mode to change the recording' : null;
        narrRows.push({ group: 'on every slide', text: 'Show my face', switch: showMyFace, commit: () => {
          showMyFace = !showMyFace;
          writePref(showFaceKey, showMyFace ? null : 'off');
          syncCamera();
          if (narrating) showRecordedBeat();
          renderNarr('face');
        } });
        narrRows.push({ group: 'on every slide', text: 'Green screen', switch: !!draft.faceKey, blocked,
          flavor: draft.faceKey ? 'keyed out' : 'sample from the footage', commit: toggleKey });
        if (draft.faceKey) narrRows.push({ group: 'on every slide', text: 'Suppress colour spill', switch: draft.faceSpill, blocked,
          commit: () => { draft.faceSpill = !draft.faceSpill; renderNarr('face'); } });
        cropControls(card, draft.faceCrop, (crop) => {
          draft.faceCrop = crop;
          character.previewFace(draft);
          refreshWritePreview();
        });
        const size = (n) => {
          draft.cornerZoom = Math.min(FACE_ZOOM_MAX, Math.max(FACE_ZOOM_MIN, n));
          if (draft.kind === 'corner' && !draft.explicitZoom) draft.zoom = draft.cornerZoom;
          renderNarr('face');
        };
        narrRows.push({ group: 'on every slide', text: 'Size in the corner', blocked,
          stepper: { value: current + '×', less: () => size(current - 0.25), more: () => size(current + 0.25) },
          commit: () => size(current === FACE_ZOOM_MAX ? FACE_ZOOM_MIN : current + 0.25) });
      }
      // Fill the screen, on every slide: what Solo was. A choice of this
      // browser, not of the deck, so it is a switch and saves nothing.
      if (!draft.track) narrRows.push({
        group: 'on every slide',
        text: 'Fill the screen',
        flavor: 'the slides step aside for the narrator · in this browser, nothing is saved',
        switch: character.solo,
        commit: () => { character.setSolo(!character.solo); renderNarr('face'); },
      });
      if (!draft.track) narrRows.push({
        group: 'on every slide',
        text: isDefault ? `A place for slide ${slide}…` : 'Default corner…',
        flavor: isDefault ? 'a place of its own for this slide' : `now: the ${cornerSaid(deckCorner())} corner, wherever a slide has no place of its own`,
        commit: () => openFacePlacement(from, isDefault ? 'slide' : 'deck'),
      });
      const blocked = editBase() == null ? 'needs write mode — it writes the deck' : null;
      const save = (slides, face, placement = true) => () => (blocked ? toast(blocked, TOAST.long) : saveFace(slides, face, placement));
      narrRows.push({ text: 'Place automatically', cur: draft.kind === 'auto', commit: () => change({ kind: 'auto' }) });
      if (!isDefault) {
        const WHERE = `on slide ${slide}`;
        narrRows.push({ group: WHERE, text: 'In the corner', cur: draft.kind === 'corner', commit: () => change({ kind: 'corner' }) });
        narrRows.push({ group: WHERE, text: 'Full screen', flavor: 'the slide steps aside', cur: draft.kind === 'full', commit: () => change({ kind: 'full' }) });
        narrRows.push({ group: WHERE, text: 'Over the slide', flavor: 'keep the whole slide behind the presenter',
          cur: draft.kind === 'overlay', commit: () => change({ kind: 'overlay' }) });
        if (draft.kind === 'overlay' || draft.kind === 'full' || (draft.kind === 'corner' && (draft.track || now === 'cartoon'))) {
          const zoom = (delta) => change({ zoom: Math.min(FACE_ZOOM_MAX, Math.max(FACE_ZOOM_MIN, draft.zoom + delta)), explicitZoom: true });
          const presets = Object.assign(document.createElement('div'), { className: 'narr-face-presets' });
          presets.setAttribute('role', 'group');
          presets.setAttribute('aria-label', 'Face zoom presets');
          for (const scale of [0.5, 0.75, 1, 1.5, 2, 3, FACE_ZOOM_MAX]) {
            const label = `${scale}×`;
            const preset = previewButton(label, '', draft.zoom === scale, () => change({ zoom: scale, explicitZoom: true }));
            preset.setAttribute('aria-label', label);
            presets.appendChild(preset);
          }
          card.appendChild(presets);
          narrRows.push({
            group: WHERE, text: 'Zoom', sub: true, flavor: 'how close',
            stepper: { value: `${draft.zoom}×`, less: () => zoom(-0.25), more: () => zoom(0.25) },
            commit: () => zoom(draft.zoom >= FACE_ZOOM_MAX ? FACE_ZOOM_MIN - FACE_ZOOM_MAX : 0.25),
          });
        }
        narrRows.push({ group: WHERE, text: 'Hidden', flavor: 'the voice plays on', cur: draft.kind === 'hide', commit: () => change({ kind: 'hide' }) });
      }
      narrRows.push({
        text: isDefault ? 'Save as the default corner' : `Save for slide ${slide}`, blocked,
        commit: save([slide], faceValue(draft.kind === 'corner' && !draft.explicitZoom ? { ...draft, zoom: 1 } : draft), !draft.track || draft.placed),
      });
      if (!isDefault) {
        narrRows.push({ text: 'Use the default corner on this slide', blocked, commit: save([slide], '') });
        if (filmed.length > 1) {
          narrRows.push({
            text: 'Save for every filmed slide', flavor: `${filmed.length} slides`, blocked,
            commit: save(filmed, faceValue(draft.kind === 'corner' && !draft.explicitZoom ? { ...draft, zoom: 1 } : draft)),
          });
        }
      }
    } else if (view === 'charvideo') {
      head.textContent = 'a talking head of me · which portrait, made by which engine';
      const bi = character.bridgeInfo;
      for (const eng of bi?.engines?.video ?? []) {
        for (const p of (bi?.portraits?.length ? bi.portraits : ['default'])) {
          narrRows.push({
            text: `${p} · ${eng}`,
            cur: character.mode === 'video' && character.engine === eng && character.portrait === p,
            commit: () => applyCharacter('video', { engine: eng, portrait: p }),
          });
        }
      }
      if (bi && 'film' in bi) narrRows.push(filmRow(bi, 'a new portrait'));
    } else if (view === 'engines') {
      head.textContent = 'live voice — which engine speaks';
      // Asked fresh on every open. A presenter who just exported a key and
      // restarted the bridge must see that, not the answer from before they
      // fixed it — and the whole list is four probes on the Node side.
      if (!liveMenu) {
        // A bridge that ANSWERS 404 is a different problem from one that does
        // not answer at all: it is running, it is older than this deck, and
        // telling its owner to start the thing they already started would send
        // them looking in the wrong place entirely.
        // …but only something that answers /ping as a decklight bridge is an
        // OLD bridge. A 404 from anything else is another program on the voice
        // port — telling its owner to restart decklight would send them
        // looking in exactly the wrong place.
        const isBridge = () => deckFetch(PING_URL).then((r) => (r.ok ? r.json() : null)).then((p) => p?.ok === true && !!p.engine).catch(() => false);
        deckFetch(forEngine(ENGINES_URL, liveEngine))
          .then(async (r) => (r.ok ? r.json() : { stale: true, bridge: await isBridge() }))
          .then((j) => { liveMenu = j?.stale ? (j.bridge ? 'stale' : 'foreign') : (j?.engines ?? []); })
          .catch(() => { liveMenu = []; })
          .then(() => { if (narrEl && narrView === 'engines') renderNarr('engines'); });
      }
      if (!liveMenu) narrRows.push({ text: 'asking the bridge', busy: 'asking the bridge', cur: false, commit: () => {} });
      else if (liveMenu === 'stale') {
        narrRows.push({
          text: `⚡ ${liveEngine ?? 'the bridge'} — and it cannot be changed from here`,
          flavor: 'this voice bridge predates the engine picker',
          blocked: 'restart it: decklight <deck>',
          cur: true,
          commit: () => {},
        });
      } else if (liveMenu === 'foreign') {
        narrRows.push({
          text: 'another program is answering on the voice bridge\'s port',
          flavor: 'not decklight — the bridge could not start there',
          blocked: 'stop that program, or restart decklight (it moves the bridge)',
          cur: false,
          commit: () => {},
        });
      } else if (!liveMenu.length) {
        narrRows.push({
          text: 'no voice bridge is answering',
          flavor: 'the engine list comes from it',
          // the deck never collects a key or a project (the menu's rule,
          // voiceover-server.mjs): it names the one command that sets the
          // voice up, in a terminal, and how to open the deck with it
          blocked: 'set one up once: decklight setup voice · then open the deck with decklight <deck.html>',
          cur: false,
          commit: () => {},
        });
      }
      // Ready engines first, then the ones that need setup — each group under
      // its own heading, so the one-line fixes stop breaking up the choice.
      (Array.isArray(liveMenu) ? [...liveMenu].sort((a, b) => (b.ready === true) - (a.ready === true)) : []).forEach((e) => narrRows.push({
        group: e.ready ? 'ready' : 'needs setup',
        // No glyph: every row here is the same kind of thing, and the card's
        // own ✓ already marks the live one — a ⚡ beside it would say it twice.
        text: e.name,
        // Ready: the price note, which is the thing that actually decides this
        // for most people. Not ready: what is missing — never a price for
        // something that cannot speak.
        flavor: e.ready ? (e.cost ?? '') : (e.why ?? 'unavailable'),
        blocked: e.ready ? null : (e.fix ?? null),
        cur: !!e.current,
        commit: () => switchEngine(e),
      }));
    } else if (view === 'voices') {
      // A deck in another language opens on the voices that speak it: a deck
      // translated to Spanish wants a Spanish voice, and 23 English ones
      // above it is the list being unhelpful. Once per open; then it is yours.
      if (!langDefaulted && rosterHasLangs()) {
        langDefaulted = true;
        const dl = deckLang();
        if (dl && dl !== 'en' && !narrFilter) narrFilter = `lang:${dl}`;
      }
      // Parsed once, up here, because it decides the heading, the roster, and
      // whether the collapsed shelves stay collapsed.
      const terms = parseVoiceQuery(narrFilter);
      const shown = terms.length
        ? liveVoices.filter(([name, flavor, , langs]) => voiceMatches(name, flavor, terms, langs))
        : liveVoices;
      const langTerm = terms.find((t) => t.lang !== undefined)?.lang ?? null;
      head.textContent = terms.length
        ? `live voice — ${shown.length} of ${liveVoices.length} · ▶ previews`
        : 'live voice — pick a voice · ▶ previews';
      // The engine sits ABOVE the voice and decides the whole roster, so it
      // belongs here rather than a level up: this is the screen where you
      // notice the names are not the ones you wanted. It is drawn as a BAR at
      // the top of the card (`bar`), not one more line among the voices —
      // it was one, and it got lost there. Still the first row, so ↑/↓ and ⏎
      // reach it like any other.
      narrRows.push({
        bar: true,
        text: liveEngine ?? 'no bridge',
        // the model where it is a real choice (eleven_v4, a Gemini model) — for
        // say, sapi and piper it is only the default VOICE, which the list below
        // already shows, and naming one voice up here would read as the pick
        flavor: MODEL_ENGINES.has(liveEngine) && liveModel ? liveModel : '',
        cur: false,
        commit: () => renderNarr('engines'),
      });
      // A roster is ~184 names on a real Mac. The box is focused on open
      // because arriving here means you are looking for something.
      const fwrap = document.createElement('div');
      fwrap.className = 'narr-preview-row narr-filter-row';
      const filter = document.createElement('input');
      filter.className = 'narr-input narr-filter';
      filter.value = narrFilter;
      filter.placeholder = 'Filter voices — try fr, or lang:fr';
      filter.setAttribute('aria-label', 'Filter voices by name or language');
      filter.addEventListener('input', () => {
        narrFilter = filter.value;
        narrFilterFocus = true;
        renderNarr('voices');
      });
      filter.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        if (e.key === 'Escape') {
          // Clear first, leave second: Escape on a filtered list means "show
          // me everything again" far more often than "close this".
          if (narrFilter) { narrFilter = ''; narrFilterFocus = true; renderNarr('voices'); }
          else narrBack();
          e.preventDefault();
        } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
          // Hand the keyboard to the list. The filter stays as typed — this
          // is moving INTO the result, not dismissing the query.
          narrFilterFocus = false;
          filter.blur();
          selectNarrRow(0, { scroll: true });
          e.preventDefault();
        }
        e.stopPropagation();
      });
      fwrap.appendChild(filter);
      card.appendChild(fwrap);
      // Which language — for an engine whose voices say (ElevenLabs). The
      // same `lang:` the filter takes, chosen from a list rather than typed.
      if (rosterHasLangs()) {
        narrRows.push({
          text: `🌐 Language — ${langTerm ? langName(langTerm) : 'all'}`,
          flavor: langTerm && langTerm === deckLang() ? 'the deck\'s' : (deckLang() && deckLang() !== 'en' && !langTerm ? `the deck is ${langName(deckLang())}` : ''),
          toggle: true,
          commit: () => renderNarr('langs'),
        });
      }

      const wrap = document.createElement('div');
      wrap.className = 'narr-preview-row';
      const test = document.createElement('input');
      test.className = 'narr-input narr-preview-text';
      test.value = previewText;
      test.placeholder = 'Preview sentence';
      test.setAttribute('aria-label', 'Preview sentence');
      test.addEventListener('input', () => { previewText = test.value; });
      // onKey ignores inputs; only Escape needs wiring (back out of the view)
      test.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        if (e.key === 'Escape') { narrBack(); e.preventDefault(); }
        e.stopPropagation();
      });
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'narr-prev-btn narr-reset-btn';
      reset.textContent = '↺';
      reset.title = 'restore the default sentence';
      reset.setAttribute('aria-label', 'restore the default preview sentence');
      reset.addEventListener('click', (e) => {
        e.stopPropagation();
        previewText = PREVIEW_DEFAULT;
        test.value = PREVIEW_DEFAULT;
      });
      wrap.append(test, reset);
      card.appendChild(wrap);
      // The one actionable absence: a say roster with no best-tier voice is a
      // Mac whose finest voices are a free download away. The row lives ON
      // the shelf where they would appear — where somebody choosing actually
      // looks — not only in a startup line long scrolled off.
      if ((liveEngine === 'say' || liveEngine === 'sapi') && liveCaveat && !liveVoices.some(([, , g]) => g === 'best')) {
        narrRows.push({
          text: liveEngine === 'sapi' ? '⬇ Get natural voices — free download' : '⬇ Get Siri voices — free download',
          flavor: liveEngine === 'sapi' ? 'opens Settings → Narrator' : 'opens System Settings',
          group: 'best',
          commit: () => {
            deckFetch(VOICES_INSTALL_URL, { method: 'POST' })
              .then((r) => r.json())
              .then((j) => { if (!j?.ok) throw new Error(j?.error || 'refused'); })
              .then(() => toast('System Settings opened — download a Siri voice, then restart decklight tts', TOAST.read))
              .catch(() => toast(liveCaveat, TOAST.sentence));
          },
        });
      }
      // Two shelves fold to one row each: the novelty tail (robots and
      // personas) and every voice in another language. ~165 of a real Mac's
      // 184 rows — the reason "which voice is good here" was unanswerable.
      // Expanding is per-open (see narrExpanded); the toggle row is an
      // ordinary .narr-row, so selection stays in lockstep with narrRows.
      const COLLAPSIBLE = ['novelty', 'other languages'];
      const folded = new Set();
      shown.forEach(([name, flavor, group]) => {
        // A FILTER OPENS EVERY SHELF. ~165 of those 184 rows live behind the
        // two folded ones, so a match left inside a fold is a match the filter
        // failed to surface — which is the one job it has.
        if (!terms.length && group && COLLAPSIBLE.includes(group) && !narrExpanded.has(group)) {
          if (!folded.has(group)) {
            folded.add(group);
            const count = shown.filter(([, , g]) => g === group).length;
            narrRows.push({
              text: `‣ ${group === 'novelty' ? 'novelty voices' : group} (${count})`,
              toggle: true,
              cur: false,
              commit: () => { narrExpanded.add(group); renderNarr('voices'); },
            });
          }
          return;
        }
        const langs = shown.find((v) => v[0] === name)?.[3];
        narrRows.push({
          text: name,
          // ElevenLabs says which languages a voice speaks: "cloned · en es"
          flavor: Array.isArray(langs) && langs.length ? `${flavor ? `${flavor} · ` : ''}${langs.join(' ')}` : flavor,
          // the third element is optional and structured: a quality group the
          // engine vouches for. Engines that send pairs — every bridge before
          // this, gemini's star roster — group nothing and render as before.
          group: group ?? null,
          preview: { voice: name, style: '', prefetch: 'voices' },
          cur: narrSet?.live && liveCfg.voice === name,
          // chirp and piper have no delivery-instruction channel, so there is
          // no tone to pick — committing the voice IS the whole choice
          commit: () => {
            liveDraft = name;
            if (liveStylable) return renderNarr('tones');
            applyLive(liveEngine ?? 'plain', '');
          },
        });
      });
      if (terms.length && !shown.length) {
        narrRows.push({
          text: langTerm && rosterHasLangs() ? `none of your voices speaks ${langName(langTerm)}` : 'no voice matches',
          flavor: 'Esc clears the filter · lang:fr narrows to a language',
          blocked: true,
          commit: () => {},   // a dead end, but ⏎ on it must not throw
        });
      }
      // The account's voices are mostly English; the native ones live in the
      // library. Offered below the roster, in the language chosen.
      if (liveEngine === 'elevenlabs') {
        const lang = langTerm ?? (deckLang() !== 'en' ? deckLang() : null);
        narrRows.push({
          text: `🔎 Find ${lang ? `${langName(lang)} ` : ''}voices in the ElevenLabs library…`,
          flavor: 'native voices other people share — hear each one free, add the one you want',
          toggle: true,
          commit: () => { openLibrary(lang); },
        });
      }
    } else if (view === 'langs') {
      head.textContent = 'live voice — which language';
      const counts = new Map();
      for (const v of liveVoices) for (const c of (Array.isArray(v[3]) ? v[3] : [])) counts.set(c, (counts.get(c) ?? 0) + 1);
      const dl = deckLang();
      const cur = parseVoiceQuery(narrFilter).find((t) => t.lang !== undefined)?.lang ?? null;
      const pick = (code) => {
        // the language is the filter's `lang:` term — every other word typed stays
        const rest = parseVoiceQuery(narrFilter).filter((t) => t.lang === undefined).map((t) => t.any);
        narrFilter = [...(code ? [`lang:${code}`] : []), ...rest].join(' ');
        renderNarr('voices');
      };
      narrRows.push({ text: 'All languages', flavor: `${liveVoices.length} voices`, cur: !cur, commit: () => pick(null) });
      // the deck's own language first, then what your voices speak, then the rest
      const order = [...new Set([...(dl ? [dl] : []), ...[...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a)), ...ELEVENLABS_LANGS])];
      for (const code of order) {
        const n = counts.get(code) ?? 0;
        narrRows.push({
          text: `${langName(code)}${code === dl ? ' — the deck\'s' : ''}`,
          flavor: n ? `${n} of your voices` : 'none of yours yet — find some in the library',
          cur: cur === code,
          commit: () => (n ? pick(code) : openLibrary(code)),
        });
      }
    } else if (view === 'library') {
      const lang = libLang;
      head.textContent = `ElevenLabs voice library${lang ? ` — ${langName(lang)}` : ''} · ▶ plays each voice's sample`;
      const swrap = document.createElement('div');
      swrap.className = 'narr-preview-row narr-filter-row';
      const box = document.createElement('input');
      box.className = 'narr-input narr-filter';
      box.value = libSearch;
      box.placeholder = 'Search — narrator, warm, castilian… ⏎';
      box.setAttribute('aria-label', 'Search the ElevenLabs voice library');
      box.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        if (e.key === 'Enter') { libSearch = box.value.trim(); libResult = null; renderNarr('library'); e.preventDefault(); }
        else if (e.key === 'Escape') { narrBack(); e.preventDefault(); }
        else if (e.key === 'ArrowDown') { box.blur(); selectNarrRow(0, { scroll: true }); e.preventDefault(); }
        e.stopPropagation();
      });
      swrap.appendChild(box);
      card.appendChild(swrap);
      const key = `${lang ?? ''}|${libSearch}`;
      if (!libResult || libResult.key !== key) {
        libResult = { key, pending: true };
        const q = new URLSearchParams({ ...(lang ? { language: lang } : {}), ...(libSearch ? { search: libSearch } : {}) });
        deckFetch(forEngine(`${LIBRARY_URL}?${q}`, liveEngine))
          .then(async (r) => ({ r, j: await r.json().catch(() => ({})) }))
          .then(({ r, j }) => {
            if (libResult?.key !== key) return;
            libResult = r.ok && j.ok ? { key, voices: j.voices ?? [] } : { key, error: j.error ?? `the bridge answered ${r.status}` };
          })
          .catch((e) => { if (libResult?.key === key) libResult = { key, error: `the voice bridge did not answer (${e.message ?? e})` }; })
          .then(() => { if (narrEl && narrView === 'library') renderNarr('library'); });
      }
      if (libResult.pending) narrRows.push({ text: 'asking ElevenLabs', busy: 'asking ElevenLabs', cur: false, commit: () => {} });
      else if (libResult.error) narrRows.push({ text: 'the library did not answer', flavor: libResult.error, blocked: true, commit: () => {} });
      else if (!libResult.voices.length) {
        narrRows.push({ text: `no ${lang ? `${langName(lang)} ` : ''}voices${libSearch ? ` for “${libSearch}”` : ''}`, flavor: 'try fewer words', blocked: true, commit: () => {} });
      } else {
        const mine = new Set(liveVoices.map((v) => v[0]));
        for (const v of libResult.voices) {
          const armed = libArmed === v.id;
          narrRows.push({
            text: armed ? `⏎ again adds “${v.name}” to your ElevenLabs voices` : v.name,
            flavor: armed ? 'it uses one of your plan\'s voice slots · Esc leaves it' : (mine.has(v.name) ? `already yours · ${v.flavor}` : v.flavor),
            title: v.description,
            cur: armed,
            ...(v.preview ? { preview: { url: v.preview, voice: v.name } } : {}),
            commit: () => {
              if (mine.has(v.name)) { liveDraft = v.name; return liveStylable ? renderNarr('tones') : applyLive(liveEngine ?? 'plain', ''); }
              if (!armed) { libArmed = v.id; return renderNarr('library'); }
              addLibraryVoice(v);
            },
          });
        }
      }
    } else if (view === 'tones') {
      head.textContent = `live voice · ${liveDraft ?? liveCfg.voice} — pick a tone · ▶ previews`;
      TONES.forEach((t) => {
        const [label, , , group] = t;
        const styleText = toneStyle(t);
        narrRows.push({
          text: label,
          group,
          preview: { voice: liveDraft ?? liveCfg.voice, style: styleText, prefetch: 'tones' },
          cur: narrSet?.live && liveCfg.tone === label,
          commit: () => applyLive(label, styleText),
        });
      });
      const custom = liveCfg.tone === 'Custom';
      narrRows.push({
        text: 'Custom…',
        group: 'your own',
        flavor: customTone,
        ellipsizeFlavor: !!customTone,
        title: customTone,
        toneNote: customTone ? toneCut(customTone) : null,
        cur: narrSet?.live && custom,
        commit: () => renderNarr('custom'),
      });
    } else { // custom tone input
      head.textContent = `live voice · ${liveDraft ?? liveCfg.voice} — type the delivery instruction · ▶ previews`;
      const wrap = document.createElement('div');
      wrap.className = 'narr-preview-row';
      const input = document.createElement('input');
      input.className = 'narr-input';
      input.value = liveCfg.style;
      input.placeholder = 'Read in a …';
      // onKey ignores events targeting inputs — commit/back live on the field
      input.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        if (e.key === 'Enter') { commitCustomTone(); e.preventDefault(); }
        else if (e.key === 'Escape') { narrBack(); e.preventDefault(); }
        e.stopPropagation();
      });
      // audition the typed instruction before committing it with Enter
      const prev = document.createElement('button');
      prev.type = 'button';
      prev.className = 'narr-prev-btn narr-reset-btn';
      prev.textContent = '▶';
      prev.title = 'preview this delivery instruction';
      prev.setAttribute('aria-label', 'preview this delivery instruction');
      prev.addEventListener('click', (e) => {
        e.stopPropagation();
        const style = input.value.trim();
        if (style) previewClip({ voice: liveDraft ?? liveCfg.voice, style }, prev);
      });
      wrap.append(input, prev);
      card.appendChild(wrap);
      setTimeout(() => { input.focus(); input.select(); }, 0);
      narrRows = [];
      narrSel = 0;
      return;
    }
    // Group separators: a labelled hairline wherever the quality group
    // changes, so "best" reads as a shelf rather than a suffix repeated down
    // the column. NOT a .narr-row and NOT in narrRows — selection walks
    // .narr-row elements in lockstep with narrRows, so a separator that
    // joined either would put the highlight on furniture.
    let lastGroup = null;
    narrRows.forEach((row, i) => {
      if (row.group !== lastGroup) {
        lastGroup = row.group ?? null;
        if (row.group) {
          const sep = document.createElement('div');
          sep.className = 'narr-group';
          sep.textContent = row.group;
          // what the section means, said once beside its name (Recorded ·
          // saved with the deck, plays anywhere) rather than on every row
          if (row.hint) sep.appendChild(Object.assign(document.createElement('span'), { className: 'narr-group-hint', textContent: row.hint }));
          card.appendChild(sep);
        }
      }
      const el = document.createElement('div');
      if (row.bar) {
        // ENGINE  say · Voice 1 ………… change engine ›
        el.className = 'narr-row narr-engine-bar';
        const k = Object.assign(document.createElement('span'), { className: 'eb-k', textContent: 'engine' });
        const name = Object.assign(document.createElement('span'), { className: 'eb-name', textContent: row.text });
        const model = Object.assign(document.createElement('span'), { className: 'eb-model', textContent: row.flavor || '' });
        const go = Object.assign(document.createElement('span'), { className: 'eb-go', textContent: 'change engine ›' });
        el.title = 'the engine decides which voices exist — change it here';
        el.append(k, name, model, go);
        el.addEventListener('mouseenter', () => { narrLand = null; selectNarrRow(i); });
        el.addEventListener('click', () => { selectNarrRow(i); commitNarrRow(); });
        // above the filter and the preview sentence: the first thing on the card
        card.insertBefore(el, head.nextSibling);
        return;
      }
      if (row.voice) {
        // ○ My voice [YOUR VOICE]                    [Re-record] [›]
        //   43 of 113 slides out of date
        // Three targets on one row (#919, and its redesign): the row selects
        // the voice, the named button fixes it, and › opens its card.
        el.className = 'narr-row narr-voice' + (row.cur ? ' narr-cur' : '') + (row.blocked ? ' narr-blocked' : '');
        if (row.screen) el.dataset.screen = row.screen;   // who is on screen: nobody, camera, cartoon or head
        el.setAttribute('role', 'option');
        el.setAttribute('aria-selected', String(!!row.cur));
        if (row.how) el.dataset.how = row.how;   // recorded (saved with the deck), or live (needs a connection)
        const pick = Object.assign(document.createElement('span'), { className: 'narr-pick' });
        pick.appendChild(Object.assign(document.createElement('span'), { className: 'narr-radio' }));
        const words = Object.assign(document.createElement('span'), { className: 'narr-words' });
        const name = Object.assign(document.createElement('span'), { className: 'narr-row-label' });
        name.appendChild(Object.assign(document.createElement('span'), { className: 'narr-name', textContent: row.text }));
        if (row.tags) name.append(...tagEls(row.tags));
        words.appendChild(name);
        if (row.sub?.text) {
          words.appendChild(Object.assign(document.createElement('span'), {
            className: 'narr-sub' + (row.sub.warn ? ' narr-sub-warn' : ''), textContent: row.sub.text,
          }));
        }
        pick.appendChild(words);
        el.appendChild(pick);
        const status = row.status?.text ?? '';
        if (status) el.appendChild(Object.assign(document.createElement('span'), { className: 'narr-status', textContent: status }));
        for (const a of row.acts ?? []) {
          const act = document.createElement('button');
          act.type = 'button';
          act.tabIndex = -1;   // the panel's keys reach the same thing: → opens the card, whose rows hold every one of them
          act.className = 'narr-act' + (a.warn ? ' narr-act-warn' : '');
          act.textContent = a.text;
          act.setAttribute('aria-label', `${a.text} ${row.text}`);
          act.addEventListener('click', (e) => { e.stopPropagation(); selectNarrRow(i); a.run(); });
          el.appendChild(act);
        }
        if (row.manage) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.tabIndex = -1;   // the panel's keys reach it: → on the row
          btn.className = 'narr-manage';
          btn.setAttribute('aria-label', `details for ${row.text}${row.sub?.text ? ` — ${row.sub.text}` : ''}`);
          btn.textContent = '›';
          btn.addEventListener('click', (e) => { e.stopPropagation(); selectNarrRow(i); row.manage(); });
          el.appendChild(btn);
        }
        el.addEventListener('mouseenter', () => { narrLand = null; selectNarrRow(i); });
        el.addEventListener('click', () => { selectNarrRow(i); commitNarrRow(); });
        card.appendChild(el);
        return;
      }
      el.className = 'narr-row' + (row.cur ? ' narr-cur' : '')
        + (row.toggle ? ' narr-toggle' : '')
        + (row.sub === true ? ' narr-subrow' : '')
        + (row.back ? ' narr-back' : '')
        + (row.blocked || row.blocked === '' ? ' narr-blocked' : '');
      if (row.title) el.title = row.title;
      const label = document.createElement('span');
      label.className = 'narr-row-label';
      // Built as nodes, not innerHTML: a bridge's voice names and flavors are
      // somebody else's text (an ElevenLabs roster is named by whoever shared
      // the voices) — textContent escapes them by construction.
      label.textContent = row.text;
      if (row.tags) label.append(...tagEls(row.tags));
      // A row that is WAITING says so the way every wait in decklight does —
      // the ASCII `| / - \` turning, seconds after two (thinking.js) — until
      // the answer re-renders the view and stopBusyRows() ends it.
      if (row.busy) busyStops.push(thinking((t) => { label.textContent = t; }, { label: row.busy }));
      if (row.flavor) {
        const flavor = document.createElement('span');
        flavor.className = 'narr-flavor';
        flavor.textContent = row.flavor;
        if (row.ellipsizeFlavor) {
          const summary = document.createElement('span');
          summary.className = 'narr-tone-summary';
          summary.append(...label.childNodes, flavor);
          label.appendChild(summary);
        } else {
          label.appendChild(flavor);
        }
      }
      if (row.toneNote) {
        label.appendChild(Object.assign(document.createElement('span'), {
          className: 'narr-flavor narr-tone-note', textContent: row.toneNote,
        }));
      }
      el.appendChild(label);
      // The fix gets its own line rather than joining the flavor: it is a
      // command to type, and a command wrapped into a sentence is a command
      // somebody mis-copies.
      if (row.blocked) {
        const fix = document.createElement('div');
        fix.className = 'narr-fix';
        fix.textContent = row.blocked;
        el.appendChild(fix);
      }
      if (row.switch !== undefined) {
        // a switch, drawn as one: on or off at a glance, ⏎ or a click flips it
        el.setAttribute('role', 'switch');
        el.setAttribute('aria-checked', String(!!row.switch));
        el.appendChild(Object.assign(document.createElement('span'), { className: 'narr-switch' + (row.switch ? ' narr-on' : '') }));
      }
      if (row.stepper) {
        // − value +: the buttons, or ← → on the row
        const box = Object.assign(document.createElement('span'), { className: 'narr-stepper' });
        const btn = (text, label, run) => {
          const b = Object.assign(document.createElement('button'), { type: 'button', tabIndex: -1, textContent: text });
          b.setAttribute('aria-label', label);
          b.addEventListener('click', (e) => { e.stopPropagation(); selectNarrRow(i); run(); });
          return b;
        };
        box.append(btn('−', `less ${row.text.toLowerCase()}`, row.stepper.less),
          Object.assign(document.createElement('span'), { className: 'narr-step-val', textContent: row.stepper.value }),
          btn('+', `more ${row.text.toLowerCase()}`, row.stepper.more));
        el.appendChild(box);
      }
      if (row.preview) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'narr-prev-btn';
        btn.textContent = '▶';
        btn.title = `preview ${row.preview.voice}`;
        btn.setAttribute('aria-label', `preview ${row.preview.voice}`);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          // a library voice's own sample, as ElevenLabs hosts it — free to play, no synthesis
          if (row.preview.url) {
            previewAudio ??= new Audio();
            previewAudio.src = row.preview.url;
            previewAudio.play().catch(() => toast('the sample would not play', TOAST.short));
            return;
          }
          previewClip(row.preview, btn);
        });
        el.appendChild(btn);
      }
      el.addEventListener('mouseenter', () => { narrLand = null; selectNarrRow(i); });
      el.addEventListener('click', () => { selectNarrRow(i); commitNarrRow(); });
      card.appendChild(el);
    });
    // Opening on the current row means opening SCROLLED to it — a saved voice
    // 90 rows down is otherwise a picker that looks like it forgot.
    const cur = narrRows.findIndex((r) => r.cur);
    const land = narrLand && view === 'tracks' ? narrRows.findIndex(narrLand) : -1;
    selectNarrRow(land >= 0 ? land : keepSel >= 0 && keepSel < narrRows.length ? keepSel : Math.max(0, cur), { scroll: true });
    // Last, because selectNarrRow scrolls and a focus() before it would be
    // undone. The caret goes to the END: this input is rebuilt on every
    // keystroke, and a caret that reset to 0 would type the query backwards.
    if (narrFilterFocus) {
      const box = card.querySelector('.narr-filter');
      if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    }
  }
  /**
   * Ask the bridge to speak with a different engine.
   *
   * Remembered by THIS DECK, with its live voice (askBridge), and nowhere
   * else. `~/.config/decklight/tts.json` is what the CLI and the setup wizard
   * write, and it decides what the NEXT `decklight <deck>` starts with for
   * every deck; an experiment two minutes before a talk must not quietly
   * become every deck's default, so it is never written from here.
   *
   * A blocked engine is a dead end here on purpose (SPEC `NARRATION`): the row
   * says what is missing and where to fix it, and the fix is always something
   * you do in a terminal. A key or a project id typed into a deck — even one on
   * loopback — is a different thing from one exported in a shell, and a deck
   * under `--remote` is reachable from a phone.
   */
  async function switchEngine(e) {
    if (!e?.name) return;
    if (!e.ready) {
      return toast(e.fix ? `${e.name}: ${e.why} — ${e.fix}` : `${e.name}: ${e.why ?? 'unavailable'}`, TOAST.read);
    }
    if (e.current) return renderNarr('voices');
    try {
      // THIS tab's engine — asked for by name, switching nothing for any other
      // tab on the same bridge (askBridge says why)
      const panel = narrEl;
      const r = await deckFetch(forEngine(PING_URL, e.name));
      const j = await r.json();
      if (!j.ok) return toast(`${e.name}: ${j.why ?? j.error}${j.fix ? ` — ${j.fix}` : ''}`, TOAST.read);
      if (!panel || panel !== narrEl) return;
      // The roster just changed under us, so the cached /ping must not be
      // replayed — and adoptBridge re-picks the voice if the one we held is
      // not on the new engine.
      livePing = Promise.resolve(adoptBridge(j));
      liveMenu = null;
      debugLog('tts', `engine → ${j.engine} · ${j.model} · ${liveVoices.length} voice(s)`);
      if (narrSet?.live) persistNarr();
      toast(`⚡ engine: ${j.engine}${j.cost ? ` · ${j.cost}` : ''}`
        + (narrSet?.live ? ' — this deck remembers it' : ' — pick a voice to keep it'), TOAST.normal);
      if (j.caveat) toast(j.caveat, TOAST.sentence);
      renderNarr('voices');
    } catch { toast(`${e.name}: the voice bridge did not answer`, TOAST.normal); }
  }
  function commitCustomTone() {
    const v = narrEl?.querySelector('.narr-input')?.value.trim();
    if (v) applyLive('Custom', v);
  }
  function openNarrPicker(view, { back = null } = {}) {
    const workspace = view === 'workspace' || view === 'workspace-presenter' || view === 'workspace-voice';
    if (narrEl && (view === undefined || (view === 'workspace' && workspaceTab))) return donePanel(); // V toggles
    if (narrEl && workspace !== !!workspaceTab) closeNarrPicker();
    narrReturn = back ?? previewBack;
    previewBack = null;
    if (!narrEl) {
      narrEl = document.createElement('div');
      narrEl.className = 'decklight-narr';
      narrEl.innerHTML = '<div class="narr-card" role="listbox" aria-label="Narration"></div>';
      closeOnBackdrop(narrEl, donePanel);
      root.appendChild(narrEl);
    }
    if (workspace) {
      // the slide's beats first; the two answers above them open on request
      workspaceTab = view === 'workspace-presenter' ? 'Presenter' : view === 'workspace-voice' ? 'Voice' : 'Script';
      recordMenu = false;
      root.classList.add('editing-narration');
      narrEl.classList.add('decklight-dockable', 'decklight-narr-workspace');
      narrEl.querySelector('.narr-card').setAttribute('role', 'region');
      narrEl.addEventListener('click', (e) => e.stopPropagation());
      narrEl.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        if (e.key !== 'Escape' || !e.target.closest('input, textarea, select')) return;
        if (narrView !== 'studio' && narrView !== 'face') return;
        e.preventDefault(); e.stopPropagation(); donePanel();
      });
      workspaceDock.reserveGutter();
      window.addEventListener('resize', resizeWorkspace);
      switchWorkspace(workspaceTab);
      const owner = narrEl;
      editReady().then(knownTracks).then(async (tracks) => {
        rememberTracks(tracks);
        await Promise.all(narrSets.map(readFaceTrack));
        if (narrEl !== owner) return;
        if (narrView === 'studio' && !narrEl.contains(document.activeElement?.closest?.('textarea'))) renderNarr('studio');
        if (workspaceTab === 'Presenter' && narrView === 'face') switchWorkspace('Presenter');
      });
      character.probe().then(() => { if (narrEl === owner && workspaceTab === 'Presenter' && narrView === 'face') renderNarr('face'); });
      probeLive();
      return;
    }
    // Always the home view, even with no tracks configured. It used to skip
    // straight to the voice roster when the list was empty, which made sense
    // when the view WAS the list — but it now holds who speaks, who is on
    // screen, recording, captions and speed, and a deck with no track yet is
    // exactly the deck whose owner needs to find where a voice is recorded.
    // Two names are routes, not views. `record` (the palette's Record this
    // deck…): the card of your own voice when there is one, else the home
    // view on the row that records it. `screen` (the palette's On screen…):
    // the home view on the second question's answer.
    narrLand = null;
    const route = () => {
      if (view === 'screen') { narrLand = (r) => r.group === ON_SCREEN && r.cur; return 'tracks'; }
      if (view !== 'record') return view ?? 'tracks';
      const me = narrSets.find((t) => isMine(t));
      if (!me) { narrLand = (r) => r.me === true; return 'tracks'; }
      narrCardOf = me;
      return 'card';
    };
    narrConfirm = null;
    renderNarr(route());
    // who voiced each track and which slides are out of step with the notes
    // (#850), from the server that can read their manifests; repainted only
    // if there is news, and only on the views that show it
    editReady().then(knownTracks).then(async (tracks) => {
      const had = narrKnown.size;
      rememberTracks(tracks);
      await Promise.all(narrSets.map(readFaceTrack));
      syncCamera();
      if (!narrEl || !(had || narrKnown.size)) return;
      if (view === 'record' && narrView !== 'card' && narrView !== 'tracks') return;
      if (view === 'record') renderNarr(route());
      else if (narrView === 'tracks' || narrView === 'card') renderNarr(narrView);
    });
    // ask the bridge what it can speak, and repaint if the answer changes the
    // list under the user — but only while they are still looking at it
    probeLive().then((p) => {
      if (!p || !narrEl) return;
      if (narrView === 'voices' || narrView === 'tracks' || (narrView === 'card' && !narrConfirm)) renderNarr(narrView);
    });
  }
  function closeNarrPicker() {
    if (workspaceTab) {
      root.classList.remove('editing-narration');
      workspaceDock.release();
      window.removeEventListener('resize', resizeWorkspace);
      workspaceTab = null; recordMenu = false;
      stopBeat(); removePlaceHandle();
      flushScript();
      scriptEdits.clear(); placementEdits.clear(); footageEdits.clear();
    }
    if (narrFace) {
      narrFace = null;
      character.previewFace(null);
      refreshWritePreview();
    }
    stopBusyRows();
    narrEl?.remove();
    narrEl = null;
    narrExpanded.clear();  // the collapsed shelves fold back for the next open
    narrFilter = '';       // and the filter goes with them — same reasoning
    narrFilterFocus = false;
    langDefaulted = false;
    libArmed = null;
    charProbed = false; // next open re-probes the lipsync bridge
    narrLand = null;
    narrReturn = null;
    narrConfirm = null; // nothing is spent behind a closed panel
    narrDelete = null;
    narrVoiceChoice = null;
  }

  function followWorkspace() {
    if (!workspaceTab || !['face', 'studio'].includes(narrView)) return;
    flushScript();
    switchWorkspace(workspaceTab);
  }
  instance.on('slide', followWorkspace);
  instance.on('build', () => {
    if (workspaceTab === 'Presenter' && narrView === 'face' && narrFace?.beat !== instance.state.step + 1) followWorkspace();
    const beats = workspaceTab === 'Script' && narrView === 'studio' ? [...narrEl.querySelectorAll('.nw-beat')] : [];
    beats.forEach((el, i) => el.classList.toggle('cur', i === beatNow(beats.length)));
  });

  // the synthesized recorder: batch-record the whole deck offline with the current live voice/tone.
  // Reuses fetchLive/liveCache (so the recorded slides also warm live
  // playback) and drives each blob straight into a browser download —
  // no server-side write, no zip dependency. The progress card's ETA is a
  // running average: elapsed ÷ slides-done × slides-left.
  // recRun is a generation counter, not a boolean: closing the dialog bumps
  // it, and a loop only acts while its own run is still current — a cancel
  // followed by an immediate re-record can't resurrect the old loop.
  let recEl = null, recView = 'confirm', recRun = 0, recTarget = null;
  // The range both recorders walk: `?slides=a-b` when `decklight narrate --mic --slides`
  // opened the deck, and whatever the mic recorder's Slides… picks after that.
  let recRange = /^\d+(?:-\d+)?$/.test(params?.get?.('slides') ?? '') ? params.get('slides') : null;
  // …or exactly these slides, not a span: a re-voice of the ones that drifted
  // (29, 30 and 32 leaves 31 alone). Set for one run and cleared after it.
  let recSlides = null;
  let recHead = null;   // the card's heading for that run: "re-voice Chris"

  /**
   * The slides a recorder walks: every one that has something to say, narrowed
   * by the range picked on the mic recorder's Slides…, which starts as
   * `?slides=a-b` when `decklight narrate --mic --slides` asked for one.
   *
   * The range exists because recording starts at slide 1 and there is no way
   * to skip: fluff slide 30 of a 40-slide deck and you would read 29 slides of
   * beats to reach it again. Esc already lets you keep a PREFIX; this is what
   * lets you redo a middle. Files outside the range are left exactly as they
   * are, which is the whole point — a re-record is meant to be surgical.
   */
  function slidesWithNotes() {
    const out = [];
    for (let sl = 1; sl <= instance.state.totalSlides; sl++) if (notesText(sl)) out.push(sl);
    if (recSlides) return out.filter((sl) => recSlides.has(sl));
    const m = /^(\d+)(?:-(\d+))?$/.exec(recRange ?? '');
    if (!m) return out;
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    return out.filter((sl) => sl >= from && sl <= to);
  }
  function renderRecordCard(view, data = {}) {
    recView = view;
    const card = recEl.querySelector('.narr-card');
    if (view === 'confirm') {
      const n = data.total;
      card.innerHTML = `${recTop('generate a recording', 'ai', 0)}
        <div class="rec-line">${escapeHtml(liveCfg.voice)} · ${escapeHtml(liveCfg.tone)}${liveEngine ? ` · ${escapeHtml(engineName(liveEngine))}` : ''}</div>
        <div class="rec-line">${n} slide${n === 1 ? '' : 's'} stitched from the sentence cache — only unheard sentences synthesize</div>
        ${recRange ? `<div class="rec-line"><strong>${escapeHtml(rangeLabel(recRange))} only — everything else is left alone</strong></div>` : ''}
        ${folderRow(data.target)}
        <div class="narr-row narr-sel">Generate the recording</div>
        <div class="rec-hint">Enter to start · Esc to cancel</div>`;
      wireFolderRow(card, (t) => { recTarget = t; });
      card.querySelector('.narr-row').addEventListener('click', startRecording);
    } else if (view === 'progress') {
      const { done, total, elapsedMs } = data;
      const pct = total ? Math.round((done / total) * 100) : 0;
      const eta = done ? fmtTime((elapsedMs / done) * (total - done)) : '…';
      card.innerHTML = `${recTop(recHead ? `${escapeHtml(recHead)}…` : 'generating…', 'ai', 1)}
        <div class="rec-bar"><div class="rec-bar-fill" style="width:${pct}%"></div></div>
        <div class="rec-line">${done} / ${total} slides · ${fmtTime(elapsedMs)} elapsed · ~${eta} left</div>
        <div class="rec-hint">Esc to cancel</div>`;
    } else {
      const { saved, total, cancelled, dir } = data;
      const clips = clipTallyLine(data.clips, data.engine);
      // Where they landed is the whole point of the line: "your downloads" was
      // true and useless — the next command you run reads the deck's folder.
      const names = data.segmented ? 'slide-NN.wav + one slide-NN-KK.wav per [click]' : 'slide-NN.wav';
      const where = dir
        ? `saved as ${names} in <code>${escapeHtml(dir)}/</code>, next to the deck`
        : `saved as ${names} to your downloads — ${noServerReason()}`;
      const seg = data.segmented ? ', segments: true' : '';
      const next = dir
        ? `Set <code>narration: { files: '${escapeHtml(dir)}', ext: 'wav'${seg} }</code> to play them back without the bridge — <code>decklight bundle</code> picks the folder up from there.`
          + (data.segmented ? ' <strong>segments</strong> is what makes them step the builds.' : '')
        : `Move them next to the deck and point <code>narration.files</code> at that folder with <code>ext: 'wav'${seg}</code> to play them back without the bridge.`;
      // the slides it did NOT save, named, with why and a way to retry them
      // (#1253) — a count alone sent you to the voice panel to find out
      const missed = notSavedLine(data.failed);
      const retry = data.again
        ? `<div class="narr-row narr-sel rec-retry" role="button" tabindex="0">Try ${data.again.slides.length === 1 ? 'it' : 'them'} again — ${escapeHtml(slidesPhrase(data.again.slides))}</div>`
        : '';
      card.innerHTML = `${recTop(cancelled ? 'generating stopped' : 'the recording is ready', 'ai', 2)}
        <div class="rec-line">${saved} / ${total} slide${total === 1 ? '' : 's'} ${where}</div>
        ${missed ? `<div class="rec-line rec-warn rec-missed">${escapeHtml(missed)}</div>` : ''}
        ${clips ? `<div class="rec-line">${escapeHtml(clips)}</div>` : ''}
        <div class="rec-line">${next}</div>
        ${retry}
        ${retry ? useTrackRow(dir).replace('narr-row narr-sel rec-use', 'narr-row rec-use') : useTrackRow(dir)}
        ${retry ? '<div class="rec-hint">⏎ tries again · Esc closes</div>' : doneHint(dir)}`;
      wireUseTrack(card, dir, { ext: 'wav', label: data.label, ...(data.segmented ? { segments: true } : {}) });
      const again = card.querySelector('.rec-retry');
      if (again) {
        const go = () => recordAgain(data.again);
        again.addEventListener('click', go);
        again.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      }
    }
  }
  // Slide files are STITCHED FROM THE SENTENCE CACHE: every clip already
  // played (or warmed by the lookahead buffer) is reused as-is — only the
  // sentences never spoken get synthesized. Clips are joined with short
  // silences (breath between sentences, a longer beat between builds).
  // Between sentences a recording breathes exactly as the live voice does —
  // sentencePause(sl), the same default and the same overrides — so the synthesized recorder's take
  // and the live chain pace a slide identically. Between BEATS the gap is
  // fixed: it stands in for the ⟨CLICK⟩ a presenter would have taken.
  const SEG_GAP_S = 0.35;
  /**
   * Stitch one slide, and every beat within it.
   *
   * Returns BOTH shapes, because they are read by different things and always
   * have been: `wav` is `slide-NN.wav`, which tools/lipsync.mjs, tools/video.mjs
   * and any deck that never opted in all understand, and `segments` is one
   * `slide-NN-KK.wav` per ⟨CLICK⟩ beat, which is what lets the recording pace
   * the builds (PRESENTING). the mic recorder already wrote both; this is the synthesized one catching up, so
   * that the layout on disk says nothing about which recorder made it.
   *
   * The beat files deliberately differ from their slice of the whole-slide file
   * in two ways. They carry no SEGMENT gap — that silence separates beats, and
   * a beat that begins with it would have the breath before the build rather
   * than after it — and no trailing `data-narration-pause`, which `advanceFrom`
   * honours itself and would otherwise be held twice.
   */
  async function stitchSlideWav(sl, run, request, onlyFile = null) {
    const max = buildSteps(sl);
    const index = segmentFileIndex(notesSegs(sl));
    const hold = markerPause(sl);
    // PCM, or a NUMBER — seconds of silence, sized once the first clip has
    // told us the rate. A ⟨PAUSE⟩ can come before any audio at all.
    const chunks = [];
    const beats = new Map();   // file number → its own chunk list, the same shape
    const voiced = (list) => list.some((c) => typeof c !== 'number');
    let rate = 0;
    for (let step = 0; step <= max; step++) {
      const { sentences, segStarts, segRuns, before, after, bare } = stepAudio(sl, step, request.audioTags);
      // a beat with nothing but ⟨PAUSE⟩ has no file of its own to hold in —
      // the whole-slide take still holds it, as the live voice does
      if (bare) chunks.push(bare * hold);
      for (let i = 0; i < sentences.length; i++) {
        const run_ = segRuns.find((r) => i >= r.from && i < r.from + r.count);
        const file = run_ && index ? index[step + run_.seg] : null;
        if (onlyFile !== null && file !== onlyFile) continue;
        // cache-first; a failure evicts itself from liveCache, so each retry
        // is a real request — one transient error costs seconds, not the slide
        const release = liveCache.hold(sentenceKey(sl, step, i, sentences[i], request), 'recording');
        let buf;
        try {
          const clip = await retrying(() => fetchLiveSentence(sl, step, i, sentences[i], request), {
            cancelled: () => run !== recRun,
            onRetry: (e, n) => debugLog('tts', `slide ${sl} seg ${step} #${i + 1} · try ${n + 1} after ${String(e?.message || e)}`),
          });
          if (run !== recRun) return null;
          if (!clip) continue;
          buf = await clip.blob.arrayBuffer();
        } finally {
          release();
        }
        rate ||= new DataView(buf).getUint32(24, true) || 24000;
        // a folded segment still gets a SEGMENT-sized breath, not a sentence one
        const breath = sentencePause(sl);
        if (voiced(chunks)) chunks.push(i === 0 || segStarts.has(i) ? SEG_GAP_S : breath);
        const pcm = new Uint8Array(buf.slice(44));
        // ⟨PAUSE⟩ is BAKED (#560): it sits inside a beat, where playback has
        // no seam to hold it at — so it is silence in both shapes of the take
        chunks.push(before[i] * hold, pcm, after[i] * hold);
        // …and the same audio again, into the beat it belongs to
        if (file == null) continue;
        let list = beats.get(file);
        if (!list) beats.set(file, list = []);
        if (voiced(list)) list.push(breath);
        list.push(before[i] * hold, pcm, after[i] * hold);
      }
    }
    rate ||= 24000;
    const pcmOf = (list) => list.map((c) => (typeof c === 'number' ? silencePcm(rate, c) : c)).filter((c) => c.length);
    // NO trailing slide pause in the file. advanceFrom holds it at play time
    // for recorded tracks exactly as for live ones, so baking it here as well
    // held every slide twice — a latent double-hold that surfaced the moment
    // the pause gained a non-zero default. The same rule the beat files
    // already followed, now for the whole-slide file too. (A ⟨PAUSE⟩ after the
    // last sentence IS in the file: that one is the author's, not the deck's.)
    return {
      wav: voiced(chunks) ? stitchWav(pcmOf(chunks), rate) : null,
      segments: [...beats].map(([file, list]) => ({ file, wav: stitchWav(pcmOf(list), rate) })),
    };
  }
  // Viseme counterpart of stitchSlideWav: the SAME sentences, the SAME
  // silence gaps, so the merged timeline lines up with the stitched WAV.
  // Cache-first through the character's own promise cache — sentences whose
  // visemes the lookahead already fetched are free. Any failure (bridge
  // down) just skips the sidecar; the WAV still records.
  async function stitchSlideVisemes(sl, run, request) {
    if (character.mode !== 'viseme') return null;
    const max = buildSteps(sl);
    const index = segmentFileIndex(notesSegs(sl));
    const hold = markerPause(sl);
    const parts = [];
    const beats = new Map();   // file number → { parts, carry }, cut like its WAV
    // `carry` is ⟨PAUSE⟩ silence owed since the last timeline — it becomes
    // part of the next one's gap, or a closing part of its own, so the mouth
    // is shut for exactly as long as the WAV is silent
    let carry = 0;
    try {
      for (let step = 0; step <= max; step++) {
        const { sentences, segStarts, segRuns, before, after, bare } = stepAudio(sl, step, request.audioTags);
        carry += bare * hold;
        for (let i = 0; i < sentences.length; i++) {
          const tl = await character.ensureTimeline(
            sentenceKey(sl, step, i, sentences[i], request), fetchLiveSentence(sl, step, i, sentences[i], request), stripAudioTags(sentences[i]));
          if (run !== recRun) return null;
          if (!tl) continue;
          const breath = sentencePause(sl);
          const gap = parts.length ? (i === 0 || segStarts.has(i) ? SEG_GAP_S : breath) : 0;
          parts.push({ timeline: tl, gap: gap + carry + before[i] * hold });
          carry = after[i] * hold;
          // …and into the beat's own timeline, gapped exactly as its WAV is:
          // sentence gaps inside a beat, and never the segment gap that
          // separates beats. A sidecar cut differently from the audio it is
          // played against is a sidecar that drifts.
          const own = segRuns.find((r) => i >= r.from && i < r.from + r.count);
          const file = own && index ? index[step + own.seg] : null;
          if (file == null) continue;
          let beat = beats.get(file);
          if (!beat) beats.set(file, beat = { parts: [], carry: 0 });
          beat.parts.push({ timeline: tl, gap: (beat.parts.length ? breath : 0) + beat.carry + before[i] * hold });
          beat.carry = after[i] * hold;
        }
      }
    } catch {
      debugLog('lipsync', `slide ${sl}: viseme sidecar skipped (bridge unreachable)`);
      return null;
    }
    // A ⟨PAUSE⟩ after the last sentence is silence at the END of the WAV: a
    // closing part with no timeline keeps the sidecar's duration equal to it.
    const closed = (list, owed) => (owed > 0 ? [...list, { timeline: null, gap: owed }] : list);
    // No trailing pause on the timeline either: the WAV carries none (see
    // stitchSlideWav), and the sidecar must agree with the WAV on every
    // silence or the lip-sync drifts. The hold happens at play time, when the
    // audio has already ended and the mouth is already closed.
    return {
      slide: parts.length ? concatTimelines(closed(parts, carry)) : null,
      segments: [...beats].map(([file, b]) => ({ file, timeline: concatTimelines(closed(b.parts, b.carry)) })),
    };
  }
  // WHERE A RECORDING LANDS. A finished set of slide-NN.wav is only useful
  // next to the deck: that is the one place `narration.files` can name and the
  // one place `decklight bundle` looks. The browser's download folder is
  // neither, so it is the FALLBACK — for a deck opened from a file:// or served
  // without trust by `decklight <deck> --no-trust`, where nothing on this machine is allowed
  // to write. In write mode the server that owns the deck file writes them.
  //
  // The folder is the deck's own `narration.files` when that names a plain
  // relative directory, so re-recording refreshes the track already configured
  // rather than seeding a second one; otherwise `voiceover`, the same default
  // tools/voiceover.mjs writes to.
  /**
   * The folders next to the deck that already hold audio.
   *
   * The runtime cannot see the filesystem — that is why `segments: true` is
   * opt-in at all — so it cannot know `voices/rachel` is taken before
   * proposing it. The edit server can, and answers once per recorder open.
   */
  async function knownTracks() {
    const base = editBase();
    if (base == null) return [];
    try {
      // a 2D character: ask whether each track's lip-sync is its audio's (#1244)
      const r = await deckFetch(`${base}${EDIT_ROUTES.getNarrationTracks.path}${character.mode === 'viseme' ? '?character=viseme' : ''}`);
      const j = await r.json();
      visemesWhy = typeof j?.visemes === 'string' ? j.visemes : null;
      tracksRoot = plainFolder(j?.root) ?? 'voices';
      return Array.isArray(j?.tracks) ? j.tracks : [];
    } catch { return []; }
  }
  // why this machine cannot make the drawn character's lip-sync (the server says, with the tracks), or null
  let visemesWhy = null;
  // where a new take goes: `voices`, or `voices-fr` for the French of a deck (the server says, with the tracks)
  let tracksRoot = 'voices';
  /**
   * What this recorder is about to write, and what the picker will call it.
   *
   * Four rules, in order, and the order is the whole design:
   *
   *  1. `--dir` / `?dir=` — asked for out loud, and nothing outranks that.
   *  2. A folder already recorded with THIS engine and voice. Re-recording a
   *     voice should REFRESH its take, not accumulate `-2`, `-3`, `-4` — and
   *     tools/voiceover.mjs writes engine and voice into each folder's
   *     manifest.json, so the question is answerable rather than guessed.
   *  3. The deck's own single configured folder. A deck that names one place
   *     is a deck that has decided; seeding a second one beside it would be
   *     answering a question nobody asked.
   *  4. `voices/<voice>`, suffixed past anything already there — a NEW voice
   *     gets a new folder, which is what makes four cloned voices, two system
   *     ones and two takes of your own into eight pickable tracks instead of
   *     one folder overwritten eight times.
   */
  function targetFor({ mine }, tracks) {
    const engine = mine ? null : liveEngine;   // adoptBridge keeps this current
    const voice = mine ? null : liveCfg?.voice;
    const who = mine ? { mine: true, root: tracksRoot } : { engine, voice, root: tracksRoot };
    const proposed = proposeTrack(who, tracks.map((t) => t.dir));
    // The "take 2" in a proposed label belongs to a NEW folder that had to step
    // around an existing one. Refreshing that same folder, or writing to one
    // that was asked for by name, is not a second take of anything — so those
    // take the plain label, or the picker grows a row reading "take 2" for the
    // recording that replaced take 1.
    const plain = proposeTrack(who, []).label;
    const at = (dir, why) => ({
      dir,
      label: why === 'new' ? proposed.label : plain,
      why,
      clash: tracks.find((t) => t.dir === dir) ?? null,
    });

    const asked = plainFolder(params?.get?.('dir'));
    if (asked) return at(asked, 'asked');
    // Your own voice goes to voices/me, and recording again refreshes it.
    // Never the deck's configured folder: that is usually an engine's track,
    // and a take of yours written into it replaced the engine's files.
    if (mine) {
      const me = proposeTrack(who, []).dir;
      return at(me, tracks.some((t) => t.dir === me) ? 'refresh' : 'new');
    }
    if (voice) {
      const same = tracks.find((t) => t.voice && t.voice === voice && (!t.engine || !engine || t.engine === engine));
      if (same) return at(same.dir, 'refresh');
    }
    const configured = plainFolder(recordDir({ configOnly: true }));
    if (configured) return at(configured, 'configured');
    return at(proposed.dir, 'new');
  }

  /**
   * Where a video export's synthesized voice is written: refreshed in place when
   * this engine and voice already recorded a folder (its manifest says so), a
   * new `voices/<voice>` otherwise. Never the deck's configured folder — unlike
   * the recorder, which asks first on its card, an export writes without a
   * second look, and that folder may hold somebody's own take.
   */
  function synthTarget(tracks) {
    const same = tracks.find((t) => t.manifest && t.engine === liveEngine && t.voice && t.voice === liveCfg.voice);
    return same ? same.dir : proposeTrack({ engine: liveEngine, voice: liveCfg.voice, root: tracksRoot }, tracks.map((t) => t.dir)).dir;
  }

  const RECORD_DIR = 'voiceover';
  const plainFolder = (d) => (typeof d === 'string' && d
    && !/^[a-z][a-z0-9+.-]*:/i.test(d) && !/^[/\\]/.test(d) && !d.split(/[/\\]/).includes('..')
    ? d : null);
  function recordDir({ configOnly = false } = {}) {
    // `decklight narrate --mic --dir NAME` opens the deck with ?dir=NAME, which wins:
    // it is the one thing the person recording asked for out loud. Validated
    // here as well as in the command, because a URL is typed by hand too — and
    // the server refuses the same three shapes a third time, which is where it
    // actually matters.
    const asked = plainFolder(params?.get?.('dir'));
    if (asked) return asked;
    const f = config.narration?.files;
    const first = typeof f === 'string' ? f
      : Array.isArray(f) ? f.find((t) => typeof t?.dir === 'string')?.dir : null;
    // a bucket URL and an absolute path are both somewhere the edit server
    // will refuse to write, and rightly — fall back rather than fail per slide
    const ok = plainFolder(first);
    // configOnly: "what has this deck DECIDED", with no default standing in
    // for an answer — targetFor needs to tell "no configured folder" from
    // "the fallback one".
    return ok ?? (configOnly ? null : RECORD_DIR);
  }
  /** Write one recorded file, through the edit server when there is one.
   *  Resolves true when it landed on disk, false when the browser took it.
   *
   *  `seg` is the 1-based SEGMENT file number (`slide-NN-KK.wav`), null for the
   *  whole-slide file. It is computed here, through `recordPlan`, rather than
   *  by the server: the runtime is the only side that has the notes, and the
   *  server stays what it is — a writer that is told a folder and a number and
   *  builds the name itself, so no request can choose one. */
  async function saveRecording(slide, kind, blob, dir, seg = null) {
    if (dir) {
      try {
        const r = await deckFetch(`${dir.base}${EDIT_ROUTES.postNarrationRecord.path}?slide=${slide}&kind=${kind}`
          + (seg == null ? '' : `&seg=${seg}`)
          + `&dir=${encodeURIComponent(dir.name)}`, { method: 'POST', body: blob });
        if ((await r.json())?.ok) return true;
      } catch { /* server gone mid-recording — the browser still gets the file */ }
    }
    const name = `slide-${String(slide).padStart(2, '0')}`
      + (seg == null ? '' : `-${String(seg).padStart(2, '0')}`)
      + `.${kind === 'wav' ? 'wav' : 'visemes.json'}`;
    const url = URL.createObjectURL(blob);
    downloadFromUrl(url, name);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return false;
  }
  /**
   * The folder this recording goes into — shown, and editable, BEFORE it runs.
   *
   * A track is a folder, so the folder is the only thing distinguishing four
   * cloned voices, two system ones and two takes of your own. It is proposed
   * from the voice rather than typed, because the voice is what tells them
   * apart to the person recording — but it is an input and not a label,
   * because a proposal that cannot be corrected is just a decision made
   * somewhere else.
   */
  function folderRow(target) {
    if (!target) return '';
    // A refresh is not a collision: re-recording the same voice into its own
    // folder is the thing you meant. Only a folder holding SOMEBODY ELSE gets
    // a warning; your own take there is said as what is kept and what is not.
    const t = target.clash;
    const mine = t && (target.why === 'refresh' || t.mine);
    const clash = t && !mine
      ? `<div class="rec-line rec-warn">${t.files} file(s) are already in`
        + ` <code>${escapeHtml(target.dir)}/</code>${t.voice ? ` (${escapeHtml(t.voice)})` : ''}`
        + ' and will be replaced.</div>'
      : '';
    const n = mine ? (t.slides?.length ?? t.files) : 0;
    const note = mine
      ? `${n} slide${n === 1 ? '' : 's'} already there: the ones you record again are replaced, the rest kept`
      : t ? '' : 'a new folder';
    return `<div class="rec-line rec-folder"><label>saved next to the deck in
      <input class="rec-dir" value="${escapeHtml(target.dir)}" spellcheck="false"
             aria-label="folder to record into"></label>${note ? `<span class="rec-folder-note">${note}</span>` : ''}</div>${clash}`;
  }
  function wireFolderRow(card, keep) {
    const input = card?.querySelector('.rec-dir');
    if (!input) return;
    const read = () => {
      const dir = plainFolder(input.value.trim());
      input.classList.toggle('rec-bad', !dir);
      return dir;
    };
    input.addEventListener('input', () => {
      const dir = read();
      if (dir) keep({ dir, label: input.dataset.label || dir, clash: null });
    });
    // Enter in the field starts the recording rather than doing nothing, which
    // is what a single-field card should do
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.stopPropagation(); });
  }

  /**
   * Point the deck's own config at the track just recorded.
   *
   * The recorder writes the files and then used to ask you to paste a line
   * into the deck by hand — the one manual step in a flow that is otherwise a
   * key and an arrow. The edit server already owns this file, so it can
   * write this too; the undo chord takes it back like any other edit.
   *
   * A BUTTON, never automatic. Editing someone's deck the moment a recording
   * ends is the wrong default even with undo behind it, and the button is
   * absent exactly where it could not work anyway — no edit server means no
   * write, and the card falls back to printing the line.
   */
  /** Move a track's recordings back onto the slides they were read from (#916). */
  async function realignTrack(dir) {
    const base = editBase();
    if (base == null) return;
    try {
      const r = await deckFetch(`${base}${EDIT_ROUTES.postNarrationRealign.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir }),
      });
      const out = await r.json();
      if (!out?.ok) throw new Error(out?.error || `HTTP ${r.status}`);
      toast(`↔ ${dir}/: ${out.moved ? `${out.moved} recording${out.moved === 1 ? '' : 's'} back on their slides — ${UNDO_CHORD} undoes it` : out.said}`, TOAST.long);
      debugLog('narr', `realign ${dir} → ${out.moved} moved`);
    } catch (e) {
      toast(`↔ ${dir}/ was not realigned — ${String(e.message ?? e)}`, TOAST.error);
    }
    const tracks = await knownTracks();
    rememberTracks(tracks);
    if (narrEl && narrView === 'tracks') renderNarr('tracks');
  }
  async function useRecordedTrack(btn, dir, cfg) {
    const base = editBase();
    if (base == null) return;
    btn.textContent = 'saving…';
    try {
      const r = await deckFetch(`${base}${EDIT_ROUTES.postNarration.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ files: dir, ...cfg }),
      });
      const out = await r.json();
      if (!out?.ok) throw new Error(out?.error || `HTTP ${r.status}`);
      btn.textContent = `✓ the deck now plays this track — ${UNDO_CHORD} undoes it`;
      btn.classList.add('rec-done');
      debugLog('narr', `narration config → ${dir}`);
    } catch (e) {
      // The one case that cannot work is a config built outside the init call.
      // The server says which; repeating it here beats "could not save".
      btn.classList.add('rec-failed');
      btn.textContent = `couldn't write it — ${String(e.message || e)}`;
    }
  }
  /** The done card's offer, when there is a server able to take it. */
  function useTrackRow(dir, label = 'Use this track in the deck') {
    return editBase() == null || !dir ? ''
      : `<div class="narr-row narr-sel rec-use" role="button" tabindex="0">${label}</div>`;
  }
  /**
   * The card's not-yet-accepted "Use this track" row, or null.
   *
   * Enter on a done card goes HERE first, and only closes when there is
   * nothing left to accept. The old binding closed unconditionally — with a
   * hint that said so — which walked every keyboard user straight past the
   * offer, stranding a finished recording the deck never learns about: N
   * lists only configured tracks, so there is no later door.
   */
  function pendingUseTrack(el) {
    const btn = el?.querySelector('.rec-use');
    return btn && !btn.classList.contains('rec-done') && !btn.classList.contains('rec-failed')
      ? btn : null;
  }
  /** The done-card hint, honest about what Enter does on THIS card. */
  function doneHint(dir) {
    return editBase() == null || !dir
      ? '<div class="rec-hint">Enter or Esc to close</div>'
      : '<div class="rec-hint">⏎ uses this track in the deck · Esc closes</div>';
  }
  function wireUseTrack(card, dir, cfg) {
    const btn = card?.querySelector('.rec-use');
    if (!btn) return;
    const go = () => useRecordedTrack(btn, dir, cfg);
    btn.addEventListener('click', go);
    btn.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  }

  /**
   * Why the files went to the download folder — the half the card never said.
   *
   * "Saved to your downloads" is where, and where is not something you can act
   * on. There is exactly one cause (no edit server owns this deck file) and
   * three ways to arrive at it, and which one you are in decides what to do
   * next. The `?record` case is the loud one: that parameter means `decklight
   * record` opened this deck, so a server WAS started — finding none means it
   * is serving a different deck, and the fix is to stop that one.
   */
  function noServerReason() {
    if (params?.has?.('record')) {
      return 'no edit server answered, though <code>decklight narrate --mic</code> started one'
        + ' — something else is holding the port for another deck. Stop it and record again;'
        + ' press D for the log.';
    }
    if (location.protocol === 'file:') {
      return 'this deck was opened from a file, so nothing may write beside it.'
        + ' <code>decklight narrate --mic deck.html</code> serves it and writes them for you.';
    }
    return 'no edit server owns this deck file — <code>decklight narrate --mic deck.html</code>'
      + ' writes them next to the deck instead.';
  }

  async function startRecording({ track = null, resolved = null, again = null } = {}) {
    // the browser speaks to the speakers and gives no audio back: nothing to stitch
    if (!track && !again && onBrowser()) {
      toast("the browser's voice cannot be recorded — start a bridge: decklight <deck.html>", TOAST.read);
      return;
    }
    const list = slidesWithNotes();
    const run = ++recRun;
    const t0 = Date.now();
    renderRecordCard('progress', { done: 0, total: list.length, elapsedMs: 0 });
    const live = liveVoiceRequest();
    let request;
    try {
      // `again`: Try them again — the very voice and style the take used,
      // not whatever the live voice has been switched to since
      if (again) request = again;
      else {
        const implicit = live.engine === 'elevenlabs' && liveCfg.defaultVoice;
        const identity = resolved ?? await bridgeVoice({ ...live, voice: implicit ? null : live.voice });
        request = { ...identity, style: track ? track.style ?? '' : live.style };
      }
    } catch (e) {
      if (run !== recRun) return;
      toast(e.message, TOAST.read);
      renderRecordCard('confirm', { total: list.length, target: recTarget });
      return;
    }
    if (run !== recRun) return;
    let done = 0, saved = 0, toDisk = 0, segmented = false;
    // the slides this take did not save, and why (#1253): the toast is long
    // gone by the time a many-minute take ends, so the done card says it
    const failed = [];
    // A fresh tally per take (#565): what THIS run reused and what it paid for
    const tally = recTally = { seen: new Set(), reused: 0, sent: 0, cost: 0 };
    // Awaited, not sampled: editBase() is null both for "no server" and for
    // "the probe has not answered yet", and reading it early is how a whole
    // take ends up in the download folder for no reason at all.
    await editReady();
    if (run !== recRun) return;
    // `== null`, never falsy: the edit server's prefix is '' when it is the
    // origin serving this deck, which is most of the time.
    const base = editBase();
    const tracks = track ? [] : await knownTracks();
    if (run !== recRun) return;
    const target = recTarget ?? targetFor({ mine: false }, tracks);
    const existing = tracks.find((t) => dirKey(t.dir) === dirKey(target.dir));
    if (missingTrackVoice(existing)) {
      toast('Set the track’s voice in the voice panel before regenerating it, or choose a new folder.', TOAST.read);
      renderRecordCard('confirm', { total: list.length, target });
      return;
    }
    const dir = base == null ? null : { base, name: target.dir };
    // The take's manifest (#535): which slides this run recorded and their
    // beats, posted after every slide so an aborted take still leaves a
    // valid partial — the server hashes each slide's notes from the file and
    // writes the shape voiceover writes, which is what makes this folder a
    // track the export offers and the picker refreshes into next time.
    const recorded = {};
    const range = (() => {
      const m = /^(\d+)(?:-(\d+))?$/.exec(recRange ?? '');
      return m ? [Number(m[1]), m[2] ? Number(m[2]) : Number(m[1])] : [1, instance.state.totalSlides];
    })();
    // A list of slides is written one slide at a time: the server keeps every
    // slide outside the range it is sent, and a span would null the slides
    // between them that this run never voiced.
    const only = !!recSlides;
    const saveManifest = async (sl) => {
      if (!dir) return;
      const r = await deckFetch(`${dir.base}${EDIT_ROUTES.postNarrationRecord.path}?slide=1&kind=manifest&dir=${encodeURIComponent(dir.name)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          engine: request.engine, model: track?.model ?? request.model, voice: request.voice, voiceId: request.voiceId,
          style: request.style, ...(track ? { revoice: true, previousVoice: track.voice } : {}),
          range: only ? [sl, sl] : range, slides: only ? { [sl]: recorded[sl] } : recorded,
        }),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? 'the manifest could not be saved');
    };
    for (const sl of list) {
      if (run !== recRun) return;
      try {
        const take = await stitchSlideWav(sl, run, request);
        if (run !== recRun) return; // cancelled mid-synthesis — don't save
        if (take?.wav) {
          if (await saveRecording(sl, 'wav', take.wav, dir)) toDisk++;
          if (run !== recRun) return;
          saved++;
          recorded[sl] = { segments: take.segments.map((b) => b.file) };
          // …and one file per ⟨CLICK⟩ beat, so a synthesized track paces the
          // builds exactly as a track recorded with the your-voice recorder does. Same layout from
          // both recorders — the files on disk say nothing about which one
          // made them (PRESENTING).
          for (const beat of take.segments) {
            await saveRecording(sl, 'wav', beat.wav, dir, beat.file);
            if (run !== recRun) return;
            segmented = true;
          }
          // character on: the matching viseme sidecar is written too, so the
          // recorded set plays back lip-synced without the bridge
          const tl = await stitchSlideVisemes(sl, run, request);
          if (run !== recRun) return;
          if (tl?.slide) {
            await saveRecording(sl, 'visemes',
              new Blob([JSON.stringify(tl.slide)], { type: 'application/json' }), dir);
            if (run !== recRun) return;
          }
          // one sidecar per beat, beside the beat's own WAV
          for (const beat of tl?.segments ?? []) {
            await saveRecording(sl, 'visemes',
              new Blob([JSON.stringify(beat.timeline)], { type: 'application/json' }), dir, beat.file);
            if (run !== recRun) return;
          }
          await saveManifest(sl);
          if (run !== recRun) return;
        }
      } catch (e) {
        if (run !== recRun) return;
        const reason = failureReason(e, engineName(request.engine));
        failed.push({ slide: sl, reason });
        toast(`slide ${sl}: ${reason}`, TOAST.read);
      }
      done++;
      if (run === recRun) renderRecordCard('progress', { done, total: list.length, elapsedMs: Date.now() - t0 });
    }
    if (run === recRun) {
      recTally = null;
      // A 2D character mouths these files. The bridge cut a sidecar for each
      // slide it could; any it could not (bridge down, a sentence it failed
      // on) is cut on the server now, from the WAV on disk (#1244). Quiet
      // when there is nothing to do; says once when Rhubarb is not here.
      if (character.mode === 'viseme' && toDisk && dir) updateLipsync(dir.name, { quiet: true });
      renderRecordCard('done', {
        saved, total: list.length, dir: toDisk ? dir.name : null, segmented, label: target.label,
        clips: tally, engine: request.engine, failed,
        again: failed.length ? { track, request, target, slides: failed.map((f) => f.slide) } : null,
      });
    }
  }
  function openRecordDialog() {
    if (!narrSet?.live && !liveEngine) { toast('choose an AI voice first · V → Who speaks → More AI voices…'); return; }
    if (recEl) return;
    recEl = document.createElement('div');
    recEl.className = 'decklight-narr decklight-record';
    recEl.innerHTML = '<div class="narr-card" role="dialog" aria-label="Record offline narration"></div>';
    closeOnBackdrop(recEl, closeRecordDialog);
    mountOverlay(root, recEl);
    recTarget = null;
    renderRecordCard('confirm', { total: slidesWithNotes().length });
    editReady()
      .then(() => knownTracks())
      .then((tracks) => {
        if (!recEl || recView !== 'confirm') return;
        recTarget = targetFor({ mine: false }, tracks);
        renderRecordCard('confirm', { total: slidesWithNotes().length, target: recTarget });
      });
  }
  /**
   * Try them again (#1253): record only the slides the last take did not save,
   * as the same voice and style, into the same folder. Whole-deck takes, voice
   * panel regenerations and the export card's Regenerate them… all end on the
   * same done card, so all three get this.
   */
  async function recordAgain({ track, request, target, slides }) {
    if (!recEl || recView !== 'done') return;
    const keep = { slides: recSlides, head: recHead, target: recTarget };
    recSlides = new Set(slides);
    recHead = `trying ${slidesPhrase(slides)} again`;
    recTarget = target;
    try {
      await startRecording({ track, again: request });
    } finally {
      recSlides = keep.slides;
      recHead = keep.head;
      recTarget = keep.target;
    }
  }
  function closeRecordDialog() {
    recRun++; // invalidate any in-flight recording loop
    liveCache.discardRecordings();
    recTally = null;   // …and its tally: a cancelled take has nothing to report
    recEl?.remove();
    recEl = null;
  }
  /**
   * Re-voice `slides` of a synthesized track, as THAT track's voice (#919):
   * the engine, voice and style its manifest records, whatever the live voice
   * is set to now. The synthesized recorder does the work; for one run it
   * speaks as the track, writes into the track's folder and walks only those
   * slides, with its own synthesis settings.
   */
  async function revoiceTrack(t, slides, k, resolved) {
    if (recEl) return;
    recSlides = new Set(slides);
    recHead = `regenerating ${voiceName(t)}`;
    recTarget = { dir: dirKey(t.dir), label: t.label, why: 'refresh', clash: k };
    recEl = document.createElement('div');
    recEl.className = 'decklight-narr decklight-record';
    recEl.innerHTML = '<div class="narr-card" role="dialog" aria-label="Re-voice a track"></div>';
    closeOnBackdrop(recEl, closeRecordDialog);
    mountOverlay(root, recEl);
    try {
      await startRecording({ track: k, resolved });
    } finally {
      recSlides = null;
      recHead = null;
    }
  }


  // ── the your-voice recorder: record YOUR OWN voice, one ⟨CLICK⟩ beat at a time — SPEC PRESENTING ──
  //
  // the synthesized recorder records the deck in a synthesized voice. This records it in yours, and
  // the difference that matters is not the timbre — it is that a human take has
  // no natural boundaries. A TTS run knows where a segment ends because it
  // synthesized it; a person talking does not, and asking them afterwards to
  // split a ten-minute WAV into forty files by ear is how a feature nobody uses
  // gets built.
  //
  // So the deck is the teleprompter and → is the boundary. You read the beat on
  // screen, press → when you finish it, and that keystroke is both the end of
  // one file and the reveal of the next build — the same gesture you will make
  // when you present it, which is exactly why the timing comes out right.
  //
  // Capture is WebAudio → Int16 PCM → the same `stitchWav` the synthesized recorder uses. Not
  // MediaRecorder (webm/opus is a format nothing else in this toolchain reads),
  // and not an AudioWorklet: a worklet's module has to be fetched from a URL,
  // which on a zero-dependency single-file runtime means a blob: URL, and
  // `decklight <deck> --no-trust` serves `script-src 'self' 'unsafe-inline'` with no
  // blob:. A ScriptProcessorNode is deprecated and universally shipped, and
  // works under that policy today.
  let micEl = null, micView = 'intro', micRun = 0, micTarget = null;
  let micHead = 'record myself';   // re-record, when a voice's card opened it on its drifted slides
  let micCtx = null, micStream = null, micNode = null, micSource = null;
  let micChunks = null;      // the beat being captured, or null between beats
  let micRolling = false;    // → cuts the beat and the take runs on into the next (per slide)
  let micTake = null;        // the beat just finished
  let micPeak = 0, micMeter = null;
  let micEnd = null;         // resolves the beat: 'next' | 'retake' | 'beat-again' | 'beat-back' | 'back' | 'stop'
  // ⌫ twice in quick succession goes one beat back: when the last bare ⌫ was
  let micLastBack = 0;
  const MIC_DOUBLE_BACK_MS = 600;
  let micPhase = null;       // 'countdown' before a take, 'rec' during one, null otherwise
  let micCount = null;       // the countdown's interval
  let micEdit = null;        // the edit box's answer: its text, or null for unchanged
  let micCanEdit = false;    // E is offered: the server is there to write the notes
  // the Camera option: your face, filmed with every beat (facecam.js)
  let micCam = null;         // the camera, open from the card's preview to the last take
  let micFaceZoom;
  let micFaceCrop, micFaceSpill;
  let micFaceKey;            // undefined preserves this track's existing screen colour
  let micCamView = null;     // its mirrored preview, moved into whichever card is up
  let micCamHas = false;     // a camera is there to offer (asked of the device list)
  let micCamWhy = null;      // why it could not be opened, said on the card
  let micTakeFace = null;    // the beat just finished: its clip, as a promise

  /** Why this browser cannot record, in the words of the thing to do about it. */
  function micUnavailable() {
    if (navigator.mediaDevices?.getUserMedia) return null;
    // The one confusing case, so it gets a sentence rather than a failure: a
    // deck opened straight off disk is not a secure context anywhere that
    // matters, and no amount of clicking Allow will change that. `decklight
    // record` exists to put the same file on http://127.0.0.1, which is one.
    if (location.protocol === 'file:') {
      return 'a browser will not open a microphone for a page loaded from a file.'
        + ' Serve the deck instead — <code>decklight narrate --mic ' + escapeHtml(deckFileName()) + '</code>'
        + ' — and this works: 127.0.0.1 is a secure context, file:// is not.';
    }
    return 'this browser exposes no microphone (getUserMedia needs a secure context —'
      + ' http://127.0.0.1 or https://)';
  }
  const deckFileName = () => decodeURIComponent(location.pathname.split('/').pop() || 'deck.html');

  /** What went wrong when the browser refused, in the presenter's words. */

  // 24 kHz mono, matching every engine's output — a WAV lipsync.mjs and
  // video.mjs already read, at ~2.8 MB a minute rather than 5.8. Asked of the
  // AudioContext rather than decimated by hand: the browser resamples properly,
  // and naive decimation aliases everything above 12 kHz down into the voice.
  //
  // …unless you ask for more on the plan card. Both of its choices are the
  // microphone's and the room's, not the deck's, so they are remembered once
  // for every deck: 48 kHz (twice the size, everything above 12 kHz kept) and
  // noise suppression off (the browser's suppressor can sound processed on a
  // good microphone in a quiet room).
  const MIC_RATE = 24000;
  const MIC_RATES = [24000, 48000];
  const MIC_PREFS = 'decklight-mic';
  // the count-in before each take, in seconds: 3 by default, 1 for a long
  // deck read quickly, or none. `?countdown=N` (`narrate --mic --countdown N`)
  // sets it for this visit, until the card is clicked.
  const COUNT_INS = [3, 1, 0];
  let countInAsked = (() => {
    const n = Number(params?.get?.('countdown'));
    return params?.get?.('countdown') != null && Number.isInteger(n) && n >= 0 && n <= 9 ? n : null;
  })();
  // What one take is: a whole slide (the default), read straight through with
  // → revealing each build and cutting the beat file there without stopping,
  // or one beat, counted in and ended on its own. The files are the same
  // either way; per slide reads like talking, per beat gives each beat its own
  // retake. `?takes=slide|beat` (`narrate --mic --takes`) sets it for this
  // visit, until the card is clicked.
  //
  // Per beat is NOT remembered, the way the microphone's choices are: it is
  // the mode you drop into to fix something, and a deck reopened next week
  // that silently counted every beat in one by one is the opposite of what
  // you came back to do. A click holds for this page; the next opens per
  // slide. One beat again is ⇧⌫ mid-take, or a beat picked on the card.
  const TAKES = ['slide', 'beat'];
  let takesAsked = TAKES.includes(params?.get?.('takes')) ? params.get('takes') : null;
  let takesThisVisit = null;
  let cameraAsked = params?.has?.('camera') ? params.get('camera') !== '0' : null;
  function micPrefs() {
    const p = readJson(MIC_PREFS, {});
    return {
      noise: p.noise !== false,
      rate: MIC_RATES.includes(p.rate) ? p.rate : MIC_RATE,
      countIn: countInAsked ?? (COUNT_INS.includes(p.countIn) ? p.countIn : COUNT_INS[0]),
      takes: takesAsked ?? takesThisVisit ?? TAKES[0],
      // the microphone picked on the card, by its id; '' is the browser's default
      device: typeof p.device === 'string' ? p.device : '',
      // film your face too (the Camera option): off until turned on, then
      // remembered for every deck, like the microphone's choices.
      // `?camera` (`narrate --mic --camera`) turns it on for this visit.
      face: cameraAsked ?? p.face === true,
      camera: typeof p.camera === 'string' ? p.camera : '',
    };
  }
  /** `deviceId` for getUserMedia: asked for, never demanded, so an unplugged one falls back. */
  const micDeviceConstraint = (device) => (device ? { deviceId: { ideal: device } } : {});
  async function openMic(forced = null) {
    // a partial re-record takes the rate of the beats it keeps: one slide's
    // files at two rates cannot be joined into its whole-slide file
    const { noise, rate: chosen, device } = micPrefs();
    const rate = forced ?? chosen;
    micPreviewStop();   // the card's level check held the microphone until now
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: noise, autoGainControl: true, ...micDeviceConstraint(device) },
    });
    const Ctx = window.AudioContext ?? window.webkitAudioContext;
    // A browser that will not give the rate asked for gives its own; the WAV
    // header records whatever came back, so both cases are correct files.
    try { micCtx = new Ctx({ sampleRate: rate }); } catch { micCtx = new Ctx(); }
    micSource = micCtx.createMediaStreamSource(micStream);
    micNode = micCtx.createScriptProcessor(4096, 1, 1);
    micNode.onaudioprocess = (e) => {
      const buf = e.inputBuffer.getChannelData(0);
      let peak = 0;
      for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > peak) peak = a; }
      micPeak = Math.max(micPeak, peak);
      if (micChunks) micChunks.push(floatToPcm16(buf));
    };
    // A ScriptProcessorNode is only pulled when it reaches the destination —
    // and reaching it directly would put the microphone into the speakers,
    // which is a feedback loop and a ruined take. Zero gain: connected, silent.
    const mute = micCtx.createGain();
    mute.gain.value = 0;
    micSource.connect(micNode);
    micNode.connect(mute);
    mute.connect(micCtx.destination);
    if (micCtx.state === 'suspended') await micCtx.resume();
    debugLog('narr', `mic open at ${micCtx.sampleRate} Hz, noise suppression ${noise ? 'on' : 'off'}`);
  }
  function closeMic() {
    camClose();
    try { micNode?.disconnect(); micSource?.disconnect(); } catch { /* already gone */ }
    if (micNode) micNode.onaudioprocess = null;
    micStream?.getTracks().forEach((t) => t.stop());
    micCtx?.close?.();
    micCtx = micStream = micNode = micSource = null;
    micChunks = null;
    clearInterval(micMeter);
    micMeter = null;
  }

  /** How long a slide's PCM runs, in seconds: 16-bit mono, so two bytes a sample. */
  const secsOf = (pcm, rate) => pcm.reduce((n, c) => n + c.byteLength, 0) / (rate * 2);
  /** `0:09` — the take's running time on the recording card, and where → cut it. */
  const clockText = (ms) => { const t = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
  let micTakeT0 = 0;         // when the take on the card began capturing
  /** Capture until the presenter says the beat is over. */
  function captureBeat() {
    // a new take starts the card's clock; a rolling one already started this
    // beat's chunks, at the cut, and keeps the clock running
    if (!micChunks) micTakeT0 = Date.now();
    micChunks ??= [];
    // the face, from the same moment (a rolling take is already filming it)
    micCam?.start();
    micPeak = 0;
    micPhase = 'rec';
    paintMicStatus();
    return new Promise((done) => { micEnd = done; });
  }
  /**
   * 3, 2, 1 (the count-in setting) before every take: after Enter, →, ⌫ or ←, which are the moments
   * you were pressing a key instead of breathing in. Nothing is captured while
   * it counts, so the key is not in the take and the beat starts on your first
   * word. Resolves 'go', or what interrupted it: ← ('back') and Esc ('stop')
   * work here as they do during a take; → and ⌫ wait for it.
   */
  function countIn() {
    let n = micPrefs().countIn;
    // no count-in: the take starts on the key, as it did before there was one
    if (!n) return Promise.resolve('go');
    micPhase = 'countdown';
    paintMicStatus(n);
    return new Promise((done) => {
      micEnd = done;
      micCount = setInterval(() => {
        if (--n > 0) { paintMicStatus(n); return; }
        clearInterval(micCount);
        micCount = null;
        if (micEnd === done) { micEnd = null; done('go'); }
      }, 1000);
    });
  }
  /** Ends the take, or the countdown before it: 'next' | 'retake' | 'beat-again' | 'beat-back' | 'back' | 'stop'. */
  function endBeat(how) {
    if (!micEnd) return;
    clearInterval(micCount);
    micCount = null;
    micTake = micChunks ?? [];
    // …and its film, cut at the same keystroke, the next beat's started with it
    micTakeFace = micCam ? micCam.cut(how === 'next' && micRolling) : Promise.resolve(null);
    // Cut here, not stopped: the next beat's audio starts in the same
    // callback's stead, so nothing said across the → is lost
    micChunks = how === 'next' && micRolling ? [] : null;
    micRolling = false;
    micPhase = null;
    const done = micEnd;
    micEnd = null;
    done(how);
  }
  /** → and ⌫ mean something only once a take is running: during the 3-2-1 they wait. */
  function endTake(how) {
    if (micPhase === 'rec') endBeat(how);
  }
  /**
   * The recording card's indicator: the count, or the red dot and the running
   * clock of a take in progress. The card's own phase swaps the key legend
   * under the words: the count-in's keys are not the take's.
   */
  function paintMicStatus(n) {
    const el = micEl?.querySelector('.rec-status');
    if (!el) return;
    el.dataset.phase = micPhase ?? '';
    const card = micEl.querySelector('.narr-card');
    if (card) card.dataset.phase = micPhase ?? '';
    el.innerHTML = micPhase === 'countdown'
      ? `<span class="rec-count" aria-live="assertive">${n}</span><span>reading starts…</span>`
      : `<span class="rec-dot" aria-hidden="true"></span><span>REC</span><span class="rec-clock">${clockText(Date.now() - micTakeT0)}</span>`;
  }

  // The phone remote's half of the recorder (#848). A keystroke on the laptop
  // is in the take; a tap on a phone is not. So while a beat is being
  // captured, the phone's `next` is this recorder's →, ending the beat, which
  // reveals the next build when the loop moves on, so the deck is NOT also
  // stepped (that would reveal two). `retake` is ⌫, and `prev` is swallowed:
  // moving the deck under a take would film the beat at the wrong build.
  // Anywhere else (the intro, between slides, no recorder open) the phone is
  // the clicker it always was. `state` is what the phone shows instead of
  // looking at the laptop; editmode reads both, and `onChange` is its.
  let micBeat = null;
  // Where the take starts (#851): an index into the slides being recorded and
  // a beat of that slide. Picked with ← → (or a click on a slide) on the plan card, or fixed by
  // `?beats=k-l` (`narrate --mic --slides N --beats k-l`), which also says
  // where it ends. Starting past a slide's first beat keeps the beats before
  // it as they are on disk and rebuilds the whole-slide file around the new.
  const recBeats = beatSpan(params?.get?.('beats'));
  let micFrom = { s: 0, i: 0 };
  // …and where it ends: the last beat of the start slide, after which the
  // take stops and the beats after it are kept, or null for a take that runs
  // on into the slides after. The row's second stepper (⇧← ⇧→), or `?beats`.
  let micTo = null;
  // …or a beat the done card's redo named, taken by the next micRelist
  let micRedo = null;
  /** The take's last beat for this start point, or null when it runs on. */
  function micEndFor(from) {
    const of = micPlans[from.s]?.length ?? 0;
    return micTo != null && micTo >= from.i + 1 && micTo <= of ? micTo : null;
  }
  const clip = (t, n) => (t.length > n ? `${t.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : t);
  let micList = [], micPlans = [];
  runtime.recorder = {
    get state() { return micEl && micView === 'capture' ? micBeat : null; },
    remote(key) {
      // editing a beat, the phone does nothing: the deck must not move under the box
      if (micEl && micView === 'edit') return true;
      if (!micEl || micView !== 'capture') return false;
      if (key === 'next') endTake('next');
      else if (key === 'retake') endTake('beat-again');
      return true;
    },
    onChange: null,
  };
  const micChanged = () => { try { runtime.recorder.onChange?.(); } catch { /* the phone is best-effort */ } };

  function micBar(level) {
    const pct = Math.min(100, Math.round(level * 140));   // headroom, not a VU
    const hot = level > 0.95;
    return `<div class="rec-level${hot ? ' hot' : ''}"><div class="rec-level-fill" style="width:${pct}%"></div></div>`;
  }
  /**
   * The phone remote, offered on the plan card when the server has one on
   * (`narrate --mic --remote`): its QR, scanned from here, because the speaker
   * view that usually carries it is not open while you record.
   */
  function phoneRow() {
    const qr = runtime.remoteQr;
    if (!qr) return '';
    return `<div class="rec-line rec-phone"><img src="${escapeHtml(qr)}" alt="QR code for the phone remote" width="96" height="96">
      <span>Scan it to record without the keyboard: the phone's <strong>next</strong> ends a beat and
      <strong>retake</strong> redoes it, and a tap is not in the take the way a keystroke is.</span></div>`;
  }
  /** `?beats` naming a beat the slide does not have: said with the count, and nothing starts. */
  function fromProblem() {
    if (!recBeats) return null;
    const plan = micPlans[0] ?? [];
    if (recBeats.to <= plan.length) return null;
    return `slide ${micList[0]} has ${plan.length} beat${plan.length === 1 ? '' : 's'}: there is no beat ${recBeats.to}.`;
  }
  /**
   * The start point and the end, as a line: where the take begins, where it
   * stops, and what is kept. The end is a beat of the start slide; at the
   * slide's last beat the take runs on into the slides after it, as a start
   * point alone does. A slide of several beats lists them all under the row
   * by their opening words, the chosen ones lit, and each is a button: a
   * click records that beat alone, a ⇧click runs the pick from the start to
   * it. Reading the words is how you find the beat you fluffed; counting
   * ← → presses to it was not.
   */
  function fromRow() {
    const { s, i } = micFrom;
    const sl = micList[s];
    const plan = micPlans[s] ?? [];
    const of = plan.length;
    if (sl == null) return '';
    const total = micPlans.reduce((n, p) => n + p.length, 0);
    if (total < 2) return '';
    const to = micEndFor(micFrom);
    const step = (name, d, label) => `<span class="rec-seg"><button type="button" tabindex="-1" data-${name}="${d}" aria-label="${label}">${d < 0 ? '‹' : '›'}</button></span>`;
    const end = of > 1
      ? ` <span class="rec-to">to beat ${step('to', -1, 'end one beat earlier')}<strong>${to ?? of}</strong>${step('to', 1, 'end one beat later')}</span>`
      : '';
    let why;
    if (to != null) {
      const before = i > 0 ? `beat${i > 1 ? `s 1–${i}` : ' 1'}` : '';
      const after = to < of ? `beat${of - to > 1 ? `s ${to + 1}–${of}` : ` ${of}`}` : '';
      const kept = [before, after].filter(Boolean).join(' and ');
      why = `${to > i + 1 ? `beats ${i + 1}–${to}` : `beat ${i + 1}`} of ${of} only${kept ? ` — ${kept} kept as recorded` : ''}, and it stops after beat ${to}`;
    } else {
      why = i > 0
        ? `beat${i > 1 ? `s 1–${i}` : ' 1'} of slide ${sl} kept as recorded`
        : s > 0 ? 'the slides before it are left alone' : 'from the top';
    }
    const preview = of > 1
      ? `<div class="rec-line rec-beats" role="group" aria-label="the beats of slide ${sl}: click one to record it alone">${plan.map((b, k) => {
        const on = k >= i && k < (to ?? of);
        return `<button type="button" tabindex="-1" class="rec-beat${on ? ' on' : ''}" data-beat="${k}" aria-pressed="${on}">`
          + `<span class="rec-beat-n">${k + 1}</span> <span>${escapeHtml(clip(b.text, 72))}</span></button>`;
      }).join('')}</div>`
      : '';
    return `<div class="rec-line rec-from">start at
      ${step('from', -1, 'start one beat earlier')}<strong>slide ${sl} · beat ${i + 1} of ${of}</strong>${step('from', 1, 'start one beat later')}${end}
      <span class="rec-from-why">${why} · <kbd>←</kbd> <kbd>→</kbd>${of > 1 ? ' · <span class="rec-to">end <kbd>⇧←</kbd> <kbd>⇧→</kbd></span> · or click a beat below' : ''}</span></div>${preview}`;
  }
  /** Step the start point one beat, across slides; ← → on the plan card. */
  function moveFrom(d) {
    const at = [];
    micPlans.forEach((p, s) => p.forEach((_, i) => at.push({ s, i })));
    const k = at.findIndex((p) => p.s === micFrom.s && p.i === micFrom.i);
    const next = at[Math.max(0, Math.min(at.length - 1, k + d))];
    if (!next) return;
    // an end belongs to its slide, and cannot come before the start
    if (next.s !== micFrom.s || (micTo != null && micTo <= next.i)) micTo = null;
    micFrom = next;
    // the whole card: the row's "start here", the estimate and the button follow
    if (micEl && micView === 'intro') renderMicCard('intro', micIntroData());
  }
  /** Step the end one beat, within the start slide; ⇧← ⇧→ on the plan card. At the last beat the take runs on. */
  function moveTo(d) {
    const of = micPlans[micFrom.s]?.length ?? 0;
    if (of < 2) return;
    const t = Math.max(micFrom.i + 1, Math.min(of, (micEndFor(micFrom) ?? of) + d));
    micTo = t >= of ? null : t;
    if (micEl && micView === 'intro') renderMicCard('intro', micIntroData());
  }
  /** A beat of the start slide clicked on the plan card: it alone, or with ⇧ the start through it. */
  function pickBeat(k, extend) {
    const of = micPlans[micFrom.s]?.length ?? 0;
    if (k < 0 || k >= of) return;
    if (extend && k >= micFrom.i) micTo = k + 1 >= of ? null : k + 1;
    else { micFrom = { s: micFrom.s, i: k }; micTo = k + 1 >= of ? null : k + 1; }
    if (micEl && micView === 'intro') renderMicCard('intro', micIntroData());
  }
  function wireFromRow(card) {
    card?.querySelectorAll('[data-from], [data-to]').forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => (b.dataset.to ? moveTo(Number(b.dataset.to)) : moveFrom(Number(b.dataset.from))));
    });
    card?.querySelectorAll('[data-beat]').forEach((b) => {
      // never takes focus, as the steppers: Enter still starts the recording
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', (e) => pickBeat(Number(b.dataset.beat), e.shiftKey));
    });
  }
  /** The plan card again, saying why it did not start. */
  function micRefuse(warn) {
    closeMic();
    renderMicCard('intro', micIntroData({ warn }));
    micPreviewStart();   // the level again, if the start had taken the microphone
  }
  /**
   * The beats of a slide as they are on disk, for a partial re-record: every
   * one of them, because the whole-slide file is rebuilt from all of them
   * after each new take. A string when they cannot be: the reason, said on
   * the card.
   */
  async function loadBeats(sl, plan, name) {
    const nn = String(sl).padStart(2, '0');
    const pcm = new Map();
    let rate = 0;
    for (let i = 0; i < plan.length; i++) {
      const f = `${name}/slide-${nn}-${String(plan[i].file).padStart(2, '0')}.wav`;
      let w = null;
      try {
        const r = await deckFetch(new URL(f, location.href), { cache: 'no-store' });
        if (r.ok) w = wavPcm(await r.arrayBuffer());
      } catch { /* missing is the answer */ }
      if (!w) {
        return `slide ${sl} has no recording of beat ${i + 1} in <code>${escapeHtml(name)}/</code> to keep,`
          + ' so it cannot be recorded in part: start from its beat 1.';
      }
      if (rate && w.rate !== rate) {
        return `the beats of slide ${sl} in <code>${escapeHtml(name)}/</code> were recorded at different rates`
          + ' and cannot be joined: record the whole slide from its beat 1.';
      }
      rate = w.rate;
      pcm.set(i, [w.pcm]);
    }
    return { rate, pcm };
  }
  // ── the plan card ────────────────────────────────────────────────────────
  // What to record, how, where, and whether the microphone hears you, in
  // that order — the questions a person asks before reading a deck aloud,
  // answered on one card. The scope (the whole deck, only what is missing or
  // out of step, this slide, a range) and the slide list are what the old
  // intro card lacked: it could count the beats but not say which slides were
  // already on disk, and it learned about a slide with builds and no [click]
  // one slide at a time, mid-take. The take, count-in and microphone choices
  // are the old card's, behind one summary line, each with its reason.
  let micHowOpen = false;     // the HOW section, expanded
  let micOnly = null;         // "only missing or changed": a Set of slides, or null
  let micTracks = [];         // the folders beside the deck, from the edit server
  let micProbed = false;      // …once the server answered (or there is none)
  let micPreview = null;      // the microphone check before Start
  let micDecide = new Map();  // an out-of-step slide's choice on this card: 'skip' or 'anyway' (#929)

  /** The slides in scope: slidesWithNotes(), narrowed by the "only…" scope. */
  function micScoped() {
    const list = slidesWithNotes();
    return micOnly ? list.filter((sl) => micOnly.has(sl)) : list;
  }
  /** The slides this recorder walks: the scope, less the out-of-step slides skipped on the card. */
  const micSlides = () => micScoped().filter((sl) => micDecide.get(sl) !== 'skip');
  /** This slide's [click] markers against its build clicks, by the live count: a mismatch, or null. */
  const micMismatch = (sl) => slideClickMatch(instance._sections?.[sl - 1], instance._records?.[sl - 1]);
  /**
   * The out-of-step slides this take would record, decided or not: from the
   * start slide on, or the start slide alone when the take ends there. Each
   * is listed on the card with the two numbers and its three ways on (#929).
   */
  function micOffStep() {
    const startSl = micList[micFrom.s] ?? 0;
    const endsThere = micEndFor(micFrom) != null;
    return micScoped().filter((sl) => (endsThere ? sl === startSl : sl >= startSl))
      .map((sl) => ({ sl, m: micMismatch(sl) })).filter((x) => x.m);
  }
  /** …and those with no choice made yet: while there is one, nothing starts. */
  const micUndecided = () => micOffStep().filter((x) => !micDecide.has(x.sl));
  /**
   * The Out of step block: each slide whose [click] markers do not match its
   * build clicks, with the likely cause, and Fix the notes (the notes card on
   * that slide, write mode only), Skip it (the rest is recorded) or Record
   * anyway (a choice the slide's row keeps saying).
   */
  function offStepBlock() {
    const off = micOffStep();
    if (!off.length) return '';
    const fix = editNotes();
    const btn = (k, sl, label) => `<button type="button" tabindex="-1" data-off-${k}="${sl}">${label}</button>`;
    const rows = off.map(({ sl, m }) => {
      const chose = micDecide.get(sl);
      const cause = clickCause(m);
      const acts = chose
        ? `<span class="rec-off-chose">${chose === 'skip' ? 'skipped' : 'recording anyway'}</span>${btn('undo', sl, 'change')}`
        : `${fix ? btn('fix', sl, 'Fix the notes') : ''}${btn('skip', sl, 'Skip it')}${btn('anyway', sl, 'Record anyway')}`;
      return `<div class="rec-off${chose ? ' decided' : ''}" data-off="${sl}"><span class="rec-off-t">slide ${sl}: ${escapeHtml(clickCounts(m))}`
        + `${cause ? `<span class="rec-off-why"> · likely ${escapeHtml(cause)}</span>` : ''}</span><span class="rec-off-acts">${acts}</span></div>`;
    }).join('');
    const left = off.filter((x) => !micDecide.has(x.sl)).length;
    const why = left
      ? `Recorded as written, ${left === 1 ? 'this slide plays' : 'these slides play'} out of step with ${left === 1 ? 'its' : 'their'} builds, and the video shows ${left === 1 ? 'it' : 'each'} as one fully built still.`
      : '';
    const noFix = fix ? '' : ' Fixing the notes needs write mode: open the deck with <code>decklight &lt;deck&gt;</code>.';
    return `<div class="rec-sect">Out of step</div>
      <div class="rec-offstep" role="group" aria-label="slides whose [click] markers do not match their builds">${rows}</div>
      ${why || noFix ? `<div class="rec-line rec-off-hint">${why}${left ? noFix : ''}</div>` : ''}`;
  }
  function wireOffStep(card) {
    card.querySelectorAll('.rec-offstep button').forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        const { offFix, offSkip, offAnyway, offUndo } = b.dataset;
        if (offFix) { micFixNotes(Number(offFix)); return; }
        if (offSkip) micDecide.set(Number(offSkip), 'skip');
        else if (offAnyway) micDecide.set(Number(offAnyway), 'anyway');
        else if (offUndo) micDecide.delete(Number(offUndo));
        repaintIntro();
      });
    });
  }
  // Fix the notes is a round trip: the recorder closes, the notes card opens
  // on the slide, and the recorder comes back on the same scope and choices
  // when the card closes. A save reloads the deck, so the way back is kept
  // for the tab (and read again below, once the page has loaded).
  const MIC_RESUME_KEY = 'decklight-record-resume:' + location.pathname;
  function micFixNotes(sl) {
    const notes = editNotes();
    if (!notes) return;
    const back = {
      range: recRange, only: micOnly ? [...micOnly] : null, decide: [...micDecide],
      dir: micTarget?.why === 'asked' ? micTarget.dir : null, label: micTarget?.label ?? null, t: Date.now(),
    };
    try { sessionStorage.setItem(MIC_RESUME_KEY, JSON.stringify(back)); } catch { /* no storage: back without a reload only */ }
    closeMicRecorder();
    notes.open(sl);
    notes.onClose(() => micResume(back));
  }
  function micResume(fallback = null) {
    let back = fallback;
    try {
      back = JSON.parse(sessionStorage.getItem(MIC_RESUME_KEY) ?? 'null') ?? fallback;
      sessionStorage.removeItem(MIC_RESUME_KEY);
    } catch { /* no storage */ }
    // half an hour is a fix; anything older is a different sitting
    if (!back || Date.now() - back.t > 30 * 60000 || micEl) return;
    recRange = back.range ?? null;
    openMicRecorder({ dir: back.dir, label: back.label, only: back.only, decide: back.decide });
  }
  // deferred: editmode is built after this module, so it cannot be asked yet
  if (!printMode) {
    setTimeout(() => editReady().then(() => setTimeout(() => {
      let pending = false;
      try { pending = !!sessionStorage.getItem(MIC_RESUME_KEY); } catch { /* no storage */ }
      if (!pending) return;
      const notes = editNotes();
      if (!notes) { try { sessionStorage.removeItem(MIC_RESUME_KEY); } catch { /* no storage */ } return; }
      // the notes card the save reloaded is open again: the recorder waits for it
      if (notes.isOpen()) notes.onClose(() => micResume());
      else micResume();
    }, 0)));
  }
  /** The track already in the folder the take goes into, if any. */
  const micTrack = () => micTarget?.clash ?? null;
  /** Every slide with notes, whatever the range says. */
  function micSpeaking() {
    const out = [];
    for (let sl = 1; sl <= instance.state.totalSlides; sl++) if (notesText(sl)) out.push(sl);
    return out;
  }
  /**
   * What that track is missing or has out of step: a slide with notes and no
   * whole-slide file there, or one whose notes or [click] split moved since it
   * was recorded (the server's drift, #850). Null with no track to compare.
   */
  function micStaleSet() {
    const t = micTrack();
    if (!t) return null;
    const have = new Set(t.slides ?? []);
    const moved = new Set((t.drift ?? []).map((d) => d.slide));
    return new Set(micSpeaking().filter((sl) => !have.has(sl) || moved.has(sl)));
  }
  /** The scope the card is in, read off the range and the set. */
  function micScope() {
    if (micOnly) return 'stale';
    if (!recRange) return 'all';
    return recRange === String(instance.state.slide) ? 'this' : 'range';
  }
  /**
   * The list and the plans again, after the scope or the folder changed. The
   * start point follows its slide when the slide is still listed; otherwise
   * it is the first slide that speaks (at the beat `--beats` named).
   */
  function micRelist() {
    const was = micList[micFrom.s];
    micList = micSlides();
    micPlans = micList.map((sl) => recordPlan(notesSegs(sl), buildSteps(sl), notesDisplaySegs(sl)));
    const speaks = Math.max(0, micPlans.findIndex((p) => p.length));
    const k = micList.indexOf(was);
    if (k < 0) {
      micFrom = { s: speaks, i: recBeats ? recBeats.from - 1 : 0 };
      micTo = recBeats ? recBeats.to : null;
    } else {
      if (k !== micFrom.s) micTo = null;
      micFrom = { s: k, i: Math.min(micFrom.i, Math.max(0, (micPlans[k]?.length ?? 1) - 1)) };
    }
    // a beat's redo on the done card: the card opens on that beat alone
    if (micRedo) {
      const r = micList.indexOf(micRedo.sl);
      const of = micPlans[r]?.length ?? 0;
      if (r >= 0 && micRedo.i < of) {
        micFrom = { s: r, i: micRedo.i };
        micTo = micRedo.i + 1 >= of ? null : micRedo.i + 1;
      }
      micRedo = null;
    }
  }
  /** What the plan card is rendered from, whichever change asked for it. */
  function micIntroData(extra = {}) {
    const beats = micPlans.reduce((n, p) => n + p.length, 0);
    return {
      slides: micList.length, beats, range: recRange, target: micTarget,
      warn: micProbed && editBase() == null ? noServerReason() : null,
      ...extra,
    };
  }
  /** The scope chips: whole deck · only missing or changed · this slide · slides… */
  function scopeChips() {
    const here = instance.state.slide;
    const kind = micScope();
    const stale = micStaleSet();
    const all = micSpeaking().length;
    const chips = [['all', 'Whole deck']];
    if (stale && stale.size && stale.size < all) chips.push(['stale', `Only missing or changed · ${stale.size}`]);
    if (notesText(here)) chips.push(['this', `This slide · ${here}`]);
    if (rangePicker) chips.push(['range', kind === 'range' ? rangeLabel(recRange) : 'Slides…']);
    return `<div class="rec-chips" role="group" aria-label="what to record">${chips.map(([k, label]) =>
      `<button type="button" tabindex="-1" data-scope="${k}" aria-pressed="${k === kind}" class="rec-chip${k === kind ? ' on' : ''}">${escapeHtml(label)}</button>`).join('')}</div>`;
  }
  function wireScope(card) {
    card.querySelectorAll('[data-scope]').forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        const k = b.dataset.scope;
        if (k === 'range') {
          rangePicker?.open({
            title: 'record which slides?',
            total: instance.state.totalSlides, slide: instance.state.slide, chapters: chapters(),
            current: recRange,
            onPick: (slides) => { recRange = slides; micOnly = null; if (micEl && micView === 'intro') repaintIntro(); },
          });
          return;
        }
        recRange = k === 'this' ? String(instance.state.slide) : null;
        micOnly = k === 'stale' ? micStaleSet() : null;
        repaintIntro();
      });
    });
  }
  /** The card again from the current state: after a scope, a row, a ← → or the server's answer. */
  function repaintIntro() {
    micRelist();
    renderMicCard('intro', micIntroData());
  }
  /**
   * Every slide, one row each: its title, its beats, and what the folder
   * holds for it — recorded, missing, the notes or the [click] split moved
   * since, or builds with no [click] to pace them, which used to be said one
   * slide at a time once the take was running. A slide without notes is
   * listed, dimmed, so the numbering matches the deck. Clicking a row starts
   * the take there.
   */
  function slideRows() {
    const t = micTrack();
    const have = new Set(t?.slides ?? []);
    const drift = new Map((t?.drift ?? []).map((d) => [d.slide, d]));
    const startSl = micList[micFrom.s];
    const listed = new Set(micList);
    const endAt = micEndFor(micFrom);
    const ofStart = micPlans[micFrom.s]?.length ?? 0;
    const pill = micFrom.i > 0 || endAt != null
      ? `start here · beat${(endAt ?? ofStart) > micFrom.i + 1 ? `s ${micFrom.i + 1}–${endAt ?? ofStart}` : ` ${micFrom.i + 1}`}`
      : 'start here';
    let rows = '';
    for (let sl = 1; sl <= instance.state.totalSlides; sl++) {
      const sec = instance._sections?.[sl - 1];
      const title = sec ? slideTitle(sec, sl - 1, slideBody(sec)) : `slide ${sl}`;
      const notes = !!notesText(sl);
      const plan = notes ? recordPlan(notesSegs(sl), buildSteps(sl), notesDisplaySegs(sl)) : [];
      const builds = buildSteps(sl);
      let status = 'not recorded', tone = '';
      const off = notes ? micMismatch(sl) : null;
      if (!notes) [status, tone] = ['no notes · skipped', 'dim'];
      else if (off && micDecide.get(sl) === 'skip') [status, tone] = ['skipped · out of step', 'dim'];
      else if (off && micDecide.get(sl) === 'anyway') [status, tone] = [`recording anyway · ${clickCountsShort(off)}`, 'warn'];
      else if (off) [status, tone] = [`out of step · ${clickCountsShort(off)}`, 'warn'];
      else if (drift.has(sl)) [status, tone] = [drift.get(sl).why === 'clicks' ? '[click] moved since recorded' : 'notes changed since recorded', 'warn'];
      else if (plan.length === 1 && builds > 0) [status, tone] = [`${builds} build${builds === 1 ? '' : 's'}, no [click] in the notes`, 'warn'];
      else if (have.has(sl)) [status, tone] = ['recorded', 'ok'];
      const can = notes && listed.has(sl);
      const isStart = sl === startSl;
      rows += `<button type="button" tabindex="-1" data-slide="${sl}" class="rec-slide${isStart ? ' on' : ''}${can ? '' : ' off'}"${can ? '' : ' disabled'}>`
        + `<span class="rec-slide-n">${sl}</span><span class="rec-slide-t">${escapeHtml(title)}</span>`
        + `<span class="rec-slide-b">${notes ? `${plan.length} beat${plan.length === 1 ? '' : 's'}` : ''}</span>`
        + `<span class="rec-slide-s${tone ? ` ${tone}` : ''}"${off ? ` title="${escapeHtml(clickCounts(off))}"` : ''}>${escapeHtml(status)}</span>`
        + `${isStart ? `<span class="rec-pill">${pill}</span>` : ''}</button>`;
    }
    return `<div class="rec-slides" role="group" aria-label="slides">${rows}</div>`;
  }
  function wireSlides(card) {
    card.querySelectorAll('.rec-slide[data-slide]').forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        const k = micList.indexOf(Number(b.dataset.slide));
        if (k < 0) return;
        micFrom = { s: k, i: 0 };
        micTo = null;
        renderMicCard('intro', micIntroData());
      });
    });
  }
  /** `2 slides · 4 beats · about 1 min of reading`, from the start point on. */
  function micEstimate() {
    const plans = micPlans.slice(micFrom.s);
    const beats = plans.reduce((n, p) => n + p.length, 0) - micFrom.i;
    const words = plans.flatMap((p, s) => (s === 0 ? p.slice(micFrom.i) : p))
      .reduce((n, b) => n + b.text.split(/\s+/).filter(Boolean).length, 0);
    const mins = Math.max(1, Math.round(words / 140));
    const slides = plans.filter((p) => p.length).length;
    return `${slides} slide${slides === 1 ? '' : 's'} · ${beats} beat${beats === 1 ? '' : 's'} · about ${mins} min of reading`;
  }
  /** The HOW section: one line that says the choices, and the choices behind it. */
  function howRow() {
    return `<button type="button" tabindex="-1" class="rec-how" aria-expanded="${micHowOpen}">`
      + `<span class="rec-chev${micHowOpen ? ' open' : ''}" aria-hidden="true">›</span>`
      + `<span class="rec-how-sum">${howSummary()}</span><span class="rec-how-act">${micHowOpen ? 'done' : 'change'}</span></button>`
      + (micHowOpen ? micOptsRow() : '');
  }
  function howSummary() {
    const { noise, rate, countIn: secs, takes } = micPrefs();
    return `${takes === 'beat' ? 'One take per beat' : 'One take per slide'} · ${secs ? `${secs} s count-in` : 'no count-in'}`
      + ` · noise suppression ${noise ? 'on' : 'off'} · ${rate / 1000} kHz`;
  }
  function wireHow(card) {
    const b = card.querySelector('.rec-how');
    if (!b) return;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => { micHowOpen = !micHowOpen; renderMicCard('intro', micIntroData()); });
  }
  /** The microphone's choices and the count-in, remembered for every deck, and the take, for this visit; each with its reason. */
  function micOptsRow() {
    const { noise, rate, countIn: secs, takes } = micPrefs();
    const seg = (name, value, label, on) => `<button type="button" tabindex="-1" data-${name}="${value}"`
      + ` aria-pressed="${on}" class="${on ? 'on' : ''}">${label}</button>`;
    return `<div class="rec-opts">
        <div class="rec-opt-k">Take</div>
        <div><span class="rec-seg" role="group" aria-label="one take per slide or per beat">${
  seg('takes', 'slide', 'per slide', takes === 'slide')}${seg('takes', 'beat', 'per beat', takes === 'beat')}</span>
          <div class="rec-opt-why rec-takes-says">${takesSays(takes)}</div></div>
        <div class="rec-opt-k">Count-in</div>
        <div><span class="rec-seg" role="group" aria-label="count-in before each take">${
  [...new Set([...COUNT_INS, secs])].map((c) => seg('count', c, c ? `${c} s` : 'off', c === secs)).join('')}</span>
          <div class="rec-opt-why rec-count-says">${countSays(secs)}</div></div>
        <div class="rec-opt-k">Noise suppression</div>
        <div><span class="rec-seg" role="group" aria-label="noise suppression">${
  seg('noise', 'on', 'on', noise)}${seg('noise', 'off', 'off', !noise)}</span>
          <div class="rec-opt-why rec-noise-says">${noiseSays(noise)}</div></div>
        <div class="rec-opt-k">Quality</div>
        <div><span class="rec-seg" role="group" aria-label="sample rate">${
  MIC_RATES.map((r) => seg('rate', r, `${r / 1000} kHz`, r === rate)).join('')}</span>
          <div class="rec-opt-why rec-rate-says">${rateSays(rate)}</div></div>
      </div>`;
  }
  /** What a take is, per slide or per beat, and what the keys do during one. */
  function takesSays(takes) {
    return takes === 'beat'
      ? 'Each beat is its own take, counted in and retaken on its own: <kbd>→</kbd> ends it and reveals the next build. <kbd>⌫</kbd> retakes the beat, twice quickly the one before it, <kbd>⇧</kbd><kbd>⌫</kbd> the whole slide, <kbd>←</kbd> goes back.'
      : 'Read the slide straight through: <kbd>→</kbd> at each [click] reveals the next build and cuts the file there while the recording runs on. <kbd>⌫</kbd> retakes only the beat you are reading, twice quickly the one before it, <kbd>⇧</kbd><kbd>⌫</kbd> the whole slide, <kbd>←</kbd> goes back a slide.';
  }
  /** What the count-in does: `Every take starts after a 3, 2, 1, and …`. */
  function countSays(n) {
    return n
      ? `Every take starts after a ${[...Array(n)].map((_, k) => n - k).join(', ')}, and nothing is captured while it counts, so the key you pressed is never in the take.`
      : 'A take starts on the key, so the keystroke may be heard at its head.';
  }
  const noiseSays = (noise) => (noise
    ? 'The browser cleans up the room. Off sounds truer with a good microphone somewhere quiet.'
    : 'The room as your microphone hears it: best with a good microphone somewhere quiet.');
  const rateSays = (rate) => (rate === 48000
    ? 'About 5.8 MB a minute, everything above 12 kHz kept. Pick it only if you will master the audio elsewhere.'
    : 'About 2.8 MB a minute, everything above 12 kHz left out: what every synthesized voice and the lip-sync use.');
  function wireMicOpts(card) {
    card.querySelectorAll('.rec-opts .rec-seg button').forEach((b) => {
      // never takes focus: Enter on the card starts the recording, and a
      // focused button would take that Enter as a click as well
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        const p = micPrefs();
        if (b.dataset.noise) p.noise = b.dataset.noise === 'on';
        if (b.dataset.rate) p.rate = Number(b.dataset.rate);
        // a click is newer than the URL's ?countdown or ?takes, so it wins from here on
        if (b.dataset.count) { p.countIn = Number(b.dataset.count); countInAsked = null; }
        if (b.dataset.takes) { p.takes = takesThisVisit = b.dataset.takes; takesAsked = null; }
        // only a count-in click stores a count-in, so a ?countdown visit
        // stays one; the take is never stored (see TAKES), and a `takes` an
        // older recorder wrote is dropped here
        const stored = readJson(MIC_PREFS, {});
        writeJson(MIC_PREFS, {
          noise: p.noise, rate: p.rate, device: p.device, face: stored.face === true, camera: p.camera,
          countIn: b.dataset.count ? p.countIn : stored.countIn,
        });
        card.querySelectorAll('.rec-opts .rec-seg button').forEach((o) => {
          const on = o.dataset.noise ? (o.dataset.noise === 'on') === p.noise
            : o.dataset.takes ? o.dataset.takes === p.takes
              : o.dataset.count ? Number(o.dataset.count) === p.countIn : Number(o.dataset.rate) === p.rate;
          o.classList.toggle('on', on);
          o.setAttribute('aria-pressed', String(on));
        });
        const say = (sel, html) => { const el = card.querySelector(sel); if (el) el.innerHTML = html; };
        say('.rec-takes-says', takesSays(p.takes));
        say('.rec-count-says', countSays(p.countIn));
        say('.rec-noise-says', noiseSays(p.noise));
        say('.rec-rate-says', rateSays(p.rate));
        say('.rec-how-sum', howSummary());
      });
    });
  }

  // ── the microphone check ─────────────────────────────────────────────────
  // The level meter used to be the first thing a take showed, which is one
  // slide too late to learn that the microphone is muted. The card opens the
  // microphone as soon as it is up, shows the level while you decide, and
  // lets you pick another input; the take then opens the same one.
  function micShortWhy(e) {
    const n = e?.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') return 'the microphone is blocked for this page: allow it (the 🎤 in the address bar) and open the card again';
    if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'no microphone was found: plug one in and open the card again';
    if (n === 'NotReadableError') return 'the microphone is busy in another app';
    return `the microphone could not be opened (${escapeHtml(String(e?.message || n || e))})`;
  }
  async function micPreviewStart() {
    if (micPreview || micUnavailable()) return;
    const p = micPreview = { stream: null, ctx: null, node: null, timer: null, peak: 0, devices: [], why: null };
    try {
      const { noise, device } = micPrefs();
      p.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: noise, ...micDeviceConstraint(device) } });
      if (micPreview !== p) { p.stream.getTracks().forEach((t) => t.stop()); return; }
      const Ctx = window.AudioContext ?? window.webkitAudioContext;
      p.ctx = new Ctx();
      const src = p.ctx.createMediaStreamSource(p.stream);
      p.node = p.ctx.createScriptProcessor(2048, 1, 1);
      p.node.onaudioprocess = (e) => {
        const buf = e.inputBuffer.getChannelData(0);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) { const a = Math.abs(buf[i]); if (a > peak) peak = a; }
        p.peak = Math.max(p.peak, peak);
      };
      const mute = p.ctx.createGain();   // pulled, never heard: see openMic
      mute.gain.value = 0;
      src.connect(p.node);
      p.node.connect(mute);
      mute.connect(p.ctx.destination);
      if (p.ctx.state === 'suspended') await p.ctx.resume();
      // labels are only given once a microphone was allowed, which it just was
      try { p.devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { /* no list */ }
      p.timer = setInterval(() => {
        const fill = micEl?.querySelector('.rec-check .rec-level-fill');
        if (fill) {
          fill.style.width = `${Math.min(100, Math.round(p.peak * 140))}%`;
          fill.parentElement.classList.toggle('hot', p.peak > 0.95);
        }
        p.peak *= 0.7;
      }, 100);
    } catch (e) {
      if (micPreview !== p) return;
      p.why = micShortWhy(e);
    }
    const row = micEl?.querySelector('.rec-check-row');
    if (row && micView === 'intro') { row.outerHTML = micCheckRow(); wireDevice(micEl.querySelector('.narr-card')); }
  }
  function micPreviewStop() {
    const p = micPreview;
    if (!p) return;
    micPreview = null;
    clearInterval(p.timer);
    try { p.node?.disconnect(); } catch { /* already gone */ }
    if (p.node) p.node.onaudioprocess = null;
    p.stream?.getTracks().forEach((t) => t.stop());
    p.ctx?.close?.();
  }
  function micCheckRow() {
    const p = micPreview;
    if (p?.why) return `<div class="rec-line rec-check-row"><span class="rec-check-why">${p.why}</span></div>`;
    const devices = p?.devices ?? [];
    const chosen = micPrefs().device;
    const name = devices.length > 1
      ? `<select class="rec-device" aria-label="microphone">${devices.map((d) =>
        `<option value="${escapeHtml(d.deviceId)}"${d.deviceId === chosen ? ' selected' : ''}>${escapeHtml(d.label || 'microphone')}</option>`).join('')}</select>`
      : `<span class="rec-device-name">${escapeHtml(devices[0]?.label || (p?.stream ? 'microphone' : 'opening the microphone…'))}</span>`;
    return `<div class="rec-line rec-check-row">${name}<div class="rec-level rec-check"><div class="rec-level-fill"></div></div>`
      + '<span class="rec-check-hint">say a word · the bar should move</span></div>';
  }
  function wireDevice(card) {
    const sel = card?.querySelector('.rec-device');
    if (!sel) return;
    sel.addEventListener('keydown', (e) => e.stopPropagation());   // ↑ ↓ pick, not the start point
    sel.addEventListener('change', () => {
      const stored = readJson(MIC_PREFS, {});
      writeJson(MIC_PREFS, { ...stored, device: sel.value });
      micPreviewStop();
      micPreviewStart();
    });
  }

  // ── the camera: your face, filmed with every beat ─────────────────────────
  // Offered only where there is one to film with: the device list names a
  // camera before it is allowed, so the row shows without asking for it, and
  // the camera opens only once the row is turned on. Then its mirrored
  // preview sits on the card, from the plan to the last take, so you see how
  // you are framed before you start and while you read.
  const camAvailable = () => micCamHas && !cameraUnavailable(window);
  async function camProbe() {
    micCamHas = await hasCamera(window);
    if (micCamHas && micEl && micView === 'intro') repaintCamRow();
  }
  async function camOpen() {
    if (micCam?.stream) return true;
    micCam ??= createFaceCam({ debugLog });
    try {
      await micCam.open(micPrefs().camera);
      micCamWhy = null;
    } catch (e) {
      micCam = null;
      micCamWhy = cameraRefusal(e);
      debugLog('narr', `camera: ${micCamWhy}`);
      return false;
    }
    if (!micCamView) {
      micCamView = document.createElement('video');
      micCamView.className = 'rec-cam-view';
      micCamView.muted = true;
      micCamView.playsInline = true;
      micCamView.autoplay = true;
    }
    micCamView.srcObject = micCam.stream;
    micCamView.play?.()?.catch?.(() => { /* muted: it plays */ });
    return true;
  }
  function camClose() {
    micCam?.close();
    micCam = null;
    if (micCamView) { micCamView.srcObject = null; micCamView.remove(); }
  }
  function recorderZoom() {
    const zoom = micFaceZoom ?? micTarget?.clash?.faceZoom;
    return validFaceZoom(zoom) ? zoom : 1;
  }
  /** The preview, into the card that is up: the element is kept, so the picture never restarts. */
  function mountCamView(card) {
    const slot = card?.querySelector('.rec-cam-slot');
    if (slot && micCamView && micCam?.stream) {
      const mini = slot.classList.contains('rec-cam-mini');
      character.keyVideo(micCamView, mini ? null : micFaceKey ?? micTarget?.clash?.faceKey, mini ? null : {
        faceCrop: micFaceCrop ?? micTarget?.clash?.faceCrop, faceSpill: micFaceSpill ?? micTarget?.clash?.faceSpill,
      });
      const zoom = mini ? 1 : recorderZoom();
      micCamView.style.transform = 'scale(' + (-zoom) + ', ' + zoom + ')';
      micCamView.style.transformOrigin = zoom < 1 ? 'center bottom' : '50% 40%';
      slot.appendChild(micCamView);
    }
  }
  function camRow() {
    if (!camAvailable()) return '';
    const { face } = micPrefs();
    const seg = (v, label, on) => `<button type="button" tabindex="-1" data-face="${v}" aria-pressed="${on}" class="${on ? 'on' : ''}">${label}</button>`;
    const says = micCamWhy
      ? `<span class="rec-check-why">${escapeHtml(micCamWhy)}: your voice is recorded without it</span>`
      : face
        ? 'The words will appear under the camera. Place this window at the top of the screen with your camera so you can read while looking toward the lens.'
        : 'Record with your camera too, while you read: you are on screen with your voice, in the deck and in its exported video.';
    return `<div class="rec-cam-row"><div class="rec-line"><span class="rec-seg" role="group" aria-label="record with my camera">${
      seg('on', 'Film my face', face)}${seg('off', 'Voice only', !face)}</span></div>
      ${face && editBase() != null ? `<label class="rec-line">Behind me <select class="rec-screen" ${micCam?.stream ? '' : 'disabled'}>
        <option value="off">A room</option><option value="auto" ${(micFaceKey ?? micTarget?.clash?.faceKey ?? 'off') !== 'off' ? 'selected' : ''}>A green or blue screen</option>
      </select></label><span class="rec-screen-why rec-warn" role="status"></span>
      <label class="rec-line"><input type="checkbox" class="rec-face-spill" ${(micFaceSpill ?? micTarget?.clash?.faceSpill) !== false ? 'checked' : ''}>Suppress colour spill</label>
      <div class="rec-crop"></div>
      <label class="rec-line">Size in the corner <input class="rec-face-zoom" type="number" min="0.5" max="4" step="0.25" value="${recorderZoom()}">×</label>` : ''}
      <div class="rec-cam-slot"></div>
      <div class="rec-opt-why rec-cam-says">${says}</div></div>`;
  }
  function repaintCamRow() {
    const card = micEl?.querySelector('.narr-card');
    const row = card?.querySelector('.rec-cam-row');
    if (row) row.outerHTML = camRow();
    else if (micView === 'intro') { repaintIntro(); return; }
    wireCamera(card);
  }
  function wireCamera(card) {
    const screen = card?.querySelector('.rec-screen');
    const cropSlot = card?.querySelector('.rec-crop');
    if (cropSlot && !cropSlot.firstChild) cropControls(cropSlot, micFaceCrop ?? micTarget?.clash?.faceCrop, (crop) => {
      micFaceCrop = crop;
      mountCamView(card);
    });
    card?.querySelector('.rec-face-spill')?.addEventListener('change', (event) => {
      micFaceSpill = event.target.checked;
      mountCamView(card);
    });
    const samplePreview = () => {
      if (!screen?.isConnected || screen.value !== 'auto') return;
      const why = card.querySelector('.rec-screen-why');
      if (!micCamView?.videoWidth) {
        why.textContent = 'Waiting for the camera preview…';
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = SAMPLE_WIDTH;
      canvas.height = SAMPLE_HEIGHT;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(micCamView, 0, 0, canvas.width, canvas.height);
      const key = sampleFaceKey(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height,
        micFaceCrop ?? micTarget?.clash?.faceCrop);
      if (key) micFaceKey = key;
      else screen.value = (micFaceKey ?? micTarget?.clash?.faceKey ?? 'off') === 'off' ? 'off' : 'auto';
      why.textContent = key ? '' : NO_SCREEN;
      mountCamView(card);
    };
    screen?.addEventListener('change', () => {
      if (screen.value === 'auto') {
        samplePreview();
        if (micCamView && !micCamView.videoWidth) micCamView.addEventListener('loadeddata', samplePreview, { once: true });
      } else {
        micFaceKey = 'off';
        card.querySelector('.rec-screen-why').textContent = '';
        mountCamView(card);
      }
    });
    card?.querySelector('.rec-face-zoom')?.addEventListener('input', (event) => {
      const zoom = event.target.valueAsNumber;
      if (validFaceZoom(zoom)) { micFaceZoom = zoom; mountCamView(card); }
    });
    card?.querySelectorAll('.rec-cam-row [data-face]').forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', async () => {
        const on = b.dataset.face === 'on';
        cameraAsked = null;   // a click is newer than ?camera
        writeJson(MIC_PREFS, { ...readJson(MIC_PREFS, {}), face: on });
        micCamWhy = null;
        if (on) await camOpen(); else camClose();
        if (micEl && micView === 'intro') repaintCamRow();
      });
    });
    mountCamView(card);
  }

  function renderMicCard(view, data = {}) {
    micView = view;
    micEl?.classList.toggle('rec-eye-line', view === 'capture' && !!micCam?.stream);
    micInPlace(view !== 'intro' && view !== 'done');
    micBeat = view === 'capture' ? { slide: data.sl, beat: data.i + 1, of: data.of } : null;
    micChanged();
    const card = micEl?.querySelector('.narr-card');
    if (!card) return;
    if (view === 'intro') {
      const { beats, why } = data;
      if (why) {
        card.innerHTML = `${recTop(micHead, 'mine', 0)}
          <div class="rec-line">${why}</div>
          <div class="rec-hint">Esc to close</div>`;
        return;
      }
      const { range } = data;
      const bad = beats === 0 ? null : fromProblem();
      const warn = bad ?? data.warn;
      const undecided = micUndecided().length;
      const canStart = beats > 0 && !bad && !undecided;
      const startSl = micList[micFrom.s];
      const startLabel = `Start at slide ${startSl}${micFrom.i > 0 ? ` · beat ${micFrom.i + 1}` : ''}`;
      card.innerHTML = `${recTop(micHead, 'mine', 0)}
        <p class="rec-lede">You read your notes aloud while the deck shows them to you, one beat at a time.
          Where the notes say <span class="rec-click">[click]</span>, press <kbd>→</kbd>: the next build appears and the
          audio is cut there, so afterwards the deck turns its own pages in time with your voice.</p>
        <div class="rec-sect">What to record</div>
        ${micWorkspace ? '' : scopeChips()}
        <div class="rec-line rec-estimate">${beats === 0
    ? `Nothing to record${range ? ` in ${rangeLabel(range)}` : ''} — no slide there has notes to read.`
    : micEstimate() + (range ? ` <strong>(${escapeHtml(rangeLabel(range))} only — everything else is left alone)</strong>` : '')}</div>
        ${offStepBlock()}
        ${slideRows()}
        ${beats > 0 && !bad ? fromRow() : ''}
        <div class="rec-line rec-slides-hint">Click a slide to start there: the slides before it keep their recording. Slides without notes are skipped.</div>
        <div class="rec-sect">How</div>
        ${howRow()}
        ${data.target ? `<div class="rec-sect">Where</div>${folderRow(data.target)}` : ''}
        <div class="rec-sect">Microphone</div>
        ${micCheckRow()}
        ${camAvailable() ? `<div class="rec-sect">My face</div>${camRow()}` : ''}
        ${beats === 0 ? '' : phoneRow()}
        ${warn ? `<div class="rec-line rec-warn">${warn}</div>` : ''}
        <div class="rec-foot">${canStart ? `<button type="button" class="narr-row narr-sel rec-start">${escapeHtml(startLabel)} <span aria-hidden="true">→</span></button>` : ''}
          <span class="rec-hint">${canStart ? 'Enter starts · Esc closes'
    : undecided ? `decide the ${undecided === 1 ? 'slide' : `${undecided} slides`} out of step above to start · Esc closes` : 'Esc to close'}</span></div>`;
      wireFolderRow(card, (t) => {
        // the folder typed is the folder listed: its slides, its drift
        micTarget = { ...t, clash: micTracks.find((x) => x.dir === t.dir) ?? null, why: 'asked' };
        micFaceCrop = micFaceSpill = micFaceKey = micFaceZoom = undefined;
        if (card.querySelector('.rec-cam-row')) repaintCamRow();
        const rows = card.querySelector('.rec-slides');
        if (rows) { rows.outerHTML = slideRows(); wireSlides(card); }
      });
      wireScope(card);
      wireOffStep(card);
      wireSlides(card);
      wireHow(card);
      wireMicOpts(card);
      wireFromRow(card);
      wireDevice(card);
      wireCamera(card);
      card.querySelector('.rec-start')?.addEventListener('click', () => startMicRecording());
      // the row the take starts on, in view: a scope change can move it off the list's window
      card.querySelector('.rec-slide.on')?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    if (view === 'capture') {
      const { sl, nth, slides, beat, i, of, note, ahead = [], past = [], cuts = [], bySlide, offStep = null } = data;
      const first = data.first ?? 0;
      micCanEdit = !!data.canEdit;
      // The card is a teleprompter: the words to read are the largest thing on
      // it. Around them, in order: a strip with REC and the take's clock (the
      // count-in in their place before a take), where you are, and the level,
      // so a muted microphone shows beside the words rather than under them;
      // a bar across the slides of this take; the beats already read, ticked
      // off above with the moment → cut them; the beats still to come below
      // with the [click] where → will cut; and the keys, whose wording does
      // not change mid-take.
      const sec = instance._sections?.[sl - 1];
      const title = sec ? slideTitle(sec, sl - 1, slideBody(sec)) : '';
      const divider = (text, cls = '') => `<div class="rec-cut${cls}"><span></span><span>${text}</span><span></span></div>`;
      const pastHtml = past.map((b, k) => `<div class="rec-past"><span class="rec-tick" aria-hidden="true">✓</span> <span>${escapeHtml(b.text)}</span></div>`
        + divider(`[click]${bySlide && cuts[first + k] != null ? ` · you pressed → at ${clockText(cuts[first + k])}` : ''}`)).join('');
      const nextCut = ahead.length
        ? divider(bySlide ? '[click] · press <kbd>→</kbd> here, keep talking' : '[click] · <kbd>→</kbd> ends this beat, the next is counted in', ' rec-cut-next')
        : '';
      const segs = [...Array(slides)].map((_, k) => `<span class="${k < nth - 1 ? 'done' : k === nth - 1 ? 'now' : ''}"></span>`).join('');
      const keysRec = [
        `<span><kbd>→</kbd> ${ahead.length ? (bySlide ? 'next build' : 'next beat') : (micWorkspace ? 'review take' : bySlide ? 'end the slide' : 'end the beat')}</span>`,
        `<span><kbd>⌫</kbd> redo this beat${i > first ? ' · twice: the one before' : ''}</span>`,
        ahead.length || past.length ? '<span><kbd>⇧</kbd><kbd>⌫</kbd> redo the whole slide</span>' : '',
        `<span><kbd>←</kbd> ${!bySlide && i > first ? `back to beat ${first + 1}` : nth > 1 ? 'previous slide' : 'start over'}</span>`,
        micCanEdit ? '<span><kbd>E</kbd> edit the words</span>' : '',
        '<span><kbd>Esc</kbd> finish · slides already done are kept</span>',
        runtime.remoteQr ? '<span class="rec-keys-dim">phone: next · retake</span>' : '',
      ].filter(Boolean).join('');
      const keysCount = [
        '<span class="rec-keys-dim">breathe in · the key you pressed is not in the take</span>',
        `<span><kbd>←</kbd> ${nth > 1 ? 'previous slide' : 'start over'}</span>`,
        '<span><kbd>Esc</kbd> finish · slides already done are kept</span>',
      ].join('');
      card.innerHTML = `<div class="rec-strip">
          <div class="rec-status"></div>
          <div class="rec-where">slide ${sl} · beat ${i + 1} of ${of}${offStep
  ? `<span class="rec-where-off" title="recorded anyway: the take plays out of step with the builds"> · out of step: ${escapeHtml(offStep)}</span>` : ''}</div>
          ${micCam?.stream && !micDocked() ? '<div class="rec-cam-slot rec-cam-mini" title="you, as the camera films you"></div>' : ''}
          <div class="rec-meter"><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="1.5" width="5" height="8" rx="2.5" stroke="currentColor" stroke-width="1.4" fill="none"></rect><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5M5.5 14.5h5" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round"></path></svg>${micBar(0)}</div>
        </div>
        <div class="rec-progress" role="img" aria-label="slide ${nth} of ${slides} in this take">${segs}</div>
        <div class="rec-title">${sl}${title ? ` · ${escapeHtml(title)}` : ''}</div>
        <div class="rec-script">${pastHtml}<div class="rec-read">${escapeHtml(beat.text)}</div>${nextCut}${
  ahead.length ? `<div class="rec-ahead">${ahead.map((b) => `<p>${escapeHtml(b.text)}</p>`).join('')}</div>` : ''}</div>
        ${note ? `<div class="rec-line rec-note">${note}</div>` : ''}
        <div class="rec-keys rec-keys-rec">${keysRec}</div>
        <div class="rec-keys rec-keys-count">${keysCount}</div>`;
      if (micWorkspace) {
        const acts = document.createElement('div');
        acts.className = 'nw-review rec-acts';
        const next = workspaceButton(ahead.length ? 'Next beat' : 'Review take', () => endTake('next'));
        next.className = 'nw-primary';
        acts.append(next, workspaceButton('Redo beat', () => endTake('beat-again')),
          ...(ahead.length || past.length ? [workspaceButton('Redo slide', () => endBeat('retake'))] : []),
          Object.assign(document.createElement('span'), { className: 'nw-gap' }), workspaceButton('Stop', () => closeMicRecorder()));
        card.append(acts);
      }
      card.dataset.phase = micPhase ?? '';
      // docked beside the slide, the camera shows where the presenter will be: on the slide
      micEl.querySelector(':scope > .rec-cam-stage')?.remove();
      if (micDocked() && micCam?.stream) {
        micEl.append(Object.assign(document.createElement('div'), { className: 'rec-cam-slot rec-cam-stage', title: 'you, as the camera films you' }));
        mountCamView(micEl);
      } else
      mountCamView(card);
      card.querySelector('.rec-read')?.scrollIntoView?.({ block: 'nearest' });
      return;
    }
    if (view === 'edit') {
      const { sl, i, of, text, why } = data;
      card.innerHTML = `<div class="narr-head">edit the words · slide ${sl} · beat ${i + 1} of ${of}</div>
        <div class="rec-line rec-where">saved to the deck's notes, then this beat is recorded again</div>
        <textarea class="narr-input rec-edit" rows="5" spellcheck="true" aria-label="the words of this beat"></textarea>
        ${why ? `<div class="rec-line rec-warn">${escapeHtml(why)}</div>` : ''}
        <div class="rec-hint"><kbd>Enter</kbd> save and record it again · <kbd>⇧</kbd><kbd>Enter</kbd> new line · <kbd>Esc</kbd> back, unchanged</div>`;
      const ta = card.querySelector('.rec-edit');
      ta.value = text;
      ta.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        // the box owns its keys: the deck's never see them (engine's typing
        // guard), and the recorder's own are these two
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); micEdit?.(ta.value); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); micEdit?.(null); }
      });
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      return;
    }
    if (view === 'saving') {
      card.innerHTML = `<div class="narr-head">saving slide ${data.sl}…</div>
        <div class="rec-line">${data.files} file${data.files === 1 ? '' : 's'}</div>`;
      return;
    }
    // Done is a review, not a receipt: each slide just recorded, with its
    // length, what happened to it, a play button to hear it back and a redo
    // that reopens the plan card on that slide; then the one thing worth
    // doing next, pointing the deck at the folder; and, for a deck edited by
    // hand, the line to add, behind a disclosure rather than in the way.
    const { slides, files, dir, segmented, stopped, rows = [], secs = 0, left = 0, faces = 0, faceWhy = null } = data;
    const where = dir
      ? `saved next to the deck in <code>${escapeHtml(dir)}/</code>`
      : `saved to your downloads — ${noServerReason()}`;
    const cfg = `narration: { files: '${escapeHtml(dir ?? 'voices/me')}', ext: 'wav'${segmented ? ', segments: true' : ''} }`;
    const takeRows = rows.map((r) => {
      const sec = instance._sections?.[r.sl - 1];
      const title = sec ? slideTitle(sec, r.sl - 1, slideBody(sec)) : '';
      const note = r.note ? `<span class="rec-take-note warn">${escapeHtml(r.note)}</span>`
        : r.again ? '<span class="rec-take-note">recorded again · the last take kept</span>' : '<span class="rec-take-note"></span>';
      const beats = r.beats.length
        ? `<button type="button" class="rec-beats-toggle" data-beats="${r.sl}" aria-expanded="false">${r.beats.length} beats <span class="rec-chev" aria-hidden="true">›</span></button> `
        : '';
      // a slide's beats, folded under it: each heard and redone alone
      const beatRows = r.beats.map((b, k) => `<div class="rec-take rec-take-beat" data-beat-of="${r.sl}" hidden>`
        + `<span class="rec-slide-n">${r.sl}.${k + 1}</span> <span class="rec-slide-t">${escapeHtml(clip(b.text, 60))}</span> `
        + `<span class="rec-take-dur">${clockText(b.secs * 1000)}</span> `
        + (dir && b.file != null ? `<button type="button" class="rec-play" data-play="${r.sl}" data-play-beat="${b.file}" aria-label="play slide ${r.sl} beat ${k + 1}">▶</button> ` : '')
        + `<button type="button" class="rec-redo" data-redo="${r.sl}" data-redo-beat="${k}" aria-label="redo slide ${r.sl} beat ${k + 1}">redo</button></div>`).join('');
      return `<div class="rec-take"><span class="rec-slide-n">${r.sl}</span> <span class="rec-slide-t">${escapeHtml(title)}</span> ${note} `
        + (r.face ? '<span class="rec-take-face" title="your face was filmed">📹</span> ' : '')
        + beats
        + `<span class="rec-take-dur">${clockText(r.secs * 1000)}</span> `
        + (dir ? `<button type="button" class="rec-play" data-play="${r.sl}" aria-label="play slide ${r.sl}">▶</button> ` : '')
        + `<button type="button" class="rec-redo" data-redo="${r.sl}">redo</button></div>${beatRows}`;
    }).join('');
    const offer = useTrackRow(dir, 'Use my voice in this deck');
    card.innerHTML = `${recTop(stopped ? 'recording stopped' : 'your recording is saved', 'mine', 2)}
      <div class="rec-line rec-done-sum">${slides} slide${slides === 1 ? '' : 's'} · ${files} file${files === 1 ? '' : 's'}${secs ? ` · ${durationText(secs)}` : ''} · ${where}</div>
      ${faces ? `<div class="rec-line rec-done-face">📹 your camera filmed ${faces} slide${faces === 1 ? '' : 's'}: you are on screen with your voice whenever it plays · V → Who is on screen lets you crop the footage and choose its placement</div>` : ''}
      ${faceWhy ? `<div class="rec-line rec-warn">${escapeHtml(faceWhy)}</div>` : ''}
      ${left ? `<div class="rec-line rec-done-left">stopped early: ${left} slide${left === 1 ? '' : 's'} not reached, left as ${left === 1 ? 'it was' : 'they were'}</div>` : ''}
      ${takeRows ? `<div class="rec-takes">${takeRows}</div>` : ''}
      ${offer ? `<div class="rec-use-box">${offer}<div class="rec-use-why">The deck will play these files and turn its own pages in time with them: one edit to the deck file, which ${UNDO_CHORD} takes back.</div></div>` : ''}
      <div class="rec-done-actions"><button type="button" class="rec-again">Record again from a slide…</button></div>
      <button type="button" class="rec-how rec-cfg-toggle" aria-expanded="false"><span class="rec-chev" aria-hidden="true">›</span><span class="rec-how-sum">Editing the deck by hand instead? The line to add</span></button>
      <div class="rec-line rec-cfg" hidden>Play it back with <code>${cfg}</code>${segmented
        ? ' — <strong>segments</strong> is what makes your voice step the builds.'
        : '.'}</div>
      <div class="rec-hint">${offer ? '<kbd>Enter</kbd> uses it · <kbd>Esc</kbd> closes' : 'Enter or Esc to close'}</div>`;
    wireUseTrack(card, dir, { ext: 'wav', label: data.label, ...(segmented ? { segments: true } : {}) });
    wirePlay(card, dir);
    card.querySelectorAll('[data-redo]').forEach((b) => b.addEventListener('click', () => {
      // the plan card again, on this slide: its own scope, its own start
      // point; a beat's redo, on that beat alone, every other kept
      const sl = Number(b.dataset.redo);
      closeMicRecorder();
      recRange = String(sl);
      micRedo = b.dataset.redoBeat != null ? { sl, i: Number(b.dataset.redoBeat) } : null;
      openMicRecorder();
    }));
    card.querySelectorAll('[data-beats]').forEach((b) => b.addEventListener('click', () => {
      const open = b.getAttribute('aria-expanded') !== 'true';
      b.setAttribute('aria-expanded', String(open));
      b.querySelector('.rec-chev')?.classList.toggle('open', open);
      card.querySelectorAll(`[data-beat-of="${b.dataset.beats}"]`).forEach((row) => { row.hidden = !open; });
    }));
    card.querySelector('.rec-again')?.addEventListener('click', () => { closeMicRecorder(); openMicRecorder(); });
    const toggle = card.querySelector('.rec-cfg-toggle');
    toggle?.addEventListener('click', () => {
      const open = toggle.getAttribute('aria-expanded') !== 'true';
      toggle.setAttribute('aria-expanded', String(open));
      toggle.querySelector('.rec-chev')?.classList.toggle('open', open);
      const line = card.querySelector('.rec-cfg');
      if (line) line.hidden = !open;
    });
  }
  /** `9 min 12 s`, `48 s` — how long the slides of a take add up to. */
  function durationText(secs) {
    const t = Math.round(secs);
    return t >= 60 ? `${Math.floor(t / 60)} min ${t % 60} s` : `${t} s`;
  }
  // Hearing a slide back from the done card: the whole-slide file the server
  // just wrote, one at a time, ▶ turning into ■ while it plays.
  let micPlayer = null;
  function stopPlay() {
    if (!micPlayer) return;
    try { micPlayer.audio.pause(); } catch { /* already gone */ }
    micPlayer.btn.textContent = '▶';
    micPlayer = null;
  }
  function wirePlay(card, dir) {
    if (!dir) return;
    card.querySelectorAll('[data-play]').forEach((b) => b.addEventListener('click', () => {
      const sl = Number(b.dataset.play);
      const seg = b.dataset.playBeat != null ? Number(b.dataset.playBeat) : null;
      if (micPlayer?.btn === b) { stopPlay(); return; }
      stopPlay();
      const name = `slide-${String(sl).padStart(2, '0')}${seg == null ? '' : `-${String(seg).padStart(2, '0')}`}.wav`;
      const url = new URL(`${dir}/${name}?t=${Date.now()}`, location.href).href;
      const audio = new Audio(url);
      micPlayer = { sl, audio, btn: b };
      b.textContent = '■';
      audio.addEventListener('ended', () => { if (micPlayer?.audio === audio) stopPlay(); });
      audio.play().catch((e) => {
        if (micPlayer?.audio === audio) stopPlay();
        toast(`could not play slide ${sl}: ${String(e?.message ?? e)}`, TOAST.long);
      });
    }));
  }

  /**
   * The words of the beat on screen, edited where you are reading them: a
   * sentence that does not work aloud, a missing "and". Saved to the deck's
   * notes by the notes card's own route, so the file, every open view and the
   * manifest's hash all have the new words; the take it interrupted is
   * dropped. Resolves the beat's new text, or null when nothing changed.
   */
  async function editBeat(sl, beat, i, of) {
    const segs = notesDraftOf(sl).split(CLICK_MARK).map((t) => t.trim());
    let text = writtenMarks(segs[beat.seg] ?? beat.text);
    let why = null;
    for (;;) {
      renderMicCard('edit', { sl, i, of, text, why });
      const typed = await new Promise((done) => { micEdit = done; });
      micEdit = null;
      if (typed == null || !micEl) return null;
      const next = notesWithBeat(notesDraftOf(sl), beat.seg, typed);
      text = typed;
      if (next.why) { why = next.why; continue; }
      try {
        const r = await deckFetch(`${editBase()}${EDIT_ROUTES.postSlideNotes.path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ slide: sl, text: next.text }),
        });
        if (!r.ok) throw new Error((await r.text()).slice(0, 120) || `HTTP ${r.status}`);
        const j = await r.json().catch(() => ({}));
        // the server sends every page the new notes; this one reads them from
        // the plan it is given, so the next take does not wait on the stream
        debugLog('narr', `slide ${sl} beat ${i + 1} words ${j.changed === false ? 'unchanged' : 'saved'}`);
        return j.changed === false ? null : next.read;
      } catch (e) {
        why = `the notes were not saved: ${String(e.message || e)}`;
      }
    }
  }

  async function startMicRecording() {
    if (micUndecided().length) return;   // the card says which, and what to do about each
    const run = ++micRun;
    const list = micSlides();
    await editReady();          // see startRecording — never sampled early
    if (run !== micRun) return;
    const base = editBase();
    const target = micTarget ?? targetFor({ mine: true }, await knownTracks());
    if (run !== micRun) return;
    const dir = base == null ? null : { base, name: target.dir };
    const footageSettings = { key: micFaceKey, zoom: micFaceZoom, crop: micFaceCrop, spill: micFaceSpill };
    let saveSettings = Object.values(footageSettings).some((v) => v !== undefined);
    let stopped = false;
    const plans = list.map((sl) => recordPlan(notesSegs(sl), buildSteps(sl), notesDisplaySegs(sl)));
    // where the take starts, and (the row's end, or --beats) stops; a slide
    // entered past its first beat, or ended before its last, is recorded in
    // part around what is kept
    const from = plans[micFrom.s]?.[micFrom.i] ? { ...micFrom } : { s: 0, i: 0 };
    const to = micEndFor(from);
    const lastI = to != null ? to - 1 : null;
    const bySlide = micPrefs().takes === 'slide';
    const partialAt = (from.i > 0 || to != null) && plans[from.s]?.length > 1 ? from.s : -1;
    let keep = null;
    if (partialAt >= 0) {
      if (!dir) { micRefuse(`recording part of a slide reads its other beats back from the folder, which needs the server: ${noServerReason()}`); return; }
      keep = await loadBeats(list[partialAt], plans[partialAt], dir.name);
      if (run !== micRun) return;
      if (typeof keep === 'string') { micRefuse(keep); return; }
    }
    // The recorded track must not play over the take, and P must not be
    // holding a chain that resumes into the middle of one.
    if (narrating) toggleNarration();
    try {
      await openMic(keep?.rate);
      if (keep && micCtx.sampleRate !== keep.rate) {
        micRefuse(`this browser will not record at ${keep.rate / 1000} kHz, the rate slide ${list[partialAt]}'s beats were recorded at: record the whole slide.`);
        return;
      }
    } catch (e) {
      renderMicCard('intro', { why: micWhy(e) });
      return;
    }
    // The face, when the Camera option is on: only into a folder the server
    // writes (the clips are made there, beside the WAVs), and a camera that
    // will not open costs the face, never the take.
    let filming = false;
    let faceWhy = null;
    if (camAvailable() && micPrefs().face) {
      if (!dir) faceWhy = 'your face was not filmed: it is saved beside the deck, which needs the server';
      else if (await camOpen()) filming = true;
      else faceWhy = `your face was not filmed: ${micCamWhy}`;
      if (run !== micRun) return;
    }
    if (!filming) camClose();
    // The meter is the answer to "is it even hearing me" BEFORE twenty slides
    // are recorded silent. Decays on its own so a peak reads as a peak.
    micMeter = setInterval(() => {
      const clock = micEl?.querySelector('.rec-clock');
      if (clock && micPhase === 'rec') clock.textContent = clockText(Date.now() - micTakeT0);
      const fill = micEl?.querySelector('.rec-level-fill');
      const box = micEl?.querySelector('.rec-level');
      if (!fill) return;
      fill.style.width = `${Math.min(100, Math.round(micPeak * 140))}%`;
      box.classList.toggle('hot', micPeak > 0.95);
      micPeak *= 0.7;
    }, 100);

    // Indexed, not for…of: ← walks back, to the start of this slide and from
    // there to the slide before, and a slide recorded twice is counted once.
    const saved = new Map();   // slide → { files, segmented, toDisk }
    // The folder's manifest (#850), one slide at a time and only that slide:
    // the server records the beats as they read now, which is what tells a
    // moved ⟨CLICK⟩ from changed words later, and hashes the notes the way
    // `decklight video` checks them. Best-effort: the audio is what matters.
    const saveMicManifest = async (sl, segments, face = false) => {
      if (!dir) return;
      try {
        const response = await deckFetch(`${dir.base}${EDIT_ROUTES.postNarrationRecord.path}?slide=${sl}&kind=manifest&dir=${encodeURIComponent(dir.name)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mine: true, range: [sl, sl],
            slides: { [sl]: { segments, ...(face ? { face: true } : {}) } } }),
        });
        if (response.ok) {
          manifests.delete(dir.name + '/manifest.json');
          // Each finished slide survives an interrupted session.
          if (face && saveSettings) {
            try { await saveFootage(dir.name, footageSettings); saveSettings = false; }
            catch (e) { faceWhy = e.message; }
          }
        }
      } catch { /* the take is on disk; the next slide's write tries again */ }
    };
    // A slide's face: each beat's clip after its WAV (the server makes it as
    // long as the WAV), then the slide's own joined from every beat's. True
    // when the slide has a face from its first word to its last.
    const saveFace = async (sl, plan, clips) => {
      if (!filming) return false;
      const post = async (q, body) => {
        try {
          const r = await deckFetch(`${dir.base}${EDIT_ROUTES.postNarrationRecord.path}?slide=${sl}&${q}&dir=${encodeURIComponent(dir.name)}`, { method: 'POST', ...(body ? { body } : {}) });
          const j = await r.json().catch(() => ({}));
          if (!j.ok && j.error) faceWhy = `your face was not saved: ${j.error}`;
          return j;
        } catch (e) { faceWhy = `your face was not saved: ${String(e?.message ?? e)}`; return {}; }
      };
      if (plan.length === 1 && plan[0].file == null) {
        const blob = await clips.get(0);
        return !!blob && !!(await post('kind=face', blob)).ok;
      }
      for (const [k, clip] of clips) {
        const blob = await clip;
        if (blob) await post(`kind=face&seg=${plan[k].file}`, blob);
      }
      const j = await post(`kind=face-join&segs=${plan.map((b) => b.file).join(',')}`);
      if (j.missing?.length) faceWhy = `slide ${sl} has no face: beat${j.missing.length === 1 ? '' : 's'} ${j.missing.join(', ')} ${j.missing.length === 1 ? 'was' : 'were'} recorded without the camera`;
      return !!j.ok;
    };
    // a slide's beats for the done card, each with its file and its length,
    // so one can be heard and redone alone; none for a slide of one beat
    const beatsOf = (plan, pcm, rate) => (plan.length > 1
      ? plan.map((b, k) => ({ file: b.file, text: b.text, secs: pcm.get(k) ? secsOf(pcm.get(k), rate) : 0 }))
      : []);
    let s = from.s;
    slides: while (s < list.length) {
      if (run !== micRun) return;
      const sl = list[s];
      let plan = plans[s];
      if (!plan.length) { s++; continue; }
      // Said HERE, where it can still be acted on: a slide with builds and no
      // ⟨CLICK⟩ in its notes is recorded as one take, so its builds will not be
      // paced by anything. That is an authoring gap, and the moment you are
      // reading the slide's notes aloud is the moment to learn about it.
      const note = plan.length === 1 && buildSteps(sl) > 0
        ? `this slide has ${buildSteps(sl)} build${buildSteps(sl) === 1 ? '' : 's'} but no [click] in its notes`
          + ' — one take for the whole slide; add [click] between the beats to pace them'
        : null;
      // …and the done card's shorter word for it, beside the slide's row; a
      // slide recorded anyway out of step says so there too (#929)
      const off = micMismatch(sl);
      const noteShort = off ? `recorded anyway · ${clickCounts(off)}`
        : note ? `${buildSteps(sl)} build${buildSteps(sl) === 1 ? '' : 's'}, no [click]: one take, builds not paced` : null;
      const takes = [];
      const cuts = [];           // when → cut each beat of the take, for the card
      let back = false;
      const partial = s === partialAt;
      const first = partial ? from.i : 0;
      const last = s === from.s && lastI != null ? Math.min(lastI, plan.length - 1) : plan.length - 1;
      const redone = new Set();   // the partial slide's beats written this run
      const pending = new Map();  // …and those taken but not yet written: a take runs on
      const pendingFace = new Map();   // …and their film
      let countAgain = false;     // per slide, a take resumed after an edit is counted in
      for (let i = first; i <= last; i++) {
        const beat = plan[i];
        instance.goto(sl, beat.step);
        renderMicCard('capture', {
          sl, nth: s + 1, slides: list.length, beat, i, of: plan.length, note, first, offStep: off ? clickCounts(off) : null,
          bySlide, ahead: plan.slice(i + 1, last + 1), past: plan.slice(first, i), cuts, canEdit: !!dir,
        });
        // per slide, only the take's first beat is counted in: the ones after
        // it are already recording, cut from the one before at the →
        let how = bySlide && i > first && !countAgain ? 'go' : await countIn();
        countAgain = false;
        if (run !== micRun) return;
        if (how === 'go') {
          micRolling = bySlide && i < last;
          how = await captureBeat();
          if (how === 'next') cuts[i] = Date.now() - micTakeT0;
        }
        if (run !== micRun) return;
        if (how === 'stop') { stopped = true; break slides; }
        if (how === 'edit') {
          // The words, fixed where they failed, then this beat again, counted
          // in. Per slide the beats before it are kept: their words did not
          // change, and the files are per beat anyway.
          const read = await editBeat(sl, beat, i, plan.length);
          if (run !== micRun) return;
          if (read) plan = plans[s] = plan.map((b, k) => (k === i ? { ...b, text: read } : b));
          countAgain = true;
          i--;
          continue;
        }
        if (how === 'retake') {
          // ⇧⌫: the whole slide again, from the take's first beat on it
          takes.length = 0; cuts.length = 0; pending.clear(); pendingFace.clear(); i = first - 1;
          continue;   // the for's i++ lands where it should
        }
        if (how === 'beat-again') {
          // ⌫: only the beat being read. Its audio starts at the → that cut
          // the one before, so dropping it loses nothing kept; the beats
          // before stay in the take, and this one is counted in again and
          // the take runs on from it.
          delete cuts[i];
          pending.delete(i);
          pendingFace.delete(i);
          countAgain = true;
          i--;
          continue;
        }
        if (how === 'beat-back') {
          // ⌫ ⌫: one beat back. The beat before is dropped too, and the take
          // is counted in again on it. On the take's first beat of a slide
          // there is no beat before in this take: that is ←, the slide before.
          if (i > first) {
            for (const k of [i - 1, i]) { delete cuts[k]; pending.delete(k); pendingFace.delete(k); }
            if (takes.at(-1)?.file === plan[i - 1].file) takes.pop();
            countAgain = true;
            i -= 2;
            continue;
          }
          back = true;
          break;
        }
        if (how === 'back') {
          // Mid-slide, per beat, back to this slide's first beat: its takes
          // are not saved until the slide is done, so they are simply
          // dropped (per slide, that is ⌫). On a first beat, or per slide,
          // the slide before, which is recorded again over its files. Before
          // the first slide there is nothing: it starts over.
          if (!bySlide && i > first) { takes.length = 0; i = first - 1; continue; }
          back = true;
          break;
        }
        if (partial) {
          // Written as it is taken, with the whole-slide file rebuilt from
          // every beat, kept and new: stopping after this beat leaves the
          // slide consistent, and the beats not redone are never written.
          // Per slide, once the take ends: a write mid-take would stall the
          // capture it is part of.
          pending.set(i, micTake);
          pendingFace.set(i, micTakeFace);
          if ((bySlide || micWorkspace) && i < last) continue;
          const rate = micCtx?.sampleRate ?? keep.rate;
          if (!await reviewWorkspaceTake(sl, [...pending.values()].flat(), rate, [...pending].map(([k, pcm]) => ({ text: plan[k].text, pcm })))) {
            if (run !== micRun) return;
            continue slides;
          }
          if (run !== micRun) return;
          for (const [k, pcm] of pending) {
            keep.pcm.set(k, pcm);
            await saveRecording(sl, 'wav', stitchWav(pcm, rate), dir, plan[k].file);
            if (run !== micRun) return;
            redone.add(k);
          }
          pending.clear();
          const wholePcm = plan.flatMap((_, k) => keep.pcm.get(k));
          const whole = await saveRecording(sl, 'wav', stitchWav(wholePcm, rate), dir);
          if (run !== micRun) return;
          const face = await saveFace(sl, plan, new Map(pendingFace));
          pendingFace.clear();
          if (run !== micRun) return;
          saved.set(sl, { files: redone.size + 1, segmented: true, toDisk: whole, secs: secsOf(wholePcm, rate), note: noteShort, again: saved.has(sl), beats: beatsOf(plan, keep.pcm, rate), face });
          await saveMicManifest(sl, plan.map((b) => b.file), face);
          if (run !== micRun) return;
          continue;
        }
        takes.push({ file: beat.file, pcm: micTake, face: micTakeFace });
      }
      if (back) {
        let p = s - 1;
        while (p >= 0 && !plans[p].length) p--;
        if (p >= 0) s = p;
        continue;
      }
      // --beats ends with its last beat: nothing after it is recorded
      const endsHere = s === from.s && lastI != null;
      if (partial || !takes.length) { if (endsHere) break; s++; continue; }
      const rate = micCtx?.sampleRate ?? MIC_RATE;
      const done = { files: 0, segmented: false, toDisk: false };
      // The whole-slide file, for every reader that predates segments:
      // tools/lipsync.mjs, tools/video.mjs, and a deck that never opts in.
      //
      // The takes are joined BACK TO BACK, with none of stitchSlideWav's
      // synthetic gaps — a synthesized clip stops the instant the sentence
      // does and needs a breath added, while a human take already contains
      // every pause the person took. Adding 0.35s to each would only make the
      // whole-slide file drag exactly where the segmented one does not.
      // …and no trailing slide pause either: advanceFrom holds it at play
      // time, and a take that carried it as well held every slide twice.
      const chunks = takes.flatMap((t) => t.pcm);
      if (!await reviewWorkspaceTake(sl, chunks, rate, takes.map((t, k) => ({ text: plan[k]?.text ?? '', pcm: t.pcm })))) {
        if (run !== micRun) return;
        continue;
      }
      if (run !== micRun) return;
      renderMicCard('saving', { sl, files: takes.length + 1 });
      if (await saveRecording(sl, 'wav', stitchWav(chunks, rate), dir)) done.toDisk = true;
      done.files++;
      done.secs = secsOf(chunks, rate);
      done.note = noteShort;
      done.again = saved.has(sl);
      done.beats = beatsOf(plan, new Map(takes.map((t, k) => [k, t.pcm])), rate);
      if (run !== micRun) return;
      // …and one file per beat, which is what lets the recording step the
      // builds. Never carrying the slide's trailing pause: `advanceFrom`
      // honours `data-narration-pause` itself, and a beat baked into the audio
      // as well would be held twice.
      for (const t of takes) {
        if (t.file == null) continue;
        await saveRecording(sl, 'wav', stitchWav(t.pcm, rate), dir, t.file);
        if (run !== micRun) return;
        done.files++;
        done.segmented = true;
      }
      done.face = await saveFace(sl, plan, new Map(takes.map((t, k) => [k, t.face])));
      if (run !== micRun) return;
      saved.set(sl, done);
      await saveMicManifest(sl, takes.map((t) => t.file).filter((f) => f != null), done.face);
      if (run !== micRun) return;
      if (endsHere) break;
      s++;
    }
    const all = [...saved.values()];
    const slidesDone = all.length;
    const files = all.reduce((n, d) => n + d.files, 0);
    const toDisk = all.some((d) => d.toDisk);
    const segmented = all.some((d) => d.segmented);
    const rows = [...saved.entries()].sort((a, b) => a[0] - b[0]).map(([sl, d]) => ({ sl, secs: d.secs ?? 0, note: d.note ?? null, again: !!d.again, beats: d.beats ?? [], face: !!d.face }));
    const faces = all.filter((d) => d.face).length;
    // filmed: the character shows it, in the medallion, the moment the track plays
    if (faces || (writing && toDisk && dirKey(narrSet?.dir) === dirKey(dir.name))) {
      knownTracks().then(rememberTracks);
    }
    const left = stopped ? list.slice(s).filter((x) => !saved.has(x)).length : 0;
    closeMic();
    if (run !== micRun) return;
    if (micWorkspace && slidesDone && toDisk && !faceWhy && !stopped) {
      rememberTracks(await knownTracks());
      if (run !== micRun) return;
      closeMicRecorder({ recordedDir: dir.name, recordedLabel: target.label });
      toast(slidesDone > 1 ? slidesDone + ' slides recorded and saved' : 'Take saved for slide ' + list[from.s], TOAST.normal);
      return;
    }
    renderMicCard('done', {
      slides: slidesDone, files, dir: toDisk ? dir.name : null, segmented, stopped, label: target.label,
      rows, secs: rows.reduce((n, r) => n + r.secs, 0), left, faces, faceWhy,
    });
  }

  /**
   * `dir`: the folder the take goes into, chosen on a voice's card (#919),
   * rather than the one targetFor would propose. `only`: the slides to walk
   * — a card's "re-record" opens on exactly the slides that drifted.
   */
  let micWorkspace = null, priorWorkspaceRange = null, finishReview = null;
  /** Is the recorder standing in the panel's place, beside the slide, rather than over it? */
  const micDocked = () => !!micEl?.classList.contains('rec-inplace');
  function micInPlace(on) {
    if (!micEl) return;
    const card = narrEl?.querySelector('.narr-card');
    const docked = on && !!micWorkspace && !!workspaceTab && !!card && narrEl.ownerDocument === document;
    micEl.classList.toggle('rec-inplace', docked);
    if (!docked) { micEl.querySelector(':scope > .rec-cam-stage')?.remove(); return; }
    const r = card.getBoundingClientRect(), o = root.getBoundingClientRect();
    for (const [k, v] of [['left', r.left - o.left], ['top', r.top - o.top], ['width', r.width], ['height', r.height]]) {
      micEl.style.setProperty('--rec-' + k, v + 'px');
    }
  }
  /**
   * The take, heard before it is kept: all of it, or one beat at a time, with
   * the slide in view beside it. `parts` are the beats as read, in order.
   */
  async function reviewWorkspaceTake(slide, pcm, rate, parts = []) {
    if (!micWorkspace) return true;
    micView = 'review';
    const card = micEl.querySelector('.narr-card');
    micEl.classList.remove('rec-eye-line');
    micEl.querySelector(':scope > .rec-cam-stage')?.remove();
    micInPlace(true);
    card.replaceChildren();
    const group = workspaceGroup(card, 'Review your take', 'Slide ' + slide);
    group.className = 'nw-review';
    const urls = [];
    let playing = null;
    const stop = () => {
      if (!playing) return;
      playing.audio.pause();
      playing.btn.textContent = '▶';
      playing = null;
    };
    const row = (label, chunks) => {
      const url = URL.createObjectURL(stitchWav(chunks, rate));
      urls.push(url);
      const line = document.createElement('div');
      line.className = 'nw-take';
      const btn = workspaceButton('▶', () => {
        if (playing?.btn === btn) return stop();
        stop();
        const audio = new Audio(url);
        playing = { audio, btn };
        btn.textContent = '■';
        audio.addEventListener('ended', () => { if (playing?.audio === audio) stop(); });
        audio.play().catch(() => { if (playing?.audio === audio) stop(); });
      });
      btn.className = 'nw-listen';
      btn.dataset.play = 'take';
      btn.setAttribute('aria-label', 'Listen to ' + label);
      line.append(btn, Object.assign(document.createElement('span'), { textContent: label }),
        Object.assign(document.createElement('small'), { textContent: clockText(secsOf(chunks, rate) * 1000) }));
      group.append(line);
    };
    row('The whole take', pcm);
    if (parts.length > 1) parts.forEach((part, i) => row(`${i + 1} · ${clip(part.text, 46)}`, part.pcm));
    try {
      return await new Promise((resolve) => {
        finishReview = resolve;
        const keep = workspaceButton('Keep take', () => resolve(true));
        keep.className = 'nw-primary';
        const acts = document.createElement('div');
        acts.className = 'rec-acts';
        acts.append(keep, workspaceButton('Record again', () => resolve(false)));
        group.append(acts);
        keep.focus();
      });
    } finally {
      finishReview = null; stop(); urls.forEach((url) => URL.revokeObjectURL(url));
    }
  }
  function openMicRecorder({ dir = null, label = null, only = null, decide = null, workspace = null, autostart = false, again = !!only } = {}) {
    if (micEl) return;
    micWorkspace = workspace;
    micHead = again ? 're-record myself' : 'record myself';
    micEl = document.createElement('div');
    micEl.className = 'decklight-narr decklight-record decklight-mic';
    micEl.innerHTML = '<div class="narr-card" role="dialog" aria-label="Record your voice"></div>';
    // From the panel, the recorder stands in the panel's place and the slide
    // stays in view: a click on the slide is not a way out of a take.
    if (workspace && narrEl) narrEl.inert = true;
    else closeOnBackdrop(micEl, closeMicRecorder);
    // …and it starts at once, the setup card shown only if something stops it
    micEl.classList.toggle('rec-autostart', autostart);
    mountOverlay(root, micEl);
    const why = micUnavailable();
    micTarget = null;
    micFaceCrop = micFaceSpill = micFaceKey = micFaceZoom = undefined;
    micTracks = [];
    micOnly = only ? new Set(only) : null;
    micDecide = new Map(decide ?? []);
    micProbed = false;
    micHowOpen = false;
    micList = [];
    micFrom = { s: 0, i: 0 };
    micRelist();
    renderMicCard('intro', why ? { why } : micIntroData());
    if (why) { micEl.classList.remove('rec-autostart'); return; }
    // the level, while you read the card: a muted microphone is found here
    // and not after the first slide
    micPreviewStart();
    // …and the camera, when there is one: its row, and its picture if it is on
    micCamWhy = null;
    const owner = micEl;
    const camReady = camProbe().then(async () => {
      if (micEl && micView === 'intro' && camAvailable() && micPrefs().face && await camOpen()) repaintCamRow();
      else if (micEl && micView === 'intro' && micCamWhy) repaintCamRow();
    });
    // ONE deferred render, not two: the target and the no-server warning both
    // arrive after the probe, and two independent re-renders meant whichever
    // landed second erased the other. Where the files will land is said
    // BEFORE the first beat rather than after the last: a take that was going
    // somewhere unexpected is worth eight seconds of warning and is not worth
    // eight beats of reading.
    editReady()
      .then(() => knownTracks())
      .then((tracks) => {
        if (!micEl || micView !== 'intro') return;
        micTracks = tracks;
        micProbed = true;
        micTarget = editBase() == null ? null
          : dir ? { dir, label: label ?? 'My voice', why: 'asked', clash: tracks.find((x) => dirKey(x.dir) === dir) ?? null }
            : targetFor({ mine: true }, tracks);
        repaintIntro();
        return camReady;
      })
      .then(() => {
        if (!autostart || micEl !== owner || micView !== 'intro') return;
        // ready, and nothing on the card needs an answer: the take begins
        const ready = !!micEl.querySelector('.rec-start') && (!micPrefs().face || !!micCam?.stream)
          && [...micEl.querySelectorAll('.rec-warn')].every((el) => !el.textContent.trim());
        micEl.classList.remove('rec-autostart');
        if (ready) startMicRecording();
      })
      // whatever went wrong on the way, the card is shown: it says what, and has the way out
      .catch(() => owner.classList.remove('rec-autostart'));
    if (autostart) setTimeout(() => { if (micEl === owner && micView === 'intro') owner.classList.remove('rec-autostart'); }, 8000);
  }
  function closeMicRecorder({ recordedDir = null, recordedLabel = null } = {}) {
    const back = micWorkspace;
    if (back) recRange = priorWorkspaceRange;
    micWorkspace = null;
    finishReview?.(false);
    micRun++;                  // invalidate any loop in flight
    endBeat('stop');           // …and unblock it, so its finally runs
    micEdit?.(null);           // …or the edit box it is waiting on
    closeMic();
    micPreviewStop();
    stopPlay();
    micOnly = null;            // the "only…" scope is this card's; the range stays, as the V panel's
    micEl?.remove();
    micEl = null;
    micChanged();              // the phone stops saying it is recording
    if (narrEl) narrEl.inert = false;
    if (back) queueMicrotask(() => {
      if (micEl) return;
      if (!narrEl) openNarrPicker('workspace');
      // a take that was kept is the deck's voice now: nothing more to press
      const kept = recordedDir ? narrSets.find((t) => dirKey(t.dir) === dirKey(recordedDir)) : null;
      if (kept && narrSet !== kept) { narrSet = kept; syncCamera(); persistNarr(); }
      // …and the deck is told it has this voice, so it is not only this browser's
      // choice: the same edit the recorder's own card offers as a button
      if (recordedDir && editBase() != null && !narrationTracks(config.narration).some((t) => dirKey(t.dir) === dirKey(recordedDir))) {
        deckFetch(`${editBase()}${EDIT_ROUTES.postNarration.path}`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ files: recordedDir, ext: 'wav', ...(recordedLabel ? { label: recordedLabel } : {}) }),
        }).then((r) => r.json()).then((out) => {
          if (!out?.ok) throw new Error(out?.error || 'the deck was not changed');
          if (out.changed) toast(`The deck now plays this recording · ${UNDO_CHORD} undoes it`, TOAST.normal);
        }).catch((e) => toast(`The recording is saved, but the deck does not list it yet: ${String(e.message || e)}`, TOAST.sentence));
      }
      if (workspaceTab) switchWorkspace(back === 'Presenter' ? 'Presenter' : 'Script');
    });
  }
  overlays.register({
    isOpen: () => !!micEl,
    close: closeMicRecorder,
    keydown(e) {
      if (micView === 'review') {
        if (e.key === 'Escape') { closeMicRecorder(); return true; }
        return false;
      }
      if (e.target?.closest?.('.face-crop-controls') && e.key !== 'Escape') return false;
      if (micView === 'capture') {
        // → / Enter / ⎵ all end the beat. Space is the universal advance key
        // in a presentation, and binding it to "discard that take" is a trap
        // you spring once and remember forever — retake is ⌫, which reads as
        // taking it back.
        // ← (and ⇞, a clicker's back) goes back, during a take or the
        // 3-2-1 before one; → and ⌫ wait for the take to start, and are
        // swallowed until then so the deck never moves under the recorder.
        if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ' || e.key === 'PageDown') endTake('next');
        // ⌫ is the beat alone: the take stops, the beats before it are kept,
        // and this one is counted in again. ⌫ twice in quick succession goes
        // one beat back, and the second one lands during the count-in the
        // first started, so it does not wait for a take. ⇧⌫ is the whole
        // slide again, from its first beat, during the take or its count-in.
        else if (e.key === 'Backspace' && e.shiftKey) { micLastBack = 0; endBeat('retake'); }
        else if (e.key === 'Backspace') {
          const now = Date.now();
          if (now - micLastBack < MIC_DOUBLE_BACK_MS) { micLastBack = 0; endBeat('beat-back'); }
          else { micLastBack = micPhase === 'rec' ? now : 0; endTake('beat-again'); }
        }
        // E edits the words: during the take or the count-in before it, the
        // take is dropped either way (needs the server, which writes the notes)
        else if ((e.key === 'e' || e.key === 'E') && micCanEdit) endBeat('edit');
        else if (e.key === 'ArrowLeft' || e.key === 'PageUp') endBeat('back');
        else if (e.key === 'Escape') closeMicRecorder();
        else return false;
        return true;
      }
      // the edit box answers its own keys; anything that reaches here came
      // from outside it, and must not close the recorder under the words
      if (micView === 'edit') return true;
      if (e.key === 'Escape') closeMicRecorder();
      else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && micView === 'intro' && micEl?.querySelector('[data-from]')) {
        (e.shiftKey ? moveTo : moveFrom)(e.key === 'ArrowLeft' ? -1 : 1);
      } else if (e.key === 'Enter') {
        // an out-of-step slide still undecided: Enter neither starts nor closes
        if (micView === 'intro' && !micUnavailable() && micUndecided().length) return true;
        if (micView === 'intro' && !micUnavailable() && micEl?.querySelector('.narr-row')) startMicRecording();
        else if (pendingUseTrack(micEl)) pendingUseTrack(micEl).click();
        else if (micView !== 'saving') closeMicRecorder();
      } else return false;
      return true;
    },
  });

  // Both dialogs take the keyboard while they are up. The recorder registers
  // first because it can be opened from the picker, and the dialog that opened
  // last is the one you are looking at.
  overlays.register({
    isOpen: () => !!recEl,
    close: closeRecordDialog,
    keydown(e) {
      if (e.key === 'Escape') closeRecordDialog();
      else if (e.key === 'Enter') {
        if (recView === 'confirm') startRecording();
        else if (recView === 'done' && recEl.querySelector('.rec-retry')) recEl.querySelector('.rec-retry').click();
        else if (pendingUseTrack(recEl)) pendingUseTrack(recEl).click();
        else if (recView !== 'progress') closeRecordDialog();
      } else return false;
      return true;
    },
  });
  // Open beside the slide, Narration is a panel like Find & Replace: the
  // deck's own keys pass through it (⎵ resumes or pauses the voice, ←/→ and
  // ⇧ move the deck, C captions, O the overview…), so the panel can stay up
  // while the slide is presented. Only V and Esc are its own: they close it.
  // Every other view of this card (the voice list, the custom tone) is a
  // dialog and keeps the keyboard.
  const inWorkspace = () => !!narrEl && !!workspaceTab && (narrView === 'studio' || narrView === 'face');
  overlays.register({
    isOpen: () => !!narrEl,
    close: closeNarrPicker,
    get panel() { return inWorkspace(); },
    modal: () => !inWorkspace(),
    keydown(e) {
      if (inWorkspace()) {
        if (e.key === 'Escape') { donePanel(); return true; }
        if (e.target?.closest?.('input, textarea, select, audio')) return false;
        if (e.key.toLowerCase() === 'v') { donePanel(); return true; }
        return false;
      }
      if (e.target?.closest?.('.face-crop-controls') && e.key !== 'Escape') return false;
      if (narrView === 'custom') {
        // everything else types into the input
        if (e.key === 'Enter') { commitCustomTone(); return true; }
        if (e.key === 'Escape') { narrBack(); return true; }
        return false;
      }
      if (narrView === 'face' && e.key === 'Enter' && e.target?.matches('.narr-face-sketch button, .narr-face-presets button')) {
        e.target.click();
        return true;
      }
      narrLand = null;
      switch (e.key) {
        case 'ArrowDown': selectNarrRow(narrSel + 1, { scroll: true }); break;
        case 'ArrowUp': selectNarrRow(narrSel - 1, { scroll: true }); break;
        case 'Enter': commitNarrRow(); break;
        // → opens the selected voice's card, ← comes back: the row's two
        // targets, by key (#919). In a text box they stay the caret's.
        case 'ArrowRight':
          if (/^(input|textarea)$/i.test(e.target?.tagName ?? '')) return false;
          if (narrRows[narrSel]?.stepper) { narrRows[narrSel].stepper.more(); break; }
          if (!narrRows[narrSel]?.manage) return false;
          narrRows[narrSel].manage();
          break;
        case 'ArrowLeft':
          if (/^(input|textarea)$/i.test(e.target?.tagName ?? '')) return false;
          if (narrRows[narrSel]?.stepper) { narrRows[narrSel].stepper.less(); break; }
          if (narrView === 'tracks') return false;
          narrBack();
          break;
        case 'Escape': narrBack(); break;
        case 'v': case 'V': donePanel(); break;   // the key that opened it
        default: return false;
      }
      return true;
    },
  });

  return {
    character, setWriteMode, canPreviewFace, toggleWritePreview,
    get writePreviewOn() { return writePreviewOn; },
    /** ⎵ and P — start, pause, resume. The whole verb, in one place. */
    playPause,
    /**
     * "Play this deck's voice", for the two callers where ASKING IS CHOOSING.
     *
     * Narration defaults to off so that carrying a track is not choosing one
     * (see narrSet) — but two entry points are themselves the choice, and both
     * would otherwise land on "no voice chosen — V picks one":
     *
     *   `?voiceover` — the url is the request. Somebody built that link to
     *   make the deck talk.
     *
     *   The touch sound button — a speaker icon has exactly one meaning, and
     *   the phone tapping it has no V key to be redirected to. Telling a
     *   touch viewer to press a key they do not have is the worst version of
     *   this message.
     *
     * Not persisted, deliberately: both are one-visit requests. A link a
     * viewer followed must not opt their own copy of the deck into talking
     * every time they open it afterwards, and the button is one tap to repeat.
     */
    playDefault: () => playDefaultVoice(),
    toggleNarration,
    toggleNarrPause,
    changeNarrRate,
    toggleCaptions,
    openPicker: openNarrPicker,
    async openTrackVoice(dir, onSaved) {
      const key = dirKey(dir);
      rememberTracks(await knownTracks());
      const k = knownOf({ dir: key });
      if (!k) { toast('the recording could not be found', TOAST.read); return; }
      if (!missingTrackVoice(k)) { onSaved(); return; }
      const t = narrSets.find((item) => dirKey(item.dir) === key) ?? { dir: key };
      openNarrPicker('tracks');
      chooseTrackVoice(t, { onSaved });
    },
    /**
     * What a video export carries (PRESENTING_OUTPUT), for its card: the
     * narrator the deck plays, said in the panel's own words. The card used to
     * ask the voice again, in a third vocabulary, and "Face" in a fourth; now
     * it shows the two answers the panel holds and sends them.
     *
     * - `voice`: the request's voice. The recorded track V plays; the AI
     *   voice that needs a connection, voiced into a folder first, so a second
     *   export does not pay again; else silence. Never a voice nobody picked.
     * - `face`, `character`: who is on screen, as the render takes it: the
     *   camera's footage and the drawn character go in a video, a rendered
     *   talking head does not (it is made per sentence on your own GPU), and
     *   the card says so rather than promising it.
     * - `notes`: what the card must say before anything is spent: a voice
     *   saved first and what that sends, slides regenerated first, a voice
     *   that cannot go in a video.
     * - `gaps`: the slides with notes and no recording, which the video holds
     *   in silence, and `fix`, the way to fill them from here.
     */
    async exportNarrator() {
      const [tracks, bridge] = await Promise.all([knownTracks(), probeLive()]);
      // the panel's own picture of each voice, so who is on screen is read
      // from what the server says now and not from the last time V was open
      rememberTracks(tracks);
      const notes = [];
      let voice = { kind: 'silent' };
      let who = 'Nobody';
      let go = 'Change…';
      let nolips = 0;
      let gaps = [];
      let fix = null;
      const count = (n) => `${n} slide${n === 1 ? '' : 's'}`;
      if (narrSet?.live) {
        who = `${liveCfg.voice} · AI voice`;
        nolips = -1;   // every clip is new: its lip-sync is made with it
        if (bridge && liveEngine) {
          const dir = synthTarget(tracks);
          voice = { kind: 'live', engine: liveEngine, model: liveModel, voice: liveCfg.voice, style: liveStyle(), dir };
          const every = Array.from({ length: instance.state.totalSlides }, (_, i) => i + 1);
          notes.push({ text: `Fix and export saves missing narration in ${dir}/ · up to ${voiceChars(every).toLocaleString()} characters on ${engineName(liveEngine)}` });
        } else {
          notes.push({ warn: true, text: onBrowser() ? "the browser's own voice cannot go in a video · it will be silent"
            : 'the voice service is not answering · the video will be silent' });
        }
      } else if (narrSet) {
        const t = tracks.find((x) => dirKey(x.dir) === dirKey(narrSet.dir));
        // the voice by its name: "My voice" says whose it is without a tag after it
        who = isMine(narrSet) ? voiceName(narrSet) : `${voiceName(narrSet)} · AI voice`;
        nolips = t?.nolips ?? 0;
        if (t && (t.manifest || t.renders)) {
          voice = { kind: 'recorded', dir: t.dir, stale: t.stale || 0, engine: t.engine ?? null };
          if (missingTrackVoice(t)) {
            notes.push({ warn: true, text: 'voice not recorded · set the track’s voice in the voice panel before regenerating' });
          }
          if (t.stale > 0) {
            notes.push({ warn: true, text: `recorded from older notes on ${count(t.stale)}` });
          }
          const has = new Set(t.slides ?? []);
          for (let sl = 1; sl <= instance.state.totalSlides; sl++) {
            if (instance._sections?.[sl - 1]?.hasAttribute('data-hidden')) continue;
            if (notesText(sl) && !has.has(sl)) gaps.push(sl);
          }
          if (gaps.length) {
            const set = narrSet;
            if (isMine(set)) {
              const why = micUnavailable();
              if (!why) fix = { go: 'Record them…', run: () => openMicRecorder({ dir: dirKey(set.dir), label: set.label, only: gaps }) };
            } else if (!revoiceWhy(set)) {
              fix = { go: 'Regenerate them…', run: () => { openNarrPicker('tracks'); armRevoice(set, gaps); } };
            }
          }
        } else {
          notes.push({ warn: true, text: narrSet.manifest ? 'a voice hosted elsewhere cannot go in a video · it will be silent'
            : 'this voice has no whole-slide recordings to make a video from · it will be silent' });
        }
      } else {
        // Nobody chosen is not the same as nothing to choose: an older deck
        // with recordings beside it says so, with the way to pick one
        const saved = tracks.filter((x) => x.manifest || x.renders).length;
        if (saved || (bridge && liveEngine)) {
          who = 'No narration selected';
          go = 'Choose a voice…';
          notes.push({ text: `${saved ? `${saved} saved voice${saved === 1 ? '' : 's'} in this deck · ` : ''}the video is silent until one is chosen` });
        }
      }
      const screen = onScreen();
      const silent = voice.kind === 'silent';
      // nobody speaks, nobody is on screen: a face and a character are placed on narrated frames
      const shown = silent ? 'nobody' : screen;
      const seen = shown === 'camera' ? 'with my camera' : shown === 'cartoon' ? 'with a cartoon character' : 'slides only';
      // the drawn character mouths from a file per clip: made before the render, and said
      if (shown === 'cartoon' && nolips && visemesWhy) {
        // said before the click: without Rhubarb the mouth is read from the voice, less exactly
        notes.push({ text: `the character's lip-sync is read from the voice, less exactly than Rhubarb would · ${visemesWhy} · set it up once: decklight setup face --rhubarb <path>` });
      } else if (shown === 'cartoon' && nolips) {
        notes.push({ text: nolips < 0 ? "Fix and export also updates the character's lip-sync"
          : `${nolips} clip${nolips === 1 ? ' needs' : 's need'} updated lip-sync` });
      }
      /** The gaps inside a range as `--slides` spells it (null: every slide), in words. */
      const missingIn = (range) => {
        const m = /^(\d+)(?:-(\d+))?$/.exec(range ?? '');
        const inside = m ? gaps.filter((sl) => sl >= Number(m[1]) && sl <= Number(m[2] ?? m[1])) : gaps;
        return inside.length
          ? { warn: true, text: `${slidesSaid(inside)} ${inside.length === 1 ? 'has' : 'have'} notes and no recording · silent in the video` }
          : { warn: false, text: 'none in these slides' };
      };
      return {
        voice, silent, gaps, fix, notes, go,
        missing: gaps.length ? missingIn : null,
        // the preview is the deck playing: what it plays that the video will not is said beside its button, before the click
        preview: !silent && screen === 'head' ? () => ({ text: 'The exported video will show slides only', warn: true })
          : `slide ${instance.state.slide}, as the video will have it`,
        said: silent && who !== 'Nobody' && !narrSet ? who : `${who} · ${seen}`,
        face: shown === 'camera' || shown === 'cartoon' ? 'on' : 'off',
        character: shown === 'cartoon' ? 'viseme' : 'off',
      };
    },
    previewSlide,
    openRecordDialog,
    openMicRecorder,
    applySolo,
    /**
     * Say `text` in the deck's live voice, once: what a review of a script an
     * agent proposed (fixreview.js) plays on P, the one check two identical
     * slide renders cannot give. The V panel's audition, with other words.
     */
    hear(text, btn = null) {
      if (!liveFound && !onBrowser()) { toast('no live voice to hear it with — open the deck with: decklight <deck.html>', TOAST.normal); return; }
      const was = previewText;
      previewText = String(text ?? '');
      try { previewClip({ voice: liveCfg.voice, style: liveStyle() }, btn); } finally { previewText = was; }
    },
    notesSegs, notesDraftOf,
    /** Everything the engine's chrome, palette and debug panel read back. */
    status: () => ({
      narrating,
      paused: narrPaused,
      rate: narrRate,
      captionsOn,
      track: narrSet,
      filmedSlides: showMyFace ? knownOf(narrSet)?.faces ?? [] : [],
      live: !!narrSet?.live,
      voice: liveCfg.voice,
      tone: liveCfg.tone,
      hasTracks: narrSets.length > 0,
      // Is the voice in play? ⎵ asks this before deciding whether the key is
      // the narration's or the deck's — so it can never be a promise, and it is
      // deliberately NOT "does this deck have narration": see voiceInPlay.
      voiceInPlay: voiceInPlay(),
      spend: ttsSpend,
    }),
  };
}
