// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The deck's own channel (SPEC PRESENTING): what every served deck gets,
// whichever way it was opened, and the one place it is implemented.
//
//   GET /deck/ping     the one probe every served deck makes, and the one
//                      route that answers without the session token
//                      (session.mjs). A caller without it (a deck opened
//                      from disk, a second decklight asking who holds the
//                      port) learns that a server is here and which file it
//                      serves, `session: false`, and nothing else. The
//                      deck's own page gets the rest: `noTrust` says
//                      which mode answered, `locked` whether anything writes
//                      right now, `review` what a page needs to know before it
//                      comments (review-routes.mjs), and then whatever the
//                      mode adds (write mode: history, git, agents, the
//                      commit chip; no-trust mode: whether the phone remote
//                      is on, and whether the deck is a container)
//   GET /deck/events   the stream every tab of the deck listens on; what
//                      travels on it is the mode's (reload, lock and export
//                      events in write mode, the remote's taps in either, the
//                      upstream's news in no-trust mode)
//
// Two servers used to answer the probe with two literals that drifted apart
// — one said `present: true`, the other `noTrust: false`, and the page had
// to know both. Now there is one server and the shape is this function's;
// a mode contributes its extras rather than its own copy of the whole.
//
// Nothing here writes. The lock, the upstream, the review's owner routes and
// everything under /deck/edit/ are the modes' own and registered beside these.

import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { normalizeDeckPath } from '../shared/deck-identity.mjs';
import { basename } from 'node:path';
import { sseChannel } from './serve.mjs';

/**
 * The routes for one served deck.
 *
 * `noTrust` is the mode — a boolean, or a function of it, since the one
 * server can change mode mid-session; `locked` says whether anything writes
 * right now (true in no-trust mode, false in write mode); `review`
 * is the review routes' object, for the probe's `review` block; `extras` is
 * what the mode adds to the probe, computed on every call so a ping is never
 * stale.
 */
export function createDeckRoutes(deckPath, { noTrust, locked = null, review, editorVersion = null, extras = async () => ({}) }) {
  const name = basename(deckPath);
  const digest = (path) => createHash('sha256').update(normalizeDeckPath(path)).digest('hex');
  const identities = new Set([digest(deckPath)]);
  try { identities.add(digest(realpathSync.native(deckPath))); } catch { /* still compare the launch path */ }
  const fileIds = [...identities];
  const channel = sseChannel();
  const isReadOnly = typeof noTrust === 'function' ? noTrust : () => noTrust;
  const isLocked = locked ?? isReadOnly;

  /** The probe's answer, whole. */
  async function ping() {
    return { ok: true, name, noTrust: isReadOnly(), locked: isLocked(), review: review.ping(), ...(await extras()) };
  }

  /** `METHOD /path` → handler({ req, res, url, json, CORS }), the same shape as the server's own table. */
  const routes = new Map([
    // CORS is the gate's to grant (serve.mjs): only a deck opened from disk
    // gets any, and only here, for an answer that says nothing of the deck
    [routeKey(EDIT_ROUTES.getPing), async ({ req, json, CORS, session }) => {
      if (!session) {
        return json(200, { ok: true, name, session: false, ...(req?.headers?.origin === 'null' ? { fileIds } : {}) }, CORS);
      }
      const info = await ping();
      const headers = editorVersion && !info.noTrust
        ? { ...CORS, 'x-decklight-editor-version': editorVersion } : CORS;
      return json(200, { ...info, session: true }, headers);
    }],
    [routeKey(EDIT_ROUTES.getEvents), ({ req, res, CORS }) => { channel.add(req, res, CORS); }],
  ]);

  return {
    routes,
    channel,
    /** Tell every open tab of the deck. */
    broadcast: (event, data) => channel.broadcast(event, data),
    ping,
    name,
  };
}
