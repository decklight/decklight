// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · themes · browse, nobrowse
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.

const FAKE_BROWSE = {
  ok: true,
  cacheOnly: true,
  stale: ['decklight'],
  themes: [
    { name: 'nord-deep', marketplace: 'nord-pack', qualified: 'nord-deep@nord-pack', title: 'Nord Pack', description: 'deep blues', marked: false },
    { name: 'broken', marketplace: 'nord-pack', qualified: 'broken@nord-pack', title: 'Nord Pack', marked: false },
    { name: 'dusk', marketplace: 'nord-pack', qualified: 'dusk@nord-pack', title: 'Nord Pack', marked: true },
  ],
};
engineMode({
  // before the runtime loads: what the page's <head> carries for this deck
  head() {
    // Marketplace themes in the overlay (MARKETPLACE.md THEME_BROWSE#UI) need
    // an edit server to exist at all, so `browse` stands one up in
    // miniature — enough of /deck/ping, /deck/edit/theme/browse and /deck/edit/theme/mark
    // to drive them. `nobrowse` is the same deck with NO server, which is where
    // they must be absent.
    // …and a theme the deck already MARKS, linked by the server the way
    // linkAddedThemes writes it, so unmarking and re-marking one is covered
    if (HARNESS_MODE === 'browse') {
      document.head.insertAdjacentHTML('beforeend',
        '<link rel="stylesheet" href="data:text/css,.decklight%7B--bg:%23102030%7D" data-theme="dusk" data-theme-added'
        + ' data-theme-marketplace="nord-pack" data-theme-source="Nord Pack" media="not all">');
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'browse' || mode === 'nobrowse') {
      // Marketplace themes in the overlay (MARKETPLACE.md THEME_BROWSE#UI).
      // Both modes run the same deck; the only difference is whether an
      // edit server answered the ping.
      const P = '.decklight-theme-picker', ROW = '.tp-row';
      const rows = () => [...document.querySelectorAll(`${P} ${ROW}`)];
      const find = (re) => rows().find((x) => re.test(x.textContent));
      const note = () => document.querySelector(`${P} .tp-none`)?.textContent ?? '';
      const caption = () => document.querySelector(`${P} .tp-caption`)?.textContent ?? '';
      await settle();                       // let /deck/ping settle either way

      // the palette's contextual route to the same list
      const palRow = () => [...document.querySelectorAll('.decklight-palette .pal-row')]
        .find((x) => /Marketplace themes/.test(x.textContent));
      press('/');
      r.paletteRow = !!palRow();

      if (mode === 'nobrowse') {
        // ENGINES#WIZARD rides the same absence: no edit server means no
        // Configure row — a credential prompt with nowhere to post is a
        // phishing form with a deck around it…
        r.noConfigureRow = ![...document.querySelectorAll('.decklight-palette .pal-row')]
          .some((x) => /Configure/.test(x.textContent));
        escapeUntilClosed('.decklight-palette');
        // …and the programmatic door refuses before building a single input
        await deck.wizard('elevenlabs');
        r.wizardRefusesWithoutServer = !document.querySelector('.decklight-editor');
        press('t');
        await settle();
        r.pickerOpens = rows().length > 0;
        // ABSENT: a presented deck lists what it marks and nothing else, and
        // never reaches for a catalog to find out what else there is.
        r.noMarketplacePack = !find(/Nord Pack/);
        r.neverAskedForCatalogs = !CALLS.get.some((u) => u.includes('/deck/edit/theme/browse'));
        find(/all themes/)?.click();
        r.absentInAll = !find(/nord-deep/);
        r.stillHasThemes = rows().length > 2;
        r.PASS = r.pickerOpens && !r.paletteRow && r.noMarketplacePack && r.neverAskedForCatalogs
          && r.absentInAll && r.stillHasThemes && r.noConfigureRow && r.wizardRefusesWithoutServer;
        sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
        return;
      }

      // The palette row lands in the picker, where the marketplaces are packs.
      palRow().click();
      await settle();
      r.paletteRouteOpensThePicker = !!document.querySelector(P);
      // the marketplace is a pack like any other, under its catalog's title
      const pack = find(/▸ Nord Pack/);
      r.marketplaceIsAPack = !!pack && pack.querySelector('.tp-tag')?.textContent === '3';
      // offline honesty: a list short of a marketplace must never hide one
      // that could not be read, and listing itself never went to the network
      r.namesUnfetchedCatalogs = /not listed: decklight/.test(note());
      r.listingWasAGet = CALLS.get.some((u) => u.includes('/deck/edit/theme/browse'))
        && !CALLS.post.some((c) => c.u.includes('/deck/edit/theme/browse'));

      pack.click();
      const nord = find(/nord-deep/);
      r.listsMarketplaceThemes = !!nord && !!find(/broken/);
      r.saysUnmarked = nord?.classList.contains('tp-unmarked') && /○/.test(nord.querySelector('.tp-tag')?.textContent ?? '');
      nord.dispatchEvent(new MouseEvent('mouseenter'));
      r.captionDescribes = /deep blues/.test(caption()) && /Space marks/.test(caption());

      // a theme the command line would refuse is refused here, and the picker
      // stays up saying why rather than closing on a failure
      find(/broken/).dispatchEvent(new MouseEvent('mouseenter'));
      press(' ');
      await settle();
      r.refusalKeepsPickerOpen = !!document.querySelector(P);
      r.refusalNamesProblems = /--fg is not defined/.test(caption());

      // marking goes out as a qualified ref — the server writes the deck
      find(/nord-deep/).dispatchEvent(new MouseEvent('mouseenter'));
      press(' ');
      await settle();
      const marks = CALLS.post.filter((c) => c.u.includes('/deck/edit/theme/mark'));
      r.marksByQualifiedRef = marks.length === 2 && marks[1].body.ref === 'nord-deep@nord-pack'
        && marks[1].body.marked === true;
      // …and QUIETLY: the author is still choosing, so the server must not
      // reload the page under the open picker — the row turns ● in place,
      // and the selection stays on it
      r.marksQuietly = marks[1]?.body.quiet === true;
      r.markKeepsPickerOpen = !!document.querySelector(P);
      const nordNow = find(/nord-deep/);
      r.rowTurnsMarked = !!nordNow && nordNow.classList.contains('tp-marked')
        && /●/.test(nordNow.querySelector('.tp-tag')?.textContent ?? '');
      r.selectionStays = nordNow?.classList.contains('tp-selected') === true;
      r.captionSaysMarked = /marked — part of the bundle/.test(caption());

      // A theme the deck marked when the page loaded — linked by the server —
      // unmarked with Space and then marked again with Space: both presses
      // are real marks, never "carried inside the deck", which is only ever
      // said of a <style> block an older `theme add` pasted in.
      find(/^dusk/).dispatchEvent(new MouseEvent('mouseenter'));
      press(' ');
      await settle();
      const duskRow = () => find(/^dusk/);
      r.unmarksALinkedTheme = CALLS.post.filter((c) => c.u.includes('/deck/edit/theme/mark')).at(-1)?.body.marked === false
        && duskRow()?.classList.contains('tp-unmarked');
      duskRow().dispatchEvent(new MouseEvent('mouseenter'));
      press(' ');
      await settle();
      const last = CALLS.post.filter((c) => c.u.includes('/deck/edit/theme/mark')).at(-1)?.body;
      r.marksItAgain = last?.ref === 'dusk@nord-pack' && last?.marked === true && duskRow()?.classList.contains('tp-marked');
      r.neverSaysCarried = ![...document.querySelectorAll('.decklight-toast')]
        .some((t) => /carried inside the deck/.test(t.textContent));

      // A theme decklight SHIPS is marked the same way — by its bare name —
      // so a bundle carries it beside the one the file opens on.
      for (const ch of 'ember') press(ch);
      find(/^ember/)?.dispatchEvent(new MouseEvent('mouseenter'));
      r.shippedCaptionSaysSpace = /Space marks it to include it in the bundle/.test(caption());
      press(' ');
      await settle();
      const shippedMark = CALLS.post.filter((c) => c.u.includes('/deck/edit/theme/mark')).at(-1)?.body;
      r.marksAShippedTheme = shippedMark?.ref === 'ember' && shippedMark?.marked === true && shippedMark?.quiet === true;
      r.shippedRowSaysMarked = /●/.test(find(/^ember/)?.querySelector('.tp-tag')?.textContent ?? '')
        && /marked — part of the bundle/.test(caption());
      for (let n = 0; n < 5; n++) press('Backspace');
      find(/nord-deep/).dispatchEvent(new MouseEvent('mouseenter'));

      // and an unmarked theme can still be LOOKED AT: applied, it is linked
      // from the same relative path a marked one is served at
      find(/nord-deep/).click();
      const onDemand = document.querySelector('link[data-theme="nord-deep"][data-theme-added]');
      r.appliesUnmarked = !!onDemand && onDemand.media === 'all'
        && /decklight-theme\/nord-pack\/nord-deep\.css$/.test(onDemand.href);
      r.closesOnApply = !document.querySelector(P);
      // a MARKED marketplace theme is the deck's to pick: applying it wrote the deck's theme, quiet, from this page
      r.markedPickWritesTheDeck = CALLS.post.some((c) => /\/deck\/edit\/theme$/.test(c.u) && c.body?.theme === 'nord-deep' && c.body?.quiet === true && typeof c.body?.from === 'string');
      // …and applied, it is still ONE theme: linked on the page and offered
      // by its marketplace is one name, not two rows — and the preview of it
      // is still told where it lives, since the preview's page never had it
      press('t');
      await settle();
      find(/▸ Nord Pack/)?.click();
      r.listedOnceAfterApply = rows().filter((x) => /^nord-deep/.test(x.textContent)).length === 1;
      r.previewToldWhere = /[?&]from=nord-pack/.test(document.querySelector(`${P} iframe`)?.getAttribute('src') ?? '');
      escapeUntilClosed(P);
      // nothing in the player fetched a stylesheet itself
      r.playerNeverFetchedCss = !CALLS.get.some((u) => /\.css/.test(u));

      r.PASS = r.markedPickWritesTheDeck && r.paletteRow && r.paletteRouteOpensThePicker && r.marketplaceIsAPack
        && r.namesUnfetchedCatalogs && r.listingWasAGet && r.listsMarketplaceThemes && r.saysUnmarked
        && r.captionDescribes && r.refusalKeepsPickerOpen && r.refusalNamesProblems
        && r.marksByQualifiedRef && r.marksQuietly && r.markKeepsPickerOpen
        && r.rowTurnsMarked && r.selectionStays && r.captionSaysMarked
        && r.unmarksALinkedTheme && r.marksItAgain && r.neverSaysCarried
        && r.shippedCaptionSaysSpace && r.marksAShippedTheme && r.shippedRowSaysMarked && r.appliesUnmarked && r.closesOnApply
        && r.listedOnceAfterApply && r.previewToldWhere
        && r.playerNeverFetchedCss;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
