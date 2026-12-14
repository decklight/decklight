// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · themes · fonts, fontslegacy, fontswrite
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    if (HARNESS_MODE.startsWith('fonts')) {
      try { localStorage.removeItem('decklight-font:' + location.pathname); } catch {}
      if (HARNESS_MODE === 'fontslegacy') try { localStorage.setItem('decklight-font:' + location.pathname, '7'); } catch {}
      if (HARNESS_MODE === 'fonts') {
        document.head.insertAdjacentHTML('beforeend', `
          <style data-font="sample" data-font-version="1.0.0">@font-face { font-family: 'Decklight Sample'; src: url("data:font/woff2;base64,d09GMg==") format("woff2"); font-display: swap; }</style>
          <script type="application/json" data-font-meta="sample">${JSON.stringify({ name: 'sample', title: 'Decklight Sample', family: 'Decklight Sample', fallback: 'system-ui, sans-serif', stack: "'Decklight Sample', system-ui, sans-serif", role: 'body' })}<\/script>
          <script type="application/json" data-design-system-meta="acme">${JSON.stringify({ name: 'acme', title: 'Acme', templates: [], palette: [], recommendedFonts: ['humanist', 'sample@type-mkt', 'not-here'] })}<\/script>`);
      }
    }
  },
  // the options Decklight.init is given; the first test that holds wins
  options: () => (
    HARNESS_MODE === 'fonts'
      ? { font: 'sample' }
    : undefined),
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'fonts' || mode === 'fontslegacy' || mode === 'fontswrite') {
      // Fonts (SPEC FONTS): the deck's default, the picker that PREVIEWS on
      // the slide and puts back what you came with, the recommended first.
      const F = '.decklight-font-picker';
      const body = () => getComputedStyle(document.querySelector('.decklight')).getPropertyValue('--font-body');
      const rows = () => [...document.querySelectorAll(`${F} .fp-row`)];
      const selected = () => document.querySelector(`${F} .fp-row.narr-sel`)?.dataset.font;
      const openPicker = async () => {
        press('/');
        for (const ch of 'font') press(ch);
        const row = [...document.querySelectorAll('.decklight-palette .pal-row')].find((n) => /^Font…/.test(palName(n)));
        row?.click();
        await settle();
      };
      if (mode === 'fontslegacy') {
        r.legacyIndexRestored = /Rockwell/.test(body());   // index 7: slab serif
        r.PASS = r.legacyIndexRestored;
      } else if (mode === 'fonts') {
        r.deckDefault = /Decklight Sample/.test(body());
        await openPicker();
        r.opens = !!document.querySelector(F);
        r.recommendedFirst = /★ recommended by Acme/.test(document.querySelector(`${F} .fp-rec`)?.textContent ?? '')
          && rows()[0]?.dataset.font === 'humanist' && rows()[1]?.dataset.font === 'sample'   // the design system's order
          && /★/.test(rows()[0].textContent) && !rows().some((n) => n.dataset.font === 'not-here');
        r.deckFontTagged = /in the deck/.test(rows().find((n) => n.dataset.font === 'sample')?.textContent ?? '');
        r.startsOnTheCurrent = selected() === 'sample';
        r.eachInItsOwnFace = /Rockwell/.test(rows().find((n) => n.dataset.font === 'slab serif')?.querySelector('.narr-row-label').style.fontFamily ?? '');
        press('ArrowUp');   // onto humanist
        r.previews = /Seravek/.test(body()) && selected() === 'humanist';
        press('Escape');
        r.escapePutsItBack = !document.querySelector(F) && /Decklight Sample/.test(body());
        await openPicker();
        while (selected() !== 'slab serif') press('ArrowDown');
        press('Enter');
        r.enterKeeps = !document.querySelector(F) && /Rockwell/.test(body())
          && localStorage.getItem('decklight-font:' + location.pathname) === 'slab serif';
        press(']');
        r.cycleReachesTheDeckFont = /monospace/.test(body());
        press(']');
        r.cycleReachesThePackage = /Decklight Sample/.test(body());
        r.PASS = r.deckDefault && r.opens && r.recommendedFirst && r.deckFontTagged && r.startsOnTheCurrent && r.eachInItsOwnFace
          && r.previews && r.escapePutsItBack && r.enterKeeps && r.cycleReachesTheDeckFont && r.cycleReachesThePackage;
      } else {
        await settle();   // the ping: authoring
        await openPicker();
        await settle(); await settle();   // the marketplace listing
        const inter = () => rows().find((n) => n.dataset.font === 'inter');
        r.offeredListed = /○ Type/.test(inter()?.textContent ?? '') && !rows().some((n) => n.dataset.font === 'broken');
        r.saysSpaceAdds = /Space adds a marketplace font to the deck/.test(document.querySelector(`${F} .fp-foot`)?.textContent ?? '');
        while (selected() !== 'inter') press('ArrowDown');
        const face = document.querySelector('style[data-font-preview="inter"]');
        r.previewLinksItsFaces = /font-family: 'Inter'; src: url\("[^"]*\/decklight-font\/type-mkt\/inter\/Inter-400\.woff2"\)/.test(face?.textContent ?? '')
          && /'Inter'/.test(body());
        press(' ');
        await settle(); await settle();
        const sent = CALLS.post.find((c) => c.u.includes('/deck/edit/font/mark'))?.body;
        r.spaceReferencesIt = sent?.ref === 'inter@type-mkt' && sent?.used === true && sent?.quiet === true;
        r.rowSaysSo = /● Type/.test(inter()?.textContent ?? '');
        r.staysOpen = !!document.querySelector(F);
        press('Escape');
        r.PASS = r.offeredListed && r.saysSpaceAdds && r.previewLinksItsFaces && r.spaceReferencesIt && r.rowSaysSo && r.staysOpen;
      }
    }
    return true;
  },
});
