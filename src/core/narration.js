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
// the sentence the voice is speaking. So the state stays here, in
// createNarration, and each dialog is a part in its own narration-*.js file:
// a factory handed one context object (its JSDoc typedef lists the fields)
// that reads that state through getters rather than owning a copy of it.
// This file is the pure helpers and the assembly.

import { cameraUnavailable } from './film.js';
import { createDock } from './dock.js';
import { splitSentences, speechRuns, spoken, hasWords } from '../../shared/sentences.mjs';
import { escapeHtml } from '../../shared/escape.mjs';
import { selectInList } from './overlay.js';
import { writeJson } from './prefs.js';
import { trackKey } from './voicetrack.js';
import { TOAST } from './durations.js';
import { deckFetch } from './session.js';
import { createCaptions } from './narration-captions.js';
import { createVoiceoverHint } from './narration-hint.js';
import { createPerformerPick } from './narration-performer.js';
import { createRecorder } from './narration-recorder.js';
import { createSynthRecorder } from './narration-synth-recorder.js';
import { createFacePlacing } from './narration-face.js';
import { createStudio } from './narration-studio.js';
import { viewAfterReload } from './narration-together.js';
import { createPanel } from './narration-panel.js';
import { createOnScreen } from './narration-on-screen.js';
import { createTracks } from './narration-tracks.js';
import { createLiveVoice } from './narration-live.js';

export { floatToPcm16, stitchWav, wavPcm, silencePcm } from './narration-wav.js';
export { notesSegsOf, slideClickMatch, notesPlain, notesDisplaySegsOf, captionText, notesDraft, notesWithBeat, notesTurnsOf } from './narration-notes.js';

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

/** `47s`, `1m05s` — how the recorder's progress line says how long it has been. */
export function fmtTime(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

/** `?beats=3` or `3-4` → `{ from, to }`, 1-based and inclusive; anything else → null. */
export function beatSpan(text) {
  const m = /^(\d+)(?:-(\d+))?$/.exec(String(text ?? '').trim());
  if (!m) return null;
  const from = Number(m[1]);
  const to = m[2] ? Number(m[2]) : from;
  return from >= 1 && to >= from ? { from, to } : null;
}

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
  // ── the live voice and the lookahead buffer (narration-live.js) ─────────────
  const live = createLiveVoice({
    config, debugLog, instance, logOnly, overlays, persistNarr, root, runtime, toast, updateDebugState,
    get charProbed() { return charProbed; }, set charProbed(v) { charProbed = v; },
    get bundledAudio() { return bundledAudio; },
    get engineName() { return engineName; },
    get knownOf() { return knownOf; },
    get loadManifest() { return loadManifest; },
    get micUnavailable() { return micUnavailable; },
    get narrView() { return narrView; },
    get onScreenPart() { return onScreenPart; },
    get openMicRecorder() { return openMicRecorder; },
    get openNarrPicker() { return openNarrPicker; },
    get playSlideFile() { return playSlideFile; },
    get previewBack() { return previewBack; },
    get recTally() { return recTally; },
    get refreshWritePreview() { return refreshWritePreview; },
    get renderNarr() { return renderNarr; },
    get setCaption() { return setCaption; },
    get stopNarration() { return stopNarration; },
    get ttsSpend() { return ttsSpend; }, set ttsSpend(v) { ttsSpend = v; },
    get workspaceTab() { return workspaceTab; },
  });
  const {
    END_OF_TALK, LIVE_LOOKAHEAD, LIVE_TRACK, advanceFrom, browserSynth, buildSteps, character,
    fillLiveBuffer, liveCache, liveLeft, liveVoiceRequest, modeNow, narrSets, narrationHolds,
    notesSegs, notesText, onBrowser, playLive, positionKey, probeLive, sentenceKey,
    showRecordedBeat, stepSentences, stopLiveClip, toggleNarrPause, upcomingSentences,
    warnSegOverflow, notesDisplaySegs, labelledSegs, narrKey, useLiveVoice, sayToneCut, film, LIVE_URL, TTS,
    bridgeVoice, placement, toneStyle, notesDraftOf, showFaceKey, ENGINES_URL, PING_URL,
    VOICES_INSTALL_URL, adoptBridge, changeNarrRate, forEngine, narrExpanded, toneCut,
    fetchLiveSentence, markerPause, sentencePause, stepAudio, liveStyle,
  } = live;

  // ── manifest tracks (narration-tracks.js) ──────────────────────────────────
  const tracks = createTracks({
    END_OF_TALK, LIVE_LOOKAHEAD, LIVE_TRACK, advanceFrom, browserSynth, buildSteps, character,
    debugLog, fillLiveBuffer, instance, liveCache, liveLeft, modeNow, narrSets,
    narrationHolds, notesSegs, notesText, onBrowser, playLive, positionKey, probeLive, sentenceKey,
    showRecordedBeat, stepSentences, stopLiveClip, syncSoundBtn, toast, toggleNarrPause,
    upcomingSentences, voicesOfDeck: live.voicesOfDeck, wholeTrack: live.wholeTrack, warnSegOverflow,
    get bufferGen() { return live.bufferGen; }, set bufferGen(v) { live.bufferGen = v; },
    get chainActive() { return live.chainActive; }, set chainActive(v) { live.chainActive = v; },
    get chainGen() { return live.chainGen; }, set chainGen(v) { live.chainGen = v; },
    get knownOf() { return knownOf; },
    get liveCfg() { return live.liveCfg; },
    get liveFound() { return live.liveFound; },
    get narrAudio() { return live.narrAudio; }, set narrAudio(v) { live.narrAudio = v; },
    get narrAudioAt() { return live.narrAudioAt; }, set narrAudioAt(v) { live.narrAudioAt = v; },
    get narrEl() { return narrEl; },
    get narrPaused() { return live.narrPaused; }, set narrPaused(v) { live.narrPaused = v; },
    get narrRate() { return live.narrRate; },
    get narrSet() { return live.narrSet; }, set narrSet(v) { live.narrSet = v; },
    get narrView() { return narrView; },
    get narrating() { return live.narrating; }, set narrating(v) { live.narrating = v; },
    get narrationUsedHere() { return narrationUsedHere; },
    get onScreenPart() { return onScreenPart; },
    get readFaceTrack() { return readFaceTrack; },
    get recordedBeat() { return live.recordedBeat; }, set recordedBeat(v) { live.recordedBeat = v; },
    get refreshWritePreview() { return refreshWritePreview; },
    get renderNarr() { return renderNarr; },
    get segGen() { return live.segGen; }, set segGen(v) { live.segGen = v; },
    get syncCamera() { return syncCamera; },
    get updateCaption() { return updateCaption; },
  });
  const {
    loadManifest, playSlideFile, stopNarration, playDefaultVoice, ensureTrack, manifestFlavor,
    playPause, toggleNarration, manifests, slideFileUrl, voiceInPlay, bundledAudio,
  } = tracks;

  // ── closed captions (C) (narration-captions.js) ─────────────────────────────
  const captions = createCaptions({
    root, instance, params, printMode, toast, debugLog,
    speaking: () => live.narrating && !!live.narrSet?.live,
    // with speaker labels (DIALOGUE), a recorded beat's caption names its voices
    notesDisplaySegs: (sl) => labelledSegs(sl, true), buildSteps, dismissHint: () => dismissHint(),
  });
  const { setCaption, updateCaption, toggleCaptions, changeCaptionSize, CAPTION_SIZES } = captions;

  // ── the voice-over hint (narration-hint.js) ─────────────────────────────────
  const { dismissHint, narrationUsedHere } = createVoiceoverHint({
    root, params, printMode, openedMidTalk, logOnly, debugLog, playDefaultVoice,
    hasTracks: narrSets.length > 0,
    captionsOn: captions.isOn(),
    speaking: () => live.narrating,
  });

  // N: narration picker — tracks → live voices → tones → custom tone
  let narrEl = null, narrSel = 0, narrView = 'tracks', narrRows = [], liveDraft = null;
  let workspaceTab = null;
  const scriptEdits = new Map();
  const priorScripts = new Map();
  const placementEdits = new Map();
  const footageEdits = new Map();
  const workspaceDock = createDock({
    root, getEl: () => workspaceTab ? narrEl : null, reflow: () => runtime.reflow?.(),
    name: 'Narration', narrowBottom: true, open: () => openNarrPicker(viewAfterReload('workspace')), close: () => closeNarrPicker(), tab: false,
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
      writeJson(narrKey, live.narrSet?.live
        // the engine rides with the voice, because a voice name is only a
        // name on the engine it came from (askBridge)
        ? { live: { ...live.liveCfg, engine: live.liveEngine ?? live.liveCfg.engine } }
        // `off` is written rather than left implied. An empty payload already
        // reads back as off today, but only by accident of nothing matching;
        // recording the choice means a later change to what "no choice" means
        // cannot quietly start a deck talking that somebody switched off.
        : live.narrSet
          // dir stays in the payload so a deck rolled back to an older runtime
          // still finds its track; `track` is the one that also names a manifest
          ? { track: trackKey(live.narrSet), dir: live.narrSet.dir }
          : { off: true });
    } catch { /* ignore */ }
    refreshWritePreview();
  }
  // More AI voices… under one voice of the deck (DIALOGUE): the same picker,
  // choosing for that voice alone (narration-performer.js)
  const picking = createPerformerPick(live);
  const pickTone = { toneStyle: (t) => toneStyle(t, picking.roster.liveEngine), toneCut: (s) => toneCut(s, picking.roster) };
  async function pickPerformer(voice) {
    const el = narrEl;
    await probeLive();
    if (!el || narrEl !== el) return;
    const pick = picking.start(voice);
    onScreenPart.narrFilter = '';       // not what was typed for another voice
    onScreenPart.langDefaulted = false;
    renderNarr(pick.liveEngine ? 'voices' : 'engines');
    const own = pick.entry.engine;
    if (!own || !pick.liveEngine || own === pick.liveEngine) return;
    // it has a voice of another engine: open on that one, when it answers
    const p = await deckFetch(forEngine(PING_URL, own)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (p?.engine !== own || picking.now !== pick || narrView !== 'voices') return;
    picking.adopt(p);
    renderNarr('voices');
  }
  /** The voice picked, written as that voice's performer; the live voice stands. */
  async function givePerformer(tone, style) {
    const pick = picking.now;
    if (pick.saving) return;
    pick.saving = true;
    const el = narrEl;
    const voice = liveDraft ?? pick.liveCfg.voice;
    // its id, so that the voice renamed on the service is still found
    const voiceId = await bridgeVoice({ engine: pick.liveEngine, voice }).then((v) => v.voiceId, () => null);
    const given = picking.now === pick
      && await studio.voicesView.give(pick.id, picking.performer({ voice, voiceId, tone, style }), voice);
    pick.saving = false;
    if (given && el && narrEl === el) switchWorkspace('Voice');
  }
  function applyLive(toneLabel, styleText) {
    if (picking.now) return givePerformer(toneLabel, styleText);
    live.liveCfg = { voice: liveDraft ?? live.liveCfg.voice, tone: toneLabel, style: styleText };
    useLiveVoice();
    live.narrSet = LIVE_TRACK;
    syncCamera();
    persistNarr();
    if (workspaceTab) {
      // in the panel, choosing is using: the voice is the deck's now, and the
      // panel stays open on who speaks
      toast(`⚡ AI voice: ${live.liveCfg.voice} · ${live.liveCfg.tone}`);
      live.toneCutSaid = false;
      switchWorkspace('Voice');
      if (live.narrating) playSlideFile();
      return;
    }
    closeNarrPicker();
    if (!live.narrating) live.narrating = true;
    toast(`⚡ live voice: ${live.liveCfg.voice} · ${live.liveCfg.tone} — V stops`);
    debugLog('narr', `live config — ${live.liveCfg.voice} · ${live.liveCfg.tone}`);
    // a different tone is a new thing to be told about
    live.toneCutSaid = false;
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
    if (onScreenPart.narrConfirm?.line) return switchWorkspace('Script');   // asked from its row: back to it
    if (workspaceTab && ['tracks', 'card', 'voices', 'charvideo'].includes(narrView) && !onScreenPart.narrConfirm && !onScreenPart.narrDelete) {
      switchWorkspace(workspaceTab);
      return;
    }
    if (picking.now && !picking.now.liveEngine) switchWorkspace(workspaceTab);   // nothing to list behind the engines
    else if (narrView === 'custom') renderNarr('tones');
    else if (narrView === 'tones') renderNarr('voices');
    else if (narrView === 'engines' || narrView === 'langs' || narrView === 'library') renderNarr('voices');
    else if (narrView === 'charvideo') renderNarr('tracks');
    else if (narrView === 'trackvoice') { onScreenPart.narrVoiceChoice = null; renderNarr('card'); }
    else if (narrView === 'card' && (onScreenPart.narrConfirm || onScreenPart.narrDelete)) { onScreenPart.narrConfirm = null; onScreenPart.narrDelete = null; narrSel = 0; renderNarr('card'); }
    else if (narrView === 'face') renderNarr(facePlacing.narrFace?.from ?? 'tracks');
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
  // ── who is on screen (narration-on-screen.js) ──────────────────────────────
  const onScreenPart = createOnScreen({
    LIVE_URL, TTS, answered, applyLive, bridgeVoice, browserSynth, character, debugLog, editBase,
    ensureTrack, filmRow, instance, loadManifest, manifestFlavor, narrKey, narrSets, notesText,
    persistNarr, placement, playPause, playSlideFile, stopNarration, toast, toggleNarration,
    voicesOfDeck: live.voicesOfDeck,
    ...pickTone,
    get charProbed() { return charProbed; }, set charProbed(v) { charProbed = v; },
    get closeNarrPicker() { return closeNarrPicker; },
    get cornerSaid() { return cornerSaid; },
    get deckCorner() { return deckCorner; },
    get knownTracks() { return knownTracks; },
    get liveCfg() { return live.liveCfg; },
    get liveDraft() { return liveDraft; }, set liveDraft(v) { liveDraft = v; },
    get liveEngine() { return picking.roster.liveEngine; },
    get liveStylable() { return picking.roster.liveStylable; },
    get liveVoices() { return picking.roster.liveVoices; },
    set liveVoices(v) {
      // a voice added to the account is in both rosters, when they are one engine's
      if (picking.roster.liveEngine === live.liveEngine) live.liveVoices = v;
      picking.roster.liveVoices = v;
    },
    get micUnavailable() { return micUnavailable; },
    get narrEl() { return narrEl; },
    get narrReturn() { return narrReturn; },
    get narrRows() { return narrRows; },
    get narrSel() { return narrSel; }, set narrSel(v) { narrSel = v; },
    get narrSet() { return live.narrSet; }, set narrSet(v) { live.narrSet = v; },
    get narrView() { return narrView; },
    get narrating() { return live.narrating; },
    get openFacePlacement() { return openFacePlacement; },
    get openMicRecorder() { return openMicRecorder; },
    get previewBack() { return previewBack; }, set previewBack(v) { previewBack = v; },
    get refreshWritePreview() { return refreshWritePreview; },
    get regenerateLine() { return studio.regenerateLine; },
    get regenerateWorkspaceBeat() { return regenerateWorkspaceBeat; },
    get renderNarr() { return renderNarr; },
    get revoiceTrack() { return revoiceTrack; },
    get showMyFace() { return live.showMyFace; },
    get switchWorkspace() { return switchWorkspace; },
    get synthRecorder() { return synthRecorder; },
    get ttsSpend() { return ttsSpend; }, set ttsSpend(v) { ttsSpend = v; },
    get workspaceTab() { return workspaceTab; },
  });
  const {
    knownOf, readFaceTrack, syncCamera, dirKey, filmedOf, narrKnown, rememberTracks, useVoice,
    voiceName, armRevoice, driftOf, oddOf, driftWhy, engineName, fixAct, isMine, onScreen, openVoiceCard,
    revoiceWhy, voiceLine, LIBRARY_URL, ON_SCREEN, PREVIEW_DEFAULT, addLibraryVoice, applyCharacter,
    cardFacts, cardTags, chooseTrackVoice, confirmRevoice, deckLang, lipsFact, lipsRow, lipsStale,
    missingTrackVoice, nowSaid, onScreenRows, openLibrary, previewClip, previewSlide,
    rosterHasLangs, saveTrackVoice, slidesSaid, tagEls, voiceChars, recTop, updateLipsync,
    applySolo,
  } = onScreenPart;

  // ── Where… (FACE_LAYOUT) (narration-face.js) ────────────────────────────────
  const facePlacing = createFacePlacing({
    character, closeNarrPicker: (...a) => closeNarrPicker(...a), config, dirKey, editBase, filmedOf, footageEdits, instance, knownOf,
    manifests, narrKnown, narrSets, onBrowser, persistNarr, placement, placementEdits,
    rememberTracks, renderNarr: (...a) => renderNarr(...a), stopNarration, switchWorkspace: (...a) => switchWorkspace(...a), syncCamera, toast, useVoice,
    voiceName,
    get knownTracks() { return knownTracks; },
    get liveCfg() { return live.liveCfg; },
    get liveEngine() { return live.liveEngine; },
    get narrDelete() { return onScreenPart.narrDelete; }, set narrDelete(v) { onScreenPart.narrDelete = v; },
    get narrEl() { return narrEl; },
    get narrPaused() { return live.narrPaused; },
    get narrRows() { return narrRows; },
    get narrSel() { return narrSel; }, set narrSel(v) { narrSel = v; },
    get narrSet() { return live.narrSet; }, set narrSet(v) { live.narrSet = v; },
    get narrating() { return live.narrating; },
    get openRecordDialog() { return openRecordDialog; },
    get showMyFace() { return live.showMyFace; },
    get workspaceTab() { return workspaceTab; },
  });
  const {
    refreshWritePreview, cornerSaid, deckCorner, openFacePlacement, saveLiveRow, saveFace,
    CORNER_ORDER, cropControls, confirmDeleteVoice, voiceTail, armDeleteVoice, saveFootage,
    setWriteMode, canPreviewFace, toggleWritePreview,
  } = facePlacing;

  // ── the studio: the panel's workspace tabs (narration-studio.js) ──────────────
  const studio = createStudio({
    CORNER_ORDER, LIVE_TRACK, armRevoice, buildSteps, chapters, character, closeNarrPicker: (...a) => closeNarrPicker(...a), config,
    cornerSaid, cropControls, dirKey, driftOf, driftWhy, editBase, editReady, engineName,
    facePlacing, filmRow, filmedOf, fixAct, footageEdits, instance, isMine, knownOf, loadManifest,
    narrKnown, narrSets, notesDraftOf, notesSegs, notesText, onScreen, openFacePlacement, openVoiceCard,
    openWriting, persistNarr, placement, placementEdits, priorScripts, rangePicker,
    refreshWritePreview, rememberTracks, renderNarr: (...a) => renderNarr(...a), revoiceWhy, root, saveFace, saveLiveRow,
    scriptEdits, showFaceKey, slideFileUrl, stopNarration, syncCamera, toast, useVoice, voiceLine,
    voiceName, yourVoice: live.yourVoice, setYourVoice: live.setYourVoice, pickPerformer,
    slideLines: live.slideLines, savedLines: live.savedLines,
    get MIC_PREFS() { return MIC_PREFS; },
    get camAvailable() { return camAvailable; },
    get camProbe() { return camProbe; },
    get knownTracks() { return knownTracks; },
    get liveCfg() { return live.liveCfg; },
    get liveEngine() { return live.liveEngine; },
    get liveFound() { return live.liveFound; },
    get micPrefs() { return micPrefs; },
    get micUnavailable() { return micUnavailable; },
    get narrConfirm() { return onScreenPart.narrConfirm; }, set narrConfirm(v) { onScreenPart.narrConfirm = v; },
    get narrEl() { return narrEl; },
    get narrSet() { return live.narrSet; }, set narrSet(v) { live.narrSet = v; },
    get narrView() { return narrView; },
    get openMicRecorder() { return openMicRecorder; },
    get recorder() { return recorder; },
    get showMyFace() { return live.showMyFace; }, set showMyFace(v) { live.showMyFace = v; },
    get stitchSlideWav() { return stitchSlideWav; },
    get synthRecorder() { return synthRecorder; },
    get workspaceTab() { return workspaceTab; }, set workspaceTab(v) { workspaceTab = v; },
  });
  const {
    switchWorkspace, regenerateWorkspaceBeat, stopBeat, removePlaceHandle, SCREEN_SAID,
    workspacePresenter, workspaceVoice, workspaceScript, workspaceRecordMenu, sizeSaid, autoChoice,
    flushScript, beatNow,
  } = studio;

  // ── the narration panel (V) and the voice picker (N) (narration-panel.js) ────
  const panel = createPanel({
    CAPTION_SIZES, CORNER_ORDER, ENGINES_URL, LIBRARY_URL, LIVE_TRACK, MODEL_ENGINES, ON_SCREEN,
    PING_URL, PREVIEW_DEFAULT, SCREEN_SAID, VOICES_INSTALL_URL, addLibraryVoice, adoptBridge,
    answered, applyCharacter, applyLive, armDeleteVoice, armRevoice, autoChoice, beatNow, captions,
    cardFacts, cardTags, changeCaptionSize, changeNarrRate, chapters, character, chooseTrackVoice,
    commitNarrRow, confirmDeleteVoice, confirmRevoice, cornerSaid, cropControls, debugLog,
    deckCorner, deckLang, dirKey, donePanel, driftOf, oddOf, driftWhy, editBase, editReady, engineName,
    exportVideo, facePlacing, filmRow, filmedOf, fixAct, flushScript, footageEdits, forEngine,
    instance, isMine, knownOf, lipsFact, lipsRow, lipsStale, manifestFlavor, missingTrackVoice,
    narrBack, narrExpanded, narrKnown, narrSets, notesText, nowSaid, onBrowser, onScreen,
    onScreenRows, openFacePlacement, openLibrary, openVoiceCard, openWriting, persistNarr,
    placementEdits, previewClip, previewSlide, probeLive, rangePicker, readFaceTrack,
    refreshWritePreview, rememberTracks, removePlaceHandle, resizeWorkspace, revoiceWhy, root,
    rosterHasLangs, saveFace, saveLiveRow, saveTrackVoice, scriptEdits, selectNarrRow, showFaceKey,
    showRecordedBeat, sizeSaid, slidesSaid, stopBeat, stopBusyRows, stopNarration, studio,
    switchWorkspace, syncCamera, tagEls, toast, toggleCaptions, ...pickTone, useVoice, picking,
    voiceChars, voiceLine, voiceName, voiceTail, workspaceDock, workspacePresenter,
    workspaceRecordMenu, workspaceScript, workspaceVoice,
    get busyStops() { return busyStops; },
    get camProbe() { return camProbe; },
    get charProbed() { return charProbed; }, set charProbed(v) { charProbed = v; },
    get knownTracks() { return knownTracks; },
    get langDefaulted() { return onScreenPart.langDefaulted; }, set langDefaulted(v) { onScreenPart.langDefaulted = v; },
    get libArmed() { return onScreenPart.libArmed; }, set libArmed(v) { onScreenPart.libArmed = v; },
    get libLang() { return onScreenPart.libLang; },
    get libResult() { return onScreenPart.libResult; }, set libResult(v) { onScreenPart.libResult = v; },
    get libSearch() { return onScreenPart.libSearch; }, set libSearch(v) { onScreenPart.libSearch = v; },
    get liveCaveat() { return picking.roster.liveCaveat; },
    get liveCfg() { return picking.roster.liveCfg; },
    get liveDraft() { return liveDraft; }, set liveDraft(v) { liveDraft = v; },
    get liveEngine() { return picking.roster.liveEngine; },
    get liveFound() { return live.liveFound; },
    get liveLang() { return live.liveLang; },
    get liveMenu() { return picking.roster.liveMenu; }, set liveMenu(v) { picking.roster.liveMenu = v; },
    get liveModel() { return picking.roster.liveModel; },
    get livePing() { return live.livePing; }, set livePing(v) { live.livePing = v; },
    get liveStylable() { return picking.roster.liveStylable; },
    get liveVoices() { return picking.roster.liveVoices; },
    get micUnavailable() { return micUnavailable; },
    get narrCardOf() { return onScreenPart.narrCardOf; }, set narrCardOf(v) { onScreenPart.narrCardOf = v; },
    get narrConfirm() { return onScreenPart.narrConfirm; }, set narrConfirm(v) { onScreenPart.narrConfirm = v; },
    get narrDelete() { return onScreenPart.narrDelete; }, set narrDelete(v) { onScreenPart.narrDelete = v; },
    get narrEl() { return narrEl; }, set narrEl(v) { narrEl = v; },
    get narrFilter() { return onScreenPart.narrFilter; }, set narrFilter(v) { onScreenPart.narrFilter = v; },
    get narrFilterFocus() { return onScreenPart.narrFilterFocus; }, set narrFilterFocus(v) { onScreenPart.narrFilterFocus = v; },
    get narrLand() { return narrLand; }, set narrLand(v) { narrLand = v; },
    get narrPaused() { return live.narrPaused; },
    get narrRate() { return live.narrRate; },
    get narrReturn() { return narrReturn; }, set narrReturn(v) { narrReturn = v; },
    get narrRows() { return narrRows; }, set narrRows(v) { narrRows = v; },
    get narrSel() { return narrSel; }, set narrSel(v) { narrSel = v; },
    get narrSet() { return live.narrSet; }, set narrSet(v) { live.narrSet = v; },
    get narrView() { return narrView; }, set narrView(v) { narrView = v; },
    get narrVoiceChoice() { return onScreenPart.narrVoiceChoice; }, set narrVoiceChoice(v) { onScreenPart.narrVoiceChoice = v; },
    get narrating() { return live.narrating; },
    get openMicRecorder() { return openMicRecorder; },
    get previewAudio() { return onScreenPart.previewAudio; }, set previewAudio(v) { onScreenPart.previewAudio = v; },
    get previewBack() { return previewBack; }, set previewBack(v) { previewBack = v; },
    get previewOf() { return onScreenPart.previewOf; },
    get previewText() { return onScreenPart.previewText; }, set previewText(v) { onScreenPart.previewText = v; },
    get realignTrack() { return realignTrack; },
    get showMyFace() { return live.showMyFace; }, set showMyFace(v) { live.showMyFace = v; },
    get workspaceTab() { return workspaceTab; }, set workspaceTab(v) { workspaceTab = v; },
  });
  const {
    renderNarr, openNarrPicker, closeNarrPicker, commitCustomTone,
  } = panel;

  // ── the synthesized recorder (narration-synth-recorder.js) ─────────────────
  const synthRecorder = createSynthRecorder({
    bridgeVoice, buildSteps, character, config, debugLog, dirKey, downloadFromUrl, editBase,
    editReady, engineName, fetchLiveSentence, instance, liveCache, liveVoiceRequest, markerPause,
    missingTrackVoice, notesSegs, notesText, onBrowser, params, recTop, rememberTracks, renderNarr,
    root, sentenceKey, sentencePause, stepAudio, toast, updateLipsync, voiceName,
    get liveCfg() { return live.liveCfg; },
    get liveEngine() { return live.liveEngine; },
    get narrEl() { return narrEl; },
    get narrSet() { return live.narrSet; },
    get narrView() { return narrView; },
    get recTally() { return recTally; }, set recTally(v) { recTally = v; },
  });
  const {
    knownTracks, revoiceTrack, openRecordDialog, stitchSlideWav, realignTrack, closeRecordDialog,
    folderRow, noServerReason, pendingUseTrack, saveRecording, slidesWithNotes, startRecording,
    targetFor, useTrackRow, wireFolderRow, wireUseTrack, synthTarget,
  } = synthRecorder;

  // ── the your-voice recorder (narration-recorder.js) ─────────────────────────
  const recorder = createRecorder({
    buildSteps, chapters, character, closeRecordDialog, config, cropControls, debugLog, dirKey,
    editBase, editNotes, editReady, folderRow, instance, knownTracks, manifests, narrSets,
    noServerReason, notesDisplaySegs, notesDraftOf, notesSegs, notesText, openNarrPicker, overlays,
    params, pendingUseTrack, persistNarr, printMode, rangePicker, recTop, rememberTracks, root,
    runtime, saveFootage, saveRecording, slidesWithNotes, startRecording, switchWorkspace,
    syncCamera, targetFor, toast, toggleNarration, useTrackRow, wireFolderRow, wireUseTrack,
    fetchLiveSentence, stepAudio, voicesView: studio.voicesView, savedLines: live.savedLines,
    get narrEl() { return narrEl; },
    get narrSet() { return live.narrSet; }, set narrSet(v) { live.narrSet = v; },
    get narrating() { return live.narrating; },
    get recEl() { return synthRecorder.recEl; },
    get recRange() { return synthRecorder.recRange; }, set recRange(v) { synthRecorder.recRange = v; },
    get recView() { return synthRecorder.recView; },
    get workspaceTab() { return workspaceTab; },
    get writing() { return facePlacing.writing; },
  });
  const {
    micUnavailable, openMicRecorder, camAvailable, micPrefs, MIC_PREFS, camProbe,
  } = recorder;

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
    get writePreviewOn() { return facePlacing.writePreviewOn; },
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
      const own = live.narrSet?.live ? live.voicesOfDeck() : null;
      if (own) {
        // A deck with voices (DIALOGUE) is exported from the lines saved with
        // it, each in its own voice: the request names no voice, which leaves
        // `decklight video` its own way for such a deck, the joined track,
        // saved first where it is out of step. Never the picker's one voice.
        who = own.map((v) => v.name).join(', ');
        voice = { kind: 'voices' };
        notes.push({ text: 'each line in its own voice · lines not saved with the deck yet are saved first' });
      } else if (live.narrSet?.live) {
        who = `${live.liveCfg.voice} · AI voice`;
        nolips = -1;   // every clip is new: its lip-sync is made with it
        if (bridge && live.liveEngine) {
          const dir = synthTarget(tracks);
          voice = { kind: 'live', engine: live.liveEngine, model: live.liveModel, voice: live.liveCfg.voice, style: liveStyle(), dir };
          const every = Array.from({ length: instance.state.totalSlides }, (_, i) => i + 1);
          notes.push({ text: `Fix and export saves missing narration in ${dir}/ · up to ${voiceChars(every).toLocaleString()} characters on ${engineName(live.liveEngine)}` });
        } else {
          notes.push({ warn: true, text: onBrowser() ? "the browser's own voice cannot go in a video · it will be silent"
            : 'the voice service is not answering · the video will be silent' });
        }
      } else if (live.narrSet) {
        const t = tracks.find((x) => dirKey(x.dir) === dirKey(live.narrSet.dir));
        // the voice by its name: "My voice" says whose it is without a tag after it
        who = isMine(live.narrSet) ? voiceName(live.narrSet) : `${voiceName(live.narrSet)} · AI voice`;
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
            const set = live.narrSet;
            if (isMine(set)) {
              const why = micUnavailable();
              if (!why) fix = { go: 'Record them…', run: () => openMicRecorder({ dir: dirKey(set.dir), label: set.label, only: gaps }) };
            } else if (!revoiceWhy(set)) {
              fix = { go: 'Regenerate them…', run: () => { openNarrPicker('tracks'); armRevoice(set, gaps); } };
            }
          }
        } else {
          notes.push({ warn: true, text: live.narrSet.manifest ? 'a voice hosted elsewhere cannot go in a video · it will be silent'
            : 'this voice has no whole-slide recordings to make a video from · it will be silent' });
        }
      } else {
        // Nobody chosen is not the same as nothing to choose: an older deck
        // with recordings beside it says so, with the way to pick one
        const saved = tracks.filter((x) => x.manifest || x.renders).length;
        if (saved || (bridge && live.liveEngine)) {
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
      if (shown === 'cartoon' && nolips && synthRecorder.visemesWhy) {
        // said before the click: without Rhubarb the mouth is read from the voice, less exactly
        notes.push({ text: `the character's lip-sync is read from the voice, less exactly than Rhubarb would · ${synthRecorder.visemesWhy} · set it up once: decklight setup face --rhubarb <path>` });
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
        said: silent && who !== 'Nobody' && !live.narrSet ? who : `${who} · ${seen}`,
        face: own || shown === 'camera' || shown === 'cartoon' ? 'on' : 'off',
        character: !own && shown === 'cartoon' ? 'viseme' : 'off',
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
      if (!live.liveFound && !onBrowser()) { toast('no live voice to hear it with — open the deck with: decklight <deck.html>', TOAST.normal); return; }
      const was = onScreenPart.previewText;
      onScreenPart.previewText = String(text ?? '');
      try { previewClip({ voice: live.liveCfg.voice, style: liveStyle() }, btn); } finally { onScreenPart.previewText = was; }
    },
    notesSegs, notesDraftOf,
    /** A slide's beats for the transcript: `notesSegs`, with speaker labels when the deck asks (DIALOGUE). */
    transcriptSegs: (sl) => labelledSegs(sl),
    /** Everything the engine's chrome, palette and debug panel read back. */
    status: () => ({
      narrating: live.narrating,
      paused: live.narrPaused,
      rate: live.narrRate,
      captionsOn: captions.isOn(),
      track: live.narrSet,
      filmedSlides: live.showMyFace ? knownOf(live.narrSet)?.faces ?? [] : [],
      live: !!live.narrSet?.live,
      voice: live.liveCfg.voice,
      tone: live.liveCfg.tone,
      hasTracks: narrSets.length > 0,
      // Is the voice in play? ⎵ asks this before deciding whether the key is
      // the narration's or the deck's — so it can never be a promise, and it is
      // deliberately NOT "does this deck have narration": see voiceInPlay.
      voiceInPlay: voiceInPlay(),
      spend: ttsSpend,
    }),
  };
}
