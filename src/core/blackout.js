// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Blackout (B, PRESENTING): the screen goes black, for the room to look at the
// speaker. The overlay and the voice that pauses with it; which keys bring it
// back is the deck's keyboard (keys.js onKey).

/**
 * @param {object} o
 * @param {HTMLElement} o.root
 * @param {() => *} o.narration narration.js, built after this
 */
export function createBlackout({ root, narration }) {
  // B, or a clicker's black-screen button (it sends .). The voice pauses with
  // the screen and takes up again with it: a black screen that keeps talking
  // has not held the room. Any key or a click brings it back (onKey).
  let blackoutEl = null;
  let blackoutPausedVoice = false;
  function toggleBlackout() {
    if (blackoutEl) {
      blackoutEl.remove();
      blackoutEl = null;
      if (blackoutPausedVoice && narration().status().paused) narration().playPause();
      blackoutPausedVoice = false;
      return;
    }
    blackoutEl = document.createElement('div');
    blackoutEl.className = 'decklight-blackout';
    blackoutEl.addEventListener('click', (e) => { e.stopPropagation(); toggleBlackout(); });
    root.appendChild(blackoutEl);
    const n = narration().status();
    blackoutPausedVoice = !!n.narrating && !n.paused;
    if (blackoutPausedVoice) narration().playPause();
  }

  return { toggle: toggleBlackout, isOn: () => !!blackoutEl };
}
