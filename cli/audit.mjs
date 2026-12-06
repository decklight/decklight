// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * The ingredients label — what a deck will execute, itemised.
 *
 * MARKETPLACE.md INTEGRITY calls this the canonical-shape audit, and its value
 * comes from what a decklight deck *is*: content is HTML, themes are CSS,
 * charts are JSON read by the runtime, casts are JSON read by the player. A
 * well-formed deck therefore contains a very short list of executable things,
 * and everything else that executes is worth naming.
 *
 * **An inventory, never a verdict** (PRESENT). There is no "safe", no green
 * check, no score. The scan is a set of heuristics over a file an attacker may
 * have edited; a verdict would manufacture confidence the mechanism cannot
 * back, and the first person to trust it would be the one it fails. A list of
 * what will run makes no such promise and is still the thing you needed.
 *
 * What it does catch is the realistic attack this whole wave exists for:
 * someone appends a `<script>` to a bundled deck before forwarding it. That
 * block matches nothing in the canonical shape, so it gets named, with its
 * line and its opening bytes, before the first slide renders. The same holds
 * for the vector that never needs a block at all: an inline `onerror=` handler
 * or a `javascript:` href, which the CSP's unavoidable `'unsafe-inline'`
 * would happily run — `executableAttributes` names those.
 *
 * The crypto path — a Sigstore signature over the whole file — is
 * INTEGRITY#SIGNING and is separate on purpose: this audit needs no signature,
 * no network, and no cooperation from whoever produced the file.
 */

import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { scripts, headStyles } from './upgrade.mjs';
import { PKG_ROOT, inlineRuntime } from './pkg.mjs';
import { configVersion, isDeck } from './runtime-link.mjs';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/**
 * The runtime each published decklight inlines, `{ version: sha256 }`
 * (cli/released-runtimes.json, written by tools/released-runtimes.mjs from the
 * npm tarballs). Read once; a missing or unreadable file knows no releases.
 */
let releasedCache = null;
export function releasedRuntimes() {
  if (!releasedCache) {
    try { releasedCache = JSON.parse(readFileSync(new URL('./released-runtimes.json', import.meta.url), 'utf8')); } catch { releasedCache = {}; }
  }
  return releasedCache;
}

/**
 * Every build this install can vouch for, `Map<sha256, version>`: its own
 * (`installed`) and each published release. Only these bytes are the engine;
 * anything else in the runtime's place is the deck's own code (PRESENTING).
 */
export function knownRuntimes({ installed = installedRuntime(), released = releasedRuntimes() } = {}) {
  const known = new Map();
  for (const [version, hash] of Object.entries(released ?? {})) known.set(hash, version);
  if (installed) known.set(installed.hash, installed.version ?? 'this install');
  return known;
}

/**
 * The deck's own claim about which runtime it carries.
 *
 * Read from the build banner, because minification renames the exported
 * `version` const and the banner is the one place a tool can read it back out
 * of an inlined bundle (build.mjs says so where it writes it). This is the
 * deck's claim, not a verified fact — the hash below is what makes it checkable.
 */
export function runtimeVersion(html) {
  return /\/\*!\s*Decklight v(\d+\.\d+\.\d+[^\s*]*)/.exec(html)?.[1] ?? null;
}

/**
 * The byte-exact inlined runtime the installed package would produce.
 *
 * `bundle`, `init`, `import` and `upgrade` all inline `dist/decklight.js`
 * through `inlineRuntime` — the same function called here, rather than a
 * reproduction of it, because a reproduction is what drifted: `import` once
 * escaped it slightly differently and every imported deck audited as DIFFERS.
 * They vary only in the whitespace around the payload, which is why the
 * comparison trims.
 */
export function installedRuntime(root = PKG_ROOT) {
  const file = path.join(root, 'dist/decklight.js');
  if (!existsSync(file)) return null;
  const js = inlineRuntime(readFileSync(file, 'utf8'));
  return { text: js, hash: sha256(js.trim()), version: runtimeVersion(js) };
}

/** 1-based line of a byte offset — the coordinate a person can act on. */
const lineAt = (html, index) => html.slice(0, index).split('\n').length;

/** First non-blank line of a block, clipped — enough to recognise it by. */
function snippet(inner, max = 88) {
  const line = inner.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > max ? line.slice(0, max - 1) + '…' : line;
}

/**
 * A `<script>` whose entire body is one `Decklight.init(…)` call — the boot
 * line every deck has, written by `init` and preserved by `bundle`.
 *
 * Matched by SHAPE, not by "mentions Decklight.init": `Decklight.init();
 * fetch('//evil')` mentions it too. Comments and an optional assignment are
 * allowed because that is what the scaffolder writes (`const deck =
 * Decklight.init({…})`); anything after the call's closing paren is not.
 */
export function isBootCall(inner) {
  const bare = inner
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
    .trim();
  const m = /^(?:(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*)?Decklight\s*\.\s*init\s*\(/.exec(bare);
  if (!m) return false;
  // Walk to the matching paren; whatever follows may be at most a semicolon.
  // A greedy regex to the LAST ")" cannot do this job — `Decklight.init();
  // fetch("//evil")` starts and ends exactly right — and a walker that does
  // not know about strings flags `{ alt: "Acme (Inc)" }`, which is a false
  // positive on a deck that did nothing wrong. So: strings are skipped.
  let depth = 0;
  for (let i = m[0].length - 1; i < bare.length; i++) {
    const c = bare[i];
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < bare.length && bare[i] !== c; i++) if (bare[i] === '\\') i++;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) return /^\s*;?\s*$/.test(bare.slice(i + 1));
  }
  return false;
}

/** Does this block define the runtime? (upgrade's fallback locator, verbatim.) */
const definesRuntime = (s) => /(?:\bvar\s+|\bwindow\.)Decklight\s*=/.test(s.inner);

/** A `src` that names a scheme, a host or the server's root: not a file beside the deck. */
const ABSOLUTE_SRC = /^(?:[a-z][a-z0-9+.-]*:|[\\/])/i;

/**
 * Whether a relative `src` naming decklight.js is the engine: a file the deck
 * links that is not on disk is answered with this install's own (pkg.mjs
 * packageAsset), and one that is on disk has to be a build decklight knows.
 * Without the deck's path there is no disk to look at, and the install answers.
 */
function linkedIsKnown(src, { deckPath, known }) {
  if (!deckPath) return true;
  let rel = src.replace(/[?#].*$/, '');
  try { rel = decodeURIComponent(rel); } catch { /* left as written */ }
  const file = path.resolve(path.dirname(deckPath), rel);
  let text;
  try { text = readFileSync(file, 'utf8'); } catch { return true; }
  return known.has(sha256(inlineRuntime(text).trim()));
}

/**
 * Sort every `<script>` in `html` into what it is.
 *
 * kinds: `runtime` (inlined engine) · `runtime-src` (the engine by reference,
 * a source deck) · `data` (`type="application/json"` — casts, viseme sidecars,
 * voice manifests) · `template` (`type="text/template"` — never executed by any
 * browser) · `boot` (the `Decklight.init` call) · `external` (someone else's
 * `src=`) · `unaccounted` (executes, matches nothing above).
 *
 * The engine is a matter of BYTES, never of shape (PRESENTING). An inline
 * block is `runtime` only when it hashes to a build this install knows
 * (`known`: its own and every published release). One that looks the part,
 * carrying the runtime marker or defining `Decklight`, and is anything else
 * is `unaccounted`, flagged `claims`, because whatever it is, decklight did
 * not write it. A `src` is the engine only when it is relative, and, given
 * the deck's path, when the file it reaches on disk (if any) is a known build
 * too; an absolute one is `external` whatever its file name.
 */
export function classifyScripts(html, { known, deckPath = null } = {}) {
  const all = scripts(html);
  if (!all.length) return [];
  if (known === undefined) known = knownRuntimes();

  return all.map((s) => {
    const type = /\btype\s*=\s*["']([^"']+)["']/i.exec(s.attrs)?.[1]?.toLowerCase() ?? '';
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(s.attrs)?.[1] ?? null;
    // start/end are the block's byte range in `html` — carried so a caller can
    // act on a block, not merely name it (NO_TRUST#STRICT splices on them).
    const at = { line: lineAt(html, s.start), bytes: s.inner.length, start: s.start, end: s.end };
    const executes = !type || /^(text\/javascript|application\/javascript|module)$/.test(type);
    // the marker on an EMBEDDED block: init marks a linked deck's <script src>
    // with the same attribute (#517), and that is the engine by reference, below
    if (!src && executes && (/\bdata-decklight-runtime\b/i.test(s.attrs) || definesRuntime(s))) {
      const hash = sha256(s.inner.trim());
      if (known.has(hash)) return { kind: 'runtime', ...at, inner: s.inner, hash, release: known.get(hash) };
      return { kind: 'unaccounted', ...at, claims: true, hash, snippet: `not a decklight build — ${snippet(s.inner)}` };
    }
    if (src) {
      // a source deck loads dist/decklight.js by reference, relative to itself;
      // anything else with a src is a third party and is named as one
      if (/(^|\/)decklight(\.min)?\.js(\?|#|$)/i.test(src) && !ABSOLUTE_SRC.test(src.trim())) {
        if (!linkedIsKnown(src.trim(), { deckPath, known })) {
          return { kind: 'unaccounted', ...at, src, claims: true, snippet: `${src} — not a decklight build` };
        }
        // the version the deck says it was written for (init / upgrade --link write it)
        return { kind: 'runtime-src', ...at, src, written: /\bdata-decklight-version\s*=\s*["']([^"']+)["']/i.exec(s.attrs)?.[1] ?? null };
      }
      return { kind: 'external', ...at, src, snippet: src };
    }
    // Data, not findings. A JSON block is inert until the runtime reads it —
    // no browser executes it — so casts, visemes and voice manifests are
    // inventory lines, never suspects.
    if (type === 'application/json') return { kind: 'data', ...at, subtype: dataSubtype(s.attrs) };
    if (type === 'text/template') return { kind: 'template', ...at };
    // A type the browser does not recognise as JS is not executed either, but
    // it is unusual enough in a deck to be worth naming rather than filing.
    if (type && !/^(text\/javascript|application\/javascript|module)$/.test(type)) {
      return { kind: 'unaccounted', ...at, snippet: `type="${type}" — ${snippet(s.inner)}` };
    }
    if (isBootCall(s.inner)) return { kind: 'boot', ...at };
    return { kind: 'unaccounted', ...at, snippet: snippet(s.inner) };
  });
}

function dataSubtype(attrs) {
  if (/\bdata-decklight-config\b/i.test(attrs)) return 'config';
  if (/\bdata-decklight-visemes\b/i.test(attrs)) return 'visemes';
  if (/\bdata-decklight-voices\b/i.test(attrs)) return 'voice manifest';
  if (/\bdata-decklight-audio\b/i.test(attrs)) return 'narration audio';
  return 'cast';
}

/** Attributes whose value a browser treats as a URL to follow or load. */
const URL_ATTRS = /^(href|src|action|formaction|xlink:href|data)$/i;

/** The attribute that gives each frame-like element the document it loads. */
const FRAME_SOURCE = { iframe: 'src', frame: 'src', embed: 'src', object: 'data' };

/**
 * The value the way a browser would read it before deciding what it is:
 * character references decoded, then the whitespace and control characters
 * browsers ignore inside a scheme dropped. `jav&#x61;script:` and
 * `java\tscript:` both resolve to `javascript:` in a browser, so they resolve
 * to it here too — matching on spelling would be a scanner an attacker chooses
 * the spelling for.
 */
function resolvedValue(value) {
  const cp = (n) => (n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '');
  const named = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&', colon: ':', semi: ';', tab: '\t', newline: '\n' };
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_, h) => cp(parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d) => cp(Number(d)))
    .replace(/&([a-z]+);/gi, (_, n) => named[n.toLowerCase()] ?? `&${n};`)
    .replace(/[\u0000-\u0020]/g, '')
    .toLowerCase();
}

/** Blank a block's inner text, length- and line-preserving, like maskComments. */
const blankInner = (html, re) =>
  html.replace(re, (_, open, inner, close) => open + inner.replace(/[^\n]/g, ' ') + close);

/**
 * Executable ATTRIBUTES — what no `<script>` scan can see.
 *
 * `script-src 'unsafe-inline'` (which a bundled deck forces, cli/edit.mjs)
 * does not only permit script blocks: it is exactly what lets an inline
 * `onerror=` handler or a `javascript:` href run too. A deck's canonical shape
 * contains neither — content is markup, behaviour lives in the runtime — so
 * every one found is named, the same way an unaccounted block is.
 *
 * Named, in the one scan the label and the stripper share (NO_TRUST#STRICT):
 *   - `on*` handler attributes carrying a value (`onerror=`, `onclick=`, …)
 *   - URL attributes (href, src, action, formaction, xlink:href, data) whose
 *     value resolves to `javascript:` or `data:text/html`
 *   - `srcdoc` — an inline document that inherits the deck's CSP, so script
 *     inside it runs under the same `'unsafe-inline'` that lets the deck boot
 *   - the source of a frame or an embed (`<iframe>`, `<frame>` and `<embed>`
 *     `src`, `<object>` `data`) that is not an `https:` URL: anything else
 *     the deck's server can answer is a page on the deck's own origin, which
 *     this scan never reads. An `https:` frame is another site's page, in its
 *     own origin (what Add ▸ Web page writes), and is not named.
 *
 * Deliberately NOT named: a handler *mentioned* in prose, an HTML comment, an
 * escaped code sample (`&lt;img onerror=…&gt;` never forms a tag), or the
 * runtime's own strings. Everything that is not an attribute on a real tag is
 * masked before the scan — a label that cried wolf on a slide ABOUT XSS would
 * be turned off within a day. Still a heuristic over markup, like everything
 * here: an inventory, never a verdict.
 */
export function executableAttributes(html) {
  // Comments first (the same mask scripts() applies), then script and style
  // text, so the tag walk below only ever reads markup. Every mask preserves
  // length and line breaks, so offsets found here index the original file.
  let masked = html.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '));
  masked = blankInner(masked, /(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi);
  masked = blankInner(masked, /(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi);

  const found = [];
  const open = /<([a-zA-Z][^\s/>]*)/g;
  let m;
  while ((m = open.exec(masked))) {
    // Walk to the tag's own `>` — quote-aware, because an attribute value may
    // legitimately contain one (`data-chart` JSON does).
    let i = m.index + m[0].length;
    while (i < masked.length && masked[i] !== '>') {
      const c = masked[i];
      if (c === '"' || c === "'") {
        i = masked.indexOf(c, i + 1);
        if (i === -1) { i = masked.length; break; }
      }
      i++;
    }
    const attrsStart = m.index + m[0].length;
    // Sequential, so a value is consumed by its own attribute's match and its
    // contents are never re-read as attribute names — `alt="use onclick= here"`
    // is one attribute, not two.
    const attrRe = /([^\s"'<>/=]+)(\s*=\s*("([^"]*)"|'([^']*)'|[^\s>]*))?/g;
    const attrsText = masked.slice(attrsStart, Math.min(i, masked.length));
    let a;
    while ((a = attrRe.exec(attrsText))) {
      const name = a[1];
      const value = a[4] ?? a[5] ?? a[3] ?? '';
      const what =
        /^on[a-z]+$/i.test(name) && a[2] !== undefined ? 'handler'
          : URL_ATTRS.test(name) && /^(javascript:|data:text\/html)/.test(resolvedValue(value)) ? 'executable URL'
            : /^srcdoc$/i.test(name) && value.trim() ? 'inline document'
              : FRAME_SOURCE[m[1].toLowerCase()] === name.toLowerCase() && value.trim() && !/^https:/.test(resolvedValue(value)) ? 'frame'
                : null;
      if (!what) continue;
      const start = attrsStart + a.index;
      const end = start + a[0].length;
      found.push({
        kind: what, tag: m[1].toLowerCase(), attr: name.toLowerCase(),
        line: lineAt(html, start), start, end, snippet: snippet(html.slice(start, end)),
      });
    }
    open.lastIndex = i + 1;
  }
  return found;
}

/**
 * The whole label, as data. the no-trust mode prints it; `--check` exits on it.
 *
 * An inlined runtime is one of three things: this install's build
 * (`matches`), a published decklight's (`other-version`, from the hashes in
 * cli/released-runtimes.json), or neither (`unknown`). Neither is not a
 * version note: those bytes are not decklight's, so the block is counted
 * with the unaccounted ones, and opening the deck asks first (PRESENTING).
 *
 * `deckPath`, when given, lets a linked `decklight.js` be read from disk the
 * way the deck's server would serve it.
 */
export function auditDeck(html, { installed = installedRuntime(), released = releasedRuntimes(), deckPath = null } = {}) {
  const known = knownRuntimes({ installed, released });
  const blocks = classifyScripts(html, { known, deckPath });
  const handlers = executableAttributes(html);
  const rt = blocks.find((b) => b.kind === 'runtime');
  const rtSrc = blocks.find((b) => b.kind === 'runtime-src');
  const imposter = blocks.find((b) => b.claims && b.hash);
  const version = runtimeVersion(html);

  let runtime;
  if (rt) {
    const state = installed && rt.hash === installed.hash ? 'matches' : 'other-version';
    runtime = { kind: 'inline', version: state === 'matches' ? (version ?? installed.version) : rt.release, hash: rt.hash, state,
      installedVersion: installed?.version ?? null };
  } else if (imposter) {
    runtime = { kind: 'inline', version, hash: imposter.hash, state: 'unknown', installedVersion: installed?.version ?? null };
  } else if (rtSrc) {
    // A source deck's engine is a separate file this audit never sees. Naming
    // that limit beats hashing the empty <script> tag and reporting a match.
    // A linked runtime is whatever this install serves (#517): the one thing
    // the file can say is which version it was WRITTEN for, and the one thing
    // worth flagging is a different major — behaviour may have moved.
    const written = rtSrc.written ?? version ?? null;
    const serves = installed?.version ?? null;
    const major = (v) => String(v ?? '').split('.')[0];
    runtime = { kind: 'external', version: written, src: rtSrc.src, state: 'not-inlined', installedVersion: serves,
      majorMismatch: !!(written && serves && major(written) !== major(serves)) };
  } else if (isDeck(html)) {
    // A deck as data (#520): no runtime in the file at all, which is the best
    // thing the label can say — presenting it runs THIS install's runtime
    // against the file's content, never anything the file brought. The one
    // thing the file records is the version it was written for, in its
    // configuration block, compared the way a linked deck's is.
    const written = configVersion(html);
    const serves = installed?.version ?? null;
    const major = (v) => String(v ?? '').split('.')[0];
    runtime = { kind: 'none', version: written, state: 'data', installedVersion: serves,
      majorMismatch: !!(written && serves && major(written) !== major(serves)),
      // whether the file executes anything at all — the line reads differently
      scripts: blocks.some((b) => b.kind !== 'data' && b.kind !== 'template') || handlers.length > 0 };
  } else {
    runtime = { kind: 'missing', version, state: 'not-found' };
  }

  const count = (k) => blocks.filter((b) => b.kind === k).length;
  return {
    runtime,
    themes: headStyles(html).filter((s) => /\bdata-theme\b/i.test(s.attrs)).length,
    counts: {
      runtime: count('runtime') + count('runtime-src'),
      data: count('data'),
      template: count('template'),
      boot: count('boot'),
      unaccounted: count('unaccounted') + count('external'),
      handlers: handlers.length,
    },
    unaccounted: blocks.filter((b) => b.kind === 'unaccounted' || b.kind === 'external'),
    handlers,
    blocks,
  };
}

/**
 * The same inventory, with the unaccounted blocks taken out (NO_TRUST#STRICT).
 *
 * Pure: it takes HTML and returns HTML. Nothing here touches the filesystem,
 * which is the whole design — the no-trust mode strips on the way OUT, so the deck you
 * were sent is still the deck you were sent, byte for byte, and you can hand
 * the same file to someone else or diff it against the original.
 *
 * What survives is exactly what the label calls accounted for: the runtime
 * (inlined, when its bytes are a build decklight knows, or by a relative
 * `src`), the `Decklight.init` boot call, JSON data blocks and templates. A
 * block in the runtime's place that is no known build is unaccounted, and
 * goes like any other. That set is not a convenience — it is what a deck needs to render
 * itself. Builds, layouts, themes and `data-chart` JSON are markup and CSS and
 * attributes, so they are never in the blast radius to begin with.
 *
 * What it removes is what `unaccounted` and `external` mean: a block that
 * executes and matches nothing in the canonical shape. Each becomes a fixed
 * comment of the same shape — fixed on purpose, since interpolating any of the
 * removed bytes into the page is how a stripper hands the payload a second way
 * in, and the terminal is where the details belong anyway (never the
 * audience-facing page).
 *
 * Executable ATTRIBUTES go in the same pass, because the label names them
 * (`executableAttributes` is the one scanner both share): an inline `onerror=`
 * handler, a `javascript:` href, an inline `srcdoc` document, a frame's
 * source that is not an `https:` URL (the frame stays, empty). An attribute is
 * spliced OUT of its tag with nothing in its place — a comment cannot live
 * inside a tag, and the fixed-text rule holds either way: none of the removed
 * bytes enter the page. Widening the label without this stripper (or the
 * reverse) would let the printed inventory and the served bytes disagree,
 * which is worse than a limit you can read — so they move together.
 *
 * The honest limit that remains: both are heuristics over markup. A parser
 * trick this scan does not see is a parser trick strict serves, which is why
 * the label is an inventory and never a verdict.
 */
export function stripUnaccounted(html, { deckPath = null, known = knownRuntimes() } = {}) {
  const blocks = classifyScripts(html, { known, deckPath });
  const strippedBlocks = blocks.filter((b) => b.kind === 'unaccounted' || b.kind === 'external');
  // An attribute inside a block that is going away rides out with the block's
  // own splice — splicing its range a second time would corrupt what survives.
  const attrs = executableAttributes(html)
    .filter((a) => !strippedBlocks.some((b) => a.start >= b.start && a.end <= b.end));
  const splices = [
    ...strippedBlocks.map((b) => ({
      at: b, start: b.start, end: b.end,
      insert: `<!-- decklight strict mode: script block removed (${b.bytes} B) -->`,
    })),
    ...attrs.map((a) => ({ at: a, start: a.start, end: a.end, insert: '' })),
  ];
  let out = html;
  // Back to front: every splice changes the offsets after it, none before it.
  for (const s of [...splices].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, s.start)}${s.insert}${out.slice(s.end)}`;
  }
  return { html: out, stripped: splices.sort((a, b) => a.start - b.start).map((s) => s.at) };
}

const RUNTIME_LINE = {
  matches: (r) => `runtime ${r.version ?? '(unversioned)'} — sha256 ${r.hash.slice(0, 12)}, identical to this install`,
  'other-version': (r) => `runtime ${r.version} — sha256 ${r.hash.slice(0, 12)}, the published build of decklight ${r.version}; DIFFERS from this install's build${r.installedVersion ? ` of ${r.installedVersion}` : ''}`,
  unknown: (r) => `code in the runtime's place — sha256 ${r.hash.slice(0, 12)}, DIFFERS from this install's build${r.installedVersion ? ` of ${r.installedVersion}` : ''} and from every published one: it is not decklight's`,
  'not-inlined': (r) => `runtime linked from ${r.src} — written for ${r.version ?? 'an unrecorded version'}, served as this install's ${r.installedVersion ?? 'build'}`
    + (r.majorMismatch ? ' — a different MAJOR; behaviour may differ (decklight upgrade records the deck as written for this one)' : ''),
  data: (r) => `${r.scripts ? 'no runtime in this file' : 'no script in this file'} — the runtime is the one this install serves (${r.installedVersion ?? 'unbuilt'}); written for ${r.version ?? 'an unrecorded version'}`
    + (r.majorMismatch ? ' — a different MAJOR; behaviour may differ (decklight upgrade records the deck as written for this one)' : ''),
  'not-found': () => 'no decklight runtime found in this file',
};

/** The printed label: plain lines, no verdict, caller decides where they go. */
export function formatLabel(report, { indent = '  ' } = {}) {
  const { counts, unaccounted, handlers } = report;
  const lines = [`${indent}ingredients — what this file will execute`];
  lines.push(`${indent}  ${RUNTIME_LINE[report.runtime.state](report.runtime)}`);

  const inert = [];
  if (counts.data) inert.push(`${counts.data} data block${counts.data === 1 ? '' : 's'}`);
  if (report.themes) inert.push(`${report.themes} theme style${report.themes === 1 ? '' : 's'}`);
  if (counts.template) inert.push(`${counts.template} template${counts.template === 1 ? '' : 's'}`);
  if (counts.boot) inert.push(`${counts.boot} Decklight.init call`);
  if (inert.length) lines.push(`${indent}  ${inert.join(' · ')} — read by the runtime, not executed as script`);

  if (!counts.unaccounted) {
    lines.push(`${indent}  0 unaccounted script blocks`);
  } else {
    lines.push(`${indent}  ${counts.unaccounted} unaccounted script block${counts.unaccounted === 1 ? '' : 's'} — this file runs code that is not the runtime:`);
    for (const b of unaccounted) {
      const size = b.src ? `src=${b.src}` : `${b.bytes} B`;
      lines.push(`${indent}    line ${String(b.line).padStart(5)}  ${size.padEnd(10)}  ${b.snippet}`);
    }
  }
  // Attributes are the other executable surface `script-src 'unsafe-inline'`
  // lets through, and the zero line is as load-bearing as the findings: it is
  // what says this class of content was examined at all.
  if (!counts.handlers) {
    lines.push(`${indent}  0 inline handlers or executable URLs in attributes`);
  } else {
    const frames = handlers.some((h) => h.kind === 'frame');
    lines.push(`${indent}  ${counts.handlers} executable attribute${counts.handlers === 1 ? '' : 's'}${frames ? ' or local frame source' + (counts.handlers === 1 ? '' : 's') : ''} — this file runs code outside any script block:`);
    for (const h of handlers) {
      lines.push(`${indent}    line ${String(h.line).padStart(5)}  ${`<${h.tag}>`.padEnd(10)}  ${h.snippet}`);
    }
  }
  return lines;
}
