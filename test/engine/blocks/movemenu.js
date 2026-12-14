// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · movemenu, movekeys, movedrag, moveinplace, movereselect, moveatdepth
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    if (HARNESS_MODE.startsWith('move')) {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `
        <section><h2 class="mv-h">Order</h2><p class="mv-a">alpha</p><ul class="mv-list"><li>one</li><li>two</li><li>three</li></ul><p class="mv-b">beta</p><aside class="notes"><p>Say it.</p></aside></section>
        <section><h2>Builds</h2><p data-build class="mv-b1">first</p><p data-build class="mv-b2">second</p></section>
        <section><h2>Live</h2><p class="mv-l">words</p><video class="mv-v" muted></video></section>`);
      // moveatdepth: a comparison slide whose left column holds three blocks
      if (HARNESS_MODE === 'moveatdepth') {
        document.querySelector('.decklight').insertAdjacentHTML('beforeend', `
          <section data-layout="split"><h2>Depth</h2><div class="mv-col"><h3 class="mv-c3">Before</h3><p class="mv-cp">words</p><ul class="mv-cu"><li class="mv-ci">a point</li></ul></div><div class="mv-col2"><h3>After</h3><p>x</p></div></section>`);
      }
      // movereselect: the page a move reloaded, which selects the element again on the slide it moved on
      if (HARNESS_MODE === 'movereselect') {
        try { sessionStorage.setItem('decklight-move-select:' + location.pathname, JSON.stringify({ slide: 5, index: 3, t: Date.now() })); } catch { /* fine */ }
        location.hash = '#/5/0';
      }
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode.startsWith('move')) {
      // Moving things within a slide (PRESENTING_EDITING, Moving): the menu's
      // rows greyed at the ends, ⌥↑ / ⌥↓ on a selection and on a list item
      // being edited, the handle's drag with its drop line, and every move
      // made in the page's own DOM at once, its layout and builds run again.
      await settle(); await settle();
      const deckEl = document.querySelector('.decklight');
      let reloads = 0;
      deckEl.addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const secs = () => document.querySelectorAll('.decklight-stage > section');
      const tag = (c) => c.className.match(/mv-\w+/)?.[0] ?? c.tagName.toLowerCase();
      const order = (n) => [...secs()[n - 1].children].filter((c) => !c.matches('aside, .slide-bg')).map(tag).join(',');
      const $ = (sel) => document.querySelector(`.decklight-stage ${sel}`);
      const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const moves = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/move'));
      const lastMove = () => moves().at(-1)?.body ?? null;
      const moveKey = (k) => press(k, { ctrlKey: true, shiftKey: true });
      const ctx = (el) => { const b = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 5, clientY: b.top + 5 })); };
      const row = (label) => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => n.childNodes[0]?.textContent === label);
      const selectedTop = () => RT.selection()?.top ?? null;
      if (mode !== 'movereselect') { deck.goto(mode === 'moveinplace' ? 6 : 5, 0); await settle(); }

      if (mode === 'moveatdepth') {
        // Selecting and working at depth (PRESENTING_EDITING, Selection): the
        // first click on a block in a column selects the column, the second
        // the block, one beside it the next block (never a list's point);
        // Esc goes up a level; ⌥-click goes straight there; and Move, the
        // chord, Duplicate and Remove act on the inner block among its own
        // siblings, by its path, in place.
        deck.goto(8, 0); await settle();
        const col = $('.mv-col');
        const sel = () => RT.selection();
        const mac = /mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform);
        const chordD = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', code: 'KeyD', metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true }));
        const posts = (route) => CALLS.post.filter((c) => c.u.includes(route)).map((c) => c.body);
        click($('.mv-c3')); await settle();
        r.firstClickIsTheColumn = sel()?.top === col && sel()?.node === col && col.classList.contains('dl-selected');
        click($('.mv-cp')); await settle();
        r.secondClickIsTheBlock = sel()?.top === col && sel()?.node === $('.mv-cp');
        click($('.mv-ci')); await settle();
        r.besideItTheNextBlockNotAPoint = sel()?.node === $('.mv-cu');
        press('Escape'); await settle();
        r.escGoesUpALevel = sel()?.node === col;
        press('Escape'); await settle();
        r.escAgainLetsGo = !sel();
        $('.mv-ci').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }));
        await settle();
        r.altClickGoesStraightThere = sel()?.node === $('.mv-cu');
        click($('.mv-cp')); await settle();
        // ⌃⇧↑: the paragraph above the heading, among its own siblings
        moveKey('ArrowUp'); await settle(); await settle();
        const m = lastMove();
        r.chordAsksWithItsPath = m?.slide === 8 && m?.index === 1 && JSON.stringify(m?.path) === '[1]' && m?.to === 0 && m?.tag === 'p' && m?.quiet === true;
        r.movedAmongItsSiblings = [...col.children].map(tag).join(',') === 'mv-cp,mv-c3,mv-cu' && sel()?.node === $('.mv-cp');
        // the menu on the selection: Move up greyed at the top of its column, Move down not
        document.querySelector('.dl-handle')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
        await settle();
        r.menuRowsAtDepth = row('Move up')?.classList.contains('cm-disabled') === true && row('Move down')?.classList.contains('cm-disabled') === false;
        row('Move down')?.click(); await settle(); await settle();
        r.menuMovesItDown = lastMove()?.to === 1 && JSON.stringify(lastMove()?.path) === '[0]' && [...col.children].map(tag).join(',') === 'mv-c3,mv-cp,mv-cu';
        // Build ▸ on the inner block: its own build, by its path, in place
        document.querySelector('.dl-handle')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 }));
        await settle();
        row('Build ▸')?.click(); await settle();
        row('fade')?.click(); await settle(); await settle();
        const bu = posts('/deck/edit/element/build').at(-1);
        r.buildAtDepth = bu?.index === 1 && JSON.stringify(bu?.path) === '[1]' && bu?.effect === 'fade' && $('.mv-cp').getAttribute('data-build') === 'fade';
        press('Escape'); await settle();
        if (sel()?.node !== $('.mv-cp')) { click($('.mv-c3')); await settle(); click($('.mv-cp')); await settle(); }
        // a right-click inside the column: the menu is about the block at depth,
        // the heading beside the selected paragraph (first in its column: Move up
        // greyed, where the column's own would not be), and on the paragraph itself
        ctx($('.mv-c3')); await settle();
        r.rightClickBesideIsThatBlock = row('Move up')?.classList.contains('cm-disabled') === true && row('Move down')?.classList.contains('cm-disabled') === false;
        press('Escape'); await settle();
        ctx($('.mv-cp')); await settle();
        r.rightClickOnItIsIt = row('Move up')?.classList.contains('cm-disabled') === false && row('Move down')?.classList.contains('cm-disabled') === false;
        press('Escape'); await settle();
        if (sel()?.node !== $('.mv-cp')) { click($('.mv-c3')); await settle(); click($('.mv-cp')); await settle(); }
        // ⌘D: a copy right after it, by its path, in place
        chordD(); await settle(); await settle();
        const d = posts('/deck/edit/element/duplicate').at(-1);
        r.duplicateAtDepth = d?.index === 1 && JSON.stringify(d?.path) === '[1]' && col.querySelectorAll(':scope > p').length === 2;
        // ⌫: the selected copy goes, in place, by its path
        const copy = sel()?.node;
        press('Backspace'); await settle(); await settle();
        const rm = posts('/deck/edit/element/remove').at(-1);
        r.removeAtDepthInPlace = rm?.index === 1 && JSON.stringify(rm?.path) === '[2]' && rm?.quiet === true && !!copy && !copy.isConnected
          && col.querySelectorAll(':scope > p').length === 1;
        r.slideKeepsItsTwoColumns = !$('.mv-col2').classList.contains('split-footer');
        r.noReload = reloads === 0;
        r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      } else if (mode === 'movemenu') {
        // the title: nothing above it, so Move up is greyed and does nothing
        ctx($('.mv-h')); await settle();
        r.menuHasMoveRows = !!row('Move up') && !!row('Move down');
        r.rowsSayTheirChords = /⌃⇧↑|Ctrl\+Shift\+↑/.test(row('Move up')?.textContent ?? '') && /⌃⇧↓|Ctrl\+Shift\+↓/.test(row('Move down')?.textContent ?? '');
        r.upGreyedAtTheTop = row('Move up')?.classList.contains('cm-disabled') === true && row('Move up')?.getAttribute('aria-disabled') === 'true'
          && row('Move down')?.classList.contains('cm-disabled') === false;
        row('Move up')?.click(); await settle();
        r.greyedRowWritesNothing = moves().length === 0;
        press('Escape'); await settle();
        // the last thing the slide shows: the notes below it do not count
        ctx($('.mv-b')); await settle();
        r.downGreyedAboveTheNotes = row('Move down')?.classList.contains('cm-disabled') === true && row('Move up')?.classList.contains('cm-disabled') === false;
        row('Move up')?.click(); await settle(); await settle();
        const b = lastMove();
        r.oneMoveAsked = moves().length === 1 && b?.slide === 5 && b?.index === 3 && b?.to === 2 && b?.tag === 'p' && b?.quiet === true && typeof b?.from === 'string';
        r.movedInPlace = order(5) === 'mv-h,mv-a,mv-b,mv-list' && reloads === 0;
        r.notesStayLast = secs()[4].lastElementChild?.matches('aside.notes') === true;
        r.selectionFollows = selectedTop() === $('.mv-b') && $('.mv-b').classList.contains('dl-selected') && RT.selection()?.index === 2;
        r.PASS = r.menuHasMoveRows && r.rowsSayTheirChords && r.upGreyedAtTheTop && r.greyedRowWritesNothing && r.downGreyedAboveTheNotes
          && r.oneMoveAsked && r.movedInPlace && r.notesStayLast && r.selectionFollows;
      } else if (mode === 'movekeys') {
        // nothing selected: Control-Shift-↓ moves nothing
        moveKey('ArrowDown'); await settle();
        r.nothingSelectedMovesNothing = moves().length === 0 && deck.state.slide === 5;
        click($('.mv-list')); await settle();
        moveKey('ArrowDown'); await settle(); await settle();
        r.chordDownMovesIt = order(5) === 'mv-h,mv-a,mv-b,mv-list' && lastMove()?.to === 3 && lastMove()?.index === 2 && deck.state.slide === 5;
        r.stillSelected = selectedTop() === $('.mv-list');
        moveKey('ArrowUp'); await settle(); await settle();
        r.chordUpMovesItBack = order(5) === 'mv-h,mv-a,mv-list,mv-b' && lastMove()?.to === 2 && lastMove()?.index === 3;
        // the bare arrows are still the deck's, and ⌥ is not a move chord
        const before = moves().length;
        press('ArrowDown'); await settle();
        press('ArrowUp', { altKey: true }); await settle();
        r.bareArrowsMoveNothing = moves().length === before && deck.state.slide === 5;
        press('Escape'); await settle();
        // the help card names the chord where the editing keys are
        press('?'); await settle();
        r.helpNamesTheChords = /(⌃⇧↑ \/ ⌃⇧↓|Ctrl\+Shift\+↑ \/ ↓)\s*on a selected element: move it/.test(document.querySelector('.help-card')?.textContent ?? '');
        press('?'); await settle();
        r.PASS = r.nothingSelectedMovesNothing && r.chordDownMovesIt && r.stillSelected && r.chordUpMovesItBack && r.bareArrowsMoveNothing
          && r.helpNamesTheChords;
      } else if (mode === 'movedrag') {
        const h = $('.mv-h');
        const pA = $('.mv-a');
        r.subtitleBefore = pA.classList.contains('subtitle') && h.classList.contains('pin-title');
        click(h); await settle();
        const handle = () => document.querySelector('.decklight .dl-handle');
        const pe = (type, x, y) => handle().dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, clientX: x, clientY: y, button: 0 }));
        const hb = handle().getBoundingClientRect();
        const ul = $('.mv-list').getBoundingClientRect();
        const pb = $('.mv-b').getBoundingClientRect();
        const line = () => document.querySelector('.decklight .dl-drop-line');
        // travel to the lower half of the list: the line shows between it and beta
        pe('pointerdown', hb.left + 5, hb.top + 5);
        pe('pointermove', ul.left + 20, ul.bottom - 3);
        const lb = line()?.getBoundingClientRect();
        r.dropLineShows = !!line() && !line().hidden && deckEl.classList.contains('dl-moving') && h.classList.contains('dl-move-src');
        r.lineSitsBetween = !!lb && lb.top >= ul.bottom - 2 && lb.top <= pb.top + 2 && lb.width > 20;
        // Esc gives it up: nothing written, the selection kept, no menu from the click that follows
        press('Escape'); await settle();
        pe('pointerup', ul.left + 20, ul.bottom - 3);
        click(handle()); await settle();
        r.escGivesItUp = !line() && !deckEl.classList.contains('dl-moving') && !h.classList.contains('dl-move-src') && moves().length === 0
          && selectedTop() === h && !document.querySelector('.decklight-ctxmenu');
        // again, and let go: the title goes below the list
        pe('pointerdown', hb.left + 5, hb.top + 5);
        pe('pointermove', ul.left + 20, ul.top + 10);
        pe('pointermove', ul.left + 20, ul.bottom - 3);
        pe('pointerup', ul.left + 20, ul.bottom - 3);
        click(handle());
        await settle(); await settle();
        const b = lastMove();
        r.dropMoves = moves().length === 1 && b?.index === 0 && b?.to === 2 && b?.tag === 'h2' && order(5) === 'mv-a,mv-list,mv-h,mv-b' && reloads === 0;
        r.noMenuAfterADrag = !document.querySelector('.decklight-ctxmenu') && !line();
        // the title moved down: no longer leading, so not pinned; the paragraph it led is not its subtitle any more
        r.layoutRunAgain = !h.classList.contains('pin-title') && !pA.classList.contains('subtitle') && !pA.classList.contains('pin-subtitle');
        r.selectionFollows = selectedTop() === h;
        // a press that does not travel is still the click that opens the menu
        const hb2 = handle().getBoundingClientRect();
        pe('pointerdown', hb2.left + 5, hb2.top + 5);
        pe('pointerup', hb2.left + 5, hb2.top + 5);
        click(handle()); await settle();
        r.aClickStillOpensTheMenu = !!document.querySelector('.decklight-ctxmenu') && moves().length === 1;
        press('Escape'); await settle();
        r.PASS = r.subtitleBefore && r.dropLineShows && r.lineSitsBetween && r.escGivesItUp && r.dropMoves && r.noMenuAfterADrag
          && r.layoutRunAgain && r.selectionFollows && r.aClickStillOpensTheMenu;
      } else if (mode === 'moveinplace') {
        const b1 = $('.mv-b1'); const b2 = $('.mv-b2');
        const rec = () => deck._records[5];
        r.buildsInFileOrder = rec().steps[0]?.el === b1 && rec().steps[1]?.el === b2;
        click(b2); await settle();
        // a waiting step selected is shown: the slide steps to its click (PRESENTING_EDITING)
        r.selectingStepsToIt = deck.state.step === 2;
        moveKey('ArrowUp'); await settle(); await settle();
        r.movedInPlace = order(6) === 'h2,mv-b2,mv-b1' && lastMove()?.quiet === true && reloads === 0;
        r.buildsFollowTheNewOrder = rec().steps[0]?.el === b2 && rec().steps[1]?.el === b1;
        deck.goto(6, 0); await settle();
        deck.next(); await settle();
        r.firstStepIsTheMovedOne = deck.state.slide === 6 && deck.state.step === 1 && b2.getAttribute('data-build-state') !== 'pending' && b1.getAttribute('data-build-state') === 'pending';
        // a slide with something live on it: the move is the ordinary reload, and the page selects it again after
        deck.goto(7, 0); await settle();
        click($('.mv-l')); await settle();
        moveKey('ArrowDown'); await settle(); await settle();
        let kept = null;
        try { kept = JSON.parse(sessionStorage.getItem('decklight-move-select:' + location.pathname) || 'null'); } catch { /* none */ }
        r.liveSlideReloads = lastMove()?.slide === 7 && lastMove()?.quiet === undefined && order(7) === 'h2,mv-l,mv-v' && kept?.slide === 7 && kept?.index === 2
          && [...document.querySelectorAll('.decklight-toast')].some((n) => /moved down — reloading/.test(n.textContent));
        r.PASS = r.buildsInFileOrder && r.selectingStepsToIt && r.movedInPlace && r.buildsFollowTheNewOrder && r.firstStepIsTheMovedOne && r.liveSlideReloads;
      } else if (mode === 'movereselect') {
        await settle();
        r.landsOnTheSlide = deck.state.slide === 5;
        r.selectsItAgain = selectedTop() === $('.mv-b') && $('.mv-b').classList.contains('dl-selected');
        r.PASS = r.landsOnTheSlide && r.selectsItAgain;
      }
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
