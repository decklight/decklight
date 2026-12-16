// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Who is on screen, SPEC PRESENTING: the filmed face, the cartoon character
// or nobody, per slide, and the voice card's preview and filter. Part of the
// narration (createNarration, narration.js), which hands it the context
// below.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { TONES } from '../../shared/tone-cue.mjs';
import { BROWSER_ENGINE, speakSentence } from './browser-voice.js';
import { TOAST } from './durations.js';
import { readJson } from './prefs.js';
import { deckFetch } from './session.js';
import { trackKey } from './voicetrack.js';

/**
 * @typedef {object} OnScreenContext
 * @property {*} answered
 * @property {*} applyLive
 * @property {*} bridgeVoice
 * @property {*} browserSynth
 * @property {*} character
 * @property {*} charProbed (read and written: a live getter/setter)
 * @property {*} closeNarrPicker (read live: a getter)
 * @property {*} cornerSaid (read live: a getter)
 * @property {*} debugLog
 * @property {*} deckCorner (read live: a getter)
 * @property {*} editBase
 * @property {*} ensureTrack
 * @property {*} filmRow
 * @property {*} instance
 * @property {*} knownTracks (read live: a getter)
 * @property {*} LIVE_URL
 * @property {*} liveCfg (read live: a getter)
 * @property {*} liveDraft (read and written: a live getter/setter)
 * @property {*} liveEngine (read live: a getter)
 * @property {*} liveStylable (read live: a getter)
 * @property {*} liveVoices (read and written: a live getter/setter)
 * @property {*} loadManifest
 * @property {*} manifestFlavor
 * @property {*} micUnavailable (read live: a getter)
 * @property {*} narrating (read live: a getter)
 * @property {*} narrEl (read live: a getter)
 * @property {*} narrKey
 * @property {*} narrReturn (read live: a getter)
 * @property {*} narrRows (read live: a getter)
 * @property {*} narrSel (read and written: a live getter/setter)
 * @property {*} narrSet (read and written: a live getter/setter)
 * @property {*} narrSets
 * @property {*} narrView (read live: a getter)
 * @property {*} notesText
 * @property {*} openFacePlacement (read live: a getter)
 * @property {*} openMicRecorder (read live: a getter)
 * @property {*} persistNarr
 * @property {*} placement
 * @property {*} playPause
 * @property {*} playSlideFile
 * @property {*} previewBack (read and written: a live getter/setter)
 * @property {*} refreshWritePreview (read live: a getter)
 * @property {*} regenerateLine (read live: a getter)
 * @property {*} regenerateWorkspaceBeat (read live: a getter)
 * @property {*} renderNarr (read live: a getter)
 * @property {*} revoiceTrack (read live: a getter)
 * @property {*} showMyFace (read live: a getter)
 * @property {*} stopNarration
 * @property {*} switchWorkspace (read live: a getter)
 * @property {*} synthRecorder (read live: a getter)
 * @property {*} toast
 * @property {*} toggleNarration
 * @property {*} toneStyle
 * @property {*} TTS
 * @property {*} ttsSpend (read and written: a live getter/setter)
 * @property {*} workspaceTab (read live: a getter)
 */

/** @param {OnScreenContext} nx */
export function createOnScreen(nx) {
  const {
    LIVE_URL, TTS, answered, applyLive, bridgeVoice, browserSynth, character, debugLog, editBase,
    ensureTrack, filmRow, instance, loadManifest, manifestFlavor, narrKey, narrSets, notesText,
    persistNarr, placement, playPause, playSlideFile, stopNarration, toast, toggleNarration,
    toneStyle,
  } = nx;
  const ON_SCREEN = 'who is on screen';
  const filmedOf = (track) => knownOf(track)?.faces ?? [];
  function syncCamera() {
    character.setCamera(nx.showMyFace && filmedOf(nx.narrSet).length > 0);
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
      : now === 'cartoon' ? `🎭 a cartoon character is on screen · its lips follow the voice${nx.narrating ? '' : ' · ⎵ plays'}`
        : now === 'camera' ? `📹 your camera is on screen, on the slides you filmed${nx.narrating ? '' : ' · ⎵ plays'}`
          : `🎥 a talking head of you is on screen · ${character.engine} · ${character.portrait}${nx.narrating ? '' : ' · ⎵ plays'}`);
  }
  // fill the screen: the narrator centre stage, the slide out of the way (SPEC PRESENTING)
  function applySolo(v) {
    if (character.mode === 'off') {
      toast('nobody is on screen yet · V → Who is on screen');
      return;
    }
    character.setSolo(v);
    nx.closeNarrPicker();
    toast(v ? '🎭 the narrator fills the screen on every slide · V → Who is on screen brings the slides back'
      : 'the slides are back');
  }
  /** Where the narrator shows on the slide in front of you, in words: the Where… row's line. */
  function whereSaid() {
    if (character.solo) return 'fills the screen on every slide';
    const sl = instance.state.slide;
    const at = placement.resolve(sl, instance.state.step + 1);
    return `slide ${sl}: ${at.kind === 'hide' ? 'hidden' : at.kind === 'overlay' ? 'over the slide' : at.kind === 'full' ? `full screen${at.zoom !== 1 ? ` at ${at.zoom}×` : ''}`
      : `in the ${nx.cornerSaid(at.at ?? nx.deckCorner())} corner`}`;
  }
  /** The rows of the second question, onto the home view. */
  function onScreenRows() {
    // availability comes from the lipsync bridge; probe once per picker
    // open and re-render when the answer lands
    if (!nx.charProbed) {
      nx.charProbed = true;
      character.probe().then(() => { if (nx.narrEl && nx.narrView === 'tracks') nx.renderNarr('tracks'); });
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
    nx.narrRows.push(row('nobody', { text: 'Nobody', flavor: 'slides only', commit: () => applyCharacter('off') }));
    nx.narrRows.push(row('cartoon', {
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
    nx.narrRows.push(row('head', {
      text: `A talking head of me${heads > 1 ? '…' : ''}`,
      flavor: !vids.length ? ''
        : now === 'camera' ? 'made from your portrait · it fills in the slides you did not film'
          : 'made from your portrait, on your own computer',
      blocked: vids.length ? null : filmFirst ? 'no portrait yet · Make my portrait… makes one' : `${videoWhy} · set it up once: ${LIPS_SETUP}, then restart decklight`,
      // Make my portrait: the bridge says whether it can take a film (Wav2Lip
      // and ffmpeg there); the browser, whether it has a camera to give one.
      acts: bi && 'film' in bi ? [{ text: 'Make my portrait…', run: filmRow(bi).commit }] : [],
      commit: () => {
        if (heads > 1) nx.renderNarr('charvideo');
        else if (vids.length) applyCharacter('video', { engine: vids[0], portrait: bi?.portraits?.[0] ?? 'default' });
        else if (filmFirst) toast('a talking head needs a portrait · Make my portrait… makes one', TOAST.sentence);
        else toast(`a talking head: ${videoWhy} — set it up once with ${LIPS_SETUP}, then restart decklight`, TOAST.instructions);
      },
    }));
    // where: one control for whoever is on screen (it was Solo for the
    // character and Place my face… on your voice's card)
    if (now !== 'nobody') {
      nx.narrRows.push({
        group: ON_SCREEN,
        sub: true,
        text: 'Where…',
        flavor: whereSaid(),
        commit: () => nx.openFacePlacement(),
      });
    }
  }
  // Preview this slide: the two answers together, on the slide in front of
  // you, from its first beat to its last and no further (advanceFrom stops it).
  let previewOf = null;
  async function previewSlide() {
    if (!nx.workspaceTab && nx.narrReturn) nx.previewBack = nx.narrReturn;
    if (!nx.workspaceTab) nx.closeNarrPicker();
    if (!nx.narrSet) { toast(nx.voicesOfDeck?.() ? 'sound is off · V, then Sound on' : 'choose who speaks first · V', TOAST.normal); return; }
    if (nx.narrating) stopNarration('preview · from the top of the slide');
    const sl = instance.state.slide;
    if (instance.state.step !== 0) instance.goto(sl, 0);
    await toggleNarration();
    previewOf = nx.narrating ? sl : null;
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
  const rosterHasLangs = () => nx.liveVoices.some((v) => Array.isArray(v[3]));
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
  const previewKey = (voice, style, engine = nx.liveEngine) => `${engine}|${voice}|${style || ''}`;
  function ensurePreviewIn(cache, voice, text, style = '', engine = nx.liveEngine) {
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
        if (cost) nx.ttsSpend += cost;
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
  function previewClip({ voice, style = '', prefetch, engine = nx.liveEngine }, btn) {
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
        const visible = nx.narrRows.filter((r) => r.preview).map((r) => ({ voice: r.preview.voice, style: '' }));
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
    nx.renderNarr('library');
  }
  /** A library voice onto the account — the presenter's second ⏎ — then picked, like any voice. */
  async function addLibraryVoice(v) {
    libArmed = null;
    toast(`adding “${v.name}” to your ElevenLabs voices…`, TOAST.short);
    try {
      const r = await deckFetch(LIBRARY_URL + '/add', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ engine: nx.liveEngine, owner: v.owner, id: v.id, name: v.name }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error ?? `the bridge answered ${r.status}`);
      if (Array.isArray(j.voices) && j.voices.length) nx.liveVoices = j.voices;
      debugLog('tts', `library: added ${v.name} (${v.id})`);
      toast(`“${v.name}” is one of your ElevenLabs voices now`, TOAST.normal);
      nx.liveDraft = v.name;
      if (nx.liveStylable) nx.renderNarr('tones');
      else applyLive(nx.liveEngine ?? 'plain', '');
    } catch (e) {
      toast(`“${v.name}” was not added — ${String(e.message ?? e)}`, TOAST.error);
      if (nx.narrEl && nx.narrView === 'library') nx.renderNarr('library');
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
        if (!nx.narrSet && !saved?.off && (saved?.track ?? saved?.dir) === trackKey(track)) nx.narrSet = track;
      }
    }
    syncCamera();
    nx.refreshWritePreview();
  }
  const knownOf = (t) => (t?.dir ? narrKnown.get(dirKey(t.dir)) ?? null : null);
  /** Your own voice: the recorder says so in the manifest; `voices/me` before one is read. */
  const isMine = (t) => (knownOf(t) ? knownOf(t).mine === true : /^voices(?:-[a-z0-9-]+)?\/me$/.test(dirKey(t?.dir)));
  /** A track's slides out of step with the notes, in slide order. */
  const driftOf = (t) => knownOf(t)?.drift ?? [];
  /** An AI voice's clips that are not the length of their words (#1005), on slides still in step. */
  const oddOf = (t) => {
    const old = new Set(driftOf(t).map((d) => d.slide));
    return (knownOf(t)?.odd ?? []).filter((o) => !old.has(o.slide));
  };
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
    const odd = oddOf(t);
    if (odd.length) parts.push(`${odd.length === 1 ? `slide ${odd[0].slide}` : `${odd.length} clips`} worth a listen`);
    // the 2D character's lip-sync, out of step with this audio (#1244)
    const lips = lipsStale(t);
    if (lips) parts.push(`lip-sync out of date in ${lips} file${lips === 1 ? '' : 's'}`);
    else if (lipsOf(t)?.job?.running) parts.push('making lip-sync…');
    return { text: parts.join(' · '), warn: missingTrackVoice(k) || drift.length > 0 || odd.length > 0 || lips > 0 };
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
          if (nx.micUnavailable()) return openVoiceCard(t);
          nx.closeNarrPicker();
          nx.openMicRecorder({ dir: dirKey(t.dir), label: t.label, only: slides });
        },
      };
    }
    return { text: 'Regenerate', warn: true, run: () => (revoiceWhy(t) ? openVoiceCard(t) : armRevoice(t, slides)) };
  }
  /** Who the deck speaks with, in words: the line under the panel's title. */
  function nowSaid() {
    const own = nx.voicesOfDeck?.();
    if (!nx.narrSet) return own ? `${own.length} voices · sound off` : 'nobody · the deck is silent';
    // a deck with voices is heard in them, not in the picker's voice (DIALOGUE)
    if (nx.narrSet.live && own) return `${own.map((v) => v.name).join(', ')} · each line in its own voice`;
    if (nx.narrSet.live) return `${nx.liveCfg.voice} · AI voice · needs a connection`;
    return `${voiceName(nx.narrSet)} · ${isMine(nx.narrSet) ? 'your voice' : 'AI voice'} · saved with the deck`;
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
    nx.narrSet = t;
    syncCamera();
    persistNarr();
    // chosen from the export card, the panel stays open for who is on screen; asked to play, it closes
    if (play) nx.closeNarrPicker(); else answered();
    toast(t.live ? `⚡ AI voice: ${nx.liveCfg.voice}` : `🔊 voice: ${voiceName(t)}`);
    // switching voices mid-narration: a track may need its manifest first
    if (nx.narrating) {
      if (t.live) playSlideFile();
      else ensureTrack().then((ok) => { if (ok) playSlideFile(); });
    } else if (play) playPause();
  }
  function openVoiceCard(t) {
    narrCardOf = t;
    narrConfirm = null;
    narrDelete = null;
    nx.renderNarr('card');
  }
  /** Why `t` cannot be re-voiced here, or null: it has to say who voiced it, and a bridge has to speak. */
  function revoiceWhy(t) {
    const k = knownOf(t);
    if (!k) return editBase() == null ? 'needs write mode — it writes the recording' : 'reading the recording…';
    if (k.joined) return 'several voices speak in it: Who speaks → Save all';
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
      rememberTracks(await nx.knownTracks());
      const l = narrKnown.get(dirKey(dir))?.lipsync;
      if (nx.narrEl && nx.narrView === 'card' && !narrConfirm) nx.renderNarr('card');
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
    nx.renderNarr('trackvoice');
    try {
      const { voices } = await bridgeVoice({ engine: k.engine, roster: true });
      choice.voices = voices;
      if (!voices?.length) choice.error = `No voices available on ${engineName(k.engine)}`;
    } catch (e) {
      choice.error = e.message;
    }
    if (nx.narrEl && narrVoiceChoice === choice) nx.renderNarr('trackvoice');
  }

  async function saveTrackVoice(choice, picked) {
    if (choice.saving) return;
    const { t, slides, onSaved } = choice;
    const k = knownOf(t);
    const base = editBase();
    if (!missingTrackVoice(k) || base == null) return;
    choice.saving = true;
    choice.error = null;
    nx.renderNarr('trackvoice');
    try {
      const r = await deckFetch(`${base}${EDIT_ROUTES.postNarrationRecord.path}?slide=1&kind=voice&dir=${encodeURIComponent(dirKey(t.dir))}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ engine: k.engine, voice: picked.name, voiceId: picked.id }),
      });
      const saved = await r.json();
      if (!r.ok || !saved.ok) throw new Error(saved.error ?? 'the voice could not be saved');
      narrKnown.set(dirKey(t.dir), { ...k, voice: saved.voice, voiceId: saved.voiceId });
      if (!nx.narrEl || narrVoiceChoice !== choice) return;
      narrVoiceChoice = null;
      if (onSaved) { nx.closeNarrPicker(); onSaved(); }
      else if (slides) armRevoice(t, slides);
      else nx.renderNarr('card');
    } catch (e) {
      choice.saving = false;
      choice.error = e.message;
      if (nx.narrEl && narrVoiceChoice === choice) nx.renderNarr('trackvoice');
    }
  }

  function armRevoice(t, slides, beat = null) {
    if (missingTrackVoice(knownOf(t))) return chooseTrackVoice(t, beat ? { onSaved: () => armRevoice(t, slides, beat) } : { slides });
    narrCardOf = t;
    narrConfirm = { t, slides, beat };
    nx.narrSel = 0;   // the yes, first
    nx.renderNarr('card');
  }

  async function confirmRevoice(confirm) {
    if (confirm.pending) return;
    const { t, slides } = confirm;
    const k = knownOf(t);
    if (confirm.line) return nx.regenerateLine(confirm);
    if (!k?.engine || nx.synthRecorder.recEl) return;
    if (missingTrackVoice(k)) return chooseTrackVoice(t, { slides });
    confirm.pending = true;
    confirm.error = null;
    nx.renderNarr('card');
    try {
      const resolved = await bridgeVoice(k);
      if (!nx.narrEl || narrConfirm !== confirm) return;
      if (!resolved.voice && !resolved.voiceId) throw new Error('the voice bridge returned no voice');
      if (confirm.beat) {
        await nx.regenerateWorkspaceBeat(confirm, { ...resolved, style: k.style ?? '' });
        if (narrConfirm === confirm) { narrConfirm = null; nx.switchWorkspace('Script'); }
      } else {
        nx.closeNarrPicker();
        await nx.revoiceTrack(t, slides, k, resolved);
      }
    } catch (e) {
      confirm.error = e.message;
    } finally {
      confirm.pending = false;
      if (nx.narrEl && narrConfirm === confirm) nx.renderNarr('card');
    }
  }

  return {
    knownOf,
    readFaceTrack,
    syncCamera,
    dirKey,
    filmedOf,
    narrKnown,
    rememberTracks,
    useVoice,
    voiceName,
    armRevoice,
    driftOf,
    oddOf,
    driftWhy,
    engineName,
    fixAct,
    isMine,
    onScreen,
    openVoiceCard,
    revoiceWhy,
    voiceLine,
    LIBRARY_URL,
    ON_SCREEN,
    PREVIEW_DEFAULT,
    addLibraryVoice,
    applyCharacter,
    cardFacts,
    cardTags,
    chooseTrackVoice,
    confirmRevoice,
    deckLang,
    lipsFact,
    lipsRow,
    lipsStale,
    missingTrackVoice,
    nowSaid,
    onScreenRows,
    openLibrary,
    previewClip,
    previewSlide,
    rosterHasLangs,
    saveTrackVoice,
    slidesSaid,
    tagEls,
    voiceChars,
    recTop,
    updateLipsync,
    applySolo,
    get previewOf() { return previewOf; },
    set previewOf(v) { previewOf = v; },
    get narrConfirm() { return narrConfirm; },
    set narrConfirm(v) { narrConfirm = v; },
    get narrDelete() { return narrDelete; },
    set narrDelete(v) { narrDelete = v; },
    get narrVoiceChoice() { return narrVoiceChoice; },
    set narrVoiceChoice(v) { narrVoiceChoice = v; },
    get langDefaulted() { return langDefaulted; },
    set langDefaulted(v) { langDefaulted = v; },
    get libArmed() { return libArmed; },
    set libArmed(v) { libArmed = v; },
    get libLang() { return libLang; },
    set libLang(v) { libLang = v; },
    get libResult() { return libResult; },
    set libResult(v) { libResult = v; },
    get libSearch() { return libSearch; },
    set libSearch(v) { libSearch = v; },
    get narrCardOf() { return narrCardOf; },
    set narrCardOf(v) { narrCardOf = v; },
    get narrFilter() { return narrFilter; },
    set narrFilter(v) { narrFilter = v; },
    get narrFilterFocus() { return narrFilterFocus; },
    set narrFilterFocus(v) { narrFilterFocus = v; },
    get previewAudio() { return previewAudio; },
    set previewAudio(v) { previewAudio = v; },
    get previewText() { return previewText; },
    set previewText(v) { previewText = v; },
  };
}
