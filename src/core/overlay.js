// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { runtimeState } from './runtime-state.js';

// The mechanics every overlay in the engine repeats: dismiss on a backdrop
// click, move a wrap-around selection through a list of rows, and take the
// keyboard while you are up. Nine overlays wired the first by hand and five the
// second; this is the shared core so the next one is a call, not a copy.
//
// Each overlay still writes its OWN key handling — the registry below only
// routes: it knows which overlay is up and hands it the key first. That is what
// lets a feature move to its own module and take its shortcuts with it, instead
// of leaving a branch behind in a keydown handler that knows about everything.

/** Safari can mark the confirming key as 229 after isComposing has cleared. */
export function isImeKey(event) {
  return event.isComposing || event.keyCode === 229;
}

const focusStacks = runtimeState('overlay-focus', () => new WeakMap());
let optionId = 0;

export function activeOption(control, row) {
  if (!control) return;
  if (!row) { control.removeAttribute('aria-activedescendant'); return; }
  row.id ||= 'dl-overlay-option-' + ++optionId;
  control.setAttribute('aria-activedescendant', row.id);
  const list = row.closest('[role="listbox"]');
  if (control !== list && list) {
    list.id ||= 'dl-overlay-options-' + ++optionId;
    control.setAttribute('role', 'combobox');
    control.setAttribute('aria-expanded', 'true');
    control.setAttribute('aria-controls', list.id);
    control.setAttribute('aria-autocomplete', 'list');
  }
}

const TABBABLE = 'button, a[href], input, select, textarea, summary, iframe, [contenteditable="true"], [tabindex]';

function tabbable(el) {
  return [...el.querySelectorAll(TABBABLE)].filter((node) =>
    node.tabIndex >= 0 && !node.matches(':disabled, [aria-disabled="true"]') &&
    !node.closest('[hidden], [inert]') && node.getClientRects().length && getComputedStyle(node).visibility === 'visible');
}

function focusInside(card, initial) {
  const preferred = initial && card.querySelector(initial);
  const target = initial === false ? card : preferred?.getClientRects().length ? preferred : tabbable(card)[0] ?? card;
  target.focus({ preventScroll: true });
}

function syncDialog(entry) {
  const card = entry.dialog();
  if (!card || entry.modal === false) return card;
  const modal = isModal(entry);
  if (!card.matches('[role="alertdialog"]')) card.setAttribute('role', modal ? 'dialog' : 'complementary');
  if (modal) card.setAttribute('aria-modal', 'true');
  else card.removeAttribute('aria-modal');
  if (entry.label && !card.hasAttribute('aria-label') && !card.hasAttribute('aria-labelledby')) card.setAttribute('aria-label', entry.label);
  if (!card.hasAttribute('tabindex')) card.tabIndex = -1;
  return card;
}

const isModal = (entry) => typeof entry.modal === 'function' ? entry.modal() : entry.modal;

function overlayFocusStack(doc) {
  const existing = focusStacks.get(doc);
  if (existing) return existing;
  const stack = [];
  const local = (entry) => entry.el.isConnected && entry.el.ownerDocument === doc;
  const topModal = () => stack.findLast((entry) => local(entry) && isModal(entry));
  doc.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || isImeKey(event) || event.altKey || event.ctrlKey || event.metaKey) return;
    const entry = topModal();
    const card = entry && syncDialog(entry);
    if (!card) return;
    const controls = tabbable(card);
    const first = controls[0] ?? card;
    const last = controls.at(-1) ?? card;
    const active = doc.activeElement;
    if (controls.includes(active) && active !== (event.shiftKey ? first : last)) return;
    event.preventDefault();
    event.stopPropagation();
    (event.shiftKey ? last : first).focus({ preventScroll: true });
  }, true);
  const watcher = new MutationObserver(() => {
    for (const entry of stack) if (local(entry) && typeof entry.modal === 'function') syncDialog(entry);
    const closed = stack.filter((entry) => !local(entry));
    if (closed.length) {
      const wasTop = stack.at(-1);
      for (const entry of closed) stack.splice(stack.indexOf(entry), 1);
      if (closed.includes(wasTop)) {
        const opener = [...closed].reverse().map((entry) => entry.opener).find((el) => el?.isConnected && el !== doc.body);
        const top = stack.at(-1);
        const surface = top?.dialog();
        const active = doc.activeElement;
        if ((!surface || !surface.contains(active)) && (isModal(wasTop) || active === doc.body)) {
          if (opener && (!top || !isModal(top) || surface?.contains(opener))) opener.focus({ preventScroll: true });
          else if (top && isModal(top) && surface) focusInside(surface, top.initial);
        }
      }
    }
    const modal = topModal();
    if (modal) {
      const card = syncDialog(modal);
      if (card && !card.contains(doc.activeElement) &&
          (modal.lastCard !== card || doc.activeElement === doc.body)) focusInside(card, modal.initial);
      modal.lastCard = card;
    }
    if (!stack.length) watcher.disconnect();
  });
  const result = {
    add(entry) {
      if (entry.opener === doc.body) {
        const previous = stack.findLast((item) => !item.el.isConnected && item.opener?.isConnected);
        if (previous) entry.opener = previous.opener;
      }
      stack.push(entry);
      watcher.observe(doc.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-dock'] });
    },
    topModal,
  };
  focusStacks.set(doc, result);
  return result;
}

/** Mount an editor dialog or transient picker, retaining the control that opened it. */
export function mountOverlay(root, el, { modal = true, dialog = () => el.querySelector('[role="alertdialog"], [role="dialog"]') ?? el, label, initial } = {}) {
  const doc = root.ownerDocument;
  const entry = { el, modal, dialog, label, initial, opener: doc.activeElement };
  const focus = overlayFocusStack(doc);
  focus.add(entry);
  root.appendChild(el);
  const card = syncDialog(entry);
  if (isModal(entry)) queueMicrotask(() => {
    if (focus.topModal() !== entry || !card?.isConnected || card.contains(doc.activeElement)) return;
    focusInside(card, initial);
    entry.lastCard = card;
  });
}

/** F6 moves between the slide and the visible docked editor panels. */
export function focusEditorRegion(root, slide, reverse) {
  const doc = root.ownerDocument;
  if (focusStacks.get(doc)?.topModal()) return false;
  const panels = [...root.querySelectorAll('.dl-editor-region')].filter((panel) => panel.getClientRects().length);
  if (!slide || !panels.length) return false;
  const regions = [slide, ...panels];
  const current = regions.findIndex((el) => el.contains(doc.activeElement));
  const next = current < 0 ? (reverse ? regions.at(-1) : panels[0]) : regions[(current + (reverse ? -1 : 1) + regions.length) % regions.length];
  if (!next.hasAttribute('tabindex')) {
    next.tabIndex = -1;
    next.addEventListener('blur', () => next.removeAttribute('tabindex'), { once: true });
  }
  next.focus({ preventScroll: true });
  return true;
}

/**
 * Dismiss an overlay when its BACKDROP is clicked — the overlay element itself,
 * `e.target === el`, never a click that bubbled up from a row or control inside
 * it.
 */
export function closeOnBackdrop(el, onClose) {
  el.addEventListener('click', (e) => { if (e.target === el) onClose(); });
}

/**
 * Move a wrap-around selection to row `i` (negative or past-the-end wraps),
 * marking it with `selClass` and scrolling it into view. Returns the resolved
 * index so the caller can store it. `scroll: false` for a list that shouldn't
 * chase the selection. Assumes `rows` is non-empty — callers guard on their own
 * entry list first, exactly as before.
 */
export function selectInList(rows, i, selClass, { scroll = true } = {}) {
  const sel = (i + rows.length) % rows.length;
  rows.forEach((r, j) => r.classList.toggle(selClass, j === sel));
  if (scroll) rows[sel]?.scrollIntoView({ block: 'nearest' });
  return sel;
}

/**
 * The keyboard every typeahead list in the deck has: ↑/↓ to move, Enter to
 * commit, Escape to clear the query and then to close, and printable
 * characters appending to it.
 *
 * The palette, the slide finder and the font picker each wrote this out, and
 * the interesting rule is the one easiest to get subtly different between
 * copies: Escape with a query CLEARS it, and only closes on the second press.
 * Someone who typed four characters into the wrong list wants those four
 * characters gone, not the list gone — and once it is gone they press Escape
 * again without thinking about it.
 *
 * A list with no query (the font picker) leaves `onType`/`onBackspace` out and
 * gets the movement half; a printable key then falls through as unconsumed.
 *
 * Returns true when the key was consumed, matching the overlay contract.
 */
export function typeaheadKeydown(e, { query = '', onMove, onCommit, onType, onBackspace, onClear, onClose }) {
  if (isImeKey(e)) return false;
  switch (e.key) {
    case 'ArrowDown': onMove?.(1); return true;
    case 'ArrowUp': onMove?.(-1); return true;
    case 'Enter': onCommit?.(); return true;
    case 'Backspace':
      if (!onBackspace) return false;
      onBackspace();
      return true;
    case 'Escape':
      if (query && onClear) onClear();
      else onClose?.();
      return true;
    default:
      if (e.key.length === 1 && onType) { onType(e.key); return true; }
      return false;
  }
}

/**
 * A picker's query as a REAL text box (PRESENTING_CHROME). The palette and
 * the finder used to read keys one at a time from the deck's handler, which
 * dropped whatever was not a bare printable key: a paste, an accented letter
 * typed through ⌥ or AltGr, a dead key, an IME, and on a phone everything,
 * because without a focused text box no keyboard ever appears. The browser
 * types into this one; the picker hears the result (`onQuery`) and the keys
 * that steer it. Keys dispatched at the page rather than the box still reach
 * the picker's `typeaheadKeydown`, which keeps the box's text in step.
 *
 * `onArrow(e)` may take ← / → (the finder folds its outline with them) and
 * returns whether it did; otherwise they move the caret, as in any box.
 */
export function queryInput({ placeholder, label, onQuery, onMove, onCommit, onClose, onArrow = null }) {
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'tp-query';
  input.placeholder = placeholder;
  input.setAttribute('aria-label', label);
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('autocapitalize', 'off');
  input.setAttribute('enterkeyhint', 'go');
  input.addEventListener('input', () => onQuery(input.value));
  input.addEventListener('keydown', (e) => {
    if (isImeKey(e)) return;
    let done = true;
    if (e.key === 'ArrowDown') onMove(1);
    else if (e.key === 'ArrowUp') onMove(-1);
    else if (e.key === 'Enter') onCommit();
    else if (e.key === 'Escape') { if (input.value) { input.value = ''; onQuery(''); } else onClose(); }
    else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && onArrow) done = onArrow(e) === true;
    else done = false;
    if (done) { e.preventDefault(); e.stopPropagation(); }
  });
  return input;
}

/**
 * The registry the deck's keydown handler consults before its own table.
 *
 * Register in PRIORITY ORDER: when overlays somehow overlap, the one
 * registered first is the one the keyboard belongs to.
 *
 * An overlay is `{ isOpen(), close(), keydown(e), modal?, transient? }`.
 * `keydown` returns whether it consumed the key — true means the deck calls
 * preventDefault, false means the key is dropped. By default an overlay that is
 * up owns the keyboard whether or not it wanted this particular key, which is
 * what stops `o` from opening the overview behind an open dialog. An overlay
 * that sets `modal: false` instead lets the keys it did not consume fall
 * through to the deck's own shortcuts — for a panel meant to sit BESIDE the
 * slide (the docked review) rather than over it, so navigation still works
 * while it is open.
 *
 * `transient: true` marks a PICKER — the palette, the finder, the theme and
 * template pickers, the history list, a context menu: a list you choose from
 * and that has no business sitting under whatever opens next. `opening()` is
 * what a dialog calls as it opens, and it clears exactly those. It never
 * touches a typing surface (the notes editor, a compose card, the commit
 * window), because ⌥⌘K reaches the commit window from inside the editor, and
 * the sentence in the editor has to still be there when the commit is done.
 * Four modules used to be handed their own `dismissOthers` closure by the
 * engine, each naming a different subset of the pickers by hand.
 */
export function createOverlays() {
  const entries = [];
  return {
    mount: mountOverlay,
    // `first: true` puts an overlay ahead of everything registered before it:
    // one drawn over every other (the fix review, #907) owns the keyboard
    // while a docked panel registered earlier stays open beneath it
    register(entry) { if (entry.first) entries.unshift(entry); else entries.push(entry); return entry; },
    /**
     * The overlay that currently owns the keyboard, if any. A panel standing
     * open beside the slide and letting the deck's keys through (`panel` and
     * `modal` false: the docked notes, Find & Replace, Narration) gives way
     * to any other overlay that is up: a key that opened the commit window
     * or the history over it was a key the deck let through, and the window
     * it opened is the one being looked at, whatever the registration order.
     */
    active() {
      const open = entries.filter((o) => o.isOpen());
      const aside = (o) => o.panel && (typeof o.modal === 'function' ? o.modal() : o.modal) === false;
      return open.find((o) => !aside(o)) ?? open[0];
    },
    /** An overlay is opening: take every open picker (but `keep`) off the stage. */
    opening(keep = null) {
      for (const o of entries) if (o !== keep && o.transient && o.isOpen()) o.close();
    },
  };
}
