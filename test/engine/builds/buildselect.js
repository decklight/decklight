// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · builds · buildselect, buildreselect
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // buildreselect: the page an effect write reloaded, which selects the third point again
    if (HARNESS_MODE === 'buildreselect') {
      try { sessionStorage.setItem('decklight-edit-reselect:' + location.pathname, JSON.stringify({ slide: 3, index: 1, path: [2], t: Date.now() })); } catch { /* fine */ }
      location.hash = '#/3/0';
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'buildselect' || mode === 'buildreselect') {
      // what waits behind a build (PRESENTING_EDITING): with the bar on it
      // is dimmed, not hidden, takes the click, and selecting it steps the
      // slide to the click that shows it; Build ▸ writes to the node
      // selected, and the page its write reloads selects it again
      await settle(); await settle();
      if (mode === 'buildselect') { deck.goto(3, 0); await settle(); }
      const sec = document.querySelector('.decklight-stage > section.active');
      const ul = sec?.querySelector('ul');
      const [, two, three] = [...(ul?.querySelectorAll('li') ?? [])];
      const deckEl = document.querySelector('.decklight');
      // no frames here, so no transition ever ends: read the styles as they land
      deckEl.classList.add('decklight-no-anim');
      if (mode === 'buildreselect') {
        await settle();
        r.keyTaken = sessionStorage.getItem('decklight-edit-reselect:' + location.pathname) === null;
        r.landsOnTheSlide = deck.state.slide === 3;
        r.stepsToShowIt = deck.state.step === 3;
        r.selectsThePoint = RT.selection()?.top === ul && RT.selection()?.node === three;
        r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
        sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
        return;
      }
      const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const bar = () => document.querySelector('.decklight-editbar');
      const rows = () => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')];
      const look = (el) => getComputedStyle(el);
      r.waitingIsPending = three?.getAttribute('data-build-state') === 'pending';
      r.waitingIsDimmed = deckEl.classList.contains('dl-show-waiting') && look(three).visibility === 'visible'
        && Math.abs(parseFloat(look(three).opacity) - 0.35) < 0.01;
      const box = three.getBoundingClientRect();
      r.waitingTakesTheClick = three.contains(document.elementFromPoint(box.left + 8, box.top + box.height / 2));
      click(three); await settle();
      r.selectsTheList = RT.selection()?.top === ul && ul.classList.contains('dl-selected');
      r.stepsToThePoint = deck.state.step === 3 && three.getAttribute('data-build-state') !== 'pending';
      // the bare default build: the menu says so, and its remove row sends null
      bar().querySelector('.eb-build').click(); await settle();
      const bare = rows().find((n) => n.textContent === '✓ the default build — remove it');
      r.defaultBuildNamed = !!bare;
      bare?.click(); await settle();
      const sent = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/build')).at(-1)?.body;
      // in place: the file is asked quietly, and the page counts its steps again where they stand
      r.removeSendsNull = sent()?.effect === null && sent()?.index === 1 && !('path' in (sent() ?? {})) && sent()?.quiet === true
        && !ul.hasAttribute('data-build') && !three.classList.contains('build-step') && deck._records[2]?.groups.length === 0;
      // a point selected on its own: Build ▸ is about it, and writes to it
      deck.goto(3, 0); await settle();
      RT.selectNode(two, { exact: true }); await settle();
      bar().querySelector('.eb-build').click(); await settle();
      r.pointHasNoBuildOfItsOwn = !rows().some((n) => n.textContent.startsWith('✓ '));
      rows().find((n) => n.textContent === 'zoom')?.click(); await settle();
      r.writesToThePoint = sent()?.effect === 'zoom' && sent()?.index === 1 && JSON.stringify(sent()?.path) === '[1]' && sent()?.tag === 'li'
        && two.getAttribute('data-build') === 'zoom' && deck._records[2]?.groups.length === 1;
      r.givenABuildItStaysShown = deck.state.step === 1 && two.getAttribute('data-build-state') !== 'pending';
      // a draw build carries more than marks: written the old way, and the page it reloads selects it again
      RT.selectNode(two, { exact: true }); await settle();
      bar().querySelector('.eb-build').click(); await settle();
      rows().find((n) => n.textContent === 'draw')?.click(); await settle();
      r.drawReloads = sent()?.effect === 'draw' && sent()?.quiet === undefined && two.getAttribute('data-build') === 'zoom'
        && JSON.parse(sessionStorage.getItem('decklight-edit-reselect:' + location.pathname) ?? 'null')?.path?.join() === '1';
      sessionStorage.removeItem('decklight-edit-reselect:' + location.pathname);
      // Animate ▸: a loop on what is selected, in place
      RT.selectNode(sec.querySelector('h2')); await settle();
      const ctxOn = (el) => { const b = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 5, clientY: b.top + 5 })); };
      ctxOn(sec.querySelector('h2')); await settle();
      rows().find((n) => n.textContent.startsWith('Animate ▸'))?.click(); await settle();
      r.animateListsTheLoops = rows().map((n) => n.textContent).join('|') === '← back|✓ none|pulse|float|shake|spin|blink|bounce|swing|glow|breathe';
      rows().find((n) => n.textContent === 'pulse')?.click(); await settle();
      r.animateWrites = sent()?.animate === 'pulse' && sent()?.index === 0 && sec.querySelector('h2').getAttribute('data-animate') === 'pulse';
      // presenting is unchanged: fullscreen hides the bar, and what waits is hidden again
      deck.goto(3, 0); await settle();
      deckEl.classList.add('decklight-no-anim');   // a rescan's own no-anim spell took the harness's off
      Object.defineProperty(document, 'fullscreenElement', { get: () => deckEl, configurable: true });
      document.dispatchEvent(new Event('fullscreenchange'));
      await settle();
      r.presentingHidesIt = !deckEl.classList.contains('dl-show-waiting') && two.getAttribute('data-build-state') === 'pending' && look(two).visibility === 'hidden' && look(two).opacity === '0';
      Object.defineProperty(document, 'fullscreenElement', { get: () => null, configurable: true });
      document.dispatchEvent(new Event('fullscreenchange'));
      await settle();
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
