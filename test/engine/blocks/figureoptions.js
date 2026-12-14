// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · figureoptions
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.

// figureoptions: a figure on slide 5, element 1, its value counting from nothing yet (DECK_ANATOMY)
const FO_FILE = '<div class="figure"><p data-figure>1,500</p><p>queries a second</p></div>';
engineMode({
  // before init, once storage is primed
  setup() {
    // a figure to set up from the Options tab (figureoptions), slide 5
    if (HARNESS_MODE === 'figureoptions') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Peak</h2>\n${FO_FILE}</section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'figureoptions') {
      // a runner may ask for reduced motion (a CI Mac does): the count played is what is under test
      const realMM = window.matchMedia.bind(window);
      window.matchMedia = (q) => (/reduced-motion/.test(q) ? { matches: false, media: q, addEventListener() {}, removeEventListener() {} } : realMM(q));
      const I = '.decklight-inspector';
      const q = (s) => document.querySelector(`${I} ${s}`);
      const posts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/options'));
      const value = () => document.querySelector('.decklight-stage section.active [data-figure]');
      const box = (k) => q(`dd[data-key="${k}"] input`);
      await settle();
      deck.goto(5);
      await settle();
      // the figure is selected whole: its Options are its value's
      value().closest('.figure').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle();
      press('i');
      await settle();
      const tabs = [...document.querySelectorAll(`${I} .ins-tab`)].map((b) => b.dataset.tab);
      r.optionsTabShown = tabs.includes('options');
      q('.ins-tab[data-tab="options"]')?.click();
      await until(() => box('data-count'));
      r.fieldsSayWhatTheFileHas = box('data-count')?.checked === false && box('data-count-from')?.disabled === true && box('data-count-from')?.value === '';
      // Count up: written bare on the value, shown at once and played
      // the count it plays is recorded as it starts: the harness's clock may run its end before the next look
      const started = [];
      const start0 = RT.figures.start;
      RT.figures.start = (el) => { start0(el); if (RT.figures.running().includes(el)) started.push(el.textContent); };
      const on = box('data-count');
      on.checked = true; on.dispatchEvent(new Event('change', { bubbles: true }));
      await settle(); await settle();
      const first = posts()[0]?.body;
      r.countWritten = first?.tag === 'p' && first.set['data-count'] === true && first.slide === 5 && first.index === 1 && JSON.stringify(first.path) === '[0]';
      r.countShownAndPlayed = value().hasAttribute('data-count') && started.length === 1 && started[0] === '1,500';
      RT.figures.start = start0;
      // Start from: a plain number, written as it is entered; anything else refused in a sentence, nothing written
      const from = box('data-count-from');
      from.value = 'lots'; from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle();
      r.wordsRefused = posts().length === 1 && from.value === '' && [...document.querySelectorAll('.decklight-toast')].some((n) => /plain number/.test(n.textContent));
      from.value = '400'; from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle(); await settle();
      r.fromWritten = posts().at(-1)?.body.set['data-count-from'] === '400' && value().getAttribute('data-count-from') === '400';
      // (the harness's clock runs the count's own end timer between settles: start it again, then paint one frame)
      RT.figures.stop(value()); RT.figures.start(value());
      RT.figures.tick(performance.now() + 1);
      r.playsFromThere = /^4\d\d$/.test(value().textContent);
      RT.figures.finish();
      r.endsAsWritten = value().textContent === '1,500' && !value().classList.contains('figure-counting');
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
