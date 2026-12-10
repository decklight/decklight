// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `decklight <deck> --no-trust` — the no-trust mode (MARKETPLACE.md
// NO_TRUST). The claims worth testing are negative ones: no editing
// route exists, nothing is written, nothing off-loopback is answered — so most
// of these assert the ABSENCE of a capability, against a real server.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, readdirSync, statSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { rmTemp, stop } from './helpers.mjs';
import { fileURLToPath } from 'node:url';

import { CSP } from '../cli/serve.mjs';
import { allowRemote } from '../cli/serve.mjs';
import { createRemoteRelay } from '../cli/remote.mjs';
// a request under /deck/ carries the session token, as the deck's own page does
import { sessionFetch as fetch, sessionOf } from './helpers.mjs';
import { listenLoadablePort } from '../cli/port-conflict.mjs';

/**
 * Windows has no POSIX signals: `child.kill('SIGINT')` there is
 * TerminateProcess, so the process cannot run its handler and cannot exit 0 —
 * it reports `signalCode: 'SIGINT'` and there is nothing decklight could do
 * about it. The graceful-shutdown path is real and POSIX-testable; the
 * equivalent on Windows is a console control event Node does not expose.
 */
const noSignals = process.platform === 'win32'
  ? 'SIGINT is not deliverable on Windows — kill() there is TerminateProcess'
  : false;

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, '../cli/decklight.mjs');
const SRC = path.resolve(here, '../cli/edit.mjs');
const SERVE = path.resolve(here, '../cli/serve.mjs');

const DECK = `<!doctype html>
<html><head><link rel="stylesheet" href="theme.css"></head><body>
  <div class="decklight"><section><h2>Alpha</h2></section></div>
  <script>Decklight.init()</script>
</body></html>
`;

function deckDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'decklight-present-'));
  writeFileSync(path.join(dir, 'talk.html'), DECK);
  writeFileSync(path.join(dir, 'theme.css'), '.decklight { color: red }');
  return dir;
}

/**
 * Start the server on an ephemeral port; resolve its base URL.
 *
 * DECKLIGHT_HOME points at an empty directory so the presenter's own plugin
 * library (NO_TRUST#PLUGINS) cannot reach these tests. Several of them assert
 * the deck is served byte for byte, and that is a claim about a machine with
 * nothing installed — on the machine of a developer who installed a timer it
 * would otherwise fail for a reason that has nothing to do with the change
 * they are making.
 */
async function startPresent(t, dir, { deck = 'talk.html', cwd = dir, extraArgs = [], env = {} } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), 'decklight-present-home-'));
  t.after(() => rmTemp(home));
  // `env` overrides merge over the inherited environment; a key set to
  // undefined is REMOVED — the upstream tests need `CI` gone, because
  // upstreamSuppressed() turns the whole feature off under CI by design (a
  // present in a pipeline must not fetch), and these tests fetch only from a
  // file:// remote this fixture created.
  const childEnv = { ...process.env, DECKLIGHT_HOME: home, ...env };
  for (const k of Object.keys(childEnv)) if (childEnv[k] === undefined) delete childEnv[k];
  const child = spawn(process.execPath, [CLI, deck, '--no-trust', '--port', '0', ...extraArgs],
    { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: childEnv });
  t.after(async () => { await stop(child); rmTemp(dir); });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  const base = await new Promise((resolve, reject) => {
    const scan = setInterval(() => {
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearInterval(scan); clearTimeout(bell); resolve(`http://127.0.0.1:${m[1]}`); }
    }, 25);
    child.on('exit', () => { clearInterval(scan); clearTimeout(bell); reject(new Error('present exited early:\n' + out)); });
    const bell = setTimeout(() => { clearInterval(scan); reject(new Error('timeout waiting for present:\n' + out)); }, 10000);
  });
  return { base, child, log: () => out };
}

/** Every file under `dir`, with size and mtime — the "nothing was written" witness. */
function snapshot(dir) {
  const seen = {};
  const walk = (d, prefix = '') => {
    for (const name of readdirSync(d).sort()) {
      const full = path.join(d, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full, prefix + name + '/');
      else seen[prefix + name] = `${st.size}:${st.mtimeMs}`;
    }
  };
  walk(dir);
  return seen;
}

// ── the deck plays ─────────────────────────────────────────────────────────

test('present serves the deck at / and its assets alongside', async (t) => {
  const dir = deckDir();
  const { base } = await startPresent(t, dir);

  const root = await fetch(base + '/');
  assert.equal(root.status, 200);
  assert.match(await root.text(), /<h2>Alpha<\/h2>/, '/ serves the deck, not a listing');

  const named = await fetch(base + '/talk.html');
  assert.equal(named.status, 200, 'and it is reachable by name too');

  const css = await fetch(base + '/theme.css');
  assert.equal(css.status, 200);
  assert.equal(css.headers.get('content-type'), 'text/css');
});

// ── the served root is the deck's, and secrets beside it stay unreachable ──

test('dotfiles beside the deck are refused unconditionally', async (t) => {
  // The ticket's attack (#226): fetch('/.env') same-origin, POST it to any
  // https: host. The read must fail, decoded or percent-encoded.
  const dir = deckDir();
  writeFileSync(path.join(dir, '.env'), 'AWS_SECRET_ACCESS_KEY=hunter2');
  mkdirSync(path.join(dir, '.git'));
  writeFileSync(path.join(dir, '.git', 'config'), '[remote "origin"]');
  const { base } = await startPresent(t, dir);

  for (const p of ['/.env', '/.git/config', '/%2e%65%6e%76' /* ".env" */, '/%2Egit/config']) {
    assert.equal((await fetch(base + p)).status, 403, `${p} is refused, not served`);
  }
  // and the deck itself is unaffected
  assert.equal((await fetch(base + '/talk.html')).status, 200);
});

test('file types a deck cannot use are refused, not served as octet-stream', async (t) => {
  const dir = deckDir();
  writeFileSync(path.join(dir, 'id_rsa'), '-----BEGIN OPENSSH PRIVATE KEY-----');
  writeFileSync(path.join(dir, 'backup.pem'), '-----BEGIN CERTIFICATE-----');
  writeFileSync(path.join(dir, 'notes.sqlite'), 'SQLite format 3');
  // a deck DOES use video: the MIME table has to know mp4, or spec'd
  // background video (DECK_ANATOMY) would be refused by the same gate
  writeFileSync(path.join(dir, 'clip.mp4'), 'not really video');
  const { base } = await startPresent(t, dir);

  for (const p of ['/id_rsa', '/backup.pem', '/notes.sqlite']) {
    assert.equal((await fetch(base + p)).status, 403, `${p} is refused`);
  }
  const clip = await fetch(base + '/clip.mp4');
  assert.equal(clip.status, 200);
  assert.equal(clip.headers.get('content-type'), 'video/mp4');
});

test('--root: a source deck up the tree resolves its assets, and nothing above escapes', async (t) => {
  // A source deck reaches UP for the runtime (demo/showcase.html loads
  // ../dist/decklight.js), which is what --root exists for — the wider
  // exposure is a flag someone typed, never inherited from the cwd. The
  // traversal guard is what keeps the widened root from being a hole.
  const outer = mkdtempSync(path.join(tmpdir(), 'decklight-outer-'));
  mkdirSync(path.join(outer, 'dist'));
  writeFileSync(path.join(outer, 'dist', 'runtime.js'), 'globalThis.Decklight = {}');
  const sub = path.join(outer, 'sub');
  mkdirSync(sub);
  writeFileSync(path.join(sub, 'talk.html'), DECK.replace('theme.css', '../dist/runtime.js'));
  const { base } = await startPresent(t, outer, {
    deck: 'sub/talk.html', cwd: outer, extraArgs: ['--root', '.'],
  });

  assert.equal((await fetch(base + '/sub/talk.html')).status, 200);
  assert.equal((await fetch(base + '/dist/runtime.js')).status, 200, 'the sibling the deck reaches for');
  // above the root is still refused — new URL() normalizes ../ before we see it
  assert.notEqual((await fetch(base + '/../../etc/passwd')).status, 200);
  assert.notEqual((await fetch(base + '/%2e%2e/%2e%2e/etc/passwd')).status, 200);
});

test('without --root, the served root is the deck directory — a source deck cannot reach up', async (t) => {
  const outer = mkdtempSync(path.join(tmpdir(), 'decklight-noroot-'));
  mkdirSync(path.join(outer, 'dist'));
  writeFileSync(path.join(outer, 'dist', 'runtime.js'), 'globalThis.Decklight = {}');
  const sub = path.join(outer, 'sub');
  mkdirSync(sub);
  writeFileSync(path.join(sub, 'talk.html'), DECK.replace('theme.css', '../dist/runtime.js'));
  const { base } = await startPresent(t, outer, { deck: 'sub/talk.html', cwd: outer });

  // the root travelled to the deck's own directory, so the deck is /talk.html…
  assert.equal((await fetch(base + '/talk.html')).status, 200);
  // …and the runtime one level up is simply not in the served tree
  assert.notEqual((await fetch(base + '/dist/runtime.js')).status, 200);
  assert.notEqual((await fetch(base + '/../dist/runtime.js')).status, 200);
});

test('a deck outside the chosen --root is refused, not silently rooted elsewhere', async () => {
  const { execFileSync } = await import('node:child_process');
  const outer = mkdtempSync(path.join(tmpdir(), 'decklight-outside-'));
  writeFileSync(path.join(outer, 'talk.html'), DECK);
  const cwd = mkdtempSync(path.join(tmpdir(), 'decklight-cwd-'));
  let code = 0; let out = '';
  try {
    execFileSync(process.execPath, [CLI, path.join(outer, 'talk.html'), '--no-trust', '--port', '0', '--root', '.'],
      { cwd, encoding: 'utf8', stdio: 'pipe', timeout: 8000 });
  } catch (e) { code = e.status; out = String(e.stderr); }
  rmTemp(outer);
  rmTemp(cwd);
  assert.equal(code, 1);
  // Named, like every other command's refusals: a bare message in a terminal
  // running several tools cannot be traced back to what printed it.
  assert.match(out, /^decklight: deck must live under --root/m);
});

test('a deck presents from any cwd — the root travels with the deck, not the shell', async (t) => {
  // The file-association path (`decklight associate`) launches present from
  // wherever the OS pleases; the served root must not depend on that.
  const dir = deckDir();
  const cwd = mkdtempSync(path.join(tmpdir(), 'decklight-elsewhere-'));
  t.after(() => rmTemp(cwd));
  const { base } = await startPresent(t, dir, { deck: path.join(dir, 'talk.html'), cwd });

  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal((await fetch(base + '/theme.css')).status, 200, 'siblings resolve relative to the deck');
});

// ── the CSP is a header, and it is the documented one ──────────────────────

test('every response carries the CSP as an HTTP header', async (t) => {
  const dir = deckDir();
  const { base } = await startPresent(t, dir);

  for (const p of ['/', '/talk.html', '/theme.css']) {
    const res = await fetch(base + p);
    assert.equal(res.headers.get('content-security-policy'), CSP, `${p} carries the policy`);
  }
});

test('the CSP also rides on errors and the control channels — no uncovered response', async (t) => {
  // The property is "every response", not "every 200" (PRESENT): a 404 page,
  // the control-channel JSON/SSE and the remote controller are all fixed
  // strings or first-party content today, and the header set at one seam is
  // what keeps that true by construction instead of by inspection.
  const dir = deckDir();
  const { base } = await startPresent(t, dir);

  const covered = async (p, init) => {
    const res = await fetch(base + p, init);
    assert.equal(res.headers.get('content-security-policy'), CSP, `${init?.method ?? 'GET'} ${p}`);
    return res;
  };
  assert.equal((await covered('/missing.html')).status, 404);
  assert.equal((await covered('/talk.html', { method: 'POST', body: '{}' })).status, 405);
  assert.equal((await covered('/deck/ping')).status, 200);
  assert.equal((await covered('/deck/remote')).status, 200, 'the controller is a document — where a policy matters most');
  assert.equal((await covered('/deck/remote/qr.svg')).status, 404, 'without --remote the QR refuses — covered too');

  // the SSE stream: its headers arrive before any event does
  const ctl = new AbortController();
  const sse = await fetch(base + '/deck/events', { signal: ctl.signal });
  assert.equal(sse.headers.get('content-security-policy'), CSP, 'GET /deck/events');
  assert.match(sse.headers.get('content-type'), /text\/event-stream/);
  ctl.abort();
});

test('the policy denies by default and opens only what SPEC needs', () => {
  assert.match(CSP, /default-src 'none'/, 'everything not named below is denied');
  assert.match(CSP, /object-src 'none'/);
  assert.match(CSP, /base-uri 'none'/);
  // a credential form pasted into a deck has nowhere to post
  assert.match(CSP, /form-action 'none'/);

  // recorded narration from a bucket, and external background video (PRESENTING)
  assert.match(CSP, /media-src [^;]*https:/);
  // manifest tracks fetch manifest.signed.json from a presigned URL
  assert.match(CSP, /connect-src [^;]*https:/);

  // the theme picker, slide finder and speaker view boot the deck into
  // same-origin iframes — 'none' would break the preview panes
  assert.match(CSP, /frame-src 'self'/);
  assert.match(CSP, /frame-ancestors 'self'/);

  // the local bridges are NOT reachable: live synthesis is an authoring-path
  // engine, and a deck you were emailed probing 127.0.0.1 is a probe
  assert.doesNotMatch(CSP, /127\.0\.0\.1:87/);
});

test('the honest caveat is stated where a user reads it', () => {
  // script-src must carry 'unsafe-inline' — a bundled deck IS inline script —
  // so the usage text has to say the header does not stop code from running.
  assert.match(CSP, /script-src [^;]*'unsafe-inline'/);
  for (const f of [SRC, SERVE]) {
    assert.match(readFileSync(f, 'utf8'), /does not stop a deck from running/i,
      `${path.basename(f)} refuses to imply the CSP sandboxes the deck`);
  }
});

// ── the negative space: the write family refuses ─────────────────────────

test('no-trust mode refuses the whole write family by name — before a route runs', async (t) => {
  // One server, two modes (PRESENTING). The routes that write are registered
  // in both; the mode gate refuses them ahead of the table, so nothing of
  // theirs runs — not the body read, not a validation, not a file write. The
  // refusal is a 403 that says which mode answered: a 405 pretending the
  // route is unknown would send someone looking for a typo.
  const dir = deckDir();
  const { base } = await startPresent(t, dir);
  const family = [
    ['POST', '/deck/edit/slide/notes', '{"slide":1,"text":"pwned"}'],
    ['POST', '/deck/edit/slide/layout', '{}'], ['POST', '/deck/edit/undo', ''], ['POST', '/deck/edit/commit', '{}'],
    ['POST', '/deck/edit/commit/plan', ''], ['POST', '/deck/edit/commit/split', '{}'],
    ['POST', '/deck/edit/commit/tag', '{"name":"v1"}'], ['POST', '/deck/edit/commit/push', ''],
    ['POST', '/deck/edit/shutdown', ''], ['POST', '/deck/edit/restore', '{}'],
    ['POST', '/deck/edit/agent', '{"prompt":"x"}'], ['POST', '/deck/edit/export', '{"kind":"pdf"}'],
    ['POST', '/deck/edit/wizard', '{}'], ['POST', '/deck/edit/theme/mark', '{}'],
    ['GET', '/deck/edit/history', null], ['GET', '/deck/edit/theme/browse', null], ['GET', '/deck/edit/wizard', null],
    // opening the deck in your editor runs a program: never without trust
    ['POST', '/deck/edit/open', '{"slide":1}'], ['POST', '/deck/edit/editor', '{"editor":"vscode"}'], ['GET', '/deck/edit/editor', null],
    ['POST', '/deck/tts', '{"text":"hi"}'], ['GET', '/deck/tts/ping', null], ['GET', '/deck/lipsync/ping', null],
    ['GET', '/deck/review/incoming', null], ['GET', '/deck/review/at?id=x', null],
  ];
  for (const [method, p, body] of family) {
    const res = await fetch(base + p, { method, ...(body === null ? {} : { body }) });
    assert.equal(res.status, 403, `${method} ${p}`);
    assert.equal((await res.json()).noTrust, true, `${method} ${p} names the mode`);
  }
  // and the deck on disk is untouched by every attempt
  assert.equal(readFileSync(path.join(dir, 'talk.html'), 'utf8'), DECK);
});

test('the one probe answers here too, and says no trust', async (t) => {
  const { base } = await startPresent(t, deckDir());
  const j = await (await fetch(base + '/deck/ping')).json();
  assert.equal(j.ok, true);
  assert.equal(j.noTrust, true, 'what the player gates every author affordance on');
  assert.equal(j.locked, true, 'and a lock that cannot be lifted');
  assert.equal(j.name, 'talk.html');
  assert.equal(j.agents, undefined, 'no roster, nothing to edit with');
  assert.equal(j.undo, undefined, 'no history either');
});

test('a POST to an unknown path is still a 405, and writes nothing', async (t) => {
  const dir = deckDir();
  const { base } = await startPresent(t, dir);
  const nonsense = await fetch(base + '/nonsense', { method: 'POST', body: '{}' });
  assert.equal(nonsense.status, 405);
  assert.equal(readFileSync(path.join(dir, 'talk.html'), 'utf8'), DECK);
});

test('every method but GET is refused, on any path', async (t) => {
  const dir = deckDir();
  const { base } = await startPresent(t, dir);

  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const res = await fetch(base + '/talk.html', { method, ...(method === 'DELETE' ? {} : { body: '{}' }) });
    assert.equal(res.status, 405, `${method} /talk.html`);
  }
});

test('nothing is written — the directory is byte-identical after a session', async (t) => {
  const dir = deckDir();
  const before = snapshot(dir);
  const { base } = await startPresent(t, dir);

  await fetch(base + '/');
  await fetch(base + '/theme.css');
  await fetch(base + '/deck/edit/slide/notes', { method: 'POST', body: '{"slide":1,"text":"x"}' });
  await fetch(base + '/deck/edit/slide/layout', { method: 'POST', body: '{"slide":1,"layout":"split"}' });
  await fetch(base + '/missing.html');

  assert.deepEqual(snapshot(dir), before, 'no file created, changed, or touched');
});

// ── the audited bytes are the served bytes (#235) ──────────────────────────

test('a disk edit after startup never reaches the audience — the deck serves from the audited bytes', async (t) => {
  const dir = deckDir();
  const { base } = await startPresent(t, dir);
  assert.match(await (await fetch(base + '/talk.html')).text(), /<h2>Alpha<\/h2>/);

  // Someone with write access edits the deck under the running server. The
  // verdict in the terminal — and the presenter's decision to open the deck —
  // is already spent on the old bytes, so the new ones must never ride it.
  writeFileSync(path.join(dir, 'talk.html'),
    DECK.replace('</body>', '<script>/*smuggled after the verdict*/</script></body>'));

  // Every spelling of the deck's URL still answers with the bytes the label
  // described — including a percent-encoded one, which resolves to the same
  // file and must not slip past into a fresh disk read.
  for (const p of ['/', '/talk.html', '/%74alk.html']) {
    const text = await (await fetch(base + p)).text();
    assert.doesNotMatch(text, /smuggled/, `${p} never serves bytes the audit did not read`);
    assert.match(text, /<h2>Alpha<\/h2>/, `${p} serves the audited deck`);
  }

  // The boundary: the label is an inventory of the DECK, so only the deck is
  // pinned — a file beside it is read per request, exactly as before.
  writeFileSync(path.join(dir, 'theme.css'), '.decklight { color: blue }');
  assert.match(await (await fetch(base + '/theme.css')).text(), /blue/);
});

// ── arguments ──────────────────────────────────────────────────────────────

test('--help prints the policy it will enforce, and exits 0', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, [CLI, 'deck.html', '--no-trust', '--help'], { encoding: 'utf8' });
  assert.match(out, /usage: decklight <deck\.html\|deck\.decklight\|repository url> --no-trust/);
  assert.match(out, /default-src 'none'/, 'the actual policy, not a description of one');
  assert.match(out, /--port/);
});

/** A port nothing is listening on right now — bind :0, read it, let it go. */
async function freePort() {
  const { createServer } = await import('node:net');
  const s = createServer();
  await listenLoadablePort(s);
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

test('--port binds the port asked for, and Ctrl-C exits clean', { skip: noSignals }, async (t) => {
  const dir = deckDir();
  t.after(() => rmTemp(dir));
  const port = await freePort();

  const child = spawn(process.execPath, [CLI, 'talk.html', '--no-trust', '--port', String(port)],
    { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => stop(child));
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  await new Promise((resolve, reject) => {
    const scan = setInterval(() => { if (out.includes(`127.0.0.1:${port}`)) { clearInterval(scan); clearTimeout(bell); resolve(); } }, 25);
    const bell = setTimeout(() => { clearInterval(scan); reject(new Error(`never bound ${port}:\n${out}`)); }, 8000);
  });
  assert.equal((await fetch(`http://127.0.0.1:${port}/talk.html`)).status, 200,
    'serving on the requested port, not a bumped one');

  const code = await new Promise((resolve) => {
    child.on('exit', (c, sig) => resolve(c ?? sig));
    child.kill('SIGINT');
  });
  assert.equal(code, 0, 'Ctrl-C exits 0 — not on a signal, not through a stack trace');
});

test('a deck that is not there is named, not stack-traced', async () => {
  const { execFileSync } = await import('node:child_process');
  let code = 0; let out = '';
  try {
    execFileSync(process.execPath, [CLI, 'nope.html', '--no-trust'], { encoding: 'utf8', stdio: 'pipe' });
  } catch (e) { code = e.status; out = String(e.stderr); }
  assert.equal(code, 1);
  assert.match(out, /^decklight: deck not found: .*nope\.html/m);
});

// ── the phone remote lives here now (NO_TRUST#REMOTE) ───────────────────────

test('--remote hosts the clicker, and the write family still refuses', async (t) => {
  const dir = deckDir();
  const { base, log } = await startPresent(t, dir, { extraArgs: ['--remote'] });

  // the presenting control channel exists…
  const ping = await (await fetch(base + '/deck/ping')).json();
  assert.deepEqual(ping, { ok: true, name: 'talk.html', noTrust: true, locked: true, review: { mode: 'no-trust', git: false, by: null, store: 'talk.review.jsonl' }, phone: true, container: false, session: true });
  assert.equal(ping.agents, undefined, 'and reports no agent roster — there is nothing here that runs one');

  // …the controller and its QR are served…
  assert.equal((await fetch(base + '/deck/remote')).status, 200);
  assert.equal((await fetch(base + '/deck/remote/qr.svg')).status, 200);

  // …a tap relays to the deck…
  const key = await (await fetch(base + '/deck/remote/key', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"key":"next"}',
  })).json();
  assert.equal(key.ok, true);
  assert.equal(key.key, 'next');

  // …and the whole point: no editing surface came along with it.
  for (const p of ['/deck/edit/slide/notes', '/deck/edit/slide/layout', '/deck/edit/undo', '/deck/edit/commit', '/deck/edit/shutdown']) {
    const res = await fetch(base + p, { method: 'POST', body: '{}' });
    assert.equal(res.status, 403, `${p} is refused by the mode`);
  }
  // the one probe answers, and what it identifies is no-trust mode, not an editor
  const probe = await (await fetch(base + '/deck/ping')).json();
  assert.equal(probe.noTrust, true, 'the ping says no trust');
  assert.equal(probe.agents, undefined, 'and names nothing that edits');

  assert.match(log(), /ONLY \/deck\/remote\/\* answers/i);
  assert.equal(readFileSync(path.join(dir, 'talk.html'), 'utf8'), DECK, 'and nothing was written');
});

// The classifier itself. It moved here with the remote: the edit server used
// to call it too, and now binds 127.0.0.1 with no flag that widens it, so this
// is the only server whose requests it decides.
const reqOf = (addr, url, headers = {}) => ({ socket: { remoteAddress: addr }, url, headers });

test('allowRemote: loopback always answers — token or no token, any path', () => {
  for (const addr of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '127.8.9.10']) {
    assert.equal(allowRemote(reqOf(addr, '/talk.html'), null), true, addr);
    assert.equal(allowRemote(reqOf(addr, '/deck/ping'), 'tok'), true, addr);
    assert.equal(allowRemote(reqOf(addr, '/deck/remote/pos'), null), true, addr);
  }
});

test('allowRemote: off-loopback, only /deck/remote/* — and only with the right token', () => {
  const LAN = '192.168.1.23';
  // the /deck/remote?t= URL the phone will carry, and its sub-paths
  assert.equal(allowRemote(reqOf(LAN, '/deck/remote?t=tok'), 'tok'), true);
  assert.equal(allowRemote(reqOf(LAN, '/deck/remote/state?t=tok'), 'tok'), true);
  // the token can ride a header too (fetches from the controller page)
  assert.equal(allowRemote(reqOf(LAN, '/deck/remote/state', { 'x-decklight-token': 'tok' }), 'tok'), true);
  // wrong token, missing token: refused
  assert.equal(allowRemote(reqOf(LAN, '/deck/remote/state?t=nope'), 'tok'), false);
  assert.equal(allowRemote(reqOf(LAN, '/deck/remote/state'), 'tok'), false);
  // no --remote (token null): nothing off-loopback answers at all
  assert.equal(allowRemote(reqOf(LAN, '/deck/remote/state?t='), null), false);
  assert.equal(allowRemote(reqOf(LAN, '/deck/remote?t=null'), null), false);
});

test('allowRemote: the deck itself refuses off-loopback UNCONDITIONALLY', () => {
  const LAN = '10.0.0.7';
  // --remote widens the listener for the clicker and nothing else: the deck and
  // every file beside it stay unreachable from the LAN, token or no token.
  for (const p of ['/talk.html', '/theme.css', '/deck/ping', '/deck/events']) {
    assert.equal(allowRemote(reqOf(LAN, `${p}?t=tok`), 'tok'), false, p);
  }
  // path tricks normalize before the check, and a prefix is not a directory
  assert.equal(allowRemote(reqOf(LAN, '/deck/remote/../talk.html?t=tok'), 'tok'), false);
  assert.equal(allowRemote(reqOf(LAN, '/remotely?t=tok'), 'tok'), false);
});

test('the controller is a self-contained page — no asset a phone could not reach', async (t) => {
  const dir = deckDir();
  const { base } = await startPresent(t, dir, { extraArgs: ['--remote'] });
  const res = await fetch(base + '/deck/remote');
  assert.match(res.headers.get('content-type'), /text\/html/);
  const html = await res.text();
  assert.match(html, /id="next"/);
  assert.match(html, /id="prev"/);
  assert.match(html, /id="pos"/);
  // a phone is off-loopback: anything it fetches from elsewhere is a hole
  assert.doesNotMatch(html, /<link\b/i, 'no external stylesheet');
  assert.doesNotMatch(html, /src\s*=\s*["']https?:/i, 'no external script or image');
  // SPEC NON_GOALS — a clicker, not a second screen
  assert.doesNotMatch(html, /class="decklight"/, 'the phone renders no slides');
});

test('the QR refuses to encode a URL a phone cannot use', async (t) => {
  // Without --remote there is no LAN listener, so a QR would encode 127.0.0.1 —
  // a code that scans cleanly and then goes nowhere is worse than no code.
  const dir = deckDir();
  const { base } = await startPresent(t, dir);
  const res = await fetch(base + '/deck/remote/qr.svg');
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /--remote/, 'and it names the flag that would make it real');
});

test('a locally-presented deck still gets its position readout', async (t) => {
  // /deck/ping and /deck/events are the deck's channel and are loopback
  // business, so they answer with or without --remote; only the LAN listener is
  // what --remote adds.
  const dir = deckDir();
  const { base } = await startPresent(t, dir);
  assert.equal((await (await fetch(base + '/deck/ping')).json()).phone, false);
  const pos = await fetch(base + '/deck/remote/pos', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"i":2,"n":9}',
  });
  assert.equal(pos.status, 200);
});

test('POST /deck/remote/pos is deck→phones only — an off-loopback caller is refused, not rebroadcast', () => {
  // The deck is the one thing that knows the position and it reports from
  // this machine. A phone — or anyone who obtained the QR token — posting a
  // fabricated {i,n} would desync the readout every other phone shows, and a
  // phone has no reason to post one at all.
  const relay = createRemoteRelay({
    deckName: 'talk.html', token: 'tok', remoteUrl: () => 'http://x',
    relayToDeck: () => {}, deckCount: () => 1, CORS: {},
  });
  const answer = (addr, method, path, body = '') => {
    const out = { code: null, chunks: [] };
    const res = {
      writeHead: (code) => { out.code = code; },
      write: (c) => out.chunks.push(String(c)),
      end: (c) => { if (c) out.chunks.push(String(c)); },
    };
    relay.handle({ method, socket: { remoteAddress: addr }, on: () => {} }, res, new URL('http://127.0.0.1' + path), body);
    return out;
  };

  // a phone subscribes to the readout stream…
  const phone = answer('192.168.1.23', 'GET', '/deck/remote/events');
  // …and another LAN caller, token in hand, tries to fabricate the position
  const forged = answer('192.168.1.99', 'POST', '/deck/remote/pos', '{"i":99,"n":99}');
  assert.equal(forged.code, 403, 'refused — pos is not a phone-facing input');
  assert.ok(!phone.chunks.some((c) => c.includes('event: pos')), 'and nothing reached the phones');

  // the deck itself, over loopback, still lands and reaches the phone
  const deck = answer('127.0.0.1', 'POST', '/deck/remote/pos', '{"i":2,"n":9}');
  assert.equal(deck.code, 200);
  assert.ok(phone.chunks.some((c) => c.includes('"i":2')), 'the readout shows the real position');
});

test('the voice recorder\'s beat reaches the phone, and only a well-formed one (#848)', () => {
  const relayed = [];
  const relay = createRemoteRelay({
    deckName: 'talk.html', token: 'tok', remoteUrl: () => 'http://x',
    relayToDeck: (event, data) => relayed.push([event, data]), deckCount: () => 1, CORS: {},
  });
  const answer = (addr, method, path, body = '') => {
    const out = { code: null, chunks: [] };
    const res = {
      writeHead: (code) => { out.code = code; },
      write: (c) => out.chunks.push(String(c)),
      end: (c) => { if (c) out.chunks.push(String(c)); },
    };
    try {
      relay.handle({ method, socket: { remoteAddress: addr }, on: () => {} }, res, new URL('http://127.0.0.1' + path), body);
    } catch { out.code = 400; }   // the mounting server's error path
    return out;
  };
  const phone = answer('192.168.1.23', 'GET', '/deck/remote/events');
  // the deck is capturing beat 2 of 3 on slide 4: the phone says so
  assert.equal(answer('127.0.0.1', 'POST', '/deck/remote/pos', '{"i":4,"n":9,"rec":{"slide":4,"beat":2,"of":3}}').code, 200);
  assert.ok(phone.chunks.some((c) => c.includes('"rec":{"slide":4,"beat":2,"of":3}')), 'the beat reached the phone');
  // a report with no recorder is the readout it always was
  assert.equal(answer('127.0.0.1', 'POST', '/deck/remote/pos', '{"i":5,"n":9}').code, 200);
  assert.ok(phone.chunks.at(-1).includes('"rec":null'), 'and recording ended on the phone too');
  // a half-formed beat is refused, not shown
  assert.equal(answer('127.0.0.1', 'POST', '/deck/remote/pos', '{"i":5,"n":9,"rec":{"slide":"x"}}').code, 400);
  // retake is a key the phone can send; anything else still is not
  assert.equal(answer('192.168.1.23', 'POST', '/deck/remote/key', '{"key":"retake"}').code, 200);
  assert.deepEqual(relayed.at(-1), ['remote', { key: 'retake' }]);
  assert.equal(answer('192.168.1.23', 'POST', '/deck/remote/key', '{"key":"stop"}').code, 400);
});

test('the controller has a retake button, shown only while recording (#848)', async () => {
  const { remoteControllerHtml } = await import('../cli/remote.mjs');
  const html = remoteControllerHtml('talk.html');
  assert.match(html, /id="retake"/);
  assert.match(html, /#retake \{ display: none; \}/, 'hidden by default');
  assert.match(html, /body\.recording #retake \{ display: block;/, 'shown while the recorder captures a beat');
  assert.match(html, /send\('retake'\)/);
});

test('the remote never writes, and a malformed payload is refused not crashed', async (t) => {
  const dir = deckDir();
  const before = snapshot(dir);
  const { base } = await startPresent(t, dir, { extraArgs: ['--remote'] });

  for (const body of ['{"key":"rm -rf"}', '{"i":"nope"}', 'not json at all', '']) {
    const res = await fetch(base + '/deck/remote/key', { method: 'POST', body });
    assert.ok(res.status >= 400, `refused: ${body}`);
  }
  assert.deepEqual(snapshot(dir), before, 'no file created, changed, or touched');
});

// ── the upstream (NO_TRUST#UPSTREAM) — promised in #342, written in this review ─
//
// These are the only routes in `--no-trust` that ACT, and they shipped without
// route tests. The design's whole safety argument is a list of refusals —
// structurally absent on a deck outside a clone, 403 on any origin that is not
// exactly this server's own (a sandboxed plugin iframe's origin is `null`, and
// presenter chrome must not be able to fast-forward the presenter's repository),
// dead unless --upstream-pull was typed — and a refusal nobody tests is a
// refusal that can quietly stop refusing.

/** A bare origin repo and a clone of it whose deck present will serve. */
function clonePair(t) {
  const origin = mkdtempSync(path.join(tmpdir(), 'decklight-origin-'));
  const clone = mkdtempSync(path.join(tmpdir(), 'decklight-clone-'));
  t.after(() => { rmTemp(origin); rmTemp(clone); });
  const g = (dir, args) => execFileSync('git', args,
    { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const seed = mkdtempSync(path.join(tmpdir(), 'decklight-seed-'));
  t.after(() => rmTemp(seed));
  g(seed, ['init', '-q', '-b', 'main']);
  g(seed, ['config', 'user.email', 't@example.com']);
  g(seed, ['config', 'user.name', 'Test']);
  g(seed, ['config', 'commit.gpgsign', 'false']);
  writeFileSync(path.join(seed, 'talk.html'), DECK);
  writeFileSync(path.join(seed, 'theme.css'), '.decklight { color: red }');
  g(seed, ['add', '-A']);
  g(seed, ['commit', '-qm', 'first cut']);
  execFileSync('git', ['init', '-q', '--bare', origin], { stdio: 'ignore' });
  // The bare repo's HEAD points at init.defaultBranch — 'main' on one machine,
  // 'master' on the CI runner. The seed pushes 'main', the clone checks out
  // origin's HEAD, and when that names a branch nobody pushed, git 'succeeds'
  // with a WARNING and an EMPTY working tree — present then refuses a deck
  // that is not there. Pin it, the same lesson the marketplace fixtures learned.
  g(origin, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  g(seed, ['remote', 'add', 'origin', origin]);
  g(seed, ['push', '-q', 'origin', 'main']);
  execFileSync('git', ['clone', '-q', origin, path.join(clone, 'work')], { stdio: 'ignore' });
  const work = path.join(clone, 'work');
  g(work, ['config', 'user.email', 't@example.com']);
  g(work, ['config', 'user.name', 'Test']);
  const pushFromSeed = (mutate, msg) => {
    mutate(seed);
    g(seed, ['commit', '-qam', msg]);
    g(seed, ['push', '-q', 'origin', 'main']);
  };
  return { work, seed, pushFromSeed, g };
}

const ownOrigin = (base) => ({ Origin: base });

test('outside a clone the upstream routes do not exist — not even to refuse', async (t) => {
  // The structural gate: on a deck you were emailed there is nothing to
  // refuse, because there is nothing there. A POST lands on the same 405 as a
  // POST to /anything.
  const dir = deckDir();
  const { base } = await startPresent(t, dir);
  assert.equal((await fetch(`${base}/deck/upstream`)).status, 404);
  const r = await fetch(`${base}/deck/upstream/pull`, { method: 'POST', headers: ownOrigin(base) });
  assert.equal(r.status, 405);
});

test('in a clone the readout answers, and a check finds the pushed commit', async (t) => {
  const { work, pushFromSeed } = clonePair(t);
  const { base } = await startPresent(t, work,
    { cwd: work, env: { CI: undefined, DECKLIGHT_NO_UPSTREAM_CHECK: undefined } });
  const before = await (await fetch(`${base}/deck/upstream`)).json();
  assert.equal(before.ok, true);
  assert.equal(before.pull.offered, false, 'a pull was offered without --upstream-pull');
  assert.equal(before.pull.reason, 'start with --upstream-pull');

  // Join the startup check before pushing so the next request fetches again.
  const check = async () => (await fetch(`${base}/deck/upstream/check`,
    { method: 'POST', headers: ownOrigin(base) })).json();
  assert.equal((await check()).state, 'up-to-date');

  pushFromSeed((d) => writeFileSync(path.join(d, 'talk.html'),
    DECK.replace('Alpha', 'Alpha Two')), 'sharpen the title');
  const after = await check();
  assert.equal(after.state, 'behind');
  assert.equal(after.behind, 1);
  assert.equal(after.commits[0].subject, 'sharpen the title');
});

test('without --upstream-pull the pull route is dead, not forbidden', async (t) => {
  const { work } = clonePair(t);
  const { base } = await startPresent(t, work,
    { cwd: work, env: { CI: undefined, DECKLIGHT_NO_UPSTREAM_CHECK: undefined } });
  const r = await fetch(`${base}/deck/upstream/pull`, { method: 'POST', headers: ownOrigin(base) });
  assert.equal(r.status, 405, 'the pull answered at all — it must not be registered');
});

test('the pull refuses every origin that is not exactly this server', async (t) => {
  // `null` is a SANDBOXED IFRAME's origin, which is exactly what presenter
  // plugins run in: an installed timer widget must not be able to fast-forward
  // the repository. And a route that acts for a reader answers this server's
  // page only, so not a bare caller either, even one holding the session.
  const { work } = clonePair(t);
  const { base } = await startPresent(t, work, { cwd: work, extraArgs: ['--upstream-pull'],
    env: { CI: undefined, DECKLIGHT_NO_UPSTREAM_CHECK: undefined } });
  for (const [why, headers] of [
    ['a foreign site', { Origin: 'https://evil.example' }],
    ['a sandboxed iframe (null)', { Origin: 'null' }],
    ['no Origin at all', {}],
    ['loopback on another port', { Origin: 'http://127.0.0.1:1' }],
  ]) {
    // the bare fetch: nothing added for the caller, and the token sent, so it is the ORIGIN that is refused
    const r = await globalThis.fetch(`${base}/deck/upstream/pull`, { method: 'POST', headers: { ...headers, 'x-decklight-token': await sessionOf(base) } });
    assert.equal(r.status, 403, `${why} was allowed to pull`);
  }
  // …and this server's own origin without the session is refused as well
  const r = await globalThis.fetch(`${base}/deck/upstream/pull`, { method: 'POST', headers: { Origin: base } });
  assert.equal(r.status, 403, 'the right origin, without the session token, was allowed to pull');
});

test('the armed pull fast-forwards, and only ever fast-forwards', async (t) => {
  const { work, pushFromSeed, g } = clonePair(t);
  const { base } = await startPresent(t, work, { cwd: work, extraArgs: ['--upstream-pull'],
    env: { CI: undefined, DECKLIGHT_NO_UPSTREAM_CHECK: undefined } });
  const tip = g(work, ['rev-parse', 'HEAD']);

  pushFromSeed((d) => writeFileSync(path.join(d, 'talk.html'),
    DECK.replace('Alpha', 'Alpha Two')), 'sharpen the title');
  await fetch(`${base}/deck/upstream/check`, { method: 'POST', headers: ownOrigin(base) });
  const pulled = await (await fetch(`${base}/deck/upstream/pull`,
    { method: 'POST', headers: ownOrigin(base) })).json();
  assert.equal(pulled.ok, true, JSON.stringify(pulled));
  assert.notEqual(g(work, ['rev-parse', 'HEAD']), tip, 'the working tree did not move');
  assert.match(readFileSync(path.join(work, 'talk.html'), 'utf8'), /Alpha Two/);

  // and a DIVERGED clone is a refusal, never a merge: the deck commits locally,
  // the origin moves separately, and --ff-only must say no
  g(work, ['commit', '-qam', 'local divergence', '--allow-empty']);
  pushFromSeed((d) => writeFileSync(path.join(d, 'theme.css'),
    '.decklight { color: blue }'), 'recolor');
  await fetch(`${base}/deck/upstream/check`, { method: 'POST', headers: ownOrigin(base) });
  const refused = await (await fetch(`${base}/deck/upstream/pull`,
    { method: 'POST', headers: ownOrigin(base) })).json();
  assert.equal(refused.ok, false, 'a diverged clone was pulled anyway');
  assert.equal(g(work, ['status', '--porcelain']).length, 0, 'the refusal left the tree dirty');
});

test('--no-upstream removes the feature even inside a clone', async (t) => {
  const { work } = clonePair(t);
  const { base } = await startPresent(t, work, { cwd: work,
    extraArgs: ['--no-upstream', '--upstream-pull'],
    env: { CI: undefined, DECKLIGHT_NO_UPSTREAM_CHECK: undefined } });
  assert.equal((await fetch(`${base}/deck/upstream`)).status, 404);
  const r = await fetch(`${base}/deck/upstream/pull`, { method: 'POST', headers: ownOrigin(base) });
  assert.equal(r.status, 405);
});

test('under CI the upstream feature is off by design — even in a clone', async (t) => {
  // upstreamSuppressed() returns 'CI' when env.CI is set: a present running in
  // a pipeline must not fetch. This is the behaviour that failed this very
  // suite on GitHub Actions until the fixtures cleared the variable — pinned
  // here so the next person finds a test instead of a mystery.
  const { work } = clonePair(t);
  const { base } = await startPresent(t, work,
    { cwd: work, extraArgs: ['--upstream-pull'], env: { CI: 'true' } });
  assert.equal((await fetch(`${base}/deck/upstream`)).status, 404);
});
