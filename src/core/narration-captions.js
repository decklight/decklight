// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Closed captions (C), SPEC PRESENTING: the notes segment the voice is on, in
// a bar at the bottom of the deck, and how big it is. Part of the narration
// (createNarration, narration.js), which hands it what it reads.

import { readPref, writePref } from './prefs.js';
import { captionText } from './narration.js';

/**
 * @param {object} o
 * @param {HTMLElement} o.root
 * @param {*} o.instance the deck: its state and its slide / build events
 * @param {URLSearchParams | null} o.params
 * @param {boolean} o.printMode
 * @param {(text: string, ms?: number, opts?: object) => void} o.toast
 * @param {(area: string, text: string) => void} o.debugLog
 * @param {() => boolean} o.speaking whether the live voice owns the bar now
 * @param {(sl: number) => string[]} o.notesDisplaySegs
 * @param {(sl: number) => number} o.buildSteps
 * @param {() => void} o.dismissHint the voice-over hint, in the same corner
 */
export function createCaptions({ root, instance, params, printMode, toast, debugLog, speaking, notesDisplaySegs, buildSteps, dismissHint }) {
  // YouTube-style captions: the CURRENT notes segment (the same text the
  // live voice speaks) in a bar at the bottom, synced to slide/step. Works
  // with narration on or off — it's the deck's transcript, and "on" means
  // shown: whenever no voice is speaking the bar carries the step's own text
  // (stopNarration hands it back). Persists per deck.
  const captionsKey = 'decklight-captions:' + location.pathname;
  // A slide-finder or theme-picker preview is a thumbnail of wherever the
  // cursor happens to be, not the deck being presented — so it shows no
  // caption bar, the way the voice-over hint already keeps out of it
  // (`hintApplies`), even though it reads the same per-deck setting as the
  // deck behind it (#490). The setting itself is the parent's: a preview
  // neither reads it as on nor writes it.
  //
  // Except where the parent says so. The history's preview is not a thumbnail
  // but a version you are reading, and its notes are part of what changed: a
  // parent that shows captions passes `&captions` (and a `captions` message
  // when C flips them), and the bar carries THAT version's words.
  const embeddedPreview = !!params?.has('embedded');
  let captionsOn = false;
  captionsOn = embeddedPreview ? !!params.has('captions') : readPref(captionsKey) === '1';
  let captionEl = null;
  function setCaption(text) {
    if (!captionEl) return;
    captionEl.textContent = text;
    captionEl.classList.toggle('show', !!text);
  }
  function updateCaption() {
    if (!captionEl) return;
    // while the live voice speaks, the sentence chain owns the caption —
    // never flash the whole segment; the next spoken sentence fills it
    if (speaking()) { setCaption(''); return; }
    // stepSentences, not the raw segment: on the last step this is every
    // segment the slide has no build for, and a caption that showed only the
    // first would go quiet exactly where the voice does not (#350).
    setCaption(captionText(notesDisplaySegs(instance.state.slide), instance.state.step,
      buildSteps(instance.state.slide)));
  }
  function showCaptions() {
    captionEl = document.createElement('div');
    captionEl.className = 'decklight-captions';
    captionEl.setAttribute('aria-live', 'polite');
    paintCaptionSize();
    root.appendChild(captionEl);
    updateCaption();
  }
  // How big the captions are, per deck (PRESENTING_VOICE): four named steps,
  // so the panel can say which one it is rather than a number nobody chose.
  const CAPTION_SIZES = [['small', 0.8], ['medium', 1], ['large', 1.3], ['extra large', 1.65]];
  const captionSizeKey = 'decklight-caption-size:' + location.pathname;
  const savedSize = CAPTION_SIZES.findIndex(([name]) => name === readPref(captionSizeKey));
  let captionSize = savedSize >= 0 ? savedSize : 1;
  function paintCaptionSize() { captionEl?.style.setProperty('--cap-size', String(CAPTION_SIZES[captionSize][1])); }
  function changeCaptionSize(delta) {
    const next = Math.min(CAPTION_SIZES.length - 1, Math.max(0, captionSize + delta));
    if (next === captionSize) return;
    captionSize = next;
    writePref(captionSizeKey, CAPTION_SIZES[captionSize][0]);
    paintCaptionSize();
    debugLog('narr', `caption size ${CAPTION_SIZES[captionSize][0]}`);
  }
  function toggleCaptions() {
    if (embeddedPreview) return; // a preview has no captions to toggle, and no say over the deck's
    captionsOn = !captionsOn;
    writePref(captionsKey, captionsOn ? '1' : '0');
    if (captionsOn) { showCaptions(); dismissHint(); }  // same corner — one of them goes
    else { captionEl?.remove(); captionEl = null; }
    toast(`captions ${captionsOn ? 'on' : 'off'}`, undefined, { aside: true });
    debugLog('narr', `captions ${captionsOn ? 'on' : 'off'}`);
  }
  instance.on('slide', updateCaption);
  instance.on('build', updateCaption);
  if (captionsOn && !printMode) showCaptions();
  if (embeddedPreview && typeof window !== 'undefined') {
    window.addEventListener('message', (e) => {
      const m = e.data && e.data.__decklightPreview;
      if (!m || e.source !== window.parent || typeof m.captions !== 'boolean' || m.captions === captionsOn) return;
      captionsOn = m.captions;
      if (captionsOn) showCaptions();
      else { captionEl?.remove(); captionEl = null; }
    });
  }

  return {
    setCaption, updateCaption, toggleCaptions, changeCaptionSize, CAPTION_SIZES,
    isOn: () => captionsOn,
    sizeIndex: () => captionSize,
  };
}
