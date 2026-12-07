// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The review routes — SPEC REVIEW — as one thing every server that opens a
// deck registers, whichever way it was opened:
//
//   GET  /deck/review/comments    what has been said
//   POST /deck/review/comments    append one record: a comment, a resolve, a
//                            reopen, a delete or a re-anchor (`op`, naming the
//                            comment by `re`)
//   POST /deck/review/submit      push what was said to a branch of its own
//
// What a page needs to know before it comments (`review` on /deck/ping: the
// mode, whether comments commit, who is writing, the store) comes from
// `ping()` here too. The edit server adds the owner's routes beside these
// (/deck/review/incoming, /deck/review/at: a fetch, a look into git history),
// registered by it alone, the way the no-trust mode alone registers
// /deck/upstream. A reviewer's comment is resolved through THIS route, by an
// op in the author's own sidecar naming the reviewer's id.
//
// A review is
// something you can do in either mode of the one server: without trust, where the
// sidecar is the only file the process will ever write, and write mode, where
// it is one file among the deck's own. What is written is the same either way:
// an append to `<deck>.review.jsonl`, never a rewrite, which is what lets two
// reviewers' files merge and keeps the deck byte for byte as it was.

import { appendFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { commitSubject, oneline, ensureReviewAttribute } from './git.mjs';
import { reviewPathFor, parseReview, serializeRecord, newId, mergeById, slugUser } from './review-store.mjs';
import { appendToReviewRef, reviewState, reviewRef } from './review-ref.mjs';

/** The reviewer, as git knows them: "Name <email>", either half, or ''. */
export function reviewerIdentity(cwd, exec = execFileSync) {
  const cfg = (key) => {
    try { return exec('git', ['config', key], { cwd, encoding: 'utf8' }).trim(); } catch { return ''; }
  };
  const name = cfg('user.name');
  const email = cfg('user.email');
  if (name && email) return `${name} <${email}>`;
  return name || email || '';
}

/**
 * The record a posted comment becomes.
 *
 * Pure, so the shape is testable without a server: the browser sends what it
 * knows about the slide (its number, title and fingerprint) and the server adds
 * what only it knows (who, when, and which commit of the deck was on screen).
 *
 * `body` is the reviewer's own prose and is stored verbatim — it is data here,
 * never an argument to anything. The one place it could reach a command line is
 * a commit subject, and that goes through `commitSubject`.
 */
export function reviewRecord(input, { by, at, deck, id }) {
  const rec = { id, at, ...(by ? { by } : {}), ...(deck ? { deck } : {}) };
  rec.slide = Number(input.slide);
  if (input.title) rec.title = String(input.title).slice(0, 200);
  if (input.fp) rec.fp = String(input.fp).slice(0, 32);
  rec.body = String(input.body);
  return rec;
}

/** What a posted comment must carry to be worth storing, or the reason it is not. */
export function commentProblem(input) {
  if (!input || typeof input !== 'object') return 'not a comment';
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  if (!body) return 'a comment needs something in it';
  if (body.length > 4000) return 'that comment is longer than 4000 characters';
  const n = Number(input.slide);
  if (!Number.isInteger(n) || n < 1 || n > 9999) return 'a comment belongs to a slide';
  return null;
}

/** The most a comment's request body may be: prose, not an upload. */
export const REVIEW_BODY_MAX = 1e5;

/**
 * The routes for one deck.
 *
 * `inRepo` says whether the deck sits in a git repository (which commit of it
 * a comment is about is recorded only then); `gitOn` whether each comment is
 * committed by itself as it lands (no-trust mode does, write mode leaves the
 * sidecar to the deck's own commits); `mode` is what the ping says the server
 * is ('no-trust' | 'write'); `out` is the terminal; `onSubmitted` is told
 * when a submit went through, for the exit line.
 */
export function createReviewRoutes(deckPath, { inRepo = false, gitOn = false, mode = 'no-trust', out = process.stdout, onSubmitted = () => {}, onRecord = () => {}, mine = null, gitQueue = null } = {}) {
  // Both may be functions: the one server changes mode mid-session, and what
  // the ping says and whether a comment commits follow the mode of the moment.
  const modeOf = typeof mode === 'function' ? mode : () => mode;
  const commits = typeof gitOn === 'function' ? gitOn : () => gitOn;
  const deckDir = dirname(deckPath);
  const name = basename(deckPath);
  const storePath = reviewPathFor(deckPath);
  const storeName = basename(storePath);
  const by = inRepo ? reviewerIdentity(deckDir) : '';
  // The slug the review branches carry (REVIEW: a review is a branch). Every
  // reader here folds the sidecar with the branches this slug names.
  const who = inRepo ? slugUser(by) : '';
  // WHICH VERSION OF THE DECK a comment is about: provenance, not bookkeeping,
  // so it is gated on being in a repository and not on committing.
  const deckHead = () => {
    if (!inRepo) return null;
    try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: deckDir, encoding: 'utf8' }).trim(); }
    catch { return null; }
  };
  const json = (res, code, body) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  /** The `review` block of /deck/ping: what a page needs to know before it comments. */
  const ping = () => ({ mode: modeOf(), git: commits(), by: by || null, store: storeName,
    ...(commits() ? { branch: reviewRef(who).slice('refs/heads/'.length) } : {}) });
  const list = async () => {
    // ONE reader (review-ref.mjs `reviewState`): the sidecar beside the deck
    // and this reviewer's local review branches, merged by id. `skipped`
    // travels rather than being swallowed: a reader showing fewer comments
    // than the file holds should be able to say so.
    const reviewer = commits() ? who : '';
    const { records, skipped } = gitQueue && inRepo
      ? await gitQueue.job('reviewState', deckPath, reviewer) : reviewState(deckPath, reviewer);
    if (!mine) return { ok: true, records, skipped };
    // …and what this reviewer already submitted, as the remote holds it
    // (REVIEW): merged by id behind the sidecar, so a comment that is in
    // both is one, and one her local branch lost is still hers to see.
    let remote = { state: 'none', records: [], branches: [] };
    try { remote = await mine(); } catch { /* the sidecar alone, then */ }
    return { ok: true, records: mergeById(records, remote.records).records, skipped,
      mine: { state: remote.state, branches: remote.branches } };
  };
  /**
   * Store one record. Where it goes is the mode's (REVIEW):
   *
   *   no-trust, in a repository, git not off — a commit of its own on this
   *     reviewer's LOCAL review branch (`review/<me>-<date>`), never the
   *     sidecar in the work tree and never the checked-out branch, so her
   *     pull never diverges and a reset never loses a comment. `committed`
   *     says so and `branch` names it.
   *
   *   otherwise — appended to the sidecar beside the deck: write mode (the
   *     author's own file, which K commits with the deck), no repository (the
   *     file IS the deliverable, for --import), or --no-git (asked for).
   *
   * `{ ok, id?, committed, branch? }` or `{ ok: false, error, code }`.
   */
  const append = (rec, subject) => {
    const line = `${serializeRecord(rec)}\n`;
    // The reviewer's own prose reaching a command line, so it goes through
    // the sanitizer every other untrusted subject does: one line, capped,
    // never leading `-`.
    if (commits()) {
      try {
        const r = appendToReviewRef(deckPath, line, subject, { who });
        onRecord(rec, {});
        return { ok: true, ...(rec.id ? { id: rec.id } : {}), committed: true, branch: r.branch };
      } catch (e) { return { ok: false, code: 500, error: oneline(e) }; }
    }
    try {
      // Append, never rewrite — that is what makes `merge=union` work and a
      // second reviewer harmless.
      appendFileSync(storePath, line);
    } catch (e) { return { ok: false, code: 500, error: oneline(e) }; }
    // …and `merge=union` works only when the repository says so: the first
    // record in a repository writes the attribute, carried by the deck's
    // next commit (write mode, onRecord).
    const attr = inRepo ? ensureReviewAttribute(deckDir) : null;
    onRecord(rec, { wrote: attr });
    return { ok: true, ...(rec.id ? { id: rec.id } : {}), committed: false };
  };
  /**
   * Store one record: a NEW comment (no `op`), a resolve (`op: 'resolve', re`),
   * a reopen (`op: 'reopen', re`: the resolve taken back, as a line of its own
   * so the file stays a log), a delete (`op: 'delete', re`: the comment
   * withdrawn by whoever wrote it, folded out of every view, its line kept)
   * or a re-anchor (`op: 'anchor', re, slide`: a comment moved to the slide
   * somebody is looking at, the reconciliation for a slide deleted or
   * rewritten past what fingerprint and title can find).
   * All five are appends: this file is never rewritten. There is no reply
   * (REVIEW): a comment is one-way, and a record that names another with no
   * `op` is refused rather than stored as one.
   */
  const post = (body) => {
    let input;
    try { input = JSON.parse(body || '{}'); } catch { return { ok: false, code: 400, error: 'bad payload' }; }
    const { op, re, slide, title, fp } = input;
    if (op === undefined) {
      const bad = commentProblem(input);
      if (bad) return { ok: false, code: 400, error: bad };
      const rec = reviewRecord(input, { by, at: new Date().toISOString(), deck: deckHead(), id: newId() });
      const r = append(rec, commitSubject(`review: ${rec.body}`, `review: a comment on ${name}`));
      if (r.ok) out.write(`  comment on slide ${rec.slide} → ${r.committed ? `${r.branch} (a commit on your review branch)` : storeName}\n`);
      return r;
    }
    if (!['anchor', 'resolve', 'reopen', 'delete'].includes(op)) return { ok: false, code: 400, error: 'a record is a comment, a resolve, a reopen, a delete or a move' };
    if (typeof re !== 'string' || !/^[a-z0-9]{1,12}$/.test(re)) return { ok: false, code: 400, error: 'bad comment id' };
    if (op === 'anchor') {
      const n = Number(slide);
      if (!Number.isInteger(n) || n < 1 || n > 9999) return { ok: false, code: 400, error: 'an anchor needs a slide' };
      if (title !== undefined && (typeof title !== 'string' || title.length > 500)) return { ok: false, code: 400, error: 'bad title' };
      if (fp !== undefined && (typeof fp !== 'string' || !/^[0-9a-f]{1,16}$/.test(fp))) return { ok: false, code: 400, error: 'bad fingerprint' };
    }
    const at = new Date().toISOString();
    // An op records no deck version: it is about the comment, not about the
    // slide.
    const rec = op === 'anchor'
      ? { op: 'anchor', re, slide: Number(slide), ...(title !== undefined ? { title } : {}), ...(fp !== undefined ? { fp } : {}), at, ...(by ? { by } : {}) }
      : { op, re, at, ...(by ? { by } : {}) };
    const r = append(rec, op === 'anchor'
      ? commitSubject(`review: move ${re} to slide ${rec.slide}`, 'review: re-anchor a comment')
      : commitSubject(`review: ${op} ${re}`, `review: ${op} a comment`));
    if (r.ok) out.write(`  review: ${op === 'anchor' ? `moved ${re} to slide ${rec.slide}` : op === 'resolve' ? `resolved ${re}` : op === 'reopen' ? `reopened ${re}` : `deleted ${re}`}${r.committed ? ` → ${r.branch}` : ''}\n`);
    return r;
  };
  const submit = async () => {
    // The browser NEVER runs git: it asks, and this server — the only thing
    // in the room holding a capability — does the pushing, with the same
    // code the typed `comments submit` runs.
    try {
      let result;
      let lines;
      if (gitQueue) {
        ({ result, lines } = await gitQueue.job('reviewSubmit', deckPath));
      } else {
        const { submitReview } = await import('./review-submit.mjs');
        lines = [];
        result = submitReview(deckPath, { out: { write: (line) => lines.push(line) } });
      }
      out.write(lines.join(''));
      onSubmitted();
      return { ok: true, branch: result.branch, comments: result.comments, resubmit: result.resubmit };
    } catch (e) {
      // A refusal (no remote, nothing to send) arrives with its way forward
      // in the message — the browser toasts it verbatim.
      return { ok: false, code: 500, error: String(e?.message ?? e) };
    }
  };

  /** Is `url` one of these routes? The caller reads the body (REVIEW_BODY_MAX) before `handle`. */
  const matches = (req, url) => url.pathname === '/deck/review/comments' || url.pathname === '/deck/review/submit';
  /** Answer the request; true when it was one of these routes. `body` is the POST text. */
  async function handle(req, res, url, body = '') {
    if (!matches(req, url)) return false;
    if (req.method === 'GET' && url.pathname === '/deck/review/comments') { json(res, 200, await list()); return true; }
    if (req.method === 'POST' && url.pathname === '/deck/review/comments') {
      let r;
      if (gitQueue && inRepo) {
        const job = await gitQueue.job('reviewPost', deckPath, { inRepo, gitOn: commits(), mode: modeOf() }, body);
        r = job.result;
        if (job.record) onRecord(...job.record);
        out.write(job.lines.join(''));
      } else r = post(body);
      json(res, r.ok ? 200 : r.code, r.ok ? r : { ok: false, error: r.error });
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/deck/review/submit') {
      const r = await submit();
      json(res, r.ok ? 200 : r.code, r.ok ? r : { ok: false, error: r.error });
      return true;
    }
    return false;
  }

  return { handle, matches, ping, list, post, submit, storePath, storeName, by, name };
}
