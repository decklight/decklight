// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · narration · panel
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'panel') {
      // V is the one narration key: the panel holds the track, the voice, the
      // character, recording, captions and speed. N, ⇧V and ⇧R are freed.
      await settle();
      press('v');
      await settle();
      const ws = document.querySelector('.decklight-narr-workspace');
      // one screen: the two answers at the top, the slide's beats under them
      const answer = (view) => ws.querySelector(`nav [data-view="${view}"]`);
      r.workspace = !!ws && /^Who speaks/.test(answer('Voice')?.textContent ?? '') && /^Who is on screen/.test(answer('Presenter')?.textContent ?? '')
        && !!ws.querySelector('.nw-record-button')
        // the deck's own editing bar steps aside while the panel is open
        && [...document.querySelectorAll('.decklight-editbar')].every((bar) => getComputedStyle(bar).visibility === 'hidden');
      r.scriptEditor = !!ws.querySelector('.nw-beat textarea');
      answer('Presenter').click();
      r.presenterChoice = !!ws.querySelector('.nw-choices [role=radio]');
      press('v');
      await settle();
      // Direct track-management links still use the compact picker.
      deck.narration.openPicker('tracks');
      await settle();
      const card = document.querySelector('.decklight-narr .narr-card');
      r.vOpensPanel = !!card;
      const rowText = () => [...document.querySelectorAll('.decklight-narr .narr-row')]
        .map((n) => n.textContent);
      // your own voice is a row before it exists, with the button that records it:
      // there is no "Add a voice" door to find first
      const voiceRows = () => [...document.querySelectorAll('.decklight-narr .narr-row.narr-voice')];
      const mineRow = () => voiceRows().find((n) => /^Myself/.test(n.textContent));
      r.panelOffersRecording = /not recorded yet|microphone/.test(mineRow()?.textContent ?? '')
        && /Record myself…/.test(mineRow()?.querySelector('.narr-act')?.textContent ?? '')
        && !rowText().some((t) => /Add a voice/.test(t));
      r.panelOffersCaptions = rowText().some((t) => /Captions/.test(t));
      r.panelOffersSpeed = rowText().some((t) => /Speed/.test(t));
      // #919: who speaks is one list, Nobody first, and a voice row has two
      // targets: the row selects it, the button at its right opens its card
      const voices = () => [...document.querySelectorAll('.decklight-narr .narr-row.narr-voice')];
      r.silentFirst = /^Nobody/.test(voices()[0]?.textContent ?? '');
      const live = () => voices().find((n) => n.dataset.how === 'live');
      r.liveHasManage = !!live()?.querySelector('.narr-manage');
      // one panel, two questions: who speaks, then who is on screen. How a
      // voice arrives is no section of its own: the AI voice that is not
      // saved says so under its name, and carries a tag saying whose it is
      const groups = [...document.querySelectorAll('.decklight-narr .narr-group')].map((g) => g.textContent);
      r.twoQuestions = groups[0] === 'who speaks' && groups[1] === 'who is on screen'
        && !groups.some((g) => /^(recorded|live)/.test(g));
      r.liveSectionSaysHow = /needs a connection|no voice service running|not connected yet/.test(live()?.querySelector('.narr-sub')?.textContent ?? '');
      // who is on screen: one list of three, nobody first and current on a deck with no character
      const screens = () => [...document.querySelectorAll('.decklight-narr .narr-row[data-screen]')];
      r.otherNarrators = screens().map((n) => n.dataset.screen).join() === 'nobody,cartoon,head'
        && screens()[0].classList.contains('narr-cur');
      // nothing asks about a character, a face or solo under another name
      r.noOldDoors = !rowText().some((t) => /Character…|Place my face|Solo|Film yourself/.test(t));
      // preview: blocked, with its reason, until somebody speaks
      const prev = [...document.querySelectorAll('.decklight-narr .narr-row')].find((n) => /Preview slide/.test(n.textContent));
      r.previewNeedsAVoice = !!prev && prev.classList.contains('narr-blocked') && /choose who speaks first/.test(prev.textContent);
      r.liveTaggedAi = /AI voice/.test(live()?.querySelector('.narr-tag')?.textContent ?? '');
      r.nowSaysWho = /speaking now: nobody/.test(document.querySelector('.decklight-narr .narr-now')?.textContent ?? '');
      // Speed is a stepper ← → turn, Captions a switch
      const rowOf = (re) => [...document.querySelectorAll('.decklight-narr .narr-row')].find((n) => re.test(n.textContent));
      rowOf(/^Speed/)?.dispatchEvent(new MouseEvent('mouseenter'));
      const rate = () => rowOf(/^Speed/)?.querySelector('.narr-step-val')?.textContent;
      const was = rate();
      press('ArrowRight');
      await settle();
      const up = rate();
      press('ArrowLeft');
      await settle();
      r.speedSteps = was === '1×' && up === '1.25×' && rate() === '1×';
      r.captionsIsSwitch = rowOf(/^Captions/)?.getAttribute('role') === 'switch'
        && !!rowOf(/^Captions/)?.querySelector('.narr-switch');
      // Caption size shows only while captions are on, in named steps that
      // ← → turn, and it sizes the captions themselves
      r.noSizeWhileOff = !rowOf(/^Caption size/);
      rowOf(/^Captions/)?.click();
      await settle();
      const sizeRow = () => rowOf(/^Caption size/);
      const sizeOf = () => sizeRow()?.querySelector('.narr-step-val')?.textContent;
      const sizeWas = sizeOf();
      sizeRow()?.dispatchEvent(new MouseEvent('mouseenter'));
      press('ArrowRight');
      await settle();
      r.captionSizeSteps = sizeWas === 'medium' && sizeOf() === 'large'
        && document.querySelector('.decklight-captions')?.style.getPropertyValue('--cap-size') === '1.3';
      press('ArrowLeft');
      await settle();
      rowOf(/^Captions/)?.click();   // off again, as the rest of this mode expects
      await settle();
      // → on the live voice opens its card, ← comes back
      live()?.dispatchEvent(new MouseEvent('mouseenter'));   // rows select on hover
      press('ArrowRight');
      await settle();
      r.arrowOpensCard = rowText().some((t) => /Change voice/.test(t)) && rowText().some((t) => /Save with the deck/.test(t))
        && /saved\s*not yet/.test(document.querySelector('.decklight-narr .narr-facts')?.textContent ?? '');
      // Saving the AI voice with the deck is BLOCKED here — this deck has no
      // voice service — so the home row does not offer the button, and the
      // card's row must refuse in place, with its reason, rather than
      // closing the panel and refusing afterwards. `commitNarrRow` fires any
      // commit it is handed, so the guard has to be in the row itself.
      const synth = [...document.querySelectorAll('.decklight-narr .narr-row')]
        .find((n) => /Save with the deck/.test(n.textContent));
      // (with no bridge here the browser's own voice is the live one, and it
      // is that, not the lack of a voice, that cannot be recorded)
      r.blockedRowSaysWhy = !!synth && /narr-blocked/.test(synth.className)
        && /choose an AI voice first|the browser's voice cannot be saved/.test(synth.textContent);
      synth.click();
      await settle();
      r.blockedRowKeptThePanel = !!document.querySelector('.decklight-narr')
        && !document.querySelector('.decklight-record');
      // no row anywhere offers a command to paste (#919)
      r.noCommands = !/decklight narrate/.test(document.querySelector('.decklight-narr')?.textContent ?? '');
      press('ArrowLeft');
      await settle();
      r.arrowComesBack = !!mineRow() && screens().length === 3;
      r.homeHidesWhatCannotBeDone = ![...(live()?.querySelectorAll('.narr-act') ?? [])].some((b) => /Save with the deck/.test(b.textContent))
        && [...(live()?.querySelectorAll('.narr-act') ?? [])].some((b) => /Change…|Choose…/.test(b.textContent));
      // the cartoon character is one click: the panel closes on it, and V finds it current
      screens().find((el) => el.dataset.screen === 'cartoon').click();
      await settle();
      r.cartoonChosen = !document.querySelector('.decklight-narr') && deck.character.mode === 'viseme';
      deck.narration.openPicker('tracks');
      await settle();
      r.cartoonCurrent = screens().find((el) => el.dataset.screen === 'cartoon').classList.contains('narr-cur') && !screens()[0].classList.contains('narr-cur');
      // …and now that somebody is on screen, Where… is one control for them:
      // fill the screen on every slide (what Solo was), or a place on this slide
      const where = () => [...document.querySelectorAll('.decklight-narr .narr-row')].find((n) => /^Where…/.test(n.textContent));
      r.whereOffered = /slide \d+: in the bottom right corner/.test(where()?.textContent ?? '');
      where().click();
      await settle();
      const fill = () => [...document.querySelectorAll('.decklight-narr .narr-row')].find((n) => /^Fill the screen/.test(n.textContent));
      r.whereIsOneView = /where the character shows · slide/.test(document.querySelector('.decklight-narr .narr-head')?.textContent ?? '')
        && fill()?.getAttribute('role') === 'switch' && rowText().some((t) => /^In the corner/.test(t))
        && rowText().some((t) => /^Full screen/.test(t)) && rowText().some((t) => /^Hidden/.test(t));
      fill().click();
      await settle();
      r.fillIsSolo = deck.character.solo === true && fill()?.getAttribute('aria-checked') === 'true';
      fill().click();
      await settle();
      // Esc walks back to the two questions rather than closing outright
      press('Escape');
      await settle();
      r.escapeGoesBack = !!mineRow() && screens().length === 3 && deck.character.solo === false;
      screens()[0].click();   // nobody again, as the deck arrived
      await settle();
      press('v');
      await settle();
      // V closes it — the key that opened it
      press('v');
      await settle();
      r.vCloses = !document.querySelector('.decklight-narr');
      // …and the freed keys do nothing
      press('n');
      await settle();
      r.nDoesNothing = !document.querySelector('.decklight-narr');
      r.PASS = r.workspace && r.scriptEditor && r.presenterChoice && r.vOpensPanel && r.panelOffersRecording && r.panelOffersCaptions
        && r.panelOffersSpeed && r.silentFirst && r.liveHasManage
        && r.liveSectionSaysHow && r.liveTaggedAi && r.nowSaysWho && r.speedSteps && r.captionsIsSwitch && r.noSizeWhileOff && r.captionSizeSteps && r.arrowOpensCard && r.arrowComesBack
        && r.twoQuestions && r.otherNarrators && r.noOldDoors && r.previewNeedsAVoice
        && r.blockedRowSaysWhy && r.blockedRowKeptThePanel && r.noCommands && r.homeHidesWhatCannotBeDone
        && r.cartoonChosen && r.cartoonCurrent && r.whereOffered && r.whereIsOneView && r.fillIsSolo
        && r.escapeGoesBack && r.vCloses && r.nDoesNothing;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
