// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · emptydeck
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    if (HARNESS_MODE === 'emptydeck') {
      const root = document.querySelector('.decklight');
      root.querySelectorAll(':scope > section').forEach((section) => section.remove());
      root.addEventListener('decklight:ready', (event) => { emptyReady = event.detail; });
    }
  },
  // the options Decklight.init is given; the first test that holds wins
  options: () => (
    HARNESS_MODE === 'emptydeck'
      ? { slideNumber: 'n/N' }
    : undefined),
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'emptydeck') {
      const empty = () => document.querySelector('.decklight-empty');
      r.ready = emptyReady?.slides === 0 && deck.root.__decklight === deck;
      r.initial = deck.state.slide === 0 && deck.state.step === 0 && deck.state.totalSlides === 0
        && empty()?.textContent === 'This deck has no slides yet' && !document.querySelector('.decklight-slide-number')?.textContent;
      if (!params.has('print')) {
        press('ArrowRight'); press('Home'); press('End'); press('o'); press('g'); press('p'); press('s');
        r.safeKeys = deck.state.slide === 0 && !document.querySelector('.decklight-overview-grid, .decklight-finder');
        press('/');
        r.paletteOpens = !!document.querySelector('.decklight-palette');
        press('Escape');
        const slideButton = () => document.querySelector('.eb-slide');
        await until(slideButton);
        slideButton()?.click();
        const menu = (text) => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((row) => row.textContent === text);
        menu('New slide ▸')?.click();
        menu('Blank')?.click();
        await until(() => deck.state.slide === 1);
        r.newFromBar = deck.state.totalSlides === 1 && /First slide/.test(deck.stage.querySelector('section.active')?.textContent)
          && CALLS.post.some(({u, body}) => u.endsWith('/deck/edit/slide') && body.slide === 0 && body.op === 'new') && !empty();
        deck.stage.querySelectorAll('section').forEach((s) => s.remove());
        deck.sync();
        r.canBecomeEmpty = !!empty() && deck.state.slide === 0;
        deck.stage.insertAdjacentHTML('beforeend', '<section><h2>Recovered</h2></section><section><h2>Second</h2></section>');
        deck.sync();
        r.canRecover = deck.state.slide === 1 && !!deck.stage.querySelector('section.active') && !empty();
        deck.goto(2);
        deck.stage.querySelector('section.active').remove();
        deck.sync();
        deck.goto(2);
        r.clampsAfterShrink = deck.state.slide === 1 && deck.stage.querySelector('section.active').textContent === 'Recovered';
      }
      r.PASS = Object.values(r).every((v) => v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
