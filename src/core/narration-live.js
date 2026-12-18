// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The live voice, SPEC PRESENTING: speaking the notes sentence by sentence
// through the voice bridge or the browser, the voices it offers, and the
// lookahead buffer that fetches the next sentences while one plays. Part of
// the narration (createNarration, narration.js), which hands it the context
// below, including the one set of generation counters that cancels a stale
// chain when the slide changes.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { CLICK_MARK, hasWords, spoken, stripAudioTags, voicedPauses } from '../../shared/sentences.mjs';
import { TONES, cutNote } from '../../shared/tone-cue.mjs';
import { beatPerformers, beatPresence, deckVoices, hasAi, trackCues, voiceLabel, voiceStyle, wantsLabels } from '../../shared/voice-marks.mjs';
import { BROWSER_ENGINE, browserPing, speakSentence } from './browser-voice.js';
import { createCharacter } from './character.js';
import { withPair } from '../../shared/together.mjs';
import { TIMER, TOAST } from './durations.js';
import { createFacePlacement } from './face-placement.js';
import { createFilmRecorder } from './film.js';
import { createLiveClipCache } from './live-clip-cache.js';
import { createSavedLines } from './narration-saved.js';
import {
  BEAT_PAUSE_S, SLIDE_PAUSE_S, liveClipKey, narrationTracks, notesDisplaySegsOf, notesDraft,
  notesPlain, notesSegsOf, notesTurnsOf, pauseFor, sentencePauseFor, stepPlan,
} from './narration.js';
import { readJson, readPref, writePref } from './prefs.js';
import { deckFetch } from './session.js';
import { TTS_TIMEOUT_MS, withTimeout } from './take-retry.js';
import { trackKey } from './voicetrack.js';

/**
 * @typedef {object} LiveVoiceContext
 * @property {*} charProbed (read and written: a live getter/setter)
 * @property {*} config
 * @property {*} debugLog
 * @property {*} instance
 * @property {*} bundledAudio (read live: a getter)
 * @property {*} engineName (read live: a getter)
 * @property {*} knownOf (read live: a getter)
 * @property {*} loadManifest (read live: a getter)
 * @property {*} micUnavailable (read live: a getter)
 * @property {*} openMicRecorder (read live: a getter)
 * @property {*} runtime
 * @property {*} logOnly
 * @property {*} narrView (read live: a getter)
 * @property {*} onScreenPart (read live: a getter)
 * @property {*} openNarrPicker (read live: a getter)
 * @property {*} overlays
 * @property {*} persistNarr
 * @property {*} playSlideFile (read live: a getter)
 * @property {*} previewBack (read live: a getter)
 * @property {*} recTally (read live: a getter)
 * @property {*} refreshWritePreview (read live: a getter)
 * @property {*} renderNarr (read live: a getter)
 * @property {*} root
 * @property {*} setCaption (read live: a getter)
 * @property {*} stopNarration (read live: a getter)
 * @property {*} toast
 * @property {*} ttsSpend (read and written: a live getter/setter)
 * @property {*} updateDebugState
 * @property {*} workspaceTab (read live: a getter)
 */

/** @param {LiveVoiceContext} nx */
export function createLiveVoice(nx) {
  const {
    config, debugLog, instance, logOnly, overlays, persistNarr, root, toast, updateDebugState,
  } = nx;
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
        probeVoiceEngines();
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
      // a deck with voices was not given this voice by anybody: nothing to save, nothing to announce
      const own = !!deckVoices(config.narration);
      if (!own) persistNarr();
      debugLog('tts', `voice ${was} is not on this bridge — using ${liveCfg.voice}`);
      if (narrSet?.live && !own) toast(`voice ${was} → ${liveCfg.voice} (this bridge speaks its own roster)`, TOAST.short);
    }
    useLiveVoice();
    return p;
  }

  // Each built-in tone carries the same tone twice (shared/tone-cue.mjs): a
  // Gemini-shaped instruction, and a short cue for ElevenLabs, which reads a
  // bracketed tag rather than a prompt. toneStyle() picks the one the live
  // engine can act on.
  const toneStyle = ([, geminiText, tag], engine = liveEngine) => (engine === 'elevenlabs' ? tag : geminiText);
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
  const toneCut = (style, { liveEngine: engine, liveAudioTags: tags } = { liveEngine, liveAudioTags }) => (engine === 'elevenlabs' && tags ? cutNote(style) : null);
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
    // The one exception (SPEC PRESENTING_VOICE, DIALOGUE): a deck that names
    // its voices in `narration.voices` has said who speaks, so it arrives ON,
    // each line in its own voice, unless Sound off was saved for it. Every
    // other deck keeps the rule above, and its saved `off`. A track chosen for
    // it on an earlier visit is not restored: it plays its voices, line by
    // line, and one folder played alone would be one voice of them.
    if (!saved?.off && deckVoices(config.narration)) narrSet = LIVE_TRACK;
  } catch { /* ignore */ }
  let narrating = false, narrAudio = null;
  let recordedBeat = null;
  function showRecordedBeat() {
    // a deck in several voices: who is on screen for this beat (DIALOGUE)
    if (recordedBeat?.track === narrSet && recordedBeat.slide === instance.state.slide) presenceOfTrackBeat(recordedBeat);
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
    root, config, debugLog, toast, onModeChange: (...a) => nx.refreshWritePreview(...a),
    async filmedSettingsFor(track, slide) {
      const known = nx.knownOf(track);
      if (known?.faces) return known.faces.includes(slide) ? known : null;
      if (!track.dir) return null;
      const m = await nx.loadManifest(track.dir + '/manifest.json').catch(() => null);
      return m?.slides?.[slide - 1]?.face === true ? m : null;
    },
    // the frame a filmed voice rests on while the other presenter speaks
    async restingFace({ id, dir, turn }, slide, beat) {
      if (!showMyFace) return null;
      await savedLines.load();
      const at = savedLines.restOf(id, dir, slide, beat, turn);
      return at && { src: `${at.dir}/${at.stem}.mp4`, end: at.end, settings: at.manifest };
    },
  });
  // Make my portrait (V → Who is on screen): a few seconds from the camera become the
  // talking head's portrait, prepared and kept by the lip-sync bridge.
  const film = createFilmRecorder({
    root, bridge: character.bridge, debugLog,
    seconds: Number(config.narration?.character?.filmSeconds) || 8,
    onUse: ({ name, steady }) => {
      nx.charProbed = false;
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

  // ── the voices of a dialogue (SPEC DIALOGUE) ─────────────────────────────
  // A deck with `narration.voices` sends each beat to the voice its notes name.
  // A deck without them never reaches any of this: `performersOf` is null and
  // every request is `liveVoiceRequest()`, as it always was, so its clips keep
  // their keys.
  // read again when the panel writes a voice (it replaces `narration.voices`)
  let voicesSeen, voicesRead = null;
  let performersMemo = new WeakMap();
  function voicesOfDeck() {
    const raw = config.narration?.voices;
    if (raw !== voicesSeen) {
      voicesSeen = raw;
      voicesRead = deckVoices(config.narration);
      performersMemo = new WeakMap();
    }
    return voicesRead;
  }
  // what the bridge said about each engine a voice of the deck is on, other
  // than its own: null while asking, false when it cannot speak it, else
  // whether it acts on audio tags
  const engineCaps = new Map();
  function probeVoiceEngines() {
    const voices = voicesOfDeck();
    if (!voices || onBrowser()) return;
    for (const e of new Set(voices.filter(hasAi).map((v) => v.engine))) {
      if (e === liveEngine || engineCaps.has(e)) continue;
      engineCaps.set(e, null);
      deckFetch(forEngine(PING_URL, e)).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((p) => {
        if (p?.engine === e) { engineCaps.set(e, { audioTags: p.audioTags === true }); return; }
        engineCaps.set(e, false);
        debugLog('tts', `voices: the bridge cannot speak ${e}, so the voice in the picker says its beats`);
      });
    }
  }
  // the beats' performers of a slide, read again only when its notes change
  function performersOf(sl) {
    const voices = voicesOfDeck();
    if (!voices) return null;
    const aside = instance._sections?.[sl - 1]?.querySelector('aside.notes');
    if (!aside) return null;
    const html = aside.innerHTML;
    const hit = performersMemo.get(aside);
    if (hit?.html === html) return hit.performers;
    const performers = beatPerformers(html, voices);
    performersMemo.set(aside, { html, performers });
    return performers;
  }
  /** Who says beat `seg` of slide `sl`, as the voice of the deck that performs it, or null. */
  const beatVoice = (sl, seg) => performersOf(sl)?.[seg] ?? null;
  /**
   * The turns of each beat of slide `sl` (DIALOGUE): for a beat in which a
   * second voice speaks, `[{ text, said, entry }]` in order, each turn's words
   * and the voice that performs it; null for a beat in one voice, and for a
   * deck with no voices.
   */
  const turnsOf = (sl) => notesTurnsOf(instance._sections?.[sl - 1]?.querySelector('aside.notes'), voicesOfDeck());
  // ── the lines saved with the deck (SPEC DIALOGUE) ────────────────────────
  // A deck with voices plays each line from the audio saved for it when that
  // is in step with the notes. Only a recording-only voice with no take
  // has to wait for the presenter. Other missing lines use their own AI.
  const savedLines = createSavedLines({
    voices: () => voicesOfDeck(), tracks: () => narrSets,
    loadManifest: (url) => nx.loadManifest(url), audioUrl: (url) => nx.bundledAudio?.(url) ?? url,
  });
  /** Can a line with no saved audio be generated now? By a voice service only: the browser's own voice reads no voice of the deck. */
  const canGenerate = () => liveFound && !onBrowser();
  const linesMemo = new WeakMap();
  /**
   * The lines of slide `sl`: per ⟨CLICK⟩ segment, null for a beat with no
   * words, else its lines in order (one, or one per turn), each `{ text, id,
   * said, entry, file, lack }`: the voice it is written for, the voice that
   * performs it, the saved file that says it now (or null), and, with no
   * file, why it cannot be said: `take` (a recorded voice with no take of it)
   * or `bridge` (it would be generated, and no voice service answers). Null
   * for a deck with no voices.
   */
  function slideLines(sl) {
    const voices = voicesOfDeck();
    const aside = instance._sections?.[sl - 1]?.querySelector('aside.notes');
    if (!voices || !aside) return null;
    const html = aside.innerHTML;
    const tag = `${savedLines.version}|${canGenerate()}`;
    const hit = linesMemo.get(aside);
    if (hit && hit.html === html && hit.voices === voices && hit.tag === tag) return hit.lines;
    const segs = notesSegs(sl);
    const who = performersOf(sl) ?? [];
    const turns = turnsOf(sl);
    const count = segs.filter(hasWords).length;
    let k = 0;
    const lines = segs.map((text, seg) => {
      if (!hasWords(text)) return null;
      k++;
      const parts = turns?.[seg] ?? [{ text, ...(who[seg] ?? performerOfDefault(voices)) }];
      const beat = { n: sl, k, count, text, voice: who[seg]?.id ?? voices[0].id, parts };
      return parts.map((p, i) => {
        const line = savedLines.lineOf(beat, i);
        const lack = line.file ? null : p.entry?.dir && !hasAi(p.entry) ? 'take' : canGenerate() ? null : 'bridge';
        return { text: p.text, id: p.id, said: p.said, entry: p.entry, ...line, lack };
      });
    });
    linesMemo.set(aside, { html, voices, tag, lines });
    return lines;
  }
  /**
   * The joined track the deck lists, when that is all it can play: nothing
   * can be generated, and no line is known to be saved, because the manifests
   * that say so could not be read. That is a bundle opened from disk, which
   * carries a listed track's audio and not its manifest. Else null.
   */
  async function wholeTrack() {
    if (!voicesOfDeck() || canGenerate()) return null;
    const listed = narrSets.find((t) => !t.manifest && /(?:^|\/)dialogue\/?$/.test(String(t.dir ?? '')));
    if (!listed) return null;
    await savedLines.load();
    for (let sl = 1; sl <= instance.state.totalSlides; sl++) {
      if (slideLines(sl)?.some((beat) => beat?.some((line) => line.file))) return null;
    }
    return listed;
  }
  const performerOfDefault = (voices) => ({ id: voices[0].id, said: voices[0].id, entry: voices[0] });
  /** Does this deck put each voice's name before its words (`narration.labels`, DIALOGUE)? */
  const labelsOn = () => wantsLabels(config.narration);
  /**
   * The voice whose lines you say yourself while presenting (DIALOGUE): chosen
   * for this presentation under Voices in this deck, never written into the
   * deck, and kept for this tab only, so a reload mid-talk keeps it and the
   * deck anyone else opens is narrated in full. The live voice says nothing of
   * it: at its lines it shows them, and waits for →.
   */
  const yoursKey = 'decklight-yours:' + location.pathname;
  let yours = (() => { try { return sessionStorage.getItem(yoursKey) || null; } catch { return null; } })();
  /** Your voice, while the deck still has it; else null. */
  const yourVoice = () => (yours && voicesOfDeck()?.some((v) => v.id === yours) ? yours : null);
  function setYourVoice(id) {
    yours = id || null;
    try { if (yours) sessionStorage.setItem(yoursKey, yours); else sessionStorage.removeItem(yoursKey); } catch { /* private mode */ }
    // the step on screen is planned again: from your line, or from the voice now saying it
    if (narrating && narrSet?.live) playLive();
  }
  /** Is sentence `i` of a step's plan (stepAudio) one of your lines? */
  const isYours = (plan, i) => { const me = yourVoice(); return !!me && plan.whoOf?.[i] === me; };
  /** Who is on screen while voice `said` speaks, with the other presenter when the deck shows two (DIALOGUE). */
  const presenceFor = (said, file = null, turn = 0) => {
    const { slide } = instance.state;
    const p = beatPresence(voicesOfDeck(), said, showMyFace && !!file?.film);
    return withPair(p, config.narration, said, yourVoice(), turn, (side) => showMyFace
      && !!slideLines(slide)?.some((b) => b?.some((l) => l.said === side.id && l.filmed)));
  };
  /** Who is on screen while you say your line: the deck's character listens, your camera is not filmed. */
  function yourPresence(id = yourVoice()) {
    const p = presenceFor(id);
    if (!p) return null;
    if (p.kind === 'deck') return { kind: 'deck', listening: true };
    return p.kind === 'camera' ? { ...p, kind: 'nobody' } : p;
  }
  /** Who speaks after sentence `j - 1` of step `step`: later in the step, else at the next step or slide. */
  function voiceAfter(sl, step, plan, j) {
    if (j < plan.sentences.length) return plan.whoOf?.[j] ?? null;
    for (let s = sl, st = step + 1; s <= instance.state.totalSlides; s++, st = 0) {
      for (; st <= buildSteps(s); st++) {
        const next = stepAudio(s, st);
        if (next.sentences.length) return next.whoOf?.[0] ?? voicesOfDeck()?.[0]?.id ?? null;
      }
    }
    return null;
  }
  /**
   * Hold the narration at your line until you are done with it: → goes on
   * (within the beat when other lines follow yours, else to the next build as
   * always), ← says the other voice's line before yours again when it is in
   * this step (else goes back as always). Resolves 'on', 'done', the sentence
   * to say again, or 'gone' when the deck moved or the narration stopped.
   */
  function waitForYou(stale, { mid, back }) {
    return new Promise((done) => {
      const finish = (answer) => {
        clearInterval(poll);
        if (nx.runtime?.stepHook === hook) nx.runtime.stepHook = null;
        done(answer);
      };
      const hook = (dir) => {
        if (dir > 0) { finish(mid ? 'on' : 'done'); return mid; }
        if (back != null) { finish(back); return true; }
        finish('gone');
        return false;
      };
      const poll = setInterval(() => { if (stale()) finish('gone'); }, TIMER.pausePoll);
      if (nx.runtime) nx.runtime.stepHook = hook;
    });
  }
  /**
   * A line of a recorded voice that has no take (DIALOGUE): its words on the
   * deck, with the way to record them. Nobody else reads it, and → goes on.
   */
  function showMissingLine({ name, words, entry, slide }) {
    const el = document.createElement('div');
    el.className = 'decklight-line-missing';
    el.setAttribute('role', 'status');
    const why = nx.micUnavailable?.() || '';
    const record = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Record…', disabled: !!why, title: why });
    record.addEventListener('click', () => {
      nx.stopNarration(`recording ${name}'s lines on slide ${slide}`);
      nx.openMicRecorder({ dir: entry?.dir, label: name, only: [slide] });
    });
    el.append(Object.assign(document.createElement('strong'), { textContent: `${name} has no recording of this line` }),
      Object.assign(document.createElement('q'), { textContent: words }),
      record, Object.assign(document.createElement('small'), { textContent: '→ goes on' }));
    root.append(el);
    return el;
  }
  /**
   * Said once per deck in a visit, the first time a line is generated rather
   * than played from what is saved (DIALOGUE): the engine and its price note.
   * It asks nothing. A deck whose lines are all saved never says it.
   */
  const generatingKey = 'decklight-generating:' + location.pathname;
  let generatingSaid = (() => { try { return sessionStorage.getItem(generatingKey) === '1'; } catch { return false; } })();
  function sayGenerating(request) {
    if (generatingSaid || !voicesOfDeck() || nx.recTally || !request?.engine || request.engine === BROWSER_ENGINE) return;
    generatingSaid = true;
    try { sessionStorage.setItem(generatingKey, '1'); } catch { /* private mode */ }
    const name = nx.engineName?.(request.engine) ?? request.engine;
    const say = (cost) => toast(`Lines not saved with the deck are generated as they are said · ${name}${cost ? ` · ${cost}` : ''}`, TOAST.long, { error: false });
    deckFetch(ENGINES_URL).then((r) => (r.ok ? r.json() : null)).catch(() => null).then((j) => {
      const list = Array.isArray(j) ? j : j?.engines;
      say((Array.isArray(list) ? list.find((e) => e.name === request.engine) : null)?.cost ?? '');
    });
  }
  /** What the speaker view shows of your line (speaker.js), and tells it. */
  function showYourLine(line) {
    if (nx.runtime) {
      nx.runtime.yourLine = line;
      nx.runtime.notifySpeaker?.();
    }
  }
  /**
   * A slide's beats as captions and the transcript show them: as written, or
   * with speaker labels each beat's voice before it, and in a beat in turns
   * each turn's (`Batchy: …`). `display` keeps the paragraph breaks captions
   * show; turns are a paragraph each.
   */
  function labelledSegs(sl, display = false) {
    const segs = display ? notesDisplaySegs(sl) : notesSegs(sl);
    if (!labelsOn() || !performersOf(sl)) return segs;
    const voices = voicesOfDeck();
    const turns = turnsOf(sl);
    return segs.map((seg, k) => {
      if (!seg) return seg;
      if (turns?.[k]) return turns[k].map((t) => `${voiceLabel(voices, t.id)}: ${t.text}`).join(display ? '\n\n' : ' ');
      return `${voiceLabel(voices, beatVoice(sl, k)?.id)}: ${seg}`;
    });
  }
  /**
   * …and while a beat of a saved track plays: a joined track's, read off its
   * manifest (who said beat file KK is `voices[KK-1]`), as `decklight video`
   * reads it. Any other track is the deck as it is.
   */
  function presenceOfTrackBeat(beat) {
    const voices = voicesOfDeck();
    if (!voices || !beat.track?.dir) return;
    nx.loadManifest(beat.track.dir + '/manifest.json').catch(() => null).then((m) => {
      if (recordedBeat !== beat) return;
      cueOff?.();
      if (m?.recorder !== 'dialogue') { character.presence(null); return; }
      // the speaker changes inside the file at each turn (and, for a whole
      // slide's file, each beat): followed by the time the audio is at
      const cues = trackCues(m.slides?.[beat.slide - 1], Number(beat.segment) || null, m.gap, true);
      if (!cues.length) { character.presence(presenceFor(null)); return; }
      let shown = -1;
      const follow = () => {
        if (recordedBeat !== beat) { cueOff?.(); return; }
        const t = narrAudio?.currentTime ?? 0;
        let k = 0;
        while (k + 1 < cues.length && cues[k + 1].at <= t) k++;
        if (k === shown) return;
        shown = k;
        const cue = cues[k];
        const dir = beat.track.dir;
        const film = cue.face && cue.file ? `${dir}/${cue.file.replace(/\.\w+$/, '.mp4')}` : null;
        const file = { dir, file: cue.file, film, settings: film ? m : null, clipStart: cue.at };
        character.presence(presenceFor(cue.said, file, cue.turn));
        if (cue.file && character.mode !== 'off') {
          character.attachAudio(narrAudio);
          character.beginSlide(file, beat.slide, null, `${dir}/${cue.file}`, beat.beat);
        }
      };
      follow();
      if (cues.length > 1 && narrAudio) {
        const el = narrAudio;
        el.addEventListener('timeupdate', follow);
        cueOff = () => { el.removeEventListener('timeupdate', follow); cueOff = null; };
      }
    });
  }
  let cueOff = null;
  /**
   * The request a beat is sent with: its AI voice's engine, voice and style,
   * or, for a beat the live voice cannot perform, the voice in the picker.
   */
  const beatRequest = (sl, seg) => voiceRequest(beatVoice(sl, seg)?.entry);
  /** The request a voice of the deck is sent with (its config `entry`), as `beatRequest`. */
  function voiceRequest(entry) {
    if (!hasAi(entry) || !liveFound || onBrowser()) return liveVoiceRequest();
    // Another engine than the bridge's own is asked for by name, as the
    // bridge allows; once it has said it cannot speak it (probeVoiceEngines),
    // the picker's voice says the beat. Until it has said whether that engine
    // acts on audio tags, it is sent none.
    const own = entry.engine === liveEngine;
    if (!own && !engineCaps.has(entry.engine)) probeVoiceEngines();   // a voice the panel just gave an engine
    const caps = own ? { audioTags: liveAudioTags } : engineCaps.get(entry.engine);
    if (caps === false) return liveVoiceRequest();
    return {
      engine: entry.engine, model: entry.model ?? (own ? liveModel : null), voice: entry.voice ?? entry.voiceId,
      ...(entry.voiceId ? { voiceId: entry.voiceId } : {}),
      style: voiceStyle(entry),
      audioTags: caps?.audioTags ?? false,
    };
  }
  /** The request sentence `i` of a step is sent with: the beat's voice in a deck with voices. */
  function sentenceRequest(sl, step, i) {
    if (!performersOf(sl)) return liveVoiceRequest();
    return stepAudio(sl, step).requests?.[i] ?? liveVoiceRequest();
  }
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
    const tally = nx.recTally;
    const counts = tally && !tally.seen.has(key);
    if (counts) tally.seen.add(key);
    if (!liveCache.has(key)) {
      sayToneCut();
      // a deck with voices: the first line that is generated, played now or fetched ahead, is said to be
      sayGenerating(request);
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
          if (cost) nx.ttsSpend += cost;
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
  function stepAudio(sl, step, audioTags) {
    const segs = notesSegs(sl);
    const beats = step < buildSteps(sl) ? [segs[step]] : segs.slice(step);
    // a caller that names the voice's audio tags speaks the step in that one
    // voice (the synthesized recorder, which records a track in one voice)
    if (audioTags !== undefined || !performersOf(sl)) return stepPlan((audioTags ?? liveAudioTags) ? beats.map(voicedPauses) : beats);
    // A deck with voices (SPEC DIALOGUE): each beat goes to its own voice,
    // and a beat's `[pause]` is that voice's to hold when it can. `requests`
    // is the request of each sentence, beside the sentences, and `saidOf`
    // the voice that says it. A beat in turns is planned turn by turn, so a
    // turn never shares a sentence with the next one, and the sentence pause
    // falls between them, as in the joined track.
    const turns = turnsOf(sl);
    const lines = slideLines(sl);
    const parts = [];
    beats.forEach((b, k) => {
      const list = turns?.[step + k];
      // what is saved for each line, or why it cannot be said (slideLines)
      const at = (j) => ({ file: lines?.[step + k]?.[j]?.file ?? null, lack: lines?.[step + k]?.[j]?.lack ?? null });
      if (list) list.forEach((t, j) => parts.push({ k, text: t.text, ask: voiceRequest(t.entry), said: t.said, turn: j + 1, who: t.id, ...at(j) }));
      else parts.push({ k, text: b, ask: beatRequest(sl, step + k), said: beatVoice(sl, step + k)?.said ?? null, turn: null, who: beatVoice(sl, step + k)?.id ?? null, ...at(0) });
    });
    const plan = stepPlan(parts.map((p) => (p.ask.audioTags ? voicedPauses(p.text) : p.text)));
    // …and back to one run per beat, the unit every reader of a plan counts in
    const runs = plan.segRuns;
    plan.segRuns = [];
    plan.segStarts = new Set();
    plan.requests = [];
    plan.segOf = [];
    plan.saidOf = [];
    plan.turnOf = [];
    plan.whoOf = [];
    // the line each sentence is of, the file saved for that line, and why a line with none cannot be said
    plan.partOf = [];
    plan.fileOf = [];
    plan.lackOf = [];
    for (const run of runs) {
      const p = parts[run.seg];
      const last = plan.segRuns[plan.segRuns.length - 1];
      if (last?.seg === p.k) last.count += run.count;
      else { plan.segRuns.push({ seg: p.k, from: run.from, count: run.count }); plan.segStarts.add(run.from); }
      for (let j = 0; j < run.count; j++) {
        plan.requests[run.from + j] = p.ask;
        plan.segOf[run.from + j] = step + p.k;
        plan.saidOf[run.from + j] = p.said;
        plan.turnOf[run.from + j] = p.turn;
        plan.whoOf[run.from + j] = p.who;
        plan.partOf[run.from + j] = run.seg;
        plan.fileOf[run.from + j] = p.file;
        plan.lackOf[run.from + j] = p.lack;
      }
    }
    return plan;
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
  const sentenceKey = (sl, step, i, text, request = sentenceRequest(sl, step, i)) =>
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
  function fetchLiveSentence(sl, step, i, text, request = sentenceRequest(sl, step, i)) {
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
        const plan = stepAudio(sl, step);
        const sentences = plan.sentences;
        // your own lines are said by you: nothing to synthesize (DIALOGUE)
        // nor is a line saved with the deck, or one that cannot be said at all
        for (let i = 0; i < sentences.length && out.length < count; i++) {
          if (!isYours(plan, i) && !plan.fileOf?.[i] && !plan.lackOf?.[i]) out.push([sl, step, i, sentences[i]]);
        }
      }
      sl += 1;
      step = 0;
    }
    return out;
  }
  async function fillLiveBuffer() {
    const gen = ++bufferGen; // newest fill wins; stale workers exit
    // what is saved is known first: a saved line is never asked of the bridge
    if (voicesOfDeck()) { await savedLines.load(); if (gen !== bufferGen) return; }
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
      nx.playSlideFile();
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
    if (nx.onScreenPart.previewOf != null) {
      const mine = nx.onScreenPart.previewOf === sl;
      nx.onScreenPart.previewOf = null;
      if (mine) {
        nx.stopNarration(`preview of slide ${sl} over · ⎵ plays on from here, V changes it`);
        // previewed from the export's round trip: back in the panel, with its way back
        if (nx.workspaceTab) nx.renderNarr(nx.narrView);
        else if (nx.previewBack) nx.openNarrPicker('tracks');
        return;
      }
    }
    if (narrationHolds(sl)) return;
    // The talk is over. Said, and the voice handed back — it used to stay
    // "on" in silence, and P then read as the thing that was broken.
    if (sl >= instance.state.totalSlides) return nx.stopNarration(END_OF_TALK);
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
    // a deck with voices: what is saved with it is read before the step is planned
    if (voicesOfDeck()) { await savedLines.load(); if (gen !== segGen) return; }
    fillLiveBuffer(); // (re-)arm the lookahead from the new position
    if (!notesText(sl)) {
      if (narrationHolds(sl)) { debugLog('narr', `hold on slide ${sl} — manual advance`); return; }
      // nothing to say on this slide at all — skip it after a short beat
      setTimeout(() => {
        if (gen !== segGen || !narrating || !narrSet?.live) return;
        if (instance.state.slide !== sl) return;
        if (sl < instance.state.totalSlides) instance.goto(sl + 1, 0);
        else nx.stopNarration(END_OF_TALK);
      }, 400);
      return;
    }
    warnSegOverflow(sl);
    const plan = stepAudio(sl, step);
    const { sentences, before, after, bare } = plan;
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
        // Your line (DIALOGUE): shown, never said by the voice, and held until →.
        // The run of your sentences from here is one line; the caption is its
        // words, the character listens, the speaker view shows it and who is next.
        if (isYours(plan, i)) {
          // after the build that started this chain has landed: it clears the caption
          await new Promise((r) => setTimeout(r, 0));
          if (stale()) return;
          let j = i;
          while (j < sentences.length && isYours(plan, j)) j++;
          const words = sentences.slice(i, j).map(stripAudioTags).join(' ');
          const voices = voicesOfDeck();
          nx.setCaption(labelsOn() ? `${voiceLabel(voices, yourVoice())}: ${words}` : words);
          character.presence(yourPresence());
          const next = voiceAfter(sl, step, plan, j);
          const line = { words, next: next ? voiceLabel(voices, next) : null };
          showYourLine(line);
          // ← says again the other voice's lines just before yours, when they are in this step
          let back = null;
          if (i > 0) { back = i - 1; while (back > 0 && !isYours(plan, back - 1) && plan.whoOf?.[back - 1] === plan.whoOf?.[i - 1]) back--; }
          let answer;
          // taken down only if it is still this line: → may already have shown the next one
          try { answer = await waitForYou(stale, { mid: j < sentences.length, back }); } finally { if (nx.runtime?.yourLine === line) showYourLine(null); }
          if (answer === 'gone' || answer === 'done') return;
          if (typeof answer === 'number') { i = answer - 1; continue; }
          spoke++;
          i = j - 1;
          continue;
        }
        // A line that cannot be said (DIALOGUE). One that would be generated,
        // with no voice service to generate it, stops the narration with the
        // reason and the fix. One of a recorded voice with no take is read by
        // nobody else: its words are shown with the way to record it, and the
        // narration holds there until →.
        const lack = plan.lackOf?.[i] ?? null;
        if (lack) {
          let j = i;
          while (j < sentences.length && plan.partOf[j] === plan.partOf[i]) j++;
          const words = sentences.slice(i, j).map(stripAudioTags).join(' ');
          const voices = voicesOfDeck();
          const name = voiceLabel(voices, plan.whoOf[i]);
          if (lack === 'bridge') {
            debugLog('narr', `slide ${sl} seg ${step}: ${name}'s line is not saved and no voice service answers — narration stopped`);
            nx.stopNarration(`🔇 ${name}'s line on slide ${sl} is not saved with the deck, and no voice service is running to generate it`
              + ' — auto-advance stopped · open the deck with: decklight <deck.html>');
            return;
          }
          await new Promise((r) => setTimeout(r, 0));   // after the build that started this chain has landed
          if (stale()) return;
          const entry = voices.find((v) => v.id === plan.saidOf[i]) ?? null;
          nx.setCaption(labelsOn() ? `${name}: ${words}` : words);
          character.presence(yourPresence(plan.saidOf[i]));
          const next = voiceAfter(sl, step, plan, j);
          const line = { words, next: next ? voiceLabel(voices, next) : null, missing: name };
          showYourLine(line);
          const notice = showMissingLine({ name, words, entry, slide: sl });
          let answer;
          try { answer = await waitForYou(stale, { mid: j < sentences.length, back: null }); } finally {
            if (nx.runtime?.yourLine === line) showYourLine(null);
            notice.remove();
          }
          if (answer === 'gone' || answer === 'done') return;
          spoke++;
          i = j - 1;
          continue;
        }
        // A line saved with the deck (DIALOGUE): its file says the whole line,
        // its pauses in it, and nothing is asked of the voice service.
        const file = plan.fileOf?.[i] ?? null;
        let end = i;
        if (file) while (end + 1 < sentences.length && plan.partOf[end + 1] === plan.partOf[i]) end++;
        // ⟨PAUSE⟩ at the head of the beat: the build has landed, let it sit
        if (!file && before[i] && !(await holdFor(before[i] * markerPause(sl), stale))) return;
        const key = file ? `saved|${file.url}` : sentenceKey(sl, step, i, sentences[i]);
        const release = file ? () => {} : liveCache.hold(key, 'playback');
        releaseLiveClip = release;
        let clip;
        if (file) clip = { url: file.url };
        else {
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
            nx.stopNarration(liveFailure(err));
            return;
          }
        }
        if (stale() || !clip) { release(); if (stale()) return; continue; }
        // a saved line is all its sentences; a generated one is this sentence
        const words = sentences.slice(i, end + 1).map(stripAudioTags);
        const said = words.join(' ');
        // captions follow the voice, not the notes — and a tag is not a word;
        // with speaker labels, the voice's name before its words (DIALOGUE)
        const label = labelsOn() ? `${voiceLabel(voicesOfDeck(), plan.whoOf?.[i])}: ` : '';
        nx.setCaption(label + words[0]);
        let blocked = false;
        let failed = false;
        if (clip.speech != null) {
          // The browser's own voice: no clip and no element, the sentence goes
          // straight to the speakers — and there is no sound for lip-sync to read
          try {
            await speakSentence(browserSynth(), SpeechSynthesisUtterance, { text: clip.speech, voice: liveCfg.voice, rate: narrRate });
          } catch (err) {
            if (stale()) { release(); return; }
            if (!String(err?.message ?? err).endsWith('not-allowed')) {
              debugLog('narr', `browser voice failed (slide ${sl} seg ${step} #${i + 1}) — narration stopped`);
              nx.stopNarration(liveFailure(err));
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
          // a deck in several voices: who is on screen while this sentence is said (DIALOGUE)
          const by = performersOf(sl) ? plan.saidOf?.[i] : undefined;
          if (by !== undefined) character.presence(presenceFor(by, file, plan.turnOf[i]));
          // a talking head rests while another voice speaks: it is not handed that voice's line
          if (character.mode !== 'off' && !(character.listening && character.mode === 'video')) {
            character.attachAudio(narrAudio);
            if (!file) character.beginSentence(key, clip, said, { slide: sl, beat: step + 1 });
            // a saved beat brings its own lip-sync and its filmed face, read beside its file
            else character.beginSlide(file, sl, file.seg, file.url, step + 1);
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
          // a saved line of several sentences: the caption moves through them with the audio
          let followOff = null;
          if (file && words.length > 1) {
            const el = narrAudio;
            const total = words.reduce((n, w) => n + w.length, 0) || 1;
            let shown = 0;
            const follow = () => {
              if (!(el.duration > 0)) return;
              let at = (el.currentTime / el.duration) * total;
              let k = 0;
              while (k < words.length - 1 && at > words[k].length) { at -= words[k].length; k++; }
              if (k !== shown) { shown = k; nx.setCaption(label + words[k]); }
            };
            el.addEventListener('timeupdate', follow);
            followOff = () => el.removeEventListener('timeupdate', follow);
          }
          const ended = await new Promise((done) => {
            finishLiveAudio = () => done(false);
            narrAudio.onended = () => done(true);
            // a saved file that is not there is said, never passed over in silence
            if (file) narrAudio.onerror = () => { failed = true; done(true); };
            narrAudio.play().catch(() => { if (!failed) blocked = true; done(true); });
          });
          followOff?.();
          if (narrAudio) narrAudio.onerror = null;
          if (ended && releaseLiveClip === release) finishLiveAudio = null;
        }
        release();
        if (releaseLiveClip === release) releaseLiveClip = null;
        if (stale()) return;
        if (failed && file.from === 'take' && canGenerate() && hasAi(voicesOfDeck()?.find((v) => v.id === plan.saidOf[i]))) {
          // A WAV can be removed between reading the manifest and playback.
          for (let j = i; j <= end; j++) plan.fileOf[j] = null;
          i--;
          continue;
        }
        if (failed) {
          nx.stopNarration(`🔇 ${file.dir}/${file.file} would not load — auto-advance stopped · press the tilde key for messages`);
          return;
        }
        if (blocked) {
          // the browser refused to play unprompted — the audio exists, so this
          // is one click away, and the deck waits rather than running on mute
          nx.stopNarration('🔇 the browser blocked audio — click the deck once, then V — the slides wait for the voice');
          return;
        }
        spoke++;
        i = end;
        // The breath at the full stop. Between sentences only — the beat and
        // slide pauses own what comes after the last one — and gated exactly
        // like them, so P holds it and a keypress mid-breath wins.
        // A ⟨PAUSE⟩ after this sentence holds on top of it — and after the
        // LAST one too, before the beat pause, which is the author's to spend.
        // A saved line holds its own pauses, in its file.
        const hold = (i < sentences.length - 1 ? sentencePause(sl) : 0) + (file ? 0 : after[i] * markerPause(sl));
        if ((i < sentences.length - 1 || hold > 0) && !(await holdFor(hold, stale))) return;
      }
      if (stale()) return;
      // Nothing spoken, but words to speak: the audio never played, so the deck
      // must not move on. (A segment with no words at all is a legitimate silent
      // beat and still advances.)
      if (!spoke && sentences.length) {
        nx.stopNarration('🔇 the voice did not play — auto-advance stopped · press the tilde key for messages');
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

  return {
    END_OF_TALK,
    LIVE_LOOKAHEAD,
    LIVE_TRACK,
    advanceFrom,
    browserSynth,
    buildSteps,
    character,
    fillLiveBuffer,
    liveCache,
    liveLeft,
    liveVoiceRequest,
    modeNow,
    narrSets,
    narrationHolds,
    notesSegs,
    notesText,
    onBrowser,
    playLive,
    positionKey,
    probeLive,
    sentenceKey,
    showRecordedBeat,
    stepSentences,
    stopLiveClip,
    toggleNarrPause,
    upcomingSentences,
    voiceKey,
    warnSegOverflow,
    notesDisplaySegs,
    labelledSegs,
    narrKey,
    useLiveVoice,
    sayToneCut,
    film,
    LIVE_URL,
    TTS,
    bridgeVoice,
    placement,
    toneStyle,
    notesDraftOf,
    showFaceKey,
    ENGINES_URL,
    PING_URL,
    VOICES_INSTALL_URL,
    adoptBridge,
    changeNarrRate,
    forEngine,
    narrExpanded,
    toneCut,
    fetchLiveSentence,
    markerPause,
    sentencePause,
    stepAudio,
    liveStyle,
    voicesOfDeck,
    beatVoice,
    yourVoice,
    setYourVoice,
    slideLines,
    savedLines,
    canGenerate,
    wholeTrack,
    get bufferGen() { return bufferGen; },
    set bufferGen(v) { bufferGen = v; },
    get chainActive() { return chainActive; },
    set chainActive(v) { chainActive = v; },
    get chainGen() { return chainGen; },
    set chainGen(v) { chainGen = v; },
    get liveCfg() { return liveCfg; },
    set liveCfg(v) { liveCfg = v; },
    get liveFound() { return liveFound; },
    set liveFound(v) { liveFound = v; },
    get narrAudio() { return narrAudio; },
    set narrAudio(v) { narrAudio = v; },
    get narrAudioAt() { return narrAudioAt; },
    set narrAudioAt(v) { narrAudioAt = v; },
    get narrPaused() { return narrPaused; },
    set narrPaused(v) { narrPaused = v; },
    get narrRate() { return narrRate; },
    set narrRate(v) { narrRate = v; },
    get narrSet() { return narrSet; },
    set narrSet(v) { narrSet = v; },
    get narrating() { return narrating; },
    set narrating(v) { narrating = v; },
    get recordedBeat() { return recordedBeat; },
    set recordedBeat(v) { recordedBeat = v; },
    get segGen() { return segGen; },
    set segGen(v) { segGen = v; },
    get liveEngine() { return liveEngine; },
    set liveEngine(v) { liveEngine = v; },
    get toneCutSaid() { return toneCutSaid; },
    set toneCutSaid(v) { toneCutSaid = v; },
    get liveStylable() { return liveStylable; },
    set liveStylable(v) { liveStylable = v; },
    get liveVoices() { return liveVoices; },
    set liveVoices(v) { liveVoices = v; },
    get showMyFace() { return showMyFace; },
    set showMyFace(v) { showMyFace = v; },
    get liveAudioTags() { return liveAudioTags; },
    get liveCaveat() { return liveCaveat; },
    set liveCaveat(v) { liveCaveat = v; },
    get liveLang() { return liveLang; },
    set liveLang(v) { liveLang = v; },
    get liveMenu() { return liveMenu; },
    set liveMenu(v) { liveMenu = v; },
    get liveModel() { return liveModel; },
    set liveModel(v) { liveModel = v; },
    get livePing() { return livePing; },
    set livePing(v) { livePing = v; },
  };
}
