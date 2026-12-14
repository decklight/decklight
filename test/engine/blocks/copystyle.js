// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · copystyle
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    if (HARNESS_MODE === 'colors' || HARNESS_MODE === 'dscolors' || HARNESS_MODE === 'inspectpick' || HARNESS_MODE === 'copystyle') {
      const tokens = { '--accent': '#5ee6c0', '--accent-contrast': '#04261c', '--link': '#8ecbff', '--fg': '#eef0ff', '--bg': '#0d1b3d',
        '--d-text': '#f2ece4', '--d-fill-1': '#141c33', '--d-fill-2': '#1a2a44', '--d-fill-3': '#223355',
        // two of the three font roles: the Type side offers what the theme defines
        '--font-heading': 'Georgia, serif', '--font-body': 'system-ui, sans-serif' };
      for (const [k, v] of Object.entries(tokens)) document.querySelector('.decklight').style.setProperty(k, v);
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Colours</h2>
        <svg viewBox="0 0 800 200" width="800" aria-label="one labelled box">
          <line class="cp-line" x1="0" y1="10" x2="100" y2="10" stroke="#888"/>
          <g class="cp-group-a"><rect class="cp-box" x="40" y="40" width="220" height="120" style="fill: var(--d-fill-1); stroke: #fff"/><text class="cp-text" x="150" y="108" style="fill: var(--d-text)">Producer</text></g>
        </svg>
        <blockquote class="cp-quote">A quoted <strong>block</strong> of text.</blockquote>
      </section>`);
      // copystyle: shapes to paste onto, one of them in a concept
      if (HARNESS_MODE === 'copystyle') {
        document.querySelector('.cp-group-a').insertAdjacentHTML('afterend', `
          <g class="cs-a"><rect class="cs-plain" x="300" y="40" width="120" height="60"/><text class="cs-plain-text" x="360" y="75" style="font-weight: 400">Plain</text></g>
          <g class="cs-b"><rect class="cs-agent" data-concept="agent" x="440" y="40" width="120" height="60"/><text x="500" y="75">Agent</text></g>
          <g class="cs-c"><rect class="cs-plain2" x="580" y="40" width="120" height="60"/><text x="640" y="75">Other</text></g>`);
        document.querySelector('.cp-text').style.setProperty('font-weight', '700');
      }
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'copystyle') {
      // Copy style / Paste style (style-clip.js, PRESENTING): the menu's
      // rows and ⌥⌘C / ⌥⌘V on a selection. A paste is the Colors and Type
      // tabs' own write, in place, one POST: tokens copied by reference, a
      // concept pasted as the concept (and a plain style taking a shape out
      // of one), a diagram box onto a CSS box by role, and a refusal put back.
      const rightClick = (el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
      const rows = () => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')];
      const row = (label) => rows().find((x) => x.firstChild?.textContent === label);
      const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const chord = (c) => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: c === 'KeyC' ? 'ç' : '√', code: c, metaKey: true, altKey: true, bubbles: true, cancelable: true }));
      const styles = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/style'));
      const last = () => styles().at(-1)?.body;
      const edit = (b, prop, tag) => b?.edits?.find((e) => e.prop === prop && (!tag || e.tag === tag));
      const toastSays = (re) => [...document.querySelectorAll('.decklight-toast')].some((n) => re.test(n.textContent));
      try { localStorage.removeItem('decklight-style-clip'); } catch { /* ignore */ }
      await settle();
      deck.goto(5);
      await settle();
      const box = document.querySelector('.cp-box'), plain = document.querySelector('.cs-plain');
      const agent = document.querySelector('.cs-agent'), plain2 = document.querySelector('.cs-plain2');
      const quote = document.querySelector('.cp-quote');

      rightClick(box);
      // the chord as this machine spells it: ⌥⌘C on a Mac, Ctrl+Alt+C elsewhere (headless may say either)
      r.menuCopies = !!row('Copy style') && /^(⌥⌘C|Ctrl\+Alt\+C)$/.test(row('Copy style').querySelector('.cm-key')?.textContent ?? '');
      r.noPasteYet = row('Paste style')?.classList.contains('cm-disabled') === true;
      row('Copy style')?.click();
      r.copiedSaid = toastSays(/^style copied: box · fill 1 · (⌥⌘V|Ctrl\+Alt\+V) pastes/);
      r.copyWritesNothing = styles().length === 0;
      r.remembered = /var\(--d-fill-1\)/.test(localStorage.getItem('decklight-style-clip') ?? '');

      rightClick(plain);
      r.menuPastes = !!row('Paste style') && !row('Paste style').classList.contains('cm-disabled');
      row('Paste style')?.click();
      await settle();
      let b = last();
      r.onePost = styles().length === 1 && b?.quiet === true && typeof b?.from === 'string' && b?.slide === 5;
      r.fillByReference = edit(b, 'fill', 'rect')?.value === 'var(--d-fill-1)' && plain.style.fill === 'var(--d-fill-1)';
      r.strokeToo = edit(b, 'stroke', 'rect')?.value === '#ffffff';   // the markup's #fff, as the browser hands it back
      r.labelInkAndWeight = edit(b, 'fill', 'text')?.value === 'var(--d-text)' && edit(b, 'font-weight', 'text')?.value === '700';
      r.pathIsTheFiles = JSON.stringify(edit(b, 'fill', 'rect')?.path) === '[2,0]';   // the line, the box's group, then this one
      r.noConcept = b?.concept === null;
      r.pastedSaid = toastSays(/style pasted · (⌘Z|Ctrl\+Z) takes it back/);
      // the same paste again: nothing to write
      rightClick(plain);
      row('Paste style')?.click();
      await settle();
      r.samePasteWritesNothing = styles().length === 1 && toastSays(/already that style/);

      // the chords, on a selection: a concept shape's style is its concept
      click(agent);
      chord('KeyC');
      r.chordCopies = toastSays(/style copied: box · “agent”/);
      click(plain2);
      chord('KeyV');
      await settle();
      b = last();
      r.conceptPasted = b?.concept?.value === 'agent' && b?.concept?.tag === 'rect' && !edit(b, 'fill', 'rect')
        && plain2.getAttribute('data-concept') === 'agent';
      r.conceptRepainted = !!plain2.style.fill;
      // a plain style onto the concept shape takes it out of its concept, in the same write
      click(box);
      chord('KeyC');
      click(agent);
      chord('KeyV');
      await settle();
      b = last();
      r.detachesInSameWrite = b?.concept?.value === null && edit(b, 'fill', 'rect')?.value === 'var(--d-fill-1)'
        && !agent.hasAttribute('data-concept');
      // by role onto a CSS box: fill → background, stroke → border, ink → color
      click(quote);
      chord('KeyV');
      await settle();
      b = last();
      r.ontoACssBox = edit(b, 'background-color')?.value === 'var(--d-fill-1)' && edit(b, 'border-color')?.value === '#ffffff'
        && edit(b, 'color')?.value === 'var(--d-text)' && edit(b, 'font-weight')?.value === '700' && !edit(b, 'font-size');
      // a refused paste puts the slide back
      const before = plain2.getAttribute('style');
      FAIL_NEXT_STYLE = true;
      click(box); chord('KeyC');
      click(plain2); chord('KeyV');
      await settle(); await settle();
      r.refusalPutsBack = plain2.getAttribute('data-concept') === 'agent' && plain2.getAttribute('style') === before && toastSays(/style not pasted/);
      // nothing selected: told how
      document.querySelector('.decklight-stage > section.active h2')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      press('Escape');
      chord('KeyV');
      r.noSelectionSaysHow = toastSays(/select a shape first/);
      // the palette names both, on a selection
      click(box);
      press('/');
      const pal = [...document.querySelectorAll('.decklight-palette .pal-row')].map((x) => x.textContent);
      r.paletteRows = pal.some((t) => /Copy style/.test(t)) && pal.some((t) => /Paste style/.test(t));
      escapeUntilClosed('.decklight-palette');
      try { localStorage.removeItem('decklight-style-clip'); } catch { /* ignore */ }
      r.PASS = r.menuCopies && r.noPasteYet && r.copiedSaid && r.copyWritesNothing && r.remembered && r.menuPastes && r.onePost
        && r.fillByReference && r.strokeToo && r.labelInkAndWeight && r.pathIsTheFiles && r.noConcept && r.pastedSaid && r.samePasteWritesNothing
        && r.chordCopies && r.conceptPasted && r.conceptRepainted && r.detachesInSameWrite && r.ontoACssBox && r.refusalPutsBack
        && r.noSelectionSaysHow && r.paletteRows;
    }
    return true;
  },
});
