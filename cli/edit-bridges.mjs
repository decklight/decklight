// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { parsePort } from '../tools/args.mjs';
import { SESSION_HEADER, readRunToken } from './session.mjs';
import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { request as httpRequest } from 'node:http';

export function createBridges(srv) {
  const { opt, session } = srv;
  // ── the session: what a deck asks on load, and how it ends ───────────────

  // ── the bridges, on this origin (#520) ───────────────────────────────────
  // A deck served here reaches its live voice at `/deck/tts` (and the sibling
  // routes the runtime derives from it) and its lip-sync at `/deck/lipsync/*` —
  // the deck's own origin, never a port it would have to spell (SPEC
  // NARRATION). The bridges are separate processes on their own ports
  // (`--tts-port`, `--lipsync-port`); these forward to them, body and
  // headers both ways, and answer 503 when the bridge is not there, which the
  // deck takes exactly as it takes no bridge at all.
  //
  // A bridge asks for a session token of its own on every route and answers no
  // web page (tools/bridge.mjs, SPEC PRESENTING_VOICE). The gate above has
  // already held this request to the deck's own page with this run's token, so
  // what goes on is a call from this server: no `Origin`, no cookie, no `?t=`,
  // and the BRIDGE's token. That is the one this run handed the bridges it
  // started, or, for a bridge another run started and this one reuses, the
  // one that bridge recorded under its port.
  const ttsPort = parsePort(opt('--tts-port', 8787)) ?? 8787;
  const lipsyncPort = parsePort(opt('--lipsync-port', 8789)) ?? 8789;
  const proxyTo = (port, name, rewritePath = (p) => p) => ({ req, res, url, body }) => new Promise((done) => {
    const { host: _host, origin: _origin, referer: _referer, cookie: _cookie, [SESSION_HEADER]: _token, ...headers } = req.headers;
    const query = new URLSearchParams(url.search);
    query.delete('t');
    const search = String(query) ? `?${query}` : '';
    const upstream = httpRequest({
      host: '127.0.0.1', port, method: req.method, path: rewritePath(url.pathname) + search,
      headers: { ...headers, host: `127.0.0.1:${port}`, [SESSION_HEADER]: readRunToken(port) ?? session },
    }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
      up.on('end', done);
    });
    upstream.on('error', (e) => {
      if (!res.headersSent) res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`the ${name} bridge is not running on port ${port} (${e.code ?? e.message})`);
      done();
    });
    // every proxied route is dispatched before the body is read, so the
    // request streams through — audio for the lip-sync bridge included
    if (body !== undefined) upstream.end(body); else req.pipe(upstream);
  });
  // both bridges serve their routes at their own roots; on the deck's origin
  // they sit under /deck/, and the prefix comes off on the way through
  const ttsProxy = proxyTo(ttsPort, 'voice', (p) => p.slice('/deck'.length));
  const lipsyncProxy = proxyTo(lipsyncPort, 'lip-sync', (p) => p.slice('/deck/lipsync'.length));
  return {
    ttsProxy,
    lipsyncProxy,
  };
}

/** The voice bridge's `/deck/tts`, on this origin (#520); its prefix routes are the dispatcher's. */
export function registerBridgeRoutes(routes, { ttsProxy }) {
  routes.set(routeKey(EDIT_ROUTES.postTts), ttsProxy);
}
