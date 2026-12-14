// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · builds · linedraw
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    if (HARNESS_MODE === 'linedraw') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Five</h2>
      <svg viewBox="0 0 800 200" width="800" data-build="draw">
        <defs><marker id="ld-arr" markerWidth="6" markerHeight="4" refX="5" refY="2" orient="auto"><polygon points="0 0, 6 2, 0 4" fill="currentColor"/></marker></defs>
        <line class="ld-stops" x1="20" y1="32" x2="767" y2="32" stroke="#c33" stroke-width="6" data-draw-stops="347 542 767" data-build-order="1" marker-end="url(#ld-arr)"/>
        <g class="ld-box" data-build="fade-up" data-build-self data-build-order="1"><rect x="20" y="60" width="300" height="30"/></g>
        <g class="ld-box" data-build="fade-up" data-build-self data-build-order="2"><rect x="340" y="60" width="180" height="30"/></g>
        <g class="ld-box" data-build="fade-up" data-build-self data-build-order="3"><rect x="540" y="60" width="220" height="30"/></g>
        <path class="ld-curve" d="M 40 180 C 200 60, 500 60, 760 180" fill="none" stroke="#36c" stroke-width="4" marker-end="url(#ld-arr)"/>
        <line class="ld-plain" x1="20" y1="120" x2="400" y2="120" stroke="#888" stroke-width="3"/>
      </svg>
    </section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'linedraw') {
      // MOTION / BUILD_ENTRANCES (#522): a draw build's arrowhead rides the
      // tip, in both directions, and data-draw-stops turns one stroke into
      // N steps. Measured, not eyeballed: at every sampled instant the head's
      // origin sits on the stroke's drawn tip (both read off the DOM at the
      // same moment), forward, reversed, and stage by stage. Every wait is
      // for the draw to FINISH (`_drawAnim` clears), never a fixed span — a
      // hosted runner's clock is nobody's to predict.
      const stroke = (cls) => document.querySelector(`.${cls}`);
      const drawn = (s) => s.getTotalLength() - parseFloat(getComputedStyle(s).strokeDashoffset);
      const endHead = (s) => { let h = null; for (let n = s.nextElementSibling; n?.classList.contains('draw-head'); n = n.nextElementSibling) h = n; return h; };
      const gap = (s) => {
        const tip = s.getPointAtLength(Math.max(0, drawn(s)));
        const t = new DOMPoint(tip.x, tip.y).matrixTransform(s.getScreenCTM());
        const h = new DOMPoint(0, 0).matrixTransform(endHead(s).getScreenCTM());
        return Math.hypot(h.x - t.x, h.y - t.y);
      };
      const drawing = (s) => !!s._drawAnim;
      const finished = (s) => until(() => !drawing(s), 200);
      // sample the gap while a draw runs, then wait for it to end
      // #527: while the drawn length is short of the head's reach behind the
      // tip, the head is clipped to the drawn part — the clip's near edge
      // sits on the origin, i.e. at −drawn in the head's own coordinates
      const clipState = (s) => {
        const h = endHead(s); const ref = h.getAttribute('clip-path');
        if (!ref) return null;
        const rect = h.querySelector('clipPath rect');
        return { x: parseFloat(rect.getAttribute('x')), drawn: drawn(s) };
      };
      const ride = async (s) => {
        let worst = 0; let n = 0; let clipped = 0; let clipRight = true; const t0 = performance.now();
        for (let i = 0; i < 200 && drawing(s); i++) {
          await new Promise((f) => setTimeout(f, 30));
          if (!drawing(s)) break;
          worst = Math.max(worst, gap(s)); n++;
          const c = clipState(s);
          if (c) { clipped++; if (Math.abs(c.x + c.drawn) > 1) clipRight = false; }
        }
        await finished(s);
        return { worst, n, ms: performance.now() - t0, clipped, clipRight, clipGone: !endHead(s).hasAttribute('clip-path') };
      };
      const stops = stroke('ld-stops'); const curve = stroke('ld-curve'); const plain = stroke('ld-plain');
      deck.goto(5, 0); await settle();
      // A runner with reduced motion on (the hosted macOS image) zeroes the
      // draw duration, as it should — then there is no ride to measure, and
      // the instant end states are what is checked. Said in the flags.
      r.instant = parseFloat(getComputedStyle(endHead(stops)).transitionDuration) === 0;
      const rode = (x) => r.instant || (x.n >= 3 && x.worst < 1);
      deck.goto(5, 99); r.steps = deck.state.step === 5; deck.goto(5, 0);
      await finished(stops); await finished(curve);
      r.headsBuilt = document.querySelectorAll('section[data-slide-index="5"] .draw-head').length === 2;
      r.markersGone = !stops.hasAttribute('marker-end') && !curve.hasAttribute('marker-end');
      r.pendingHidden = Math.round(drawn(stops)) === 0 && endHead(stops).style.visibility === 'hidden' && Math.round(drawn(plain)) === 0;
      // stage 1: the head rides from the start to the first stop
      deck.next(); const s1 = await ride(stops);
      r.ridesStage1 = rode(s1);
      // the reveal: a frame or more with the head clipped at the origin, the
      // clip gone once the head is out (stage 1 is paced, so the first ~100 ms
      // are inside the 30 px reach of a 6 px-wide stroke's head)
      r.revealsFromPoint = r.instant || (s1.clipped >= 1 && s1.clipRight);
      r.revealClipGone = s1.clipGone;
      r.stop1 = Math.round(drawn(stops)) === 347;
      // #524: the stroke carries data-build-order="1", so its stops are keys
      // 1, 2, 3 and the three boxes tied to those keys advance WITH them —
      // the slide still takes five clicks (three ties, the curve, the plain
      // line), and the speaker view names the stage
      const boxes = () => [...document.querySelectorAll('.ld-box')].map((b) => b.getAttribute('data-build-state'));
      r.tiedWithBox = boxes()[0] === 'current' && boxes()[1] === 'pending' && boxes()[2] === 'pending';
      r.labelsStage = /draw to stop 1/.test(deck._stepLabels(4)[0]);
      r.headOnTip1 = gap(stops) < 1 && endHead(stops).style.visibility !== 'hidden';
      deck.next(); await finished(stops); r.stop2 = Math.round(drawn(stops)) === 542;
      deck.next(); await finished(stops); r.stop3 = Math.round(drawn(stops)) === 747;
      r.allBoxesOut = boxes().every((s) => s !== 'pending');
      // the curve: its head rides an arc, oriented along it
      deck.next(); const c1 = await ride(curve);
      r.ridesCurve = rode(c1);
      // a staged stroke is paced by length (300 px/s: stage 1 is 347 px, so
      // over a second) where a plain draw takes the flat 660 ms
      r.pacedByLength = r.instant || (s1.ms >= 1000 && c1.ms < 900);
      r.curveDone = Math.round(drawn(curve)) === Math.round(curve.getTotalLength()) && gap(curve) < 1;
      // reversed: the head retracts with the tip, then hides; a stage un-draws to the stop before
      deck.prev(); const c2 = await ride(curve);
      r.ridesBack = rode(c2);
      r.curveHidden = Math.round(drawn(curve)) === 0 && endHead(curve).style.visibility === 'hidden';
      deck.prev(); const s2 = await ride(stops);
      r.ridesStageBack = rode(s2);
      // the final retract runs the reveal backwards: clipped again near the origin, whole at rest
      deck.prev(); await finished(stops); deck.prev(); const s3 = await ride(stops);
      r.retractsIntoPoint = r.instant || (s3.clipped >= 1 && s3.clipRight);
      r.retractClipGone = s3.clipGone && Math.round(drawn(stops)) === 0;
      deck.goto(5, 2); await finished(stops);
      r.backToStop2 = Math.round(drawn(stops)) === 542;
      // a deep link lands on a stop instantly
      deck.goto(1, 0); await settle(); deck.goto(5, 3); await settle();
      r.deepLink = !drawing(stops) && Math.round(drawn(stops)) === 747 && Math.round(drawn(curve)) === 0;
      // the overview shows every stroke finished with its head on
      press('o'); await settle();
      r.overviewHead = getComputedStyle(endHead(curve)).visibility === 'visible' && Math.round(drawn(curve)) === Math.round(curve.getTotalLength());
      press('Escape'); await settle();
      r.samples = `${s1.n}/${c1.n}/${c2.n}/${s2.n} worst ${Math.max(s1.worst, c1.worst, c2.worst, s2.worst).toFixed(3)}`;
      r.PASS = r.steps && r.headsBuilt && r.markersGone && r.pendingHidden
        && r.ridesStage1 && r.stop1 && r.headOnTip1 && r.stop2 && r.stop3
        && r.ridesCurve && r.curveDone && r.ridesBack && r.curveHidden && r.ridesStageBack && r.backToStop2
        && r.deepLink && r.overviewHead && r.pacedByLength && r.tiedWithBox && r.labelsStage && r.allBoxesOut
        && r.revealsFromPoint && r.revealClipGone && r.retractsIntoPoint && r.retractClipGone;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
