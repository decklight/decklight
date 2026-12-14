// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · handover · exportpptx, exportfail
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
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
  // the options Decklight.init is given; the first test that holds wins
  options: () => (
    HARNESS_MODE === 'narration' || HARNESS_MODE === 'exportpptx' || HARNESS_MODE === 'exportmodule'
      ? { narration: { files: [{ label: 'Test voice', dir: 'voices/t', ext: 'wav' }] } }
    : undefined),
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'exportpptx' || mode === 'exportfail') {
      const Q = '.decklight-palette', ROW = '.pal-row';
      await settle();                       // let /deck/ping settle: editAvailable
      press('/');
      for (const ch of 'powerpoint') press(ch);
      const rows = [...document.querySelectorAll(`${Q} ${ROW}`)].map((n) => n.textContent);
      r.rowIsThere = rows.some((t) => /Export to PowerPoint/.test(t));
      press('Enter');
      r.closesOnRun = !document.querySelector(Q);
      const said = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent);
      r.saysItStarted = said().some((t) => /exporting to PowerPoint/.test(t));
      // The server narrates each slide on the SSE channel. The row already
      // on screen is REWRITTEN from it — one row that keeps telling the
      // truth, not one toast per slide burying everything else.
      const before = said().length;
      window.__es.emit('export', { state: 'slide', kind: 'pptx', n: 3, of: 5 });
      r.saysWhereItIs = said().some((t) => /slide 3 of 5/.test(t));
      r.oneRowNotMany = said().length === before;
      await settle();
      await settle();
      r.posted = CALLS.post.some((c) => c.u.includes('/deck/edit/export'));
      r.answered = mode === 'exportfail'
        ? said().some((t) => /could not export to PowerPoint — no Chrome found/.test(t))
        : said().some((t) => /wrote deck\.pptx/.test(t) && /6\.2s/.test(t));

      // The PDFs are rows too — the same door, a different file. Searched by
      // a word that is in the alias and not in the label, which is the half
      // of a row a reader never sees and nothing else checks.
      press('/');
      for (const ch of 'handout') press(ch);
      r.pdfRowIsThere = [...document.querySelectorAll(`${Q} ${ROW}`)].map((n) => n.textContent)
        .some((t) => /Export a PDF handout/.test(t));
      press('Escape');
      // told the theme on screen (#547) — aurora, the linked one
      r.toldTheTheme = CALLS.post.find((c) => c.u.includes('/deck/edit/export'))?.body.theme === 'aurora';

      let themedOk = true;
      if (mode === 'exportpptx') {
        // The bundle is a hand-over row like the others: found by what people
        // call it, posted with the theme on screen, and the file named. This
        // deck has a recorded voice, so the row first asks what the file
        // carries of it, each answer with the size the file comes out at.
        try { localStorage.removeItem('decklight:bundle-audio'); } catch { /* fine */ }
        const card = () => document.querySelector('.decklight-choice');
        const cardRows = () => [...(card()?.querySelectorAll('.narr-row') ?? [])];
        const selected = () => cardRows().find((n) => n.classList.contains('narr-sel'))?.textContent ?? '';
        const openBundle = async () => {
          if (document.querySelector(Q)) press('Escape');
          press('/');
          for (const ch of 'standalone') press(ch);
          press('Enter');
          await settle();
          await settle();
        };
        const lastPost = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/export')).at(-1)?.body ?? {};
        if (document.querySelector(Q)) press('Escape');
        press('/');
        for (const ch of 'standalone') press(ch);
        r.bundleRowIsThere = [...document.querySelectorAll(`${Q} ${ROW}`)].filter((n) => /Bundle into one file/.test(n.textContent)).length === 1;
        press('Escape');
        await openBundle();
        r.estimatedInTheThemeOnScreen = CALLS.get.some((u) => u.includes('/deck/edit/export/estimate?kind=bundle&theme=aurora'));
        r.cardAsks = /and the narration audio\?/.test(card()?.textContent ?? '')
          && /12 recorded files, 10:00 of voice, 38\.1 MB in voices\/t\/ \(12\)/.test(card()?.textContent ?? '');
        const texts = cardRows().map((n) => n.textContent);
        r.eachWithItsSize = texts.length === 4
          && /Leave it beside the deck.*781 KB/.test(texts[0]) && /As recorded.*51\.3 MB/.test(texts[1])
          && /AAC, mono 32 kbps.*≈ 3\.8 MB/.test(texts[2]) && /Opus, mono 24 kbps.*needs ffmpeg with libopus/.test(texts[3]);
        r.opusShownBlocked = cardRows()[3]?.classList.contains('narr-blocked');
        r.startsOnAac = /AAC/.test(selected());
        r.nothingPostedYet = lastPost().kind !== 'bundle';
        press('ArrowDown');                       // past the blocked Opus, round to the top
        r.skipsTheBlockedRow = /Leave it beside/.test(selected());
        press('ArrowDown');
        press('Enter');
        // read BEFORE yielding: the stand-in server's answer rewrites the row
        r.saysWhatItCarries = said().some((t) => /exporting to one file, with the narration audio/.test(t));
        await settle();
        await settle();
        const original = lastPost();
        r.postsTheChoice = original.kind === 'bundle' && original.audio === 'original' && original.theme === 'aurora';
        r.bundleSaysWhereTheFileIs = said().some((t) => /wrote deck-standalone\.html/.test(t));
        await openBundle();
        r.remembersTheChoice = /As recorded/.test(selected());
        press('Escape');
        r.escPostsNothing = !card() && lastPost() === original;
        await openBundle();
        press('ArrowUp');
        press('Enter');
        await settle();
        await settle();
        r.leavingItBesidePostsNoAudio = lastPost().kind === 'bundle' && !('audio' in lastPost());
        themedOk = r.bundleRowIsThere && r.estimatedInTheThemeOnScreen && r.cardAsks && r.eachWithItsSize
          && r.opusShownBlocked && r.startsOnAac && r.nothingPostedYet && r.skipsTheBlockedRow
          && r.saysWhatItCarries && r.postsTheChoice && r.bundleSaysWhereTheFileIs && r.remembersTheChoice
          && r.escPostsNothing && r.leavingItBesidePostsNoAudio;
      }
      if (mode === 'exportfail') {
        // no recorded voice, no audio to carry: the row bundles straight
        // away, with no estimate to wait on and no card to answer
        if (document.querySelector(Q)) press('Escape');
        press('/');
        for (const ch of 'standalone') press(ch);
        press('Enter');
        await settle();
        await settle();
        r.noAudioRowWithoutAVoice = !document.querySelector('.decklight-choice')
          && !CALLS.get.some((u) => u.includes('/deck/edit/export/estimate'))
          && CALLS.post.filter((c) => c.u.includes('/deck/edit/export')).at(-1)?.body?.kind === 'bundle';
        themedOk = r.noAudioRowWithoutAVoice;
      }
      if (mode === 'exportpptx') {
        // A theme that lives only in this browser — a roll nobody saved — has
        // no name a fresh render would know, so it goes as its TOKENS, in the
        // `?gen=` form the picker's previews already load: the file comes out
        // in the theme on screen, not in the deck's own.
        if (document.querySelector(Q)) press('Escape');  // the first Esc above cleared the query
        press('t', { ctrlKey: true });   // ⌃T rolls a generated theme
        await settle();
        const posts = CALLS.post.filter((c) => c.u.includes('/deck/edit/export')).length;
        press('/');
        for (const ch of 'powerpoint') press(ch);
        press('Enter');
        await settle();
        await settle();
        const second = CALLS.post.filter((c) => c.u.includes('/deck/edit/export'));
        const body = second.at(-1)?.body ?? {};
        let rolled = null;
        try { rolled = JSON.parse(decodeURIComponent(escape(atob(body.gen.replace(/-/g, '+').replace(/_/g, '/'))))); } catch { /* reported below */ }
        r.localThemeSentAsTokens = second.length === posts + 1 && !('theme' in body)
          && /^gen-/.test(rolled?.name ?? '') && typeof rolled?.tokens?.['--bg'] === 'string';
        themedOk = themedOk && r.toldTheTheme && r.localThemeSentAsTokens;
      }

      r.PASS = r.rowIsThere && r.closesOnRun && r.saysItStarted && r.saysWhereItIs
        && r.oneRowNotMany && r.posted && r.answered && r.pdfRowIsThere && themedOk;
    }
    return true;
  },
});
