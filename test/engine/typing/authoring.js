// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · authoring
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'authoring') {
      await settle();                       // /deck/ping: editAvailable
      deck.goto(1, 0);
      await settle();
      const h1 = document.querySelector('.decklight-stage > section.active h1');
      const dbl = (el) => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      // editing is on from the ping: the double-click edits at once
      dbl(h1);
      r.becomesEditable = h1.isContentEditable && h1.classList.contains('dl-editing');
      // editing looks like editing, and says its two ways out
      r.editingSaysHowOut = document.querySelector('.dl-edit-hint')?.textContent === '⏎ keep · Esc cancel';
      // the deck's shortcuts stand aside while a word is being fixed
      press('ArrowRight');
      r.keysStayInTheText = deck.state.slide === 1;
      h1.textContent = 'One, edited';
      h1.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      h1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
      h1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true, cancelable: true }));
      h1.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      await settle();
      r.compositionLeavesTheEditOpen = h1.isContentEditable && h1.textContent === 'One, edited' && !CALLS.post.some((c) => c.u.includes('/deck/edit/element/content'));
      h1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle();
      await settle();
      const saved = CALLS.post.find((c) => c.u.includes('/deck/edit/element/content'));
      r.enterSaves = !!saved && saved.body.slide === 1 && saved.body.index === 0 && saved.body.quiet === true && typeof saved.body.from === 'string';
      r.savedIntoTheSource = !!saved && saved.body.html === '<h1>One, edited</h1>';
      r.editableReleased = !h1.isContentEditable && !h1.classList.contains('dl-editing') && h1.isConnected && h1.textContent === 'One, edited';
      r.hintGoesWithIt = !document.querySelector('.dl-edit-hint');
      // Escape gives the edit up, and writes nothing
      dbl(h1);
      h1.textContent = 'junk';
      h1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      r.escapeReverts = h1.textContent === 'One, edited' && !h1.isContentEditable;
      r.escapeWroteNothing = CALLS.post.filter((c) => c.u.includes('/deck/edit/element/content')).length === 1;
      // an unchanged edit writes nothing either
      dbl(h1);
      h1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle();
      r.unchangedWritesNothing = CALLS.post.filter((c) => c.u.includes('/deck/edit/element/content')).length === 1;

      // the slide as a whole, from the palette
      press('/');
      for (const ch of 'duplicate') press(ch);
      press('Enter');
      await new Promise((ok) => setTimeout(ok, 400));   // the fake op answers in 250ms
      const op = CALLS.post.find((c) => c.u.includes('/deck/edit/slide'));
      r.paletteRunsASlideOp = !!op && op.body.op === 'duplicate' && op.body.slide === 1;
      r.landsOnTheNewSlide = location.hash === '#/2/0';
      r.saysWhatItDid = [...document.querySelectorAll('.decklight-toast')].some((n) => /slide 1 duplicated/.test(n.textContent));

      // and from the right-click menu on the slide background
      // editing is already on (above): the right-click menu is armed with it
      const sec = document.querySelector('.decklight-stage > section.active');
      sec.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
      await settle();
      const rows = () => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].map((n) => n.textContent);
      r.menuOffersTheSlide = rows().includes('Slide ▸');
      [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => n.textContent === 'Slide ▸')?.click();
      await settle();
      r.slideSubmenu = rows().includes('New slide ▸') && rows().includes('Delete this slide')
        && rows().includes('Move slide up');
      press('Escape');

      // Z the instant an edit is sent must undo THAT edit — not reach the server
      // first, find nothing, and let the edit land behind it (reported as "after
      // double-clicking, I cannot undo").
      const posts = () => CALLS.post.map((c) => c.u);
      const undos = () => posts().filter((u) => u.includes('/deck/edit/undo')).length;
      deck.goto(1, 0);
      await settle();
      const h1b = document.querySelector('.decklight-stage > section.active h1');
      dbl(h1b);
      h1b.textContent = 'One, again';
      h1b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      // ⌘Z on a Mac, Ctrl+Z elsewhere: the undo every editor trained, and
      // since bare Z stopped writing the file, the deck's only undo key.
      const mac = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? '');
      const chord = (shiftKey = false, on = document.body) => on.dispatchEvent(new KeyboardEvent('keydown',
        { key: 'z', bubbles: true, cancelable: true, shiftKey, ...(mac ? { metaKey: true } : { ctrlKey: true }) }));
      const undosBeforeText = undos();
      chord();
      await new Promise((ok) => setTimeout(ok, 700));
      r.undoWaitsForTheTextSave = undos() === undosBeforeText + 1
        && posts().findLastIndex((u) => u.includes('/deck/edit/undo')) > posts().lastIndexOf('LANDED element content');
      const undosBeforeOp = undos();
      press('/');
      for (const ch of 'duplicate') press(ch);
      press('Enter');
      await settle();
      chord();
      await new Promise((ok) => setTimeout(ok, 700));
      r.undoWaitsForTheSlideOp = undos() === undosBeforeOp + 1
        && posts().findLastIndex((u) => u.includes('/deck/edit/undo')) > posts().lastIndexOf('LANDED slide op');

      // ⇧ with the chord redoes. The OTHER platform's chord is not taken,
      // a bare Z writes nothing, and inside text being edited the browser's
      // own undo wins.
      const uBare = undos();
      press('z');
      press('Z', { shiftKey: true });
      await new Promise((ok) => setTimeout(ok, 300));
      r.bareZWritesNothing = undos() === uBare && !posts().slice(-2).some((u) => u.includes('/deck/edit/redo'));
      const redos = () => posts().filter((u) => u.includes('/deck/edit/redo')).length;
      const u0 = undos();
      chord();
      await new Promise((ok) => setTimeout(ok, 300));
      r.chordUndoes = undos() === u0 + 1;
      // …saying what it took back, on its slide, and keeping the words for the reload it causes
      r.undoSaysWhatAndGoesThere = [...document.querySelectorAll('.decklight-toast')].some((n) => n.textContent === 'Undid: notes on slide 2')
        && deck.state.slide === 2 && /Undid: notes on slide 2/.test(sessionStorage.getItem('decklight-undo-said:' + location.pathname) ?? '');
      const u1 = undos();
      press('z', mac ? { ctrlKey: true } : { metaKey: true });
      await new Promise((ok) => setTimeout(ok, 300));
      r.otherPlatformsChordLeftAlone = undos() === u1;
      const r0 = redos();
      chord(true);
      await new Promise((ok) => setTimeout(ok, 300));
      r.shiftChordRedoes = redos() === r0 + 1;
      deck.goto(1, 0);
      await settle();
      const h1c = document.querySelector('.decklight-stage > section.active h1');
      dbl(h1c);
      const u2 = undos();
      chord(false, h1c);
      await new Promise((ok) => setTimeout(ok, 300));
      r.chordInTextIsTheBrowsers = undos() === u2;
      h1c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      let helpGroups = [];
      const help = (() => { press('?'); const t = document.querySelector('.help-card')?.textContent ?? ''; helpGroups = [...document.querySelectorAll('.decklight-help h4')].map((h) => h.textContent); press('?'); return t; })();
      r.helpNamesTheChord = help.includes(mac ? '⌘Z' : 'Ctrl+Z');
      // …in the Write group, which write mode lists last
      r.helpHasTheWriteGroup = JSON.stringify(helpGroups) === JSON.stringify(['Navigate', 'Present', 'Look', 'Voice', 'Write']);

      r.PASS = r.chordUndoes && r.undoSaysWhatAndGoesThere && r.otherPlatformsChordLeftAlone && r.shiftChordRedoes && r.bareZWritesNothing
        && r.chordInTextIsTheBrowsers && r.helpNamesTheChord && r.helpHasTheWriteGroup
        && r.undoWaitsForTheTextSave && r.undoWaitsForTheSlideOp
        && r.becomesEditable && r.editingSaysHowOut && r.hintGoesWithIt && r.keysStayInTheText && r.enterSaves && r.savedIntoTheSource
        && r.editableReleased && r.escapeReverts && r.escapeWroteNothing && r.unchangedWritesNothing
        && r.paletteRunsASlideOp && r.landsOnTheNewSlide && r.saysWhatItDid
        && r.menuOffersTheSlide && r.slideSubmenu;
    }
    return true;
  },
});
