// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · contextmenu
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'contextmenu') {
      // Element edit mode (#112): E only ARMS it — right-clicking a slide
      // element is the actual surface, and the menu it opens differs by
      // WHAT was right-clicked, not by a separate keystroke.
      const M = '.decklight-ctxmenu', ROW = '.cm-row', SEL = 'cm-selected';
      const rightClick = (el) => el.dispatchEvent(new MouseEvent('contextmenu',
        { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
      // the label, not the chord a row may carry beside it (Copy style ⌥⌘C)
      const rowsText = () => [...document.querySelectorAll(`${M} ${ROW}`)].map((x) => x.firstChild?.textContent ?? '');
      const clickRow = (label) => [...document.querySelectorAll(`${M} ${ROW}`)].find((x) => (x.firstChild?.textContent ?? '') === label)?.click();
      await settle();                        // let /deck/ping resolve

      const sections = [...document.querySelectorAll('.decklight section')];
      const h1 = sections[0].querySelector('h1');

      // editing is on from the ping; nothing opens a menu by itself
      r.armingOpensNoMenu = !document.querySelector(M);

      // right-click ON an element → the full menu
      rightClick(h1);
      r.opensOnElement = !!document.querySelector(M);
      // Writing tools… sits after Edit content when an agent is on the machine (none here);
      // a heading is text, so Turn into ▸ is its one contextual row, above Slide ▸
      r.fullMenuRows = JSON.stringify(rowsText().filter((t) => t !== 'Writing tools…'))
        === JSON.stringify(['Inspect', 'Colors…', 'Type…', 'Copy style', 'Paste style', 'Build ▸', 'Animate ▸', 'Move up', 'Move down', 'Duplicate', 'Copy', 'Cut', 'Paste', 'Remove', 'Edit content (HTML)', 'Open in your editor', 'Turn into ▸', 'Slide ▸']);
      // a row that cannot act here is greyed, not gone: nothing copied yet, so Paste style; the chords said beside their rows
      const rowEl = (label) => [...document.querySelectorAll(`${M} ${ROW}`)].find((x) => x.firstChild?.textContent === label);
      r.greyedNotGone = rowEl('Paste style')?.classList.contains('cm-disabled') === true && rowEl('Duplicate')?.classList.contains('cm-disabled') === false
        && /^(⌘D|Ctrl\+D)$/.test(rowEl('Duplicate')?.querySelector('.cm-key')?.textContent ?? '') && rowEl('Remove')?.querySelector('.cm-key')?.textContent === '⌫';
      const a = selectedIndex(M, ROW, SEL);
      r.hasSelection = a.i === 0;
      press('ArrowDown');
      r.downMoves = selectedIndex(M, ROW, SEL).i === 1;
      r.escapeCloses = escapeUntilClosed(M);

      // right-click the SECTION ITSELF (no descendant under the cursor) →
      // background only gets "Edit speaker notes", which is where notes
      // editing lives now that E means something else — and the ONLY place
      // the menu offers them: an element's menu is about the element
      rightClick(sections[0]);
      r.opensOnBackground = !!document.querySelector(M);
      // the background has no element to act on, so the slide itself is what is offered
      r.backgroundOnlyNotes = JSON.stringify(rowsText().filter((t) => t !== 'Writing tools…')) === JSON.stringify(['Edit speaker notes', 'Open this slide in your editor', 'Slide ▸']);
      press('Escape');
      // Slide ▸ carries Hide this slide (HIDDEN_SLIDES), the palette's row:
      // the same write, and Unhide once it is hidden
      const hidePosts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/slide/hidden')).map((c) => c.body);
      rightClick(sections[0]);
      clickRow('Slide ▸');
      await settle();
      r.slideSubmenuOffersHide = rowsText().includes('Hide this slide');
      clickRow('Hide this slide');
      await settle(); await settle();
      r.slideSubmenuHides = hidePosts().length === 1 && hidePosts()[0].slide === 1 && hidePosts()[0].hidden === true
        && sections[0].hasAttribute('data-hidden') && !document.querySelector(M);
      deck.goto(1, 0);
      await settle();
      rightClick(sections[0]);
      clickRow('Slide ▸');
      await settle();
      clickRow('Unhide this slide');
      await settle(); await settle();
      r.slideSubmenuUnhides = hidePosts().length === 2 && hidePosts()[1].hidden === false && !sections[0].hasAttribute('data-hidden');
      deck.goto(1, 0);
      await settle();

      // "Build ▸" drills into a submenu — the 7 SPEC entrance
      // styles, 'none' (a real, instant build step), "remove effect", and a
      // back row — and committing one posts { slide, index, effect }
      rightClick(h1);
      clickRow('Build ▸');
      const fx = rowsText();
      // no effect yet: nothing ticked, and no "remove effect" to offer
      r.submenuShape = fx[0] === '← back' && fx.includes('fade-up') && fx.includes('highlight')
        && fx.includes('none (instant)') && !fx.includes('remove effect') && !fx.some((t) => t.startsWith('✓')) && fx.length === 9;
      clickRow('fade-up');
      await settle();
      // in place (build-edit.js): the page has it, and the write is quiet
      const fxPost = CALLS.post.find((c) => c.u.includes('/deck/edit/element/build'));
      r.postsEffect = fxPost?.body.slide === 1 && fxPost?.body.index === 0 && fxPost?.body.effect === 'fade-up' && fxPost?.body.quiet === true
        && h1.getAttribute('data-build') === 'fade-up';
      r.closesAfterEffect = !document.querySelector(M);

      // "Remove" posts { slide, index }
      rightClick(h1);
      clickRow('Remove');
      await settle();
      const rmPost = CALLS.post.find((c) => c.u.includes('/deck/edit/element/remove'));
      r.postsRemove = rmPost?.body.slide === 1 && rmPost?.body.index === 0;

      // "Edit content (HTML)" reads the element's outerHTML fresh from the
      // FILE (the fake /deck/edit/element/source above), never the live DOM, and
      // Save posts the edited value back
      rightClick(h1);
      clickRow('Edit content (HTML)');
      await settle();
      const W = '.decklight-editor';
      const ta = document.querySelector(`${W} textarea`);
      r.contentMounts = !!ta;
      r.contentLoadedFromSource = ta?.value === '<h1>One</h1>';
      ta.value = '<h1>Renamed</h1>';
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await settle();
      const contentPost = CALLS.post.find((c) => c.u.includes('/deck/edit/element/content'));
      r.postsContent = contentPost?.body.slide === 1 && contentPost?.body.index === 0
        && contentPost?.body.html === '<h1>Renamed</h1>';
      r.escapeClosesContentEditor = escapeUntilClosed(W);

      // …and the same editor is the inspector's HTML tab: select the
      // element, open the inspector, HTML opens the editor in its slot, and
      // the editor's way back opens the inspector again
      h1.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle();
      press('i'); await settle();
      const htmlTab = document.querySelector('.decklight-inspector .ins-tab[data-tab="html"]');
      r.inspectorOffersHtml = !!htmlTab;
      htmlTab?.click(); await settle(); await settle();
      r.htmlTabOpensTheEditor = !!document.querySelector(`${W} textarea`) && !document.querySelector('.decklight-inspector');
      document.querySelector(`${W} .ed-to-inspector`)?.click(); await settle();
      r.editorGoesBackToTheInspector = !document.querySelector(W) && !!document.querySelector('.decklight-inspector');
      escapeUntilClosed('.decklight-inspector');

      // A slide with no per-element source mapping (data-markdown-removed,
      // #112's stand-in for the notes editor's markdown guard — markdown
      // slides were removed in 0.3.0, so this repo has no real fixture)
      // declines the whole menu rather than opening one that lies about
      // what it can save.
      sections[1].setAttribute('data-markdown-removed', '');
      rightClick(sections[1].querySelector('h2'));
      r.declinesOnMarkdownSlide = !document.querySelector(M);

      // backdrop click closes
      rightClick(h1);
      document.querySelector(M)?.click();
      r.backdropCloses = !document.querySelector(M);

      // locked, there is no menu on right-click
      window.__es.emit('lock', { locked: true });
      await settle();
      rightClick(h1);
      r.disarmedNoMenu = !document.querySelector(M);

      r.PASS = r.armingOpensNoMenu && r.opensOnElement && r.fullMenuRows && r.greyedNotGone && r.hasSelection && r.downMoves
        && r.escapeCloses && r.opensOnBackground && r.backgroundOnlyNotes
        && r.slideSubmenuOffersHide && r.slideSubmenuHides && r.slideSubmenuUnhides
        && r.submenuShape && r.postsEffect && r.closesAfterEffect && r.postsRemove
        && r.contentMounts && r.contentLoadedFromSource && r.postsContent && r.escapeClosesContentEditor
        && r.inspectorOffersHtml && r.htmlTabOpensTheEditor && r.editorGoesBackToTheInspector
        && r.declinesOnMarkdownSlide && r.backdropCloses && r.disarmedNoMenu;
    }
    return true;
  },
});
