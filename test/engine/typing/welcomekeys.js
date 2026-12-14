// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · welcomekeys
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'welcomekeys') {
      // A viewer's first run (no edit server): a short card about getting
      // around, nothing about write mode; ? and / on it open what they name.
      await settle(); await settle();
      const welcome = () => document.querySelector('.decklight-welcome:not(.wel-tour)');
      const text = welcome()?.textContent ?? '';
      r.welcomeShows = !!welcome() && !document.querySelector('.wel-tour');
      r.aboutGettingAround = /Next/.test(text) && /Every command/.test(text) && /Every key/.test(text) && /voice/.test(text);
      r.noAuthorPitch = !/write mode|agent|decklight &lt;|decklight <deck/i.test(text);
      press('?');
      r.questionOpensHelp = !welcome() && !!document.querySelector('.decklight-help') && deck.state.slide === 1;
      press('Escape');
      deck.showWelcome();
      press('/');
      await settle();
      r.slashOpensThePalette = !welcome() && !!document.querySelector('.decklight-palette');
      press('Escape');
      deck.showWelcome();
      press('ArrowRight');
      r.otherKeysOnlyDismiss = !welcome() && deck.state.slide === 1 && deck.state.step === 0;
      r.PASS = r.welcomeShows && r.aboutGettingAround && r.noAuthorPitch && r.questionOpensHelp && r.slashOpensThePalette && r.otherKeysOnlyDismiss;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
