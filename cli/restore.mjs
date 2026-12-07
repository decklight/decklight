#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * decklight restore — a deck's durable history, and the way back to any of it.
 *
 *   decklight restore <deck.html>          list the commits that touched it
 *   decklight restore <deck.html> <hash>    put the deck back to that commit
 *
 * This is the git-level sibling of the in-memory Z/⇧Z stack (SPEC PRESENTING): it
 * survives a restart and spans whole agent sessions, so it is what you reach
 * for to undo a run rather than a keystroke.
 *
 * Restoring is NON-DESTRUCTIVE. Commit N's content is written as a NEW commit
 * on top; history is never rewritten and `git reset --hard` is never run. So
 * overshooting costs nothing — restore forward again and the round trip is
 * two more commits, not a lost afternoon. And because a restore only ever
 * ADDS, the deck you were on a moment ago is itself still in the list.
 *
 * Only the deck file is touched, matching the autocommit's single-file
 * staging: a restore is not a checkout of somebody's whole tree.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve, dirname, relative, basename } from 'node:path';
import { deckSections } from '../tools/deck-html.mjs';
import { writeFileAtomic } from '../tools/atomic-write.mjs';
import { isMain } from '../tools/args.mjs';
import { git, inGitRepo, isIdentityError, oneline, GIT_MAX_BUFFER } from './git.mjs';

// A control character, written as an escape so no editor can silently strip
// it: a commit subject may contain any printable character, so a printable
// separator would corrupt the row the first time someone used it in a message.
const SEP = '\x01';

/**
 * The commits that touched this deck, newest first:
 * `{ hash, when, subject, full }`.
 *
 * `full` is the unabbreviated hash, and it is here for one reason: marking a
 * commit as unpushed means comparing it against `rev-list`'s output, and
 * `%h`'s abbreviation length is a repository setting that can differ between
 * the two commands. Comparing abbreviations is a bug that only appears in big
 * repositories, which is the worst kind.
 *
 * `run` is the git invoker, injected so this is testable without a repo.
 * Returns [] for a file git has never seen.
 */
export function deckHistory(deckPath, cwd, run = git) {
  const rel = relative(cwd, deckPath) || basename(deckPath);
  const out = run(['log', `--format=%h${SEP}%ar${SEP}%s${SEP}%H`, '--', rel], cwd);
  if (!out) return [];
  return out.split('\n').filter(Boolean).map((line) => {
    const [hash, when, subject, full] = line.split(SEP);
    return { hash, when, subject, full };
  });
}

/**
 * How many commits deep the per-version stats go.
 *
 * Every stat below is CHEAP except one: the slide count, which can only be had
 * by reading the whole deck at that revision, and a bundled deck is most of a
 * megabyte. Thirty of those is ~20 MB through one pipe — fine — and three
 * hundred is not. Rows past the limit simply carry no badge, which is the
 * right failure: a number missing from row 40 costs nothing, and a two-second
 * stall every time somebody presses H costs the feature.
 */
export const STAT_DEPTH = 30;

/** Slides in a deck's source, in the same order as the editor. */
export const countSlides = (html) => deckSections(String(html ?? '')).slides.length;

/**
 * `git log --numstat`'s output, as `full hash → { add, del }`. Pure.
 *
 * The shape is a hash line, a blank line, then one tab-separated numstat row
 * per path. No separator is needed to tell them apart: a numstat row always
 * contains tabs and a hash line never does, so the hash is recognised by being
 * a hash. `-` where a count should be is git saying "binary" — that is a null,
 * not a zero, and a deck that someone checked in with a `binary` gitattribute
 * must not be reported as having changed nothing.
 */
export function parseNumstat(out) {
  const stats = new Map();
  let full = null;
  for (const line of String(out ?? '').split('\n')) {
    if (/^[0-9a-f]{40,64}$/.test(line)) { full = line; continue; }
    if (!full || !line.includes('\t')) continue;
    const [add, del] = line.split('\t');
    stats.set(full, {
      add: add === '-' ? null : Number(add),
      del: del === '-' ? null : Number(del),
    });
  }
  return stats;
}

/**
 * `git cat-file --batch`'s output, as `hash → slide count`. Pure.
 *
 * The format is a header line (`<oid> <type> <size>`), exactly `size` BYTES of
 * content, then a newline — so the walk is by byte offset and never by
 * splitting on newlines, which would desynchronise on the first deck
 * containing one. A revision git cannot resolve answers `<name> missing`, with
 * no content at all; that row just gets no count.
 *
 * `hashes` is the request order, which is also the reply order — that is the
 * contract of `--batch`, and it is why the answers need no keys of their own.
 */
export function parseCatFileBatch(buf, hashes) {
  const out = new Map();
  let at = 0;
  for (const hash of hashes) {
    const nl = buf.indexOf(10, at);
    if (nl < 0) break;
    const head = buf.toString('utf8', at, nl);
    at = nl + 1;
    if (/\b(missing|ambiguous)$/.test(head)) continue;
    const size = Number(head.split(' ')[2]);
    if (!Number.isFinite(size)) break;
    out.set(hash, countSlides(buf.toString('utf8', at, at + size)));
    at += size + 1;                       // the trailing newline --batch adds
  }
  return out;
}

/**
 * Decorate history entries with what each version WAS and what it CHANGED:
 * `slides`, `add`, `del`. Mutates and returns `entries`.
 *
 * Two git invocations for the whole list, not two per row — a history overlay
 * that spawned sixty processes to draw sixty rows would be slower than the
 * thing it is showing you. Everything here is a local object read: no network,
 * no working tree, nothing written.
 *
 * Best-effort by construction. A repository that cannot answer leaves the
 * fields undefined and the overlay draws the row without badges, because the
 * hash and the subject are the part you actually navigate by.
 */
export function decorateHistory(entries, deckPath, cwd, {
  depth = STAT_DEPTH, run = git, exec = execFileSync,
} = {}) {
  if (!entries.length) return entries;
  const rel = relative(cwd, deckPath) || basename(deckPath);
  try {
    const stats = parseNumstat(run(['log', '--format=%H', '--numstat', '--', rel], cwd));
    for (const e of entries) {
      const s = stats.get(e.full);
      if (s) { e.add = s.add; e.del = s.del; }
    }
  } catch { /* counts are a nicety; the list is the feature */ }
  try {
    const heads = entries.slice(0, depth).map((e) => e.full);
    const buf = exec('git', ['cat-file', '--batch'], {
      cwd,
      input: heads.map((h) => `${h}:${rel}\n`).join(''),
      maxBuffer: GIT_MAX_BUFFER,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const slides = parseCatFileBatch(buf, heads);
    for (const e of entries) if (slides.has(e.full)) e.slides = slides.get(e.full);
  } catch { /* ditto */ }
  return entries;
}

/** One list row, aligned enough to scan: `a1b2c3d · 2 hours ago · subject`. */
export function formatEntry({ hash, when, subject }, pad = 14) {
  return `${hash}  ${String(when).padEnd(pad)}  ${subject}`;
}

/**
 * Read the deck's content AT `ref` without going through git()'s trim — a
 * deck's trailing newline is content, and a restore that quietly reformats
 * the file is not a restore.
 *
 * `maxBuffer` is the whole of #508: a deck over Node's 1 MB default made this
 * THROW `ENOBUFS` rather than return, which the preview route reported as
 * "no such revision" and the panel drew as a black rectangle. Single-file
 * decks are over that cap as a matter of course.
 */
export const isCommitHash = (ref) => typeof ref === 'string' && ref.length >= 4 && ref.length <= 64 && !/[^0-9a-f]/i.test(ref);
export const HASH_REQUIRED = 'a version is named by its hash';

function showAt(ref, rel, cwd, exec = execFileSync) {
  if (!isCommitHash(ref)) throw new Error(HASH_REQUIRED);
  return exec('git', ['show', '--end-of-options', `${ref}:./${rel}`], {
    cwd, encoding: 'utf8', maxBuffer: GIT_MAX_BUFFER, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * The deck exactly as it was at `ref` — what the restore overlay previews
 * before you commit to going back (#129). Throws on an unknown ref.
 */
export function deckAt(deckPath, ref, cwd, exec = execFileSync) {
  const rel = relative(cwd, deckPath) || basename(deckPath);
  return showAt(ref, rel, cwd, exec);
}

/**
 * Give a previewed deck a root `<base>`, because it is served from `/deck/edit/`
 * rather than the root and every relative `../dist` and `./casts` path in it
 * would otherwise resolve one directory too deep — a preview with no runtime.
 *
 * `<head>` is optional in HTML, so a deck can perfectly well not have one:
 * fall through to `<html>`, then to the front of the document, rather than
 * silently doing nothing. An author's own `<base>` is left alone.
 */
export function withBaseHref(html, href = '/') {
  const tag = `<base href="${href}">`;
  if (/<base\b/i.test(html)) return html;
  if (/<head(\s[^>]*)?>/i.test(html)) return html.replace(/<head(\s[^>]*)?>/i, (m) => m + tag);
  if (/<html(\s[^>]*)?>/i.test(html)) return html.replace(/<html(\s[^>]*)?>/i, (m) => `${m}<head>${tag}</head>`);
  return tag + html;
}

/** Commit just the deck, falling back to a decklight identity like autocommit. */
function commitDeck(rel, cwd, message, run = git) {
  run(['add', '--', rel], cwd);
  try {
    run(['commit', '-m', message, '--', rel], cwd);
  } catch (e) {
    if (!isIdentityError(e)) throw e;
    run(['-c', 'user.name=decklight', '-c', 'user.email=decklight@localhost',
      'commit', '-m', message, '--', rel], cwd);
  }
}

/**
 * Put `deckPath` back to `ref`, as a new commit on top.
 *
 * Uncommitted work is never silently discarded: if the deck has unsaved
 * changes they are committed first, so the state you were in is itself
 * recoverable from the list afterwards. Content is read BEFORE anything is
 * written, so an unknown ref cannot leave a half-restored file.
 */
export function restoreDeck(deckPath, ref, cwd, { run = git, exec = execFileSync } = {}) {
  const rel = relative(cwd, deckPath) || basename(deckPath);
  const content = showAt(ref, rel, cwd, exec); // throws on an unknown ref — before any write
  const short = run(['rev-parse', '--short', '--end-of-options', ref], cwd);

  const dirty = !!run(['status', '--porcelain', '--', rel], cwd);
  if (dirty) commitDeck(rel, cwd, `decklight: save before restoring ${short}`, run);

  writeFileAtomic(deckPath, content);
  const changed = !!run(['status', '--porcelain', '--', rel], cwd);
  if (changed) commitDeck(rel, cwd, `decklight: restore ${short}`, run);
  return { short, savedFirst: dirty, changed };
}

const HELP = `decklight restore — a deck's history, and the way back to any of it

Usage:
  decklight restore <deck.html>            list the commits that touched the deck
  decklight restore <deck.html> <hash>      restore the deck to that commit

Restoring writes that version as a NEW commit on top — history is never
rewritten, so overshooting is free: restore forward again. Only the deck file
is touched, and uncommitted changes are committed first rather than lost.`;

export async function restoreMain(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) { console.log(HELP); return 0; }
  const [deckArg, ref] = argv.filter((a) => !a.startsWith('-'));
  if (!deckArg) { console.error('decklight restore: name the deck to restore\n\n' + HELP); return 1; }

  const deckPath = resolve(deckArg);
  if (!existsSync(deckPath)) { console.error(`decklight restore: no such file: ${deckArg}`); return 1; }
  const cwd = dirname(deckPath);
  if (!inGitRepo(cwd)) {
    console.error(`decklight restore: ${basename(deckPath)} is not in a git repository — there is no history to restore`);
    return 1;
  }

  let entries;
  try { entries = deckHistory(deckPath, cwd); }
  catch (e) { console.error(`decklight restore: could not read the history: ${oneline(e)}`); return 1; }
  if (!entries.length) {
    console.error(`decklight restore: git has no record of ${basename(deckPath)} — commit it once and this becomes useful`);
    return 1;
  }

  if (!ref) {
    const pad = Math.max(...entries.map((e) => e.when.length));
    console.log(`${basename(deckPath)} — ${entries.length} commit${entries.length === 1 ? '' : 's'}, newest first:\n`);
    for (const e of entries) console.log('  ' + formatEntry(e, pad));
    console.log(`\nRestore one with:  decklight restore ${deckArg} ${entries[Math.min(1, entries.length - 1)].hash}`);
    return 0;
  }

  let result;
  try { result = restoreDeck(deckPath, ref, cwd); }
  catch (e) { console.error(`decklight restore: cannot restore ${ref}: ${oneline(e)}`); return 1; }

  if (result.savedFirst) console.log(`  uncommitted changes committed first — they are in the list too`);
  if (!result.changed) { console.log(`${basename(deckPath)} was already at ${result.short} — nothing to do`); return 0; }
  console.log(`${basename(deckPath)} restored to ${result.short} — as a new commit, so you can restore forward again`);
  return 0;
}

if (isMain(import.meta.url)) process.exit(await restoreMain());
