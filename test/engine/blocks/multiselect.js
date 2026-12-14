// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · multiselect
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'multiselect') {
      // selecting several (PRESENTING_EDITING): ⇧-click adds and takes out,
      // a plain click and Esc go back to one; the menu, ⌫, ⌘D and ⌃⇧↑ act on
      // all of them, one write each through the routes' items form, in place;
      // the inspector says how many and offers only what applies to all
      await settle(); await settle();
      deck.goto(3, 0); await settle();
      const sec = document.querySelector('.decklight-stage > section.active');
      const $s = (c) => sec.querySelector(c);
      const click = (el, o = {}) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...o }));
      const all = () => RT.selectionAll?.() ?? [];
      const tops = () => all().map((t) => t.top.className.split(' ').find((c) => c.startsWith('ms-')) ?? t.top.tagName.toLowerCase()).join(',');
      const posts = (name) => CALLS.post.filter((q) => q.u.includes(`/deck/edit/element/${name}`));
      const last = (name) => posts(name).at(-1)?.body;
      const order = () => [...sec.children].map((c) => c.className.split(' ').find((x) => x.startsWith('ms-')) ?? c.tagName.toLowerCase()).filter((x) => x !== 'aside').join(',');
      const M = '.decklight-ctxmenu';
      const rowsText = () => [...document.querySelectorAll(`${M} .cm-row, ${M} .cm-head`)].map((x) => x.firstChild?.textContent ?? '');
      click($s('.ms-a'));
      click($s('.ms-c'), { shiftKey: true });
      click($s('.ms-b'), { shiftKey: true });
      r.shiftAdds = tops() === 'ms-a,ms-c,ms-b' && ['.ms-a', '.ms-b', '.ms-c'].every((c) => $s(c).classList.contains('dl-selected'));
      click($s('.ms-c'), { shiftKey: true });
      r.shiftTakesOut = tops() === 'ms-a,ms-b' && !$s('.ms-c').classList.contains('dl-selected');
      click($s('.ms-c'), { shiftKey: true });
      // the menu on one of them: only what applies to all
      $s('.ms-b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
      await settle();
      r.menuForAll = rowsText().join('|') === '3 selected|Colors…|Type…|Paste style|Move up|Move down|Turn into ▸|Duplicate|Remove';
      document.querySelector(M)?.click();
      // the inspector: how many, and only Info, Colors and Type
      press('i'); await settle(); await settle();
      const P = '.decklight-inspector';
      r.inspectorSaysHowMany = document.querySelector(`${P} .ins-name`)?.textContent === '3 selected'
        && [...document.querySelectorAll(`${P} .ins-tab`)].map((b) => b.dataset.tab).join() === 'info,colors,type';
      press('i'); await settle();
      // ⌃⇧↓: down together, one write, the page in the same order the file now has
      press('ArrowDown', { ctrlKey: true, shiftKey: true }); await settle(); await settle();
      r.moveDownOneWrite = posts('move').length === 1 && JSON.stringify(last('move')?.items.map((i) => i.index)) === '[1,2,3]' && last('move')?.dir === 1
        && order() === 'h2,ms-d,ms-a,ms-b,ms-c' && all().length === 3;
      // ⌘D: each copied after itself, the copies selected
      const mac = /mac/i.test(navigator.platform);
      press('d', { metaKey: mac, ctrlKey: !mac, code: 'KeyD' }); await settle(); await settle();
      r.duplicateOneWrite = posts('duplicate').length === 1 && last('duplicate')?.items.length === 3
        && order() === 'h2,ms-d,ms-a,ms-a,ms-b,ms-b,ms-c,ms-c' && all().length === 3 && all().every((t) => t.top.classList.contains('dl-selected'));
      // Esc: back to one
      press('Escape'); await settle();
      r.escBackToOne = all().length === 1;
      // ⌫ with several: all of them gone, one write
      const copies = [...sec.querySelectorAll('.ms-a, .ms-b, .ms-c')].filter((_, i) => i % 2 === 1);
      click(copies[0]); click(copies[1], { shiftKey: true }); click(copies[2], { shiftKey: true });
      press('Backspace'); await settle(); await settle();
      r.removeOneWrite = posts('remove').length === 1 && last('remove')?.items.length === 3 && last('remove')?.quiet === true
        && order() === 'h2,ms-d,ms-a,ms-b,ms-c' && all().length === 0;
      // a plain click after ⇧-clicks is one again
      click($s('.ms-a')); click($s('.ms-b'), { shiftKey: true }); click($s('.ms-c'));
      r.plainClickIsOne = tops() === 'ms-c' && !$s('.ms-a').classList.contains('dl-selected');
      // Paste style on several: the title's look copied, put on all three in one write
      $s('h2').style.color = 'rgb(200, 30, 30)';
      $s('h2').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); await settle();
      [...document.querySelectorAll(`${M} .cm-row`)].find((x) => x.firstChild?.textContent === 'Copy style')?.click(); await settle();
      click($s('.ms-a')); click($s('.ms-b'), { shiftKey: true }); click($s('.ms-c'), { shiftKey: true });
      $s('.ms-b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); await settle();
      [...document.querySelectorAll(`${M} .cm-row`)].find((x) => x.firstChild?.textContent === 'Paste style')?.click(); await settle(); await settle();
      r.pasteStyleOnAll = posts('style').length === 1 && last('style')?.items.length === 3
        && ['.ms-a', '.ms-b', '.ms-c'].every((c) => getComputedStyle($s(c)).color === 'rgb(200, 30, 30)');
      // Turn into ▸ › Bullets: the three paragraphs one list, their words as its points, one write
      $s('.ms-b').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); await settle();
      [...document.querySelectorAll(`${M} .cm-row`)].find((x) => x.firstChild?.textContent === 'Turn into ▸')?.click(); await settle();
      r.joinOffersListOrQuote = rowsText().join('|') === '← back|Bullets|Numbered|Quote';
      [...document.querySelectorAll(`${M} .cm-row`)].find((x) => x.firstChild?.textContent === 'Bullets')?.click(); await settle(); await settle();
      const j = posts('join').at(-1)?.body;
      r.joinOneWrite = posts('join').length === 1 && JSON.stringify(j?.items.map((i) => i.index)) === '[2,3,4]'
        && /^<ul>\n  <li>Alpha<\/li>\n  <li>Beta<\/li>\n  <li>Gamma<\/li>\n<\/ul>$/.test(j?.html ?? '');
      // the title among them: offered, greyed, with why
      click(sec.querySelector('h2')); click($s('.ms-a'), { shiftKey: true });
      $s('.ms-a').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })); await settle();
      [...document.querySelectorAll(`${M} .cm-row`)].find((x) => x.firstChild?.textContent === 'Turn into ▸')?.click(); await settle();
      r.titleKeepsItsHeading = [...document.querySelectorAll(`${M} .cm-row`)].filter((x) => x.classList.contains('cm-disabled')).length === 3;
      document.querySelector(M)?.click();
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
