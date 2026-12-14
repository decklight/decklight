// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · marketplaces
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'marketplaces') {
      // SPEC MARKETPLACES_SCREEN. The empty Design systems… offers the add
      // view, ./northwind is said before it is read, a second ⏎ registers
      // it and the list comes back with it, the theme and font pickers
      // asking again. Then the screen itself: every marketplace from the
      // cache, C asks which are behind, ⏎ updates one and opens what's new,
      // W reopens it, A adds — and the palette's old Add a marketplace… row
      // is gone, folded in here
      const Q = '.decklight-palette', ROW = '.pal-row', A = '.decklight-marketplaces';
      const said = () => [...document.querySelectorAll('.decklight-toast')].map((e) => e.textContent).join(' | ');
      const asked = (route) => CALLS.get.filter((u) => u.includes(route)).length;
      const posted = (route) => CALLS.post.filter((c) => c.u.includes(route));
      const paletteRun = async (text) => {
        press('/'); await settle();
        for (const ch of text) press(ch);
        await settle();
        const rows = [...document.querySelectorAll(`${Q} ${ROW}`)];
        const hit = rows.find((n) => palName(n) === text.replace(/^./, (c) => c.toUpperCase()) || palName(n).toLowerCase().startsWith(text));
        for (let i = 0; hit && i < rows.indexOf(hit); i++) press('ArrowDown');
        press('Enter');
        await settle(); await settle();
        return !!hit;
      };
      const typeSpec = async (v) => {
        const box = document.querySelector(`${A} .mk-spec`);
        box.value = v;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await settle(); await settle();
      };
      const row = (name) => [...document.querySelectorAll(`${A} .mk-row`)].find((n) => n.querySelector('.mk-name')?.textContent === name);
      await settle(); await settle();
      // the pickers' first look, before anything is registered
      press('t'); await settle(); await settle(); press('Escape'); await settle();
      await paletteRun('font…'); press('Escape'); await settle();
      const themesBefore = asked('/deck/edit/theme/browse'), fontsBefore = asked('/deck/edit/font/browse');
      // one row in the palette, write mode: Marketplaces…, and no Add a marketplace… beside it
      press('/'); await settle();
      for (const ch of 'marketplace') press(ch);
      await settle();
      const palRows = [...document.querySelectorAll(`${Q} ${ROW}`)].map(palName);
      r.paletteRow = palRows.some((t) => t.startsWith('Marketplaces…'));
      r.addRowRetired = !palRows.some((t) => /Add a marketplace/.test(t));
      press('Escape'); press('Escape'); await settle();

      // ── the add view, from the empty Design systems… ───────────────────
      r.dsOpened = await paletteRun('design systems');
      const ds = document.querySelector('.decklight-design-systems');
      r.emptySaid = /No registered marketplace offers a design system/.test(ds?.textContent ?? '');
      r.emptyOffersRow = /Add a marketplace…/.test(ds?.querySelector('.ds-add')?.textContent ?? '')
        && ds?.querySelector('.ds-add')?.classList.contains('narr-sel');
      press('Enter');
      await settle(); await settle();
      r.adderOpens = !!document.querySelector(`${A} .mk-spec`) && !document.querySelector('.decklight-design-systems');
      r.fieldHasFocus = document.activeElement === document.querySelector(`${A} .mk-spec`);
      // one example of each form under the field, a branch among them; a click fills the field
      const examples = () => [...document.querySelectorAll(`${A} .mk-example`)];
      const branchEx = examples().find((n) => /branch/.test(n.querySelector('.mk-form')?.textContent ?? ''))?.querySelector('code');
      r.examplesShown = examples().length === 4 && examples().some((n) => /decklight\/decklight-plugins-official/.test(n.textContent))
        && branchEx?.textContent === 'acme/themes --branch v2.1.0';
      branchEx?.click();
      await settle();
      r.exampleFills = document.querySelector(`${A} .mk-spec`)?.value === 'acme/themes --branch v2.1.0';
      // ⏎ sends the source and the ref apart, as the command reads them, and the plan names the ref
      await typeSpec('acme/themes --branch v2.1.0');
      const withRef = posted('/deck/edit/marketplace/add').pop()?.body;
      r.branchSent = withRef?.spec === 'acme/themes' && withRef?.ref === 'v2.1.0' && withRef?.confirm !== true;
      r.branchSaid = /at v2\.1\.0 with your git credentials/.test(document.querySelector(`${A} .mk-does`)?.textContent ?? '');
      r.noExamplesOnConfirm = examples().length === 0;
      press('Escape'); await settle();   // back to the field, nothing cloned
      r.backToAsk = !!document.querySelector(`${A} .mk-spec`) && !window.__mkRegistered;
      // a path that is not a marketplace: a sentence, in the card, nothing run
      await typeSpec('./plain');
      r.refusalSaid = /has no \.decklight\/marketplace\.json — is it a marketplace\?/.test(document.querySelector(`${A} .mk-error`)?.textContent ?? '');
      // the first ⏎ says what it is about to do, and does nothing
      await typeSpec('./northwind');
      const first = posted('/deck/edit/marketplace/add').pop()?.body;
      r.firstAsksOnly = first?.spec === './northwind' && first?.confirm !== true;
      r.saysBefore = /^Register \/talks\/northwind — read in place, nothing is fetched$/.test(document.querySelector(`${A} .mk-does`)?.textContent ?? '')
        && /⏎ register it · Esc back/.test(document.querySelector(`${A} .rec-hint`)?.textContent ?? '');
      r.notYet = !window.__mkRegistered;
      // the second ⏎ registers it
      press('Enter');
      await settle(); await settle(); await settle();
      const second = posted('/deck/edit/marketplace/add').pop()?.body;
      r.secondConfirms = second?.spec === '/talks/northwind' && second?.confirm === true;
      r.toastCounts = /registered northwind — 1 design system, 1 theme, 1 font/.test(said());
      r.adderClosed = !document.querySelector(A);
      // …and Design systems… is back, listing it, with no reload
      const back = document.querySelector('.decklight-design-systems');
      r.listedNow = /○\s*northwind@northwind/.test(back?.querySelector('.ds-row')?.textContent ?? '');
      press('Escape'); await settle();
      press('t'); await settle(); await settle();
      r.themesAskAgain = asked('/deck/edit/theme/browse') === themesBefore + 1
        // its pack is in the picker, under the catalog's title
        && [...document.querySelectorAll('.decklight-theme-picker .tp-row')].some((n) => /Northwind/.test(n.textContent));
      press('Escape'); await settle();
      await paletteRun('font…');
      r.fontsAskAgain = asked('/deck/edit/font/browse') === fontsBefore + 1;
      press('Escape'); await settle();

      // ── the screen: every marketplace, from the cache ─────────────────
      r.screenOpened = await paletteRun('marketplaces');
      await settle();
      r.everyOneListed = ['acme', 'decklight', 'northwind'].every((n) => !!row(n)) && !!document.querySelector(`${A} .mk-add`);
      r.listAsksNothing = posted('/deck/edit/marketplace/check').length === 0
        && /not checked.*C asks its source/.test(row('acme')?.textContent ?? '')
        && /C asks each source whether it has moved — nothing is fetched/.test(document.querySelector(`${A} .mk-summary`)?.textContent ?? '');
      r.unfetchedSaid = /not fetched yet/.test(row('decklight')?.textContent ?? '') && /first-party/.test(row('decklight')?.textContent ?? '');
      r.offersSaid = /offers 2 themes/.test(row('acme')?.textContent ?? '') && /acme\/decklight-themes\s+@aaaaaaa/.test(row('acme')?.querySelector('.mk-src')?.textContent ?? '');
      // C: which are out of date
      press('c'); await settle(); await settle();
      r.checkAsked = posted('/deck/edit/marketplace/check').length === 1;
      r.behindSaid = /update available @aaaaaaa → @bbbbbbb/.test(row('acme')?.textContent ?? '') && row('acme')?.classList.contains('mk-behind');
      r.summarySaysOutOfDate = /checked just now: 2 of 3 out of date/.test(document.querySelector(`${A} .mk-summary`)?.textContent ?? '');
      r.selectedSaysEnter = /⏎ updates it — a clone with your git credentials/.test(row('acme')?.querySelector('.mk-act')?.textContent ?? '')
        && row('acme')?.classList.contains('narr-sel');
      // ⏎ updates the selected one and opens what's new
      press('Enter'); await settle(); await settle(); await settle();
      r.updatePosted = posted('/deck/edit/marketplace/update').pop()?.body?.name === 'acme';
      const news = document.querySelector(A)?.textContent ?? '';
      r.newsOpened = /what's new in acme/.test(news)
        && /\+\s*frost@acme\s*0\.1\.0/.test(news) && /↑\s*nord@acme\s*1\.0\.0 → 1\.1\.0/.test(news) && /−\s*old@acme/.test(news);
      r.newerInstallsSaid = /newer than what you installed/.test(news) && /decklight theme add nord@acme <deck>/.test(news);
      r.updateToast = /updated acme — 1 new, 1 gone, 1 new version/.test(said());
      // Esc is back to the list, acme now up to date; W reads its news again
      press('Escape'); await settle(); await settle();
      r.backToList = !!row('acme') && /up to date/.test(row('acme')?.textContent ?? '') && row('acme')?.classList.contains('mk-current');
      press('w'); await settle();
      r.wReopens = /what's new in acme/.test(document.querySelector(A)?.textContent ?? '');
      press('Escape'); await settle();
      // A is the add view, and Esc from it is the list again, not out
      press('a'); await settle(); await settle();
      r.aAdds = !!document.querySelector(`${A} .mk-spec`);
      press('Escape'); await settle();
      document.querySelector(`${A} .mk-spec`)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      r.addEscIsList = !!row('acme') && !document.querySelector(`${A} .mk-spec`);
      press('Escape'); await settle();
      r.closed = !document.querySelector(A);
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
