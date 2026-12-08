// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// A figure (SPEC DECK_ANATOMY, Figures): one oversized value with its label,
// `<div class="figure"><p data-figure>94%</p><p>…</p></div>`, sized by the
// theme's `--figure-size` and clamped to its column. Two things are the
// runtime's, and both live here:
//
//   THE CLAMP. A value is never wider than its column. CSS knows the column
//   (the figure is a size container) but not how long the value is, so each
//   value carries its length as `--figure-chars`, and the stylesheet sets it
//   at the smaller of the theme's size and the size at which that many
//   characters fit. Set synchronously, at boot and whenever a slide is
//   scanned again (an edit in place), so a headless render is already right.
//
//   THE COUNT. `data-count` on the value counts it up from 0 (or
//   `data-count-from`) to the number as written when its step arrives, the
//   prefix, suffix, decimals and separators kept (`$1.2M`, `94%`, `1,500`).
//   The animation is cosmetic: the DOM holds the authored text whenever no
//   frame of it is being painted, frames only ever write the in-between
//   values, and a timer puts the authored text back whether or not a frame
//   ever came. Exact video samples the same count from its frame clock.
//   Print, still captures, embedded previews, reduced motion, a deep link, a
//   step backwards and the overview all show the final value.

import { COUNT_MS, figureCount } from '../../shared/figure-count.mjs';
export { COUNT_MS, parseFigure, formatFigure, countFrom } from '../../shared/figure-count.mjs';

/** How many characters a value shows, for the clamp: what a reader sees, spaces trimmed. */
export const figureChars = (text) => Math.max(1, [...String(text ?? '').replace(/\s+/g, ' ').trim()].length);

/**
 * The figures of a deck. `sections()` its slides, `current()` the one on
 * screen, `live` false for a page that only shows (print, capture,
 * embedded), `reduced()` whether motion is to be left out. `frame` and
 * `timer` are the clock, injectable for a test.
 */
export function createFigures({
  sections, current, live,
  reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true,
  frame = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : 0),
  timer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
  now = () => (globalThis.performance?.now?.() ?? Date.now()),
}) {
  // value element → { node, text, at, t0, timer }
  const running = new Map();

  /**
   * Every value in `scope` given its length, for the clamp. The values of
   * one row (`.figures`) take the longest one's, so they are set at one size
   * and their labels share a line.
   */
  function adopt(scope = null) {
    const roots = scope ? [scope] : sections();
    for (const r of roots) {
      for (const el of r?.querySelectorAll?.('[data-figure]') ?? []) {
        if (running.has(el)) continue;   // mid-count: its authored length is already set
        const row = el.closest('.figures');
        const peers = row ? [...row.querySelectorAll('[data-figure]')] : [el];
        const n = Math.max(...peers.map((p) => figureChars(running.has(p) ? p.getAttribute('aria-label') : p.textContent)));
        el.style.setProperty('--figure-chars', String(n));
      }
    }
  }

  /** Stop a count, the authored text back. */
  function stop(el) {
    const r = running.get(el);
    if (!r) return;
    running.delete(el);
    clearTimer(r.timer);
    if (r.node.isConnected || r.node.parentNode) r.node.data = r.text;
    el.classList.remove('figure-counting');
    if (r.label === null) el.removeAttribute('aria-label'); else el.setAttribute('aria-label', r.label);
  }
  /** Every count stopped, every value at its authored text (the overview opens, the slide changes). */
  function finish() { for (const el of [...running.keys()]) stop(el); }

  /** Paint the counts at time `t`: what a frame does, and what a test calls. */
  function tick(t = now()) {
    for (const [el, r] of [...running]) {
      const elapsed = t - r.t0;
      if (elapsed >= COUNT_MS) { stop(el); continue; }
      r.node.data = r.at(elapsed);
    }
    if (running.size) frame(tick);
  }

  /** Start counting value `el`, when it asks to and the page is a live talk. */
  function start(el) {
    if (!live || reduced() || !el.hasAttribute('data-count') || running.has(el)) return;
    const count = figureCount(el);
    if (!count) return;
    const label = el.getAttribute('aria-label');
    // a screen reader hears the value, never a number on its way there
    el.setAttribute('aria-label', el.textContent.replace(/\s+/g, ' ').trim());
    el.classList.add('figure-counting');
    const was = running.size;
    running.set(el, { ...count, t0: now(), label, timer: timer(() => stop(el), COUNT_MS + 120) });
    // no frame is painted here: until one is, the value reads as written
    if (!was) frame(tick);
  }

  const counted = (sec) => [...(sec?.querySelectorAll?.('[data-figure][data-count]') ?? [])];
  /** The step a value arrives with: the build step it is (in), or null when it is there with the slide. */
  const stepOf = (el) => el.closest('.build-step');

  /** A slide came on screen: forwards at its first step, the values there from the start count. */
  function arrive({ direction } = {}, step = 0) {
    finish();
    adopt(current());
    if (direction !== 'fwd' || step !== 0) return;
    for (const el of counted(current())) if (!stepOf(el)) start(el);
  }
  /** A build step: forwards, the values that arrived with it count; backwards, every value is final. */
  function built({ direction } = {}) {
    const sec = current();
    if (direction !== 'fwd') { for (const el of counted(sec)) stop(el); return; }
    for (const el of counted(sec)) {
      const s = stepOf(el);
      if (s && s.getAttribute('data-build-state') === 'current') start(el);
    }
  }

  return { adopt, arrive, built, finish, tick, start, stop, running: () => [...running.keys()] };
}
