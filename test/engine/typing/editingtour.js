// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · editingtour, editingtourwelcome
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'editingtour' || mode === 'editingtourwelcome') {
      // Write mode's own first run (onboarding.js): once the edit server
      // has answered, a card of the four gestures and the keys that matter
      // when the file is yours; any key dismisses it and does nothing else;
      // once per browser; never over the welcome, and reopenable from /.
      const TOUR = 'decklight-onboarded-tour', SEEN = 'decklight-onboarded';
      const card = () => document.querySelector('.decklight-welcome.wel-tour');
      const welcome = () => document.querySelector('.decklight-welcome:not(.wel-tour)');
      if (mode === 'editingtourwelcome') {
        // A first run in write mode, both flags clear before the load: the
        // author's card comes first. The welcome goes up at once, the edit
        // server answers, and the tour takes its place (one card a load).
        await settle(); await settle();
        r.tourTakesTheWelcomesPlace = !!card() && !welcome();
        // ? on it opens the help it names, and nothing else happens
        press('?');
        r.questionOpensHelp = !card() && !!document.querySelector('.decklight-help') && deck.state.slide === 1;
        press('Escape');
        r.bothRemembered = localStorage.getItem(TOUR) === '1' && localStorage.getItem(SEEN) === '1';
        r.PASS = r.tourTakesTheWelcomesPlace && r.questionOpensHelp && r.bothRemembered;
        sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
        return;
      }
      // the flag cleared before the ping answers: the tour shows by itself
      // on this load (every other write-mode mode runs with it set, and
      // none of them meets the card: that is the other half of the proof)
      localStorage.removeItem(TOUR);
      await settle(); await settle();
      r.cardShows = !!card();
      const text = card()?.textContent ?? '';
      r.namesTheGestures = /double-click/.test(text) && /drop/i.test(text) && /Editing/.test(text) && /notes drawer/.test(text)
        && /Describe a change/.test(text) && /commits what changed/.test(text)
        // the doors the editing grew: Add, a link, a move, a connector
        && /Add/.test(text) && /⌘K/.test(text) && /⌃⇧↑/.test(text) && /connect/.test(text);
      r.saysWhereToReopen = /Editing tour/.test(text);
      press('ArrowRight');
      r.anyKeyDismissesAndDoesNothingElse = !card() && deck.state.slide === 1;
      r.remembered = localStorage.getItem(TOUR) === '1';
      // reopened from the palette, and the button closes it
      press('/');
      for (const ch of 'editing tour') press(ch);
      press('Enter');
      await settle();
      r.paletteReopensIt = !!card();
      card().querySelector('.wel-go').click();
      r.buttonCloses = !card();
      r.PASS = r.cardShows && r.namesTheGestures && r.saysWhereToReopen
        && r.anyKeyDismissesAndDoesNothingElse && r.remembered && r.paletteReopensIt && r.buttonCloses;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
