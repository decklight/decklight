// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · esckeeps
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'esckeeps') {
      // Esc never throws a draft away (PRESENTING_EDITING): the agent prompt
      // and the HTML editor keep what was typed when they close, open on it
      // again, and the reload waits for it meanwhile. A dropped file that is
      // not a picture is caught and named, never opened in the deck's place.
      await settle();
      const deckEl = document.querySelector('.decklight');
      let reloads = 0;
      deckEl.addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
      const said = (re) => [...document.querySelectorAll('.decklight-toast')].some((n) => re.test(n.textContent));
      deck.goto(1, 0); await settle();
      // ── the agent prompt ──
      press('a'); await settle();
      const ask = () => document.querySelector('.decklight-agent textarea');
      ask().value = 'make it pop';
      ask().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      r.agentCloses = !document.querySelector('.decklight-agent');
      window.__es.onmessage({ data: JSON.stringify({ reload: 'x' }) });
      await wait(500);
      r.keptAskHoldsTheReload = reloads === 0 && /your message to the agent/.test(document.querySelector('.decklight-held')?.textContent ?? '');
      press('a'); await settle();
      r.agentReopensOnIt = ask()?.value === 'make it pop';
      ask().value = '';
      await wait(500);
      r.emptiedItLetsTheReloadGo = reloads === 1;
      ask().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      // ── the HTML editor ──
      const h1 = document.querySelector('.decklight-stage > section.active h1');
      const openHtml = async () => {
        h1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
        await settle();
        [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => n.textContent === 'Edit content (HTML)')?.click();
        await wait(200);
        return document.querySelector('.decklight-editor .edit-code textarea');
      };
      let ta = await openHtml();
      ta.value = '<h1>One, half done</h1>';
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      r.htmlCloses = !document.querySelector('.decklight-editor .edit-code') && said(/HTML edit is kept/);
      ta = await openHtml();
      r.htmlReopensOnIt = ta?.value === '<h1>One, half done</h1>' && said(/unsaved HTML edit is back/);
      ta.value = '<h1>One</h1>';
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      // ── a dropped file that is not a picture ──
      const dt = new DataTransfer();
      dt.items.add(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
      const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
      h1.dispatchEvent(over);
      const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt });
      h1.dispatchEvent(drop);
      await settle();
      r.dropIsCaught = over.defaultPrevented && drop.defaultPrevented;
      r.dropSaysNotAPicture = said(/notes\.txt is not a picture/);
      r.nothingUploaded = !CALLS.post.some((c) => c.u.includes('/deck/edit/asset'));
      r.PASS = r.agentCloses && r.keptAskHoldsTheReload && r.agentReopensOnIt && r.emptiedItLetsTheReloadGo
        && r.htmlCloses && r.htmlReopensOnIt && r.dropIsCaught && r.dropSaysNotAPicture && r.nothingUploaded;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
