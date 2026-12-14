// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · dscolors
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
    // …and a design system's palette after the theme's (SPEC DESIGN_SYSTEMS):
    // its meta as a server injects it, and its tokens, one of them undefined
    if (HARNESS_MODE === 'dscolors') {
      document.head.insertAdjacentHTML('beforeend', `<script type="application/json" data-design-system-meta="acme">${JSON.stringify({
        name: 'acme', version: '1.2.0', title: 'Acme', layouts: [], palette: [
          { group: 'Brand', label: 'Acme blue', token: '--acme-blue' },
          { group: 'Brand', label: 'Acme coral', token: '--acme-coral' },
          { group: 'Surfaces', label: 'Deep ink', token: '--acme-ink' },
          { group: 'Surfaces', label: 'Undefined here', token: '--acme-gone' },
        ] })}<\/script>`);
      const root = document.querySelector('.decklight');
      root.style.setProperty('--acme-blue', '#0056f9');
      root.style.setProperty('--acme-coral', '#ff6f61');
      root.style.setProperty('--acme-ink', '#14213d');
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'dscolors') {
      // A design system's palette on the Colors tab's Theme palette (SPEC DESIGN_SYSTEMS):
      // after the theme's groups, under its own names; a pick writes the
      // token WITH its hex now as the fallback; re-opened, the swatch is
      // marked by the token, even when the fallback has gone stale.
      const C = '.decklight-inspector';
      const q = (s) => document.querySelector(`${C} ${s}`);
      const openOn = (el) => {
        el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
        [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((x) => x.textContent === 'Colors…')?.click();
      };
      await settle();
      deck.goto(5);
      await settle();
      const box = document.querySelector('.cp-box');
      openOn(box);
      const groups = [...document.querySelectorAll(`${C} .cp-group`)].map((g) => g.textContent);
      r.groupsAfterTheTheme = JSON.stringify(groups.slice(-2)) === JSON.stringify(['Acme · Brand', 'Acme · Surfaces'])
        && groups.indexOf('Theme') === 0;
      const labels = [...document.querySelectorAll(`${C} .cp-swatch`)].map((b) => b.getAttribute('aria-label'));
      r.itsOwnNames = labels.includes('Acme blue (--acme-blue)') && labels.includes('Deep ink (--acme-ink)');
      r.undefinedLeftOut = !labels.some((l) => l.includes('--acme-gone'));
      q('.cp-swatch[data-token="--acme-blue"]').click();
      r.previews = box.style.fill === 'var(--acme-blue, #0056f9)' && getComputedStyle(box).fill === 'rgb(0, 86, 249)';
      await settle();
      const post = CALLS.post.find((c) => c.u.includes('/deck/edit/element/style'));
      r.writesTheFallback = post?.body.edits[0]?.value === 'var(--acme-blue, #0056f9)';
      // the file now says so, with a fallback gone stale since: still marked, by the token
      box.style.fill = 'var(--acme-blue, #123456)';
      openOn(box);
      r.markedByTheToken = q('.cp-swatch[aria-pressed="true"]')?.dataset.token === '--acme-blue';
      q('.cp-tabs [data-id="custom"]').click();
      r.customOpensOnWhatShows = q('.cp-hex').value === '#0056f9';
      press('Escape');
      // a theme pick is still the plain token
      openOn(box);
      q('.cp-swatch[data-token="--accent"]').click();
      await settle();
      r.themePickPlain = CALLS.post.filter((c) => c.u.includes('/deck/edit/element/style'))[1]?.body.edits[0]?.value === 'var(--accent)';
      r.PASS = r.groupsAfterTheTheme && r.itsOwnNames && r.undefinedLeftOut && r.previews && r.writesTheFallback
        && r.markedByTheToken && r.customOpensOnWhatShows && r.themePickPlain;
    }
    return true;
  },
});
