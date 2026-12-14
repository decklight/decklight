// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · themes · added
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before the runtime loads: what the page's <head> carries for this deck
  head() {
    if (HARNESS_MODE === 'added') {
      document.head.insertAdjacentHTML('beforeend',
        '<link rel="stylesheet" href="../themes/aurora.css">'
        + '<style data-theme="nord-deep" data-theme-added media="not all">'
        + '.decklight { --bg: #101018; --fg: #eeeeee; }</style>'
        + '<link rel="stylesheet" href="data:text/css,.decklight%7B--bg:%23203040;--fg:%23eeeeee%7D"'
        + ' data-theme="acme-blue" data-theme-added data-theme-marketplace="acme" data-theme-source="Acme"'
        + ' media="not all">');
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'added') {
      // A LINK-mode deck carrying an added theme in both shapes: a block an
      // older `theme add` pasted in, and a link the server wrote for a theme
      // the deck marks. The deck must keep every theme it had, list each new
      // one under its heading, and actually apply it when picked.
      const P = '.decklight-theme-picker', ROW = '.tp-row';
      const rows = () => [...document.querySelectorAll(`${P} ${ROW}`)];
      const el = document.querySelector('style[data-theme="nord-deep"]');
      const link = document.querySelector('link[data-theme="acme-blue"]');
      const bg = () => getComputedStyle(document.querySelector('.decklight')).backgroundColor;

      r.inertOnLoad = el.media === 'not all' && link.media === 'not all';   // nothing changes until picked
      r.baseLinkKept = /aurora\.css$/.test(document.querySelector('link[href*="themes/"]:not([data-theme-added])')?.href ?? '');

      press('t');
      const packs = rows().map((x) => x.textContent);
      r.pickerOpens = packs.length > 0;
      // the deck did NOT collapse to inline mode: its own packs are still here
      r.keptItsOwnPacks = packs.filter((t) => /^▸ /.test(t)).length > 1;
      const addedRow = rows().find((x) => /▸ Added/.test(x.textContent));
      r.addedPackListed = !!addedRow;
      r.addedPackCount = addedRow?.querySelector('.tp-tag')?.textContent;
      r.marketplacePackListed = rows().some((x) => /▸ Acme/.test(x.textContent));

      addedRow?.click();                        // drill into the pack
      const inPack = rows().map((x) => x.textContent);
      r.listedInPack = inPack.some((t) => /nord-deep/.test(t));

      rows().find((x) => /nord-deep/.test(x.textContent))?.click();   // commit
      r.applied = el.media === 'all';
      r.picked = bg() === 'rgb(16, 16, 24)';   // --bg: #101018, the added theme's

      // the marked one, picked by name the way ,/. and ?theme= reach it
      r.linkAccepted = deck.theme('acme-blue') === true;
      for (let n = 0; n < 40 && bg() !== 'rgb(32, 48, 64)'; n++) await settle();
      r.linkApplied = link.media === 'all' && el.media === 'not all';
      r.linkPicked = bg() === 'rgb(32, 48, 64)';   // --bg: #203040, the marked theme's

      r.PASS = r.inertOnLoad && r.baseLinkKept && r.pickerOpens && r.keptItsOwnPacks && r.addedPackListed
        && r.addedPackCount === '1' && r.marketplacePackListed && r.listedInPack && r.applied && r.picked
        && r.linkAccepted && r.linkApplied && r.linkPicked;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
