// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · debugreload
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    // the page before the reload left its debug log and the reason it was told
    if (HARNESS_MODE === 'debugreload') {
      try {
        sessionStorage.setItem('decklight-debug:' + location.pathname, JSON.stringify({
          t: Date.now(), reason: 'notes saved · another tab',
          entries: [{ t: '0.412', kind: 'ready', msg: 'deck up' }, { t: '3.001', kind: 'edit', msg: 'notes card open' }] }));
      } catch {}
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'debugreload') {
      // The debug log across a reload (PRESENTING): the page before left
      // its rows and the reason; D shows them dimmed, the reason first.
      await settle();
      runRow('debug log'); await settle();
      const panel = () => document.querySelector('.decklight-debug');
      const rows = () => [...panel()?.querySelectorAll('.dbg-row') ?? []];
      const text = (el) => el.querySelector('.dbg-m').textContent;
      r.panelOpens = !!panel();
      r.theRowsBeforeComeFirstDimmed = rows().length >= 3 && rows()[0].classList.contains('dbg-prev') && rows()[1].classList.contains('dbg-prev')
        && text(rows()[0]) === 'deck up' && text(rows()[1]) === 'notes card open';
      r.theirTimesAreTheirs = rows()[0].querySelector('.dbg-t').textContent === '0.412';
      r.theReasonComesNext = rows()[2].classList.contains('dbg-reload') && !rows()[2].classList.contains('dbg-prev')
        && text(rows()[2]) === '↻ reloaded — notes saved · another tab';
      r.thisPageStartsAtZero = rows()[2].querySelector('.dbg-t').textContent === '0.000';
      r.thenThisPagesOwn = rows().slice(3).every((row) => !row.classList.contains('dbg-prev')) && rows().some((row) => row.classList.contains('dbg-ready'));
      r.stashTaken = sessionStorage.getItem('decklight-debug:' + location.pathname) === null;
      // the way out: told nothing (⌘R, a navigation), the stash still goes, reason-less
      window.dispatchEvent(new Event('pagehide'));
      let stash = null;
      try { stash = JSON.parse(sessionStorage.getItem('decklight-debug:' + location.pathname)); } catch {}
      r.leavingStashesTheLog = !!stash && stash.reason === null && Array.isArray(stash.entries) && stash.entries.length === rows().length
        && stash.entries[2].msg === '↻ reloaded — notes saved · another tab';
      // one log panel, two tabs: Events and Messages switch in place, never
      // two panels; ` opens it on Messages; Esc closes it on either tab
      const logs = () => document.querySelectorAll('.decklight-log').length;
      r.oneLogPanel = logs() === 1 && !document.querySelector('.decklight-msglog');
      [...document.querySelectorAll('.decklight-log .log-tab')].find((t) => t.textContent === 'messages')?.click();
      r.tabSwitchesInPlace = logs() === 1 && !!document.querySelector('.decklight-log.decklight-msglog') && !document.querySelector('.decklight-debug');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '`', code: 'Backquote', bubbles: true, cancelable: true }));
      r.backquoteClosesItsOwnTab = logs() === 0;
      runRow('debug log'); await settle();
      press('Escape');
      r.escapeClosesEitherTab = logs() === 0;
      r.PASS = r.panelOpens && r.theRowsBeforeComeFirstDimmed && r.theirTimesAreTheirs && r.theReasonComesNext && r.thisPageStartsAtZero
        && r.thenThisPagesOwn && r.stashTaken && r.leavingStashesTheLog
        && r.oneLogPanel && r.tabSwitchesInPlace && r.backquoteClosesItsOwnTab && r.escapeClosesEitherTab;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
