// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · exclusive
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'exclusive') {
      // only one overlay at a time: opening the palette over the picker
      // dismisses the picker (and the finder over either, etc.)
      press('t');
      r.pickerUp = !!document.querySelector('.decklight-theme-picker');
      press('Escape');
      press('/');
      r.paletteUp = !!document.querySelector('.decklight-palette');
      r.pickerGone = !document.querySelector('.decklight-theme-picker');
      press('Escape');

      // finder (G) opens its own overlay
      press('g');
      r.finderUp = !!document.querySelector('.decklight-finder');
      press('Escape');
      r.finderGone = !document.querySelector('.decklight-finder');

      r.PASS = r.pickerUp && r.paletteUp && r.pickerGone && r.finderUp && r.finderGone;
    }
    return true;
  },
});
