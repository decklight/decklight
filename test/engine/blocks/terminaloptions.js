// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · terminaloptions
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.

// codeoptions: the code block the file has on slide 5, element 1
// terminaloptions: the terminal the file has on slide 5, element 1 (its recording is not here: the player shows its broken box)
const TO_FILE = '<div class="terminal" data-cast="casts/demo.cast.json" data-mode="step"></div>';
engineMode({
  // before init, once storage is primed
  setup() {
    // a terminal to set up from the Options tab (terminaloptions), slide 5
    if (HARNESS_MODE === 'terminaloptions') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Shell</h2>\n${TO_FILE}</section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // PRESENTING_EDITING, the inspector's Options tab (CODE_AND_MATH): a code
    // block's language, line numbers, fit and line steps as fields, read
    // from the FILE; each change on the slide at once, a burst written as
    // ONE settings write after a pause; a line past the end refused in its
    // row and written nowhere; a click on a line fills the step.
    // The Options tab for a video (DECK_ANATOMY): its file, controls, loop,
    // muted, play on arrival (which turns muted on, and says so), its poster;
    // shown at once, a burst written as one settings write.
    // The Options tab for a terminal (TERMINAL_PLAYER): which recording, how
    // it plays, title, rows, typing; set up at load, so gathered and saved
    // with one button, and the deck reloads to show them.
    if (mode === 'terminaloptions') {
      const I = '.decklight-inspector';
      const q = (s) => document.querySelector(`${I} ${s}`);
      const posts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/options'));
      let reloads = 0;
      document.querySelector('.decklight').addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      await settle();
      deck.goto(5);
      await settle();
      const term = document.querySelector('.decklight-stage section.active .terminal');
      term.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle();
      press('i');
      await settle();
      q('.ins-tab[data-tab="options"]')?.click();
      await until(() => q('dd[data-key="data-cast"] select'));
      const field = (k) => q(`dd[data-key="${k}"] select, dd[data-key="${k}"] input`);
      r.fieldsSayWhatTheFileHas = field('data-cast').value === 'casts/demo.cast.json' && field('data-mode').value === 'step'
        && [...field('data-cast').options].map((o) => o.value).join(',') === 'casts/demo.cast.json,casts/other.cast.json';
      r.saveWaitsForAChange = q('.ins-apply')?.disabled === true;
      const pickIt = (k, v) => { const f = field(k); f.value = v; f.dispatchEvent(new Event(f.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); };
      pickIt('data-mode', 'play');
      pickIt('data-type-sound', 'off');
      pickIt('data-rows', '18');
      r.nothingWrittenYet = posts().length === 0 && q('.ins-apply')?.disabled === false;
      q('.ins-apply').click();
      await settle(); await settle();
      const sent = posts()[0]?.body;
      r.oneWrite = posts().length === 1 && sent?.tag === 'div' && sent.set['data-mode'] === 'play' && sent.set['data-type-sound'] === 'off'
        && sent.set['data-rows'] === '18' && !('data-cast' in sent.set) && !('data-title' in sent.set);
      r.reloadsToShowIt = reloads === 1;
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
