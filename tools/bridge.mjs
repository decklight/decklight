// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The bits every localhost bridge repeats: who may call it, and how much of a
// body it reads.
//
// Who may call a bridge (SPEC PRESENTING_VOICE): binding 127.0.0.1 keeps out
// other machines, not the user's own browser, where any open tab can reach a
// loopback port. So a bridge answers the deck server's proxy (`/deck/tts`,
// `/deck/lipsync/`) and the user's own tools, and nothing else: every route
// goes through the deck server's own gate (cli/serve.mjs `gateRequest`) and
// asks for the run's session token (cli/session.mjs). A bridge grants no CORS
// at all. The deck reaches it on its own origin, through that proxy, so there
// is no cross-origin caller left to grant anything to.

import { finished } from 'node:stream/promises';
import { gateRequest } from '../cli/serve.mjs';
import { takeSession, writeRunFile, removeRunFile } from '../cli/session.mjs';

/** A JSON request to a bridge: a sentence and its voice, an engine's name. */
export const JSON_MAX = 64 * 1024;
/** A slide's narration as WAV: about 22 minutes of 16-bit mono at 24 kHz. */
export const AUDIO_MAX = 64 * 1024 * 1024;

/**
 * The bridge's session: the one `decklight <deck>` handed it, or its own.
 * `record(port)` writes it under the port it bound, readable by this user
 * only, so the deck server of this run or a later one can reach the bridge;
 * the file goes when the bridge exits.
 */
export function bridgeSession(env = process.env) {
  const session = takeSession(env);
  return {
    session,
    record(port) {
      writeRunFile(port, session, env);
      process.once('exit', () => removeRunFile(port, env));
    },
  };
}

/**
 * May this request reach a bridge route? The deck server's gate, with every
 * path a route: the socket on this machine, `Host` naming this bridge, no
 * cross-origin `Origin` (`null` included), and the session token, in the
 * `x-decklight-token` header or, on a GET, `?t=`. Pure, and run before the
 * body is read. Returns `{ ok: true, url }` or `{ ok: false, status, message }`.
 */
export function gateBridge(req, { port, session }) {
  const gate = gateRequest(req, { port, session });
  if (!gate.ok) return gate;
  // the deck server's ping answers a page without the token; a bridge has no
  // such route, and answers nothing without it
  if (!gate.session) return { ok: false, status: 403, message: 'forbidden: this bridge answers the deck server and decklight\'s own tools, with the session token' };
  return { ok: true, url: gate.url };
}

/** Write a gate's refusal: a status and a line, and no CORS grant. */
export function refuse(res, gate) {
  res.writeHead(gate.status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(gate.message);
}

/**
 * The whole request body, as bytes. Call it INSIDE the route's try: a client
 * abort mid-request rejects the stream, and unguarded that would crash the
 * whole bridge. Callers that want text `.toString()` the result.
 *
 * `max` caps it, and every bridge route passes one (`JSON_MAX`, `AUDIO_MAX`).
 * Bridges destroy the socket on overflow. Editor routes can opt to drain
 * it and return JSON 413 without buffering beyond the cap. A body that DECLARES a length past the cap is
 * refused the same way before a byte of it is read. The caller gets an error
 * it can recognise (`code: 'E2BIG'`) and drop.
 */
export async function readBody(req, { max = Infinity, destroyOnLimit = true } = {}) {
  async function tooBig() {
    if (destroyOnLimit) req.destroy();
    else {
      // Finish the upload before replying on a closing connection. Closing
      // while the peer is still sending can turn a 413 into a TCP reset.
      const draining = finished(req, { cleanup: true });
      req.resume();
      await draining;
    }
    const error = new Error('request body past ' + max + ' bytes');
    error.code = 'E2BIG';
    throw error;
  }
  const declared = Number(req.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > max) return tooBig();
  const chunks = [];
  let size = 0;
  const stream = destroyOnLimit ? req : req.iterator({ destroyOnReturn: false });
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > max) {
      if (destroyOnLimit) return tooBig();
      break;
    }
    chunks.push(chunk);
  }
  if (size > max) return tooBig();
  return Buffer.concat(chunks);
}
