// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · sources · inspector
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
    // UNITS#REST: taking somebody else's slides. What matters is that the
    // panel is a CHOICE — the slides are ticked, not swallowed whole — and
    // that a slide needing a file this deck has not says so BEFORE it lands.
    // The inspector (I, PRESENTING): all about the slide, or the element
    // selected on it, docked beside the slide and following it.
    if (mode === 'inspector') {
      const P = '.decklight-inspector';
      await settle(); await settle();       // /deck/ping: editAvailable
      r.sourcesHiddenOnTheSlide = getComputedStyle(document.querySelector('aside.sources')).display === 'none';
      const facts = () => Object.fromEntries([...document.querySelectorAll(`${P} .ins-rows:first-of-type dd[data-key]`)]
        .map((dd) => [dd.dataset.key, dd]));
      const val = (k) => facts()[k]?.querySelector('.ins-value')?.textContent ?? '';
      const marked = (k, m) => !!facts()[k]?.querySelector(m === 'ok' ? '.ins-ok' : '.ins-warn');
      const title = () => document.querySelector(`${P} .ins-title`)?.textContent ?? '';
      const gutter = (side) => parseFloat(document.querySelector('.decklight').style.getPropertyValue('--dock-' + side)) || 0;

      deck.goto(1, 0);
      await settle();
      press('i');
      await settle(); await settle();
      r.opens = !!document.querySelector(P);
      r.docksRightByDefault = document.querySelector(P)?.dataset.dock === 'right' && gutter('right') > 100;
      r.titleNamesTheSlide = /slide 1 \/ 6 · One/.test(title());
      r.slideRows = ['title', 'layout', 'notes', 'time', 'fit'].every((k) => k in facts());
      // the title row leads: the heading, with its level, and no mark
      r.titleRowLeads = [...document.querySelectorAll(`${P} .ins-rows:first-of-type dd[data-key]`)][0]?.dataset.key === 'title';
      r.titleRowNamesTheHeading = /^One/.test(val('title')) && /h[1-3]/.test(facts().title?.textContent ?? '') && !marked('title', 'warn');
      r.fitsIsTicked = val('fit') === 'fits' && marked('fit', 'ok');
      r.fileFromTheServer = val('file') === 'engine.html · lines 21–22';
      r.checkFindingIsMarked = [...document.querySelectorAll(`${P} dd[data-key="check"]`)]
        .some((dd) => /gone\.png/.test(dd.textContent) && dd.querySelector('.ins-warn'));
      r.commentsCounted = val('comments') === 'none';
      r.noSourcesSaid = document.querySelector(`${P} .ins-none`)?.textContent === 'none';

      // it follows the slide, and the deck keeps its keys
      press('ArrowRight');
      await settle(); await settle();
      r.deckStillNavigable = deck.state.slide === 2 && !!document.querySelector(P);
      r.followsTheSlide = /slide 2 \/ 6 · Two/.test(title());
      r.readsTheSources = [...document.querySelectorAll(`${P} .src-facts dt`)].map((n) => n.textContent).join(',') === 'owner,reviewed';
      const links = [...document.querySelectorAll(`${P} .ins-link`)];
      r.linksAreLinks = links.length === 2 && links.every((a) => a.tagName === 'A' && a.target === '_blank' && /noopener/.test(a.rel))
        && links[0].getAttribute('href') === 'https://example.invalid/kip-98' && /the original proposal/.test(links[0].textContent);

      // builds: slide 3 has two steps, and they are the Builds tab's now, not a row of Info
      deck.goto(3, 1);
      await settle();
      r.buildsCounted = !('builds' in facts()) && !!document.querySelector(`${P} .ins-tab[data-tab="builds"], ${P} [data-tab="builds"]`);

      // a slide that clips says by how much
      deck.goto(5, 0);
      await settle(); await settle(); await settle();
      r.clipIsMarked = /^clips/.test(val('fit')) && marked('fit', 'warn');

      // ── a selection ── the panel turns to the element, with a breadcrumb
      deck.goto(6, 0);
      await settle();
      const sec = document.querySelector('.decklight-stage > section.active');
      const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      click(sec.querySelector('.ins-svg text'));
      await settle();
      const crumbs = () => [...document.querySelectorAll(`${P} .ins-crumb`)].map((n) => n.textContent);
      r.crumbs = crumbs().join(' › ');
      r.breadcrumbToTheClickedNode = r.crumbs === 'svg.ins-svg › g.node › "API"';
      r.elementRows = val('element') === 'text' && /^x -?\d+ y -?\d+ · \d+×\d+$/.test(val('box'));
      r.svgTextContrast = /:1$/.test(val('contrast')) && marked('contrast', 'ok');
      r.fileOfTheBlock = val('file') === 'engine.html · lines 30–31';
      // a crumb inspects the node it names
      [...document.querySelectorAll(`${P} .ins-crumb`)][0].click();
      await settle();
      r.crumbMovesTheFocus = /^svg\.ins-svg · \d+ nodes$/.test(val('element')) && val('viewBox') === '0 0 400 100';
      // grey text just under AA is said, and the figure is cut, not rounded up
      click(sec.querySelector('.ins-grey'));
      await settle();
      r.contrast = val('contrast');
      r.lowContrastIsMarked = val('contrast') === '4.4:1' && marked('contrast', 'warn');
      click(sec.querySelector('.ins-img'));
      await settle();
      r.missingAltIsMarked = val('alt') === 'missing' && marked('alt', 'warn') && /^inline · /.test(val('image'));

      // Copy hands over the facts as text
      let copied = null;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { copied = t; } } });
      document.querySelector(`${P} .ins-copy`).click();
      await settle();
      r.copiesTheFacts = /^slide 6, img\.ins-img/.test(copied ?? '') && /alt: ! missing/.test(copied ?? '');

      // Esc lets go of the selection first, then closes
      press('Escape');
      await settle();
      r.escapeBackToTheSlide = !!document.querySelector(P) && /slide 6 \/ 6 · Shapes/.test(title());
      press('Escape');
      await settle();
      r.escapeCloses = !document.querySelector(P) && gutter('right') === 0;

      // the palette names it, and I opens it again
      press('/');
      for (const ch of 'inspector') press(ch);
      r.paletteRow = /Inspector/.test(document.querySelector('.decklight-palette .pal-row')?.textContent ?? '');
      press('Escape');
      try { localStorage.removeItem('decklight-panel-dock:' + location.pathname); } catch {}
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || k === 'crumbs' || k === 'contrast' || v === true);
    }
    return true;
  },
});
