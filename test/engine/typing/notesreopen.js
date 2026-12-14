// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · notesreopen, notesreopenstale
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    // a save's reload left this behind: where the author was in the notes card
    if (HARNESS_MODE === 'notesreopen' || HARNESS_MODE === 'notesreopenstale') {
      try {
        sessionStorage.setItem('decklight-notes-open:' + location.pathname, JSON.stringify({
          slide: 1, caret: 4, scroll: 0, t: Date.now() - (HARNESS_MODE === 'notesreopenstale' ? 120000 : 0) }));
      } catch {}
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // Double-click a code block: its SOURCE text, plain, not the highlighted DOM.
    if (mode === 'notesreopen' || mode === 'notesreopenstale') {
      // After a save's reload the notes card is back where the author was
      // (#646); a closed card stays closed; the mark says unsaved / saving….
      const KEY = 'decklight-notes-open:' + location.pathname;
      await settle(); await settle();   // the ping, then the reopen
      const card = () => document.querySelector('.decklight-editor');
      const box = () => document.querySelector('.decklight-editor textarea.edit-notes');
      const mark = () => document.querySelector('.decklight-editor .notes-dirty-mark');
      if (mode === 'notesreopenstale') {
        r.staleIsNotReopened = !card() && !sessionStorage.getItem(KEY);
        r.PASS = r.staleIsNotReopened;
      } else {
        r.reopened = !!card() && deck.state.slide === 1;
        r.caretRestored = box()?.selectionStart === Math.min(4, box()?.value.length ?? 0);
        r.recordUsedUp = !sessionStorage.getItem(KEY);
        r.cleanHasNoMark = !!mark() && mark().hidden;
        box().value += ' And one more line.';
        box().dispatchEvent(new Event('input', { bubbles: true }));
        r.unsavedMark = !mark().hidden && /● unsaved/.test(mark().textContent)
          && getComputedStyle(mark()).opacity === '1';
        box().setSelectionRange(5, 5);
        const chord = (t) => t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
        chord(box());
        await new Promise((ok) => setTimeout(ok, 50));
        r.savingMark = /saving…/.test(mark().textContent);
        const rec = JSON.parse(sessionStorage.getItem(KEY) ?? 'null');
        r.saveRecordsWhere = rec?.slide === 1 && rec?.caret === 5;
        await new Promise((ok) => setTimeout(ok, 400));
        r.writtenClearsTheMark = mark().hidden;   // no waiting on the reload to say it is saved
        // a save that wrote nothing: no reload is coming — the record goes, the mark clears
        box().value = 'Same as the file.';
        chord(box());
        await new Promise((ok) => setTimeout(ok, 500));
        r.noOpClears = !sessionStorage.getItem(KEY) && mark().hidden;
        // closing on purpose leaves nothing to reopen
        sessionStorage.setItem(KEY, JSON.stringify({ slide: 1, caret: 0, scroll: 0, t: Date.now() }));
        press('Escape'); await settle();
        r.escForgets = !card() && !sessionStorage.getItem(KEY);
        r.PASS = r.reopened && r.caretRestored && r.recordUsedUp && r.cleanHasNoMark && r.unsavedMark && r.savingMark
          && r.saveRecordsWhere && r.writtenClearsTheMark && r.noOpClears && r.escForgets;
      }
    }
    return true;
  },
});
