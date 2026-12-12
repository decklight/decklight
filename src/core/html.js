// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Markup that escapes by default. Text from outside the runtime (a deck's
// words, a file name, a voice's name from the bridge, an agent's answer) goes
// into innerHTML through this tag, so forgetting to escape it is not possible
// by omission: every interpolation is escaped unless it is markup this tag
// built, or a string the caller wraps in raw() on purpose.
//
//   el.innerHTML = html`<li title="${name}">${name}</li>`;
//   el.innerHTML = html`<ul>${items.map((i) => html`<li>${i}</li>`)}</ul>`;
//
// Escaping is shared/escape.mjs's, correct in element content and in a
// double-quoted attribute (every attribute decklight writes is double-quoted).

import { escapeHtml } from '../../shared/escape.mjs';

/** Markup that is already safe: what html`` returns, or what raw() vouches for. */
class Markup {
  /** @param {string} s */
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}

/**
 * Trusted markup, inserted as is. The caller vouches for it: the runtime's own
 * icons and fixed strings, never text that came from outside.
 * @param {string} s
 */
export const raw = (s) => new Markup(String(s));

/**
 * One interpolated value: markup as is, an array as its items in order,
 * nothing for null, undefined and false, and anything else as escaped text.
 * @param {*} v
 * @returns {string}
 */
function part(v) {
  if (v instanceof Markup) return v.s;
  if (Array.isArray(v)) return v.map(part).join('');
  if (v == null || v === false) return '';
  return escapeHtml(v);
}

/**
 * The tag. Its result goes straight into innerHTML (it converts to a string),
 * or nests in another html`` unescaped.
 * @param {TemplateStringsArray} strings
 * @param {...*} values
 * @returns {Markup}
 */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += part(values[i]) + strings[i + 1];
  return new Markup(out);
}
