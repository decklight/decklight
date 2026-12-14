// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · palette
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'palette') {
      const Q = '.decklight-palette', ROW = '.pal-row', SEL = 'narr-sel';
      press('/');
      r.opens = !!document.querySelector(Q);
      const a = selectedIndex(Q, ROW, SEL);
      r.hasRows = a.count > 2;
      r.hasSelection = a.i >= 0;

      press('ArrowDown');
      const b = selectedIndex(Q, ROW, SEL);
      r.downMoves = b.i === (a.i + 1) % a.count;

      // typing filters the command list down
      const before = document.querySelectorAll(`${Q} ${ROW}`).length;
      for (const ch of 'theme') press(ch);
      const after = document.querySelectorAll(`${Q} ${ROW}`).length;
      r.typingFilters = after > 0 && after < before;

      // Escape clears the query first, then closes
      r.escapeCloses = escapeUntilClosed(Q);

      // Onboarding's one palette row is the welcome, reopened from here; the
      // tip rotation and its Tips on/off and Reset tips rows are gone.
      press('/');
      const labels = (q) => {
        for (const ch of q) press(ch);
        const out = [...document.querySelectorAll(`${Q} ${ROW}`)].map((n) => n.textContent);
        escapeUntilClosed(Q);
        press('/');
        return out;
      };
      r.paletteReopensWelcome = labels('welcome').some((t) => /Welcome to Decklight/.test(t));
      // PRINTING's two variants and REHEARSAL_TIMINGS are palette rows, not
      // only CLI flags / a button in a popup; a deck with nothing hidden has
      // no "Hidden slides" row (contextual — the hidden mode checks the
      // other half), and without an edit server no "Hide this slide".
      const printRows = labels('print');
      r.palettePrintsNotes = printRows.some((t) => /Print with notes/.test(t));
      r.palettePrintsHandout = printRows.some((t) => /Print handout/.test(t));
      r.paletteRehearses = labels('rehearse').some((t) => /Rehearse timings/.test(t));
      const hiddenRows = labels('hidden');
      r.paletteNoHiddenRowWhenNoneHidden = !hiddenRows.some((t) => /hidden slides/i.test(t));
      r.paletteNoHideRowWithoutServer = !hiddenRows.some((t) => /Hide this slide/.test(t));
      // …and none of the hand-over rows either: it is the edit server that
      // runs `decklight pptx` and `decklight pdf`, so on a deck opened from a
      // file there is nothing behind any of them.
      r.paletteNoExportRowWithoutServer = !labels('export').some((t) => /Export (to|a) (PowerPoint|PDF)/.test(t))
        && !labels('bundle').some((t) => /Bundle into one file/.test(t));
      r.paletteHasNoTipRows = !labels('tips').some((t) => /Tips on|Tips off|Reset tips/.test(t));
      // SETTINGS is reachable by the word people actually type. "config" is
      // not in the label, so this is really asserting the alias carries it —
      // the row would still LOOK right in a screenshot with the alias gone.
      r.paletteHasSettings = labels('settings').some((t) => /Settings…/.test(t));
      r.paletteSettingsByConfig = labels('config').some((t) => /Settings…/.test(t));
      r.paletteSettingsByVersion = labels('version').some((t) => /Settings…/.test(t));
      escapeUntilClosed(Q);

      r.PASS = r.opens && r.hasRows && r.hasSelection && r.downMoves
        && r.typingFilters && r.escapeCloses
        && r.paletteReopensWelcome && r.paletteHasNoTipRows
        && r.palettePrintsNotes && r.palettePrintsHandout && r.paletteRehearses
        && r.paletteNoHiddenRowWhenNoneHidden && r.paletteNoHideRowWithoutServer
        && r.paletteNoExportRowWithoutServer
        && r.paletteHasSettings && r.paletteSettingsByConfig && r.paletteSettingsByVersion;
    }
    return true;
  },
});
