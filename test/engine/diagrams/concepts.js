// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · diagrams · concepts
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // a diagram naming a concept on a shape and on a group (SVG_DIAGRAMS, #718)
    if (HARNESS_MODE === 'concepts') {
      for (const [k, v] of Object.entries({ '--d-fill-1': '#141c33', '--d-fill-2': '#1a2a44', '--d-fill-3': '#223355', '--d-fill-4': '#2a4466', '--d-fill-5': '#335577', '--d-fill-6': '#446688', '--accent': '#5ee6c0' })) document.querySelector('.decklight').style.setProperty(k, v);
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Concepts</h2>
        <svg viewBox="0 0 800 200" width="800" aria-label="two concept boxes">
          <g class="cc-group" data-concept="agent"><rect class="cc-agent" x="40" y="40" width="220" height="120"/><text class="cc-agent-text" x="150" y="108">Agent</text></g>
          <rect class="cc-plain" x="300" y="40" width="220" height="120" fill="var(--d-fill-2)"/>
          <g><rect class="cc-tools" data-concept="tools" x="560" y="40" width="200" height="120"/><text x="660" y="108">Tools</text></g>
        </svg>
      </section>`);
    }
  },
  // the options Decklight.init is given; the first test that holds wins
  options: () => (
    // one concept pinned by the deck, the other left to its name (concepts)
    HARNESS_MODE === 'concepts'
      ? { concepts: { tools: 4 } }
    : undefined),
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'concepts') {
      // Concept colours (SVG_DIAGRAMS, #718): what is pinned — the menu's
      // Concept ▸ names a shape's concept and takes it off, by the FILE's
      // path to the element that carries it; the colour card's Fill side
      // says a concept shape is the deck's and offers the detach; the
      // palette's Concept colors… lists every concept with its slot, a
      // digit pins one and the deck repaints at once, before the server
      // answers, and goes back when it refuses; and a pin made on another
      // page arrives as an event and repaints without a reload.
      const M = '.decklight-ctxmenu', ROW = '.cm-row', E = '.decklight-concepts', C = '.decklight-colorpicker';
      const q = (s) => document.querySelector(s);
      const rows = () => [...document.querySelectorAll(`${M} ${ROW}`)].map((x) => x.textContent);
      const rowNamed = (label) => [...document.querySelectorAll(`${M} ${ROW}`)].find((x) => x.textContent === label);
      const rightClick = (el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
      // the menu and the card write in place now, one batch for any number of shapes
      const lastConceptWrite = () => { const b = CALLS.post.filter((c) => c.u.includes('/deck/edit/element/concept')).pop()?.body; return b?.items ? { ...b.items[0], concept: b.concept, n: b.items.length, quiet: b.quiet } : b; };
      await settle();
      deck.goto(5);
      await settle();
      press('e');
      const agent = q('.cc-agent'); const plain = q('.cc-plain'); const tools = q('.cc-tools');
      r.paintedOnLoad = agent.style.fill === 'var(--d-fill-' + ((() => { let h = 5381; for (const c of 'agent') h = ((h * 33) ^ c.charCodeAt(0)) >>> 0; return 1 + (h % 6); })()) + ')'
        && tools.style.fill === 'var(--d-fill-4)' && plain.style.fill === 'var(--d-fill-2)';   // the plain one keeps its own token (the nesting pass writes it back as style)

      // the menu: a concept shape offers Concept ▸, with its own name marked and the deck's others listed
      rightClick(q('.cc-agent-text'));
      await settle();
      r.menuOffersConcept = rows().includes('Concept ▸') && rows().includes('Colors…');
      rowNamed('Concept ▸').click();
      r.submenu = rows().includes('● agent') && rows().includes('○ tools') && rows().includes('New concept…') && rows().includes('none (detach)') && rows().includes('Edit concepts…');
      rowNamed('none (detach)').click();
      await settle();
      const detach = lastConceptWrite();
      // the holder is the GROUP, not the rect the label sits on: path [0] below the svg, tag g
      r.detachPostsTheHolder = detach?.slide === 5 && detach.index === 1 && detach.concept === null && detach.tag === 'g' && JSON.stringify(detach.path) === '[0]';
      r.detachIsInPlace = !q('.cc-group').hasAttribute('data-concept');
      q('.cc-group').setAttribute('data-concept', 'agent');   // back, for the menus below
      // Edit concepts… at the foot of the submenu: the concept list, opened on this shape's concept
      rightClick(q('.cc-tools'));
      await settle();
      rowNamed('Concept ▸').click();
      r.editRowLast = rows().at(-1) === 'Edit concepts…';
      rowNamed('Edit concepts…').click();
      await settle();
      r.editOpensTheList = !!q('.decklight-concepts') && !q(M)
        && q('.decklight-concepts .cc-row.narr-sel')?.dataset.name === 'tools';
      press('Escape');
      await settle();
      r.editListCloses = !q('.decklight-concepts');
      // a plain shape offers Concept ▸ too: the deck's names, none marked, and a typed new one
      rightClick(plain);
      await settle();
      rowNamed('Concept ▸').click();
      r.plainSubmenu = rows().includes('○ agent') && rows().includes('○ tools') && !rows().includes('none (detach)');
      rowNamed('New concept…').click();
      const input = q(`${M} .cm-input input`);
      r.inputRow = !!input && document.activeElement === input;
      input.value = 'data';
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle();
      const named = lastConceptWrite();
      r.newNamePostsTheShape = named?.concept === 'data' && named.tag === 'rect' && JSON.stringify(named.path) === '[1]' && !q(M);

      // Colors… on a concept shape: the Fill side is a notice and a detach, Stroke and Text still pick
      rightClick(tools);
      await settle();
      rowNamed('Colors…').click();
      await settle();
      r.fillIsANotice = !!q(`${C} .cp-notice`) && /“tools” concept/.test(q(`${C} .cp-notice`).textContent) && !q(`${C} .cp-swatch`);
      q(`${C} .cp-side [data-id="stroke"]`).click();
      r.strokeStillPicks = !!q(`${C} .cp-swatch`) && !q(`${C} .cp-notice`);
      q(`${C} .cp-side [data-id="fill"]`).click();
      // the notice's Concept colors…: the list, at this shape's concept, over the inspector, and Escape back to it
      r.noticeOffersTheList = !!q(`${C} .cp-notice .cp-concept-colors`) && !/→ Concept colors…/.test(q(`${C} .cp-notice`).textContent);
      q(`${C} .cp-concept-colors`)?.click();
      await settle();
      r.noticeOpensTheList = q(`${E} .cc-row.narr-sel`)?.dataset.name === 'tools';
      press('Escape');
      await settle();
      r.listClosesToTheInspector = !q(E) && !!q(`${C} .cp-notice`);
      // the Concept row's edit…, last: the same list, at the same concept
      r.rowEditLast = q(`${C} .cp-concepts`)?.lastElementChild?.classList.contains('cp-concept-edit') ?? false;
      q(`${C} .cp-concept-edit`)?.click();
      await settle();
      r.rowEditOpensTheList = q(`${E} .cc-row.narr-sel`)?.dataset.name === 'tools';
      press('Escape');
      await settle();
      // the Info tab: the concept's name is a link into the list
      q('.decklight-inspector .ins-tab[data-tab="info"]').click();
      await settle();
      const infoConcept = q('.decklight-inspector dd[data-key="concept"] .ins-act');
      r.infoNamesALink = infoConcept?.textContent === 'tools';
      infoConcept?.click();
      await settle();
      r.infoOpensTheList = q(`${E} .cc-row.narr-sel`)?.dataset.name === 'tools';
      press('Escape');
      await settle();
      q('.decklight-inspector .ins-tab[data-tab="colors"]').click();
      await settle();
      q(`${C} .cp-detach`).click();
      await settle();
      const viaCard = lastConceptWrite();
      r.cardDetaches = viaCard?.concept === null && viaCard.tag === 'rect' && JSON.stringify(viaCard.path) === '[2,0]' && viaCard.quiet === true;
      // in place: the three writes above changed this page's diagram; put it back for the list below
      q('.cc-group').setAttribute('data-concept', 'agent'); tools.setAttribute('data-concept', 'tools'); plain.removeAttribute('data-concept');
      // a plain shape's card is the palette it always was
      rightClick(plain);
      await settle();
      rowNamed('Colors…').click();
      await settle();
      r.plainCardUnchanged = !!q(`${C} .cp-swatch`) && !q(`${C} .cp-notice`);
      // its Info tab says none, as a link to the Colors tab, where the Concept row gives it one
      q('.decklight-inspector .ins-tab[data-tab="info"]').click();
      await settle();
      const none = q('.decklight-inspector dd[data-key="concept"] .ins-act');
      r.infoNoneIsALink = none?.textContent === 'none';
      none?.click();
      await settle();
      r.infoNoneGoesToColors = q('.decklight-inspector .ins-tab[data-tab="colors"]')?.getAttribute('aria-selected') === 'true' && !!q(`${C} .cp-concept-row`);
      press('Escape');

      // the palette's Concept colors…: every concept, its slot, its shape count
      press('/');
      for (const ch of 'concept') press(ch);
      await settle();
      const palRows = [...document.querySelectorAll('.decklight-palette .pal-row')];
      const found = palRows.find((n) => /Concept colors…/.test(n.textContent));
      r.paletteRow = !!found;
      for (let i = 0; found && i < palRows.indexOf(found); i++) press('ArrowDown');
      press('Enter');
      await settle();
      const listRows = () => [...document.querySelectorAll(`${E} .cc-row:not(.cc-new)`)];
      r.listsEveryConcept = listRows().map((x) => x.dataset.name).join(',') === 'agent,tools'
        && /1 shape · slide 5 · fill \d by its name/.test(listRows()[0].textContent) && /1 shape · slide 5 · pinned to fill 4/.test(listRows()[1].textContent)
        && listRows()[1].querySelector('.cc-slot[data-slot="4"][aria-pressed="true"]') !== null;
      // a digit pins the selected concept: the deck repaints at once, and the write is quiet with this page named
      press('3');
      r.repaintsAtOnce = agent.style.fill === 'var(--d-fill-3)';
      await settle();
      const pinned = CALLS.post.filter((c) => c.u.includes('/deck/edit/concepts')).pop()?.body;
      r.pinPostsTheMap = JSON.stringify(pinned?.concepts) === JSON.stringify({ tools: 4, agent: 3 }) && pinned.quiet === true && typeof pinned.from === 'string' && pinned.from.length > 0;
      r.listFollows = /pinned to fill 3/.test(listRows()[0].textContent) && q(E) !== null;
      // the server refuses: the repaint goes back, the list with it
      press('6');
      r.refusedRepaintsFirst = agent.style.fill === 'var(--d-fill-6)';
      await settle(); await settle();
      r.refusedGoesBack = agent.style.fill === 'var(--d-fill-3)' && /pinned to fill 3/.test(listRows()[0].textContent);
      // 0 takes the pin off: back to the name's own slot
      press('ArrowDown'); press('0');
      await settle();
      const unpinned = CALLS.post.filter((c) => c.u.includes('/deck/edit/concepts')).pop()?.body;
      r.zeroUnpins = JSON.stringify(unpinned?.concepts) === JSON.stringify({ agent: 3 }) && /by its name/.test(listRows()[1].textContent);
      press('Escape');
      r.escapeCloses = !q(E);

      // a pin made on ANOTHER page: the event repaints here, no reload
      window.__es.emit('concepts', { concepts: { agent: 5, tools: 2 }, from: 'another-page' });
      await settle();
      r.eventRepaints = agent.style.fill === 'var(--d-fill-5)' && tools.style.fill === 'var(--d-fill-2)' && CALLS.post.filter((c) => c.u.includes('/deck/edit/concepts')).length === 3;

      r.PASS = r.paintedOnLoad && r.menuOffersConcept && r.submenu && r.detachPostsTheHolder && r.detachIsInPlace
        && r.editRowLast && r.editOpensTheList && r.editListCloses && r.plainSubmenu && r.inputRow
        && r.newNamePostsTheShape && r.fillIsANotice && r.strokeStillPicks && r.cardDetaches && r.plainCardUnchanged
        && r.noticeOffersTheList && r.noticeOpensTheList && r.listClosesToTheInspector && r.rowEditLast && r.rowEditOpensTheList
        && r.infoNamesALink && r.infoOpensTheList && r.infoNoneIsALink && r.infoNoneGoesToColors
        && r.paletteRow && r.listsEveryConcept && r.repaintsAtOnce && r.pinPostsTheMap && r.listFollows
        && r.refusedRepaintsFirst && r.refusedGoesBack && r.zeroUnpins && r.escapeCloses && r.eventRepaints;
    }
    return true;
  },
});
