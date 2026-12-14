// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · sources · inspectortabs
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // the inspector (I): a slide that clips, and one with shapes to select —
    // an SVG node, grey text on white just under AA, an image with no alt
    if (HARNESS_MODE === 'inspector' || HARNESS_MODE === 'inspectortabs' || HARNESS_MODE === 'slidesettings' || HARNESS_MODE === 'slidemorph') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Tall</h2>
        <ul>${Array.from({ length: 40 }, (_, i) => `<li>line ${i + 1}</li>`).join('')}</ul></section>
        <section><h2>Shapes</h2>
        <svg viewBox="0 0 400 100" width="400" class="ins-svg"><g class="node"><rect x="10" y="10" width="120" height="60" fill="#224"/><text x="30" y="45" fill="#fff" font-size="24">API</text></g></svg>
        <p class="ins-grey" style="font-size:16px;color:#777;background:#fff">quiet grey</p>
        <img class="ins-img" alt="" width="40" height="40" src="data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='4'/%3E">
        </section>`);
      document.querySelectorAll('.decklight > section')[2].innerHTML = `<h2>Three</h2>
        <ul data-build><li>first</li><li>second</li></ul>
        <aside class="notes"><p>Intro.</p><p>[click]</p><p>First item.</p><p>[click]</p><p>Second.</p></aside>`;
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'inspectortabs') {
      // PRESENTING, the inspector's tabs as a list a feature adds to: with
      // nothing selected the bar is Info and the slide's own tabs (the
      // Slide tab, in write mode); one added there is beside them, its pane
      // kept while its key holds and destroyed when the slide, the tab or
      // the selection moves on
      const P = '.decklight-inspector';
      const ins = RT.inspector;
      const tabIds = () => [...document.querySelectorAll(`${P} .ins-tab`)].map((b) => b.dataset.tab).join(',');
      const chosen = () => document.querySelector(`${P} .ins-tab[aria-selected="true"]`)?.dataset.tab ?? null;
      const probe = () => document.querySelector(`${P} .probe-pane`);
      await settle(); await settle();
      deck.goto(1, 0);
      await settle();
      press('i');
      await settle(); await settle();
      r.onlyTheSlidesTabsWithNothingSelected = !!document.querySelector(P) && tabIds() === 'info,slide,builds';
      let made = 0, destroyed = 0;
      ins.addTab({
        id: 'probe', label: 'Probe', showsWithoutSelection: true, showsWithSelection: false,
        key: (ctx) => ctx.slide,
        pane: (ctx) => { made++; const el = Object.assign(document.createElement('div'), { className: 'probe-pane', textContent: `slide ${ctx.slide}` }); return { el, destroy: () => { destroyed++; } }; },
        foot: 'esc closes',
      }, { after: 'info' });
      ins.addTab({ id: 'later', label: 'Later', showsWithoutSelection: true, enabled: () => 'not on this slide', pane: () => ({ el: document.createElement('div') }) });
      let offered = false;
      ins.addTab({ id: 'unseen', label: 'Unseen', showsWithoutSelection: true, shows: (ctx) => offered && ctx.slide === 1, pane: () => ({ el: document.createElement('div') }) });
      await settle();
      r.barBesideInfo = tabIds() === 'info,probe,slide,builds,later' && chosen() === 'info';
      offered = true;
      ins.onSlide();
      await settle();
      r.showsWhenItSays = tabIds() === 'info,probe,slide,builds,later,unseen';
      offered = false;
      ins.onSlide();
      await settle();
      const later = document.querySelector(`${P} .ins-tab[data-tab="later"]`);
      r.disabledSaysWhy = !!later?.disabled && later.title === 'not on this slide';
      document.querySelector(`${P} .ins-tab[data-tab="probe"]`).click();
      await settle();
      r.paneShows = chosen() === 'probe' && probe()?.textContent === 'slide 1' && made === 1
        && /esc closes/.test(document.querySelector(`${P} .ins-foot`)?.textContent ?? '');
      const first = probe();
      ins.onSlide();
      await settle();
      r.keptAcrossRepaints = probe() === first && made === 1 && destroyed === 0;
      deck.goto(2, 0);
      await settle(); await settle();
      r.remadeForTheNextSlide = probe()?.textContent === 'slide 2' && made === 2 && destroyed === 1;
      // a selection: the slide's tab is not in its bar, and Info comes back
      deck.goto(6, 0);
      await settle();
      const sec = document.querySelector('.decklight-stage > section.active');
      sec.querySelector('.ins-grey').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle();
      r.selectionBarHasTheElementTabs = tabIds().startsWith('info,colors,type,data,builds,later');
      r.backToInfoWithASelection = chosen() === 'info' && !probe() && made === 3 && destroyed === 3;
      press('Escape');
      await settle();
      r.nothingSelectedAgain = tabIds() === 'info,probe,slide,builds,later';
      let threw = false;
      try { ins.addTab({ id: 'probe', label: 'Again', pane: () => ({ el: document.createElement('div') }) }); } catch { threw = true; }
      r.oneTabPerId = threw;
      press('Escape');
      await settle();
      r.closes = !document.querySelector(P);
      try { localStorage.removeItem('decklight-panel-dock:' + location.pathname); } catch {}
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
