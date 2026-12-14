// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · builds · buildpanel
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // Lists typed in like a document (PRESENTING_EDITING, list-session.js):
    // Enter makes the next point, Backspace at its start joins it back, Tab
    // and Shift-Tab nest it and take it out, Enter on an empty last point
    // ends the list; the whole session is ONE write of the list, built from
    // its source, and Esc gives every bit of it back.
    if (mode === 'buildpanel') {
      // the Builds tab (PRESENTING_EDITING): one row a click in play order,
      // what is there from the start above them, each row's beat or none,
      // the spare beats after; a row steps the slide and selects its point
      await settle(); await settle();
      deck.goto(3, 0); await settle();
      const P = '.decklight-inspector';
      const sec = document.querySelector('.decklight-stage > section.active');
      const [, two] = [...sec.querySelectorAll('li')];
      press('i'); await settle(); await settle();
      const tabIds = () => [...document.querySelectorAll(`${P} .ins-tab`)].map((b) => b.dataset.tab).join(',');
      r.tabWithNothingSelected = tabIds().split(',').includes('builds');
      document.querySelector(`${P} .ins-tab[data-tab="builds"]`)?.click(); await settle();
      const rows = () => [...document.querySelectorAll(`${P} .bl-row`)];
      const text = (sel) => document.querySelector(`${P} ${sel}`)?.textContent ?? '';
      r.oneRowAClick = rows().length === 5 && rows().map((x) => x.value).join() === '1,2,3,4,5';
      r.fromTheStart = text('.bl-start .bl-text') === 'Three · Intro line here';
      r.namesWhatArrives = rows().slice(0, 3).map((x) => x.querySelector('.bl-label')?.textContent).join('|') === 'Start from the audience|One idea per slide|Three'
        && rows().slice(0, 3).every((x) => x.querySelector('.bl-fx')?.textContent === 'fade-up');
      // the code block's line steps are rows of their own, owned by the block
      r.codeLinesOwnedByTheirBlock = rows().slice(3).map((x) => `${x.querySelector('.bl-fx')?.textContent} ${x.querySelector('.bl-label')?.textContent}`).join('|') === 'code lines 1|code lines 2';
      r.beatsPaired = rows().map((x) => x.querySelector('.bl-beat')?.textContent).join('|') === 'The audience first.|no beat|Third one.|Code one.|Code two.'
        && !!rows()[1].querySelector('.bl-nobeat');
      r.spareBeatAfter = text('.bl-extra .bl-head') === 'beat 6' && text('.bl-extra .bl-text') === 'A spare beat.';
      r.footCounts = text('.bl-foot') === 'notes: 6 beats · 5 clicks';
      r.noRowOnAtStart = !document.querySelector(`${P} .bl-on`);
      rows()[1].querySelector('.bl-go').click(); await settle(); await settle();
      r.rowStepsTheSlide = deck.state.slide === 3 && deck.state.step === 2;
      r.rowSelectsItsPoint = RT.selection()?.node === two;
      r.tabStaysWithASelection = document.querySelector(`${P} .ins-tab[data-tab="builds"]`)?.getAttribute('aria-selected') === 'true'
        || document.querySelector(`${P} .ins-tab[data-tab="builds"]`)?.classList.contains('ins-on') === true;
      r.rowMarkedOn = rows()[1]?.classList.contains('bl-on') && rows()[0]?.classList.contains('bl-past');
      // the keys move the slide: the mark follows
      deck.next(); await settle();
      r.markFollowsTheKeys = deck.state.step === 3 && rows()[2]?.classList.contains('bl-on');
      // a code row selects its block
      rows()[4].querySelector('.bl-go').click(); await settle(); await settle();
      r.codeRowSelectsTheBlock = deck.state.step === 5 && RT.selection()?.top === sec.querySelector('pre');
      r.infoHasNoBuildsRow = !document.querySelector(`${P} dd[data-key="builds"]`);
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
