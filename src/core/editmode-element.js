// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Editing an element in place: the right-click menu and its rows, and what a
// row commits (remove, a build effect, an animation, a concept, styles). The
// tools the engine hands over later (move, several, pictures, shapes and the
// rest) are held here, because the menu is what offers them.
//
// A section of editmode.js until it was cut along its banners.

import { authoredIndex, authoredTop } from './design-system.js';
import { atDepth, nodeForClick, pickNode } from './pick.js';
import { conceptOf, pathFrom } from './colorpicker.js';
import { DUPLICATE_CHORD, GROUP_CHORD, IS_MAC, UNDO_CHORD, UNGROUP_CHORD } from './undo-chord.js';
import { activeOption, closeOnBackdrop, isImeKey, mountOverlay, selectInList } from './overlay.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { forgetReselect, reselectAfterReload } from './editbar.js';
import { TOAST } from './durations.js';

/**
 * The element menu, the element commits, and the tools set from outside.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createElementMenu(ctx) {
  const { SAID_KEY, actionToast, cannot, commit, deckHistory, instance, knownConcepts, overlays, paintSlideNum, root, toast, toggleEditor, writeFetch } = ctx;
  // ── editing (on by default) + its right-click menu — SPEC PRESENTING, #112 ──
  // E only ARMS the mode; the actual editing surface is right-clicking the
  // current slide. A specific element gets the full menu (notes / remove /
  // edit content / add a text effect); the bare slide background gets only
  // "Edit speaker notes" — which is why E no longer opens it directly, that
  // moved to the background row. The notes ROW reuses toggleEditor() itself
  // rather than a second copy of it.
  //
  // The first CURSOR-ANCHORED overlay in the engine: every other one — theme
  // picker, palette, notes editor — is a centered, dimmed backdrop card. This
  // one gets a transparent backdrop (dimming would hide the very slide the
  // menu is about) and a card positioned at the click, not centered — see
  // .decklight-ctxmenu in decklight.css. closeOnBackdrop/selectInList still
  // apply unchanged: nothing about them assumes a dimmed, centered overlay.
  const TEXT_EFFECTS = ['fade', 'fade-up', 'fade-down', 'zoom', 'pop', 'draw', 'highlight'];
  /** The looping animations (`data-animate`), as the vocabulary lists them. */
  const ANIMATIONS = ['pulse', 'float', 'shake', 'spin', 'blink', 'bounce', 'swing', 'glow', 'breathe'];
  /**
   * What Build ▸ is about: the node selected inside the block (a point of a
   * list, a shape) when there is one, else the block itself.
   */
  const buildNode = (t) => t?.node ?? t?.top ?? null;
  // Line ▸ and Corners ▸ (SVG_DIAGRAMS): a stroke's dashes, a box's corners
  const LINE_CHOICES = [['solid', 'Solid'], ['dashed', 'Dashed'], ['dotted', 'Dotted']];
  const CORNER_CHOICES = [['square', 'Square'], ['rounded', 'Rounded'], ['pill', 'Pill']];
  // Order ▸ (SVG_DIAGRAMS, front and back): what covers what in a diagram
  const ORDER_CHOICES = [['front', 'To front'], ['forward', 'Forward'], ['backward', 'Backward'], ['back', 'To back']];
  // Add a shape (SVG_DIAGRAMS): the four it always had, then the six marked with `data-shape`
  const SHAPE_CHOICES = [['box', 'Box'], ['ellipse', 'Ellipse'], ['label', 'Label'], ['line', 'Line / arrow'],
    ['diamond', 'Diamond'], ['hexagon', 'Hexagon'], ['cylinder', 'Cylinder'], ['document', 'Document'], ['note', 'Note'], ['cloud', 'Cloud']];
  /** The build effect the menu's element carries: its `data-build`, '' for the default, null for none. */
  const currentEffect = (t) => { const n = buildNode(t); return n?.hasAttribute?.('data-build') ? n.getAttribute('data-build') : null; };
  let elementEditOn = false;
  let menuEl = null, menuRows = [], menuSel = 0, menuView = 'main', menuTarget = null;
  let menuOwnRows = null;   // the 'rows' view: rows another module hands in (the bar's Add ▾)
  let menuAt = null;   // where the menu was opened: where Shape ▸ puts a shape (shapes.js)
  // who wants to know when E turns editing on or off: the editing bar (editbar.js)
  const elementEditListeners = new Set();

  /**
   * Editing follows the capability: on whenever this page may write the deck
   * (write mode answered, and the deck is not locked), off the moment it may
   * not. There is no key for it — the lock is the one switch.
   */
  function syncEditing() {
    const want = ctx.editAvailable;
    paintSlideNum();   // the capability's badge, on or off with it
    if (want === elementEditOn) return;
    elementEditOn = want;
    if (!want) closeElementMenu();
    for (const fn of elementEditListeners) fn(elementEditOn);
  }

  /**
   * What a click on `node` addresses (SPEC PRESENTING, element edit mode):
   * the slide, the authored top-level element containing the click (`top`,
   * null on the bare background) and its index in the FILE. Null off a
   * slide, and on a slide with no per-element source mapping, which is told.
   */
  function elementTargetOf(node) {
    const sec = node?.closest?.('section');
    const slide = sec ? instance._sections.indexOf(sec) + 1 : 0;
    if (!sec || !slide) return null;
    // No per-element source mapping exists for a markdown-authored slide (its
    // content lived in a <script type="text/template"> the browser never
    // parsed) — same reason a removed-markdown slide has nothing for the
    // notes editor to key off either.
    if (sec.hasAttribute('data-markdown-removed')) {
      toast('this slide has no per-element source mapping (data-markdown, removed in 0.3.0) — edit the file directly', TOAST.normal);
      return null;
    }
    const child = topLevelChild(sec, node);
    // `node` is what the click means inside the block: the deepest drawn node
    // in a diagram (pick.js), the block itself anywhere else
    return { sec, slide, index: child ? authoredIndex(sec, child) : null, top: child, clicked: node, node: child ? pickNode(child, node) : null };
  }

  /** The direct child of `sec` that contains `target`, or null for the bare background (target IS sec). */
  // the authored element a right-click addresses (SPEC DESIGN_SYSTEMS): on an
  // expanded design-system slide, the slot content wherever it was put — the
  // layout's decoration addresses nothing, and the index is the FILE's
  const topLevelChild = (sec, target) => authoredTop(sec, target);

  root.addEventListener('contextmenu', (e) => {
    if (!elementEditOn) return;
    if (!e.target.closest('section')) return; // not a real slide section — leave the OS menu alone
    e.preventDefault();
    const target = elementTargetOf(e.target);
    if (!target) return;
    // inside a selected column the menu is about the block at depth, the one
    // the ⋯ handle carries: the selected block itself, or one beside it as a
    // click would select it (pick.js)
    const sel = selectionOf?.()?.[0];
    if (sel?.top && sel.top === target.top && target.node === target.top) {
      target.node = sel.node?.contains(target.clicked) ? sel.node : nodeForClick(target.top, target.clicked, sel);
    }
    overlays.opening();
    openElementMenu(e.clientX, e.clientY, target);
  });

  function closeElementMenu() {
    menuEl?.remove();
    menuEl = null;
    menuView = 'main';
  }

  /** A heading and its choices, the one `cur` names ticked; picking another calls `set(target, value)`. */
  function tickGroup(rows, target, head, choices, cur, set) {
    rows.push({ head });
    for (const [value, label] of choices) {
      rows.push({ label: `${value === cur ? '✓ ' : ''}${label}`, current: value === cur, run: () => { closeElementMenu(); if (value !== cur) set(target, value); } });
    }
  }

  function renderElementMenu() {
    const list = menuEl.querySelector('.cm-list');
    list.textContent = '';
    const rows = [];
    if (menuView === 'effects') {
      // The effect the element has is ticked (PRESENTING_EDITING): the menu
      // used to list them all alike, so nobody could tell what was set.
      const cur = currentEffect(menuTarget);
      const tick = (fx, label = fx) => ({ label: `${fx === cur ? '✓ ' : ''}${label}`, current: fx === cur, run: () => commitEffect(fx) });
      if (!menuTarget.fromBar) rows.push({ label: '← back', back: true, run: () => { menuView = 'main'; renderElementMenu(); } });
      for (const fx of TEXT_EFFECTS) rows.push(tick(fx));
      // 'none' is a real, explicit build step (still one more advance reveals
      // the element) — distinct from "remove effect", which strips data-build.
      rows.push(tick('none', 'none (instant)'));
      if (cur !== null) rows.push({ label: cur === '' ? '✓ the default build — remove it' : 'remove effect', run: () => commitEffect(null) });
      // the click it plays on (the Builds tab's arrangement): a row of a table
      // that builds, a point of a list, or an element of its own, as clicked
      const moves = buildEdit?.clickMoves?.(menuTarget.clicked ?? buildNode(menuTarget));
      if (moves && (moves.withPrevious || moves.ownClick)) {
        const noop = () => {};
        rows.push({ sep: true });
        rows.push({ label: 'Arrive with the one before', disabled: !moves.withPrevious, run: moves.withPrevious ? () => { closeElementMenu(); moves.withPrevious(); } : noop });
        rows.push({ label: 'On its own click', disabled: !moves.ownClick, run: moves.ownClick ? () => { closeElementMenu(); moves.ownClick(); } : noop });
      }
    } else if (menuView === 'animate') {
      // Animate ▸ (PRESENTING_EDITING): a loop the element keeps while its slide is on screen, `data-animate`
      const node = buildNode(menuTarget);
      const cur = node?.getAttribute?.('data-animate') ?? null;
      rows.push({ label: '← back', back: true, run: () => { menuView = 'main'; renderElementMenu(); } });
      rows.push({ label: `${cur === null ? '✓ ' : ''}none`, current: cur === null, run: () => commitAnimate(null) });
      for (const a of ANIMATIONS) rows.push({ label: `${a === cur ? '✓ ' : ''}${a}`, current: a === cur, run: () => commitAnimate(a) });
    } else if (menuView === 'arrange') {
      // Arrange ▸ (SVG_DIAGRAMS): several shapes lined up on the box round them, spaced evenly, or sized as the first
      const many = selectionOf();
      rows.push(backTo('main'));
      const go = (how) => () => { closeElementMenu(); several.arrange(many, how); };
      rows.push({ head: 'Align' });
      for (const [how, label] of [['left', 'Left'], ['center', 'Center'], ['right', 'Right'], ['top', 'Top'], ['middle', 'Middle'], ['bottom', 'Bottom']]) rows.push({ label, run: go(how) });
      rows.push({ head: 'Space evenly' });
      for (const [how, label] of [['across', 'Across'], ['down', 'Down']]) rows.push({ label, disabled: many.length < 3, run: many.length < 3 ? () => {} : go(how) });
      rows.push({ head: 'Same size' });
      for (const [how, label] of [['width', 'Width'], ['height', 'Height']]) rows.push({ label, run: go(how) });
    } else if (menuView === 'concepts') {
      // Concept ▸ on several shapes: one of the deck's concepts, or none, on every one of them in one write
      const many = selectionOf();
      rows.push(backTo('main'));
      const els = many.map((t) => conceptOf(t.top, t.node)?.el).filter(Boolean);
      const go = (name) => () => { closeElementMenu(); if (conceptTools) conceptTools.attach(els, name); };
      for (const name of knownConcepts()) rows.push({ label: name, run: go(name) });
      rows.push({ label: 'none (detach)', run: go(null) });
    } else if (menuView === 'concept') {
      // Concept ▸ (SPEC SVG_DIAGRAMS, #718): the shape's data-concept — one of
      // the names the deck already uses, a new one, or none
      rows.push({ label: '← back', back: true, run: () => { menuView = 'main'; renderElementMenu(); } });
      const here = conceptOf(menuTarget.top, menuTarget.clicked);
      const names = [...new Set([...knownConcepts(), ...(here?.name ? [here.name] : [])])];
      for (const name of names) rows.push({ label: `${here?.name === name ? '● ' : '○ '}${name}`, run: () => commitConcept(here?.name === name ? null : name) });
      rows.push({ label: 'New concept…', input: true, run: () => askConceptName() });
      if (here?.name) rows.push({ label: 'none (detach)', run: () => commitConcept(null) });
      // the whole list, from where the question came up: colours, pins, which slides use each (Concept colors…)
      if (editConcepts) rows.push({ label: 'Edit concepts…', run: () => { closeElementMenu(); editConcepts(here?.name ?? null); } });
    } else if (menuView === 'shape') {
      // Shape ▸ (SVG_DIAGRAMS): a new shape where the menu was opened (the
      // server writes the markup, the page puts the same node there), and,
      // from a shape inside it, the whole diagram removed
      rows.push(backTo('main'));
      const target = menuTarget; const at = menuAt;
      rows.push({ head: 'Add' });
      for (const [kind, label] of SHAPE_CHOICES) {
        rows.push({ label, run: () => { closeElementMenu(); shapes.add(target, kind, at); } });
      }
      // what the shape the menu was opened on looks like: a box's corners, a stroke's line
      if (shapes.hasCorners?.(target)) tickGroup(rows, target, 'Corners', CORNER_CHOICES, shapes.cornerState(target), shapes.setCorners);
      if (shapes.isStroke?.(target) && !shapes.isWire?.(target)) tickGroup(rows, target, 'Line', LINE_CHOICES, shapes.lineState(target), shapes.setLine);
      // what covers what (front and back): greyed where it already is
      if (shapes.isOrderable?.(target)) {
        rows.push({ head: 'Order' });
        for (const [to, label] of ORDER_CHOICES) {
          const can = shapes.canOrder(target, to);
          rows.push({ label, disabled: !can, run: can ? () => { closeElementMenu(); shapes.order(target, to); } : () => {} });
        }
      }
      // groups (SVG_DIAGRAMS): a group taken apart; a <g> the author wrote selected whole, or made a group
      const groupRows = [
        shapes.canUngroup?.(target) && { label: 'Ungroup', key: UNGROUP_CHORD, run: () => { closeElementMenu(); shapes.ungroup(target); } },
        shapes.hasWhole?.(target) && { label: 'Select the whole group', run: () => { closeElementMenu(); shapes.selectWhole(target); } },
        shapes.canMark?.(target) && { label: 'Make it a group', run: () => { closeElementMenu(); shapes.markGroup(target); } },
      ].filter(Boolean);
      if (groupRows.length) rows.push({ head: 'Group' }, ...groupRows);
      const svg = shapes.diagramOf(target);
      // the room round the drawing trimmed to an even margin (canvas.js)
      if (svg && canvas?.fits(svg)) {
        rows.push({ sep: true });
        rows.push({ label: 'Fit the canvas to the drawing', run: () => { closeElementMenu(); canvas.fit(svg); } });
      }
      if (svg && target.node !== svg && target.node !== target.top) {
        rows.push({ sep: true });
        rows.push({ label: 'Remove the whole diagram', run: () => removeHolder(target, svg) });
      }
    } else if (menuView === 'wire') {
      // Wire ▸ (SVG_DIAGRAMS, shapes.js): how it runs and its arrowheads, the
      // one it has ticked in each, then its direction turned round
      rows.push(backTo('main'));
      const target = menuTarget;
      const state = shapes.wireState(target) ?? {};
      const group = (head, choices, cur, set) => tickGroup(rows, target, head, choices, cur, set);
      group('Route', [['straight', 'Straight'], ['elbow', 'Elbow'], ['curve', 'Curved']], state.route, shapes.setRoute);
      group('Arrows', [['none', 'None'], ['end', 'End'], ['both', 'Both ends']], state.arrows, shapes.setArrows);
      group('Line', LINE_CHOICES, shapes.lineState(target), shapes.setLine);
      // its weight lives with its colour (Colors… › Stroke › Width): this row opens it there
      rows.push({ label: 'Width…', run: () => openInspect('colors', 'stroke') });
      // a label at its middle, that follows it (SVG_DIAGRAMS); the one it has, typed into
      rows.push({ label: shapes.hasLabel?.(target) ? 'Edit label…' : 'Label…', run: () => { closeElementMenu(); shapes.labelWire(target); } });
      // a click that sends a token along it, start to end (BUILD_ENTRANCES, travel)
      if (shapes.sendToken) rows.push({ label: 'Send a token along it', run: () => { closeElementMenu(); shapes.sendToken(target); } });
      rows.push({ sep: true });
      rows.push({ label: 'Reverse', run: () => { closeElementMenu(); shapes.reverse(target); } });
    } else if (menuView === 'table') {
      // Table ▸: rows and columns added and deleted in place (list-session.js)
      rows.push(backTo('main'));
      rows.push(...(tableRows?.(menuTarget, closeElementMenu) ?? []));
    } else if (menuView === 'turn') {
      // Turn ▸: a conversation's turn, its speaker and kind, one added after it, it removed (conversation-menu.js)
      rows.push(backTo('main'));
      rows.push(...(conversationMenu?.rows(menuTarget, closeElementMenu) ?? []));
    } else if (menuView === 'kind') {
      // Turn into ▸: Text, Heading, Small heading, Quote, Bullets, Numbered
      rows.push(backTo('main'));
      rows.push(...(turnInto?.rows(menuTarget, closeElementMenu) ?? []));
    } else if (menuView === 'joinkind') {
      // Turn into ▸ with several selected: one list or one quote, made of all of them
      rows.push({ label: '← back', back: true, run: () => { menuView = 'main'; renderElementMenu(); } });
      rows.push(...(turnInto?.joinRows?.(selectionOf?.() ?? [], closeElementMenu) ?? []));
    } else if (menuView === 'picture') {
      // Picture ▸ (pictures.js): replace, caption, background, its own size,
      // then how it sits in its frame (a heading names each group; Position ▸ drills)
      rows.push(backTo('main'));
      const pic = menuTarget;
      for (const p of pictures?.elementRows(pic) ?? []) {
        if (p.head || p.sep) { rows.push(p.head ? { head: p.head } : { sep: true }); continue; }
        if (p.drill) { rows.push({ label: p.label, run: drill(p.drill) }); continue; }
        rows.push({ label: p.label, current: !!p.current, disabled: !!p.disabled, run: p.disabled ? () => {} : () => { closeElementMenu(); p.run(); } });
      }
      const fig = pic.node?.parentElement?.tagName === 'FIGURE' ? pic.node.parentElement : null;
      if (fig) {
        rows.push({ sep: true });
        rows.push({ label: 'Remove the whole figure', run: () => removeHolder(pic, fig) });
      }
    } else if (menuView === 'picposition') {
      // Picture ▸ Position ▸: where a filled frame shows the picture, nine places
      rows.push(backTo('picture'));
      for (const p of pictures?.positionRows?.(menuTarget) ?? []) rows.push({ label: p.label, current: !!p.current, run: () => { closeElementMenu(); p.run(); } });
    } else if (menuView === 'slide') {
      // opened from the bar's Slide ▾ there is nothing to go back to
      if (!menuTarget.fromBar) rows.push({ label: '← back', back: true, run: () => { menuView = 'main'; renderElementMenu(); } });
      rows.push({ label: 'New slide ▸', run: () => { menuView = 'newslide'; renderElementMenu(); } });
      if (menuTarget.slide > 0) {
        rows.push({ label: 'Duplicate this slide', run: () => { closeElementMenu(); ctx.slideOp('duplicate'); } });
        rows.push({ label: 'Move slide up', run: () => { closeElementMenu(); ctx.slideOp('up'); } });
        rows.push({ label: 'Move slide down', run: () => { closeElementMenu(); ctx.slideOp('down'); } });
        rows.push({ label: 'Delete this slide', run: () => { closeElementMenu(); ctx.slideOp('delete'); } });
        // the engine's own rows for the slide: Hide / Unhide (HIDDEN_SLIDES), the palette's row
        for (const p of slideRowsOf?.(menuTarget.slide) ?? []) rows.push({ label: p.label, run: () => { closeElementMenu(); p.run(); } });
        for (const p of pictures?.slideRows(menuTarget.slide) ?? []) rows.push({ label: p.label, run: () => { closeElementMenu(); p.run(); } });
      }
    } else if (menuView === 'newslide') {
      // a new slide of a kind (PRESENTING_EDITING): a short choice, its title
      // then typed in place. Every door to a new slide opens this one list
      // (chooseNewSlide): opened straight, there is nothing to go back to.
      const pick = menuTarget.newSlide;
      // opened straight, it says where the slide goes (from the overview, after which cell)
      rows.push(pick ? { head: menuTarget.slide ? `New slide after ${menuTarget.slide}` : 'First slide' } : backTo('slide'));
      for (const [kind, label] of ctx.NEW_SLIDE_KINDS) {
        rows.push({ label, run: () => { closeElementMenu(); if (pick) pick.run(kind); else ctx.slideOp('new', { kind }).catch(() => {}); } });
      }
    } else if (menuView === 'rows') {
      rows.push(...(menuOwnRows?.() ?? []));
    } else if (menuTarget.index === null) {
      rows.push({ label: 'Edit speaker notes', run: () => { closeElementMenu(); toggleEditor(); } });
      if (ctx.editAgents.length) rows.push({ label: 'Writing tools…', run: () => { closeElementMenu(); ctx.openWriting(); } });
      // the slide's <section> in the author's code editor (open-in-editor.js)
      if (openInEditor) { const slide = menuTarget.slide; rows.push({ label: 'Open this slide in your editor', run: () => { closeElementMenu(); openInEditor.openSlide(slide); } }); }
      rows.push({ label: 'Slide ▸', run: () => { menuView = 'slide'; renderElementMenu(); } });
    } else if (severalAt(menuTarget)) {
      // Several selected, and the menu opened on one of them (PRESENTING_EDITING):
      // only what applies to all of them, each one write and one undo (several.js)
      const many = selectionOf();
      const go = (fn) => () => { closeElementMenu(); fn(); };
      rows.push({ head: `${many.length} selected` });
      rows.push({ label: 'Colors…', run: () => openInspect('colors') });
      // several shapes of one diagram: lined up, spaced, sized together, and one concept (SVG_DIAGRAMS)
      const shapesHere = several.areShapes?.(many);
      if (shapesHere) {
        // Group (SVG_DIAGRAMS): one `<g data-group>` round them, picked as one from then on
        if (shapes?.group) rows.push({ label: 'Group', key: GROUP_CHORD, run: go(() => shapes.group(many)) });
        rows.push({ label: 'Arrange ▸', run: keepSelection('arrange') });
        rows.push({ label: 'Concept ▸', run: keepSelection('concepts') });
      } else {
        rows.push({ label: 'Type…', run: () => openInspect('type') });
        if (styleClip) rows.push({ label: 'Paste style', key: styleClip.keys.paste, disabled: !styleClip.has(), run: styleClip.has() ? go(() => several.pasteStyle(many)) : () => {} });
        rows.push({ label: 'Move up', run: go(() => several.move(many, -1)) });
        rows.push({ label: 'Move down', run: go(() => several.move(many, 1)) });
        // several paragraphs, headings, quotes or lists: one list or one quote (turn-into.js)
        if (turnInto?.joinRows?.(many, closeElementMenu)?.length) rows.push({ label: 'Turn into ▸', run: () => { menuView = 'joinkind'; renderElementMenu(); } });
      }
      rows.push({ label: 'Duplicate', key: DUPLICATE_CHORD, run: go(() => several.duplicate(many)) });
      rows.push({ label: 'Remove', key: '⌫', run: go(() => several.remove(many)) });
    } else {
      // The element menu (PRESENTING_EDITING): the same short list for every
      // element, in the same order, so a row is found where it was last time;
      // a row that cannot act here is greyed, not gone. What only some
      // elements have (a table's rows, a picture's, a wire's, a diagram's
      // shapes, a concept) is ONE submenu row each, just above Slide ▸.
      //
      // No notes row here: the notes are the slide's, not the element's, and
      // the background right-click, S, the bar's Notes and the palette all
      // open them.
      const t = menuTarget;
      const nested = t.node && t.node !== t.top;
      const noop = () => {};
      if (inspectHook) rows.push({ label: 'Inspect', run: () => openInspect() });
      // a diagram's group has no paint of its own (SVG_DIAGRAMS): its members keep theirs
      const aGroup = !!shapes?.isGroup?.(t);
      rows.push({ label: 'Colors…', disabled: aGroup, run: aGroup ? noop : () => openInspect('colors') });
      rows.push({ label: 'Type…', run: () => openInspect('type') });
      // the format painter: this element's look onto another (style-clip.js)
      if (styleClip) {
        rows.push({ label: 'Copy style', key: styleClip.keys.copy, run: () => { closeElementMenu(); styleClip.copy(t); } });
        const can = styleClip.has();
        rows.push({ label: 'Paste style', key: styleClip.keys.paste, disabled: !can, run: can ? () => { closeElementMenu(); styleClip.paste(t); } : noop });
      }
      const fx = currentEffect(t);
      rows.push({ label: fx ? `Build: ${fx} ▸` : fx === '' ? 'Build: the default ▸' : 'Build ▸', run: drill('effects') });
      if (buildEdit) {
        const loop = buildNode(t)?.getAttribute?.('data-animate');
        rows.push({ label: loop ? `Animate: ${loop} ▸` : 'Animate ▸', run: drill('animate') });
      }
      // up or down the slide, or among its siblings for a block inside a column;
      // greyed at the ends and inside a diagram (element-move.js)
      if (elementMove) {
        for (const [dir, label, key] of [[-1, 'Move up', elementMove.keys.up], [1, 'Move down', elementMove.keys.down]]) {
          // on a diagram's shape, up is forward and down is backward: what covers what (front and back);
          // a block inside a column moves among its own siblings (element-move.js decides)
          const shape = nested && shapes?.isOrderable?.(t);
          const to = dir < 0 ? 'forward' : 'backward';
          const can = shape ? shapes.canOrder(t, to) : elementMove.canMove(t, dir);
          rows.push({ label, key, disabled: !can, run: !can ? noop : shape ? () => { closeElementMenu(); shapes.order(t, to); } : () => { closeElementMenu(); elementMove.move(t, dir); } });
        }
      }
      const dup = canDuplicate(t);
      rows.push({ label: 'Duplicate', key: DUPLICATE_CHORD, disabled: !dup, run: dup ? () => { closeElementMenu(); duplicateElement(t); } : noop });
      // the system clipboard (clipboard.js): the element as the file has it, here or in another deck
      if (clipboardOps) {
        rows.push({ label: 'Copy', key: IS_MAC ? '⌘C' : 'Ctrl+C', run: () => { closeElementMenu(); clipboardOps.copy(); } });
        rows.push({ label: 'Cut', key: IS_MAC ? '⌘X' : 'Ctrl+X', run: () => { closeElementMenu(); clipboardOps.cut(); } });
        rows.push({ label: 'Paste', key: IS_MAC ? '⌘V' : 'Ctrl+V', run: () => { closeElementMenu(); clipboardOps.paste(); } });
      }
      // what is selected: a shape picked in a diagram goes alone (its holder is under Shape ▸)
      rows.push({ label: 'Remove', key: '⌫', run: () => commitRemove(t) });
      rows.push({ label: 'Edit content (HTML)', run: () => { closeElementMenu(); ctx.openElementContentEditor(t); } });
      // its line in the deck file, in the author's code editor (open-in-editor.js)
      if (openInEditor) rows.push({ label: 'Open in your editor', run: () => { closeElementMenu(); openInEditor.open(editorAddress(t), 'the element'); } });
      if (ctx.editAgents.length) rows.push({ label: 'Writing tools…', run: () => { closeElementMenu(); ctx.openWriting({ group: 'text' }); } });
      // the contextual rows, each one submenu, only where it applies
      // Turn into ▸ (turn-into.js): a text block made another kind, the one it is ticked
      if (turnInto?.rows(t, closeElementMenu)?.length) rows.push({ label: 'Turn into ▸', run: drill('kind') });
      if (conversationMenu?.rows(t, closeElementMenu)?.length) rows.push({ label: 'Turn ▸', run: drill('turn') });
      if (tableRows?.(t, closeElementMenu)?.length) rows.push({ label: 'Table ▸', run: drill('table') });
      if (pictures?.elementRows(t)?.length) rows.push({ label: 'Picture ▸', run: drill('picture') });
      if (shapes?.isWire?.(t)) rows.push({ label: 'Wire ▸', run: drill('wire') });
      if (shapes?.diagramOf(t)) rows.push({ label: 'Shape ▸', run: drill('shape') });
      if (!aGroup && conceptOf(t.top, t.clicked)) rows.push({ label: 'Concept ▸', run: drill('concept') });
      rows.push({ label: 'Slide ▸', run: drill('slide') });
    }
    // a heading (`head`) names the rows under it and a `sep` rules a line:
    // neither is a row, so the arrows and the selection skip them
    menuRows = rows.filter((r) => !r.head && !r.sep);
    let i = 0;
    for (const r of rows) {
      if (r.head || r.sep) {
        const el = document.createElement('div');
        el.className = r.head ? 'cm-head' : 'cm-sep';
        el.setAttribute('role', r.head ? 'presentation' : 'separator');
        if (r.head) el.textContent = r.head;
        list.appendChild(el);
        continue;
      }
      const at = i++;
      const row = document.createElement('div');
      row.className = 'cm-row' + (r.back ? ' cm-back' : '') + (r.disabled ? ' cm-disabled' : '');
      row.setAttribute('role', 'option');
      if (r.disabled) row.setAttribute('aria-disabled', 'true');
      row.textContent = r.label;
      if (r.key) row.append(Object.assign(document.createElement('span'), { className: 'cm-key', textContent: r.key }));
      row.addEventListener('mouseenter', () => selectElementRow(at, false));
      row.addEventListener('click', r.run);
      list.appendChild(row);
    }
    // a list of choices opened straight (New slide's kinds) has its first, the common one, ready for ⏎
    selectElementRow(menuView === 'newslide' ? Math.max(0, menuRows.findIndex((r) => !r.back)) : 0, false);
    // a submenu taller than the one it replaced still fits on the deck: moved up, never off it
    const card = menuEl?.querySelector('.cm-card');
    if (card?.style.top) {
      const room = root.getBoundingClientRect().height - card.offsetHeight - 4;
      if (parseFloat(card.style.top) > room) card.style.top = Math.max(4, room) + 'px';
    }
  }
  /** A submenu row's run: the menu redrawn as `view`. */
  function drill(view) { return () => { menuView = view; renderElementMenu(); }; }
  /** A submenu opened on several selected: the click stays in the menu, so the slide never hears it and lets go of them. */
  function keepSelection(view) { return (e) => { e?.stopPropagation?.(); menuView = view; renderElementMenu(); }; }
  /** A submenu's way back to `view`. */
  function backTo(view) { return { label: '← back', back: true, run: drill(view) }; }

  /** Can Duplicate act on what `t` selects? A diagram's shape by its own route, anything else the file has. */
  function canDuplicate(t) {
    if (!t?.top || !Number.isInteger(t.index)) return false;
    const svg = shapes?.diagramOf(t);
    if (svg && t.node && t.node !== svg && t.node !== t.top) return !!shapes.canDuplicate(t);
    if (!addContent) return false;
    if (t.top.matches?.('aside, script, style')) return false;
    return !t.node || t.node === t.top || pathFrom(t.top, t.node) !== null;
  }
  /** Duplicate what `t` selects (the menu's Duplicate, ⌘D): a diagram's shape there, anything else in the file. */
  function duplicateElement(t) {
    if (!ctx.editAvailable) { toast(cannot('duplicating'), TOAST.normal); return null; }
    if (!canDuplicate(t)) { toast('select an element to duplicate it', TOAST.short); return null; }
    const svg = shapes?.diagramOf(t);
    if (svg && t.node && t.node !== svg && t.node !== t.top) return shapes.duplicate(t);
    return addContent.duplicate(t);
  }
  /**
   * Where `t` is in the file, for Open in your editor: the element by its raw
   * index, a node picked inside it by the file's path and its tag; a node the
   * engine drew (no path) opens at the element that holds it.
   */
  function editorAddress(t) {
    const node = t.node && t.node !== t.top ? t.node : null;
    const path = node ? pathFrom(t.top, node) : null;
    return path ? { slide: t.slide, index: t.index, path, tag: node.tagName.toLowerCase() } : { slide: t.slide, index: t.index };
  }
  /** Remove `holder`, what holds the selection (the diagram a shape is in, the figure a picture is in): the element, or the node in it. */
  function removeHolder(t, holder) {
    return holder === t.top ? commitRemove(t, { whole: true }) : commitRemove({ ...t, node: holder });
  }

  function selectElementRow(i, scroll) {
    const rows = menuEl.querySelectorAll('.cm-row');
    if (!rows.length) return;
    menuSel = selectInList(rows, i, 'cm-selected', { scroll });
    activeOption(menuEl.querySelector('.cm-list'), rows[menuSel]);
  }

  function openElementMenu(x, y, target, view = 'main', { above = false, rows = null, label = 'Element edit menu' } = {}) {
    menuTarget = target;
    menuAt = { x, y };
    menuView = view;
    menuOwnRows = rows;
    menuEl = document.createElement('div');
    menuEl.className = 'decklight-ctxmenu';
    const card = document.createElement('div');
    card.className = 'cm-card';
    const list = document.createElement('div');
    list.className = 'cm-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', label);
    card.appendChild(list);
    menuEl.appendChild(card);
    list.tabIndex = -1;
    mountOverlay(root, menuEl, { modal: false });
    renderElementMenu();
    list.focus({ preventScroll: true });
    // Anchored at the click, but never pushed off the deck's own box — a menu
    // that opens partway off-screen is not "cursor-anchored", it is broken.
    const rect = root.getBoundingClientRect();
    const left = Math.min(x - rect.left, rect.width - card.offsetWidth - 4);
    // `above`: the point is the menu's bottom edge, for a menu that opens up from the editing bar
    const top = Math.min(y - rect.top - (above ? card.offsetHeight : 0), rect.height - card.offsetHeight - 4);
    card.style.left = Math.max(4, left) + 'px';
    card.style.top = Math.max(4, top) + 'px';
    closeOnBackdrop(menuEl, closeElementMenu);
  }

  /** A message about something just removed, with an Undo button on it, gone on its own after a while. */
  function undoToast(said, ms = 9000) {
    if (!actionToast) { toast(`${said} — ${UNDO_CHORD} takes it back`, TOAST.long); return; }
    const t = actionToast(said, [[`Undo (${UNDO_CHORD})`, () => { deckHistory('undo'); }]]);
    setTimeout(() => t.close?.(), ms);
  }

  async function commitRemove(target = menuTarget, { whole = false } = {}) {
    const { slide, index } = target;
    closeElementMenu();
    if (index === null) { toast('nothing selected to remove', TOAST.brief); return; }
    // a node picked inside a diagram goes alone, by the file's path to it
    const node = whole ? null : target.node && target.node !== target.top ? target.node : null;
    const path = node ? pathFrom(target.top, node) : null;
    if (node && !path) { toast('that node is the engine’s, not the file’s — nothing to remove', TOAST.short); return; }
    // a block inside a column goes in place: the page takes it off as the file does, no reload
    const sec = target.top?.closest?.('section');
    if (node && atDepth(target.top, node) && sec && !sec.hasAttribute('data-template') && !sec.querySelector('.terminal, video, audio, iframe, canvas')) {
      try {
        const j = await commit.post(EDIT_ROUTES.postElementRemove, { slide, index, path, tag: node.tagName.toLowerCase() });
        if (!j.changed) { toast('nothing to remove'); return; }
        node.remove();
        instance.refreshSlide?.(sec);
        undoToast(`removed from slide ${slide}`);
      } catch (e) {
        toast(`remove failed: ${commit.why(e)}`, TOAST.sentence);
      }
      return;
    }
    try {
      const res = await writeFetch(ctx.editBase + EDIT_ROUTES.postElementRemove.path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(path ? { slide, index, path, tag: node.tagName.toLowerCase() } : { slide, index }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || res.status);
      if (j.changed) {
        toast('element removed — reloading', TOAST.brief);
        try { sessionStorage.setItem(SAID_KEY, JSON.stringify({ said: `element removed from slide ${slide}`, undo: true, t: Date.now() })); } catch { /* said here only */ }
      } else toast('nothing to remove');
    } catch (e) {
      toast(`remove failed: ${String(e.message || e)}`, TOAST.sentence);
    }
  }

  async function commitEffect(effect) {
    const { slide, index, top } = menuTarget;
    const node = buildNode(menuTarget);
    closeElementMenu();
    // in place where it can be (build-edit.js): the page shows it, the slide steps to it, one undo
    if (buildEdit && node) { await buildEdit.set(node, { effect }, effect === null ? 'build removed' : `effect: ${effect}`); return; }
    const path = node && node !== top ? pathFrom(top, node) : [];
    if (!path) { toast('that node is the engine’s, not the file’s — give its block the build', TOAST.short); return; }
    // the page the write reloads selects it again, and so steps the slide to
    // the click that shows it: a build given on step 0 does not hide it
    reselectAfterReload({ slide, index, path });
    try {
      const res = await writeFetch(ctx.editBase + EDIT_ROUTES.postElementEffect.path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(path.length ? { slide, index, path, tag: node.tagName.toLowerCase(), effect } : { slide, index, effect }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || res.status);
      if (j.changed === false) forgetReselect();
      toast(effect === null ? 'effect removed — reloading' : `effect: ${effect} — reloading`);
    } catch (e) {
      forgetReselect();
      toast(`effect save failed: ${String(e.message || e)}`, TOAST.sentence);
    }
  }

  async function commitAnimate(name) {
    const node = buildNode(menuTarget);
    closeElementMenu();
    if (node && buildEdit) await buildEdit.set(node, { animate: name }, name ? `animate: ${name}` : 'animation off');
  }

  // "Concept ▸" — the shape's data-concept (SPEC SVG_DIAGRAMS, #718): set on
  // the shape, or taken off the element that carries it (a group's, when the
  // shape has it from its group). One POST, one undo entry; the reload the
  // write brings repaints the shape in its concept's slot.
  async function commitConcept(name) {
    const { slide, index, top, clicked } = menuTarget;
    const here = conceptOf(top, clicked);
    closeElementMenu();
    if (!here) { toast('nothing here to name — right-click a shape in a diagram', TOAST.short); return; }
    if (name !== null && !/^[a-z][a-z0-9-]{0,40}$/i.test(name)) { toast('a concept is a name: letters, digits and dashes, starting with a letter', TOAST.normal); return; }
    // the engine's concept tools write it in place and offer the look-alikes;
    // without them (a harness), the old one-shape write and its reload
    if (conceptTools) { await conceptTools.attach([here.el], name); return; }
    await postConcept({ slide, index, path: here.path, tag: here.tag, concept: name }, name);
  }
  let conceptTools = null;
  let styleClip = null;   // copy style / paste style (style-clip.js), handed in by the engine
  let elementMove = null;   // moving things within a slide (element-move.js), handed in by the engine
  let buildEdit = null;     // a node's build settings, changed in place (build-edit.js), handed in by the engine
  let several = null;       // what changes several selected elements at once (several.js), handed in by the engine
  let selectionOf = null;   // everything selected now, the primary first (editbar.js)
  /** Is the menu about several selected (opened on one of them, with more than one)? */
  const severalAt = (t) => { const many = several && selectionOf ? selectionOf() : []; return many.length > 1 && !!t?.top && many.some((x) => x.top === t.top); };
  let openInEditor = null;  // a slide or an element at its line in the author's editor (open-in-editor.js), handed in by the engine
  let tableRows = null;   // the table menu's rows for a right-clicked cell (list-session.js), handed in by authoring.js
  let turnInto = null;    // Turn into ▸ for a text block (turn-into.js), handed in by the engine
  let conversationMenu = null;   // Turn ▸ for a conversation's turn (conversation-menu.js), handed in by the engine
  let clipboardOps = null; // Copy, Cut and Paste on the element menu (clipboard.js), handed in by the engine
  let pictures = null;    // a picture's rows and Slide ▸'s background ones (pictures.js), handed in by the engine
  let slideRowsOf = null; // the engine's rows for Slide ▸ / Slide ▾, for slide N: Hide this slide (HIDDEN_SLIDES)
  let shapes = null;      // a diagram's shapes moved, added, duplicated (shapes.js), handed in by the engine
  let canvas = null;      // a diagram's canvas: its room and its fit (canvas.js), handed in by the engine
  let addContent = null;  // Add and Duplicate in place (add-content.js), handed in by the engine
  let editConcepts = null;   // the engine's door to Concept colors… (`fn(name)`), for the Concept ▸ submenu
  /**
   * Where a shape's concept lives in the FILE: `{ slide, index, path, tag,
   * name, el }` for the element that carries (or would carry) its
   * `data-concept`, the group's when the shape has it from its group. Null off
   * a diagram, or on a slide with no per-element mapping.
   */
  function conceptTarget(shape) {
    const t = elementTargetOf(shape);
    if (!t?.top || t.index === null) return null;
    // a shape (or its label) resolves to whatever holds its concept; the holder itself (a group) is its own answer
    const path = shape.hasAttribute?.('data-concept') ? pathFrom(t.top, shape) : null;
    const here = path ? { name: shape.getAttribute('data-concept'), el: shape, path, tag: shape.tagName.toLowerCase() } : conceptOf(t.top, shape);
    return here ? { slide: t.slide, index: t.index, path: here.path, tag: here.tag, name: here.name, el: here.el } : null;
  }
  /**
   * `data-concept` on many elements, in place and in ONE write (`Z` takes the
   * batch back): `targets` from conceptTarget, `concept` a name or null. The
   * page that asked already shows it (the caller repaints); every other page
   * reloads. Resolves to the number written, or throws with the server's word.
   */
  async function writeConcepts(targets, concept) {
    const items = targets.map(({ slide, index, path, tag }) => ({ slide, index, path, tag }));
    return commit.post(EDIT_ROUTES.postElementConcepts, { items, concept });
  }
  async function postConcept({ slide, index, path, tag, concept }, name) {
    try {
      const res = await writeFetch(ctx.editBase + EDIT_ROUTES.postElementConcept.path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slide, index, path, tag, concept }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || res.status);
      toast(!j.changed ? 'concept unchanged' : name === null ? `detached from its concept — reloading · ${UNDO_CHORD} takes it back` : `now the “${name}” concept — reloading · ${UNDO_CHORD} takes it back`);
    } catch (e) {
      toast(`concept not saved: ${String(e.message || e)}`, TOAST.sentence);
    }
  }
  /** "New concept…": a name typed into the menu itself; ⏎ sets it, Esc goes back. */
  function askConceptName() {
    const list = menuEl?.querySelector('.cm-list');
    if (!list) return;
    list.textContent = '';
    const row = document.createElement('div');
    row.className = 'cm-row cm-input';
    const input = document.createElement('input');
    input.type = 'text'; input.placeholder = 'concept name — agent, tools, data…'; input.setAttribute('aria-label', 'New concept name');
    input.addEventListener('keydown', (e) => {
      if (isImeKey(e)) return;
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); const v = input.value.trim(); if (v) commitConcept(v); }
      else if (e.key === 'Escape') { e.preventDefault(); menuView = 'concept'; renderElementMenu(); }
    });
    row.appendChild(input);
    list.appendChild(row);
    menuRows = [];
    input.focus();
  }

  // "Inspect", "Colors…" and "Type…" (PRESENTING): one panel, the inspector,
  // whose Colors and Type tabs are the colour card's editors. The engine owns
  // the inspector and hands this module the door to it.
  let inspectHook = null;
  function openInspect(tab = 'info', side = null) {
    const target = menuTarget;
    closeElementMenu();
    inspectHook?.(target, tab, side);
  }

  /**
   * A colour or type pick from the inspector, saved IN PLACE: the page already
   * shows it, so the write is quiet and nothing reloads (the panel stays
   * open); every other page of the deck is told, and reloads. One POST and one
   * undo entry per pick.
   */
  const saveStyles = ({ slide, index, edits, concept = null }) => commit.send(EDIT_ROUTES.postElementStyle, { slide, index, edits, concept });
  return {
    get elementEditOn() { return elementEditOn; },
    get menuEl() { return menuEl; },
    get menuRows() { return menuRows; },
    get menuSel() { return menuSel; },
    get menuTarget() { return menuTarget; },
    elementEditListeners,
    syncEditing,
    elementTargetOf,
    closeElementMenu,
    duplicateElement,
    selectElementRow,
    openElementMenu,
    undoToast,
    commitRemove,
    get conceptTools() { return conceptTools; }, set conceptTools(v) { conceptTools = v; },
    get styleClip() { return styleClip; }, set styleClip(v) { styleClip = v; },
    get elementMove() { return elementMove; }, set elementMove(v) { elementMove = v; },
    get buildEdit() { return buildEdit; }, set buildEdit(v) { buildEdit = v; },
    get several() { return several; }, set several(v) { several = v; },
    get selectionOf() { return selectionOf; }, set selectionOf(v) { selectionOf = v; },
    get openInEditor() { return openInEditor; }, set openInEditor(v) { openInEditor = v; },
    get tableRows() { return tableRows; }, set tableRows(v) { tableRows = v; },
    get turnInto() { return turnInto; }, set turnInto(v) { turnInto = v; },
    get conversationMenu() { return conversationMenu; }, set conversationMenu(v) { conversationMenu = v; },
    get clipboardOps() { return clipboardOps; }, set clipboardOps(v) { clipboardOps = v; },
    get pictures() { return pictures; }, set pictures(v) { pictures = v; },
    get slideRowsOf() { return slideRowsOf; }, set slideRowsOf(v) { slideRowsOf = v; },
    get shapes() { return shapes; }, set shapes(v) { shapes = v; },
    get canvas() { return canvas; }, set canvas(v) { canvas = v; },
    get addContent() { return addContent; }, set addContent(v) { addContent = v; },
    get editConcepts() { return editConcepts; }, set editConcepts(v) { editConcepts = v; },
    conceptTarget,
    writeConcepts,
    postConcept,
    get inspectHook() { return inspectHook; }, set inspectHook(v) { inspectHook = v; },
    saveStyles,
  };
}
