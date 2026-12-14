// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · listkeys, listplain, tablekeys, tablemenu, listmove, neworderpoint
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'listkeys' || mode === 'listplain' || mode === 'tablekeys' || mode === 'tablemenu' || mode === 'listmove' || mode === 'neworderpoint') {
      await settle();
      deck.goto(3, mode === 'listkeys' ? 2 : mode === 'listmove' ? 3 : 0);
      await settle();
      const sec = document.querySelector('.decklight-stage > section.active');
      const host = () => document.activeElement;
      const key = (k, o = {}) => host().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
      const dbl = (el) => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      const caretAt = (node, off) => {
        const rg = document.createRange(); rg.setStart(node, off); rg.collapse(true);
        const sel = getSelection(); sel.removeAllRanges(); sel.addRange(rg);
      };
      const caretEnd = (el) => { const rg = document.createRange(); rg.selectNodeContents(el); rg.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(rg); };
      // the words before the caret in `el`
      const caretText = (el) => { const sel = getSelection(); if (!sel.rangeCount || !el.contains(sel.anchorNode)) return null; const rg = document.createRange(); rg.selectNodeContents(el); rg.setEnd(sel.anchorNode, sel.anchorOffset); return rg.toString(); };
      const type = (t) => document.execCommand('insertText', false, t);
      const writes = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/content'));
      const hint = () => document.querySelector('.dl-edit-hint')?.textContent ?? null;
      const said = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent);
      if (mode === 'neworderpoint') {
        // a point added to a list whose order was written gets its place in
        // the order: right after the point before it, every other step where it was
        const ul = sec.querySelector('ul');
        const [one] = ul.querySelectorAll('li');
        dbl(one); await settle(); await settle();
        caretEnd(one);
        key('Enter'); await settle();
        type('New');
        key('Enter', { metaKey: true, ctrlKey: true }); await settle(); await settle(); await settle();
        const orders = CALLS.post.filter((q) => q.u.includes('/deck/edit/slide/builds'));
        const fresh = [...ul.querySelectorAll('li')].find((li) => li.textContent === 'New');
        r.contentSaved = writes().length === 1;
        r.orderWrittenOnce = orders.length === 1 && orders[0].body.quiet === true;
        // the list is One, New, Two on the slide; it plays Two, One, New: the new point right after One, the others where the author put them
        r.placedAfterThePointBefore = JSON.stringify(orders[0]?.body.groups) === JSON.stringify([[{ index: 1, path: [2], tag: 'li' }], [{ index: 1, path: [0], tag: 'li' }], [{ index: 1, path: [1], tag: 'li' }]]);
        r.thePageHasItsKey = fresh?.getAttribute('data-build-order') === '3' && ul.children[2].getAttribute('data-build-order') === '1' && ul.children[0].getAttribute('data-build-order') === '2';
        const rec = deck._records[2];
        r.playsAfterOne = rec?.groups.length === 3 && rec.steps[rec.groups[2][0]]?.el === fresh;
        r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
        sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
        return;
      }
      if (mode === 'listmove') {
        // Control-Shift-↑ / ↓ moves the point being typed in among its own
        // list's points, its sublist with it, in the same session: one write
        const ul = sec.querySelector('ul');
        const tops = () => [...ul.children].filter((n) => n.tagName === 'LI').map((li) => li.firstChild.textContent.trim());
        const one = ul.children[0];
        const chord = (k) => key(k, { ctrlKey: true, shiftKey: true });
        dbl(one);
        await settle(); await settle();
        r.hintNamesTheMove = /· (⌃⇧↑↓|Ctrl\+Shift\+↑↓) move ·/.test(hint() ?? '');
        caretAt(one.firstChild, 1);
        chord('ArrowDown');
        await settle();
        r.downSwapsWithTheNext = JSON.stringify(tops()) === '["Two","One","Three"]';
        r.sublistTravelsWithItsPoint = ul.children[0].querySelector('ul li')?.textContent === 'Two a' && !one.querySelector('ul');
        r.typingStaysInIt = host() === one && one.isContentEditable && caretText(one) === 'O';
        chord('ArrowDown');
        await settle();
        r.downAgain = JSON.stringify(tops()) === '["Two","Three","One"]';
        chord('ArrowDown');
        await settle();
        r.lastSaysSo = JSON.stringify(tops()) === '["Two","Three","One"]' && said().some((t) => /already the last point/.test(t));
        chord('ArrowUp');
        await settle();
        r.upSwapsWithThePrevious = JSON.stringify(tops()) === '["Two","One","Three"]' && host() === one;
        key('ArrowUp');
        await settle();
        r.bareArrowIsTheCaret = JSON.stringify(tops()) === '["Two","One","Three"]';
        r.nothingWrittenYet = writes().length === 0;
        key('Enter', { metaKey: true, ctrlKey: true });
        await settle(); await settle();
        const w = writes();
        r.oneWrite = w.length === 1;
        r.theMarkup = w[0]?.body.html === '<ul data-build>\n  <li>Two\n    <ul>\n      <li>Two a</li>\n    </ul>\n  </li>\n  <li>One</li>\n  <li>Three</li>\n</ul>';
        const rec = deck._records[2];
        r.buildsFollowTheOrder = !!rec && rec.steps[rec.groups[0][0]]?.el?.firstChild?.textContent.trim() === 'Two';
        r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
        sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
        return;
      }
      if (mode === 'listkeys') {
        const ul = sec.querySelector('ul');
        const items = () => [...ul.querySelectorAll('li')];
        const [alpha, beta] = items();
        dbl(alpha);
        await settle(); await settle();
        r.hintSaysWhatEnterDoes = /^⏎ new point · ⇥ indent · ⇧⇥ outdent · (⌃⇧↑↓|Ctrl\+Shift\+↑↓) move · (⌘⏎|Ctrl\+⏎) keep · Esc cancel$/.test(hint() ?? '');
        // Enter inside the emphasis: the words after the caret start the next point, the <strong> cut in two
        caretAt(alpha.querySelector('strong').firstChild, 2);
        key('Enter');
        await settle();
        r.enterSplits = items().length === 3 && items()[0] === alpha && alpha.innerHTML === 'Alpha <strong>bo</strong>'
          && items()[1].innerHTML === '<strong>ld</strong> tail';
        r.caretOnTheNewPoint = host() === items()[1] && items()[1].isContentEditable && !alpha.isContentEditable && caretText(items()[1]) === '';
        r.nothingWrittenYet = writes().length === 0;
        key('Backspace');
        await settle();
        r.backspaceJoins = items().length === 2 && alpha.innerHTML === 'Alpha <strong>bold</strong> tail' && host() === alpha && caretText(alpha) === 'Alpha bo';
        // a press on another point moves the typing there, in the same session
        beta.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
        await settle();
        r.pressMovesTheTyping = host() === beta && beta.isContentEditable && !alpha.isContentEditable && writes().length === 0;
        caretEnd(beta);
        key('Enter');
        await settle();
        const gamma = items()[2];
        r.enterAtTheEndMakesAnEmptyPoint = items().length === 3 && host() === gamma && gamma.textContent === '';
        type('Gamma');
        key('Tab');
        await settle();
        r.tabNests = gamma.parentElement.tagName === 'UL' && gamma.parentElement.parentElement === beta && host() === gamma && caretText(gamma) === 'Gamma';
        r.nestedHintStays = /^⏎ new point/.test(hint() ?? '');
        key('Tab', { shiftKey: true });
        await settle();
        r.shiftTabOutdents = gamma.parentElement === ul && !beta.querySelector('ul') && host() === gamma && caretText(gamma) === 'Gamma';
        key('Tab');
        await settle();
        key('Enter');
        await settle();
        const fresh = host();
        r.enterInANestedPoint = fresh !== gamma && fresh.parentElement === gamma.parentElement && fresh.textContent === '';
        // empty and last in a sublist: out to the top level, as a document does
        key('Enter');
        await settle();
        r.emptyNestedEnterOutdents = host() === fresh && fresh.parentElement === ul && fresh.previousElementSibling === beta;
        type('Delta');
        key('Enter');
        await settle();
        r.stillOneSession = writes().length === 0 && items().length === 5;
        // an empty last point goes, and the session ends: ONE write, the whole list
        key('Enter');
        await settle(); await settle(); await settle();
        const w = writes();
        r.oneWrite = w.length === 1;
        r.theMarkup = w[0]?.body.html === '<ul data-build>\n  <li>Alpha <strong>bold</strong> tail</li>\n  <li>Beta\n    <ul>\n      <li>Gamma</li>\n    </ul>\n  </li>\n  <li>Delta</li>\n</ul>';
        r.addressedAndQuiet = w[0]?.body.slide === 3 && w[0]?.body.index === 1 && w[0]?.body.quiet === true && typeof w[0]?.body.from === 'string';
        r.noBrowserJunk = !!w[0] && !/<br|&nbsp;|style=|contenteditable|<div|dl-editing|build-step|data-build=""/.test(w[0].body.html);
        r.editingEnded = !ul.querySelector('[contenteditable="true"]') && hint() === null && items().length === 4 && items()[3].textContent === 'Delta';
        // the slide's builds scanned again: Delta is a step of its own, shown; the notes' [click]s one short, said once
        r.newPointIsABuild = deck._records[2].groups.length === 3 && items()[3].classList.contains('build-step') && deck.state.step === 3;
        r.saysTheClicksNoLongerMatch = said().filter((t) => /2 \[click\] markers, 3 build clicks/.test(t)).length === 1;
        // Esc gives the whole session back: nothing written, the very same elements, their words
        const before = items();
        dbl(alpha);
        await settle(); await settle();
        caretAt(alpha.firstChild, 2);
        key('Enter'); await settle();
        key('Tab'); await settle();
        type('junk');
        key('Escape'); await settle();
        r.escapeGivesItAllBack = writes().length === 1 && items().length === 4 && items().every((li, i) => li === before[i])
          && alpha.innerHTML === 'Alpha <strong>bold</strong> tail' && !alpha.querySelector('ul') && !ul.querySelector('[contenteditable]');
        // ⌘⏎ keeps, mid-list
        dbl(items()[3]);
        await settle(); await settle();
        type(' more');
        key('Enter', { metaKey: true });
        await settle(); await settle();
        r.cmdEnterKeeps = writes().length === 2 && /\n  <li>Delta more<\/li>\n<\/ul>$/.test(writes()[1].body.html) && items().length === 4;
        r.mismatchSaidOnlyOnce = said().filter((t) => /\[click\] markers/.test(t)).length === 1;
      }
      if (mode === 'listplain') {
        // a list this editor cannot cut (a point holding a paragraph): the old edit, Enter keeps
        const two = sec.querySelectorAll('li')[1];
        dbl(two);
        await settle(); await settle();
        r.plainHint = hint() === '⏎ keep · Esc cancel';
        type(' more');
        key('Tab');
        r.tabStaysOnThePage = host() === two && two.isContentEditable;
        key('Enter');
        await settle(); await settle();
        const w = writes();
        r.enterKeeps = w.length === 1 && w[0].body.html.includes('<li>Two more</li>') && w[0].body.html.includes('<p>A paragraph</p>')
          && sec.querySelectorAll('li').length === 2 && !two.isContentEditable;
      }
      if (mode === 'tablekeys') {
        const table = sec.querySelector('table');
        const rows = () => [...table.querySelectorAll('tr')];
        const [ada, engineer] = rows()[1].children;
        dbl(ada);
        await settle();
        r.hintSaysTab = hint() === '⇥ next cell · ⏎ keep · Esc cancel';
        type(' L.');
        key('Tab');
        r.tabMovesToTheNextCell = host() === engineer && engineer.isContentEditable && !ada.isContentEditable && writes().length === 0;
        // its words selected, as a spreadsheet does: typing replaces them
        r.tabSelectsTheCellsWords = String(window.getSelection()) === 'Engineer';
        key('Tab', { shiftKey: true });
        r.shiftTabMovesBack = host() === ada && ada.textContent === 'Ada L.';
        key('Tab');
        key('Tab');
        r.tabInTheLastCellAddsARow = rows().length === 3 && host() === rows()[2].children[0] && rows()[2].children.length === 2 && writes().length === 0;
        type('Grace');
        key('Tab');
        type('Admiral');
        key('Enter');
        await settle(); await settle();
        const w = writes();
        r.oneWrite = w.length === 1;
        r.theMarkup = w[0]?.body.html === '<table>\n  <tr><th>Name</th><th>Role</th></tr>\n  <tr><td>Ada L.</td><td>Engineer</td></tr>\n  <tr><td>Grace</td><td>Admiral</td></tr>\n</table>';
        r.addressedAndQuiet = w[0]?.body.slide === 3 && w[0]?.body.index === 1 && w[0]?.body.quiet === true;
        r.shownAsTheFileHasIt = rows().length === 3 && rows()[2].textContent === 'GraceAdmiral' && !table.querySelector('[contenteditable], br');
        // Esc: the row Tab added and the words go, nothing written
        dbl(rows()[2].children[0]);
        await settle();
        type('X');
        key('Tab'); key('Tab');
        r.escapeBefore = rows().length === 4;
        key('Escape');
        await settle();
        r.escapeGivesItBack = rows().length === 3 && rows()[2].children[0].textContent === 'Grace' && writes().length === 1;
      }
      if (mode === 'tablemenu') {
        const M = '.decklight-ctxmenu';
        const table = sec.querySelector('table');
        const cell = (r0, c0) => [...table.querySelectorAll('tr')][r0].children[c0];
        const rightClick = (el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
        const rowsText = () => [...document.querySelectorAll(`${M} .cm-row`)].map((x) => x.firstChild?.textContent ?? '');
        const clickRow = (label) => [...document.querySelectorAll(`${M} .cm-row`)].find((x) => x.textContent === label)?.click();
        // the six are under Table ▸, the one contextual row a cell's menu has
        const run = async (r0, c0, label) => { rightClick(cell(r0, c0)); clickRow('Table ▸'); clickRow(label); await settle(); await settle(); return writes()[writes().length - 1]?.body; };
        rightClick(cell(1, 1));
        // one Table ▸ row at the top level, just above Slide ▸; the six behind it
        const top = rowsText();
        r.oneTableRow = top.indexOf('Table ▸') === top.length - 2 && !top.includes('Add row above');
        clickRow('Table ▸');
        const t = rowsText();
        r.menuOffersTheSix = t[0] === '← back'
          && t.slice(1, 7).join('|') === 'Add row above|Add row below|Add column left|Add column right|Delete row|Delete column';
        // then its look: a column's alignment, the header row (ticked: this one has one); no Even widths before a width is set
        r.menuOffersTheLook = t.slice(7).join('|') === 'Align column left|Align column center|Align column right|✓ Header row';
        document.querySelector(M)?.click();
        rightClick(sec.querySelector('h2'));
        r.notOnAHeading = !rowsText().includes('Table ▸');
        document.querySelector(M)?.click();
        let b = await run(1, 1, 'Add row below');
        r.addRowBelow = b?.html === '<table>\n  <tr><th>Name</th><th>Role</th></tr>\n  <tr><td>Ada</td><td>Engineer</td></tr>\n  <tr><td></td><td></td></tr>\n</table>'
          && b.quiet === true && table.querySelectorAll('tr').length === 3 && !document.querySelector(M);
        b = await run(1, 0, 'Add row above');
        r.addRowAbove = b?.html === '<table>\n  <tr><th>Name</th><th>Role</th></tr>\n  <tr><td></td><td></td></tr>\n  <tr><td>Ada</td><td>Engineer</td></tr>\n  <tr><td></td><td></td></tr>\n</table>'
          && table.querySelectorAll('tr').length === 4;
        b = await run(0, 1, 'Add column right');
        r.addColumnRight = b?.html === '<table>\n  <tr><th>Name</th><th>Role</th><th></th></tr>\n  <tr><td></td><td></td><td></td></tr>\n  <tr><td>Ada</td><td>Engineer</td><td></td></tr>\n  <tr><td></td><td></td><td></td></tr>\n</table>'
          && table.querySelectorAll('tr')[0].children.length === 3 && table.querySelectorAll('tr')[0].children[2].tagName === 'TH';
        b = await run(2, 0, 'Add column left');
        r.addColumnLeft = /^<table>\n  <tr><th><\/th><th>Name<\/th>/.test(b?.html ?? '') && cell(2, 1).textContent === 'Ada';
        b = await run(1, 0, 'Delete row');
        r.deleteRow = b?.html === '<table>\n  <tr><th></th><th>Name</th><th>Role</th><th></th></tr>\n  <tr><td></td><td>Ada</td><td>Engineer</td><td></td></tr>\n  <tr><td></td><td></td><td></td><td></td></tr>\n</table>'
          && table.querySelectorAll('tr').length === 3 && cell(1, 1).textContent === 'Ada';
        b = await run(0, 0, 'Delete column');
        r.deleteColumn = b?.html === '<table>\n  <tr><th>Name</th><th>Role</th><th></th></tr>\n  <tr><td>Ada</td><td>Engineer</td><td></td></tr>\n  <tr><td></td><td></td><td></td></tr>\n</table>'
          && cell(0, 0).textContent === 'Name';
        r.eachOneWrite = writes().length === 6 && !said().some((x) => /reloading|not changed/.test(x));
        // a column aligned right: every cell of it, the header's too, and the menu ticks it
        b = await run(1, 1, 'Align column right');
        r.alignRight = b?.html === '<table>\n  <tr><th>Name</th><th style="text-align: right">Role</th><th></th></tr>\n  <tr><td>Ada</td><td style="text-align: right">Engineer</td><td></td></tr>\n  <tr><td></td><td style="text-align: right"></td><td></td></tr>\n</table>'
          && getComputedStyle(cell(1, 1)).textAlign === 'right';
        rightClick(cell(0, 1)); clickRow('Table ▸');
        r.alignTicked = rowsText().includes('✓ Align column right');
        document.querySelector(M)?.click();
        // the header row off, then on again
        b = await run(1, 0, '✓ Header row');
        r.headerOff = /^<table>\n  <tr><td>Name<\/td><td style="text-align: right">Role<\/td><td><\/td><\/tr>/.test(b?.html ?? '') && cell(0, 0).tagName === 'TD';
        b = await run(1, 0, 'Header row');
        r.headerOn = /^<table>\n  <thead><tr><th>Name<\/th><th style="text-align: right">Role<\/th><th><\/th><\/tr><\/thead>/.test(b?.html ?? '')
          && cell(0, 0).tagName === 'TH' && !!table.querySelector(':scope > thead');
        // the first column's edge dragged narrower: one write, a share of the table
        const c0 = cell(1, 0);
        const box = c0.getBoundingClientRect();
        const tw = table.getBoundingClientRect().width;
        const pe = (type, el, x) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, clientX: x, clientY: box.top + box.height / 2 }));
        pe('pointermove', c0, box.right - 1);
        r.edgeShowsTheCursor = document.querySelector('.decklight').classList.contains('dl-col-edge');
        pe('pointerdown', c0, box.right - 1);
        pe('pointermove', c0, box.right - 1 - tw * 0.1);
        pe('pointerup', c0, box.right - 1 - tw * 0.1);
        await settle(); await settle();
        b = writes().at(-1)?.body;
        const pct = Number(/<col style="width: (\d+)%">/.exec(b?.html ?? '')?.[1]);
        r.dragSetsTheWidth = writes().length === 10 && /^<table>\n  <colgroup><col style="width: \d+%"><col><col><\/colgroup>\n  <thead>/.test(b?.html ?? '')
          && Math.abs(pct - Math.round(((box.width - tw * 0.1) / tw) * 100)) <= 1;
        // Even widths, offered now, takes it off
        rightClick(cell(1, 1)); clickRow('Table ▸');
        r.evenOffered = rowsText().includes('Even widths');
        clickRow('Even widths'); await settle(); await settle();
        b = writes().at(-1)?.body;
        r.evenWidths = !/colgroup/.test(b?.html ?? 'colgroup') && !table.querySelector('colgroup');
      }
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
