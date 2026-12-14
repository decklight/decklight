// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · sources · sourcesedit
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // Writing sources back (SLIDE_SOURCES). The editor is a DRAFT: nothing
    // reaches the deck until ⏎.
    if (mode === 'sourcesedit') {
      const P = '.decklight-sources';
      await settle();                       // /deck/ping: editAvailable

      // a slide with none: the inspector (I) says so, and its e opens the
      // editor, because "this slide has no sources" helps nobody who could
      // add some
      deck.goto(1, 0);
      await settle();
      press('i');
      await settle();
      r.inspectorOffersEditing = /e edits sources/.test(document.querySelector('.decklight-inspector .ins-foot')?.textContent ?? '');
      press('e');
      await settle();
      r.inspectorMakesWay = !document.querySelector('.decklight-inspector');
      r.opensEmptyForAuthoring = !!document.querySelector(`${P} .src-edit-row`);
      r.startsWithOneLinkRow = document.querySelectorAll(`${P} .src-edit-row`).length === 1;
      press('Escape');
      r.escapeWroteNothing = !CALLS.post.some((c) => c.u.includes('/deck/edit/slide/sources'));

      // a slide with some: I reads, e edits, and the draft is seeded from it
      deck.goto(2, 0);
      await settle();
      press('i');
      await settle();
      r.readsFirst = !!document.querySelector('.decklight-inspector .ins-link[href]');
      press('e');
      await settle();
      const fields = () => [...document.querySelectorAll(`${P} .src-field`)].map((n) => n.value);
      r.editSeedsFromTheSlide = fields().includes('platform-team')
        && fields().includes('https://example.invalid/kip-98');

      // typing a letter must not reach the deck behind the card
      const before = deck.state.slide;
      // [0] is the fact's NAME, [1] its value — edit the value
      const input = [...document.querySelectorAll(`${P} .src-field`)][1];
      input.focus();
      input.value = 'docs-team';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      press('s');                           // would open the speaker notes
      r.typingDoesNotReachTheDeck = deck.state.slide === before && !!document.querySelector(P);

      // Esc closes and KEEPS the draft (PRESENTING_EDITING): nothing written,
      // and the editor opens on it again on this slide
      press('Escape');
      await settle();
      r.escapeKeepsTheDraft = !document.querySelector(P) && !CALLS.post.some((c) => c.u.includes('/deck/edit/slide/sources'))
        && [...document.querySelectorAll('.decklight-toast')].some((n) => /sources edit for slide 2 is kept/.test(n.textContent));
      press('i'); await settle();
      press('e'); await settle();
      r.reopensOnTheDraft = fields().includes('docs-team');

      press('Enter');
      await settle();
      await settle();
      const posted = CALLS.post.find((c) => c.u.includes('/deck/edit/slide/sources'));
      r.enterSaves = !!posted && posted.body.slide === 2;
      r.sentTheEditedFact = !!posted
        && posted.body.facts.some(([k, v]) => k === 'owner' && v === 'docs-team');
      r.closesOnSave = !document.querySelector(P);
      const said = [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent);
      r.saysItSaved = said.some((t) => /sources saved on slide 2/.test(t) && /(⌘Z|Ctrl\+Z) takes it back/.test(t));

      r.PASS = r.inspectorOffersEditing && r.inspectorMakesWay && r.opensEmptyForAuthoring && r.startsWithOneLinkRow && r.escapeWroteNothing
        && r.readsFirst && r.editSeedsFromTheSlide && r.typingDoesNotReachTheDeck && r.escapeKeepsTheDraft && r.reopensOnTheDraft
        && r.enterSaves && r.sentTheEditedFact && r.closesOnSave && r.saysItSaved;
    }
    return true;
  },
});
