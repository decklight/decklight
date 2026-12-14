// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · outsideedit
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'outsideedit') {
      // An outside edit (PRESENTING_EDITING): the file changed under write
      // mode, and the server said how. Slides' markup alone is swapped in
      // place, the author taken to it; a presenter (locked) stays on the
      // content; a slide added reloads, landing by the rule; a draft holds
      // a patch as it holds a reload; an older server's message still reloads.
      await settle();
      try { localStorage.setItem('decklight-notes-quiet', '0'); } catch { /* fine */ }
      const deckEl = document.querySelector('.decklight');
      let reloads = 0;
      deckEl.addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
      const secs = () => document.querySelectorAll('.decklight-stage > section');
      const active = () => document.querySelector('.decklight-stage > section.active');
      const send = (msg) => window.__es.onmessage({ data: JSON.stringify(msg) });
      const patch = (slide, html, why) => send({ reload: why, from: null,
        patch: { total: 4, slides: [{ slide, html }] }, land: { go: slide, moves: [], was: 4, total: 4 } });
      const said = (re) => [...document.querySelectorAll('.decklight-toast')].some((n) => re.test(n.textContent));
      const sameNode = secs()[1];
      deck.goto(1, 0); await settle();
      patch(3, '<section><h2>Three, edited</h2><ul data-build="fade-up"><li>a</li><li>b</li></ul></section>', 'slide 3 changed: the title');
      await settle();
      r.patchedInPlace = reloads === 0 && secs().length === 4 && /Three, edited/.test(active()?.textContent ?? '')
        && secs()[1] === sameNode;
      r.authorTakenToIt = deck.state.slide === 3 && deck.state.step === 0;
      r.itsBuildsCount = deck._records[2]?.groups.length === 2;
      r.saidWhatChanged = said(/slide 3 changed: the title/);
      // a presenter: the lock is on, nobody is moved
      window.__es.emit('lock', { locked: true }); await settle();
      deck.goto(3, 1); await settle();
      patch(1, '<section><h1>One, again</h1></section>', 'slide 1 changed: the title');
      await settle();
      r.presenterStays = reloads === 0 && deck.state.slide === 3 && deck.state.step === 1 && /One, again/.test(secs()[0].textContent);
      patch(3, '<section><h2>Three, again</h2><ul data-build="fade-up"><li>a</li><li>b</li><li>c</li></ul></section>', 'slide 3 changed: the bullet list');
      await settle();
      r.slideOnScreenKeepsItsStep = deck.state.slide === 3 && deck.state.step === 1 && /Three, again/.test(active()?.textContent ?? '')
        && deck._records[2]?.groups.length === 3;
      // a slide added above: a reload, the presenter landing on the same content
      const added = { reload: 'slide 2 added', from: null, land: { go: 2, moves: [[2, 3], [3, 4], [4, 5]], was: 4, total: 5 } };
      send(added);
      r.addedReloadsOnTheContent = reloads === 1 && location.hash === '#/4/1';
      window.__es.emit('lock', { locked: false }); await settle();
      deck.goto(3, 1); await settle();
      try { sessionStorage.removeItem('decklight-undo-said:' + location.pathname); } catch { /* fine */ }
      send(added);
      let kept = null;
      try { kept = JSON.parse(sessionStorage.getItem('decklight-undo-said:' + location.pathname) || 'null'); } catch { /* none */ }
      r.authorReloadsOntoTheNewSlide = reloads === 2 && location.hash === '#/2/0' && kept?.said === 'slide 2 added';
      // a draft in the notes holds a patch: nothing swapped, the bar up; let go, it reloads
      deck.goto(2, 0); await settle();
      press('s'); await settle();
      const box = () => document.querySelector('.decklight-editor textarea.edit-notes');
      const was = box()?.value ?? '';
      box().value = 'Half a sentence';
      box().dispatchEvent(new Event('input', { bubbles: true }));
      patch(4, '<section><h2>Four, edited</h2></section>', 'slide 4 changed: the title');
      await wait(500);
      r.draftHoldsThePatch = reloads === 2 && !/Four, edited/.test(secs()[3].textContent)
        && !!document.querySelector('.decklight-held');
      box().value = was;
      box().dispatchEvent(new Event('input', { bubbles: true }));
      await wait(700);
      r.letGoItReloads = reloads === 3 && !document.querySelector('.decklight-held') && location.hash === '#/4/0';
      press('Escape'); await settle();
      // an older server: a reason and nothing else is a reload
      send({ reload: 'changed on disk — an editor, git, or a tool outside this server', from: null });
      r.olderServerReloads = reloads === 4;
      // a chapter starting on a slide is the deck's (its chapters are read when it loads): a reload, never a swap
      patch(2, '<section data-module="Words"><h2>Two</h2></section>', 'slide 2 changed: a chapter');
      await settle();
      r.chapterReloads = reloads === 5 && !secs()[1].hasAttribute('data-module');
      r.windowSurvived = !!window.__es && secs().length === 4;
      r.PASS = r.chapterReloads && r.patchedInPlace && r.authorTakenToIt && r.itsBuildsCount && r.saidWhatChanged && r.presenterStays
        && r.slideOnScreenKeepsItsStep && r.addedReloadsOnTheContent && r.authorReloadsOntoTheNewSlide
        && r.draftHoldsThePatch && r.letGoItReloads && r.olderServerReloads && r.windowSurvived;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
