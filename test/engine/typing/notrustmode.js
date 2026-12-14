// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · notrustmode
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'notrustmode') {
      // No-trust mode answers the one probe: no author affordance, the
      // write rows gone, no row that would leave the mode — the mode is
      // the run's — and E says what it needs.
      await settle(); await settle();
      const Q = '.decklight-palette', ROW = '.pal-row';
      const rows = () => [...document.querySelectorAll(`${Q} ${ROW}`)].map(palName);
      r.notAvailable = deck.editmode?.available?.() !== true;
      r.noChip = !document.querySelector('.decklight-lock-chip');
      // nothing edits: no bar, and a double-click changes nothing
      const h1 = document.querySelector('.decklight-stage > section.active h1');
      h1?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      await settle();
      r.nothingEdits = !document.querySelector('.decklight-editbar') && !h1?.isContentEditable;
      press('/');
      const top = rows();
      r.noModeRow = !top.some((t) => /^Write mode|^No-trust mode|^Lock editing|^Export /.test(t));
      press('Escape');
      // no door to a clone in a deck opened without trust (#838)
      press('/');
      for (const ch of 'marketplace') press(ch);
      await settle();
      r.noMarketplaceAdd = !rows().some((t) => /^Marketplaces…|Add a marketplace/.test(t));
      press('Escape'); press('Escape');
      r.presentedChannelWired = CALLS.get.some((u) => u.includes('/deck/events')) || !!window.__es;
      r.PASS = r.notAvailable && r.noChip && r.nothingEdits && r.noModeRow && r.noMarketplaceAdd;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
