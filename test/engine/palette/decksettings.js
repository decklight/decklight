// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · decksettings
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.

// decksettings: the settings the file says (the defaults where it says nothing)
const DS_VALUES = { transition: 'fade', slideNumber: false, chapterLabel: false, controls: true, pinTitles: true, logo: null,
  'narration.slidePause': 1, 'narration.beatPause': 0.5, 'narration.sentencePause': 0.25 };
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'decksettings') {
      // PRESENTING_EDITING, Deck settings…: a card saved in the deck, from
      // the palette and the Slide menu; a save writes only what changed, in
      // one write that reloads; a deck whose configuration is code is shown
      // read-only with why; Settings… says it is this browser's
      const C = '.decklight-decksettings';
      const q = (s) => document.querySelector(`${C} ${s}`);
      const dd = (k) => q(`dd[data-key="${k}"]`);
      const posts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/config')).map((c) => c.body);
      const toasts = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent).join(' | ');
      const choose = async (el, label) => { const o = [...el.options].find((x) => x.textContent === label); el.value = o.value; el.dispatchEvent(new Event('change', { bubbles: true })); await settle(); };
      const type = async (el, text) => { el.focus(); el.value = text; el.dispatchEvent(new Event('input', { bubbles: true })); await settle(); };
      const saveBtn = () => q('.ds-save');
      await settle(); await settle();      // /deck/ping: editAvailable
      press('/');
      for (const ch of 'deck settings') press(ch);
      r.paletteRow = /Deck settings…/.test(document.querySelector('.decklight-palette .pal-row')?.textContent ?? '');
      press('Enter');
      await settle(); await settle();
      r.opens = !!document.querySelector(C) && q('.narr-head')?.textContent === 'Deck settings · saved in the deck';
      const dialog = q('[role="dialog"]');
      const options = [...dialog.querySelectorAll('button, input, select')].filter((n) => n.tabIndex >= 0 && !n.disabled && n.getClientRects().length);
      const tab = (from, reverse) => {
        from.focus();
        from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: reverse, bubbles: true, cancelable: true }));
        return document.activeElement;
      };
      r.deckSettingsIsModal = dialog.getAttribute('aria-modal') === 'true' && dialog.getAttribute('aria-label') === 'Deck settings' && dialog.contains(document.activeElement);
      r.deckSettingsWraps = tab(options.at(-1), false) === options[0] && tab(options[0], true) === options.at(-1);
      const selected = (k) => dd(k)?.querySelector('select')?.selectedOptions[0]?.textContent;
      r.readsTheFile = dd('title')?.querySelector('input')?.value === 'Talk' && selected('transition') === 'fade' && selected('slideNumber') === 'off'
        && dd('chapterLabel')?.querySelector('input').checked === false
        && dd('controls')?.querySelector('input').checked === true && selected('pinTitles') === 'at the same height'
        && dd('narration.beatPause')?.querySelector('input')?.value === '0.5';
      r.pointsAtSettings = /Settings…/.test(q('.ds-foot')?.textContent ?? '');

      // four changes, one write: slide numbers, chapter label, a logo chosen, the title
      await choose(dd('slideNumber').querySelector('select'), '4 / 12');
      dd('chapterLabel').querySelector('input').click();
      RT.deckSettings.setChooser(async () => new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'logo.svg', { type: 'image/svg+xml' }));
      dd('logo').querySelector('.ins-btn').click();
      await settle(); await settle();
      r.logoUploaded = CALLS.post.some((c) => c.u.includes('/deck/edit/asset') && c.body.file === 'logo.svg')
        && dd('logo').querySelector('input').value === 'assets/logo.svg';
      const titleField = dd('title').querySelector('input');
      await type(titleField, 'Quarterly review');
      titleField.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      titleField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }));
      titleField.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      await settle();
      r.compositionDoesNotSaveSettings = !!document.querySelector(C) && posts().length === 0;
      titleField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle(); await settle();
      const p1 = posts().pop();
      r.oneWriteOfWhatChanged = posts().length === 1 && JSON.stringify(p1?.set) === JSON.stringify({ slideNumber: 'n/N', chapterLabel: true, logo: { onLight: 'assets/logo.svg' } })
        && p1?.title === 'Quarterly review' && p1?.quiet !== true;
      r.closesAndSaysItReloads = !document.querySelector(C) && /reloads/.test(toasts());

      // the Slide menu's door; nothing changed is no write
      const opener = document.querySelector('.decklight-editbar .eb-slide');
      opener?.focus();
      opener?.click();
      await settle();
      [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => n.textContent === 'Deck settings…')?.click();
      await settle(); await settle();
      r.slideMenuOpensIt = !!document.querySelector(C);
      saveBtn().click();
      await settle();
      r.nothingChangedNoWrite = posts().length === 1 && !document.querySelector(C);
      r.focusReturnsToSlideButton = document.activeElement === opener;

      // a pause that is not a number is said, and nothing is sent
      press('/'); for (const ch of 'deck settings') press(ch); press('Enter');
      await settle(); await settle();
      await type(dd('narration.slidePause').querySelector('input'), 'soon');
      saveBtn().click();
      await settle();
      r.badPauseSaid = posts().length === 1 && /seconds/.test(toasts()) && !!document.querySelector(C);
      press('Escape');
      await settle();
      r.escCloses = !document.querySelector(C);

      // a deck whose configuration is code: read-only, why, nothing to save
      window.DS_READONLY = true;
      press('/'); for (const ch of 'deck settings') press(ch); press('Enter');
      await settle(); await settle();
      r.readOnlySaysWhy = /^Read-only: its Decklight\.init/.test(q('.ds-why')?.textContent ?? '')
        && [...document.querySelectorAll(`${C} input, ${C} select, ${C} button`)].every((n) => n.disabled) && !saveBtn();
      press('Escape');
      await settle();

      // Settings… is this browser's
      press('/'); for (const ch of 'settings') press(ch);
      r.settingsStillFirst = /^(?:Preferences: )?Settings…/.test(document.querySelector('.decklight-palette .pal-row')?.textContent ?? '');
      press('Enter');
      await settle();
      r.settingsSaysThisBrowser = document.querySelector('.decklight-settings .narr-head')?.textContent === 'Settings · this browser';
      press('Escape');
      await settle();
      press('i');
      await settle();
      const inspector = document.querySelector('.decklight-inspector');
      const slide = document.querySelector('.decklight-stage > section.active');
      opener.focus();
      press('F6');
      r.focusMovesBetweenRegions = inspector?.getAttribute('role') === 'complementary' && document.activeElement === inspector;
      press('F6');
      r.focusMovesBetweenRegions &&= document.activeElement === slide;
      press('Escape');
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
