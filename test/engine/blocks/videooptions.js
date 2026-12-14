// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · videooptions
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.

// videooptions: the video the file has on slide 5, element 1 (preload none: no file to load here)
const VO_FILE = '<video src="assets/demo.mp4" controls playsinline preload="none"></video>';
engineMode({
  // before init, once storage is primed
  setup() {
    // a video to set up from the Options tab (videooptions), slide 5
    if (HARNESS_MODE === 'videooptions') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Clip</h2>\n${VO_FILE}</section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'videooptions') {
      const I = '.decklight-inspector';
      const q = (s) => document.querySelector(`${I} ${s}`);
      const posts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/options'));
      const video = () => document.querySelector('.decklight-stage section.active video');
      const pause = async () => { for (let i = 0; i < 20; i++) await settle(); };
      const box = (k) => q(`dd[data-key="${k}"] input`);
      const tick = (k, v) => { const b = box(k); b.checked = v; b.dispatchEvent(new Event('change', { bubbles: true })); };
      await settle();
      deck.goto(5);
      await settle();
      video().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle();
      press('i');
      await settle();
      q('.ins-tab[data-tab="options"]')?.click();
      await until(() => box('controls'));
      r.fieldsSayWhatTheFileHas = box('controls').checked && !box('loop').checked && !box('muted').checked && !box('autoplay').checked
        && q('dd[data-key="file"] .ins-file')?.textContent === 'demo.mp4' && q('dd[data-key="poster"] .ins-file')?.textContent === 'none';
      tick('autoplay', true);
      await settle();
      r.arrivalTurnsMutedOn = box('muted')?.checked && /muted with it/.test(q('.ins-opt-note')?.textContent ?? '');
      r.shownAtOnce = video().hasAttribute('muted') && !video().hasAttribute('autoplay') && RT.slideMedia?.playsOnArrival?.(video()) === true;
      tick('loop', true);
      await pause();
      const first = posts()[0]?.body;
      r.oneBurstOneWrite = posts().length === 1 && first?.tag === 'video' && first.set.autoplay === true && first.set.muted === true && first.set.loop === true;
      // unmuting one that plays on arrival stops it playing on arrival, and says so
      tick('muted', false);
      await settle();
      r.unmutingStopsArrival = !box('autoplay')?.checked && /no longer plays/.test(q('.ins-opt-note')?.textContent ?? '')
        && RT.slideMedia?.playsOnArrival?.(video()) === false;
      await pause();
      r.unmuteWritten = posts().at(-1)?.body.set.muted === null && posts().at(-1)?.body.set.autoplay === null;
      // a poster, chosen and copied beside the deck
      q('.ins-poster')?.click();
      await settle();
      const chooser = [...document.querySelectorAll('input[type=file]')].filter((i) => i.accept === 'image/*').at(-1);   // the one just opened, not the bar's
      if (chooser) { const dt = new DataTransfer(); dt.items.add(new File(['p'], 'still.png', { type: 'image/png' })); chooser.files = dt.files; chooser.dispatchEvent(new Event('change')); }
      await until(() => video().getAttribute('poster') === 'assets/still.png');
      await pause();
      r.posterChosen = video().getAttribute('poster') === 'assets/still.png' && posts().at(-1)?.body.set.poster === 'assets/still.png';
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
