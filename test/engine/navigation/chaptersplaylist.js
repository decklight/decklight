// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · chaptersplaylist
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
    // a cross-file playlist AND markers: the playlist wins, and the finder
    // must not grow a second set of rows for the same idea
    HARNESS_MODE === 'chaptersplaylist'
      ? { playlist: { modules: [{ title: 'Part one', href: 'a.html' }, { title: 'Part two', href: 'b.html' }], index: 0 } }
    : undefined),
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // …and a cross-file playlist is left exactly as it was.
    if (mode === 'chaptersplaylist') {
      press('g');
      await settle();
      const texts = [...document.querySelectorAll('.decklight-finder .tp-row')]
        .map((n) => n.textContent);
      r.listsTheOtherFile = texts.some((t) => /▸ Part two — module/.test(t));
      r.doesNotListItself = !texts.some((t) => /Part one/.test(t));
      // the markers are there, but the playlist owns module navigation
      r.noChapterRows = !texts.some((t) => /Foundations|Operations/.test(t) && /module/.test(t));
      r.slideListIntact = texts.filter((t) => /^\d+ · /.test(t)).length === 4;
      r.PASS = r.listsTheOtherFile && r.doesNotListItself && r.noChapterRows && r.slideListIntact;
    }
    return true;
  },
});
