// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { fetchEditRoute } from './session.js';

export function createTakePreview({ editBase }) {
  function micReviewButton(track, startSlide) {
    const slides = track?.slides ?? [];
    const sl = slides.includes(startSlide) ? startSlide : slides[0];
    if (!sl) return '';
    const video = track.faces?.includes(sl);
    return `<button type="button" class="rec-play rec-play-saved" data-play="${sl}" ${video ? 'data-video' : ''}>
      ${video ? 'Watch recording' : 'Listen to recording'} · Slide ${sl}</button>`;
  }

  let micPlayer = null;
  function stopPlay({ focus = false } = {}) {
    if (!micPlayer) return;
    const { controller, media, panel, btn, url } = micPlayer;
    micPlayer = null;
    controller?.abort();
    media?.pause();
    if (url) URL.revokeObjectURL(url);
    panel.remove();
    if (focus && btn.isConnected) btn.focus();
  }

  function wirePlay(card, dir, { ext = 'wav' } = {}) {
    if (!dir) return;
    card.querySelectorAll('[data-play]').forEach((btn) => btn.addEventListener('click', () => {
      stopPlay();
      const slide = Number(btn.dataset.play);
      const beat = btn.dataset.playBeat != null ? Number(btn.dataset.playBeat) : null;
      const turn = btn.dataset.playTurn != null ? Number(btn.dataset.playTurn) : null;
      const title = `Slide ${slide}${beat == null ? '' : ` · Beat ${beat}`}`;
      const panel = document.createElement('div');
      panel.setAttribute('role', 'region');
      panel.className = 'rec-review';
      panel.setAttribute('aria-label', 'Recording preview');
      panel.innerHTML = `<div class="rec-review-toolbar"><strong>${title}</strong>
        <button type="button" data-preview-play hidden>Play take</button>
        <label hidden><input type="checkbox" checked> Remove green screen</label>
        <button type="button" data-rotate hidden>Rotate clockwise</button>
        <button type="button" data-close-preview>Close preview</button></div>
        <div class="rec-review-media"></div><div role="status" hidden></div>`;
      const status = panel.querySelector('[role=status]');
      const slot = panel.querySelector('.rec-review-media');
      const toggle = panel.querySelector('input');
      const rotate = panel.querySelector('[data-rotate]');
      const play = panel.querySelector('[data-preview-play]');
      const close = panel.querySelector('[data-close-preview]');
      const player = micPlayer = { btn, panel, rotation: 0 };
      card.querySelector('[data-take-preview]').append(panel);
      panel.scrollIntoView?.({ block: 'nearest' });
      close.addEventListener('click', () => stopPlay({ focus: true }));

      const say = (message = '') => { status.textContent = message; status.hidden = !message; };
      play.addEventListener('click', () => {
        const media = player.media;
        if (media.paused) media.play().catch(() => say('Decklight could not start playback.'));
        else media.pause();
      });
      const mount = (kind, src, { time = 0, autoplay = true } = {}) => {
        const media = document.createElement(kind);
        media.controls = true;
        media.playsInline = true;
        media.setAttribute('aria-label', title);
        media.src = src;
        if (time) media.addEventListener('loadedmetadata', () => { media.currentTime = time; }, { once: true });
        player.media?.pause();
        player.media = media;
        for (const event of ['play', 'pause', 'ended']) {
          media.addEventListener(event, () => {
            if (player.media === media) play.textContent = media.paused ? 'Play take' : 'Pause take';
          });
        }
        play.textContent = 'Play take';
        play.hidden = play.disabled = false;
        slot.replaceChildren(media);
        if (autoplay) media.play().catch(() => { /* media controls remain available */ });
        return media;
      };
      const playAudio = () => {
        const name = `slide-${String(slide).padStart(2, '0')}${beat == null ? '' : `-${String(beat).padStart(2, '0')}`}${turn == null ? '' : `-t${turn}`}.${ext}`;
        const url = new URL(`${dir}/${name}?t=${Date.now()}`, location.href).href;
        mount('audio', url).addEventListener('error', () => say('Decklight could not open this audio file.'));
      };

      if (!btn.hasAttribute('data-video')) { playAudio(); return; }
      const loadVideo = async () => {
        const time = player.media?.currentTime ?? 0;
        const autoplay = !player.media?.paused;
        player.media?.pause();
        play.disabled = toggle.disabled = rotate.disabled = true;
        say('Preparing video…');
        const { signal } = player.controller = new AbortController();
        try {
          const res = await fetchEditRoute(EDIT_ROUTES.postNarrationReplay, editBase(), {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ dir, slide, ...(beat == null ? {} : { beat }), ...(turn == null ? {} : { turn }), rotation: player.rotation, keyScreen: toggle.checked }), signal,
          }, { ms: 120_000 });
          if (!res.ok) throw new Error(String(res.status));
          const blob = await res.blob();
          if (micPlayer !== player) return;
          if (player.url) URL.revokeObjectURL(player.url);
          mount('video', player.url = URL.createObjectURL(blob), { time, autoplay });
          const key = res.headers.get('x-decklight-face-key');
          toggle.closest('label').hidden = !key;
          toggle.disabled = rotate.hidden = rotate.disabled = false;
          say();
        } catch {
          if (micPlayer !== player) return;
          say('Video preview unavailable. Playing the audio.');
          toggle.closest('label').hidden = rotate.hidden = true;
          playAudio();
        }
      };
      toggle.addEventListener('change', loadVideo);
      rotate.addEventListener('click', () => {
        player.rotation = (player.rotation + 90) % 360;
        loadVideo();
      });
      loadVideo();
    }));
  }

  const rowButton = (slide, video, beat, turn) => `<button type="button" class="rec-play" data-play="${slide}"
    ${beat == null ? '' : `data-play-beat="${beat}"`} ${turn ? `data-play-turn="${turn}"` : ''} ${video ? 'data-video' : ''}
    aria-label="${video ? 'Watch' : 'Listen to'} slide ${slide}${beat == null ? '' : ` beat ${beat}`}${turn ? ` turn ${turn}` : ''}">${video ? 'Watch' : 'Listen'}</button> `;
  function selectTrack(target, tracks, active, dirKey) {
    if (target?.slides?.length) return target;
    const takes = tracks.filter((t) => t.mine && t.slides?.length);
    return takes.find((t) => dirKey(t.dir) === dirKey(active?.dir)) ?? takes[0];
  }
  function wirePlan(card, track, slide) {
    card.querySelector('.rec-plan-replay').innerHTML = micReviewButton(track, slide);
    wirePlay(card, track?.dir, { ext: track?.ext });
  }
  return { wirePlan, rowButton, selectTrack, stopPlay, wirePlay, get panel() { return micPlayer?.panel; } };
}
