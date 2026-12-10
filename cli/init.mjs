#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * decklight init — scaffold a starter deck, plus an agent skill so Claude
 * Code (and any AGENTS.md-reading agent) knows the authoring contract
 * without a web search or a guess from Reveal.js memory.
 *
 *   decklight init ["My Deck"] [-o deck.html] [--dir path] [--inline [--themes …]]
 *                  [--starter basic|full] [--design-system <ref> | --no-design-system]
 *                  [--git | --no-git] [--remote <url> | --no-remote]
 *                  [--no-open] [--force] [--no-skill | --global-skill]
 *                  [--vscode | --no-vscode]
 *
 * A terminal run can ask up to seven questions, each skipped by its flag or
 * by a non-TTY run: the deck's title ("My Deck" by default), which starter
 * (basic, two slides, or full, one slide per feature), which design
 * system it is built on (only when a cached catalog offers one), where the
 * skill goes (the project, or each detected agent's config home), whether to
 * write VS Code's completions and snippets (only when VS Code's `code` is on
 * the PATH), whether to create a git repository, and, for a repository it
 * just created, a remote.
 *
 * The deck is data by default: slides plus a JSON configuration block, with
 * no runtime in the file. `decklight <deck>` serves the installed runtime into
 * it, and `decklight bundle` embeds it when the deck is handed over.
 * `--inline` writes the self-contained shape instead, with the runtime and
 * the themes `--themes` selects. The skill is regenerated every run (it is
 * derived, not authored content), so re-running after an upgrade refreshes
 * it; the deck file is only touched with --force.
 *
 * On a terminal, init ends by opening the deck in write mode. Off a terminal
 * it prints the command and starts nothing.
 */

import fs from 'node:fs';
import path from 'node:path';
const { basename, relative } = path;
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

import {
  PKG, AGENTS_MARKER, agentsSection, claudeSkillMd, referenceDoc,
} from './skill-content.mjs';
import { THEMES_DIR, themeCss, runtimeCss, runtimeJs } from './pkg.mjs';
import { configBlock, configBlockHtml, configVersion, hasRuntime } from './runtime-link.mjs';
import { TARGETS, detectedTargets, installGlobalSkill, display, syncLibrarySkills } from './skills.mjs';
import { librarySkills } from './units.mjs';
import { onPath } from './agents.mjs';
import { escapeHtml } from './edit.mjs';
import { STARTERS, fullStarterSlides } from './starter-full.mjs';
import {
  classifyRemoteError, createRepo, foreignWarning, git as gitRun, inGitRepo, isIdentityError,
  looksLikeGitUrl, noPromptEnv, oneline, remoteNames, splitDeckPaths,
} from './git.mjs';
import { makeFail, runMain } from './util.mjs';
import { configHome } from './marketplace.mjs';
import { writeEditorSupport } from './editor-support.mjs';
import { openCommand, openDeck, openUrl } from './open-browser.mjs';

// still exported from here — record and review used to import the opener from init
export { openCommand, openDeck, openUrl };
import { isMain } from '../tools/args.mjs';

const fail = makeFail('init');

/**
 * Is this HTML a decklight deck, and which runtime was it written for?
 * Keys on the `class="decklight"` stage div plus one of the three things a
 * deck boots by: a `Decklight.init(` call, a configuration block (#520), or a
 * runtime in the file. The version comes from the bundle's
 * `/*! Decklight vX.Y.Z … ` banner (stamped by build.mjs; minification makes
 * the exported const unfindable), a linked deck's `data-decklight-version`
 * (#517), or the block's `decklight` key.
 *
 * @returns the runtime version string; `null` for a decklight deck whose
 *          version can't be extracted; `undefined` for a non-deck.
 */
export function deckRuntimeVersion(html) {
  const isDeck = /<[a-z][^>]*\bclass=["'](?:[^"']*\s)?decklight(?:\s[^"']*)?["']/i.test(html)
    && (/Decklight\.init\s*\(/.test(html) || !!configBlock(html) || hasRuntime(html));
  if (!isDeck) return undefined;
  const banner = /\/\*!\s*Decklight v(\d+\.\d+\.\d+[^\s*]*)/.exec(html)
    ?? /<script\b[^>]*\bsrc=["'][^"']*decklight[^"']*\.js["'][^>]*\bdata-decklight-version=["']([^"']+)["']/i.exec(html);
  return banner ? banner[1] : configVersion(html);
}

// aurora is the deck's starting look; init ships every theme by default so the
// in-deck picker (/ → themes) is fully stocked, unless --themes narrows it.
const STARTER_THEME = 'aurora';

// 'all' → every shipped theme; otherwise a comma list of names (validated).
function resolveThemes(sel) {
  if (sel === 'all') {
    return fs.readdirSync(THEMES_DIR)
      .filter((f) => f.endsWith('.css'))
      .map((f) => f.slice(0, -4))
      .sort();
  }
  const names = sel.split(',').map((s) => s.trim()).filter(Boolean);
  if (!names.length) fail('--themes: no theme names given');
  for (const n of names) {
    if (!fs.existsSync(path.join(THEMES_DIR, `${n}.css`))) {
      fail(`--themes: theme not found: ${n} (see themes/ for the full list)`);
    }
  }
  return names;
}


// No title argument: ask on a TTY (the one thing every run would have passed
// had the author known), scaffold the default silently everywhere else.
export async function resolveTitle(arg, { isTTY = false, ask } = {}) {
  if (arg != null) return arg || 'My Deck';
  if (!isTTY) return 'My Deck';
  const answer = (await ask('deck title [My Deck]: ')).trim();
  return answer || 'My Deck';
}

// ── git: offer the repository at the natural moment ─────────────────────────
// The same policy `decklight <deck>` applies later, decided here as a pure
// function so the table (--git / --no-git / TTY / repo-present) is testable
// without a repository or a terminal.
export function planGit({ args = [], tty = false, inRepo = false } = {}) {
  if (args.includes('--no-git')) return { action: 'skip' };
  if (args.includes('--git')) return { action: inRepo ? 'skip' : 'create' };
  if (inRepo) return { action: 'skip' };
  return { action: tty ? 'ask' : 'hint' };
}

/**
 * The arguments init hands to `decklight <deck>` once the deck is written.
 *
 * The git answer travels with them. Without it, a "no" to init's git question
 * left the directory without a repository, and the deck it opened found none
 * and asked the same question again a second later. `--no-git` typed to init
 * travels too: "never touch git" is the person's, not one command's.
 */
export function handoffArgs({ rel, argv = [], gitPlan, gitAction, noOpen = false }) {
  const declined = argv.includes('--no-git') || (gitPlan === 'ask' && gitAction === 'skip');
  return [rel, ...(declined ? ['--no-git'] : []), ...(noOpen ? [] : ['--open'])];
}

/** Everything committed here that is not the deck — what a push would carry. */
export function notTheDeck(root, deckPath, run = gitRun) {
  try {
    const tracked = run(['ls-files'], root).split('\n').filter(Boolean);
    return splitDeckPaths(tracked, relative(root, deckPath)).foreign;
  } catch { return []; }
}

/**
 * Carry out whatever planRemote decided. Every failure is a NOTE, never an
 * exit: the deck is the product, and a remote that could not be created is a
 * line of advice rather than a reason to have failed the scaffold.
 */
export async function offerRemote(plan, { root, note, askYes, question, exec = execFileSync }) {
  const git = (args) => exec('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const push = () => {
    try {
      exec('git', ['push', '-u', 'origin', 'HEAD'], {
        cwd: root, stdio: 'ignore', timeout: 60_000, env: noPromptEnv(),
      });
      return null;
    } catch (e) { return classifyRemoteError(e); }
  };

  if (plan.action === 'skip') return;
  if (plan.action === 'hint') {
    return note('  git: no remote — this history is only on this machine'
      + ' (git remote add origin <url>, or --remote <url> next time)');
  }

  if (plan.action === 'set') {
    if (!looksLikeGitUrl(plan.url)) {
      return note(`  git: "${plan.url}" does not look like a git remote URL — no remote added`);
    }
    try { git(['remote', 'add', 'origin', plan.url]); }
    catch (e) { return note(`  git: could not add the remote — ${oneline(e)}`); }
    const why = push();
    return note(why
      ? `  git: origin added; the push failed (${why}) — retry with: git push -u origin HEAD`
      : '  git: origin added and pushed — decklight publish turns this into a page');
  }

  if (plan.action === 'ask-gh') {
    // PRIVATE, and the prompt says so. A public repository created off a
    // default-yes prompt is a disclosure, not a convenience — and `gh repo edit
    // --visibility public` is one command away for anyone who wants the
    // opposite, which a second question here would not be worth.
    const yes = await askYes('  create a PRIVATE GitHub repository and push this deck to it?'
      + ` [${plan.defaultYes ? 'Y/n' : 'y/N'}] `, plan.defaultYes);
    if (!yes) return note('  git: no remote — add one later with: gh repo create --source=. --push');
    try {
      exec('gh', ['repo', 'create', basename(root), '--private', '--source=.', '--remote', 'origin', '--push'],
        { cwd: root, stdio: 'ignore', timeout: 120_000, env: noPromptEnv() });
      return note(`  git: created a private GitHub repository from ${basename(root)} and pushed`);
    } catch (e) { return note(`  git: gh could not create the repository — ${oneline(e)}`); }
  }

  // ask-url
  const url = (await question('  paste a git remote URL so this deck is not only on this laptop'
    + ' (blank to skip): ')).trim();
  if (!url) return note('  git: no remote — add one later with: git remote add origin <url>');
  if (!looksLikeGitUrl(url)) {
    return note('  git: that does not look like a git remote URL — skipped'
      + ' (git remote add origin <url> later)');
  }
  try { git(['remote', 'add', 'origin', url]); }
  catch (e) { return note(`  git: could not add the remote — ${oneline(e)}`); }
  const why = push();
  // The remote STAYS ADDED on a failed push — that is the durable half, and it
  // is what makes the retry one command instead of two.
  return note(why
    ? `  git: origin added; the push failed (${why}) — retry with: git push -u origin HEAD`
    : '  git: origin added and pushed — decklight publish turns this into a page');
}

/**
 * Is `gh` here AND signed in? Both halves matter: `gh` installed but logged out
 * is exactly the state that turns a helpful offer into a confusing failure.
 */
export function ghReady(exec = execFileSync) {
  if (!onPath('gh')) return false;
  try {
    exec('gh', ['auth', 'status'], {
      stdio: 'ignore', timeout: 5000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return true;
  } catch { return false; }
}

/**
 * Whether to offer a remote, and by which door. Pure, like planGit above.
 *
 * The two roads are `gh` (create the repository and push in one command) and a
 * URL you paste, and which one is offered depends on whether `gh` is BOTH
 * installed and logged in — `gh` present but signed out is exactly the state
 * that turns a helpful offer into a confusing failure.
 *
 * `foreign` is how many files in the new repository are not the deck, and it
 * only changes the DEFAULT: for a directory decklight just scaffolded the
 * answer is almost certainly yes, and for one that already held somebody's
 * work — where `git add -A` has just committed all of it — the answer should
 * not be yes because they pressed return. Same question, different default,
 * and the count is why.
 */
export function planRemote({
  args = [], tty = false, haveRepo = false, hasRemote = false, ghReady = false, foreign = 0,
} = {}) {
  if (args.includes('--no-remote')) return { action: 'skip' };
  const i = args.indexOf('--remote');
  const url = i >= 0 ? args[i + 1] : null;
  if (url && !url.startsWith('-')) return { action: 'set', url };
  // Nothing to attach a remote to, or one is already attached.
  if (!haveRepo || hasRemote) return { action: 'skip' };
  if (!tty) return { action: 'hint' };
  return { action: ghReady ? 'ask-gh' : 'ask-url', defaultYes: foreign === 0 };
}

// ── the design system: a brand's deck starts on the brand ───────────────────
// Asked right after the title, and only when a CACHED catalog of a registered
// marketplace lists a design system this machine can resolve: nothing is
// fetched, so the question works on a plane and never slows init down. With
// none on offer there is no question and no new output. A pure table, like
// planGit: the rows are handed in, so it is testable without a marketplace.
export function planDesignSystem({ args = [], tty = false, inline = false, systems = [], unfetched = [], stale = [] } = {}) {
  const i = args.indexOf('--design-system');
  const ref = i >= 0 ? args[i + 1] : null;
  const off = args.includes('--no-design-system');
  if (i >= 0 && off) return { action: 'refuse', why: '--design-system and --no-design-system are mutually exclusive' };
  if (i >= 0 && (!ref || ref.startsWith('-'))) return { action: 'refuse', why: '--design-system needs a design system (name or name@marketplace)' };
  if (i >= 0 && inline) {
    return { action: 'refuse', why: '--design-system cannot start an --inline deck: a self-contained file opened from disk has'
      + ' no server to link a design system by reference (decklight bundle embeds one when the deck is handed over)' };
  }
  if (off) return { action: 'skip' };
  if (ref) return { action: 'use', ref };
  if (inline || !systems.length) return { action: 'skip' };
  if (!tty) return { action: 'hint', systems };
  return { action: 'ask', rows: systems, defaultIndex: systems.length === 1 ? 0 : null, unfetched, stale };
}

/**
 * The question as printed: one row per design system (title, reference,
 * version, and its description as a dim second line), `none` last, the
 * marketplaces the cache cannot answer for as dim lines under it, and the
 * prompt: `[1]:` when the one design system is the default, else the range.
 */
export function designSystemQuestion(plan, { color = false } = {}) {
  const dim = (s) => (color ? `${DIM}${s}${RESET}` : s);
  const lines = ['design system for this deck?'];
  plan.rows.forEach((r, n) => {
    lines.push(`  ${n + 1}  ${r.title} — ${r.qualified}${r.version ? ` ${r.version}` : ''}`);
    if (r.description) lines.push(dim(`       ${r.description}`));
  });
  lines.push(`  ${plan.rows.length + 1}  none — decklight's own themes`);
  for (const m of plan.unfetched ?? []) lines.push(dim(`  ${m} has not been fetched yet — decklight marketplace update ${m}`));
  for (const m of plan.stale ?? []) lines.push(dim(`  ${m}'s cached catalog could not be read — decklight marketplace update ${m}`));
  const prompt = plan.defaultIndex != null ? `[${plan.defaultIndex + 1}]: ` : `[1-${plan.rows.length + 1}]: `;
  return { lines, prompt };
}

/**
 * One answer to the question: `{ pick }` (a row, or null for none) or
 * `{ again: true }`. Enter takes the default, and with no default asks again;
 * a number, a name or `none` picks; anything else asks again. EOF picks none,
 * as every init question degrades.
 */
export function pickDesignSystem(answer, plan, { eof = false } = {}) {
  const a = String(answer ?? '').trim();
  if (!a) {
    if (eof) return { pick: null };
    return plan.defaultIndex != null ? { pick: plan.rows[plan.defaultIndex] } : { again: true };
  }
  if (/^\d+$/.test(a)) {
    const n = Number(a);
    if (n >= 1 && n <= plan.rows.length) return { pick: plan.rows[n - 1] };
    if (n === plan.rows.length + 1) return { pick: null };
    return { again: true };
  }
  if (/^none$/i.test(a)) return { pick: null };
  const hits = plan.rows.filter((r) => r.qualified === a || r.name === a);
  return hits.length === 1 ? { pick: hits[0] } : { again: true };
}

/** The one line a non-terminal run prints when a design system was on offer. */
export function designSystemHint(systems) {
  return `  design system: none — this machine's marketplaces offer ${systems.map((s) => s.qualified).join(', ')};`
    + ' --design-system <name@marketplace> starts a deck on one';
}

/**
 * What the cached catalogs offer, as rows: every design-system entry this
 * machine can resolve (one that needs a newer decklight, or whose checkout is
 * gone, is left out), and the marketplaces the cache cannot answer for. Cache
 * and checkouts only, never the network. A registry that does not read is
 * nothing on offer: init is not the place to fail over it.
 */
export async function availableDesignSystems(home = configHome()) {
  try {
    const { marketplaceDesignSystems, resolveDesignSystemRef } = await import('./design-system-refs.mjs');
    const { systems, unfetched, stale } = marketplaceDesignSystems(home);
    const rows = systems.filter((s) => !s.missing).map((s) => {
      const r = resolveDesignSystemRef(s.qualified, home);
      let title = typeof r.entry?.title === 'string' ? r.entry.title.trim() : '';
      if (!title && r.dir) {
        try { title = String(JSON.parse(fs.readFileSync(path.join(r.dir, 'design-system.json'), 'utf8')).title ?? '').trim(); } catch { /* the gate's to report */ }
      }
      return { name: s.name, marketplace: s.marketplace, qualified: s.qualified, title: title || s.name, version: s.version, description: s.description };
    });
    return { systems: rows, unfetched, stale };
  } catch { return { systems: [], unfetched: [], stale: [] }; }
}

/**
 * `--design-system <ref>`, resolved as `design-system add` resolves one: a
 * bare name or `name@marketplace` against the cached catalogs. Returns the
 * qualified reference, or throws a message listing what the catalogs offer.
 */
export async function resolveDesignSystemFlag(ref, home = configHome()) {
  const { loadRegistry, loadCatalog, resolveEntry } = await import('./marketplace.mjs');
  const offered = async () => {
    const { systems } = await availableDesignSystems(home);
    return systems.length ? ` — the cached catalogs offer: ${systems.map((s) => s.qualified).join(', ')}`
      : ' — no cached catalog offers a design system (decklight design-system list)';
  };
  const cats = {};
  try {
    for (const name of Object.keys(loadRegistry(home).marketplaces ?? {})) {
      const c = loadCatalog(name, home);
      if (c?.ok) cats[name] = c.manifest;
    }
  } catch (e) { throw new Error(`--design-system: ${e.message}`); }
  let hit;
  try { hit = resolveEntry(ref, cats); } catch (e) { throw new Error(`--design-system: ${e.message}${await offered()}`); }
  if (hit.entry.type !== 'design-system') throw new Error(`--design-system: ${hit.qualified} is a ${hit.entry.type}, not a design system${await offered()}`);
  return hit.qualified;
}

/**
 * The starter deck, built on a design system: exactly what `design-system
 * add <ref> <deck> --apply` writes, composed on the starter HTML before init's
 * one write. The gate first, then the reference and its source, the themes
 * and fonts it recommends, and its look (its own first theme, else the first
 * recommended one the deck can apply, and the first recommended font). The
 * title slide is its first template with a heading-hinted slot, carrying the
 * title (`titleSlideTemplate`, the insert path's slot filling). `build(slide)`
 * is the starter for a title slide (null: today's). Returns `{ html, label,
 * installs, warnings }`; throws an Error whose message says why it could not.
 */
export async function wireDesignSystem(build, qualified, { home = configHome(), titleHtml }) {
  const { resolveDesignSystemRef, setDesignSystem } = await import('./design-system-refs.mjs');
  const { checkDir } = await import('./design-system.mjs');
  const { refForDeck } = await import('./theme-refs.mjs');
  const { loadRegistry } = await import('./marketplace.mjs');
  const deps = await import('./design-system-deps.mjs');
  const { titleSlideTemplate } = await import('./design-system-edit.mjs');
  const r = resolveDesignSystemRef(qualified, home);
  if (!r.dir) throw new Error(r.missing);
  const verdict = checkDir(r.dir);
  if (!verdict.ok) {
    const p = verdict.problems[0];
    throw new Error(`it no longer passes its gate (${p.file}${p.line ? ` line ${p.line}` : ''}: ${p.msg}; decklight design-system gate ${r.dir})`);
  }
  const slide = titleSlideTemplate(verdict.manifest.name, verdict.summary?.templates ?? [], titleHtml);
  let html = build(slide);
  const deckRef = refForDeck(html, r.name, r.local, r.source ?? null);
  html = setDesignSystem(html, deckRef, true, { source: r.source ?? null, version: verdict.manifest.version }).html;
  const plan = deps.planRecommended(html, { manifest: verdict.manifest, local: r.local }, home);
  html = deps.writePlan(html, plan);
  const look = deps.lookOf(html, plan);
  if (look.differs) html = deps.applyLook(html, look);
  const commit = loadRegistry(home).marketplaces?.[r.local]?.commit ?? null;
  const installs = [
    { type: 'design-system', name: r.name, marketplace: r.local, version: r.entry.version ?? null, commit },
    ...deps.plannedInstalls(plan, home),
  ];
  const theme = configBlock(html)?.config?.theme;
  const family = plan.items.find((it) => it.kind === 'font' && it.name === look.font)?.family ?? look.font;
  const version = verdict.summary?.version ?? verdict.manifest.version;
  const label = `design system: ${verdict.manifest.title || r.name}${version ? ` ${version}` : ''} — theme ${theme}`
    + `${look.font ? `, font ${family}` : ''}${slide ? ` · title slide on ${slide.ref}` : ''}`;
  const warnings = deps.planLines({ ...plan, items: plan.items.filter((it) => it.status === 'skip') });
  return { html, label, installs, warnings, deckRef };
}

// ── the starter: basic by default, full as the choice offered ───────────────
// The same shape again: `--starter <name>` (or `--starter=<name>`) decides, a
// bare terminal run is asked, and a headless run keeps today's basic deck.
export function planStarter({ args = [], tty = false } = {}) {
  const eq = args.find((a) => a.startsWith('--starter='));
  const i = args.indexOf('--starter');
  if (!eq && i < 0) return tty ? { action: 'ask' } : { action: 'use', starter: STARTERS[0] };
  const value = eq ? eq.slice('--starter='.length) : args[i + 1];
  if (!value || value.startsWith('-')) return { action: 'refuse', why: `--starter needs a starter: ${STARTERS.join(' or ')}` };
  if (!STARTERS.includes(value)) return { action: 'refuse', why: `--starter: no starter "${value}" (${STARTERS.join(' or ')})` };
  return { action: 'use', starter: value };
}

/** The question a terminal run asks, and what an answer to it picks (Enter, or the end of input: basic). */
export const STARTER_QUESTION = 'starter: basic (a title and a build slide) or full (one slide per feature, each naming the spec section to read)? [B/f] ';
export const pickStarter = (answer = '') => (/^\s*f/i.test(answer) ? 'full' : 'basic');

// ── the skill scope: project by default, global as a proposition ────────────
// The same shape as planGit: a pure decision table over flags and the TTY
// gate. --no-skill skips skill AND question, --global-skill preselects the
// global install (skills.mjs's machinery), a bare terminal run is asked, and
// a headless run keeps today's project install byte-for-byte.
export function planSkill({ args = [], tty = false } = {}) {
  if (args.includes('--no-skill')) return { action: 'skip' };
  if (args.includes('--global-skill')) return { action: 'global' };
  return { action: tty ? 'ask' : 'project' };
}

/**
 * VS Code's completions and snippets (cli/editor-support.mjs), the same
 * shape again: a flag says, a terminal run with VS Code on the PATH is asked
 * (yes by default: the author uses it), and every other run writes nothing,
 * since a .vscode/ folder nobody's editor reads is clutter.
 */
export function planVscode({ args = [], tty = false, hasCode = false } = {}) {
  if (args.includes('--no-vscode')) return { action: 'skip' };
  if (args.includes('--vscode')) return { action: 'write' };
  return { action: tty && hasCode ? 'ask' : 'skip' };
}

/**
 * Create the repository (via the shared createRepo seam, so it starts with
 * the starter .gitignore) and commit everything init just wrote. The deck is
 * the product: every failure is reported as a one-line note, never an exit.
 * No Signed-off-by and no identity fallback — the commit is the player's, so
 * a machine with no identity leaves the files staged and says so.
 */
export function initRepo(root, { exec = execFileSync, mkRepo = createRepo } = {}) {
  const git = (a) => exec('git', a, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  let seeded = false;
  try { seeded = mkRepo(root); } catch (e) { return `  git: init failed — ${oneline(e)}`; }
  const created = `repository created${seeded ? ' (with a starter .gitignore)' : ''}`;
  try { git(['add', '-A']); } catch (e) { return `  git: add failed — ${oneline(e)}`; }
  try {
    git(['commit', '-m', 'decklight init']);
    return `  git: ${created}, everything committed`;
  } catch (e) {
    if (isIdentityError(e)) {
      return `  git: ${created}; no identity configured — files staged, commit once git config user.name/user.email is set`;
    }
    return `  git: commit failed — ${oneline(e)} (the files are staged)`;
  }
}

// ── epilogue: the player's next action, one click or one paste away ─────────
const ACCENT = '\x1b[36m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

/** OSC 8 hyperlink — progressive enhancement: the URL is always the text. */
const osc8 = (url) => `\x1b]8;;${url}\x1b\\${url}\x1b]8;;\x1b\\`;

/**
 * The colored "next steps" block init ends with. Pure: every environment
 * input is a parameter. Escape codes (color AND the OSC 8 link) appear only
 * on a TTY without NO_COLOR — piped output is plain text, and the raw URL is
 * always present so copy-paste works everywhere.
 */
export function epilogue({ deckPath, tty = false, noColor = false }) {
  const color = tty && !noColor;
  const a = (s) => (color ? `${ACCENT}${s}${RESET}` : s);
  const url = pathToFileURL(deckPath).href;
  const deck = path.relative('.', deckPath) || deckPath;
  return [
    '',
    `  ${a('open to present')}   ${color ? osc8(url) : url}`,
    `  ${a('start editing')}     decklight ${deck}`,
    '',
  ].join('\n') + '\n';
}


function starterDeck(title, themeNames, activeTheme, { inline = false, titleSlide = null, starter = 'basic' } = {}) {
  title = escapeHtml(title); // a prompt invites &, < and quotes
  // The deck is DATA (#520): slides, plus one JSON block holding its
  // configuration and the version it was written for. No runtime in the file
  // — `open`, `--no-trust` and every render reference the installed one on
  // the way out, and `bundle` embeds it at hand-over. A few KB of slides, a
  // git history that is only slides, and nothing in the file that executes.
  // `--inline` is the self-contained scaffold: double-clickable, pinned to
  // this version, about 1.4 MB before the first slide.
  if (!inline) {
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
${configBlockHtml({ theme: activeTheme })}
</head>
<body>
  <div class="decklight">
${starterSlides(title, titleSlide, { starter })}
  </div>
</body>
</html>
`;
  }
  const css = runtimeCss();
  // one <style data-theme> per theme; only the active one applies (the rest
  // carry media="not all", which the runtime's inline-theme mode toggles).
  const themeBlocks = themeNames.map((name) => {
    const theme = themeCss(name);
    const media = name === activeTheme ? '' : ' media="not all"';
    return `  <style data-theme="${name}"${media}>\n${theme}\n  </style>`;
  }).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${title}</title>
  <style data-decklight-runtime="css">
${css}
  </style>
${themeBlocks}
</head>
<body>
  <div class="decklight">
${starterSlides(title, null, { starter })}
  </div>
  <script data-decklight-runtime="js">${runtimeJs()}</script>
  <script>Decklight.init({});</script>
</body>
</html>
`;
}

/**
 * The starter slides, shared by the linked and the self-contained scaffold.
 * `title` is already escaped. `titleSlide` (`titleSlideTemplate`) puts the
 * title slide on a design system's template. `basic` is two slides: the
 * title, and a build slide that teaches the one concept every deck needs, on
 * any theme. `full` is the reference starter (cli/starter-full.mjs): one
 * slide per thing a slide can hold, each naming the SPEC section to read.
 */
function starterSlides(title, titleSlide = null, { starter = 'basic' } = {}) {
  const template = titleSlide
    ? `<section data-template="${titleSlide.ref}">\n${titleSlide.lines.map((l) => `      ${l}`).join('\n')}`
    : null;
  if (starter === 'full') {
    return fullStarterSlides(template ?? `<section>\n      <h1>${title}</h1>`, { templated: Boolean(template) });
  }
  const open = template ?? `<section>
      <h1>${title}</h1>
      <p>Made with Decklight — press → to advance, ? for every key</p>`;
  return `
    ${open}
      <aside class="notes">
        <p>Welcome. This is the title slide — say a line or two about what this deck covers.</p>
      </aside>
    </section>

    <section>
      <h2>A slide with a build</h2>
      <ul data-build="fade-up">
        <li>One attribute on the container: <code>data-build</code></li>
        <li>Each direct child becomes one build step, in document order</li>
        <li>Speaker notes segment with [click] to match — see below</li>
      </ul>
      <aside class="notes">
        <p>This slide shows its points one at a time.</p>
        <p>[click]</p>
        <p>The container opts in and the engine does the rest — not a single class on the items themselves.</p>
        <p>[click]</p>
        <p>Every press of the arrow reveals the next one, in order.</p>
        <p>[click]</p>
        <p>And the notes are cut the same way, one beat before the first point and one per point, so the voice says each as it appears. Replace this slide's content, duplicate the section for more, and you have a deck.</p>
      </aside>
    </section>
`;
}

export async function initMain(argv = process.argv.slice(2), { hasBin = onPath, env = process.env } = {}) {
  if (argv.includes('--help') || argv.includes('-h')) {
    process.stdout.write(`decklight init — scaffold a starter deck + agent skill

Usage:
  decklight init ["Deck Title"] [-o deck.html] [--dir path] [--inline [--themes …]]
                 [--starter basic|full] [--design-system <ref> | --no-design-system]
                 [--git | --no-git] [--remote <url> | --no-remote] [--no-open] [--force]
                 [--no-skill | --global-skill] [--vscode | --no-vscode]

Options:
  -o <file>       deck output path (default: deck.html)
  --dir <path>    target directory (default: current directory)
  --inline        a self-contained deck: runtime and themes embedded, so it
                  opens from disk without decklight — pinned to this version,
                  about 1.4 MB before the first slide. The default is slides
                  plus a JSON configuration block and no runtime in the file:
                  decklight serves the installed runtime into it, and
                  \`decklight bundle\` embeds it when the deck is handed over.
  --themes <sel>  with --inline, which themes to embed:
                    all           every shipped theme (default)
                    name,name,…   an explicit list (aurora stays active when
                                  included, else the first listed)
  --starter <name>
                  which slides the deck starts with:
                    basic         a title slide and a slide with a build (default)
                    full          one slide per feature (builds, notes, two
                                  columns, a table, code, math, a picture, a
                                  chart, a diagram with connectors, chapters,
                                  sources), each under a comment naming the
                                  SPEC section to read: a reference to copy from
                  (no flag: init ASKS on a TTY, and off a terminal writes basic)
  --design-system <ref>
                  start the deck on a design system a registered marketplace
                  offers (name or name@marketplace, read from the cached
                  catalogs: nothing is fetched). The deck references it and
                  takes what \`decklight design-system add <ref> <deck> --apply\`
                  gives: its recommended themes and fonts, its theme and font,
                  and a title slide on its first template with a heading slot.
                  Refused with --inline: a file opened from disk has no server
                  to link a design system (\`decklight bundle\` embeds one).
                  (a cached catalog lists one + no flag: init ASKS on a TTY,
                  and off a terminal names them in one line)
  --no-design-system
                  decklight's own themes; asks nothing about a design system
  --git           create a git repository (with a starter .gitignore) and
                  commit everything init wrote
                  (outside a repo + no flag: init ASKS on a TTY)
  --no-git        never touch git
  --remote <url>  add it as origin to the repository init creates, and push
                  (without it, a terminal run offers a private GitHub
                  repository when gh is signed in, or asks for a URL)
  --no-remote     create the repository, and ask nothing about a remote
  --no-open       start the deck without opening the browser. Once the deck
                  is written, init opens it: the default deck in write mode
                  (live reload, edits from the browser, an AI agent on A), a
                  self-contained --inline deck as a file in your browser.
                  --no-open starts the write-mode server and leaves the
                  browser to you. Off a terminal init only prints the
                  command (a server nobody can stop is never started), and
                  opens a self-contained deck's file only when --open is
                  typed.
  --force         overwrite an existing deck file (default: refuses)
  --no-skill      skip the agent skill entirely (project and global), and the
                  where-should-it-go question with it
  --global-skill  install the agent skill globally — into each PATH-detected
                  agent's config home (~/.claude, ~/.codex, …), exactly what
                  \`decklight skills --global\` installs — instead of into the
                  project; suppresses the question
  --vscode        write .vscode/ beside the deck: completions for every
                  data-* attribute Decklight reads, with its values, and
                  dl- snippets (a slide, a build, notes, a diagram, a chart,
                  a comparison). An existing .vscode/settings.json is merged,
                  never overwritten. (VS Code on the PATH + no flag: init
                  ASKS on a TTY; decklight vscode adds it to a deck later)
  --no-vscode     never write .vscode/, and ask nothing about it

Without a title argument, a terminal run asks for one (empty keeps "My Deck");
non-interactive runs scaffold "My Deck" without asking.

A terminal run is then asked which starter ("starter: basic … or full …?
[B/f]"): Enter keeps the two-slide basic deck, f writes the full one.
--starter answers it; non-interactive runs write basic without asking.

A terminal run is also asked where the skill should go ("where should the
skill go? [P/g]"): project — .claude/skills/decklight/ + AGENTS.md next to
the deck (Enter keeps it) — or global, each detected agent's config home.
Non-interactive runs keep the project install without asking.

Always writes/refreshes the skill files (they're generated from the
installed version's SPEC.md, so re-running after an upgrade updates them)
unless --no-skill is given. The deck file is only touched with --force.
`);
    return 0;
  }

  let title = null, outFile = 'deck.html', dir = '.', force = false, themesSel = 'all', inline = false;
  const args = [...argv];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-o') outFile = args[++i];
    else if (a === '--dir') dir = args[++i];
    else if (a === '--themes') themesSel = args[++i];
    else if (a === '--inline') inline = true;
    else if (a === '--force') force = true;
    else if (a === '--open' || a === '--no-open') ; // the handoff, below (--open is the default)
    else if (a === '--no-skill' || a === '--global-skill') ; // consumed by planSkill below
    else if (a === '--vscode' || a === '--no-vscode') ;   // consumed by planVscode below
    else if (a === '--git' || a === '--no-git') ; // consumed by planGit below
    else if (a === '--remote') i++;                // consumed by planRemote below
    else if (a === '--no-remote') ;                // likewise
    else if (a === '--design-system') i++;         // consumed by planDesignSystem below
    else if (a === '--no-design-system') ;         // likewise
    else if (a === '--starter') i++;               // consumed by planStarter below
    else if (a.startsWith('--starter=')) ;         // likewise
    else if (!a.startsWith('-')) title = title ?? a;
    else fail(`unknown argument: ${a}`);
  }
  if (argv.includes('--no-skill') && argv.includes('--global-skill')) {
    fail('--no-skill and --global-skill are mutually exclusive');
  }
  // a refusal, or a --design-system no cached catalog has, fails here: before
  // a question is asked or a file written
  const home = configHome(env);
  let ds = planDesignSystem({ args: argv, inline });
  if (ds.action === 'refuse') fail(ds.why);
  const starterPlan = planStarter({ args: argv, tty: Boolean(process.stdin.isTTY && process.stdout.isTTY) });
  if (starterPlan.action === 'refuse') fail(starterPlan.why);
  let dsRef = null;
  if (ds.action === 'use') {
    try { dsRef = await resolveDesignSystemFlag(ds.ref, home); } catch (e) { fail(e.message); }
  }

  // ONE readline interface for every question this run asks (title, git,
  // handoff). Lines arriving BETWEEN questions (answers typed ahead) are
  // buffered — readline drops them otherwise — and EOF/Ctrl-D at any prompt
  // keeps the default / declines, never throws.
  const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const rl = tty ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const typedAhead = [];
  rl?.on('line', (l) => typedAhead.push(l)); // only fires with no question pending
  let stdinGone = false;
  rl?.once('close', () => { stdinGone = true; });
  // `{ answer, eof }`: an empty answer is Enter, unless the input has ended
  const ask = (q) => {
    if (typedAhead.length) {
      const answer = typedAhead.shift();
      process.stdout.write(q + answer + '\n'); // the transcript still records the decision
      return Promise.resolve({ answer, eof: false });
    }
    if (!rl || stdinGone) return Promise.resolve({ answer: '', eof: true });
    // rl.question's promise never settles when the input ends mid-question
    // (observed on Node 20), so the close event doubles as the empty answer
    return new Promise((res) => {
      rl.once('close', () => res({ answer: '', eof: true }));
      rl.question(q).then((answer) => res({ answer, eof: false }), () => res({ answer: '', eof: true }));
    });
  };
  const question = async (q) => (await ask(q)).answer;
  // `defaultYes` is what a bare Enter means. It is a parameter rather than a
  // constant because the remote question flips it: for a directory decklight
  // scaffolded the answer is almost certainly yes, and for one that already
  // held somebody's work — where `git add -A` has just committed all of it —
  // it should not be yes because they pressed return.
  const askYes = async (q, defaultYes = true) => {
    const a = (await question(q)).trim();
    if (!a) return defaultYes;
    return defaultYes ? !/^n/i.test(a) : /^y/i.test(a);
  };

  title = await resolveTitle(title, { isTTY: tty, ask: question });
  const starter = starterPlan.action === 'ask' ? pickStarter(await question(STARTER_QUESTION)) : starterPlan.starter;
  const themeNames = resolveThemes(themesSel);
  const activeTheme = themeNames.includes(STARTER_THEME) ? STARTER_THEME : themeNames[0];

  const root = path.resolve(dir);
  fs.mkdirSync(root, { recursive: true });

  // status lines are dim so the epilogue's accent reads as THE next step
  const color = !!process.stdout.isTTY && !process.env.NO_COLOR;
  const note = (s) => process.stdout.write(color ? `${DIM}${s}${RESET}\n` : `${s}\n`);

  const deckPath = path.resolve(root, outFile);
  if (fs.existsSync(deckPath) && !force) {
    const rel = path.relative('.', deckPath) || outFile;
    // a collision with a decklight deck almost always means "refresh my deck's
    // runtime", not "destroy my slides" — lead with upgrade, not --force
    const deckVer = deckRuntimeVersion(fs.readFileSync(deckPath, 'utf8'));
    if (deckVer !== undefined) {
      const versions = deckVer ? ` (deck has runtime ${deckVer}, installed is ${PKG.version})` : '';
      fail(`${rel} is already a decklight deck${versions}
  run \`decklight upgrade ${rel}\` to refresh its runtime and keep your slides,
  or pass --force to replace it with a fresh starter deck`);
    }
    fail(`${rel} already exists — pass --force to overwrite`);
  }
  // ── the design system: asked right after the title, wired before the write
  const deckRel = path.relative('.', deckPath) || outFile;
  if (ds.action === 'skip' && !inline && !argv.includes('--no-design-system')) {
    ds = planDesignSystem({ args: argv, tty, inline, ...(await availableDesignSystems(home)) });
  }
  if (ds.action === 'ask') {
    const { lines, prompt } = designSystemQuestion(ds, { color });
    for (const l of lines) process.stdout.write(`${l}\n`);
    for (;;) {
      const { answer, eof } = await ask(prompt);
      const r = pickDesignSystem(answer, ds, { eof });
      if (r.again) continue;
      dsRef = r.pick?.qualified ?? null;
      break;
    }
  }
  const plainNote = 'slides and a config block, no runtime in the file — decklight bundle embeds it to send';
  let body = starterDeck(title, themeNames, activeTheme, { inline, starter });
  let themeNote = !inline ? `theme: ${activeTheme} · ${plainNote}`
    : themeNames.length === 1
      ? `theme: ${themeNames[0]}`
      : `${themeNames.length} themes, ${activeTheme} active`;
  let wired = null, dsNote = null;
  if (dsRef) {
    // a failure here costs a note and a plain deck, never the scaffold
    try {
      wired = await wireDesignSystem((titleSlide) => starterDeck(title, themeNames, activeTheme, { titleSlide, starter }),
        dsRef, { home, titleHtml: escapeHtml(title) });
      body = wired.html;
      themeNote = `${wired.label} · ${plainNote}`;
    } catch (e) {
      dsNote = `  design system: ${dsRef} not wired in — ${String(e?.message ?? e).replace(/\s+/g, ' ')}; the deck starts plain`
        + ` (decklight design-system add ${dsRef} ${deckRel} --apply retries)`;
    }
  }
  fs.writeFileSync(deckPath, body);
  note(`created ${deckRel} (${starter === 'full' ? 'full starter: one slide per feature · ' : ''}${themeNote})`);
  if (dsNote) note(dsNote);
  if (ds.action === 'hint') note(designSystemHint(ds.systems));
  if (wired) {
    for (const l of wired.warnings) note(l);
    try {
      const { recordInstall } = await import('./marketplace.mjs');
      for (const inst of wired.installs) recordInstall(inst, home);
    } catch (e) { note(`  design system: the deck uses it, but installed.json could not record it — ${oneline(e)}`); }
  }

  // ── the skill — project scope by default, global as a proposition ────────
  let skill = planSkill({ args: argv, tty }).action;
  if (skill === 'ask' || skill === 'global') {
    // global targets the PATH-detected set, exactly like bare `decklight
    // skills`; nothing detected falls back to Claude — init's existing bias
    const detected = detectedTargets(hasBin);
    const targets = detected.length ? detected : ['claude'];
    if (skill === 'ask') {
      const projDir = path.relative('.', path.join(root, '.claude', 'skills', 'decklight')) || '.';
      const homes = targets.map((k) => display(TARGETS[k].home(env))).join(', ');
      note('  the agent skill teaches AI coding agents how to author this deck. two scopes:');
      note(`    project (p)  ${projDir}/ + AGENTS.md — this directory only`);
      note(`    global  (g)  ${homes} — every project (${targets.map((k) => TARGETS[k].label).join(', ')})`);
      skill = /^g/i.test((await question('  where should the skill go? [P/g] ')).trim())
        ? 'global' : 'project';
    }
    // the skill is derived content (same rationale as the project refresh
    // below), so init forces past skills' clobber guard on a re-run
    if (skill === 'global') installGlobalSkill(targets, { env, force: true, detected: detected.length > 0 });
  }

  if (skill === 'project') {
    const skillDir = path.join(root, '.claude', 'skills', 'decklight');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), claudeSkillMd());
    fs.writeFileSync(path.join(skillDir, 'reference.md'), referenceDoc());
    note(`wrote .claude/skills/decklight/{SKILL.md,reference.md} (v${PKG.version})`);
    // the marketplace skills in your library go beside it (#880)
    const handedOn = [];
    syncLibrarySkills(path.join(root, '.claude', 'skills'), handedOn);
    for (const line of handedOn.filter(Boolean)) note(line);

    const agentsPath = path.join(root, 'AGENTS.md');
    const section = agentsSection(undefined, { librarySkills: librarySkills() });
    if (!fs.existsSync(agentsPath)) {
      fs.writeFileSync(agentsPath, `# Agent notes\n\n${section}`);
      note('created AGENTS.md');
    } else {
      const existing = fs.readFileSync(agentsPath, 'utf8');
      const markerRe = new RegExp(`${AGENTS_MARKER}[\\s\\S]*?${AGENTS_MARKER}\\n?`);
      if (markerRe.test(existing)) {
        fs.writeFileSync(agentsPath, existing.replace(markerRe, section));
        note('refreshed the Decklight section in AGENTS.md');
      } else {
        fs.writeFileSync(agentsPath, existing.replace(/\n*$/, '\n\n') + section);
        note('appended a Decklight section to AGENTS.md');
      }
    }
  }

  // ── VS Code's completions and snippets, before git so the commit has them ─
  let vscode = planVscode({ args: argv, tty, hasCode: hasBin('code') }).action;
  if (vscode === 'ask') {
    vscode = (await askYes('  add VS Code completions and snippets for Decklight (.vscode/)? [Y/n] ')) ? 'write' : 'skip';
  }
  if (vscode === 'write') for (const line of writeEditorSupport(root)) note(line);

  // ── the git offer — dev's question, asked at the natural moment ──────────
  const plan = planGit({ args: argv, tty, inRepo: inGitRepo(root) });
  let { action } = plan;
  if (action === 'ask') {
    action = (await askYes('  create a git repository so every version of the deck is kept? [Y/n] '))
      ? 'create' : 'skip';
  }
  if (action === 'create') {
    note(initRepo(root));
    // Stated, not asked: the mode is already the default, so a fifth prompt
    // would only offer what is on. The line names the flag that turns it off.
    note('  your edits are snapshotted as you go and committed when you press K;'
      + " an agent's edit commits itself, with its own message (--git-mode timer for a plain cadence)");
  }
  else if (action === 'hint') note('  git: no repository here — pass --git to create one and keep every version of the deck');

  // ── the remote offer — the deck exists nowhere else until this happens ───
  // ONLY for a repository decklight just created. A repo that was already here
  // is somebody else's — it may be a monorepo, a checkout, a subdirectory of
  // something larger — and offering to publish it because a deck was scaffolded
  // inside it would be presumptuous. decklight's repositories are decklight's
  // to ask about; everyone else's are not.
  if (action === 'create') {
    const foreignFiles = notTheDeck(root, deckPath);
    const remote = planRemote({
      args: argv,
      tty,
      haveRepo: inGitRepo(root),
      hasRemote: remoteNames(root).length > 0,
      ghReady: (argv.includes('--remote') || !tty) ? false : ghReady(),
      foreign: foreignFiles.length,
    });
    // What would actually be pushed, said BEFORE the question rather than
    // discovered after it: `initRepo` runs `git add -A`, so a decklight init in
    // a directory that already held work has just committed all of it.
    if (['ask-gh', 'ask-url'].includes(remote.action) && foreignFiles.length) {
      for (const line of foreignWarning(
        { total: foreignFiles.length + 1, own: [], foreign: foreignFiles },
        { verb: 'push', scope: 'everything in this directory' },
      ) ?? []) note(`  ${line}`);
    }
    await offerRemote(remote, { root, note, askYes, question });
  }

  process.stdout.write(epilogue({ deckPath, tty: !!process.stdout.isTTY, noColor: !!process.env.NO_COLOR }));

  // ── the handoff: the deck opens ───────────────────────────────────────────
  // The epilogue names the command, and on a terminal init runs it, because
  // the deck opened as a FILE is one where E, A and L all answer "needs
  // decklight <deck>": the newcomer's first three keystrokes would hit the one
  // command they have not seen yet. `--no-open` keeps the browser closed and
  // nothing else: the server still starts. A run that is not on a terminal —
  // a script, an agent, CI — never has a server started for it, since nobody
  // is there to stop one; the epilogue is the whole handoff there. Everything
  // init printed stays on screen above the deck's banner.
  rl?.close();
  const noOpen = argv.includes('--no-open');
  // A self-contained --inline deck IS the
  // presentation: there is no server to hand it to, so it opens as a file —
  // last of the writes, so every "created/wrote" line is on screen before
  // the browser steals focus. Off a terminal only a typed --open opens it:
  // a browser nobody asked for is not what a script wants.
  if (inline) {
    if (!noOpen && (tty || argv.includes('--open'))) await openDeck(deckPath);
    return undefined;
  }
  if (!tty) return undefined;
  const rel = path.relative(root, deckPath);
  const cli = fileURLToPath(new URL('./decklight.mjs', import.meta.url));
  // the banner has been printed once, by this run; the child is the same version
  const r = spawnSync(process.execPath, [cli, ...handoffArgs({ rel, argv, gitPlan: plan.action, gitAction: action, noOpen })],
    { stdio: 'inherit', cwd: root, env: { ...process.env, DECKLIGHT_BANNER: '1' } });
  return r.status ?? 0;
}

if (isMain(import.meta.url)) process.exitCode = await runMain('init', initMain);
