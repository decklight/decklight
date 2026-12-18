// Animated lip-synced character — SPEC PRESENTING. An overlay in a stage corner
// whose mouth follows the narration. Two render modes behind one controller:
//
//   viseme — a layered 2D character ([data-mouth] groups, character-art.js by
//            default). Timelines come from the lipsync bridge (`decklight
//            lipsync` → Rhubarb) per SENTENCE in live mode, or from
//            slide-NN.visemes.json (tools/lipsync.mjs) in recorded mode. A
//            30 Hz sync loop maps narrAudio.currentTime → the active cue, so
//            pause (⎵) and voice speed (< >) need no extra wiring. (An
//            interval, not rAF: cues are ~100 ms apart so 30 Hz is visually
//            identical, and it keeps ticking in hidden tabs and under
//            headless virtual time, where rAF stalls.)
//   video  — a muted talking-head <video> (Wav2Lip/SadTalker behind the same
//            bridge; slide-NN.mp4 in recorded mode). Audio ALWAYS comes from
//            narrAudio — muted video is immune to autoplay policy — and the
//            loop keeps the lips on what is HEARD (lipTarget): nudging the
//            video's rate for small drift, seeking for large.
//
// Live-mode prefetch rides the engine's existing 10-sentence lookahead: the
// buffer worker calls prefetchSentence() with the sentence's audio promise,
// so lip-sync data is warmed by the same window/workers/cancellation as the
// audio itself. Caches hold PROMISES keyed like liveCache (failures
// self-evict), so play and prefetch share one request.
//
// Degradation: if the bridge is down, or a recorded beat has no sidecar (or
// another take's), fall back per config — 'voice' (default) reads the mouth
// from the audio itself (shared/mouth.mjs: no Rhubarb, less exact), with the
// coarse loudness mouth while that is read; 'amplitude' is the loudness mouth
// alone, from a WebAudio analyser; 'hide' shows the idle face.
// Audio playback NEVER waits on lip-sync.

import { EDIT_RELAY_PATHS } from '../../shared/edit-routes.mjs';
import { DEFAULT_CHARACTER_SVG, LISTENING, VISEMES } from './character-art.js';
import { readJson, writeJson } from './prefs.js';
import { faceLayout, FACE_CORNER } from '../../shared/face-layout.mjs';
import { deckFetch, sessionUrl } from './session.js';
import { faceKeyParams, validFaceCrop } from '../../shared/face-key.mjs';
import { timelineFits } from '../../shared/viseme-fit.mjs';
import { mouthTimeline, wavSamples } from '../../shared/mouth.mjs';
import { TOAST } from './durations.js';
import { createPairRests } from './character-pair.js';

// ── pure core (unit-tested; no DOM) ─────────────────────────────────────────

// The mouth shape at time t: the last cue with cue.t <= t. Outside the
// timeline (before the first cue, past duration) the mouth rests at X.
export function cueAt(timeline, t) {
  const cues = timeline?.cues;
  if (!cues?.length || !(t >= 0)) return 'X';
  if (timeline.duration && t >= timeline.duration) return 'X';
  let lo = 0, hi = cues.length - 1, hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].t <= t) { hit = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (hit < 0) return 'X';
  const v = cues[hit].v;
  return VISEMES.includes(v) ? v : 'X';
}

// Concatenate per-sentence timelines into one slide timeline — the viseme
// counterpart of the synthesized recorder's WAV stitcher, using the SAME gap values so the JSON
// lines up with the stitched audio sample-for-sample. parts:
// [{ timeline, gap }] with gap = silence seconds BEFORE the part.
export function concatTimelines(parts) {
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const cues = [];
  const push = (t, v) => {
    if (cues.length && cues[cues.length - 1].v === v) return;
    cues.push({ t: r3(t), v });
  };
  let t = 0;
  for (const { timeline, gap = 0 } of parts) {
    if (gap > 0) { push(t, 'X'); t += gap; }
    for (const c of timeline?.cues ?? []) push(t + c.t, c.v);
    t += timeline?.duration ?? 0;
  }
  return { v: 1, kind: 'visemes', duration: r3(t), source: 'stitch', cues };
}

// ── controller ──────────────────────────────────────────────────────────────

/**
 * How to bring a talking-head clip back onto the voice, given how far AHEAD of
 * it the video is (`d`, seconds; negative = behind) and the voice's own rate:
 * a jump for a big gap, a few percent faster or slower for a small one — a
 * seek on every tick would stutter the mouth — and the voice's rate once
 * within 15 ms. Pure, so the rule is testable without a clip.
 */
export function lipCorrection(d, rate = 1) {
  if (Math.abs(d) > 0.25) return { seek: true, rate };
  if (Math.abs(d) > 0.015) return { seek: false, rate: rate * (d > 0 ? 0.92 : 1.08) };
  return { seek: false, rate };
}

// Insets refer to the original camera frame. object-fit:cover may already
// have taken some of that frame away, especially in the square medallion.
const crops = new WeakMap();
function applyCrop(video) {
  const crop = crops.get(video);
  const aspect = (video.videoWidth / video.videoHeight) || Number(video.dataset.posterAspect);
  const w = video.clientWidth, h = video.clientHeight;
  if (!crop || !aspect || !w || !h) return;
  const width = Math.max(w, h * aspect), height = Math.max(h, w / aspect);
  const inset = (pct, source, box) => Math.max(0, pct * source / 100 - (source - box) / 2) + 'px';
  video.style.clipPath = `inset(${inset(crop.top, height, h)} ${inset(crop.right, width, w)} ${inset(crop.bottom, height, h)} ${inset(crop.left, width, w)})`;
}
let cropObserver;
function cropVideo(video, crop) {
  if (validFaceCrop(crop) && Object.values(crop).some(Boolean)) {
    crops.set(video, crop);
    cropObserver ??= new ResizeObserver((entries) => entries.forEach(({ target }) => applyCrop(target)));
    cropObserver.observe(video);
    video.addEventListener('resize', cropSourceChanged);
    applyCrop(video);
  } else if (crops.delete(video)) {
    cropObserver.unobserve(video);
    video.removeEventListener('resize', cropSourceChanged);
    video.style.removeProperty('clip-path');
  }
  video.classList.toggle('face-cropped', crops.has(video));
}
function cropSourceChanged(event) { applyCrop(event.target); }

// The filter lives outside the stage so every printed page and the live
// medallion can reference it. SVG defaults to linearRGB; the movie uses sRGB.
function keyVideo(video, key, settings) {
  cropVideo(video, settings?.faceCrop);
  const spill = settings?.faceSpill !== false;
  const params = faceKeyParams(key);
  video.classList.toggle('face-keyed', !!params);
  if (!params) { video.style.removeProperty('filter'); return; }
  const id = 'decklight-face-key-' + key.replace('#', '') + (spill ? '-despill' : '');
  if (!document.getElementById(id)) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.setAttribute('aria-hidden', 'true');
    svg.style.cssText = 'position:absolute;top:0;left:0';
    const { channel, low, high } = params;
    // max of the two opacity ramps is the ramp against the stronger competing
    // channel. Compose the original in that mask to retain source alpha.
    const masks = [0, 1, 2].filter((i) => i !== channel).map((other, i) => {
      const coefficients = [0, 0, 0, 0, high / (high - low)];
      coefficients[channel] = -255 / (high - low);
      coefficients[other] = 255 / (high - low);
      const row = coefficients.join(' ');
      return `<feColorMatrix in="SourceGraphic" result="mask${i}" values="${row} ${row} ${row} 0 0 0 0 1"/>`;
    });
    // Clamp only the dominant screen channel to its strongest competitor.
    // Compute the matte from the original RGB so despill cannot change opacity.
    const caps = [0, 1, 2].filter((i) => i !== channel).map((other, i) => {
      const rows = [0, 1, 2, 3].map((row) => {
        const values = [0, 0, 0, 0, 0];
        values[row === channel ? other : row] = 1;
        return values.join(' ');
      });
      return `<feColorMatrix in="SourceGraphic" result="cap${i}" values="${rows.join(' ')}"/>`;
    });
    const despill = spill ? caps.join('') + '<feBlend in="cap0" in2="cap1" mode="lighten"/><feBlend in2="SourceGraphic" mode="darken" result="clean"/>' : '';
    svg.innerHTML = `<filter id="${id}" color-interpolation-filters="sRGB">${despill}${masks.join('')}
      <feBlend in="mask0" in2="mask1" mode="lighten"/>
      <feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1 0 0 0 0"/>
      <feComposite in="${spill ? 'clean' : 'SourceGraphic'}" operator="in"/></filter>`;
    document.body.append(svg);
  }
  video.style.filter = `url(#${id})`;
}

export function createCharacter({ root, config, debugLog, toast, faceOf = () => null, placement, currentBeat = () => ({}),
  filmedSettingsFor = async () => null, restingFace = async () => null, showFilmed = () => true, onModeChange = () => {} }) {
  const cfg = config.narration?.character ?? {};
  // Same origin by convention (#520), like the voice bridge: `open` proxies
  // `/deck/lipsync/*` to the lip-sync bridge it started. From disk, the bridge's
  // own default port, which answers no page directly (SPEC PRESENTING_VOICE),
  // so the character there is the recorded track's. `narration.character.bridgeUrl`
  // overrides both.
  const BRIDGE = cfg.bridgeUrl
    ?? (/^https?:$/.test(location.protocol) ? `${location.origin}${EDIT_RELAY_PATHS.lipSync}` : 'http://127.0.0.1:8789');
  const FALLBACK = cfg.fallback ?? 'voice';
  const storeKey = 'decklight-character:' + location.pathname;

  let mode = cfg.mode ?? (placement?.systemCharacter ? 'viseme' : 'off');           // 'off' | 'viseme' | 'video'
  let beforeCamera = null;
  let filmedZoom = 1;
  let engine = cfg.engine ?? 'wav2lip';   // video-mode synth engine
  let portrait = cfg.portrait ?? 'default';
  let solo = cfg.solo ?? false;           // narrator centre stage, slides hidden
  {
    const s = readJson(storeKey);
    if (s?.mode) { mode = s.mode; engine = s.engine ?? engine; portrait = s.portrait ?? portrait; }
    if (typeof s?.solo === 'boolean') solo = s.solo;
  }

  let el = null, videoEl = null, artMode = null;
  let audioEl = null;
  let timeline = null;    // active viseme timeline for the playing clip
  let unchecked = null;   // the audio a recorded sidecar is yet to be measured against (#1244)
  let clipStart = 0;   // a filmed turn's offset in a joined audio file
  let currentKey = null;  // guards late async results against navigation
  let lastV = null, timer = 0, warned = false;
  let bridgeInfo;         // last /ping result (undefined = never probed)

  // promise caches, one entry per sentence — same self-evicting idiom as the
  // engine's liveCache so prefetch and playback share a single request
  const visemeCache = new Map();
  const videoCache = new Map();
  const videoKey = (key) => `${key}|${engine}|${portrait}`;
  // the still under the video: the same head crop the bridge renders clips from
  let stillEl = null;
  // an image cannot set a header: the session rides the address (session.js)
  const showStill = () => { if (stillEl && beforeCamera === null) stillEl.src = sessionUrl(`${BRIDGE}/portrait?name=${encodeURIComponent(portrait)}`); };

  function persist() {
    writeJson(storeKey, { mode: beforeCamera ?? mode, engine, portrait, solo });
  }
  // Solo lives on the ROOT, not the overlay: the character is a sibling of
  // .decklight-stage, so hiding the stage is what clears the slide away. The
  // class is only ever set while the character is actually on screen —
  // otherwise stopping the narration would leave a blank deck behind.
  function applySolo() {
    root.classList.toggle('decklight-solo',
      solo && beforeCamera === null && mode !== 'off' && !!el?.classList.contains('show'));
    applyFace();
  }

  // ── where the face shows (FACE_LAYOUT) ─────────────────────────────────
  // `data-face` on a slide: the medallion (corner), nothing (hide), or the
  // character over the whole stage with the slide stepped aside (full, at a
  // zoom). Per beat, from the beat a value names until the next: on a
  // recorded track per beat file, on the live voice per sentence of the beat.
  // A filmed or rendered face (video) fills the frame, cropped and zoomed on
  // itself; the 2D character takes the solo treatment, the whole bust
  // centred, the zoom scaling it up to what the stage holds, never cropped.
  // Solo wins for the 2D character: it already owns the stage on every
  // slide, so a slide's placement has nothing to add. A stopped narration is
  // always the corner. Full is a class on the ROOT, like solo, so the stage
  // can step aside; and like solo it is only ever set while the face is on
  // screen.
  let face = FACE_CORNER;
  let facePreview = null;
  let playbackFootage = null;
  const layout = (slide, beat, zoom = 1) => placement?.resolve(slide, beat, zoom) ?? faceLayout(faceOf(slide), beat, zoom);
  function resolvedPreview(at) {
    if (at?.kind !== 'auto' || !placement) return at;
    const { slide, step } = currentBeat();
    return { ...at, ...placement.resolve(slide, step + 1, at.zoom, at) };
  }
  function placeOverlay(overlay, at, slide = currentBeat().slide) {
    if (!overlay) return;
    overlay.classList.toggle('face-full', at.kind === 'full' || at.kind === 'overlay');
    overlay.classList.toggle('face-overlay', at.kind === 'overlay');
    overlay.classList.toggle('face-hide', at.kind === 'hide');
    overlay.style.setProperty('--face-zoom', String(at.zoom));
    overlay.classList.toggle('face-small', at.zoom < 1);
    const settings = placement?.settings(slide) ?? cfg;
    const pos = at.at ?? (settings.position === 'auto' ? settings.order?.[0] : settings.position) ?? 'br';
    const px = (value) => Number.isFinite(value) ? value + 'px' : '';
    overlay.style.setProperty('--character-size', px(at.size ?? settings.size));
    overlay.style.setProperty('--character-margin', px(settings.margin));
    overlay.style.setProperty('--character-radius', ({ square: '0px', rounded: '15%', circle: '50%' })[settings.shape] ?? '');
    overlay.style.setProperty('--character-ring', settings.ringColor ?? '');
    overlay.style.setProperty('--character-ring-width', px(settings.ringWidth));
    overlay.style.setProperty('--character-background', settings.background ?? '');
    overlay.style.setProperty('--character-shadow', settings.shadow ?? '');
    overlay.classList.toggle('face-styled', !!(settings.shape || settings.ringColor || settings.ringWidth || settings.background || settings.shadow));
    overlay.classList.toggle('face-auto', !!at.auto);
    for (const p of ['br', 'bl', 'tr', 'tl']) overlay.classList.toggle(`pos-${p}`, p === pos);
  }
  function applyFace() {
    const on = mode !== 'off' && !!el?.classList.contains('show') && !(solo && mode !== 'video');
    const at = on ? (resolvedPreview(facePreview) ?? face) : FACE_CORNER;
    placeOverlay(el, at);
    root.classList.toggle('decklight-face-full', at.kind === 'full');
  }
  function setFace(next) {
    const changed = next.kind !== face.kind || next.zoom !== face.zoom || next.at !== face.at || next.size !== face.size || next.auto !== face.auto;
    face = next;
    // Two slides can use the same corner and supply different frame styles.
    applyFace();
    if (changed) debugLog('lipsync', `face ${face.kind}${face.kind === 'full' && face.zoom !== 1 ? ` ×${face.zoom}` : ''}`);
  }
  function placeAt(slide, beat) {
    setFace(placeNow(slide, beat, filmedZoom));
  }
  // ── two presenters at once (DIALOGUE, character-pair.js) ────────────────
  // `duo` is the pair the voice now speaking is one of, `duoAt` where the two
  // stand. This overlay takes the speaker's place; the rests draw the other.
  let duo = null, duoAt = null, duoBeat = null, placed = false, inPlace = -1;   // `inPlace`: the slot this overlay has taken over
  const rests = createPairRests({ root, mountArt: (o, current, art, own) => mountArt(o, current, art ?? null, own ? cfg.sprites ?? null : null),
    placeOverlay, artMarkup: (ref) => artMarkup(ref ?? deckArt()), listenPose: (o) => listenPose(o), keyVideo, restingFace });
  const isHere = () => !loading && !absent && !!el?.classList.contains('show')
    && (mode !== 'video' || !!videoEl?.classList.contains('live'));
  const placesNow = (slide, beat) => (duo && !(solo && mode !== 'video') ? placement?.places(slide, beat) ?? null : null);
  function placeNow(slide, beat, zoom = 1) {
    const at = placesNow(slide, beat);
    const own = at?.[duo.sides[duo.slot].id];
    placed = !!own;
    duoAt = own && !own.alone ? duo.sides.map((s) => at[s.id]) : null;
    if (!duoAt) {   // one at a time: in this voice's own place, else where the slide puts it
      inPlace = -1;
      rests.hide();
      return own ? { ...own, zoom: mode === 'video' ? zoom : 1 } : layout(slide, beat, zoom);
    }
    duoBeat = { slide, beat };
    if (!isHere()) inPlace = -1;
    rests.speaking(inPlace);
    // the speaker's own, unseen under this overlay, is already on the frame its beat ends on
    duoAt.forEach((at, slot) => { rests.show(slot, duo.sides[slot], at, slide, slot === inPlace ? beat + 1 : beat); });
    return { ...duoAt[duo.slot], zoom: mode === 'video' ? zoom : 1 };
  }
  // The speaker's own rest steps aside while the moving overlay is there, and
  // comes back whenever it is not: between two clips, or while its art loads.
  function handOver() {
    if (!duoAt) return;
    const slot = isHere() ? duo.slot : -1;
    if (slot === inPlace) return;
    inPlace = slot;
    rests.speaking(slot);
    if (slot < 0) return;
    if (duo.sides[slot].kind === 'camera') rests.show(slot, duo.sides[slot], duoAt[slot], duoBeat.slide, duoBeat.beat + 1);
    // blink and sway on one clock, so the hand-over does not jump
    for (const a of root.getAnimations?.({ subtree: true }) ?? []) {
      if (a.effect?.getTiming?.().iterations === Infinity && a.effect.target?.closest?.('.decklight-character')) a.startTime = 0;
    }
  }
  function warnOnce() {
    if (warned) return;
    warned = true;
    toast(FALLBACK === 'voice'
      ? 'the lip-sync bridge is not running — the mouth is read from the voice instead, less exactly. decklight starts the bridge once rhubarb is installed or a talking head is set up (V → Who is on screen shows the available options)'
      : 'the lip-sync bridge is not running — the mouth follows the voice\'s loudness instead. decklight starts it once rhubarb is installed or a talking head is set up (V → Who is on screen shows the available options)', TOAST.sentence);
    debugLog('lipsync', `bridge unreachable — ${FALLBACK} fallback`);
  }

  // ── overlay DOM ──────────────────────────────────────────────────────────
  // who is on screen for a dialogue's beat: see presence() below
  let listening = false;
  let absent = false;         // a beat whose voice no one is on screen for
  let loading = false;        // …or whose voice's art is still on its way
  function mount() {
    if (!el) {
      el = document.createElement('div');
      el.className = 'decklight-character pos-' + (config.narration?.character?.position ?? 'br');
      el.setAttribute('aria-hidden', 'true');
      if (cfg.size) el.style.setProperty('--character-size', cfg.size + 'px');
      root.appendChild(el);
    }
    el.classList.toggle('mode-camera', beforeCamera !== null);
    el.classList.toggle('voice-absent', absent);
    el.classList.toggle('voice-loading', loading);
    if (artMode === mode) return;
    artMode = mode;
    el.classList.toggle('mode-video', mode === 'video');
    videoEl = null;
    stillEl = null;
    if (mode === 'video') {
      el.innerHTML = '';
      // The PORTRAIT is always there, under the video: a clip renders in
      // seconds on a laptop, the voice does not wait for it, and before this
      // the medallion was black for every sentence whose clip was not ready
      // yet — the whole first run of a deck. The video shows only while a
      // clip is actually playing (`live`), and fades back to the photo
      // between sentences.
      stillEl = document.createElement('img');
      stillEl.className = 'still';
      stillEl.alt = '';
      // no bridge, or no such portrait: hidden, not a broken-image icon — the
      // address it asked for stays on it, for whoever inspects it
      stillEl.addEventListener('error', () => stillEl?.classList.add('missing'));
      stillEl.addEventListener('load', () => stillEl?.classList.remove('missing'));
      el.appendChild(stillEl);
      showStill();
      videoEl = document.createElement('video');
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.preload = 'auto';
      videoEl.addEventListener('playing', () => videoEl?.classList.add('live'));
      // A filmed face holds its last frame between beats: the photo under it
      // is somebody's portrait, or nothing, and a face that blinked out
      // after every sentence would be the opposite of you, talking.
      videoEl.addEventListener('ended', () => { if (!videoEl?.dataset.filmed) videoEl?.classList.remove('live'); });
      for (const ev of ['emptied', 'error']) videoEl.addEventListener(ev, () => videoEl?.classList.remove('live'));
      el.appendChild(videoEl);
    } else if (loading) {
      // The line started before its voice's art arrived. Clear the film and
      // let showPresence mount the art without first loading the deck's SVG.
      el.replaceChildren();
      artMode = null;
    } else {
      // An earlier request can outlive a camera turn and return in viseme
      // mode again, with a different speaker now on screen.
      const svg = cfg.svg;
      mountArt(el, () => artMode === 'viseme' && cfg.svg === svg, svg);
    }
  }

  function mountArt(overlay, stillCurrent, svg = cfg.svg, sprites = cfg.sprites) {
    overlay.replaceChildren();
    if (sprites) {
      for (const v of [...VISEMES, LISTENING]) {
        if (!sprites[v]) continue;
        const img = document.createElement('img');
        img.src = sprites[v];
        img.setAttribute('data-mouth', v);
        img.alt = '';
        overlay.appendChild(img);
      }
    } else if (typeof svg === 'string' && svg.startsWith('#')) {
      const src = document.querySelector(svg);
      if (src) overlay.appendChild(src.cloneNode(true));
    } else if (typeof svg === 'string' && /^\s*</.test(svg)) {
      overlay.innerHTML = svg;
    } else {
      overlay.innerHTML = DEFAULT_CHARACTER_SVG;
      if (svg) {
        deckFetch(svg).then((r) => r.ok ? r.text() : null).then((art) => {
          if (art && stillCurrent()) overlay.innerHTML = art;
        }).catch(() => { /* keep default */ });
      }
    }
  }

  // Editor chrome lives beside the stage, independently of the playback
  // overlay. In particular it never puts face-full or solo on the root.
  let writeOverlay;
  let previewVideo = null;
  function showWritePreview(kind, at, clip = null, key = null) {
    at = resolvedPreview(at);
    root.classList.toggle('decklight-face-preview-full', !!kind && at.kind === 'full');
    if (previewVideo && (!clip || at?.kind === 'hide')) {
      cropVideo(previewVideo, null);
      previewVideo.pause();
      previewVideo.removeAttribute('src');
      previewVideo.load();
      previewVideo.remove();
      previewVideo = null;
    }
    if (!kind || at.kind === 'hide') {
      writeOverlay?.classList.remove('show');
      return;
    }
    if (!writeOverlay) {
      writeOverlay = document.createElement('div');
      writeOverlay.className = 'decklight-character decklight-character-preview';
      writeOverlay.setAttribute('aria-hidden', 'true');
      writeOverlay.inert = true;
      if (cfg.size) writeOverlay.style.setProperty('--character-size', cfg.size + 'px');
      root.appendChild(writeOverlay);
    }
    const overlay = writeOverlay;
    if (overlay.dataset.previewKind !== kind) {
      overlay.dataset.previewKind = kind;
      overlay.classList.toggle('mode-video', kind === 'filmed');
      if (kind === 'viseme') {
        overlay.dataset.viseme = 'X';
        mountArt(overlay, () => overlay.dataset.previewKind === 'viseme');
      } else {
        overlay.replaceChildren();
      }
    }
    placeOverlay(overlay, at);
    overlay.classList.toggle('preview-playing', !!clip);
    if (clip) {
      if (!previewVideo) {
        previewVideo = document.createElement('video');
        previewVideo.muted = true;
        previewVideo.loop = true;
        previewVideo.playsInline = true;
        previewVideo.className = 'live';
        previewVideo.dataset.filmed = '1';
        overlay.replaceChildren(previewVideo);
      }
      if (previewVideo.getAttribute('src') !== clip) {
        previewVideo.src = clip;
        previewVideo.play().catch(() => {});
      }
      keyVideo(previewVideo, key, at);
    }
    overlay.dataset.previewLabel = clip ? '' : at.kind === 'overlay' ? `Over the slide · ${at.zoom}×` : at.kind === 'full' ? `Full screen · ${at.zoom}×`
      : kind === 'filmed' ? 'Filmed face' : '';
    overlay.classList.add('show');
  }

  // PDF and PowerPoint have one fully built picture per slide. Give each
  // slide its own resting narrator, inside its print page.
  async function printFace(section, slide, beat, track) {
    const filmed = track?.dir ? await filmedSettingsFor(track, slide) : null;
    const camera = filmed && showFilmed();
    // Only the content measurements depend on font metrics. A full-screen
    // drawing is part of the print page as soon as the deck is ready.
    const rule = faceLayout(placement?.attribute(section) ?? section.getAttribute('data-face'), beat);
    if (placement && rule.kind !== 'full' && rule.kind !== 'overlay' && document.fonts.status === 'loading') await document.fonts.ready;
    const at = placement ? layout(slide, beat, filmed?.faceZoom) : faceLayout(section.getAttribute('data-face'), beat);
    const both = placement?.placesWarning(slide, !!camera || mode === 'video') ?? null;   // null: the slide places whoever speaks
    if (both) section.dataset.faceWarning = both;
    if (both === null && placement && (camera || mode !== 'off') && !solo) {
      const warning = placement.warning(slide, !!camera || mode === 'video');
      if (warning) section.dataset.faceWarning = warning;
    }
    if (at.kind === 'hide') return;
    if (!camera && (mode === 'off' || (mode === 'viseme' && solo) || (filmed && mode === 'video'))) return;
    const overlay = document.createElement('div');
    overlay.className = 'decklight-character decklight-face-still show';
    overlay.setAttribute('aria-hidden', 'true');
    placeOverlay(overlay, at, slide);
    const showStillFrame = () => {
      if (at.kind === 'full') section.classList.add('decklight-face-page');
      section.append(overlay);
      const video = overlay.querySelector('video.face-cropped');
      if (video) applyCrop(video);
    };
    if (camera || mode === 'video') {
      if (!track?.dir) return;
      const stem = track.dir + '/slide-' + String(slide).padStart(2, '0');
      const video = document.createElement('video');
      video.className = 'live';
      video.muted = true;
      video.preload = 'auto';
      const clips = [stem + '-' + String(beat).padStart(2, '0'), stem];
      overlay.classList.add('mode-video');
      overlay.append(video);
      if (camera && /^https?:$/.test(location.protocol)) {
        for (const clip of clips) {
          const poster = new Image();
          poster.src = clip + '.mp4.poster.png';
          try { await poster.decode(); } catch { continue; }
          video.poster = poster.src;
          video.dataset.filmed = '1';
          video.dataset.posterAspect = String(poster.naturalWidth / poster.naturalHeight);
          keyVideo(video, filmed.faceKey, filmed);
          showStillFrame();
          return;
        }
      }
      for (const file of clips) {
        const source = document.createElement('source');
        source.src = file + '.mp4#t=0.001';
        video.append(source);
      }
      // Some slides have only audio. Keep their ordinary printed slide
      // unless one of the recorded clips really has a frame to show.
      video.addEventListener('loadeddata', () => {
        keyVideo(video, filmed?.faceKey, filmed);
        if (filmed) video.dataset.filmed = '1';
        showStillFrame();
      }, { once: true });
    } else {
      overlay.dataset.viseme = 'X';
      mountArt(overlay, () => overlay.isConnected);
      showStillFrame();
    }
  }

  function show() {
    mount();
    el.classList.add('show');
    if (!timer) timer = setInterval(tick, 33);
    applySolo();
  }
  function stop() {
    if (timer) { clearInterval(timer); timer = 0; }
    el?.classList.remove('show');
    videoEl?.pause();
    if (videoEl) delete videoEl.dataset.filmed;
    if (videoEl) keyVideo(videoEl, null);
    videoEl?.classList.remove('live');
    timeline = null;
    currentKey = null;
    clipStart = 0;
    filmedZoom = 1;
    face = FACE_CORNER;
    setViseme('X');
    applySolo();
  }
  function setViseme(v) {
    if (v === lastV || !el) return;
    lastV = v;
    el.setAttribute('data-viseme', v);
  }

  // ── amplitude fallback (bridge down / timeline late) ─────────────────────
  // A MediaElementSourceNode permanently reroutes the element through the
  // AudioContext, so it is created at most once and always reconnected to
  // the destination. On some file:// setups the analyser reads zeros (CORS
  // taint) — then the mouth just rests, which is the fallback's fallback.
  let audioCtx = null, analyser = null, tapped = null, ampBuf = null;
  function ensureAnalyser() {
    if ((FALLBACK !== 'amplitude' && FALLBACK !== 'voice') || !audioEl) return false;
    if (tapped === audioEl) return !!analyser;
    tapped = audioEl;
    try {
      audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
      const src = audioCtx.createMediaElementSource(audioEl);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      analyser.connect(audioCtx.destination);
      ampBuf = new Uint8Array(analyser.fftSize);
    } catch { analyser = null; }
    return !!analyser;
  }
  // ── the mouth read from the voice (no bridge, no sidecar) ────────────────
  // The audio read once, then its timeline: a WAV directly (no media stack,
  // which a headless browser may lack), anything else decoded at 16 kHz,
  // where shared/mouth.mjs reads it (an offline context decodes straight to
  // its own rate). One promise per audio, shared by every beat that plays it;
  // a failure (file://, a codec this browser lacks) leaves the loudness mouth.
  const voiceReads = new Map();
  function readFromVoice(key, bytes) {
    if (FALLBACK !== 'voice') return Promise.resolve(null);
    if (!voiceReads.has(key)) {
      const p = (async () => {
        const buf = await bytes();
        if (!buf) return null;
        let pcm = wavSamples(buf);
        if (!pcm) {
          const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
          const audio = await new Offline(1, 1, 16000).decodeAudioData(buf);
          pcm = { samples: audio.getChannelData(0), sampleRate: audio.sampleRate };
        }
        const t0 = performance.now();
        const tl = mouthTimeline(pcm.samples, pcm.sampleRate);
        debugLog('lipsync', `mouth read from the voice: ${key} · ${tl.cues.length} cues in ${Math.round(performance.now() - t0)} ms`);
        return tl;
      })();
      p.catch(() => { if (voiceReads.get(key) === p) voiceReads.delete(key); });
      voiceReads.set(key, p);
    }
    return voiceReads.get(key);
  }
  const fetchBytes = (url) => () => deckFetch(url).then((r) => (r.ok ? r.arrayBuffer() : null));
  /** When no timeline came for `key`, the one read from its audio. */
  function voiceFor(key, bytes) {
    readFromVoice(key, bytes)
      .then((tl) => { if (tl && currentKey === key && !timeline) { timeline = tl; unchecked = null; } })
      .catch(() => { /* the loudness mouth stays */ });
  }
  function amplitudeViseme() {
    analyser.getByteTimeDomainData(ampBuf);
    let sum = 0;
    for (let i = 0; i < ampBuf.length; i++) { const d = (ampBuf[i] - 128) / 128; sum += d * d; }
    const rms = Math.sqrt(sum / ampBuf.length);
    return rms < 0.02 ? 'X' : rms < 0.06 ? 'B' : rms < 0.12 ? 'C' : 'D';
  }

  // ── sync loop ────────────────────────────────────────────────────────────
  //
  // Where the lips should be: what is HEARD, not what the audio element says.
  // `audio.currentTime` is the sample being handed to the output, and the
  // sound reaches the ear later — tens of ms through speakers, 150-250 ms and
  // more through Bluetooth — so a video pinned to it moves its lips before the
  // voice (measured: ~40 ms ahead through speakers, before any of that). The
  // browser reports the output delay (AudioContext.outputLatency, and
  // baseLatency); what it cannot know, `narration.character.lipOffsetMs`
  // shifts by hand (positive = lips later).
  const LIP_OFFSET = (Number(cfg.lipOffsetMs) || 0) / 1000;
  let latencyCtx = null;
  function outputLatency() {
    try {
      latencyCtx ??= new (window.AudioContext || window.webkitAudioContext)();
      if (latencyCtx.state === 'suspended') latencyCtx.resume().catch(() => {});
      return (latencyCtx.outputLatency || 0) + (latencyCtx.baseLatency || 0);
    } catch { return 0; }
  }
  const lipTarget = () => Math.max(0, audioEl.currentTime - clipStart - outputLatency() - LIP_OFFSET);
  // A clip is corrected GENTLY: within 250 ms the video's rate is nudged
  // until it is within 15 ms (a seek on every tick would stutter the mouth),
  // and only a bigger gap — a clip that landed mid-sentence, a seek — jumps.
  let latencyLogged = false;
  function syncVideo() {
    if (!videoEl || !audioEl || videoEl.readyState < 2 || audioEl.paused || videoEl.paused) return;
    const target = lipTarget();
    if (!latencyLogged) {
      latencyLogged = true;
      debugLog('lipsync', `lips follow what is heard: audio output delay ${Math.round(outputLatency() * 1000)} ms`
        + (LIP_OFFSET ? ` · lipOffsetMs ${Math.round(LIP_OFFSET * 1000)}` : ''));
    }
    const fix = lipCorrection(videoEl.currentTime - target, audioEl.playbackRate || 1);
    if (fix.seek) videoEl.currentTime = target;
    if (videoEl.playbackRate !== fix.rate) videoEl.playbackRate = fix.rate;
  }
  function tick() {
    if (!el?.classList.contains('show')) return;
    handOver();
    if (mode === 'video') { syncVideo(); return; }
    // another voice of a dialogue is speaking (DIALOGUE): this one listens
    if (listening) { setViseme(listenPose()); return; }
    if (!audioEl || audioEl.paused || audioEl.ended) { setViseme('X'); return; }
    // A recorded beat's sidecar is measured against the audio once its length
    // is known: one cut from another take (the audio was re-recorded, the
    // sidecar left) would mouth THAT take, so the voice's loudness drives the
    // mouth instead (#1244).
    if (timeline && unchecked && audioEl.src === unchecked && audioEl.duration > 0 && Number.isFinite(audioEl.duration)) {
      unchecked = null;
      if (!timelineFits(timeline, audioEl.duration)) {
        debugLog('lipsync', `${currentKey}: viseme sidecar lasts ${timeline.duration}s, its audio ${audioEl.duration.toFixed(2)}s — another recording's; following the voice instead`);
        timeline = null;
        voiceFor(currentKey, fetchBytes(audioEl.src));
      }
    }
    if (timeline) setViseme(cueAt(timeline, audioEl.currentTime - clipStart));
    else if (FALLBACK === 'hide') setViseme('X');
    else if (ensureAnalyser()) setViseme(amplitudeViseme());
    else setViseme('X');
  }

  // ── data fetch (bridge) ──────────────────────────────────────────────────
  function ensureTimeline(key, clipPromise, text) {
    if (!visemeCache.has(key)) {
      const p = (async () => {
        const clip = await clipPromise;
        if (!clip) return null;
        const t0 = Date.now();
        const res = await deckFetch(`${BRIDGE}/viseme?text=${encodeURIComponent(text ?? '')}`, {
          method: 'POST',
          headers: { 'content-type': 'audio/wav' },
          body: clip.blob,
        });
        if (!res.ok) throw new Error(String(res.status));
        const tl = await res.json();
        debugLog('lipsync', `visemes ${key} · ${tl.cues?.length ?? 0} cues → ${((Date.now() - t0) / 1000).toFixed(1)}s`);
        return tl;
      })();
      p.catch(() => { if (visemeCache.get(key) === p) visemeCache.delete(key); });
      visemeCache.set(key, p);
    }
    return visemeCache.get(key);
  }
  function ensureVideo(key, clipPromise) {
    const k = videoKey(key);
    if (!videoCache.has(k)) {
      const p = (async () => {
        const clip = await clipPromise;
        if (!clip) return null;
        const t0 = Date.now();
        const res = await deckFetch(`${BRIDGE}/video?engine=${engine}&portrait=${encodeURIComponent(portrait)}`, {
          method: 'POST',
          headers: { 'content-type': 'audio/wav' },
          body: clip.blob,
        });
        if (!res.ok) throw new Error(String(res.status));
        const blob = await res.blob();
        const cached = res.headers?.get?.('x-lipsync-cached') === '1';
        debugLog('lipsync', `video ${key} · ${engine} → ${((Date.now() - t0) / 1000).toFixed(1)}s${cached ? ' (cached)' : ''}`);
        return URL.createObjectURL(blob);
      })();
      p.catch(() => { if (videoCache.get(k) === p) videoCache.delete(k); });
      videoCache.set(k, p);
    }
    return videoCache.get(k);
  }

  // ── engine hooks ─────────────────────────────────────────────────────────
  // Lookahead: called by the engine's buffer worker for each sentence it has
  // synthesized — warms the matching lip-sync data through the same window.
  function prefetchSentence(key, clipPromise, text) {
    if (!clipPromise) return;
    if (mode === 'viseme') ensureTimeline(key, clipPromise, text).catch(() => { /* play falls back */ });
    else if (mode === 'video') ensureVideo(key, clipPromise).catch(() => { /* play falls back */ });
  }
  // A live sentence is about to play. NEVER awaited by the caller: if the
  // data isn't here yet it lands mid-sentence (viseme) or snaps into sync via
  // drift correction (video); meanwhile the fallback animates.
  // `at` is where the sentence is said, { slide, beat } (beat 1-based, the
  // build step + 1): the slide's data-face for that beat places the face.
  // Without it, the corner.
  function beginSentence(key, clip, text, at = null) {
    clipStart = 0;
    if (mode === 'off') return;
    show();
    currentKey = key;
    setFace(at?.slide ? placeNow(at.slide, at.beat ?? 1) : FACE_CORNER);
    if (videoEl) delete videoEl.dataset.filmed;
    if (videoEl) keyVideo(videoEl, null);
    if (mode === 'viseme') {
      timeline = null;
      ensureTimeline(key, Promise.resolve(clip), text)
        .then((tl) => { if (currentKey === key) { timeline = tl; unchecked = null; } })
        .catch(() => {
          warnOnce();
          if (clip?.blob) voiceFor(key, () => clip.blob.arrayBuffer());
        });
    } else {
      // this sentence's clip is not playing yet: the photo, not the last clip's frame
      videoEl?.classList.remove('live');
      ensureVideo(key, Promise.resolve(clip))
        .then((url) => {
          if (currentKey !== key || !url || !videoEl) return;
          videoEl.src = url;
          videoEl.playbackRate = audioEl?.playbackRate ?? 1;
          if (audioEl && !audioEl.paused) {
            videoEl.currentTime = lipTarget();
            videoEl.play().catch(() => { /* muted video — should not happen */ });
          }
        })
        .catch(() => warnOnce());
    }
  }
  // A recorded file started (playSlideFile / playRecorded). Sidecar data comes
  // from tools/lipsync.mjs: slide-NN.visemes.json / slide-NN.mp4 in the same
  // dir. Viseme JSON prefers an inline <script data-decklight-visemes>
  // block (written by `decklight bundle`) — fetch() is blocked on file://.
  //
  // `seg` is the ⟨CLICK⟩ beat number when a beat is what is playing, and it
  // names a DIFFERENT sidecar (slide-NN-KK.visemes.json) rather than an offset
  // into the slide's. A beat-paced track plays one beat's audio at a time, so a
  // timeline cut for the whole slide starts at zero against every one of them —
  // the mouth is right for the first beat and progressively wronger after it.
  //
  // A missing beat sidecar deliberately falls through to the beat's OWN audio
  // (its mouth read from the voice) rather than to the slide's timeline, which
  // would be confidently wrong in exactly the way this exists to fix. (Tracks
  // made before lipsync learned to cut beats are that case.)
  // ── a recorded track with no clips beside it ─────────────────────────────
  // `decklight lipsync` renders slide-NN.mp4 beside a track, as a batch. A
  // track you just recorded has none — so the head stood still over your own
  // voice while the live voice, a minute earlier, got a clip per sentence. When
  // the sidecar is missing and the bridge can make video, it makes one from
  // the very audio file that plays (keyed by that file; the bridge caches by
  // content), synced to the audio exactly as a live sentence is.
  const sidecars = new Map();   // sidecar url → Promise<boolean>
  function hasSidecar(url) {
    // A request that cannot even be made — fetch is blocked on file:// — is
    // not an answer: trust the file to be there, as this always has. Only a
    // server saying "no such file" sends the head to the bridge.
    // GET, not HEAD — `decklight <deck>` answers HEAD 405 — and the body
    // dropped the moment the status is in.
    if (!sidecars.has(url)) {
      sidecars.set(url, deckFetch(url).then((r) => { r.body?.cancel?.().catch?.(() => {}); return r.ok; }).catch(() => true));
    }
    return sidecars.get(url);
  }
  async function bridgeMakesVideo() {
    const info = bridgeInfo === undefined ? await probe() : bridgeInfo;
    return (info?.engines?.video ?? []).includes(engine);
  }
  /** A clip for one recorded audio file — rendered once, then from cache. */
  function fileVideo(audioUrl) {
    const key = `rec|${audioUrl}`;
    if (videoCache.has(videoKey(key))) return ensureVideo(key, Promise.resolve(null));
    return ensureVideo(key, deckFetch(audioUrl).then((r) => (r.ok ? r.blob() : null)).then((blob) => blob && { blob }));
  }
  /**
   * What is about to play on a recorded track, warmed ahead the way the live
   * lookahead warms sentences — only where no sidecar exists. `urls` are the
   * audio files; the bridge's queue is serial, so this is an order, not a burst.
   */
  function prefetchFiles(set, slideNo, urls) {
    if (beforeCamera !== null || mode !== 'video' || !set || set.live || !urls?.length) return;
    const src = `${set.dir}/slide-${String(slideNo).padStart(2, '0')}.mp4`;
    hasSidecar(src).then(async (ok) => {
      if (ok || mode !== 'video' || !(await bridgeMakesVideo())) return;
      for (const u of urls) fileVideo(u).catch(() => { /* played falls back to the photo */ });
    });
  }

  function beginSlide(set, slideNo, seg = null, audioUrl = null, beat = seg ?? 1) {
    if (mode === 'off' || !set || set.live) return;
    show();
    const nn = String(slideNo).padStart(2, '0');
    const stem = set.file?.replace(/\.\w+$/, '') ?? (seg == null ? `slide-${nn}` : `slide-${nn}-${String(seg).padStart(2, '0')}`);
    clipStart = set.clipStart ?? 0;
    const key = `file|${set.dir}|${stem}`;
    if (currentKey === key) return;   // same beat re-armed — keep the timeline
    currentKey = key;
    filmedZoom = 1;
    placeAt(slideNo, beat);
    if (mode === 'viseme') {
      timeline = null;
      (async () => {
        const inline = document.querySelector(`script[data-decklight-visemes="${stem}"]`);
        if (inline) return JSON.parse(inline.textContent);
        const res = await deckFetch(`${set.dir}/${stem}.visemes.json`);
        if (!res.ok) throw new Error(String(res.status));
        return res.json();
      })()
        .then((tl) => { if (currentKey === key) { timeline = tl; unchecked = audioUrl ? new URL(audioUrl, location.href).href : null; } })
        // no sidecar for this beat: its mouth is read from its own audio
        .catch(() => { if (audioUrl) voiceFor(key, fetchBytes(audioUrl)); });
    } else if (videoEl) {
      // A RENDERED talking head stays per SLIDE: it is minutes of GPU time a
      // clip, and the element mirrors the audio's transport rather than
      // seeking to a timeline, so cutting it per beat would cost a great deal
      // to fix a smaller error than the visemes had. A FILMED face is per beat
      // for free (the recorder cut it at the same → as the audio), and it is
      // played per beat: slide-NN-KK.mp4 beside slide-NN-KK.wav, exactly as
      // long, so the face cannot drift from the voice across a slide.
      const slideSrc = `${set.dir}/slide-${nn}.mp4`;
      const beatSrc = set.film ?? (seg == null ? null : `${set.dir}/${stem}.mp4`);
      const screen = set.settings ?? filmedSettingsFor(set, slideNo);
      Promise.all([beatSrc ? hasSidecar(beatSrc) : false, screen]).then(async ([hasBeat, filmed]) => {
        const src = hasBeat ? beatSrc : slideSrc;
        if (set.film && !hasBeat) {
          if (currentKey === key) stop();
          return;
        }
        const hidden = filmed && !showFilmed();
        const ok = !hidden && (hasBeat || await hasSidecar(slideSrc));
        if (currentKey !== key || mode !== 'video') return;
        if (beforeCamera !== null && (!filmed || !ok)) { stop(); return; }
        if (ok && (hasBeat || filmed)) videoEl.dataset.filmed = '1'; else delete videoEl.dataset.filmed;
        playbackFootage = ok ? filmed : null;
        const settings = videoEl.dataset.filmed && facePreview?.track === set ? facePreview : playbackFootage;
        keyVideo(videoEl, settings?.faceKey, settings);
        filmedZoom = ok ? filmed?.faceZoom ?? 1 : 1;
        placeAt(slideNo, beat);
        if (ok || (!audioUrl && !hidden)) {
          // The WHOLE path, not the `/slide-NN.mp4` suffix: every track names its
          // files the same way, so a suffix match said "already playing" when the
          // presenter switched tracks on this slide — rachel's face kept mouthing
          // over the new track's audio. videoEl.src is absolutized by the browser,
          // so the relative src resolves the same way before comparing.
          if (videoEl.src === new URL(src, location.href).href) return;
          videoEl.src = src;
          videoEl.playbackRate = audioEl?.playbackRate ?? 1;
          videoEl.play().catch(() => { /* no file — poster frame stays */ });
          return;
        }
        // No clips beside the track: this file's own, from the bridge. Until
        // it lands, the photo — never the previous beat's mouth, which the
        // audio's `play` would otherwise restart.
        videoEl.removeAttribute('src');
        videoEl.load();
        if (!(await bridgeMakesVideo())) return;
        const url = await fileVideo(audioUrl).catch(() => { warnOnce(); return null; });
        if (currentKey !== key || !url || mode !== 'video') return;
        videoEl.src = url;
        videoEl.playbackRate = audioEl?.playbackRate ?? 1;
        if (audioEl && !audioEl.paused) {
          videoEl.currentTime = lipTarget();
          videoEl.play().catch(() => { /* muted video — should not happen */ });
        }
      });
    }
  }
  // Wire the (single) narration Audio element: video mirrors its transport.
  function attachAudio(a) {
    if (!a || audioEl === a) return;
    audioEl = a;
    a.addEventListener('pause', () => { if (mode === 'video') videoEl?.pause(); });
    a.addEventListener('play', () => {
      if (mode === 'video' && videoEl?.src) videoEl.play().catch(() => { /* muted */ });
    });
    a.addEventListener('ratechange', () => { if (videoEl) videoEl.playbackRate = a.playbackRate; });
  }
  async function probe() {
    try {
      const r = await deckFetch(BRIDGE + '/ping');
      bridgeInfo = r.ok ? await r.json() : null;
    } catch { bridgeInfo = null; }
    return bridgeInfo;
  }
  // ── who is on screen for this beat (DIALOGUE) ─────────────────────────────
  // A deck in several voices shows, on each beat, the presence of the voice
  // that says it: the filmed face, that voice's character, or nobody. A deck
  // whose voices set no presence keeps its own character, which listens while
  // another voice speaks. Whatever a voice's presence changed (the mode, the
  // art, the camera) is put back when narration stops: presence(null).
  const paint = () => { el?.classList.toggle('voice-absent', absent); el?.classList.toggle('voice-loading', loading); };
  // the art's listening pose, else the rest pose
  const listenPose = (overlay = el) => (overlay?.querySelector(`[data-mouth="${LISTENING}"]`) ? LISTENING : 'X');
  const deckArt = () => (shown ? shown.svg : cfg.svg);
  let shown = null;           // what the deck showed before a voice's presence changed it
  let presenceRun = 0;
  const artCache = new Map(); // a voice's art by its reference: its markup, fetched once
  /** A voice's art as markup the overlay mounts, or a `#id`; undefined for the default. */
  function artMarkup(ref) {
    if (!ref || ref.startsWith('#') || /^\s*</.test(ref)) return Promise.resolve(ref || undefined);
    if (!artCache.has(ref)) {
      artCache.set(ref, deckFetch(ref).then((r) => (r.ok ? r.text() : null)).catch(() => null).then((t) => t ?? undefined));
    }
    return artCache.get(ref);
  }
  /** Show `p` (voice-marks `beatPresence`) for the beat now said; resolves once its art is in. */
  function presence(p) {
    const was = duo, had = placed;
    duo = p?.pair ?? null;
    if (was && was.slot !== duo?.slot) inPlace = -1;
    const ready = showPresence(p);
    const { slide, step } = currentBeat();
    // a deck that gives its voices no place is placed by its beats alone, as ever
    if (p && slide && (had || placesNow(slide, step + 1)?.[duo?.sides[duo.slot].id])) setFace(placeNow(slide, step + 1, filmedZoom));
    else if (had) { placed = false; duoAt = null; inPlace = -1; rests.hide(); }
    return ready;
  }
  function showPresence(p) {
    listening = !!p?.listening;
    if (!p || p.kind === 'deck') { restorePresence(); return Promise.resolve(); }
    shown ??= { svg: cfg.svg, mode: beforeCamera ?? mode, camera: beforeCamera !== null };
    absent = p.kind === 'nobody';
    loading = false;
    paint();
    if (p.kind === 'camera') {
      presenceRun++;
      if (beforeCamera === null) setCamera(true);
      return Promise.resolve();
    }
    if (p.kind !== 'character') return Promise.resolve();
    if (beforeCamera !== null) { stop(); beforeCamera = null; }
    // the mode now, so the caller's `mode !== 'off'` holds; the art once it
    // is in, hidden until then: never a flash of another voice's face
    mode = 'viseme';
    loading = true;
    paint();
    const run = ++presenceRun;
    return artMarkup(p.art ?? shown.svg).then((markup) => {
      if (run !== presenceRun) return;
      loading = false;
      if (markup !== cfg.svg || artMode !== 'viseme') { cfg.svg = markup; artMode = null; mount(); }
      paint();
    });
  }
  function restorePresence() {
    absent = loading = false;
    paint();
    if (!shown) return;
    const was = shown;
    shown = null;
    presenceRun++;
    if (beforeCamera !== null) { stop(); beforeCamera = null; }
    mode = was.mode;
    cfg.svg = was.svg;
    artMode = null;
    if (was.camera) setCamera(true);
    else if (mode !== 'off') mount();
    onModeChange();
  }
  function setCamera(active) {
    if (active === (beforeCamera !== null)) return;
    stop();
    if (active) { beforeCamera = mode; mode = 'video'; }
    else { mode = beforeCamera; beforeCamera = null; }
    mount();
    if (!active) showStill();
    applySolo();
    onModeChange();
  }
  function setMode(m, opts = {}) {
    beforeCamera = null;
    mode = m;
    if (opts.engine) engine = opts.engine;
    if (opts.portrait) portrait = opts.portrait;
    persist();
    showStill();
    if (mode === 'off') stop();
    // solo is remembered across an off/on switch: coming back to a character
    // that is meant to own the stage, show it now rather than wait for V
    else { warned = false; mount(); if (solo) show(); }
    applySolo();
    onModeChange();
    debugLog('lipsync', mode === 'off' ? 'character off'
      : `character ${mode}${mode === 'video' ? ` · ${engine} · ${portrait}` : ''}`);
  }
  // Turning solo ON shows the character straight away — you flip it while
  // authoring and the narrator is simply there, idling (blink and sway), so
  // the stage never goes empty waiting for V. Turning it OFF between clips
  // puts the character away again, exactly as stopping the narration does.
  function setSolo(v) {
    solo = !!v;
    persist();
    const playing = !!audioEl && !audioEl.paused && !audioEl.ended;
    if (solo && mode !== 'off') show();
    else if (!solo && !playing) stop();
    applySolo();
    debugLog('lipsync', `character solo ${solo ? 'on' : 'off'}`);
  }

  // Video export renders deterministic stills rather than playing narration
  // in real time. Give that renderer the same mounted art and CSS surface as
  // live playback, but let it choose the mouth for the frame explicitly.
  // No clock or audio element is involved, so a frame can never race a timer.
  // `force` is the export card's answer: the character it was asked for,
  // whatever the deck's own config says (a fresh browser cannot see the
  // panel's choice, so the render is told).
  function capture(v = 'X', placement = FACE_CORNER, force = false) {
    if (force) mode = 'viseme';
    if (mode !== 'viseme') return false;
    mount();
    el.classList.add('show');
    setViseme(v === LISTENING ? listenPose() : v);
    setFace(placement);
    applySolo();
    return true;
  }

  return {
    get mode() { return mode; },
    get camera() { return beforeCamera !== null; },
    setCamera,
    get engine() { return engine; },
    get portrait() { return portrait; },
    get solo() { return solo; },
    get bridgeInfo() { return bridgeInfo; },
    get bridge() { return BRIDGE; },
    setArtwork(ref) {
      cfg.svg = ref;
      if (mode === 'viseme') { artMode = null; mount(); }
      if (writeOverlay) delete writeOverlay.dataset.previewKind;
      onModeChange();
    },
    previewFace(next) {
      facePreview = next;
      if (videoEl?.dataset.filmed) {
        const settings = next?.track ? next : playbackFootage;
        keyVideo(videoEl, settings?.faceKey, settings);
      }
      applyFace();
    },
    presence,
    /** Draw these voices at rest in their places, and no others, for an export: resolves once they are there. */
    resting(list) { return rests.only(list, currentBeat().slide); },
    /** Is the mouth resting while another voice of a dialogue speaks? */
    get listening() { return listening; },
    placement, placeOverlay, placeAt, showWritePreview, printFace, setMode, setSolo, prefetchSentence, beginSentence, beginSlide, prefetchFiles,
    attachAudio, stop, probe, ensureTimeline, capture, keyVideo,
  };
}
