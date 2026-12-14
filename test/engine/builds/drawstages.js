// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · builds · drawstages
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'drawstages') {
      // a stroke drawn in stages (PRESENTING_EDITING): a staged stroke's
      // stages are rows of their own; a selected stroke is cut in even
      // stages and given a pace, written (a draw build reloads the page)
      await settle(); await settle();
      deck.goto(3, 0); await settle();
      const P = '.decklight-inspector';
      const sec = document.querySelector('.decklight-stage > section.active');
      const [long, short] = [...sec.querySelectorAll('svg > path')];
      const writes = () => CALLS.post.filter((q) => q.u.includes('/deck/edit/element/build'));
      const last = () => writes().at(-1)?.body;
      press('i'); await settle(); await settle();
      document.querySelector(`${P} .ins-tab[data-tab="builds"]`)?.click(); await settle();
      const rows = () => [...document.querySelectorAll(`${P} .bl-row`)];
      r.stagesAreRows = rows().map((x) => `${x.querySelector('.bl-fx')?.textContent} ${x.querySelector('.bl-label')?.textContent}`).join('|') === 'draw a shape|stroke to stop 1|stroke to stop 2';
      RT.selectNode(long, { exact: true }); await settle();
      const stages = document.querySelector(`${P} .bl-stages`);
      const pace = document.querySelector(`${P} .bl-pace`);
      r.offeredOnAStroke = stages?.value === '1' && pace?.value === '' && [...pace.options].map((o) => o.textContent).join() === 'default,slow,fast';
      stages.value = '3'; stages.dispatchEvent(new Event('change')); await settle();
      r.threeEvenStages = last()?.drawStops === '0.333 0.667 1' && JSON.stringify(last()?.path) === '[0]' && last()?.tag === 'path' && last()?.index === 1;
      r.aDrawWriteReloads = last()?.quiet === undefined
        && JSON.parse(sessionStorage.getItem('decklight-edit-reselect:' + location.pathname) ?? 'null')?.path?.join() === '0';
      sessionStorage.removeItem('decklight-edit-reselect:' + location.pathname);
      RT.selectNode(short, { exact: true }); await settle();
      r.readsItsStages = document.querySelector(`${P} .bl-stages`)?.value === '2';
      const p2 = document.querySelector(`${P} .bl-pace`);
      p2.value = '600'; p2.dispatchEvent(new Event('change')); await settle();
      r.paceWritten = last()?.drawSpeed === 600 && JSON.stringify(last()?.path) === '[1]';
      const s2 = document.querySelector(`${P} .bl-stages`);
      s2.value = '1'; s2.dispatchEvent(new Event('change')); await settle();
      r.oneStageTakesItOff = last()?.drawStops === null;
      sessionStorage.removeItem('decklight-edit-reselect:' + location.pathname);
      // a stop placed by a click on the stroke: a quarter of the way along it
      RT.selectNode(long, { exact: true }); await settle();
      const at = (f) => { const m = long.getScreenCTM(); const x = 10 + 280 * f; return { x: m.a * x + m.c * 15 + m.e, y: m.b * x + m.d * 15 + m.f }; };
      const downAt = (p) => long.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, button: 0 }));
      const nWrites = writes().length;
      document.querySelector(`${P} .bl-place-stop`)?.click(); await settle();
      r.placingAsksWhere = document.documentElement.classList.contains('dl-placing-stop');
      press('Escape'); await settle();
      downAt(at(0.25)); await settle();
      r.escPlacesNothing = !document.documentElement.classList.contains('dl-placing-stop') && writes().length === nWrites;
      RT.selectNode(long, { exact: true }); await settle();
      document.querySelector(`${P} .bl-place-stop`)?.click(); await settle();
      downAt(at(0.25)); await settle(); await settle();
      r.clickPlacesAStop = writes().length === nWrites + 1 && last()?.drawStops === '0.25 1' && JSON.stringify(last()?.path) === '[0]';
      sessionStorage.removeItem('decklight-edit-reselect:' + location.pathname);
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
