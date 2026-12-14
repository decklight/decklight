// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · overviewedit, overviewplain
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'overviewedit' || mode === 'overviewplain') {
      // The overview rearranges the deck in write mode (engine.js
      // ovEditable): tools on every cell, a drag that moves a slide, keys
      // on the selected cell — each the slide route, one undo entry. With
      // no edit server (overviewplain) it is the picture it always was.
      await settle();                       // /deck/ping, when there is one
      try { sessionStorage.removeItem('decklight-overview-open:' + location.pathname); } catch { /* fine */ }
      press('o');
      await settle();
      const grid = () => document.querySelector('.decklight-overview-grid');
      const cells = () => [...(grid()?.querySelectorAll('.ov-cell') ?? [])];
      const ops = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/slide')).map((c) => c.body);
      r.overviewOpens = !!grid() && cells().length === deck.state.totalSlides;
      if (mode === 'overviewplain') {
        r.noToolsWithoutAServer = !grid().classList.contains('ov-editable') && !cells().some((c) => c.querySelector('.ov-tools'))
          && !cells().some((c) => c.draggable);
        press('Delete');
        await settle();
        r.deleteDoesNothing = ops().length === 0 && !!grid();
        press('Escape');
        r.PASS = r.overviewOpens && r.noToolsWithoutAServer && r.deleteDoesNothing;
        sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
        return;
      }
      r.cellsCarryTools = grid().classList.contains('ov-editable')
        && cells().every((c) => c.draggable && c.querySelector('.ov-new') && c.querySelector('.ov-duplicate') && c.querySelector('.ov-delete'));
      // + on the second cell: the kinds every door to a new slide offers,
      // opened there, the common one ready; a pick is a new slide after 2,
      // and the overview is to come back
      cells()[1].querySelector('.ov-new').click();
      await settle();
      const kinds = () => document.querySelector('.decklight-ctxmenu .cm-list[aria-label="New slide"]');
      // at the + (shown on hover; a synthetic click has none, so the cell's own corner)
      const plus = ((b) => (b.width ? b : cells()[1].getBoundingClientRect()))(cells()[1].querySelector('.ov-new').getBoundingClientRect());
      const card = document.querySelector('.decklight-ctxmenu .cm-card')?.getBoundingClientRect();
      r.plusOpensTheKinds = !!kinds() && kinds().querySelector('.cm-row.cm-selected')?.textContent === 'Title and bullets' && ops().length === 0
        && !!card && Math.abs(card.left - plus.left) < 40 && Math.abs(card.top - plus.bottom) < 40;
      press('ArrowDown'); press('Enter');
      await settle();
      r.plusAddsAfterThatSlide = ops().at(-1)?.op === 'new' && ops().at(-1)?.slide === 2 && ops().at(-1)?.kind === 'text'
        && !kinds() && !document.querySelector('.decklight-stage [contenteditable="true"]');
      r.toolClickDoesNotLeaveTheOverview = !!grid();
      r.overviewComesBackAfterTheReload = sessionStorage.getItem('decklight-overview-open:' + location.pathname) === '1';
      // a drag: cell 1 dropped on the right half of cell 3 lands at 3
      const drag = (from, onto, side) => {
        const a = cells()[from], b = cells()[onto];
        const rect = b.getBoundingClientRect();
        const x = side === 'after' ? rect.right - 2 : rect.left + 2;
        a.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true }));
        b.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: x, clientY: rect.top + 5 }));
        const marked = b.classList.contains(side === 'after' ? 'ov-drop-after' : 'ov-drop-before');
        b.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: x, clientY: rect.top + 5 }));
        a.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true }));
        return marked;
      };
      const n = ops().length;
      r.dragShowsWhereItLands = drag(0, 2, 'after');
      r.dragMovesTheSlide = ops().length === n + 1 && ops().at(-1).op === 'move' && ops().at(-1).slide === 1 && ops().at(-1).to === 3;
      // dropped before an earlier cell: 4 onto the left half of 2 lands at 2
      drag(3, 1, 'before');
      r.dragBackwards = ops().at(-1).op === 'move' && ops().at(-1).slide === 4 && ops().at(-1).to === 2;
      // onto its own place, nothing is asked
      const m = ops().length;
      drag(1, 0, 'after');
      r.dropInPlaceAsksNothing = ops().length === m;
      // the selected cell from the keyboard: Delete, N, D
      press('ArrowRight');
      press('Delete');
      await settle();
      r.deleteKeyDeletesTheSelected = ops().at(-1).op === 'delete' && ops().at(-1).slide === ovSelected() + 1;
      const selected = ovSelected();
      press('n');
      await settle();
      r.nKeyOpensTheKinds = !!kinds() && ops().at(-1).op === 'delete';
      press('Enter');
      await settle();
      r.nKeyAddsAfterTheSelected = ops().at(-1).op === 'new' && ops().at(-1).slide === selected + 1 && ops().at(-1).kind === 'bullets';
      press('d');
      await settle();
      r.dKeyDuplicatesTheSelected = ops().at(-1).op === 'duplicate' && ops().at(-1).slide === ovSelected() + 1;
      r.undoEntryEach = ops().every((o) => Number.isInteger(o.slide));
      press('Escape');
      r.PASS = r.overviewOpens && r.cellsCarryTools && r.plusOpensTheKinds && r.plusAddsAfterThatSlide && r.toolClickDoesNotLeaveTheOverview
        && r.overviewComesBackAfterTheReload && r.dragShowsWhereItLands && r.dragMovesTheSlide && r.dragBackwards
        && r.dropInPlaceAsksNothing && r.deleteKeyDeletesTheSelected && r.nKeyOpensTheKinds && r.nKeyAddsAfterTheSelected && r.dKeyDuplicatesTheSelected;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
