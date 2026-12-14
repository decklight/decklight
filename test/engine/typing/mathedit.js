// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · mathedit
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.

let MX_SRC = [];   // mathedit: the file's markup of slide 3's elements, by index
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    // a slide marked for math (CODE_AND_MATH): a paragraph with a formula, one without
    if (HARNESS_MODE === 'mathedit') {
      const sec = document.querySelectorAll('.decklight > section')[2];
      sec.setAttribute('data-math', '');
      sec.insertAdjacentHTML('beforeend', '<p class="mx-formula">Energy is $$E = mc^2$$</p><p class="mx-plain">No formula here</p>'
        + '<ul class="mx-list"><li>Plain point</li><li>Has $$x^2$$</li></ul>');
      // the file's markup of each element, before the runtime typesets it
      MX_SRC = [...sec.children].map((c) => c.outerHTML);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // A slide marked for math is edited like any other (CODE_AND_MATH,
    // PRESENTING_EDITING): its title and its text open for typing, a text
    // holding a formula opens as the file's TeX, and a formula typed into
    // the text is typeset on save, with no reload.
    if (mode === 'mathedit') {
      await settle();                       // /deck/ping: editAvailable
      deck.goto(3, 0);
      await settle();
      const sec = document.querySelector('.decklight-stage > section.active');
      const dbl = (el) => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      const said = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent).join(' | ');
      const writes = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/content'));
      press('e');
      await settle();
      const title = sec.querySelector('h2');
      const formula = sec.querySelector('.mx-formula');
      r.formulaRendered = !!formula?.querySelector('math');
      dbl(title);
      r.titleOpens = title.isContentEditable;
      key(title, 'Escape');
      await settle();
      // the formula opens as what the file has, and Esc puts the typeset math back
      dbl(formula);
      await settle(); await settle();
      r.formulaOpensAsSource = formula.isContentEditable && !formula.querySelector('math') && formula.textContent === 'Energy is $$E = mc^2$$';
      formula.textContent = 'junk';
      key(formula, 'Escape');
      await settle();
      r.escapeTypesetsItAgain = !formula.isContentEditable && !!formula.querySelector('math') && writes().length === 0;
      // ⏎ saves the source, and the formula is typeset in place
      dbl(formula);
      await settle(); await settle();
      formula.textContent = 'Energy is $$E = mc^3$$';
      key(formula, 'Enter');
      await settle(); await settle();
      r.formulaSavedAsSource = writes()[0]?.body.html === '<p class="mx-formula">Energy is $$E = mc^3$$</p>';
      r.formulaTypesetInPlace = !formula.isContentEditable && !!formula.querySelector('math') && !formula.querySelector('.temml-error');
      MX_SRC[1] = writes()[0]?.body.html ?? MX_SRC[1];
      // one that does not parse is saved anyway, shows its error where it stands, and says so
      dbl(formula);
      await settle(); await settle();
      formula.textContent = 'Broken $$\\frac{$$';
      key(formula, 'Enter');
      await settle(); await settle();
      r.brokenStillSaved = writes()[1]?.body.html === '<p class="mx-formula">Broken $$\\frac{$$</p>';
      r.brokenShowsItsError = !!formula.querySelector('.temml-error') && /does not parse/.test(said());
      const plain = sec.querySelector('.mx-plain');
      dbl(plain);
      r.plainOpens = plain.isContentEditable;
      plain.textContent = 'Area is $$\\pi r^2$$';
      key(plain, 'Enter');
      await settle(); await settle();
      const saved = writes()[2];
      r.savedTheSource = saved?.body.html === '<p class="mx-plain">Area is $$\\pi r^2$$</p>';
      r.typesetInPlace = plain.isConnected && !!plain.querySelector('math') && !plain.isContentEditable;
      // in a list session, a press on a point holding a formula does not take
      // the typing there: that point's page is MathML, and the list would write it
      const [first, second] = sec.querySelectorAll('.mx-list > li');
      dbl(first);
      await settle(); await settle();
      r.plainPointOpens = first.isContentEditable;
      second.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      await settle();
      r.formulaPointNotTaken = !second.isContentEditable && first.isContentEditable && /holds a formula/.test(said());
      key(first, 'Escape');
      await settle();
      r.listLeftAsItWas = !first.isContentEditable && !!second.querySelector('math') && writes().length === 3;
      // double-clicked, that point opens as its source in a list session of its own
      dbl(second);
      await settle(); await settle();
      r.formulaPointOpensAsSource = second.isContentEditable && second.textContent === 'Has $$x^2$$';
      key(second, 'Escape');
      await settle();
      r.formulaPointTypesetAgain = !second.isContentEditable && !!second.querySelector('math') && writes().length === 3;
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
