// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/** How long a count takes, in ms. */
export const COUNT_MS = 1400;

// the number inside the value: digits, with the separators between them
const NUMBER = /\d(?:[\d,.  ' ]*\d)?/;

/**
 * The number in a figure's text, as written: what comes before and after it,
 * its value, how many decimals it shows, and its decimal point and grouping
 * separator (null when it has none). `1,500` groups by a comma; `1,5` and
 * `1.5` have one decimal; `1.500,25` groups by a point and has a decimal
 * comma. Null when the text holds no digit.
 */
export function parseFigure(text) {
  const src = String(text ?? '');
  const m = NUMBER.exec(src);
  if (!m) return null;
  const run = m[0];
  let before = src.slice(0, m.index);
  const after = src.slice(m.index + run.length);
  let negative = false;
  if (/[-−]$/.test(before)) { negative = true; before = before.slice(0, -1); }
  const seps = [...run.matchAll(/[^\d]/g)].map((s) => ({ c: s[0], i: s.index }));
  let point = null; let group = null;
  if (seps.length) {
    const last = seps[seps.length - 1];
    const kinds = new Set(seps.map((s) => s.c));
    const tail = run.length - last.i - 1;
    if (kinds.size > 1) {
      // two kinds: the last one is the decimal point, the other groups
      if (last.c === ',' || last.c === '.') point = last.c;
      group = seps.find((s) => s.c !== point)?.c ?? null;
    } else if (seps.length === 1 && (last.c === '.' || (last.c === ',' && tail !== 3))) {
      point = last.c;   // one point, or one comma not followed by a group of three
    } else group = last.c;
  }
  const digits = point ? run.slice(0, run.lastIndexOf(point)) : run;
  const frac = point ? run.slice(run.lastIndexOf(point) + 1) : '';
  const whole = digits.replace(/[^\d]/g, '');
  const value = Number(`${whole}${frac ? `.${frac}` : ''}`) * (negative ? -1 : 1);
  if (!Number.isFinite(value)) return null;
  return { before, after, value, decimals: frac.length, point, group, sign: negative ? src[m.index - 1] : '' };
}

/** `v` written the way `fig` writes its number, its decimals, point and grouping kept. */
export function formatFigure(fig, v) {
  const neg = v < 0 && Math.abs(v) >= 0.5 * 10 ** -fig.decimals;
  const fixed = Math.abs(v).toFixed(fig.decimals);
  const [whole, frac] = fixed.split('.');
  const grouped = fig.group ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, fig.group) : whole;
  const sign = neg ? (fig.sign || '-') : '';
  return `${fig.before}${sign}${grouped}${frac ? `${fig.point ?? '.'}${frac}` : ''}${fig.after}`;
}

/** Where a count starts: `data-count-from`, a plain number (`50`, `1.5`, `-3`), else 0. */
export function countFrom(attr) {
  const n = Number(String(attr ?? '').trim().replace(/[\s,_]/g, ''));
  return String(attr ?? '').trim() && Number.isFinite(n) ? n : 0;
}

const easeOut = (t) => 1 - (1 - t) ** 3;

/** The text node a value's number is in: the first one holding a digit. */
function numberNode(el) {
  const walk = el.ownerDocument.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
  for (let t = walk.nextNode(); t; t = walk.nextNode()) if (/\d/.test(t.data)) return t;
  return null;
}

/** Sample a count from its authored text, independent of the clock painting it. */
export function figureCount(el) {
  const node = numberNode(el);
  const fig = node && parseFigure(node.data);
  if (!fig) return null;
  const from = countFrom(el.getAttribute('data-count-from'));
  if (from === fig.value) return null;
  const text = node.data;
  function at(ms) {
    if (ms >= COUNT_MS) return text;
    return formatFigure(fig, from + (fig.value - from) * easeOut(Math.max(0, ms) / COUNT_MS));
  }
  return { node, text, at };
}
