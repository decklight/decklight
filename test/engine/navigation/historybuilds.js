// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · historybuilds (and the frame it opens: buildchild)
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // buildchild, the history's preview frame for historybuilds: two builds
    // on slide 2, none on slide 1 or 3
    if (HARNESS_MODE === 'buildchild') {
      document.querySelectorAll('.decklight > section')[1].innerHTML = '<h2>Two</h2><ul data-build><li>first</li><li>second</li></ul>';
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // the history's preview frame for historybuilds: a deck, embedded, that
    // reports where it is — nothing to drive
    if (mode === 'buildchild') return;
    if (mode === 'historybuilds') {
      // The history's preview walks every build, as the talk does: → through
      // a slide's builds and on, ← back onto the previous slide's LAST build,
      // ⇧←→ a whole slide. The build count is the frame's to say: the
      // embedded deck reports its position after every move.
      const O = '.decklight-history';
      const pos = () => document.querySelector(`${O} .hs-pos`)?.textContent ?? '';
      const go = (k) => document.querySelector(`${O} .hs-btn[data-go="${k}"]`);
      await settle();
      press('h');
      await settle(); await settle();
      r.opens = !!document.querySelector(O);
      r.sixButtons = ['first', 'prevSlide', 'prev', 'next', 'nextSlide', 'last'].every((k) => !!go(k))
        && /previous build/.test(go('prev')?.title ?? '') && /⇧→/.test(go('nextSlide')?.title ?? '');
      r.threeSwitches = [...document.querySelectorAll(`${O} .hs-view [role="switch"]`)].length >= 2
        && !!document.querySelector(`${O} .hs-view .hs-only`) && !!document.querySelector(`${O} .hs-view .hs-details`);
      r.hintNamesTheSteps = /←→ build · ⇧←→ slide/.test(document.querySelector(`${O} .tp-filter`)?.textContent ?? '');
      // The real frame would be the version at the edit server; this harness
      // has none, so the frame is pointed at a deck that is here. Its window
      // is the frame's window either way, which is what the panel listens to.
      const frame = document.querySelector(`${O} iframe`);
      const reports = [];
      window.addEventListener('message', (e) => { if (e.source === frame.contentWindow && e.data?.__decklightPreviewState) reports.push(e.data.__decklightPreviewState); });
      // Re-attached, not just re-pointed: a frame that has been to another
      // origin will not navigate to a file:// page, but a fresh one will.
      frame.src = 'engine.html?mode=buildchild&embedded&decklight-test#/1/0';
      { const at = frame.parentNode, next = frame.nextSibling; frame.remove(); at.insertBefore(frame, next); }
      await until(() => reports.length > 0, 80);
      r.frameReports = reports.at(-1)?.slide === 1 && reports.at(-1)?.steps === 0 && reports.at(-1)?.total >= 3;
      const step = async (k, opts, want) => {
        const n = reports.length;
        press(k, opts);
        await until(() => reports.length > n && pos() === want);
        return pos() === want;
      };
      r.noBuildsNoCount = pos() === 'slide 1';
      r.rightToSlide2 = await step('ArrowRight', {}, 'slide 2 · build 0 / 2');
      r.rightRevealsOne = await step('ArrowRight', {}, 'slide 2 · build 1 / 2');
      r.rightRevealsTwo = await step('ArrowRight', {}, 'slide 2 · build 2 / 2');
      r.frameAgrees = reports.at(-1)?.slide === 2 && reports.at(-1)?.step === 2;
      r.rightMovesOn = await step('ArrowRight', {}, 'slide 3');
      r.leftLandsOnTheLastBuild = await step('ArrowLeft', {}, 'slide 2 · build 2 / 2');
      r.leftStepsBack = await step('ArrowLeft', {}, 'slide 2 · build 1 / 2');
      r.shiftLeftSkipsTheSlide = await step('ArrowLeft', { shiftKey: true }, 'slide 1');
      r.firstIsGreyedAtTheStart = go('first')?.disabled === true && go('prevSlide')?.disabled === true && go('prev')?.disabled === true;
      r.shiftRightOnItsFirstBuild = await step('ArrowRight', { shiftKey: true }, 'slide 2 · build 0 / 2');
      go('nextSlide')?.click();
      await until(() => pos() === 'slide 3');
      r.nextSlideButton = pos() === 'slide 3';
      go('prev')?.click();
      await until(() => pos() === 'slide 2 · build 2 / 2');
      r.prevButtonSteps = pos() === 'slide 2 · build 2 / 2';
      escapeUntilClosed(O);
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
