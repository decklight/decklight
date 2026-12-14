// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · slideinplace
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'slideinplace') {
      // Adding, duplicating, moving and deleting a slide update the page in
      // place (PRESENTING_EDITING): no reload, the slides re-read, the deck
      // on the slide the server named; a delete offers Undo as a button;
      // Undo and Redo are greyed out while there is nothing to take back.
      await settle();
      const deckEl = document.querySelector('.decklight');
      let reloads = 0;
      deckEl.addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const count = () => document.querySelectorAll('.decklight-stage > section').length;
      const undoBtn = () => document.querySelector('.decklight-editbar .eb-undo');
      r.undoGreyedAtFirst = undoBtn()?.disabled === true && document.querySelector('.decklight-editbar .eb-redo')?.disabled === true;
      deck.goto(1, 0); await settle();
      runRow('duplicate this slide'); await settle(); await settle();
      r.duplicateInPlace = count() === 5 && deck.state.totalSlides === 5 && deck.state.slide === 2 && reloads === 0
        && /One/.test(document.querySelector('.decklight-stage > section.active')?.textContent ?? '');
      r.undoLiveOnceThereIsOne = undoBtn()?.disabled === false;
      // the palette's New slide… opens the same kinds every door offers, the common one ready for ⏎
      runRow('new slide…'); await settle();
      const chooser = document.querySelector('.decklight-ctxmenu .cm-list[aria-label="New slide"]');
      r.paletteOpensTheKinds = !!chooser && !chooser.querySelector('.cm-back')
        && chooser.querySelector('.cm-row.cm-selected')?.textContent === 'Title and bullets';
      press('Enter'); await settle(); await settle();
      r.newInPlace = count() === 6 && deck.state.slide === 3
        && CALLS.post.filter((c) => c.u.includes('/deck/edit/slide')).at(-1)?.body.kind === 'bullets'
        && /Fresh/.test(document.querySelector('.decklight-stage > section.active')?.textContent ?? '');
      // its title is typed next; Esc leaves it as it came
      document.querySelector('.decklight-stage > section.active h2')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      runRow('move slide down'); await settle(); await settle();
      r.moveInPlace = deck.state.slide === 4 && /Fresh/.test(document.querySelector('.decklight-stage > section.active')?.textContent ?? '');
      runRow('delete this slide'); await settle(); await settle();
      r.deleteInPlace = count() === 5 && deck.state.totalSlides === 5 && reloads === 0;
      const undoOffer = [...document.querySelectorAll('.decklight-toast-ask')].find((n) => /slide 4 deleted/.test(n.textContent));
      const undoButton = undoOffer && [...undoOffer.querySelectorAll('.toast-act')].find((b) => /^Undo/.test(b.textContent));
      r.deleteOffersAnUndoButton = !!undoButton;
      undoButton?.click();
      await settle();
      r.theButtonUndoes = CALLS.post.some((c) => c.u.includes('/deck/edit/undo'));
      r.noReloadAtAll = reloads === 0;
      r.PASS = r.undoGreyedAtFirst && r.duplicateInPlace && r.undoLiveOnceThereIsOne && r.paletteOpensTheKinds && r.newInPlace && r.moveInPlace
        && r.deleteInPlace && r.deleteOffersAnUndoButton && r.theButtonUndoes && r.noReloadAtAll;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
