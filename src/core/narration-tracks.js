// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Manifest tracks, SPEC PRESENTING: the recorded narrations a deck names,
// loaded, chosen and played slide by slide. Part of the narration
// (createNarration, narration.js), which hands it the context below.

import { TIMER, TOAST } from './durations.js';
import { segmentFileIndex } from './narration.js';
import { deckFetch } from './session.js';
import {
  expiryState, manifestSegmentUrl, manifestSlideUrl, resignCommand, stampOf, timeLeft,
} from './voicetrack.js';

/**
 * @typedef {object} TracksContext
 * @property {*} advanceFrom
 * @property {*} browserSynth
 * @property {*} bufferGen (read and written: a live getter/setter)
 * @property {*} buildSteps
 * @property {*} chainActive (read and written: a live getter/setter)
 * @property {*} chainGen (read and written: a live getter/setter)
 * @property {*} character
 * @property {*} debugLog
 * @property {*} END_OF_TALK
 * @property {*} fillLiveBuffer
 * @property {*} instance
 * @property {*} knownOf (read live: a getter)
 * @property {*} LIVE_LOOKAHEAD
 * @property {*} LIVE_TRACK
 * @property {*} liveCache
 * @property {*} liveCfg (read live: a getter)
 * @property {*} liveFound (read live: a getter)
 * @property {*} liveLeft
 * @property {*} modeNow
 * @property {*} narrating (read and written: a live getter/setter)
 * @property {*} narrationHolds
 * @property {*} narrationUsedHere (read live: a getter)
 * @property {*} narrAudio (read and written: a live getter/setter)
 * @property {*} narrAudioAt (read and written: a live getter/setter)
 * @property {*} narrEl (read live: a getter)
 * @property {*} narrPaused (read and written: a live getter/setter)
 * @property {*} narrRate (read live: a getter)
 * @property {*} narrSet (read and written: a live getter/setter)
 * @property {*} narrSets
 * @property {*} narrView (read live: a getter)
 * @property {*} notesSegs
 * @property {*} notesText
 * @property {*} onBrowser
 * @property {*} onScreenPart (read live: a getter)
 * @property {*} playLive
 * @property {*} positionKey
 * @property {*} probeLive
 * @property {*} readFaceTrack (read live: a getter)
 * @property {*} recordedBeat (read and written: a live getter/setter)
 * @property {*} refreshWritePreview (read live: a getter)
 * @property {*} renderNarr (read live: a getter)
 * @property {*} segGen (read and written: a live getter/setter)
 * @property {*} sentenceKey
 * @property {*} showRecordedBeat
 * @property {*} stepSentences
 * @property {*} stopLiveClip
 * @property {*} syncCamera (read live: a getter)
 * @property {*} syncSoundBtn
 * @property {*} toast
 * @property {*} toggleNarrPause
 * @property {*} upcomingSentences
 * @property {*} updateCaption (read live: a getter)
 * @property {*} voicesOfDeck
 * @property {*} wholeTrack
 * @property {*} warnSegOverflow
 */

/** @param {TracksContext} nx */
export function createTracks(nx) {
  const {
    END_OF_TALK, LIVE_LOOKAHEAD, LIVE_TRACK, advanceFrom, browserSynth, buildSteps, character,
    debugLog, fillLiveBuffer, instance, liveCache, liveLeft, modeNow, narrSets,
    narrationHolds, notesSegs, notesText, onBrowser, playLive, positionKey, probeLive, sentenceKey,
    showRecordedBeat, stepSentences, stopLiveClip, syncSoundBtn, toast, toggleNarrPause,
    upcomingSentences, warnSegOverflow,
  } = nx;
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
        .then(() => { if (nx.narrEl && nx.narrView === 'tracks') nx.renderNarr('tracks'); });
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
    const track = nx.narrSet;
    if (track?.dir && !nx.knownOf(track)) {
      await nx.readFaceTrack(track);
      if (track !== nx.narrSet) return false;
    }
    nx.syncCamera();
    if (!nx.narrSet || nx.narrSet.live || !nx.narrSet.manifest) {
      loaded = null;
      drivesBuilds = resolveDrivesBuilds();
      return true;
    }
    if (loaded?.track !== nx.narrSet) {
      try {
        loaded = { track: nx.narrSet, data: await loadManifest(nx.narrSet.manifest) };
      } catch (e) {
        loaded = null;
        stopNarration(`🔇 could not load the voice list for “${nx.narrSet.label}”`
          + ` (${nx.narrSet.manifest} — ${e.message}) — auto-advance stopped`);
        return false;
      }
    }
    const exp = expiryState(loaded.data);
    if (exp.expired) {
      stopNarration(`🔇 the signed voices for “${nx.narrSet.label}” expired ${stampOf(exp.at)}`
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
    if (!nx.narrSet || nx.narrSet.live) return false;
    if (nx.narrSet.segments === false) return false;
    if (nx.narrSet.manifest) {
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
    return nx.narrSet.segments === true;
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
        url: bundledAudio(nx.narrSet.manifest
          ? manifestSegmentUrl(loaded?.data, nx.narrSet.manifest, sl, n)
          : `${nx.narrSet.dir}/slide-${String(sl).padStart(2, '0')}-${String(n).padStart(2, '0')}.${nx.narrSet.ext ?? 'm4a'}`),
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
  function slideFileUrl(n, track = nx.narrSet, manifest = loaded?.data) {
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
      if (nx.narrating) stopNarration();
      return;
    }
    if (!nx.narrSet) return;
    if (nx.narrSet.live) return playLive();
    nx.bufferGen++;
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
  function playWholeSlide({ selfDriving = false, gen = nx.segGen } = {}) {
    const sl = instance.state.slide, step = instance.state.step;
    // A slide with nothing to say has no file, and that is NOT a failure: the
    // pre-render tool only emits audio for slides that have notes (the showcase
    // is 30 slides and 20 clips). Warning here would fire ten times on a deck
    // that is behaving perfectly — so only a slide that SHOULD speak can complain.
    if (!notesText(sl)) { nx.narrAudio?.pause(); return; }
    const file = slideFileUrl(sl);
    // a manifest is the authority on what exists: no entry, nothing to play
    if (!file) { nx.narrAudio?.pause(); return; }
    nx.narrAudio ??= new Audio();
    // same hygiene as the live chain: the element is shared, and a live
    // sentence's onended must not be resolved by a recorded slide finishing
    nx.narrAudio.onended = null;
    nx.narrAudio.onerror = null;
    nx.narrAudio.src = file;
    nx.narrAudioAt = positionKey();
    nx.narrAudio.playbackRate = nx.narrRate;
    nx.recordedBeat = { track: nx.narrSet, slide: sl, segment: null, url: file, beat: step + 1 };
    showRecordedBeat();
    if (character.mode !== 'off') {
      // no clips beside the track? the bridge starts on the next slide's now
      const next = sl < instance.state.totalSlides && notesText(sl + 1) ? slideFileUrl(sl + 1) : null;
      character.prefetchFiles(nx.narrSet, sl, [file, next].filter(Boolean));
    }
    if (selfDriving) {
      // The generation the CALLER was on, not the one this reads when the file
      // ends: navigation during playback bumps segGen, and an advance armed
      // before it must not fire after it.
      nx.narrAudio.onended = () => { if (gen === nx.segGen) advanceFrom(sl, step, { mode: 'file', endOfSlide: true }); };
    }
    // The same split playRecorded makes: NotAllowedError is autoplay policy
    // and a click fixes it; any other rejection is the SOURCE failing, and
    // telling somebody to click the deck at a missing file sends them to fix
    // the wrong thing. onerror usually reports source failures first — the
    // dedupe keeps one failure from toasting twice.
    let saidFailed = false;
    nx.narrAudio.onerror = () => { saidFailed = true; fileFailed(sl, file); };
    // Navigating while paused stays paused: the file is parked on the new
    // slide, and ⎵ starts it (#925). The other two paths hold at their gates.
    if (nx.narrPaused) return;
    nx.narrAudio.play().catch((e) => {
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
    const exp = nx.narrSet?.manifest ? expiryState(loaded?.data) : null;
    if (exp?.at) {
      // A SIGNED file that will not load is the clock running out — a 403 for
      // a lapsed or revoked signature. A media element never reports the
      // status, so the deck cannot prove it; what it CAN do is stop (the
      // voice is the clock) and name the one command that fixes the only
      // cause worth naming.
      debugLog('narr', 'signed url failed — a media element cannot report the status');
      stopNarration(`🔇 slide ${sl} of “${nx.narrSet.label}” would not load`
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
    const gen = ++nx.segGen;
    if (!notesText(sl)) {
      if (narrationHolds(sl)) { debugLog('narr', `hold on slide ${sl} — manual advance`); return; }
      // nothing to say on this slide at all — skip it after a short beat
      setTimeout(() => {
        if (gen !== nx.segGen || !nx.narrating || modeNow() !== 'file') return;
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
      setTimeout(() => { if (gen === nx.segGen) advanceFrom(sl, step, { mode: 'file' }); }, 600);
      return;
    }
    const stale = () => gen !== nx.segGen || !nx.narrating || modeNow() !== 'file'
      || instance.state.slide !== sl || instance.state.step !== step;
    nx.chainGen = gen;
    nx.chainActive = true;
    try {
      for (let i = 0; i < files.length; i++) {
        while (nx.narrPaused) { // P holds the chain between segments too
          if (stale()) return;
          await new Promise((r) => setTimeout(r, TIMER.pausePoll));
        }
        if (stale()) return;
        nx.narrAudio ??= new Audio();
        nx.recordedBeat = { track: nx.narrSet, slide: sl, segment: files[i].file, url: files[i].url, beat: step + 1 };
        showRecordedBeat();
        if (i === 0 && character.mode !== 'off') character.prefetchFiles(nx.narrSet, sl, upcomingFiles(sl, step));
        // both cleared before the src moves — see playLive
        nx.narrAudio.onended = null;
        nx.narrAudio.onerror = null;
        nx.narrAudio.src = files[i].url;
        nx.narrAudioAt = positionKey();
        nx.narrAudio.playbackRate = nx.narrRate;
        const how = await new Promise((done) => {
          nx.narrAudio.onended = () => done('ended');
          // `error` is the ONLY 404 signal a media element gives — it cannot
          // report an HTTP status — and it is raced against play() because a
          // resolved play() does not mean anything was heard.
          nx.narrAudio.onerror = () => done('error');
          // A rejected play() is two different failures wearing one shape:
          // NotAllowedError is autoplay policy (fixable with a click), and
          // anything else is the source itself, which is the missing-file path.
          nx.narrAudio.play().catch((e) => done(e?.name === 'NotAllowedError' ? 'blocked' : 'error'));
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
      if (nx.chainGen === gen) nx.chainActive = false;
    }
  }
  // the one teardown: V, and the bridge giving up, must leave the same state
  function stopNarration(msg = 'narration off') {
    nx.narrating = false;
    nx.onScreenPart.previewOf = null;
    nx.segGen++; // cancel any pending silent-beat advance
    nx.bufferGen++;  // stop the lookahead loop
    stopLiveClip();
    liveCache.protect([]);
    liveCache.abortPending();
    nx.narrPaused = false;
    nx.narrAudio?.pause();
    if (onBrowser()) browserSynth()?.cancel();
    character.stop();
    character.presence?.(null);   // a dialogue's voices hand the screen back (DIALOGUE)
    // The live voice OWNS the caption bar while it speaks (updateCaption blanks
    // it and the sentence chain fills it) — so when the voice goes, for any
    // reason, the bar has to be handed back. It used to keep whatever the chain
    // left: the last sentence spoken, or nothing at all when the bridge failed
    // before its first clip — captions on, a slide full of notes, and an empty
    // bar until the next navigation.
    nx.updateCaption();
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
    if (nx.narrating) return toggleNarrPause();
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
  const voiceInPlay = () => nx.narrating || nx.narrPaused || !!nx.narrSet;
  /** The deck's own voice, for a gesture that is itself the choice (playDefault, below; the hint). */
  function playDefaultVoice() {
    if (nx.narrating) return toggleNarration();   // the button stops it too
    if (!nx.narrSet) {
      nx.narrSet = narrSets[0] ?? (nx.liveFound ? LIVE_TRACK : null);
      nx.refreshWritePreview();
    }
    if (nx.narrSet) toggleNarration();
  }
  async function toggleNarration() {
    if (!instance.state.totalSlides && !nx.narrating) return;
    // V is the picker now, so a deck with nothing chosen says so rather than
    // silently opening a different overlay than the key advertises.
    if (!nx.narrSet) {
      toast(nx.voicesOfDeck() ? 'sound is off — V, then Sound on'
        : narrSets.length || nx.liveFound
          ? 'no voice chosen — V picks one'
          : 'no narration here — V shows what is available');
      return;
    }
    if (nx.narrating) return stopNarration();
    // However the voice was started — V, the touch sound button, the pill, the
    // ?voiceover gesture — this viewer now knows the deck talks. The hint has
    // done its job here, for good.
    nx.narrationUsedHere();
    // Ask the bridge who it is BEFORE speaking, not just when the picker opens:
    // the saved voice may belong to another engine entirely, and finding that
    // out from a failed sentence is finding out too late. One request, ever —
    // probeLive caches the promise — and a bridge that does not answer just
    // leaves the built-in roster in place, exactly as before.
    if (nx.narrSet.live && !liveLeft(instance.state.slide, instance.state.step)) {
      toast(instance.state.slide >= instance.state.totalSlides
        ? 'nothing left to say — this is the end of the talk · ← goes back, Home starts over'
        : 'nothing left to say from here — the rest of the deck has no notes', TOAST.read);
      return;
    }
    if (nx.narrSet.live) await probeLive();
    // a deck with voices that can only play its listed joined track whole (a
    // bundle opened from disk): for this visit, and never saved as a choice
    if (nx.narrSet.live) {
      const whole = await nx.wholeTrack();
      if (whole) nx.narrSet = whole;
    }
    // and the recorded equivalent: a manifest track's file list and its
    // signatures are settled before the first clip, not discovered by it
    if (!await ensureTrack()) return;
    nx.narrating = true;
    // a deck with voices is heard in them, each line in its own (DIALOGUE): not in the picker's voice
    const own = nx.narrSet.live ? nx.voicesOfDeck() : null;
    const what = own ? `${own.length} voice${own.length === 1 ? '' : 's'}: ${own.map((v) => v.name).join(', ')}`
      : nx.narrSet.live ? `⚡ ${nx.liveCfg.voice} · ${nx.liveCfg.tone}` : nx.narrSet.label;
    toast(`🔊 ${what} — ⎵ pauses · V picks`);
    debugLog('narr', `on — ${what}`);
    playSlideFile();
    syncSoundBtn();
  }
  // A paused chain is parked before it starts the next clip. The overlay
  // still follows navigation, including builds on a whole-slide track.
  function placePausedCharacter() {
    if (!nx.narrPaused || character.mode === 'off') return;
    const { slide, step } = instance.state;
    character.placeAt(slide, step + 1);
  }

  instance.on('notes', ({ slide }) => {
    const window = nx.narrating && nx.narrSet?.live ? upcomingSentences(LIVE_LOOKAHEAD).map((parts) => sentenceKey(...parts)) : [];
    liveCache.protect(window);
    liveCache.invalidate((slot, key) => {
      const [sl, step, i] = slot.split(':').map(Number);
      if (sl !== slide) return false;
      const text = stepSentences(sl, step)[i];
      // the key names the voice, so a clip of a voice that no longer says it is stale too
      return text === undefined || key !== sentenceKey(sl, step, i, text);
    });
    if (nx.narrating && nx.narrSet?.live) fillLiveBuffer();
  });
  instance.on('slide', () => {
    if (!nx.narrating) return;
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
    if (!nx.narrating) return;
    placePausedCharacter();
    if (nx.narrSet?.live) playLive();
    else if (drivesBuilds) playRecorded();
  });

  return {
    loadManifest,
    playSlideFile,
    stopNarration,
    playDefaultVoice,
    ensureTrack,
    manifestFlavor,
    playPause,
    toggleNarration,
    manifests,
    slideFileUrl,
    voiceInPlay,
    bundledAudio,
  };
}
