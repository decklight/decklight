// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The log panel (PRESENTING): ` opens it on Messages, what the deck told you
// (messages.js keeps them), and the palette's Help: Debug log opens it on
// Events, the debug stream (debuglog.js keeps that, from the first line of
// init()). The ring buffers are the engine's; this is the panel over them.

/**
 * @param {object} o
 * @param {HTMLElement} o.root
 * @param {*} o.debug the debug ring buffer (debuglog.js)
 * @param {(el: HTMLElement | null) => void} o.showMessagesIn messages.js draws its view in the panel, or stops
 * @param {() => string} o.stateLine the Events tab's first line: where the deck is, its theme, its voice
 */
export function createLogPanel({ root, debug, showMessagesIn, stateLine }) {
  let debugEl = null;
  function appendDebugRow(e) {
    const row = document.createElement('div');
    row.className = 'dbg-row dbg-' + e.kind + (e.prev ? ' dbg-prev' : '');
    for (const [cls, text] of [['dbg-t', e.t], ['dbg-k', e.kind], ['dbg-m', e.msg]]) {
      const span = document.createElement('span');
      span.className = cls;
      span.textContent = text;
      row.appendChild(span);
    }
    debugEl.querySelector('.dbg-log').appendChild(row);
  }
  function updateDebugState() {
    const el = debugEl?.querySelector('.dbg-state');
    if (el) el.textContent = stateLine();
  }
  // ONE log panel, two tabs (ROADMAP section 2): Messages (what the deck told
  // you, `) and Events (the debug stream, the palette's Help: Debug log). They
  // were two panels in two corners, either or both open, and a newcomer could
  // not tell which one explained "why the voice stopped". The element keeps
  // each view's old class (`decklight-msglog`, `decklight-debug`) and inner
  // markup, so the code that fills a view, and everything that reads one, is
  // unchanged; `debugEl`, and messages.js, have the panel while it shows theirs.
  let logEl = null;
  let logView = null;   // 'messages' | 'events'
  function closeLog() {
    if (!logEl) return;
    if (logView === 'events') debug.onEntry(null);
    logEl.remove();
    if (logView === 'messages') showMessagesIn(null);
    logEl = null; logView = null; debugEl = null;
  }
  function openLog(view) {
    if (logEl && logView === view) { closeLog(); return; }
    closeLog();
    logEl = document.createElement('div');
    logView = view;
    logEl.className = 'decklight-log ' + (view === 'events' ? 'decklight-debug' : 'decklight-msglog');
    const tabs = document.createElement('div');
    tabs.className = 'log-tabs';
    for (const [v, label] of [['messages', 'messages'], ['events', 'events']]) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'log-tab' + (v === view ? ' log-tab-on' : '');
      b.textContent = label;
      if (v !== view) b.addEventListener('click', (e) => { e.stopPropagation(); openLog(v); });
      tabs.appendChild(b);
    }
    const hint = document.createElement('span');
    hint.className = 'log-hint';
    hint.innerHTML = '<kbd title="the tilde key">&#96;</kbd> · Esc closes';
    tabs.appendChild(hint);
    logEl.appendChild(tabs);
    if (view === 'events') {
      debugEl = logEl;
      logEl.insertAdjacentHTML('beforeend', '<div class="dbg-state"></div><div class="dbg-log"></div>');
      root.appendChild(logEl);
      debug.entries.forEach(appendDebugRow);
      updateDebugState();
      const log = logEl.querySelector('.dbg-log');
      log.scrollTop = log.scrollHeight;
      // From here the buffer feeds the panel directly; closing detaches it.
      debug.onEntry((entry) => {
        appendDebugRow(entry);
        updateDebugState();
        const box = debugEl.querySelector('.dbg-log');
        box.scrollTop = box.scrollHeight;
      });
    } else {
      root.appendChild(logEl);
      showMessagesIn(logEl);
    }
  }
  function toggleDebug() { openLog('events'); }
  function toggleMessages() { openLog('messages'); }

  return {
    toggleDebug, toggleMessages, updateDebugState,
    isOpen: () => !!logEl,
    close: closeLog,
  };
}
