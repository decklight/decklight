// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · themes · decktheme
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
    if (mode === 'decktheme') {
      // In write mode a theme pick is the DECK's (PRESENTING): the cycle
      // keys write it, quiet, from this page; a pick made on another page
      // lands here without a reload.
      await settle();   // the ping: write mode
      const themePosts = () => CALLS.post.filter((c) => /\/deck\/edit\/theme$/.test(c.u));
      const before = deck.currentTheme();
      // the palette's Cycle theme row: . is a clicker's blackout now
      const step = async () => { runRow('cycle theme'); await settle(); if ([...document.querySelectorAll('.decklight-toast')].some((n) => /pack next/.test(n.textContent))) { runRow('cycle theme'); await settle(); } };
      // three presses in a row: the screen follows each one, the file is written once, after they stop
      await step(); await step(); await step();
      r.cycleChangedTheTheme = deck.currentTheme() !== before;
      r.browsingWritesNothingYet = themePosts().length === 0;
      await new Promise((res) => setTimeout(res, 800));
      const wrote = themePosts().pop()?.body;
      r.pickWritesTheDeck = themePosts().length === 1 && !!wrote && wrote.quiet === true && typeof wrote.from === 'string' && wrote.theme === deck.currentTheme();
      window.__es.emit('theme', { theme: 'paper', from: 'another-page' });
      await settle();
      r.themeFromElsewhereLands = deck.currentTheme() === 'paper';
      r.followingWritesNothing = themePosts().length === 1;
      r.PASS = r.cycleChangedTheTheme && r.browsingWritesNothingYet && r.pickWritesTheDeck && r.themeFromElsewhereLands && r.followingWritesNothing;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
