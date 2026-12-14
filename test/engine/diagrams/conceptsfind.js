// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · diagrams · conceptsfind
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // three diagrams, no concept yet: "Agent" twice in two colours, its label in
    // a group on one slide and beside it on another; "Other" twice in two colours
    if (HARNESS_MODE === 'conceptsfind') {
      for (const [k, v] of Object.entries({ '--d-fill-1': '#141c33', '--d-fill-2': '#1a2a44', '--d-fill-3': '#223355', '--d-fill-4': '#2a4466', '--d-fill-5': '#335577', '--d-fill-6': '#446688', '--accent': '#5ee6c0' })) document.querySelector('.decklight').style.setProperty(k, v);
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `
        <section><h2>Ask</h2><svg viewBox="0 0 800 200" width="800">
          <g><rect class="fa1" x="40" y="40" width="220" height="120" style="fill: var(--d-fill-1)"/><text class="fa1-text" x="150" y="108">Agent</text></g>
          <g><rect class="ft1" x="300" y="40" width="220" height="120" style="fill: var(--d-fill-2)"/><text x="410" y="108">Tools</text></g>
          <rect class="fo1" x="560" y="40" width="200" height="120" style="fill: var(--d-fill-4)"/><text x="660" y="108">Other</text>
        </svg></section>
        <section><h2>Answer</h2><svg viewBox="0 0 800 200" width="800">
          <rect class="fa2" x="40" y="40" width="220" height="120" style="fill: var(--d-fill-3)"/><text x="150" y="108">agent</text>
          <rect class="fo2" x="560" y="40" width="200" height="120" style="fill: var(--d-fill-5)"/><text x="660" y="108">Other</text>
        </svg></section>
        <section><h2>No diagram</h2><p>Words.</p></section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'conceptsfind') {
      // Concepts, easy to find and to attach (SVG_DIAGRAMS): the Colors tab's
      // Concept row, the look-alikes offered after one, the list's slides and
      // its boxes, ←/→ to the slides it is on, pick mode, New concept…, and
      // Check deck… suggesting a label that recurs in two colours.
      const q = (s) => document.querySelector(s);
      const C = '.decklight-colorpicker', E = '.decklight-concepts', K = '.decklight-choice';
      const writes = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/concepts')).map((c) => c.body);
      const rightClick = (el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
      const menuRow = (label) => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((x) => x.textContent === label);
      await settle();
      deck.goto(5);
      await settle();
      press('e');
      // 1 · the Colors tab offers a concept on a plain shape: no names yet, so + new
      rightClick(q('.fa1'));
      await settle();
      menuRow('Colors…').click();
      await settle();
      r.colorsTabHasConceptRow = !!q(`${C} .cp-concept-row`) && !!q(`${C} .cp-concept-row .cp-new`) && !q(`${C} .cp-concept-row .cp-on`);
      q(`${C} .cp-new`).click();
      const nameBox = q(`${C} .cp-concept-name`);
      r.newIsATextBox = !!nameBox && document.activeElement === nameBox;
      nameBox.value = 'agent';
      nameBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle(); await settle();
      const first = writes()[0];
      r.attachWritesInPlace = first?.concept === 'agent' && first.items.length === 1 && first.items[0].slide === 5 && first.items[0].tag === 'rect' && first.quiet === true
        && q('.fa1').getAttribute('data-concept') === 'agent' && /var\(--d-fill-\d\)/.test(q('.fa1').style.fill);
      // 2 · the look-alike on slide 6 is offered: same words, other case, label beside the box
      r.lookAlikeOffered = !!q(K) && /the other “Agent” boxes/.test(q(`${K} .narr-head`)?.textContent ?? '')
        && /1 other shape on slide 6 says “Agent” too/.test(q(K).textContent);
      q(`${K} .narr-row`).click();
      await settle(); await settle();
      const second = writes()[1];
      r.lookAlikeAttached = second?.concept === 'agent' && second.items.length === 1 && second.items[0].slide === 6 && q('.fa2').getAttribute('data-concept') === 'agent';
      // the Colors tab follows: agent pressed, none offered
      r.chipPressed = q(`${C} .cp-concept-row .cp-on`)?.textContent === 'agent' && [...document.querySelectorAll(`${C} .cp-concept-chip`)].some((b) => b.textContent === 'none');
      // the Info tab names it
      q('.decklight-inspector .ins-tab[data-tab="info"]')?.click();
      await settle();
      r.infoNamesTheConcept = q('.decklight-inspector dd[data-key="concept"] .ins-value')?.textContent === 'agent';
      escapeUntilClosed('.decklight-inspector');

      // the palette row, found by what people call it
      press('/');
      for (const ch of 'colour by meaning') press(ch);
      r.paletteFindsIt = /^Concept colors…/.test(q('.decklight-palette .pal-row') ? palName(q('.decklight-palette .pal-row')) : '');
      press('Enter');
      await settle();
      // 4 · where it lives: its slides on the row, its shapes here boxed, → to the next slide it is on
      const row = () => q(`${E} .cc-row[data-name="agent"]`);
      r.rowNamesItsSlides = /2 shapes · slides 5, 6/.test(row()?.textContent ?? '');
      r.boxesItsShapesHere = document.querySelectorAll('.dl-concept-outline').length === 1;
      press('ArrowRight');
      await new Promise((ok) => setTimeout(ok, 550));
      r.arrowVisitsTheNextSlide = deck.state.slide === 6 && !!q(E) && document.querySelectorAll('.dl-concept-outline').length === 1;
      press('ArrowRight');
      await new Promise((ok) => setTimeout(ok, 550));
      r.arrowWrapsAround = deck.state.slide === 5;

      // 3 · pick mode: ⏎ on the row, a click puts a shape in, a second takes it out
      press('Enter');
      await settle();
      r.pickModeBar = q(E)?.classList.contains('cc-picking') && /picking shapes for agent/.test(q(`${E} .cc-pickbar`)?.textContent ?? '');
      q('.ft1').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle(); await settle();
      r.clickPutsItIn = writes()[2]?.concept === 'agent' && q('.ft1').getAttribute('data-concept') === 'agent' && /3 shapes/.test(q(`${E} .cc-pickbar`)?.textContent ?? '');
      q('.ft1').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle(); await settle();
      r.secondClickTakesItOut = writes()[3]?.concept === null && !q('.ft1').hasAttribute('data-concept');
      press('Escape');
      await settle();
      r.escBackToTheList = !!q(`${E} .cc-row`) && !q(E).classList.contains('cc-picking');
      // New concept…: N, a name, ⏎, and straight into picking it
      press('n');
      await settle();
      const newBox = q(`${E} .cc-new-name`);
      r.newConceptRow = !!newBox;
      newBox.value = 'tools';
      newBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle();
      r.newConceptPicks = /picking shapes for tools/.test(q(`${E} .cc-pickbar`)?.textContent ?? '');
      press('Escape'); press('Escape');
      await settle();
      r.escapeCloses = !q(E);

      // 5 · Check deck… suggests "Other": two slides, two colours, no concept
      press('/');
      for (const ch of 'check deck') press(ch);
      press('Enter');
      await settle();
      const hint = [...document.querySelectorAll('.decklight-deckcheck .dc-row')].find((x) => x.dataset.rule === 'concept-suggestion');
      r.suggestsTheRecurringLabel = !!hint && hint.classList.contains('dc-hint')
        && /“Other” is on slides 5 and 6 in 2 colours: make it the “other” concept/.test(hint.querySelector('.dc-msg')?.textContent ?? '')
        // the row's fix is what makes it (PRESENTING_EDITING), in the words of what it will do
        && hint.querySelector('.dc-fix')?.textContent === 'Make “other” the concept'
        // every hint row is counted as a suggestion (a diagram with no build is a hint too)
        && new RegExp(` · ${document.querySelectorAll('.decklight-deckcheck .dc-hint').length} suggestions?( · \\d+ with a fix)?$`).test(q('.decklight-deckcheck .dc-heading')?.textContent ?? '');
      r.agentNoLongerSuggested = ![...document.querySelectorAll('.decklight-deckcheck .dc-row')].some((x) => /“Agent”/.test(x.textContent));
      hint.querySelector('.dc-fix').click();
      await settle(); await settle(); await settle();
      const accepted = writes().at(-1);
      // one in-place write; the panel stays, and the row goes with the finding
      r.acceptingAttachesThemAll = accepted?.concept === 'other' && accepted.items.length === 2
        && q('.fo1').getAttribute('data-concept') === 'other' && q('.fo2').getAttribute('data-concept') === 'other' && !q(K);
      r.panelStaysAndRowGoes = !!q('.decklight-deckcheck')
        && ![...document.querySelectorAll('.decklight-deckcheck .dc-row')].some((x) => x.dataset.rule === 'concept-suggestion');

      r.PASS = Object.values(r).every((v) => v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
