// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · videoslide
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // `videoslide` (DECK_ANATOMY): a clip on slide 2 with controls, one on slide 3
    // marked autoplay, put there BEFORE init as an author would. The media
    // element is stubbed: headless Chrome has no clip to decode, and what is
    // asserted is what the engine asks of it (play, pause, the playhead).
    if (mode === 'videoslide') {
      const P = HTMLMediaElement.prototype;
      Object.defineProperty(P, 'paused', { configurable: true, get() { return !this.__playing; } });
      Object.defineProperty(P, 'currentTime', { configurable: true, get() { return this.__t ?? 0; }, set(v) { this.__t = v; } });
      P.play = function play() { this.__playing = true; this.__plays = (this.__plays ?? 0) + 1; this.dispatchEvent(new Event('play')); return Promise.resolve(); };
      P.pause = function pause() { this.__playing = false; };
      const secs = document.querySelectorAll('.decklight > section');
      secs[1].insertAdjacentHTML('beforeend', '<video class="vs-plain" controls src="plain.mp4"></video>');
      secs[2].insertAdjacentHTML('beforeend', '<video class="vs-auto" autoplay muted src="auto.mp4"></video>');
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // A video on a slide (DECK_ANATOMY): never playing while its slide is not
    // on screen, paused and back at its start when its slide is left, played
    // on arrival only when the author wrote autoplay; in print (the &print
    // variant) nothing plays and the first frame is loaded.
    if (mode === 'videoslide') {
      await settle();
      const plain = document.querySelector('.decklight-stage .vs-plain');
      const auto = document.querySelector('.decklight-stage .vs-auto');
      if (params.has('print')) {
        r.autoplayTakenOff = !auto.hasAttribute('autoplay') && auto.paused && plain.paused;
        auto.play();                        // a native autoplay starting after all
        r.nothingPlaysInPrint = auto.paused;
        r.firstFrameLoaded = auto.preload === 'auto' && plain.preload === 'auto';
      } else {
        deck.goto(1, 0); await settle();
        r.autoplayTakenOff = !auto.hasAttribute('autoplay');
        r.nothingPlaysAtLoad = plain.paused && auto.paused;
        auto.play();                        // a native autoplay starting off its slide
        r.neverPlaysOffItsSlide = auto.paused;
        deck.goto(2, 0); await settle();
        r.noAutoplayNoPlay = plain.paused && (plain.__plays ?? 0) === 0;
        plain.play(); plain.currentTime = 4;   // the presenter presses its play
        r.itsOwnControlsPlayIt = !plain.paused;
        deck.goto(3, 0); await settle();
        r.leavingPausesAndRewinds = plain.paused && plain.currentTime === 0;
        r.autoplayPlaysOnArrival = !auto.paused;
        auto.currentTime = 2;
        deck.goto(1, 0); await settle();
        r.leftAgain = auto.paused && auto.currentTime === 0;
      }
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
