// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Just enough of the DOM for an editor module's pure parts to read a slide
// under Node: elements and text nodes in a tree, and the simple selectors those
// modules ask with (`tag`, `.class`, `[attr]`, `[attr="v"]`, combined, in a
// comma list, and `:scope > …` for a child). Anything else throws, so a test
// never passes on a selector this fake reads wrong.

const SIMPLE = /^([a-z][a-z0-9-]*|\*)?((?:\.[\w-]+|\[[\w-]+(?:="[^"]*")?\])*)$/i;

function matchesOne(node, sel) {
  const m = SIMPLE.exec(sel.trim());
  if (!m) throw new Error(`fake-nodes: selector not understood: "${sel}"`);
  const [, tag, rest] = m;
  if (tag && tag !== '*' && node.tagName !== tag.toUpperCase()) return false;
  for (const [, cls, attr, value] of rest.matchAll(/\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)) {
    if (cls && !node.classList.contains(cls)) return false;
    if (attr && (!node.hasAttribute(attr) || (value !== undefined && node.getAttribute(attr) !== value))) return false;
  }
  return true;
}

const elementsUnder = (node) => node.children.flatMap((c) => [c, ...elementsUnder(c)]);

function select(node, selector) {
  const out = new Set();
  for (const part of selector.split(',')) {
    const child = /^\s*:scope\s*>\s*(.+)$/.exec(part);
    const pool = child ? node.children : elementsUnder(node);
    for (const el of pool) if (matchesOne(el, child ? child[1] : part)) out.add(el);
  }
  // document order, as the real one returns them
  return elementsUnder(node).filter((el) => out.has(el));
}

/** A text node. */
export const text = (data) => ({ nodeType: 3, data, parentNode: null, get parentElement() { return this.parentNode; } });

/**
 * An element: `h('td', { class: 'x', alt: 'y' }, 'words', h('b', {}, 'more'))`.
 * Strings become text nodes.
 */
export function h(tag, attrs = {}, ...kids) {
  const a = new Map(Object.entries(attrs).map(([k, v]) => [k.toLowerCase(), String(v)]));
  const childNodes = kids.map((k) => (typeof k === 'string' ? text(k) : k));
  const node = {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    parentNode: null,
    get parentElement() { return node.parentNode; },
    childNodes,
    get children() { return childNodes.filter((c) => c.nodeType === 1); },
    get textContent() { return childNodes.map((c) => (c.nodeType === 3 ? c.data : c.textContent)).join(''); },
    getAttribute: (k) => a.get(k.toLowerCase()) ?? null,
    hasAttribute: (k) => a.has(k.toLowerCase()),
    setAttribute: (k, v) => { a.set(k.toLowerCase(), String(v)); },
    classList: {
      contains: (c) => (a.get('class') ?? '').split(/\s+/).includes(c),
      [Symbol.iterator]: () => (a.get('class') ?? '').split(/\s+/).filter(Boolean)[Symbol.iterator](),
    },
    /** In the page: every node is, unless a test says `node.isConnected = false`. */
    isConnected: true,
    contains(other) {
      for (let n = other; n; n = n.parentNode) if (n === node) return true;
      return false;
    },
    matches: (sel) => sel.split(',').some((s) => matchesOne(node, s)),
    querySelectorAll: (sel) => select(node, sel),
    querySelector: (sel) => select(node, sel)[0] ?? null,
    closest(sel) {
      for (let n = node; n; n = n.parentNode) if (n.nodeType === 1 && n.matches(sel)) return n;
      return null;
    },
  };
  for (const c of childNodes) c.parentNode = node;
  return node;
}

const allUnder = (node) => (node.childNodes ?? []).flatMap((c) => [c, ...allUnder(c)]);

/**
 * `document.createTreeWalker` and `NodeFilter` for one test, over these
 * nodes (elements, text, or both), put back after it. A real walker starts on
 * the root and never returns it.
 */
export function installWalker(t) {
  const had = { doc: 'document' in globalThis, nf: 'NodeFilter' in globalThis };
  const prev = { doc: globalThis.document, nf: globalThis.NodeFilter };
  globalThis.NodeFilter = { SHOW_ELEMENT: 0x1, SHOW_TEXT: 0x4 };
  globalThis.document = {
    createTreeWalker(root, show) {
      const nodes = allUnder(root).filter((n) => ((show & 0x4) && n.nodeType === 3) || ((show & 0x1) && n.nodeType === 1));
      let i = 0;
      return { nextNode: () => (i < nodes.length ? nodes[i++] : null) };
    },
  };
  t.after(() => {
    if (had.doc) globalThis.document = prev.doc; else delete globalThis.document;
    if (had.nf) globalThis.NodeFilter = prev.nf; else delete globalThis.NodeFilter;
  });
}
