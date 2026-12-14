// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · notesauto, notesautofail
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'notesauto' || mode === 'notesautofail') {
      // The notes are a drawer that saves itself: open along the bottom,
      // written when the author leaves the box, moves to another slide or
      // closes the card — and kept open, still unsaved, when a save fails.
      await settle();   // the ping: authoring
      try { localStorage.removeItem('decklight-panel-dock:' + location.pathname); } catch { /* fine */ }
      // the leaving saves first, with the quiet time off, so nothing writes
      // itself between a keystroke and the step that looks
      try { localStorage.setItem('decklight-notes-quiet', '0'); } catch { /* fine */ }
      deck.goto(2, 0); await settle();
      press('s'); await settle();
      const card = () => document.querySelector('.decklight-editor');
      const box = () => document.querySelector('.decklight-editor textarea.edit-notes');
      const mark = () => document.querySelector('.decklight-editor .notes-dirty-mark');
      const posts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/slide/notes')).map((c) => c.body);
      const type = (t) => { box().value = t; box().dispatchEvent(new Event('input', { bubbles: true })); };
      // where every panel opens until one is moved: docked right (PRESENTING_EDITING)
      r.opensWhereEveryPanelDoes = card()?.dataset.dock === 'right';
      r.headingSaysItSavesItself = card()?.querySelector('.ed-heading')?.textContent === 'slide 2'
        && /^saves itself · /.test(card()?.querySelector('.dk-foot')?.textContent ?? '');
      if (mode === 'notesautofail') {
        box().focus(); type('Will not save.');
        press('Escape'); await settle(); await settle();
        r.aFailedSaveKeepsTheCard = !!card() && box().value === 'Will not save.' && !mark().hidden && posts().length === 1;
        r.PASS = r.opensWhereEveryPanelDoes && r.aFailedSaveKeepsTheCard;
        sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
        return;
      }
      // a press on the card's own buttons is not leaving it
      const pressOn = (el) => el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
      box().focus(); type('Typed, then clicked away.');
      pressOn(document.querySelector('.decklight-editor .notes-reset'));
      box().blur();   // nor is focus merely moving: the card's own machinery does that
      await settle();
      r.cardButtonsDoNotSave = posts().length === 0 && !mark().hidden;
      // a press on the slide is
      pressOn(document.querySelector('.decklight-stage'));
      await settle(); await settle();
      r.leavingTheBoxSaves = posts().length === 1 && posts()[0].slide === 2 && posts()[0].text === 'Typed, then clicked away.' && mark().hidden;
      // and so is the window going behind another
      type('Then switched apps.');
      window.dispatchEvent(new Event('blur'));
      await settle(); await settle();
      r.leavingTheWindowSaves = posts().length === 2 && posts()[1].text === 'Then switched apps.' && mark().hidden;
      // moving on with edits writes them to the slide they were written for, then follows
      box().focus(); type('Written on two.');
      deck.goto(3, 0);
      await settle(); await settle(); await settle();
      r.movingOnSavesThenFollows = posts().length === 3 && posts()[2].slide === 2 && posts()[2].text === 'Written on two.'
        && /^slide 3/.test(card()?.querySelector('.ed-heading')?.textContent ?? '') && box().value !== 'Written on two.' && mark().hidden;
      // closing with edits writes them first
      type('Written on three.');
      press('Escape');
      await settle(); await settle();
      r.closingSaves = posts().length === 4 && posts()[3].slide === 3 && posts()[3].text === 'Written on three.' && !card();
      // The quiet time: typing stops, and after it the card writes itself,
      // the mark saying "autosaving…" on the way and "saved" after, with
      // no toast and no button to press.
      try { localStorage.setItem('decklight-notes-quiet', '250'); } catch { /* fine */ }
      press('s'); await settle();
      const opened3 = box().value;   // what ↺ reset goes back to, however often the quiet time writes
      r.noSaveButton = !!card() && ![...card().querySelectorAll('button')].some((b) => /save now/i.test(b.textContent));
      const toasts = () => document.querySelectorAll('.decklight-toast').length;
      const toastsBefore = toasts();
      box().focus(); type('Typed, then a pause.');
      await new Promise((ok) => setTimeout(ok, 120));
      r.notYetAfterAKeystroke = posts().length === 4 && /● unsaved/.test(mark().textContent);
      type('Typed, then a pause. More.');   // the quiet time starts again
      await new Promise((ok) => setTimeout(ok, 180));
      r.typingAgainHoldsIt = posts().length === 4;
      await new Promise((ok) => setTimeout(ok, 200));
      r.quietWritesIt = posts().length === 5 && posts()[4].text === 'Typed, then a pause. More.' && posts()[4].slide === 3;
      await settle();
      r.markSaysSaved = mark().textContent === 'saved' && !mark().hidden && mark().classList.contains('notes-saved-mark');
      r.noToastForIt = toasts() === toastsBefore;
      // the mark's "autosaving…" on the way: a slow save shows it
      window.__slowNotes = 300;
      type('Slowly.');
      await new Promise((ok) => setTimeout(ok, 350));
      r.marksAutosaving = mark().textContent === 'autosaving…';
      await new Promise((ok) => setTimeout(ok, 400));
      window.__slowNotes = 0;
      r.slowOneLands = posts().length === 6 && mark().textContent === 'saved';
      // ↺ reset goes back to the notes as the card opened on this slide —
      // not to the last save, which is the box itself once the quiet time
      // has written it — and writes them back, the quiet way
      const resetBtn = () => document.querySelector('.decklight-editor .notes-reset');
      r.resetLiveAfterAutosave = !resetBtn().disabled && box().value === 'Slowly.';
      resetBtn().click(); await settle();
      r.resetGoesBackToTheOpening = box().value === opened3 && posts().length === 7 && posts()[6].text === opened3;
      await settle();
      r.resetIsWrittenBack = mark().textContent === 'saved' && resetBtn().disabled;
      // pressed while a save is in flight: that save lands with what it
      // sent, the box differs from it, and the quiet time writes the reset
      window.__slowNotes = 300;
      type('Reset mid-save.');
      await new Promise((ok) => setTimeout(ok, 350));   // 250 quiet, then 100 into the slow save
      r.midSaveIsInFlight = posts().length === 8 && mark().textContent === 'autosaving…' && !resetBtn().disabled;
      resetBtn().click();
      window.__slowNotes = 0;
      r.midSaveResetsTheBox = box().value === opened3;
      await new Promise((ok) => setTimeout(ok, 600));   // 200 to land, 250 quiet, and some
      r.midSaveWritesTheResetAfter = posts().length === 9 && posts()[7].text === 'Reset mid-save.' && posts()[8].text === opened3
        && mark().textContent === 'saved' && resetBtn().disabled;
      // the quiet time is a setting, cycled in place, and off is the card as it was
      const quietRow = () => deck.settings.rows().find((x) => x.label === 'Notes autosave');
      r.settingNamesIt = quietRow()?.value === '250 ms after typing stops' && /⏎ cycles/.test(quietRow()?.hint ?? '');
      quietRow().run(); r.cyclesTo500 = quietRow()?.value === '500 ms after typing stops' && localStorage.getItem('decklight-notes-quiet') === null;
      quietRow().run(); quietRow().run();
      r.cyclesTo2000 = quietRow()?.value === '2000 ms after typing stops' && localStorage.getItem('decklight-notes-quiet') === '2000';
      quietRow().run();
      r.cyclesToOff = quietRow()?.value === 'on leaving only' && localStorage.getItem('decklight-notes-quiet') === '0';
      type('Off: nothing writes itself.');
      await new Promise((ok) => setTimeout(ok, 450));
      r.offWaitsForLeaving = posts().length === 9 && /● unsaved/.test(mark().textContent);
      quietRow().run(); r.cyclesRoundTo250 = quietRow()?.value === '250 ms after typing stops';
      press('Escape'); await settle(); await settle();
      try { localStorage.removeItem('decklight-notes-quiet'); } catch { /* fine */ }
      r.PASS = r.opensWhereEveryPanelDoes && r.headingSaysItSavesItself && r.cardButtonsDoNotSave && r.leavingTheBoxSaves
        && r.leavingTheWindowSaves && r.movingOnSavesThenFollows && r.closingSaves
        && r.noSaveButton && r.notYetAfterAKeystroke && r.typingAgainHoldsIt && r.quietWritesIt && r.markSaysSaved && r.noToastForIt
        && r.marksAutosaving && r.slowOneLands
        && r.resetLiveAfterAutosave && r.resetGoesBackToTheOpening && r.resetIsWrittenBack
        && r.midSaveIsInFlight && r.midSaveResetsTheBox && r.midSaveWritesTheResetAfter
        && r.settingNamesIt && r.cyclesTo500 && r.cyclesTo2000 && r.cyclesToOff
        && r.offWaitsForLeaving && r.cyclesRoundTo250;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
