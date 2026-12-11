// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `decklight bundle`: what the deck's markup points at, carried inside it —
// its stylesheets, its pictures, its scripts and its terminal casts. Each step
// takes the page and the reader's functions (cli/bundle-source.mjs
// `bundleReader`) and returns the page; what it leaves out it says in `notices`.

import { scriptSafe } from './util.mjs';
import { inlineRuntime } from './pkg.mjs';
import { inlinePictureRefs, inlineStyle, spliceAll, stylesheetLinks } from './bundle-refs.mjs';

const remote = (url) => /^(data:|https?:|\/\/)/.test(url);

/** Each stylesheet link the theme step left as a `<style>`, keeping its media (external ones stay links, with a notice). */
export function inlineStylesheets(html, read, notices) {
  return spliceAll(html, stylesheetLinks(html).flatMap(({ start, end, href, media }) => {
    if (/^(https?:)?\/\//.test(href)) { notices.push(`external stylesheet kept as link: ${href}`); return []; }
    if (/themes\/[\w-]+\.css/.test(href)) return []; // already handled
    return [{ start, end, text: inlineStyle(read(href, 'the stylesheet'), media) }];
  }));
}

/**
 * Pictures as data: URIs: `<img src>`, a srcset's candidates and an SVG
 * `<image href>` (#1095), and the background image and poster (SPEC
 * DECK_ANATOMY). Background VIDEOS stay external — video cannot inline
 * sanely, the same posture as character MP4s — with a notice so the author
 * ships the files.
 */
export function inlineImages(html, imageDataUri, notices) {
  html = html.replace(
    /<img\b([^>]*)\bsrc=["']([^"']+)["']/gi,
    (tag, pre, src) => {
      if (remote(src)) return tag;
      const uri = imageDataUri(src, 'the image');
      if (!uri) { notices.push(`image not found, left as-is: ${src}`); return tag; }
      return `<img${pre}src="${uri}"`;
    });
  html = inlinePictureRefs(html, imageDataUri, (src) => notices.push(`image not found, left as-is: ${src}`));
  html = html.replace(
    /\b(data-background-image|data-background-poster)=["']([^"']+)["']/gi,
    (tag, attr, src) => {
      if (remote(src)) return tag;
      const uri = imageDataUri(src, attr === 'data-background-poster' ? 'the background poster' : 'the background image');
      if (!uri) { notices.push(`background image not found, left as-is: ${src}`); return tag; }
      return `${attr}="${uri}"`;
    });
  const external = [...new Set([...html.matchAll(/\bdata-background-video=["']([^"']+)["']/gi)]
    .map((m) => m[1]).filter((src) => !remote(src)))];
  if (external.length) {
    notices.push(`background video: ${external.length} file(s) stay external — ship next to the bundle:\n    `
      + external.join('\n    '));
  }
  return html;
}

/**
 * Each local `<script src>` inlined; the editor's script is dropped, since a
 * bundle is presented, not edited. External scripts stay, with a notice.
 */
export function inlineScripts(html, read, notices) {
  return html.replace(
    /<script\b([^>]*)src=["']([^"']+)["']([^>]*)>\s*<\/script>/gi,
    (tag, pre, src, post) => {
      if (/^(https?:)?\/\//.test(src)) { notices.push(`external script kept as src: ${src}`); return tag; }
      // the runtime's marker rides along (#520): a bundle that boots from its
      // configuration block has no init call for the audit and upgrade to
      // locate the engine by, so the mark is how they find it
      const marked = /\bdata-decklight-runtime\s*=\s*["']js["']/i.test(pre + post) ? ' data-decklight-runtime="js"' : '';
      const script = read(src, 'the script');
      if (script.startsWith('/*! Decklight editor v')) return '';
      return `<script${marked}>\n${inlineRuntime(script)}\n</script>`;
    });
}

/**
 * A terminal's `data-cast="file"` becomes `data-cast-inline="#id"`, the cast
 * a JSON block added before `</body>` (fetch is blocked on file://).
 * @returns {{ html: string, embeds: string[] }}
 */
export function embedCasts(html, read) {
  const embeds = [];
  let castN = 0;
  html = html.replace(
    /<div\b([^>]*class=["'][^"']*\bterminal\b[^"']*["'][^>]*)>/gi,
    (tag, attrs) => {
      const m = attrs.match(/\bdata-cast=["']([^"']+)["']/);
      if (!m) return tag; // data-cast-inline (or no cast) passes through
      const id = `bundled-cast-${++castN}`;
      const json = scriptSafe(read(m[1], 'the terminal cast'));
      embeds.push(`<script type="application/json" id="${id}">\n${json}\n</script>`);
      return tag.replace(m[0], `data-cast-inline="#${id}"`);
    });
  return { html, embeds };
}
