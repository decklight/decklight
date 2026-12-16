// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The synthesized recorder, SPEC PRESENTING: Generate an AI recording of the
// deck with the current live voice or tone, slide files stitched from the
// sentence cache, and the recorded-track folders it writes and reuses. Part
// of the narration (createNarration, narration.js), which hands it the
// context below.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { escapeHtml } from '../../shared/escape.mjs';
import { stripAudioTags } from '../../shared/sentences.mjs';
import { deckVoices } from '../../shared/voice-marks.mjs';
import { concatTimelines } from './character.js';
import { TOAST } from './durations.js';
import { html, raw } from './html.js';
import {
  clipTallyLine, fmtTime, proposeTrack, segmentFileIndex, silencePcm, stitchWav,
} from './narration.js';
import { closeOnBackdrop, mountOverlay } from './overlay.js';
import { rangeLabel } from './ranges.js';
import { deckFetch } from './session.js';
import { failureReason, notSavedLine, retrying, slidesPhrase } from './take-retry.js';
import { UNDO_CHORD } from './undo-chord.js';

/**
 * @typedef {object} SynthRecorderContext
 * @property {*} bridgeVoice
 * @property {*} buildSteps
 * @property {*} character
 * @property {*} config
 * @property {*} debugLog
 * @property {*} dirKey
 * @property {*} downloadFromUrl
 * @property {*} editBase
 * @property {*} editReady
 * @property {*} engineName
 * @property {*} fetchLiveSentence
 * @property {*} instance
 * @property {*} liveCache
 * @property {*} liveCfg (read live: a getter)
 * @property {*} liveEngine (read live: a getter)
 * @property {*} liveVoiceRequest
 * @property {*} markerPause
 * @property {*} missingTrackVoice
 * @property {*} narrEl (read live: a getter)
 * @property {*} narrSet (read live: a getter)
 * @property {*} narrView (read live: a getter)
 * @property {*} notesSegs
 * @property {*} notesText
 * @property {*} onBrowser
 * @property {*} params
 * @property {*} recTally (read and written: a live getter/setter)
 * @property {*} recTop
 * @property {*} rememberTracks
 * @property {*} renderNarr
 * @property {*} root
 * @property {*} sentenceKey
 * @property {*} sentencePause
 * @property {*} stepAudio
 * @property {*} toast
 * @property {*} updateLipsync
 * @property {*} voiceName
 */

/** @param {SynthRecorderContext} nx */
export function createSynthRecorder(nx) {
  const {
    bridgeVoice, buildSteps, character, config, debugLog, dirKey, downloadFromUrl, editBase,
    editReady, engineName, fetchLiveSentence, instance, liveCache, liveVoiceRequest, markerPause,
    missingTrackVoice, notesSegs, notesText, onBrowser, params, recTop, rememberTracks, renderNarr,
    root, sentenceKey, sentencePause, stepAudio, toast, updateLipsync, voiceName,
  } = nx;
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
        ${html`<div class="rec-line">${nx.liveCfg.voice} · ${nx.liveCfg.tone}${nx.liveEngine ? html` · ${engineName(nx.liveEngine)}` : ''}</div>`}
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
        ? html`saved as ${names} in <code>${dir}/</code>, next to the deck`
        : `saved as ${names} to your downloads — ${noServerReason()}`;
      const seg = data.segmented ? ', segments: true' : '';
      const next = dir
        ? html`Set <code>narration: { files: '${dir}', ext: 'wav'${seg} }</code> to play them back without the bridge — <code>decklight bundle</code> picks the folder up from there.`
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
      dialogueOut = Array.isArray(j?.dialogue?.out) ? j.dialogue.out : [];
      return Array.isArray(j?.tracks) ? j.tracks : [];
    } catch { return []; }
  }
  // why this machine cannot make the drawn character's lip-sync (the server says, with the tracks), or null
  let visemesWhy = null;
  // the joined track's beats out of step (DIALOGUE), one nobody can say yet among them
  let dialogueOut = [];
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
    const engine = mine ? null : nx.liveEngine;   // adoptBridge keeps this current
    const voice = mine ? null : nx.liveCfg?.voice;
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
      // …or, in a deck in several voices, the folder of its first recorded
      // voice: that is the part you record (SPEC DIALOGUE)
      const own = deckVoices(config?.narration)?.find((v) => v.dir && plainFolder(v.dir));
      if (own) return at(own.dir, tracks.some((t) => t.dir === own.dir) ? 'refresh' : 'new');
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
    const same = tracks.find((t) => t.manifest && t.engine === nx.liveEngine && t.voice && t.voice === nx.liveCfg.voice);
    return same ? same.dir : proposeTrack({ engine: nx.liveEngine, voice: nx.liveCfg.voice, root: tracksRoot }, tracks.map((t) => t.dir)).dir;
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
  async function saveRecording(slide, kind, blob, dir, seg = null, turn = null) {
    if (dir) {
      try {
        const r = await deckFetch(`${dir.base}${EDIT_ROUTES.postNarrationRecord.path}?slide=${slide}&kind=${kind}`
          + (seg == null ? '' : `&seg=${seg}`)
          + (turn == null ? '' : `&turn=${turn}`)
          + `&dir=${encodeURIComponent(dir.name)}`, { method: 'POST', body: blob });
        if ((await r.json())?.ok) return true;
      } catch { /* server gone mid-recording — the browser still gets the file */ }
    }
    const name = `slide-${String(slide).padStart(2, '0')}`
      + (seg == null ? '' : `-${String(seg).padStart(2, '0')}`)
      + (turn == null ? '' : `-t${turn}`)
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
      ? html`<div class="rec-line rec-warn">${t.files} file(s) are already in`
        + html` <code>${target.dir}/</code>${t.voice ? html` (${t.voice})` : ''}`
        + ' and will be replaced.</div>'
      : '';
    const n = mine ? (t.slides?.length ?? t.files) : 0;
    const note = mine
      ? `${n} slide${n === 1 ? '' : 's'} already there: the ones you record again are replaced, the rest kept`
      : t ? '' : 'a new folder';
    return String(html`<div class="rec-line rec-folder"><label>saved next to the deck in
      <input class="rec-dir" value="${target.dir}" spellcheck="false"
             aria-label="folder to record into"></label>${note ? html`<span class="rec-folder-note">${note}</span>` : ''}</div>${raw(clash)}`);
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
    if (nx.narrEl && nx.narrView === 'tracks') renderNarr('tracks');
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
        const implicit = live.engine === 'elevenlabs' && nx.liveCfg.defaultVoice;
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
    const tally = nx.recTally = { seen: new Set(), reused: 0, sent: 0, cost: 0 };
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
      nx.recTally = null;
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
    if (!nx.narrSet?.live && !nx.liveEngine) { toast('choose an AI voice first · V → Who speaks → More AI voices…'); return; }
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
    nx.recTally = null;   // …and its tally: a cancelled take has nothing to report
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

  return {
    knownTracks,
    revoiceTrack,
    openRecordDialog,
    stitchSlideWav,
    realignTrack,
    closeRecordDialog,
    folderRow,
    noServerReason,
    pendingUseTrack,
    saveRecording,
    slidesWithNotes,
    startRecording,
    targetFor,
    useTrackRow,
    wireFolderRow,
    wireUseTrack,
    synthTarget,
    get recEl() { return recEl; },
    set recEl(v) { recEl = v; },
    get recRange() { return recRange; },
    set recRange(v) { recRange = v; },
    get recRun() { return recRun; },
    set recRun(v) { recRun = v; },
    get recView() { return recView; },
    set recView(v) { recView = v; },
    get visemesWhy() { return visemesWhy; },
    get dialogueOut() { return dialogueOut; },
    set visemesWhy(v) { visemesWhy = v; },
  };
}
