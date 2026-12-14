// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · diagrams · shaperesize
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // more shapes: a diamond box group and a cylinder, each a node a wire
    // joins, and a source box; at the full viewBox, unscaled
    if (HARNESS_MODE === 'shaperesize') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Shapes</h2>
        <svg class="sr-svg" viewBox="0 0 800 400" width="800" aria-label="more shapes">
          <rect class="sr-src" data-node="src" x="20" y="100" width="100" height="80" style="fill: var(--d-fill-2)"/>
          <g class="sr-gate" data-node="gate"><polygon class="sr-diamond" data-shape="diamond" points="300,40 400,140 300,240 200,140" style="fill: var(--d-fill-3)"/><text class="sr-label" x="300" y="140" text-anchor="middle" dominant-baseline="central" font-size="20">Gate</text></g>
          <path class="sr-store" data-node="store" data-shape="cylinder" d="M 500 120 C 500 113.4 535.8 108 580 108 C 624.2 108 660 113.4 660 120 L 660 228 C 660 234.6 624.2 240 580 240 C 535.8 240 500 234.6 500 228 Z M 500 120 C 500 126.6 535.8 132 580 132 C 624.2 132 660 126.6 660 120" style="fill: var(--d-fill-4)"/>
          <line class="sr-w1" data-from="src" data-to="gate" x1="0" y1="0" x2="1" y2="1" stroke="#888" stroke-width="3"/>
          <line class="sr-w2" data-from="gate" data-to="store" x1="0" y1="0" x2="1" y2="1" stroke="#888" stroke-width="3"/>
          <g class="sr-pay"><rect class="sr-pay-box" x="440" y="280" width="300" height="110" style="fill: var(--d-fill-1)"/><text class="sr-pay-text" x="590" y="335" text-anchor="middle" dominant-baseline="central" font-size="16"><tspan x="590" dy="-0.6em">Payment service</tspan><tspan x="590" dy="1.2em">(primary region)</tspan></text></g>
        </svg>
      </section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'shaperesize') {
      // SVG_DIAGRAMS, more shapes (shapes.js, connectors.js): a wire stops
      // at a diamond's tip and a cylinder's side; a marked shape wears
      // handles, and a resize writes its geometry again for the new box in
      // one write, its label centred and its wires routed with it
      await settle();
      deck.goto(deck._sections.length);
      await settle(); await settle();
      const svg = document.querySelector('.sr-svg');
      const q = (c) => svg.querySelector(c);
      const k = svg.getScreenCTM().a;
      const toScreen = (x, y) => { const m = svg.getScreenCTM(); return { x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f }; };
      const ptr = (type, el, x, y) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0 }));
      const clickAt = async (el, p) => { ptr('pointerdown', el, p.x, p.y); ptr('pointerup', el, p.x, p.y); el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y })); await settle(); };
      const geometry = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/geometry')).map((c) => c.body);
      const n = (el, a) => parseFloat(el.getAttribute(a));
      const w1 = q('.sr-w1'); const w2 = q('.sr-w2');
      // routed at load: into the diamond's left tip; out of its right tip, onto the cylinder's side
      r.wireToTheTip = n(w1, 'x2') === 200 && n(w1, 'y2') === 140;
      const onDiamond = (x, y, cx, cy, hw, hh) => Math.abs(Math.abs(x - cx) / hw + Math.abs(y - cy) / hh - 1) < 0.01;
      r.wireOffTheOutline = onDiamond(n(w2, 'x1'), n(w2, 'y1'), 300, 140, 100, 100) && n(w2, 'x1') > 380 && Math.abs(n(w2, 'x2') - 500) < 0.5 && n(w2, 'y2') > 120 && n(w2, 'y2') < 228;
      // the diamond selected: eight handles, as a box has
      const dia = q('.sr-diamond');
      await clickAt(dia, toScreen(300, 100));
      const hs = RT.shapes.handles();
      r.handlesOnTheDiamond = RT.selection()?.node === dia && hs.length === 8;
      // its bottom right handle out by (40, 20): the points written again for 200,40 to 440,260
      const br = hs.find((h) => h.hx === 1 && h.hy === 1)?.el;
      if (br) {
        const b = br.getBoundingClientRect(); const c = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        const before = dia.getAttribute('points');
        ptr('pointerdown', br, c.x, c.y);
        ptr('pointermove', document.body, c.x + 40 * k, c.y + 20 * k);
        const changed = dia.getAttribute('points') !== before;
        window.dispatchEvent(new Event('blur'));
        await settle();
        r.blurRestoresTheResize = changed && dia.getAttribute('points') === before && geometry().length === 0 && !RT.shapes.busy();
        ptr('pointerdown', br, c.x, c.y);
        for (const f of [0.3, 1]) ptr('pointermove', document.body, c.x + 40 * k * f, c.y + 20 * k * f);
        ptr('pointerup', document.body, c.x + 40 * k, c.y + 20 * k);
        await settle(); await settle();
      }
      r.redrawnLive = dia.getAttribute('points') === '320,40 440,150 320,260 200,150';
      const g = geometry().at(-1);
      const said = (cls, attr) => g?.edits.find((e) => e.attr === attr && JSON.stringify(e.path) === JSON.stringify(cls))?.value;
      r.oneWrite = geometry().length === 1 && said([1, 0], 'points') === '320,40 440,150 320,260 200,150';
      r.labelCentred = said([1, 1], 'x') === 320 && said([1, 1], 'y') === 150 && n(q('.sr-label'), 'x') === 320;
      r.wiresInTheSameWrite = said([3], 'y2') === n(w1, 'y2') && said([4], 'x1') === n(w2, 'x1')
        && onDiamond(n(w1, 'x2'), n(w1, 'y2'), 320, 150, 120, 110) && onDiamond(n(w2, 'x1'), n(w2, 'y1'), 320, 150, 120, 110);
      // the cylinder resizes by its box too: its path data written again, canonical
      await new Promise((f) => setTimeout(f, 400));
      const cyl = q('.sr-store');
      await clickAt(cyl, toScreen(580, 180));
      const top = RT.shapes.handles().find((h) => h.hx === 0 && h.hy === -1)?.el;
      if (top) {
        const b = top.getBoundingClientRect(); const c = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        ptr('pointerdown', top, c.x, c.y);
        for (const f of [0.5, 1]) ptr('pointermove', document.body, c.x, c.y - 40 * k * f);
        ptr('pointerup', document.body, c.x, c.y - 40 * k);
        await settle(); await settle();
      }
      const cg = geometry().at(-1);
      const d = cg?.edits.find((e) => e.attr === 'd' && JSON.stringify(e.path) === '[2]')?.value ?? '';
      r.cylinderRedrawn = geometry().length === 2 && /^M 500 \d/.test(d) && d.includes(' Z M ') && cyl.getAttribute('d') === d && !/68 /.test(d.slice(0, 9));

      // a box whose label is two lines: narrower, its lines follow it and break again, in the same write
      await new Promise((f) => setTimeout(f, 400));
      const pay = q('.sr-pay-box'); const words = q('.sr-pay-text');
      const dragHandle = async (hx, hy, dx) => {
        const h = RT.shapes.handles().find((x) => x.hx === hx && x.hy === hy)?.el;
        if (!h) return false;
        const b = h.getBoundingClientRect(); const c = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        ptr('pointerdown', h, c.x, c.y);
        for (const f of [0.5, 1]) ptr('pointermove', document.body, c.x + dx * k * f, c.y);
        ptr('pointerup', document.body, c.x + dx * k, c.y);
        await settle(); await settle();
        await new Promise((f) => setTimeout(f, 400));
        return true;
      };
      await clickAt(pay, toScreen(460, 300));
      const narrowed = await dragHandle(1, 0, -180);
      const pg = geometry().at(-1);
      const relined = pg?.edits.find((e) => Array.isArray(e.lines));
      const rows = [...words.children];
      r.narrowerRewraps = narrowed && geometry().length === 3 && pg.edits.at(-1) === relined && JSON.stringify(relined.path) === '[5,1]'
        && relined.was === 'Payment service\n(primary region)' && relined.lines.length >= 3 && relined.lines.join(' ') === 'Payment service (primary region)'
        && rows.length === relined.lines.length && rows.every((t) => t.getAttribute('x') === words.getAttribute('x'))
        && words.getAttribute('x') === '500' && !pg.edits.some((e) => e.path.length === 3);
      // wider than the words need: one line again, plain words
      const widened = await dragHandle(1, 0, 400);
      const wg = geometry().at(-1)?.edits.find((e) => Array.isArray(e.lines));
      r.widerJoins = widened && JSON.stringify(wg?.lines) === '["Payment service (primary region)"]' && !words.children.length && words.textContent === 'Payment service (primary region)';
      r.PASS = Object.values(r).every((v) => v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
