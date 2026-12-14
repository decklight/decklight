// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · settings
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // PRESENTING: the settings panel. One row today — the runtime's version —
    // and what matters is that the number it shows is the REAL one: a panel
    // that renders "unknown", or a hard-coded string that drifted from the
    // bundle, is worse than no panel, because a version is read as a fact
    // (the same reasoning as build.mjs's drift check). So this compares the
    // row against the banner of the very bundle the page loaded.
    if (mode === 'settings') {
      const Q = '.decklight-settings', ROW = '.narr-row';
      press('/');
      for (const ch of 'settings') press(ch);
      // The FIRST match for the word has to be the panel itself: the word
      // used to land on Narration…, whose alias still claimed it, so ⏎
      // opened the voice picker. Asserting the order is what catches that
      // coming back the next time a row borrows the word.
      const firstMatch = document.querySelector(`${'.decklight-palette'} .pal-row`)?.textContent ?? '';
      r.settingsIsFirstMatch = /Settings…/.test(firstMatch);
      // …and so for "version", the word somebody asking WHICH decklight this
      // is types — it used to land on History…, whose alias said "version"
      press('Escape');
      if (!document.querySelector('.decklight-palette')) press('/');
      for (const ch of 'settings') press('Backspace');
      for (const ch of 'version') press(ch);
      r.versionFindsSettingsFirst = /Settings…/.test(document.querySelector('.decklight-palette .pal-row')?.textContent ?? '');
      press('Escape');
      if (document.querySelector('.decklight-palette')) press('Escape');
      press('/');
      for (const ch of 'settings') press(ch);
      press('Enter');
      r.opens = !!document.querySelector(Q);
      const rows = [...document.querySelectorAll(`${Q} ${ROW}`)];
      r.hasRows = rows.length > 0;
      const versionRow = rows.find((n) => /Decklight version/.test(n.textContent));
      r.showsVersionRow = !!versionRow;
      // Something to act on: ⏎ copies it, and the row says so.
      r.saysEnterCopies = /⏎ copies/.test(versionRow?.textContent ?? '');
      // The runtime agrees with the bundle it came from.
      const shown = versionRow?.querySelector('.narr-flavor')?.textContent?.trim() ?? '';
      r.versionShown = shown;
      r.versionIsReal = /^\d+\.\d+\.\d+/.test(shown);
      // The version the runtime reports, plus — on anything but a release
      // build — the `+N.gSHA` stamp `decklight --version` prints, because
      // "which 0.9.0?" is the question a bug report is asking.
      const plain = window.Decklight?.version ?? '';
      r.versionMatchesApi = !!plain && (shown === plain
        || new RegExp(`^${plain.replace(/\./g, '\\.')}\\+\\d+\\.g[0-9a-f]+(\\.dirty)?$`).test(shown));
      // …and the programmatic door reports the same thing without an overlay.
      const api = deck.settings.rows();
      r.apiRowsMatch = api.some((x) => x.label === 'Decklight version' && x.value === shown);
      // ⏎ copies the version — a number retyped into a bug report arrives
      // with a typo in it — and says so. A stand-in clipboard, since a
      // headless page has no clipboard to read back.
      let copied = null;
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { copied = t; } } });
      press('Enter');
      await settle();
      const toastSaid = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent).join(' | ');
      r.enterCopiesTheVersion = copied === shown;
      r.saysItCopied = toastSaid().includes(`copied ${shown}`);
      r.closesAfterCopying = !document.querySelector(Q);
      // …and where the clipboard is refused, the toast still carries the text
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } });
      deck.settings.open();
      press('Enter');
      await settle();
      r.refusedCopyStillShowsIt = new RegExp(`(copied|could not copy —) ${shown.replace(/[.+]/g, '\\$&')}`).test(toastSaid());
      r.escapeCloses = (deck.settings.open(), escapeUntilClosed(Q));
      // reopens from the API too
      deck.settings.open();
      r.apiOpens = !!document.querySelector(Q);
      deck.settings.close();
      r.apiCloses = !document.querySelector(Q);

      // Settings is the home for the presenter's knobs (ROADMAP section 3):
      // each row reads the state, ⏎ changes it, and the panel stays open
      const knob = (label) => deck.settings.rows().find((x) => x.label === label);
      r.knobsListed = ['Clock', 'Progress bar', 'Captions', 'Voice speed'].every((l) => !!knob(l)?.stays);
      const clockWas = knob('Clock').value;
      knob('Clock').run();
      r.clockKnobSwitches = knob('Clock').value !== clockWas && !!document.querySelector('.decklight-clock') === (knob('Clock').value === 'on');
      knob('Clock').run();
      const speeds = [];
      for (let i = 0; i < 5; i++) { knob('Voice speed').run(); speeds.push(knob('Voice speed').value); }
      r.voiceSpeedCycles = speeds.join(' ') === '1.25× 1.5× 2× 0.75× 1×';

      // ⇧F (Settings, palette): the arrows and the slide number in fullscreen and speaker view
      const rootEl = document.querySelector('.decklight');
      const fsKey = 'decklight-fs-chrome:' + location.pathname;
      const fsRow = () => knob('Arrows and slide number in fullscreen and speaker view');
      r.fsChromeShownByDefault = fsRow()?.value === 'shown' && !rootEl.classList.contains('fs-chrome-hidden');
      press('F', { shiftKey: true });
      r.shiftFHides = rootEl.classList.contains('fs-chrome-hidden') && fsRow()?.value === 'hidden' && localStorage.getItem(fsKey) === 'hidden';
      r.shiftFDidNotGoFullscreen = !document.fullscreenElement;
      fsRow().run();
      r.settingsRowShows = !rootEl.classList.contains('fs-chrome-hidden') && localStorage.getItem(fsKey) === null;
      // the CSS: hidden only in fullscreen, never in the window
      rootEl.classList.add('fs-chrome-hidden');
      r.windowKeepsTheArrows = !document.querySelector('.decklight-controls') || getComputedStyle(document.querySelector('.decklight-controls')).display !== 'none';
      // ...and hidden while a speaker window is open, back when it closes
      const bridge = window.__decklightBridge;
      const fakeSpeaker = { closed: false };
      bridge.subscribe(() => {}, fakeSpeaker);
      const controlsHidden = () => !!document.querySelector('.decklight-controls') && getComputedStyle(document.querySelector('.decklight-controls')).display === 'none';
      r.speakerViewHidesTheArrows = rootEl.classList.contains('speaker-open') && (controlsHidden() || !document.querySelector('.decklight-controls'));
      fakeSpeaker.closed = true;
      RT.onSpeakerWin();
      r.speakerClosedShowsThem = !rootEl.classList.contains('speaker-open') && !controlsHidden();
      rootEl.classList.remove('fs-chrome-hidden');
      r.paletteHasFsChrome = (() => { press('/'); for (const ch of 'arrows') press(ch);
        const ok = palNames().some((t) => /^Hide arrows and slide number in fullscreen and speaker view/.test(t)); escapeUntilClosed('.decklight-palette'); return ok; })();

      r.PASS = r.fsChromeShownByDefault && r.shiftFHides && r.shiftFDidNotGoFullscreen && r.settingsRowShows && r.windowKeepsTheArrows && r.speakerViewHidesTheArrows && r.speakerClosedShowsThem && r.paletteHasFsChrome
        && r.knobsListed && r.clockKnobSwitches && r.voiceSpeedCycles && r.settingsIsFirstMatch && r.versionFindsSettingsFirst && r.opens && r.hasRows && r.showsVersionRow && r.saysEnterCopies
        && r.versionIsReal && r.versionMatchesApi && r.apiRowsMatch
        && r.enterCopiesTheVersion && r.saysItCopied && r.closesAfterCopying && r.refusedCopyStillShowsIt
        && r.escapeCloses && r.apiOpens && r.apiCloses;
    }
    return true;
  },
});
