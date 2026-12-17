// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Two presenters on screen at once (SPEC DIALOGUE). Only one voice speaks at
// a time, so only one mouth ever moves: the character overlay (character.js)
// stays the speaker's, and goes to that voice's place. This is the other
// half: one still overlay per voice, in its place, showing it at rest (a
// character's listening pose, or a frame of the filmed face). The speaker's
// own steps aside once the moving one is really there, so a change of speaker
// is a hand-over in place and never a gap.

/**
 * Names of its own for what the art in `el` refers to by id (a mask, a
 * gradient): the speaker's overlay may hold the same art, hidden, and a
 * reference finds the first of two, whose mask then masks nothing.
 */
function ownIds(el, prefix) {
  const ids = new Set([...el.querySelectorAll('[id]')].map((n) => n.id).filter(Boolean));
  if (!ids.size) return;
  const own = (text) => text.replace(/#([\w-]+)/g, (all, id) => (ids.has(id) ? `#${prefix}${id}` : all));
  for (const node of el.querySelectorAll('*')) {
    if (node.id) node.id = prefix + node.id;
    for (const a of node.attributes) if (a.value.includes('#')) a.value = own(a.value);
    if (node.localName === 'style') node.textContent = own(node.textContent);
  }
}

/**
 * @param {object} ctx
 * @param {HTMLElement} ctx.root
 * @param {(overlay: HTMLElement, at: object, slide: number) => void} ctx.placeOverlay
 * @param {(overlay: HTMLElement, current: () => boolean, svg: string | undefined, deckOwn: boolean) => void} ctx.mountArt
 * @param {(ref: string | null) => Promise<string | undefined>} ctx.artMarkup a voice's art, as the overlay mounts it
 * @param {(overlay: HTMLElement) => string} ctx.listenPose
 * @param {(video: HTMLVideoElement, key: string | null, settings?: object) => void} ctx.keyVideo
 * @param {(side: object, slide: number, beat: number) => Promise<object | null>} ctx.restingFace
 */
export function createPairRests({ root, placeOverlay, mountArt, artMarkup, listenPose, keyVideo, restingFace }) {
  const rests = [null, null];   // { el, key, video, end, run }

  function restOf(slot) {
    if (rests[slot]) return rests[slot];
    const el = document.createElement('div');
    el.className = 'decklight-character decklight-character-rest';
    el.setAttribute('aria-hidden', 'true');
    root.appendChild(el);
    return (rests[slot] = { el, key: null, video: null, end: false, run: 0 });
  }

  /** The filmed face on one frame of `face`: `{ src, end }` a clip, or `{ still }` a picture of it (an export). */
  async function showFace(rest, face) {
    if (!rest.video) {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      video.className = 'live';
      video.dataset.filmed = '1';
      // one frame of the clip, which is never played
      video.addEventListener('loadedmetadata', () => { video.currentTime = rest.end ? Math.max(0, video.duration - 0.04) : 0.001; });
      for (const type of ['seeked', 'error']) video.addEventListener(type, () => rest.el.classList.toggle('rest-empty', type === 'error'));
      rest.el.replaceChildren(video);
      rest.video = video;
    }
    const { video } = rest;
    if (face.still) {
      const poster = new Image();
      poster.src = face.still;
      await poster.decode();
      video.dataset.posterAspect = String(poster.naturalWidth / poster.naturalHeight);
      video.poster = face.still;
      rest.el.classList.remove('rest-empty');
    } else {
      rest.end = !!face.end;
      video.src = face.src;
    }
    keyVideo(video, face.settings?.faceKey ?? null, face.settings);
  }

  /** Voice `side` at rest in slot `slot`, at `at`, as of `beat` of `slide`; resolves once it is drawn. */
  async function show(slot, side, at, slide, beat) {
    const rest = restOf(slot);
    const { el } = rest;
    const run = ++rest.run;
    const camera = side.kind === 'camera';
    if (side.kind === 'nobody') { el.classList.remove('show'); return; }
    const face = camera ? side.face ?? await restingFace(side, slide, beat).catch(() => null) : null;
    if (run !== rest.run) return;
    if (camera && !face) { el.classList.remove('show'); return; }
    placeOverlay(el, { ...at, zoom: camera ? face.settings?.faceZoom ?? 1 : 1 }, slide);
    const key = camera ? `face|${face.still ?? face.src}|${!!face.end}` : `art|${side.art ?? ''}`;
    if (rest.key !== key) {
      const was = rest.key;
      rest.key = key;
      el.classList.toggle('mode-video', camera);
      el.classList.toggle('mode-camera', camera);
      // nothing of another voice is left to show while this one's loads
      if (!was || was.startsWith('face|') !== camera) el.classList.add('rest-empty');
      if (camera) await showFace(rest, face).catch(() => { rest.key = null; });
      else {
        rest.video = null;
        const markup = await artMarkup(side.art);
        // placed again meanwhile, it is still this art that is awaited
        if (rest.key !== key) return;
        mountArt(el, () => rest.key === key, markup, !side.art);
        ownIds(el, `rest-${slot}-`);
        el.setAttribute('data-viseme', listenPose(el));
        el.classList.remove('rest-empty');
      }
    }
    if (run !== rest.run) return;
    el.classList.add('show');
  }

  return {
    show,
    /** Only these at rest, each `{ slot, side, at, beat }`; resolves once they are drawn. */
    only(list, slide) {
      rests.forEach((rest, slot) => {
        if (!rest || list.some((r) => r.slot === slot)) return;
        rest.run++;
        rest.el.classList.remove('show');
      });
      return Promise.all(list.map((r) => show(r.slot, r.side, r.at, slide, r.beat ?? 1)));
    },
    /** The rest of `slot` out of the way while the moving overlay is in its place; -1 for none. */
    speaking(slot) {
      rests.forEach((rest, i) => rest?.el.classList.toggle('rest-away', i === slot));
    },
    hide() {
      for (const rest of rests) if (rest) { rest.run++; rest.el.classList.remove('show', 'rest-away'); }
    },
  };
}
