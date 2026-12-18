// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * A design system's drawing rules, measured on the slide (SPEC
 * DESIGN_SYSTEM_RULES).
 *
 * `off-role` holds a deck's colours to its brand by reading the file. The
 * rest of what a brand reviewer sees cannot be read there: a weight is what
 * the cascade makes it, and an SVG corner of `rx="9"` is 13 px or 30 px on
 * the slide depending on how far its diagram is scaled. So this is measured
 * where it is drawn, on the laid-out slide, against the rules the design
 * system states (`shared/design-system-rules.mjs`), in the frame pixels the
 * rules are written in.
 *
 * One measurement, three readers, as for density.js. In `?print` the runtime
 * marks each slide `data-drawing="…"` so `decklight check` reads it off the
 * render; the deck's own Check deck… panel lists the same findings, live;
 * and its quick fixes are built from the same items (`edit`, with where in
 * the file each element is).
 *
 * ONLY THE DECK'S OWN VALUES. A value is reported when the deck wrote it: a
 * `style` attribute, an SVG presentation attribute, a rule in a stylesheet
 * of the deck's own, or a `<b>`/`<strong>` nothing redraws. What the runtime,
 * the theme or the design system sets is not the deck's to fix: the gate
 * holds the design system and its themes to the same rules.
 *
 * A deck with no design system, or one whose design system states no rules,
 * costs nothing: `heldRules` is empty and nothing below runs.
 */

import { pageDesignSystems, authoredTop, authoredIndex } from './design-system.js';
import { localBox, toRoot, boxThrough, outsideDrawing, svgOf } from './connectors.js';
import {
  ALIGN_SLACK, DECK_WIDTH, DRAWING_RULES, RULE_SLACK, RULES_FRAME_WIDTH,
  drawingMessage, encodeDrawing, framePerUnit, isPillCorner, nearestWeight, px, weightNumber, withinLimit,
} from '../../shared/design-system-rules.mjs';

/** What is not the deck's drawing: notes, code, math, charts, terminal casts, and what the engine put on the slide. */
const SKIP = 'aside, script, style, template, pre, code, math, canvas, .chart, [data-chart], .terminal, '
  + '.slide-bg, .decklight-hero-logo, .decklight-steps, nav.steps, .draw-head, .draw-mask, .travel-token';
/** A picture is not a box: its corners are Picture ▸ Corners' (PRESENTING_EDITING). */
const MEDIA = 'img, video, picture, iframe, object, embed';
/** A stylesheet that is the runtime's, a theme's, a design system's or a font's: never the deck's own. */
const NOT_THE_DECKS = '[data-decklight-runtime], [data-theme], [data-theme-added], [data-design-system], '
  + '[data-design-system-palette], [data-design-system-theme], [data-font], [data-font-preview], [data-generated], [data-custom]';
const NOT_THE_DECKS_HREF = /(?:^|\/)decklight(?:\.min)?\.css(?:[?#]|$)|\/themes\/[^/?#]+\.css|decklight-(?:design-system|theme|font)\//;
const SVG_NS = 'http://www.w3.org/2000/svg';
const BOXES = 'rect, polygon, circle, ellipse';
const RADII = ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'];
const SIDES = ['top', 'right', 'bottom', 'left'];
const BORDER_WIDTHS = SIDES.map((s) => `border-${s}-width`);

const tagOf = (el) => String(el?.tagName ?? '').toLowerCase();
const isSvg = (el) => el?.namespaceURI === SVG_NS;
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

/** A design system's rules as the page was told them, held to their shape: what is not a rule is no rule. */
function cleanRules(r) {
  if (!r || typeof r !== 'object') return null;
  const rules = {
    frameWidth: finite(r.frameWidth) && r.frameWidth > 0 ? r.frameWidth : RULES_FRAME_WIDTH,
    weights: Array.isArray(r.weights) && r.weights.length && r.weights.every(finite) ? r.weights : null,
    radius: finite(r.radius) && r.radius >= 0 ? r.radius : null,
    stroke: finite(r.stroke) && r.stroke >= 0 ? r.stroke : null,
    shadow: r.shadow === 'none' ? 'none' : null,
    box: typeof r.box === 'string' && /^-?[A-Za-z_][\w-]*$/.test(r.box) ? r.box : null,
  };
  return rules.weights || rules.radius !== null || rules.stroke !== null || rules.shadow || rules.box ? rules : null;
}

/**
 * The rules this deck is held to: `[{ who, rules }]`, one per design system
 * that states any. None when `"brandThemesOnly": false` stands the brand
 * down for the deck, as it does `off-role` (DESIGN_SYSTEM_ROLES).
 */
export function heldRules(config = {}, systems = pageDesignSystems()) {
  if (config?.brandThemesOnly === false) return [];
  const out = [];
  for (const sys of systems.values()) {
    const rules = cleanRules(sys.rules);
    if (rules) out.push({ who: sys.name, rules });
  }
  return out;
}

// ── whose value is it ───────────────────────────────────────────────────────

function isDeckSheet(sheet) {
  const owner = sheet.ownerNode;
  if (!owner || owner.nodeType !== 1 || owner.matches(NOT_THE_DECKS)) return false;
  return !(tagOf(owner) === 'link' && NOT_THE_DECKS_HREF.test(sheet.href ?? owner.getAttribute('href') ?? ''));
}

/** Every style rule of the deck's own stylesheets, flattened through `@media` and the like. */
export function deckStyleRules(doc = document) {
  const out = [];
  const walk = (list) => {
    for (const r of list) {
      if (r.selectorText && r.style) out.push(r);
      if (r.cssRules?.length) { try { walk(r.cssRules); } catch { /* not ours to read */ } }
    }
  };
  for (const sheet of doc.styleSheets ?? []) {
    if (!isDeckSheet(sheet)) continue;
    try { walk(sheet.cssRules); } catch { /* another origin's: it cannot be read, so it is not judged */ }
  }
  return out;
}

const matches = (el, selector) => { try { return el.matches(selector); } catch { return false; } };

/**
 * Which of the deck's own sources sets one of `props` on `el`, in cascade
 * order: `'style'` (its `style` attribute), `'sheet'` (a rule of the deck's
 * stylesheets), `'attr'` (an SVG presentation attribute among `attrs`), or
 * null when the deck sets none of them here.
 */
function setBy(el, props, attrs, deckRules) {
  if (props.some((p) => el.style?.getPropertyValue(p))) return 'style';
  if (deckRules.some((r) => props.some((p) => r.style.getPropertyValue(p)) && matches(el, r.selectorText))) return 'sheet';
  if (isSvg(el) && attrs.some((a) => el.hasAttribute(a))) return 'attr';
  return null;
}

/**
 * Where an INHERITED property's value on `el` comes from, when it is the
 * deck's: `{ by, el }` for the nearest element up the tree where the deck
 * sets it. Null as soon as the value changes at an element where the deck
 * set nothing: the theme, the runtime or the design system did.
 */
function inheritedSource(el, prop, deckRules, { tags = null } = {}) {
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    const by = setBy(n, [prop], [prop], deckRules);
    if (by) return { by, el: n };
    if (tags && !isSvg(n) && tags.test(n.tagName)) return { by: 'tag', el: n };
    const p = n.parentElement;
    if (!p || getComputedStyle(n).getPropertyValue(prop) !== getComputedStyle(p).getPropertyValue(prop)) return null;
  }
  return null;
}

// ── saying it ───────────────────────────────────────────────────────────────

const quote = (text, max = 24) => {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t ? `“${t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t}”` : '';
};
/** `<rect>`, or `.callout` for an HTML box that has a class of the deck's. */
function nameOf(el) {
  const cls = !isSvg(el) && typeof el.className === 'string' ? el.className.trim().split(/\s+/).find((c) => c && !/^(?:active|leaving|build|built|current)$/.test(c)) : null;
  return cls ? `.${cls}` : `<${tagOf(el)}>`;
}
/** Where a value came from, as the finding says it. */
function sourceSaid(src, attr, value) {
  if (src.by === 'style') return `style on ${nameOf(src.el)}`;
  if (src.by === 'attr') return `${attr}="${value ?? src.el.getAttribute(attr) ?? ''}" on <${tagOf(src.el)}>`;
  if (src.by === 'tag') return `<${tagOf(src.el)}>`;
  return 'the deck\'s <style>';
}
const scaleSaid = (scale) => (Math.abs(scale - 1) > 0.01 ? `, scaled ${px(scale)}×` : '');

// ── measuring ───────────────────────────────────────────────────────────────

/** How many deck units one unit of `svg`'s own coordinates comes out as: its viewBox fitted to its box. */
function viewScale(svg, stageScale) {
  const vb = svg.viewBox?.baseVal;
  let w = svg.clientWidth; let h = svg.clientHeight;
  if (!(w > 0 && h > 0)) { const r = svg.getBoundingClientRect(); w = r.width / stageScale; h = r.height / stageScale; }
  if (!vb || !(vb.width > 0 && vb.height > 0) || !(w > 0 && h > 0)) return 1;
  const sx = w / vb.width; const sy = h / vb.height;
  return /^none/.test(svg.getAttribute('preserveAspectRatio') ?? '') ? Math.sqrt(sx * sy) : /slice/.test(svg.getAttribute('preserveAspectRatio') ?? '') ? Math.max(sx, sy) : Math.min(sx, sy);
}
/** How many deck units one of `el`'s own units comes out as, through its svg and every `transform` down to it. */
function unitScale(el, stageScale) {
  const svg = svgOf(el);
  if (!svg) return 1;
  const m = toRoot(el, svg);
  return viewScale(svg, stageScale) * Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
}

/** The elements of `sec` that are the deck's drawing: nothing skipped, nothing a template brought, nothing undrawn. */
function* drawn(sec) {
  const walk = function* (parent) {
    for (const el of parent.children) {
      if (el.matches(SKIP)) continue;
      if (isSvg(el) && tagOf(el) !== 'svg' && outsideDrawing(el)) continue;
      if (!el.hasAttribute('data-ds-injected')) yield el;
      yield* walk(el);
    }
  };
  yield* walk(sec);
}

/** The words a shape carries: the first label that sits in it, for naming it. */
const labelIn = (box, labels) => labels.find((l) => l.holder === box)?.text ?? '';

/**
 * What `sec` draws outside `held.rules`: `[{ rule, level, message, items }]`,
 * in the order DRAWING_RULES lists them. Each item is `{ el, said, edit? }`:
 * the element, what the finding says of it, and, when a quick fix can
 * rewrite it, `edit: { el, kind: 'attr' | 'style', name, value }`.
 * `deckWidth` is the stage's design width in deck units.
 */
export function slideDrawing(sec, held, { deckWidth = DECK_WIDTH, deckRules = deckStyleRules(sec.ownerDocument) } = {}) {
  const { who, rules } = held;
  const k = framePerUnit(rules, deckWidth);
  const box = sec.getBoundingClientRect();
  if (!(box.width > 0) || !(sec.offsetWidth > 0)) return [];   // not laid out: nothing to measure
  const stageScale = box.width / sec.offsetWidth;
  const found = { 'type-weight': new Map(), 'box-radius': new Map(), 'box-stroke': new Map(), 'box-shadow': new Map(), 'box-align': new Map(), 'box-component': new Map() };
  const els = [...drawn(sec)];

  // the boxes of its diagrams and the labels on them: who sits in what (box-align, box-component, and a box's name)
  const labels = [];
  const shapes = [];
  for (const svg of els.filter((el) => tagOf(el) === 'svg' && !svgOf(el))) {
    const inSvg = els.filter((el) => svgOf(el) === svg);
    const boxes = inSvg.filter((el) => /^(?:rect|polygon)$/.test(tagOf(el))).map((el) => {
      const local = localBox(el);
      const cs = getComputedStyle(el);
      return local && local.w > 0 && local.h > 0 && (cs.fill !== 'none' || cs.stroke !== 'none') ? { el, svg, box: boxThrough(toRoot(el, svg), local) } : null;
    }).filter(Boolean);
    shapes.push(...boxes);
    for (const text of inSvg.filter((el) => tagOf(el) === 'text' && el.textContent.trim())) {
      const local = localBox(text);
      if (!local) continue;
      const b = boxThrough(toRoot(text, svg), local);
      const holders = boxes.filter((s) => b.x >= s.box.x - 0.5 && b.y >= s.box.y - 0.5 && b.x + b.w <= s.box.x + s.box.w + 0.5 && b.y + b.h <= s.box.y + s.box.h + 0.5)
        .sort((p, q) => p.box.w * p.box.h - q.box.w * q.box.h);
      labels.push({ el: text, svg, box: b, holder: holders[0]?.el ?? null, shape: holders[0] ?? null, text: text.textContent });
    }
  }
  const named = (el) => { const q = quote(isSvg(el) ? labelIn(el, labels) : el.textContent); return q ? `${nameOf(el)} ${q}` : nameOf(el); };

  // ── type-weight: text at a weight the brand does not draw
  if (rules.weights) {
    const walker = sec.ownerDocument.createTreeWalker(sec, 4 /* NodeFilter.SHOW_TEXT */);
    const seen = new Set();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || seen.has(el) || !node.textContent.trim()) continue;
      seen.add(el);
      if (el === sec || el.hasAttribute('data-ds-injected') || el.closest(SKIP) || (isSvg(el) && outsideDrawing(el)) || !el.getClientRects().length) continue;
      const w = Math.round(parseFloat(getComputedStyle(el).fontWeight));
      if (!Number.isFinite(w) || rules.weights.includes(w)) continue;
      const src = inheritedSource(el, 'font-weight', deckRules, { tags: /^(?:B|STRONG)$/ });
      if (!src || found['type-weight'].has(src.el)) continue;
      // an attribute that does not say the weight the text has is not what set it
      if (src.by === 'attr' && weightNumber(src.el.getAttribute('font-weight')) !== w) continue;
      const to = nearestWeight(w, rules.weights);
      found['type-weight'].set(src.el, {
        el: src.el, said: `${quote(el.textContent)} at ${w} (${sourceSaid(src, 'font-weight')})`,
        ...(src.by === 'style' || src.by === 'attr' ? { edit: { el: src.el, kind: src.by, name: 'font-weight', value: String(to) } } : {}),
      });
    }
  }

  for (const el of els) {
    const tag = tagOf(el);
    const html = !isSvg(el);
    const svgBox = !html && matches(el, BOXES);
    // an HTML box, a box of a diagram, or a diagram itself (for a shadow on the whole of it)
    if (html ? (el.matches(MEDIA) || !!el.closest('svg')) : !(svgBox || tag === 'svg')) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none') continue;

    // ── box-radius: a corner over the brand's
    if (rules.radius !== null && html) {
      const radii = RADII.map((p) => cs.getPropertyValue(p).trim().split(/\s+/)[0]).filter((v) => v && v !== '0px');
      const src = radii.length ? setBy(el, RADII, [], deckRules) : null;
      if (src) {
        const w = el.offsetWidth; const h = el.offsetHeight;
        const r = Math.max(...radii.map((v) => (v.endsWith('%') ? (parseFloat(v) / 100) * Math.min(w, h) : parseFloat(v))).filter(Number.isFinite), 0);
        if (r > 0 && !isPillCorner(r, w, h) && r * k > rules.radius + RULE_SLACK) {
          found['box-radius'].set(el, {
            el, said: `${named(el)} has ${px(r * k)} px corners (${sourceSaid({ by: src, el })})`,
            ...(src === 'style' ? { edit: { el, kind: 'style', name: 'border-radius', value: `${withinLimit(rules.radius, k)}px` } } : {}),
          });
        }
      }
    }
    if (rules.radius !== null && tag === 'rect') {
      const own = (p, base) => { const v = parseFloat(cs.getPropertyValue(p)); return Number.isFinite(v) ? v : base; };
      let rx = own('rx', el.hasAttribute('rx') ? el.rx?.baseVal?.value : NaN); let ry = own('ry', el.hasAttribute('ry') ? el.ry?.baseVal?.value : NaN);
      if (!Number.isFinite(rx)) rx = ry;
      if (!Number.isFinite(ry)) ry = rx;
      const r = Math.max(rx, ry);
      const src = r > 0 ? setBy(el, ['rx', 'ry'], ['rx', 'ry'], deckRules) : null;
      const w = el.width?.baseVal?.value ?? 0; const h = el.height?.baseVal?.value ?? 0;
      if (src && !isPillCorner(r, w, h)) {
        const scale = unitScale(el, stageScale);
        if (r * scale * k > rules.radius + RULE_SLACK) {
          const value = withinLimit(rules.radius, scale * k);
          found['box-radius'].set(el, {
            el, said: `${named(el)} has ${px(r * scale * k)} px corners (${src === 'attr' ? `rx="${el.getAttribute('rx') ?? el.getAttribute('ry')}"` : sourceSaid({ by: src, el })}${scaleSaid(scale)})`,
            ...(src === 'sheet' ? {} : { edit: { el, kind: src, name: 'rx', value: src === 'style' ? `${value}px` : String(value), also: 'ry' } }),
          });
        }
      }
    }

    // ── box-stroke: a border over the brand's
    if (rules.stroke !== null && html) {
      const widths = SIDES.map((s) => (cs.getPropertyValue(`border-${s}-style`) === 'none' ? 0 : parseFloat(cs.getPropertyValue(`border-${s}-width`)))).filter(Number.isFinite);
      const w = Math.max(...widths, 0);
      const src = w > 0 && w * k > rules.stroke + RULE_SLACK ? setBy(el, BORDER_WIDTHS, [], deckRules) : null;
      if (src) {
        found['box-stroke'].set(el, {
          el, said: `${named(el)} has a border of ${px(w * k)} px (${sourceSaid({ by: src, el })})`,
          ...(src === 'style' ? { edit: { el, kind: 'style', name: 'border-width', value: `${withinLimit(rules.stroke, k)}px` } } : {}),
        });
      }
    }
    if (rules.stroke !== null && svgBox && cs.stroke !== 'none') {
      const w = parseFloat(cs.strokeWidth);
      const fixed = cs.getPropertyValue('vector-effect') === 'non-scaling-stroke';
      const scale = fixed ? 1 : unitScale(el, stageScale);
      if (w > 0 && w * scale * k > rules.stroke + RULE_SLACK) {
        const src = inheritedSource(el, 'stroke-width', deckRules);
        if (src && !found['box-stroke'].has(src.el)) {
          const value = withinLimit(rules.stroke, scale * k);
          found['box-stroke'].set(src.el, {
            el: src.el, said: `${named(el)} has a border of ${px(w * scale * k)} px (${sourceSaid(src, 'stroke-width')}${scaleSaid(scale)})`,
            ...(src.by === 'sheet' ? {} : { edit: { el: src.el, kind: src.by, name: 'stroke-width', value: String(value) } }),
          });
        }
      }
    }

    // ── box-shadow: a shadow where the brand draws none
    if (rules.shadow === 'none') {
      const boxShadow = cs.boxShadow && cs.boxShadow !== 'none' ? setBy(el, ['box-shadow'], [], deckRules) : null;
      if (boxShadow) found['box-shadow'].set(el, { el, said: `${named(el)} has box-shadow (${sourceSaid({ by: boxShadow, el })})` });
      const filter = cs.filter ?? '';
      const ref = /url\(["']?#([^"')]+)/.exec(filter)?.[1];
      const drops = /drop-shadow\(/.test(filter) || (ref && !!sec.ownerDocument.getElementById(ref)?.querySelector('feDropShadow'));
      const by = drops && !boxShadow ? setBy(el, ['filter'], ['filter'], deckRules) : null;
      if (by) found['box-shadow'].set(el, { el, said: `${named(el)} has a drop shadow (${by === 'attr' ? 'filter on' : sourceSaid({ by, el })}${by === 'attr' ? ` <${tag}>` : ''})` });
    }
  }

  // ── box-align (a hint): a label off the centre of the box it sits in
  const leaf = (shape) => !shapes.some((s) => s !== shape && s.svg === shape.svg && s.box.x >= shape.box.x && s.box.y >= shape.box.y
    && s.box.x + s.box.w <= shape.box.x + shape.box.w && s.box.y + s.box.h <= shape.box.y + shape.box.h);
  for (const label of labels) {
    if (!label.shape) continue;
    const scale = viewScale(label.svg, stageScale) * k;
    const dx = (label.box.x + label.box.w / 2 - (label.shape.box.x + label.shape.box.w / 2)) * scale;
    const dy = (label.box.y + label.box.h / 2 - (label.shape.box.y + label.shape.box.h / 2)) * scale;
    const anchor = getComputedStyle(label.el).textAnchor;
    const alone = labels.filter((l) => l.holder === label.holder).length === 1 && leaf(label.shape);
    const off = [];
    if (anchor === 'middle' && Math.abs(dx) > ALIGN_SLACK) off.push(`${px(Math.abs(dx))} px ${dx < 0 ? 'left' : 'right'} of`);
    // up and down, a label's box is its line's, not its ink's: a twelfth of its height is the font's own doing
    if (alone && Math.abs(dy) > Math.max(ALIGN_SLACK, (label.box.h * scale) / 12)) off.push(`${px(Math.abs(dy))} px ${dy < 0 ? 'above' : 'below'}`);
    if (off.length) found['box-align'].set(label.el, { el: label.el, said: `${quote(label.text)} sits ${off.join(' and ')} its box's centre` });
  }

  // ── box-component (a hint): boxes with words drawn by hand, where the brand has a box
  if (rules.box) {
    const holding = new Set(labels.map((l) => l.holder).filter(Boolean));
    if (holding.size >= 2) found['box-component'].set(sec, { el: [...holding][0], said: `${holding.size} boxes with text are drawn by hand` });
  }

  const out = [];
  for (const [rule, level] of Object.entries(DRAWING_RULES)) {
    const items = [...found[rule].values()];
    if (items.length) out.push({ rule, level, items, message: drawingMessage(rule, items, { who, rules }) });
  }
  return out;
}

/** Every held design system's findings on `sec`, as one list. */
export function drawingFindings(sec, held, opts = {}) {
  if (!held.length) return [];
  const deckRules = opts.deckRules ?? deckStyleRules(sec.ownerDocument);
  return held.flatMap((h) => slideDrawing(sec, h, { ...opts, deckRules }));
}

/**
 * Mark `sec` with what it draws outside the rules, in a still (`?print`):
 * `data-drawing="rule:message|…"`, cleared when it keeps to them. What
 * `decklight check` reads (`readDrawing`).
 */
export function markDrawing(sec, held, opts) {
  const found = drawingFindings(sec, held, opts);
  const said = found.length ? encodeDrawing(found) : null;
  if (said) { if (sec.getAttribute('data-drawing') !== said) sec.setAttribute('data-drawing', said); } else if (sec.hasAttribute('data-drawing')) sec.removeAttribute('data-drawing');
  return found;
}

/**
 * The corner Corners ▸ Rounded gives `rect` on a deck held to a brand's
 * corner (SVG_DIAGRAMS): the `rx` that comes out at `radius.max` on the
 * slide at the box's scale, the smallest when two design systems state one.
 * Null when no design system states a corner, or the slide is not laid out.
 */
export function brandCorner(rect, config, { deckWidth = config?.width ?? DECK_WIDTH } = {}) {
  const held = heldRules(config).filter((h) => h.rules.radius !== null);
  const sec = rect.closest?.('section');
  if (!held.length || !sec || !(sec.offsetWidth > 0)) return null;
  const scale = unitScale(rect, sec.getBoundingClientRect().width / sec.offsetWidth);
  const r = Math.min(...held.map((h) => withinLimit(h.rules.radius, scale * framePerUnit(h.rules, deckWidth))));
  return r > 0 ? r : null;
}

// ── a quick fix: where in the file each element is ──────────────────────────

/** What a slide template or the engine put on the path: never counted into the file's. */
const INJECTED_ON_PATH = '.draw-head, .draw-mask, .travel-token, [data-ds-injected]';

/** `el`'s address in the file, `{ index, path, tag }` below slide `sec`, or null when it is not the file's. */
export function fileAddress(sec, el) {
  const top = authoredTop(sec, el);
  if (!top) return null;
  const path = [];
  for (let n = el; n !== top; n = n.parentElement) {
    const parent = n?.parentElement;
    if (!parent || n.matches(INJECTED_ON_PATH)) return null;
    path.unshift([...parent.children].filter((c) => !c.matches(INJECTED_ON_PATH)).indexOf(n));
  }
  const index = authoredIndex(sec, top);
  return index >= 0 ? { index, path, tag: tagOf(el) } : null;
}

/**
 * The edits that clear what a quick fix can of one finding on slide `n`:
 * `[{ slide, index, path, tag, kind, name, value }]`, one per attribute.
 */
export function drawingEdits(sec, n, finding) {
  const out = [];
  for (const item of finding.items) {
    const at = item.edit ? fileAddress(sec, item.edit.el) : null;
    if (!at) continue;
    out.push({ slide: n, ...at, kind: item.edit.kind, name: item.edit.name, value: item.edit.value });
    // a box whose file says both radii keeps them equal
    if (item.edit.also && (item.edit.kind === 'style' ? item.edit.el.style.getPropertyValue(item.edit.also) : item.edit.el.hasAttribute(item.edit.also))) {
      out.push({ slide: n, ...at, kind: item.edit.kind, name: item.edit.also, value: item.edit.value });
    }
  }
  return out;
}
