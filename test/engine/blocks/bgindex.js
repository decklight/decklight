// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · bgindex
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'bgindex') {
      // PRESENTING_EDITING: the engine PREPENDS a background layer (and a
      // hero logo) to a slide. Neither is in the file, so neither may count:
      // the h1 the author double-clicks is still element 0 of slide 1, and
      // the layers themselves select nothing.
      await settle();
      deck.goto(1, 0);
      const sec = deck._sections[0];
      sec.setAttribute('data-background-image', 'nowhere.png');
      deck.sync();
      await settle();
      r.layerIsFirst = sec.firstElementChild?.classList.contains('slide-bg') === true;
      const h1 = sec.querySelector(':scope > h1');
      h1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      h1.textContent = 'One, past the background';
      h1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle(); await settle();
      const saved = CALLS.post.find((c) => c.u.includes('/deck/edit/element/content'));
      r.savesTheFilesElement = !!saved && saved.body.slide === 1 && saved.body.index === 0;
      // a hero logo prepended in front of it too: still element 0
      const hero = document.createElement('div');
      hero.className = 'decklight-hero-logo';
      sec.prepend(hero);
      h1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      h1.textContent = 'One, past the logo';
      h1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle(); await settle();
      const again = CALLS.post.filter((c) => c.u.includes('/deck/edit/element/content'))[1];
      r.pastTheLogoToo = !!again && again.body.index === 0;
      // a right-click on the layer is the slide's background, not an element
      const bg = sec.querySelector(':scope > .slide-bg');
      bg.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
      await settle();
      const menu = [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].map((b) => b.textContent);
      r.layerIsNotAnElement = menu.some((t) => /Edit speaker notes/.test(t)) && !menu.some((t) => /Remove/.test(t));
      r.PASS = r.layerIsFirst && r.savesTheFilesElement && r.pastTheLogoToo && r.layerIsNotAnElement;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
