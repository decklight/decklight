// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// tools/bridge.mjs — the bits every localhost server repeats: the cap on
// readBody (the phone remote, PRESENTING, and every bridge route) and the gate
// that decides who may call a bridge at all (SPEC PRESENTING_VOICE).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request as httpRequest } from 'node:http';
import { readBody, gateBridge, refuse } from '../tools/bridge.mjs';
import { takeSession } from '../cli/session.mjs';
import { listenLoadablePort } from '../cli/port-conflict.mjs';

/** A server whose one route reads the body with `opts` and reports what happened. */
async function serve(t, opts) {
  const seen = [];
  const srv = createServer(async (req, res) => {
    try {
      const b = await readBody(req, opts);
      seen.push({ ok: true, size: b.length, text: b.toString() });
      res.end('ok');
    } catch (e) {
      seen.push({ ok: false, code: e.code });
      // the socket is already destroyed on E2BIG — nothing to write
    }
  });
  await listenLoadablePort(srv);
  t.after(() => srv.close());
  return { url: `http://127.0.0.1:${srv.address().port}/`, seen };
}

test('readBody returns every chunk, in order, as one buffer', async (t) => {
  const { url, seen } = await serve(t);
  const r = await fetch(url, { method: 'POST', body: 'hello ' + 'x'.repeat(10_000) });
  assert.equal(r.status, 200);
  assert.deepEqual(seen, [{ ok: true, size: 10_006, text: 'hello ' + 'x'.repeat(10_000) }]);
});

test('with `max`, a body past it destroys the socket and throws E2BIG — no response is ever sent', async (t) => {
  const { url, seen } = await serve(t, { max: 4096 });
  await assert.rejects(fetch(url, { method: 'POST', body: 'y'.repeat(4097) }), /fetch failed|socket|ECONNRESET/);
  assert.deepEqual(seen, [{ ok: false, code: 'E2BIG' }]);
});

test('a body exactly at `max` is fine — the cap is past, not at', async (t) => {
  const { url, seen } = await serve(t, { max: 4096 });
  const r = await fetch(url, { method: 'POST', body: 'z'.repeat(4096) });
  assert.equal(r.status, 200);
  assert.equal(seen[0].size, 4096);
});

test('a body that DECLARES a length past `max` is refused before a byte of it is read', async (t) => {
  const { url, seen } = await serve(t, { max: 4096 });
  const { port } = new URL(url);
  // a socket, not fetch: the declared length is a lie the reader must not wait out
  const err = await new Promise((done) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/', headers: { 'content-length': String(64 * 1024 * 1024) } });
    req.on('error', done);
    req.on('response', () => done(null));
    req.write('only a few bytes');
  });
  assert.ok(err, 'the socket was destroyed, no response');
  assert.deepEqual(seen, [{ ok: false, code: 'E2BIG' }]);
});

// ── who may call a bridge (SPEC PRESENTING_VOICE) ───────────────────────────

const PORT = 8787;
const S = 'bridge-session-token-0123456789-abcdef';
/** A request as the gate sees it: on this machine, at the bridge's address, unless told otherwise. */
const req = (path, { method = 'GET', origin, token, host = `127.0.0.1:${PORT}`, addr = '127.0.0.1' } = {}) => ({
  method, url: path, socket: { remoteAddress: addr },
  headers: { host, ...(origin !== undefined ? { origin } : {}), ...(token !== undefined ? { 'x-decklight-token': token } : {}) },
});
const gate = (path, o) => gateBridge(req(path, o), { port: PORT, session: S });

test('gateBridge: the session token on every route, the ping included', () => {
  for (const [method, path] of [['GET', '/tts/ping'], ['POST', '/tts'], ['POST', '/tts/engine'], ['GET', '/tts/voices'],
    ['GET', '/tts/voices/library'], ['POST', '/tts/voices/library/add'], ['POST', '/tts/voices/install'], ['GET', '/tts/engines'],
    ['GET', '/ping'], ['GET', '/portrait'], ['POST', '/portrait'], ['POST', '/viseme'], ['POST', '/video'], ['OPTIONS', '/tts'],
    ['GET', '/deck/ping']]) {
    assert.equal(gate(path, { method }).ok, false, `${method} ${path} without the token`);
    assert.equal(gate(path, { method, token: 'wrong' }).ok, false, `${method} ${path} with another token`);
    assert.equal(gate(path, { method, token: S }).ok, true, `${method} ${path} with it`);
  }
  // a GET may carry it in the address, for an image; a POST may not
  assert.equal(gate(`/portrait?name=x&t=${S}`).ok, true);
  assert.equal(gate(`/tts?t=${S}`, { method: 'POST' }).ok, false);
});

test('gateBridge: no web page calls a bridge, not even with the token', () => {
  for (const origin of ['https://foreign.example', 'null', 'http://127.0.0.1:8788', 'http://localhost:5173', 'file://']) {
    const g = gate('/tts', { method: 'POST', origin, token: S });
    assert.equal(g.ok, false, origin);
    assert.equal(g.status, 403, origin);
  }
  // the token sent as a page's address does not get one in either
  assert.equal(gate(`/tts/ping?t=${S}`, { origin: 'null' }).ok, false);
});

test('gateBridge: a rebound hostname and another machine are refused before the token is read', () => {
  assert.equal(gate('/tts/ping', { token: S, host: 'attacker.example:8787' }).ok, false);
  assert.equal(gate('/tts/ping', { token: S, host: '127.0.0.1:9999' }).ok, false, 'another port is another server');
  assert.equal(gate('/tts/ping', { token: S, addr: '192.168.1.7' }).ok, false);
  for (const host of ['127.0.0.1:8787', 'localhost:8787', '[::1]:8787']) assert.equal(gate('/tts/ping', { token: S, host }).ok, true, host);
});

test('gateBridge: no session, no answer', () => {
  assert.equal(gateBridge(req('/tts/ping', { token: '' }), { port: PORT, session: '' }).ok, false);
  assert.equal(gateBridge(req('/tts/ping', { token: 'undefined' }), { port: PORT, session: undefined }).ok, false);
});

test('a refusal grants no CORS', () => {
  const head = {};
  const res = { writeHead: (status, h) => Object.assign(head, { status, ...h }), end: () => {} };
  refuse(res, gate('/tts', { method: 'POST', origin: 'https://foreign.example' }));
  assert.equal(head.status, 403);
  assert.deepEqual(Object.keys(head).filter((k) => k.startsWith('access-control-')), []);
});

test('takeSession: a handed token is used once and leaves the environment; anything else is minted', () => {
  const env = { DECKLIGHT_SESSION: S, OTHER: '1' };
  assert.equal(takeSession(env), S);
  assert.deepEqual(env, { OTHER: '1' }, 'gone, so nothing this process starts inherits it');
  const minted = takeSession({});
  assert.match(minted, /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(takeSession({ DECKLIGHT_SESSION: 'short' }), 'short', 'a token too short to be one is not taken');
});
