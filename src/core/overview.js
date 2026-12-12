// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The overview (O, PRESENTING): every slide at a glance, as a grid of
// miniatures. ←→↑↓ choose, Enter goes, O or Esc closes. In write mode it is
// also where a deck is rearranged: a cell drags to a new place, and each cell
// carries new / duplicate / delete.

import { finishTravel } from './travel.js';
import { slideTitle, slideBody } from './finder.js';
import { rescopeSvgIds, applyNesting } from './svg.js';
import { UNDO_CHORD } from './undo-chord.js';

/**
 * @param {object} o
 * @param {HTMLElement} o.root
 * @param {{ width: number, height: number }} o.config the deck's design size
 * @param {() => *} o.deck the instance
 * @param {import('./runtime.js').Runtime} o.runtime
 * @param {() => *} o.editmode the editor, or its read-only stand-in; replaced when the editor installs
 */
export function createOverview({ root, config, deck, runtime, editmode }) {
  let overviewEl = null, ovSel = 0;
  function ovColumns() {
    return getComputedStyle(overviewEl).gridTemplateColumns.split(' ').length || 1;
  }
  function ovSelect(i) {
    const cells = overviewEl.querySelectorAll('.ov-cell');
    ovSel = Math.max(0, Math.min(i, cells.length - 1));
    // its source read now, so ⌘C on it can answer at once (clipboard.js)
    if (editmode().elementEditOn?.()) runtime.clipboard?.holdSlide?.(ovSel + 1);
    cells.forEach((c, j) => { c.classList.toggle('ov-selected', j === ovSel); c.setAttribute('aria-selected', String(j === ovSel)); });
    cells[ovSel]?.scrollIntoView({ block: 'nearest' });
  }
  function ovCommit() {
    const target = ovSel + 1;
    toggleOverview();
    deck().goto(target, 0, { force: true });
  }
  function layoutOverview() {
    // Minify each design-resolution frame to fit its grid cell. Rows are set
    // here from the resolved column width (16:9): CSS-only intrinsic sizing
    // (aspect-ratio, %-padding) contributes nothing to auto rows and collapses.
    if (!overviewEl) return;
    const cell = overviewEl.querySelector('.ov-cell');
    if (!cell) return;
    overviewEl.style.gridAutoRows = Math.round(cell.clientWidth * config.height / config.width) + 'px';
    const scale = cell.clientWidth / config.width;
    overviewEl.querySelectorAll('.ov-frame').forEach((f) => {
      f.style.transform = `scale(${scale})`;
    });
  }
  // The overview is where a deck is REARRANGED (PRESENTING, write mode): a
  // cell drags to a new place, and each cell carries new / duplicate / delete.
  // Every one is the same `POST /deck/edit/slide` the palette's rows and the
  // element menu's Slide ▸ make, through editmode().slideOp, so one undo entry
  // each. The write reloads the page; the overview reopens on the slide the
  // server named, so a second drag follows the first without pressing O again.
  const OVERVIEW_OPEN_KEY = 'decklight-overview-open:' + location.pathname;
  let ovDrag = null;   // the index of the cell being dragged
  function ovOp(op, i, to = null, kind = null) {
    if (!editmode().available()) return;
    try { sessionStorage.setItem(OVERVIEW_OPEN_KEY, '1'); } catch { /* no storage: the overview closes on reload, as before */ }
    // a new slide stays a cell here: its title is not typed under the overview
    editmode().slideOp(op, { slide: i + 1, to, kind, typeTitle: false }).catch(() => {
      try { sessionStorage.removeItem(OVERVIEW_OPEN_KEY); } catch { /* nothing to clear */ }
    });
  }
  /**
   * The overview's + and N: the kinds every door to a new slide offers
   * (editmode().chooseNewSlide), opened at the cell's + (or the cell itself),
   * the new slide put after cell `i`.
   */
  function ovNew(i, at = null) {
    if (!editmode().available()) return;
    const cell = overviewEl?.querySelectorAll('.ov-cell')[i];
    // the + when it is shown (on hover it is), else the cell's own corner
    const plus = at ?? cell?.querySelector('.ov-new');
    const r = (plus?.getBoundingClientRect().width ? plus : cell)?.getBoundingClientRect();
    editmode().chooseNewSlide({ slide: i + 1, ...(r ? { x: r.left, y: r.bottom + 4 } : {}), run: (kind) => ovOp('new', i, null, kind) });
  }
  /** Where a drop over cell `i` would put the dragged slide: before it on the left half, after it on the right. */
  function ovDropAt(cell, i, e) {
    const r = cell.getBoundingClientRect();
    const before = e.clientX < r.left + r.width / 2;
    return { before, to: before ? i + 1 : i + 2 };
  }
  function ovClearDrop() {
    overviewEl?.querySelectorAll('.ov-drop-before, .ov-drop-after').forEach((c) => c.classList.remove('ov-drop-before', 'ov-drop-after'));
  }
  function ovEditable(cell, i) {
    const tools = document.createElement('div');
    tools.className = 'ov-tools';
    for (const [op, glyph, title] of [['new', '+', 'new slide after this one: choose its kind'], ['duplicate', '⧉', 'duplicate this slide'], ['delete', '🗑', `delete this slide (${UNDO_CHORD} takes it back)`]]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `ov-tool ov-${op}`;
      b.title = title;
      b.textContent = glyph;
      b.addEventListener('click', (e) => { e.stopPropagation(); if (op === 'new') ovNew(i, b); else ovOp(op, i); });
      tools.appendChild(b);
    }
    cell.appendChild(tools);
    cell.draggable = true;
    cell.addEventListener('dragstart', (e) => {
      ovDrag = i;
      cell.classList.add('ov-dragging');
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i + 1)); } catch { /* a synthetic drag */ }
    });
    cell.addEventListener('dragend', () => { ovDrag = null; cell.classList.remove('ov-dragging'); ovClearDrop(); });
    cell.addEventListener('dragover', (e) => {
      if (ovDrag === null || ovDrag === i) return;
      e.preventDefault();
      try { e.dataTransfer.dropEffect = 'move'; } catch { /* a synthetic drag */ }
      const { before } = ovDropAt(cell, i, e);
      ovClearDrop();
      cell.classList.add(before ? 'ov-drop-before' : 'ov-drop-after');
    });
    cell.addEventListener('drop', (e) => {
      if (ovDrag === null || ovDrag === i) return;
      e.preventDefault();
      const from = ovDrag;
      const { to } = ovDropAt(cell, i, e);
      ovClearDrop();
      // the slot after a later cell, or before an earlier one, counts the moved slide's own hole
      const dest = from + 1 < to ? to - 1 : to;
      if (dest !== from + 1) ovOp('move', from, dest);
    });
  }
  function toggleOverview() {
    runtime.figures?.finish();   // a value mid-count is cloned as written, never half-way
    finishTravel();                // a token mid-trip is cloned where its step leaves it
    if (overviewEl) {
      window.removeEventListener('resize', layoutOverview);
      overviewEl.remove(); overviewEl = null;
      root.classList.remove('decklight-overview');
      return;
    }
    if (!deck().state.totalSlides) return;
    overviewEl = document.createElement('div');
    overviewEl.className = 'decklight-overview-grid';
    overviewEl.setAttribute('role', 'listbox');
    overviewEl.setAttribute('aria-label', 'Slides');
    const editable = editmode().available();
    overviewEl.classList.toggle('ov-editable', editable);
    deck()._sections.forEach((s, i) => {
      const cell = document.createElement('div');
      cell.className = 'ov-cell' + (i === deck().state.slide - 1 ? ' ov-current' : '')
        + (s.hasAttribute('data-hidden') ? ' ov-hidden' : '');   // dimmed and badged, still there to unhide
      cell.setAttribute('role', 'option');
      cell.setAttribute('aria-label', `Slide ${i + 1}: ${slideTitle(s, i, slideBody(s))}${s.hasAttribute('data-hidden') ? ' (hidden)' : ''}`);
      const frame = document.createElement('div');
      frame.className = 'ov-frame';
      frame.style.width = config.width + 'px';
      frame.style.height = config.height + 'px';
      const clone = s.cloneNode(true);
      clone.classList.add('active', 'ov-clone');
      clone.querySelectorAll('aside.notes, aside.rehearse').forEach((a) => a.remove());
      // Cloned radios share the original's group (same name, same document):
      // inserting a checked clone UNCHECKS the live slide's input. Detach
      // and inert them — the overview is a picture, not a form.
      clone.querySelectorAll('input, button, select, textarea').forEach((inp) => {
        inp.removeAttribute('name');
        inp.disabled = true;
      });
      frame.appendChild(clone);
      rescopeSvgIds(clone, `ov${i}-`);   // else url(#…) resolves to the hidden stage copy
      applyNesting(clone);   // a clone of a slide never shown has not had its fills nested yet
      cell.appendChild(frame);
      const num = document.createElement('span');
      num.className = 'ov-num';
      num.textContent = String(i + 1);
      cell.appendChild(num);
      cell.addEventListener('click', () => { toggleOverview(); deck().goto(i + 1, 0, { force: true }); });
      if (editable) ovEditable(cell, i);
      overviewEl.appendChild(cell);
    });
    root.classList.add('decklight-overview');
    root.appendChild(overviewEl);
    layoutOverview();
    ovSelect(deck().state.slide - 1);
    window.addEventListener('resize', layoutOverview);
  }

  return {
    toggle: toggleOverview,
    isOpen: () => !!overviewEl,
    /** The selected cell's slide while the overview is open, else null. */
    selected: () => (overviewEl ? ovSel + 1 : null),
    keydown(e) {
      switch (e.key) {
        case 'ArrowRight': ovSelect(ovSel + 1); break;
        case 'ArrowLeft': ovSelect(ovSel - 1); break;
        case 'ArrowDown': ovSelect(ovSel + ovColumns()); break;
        case 'ArrowUp': ovSelect(ovSel - ovColumns()); break;
        case 'Enter': case ' ': ovCommit(); break;
        case 'o': case 'O': case 'Escape': toggleOverview(); break;
        // the selected cell, rearranged from the keyboard (write mode)
        case 'Backspace': case 'Delete': if (editmode().available()) ovOp('delete', ovSel); break;
        case 'n': case 'N': if (editmode().available()) ovNew(ovSel); break;
        case 'd': case 'D': if (editmode().available()) ovOp('duplicate', ovSel); break;
        default: return false;
      }
      return true;
    },
    /** A slide op landed in place: an open overview is drawn again, and none reopens on a reload. */
    afterSlideOp() {
      try { sessionStorage.removeItem(OVERVIEW_OPEN_KEY); } catch { /* nothing kept */ }
      if (overviewEl) { toggleOverview(); toggleOverview(); }
    },
    /** After the reload a slide op made: open again if it was open (ovOp left a note). */
    reopenAfterReload() {
      let again = false;
      try { again = sessionStorage.getItem(OVERVIEW_OPEN_KEY) === '1'; sessionStorage.removeItem(OVERVIEW_OPEN_KEY); } catch { /* no storage */ }
      if (again && !overviewEl) toggleOverview();
    },
  };
}
