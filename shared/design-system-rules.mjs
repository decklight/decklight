// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * A design system's drawing rules (SPEC DESIGN_SYSTEM_RULES): the `rules`
 * block of `design-system.json`, read once here for everything that holds
 * something to it.
 *
 *   "rules": {
 *     "frameWidth": 1920,
 *     "weights": [400, 500, 600, 800],
 *     "radius": { "max": 4 },
 *     "stroke": { "max": 2 },
 *     "shadow": "none",
 *     "box": "cf-tile"
 *   }
 *
 * The rules are the design system's: decklight ships no values of its own. A
 * brand's numbers are its design file's, so `radius.max` and `stroke.max` are
 * in FRAME pixels, pixels of a frame `frameWidth` wide (1920 when left out),
 * and everything measured on a slide, which is `DECK_WIDTH` deck units wide,
 * is converted before it is compared.
 *
 * Three readers. The gate (`shared/design-system-format.mjs` checkPackage)
 * holds the package's own stylesheet, templates and themes to its rules, and
 * refuses one that breaks them. The runtime (`src/core/drawing-rules.js`)
 * measures each laid-out slide and marks what the DECK drew outside them, and
 * `decklight check` reads those marks off the print view (`readDrawing`).
 *
 * Pure: no DOM, no Node. `src/` and `cli/` both import it.
 */

/** The width of the design frame a rule's pixels are measured in, when the rules do not say. */
export const RULES_FRAME_WIDTH = 1920;
/** A slide's width in deck units (the stage's design size, SPEC DECK_ANATOMY). */
export const DECK_WIDTH = 1280;
/** How far over a limit a measurement may come out before it is reported, in frame px: rounding, not drawing. */
export const RULE_SLACK = 0.5;
/** How far off its box's centre a label may sit before `box-align` says so, in frame px. */
export const ALIGN_SLACK = 2;
/** A length this long, or longer, is a pill's or a circle's corner, never a box's (`border-radius: 999px`). */
const PILL_PX = 999;

const RULE_KEYS = new Set(['frameWidth', 'weights', 'radius', 'stroke', 'shadow', 'box']);
const CLASS_RE = /^-?[A-Za-z_][A-Za-z0-9_-]*$/;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isLimit = (v) => isObj(v) && typeof v.max === 'number' && Number.isFinite(v.max) && v.max >= 0;

/** What is wrong with a manifest's `rules`, as sentences; none when it is absent or well formed. */
export function rulesShapeProblems(manifest) {
  const r = manifest?.rules;
  if (r === undefined) return [];
  if (!isObj(r)) return ['rules must be an object: { "weights": [400, 600], "radius": { "max": 4 }, "stroke": { "max": 2 }, "shadow": "none", "box": "<class>" }, each key optional'];
  const out = [];
  for (const key of Object.keys(r)) {
    if (!RULE_KEYS.has(key)) out.push(`rules: ${JSON.stringify(key)} is not a rule — frameWidth, weights, radius, stroke, shadow or box`);
  }
  if (r.frameWidth !== undefined && !(typeof r.frameWidth === 'number' && Number.isFinite(r.frameWidth) && r.frameWidth > 0)) {
    out.push('rules: frameWidth must be the width of the design frame in pixels, a positive number (1920 when left out)');
  }
  if (r.weights !== undefined) {
    const ok = Array.isArray(r.weights) && r.weights.length > 0
      && r.weights.every((w) => Number.isInteger(w) && w >= 1 && w <= 1000) && new Set(r.weights).size === r.weights.length;
    if (!ok) out.push('rules: weights must be the type weights the brand draws, a list of whole numbers from 1 to 1000, each once, e.g. [400, 500, 600]');
  }
  for (const key of ['radius', 'stroke']) {
    if (r[key] !== undefined && !isLimit(r[key])) {
      out.push(`rules: ${key} must be { "max": <frame pixels> }, a number that is not negative — the largest ${key === 'radius' ? 'corner' : 'border'} a box may have`);
    }
  }
  if (r.shadow !== undefined && r.shadow !== 'none') out.push('rules: shadow states one thing, "none" — leave it out for a brand that draws shadows');
  if (r.box !== undefined && !(typeof r.box === 'string' && CLASS_RE.test(r.box))) out.push('rules: box must be the class of the design system\'s box component, e.g. "cf-tile"');
  return out;
}

/**
 * A manifest's rules, normalised: `{ frameWidth, weights, radius, stroke,
 * shadow, box }` with every rule it does not state `null`; `null` when it
 * states none (or states them wrongly: the gate has said so).
 */
export function rulesOf(manifest) {
  const r = manifest?.rules;
  if (!isObj(r) || rulesShapeProblems(manifest).length) return null;
  const rules = {
    frameWidth: r.frameWidth ?? RULES_FRAME_WIDTH,
    weights: r.weights ? [...r.weights].sort((a, b) => a - b) : null,
    radius: r.radius ? r.radius.max : null,
    stroke: r.stroke ? r.stroke.max : null,
    shadow: r.shadow === 'none' ? 'none' : null,
    box: r.box ?? null,
  };
  return rules.weights || rules.radius !== null || rules.stroke !== null || rules.shadow || rules.box ? rules : null;
}

/** Frame pixels in one deck unit, under `rules`. */
export const framePerUnit = (rules, deckWidth = DECK_WIDTH) => (rules?.frameWidth ?? RULES_FRAME_WIDTH) / (deckWidth > 0 ? deckWidth : DECK_WIDTH);

/** A weight as a number: `bold` is 700, `normal` 400; `null` for anything that is not a weight of its own (`bolder`, `inherit`, a `var()`). */
export function weightNumber(value) {
  const v = String(value ?? '').trim().toLowerCase().replace(/\s*!important$/, '');
  if (v === 'bold') return 700;
  if (v === 'normal') return 400;
  return /^\d{1,4}(?:\.\d+)?$/.test(v) ? Number(v) : null;
}

/** The weight of a `font` shorthand, or `null` when it states none of its own. */
export function fontShorthandWeight(value) {
  // everything before the size: style, variant, weight and stretch, in any order
  for (const token of String(value ?? '').trim().split(/\s+/)) {
    if (/^[\d.]+(?:px|pt|em|rem|%|vw|vh|ex|ch|cm|mm|in|pc)\b/i.test(token) || /^(?:xx?-small|small|medium|large|x{1,3}-large|smaller|larger)$/i.test(token)) return null;
    if (/^(?:bold|[1-9]\d{0,3})$/i.test(token)) return weightNumber(token);
  }
  return null;
}

/** The allowed weight nearest `w`, the heavier one when two are as near. */
export function nearestWeight(w, weights) {
  let best = null;
  for (const c of weights ?? []) {
    if (best === null || Math.abs(c - w) < Math.abs(best - w) || (Math.abs(c - w) === Math.abs(best - w) && c > best)) best = c;
  }
  return best;
}

/** "400, 500, 600 or 800". */
export function listWeights(weights) {
  const w = (weights ?? []).map(String);
  return w.length <= 1 ? w.join('') : `${w.slice(0, -1).join(', ')} or ${w.at(-1)}`;
}

/** A measurement in frame px as a reader says it: at most one decimal, no trailing `.0`. */
export const px = (n) => String(Math.round(n * 10) / 10);

/** Is a corner of radius `r` on a `w` by `h` box a pill's or a circle's: does it reach half the shorter side? */
export const isPillCorner = (r, w, h) => Math.min(w, h) > 0 && r >= Math.min(w, h) / 2 - 0.5;

/**
 * The largest value, to one decimal and never over, that still comes out at
 * `limit` frame px once multiplied by `scale` (frame px per unit of the value).
 */
export const withinLimit = (limit, scale) => (scale > 0 ? Math.floor((limit / scale) * 10 + 1e-6) / 10 : limit);

// ── the gate: a package held to its own rules ───────────────────────────────

const lineAt = (text, index) => text.slice(0, index).split('\n').length;

/** Every declaration of a stylesheet: `{ selector, prop, value, line }`, comments and at-rule preludes aside. */
function declarationsOf(css) {
  const text = String(css ?? '');
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const out = [];
  for (const rule of bare.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const selector = rule[1].trim().replace(/\s+/g, ' ');
    let at = rule.index + rule[1].length + 1;
    for (const decl of rule[2].split(';')) {
      const m = /^\s*(--[A-Za-z0-9_-]+|[a-z-]+)\s*:\s*([\s\S]*?)\s*$/i.exec(decl);
      if (m) out.push({ selector, prop: m[1].toLowerCase(), value: m[2], line: lineAt(text, at + decl.search(/\S/)) });
      at += decl.length + 1;
    }
  }
  return out;
}

/** Every px length a value names, as numbers. */
const pxLengths = (value) => [...String(value).matchAll(/(?<![\w.-])(\d*\.?\d+)px\b/gi)].map((m) => Number(m[1]));
const RADIUS_PROP = /^border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius$/;
const BORDER_WIDTH_PROP = /^border(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?(?:-width)?$/;

/**
 * What one declaration draws outside `rules`: `{ rule, msg }` or null. `who`
 * names the design system in the sentence. A value the declaration does not
 * state itself (`inherit`, a `var()`, a length in `em`) is not judged.
 */
export function declarationProblem(prop, value, rules, who) {
  const k = framePerUnit(rules);
  if (rules.weights && (prop === 'font-weight' || prop === 'font')) {
    const w = prop === 'font' ? fontShorthandWeight(value) : weightNumber(value);
    if (w !== null && !rules.weights.includes(w)) return { rule: 'rules-weight', msg: `${prop}: ${value} — ${who} draws ${listWeights(rules.weights)}` };
  }
  if (rules.radius !== null && RADIUS_PROP.test(prop)) {
    const over = pxLengths(value).filter((n) => n < PILL_PX && n * k > rules.radius + RULE_SLACK);
    if (over.length) return { rule: 'rules-radius', msg: `${prop}: ${value} is a ${px(Math.max(...over) * k)} px corner — ${who}'s corner is at most ${px(rules.radius)} px (of a ${rules.frameWidth} px frame)` };
  }
  if (rules.stroke !== null && (BORDER_WIDTH_PROP.test(prop) || prop === 'stroke-width')) {
    const lengths = prop === 'stroke-width' && /^\d*\.?\d+$/.test(String(value).trim()) ? [Number(value)] : pxLengths(value);
    const over = lengths.filter((n) => n * k > rules.stroke + RULE_SLACK);
    if (over.length) return { rule: 'rules-stroke', msg: `${prop}: ${value} is a ${px(Math.max(...over) * k)} px border — ${who}'s border is at most ${px(rules.stroke)} px (of a ${rules.frameWidth} px frame)` };
  }
  if (rules.shadow === 'none') {
    const v = String(value).trim().toLowerCase();
    if (prop === 'box-shadow' && !/^(?:none|inherit|initial|unset|revert|var\([^()]*\))(?:\s*!important)?$/.test(v)) return { rule: 'rules-shadow', msg: `box-shadow: ${value} — ${who} draws no shadows` };
    if ((prop === 'filter' || prop === 'backdrop-filter') && /\bdrop-shadow\(/.test(v)) return { rule: 'rules-shadow', msg: `${prop}: ${value} — ${who} draws no shadows` };
  }
  return null;
}

/**
 * What a package draws outside its own rules: `[{ file, line, rule, msg }]`
 * over its stylesheet, its templates' `style` and `font-weight` attributes,
 * and the themes drawn from its palette (`themes: [{ name, css }]`, each
 * theme's block as the server writes it).
 */
export function rulesPackageProblems(rules, { who = 'the design system', styles = null, templates = null, themes = [], manifestLine = () => 1 } = {}) {
  const out = [];
  if (!rules) return out;
  if (styles) {
    for (const d of declarationsOf(styles.text)) {
      if (/@font-face\b/i.test(d.selector)) continue;   // a face is a file, not a drawing
      const p = declarationProblem(d.prop, d.value, rules, who);
      if (p) out.push({ file: styles.file, line: d.line, ...p });
    }
    if (rules.box) {
      const selectors = String(styles.text ?? '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{[^{}]*\}/g, '{}');
      const cls = rules.box.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (!new RegExp(`\\.${cls}(?![A-Za-z0-9_-])`).test(selectors)) {
        out.push({ file: 'design-system.json', line: manifestLine('rules'), rule: 'rules-box', msg: `rules.box names .${rules.box}, which ${styles.file} never styles — name the class of the design system's box component` });
      }
    }
  }
  if (templates) {
    const html = String(templates.text ?? '');
    for (const a of html.matchAll(/\s(style|font-weight)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
      const value = a[2] ?? a[3] ?? '';
      const decls = a[1].toLowerCase() === 'style'
        ? value.split(';').map((d) => /^\s*([a-z-]+)\s*:\s*([\s\S]*?)\s*$/i.exec(d)).filter(Boolean).map((m) => [m[1].toLowerCase(), m[2]])
        : [['font-weight', value]];
      for (const [prop, v] of decls) {
        const p = declarationProblem(prop, v, rules, who);
        if (p) out.push({ file: templates.file, line: lineAt(html, a.index + 1), ...p });
      }
    }
  }
  for (const t of themes) {
    const tokens = {};
    for (const m of String(t.css ?? '').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) tokens[m[1].toLowerCase()] = m[2].trim();
    const say = (rule, msg) => out.push({ file: 'design-system.json', line: manifestLine('themes'), rule, msg: `theme ${t.name} ${msg}` });
    const k = framePerUnit(rules);
    const w = weightNumber(tokens['--heading-weight']);
    if (rules.weights && w !== null && !rules.weights.includes(w)) say('rules-weight', `sets --heading-weight: ${tokens['--heading-weight']} — ${who} draws ${listWeights(rules.weights)}`);
    const r = pxLengths(tokens['--block-radius'] ?? '').filter((n) => n < PILL_PX && n * k > rules.radius + RULE_SLACK);
    if (rules.radius !== null && r.length) say('rules-radius', `sets --block-radius: ${tokens['--block-radius']}, a ${px(Math.max(...r) * k)} px corner — ${who}'s corner is at most ${px(rules.radius)} px (of a ${rules.frameWidth} px frame)`);
    if (rules.shadow === 'none' && tokens['--shadow'] !== undefined && tokens['--shadow'].toLowerCase() !== 'none') {
      say('rules-shadow', `draws a shadow (--shadow: ${tokens['--shadow']}) — rules.shadow is "none": state "--shadow": "none" in the theme's tokens`);
    }
  }
  return out;
}

// ── what a slide drew: the runtime's marks, read by `decklight check` ───────

/** The findings a slide can carry, in the order they are said, and how loud each is. */
export const DRAWING_RULES = Object.freeze({
  'type-weight': 'warn', 'box-radius': 'warn', 'box-stroke': 'warn', 'box-shadow': 'warn', 'box-align': 'hint', 'box-component': 'hint',
});

/** `first, second, third and 4 more`. */
function firstThree(said) {
  const shown = said.slice(0, 3).join(', ');
  return said.length > 3 ? `${shown} and ${said.length - 3} more` : shown;
}

/**
 * One finding's sentence, from what the runtime measured: `items` are
 * `{ said }`, each already naming its element, its value and where the value
 * came from. One sentence for the terminal and the panel alike.
 */
export function drawingMessage(rule, items, { who, rules }) {
  const said = firstThree(items.map((i) => i.said));
  if (rule === 'type-weight') return `${said} — ${who} draws ${listWeights(rules.weights)}`;
  if (rule === 'box-radius') return `${said} — ${who}'s corner is at most ${px(rules.radius)} px`;
  if (rule === 'box-stroke') return `${said} — ${who}'s border is at most ${px(rules.stroke)} px`;
  if (rule === 'box-shadow') return `${said} — ${who} draws no shadows`;
  if (rule === 'box-component') return `${said} — ${who} has a box component, class="${rules.box}"`;
  return said;
}

/** A slide's findings as its `data-drawing` attribute: `rule:message|rule:message`, each message percent-encoded. */
export function encodeDrawing(findings) {
  return findings.map((f) => `${f.rule}:${encodeURIComponent(f.message)}`).join('|');
}

/** A `data-drawing` attribute read back: `[{ rule, level, message }]`, anything it does not know left out. */
export function readDrawing(attr) {
  const out = [];
  for (const part of String(attr ?? '').split('|')) {
    const at = part.indexOf(':');
    const rule = at > 0 ? part.slice(0, at) : '';
    if (!Object.hasOwn(DRAWING_RULES, rule)) continue;
    let message = part.slice(at + 1);
    try { message = decodeURIComponent(message.replace(/&amp;/g, '&')); } catch { /* said as it came */ }
    if (message) out.push({ rule, level: DRAWING_RULES[rule], message });
  }
  return out;
}
