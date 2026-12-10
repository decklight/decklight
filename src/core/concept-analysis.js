// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { injectedIn } from './pick.js';

export const NAME = /^[a-z][a-z0-9-]{0,40}$/i;

/** Every concept the deck carries: `[{ name, shapes }]`, document order, names configured but unused last. */
export function conceptsOn(stage, concepts = {}) {
  const seen = new Map();
  stage.querySelectorAll('svg [data-concept]').forEach((el) => {
    const name = el.getAttribute('data-concept');
    if (!name || !NAME.test(name)) return;
    seen.set(name, (seen.get(name) ?? 0) + 1);
  });
  for (const name of Object.keys(concepts)) if (!seen.has(name)) seen.set(name, 0);
  return [...seen].map(([name, shapes]) => ({ name, shapes }));
}

// ── shapes and their labels: what "the same box" means across slides ──────

const SHAPES = 'rect, circle, ellipse, polygon, path';
// not a shape an author drew: SVG plumbing, the draw build's injected pieces,
// and whatever the runtime GENERATES (a chart, a terminal cast), which is
// nowhere in the file to be given an attribute — nor what a slide template
// drew, tested against the svg (a slot container above it holds the author's)
const NOT_A_SHAPE = 'defs, marker, clipPath, mask, pattern, symbol, .draw-head, .draw-mask, .travel-token, .chart, .terminal';

/** Is `el` a shape an author drew, one a concept can be attached to? */
export const isAuthoredShape = (el) => !el.closest(NOT_A_SHAPE) && !injectedIn(el, el.closest('svg'));

/** Every drawn shape in a diagram an author wrote on the deck's slides, document order. */
export function diagramShapes(stage) {
  return [...stage.querySelectorAll(':scope > section svg')].flatMap((svg) => [...svg.querySelectorAll(SHAPES)])
    .filter(isAuthoredShape);
}

/** The element that gives `shape` its concept (itself or a group in its diagram), or null. */
export function conceptHolder(shape) {
  const svg = shape.closest('svg');
  const holder = shape.closest('[data-concept]');
  return holder && holder !== svg && svg?.contains(holder) ? holder : null;
}
export const conceptNameOf = (shape) => conceptHolder(shape)?.getAttribute('data-concept') || null;

const num = (v) => { const n = parseFloat(String(v ?? '').trim().split(/[\s,]+/)[0]); return Number.isFinite(n) ? n : null; };
/** A shape's box from its own attributes: no layout read, so a slide not on screen answers too. */
function attrBox(el) {
  const a = (n) => num(el.getAttribute(n));
  switch (el.tagName.toLowerCase()) {
    case 'rect': return a('width') !== null && a('height') !== null ? { x: a('x') ?? 0, y: a('y') ?? 0, w: a('width'), h: a('height') } : null;
    case 'circle': return a('r') !== null ? { x: (a('cx') ?? 0) - a('r'), y: (a('cy') ?? 0) - a('r'), w: 2 * a('r'), h: 2 * a('r') } : null;
    case 'ellipse': return a('rx') !== null && a('ry') !== null ? { x: (a('cx') ?? 0) - a('rx'), y: (a('cy') ?? 0) - a('ry'), w: 2 * a('rx'), h: 2 * a('ry') } : null;
    default: return null;
  }
}
/** Where a label is written: its x/y, or its first tspan's. */
function textPoint(t) {
  const first = t.querySelector('tspan');
  const x = num(t.getAttribute('x')) ?? num(first?.getAttribute('x'));
  const y = num(t.getAttribute('y')) ?? num(first?.getAttribute('y'));
  return x === null || y === null ? null : { x, y };
}
export const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * The words written on `shape`, the way a person reads "the Agent box": the
 * text in the shape's own group when it is the group's one shape, else the
 * labels of its diagram whose anchor falls inside its box, else the label
 * written right after it. '' when it carries none.
 */
export function shapeLabel(shape) {
  const parent = shape.parentElement;
  if (!parent) return '';
  const texts = (from) => [...from.children].filter((c) => c.tagName.toLowerCase() === 'text');
  if (parent.tagName.toLowerCase() === 'g' && [...parent.children].filter((c) => c.matches(SHAPES)).length === 1) {
    const words = clean(texts(parent).map((t) => t.textContent).join(' '));
    if (words) return words;
  }
  const box = attrBox(shape);
  if (box) {
    const inside = texts(parent).filter((t) => {
      const p = textPoint(t);
      return p && p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;
    });
    if (inside.length) return clean(inside.map((t) => t.textContent).join(' '));
  }
  const next = shape.nextElementSibling;
  return next?.tagName.toLowerCase() === 'text' ? clean(next.textContent) : '';
}
const sameLabel = (a, b) => !!a && a.toLowerCase() === b.toLowerCase();
const slideOf = (el) => {
  const sec = el.closest('section');
  return sec ? [...sec.parentElement.children].filter((c) => c.tagName === 'SECTION').indexOf(sec) + 1 : 0;
};

/**
 * The shapes elsewhere on the deck that read the same as `shape` (its label,
 * whatever the case) and are not already the `name` concept. What "attach the
 * look-alikes too" offers: a concept is a recurring idea, and the way a person
 * sees one recur is by the words on the box.
 */
export function lookAlikes(stage, shape, name) {
  const label = shapeLabel(shape);
  if (!label) return [];
  return diagramShapes(stage).filter((s) => s !== shape && conceptNameOf(s) !== name && sameLabel(shapeLabel(s), label));
}

/** A concept name from a label: `Rate limiter` → `rate-limiter`. Null when nothing usable is left. */
export function conceptNameFor(label) {
  const slug = clean(label).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 41).replace(/-+$/, '');
  if (!slug) return null;
  return NAME.test(slug) ? slug : NAME.test(`c-${slug}`.slice(0, 41)) ? `c-${slug}`.slice(0, 41) : null;
}

/**
 * Labels worth a concept (SVG_DIAGRAMS): the same words on boxes on two or
 * more slides, painted in two or more colours, and not all one concept
 * already. `[{ label, name, shapes, slides, colours }]`, the most slides
 * first. `paintOf` reads a shape's fill (the computed one in a page).
 */
export function conceptSuggestions(stage, { paintOf = (el) => getComputedStyle(el).fill } = {}) {
  const by = new Map();
  for (const shape of diagramShapes(stage)) {
    const label = shapeLabel(shape);
    if (!label || label.length > 40 || !/\p{L}/u.test(label)) continue;
    const key = label.toLowerCase();
    if (!by.has(key)) by.set(key, { label, shapes: [] });
    by.get(key).shapes.push(shape);
  }
  const out = [];
  for (const { label, shapes } of by.values()) {
    const slides = [...new Set(shapes.map(slideOf))].filter(Boolean).sort((a, b) => a - b);
    if (slides.length < 2) continue;
    const concepts = new Set(shapes.map(conceptNameOf));
    if (concepts.size === 1 && !concepts.has(null)) continue;      // one concept already
    const colours = new Set(shapes.map((s) => paintOf(s)).filter((c) => c && c !== 'none')).size;
    if (colours < 2) continue;
    const name = [...concepts].find(Boolean) ?? conceptNameFor(label);
    if (!name) continue;
    out.push({ label, name, shapes, slides, colours });
  }
  return out.sort((a, b) => b.slides.length - a.slides.length || a.slides[0] - b.slides[0]);
}

/**
 * The suggestions, stamped on the deck's root for a headless reader (`decklight
 * check` reads the print view's DOM, the way it reads `data-overflow`):
 * `data-concept-hints="<label>~<slides>~<name>~<colours>|…"`, the label
 * URI-encoded so no separator or quote can appear in it.
 */
export function markConceptHints(root, stage) {
  const hints = conceptSuggestions(stage);
  if (!hints.length) { root.removeAttribute('data-concept-hints'); return; }
  root.setAttribute('data-concept-hints', hints.map((h) => [encodeURIComponent(h.label), h.slides.join(','), h.name, h.colours].join('~')).join('|'));
}

/** Boxes drawn over `els` (SVG takes no CSS outline), each where its shape is on screen. */
