// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The microphone check, SPEC PRESENTING: the your-voice recorder's intro card
// checks the microphone when the presenter asks,
// and lets you pick another input; the take then opens the same one. Part of
// the narration (createNarration, narration.js), which hands it the card.

import { escapeHtml } from '../../shared/escape.mjs';
import { readJson, writeJson } from './prefs.js';

/**
 * @param {object} o
 * @param {() => HTMLElement | null} o.micEl the recorder's overlay, while it is up
 * @param {() => string} o.micView which of its views shows ('intro' holds the check)
 * @param {() => string | null} o.micUnavailable why no microphone can be opened here, or null
 * @param {() => { noise: boolean, device: string | null }} o.micPrefs
 * @param {(device: string | null) => object} o.micDeviceConstraint
 * @param {string} o.MIC_PREFS the key the input choice is kept under
 */
export function createMicCheck({ micEl, micView, micUnavailable, micPrefs, micDeviceConstraint, MIC_PREFS, phoneSelected = () => false }) {
  let micPreview = null;      // the microphone check before Start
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
    if (!micEl() || micView() !== 'intro' || phoneSelected() || micPreview || micUnavailable()) return;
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
      if (micPreview !== p) return;
      p.timer = setInterval(() => {
        const fill = micEl()?.querySelector('.rec-check .rec-level-fill');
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
    const row = micEl()?.querySelector('.rec-check-row');
    if (row && micView() === 'intro') { row.outerHTML = micCheckRow(); wireDevice(micEl().querySelector('.narr-card')); }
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
    if (!p) return '<div class="rec-line rec-check-row"><button type="button" class="rec-chip" data-test-mic>Test Mac microphone</button></div>';
    if (p.why) return `<div class="rec-line rec-check-row"><span class="rec-check-why">${p.why}</span></div>`;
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
    card?.querySelector('[data-test-mic]')?.addEventListener('click', () => micPreviewStart());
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

  return { micPreviewStart, micPreviewStop, micCheckRow, wireDevice };
}
