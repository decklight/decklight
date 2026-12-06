#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * decklight check — one headless lint of one deck, with one exit code.
 *
 *   decklight check <deck.html> [--no-render] [--json] [--wait <ms>] [--watch | --fix]
 *
 * The promise this repo makes (README, SPEC PRESENTING: the overflow guardrail
 * is assertable headlessly) is that an agent can verify its own work without
 * eyes. The signals to verify it WITH were real but scattered: `pdf` names the
 * clipped slides on stderr while writing a PDF nobody asked for, `present
 * --check` prints the ingredients label, a missing image is a 404 only a human
 * with a browser open ever sees, and a ⟨CLICK⟩ that does not line up with a
 * build step is discovered while presenting. Each of those is a different
 * command, a different output shape, and a different exit code.
 *
 * So this is the one command whose whole job is to REPORT, per slide, what an
 * author or an agent would otherwise only find by looking — and to exit 1 when
 * something is actually wrong. Only an explicit --fix can change the deck.
 *
 * TWO HALVES, AND WHY THEY ARE SEPARATE FUNCTIONS. `staticFindings` is pure
 * over the file text (with `exists` injected, it touches no disk at all) and
 * `renderFindings` is pure over one dumped DOM string. Everything decidable is
 * therefore unit-testable without a browser, and `--no-render` is a real mode
 * rather than a degraded one: on a machine with no Chrome the static half still
 * runs and says so in one line, instead of refusing to run at all.
 *
 * WHAT IT IS NOT. Not a style critic and not a verdict on the deck — the same
 * position cli/audit.mjs takes about the ingredients label. Every finding names
 * something checkable: a file that is not on disk, a section that never closes,
 * a count that disagrees with another count, a slide the browser measured as
 * clipped.
 */

import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

import { argReader, firstPositional, isMain } from '../tools/args.mjs';
import { computeGroups, orderItem } from '../tools/build-groups.mjs';
import { findChrome, chromeArgs } from '../tools/chrome.mjs';
import { runAsync, CODEC_MS } from '../tools/exec.mjs';
import {
  NOTES_ASIDE, cleanNotes, readNotes, indexOfCI, readAttrs, sectionBodies, sectionCloseIndex,
  sectionInner, slideHeading, splitOpenTag,
} from '../tools/deck-html.mjs';
import { CLICK_MARK } from '../tools/sentences.mjs';
import { parseChart } from '../tools/chart-spec.mjs';
import { calloutBlocks, calloutSteps, calloutsOf, stepsOf as lineStepsOf } from '../tools/code-options.mjs';
import { clickMismatch, clickMismatchText, readClickMismatch } from '../tools/click-match.mjs';
import { isTemplateRef, parseTemplateRef } from '../tools/design-system-format.mjs';
import { auditDeck } from './audit.mjs';
import { leavesFolder } from './bundle-contain.mjs';
import {
  designSystemRefs, packageVerdict, resolveDesignSystemRef, deckDesignSystemVersions, linkedStylesheets, migrationStatus, behindMessage,
} from './design-system-refs.mjs';
import { composeRenames, migrationsOf } from '../tools/design-system-migrations.mjs';
import { markedSources } from './theme-refs.mjs';
import { parseColor, toOklab } from '../tools/color.mjs';
import { ON_PALETTE_DISTANCE, offRoleColours, nearestRole, resolveTokenColours } from '../tools/brand-palette.mjs';
import { serveForRender } from './serve.mjs';
import { printUrl, invisibleSaid } from './pdf.mjs';
import { invisibleMessage } from '../tools/invisible-in-print.mjs';
import { configBlock, hasDoctype, isDeck } from './runtime-link.mjs';
import { attributeFindings, configFindings } from '../tools/vocabulary.mjs';
import { stepRuns } from '../tools/steps.mjs';
import { runMain } from './util.mjs';
import { translationFindings } from './translate-files.mjs';
import { legacyWriting, migrateWriting } from './migrate-writing.mjs';

/**
 * One finding. `slide` is null for anything outside a section (the head), and
 * `rule` is there for the `--json` reader: an agent filters on a stable name,
 * never on the wording of a message a human reads.
 *
 * A finding about ONE element carries its address, `at: { path, tag }`: the
 * element-child path below the slide's `<section>` (its first step is the
 * raw index among the section's children, the edit routes' `index`; the rest
 * is their `path`), and the tag found there. The panel's Fix it hands it to
 * the agent, and a row's hover outlines the element on the stage.
 */
const finding = (level, rule, slide, title, message, at = null) => ({ level, rule, slide, title, message, ...(at ? { at } : {}) });

/** `n` as an ordinal: 1st, 2nd, 3rd, 11th, 22nd. */
const ordinal = (n) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th')}`;

/**
 * How a finding names one element: its tag, what tells it apart from its
 * neighbours (its class, else its id, else its data-node), then the
 * attributes the finding is about. `<rect class="cm-grow" data-concept="full">`.
 */
function elementName(node, shown) {
  const a = readAttrs(node.attrs);
  const cls = String(a.class ?? '').trim().replace(/\s+/g, ' ');
  const own = cls ? ['class', cls] : a.id ? ['id', a.id] : a['data-node'] && !('data-node' in shown) ? ['data-node', a['data-node']] : null;
  const parts = [own, ...Object.entries(shown)].filter(Boolean).map(([k, v]) => `${k}="${v}"`);
  return `<${node.tag}${parts.length ? ` ${parts.join(' ')}` : ''}>`;
}

/**
 * Names for `nodes` that tell them apart: each one's `elementName`, and where
 * two of them would read alike, its place among those that do
 * (`<rect data-concept="full"> (2nd of 3)`), in document order. Two findings
 * about two elements never read as one.
 */
function namesApart(nodes, shown) {
  const named = nodes.map((n) => [n, elementName(n, shown(n))]);
  const alike = new Map();
  for (const [, name] of named) alike.set(name, (alike.get(name) ?? 0) + 1);
  const seen = new Map();
  return new Map(named.map(([n, name]) => {
    const total = alike.get(name);
    if (total === 1) return [n, name];
    const i = (seen.get(name) ?? 0) + 1;
    seen.set(name, i);
    return [n, `${name} (${ordinal(i)} of ${total})`];
  }));
}

/** Every node under `root` mapped to its element-child path from it, `[2, 0]`. */
function pathsBelow(root) {
  const out = new Map();
  const walk = (node, path) => node.children.forEach((c, i) => {
    const p = [...path, i];
    out.set(c, p);
    walk(c, p);
  });
  walk(root, []);
  return out;
}

/**
 * Findings that would read as the same row (same level, rule, slide and
 * message) folded into one, which says how many it stands for (`count`) and
 * carries every element's address (`ats`) when they had one.
 */
export function foldRepeats(findings) {
  const out = [];
  const byKey = new Map();
  for (const f of findings) {
    const key = JSON.stringify([f.level, f.rule, f.slide, f.message]);
    const first = byKey.get(key);
    if (!first) { byKey.set(key, f); out.push(f); continue; }
    first.count = (first.count ?? 1) + 1;
    if (f.at) first.ats = [...(first.ats ?? (first.at ? [first.at] : [])), f.at];
  }
  for (const f of out) if (f.count > 1) f.message = `${f.message} (${f.count} alike here)`;
  return out;
}

// ── a deck as a tree, just enough of one ─────────────────────────────────────
// Both static halves need the same two things — which element carries which
// attribute, and how many ELEMENT CHILDREN it has — and neither is answerable
// with a flat regex sweep. tools/deck-html.mjs walks elements for its own
// slide-splicing (`sectionChildRanges`), but only ever at one level of one
// section; this is the same shape generalised, and it stays here because that
// is the file's job and the runtime never needs it.

const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);
/** Bodies that are not markup: a chart's JSON spec is not a tag soup. */
const OPAQUE_ELEMENTS = new Set(['script', 'style']);
/**
 * Tags HTML lets an author leave open, and what a new one closes. Decks are
 * hand-written, and `<li>a<li>b` is legal HTML that a naive stack would read
 * as one li nested in another — which would then report one build step where
 * the browser will show two, i.e. a warning about a deck that is correct.
 */
const IMPLIED_CLOSE = {
  li: ['li'], dt: ['dt', 'dd'], dd: ['dt', 'dd'], p: ['p'], option: ['option'],
  tr: ['tr'], td: ['td', 'th'], th: ['td', 'th'],
  thead: ['thead', 'tbody', 'tfoot'], tbody: ['thead', 'tbody', 'tfoot'], tfoot: ['thead', 'tbody', 'tfoot'],
};

const TAG = /<!--[\s\S]*?-->|<(\/)?([a-zA-Z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;

/**
 * `html` as a tree of `{ tag, attrs, start, end, children }`, best-effort:
 * `end` is where the node's content stops (its close tag, or the end of the
 * document for one never closed), so its text is `html.slice(start, end)`.
 *
 * Best-effort is the contract: this reads a file somebody is mid-edit on, so a
 * stray `</div>` is ignored rather than thrown on, and an unclosed tag simply
 * ends with the document. A lint that crashes on the deck it was asked about
 * is worse than one that reports a little less.
 */
export function parseTree(html) {
  const root = { tag: '#root', attrs: '', start: 0, children: [] };
  const stack = [root];
  const re = new RegExp(TAG.source, 'g');
  let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('<!--')) continue;
    const [, closing, rawName, rawAttrs] = m;
    const tag = rawName.toLowerCase();
    if (closing) {
      const at = stack.findLastIndex((n) => n.tag === tag);
      if (at > 0) {   // a close with no open is somebody's typo, not a nesting level
        for (const open of stack.slice(at)) open.end = m.index;
        stack.length = at;
      }
      continue;
    }
    const selfClosed = /\/\s*$/.test(rawAttrs);
    const node = { tag, attrs: rawAttrs.replace(/\/\s*$/, ''), start: m.index, end: html.length, children: [] };
    for (const implied of IMPLIED_CLOSE[tag] ?? []) {
      if (stack.at(-1).tag === implied) stack.pop();
    }
    stack.at(-1).children.push(node);
    if (selfClosed || VOID_ELEMENTS.has(tag)) { node.end = re.lastIndex; continue; }
    if (OPAQUE_ELEMENTS.has(tag)) {
      const close = indexOfCI(html, `</${tag}`, re.lastIndex);
      re.lastIndex = node.end = close === -1 ? html.length : close;
      continue;
    }
    stack.push(node);
  }
  return root;
}

/** Every node under `root`, itself excluded, in document order. */
function* descendants(root) {
  for (const child of root.children) {
    yield child;
    yield* descendants(child);
  }
}

/**
 * Each slide's byte range in the file, so a finding found at an offset can be
 * given a slide number.
 *
 * The end matters as much as the start: `sectionBodies` cuts at the NEXT
 * `<section`, so the last slide's piece carries the whole tail of the document
 * — `</div>`, the inlined runtime, `</body>`. Bounding each range at the
 * section's own `</section>` (deck-html's `sectionCloseIndex`, which knows
 * about `</section>` shown inside a code block) is what keeps a `<script src>`
 * in the page's tail from being reported as a fault of the last slide.
 */
export function sectionRanges(html) {
  const bodies = sectionBodies(html);
  const opens = [...String(html).matchAll(/<section\b/g)].map((m) => m.index);
  return bodies.map((body, i) => {
    const start = opens[i];
    const close = sectionCloseIndex(body);
    const end = close === -1
      ? (opens[i + 1] ?? html.length)
      : start + '<section'.length + close + '</section>'.length;
    return { slide: i + 1, start, end, body };
  });
}

/** The 1-based slide an offset falls in, or null for the head and the tail. */
const slideAt = (ranges, at) => ranges.find((r) => at >= r.start && at < r.end)?.slide ?? null;

// ── local assets ─────────────────────────────────────────────────────────────

/**
 * Attributes a browser fetches, per tag. `link` is conditional (only a
 * stylesheet is a local asset worth resolving) and the background trio is
 * read by the runtime rather than the browser (SPEC DECK_ANATOMY), which makes
 * no difference to the author: a path that is not there shows nothing either
 * way, and shows it silently.
 */
const ASSET_ATTRS = {
  img: ['src'], script: ['src'], source: ['src'], video: ['src'], audio: ['src'],
  track: ['src'], embed: ['src'], iframe: ['src'], object: ['data'],
};
/**
 * Paths the RUNTIME loads rather than the browser (SPEC DECK_ANATOMY,
 * TERMINAL_RECORDINGS). The distinction is invisible to an author: a
 * background photo or a cast that is not there shows nothing, and shows it
 * silently. `data-cast-inline="#id"` names an embedded block, not a file, and
 * falls out by itself — `localAsset` refuses an anchor.
 */
const LOADED_ATTRS = [
  'data-background-image', 'data-background-video', 'data-background-poster', 'data-cast',
];

/**
 * The local file an attribute value points at, or null when it points
 * somewhere this check cannot follow.
 *
 * ANY scheme means not-local, not merely the four common ones: `file:`,
 * `mailto:` and a Windows-style `C:` are all things a resolve-against-the-deck
 * would turn into a confident, wrong "missing asset". Same for a
 * protocol-relative `//cdn/x.js` and an in-page `#anchor`. What is left is a
 * relative or root-relative path, and THAT is the class of mistake worth
 * reporting: `%20`-encoded, because a browser decodes before it opens a file
 * and so must this, and stripped of `?query#hash`, because a cache-buster is
 * not part of the filename.
 */
export function localAsset(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.startsWith('#')) return null;
  if (raw.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  const bare = raw.split(/[?#]/)[0];
  if (!bare) return null;
  try { return decodeURIComponent(bare); } catch { return bare; }   // a lone % is a filename, not an escape
}

/** Every (tag, attribute, value, offset) in the file that names a local file. */
function assetReferences(tree) {
  const out = [];
  for (const node of descendants(tree)) {
    const attrs = readAttrs(node.attrs);
    const named = [...(ASSET_ATTRS[node.tag] ?? [])];
    // a <link> is only an asset when it is the deck's CSS; rel="canonical" and
    // friends name a document, not a file beside the deck
    if (node.tag === 'link' && /\bstylesheet\b/i.test(attrs.rel ?? '')) named.push('href');
    for (const attr of [...named, ...LOADED_ATTRS]) {
      const path = localAsset(attrs[attr]);
      if (path) out.push({ tag: node.tag, attr, value: attrs[attr], path, at: node.start });
    }
  }
  return out;
}

// ── [click] markers vs build clicks ──────────────────────────────────────────

const SVG_SKIP = new Set(['defs', 'title', 'desc', 'style', 'metadata']);
const CONTAINER_TAGS = new Set(['ul', 'ol', 'table', 'tbody', 'dl', 'svg']);
/** The SVG shapes a concept recolours (src/core/svg.js's SHAPES). */
const SHAPE_TAGS = new Set(['rect', 'circle', 'ellipse', 'polygon', 'polyline', 'path']);

/** src/core/builds.js `eligibleChildren`, over the file instead of the DOM. */
function eligibleChildren(node) {
  return node.children.filter((c) => {
    if (SVG_SKIP.has(c.tag)) return false;
    if (c.tag === 'aside') return false;
    return !('data-build-stay' in readAttrs(c.attrs));
  });
}

/** src/core/builds.js `isContainer` — the "one g is a leaf" resolution included. */
function isContainer(node) {
  if ('data-build-self' in readAttrs(node.attrs)) return false;
  if (CONTAINER_TAGS.has(node.tag)) return true;
  // a figure (DECK_ANATOMY) is one step, its value and label together
  if (node.tag === 'div' && /(^|\s)figure(\s|$)/.test(readAttrs(node.attrs).class ?? '')) return false;
  if (node.tag === 'div' || node.tag === 'g') return eligibleChildren(node).length >= 2;
  return false;
}

/** src/core/builds.js `stepSource`: a table steps by ROW, not by its tbody. */
function stepSource(node) {
  if (node.tag !== 'table') return eligibleChildren(node);
  const tbody = node.children.find((c) => c.tag === 'tbody');
  return tbody ? eligibleChildren(tbody) : eligibleChildren(node).filter((c) => c.tag === 'tr');
}

/**
 * A STATIC estimate of a slide's build steps — the file-reading twin of
 * `scanSlide` (SPEC BUILDS, BUILD_SEMANTICS).
 *
 * An estimate, and named as one: a container's children each become a step and
 * their own subtrees are then claimed (so a nested `data-build` inside a
 * counted child adds nothing), which this reproduces — but build PROVIDERS
 * (BUILD_PROVIDER_API) contribute steps that exist only once the runtime has
 * read a cast or parsed `data-lines`, and no file reader can count those.
 * `hasProvider` below is why the caller does not compare on such a slide at
 * all: a guess against a number nobody can know is a warning about nothing.
 * The render half counts them (engine.js `markClickMismatch`), and when it
 * runs its answer replaces this one (#929).
 */
export function buildSteps(node) {
  return buildItems(node).length;
}

/**
 * The slide's build steps as the order items `computeGroups` takes — the
 * static twin of `scanSlide`'s `push`: a container's children each one step
 * keyed by their own `data-build-order`, a leaf one step keyed by its own; a
 * stroke drawing in stages (`data-draw-stops`, #522) one step per stop, since
 * its count is right there in the attribute, unlike a provider's.
 */
function buildItems(node) {
  const items = [];
  let auto = 0;
  const push = (orderAttr, n, withPrev = false) => { items.push({ ...orderItem(orderAttr, auto, withPrev), node: n }); auto++; };
  const stops = (n) => parseDrawStops(readAttrs(n.attrs)['data-draw-stops']).length;
  const stepsOf = (n) => {
    const attrs = readAttrs(n.attrs);
    if ('data-draw-stops' in attrs && stops(n)) {
      // its stops count up from its data-build-order, when it has one (#524)
      const base = parseInt(attrs['data-build-order'] ?? '', 10);
      for (let i = 0; i < stops(n); i++) push(Number.isFinite(base) ? String(base + i) : null, n);
      return;
    }
    push(attrs['data-build-order'], n, 'data-build-with' in attrs);
  };
  // a diagram's group that builds (builds.js isBuildingGroup): its members are steps of their own
  const stepsIn = (container) => {
    for (const c of stepSource(container)) {
      const a = readAttrs(c.attrs);
      if (c.tag === 'g' && 'data-group' in a && 'data-build' in a && isContainer(c)) stepsIn(c);
      else stepsOf(c);
    }
  };
  const walk = (parent) => {
    for (const child of parent.children) {
      if (child.tag === 'aside' || OPAQUE_ELEMENTS.has(child.tag)) continue;
      const attrs = readAttrs(child.attrs);
      if ('data-build' in attrs) {
        if (isContainer(child)) { stepsIn(child); continue; }
        stepsOf(child);    // a leaf is one step, and the engine keeps walking into it
      } else if ('data-draw-stops' in attrs && stops(child)) {
        stepsOf(child);    // a staged stroke outside any build container is its own provider
        continue;
      }
      walk(child);
    }
  };
  walk(node);
  return items;
}

/**
 * How many CLICKS the slide's builds take — steps tied by a shared explicit
 * `data-build-order` advance together (SPEC BUILD_SEMANTICS), so a slide with
 * three steps in two ties takes two clicks, and its notes want three segments,
 * not four (#526). The same `computeGroups` the runtime applies to the DOM.
 */
export function buildClicks(node) {
  return computeGroups(buildItems(node)).length;
}

// What paints, for a build step read from the file: words, or one of these.
const PAINTS = new Set(['img', 'picture', 'video', 'canvas', 'iframe', 'object', 'embed', 'path', 'rect', 'circle',
  'ellipse', 'line', 'polyline', 'polygon', 'text', 'image', 'use', 'foreignobject']);

/**
 * Is one click of this slide's builds a reveal of nothing: a group whose every
 * step has no words and nothing that paints? The commonest cause of a
 * [click] count that is one short (#929): a `<g data-build-order>` left
 * behind when its graphic was removed. `html` is the text `node` was parsed from.
 */
export function emptyBuildClick(node, html) {
  const items = buildItems(node);
  // a token along a wire is an empty <g> the runtime draws in: its click shows the token, never nothing
  const blank = (n) => readAttrs(n.attrs)['data-build'] !== 'travel' && !PAINTS.has(n.tag) && ![...descendants(n)].some((d) => PAINTS.has(d.tag))
    && !html.slice(n.start, n.end).replace(/<[^>]*>/g, '').replace(/&nbsp;|&#160;/g, ' ').trim();
  return computeGroups(items).some((g) => g.length && g.every((k) => blank(items[k].node)));
}

/** The stop count a `data-draw-stops` attribute declares (the runtime's `parseDrawStops`, without a length to clamp to). */
function parseDrawStops(attr) {
  const raw = String(attr ?? '').trim().split(/[\s,]+/).filter(Boolean);
  const nums = raw.map((s) => parseFloat(s));
  return nums.length && nums.every((n) => Number.isFinite(n) && n >= 0) ? nums : [];
}

/**
 * Does this slide contain a widget whose step count only the runtime knows?
 *
 * Code stepping (`data-lines`) and a terminal cast register build providers
 * (BUILD_PROVIDER_API), so their steps are a count parsed at load. A chart is
 * the same shape without the API: `initCharts` MOVES the authored `data-build`
 * off the wrapper onto the `<svg>` it generates, whose series groups are then
 * the steps — a file reader sees an empty div and would report one step for a
 * slide that has one per series. On any of these the comparison is skipped
 * rather than guessed at: a warning about a number nobody can know is noise,
 * and noise is how a check gets turned off.
 */
const hasProvider = (node) => [...descendants(node)].some((n) => {
  const attrs = readAttrs(n.attrs);
  return 'data-lines' in attrs || 'data-cast' in attrs || 'data-cast-inline' in attrs || 'data-chart' in attrs;
});

/**
 * How many ⟨CLICK⟩ segments a slide's notes have, by the RUNTIME's rule.
 *
 * `notesSegsOf` (src/core/narration.js) keeps every part of the split, empties
 * included, because segment k must line up with build step k — so segments are
 * clicks + 1, always. `notesSegments` in deck-html drops empties, because it is
 * naming files; using it here would make a ⟨CLICK⟩ at the very start of a note
 * read as one fewer beat than the deck will actually play.
 */
export function clickSegments(notesHtml) {
  const text = readNotes(notesHtml);
  if (!cleanNotes(text)) return 0;    // no notes at all is not a disagreement
  return text.split(CLICK_MARK).length;
}

// ── design systems ───────────────────────────────────────────────────────────

/**
 * The deck's design systems as `check` needs them (SPEC DESIGN_SYSTEMS):
 * name → `{ ref, templates: Map<id, slots> }`, or `{ ref, missing }` when this
 * machine cannot read one. From the checkouts and the cache only — never a
 * fetch — and through the same check every server makes, so a package that
 * no longer passes it is as unreadable here as it is on stage. The default
 * `designSystems` of `staticFindings`, which a test replaces with a fixture.
 */
export function deckDesignSystems(html) {
  const sources = markedSources(html);
  const out = new Map();
  for (const ref of designSystemRefs(html)) {
    const r = resolveDesignSystemRef(ref, undefined, { source: sources[ref.marketplace] ?? null });
    const verdict = r.dir ? packageVerdict(r.dir) : null;
    const missing = r.missing ?? (verdict.ok ? null : verdict.why);
    out.set(ref.name, missing ? { ref: ref.ref, missing } : checkEntry(ref.ref, verdict));
  }
  return out;
}

/** What `check` keeps of a design system that passed its gate: its templates, and its palette and roles when it has them. */
export function checkEntry(ref, verdict) {
  const brand = verdict?.summary?.brand;
  const m = verdict?.manifest;
  return {
    ref, templates: new Map((verdict?.summary?.templates ?? []).map((l) => [l.id, l.slots])),
    // what a deck behind its version is held to (SPEC DESIGN_SYSTEM_MIGRATIONS)
    ...(m?.version ? { migrationManifest: { name: m.name, version: m.version, tokenPrefix: m.tokenPrefix, migrations: m.migrations } } : {}),
    // component classes its base styles also give a plain element (SPEC DESIGN_SYSTEMS)
    components: verdict?.summary?.baseStyles?.components ?? {},
    // a palette of scales and its own themes (SPEC BRAND_PALETTE): what off-palette-literal holds slides to
    ...(brand ? { palette: brand.palette.map((e) => ({ ref: e.ref, hex: e.hex, token: e.token })), themes: brand.themes.length, themeNames: brand.themes.map((t) => t.name) } : {}),
    // its roles (SPEC DESIGN_SYSTEM_ROLES): what off-role holds slides to, with each theme's values to name the nearest
    ...(brand?.roles ? {
      prefix: verdict.summary.prefix, roles: brand.roles, contract: brand.contract ?? {}, tokenValues: verdict.summary.tokenValues ?? {},
      themeRoles: Object.fromEntries(brand.themes.map((t) => [t.name, { roles: t.roleValues ?? {}, tokens: t.tokens ?? {} }])),
    } : {}),
  };
}

// ── the brand's palette (SPEC BRAND_PALETTE) ─────────────────────────────────

/** Colour literals a slide's markup writes: in a fill/stroke/color attribute or a style. */
const LITERAL = /#[0-9a-f]{6}\b|#[0-9a-f]{3}\b|rgba?\([^)]*\)/gi;
const COLOUR_ATTRS = ['fill', 'stroke', 'color', 'bgcolor', 'stop-color'];
const COLOUR_DECL = /(?:^|;)\s*(color|background(?:-color)?|fill|stroke|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|stop-color)\s*:\s*([^;]+)/gi;
/** A shorthand whose value also holds widths, images, styles: a token read there is a colour only if it resolves to one. */
const SHORTHAND = /^(?:background|border(?:-(?:top|right|bottom|left))?|outline)$/i;

/** `{ swatches: [{ ref, lab }] }` when the deck is held to a brand palette — its own themes, not unlocked — else null. */
function brandHold(src, systems) {
  const config = (() => { try { return JSON.parse(/<script[^>]*data-decklight-config[^>]*>([\s\S]*?)<\/script>/i.exec(src)?.[1] ?? 'null'); } catch { return null; } })();
  if (config?.brandThemesOnly === false) return null;
  const swatches = [];
  let themes = 0;
  for (const sys of systems.values()) {
    themes += sys.themes ?? 0;
    for (const e of sys.palette ?? []) swatches.push({ ref: e.ref, lab: toOklab(parseColor(e.hex)) });
  }
  return themes && swatches.length ? { swatches } : null;
}

/**
 * The deck's roles when it is held to a design system that declares them
 * (SPEC DESIGN_SYSTEM_ROLES): what off-role reads, at their values in the
 * theme the deck opens on (its own `theme` when that is one of the brand's,
 * else the brand's first, as the runtime does — theme-off-brand says so). Null when the deck is unlocked or no design system has roles.
 */
function roleHold(src, systems) {
  const config = (() => { try { return JSON.parse(/<script[^>]*data-decklight-config[^>]*>([\s\S]*?)<\/script>/i.exec(src)?.[1] ?? 'null'); } catch { return null; } })();
  if (config?.brandThemesOnly === false) return null;
  for (const sys of systems.values()) {
    if (!sys.roles?.length || !sys.prefix) continue;
    const names = Object.keys(sys.themeRoles ?? {});
    const theme = sys.themeRoles[names.includes(config?.theme) ? config.theme : names[0]] ?? { roles: {}, tokens: {} };
    const scales = {};
    for (const e of sys.palette ?? []) {
      const m = /^([a-z][a-z0-9-]*)-(\d{3,4})$/.exec(e.ref ?? '');
      if (m) ((scales[m[1]] ??= { weights: {} }).weights[Number(m[2])] = e.hex);
    }
    const ctx = { prefix: sys.prefix, scales, roles: Object.fromEntries(sys.roles.map((r) => [r.id, r])), contractHex: theme.tokens };
    // its own other tokens (an alias of a swatch, kept for older decks) are not roles either: each at the colour it resolves to here
    ctx.tokens = resolveTokenColours(sys.tokenValues ?? {}, { ...ctx, roleValues: theme.roles });
    return { ctx, values: theme.roles, contract: sys.contract ?? {} };
  }
  return null;
}

/**
 * A deck held to its brand whose configuration names a theme outside it
 * (SPEC BRAND_PALETTE): `{ theme, brand: [names] }`, else null. The runtime
 * opens such a deck on the brand's first theme instead, so the configured one
 * is never what it shows — said here, where an author reads it, rather than
 * only by a toast on load.
 */
function themeOffBrand(src, systems) {
  const config = (() => { try { return JSON.parse(/<script[^>]*data-decklight-config[^>]*>([\s\S]*?)<\/script>/i.exec(src)?.[1] ?? 'null'); } catch { return null; } })();
  if (config?.brandThemesOnly === false || typeof config?.theme !== 'string' || !config.theme) return null;
  const brand = [...systems.values()].flatMap((sys) => sys.themeNames ?? []);
  return brand.length && !brand.includes(config.theme) ? { theme: config.theme, brand } : null;
}

/** The palette swatch nearest a literal, and how far (OKLab). */
function nearestOf(hold, literal) {
  const c = parseColor(literal);
  if (!c) return null;
  const lab = toOklab(c.slice(0, 3));
  let best = null;
  for (const s of hold.swatches) {
    const d = Math.hypot(lab[0] - s.lab[0], lab[1] - s.lab[1], lab[2] - s.lab[2]);
    if (!best || d < best.d) best = { ref: s.ref, d };
  }
  return best;
}

const slotList = (slots) => `${slots.map((s) => `${s.name}${s.required ? '*' : ''}`).join(', ')}${slots.some((s) => s.required) ? '; * = required' : ''}`;

/**
 * A slide that names a slide template, against what the design system
 * defines. Every mistake here renders — the engine shows the content plainly
 * or in the unslotted box rather than losing it — so each is a warning that
 * names what was written and what the design system offers instead.
 */
function designSystemFindings(value, tree, systems, configured, push) {
  // the slots the engine reads: the slide's direct children, as written
  const slotted = tree.children.map((n) => readAttrs(n.attrs)['data-slot']).filter((v) => v !== undefined);
  const ref = parseTemplateRef(value);
  const sys = ref ? systems.get(ref.system) : null;
  const slots = sys?.templates?.get(ref.template) ?? null;
  // a slot filled twice is decidable from the file alone — except the layout's
  // default slot, which is MEANT to take everything else
  const fallback = slots?.find((s) => s.default)?.name;
  const seen = new Set();
  for (const name of slotted) {
    if (seen.has(name) && name !== fallback) {
      push('ds-slot-twice', `data-slot="${name}" is filled twice on this slide — a slot is one place in the layout; put both elements in one wrapper, or one of them in another slot`);
    }
    seen.add(name);
  }
  if (!ref) {
    push('ds-unknown-template', `data-template="${value}" is not a slide template — it is written <design system>/<template>`);
    return;
  }
  if (!sys) {
    push('ds-unknown-system', `data-template="${value}" — the deck uses no design system called "${ref.system}"`
      + ` (it uses: ${configured.length ? configured.join(', ') : 'none'}); decklight design-system add ${ref.system}@<marketplace> <deck> references one`);
    return;
  }
  if (sys.missing) return;   // said once, in the head; nothing here can be known
  if (!slots) {
    push('ds-unknown-template', `data-template="${value}" — ${sys.ref} has no template "${ref.template}" (its templates: ${[...sys.templates.keys()].join(', ') || 'none'})`);
    return;
  }
  const names = new Set(slots.map((s) => s.name));
  for (const name of new Set(slotted)) {
    if (!names.has(name)) push('ds-unknown-slot', `data-slot="${name}" — the ${ref.template} template has no such slot (its slots: ${slotList(slots)})`);
  }
  for (const s of slots) {
    if (s.required && !seen.has(s.name)) push('ds-required-empty', `the ${ref.template} template needs its "${s.name}" slot filled — no element here carries data-slot="${s.name}" (its slots: ${slotList(slots)})`);
  }
}

// ── A. the static half ───────────────────────────────────────────────────────

// ── whether a slide's diagram builds ─────────────────────────────────────────

/** The longest a figure's value reads as one (DECK_ANATOMY): `$12.5M`, `1,500`, `-12.5%`. */
export const FIGURE_MAX_CHARS = 8;
/** A figure's value as a reader sees it, from its source: tags out, the common entities read, spaces folded. */
const figureText = (src) => src.replace(/^<[^>]*>/, '').replace(/<[^>]*>/g, '')
  .replace(/&nbsp;|&#160;/g, ' ').replace(/&times;/g, '×').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&[a-z]+;|&#\d+;/gi, '·')
  .replace(/\s+/g, ' ').trim();

const hasClass = (node, cls) => new RegExp(`(?:^|\\s)${cls}(?:\\s|$)`).test(readAttrs(node.attrs).class ?? '');
/** Generated, not drawn: a chart or a terminal cast has nothing an author would build. */
const generated = (node) => hasClass(node, 'chart') || hasClass(node, 'terminal');

/** Every authored `<svg>` on the slide that is a diagram: three drawn shapes or more and a label, outside anything generated. */
function diagramsIn(tree) {
  const out = [];
  const walk = (node) => {
    for (const child of node.children) {
      if (child.tag === 'aside' || generated(child)) continue;
      if (child.tag === 'svg') {
        // shapes AND words: an illustration (a trophy, a logo) is drawn but says nothing to build up
        const inside = [...descendants(child)];
        const shapes = inside.filter((n) => SHAPE_TAGS.has(n.tag) || n.tag === 'line').length;
        if (shapes >= 3 && inside.some((n) => n.tag === 'text')) out.push(child);
        continue;
      }
      walk(child);
    }
  };
  walk(tree);
  return out;
}

/** Does the diagram reveal itself in steps: a build on the svg, or on anything drawn inside it. */
function diagramBuilds(svg) {
  const attrs = readAttrs(svg.attrs);
  return 'data-build' in attrs || 'data-draw-stops' in attrs || buildItems(svg).length > 0;
}


/**
 * Everything decidable from the file text. Pure when `exists` is injected:
 * nothing here reads a file, spawns anything, or looks at the clock.
 *
 * `dir` is what a relative asset path resolves against — the deck's own
 * directory, exactly as the browser would resolve it from the deck's URL.
 */
export function staticFindings(html, { dir = '.', exists = existsSync, designSystems = deckDesignSystems, stylesheets = linkedStylesheets, deck = '<deck.html>' } = {}) {
  const src = String(html ?? '');
  const out = [];
  const ranges = sectionRanges(src);
  // Design systems (SPEC DESIGN_SYSTEMS): resolved only when the deck names
  // one — a deck without any attempts nothing — and one this machine cannot
  // read is said once, its slides' layouts and slots skipped, not guessed.
  const configured = designSystemRefs(src);
  const systems = configured.length ? designSystems(src) : new Map();
  const hold = brandHold(src, systems);
  const roles = roleHold(src, systems);
  // A file with no doctype (#1190): every server and render puts one in front,
  // but a browser opening the file itself lays it out in quirks mode, where a
  // table loses the theme's text colour. A hint: Decklight's own paths are fine.
  if (isDeck(src) && !hasDoctype(src)) {
    out.push(finding('hint', 'no-doctype', null, 'head',
      'no <!doctype html> at the top of the file — Decklight adds it when it serves or renders the deck, '
      + 'but a browser opening the file itself lays it out in quirks mode: put <!doctype html> on its first line'));
  }
  const offBrand = themeOffBrand(src, systems);
  if (offBrand) {
    out.push(finding('warn', 'theme-off-brand', null, 'head',
      `"theme": "${offBrand.theme}" is not one of the brand's themes (${offBrand.brand.join(', ')}) — a deck held to its brand opens on ${offBrand.brand[0]} instead: `
      + `name one of them, or set "brandThemesOnly": false to wear ${offBrand.theme}`));
  }
  for (const [, sys] of systems) {
    if (sys.missing) {
      out.push(finding('warn', 'ds-unresolved', null, 'head',
        `design system ${sys.ref} cannot be read on this machine — ${sys.missing}; its slides' templates and slots go unchecked`));
    }
  }
  // A deck behind the major this machine serves (SPEC DESIGN_SYSTEM_MIGRATIONS):
  // ONE finding with the renames and what moves them, read from the deck and
  // the stylesheets it links — and the names it found are not each said again
  // as off-role. `renamedTo` names a renamed role wherever off-role still meets one.
  const behindNames = new Set();
  const renamedTo = new Map();
  const versions = configured.length ? deckDesignSystemVersions(src) : {};
  let linked = null;
  for (const [name, sys] of systems) {
    const mm = sys.migrationManifest;
    if (!mm) continue;
    linked ??= stylesheets(src, dir).map((x) => x.text);
    const status = migrationStatus(mm, versions[sys.ref] ?? null, [src, ...linked]);
    for (const [from, r] of Object.entries(composeRenames(migrationsOf(mm)).roles)) {
      renamedTo.set(`${mm.tokenPrefix ?? `--${mm.name}-`}color-${from}`, `was renamed ${r.to} in ${r.version}`);
    }
    if (!status.behind) continue;
    for (const f of status.found) behindNames.add(f.as);
    out.push(finding('warn', 'ds-behind', null, 'head', `${sys.ref} — ${behindMessage(name, status, { ref: sys.ref, deck })}`));
  }
  // `sectionInner`, never the raw body: a body begins mid-open-tag, so a slide
  // with no heading to fall back on would be titled ` data-markdown>` — the
  // remnant of its own tag, read as the slide's opening words.
  const title = (slide) => (slide ? slideHeading(sectionInner(ranges[slide - 1].body), slide - 1) : 'head');
  const at = (offset) => {
    const slide = slideAt(ranges, offset);
    return { slide, title: title(slide) };
  };

  // a run of slides (DECK_ANATOMY, #1188), read slide by slide below, judged once the deck is read
  const stepSlides = [];
  for (const range of ranges) {
    const { slide, body } = range;
    const attrs = readAttrs(splitOpenTag(body).attrs);
    const head = title(slide);
    const inner = sectionInner(body);

    // An unclosed section swallows every slide after it: the browser nests
    // them, the deck shows one slide where the file has five, and nothing else
    // in this file can be trusted about that slide either.
    if (sectionCloseIndex(body) === -1) {
      out.push(finding('error', 'unclosed-section', slide, head,
        'this <section> is never closed — every slide after it is swallowed into this one'));
    }

    // Markdown slides were removed in 0.3.0 (SPEC DECK_ANATOMY). The runtime
    // stamps data-markdown-removed and warns, but only once the deck is open;
    // in a file it is silent, and the slide comes up empty on stage.
    if ('data-markdown' in attrs) {
      out.push(finding('error', 'markdown-slide', slide, head,
        'markdown slides are not rendered — data-markdown was removed in 0.3.0, so this slide comes up '
        + 'empty; author it in HTML (SPEC DECK_ANATOMY)'));
    }

    const tree = parseTree(inner);
    const stepsNav = [...descendants(tree)].find((n) => n.tag === 'nav' && hasClass(n, 'steps'));
    stepSlides.push({
      // an attribute's value as the page reads it: its entities decoded (`Ship &amp; tell`)
      steps: attrs['data-steps'] == null ? null : figureText(attrs['data-steps']),
      list: stepsNav ? [...descendants(stepsNav)].filter((n) => n.tag === 'li').map((n) => figureText(inner.slice(n.start, n.end))) : null,
      step: attrs['data-step'] == null ? null : figureText(attrs['data-step']),
      module: 'data-module' in attrs,
      end: 'data-steps-end' in attrs,
      count: 'data-steps-count' in attrs,
      hidden: 'data-hidden' in attrs,
    });
    const pathOf = pathsBelow(tree);
    const addressOf = (node) => ({ path: pathOf.get(node), tag: node.tag });
    const push = (rule, message, node = null) => out.push(finding('warn', rule, slide, head, message, node && addressOf(node)));
    // a slashed data-layout was how a slide named a template before 0.9.0
    if (isTemplateRef(attrs['data-layout'])) {
      push('ds-layout-attr', `data-layout="${attrs['data-layout']}" — a slide template is named by data-template now: write data-template="${attrs['data-layout']}" (data-layout is for the built-in layouts, L)`);
    }
    // a framed web page (Add ▾ › Web page): someone else's page, fetched as
    // the slide shows, so wherever the deck cannot reach it the frame is blank
    for (const node of descendants(tree)) {
      if (node.tag !== 'iframe') continue;
      const at = readAttrs(node.attrs).src ?? '';
      if (!/^https?:\/\//i.test(at)) continue;
      let host = at;
      try { host = new URL(at).host; } catch { /* said as written */ }
      push('web-page', `the web page from ${host} is blank in no-trust mode, in a video export and offline: the frame fetches it as the slide shows, so present it where it can be reached, or show a picture of it`, node);
    }
    // a figure's value (DECK_ANATOMY): a number and its unit, a few
    // characters set several times the body size; a sentence there is not a
    // figure, and is shrunk to fit its column until it is no longer large
    for (const node of descendants(tree)) {
      if (!('data-figure' in readAttrs(node.attrs))) continue;
      const text = figureText(inner.slice(node.start, node.end));
      if ([...text].length > FIGURE_MAX_CHARS) {
        push('figure-long', `the figure's value "${text.length > 40 ? `${text.slice(0, 40)}…` : text}" is ${[...text].length} characters — a figure is a number and its unit (94%, $1.2M, 3×), at most ${FIGURE_MAX_CHARS}: put the words in its label, the <p> under it`, node);
      }
    }
    // a chart's JSON (CHARTS), read as the runtime reads it: what it refuses
    // is the error box on the slide, and what it draws without (a band
    // shorter than the labels, a dashFrom naming no label) is said here only
    for (const node of descendants(tree)) {
      const a = readAttrs(node.attrs);
      if (!('data-chart' in a)) continue;
      const body = /<script\b[^>]*\btype\s*=\s*["']?application\/json["']?[^>]*>([\s\S]*?)<\/script\s*>/i.exec(inner.slice(node.start, node.end));
      let spec = null;
      try {
        spec = parseChart(body ? body[1] : null, { type: a['data-chart'] || undefined, title: a['data-title'] || undefined, aspect: a['data-aspect'] || undefined });
      } catch (e) {
        out.push(finding('error', 'chart', slide, head, `the chart shows an error box instead of a chart: ${e.message}`, addressOf(node)));
        continue;
      }
      for (const note of spec.notes) push('chart', `the chart: ${note}`, node);
    }
    // code sized by hand (CODE_AND_MATH, #1185): a font-size on a <pre>, or on
    // a section that holds one, is right for one layout and clipped or tiny
    // after the next edit; data-fit sizes the code to the room instead
    const sizeOf = (a) => /(?:^|;)\s*font-size\s*:\s*([^;]+)/i.exec(a.style ?? '')?.[1].trim();
    const pres = [...descendants(tree)].filter((n) => n.tag === 'pre');
    if (pres.length && sizeOf(attrs)) {
      push('code-font-size', `the slide sets font-size: ${sizeOf(attrs)} and holds code — a size set by hand is right for one layout and clipped or tiny after the next edit: take it off and mark the code data-fit (data-fit="fill" to grow short code into the room)`);
    }
    for (const node of pres) {
      const size = sizeOf(readAttrs(node.attrs));
      if (size) push('code-font-size', `<pre> sets font-size: ${size} — a size set by hand is right for one layout and clipped or tiny after the next edit: take it off and mark the block data-fit (data-fit="fill" to grow short code into the room)`, node);
    }
    // a line walk's callouts (CODE_AND_MATH, #1182): a label a step, and a
    // label past the last step is never shown. They cost no click of their own.
    const stepped = pres.filter((n) => readAttrs(n.attrs)['data-lines'] !== undefined);
    const steps = (n) => lineStepsOf(readAttrs(n.attrs)['data-lines']).length;
    const tooMany = (have, n) => `${have} callout${have === 1 ? '' : 's'} for ${n} line step${n === 1 ? '' : 's'}`;
    for (const node of pres) {
      const a = readAttrs(node.attrs);
      if (a['data-callouts'] === undefined) continue;
      const have = calloutsOf(a['data-callouts']).length;
      const n = a['data-lines'] === undefined ? 0 : steps(node);
      if (have > n) push('code-callouts', `<pre> has ${tooMany(have, n)} — ${n ? `a label past step ${n} is never shown: one label a step, | between them, in step order` : 'callouts label line steps: give the block data-lines'}`, node);
    }
    const asides = [...descendants(tree)].filter((n) => n.tag === 'aside' && /(^|\s)callouts(\s|$)/.test(readAttrs(n.attrs).class ?? ''));
    const tied = calloutBlocks(stepped.map((n) => ({ id: readAttrs(n.attrs).id })), asides.map((n) => ({ for: readAttrs(n.attrs)['data-for'] })));
    asides.forEach((node, k) => {
      const entries = node.children.filter((c) => c.tag);
      const last = Math.max(0, ...calloutSteps(entries.map((c) => readAttrs(c.attrs)['data-step'])));
      const block = stepped[tied[k]];
      if (!block) {
        const f = readAttrs(node.attrs)['data-for'];
        push('code-callouts', f ? `the callouts aside is for "${f}", and no block with data-lines on this slide has that id` : 'the callouts aside has no block with data-lines on this slide to label', node);
      } else if (last > steps(block)) push('code-callouts', `the callouts aside labels step ${last}, and its block has ${steps(block)} line step${steps(block) === 1 ? '' : 's'}: one label a step`, node);
    });
    // a concept shape with its own fill (SVG_DIAGRAMS, #718): the concept
    // repaints the fill on every load, so the hand-set one is never seen
    // — each named apart from the slide's other concept shapes, quoting the fill it found
    const conceptShapes = [...descendants(tree)].filter((n) => SHAPE_TAGS.has(n.tag) && readAttrs(n.attrs)['data-concept']);
    const conceptNames = namesApart(conceptShapes, (n) => ({ 'data-concept': readAttrs(n.attrs)['data-concept'] }));
    for (const node of conceptShapes) {
      const a = readAttrs(node.attrs);
      const styled = /(?:^|;)\s*fill\s*:\s*(?!none\b)([^;]+)/i.exec(a.style ?? '');
      const own = a.fill && a.fill !== 'none' ? `fill="${a.fill}"` : styled ? `fill: ${styled[1].trim()} in its style` : null;
      if (own) push('concept-fill', `${conceptNames.get(node)} also carries ${own} — the concept colours it, and the fill is painted over; pin the concept's slot (Concept colors…) or take the concept off (Colors… → Detach from concept)`, node);
    }
    // a connector naming a node its svg does not have (SVG_DIAGRAMS): the
    // runtime leaves it where the file draws it, attached to nothing
    for (const svg of descendants(tree)) {
      if (svg.tag !== 'svg') continue;
      const inside = [...descendants(svg)];
      const names = new Set(inside.map((n) => readAttrs(n.attrs)['data-node']).filter(Boolean));
      for (const end of ['data-from', 'data-to']) {
        const wires = inside.filter((n) => readAttrs(n.attrs)[end] !== undefined);
        const called = namesApart(wires, (n) => ({ [end]: readAttrs(n.attrs)[end] }));
        for (const n of wires) {
          const value = readAttrs(n.attrs)[end];
          if (names.has(value)) continue;
          push('connector-node', `${called.get(n)} names no data-node in its svg — the wire stays where the file draws it, joined to nothing: give the shape it joins data-node="${value}", or take ${end} off`, n);
        }
      }
      // a token along a wire (BUILD_ENTRANCES, travel) naming a wire its svg does not have: its click shows nothing
      const wires = new Set(inside.filter((n) => /^(line|path|polyline)$/.test(n.tag)).map((n) => readAttrs(n.attrs)['data-wire']).filter(Boolean));
      const tokens = inside.filter((n) => readAttrs(n.attrs)['data-along-wire'] !== undefined);
      const tokenNames = namesApart(tokens, (n) => ({ 'data-along-wire': readAttrs(n.attrs)['data-along-wire'] }));
      for (const n of tokens) {
        const value = readAttrs(n.attrs)['data-along-wire'];
        if (wires.has(value)) continue;
        push('travel-wire', `${tokenNames.get(n)} names no data-wire in its svg — its click sends nothing along anything: name the wire data-wire="${value}" (Wire ▸ Send a token along it does), or point it at one the svg has${wires.size ? ` (${[...wires].slice(0, 4).join(', ')})` : ''}`, n);
      }
    }
    // a deck on a design system with roles: every colour its slides name is a role (SPEC DESIGN_SYSTEM_ROLES)
    if (roles) {
      const off = [];
      for (const node of descendants(tree)) {
        const a = readAttrs(node.attrs);
        const values = [...COLOUR_ATTRS.map((k) => [k, a[k]]).filter(([, v]) => v), ...[...(a.style ?? '').matchAll(COLOUR_DECL)].map((m) => [m[1], m[2]])];
        for (const [prop, v] of values) {
          for (const o of offRoleColours(v, roles.ctx)) {
            if (off.some((x) => x.name === o.name) || behindNames.has(o.name)) continue;
            // `border: var(--acme-rule-width) solid …`: a design-system token that is no colour is the width, not off-role
            if (o.kind === 'token' && !o.hex && SHORTHAND.test(prop)) continue;
            off.push({ ...o, near: (o.kind === 'contract' && roles.contract[o.name]) || nearestRole(roles.values, o.hex) });
          }
        }
      }
      if (off.length) {
        const what = (o) => `${o.name}${renamedTo.has(o.name) ? ` (${renamedTo.get(o.name)})`
          : `${o.kind === 'contract' ? ' (the theme contract)' : o.kind === 'swatch' ? ' (a swatch)' : o.kind === 'token' ? ' (a design-system token)' : ''}${o.near ? ` (nearest role ${o.near})` : ''}`}`;
        push('off-role', `${off.slice(0, 3).map(what).join(', ')}${off.length > 3 ? ` and ${off.length - 3} more` : ''}`
          + ` ${off.length === 1 ? 'is' : 'are'} not one of the design system's roles — this deck colours through them, so every theme recolours it: pick a role in Colors…, or set "brandThemesOnly": false`);
      }
    } else if (hold) {
    // a deck held to its brand: every colour its slides write by hand is a palette colour
      const off = [];
      for (const node of descendants(tree)) {
        const a = readAttrs(node.attrs);
        const values = [...COLOUR_ATTRS.map((k) => a[k]).filter(Boolean), ...[...(a.style ?? '').matchAll(COLOUR_DECL)].map((m) => m[2])];
        for (const v of values) {
          for (const lit of String(v).match(LITERAL) ?? []) {
            const n = nearestOf(hold, lit);
            if (n && n.d > ON_PALETTE_DISTANCE && !off.some((o) => o.lit === lit)) off.push({ lit, near: n.ref });
          }
        }
      }
      if (off.length) {
        push('off-palette-literal', `${off.slice(0, 3).map((o) => `${o.lit} (nearest ${o.near})`).join(', ')}${off.length > 3 ? ` and ${off.length - 3} more` : ''}`
          + ` ${off.length === 1 ? 'is' : 'are'} not in the brand's palette — this deck keeps to it: pick a swatch in Colors…, or set "brandThemesOnly": false`);
      }
    }
    // a design system's component class on a part plain markup already gets it on (SPEC DESIGN_SYSTEMS)
    const plainWouldDo = [];
    for (const [, sys] of systems) {
      for (const node of descendants(tree)) {
        const cls = String(readAttrs(node.attrs).class ?? '').split(/\s+/).filter(Boolean);
        for (const c of cls) {
          const tags = sys.components?.[c];
          if (!tags?.length || plainWouldDo.some((x) => x.c === c)) continue;
          plainWouldDo.push({ c, tag: node.tag, tags });
        }
      }
    }
    if (plainWouldDo.length) {
      const say = ({ c, tag, tags }) => {
        const part = { h1: 'title', h2: 'title', h3: 'title', ul: 'points', ol: 'points', blockquote: 'quote', table: 'table', pre: 'code', figcaption: 'caption' }[tags[0]];
        return `<${tag} class="${c}">: a plain <${tags[0]}>${part ? ` (or a template's ${part} slot)` : ''} gets this component from the design system`;
      };
      out.push(finding('hint', 'ds-plain-markup', slide, head, `${plainWouldDo.map(say).join('; ')} — plain markup keeps the slide readable without it`));
    }
    if (attrs['data-template']) {
      designSystemFindings(attrs['data-template'], tree, systems, configured.map((r) => r.ref),
        (rule, message) => out.push(finding('warn', rule, slide, head, message)));
    }
    // ⟨CLICK⟩ markers against build clicks (tools/click-match.mjs, #929), as
    // far as the file can count them: a provider's steps exist only once the
    // runtime has read them, so such a slide is left to the render half,
    // which counts them in the browser and replaces this estimate when it runs.
    const notesHtml = NOTES_ASIDE.exec(inner)?.[1];
    const segments = clickSegments(notesHtml);
    if (segments > 1 && !hasProvider(tree)) {
      const lead = !cleanNotes(readNotes(notesHtml).split(CLICK_MARK)[0]);
      const m = clickMismatch({
        markers: segments - 1, clicks: buildClicks(tree),
        cause: emptyBuildClick(tree, inner) ? 'empty-build' : lead ? 'lead-click' : null,
      });
      if (m) out.push(finding('warn', 'clicks-vs-builds', slide, head, clickMismatchText(m, { steps: buildSteps(tree) })));
    }


    // A diagram that lands all at once (SVG_DIAGRAMS, BUILDS): a HINT per
    // svg with no build on it or in it. A deliberate still says so with
    // data-static-ok on the svg or the section.
    if (!('data-static-ok' in attrs)) {
      const still = diagramsIn(tree).filter((svg) => !diagramBuilds(svg) && !('data-static-ok' in readAttrs(svg.attrs)));
      if (still.length) {
        out.push(finding('hint', 'static-diagram', slide, head,
          `${still.length === 1 ? 'an SVG diagram' : `${still.length} SVG diagrams`} with no build: ${still.length === 1 ? 'it lands' : 'they land'} all at once,`
          + ' so the audience reads the whole picture before you have said its first part; reveal it in steps'
          + ' (data-build="draw" on the svg, or data-build on the groups inside it, BUILDS), or mark it data-static-ok if it is meant'));
      }
    }
  }

  // A slide's group that is none of its run's (DECK_ANATOMY, #1188): the strip
  // cannot light it, and shows the slide as still in the group before.
  for (const u of stepRuns(stepSlides).unknown) {
    out.push(finding('warn', 'step-group', u.slide, title(u.slide), u.groups
      ? `data-step="${u.step}" is not one of its run's groups (${u.groups.join(', ')}) — the strip shows the slide as still in the group before: name one of them, or add it to data-steps on the slide the run starts on`
      : `data-step="${u.step}" is on a slide in no run — a run starts on a slide with data-steps="…" and ends at the next chapter or data-steps-end: start one, or take data-step off`));
  }

  const tree = parseTree(src);

  // A word Decklight does not know (tools/vocabulary.mjs): `data-buld`, a
  // build effect spelled `fade-upp`, a configuration key typed `trasition`
  // all render as if absent, and nothing else would ever say so.
  const titles = new Map();
  const titled = (slide) => {
    if (!titles.has(slide)) titles.set(slide, title(slide));
    return titles.get(slide);
  };
  out.push(...attributeFindings([...descendants(tree)].map((n) => {
    const slide = slideAt(ranges, n.start);
    return { slide, title: titled(slide), attrs: readAttrs(n.attrs) };
  })));
  const block = configBlock(src);
  if (block) out.push(...configFindings(block.inner, { line: src.slice(0, block.innerStart).split('\n').length }));

  // An asset that is not on disk is the failure with no symptom: the deck
  // renders, the image is a blank box, and whoever exported the PDF finds out
  // afterwards. Resolved the way the browser would, against the deck's folder.
  for (const ref of assetReferences(tree)) {
    if (exists(resolve(dir, ref.path))) continue;
    const where = at(ref.at);
    out.push(finding('error', 'missing-asset', where.slide, where.title,
      `missing asset: ${ref.value} — <${ref.tag} ${ref.attr}> points at nothing on disk`));
  }

  // A reference that leaves the deck's folder, or names a hidden file, is one
  // `decklight bundle` refuses to carry (SPEC PRESENTING_OUTPUT): said here,
  // where the author is looking, rather than first at bundle or publish time.
  for (const ref of assetReferences(tree)) {
    const why = leavesFolder(ref.path);
    if (!why) continue;
    const where = at(ref.at);
    out.push(finding('warn', 'asset-outside-deck', where.slide, where.title,
      `${ref.value} — <${ref.tag} ${ref.attr}>: ${why}, so decklight bundle will not carry it;`
      + ' move the file into the deck\'s folder, or bundle with --allow-outside <dir>'));
  }

  // The ingredients label (cli/audit.mjs), per item and per slide. A WARNING,
  // not an error: a deck may legitimately carry its own script, and this
  // command has no more standing than the label does to call that wrong — it
  // says what will happen to it. The runtime is compared with the builds this
  // install knows, the same way the label does: anything else in its place is
  // a block the label names, so it is one this command names too.
  const report = auditDeck(src);
  for (const block of report.unaccounted) {
    const where = at(block.start);
    out.push(finding('warn', 'unaccounted-script', where.slide, where.title,
      `line ${block.line}: unaccounted script block (${block.src ? `src=${block.src}` : `${block.bytes} B`})`
      + ' — --no-trust --strict would strip this'));
  }
  for (const h of report.handlers) {
    const where = at(h.start);
    out.push(finding('warn', 'executable-attribute', where.slide, where.title,
      `line ${h.line}: ${h.kind} on <${h.tag}> (${h.attr}) — --no-trust --strict would strip this`));
  }

  return foldRepeats(sortFindings(out));
}

/** Head first, then slides in order; within a slide, the order they were found. */
const sortFindings = (findings) => findings
  .map((f, i) => [f, i])
  .sort((a, b) => (a[0].slide ?? 0) - (b[0].slide ?? 0) || a[1] - b[1])
  .map(([f]) => f);

// ── B. the render half ───────────────────────────────────────────────────────

/**
 * Everything only a browser can say, read back off one `--dump-dom` of the
 * deck's `?print` view (SPEC PRESENTING): every slide rendered, every build
 * complete, so a slide that only clips once its last build lands is measured
 * like all the others.
 *
 * Pure over the dumped string. `slides` is what the FILE said, so the two
 * counts can be compared — a runtime that never mounted produces a page whose
 * sections are still there but whose measurements are all clean, which is the
 * one failure that reads exactly like a healthy deck.
 */
export function renderFindings(domHtml, { slides = 0 } = {}) {
  const dom = String(domHtml ?? '');
  const out = [];
  const tags = [...dom.matchAll(/<section\b[^>]*>/g)];
  const bodies = sectionBodies(dom);

  if (slides && tags.length !== slides) {
    out.push(finding('error', 'not-rendered', null, 'head',
      `the deck did not render: ${slides} section${slides === 1 ? '' : 's'} in the file, `
      + `${tags.length} on the page`));
  }

  // Labels that recur across slides in different colours (SVG_DIAGRAMS): the
  // runtime stamps them on the root as it lays the print view out
  // (concepts.js markConceptHints). A HINT: advice that never fails the run.
  const hints = /data-concept-hints="([^"]*)"/.exec(dom)?.[1];
  for (const entry of hints ? hints.replace(/&amp;/g, '&').split('|') : []) {
    const [rawLabel, slideList, name, colours] = entry.split('~');
    let label = rawLabel;
    try { label = decodeURIComponent(rawLabel); } catch { /* shown as it came */ }
    const at = String(slideList ?? '').split(',').map(Number).filter((n) => n > 0);
    if (!label || !name || !at.length) continue;
    const said = at.length === 1 ? `slide ${at[0]}` : `slides ${at.slice(0, -1).join(', ')} and ${at.at(-1)}`;
    out.push(finding('hint', 'concept-suggestion', null, 'head',
      `"${label}" is on ${said} in ${colours} colours — one idea, one colour: data-concept="${name}" on those shapes `
      + '(or Concept colors… in the deck), SPEC SVG_DIAGRAMS'));
  }

  tags.forEach((m, i) => {
    const slide = i + 1;    // print never re-orders: position IS the slide number
    const head = slideHeading(sectionInner(bodies[i] ?? ''), i);
    const attrs = readAttrs(m[0].slice('<section'.length).replace(/>$/, ''));
    if (attrs['data-face-warning']) out.push(finding('warn', 'face-cover', slide, head,
      attrs['data-face-warning'].replace(/&quot;/g, '"').replace(/&amp;/g, '&')));
    if ('data-overflow' in attrs) {
      // The guardrail names what is cut and by how much (engine.js
      // `checkOverflow`: data-overflow="a diagram", data-overflow-by, #1183);
      // a deck on an older runtime carries a bare attribute, and is told only
      // that it is clipped, rather than a figure this file made up.
      const what = attrs['data-overflow'];
      const by = Number(attrs['data-overflow-by']);
      const over = Number.isFinite(by) && by > 0;
      out.push(finding('error', 'overflow', slide, head,
        what && over ? `content is clipped: ${what} runs ${Math.round(by)}px past what the slide shows, and the audience never sees the rest`
          : over ? `content is clipped (${Math.round(by)} px over)`
            : 'content is clipped — it does not fit the slide, and the audience never sees the rest'));
    }
    // crowded past SLIDE_DENSITY: the runtime counts it as it lays the deck
    // out (src/core/density.js) and marks the section, like data-overflow
    if (attrs['data-dense']) {
      out.push(finding('warn', 'dense', slide, head,
        `crowded: ${attrs['data-dense']} (~3–4 bullets or ~2 short paragraphs per column, SPEC SLIDE_DENSITY)`
        + ' — split the slide rather than shrink it, or mark it data-dense-ok if it is meant'));
    }
    // content the print render does not show, once builds are complete and the
    // deck's own animations finished (src/core/print-visibility.js, #1184): a
    // hole in the PDF. A warning, not an error: the runtime cannot read intent.
    const invisible = invisibleSaid(m[0]);
    if (invisible) {
      out.push(finding('warn', 'invisible-in-print', slide, head, invisibleMessage(invisible)));
    }
    // [click] markers against build clicks, counted by the engine itself
    // (engine.js markClickMismatch): providers included, which the file cannot do
    const clicks = readClickMismatch(attrs['data-click-mismatch']);
    if (clicks) out.push(finding('warn', 'clicks-vs-builds', slide, head, clickMismatchText(clicks)));
    if ('data-split-conflict' in attrs) {
      out.push(finding('warn', 'split-conflict', slide, head,
        'data-layout="split" is fighting this slide\'s own column flexbox — two layout systems, '
        + 'drop one (SPEC COMPARISON_SLIDES)'));
    }
    // data-markdown-removed is deliberately not reported here: the static half
    // already names that slide from the file, and saying it twice would make a
    // machine with Chrome disagree with one without about how many findings a
    // deck has.
  });

  return sortFindings(out);
}

// ── output ───────────────────────────────────────────────────────────────────

/**
 * The findings as lines, grouped by slide. Pure, and marks are words rather
 * than colours or symbols, so a CI log and a terminal read the same.
 */
export function formatFindings(findings, { color = false, slides = 0 } = {}) {
  const RED = '\x1b[31m', YELLOW = '\x1b[33m', BOLD = '\x1b[1m', DIM = '\x1b[2m', RESET = '\x1b[0m';
  const paint = (s, c) => (color ? `${c}${s}${RESET}` : s);
  const errors = findings.filter((f) => f.level === 'error').length;
  const hints = findings.filter((f) => f.level === 'hint').length;
  const warnings = findings.length - errors - hints;
  if (!findings.length) return [`no findings — ${slides} slide${slides === 1 ? '' : 's'} checked`];

  const groups = new Map();
  for (const f of sortFindings(findings)) {
    const key = f.slide ?? 0;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }

  const lines = [];
  for (const [slide, list] of groups) {
    // `slideHeading` falls back to the slide's own number when a slide has no
    // heading and no words to borrow — printing that back as `slide 5 "slide 5"`
    // says nothing twice, so the quoted half is dropped instead.
    const title = list.find((f) => f.title)?.title ?? '';
    const named = title && title !== `slide ${slide}`;
    lines.push(slide === 0
      ? paint('head', BOLD)
      : paint(`slide ${slide}`, BOLD) + (named ? `  ${paint(`"${title}"`, DIM)}` : ''));
    for (const f of list) {
      lines.push(`  ${f.level === 'error' ? paint('error', RED) : f.level === 'hint' ? paint('hint ', DIM) : paint('warn ', YELLOW)}  ${f.message}`);
    }
    lines.push('');
  }
  lines.push(`${errors} error${errors === 1 ? '' : 's'}, ${warnings} warning${warnings === 1 ? '' : 's'}`
    + (hints ? `, ${hints} hint${hints === 1 ? '' : 's'}` : ''));
  return lines;
}

const USAGE = `usage: decklight check <deck.html> [--no-render] [--json] [--wait <ms>] [--watch | --fix]
  lints one deck and says, per slide, what you would otherwise only find by
  looking — for an AI agent after every edit, and for a human before a talk

  what it reports
    from the file     a <section> that is never closed · an image, video, cast
                      or stylesheet that is not on disk · a data-markdown slide
                      (removed in 0.3.0) · script blocks and inline handlers
                      --no-trust --strict would strip · a misspelled data-*
                      attribute, build effect, layout or other value, and a
                      configuration block that is not JSON or has a key
                      Decklight does not read, each with what was meant
                      (an attribute close to nothing Decklight reads is yours,
                      and left alone)
    its languages     on a translation (talk.fr.html): a piece translated from
                      words the source no longer has, or not translated, a
                      slide changed in more than its words, a <html lang> that
                      is not the record's. On the source, a warning per
                      language behind. decklight translate fixes the first two
    from a render    slides the overflow guardrail measured as clipped, slides
                      crowded past SLIDE_DENSITY (~3–4 bullets or ~2 short
                      paragraphs per column; a warning, and data-dense-ok on a
                      section says it is meant), split layouts fighting their
                      own flexbox, [click] markers that do not match the
                      slide's build clicks (counted by the runtime, code
                      stepping and terminals included; from the file alone
                      under --no-render, which skips those), and a deck whose
                      runtime never mounted
    hints             the same words on boxes on several slides in different
                      colours: one idea, worth one concept (SVG_DIAGRAMS) · an
                      SVG diagram with no build, landing all at once
                      (data-static-ok says it is meant) · a file with no
                      <!doctype html>, which a browser opening it directly
                      lays out in quirks mode

  --no-render    the file half only — no Chrome, no render (a machine without
                 Chrome skips that half by itself, and says so)
  --json         the findings as a JSON array: level, rule, slide, title, message
  --fix          migrate split-letter titles and their translation records to data-write
  --wait <ms>    render budget for heavy decks  [8000]
  --watch        check, then check again each time the deck is saved: the
                 screen is cleared and the fresh findings printed under the
                 time, one Chrome kept open for the whole session. For a
                 terminal beside your editor; not with --json

  exit 1 if anything is an error, 0 otherwise — warnings and hints never fail the run.
  --watch runs until Ctrl-C and then exits 0, whatever it found`;

/**
 * One check of the deck at `src`: both halves, the render through `render`
 * (`(url, wait) => dom`), or the file half alone when `render` is null.
 * Returns the findings in order and the slide count; `null` when the deck is
 * not there to read (a watch catches it mid-save).
 */
export async function checkOnce(src, deck, { render, wait }) {
  let html;
  try { html = readFileSync(src, 'utf8'); } catch { return null; }
  const bodies = sectionBodies(html);
  const slides = bodies.length;
  const findings = staticFindings(html, { dir: dirname(src), deck });
  bodies.forEach((body, i) => {
    const title = legacyWriting(body)[0];
    if (title) findings.push(finding('warn', 'legacy-write', i + 1, title,
      'the title is stored letter by letter. Run decklight check --fix to convert it and its translations to plain text'));
  });
  // a deck's languages (SPEC TRANSLATION_RECORD): string comparison, no model
  try { findings.push(...translationFindings(src, html, { finding })); } catch { /* a record that cannot be read says so itself */ }
  if (render) {
    try {
      // Resolve installed design systems and recorded tracks as playback does.
      const server = configBlock(html) ? await serveForRender(dirname(src)) : null;
      let dom;
      try { dom = await render(printUrl(server ? server.origin + '/' + encodeURIComponent(basename(src)) : src), wait); }
      finally { await server?.close(); }
      // the browser counted the [click]s against the builds, providers and
      // all: its answer replaces the file's estimate rather than joining it
      const rendered = renderFindings(dom, { slides });
      if (!rendered.some((f) => f.rule === 'not-rendered')) {
        findings.splice(0, findings.length, ...findings.filter((f) => f.rule !== 'clicks-vs-builds'));
      }
      findings.push(...rendered);
    } catch (e) {
      findings.push(finding('error', 'render-failed', null, 'head',
        `the deck could not be rendered — ${String(e.message ?? e).split('\n')[0]}`));
    }
  }
  return { findings: sortFindings(findings), slides };
}

/** A one-shot Chrome per render: `--dump-dom` under a virtual-time budget. */
export const oneShot = (bin) => (url, wait) => runAsync(bin, [
  ...chromeArgs('--allow-file-access-from-files', `--virtual-time-budget=${wait}`),
  '--dump-dom', url,
], {
  encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: CODEC_MS,
  why: 'Chrome did not finish rendering — a slide is probably waiting on a resource it cannot reach',
});

export async function checkMain(args = [], { watchOpts = {} } = {}) {
  if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); return 0; }
  const { opt } = argReader(args);
  const deck = firstPositional(args, ['--wait']);
  if (!deck) { console.error(`decklight check: needs a deck\n\n${USAGE}`); return 1; }
  const src = resolve(deck);
  if (!existsSync(src)) { console.error(`decklight check: no such deck: ${deck}`); return 1; }

  // The render half is skipped rather than failed when there is no browser:
  // `findChrome` and never `chromeBin`, which exits the process — half a lint
  // is the useful answer on a machine that cannot run the other half.
  const json = args.includes('--json');
  const watching = args.includes('--watch');
  if (args.includes('--fix')) {
    if (watching) { console.error('decklight check: --fix and --watch cannot be combined'); return 1; }
    try {
      const count = migrateWriting(src);
      if (count) console.error(`check: converted ${count} split-letter title${count === 1 ? '' : 's'} to plain text`);
    } catch (e) { console.error(`decklight check: could not migrate split-letter titles: ${e.message}`); return 1; }
  }
  // a stream of JSON arrays over a cleared screen is nobody's input: an agent
  // checks once per edit, and a watch is a screen for a person
  if (watching && json) {
    console.error('decklight check: --watch is for a person at a terminal, and --json is for a program: '
      + 'run `decklight check <deck> --json` once per edit instead');
    return 1;
  }
  const bin = args.includes('--no-render') ? null : findChrome();
  const notes = [];
  if (args.includes('--no-render')) notes.push('check: --no-render — the file half only, nothing was rendered');
  else if (!bin) notes.push('check: no Chrome found — the file half only; clipped slides go unreported (point $CHROME at one)');
  const wait = Number(opt('--wait', 8000));

  if (watching) return watchCheck(src, deck, { bin, wait, notes, ...watchOpts });

  const once = await checkOnce(src, deck, { render: bin ? oneShot(bin) : null, wait });
  if (!once) { console.error(`decklight check: could not read ${deck}`); return 1; }
  const { findings: ordered, slides } = once;
  const errors = ordered.filter((f) => f.level === 'error').length;
  if (json) {
    console.log(JSON.stringify(ordered, null, 2));
  } else {
    for (const note of notes) console.error(note);
    console.error(`check: ${basename(src)} — ${slides} slide${slides === 1 ? '' : 's'}`);
    console.log(formatFindings(ordered, { color: !!process.stdout.isTTY, slides }).join('\n'));
  }
  return errors ? 1 : 0;
}

/**
 * `--watch`: check, then check again on every save, until Ctrl-C.
 *
 * One Chrome for the whole session (persistentRenderer), the screen cleared
 * and the fresh report printed under a timestamp each time. It runs until
 * it is interrupted and then exits 0: the findings decide nothing here, a
 * person reads them. `signals` and `out` are injectable for a test.
 */
async function watchCheck(src, deck, { bin, wait, notes, signals = process, out = process.stdout, debounceMs = 150 }) {
  const { watchDeck, persistentRenderer, watchHeader } = await import('./check-watch.mjs');
  const renderer = bin ? persistentRenderer(bin) : null;
  const tty = !!out.isTTY;
  const print = (lines) => out.write(`${tty ? '\x1b[2J\x1b[3J\x1b[H' : ''}${lines.join('\n')}\n`);
  let stopping = false;
  const run = async () => {
    const r = await checkOnce(src, deck, { render: renderer ? (url, w) => renderer.render(url, w) : null, wait });
    if (stopping) return;   // Ctrl-C mid-run: the browser it was using is gone, and so is the reader
    const dim = (x) => (tty ? `\x1b[2m${x}\x1b[0m` : x);
    if (!r) { print([dim(watchHeader(basename(src), 0)), '', `${deck} is not there right now; waiting for it to be saved again`]); return; }
    print([dim(watchHeader(basename(src), r.slides)), ...notes.map(dim), '',
      ...formatFindings(r.findings, { color: tty, slides: r.slides })]);
  };
  const watcher = watchDeck({ file: src, run, debounceMs, onError: (e) => out.write(`check: ${e.message ?? e}\n`) });
  return new Promise((done) => {
    const stop = async () => {
      if (stopping) return;
      stopping = true;
      signals.off?.('SIGINT', stop);
      signals.off?.('SIGTERM', stop);
      watcher.close();
      await renderer?.close();   // first: a run still rendering fails at once rather than finishing
      await watcher.settled().catch(() => {});
      done(0);
    };
    signals.once('SIGINT', stop);
    signals.once('SIGTERM', stop);
  });
}

if (isMain(import.meta.url)) process.exit(await runMain('check', () => checkMain(process.argv.slice(2))));
