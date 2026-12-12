// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The overflow guardrail's WATCH — the machinery that decides *when* a slide
// gets measured. What "overflowing" means is `checkOverflow` in slide-layout.js and
// stays there; this file is only the ears.
//
// Extracted from init()'s closure so it can be tested at all: every observer
// and the scheduler arrive as arguments, so a Node test can drive a mount, a
// late resize and a late `load` without a browser. Before, the only way to
// exercise it was a render harness, which is exactly how the two bugs it has
// had (#184's one-frame latch, #251's post-arming growth) reached a release.
//
// THE THREE EARS, AND WHY IT IS THREE. Nothing here is belt-and-braces; each
// hears a case the others cannot:
//
//   - ResizeObserver — boxes changing size: a webfont resolving, an image
//     decoding.
//   - MutationObserver — content ARRIVING. An overfull child is flex-shrunk to
//     the space available, so its box height does not move while its
//     scrollHeight runs away, and a resize watch sees nothing at all.
//   - capturing `load`/`error` — media landing. ResizeObserver DELIVERY rides
//     the rendering pipeline, and under `--virtual-time-budget` (every render
//     harness, and `decklight pdf`) frame production stops once the page goes
//     idle. `load` is a plain task and arrives anyway.
//
// And the re-check is scheduled on a TIMER, not a frame, for that same reason:
// a callback booked on requestAnimationFrame after the page goes idle is never
// called, and an unmeasured slide reads exactly like a clean one. Reading
// scrollHeight forces the layout it needs anyway.
//
// A MISSED flag is the dangerous direction: the authoring contract (SPEC
// PRESENTING) has agents assert `[data-overflow]` is absent, so a slide that
// settles into clipping after the one measurement does not fail that check —
// it passes it, quietly, forever.

/**
 * Wire an overflow watch.
 *
 * `sectionsOf()` returns the deck's sections, for turning a watched section
 * back into the slide number `checkOverflow` reports. The observer
 * constructors and the scheduler are injected so this runs headless.
 */
export function createOverflowWatch({
  sectionsOf,
  checkOverflow,
  ResizeObs = typeof ResizeObserver === 'function' ? ResizeObserver : null,
  MutationObs = typeof MutationObserver === 'function' ? MutationObserver : null,
  schedule = (fn) => setTimeout(fn),
}) {
  let watched = [];
  // The same list as a Set: every mutation record has to be attributed to a
  // watched section, and that lookup happens far more often than a re-aim.
  let live = new Set();
  let timer = 0;

  /** Measure every watched section, coalescing the bursts a mount arrives in. */
  function recheck() {
    if (timer) return;
    timer = schedule(() => {
      timer = 0;
      const sections = sectionsOf();
      for (const s of watched) checkOverflow(s, sections.indexOf(s) + 1);
    }) || 1;   // a schedule() returning 0/undefined still counts as pending
  }

  const resize = ResizeObs ? new ResizeObs(recheck) : null;

  // ── what is armed, and what it cost to arm ────────────────────────────────
  // Both observers outlive every navigation. Tearing them down and rebuilding
  // them per slide change was the whole cost of a keypress: `querySelectorAll`
  // plus a `.closest('.terminal')` walk per node, for a subtree that had not
  // changed since the last time that slide was on stage. A deck is navigated
  // back and forth; the arming is not.

  /**
   * Section → the nodes it currently has under the resize watch.
   *
   * Not derivable from the section on demand: it also holds the nodes that
   * ARRIVED after arming (#251), which are not in the cached descendant list.
   * This is what re-aiming unobserves, so it has to be what was observed.
   */
  const observed = new Map();
  /** Section → its descendant list, until the DOM under it says otherwise. */
  const subtree = new WeakMap();
  /** Sections handed to the mutation observer — which has no `unobserve`. */
  const mutating = new WeakSet();
  /** Sections whose DOM has moved since they were armed. */
  const dirty = new WeakSet();

  /**
   * `el` and everything inside it, minus terminal internals.
   *
   * The section box is a fixed design-resolution rectangle, so content growing
   * inside it never resizes it — only the content can report that. And ALL of
   * the content, not just the direct children: a grandchild can grow on its own
   * (an image decoding long after mount) while every box between it and the
   * section sits clamped at its flex minimum, moving nothing a shallower watch
   * observes. Terminal internals are skipped for the same reason the mutation
   * filter does: a playing cast redraws constantly, and terminals are excluded
   * from the clip test anyway (SPEC TERMINAL_PLAYER — they scroll by design).
   */
  const nodesUnder = (el) => [el, ...el.querySelectorAll('*')]
    .filter((n) => !n.parentElement?.closest('.terminal'));

  /** Recruit `nodes` into the resize watch, on `section`'s tab. */
  function watchResizes(section, nodes) {
    if (!resize) return;
    const mine = observed.get(section);
    for (const n of nodes) { resize.observe(n); mine.push(n); }
  }

  /** Which watched section does this record belong to, if any? */
  function sectionOf(node) {
    for (let n = node?.nodeType === 1 ? node : node?.parentElement; n; n = n.parentElement) {
      if (live.has(n)) return n;
    }
    return null;
  }

  const mutate = MutationObs ? new MutationObs((records) => {
    const outside = (n) => !(n.nodeType === 1 ? n : n.parentElement)?.closest('.terminal');
    let relevant = false;
    for (const r of records) {
      // A section stays registered with the mutation observer after it leaves
      // the stage — there is no way to take one target off — so the filter is
      // here instead: a record under no watched section is another slide's
      // business, and the deck is not standing on it.
      const section = sectionOf(r.target);
      if (!section || !outside(r.target)) continue;
      relevant = true;
      // The shape of this section changed, so the cached descendant list is a
      // description of a DOM that no longer exists. Drop it, and mark the
      // section for a full re-arm at the next aim — the arriving nodes are
      // recruited below, but the DEPARTED ones are still on the resize watch
      // and still referenced, and dev mode re-renders a slide in place over and
      // over while it stays on stage.
      if (r.type === 'childList') { subtree.delete(section); dirty.add(section); }
      // Measuring an arriving subtree once is not enough: its later growth (an
      // image inside it decoding a second on) fires no further mutation, and
      // once every box above it is clamped, no resize of anything armed
      // earlier. Nodes that arrive after arming join the watch the same way
      // arming recruited what was already on stage (#251).
      for (const n of r.addedNodes) {
        if (n.nodeType === 1 && n.isConnected) watchResizes(section, nodesUnder(n));
      }
    }
    if (relevant) recheck();
  }) : null;

  // `load`/`error` do not bubble, but a capturing listener still hears every
  // descendant's — including on media that mounts after arming.
  const onLateMedia = (e) => {
    if (!e.target.closest?.('.terminal')) recheck();
  };

  return {
    /**
     * Re-aim the watch at `sections` (the active slide, or the whole deck in
     * print).
     *
     * A DIFFERENCE, not a rebuild: a section that is still on the list keeps
     * everything it already had — the observed nodes, the listeners, the cached
     * descendant list — so arrowing forward and back re-arms nothing. Only what
     * arrived and what left is touched.
     */
    watch(sections) {
      const next = sections.filter(Boolean);
      const keep = new Set(next);
      for (const [s, nodes] of observed) {
        if (keep.has(s)) continue;
        for (const n of nodes) resize?.unobserve(n);
        observed.delete(s);
        for (const t of ['load', 'error']) s.removeEventListener(t, onLateMedia, true);
      }
      watched = next;
      live = keep;
      for (const s of watched) {
        const armed = observed.has(s);
        if (armed && !dirty.has(s)) continue;   // already armed, and still correct
        if (armed) for (const n of observed.get(s)) resize?.unobserve(n);
        observed.set(s, []);
        dirty.delete(s);
        let nodes = subtree.get(s);
        if (!nodes) subtree.set(s, nodes = nodesUnder(s));
        watchResizes(s, nodes);
        if (armed) continue;   // the listeners and the mutation watch stayed put
        // Re-registering a target the mutation observer already holds would
        // just replace the registration with the identical one, so the cheaper
        // thing is not to ask.
        if (!mutating.has(s)) { mutating.add(s); mutate?.observe(s, { childList: true, subtree: true, characterData: true }); }
        for (const t of ['load', 'error']) s.addEventListener(t, onLateMedia, true);
      }
      recheck();   // arming is also the first measurement
    },
    /** What is on watch right now — for tests and the debug log. */
    get watched() { return watched.slice(); },
  };
}

// ── what "clipped" is, measured ─────────────────────────────────────────────
// The guardrail's own test (checkOverflow in slide-layout.js), the inspector's "clips
// by" and write mode's badge on the slide number all ask the same question, so
// they share one answer: the box that overflows its own height the most.
//
// ANY box that hides or scrolls its overflow can clip, not only the slide (#1183).
// A design-system slot is often a plain block with `overflow: hidden`: a
// diagram taller than the room it is given is cut by the slot, and because the
// slot hides the excess, the slide's own scrollHeight never sees it. So every
// box on the slide is asked, and the answer names what it cuts ("a diagram"),
// not the anonymous box doing the cutting.

/** The boxes that scroll by design, named for what they are: the excess is THEIR content. */
const CLIP_WHAT = { PRE: 'a code block', TABLE: 'a table', SVG: 'a diagram',
  UL: 'a list', OL: 'a list', BLOCKQUOTE: 'a quote' };
/** What a clipped element is called, in a sentence the author reads. */
const CONTENT_WHAT = { ...CLIP_WHAT, IMG: 'an image', PICTURE: 'an image', VIDEO: 'a video', CANVAS: 'a drawing',
  FIGURE: 'a figure', P: 'a paragraph', H1: 'a heading', H2: 'a heading', H3: 'a heading', H4: 'a heading',
  H5: 'a heading', H6: 'a heading', IFRAME: 'an embed' };
/** Boxes that scroll on purpose: a terminal's scrollback (SPEC TERMINAL_PLAYER), a conversation held to its newest turn. */
const SCROLLS_BY_DESIGN = '.terminal, .conversation';
/** Never content: what a slide carries that is not on it. */
const NOT_CONTENT = 'aside, script, style, template, .slide-bg';

/** A computed CSS length or percentage, relative to the clip's reference box. */
function clipLength(value, size) {
  if (!value) return NaN;
  if (value.startsWith('calc(')) {
    // Computed length-percentages keep their percentage and pixel terms.
    return value.slice(5, -1).replaceAll(' - ', ' + -').split(' + ')
      .reduce((sum, term) => sum + clipLength(term, size), 0);
  }
  if (value.endsWith('%')) return Number(value.slice(0, -1)) * size / 100;
  return Number(value.replace(/px$/, ''));
}

/** A screen-reader-only box still has layout and text ranges, even with no area to paint. */
function hidesContents(el) {
  const style = getComputedStyle(el);
  if (style.display === 'contents') return false;
  const w = el.offsetWidth ?? el.clientWidth, h = el.offsetHeight ?? el.clientHeight;
  if (w <= 1 && h <= 1 && style.overflowY !== 'visible') return true;
  if (style.clip !== 'auto' && (style.position === 'absolute' || style.position === 'fixed')) {
    const [top, right, bottom, left] = style.clip.slice(5, -1).split(/,\s*/)
      .map((v, i) => v === 'auto' ? [0, w, h, 0][i] : parseFloat(v));
    if (right <= left || bottom <= top || (style.overflowX !== 'visible' && (right <= 0 || left >= w))
      || (style.overflowY !== 'visible' && (bottom <= 0 || top >= h))) return true;
  }
  const path = style.clipPath;
  if (path.startsWith('inset(')) {
    const insets = path.slice(6, path.lastIndexOf(')')).split(' round ')[0].match(/calc\([^()]*\)|\S+/g);
    const [top, right = top, bottom = top, left = right] = insets;
    return clipLength(top, h) + clipLength(bottom, h) >= h || clipLength(left, w) + clipLength(right, w) >= w;
  }
  if (path.startsWith('circle(') || path.startsWith('ellipse(')) {
    const radii = path.slice(path.indexOf('(') + 1).split(/ at |\)/)[0];
    return radii.split(/\s+/).some((radius) => parseFloat(radius) === 0);
  }
  if (path.startsWith('polygon(')) {
    const coords = path.slice(8, path.lastIndexOf(')')).replace(/^(?:nonzero|evenodd),\s*/, '');
    const points = coords.split(/,\s*/).map((point) => {
      const [x, y] = point.match(/calc\([^()]*\)|\S+/g) ?? [];
      return [clipLength(x, w), clipLength(y, h)];
    });
    const [x, y] = points[0];
    const other = points.find(([a, b]) => a !== x || b !== y);
    // Collinear points enclose no area, including a polygon collapsed to one point.
    return !other || points.every(([a, b]) => (a - x) * (other[1] - y) === (b - y) * (other[0] - x));
  }
  return false;
}

/**
 * How far visible content extends below the box. A Range over all its contents
 * includes the text inside screen-reader copies, even when CSS clips them away.
 */
function paintedOverflow(box, by, inSlide) {
  const r = box.getBoundingClientRect();
  const k = box.offsetHeight ? r.height / box.offsetHeight : 1;
  const edge = r.top + (box.clientTop + box.clientHeight) * k;
  const range = box.ownerDocument.createRange();
  range.selectNodeContents(box);
  const contentBottom = range.getBoundingClientRect().bottom;
  // A flex box can count its end padding in scrollHeight while all its content fits.
  if (!inSlide && contentBottom <= edge + 2 * k) return 0;
  let hidden = null, lowest = -Infinity;
  const measureRange = () => {
    if (!range.collapsed) lowest = Math.max(lowest, range.getBoundingClientRect().bottom);
  };
  for (const el of box.querySelectorAll('*')) {
    if (el.ownerSVGElement || hidden?.contains(el) || !hidesContents(el)) continue;
    range.setEndBefore(el);
    measureRange();
    range.setStartAfter(el);
    hidden = el;
    // The split range selects only part of each wrapper. Its own box still paints.
    for (let parent = el.parentElement; parent !== box; parent = parent.parentElement) {
      lowest = Math.max(lowest, parent.getBoundingClientRect().bottom);
    }
  }
  if (!hidden) return by;
  range.setEnd(box, box.childNodes.length);
  measureRange();
  // Keep the layout's line height and padding when the hidden content added no height.
  return lowest >= contentBottom ? by : Math.min(by, Math.round((lowest - edge) / k));
}

/**
 * What `box` cuts off at its bottom edge: the element running furthest past
 * it, followed down through anonymous wrappers to the first thing with a name
 * ("a diagram", "a list"). `content` when nothing nameable is found.
 */
function clippedContent(box) {
  const r = box.getBoundingClientRect();
  const k = box.offsetHeight ? r.height / box.offsetHeight : 1;
  const bottom = r.top + (box.clientTop + box.clientHeight) * k + 2 * k;
  let node = box;
  for (let depth = 0; depth < 24; depth++) {
    let worst = null, low = bottom;
    for (const c of node.children) {
      if (c.matches(NOT_CONTENT) || hidesContents(c)) continue;
      const b = c.getBoundingClientRect().bottom;
      if (b > low) { low = b; worst = c; }
    }
    if (!worst) break;
    const what = worst.matches('.chart') ? 'a chart' : CONTENT_WHAT[worst.tagName.toUpperCase()];
    if (what) return what;
    node = worst;
  }
  return CONTENT_WHAT[box.tagName.toUpperCase()] || 'content';
}

/**
 * The slide's worst clipped box, or null when nothing is clipped.
 *
 * `{ el, what, by }`: the box, a few words for what it cuts off ("a code
 * block", "a diagram"), and how far that runs past it, in deck px. A box that
 * scrolls by design (a terminal, a conversation) and `data-scroll-ok` on any
 * other opt out; an `overflow: visible` box clips nothing. Under 3 px is
 * rounding, not clipping. `inSlide` is true when the box is the slide itself.
 */
export function clipReport(section) {
  if (!section) return null;
  let worst = null;
  for (const el of [section, ...section.querySelectorAll('*')]) {
    // inside a diagram, only the diagram itself is a box (its shapes are not)
    if (el !== section && el.ownerSVGElement) continue;
    const by = el.scrollHeight - el.clientHeight;
    if (by <= 2 || (worst && by <= worst.by)) continue;
    if (el.hasAttribute('data-scroll-ok') || (el !== section && el.closest(SCROLLS_BY_DESIGN))) continue;
    if (getComputedStyle(el).overflowY === 'visible') continue;
    let hidden = false;
    for (let node = el; node && node !== section.parentElement; node = node.parentElement) {
      if (hidesContents(node)) { hidden = true; break; }
    }
    if (hidden) continue;
    const painted = paintedOverflow(el, by, el === section);
    if (painted > 2 && (!worst || painted > worst.by)) worst = { el, by: painted };
  }
  if (!worst) return null;
  const { el } = worst;
  const what = (el !== section && CLIP_WHAT[el.tagName.toUpperCase()]) || clippedContent(el);
  return { el, what, by: Math.round(worst.by), inSlide: el === section };
}

/** The sentence a clipped slide says about itself: what, by how much, and that nobody sees it. */
export function clipSentence(report) {
  if (!report) return '';
  const where = `${report.what} runs ${report.by}px past the bottom of ${report.inSlide ? 'the slide' : 'its box'}`;
  return `clipped: ${where}, and the audience never sees the rest`;
}
