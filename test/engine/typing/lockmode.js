// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · lockmode
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the options Decklight.init is given; the first test that holds wins
  options: () => (
    // the deck's own slide number on, for write mode's to stand in for (lockmode)
    HARNESS_MODE === 'lockmode'
      ? { slideNumber: 'n/N' }
    : undefined),
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'lockmode') {
      // The lock (PRESENTING): editing is on from the ping; the server's
      // lock, flipped from the palette, the bar or the chip, takes every
      // author affordance away while it is on.
      await settle();   // the ping: write mode, unlocked
      const Q = '.decklight-palette', ROW = '.pal-row';
      const rows = () => [...document.querySelectorAll(`${Q} ${ROW}`)].map(palName);
      const chip = () => document.querySelector('.decklight-lock-chip');
      const bar = () => document.querySelector('.decklight-editbar');
      const locks = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/lock')).map((c) => c.body.locked);
      r.startsEditing = !!bar() && !chip();
      // the slide number, top right, in the accent, while editing is on; it follows the slide
      const num = () => document.querySelector('.decklight-slide-num');
      const corner = () => { const b = num()?.getBoundingClientRect(); return !!b && b.top < 40 && window.innerWidth - b.right < 40; };
      r.slideNumberShown = num()?.textContent === `1 / ${deck.state.totalSlides}` && corner()
        && getComputedStyle(num()).color !== 'rgb(255, 255, 255)' && document.querySelector('.decklight').classList.contains('has-slide-num');
      deck.goto(2); await settle();
      r.slideNumberFollows = num()?.textContent === `2 / ${deck.state.totalSlides}`;
      // one counter in that corner: the deck's own number stands aside for write mode's
      r.oneCounterInTheCorner = !!document.querySelector('.decklight-slide-number')
        && ![...document.querySelectorAll('.decklight-slide-number')].some((n) => getComputedStyle(n).visibility !== 'hidden');
      deck.goto(1); await settle();
      press('/');
      for (const ch of 'lock deck') press(ch);
      r.paletteOffersTheLock = rows().some((t) => /^Lock deck/.test(t));
      press('Enter');
      await settle(); await settle();
      r.lockIsPosted = locks().at(-1) === true;
      r.chipSaysSo = !!chip() && /locked/.test(chip().textContent);
      // the bar is gone, and a double-click edits nothing
      const h1 = document.querySelector('.decklight-stage > section.active h1');
      h1?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      await settle();
      r.editingOffWhileLocked = !bar() && !h1?.isContentEditable;
      r.slideNumberGoesWithTheLock = !num() && !document.querySelector('.decklight').classList.contains('has-slide-num');
      // a door that writes says why, and it is the lock, not "run decklight"
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true, cancelable: true,
        ...(/mac|iphone|ipad/i.test(navigator.userAgentData?.platform ?? navigator.platform ?? '') ? { metaKey: true } : { ctrlKey: true }) }));
      await settle();
      r.doorsSayLocked = [...document.querySelectorAll('.decklight-toast')].some((n) => /deck is locked — unlock it/.test(n.textContent))
        && ![...document.querySelectorAll('.decklight-toast')].some((n) => /needs write mode/.test(n.textContent));
      // the author rows are gone from the palette, the unlock row is there
      press('/');
      const locked = rows();
      r.writeRowsGone = !locked.some((t) => /^Export |^Delete this slide|^Undo\b/.test(t)) && locked.some((t) => /^Unlock deck/.test(t));
      press('Escape');
      // another tab turned it off: the channel says so, the chip goes, the bar is back
      window.__es.emit('lock', { locked: false });
      await settle();
      r.channelUnlocks = !chip() && !!bar();
      // …the bar's Lock button asks the server…
      bar().querySelector('.eb-lock').click();
      await settle(); await settle();
      r.barLocks = locks().at(-1) === true && !!chip() && !bar();
      // …and the chip, clicked, asks it back
      chip()?.click();
      await settle(); await settle();
      r.chipUnlocks = locks().at(-1) === false && !chip() && !!bar();
      r.slideNumberBackWithEditing = num()?.textContent === `1 / ${deck.state.totalSlides}`;
      r.PASS = r.slideNumberShown && r.slideNumberFollows && r.oneCounterInTheCorner && r.slideNumberGoesWithTheLock && r.slideNumberBackWithEditing
        && r.startsEditing && r.paletteOffersTheLock && r.lockIsPosted && r.chipSaysSo && r.editingOffWhileLocked && r.doorsSayLocked
        && r.writeRowsGone && r.channelUnlocks && r.barLocks && r.chipUnlocks;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
