// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · inspectpick
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    if (HARNESS_MODE === 'colors' || HARNESS_MODE === 'dscolors' || HARNESS_MODE === 'inspectpick' || HARNESS_MODE === 'copystyle') {
      const tokens = { '--accent': '#5ee6c0', '--accent-contrast': '#04261c', '--link': '#8ecbff', '--fg': '#eef0ff', '--bg': '#0d1b3d',
        '--d-text': '#f2ece4', '--d-fill-1': '#141c33', '--d-fill-2': '#1a2a44', '--d-fill-3': '#223355',
        // two of the three font roles: the Type side offers what the theme defines
        '--font-heading': 'Georgia, serif', '--font-body': 'system-ui, sans-serif' };
      for (const [k, v] of Object.entries(tokens)) document.querySelector('.decklight').style.setProperty(k, v);
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Colours</h2>
        <svg viewBox="0 0 800 200" width="800" aria-label="one labelled box">
          <line class="cp-line" x1="0" y1="10" x2="100" y2="10" stroke="#888"/>
          <g class="cp-group-a"><rect class="cp-box" x="40" y="40" width="220" height="120" style="fill: var(--d-fill-1); stroke: #fff"/><text class="cp-text" x="150" y="108" style="fill: var(--d-text)">Producer</text></g>
        </svg>
        <blockquote class="cp-quote">A quoted <strong>block</strong> of text.</blockquote>
      </section>`);
      // copystyle: shapes to paste onto, one of them in a concept
      if (HARNESS_MODE === 'copystyle') {
        document.querySelector('.cp-group-a').insertAdjacentHTML('afterend', `
          <g class="cs-a"><rect class="cs-plain" x="300" y="40" width="120" height="60"/><text class="cs-plain-text" x="360" y="75" style="font-weight: 400">Plain</text></g>
          <g class="cs-b"><rect class="cs-agent" data-concept="agent" x="440" y="40" width="120" height="60"/><text x="500" y="75">Agent</text></g>
          <g class="cs-c"><rect class="cs-plain2" x="580" y="40" width="120" height="60"/><text x="640" y="75">Other</text></g>`);
        document.querySelector('.cp-text').style.setProperty('font-weight', '700');
      }
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'inspectpick') {
      // PRESENTING, selection inside a diagram and the inspector's picker:
      // a click selects the deepest drawn node (a label's line its <text>,
      // the canvas the <svg>), framed, with the ⋯ handle on it; a shape under
      // the pointer glows and the stage dims; ⋯ → Inspect shows it, a crumb
      // moves the selection; the picker lights what is under the pointer and
      // a click inspects it without reaching the deck; ⌫ removes the node alone.
      const I = '.decklight-inspector';
      const q = (s) => document.querySelector(`${I} ${s}`);
      const fire = (el, type, opts = {}) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...opts }));
      const sel = () => RT.selection?.();
      const root = () => document.querySelector('.decklight');
      await settle();
      deck.goto(5);
      await settle();
      const box = document.querySelector('.cp-box'); const label = document.querySelector('.cp-text');
      const svg = box.closest('svg'); const group = box.parentElement;
      const head = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      head.setAttribute('class', 'draw-head');
      document.querySelector('.cp-line').after(head);

      fire(box, 'mousemove');
      r.shapeGlows = box.classList.contains('dl-glow') && !!document.querySelector('.dl-spot.dl-spot-dim') && !svg.classList.contains('dl-hover');
      // the box is a dashed line in the theme's accent (this page's --accent is #5ee6c0), hugging the shape
      const spot = document.querySelector('.dl-spot'); const sc = getComputedStyle(spot); const sb = spot.getBoundingClientRect(); const bb = box.getBoundingClientRect();
      r.dashedAccentBox = sc.outlineStyle === 'dashed' && sc.outlineColor === 'rgb(94, 230, 192)' && !spot.classList.contains('dl-spot-block')
        && Math.abs(sb.left - bb.left + 3) < 1 && Math.abs(sb.width - bb.width - 6) < 1;
      fire(document.querySelector('.decklight-stage > section.active h2'), 'mousemove');
      r.blockKeepsItsOutline = !document.querySelector('.dl-spot') && !box.classList.contains('dl-glow')
        && document.querySelector('.decklight-stage > section.active h2').classList.contains('dl-hover');

      fire(box, 'click');
      await settle();
      const frame = document.querySelector('.dl-frame');
      r.clickSelectsTheShape = sel()?.node === box && sel()?.top === svg && !!frame && !svg.classList.contains('dl-selected') && !!document.querySelector('.dl-handle');
      const fr = frame?.getBoundingClientRect(), br = box.getBoundingClientRect();
      r.frameOnTheShape = !!fr && Math.abs(fr.left - (br.left - 4)) < 1.5 && Math.abs(fr.width - (br.width + 8)) < 1.5;
      fire(label, 'click');
      r.labelSelectsItsText = sel()?.node === label;
      fire(svg, 'click');
      r.canvasSelectsTheSvg = sel()?.node === svg && svg.classList.contains('dl-selected') && !document.querySelector('.dl-frame');

      // a wire is never boxed (the box its route spans is mostly empty): hovered it only glows, selected it
      // glows along its own stroke in the accent, its ⋯ beside the middle of the line; a box gets its frame back
      const wireEl = document.querySelector('.cp-line');
      fire(wireEl, 'mousemove');
      const hoverGlow = getComputedStyle(wireEl).filter;
      r.wireHoverGlowsUnboxed = wireEl.classList.contains('dl-glow') && hoverGlow !== 'none' && !document.querySelector('.dl-spot');
      fire(wireEl, 'click');
      await settle();
      const wf = getComputedStyle(wireEl).filter;
      r.wireSelectedGlowsUnboxed = sel()?.node === wireEl && wireEl.classList.contains('dl-wire-selected') && !document.querySelector('.dl-frame')
        && /drop-shadow/.test(wf) && /94, 230, 192/.test(wf) && wf !== hoverGlow;
      const wh = document.querySelector('.dl-handle'); const whr = wh?.getBoundingClientRect(); const wr = wireEl.getBoundingClientRect();
      r.wireHandleByItsMiddle = !!whr && wh.classList.contains('dl-handle-wire') && getComputedStyle(wh).translate === 'none'
        && Math.abs(whr.left - (wr.left + wr.width / 2 + 8)) < 2 && Math.abs(whr.bottom - (wr.top + wr.height / 2 - 8)) < 2;
      fire(box, 'click');
      await settle();
      r.wireLetGoBoxFramed = !wireEl.classList.contains('dl-wire-selected') && !!document.querySelector('.dl-frame')
        && !document.querySelector('.dl-handle')?.classList.contains('dl-handle-wire');
      fire(document.querySelector('.dl-handle'), 'click', { clientX: 300, clientY: 300 });
      await settle();
      const menuRow = (t) => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => n.firstChild?.textContent === t);
      const rows = [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].map((n) => n.firstChild?.textContent);
      // Remove removes what is selected (the rect); the whole diagram is under Shape ▸
      const removesTheNode = rows[0] === 'Inspect' && rows.includes('Remove') && rows.includes('Shape ▸') && !rows.some((t) => /^Remove the whole/.test(t));
      menuRow('Shape ▸')?.click(); await settle();
      r.menuInspectsAndRemovesTheNode = removesTheNode && !!menuRow('Remove the whole diagram');
      menuRow('← back')?.click(); await settle();
      menuRow('Inspect').click();
      await settle();
      const crumbs = () => [...document.querySelectorAll(`${I} .ins-crumb`)].map((b) => b.textContent);
      r.inspectShowsTheNode = q('.ins-tab[aria-selected="true"]')?.dataset.tab === 'info' && crumbs().join(' › ') === 'svg › g.cp-group-a › rect.cp-box'
        && q('.ins-crumb.ins-on')?.textContent === 'rect.cp-box';
      const keys = [...document.querySelectorAll(`${I} .ins-rows dt`)].map((n) => n.textContent);
      r.infoHasItsPaint = keys.includes('fill') && keys.includes('stroke')
        && /var\(--d-fill-1\)/.test(document.querySelector(`${I} dd[data-key="fill"]`)?.textContent ?? '');
      // a crumb is the element inspected from then on: the selection follows it
      [...document.querySelectorAll(`${I} .ins-crumb`)].find((b) => b.textContent === 'g.cp-group-a').click();
      await settle();
      r.crumbMovesTheSelection = sel()?.node === group && q('.ins-crumb.ins-on')?.textContent === 'g.cp-group-a';

      // the picker: DevTools' select-an-element
      const slideBefore = deck.state.slide;
      q('.ins-pick').click();
      r.pickerOn = root().classList.contains('dl-picking') && q('.ins-pick')?.getAttribute('aria-pressed') === 'true';
      fire(label, 'mousemove');
      r.pickerLights = label.classList.contains('dl-glow') && !!document.querySelector('.dl-spot.dl-spot-dim');
      fire(label, 'pointerdown'); fire(label, 'mousedown'); fire(label, 'mouseup'); fire(label, 'click');
      await settle();
      r.pickInspectsIt = sel()?.node === label && q('.ins-crumb.ins-on')?.textContent?.includes('Producer') && !root().classList.contains('dl-picking')
        && !document.querySelector('.dl-spot');
      r.pickReachesNothingElse = deck.state.slide === slideBefore && !document.querySelector('.dl-label-edit');
      q('.ins-pick').click();
      press('Escape');
      r.escTurnsThePickerOff = !root().classList.contains('dl-picking') && !!document.querySelector(I) && sel()?.node === label;

      // ⌫ on a node inside a diagram removes that node alone, by the file's path
      fire(box, 'click');
      press('Backspace');
      await settle();
      const rm = CALLS.post.filter((c) => c.u.includes('/deck/edit/element/remove')).pop()?.body;
      r.backspaceRemovesTheNode = rm?.slide === 5 && rm.index === 1 && JSON.stringify(rm.path) === '[1,0]' && rm.tag === 'rect';

      r.PASS = r.shapeGlows && r.dashedAccentBox && r.blockKeepsItsOutline && r.clickSelectsTheShape && r.frameOnTheShape && r.labelSelectsItsText && r.wireHoverGlowsUnboxed && r.wireSelectedGlowsUnboxed && r.wireHandleByItsMiddle && r.wireLetGoBoxFramed
        && r.canvasSelectsTheSvg && r.menuInspectsAndRemovesTheNode && r.inspectShowsTheNode && r.infoHasItsPaint
        && r.crumbMovesTheSelection && r.pickerOn && r.pickerLights && r.pickInspectsIt && r.pickReachesNothingElse
        && r.escTurnsThePickerOff && r.backspaceRemovesTheNode;
    }
    return true;
  },
});
