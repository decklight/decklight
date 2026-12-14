// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · chapterslabel
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    if (HARNESS_MODE.startsWith('chapters') || HARNESS_MODE === 'enhance' || HARNESS_MODE === 'exportmodule') {
      const secs = document.querySelectorAll('.decklight > section');
      secs[1].setAttribute('data-module', 'Foundations');
      secs[3].setAttribute('data-module', 'Operations');
    }
  },
  // the options Decklight.init is given; the first test that holds wins
  options: () => (
    HARNESS_MODE === 'chapterslabel'
      ? { ...(chapterParams.has('label') && { chapterLabel: true }), slideNumber: chapterParams.has('numbers') ? 'n/N' : false }
    : undefined),
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'chapterslabel') {
      const labelOn = chapterParams.has('label');
      const label = (root = document) => root.querySelector('.decklight-slide-number .mod')?.textContent ?? null;
      if (chapterParams.has('print')) {
        r.PASS = JSON.stringify(deck._sections.slice(0, 4).map((s) => label(s))) === JSON.stringify(
          labelOn ? [null, 'Foundations', 'Foundations', 'Operations'] : [null, null, null, null]);
      } else {
        r.beforeFirstChapter = label() === null;
        deck.goto(2, 0);
        r.onMarker = label() === (labelOn ? 'Foundations' : null);
        deck.goto(3, 0);
        r.pastMarker = label() === (labelOn ? 'Foundations' : null);
        deck.goto(4, 0);
        r.nextMarker = label() === (labelOn ? 'Operations' : null);
        const chrome = document.querySelector('.decklight-slide-number');
        r.chrome = labelOn ? chrome.textContent === 'Operations' : !chrome;
        if (chapterParams.has('numbers')) {
          r.chrome = chrome?.textContent === `4 / ${deck.state.totalSlides}`;
          chrome?.click();
          r.finder = !!document.querySelector('.decklight-finder');
        }
        r.PASS = Object.values(r).every(Boolean);
      }
    }
    return true;
  },
});
