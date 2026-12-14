// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · narration · narration, nonarration
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the options Decklight.init is given; the first test that holds wins
  options: () => (
    HARNESS_MODE === 'narration' || HARNESS_MODE === 'exportpptx' || HARNESS_MODE === 'exportmodule'
      ? { narration: { files: [{ label: 'Test voice', dir: 'voices/t', ext: 'wav' }] } }
    : undefined),
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'narration' || mode === 'nonarration') {
      // ⎵ takes the key only WHILE THE VOICE IS IN PLAY. `narration` runs on a
      // deck that carries a track — and asserts that ⎵ still ADVANCES until
      // the voice is actually started, which is the case that matters most:
      // presenting a narrated deck by hand is ordinary, and a ⎵ that began
      // narrating over the presenter would be a derailment in front of an
      // audience. `nonarration` is the same assertion on a deck with no track
      // at all, so neither kind can regress into taking the key early.
      //
      // Since narration defaults to OFF, the `narration` deck arrives with a
      // track SHIPPED but none CHOSEN — which is the state step 1 is really
      // about, and the reason step 3 now has to pick one before P can start
      // anything.
      const voiced = mode === 'narration';
      await settle();
      const at = () => deck.state.slide;

      // 1 · with the voice NOT started, ⎵ is the deck's, on both decks
      const from = at();
      press(' ');
      await settle();
      await new Promise((ok) => setTimeout(ok, 300));
      r.spaceAdvancesWhenIdle = at() > from;
      r.spaceDidNotStartTheVoice = !deck.narration.status().narrating;

      // 2 · the deck's own advance keys never change either way
      const before = at();
      press('ArrowRight');
      await settle();
      r.arrowStillAdvances = at() > before;

      if (!voiced) {
        r.PASS = r.spaceAdvancesWhenIdle && r.spaceDidNotStartTheVoice && r.arrowStillAdvances;
        sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
        return;
      }

      // 3 · CHOOSE the track. Narration is off until somebody does, so this
      //     is now the step that separates "the deck ships a voice" from
      //     "this viewer wants it" — and step 1 above, unchanged, is what
      //     proves the shipping alone does not take ⎵.
      deck.narration.openPicker();
      await settle();
      const rows = [...document.querySelectorAll('.decklight-narr .narr-row')];
      r.offRowIsCurrent = rows[0]?.classList.contains('narr-cur') === true;
      rows.find((el) => el.dataset.how === 'recorded')?.click();
      await settle();
      r.trackChosen = !!deck.narration.status().track;

      // 4 · start it deliberately — the palette's Play the voice, the
      //     unconditional verb — and only THEN does ⎵ belong to the voice
      runRow('play the voice');
      await settle();
      await new Promise((ok) => setTimeout(ok, 300));
      r.playRowStartsTheVoice = !!deck.narration.status().narrating;
      const mid = at();
      press(' ');
      await settle();
      r.spacePausesOncePlaying = !!deck.narration.status().paused;
      r.spaceDidNotAdvanceWhilePlaying = at() === mid;
      press(' ');
      await settle();
      r.spaceResumes = !deck.narration.status().paused;

      r.PASS = r.spaceAdvancesWhenIdle && r.spaceDidNotStartTheVoice
        && r.offRowIsCurrent && r.trackChosen
        && r.arrowStillAdvances && r.playRowStartsTheVoice && r.spacePausesOncePlaying
        && r.spaceDidNotAdvanceWhilePlaying && r.spaceResumes;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
