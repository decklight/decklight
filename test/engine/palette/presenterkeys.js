// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · presenterkeys
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // `presenterkeys`: a link on slide 1, for a click that must not advance
    if (mode === 'presenterkeys') document.querySelector('.decklight > section').insertAdjacentHTML('beforeend', '<p><a href="#nowhere" class="pk-link">a link</a></p>');
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'presenterkeys') {
      // The keys a presenter's hands and clicker send (PRESENTING_NAVIGATION).
      // No edit server: the deck as a viewer and a presenter have it.
      await settle();
      const opened = [];
      window.open = (...a) => { opened.push(a); return null; };   // the speaker view's popup
      deck.goto(1, 0); await settle();
      const sec = () => document.querySelector('.decklight-stage > section.active');
      const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      // a click on the slide is next
      click(sec().querySelector('h1'));
      await settle();
      r.clickAdvances = deck.state.slide === 2 || deck.state.step === 1;
      deck.goto(1, 0); await settle();
      // …but not on a link
      const link = sec().querySelector('.pk-link');
      link.addEventListener('click', (e) => e.preventDefault());
      click(link);
      await settle();
      r.linkClickDoesNot = deck.state.slide === 1 && deck.state.step === 0;
      // . is a clicker's blackout; the → that ends it does not also move the deck
      press('.');
      r.dotBlacksOut = !!document.querySelector('.decklight-blackout');
      press('ArrowRight');
      r.anyKeyEndsBlackout = !document.querySelector('.decklight-blackout');
      r.endingDoesNotMove = deck.state.slide === 1 && deck.state.step === 0;
      press('b');
      click(document.querySelector('.decklight-blackout'));
      await settle();
      r.aClickEndsIt = !document.querySelector('.decklight-blackout') && deck.state.slide === 1 && deck.state.step === 0;
      // help is modal: the deck holds still behind it
      press('?');
      r.helpOpens = !!document.querySelector('.decklight-help');
      press('ArrowRight'); press('o');
      r.deckHoldsBehindHelp = deck.state.slide === 1 && deck.state.step === 0 && !document.querySelector('.decklight-overview');
      const helpText = document.querySelector('.decklight-help')?.textContent ?? '';
      r.helpNamesTheNewKeys = /B \/ \./.test(helpText) && /click/.test(helpText);
      // in short groups, and nothing about writing where nothing can be written
      r.helpInGroupsNoWrite = JSON.stringify([...document.querySelectorAll('.decklight-help h4')].map((h) => h.textContent))
        === JSON.stringify(['Navigate', 'Present', 'Look', 'Voice']) && !/undo|commit|agent/i.test(helpText);
      // the help sits inside .decklight, so a <section> in it would match every slide selector
      r.helpHasNoSections = !!document.querySelector('.decklight-help') && !document.querySelector('.decklight-help section');
      press('Escape');
      r.escClosesHelp = !document.querySelector('.decklight-help');
      // a presenter-only message is an aside, small, not a slab over the talk
      press(']');
      const fontSaid = [...document.querySelectorAll('.decklight-toast')].find((n) => /^font:/.test(n.textContent));
      r.presenterMessagesAreAsides = !!fontSaid && fontSaid.classList.contains('decklight-toast-aside')
        && parseFloat(getComputedStyle(fontSaid).fontSize) <= 13;
      press('[');
      // ⌘K / Ctrl+K is the palette, not a commit error
      press('k', { metaKey: true });
      await settle();
      r.cmdKOpensThePalette = !!document.querySelector('.decklight-palette')
        && ![...document.querySelectorAll('.decklight-toast')].some((n) => /commit/i.test(n.textContent));
      press('Escape');
      // ⌘⏎ is still the present chord here, with no write mode to save in
      let askedFs = 0;
      document.querySelector('.decklight').requestFullscreen = () => { askedFs += 1; return Promise.resolve(); };
      press('Enter', { metaKey: true });
      r.presentChordOutsideWriteMode = askedFs === 1;
      // S is the speaker view without write mode, never notes on the projected screen
      press('s');
      await settle();
      r.sOpensTheSpeakerView = opened.length === 1 && !document.querySelector('.decklight-editor');
      r.PASS = r.clickAdvances && r.linkClickDoesNot && r.dotBlacksOut && r.anyKeyEndsBlackout && r.endingDoesNotMove && r.aClickEndsIt
        && r.helpOpens && r.deckHoldsBehindHelp && r.helpNamesTheNewKeys && r.helpInGroupsNoWrite && r.helpHasNoSections && r.escClosesHelp && r.cmdKOpensThePalette && r.presentChordOutsideWriteMode && r.sOpensTheSpeakerView && r.presenterMessagesAreAsides;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
