// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · themes · themepicker
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'themepicker') {
      const P = '.decklight-theme-picker', ROW = '.tp-row', SEL = 'tp-selected';
      press('t');
      r.opens = !!document.querySelector(P);
      const a = selectedIndex(P, ROW, SEL);
      r.hasRows = a.count > 2;
      r.hasSelection = a.i >= 0;

      // ArrowDown advances the selection by one (mod count)
      press('ArrowDown');
      const b = selectedIndex(P, ROW, SEL);
      r.downMoves = b.i === (a.i + 1) % a.count;

      // ArrowUp far enough to cross the top proves wrap-around: from index
      // (a.i+1), stepping up (a.i+2) times lands on the LAST row.
      for (let n = 0; n < a.i + 2; n++) press('ArrowUp');
      const c = selectedIndex(P, ROW, SEL);
      r.wrapsAround = c.i === a.count - 1;

      // Escape backs out and ultimately closes
      r.escapeCloses = escapeUntilClosed(P);

      // reopen → a click on the backdrop (the overlay element itself) closes
      press('t');
      r.reopens = !!document.querySelector(P);
      document.querySelector(P)?.click();
      r.backdropCloses = !document.querySelector(P);

      // reopen → typing filters to matching themes; Enter on one commits and
      // closes (the filter path skips the pack drill-in)
      press('t');
      for (const ch of 'aurora') press(ch);
      r.filtersToThemes = document.querySelectorAll(`${P} ${ROW}`).length > 0;
      press('Enter');
      r.enterCommitsAndCloses = !document.querySelector(P);

      r.PASS = r.opens && r.hasRows && r.hasSelection && r.downMoves && r.wrapsAround
        && r.escapeCloses && r.reopens && r.backdropCloses
        && r.filtersToThemes && r.enterCommitsAndCloses;
    }
    return true;
  },
});
