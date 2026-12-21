// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · historysteps
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'historysteps') {
      // The steps the undo chord walks, listed over the versions
      // (PRESENTING_EDITING): named, marked, previewed from their own route,
      // and gone to with ⏎ ⏎, which is one request however far the step is.
      const O = '.decklight-history', ROW = '.tp-row', SEL = 'tp-selected';
      const nogit = /[?&]nogit\b/.test(location.search);
      const rows = () => [...document.querySelectorAll(`${O} ${ROW}`)];
      const heads = () => [...document.querySelectorAll(`${O} .hs-section`)].map((h) => h.firstChild.textContent);
      const card = () => document.querySelector(`${O} .hs-confirm`);
      const went = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/undo/to')).map((c) => c.body.id);
      await settle();                       // let /deck/ping resolve
      press('h');
      await settle();                       // let the steps and the versions resolve
      r.opens = !!document.querySelector(O);
      if (/[?&]cold\b/.test(location.search)) {
        // A server that started on uncommitted work: no steps, and one row
        // that says the work is there, previewed as the deck is, over the
        // versions. ⏎ on it explains and writes nothing.
        r.oneRowOverTheVersions = rows().length === 4 && rows()[0].classList.contains('hs-step')
          && /^changes not committed/.test(rows()[0].textContent) && rows()[0].classList.contains('hs-here');
        r.headings = JSON.stringify(heads()) === JSON.stringify(['Not committed', 'Versions']);
        r.previewsTheDeck = /\/deck\/edit\/steps\/at\?id=base&embedded/.test(document.querySelector(`${O} iframe`)?.getAttribute('src') ?? '');
        r.knowsItsSlides = /slide 1 \/ 5/.test(document.querySelector(`${O} .hs-pos`)?.textContent ?? '');
        press('Enter');
        r.saysWhy = /before this session/.test(card()?.textContent ?? '') && card().querySelector('.hs-yes')?.hidden === true;
        press('Enter');
        r.writesNothing = !!document.querySelector(O) && went().length === 0;
        r.PASS = r.opens && r.oneRowOverTheVersions && r.headings && r.previewsTheDeck && r.knowsItsSlides && r.saysWhy && r.writesNothing;
        return true;
      }
      // three steps and the row before them, then the commits when git has any
      r.listsStepsThenVersions = rows().length === (nogit ? 4 : 7)
        && rows().slice(0, 4).every((row) => row.classList.contains('hs-step'))
        && rows().slice(4).every((row) => !row.classList.contains('hs-step'));
      r.headings = JSON.stringify(heads()) === JSON.stringify(nogit
        ? ['Steps']
        : ['Not committed · 1 step', 'In the last commit', 'Versions']);
      r.namesEachStep = /^colours · slide 4/.test(rows()[0].textContent) && /^notes · slide 2/.test(rows()[1].textContent)
        && /before these steps/.test(rows()[3].textContent);
      // a step's name is text, never markup
      r.nameIsText = !rows()[2].querySelector('b') && /<b>layout<\/b> · slide 1/.test(rows()[2].textContent);
      r.marksUndone = rows()[0].classList.contains('hs-undone') && /undone/.test(rows()[0].textContent);
      // it opens on the row the deck stands on
      r.opensOnHere = selectedIndex(O, ROW, SEL).i === 1 && rows()[1].classList.contains('hs-here')
        && /you are here/.test(rows()[1].textContent);
      const src = () => document.querySelector(`${O} iframe`)?.getAttribute('src') ?? '';
      r.previewsTheStep = /\/deck\/edit\/steps\/at\?id=2&embedded/.test(src());
      // ⏎ where the deck stands asks nothing of the server
      press('Enter');
      r.hereSaysSo = /the deck is here/.test(card()?.textContent ?? '') && card().querySelector('.hs-yes')?.hidden === true;
      press('Enter');
      r.hereWritesNothing = !!document.querySelector(O) && card().hidden && went().length === 0;
      // a step below: asked first, then one request that names it
      press('ArrowDown');
      await until(() => /steps\/at\?id=1&/.test(src()));
      r.previewFollows = /\/deck\/edit\/steps\/at\?id=1&embedded/.test(src());
      press('Enter');
      r.asksToGoBack = /go back to/.test(card()?.textContent ?? '') && /Undoes 1 step\./.test(card().textContent)
        && card().querySelector('.hs-yes')?.textContent === 'undo 1 step';
      press('Escape');
      r.escCancelsTheQuestion = !!document.querySelector(O) && card().hidden && went().length === 0;
      press('Enter');
      press('Enter');
      await settle();
      r.goesBackInOneRequest = !document.querySelector(O) && JSON.stringify(went()) === '[1]';
      r.saysWhatItDid = /Undid 1 step/.test(document.querySelector('.decklight-toast')?.textContent ?? '');
      // an undone step above: put back, by the same door
      press('h');
      await settle();
      press('ArrowUp');
      press('Enter');
      r.asksToRedo = /put back up to/.test(card()?.textContent ?? '') && card().querySelector('.hs-yes')?.textContent === 'redo 1 step';
      press('Enter');
      await settle();
      r.redoesInOneRequest = JSON.stringify(went()) === '[1,3]';
      // the row before them all goes back past every step
      press('h');
      await settle();
      press('ArrowDown');
      press('ArrowDown');
      press('Enter');
      r.baseAsks = /go back to/.test(card()?.textContent ?? '') && /Undoes 2 steps\./.test(card().textContent);
      press('Enter');
      await settle();
      r.baseGoes = JSON.stringify(went()) === '[1,3,"base"]';
      r.PASS = r.opens && r.listsStepsThenVersions && r.headings && r.namesEachStep && r.nameIsText && r.marksUndone
        && r.opensOnHere && r.previewsTheStep && r.hereSaysSo && r.hereWritesNothing && r.previewFollows && r.asksToGoBack
        && r.escCancelsTheQuestion && r.goesBackInOneRequest && r.saysWhatItDid && r.asksToRedo && r.redoesInOneRequest
        && r.baseAsks && r.baseGoes;
    }
    return true;
  },
});
