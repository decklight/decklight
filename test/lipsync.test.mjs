// The lipsync bridge (tools/lipsync-server.mjs) against a stub rhubarb:
// route shapes, timeline-v1 schema, and the disk cache. The real rhubarb /
// Wav2Lip / SadTalker runs are exercised manually (they need the binaries
// and a GPU) — the bridge's own plumbing is what's tested here.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lipsyncMain } from '../tools/lipsync-server.mjs';
import { winShellSkip as winSkip, writeRhubarbStub, rmTemp, bridgeFetch as fetch, BRIDGE_TOKEN } from './helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

let dir, server, base;
if (!winSkip) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'decklight-lipsync-'));
  // the bridge reads a saved talking-head setup (lipsync.json) — this machine's
  // must not leak in, or a developer with Wav2Lip set up runs it here
  process.env.XDG_CONFIG_HOME = path.join(dir, 'config');
  // a stub rhubarb copies the checked-in fixture to whatever -o names — the
  // bridge should normalize + cache it
  const stub = writeRhubarbStub(dir, path.join(here, 'fixtures', 'rhubarb-out.json'));
  // the run's session, as `decklight <deck>` hands it over (tools/bridge.mjs)
  process.env.DECKLIGHT_SESSION = BRIDGE_TOKEN;
  process.env.DECKLIGHT_HOME = path.join(dir, 'home');
  server = await lipsyncMain(['--port', '0', '--rhubarb', stub, '--cache-dir', path.join(dir, 'cache')]);
  await new Promise((r) => server.on('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
  after(() => { server.close(); rmTemp(dir); });
}

// 1 KB of fake WAV — the bridge only checks it's plausibly audio (>44 bytes)
const wav = Buffer.concat([Buffer.from('RIFF....WAVEfmt '), Buffer.alloc(1024)]);

test('/ping reports the available engines and portraits', { skip: winSkip }, async () => {
  const j = await (await fetch(`${base}/ping`)).json();
  assert.equal(j.ok, true);
  assert.equal(j.engines.viseme, true);
  assert.deepEqual(j.engines.video, []); // no wav2lip/sadtalker configured
  assert.deepEqual(j.portraits, []);
});

test('/viseme returns a normalized timeline and caches it on disk', { skip: winSkip }, async () => {
  const res = await fetch(`${base}/viseme?text=${encodeURIComponent('Hey, this is Decklight.')}`, {
    method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav,
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-lipsync-cached'), '0');
  const tl = await res.json();
  assert.equal(tl.v, 1);
  assert.equal(tl.kind, 'visemes');
  assert.equal(tl.duration, 2.72);
  assert.equal(tl.cues[0].v, 'X');
  assert.ok(tl.cues.every((c) => typeof c.t === 'number' && /^[A-HX]$/.test(c.v)));

  // same audio + text → served from the disk cache
  const again = await fetch(`${base}/viseme?text=${encodeURIComponent('Hey, this is Decklight.')}`, {
    method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav,
  });
  assert.equal(again.headers.get('x-lipsync-cached'), '1');
  assert.deepEqual(await again.json(), tl);

  // different transcript → different cache key, fresh run
  const other = await fetch(`${base}/viseme?text=other`, {
    method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav,
  });
  assert.equal(other.headers.get('x-lipsync-cached'), '0');
});

test('/viseme rejects an empty body, /video rejects a missing engine', { skip: winSkip }, async () => {
  const empty = await fetch(`${base}/viseme`, { method: 'POST', body: '' });
  assert.equal(empty.status, 400);
  const vid = await fetch(`${base}/video?engine=wav2lip`, {
    method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav,
  });
  assert.equal(vid.status, 502); // not configured on this bridge
  assert.match(await vid.text(), /not available/);
});

test('/portrait names an unknown portrait with a 404 — the deck hides the still rather than show a broken image', { skip: winSkip }, async () => {
  const r = await fetch(`${base}/portrait?name=nobody`);
  assert.equal(r.status, 404);
  assert.match(await r.text(), /unknown portrait 'nobody'/);
});

// ── who may call it, and how much it reads (SPEC PRESENTING_VOICE) ──────────

test('the lip-sync bridge answers no web page, and grants none a CORS header', { skip: winSkip }, async () => {
  for (const [route, init] of [['/ping', {}], ['/portrait?name=default', {}], ['/viseme', { method: 'POST', body: wav }], ['/portrait?name=x', { method: 'POST', body: 'x' }]]) {
    for (const headers of [{ origin: 'https://foreign.example' }, { origin: 'null' }, { 'x-decklight-token': '' }]) {
      const r = await fetch(base + route, { ...init, headers });
      assert.equal(r.status, 403, `${route} ${JSON.stringify(headers)}`);
      assert.equal(r.headers.get('access-control-allow-origin'), null);
      await r.body?.cancel();
    }
  }
});

test('a WAV that declares more than a slide\'s worth is dropped before it is read', { skip: winSkip }, async () => {
  const { request } = await import('node:http');
  const err = await new Promise((done) => {
    const req = request({
      host: '127.0.0.1', port: server.address().port, method: 'POST', path: '/viseme',
      headers: { 'x-decklight-token': BRIDGE_TOKEN, 'content-type': 'audio/wav', 'content-length': String(65 * 1024 * 1024) },
    });
    req.on('error', done);
    req.on('response', (r) => done(new Error(`answered ${r.statusCode}`)));
    req.write(Buffer.alloc(1024));
  });
  assert.match(String(err?.code ?? err), /ECONNRESET|EPIPE|socket hang up/);
});
