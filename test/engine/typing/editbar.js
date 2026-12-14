// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · editbar
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'editbar') {
      // Editing has a face (editbar.js): a bar that names every door, a
      // click selects an element, and the keys a selection answers go
      // through the same routes the gestures and the menu already use.
      // L no longer cycles the layout: a bare letter that writes the file
      // is one a presenter presses by mistake. The bar's button does it.
      press('l');
      await settle();                       // /deck/ping: editAvailable
      await settle();
      r.bareLWritesNothing = !CALLS.post.some((c) => c.u.includes('/deck/edit/slide/layout'))
        && ![...document.querySelectorAll('.decklight-toast')].some((n) => /^layout: /.test(n.textContent));
      await settle();
      deck.goto(1, 0);
      await settle();
      const bar = () => document.querySelector('.decklight-editbar');
      const labels = () => [...(bar()?.querySelectorAll('.eb-btn .eb-label') ?? [])].map((n) => n.textContent);
      const keys = () => [...(bar()?.querySelectorAll('.eb-key') ?? [])].map((n) => n.textContent);
      const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const h1 = () => document.querySelector('.decklight-stage > section.active h1');
      const rows = () => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].map((n) => n.textContent);
      const sec1 = document.querySelector('.decklight-stage > section');
      r.barAtOnce = !!bar() && document.querySelector('.decklight').classList.contains('dl-editmode');
      r.barNamesEveryDoor = labels().join('|') === 'Text|Add ▾|Picture|Layout · auto|Build ▾|Notes|Slide ▾|Undo|Redo|Lock';
      r.barShowsTheKeys = ['⏎', 'S'].every((k) => keys().includes(k)) && keys().some((k) => /^(⌘Z|Ctrl\+Z)$/.test(k)) && !keys().includes('L') && !keys().includes('Z');
      // the grip: the bar moves, the place is remembered, a double-click puts it back
      const grip = () => bar().querySelector('.eb-grip');
      const PLACE = 'decklight-editbar-at:' + location.pathname;
      localStorage.removeItem(PLACE);
      r.hasGrip = !!grip() && !labels().includes('⠿');
      const pe = (type, x, y) => grip().dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, clientX: x, clientY: y, button: 0 }));
      const before = bar().getBoundingClientRect();
      pe('pointerdown', before.left + 6, before.top + 10);
      pe('pointermove', before.left + 206, before.top - 290);
      pe('pointerup', before.left + 206, before.top - 290);
      const after = bar().getBoundingClientRect();
      // clamped to the stage, so the exact offset depends on the viewport: it went up, and stayed on
      r.gripMoves = bar().classList.contains('eb-moved') && after.top < before.top - 100 && after.left >= 0 && after.right <= window.innerWidth;
      r.placeRemembered = !!localStorage.getItem(PLACE);
      grip().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      r.dblclickPutsItBack = !bar().classList.contains('eb-moved') && !localStorage.getItem(PLACE)
        && Math.round(bar().getBoundingClientRect().left) === Math.round(before.left);
      // hidden by the palette: the bar goes, editing stays on, remembered; shown again
      const HIDE = 'decklight-editbar-hidden:' + location.pathname;
      localStorage.removeItem(HIDE);
      press('/');
      for (const ch of 'hide the bar') press(ch);
      press('Enter');
      await settle();
      const h1h = document.querySelector('.decklight-stage > section.active h1');
      h1h.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      r.hiddenKeepsEditing = !bar() && localStorage.getItem(HIDE) === '1' && h1h.isContentEditable
        && document.querySelector('.decklight').classList.contains('dl-editmode');
      h1h.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      press('/');
      for (const ch of 'show the bar') press(ch);
      press('Enter');
      await settle();
      r.shownAgain = !!bar() && !localStorage.getItem(HIDE);
      // fullscreen hides it on its own, and leaving brings it back
      Object.defineProperty(document, 'fullscreenElement', { get: () => document.querySelector('.decklight'), configurable: true });
      document.dispatchEvent(new Event('fullscreenchange'));
      await settle();
      r.fullscreenHides = !bar();
      Object.defineProperty(document, 'fullscreenElement', { get: () => null, configurable: true });
      document.dispatchEvent(new Event('fullscreenchange'));
      await settle();
      r.leavingShows = !!bar();
      // the commit chip goes with it: a rehearsal screen says nothing about git
      window.__es.emit('commit', { dirty: true, lines: 3, sinceMs: 60000, nag: false, wip: null, canWrite: true });
      await settle();
      const chip = () => document.querySelector('.decklight-commit-chip');
      r.chipShown = !!chip();
      Object.defineProperty(document, 'fullscreenElement', { get: () => document.querySelector('.decklight'), configurable: true });
      document.dispatchEvent(new Event('fullscreenchange'));
      await settle();
      r.chipHidesInFullscreen = !chip();
      Object.defineProperty(document, 'fullscreenElement', { get: () => null, configurable: true });
      document.dispatchEvent(new Event('fullscreenchange'));
      await settle();
      r.chipBackAfter = !!chip();
      // ⌘⏎ is the present chord, but in write mode it means save: with no
      // card open it asks for nothing, says so, and leaves the bar where it is
      let asked = 0;
      document.querySelector('.decklight').requestFullscreen = () => { asked += 1; return Promise.resolve(); };
      press('Enter', { metaKey: true });
      r.presentChordStaysInWriteMode = asked === 0 && [...document.querySelectorAll('.decklight-toast')].some((n) => /nothing to save here/.test(n.textContent));
      // a click selects: outlined, with a ⋯ handle at its corner
      // Build with nothing selected says what to do
      bar().querySelector('.eb-build').click();
      r.buildWantsASelection = [...document.querySelectorAll('.decklight-toast')].some((n) => /select an element first: Build/.test(n.textContent))
        && !document.querySelector('.decklight-ctxmenu');
      click(h1());
      r.clickSelects = h1().classList.contains('dl-selected') && !!document.querySelector('.dl-handle');
      // Build on the selection opens its effects, the one it has ticked
      h1().setAttribute('data-build', 'zoom');
      bar().querySelector('.eb-build').click();
      const fxRows = [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].map((n) => n.textContent);
      r.buildOpensTheEffects = fxRows.includes('✓ zoom') && fxRows.includes('fade') && fxRows.includes('remove effect') && !fxRows.includes('← back');
      press('Escape');
      h1().removeAttribute('data-build');
      // moving on lets the selection go, and the arrows still move
      press('ArrowRight');
      await settle();
      r.arrowsStillNavigate = deck.state.slide === 2 && !document.querySelector('.dl-selected');
      deck.goto(1, 0);
      await settle();
      // ⏎ on selected text edits it in place, exactly as a double-click does
      click(h1());
      press('Enter');
      r.enterEditsText = h1().isContentEditable && h1().classList.contains('dl-editing') && !h1().classList.contains('dl-selected');
      h1().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      r.escapeGivesTheEditUp = !h1().isContentEditable;
      // Esc on a selection lets it go
      click(h1());
      press('Escape');
      r.escDeselects = !h1().classList.contains('dl-selected') && !document.querySelector('.dl-handle');
      // ⌫ with nothing selected removes nothing (it is the ink tool's clear)…
      press('Backspace');
      await settle();
      r.backspaceAloneRemovesNothing = !CALLS.post.some((c) => c.u.includes('/deck/edit/element/remove'));
      // …and on a selection it removes the element, through the menu's own route
      click(h1());
      press('Backspace');
      await settle();
      await settle();
      const removed = CALLS.post.find((c) => c.u.includes('/deck/edit/element/remove'));
      r.backspaceRemoves = !!removed && removed.body.slide === 1 && removed.body.index === 0 && !document.querySelector('.dl-selected');
      // the ⋯ handle opens the element's menu by left-click
      click(h1());
      document.querySelector('.dl-handle').click();
      await settle();
      r.handleOpensTheMenu = rows().some((t) => /^Remove/.test(t)) && rows().includes('Colors…') && rows().includes('Slide ▸');
      press('Escape');
      await settle();
      // Slide ▾ opens straight onto the slide's own actions
      bar().querySelector('.eb-slide').click();
      await settle();
      r.slideButtonOpensTheSlideMenu = rows().includes('Duplicate this slide') && rows().includes('Delete this slide');
      // Hide this slide is a row of it (HIDDEN_SLIDES), the palette's row: the same write
      const menuRow = (label) => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => n.textContent === label);
      const hides = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/slide/hidden')).map((c) => c.body);
      menuRow('Hide this slide')?.click();
      await new Promise((res) => setTimeout(res, 300)); await settle();
      r.slideMenuHides = hides().length === 1 && hides()[0].slide === 1 && hides()[0].hidden === true
        && sec1.hasAttribute('data-hidden') && !document.querySelector('.decklight-ctxmenu');
      // a jump never lands on a hidden slide, so the bar's menu cannot come
      // back to it; Unhide is the right-click menu's check (contextmenu)
      sec1.removeAttribute('data-hidden');
      deck.goto(1, 0);
      await settle();
      press('Escape');
      await settle();
      // Layout opens the picker (PRESENTING_EDITING): a cell per layout the
      // ring offers, and choosing one applies it and says where it landed
      bar().querySelector('.eb-layout').click();
      await settle();
      const picker = document.querySelector('.decklight-layout-picker');
      r.layoutButtonOpensThePicker = !!picker && picker.querySelectorAll('.dl-lp-cell').length === deck.layoutRing(1).length;
      picker?.querySelector('.dl-lp-cell[aria-label^="layout centered"]')?.click();
      await settle();
      r.layoutPickerPicks = sec1.getAttribute('data-layout') === 'centered' && labels().includes('Layout · centered')
        && !document.querySelector('.decklight-layout-picker, .dl-layout-preview');
      // the pick is written in place: quiet, from this page — and one picked on another page lands here without a reload
      const lp = CALLS.post.filter((c) => c.u.includes('/deck/edit/slide/layout')).pop()?.body;
      r.layoutWriteIsQuiet = lp?.quiet === true && typeof lp?.from === 'string' && lp.from.length > 0;
      window.__es.emit('layout', { slide: 1, layout: 'split', from: 'another-page' });
      await settle();
      r.layoutFromElsewhereLands = sec1.getAttribute('data-layout') === 'split';
      window.__es.emit('layout', { slide: 1, layout: 'centered', from: 'another-page' });
      await settle();
      // Notes opens the notes editor; the same button closes it
      bar().querySelector('.eb-notes').click();
      await settle();
      r.notesButtonOpensTheNotes = !!document.querySelector('.decklight-editor');
      bar().querySelector('.eb-notes').click();
      await settle();
      // Picture is a file chooser for pictures, several at once
      const file = bar().querySelector('input[type="file"]');
      r.pictureButtonTakesPictures = !!file && file.accept === 'image/*' && file.multiple;
      // Undo and Redo go through the deck's history
      bar().querySelector('.eb-undo').click();
      await settle();
      bar().querySelector('.eb-redo').click();
      await settle();
      r.undoRedoButtonsWork = CALLS.post.some((c) => c.u.includes('/deck/edit/undo')) && CALLS.post.some((c) => c.u.includes('/deck/edit/redo'));
      // Lock is the last button: it asks the server, and the bar goes with the capability
      bar().querySelector('.eb-lock').click();
      await settle(); await settle();
      r.doneCloses = !bar() && !document.querySelector('.decklight').classList.contains('dl-editmode') && !document.querySelector('.dl-handle')
        && CALLS.post.some((c) => c.u.includes('/deck/edit/lock') && c.body.locked === true);
      // the palette calls it what it is
      press('/');
      for (const ch of 'lock deck') press(ch);
      r.paletteOffersEditing = [...document.querySelectorAll('.decklight-palette .pal-row')].some((n) => /^Unlock deck|^Lock deck/.test(palName(n)));
      press('Escape');
      r.PASS = r.bareLWritesNothing && r.barAtOnce && r.barNamesEveryDoor && r.barShowsTheKeys && r.hasGrip && r.gripMoves && r.placeRemembered && r.dblclickPutsItBack
        && r.hiddenKeepsEditing && r.shownAgain && r.fullscreenHides && r.leavingShows && r.chipShown && r.chipHidesInFullscreen && r.chipBackAfter && r.presentChordStaysInWriteMode && r.buildWantsASelection && r.clickSelects && r.buildOpensTheEffects
        && r.arrowsStillNavigate && r.enterEditsText && r.escapeGivesTheEditUp && r.escDeselects
        && r.backspaceAloneRemovesNothing && r.backspaceRemoves && r.handleOpensTheMenu && r.slideButtonOpensTheSlideMenu && r.slideMenuHides
        && r.layoutButtonOpensThePicker && r.layoutPickerPicks && r.layoutWriteIsQuiet && r.layoutFromElsewhereLands && r.notesButtonOpensTheNotes && r.pictureButtonTakesPictures && r.undoRedoButtonsWork
        && r.doneCloses && r.paletteOffersEditing;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
