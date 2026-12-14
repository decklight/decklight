// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · codeoptions
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.

const CO_FILE = '<pre data-lines="1|2"><code class="language-js">\nconst a = 1;\nconst b = 2;\ngo(a, b);\n</code></pre>';
engineMode({
  // before init, once storage is primed
  setup() {
    // a code block to set up from the Options tab (codeoptions), slide 5
    if (HARNESS_MODE === 'codeoptions') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Code</h2>\n${CO_FILE}</section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'codeoptions') {
      const I = '.decklight-inspector';
      const q = (s) => document.querySelector(`${I} ${s}`);
      const posts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/options'));
      const pre = () => document.querySelector('.decklight-stage section.active pre');
      const pause = async () => { for (let i = 0; i < 20; i++) await settle(); };
      const type = (input, v) => { input.focus(); input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); };
      await settle();
      deck.goto(5);
      await settle();
      pre().querySelector('.code-line').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle();
      press('i');
      await settle();
      const tabs = [...document.querySelectorAll(`${I} .ins-tab`)].map((b) => b.dataset.tab);
      r.optionsTabShown = tabs.includes('options') && tabs.indexOf('options') > tabs.indexOf('type');
      q('.ins-tab[data-tab="options"]').click();
      await until(() => q('dd[data-key="language"] select'));
      r.readFromTheFile = CALLS.get.some((u) => u.includes('/deck/edit/element/source?slide=5&index=1'));
      const lang = q('dd[data-key="language"] select');
      r.fieldsSayWhatTheFileHas = lang.value === 'javascript' && !q('dd[data-key="numbers"] input').checked
        && [...document.querySelectorAll(`${I} .ins-step-lines`)].map((i) => i.value).join('|') === '1|2';
      // a burst: language, line numbers, a step: on the slide at once, written once
      lang.value = 'python'; lang.dispatchEvent(new Event('change', { bubbles: true }));
      const nums = q('dd[data-key="numbers"] input');
      nums.checked = true; nums.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      r.shownAtOnce = pre().classList.contains('line-numbers') && !!pre().querySelector('code.language-python .code-line')
        && pre().querySelectorAll('.code-line').length === 3;
      r.notWrittenYet = posts().length === 0;
      await pause();
      const first = posts()[0]?.body;
      r.oneBurstOneWrite = posts().length === 1 && first.slide === 5 && first.index === 1 && first.tag === 'pre' && first.quiet === true
        && first.set.language === 'python' && first.set['data-lines-numbers'] === true && !('data-lines' in first.set);
      // a line past the end: said in its row, kept off the slide and the file
      const step2 = () => document.querySelectorAll(`${I} .ins-step-lines`)[1];
      type(step2(), '9');
      await settle();
      r.pastTheEndSaid = step2().classList.contains('ins-invalid') && /3 lines: 9 is past its end/.test(q('.ins-step-why:not([hidden])')?.textContent ?? '')
        && pre().getAttribute('data-lines') === '1|2';
      await pause();
      r.pastTheEndNotWritten = posts().length === 1;
      // fixed, then a click on line 3 goes into that step
      type(step2(), '2');
      pre().querySelectorAll('.code-line')[2].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle();
      r.clickFillsTheStep = step2() && step2().value === '2-3' && pre().getAttribute('data-lines') === '1|2-3';
      // + a step, and ✕ takes one off
      q('.ins-step-add').click();
      await settle();
      r.aStepAdded = document.querySelectorAll(`${I} .ins-step`).length === 3 && pre().getAttribute('data-lines') === '1|2-3|all';
      document.querySelectorAll(`${I} .ins-step-drop`)[0].click();
      await pause();
      const last = posts().at(-1)?.body;
      r.stepsWritten = last?.set['data-lines'] === '2-3|all' && pre().getAttribute('data-lines') === '2-3|all';
      // its steps are the build's: two clicks light the lines
      deck.goto(5, 1); await settle();
      r.stepsLightLines = pre().querySelectorAll('.line-hl').length === 2;
      deck.goto(5, 0); await settle();
      // the walk ends lit (#1186): on the slide at once, written, no step added
      const steps = deck._records?.[4]?.groups.length;
      const endLit = q('dd[data-key="endLit"] input');
      r.endLitOffFromTheFile = !!endLit && !endLit.checked;
      endLit.checked = true; endLit.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      r.endLitShown = pre().getAttribute('data-lines-end') === 'all' && deck._records?.[4]?.groups.length === steps;
      await pause();
      r.endLitWritten = posts().at(-1)?.body.set['data-lines-end'] === 'all';
      // Fit (#1185): off, shrink to fit, fill; each shown at once and written
      const fit = q('dd[data-key="fit"] select');
      r.fitOffersThree = !!fit && [...fit.options].map((o) => o.value).join(',') === 'off,shrink,fill' && fit.value === 'off';
      fit.value = 'fill'; fit.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      r.fillShown = pre().getAttribute('data-fit') === 'fill';
      await pause();
      r.fillWritten = posts().at(-1)?.body.set['data-fit'] === 'fill';
      fit.value = 'shrink'; fit.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      r.shrinkShown = pre().getAttribute('data-fit') === '';
      await pause();
      r.shrinkWritten = posts().at(-1)?.body.set['data-fit'] === true;
      fit.value = 'off'; fit.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      r.offShown = !pre().hasAttribute('data-fit') && !pre().hasAttribute('data-fit-scale');
      await pause();
      r.offWritten = posts().at(-1)?.body.set['data-fit'] === null;
      // a step's callout (#1182): a label field a step, on the slide at once,
      // written to data-callouts in place, a bar escaped, no step added
      const labels = [...document.querySelectorAll(`${I} .ins-step-label`)];
      r.aLabelFieldAStep = labels.length === document.querySelectorAll(`${I} .ins-step`).length && labels.every((l) => l.value === '');
      type(labels[0], 'The pair | of lines');
      await settle();
      r.calloutShown = pre().getAttribute('data-callouts') === 'The pair \\| of lines'
        && pre().querySelector('.code-callout .code-callout-label')?.textContent === 'The pair | of lines'
        && deck._records?.[4]?.groups.length === steps;
      await pause();
      r.calloutWritten = posts().at(-1)?.body.set['data-callouts'] === 'The pair \\| of lines';
      const keep = q('dd[data-key="keep"] input');
      keep.checked = true; keep.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      r.keepShown = pre().hasAttribute('data-callouts-keep');
      await pause();
      r.keepWritten = posts().at(-1)?.body.set['data-callouts-keep'] === true;
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
