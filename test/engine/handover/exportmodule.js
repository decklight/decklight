// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · handover · exportmodule
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before the runtime loads: what the page's <head> carries for this deck
  head() {
    // The two shapes an added theme reaches a page in. A theme the deck MARKS
    // is linked by the server — inert, under its marketplace — and an older
    // `theme add` pasted a block into the deck, which still has to work. The
    // deck is put in LINK mode alongside them because that is the combination
    // that could go wrong — a deck whose themes come from a <link> must not
    // lose them the moment it gains an added one.
    // The exports are told the theme on screen (#547), so they run on a deck
    // that HAS one — linked, the way a data-only deck is served.
    if (HARNESS_MODE === 'exportvideo' || HARNESS_MODE === 'exportpptx' || HARNESS_MODE === 'exportmodule' || HARNESS_MODE === 'restore' || HARNESS_MODE === 'dslook'
        || HARNESS_MODE === 'historydetails' || HARNESS_MODE === 'decktheme') {
      document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" href="../themes/aurora.css">');
    }
  },
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    if (HARNESS_MODE.startsWith('chapters') || HARNESS_MODE === 'enhance' || HARNESS_MODE === 'exportmodule') {
      const secs = document.querySelectorAll('.decklight > section');
      secs[1].setAttribute('data-module', 'Foundations');
      secs[3].setAttribute('data-module', 'Operations');
    }
  },
  // the options Decklight.init is given; the first test that holds wins
  options: () => (
    HARNESS_MODE === 'narration' || HARNESS_MODE === 'exportpptx' || HARNESS_MODE === 'exportmodule'
      ? { narration: { files: [{ label: 'Test voice', dir: 'voices/t', ext: 'wav' }] } }
    : undefined),
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // One chapter of the deck (#840), what `decklight bundle --module` does,
    // from the bundle card: it lists the chapters with their slide counts
    // after the whole deck, opens on the chapter of the slide on screen (and
    // on the whole deck before the first one), sends the chapter's NUMBER,
    // sizes the audio card for that chapter, and says what the CLI says.
    if (mode === 'exportmodule') {
      const Q = '.decklight-palette';
      await settle();                       // let /deck/ping settle: editAvailable
      try { localStorage.setItem('decklight:bundle-audio', 'none'); } catch { /* fine */ }
      const card = () => document.querySelector('.decklight-choice');
      const cardRows = () => [...(card()?.querySelectorAll('.narr-row') ?? [])].map((n) => n.textContent);
      const selected = () => card()?.querySelector('.narr-row.narr-sel')?.textContent ?? '';
      const said = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent);
      const lastPost = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/export')).at(-1)?.body ?? {};
      const openBundle = async () => {
        if (document.querySelector(Q)) press('Escape');
        press('/');
        for (const ch of 'standalone') press(ch);
        press('Enter');
        await settle();
      };
      const total = deck.state.totalSlides;
      deck.goto(5, 0);
      await settle();
      await openBundle();
      r.asksWhatGoesIn = /the whole deck, or one module\?/.test(card()?.textContent ?? '');
      const rows = cardRows();
      // this deck is four slides: a title, two of Foundations, one of Operations
      r.listsTheChapters = total === 4 && rows.length === 3
        && rows[0] === 'Whole deckslides 1–44 slides'
        && rows[1] === 'Foundationsmodule 1 · slides 2–32 slides'
        && rows[2] === 'Operationsmodule 2 · slide 41 slide';
      r.opensOnTheChapterOnScreen = /^Operations/.test(selected());
      r.nothingAskedYet = !CALLS.get.some((u) => u.includes('/deck/edit/export/estimate'));
      press('Enter');
      await settle();
      await settle();
      r.sizesTheChapter = CALLS.get.some((u) => u.includes('/deck/edit/export/estimate?kind=bundle&theme=aurora&module=2'));
      r.audioCardNamesIt = /^bundle module 2 into one file — and the narration audio\?/.test(card()?.textContent ?? '');
      press('Enter');                       // leave it beside the deck, as last time
      r.saysWhatItBundles = said().some((t) => /exporting module 2 to one file/.test(t));
      await settle();
      await settle();
      r.postsTheNumber = lastPost().kind === 'bundle' && lastPost().module === 2 && !('audio' in lastPost());
      const done = said().find((t) => /wrote deck-operations\.html/.test(t)) ?? '';
      r.saysWhatTheCliSays = /module 2 of 2: Operations — slides 4–4 of the deck, 1–1 in the bundle/.test(done)
        && /narration audio: 1 file\(s\) stay beside the deck.*--audio/.test(done)
        && !/voice manifest/.test(done);

      // before the first chapter: the whole deck, and no module sent
      deck.goto(1, 0);
      await settle();
      await openBundle();
      r.wholeDeckBeforeTheFirst = /^Whole deck/.test(selected());
      press('Enter');
      await settle();
      await settle();
      press('Enter');
      await settle();
      await settle();
      r.wholeDeckSendsNoModule = lastPost().kind === 'bundle' && !('module' in lastPost());

      // a chapter the server will not bundle: its sentence on the card's row
      window.__refuseModule = true;
      deck.goto(2, 0);
      await settle();
      await openBundle();
      r.opensOnTheFirstChapter = /^Foundations/.test(selected());
      press('Enter');
      await settle();
      await settle();
      press('Enter');
      await settle();
      await settle();
      r.saysTheRefusal = said().some((t) => /could not export to one file — --module: no chapter "1" in this deck/.test(t));
      window.__refuseModule = false;
      r.PASS = r.asksWhatGoesIn && r.listsTheChapters && r.opensOnTheChapterOnScreen && r.nothingAskedYet
        && r.sizesTheChapter && r.audioCardNamesIt && r.saysWhatItBundles && r.postsTheNumber && r.saysWhatTheCliSays
        && r.wholeDeckBeforeTheFirst && r.wholeDeckSendsNoModule && r.opensOnTheFirstChapter && r.saysTheRefusal;
    }
    return true;
  },
});
