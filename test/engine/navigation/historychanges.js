// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · historychanges
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // History: "all slides" or only the slides a version changed, added or
    // removed (D). A removed slide is shown from the version before it.
    if (mode === 'historychanges') {
      const O = '.decklight-history', KEY = 'decklight-history-changes';
      const only = () => document.querySelector(`${O} .hs-only`);
      const pos = () => document.querySelector(`${O} .hs-pos`)?.textContent ?? '';
      const kind = () => document.querySelector(`${O} .hs-kind`);
      const frameRef = () => new URL(document.querySelector(`${O} iframe`)?.src || 'about:blank', location.href).searchParams.get('ref');
      try { localStorage.removeItem(KEY); } catch {}
      await settle();
      press('h');
      await settle(); await settle();
      r.opens = !!document.querySelector(O);
      // a switch: its words never change, its box says whether it is on
      r.allByDefault = only()?.getAttribute('aria-checked') === 'false' && /^changed slides only/.test(only()?.textContent ?? '')
        && kind()?.hidden === true && !(window.__changesAsked?.length);
      press('d');
      await settle(); await settle();
      r.dTurnsItOn = only()?.getAttribute('aria-checked') === 'true' && /^changed slides only/.test(only()?.textContent ?? '')
        && localStorage.getItem(KEY) === '1';
      r.asksForTheRow = window.__changesAsked?.includes('aaaaaaa');
      r.firstStop = pos() === 'change 1 / 3' && kind()?.textContent === 'slide 2 changed' && kind()?.classList.contains('hs-k-changed')
        && frameRef() === 'aaaaaaa';
      press('ArrowRight');
      await settle(); await settle();
      r.removedShownFromTheParent = pos() === 'change 2 / 3' && kind()?.textContent === 'slide 3 removed'
        && kind()?.classList.contains('hs-k-removed') && frameRef() === 'bbbbbbb'
        // and AT the slide it was: a new document opens where the URL says,
        // not on slide 1 waiting to be told
        && new URL(document.querySelector(`${O} iframe`).src).hash === '#/3/0';
      press('End');
      await settle(); await settle();
      r.endIsTheLastChange = pos() === 'change 3 / 3' && kind()?.textContent === 'slide 4 added' && frameRef() === 'aaaaaaa'
        && document.querySelector(`${O} .hs-btn[data-go="nextSlide"]`)?.disabled === true
        && document.querySelector(`${O} .hs-btn[data-go="last"]`)?.disabled === true;
      // a version that touched no slide says so
      press('ArrowDown');
      await settle(); await settle();
      r.noSlideChanged = pos() === 'no slide changed' && kind()?.hidden === true
        && document.querySelector(`${O} .hs-btn[data-go="prev"]`)?.disabled === true;
      press('ArrowUp');
      await settle(); await settle();
      r.backOnTheFirstStop = pos() === 'change 1 / 3' && window.__changesAsked.filter((x) => x === 'aaaaaaa').length === 1;
      // and back to every slide
      only()?.click();
      await settle(); await settle();
      r.backToAll = only()?.getAttribute('aria-checked') === 'false' && kind()?.hidden === true && /^slide 1( \/ \d+)?$/.test(pos())
        && localStorage.getItem(KEY) === '0';
      escapeUntilClosed(O);
      try { localStorage.removeItem(KEY); } catch {}
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
