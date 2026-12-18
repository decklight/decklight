// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * The quick fixes of a design system's drawing rules (SPEC
 * DESIGN_SYSTEM_RULES, PRESENTING_EDITING): `type-weight`, `box-radius` and
 * `box-stroke`, each setting what the deck wrote to the brand's value.
 *
 * Unlike the fixes of cli/check-fixes.mjs, the server cannot work these out
 * from the file: a corner's `rx` is right or wrong by how far its diagram is
 * scaled on the slide, and only the page measured that. So the PAGE says
 * what to write, as edits `{ slide, index, path, tag, kind, name, value }`
 * addressed the way every element edit is (cli/edit-address.mjs), and this
 * holds each to a closed set before it touches the file: one attribute or
 * one `style` declaration per edit, a name the rule owns, a plain number for
 * a value. Pure over the deck's text.
 */

import { badRequest } from './edit-errors.mjs';
import { checkPath, openElement, withAttr, withStyle } from './edit-address.mjs';

/** What each rule's fix may write: an attribute (`attr`) or a `style` declaration (`style`), by name. */
const WRITES = {
  'type-weight': { attr: ['font-weight'], style: ['font-weight'] },
  'box-radius': { attr: ['rx', 'ry'], style: ['rx', 'ry', 'border-radius'] },
  'box-stroke': { attr: ['stroke-width'], style: ['stroke-width', 'border-width'] },
};
/** The rules whose fix this is. */
export const DRAWING_FIX_RULES = Object.keys(WRITES);

const WEIGHT_VALUE = /^[1-9]\d{0,2}$|^1000$/;
const LENGTH_VALUE = /^\d{1,3}(?:\.\d)?(?:px)?$/;
const valueOk = (name, value) => typeof value === 'string' && (name === 'font-weight' ? WEIGHT_VALUE : LENGTH_VALUE).test(value);

/**
 * The deck with `edits` applied for `rule`: `{ html, count, slides }`, the
 * slides it touched in order. `slide` (when given) is the one slide every
 * edit must be on. An edit the rule does not own, or a path the file no
 * longer has, refuses the whole fix: nothing is half written.
 */
export function applyDrawingFixes(html, rule, edits, { slide = null } = {}) {
  const writes = WRITES[rule];
  if (!writes) throw badRequest(`${rule} has no drawing fix`);
  if (!Array.isArray(edits) || !edits.length || edits.length > 2000) throw badRequest('which elements? — the edits the page measured');
  let out = html;
  const slides = new Set();
  for (const ed of edits) {
    if (!ed || !Number.isInteger(ed.slide) || ed.slide < 1 || !Number.isInteger(ed.index) || ed.index < 0) throw badRequest('bad edit');
    if (slide !== null && ed.slide !== slide) throw badRequest(`an edit on slide ${ed.slide} in a fix for slide ${slide}`);
    checkPath(ed.path);
    if (!(ed.kind === 'attr' || ed.kind === 'style') || !writes[ed.kind].includes(ed.name)) throw badRequest(`not something the ${rule} fix writes: ${String(ed.kind).slice(0, 10)} ${String(ed.name).slice(0, 40)}`);
    if (!valueOk(ed.name, ed.value)) throw badRequest(`not a value the ${rule} fix writes: ${String(ed.value).slice(0, 40)}`);
    const e = openElement(out, ed.slide, ed.index);
    e.edit(ed.path, typeof ed.tag === 'string' ? ed.tag : null, (attrs, at) => {
      // an attribute is a diagram's; a style declaration is anyone's
      if (ed.kind === 'attr' && !at.inSvg) throw badRequest(`${ed.name} is an attribute of a diagram's shape, not of a <${at.found}>`);
      return ed.kind === 'attr' ? withAttr(attrs, ed.name, ed.value) : withStyle(attrs, ed.name, ed.value);
    });
    out = e.html();
    slides.add(ed.slide);
  }
  return { html: out, count: edits.length, slides: [...slides].sort((a, b) => a - b) };
}
