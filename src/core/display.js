// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The stage's size on this screen (PRESENTING): the deck's own ratio or a
// fill of the screen's shape (the Settings card's Display row), and the fit
// that scales the stage into the room a docked panel leaves, with the pinch
// zoom (zoom.js) on top.

import { readPref, writePref } from './prefs.js';
import { setupPinnedTitles, checkOverflow } from './slide-layout.js';
import { TOAST } from './durations.js';

/**
 * @param {object} o
 * @param {HTMLElement} o.root
 * @param {HTMLElement} o.stage
 * @param {*} o.config the deck's own width and height
 * @param {boolean} o.printMode
 * @param {() => *} o.deck the instance, built after this: its slides and its fit scale
 * @param {*} o.runtime for reflow, which a setting change runs
 * @param {(text: string, ms?: number) => void} o.toast
 * @param {() => {k: number, x: number, y: number}} o.zoom the pinch zoom, built after this
 */
export function createDisplay({ root, stage, config, printMode, deck, runtime, toast, zoom }) {
  // The deck's own ratio (16:9 by default) letterboxes on any other screen.
  // "Fill screen" instead GROWS the stage to the screen's shape: the deck's
  // height on a wider screen, its width on a taller one, so the slides lay out
  // into the extra room and nothing that fits at 16:9 is squeezed. A browser's
  // choice per deck, like a dock: how this screen shows it, never the file —
  // print, PDF and every export keep the deck's ratio.
  const DISPLAY_KEY = 'decklight-display:' + location.pathname;
  let displayFill = !printMode && readPref(DISPLAY_KEY) === 'fill';
  // past these a fill is no longer a slide: an ultrawide or a phone held upright
  // letterboxes again rather than stretching the deck into a ribbon
  const FILL_ASPECT = [1, 2.4];
  let remeasureTimer = null;
  /** Size the stage for the space it gets; true when it changed. */
  function sizeStage(availW, availH) {
    let w = config.width, h = config.height;
    if (displayFill && availW > 0 && availH > 0) {
      const aspect = Math.min(FILL_ASPECT[1], Math.max(FILL_ASPECT[0], availW / availH));
      if (aspect > w / h) w = Math.round(h * aspect);
      else h = Math.round(w / aspect);
    }
    if (stage.style.width === w + 'px' && stage.style.height === h + 'px') return false;
    stage.style.width = w + 'px';
    stage.style.height = h + 'px';
    return true;
  }
  /** A new stage size re-wraps the text: pinned titles and the overflow
   *  guardrail measure again, once the resize has stopped. */
  function remeasureSoon() {
    clearTimeout(remeasureTimer);
    remeasureTimer = setTimeout(() => {
      if (!deck()?._sections) return;
      setupPinnedTitles(deck()._sections, config);
      checkOverflow(deck()._sections[deck().state.slide - 1], deck().state.slide);
    }, 150);
  }
  /** `16:9` for the deck's own ratio — what the setting switches back to. */
  function deckRatio() {
    const gcd = (a, b) => (b ? gcd(b, a % b) : a);
    const g = gcd(config.width, config.height) || 1;
    return `${config.width / g}:${config.height / g}`;
  }
  function setDisplay(fill) {
    displayFill = !!fill;
    writePref(DISPLAY_KEY, displayFill ? 'fill' : null);
    root.toggleAttribute('data-display-fill', displayFill);
    runtime.reflow?.();
    toast(displayFill ? 'display: fills the screen' : `display: ${deckRatio()}`, TOAST.short);
  }
  root.toggleAttribute('data-display-fill', displayFill);

  // A docked panel (the review, so far) reserves a gutter by setting
  // `--dock-left/right/bottom` on the root, in px. The stage then fits into what
  // is LEFT and re-centres there: the fit divides by the reduced area, and the
  // extra translate shifts the stage by half the asymmetry so it sits centred in
  // the visible region rather than behind the panel. Zero when nothing is docked.
  const dockPx = (name) => parseFloat(getComputedStyle(root).getPropertyValue(name)) || 0;
  function rescale() {
    const box = root.getBoundingClientRect();
    const dl = dockPx('--dock-left'), dr = dockPx('--dock-right'), db = dockPx('--dock-bottom');
    const availW = box.width - dl - dr, availH = box.height - db;
    if (sizeStage(availW, availH)) remeasureSoon();
    const s = Math.min(availW / parseFloat(stage.style.width),
                       availH / parseFloat(stage.style.height)) || 1;
    deck()._scale = s;
    // Published for the chrome that sits OUTSIDE the scaled stage: captions are
    // sized in px on the root, so in a preview iframe they stayed full-size over
    // a thumbnail of the slide (#490). A var, not a second copy of this maths.
    // The FIT scale, not the zoomed one: the chrome never zooms.
    root.style.setProperty('--stage-scale', String(s));
    root.style.setProperty('--face-stage-width', parseFloat(stage.style.width) * s + 'px');
    root.style.setProperty('--face-stage-height', parseFloat(stage.style.height) * s + 'px');
    if (root.classList.contains('editing-narration')) {
      const w = parseFloat(stage.style.width) * s, h = parseFloat(stage.style.height) * s;
      root.style.setProperty('--nw-left', (dl + (availW - w) / 2) + 'px');
      root.style.setProperty('--nw-top', ((availH - h) / 2) + 'px');
      root.style.setProperty('--nw-width', w + 'px');
      root.style.setProperty('--nw-height', h + 'px');
    }
    // The zoom (pinch, below) multiplies the fit and pans the stage; the
    // chrome lives on the root, outside this transform, and keeps its size.
    stage.style.transform =
      `translate(-50%, -50%) translate(${(dl - dr) / 2 + zoom().x}px, ${-db / 2 + zoom().y}px) scale(${s * zoom().k})`;
  }

  return { rescale, setDisplay, deckRatio, isFill: () => displayFill };
}
