// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The voice-over hint, SPEC PRESENTING: a deck with a recorded track says so
// once, in a pill that plays the voice when clicked. Part of the narration
// (createNarration, narration.js), which hands it what it reads.

import { readPref, writePref } from './prefs.js';
import { TIMER } from './durations.js';
import { hintApplies } from './narration.js';

/**
 * @param {object} o
 * @param {HTMLElement} o.root
 * @param {URLSearchParams | null} o.params
 * @param {boolean} o.printMode
 * @param {boolean} o.openedMidTalk
 * @param {((text: string) => void) | undefined} o.logOnly
 * @param {(area: string, text: string) => void} o.debugLog
 * @param {() => void} o.playDefaultVoice what a click on the pill plays
 * @param {boolean} o.hasTracks the deck has a recorded track
 * @param {boolean} o.captionsOn the caption bar, in the same corner, is up
 * @param {() => boolean} o.speaking the deck started speaking on its own
 */
export function createVoiceoverHint({
  root, params, printMode, openedMidTalk, logOnly, debugLog, playDefaultVoice, hasTracks, captionsOn, speaking,
}) {
  // A deck with a recorded track tells you so, once. Until now the only
  // proactive surface was the touch sound button, which CSS shows on
  // `pointer: coarse` alone — so a viewer on a laptop could only discover the
  // voice by pressing a key nobody had mentioned, or by the author writing the
  // hint into a slide by hand (demo/intro.html does exactly that). The pill
  // fades in bottom-center, fades out on its own, and never comes back once
  // the voice has been used here — per deck path, the same shape as every
  // other narration preference.
  const HINT_TEXT = '🔊 this deck has a voice-over — click to hear it, V for the voices';
  const HINT_AFTER = 900;    // let the slide land first; the pill is an aside
  const HINT_FOR = 12000;    // read it twice over, then it leaves
  const narrUsedKey = 'decklight-narr-used:' + location.pathname;
  let narrUsed = false;
  narrUsed = readPref(narrUsedKey) === '1';
  let hintEl = null;
  function dismissHint() {
    if (!hintEl) return;
    const el = hintEl;
    hintEl = null;
    el.classList.remove('show');
    setTimeout(() => el.remove(), TIMER.fade);   // after the fade
  }
  /** The voice has been heard on this deck: retire the hint, now and later. */
  function narrationUsedHere() {
    dismissHint();
    if (narrUsed) return;
    narrUsed = true;
    writePref(narrUsedKey, '1');
  }
  function showHint() {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'decklight-narr-hint';
    // the text carries a bare "V"; the accessible name spells out what it does
    el.setAttribute('aria-label', 'Play this deck’s voice-over');
    const kbd = document.createElement('kbd');
    kbd.textContent = 'V';
    el.append('🔊 this deck has a voice-over — click to hear it, ', kbd, ' for the voices');
    // Clicking is itself the user gesture, so the audio that follows is not
    // subject to the autoplay policy the ?voiceover arm exists to satisfy.
    // And clicking is CHOOSING, like the touch sound button: the deck's own
    // voice plays, where the plain toggle said "no voice chosen" to the one
    // person who had just asked for it.
    el.addEventListener('click', () => { dismissHint(); playDefaultVoice(); });
    hintEl = el;
    root.appendChild(el);
    // Reading a layout property flushes the pending style with opacity:0, which
    // is what gives the transition something to start FROM. The toasts nearby
    // do this with requestAnimationFrame, but a frame is not owed to us — in a
    // background tab, or a headless render, rAF may never run and the pill
    // would sit at opacity 0 forever: mounted, correct, and invisible.
    void el.offsetWidth;
    el.classList.add('show');
    // no toast: the pill is already on screen saying this. The log keeps it so
    // a viewer who looked away can still find out (I).
    logOnly?.(HINT_TEXT);
    debugLog('narr', 'voice-over hint shown');
    setTimeout(dismissHint, HINT_FOR);
  }
  if (hintApplies({
    hasTracks,
    used: narrUsed,
    printMode,
    embedded: !!params?.has('embedded'),
    capture: !!params?.has('capture'),
    openedMidTalk,
    voiceover: !!params?.has('voiceover'),
    captionsOn,
  })) {
    // the deck may have started speaking on its own in the meantime
    setTimeout(() => { if (!speaking()) showHint(); }, HINT_AFTER);
  }

  return { dismissHint, narrationUsedHere };
}
