// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The color math the two theme graders (contrast.mjs, palette-rules.mjs) each
// carried a copy of — and the copies had drifted: only one parsed hsl(), only
// one saw the `white`/`black` keywords, and only one resolved var() references
// (so a token written `--accent: var(--brand)` was graded by one grader and
// silently skipped by the other). This is the single, superset implementation.
//
// NOT imported by test/themegen.test.mjs on purpose: that file keeps an
// independent copy of the contrast math so the theme GENERATOR can't grade its
// own homework. The constraint is "not the same code as src/core/themegen.js",
// which sharing this test-only module does not violate — but it is left alone
// to avoid the churn, and its independence is by design.

const NAMED = new Map([['white', [255, 255, 255, 1]], ['black', [0, 0, 0, 1]], ['transparent', [0, 0, 0, 0]]]);
const NUMBER = /^([+-]?(?:\d+\.\d+|\d+|\.\d+)(?:e[+-]?\d+)?)(%|deg|rad|grad|turn)?$/i;
const clamp = (n, max) => Math.min(max, Math.max(0, n));

function component(token, units) {
  const m = NUMBER.exec(token ?? '');
  const unit = m?.[2]?.toLowerCase() ?? '';
  if (!m || !Object.hasOwn(units, unit) || !Number.isFinite(Number(m[1]))) return NaN;
  return Number(m[1]) * units[unit];
}

/** Parse an sRGB CSS literal as [r,g,b,a], or null if unsupported or invalid. */
export function parseColorAlpha(str) {
  if (typeof str !== 'string') return null;
  const text = str.trim().toLowerCase();
  if (NAMED.has(text)) return [...NAMED.get(text)];
  if (/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(text)) {
    const raw = text.slice(1);
    const hex = raw.length < 5 ? [...raw].map((c) => c + c).join('') : raw;
    const rgba = hex.match(/../g).map((part) => parseInt(part, 16));
    return [...rgba.slice(0, 3), (rgba[3] ?? 255) / 255];
  }
  const m = /^(rgb|hsl)a?\(([^()]*)\)$/.exec(text);
  if (!m) return null;
  let channels, alpha;
  if (m[2].includes(',')) {
    channels = m[2].split(',').map((part) => part.trim());
    if (channels.length === 4) alpha = channels.pop();
    if (m[1] === 'rgb' && channels.some((part) => part.endsWith('%')) && !channels.every((part) => part.endsWith('%'))) return null;
  } else {
    const parts = m[2].split('/');
    if (parts.length > 2) return null;
    channels = parts[0].trim().split(/\s+/);
    if (parts.length === 2) alpha = parts[1].trim();
  }
  if (channels.length !== 3) return null;
  const a = alpha === undefined ? 1 : component(alpha, { '': 1, '%': 0.01 });
  if (!Number.isFinite(a)) return null;
  if (m[1] === 'rgb') {
    const rgb = channels.map((part) => {
      const n = component(part, { '': 1, '%': 1 });
      return part.endsWith('%') ? n / 100 * 255 : n;
    });
    return rgb.every(Number.isFinite) ? [...rgb.map((v) => clamp(v, 255)), clamp(a, 1)] : null;
  }
  const h0 = component(channels[0], { '': 1, deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 });
  const s0 = component(channels[1], { '%': 0.01 });
  const l0 = component(channels[2], { '%': 0.01 });
  if (![h0, s0, l0].every(Number.isFinite)) return null;
  const h = ((h0 % 360) + 360) % 360;
  const s = clamp(s0, 1), l = clamp(l0, 1);
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), mm = l - c / 2;
  const rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(h / 60)];
  return [...rgb.map((v) => Math.round((v + mm) * 255)), clamp(a, 1)];
}

/** A CSS color literal as [r,g,b]. Keeps the existing three-channel API. */
export const parseColor = (str) => parseColorAlpha(str)?.slice(0, 3) ?? null;

/** Every supported color in a literal or in a gradient's stops. */
export function colorsIn(value, { alpha = false } = {}) {
  const parse = alpha ? parseColorAlpha : parseColor;
  const single = parse(value);
  if (single) return [single];
  const gradient = typeof value === 'string' && /^\s*(?:repeating-)?(?:linear|radial|conic)-gradient\(([\s\S]*)\)\s*$/i.exec(value);
  if (!gradient) return [];
  const body = gradient[1];
  const parts = [];
  let depth = 0, start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '(') depth++;
    else if (body[i] === ')' && --depth < 0) return [];
    else if (body[i] === ',' && depth === 0) { parts.push(body.slice(start, i).trim()); start = i + 1; }
  }
  if (depth !== 0) return [];
  parts.push(body.slice(start).trim());
  const position = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:%|[a-z]+)?$/i;
  const header = /^(?:to |circle\b|ellipse\b|closest-|farthest-|at |from |in |[+-]?[\d.]+(?:deg|rad|grad|turn)\b)/i;
  const colors = [];
  for (const [i, part] of parts.entries()) {
    if (i === 0 && header.test(part)) continue;
    if (position.test(part)) continue; // a transition hint has a position and no color
    const literal = /^(#[\w-]+|(?:rgb|hsl)a?\([^)]*\)|white|black|transparent)(?=\s|$)/i.exec(part);
    const color = literal && parse(literal[1]);
    if (!color || part.slice(literal[0].length).trim().split(/\s+/).some((p) => p && !position.test(p))) return [];
    colors.push(color);
  }
  return colors.length >= 2 ? colors : [];
}

/** Paint a foreground (optional alpha) over an opaque sRGB background. */
export function compositeColor([r, g, b, alpha = 1], background) {
  return /** @type {[number, number, number]} */ ([r, g, b].map((v, i) => v * alpha + background[i] * (1 - alpha)));
}

/**
 * WCAG relative luminance of an [r,g,b].
 * @param {readonly [number, number, number]} rgb
 */
export function luminance([r, g, b]) {
  const lin = [r, g, b].map((v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

/** WCAG contrast ratio between two [r,g,b]. */
export function contrast(c1, c2) {
  const [l1, l2] = [luminance(compositeColor(c1, c2)), luminance(c2)].sort((a, b) => b - a);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** HSL (degrees and percentages) to 8-bit sRGB channels. */
export function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360; s = Math.max(0, Math.min(100, s)) / 100; l = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const seg = Math.floor(h / 60) % 6;
  const rgb = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][seg];
  return rgb.map((v) => Math.round((v + m) * 255));
}

/** [r,g,b] → { h(0–360), s(0–100), l(0–100), chroma(0–1) }. */
export function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const c = max - min;
  let h = 0;
  if (c) {
    if (max === r) h = ((g - b) / c) % 6;
    else if (max === g) h = (b - r) / c + 2;
    else h = (r - g) / c + 4;
    h = (h * 60 + 360) % 360;
  }
  const s = c === 0 ? 0 : c / (1 - Math.abs(2 * l - 1));
  return { h, s: s * 100, l: l * 100, chroma: c };
}

/**
 * Parse a theme's CSS custom properties into { tokens, exceptions }. var()
 * references are resolved (depth-limited) so `--accent: var(--brand)` grades as
 * its target. `exceptions` maps a rule id (R2, …) to the reason a theme file
 * declared with `rule-exception:`.
 */
export function parseTheme(css) {
  const tokens = {};
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of noComments.matchAll(/--([a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    tokens[m[1].toLowerCase()] = m[2].trim();
  }
  const resolve = (v, depth = 0) => {
    if (depth > 5) return v;
    return v.replace(/var\(--([a-z0-9-]+)\)/gi, (_, name) =>
      tokens[name.toLowerCase()] !== undefined ? resolve(tokens[name.toLowerCase()], depth + 1) : _);
  };
  for (const k of Object.keys(tokens)) tokens[k] = resolve(tokens[k]);
  const exceptions = {};
  for (const m of css.matchAll(/rule-exception:\s*(R\d)\s+([^\n*]+)/g)) {
    exceptions[m[1]] = m[2].trim();
  }
  return { tokens, exceptions };
}

// ── OKLab, for the nested diagram tones (SPEC SVG_DIAGRAMS, #541) ───────────
// A box drawn inside a panel is painted one lightness step of the panel's
// colour toward the ink — `color-mix(in oklab, <fill> 82%, <ink>)` in the
// runtime's stylesheet. The gate below needs the same mix in Node, so the
// conversion lives here, next to the WCAG math it shares a parser with.

const srgbToLinear = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const linearToSrgb = (v) => { const c = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055; return Math.round(Math.max(0, Math.min(1, c)) * 255); };

/** sRGB [r, g, b] (0–255) → OKLab [L, a, b] (Björn Ottosson's matrices). */
export function toOklab([r, g, b]) {
  const [lr, lg, lb] = [r, g, b].map(srgbToLinear);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

/**
 * OKLab [L, a, b] to sRGB [r, g, b] (0–255), clamped into gamut.
 * @param {readonly number[]} lab
 */
export function fromOklab([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s),
  ];
}

/** `color-mix(in oklab, c1 <w1>, c2)` — w1 as a fraction; the CSS default is the runtime's. */
export function mixOklab(c1, c2, w1) {
  const [A, B] = [toOklab(c1), toOklab(c2)];
  return fromOklab(A.map((v, i) => v * w1 + B[i] * (1 - w1)));
}

/** The share of the panel in a nested tone — `color-mix(in oklab, var(--d-fill-N) 82%, var(--d-text))`. */
export const NESTED_MIX = 0.82;

/** The nested tone of a panel colour toward the ink, as [r, g, b]. */
export const nestedTone = (fill, ink) => mixOklab(fill, ink, NESTED_MIX);

export const rgbToHex = ([r, g, b]) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
