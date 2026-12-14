// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · clipbadge
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    // the clipped badge (clipbadge): a fifth slide whose list runs off it, and
    // the page opened on it, the way a reload lands on the slide you were on
    if (HARNESS_MODE === 'clipbadge') {
      const items = Array.from({ length: 30 }, (_, i) => `<li>point ${i + 1}</li>`).join('');
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Too much</h2><ul class="cb-list">${items}</ul></section>`);
      location.hash = '#/5/0';
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'clipbadge') {
      // A clipped slide shows on write mode's slide number (PRESENTING_EDITING):
      // a badge that says what is clipped and by how much, opens Check deck
      // on that slide's row, and comes and goes with the guardrail's mark:
      // on a reload, on an edit made in place, and on the watch's own re-check.
      await settle(); await settle();   // the ping: write mode
      const num = () => document.querySelector('.decklight-slide-num');
      const badge = () => num()?.querySelector('.sn-clip') ?? null;
      const sec = deck._sections[4];
      const list = sec.querySelector('.cb-list');
      await until(() => sec.hasAttribute('data-overflow') && !!badge());
      r.showsOnLoad = deck.state.slide === 5 && !!badge() && badge().tagName === 'BUTTON';
      r.numberStillReads = num()?.querySelector('.sn-n')?.textContent === '5 / 5';
      // the slide itself is the box that clips most here, and what it cuts is named: the list (#1183)
      r.saysWhatAndHowMuch = /^slide 5 is clipped: a list runs \d+px past the bottom of the slide/.test(badge()?.getAttribute('aria-label') ?? '')
        && /^clipped: a list runs \d+px past the bottom of the slide.*Check deck/.test(badge()?.title ?? '');
      const nb = num()?.getBoundingClientRect(), bb = badge()?.getBoundingClientRect();
      r.onTheNumber = !!nb && !!bb && bb.left >= nb.left && bb.right <= nb.right + 1 && bb.top >= nb.top - 4 && bb.bottom <= nb.bottom + 4
        && getComputedStyle(badge()).pointerEvents === 'auto';
      r.notTheAccent = !!badge() && getComputedStyle(badge()).color !== getComputedStyle(num()).color;
      badge()?.click();
      await until(() => !!document.querySelector('.decklight-deckcheck .dc-row.narr-sel'));
      const picked = document.querySelector('.decklight-deckcheck .dc-row.narr-sel');
      r.clickOpensCheckOnTheRow = picked?.dataset.rule === 'overflow' && picked.querySelector('.dc-where')?.textContent === '5';
      // and Check deck's row says what the badge says (#1183)
      r.checkRowNamesIt = /a list runs \d+px past what the slide shows/.test(picked?.textContent ?? '');
      RT.deckCheck.close();
      await settle();
      deck.goto(1); await settle();
      r.goneOnACleanSlide = !!num() && !badge();
      deck.goto(5); await settle();
      r.backOnTheClippedOne = !!badge();
      // an edit made in place: the list loses most of its points, the slide is laid out again
      while (list.children.length > 4) list.lastElementChild.remove();
      deck.refreshSlide(sec);
      await until(() => !badge());
      r.goneOnceItFits = !sec.hasAttribute('data-overflow') && !badge();
      // and it clips again with nobody calling anything: the overflow watch's re-check
      list.insertAdjacentHTML('beforeend', Array.from({ length: 30 }, (_, i) => `<li>more ${i}</li>`).join(''));
      await until(() => !!badge());
      r.backWhenItClipsAgain = sec.hasAttribute('data-overflow') && !!badge();
      // the lock takes the number, and the badge with it
      window.__es.emit('lock', { locked: true });
      await settle();
      r.goesWithTheLock = !num() && !document.querySelector('.sn-clip');
      r.PASS = r.showsOnLoad && r.numberStillReads && r.saysWhatAndHowMuch && r.onTheNumber && r.notTheAccent && r.clickOpensCheckOnTheRow && r.checkRowNamesIt
        && r.goneOnACleanSlide && r.backOnTheClippedOne && r.goneOnceItFits && r.backWhenItClipsAgain && r.goesWithTheLock;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
