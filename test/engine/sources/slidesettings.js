// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · sources · slidesettings
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // the inspector (I): a slide that clips, and one with shapes to select —
    // an SVG node, grey text on white just under AA, an image with no alt
    if (HARNESS_MODE === 'inspector' || HARNESS_MODE === 'inspectortabs' || HARNESS_MODE === 'slidesettings' || HARNESS_MODE === 'slidemorph') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Tall</h2>
        <ul>${Array.from({ length: 40 }, (_, i) => `<li>line ${i + 1}</li>`).join('')}</ul></section>
        <section><h2>Shapes</h2>
        <svg viewBox="0 0 400 100" width="400" class="ins-svg"><g class="node"><rect x="10" y="10" width="120" height="60" fill="#224"/><text x="30" y="45" fill="#fff" font-size="24">API</text></g></svg>
        <p class="ins-grey" style="font-size:16px;color:#777;background:#fff">quiet grey</p>
        <img class="ins-img" alt="" width="40" height="40" src="data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='4' height='4'/%3E">
        </section>`);
      document.querySelectorAll('.decklight > section')[2].innerHTML = `<h2>Three</h2>
        <ul data-build><li>first</li><li>second</li></ul>
        <aside class="notes"><p>Intro.</p><p>[click]</p><p>First item.</p><p>[click]</p><p>Second.</p></aside>`;
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'slidesettings') {
      // PRESENTING_EDITING, the Slide tab: beside Info with nothing
      // selected, its fields written in place (POST /deck/edit/slide/attr),
      // a chapter for a reload, Hidden the Slide menu's write, a refusal
      // put back, another page's edit followed, gone with a selection
      const P = '.decklight-inspector';
      const q = (s) => document.querySelector(`${P} ${s}`);
      const tabIds = () => [...document.querySelectorAll(`${P} .ins-tab`)].map((b) => b.dataset.tab).join(',');
      const chosen = () => q('.ins-tab[aria-selected="true"]')?.dataset.tab ?? null;
      const field = (k) => q(`.ins-settings dd[data-key="${k}"] :is(input, select)`);
      const posts = (path) => CALLS.post.filter((c) => c.u.includes(path)).map((c) => c.body);
      const sec = (n) => document.querySelectorAll('.decklight-stage > section')[n - 1];
      const toasts = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent).join(' | ');
      const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      const type = async (el, text) => { el.focus(); el.value = text; key(el, 'Enter'); await settle(); await settle(); };
      const choose = async (el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); await settle(); await settle(); };
      await settle(); await settle();       // /deck/ping: editAvailable
      deck.goto(2, 0);
      await settle();
      press('i');
      await settle(); await settle();
      r.slideTabBesideInfo = tabIds() === 'info,slide,builds' && chosen() === 'info';
      r.infoStillReports = !q('.ins-rows input, .ins-rows select');
      q('.ins-tab[data-tab="slide"]').click();
      await settle();
      r.fieldsShown = chosen() === 'slide' && ['chapter', 'transition', 'hidden', 'timing'].every((k) => !!field(k))
        && field('transition').value === '' && field('timing').value === '' && field('hidden').checked === false;

      // a slide in a run of steps (DECK_ANATOMY, #1188): Step lists the run's
      // groups, writes data-step quietly, and the strip is drawn again at once;
      // a slide in no run has no Step row
      const stepRow = () => q('.ins-settings dd[data-key="step"]');
      r.noStepOutsideARun = !!stepRow() && stepRow().hidden === true;
      sec(2).setAttribute('data-steps', 'Plan, Build');
      RT.redrawSteps();
      await settle(); await settle();
      r.stepListsTheGroups = stepRow()?.hidden === false
        && [...field('step').options].map((o) => o.textContent).join('|') === 'the first: Plan|Plan|Build' && field('step').value === '';
      await choose(field('step'), 'Build');
      const s1 = posts('/deck/edit/slide/attr').pop();
      r.stepWritten = s1?.slide === 2 && s1?.set?.['data-step'] === 'Build' && s1?.quiet === true
        && sec(2).getAttribute('data-step') === 'Build' && sec(2).querySelector('.decklight-steps .steps-current')?.textContent === 'Build';
      await choose(field('step'), '');
      r.stepBackToTheFirst = posts('/deck/edit/slide/attr').pop()?.set?.['data-step'] === null && !sec(2).hasAttribute('data-step')
        && sec(2).querySelector('.decklight-steps .steps-current')?.textContent === 'Plan';
      sec(2).removeAttribute('data-steps');
      RT.redrawSteps();
      await settle();

      // a transition: on the slide at once, one quiet write, and "the deck's" takes it off
      await choose(field('transition'), 'flip');
      const t1 = posts('/deck/edit/slide/attr').pop();
      r.transitionWritten = t1?.slide === 2 && t1?.set?.['data-transition'] === 'flip' && t1?.quiet === true
        && sec(2).getAttribute('data-transition') === 'flip' && field('transition').value === 'flip';
      await choose(field('transition'), '');
      r.transitionBackToTheDecks = posts('/deck/edit/slide/attr').pop()?.set?.['data-transition'] === null && !sec(2).hasAttribute('data-transition');
      // refused: said, and the slide put back as it was
      await choose(field('transition'), 'scale');
      await choose(field('transition'), 'slide');
      r.refusalPutBack = sec(2).getAttribute('data-transition') === 'scale' && field('transition').value === 'scale' && /not saved: refused here/.test(toasts());

      // planned time, typed as m:ss and stored in seconds; nonsense is said and not sent
      await type(field('timing'), '1:30');
      const t2 = posts('/deck/edit/slide/attr').pop();
      r.timingWritten = t2?.set?.['data-timing'] === '90' && sec(2).getAttribute('data-timing') === '90' && field('timing').value === '1:30';
      const sent = posts('/deck/edit/slide/attr').length;
      await type(field('timing'), 'soon');
      r.badTimeNotSent = posts('/deck/edit/slide/attr').length === sent && /m:ss/.test(toasts()) && sec(2).getAttribute('data-timing') === '90';
      await type(field('timing'), '');
      r.emptyTimeRemoves = posts('/deck/edit/slide/attr').pop()?.set?.['data-timing'] === null && !sec(2).hasAttribute('data-timing');

      // a chapter: written for the reload that shows it (not quiet)
      await type(field('chapter'), 'Words');
      const t3 = posts('/deck/edit/slide/attr').pop();
      r.chapterWrittenForAReload = t3?.set?.['data-module'] === 'Words' && t3?.quiet !== true;
      // the field says what the slide says (no chapter until the reload), and leaving it writes nothing more
      const afterChapter = posts('/deck/edit/slide/attr').length;
      field('chapter').blur();
      await settle(); await settle();
      r.leavingTheFieldWritesNothing = posts('/deck/edit/slide/attr').length === afterChapter;

      // another page's edit lands on the slide here, and the tab follows
      window.__es.emit('slide-attrs', { edits: [{ slide: 2, set: { 'data-transition': 'fade' } }], from: 'another-page' });
      await settle();
      r.anotherPageFollowed = sec(2).getAttribute('data-transition') === 'fade' && field('transition')?.value === 'fade';

      // the keys typed in a field are the field's: the deck does not move
      field('chapter').focus();
      key(field('chapter'), 'ArrowRight');
      await settle();
      r.fieldKeepsItsKeys = deck.state.slide === 2;

      // Hidden is the Slide menu's write, and steps off the slide
      field('hidden').click();
      await settle(); await settle();
      const h = posts('/deck/edit/slide/hidden').pop();
      r.hiddenIsTheMenusWrite = h?.slide === 2 && h?.hidden === true && sec(2).hasAttribute('data-hidden');
      sec(2).removeAttribute('data-hidden');

      // a selection: the element's tabs, no Slide tab
      deck.goto(6, 0);
      await settle();
      sec(6).querySelector('.ins-grey').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle();
      r.goneWithASelection = !tabIds().includes('slide') && chosen() === 'info';
      press('Escape');
      await settle();
      r.backWithNothingSelected = tabIds() === 'info,slide,builds';
      press('Escape');
      await settle();
      try { localStorage.removeItem('decklight-panel-dock:' + location.pathname); } catch {}
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
