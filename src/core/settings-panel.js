// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The Settings panel (a palette drill-in): facts about what this deck is
// running, and the presenter's knobs, in one place. The rows are the engine's
// (settingsRows, which reads the state of half the runtime); this is the card
// they are drawn on, and what ⏎ does to one.

import { mountOverlay, closeOnBackdrop, selectInList, typeaheadKeydown } from './overlay.js';

/**
 * @param {object} o
 * @param {HTMLElement} o.root
 * @param {*} o.overlays the overlay registry (overlay.js)
 * @param {() => Array<{ label: string, value?: string, hint?: string, stays?: boolean, run?: () => void }>} o.rows
 */
export function createSettingsPanel({ root, overlays, rows }) {
  let setEl = null, setSel = 0, setRows = [];
  function openSettings() {
    if (setEl) return closeSettings();
    overlays.opening();
    setEl = document.createElement('div');
    setEl.className = 'decklight-narr decklight-settings';
    setEl.innerHTML = '<div class="narr-card" role="listbox" aria-label="Settings"></div>';
    closeOnBackdrop(setEl, closeSettings);
    mountOverlay(root, setEl, { label: 'Settings', dialog: () => setEl?.querySelector('.narr-card') });
    paintSettings(0);
  }
  /** ⏎ or a click on row `i`: a knob switches and the panel is painted again
   *  around it, the same row selected; anything else (the copy) is done once
   *  the row has run, and the panel goes. A fact has nothing to run, so ⏎ on
   *  one is an acknowledgement: it closes, rather than sitting there looking
   *  broken. */
  function runSetRow(i) {
    const r = setRows[i];
    r?.run?.();
    if (r?.run && r.stays) paintSettings(i);
    else closeSettings();
  }
  function paintSettings(sel) {
    const card = setEl.querySelector('.narr-card');
    card.replaceChildren();
    const head = document.createElement('div');
    head.className = 'narr-head';
    // presenting preferences, kept in this browser; what the deck's file says is Deck settings…
    head.textContent = 'Settings · this browser';
    card.appendChild(head);
    setRows = rows();
    setRows.forEach((r, i) => {
      const el = document.createElement('div');
      el.className = 'narr-row' + (r.run ? '' : ' narr-fact');
      const label = document.createElement('span');
      label.className = 'narr-row-label';
      label.textContent = r.label;
      el.appendChild(label);
      if (r.value !== undefined) {
        const val = document.createElement('span');
        val.className = 'narr-flavor';
        val.textContent = r.value;
        el.appendChild(val);
      }
      if (r.hint) {
        const hint = document.createElement('span');
        hint.className = 'narr-flavor narr-hint';
        hint.textContent = r.hint;
        el.appendChild(hint);
      }
      el.addEventListener('mouseenter', () => selectSetRow(i));
      if (r.run) el.addEventListener('click', () => runSetRow(i));
      card.appendChild(el);
    });
    selectSetRow(Math.min(sel, setRows.length - 1));
  }
  function selectSetRow(i) {
    setSel = selectInList(setEl.querySelectorAll('.narr-row'), i, 'narr-sel');
  }
  function closeSettings() {
    setEl?.remove();
    setEl = null;
  }

  return {
    open: openSettings,
    close: closeSettings,
    isOpen: () => !!setEl,
    keydown: (e) => typeaheadKeydown(e, {
      onMove: (d) => selectSetRow(setSel + d),
      onCommit: () => runSetRow(setSel),
      onClose: closeSettings,
    }),
  };
}
