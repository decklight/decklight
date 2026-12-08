// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * The colour picker of element edit mode (SPEC PRESENTING): a shape's
 * background and the text on it, from the theme's own palette or a colour of
 * your own.
 *
 * Two tabs, and the split is the point. **Theme** writes a token BY REFERENCE
 * — `var(--d-fill-3)`, never the hex it happens to resolve to today — so a
 * recoloured box still follows `T` to the next theme and still passes the
 * theme gates. **Custom** writes a literal hex, which is what you want for a
 * brand colour and exactly what stops following the theme; it lives on its
 * own tab so reaching for it is a decision rather than the default.
 *
 * A deck that uses a design system (SPEC DESIGN_SYSTEMS) gets its palette on
 * the Theme tab too, after the theme's own, under the names the design system
 * gives its colours. Those write `var(--token, #rrggbb)` — the hex is what the
 * token is at pick time — because the token is the design system's, not the
 * theme's: the box keeps its brand colour through `T`, and still has it if
 * the design system goes missing.
 *
 * The colour maths and the target resolution are pure and exported for the
 * unit tests; the card is the only part that needs a document.
 */

import { isImeKey } from './overlay.js';
import { toOklab } from '../../shared/color.mjs';
import { conceptFill } from './svg.js';
import { UNDO_CHORD } from './undo-chord.js';

// ----- colour maths (pure) --------------------------------------------------

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** h 0–360, s and v 0–100 → `{r,g,b}` 0–255. */
export function hsbToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360; s = clamp(s, 0, 100) / 100; v = clamp(v, 0, 100) / 100;
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x]
    : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
}

/** `{r,g,b}` 0–255 → `{h,s,v}` (h 0–360, s and v 0–100), rounded to whole units. */
export function rgbToHsb({ r, g, b }) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const d = max - min;
  let h = 0;
  if (d) {
    h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h: Math.round(h) % 360, s: Math.round(max ? (d / max) * 100 : 0), v: Math.round(max * 100) };
}

export function rgbToHex({ r, g, b }) {
  return '#' + [r, g, b].map((n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0')).join('');
}

/** `#rgb` or `#rrggbb` (the `#` optional — it is what people paste) → `{r,g,b}`, else null. */
export function hexToRgb(text) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
}

// ----- the theme palette ----------------------------------------------------

/**
 * The palette rows, in the order the card shows them. `--link` is the theme's
 * SECONDARY colour only where it is one: a theme whose links are simply its
 * accent has a primary and no secondary, and the row is left out rather than
 * offered as a second name for the same colour.
 */
export const PALETTE = [
  { group: 'Theme', items: [
    { label: 'Primary', token: '--accent' },
    { label: 'Secondary', token: '--link', unlessSameAs: '--accent' },
    { label: 'On primary', token: '--accent-contrast' },
    { label: 'Heading', token: '--heading-color' },
    { label: 'Text', token: '--fg' },
    { label: 'Muted', token: '--muted' },
    { label: 'Background', token: '--bg' },
    { label: 'Background alt', token: '--bg-accent' },
    { label: 'Block', token: '--block-bg' },
  ] },
  { group: 'Diagram fills', compact: true, items: [1, 2, 3, 4, 5, 6].map((n) => ({ label: `Fill ${n}`, short: String(n), token: `--d-fill-${n}` })) },
  { group: 'Diagram ink', items: [
    { label: 'Diagram accent', token: '--d-accent' },
    { label: 'Diagram text', token: '--d-text' },
    { label: 'Diagram muted', token: '--d-muted' },
    { label: 'Diagram stroke', token: '--d-stroke' },
  ] },
];

/**
 * Which swatch fills which of the theme's roles, for the brand theme on
 * screen (SPEC BRAND_PALETTE): `Map(ref → [role label…])`, `blue-700 →
 * ['Primary', 'Fill 1']`, read off the theme's own refs in the design-system
 * meta. Empty when the theme on screen is not a brand theme.
 */
export function brandRoles(systems, themeName) {
  const label = new Map(PALETTE.flatMap((g) => g.items.map((it) => [it.token, it.label])));
  const roles = new Map();
  for (const sys of systems ?? []) {
    const theme = (sys?.themes ?? []).find((t) => t.name === themeName);
    for (const [token, ref] of Object.entries(theme?.refs ?? {})) {
      const name = label.get(token);
      if (!name) continue;
      for (const one of String(ref).split(' → ')) {
        const key = one.replace(/\/\d+$/, '');
        if (!roles.has(key)) roles.set(key, []);
        if (!roles.get(key).includes(name)) roles.get(key).push(name);
      }
    }
  }
  return roles;
}

/**
 * The palette swatch nearest a literal colour (SPEC BRAND_PALETTE), measured
 * in OKLab, as the value a pick writes: `{ ref, value: 'var(--acme-blue-700,
 * #2a5bd7)' }`. Null when the deck's design systems have no palette of
 * scales, or the colour does not parse. What Paste style puts on a deck held
 * to its brand instead of the literal it copied.
 */
export function brandSnapper(systems, themeName = null) {
  const swatches = [];
  // a design system with roles (SPEC DESIGN_SYSTEM_ROLES): the role nearest, at its value in the theme on screen
  for (const sys of systems ?? []) {
    const theme = (sys?.themes ?? []).find((t) => t.name === themeName);
    for (const r of Array.isArray(sys?.roles) ? sys.roles : []) {
      const hex = theme?.roles?.[r.id];
      const c = resolveColor(hex);
      if (c && TOKEN.test(String(r.token))) swatches.push({ ref: r.label || r.id, token: r.token, hex: rgbToHex(c), lab: toOklab([c.r, c.g, c.b]), role: true });
    }
  }
  if (swatches.length) {
    // a token that is not a role (var(--accent), a swatch) is off-role too: read what it is now
    const own = new Set(swatches.map((x) => x.token));
    const snap = snapTo(swatches);
    // …but a contract token the manifest maps to a role is that role, whatever colour is nearer (var(--d-fill-3), its slot)
    const mapped = new Map();
    for (const sys of systems ?? []) {
      for (const [token, id] of Object.entries(sys?.contract ?? {})) {
        const role = swatches.find((x) => x.token === (sys.roles ?? []).find((r) => r.id === id)?.token);
        if (role && !mapped.has(token)) mapped.set(token, role);
      }
    }
    const roleSnap = (value) => {
      const m = /^var\(\s*(--[a-z][a-z0-9-]*)\s*(?:,\s*([^()]*))?\)$/i.exec(String(value ?? '').trim());
      if (!m) return snap(value);
      if (own.has(m[1])) return null;
      const to = mapped.get(m[1]);
      if (to) return { ref: to.ref, value: `var(${to.token}, ${to.hex})`, role: true };
      const host = typeof document !== 'undefined' ? document.querySelector('.decklight') ?? document.documentElement : null;
      const now = host ? getComputedStyle(host).getPropertyValue(m[1]).trim() : '';
      return snap(now || m[2]);
    };
    roleSnap.roles = true;
    return roleSnap;
  }
  for (const sys of systems ?? []) {
    if (!sys?.scales) continue;
    for (const p of sys.palette ?? []) {
      const c = hexToRgb(p?.hex);
      if (c && TOKEN.test(String(p.token))) swatches.push({ ref: p.ref ?? p.token, token: p.token, hex: p.hex, lab: toOklab([c.r, c.g, c.b]) });
    }
  }
  if (!swatches.length) return null;
  return snapTo(swatches);
}

function snapTo(swatches) {
  return (value) => {
    const c = resolveColor(value);
    if (!c) return null;
    const lab = toOklab([c.r, c.g, c.b]);
    let best = null; let d = Infinity;
    for (const s of swatches) {
      const e = Math.hypot(lab[0] - s.lab[0], lab[1] - s.lab[1], lab[2] - s.lab[2]);
      if (e < d) { d = e; best = s; }
    }
    return { ref: best.ref, value: `var(${best.token}, ${best.hex})`, role: !!best.role };
  };
}

/**
 * A design system's roles (SPEC DESIGN_SYSTEM_ROLES), for a deck held to the
 * brand: one group per role `group`, headed `<title> · <group>`, each role a
 * swatch of the theme on screen (read off the page, else the theme's value in
 * the meta). Empty when no design system on the page declares roles: the
 * card then offers the theme and the palette, as before.
 */
export function rolePalette(systems, read, themeName) {
  const norm = (v) => String(v ?? '').trim().toLowerCase();
  const out = [];
  for (const sys of systems ?? []) {
    const roles = Array.isArray(sys?.roles) ? sys.roles : [];
    if (!roles.length) continue;
    const title = String(sys.title || sys.name || 'Design system');
    const theme = (sys.themes ?? []).find((t) => t.name === themeName) ?? null;
    const groups = new Map();
    for (const r of roles) {
      if (!r || !TOKEN.test(String(r.token))) continue;
      const value = norm(read(r.token)) || norm(theme?.roles?.[r.id]);
      if (!value) continue;
      const g = String(r.group || 'Roles');
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push({ label: r.label || r.id, token: r.token, value, role: r.id });
    }
    for (const [g, items] of groups) out.push({ group: `${title} · ${g}`, system: sys.name, fallback: true, roles: true, items });
  }
  return out;
}

/** PALETTE against a token reader: undefined tokens dropped, a secondary equal to its primary dropped. */
export function themePalette(read) {
  const norm = (v) => String(v ?? '').trim().toLowerCase();
  return PALETTE.map((g) => ({
    ...g,
    items: g.items
      .map((it) => ({ ...it, value: norm(read(it.token)) }))
      .filter((it) => it.value && !(it.unlessSameAs && it.value === norm(read(it.unlessSameAs)))),
  })).filter((g) => g.items.length);
}

/** A token a style value may name — the same shape the edit server accepts. */
const TOKEN = /^--[a-z][a-z0-9-]{0,40}$/i;

/**
 * The palettes of the deck's design systems, against a token reader: one
 * group per design system and palette `group`, in the order the deck uses
 * them, headed `<title> · <group>` (just `<title>` when its palette has one
 * group); a token the page leaves undefined is dropped, like a theme's.
 * `systems` is the page's design-system metas: `[{ name, title, palette:
 * [{ group, label, token }] }]`.
 */
export function systemPalette(systems, read, { roles = null } = {}) {
  const norm = (v) => String(v ?? '').trim().toLowerCase();
  const out = [];
  for (const sys of systems ?? []) {
    // a palette of scales (SPEC BRAND_PALETTE): one row per colour, its weights
    // in order, each swatch saying which of the theme's roles it fills
    if (sys?.scales) {
      const title = String(sys.title || sys.name || 'Design system');
      const rows = new Map();
      for (const p of Array.isArray(sys.palette) ? sys.palette : []) {
        if (!p || !TOKEN.test(String(p.token))) continue;
        const value = norm(read(p.token)) || norm(p.hex);
        if (!value) continue;
        if (!rows.has(p.group)) rows.set(p.group, []);
        rows.get(p.group).push({ label: p.label, short: p.short, token: p.token, value, derived: !!p.derived, roles: roles?.get(p.ref) ?? [] });
      }
      for (const [g, items] of rows) out.push({ group: `${title} · ${g}`, system: sys.name, fallback: true, compact: true, scale: true, items });
      continue;
    }
    const entries = (Array.isArray(sys?.palette) ? sys.palette : [])
      .filter((p) => p && typeof p.label === 'string' && TOKEN.test(String(p.token)));
    const title = String(sys.title || sys.name || 'Design system');
    const declared = new Set(entries.map((p) => String(p.group ?? '').trim()));
    const groups = new Map();
    for (const p of entries) {
      const value = norm(read(p.token));
      if (!value) continue;
      const g = String(p.group ?? '').trim();
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g).push({ label: p.label, token: p.token, value });
    }
    for (const [g, items] of groups) {
      out.push({ group: declared.size > 1 && g ? `${title} · ${g}` : title, system: sys.name, fallback: true, items });
    }
  }
  return out;
}

/** The token a written value names — `var(--x)` or `var(--x, #hex)` → `--x` — or null. */
export function tokenOf(value) {
  return /^var\(\s*(--[a-z][a-z0-9-]*)\s*(?:,[^()]*)?\)$/i.exec(String(value ?? '').trim())?.[1] ?? null;
}

/** What a design-system pick writes: the token, and what it is now as the fallback. */
export function fallbackValue(token, rgb) {
  return rgb ? `var(${token}, ${rgbToHex(rgb)})` : `var(${token})`;
}

// ----- what a right-click means ---------------------------------------------

const SVG_SHAPES = 'rect, circle, ellipse, polygon, path';
/** Nodes the ENGINE put in the page (builds.js's arrowheads): in the DOM, not in the file. */
const INJECTED = '.draw-head, .draw-mask, .travel-token';
/** …and what a slide template brought (SPEC DESIGN_SYSTEMS) — never on a path into the file. */
const INJECTED_ON_PATH = '.draw-head, .draw-mask, .travel-token, [data-ds-injected]';

/**
 * The child-index path from `top` down to `el`, counted the way the file
 * counts — over element children, minus the ones the engine added. `[]` is
 * `top` itself; null when `el` is not under it, or sits inside an injected node.
 */
export function pathFrom(top, el) {
  const path = [];
  for (let n = el; n !== top; n = n.parentElement) {
    const parent = n?.parentElement;
    if (!parent || n.matches(INJECTED_ON_PATH)) return null;
    path.unshift([...parent.children].filter((c) => !c.matches(INJECTED_ON_PATH)).indexOf(n));
  }
  return path;
}

/**
 * The concept a right-click lands on (SPEC SVG_DIAGRAMS, #718): the shape
 * under `clicked`, or the group it sits in, carrying `data-concept`. Returns
 * `{ name, el, path, tag }` for the HOLDER of the attribute — the element a
 * detach takes it off — or, with no concept, the shape itself with `name`
 * null, which is where a new concept would go. Null off a diagram.
 */
export function conceptOf(top, clicked) {
  const svg = clicked.closest?.('svg');
  if (!svg || !top.contains(svg) || clicked === svg) return null;
  let shape = clicked.closest(SVG_SHAPES);
  if (!shape) {
    const label = clicked.closest('text');
    const group = label?.parentElement;
    shape = group && group !== svg ? [...group.children].find((c) => c.matches(SVG_SHAPES)) ?? null : null;
  }
  if (!shape || shape.closest(INJECTED + ', defs')) return null;
  const holder = shape.closest('[data-concept]');
  const el = holder && svg.contains(holder) && holder !== svg ? holder : shape;
  const path = pathFrom(top, el);
  if (!path) return null;
  return { name: el.getAttribute('data-concept') || null, el, path, tag: el.tagName.toLowerCase() };
}

function inside(outer, inner) {
  const o = outer.getBoundingClientRect(); const i = inner.getBoundingClientRect();
  const cx = i.left + i.width / 2; const cy = i.top + i.height / 2;
  return cx >= o.left && cx <= o.right && cy >= o.top && cy <= o.bottom;
}

/**
 * What "this shape and its text" is for a right-click on `clicked`, inside the
 * slide's top-level child `top`. Returns `{ fill: [target], text: [target…],
 * what }` with a target being `{ el, path, tag, prop }`, or null when there is
 * nothing here to colour.
 *
 * In a diagram the background is the shape's `fill` and the text is the
 * `<text>` that sits on it — the labels sharing its `<g>` (the diagram
 * convention: one group per box), or, for a shape drawn loose on the canvas,
 * the labels whose centre falls inside its box. Clicking the LABEL means the
 * same pair, found from the other side. Anywhere else the element is a box in
 * the CSS sense and both colours are its own: `background-color` and `color`.
 */
export function colorTargets(top, clicked) {
  const target = (el, prop) => {
    const path = pathFrom(top, el);
    return path ? { el, path, tag: el.tagName.toLowerCase(), prop } : null;
  };
  const svg = clicked.closest?.('svg');
  if (svg && top.contains(svg) && clicked !== svg) {
    // a line or a polyline is a stroke and nothing else: its colour and its width (Wire ▸ Width…), no fill to pick
    const line = clicked.closest('line, polyline');
    if (line && !line.closest(INJECTED + ', defs')) {
      const stroke = [target(line, 'stroke')].filter(Boolean);
      return stroke.length ? { fill: [], stroke, text: [], what: line.tagName.toLowerCase(), concept: null, conceptAt: null } : null;
    }
    let shape = clicked.closest(SVG_SHAPES);
    const label = clicked.closest('text');
    const filled = (s) => getComputedStyle(s).fill !== 'none';
    if (!shape && label) {
      const group = label.parentElement;
      const near = group !== svg ? [...group.children].filter((c) => c.matches(SVG_SHAPES)) : [];
      const under = [...svg.querySelectorAll(SVG_SHAPES)].filter((s) => !s.closest(INJECTED + ', defs') && filled(s) && inside(s, label));
      // the smallest box under the label is the one it is written on
      const area = (s) => { const b = s.getBoundingClientRect(); return b.width * b.height; };
      shape = near.find(filled) ?? under.sort((a, b) => area(a) - area(b))[0] ?? null;
    }
    if (shape?.closest(INJECTED + ', defs')) shape = null;
    let labels = [];
    if (shape) {
      const group = shape.parentElement;
      labels = group !== svg && group.tagName.toLowerCase() === 'g'
        ? [...group.children].filter((c) => c.tagName.toLowerCase() === 'text')
        : [...svg.querySelectorAll('text')].filter((t) => inside(shape, t));
    } else if (label) labels = [label];
    const fill = shape ? [target(shape, 'fill')].filter(Boolean) : [];
    // the border is the same shape's stroke (#717): a third side, never the fill
    const stroke = shape ? [target(shape, 'stroke')].filter(Boolean) : [];
    const text = labels.map((t) => target(t, 'fill')).filter(Boolean);
    // a shape the deck colours by concept (#718): the Fill side says so instead of offering a pick that would not take
    const concept = shape ? conceptOf(top, shape) : null;
    // `conceptAt` is where a concept would go on this shape, named or not: the Colors tab's Concept row
    return fill.length || text.length ? { fill, stroke, text, what: shape ? shape.tagName.toLowerCase() : 'text', concept: concept?.name ? concept : null, conceptAt: concept } : null;
  }
  // an HTML box: climb out of inline runs and out of a highlighted <pre>, whose
  // spans are the highlighter's and not the file's
  let el = clicked.closest('pre') ?? clicked;
  while (el !== top && top.contains(el) && getComputedStyle(el).display.startsWith('inline')) el = el.parentElement;
  if (!top.contains(el)) el = top;
  const fill = [target(el, 'background-color')].filter(Boolean);
  const stroke = [target(el, 'border-color')].filter(Boolean);
  const text = [target(el, 'color')].filter(Boolean);
  return fill.length ? { fill, stroke, text, what: el.tagName.toLowerCase() } : null;
}

// ----- the card -------------------------------------------------------------

let probe = null;
/** Any CSS colour the browser understands → `{r,g,b}`; null for none/transparent/garbage. */
export function resolveColor(css) {
  if (!css || css === 'none' || css === 'transparent') return null;
  try {
    probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    probe.canvas.width = probe.canvas.height = 1;
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = '#000';
    probe.fillStyle = css;
    const first = probe.fillStyle;
    probe.fillStyle = '#fff';
    probe.fillStyle = css;
    if (probe.fillStyle !== first) return null;
    probe.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
    return a ? { r, g, b } : null;
  } catch { return null; }
}

const h = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};

/**
 * The colour and type editor (PRESENTING), mounted in the inspector's Colors
 * and Type tabs. `targets` is colorTargets()'s result; `side` is where it
 * opens: 'fill', 'stroke' or 'text' (the Colors tab, with the switch between
 * them) or 'type' (the Type tab, which has no switch). Every pick previews on
 * the slide and is SAVED at once through `save(edits)`, a promise for the
 * `{ path, tag, prop, value }` list (`value` null takes it back off): the
 * write is in place, so nothing reloads, and each pick is one undo entry. A
 * save that fails puts the slide back to what was last saved and calls
 * `onError(message)`. Saves are made one after another, in the order picked.
 * `systems` is the deck's design-system metas (`pageDesignSystems()`), whose
 * palettes follow the theme's. Returns `{ el, setSide, side, settled }`.
 */
// Align's icons, in the order of its options: a long line, a short one, a long
// one, the short one flush to the start, centred, or flush to the end
const ALIGN_ICONS = [[2, 10], [4, 12], [6, 14]].map(([x1, x2]) => {
  const line = (y, a, b) => `<line x1="${a}" y1="${y}" x2="${b}" y2="${y}"/>`;
  return '<svg class="cp-seg-icon" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">'
    + line(4, 2, 14) + line(8, x1, x2) + line(12, 2, 14) + '</svg>';
});

export function createColorEditor({ root, targets, systems = [], side: startSide = 'fill', save, onDetach, concepts = null, brand = null, onError = () => {}, onEscape = () => {} }) {
  targets.stroke ??= [];
  const saved = (el, prop) => [el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)];
  // the stroke's width travels with its colour (#717): `stroke-width` on a
  // shape, `border-width` on a box — one more declaration, same element
  const widthProp = (t) => (t.prop === 'stroke' ? 'stroke-width' : 'border-width');
  // the Type side: the text targets' size, weight, font role, italic and alignment
  const isSvg = (t) => t.el instanceof SVGElement;
  const alignProp = (t) => (isSvg(t) ? 'text-anchor' : 'text-align');
  const TYPE_PROPS = ['font-size', 'font-weight', 'font-family', 'font-style', 'align'];
  const propFor = (t, p) => (p === 'align' ? alignProp(t) : p);
  // what was last written, per element and property: a failed save goes back to it
  const written = new Map();
  const key = (t, prop) => `${targets.text.includes(t) ? 'x' : 's'}${[...targets.fill, ...targets.stroke, ...targets.text].indexOf(t)}|${prop}`;
  const remember = (t, prop) => { const k = key(t, prop); if (!written.has(k)) written.set(k, saved(t.el, prop)); };
  // the picks shown as chosen on the card: undefined untouched, null reset, a value
  const picks = { fill: undefined, stroke: undefined, text: undefined, width: undefined };
  const typePicks = {};
  const firstSide = targets.fill.length ? 'fill' : targets.stroke.length ? 'stroke' : 'text';
  let side = startSide === 'type' ? 'type' : (targets[startSide]?.length ? startSide : firstSide);
  let colourSide = side === 'type' ? firstSide : side;   // where the Colors tab comes back to
  let tab = 'theme';
  let model = 'rgb';
  let rgb = { r: 128, g: 128, b: 128 };
  let hsb = rgbToHsb(rgb);   // kept beside rgb: a grey has no hue to read back, and the H slider must not snap to 0
  let queue = Promise.resolve();

  const el = h('div', 'decklight-colorpicker cp-embedded');
  const main = h('div', 'cp-main');
  el.appendChild(main);

  const authored = (s) => targets[s][0]?.el.style.getPropertyValue(targets[s][0].prop).trim() ?? '';
  const computedName = (prop) => ({ 'background-color': 'backgroundColor', 'border-color': 'borderColor' }[prop] ?? prop);
  const current = (s) => {
    const t = targets[s]?.[0];   // the Type side has no colour of its own
    return t ? resolveColor(getComputedStyle(t.el)[computedName(t.prop)]) : null;
  };
  /** The stroke's width as the shape has it now: a pick, else the computed value, in px. */
  const currentWidth = () => {
    if (picks.width !== undefined && picks.width !== null) return picks.width;
    const t = targets.stroke[0];
    const n = t ? parseFloat(getComputedStyle(t.el)[computedName(widthProp(t)) === 'border-width' ? 'borderWidth' : 'strokeWidth']) : NaN;
    return Number.isFinite(n) ? String(n) : '1';
  };
  /** Show `value` for `prop` on each of `list` (null: take it off). */
  function paint(list, prop, value) {
    for (const t of list) {
      const pr = prop ?? t.prop;
      remember(t, pr);
      if (value === null) t.el.style.removeProperty(pr); else t.el.style.setProperty(pr, value);
      if (pr === 'fill') authoredFillIs(t.el, value);
    }
  }
  /**
   * A shape's fill as the nesting pass reads it (svg.js applyNesting paints a
   * nested shape from the fill it was authored with, stashed in
   * `data-nest-fill`): kept in step with a pick, so the next repaint (a drag,
   * a shape added, a concept) does not put the old colour back. Null: the
   * stash goes, and the pass reads the file's fill again. Only a shape the
   * pass has stashed is touched: one it never painted reads its inline fill
   * (and so does Copy style, style-clip.js), and must not gain a stash here.
   */
  function authoredFillIs(el, value) {
    if (!(el instanceof SVGElement) || el.dataset.nestFill === undefined) return;
    if (value) el.dataset.nestFill = value; else delete el.dataset.nestFill;
  }
  /**
   * Write `changes` (`[{ t, prop, value }]`), after any write still going: the
   * slide already shows them. A refusal puts back what was last written.
   */
  function commit(changes) {
    if (!changes.length) return queue;
    const edits = changes.map((c) => ({ path: c.t.path, tag: c.t.tag, prop: c.prop, value: c.value }));
    queue = queue.then(() => save(edits)).then(() => {
      for (const c of changes) written.set(key(c.t, c.prop), saved(c.t.el, c.prop));
    }, (e) => {
      for (const c of changes) {
        const [v, pr] = written.get(key(c.t, c.prop)) ?? ['', ''];
        if (v) c.t.el.style.setProperty(c.prop, v, pr); else c.t.el.style.removeProperty(c.prop);
        if (c.prop === 'fill') authoredFillIs(c.t.el, v || null);
      }
      onError(String(e?.message || e));
      render();
    });
    return queue;
  }
  const sideChanges = (s, value) => targets[s].map((t) => ({ t, prop: t.prop, value }));
  const widthValue = (t, w) => (w === null ? null : `${w}${t.prop === 'stroke' ? '' : 'px'}`);
  function pick(value) {
    picks[side] = value;
    paint(targets[side], null, value);
    render();
    commit(sideChanges(side, value));
  }
  function syncFromTarget() { const c = current(side); if (c) { rgb = c; hsb = rgbToHsb(c); } }

  function segmented(cls, label, options, value, onPick) {
    const bar = h('div', 'cp-seg ' + cls);
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', label);
    for (const o of options) {
      const b = h('button', 'cp-seg-btn', o.label);
      b.type = 'button';
      // a mark before the word: the colour that part is now, or what the option does
      if (o.chip !== undefined) {
        const c = h('span', `cp-seg-chip cp-seg-${o.id}`);
        c.style.setProperty('--chip', o.chip ?? 'transparent');
        if (!o.chip) c.classList.add('cp-seg-none');
        b.prepend(c);
      } else if (o.icon) b.insertAdjacentHTML('afterbegin', o.icon);
      if (o.style) Object.assign(b.style, o.style);
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(o.id === value));
      b.dataset.id = o.id;
      b.disabled = !!o.disabled;
      if (o.title) b.title = o.title;
      b.addEventListener('click', () => onPick(o.id));
      bar.appendChild(b);
    }
    return bar;
  }

  function renderTheme(body) {
    const style = getComputedStyle(root);
    const chosen = picks[side] === undefined ? authored(side) : picks[side];
    const read = (t) => style.getPropertyValue(t);
    // marked by the token, never by a design-system pick's fallback, which can go stale
    const chosenToken = tokenOf(chosen);
    // held to a brand with roles (SPEC DESIGN_SYSTEM_ROLES): its roles, and nothing else
    const roleGroups = brand?.locked ? rolePalette(systems, read, brand.theme) : [];
    const groups = roleGroups.length ? roleGroups : [...themePalette(read), ...systemPalette(systems, read, { roles: brand?.roles ?? null })];
    for (const g of groups) {
      const box = h('div', g.scale ? 'cp-groupbox cp-scalebox' : 'cp-groupbox');
      box.appendChild(h('div', 'cp-group', g.group));
      const grid = h('div', g.scale ? 'cp-swatches cp-compact cp-scale' : g.compact ? 'cp-swatches cp-compact' : 'cp-swatches');
      for (const it of g.items) {
        const b = h('button', 'cp-swatch');
        b.type = 'button';
        b.dataset.token = it.token;
        if (it.roles?.length) { b.classList.add('cp-has-role'); b.dataset.roles = it.roles.join(', '); }
        if (it.derived) b.classList.add('cp-derived');
        b.title = `${it.label} · ${it.token} · ${it.value}${it.roles?.length ? ` · the theme's ${it.roles.join(', ')}` : ''}${it.derived ? ' · derived (not in the brand\'s palette as written)' : ''}`;
        b.setAttribute('aria-label', `${it.label} (${it.token})`);
        b.setAttribute('aria-pressed', String(chosenToken === it.token));
        const chip = h('span', 'cp-chip');
        chip.style.background = `var(${it.token})`;
        b.append(chip, h('span', 'cp-label', g.compact ? it.short : it.label));
        b.addEventListener('click', () => pick(g.fallback ? fallbackValue(it.token, resolveColor(it.value)) : `var(${it.token})`));
        grid.appendChild(b);
      }
      box.appendChild(grid);
      body.appendChild(box);
    }
  }

  // a grey reads back as hue 0: keep the hue the sliders were on
  function setRgb(c) { rgb = c; const back = rgbToHsb(c); hsb = back.s ? back : { ...back, h: hsb.h }; }
  function move(k, n) {
    if (model === 'rgb') setRgb({ ...rgb, [k]: n });
    else { hsb = { ...hsb, [k]: n }; rgb = hsbToRgb(hsb.h, hsb.s, hsb.v); }
  }

  /** The track of a channel's slider: the colours it runs through, the others held where they are. */
  function track(k) {
    const stops = (f) => [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1].map(f).join(', ');
    if (model === 'rgb') {
      const at = (n) => rgbToHex({ ...rgb, [k]: n });
      return `linear-gradient(to right, ${at(0)}, ${at(255)})`;
    }
    if (k === 'h') return `linear-gradient(to right, ${stops((t) => rgbToHex(hsbToRgb(t * 360, 100, 100)))})`;
    const at = (n) => rgbToHex(hsbToRgb(hsb.h, k === 's' ? n : hsb.s, k === 'v' ? n : hsb.v));
    return `linear-gradient(to right, ${at(0)}, ${at(100)})`;
  }
  const paintTracks = () => el.querySelectorAll('.cp-range[data-chan]').forEach((r) => {
    if (/^[rgbhsv]$/.test(r.dataset.chan)) r.style.setProperty('--track', track(r.dataset.chan));
  });

  function renderCustom(body) {
    body.appendChild(segmented('cp-model', 'Color model', [{ id: 'rgb', label: 'RGB' }, { id: 'hsb', label: 'HSB' }], model, (id) => { model = id; render(); }));
    const chans = model === 'rgb'
      ? [['R', 'r', 255], ['G', 'g', 255], ['B', 'b', 255]]
      : [['H', 'h', 360], ['S', 's', 100], ['B', 'v', 100]];
    const src = model === 'rgb' ? rgb : hsb;
    for (const [name, k, max] of chans) {
      const row = h('label', 'cp-chan');
      row.appendChild(h('span', 'cp-chan-name', name));
      const range = h('input', 'cp-range cp-tracked'); range.type = 'range';
      range.style.setProperty('--track', track(k));
      const num = h('input', 'cp-num'); num.type = 'number';
      for (const i of [range, num]) { i.min = '0'; i.max = String(max); i.step = '1'; i.value = String(src[k]); i.dataset.chan = k; }
      range.setAttribute('aria-label', name);
      num.setAttribute('aria-label', `${name} value`);
      // dragging repaints the slide but not the card, and saves on release:
      // a re-render mid-drag would drop the thumb, a save per pixel would flood the undo stack
      range.addEventListener('input', () => {
        num.value = range.value;
        move(k, Number(range.value));
        picks[side] = rgbToHex(rgb); paint(targets[side], null, picks[side]);
        el.querySelector('.cp-hex').value = picks[side];
        el.querySelector('.cp-now').style.background = picks[side];
        paintTracks();
      });
      range.addEventListener('change', () => pick(rgbToHex(rgb)));
      num.addEventListener('change', () => { move(k, clamp(Math.round(Number(num.value) || 0), 0, max)); pick(rgbToHex(rgb)); });
      row.append(range, num);
      body.appendChild(row);
    }
    const row = h('label', 'cp-chan cp-hexrow');
    row.appendChild(h('span', 'cp-chan-name', 'Hex'));
    const now = h('span', 'cp-now'); now.style.background = rgbToHex(rgb);
    const hex = h('input', 'cp-hex'); hex.type = 'text'; hex.spellcheck = false; hex.maxLength = 7; hex.value = rgbToHex(rgb);
    hex.setAttribute('aria-label', 'Hex color');
    hex.addEventListener('change', () => {
      const c = hexToRgb(hex.value);
      if (!c) { hex.value = rgbToHex(rgb); return; }
      setRgb(c);
      pick(rgbToHex(rgb));
    });
    row.append(now, hex);
    body.appendChild(row);
  }

  /** The Stroke side's width row: a slider and a number, in px, previewed as it moves and saved on release (#717). */
  function renderWidth(body) {
    const row = h('label', 'cp-chan cp-widthrow');
    row.appendChild(h('span', 'cp-chan-name', 'Width'));
    const range = h('input', 'cp-range cp-width'); range.type = 'range';
    const num = h('input', 'cp-num cp-width'); num.type = 'number';
    for (const i of [range, num]) { i.min = '0'; i.max = '24'; i.step = '0.5'; i.value = currentWidth(); i.dataset.chan = 'w'; }
    range.setAttribute('aria-label', 'Stroke width');
    num.setAttribute('aria-label', 'Stroke width value');
    const show = (v) => {
      picks.width = String(clamp(Math.round(Number(v) * 2) / 2 || 0, 0, 24));
      for (const t of targets.stroke) paint([t], widthProp(t), widthValue(t, picks.width));
      range.value = num.value = picks.width;
    };
    const keep = (v) => { show(v); commit(targets.stroke.map((t) => ({ t, prop: widthProp(t), value: widthValue(t, picks.width) }))); };
    range.addEventListener('input', () => show(range.value));
    range.addEventListener('change', () => keep(range.value));
    num.addEventListener('change', () => keep(num.value));
    row.append(range, num);
    body.appendChild(row);
  }

  /**
   * The Type side: a size in px, a weight, one of the theme's three font
   * roles by reference (the type then follows `T` and a deck's marked fonts,
   * never a family name pinned in the markup), italic, and where the line
   * sits: `text-anchor` on a diagram label, `text-align` on a block.
   */
  function renderType(body) {
    const t = targets.text[0];
    if (!t) { body.appendChild(h('div', 'cp-notice', 'nothing here carries text: pick a label, or a block of text')); return; }
    const cs = getComputedStyle(t.el);
    const typeChanges = (p, value) => targets.text.map((x) => ({ t: x, prop: propFor(x, p), value }));
    const showType = (p, value) => { typePicks[p] = value; for (const x of targets.text) paint([x], propFor(x, p), value); };
    const typePick = (p, value) => { showType(p, value); render(); commit(typeChanges(p, value)); };
    const row = (name, ...kids) => { const r = h('div', 'cp-chan cp-typerow'); r.append(h('span', 'cp-chan-name', name), ...kids); body.appendChild(r); };

    const sizeNow = String(Math.round(parseFloat(typePicks['font-size'] ?? cs.fontSize) || 16));
    const range = h('input', 'cp-range cp-size'); range.type = 'range';
    const num = h('input', 'cp-num cp-size'); num.type = 'number';
    for (const i of [range, num]) { i.min = '8'; i.max = '160'; i.step = '1'; i.value = sizeNow; i.dataset.chan = 'size'; }
    range.setAttribute('aria-label', 'Text size');
    num.setAttribute('aria-label', 'Text size value');
    const showSize = (v) => { const n = clamp(Math.round(Number(v)) || 16, 8, 160); showType('font-size', `${n}px`); range.value = num.value = String(n); };
    const keepSize = (v) => { showSize(v); commit(typeChanges('font-size', typePicks['font-size'])); };
    range.addEventListener('input', () => showSize(range.value));
    range.addEventListener('change', () => keepSize(range.value));
    num.addEventListener('change', () => keepSize(num.value));
    row('Size', range, num, h('span', 'cp-unit', 'px'));

    const weightNow = String(typePicks['font-weight'] ?? (Math.round((Number(cs.fontWeight) || 400) / 100) * 100));
    row('Weight', segmented('cp-weight', 'Weight', [
      { id: '400', label: 'Regular', title: '400' }, { id: '500', label: 'Medium', title: '500' }, { id: '600', label: 'Semi', title: 'semibold · 600' },
      { id: '700', label: 'Bold', title: '700' }, { id: '800', label: 'Heavy', title: '800' },
    ].map((o) => ({ ...o, style: { fontWeight: o.id } })), weightNow, (id) => typePick('font-weight', id)));

    // the role the text is set in: the one picked, else the one its family is
    const style = getComputedStyle(root);
    const norm = (f) => String(f).replace(/["']/g, '').replace(/\s*,\s*/g, ',').trim().toLowerCase();
    const roleNow = (typePicks['font-family'] ?? t.el.style.getPropertyValue('font-family')).match(/--font-(heading|body|mono)/)?.[1]
      ?? ['heading', 'body', 'mono'].find((r) => style.getPropertyValue(`--font-${r}`).trim() && norm(style.getPropertyValue(`--font-${r}`)) === norm(cs.fontFamily));
    row('Font', segmented('cp-family', 'Font', ['heading', 'body', 'mono'].map((r) => ({
      id: r, label: r[0].toUpperCase() + r.slice(1), title: `the theme's ${r} font · var(--font-${r})`,
      disabled: !style.getPropertyValue(`--font-${r}`).trim(),
      style: { fontFamily: `var(--font-${r}), inherit` },
    })), roleNow, (id) => typePick('font-family', `var(--font-${id})`)));

    const italic = (typePicks['font-style'] ?? cs.fontStyle) === 'italic';
    const it = h('button', 'cp-btn cp-italic', 'Italic'); it.type = 'button';
    it.setAttribute('aria-pressed', String(italic));
    it.addEventListener('click', () => typePick('font-style', italic ? 'normal' : 'italic'));
    const anchors = (isSvg(t)
      ? [{ id: 'start', label: 'Start' }, { id: 'middle', label: 'Middle' }, { id: 'end', label: 'End' }]
      : [{ id: 'left', label: 'Left' }, { id: 'center', label: 'Center' }, { id: 'right', label: 'Right' }])
      .map((o, i) => ({ ...o, icon: ALIGN_ICONS[i] }));
    const alignNow = typePicks.align ?? (isSvg(t) ? cs.textAnchor : ({ start: 'left', end: 'right', justify: 'left' }[cs.textAlign] ?? cs.textAlign));
    row('Align', segmented('cp-align', 'Align', anchors, alignNow, (id) => typePick('align', id)), it);
  }

  /**
   * The Concept row (SVG_DIAGRAMS): on any shape in a diagram, the deck's
   * concepts as chips, the shape's own pressed, `+ new` to name one, `none`
   * to take it off. Where people colour a shape is where they look for "make
   * this the same colour as the others", so the concept is offered here and
   * not only behind a right-click. `concepts` is `{ names(), set(name),
   * edit?(name) }`; `edit` puts an `edit…` chip last, into the deck's Concept
   * colors list (pins, pick shapes). Without `concepts` (no write mode) the
   * row is not drawn.
   */
  function renderConceptRow(into) {
    if (!concepts || !targets.conceptAt) return;
    const now = targets.conceptAt.name;
    const line = h('div', 'cp-concept-row');
    line.append(h('span', 'cp-label cp-section', 'Concept'));
    const chips = h('div', 'cp-concepts');
    const chip = (label, value, pressed, title, colour = null) => {
      const b = h('button', 'cp-btn cp-concept-chip' + (pressed ? ' cp-on' : ''), label); b.type = 'button';
      if (colour) { const dot = h('span', 'cp-concept-dot'); dot.style.background = colour; b.prepend(dot); }
      b.setAttribute('aria-pressed', String(pressed));
      b.title = title;
      b.addEventListener('click', () => concepts.set(value));
      return b;
    };
    for (const name of concepts.names()) {
      chips.append(chip(name, name === now ? null : name, name === now,
        name === now ? `this shape is “${name}”: click to take it off` : `make this shape the “${name}” concept: one colour for the idea, on every slide`,
        concepts.fill?.(name)));
    }
    const add = h('button', 'cp-btn cp-concept-chip cp-new', '+ new'); add.type = 'button';
    add.title = 'name a new concept and put this shape in it';
    add.addEventListener('click', () => {
      const box = h('input', 'cp-hex cp-concept-name'); box.type = 'text'; box.placeholder = 'agent, tools…'; box.spellcheck = false;
      box.setAttribute('aria-label', 'New concept name');
      box.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); const v = box.value.trim(); if (v) concepts.set(v); }
        else if (e.key === 'Escape') { e.preventDefault(); render(); }
      });
      add.replaceWith(box);
      box.focus();
    });
    chips.append(add);
    if (now) chips.append(Object.assign(chip('none', null, false, `take “${now}” off this shape, then colour it by hand`), { className: 'cp-btn cp-concept-chip cp-none' }));
    if (concepts.edit) {
      const edit = h('button', 'cp-btn cp-concept-chip cp-none cp-concept-edit', 'edit…'); edit.type = 'button';
      edit.title = now ? `Concept colors, at “${now}”: pin its colour, pick its shapes` : 'Concept colors: every concept in the deck, its colour and its shapes';
      edit.addEventListener('click', () => concepts.edit(now));
      chips.append(edit);
    }
    line.append(chips);
    into.appendChild(line);
  }

  function renderConcept(body) {
    const note = h('div', 'cp-notice cp-callout');
    const head = h('div', 'cp-callout-head');
    const dot = h('span', 'cp-callout-chip');
    dot.style.background = concepts?.fill?.(targets.concept.name) ?? conceptFill(targets.concept.name);
    head.append(dot, h('span', 'cp-callout-title', `Filled by the “${targets.concept.name}” concept`));
    note.append(head, h('span', 'cp-notice-text', concepts?.edit
      ? 'The deck colours every shape in it, so a fill picked here would be painted over on the next load. Change its colour on every slide, or take this shape out of it.'
      : 'The deck colours every shape in it, so a fill picked here would be painted over on the next load. Pin its colour in / → Concept colors…, or take this shape out of it.'));
    const actions = h('div', 'cp-callout-actions');
    if (concepts?.edit) {
      const edit = h('button', 'cp-btn cp-concept-colors', 'Concept colors…'); edit.type = 'button';
      edit.title = `the deck's concepts, at “${targets.concept.name}”: pin its colour, on every slide`;
      edit.addEventListener('click', () => concepts.edit(targets.concept.name));
      actions.appendChild(edit);
    }
    const btn = h('button', 'cp-btn cp-detach', 'Detach from concept'); btn.type = 'button';
    btn.title = `take data-concept="${targets.concept.name}" off this ${targets.concept.tag}, then colour it by hand`;
    btn.addEventListener('click', () => onDetach?.(targets.concept));
    actions.appendChild(btn);
    note.appendChild(actions);
    body.appendChild(note);
  }

  function render() {
    const focus = document.activeElement?.dataset?.chan && el.contains(document.activeElement)
      ? [document.activeElement.className, document.activeElement.dataset.chan] : null;
    main.textContent = '';
    if (side === 'type') {
      const body = h('div', 'cp-body cp-type');
      renderType(body);
      main.appendChild(body);
    } else {
      // each part wears the colour it has now, so the switch reads as a legend of the shape
      const now = (s) => { const c = targets[s].length ? current(s) : null; return c ? rgbToHex(c) : null; };
      main.appendChild(segmented('cp-side', 'What to color', [
        { id: 'fill', label: 'Fill', chip: now('fill'), disabled: !targets.fill.length, title: targets.fill.length ? 'the shape’s background' : 'nothing here has a background to color' },
        { id: 'stroke', label: 'Stroke', chip: now('stroke'), disabled: !targets.stroke.length, title: targets.stroke.length ? 'the shape’s border, and how wide it is' : 'nothing here has a border' },
        { id: 'text', label: 'Text', chip: now('text'), disabled: !targets.text.length, title: targets.text.length ? 'the text on it' : 'this shape carries no text' },
      ], side, (id) => { side = colourSide = id; if (picks[side] === undefined || picks[side] === null || picks[side].startsWith('var(')) syncFromTarget(); else setRgb(hexToRgb(picks[side])); render(); }));
      if (side === 'stroke') renderWidth(main);
      if (side === 'fill') renderConceptRow(main);
      // held to the brand (SPEC BRAND_PALETTE), a literal colour is exactly what leaves it: no Custom
      if (brand?.locked && tab === 'custom') tab = 'theme';
      if (!brand?.locked) main.appendChild(segmented('cp-tabs', 'Color source', [{ id: 'theme', label: 'Theme' }, { id: 'custom', label: 'Custom' }], tab, (id) => {
        tab = id;
        // Custom opens on the colour the target HAS — a token pick included — so the sliders start from what you see
        if (tab === 'custom' && (picks[side] === undefined || picks[side] === null || picks[side].startsWith('var('))) syncFromTarget();
        render();
      }));
      const body = h('div', 'cp-body');
      body.dataset.tab = tab;
      // the Fill of a concept shape is the deck's (SPEC SVG_DIAGRAMS): the
      // concept repaints it on every load, so a fill picked here would be
      // lost; the side says so and offers the one thing that would take
      if (side === 'fill' && targets.concept) renderConcept(body); else (tab === 'theme' ? renderTheme : renderCustom)(body);
      main.appendChild(body);
    }
    const foot = h('div', 'cp-foot');
    const reset = h('button', 'cp-btn cp-reset', 'Reset'); reset.type = 'button';
    reset.title = side === 'type' ? 'take the type set here off — back to what the theme or the markup gives it'
      : 'take the colour set here off — back to what the theme or the markup gives it';
    reset.addEventListener('click', () => {
      const changes = [];
      if (side === 'type') {
        for (const p of TYPE_PROPS) { typePicks[p] = null; for (const t of targets.text) { paint([t], propFor(t, p), null); changes.push({ t, prop: propFor(t, p), value: null }); } }
      } else {
        picks[side] = null; paint(targets[side], null, null); changes.push(...sideChanges(side, null));
        if (side === 'stroke') { picks.width = null; for (const t of targets.stroke) { paint([t], widthProp(t), null); changes.push({ t, prop: widthProp(t), value: null }); } }
      }
      render();
      commit(changes);
    });
    foot.append(reset, h('span', 'cp-spacer'), h('span', 'cp-saved', `saved as you pick · ${UNDO_CHORD} takes it back`));
    main.appendChild(foot);
    if (focus) el.querySelector(`.${focus[0].split(' ')[0]}[data-chan="${focus[1]}"]`)?.focus();
  }

  // The keys a control acts on stay here: Space or Enter on a swatch must not
  // also advance the deck, and a field's keys are its own. Everything else
  // goes on to the deck, the panel being a reference beside it: `Z` undoes
  // the pick just saved, the arrows walk the slides. The deck never hears
  // keys typed in a field, so a field's Enter (keep what is typed) and Esc
  // (the panel's) are answered here.
  el.addEventListener('keydown', (e) => {
    if (isImeKey(e)) return;
    const field = /^(input|textarea|select)$/i.test(e.target.tagName);
    if (field || e.key === ' ' || e.key === 'Enter' || e.key === 'Escape') e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); onEscape(); }
    else if (e.key === 'Enter' && /^input$/i.test(e.target.tagName)) {
      e.preventDefault();
      e.target.dispatchEvent(new Event('change'));
    }
  });

  syncFromTarget();
  render();
  return {
    el,
    side: () => side,
    /** Switch to 'type', or back to 'colors' (the colour side last shown), keeping what was picked. */
    setSide(s) {
      const next = s === 'type' ? 'type' : s === 'colors' ? colourSide : (targets[s]?.length ? s : firstSide);
      if (next === side) return;
      side = next;
      syncFromTarget();
      render();
    },
    /** Every save asked for so far, landed (or refused). */
    settled: () => queue,
  };
}
