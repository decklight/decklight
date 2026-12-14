// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · dupkeys
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'dupkeys') {
      // The same action the same way everywhere (PRESENTING_EDITING):
      // Duplicate on any element, from the menu and by ⌘D / Ctrl+D on a
      // selection, shown in place and the copy selected; ⌘D with nothing
      // selected is the browser's; ⌘K while typing is the link only with
      // words selected, and says so with none; the palette's hint says both.
      await settle(); await settle();
      const deckEl = document.querySelector('.decklight');
      let reloads = 0;
      deckEl.addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const mac = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform);
      const chord = (key, el = document.body) => {
        const e = new KeyboardEvent('keydown', { key, code: `Key${key.toUpperCase()}`, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true });
        el.dispatchEvent(e);
        return e;
      };
      const click = (el) => el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const active = () => document.querySelector('.decklight-stage > section.active');
      const dups = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/duplicate')).map((c) => c.body);
      const toastSays = (re) => [...document.querySelectorAll('.decklight-toast')].some((n) => re.test(n.textContent));
      deck.goto(1, 0); await settle();
      // ⌘D on a selected title: one write, the copy after it, selected
      click(active().querySelector('h1')); await settle();
      const taken = chord('d');
      await settle(); await settle();
      const h1s = () => [...active().querySelectorAll(':scope > h1')];
      r.chordDuplicates = taken.defaultPrevented && dups().length === 1 && dups()[0].slide === 1 && dups()[0].index === 0 && dups()[0].tag === 'h1'
        && dups()[0].quiet === true && !dups()[0].path;
      r.copyInPlaceSelected = h1s().length === 2 && h1s()[1].classList.contains('dl-selected') && RT.selection()?.index === 1 && reloads === 0;
      // nothing selected: the chord is the browser's, nothing written
      press('Escape'); await settle();
      const free = chord('d');
      await settle();
      r.noSelectionLeavesTheChord = !free.defaultPrevented && dups().length === 1;
      // the menu's Duplicate does the same
      h1s()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
      await settle();
      [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => n.firstChild?.textContent === 'Duplicate')?.click();
      await settle(); await settle();
      r.menuDuplicates = dups().length === 2 && dups()[1].index === 0 && h1s().length === 3 && !document.querySelector('.decklight-ctxmenu');
      press('Escape'); await settle();
      // ⌘K while typing with no words selected: no link box, no palette, a word on what to do
      const h1 = h1s()[0];
      h1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      await settle();
      const caret = document.createRange(); caret.selectNodeContents(h1); caret.collapse(false);
      getSelection().removeAllRanges(); getSelection().addRange(caret);
      const k1 = chord('k', h1);
      await settle();
      r.noWordsSaysSo = k1.defaultPrevented && !document.querySelector('.dl-link') && !document.querySelector('.decklight-palette')
        && toastSays(/^select words to link$/) && h1.isContentEditable;
      // with words selected, the link box
      const words = document.createRange(); words.selectNodeContents(h1);
      getSelection().removeAllRanges(); getSelection().addRange(words);
      chord('k', h1);
      await settle();
      r.wordsLink = !!document.querySelector('.dl-link') && !document.querySelector('.decklight-palette');
      document.querySelector('.dl-link-url')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      h1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      // anywhere else, ⌘K is the palette, and its hint says both
      chord('k');
      await settle();
      r.paletteSaysBoth = /links the selected words/.test(document.querySelector('.decklight-palette .pal-hint')?.textContent ?? '');
      press('Escape'); await settle();
      r.noReload = reloads === 0;
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
