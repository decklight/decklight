// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Editing, as one thing you can see — SPEC PRESENTING, write mode.
//
// Write mode could edit a word (double-click), add a picture (drop a file),
// change a layout (L), edit the notes (S), act on an element (E, then a
// right-click), act on the slide (five palette rows), and take it all back
// (Z). Eight doors, each learnt separately, none of them on screen: the only
// way to know editing existed was to already know the keys.
//
// Editing is on in write mode (E, L and bare Z have since gone), and it has a face:
//
//   THE BAR, along the bottom of the deck: Text, Add ▾ (add-content.js), Picture, Layout, Notes,
//   Slide ▾, Undo, Redo, Done — each with the key it stands for, so the keys
//   are learnt by using the bar rather than needed before it.
//
//   SELECTION: a click on an element selects it (outlined, with a ⋯ handle at
//   its corner that opens the element's menu by left-click). With the bar on,
//   what waits behind a build is shown dimmed rather than hidden, so it takes
//   the click too, and selecting it steps the slide to the click that shows it. With something
//   selected, ⏎ edits it in place when it is text and opens its menu when it
//   is not, ⌫ removes it (the undo chord takes it back), Esc lets it go. The right-click
//   menu and the drop still work exactly as before, and the double-click
//   edits only while editing is on: the bar
//   is a surface over them, not a replacement.
//
// Nothing here writes to the file. Every action goes through the route the
// key or the gesture already used, so each one lands on the same undo stack.

import { authoredTop, authoredIndex } from './design-system.js';
import { stepShowing } from './builds.js';
import { editableTarget, formulaTarget, svgTextTarget, CODE_EDITABLE } from './authoring.js';
import { pickNode, isDrawn, isWireNode, wireMiddle, createSpotlight, createFrame, nodeForClick, atDepth, groupAbove } from './pick.js';
import { UNDO_CHORD, REDO_CHORD } from './undo-chord.js';
import { readPref, readJson, writePref, writeJson } from './prefs.js';
import { pathFrom } from './colorpicker.js';
import { TOAST } from './durations.js';

/** The path below its element of what a selection picked inside it (a block in a column), or null for the element itself. */
export const innerPath = (t) => (t?.node && t.top && t.node !== t.top ? pathFrom(t.top, t.node) : null);

const BUTTONS = [
  { id: 'text', label: 'Text', key: '⏎', title: 'select some text and press Enter, or double-click it' },
  { id: 'add', label: 'Add ▾', key: '', title: 'add a heading, text, a list, a quote, a table, code, two columns, a diagram, a chart or a picture' },
  { id: 'picture', label: 'Picture', key: '', title: 'add a picture (or drop one onto the slide)' },
  { id: 'layout', label: 'Layout', key: '', title: 'choose how this slide is arranged: a template of the deck\'s design system, or a built-in layout' },
  { id: 'build', label: 'Build ▾', key: '', title: 'how the selected element arrives: fade, zoom, draw… (select it first)' },
  { id: 'notes', label: 'Notes', key: 'S', title: 'edit the speaker notes' },
  { id: 'slide', label: 'Slide ▾', key: '', title: 'new, duplicate, move or delete this slide' },
  { id: 'undo', label: 'Undo', key: UNDO_CHORD, title: 'take the last edit back' },
  { id: 'redo', label: 'Redo', key: REDO_CHORD, title: 'put it back' },
  { id: 'lock', label: 'Lock', key: '', title: 'lock the deck: nothing changes the file until you unlock it' },
];

// ── a selection across a reload ─────────────────────────────────────────────
// A write that reloads the page (a build effect chosen) asks for the same node
// to be selected on the page that comes, which steps the slide to show it.
const RESELECT_KEY = 'decklight-edit-reselect:' + (typeof location !== 'undefined' ? location.pathname : '');
/** Select slide `slide`'s element `index` (the node at `path` below it) again once the reload has come. */
export function reselectAfterReload({ slide, index, path = [] }) {
  try { sessionStorage.setItem(RESELECT_KEY, JSON.stringify({ slide, index, path, t: Date.now() })); } catch { /* no storage: the reload lands on the slide, nothing selected */ }
}
/** Taken back on a write that did not land: nothing to reselect. */
export function forgetReselect() {
  try { sessionStorage.removeItem(RESELECT_KEY); } catch { /* fine */ }
}
const INJECTED_ON_PATH = '.draw-head, .draw-mask, .travel-token, [data-ds-injected]';
/** The live node at the file's `path` below `top`, counted as pathFrom counts it (the engine's own nodes skipped). */
function nodeAtFilePath(top, path) {
  let cur = top;
  for (const i of path) {
    cur = [...cur.children].filter((c) => !c.matches(INJECTED_ON_PATH))[i];
    if (!cur) return null;
  }
  return cur;
}

export function createEditBar({
  root, instance, editmode, authoring, toast, debugLog = () => {},
  toggleEditor, cycleLayout, deckHistory, enabled = () => true,
  addMenu = null, layoutMenu = null,
}) {
  let bar = null, handle = null, fileInput = null;
  let selected = null;   // the element target (editmode.elementTargetOf) under the outline
  let hovered = null;    // the top-level element under the pointer
  // inside a diagram the selection is a node, not the block (pick.js): framed
  // by a box (SVG takes no outline), and a shape under the pointer glows
  const spot = createSpotlight(root);
  const frame = createFrame(root);

  // Editing on is one thing; the bar on screen is another. The bar can be
  // hidden by the person (a palette row, remembered per deck) and hides
  // itself in fullscreen, which in write mode is a rehearsal, not an edit.
  // Hidden, every door the bar names still works — double-click, drop, S,
  // the right-click menu — because the bar is a surface over them.
  const HIDE_KEY = 'decklight-editbar-hidden:' + location.pathname;
  let hiddenByUser = false;
  hiddenByUser = readPref(HIDE_KEY) === '1';   // no storage: shown
  const inFullscreen = () => !!document.fullscreenElement;
  const editingOn = () => editmode.elementEditOn() && enabled();
  const on = () => editingOn() && !hiddenByUser && !inFullscreen();
  function setHidden(want) {
    hiddenByUser = want;
    writePref(HIDE_KEY, want ? '1' : null);   // no storage: this page only
    sync();
    toast(want ? 'the bar is hidden — editing stays on; Show the bar in the palette brings it back' : 'the bar is back', TOAST.short);
  }
  document.addEventListener('fullscreenchange', () => sync());

  // ── the steps still to come, shown or hidden (PRESENTING_EDITING) ──────────
  // With the bar on, what waits behind a build is shown dimmed so it takes a
  // click. The author can switch that off to step through a slide as the
  // audience sees it, click by click, without leaving write mode: `D`, a
  // palette row, the Builds tab's checkbox, and the bar's chip while it is
  // off. Remembered per deck in this browser; never the file, a print, an
  // export or a presentation, which show the builds as they play anyway.
  const WAITING_KEY = 'decklight-show-waiting:' + location.pathname;
  let showWaiting = readPref(WAITING_KEY) !== '0';   // no storage: shown
  const waitingListeners = new Set();
  function setShowWaiting(want) {
    want = !!want;
    if (want === showWaiting) return;
    showWaiting = want;
    writePref(WAITING_KEY, want ? null : '0');   // no storage: this page only
    sync();
    for (const fn of waitingListeners) fn(want);
  }
  const inOverlay = (node) => !!node?.closest?.('.decklight-narr, .decklight-ctxmenu, .decklight-palette, .decklight-editbar, .decklight-touch-controls, .decklight-controls, .decklight-layout-picker');

  // ── the bar ───────────────────────────────────────────────────────────────
  function layoutLabel() {
    const sec = instance._sections[instance.state.slide - 1];
    // a slide on a template is laid out by it: the bar names the template
    const template = sec?.getAttribute('data-template') || '';
    return template.includes('/') ? template : sec?.getAttribute('data-layout') || 'auto';
  }
  function mount() {
    if (bar) return;
    bar = document.createElement('div');
    bar.className = 'decklight-editbar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Editing');
    bar.append(grip());
    for (const b of BUTTONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `eb-btn eb-${b.id}`;
      btn.title = b.title;
      btn.dataset.action = b.id;
      if (b.id === 'layout') btn.setAttribute('aria-haspopup', 'dialog');
      const label = document.createElement('span');
      label.className = 'eb-label';
      label.textContent = b.label;
      btn.append(label);
      if (b.key) {
        const key = document.createElement('kbd');
        key.className = 'eb-key';
        key.textContent = b.key;
        btn.append(key);
      }
      // the pointer down must not steal focus from an inline edit in progress
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', (e) => { e.stopPropagation(); run(b.id, btn, e); });
      bar.append(btn);
    }
    // the steps still to come hidden: said at the end of the bar, so the empty
    // space never reads as lost content; a click shows them again
    const ahead = document.createElement('button');
    ahead.type = 'button';
    ahead.className = 'eb-ahead';
    ahead.title = 'the steps still to come are hidden: the slide plays as the audience sees it (D shows them)';
    ahead.append(Object.assign(document.createElement('span'), { className: 'eb-label', textContent: 'Steps ahead hidden' }),
      Object.assign(document.createElement('span'), { className: 'eb-x', textContent: '✕', ariaHidden: 'true' }));
    ahead.setAttribute('aria-label', 'Steps ahead hidden: show them');
    ahead.hidden = showWaiting;
    ahead.addEventListener('mousedown', (e) => e.preventDefault());
    ahead.addEventListener('click', (e) => { e.stopPropagation(); setShowWaiting(true); });
    bar.append(ahead);
    paintHistory();
    root.appendChild(bar);
    placeBar(readPlace());
    fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/*';
    fileInput.multiple = true;
    fileInput.className = 'eb-file';
    fileInput.setAttribute('aria-label', 'picture to add');
    fileInput.addEventListener('change', () => {
      const files = Array.from(fileInput.files ?? []);
      fileInput.value = '';
      if (files.length) authoring.addPictures(files, { afterIndex: selected?.index ?? null, afterPath: innerPath(selected) });
    });
    bar.append(fileInput);
    refresh();
  }
  // ── the grip: the bar moves (PRESENTING) ──────────────────────────────────
  // The bar sits along the bottom, which is sometimes where the slide's
  // content is. A grip at its left edge drags it anywhere on the stage; the
  // place is remembered per deck as fractions of the stage, so it survives a
  // resize; a double-click on the grip puts it back at the bottom centre.
  const PLACE_KEY = 'decklight-editbar-at:' + location.pathname;
  function readPlace() {
    const v = readJson(PLACE_KEY);
    return v && Number.isFinite(v.fx) && Number.isFinite(v.fy) ? v : null;
  }
  function keepPlace(place) {
    if (place) writeJson(PLACE_KEY, place); else writePref(PLACE_KEY, null);   // no storage: the bar moves for this page only
  }
  /** Put the bar at `place` ({ fx, fy }: its centre, as fractions of the stage), or back at the bottom centre. */
  function placeBar(place) {
    if (!bar) return;
    if (!place) {
      bar.classList.remove('eb-moved');
      bar.style.left = ''; bar.style.top = '';
      return;
    }
    const R = root.getBoundingClientRect(), B = bar.getBoundingClientRect();
    const w = B.width || 1, h = B.height || 1;
    // clamped so a place remembered on a wider stage is still reachable
    const x = Math.min(Math.max(place.fx * R.width - w / 2, 4), Math.max(4, R.width - w - 4));
    const y = Math.min(Math.max(place.fy * R.height - h / 2, 4), Math.max(4, R.height - h - 4));
    bar.classList.add('eb-moved');
    bar.style.left = `${x}px`; bar.style.top = `${y}px`;
  }
  function grip() {
    const g = document.createElement('span');
    g.className = 'eb-grip';
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', 'move the bar');
    g.title = 'drag to move the bar · double-click to put it back';
    g.textContent = '⠿';
    let drag = null;   // { id, dx, dy }: the pointer, and where in the bar it took hold
    // The moves and the release are listened for on the window for the
    // length of the drag, not on the grip: a fast drag leaves the grip behind
    // before the next move event, and capture is not something every pointer
    // grants.
    const move = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const R = root.getBoundingClientRect(), B = bar.getBoundingClientRect();
      const x = Math.min(Math.max(e.clientX - R.left - drag.dx, 4), Math.max(4, R.width - B.width - 4));
      const y = Math.min(Math.max(e.clientY - R.top - drag.dy, 4), Math.max(4, R.height - B.height - 4));
      bar.classList.add('eb-moved');
      bar.style.left = `${x}px`; bar.style.top = `${y}px`;
    };
    const release = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      drag = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      bar.classList.remove('eb-dragging');
      const R = root.getBoundingClientRect(), B = bar.getBoundingClientRect();
      if (!bar.classList.contains('eb-moved')) return;
      keepPlace({ fx: (B.left - R.left + B.width / 2) / R.width, fy: (B.top - R.top + B.height / 2) / R.height });
    };
    g.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();   // no text selection, no focus change for an inline edit in progress
      const B = bar.getBoundingClientRect();
      drag = { id: e.pointerId, dx: e.clientX - B.left, dy: e.clientY - B.top };
      bar.classList.add('eb-dragging');
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', release);
      window.addEventListener('pointercancel', release);
    });
    g.addEventListener('dblclick', (e) => { e.preventDefault(); keepPlace(null); placeBar(null); });
    g.addEventListener('mousedown', (e) => e.preventDefault());
    return g;
  }
  window.addEventListener('resize', () => { if (bar?.classList.contains('eb-moved')) placeBar(readPlace()); });

  function unmount() {
    deselect();
    bar?.remove();
    bar = null;
    fileInput = null;
  }
  /** The bar follows the slide: the layout button names the layout this slide has. */
  function refresh() {
    if (!bar) return;
    const b = bar.querySelector('.eb-layout .eb-label');
    if (b) b.textContent = `Layout · ${layoutLabel()}`;
    // a slide that follows a slide template takes its content in its slots
    // (DESIGN_SYSTEMS): Add is off there, and a press says why
    const empty = !instance.state.totalSlides;
    for (const button of bar.querySelectorAll('button[data-action]')) {
      if (!['slide', 'undo', 'redo', 'lock'].includes(button.dataset.action)) button.disabled = empty;
    }
    const add = bar.querySelector('.eb-add');
    const templated = !!instance._sections[instance.state.slide - 1]?.hasAttribute('data-template');
    if (add) {
      add.setAttribute('aria-disabled', String(templated));
      add.title = templated ? 'this slide follows a slide template: its content goes in the template\'s slots' : BUTTONS.find((x) => x.id === 'add').title;
    }
  }

  function run(id, btn, e = null) {
    if (!instance.state.totalSlides && !['slide', 'undo', 'redo', 'lock'].includes(id)) return;
    switch (id) {
      case 'text': {
        const el = selected && textTarget(selected);
        if (el) authoring.editInline(el);
        else toast('double-click any text to edit it — or click it, then press ⏎', TOAST.normal);
        break;
      }
      case 'add': addMenu?.(btn); break;
      case 'picture': choosePicture(); break;
      case 'layout': if (layoutMenu) layoutMenu(); else { cycleLayout(1); refresh(); } break;
      case 'notes': toggleEditor(); break;
      // the effects were behind a right-click and a submenu; the bar says
      // they exist, and the menu ticks the one the element has
      case 'build': {
        if (!selected?.top) { toast('select an element first: Build sets how it arrives', TOAST.short); break; }
        const r = btn.getBoundingClientRect();
        editmode.openElementMenuAt(r.left, r.top - 8, { ...selected, fromBar: true }, 'effects', { above: true });
        break;
      }
      case 'slide': {
        const r = btn.getBoundingClientRect();
        const target = { sec: instance._sections[instance.state.slide - 1], slide: instance.state.slide, index: null, top: null, clicked: null, fromBar: true };
        editmode.openElementMenuAt(r.left, r.top - 8, target, 'slide', { above: true });
        break;
      }
      case 'undo': deckHistory('undo'); break;
      case 'redo': deckHistory('redo'); break;
      case 'lock': editmode.toggleLock(true); break;
      default: break;
    }
  }

  // ── selection ─────────────────────────────────────────────────────────────
  /** The text element an Enter would edit: the one clicked when it is text, else the top-level one when it is. */
  function textTarget(target) {
    const code = target.clicked?.closest?.(CODE_EDITABLE);
    if (code && target.sec.contains(code)) return code;
    return svgTextTarget(target.clicked, target.sec) ?? editableTarget(target.clicked, target.sec) ?? editableTarget(target.top, target.sec)
      ?? formulaTarget(target.clicked, target.sec) ?? formulaTarget(target.top, target.sec);   // opened as its source
  }
  /** What the selection outlines: the node picked inside a diagram, else the block. */
  const shown = (t) => t.node ?? t.top;
  /** Where a selected wire's ⋯ goes: beside the middle of its stroke, not at the corner of the box its route spans. */
  const wireAnchor = (t) => (t && isWireNode(shown(t)) ? wireMiddle(shown(t)) : null);
  function placeHandle() {
    frame.place();
    if (!selected || !handle) return;
    const base = root.getBoundingClientRect();
    const mid = wireAnchor(selected);
    // a wire has no corner resize handle for the ⋯ to step aside from (dl-handle-wire: no nudge)
    handle.classList.toggle('dl-handle-wire', !!mid);
    if (mid) {
      handle.style.left = `${mid.x - base.left + 8}px`;
      handle.style.top = `${mid.y - base.top - 30}px`;
      return;
    }
    const r = shown(selected).getBoundingClientRect();
    handle.style.left = `${r.right - base.left - 4}px`;
    handle.style.top = `${r.top - base.top - 10}px`;
  }
  // Who hears a selection change: the inspector (PRESENTING), which shows the
  // selected element and goes back to the slide when nothing is selected.
  const selectListeners = new Set();
  const announce = () => { for (const fn of selectListeners) fn(selected); };
  // Selecting several (PRESENTING_EDITING): ⇧-click adds a top-level element
  // of the same slide to the selection, or takes it out. `selected` stays the
  // primary (what the handle, the inspector and every one-element door read);
  // the others are beside it, outlined the same way. A plain click, Esc and a
  // new slide go back to one.
  let extras = [];
  /** Everything selected, the primary first: one element, or several. */
  const all = () => (selected ? [selected, ...extras] : []);
  /** Is a target a shape of a diagram (several shapes of one diagram are selected together: SVG_DIAGRAMS)? */
  const isShape = (t) => !!t?.node && t.node !== t.top && isDrawn(t.node) && !!t.node.ownerSVGElement;
  /** How an extra shows: a block outlined, a shape glowing in the accent. */
  const markExtra = (t, on) => {
    if (isShape(t)) t.node.classList.toggle('dl-shape-also', on);
    else { t.top.classList.toggle('dl-selected', on); t.top.classList.toggle('dl-also', on); }
  };
  function dropExtras() {
    for (const t of extras) markExtra(t, false);
    extras = [];
  }
  /** The others put back beside a primary just selected (select() lets go of them first). */
  function keepExtras(keep) {
    extras = keep;
    for (const t of keep) markExtra(t, true);
  }
  /**
   * ⇧-click on a shape of the diagram the selected shape is in: that shape
   * added to the selection, or taken out of it (several shapes of one
   * diagram, SVG_DIAGRAMS). False when it is not that case.
   */
  function toggleShape(target) {
    const node = pickNode(target.top, target.clicked);
    if (!node || !isDrawn(node) || node === target.top || !node.ownerSVGElement) return false;
    if (!selected) { select({ ...target, node }); return true; }
    if (!isShape(selected) || selected.node.ownerSVGElement !== node.ownerSVGElement) return false;
    if (node === selected.node) {
      if (!extras.length) return true;
      const next = extras.shift();
      markExtra(next, false);
      const keep = extras;
      extras = [];
      select(next);
      keepExtras(keep);
      announce();
      return true;
    }
    const i = extras.findIndex((t) => t.node === node);
    if (i >= 0) { markExtra(extras[i], false); extras.splice(i, 1); }
    else { const t = { ...target, node, clicked: node }; extras.push(t); markExtra(t, true); }
    debugLog('edit', `several shapes selected: ${all().length}`);
    announce();
    return true;
  }
  /** ⇧-click on `target`: added to the selection, or taken out of it. */
  function toggleSeveral(target) {
    if (toggleShape(target)) return;
    if (!selected || selected.slide !== target.slide) { target.node = target.top; select(target); return; }
    const top = target.top;
    // several are top-level elements: a node picked inside one stands for its block
    if (selected.node !== selected.top) { const primary = { ...selected, node: selected.top, clicked: selected.top }; const keep = extras; extras = []; select(primary); keepExtras(keep); }
    if (top === selected.top) {
      if (!extras.length) return;
      // the primary taken out: the next one leads
      const next = extras.shift();
      next.top.classList.remove('dl-also');
      const keep = extras;
      extras = [];
      select(next);
      keepExtras(keep);
      announce();
      return;
    }
    const i = extras.findIndex((t) => t.top === top);
    if (i >= 0) { extras[i].top.classList.remove('dl-selected', 'dl-also'); extras.splice(i, 1); }
    else {
      extras.push({ ...target, node: top, clicked: top });
      top.classList.add('dl-selected', 'dl-also');
    }
    debugLog('edit', `several selected: ${all().length} on slide ${selected.slide}`);
    announce();
  }
  function select(target) {
    deselect({ quiet: true });
    target.node ??= pickNode(target.top, target.clicked);
    selected = target;
    stepToShow(target);
    if (target.node === target.top) target.top.classList.add('dl-selected');
    else frame.on(target.node);
    handle = document.createElement('button');
    handle.type = 'button';
    handle.className = 'dl-handle';
    handle.title = 'what you can do with this element';
    handle.textContent = '⋯';
    handle.addEventListener('mousedown', (e) => e.preventDefault());
    // dragged, the handle moves the element (element-move.js); clicked, it opens the menu
    handle.addEventListener('pointerdown', (e) => editmode.elementMove?.()?.dragFrom(e, selected, handle));
    handle.addEventListener('click', (e) => {
      e.stopPropagation();
      if (editmode.elementMove?.()?.consumeClick()) return;
      editmode.openElementMenuAt(e.clientX, e.clientY, selected);
    });
    root.appendChild(handle);
    placeHandle();
    follow();
    debugLog('edit', `selected slide ${target.slide} element #${target.index}${target.node !== target.top ? ` › <${target.node.tagName.toLowerCase()}>` : ''}`);
    announce();
  }
  /**
   * A selection waiting behind a build (shown dimmed, PRESENTING_EDITING)
   * steps the slide forward to the click that shows it: the point clicked,
   * not the whole list it is in. Never back: what is shown stays shown.
   */
  function stepToShow(target) {
    if (instance.state.slide !== target.slide) return;
    const at = target.clicked && target.top.contains(target.clicked) ? target.clicked : shown(target);
    const want = stepShowing(instance._records?.[target.slide - 1], at);
    if (want > instance.state.step) instance.goto(target.slide, want);
  }
  // The stage moves under a selection without telling anyone: a panel docking
  // beside it reflows it, a build slides a group in. While something is
  // selected the frame and the handle follow it, every frame its box moved.
  let following = 0;
  let lastBox = '';
  function follow() {
    cancelAnimationFrame(following);
    const tick = () => {
      if (!selected) return;
      // what was selected left the page (removed in place): the selection goes with it
      if (!shown(selected).isConnected) { deselect(); return; }
      const r = shown(selected).getBoundingClientRect();
      // a wire's ⋯ is on its middle, which a route change moves without moving its box
      const mid = wireAnchor(selected);
      const box = `${r.left},${r.top},${r.width},${r.height}${mid ? `,${mid.x},${mid.y}` : ''}`;
      if (box !== lastBox) { lastBox = box; placeHandle(); }
      following = requestAnimationFrame(tick);
    };
    following = requestAnimationFrame(tick);
  }
  function deselect({ quiet = false } = {}) {
    cancelAnimationFrame(following);
    lastBox = '';
    const had = !!selected;
    dropExtras();
    selected?.top.classList.remove('dl-selected');
    selected = null;
    frame.off();
    handle?.remove();
    handle = null;
    if (had && !quiet) announce();
  }
  function hover(top) {
    if (hovered === top) return;
    hovered?.classList.remove('dl-hover');
    hovered = top;
    hovered?.classList.add('dl-hover');
  }

  root.addEventListener('click', (e) => {
    if (!on() || authoring.editing() || inOverlay(e.target)) return;
    const target = editmode.elementTargetOf(e.target);
    if (target?.top && e.shiftKey && !e.altKey) { toggleSeveral(target); return; }
    if (target?.top) {
      // a second click on a selected column is the block under the pointer, ⌥-click the deepest one (pick.js)
      const node = nodeForClick(target.top, target.clicked, selected, { alt: e.altKey });
      if (selected?.node !== node) { target.node = node; select(target); }
      else stepToShow(target);   // another waiting point of the list already selected
    }
    else deselect();
  });
  root.addEventListener('mousemove', (e) => {
    // the inspector's picker lights what is under the pointer itself (inspector.js)
    if (!on() || inOverlay(e.target) || root.classList.contains('dl-picking')) { hover(null); spot.hide(); return; }
    const sec = e.target.closest?.('section');
    const top = sec ? authoredTop(sec, e.target) : null;
    // a shape in a diagram gets a dashed accent box and a glow, and the stage around it dims; a block keeps its own dashed outline
    // what a click would select: inside a selected column, the block under the pointer; inside a selected group, the level below
    const node = top ? nodeForClick(top, e.target, selected, { alt: e.altKey }) : null;
    if (node && isDrawn(node)) { hover(null); spot.show(node, { dim: true }); }
    else { spot.hide(); hover(node); }
  });
  root.addEventListener('mouseleave', () => { hover(null); spot.hide(); });
  window.addEventListener('resize', placeHandle);
  // a new slide is a new selection: nothing on it was chosen yet; a build
  // step can move what is selected
  instance.on('slide', () => { deselect(); refresh(); spot.hide(); });
  instance.on('build', placeHandle);

  /**
   * The keys a selection answers, before the deck's own: ⏎ edits (text) or
   * opens the menu (anything else), ⌫/Delete removes, ⌘D / Ctrl+D duplicates,
   * Esc lets go. True when the key was taken.
   */
  function keydown(e) {
    if (!on() || !selected || authoring.editing()) return false;
    // several selected: the keys that change them change all of them, as one undo (several.js)
    const many = extras.length ? all() : null;
    if (many && editmode.several?.()) {
      const actions = editmode.several();
      // several shapes of one diagram: the arrows nudge them all, a unit (⇧: ten), one write
      const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (arrow && !e.metaKey && !e.ctrlKey && !e.altKey && actions.areShapes?.(many)) { const k = e.shiftKey ? 10 : 1; actions.nudge(many, arrow[0] * k, arrow[1] * k); return true; }
      if (e.key === 'Backspace' || e.key === 'Delete') { if (!actions.areShapes?.(many)) deselect(); actions.remove(many).then?.((ok) => { if (ok && actions.areShapes) deselect(); }); return true; }
      if (e.key === 'Escape') { const one = selected; deselect({ quiet: true }); select(one); return true; }
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === 'KeyD') { actions.duplicate(many); return true; }
      // ⌘G / Ctrl+G: several shapes of one diagram made one group (SVG_DIAGRAMS)
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === 'KeyG') {
        if (actions.areShapes?.(many)) editmode.shapes?.()?.group(many);
        else toast('Group is for shapes of one diagram', TOAST.short);
        return true;
      }
      if (e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { actions.move(many, e.key === 'ArrowUp' ? -1 : 1); return true; }
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const r = shown(selected).getBoundingClientRect();
        editmode.openElementMenuAt(r.left + 12, r.top + 12, selected);
        return true;
      }
    }
    if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const el = textTarget(selected);
      if (el) { authoring.editInline(el); deselect(); }
      else {
        const r = shown(selected).getBoundingClientRect();
        editmode.openElementMenuAt(r.left + 12, r.top + 12, selected);
      }
      return true;
    }
    if (e.key === 'Backspace' || e.key === 'Delete') {
      const target = selected;
      deselect();
      editmode.removeElement(target);
      return true;
    }
    // Esc goes up a level: a block at depth to the block holding it, a diagram's shape to its group (SVG_DIAGRAMS), else lets go
    if (e.key === 'Escape') {
      const up = atDepth(selected.top, selected.node) ? selected.node.parentElement : isDrawn(selected.node) ? groupAbove(selected.node) : null;
      if (up) select({ ...selected, node: up, clicked: up });
      else deselect();
      return true;
    }
    // ⌘D / Ctrl+D: a copy right after it, selected (the gate in engine.js lets the chord through only with a selection)
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === 'KeyD') {
      editmode.duplicateElement?.(selected);
      return true;
    }
    // ⌘G / Ctrl+G and ⇧⌘G / Ctrl+Shift+G: a diagram's group made, or taken apart (SVG_DIAGRAMS)
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.code === 'KeyG') {
      const shapes = editmode.shapes?.();
      if (e.shiftKey && shapes?.canUngroup?.(selected)) shapes.ungroup(selected);
      else toast(e.shiftKey ? 'select a group to take it apart' : '⇧-click another shape of the diagram, then group them', TOAST.short);
      return true;
    }
    // Control-Shift-↑ / ↓: the element one place up or down the slide (element-move.js),
    // the chord a bullet being typed in moves by too
    if (e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      const mover = editmode.elementMove?.();
      if (!mover) return false;
      // a diagram's shape: up is forward, down is backward (front and back, SVG_DIAGRAMS)
      const shapes = editmode.shapes?.();
      if (selected.node !== selected.top && shapes?.isOrderable?.(selected)) { shapes.order(selected, e.key === 'ArrowUp' ? 'forward' : 'backward'); return true; }
      // a block at depth moves among its own siblings (element-move.js); any other node inside an element is not the slide's order
      if (selected.node !== selected.top && !atDepth(selected.top, selected.node)) { toast('this moves whole elements: click the diagram\'s empty canvas to select all of it, then move that', TOAST.short); return true; }
      mover.move(selected, e.key === 'ArrowUp' ? -1 : 1);
      return true;
    }
    return false;
  }

  /**
   * The file chooser Picture opens, after the selected element or last on the
   * slide. The Add menu's Picture row is the same door, and it is there with
   * the bar hidden too, so with no bar a chooser of its own is made for it.
   */
  function choosePicture() {
    if (fileInput) { fileInput.click(); return; }
    const pick = document.createElement('input');
    pick.type = 'file';
    pick.accept = 'image/*';
    pick.multiple = true;
    pick.hidden = true;
    pick.addEventListener('change', () => {
      const files = Array.from(pick.files ?? []);
      pick.remove();
      if (files.length) authoring.addPictures(files, { afterIndex: selected?.index ?? null, afterPath: innerPath(selected) });
    });
    root.append(pick);
    pick.click();
  }

  /** After write mode or the lock changes: show or hide the bar to match. */
  function sync() {
    if (on()) mount(); else unmount();
    root.classList.toggle('dl-editmode', editingOn());
    // the steps still to come, dimmed and clickable: the bar on screen only,
    // so presenting (fullscreen, the bar hidden, the lock) shows the builds as
    // built, and only while the author has not hidden them (D)
    root.classList.toggle('dl-show-waiting', on() && showWaiting);
    const ahead = bar?.querySelector('.eb-ahead');
    if (ahead) ahead.hidden = showWaiting;
  }
  editmode.onElementEditChange(sync);
  function reselect() {
    let kept = null;
    try { kept = JSON.parse(sessionStorage.getItem(RESELECT_KEY) || 'null'); sessionStorage.removeItem(RESELECT_KEY); } catch { /* nothing kept */ }
    if (!kept || Date.now() - kept.t > 60_000 || !Array.isArray(kept.path)) return;
    const sec = instance._sections[kept.slide - 1];
    const top = sec && [...sec.children].find((c) => authoredIndex(sec, c) === kept.index);
    const node = top && nodeAtFilePath(top, kept.path);
    if (!node) return;
    if (instance.state.slide !== kept.slide) instance.goto(kept.slide, 0);
    const target = editmode.elementTargetOf(node);
    if (!target?.top) return;
    if (target.top.contains(node)) { target.node = node; target.clicked = node; }
    select(target);
  }
  // once editing is on (write mode answered): the selection is the bar's, and it steps the slide
  editmode.onElementEditChange((now) => { if (now && editingOn()) reselect(); });
  if (editingOn()) reselect();
  // Undo and Redo greyed out when there is nothing to take back or put back
  // (PRESENTING_EDITING); before the server has said, both are live
  function paintHistory() {
    const c = editmode.historyCounts?.();
    for (const [id, n] of [['undo', c?.undo], ['redo', c?.redo]]) {
      const btn = bar?.querySelector(`.eb-${id}`);
      if (!btn) continue;
      btn.disabled = n === 0;
      btn.title = n === 0 ? `nothing to ${id}` : BUTTONS.find((b) => b.id === id).title;
    }
  }
  editmode.onHistoryCounts?.(paintHistory);

  return {
    sync, keydown, refresh, selected: () => selected, isOpen: () => !!bar,
    /** Everything selected, the primary first (one target, or several); empty with nothing selected. */
    selectedAll: () => all(),
    /** Several shapes of one diagram selected (SVG_DIAGRAMS): the primary first, else null. */
    selectedShapes: () => (extras.length && isShape(selected) && extras.every(isShape) ? all() : null),
    /** Select these shapes of one diagram, the first the primary (a marquee, shapes.js); none lets go. */
    selectShapes(nodes) {
      const targets = nodes.map((n) => { const t = editmode.elementTargetOf(n); return t?.top ? { ...t, node: n, clicked: n } : null; }).filter(Boolean);
      if (!targets.length) { deselect(); return false; }
      select(targets[0]);
      keepExtras(targets.slice(1));
      announce();
      return true;
    },
    /** Select these top-level elements of one slide, the first the primary (several.js, after a duplicate). */
    selectSeveral(tops) {
      const targets = tops.map((el) => editmode.elementTargetOf(el)).filter((t) => t?.top);
      if (!targets.length) return false;
      select({ ...targets[0], node: targets[0].top });
      for (const t of targets.slice(1)) { extras.push({ ...t, node: t.top, clicked: t.top }); t.top.classList.add('dl-selected', 'dl-also'); }
      announce();
      return true;
    },
    /** The bar's Add ▾ button while the bar is on screen (the Add menu opens above it), else null. */
    addButton: () => bar?.querySelector('.eb-add') ?? null,
    /** The bar's Layout button while the bar is on screen (the layout picker opens above it), else null. */
    layoutButton: () => bar?.querySelector('.eb-layout') ?? null,
    choosePicture,
    /** Select the element `node` is in, or `node` itself inside a diagram (the inspector's picker and breadcrumb). */
    selectNode(node, { exact = false } = {}) {
      const target = editmode.elementTargetOf(node);
      if (!target?.top) return false;
      if (exact && target.top.contains(node)) target.node = node;
      select(target);
      return true;
    },
    /** Let go of the selection — the inspector's Esc, which steps back to the slide. */
    deselect: () => deselect(),
    /** `fn(target | null)` on every selection change; returns the unsubscribe. */
    onSelect: (fn) => { selectListeners.add(fn); return () => selectListeners.delete(fn); },
    /** Hidden by the person (not by fullscreen, not by the lock): what the palette row flips. */
    hidden: () => hiddenByUser,
    toggleHidden: () => setHidden(!hiddenByUser),
    /** The steps still to come shown dimmed (the default) or hidden, as the audience sees them: this deck's choice. */
    showWaiting: () => showWaiting,
    setShowWaiting,
    toggleWaiting: () => setShowWaiting(!showWaiting),
    /** `fn(shown)` whenever that choice changes; returns the unsubscribe. */
    onWaitingChange: (fn) => { waitingListeners.add(fn); return () => waitingListeners.delete(fn); },
  };
}
