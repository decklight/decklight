// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { fileIndexOf } from './design-system.js';

/** Children the engine put on a slide: not the file's, never moved, never counted. */
const ENGINE_CHILD = '.slide-bg, .decklight-hero-logo, .decklight-steps, [data-ds-injected]';
/** What a slide carries rather than shows (DECK_ANATOMY): it stays where it is. */
const CARRIED = 'aside.notes, aside.sources, aside.rehearse, aside.callouts, nav.steps, script, style';
/**
 * The slide's authored top-level elements in FILE order: on a design-system
 * slide the ones the template moved (by the index they had in the file), on
 * any other its own children less the engine's.
 */
export function authoredList(sec) {
  const marked = [...sec.querySelectorAll('*')].filter((e) => fileIndexOf(e) !== undefined && e.closest('section') === sec);
  if (marked.length) return marked.sort((a, b) => fileIndexOf(a) - fileIndexOf(b));
  return [...sec.children].filter((c) => !c.matches(ENGINE_CHILD));
}
/** What the slide shows, in file order: the elements a move reorders. */
export const contentOf = (sec) => authoredList(sec).filter((c) => !c.matches(CARRIED));
/** An element's raw index among its slide's children in the file: what the element routes address. */
export const rawIndexOf = (sec, el) => fileIndexOf(el) ?? authoredList(sec).indexOf(el);
/**
 * The live element the FILE's element-child `path` below the slide's section
 * names (cli/check.mjs's `at`): its first step a raw index among
 * the section's children in the file, the rest element children below it.
 * Null when the page has no such node, or one of another tag.
 */
export function fileElementAt(sec, path, tag = null) {
  if (!sec || !Array.isArray(path) || !path.length) return null;
  const top = authoredList(sec).find((e) => rawIndexOf(sec, e) === path[0]);
  let node = top ?? null;
  for (const i of path.slice(1)) node = node?.children?.[i] ?? null;
  return node && (!tag || node.tagName.toLowerCase() === String(tag).toLowerCase()) ? node : null;
}
