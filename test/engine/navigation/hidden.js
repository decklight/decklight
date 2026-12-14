// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · hidden
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // `hidden`: slide 2 is hidden BEFORE init, the way an author would mark it
    if (mode === 'hidden') document.querySelectorAll('.decklight > section')[1].setAttribute('data-hidden', '');
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'hidden') {
      // DECK_ANATOMY HIDDEN_SLIDES: slide 2 keeps its number and is stepped
      // over; a deep link onto it lands beside it; the overview still shows
      // it, dimmed; `?all` (the &all variant of this mode) presents it.
      const all = params.has('all');
      await settle();
      const at = () => deck.state.slide;
      r.total = deck.state.totalSlides;                       // 4, hidden or not
      deck.goto(1, 0); await settle();
      press('ArrowRight'); await settle();
      r.nextSkips = at() === (all ? 2 : 3);
      press('ArrowLeft'); await settle();
      r.prevSkips = at() === 1;
      deck.goto(2, 0); await settle();
      r.jumpLandsAfter = at() === (all ? 2 : 3);
      deck.goto(4, 0); await settle();
      deck.goto(2, 0, { direction: 'back' }); await settle();
      r.jumpBackLandsBefore = at() === (all ? 2 : 1);
      // the overview keeps the hidden slide, marked
      deck.goto(1, 0); await settle();
      press('o'); await settle();
      const cells = [...document.querySelectorAll('.decklight-overview-grid .ov-cell')];
      r.overviewCells = cells.length;
      r.overviewMarks = cells.filter((c) => c.classList.contains('ov-hidden')).length;
      press('Escape'); await settle();
      // the palette offers the other view of the deck: show them when they
      // are skipped, skip them when `?all` shows them
      press('/'); for (const ch of 'hidden') press(ch);
      const rows = [...document.querySelectorAll('.decklight-palette .pal-row')].map((n) => n.textContent);
      r.paletteRow = rows.some((t) => (all ? /Skip hidden slides/ : /Show hidden slides/).test(t));
      escapeUntilClosed('.decklight-palette');
      r.PASS = r.total === 4 && r.nextSkips && r.prevSkips && r.jumpLandsAfter && r.jumpBackLandsBefore
        && r.overviewCells === 4 && r.overviewMarks === 1 && r.paletteRow;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
