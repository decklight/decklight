// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · addslidekinds
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'addslidekinds') {
      // New slide ▸ (PRESENTING_EDITING): the bar's Slide ▾ and the
      // right-click Slide ▸ offer the same short choice of kinds; the new
      // slide comes in place and its title is typed next, selected whole.
      await settle(); await settle();
      const deckEl = document.querySelector('.decklight');
      let reloads = 0;
      deckEl.addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const click = (el) => el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const menuRows = () => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].map((n) => n.textContent);
      const pick = (label) => click([...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => n.textContent === label));
      const active = () => document.querySelector('.decklight-stage > section.active');
      const KINDS = ['Title and bullets', 'Title and text', 'Two columns', 'Section title', 'Big number', 'Blank'];
      deck.goto(1, 0); await settle();
      click(document.querySelector('.decklight-editbar .eb-slide')); await settle();
      r.barOffersNewSlideKinds = menuRows().includes('New slide ▸');
      pick('New slide ▸'); await settle();
      r.barListsTheKinds = JSON.stringify(menuRows().filter((x) => x !== '← back')) === JSON.stringify(KINDS);
      pick('Two columns'); await settle(); await settle(); await settle();
      const asked = CALLS.post.filter((c) => c.u.includes('/deck/edit/slide')).at(-1)?.body;
      r.askedForTheKind = asked?.op === 'new' && asked?.kind === 'columns' && asked?.quiet === true;
      const title = active()?.querySelector(':scope > h2');
      r.newSlideInPlace = deck.state.totalSlides === 5 && deck.state.slide === 2 && active()?.getAttribute('data-layout') === 'split' && reloads === 0;
      r.titleInEdit = !!title?.isContentEditable && window.getSelection().toString() === 'Slide title';
      title?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      // the right-click menu's Slide ▸ has the same choice
      active().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
      await settle();
      pick('Slide ▸'); await settle();
      pick('New slide ▸'); await settle();
      r.rightClickListsTheKinds = JSON.stringify(menuRows().filter((x) => x !== '← back')) === JSON.stringify(KINDS);
      pick('Blank'); await settle(); await settle(); await settle();
      r.blankIsBlank = deck.state.totalSlides === 6 && deck.state.slide === 3 && !active()?.querySelector('h1, h2') && !document.querySelector('[contenteditable]');
      // Big number: a figure alone, and its value is what is typed first (DECK_ANATOMY)
      click(document.querySelector('.decklight-editbar .eb-slide')); await settle();
      pick('New slide ▸'); await settle();
      pick('Big number'); await settle(); await settle(); await settle(); await settle();
      const bigValue = active()?.querySelector(':scope > .figure > [data-figure]');
      r.bigNumberAsked = CALLS.post.filter((c) => c.u.includes('/deck/edit/slide')).at(-1)?.body.kind === 'big-number';
      r.bigNumberValueInEdit = deck.state.totalSlides === 7 && !!bigValue?.isContentEditable && window.getSelection().toString() === '42%';
      bigValue?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      r.noReload = reloads === 0;
      r.PASS = r.bigNumberAsked && r.bigNumberValueInEdit && r.barOffersNewSlideKinds && r.barListsTheKinds && r.askedForTheKind && r.newSlideInPlace && r.titleInEdit
        && r.rightClickListsTheKinds && r.blankIsBlank && r.noReload;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
