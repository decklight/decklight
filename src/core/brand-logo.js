// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The brand logo (PRESENTING).
// config.logo = { onLight, onDark, src?, height?, position? }: a mark shown
// as chrome on every slide. onLight/onDark are the variants for light/dark
// canvases — the engine reads the applied theme's real background luminance
// and sets data-canvas on the root, so the right variant follows every
// theme switch, generated themes included. Refs: '#id' clones an inline
// element (bundle- and file://-safe), '<svg…' is raw markup, anything else
// is an <img> URL.

function logoNode(ref) {
  if (!ref) return null;
  if (ref.startsWith('#')) {
    const src = document.querySelector(ref);
    if (!src) return null;
    const clone = src.cloneNode(true);
    clone.removeAttribute('id');
    clone.style.removeProperty('display');
    return clone;
  }
  if (ref.trim().startsWith('<')) {
    const tpl = document.createElement('div');
    tpl.innerHTML = ref;
    return tpl.firstElementChild;
  }
  const img = document.createElement('img');
  img.src = ref;
  img.alt = '';
  return img;
}

/**
 * The corner mark, on the root (unscaled chrome), and the hero copies a
 * `data-logo` slide asks for. Called after the stage has taken the deck's
 * own children, so the mark stays outside it.
 * @param {HTMLElement} root
 * @param {*} logo the deck's config.logo, or nothing
 * @returns {{ el: HTMLElement | null, setupHeroLogos: (sections: Element[]) => void }}
 */
export function mountBrandLogo(root, logo) {
  let el = null;
  // brand logo: chrome on the root (unscaled), so it must attach AFTER the
  // stage swallowed the deck's original children
  if (logo && (logo.src || logo.onLight || logo.onDark)) {
    el = document.createElement('div');
    el.className = 'decklight-logo';
    el.setAttribute('data-pos', logo.position || 'bottom-left');
    if (logo.height) el.style.setProperty('--logo-h', logo.height + 'px');
    for (const [key, cls] of [['src', 'on-any'], ['onLight', 'on-light'], ['onDark', 'on-dark']]) {
      const node = logoNode(logo[key]);
      if (!node) continue;
      const wrap = document.createElement('span');
      wrap.className = cls;
      wrap.appendChild(node);
      el.appendChild(wrap);
    }
    root.appendChild(el);
  }

  // hero logo: data-logo on a section prepends a larger in-flow copy of the
  // mark above the slide's content (module openers, cover slides). Optional
  // value = height in design px (default 96). Same on-light/on-dark variants,
  // toggled by the root's data-canvas like the corner chrome.
  function setupHeroLogos(sections) {
    if (!el) return;
    sections.forEach((sec) => {
      if (!sec.hasAttribute('data-logo') || sec.querySelector(':scope > .decklight-hero-logo')) return;
      const hero = document.createElement('div');
      hero.className = 'decklight-hero-logo';
      const h = parseFloat(sec.getAttribute('data-logo'));
      if (h) hero.style.setProperty('--hero-logo-h', h + 'px');
      hero.innerHTML = el.innerHTML;
      sec.prepend(hero);
    });
  }

  return { el, setupHeroLogos };
}
