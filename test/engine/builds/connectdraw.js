// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · builds · connectdraw
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // a draw build of two boxes and two connectors whose file coordinates are
    // wrong: routed before the draw measures them, a straight one with a head
    if (HARNESS_MODE === 'connectdraw') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Drawn</h2>
        <svg class="cd-svg" viewBox="0 0 800 300" width="800" data-build="draw">
          <defs><marker id="cd-arr" markerWidth="6" markerHeight="4" refX="5" refY="2" orient="auto"><polygon points="0 0, 6 2, 0 4"/></marker></defs>
          <rect class="cd-a" data-node="a" x="40" y="100" width="160" height="80" stroke="#888" stroke-width="2" fill="none"/>
          <rect class="cd-b" data-node="b" x="560" y="180" width="160" height="80" stroke="#888" stroke-width="2" fill="none"/>
          <line class="cd-wire" data-from="a" data-to="b" x1="0" y1="0" x2="1" y2="1" stroke="#888" stroke-width="3" marker-end="url(#cd-arr)"/>
          <path class="cd-elbow" data-from="a" data-to="b" data-route="elbow" d="M 0 0 L 1 1" fill="none" stroke="#888" stroke-width="3"/>
        </svg>
      </section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'connectdraw') {
      // BUILD_ENTRANCES, SVG_DIAGRAMS: connectors are routed before a draw
      // measures them, so one still draws, its arrowhead riding the tip to
      // the node's edge, and an elbow draws its three segments
      await settle();
      const n = deck._sections.length;
      deck.goto(n, 0);
      await settle(); await settle();
      const wire = document.querySelector('.cd-wire'); const elbow = document.querySelector('.cd-elbow');
      const num = (el, a) => parseFloat(el.getAttribute(a));
      r.routed = num(wire, 'x1') === 200 && num(wire, 'x2') === 560 && Math.abs(num(wire, 'y1') - 152.3) < 0.1 && Math.abs(num(wire, 'y2') - 207.7) < 0.1;
      r.elbowRouted = elbow.getAttribute('d') === 'M 200 140 L 380 140 L 380 220 L 560 220';
      r.measuredRouted = Math.abs(wire._drawLen - Math.hypot(360, 55.4)) < 0.5 && Math.abs(elbow._drawLen - 440) < 0.5;
      r.drawsAsAStep = wire.classList.contains('draw-stroke') && wire.getAttribute('data-build-state') === 'pending' && !wire.hasAttribute('marker-end');
      deck.goto(n, 99);
      await until(() => !wire._drawAnim && !elbow._drawAnim, 80);
      await settle();
      const head = wire.nextElementSibling?.classList.contains('draw-head') ? wire.nextElementSibling : null;
      const tip = /translate\(([-\d.]+) ([-\d.]+)\)/.exec(head?.getAttribute('transform') ?? '');
      r.headOnTheEdge = !!tip && Math.abs(parseFloat(tip[1]) - 560) < 1 && Math.abs(parseFloat(tip[2]) - 207.7) < 1 && head.style.visibility !== 'hidden';
      r.allDrawn = wire.getAttribute('data-build-state') === 'done' && Math.round(parseFloat(getComputedStyle(wire).strokeDashoffset)) === 0;
      r.PASS = Object.values(r).every((v) => v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
