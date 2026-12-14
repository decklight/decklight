// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · heldreload
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'heldreload') {
      // A reload waits for what is typed (drafts.js, PRESENTING_EDITING):
      // the file changing under a half-typed note, HTML edit or ask holds
      // it, a bar says what for, and it goes the moment that is saved.
      await settle();
      try { localStorage.setItem('decklight-notes-quiet', '0'); } catch { /* fine */ }
      const deckEl = document.querySelector('.decklight');
      let reloads = 0;
      deckEl.addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const fileChanged = () => window.__es.onmessage({ data: JSON.stringify({ reload: 'agent edited the deck' }) });
      const bar = () => document.querySelector('.decklight-held');
      const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
      fileChanged();
      r.nothingTypedReloadsAtOnce = reloads === 1 && !bar();
      deck.goto(2, 0); await settle();
      press('s'); await settle();
      const box = () => document.querySelector('.decklight-editor textarea.edit-notes');
      box().focus();
      box().value = 'Half a sentence';
      box().dispatchEvent(new Event('input', { bubbles: true }));
      fileChanged();
      await wait(900);
      r.typedNotesHoldTheReload = reloads === 1 && !!bar() && /notes on slide 2/.test(bar().textContent) && box().value === 'Half a sentence';
      // saved (⌘⏎), the draft is the file's: the reload goes by itself
      box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
      await wait(700);
      r.savedItReloads = reloads === 2 && !bar();
      // Reload now: the author would rather have the new deck
      box().value = 'Another half';
      box().dispatchEvent(new Event('input', { bubbles: true }));
      fileChanged();
      await settle();
      bar()?.querySelector('.held-now')?.click();
      r.reloadNowReloads = reloads === 3 && !bar();
      box().value = '';   // nothing left to hold the rest
      box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
      await wait(200);
      press('Escape'); await settle();
      // the HTML editor holds its draft too, and its own save lets the reload by
      deck.goto(1, 0); await settle();
      const h1 = document.querySelector('.decklight-stage > section.active h1');
      h1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
      await settle();
      [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => n.textContent === 'Edit content (HTML)')?.click();
      await wait(200);
      const ta = document.querySelector('.decklight-editor .edit-code textarea');
      r.htmlEditorOpens = !!ta && ta.value === '<h1>One</h1>';
      if (ta) {
        fileChanged();
        r.untouchedHtmlDoesNotHold = reloads === 4;
        ta.value = '<h1>One, half</h1>';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        fileChanged();
        await wait(500);
        r.typedHtmlHolds = reloads === 4 && /HTML of element 0 on slide 1/.test(bar()?.textContent ?? '');
        ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
        await wait(600);
        r.savedHtmlLetsItGo = reloads === 5 && !bar();
      }
      // the server gone: a sign, after a moment's grace, and gone again on reconnecting
      window.__es.onerror?.();
      await wait(300);
      r.aBlipIsNotASign = !document.querySelector('.decklight-offline');
      await wait(1500);
      r.disconnectedIsSaid = /disconnected/.test(document.querySelector('.decklight-offline')?.textContent ?? '');
      window.__es.onopen?.();
      await settle();
      r.reconnectedClearsIt = !document.querySelector('.decklight-offline')
        && [...document.querySelectorAll('.decklight-toast')].some((n) => /reconnected/.test(n.textContent));
      r.PASS = r.nothingTypedReloadsAtOnce && r.typedNotesHoldTheReload && r.savedItReloads && r.reloadNowReloads
        && r.htmlEditorOpens && r.untouchedHtmlDoesNotHold && r.typedHtmlHolds && r.savedHtmlLetsItGo
        && r.aBlipIsNotASign && r.disconnectedIsSaid && r.reconnectedClearsIt;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
