// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The layout picker's variants (PRESENTING_EDITING).
// The bar's Layout button. Every cell, and every preview on the stage, is a
// VARIANT of the slide: its own elements, cloned from the live slide (so a
// chart is drawn, code is lit), out of any template, then given a built-in
// layout or put into a template the way the server would put it there.

import { rescopeSvgIds, applyNesting } from './svg.js';
import { setupSlideTemplates, pageDesignSystems, fileIndexOf, authoredIndex } from './design-system.js';
import { setupPinnedTitles, setupSplit, checkOverflow } from './slide-layout.js';

/**
 * @param {object} o
 * @param {*} o.config the deck's config: its pin and its design systems
 * @param {() => *} o.deck the instance, for the live slides
 */
export function createLayoutVariants({ config, deck }) {
  const LP_SKIP_ATTR = /^data-(template|ds-|overflow|split-conflict|pinned|bled$|layout$)/;
  /** The slide as a plain slide: `{ section, kids: [[clone, fileIndex]] }`, nothing attached. */
  function plainVariant(sec) {
    const out = document.createElement('section');
    for (const a of sec.attributes) if (!LP_SKIP_ATTR.test(a.name)) out.setAttribute(a.name, a.value);
    out.classList.remove('active', 'pin-measure', 'past', 'future', 'dl-layout-previewed');
    for (const p of ['--pin-y', '--pin-sub-y', '--pin-space']) out.style.removeProperty(p);
    const kids = [];
    // what the engine put in front of the content: a background, the hero logo
    for (const el of sec.querySelectorAll(':scope > .slide-bg, :scope > .decklight-hero-logo')) out.appendChild(el.cloneNode(true));
    const authored = sec.hasAttribute('data-ds-expanded')
      ? [...sec.querySelectorAll('*')].filter((el) => fileIndexOf(el) !== undefined).map((el) => [el, fileIndexOf(el)])
      : [...sec.children].filter((el) => !el.matches('.slide-bg, .decklight-hero-logo, .decklight-steps')).map((el) => [el, authoredIndex(sec, el)]);
    authored.sort((a, b) => a[1] - b[1]);
    for (const [el, i] of authored) {
      if (el.matches('aside, script, style')) continue;
      const c = el.cloneNode(true);
      c.classList.remove('pin-title', 'pin-subtitle', 'split-columns', 'split-footer', 'dl-selected', 'dl-hover', 'dl-also');
      out.appendChild(c);
      kids.push([c, i]);
    }
    // a picture, not a form: cloned radios would uncheck the live slide's
    out.querySelectorAll('input, button, select, textarea').forEach((inp) => { inp.removeAttribute('name'); inp.disabled = true; });
    return { section: out, kids };
  }
  let lpSerial = 0;
  /** Slide `idx` as `cell` would show it: a built-in layout, or a template with the server's slot plan. */
  function layoutVariant(idx, cell, plan) {
    const sec = deck()._sections[idx - 1];
    if (!sec) return null;
    const { section, kids } = plainVariant(sec);
    if (cell.kind === 'layout') {
      if (cell.name !== 'auto') section.setAttribute('data-layout', cell.name);
    } else {
      const slots = plan?.slots ?? [];
      for (const [c, i] of kids) {
        const slot = slots[i];
        if (slot) c.setAttribute('data-slot', slot); else c.removeAttribute('data-slot');
      }
      section.setAttribute('data-template', cell.ref);
      const was = sec.getAttribute('data-layout');
      if (was) section.setAttribute('data-layout', was);   // the server leaves it, and a template ignores it
    }
    section.classList.add('active', 'dl-lp-variant');
    rescopeSvgIds(section, `lp${++lpSerial}-`);   // else url(#…) resolves to the live slide's
    return section;
  }
  /** Lay out a variant that is in the page: its template, pinned title, split; and measure it. */
  function settleVariant(section, idx) {
    if (section.hasAttribute('data-template')) setupSlideTemplates([section], { systems: pageDesignSystems() });
    applyNesting(section);
    setupPinnedTitles([section], config);
    setupSplit([section], () => idx, { quiet: true });
    checkOverflow(section, idx, { quiet: true });
    return { clip: section.getAttribute('data-overflow') || null, conflict: section.hasAttribute('data-split-conflict') };
  }
  /** Show a variant on the stage, over the live slide, which stays as it is underneath. → restore() */
  function showVariant(idx, section) {
    const live = deck()._sections[idx - 1];
    if (!live) return () => {};
    section.classList.add('dl-layout-preview');
    live.after(section);
    live.classList.add('dl-layout-previewed');
    settleVariant(section, idx);
    return () => { section.remove(); live.classList.remove('dl-layout-previewed'); };
  }
  /** The deck's design systems and their templates, as the page carries them; a referenced one it lacks, said. */
  function pickerSystems() {
    const out = [];
    for (const meta of document.querySelectorAll('script[type="application/json"][data-design-system-meta]')) {
      let m;
      try { m = JSON.parse(meta.textContent); } catch { continue; }
      if (!m?.name) continue;
      out.push({ name: m.name, title: m.title || m.name, templates: (m.templates ?? []).filter((t) => t && typeof t.id === 'string').map((t) => ({ id: t.id, title: t.title })) });
    }
    for (const ref of Array.isArray(config.designSystems) ? config.designSystems : []) {
      const name = String(ref).split('@')[0];
      if (name && !out.some((s) => s.name === name)) out.push({ name, title: name, templates: [], why: 'not available on this machine, so its templates cannot be shown' });
    }
    return out;
  }

  return { plainVariant, layoutVariant, settleVariant, showVariant, pickerSystems };
}
