// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · themes · dslook
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before the runtime loads: what the page's <head> carries for this deck
  head() {
    // The two shapes an added theme reaches a page in. A theme the deck MARKS
    // is linked by the server — inert, under its marketplace — and an older
    // `theme add` pasted a block into the deck, which still has to work. The
    // deck is put in LINK mode alongside them because that is the combination
    // that could go wrong — a deck whose themes come from a <link> must not
    // lose them the moment it gains an added one.
    // The exports are told the theme on screen (#547), so they run on a deck
    // that HAS one — linked, the way a data-only deck is served.
    if (HARNESS_MODE === 'exportvideo' || HARNESS_MODE === 'exportpptx' || HARNESS_MODE === 'exportmodule' || HARNESS_MODE === 'restore' || HARNESS_MODE === 'dslook'
        || HARNESS_MODE === 'historydetails' || HARNESS_MODE === 'decktheme') {
      document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" href="../themes/aurora.css">');
    }
  },
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    // Fonts (SPEC FONTS): the deck references a font package — its faces and
    // meta as a server links them — and a design system recommends a stack and
    // that font. A 0.9.0 pick was an index; fontslegacy stores one.
    // a deck that uses a design system recommending the shipped paper theme
    // and the humanist stack — and wears neither
    if (HARNESS_MODE === 'dslook') {
      try { localStorage.removeItem('decklight-font:' + location.pathname); localStorage.removeItem('decklight-theme:' + location.pathname); sessionStorage.clear(); } catch {}
      document.head.insertAdjacentHTML('beforeend', `<script type="application/json" data-design-system-meta="acme">${JSON.stringify({ name: 'acme', title: 'Acme', templates: [], palette: [], recommendedThemes: ['paper'], recommendedFonts: ['humanist'] })}<\/script>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'dslook') {
      // Adding a design system brings its recommended theme and font; its
      // LOOK is offered — previewed live, ⏎ applies, Esc keeps (#642).
      const fromPalette = async (label) => {
        press('/');
        for (const ch of label.toLowerCase().slice(0, 12)) press(ch);
        [...document.querySelectorAll('.decklight-palette .pal-row')].find((n) => palName(n).startsWith(label))?.click();
        await settle();
      };
      const body = () => getComputedStyle(document.querySelector('.decklight')).getPropertyValue('--font-body');
      await settle();   // the ping: authoring
      await fromPalette('Design systems');
      await settle();
      press(' ', { shiftKey: true });   // ⇧ Space: the design system alone
      await settle(); await settle();
      const sent = CALLS.post.find((c) => c.u.includes('/deck/edit/design-system/mark'))?.body;
      r.shiftIsAlone = sent?.ref === 'acme@acme-mkt' && sent?.recommended === false;
      r.toastSaysWhatCame = [...document.querySelectorAll('.decklight-toast')].some((n) => /now uses acme@acme-mkt — with theme paper/.test(n.textContent));
      r.offerKeptForTheReload = /"theme":"paper"/.test(sessionStorage.getItem('decklight-look-offer:' + location.pathname) ?? '');
      const themeBefore = Decklight.instance?.currentTheme?.() ?? document.querySelector('.decklight').dataset.theme;
      const fontBefore = body();
      await fromPalette('Use slide template');
      const hint = document.querySelector('.decklight-ds-templates .dsl-look');
      r.layoutPickerHints = /Not in Acme's look — apply\?/.test(hint?.textContent ?? '') && /theme paper · font humanist/.test(hint?.textContent ?? '');
      hint?.click();
      await settle();
      const dialog = () => document.querySelector('.decklight-look-offer');
      r.dialogAsks = /apply Acme's look\?/i.test(dialog()?.textContent ?? '') && /⏎ Apply · Esc Keep current/.test(dialog()?.textContent ?? '');
      // the theme and the font, on screen — not yet the viewer's pick
      r.previewsLive = /Seravek/.test(body()) && [...document.querySelectorAll('link[rel="stylesheet"]')].some((n) => /themes\/paper\.css/.test(n.href))
        && !localStorage.getItem('decklight-theme:' + location.pathname);
      press('Escape');
      await settle(); await settle();   // the theme link swapped back: let its stylesheet arrive
      r.escDialogGone = !dialog();
      r.escFontBack = body() === fontBefore;
      r.escThemeBack = [...document.querySelectorAll('link[rel="stylesheet"]')].some((n) => /themes\/aurora\.css/.test(n.href));
      r.escNoApply = !CALLS.post.some((c) => c.u.includes('/deck/edit/design-system/apply'));
      r.escKeeps = r.escDialogGone && r.escFontBack && r.escThemeBack && r.escNoApply;
      await fromPalette('Use slide template');
      document.querySelector('.decklight-ds-templates .dsl-look')?.click();
      await settle();
      press('Enter');
      await settle(); await settle();
      r.enterApplies = !dialog() && CALLS.post.some((c) => c.u.includes('/deck/edit/design-system/apply') && c.body.ref === 'acme')
        && localStorage.getItem('decklight-font:' + location.pathname) === 'humanist' && /Seravek/.test(body());
      r.PASS = r.shiftIsAlone && r.toastSaysWhatCame && r.offerKeptForTheReload && r.layoutPickerHints && r.dialogAsks
        && r.previewsLive && r.escKeeps && r.enterApplies;
    }
    return true;
  },
});
