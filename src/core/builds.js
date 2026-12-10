// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { runtimeState } from './runtime-state.js';

// Builds engine — SPEC BUILDS.
// The container opts in; the engine claims children. A step is either a DOM
// element or one unit of a registered provider's count.

import { computeGroups, orderItem } from '../../shared/build-groups.mjs';
import { pointAlong, shapeLength } from './stroke-geometry.js';
import { routeConnectors } from './connectors.js';
import { syncTravel, travelLabel } from './travel.js';

const CONTAINER_TAGS = new Set(['UL', 'OL', 'TABLE', 'TBODY', 'DL', 'SVG']);
const SVG_SKIP = new Set(['defs', 'title', 'desc', 'style', 'metadata', 'mask', 'clippath']);

// element → provider registration ({count, apply, label}), shared across instances.
const providerRegistry = runtimeState('build-providers', () => new Map());

export function registerProvider(el, provider) {
  providerRegistry.set(el, provider);
}

function eligibleChildren(el) {
  return [...el.children].filter((c) => {
    const tag = c.tagName.toLowerCase();
    if (SVG_SKIP.has(tag)) return false;
    if (tag === 'aside' && c.classList.contains('notes')) return false;
    if (c.hasAttribute('data-build-stay')) return false;
    // the engine's own nodes (a riding head, a dashed stroke's mask) are
    // not steps: a rescan must find the same steps the first scan did
    if (c.classList.contains('draw-head') || c.classList.contains('draw-mask') || c.classList.contains('travel-token')) return false;
    return true;
  });
}

// Container vs leaf: fixed tags are always containers; div/g are containers
// only with ≥2 eligible children (resolves the spec's "one g is a leaf");
// data-build-self forces leaf. A figure (`div.figure`, DECK_ANATOMY) is one
// fact, its value and its label arriving together: always a leaf.
function isContainer(el) {
  if (el.hasAttribute('data-build-self')) return false;
  return buildsPerItem(el);
}

/**
 * Could `el` build one step an item (a list, a table, a group of two or more),
 * whatever its `data-build-self` says: the Builds tab's "one step per item /
 * all at once" is offered on the ones that could.
 */
export function buildsPerItem(el) {
  const tag = el.tagName.toUpperCase();
  if (CONTAINER_TAGS.has(tag)) return true;
  if (tag === 'DIV' && el.classList.contains('figure')) return false;
  if (tag === 'DIV' || tag === 'G') return eligibleChildren(el).length >= 2;
  return false;
}

/**
 * A diagram's group (`<g data-group>`, SVG_DIAGRAMS) that carries its own
 * `data-build` and builds one step an item: inside a building container its
 * members are steps, so grouping shapes never changes a diagram's clicks.
 */
export function isBuildingGroup(el) {
  return el.tagName.toUpperCase() === 'G' && el.hasAttribute('data-group') && el.hasAttribute('data-build') && isContainer(el);
}

function stepSource(el) {
  const tag = el.tagName.toUpperCase();
  if (tag === 'TABLE') {
    const tbody = el.querySelector(':scope > tbody');
    return tbody ? eligibleChildren(tbody) : eligibleChildren(el).filter((c) => c.tagName === 'TR');
  }
  return eligibleChildren(el);
}

// The click grouping rule lives in shared/build-groups.mjs, shared with
// `decklight check` (#526); re-exported here for the engine's callers.
export { computeGroups };

/** The explicit order a provider's steps count up from, or null when it has none. */
function orderBase(el) {
  const n = parseInt(el.getAttribute('data-build-order') ?? '', 10);
  return Number.isFinite(n) ? n : null;
}

function markStep(el, style) {
  el.classList.add('build-step');
  el.setAttribute('data-build-style', style);
  el.setAttribute('data-build-state', 'pending');
  if (style === 'draw') prepareDraw(el);
}

const STROKED = 'path, line, polyline, polygon, circle, ellipse, rect';
const SVG_NS = 'http://www.w3.org/2000/svg';

function prepareDraw(el) {
  // the engine's own shapes (a head's copy of a marker, a mask's copy of a
  // dashed stroke) are not strokes to draw: a rescan would mask the mask
  const shapes = (el.matches?.(STROKED) ? [el] : [...el.querySelectorAll(STROKED)]).filter((s) => !s.closest('.draw-head, .draw-mask'));
  let anyStroke = false;
  for (const s of shapes) {
    // a shape that already fades whole (a chart's bar, slice or dot) is left
    // to that: its outline and fill arrive together
    if (s.classList.contains('draw-fade')) continue;
    if (prepareStroke(s)) {
      anyStroke = true;
      prepareFill(s);
    } else {
      // SVG_DIAGRAMS: a shape with no stroke fades in once the strokes of its
      // step have drawn, like text (#973) — left unclassed, nothing hid it
      s.classList.add('draw-fade');
    }
  }
  // Text fades in once the strokes have drawn.
  const others = el.querySelectorAll('text, tspan');
  others.forEach((o) => o.classList.add('draw-fade'));
  if (!anyStroke) el.setAttribute('data-build-style', 'fade'); // spec: fallback
}

/**
 * The fill of a drawn shape (#973): hidden while its step is pending, faded
 * in once the outline has drawn — the dash offset hides only the outline, so
 * a box's fill would otherwise stand there before the click that brings it.
 * Its own opacity is kept for the stroke; the fill's is `fill-opacity`, which
 * the draw CSS then owns: the authored value (attribute, inline or a class) is
 * read once into `--draw-fill-op`, the value it fades back up to, and an
 * inline one is moved there so the pending rule can reach it. A `line` has no
 * fill, and `fill="none"` has nothing to hide. Idempotent across `sync()`.
 */
function prepareFill(s) {
  if (s.classList.contains('draw-fill') || s.tagName.toLowerCase() === 'line') return;
  const cs = getComputedStyle(s);
  const fill = s.getAttribute('fill') ?? cs.fill;
  if (!fill || fill === 'none' || s.style.fill === 'none' || cs.fill === 'none') return;
  const op = s.style.fillOpacity || cs.fillOpacity || '1';
  s.style.removeProperty('fill-opacity');
  s.style.setProperty('--draw-fill-op', op);
  s.classList.add('draw-fill');
  // a stroke the frame loop draws has its CSS transition switched off inline;
  // its fill still fades by CSS (no-anim, print and reduced motion zero it)
  if (s.style.transition === 'none') {
    s.style.transition = 'fill-opacity var(--build-duration) ease calc(var(--build-duration) * 1.2)';
  }
}

/**
 * One stroke, made drawable: its length measured, a dashed stroke given the
 * mask it draws through (below), its arrowheads turned into heads that ride
 * the tip (below) or, where that is not possible, stashed until the draw
 * completes. Idempotent — `sync()` rescans a slide, and a stroke prepared
 * twice would grow a second head. Returns whether the shape has a stroke to
 * draw at all.
 */
function prepareStroke(s) {
  if (s.classList.contains('draw-stroke')) return true;
  const stroke = s.getAttribute('stroke') ?? getComputedStyle(s).stroke;
  if (!stroke || stroke === 'none') return false;
  const len = strokeLength(s);
  if (!len) return false;
  // The draw CSS overrides stroke-dasharray with the path length. A dashed
  // stroke keeps its dashes and draws through a mask instead (#737); any other
  // authored value is remembered and restored once the draw completes.
  const orig = s.getAttribute('stroke-dasharray') || s.style.strokeDasharray;
  if (isDashed(orig)) buildMask(s, len, orig);
  else if (orig) s.dataset.drawOrig = orig;
  s.classList.add('draw-stroke');
  s.style.setProperty('--draw-len', String(Math.ceil(len)));
  s._drawLen = len; // exact — the frame loop measures against it, the CSS rounds up
  // Markers are not part of the dash pattern: left on the stroke they would
  // sit fully visible at the endpoint while the line is still drawing toward
  // it. The end (and start) marker becomes a HEAD — a copy of the marker's
  // content placed at the drawing tip by the same frame loop that moves the
  // tip, the way Keynote's Line Draw carries an arrowhead (#522). A marker
  // that cannot become a head (marker-mid; a marker on a rect or a circle,
  // whose geometry is not a path) is stashed and re-attached on completion.
  for (const [attr, key] of MARKER_ATTRS) {
    const v = s.getAttribute(attr);
    if (v) s.dataset[key] = v;
  }
  const endHead = ridable(s) && buildHead(s, 'marker-end', 'end');
  const startHead = ridable(s) && buildHead(s, 'marker-start', 'start');
  const ridden = endHead || startHead;
  if (ridden || s._drawMask) {
    // this stroke is drawn by the frame loop, not by the CSS transition: the
    // two would drift apart, and the head must sit on the tip every frame; a
    // masked stroke's reveal lives outside the step's CSS, so it is the
    // loop's too
    s.style.transition = 'none';
    drawnBy(s).style.strokeDasharray = drawDash(len);
    s._drawHeads ??= {};
    setDrawn(s, 0, len);
  }
  return true;
}

// ── the mask a dashed stroke draws through (#737) ─────────────────────────

/** An authored `stroke-dasharray` that dashes: not empty, `none`, or all zeros. */
export const isDashed = (v) => !!v && !/^(?:none|[0\s,.]+)$/i.test(String(v).trim());

/** The element whose dash offset draws `s`: its mask's reveal, or itself. */
const drawnBy = (s) => s._drawMask ?? s;

/** What a copy of a shape's geometry carries: the shape, nothing it is painted with. */
const GEOMETRY = ['d', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'points', 'pathLength'];
let masks = 0;

/**
 * A dashed stroke cannot be drawn by its own dash offset: the draw would
 * spend `stroke-dasharray` on one dash as long as the path, and the authored
 * dashes could only come back when it ends — a solid line that snaps to its
 * dashes. So the stroke keeps its dashes, untouched, and is REVEALED through
 * a `<mask>` holding a white copy of its geometry: a square-capped stroke a
 * little wider than its own, drawn by the dash offset the way a solid stroke
 * is. The copy is the one `setDrawn` and `driveDraw` move, and is what the
 * draw duration is read off (`drawDuration`), so print, the overview and
 * instant application zero it as they zero a head's. Mask content is in the
 * stroke's own user space, transform included, so the copy carries only the
 * geometry. The region is one box far larger than any diagram: the default
 * (the stroke's bounding box) is empty for a straight line, and a measured
 * box is empty too while the slide is not displayed, which is when a scan
 * runs. A filled dashed shape keeps its fill: the mask paints the inside
 * white and blacks out the band the dashes cover, so the inner half of each
 * dash hides until drawn exactly as the outer half. The mask follows the
 * stroke as a sibling marked `.draw-mask`: not a step on a rescan, not in
 * the file for editing.
 */
function buildMask(s, len, dashes) {
  const sw = parseFloat(getComputedStyle(s).strokeWidth) || 1;
  const wide = sw + 2;
  const mask = document.createElementNS(SVG_NS, 'mask');
  mask.setAttribute('id', `dl-draw-mask-${++masks}`);
  mask.setAttribute('class', 'draw-mask');
  mask.setAttribute('maskUnits', 'userSpaceOnUse');
  mask.setAttribute('maskContentUnits', 'userSpaceOnUse');
  for (const [a, v] of Object.entries({ x: -1e5, y: -1e5, width: 2e5, height: 2e5 })) mask.setAttribute(a, String(v));
  const copy = (fill) => {
    const c = document.createElementNS(SVG_NS, s.tagName.toLowerCase());
    for (const a of GEOMETRY) if (s.hasAttribute(a)) c.setAttribute(a, s.getAttribute(a));
    c.setAttribute('fill', fill);
    return c;
  };
  const band = (c, paint) => {
    c.setAttribute('stroke', paint);
    c.setAttribute('stroke-width', String(wide));
    c.setAttribute('stroke-linecap', 'square');
    return c;
  };
  const fill = getComputedStyle(s).fill;
  if (fill && fill !== 'none') {
    mask.appendChild(copy('white'));
    mask.appendChild(band(copy('none'), 'black'));
  }
  const reveal = band(copy('none'), 'white');
  reveal.setAttribute('class', 'draw-mask-stroke');
  reveal.style.strokeDasharray = drawDash(len);
  reveal.style.strokeDashoffset = String(len);
  mask.appendChild(reveal);
  s.after(mask);
  s.setAttribute('mask', `url(#${mask.id})`);
  s.setAttribute('data-draw-masked', '');
  // the dashes stay on, inline, where the draw CSS cannot reach them
  s.style.strokeDasharray = dashes;
  s.style.strokeDashoffset = '0';
  s._drawMask = reveal;
}

const MARKER_ATTRS = [
  ['marker-start', 'drawMarkerStart'],
  ['marker-mid', 'drawMarkerMid'],
  ['marker-end', 'drawMarkerEnd'],
];
function setMarkers(s, on) {
  for (const [attr, key] of MARKER_ATTRS) {
    if (!(key in s.dataset)) continue;
    // a marker that rides as a head is never put back: the head IS the marker
    if (s._drawHeads?.[key === 'drawMarkerEnd' ? 'end' : key === 'drawMarkerStart' ? 'start' : 'mid']) continue;
    if (on) s.setAttribute(attr, s.dataset[key]);
    else s.removeAttribute(attr);
  }
}

// ── the head that rides the tip ───────────────────────────────────────────

/** Only a shape whose geometry is a path can carry a head along it. */
const ridable = (s) => /^(path|line|polyline|polygon)$/i.test(s.tagName) && typeof s.getPointAtLength === 'function';

/** Attributes a `<marker>` may carry that its content inherits. */
const MARKER_PRESENTATION = ['fill', 'stroke', 'stroke-width', 'fill-opacity', 'stroke-opacity', 'opacity', 'color', 'style', 'class'];

/**
 * Turn the marker `attr` references into a head: a `<g class="draw-head">`
 * after the stroke holding a copy of the marker's content, scaled and offset
 * once the way the marker would be (markerUnits, viewBox, refX/refY), then
 * placed each frame by `placeHead`. Returns whether a head was built.
 */
function buildHead(s, attr, which) {
  const ref = s.getAttribute(attr);
  const idM = ref && /url\(\s*["']?#([^"')\s]+)["']?\s*\)/.exec(ref);
  if (!idM) return false;
  const svg = s.ownerSVGElement;
  const marker = svg?.querySelector(`[id="${CSS.escape(idM[1])}"]`) ?? document.getElementById(idM[1]);
  if (!marker || marker.tagName.toLowerCase() !== 'marker') return false;
  const num = (name, dflt) => { const v = parseFloat(marker.getAttribute(name)); return Number.isFinite(v) ? v : dflt; };
  const sw = parseFloat(getComputedStyle(s).strokeWidth) || 1;
  let scale = (marker.getAttribute('markerUnits') ?? 'strokeWidth') === 'userSpaceOnUse' ? 1 : sw;
  const vb = marker.viewBox?.baseVal;
  if (vb && vb.width > 0 && vb.height > 0) scale *= Math.min(num('markerWidth', 3) / vb.width, num('markerHeight', 3) / vb.height);
  const orient = (marker.getAttribute('orient') ?? '0').trim();
  const auto = orient === 'auto' || orient === 'auto-start-reverse';
  const head = document.createElementNS(SVG_NS, 'g');
  head.setAttribute('class', 'draw-head');
  head.setAttribute('aria-hidden', 'true');
  const inner = document.createElementNS(SVG_NS, 'g');
  inner.setAttribute('transform', `scale(${scale}) translate(${-num('refX', 0)} ${-num('refY', 0)})`);
  for (const a of MARKER_PRESENTATION) if (marker.hasAttribute(a)) inner.setAttribute(a, marker.getAttribute(a));
  const strokeColor = getComputedStyle(s).stroke;
  const fillColor = getComputedStyle(s).fill;
  for (const child of marker.children) {
    const clone = child.cloneNode(true);
    for (const el of [clone, ...clone.querySelectorAll('*')]) {
      el.removeAttribute('id'); // the original keeps its id; a copy with it would collide
      // a marker painted with the stroke it sits on takes that stroke's color
      for (const a of ['fill', 'stroke']) {
        const v = el.getAttribute(a);
        if (v === 'context-stroke') el.setAttribute(a, strokeColor);
        else if (v === 'context-fill') el.setAttribute(a, fillColor);
      }
    }
    inner.appendChild(clone);
  }
  head.appendChild(inner);
  head.style.visibility = 'hidden';
  s.after(head);
  // How far the head reaches behind and ahead of the point it is placed on,
  // along the tangent (#527): the reveal below clips it to the drawn length
  // until it is fully out. Measured from the marker's content once it is in
  // the document; a marker that cannot be measured is taken at its box.
  const refX = num('refX', 0);
  let back = refX * scale; let front = (num('markerWidth', 3) - refX) * scale;
  try {
    const box = inner.getBBox();
    if (box.width > 0) { back = (refX - box.x) * scale; front = (box.x + box.width - refX) * scale; }
  } catch { /* not rendered — the box stands */ }
  // the clip lives in the head's own placed coordinates: +x along the tangent,
  // the placed point at 0 — so it is the same rect whatever the path's bearing
  const clip = document.createElementNS(SVG_NS, 'clipPath');
  clip.setAttribute('id', `dl-head-clip-${++headClips}`);
  clip.setAttribute('clipPathUnits', 'userSpaceOnUse');
  const clipRect = document.createElementNS(SVG_NS, 'rect');
  clipRect.setAttribute('y', String(-CLIP_FAR)); clipRect.setAttribute('height', String(2 * CLIP_FAR));
  clip.appendChild(clipRect);
  head.appendChild(clip);
  s._drawHeads ??= {};
  s._drawHeads[which] = {
    el: head,
    // the stroke's own transform applies to the head too: they share a parent
    prefix: s.getAttribute('transform') ? `${s.getAttribute('transform')} ` : '',
    angle: auto ? null : (parseFloat(orient) || 0),
    reverse: orient === 'auto-start-reverse' && which === 'start',
    back, front, clipId: clip.id, clipRect,
  };
  // the marker itself leaves the stroke for good; the head stands in for it
  s.removeAttribute(attr);
  return true;
}

let headClips = 0;
const CLIP_FAR = 1e5;

/**
 * Reveal a head progressively (#527): with `d` units drawn, only the part of
 * the head that lies within the drawn length shows — so a Line Draw grows
 * out of a point, shaft and head as one silhouette, instead of a full-size
 * head standing on the origin on the first frame, and retreats into it on
 * the way back. The end head (placed on the tip, +x along the tangent) is
 * clipped to x ≥ −d while d is short of its reach behind the tip; a start
 * head (placed on the origin) to x ≤ d while short of its reach ahead — or,
 * pointing back along the path (`auto-start-reverse`), to x ≥ −d like the
 * end head. Once the head is fully out the clip goes, and the rendering is
 * exactly the riding head; at d = 0 there is no clip either, so print and
 * the overview, which force the stroke drawn, show the whole head.
 */
function revealHead(head, d, which) {
  const el = head.el;
  const behind = which === 'end' || head.reverse;
  const reach = behind ? head.back : head.front;
  if (!(d > 0) || d >= reach) { el.removeAttribute('clip-path'); return; }
  if (behind) { head.clipRect.setAttribute('x', String(-d)); head.clipRect.setAttribute('width', String(CLIP_FAR)); }
  else { head.clipRect.setAttribute('x', String(-CLIP_FAR)); head.clipRect.setAttribute('width', String(CLIP_FAR + d)); }
  el.setAttribute('clip-path', `url(#${head.clipId})`);
}

/**
 * The stroke's length, and the point `d` along it. A slide is prepared while
 * it is hidden, and some Chrome builds refuse both on a non-rendered shape
 * that is not a `<path>`: the shape's own attributes answer then
 * (stroke-geometry.js).
 */
/**
 * The dash a stroke draws by: one dash as long as the stroke, then a gap
 * twice as long. The gap must outrun the stroke: with a gap of just the
 * length, Chrome painted a speck where a closed rounded outline closes (the
 * pattern's next dash, though `getTotalLength()` says it is out of reach), on
 * a step not yet built (#1214). The CSS draw
 * (`.draw-stroke`) writes the same pattern from `--draw-len`.
 */
const drawDash = (len) => `${len} ${len * 2}`;

function strokeLength(s) {
  try { return s.getTotalLength(); } catch { return shapeLength(s); }
}
function pointAt(s, d) {
  try { return s.getPointAtLength(d); } catch { return pointAlong(s, d) ?? { x: 0, y: 0 }; }
}

/** The point and the tangent angle (degrees) at `d` along the stroke. */
function alongStroke(s, d, len) {
  const at = Math.max(0, Math.min(len, d));
  const p = pointAt(s, at);
  const a = pointAt(s, Math.max(0, at - 0.5));
  const b = pointAt(s, Math.min(len, at + 0.5));
  return { x: p.x, y: p.y, angle: Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI };
}

function placeHead(s, head, d, len) {
  const { x, y, angle } = alongStroke(s, d, len);
  const rot = head.angle ?? (angle + (head.reverse ? 180 : 0));
  head.el.setAttribute('transform', `${head.prefix}translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${rot.toFixed(2)})`);
}

/**
 * Set how much of the stroke is drawn, instantly: the dash offset, and the
 * heads — the end head on the tip, the start head at the start, both hidden
 * while nothing is drawn and the end head then parked at the far end, which
 * is where print and the overview (they force every stroke fully drawn) will
 * show it.
 */
function setDrawn(s, d, len) {
  drawnBy(s).style.strokeDashoffset = String(Math.max(0, len - d));
  s._drawnLen = d;
  const heads = s._drawHeads ?? {};
  const shown = d > 0;
  if (heads.end) {
    placeHead(s, heads.end, shown ? d : (s._drawFinal ?? len), len);
    revealHead(heads.end, d, 'end');
    heads.end.el.style.visibility = shown ? '' : 'hidden';
  }
  if (heads.start) {
    placeHead(s, heads.start, 0, len);
    revealHead(heads.start, d, 'start');
    heads.start.el.style.visibility = shown ? '' : 'hidden';
  }
}

/**
 * A drawn stroke whose geometry was just changed in write mode (a line's end
 * dragged, a box moved or resized: SVG_DIAGRAMS): what the draw made of it
 * follows. Its length is measured again, the copy its mask draws through
 * takes the new geometry, and its heads are placed again on the stroke as it
 * now is, as drawn as it was. Nothing for a shape that does not draw.
 */
export function refitStroke(s) {
  if (!s?.classList?.contains('draw-stroke')) return;
  const was = s._drawLen ?? 0;
  const len = strokeLength(s);
  if (!len) return;
  const drawn = s._drawnLen ?? was;
  s._drawLen = len;
  s.style.setProperty('--draw-len', String(Math.ceil(len)));
  const id = /url\(\s*["']?#([^"')\s]+)/.exec(s.getAttribute('mask') ?? '')?.[1];
  const mask = id ? s.ownerSVGElement?.querySelector(`[id="${CSS.escape(id)}"]`) : null;
  if (mask?.classList.contains('draw-mask')) {
    for (const c of mask.children) for (const a of GEOMETRY) if (s.hasAttribute(a)) c.setAttribute(a, s.getAttribute(a));
    if (s._drawMask) s._drawMask.style.strokeDasharray = drawDash(len);
  }
  if (!s._drawHeads) return;
  // the heads share the stroke's parent: its own transform is theirs too
  for (const h of Object.values(s._drawHeads)) h.prefix = s.getAttribute('transform') ? `${s.getAttribute('transform')} ` : '';
  // the frame loop draws it by a dash as long as the stroke (a restored authored dash pattern stays)
  if (drawnBy(s) !== s || !s.dataset.drawOrig) drawnBy(s).style.strokeDasharray = drawDash(len);
  setDrawn(s, drawn >= was - 0.5 ? len : Math.min(drawn, len), len);
}

/** CSS `ease` — cubic-bezier(.25, .1, .25, 1) — solved for progress `t`. */
function ease(t) {
  const bx = (u) => 3 * 0.25 * u * (1 - u) * (1 - u) + 3 * 0.25 * u * u * (1 - u) + u * u * u;
  const by = (u) => 3 * 0.1 * u * (1 - u) * (1 - u) + 3 * u * u * (1 - u) + u * u * u;
  let lo = 0; let hi = 1;
  for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (bx(m) < t) lo = m; else hi = m; }
  return by((lo + hi) / 2);
}

/**
 * The pace a stroke with stops draws at when the author names none: design
 * units per second. A 300 px stage takes a second — about what Keynote's
 * Line Draw gives a build — where the flat draw duration (660 ms, most of
 * it in the first quarter second) read as a swoosh rather than growth.
 */
const STOPS_SPEED = 300;

/**
 * How long a draw of `dist` path units takes, in ms: the CSS draw duration
 * (`--build-duration` × 2.2, read off the head so print, the overview,
 * `decklight-no-anim` and reduced motion zero it exactly as they zero the
 * stroke's own transition), or a pace in path units per second —
 * `data-draw-speed` when the author sets one, `STOPS_SPEED` for a stroke
 * that draws in stages — so a longer stage takes longer. The default pace
 * never goes below the flat duration: a short stage is a normal draw, not a
 * flicker. An explicit speed is the author's, exactly.
 */
function drawDuration(s, dist) {
  const probe = s._drawHeads?.end?.el ?? s._drawHeads?.start?.el ?? s._drawMask ?? s;
  const base = parseFloat(getComputedStyle(probe).transitionDuration) * 1000 || 0;
  if (!base) return 0;
  const speed = parseFloat(s.getAttribute('data-draw-speed'));
  if (speed > 0) return dist / speed * 1000;
  if (s._drawStops) return Math.max(base, dist / STOPS_SPEED * 1000);
  return base;
}

/**
 * Draw the stroke to `target` path units: instantly when animation is off,
 * else over the draw duration from wherever it is now — a build reversed
 * mid-draw retracts from the tip's current position, no snap — with the
 * heads riding every frame. `onDone` runs when the target is reached.
 */
function driveDraw(s, target, len, onDone) {
  const from = s._drawnLen ?? 0;
  if (s._drawAnim) { cancelFrame(s._drawAnim); s._drawAnim = null; }
  const dur = drawDuration(s, Math.abs(target - from));
  if (!dur || from === target) { setDrawn(s, target, len); onDone?.(); return; }
  // the heads show for the whole trip, including a retract that ends hidden
  for (const h of Object.values(s._drawHeads ?? {})) h.el.style.visibility = '';
  if (from === 0 && s._drawHeads?.end) placeHead(s, s._drawHeads.end, 0, len);
  const t0 = performance.now();
  const tick = (now) => {
    const f = Math.min(1, (now - t0) / dur);
    const d = from + (target - from) * ease(f);
    if (f < 1) {
      drawnBy(s).style.strokeDashoffset = String(Math.max(0, len - d));
      s._drawnLen = d;
      for (const [which, h] of Object.entries(s._drawHeads ?? {})) { placeHead(s, h, which === 'end' ? d : 0, len); revealHead(h, d, which); }
      s._drawAnim = nextFrame(tick);
    } else {
      s._drawAnim = null;
      setDrawn(s, target, len);
      onDone?.();
    }
  };
  s._drawAnim = nextFrame(tick);
}

const strokeLen = (s) => s._drawLen ?? (parseFloat(s.style.getPropertyValue('--draw-len')) || 0);

/**
 * The next frame — by requestAnimationFrame when the browser paints, by a
 * timer when it does not: headless Chrome under a virtual-time budget (every
 * render this project makes) advances timers but never begins a frame, and a
 * draw that waited on one would never finish. Whichever fires first runs the
 * tick; the other is a no-op. Returns a handle `cancelFrame` takes.
 */
function nextFrame(fn) {
  const h = { done: false, raf: 0, timer: 0 };
  const once = () => { if (h.done) return; h.done = true; fn(performance.now()); };
  h.raf = requestAnimationFrame(once);
  h.timer = setTimeout(once, 40);
  return h;
}
function cancelFrame(h) {
  if (!h) return;
  h.done = true;
  cancelAnimationFrame(h.raf);
  clearTimeout(h.timer);
}

/**
 * Sync draw completion state: restore an authored stroke-dasharray after the
 * draw animation (inline styles beat the draw CSS once the step is done), and
 * attach stashed markers only when the stroke has fully drawn — a marker is
 * not part of the dash pattern and would otherwise sit at the endpoint before
 * the line reaches it. Both are cleared again when the step returns to
 * pending, so un-building re-arms the draw. A stroke with a riding head is
 * driven here rather than by the CSS transition (`driveDraw`).
 */
function syncDrawRestore(el, state) {
  for (const s of el.querySelectorAll('.draw-stroke')) syncStroke(s, state);
  if (el.matches?.('.draw-stroke')) syncStroke(el, state);
}

function syncStroke(s, state) {
  const orig = s.dataset.drawOrig;
  const hasMarkers = MARKER_ATTRS.some(([, key]) => key in s.dataset);
  if (s._drawHeads) {
    const len = strokeLen(s);
    if (state === 'pending') {
      if (orig) s.style.strokeDasharray = drawDash(len);
      setMarkers(s, false);
      driveDraw(s, 0, len);
    } else {
      driveDraw(s, len, len, () => {
        if (orig) { s.style.strokeDasharray = orig; s.style.strokeDashoffset = '0'; }
        setMarkers(s, true);
      });
    }
    return;
  }
  if (!orig && !hasMarkers) return;
  if (state === 'done') {
    if (orig) { s.style.strokeDasharray = orig; s.style.strokeDashoffset = '0'; }
    setMarkers(s, true);
  } else if (state === 'pending') {
    s.style.removeProperty('stroke-dasharray');
    s.style.removeProperty('stroke-dashoffset');
    setMarkers(s, false);
  } else {
    // current: let the CSS dash-offset animation run (a stroke whose authored
    // dasharray does not dash gets it back on completion; a dashed one never
    // comes here, it draws through its mask).
    s.style.removeProperty('stroke-dasharray');
    s.style.removeProperty('stroke-dashoffset');
    setMarkers(s, false);
    const restore = () => {
      if (s.closest('.build-step')?.getAttribute('data-build-state') !== 'pending') {
        if (orig) { s.style.strokeDasharray = orig; s.style.strokeDashoffset = '0'; }
        setMarkers(s, true);
      }
    };
    const dur = parseFloat(getComputedStyle(s).transitionDuration) || 0;
    if (dur === 0) {
      // transitions disabled (print, reduced-motion): restore synchronously
      restore();
    } else {
      s.addEventListener('transitionend', restore, { once: true });
      setTimeout(restore, dur * 1000 + 150); // safety net if the event is lost
    }
  }
}

// ── one stroke, several build steps (data-draw-stops) ─────────────────────

/**
 * `data-draw-stops="347 542 767"` — path lengths, or fractions of the total
 * when every value is ≤ 1 (or written with `%`) — turns one stroke into as
 * many build steps: step k draws to stop k, the head riding each stage, a
 * reversed build retracting stage by stage. It is a build provider like any
 * other (BUILD_PROVIDER_API): `apply(k)` is idempotent, so a deep link or
 * back-nav lands on the right stop, instantly under `decklight-no-anim`.
 */
export function parseDrawStops(attr, len) {
  const raw = String(attr ?? '').trim().split(/[\s,]+/).filter(Boolean);
  const nums = raw.map((t) => (t.endsWith('%') ? parseFloat(t) / 100 : parseFloat(t)));
  if (!nums.length || nums.some((n) => !Number.isFinite(n) || n < 0)) return [];
  const fractions = raw.some((t) => t.endsWith('%')) || nums.every((n) => n <= 1);
  return nums.map((n) => Math.min(len, fractions ? n * len : n));
}

function drawStopsProvider(s) {
  if (!ridable(s) || !prepareStroke(s)) return null;
  const len = strokeLen(s);
  const stops = parseDrawStops(s.getAttribute('data-draw-stops'), len);
  if (!stops.length) return null;
  if (!s._drawHeads) {
    // no marker to ride, but the stages are still the frame loop's to draw
    s.style.transition = 'none';
    drawnBy(s).style.strokeDasharray = drawDash(len);
    s._drawHeads = {};
    setDrawn(s, 0, len);
  }
  s._drawFinal = stops[stops.length - 1];
  s._drawStops = true; // paced by length, not the flat duration (drawDuration)
  setDrawn(s, 0, len);
  return {
    count: stops.length,
    apply(k) {
      const target = k > 0 ? stops[Math.min(k, stops.length) - 1] : 0;
      const orig = s.dataset.drawOrig;
      if (orig && target < len) s.style.strokeDasharray = drawDash(len);
      driveDraw(s, target, len, () => {
        if (orig && target >= len) { s.style.strokeDasharray = orig; s.style.strokeDashoffset = '0'; }
      });
    },
    label: (i) => `draw to stop ${i}`,
  };
}

/**
 * Scan one slide. Returns a record:
 *   { steps: [{kind:'dom', el, container} | {kind:'provider', provider, el, sub}],
 *     groups: [[stepIdx…]…], providers: [{el, provider, first, count}] }
 */
export function scanSlide(section) {
  // Connectors are routed to the nodes they join before a draw measures
  // them (SVG_DIAGRAMS), so a connector that draws draws where it goes; one
  // already prepared (a rescan after a node moved) is fitted to its new geometry
  for (const w of routeConnectors(section)) refitStroke(w);
  const steps = [];
  const items = []; // {key, explicit} parallel to steps
  const claimed = new Set();
  let auto = 0;

  const push = (step, orderAttr) => {
    steps.push(step);
    // a DOM step marked data-build-with arrives with the step before it (BUILD_AUTHORING)
    items.push(orderItem(orderAttr, auto, step.kind === 'dom' && step.el.hasAttribute('data-build-with')));
    auto++;
  };

  const walker = document.createTreeWalker(section, NodeFilter.SHOW_ELEMENT);
  for (let el = walker.nextNode(); el; el = walker.nextNode()) {
    if (claimed.has(el)) continue;
    let provider = providerRegistry.get(el);
    // a stroke that draws in stages (#522) is a provider of its own making
    if (!provider && el.hasAttribute('data-draw-stops')) {
      provider = drawStopsProvider(el);
      if (provider) registerProvider(el, provider);
    }
    if (provider) {
      // a provider element carrying data-build-order gives its steps the keys
      // N, N+1, … so a DOM step sharing one advances with that step (#524)
      const base = orderBase(el);
      for (let sub = 0; sub < provider.count; sub++) {
        push({ kind: 'provider', provider, el, sub }, base === null ? null : String(base + sub));
      }
      // provider element subtree is opaque to further build scanning
      el.querySelectorAll('*').forEach((d) => claimed.add(d));
      continue;
    }
    if (!el.hasAttribute('data-build')) continue;
    const style = el.getAttribute('data-build') || 'fade';
    if (isContainer(el)) {
      const claim = (container, style) => {
        for (const child of stepSource(container)) {
          claimed.add(child);
          // a claimed child's own subtree is not re-scanned for builds
          child.querySelectorAll('[data-build]').forEach((d) => claimed.add(d));
          // a child stroke drawing in stages contributes its stops, not one step
          if (child.hasAttribute('data-draw-stops')) {
            const stops = providerRegistry.get(child) ?? drawStopsProvider(child);
            if (stops) {
              registerProvider(child, stops);
              const base = orderBase(child);
              for (let sub = 0; sub < stops.count; sub++) push({ kind: 'provider', provider: stops, el: child, sub }, base === null ? null : String(base + sub));
              continue;
            }
          }
          const childStyle = child.getAttribute('data-build') || style;
          // a diagram's group that builds (SVG_DIAGRAMS, groups): its members
          // are steps of their own, as if they stood where it stands; "all at
          // once" (data-build-self) makes it one step, and a group without
          // data-build is one step, as any <g> is
          if (isBuildingGroup(child)) { claim(child, childStyle); continue; }
          markStep(child, childStyle);
          push({ kind: 'dom', el: child, container }, child.getAttribute('data-build-order'));
        }
        container.setAttribute('data-build-container', '');
      };
      claim(el, style);
    } else {
      markStep(el, style);
      push({ kind: 'dom', el, container: null }, el.getAttribute('data-build-order'));
    }
  }

  const groups = computeGroups(items);

  // provider bookkeeping: first group index covering each provider
  const providers = [];
  const seen = new Map();
  steps.forEach((s, i) => {
    if (s.kind !== 'provider') return;
    if (!seen.has(s.provider)) {
      const rec = { el: s.el, provider: s.provider, stepIdxs: [] };
      seen.set(s.provider, rec);
      providers.push(rec);
    }
    seen.get(s.provider).stepIdxs.push(i);
  });

  return { steps, groups, providers };
}

/**
 * Apply build state for `step` groups revealed (0 = nothing).
 * Idempotent; providers are called with their own revealed count.
 */
export function applyBuildState(record, step) {
  const revealedSteps = new Set();
  record.groups.forEach((group, g) => {
    for (const idx of group) if (g < step) revealedSteps.add(idx);
  });
  const currentGroup = step > 0 ? record.groups[step - 1] ?? [] : [];
  const currentSet = new Set(currentGroup);

  const touchedContainers = new Set();
  record.steps.forEach((s, i) => {
    if (s.kind !== 'dom') return;
    const state = currentSet.has(i) ? 'current' : revealedSteps.has(i) ? 'done' : 'pending';
    s.el.setAttribute('data-build-state', state);
    const style = s.el.getAttribute('data-build-style');
    if (style === 'draw') syncDrawRestore(s.el, state);
    // a token along a wire (BUILD_ENTRANCES, travel): its end state now, its trip when it has just arrived
    else if (style === 'travel') syncTravel(s.el, state);
    if (s.container) touchedContainers.add(s.container);
  });
  // highlight style: container dims siblings while one step is current
  for (const c of touchedContainers) {
    const hasCurrentHl = !!c.querySelector(':scope [data-build-style="highlight"][data-build-state="current"]');
    c.classList.toggle('has-current-highlight', hasCurrentHl);
  }

  for (const p of record.providers) {
    const k = p.stepIdxs.filter((i) => revealedSteps.has(i) || currentSet.has(i)).length;
    if (p._last !== k) {
      p._last = k;
      p.provider.apply(k);
    }
    // its last step shown and a later build come since: its walk is behind
    // the slide now (a line walk that ends lit lifts its dimming, CODE_AND_MATH)
    const past = k === p.stepIdxs.length && !p.stepIdxs.some((i) => currentSet.has(i));
    if (p.provider.past && p._past !== past) {
      p._past = past;
      p.provider.past(past);
    }
  }
}

/**
 * Take a slide's build marks off (the classes and states scanSlide put on its
 * steps), so a scan after an edit in place counts the steps the file has now:
 * an element whose build was taken off is not left waiting. Not for a draw
 * build, whose strokes carry more than marks: a change to one reloads.
 */
export function clearBuildMarks(section) {
  for (const el of section.querySelectorAll('.build-step, [data-build-container], .has-current-highlight')) {
    el.classList.remove('build-step', 'has-current-highlight');
    el.removeAttribute('data-build-state');
    el.removeAttribute('data-build-style');
    el.removeAttribute('data-build-container');
  }
}

/**
 * How many clicks of slide `record` show `node` whole (PRESENTING_EDITING):
 * the last group holding a step that is the node, holds it, or sits inside it
 * (a list's points), plus one; 0 when none does, so the node is there from
 * the start. What write mode steps the slide to when a waiting element is
 * selected, or has just been given a build.
 */
export function stepShowing(record, node) {
  let need = 0;
  record?.groups?.forEach((group, g) => {
    for (const i of group) {
      const el = record.steps[i]?.el;
      if (el && (el === node || el.contains?.(node) || node?.contains?.(el))) need = Math.max(need, g + 1);
    }
  });
  return need;
}

/** How long a speaker-view step label runs: an element's text and a provider's label alike. */
export const STEP_LABEL_MAX = 60;

/** Speaker-view step labels for a slide record: plain text, cut at STEP_LABEL_MAX. */
export function stepLabels(record) {
  const cut = (t) => String(t ?? '').trim().replace(/\s+/g, ' ').slice(0, STEP_LABEL_MAX);
  return record.groups.map((group) => {
    const s = record.steps[group[0]];
    if (s.kind === 'provider') {
      const sub = s.sub;
      return (s.provider.label ? cut(s.provider.label(sub + 1)) : '') || 'step';
    }
    if (s.el.getAttribute('data-build-style') === 'travel') return cut(`travel · ${travelLabel(s.el)}`);
    return cut(s.el.textContent) || s.el.tagName.toLowerCase();
  });
}
