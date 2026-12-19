// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The your-voice recorder, SPEC PRESENTING: record YOUR OWN voice, one
// [click] beat at a time. Its parts are modules of their own (the plan card,
// the microphone check, the camera), built here. Part of the narration
// (createNarration, narration.js), which hands it the context below.

import { clickCounts } from '../../shared/click-match.mjs';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { escapeHtml } from '../../shared/escape.mjs';
import { CLICK_MARK, writtenMarks } from '../../shared/sentences.mjs';
import { beatPerformers, deckVoices } from '../../shared/voice-marks.mjs';
import { notesTurnsOf } from './narration-notes.js';
import { TOAST } from './durations.js';
import { slideBody, slideTitle } from './finder.js';
import { createCamera } from './narration-camera.js';
import { createMicCheck } from './narration-mic-check.js';
import { createPlanCard } from './narration-plan-card.js';
import { workspaceButton, workspaceGroup } from './narration-workspace.js';
import {
  beatSpan, floatToPcm16, micWhy, narrationTracks, notesWithBeat, recordPlan, stitchWav, wavPcm,
} from './narration.js';
import { closeOnBackdrop, isImeKey, mountOverlay } from './overlay.js';
import { readJson } from './prefs.js';
import { rangeLabel } from './ranges.js';
import { deckFetch } from './session.js';
import { UNDO_CHORD } from './undo-chord.js';

/**
 * @typedef {object} RecorderContext
 * @property {*} buildSteps
 * @property {*} chapters
 * @property {*} character
 * @property {*} closeRecordDialog
 * @property {*} config
 * @property {*} cropControls
 * @property {*} debugLog
 * @property {*} dirKey
 * @property {*} editBase
 * @property {*} editNotes
 * @property {*} editReady
 * @property {*} folderRow
 * @property {*} instance
 * @property {*} knownTracks
 * @property {*} manifests
 * @property {*} narrating (read live: a getter)
 * @property {*} narrEl (read live: a getter)
 * @property {*} narrSet (read and written: a live getter/setter)
 * @property {*} narrSets
 * @property {*} noServerReason
 * @property {*} notesDisplaySegs
 * @property {*} notesDraftOf
 * @property {*} notesSegs
 * @property {*} notesText
 * @property {*} openNarrPicker
 * @property {*} overlays
 * @property {*} params
 * @property {*} pendingUseTrack
 * @property {*} persistNarr
 * @property {*} printMode
 * @property {*} rangePicker
 * @property {*} recEl (read live: a getter)
 * @property {*} recRange (read and written: a live getter/setter)
 * @property {*} recTop
 * @property {*} recView (read live: a getter)
 * @property {*} rememberTracks
 * @property {*} root
 * @property {*} runtime
 * @property {*} saveFootage
 * @property {*} saveRecording
 * @property {*} slidesWithNotes
 * @property {*} startRecording
 * @property {*} switchWorkspace
 * @property {*} syncCamera
 * @property {*} targetFor
 * @property {*} toast
 * @property {*} toggleNarration
 * @property {*} useTrackRow
 * @property {*} wireFolderRow
 * @property {*} wireUseTrack
 * @property {*} fetchLiveSentence
 * @property {*} voicesView
 * @property {*} savedLines
 * @property {*} stepAudio
 * @property {*} workspaceTab (read live: a getter)
 * @property {*} writing (read live: a getter)
 */

/** @param {RecorderContext} nx */
export function createRecorder(nx) {
  const {
    buildSteps, chapters, character, closeRecordDialog, config, cropControls, debugLog, dirKey,
    editBase, editNotes, editReady, folderRow, instance, knownTracks, manifests, narrSets,
    noServerReason, notesDisplaySegs, notesDraftOf, notesSegs, notesText, openNarrPicker, overlays,
    params, pendingUseTrack, persistNarr, printMode, rangePicker, recTop, rememberTracks, root,
    runtime, saveFootage, saveRecording, slidesWithNotes, startRecording, switchWorkspace,
    syncCamera, targetFor, toast, toggleNarration, useTrackRow, wireFolderRow, wireUseTrack,
    fetchLiveSentence, stepAudio,
  } = nx;

  // ── your part of a dialogue (SPEC DIALOGUE) ────────────────────────────────
  // Recording into the folder of one recorded voice of a deck in several
  // voices records that voice's beats only. At another voice's beat the deck
  // steps, its line plays (its take, else the live voice) and shows greyed,
  // and the take goes on at yours.
  /** The voice of the deck whose folder `dir` is, as `{ id, name }`, or null. */
  let micVoice = null;   // the part selected in Record, before a first take gives it a folder
  function partOf(dir) {
    const voices = deckVoices(config?.narration);
    const v = voices?.find((x) => (micVoice ? x.id === micVoice : dir && x.dir && dirKey(x.dir) === dirKey(dir)));
    return v ? { id: v.id, name: v.name ?? v.id, voices } : null;
  }
  /**
   * The beats of slide `sl` a take into folder `dir` walks: every beat, or in
   * your part of a dialogue every beat with the other voices' marked
   * (`partner`: the name said on the card), and none for a slide where you say
   * nothing.
   */
  function partPlan(sl, dir) {
    const plan = recordPlan(notesSegs(sl), buildSteps(sl), notesDisplaySegs(sl));
    const part = partOf(dir);
    if (!part) return plan;
    const who = performersOfSlide(sl, part.voices);
    const turns = notesTurnsOf(instance._sections?.[sl - 1]?.querySelector('aside.notes'), part.voices);
    const partner = (b, p) => (p && p.said !== part.id ? { ...b, partner: p.entry.name ?? p.said } : b);
    // a beat in turns is read turn by turn (DIALOGUE): yours are each a take
    // of their own (`turn`), the others' play between them
    const marked = plan.flatMap((b) => (turns[b.seg]
      ? turns[b.seg].map((t, j) => partner({ ...b, turn: j + 1, text: t.text }, t))
      : [partner(b, who[b.seg])]));
    return marked.some((b) => !b.partner) ? marked : [];
  }
  /** The file a turn of slide `sl` is saved as: `slide-NN-KK-tT.wav` (DIALOGUE). */
  const turnName = (sl, b) => `slide-${String(sl).padStart(2, '0')}-${String(b.file ?? 1).padStart(2, '0')}-t${b.turn}.wav`;
  /** A line of a plan that is a whole beat of yours: what a slide's beat files and face are made of. */
  const ownBeat = (b) => !b.partner && !b.turn;
  /** The plan card's word on it: whose part this take records. */
  function partLine(target) {
    const part = partOf(target?.dir);
    return part ? `<div class="rec-line rec-part">You record <strong>${escapeHtml(part.name)}</strong>'s part: the other voices' lines play in between, greyed, and are not recorded.</div>` : '';
  }
  /** Who says each ⟨CLICK⟩ segment of slide `sl`, per beatPerformers. */
  const performersOfSlide = (sl, voices) => beatPerformers(instance._sections?.[sl - 1]?.querySelector('aside.notes')?.innerHTML ?? '', voices) ?? [];
  let partnerAudio = null;
  /** Stop the partner's line that is playing, if any. */
  function stopPartner() {
    if (partnerAudio) { partnerAudio.onended = partnerAudio.onerror = null; partnerAudio.pause(); partnerAudio = null; }
  }
  /** Play one clip to its end: true when it played, false when it could not. */
  function playClip(src, run) {
    return new Promise((done) => {
      stopPartner();
      const a = partnerAudio = new Audio(src);
      a.onended = () => done(true);
      a.onerror = () => done(false);
      a.play().catch(() => done(false));
      const check = setInterval(() => { if (run !== micRun || partnerAudio !== a) { clearInterval(check); done(true); } }, 100);
      a.addEventListener('ended', () => clearInterval(check), { once: true });
    });
  }
  /**
   * Say another voice's beat: its take in its own folder, else the live voice,
   * else the words held on the card for as long as they take to read. Resolves
   * when it is over, or on the key that moved on (micEnd).
   */
  function sayPartner(sl, beat, run) {
    micPhase = 'partner';
    paintMicStatus();
    return new Promise((done) => {
      micEnd = done;
      (async () => {
        let played = false;
        if (run !== micRun || micEnd !== done) return;
        try {
          const plan = stepAudio(sl, beat.step);
          for (let i = 0; i < plan.sentences.length; i++) {
            if ((plan.segOf?.[i] ?? beat.seg) !== beat.seg) continue;
            if (beat.turn && plan.turnOf?.[i] !== beat.turn) continue;
            if (plan.fileOf?.[i]) {
              played = await playClip(plan.fileOf[i].url, run);
              break;
            }
            if (plan.lackOf?.[i]) break;
            const clip = await fetchLiveSentence(sl, beat.step, i, plan.sentences[i]);
            if (run !== micRun || micEnd !== done) return;
            if (!clip?.blob) continue;
            const url = URL.createObjectURL(clip.blob);
            played = (await playClip(url, run)) || played;
            URL.revokeObjectURL(url);
            if (run !== micRun || micEnd !== done) return;
          }
        } catch { /* the words, held, below */ }
        if (!played && run === micRun && micEnd === done) {
          const words = beat.text.split(/\s+/).filter(Boolean).length;
          await new Promise((ok) => setTimeout(ok, Math.max(1500, words * 380)));
        }
        if (micEnd === done) { micEnd = null; micPhase = null; done('next'); }
      })();
    });
  }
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
  let micStartWarning = null;
  let iphone, preview;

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
      takes: iphone?.phone ? 'beat' : takesAsked ?? takesThisVisit ?? TAKES[0],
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
    if (micPhase === 'partner') {
      // another voice's line: nothing was captured, and the key moves past it
      stopPartner();
      micPhase = null;
      const done = micEnd;
      micEnd = null;
      done(how);
      return;
    }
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
    if (iphone?.paintStatus(card, el, micPhase, n)) return;
    el.innerHTML = micPhase === 'partner'
      ? '<span class="rec-partner-dot" aria-hidden="true">▶</span><span>listening</span>'
      : micPhase === 'countdown'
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
  // the folder asked for, whose part the plan walks before the server has
  // answered: a redo names its beat in that plan
  let micAsked = null;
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
    micStartWarning = warn;
    repaintIntro();
  }
  /**
   * The beats of a slide as they are on disk, for a partial re-record: every
   * one of them, because the whole-slide file is rebuilt from all of them
   * after each new take. A string when they cannot be: the reason, said on
   * the card.
   */
  async function loadBeats(sl, plan, name, wanted = () => true) {
    const nn = String(sl).padStart(2, '0');
    const pcm = new Map();
    let rate = 0;
    for (let i = 0; i < plan.length; i++) {
      if (!wanted(plan[i])) continue;
      const f = `${name}/slide-${nn}-${String(plan[i].file).padStart(2, '0')}.wav`;
      let w = null;
      try {
        const r = await deckFetch(new URL(f, location.href), { cache: 'no-store' });
        if (r.ok) w = wavPcm(await r.arrayBuffer());
      } catch { /* missing is the answer */ }
      if (!w) {
        if (partOf(name)) continue;   // this line may still be read by the AI voice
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
  // ── the plan card (narration-plan-card.js) ─────────────────────────────────
  const planCard = createPlanCard({
    planOf: (sl) => partPlan(sl, micTarget?.dir ?? micAsked),
    COUNT_INS, MIC_PREFS, MIC_RATES, buildSteps, chapters, closeMicRecorder, editBase, editNotes,
    editReady, instance, micEndFor, micPrefs, noServerReason, notesDisplaySegs, notesSegs,
    notesText, openMicRecorder, printMode, rangePicker, recBeats, renderMicCard, slidesWithNotes,
    get countInAsked() { return countInAsked; }, set countInAsked(v) { countInAsked = v; },
    get micEl() { return micEl; },
    get micFrom() { return micFrom; }, set micFrom(v) { micFrom = v; },
    get micList() { return micList; }, set micList(v) { micList = v; },
    get micPlans() { return micPlans; }, set micPlans(v) { micPlans = v; },
    get micRedo() { return micRedo; }, set micRedo(v) { micRedo = v; },
    get micTarget() { return micTarget; },
    get micTo() { return micTo; }, set micTo(v) { micTo = v; },
    get micView() { return micView; },
    get micStartWarning() { return micStartWarning; },
    get recRange() { return nx.recRange; }, set recRange(v) { nx.recRange = v; },
    get takesAsked() { return takesAsked; }, set takesAsked(v) { takesAsked = v; },
    get takesThisVisit() { return takesThisVisit; }, set takesThisVisit(v) { takesThisVisit = v; },
  });
  const {
    micIntroData, repaintIntro, micUndecided, scopeChips, micEstimate, offStepBlock, slideRows,
    howRow, wireSlides, wireScope, wireOffStep, wireHow, wireMicOpts, micSlides, micMismatch,
    micRelist,
  } = planCard;

  // ── the microphone check (narration-mic-check.js) ───────────────────────────
  const { micPreviewStop, micCheckRow, wireDevice } = createMicCheck({
    micEl: () => micEl, micView: () => micView, micUnavailable, micPrefs, micDeviceConstraint, MIC_PREFS,
    phoneSelected: () => !!iphone?.phone,
  });

  // ── the camera: your face, filmed with every beat (narration-camera.js) ─────
  const camera = createCamera({
    MIC_PREFS, character, cropControls, debugLog, editBase, micPrefs, repaintIntro,
    get cameraAsked() { return cameraAsked; }, set cameraAsked(v) { cameraAsked = v; },
    get micCam() { return micCam; }, set micCam(v) { micCam = v; },
    get micCamHas() { return micCamHas; }, set micCamHas(v) { micCamHas = v; },
    get micCamView() { return micCamView; }, set micCamView(v) { micCamView = v; },
    get micCamWhy() { return micCamWhy; }, set micCamWhy(v) { micCamWhy = v; },
    get micEl() { return micEl; },
    get micFaceCrop() { return micFaceCrop; }, set micFaceCrop(v) { micFaceCrop = v; },
    get micFaceKey() { return micFaceKey; }, set micFaceKey(v) { micFaceKey = v; },
    get micFaceSpill() { return micFaceSpill; }, set micFaceSpill(v) { micFaceSpill = v; },
    get micFaceZoom() { return micFaceZoom; }, set micFaceZoom(v) { micFaceZoom = v; },
    get micTarget() { return micTarget; },
    get micView() { return micView; },
  });
  const {
    camAvailable, camProbe, camClose, camRow, repaintCamRow, wireCamera, mountCamView, camOpen,
  } = camera;

  function renderMicCard(view, data = {}) {
    if (view !== 'intro') preview?.stopPlay();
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
      const canStart = beats > 0 && !bad && !undecided && (!iphone?.phone || iphone.ready);
      const startSl = micList[micFrom.s];
      const startLabel = `Start at slide ${startSl}${micFrom.i > 0 ? ` · beat ${micFrom.i + 1}` : ''}`;
      const track = micReviewTrack();
      const reviewSlide = startSl ?? instance.state.slide;
      const reviewPanel = preview?.panel;
      card.innerHTML = `${recTop(micHead, 'mine', 0)}
        <div class="rec-plan-actions">
          ${canStart ? `<button type="button" class="narr-row narr-sel rec-start">${escapeHtml(startLabel)} <span aria-hidden="true">→</span></button>` : ''}
          <span class="rec-plan-replay"></span>
        </div>
        <div data-take-preview></div>
        ${beats ? iphone?.sourceRow() ?? '' : ''}
        <div class="rec-sect">What to record</div>
        ${micWorkspace ? '' : scopeChips()}
        <div class="rec-line rec-estimate">${beats === 0
    ? `Nothing to record${range ? ` in ${rangeLabel(range)}` : ''} — no slide there has notes to read.`
    : micEstimate()}</div>
        ${offStepBlock()}
        ${partLine(data.target)}
        ${slideRows()}
        ${beats > 0 && !bad ? fromRow() : ''}
        <div class="rec-sect">Settings</div>
        ${howRow()}
        ${data.target ? folderRow(data.target) : ''}
        ${iphone?.phone ? '' : `<div class="rec-sect">Mac microphone</div>${micCheckRow()}
        ${camAvailable() ? `<div class="rec-sect">Mac camera</div>${camRow()}` : ''}`}
        ${beats === 0 ? '' : phoneRow()}
        ${warn ? `<div class="rec-line rec-warn">${warn}</div>` : ''}`;
      if (reviewPanel) card.querySelector('[data-take-preview]').append(reviewPanel);
      preview?.wirePlan(card, track, reviewSlide);
      wireFolderRow(card, (t) => {
        const wasPart = partOf(micTarget?.dir)?.id ?? null;
        micTarget = { ...t, clash: planCard.micTracks.find((x) => x.dir === t.dir) ?? null, why: 'asked' };
        preview?.stopPlay();
        preview?.wirePlan(card, micReviewTrack(), reviewSlide);
        micFaceCrop = micFaceSpill = micFaceKey = micFaceZoom = undefined;
        if ((partOf(t.dir)?.id ?? null) !== wasPart) { repaintIntro(); return; }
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
      iphone?.wireSource(card);
      const beat = micPlans[micFrom.s]?.[micFrom.i];
      if (beat) iphone?.cue(startSl, micFrom.i, beat.text);
      card.querySelector('.rec-start')?.addEventListener('click', () => startMicRecording());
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
      const said = (b) => (b.partner ? `<span class="rec-who">${escapeHtml(b.partner)}:</span> ` : '');
      const pastHtml = past.map((b, k) => `<div class="rec-past${b.partner ? ' rec-partner' : ''}"><span class="rec-tick" aria-hidden="true">${b.partner ? '' : '✓'}</span> <span>${said(b)}${escapeHtml(b.text)}</span></div>`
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
      const keysPartner = [
        `<span class="rec-keys-dim">${escapeHtml(beat.partner ?? '')} speaks · you are not recorded</span>`,
        '<span><kbd>→</kbd> skip the line</span>',
        `<span><kbd>←</kbd> ${nth > 1 ? 'previous slide' : 'start over'}</span>`,
        '<span><kbd>Esc</kbd> finish · slides already done are kept</span>',
      ].join('');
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
          ${iphone?.phone ? '<span class="rec-opt-why">iPhone camera and mic</span>' : `<div class="rec-meter"><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="1.5" width="5" height="8" rx="2.5" stroke="currentColor" stroke-width="1.4" fill="none"></rect><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5M5.5 14.5h5" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round"></path></svg>${micBar(0)}</div>`}
        </div>
        <div class="rec-progress" role="img" aria-label="slide ${nth} of ${slides} in this take">${segs}</div>
        <div class="rec-title">${sl}${title ? ` · ${escapeHtml(title)}` : ''}</div>
        <div class="rec-script">${pastHtml}<div class="rec-read${beat.partner ? ' rec-partner' : ''}">${said(beat)}${escapeHtml(beat.text)}</div>${nextCut}${
  ahead.length ? `<div class="rec-ahead">${ahead.map((b) => `<p${b.partner ? ' class="rec-partner"' : ''}>${said(b)}${escapeHtml(b.text)}</p>`).join('')}</div>` : ''}</div>
        ${note ? `<div class="rec-line rec-note">${note}</div>` : ''}
        ${iphone?.actions(ahead.length) ?? ''}
        <div class="rec-keys rec-keys-rec">${keysRec}</div>
        <div class="rec-keys rec-keys-count">${keysCount}</div>
        <div class="rec-keys rec-keys-partner">${keysPartner}</div>`;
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
      iphone?.wireActions(card, (action) => {
        if (action === 'stop' || micPhase === 'phone-error') endBeat(action);
        else endTake(action);
      });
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
        + (dir && b.file != null ? preview?.rowButton(r.sl, r.face, b.file, b.turn) ?? '' : '')
        + `<button type="button" class="rec-redo" data-redo="${r.sl}" data-redo-beat="${k}" aria-label="redo slide ${r.sl} beat ${k + 1}">redo</button></div>`).join('');
      return `<div class="rec-take"><span class="rec-slide-n">${r.sl}</span> <span class="rec-slide-t">${escapeHtml(title)}</span> ${note} `
        + (r.face ? '<span class="rec-take-face" title="your face was filmed">📹</span> ' : '')
        + beats
        + `<span class="rec-take-dur">${clockText(r.secs * 1000)}</span> `
        + (dir ? preview?.rowButton(r.sl, r.face) ?? '' : '')
        + `<button type="button" class="rec-redo" data-redo="${r.sl}">redo</button></div>${beatRows}`;
    }).join('');
    const offer = !partOf(dir) && useTrackRow(dir, 'Use my voice in this deck');
    card.innerHTML = `${recTop(stopped ? 'recording stopped' : 'your recording is saved', 'mine', 2)}
      <div class="rec-line rec-done-sum">${slides} slide${slides === 1 ? '' : 's'} · ${files} file${files === 1 ? '' : 's'}${secs ? ` · ${durationText(secs)}` : ''} · ${where}</div>
      ${faces ? `<div class="rec-line rec-done-face">Video and audio are ready to review.</div>` : ''}
      ${faceWhy ? `<div class="rec-line rec-warn">${escapeHtml(faceWhy)}</div>` : ''}
      ${left ? `<div class="rec-line rec-done-left">stopped early: ${left} slide${left === 1 ? '' : 's'} not reached, left as ${left === 1 ? 'it was' : 'they were'}</div>` : ''}
      ${takeRows ? `<div class="rec-takes">${takeRows}</div>` : ''}
      <div data-take-preview></div>
      ${offer ? `<div class="rec-use-box">${offer}<div class="rec-use-why">Play this take with your slides.</div></div>` : ''}
      <div class="rec-done-actions"><button type="button" class="rec-again">Record again from a slide…</button></div>
      <button type="button" class="rec-how rec-cfg-toggle" aria-expanded="false"><span class="rec-chev" aria-hidden="true">›</span><span class="rec-how-sum">Editing the deck by hand instead? The line to add</span></button>
      <div class="rec-line rec-cfg" hidden>Play it back with <code>${cfg}</code>${segmented
        ? ' — <strong>segments</strong> is what makes your voice step the builds.'
        : '.'}</div>
      <div class="rec-hint">${offer ? '<kbd>Enter</kbd> uses it · <kbd>Esc</kbd> closes' : 'Enter or Esc to close'}</div>`;
    wireUseTrack(card, dir, { ext: 'wav', label: data.label, ...(segmented ? { segments: true } : {}) });
    preview?.wirePlay(card, dir);
    card.querySelectorAll('[data-redo]').forEach((b) => b.addEventListener('click', () => {
      // the plan card again, on this slide: its own scope, its own start
      // point; a beat's redo, on that beat alone, every other kept
      const sl = Number(b.dataset.redo);
      closeMicRecorder({ keepPhone: true });
      nx.recRange = String(sl);
      micRedo = b.dataset.redoBeat != null ? { sl, i: Number(b.dataset.redoBeat) } : null;
      openMicRecorder();
    }));
    card.querySelectorAll('[data-beats]').forEach((b) => b.addEventListener('click', () => {
      const open = b.getAttribute('aria-expanded') !== 'true';
      b.setAttribute('aria-expanded', String(open));
      b.querySelector('.rec-chev')?.classList.toggle('open', open);
      card.querySelectorAll(`[data-beat-of="${b.dataset.beats}"]`).forEach((row) => { row.hidden = !open; });
    }));
    card.querySelector('.rec-again')?.addEventListener('click', () => { closeMicRecorder({ keepPhone: true }); openMicRecorder(); });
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
  const micReviewTrack = () => preview?.selectTrack(micTarget?.clash, planCard.micTracks, nx.narrSet, dirKey);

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
    const phone = iphone?.phone;
    if (phone && !iphone.ready) return;
    micStartWarning = null;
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
    // your part of a dialogue: each beat another voice says carries its name,
    // and a slide with none of yours is not walked
    const plans = list.map((sl) => partPlan(sl, target.dir));
    // where the take starts, and (the row's end, or --beats) stops; a slide
    // entered past its first beat, or ended before its last, is recorded in
    // part around what is kept
    const from = plans[micFrom.s]?.[micFrom.i] ? { ...micFrom } : { s: 0, i: 0 };
    const to = micEndFor(from);
    const lastI = to != null ? to - 1 : null;
    const bySlide = micPrefs().takes === 'slide';
    const partialAt = (from.i > 0 || to != null) && plans[from.s]?.length > 1 ? from.s : -1;
    let keep = null;
    const part = partOf(target.dir);
    if (part) await nx.savedLines.load();
    if (run !== micRun) return;
    if (partialAt >= 0) {
      if (!dir) { micRefuse(`recording part of a slide reads its other beats back from the folder, which needs the server: ${noServerReason()}`); return; }
      keep = await loadBeats(list[partialAt], plans[partialAt], dir.name, ownBeat);
      if (run !== micRun) return;
      if (typeof keep === 'string') { micRefuse(keep); return; }
    }
    // The recorded track must not play over the take, and P must not be
    // holding a chain that resumes into the middle of one.
    if (nx.narrating) toggleNarration();
    if (phone && !dir) { micRefuse('iPhone recording needs the Decklight edit server.'); return; }
    const phoneRate = phone ? keep?.rate || micPrefs().rate : null;
    try {
      // a slide of turns alone keeps no beat, and so no rate
      if (!phone) await openMic(keep?.rate || null);
      if (!phone && keep?.rate && micCtx.sampleRate !== keep.rate) {
        micRefuse(`this browser will not record at ${keep.rate / 1000} kHz, the rate slide ${list[partialAt]}'s beats were recorded at: record the whole slide.`);
        return;
      }
    } catch (e) {
      if (run === micRun) micRefuse(micWhy(e));
      return;
    }
    // The face, when the Camera option is on: only into a folder the server
    // writes (the clips are made there, beside the WAVs), and a camera that
    // will not open costs the face, never the take.
    let filming = !!phone;
    let faceWhy = null;
    if (!phone && camAvailable() && micPrefs().face) {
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
    const warn = (message) => { faceWhy = [faceWhy, message].filter(Boolean).join(' · '); };
    const lineLabel = (sl, { file, turn }) => `slide ${sl}, beat ${file ?? 1}${turn ? ', turn ' + turn : ''}`;
    // Never pair new film with an older WAV left behind by a failed upload.
    const saveLine = async (sl, beat, pcm, rate) => {
      const file = beat.turn ? beat.file ?? 1 : beat.file;
      const ok = await saveRecording(sl, 'wav', stitchWav(pcm, rate), dir, file, beat.turn);
      if (dir && !ok) warn(`${lineLabel(sl, beat)}: audio upload failed. The WAV was downloaded${filming ? ' without film' : ''}.`);
      return ok;
    };
    const saveMicManifest = async (sl, segments, film, turns, redone = segments) => {
      if (!dir) return false;
      try {
        // Only a kept take changes the voice. The server sees its folder when
        // the manifest lands, so it rebuilds the affected joined beats.
        if (part && config.narration.voices[part.id].dir !== dir.name) {
          const linked = await nx.voicesView.give(part.id, { dir: dir.name }, 'recording saved');
          if (!linked) warn(`Slide ${sl}: could not attach the recording to ${part.name}.`);
        }
        const slide = { segments, ...(part ? { redone } : {}), ...(film.slide ? { face: true } : {}), ...(turns.length ? { turns } : {}) };
        const response = await deckFetch(`${dir.base}${EDIT_ROUTES.postNarrationRecord.path}?slide=${sl}&kind=manifest&dir=${encodeURIComponent(dir.name)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mine: true, ...(phone ? { detectGreenScreen: true } : {}), range: [sl, sl], slides: { [sl]: slide } }),
        });
        if (!response.ok) throw new Error((await response.json()).error ?? response.statusText);
        manifests.delete(dir.name + '/manifest.json');
        if (part) nx.voicesView.refresh();
      } catch (e) {
        warn(`Slide ${sl}: the recording manifest was not saved. ${e.message}`);
        return false;
      }
      if (film.any && saveSettings) {
        try { await saveFootage(dir.name, footageSettings); saveSettings = false; }
        catch (e) { warn(e.message); }
      }
      return part ? film.any : film.slide;
    };
    // Each line's WAV is already on disk. Only whole beats also go into
    // the slide clip. A failed line never hides another line's success.
    const saveFace = async (sl, plan, clips, segments) => {
      const film = { slide: false, any: false };
      if (!filming) return film;
      const post = async (q, body) => {
        const r = await deckFetch(`${dir.base}${EDIT_ROUTES.postNarrationRecord.path}?slide=${sl}&${q}&dir=${encodeURIComponent(dir.name)}`, { method: 'POST', ...(body ? { body } : {}) });
        const j = await r.json().catch(() => ({}));
        if (j.missing?.length) throw new Error(`no film for beats ${j.missing.join(', ')}`);
        if (!r.ok || !j.ok) throw new Error(j.error || r.statusText || 'upload failed');
      };
      let join = false;
      for (const [k, clip] of clips) {
        const { file, turn } = plan[k];
        const where = lineLabel(sl, plan[k]);
        try {
          const blob = await clip;
          if (!blob?.size) throw new Error('the camera returned no frames');
          const suffix = turn ? `&seg=${file ?? 1}&turn=${turn}` : file ? `&seg=${file}` : '';
          await post('kind=face' + suffix, blob);
          film.any = true;
          if (!suffix) film.slide = true;
          else if (!turn) join = true;
        } catch (e) { warn(`${where}: your face was not saved. ${e.message}`); }
      }
      if (join && segments.length) {
        try { await post(`kind=face-join&segs=${segments.join(',')}`); film.slide = true; }
        catch (e) { warn(`slide ${sl}: could not join the filmed beats. ${e.message}`); }
      }
      return film;
    };
    // a slide's beats for the done card, each with its file and its length,
    // so one can be heard and redone alone; none for a slide of one beat
    const beatsOf = (plan, pcm, rate) => (plan.length > 1
      ? plan.map((b, k) => (ownBeat(b) ? { file: b.file, text: b.text, secs: pcm.get(k) ? secsOf(pcm.get(k), rate) : 0 } : null)).filter(Boolean)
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
      const turnsSaved = new Set();   // …and its turns (DIALOGUE), by file name
      const pending = new Map();  // …and those taken but not yet written: a take runs on
      const pendingFace = new Map();   // …and their film
      let countAgain = false;     // per slide, a take resumed after an edit is counted in
      for (let i = first; i <= last; i++) {
        const beat = plan[i];
        instance.goto(sl, beat.step);
        if (beat.partner) {
          // another voice's line: the deck steps, it plays, and the take
          // goes on at your next beat, counted in again
          renderMicCard('capture', {
            sl, nth: s + 1, slides: list.length, beat, i, of: plan.length, note: null, first, offStep: null,
            bySlide, ahead: plan.slice(i + 1, last + 1), past: plan.slice(first, i), cuts, canEdit: false,
          });
          const how = await sayPartner(sl, beat, run);
          if (run !== micRun) return;
          if (how === 'stop') { stopped = true; break slides; }
          if (how === 'back') {
            if (!bySlide && i > first) { takes.length = 0; i = first - 1; continue; }
            back = true;
            break;
          }
          countAgain = true;
          continue;
        }
        renderMicCard('capture', {
          sl, nth: s + 1, slides: list.length, beat, i, of: plan.length, note, first, offStep: off ? clickCounts(off) : null,
          bySlide, ahead: plan.slice(i + 1, last + 1), past: plan.slice(first, i), cuts, canEdit: !!dir,
        });
        // per slide, only the take's first beat is counted in: the ones after
        // it are already recording, cut from the one before at the →
        if (phone) iphone.cue(sl, i, beat.text);
        let how = bySlide && i > first && !countAgain ? 'go' : await countIn();
        countAgain = false;
        if (run !== micRun) return;
        if (how === 'go') {
          micRolling = bySlide && i < last && !plan[i + 1]?.partner;
          how = phone ? await iphone.capture(sl, i, beat.text, phoneRate, {
            waitForEnd: () => new Promise((done) => { micEnd = done; }),
            phase: (phase, message) => {
              if (phase === 'rec') micTakeT0 = Date.now();
              micPhase = phase;
              if (phase) paintMicStatus(message);
            },
            running: () => run === micRun,
            received: (pcm, face) => { micTake = [pcm]; micTakeFace = Promise.resolve(face); },
          }) : await captureBeat();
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
        if (how === 'retake' && phone) { countAgain = true; i--; continue; }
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
            if (takes.at(-1)?.k === i - 1) takes.pop();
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
          // …until your last beat in the range: one after it that another
          // voice says is never reached by a take, and must not hold this one
          let lastOwn = last;
          while (lastOwn > i && plan[lastOwn].partner) lastOwn--;
          if ((bySlide || micWorkspace) && i < lastOwn) continue;
          const rate = phoneRate ?? micCtx?.sampleRate ?? keep.rate;
          if (!await reviewWorkspaceTake(sl, [...pending.values()].flat(), rate, [...pending].map(([k, pcm]) => ({ text: plan[k].text, pcm })))) {
            if (run !== micRun) return;
            continue slides;
          }
          if (run !== micRun) return;
          for (const [k, pcm] of pending) {
            const ok = await saveLine(sl, plan[k], pcm, rate);
            if (run !== micRun) return;
            if (!ok) { pendingFace.delete(k); continue; }
            if (plan[k].turn) {
              turnsSaved.add(turnName(sl, plan[k]));
              continue;
            }
            keep.pcm.set(k, pcm);
            redone.add(k);
          }
          pending.clear();
          if (!pendingFace.size) continue;
          const wholePcm = plan.flatMap((_, k) => keep.pcm.get(k) ?? []);
          const whole = wholePcm.length ? await saveRecording(sl, 'wav', stitchWav(wholePcm, rate), dir) : true;
          if (run !== micRun) return;
          const segments = plan.filter((b, k) => ownBeat(b) && keep.pcm.has(k)).map((b) => b.file);
          const film = await saveFace(sl, plan, pendingFace, segments);
          pendingFace.clear();
          if (run !== micRun) return;
          const face = await saveMicManifest(sl, segments, film, [...turnsSaved], [...redone].map((k) => plan[k].file));
          saved.set(sl, { files: redone.size + turnsSaved.size + (wholePcm.length ? 1 : 0), segmented: true, toDisk: whole, secs: secsOf(wholePcm, rate), note: noteShort, again: saved.has(sl), beats: beatsOf(plan, keep.pcm, rate), face: face || saved.get(sl)?.face });
          if (run !== micRun) return;
          continue;
        }
        takes.push({ k: i, file: beat.file, turn: beat.turn ?? null, pcm: micTake, face: micTakeFace });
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
      const rate = phoneRate ?? micCtx?.sampleRate ?? MIC_RATE;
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
      // a turn of a dialogue is a file of its own (DIALOGUE), never part of
      // the slide's: the joined track puts the voices' turns together
      const beatTakes = takes.filter((t) => !t.turn);
      const chunks = beatTakes.flatMap((t) => t.pcm);
      if (!await reviewWorkspaceTake(sl, takes.flatMap((t) => t.pcm), rate, takes.map((t) => ({ text: plan[t.k]?.text ?? '', pcm: t.pcm })))) {
        if (run !== micRun) return;
        continue;
      }
      if (run !== micRun) return;
      renderMicCard('saving', { sl, files: takes.length + 1 });
      if (chunks.length && beatTakes[0].file != null) {
        done.toDisk = await saveRecording(sl, 'wav', stitchWav(chunks, rate), dir);
        done.files++;
      }
      done.secs = secsOf(takes.flatMap((t) => t.pcm), rate);
      done.note = noteShort;
      done.again = saved.has(sl);
      done.beats = beatsOf(plan, new Map(takes.map((t) => [t.k, t.pcm])), rate);
      if (run !== micRun) return;
      // …and one file per beat, which is what lets the recording step the
      // builds. Never carrying the slide's trailing pause: `advanceFrom`
      // honours `data-narration-pause` itself, and a beat baked into the audio
      // as well would be held twice.
      const turnFiles = [], segments = [];
      const clips = new Map();
      for (const t of takes) {
        const ok = await saveLine(sl, t, t.pcm, rate);
        if (run !== micRun) return;
        done.files++;
        if (!ok) continue;
        done.toDisk = true;
        clips.set(t.k, t.face);
        if (t.turn) turnFiles.push(turnName(sl, t));
        else if (t.file != null) segments.push(t.file);
      }
      done.segmented = !!segments.length;
      if (clips.size) {
        const film = await saveFace(sl, plan, clips, segments);
        if (run !== micRun) return;
        done.face = await saveMicManifest(sl, segments, film, turnFiles);
      }
      saved.set(sl, done);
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
    if (faces || (nx.writing && toDisk && dirKey(nx.narrSet?.dir) === dirKey(dir.name))) {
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
    const card = nx.narrEl?.querySelector('.narr-card');
    const docked = on && !!micWorkspace && !!nx.workspaceTab && !!card && nx.narrEl.ownerDocument === document;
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
  function openMicRecorder({ voice = null, dir = null, label = null, only = null, decide = null, workspace = null, autostart = false, again = !!only } = {}) {
    if (micEl) return;
    micVoice = voice;
    micWorkspace = workspace;
    micHead = again ? 're-record myself' : 'record myself';
    micEl = document.createElement('div');
    micEl.className = 'decklight-narr decklight-record decklight-mic';
    micEl.innerHTML = '<div class="narr-card" role="dialog" aria-label="Record your voice"></div>';
    // From the panel, the recorder stands in the panel's place and the slide
    // stays in view: a click on the slide is not a way out of a take.
    if (workspace && nx.narrEl) nx.narrEl.inert = true;
    else closeOnBackdrop(micEl, closeMicRecorder);
    // …and it starts at once, the setup card shown only if something stops it
    micEl.classList.toggle('rec-autostart', autostart);
    mountOverlay(root, micEl);
    const why = micUnavailable();
    micTarget = null;
    micAsked = dir;
    micFaceCrop = micFaceSpill = micFaceKey = micFaceZoom = undefined;
    planCard.micTracks = [];
    planCard.micOnly = only ? new Set(only) : null;
    planCard.micDecide = new Map(decide ?? []);
    planCard.micProbed = false;
    micStartWarning = null;
    planCard.micHowOpen = false;
    micList = [];
    micFrom = { s: 0, i: 0 };
    micRelist();
    renderMicCard('intro', why ? { why } : micIntroData());
    if (why) { micEl.classList.remove('rec-autostart'); return; }
    // …and the camera, when there is one: its row, and its picture if it is on
    micCamWhy = null;
    const owner = micEl;
    const camReady = camProbe().then(async () => {
      if (micEl && micView === 'intro' && camAvailable() && micPrefs().face && !iphone?.phone && await camOpen()) repaintCamRow();
      else if (micEl && micView === 'intro' && micCamWhy) repaintCamRow();
    });
    // ONE deferred render, not two: the target and the no-server warning both
    // arrive after the probe, and two independent re-renders meant whichever
    // landed second erased the other. Where the files will land is said
    // BEFORE the first beat rather than after the last: a take that was going
    // somewhere unexpected is worth eight seconds of warning and is not worth
    // eight beats of reading.
    editReady()
      .then(() => {
        if (micEl !== owner || micView !== 'intro') return null;
        const tools = runtime.recordingTools;
        if (tools) {
          preview ??= tools.createTakePreview({ editBase });
          iphone ??= tools.createIPhoneSource({
            editBase,
            changed: () => { if (micView === 'intro' && micEl) repaintIntro(); },
            pairing: () => { micPreviewStop(); camClose(); micStartWarning = null; },
            mac: () => {
              if (micPrefs().face && camAvailable()) camOpen().then(() => repaintCamRow());
            },
          });
        }
        return Promise.all([knownTracks(), iphone?.probe()]);
      })
      .then((result) => {
        if (!result || micEl !== owner || micView !== 'intro') return;
        const [tracks] = result;
        planCard.micTracks = tracks;
        planCard.micProbed = true;
        micTarget = editBase() == null ? null
          : dir ? { dir, label: label ?? 'My voice', why: 'asked', clash: tracks.find((x) => dirKey(x.dir) === dir) ?? null }
            : targetFor({ mine: true }, tracks);
        // a voice's folder in a dialogue walks that voice's part: the plans follow the folder
        if (partOf(micTarget?.dir)) micRelist();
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
  function closeMicRecorder({ recordedDir = null, recordedLabel = null, keepPhone = false } = {}) {
    const back = micWorkspace;
    if (back) nx.recRange = priorWorkspaceRange;
    micWorkspace = null;
    micVoice = null;
    finishReview?.(false);
    micRun++;                  // invalidate any loop in flight
    stopPartner();
    endBeat('stop');           // …and unblock it, so its finally runs
    if (!keepPhone) iphone?.close();
    micEdit?.(null);           // …or the edit box it is waiting on
    closeMic();
    micPreviewStop();
    preview?.stopPlay();
    planCard.micOnly = null;            // the "only…" scope is this card's; the range stays, as the V panel's
    micEl?.remove();
    micEl = null;
    micChanged();              // the phone stops saying it is recording
    if (nx.narrEl) nx.narrEl.inert = false;
    if (back) queueMicrotask(() => {
      if (micEl) return;
      if (!nx.narrEl) openNarrPicker('workspace');
      // a take that was kept is the deck's voice now: nothing more to press
      const kept = recordedDir ? narrSets.find((t) => dirKey(t.dir) === dirKey(recordedDir)) : null;
      // …but not in a deck with voices (DIALOGUE): the take is one voice's part,
      // and the deck goes on playing every line in its own voice
      if (kept && nx.narrSet !== kept && !deckVoices(config?.narration)) { nx.narrSet = kept; syncCamera(); persistNarr(); }
      // …and the deck is told it has this voice, so it is not only this browser's
      // choice: the same edit the recorder's own card offers as a button
      if (recordedDir && !deckVoices(config.narration) && editBase() != null && !narrationTracks(config.narration).some((t) => dirKey(t.dir) === dirKey(recordedDir))) {
        deckFetch(`${editBase()}${EDIT_ROUTES.postNarration.path}`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ files: recordedDir, ext: 'wav', ...(recordedLabel ? { label: recordedLabel } : {}) }),
        }).then((r) => r.json()).then((out) => {
          if (!out?.ok) throw new Error(out?.error || 'the deck was not changed');
          if (out.changed) toast(`The deck now plays this recording · ${UNDO_CHORD} undoes it`, TOAST.normal);
        }).catch((e) => toast(`The recording is saved, but the deck does not list it yet: ${String(e.message || e)}`, TOAST.sentence));
      }
      if (nx.workspaceTab) switchWorkspace(back === 'Presenter' ? 'Presenter' : 'Script');
    });
  }
  overlays.register({
    isOpen: () => !!micEl,
    close: closeMicRecorder,
    keydown(e) {
      if (runtime.recordingTools?.handlesKey(e) || e.target?.closest?.('[data-test-mic]') && e.key !== 'Escape') return false;
      if (micView === 'review') {
        if (e.key === 'Escape') { closeMicRecorder(); return true; }
        return false;
      }
      if (e.target?.closest?.('.face-crop-controls') && e.key !== 'Escape') return false;
      if (micView === 'capture' && micPhase === 'partner') {
        // another voice's line plays: → skips it, ← goes back, Esc finishes
        if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ' || e.key === 'PageDown') endBeat('next');
        else if (e.key === 'ArrowLeft' || e.key === 'PageUp') endBeat('back');
        else if (e.key === 'Escape') closeMicRecorder();
        return true;
      }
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
          if (micPhase === 'phone-error') { endBeat('retake'); return true; }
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
      if (e.key === 'Escape' && preview?.panel) preview.stopPlay({ focus: true });
      else if (e.key === 'Escape') closeMicRecorder();
      else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && micView === 'intro' && micEl?.querySelector('[data-from]')) {
        (e.shiftKey ? moveTo : moveFrom)(e.key === 'ArrowLeft' ? -1 : 1);
      } else if (e.key === 'Enter') {
        // an out-of-step slide still undecided: Enter neither starts nor closes
        if (micView === 'intro' && !micUnavailable() && micUndecided().length) return true;
        if (micView === 'intro' && iphone?.phone && !iphone.ready) return true;
        if (micView === 'intro' && !micUnavailable() && micEl?.querySelector('.rec-start')) startMicRecording();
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
    isOpen: () => !!nx.recEl,
    close: closeRecordDialog,
    keydown(e) {
      if (e.key === 'Escape') closeRecordDialog();
      else if (e.key === 'Enter') {
        if (nx.recView === 'confirm') startRecording();
        else if (nx.recView === 'done' && nx.recEl.querySelector('.rec-retry')) nx.recEl.querySelector('.rec-retry').click();
        else if (pendingUseTrack(nx.recEl)) pendingUseTrack(nx.recEl).click();
        else if (nx.recView !== 'progress') closeRecordDialog();
      } else return false;
      return true;
    },
  });

  return {
    micUnavailable,
    openMicRecorder,
    camAvailable,
    micPrefs,
    MIC_PREFS,
    camProbe,
    partPlan,
    get priorWorkspaceRange() { return priorWorkspaceRange; },
    set priorWorkspaceRange(v) { priorWorkspaceRange = v; },
    get micRedo() { return micRedo; },
    set micRedo(v) { micRedo = v; },
    get cameraAsked() { return cameraAsked; },
    set cameraAsked(v) { cameraAsked = v; },
  };
}
