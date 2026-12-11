// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// What a bundle finds in a deck's markup, read the way a browser reads it
// (shared/html-tokens.mjs) rather than by a positional pattern: a stylesheet
// link whatever order its attributes are written in, the pictures a `srcset`
// or an SVG `<image href>` names, and every relative reference still left in
// the file once the bundle has inlined what it carries (PRESENTING_OUTPUT).
// Pure functions of strings, so each is tested with a line of HTML.

import { htmlTokens } from '../shared/html-tokens.mjs';

/** A URL a bundle leaves alone: a scheme (`data:`, `https:`, `mailto:`…), protocol-relative, a fragment, or nothing. */
export const isLocalRef = (url) => {
  const u = String(url ?? '').trim();
  return u !== '' && !u.startsWith('#') && !u.startsWith('//') && !/^[a-z][a-z\d+.-]*:/i.test(u);
};

const attr = (tag, name) => tag.attrs.find((a) => a.name === name);

/**
 * Every `<link>` that applies a stylesheet, in document order: its `rel` is a
 * list holding `stylesheet` (and not `alternate`, which is off until picked),
 * however its attributes are ordered or quoted. Links inside a script, a
 * style or a comment are text, not links, and are not returned.
 * @returns {{ start: number, end: number, tag: string, href: string }[]}
 */
export function stylesheetLinks(html) {
  const out = [];
  for (const t of htmlTokens(html)) {
    if (t.type !== 'start' || t.name !== 'link') continue;
    const rel = (attr(t, 'rel')?.value ?? '').toLowerCase().split(/[\t\n\f\r ]+/);
    const href = attr(t, 'href')?.value;
    if (!rel.includes('stylesheet') || rel.includes('alternate') || !href) continue;
    out.push({ start: t.start, end: t.end, tag: html.slice(t.start, t.end), href, media: attr(t, 'media')?.value ?? null });
  }
  return out;
}

/**
 * The `<style>` a stylesheet link becomes. Its `media` travels with it: a
 * `media="print"` sheet inlined bare would apply on screen.
 */
export const inlineStyle = (css, media = null) =>
  `<style${media == null ? '' : ` media="${media.replace(/"/g, '&quot;')}"`}>\n${css}\n</style>`;

/** The deck's theme link: the first stylesheet link whose href ends in `themes/<name>.css`. */
export function themeLink(html) {
  for (const l of stylesheetLinks(html)) {
    const m = /themes\/([\w-]+)\.css$/.exec(l.href);
    if (m) return { ...l, name: m[1] };
  }
  return null;
}

/** Replace each `[start, end)` span of `html`, last first so earlier offsets hold. */
export function spliceAll(html, edits) {
  let out = html;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/**
 * A `srcset` as its candidates (HTML Living Standard, parsing a srcset
 * attribute): a URL runs to whitespace, a trailing comma ends it, and its
 * descriptors run to the next comma.
 * @returns {{ url: string, descriptor: string }[]}
 */
export function parseSrcset(value) {
  const v = String(value ?? '');
  const out = [];
  let i = 0;
  while (i < v.length) {
    while (i < v.length && /[\s,]/.test(v[i])) i++;
    if (i >= v.length) break;
    let j = i;
    while (j < v.length && !/\s/.test(v[j])) j++;
    let url = v.slice(i, j);
    let descriptor = '';
    if (/,$/.test(url)) url = url.replace(/,+$/, '');
    else {
      let k = j;
      while (k < v.length && v[k] !== ',') k++;
      descriptor = v.slice(j, k).trim();
      j = k;
    }
    out.push({ url, descriptor });
    i = j;
  }
  return out;
}

export const formatSrcset = (candidates) => candidates
  .map((c) => (c.descriptor ? `${c.url} ${c.descriptor}` : c.url)).join(', ');

/**
 * Inline the pictures `srcset` (on `<img>` and `<source>`) and an SVG
 * `<image href>` / `xlink:href` name. `toUri(url, what)` answers a data: URI,
 * or null when the file is not there; each such miss is reported through
 * `missing(url)` and the reference is left as written.
 */
export function inlinePictureRefs(html, toUri, missing) {
  const edits = [];
  const rewrite = (a, text) => {
    const q = a.quote || '"';
    edits.push({ start: a.start, end: a.end, text: `${a.lead}${a.rawName}=${q}${text}${q}` });
  };
  for (const t of htmlTokens(html)) {
    if (t.type !== 'start') continue;
    if (t.name === 'img' || t.name === 'source') {
      const a = attr(t, 'srcset');
      if (!a?.value) continue;
      const cands = parseSrcset(a.value);
      let changed = false;
      for (const c of cands) {
        if (!isLocalRef(c.url)) continue;
        const uri = toUri(c.url, 'the srcset picture');
        if (uri) { c.url = uri; changed = true; } else missing(c.url);
      }
      if (changed) rewrite(a, formatSrcset(cands));
    } else if (t.name === 'image') {
      for (const a of t.attrs) {
        if ((a.name !== 'href' && a.name !== 'xlink:href') || !isLocalRef(a.value)) continue;
        const uri = toUri(a.value, 'the SVG image');
        if (uri) rewrite(a, uri); else missing(a.value);
      }
    }
  }
  return spliceAll(html, edits);
}

const URL_ATTRS = new Set(['src', 'href', 'xlink:href', 'srcset', 'poster']);
const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi;
const cssRefs = (css) => [...String(css).matchAll(CSS_URL)].map((m) => m.slice(1).find((x) => x !== undefined) ?? '');

/**
 * Every relative URL the markup still points at: any `src`, `href`,
 * `xlink:href`, `poster` or `srcset` candidate, and any `url()` or `@import`
 * in a `<style>` or a `style` attribute. Script contents are code, not
 * references, and are not read. Unique, in document order.
 */
export function relativeRefs(html) {
  const found = new Set();
  const add = (u) => { if (isLocalRef(u)) found.add(u.trim()); };
  for (const t of htmlTokens(html)) {
    if (t.type === 'rawtext' && t.name === 'style') cssRefs(t.raw).forEach(add);
    if (t.type !== 'start') continue;
    for (const a of t.attrs) {
      if (a.value == null) continue;
      if (a.name === 'srcset') parseSrcset(a.value).forEach((c) => add(c.url));
      else if (URL_ATTRS.has(a.name)) add(a.value);
      else if (a.name === 'style') cssRefs(a.value).forEach(add);
    }
  }
  return [...found];
}
