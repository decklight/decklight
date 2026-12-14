// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · skeys
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    if (HARNESS_MODE === 'skeys' || HARNESS_MODE === 'notesbuilds') {
      document.querySelectorAll('.decklight > section')[2].innerHTML = `<h2>Three</h2>
        <ul data-build><li>first</li><li>second</li></ul>
        <aside class="notes"><p>Intro [whispers] here.</p><p>[click]</p><p>First item. [pause] Held.</p><p>[click]</p><p>Second.</p></aside>`;
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'skeys') {
      const nosrv = params.has('nosrv');   // skeys&nosrv: no edit server behind the deck
      // S opens this slide's notes in the notes editor — authoring's key; the
      // speaker view, for presenting, is ⌥⏎ and opens its own window.
      const E = '.decklight-editor.decklight-notes';
      const opened = [];
      window.open = (...a) => { opened.push(a); return null; };   // the speaker view's popup
      await settle();
      deck.goto(3, 0);
      await settle();
      press('s');
      await settle();
      const said = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent).join(' | ');
      if (nosrv) {
        // present / review / a file: S is the speaker view — notes on the
        // projected screen are the one thing never to show the room
        r.sOpensTheSpeakerView = opened.length === 1 && !document.querySelector(E);
        // …and the palette still has the same card, read-only
        runRow('speaker notes (read');
        await settle();
        const box = document.querySelector(`${E} textarea`);
        r.opensReadOnly = !!box && box.readOnly === true;
        r.showsTheNotes = /First item\. \[pause\] Held\./.test(box?.value ?? '');
        r.headingSaysReadOnly = /read-only/.test(document.querySelector(`${E} .ed-heading`)?.textContent ?? '');
        r.nothingToSave = !document.querySelector(`${E} .tr-actions`);
        box?.focus();
        // the caret in the box still lets the deck move on
        box?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        await settle();
        r.deckStillMoves = deck.state.step === 1;
        r.escCloses = (document.querySelector(`${E} textarea`)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })), await settle(), !document.querySelector(E));
      } else {
        r.sOpensTheEditor = !!document.querySelector(E);
        r.onThisSlide = /slide 3/.test(document.querySelector(`${E} .ed-heading`)?.textContent ?? '');
        r.showsTheNotes = /First item\. \[pause\] Held\./.test(document.querySelector(`${E} textarea`)?.value ?? '');
        r.noSpeakerWindow = opened.length === 0;
        document.querySelector(`${E} textarea`)?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await settle();
        r.escCloses = !document.querySelector(E);
      }
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true, cancelable: true }));
      await settle();
      r.altEnterOpensSpeakerView = opened.length === (nosrv ? 2 : 1);
      r.PASS = nosrv
        ? r.sOpensTheSpeakerView && r.opensReadOnly && r.showsTheNotes && r.headingSaysReadOnly && r.nothingToSave && r.deckStillMoves && r.escCloses && r.altEnterOpensSpeakerView
        : r.sOpensTheEditor && r.onThisSlide && r.showsTheNotes && r.noSpeakerWindow && r.escCloses && r.altEnterOpensSpeakerView;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
