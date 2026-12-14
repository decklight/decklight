// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · diagrams · connectors, connectmenu, wirelabel, guides
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // connectors (SVG_DIAGRAMS): a named box group, an unnamed one, a named
    // ellipse, a connector whose file coordinates are wrong (the runtime
    // routes it), and a line drawn by hand; at half the viewBox, scaled
    if (HARNESS_MODE === 'connectors' || HARNESS_MODE === 'connectmenu' || HARNESS_MODE === 'wirelabel') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Connect</h2>
        <svg class="cn-svg" viewBox="0 0 800 300" width="400" aria-label="connectors">
          <defs><marker id="cn-arr" markerWidth="6" markerHeight="4" refX="5" refY="2" orient="auto"><polygon points="0 0, 6 2, 0 4"/></marker></defs>
          <g class="cn-api" data-node="api"><rect class="cn-api-box" x="40" y="40" width="160" height="70" style="fill: var(--d-fill-3)"/><text x="120" y="75" text-anchor="middle" dominant-baseline="central" font-size="24">API</text></g>
          <g class="cn-db-group"><rect class="cn-db-box" x="560" y="40" width="160" height="70" style="fill: var(--d-fill-2)"/><text x="640" y="75" text-anchor="middle" dominant-baseline="central" font-size="24">Database</text></g>
          <ellipse class="cn-cache" data-node="cache" cx="400" cy="230" rx="80" ry="40" style="fill: var(--d-fill-4)"/>
          <line class="cn-wire" data-from="api" data-to="cache" x1="0" y1="0" x2="1" y2="1" stroke="#888" stroke-width="6" marker-end="url(#cn-arr)"/>
          <line class="cn-hand" x1="300" y1="20" x2="380" y2="20" stroke="#888" stroke-width="6"/>
          <rect class="cn-panel" x="560" y="160" width="220" height="130" style="fill: var(--d-fill-1)"/>
          <rect class="cn-inner" x="600" y="200" width="60" height="40" style="fill: var(--d-fill-5)"/>
        </svg>
      </section>`);
    }
    // alignment guides: two boxes to line up
    if (HARNESS_MODE === 'guides') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Guides</h2>
        <svg class="cn-svg" viewBox="0 0 800 300" width="400" aria-label="guides">
          <rect class="gd-a" x="40" y="40" width="160" height="70" style="fill: var(--d-fill-3)"/>
          <rect class="gd-b" x="300" y="200" width="160" height="70" style="fill: var(--d-fill-2)"/>
        </svg>
      </section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'connectors' || mode === 'connectmenu' || mode === 'wirelabel' || mode === 'guides') {
      // SVG_DIAGRAMS, connectors (shapes.js, connectors.js): wires that stay
      // attached, drawn from a dot, re-routed by a move in the same write,
      // reconnected and let go by their ends; the menu's rows; the guides
      await settle();
      deck.goto(deck._sections.length);
      await settle(); await settle();
      const svg = document.querySelector('.cn-svg');
      const q = (s) => svg.querySelector(s);
      const k = svg.getScreenCTM().a;
      const ptr = (type, el, x, y, o = {}) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, ...o }));
      const centre = (el) => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
      const toScreen = (x, y) => { const m = svg.getScreenCTM(); return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f }; };
      const clickAt = async (el, p = centre(el)) => {
        ptr('pointerdown', el, p.x, p.y); ptr('pointerup', el, p.x, p.y);
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y }));
        await settle();
      };
      // a wire's release away from the dot it started on: the click a browser sends lands on what holds both
      const release = (p) => {
        ptr('pointerup', document.body, p.x, p.y);
        document.querySelector('.decklight').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y }));
      };
      // a press, a move in three steps, a release, and the click a browser sends after it
      const drag = async (el, from, to, mo = {}) => {
        ptr('pointerdown', el, from.x, from.y);
        for (const f of [0.1, 0.5, 1]) ptr('pointermove', document.body, from.x + (to.x - from.x) * f, from.y + (to.y - from.y) * f, mo);
        ptr('pointerup', document.body, to.x, to.y, mo);
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: to.x, clientY: to.y }));
        await settle(); await settle();
      };
      const posts = (what) => CALLS.post.filter((c) => c.u.includes(`/deck/edit/element/${what}`)).map((c) => c.body);
      const authored = () => [...svg.children].filter((c) => !c.matches('.draw-head, .draw-mask'));
      const num = (el, a) => parseFloat(el.getAttribute(a));
      const at = (x) => JSON.stringify(x);
      const dot = (side) => RT.shapes.dots().find((d) => d.side === side)?.el;
      r.scaledStage = k > 0.05 && Math.abs(k - 1) > 0.1;

      if (mode === 'connectors') {
        const wire = q('.cn-wire');
        // routed at load: off the api box's bottom edge, onto the cache's boundary, not where the file said
        const onEllipse = (x, y, cx = 400, rx = 80) => Math.abs(((x - cx) / rx) ** 2 + ((y - 230) / 40) ** 2 - 1) < 0.02;
        r.routedAtLoad = num(wire, 'y1') === 110 && num(wire, 'x1') > 40 && num(wire, 'x1') < 200 && onEllipse(num(wire, 'x2'), num(wire, 'y2'));
        // a selected box shows its four dots
        await clickAt(q('.cn-db-box'), toScreen(570, 45));
        r.dotsOnABox = RT.shapes.dots().length === 4 && RT.shapes.handles().length === 8;
        // a drag from one: the wire follows the pointer, the node under it is lit, the drop makes a connector
        const lc = centre(dot('left')); const apiC = centre(q('.cn-api-box'));
        ptr('pointerdown', dot('left'), lc.x, lc.y);
        const mid = toScreen(380, 75);
        ptr('pointermove', document.body, mid.x, mid.y);
        r.wireFollows = !!document.querySelector('.dl-wire-ghost line') && !document.querySelector('.dl-wire-target') && RT.shapes.busy();
        ptr('pointermove', document.body, apiC.x, apiC.y);
        r.nodeLit = !!document.querySelector('.dl-wire-target') && q('.cn-api').classList.contains('dl-wire-lit');
        release(apiC);
        await settle(); await settle();
        const add = posts('connector')[0];
        r.addAsked = add?.op === 'add' && at(add.path) === '[]' && add.tag === 'svg' && add.quiet === true
          && at(add.nodes.from.path) === '[2]' && add.nodes.from.tag === 'g' && add.nodes.from.label === 'Database'
          && at(add.nodes.to.path) === '[1]' && at(add.geometry) === at({ x1: '560', y1: '75', x2: '200', y2: '75' });
        const made = authored().at(-1);
        r.connectorOnSlide = !!made?.classList.contains('cn-new') && made.getAttribute('data-from') === 'database'
          && q('.cn-db-group').getAttribute('data-node') === 'database' && /url\(#svg\d+-cn-arr\)/.test(made.getAttribute('marker-end'))
          && !document.querySelector('.dl-wire-ghost') && !q('.dl-wire-lit');
        r.newOneSelected = RT.selection()?.node === made && RT.shapes.handles().length === 2;
        // dropped on the canvas: nothing is made
        await clickAt(q('.cn-db-box'), toScreen(570, 45));
        const n0 = posts('connector').length;
        const tc = centre(dot('top')); const empty = toScreen(400, 150);
        ptr('pointerdown', dot('top'), tc.x, tc.y); ptr('pointermove', document.body, empty.x, empty.y); release(empty);
        await settle();
        r.canvasMakesNothing = posts('connector').length === n0 && !document.querySelector('.dl-wire-ghost') && !RT.shapes.busy();
        // Esc gives a wire up
        ptr('pointerdown', dot('top'), tc.x, tc.y); ptr('pointermove', document.body, apiC.x, apiC.y);
        press('Escape');
        release(apiC);
        await settle();
        r.escGivesUp = posts('connector').length === n0 && !document.querySelector('.dl-wire-ghost') && !q('.dl-wire-lit');
        // a move of the api box: its two connectors routed again, live, in the SAME write
        await clickAt(q('.cn-api-box'), toScreen(45, 45));
        const g0 = posts('geometry').length;
        await drag(q('.cn-api-box'), toScreen(45, 45), toScreen(45, 145), { ctrlKey: true });
        const mv = posts('geometry')[g0];
        const ed = (path, attr) => mv?.edits.find((x) => at(x.path) === at(path) && x.attr === attr);
        r.moveIsOneWrite = posts('geometry').length === g0 + 1 && ed([1], 'transform')?.value === 'translate(0 100)'
          && ed([4], 'y1')?.value === num(wire, 'y1') && ed([8], 'y2')?.value === num(made, 'y2');
        r.wiresFollowLive = num(wire, 'x1') === 200 && Math.abs(num(wire, 'y1') - 190.7) < 0.1 && num(made, 'y2') > 140;
        // a resize of the cache: its connector in the same write
        await clickAt(q('.cn-cache'), toScreen(400, 255));
        const east = RT.shapes.handles().find((h) => h.hx === 1 && h.hy === 0)?.el;
        const ec = centre(east);
        await drag(east, ec, { x: ec.x + 40 * k, y: ec.y }, { ctrlKey: true });
        const rs = posts('geometry').at(-1);
        r.resizeTakesItsWire = posts('geometry').length === g0 + 2 && rs.edits.some((x) => at(x.path) === '[3]' && x.attr === 'rx' && x.value === 100)
          && rs.edits.some((x) => at(x.path) === '[4]' && x.attr === 'x2' && x.value === num(wire, 'x2')) && onEllipse(num(wire, 'x2'), num(wire, 'y2'), 420, 100);
        // a connector's ends: dragged onto another node, it is reconnected
        await clickAt(wire);
        r.wireWearsItsEnds = RT.selection()?.node === wire && RT.shapes.handles().length === 2 && RT.shapes.dots().length === 0;
        const e2 = RT.shapes.handles().find((h) => h.end === 2).el;
        await drag(e2, centre(e2), toScreen(600, 50));
        const rc = posts('connector').at(-1);
        r.reconnectAsked = rc?.op === 'reconnect' && rc.end === 'to' && at(rc.node.path) === '[2]' && rc.node.tag === 'g' && at(rc.wire) === at({ path: [4], tag: 'line' })
          && rc.geometry.x2 === '560';
        r.reconnected = q('.cn-wire') === wire && wire.getAttribute('data-to') === 'database' && num(wire, 'x2') === 560 && RT.selection()?.node === wire;
        // dropped on the canvas, an attached end lets go where it is
        const e1 = RT.shapes.handles().find((h) => h.end === 1).el;
        await drag(e1, centre(e1), toScreen(300, 120));
        const dt = posts('connector').at(-1);
        r.detachAsked = dt?.op === 'detach' && dt.end === 'from' && Math.abs(parseFloat(dt.geometry.x1) - 300) < 1 && Math.abs(parseFloat(dt.geometry.y1) - 120) < 1;
        r.detached = !wire.hasAttribute('data-from') && Math.abs(num(wire, 'x1') - 300) < 1 && wire.getAttribute('data-to') === 'database';
        // that free end dragged past the top of the diagram is held at the canvas's edge: an svg draws nothing past its viewBox
        const e1out = RT.shapes.handles().find((h) => h.end === 1)?.el;
        if (e1out) await drag(e1out, centre(e1out), toScreen(300, -150), { ctrlKey: true });
        const held = posts('geometry').at(-1);
        r.freeEndHeldOnCanvas = num(wire, 'y1') === 0 && Math.abs(num(wire, 'x1') - 300) < 1
          && !!held?.edits.some((x) => at(x.path) === '[4]' && x.attr === 'y1' && x.value === 0);
        // a line drawn by hand: inside a panel (a node holding others), away from its edge, its end is not caught
        const hand = q('.cn-hand');
        await clickAt(hand);
        const c0 = posts('connector').length; const g1 = posts('geometry').length;
        const h1 = RT.shapes.handles().find((h) => h.end === 1)?.el;
        await drag(h1, centre(h1), toScreen(690, 225));
        r.panelInsideDoesNotCatch = posts('connector').length === c0 && posts('geometry').length === g1 + 1 && !hand.hasAttribute('data-from');
        // its other end dropped on a node attaches it
        const h2 = RT.shapes.handles().find((h) => h.end === 2)?.el;
        await drag(h2, centre(h2), toScreen(420, 250));
        const hc = posts('connector').at(-1);
        r.handLineAttaches = hc?.op === 'reconnect' && hc.end === 'to' && at(hc.node.path) === '[3]' && hc.node.tag === 'ellipse'
          && hand.getAttribute('data-to') === 'cache' && onEllipse(num(hand, 'x2'), num(hand, 'y2'), 420, 100);
        const beginWire = async () => {
          await clickAt(q('.cn-db-box'), centre(q('.cn-db-box')));
          const start = centre(dot('top'));
          const dest = centre(q('.cn-api-box'));
          ptr('pointerdown', dot('top'), start.x, start.y);
          ptr('pointermove', document.body, dest.x, dest.y);
          return dest;
        };
        const beforeRoutes = posts('connector').length;
        let dest = await beginWire();
        window.dispatchEvent(new Event('blur'));
        release(dest);
        await settle();
        r.blurGivesUpWire = !document.querySelector('.dl-wire-ghost') && posts('connector').length === beforeRoutes;
        dest = await beginWire();
        press('Tab');
        r.elbowPreview = !!document.querySelector('.dl-wire-ghost polyline') && document.querySelector('.dl-wire-route-hint')?.textContent === 'Elbow';
        release(dest); await settle(); await settle();
        const elbowDrawn = authored().at(-1);
        r.drawnElbow = posts('connector').length === beforeRoutes + 1 && elbowDrawn.matches('polyline[data-route="elbow"][data-from][data-to]');
        dest = await beginWire();
        press('Tab');
        r.curvePreview = !!document.querySelector('.dl-wire-ghost path');
        press('Tab', { shiftKey: true });
        r.shiftTabCyclesBack = !!document.querySelector('.dl-wire-ghost polyline');
        press('Tab');
        release(dest); await settle(); await settle();
        r.drawnCurve = posts('connector').length === beforeRoutes + 2 && authored().at(-1).matches('path[data-route="curve"][data-from][data-to]');
        dest = await beginWire();
        release(dest); await settle(); await settle();
        r.remembersRoute = posts('connector').length === beforeRoutes + 3 && authored().at(-1).matches('path[data-route="curve"]');
        r.PASS = Object.values(r).every((v) => v === true);
      } else if (mode === 'wirelabel') {
        // SVG_DIAGRAMS, a label on a wire: Wire ▸ Label… puts one at its
        // middle, typed into; it follows the wire when a node moves and when
        // the route changes, and a drag slides it along the wire, never off it
        const rows = () => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')];
        const row = (t) => rows().find((x) => x.textContent.trim() === t);
        const menuOn = async (el, p = centre(el)) => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: Math.round(p.x), clientY: Math.round(p.y) })); await settle(); };
        const wire = q('.cn-wire');
        const midOf = (w) => { const L = w.getTotalLength(); const p = w.getPointAtLength(L / 2); return { x: p.x, y: p.y }; };
        const offWire = (w, x, y) => { const L = w.getTotalLength(); let best = Infinity; for (let i = 0; i <= 200; i++) { const p = w.getPointAtLength((L * i) / 200); best = Math.min(best, Math.hypot(p.x - x, p.y - y)); } return best; };
        await menuOn(wire);
        row('Wire ▸')?.click(); await settle();
        r.labelRow = !!row('Label…') && !row('Edit label…');
        row('Label…')?.click(); await settle(); await settle();
        const lb = posts('connector').at(-1);
        const m0 = midOf(wire);
        r.labelAsked = lb?.op === 'label' && at(lb.wire) === at({ path: [4], tag: 'line' }) && lb.text === 'Label' && Math.abs(lb.at.x - m0.x) < 0.2 && Math.abs(lb.at.y - m0.y) < 0.2;
        const label = q('.cn-label');
        r.labelOnTheWire = !!label && wire.getAttribute('data-wire') === 'api-cache' && label.getAttribute('data-on-wire') === 'api-cache'
          && Math.abs(num(label, 'x') - m0.x) < 0.2 && Math.abs(num(label, 'y') - m0.y) < 0.2;
        const typing = document.querySelector('.dl-label-edit');
        r.straightIntoItsWords = !!typing && typing.value === 'Label';
        if (typing) { typing.value = 'cache reads'; typing.dispatchEvent(new Event('input', { bubbles: true })); typing.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); }
        await settle(); await settle();
        r.wordsSaved = label?.textContent === 'cache reads' && CALLS.post.some((c) => c.u.includes('/deck/edit/element/text') && c.body.text === 'cache reads');
        await menuOn(wire);
        row('Wire ▸')?.click(); await settle();
        r.editLabelRow = !!row('Edit label…') && !row('Label…');
        press('Escape'); await settle();

        // the cache moved: the wire routed again, and its label with it, in the same write
        await new Promise((f) => setTimeout(f, 400));
        const cache = q('.cn-cache');
        await clickAt(cache, toScreen(400, 255));
        await drag(cache, toScreen(400, 255), toScreen(400, 205));
        const g1 = posts('geometry').at(-1);
        const m1 = midOf(wire);
        const lp = (attr) => g1?.edits.find((e) => JSON.stringify(e.path) === `[${authored().indexOf(label)}]` && e.attr === attr)?.value;
        r.followsAMove = Math.abs(num(label, 'x') - m1.x) < 0.2 && Math.abs(num(label, 'y') - m1.y) < 0.2 && Math.abs(lp('y') - m1.y) < 0.2;

        // dragged, it slides along the wire: never off it, its fraction written
        await new Promise((f) => setTimeout(f, 400));
        await clickAt(label, centre(label));
        const start = centre(label);
        const q1 = wire.getPointAtLength(wire.getTotalLength() * 0.25);
        const toward = toScreen(q1.x + 30, q1.y - 30);
        await drag(label, start, toward);
        const g2 = posts('geometry').at(-1);
        const along = parseFloat(label.getAttribute('data-along'));
        r.slidesAlongIt = along > 0.1 && along < 0.4 && offWire(wire, num(label, 'x'), num(label, 'y')) < 0.5
          && g2?.edits.some((e) => e.attr === 'data-along' && Math.abs(e.value - along) < 0.001);

        // the route changed: it rides the elbow, at the same fraction
        await new Promise((f) => setTimeout(f, 400));
        await menuOn(wire);
        row('Wire ▸')?.click(); await settle();
        row('Elbow')?.click(); await settle(); await settle();
        const bent = q('.cn-wire');
        const want = bent.getPointAtLength(bent.getTotalLength() * along);
        r.followsTheRoute = bent.tagName === 'path' && Math.abs(num(label, 'x') - want.x) < 1 && Math.abs(num(label, 'y') - want.y) < 1;

        // Wire ▸ Send a token along it (BUILD_ENTRANCES, travel): a click of its own, the slide stepped to it
        await new Promise((f) => setTimeout(f, 400));
        await menuOn(bent);
        row('Wire ▸')?.click(); await settle();
        r.tokenRow = !!row('Send a token along it');
        row('Send a token along it')?.click(); await settle(); await settle();
        const tk = posts('connector').at(-1);
        r.tokenAsked = tk?.op === 'token' && at(tk.wire) === at({ path: [4], tag: 'path' });
        const step = q('.cn-token');
        const sec = step?.closest('section');
        const slideNo = deck._sections.indexOf(sec) + 1;
        r.tokenStep = !!step && step.getAttribute('data-along-wire') === 'api-cache' && step.getAttribute('data-build-style') === 'travel'
          && deck.state.slide === slideNo && deck.state.step === deck._records[slideNo - 1].groups.length;
        const token = RT.travel.tokenOf(step);
        r.tokenDrawn = !!token && token.previousElementSibling !== null && [...bent.parentNode.children].indexOf(token) > [...bent.parentNode.children].indexOf(bent)
          && [...bent.parentNode.children].indexOf(token) < [...bent.parentNode.children].indexOf(label);
        r.PASS = Object.values(r).every((v) => v === true);
      } else if (mode === 'connectmenu') {
        const rows = () => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')];
        const row = (t) => rows().find((n) => n.textContent.trim() === t);
        const menuOn = async (el) => { const c = centre(el); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: Math.round(c.x), clientY: Math.round(c.y) })); await settle(); };
        const pick = async (el, sub, choice) => { await menuOn(el); row(sub)?.click(); await settle(); const ok = !!row(choice); row(choice)?.click(); await settle(); await settle(); return ok; };
        const wire = q('.cn-wire');
        await menuOn(wire);
        // one Wire ▸ row: route and arrows as two small headed groups in ONE submenu, then Reverse
        r.wireRows = !!row('Wire ▸') && !row('Route ▸') && !row('Arrows ▸') && !row('Reverse');
        row('Wire ▸')?.click(); await settle();
        const sub = [...document.querySelectorAll('.decklight-ctxmenu .cm-list > *')].map((n) => (n.classList.contains('cm-head') ? `#${n.textContent}` : n.classList.contains('cm-sep') ? '—' : n.textContent));
        r.wireSubmenu = JSON.stringify(sub) === JSON.stringify(['← back', '#Route', '✓ Straight', 'Elbow', 'Curved', '#Arrows', 'None', '✓ End', 'Both ends', '#Line', '✓ Solid', 'Dashed', 'Dotted', 'Width…', 'Label…', 'Send a token along it', '—', 'Reverse']);
        r.routeTicked = !!row('✓ Straight') && !!row('Elbow') && !!row('Curved');
        // the arrows skip the headings: ↓ from the back row lands on Straight
        press('ArrowDown');
        r.headsAreNotRows = document.querySelector('.decklight-ctxmenu .cm-row.cm-selected')?.textContent === '✓ Straight';
        row('Elbow')?.click(); await settle(); await settle();
        const rt = posts('connector')[0];
        r.elbowAsked = rt?.op === 'route' && rt.route === 'elbow' && at(rt.wire) === at({ path: [4], tag: 'line' }) && rt.geometry?.d === 'M 200 75 L 400 75 L 400 190';
        const bent = q('.cn-wire');
        r.lineBecomesPath = bent?.tagName === 'path' && bent !== wire && bent.getAttribute('data-route') === 'elbow' && bent.getAttribute('d') === rt.geometry.d
          && bent.getAttribute('fill') === 'none' && RT.selection()?.node === bent && !wire.isConnected;
        // the path that replaced the line is the selection: it glows (no box), its ⋯ beside the middle of its stroke
        const handleBy = (w) => {
          const h = document.querySelector('.dl-handle')?.getBoundingClientRect(); const m = w.getScreenCTM(); const p = w.getPointAtLength(w.getTotalLength() / 2);
          return !!h && Math.abs(h.left - (m.a * p.x + m.c * p.y + m.e + 8)) < 2 && Math.abs(h.bottom - (m.b * p.x + m.d * p.y + m.f - 8)) < 2;
        };
        r.newWireGlowsUnboxed = bent?.classList.contains('dl-wire-selected') && !wire.classList.contains('dl-wire-selected') && !document.querySelector('.dl-frame') && handleBy(bent);
        r.curveTicksElbow = await pick(bent, 'Wire ▸', 'Curved') && !!document;
        const cv = posts('connector')[1];
        r.curved = cv?.route === 'curve' && cv.geometry.d === 'M 200 75 C 260 75 260 230 320 230' && q('.cn-wire') === bent && bent.getAttribute('d') === cv.geometry.d;
        // the route moved the middle of the line: the ⋯ went with it, and the wire still glows
        r.handleFollowsTheRoute = handleBy(bent) && bent.classList.contains('dl-wire-selected') && !document.querySelector('.dl-frame');
        await menuOn(bent); row('Wire ▸')?.click(); await settle();
        r.arrowsTicked = !!row('None') && !!row('✓ End') && !!row('Both ends');
        row('Both ends')?.click(); await settle(); await settle();
        const ar = posts('connector')[2];
        const markers = [...svg.querySelectorAll('defs marker')];
        r.bothEnds = ar?.op === 'arrows' && ar.arrows === 'both' && !ar.geometry && markers.length === 2 && /^svg\d+-cn-arr-start$/.test(markers[1].id)
          && bent.getAttribute('marker-start') === `url(#${markers[1].id})` && /cn-arr\)$/.test(bent.getAttribute('marker-end'));
        await menuOn(bent); row('Wire ▸')?.click(); await settle(); row('Reverse')?.click(); await settle(); await settle();
        const rv = posts('connector')[3];
        r.reversed = rv?.op === 'reverse' && rv.geometry.d === 'M 320 230 C 260 230 260 75 200 75' && bent.getAttribute('data-from') === 'cache' && bent.getAttribute('data-to') === 'api';
        // a node deleted: the remove names the node (the server takes its connectors in the same write)
        await clickAt(q('.cn-cache'), toScreen(400, 255));
        press('Delete');
        await settle();
        const rm = posts('remove')[0];
        r.deleteAsksForTheNode = !!rm && at(rm.path) === '[3]' && rm.tag === 'ellipse';
        r.PASS = Object.values(r).every((v) => v === true);
      } else {
        // GUIDES: a box dragged near another's lines snaps to them, the guides shown while it is
        const a = q('.gd-a'); const b = q('.gd-b');
        await clickAt(b);
        const from = toScreen(310, 210);
        ptr('pointerdown', b, from.x, from.y);
        const near = toScreen(52, 160);   // its left edge 2 units off a's
        for (const f of [0.2, 0.6, 1]) ptr('pointermove', document.body, from.x + (near.x - from.x) * f, from.y + (near.y - from.y) * f);
        r.guidesShown = RT.shapes.guides().length === 3 && RT.shapes.guides().every((g) => g.classList.contains('dl-guide-x'));
        r.snapsLive = b.getAttribute('x') === '40';
        ptr('pointerup', document.body, near.x, near.y);
        b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: near.x, clientY: near.y }));
        await settle(); await settle();
        const w = posts('geometry')[0];
        r.snappedWritten = w?.edits.find((x) => x.attr === 'x')?.value === 40 && RT.shapes.guides().length === 0;
        // ⌘/Ctrl held: no snap, no guides
        const from2 = toScreen(50, 210);
        ptr('pointerdown', b, from2.x, from2.y);
        const off = toScreen(52, 160);
        ptr('pointermove', document.body, off.x, off.y, { ctrlKey: true });
        r.noGuidesWithCtrl = RT.shapes.guides().length === 0;
        ptr('pointermove', document.body, off.x + 1, off.y, { ctrlKey: true });
        ptr('pointerup', document.body, off.x + 1, off.y, { ctrlKey: true });
        await settle(); await settle();
        r.ctrlDoesNotSnap = Math.abs(posts('geometry')[1]?.edits.find((x) => x.attr === 'x')?.value - (42 + 1 / k)) < 1.5;
        r.othersStay = a.getAttribute('x') === '40';
        r.PASS = Object.values(r).every((v) => v === true);
      }
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
