// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The command palette's panel (/ or ⌘K, SPEC PRESENTING): a
// Claude-style palette that lists every command with its shortcut; typing
// filters, Enter runs. Commands with arguments drill into their own pickers
// (theme, font, narration, module, slide finder). Text that matches no command
// falls back to a "search slides for …" row.
//
// Three modules, three jobs: palette-rows.js is the commands, as data;
// palette.js is what a typed string leaves of them; this is the panel that
// draws the result and runs the row picked. The engine hands it the commands
// (built once per open, from what init() holds) and what a search row does.

import { activeOption, mountOverlay, closeOnBackdrop, selectInList, typeaheadKeydown, queryInput } from './overlay.js';
import { paletteRows } from './palette.js';
import { PALETTE_CATEGORIES } from './palette-rows.js';

/**
 * @param {object} o
 * @param {HTMLElement} o.root
 * @param {*} o.overlays the overlay registry (overlay.js)
 * @param {() => *} o.deck the instance
 * @param {() => Array<*>} o.commands the palette's rows (palette-rows.js), for this open
 * @param {(text: string) => void} o.search the fallback row: find slides with `text` on them
 * @param {string} o.chord the palette's chord as this machine spells it (⌘K, Ctrl+K)
 */
export function createPalettePanel({ root, overlays, deck, commands, search, chord }) {
  let palEl = null, palSel = 0, palQuery = '', palRows = [], palCommands = [], palInput = null;
  function renderPalette() {
    const card = palEl.querySelector('.pal-list');
    card.textContent = '';
    // With nothing typed the rows run group by group, so the groups are
    // HEADINGS and the rows read plainly; typed, the results mix groups, and
    // each row says its own. The prefix stays in the row either way, for a
    // screen reader, only out of sight under a heading.
    card.classList.toggle('pal-grouped', !palQuery);
    // Which rows a query leaves, the inline "goto 27" argument and the
    // search fallback all live in palette.js; the commands themselves are
    // palette-rows.js, wired to what they run by the engine.
    const rows = paletteRows({
      commands: palCommands,
      query: palQuery,
      categories: PALETTE_CATEGORIES,
      totalSlides: deck().state.totalSlides,
      makeGotoRow: (n, total) => ({
        label: `Go to slide ${n} / ${total}`, hint: '⏎', run: () => deck().goto(n, 0),
      }),
      makeSearchRow: (text) => ({
        label: `Search slides for “${text}”`, hint: '',
        run: () => search(text),
      }),
    });
    palRows = rows;
    if (palInput && palInput.value !== palQuery) palInput.value = palQuery;
    let i = 0;
    let lastCat = null;
    for (const c of rows) {
      const at = i++;
      if (!palQuery && c.cat && c.cat !== lastCat) {
        const head = document.createElement('div');
        head.className = 'pal-group';
        head.setAttribute('role', 'presentation');
        head.textContent = c.cat;
        card.appendChild(head);
      }
      lastCat = c.cat;
      const el = document.createElement('div');
      el.className = 'narr-row pal-row';
      el.setAttribute('role', 'option');
      const label = document.createElement('span');
      // the category as a dimmer prefix, so the eye runs down the names
      if (c.cat) {
        const cat = document.createElement('span');
        cat.className = 'pal-cat';
        cat.textContent = `${c.cat}: `;
        label.appendChild(cat);
      }
      label.appendChild(document.createTextNode(c.label));
      el.appendChild(label);
      const right = document.createElement('span');
      right.className = 'pal-right';
      if (c.write) {
        const tag = document.createElement('span');
        tag.className = 'pal-tag';
        tag.textContent = 'write';
        right.appendChild(tag);
      }
      if (c.hint) {
        const kbd = document.createElement('span');
        kbd.className = 'pal-kbd';
        kbd.textContent = c.hint;
        right.appendChild(kbd);
      }
      if (right.childNodes.length) el.appendChild(right);
      el.addEventListener('mouseenter', () => selectPalRow(at));
      el.addEventListener('click', () => { selectPalRow(at); commitPalRow(); });
      card.appendChild(el);
    }
    if (!palRows.length) {
      const none = document.createElement('div');
      none.className = 'tp-none';
      none.textContent = 'no matching command';
      card.appendChild(none);
    }
    selectPalRow(0);
  }
  function selectPalRow(i) {
    if (!palRows.length) { activeOption(palInput, null); return; }
    const rows = palEl.querySelectorAll('.pal-row');
    palSel = selectInList(rows, i, 'narr-sel');
    activeOption(palInput, rows[palSel]);
  }
  function commitPalRow() {
    const cmd = palRows[palSel];
    if (!cmd) return;
    if (!cmd.keepOpen) closePalette();
    cmd.run();
  }
  function openPalette() {
    if (palEl) return closePalette();
    overlays.opening();
    palQuery = '';
    // built once per open, not once per keystroke: the list consults a dozen
    // modules for their state and scans the deck for hidden slides, and none
    // of that changes while the palette is up
    palCommands = commands();
    palEl = document.createElement('div');
    palEl.className = 'decklight-narr decklight-palette';
    // the chord's two meanings, said where it is used: the palette here, the link while words are selected in an edit
    palEl.innerHTML = `<div class="narr-card"><div class="pal-list" role="listbox" aria-label="Commands"></div>`
      + `<div class="pal-hint">${chord} or / opens this · while editing text, ${chord} links the selected words</div></div>`;
    palInput = queryInput({
      placeholder: 'type a command…', label: 'Command',
      onQuery: (q) => { palQuery = q; renderPalette(); },
      onMove: (d) => selectPalRow(palSel + d),
      onCommit: commitPalRow,
      onClose: closePalette,
    });
    palInput.classList.add('pal-input');
    palEl.querySelector('.narr-card').prepend(palInput);
    closeOnBackdrop(palEl, closePalette);
    mountOverlay(root, palEl, { modal: false });
    renderPalette();
    palInput.focus({ preventScroll: true });
  }
  function closePalette() {
    palEl?.remove();
    palEl = null;
    palInput = null;
  }

  return {
    open: openPalette,
    close: closePalette,
    isOpen: () => !!palEl,
    render: renderPalette,
    /** What is typed. A drill-in row sets it to '' and draws again; ⌫ on '' leaves the group. */
    get query() { return palQuery; },
    set query(v) { palQuery = v; },
    keydown: (e) => typeaheadKeydown(e, {
      query: palQuery,
      onMove: (d) => selectPalRow(palSel + d),
      onCommit: commitPalRow,
      onType: (ch) => { palQuery += ch; renderPalette(); },
      // ⌫ on an empty query leaves the group, the way the back row does
      onBackspace: () => { palQuery = palQuery.slice(0, -1); renderPalette(); },
      onClear: () => { palQuery = ''; renderPalette(); },
      onClose: closePalette,
    }),
  };
}
