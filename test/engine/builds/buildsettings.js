// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · builds · buildsettings
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'buildsettings') {
      // the Builds tab's settings (PRESENTING_EDITING): each written in
      // place, quietly, one write each: a row's effect, a point taken off
      // its click, the list all at once and back, a step added and removed
      await settle(); await settle();
      deck.goto(3, 0); await settle();
      const P = '.decklight-inspector';
      const sec = document.querySelector('.decklight-stage > section.active');
      const ul = sec.querySelector('ul');
      const [one, two] = [...ul.querySelectorAll('li')];
      const intro = sec.querySelector('p');
      press('i'); await settle(); await settle();
      document.querySelector(`${P} .ins-tab[data-tab="builds"]`)?.click(); await settle();
      const rows = () => [...document.querySelectorAll(`${P} .bl-row`)];
      const writes = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/build'));
      const last = () => writes().at(-1)?.body;
      const groups = () => deck._records[2]?.groups.length;
      // at the panel's docked width, and at its narrowest, a row reads: what
      // arrives keeps room for its words, and its effect, its beat and its
      // tools are not drawn over it or over one another (#1172)
      const reads = () => rows().length > 0 && rows().every((row) => {
        const parts = ['.bl-fx', '.bl-label', '.bl-beat', '.bl-tools'].map((q) => row.querySelector(q)?.getBoundingClientRect());
        const hit = (x, y) => x.left < y.right - 0.5 && y.left < x.right - 0.5 && x.top < y.bottom - 0.5 && y.top < x.bottom - 0.5;
        const label = row.querySelector('.bl-label');
        const em = parseFloat(getComputedStyle(label).fontSize);
        const lines = parts[1].height / (parseFloat(getComputedStyle(label).lineHeight) || em * 1.3);
        return parts.every(Boolean) && parts[1].width + 1 >= Math.min(4 * em, label.scrollWidth) && lines < 2.5
          && parts.every((x, i) => parts.every((y, j) => j <= i || !hit(x, y)));
      });
      // the harness's window is too small for the docked 360px: the tab is given the
      // width it has in one (360 less the panel's and the tab's margins), then in 320
      const tab = document.querySelector(`${P} .ins-builds`);
      tab.style.width = '308px';
      r.rowsReadAtTheDockedWidth = reads();
      tab.style.width = '268px';
      r.rowsReadAtTheNarrowest = reads();
      tab.style.width = '';
      // a row's effect: the same list as Build ▸, the one it has chosen
      const pick = rows()[0].querySelector('.bl-pick');
      r.pickerListsTheEffects = [...(pick?.options ?? [])].map((o) => o.value).join() === 'fade,fade-up,fade-down,zoom,pop,draw,highlight,none' && pick?.value === 'fade-up';
      pick.value = 'zoom'; pick.dispatchEvent(new Event('change')); await settle();
      r.effectWrittenToThePoint = last()?.effect === 'zoom' && JSON.stringify(last()?.path) === '[0]' && last()?.tag === 'li' && last()?.quiet === true
        && one.getAttribute('data-build') === 'zoom' && one.getAttribute('data-build-style') === 'zoom';
      r.rowsFollow = rows()[0]?.querySelector('.bl-pick')?.value === 'zoom';
      // ✕ on a point of the list: there from the start
      rows()[1].querySelector('.bl-remove').click(); await settle();
      r.pointStays = last()?.stay === true && JSON.stringify(last()?.path) === '[1]' && two.hasAttribute('data-build-stay') && groups() === 4
        && !two.classList.contains('build-step');
      // the list selected: all at once, then one step per item again
      RT.selectNode(ul, { exact: true }); await settle();
      const radios = () => [...document.querySelectorAll(`${P} .bl-radio`)];
      r.listOffersBoth = radios().map((x) => x.value).join() === 'each,once' && radios()[0].checked;
      radios()[1].checked = true; radios()[1].dispatchEvent(new Event('change')); await settle();
      r.wholeListOnce = last()?.self === true && last()?.index === 2 && !('path' in last()) && ul.hasAttribute('data-build-self') && groups() === 4;   // the list one click; the point given its own zoom keeps its own
      radios()[0].checked = true; radios()[0].dispatchEvent(new Event('change')); await settle();
      r.perItemAgain = last()?.self === false && !ul.hasAttribute('data-build-self') && groups() === 4;
      // the point kept back, selected: its box is ticked, and unticking puts it back on its click
      RT.selectNode(two, { exact: true }); await settle();
      const stay = document.querySelector(`${P} .bl-stay`);
      r.stayTicked = stay?.checked === true;
      stay.checked = false; stay.dispatchEvent(new Event('change')); await settle();
      r.backOnItsClick = last()?.stay === false && !two.hasAttribute('data-build-stay') && groups() === 5;
      // the intro line has no build: a step added, then removed
      RT.selectNode(intro, { exact: true }); await settle();
      document.querySelector(`${P} .bl-add`)?.click(); await settle();
      r.stepAdded = last()?.effect === '' && last()?.index === 1 && intro.hasAttribute('data-build') && intro.getAttribute('data-build') === '' && groups() === 6;
      r.addedShown = intro.getAttribute('data-build-state') !== 'pending';
      RT.selectNode(intro, { exact: true }); await settle();
      document.querySelector(`${P} .bl-drop`)?.click(); await settle();
      r.stepRemoved = last()?.effect === null && !intro.hasAttribute('data-build') && !intro.classList.contains('build-step') && groups() === 5;
      r.oneWriteEach = writes().length === 7;
      r.noReload = !CALLS.post.some((c) => c.u.includes('/deck/edit/element/effect'));
      // a token along a wire (BUILD_ENTRANCES, travel): its row names the nodes its wire
      // joins, and has its pace, its arrival and repeat in place of an effect; ✕ takes its element off
      RT.selectNode(null); await settle();
      sec.insertAdjacentHTML('beforeend', `<svg class="bt-svg" viewBox="0 0 300 100" width="300"><rect data-node="orders" x="0" y="30" width="60" height="40"/>`
        + `<rect data-node="agent" x="240" y="30" width="60" height="40"/><line data-from="orders" data-to="agent" data-wire="orders-agent" x1="60" y1="50" x2="240" y2="50" stroke="#888" stroke-width="2"/>`
        + `<g class="bt-step" data-build="travel" data-along-wire="orders-agent"></g></svg>`);
      deck.refreshSlide(sec, { scan: true, relayout: false }); await settle();
      const travelRow = () => rows().find((x) => x.querySelector('.bl-fx')?.textContent === 'travel ·');
      const tStep = sec.querySelector('.bt-step');
      r.travelRowNamed = travelRow()?.querySelector('.bl-label')?.textContent === 'orders → agent' && !travelRow()?.querySelector('.bl-pick');
      const arrive = travelRow()?.querySelector('.bl-arrive');
      r.travelArrivals = [...(arrive?.options ?? [])].map((o) => o.value).join() === 'fade,stay,pulse' && arrive?.value === 'fade';
      arrive.value = 'pulse'; arrive.dispatchEvent(new Event('change')); await settle();
      r.travelArriveWritten = last()?.arrive === 'pulse' && last()?.tag === 'g' && tStep.getAttribute('data-arrive') === 'pulse';
      const trip = travelRow()?.querySelector('.bl-trip');
      trip.value = '600'; trip.dispatchEvent(new Event('change')); await settle();
      r.travelPaceWritten = last()?.travelMs === 600 && tStep.getAttribute('data-travel-ms') === '600';
      const loop = travelRow()?.querySelector('.bl-repeat');
      loop.checked = true; loop.dispatchEvent(new Event('change')); await settle();
      r.travelRepeatWritten = last()?.repeat === true && tStep.hasAttribute('data-travel-repeat');
      const before = groups();
      travelRow()?.querySelector('.bl-remove')?.click();
      for (let k = 0; k < 20 && tStep.isConnected; k++) await settle();
      const removed = CALLS.post.filter((c) => c.u.includes('/deck/edit/element/remove')).at(-1)?.body;
      r.travelRemoved = removed?.tag === 'g' && Array.isArray(removed?.path) && !tStep.isConnected && groups() === before - 1 && !sec.querySelector('.travel-token');
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
