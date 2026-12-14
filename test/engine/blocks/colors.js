// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · colors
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
    if (mode === 'colors') {
      // PRESENTING, the inspector's Colors and Type tabs: the menu's Colors…
      // and Type… open the inspector on them, on the node the right-click
      // landed on. What is pinned: the palette is the theme's, by name and
      // BY REFERENCE; a custom colour is a separate tab with RGB and HSB;
      // every pick previews AND is saved at once, in place (quiet, with the
      // page's id), one POST a pick; the path is the FILE's, not the DOM's;
      // a refused save puts the slide back; Type sets size, weight, a font
      // role, italic and alignment.
      const C = '.decklight-inspector';
      const q = (s) => document.querySelector(`${C} ${s}`);
      const rightClick = (el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
      const openOn = (el, row = 'Colors…') => {
        rightClick(el);
        [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((x) => x.textContent === row)?.click();
      };
      const type = (input, v) => { input.value = v; input.dispatchEvent(new Event('change', { bubbles: true })); };
      const styles = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/style'));
      const last = () => styles().at(-1)?.body;
      await settle();
      deck.goto(5);
      await settle();
      const box = document.querySelector('.cp-box'); const label = document.querySelector('.cp-text');
      // what builds.js does to a drawn stroke: nodes of the engine's, before
      // the group, that the file has never heard of (a head, a dashed stroke's mask)
      const head = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      head.setAttribute('class', 'draw-head');
      document.querySelector('.cp-line').after(head);
      const mask = document.createElementNS('http://www.w3.org/2000/svg', 'mask');
      mask.setAttribute('class', 'draw-mask');
      head.after(mask);

      openOn(box);
      r.opensTheInspector = !!q('.ins-tabs') && q('.ins-tab[aria-selected="true"]')?.dataset.tab === 'colors' && !document.querySelector('.decklight-ctxmenu');
      r.onTheShape = q('.ins-crumb.ins-on')?.textContent === 'rect.cp-box' && document.querySelector('.dl-frame') !== null;
      r.themeTabFirst = q('.cp-tabs [aria-selected="true"]')?.dataset.id === 'theme' && !q('.cp-range');
      const labels = [...document.querySelectorAll(`${C} .cp-swatch`)].map((b) => b.getAttribute('aria-label'));
      r.primaryAndSecondaryNamed = labels[0] === 'Primary (--accent)' && labels[1] === 'Secondary (--link)';
      r.fillsNumbered = labels.includes('Fill 1 (--d-fill-1)') && labels.includes('Fill 3 (--d-fill-3)');
      r.undefinedTokensLeftOut = !labels.some((l) => l.includes('--muted'));   // this page never defined it
      r.currentMarked = q('.cp-swatch[aria-pressed="true"]')?.dataset.token === '--d-fill-1';
      r.noApplyButton = !q('.cp-apply') && /saved as you pick/.test(q('.cp-foot')?.textContent ?? '');

      // a theme pick is the TOKEN, shown at once and saved at once, in place
      q('.cp-swatch[data-token="--accent"]').click();
      await settle();
      r.pickShowsAndSaves = box.style.fill === 'var(--accent)' && box.style.stroke !== '' && styles().length === 1
        && last().slide === 5 && last().index === 1 && last().quiet === true && typeof last().from === 'string'
        && last().edits.length === 1 && last().edits[0].prop === 'fill' && last().edits[0].value === 'var(--accent)' && last().edits[0].tag === 'rect';
      // the engine's .draw-head sits before the group in the DOM: the path is still the file's [1, 0]
      r.pathIsTheFiles = JSON.stringify(last().edits[0].path) === '[1,0]';
      r.stillOpenAndSelected = !!q('.ins-tabs') && document.querySelector('.dl-frame') !== null;
      // the pick survives the nesting pass (svg.js applyNesting), which paints a shape from the fill
      // it was authored with: a drag, an added shape or a concept runs it again over the whole diagram
      deck.refreshSlide(box.closest('section'), { paint: box.closest('svg').parentElement, scan: false, relayout: false });
      r.pickSurvivesARepaint = box.style.fill === 'var(--accent)' && box.dataset.nestFill === 'var(--accent)';
      // the keys a control acts on stay in the editor; Z and the arrows go on to the deck
      const heard = [];
      const ear = (e) => heard.push(e.key);
      document.addEventListener('keydown', ear);
      for (const k of ['z', 'ArrowRight', ' ']) q('.cp-swatch').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      document.removeEventListener('keydown', ear);
      r.zReachesTheDeck = heard.includes('z') && heard.includes('ArrowRight') && !heard.includes(' ');
      deck.goto(5); await settle();

      // the text, from the Custom tab: a typed value is one save
      q('.cp-side [data-id="text"]').click();
      q('.cp-tabs [data-id="custom"]').click();
      r.customHasRgb = ['r', 'g', 'b'].every((k) => q(`.cp-num[data-chan="${k}"]`));
      r.customStartsFromTheTarget = q('.cp-hex').value === '#f2ece4';
      q('.cp-model [data-id="hsb"]').click();
      r.customHasHsb = ['h', 's', 'v'].every((k) => q(`.cp-num[data-chan="${k}"]`)) && !q('.cp-num[data-chan="r"]');
      type(q('.cp-hex'), 'ffb319');   // pasted without its #
      await settle();
      r.hexSaved = getComputedStyle(label).fill === 'rgb(255, 179, 25)' && last().edits[0].tag === 'text'
        && last().edits[0].value === '#ffb319' && JSON.stringify(last().edits[0].path) === '[1,1]';

      // a save the server refuses puts the slide back to what was last saved
      FAIL_NEXT_STYLE = true;
      q('.cp-tabs [data-id="theme"]').click();
      q('.cp-swatch[data-token="--d-fill-2"]').click();
      await settle(); await settle();
      r.refusedGoesBack = getComputedStyle(label).fill === 'rgb(255, 179, 25)';

      // the Stroke side (#717): a token, and a width that previews as it moves and saves on release
      q('.cp-side [data-id="stroke"]').click();
      r.widthRowOnStroke = !!q('.cp-width');
      q('.cp-swatch[data-token="--accent"]').click();
      await settle();
      r.strokeSaved = box.style.stroke === 'var(--accent)' && last().edits[0].prop === 'stroke';
      const range = q('.cp-range.cp-width');
      range.value = '4'; range.dispatchEvent(new Event('input', { bubbles: true }));
      r.widthPreviewsWithoutSaving = box.style.strokeWidth === '4' && last().edits[0].prop === 'stroke';
      range.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      r.widthSavedOnRelease = last().edits.length === 1 && last().edits[0].prop === 'stroke-width' && last().edits[0].value === '4';
      q('.cp-reset').click();
      await settle();
      r.resetSavesNull = last().edits.length === 2 && last().edits.every((e) => e.value === null) && !box.style.stroke;

      // the Type tab: on the label the shape carries
      q('.ins-tab[data-tab="type"]').click();
      r.typeTab = [...document.querySelectorAll(`${C} .cp-typerow .cp-chan-name`)].map((n) => n.textContent).join('|') === 'Size|Weight|Font|Align';
      type(q('.cp-num.cp-size'), '40');
      await settle();
      r.sizeSaved = label.style.fontSize === '40px' && last().edits[0].prop === 'font-size' && last().edits[0].value === '40px' && last().edits[0].tag === 'text';
      q('.cp-weight [data-id="700"]').click();
      q('.cp-family [data-id="heading"]').click();
      q('.cp-align [data-id="middle"]').click();
      q('.cp-italic').click();
      await settle();
      const typeSaves = styles().slice(-4).map((c) => `${c.body.edits[0].prop}=${c.body.edits[0].value}`);
      r.typeSavesEachPick = label.style.fontWeight === '700' && label.style.fontFamily === 'var(--font-heading)' && label.style.textAnchor === 'middle'
        && label.style.fontStyle === 'italic' && typeSaves.join(' ') === 'font-weight=700 font-family=var(--font-heading) text-anchor=middle font-style=italic';
      r.onlyTheThemesRoles = q('.cp-family [data-id="mono"]').disabled && !q('.cp-family [data-id="body"]').disabled;
      q('.ins-tab[data-tab="colors"]').click();
      r.colorsComesBackToItsSide = q('.cp-side [aria-selected="true"]')?.dataset.id === 'stroke';
      press('Escape');
      r.escLetsGo = !document.querySelector('.dl-frame') && q('.ins-tab[data-tab="colors"]') === null;
      press('Escape');

      // Type… on an HTML block, from the inline run inside it: text-align, on the block
      openOn(document.querySelector('.cp-quote strong'), 'Type…');
      r.typeOpensOnType = q('.ins-tab[aria-selected="true"]')?.dataset.tab === 'type';
      r.blockAlignsByTextAlign = [...document.querySelectorAll(`${C} .cp-align .cp-seg-btn`)].map((b) => b.textContent).join('|') === 'Left|Center|Right';
      q('.cp-align [data-id="center"]').click();
      await settle();
      r.blockSaved = last().index === 2 && last().edits[0].tag === 'blockquote' && last().edits[0].prop === 'text-align' && JSON.stringify(last().edits[0].path) === '[]';
      press('Escape'); press('Escape');

      r.PASS = r.opensTheInspector && r.onTheShape && r.themeTabFirst && r.primaryAndSecondaryNamed && r.fillsNumbered
        && r.undefinedTokensLeftOut && r.currentMarked && r.noApplyButton && r.pickShowsAndSaves && r.pickSurvivesARepaint && r.pathIsTheFiles
        && r.stillOpenAndSelected && r.zReachesTheDeck && r.customHasRgb && r.customStartsFromTheTarget && r.customHasHsb && r.hexSaved
        && r.refusedGoesBack && r.widthRowOnStroke && r.strokeSaved && r.widthPreviewsWithoutSaving && r.widthSavedOnRelease
        && r.resetSavesNull && r.typeTab && r.sizeSaved && r.typeSavesEachPick && r.onlyTheThemesRoles
        && r.colorsComesBackToItsSide && r.escLetsGo && r.typeOpensOnType && r.blockAlignsByTextAlign && r.blockSaved;
    }
    return true;
  },
});
