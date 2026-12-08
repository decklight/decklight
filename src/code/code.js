// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Code highlighting + line stepping — SPEC CODE_AND_MATH.
// Slim highlight.js registration (13 languages), themed via --hl-* tokens.
// `data-lines` registers a build provider (one step per segment), and
// `data-callouts` names what each step lights, beside its lines (#1182).

import hljs from 'highlight.js/lib/core';
import sql from 'highlight.js/lib/languages/sql';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import python from 'highlight.js/lib/languages/python';
import bash from 'highlight.js/lib/languages/bash';
import yaml from 'highlight.js/lib/languages/yaml';
import json from 'highlight.js/lib/languages/json';
import java from 'highlight.js/lib/languages/java';
import go from 'highlight.js/lib/languages/go';
import rust from 'highlight.js/lib/languages/rust';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import plaintext from 'highlight.js/lib/languages/plaintext';
import { calloutBlocks, calloutSteps, calloutsOf } from '../../shared/code-options.mjs';

hljs.registerLanguage('sql', sql);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('python', python);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('json', json);
hljs.registerLanguage('java', java);
hljs.registerLanguage('go', go);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('plaintext', plaintext);
hljs.registerAliases(['js'], { languageName: 'javascript' });
hljs.registerAliases(['ts'], { languageName: 'typescript' });
hljs.registerAliases(['shell', 'sh', 'zsh'], { languageName: 'bash' });
hljs.registerAliases(['html'], { languageName: 'xml' });
hljs.registerAliases(['text', 'plain'], { languageName: 'plaintext' });

/**
 * `source` highlighted as `language` (one hljs registers), as the markup of
 * hljs spans, or null for a language it does not know. For a conversation's
 * tool turns (DECK_ANATOMY), coloured as code without being a code block.
 */
export function highlightText(source, language) {
  if (!hljs.getLanguage(language)) return null;
  return hljs.highlight(String(source), { language, ignoreIllegals: true }).value;
}

/**
 * Parse `data-lines` ("1|3-5|all") into 1-based line-number segments.
 * Pure — unit-tested in test/builds.test.mjs.
 */
export function parseLineRanges(spec, totalLines) {
  return spec.split('|').map((seg) => {
    seg = seg.trim();
    if (seg === '' || seg === 'all') {
      return Array.from({ length: totalLines }, (_, i) => i + 1);
    }
    const out = [];
    for (const part of seg.split(',')) {
      const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
      if (!m) continue;
      const a = parseInt(m[1], 10);
      const b = m[2] ? parseInt(m[2], 10) : a;
      for (let n = a; n <= Math.min(b, totalLines); n++) out.push(n);
    }
    return out;
  });
}

// Split highlighted code into .code-line blocks, re-opening any hljs span
// that crosses a newline (multi-line comments/strings) on each new line.
function wrapLines(codeEl) {
  const lines = [[]];
  (function visit(node, path) {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const parts = child.nodeValue.split('\n');
        parts.forEach((t, i) => {
          if (i > 0) lines.push([]);
          if (t) lines[lines.length - 1].push({ path, text: t });
        });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        visit(child, [...path, child]);
      }
    }
  })(codeEl, []);

  while (lines.length && lines[lines.length - 1].length === 0) lines.pop();

  codeEl.textContent = '';
  for (const parts of lines) {
    const lineEl = document.createElement('span');
    lineEl.className = 'code-line';
    for (const { path, text } of parts) {
      let parent = lineEl;
      for (const orig of path) {
        let tail = parent.lastChild;
        if (!(tail && tail.__orig === orig)) {
          tail = orig.cloneNode(false);
          tail.__orig = orig;
          parent.appendChild(tail);
        }
        parent = tail;
      }
      parent.appendChild(document.createTextNode(text));
    }
    codeEl.appendChild(lineEl);
  }
  return codeEl.querySelectorAll(':scope > .code-line');
}

function segmentLabel(seg, totalLines) {
  if (seg.length === totalLines) return 'all lines';
  const sorted = [...seg];
  const ranges = [];
  let start = sorted[0];
  let prev = sorted[0];
  for (const n of sorted.slice(1)) {
    if (n === prev + 1) { prev = n; continue; }
    ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
    start = prev = n;
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return `lines ${ranges.join(',')}`;
}

/**
 * The registered highlighter, for the one other place in the runtime that
 * highlights: the element content editor (write mode). Exported rather than
 * re-imported so there is ONE registration — the thirteen languages above are
 * already in the bundle, so reusing them costs nothing, and a second `hljs`
 * would cost all of it again.
 */
export { hljs };

// ── callouts (#1182) ─────────────────────────────────────────────────────────
// A line step can name what it lights: `data-callouts="a|b|c"` on the <pre>,
// or `<aside class="callouts"><p data-step="2">…</p></aside>` on the slide for
// a label with markup. The current step's label is drawn in a gutter at the
// block's right, level with the middle of its lines, a bracket spanning them.
// A block whose room is too narrow for a gutter shows the one current label
// just under its lines instead, pushing nothing. When a narrow block must show
// several at once (`data-callouts-keep`, the printed page), each step gets a
// numbered marker in a slim column at the block's right, level with its lines,
// and the labels are listed under the code, by number: a legend in the block's
// own flow, so `data-fit` sizes the code to leave it room. The labels are
// layers the runtime adds inside the <pre> (after its <code>, so a path to the
// code is unchanged); they arrive and leave with their step, so they cost no
// click.

/** The room (CSS px of the slide) a block needs beside it before its callouts take a gutter. */
export const CALLOUT_GUTTER_ROOM = 640;

/** The label nodes the slide's callout asides give `pre`, by step (1-based). */
function asideCallouts(pre) {
  const sec = pre.closest('section');
  const asides = sec ? [...sec.querySelectorAll('aside.callouts')] : [];
  const out = new Map();
  if (!asides.length) return out;
  const blocks = [...sec.querySelectorAll('pre[data-lines]')].filter((p) => !p.closest('aside'));
  const tied = calloutBlocks(blocks.map((b) => ({ id: b.id })), asides.map((a) => ({ for: a.getAttribute('data-for') })));
  const me = blocks.indexOf(pre);
  asides.forEach((a, k) => {
    if (tied[k] !== me || me < 0) return;
    const entries = [...a.children];
    calloutSteps(entries.map((e) => e.getAttribute('data-step') ?? undefined)).forEach((s, j) => out.set(s, entries[j]));
  });
  return out;
}

/**
 * Build `pre`'s callout layer for its `segments`, or take it away when no step
 * has a label. Returns the callouts, one per step (null for a step without).
 */
function buildCallouts(pre, segments) {
  pre.querySelector(':scope > .code-callouts')?.remove();
  pre.querySelector(':scope > .code-callout-legend')?.remove();
  const fromAttr = calloutsOf(pre.getAttribute('data-callouts'));
  const fromAside = asideCallouts(pre);
  const span = (cls, text) => {
    const el = document.createElement('span');
    el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  let num = 0;
  const entries = [];
  const items = segments.map((_, k) => {
    const node = fromAside.get(k + 1);
    const text = fromAttr[k];
    if (!node && !text) { entries.push(null); return null; }
    const n = String(++num);
    const words = () => {
      const label = span('code-callout-label');
      if (node) label.append(...[...node.childNodes].map((x) => x.cloneNode(true)));
      else label.textContent = text;
      return label;
    };
    const c = document.createElement('div');
    c.className = 'code-callout';
    c.dataset.step = String(k + 1);
    c.append(span('code-callout-bracket'), words(), span('code-callout-mark', n));
    // the same label in the legend a narrow block lists under its code
    const e = document.createElement('div');
    e.className = 'code-callout-entry';
    e.dataset.step = String(k + 1);
    e.append(span('code-callout-mark', n), words());
    entries.push(e);
    return c;
  });
  const has = items.some(Boolean);
  pre.classList.toggle('has-callouts', has);
  if (!has) {
    pre.classList.remove('callouts-gutter', 'callouts-under', 'callouts-legend');
    pre.__dlCallouts = null;
    return items;
  }
  const layer = document.createElement('div');
  layer.className = 'code-callouts';
  layer.append(...items.filter(Boolean));
  const legend = document.createElement('div');
  legend.className = 'code-callout-legend';
  legend.append(...entries.filter(Boolean));
  pre.append(layer, legend);
  pre.__dlCallouts = { layer, legend, items, entries, segments };
  return items;
}

const px = (v) => parseFloat(v) || 0;
const setPx = (el, prop, v) => {
  const s = `${Math.round(v * 100) / 100}px`;
  if (el.style[prop] !== s) el.style[prop] = s;
};

/**
 * Does `pre` show its walk whole here (the printed page, the pptx picture),
 * so every one of its labels at once?
 */
function printedWhole(pre) {
  return !!pre.closest('.decklight-print, .decklight-capture-print') && pre.getAttribute('data-lines-print') !== 'last';
}

/**
 * Lay `pre`'s callouts out against its lines as they stand: which side they
 * take (a gutter; under the lines when the room is narrow; or, narrow and
 * showing several at once, numbered markers beside the lines and a legend
 * under them), and where each one sits. Every callout is placed, shown or
 * not, so a step only changes which are seen. Nothing is measured on a block
 * that is not laid out.
 */
export function placeCallouts(pre) {
  const c = pre.__dlCallouts;
  if (!c || !pre.isConnected || !pre.offsetWidth) return;
  const parent = pre.parentElement;
  const pcs = getComputedStyle(parent);
  const room = parent.clientWidth - px(pcs.paddingLeft) - px(pcs.paddingRight);
  const gutter = room >= CALLOUT_GUTTER_ROOM;
  const legend = !gutter && (pre.hasAttribute('data-callouts-keep') || printedWhole(pre));
  pre.classList.toggle('callouts-gutter', gutter);
  pre.classList.toggle('callouts-legend', legend);
  pre.classList.toggle('callouts-under', !gutter && !legend);
  // the markers' column, like the gutter, is the block's right padding
  const side = gutter || legend;
  const lines = [...pre.querySelectorAll(':scope > code > .code-line')];
  const cs = getComputedStyle(pre);
  const padL = px(cs.paddingLeft), padR = px(cs.paddingRight), padT = px(cs.paddingTop), padB = px(cs.paddingBottom);
  const { layer, items, segments } = c;
  const width = pre.clientWidth;
  const bottom = pre.clientHeight - padB;
  if (side) {
    setPx(layer, 'left', width - padR);
    setPx(layer, 'width', Math.max(0, padR - padL));
  } else {
    setPx(layer, 'left', padL);
    setPx(layer, 'width', Math.max(0, width - padL - padR));
  }
  const placed = [];
  items.forEach((item, k) => {
    if (!item) return;
    const mine = segments[k].map((n) => lines[n - 1]).filter(Boolean);
    item.hidden = c.entries[k].hidden = !mine.length;
    if (!mine.length) return;
    const top = Math.min(...mine.map((l) => l.offsetTop));
    const end = Math.max(...mine.map((l) => l.offsetTop + l.offsetHeight));
    const label = item.querySelector('.code-callout-label');
    const h = label.offsetHeight;
    if (side) {
      setPx(item, 'top', top);
      setPx(item, 'height', end - top);
      // a marker sits at the middle of its bracket (CSS); a label is placed
      if (gutter) placed.push({ label, top, want: (top + end) / 2 - h / 2, h });
    } else {
      // just under its lines (its bottom padding is room too), or just over
      // them when the block ends there
      const below = end + h <= pre.clientHeight || top - h < 0;
      setPx(item, 'top', below ? end : top - h);
      setPx(item, 'height', h);
      label.style.removeProperty('top');
    }
  });
  if (!gutter) return;
  // labels level with their lines, nudged apart where two would overlap, and
  // kept inside the block
  const gap = 4;
  placed.sort((a, b) => a.want - b.want);
  let floor = padT;
  for (const p of placed) { p.at = Math.max(p.want, floor); floor = p.at + p.h + gap; }
  let ceiling = bottom;
  for (const p of [...placed].reverse()) { p.at = Math.max(padT, Math.min(p.at, ceiling - p.h)); ceiling = p.at - gap; }
  for (const p of placed) setPx(p.label, 'top', p.at - p.top);
}

/** Lay out every block's callouts on `section` (after a fit, a theme, a resize). */
export function placeAllCallouts(section) {
  if (!section?.offsetWidth) return;
  for (const pre of section.querySelectorAll('pre.has-callouts')) placeCallouts(pre);
}

/** Show the callouts for step `i`, in the code and in its legend: its own, and the earlier ones too with `data-callouts-keep`. */
function showCallouts(pre, i) {
  const c = pre.__dlCallouts;
  if (!c) return;
  const keep = pre.hasAttribute('data-callouts-keep');
  c.items.forEach((item, k) => {
    if (!item) return;
    for (const el of [item, c.entries[k]]) {
      el.classList.toggle('callout-on', k + 1 === i);
      el.classList.toggle('callout-kept', keep && k + 1 < i);
    }
  });
  placeCallouts(pre);
}

export function initCode(root, registerBuildProvider) {
  root.querySelectorAll('pre > code').forEach((codeEl) => {
    const langClass = [...codeEl.classList].find((c) => c.startsWith('language-'));
    const lang = langClass ? langClass.slice('language-'.length) : null;
    const source = codeEl.textContent.replace(/^\n/, '').replace(/\s+$/, '');
    if (lang && hljs.getLanguage(lang)) {
      codeEl.innerHTML = hljs.highlight(source, { language: lang }).value;
    } else {
      codeEl.textContent = source;
    }
    codeEl.classList.add('hljs');

    const pre = codeEl.parentElement;
    const lineEls = wrapLines(codeEl);
    // set up again after its settings changed (the inspector's Options tab):
    // what the attributes no longer ask for goes, steps included
    if (pre.hasAttribute('data-lines-numbers')) { pre.classList.add('line-numbers'); pre.__dlNumbered = true; }
    else if (pre.__dlNumbered) { pre.classList.remove('line-numbers'); pre.__dlNumbered = false; }

    const spec = pre.getAttribute('data-lines');
    if (!spec) {
      buildCallouts(pre, []);
      if (pre.classList.contains('stepping')) {
        pre.classList.remove('stepping', 'lines-last', 'lines-past');
        registerBuildProvider(pre, null);   // no steps of its own any more
      }
      return;
    }
    const segments = parseLineRanges(spec, lineEls.length);
    pre.classList.add('stepping');
    buildCallouts(pre, segments);

    // The walk's end is marked, never undone in the lines themselves: on its
    // last step the block wears `lines-last`, and `lines-past` once a later
    // build of the slide has followed it. decklight.css reads them with
    // `data-lines-end` and `data-lines-print` (where the walk ends lit: the
    // slide leaving, the overview, print, a still), so how a walk ends is
    // never one more step for `check` to count.
    registerBuildProvider(pre, {
      count: segments.length,
      label: (i) => (i === 0 ? 'code' : segmentLabel(segments[i - 1], lineEls.length)),
      apply(i) {
        pre.classList.toggle('lines-last', i === segments.length);
        showCallouts(pre, i);
        lineEls.forEach((l) => l.classList.remove('line-hl', 'line-dim'));
        if (i === 0) return;
        const seg = new Set(segments[i - 1]);
        const highlightAll = seg.size === lineEls.length;
        lineEls.forEach((l, idx) => {
          if (seg.has(idx + 1)) l.classList.add('line-hl');
          else if (!highlightAll) l.classList.add('line-dim');
        });
      },
      past(on) { pre.classList.toggle('lines-past', on); },
    });
  });
}
