// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · display
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // PRESENTING: the display ratio. The deck's own 16:9 letterboxes; "fill
    // screen" grows the stage to the screen's shape so there are no bars —
    // keeping the deck's width on a taller screen (this headless window is
    // 4:3-ish), so nothing that fit is squeezed. Per browser, per deck.
    if (mode === 'display') {
      const Q = '.decklight-settings';
      const stage = document.querySelector('.decklight-stage');
      const rootEl = document.querySelector('.decklight');
      const size = () => [parseFloat(stage.style.width), parseFloat(stage.style.height)];
      const near = (a, b, tol) => Math.abs(a - b) <= tol;
      const toastSaid = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent).join(' | ');
      const KEY = 'decklight-display:' + location.pathname;
      await settle();
      r.startsAtTheDeckRatio = size().join('x') === '1280x720' && !rootEl.hasAttribute('data-display-fill');
      const row = () => deck.settings.rows().find((x) => x.label === 'Display');
      r.rowSaysTheRatio = row()?.value === '16:9' && /⏎ switches/.test(row()?.hint ?? '');
      r.versionStaysFirst = deck.settings.rows()[0]?.label === 'Decklight version';
      deck.settings.open();
      press('ArrowDown');
      press('Enter');
      await settle(); await settle();
      const box = rootEl.getBoundingClientRect();
      const [w, h] = size();
      r.fillSize = `${w}x${h}`;
      r.fillKeepsTheWidth = w === 1280 && h > 720;
      r.fillMatchesTheScreen = near(w / h, Math.max(1, box.width / box.height), 0.01);
      const shown = stage.getBoundingClientRect();
      r.noBars = near(shown.width, box.width, 2) && near(shown.height, box.height, 2);
      r.slideFollowsTheStage = near(document.querySelector('.decklight-stage > section.active').offsetHeight, h, 1);
      r.saysItFills = /display: fills the screen/.test(toastSaid());
      r.remembered = localStorage.getItem(KEY) === 'fill' && rootEl.hasAttribute('data-display-fill');
      r.rowSaysFill = row()?.value === 'fill screen';
      // A knob switches in place: the panel is still open, on the same
      // row, and the row on screen reads the new value, so ⏎ again
      // switches back without reopening anything.
      const openRow = () => [...document.querySelectorAll(`${Q} .narr-row`)].find((n) => /Display/.test(n.textContent));
      r.staysOpen = !!document.querySelector(Q);
      r.sameRowSelected = openRow()?.classList.contains('narr-sel') === true;
      r.openRowReadsFill = /fill screen/.test(openRow()?.textContent ?? '');
      press('Enter');
      await settle(); await settle();
      r.backToTheDeckRatio = size().join('x') === '1280x720' && localStorage.getItem(KEY) === null
        && /display: 16:9/.test(toastSaid());
      r.openRowReadsTheRatio = /16:9/.test(openRow()?.textContent ?? '') && !!document.querySelector(Q);
      // a click on the knob row does the same as ⏎
      openRow().click();
      await settle(); await settle();
      r.clickSwitchesInPlace = /fill screen/.test(openRow()?.textContent ?? '') && rootEl.hasAttribute('data-display-fill');
      openRow().click();
      await settle(); await settle();
      r.clickSwitchesBack = !rootEl.hasAttribute('data-display-fill') && !!document.querySelector(Q);
      press('Escape');
      r.escapeCloses = !document.querySelector(Q);
      try { localStorage.removeItem(KEY); } catch {}
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || k === 'fillSize' || v === true);
    }
    return true;
  },
});
