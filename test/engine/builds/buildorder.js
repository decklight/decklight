// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · builds · buildorder
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'buildorder') {
      // the order (PRESENTING_EDITING): a row dragged plays elsewhere and
      // nothing on the slide moves; dropped onto a row it arrives with it;
      // split and With previous do the same without a drag; the file's own
      // order again leaves no data-build-order; a step added later is flagged
      await settle(); await settle();
      deck.goto(3, 0); await settle();
      const P = '.decklight-inspector';
      const sec = document.querySelector('.decklight-stage > section.active');
      const ul = sec.querySelector('ul');
      const [a, b, c] = [...ul.querySelectorAll('li')];
      press('i'); await settle(); await settle();
      document.querySelector(`${P} .ins-tab[data-tab="builds"]`)?.click(); await settle();
      const rows = () => [...document.querySelectorAll(`${P} .bl-row`)];
      const labels = () => rows().map((x) => [...x.querySelectorAll('.bl-label')].map((l) => l.textContent).join('+')).join('|');
      const orders = () => CALLS.post.filter((q) => q.u.includes('/deck/edit/slide/builds'));
      const last = () => orders().at(-1)?.body;
      const clicks = () => deck._records[2]?.groups.length;
      const drag = (from, to, where) => {
        const dt = new DataTransfer();
        const box = to.getBoundingClientRect();
        const y = where === 'before' ? box.top + 1 : where === 'after' ? box.bottom - 1 : box.top + box.height / 2;
        from.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        to.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
        to.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientY: y }));
        from.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      };
      const domOrder = () => [...ul.children].map((li) => li.textContent).join('|');
      const onSlide = domOrder();
      r.startsInFileOrder = labels() === 'Start from the audience|One idea per slide|Three|lines 1|lines 2';
      // the third point dragged above the first
      drag(rows()[2], rows()[0], 'before'); await settle(); await settle();
      r.dragWritesEveryStep = JSON.stringify(last()?.groups) === JSON.stringify([[{ index: 2, path: [2], tag: 'li' }], [{ index: 2, path: [0], tag: 'li' }], [{ index: 2, path: [1], tag: 'li' }], [{ index: 3, tag: 'pre', count: 2 }]])
        && last()?.quiet === true;
      r.playsFirst = labels() === 'Three|Start from the audience|One idea per slide|lines 1|lines 2' && c.getAttribute('data-build-order') === '1';
      r.nothingMovedOnTheSlide = domOrder() === onSlide;
      deck.goto(3, 1); await settle();
      r.presentsFirst = c.getAttribute('data-build-state') === 'current' && a.getAttribute('data-build-state') === 'pending';
      deck.goto(3, 0); await settle();
      // the second point dropped onto the first: one click
      drag(rows()[2], rows()[1], 'onto'); await settle(); await settle();
      r.dropOntoArrivesWith = labels() === 'Three|Start from the audience+One idea per slide|lines 1|lines 2' && clicks() === 4
        && a.getAttribute('data-build-order') === b.getAttribute('data-build-order');
      // split: each on its own click again
      rows()[1].querySelector('.bl-split')?.click(); await settle(); await settle();
      r.splitApart = labels() === 'Three|Start from the audience|One idea per slide|lines 1|lines 2' && clicks() === 5;
      // With previous, no drag
      rows()[2].querySelector('.bl-with-prev')?.click(); await settle(); await settle();
      r.withPrevious = labels() === 'Three|Start from the audience+One idea per slide|lines 1|lines 2';
      r.codeRowsKeepWithTheirBlock = !rows()[2].draggable && !rows()[2].querySelector('.bl-with-prev');
      rows()[1].querySelector('.bl-split')?.click(); await settle(); await settle();
      // back as the slide has it: no order left in the file
      drag(rows()[0], rows()[2], 'after'); await settle(); await settle();
      r.fileOrderLeavesNothing = labels() === 'Start from the audience|One idea per slide|Three|lines 1|lines 2'
        && last()?.groups.every((g) => g.length === 1) && !sec.querySelector('[data-build-order]');
      // an order written, then a point added that has none: flagged, not hidden
      drag(rows()[2], rows()[0], 'before'); await settle(); await settle();
      const d = document.createElement('li'); d.textContent = 'A new point'; ul.append(d);
      deck.refreshSlide(sec, { scan: true }); await settle(); await settle();
      r.addedPointFlagged = rows().some((x) => x.classList.contains('bl-unplaced') && /A new point/.test(x.textContent) && /no place in the order/.test(x.textContent));
      r.othersKeepTheirPlace = rows()[0]?.querySelector('.bl-label')?.textContent === 'Three';
      r.oneWriteEach = orders().length === 7;
      // a table that builds (#1187): each body row a row of the tab, named by
      // its cells' first words read apart, and Build ▸'s click moves for a cell's row
      const tbl = document.createElement('table');
      tbl.setAttribute('data-build', '');
      tbl.innerHTML = '<thead><tr><th>Risk</th><th>Bound</th></tr></thead><tbody><tr><td>Tools fail</td><td>Retry budget</td></tr><tr><td>Models guess</td><td>Schema checks</td></tr></tbody>';
      sec.insertBefore(tbl, sec.querySelector(':scope > aside'));
      deck.refreshSlide(sec, { scan: true }); await settle(); await settle();
      r.tableRowsNamedApart = /Tools fail Retry budget/.test(labels()) && /Models guess Schema checks/.test(labels()) && !/failRetry/.test(labels());
      const [tr1, tr2] = tbl.querySelectorAll('tbody tr');
      const moves = RT.buildEdit.clickMoves(tr2.querySelector('td'));
      r.cellMenuIsItsRows = moves?.el === tr2 && typeof moves.withPrevious === 'function' && moves.ownClick === null
        && RT.buildEdit.clickMoves(tr1.querySelector('td'))?.el === tr1;
      r.headerIsNoStep = RT.buildEdit.clickMoves(tbl.querySelector('th')) === null;
      tbl.remove(); deck.refreshSlide(sec, { scan: true }); await settle();
      r.PASS =Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
