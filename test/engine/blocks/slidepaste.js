// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · slidepaste
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'slidepaste') {
      // PRESENTING_EDITING, copy and paste a slide: ⌘C on the overview's
      // chosen cell puts the slide as the file has it (with its notes) on
      // the clipboard; ⌘V pastes one after the chosen cell, in place, one
      // write; Slide ▸ has Copy slide and Paste slide; the toast says its
      // recorded narration stays behind
      const clip = (type, dt = new DataTransfer()) => { const e = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: dt }); document.body.dispatchEvent(e); return { dt, prevented: e.defaultPrevented }; };
      const posts = () => CALLS.post.filter((c) => /\/deck\/edit\/slide$/.test(new URL(c.u, location.href).pathname)).map((c) => c.body);
      const toasts = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent).join(' | ');
      const until = async (f, n = 40) => { for (let i = 0; i < n && !f(); i++) await settle(); return f(); };
      let reloads = 0;
      document.querySelector('.decklight').addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      await settle(); await settle();
      deck.goto(1, 0); await settle();
      const total0 = deck.state.totalSlides;
      press('o'); await settle();
      press('ArrowRight'); await settle();   // slide 2 chosen
      r.readOnChoosing = await until(() => RT.clipboard.slideReady(2));
      const c1 = clip('copy');
      const html = c1.dt.getData('text/html');
      r.copiesTheFilesSlide = c1.prevented && html === '<!--decklight:slide--><section data-layout="centered"><h2>Slide 2 as filed</h2><aside class="notes"><p>Its notes.</p></aside></section>';
      r.plainTextIsItsWords = c1.dt.getData('text/plain') === 'Slide 2 as filed';
      const pd = new DataTransfer(); pd.setData('text/html', html);
      clip('paste', pd);
      await settle(); await settle(); await settle();
      const p = posts().pop();
      r.pastedAfterTheChosenCell = p?.op === 'paste' && p?.slide === 2 && p?.section === html.replace('<!--decklight:slide-->', '') && p?.quiet === true;
      r.placedInPlace = deck.state.totalSlides === total0 + 1 && /Slide 2 as filed/.test(document.querySelectorAll('.decklight-stage > section')[2]?.textContent ?? '') && reloads === 0;
      r.saysTheNarrationStays = /recorded narration stays with the deck it came from/.test(toasts());
      if (document.querySelector('.decklight-overview')) press('Escape');
      await settle();
      // Slide ▸ has Copy slide and Paste slide, the source read as it opens
      document.querySelector('.decklight-editbar .eb-slide')?.click();
      await settle();
      const rows = [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].map((n) => n.firstChild?.textContent ?? n.textContent);
      r.slideMenuRows = rows.includes('Copy slide') && rows.includes('Paste slide');
      r.menuReadsTheSlide = await until(() => RT.clipboard.slideReady(deck.state.slide));
      press('Escape');
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
