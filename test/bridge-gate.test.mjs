// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Who may call the voice bridge (SPEC PRESENTING_VOICE), against the real
// `decklight tts` and the real deck server in front of it.
//
// The engine is an installed stub that counts its syntheses in a file, so
// "refused" is checked where it matters: the engine was never reached. A
// refusal that still synthesized, and only then answered 403, would cost the
// presenter exactly what the gate is there to save.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rmTemp, tmp, stop, wait, childEnv, BRIDGE_TOKEN, bridgeEnv, sessionFetch } from './helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'cli/decklight.mjs');
const EDIT = path.join(ROOT, 'cli/edit.mjs');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

/** An engine that answers every sentence and counts it, one byte per synthesis. */
const COUNTING_ENGINE = `import { appendFileSync } from 'node:fs';
export default function createEngine(opts) {
  return {
    name: 'count-tts', model: 'stub', stylable: false,
    voices: [['Stub', 'counted']],
    synth: async (text) => {
      appendFileSync(process.env.DL_SYNTH_COUNT, 'x');
      return { wav: Buffer.from('RIFF0000WAVEfmt '), usage: { chars: text.length, note: 'counted' } };
    },
  };
}
`;

function installCounting(home) {
  const market = tmp('bridge-gate-market');
  mkdirSync(path.join(market, '.decklight'), { recursive: true });
  mkdirSync(path.join(market, 'engines'), { recursive: true });
  writeFileSync(path.join(market, 'engines/count.mjs'), COUNTING_ENGINE);
  writeFileSync(path.join(market, '.decklight/marketplace.json'), JSON.stringify({
    name: 'voices',
    entries: [{ name: 'count-tts', type: 'engine', source: 'engines/count.mjs', apiVersion: 1, capability: 'tts', sha256: sha256(COUNTING_ENGINE) }],
  }));
  const env = childEnv({ DECKLIGHT_HOME: home });
  execFileSync(process.execPath, [CLI, 'marketplace', 'add', market], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync(process.execPath, [CLI, 'library', 'add', 'engine', 'count-tts'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  return market;
}

async function started(child, re, what) {
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  for (let i = 0; i < 600; i++) {
    const m = out.match(re);
    if (m) return { port: Number(m[1]), log: () => out };
    if (child.exitCode !== null) break;
    await wait(25);
  }
  throw new Error(`timeout waiting for the ${what} server:\n${out}`);
}

/** One bridge for the file: started as a run's own would be, with a known session. */
async function setup(t) {
  const home = tmp('bridge-gate-home');
  t.after(() => rmTemp(home));
  installCounting(home);
  const counter = path.join(home, 'synth-count');
  const child = spawn(process.execPath, [CLI, 'tts', '--engine', 'count-tts', '--port', '0', '--no-cache'], {
    env: childEnv({ DECKLIGHT_HOME: home, XDG_CACHE_HOME: path.join(home, 'cache'), DL_SYNTH_COUNT: counter, ...bridgeEnv }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => stop(child));
  const { port } = await started(child, /tts bridge on http:\/\/127\.0\.0\.1:(\d+)/, 'tts');
  const syntheses = () => (existsSync(counter) ? readFileSync(counter, 'utf8').length : 0);
  return { home, port, base: `http://127.0.0.1:${port}`, syntheses };
}

const sentence = (text) => JSON.stringify({ text, voice: 'Stub', engine: 'count-tts' });

test('the voice bridge answers no web page, and a refused request never reaches the engine', async (t) => {
  const { base, syntheses } = await setup(t);
  const refused = async (init, why) => {
    const r = await fetch(`${base}/tts`, { method: 'POST', ...init });
    assert.equal(r.status, 403, why);
    for (const [k] of r.headers) assert.ok(!k.startsWith('access-control-'), `${why}: no CORS grant (${k})`);
    await r.body?.cancel();
  };
  // a page's text/plain POST, the kind a browser sends with no preflight
  await refused({ body: sentence('one'), headers: { origin: 'https://foreign.example' } }, 'a foreign origin');
  await refused({ body: sentence('two'), headers: { origin: 'https://foreign.example', 'x-decklight-token': BRIDGE_TOKEN } }, 'a foreign origin, token and all');
  await refused({ body: sentence('three'), headers: { origin: 'null' } }, 'a deck opened from disk, a sandboxed frame');
  await refused({ body: sentence('four') }, 'no token');
  await refused({ body: sentence('five'), headers: { 'x-decklight-token': 'not-the-token' } }, 'another token');
  const pre = await fetch(`${base}/tts`, { method: 'OPTIONS', headers: { origin: 'https://foreign.example', 'access-control-request-method': 'POST' } });
  assert.equal(pre.status, 403, 'a preflight is refused like the rest');
  assert.equal(pre.headers.get('access-control-allow-origin'), null);
  for (const route of ['/tts/ping', '/tts/engines', '/tts/voices', '/tts/voices/library']) {
    const r = await fetch(base + route, { headers: { origin: 'https://foreign.example' } });
    assert.equal(r.status, 403, route);
    await r.body?.cancel();
  }
  assert.equal(syntheses(), 0, 'no refused request reached the engine');

  // decklight's own call, with the token, is answered, and is the one synthesis
  const ok = await fetch(`${base}/tts`, { method: 'POST', headers: { 'x-decklight-token': BRIDGE_TOKEN }, body: sentence('six') });
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal(ok.headers.get('access-control-allow-origin'), null, 'and no wildcard on an answer either');
  await ok.arrayBuffer();
  assert.equal(syntheses(), 1);

  // a body past the JSON cap is dropped unread: the socket goes, the engine is not asked
  await assert.rejects(fetch(`${base}/tts`, {
    method: 'POST', headers: { 'x-decklight-token': BRIDGE_TOKEN }, body: sentence('x'.repeat(100 * 1024)),
  }));
  assert.equal(syntheses(), 1);
});

test('the deck server reaches the bridge through its proxy, with the bridge\'s token, for its own page only', async (t) => {
  const { home, port, syntheses } = await setup(t);
  const dir = tmp('bridge-gate-deck');
  t.after(() => rmTemp(dir));
  writeFileSync(path.join(dir, 'deck.html'), '<!doctype html><html><body><div class="decklight"><section><h2>One</h2></section></div></body></html>');
  // started on its own, so with a session of its own: the bridge's is the one
  // it recorded under its port, which the proxy reads (a reused bridge's case)
  const edit = spawn(process.execPath, [EDIT, 'deck.html', '--port', '0', '--tts-port', String(port), '--no-git'], {
    cwd: dir, env: childEnv({ DECKLIGHT_HOME: home, DECKLIGHT_SESSION: '' }), stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => stop(edit));
  const deck = `http://127.0.0.1:${(await started(edit, /http:\/\/127\.0\.0\.1:(\d+)/, 'deck')).port}`;

  const ping = await sessionFetch(`${deck}/deck/tts/ping`);
  assert.equal(ping.status, 200);
  assert.equal((await ping.json()).engine, 'count-tts');
  const said = await sessionFetch(`${deck}/deck/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: sentence('through the proxy') });
  assert.equal(said.status, 200, await said.clone().text());
  await said.arrayBuffer();
  assert.equal(syntheses(), 1);

  // the proxy is the deck's own page's: another origin is refused at the deck server's gate
  const foreign = await fetch(`${deck}/deck/tts`, { method: 'POST', headers: { origin: 'https://foreign.example' }, body: sentence('not this') });
  assert.equal(foreign.status, 403);
  await foreign.body?.cancel();
  assert.equal(syntheses(), 1);
});
