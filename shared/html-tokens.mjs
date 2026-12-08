// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

const VOID = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);
// ── markup as a browser's tokenizer reads it (PRESENTING_EDITING, the clipboard) ──

/**
 * The elements whose content a browser reads as text, not tags, until their
 * own end tag: what `htmlTokens` hands back as one `rawtext` token.
 */
export const RAW_TEXT_ELEMENTS = new Set([
  'script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'textarea', 'title', 'plaintext',
]);

const isWs = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\f' || c === '\r';
const isAlpha = (c) => (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z');
/** ASCII lower case only, as the tokenizer folds names: `toLowerCase` can change a string's length. */
const asciiLower = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

/**
 * One tag from `at` (`<name` or `</name`), read by the tokenizer's own rules
 * (HTML Living Standard, tokenization): a name runs to whitespace, `/` or `>`
 * whatever else it holds, a quote only opens a value after `=`, and a tag
 * the input ends inside is no tag at all (null).
 */
function readTag(s, at, isEnd) {
  let i = at + (isEnd ? 2 : 1);
  const nameStart = i;
  while (i < s.length && !isWs(s[i]) && s[i] !== '/' && s[i] !== '>') i++;
  const rawName = s.slice(nameStart, i);
  const attrs = [];
  let sep = '';
  for (;;) {
    const w = i;
    while (i < s.length && isWs(s[i])) i++;
    sep += s.slice(w, i);
    if (i >= s.length) return null;
    if (s[i] === '>') return { rawName, attrs, selfClosing: false, trail: sep, end: i + 1 };
    if (s[i] === '/') {
      if (i + 1 >= s.length) return null;
      if (s[i + 1] === '>') return { rawName, attrs, selfClosing: true, trail: sep, end: i + 2 };
      sep += '/';
      i++;
      continue;
    }
    const ns = i++;
    const start = ns - sep.length;
    while (i < s.length && !isWs(s[i]) && s[i] !== '/' && s[i] !== '>' && s[i] !== '=') i++;
    const rawAttr = s.slice(ns, i);
    let j = i;
    while (j < s.length && isWs(s[j])) j++;
    let value = null;
    let quote = '';
    let vStart = null;
    let vEnd = null;
    if (s[j] === '=') {
      j++;
      while (j < s.length && isWs(s[j])) j++;
      if (j >= s.length) return null;
      if (s[j] === '"' || s[j] === "'") {
        quote = s[j];
        const close = s.indexOf(quote, j + 1);
        if (close === -1) return null;
        vStart = j + 1;
        vEnd = close;
        value = s.slice(vStart, vEnd);
        i = close + 1;
      } else {
        const vs = j;
        while (j < s.length && !isWs(s[j]) && s[j] !== '>') j++;
        vStart = vs;
        vEnd = j;
        value = s.slice(vStart, vEnd);
        i = j;
      }
    }
    attrs.push({ rawName: rawAttr, name: asciiLower(rawAttr), value, quote, lead: sep,
      start, nameStart: ns, end: i, vStart, vEnd });
    sep = '';
  }
}

/**
 * `html` as the tokens a browser's tokenizer makes of it, in order, each with
 * its `start`/`end` offsets:
 *
 *   { type: 'text', raw }                       characters, a `<` that opens nothing included
 *   { type: 'start', name, rawName, attrs, selfClosing, trail }
 *   { type: 'end', name, rawName }
 *   { type: 'rawtext', name, raw }              what a RAW_TEXT_ELEMENTS element holds
 *   { type: 'comment' }                         a comment, a doctype, `<?…>`, `<![CDATA[…]]>`
 *   { type: 'eof' }                             a tag the input ends inside, which is nothing
 *
 * `attrs` are `{ name, rawName, value, quote, lead }`: `value` is null for
 * a bare name, as written (no character reference decoded). Attribute and
 * value offsets are absolute, with null value offsets for a bare name;
 * `lead` is what
 * stood before it. Names are ASCII-lowercased in `name`, as written in
 * `rawName`. Read without knowing where it lands, so an `<svg>`'s `<title>`
 * is read as text the way an HTML one is: a reader that keeps markup can
 * only see less of it, never a tag the browser does not.
 */
export function htmlTokens(html) {
  const s = String(html ?? '');
  /** @type {HtmlToken[]} */
  const out = [];
  let textFrom = 0;
  const flushText = (to) => {
    if (to > textFrom) out.push({ type: 'text', raw: s.slice(textFrom, to), start: textFrom, end: to });
  };
  const toGt = (from) => { const e = s.indexOf('>', from); return e === -1 ? s.length : e + 1; };
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '<') { i++; continue; }
    const c = s[i + 1];
    if (isAlpha(c ?? '')) {
      const t = readTag(s, i, false);
      flushText(i);
      if (!t) { out.push({ type: 'eof', start: i, end: s.length }); i = textFrom = s.length; break; }
      const name = asciiLower(t.rawName);
      out.push({ type: 'start', name, ...t, start: i });
      i = textFrom = t.end;
      if (RAW_TEXT_ELEMENTS.has(name)) {
        let close = s.length;
        if (name !== 'plaintext') {
          const re = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi');
          re.lastIndex = i;
          const m = re.exec(s);
          if (m) close = m.index;
        }
        out.push({ type: 'rawtext', name, raw: s.slice(i, close), start: i, end: close });
        i = textFrom = close;
      }
      continue;
    }
    if (c === '/') {
      const n = s[i + 2];
      if (n === undefined) { i += 2; continue; } // `</` at the very end is text
      flushText(i);
      if (isAlpha(n)) {
        const t = readTag(s, i, true);
        if (!t) { out.push({ type: 'eof', start: i, end: s.length }); i = textFrom = s.length; break; }
        out.push({ type: 'end', name: asciiLower(t.rawName), rawName: t.rawName, start: i, end: t.end });
        i = textFrom = t.end;
      } else {
        const end = n === '>' ? i + 3 : toGt(i + 2);
        out.push({ type: 'comment', start: i, end });
        i = textFrom = end;
      }
      continue;
    }
    if (c === '!' || c === '?') {
      flushText(i);
      let end;
      if (s.startsWith('<!--', i)) {
        const k = i + 4;
        if (s[k] === '>') end = k + 1;
        else if (s.startsWith('->', k)) end = k + 2;
        else {
          const a = s.indexOf('-->', k);
          const b = s.indexOf('--!>', k);
          end = a === -1 && b === -1 ? s.length
            : b === -1 || (a !== -1 && a < b) ? a + 3 : b + 4;
        }
      } else end = toGt(i + 2);
      out.push({ type: 'comment', start: i, end });
      i = textFrom = end;
      continue;
    }
    i++;
  }
  flushText(s.length);
  return out;
}

/**
 * @typedef {{ start: number, end: number, name?: string, rawName?: string, raw?: string,
 *   attrs?: ReturnType<typeof readTag>['attrs'], selfClosing?: boolean }} TokenRange
 * @typedef {TokenRange & (
 *   { type: 'start', name: string, rawName: string, attrs: ReturnType<typeof readTag>['attrs'], selfClosing: boolean, trail: string } |
 *   { type: 'end', name: string, rawName: string } |
 *   { type: 'rawtext', name: string, raw: string } |
 *   { type: 'text', raw: string } | { type: 'comment' | 'eof' })} HtmlToken
 */

const CELLS = ['td', 'th'];
const ROW_GROUPS = ['thead', 'tbody', 'tfoot'];
const AUTO_CLOSE = {
  li: [['li'], ['ul', 'ol', 'menu']],
  dt: [['dt', 'dd'], ['dl']],
  dd: [['dt', 'dd'], ['dl']],
  option: [['option'], ['select', 'datalist', 'optgroup']],
  optgroup: [['option', 'optgroup'], ['select']],
  tr: [['tr'], ['table', ...ROW_GROUPS]],
  td: [CELLS, ['tr', 'table']],
  th: [CELLS, ['tr', 'table']],
};
const ROW_GROUP_CLOSE = [ROW_GROUPS, ['table']];
const CLOSE_P = new Set([
  'address', 'article', 'aside', 'blockquote', 'div', 'dl', 'fieldset', 'footer',
  'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'main',
  'menu', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul',
]);
const P_CLOSE = [['p'], ['button', 'table', 'td', 'th', 'template']];

/** @typedef {{tag: string, attrs: string, start: number, children: HtmlNode[], comments: HtmlToken[], end?: number, outerEnd?: number, openEnd?: number, foreign?: boolean}} HtmlNode */

function closeStack(stack, index, start, end = start) {
  for (let i = index; i < stack.length; i++) {
    stack[i].end = start;
    stack[i].outerEnd = start;
  }
  stack[index].outerEnd = end;
  stack.length = index;
}

/**
 * @param {HtmlNode[]} stack
 * @param {string[][]} rules
 * @param {number} start
 */
function closeOptional(stack, [targets, boundaries], start) {
  // Close the outermost target in this scope (e.g. optgroup and its option).
  let target = -1;
  for (let i = stack.length - 1; i > 0; i--) {
    const { tag } = stack[i];
    if (boundaries.includes(tag) || tag === 'template') break;
    if (targets.includes(tag)) target = i;
  }
  if (target > 0) closeStack(stack, target, start);
}

/** Source tree with content and outer ranges. Unfinished markup ends at EOF. */
export function parseHtmlTree(html, { fragment = false, impliedCloses = true } = {}) {
  /** @type {HtmlNode} */
  const root = { tag: '#root', attrs: '', start: 0, children: [], comments: [] };
  const stack = [root];
  for (const token of htmlTokens(html)) {
    const { name: tag, start, end, selfClosing, type } = token;
    if (type === 'comment') {
      stack.at(-1).comments.push(token);
      continue;
    }
    if (type === 'end') {
      const index = stack.findLastIndex((node) => node.tag === tag || node.tag === 'template');
      if (index > 0 && stack[index].tag === tag) closeStack(stack, index, start, end);
      continue;
    }
    if (type !== 'start') continue;
    const optional = ROW_GROUPS.includes(tag) ? ROW_GROUP_CLOSE : Object.hasOwn(AUTO_CLOSE, tag) && AUTO_CLOSE[tag];
    if (impliedCloses && optional) closeOptional(stack, optional, start);
    if (impliedCloses && CLOSE_P.has(tag)) closeOptional(stack, P_CLOSE, start);
    const parent = stack.at(-1);
    const foreign = tag === 'svg' || tag === 'math' || (parent.foreign && parent.tag !== 'foreignobject');
    const empty = VOID.has(tag) || (selfClosing && (foreign || (fragment && !RAW_TEXT_ELEMENTS.has(tag))));
    const attrs = html.slice(start + 1 + token.rawName.length, end - (selfClosing ? 2 : 1));
    const node = {
      tag, attrs, start, openEnd: end, end: empty ? end : html.length,
      outerEnd: empty ? end : html.length, children: [], comments: [], foreign,
    };
    parent.children.push(node);
    if (!empty) stack.push(node);
  }
  return root;
}
