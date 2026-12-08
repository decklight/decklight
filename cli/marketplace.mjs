#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// decklight marketplace — register catalogs; never fetch unless asked to.
//
//   decklight marketplace add    <owner/repo | git url | path> [--name x]
//   decklight marketplace list
//   decklight marketplace update <name> [--branch <ref>]
//   decklight marketplace outdated [<name>] [--json]
//   decklight marketplace auto-check [on|off]
//   decklight marketplace remove <name>
//
// A marketplace is a git repo (or a local directory) with
// `.decklight/marketplace.json` at its root, mirroring Claude Code's layout
// (MARKETPLACE.md MARKETPLACES). Registration lives under `~/.decklight/`:
// one registry file (`marketplaces.json`) plus a `marketplaces/` directory
// holding, per marketplace, its cached manifest (`<name>.json`) and the
// CHECKOUT that manifest came with (`<name>/`) — the boring layout the engine
// wizard shares.
//
// A remote marketplace is read by CLONING it (MARKETPLACES#CLONE), never by
// fetching one file at a time off a raw-content host. That is what lets a
// private marketplace work at all — a clone uses the caller's own git
// credentials, an anonymous fetch has none — and it is also what makes an
// entry's files provably come from the same commit as the manifest that
// offered them.
//
// The invariant this module exists to keep (SPEC MARKETPLACE_REGISTRY): the
// network is touched ONLY by an explicit `add`, `update` or `outdated` of a
// remote source — and `outdated` only asks where a ref points (`git
// ls-remote`), it fetches no file. Registering is a filesystem write; `list` reads only the cache;
// installing an entry reads the checkout; nothing on the deck-load or
// presenting path imports this module at all. A deck on conference wifi, on a
// plane, or air-gapped behaves identically to one at a desk, marketplace or
// no marketplace.

import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
// The registry is the file that says which marketplaces exist at all. A
// truncate interrupted halfway leaves JSON that no longer parses, and
// loadRegistry rightly refuses to guess at it — so the write is a rename.
import { writeFileAtomic } from '../tools/atomic-write.mjs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { argReader, isMain } from '../tools/args.mjs';
import { oneline } from './git.mjs';

export const MANIFEST_PATH = '.decklight/marketplace.json';
/** A group heading, not a description. */
const MAX_TITLE = 60;

export const NAME_RE = /^[A-Za-z0-9_-]+$/;

/**
 * Every kind of entry this decklight recognises, and how you install one.
 *
 * It lives here rather than in units.mjs because this module owns the manifest
 * vocabulary and units.mjs is the layer above it — the other direction would
 * be a cycle. A `null` hint means the kind is real but nothing installs it
 * here yet, which `marketplace list` prints as its own state: "not yet" and
 * "typo" must not look alike.
 */
export const INSTALL_HINT = {
  theme: 'decklight theme add <name@marketplace> <deck>',
  plugin: 'decklight library add plugin <name>',
  skill: 'decklight library add skill <name>',
  importer: 'decklight library add importer <name>',
  engine: 'decklight library add engine <name>',  // ENGINE_UNITS — the wizard then configures it
  agent: 'decklight library add agent <name>',    // AGENT_UNITS — a descriptor, never code
  transform: 'decklight library add transform <name>',  // EXTENSIONS#LOADER — installs; bundle --transform <name> runs it
  voice: 'decklight library add voice <name>',
  'publish-target': null,
  // DESIGN_SYSTEMS: a deck REFERENCES one — nothing is installed into the library
  'design-system': 'decklight design-system add <name@marketplace> <deck>',
  // FONTS: the same — a deck references a font, its faces stay in the marketplace
  font: 'decklight font add <name@marketplace> <deck>',
};

export const KNOWN_TYPES = Object.keys(INSTALL_HINT);

/** The catalog every install registers, and no install ever fetches. */
export const FIRST_PARTY = { name: 'decklight', source: 'decklight/decklight-plugins-official' };

/** A failure with a message for a human — the mains print it, never a stack. */
export class MarketplaceError extends Error {}

// ── where everything lives ─────────────────────────────────────────────────

/** The decklight config home (ENGINES decided `~/.decklight/`). */
export const configHome = (env = process.env) =>
  env.DECKLIGHT_HOME || join(homedir(), '.decklight');

const registryPath = (home) => join(home, 'marketplaces.json');
const cachePath = (home, name) => join(home, 'marketplaces', `${name}.json`);

/**
 * The CHECKOUT a remote marketplace keeps beside its cached manifest
 * (MARKETPLACES#CLONE): `~/.decklight/marketplaces/<name>/`, the working tree
 * of the shallow clone `add`/`update` made, with its `.git` removed.
 *
 * It exists because an entry's `source` is repo-relative, and the two ways to
 * turn that into bytes are not equivalent. A second unauthenticated fetch of
 * `raw.githubusercontent.com` cannot see a private repo at all, and reads a
 * ref that may have moved since the manifest was read; a file in the checkout
 * came from the same clone as the manifest, over the caller's own git
 * credentials. So the clone is what an install reads, and the network is not
 * on the install path at all.
 *
 * A LOCAL marketplace has none — its directory already is the checkout, and
 * copying somebody's working tree into the config home would give them a stale
 * second copy of files they are editing.
 */
export const checkoutPath = (home, name) => join(home, 'marketplaces', name);

// ── entry versions (#616) ──────────────────────────────────────────────────
//
// An entry may carry its own semver `version` — every kind, a theme or a skill
// with no code at all as much as a transform — the way a Claude Code plugin
// does. It is a CATALOG/INSTALL fact: what an install took, and whether the
// catalog now offers something newer. Not `apiVersion` (the calling
// convention a code entry needs, SPEC UNIT_COMPAT) and not decklight's own
// package version.

// SEMVER_RE and semverCompare live in shared/semver.mjs — pure, so the
// design-system format (shared/design-system-format.mjs) shares them without
// importing this module's filesystem and git — and are re-exported here.
export { SEMVER_RE, semverCompare } from '../shared/semver.mjs';
import { SEMVER_RE, semverCompare } from '../shared/semver.mjs';

/**
 * What was installed from which catalog, at which version and commit:
 * `~/.decklight/installed.json`, one record per `type:name@marketplace`.
 * Written by every kind's `add` (themes included — `theme add` marks the
 * theme in a deck, and the ledger is what remembers the version it marked);
 * read by `marketplace list` and `update` to say what is newer. Decks are
 * never read or written here: the update path is the installed unit.
 */
const ledgerPath = (home) => join(home, 'installed.json');
const ledgerKey = (type, name, marketplace) => `${type}:${name}@${marketplace}`;

/** The install ledger — `{ installs: { key: record } }`, empty when there is none. */
export function loadLedger(home = configHome()) {
  try {
    const j = JSON.parse(readFileSync(ledgerPath(home), 'utf8'));
    return { installs: j && typeof j.installs === 'object' && j.installs ? j.installs : {} };
  } catch { return { installs: {} }; }
}

/**
 * Record an install: the entry's catalog `version` (null when it carries
 * none) and the marketplace `commit` its files came from. Re-running an
 * `add` overwrites the record — that is how taking a newer version is noted.
 */
export function recordInstall({ type, name, marketplace, version = null, commit = null }, home = configHome(), now = Date.now()) {
  const ledger = loadLedger(home);
  ledger.installs[ledgerKey(type, name, marketplace)] = {
    type, name, marketplace, version: version ?? null, commit: commit ?? null, at: new Date(now).toISOString(),
  };
  mkdirSync(home, { recursive: true });
  writeFileAtomic(ledgerPath(home), `${JSON.stringify(ledger, null, 2)}\n`);
  return ledger.installs[ledgerKey(type, name, marketplace)];
}

/** Drop an install's record — `remove` of the installed unit. */
export function forgetInstall({ type, name, marketplace = null }, home = configHome()) {
  const ledger = loadLedger(home);
  let dropped = 0;
  for (const [k, r] of Object.entries(ledger.installs)) {
    if (r.type === type && r.name === name && (!marketplace || r.marketplace === marketplace)) { delete ledger.installs[k]; dropped++; }
  }
  if (dropped) writeFileAtomic(ledgerPath(home), `${JSON.stringify(ledger, null, 2)}\n`);
  return dropped;
}

/** The command that takes `qualified` again, for its kind. */
export function reinstallHint(type, qualified) {
  const how = INSTALL_HINT[type];
  if (!how) return null;
  return how.replace(/<name@marketplace>|<name>/, qualified);
}

/**
 * Installed entries whose catalog now offers a NEWER version, from the cached
 * catalogs alone: `[{ qualified, type, from, to, how }]` — `from` null for an
 * install recorded before its entry carried a version. `only` narrows it to
 * one marketplace.
 */
export function newerThanInstalled(home = configHome(), only = null) {
  const out = [];
  for (const r of Object.values(loadLedger(home).installs)) {
    if (only && r.marketplace !== only) continue;
    const cat = loadCatalog(r.marketplace, home);
    const entry = cat?.ok ? cat.manifest.entries.find((e) => e.name === r.name && e.type === r.type) : null;
    if (!entry?.version) continue;
    if (r.version && !(semverCompare(entry.version, r.version) > 0)) continue;
    const qualified = `${r.name}@${r.marketplace}`;
    out.push({ qualified, type: r.type, from: r.version ?? null, to: entry.version, how: reinstallHint(r.type, qualified) });
  }
  return out.sort((a, b) => a.qualified.localeCompare(b.qualified));
}

export function loadRegistry(home = configHome()) {
  const p = registryPath(home);
  if (!existsSync(p)) return { version: 1, marketplaces: {} };
  try {
    const data = JSON.parse(readFileSync(p, 'utf8'));
    return { version: 1, marketplaces: {}, ...data };
  } catch (e) {
    throw new MarketplaceError(`${p} is not valid JSON (${parseMsg(e)}) — fix or delete it`);
  }
}

export function saveRegistry(reg, home = configHome()) {
  mkdirSync(join(home, 'marketplaces'), { recursive: true });
  writeFileAtomic(registryPath(home), JSON.stringify(reg, null, 2) + '\n');
}

/**
 * Register the first-party marketplace on first run — REGISTERED, not
 * fetched: this writes two files and touches nothing else, so first run
 * offline is silent and instant. First run means "no registry file yet";
 * once one exists this never fires again, so removing the first-party
 * marketplace is respected rather than undone on the next command.
 */
export function ensureFirstPartyRegistered(home = configHome()) {
  if (existsSync(registryPath(home))) return false;
  saveRegistry({
    version: 1,
    marketplaces: { [FIRST_PARTY.name]: { source: FIRST_PARTY.source, firstParty: true } },
  }, home);
  return true;
}

// ── the manifest, validated with line numbers ──────────────────────────────

/** "Unexpected token } in JSON at position 47" minus the part we say better. */
const parseMsg = (e) => String(e.message)
  .replace(/ in JSON.*$/, '')
  .replace(/,\s*(?:\.\.\.)?"[\s\S]*"(?:\.\.\.)? is not valid JSON$/, '')
  .replace(/^JSON\.parse: /, '');

const lineAt = (raw, idx) => raw.slice(0, idx).split('\n').length;

// V8's snippet-style parse error ('Unexpected token X, ..."<context>"... is
// not valid JSON') carries no position — but the context starts a fixed 10
// characters before the error, so finding the snippet in the raw text
// recovers it. The other two message forms name the position outright.
const V8_SNIPPET_BEFORE = 10;

/** The line a JSON.parse SyntaxError points at, from any V8 message form. */
export function parseErrorLine(raw, e) {
  const lc = /line (\d+) column \d+/.exec(e.message);
  if (lc) return Number(lc[1]);
  const pos = /position (\d+)/.exec(e.message);
  if (pos) return lineAt(raw, Number(pos[1]));
  const snip = /^Unexpected token '(.*?)', (\.\.\.)?"([\s\S]*)"(?:\.\.\.)? is not valid JSON$/.exec(e.message);
  if (snip) {
    const [, token, clipped, escaped] = snip;
    const context = escaped.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\\\/g, '\\');
    const start = raw.indexOf(context.slice(0, V8_SNIPPET_BEFORE + 2));
    if (start >= 0) {
      const offset = clipped ? V8_SNIPPET_BEFORE : Math.max(0, context.indexOf(token));
      return lineAt(raw, start + offset);
    }
  }
  return 1;
}

/**
 * Path → line for every key and array element in a VALID JSON text
 * (`entries[2].type` → the line that key sits on), so a field error can name
 * the line the way a parse error does. Only ever called after JSON.parse
 * succeeded, which is what keeps this walk simple.
 */
export function jsonLineMap(raw) {
  const lines = new Map();
  let i = 0;
  const ws = () => { while (i < raw.length && /\s/.test(raw[i])) i++; };
  const str = () => {
    const s = i; i++;
    while (raw[i] !== '"') i += raw[i] === '\\' ? 2 : 1;
    i++;
    return JSON.parse(raw.slice(s, i));
  };
  const value = (path) => {
    ws();
    const c = raw[i];
    if (c === '{') {
      i++; ws();
      if (raw[i] === '}') { i++; return; }
      for (;;) {
        ws();
        const keyStart = i;
        const key = str();
        const p = path ? `${path}.${key}` : key;
        lines.set(p, lineAt(raw, keyStart));
        ws(); i++; // the ':'
        value(p);
        ws();
        if (raw[i] === ',') { i++; continue; }
        i++; return; // '}'
      }
    }
    if (c === '[') {
      i++; ws();
      if (raw[i] === ']') { i++; return; }
      for (let idx = 0; ; idx++) {
        ws();
        lines.set(`${path}[${idx}]`, lineAt(raw, i));
        value(`${path}[${idx}]`);
        ws();
        if (raw[i] === ',') { i++; continue; }
        i++; return; // ']'
      }
    }
    if (c === '"') { str(); return; }
    while (i < raw.length && !/[\s,\]}]/.test(raw[i])) i++; // number/true/false/null
  };
  try { value(''); } catch { /* a walk bug never outranks the real report */ }
  return lines;
}

/**
 * The extra fields a given kind of entry must carry (`UNITS`).
 *
 * A type NOT in this table is accepted rather than refused, and that is
 * deliberate: a catalog is a file someone else wrote, quite possibly against a
 * newer decklight than the one reading it, and rejecting a manifest wholesale
 * because one entry names a kind we have not shipped yet would make every
 * catalog un-addable the day it adds an entry. The unknown kind is surfaced by
 * `marketplace list` instead, where it is information rather than a wall.
 */
/**
 * The build-time transform invocation contract's own version (SPEC
 * `UNIT_COMPAT`, `OPEN` 2 in MARKETPLACE.md).
 *
 * Deliberately NOT decklight's package version: `src/core/engine.js` has been
 * split apart repeatedly (four modules pulled out in #147 alone) without that
 * ever being a promise to anyone outside the repo, so checking a transform's
 * compatibility against decklight's package.json would tie every installed
 * extension to churn it never touches. This number instead tracks only the
 * narrow "HTML in, HTML out" calling convention `EXTENSIONS#TRANSFORMS`
 * declares, and moves the way `CAST_FORMAT`'s `decklightCast` does: additive
 * only, bumped only when that calling convention itself would break an
 * existing transform, never for an internal reorganisation. A transform
 * declares the lowest version it needs; this decklight is compatible with
 * anything at or below `TRANSFORM_API_VERSION`.
 */
export const TRANSFORM_API_VERSION = 1;

/**
 * The import-adapter invocation contract's own version (SPEC
 * `EXTENSIONS_ADAPTERS`, `EXTENSIONS#ADAPTEREXEC`).
 *
 * A separate counter from `TRANSFORM_API_VERSION`, deliberately: the two are
 * different calling conventions (`html, opts → html` vs `bytes, opts →
 * html`) that will each grow a field on their own schedule, so sharing one
 * number would bump every installed transform's compatibility the day the
 * *importer* contract changed something a transform never touched — the same
 * churn-isolation argument `TRANSFORM_API_VERSION` itself makes against
 * decklight's own package version. Additive-only, the same way: bumped only
 * when the import-adapter calling convention itself would break an existing
 * adapter, never for an internal reorganisation.
 */
export const IMPORTER_API_VERSION = 1;

/**
 * The speech-engine invocation contract's own version (SPEC `ENGINE_UNITS`,
 * `ENGINES#TTS`).
 *
 * A third counter beside the two above, for the third reason they are
 * separate: an engine's convention is not `input → string` at all. It is a
 * FACTORY — `opts → {name, voices, stylable, synth}` — and `synth` returns
 * audio plus a usage record rather than text, so the day either of the other
 * two grows a field, an engine's contract is untouched and must not be
 * invalidated along with them. Additive-only on the same terms: bumped only
 * when the factory or `synth` convention itself would break an installed
 * engine, never for an internal reorganisation of `tools/tts-engines.mjs`
 * (whose six built-ins are not units and are not versioned by this at all).
 */
export const ENGINE_API_VERSION = 1;

/**
 * What an installed engine's `capability` may say, and this decklight runs.
 *
 * `lipsync` joined `tts` with ENGINES#LIPSYNC: the loader's contract is the
 * same factory either way, and what differs is the PREREQUISITES an engine
 * declares (SPEC ENGINE_PREREQUISITES) — a binary and a checkout rather than
 * only a pasted key.
 */
export const ENGINE_CAPABILITIES = ['tts', 'lipsync'];

/**
 * The pin a code-carrying entry installs against (SPEC `UNIT_PINNING`): the
 * SHA-256 of the module file's bytes, lowercase hex, as `sha256sum` prints it
 * and `decklight library gate transform` emits it on success.
 *
 * Validated for SHAPE when present, like everything else in `ENTRY_SHAPES` —
 * but its ABSENCE is refused at install time (`cli/units.mjs`), not here.
 * Requiring it at the manifest level would invalidate a whole catalog over
 * one unpinned transform, costing its theme entries too — the same
 * blast-radius reasoning that leaves an unknown `type` accepted. The refusal
 * instead lands at the one moment the risk does: installing the executable
 * entry.
 */
const sha256Shape = (v) => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
  ? null
  : 'must be 64 lowercase hex characters — the SHA-256 of the module file\'s bytes (SPEC UNIT_PINNING)');

/**
 * A design system's `source` (SPEC DESIGN_SYSTEMS): a directory in the
 * marketplace's own repo. Not a URL — v1's package is a directory of files,
 * and the https escape hatch themes have (`theme-cache/`) caches one file —
 * and never outside the checkout.
 */
const designSystemSource = (v) => {
  if (typeof v !== 'string' || !v) return 'must be the package directory, relative to the marketplace, e.g. "systems/acme"';
  if (/^[a-z][a-z0-9+.-]*:/i.test(v)) return `"${v}" is a URL — a design system is a directory in the marketplace's repo (v1 has no https source: the cache holds single files, a package is many)`;
  if (v.startsWith('/') || v.startsWith('\\') || /^[A-Za-z]:/.test(v)) return `"${v}" is absolute — a source is relative to the marketplace`;
  if (v.split(/[\\/]/).includes('..')) return `"${v}" climbs out with .. — a design system lives inside its marketplace`;
  return null;
};

/** Fields a kind MAY carry, checked only when present — see `sha256Shape`. */
const ENTRY_SHAPES_OPTIONAL = {
  importer: { sha256: sha256Shape },
  // presence is the generic rule's ("missing — the repo-relative path…"); the
  // shape is checked here, so a missing source is said once, not twice
  'design-system': { source: designSystemSource },
  // a font package is a directory too (SPEC FONTS) — held to the same rule
  font: { source: (v) => designSystemSource(v)?.replace(/a design system/g, 'a font') ?? null },
  transform: { sha256: sha256Shape },
  // An engine entry wears one `type` for two jobs, and only one of them
  // carries code. `{name, type: 'engine', source, wizard}` DECLARES a wizard
  // for an engine decklight already ships (ENGINES#WIZARD) — it installs
  // nothing, so it has no contract version and no capability to name. An
  // engine UNIT (SPEC ENGINE_UNITS) is a module the loader runs, and needs
  // both. Requiring them here would invalidate every catalog of the first
  // kind, so they are shape-checked when present and their ABSENCE is
  // refused at install (`cli/units.mjs`) — exactly where `sha256`'s is, for
  // exactly the same blast-radius reason.
  engine: {
    sha256: sha256Shape,
    apiVersion: (v) => (Number.isInteger(v) && v >= 1
      ? null
      : 'must be a positive integer — the ENGINE_UNITS contract version this engine needs, not a decklight version'),
    capability: (v) => (typeof v === 'string' && /^[a-z][a-z0-9-]*$/.test(v)
      ? null
      : 'must name the affordance this engine answers for, e.g. "tts"'),
  },
};

const ENTRY_SHAPES = {
  // `import` has to name the adapter for a `.marp` file from the CACHE, with
  // no network — so which extensions an adapter claims is a fact the catalog
  // must carry, not something discoverable by installing it and looking.
  // `apiVersion` is the same shape-only check `transform` gets below, against
  // its own contract (SPEC EXTENSIONS_ADAPTERS) — an adapter is Node code
  // running an installed unit, exactly like a transform is.
  importer: {
    extensions: (v) => (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' && /^\.?[A-Za-z0-9]+$/.test(x))
      ? null
      : 'must be a non-empty array of file extensions the adapter reads, e.g. [".marp"]'),
    apiVersion: (v) => (Number.isInteger(v) && v >= 1
      ? null
      : 'must be a positive integer — the EXTENSIONS_ADAPTERS contract version this adapter needs, not a decklight version'),
  },
  // A transform is Node code, so it declares the invocation-contract version
  // it needs rather than pinning decklight's own package version (OPEN 2) —
  // see TRANSFORM_API_VERSION above. Any positive integer validates here
  // regardless of what THIS decklight currently implements: a catalog written
  // against a newer contract must stay addable, the same reasoning that
  // leaves an unknown `type` accepted rather than refused (below).
  transform: {
    apiVersion: (v) => (Number.isInteger(v) && v >= 1
      ? null
      : 'must be a positive integer — the EXTENSIONS#TRANSFORMS contract version this transform needs, not a decklight version'),
  },
  // A design system names the format version it needs (SPEC DESIGN_SYSTEMS,
  // DESIGN_SYSTEM_API_VERSION) — shape only here, like a transform's: a
  // catalog written for a newer decklight still validates, and the entry is
  // what says "needs a newer decklight" when a deck reaches for it.
  'design-system': {
    apiVersion: (v) => (Number.isInteger(v) && v >= 1
      ? null
      : 'must be a positive integer — the design-system format version this package needs, not a decklight version'),
  },
  font: {
    apiVersion: (v) => (Number.isInteger(v) && v >= 1
      ? null
      : 'must be a positive integer — the font format version this package needs, not a decklight version'),
  },
  // An agent entry is a DESCRIPTOR (SPEC AGENT_UNITS): the binary you already
  // installed, and the argv of its headless mode. Deliberately not code — the
  // three shapes the built-in roster already covers (`-p …`, `exec
  // --sandbox workspace-write …`, `run -t …`) are a small closed vocabulary a template
  // expresses completely, so teaching decklight a new agent never means
  // downloading and running someone's module (which is why `agent` is in
  // REFERENCE_ONLY below and carries no `sha256`).
  agent: {
    bin: (v) => (typeof v === 'string' && /^[A-Za-z0-9][\w.-]*$/.test(v)
      ? null
      : "must be the agent's executable name, e.g. \"claude\" — a bare command, never a path or a shell line"),
    args: (v) => (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')
      ? (v.some((x) => x.includes('{prompt}'))
        ? null
        : 'must include {prompt} in one of its arguments — otherwise the agent is handed no instruction')
      : 'must be the argv of the agent\'s headless mode, as an array of strings, e.g. ["-p", "{prompt}"]'),
  },
  // A voice entry is a POINTER (SPEC VOICE_UNITS): which engine, and which of
  // that engine's voices. Both are needed for the roster to be filtered to the
  // engine actually running — a reference to an ElevenLabs voice is not an
  // answer when the bridge is speaking piper.
  voice: {
    engine: (v) => (typeof v === 'string' && /^[a-z][a-z0-9-]*$/.test(v)
      ? null
      : 'must name the TTS engine the voice belongs to, e.g. "elevenlabs"'),
    voiceId: (v) => (typeof v === 'string' && v.trim()
      ? null
      : "must be the engine's own identifier for the voice"),
  },
};

/**
 * Kinds that NAME a thing rather than carrying it (SPEC VOICE_UNITS).
 *
 * A voice is distributed as a reference and never as a payload — no model
 * weights, no sample audio, nothing that reproduces a person offline. The
 * enforcement is this set, and it works by SUBTRACTION: an entry listed here
 * has no `source`, so the code path that fetches bytes is never entered and
 * there is no field through which a cloned voice could arrive.
 *
 * That is deliberately a shape, not an attestation. A `consent: true` field
 * would be one boolean an uploader types and nobody can check — the same
 * defeatable green mark the ingredients label refuses to print (SPEC
 * PRESENTING). Distributing only references puts the consent relationship
 * where it can actually be enforced and revoked: the provider account whose
 * terms governed the cloning, and which can unshare the voice.
 */
export const REFERENCE_ONLY = new Set(['voice', 'agent']);

function shapeErrors(entry, p, err) {
  // NOT an early return when a type declares no required fields: a kind can be
  // all-optional (`engine`, whose two fields are enforced at install instead —
  // ENTRY_SHAPES_OPTIONAL above), and bailing here would skip its shape checks
  // entirely, silently accepting `capability: 42`.
  for (const [field, check] of Object.entries(ENTRY_SHAPES[entry.type] ?? {})) {
    if (entry[field] === undefined) {
      err(`${p}.${field}`, `missing — ${entry.type} entries must declare it: ${check(undefined) ?? 'see UNITS'}`);
      continue;
    }
    const why = check(entry[field]);
    if (why) err(`${p}.${field}`, why);
  }
  for (const [field, check] of Object.entries(ENTRY_SHAPES_OPTIONAL[entry.type] ?? {})) {
    if (entry[field] === undefined) continue;
    const why = check(entry[field]);
    if (why) err(`${p}.${field}`, why);
  }
}

/**
 * Validate a manifest text. Returns `{ ok, manifest, errors }`; every error
 * carries the LINE and the FIELD it is about — a typo in somebody's catalog
 * is met with "line 7: entries[1].type — missing", never a stack trace.
 */
export function validateManifest(raw) {
  let data;
  try { data = JSON.parse(raw); } catch (e) {
    return { ok: false, manifest: null, errors: [{ line: parseErrorLine(raw, e), field: '(json)', msg: parseMsg(e) }] };
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { ok: false, manifest: null, errors: [{ line: 1, field: '(top level)', msg: 'must be a JSON object' }] };
  }
  const lines = jsonLineMap(raw);
  const errors = [];
  // a missing key has no line of its own; its container's line is the honest one
  const at = (path) => lines.get(path) ?? lines.get(path.replace(/\.[^.[\]]+$/, '')) ?? 1;
  const err = (path, msg) => errors.push({ line: at(path), field: path, msg });

  if (data.name === undefined) err('name', 'missing — the marketplace needs a name');
  else if (typeof data.name !== 'string' || !NAME_RE.test(data.name)) {
    err('name', `${JSON.stringify(data.name)} — letters, digits, - and _ only (it names every entry: entry@${typeof data.name === 'string' ? data.name : 'name'})`);
  }
  // `title` is the catalog's human name — what a theme picker draws as a group
  // heading, since `name` is kebab by construction and `decklight-confluent` is
  // an identifier rather than a word anyone says. Optional, and OLD DECKLIGHTS
  // IGNORE IT: unknown top-level keys already validate, so a catalog can add
  // one without waiting for anybody to upgrade.
  //
  // Loose on purpose — it is a display string, not an identifier — but not
  // unbounded: 60 characters is generous for a heading, and an empty one is a
  // refusal rather than a silently-empty attribute in somebody's deck.
  if (data.title !== undefined) {
    if (typeof data.title !== 'string' || !data.title.trim()) {
      err('title', 'must be the catalog\'s human name, e.g. "Confluent" — or left out entirely');
    } else if (data.title.trim().length > MAX_TITLE) {
      err('title', `${data.title.trim().length} characters — a group heading, not a description (max ${MAX_TITLE})`);
    }
  }
  if (data.entries === undefined) err('entries', 'missing — an array of { name, type, source, description? }');
  else if (!Array.isArray(data.entries)) err('entries', 'must be an array');
  else {
    const seen = new Map();
    data.entries.forEach((entry, idx) => {
      const p = `entries[${idx}]`;
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) { err(p, 'must be an object'); return; }
      if (entry.name === undefined) err(`${p}.name`, 'missing — the name an install asks for');
      else if (typeof entry.name !== 'string' || !NAME_RE.test(entry.name)) {
        err(`${p}.name`, `${JSON.stringify(entry.name)} — letters, digits, - and _ only`);
      } else if (seen.has(entry.name)) {
        err(`${p}.name`, `"${entry.name}" already used by entries[${seen.get(entry.name)}] — entry names are unique within a marketplace`);
      } else seen.set(entry.name, idx);
      if (entry.type === undefined) err(`${p}.type`, 'missing — what kind of thing this is (theme, skill, importer, engine, transform, …)');
      else if (typeof entry.type !== 'string' || !/^[a-z][a-z0-9-]*$/.test(entry.type)) {
        err(`${p}.type`, `${JSON.stringify(entry.type)} — a lowercase word (theme, skill, importer, engine, transform, …)`);
      } else shapeErrors(entry, p, err);
      if (REFERENCE_ONLY.has(entry.type)) {
        // Refused, not ignored. A `source` on a reference-only entry is the one
        // field through which a voice could arrive as bytes, and an ignored
        // field would let a catalog carry a model that merely never loads.
        if (entry.source !== undefined) {
          err(`${p}.source`, `a ${entry.type} entry names a ${entry.type}, it does not carry one`
            + ' — no source, no model, no sample (SPEC VOICE_UNITS)');
        }
      } else if (entry.source === undefined) {
        err(`${p}.source`, 'missing — the repo-relative path or URL the entry is fetched from');
      } else if (typeof entry.source !== 'string' || !entry.source) err(`${p}.source`, 'must be a non-empty string');
      if (entry.description !== undefined && typeof entry.description !== 'string') {
        err(`${p}.description`, 'must be a string');
      }
      // Optional — a catalog without versions is as valid as it always was —
      // and never "close enough": `v1.1` and `1.1` are refused, because the
      // answer to "is this newer than what I installed" needs real semver.
      if (entry.version !== undefined && (typeof entry.version !== 'string' || !SEMVER_RE.test(entry.version))) {
        err(`${p}.version`, `${JSON.stringify(entry.version)} — a semver version, major.minor.patch (e.g. "1.1.0"), no leading v`);
      }
    });
  }
  return { ok: errors.length === 0, manifest: errors.length ? null : data, errors };
}

// ── sources: owner/repo, git URL, local path ───────────────────────────────

/**
 * What kind of source a spec names. A path that exists always wins.
 *
 * `github` is a shorthand for a CLONE, not for a raw-content host: it carries
 * the owner and repo so a message can name the SSH form, and `cloneUrl` below
 * is what it is actually read through.
 */
export function classifySource(spec, { exists = existsSync } = {}) {
  const gh = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(spec);
  if (gh) return { kind: 'github', owner: gh[1], repo: gh[2], spec };
  // `file://` is a git transport like any other (a bare mirror on a share, a
  // fixture in a test) — and unlike a bare path, writing it means "clone this",
  // not "read this directory in place".
  if (/^(git@|ssh:\/\/|git:\/\/|file:\/\/|https?:\/\/)/.test(spec)) return { kind: 'git', url: spec, spec };
  if (/^[\w.-]+\/[\w.-]+$/.test(spec) && !spec.startsWith('.') && !exists(spec)) {
    const [owner, repo] = spec.split('/');
    return { kind: 'github', owner, repo, spec };
  }
  return { kind: 'local', root: resolve(spec), spec };
}

/**
 * What `add <spec>` is about to do, said before it does it — the in-deck door's
 * first ⏎ (SPEC DESIGN_SYSTEMS). Touches no network: it classifies the spec,
 * and for a local directory checks that the manifest is there, since that much
 * is free and saying it now beats saying it after a second ⏎.
 *
 * `base` is the directory a relative path is read against: the deck's, for
 * the door, where the CLI uses its cwd. A local spec comes back ABSOLUTE in
 * `spec`, because the registry keeps the source as given and a relative one
 * would mean something else from the next directory `update` runs in.
 * `registered` names the marketplace already registered from that source, if
 * any: adding it again re-clones it, as `add` does at the command line.
 * `ref` is `--branch`: held to the same rule as the command line's, and
 * refused on a local directory now rather than after the second ⏎.
 */
export function planAdd(rawSpec, { ref = null, base = process.cwd(), home = configHome(), exists = existsSync } = {}) {
  const raw = String(rawSpec ?? '').trim();
  if (!raw) throw new MarketplaceError('needs an owner/repo, a git url, or a path');
  const bad = ref === null ? null : refProblem(String(ref));
  if (bad) throw new MarketplaceError(`--branch ${JSON.stringify(String(ref))} ${bad}`);
  // it becomes one argument of `decklight marketplace add`: never an option,
  // never more than one line
  if (raw.startsWith('-') || /[\u0000-\u001f\u007f]/.test(raw) || raw.length > 2048) {
    throw new MarketplaceError(`${JSON.stringify(raw.slice(0, 80))} is not an owner/repo, a git url, or a path`);
  }
  const src = classifySource(raw, { exists: (p) => exists(resolve(base, p)) });
  let spec = raw, does;
  if (src.kind === 'local') {
    const root = resolve(base, raw);
    if (!exists(root)) throw new MarketplaceError(`no such directory: ${root}`);
    if (!exists(join(root, MANIFEST_PATH))) throw new MarketplaceError(`${root} has no ${MANIFEST_PATH} — is it a marketplace?`);
    if (ref) throw new MarketplaceError(`${raw} is a local directory — --branch needs a repository to clone`);
    spec = root;
    does = `register ${root} — read in place, nothing is fetched`;
  } else {
    does = `clone ${cloneUrl(src)}${ref ? ` at ${ref}` : ''} with your git credentials on this machine`;
  }
  const reg = loadRegistry(home).marketplaces ?? {};
  const registered = Object.keys(reg).find((n) => reg[n].source === spec) ?? null;
  return { spec, ref: ref ?? null, kind: src.kind, url: src.kind === 'local' ? null : cloneUrl(src), path: src.kind === 'local' ? spec : null, does, registered };
}

/** The URL git is handed for a remote source. */
export const cloneUrl = (src) =>
  (src.kind === 'github' ? `https://github.com/${src.owner}/${src.repo}.git` : src.url);

/**
 * Is `ref` a branch or tag name safe to hand `git clone --branch`?
 *
 * An ALLOWLIST, and deliberately narrower than git's own rules. This value goes
 * onto a command line as the argument to `--branch`, so the first thing it must
 * not be is another option: a ref beginning with `-` would be read as one, and
 * `--upload-pack` is a ref name as far as this function's caller knows.
 * Everything else is `check-ref-format` in the cases that matter — `..` and
 * `~^:?*[` are refspec syntax, a trailing `.lock` is how git names its own
 * lockfiles, and a leading or trailing `/` is not a ref at all.
 *
 * A full commit SHA is refused ON PURPOSE and by a rule of its own, because it
 * LOOKS like it should work: `git clone --branch <sha>` fails, since --branch
 * takes a ref and a bare object name is not one. Fetching a commit means a
 * second round trip and a checkout — a different shape from the single shallow
 * clone everything here is built on. Saying so beats relaying a git error
 * nobody asked for.
 */
export const REF_RE = /^(?!-)(?!\.)(?!\/)[A-Za-z0-9][A-Za-z0-9._/-]*$/;
export function refProblem(ref) {
  const r = String(ref ?? '');
  if (!r) return 'is empty';
  // hex-only and long enough to be an object name — `beef` and `add` are hex
  // too, and they are also perfectly good branch names, so the length is what
  // separates them
  if (/^[0-9a-f]{7,40}$/i.test(r)) {
    return 'looks like a commit — --branch takes a branch or a tag, not an object name';
  }
  if (!REF_RE.test(r)) return 'is not a branch or tag name';
  if (r.includes('..') || r.endsWith('/') || r.endsWith('.lock') || /[~^:?*[\]\\ ]/.test(r)) {
    return 'is not a branch or tag name';
  }
  return null;
}

/**
 * What to say when git could not clone a marketplace.
 *
 * The HTTPS form of a private repo fails here rather than 404ing somewhere
 * unauthenticated, which is already the improvement — but "Repository not
 * found" from a repo the user can see in their browser needs the missing half
 * spelled out: decklight clones with the CALLER's git credentials, so the
 * usual answer is that git has none for that host.
 *
 * Which it does not GUESS at. The setup instructions are printed when the
 * machine actually needs them and withheld when it does not (`hasGitCredential`
 * below), because advice that is wrong half the time is what teaches people to
 * skim past the last line of an error. When git does have a credential, saying
 * so is the more useful sentence: it means the name or the access is the
 * problem, not the setup.
 */
function cloneFailure(src, e, exec, ref = null) {
  const why = `git clone ${cloneUrl(src)}${ref ? ` --branch ${ref}` : ''} failed — ${oneline(e)}`;
  // The commonest failure once a ref is in play, and the one whose git wording
  // ("Remote branch X not found in upstream origin") does not mention tags at
  // all — so somebody who asked for a tag is told their tag does not exist as a
  // branch, which is not what they got wrong.
  if (ref && /remote branch .* not found|could not find remote branch/i.test(oneline(e))) {
    return `${why}\n  no branch or tag "${ref}" in ${src.spec}`
      + '\n  (a tag works here too — check the name, or drop --branch for the default)';
  }
  // Offline is not an auth problem, and must not be answered as one: a plane
  // is a first-class place to run decklight, and the cache is still there.
  if (/could not resolve host|unable to access|connection (refused|timed out)|network is unreachable|SIGTERM/i.test(oneline(e))) {
    return `${why}\n  offline? the cached copy, if any, still serves \`marketplace list\``
      + ' — and an already-cloned marketplace still installs.';
  }
  // Named for GitHub only, because that is the only host whose SSH URL can be
  // derived rather than guessed at.
  const ssh = src.kind === 'github'
    ? `\n  Or add it by its SSH URL, which uses your keys instead of a helper:`
      + `\n    decklight marketplace add git@github.com:${src.owner}/${src.repo}.git`
    : '';
  const url = cloneUrl(src);
  if (!/^https?:\/\//i.test(url)) {
    // An SSH or git:// URL never consults a credential helper — the key is the
    // credential, so pointing at helper setup here would be a wrong turn.
    return `${why}\n  decklight clones with your own git credentials; for an SSH URL that means`
      + ' your key — `ssh -T git@github.com` says whether GitHub accepts it.';
  }
  const host = new URL(url).host;
  if (hasGitCredential(url, exec)) {
    return `${why}\n  git does have a credential for ${host}, so this is not a setup problem:`
      + '\n  check the spelling, and that the account that credential belongs to can see'
      + ` the repo.${ssh}`;
  }
  return `${why}\n  git has no credential for ${host}, so this clone was anonymous — and a`
    + '\n  private repo answers an anonymous clone exactly as a missing one does.'
    + '\n  Configure a credential helper, then try again:'
    + '\n    gh auth setup-git            (or the macOS Keychain, or git-credential-store)'
    + ssh;
}

/**
 * Does git already have a usable credential for this URL's host?
 *
 * `git credential fill` is the only honest way to ask. Reading
 * `credential.helper` out of the config answers a different question and gets
 * it wrong exactly where it matters: macOS ships a global `osxkeychain`
 * helper, so "a helper is configured" is true on a machine that has never
 * stored a GitHub credential in its life — the precise state that fails.
 *
 * Prompts are disabled on every axis (terminal, askpass), so this cannot hang
 * or pop a dialog, and it is bounded by its own timeout. The credential it
 * fills is DISCARDED unread: only the exit status is used, nothing is logged,
 * nothing is returned. This runs only after a clone has already failed.
 */
export function hasGitCredential(url, exec = execFileSync) {
  const { GIT_ASKPASS, SSH_ASKPASS, ...env } = process.env;
  try {
    const u = new URL(url);
    exec('git', ['credential', 'fill'], {
      input: `protocol=${u.protocol.replace(':', '')}\nhost=${u.host}\n\n`,
      stdio: ['pipe', 'pipe', 'pipe'], encoding: 'utf8', timeout: 5000,
      env: { ...env, GIT_TERMINAL_PROMPT: '0' },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Clone a remote marketplace into a fresh directory under `stagingIn` and read
 * its manifest. Returns the working tree for the caller to ADOPT (see
 * `adoptCheckout`) or discard — it is never left behind on a failure.
 *
 * `.git` is dropped once the commit is recorded: what decklight keeps is a
 * checkout, not a repository. Nothing ever pulls into it — `update` re-clones
 * — which is what keeps decklight out of the credential-helper trap a
 * background `git pull` walks into, and keeps `~/.decklight/` from filling up
 * with nested repositories.
 */
function cloneMarketplace(src, { exec, timeoutMs, stagingIn, ref = null }) {
  mkdirSync(stagingIn, { recursive: true });
  const dir = mkdtempSync(join(stagingIn, '.staging-'));
  const opts = { stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs * 4, encoding: 'utf8' };
  try {
    // No --branch means the REMOTE's default branch, whatever it is called —
    // nothing here has ever assumed `main` or `master`, so a repo whose default
    // is `trunk` already worked. --branch takes a tag as happily as a branch; a
    // tag simply lands detached, which costs nothing because `.git` is deleted
    // below either way.
    exec('git', ['clone', '--quiet', '--depth', '1',
      ...(ref ? ['--branch', ref] : []), cloneUrl(src), dir], {
      ...opts,
      // never a password prompt: an unreachable private repo is an answer, not a hang
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw new MarketplaceError(cloneFailure(src, e, exec, ref));
  }
  try {
    const p = join(dir, MANIFEST_PATH);
    if (!existsSync(p)) throw new MarketplaceError(`${src.spec} has no ${MANIFEST_PATH} — is it a marketplace repo?`);
    const raw = readFileSync(p, 'utf8');
    let commit = null;
    try { commit = String(exec('git', ['rev-parse', 'HEAD'], { ...opts, cwd: dir })).trim(); } catch { /* not fatal */ }
    rmSync(join(dir, '.git'), { recursive: true, force: true });
    return { raw, checkout: dir, commit };
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

/**
 * A source's manifest, and the files it came with — the only network in the
 * subsystem, reached only by an explicit `add` or `update`.
 *
 * Returns `{ raw, checkout, commit }`. `checkout` is a directory the caller
 * must adopt or remove, and is null for a local source (whose own directory
 * serves that role). It fails FAST and says why: git is told never to prompt,
 * the clone carries a timeout, and offline is an answer, not a hang (a plane
 * is a first-class place to run decklight).
 */
export async function fetchManifest(src, { exec = execFileSync, timeoutMs = 8000, stagingIn, ref = null } = {}) {
  if (src.kind === 'local') {
    // A directory has no refs to choose between: it IS the checkout, read in
    // place. Silently ignoring a --branch here would look like it worked.
    if (ref) throw new MarketplaceError(`${src.spec} is a local directory — --branch needs a repository to clone`);
    if (!existsSync(src.root)) throw new MarketplaceError(`no such directory: ${src.spec}`);
    const p = join(src.root, MANIFEST_PATH);
    if (!existsSync(p)) throw new MarketplaceError(`${src.spec} has no ${MANIFEST_PATH} — is it a marketplace repo?`);
    return { raw: readFileSync(p, 'utf8'), checkout: null, commit: null };
  }
  // staged beside the destination by default, so adopting it is a rename
  return cloneMarketplace(src, { exec, timeoutMs, ref, stagingIn: stagingIn ?? join(configHome(), 'marketplaces') });
}

/**
 * Put a freshly cloned working tree in place as `name`'s checkout, replacing
 * whatever was there. A rename, not a copy, and the staging directory is a
 * sibling of the destination — so the swap is one filesystem operation on one
 * filesystem, and a half-written checkout is not a state that exists.
 */
export function adoptCheckout(home, name, checkout) {
  const dest = checkoutPath(home, name);
  mkdirSync(join(home, 'marketplaces'), { recursive: true });
  rmSync(dest, { recursive: true, force: true });
  if (checkout === null) return null;   // a local marketplace keeps none
  renameSync(checkout, dest);
  return dest;
}

// ── the cache, and names ───────────────────────────────────────────────────

/**
 * Every validated catalog this process has already read, keyed by path.
 *
 * A catalog is a file on this machine that changes only when `marketplace
 * update` fetches one — and `loadCatalog` is called in LOOPS: the theme
 * browser, the design-system list and the engine-wizard roster each walk every
 * registered marketplace, and the edit server calls all three to answer one
 * `/deck/ping`. Every one of those calls re-read the JSON off disk and re-ran
 * validateManifest over it, which walks every entry and every field. So the
 * answer is remembered against the file's mtime and size: a catalog that has
 * not moved is not read and not re-validated, and one that has is, on the next
 * call, with nothing to remember to invalidate by hand.
 */
const catalogCache = new Map();

/** Forget every remembered catalog — for tests, and for nothing else. */
export function clearCatalogCache() { catalogCache.clear(); }

/** The cached manifest for `name`: null when never fetched, else a validation. */
export function loadCatalog(name, home = configHome()) {
  const p = cachePath(home, name);
  // stat, not existsSync: the question "is it there" and the question "is it
  // the one I read" are the same syscall, and asking twice is how they end up
  // disagreeing about a file that was removed in between.
  let st;
  try { st = statSync(p); } catch { catalogCache.delete(p); return null; }
  const hit = catalogCache.get(p);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.value;
  const value = validateManifest(readFileSync(p, 'utf8'));
  catalogCache.set(p, { mtimeMs: st.mtimeMs, size: st.size, value });
  return value;
}

/**
 * Resolve an entry reference against every cached catalog. `name@marketplace`
 * is exact; a bare name resolves only when it exists in exactly ONE
 * registered marketplace — two is reported as ambiguous with the qualified
 * forms to say instead, never silently resolved to either. This is the seam
 * every install surface (theme browse, engine wizard, the unit commands) goes
 * through; nothing in THIS command installs anything.
 */
export function resolveEntry(ref, catalogs) {
  const q = /^(.+)@([^@]+)$/.exec(ref);
  if (q) {
    const [, entryName, market] = q;
    const cat = catalogs[market];
    if (!cat) throw new MarketplaceError(`no marketplace "${market}" is registered (decklight marketplace list)`);
    const entry = (cat.entries ?? []).find((e) => e.name === entryName);
    if (!entry) throw new MarketplaceError(`no "${entryName}" in ${market}`);
    return { entry, marketplace: market, qualified: `${entryName}@${market}` };
  }
  const hits = [];
  for (const [market, cat] of Object.entries(catalogs)) {
    for (const e of cat?.entries ?? []) {
      if (e.name === ref) hits.push({ entry: e, marketplace: market, qualified: `${ref}@${market}` });
    }
  }
  if (hits.length === 0) throw new MarketplaceError(`no "${ref}" in any registered marketplace`);
  if (hits.length > 1) {
    throw new MarketplaceError(`"${ref}" is ambiguous — it exists in ${hits.length} marketplaces:`
      + ` ${hits.map((h) => h.qualified).join(', ')} — say which`);
  }
  return hits[0];
}

// ── what changed, and what is behind ──────────────────────────────────────

const entryKey = (e) => `${e.type}:${e.name}`;

/**
 * What one fetch of a catalog changed against the copy it replaced: entries
 * `added` and `removed`, and entries whose `version` moved (`changed`, with
 * `from` and `to`). `before` is null for a first fetch, when everything is
 * new — said as `first`, so a reader does not call forty entries "news".
 * Pure: two entry lists in, one record out.
 */
export function catalogChanges(before, after) {
  const was = new Map((before ?? []).map((e) => [entryKey(e), e]));
  const now = new Map((after ?? []).map((e) => [entryKey(e), e]));
  const brief = (e) => ({ type: e.type, name: e.name, version: e.version ?? null });
  const added = [...now.values()].filter((e) => !was.has(entryKey(e))).map(brief);
  const removed = [...was.values()].filter((e) => !now.has(entryKey(e))).map(brief);
  const changed = [...now.values()]
    .filter((e) => was.has(entryKey(e)) && (was.get(entryKey(e)).version ?? null) !== (e.version ?? null))
    .map((e) => ({ type: e.type, name: e.name, from: was.get(entryKey(e)).version ?? null, to: e.version ?? null }));
  const order = (a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name);
  return { first: before === null, added: added.sort(order), removed: removed.sort(order), changed: changed.sort(order) };
}

/**
 * Remember what a fetch changed on the marketplace's registry record, so the
 * "what's new" of its last update can be read again later — by `list`, by the
 * Marketplaces… screen — and not only in the moment it was printed.
 */
function noteChanges(record, beforeCat, afterManifest, { from = null, to = null, now = Date.now() } = {}) {
  const before = beforeCat?.ok ? beforeCat.manifest.entries : null;
  record.changes = { at: new Date(now).toISOString(), from: from ?? null, to: to ?? null, ...catalogChanges(before, afterManifest.entries) };
  return record.changes;
}

/** The what's-new lines `update` prints: `+ new`, `− gone`, `↑ moved`. */
function changeLines(name, c) {
  return [
    ...c.added.map((e) => `+ ${e.name}@${name}${e.version ? ` ${e.version}` : ''} (${e.type})`),
    ...c.removed.map((e) => `− ${e.name}@${name} (${e.type}) — no longer offered`),
    ...c.changed.map((e) => `↑ ${e.name}@${name}  ${e.from ?? 'unversioned'} → ${e.to ?? 'unversioned'}`),
  ];
}

/** `git ls-remote`, asynchronously: several marketplaces are asked at once. */
const lsRemote = (url, patterns, { timeoutMs }) => new Promise((done, fail) => {
  execFile('git', ['ls-remote', '--', url, ...patterns], {
    encoding: 'utf8', timeout: timeoutMs,
    // never a password prompt, as for a clone: an unreachable repo is an answer
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }, (err, stdout, stderr) => (err ? fail(Object.assign(err, { stderr })) : done(stdout)));
});

/**
 * The commit `ref` names in an `ls-remote` answer — the one `clone --branch`
 * would check out: a branch before a tag of the same name, and a tag PEELED
 * (`^{}`), since an annotated tag's own object is not the commit a clone lands
 * on. No ref is the remote's `HEAD`, as no `--branch` is.
 */
export function remoteCommit(lsRemoteOut, ref = null) {
  const rows = String(lsRemoteOut).split('\n').map((l) => l.trim().split(/\s+/))
    .filter(([sha, name]) => /^[0-9a-f]{40,64}$/.test(sha ?? '') && name);
  const at = (name) => rows.find(([, n]) => n === name)?.[0] ?? null;
  if (!ref) return at('HEAD');
  return at(`refs/heads/${ref}`) ?? at(`refs/tags/${ref}^{}`) ?? at(`refs/tags/${ref}`) ?? at(ref);
}

/**
 * Is a marketplace behind its source? Asked, never fetched: a remote is asked
 * where its ref points now (`git ls-remote`, the caller's credentials, no
 * prompt) and that is held against the commit the cached catalog came from; a
 * local directory's manifest is compared with the cached copy, with no
 * network at all. Nothing on disk changes — `update` is what takes it.
 *
 * `state` is one of: `current`; `behind` (with `remote`, the commit an update
 * would bring); `unfetched` (never fetched, so `update` is its first fetch);
 * `unknown` (fetched before commits were recorded — an update records one);
 * `unreachable` (with `error`, the reason).
 */
export async function checkMarketplace(name, home = configHome(), { ask = lsRemote, timeoutMs = 15000 } = {}) {
  const m = loadRegistry(home).marketplaces?.[name];
  if (!m) throw new MarketplaceError(`no marketplace "${name}" (decklight marketplace list)`);
  const src = classifySource(m.source);
  const base = { name, source: m.source, ref: m.ref ?? null, local: src.kind === 'local', commit: m.commit ?? null, remote: null, error: null };
  if (loadCatalog(name, home) === null) return { ...base, state: 'unfetched' };
  if (src.kind === 'local') {
    let raw;
    try { raw = readFileSync(join(src.root, MANIFEST_PATH), 'utf8'); } catch {
      return { ...base, state: 'unreachable', error: `${m.source} has no ${MANIFEST_PATH} any more` };
    }
    let cached = null;
    try { cached = readFileSync(cachePath(home, name), 'utf8'); } catch { /* read just above; gone since */ }
    return { ...base, state: raw === cached ? 'current' : 'behind' };
  }
  let out;
  // a tag's peeled line answers only when asked for by name
  try { out = await ask(cloneUrl(src), m.ref ? [m.ref, `${m.ref}^{}`] : ['HEAD'], { timeoutMs }); } catch (e) {
    return { ...base, state: 'unreachable', error: `git ls-remote ${cloneUrl(src)} failed — ${e.killed ? `no answer in ${Math.round(timeoutMs / 1000)}s` : oneline(e)}` };
  }
  const remote = remoteCommit(out, m.ref ?? null);
  if (!remote) return { ...base, state: 'unreachable', error: m.ref ? `no branch or tag "${m.ref}" in ${m.source}` : `${m.source} has no HEAD` };
  if (!m.commit) return { ...base, remote, state: 'unknown' };
  return { ...base, remote, state: remote === m.commit ? 'current' : 'behind' };
}

/** `checkMarketplace` for every registered marketplace (or `only` one), asked at once. */
export async function checkMarketplaces(home = configHome(), { only = null, ...opts } = {}) {
  const names = only ? [only] : Object.keys(loadRegistry(home).marketplaces ?? {}).sort();
  return Promise.all(names.map((n) => checkMarketplace(n, home, opts)));
}

/** One line of `outdated`: the state, and the command that acts on it. */
function outdatedLine(r) {
  const at = (c) => (c ? `@${c.slice(0, 7)}` : '');
  const fix = `  —  decklight marketplace update ${r.name}`;
  if (r.state === 'current') return `${r.name}  up to date${r.commit ? `  ${at(r.commit)}` : ''}`;
  if (r.state === 'behind') return r.local ? `${r.name}  changed on disk${fix}` : `${r.name}  behind  ${at(r.commit)} → ${at(r.remote)}${fix}`;
  if (r.state === 'unfetched') return `${r.name}  registered, not fetched${fix}`;
  if (r.state === 'unknown') return `${r.name}  no commit recorded to compare (the source is at ${at(r.remote)})${fix}`;
  return `${r.name}  could not ask — ${r.error}`;
}

// ── the command ────────────────────────────────────────────────────────────

const USAGE = `usage: decklight marketplace <add|list|update|outdated|auto-check|remove> …

  decklight marketplace add <owner/repo | git url | path> [--name <name>]
                                                          [--branch <ref>]
    clone the source, read ${MANIFEST_PATH} at its root, and register
    the catalog under ~/.decklight/ — a local path never touches the network
    EXAMPLE: decklight marketplace add decklight/decklight-plugins-official
    EXAMPLE: decklight marketplace add ../my-marketplace
    EXAMPLE: decklight marketplace add acme/themes --branch v2.1.0

    --branch takes a BRANCH OR A TAG. Without it you get the remote's default
    branch, whatever it is called — decklight has never assumed main or master.
    The ref is remembered, so update re-clones the same one: a catalog pinned
    to a tag stays pinned until you say otherwise.

    the clone uses YOUR git credentials, so a private marketplace works the
    way git clone does in your terminal — and its entries install from that
    clone, at the commit the manifest came from

  decklight marketplace list
    every registered marketplace and its cached entries (as name@marketplace),
    read from the cache alone — list works on a plane. An entry's version is
    shown, and for one you installed, what you have against what the catalog
    offers: confluent-devrel@decklight-confluent  1.0.0 → 1.1.0

  decklight marketplace update <name> [--branch <ref>]
    re-clone a marketplace, refreshing the cached manifest and the checkout
    (at the ref it was added with, unless --branch moves the pin)
    its entries install from; for a registered-not-fetched marketplace this is
    the FIRST fetch it ever gets. Then it says what's new in the catalog
    (entries added, gone, or at a new version — remembered, so the
    Marketplaces… screen shows it again), names every entry you installed
    from it that the catalog now has newer, and the command that takes it —
    it installs nothing itself

  decklight marketplace outdated [<name>] [--json]
    which marketplaces are behind their source: a remote is ASKED where its
    ref points now (git ls-remote — no clone, nothing written), a local
    directory's manifest is compared with the cached copy. Each behind one is
    named with the update that takes it

  decklight marketplace auto-check [on|off]
    whether an edit server that starts runs outdated by itself, in the
    background and at most once in 12 hours, and the deck offers to update
    what it found behind. Off until you turn it on; it only ever offers, an
    update is still yours. With no argument, says which it is

  decklight marketplace remove <name>
    unregister a marketplace and drop its cached manifest and checkout

  registering is not fetching: the network is touched only by an explicit add,
  update or outdated (or the auto-check you turned on), never when a deck loads
  or presents (SPEC MARKETPLACE_REGISTRY).
  DECKLIGHT_HOME overrides ~/.decklight/.`;

const printManifestErrors = (cmd, spec, errors) => {
  console.error(`decklight marketplace ${cmd}: ${spec} — ${MANIFEST_PATH} is not a valid marketplace manifest:`);
  for (const e of errors) console.error(`  line ${e.line}: ${e.field} — ${e.msg}`);
};

const entriesSummary = (name, entries) => {
  const shown = entries.slice(0, 6).map((e) => `${e.name}@${name}`);
  if (entries.length > shown.length) shown.push(`… ${entries.length - shown.length} more`);
  return `${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}${entries.length ? `: ${shown.join(', ')}` : ''}`;
};

async function addMain(args, home) {
  const { opt } = argReader(args);
  const [spec] = args.filter((a, i) => !a.startsWith('-')
    && args[i - 1] !== '--name' && args[i - 1] !== '--branch');
  if (!spec) { console.error(`decklight marketplace add: needs an owner/repo, a git url, or a path\n\n${USAGE}`); return 1; }

  // A branch or a TAG — a tag is what you reach for to pin a catalog to a
  // known-good version, which is the whole reason this is not branches only.
  const ref = opt('--branch') ?? null;
  const bad = ref === null ? null : refProblem(ref);
  if (bad) { console.error(`decklight marketplace add: --branch ${JSON.stringify(ref)} ${bad}`); return 1; }

  const src = classifySource(spec);
  let got;
  try { got = await fetchManifest(src, { ref, stagingIn: join(home, 'marketplaces') }); } catch (e) {
    console.error(`decklight marketplace add: ${e.message}`);
    return 1;
  }
  // Everything below either adopts the clone or drops it — a staging directory
  // must not survive a refusal, so every early return passes through here.
  try {
    const v = validateManifest(got.raw);
    if (!v.ok) { printManifestErrors('add', spec, v.errors); return 1; }

    const name = opt('--name') ?? v.manifest.name;
    if (!NAME_RE.test(name)) { console.error(`decklight marketplace add: "${name}" is not a usable marketplace name`); return 1; }

    const reg = loadRegistry(home);
    const existing = reg.marketplaces[name];
    if (existing && existing.source !== spec) {
      console.error(`decklight marketplace add: "${name}" is already registered from ${existing.source}`);
      console.error(`  remove it first, or register this one under another name with --name`);
      return 1;
    }
    // The ref is REMEMBERED, so `update` re-clones the same one. Without that a
    // catalog pinned to v1.2.0 would silently jump to the default branch the
    // first time anybody refreshed it — which is the opposite of pinning.
    reg.marketplaces[name] = {
      ...(existing ?? {}), source: spec, ref: ref ?? undefined, commit: got.commit ?? undefined,
    };
    // a re-add is a refresh, and says what it changed as `update` does
    if (existing) noteChanges(reg.marketplaces[name], loadCatalog(name, home), v.manifest, { from: existing.commit, to: got.commit });
    writeCache(home, name, got.raw);
    const at = adoptCheckout(home, name, got.checkout);
    got.checkout = null;
    saveRegistry(reg, home);
    console.log(`${existing ? 'refreshed' : 'registered'} ${name} from ${spec} — ${entriesSummary(name, v.manifest.entries)}`);
    if (at) console.log(`  cloned to ${at}${got.commit ? ` (${got.commit.slice(0, 7)})` : ''} — installing an entry reads it, not the network`);
    return 0;
  } finally {
    if (got.checkout) rmSync(got.checkout, { recursive: true, force: true });
  }
}

export function writeCache(home, name, raw) {
  mkdirSync(join(home, 'marketplaces'), { recursive: true });
  writeFileSync(cachePath(home, name), raw);
  // mtime has a resolution, and an update that lands in the same millisecond
  // as the read before it would otherwise be invisible to loadCatalog. The
  // writer knows what it just did, so it says so rather than leaving the
  // reader to notice.
  catalogCache.delete(cachePath(home, name));
}

/**
 * What `list` says about an entry's version: the catalog's (`1.1.0`), and
 * for an installed one what you have — `1.0.0 → 1.1.0` when the catalog is
 * newer, `1.1.0 installed` when it is what you have.
 */
function versionNote(entry, installed) {
  if (!installed) return entry.version ? `  ${entry.version}` : '';
  const had = installed.version ?? 'unversioned';
  if (!entry.version || entry.version === installed.version) return `  ${installed.version ? `${installed.version} ` : ''}installed`;
  if (installed.version && !(semverCompare(entry.version, installed.version) > 0)) return `  ${had} installed (catalog: ${entry.version})`;
  return `  ${had} → ${entry.version}`;
}

async function listMain(home) {
  const installs = loadLedger(home).installs;
  const reg = loadRegistry(home);
  const names = Object.keys(reg.marketplaces).sort();
  if (!names.length) {
    console.log('no marketplaces registered — decklight marketplace add <owner/repo | git url | path>');
    return 0;
  }
  console.log(await autoCheckLine(reg, home));
  for (const name of names) {
    const m = reg.marketplaces[name];
    // The commit is what the manifest AND every entry's files came from — one
    // clone, so there is a single answer to "which version of this catalog is
    // installed", and it is worth printing.
    // The ref is shown BEFORE the commit, because they answer different
    // questions: the ref is what you asked for and what `update` will fetch
    // again, the commit is where that ref happened to point when it was cloned.
    // A pinned catalog whose pin is invisible is one nobody remembers pinning.
    const head = `${name}${m.firstParty ? ' (first-party)' : ''}  ${m.source}`
      + `${m.ref ? `  #${m.ref}` : ''}${m.commit ? `  @${m.commit.slice(0, 7)}` : ''}`;
    const cached = loadCatalog(name, home);
    if (cached === null) {
      console.log(`${head} — registered, not fetched (decklight marketplace update ${name})`);
    } else if (!cached.ok) {
      console.log(`${head} — cached copy unreadable (decklight marketplace update ${name})`);
    } else {
      // Grouped by KIND rather than listed flat (UNITS): a catalog's entries
      // are not one undifferentiated bag of names — what you can do with an
      // entry depends entirely on what kind it is, and the install command
      // differs per kind. A kind this decklight does not know is shown as
      // exactly that, so a catalog written against a newer version reads as
      // "not yet" rather than as a typo.
      const entries = cached.manifest.entries;
      console.log(`${head} — ${entries.length} ${entries.length === 1 ? 'entry' : 'entries'}`);
      const kinds = [...new Set(entries.map((e) => e.type))].sort();
      for (const kind of kinds) {
        const known = KNOWN_TYPES.includes(kind);
        const how = INSTALL_HINT[kind];
        console.log(`  ${kind}${known ? '' : ' (this decklight does not install this kind)'}`
          + `${how ? `  —  ${how}` : ''}`);
        for (const e of entries.filter((x) => x.type === kind)) {
          console.log(`    ${e.name}@${name}${versionNote(e, installs[ledgerKey(e.type, e.name, name)])}`
            + `${e.description ? ` — ${e.description}` : ''}`);
        }
      }
    }
  }
  return 0;
}

// The auto-check (cli/marketplace-autocheck.mjs) imports this module, so the
// commands that use it load it when they run.
let autoCheckModule = null;
const loadAutoCheck = async () => (autoCheckModule ??= await import('./marketplace-autocheck.mjs'));

/** Whether an edit server checks for updates as it starts, and what it last found. */
async function autoCheckLine(reg, home) {
  if (reg.autoCheck !== true) return 'auto-check: off — decklight marketplace auto-check on checks for updates when decklight starts';
  const { readCheckRecord, checkSummary } = await loadAutoCheck();
  const rec = readCheckRecord(home);
  return `auto-check: on — ${rec ? checkSummary(rec) : 'not checked yet: the next edit server to start asks'}`;
}

async function autoCheckMain(args, home) {
  const [want] = args.filter((a) => !a.startsWith('-'));
  if (want === undefined) { console.log(await autoCheckLine(loadRegistry(home), home)); return 0; }
  if (want !== 'on' && want !== 'off') { console.error(`decklight marketplace auto-check: on or off, not "${want}"`); return 1; }
  (await loadAutoCheck()).setAutoCheck(want === 'on', home);
  console.log(want === 'on'
    ? 'auto-check: on — an edit server that starts asks each source whether it has moved (nothing is fetched), at most once in 12 hours, and the deck offers what it finds'
    : 'auto-check: off — nothing is asked until you press C on Marketplaces… or run decklight marketplace outdated');
  return 0;
}

async function updateMain(args, home) {
  const [name] = args.filter((a, i) => !a.startsWith('-') && args[i - 1] !== '--branch');
  if (!name) { console.error(`decklight marketplace update: which one?\n\n${USAGE}`); return 1; }
  const reg = loadRegistry(home);
  const m = reg.marketplaces[name];
  if (!m) { console.error(`decklight marketplace update: no marketplace "${name}" (decklight marketplace list)`); return 1; }

  const first = loadCatalog(name, home) === null;
  // --branch here RE-PINS: it is how you move a marketplace from one tag to the
  // next without removing and re-adding it (which would lose the name it was
  // registered under). With no flag, whatever was pinned before still holds.
  const { opt } = argReader(args);
  const asked = opt('--branch') ?? null;
  const bad = asked === null ? null : refProblem(asked);
  if (bad) { console.error(`decklight marketplace update: --branch ${JSON.stringify(asked)} ${bad}`); return 1; }
  const ref = asked ?? m.ref ?? null;

  let got;
  try { got = await fetchManifest(classifySource(m.source), { ref, stagingIn: join(home, 'marketplaces') }); } catch (e) {
    console.error(`decklight marketplace update: ${name}: ${e.message}`);
    // The clone lands in staging and is adopted only once it validates, so a
    // failed update leaves BOTH halves of what is on disk untouched — the
    // cached manifest and the checkout its entries install from.
    if (!first) console.error(`  the cached copy is untouched — list still works`);
    return 1;
  }
  try {
    const v = validateManifest(got.raw);
    if (!v.ok) { printManifestErrors('update', m.source, v.errors); return 1; }
    const before = loadCatalog(name, home);
    writeCache(home, name, got.raw);
    const at = adoptCheckout(home, name, got.checkout);
    got.checkout = null;
    const reg2 = loadRegistry(home);
    if (reg2.marketplaces[name]) {
      reg2.marketplaces[name] = {
        ...reg2.marketplaces[name], ref: ref ?? undefined, commit: got.commit ?? undefined,
      };
      noteChanges(reg2.marketplaces[name], before, v.manifest, { from: m.commit, to: got.commit });
      saveRegistry(reg2, home);
    }
    // the last check found this one behind: it no longer is, and nothing offers it
    (await loadAutoCheck()).noteUpdated(name, got.commit ?? null, home);
    console.log(`${first ? 'fetched' : 'updated'} ${name}${ref ? ` at ${ref}` : ''} — ${entriesSummary(name, v.manifest.entries)}`);
    if (at) console.log(`  cloned to ${at}${got.commit ? ` (${got.commit.slice(0, 7)})` : ''}`);
    // What's new in the CATALOG — the first fetch has no "before" to hold it
    // against, so it is the entries line above and nothing more.
    if (!first && before?.ok) {
      const lines = changeLines(name, catalogChanges(before.manifest.entries, v.manifest.entries));
      console.log(lines.length ? `  what's new:\n${lines.map((l) => `    ${l}`).join('\n')}` : '  nothing in the catalog changed');
    }
    // What you installed from it that the catalog now has newer — and the
    // one command that takes each. Nothing is installed here: an update
    // refreshes the catalog, and taking a new version stays your call.
    // A design system whose new version declares migrations says what that
    // means for the decks on it, and what moves them, instead of a re-add.
    const { withMigrationHint } = await import('./design-system-refs.mjs');
    const newer = newerThanInstalled(home, name).map((n) => withMigrationHint(n, home));
    if (newer.length) {
      console.log(`  newer than what you installed:`);
      for (const n of newer) {
        console.log(`    ${n.qualified}  ${n.from ?? 'unversioned'} → ${n.to}${n.note ? ` (${n.note})` : ''}${n.how ? `  —  ${n.how}` : ''}`);
      }
    }
    return 0;
  } finally {
    if (got.checkout) rmSync(got.checkout, { recursive: true, force: true });
  }
}

async function outdatedMain(args, home) {
  const [name] = args.filter((a) => !a.startsWith('-'));
  const reg = loadRegistry(home);
  if (name && !reg.marketplaces[name]) { console.error(`decklight marketplace outdated: no marketplace "${name}" (decklight marketplace list)`); return 1; }
  const results = await checkMarketplaces(home, { only: name ?? null });
  // the answer is kept: Marketplaces… starts from it, and the auto-check's window is measured from it
  (await loadAutoCheck()).recordCheck(results, home, { all: !name });
  if (args.includes('--json')) { console.log(JSON.stringify({ marketplaces: results }, null, 2)); return 0; }
  if (!results.length) { console.log('no marketplaces registered — decklight marketplace add <owner/repo | git url | path>'); return 0; }
  for (const r of results) console.log(outdatedLine(r));
  return 0;
}

function removeMain(args, home) {
  const [name] = args.filter((a) => !a.startsWith('-'));
  if (!name) { console.error(`decklight marketplace remove: which one?\n\n${USAGE}`); return 1; }
  const reg = loadRegistry(home);
  const m = reg.marketplaces[name];
  if (!m) { console.error(`decklight marketplace remove: no marketplace "${name}" (decklight marketplace list)`); return 1; }
  delete reg.marketplaces[name];
  saveRegistry(reg, home);
  rmSync(cachePath(home, name), { force: true });
  catalogCache.delete(cachePath(home, name));
  rmSync(checkoutPath(home, name), { recursive: true, force: true });
  console.log(`removed ${name} — re-add any time with: decklight marketplace add ${m.source}`);
  return 0;
}

export async function marketplaceMain(args = []) {
  const sub = args[0];
  if (!sub || sub === '--help' || sub === '-h' || sub === 'help') { console.log(USAGE); return sub ? 0 : 1; }
  const rest = args.slice(1);
  if (rest.includes('--help') || rest.includes('-h')) { console.log(USAGE); return 0; }
  const home = configHome();
  try {
    if (sub === 'add') return await addMain(rest, home);
    if (sub === 'list') return await listMain(home);
    if (sub === 'update') return await updateMain(rest, home);
    if (sub === 'outdated') return await outdatedMain(rest, home);
    if (sub === 'remove') return removeMain(rest, home);
    if (sub === 'auto-check') return await autoCheckMain(rest, home);
  } catch (e) {
    if (e instanceof MarketplaceError) { console.error(`decklight marketplace ${sub}: ${e.message}`); return 1; }
    throw e;
  }
  console.error(`decklight marketplace: unknown subcommand "${sub}"\n\n${USAGE}`);
  return 1;
}

if (isMain(import.meta.url)) process.exit(await marketplaceMain(process.argv.slice(2)));
