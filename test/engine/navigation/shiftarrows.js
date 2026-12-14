// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · shiftarrows
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // `shiftarrows`: two builds on slide 1, slide 2 hidden, for ⇧→ to skip both
    if (mode === 'shiftarrows') {
      const secs = document.querySelectorAll('.decklight > section');
      secs[0].innerHTML = '<h1>One</h1><ul data-build><li>first</li><li>second</li></ul>';
      secs[1].setAttribute('data-hidden', '');
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'shiftarrows') {
      // ←/→ a build at a time, ⇧←/⇧→ a whole slide whatever builds are left,
      // stepping over a hidden one like → does (PRESENTING)
      await settle();
      const at = () => [deck.state.slide, deck.state.step].join('/');
      deck.goto(1, 0); await settle();
      press('ArrowRight'); await settle();
      r.arrowSteps = at() === '1/1';
      press('ArrowRight', { shiftKey: true }); await settle();
      r.shiftSkipsBuildsAndHidden = at() === '3/0';
      press('ArrowRight', { shiftKey: true }); await settle();
      r.shiftNext = at() === '4/0';
      press('ArrowLeft', { shiftKey: true }); await settle();
      press('ArrowLeft', { shiftKey: true }); await settle();
      r.shiftBackLandsOnStart = at() === '1/0';
      deck.goto(3, 0); await settle();
      press('ArrowLeft'); await settle();
      r.arrowBackFullyBuilt = at() === '1/2';
      r.PASS = r.arrowSteps && r.shiftSkipsBuildsAndHidden && r.shiftNext && r.shiftBackLandsOnStart && r.arrowBackFullyBuilt;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
