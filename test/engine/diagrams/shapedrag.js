// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · diagrams · shapedrag, shapeadd
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // a diagram to move, resize, add to and duplicate in (SVG_DIAGRAMS,
    // shapes.js): drawn at half its viewBox, on a scaled stage, a box group
    // on a panel (its fill nested), a wire, and a box whose label sits loose
    if (HARNESS_MODE === 'shapedrag' || HARNESS_MODE === 'shapeadd') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Shapes</h2>
        <svg class="sh-svg" viewBox="0 0 800 300" width="400" aria-label="shapes to move">
          <defs><marker id="sh-arr" markerWidth="6" markerHeight="4" refX="5" refY="2" orient="auto"><polygon points="0 0, 6 2, 0 4"/></marker></defs>
          <rect class="sh-panel" x="20" y="20" width="500" height="260" style="fill: var(--d-fill-2)"/>
          <g class="sh-group"><rect class="sh-box" x="60" y="110" width="180" height="70" style="fill: var(--d-fill-3)"/><text class="sh-label" x="150" y="145" text-anchor="middle" font-size="24">Producer</text></g>
          <line class="sh-line" x1="240" y1="145" x2="320" y2="145" stroke="#888" stroke-width="2" marker-end="url(#sh-arr)"/>
          <rect class="sh-loose" x="560" y="40" width="160" height="70" fill="#334455"/>
          <text class="sh-loose-label" x="640" y="80" text-anchor="middle" font-size="20">Loose</text>
        </svg>
      </section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'shapedrag' || mode === 'shapeadd') {
      // SVG_DIAGRAMS (shapes.js): a diagram's shapes move, resize, are
      // added and duplicated in write mode, each one write, shown at once
      await settle();
      deck.goto(deck._sections.length);
      await settle(); await settle();
      const svg = document.querySelector('.sh-svg');
      const [box, group, label, line, loose, looseLabel] = ['.sh-box', '.sh-group', '.sh-label', '.sh-line', '.sh-loose', '.sh-loose-label'].map((q) => document.querySelector(q));
      const k = svg.getScreenCTM().a;   // screen px per svg unit: the viewBox's half times the stage's scale
      const ptr = (type, el, x, y, o = {}) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, ...o }));
      const centre = (el) => { const b = el.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; };
      const clickOn = async (el) => {
        const c = centre(el);
        ptr('pointerdown', el, c.x, c.y); ptr('pointerup', el, c.x, c.y);
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: c.x, clientY: c.y }));
        await settle();
      };
      // a press, a move in three steps, a release, and the click a browser sends after it;
      // ⌘/Ctrl held on the way (GUIDES, CONNECT): these measure the move itself, never a snap or an attach
      const dragFrom = async (el, from, dx, dy, o = {}) => {
        ptr('pointerdown', el, from.x, from.y, o);
        for (const f of [0.1, 0.5, 1]) ptr('pointermove', document.body, from.x + dx * f, from.y + dy * f, { ctrlKey: true, ...o });
        ptr('pointerup', document.body, from.x + dx, from.y + dy, { ctrlKey: true, ...o });
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: from.x + dx, clientY: from.y + dy }));
        await settle(); await settle();
      };
      const geometry = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/geometry')).map((c) => c.body);
      const edit = (w, path, attr) => w?.edits.find((e) => JSON.stringify(e.path) === JSON.stringify(path) && e.attr === attr);
      r.scaledStage = k > 0.05 && Math.abs(k - 1) > 0.1;

      if (mode === 'shapedrag') {
        // a plain click selects, and writes nothing; the box wears its handles
        await clickOn(box);
        r.clickSelects = RT.selection()?.node === box && geometry().length === 0;
        r.boxHasHandles = RT.shapes.handles().length === 8;
        r.nestedOnItsPanel = /--d-fill-2-in/.test(box.style.fill);
        // a press that wanders two pixels is still a click
        const c0 = centre(box);
        ptr('pointerdown', box, c0.x, c0.y); ptr('pointermove', document.body, c0.x + 2, c0.y + 1); ptr('pointerup', document.body, c0.x + 2, c0.y + 1);
        await settle();
        r.jitterIsNoDrag = geometry().length === 0 && !group.hasAttribute('transform');
        ptr('pointerdown', box, c0.x, c0.y);
        ptr('pointermove', document.body, c0.x + 30, c0.y, { pointerType: 'mouse', buttons: 1 });
        const movedBeforeBlur = group.hasAttribute('transform');
        window.dispatchEvent(new Event('blur'));
        ptr('pointermove', document.body, c0.x + 60, c0.y, { pointerType: 'mouse', buttons: 0 });
        await settle();
        r.blurRestoresTheMove = movedBeforeBlur && !group.hasAttribute('transform') && geometry().length === 0 && !RT.shapes.busy();
        ptr('pointerdown', box, c0.x, c0.y);
        ptr('pointermove', document.body, c0.x + 30, c0.y, { pointerType: 'mouse', buttons: 1 });
        const movedBeforeButtonLoss = group.hasAttribute('transform');
        ptr('pointermove', document.body, c0.x + 60, c0.y, { pointerType: 'mouse', buttons: 0 });
        await settle();
        r.lostButtonCancelsTheMove = movedBeforeButtonLoss && !group.hasAttribute('transform') && geometry().length === 0 && !RT.shapes.busy();
        // the drag: a box and its label are one group, moved by a translate in the svg's units, off its panel
        const dx = 330 * k; const dy = 20 * k;
        await dragFrom(box, centre(box), dx, dy);
        const w = geometry()[0];
        r.dragIsOneWrite = geometry().length === 1 && w.slide === deck._sections.length && w.index === 1 && w.quiet === true && typeof w.from === 'string'
          && w.edits.length === 1 && w.edits[0].tag === 'g' && JSON.stringify(w.edits[0].path) === '[2]';
        r.rightNumbersScaled = w?.edits[0].attr === 'transform' && w.edits[0].value === 'translate(330 20)' && group.getAttribute('transform') === 'translate(330 20)';
        r.nestingFollows = /--d-fill-3\)/.test(box.style.fill) && !/-in/.test(box.style.fill);
        r.stillSelected = RT.selection()?.node === box;
        // ⇧ keeps it on one axis: a box with its label loose beside it takes the label along
        await clickOn(loose);
        await dragFrom(loose, centre(loose), 40 * k, 25 * k, { shiftKey: true });
        const w2 = geometry()[1];
        r.shiftOneAxisLabelAlong = w2?.edits.length === 2 && edit(w2, [4], 'x')?.value === 600 && edit(w2, [5], 'x')?.value === 680
          && loose.getAttribute('y') === '40' && looseLabel.getAttribute('x') === '680';
        // resize: the corner handle; the centred label stays centred
        await clickOn(box);
        const se = RT.shapes.handles().find((h) => h.hx === 1 && h.hy === 1)?.el;
        await dragFrom(se, centre(se), 40 * k, 20 * k);
        const w3 = geometry()[2];
        r.resizeOneWrite = geometry().length === 3 && edit(w3, [2, 0], 'width')?.value === 220 && edit(w3, [2, 0], 'height')?.value === 90
          && !edit(w3, [2, 0], 'x') && box.getAttribute('width') === '220';
        r.labelStaysCentred = edit(w3, [2, 1], 'x')?.value === 170 && edit(w3, [2, 1], 'y')?.value === 155;
        // a line wears a handle at each end; dragging one moves that end
        await clickOn(line);
        r.lineHasTwoEnds = RT.shapes.handles().length === 2;
        const end = RT.shapes.handles().find((h) => h.end === 2)?.el;
        await dragFrom(end, centre(end), 20 * k, 10 * k);
        const w4 = geometry()[3];
        r.lineEndMoves = edit(w4, [3], 'x2')?.value === 340 && edit(w4, [3], 'y2')?.value === 155 && !edit(w4, [3], 'x1') && line.getAttribute('x2') === '340';
        // a refused write puts the shape back, and says so
        await clickOn(loose);
        window.__refuseGeometry = true;
        const x0 = loose.getAttribute('x');
        await dragFrom(loose, centre(loose), 30 * k, 0);
        await settle();
        r.refusedPutsItBack = geometry().length === 5 && loose.getAttribute('x') === x0
          && [...document.querySelectorAll('.decklight-toast')].some((n) => /not saved/.test(n.textContent));
        // Esc mid-drag gives it up: nothing written
        const c1 = centre(loose);
        ptr('pointerdown', loose, c1.x, c1.y); ptr('pointermove', document.body, c1.x + 30, c1.y + 30);
        press('Escape');
        ptr('pointerup', document.body, c1.x + 30, c1.y + 30);
        await settle();
        r.escapeGivesUp = geometry().length === 5 && loose.getAttribute('x') === x0 && !RT.shapes.busy();
        // nothing leaves the canvas (the svg draws nothing past its viewBox): a line's end dragged above it stops at
        // its top edge, a box dragged past its right edge stops against it, a corner pulled past the bottom stops there
        await clickOn(line);
        const endOut = RT.shapes.handles().find((h) => h.end === 2)?.el;
        await dragFrom(endOut, centre(endOut), 0, -400 * k);
        r.lineEndHeldOnCanvas = line.getAttribute('y2') === '0' && line.getAttribute('x2') === '340' && edit(geometry()[5], [3], 'y2')?.value === 0;
        await clickOn(loose);
        await dragFrom(loose, centre(loose), 600 * k, 0);
        r.moveHeldOnCanvas = loose.getAttribute('x') === '640' && looseLabel.getAttribute('x') === '720' && edit(geometry()[6], [4], 'x')?.value === 640;
        const seOut = RT.shapes.handles().find((h) => h.hx === 1 && h.hy === 1)?.el;
        await dragFrom(seOut, centre(seOut), 0, 900 * k);
        r.resizeHeldOnCanvas = loose.getAttribute('height') === '260' && edit(geometry()[7], [4], 'height')?.value === 260;
        r.PASS = r.scaledStage && r.clickSelects && r.boxHasHandles && r.nestedOnItsPanel && r.jitterIsNoDrag && r.dragIsOneWrite && r.rightNumbersScaled
          && r.nestingFollows && r.stillSelected && r.shiftOneAxisLabelAlong && r.resizeOneWrite && r.labelStaysCentred && r.lineHasTwoEnds
          && r.lineEndMoves && r.refusedPutsItBack && r.escapeGivesUp && r.lineEndHeldOnCanvas && r.moveHeldOnCanvas && r.resizeHeldOnCanvas;
      } else {
        const shapes = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/shape')).map((c) => c.body);
        const rows = () => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')];
        const row = (t) => rows().find((n) => (n.firstChild?.textContent ?? '').trim() === t);
        const menuAt = async (el, x, y) => { el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y })); await settle(); };
        const authored = () => [...svg.children].filter((c) => !c.matches('.draw-head, .draw-mask'));
        const n0 = authored().length;
        // the menu on the diagram's canvas: Shape ▸, its four kinds under an Add heading; the canvas is the
        // whole diagram, so nothing there to remove beyond it
        const sb = svg.getBoundingClientRect();
        // whole pixels: a MouseEvent's clientX is an integer
        const px = Math.round(sb.left + sb.width * 0.8); const py = Math.round(sb.top + sb.height * 0.85);
        await menuAt(svg, px, py);
        r.menuOffersAdd = !!row('Shape ▸') && !row('Add shape ▸');
        row('Shape ▸')?.click();
        await settle();
        r.allKinds = ['Box', 'Ellipse', 'Label', 'Line / arrow', 'Diamond', 'Hexagon', 'Cylinder', 'Document', 'Note', 'Cloud'].every((t) => row(t)) && document.querySelector('.decklight-ctxmenu .cm-head')?.textContent === 'Add'
          && !row('Remove the whole diagram');
        row('Box')?.click();
        await settle(); await settle();
        const m = svg.getScreenCTM().inverse();
        const at = { x: Math.round(m.a * px + m.c * py + m.e), y: Math.round(m.b * px + m.d * py + m.f) };
        const a = shapes()[0];
        r.addsWhereTheMenuOpened = a?.op === 'add' && a.kind === 'box' && a.tag === 'svg' && JSON.stringify(a.path) === '[]'
          && a.at?.x === at.x && a.at?.y === at.y && a.quiet === true;
        const added = authored().at(-1);
        r.landsOnTheSlide = authored().length === n0 + 1 && added.tagName.toLowerCase() === 'g' && added.querySelector('rect')?.getAttribute('x') === String(at.x - 80);
        r.newBoxSelected = RT.selection()?.node === added.querySelector('rect');
        const typing = document.querySelector('.dl-label-edit');
        r.straightIntoItsWords = !!typing && document.activeElement === typing && typing.value === 'Box';
        if (typing) {
          typing.value = 'Cache';
          typing.dispatchEvent(new Event('input', { bubbles: true }));
          typing.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        }
        await settle(); await settle();
        const t = CALLS.post.find((c) => c.u.includes('/deck/edit/element/text'))?.body;
        r.itsWordsSaved = !!t && JSON.stringify(t.path) === `[${n0},1]` && t.was === 'Box' && t.text === 'Cache' && added.querySelector('text').textContent === 'Cache';
        // Duplicate on a box: its group copied, after it, the copy selected
        const c = centre(box);
        await menuAt(box, c.x, c.y);
        row('Duplicate')?.click();
        await settle(); await settle();
        const d = shapes()[1];
        const copy = authored()[3];
        r.duplicateAsksForTheGroup = d?.op === 'duplicate' && JSON.stringify(d.path) === '[2]' && d.tag === 'g';
        r.copyAfterIt = copy?.tagName.toLowerCase() === 'g' && copy !== group && copy.getAttribute('transform') === 'translate(16 16)' && copy.previousElementSibling === group;
        r.copySelected = RT.selection()?.node === copy?.querySelector('rect');
        // a line ends in the diagram's own arrowhead, by the id the page gave it
        await menuAt(svg, px, sb.top + sb.height * 0.1);
        row('Shape ▸')?.click();
        await settle();
        row('Line / arrow')?.click();
        await settle(); await settle();
        const ln = authored().at(-1);
        const mk = svg.querySelector('marker');
        r.lineUsesTheLiveMarker = ln?.tagName.toLowerCase() === 'line' && mk.id !== 'sh-arr' && ln.getAttribute('marker-end') === `url(#${mk.id})`;
        // a diamond: its group lands, its shape selected, straight into its words like a box
        document.querySelector('.dl-label-edit')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await settle();
        await menuAt(svg, px, py);
        row('Shape ▸')?.click();
        await settle();
        row('Diamond')?.click();
        await settle(); await settle();
        const dm = authored().at(-1);
        r.diamondAsked = shapes().at(-1)?.kind === 'diamond';
        r.diamondSelected = !!dm?.querySelector('polygon[data-shape="diamond"]') && RT.selection()?.node === dm.querySelector('polygon');
        r.diamondIntoItsWords = document.querySelector('.dl-label-edit')?.value === 'Decision';
        r.PASS = r.scaledStage && r.menuOffersAdd && r.allKinds && r.addsWhereTheMenuOpened && r.landsOnTheSlide && r.newBoxSelected
          && r.straightIntoItsWords && r.itsWordsSaved && r.duplicateAsksForTheGroup && r.copyAfterIt && r.copySelected && r.lineUsesTheLiveMarker
          && r.diamondAsked && r.diamondSelected && r.diamondIntoItsWords;
      }
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
