// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Messages (SPEC PRESENTING): the deck talks back in the top-left corner — big
// enough to read from the back of a room, gone a few seconds later. Every one
// is also KEPT: a message that explains why the voice stopped is worthless if
// it faded while you were looking at the slide. ` shows the log.
//
// The toasts, the log they all write to, and the log's Messages view. The
// panel the view sits in is the engine's (one panel, two tabs, with the debug
// log): it hands this module the element while the Messages tab shows, and
// takes it back when the panel closes (`showIn`).

import { TOAST, TIMER } from './durations.js';

const MSG_KEEP = 200;   // ring buffer
const MSG_STACK = 4;    // visible at once — beyond that the oldest goes early

// Two kinds a message can be besides an ordinary one (PRESENTING_CHROME): an
// ASIDE, for the presenter only (clock on, a font's name, the voice's speed),
// drawn small and out of the way rather than large over a talk; and an ERROR,
// which used to look exactly like a success: its own colour, and up long
// enough to read. An error says so itself, by its first words; `{ error: true
// }` says it for one that does not.
const ERROR_WORDS = /^(⚠|cannot|can['’]t)|\b(could not|couldn['’]t|failed|not saved)\b/i;

/**
 * @param {object} o
 * @param {HTMLElement} o.root the deck's root, where the stack of toasts goes
 * @param {boolean} o.quiet a print or a capture: every message is logged, none is drawn
 */
export function createMessages({ root, quiet }) {
  const log = [];
  let stackEl = null;
  let listEl = null;   // the log panel, while it shows the Messages tab

  /** The corner the toasts stack in, made on the first one. */
  function stack(live) {
    if (!stackEl) {
      stackEl = document.createElement('div');
      stackEl.className = 'decklight-messages';
      if (live) {
        stackEl.setAttribute('role', 'status');
        stackEl.setAttribute('aria-live', 'polite');
      }
      root.appendChild(stackEl);
    }
    return stackEl;
  }
  const fadeOut = (row) => {
    row.classList.remove('show');
    setTimeout(() => row.remove(), TIMER.fade); // after the fade
  };

  // A message the log remembers but never shows. For chrome that IS its own
  // visible surface — the narration hint pill — where a toast on top of it
  // would say the same thing twice, in two places, at once.
  function logOnly(msg) {
    log.push({ at: new Date(), text: String(msg) });
    if (log.length > MSG_KEEP) log.shift();
    if (listEl) renderList();   // the log is open — keep it live
  }
  // Beyond MSG_STACK the oldest goes early — never a toast that asks, which
  // stays until it is answered.
  function trimStack() {
    const passing = [...stackEl.children].filter((c) => !c.classList.contains('decklight-toast-ask'));
    while (passing.length && stackEl.children.length > MSG_STACK) passing.shift().remove();
  }

  function toast(msg, ms = TOAST.normal, { aside = false, error = ERROR_WORDS.test(String(msg)) } = {}) {
    logOnly(msg);
    if (quiet) return;
    const row = document.createElement('div');
    row.className = 'decklight-toast' + (error ? ' decklight-toast-error' : aside ? ' decklight-toast-aside' : '');
    if (error) { row.setAttribute('role', 'alert'); ms = Math.max(ms ?? TOAST.normal, TOAST.error); }
    row.textContent = msg;
    stack(true).appendChild(row);
    requestAnimationFrame(() => row.classList.add('show'));
    trimStack();
    setTimeout(() => fadeOut(row), ms);
  }

  /**
   * A toast that STAYS until it is answered: `actions` are `[label, run]`
   * buttons, and a × dismisses it. For what the author is asked to act on
   * (a deck behind its design system) rather than told in passing — gone
   * in nine seconds, it was read, never acted on. `run` returning false
   * keeps it up (the action failed and said why). `onDismiss` runs on the
   * Dismiss button alone, for an offer that remembers being turned down.
   * Returns `{ close }`.
   */
  function actionToast(msg, actions = [], { onDismiss = null } = {}) {
    logOnly(msg);
    if (quiet) return { close() {} };
    const row = document.createElement('div');
    row.className = 'decklight-toast decklight-toast-ask';
    row.setAttribute('role', 'alert');
    const text = document.createElement('div');
    text.className = 'toast-text';
    text.textContent = msg;
    const bar = document.createElement('div');
    bar.className = 'toast-actions';
    const close = () => fadeOut(row);
    for (const [label, run] of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'toast-act';
      b.textContent = label;
      b.addEventListener('click', async () => {
        b.disabled = true;
        if ((await run()) === false) b.disabled = false; else close();
      });
      bar.appendChild(b);
    }
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'toast-act toast-dismiss';
    x.textContent = 'Dismiss';
    x.addEventListener('click', () => { close(); onDismiss?.(); });
    bar.appendChild(x);
    row.append(text, bar);
    stack(false).appendChild(row);
    requestAnimationFrame(() => row.classList.add('show'));
    return { close };
  }

  /**
   * A toast that STAYS, and rewrites itself — `{ update, done }`.
   *
   * For work long enough that a fixed sentence stops being true halfway
   * through: an export rendering slide 7 of 12. One row, rewritten in place,
   * because a toast per slide would push everything else off the screen and
   * leave twelve near-identical lines in the message log, of which only the
   * first and the last are worth remembering — so those two are the only ones
   * logged.
   */
  function progressToast(msg, onStop = null) {
    logOnly(msg);
    if (quiet) return { update() {}, done() {}, close() {} };
    const row = document.createElement('div');
    row.className = 'decklight-toast';
    const message = document.createTextNode(msg);
    row.append(message);
    let stop;
    if (onStop) {
      row.classList.add('decklight-toast-ask');
      stop = document.createElement('button');
      stop.type = 'button';
      stop.className = 'toast-act toast-dismiss';
      stop.textContent = 'Stop';
      stop.addEventListener('click', onStop);
      row.append(' ', stop);
    }
    stack(false).appendChild(row);
    requestAnimationFrame(() => row.classList.add('show'));
    trimStack();
    let over = false;
    return {
      update(text) { if (!over) message.nodeValue = text; },
      close() { over = true; row.remove(); },
      done(text, ms = 3600) {
        over = true;
        stop?.remove();
        row.classList.remove('decklight-toast-ask');
        if (text) { row.textContent = text; logOnly(text); }
        setTimeout(() => fadeOut(row), ms);
      },
    };
  }

  // The message LOG (`). Messages fade after a few seconds — which is exactly
  // when you were looking at the slide, not the corner — so every one is kept
  // and can be read back. Reachable while presenting AND while editing notes:
  // the reason the voice died is the one thing you always need to see.
  function renderList() {
    const box = listEl?.querySelector('.msg-log');
    if (!box) return;
    box.innerHTML = '';
    if (!log.length) {
      const empty = document.createElement('div');
      empty.className = 'msg-empty';
      empty.textContent = 'no messages yet';
      box.appendChild(empty);
      return;
    }
    log.forEach(({ at, text }) => {
      const row = document.createElement('div');
      row.className = 'msg-row';
      const t = document.createElement('span');
      t.className = 'msg-time';
      t.textContent = at.toLocaleTimeString([], { hour12: false });
      const m = document.createElement('span');
      m.className = 'msg-text';
      m.textContent = text;
      row.append(t, m);
      box.appendChild(row);
    });
    box.scrollTop = box.scrollHeight;
  }

  return {
    toast, actionToast, progressToast, logOnly,
    /** Every message the deck has shown, oldest first: `[{ at, text }]`. */
    messages: () => log,
    /** The log panel shows the Messages tab in `el`, or (null) no longer does. */
    showIn(el) {
      listEl = el;
      if (el) {
        el.insertAdjacentHTML('beforeend', '<div class="msg-log"></div>');
        renderList();
      }
    },
  };
}
