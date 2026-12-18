// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { decodeHtmlEntities } from './html-entities.mjs';
// The design-system package format, and the rules it is held to (SPEC
// DESIGN_SYSTEMS). A design system is what a company publishes once so every
// deck built on it inherits tokens beyond the theme contract, background art,
// and slide templates with slots — by reference, the way a marked theme is.
//
//   <name>/
//     design-system.json   apiVersion, name, version, title, styles, templates
//                          (+ description, tokenPrefix, palette, recommendedThemes)
//     design-system.css    prefixed tokens, component and per-template rules;
//                          url()s relative to this file
//     templates.html         inert <template data-template="…"> blocks with data-slot containers
//     assets/…             svg · png · jpg · jpeg · webp · woff2 · woff
//
// PURE: every function here takes texts and a file list, never a path to read,
// and imports nothing from Node. `decklight design-system gate` (the
// admission gate a catalog's CI runs) is a thin main over it, and the same
// rules run again where a package is served and where the engine clones a
// template — one module, so the three can never disagree about what is safe.
//
// THE THREAT this exists for: template HTML and SVG from a third-party catalog
// end up inside a page whose policy allows inline script. So templates are
// inert markup and nothing else, SVGs carry no script, handlers or outside
// references, and the CSS reaches nothing outside its own package.

import { FACE_CORNERS, parseFaceLayout } from './face-layout.mjs';
import { SEMVER_RE } from './semver.mjs';
import { migrationShapeProblems, migrationNameProblems, migrationsOf, RENAME_KINDS } from './design-system-migrations.mjs';
import { rulesOf, rulesPackageProblems, rulesShapeProblems } from './design-system-rules.mjs';
import { readScales, expandThemes, paletteEntries, offPaletteTokens, offRoleColours, nearestRole, roleToken, COLOUR_TOKENS, WEIGHTS } from './brand-palette.mjs';

/**
 * The design-system package contract's own version (SPEC DESIGN_SYSTEMS) —
 * additive only, like TRANSFORM_API_VERSION and its siblings: bumped only
 * when the format would break an existing package, never for an internal
 * reorganisation. A package declares the lowest version it needs; this
 * decklight reads anything at or below it.
 */
export const DESIGN_SYSTEM_API_VERSION = 2;

/** The format version a scale palette and brand themes need (SPEC BRAND_PALETTE). */
export const BRAND_API_VERSION = 2;

/** What an asset may be. SVG is the executable one, and gets the deep scan. */
export const ASSET_EXTENSIONS = ['svg', 'png', 'jpg', 'jpeg', 'webp', 'woff2', 'woff'];

/** Past this, an asset is a warning — a deck that ships it pays for it on every load. */
export const ASSET_WARN_BYTES = 2 * 1024 * 1024;

/** A package's, a template's and a slot's name: what a slide writes, so it stays plain. */
export const NAME_RE = /^[a-z][a-z0-9-]*$/;

/** Is this `data-template` value a slide template (`name/template`)? The built-in ring never has a slash. */
export const isTemplateRef = (value) => typeof value === 'string' && value.includes('/');

/** `acme/section-divider` → `{ system, template }`, or null for anything else. */
export function parseTemplateRef(value) {
  const m = /^([^/\s]+)\/([^/\s]+)$/.exec(String(value ?? ''));
  return m && NAME_RE.test(m[1]) && NAME_RE.test(m[2]) ? { system: m[1], template: m[2] } : null;
}

/**
 * The theme contract (SPEC THEMING): the tokens a THEME owns. A design system
 * sits beside any theme, so setting one of these is overriding the theme —
 * allowed only with a `ds-exception: --token reason` comment, which every run
 * prints, the way a theme's `rule-exception:` is.
 */
export const THEME_CONTRACT = [
  'bg', 'bg-accent', 'fg', 'muted',
  'font-body', 'font-heading', 'font-mono', 'heading-color', 'heading-weight', 'link',
  'accent', 'accent-contrast',
  'block-bg', 'block-border', 'block-radius', 'shadow',
  'code-bg', 'code-fg', 'hl-keyword', 'hl-string', 'hl-number', 'hl-comment', 'hl-function', 'hl-type', 'hl-punct',
  'd-stroke', 'd-text', 'd-muted', 'd-accent', 'd-fill-1', 'd-fill-2', 'd-fill-3', 'd-fill-4', 'd-fill-5', 'd-fill-6',
  'term-bg', 'term-fg', 'term-prompt', 'term-cursor', 'term-selection',
  'ansi-black', 'ansi-red', 'ansi-green', 'ansi-yellow', 'ansi-blue', 'ansi-magenta', 'ansi-cyan', 'ansi-white',
  'ansi-bright-black', 'ansi-bright-red', 'ansi-bright-green', 'ansi-bright-yellow',
  'ansi-bright-blue', 'ansi-bright-magenta', 'ansi-bright-cyan', 'ansi-bright-white',
].map((t) => `--${t}`);
const CONTRACT = new Set(THEME_CONTRACT);
/**
 * Tokens a theme MAY set and a design system may set too, per template, with
 * no prefix and no exception: knobs the runtime reads rather than colours or
 * type a theme answers for. `--code-max-size` is how large `data-fit="fill"`
 * grows code (CODE_AND_MATH), which a template with a big code slot raises;
 * `--code-callout-width` the gutter a line walk's callouts take beside it;
 * `--figure-size` the size a figure's value is set at (DECK_ANATOMY), which a
 * template built round one large number raises; `--steps-top`,
 * `--steps-bottom`, `--steps-inset`, `--steps-align` and `--steps-size`
 * where a run's strip sits and how large it is (DECK_ANATOMY), which a design
 * system places.
 */
export const OPEN_TOKENS = ['--code-max-size', '--code-callout-width', '--figure-size', '--steps-top', '--steps-bottom', '--steps-inset', '--steps-align', '--steps-size'];
const OPEN = new Set(OPEN_TOKENS);

const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const ext = (path) => (/\.([A-Za-z0-9]+)$/.exec(path)?.[1] ?? '').toLowerCase();

/**
 * Is `p` a plain path inside the package? No scheme, not absolute, no `..`,
 * no backslashes — the containment every serving path relies on, decided on
 * the text so it means the same on every platform.
 */
export function packagePathProblem(p) {
  const s = String(p ?? '');
  if (!s) return 'is empty';
  if (/^[a-z][a-z0-9+.-]*:/i.test(s)) return 'names a URL — a design system reaches only its own files';
  if (s.startsWith('/') || s.startsWith('\\') || /^[A-Za-z]:/.test(s)) return 'is absolute — paths are relative to the package';
  if (s.includes('\\')) return 'uses a backslash — paths use /';
  if (s.split('/').some((seg) => seg === '..')) return 'climbs out with .. — a package reaches only its own files';
  return null;
}

/** `a/b/../c` style joining, for a url() relative to the stylesheet. Assumes no `..` (refused first). */
const joinRel = (base, rel) => {
  const dir = base.includes('/') ? base.slice(0, base.lastIndexOf('/') + 1) : '';
  return (dir + rel).split('/').filter((seg) => seg && seg !== '.').join('/');
};

// ── the manifest ───────────────────────────────────────────────────────────

/** The line a JSON key first appears on — good enough to point a person at it. */
const keyLine = (raw, key) => {
  const i = raw.indexOf(`"${key}"`);
  return i < 0 ? 1 : lineAt(raw, i);
};

/**
 * `design-system.json`, parsed and shaped. Returns `{ manifest, problems }`;
 * `manifest` is null when the JSON itself does not parse. `prefix` is the
 * token prefix the CSS is held to (`tokenPrefix`, default `--<name>-`).
 */
export function readManifest(raw) {
  const problems = [];
  const at = (rule, key, msg) => problems.push({ file: 'design-system.json', line: keyLine(raw, key), rule, msg });
  let m;
  try { m = JSON.parse(raw); } catch (e) {
    const pos = /position (\d+)/.exec(e.message)?.[1];
    problems.push({ file: 'design-system.json', line: pos ? lineAt(raw, Number(pos)) : 1, rule: 'manifest-json', msg: `not valid JSON — ${e.message}` });
    return { manifest: null, problems };
  }
  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    problems.push({ file: 'design-system.json', line: 1, rule: 'manifest-json', msg: 'must be a JSON object' });
    return { manifest: null, problems };
  }
  if (!Number.isInteger(m.apiVersion) || m.apiVersion < 1) at('manifest-field', 'apiVersion', 'apiVersion must be a positive integer — the design-system format version this package needs');
  else if (m.apiVersion > DESIGN_SYSTEM_API_VERSION) {
    at('api-too-new', 'apiVersion', `apiVersion ${m.apiVersion} needs a newer decklight — this one reads design systems up to ${DESIGN_SYSTEM_API_VERSION}`);
  }
  if (typeof m.name !== 'string' || !NAME_RE.test(m.name)) at('manifest-field', 'name', `name ${JSON.stringify(m.name)} — a lowercase word: letters, digits and -, starting with a letter (a slide writes it: data-template="<name>/<template>")`);
  if (typeof m.version !== 'string' || !SEMVER_RE.test(m.version)) at('manifest-field', 'version', `version ${JSON.stringify(m.version)} — a semver version, major.minor.patch (e.g. "1.2.0"), no leading v`);
  if (typeof m.title !== 'string' || !m.title.trim()) at('manifest-field', 'title', 'title must be the design system\'s human name, e.g. "Acme Brand"');
  for (const key of ['styles', 'templates']) {
    if (typeof m[key] !== 'string') at('manifest-field', key, `${key} must name the package's ${key === 'styles' ? 'stylesheet ("design-system.css")' : 'templates file ("templates.html")'}`);
    else {
      const why = packagePathProblem(m[key]);
      if (why) at('file-outside', key, `${key} "${m[key]}" ${why}`);
    }
  }
  if (m.description !== undefined && typeof m.description !== 'string') at('manifest-field', 'description', 'description must be a string');
  if (m.tokenPrefix !== undefined && (typeof m.tokenPrefix !== 'string' || !/^--[a-z][a-z0-9-]*-$/.test(m.tokenPrefix))) {
    at('manifest-field', 'tokenPrefix', `tokenPrefix ${JSON.stringify(m.tokenPrefix)} — a custom-property prefix ending in -, e.g. "--acme-"`);
  }
  if (m.palette !== undefined) {
    const scales = m.palette && typeof m.palette === 'object' && !Array.isArray(m.palette);
    if (scales) {
      // a palette of scales (SPEC BRAND_PALETTE): shaped by readScales in checkPackage
      if (Number.isInteger(m.apiVersion) && m.apiVersion < BRAND_API_VERSION) at('manifest-field', 'palette', `a palette of scales needs apiVersion ${BRAND_API_VERSION} — an older decklight reads palette as a list and would refuse it`);
    } else if (!Array.isArray(m.palette)) at('manifest-field', 'palette', 'palette must be { colors: { <name>: { label, weights } } } (a palette of scales) or an array of { group, label, token }');
    else {
      m.palette.forEach((p, i) => {
        if (!p || typeof p.label !== 'string' || typeof p.token !== 'string' || !/^--[A-Za-z0-9_-]+$/.test(p.token)
          || (p.group !== undefined && typeof p.group !== 'string')) {
          at('manifest-field', 'palette', `palette[${i}] must be { group, label, token: "--…" }`);
        }
      });
    }
  }
  if (m.themes !== undefined) {
    if (!Array.isArray(m.themes)) at('manifest-field', 'themes', 'themes must be an array of { name, title, mode, tokens }');
    else if (!(m.palette && typeof m.palette === 'object' && !Array.isArray(m.palette))) at('manifest-field', 'themes', 'themes are drawn from a palette of scales — palette must be { colors: { … } } (SPEC BRAND_PALETTE)');
    else if (Number.isInteger(m.apiVersion) && m.apiVersion < BRAND_API_VERSION) at('manifest-field', 'themes', `themes need apiVersion ${BRAND_API_VERSION}`);
  }
  // roles (SPEC DESIGN_SYSTEM_ROLES): what each colour is for, set by every theme
  const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (m.character !== undefined) {
    const c = m.character;
    const validCorner = (v) => Object.hasOwn(FACE_CORNERS, v) || Object.values(FACE_CORNERS).includes(v);
    const invalid = (message) => at('manifest-field', 'character', 'character ' + message);
    if (!isObj(c)) invalid('must be an object');
    else {
      for (const key of ['size', 'minSize', 'margin', 'ringWidth']) {
        const min = ['margin', 'ringWidth'].includes(key) ? 0 : 1;
        if (c[key] !== undefined && !(Number.isInteger(c[key]) && c[key] >= min))
          invalid(`${key} must be an integer of at least ${min} design pixels`);
      }
      for (const key of ['corner', 'position']) {
        if (c[key] !== undefined && c[key] !== 'auto' && !validCorner(c[key])) invalid(`${key} must name a corner or auto`);
      }
      if (c.cornerOrder !== undefined && !(Array.isArray(c.cornerOrder) && c.cornerOrder.length && c.cornerOrder.every(validCorner)))
        invalid('cornerOrder must be a non-empty list of corners');
      if (c.shape !== undefined && !['circle', 'rounded', 'square'].includes(c.shape)) invalid('shape must be circle, rounded or square');
      for (const key of ['ringColor', 'background', 'shadow']) {
        if (c[key] !== undefined && typeof c[key] !== 'string') invalid(`${key} must be a CSS value`);
      }
    }
  }
  if (m.roles !== undefined) {
    if (!isObj(m.roles) || !Object.keys(m.roles).length) at('manifest-field', 'roles', 'roles must be { "<role>": { "label": "…", "group": "…" } }, one entry per role');
    else if (!Array.isArray(m.themes) || !m.themes.length) at('manifest-field', 'roles', 'roles are set by the themes — a design system with roles has themes, and every theme gives every role a swatch');
    else {
      for (const [id, r] of Object.entries(m.roles)) {
        const token = roleToken(typeof m.tokenPrefix === 'string' ? m.tokenPrefix : `--${m.name ?? ''}-`, id);
        if (!NAME_RE.test(id)) at('manifest-field', 'roles', `roles: ${JSON.stringify(id)} — a role's name is a lowercase word (letters, digits and -), e.g. "text-heading-main"`);
        // the longest token a slide's style may name (the edit server's own limit)
        else if (token.length > 43) at('manifest-field', 'roles', `roles: ${id} makes the token ${token}, ${token.length} characters — a slide's style names at most 43; shorten the role's name`);
        else if (!isObj(r) || typeof r.label !== 'string' || !r.label.trim() || (r.group !== undefined && (typeof r.group !== 'string' || !r.group.trim()))) {
          at('manifest-field', 'roles', `roles: ${id} must be { "label": "<what a person reads>", "group": "<Text, Surface, Border…>" }`);
        }
      }
    }
  }
  if (m.contract !== undefined) {
    if (!isObj(m.roles)) at('manifest-field', 'contract', 'contract maps theme-contract tokens to roles — it needs "roles"');
    else if (!isObj(m.contract)) at('manifest-field', 'contract', 'contract must be { "--<contract token>": "<role>" }, e.g. { "--heading-color": "text-heading-main" }');
    else {
      for (const [token, id] of Object.entries(m.contract)) {
        if (!COLOUR_TOKENS.has(token)) at('manifest-field', 'contract', `contract: ${token} is not a colour token of the theme contract (SPEC THEMING)`);
        else if (typeof id !== 'string' || !Object.hasOwn(m.roles, id)) at('manifest-field', 'contract', `contract: ${token} names ${JSON.stringify(id)}, which "roles" does not declare`);
      }
    }
  }
  if (m.recommendedThemes !== undefined && (!Array.isArray(m.recommendedThemes) || !m.recommendedThemes.every((t) => typeof t === 'string'))) {
    at('manifest-field', 'recommendedThemes', 'recommendedThemes must be an array of theme names');
  }
  if (m.recommendedFonts !== undefined && (!Array.isArray(m.recommendedFonts) || !m.recommendedFonts.every((t) => typeof t === 'string'))) {
    at('manifest-field', 'recommendedFonts', 'recommendedFonts must be an array of font names — a font package (name or name@marketplace) or a font-picker stack');
  }
  // its drawing rules (SPEC DESIGN_SYSTEM_RULES): their shape here, the package held to them in checkPackage
  for (const msg of rulesShapeProblems(m)) at('manifest-field', 'rules', msg);
  // what a major version renamed (SPEC DESIGN_SYSTEM_MIGRATIONS): its shape here, its names in checkPackage
  for (const p of migrationShapeProblems(m)) at('migration', 'migrations', p.msg);
  return { manifest: m, problems };
}

/** A theme file's custom properties, `{ '--name': value }` — for holding a recommended theme to the palette. */
function parseThemeTokens(css) {
  const out = {};
  for (const m of String(css ?? '').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) out[m[1].toLowerCase()] = m[2].trim();
  return out;
}

const isObjLike = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** The token prefix a manifest holds its CSS to. */
export const tokenPrefixOf = (manifest) => manifest?.tokenPrefix ?? `--${manifest?.name ?? ''}-`;

// ── the stylesheet ─────────────────────────────────────────────────────────

/**
 * What `design-system.css` declares and references: `{ tokens, exceptions,
 * urls, imports }` — custom properties DECLARED (not merely read through
 * var()), `ds-exception:` comments, every url() with its line, every @import.
 */
export function parseStyles(css) {
  const text = String(css ?? '');
  // comments blanked to spaces, so indexes (and lines) stay true
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const tokens = [];
  for (const m of bare.matchAll(/(^|[{;\s])(--[A-Za-z0-9_-]+)\s*:([^;{}]*)/g)) {
    tokens.push({ name: m[2], value: m[3].trim(), line: lineAt(text, m.index + m[1].length) });
  }
  const exceptions = [];
  for (const m of text.matchAll(/ds-exception:\s*(--[A-Za-z0-9_-]+)\s+([^\n*]+)/g)) {
    exceptions.push({ token: m[1], reason: m[2].trim(), line: lineAt(text, m.index) });
  }
  const urls = [];
  for (const m of bare.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/gi)) urls.push({ value: m[2].trim(), line: lineAt(text, m.index) });
  const imports = [];
  for (const m of bare.matchAll(/@import\b/gi)) imports.push({ line: lineAt(text, m.index) });
  return { tokens, exceptions, urls, imports };
}

function styleProblems(css, { file, prefix, files }) {
  const problems = [];
  const { tokens, exceptions, urls, imports } = parseStyles(css);
  const push = (line, rule, msg) => problems.push({ file, line, rule, msg });
  for (const i of imports) push(i.line, 'css-import', '@import is refused — a design system reaches nothing outside its own package; put the rules in this file');
  for (const u of urls) {
    const v = u.value;
    if (!v || v.startsWith('#')) continue;  // a fragment points into the page itself
    if (/^[a-z][a-z0-9+.-]*:/i.test(v)) { push(u.line, 'css-url-scheme', `url(${v}) names a URL — a design system reaches only its own files (url(assets/…))`); continue; }
    if (v.startsWith('/') || v.startsWith('\\')) { push(u.line, 'css-url-absolute', `url(${v}) is absolute — url()s are relative to ${file}`); continue; }
    if (v.split(/[\\/]/).includes('..')) { push(u.line, 'css-url-dotdot', `url(${v}) climbs out with .. — a design system reaches only its own files`); continue; }
    const target = joinRel(file, v.replace(/[?#].*$/, ''));
    if (!files.has(target)) push(u.line, 'css-url-missing', `url(${v}) — no such file in the package (${target})`);
  }
  const excepted = new Map(exceptions.map((e) => [e.token, e]));
  for (const t of tokens) {
    if (CONTRACT.has(t.name)) {
      if (!excepted.has(t.name)) {
        push(t.line, 'contract-token', `${t.name} is a theme-contract token — a design system sits beside any theme; set it only with a /* ds-exception: ${t.name} <reason> */ comment`);
      }
    } else if (prefix && !t.name.startsWith(prefix) && !OPEN.has(t.name)) {
      push(t.line, 'unprefixed-token', `${t.name} does not start with this package's tokenPrefix ${prefix}`);
    }
  }
  const warnings = pageRules(css).map((r) => ({
    file, line: r.line, rule: 'paints-the-page',
    msg: `${r.selector} sets ${r.prop}: ${r.value} — the slide's page, text and type are the theme's (--bg, --fg, --font-body…); painting them here decides every theme's look on these slides, and the chrome on top keeps the theme's. Use the theme's tokens, or ship a theme beside the design system and name it in recommendedThemes`,
  }));
  return { problems, warnings, tokens, exceptions };
}

// ── the page is the theme's ────────────────────────────────────────────────

/** Selectors whose subject is the slide itself, or the deck around it. */
const PAGE_SUBJECT = /^(?:section(?=$|[.[:#])|\.decklight(?=$|[[:])|\.decklight-stage(?=$|[[:]))/i;
/** A colour that is not a theme token: a literal, a function, a name, or another custom property. */
const OWN_COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(|\bvar\(--|\b(?:white|black|red|green|blue|gray|grey|silver|navy|teal|olive|maroon|purple|orange|yellow|ivory|beige|whitesmoke|snow|gainsboro)\b/i;
const CONTRACT_REF = /var\(\s*(--[a-z0-9-]+)\s*(?:,[^()]*)?\)/gi;

/**
 * Does a declaration paint the page, text or type with something other than
 * the theme's own tokens? A background IMAGE alone is art — a design system's
 * to bring — so only a colour counts there.
 */
function ownsThePage(prop, value) {
  const v = value.replace(/url\([^)]*\)/gi, ' ')
    .replace(CONTRACT_REF, (whole, token) => (CONTRACT.has(token) ? ' ' : whole));
  if (/^(?:background|background-color|color)$/.test(prop)) return OWN_COLOUR.test(v);
  if (/^(?:font|font-family)$/.test(prop)) return !/^\s*(?:inherit|initial|unset)?\s*$/i.test(v.replace(/!important/i, ''));
  return false;
}

/**
 * The stylesheet's rules that paint the slide itself — its background, its
 * text colour, its type — with the design system's own values rather than
 * the theme's tokens. Not refused: a brand page may be the point. But the
 * page is what a THEME owns (THEMING), and a design system that paints it
 * decides every theme's look on its slides, chrome left clashing on top; so
 * it is said, with the way out.
 */
export function pageRules(css) {
  const text = String(css ?? '');
  const bare = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const out = [];
  for (const rule of bare.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const selector = rule[1].trim().replace(/\s+/g, ' ');
    const onPage = selector.split(',').some((part) => PAGE_SUBJECT.test(part.trim().split(/[\s>+~]+/).filter(Boolean).pop() ?? ''));
    if (!onPage) continue;
    let at = rule.index + rule[1].length + 1;
    for (const decl of rule[2].split(';')) {
      const m = /^\s*([a-z-]+)\s*:\s*([\s\S]*?)\s*$/i.exec(decl);
      if (m && ownsThePage(m[1].toLowerCase(), m[2])) {
        out.push({ selector, prop: m[1].toLowerCase(), value: m[2], line: lineAt(text, at + decl.search(/\S/)) });
      }
      at += decl.length + 1;
    }
  }
  return out;
}

// ── plain markup and conventional parts (SPEC DESIGN_SYSTEMS) ───────────────

/**
 * The conventional slot names, each with its usual hint: a design system uses
 * them where its part IS that part, so a slide switched between two design
 * systems keeps its content by name.
 */
export const CONVENTIONAL_SLOTS = [
  { name: 'eyebrow', hint: 'p' }, { name: 'title', hint: 'h1,h2' }, { name: 'subtitle', hint: 'p' },
  { name: 'number', hint: 'p' }, { name: 'points', hint: 'ul,ol' }, { name: 'body', hint: 'p,div' },
  { name: 'diagram', hint: 'div,svg,img' }, { name: 'table', hint: 'table' }, { name: 'quote', hint: 'blockquote,p' },
  { name: 'code', hint: 'pre' }, { name: 'image', hint: 'img,figure' }, { name: 'caption', hint: 'p,figcaption' },
];
const CONVENTIONAL_NAMES = new Set(CONVENTIONAL_SLOTS.map((c) => c.name));
/** A tag that belongs to one part only: a slot hinted only with tags of one part is that part. */
const PART_OF_TAG = {
  h1: 'title', h2: 'title', h3: 'title', ul: 'points', ol: 'points', table: 'table', blockquote: 'quote',
  pre: 'code', figure: 'image', img: 'image', svg: 'diagram', figcaption: 'caption',
};

/** The conventional part a slot is, by its hint, when its name is not that part's: `{ part }` or null. */
export function conventionalMiss(slot) {
  if (!slot || slot.default || CONVENTIONAL_NAMES.has(slot.name)) return null;
  const tags = String(slot.hint ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean);
  const parts = new Set(tags.map((t) => PART_OF_TAG[t] ?? null));
  if (parts.size !== 1 || parts.has(null)) return null;
  return { part: [...parts][0] };
}

/** The plain content elements a design system may style inside a slide. */
export const BASE_ELEMENTS = ['h1', 'h2', 'h3', 'p', 'ul', 'ol', 'li', 'table', 'blockquote', 'pre', 'code', 'a', 'figcaption'];
const BASE_SET = new Set(BASE_ELEMENTS);

/** A selector list split at its top-level commas (a comma inside :is( … ) stays). */
function splitSelectors(text) {
  const out = [];
  let depth = 0; let at = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ',' && depth === 0) { out.push(text.slice(at, i)); at = i + 1; }
  }
  out.push(text.slice(at));
  return out.map((x) => x.trim()).filter(Boolean);
}

/** A selector's subject: its last compound (combinators outside parentheses split it). */
function subjectOf(selector) {
  let depth = 0; let at = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '(') depth++;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[\s>+~]/.test(c)) at = i + 1;
  }
  return selector.slice(at).trim();
}

/**
 * The stylesheet's base styles: the plain content elements it styles inside a
 * slide (`.decklight section h2`, `.decklight section :is(h2, ul)`), and, for
 * a rule that styles a component AND a plain element (`.decklight .cf-title,
 * .decklight section:not([data-template]) > h2`), which elements give each
 * component class. `{ elements: ['h2', 'ul'], components: { 'cf-title': ['h2'] } }`.
 */
export function baseStyles(css) {
  const bare = String(css ?? '').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const elements = new Set();
  const components = {};
  for (const rule of bare.matchAll(/([^{}]*)\{[^{}]*\}/g)) {
    const prelude = rule[1].trim();
    if (!prelude || prelude.startsWith('@')) continue;
    const plain = new Set();
    const classes = new Set();
    for (const sel of splitSelectors(prelude.replace(/^@[^{]*$/, ''))) {
      const subject = subjectOf(sel);
      const cls = [...subject.matchAll(/\.([A-Za-z][\w-]*)/g)].map((m) => m[1]);
      if (cls.length) { classes.add(cls[0]); continue; }
      if (!/\bsection\b/.test(sel)) continue;   // a base style is inside a slide
      const bareTag = /^([a-z][a-z0-9]*)/i.exec(subject)?.[1]?.toLowerCase();
      const isTags = /^:is\(([^()]*)\)/i.exec(subject)?.[1]?.split(',').map((t) => t.trim().toLowerCase()) ?? [];
      for (const t of bareTag ? [bareTag] : isTags) if (BASE_SET.has(t)) plain.add(t);
    }
    for (const t of plain) elements.add(t);
    if (plain.size) for (const c of classes) components[c] = [...new Set([...(components[c] ?? []), ...plain])];
  }
  return { elements: BASE_ELEMENTS.filter((t) => elements.has(t)), components };
}

// ── the templates ────────────────────────────────────────────────────────────

/** Tags a template may never contain: anything that runs, loads, or frames. */
const FORBIDDEN_TAGS = new Set(['script', 'style', 'iframe', 'object', 'embed', 'foreignobject', 'link', 'meta', 'base', 'frame', 'frameset', 'template-in-template']);
/** Attributes that point somewhere — a template carries structure; its art lives in the CSS. */
const REF_ATTRS = new Set(['src', 'srcset', 'href', 'xlink:href', 'poster', 'action', 'formaction', 'data', 'background']);

/** Numeric and the common named entities decoded, controls and whitespace stripped — what a browser sees in a URL. */
const urlSeen = (v) => decodeHtmlEntities(v, {
  named: { colon: ':', tab: '', newline: '' }, optionalNumericSemicolon: true,
}).replace(/[\u0000- ]/g, '');

const ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
function attrsOf(src) {
  const out = [];
  for (const m of src.matchAll(ATTR_RE)) out.push({ name: m[1].toLowerCase(), value: m[2] ?? m[3] ?? m[4] ?? '' });
  return out;
}

/**
 * `templates.html` as data: `[{ id, title, slots: [{ name, hint, required,
 * default }], line }]`, in file order. The structure a slide fills, read
 * without a DOM — what the deck's meta block, `slide templates` and
 * `check` all print.
 */
export function parseTemplates(html) {
  return walkTemplates(html).templates;
}

/** The tokenizer every template question goes through — tags, comments and text, with lines. */
function walkTemplates(html) {
  const text = String(html ?? '');
  const templates = [];
  const problems = [];
  const push = (line, rule, msg) => problems.push({ line, rule, msg });
  let current = null;
  let depth = 0;
  // element nesting inside the current template — where data-ds-bleed may sit
  let el = 0;
  const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
  // one finding per stray run outside the templates, not one per tag and text in it
  let strayed = false;
  const stray = (line, msg) => { if (!strayed) { strayed = true; push(line, 'template-outside-block', msg); } };
  const TAG = /<!--[\s\S]*?-->|<(\/?)([A-Za-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let last = 0;
  for (const m of text.matchAll(TAG)) {
    const between = text.slice(last, m.index);
    last = m.index + m[0].length;
    if (!current && between.trim()) stray(lineAt(text, m.index - between.length + between.search(/\S/)), 'text outside a <template data-template> block — everything in templates.html sits inside one');
    if (m[0].startsWith('<!--')) continue;
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const line = lineAt(text, m.index);
    const selfClosing = /\/\s*$/.test(m[3]);
    if (tag === 'template') {
      if (closing) {
        if (current && depth === 0) { templates.push(current); current = null; }
        else if (current) depth--;
        // A </template> with nothing open is not harmless: wherever these
        // templates are inlined into a page's own <template>, it would close
        // that one early and let what follows out as live markup.
        else push(line, 'template-outside-block', '</template> with no <template data-template> open — it would close whatever template the templates are carried in');
        continue;
      }
      if (current) { push(line, 'template-forbidden-tag', '<template> inside a template — one level of templates, one per template'); depth++; continue; }
      const attrs = attrsOf(m[3]);
      const id = attrs.find((a) => a.name === 'data-template')?.value;
      const face = attrs.find((a) => a.name === 'data-face')?.value;
      const badFace = parseFaceLayout(face).bad;
      if (badFace.length) push(line, 'template-face', `data-face has unrecognised values: ${badFace.join(' ')}`);
      if (id === undefined) { push(line, 'template-outside-block', '<template> without data-template — every template is a template, named by data-template'); }
      else if (!NAME_RE.test(id)) push(line, 'template-id', `data-template="${id}" — a lowercase word: letters, digits and -, starting with a letter`);
      current = { id: id ?? '', title: attrs.find((a) => a.name === 'data-title')?.value || id || '', slots: [], line, bleed: false };
      depth = 0;
      el = 0;
      strayed = false;
      continue;
    }
    if (!current) {
      // the opening tag is the finding; its closing tag is the same one
      if (!closing) stray(line, `<${tag}> outside a <template data-template> block — everything in templates.html sits inside one`);
      continue;
    }
    if (closing) { el = Math.max(0, el - 1); continue; }
    if (FORBIDDEN_TAGS.has(tag)) push(line, 'template-forbidden-tag', `<${tag}> is refused in a template — a template is inert structure: no script, style, frames or embedded documents`);
    for (const a of attrsOf(m[3].replace(/\/\s*$/, ''))) {
      if (/^on/.test(a.name)) push(line, 'template-forbidden-attr', `${a.name}= on <${tag}> is refused — a template runs nothing`);
      else if (a.name === 'srcdoc') push(line, 'template-forbidden-attr', `srcdoc on <${tag}> is refused — a template embeds no document`);
      else if (/^javascript:/i.test(urlSeen(a.value))) push(line, 'template-javascript-url', `${a.name}="${a.value}" on <${tag}> is a javascript: URL — refused`);
      else if (REF_ATTRS.has(a.name) && a.value && !a.value.startsWith('#')) {
        push(line, 'template-reference', `${a.name}="${a.value}" on <${tag}> — a template carries structure only; put art in design-system.css (url(assets/…)), where it resolves inside the package`);
      }
    }
    const attrs = attrsOf(m[3]);
    const slot = attrs.find((a) => a.name === 'data-slot');
    if (slot) {
      if (!NAME_RE.test(slot.value)) push(line, 'slot-name', `data-slot="${slot.value}" in ${current.id} — a lowercase word: letters, digits and -, starting with a letter (a slide writes it)`);
      else if (current.slots.some((s) => s.name === slot.value)) push(line, 'slot-repeated', `slot "${slot.value}" appears twice in ${current.id} — a slot name is one place in a template`);
      const isDefault = attrs.some((a) => a.name === 'data-slot-default');
      if (isDefault && current.slots.some((s) => s.default)) push(line, 'slot-default-twice', `${current.id} has more than one data-slot-default — unslotted content can land in one place only`);
      current.slots.push({
        name: slot.value,
        hint: attrs.find((a) => a.name === 'data-slot-hint')?.value ?? '',
        required: attrs.some((a) => a.name === 'data-slot-required'),
        default: isDefault,
      });
    }
    // data-ds-bleed: the element whose background art fills the screen, not
    // just the stage (SPEC DESIGN_SYSTEMS) — the template's own root, and one
    if (attrs.some((a) => a.name === 'data-ds-bleed')) {
      if (el !== 0) push(line, 'bleed-placement', `data-ds-bleed on <${tag}> in ${current.id} — it marks the template's top-level element, whose background is the slide's art`);
      else if (current.bleed) push(line, 'bleed-twice', `${current.id} marks data-ds-bleed twice — one element's art bleeds`);
      current.bleed = true;
    }
    if (selfClosing || VOID.has(tag)) continue;
    el++;
  }
  const tail = text.slice(last);
  if (current) push(current.line, 'template-outside-block', `<template data-template="${current.id}"> is never closed`);
  else if (tail.trim()) stray(lineAt(text, last + tail.search(/\S/)), 'text outside a <template data-template> block — everything in templates.html sits inside one');
  const seen = new Map();
  for (const l of templates) {
    if (!l.id) continue;
    if (seen.has(l.id)) push(l.line, 'template-duplicate', `data-template="${l.id}" is defined twice (lines ${seen.get(l.id)} and ${l.line}) — a template id names one template`);
    else seen.set(l.id, l.line);
  }
  return { templates, problems };
}

/** Everything wrong with a templates file, each `{ line, rule, msg }`. */
export function templateProblems(html) {
  return walkTemplates(html).problems;
}

// ── SVG assets ─────────────────────────────────────────────────────────────

/** An SVG is a document that can run script: none, no handlers, nothing outside it. */
export function svgProblems(svg) {
  const text = String(svg ?? '');
  const problems = [];
  for (const m of text.matchAll(/<\s*script\b/gi)) problems.push({ line: lineAt(text, m.index), rule: 'svg-script', msg: '<script> in an SVG asset is refused — an asset is a picture, not a program' });
  for (const m of text.matchAll(/<\s*foreignObject\b/gi)) problems.push({ line: lineAt(text, m.index), rule: 'svg-script', msg: '<foreignObject> in an SVG asset is refused — it embeds a document' });
  for (const m of text.matchAll(/<[A-Za-z][^>]*?\s(on[a-z]+)\s*=/gi)) problems.push({ line: lineAt(text, m.index), rule: 'svg-handler', msg: `${m[1]}= in an SVG asset is refused — an asset runs nothing` });
  for (const m of text.matchAll(/\s((?:xlink:)?href)\s*=\s*(["'])(.*?)\2/gi)) {
    const v = m[3].trim();
    if (v && !v.startsWith('#')) problems.push({ line: lineAt(text, m.index), rule: 'svg-external-href', msg: `${m[1]}="${v}" reaches outside the SVG — only #fragment references are allowed` });
  }
  return problems;
}

// ── the package ────────────────────────────────────────────────────────────

/** Files a package may hold that are neither its manifest, CSS, templates nor assets. */
const isPapers = (p) => /^(readme|license|licence|changelog|notice)(\.(md|txt))?$/i.test(p);

/**
 * Check a whole package. `pkg` is plain data:
 *   { manifest: <design-system.json text>,
 *     files: Map<relative path, { size, text? }> }  — every file in the package
 *     (the CSS, templates and every .svg must carry `text`).
 * Returns `{ ok, problems, warnings, summary }`. `problems` refuse the
 * package; `warnings` do not. Each is `{ file, line?, rule, msg }`.
 */
export function checkPackage(pkg) {
  const problems = [];
  const warnings = [];
  const files = pkg.files instanceof Map ? pkg.files : new Map(Object.entries(pkg.files ?? {}));
  const { manifest, problems: mp } = readManifest(pkg.manifest ?? '');
  problems.push(...mp);
  const summary = { name: manifest?.name ?? null, version: manifest?.version ?? null, apiVersion: manifest?.apiVersion ?? null, title: manifest?.title ?? null };
  if (!manifest) return { ok: false, problems, warnings, summary };

  // the prefix the CSS is held to — unknowable when neither a tokenPrefix nor
  // a valid name says it, and then that rule stands aside rather than holding
  // every token to a nonsense prefix
  const prefixKnown = (typeof manifest.tokenPrefix === 'string' && /^--[a-z][a-z0-9-]*-$/.test(manifest.tokenPrefix))
    || (typeof manifest.name === 'string' && NAME_RE.test(manifest.name));
  const prefix = prefixKnown ? tokenPrefixOf(manifest) : null;
  const stylesPath = typeof manifest.styles === 'string' && !packagePathProblem(manifest.styles) ? manifest.styles : null;
  const templatesPath = typeof manifest.templates === 'string' && !packagePathProblem(manifest.templates) ? manifest.templates : null;

  let tokens = [];
  let stylesRead = false;
  const conventionNotes = [];
  if (stylesPath) {
    const f = files.get(stylesPath);
    if (!f) problems.push({ file: 'design-system.json', line: keyLine(pkg.manifest, 'styles'), rule: 'file-missing', msg: `styles names ${stylesPath}, which is not in the package` });
    else {
      stylesRead = true;
      const r = styleProblems(f.text ?? '', { file: stylesPath, prefix, files });
      problems.push(...r.problems);
      warnings.push(...r.warnings);
      tokens = r.tokens;
      summary.exceptions = r.exceptions;
      // the plain elements it styles, and which component each also is (SPEC DESIGN_SYSTEMS)
      summary.baseStyles = baseStyles(f.text ?? '');
    }
  }
  summary.tokens = [...new Set(tokens.filter((t) => prefix && t.name.startsWith(prefix)).map((t) => t.name))];
  // what each of them is set to (its first declaration): how check resolves an alias a slide reads to a colour
  summary.tokenValues = {};
  for (const t of tokens) if (prefix && t.name.startsWith(prefix) && !(t.name in summary.tokenValues)) summary.tokenValues[t.name] = t.value;
  summary.prefix = prefix;

  if (templatesPath) {
    const f = files.get(templatesPath);
    if (!f) problems.push({ file: 'design-system.json', line: keyLine(pkg.manifest, 'templates'), rule: 'file-missing', msg: `templates names ${templatesPath}, which is not in the package` });
    else {
      const { templates, problems: lp } = walkTemplates(f.text ?? '');
      problems.push(...lp.map((p) => ({ file: templatesPath, ...p })));
      summary.templates = templates.map(({ id, title, slots }) => ({ id, title, slots }));
      // a part named off the convention: said, never refused
      for (const t of templates) {
        for (const slot of t.slots) {
          const miss = conventionalMiss(slot);
          if (miss) conventionNotes.push({ file: templatesPath, line: t.line, rule: 'slot-name-conventional', msg: `${t.id}: the slot "${slot.name}" (hint ${slot.hint}) is a ${miss.part}; the conventional name for this part is "${miss.part}", which keeps its content when a slide switches between design systems` });
        }
      }
    }
  }

  const declared = new Set(tokens.map((t) => t.name));
  // a palette is held to the stylesheet only when there was one to read
  (stylesRead && Array.isArray(manifest.palette) ? manifest.palette : []).forEach((p, i) => {
    if (p && typeof p.token === 'string' && !declared.has(p.token)) {
      problems.push({ file: 'design-system.json', line: keyLine(pkg.manifest, 'palette'), rule: 'palette-undefined', msg: `palette[${i}] "${p.label ?? ''}" names ${p.token}, which ${stylesPath ?? 'the stylesheet'} never defines` });
    }
  });

  // ── a palette of scales, and the themes drawn from it (SPEC BRAND_PALETTE)
  const notes = [];
  let drawnThemes = [];   // each brand theme's block, for the drawing rules below
  const scaled = manifest.palette && typeof manifest.palette === 'object' && !Array.isArray(manifest.palette);
  if (scaled && prefix && !mp.some((p) => p.rule === 'api-too-new')) {
    const read = readScales(manifest.palette);
    const atKey = (key) => (p) => ({ file: 'design-system.json', line: keyLine(pkg.manifest, key), ...p });
    problems.push(...read.problems.map(atKey('palette')));
    notes.push(...read.notes.map(atKey('palette')));
    if (!read.problems.length) {
      // the manifest is the one source of a swatch: the stylesheet reads it, never redefines it
      const swatch = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(${Object.keys(read.scales).join('|')})-(${WEIGHTS.join('|')})$`);
      for (const t of tokens) {
        if (swatch.test(t.name)) problems.push({ file: stylesPath, line: t.line, rule: 'palette-redefined', msg: `${t.name} is a swatch of the palette — the server defines it from design-system.json; read it with var(), never redefine it here` });
      }
      // roles too: the theme sets them, the stylesheet only reads them (SPEC DESIGN_SYSTEM_ROLES)
      // false: declared but malformed (already said), so the themes are not also told they have none
      const rolesBroken = mp.some((p) => p.rule === 'manifest-field' && /^(?:roles|contract)\b/.test(p.msg));
      const roles = rolesBroken ? false
        : manifest.roles && typeof manifest.roles === 'object' && !Array.isArray(manifest.roles) ? manifest.roles : null;
      const contract = roles && manifest.contract && typeof manifest.contract === 'object' ? manifest.contract : null;
      if (roles) {
        const named = new Set(Object.keys(roles).map((id) => roleToken(prefix, id)));
        for (const t of tokens) {
          if (named.has(t.name)) problems.push({ file: stylesPath, line: t.line, rule: 'role-redefined', msg: `${t.name} is a role — each theme sets it from design-system.json; read it with var(), never define it here` });
        }
      }
      const shipped = new Set(pkg.shippedThemes ?? []);
      const ex = expandThemes(read, Array.isArray(manifest.themes) ? manifest.themes : [], prefix, { roles, contract });
      problems.push(...ex.problems.map(atKey('themes')));
      notes.push(...ex.notes.map(atKey('themes')));
      drawnThemes = ex.themes.map((t) => ({ name: t.name, css: t.css }));
      for (const t of ex.themes) {
        if (shipped.has(t.name)) problems.push({ file: 'design-system.json', line: keyLine(pkg.manifest, 'themes'), rule: 'theme-name', msg: `themes: "${t.name}" is a theme decklight ships — a brand theme takes a name of its own` });
      }
      // a recommended theme from outside, held to the palette it is recommended for
      for (const [name, css] of Object.entries(pkg.recommendedThemeCss ?? {})) {
        const off = offPaletteTokens(read.scales, parseThemeTokens(css));
        if (off.length) {
          warnings.push({ file: 'design-system.json', line: keyLine(pkg.manifest, 'recommendedThemes'), rule: 'recommended-off-palette',
            msg: `recommends ${name}, whose ${off.slice(0, 4).map((o) => `${o.token} ${o.value} (nearest ${o.nearest})`).join(', ')}${off.length > 4 ? ` and ${off.length - 4} more` : ''} ${off.length === 1 ? 'is' : 'are'} not in the palette` });
        }
      }
      summary.brand = {
        neutral: read.neutral,
        palette: paletteEntries(read.scales, prefix),
        scales: Object.values(read.scales).map((sc) => ({ name: sc.name, label: sc.label, role: sc.role, derived: sc.derived })),
        themes: ex.themes.map((t) => ({ name: t.name, title: t.title ?? t.name, mode: t.mode, css: t.css, refs: t.refs, stated: t.stated, chosen: t.chosen,
          ...(roles ? { roleRefs: t.roleRefs, roleValues: t.roleValues, tokens: t.tokens, viaRole: t.viaRole } : {}) })),
        ...(roles ? {
          roles: Object.entries(roles).map(([id, r]) => ({ id, label: r.label, group: r.group ?? 'Roles', token: roleToken(prefix, id) })),
          contract: contract ?? {},
        } : {}),
      };
      // a package with roles colours its components through them, and only them
      if (roles && ex.themes.length) {
        const first = ex.themes[0];
        const ctx = { prefix, scales: read.scales, roles, contractHex: first.tokens };
        const say = (file, line, off) => warnings.push({ file, line, rule: 'component-off-role',
          msg: `${off.map((o) => `${o.name}${o.kind === 'contract' ? ' (a theme-contract token)' : o.kind === 'swatch' ? ' (a swatch)' : ''}`
            + ` (nearest role ${(o.kind === 'contract' && contract && Object.entries(contract).find(([t]) => t === o.name)?.[1]) || nearestRole(first.roleValues, o.hex) || '?'})`).join(', ')}`
            + ` — a component colours through the design system's roles, so every theme recolours it; read a role, var(${roleToken(prefix, '<role>')})` });
        if (stylesRead) {
          const css = files.get(stylesPath).text ?? '';
          const bare = css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
          for (const rule of bare.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
            let at = rule.index + rule[1].length + 1;
            for (const decl of rule[2].split(';')) {
              const m = /^\s*(--[A-Za-z0-9_-]+|[a-z-]+)\s*:\s*([\s\S]*?)\s*$/i.exec(decl);
              if (m) {
                const off = offRoleColours(m[2], ctx);
                if (off.length) say(stylesPath, lineAt(css, at + decl.search(/\S/)), off);
              }
              at += decl.length + 1;
            }
          }
        }
        const tf = templatesPath && files.get(templatesPath);
        if (tf) {
          const html = tf.text ?? '';
          for (const a of html.matchAll(/\s(style|fill|stroke|color|stop-color|bgcolor)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
            const off = offRoleColours(a[2] ?? a[3], ctx);
            if (off.length) say(templatesPath, lineAt(html, a.index + 1), off);
          }
        }
      }
    }
  }
  // ── its drawing rules: the package keeps to what it holds decks to (SPEC DESIGN_SYSTEM_RULES)
  const rules = rulesOf(manifest);
  summary.rules = rules;
  if (rules) {
    const tf = templatesPath && files.get(templatesPath);
    problems.push(...rulesPackageProblems(rules, {
      who: manifest.name ?? 'the design system',
      styles: stylesRead ? { file: stylesPath, text: files.get(stylesPath).text ?? '' } : null,
      templates: tf ? { file: templatesPath, text: tf.text ?? '' } : null,
      themes: drawnThemes,
      manifestLine: (key) => keyLine(pkg.manifest, key),
    }));
  }
  notes.push(...conventionNotes);
  summary.notes = notes;

  const assets = [];
  for (const [path, f] of files) {
    // the stylesheet and templates the manifest names — or, when it names them
    // wrongly, the conventional files; either way not assets, and already said
    if (path === 'design-system.json' || path === stylesPath || path === templatesPath) continue;
    if (((!stylesPath || !files.has(stylesPath)) && path === 'design-system.css')
      || ((!templatesPath || !files.has(templatesPath)) && path === 'templates.html')) continue;
    if (path.split('/').some((seg) => seg.startsWith('.'))) continue;   // never served — dotfiles are not the package
    if (!path.includes('/') && isPapers(path)) continue;
    const e = ext(path);
    if (!ASSET_EXTENSIONS.includes(e)) {
      problems.push({ file: path, rule: 'asset-extension', msg: `.${e || '(none)'} is not an asset a design system may carry — ${ASSET_EXTENSIONS.join(', ')}` });
      continue;
    }
    assets.push({ path, ext: e, size: f.size ?? 0 });
    if ((f.size ?? 0) > ASSET_WARN_BYTES) {
      warnings.push({ file: path, rule: 'asset-size', msg: `${(f.size / 1024 / 1024).toFixed(1)} MB — over the ${ASSET_WARN_BYTES / 1024 / 1024} MB a deck should carry per asset; every deck using it pays for it on load` });
    }
    if (e === 'svg') problems.push(...svgProblems(f.text ?? '').map((p) => ({ file: path, ...p })));
  }
  summary.assets = assets;
  summary.palette = Array.isArray(manifest.palette) ? manifest.palette.length
    : summary.brand ? `${summary.brand.scales.length} colours, ${summary.brand.palette.length} swatches${summary.brand.palette.some((e) => e.derived) ? ` (${summary.brand.palette.filter((e) => e.derived).length} derived)` : ''}` : 0;
  summary.recommendedThemes = manifest.recommendedThemes ?? [];
  summary.recommendedFonts = manifest.recommendedFonts ?? [];

  // every name a migration renamed is gone from this version, every successor
  // here (SPEC DESIGN_SYSTEM_MIGRATIONS) — held only once the files they are
  // read from were readable, and the shape itself passed
  if (manifest.migrations !== undefined && stylesRead && !mp.some((p) => p.rule === 'migration')) {
    const css = files.get(stylesPath)?.text ?? '';
    const templatesText = (templatesPath && files.get(templatesPath)?.text) || '';
    const classes = new Set();
    for (const c of css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{[^{}]*\}/g, '{}').matchAll(/\.(-?[A-Za-z_][A-Za-z0-9_-]*)/g)) classes.add(c[1]);
    for (const a of templatesText.matchAll(/\bclass\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) for (const c of (a[1] ?? a[2]).split(/\s+/)) if (c) classes.add(c);
    const roleIds = isObjLike(manifest.roles) ? Object.keys(manifest.roles) : [];
    const has = {
      roles: new Set(roleIds),
      tokens: new Set([...summary.tokens, ...(summary.brand?.palette ?? []).map((e) => e.token), ...roleIds.map((id) => roleToken(prefix ?? '', id))]),
      classes,
      themes: new Set([...(summary.brand?.themes ?? []).map((t) => t.name), ...(Array.isArray(manifest.recommendedThemes) ? manifest.recommendedThemes.map((t) => String(t).split('@')[0]) : [])]),
    };
    for (const p of migrationNameProblems(manifest, has)) problems.push({ file: 'design-system.json', line: keyLine(pkg.manifest, 'migrations'), rule: 'migration', msg: p.msg });
  }
  summary.migrations = migrationsOf(manifest).map((m) => ({ version: m.version, skill: m.skill, renames: RENAME_KINDS.reduce((n, k) => n + Object.keys(m[k]).length, 0) }));
  return { ok: problems.length === 0, problems, warnings, summary };
}
