// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · savefail
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'savefail') {
      // A text edit whose save fails keeps the words (PRESENTING_EDITING):
      // they stay on the slide, marked, a double-click picks the edit up
      // again, and the reload waits for them meanwhile.
      await settle();
      const deckEl = document.querySelector('.decklight');
      let reloads = 0;
      deckEl.addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
      deck.goto(1, 0); await settle();
      const h1 = document.querySelector('.decklight-stage > section.active h1');
      const dbl = (el) => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      const enter = (key = 'Enter') => h1.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      dbl(h1);
      h1.textContent = 'One, kept';
      enter();
      await wait(300);
      r.theWordsStay = h1.textContent === 'One, kept' && h1.classList.contains('dl-unsaved') && !h1.isContentEditable;
      r.itSaysSo = [...document.querySelectorAll('.decklight-toast')].some((n) => /the text not saved.*double-click to try again/.test(n.textContent));
      // …and it looks like a failure, not like a success (PRESENTING_CHROME)
      r.anErrorLooksLikeOne = [...document.querySelectorAll('.decklight-toast')].some((n) => /not saved/.test(n.textContent)
        && n.classList.contains('decklight-toast-error') && n.getAttribute('role') === 'alert');
      r.deckKeysStillWork = (() => { press('ArrowRight'); const moved = deck.state.slide === 2 || deck.state.step > 0; deck.goto(1, 0); return moved; })();
      await settle();
      window.__es.onmessage({ data: JSON.stringify({ reload: 'agent edited the deck' }) });
      await wait(500);
      r.theyHoldTheReload = reloads === 0 && /unsaved text on slide 1/.test(document.querySelector('.decklight-held')?.textContent ?? '');
      // the server back: a double-click and ⏎ save them, against the file's words
      window.__serverBack = true;
      dbl(h1);
      r.pickedUpAgain = h1.isContentEditable && h1.textContent === 'One, kept';
      enter();
      await wait(600);
      const saved = CALLS.post.filter((c) => c.u.includes('/deck/edit/element/content'));
      r.retrySaves = saved.length === 1 && saved[0].body.html === '<h1>One, kept</h1>' && !h1.classList.contains('dl-unsaved');
      r.thenTheReloadGoes = reloads === 1 && !document.querySelector('.decklight-held');
      // away again: Esc on the picked-up edit puts the file's words back
      window.__serverBack = false;
      dbl(h1);
      h1.textContent = 'junk';
      enter();
      await wait(300);
      dbl(h1);
      enter('Escape');
      await settle();
      r.escapeGivesItUp = h1.textContent === 'One, kept' && !h1.classList.contains('dl-unsaved') && !h1.isContentEditable;
      r.PASS = r.theWordsStay && r.itSaysSo && r.deckKeysStillWork && r.theyHoldTheReload && r.pickedUpAgain
        && r.retrySaves && r.thenTheReloadGoes && r.escapeGivesItUp && r.anErrorLooksLikeOne;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
