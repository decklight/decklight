// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · addcolumn
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    // moving things within a slide: three more slides, only for the modes
    // that move things (every other mode counts on four): one to reorder, one
    // with builds, one with something live on it that a move cannot follow
    // addcolumn: a comparison slide in two columns, and one whose columns are bare blocks
    if (HARNESS_MODE === 'addcolumn') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `
        <section data-layout="split"><h2>Before and after</h2><div class="ac-l"><h3>Before</h3><ul><li>point</li><li>point</li></ul></div><div class="ac-r"><h3>After</h3><ul><li>point</li><li>point</li></ul></div><aside class="notes"><p>Say it.</p></aside></section>
        <section data-layout="split"><h2>Bare</h2><ul class="ac-bare"><li>one</li><li>two</li></ul><p class="ac-p">beside it</p></section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'addcolumn') {
      // Adding lands where the selection is (PRESENTING_EDITING, Adding
      // content): on a two-column slide, with a column selected, Add puts
      // the new block inside that column and the slide keeps its pair; with
      // a block inside the column selected, the page says which, and the
      // new one goes after it; two columns there are refused in the server's
      // words; a column the server had to wrap reloads onto the new block.
      await settle(); await settle();
      const deckEl = document.querySelector('.decklight');
      let reloads = 0;
      deckEl.addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const bar = () => document.querySelector('.decklight-editbar');
      const click = (el) => el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const pick = (label) => click([...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => n.textContent === label));
      const active = () => document.querySelector('.decklight-stage > section.active');
      const inserts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/insert')).map((c) => c.body);
      const toastSays = (re) => [...document.querySelectorAll('.decklight-toast')].some((n) => re.test(n.textContent));
      const add = async (label) => { click(bar().querySelector('.eb-add')); await settle(); pick(label); await settle(); await settle(); };
      const stopTyping = async () => {
        document.querySelector('[contenteditable="true"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await settle();
        press('Escape'); await settle();
      };
      deck.goto(5, 0); await settle();
      const left = active().querySelector('.ac-l');
      const right = active().querySelector('.ac-r');
      // the left column selected (a click on its heading selects the column), Add ▾ › Text
      click(left.querySelector('h3')); await settle();
      r.columnSelected = RT.selection()?.top === left && RT.selection()?.node === left;
      await add('Text');
      const sent = inserts().at(-1);
      r.askedForTheColumn = sent?.slide === 5 && sent?.index === 1 && !sent?.path && sent?.kind === 'text';
      const p = left.querySelector(':scope > p');
      r.landsInsideTheColumn = !!p && [...left.children].indexOf(p) === 2 && !active().querySelector(':scope > p');
      r.slideKeepsItsPair = [...active().querySelectorAll(':scope > div')].length === 2 && !right.classList.contains('split-footer')
        && !left.classList.contains('split-footer');
      r.newBlockSelectedAndTyped = RT.selection()?.node === p && RT.selection()?.top === left && !!p?.isContentEditable;
      await stopTyping();
      // a block inside the column picked (the breadcrumb's way): the page says which, and the new one goes after it
      RT.selectNode(right.querySelector('h3'), { exact: true }); await settle();
      await add('Heading');
      const inner = inserts().at(-1);
      r.saysWhichBlock = inner?.index === 2 && JSON.stringify(inner?.path) === '[0]';
      const h3s = [...right.querySelectorAll(':scope > h3')];
      r.landsAfterThatBlock = h3s.length === 2 && h3s[1].textContent === 'Heading' && right.children[1] === h3s[1];
      await stopTyping();
      // two columns with a column selected: refused, in the server's words, nothing added
      click(left.querySelector('h3')); await settle();
      const before = active().children.length;
      await add('Two columns');
      r.twoColumnsRefused = toastSays(/do not go inside a column/) && active().children.length === before;
      press('Escape'); await settle();
      // a bare column: the server wraps it, and the page reloads onto the new block
      deck.goto(6, 0); await settle();
      click(active().querySelector('.ac-bare li')); await settle();
      await add('Text');
      let handed = null;
      try { handed = JSON.parse(sessionStorage.getItem('decklight-add-select:' + location.pathname) ?? 'null'); } catch { /* none */ }
      r.wrappedReloadsOntoIt = reloads === 1 && handed?.slide === 6 && handed?.index === 1 && JSON.stringify(handed?.path) === '[1]';
      try { sessionStorage.removeItem('decklight-add-select:' + location.pathname); } catch { /* fine */ }
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
