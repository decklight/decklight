// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · historydetails
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before the runtime loads: what the page's <head> carries for this deck
  head() {
    // The two shapes an added theme reaches a page in. A theme the deck MARKS
    // is linked by the server — inert, under its marketplace — and an older
    // `theme add` pasted a block into the deck, which still has to work. The
    // deck is put in LINK mode alongside them because that is the combination
    // that could go wrong — a deck whose themes come from a <link> must not
    // lose them the moment it gains an added one.
    // The exports are told the theme on screen (#547), so they run on a deck
    // that HAS one — linked, the way a data-only deck is served.
    if (HARNESS_MODE === 'exportvideo' || HARNESS_MODE === 'exportpptx' || HARNESS_MODE === 'exportmodule' || HARNESS_MODE === 'restore' || HARNESS_MODE === 'dslook'
        || HARNESS_MODE === 'historydetails' || HARNESS_MODE === 'decktheme') {
      document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" href="../themes/aurora.css">');
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'historydetails') {
      // The more-info line under the history preview is off until asked for,
      // I or its switch turns it on, and the choice outlives the
      // overlay. Not C and not CC: those are the closed captions (historycaptions).
      const O = '.decklight-history', KEY = 'decklight-history-details';
      const caption = () => document.querySelector(`${O} .tp-caption`);
      const shown = () => !!caption() && !caption().hidden && caption().offsetHeight > 0;
      const cc = () => document.querySelector(`${O} .hs-details`);
      try { localStorage.removeItem(KEY); } catch { /* no storage: the default is the test */ }
      await settle();                       // let /deck/ping resolve
      press('h');
      await settle();                       // let /deck/edit/history resolve
      r.opens = !!document.querySelector(O);
      r.hiddenByDefault = !!caption() && !shown();
      r.stillWritten = /aaaaaaa/.test(caption()?.textContent ?? '');
      r.buttonSaysOff = cc()?.getAttribute('aria-checked') === 'false';
      r.hintNamesKey = cc()?.querySelector('kbd')?.textContent === 'I';
      r.buttonSaysDetails = /^more info/.test(cc()?.textContent ?? '');
      press('c');
      r.cIsNotIt = !shown() && !!document.querySelector(O);   // C means closed captions, which this is not
      press('c');                           // …and back off, so the rest of the mode is about details
      press('i');
      r.keyShows = shown();
      r.buttonSaysOn = cc()?.getAttribute('aria-checked') === 'true';
      r.keyStaysInOverlay = !!document.querySelector(O);
      press('i');
      r.keyHides = !shown();
      cc()?.click();
      r.buttonShows = shown();
      r.persisted = localStorage.getItem(KEY) === '1';
      r.escapeCloses = escapeUntilClosed(O);
      press('h');
      await settle();
      r.reopensShown = shown() && cc()?.getAttribute('aria-checked') === 'true';
      cc()?.click();
      r.buttonHides = !shown();
      escapeUntilClosed(O);
      press('h');
      await settle();
      r.reopensHidden = !!document.querySelector(O) && !shown();
      escapeUntilClosed(O);
      r.PASS = r.opens && r.hiddenByDefault && r.stillWritten && r.buttonSaysOff && r.hintNamesKey && r.buttonSaysDetails && r.cIsNotIt
        && r.keyShows && r.buttonSaysOn && r.keyStaysInOverlay && r.keyHides && r.buttonShows
        && r.persisted && r.escapeCloses && r.reopensShown && r.buttonHides && r.reopensHidden;
    }
    return true;
  },
});
