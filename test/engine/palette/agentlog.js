// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · agentlog
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'agentlog') {
      // Docked, the agent card is a conversation beside the slide: it lists
      // this session's asks (with the slide each came from and what the
      // agent said), stays open after ⌘⏎, and marks itself open so the
      // reload an edit causes brings it back.
      const A = '.decklight-agent';
      await settle();
      deck.goto(2, 0);
      press('a');
      await settle();
      r.docked = document.querySelector(A)?.dataset.dock === 'right';
      r.pastAsk = [...document.querySelectorAll(`${A} .agent-ask`)].map((e) => e.textContent);
      r.pastAskShown = r.pastAsk.length === 1 && /slide 1/.test(r.pastAsk[0]) && /Shortened the title\./.test(r.pastAsk[0]);
      const ta = document.querySelector(`${A} textarea`);
      ta.value = '<img src=x onerror="window.__xss=1"> split this slide';
      ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await settle();
      const sent = CALLS.post.filter((c) => c.u.includes('/deck/edit/agent')).pop()?.body;
      r.sentSlide = sent?.slide;
      r.stayedOpen = !!document.querySelector(A);
      r.cleared = document.querySelector(`${A} textarea`)?.value === '';
      r.remembered = sessionStorage.getItem('decklight-agent-open:' + location.pathname) === '1';
      window.__es.emit('agent', { state: 'start', id: 2, agent: 'claude', prompt: sent?.prompt, slide: 2, startedAt: Date.now() });
      window.__es.emit('agent', { state: 'activity', id: 2, agent: 'claude', text: 'Reading deck.html' });
      await settle();
      r.running = document.querySelector(`${A} .agent-ask-running`)?.textContent ?? '';
      // Stop where the run is watched: on its row, and on the chip
      r.stopOnTheRow = !!document.querySelector(`${A} .agent-ask-running .agent-ask-stop`);
      const chipStop = document.querySelector('.decklight-agent-chip .agent-chip-stop');
      r.stopOnTheChip = !!chipStop && /Stop/.test(chipStop.textContent);
      chipStop?.click();
      await settle();
      r.stopPostsTheStop = CALLS.post.some((c) => c.u.includes('/deck/edit/agent/stop'));
      r.sendLocked = document.querySelector(`${A} .tr-actions button`)?.disabled === true;
      window.__es.emit('agent', { state: 'done', id: 2, agent: 'claude', ok: true, changed: false, tail: 'Nothing to change.' });
      await settle();
      const rows = [...document.querySelectorAll(`${A} .agent-ask`)];
      r.last = rows.at(-1)?.textContent ?? '';
      r.noMarkup = !document.querySelector(`${A} .agent-log img`) && !window.__xss;
      r.sendFree = document.querySelector(`${A} .tr-actions button`)?.disabled === false;
      press('Escape');
      await settle();
      r.closeForgets = !document.querySelector(A)
        && sessionStorage.getItem('decklight-agent-open:' + location.pathname) === null;
      r.PASS = r.docked && r.pastAskShown && r.sentSlide === 2 && r.stayedOpen && r.cleared && r.remembered
        && /Reading deck\.html/.test(r.running) && r.sendLocked && r.stopOnTheRow && r.stopOnTheChip && r.stopPostsTheStop
        && rows.length === 2 && /slide 2/.test(r.last) && /no changes/.test(r.last) && /Nothing to change\./.test(r.last)
        && r.noMarkup && r.sendFree;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
