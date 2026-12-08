// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * What a paste may put in a deck (PRESENTING_EDITING, the clipboard).
 *
 * A paste is not an edit the author typed: any web page can put markup on
 * the clipboard, a forged Decklight marker included, and markup that runs
 * would run on the local origin that can write the deck. So everything
 * pasted is cleaned here, on the server, before it reaches the file, and
 * what was left out is named so the page can say it.
 *
 * The cleaning is a rebuild from an allowlist, never a search for what is
 * bad: the markup is read into tokens the way a browser's tokenizer reads it
 * (`htmlTokens`, tools/deck-html.mjs), and only the tags and attributes a
 * slide has a use for are written back out, each one written whole by this
 * file. Every `<` that reaches the output opens a tag on the allowlist; any
 * other `<` goes out as `&lt;`. So no removal can join two pieces of what is
 * left into a tag nobody looked at.
 *
 *   - left out with what they hold: <script>, <style>, frames, <object>,
 *     <embed>, <applet>, <base>, <link>, <meta>, forms and their fields,
 *     <template>, <noscript> and the other elements whose content is text;
 *   - any other tag the allowlist does not name is unwrapped: its content stays;
 *   - left off every tag: an `on*` handler, a `javascript:` (or other script)
 *     URL, a `data:` URL that is not a picture, video, sound or font, a
 *     `srcdoc`, and a `style` that reaches out (`url(javascript:`, `expression(`).
 *
 * Pictures by absolute http(s) URL stay: the author can already write them.
 * Then, as a check on this file itself, the result is read again the way the
 * audit reads a deck (cli/audit.mjs); if anything there would run, the paste
 * is refused rather than written.
 */

import { executableAttributes, classifyScripts } from './audit.mjs';
import { htmlTokens } from '../shared/html-tokens.mjs';

/**
 * The elements a paste never keeps, each with how the page says it was left
 * out. All but the void ones go with everything inside them.
 */
/** @type {[string, string][]} */
export const DROPPED_ELEMENTS = [
  ['script', 'a script'], ['style', 'a style block'], ['iframe', 'a frame'], ['frame', 'a frame'], ['frameset', 'a frame'],
  ['object', 'an embedded object'], ['embed', 'an embedded object'], ['applet', 'an embedded object'], ['param', 'an embedded object'],
  ['base', 'a base link'], ['link', 'a linked file'], ['meta', 'a meta tag'],
  ['form', 'a form'], ['input', 'a form'], ['select', 'a form'], ['textarea', 'a form'],
  ['noscript', 'a script'], ['template', 'a template'],
  ['xmp', 'an obsolete element'], ['plaintext', 'an obsolete element'], ['noembed', 'an obsolete element'], ['noframes', 'an obsolete element'],
];
const DROPPED = new Map(DROPPED_ELEMENTS);
const VOID = new Set(['embed', 'base', 'link', 'meta', 'frame', 'input', 'param']);

/** The elements a pasted slide or element keeps (compared in ASCII lower case, written as they were spelled). */
const ALLOWED = new Set([
  // text and structure
  'a', 'abbr', 'address', 'article', 'aside', 'b', 'bdi', 'bdo', 'big', 'blockquote', 'br', 'button', 'canvas',
  'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'data', 'dd', 'del', 'details', 'dfn', 'div', 'dl', 'dt',
  'em', 'figcaption', 'figure', 'font', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'i',
  'img', 'ins', 'kbd', 'label', 'li', 'main', 'mark', 'nav', 'ol', 'p', 'picture', 'pre', 'q', 'rp', 'rt', 'ruby', 's',
  'samp', 'section', 'small', 'source', 'span', 'strike', 'strong', 'sub', 'summary', 'sup', 'table', 'tbody', 'td',
  'tfoot', 'th', 'thead', 'time', 'tr', 'track', 'tt', 'u', 'ul', 'var', 'wbr', 'audio', 'video',
  // diagrams (SVG_DIAGRAMS)
  'svg', 'g', 'defs', 'symbol', 'use', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text',
  'tspan', 'textpath', 'image', 'marker', 'clippath', 'mask', 'pattern', 'lineargradient', 'radialgradient', 'stop',
  'filter', 'feblend', 'fecolormatrix', 'fecomponenttransfer', 'fecomposite', 'feconvolvematrix', 'fediffuselighting',
  'fedisplacementmap', 'fedistantlight', 'fedropshadow', 'feflood', 'fefunca', 'fefuncb', 'fefuncg', 'fefuncr',
  'fegaussianblur', 'feimage', 'femerge', 'femergenode', 'femorphology', 'feoffset', 'fepointlight',
  'fespecularlighting', 'fespotlight', 'fetile', 'feturbulence', 'title', 'desc', 'foreignobject', 'switch', 'view',
  'animate', 'animatetransform', 'animatemotion', 'mpath', 'set',
  // formulas
  'math', 'mi', 'mo', 'mn', 'ms', 'mtext', 'mrow', 'msup', 'msub', 'msubsup', 'mfrac', 'msqrt', 'mroot', 'mstyle',
  'mtable', 'mtr', 'mtd', 'mover', 'munder', 'munderover', 'mspace', 'mpadded', 'mphantom', 'menclose', 'semantics',
  'annotation',
]);

/** An attribute name worth writing back: no quote, angle bracket, `=` or other oddity a parser could read two ways. */
const ATTR_NAME = /^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/;
/** Attributes a browser reads as a URL to follow, load or embed. */
const URL_ATTR = /^(?:href|src|srcset|action|formaction|data|poster|background|cite|longdesc|usemap|codebase|ping|icon|manifest|archive|classid|lowsrc|dynsrc|profile)$|[-:](?:href|src|url|image|video|poster|background|iframe)$/;
/** Animation attributes whose value can be a list of URLs set on another attribute. */
const ANIMATION_VALUE = new Set(['values', 'to', 'from', 'by']);
const SCRIPT_SCHEME = /^(?:javascript|vbscript|livescript):/;
const INERT_DATA = /^data:(?:image\/(?!svg)|video\/|audio\/|font\/)/;
const STYLE_RUNS = /url\(["']?(?:javascript|vbscript):|expression\(|-moz-binding|behavior:/;

/**
 * A value the way a browser reads it before deciding what it is: character
 * references decoded, then the whitespace and control characters a URL parser
 * ignores dropped, in lower case.
 */
function resolved(value) {
  const cp = (n) => (n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
  const named = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', colon: ':', semi: ';', tab: '\t', newline: '\n', lpar: '(', rpar: ')', sol: '/', bsol: '\\' };
  return String(value ?? '')
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => cp(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d) => cp(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n) => named[n.toLowerCase()] ?? m)
    .replace(/[\u0000-\u0020]/g, '')
    .toLowerCase();
}

/** Why attribute `a` is left off its tag, as the page says it, or null to keep it. */
function attrRisk(a) {
  const n = a.name;
  if (n.startsWith('on')) return `an ${n} handler`;
  if (n === 'srcdoc') return 'an inline document';
  const v = resolved(a.value);
  if (n === 'style') return STYLE_RUNS.test(v) ? 'a style that runs code' : null;
  if (SCRIPT_SCHEME.test(v)) return 'a javascript: link';
  if (ANIMATION_VALUE.has(n)) {
    if (/(?:javascript|vbscript|livescript):/.test(v)) return 'a javascript: link';
    if (/(?:^|;)data:/.test(v)) return 'a data: link';
  }
  if (URL_ATTR.test(n)) {
    if (n === 'srcset' && /(?:javascript|vbscript|livescript):/.test(v)) return 'a javascript: link';
    if (v.startsWith('data:') && !INERT_DATA.test(v)) return 'a data: link';
  }
  return null;
}

/** A start tag written out whole: its name as spelled, the attributes it keeps, every value quoted and with no `<` in it. */
function writeStart(t, said) {
  let s = `<${t.rawName}`;
  const seen = new Set();
  for (const a of t.attrs) {
    if (seen.has(a.name)) continue; // a browser keeps the first of a name
    seen.add(a.name);
    if (!ATTR_NAME.test(a.rawName)) continue;
    const why = attrRisk(a);
    if (why) { said.add(why); continue; }
    s += /^[\t\n\f\r ]+$/.test(a.lead) ? a.lead : ' ';
    s += a.rawName;
    if (a.value === null) continue;
    const q = a.quote || '"';
    const v = a.quote ? a.value : a.value.replace(/"/g, '&quot;');
    s += `=${q}${v.replace(/</g, '&lt;')}${q}`;
  }
  return `${s}${t.trail.replace(/[^\t\n\f\r ]/g, '')}${t.selfClosing ? '/' : ''}>`;
}

const textOut = (raw) => raw.replace(/</g, '&lt;');

const DROPPED_TAG = new RegExp(`<\\/?(?:${DROPPED_ELEMENTS.map(([t]) => t).join('|')})(?![a-z0-9])|<[!?]`, 'i');
/** Anything in `html` that could still run, read the way the audit reads a deck: a sentence, or null. */
export function stillRuns(html) {
  if (DROPPED_TAG.test(html)) return 'an element that runs';
  if (executableAttributes(html).length) return 'an attribute that runs';
  if (classifyScripts(html).length) return 'a script';
  for (const t of htmlTokens(html)) {
    if ((t.type === 'start' || t.type === 'end') && !ALLOWED.has(t.name)) return 'an element that runs';
    if (t.type === 'start' && t.attrs.some((a) => attrRisk(a))) return 'an attribute that runs';
    if (t.type === 'rawtext' && t.name !== 'title') return 'an element that runs';
  }
  return null;
}

/**
 * `html` rebuilt from the allowlist, with everything that would run taken
 * out. Returns `{ html, dropped }`: `dropped` is what was left out, said once
 * each ("a script", "an onclick handler", "a javascript: link"). Throws a
 * sentence (status 400) if the rebuilt markup still reads as something that
 * runs, which would be a fault here, and is never written.
 */
export function sanitizePasted(html) {
  const tokens = htmlTokens(String(html ?? ''));
  const said = new Set();
  let out = '';
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.type === 'text') { out += textOut(t.raw); continue; }
    if (t.type === 'start') {
      if (DROPPED.has(t.name)) {
        said.add(DROPPED.get(t.name));
        if (VOID.has(t.name) || t.selfClosing) continue;
        if (tokens[k + 1]?.type === 'rawtext') { k++; continue; }
        // everything up to its own end tag goes with it; with none, only the tag goes
        let depth = 1;
        for (let j = k + 1; j < tokens.length; j++) {
          const u = tokens[j];
          if (u.name !== t.name) continue;
          if (u.type === 'start' && !u.selfClosing) depth++;
          else if (u.type === 'end' && --depth === 0) { k = j; break; }
        }
        continue;
      }
      if (!ALLOWED.has(t.name)) continue; // unwrapped: what it holds stays
      out += writeStart(t, said);
      if (t.name === 'title') {
        // what a title holds is words, whichever namespace it lands in
        const inner = tokens[k + 1]?.type === 'rawtext' ? tokens[++k].raw : '';
        out += `${textOut(inner)}</${t.rawName}>`;
        if (tokens[k + 1]?.type === 'end' && tokens[k + 1].name === 'title') k++;
      }
      continue;
    }
    if (t.type === 'end') {
      if (DROPPED.has(t.name)) { said.add(DROPPED.get(t.name)); continue; }
      if (ALLOWED.has(t.name) && t.name !== 'title') out += `</${t.rawName}>`;
      continue;
    }
    if (t.type === 'rawtext') continue; // only ever after a start tag handled above
    // comments, doctypes and a tag the input ends inside: none is content
  }
  const left = stillRuns(out);
  if (left) {
    throw Object.assign(new Error(`this paste was not written: cleaned, it still held ${left}`), { status: 400 });
  }
  // the elements first, in the order the list above names them, then what came off a tag
  const order = DROPPED_ELEMENTS.map(([, what]) => what);
  const rank = (w) => (order.includes(w) ? order.indexOf(w) : order.length);
  return { html: out, dropped: [...said].sort((a, b) => rank(a) - rank(b)) };
}

/** The relative paths a paste points at (a picture, a background, a video), each once, in order. */
export function relativeAssets(html) {
  const out = new Set();
  const re = /\s(?:src|poster|href|data-background-image|data-background-video|data-background-poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
  for (const m of String(html ?? '').matchAll(re)) {
    const v = (m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!v || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(v)) continue;
    out.add(v.split(/[?#]/)[0]);
  }
  return [...out];
}

/**
 * A slide from the clipboard, as the deck will take it (PRESENTING_EDITING):
 * exactly one `<section>…</section>`, cleaned the way an element is
 * (sanitizePasted), its page ids left behind (`withoutPageIds`, handed in so
 * this file stays free of the editor's). Returns `{ section, dropped }`, or
 * throws a sentence (status 400) for anything else.
 */
export function pasteSection(markup, withoutPageIds = (x) => x) {
  const { html, dropped } = sanitizePasted(markup);
  const t = html.trim();
  const opens = t.match(/<section\b/gi) ?? [];
  if (!/^<section\b[^>]*>[\s\S]*<\/section>$/i.test(t) || opens.length !== 1) {
    throw Object.assign(new Error('a pasted slide is one <section>, and this is not one'), { status: 400 });
  }
  return { section: withoutPageIds(t), dropped };
}
