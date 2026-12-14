// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · codeedit
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    if (HARNESS_MODE === 'codeedit') {
      document.querySelectorAll('.decklight > section')[2].insertAdjacentHTML('beforeend',
        '<pre data-lines="1|2"><code class="language-js">\nconst a = 1;\nconst b = 2;\n</code></pre>');
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'codeedit') {
      await settle();                       // /deck/ping: editAvailable
      deck.goto(3, 0);
      await settle();
      const code = document.querySelector('.decklight-stage > section.active pre > code');
      const dbl = (el) => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      press('e');                           // editing on: the double-click edits
      await settle();
      const key = (k, o = {}) => code.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
      const contentPosts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/content'));
      const firstLine = code.querySelector('.code-line');
      r.renderedHighlighted = !!firstLine;
      dbl(code);
      await settle(); await settle();
      r.becomesEditable = code.isContentEditable && code.classList.contains('dl-editing');
      r.showsTheSourceText = !code.querySelector('span') && code.textContent === 'const a = 1;\nconst b = 2;';
      key('ArrowRight');
      r.keysStayInTheCode = deck.state.slide === 3;
      key('Enter');                         // a newline in code, never a save
      await settle();
      r.enterIsNotASave = contentPosts().length === 0 && code.isContentEditable;
      // Escape gives it up and puts back the SAME rendered lines, so the
      // data-lines build still has nodes to step through
      code.textContent = 'junk';
      key('Escape');
      await settle();
      r.escapePutsTheLinesBack = code.querySelector('.code-line') === firstLine && !code.isContentEditable;
      r.escapeWroteNothing = contentPosts().length === 0;
      // ⌘Enter saves the text into the source: attributes kept, markup escaped,
      // the file's own newlines around the code kept
      dbl(code);
      await settle(); await settle();
      code.textContent = 'const a = 10;\nif (a < b) go();';
      key('Enter', { metaKey: true });
      await settle(); await settle();
      const saved = contentPosts()[0];
      r.savesIntoTheSource = !!saved && saved.body.slide === 3 && saved.body.index === 1;
      r.keepsTheBlockExactly = saved?.body.html
        === '<pre data-lines="1|2"><code class="language-js">\nconst a = 10;\nif (a &lt; b) go();\n</code></pre>';
      // saved in place: the block is rendered again from its new source, highlighted and lined, no reload
      const shown = document.querySelector('.decklight-stage > section.active pre > code');
      r.renderedAgainInPlace = saved?.body.quiet === true && typeof saved?.body.from === 'string'
        && !!shown && shown !== code && !!shown.querySelector('.code-line') && shown.textContent.includes('const a = 10;')
        && shown.closest('pre').getAttribute('data-lines') === '1|2' && !shown.isContentEditable;
      r.PASS = r.renderedHighlighted && r.becomesEditable && r.showsTheSourceText && r.keysStayInTheCode
        && r.enterIsNotASave && r.escapePutsTheLinesBack && r.escapeWroteNothing
        && r.savesIntoTheSource && r.keepsTheBlockExactly && r.renderedAgainInPlace;
    }
    return true;
  },
});
