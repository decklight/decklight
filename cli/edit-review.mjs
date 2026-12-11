// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { gitAsync, gitAvailable, inGitRepo, oneline } from './git.mjs';
import { dirname } from 'node:path';
import { createReviewRoutes } from './review-routes.mjs';
import { reviewCheckSuppressed, reviewsWaiting } from './review-remote.mjs';
import { parseReview, reviewPathFor } from './review-store.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { foldReview } from '../shared/review-anchor.mjs';
import { isCommitHash } from './restore.mjs';
import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { indexDeckFile, slideTextOf } from './comments.mjs';

export function createReviewOwner(srv) {
  const { args, deckPath, deckRel, gitQueue, noGit, noTrust, root } = srv;
  // The review routes (SPEC REVIEW), the same ones every server that opens a
  // deck registers: a review can be left in write mode too. The sidecar is
  // appended, never the deck; here it is not committed by itself, because the
  // deck's own commits (the snapshot, K) are what this server keeps.
  // In no-trust mode the sidecar is the ONE file this process writes, and
  // it is committed by itself as each comment lands when the deck sits in a
  // repository (`--no-git` leaves the committing to you).
  const reviewRepo = gitAvailable(dirname(deckPath)) && inGitRepo(dirname(deckPath));
  const review = createReviewRoutes(deckPath, {
    inRepo: reviewRepo, gitQueue,
    gitOn: noTrust && reviewRepo && !noGit,
    mode: noTrust ? 'no-trust' : 'write',
    // A record just landed in the sidecar — a resolve naming a reviewer's
    // comment changes what the incoming listing says is done, so the cached
    // listing must not outlive it. `wrote` is the .gitattributes the first
    // record in this repository had to write (REVIEW, merge=union): the
    // deck's next commit carries it, beside the sidecar.
    onRecord: (_rec, { wrote } = {}) => { srv.incomingCache = null; if (wrote) srv.pendingAttr = wrote; },
    // No-trust mode lists back what this reviewer already submitted, from
    // the remote's review/<me>-* branches (REVIEW), behind the same switches
    // that silence the author's inbox check, and at most once a minute: M is
    // a keypress, not a fetch storm.
    mine: noTrust && reviewRepo && !reviewCheckSuppressed({ args, ci: false }) ? async () => {
      if (!mineCache || Date.now() - mineCache.at > 60_000) {
        const { myReviews } = await import('./review-remote.mjs');
        const { slugUser } = await import('./review-submit.mjs');
        mineCache = { at: Date.now(), r: await gitQueue.run(() => myReviews(deckPath, slugUser(review.by))) };
      }
      return mineCache.r;
    } : null,
  });
  let mineCache = null;


  // ── review comments (SPEC REVIEW) ─────────────────────────────
  // The author's side of `decklight <deck> --no-trust`. The same file, the same
  // append-only rule: this server may add a line (a resolve, a move) and
  // may not rewrite one, because `merge=union` is what keeps two reviewers
  // from conflicting and an edit in place is what would break it.
  // What reviews are waiting on the remote — the M overlay's incoming
  // section. This one is a fetch the author DID ask for: it runs behind
  // the keypress that just opened the overlay, on demand and nowhere else.
  // The 60s cache is what keeps a nervous author tapping M from turning
  // one gesture into a fetch storm; the off switches still win outright.
  async function reviewIncomingRoute({ json }) {
    // ci: false — this fetch is ASKED FOR, behind the keypress that
    // opened the overlay; only the explicit switches silence it.
    const skipped = reviewCheckSuppressed({ args, ci: false });
    if (skipped) return json(200, { ok: true, state: 'suppressed', reason: skipped, reviews: [] });
    if (!srv.incomingCache || Date.now() - srv.incomingCache.at > 60_000) {
      const r = await gitQueue.run(() => reviewsWaiting(deckPath));
      srv.incomingCache = { at: Date.now(), r };
    }
    return json(200, { ok: true, ...srv.incomingCache.r });
  }

  // Point the deck at a track the recorder just wrote. The one manual step
  // in a flow that is otherwise a key and an arrow — and this server
  // already owns the file, so it can take that step too.
  async function reviewAtRoute({ url, json }) {
    // The orphan's context: what the slide SAID when the comment was
    // written — `comments --at`, served, so the overlay can put the dead
    // slide's prose under the objection that was about it. Read-only, all
    // local (the commit is already in this clone or the answer is "not
    // here"), and gated exactly as the CLI gates it.
    const id = url.searchParams.get('id') ?? '';
    if (!/^[a-z0-9]{1,12}$/.test(id)) return json(400, { ok: false, error: 'bad comment id' });
    const store = reviewPathFor(deckPath);
    if (!existsSync(store)) return json(404, { ok: false, error: 'no comments here' });
    const c = foldReview(parseReview(readFileSync(store, 'utf8')).records).find((x) => x.id === id);
    if (!c) return json(404, { ok: false, error: `no comment [${id}]` });
    if (!c.deck) return json(200, { ok: true, known: false, why: 'written outside a repository — there is no earlier version to show' });
    if (!srv.gitOn || !isCommitHash(c.deck)) {
      return json(200, { ok: true, known: false, why: `this clone does not have ${c.deck}` });
    }
    try {
      const thenHtml = await gitQueue.run(async () => {
        let hash;
        try { hash = await gitAsync(['rev-parse', '--verify', '--quiet', '--end-of-options', c.deck + '^{commit}'], root); }
        catch (error) { if (error.code === 1 && !error.stderr) return null; throw error; }
        return gitAsync(['show', '--end-of-options', hash + ':./' + deckRel], root, { raw: true });
      });
      if (thenHtml === null) return json(200, { ok: true, known: false, why: 'this clone does not have ' + c.deck });
      const wasAt = indexDeckFile(thenHtml)[(c.slide ?? 0) - 1] ?? null;
      return json(200, {
        ok: true,
        known: true,
        deck: c.deck,
        slide: c.slide ?? null,
        title: wasAt?.title ?? null,
        text: slideTextOf(thenHtml, c.slide) || '',
      });
    } catch (e) { return json(500, { ok: false, error: oneline(e) }); }
  }
  return {
    review,
    reviewIncomingRoute,
    reviewAtRoute,
  };
}

/** The owner's half of a review (REVIEW), registered here alone, beside the routes both servers share. */
export function registerReviewOwnerRoutes(routes, { reviewIncomingRoute, reviewAtRoute }) {
  routes.set(routeKey(EDIT_ROUTES.getReviewIncoming), reviewIncomingRoute);
  routes.set(routeKey(EDIT_ROUTES.getReviewAt), reviewAtRoute);
}
