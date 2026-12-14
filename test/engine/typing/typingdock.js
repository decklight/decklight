// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · typingdock
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'typingdock') {
      // The notes editor and the agent ask dock like the content editor:
      // ◨ docks each right, the stage reflows away from the gutter, the text
      // area fills it, the deck's keys work while the caret is out of it, the
      // placement is remembered per deck and per card, and closing hands the
      // stage back. Docked, the notes card follows the slide until it holds
      // a draft — a draft stays with the slide it was written for.
      await settle();                       // /deck/ping: editAvailable
      deck.goto(1, 0); await settle();
      const gutter = () => document.querySelector('.decklight').style.getPropertyValue('--dock-right');
      const card = (W, name) => {
        const el = document.querySelector(W);
        const ta = el?.querySelector('textarea');
        const out = {};
        out[name + 'Dockable'] = !!el && el.classList.contains('decklight-dockable')
          && !!el.querySelector('.narr-head .dk-btn[data-mode="right"]');
        out[name + 'NoBackdrop'] = !!el && getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)';
        el?.querySelector('.dk-btn[data-mode="right"]')?.click();
        return { el, ta, out };
      };

      // ── notes ── reached the way a presenter reaches it: E, then
      // right-click the slide's background
      press('e');
      const openNotes = async () => {
        const sec = document.querySelector('.decklight-stage > section.active');
        sec.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
        await settle();
        [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((x) => x.textContent === 'Edit speaker notes')?.click();
        await settle();
      };
      await openNotes();
      const N = '.decklight-notes';
      // the box takes what the card's other rows (the tabs, the header, the
      // buttons) leave it, whatever they wrap to at this window's size
      const fills = (el, ta) => {
        const card = el?.querySelector('.narr-card');
        if (!card || !ta) return false;
        const box = ta.closest('.narr-card > *');
        const others = [...card.children].filter((c) => c !== box).reduce((h, c) => h + c.offsetHeight, 0);
        return ta.clientHeight >= card.clientHeight - others - 60;
      };
      const n = card(N, 'notes');
      Object.assign(r, n.out);
      await settle();
      const heading = () => document.querySelector(`${N} .ed-heading`)?.textContent ?? '';
      r.notesDocksRight = n.el?.dataset.dock === 'right' && parseFloat(gutter()) > 100;
r.notesFillsTheGutter = fills(n.el, n.ta);
      n.ta?.blur();
      press('ArrowRight'); await settle();
      r.notesDeckNavigable = deck.state.slide === 2;
      r.notesFollowsTheSlide = /slide 2/.test(heading());
      // a draft is written to the slide it was written for, and the card follows
      n.ta.value = 'a half-written note';
      press('ArrowRight'); await settle(); await settle();
      r.notesDraftSavedThenFollows = deck.state.slide === 3 && /slide 3/.test(heading())
        && CALLS.post.some((c) => c.u.includes('/deck/edit/slide/notes') && c.body.slide === 2 && c.body.text === 'a half-written note');
      n.ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await settle();
      r.notesSavesItsOwnSlide = CALLS.post.some((c) => c.u.includes('/deck/edit/slide/notes') && c.body.slide === 2);
      r.notesPersists = JSON.parse(localStorage.getItem('decklight-panel-dock:' + location.pathname) ?? '{}').mode === 'right';
      press('Escape'); await settle();
      r.notesEscapeCloses = !document.querySelector(N);
      r.notesReleasesTheStage = gutter() === '0px';
      await openNotes();
      r.notesRestoresTheDock = document.querySelector(N)?.dataset.dock === 'right' && parseFloat(gutter()) > 100;
      press('Escape'); await settle();
      press('e');                           // disarm, so A is the agent's again

      // ── agent ──
      deck.goto(1, 0); await settle();
      press('a'); await settle();
      const A = '.decklight-agent';
      const a = card(A, 'agent');
      Object.assign(r, a.out);
      await settle();
      r.agentDocksRight = a.el?.dataset.dock === 'right' && parseFloat(gutter()) > 100;
      // the deck's chrome keeps clear of the gutter, as the stage does: the
      // arrows move in from the edge the panel took, and the editing bar
      // (when this deck shows one) centres on the slide, not on the window
      {
        const rootBox = document.querySelector('.decklight').getBoundingClientRect();
        const g = parseFloat(gutter());
        const arrows = document.querySelector('.decklight-controls')?.getBoundingClientRect();
        r.arrowsClearThePanel = !!arrows && arrows.width > 0 && arrows.right <= rootBox.right - g + 1;
        const bar = document.querySelector('.decklight-editbar:not(.eb-moved)')?.getBoundingClientRect();
        // …when there is room for it beside the panel; in a window too narrow, it
        // starts at the left edge with its grip in reach and runs on under the panel
        r.editBarCentresOnTheSlide = !bar || !bar.width || (bar.width <= rootBox.width - g
          ? Math.abs((bar.left + bar.right) / 2 - (rootBox.left + (rootBox.width - g) / 2)) < 2
          : Math.abs(bar.left - rootBox.left) < 2);
      }
      // before the first ask: what the card is for and three asks to start
      // from take the room, and the prompt keeps its height at the foot
      const tries = a.el?.querySelector('.agent-empty');
      const cardH = a.el?.querySelector('.narr-card')?.clientHeight ?? 0;
      r.agentStartsWithAsksToTry = !!tries && !tries.hidden && tries.querySelectorAll('.agent-try').length === 3;
      r.agentPromptAtTheFoot = !!tries && !!a.ta && a.ta.getBoundingClientRect().top >= tries.getBoundingClientRect().bottom - 1
        && a.ta.offsetHeight >= 96 && a.ta.offsetHeight < cardH / 2;
      tries?.querySelector('.agent-try')?.click();
      r.agentTryTypesItAndSendsNothing = a.ta?.value === `Tighten the text on slide ${deck.state.slide}`
        && !CALLS.post.some((c) => c.u.includes('/deck/edit/agent'));
      if (a.ta) { a.ta.value = ''; a.ta.dispatchEvent(new Event('input', { bubbles: true })); }
      r.agentSharesThePlacement = JSON.parse(localStorage.getItem('decklight-panel-dock:' + location.pathname) ?? '{}').mode === 'right';
      a.ta?.blur();
      press('ArrowRight'); await settle();
      r.agentDeckNavigable = deck.state.slide === 2 && !!document.querySelector(A);
      press('Escape'); await settle();
      r.agentEscapeCloses = !document.querySelector(A);
      r.agentReleasesTheStage = gutter() === '0px';

      // ── one slot ── one panel beside the slide, in one placement (dock.js):
      // moving the agent left moves every panel left, and opening the notes
      // closes the agent and takes its place, tabs in its header
      const side = (s) => parseFloat(document.querySelector('.decklight').style.getPropertyValue('--dock-' + s)) || 0;
      press('a'); await settle();
      // the frame every panel shares: the tabs in the order of the work, one
      // button for where the panel sits, the keys at the foot
      {
        const want = ['Notes', 'Inspector', 'Check', 'Find', 'Comments', 'Sources', 'Agent'];
        const got = [...document.querySelectorAll(`${A} .dk-tab`)].map((t) => t.textContent);
        r.tabsInTheOrderOfTheWork = got.length > 1 && got.every((t, i) => want.includes(t) && (i === 0 || want.indexOf(got[i - 1]) < want.indexOf(t)));
        const tabsRow = document.querySelector(`${A} .dk-tabs`);
        r.tabsOnOneLine = !!tabsRow && new Set([...tabsRow.children].map((t) => t.offsetTop)).size === 1;
        const place = document.querySelector(`${A} .dk-place-btn`);
        const strip = document.querySelector(`${A} .dk-menu`);
        r.placesStartClosed = !!strip && strip.hidden && strip.querySelectorAll('.dk-opt[data-mode]').length === 5;
        place?.click();
        r.placeButtonOpensThem = strip?.hidden === false && place?.getAttribute('aria-expanded') === 'true'
          && strip.querySelector('.dk-on')?.dataset.mode === 'right';
        strip?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        r.escClosesThePlacesNotThePanel = strip?.hidden === true && !!document.querySelector(A);
        const foot = document.querySelector(`${A} .dk-foot`);
        r.footListsTheKeys = /(⌘⏎|Ctrl\+Enter) sends · Esc closes$/.test(foot?.textContent ?? '') && foot?.querySelectorAll('kbd').length === 2;
        r.titleDoesNotRepeatTheTab = document.querySelector(`${A} .dk-title`)?.textContent === 'edits the deck file';
      }
      // ── resized by its edge ── a docked panel's inner edge drags: the
      // gutter and the card follow it between the limits, the size is kept
      // with the placement, and a double-click puts the usual one back
      {
        const stored = () => JSON.parse(localStorage.getItem('decklight-panel-dock:' + location.pathname) ?? '{}');
        const edge = document.querySelector(`${A} > .dk-resize`);
        const rootBox = document.querySelector('.decklight').getBoundingClientRect();
        const cardW = () => Math.round(document.querySelector(`${A} .narr-card`).getBoundingClientRect().width);
        const was = side('right');
        const pe = (type, x) => new PointerEvent(type, { pointerId: 7, button: 0, clientX: x, clientY: 200, bubbles: true, cancelable: true });
        const dragTo = async (x) => {
          edge.dispatchEvent(pe('pointerdown', rootBox.right - side('right')));
          window.dispatchEvent(pe('pointermove', x)); await settle();
          window.dispatchEvent(pe('pointerup', x)); await settle();
        };
        r.edgeIsASeparator = !!edge && edge.getAttribute('role') === 'separator' && edge.tabIndex === 0
          && getComputedStyle(edge).display !== 'none' && edge.getAttribute('aria-valuenow') === String(was);
        await dragTo(rootBox.right - was - 80);
        r.dragWidensThePanel = side('right') === was + 80 && cardW() === was + 80;
        r.sizeKeptWithThePlacement = stored().w === was + 80 && stored().mode === 'right';
        await dragTo(rootBox.right - 10);
        const least = side('right');
        r.dragStopsAtTheLeast = least < was + 80 && least >= Math.min(320, Math.round(rootBox.width * 0.32)) - 1 && cardW() === least;
        await dragTo(rootBox.left + 5);
        r.dragStopsWhileTheSlideHasRoom = side('right') > was && side('right') <= Math.round(rootBox.width * 0.7) + 1;
        edge.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
        r.doubleClickPutsItBack = side('right') === was && stored().w === null;
        const slideWas = deck.state.slide;
        edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
        r.arrowGrowsItAndTurnsNoSlide = side('right') === Math.min(was + 16, Number(edge.getAttribute('aria-valuemax'))) && deck.state.slide === slideWas;
        edge.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        r.enterPutsItBack = side('right') === was;
        await dragTo(rootBox.right - was - 40);
      }
      document.querySelector(`${A} .dk-btn[data-mode="left"]`)?.click();
      await settle();
      r.sizeGoesWithThePanelToTheOtherSide = side('left') > 0 && side('left') === JSON.parse(localStorage.getItem('decklight-panel-dock:' + location.pathname) ?? '{}').w;
      r.placeButtonChoosesAndCloses = document.querySelector(`${A} .dk-menu`)?.hidden === true
        && document.querySelector(`${A} .dk-opt.dk-on`)?.dataset.mode === 'left';
      r.agentHasTabs = [...document.querySelectorAll(`${A} .dk-tab`)].map((t) => t.textContent).includes('Notes');
      document.querySelector(`${A} .dk-tab`) && [...document.querySelectorAll(`${A} .dk-tab`)].find((t) => t.textContent === 'Notes')?.click();
      await settle(); await settle();
      r.slotHoldsOne = !document.querySelector(A) && !!document.querySelector(N);
      r.placementIsShared = document.querySelector(N)?.dataset.dock === 'left' && side('left') > 100 && side('right') === 0;
      r.tabIsLit = document.querySelector(`${N} .dk-tab-on`)?.textContent === 'Notes';
      // the panel that took the slot draws the placement it inherited, not the one it last had
      r.theNextPanelDrawsThePlacement = document.querySelector(`${N} .dk-opt.dk-on`)?.dataset.mode === 'left';
      r.theNextPanelIsTheSameSize = side('left') === JSON.parse(localStorage.getItem('decklight-panel-dock:' + location.pathname) ?? '{}').w
        && !!document.querySelector(`${N} > .dk-resize`);
      document.querySelector(`${N} .dk-close`)?.click();
      await settle();
      r.slotReleased = side('left') === 0 && side('right') === 0 && side('bottom') === 0;

      // ←/→ move the deck whenever a panel holds the keyboard, floating
      // (modal) or docked, unless the caret is in a text field
      press('a'); await settle();
      document.querySelector(`${A} .dk-btn[data-mode="float"]`)?.click(); await settle();
      deck.goto(2, 0); await settle();
      const head = document.querySelector(`${A} .narr-head`);
      head?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      await settle();
      r.arrowRightMovesPastAFloatingPanel = deck.state.slide === 3 && !!document.querySelector(A);
      head?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
      await settle();
      r.arrowLeftMovesBack = deck.state.slide === 2;
      const box = document.querySelector(`${A} textarea`);
      box?.focus();
      box?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      await settle();
      r.aTextFieldKeepsItsArrows = deck.state.slide === 2;
      box?.blur();
      document.querySelector(`${A} .dk-close`)?.click(); await settle();

      try { localStorage.removeItem('decklight-panel-dock:' + location.pathname); } catch {}
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
