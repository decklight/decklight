// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · paletteinput
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'paletteinput') {
      // The palette and the finder take what a text box takes (PRESENTING_CHROME):
      // the browser types into a real input, so a paste, an accented letter
      // and a phone's keyboard all land; with nothing typed, groups are headings.
      await settle();
      deck.goto(1, 0); await settle();
      press('/');
      const box = () => document.querySelector('.decklight-palette input.pal-input');
      r.paletteHasATextBox = !!box() && document.activeElement === box();
      const heads = () => [...document.querySelectorAll('.decklight-palette .pal-group')].map((n) => n.textContent);
      r.groupHeadingsWhenEmpty = heads().length >= 4 && heads()[0] === 'Go to'
        && !!document.querySelector('.decklight-palette .pal-list.pal-grouped');
      const type = (el, text) => { el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); };
      const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      // a paste is an input event like any other; so is é typed through ⌥ or AltGr
      type(box(), 'thème');
      r.accentedLetterLands = [...document.querySelectorAll('.decklight-palette .pal-row')].some((n) => /thème/.test(n.textContent));
      r.noHeadingsWhenTyped = heads().length === 0;
      type(box(), 'goto 3');
      key(box(), 'Enter');
      await settle();
      r.enterInTheBoxRuns = deck.state.slide === 3 && !document.querySelector('.decklight-palette');
      // Esc in the box: clears, then closes
      press('/');
      type(box(), 'xyz');
      key(box(), 'Escape');
      r.escClearsFirst = !!box() && box().value === '';
      key(box(), 'Escape');
      r.thenCloses = !document.querySelector('.decklight-palette');
      // keys sent at the page still type, and the box follows
      press('/'); press('o'); press('v');
      r.pageKeysStillType = box()?.value === 'ov';
      press('Escape'); press('Escape');
      // the finder: the same box
      press('g'); await settle();
      const fbox = document.querySelector('.decklight-finder input.tp-filter');
      r.finderHasATextBox = !!fbox && document.activeElement === fbox;
      type(fbox, 'Two');
      key(fbox, 'Enter');
      await settle();
      r.finderBoxFinds = deck.state.slide === 2 && !document.querySelector('.decklight-finder');
      r.PASS = r.paletteHasATextBox && r.groupHeadingsWhenEmpty && r.accentedLetterLands && r.noHeadingsWhenTyped && r.enterInTheBoxRuns
        && r.escClearsFirst && r.thenCloses && r.pageKeysStillType && r.finderHasATextBox && r.finderBoxFinds;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
