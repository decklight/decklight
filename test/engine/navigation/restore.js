// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · restore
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
    if (mode === 'restore') {
      const O = '.decklight-restore', ROW = '.tp-row', SEL = 'tp-selected';
      await settle();                       // let /deck/ping resolve
      // the theme on screen is not the old version's: the preview must be
      // told it, or every commit opens on the theme it had configured then
      r.themeApplied = deck.theme('ember') === true;
      press('h');
      await settle();                       // let /deck/edit/history resolve
      r.opens = !!document.querySelector(O);
      const frameSrc = document.querySelector(`${O} iframe`)?.getAttribute('src') ?? '';
      r.previewInTheThemeOnScreen = /\/deck\/edit\/history\/at\?ref=[^&]+&embedded&theme=ember(?:&|#|$)/.test(frameSrc)
        && /#\/1\/0$/.test(frameSrc);   // the slide and build ride the URL
      const a = selectedIndex(O, ROW, SEL);
      r.listsEveryCommit = a.count === 3;
      r.hasSelection = a.i === 0;           // newest first, newest selected

      // the subject is rendered as TEXT, never parsed as markup
      r.rowShowsSubject = /tighten the closing slide/.test(document.querySelector(`${O} ${ROW}`).textContent);

      press('ArrowDown');
      const b = selectedIndex(O, ROW, SEL);
      r.downMoves = b.i === 1;
      // wrap-around: from row 1, two ups crosses the top (1 → 0 → last)
      for (let n = 0; n < 2; n++) press('ArrowUp');
      r.wrapsAround = selectedIndex(O, ROW, SEL).i === a.count - 1;

      r.escapeCloses = escapeUntilClosed(O);

      // reopen → backdrop click closes
      press('h');
      await settle();
      r.reopens = !!document.querySelector(O);
      document.querySelector(O)?.click();
      r.backdropCloses = !document.querySelector(O);

      // Only one overlay at a time. An OPEN overlay swallows stray keys here
      // (the picker and finder behave the same way), so the contract worth
      // proving is the one the openers implement: opening restore over the
      // palette dismisses the palette. Driven through the public API, which
      // is also how a headless driver would reach it.
      press('/');
      r.paletteUp = !!document.querySelector('.decklight-palette');
      await deck.restore.open();
      await settle();
      r.restoreUp = !!document.querySelector(O);
      r.paletteGone = !document.querySelector('.decklight-palette');
      r.apiLists = deck.restore.list().length === 3;
      deck.restore.close();
      r.apiCloses = !document.querySelector(O);

      // and it is exposed for drivers that cannot press keys
      r.hasApi = typeof deck?.restore?.open === 'function'
        && typeof deck?.restore?.list === 'function';

      r.PASS = r.themeApplied && r.previewInTheThemeOnScreen && r.opens && r.listsEveryCommit && r.hasSelection && r.rowShowsSubject
        && r.downMoves && r.wrapsAround && r.escapeCloses && r.reopens
        && r.backdropCloses && r.paletteUp && r.restoreUp && r.paletteGone
        && r.hasApi && r.apiLists && r.apiCloses;
    }
    return true;
  },
});
