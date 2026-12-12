// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
// Small fixtures several test files hand-rolled verbatim: the optional-dep and
// Windows skip guards, and the stub rhubarb the viseme tests run instead of the
// real binary.

import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// node-pty and js-yaml are optional (CLI recording only); a checkout without
// them should SKIP the tests that need them, not fail. The value is a skip
// reason string (truthy) or false.
//
// Windows skips them too, installed or not: `decklight cast` records a POSIX
// shell (`/bin/zsh`, `/bin/bash`), and a Windows machine that happens to have
// node-pty built would otherwise fail every one on "shell not found".
export const optionalDepSkip = (() => {
  if (process.platform === 'win32') return 'decklight cast records a POSIX shell';
  const require = createRequire(import.meta.url);
  try { require.resolve('node-pty'); require.resolve('js-yaml'); return false; }
  catch { return 'node-pty/js-yaml not installed (optional deps)'; }
})();

// the stub rhubarb is a POSIX shell script, so the tests that write it can't
// run on Windows.
export const winShellSkip = process.platform === 'win32' ? 'stub rhubarb is a shell script' : false;

/**
 * Write a stub `rhubarb` into `dir`: it answers `--version`, and copies
 * `fixture` to whatever `-o` names, so the viseme pipeline runs end-to-end
 * without the real binary (or a GPU). Returns the stub's path.
 */
/**
 * Write a stub `piper` into `dir`: answers `--help`, refuses a voice whose
 * .onnx is not in --data-dir with the real error string, and for every line
 * of text on stdin drops a small valid WAV into the -d spool dir, announcing
 * it on stderr exactly like the real piper (`INFO:__main__:Wrote <path>`) —
 * the signal createPiper's resident wrapper synchronizes on. Lets the whole
 * tts pipeline (wizard test synthesis included) run end-to-end without the
 * 120 MB model. Returns the stub's path.
 */
export function writeFakePiper(dir) {
  const stub = join(dir, 'piper');
  writeFileSync(stub, `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2);
if (args.includes('--help')) process.exit(0);
const get = (f) => args[args.indexOf(f) + 1];
const model = get('-m'), out = get('-d');
const dataDir = args.includes('--data-dir') ? get('--data-dir') : null;
if (dataDir && !fs.existsSync(path.join(dataDir, model + '.onnx'))) {
  process.stderr.write('Unable to find voice: ' + model + '\\n');
  process.exit(1);
}
let n = 0, buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => {
  buf += c;
  const lines = buf.split('\\n'); buf = lines.pop();
  for (const line of lines) {
    if (!line.trim()) continue;
    const pcm = Buffer.alloc(24000);           // half a second of 24 kHz silence
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
    h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
    const f = path.join(out, Date.now() + '_' + (n++) + '.wav');
    fs.writeFileSync(f, Buffer.concat([h, pcm]));
    process.stderr.write('INFO:__main__:Wrote ' + f + '\\n');
  }
});
`, { mode: 0o755 });
  return stub;
}

export function writeRhubarbStub(dir, fixture) {
  const stub = join(dir, 'rhubarb');
  writeFileSync(stub, `#!/bin/sh
[ "$1" = "--version" ] && { echo "Rhubarb stub"; exit 0; }
out=""; prev=""
for a in "$@"; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done
cp "${fixture}" "$out"
`, { mode: 0o755 });
  return stub;
}

// ── running a child on somebody else's operating system ────────────────────
// Three things every test that spawns a process gets wrong on Windows, in one
// place. They were found by the first Windows CI run, where 15 of the 25
// failures came from the first of them alone.

/**
 * A child environment with `overrides` applied — case-INSENSITIVELY.
 *
 * Windows spells it `Path`. `{ ...process.env, PATH: dir }` therefore produces
 * an object carrying BOTH keys, the real one and the override, and which one
 * the child sees is anybody's guess. Every test that narrows PATH to say "no
 * git and no agents here" was quietly still handing the child the whole real
 * PATH, so the thing it was proving absent was present.
 */
export function childEnv(overrides = {}, base = process.env) {
  const env = { ...base };
  for (const key of Object.keys(overrides)) {
    for (const existing of Object.keys(env)) {
      if (existing !== key && existing.toLowerCase() === key.toLowerCase()) delete env[existing];
    }
    env[key] = overrides[key];
  }
  return env;
}

/**
 * A home directory every platform agrees on.
 *
 * `os.homedir()` reads `$HOME` on POSIX and `%USERPROFILE%` on Windows, so a
 * test that sets only HOME redirects nothing there — and then writes into the
 * real user profile while asserting about a temp one.
 */
export const homeEnv = (home) => ({ HOME: home, USERPROFILE: home });

/**
 * A fake executable on PATH, in whatever shape this OS will actually run.
 *
 * The logic goes in a `.mjs` and the shim only forwards to it, because the
 * alternative is maintaining the same behaviour twice — once in `sh` and once
 * in batch, whose quoting rules are their own adventure. Windows gets a `.cmd`
 * (which `onPath` already looks for); everything else gets a `#!/bin/sh` stub
 * with the executable bit.
 */
export function writeFakeBin(dir, name, js) {
  const script = join(dir, `${name}.mjs`);
  writeFileSync(script, js);
  if (process.platform === 'win32') {
    const cmd = join(dir, `${name}.cmd`);
    writeFileSync(cmd, `@"${process.execPath}" "%~dp0${name}.mjs" %*\r\n`);
    return cmd;
  }
  const sh = join(dir, name);
  writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  return sh;
}

/**
 * Remove a temp directory a child process may still be holding.
 *
 * POSIX unlinks a directory out from under a running process without
 * complaint; Windows locks it while any process has it open — as a cwd, or
 * with a file handle — and `rmSync` fails `EBUSY`. A test that spawns a server
 * in a temp dir and kills it a moment before cleanup therefore fails in its
 * TEARDOWN, having passed: 26 of them did on the first Windows run that got
 * that far. `maxRetries`/`retryDelay` is Node's own answer, and costs nothing
 * where the first attempt already works.
 */
export function rmTemp(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    return true;
  } catch {
    // Give up quietly. A cleanup hook is registered before the server it has to
    // outlive — `tmp(t)` runs first, so its hook runs first — and no amount of
    // retrying beats a process that is killed in the NEXT hook. On POSIX this
    // never happens (a directory unlinks out from under a live process), so a
    // swallowed failure here is Windows holding a lock on a directory in the
    // run's own temp root, which test/temp-root.mjs removes once every child
    // has exited. The assertion is the test; the
    // housekeeping is not, and a passing test must not fail on it.
    return false;
  }
}

/**
 * A scratch directory, cleaned up for you.
 *
 * This was written fifteen times across the suite, in three shapes: a bare
 * mkdtempSync that leaked the directory, a `process.on('exit')` that swept it
 * at the end, and a `t.after` that swept it per test. One function, and the
 * shape is chosen by whether you hand it the test context: with `t` the dir
 * dies with the test, without it the dir dies with the process — never leaks.
 */
export function tmp(prefix, t) {
  const dir = mkdtempSync(join(tmpdir(), `decklight-${prefix}-`));
  if (t) t.after(() => rmTemp(dir));
  else process.on('exit', () => rmTemp(dir));
  return dir;
}

/** Is `bin` on PATH? `which`/`where`, never a version flag: some tools exit 1 on --version. */
export function have(bin) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [bin], { stdio: 'ignore' });
    return true;
  } catch { return false; }
}

/** `await wait(ms)` — for harnesses that watch a deck settle. */
export const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/**
 * Run the CLI and report `{ code, out }` — the shape seven test files each
 * re-derived from execFileSync's try/catch.
 *
 * The contract they all converged on, kept exactly: on success `out` is
 * stdout; on failure `code` is the exit status and `out` is stdout + stderr,
 * so an assertion can `match` a refusal wherever the CLI printed it. `home`
 * sets DECKLIGHT_HOME (the config root the CLI reads), `cwd` and `env` pass
 * through.
 */
export function cli(args, { home, cwd, env = {}, input } = {}) {
  const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'decklight.mjs');
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8', cwd, input,
    env: { ...process.env, ...(home ? { DECKLIGHT_HOME: home } : {}), ...env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const out = r.status === 0 ? r.stdout : (r.stdout ?? '') + (r.stderr ?? '');
  return { code: r.status ?? 1, out, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/**
 * Stop a child the way that lets its coverage reach the report.
 *
 * Twenty-five `t.after` hooks killed their server with SIGKILL. Correct for
 * cleanup — a SIGKILL never leaves a zombie — and exactly wrong for coverage:
 * V8 flushes a process's coverage on a clean exit, and SIGKILL is the one exit
 * that is not clean, so every server the suite boots reported 0% of the code
 * it ran. SIGTERM first (the servers exit(0) on it), and SIGKILL only if it
 * has not gone in a moment. Resolves once the process is gone either way, so
 * a t.after that awaits it never races the next test onto the same port.
 */
export function stop(child, { grace = 2000 } = {}) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((done) => {
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, grace);
    child.once('exit', () => { clearTimeout(timer); done(); });
    try { child.kill('SIGTERM'); } catch { clearTimeout(timer); done(); }
  });
}

// ── the deck session (SPEC PRESENTING_EDITING) ──────────────────────────────
// Every route of the deck server asks for the per-run token it wrote into the
// deck page (cli/session.mjs). A test is not that page, so it does what a
// same-machine tool would have to: read the page, take the token off it.

const sessions = new Map();   // origin → token

/** The session token of the deck server at `origin` (`http://127.0.0.1:<port>`), read off the deck page it serves. */
export async function sessionOf(origin, { fresh = false } = {}) {
  const at = new URL(origin).origin;
  if (!fresh && sessions.has(at)) return sessions.get(at);
  const html = await (await fetch(`${at}/`)).text();
  const token = /<meta name="decklight-token" content="([^"]+)">/.exec(html)?.[1] ?? null;
  sessions.set(at, token);
  return token;
}

/**
 * `fetch`, as the deck's own page would make it: a request under /deck/ carries
 * the session token, and a POST its own Origin. Import it AS `fetch` in a file that drives a deck server.
 * A test that names its own `x-decklight-token` (a wrong one, an empty one)
 * keeps it; one that must send none uses `globalThis.fetch`.
 *
 * A port can be bound twice in one test (a server stopped and started again),
 * so a 403 on a remembered token is retried once with the page's current one.
 * The gate refuses before a handler runs: nothing happened the first time.
 */
export async function sessionFetch(url, init = {}) {
  let u;
  try { u = new URL(String(url)); } catch { return fetch(url, init); }
  const headers = new Headers(init.headers ?? undefined);
  if (!u.pathname.startsWith('/deck/') || headers.has('x-decklight-token')) return fetch(url, init);
  const remembered = sessions.has(u.origin);
  const send = async (token) => {
    const h = new Headers(headers);
    if (token) h.set('x-decklight-token', token);
    // a page's POST always says where it came from, and the routes that act
    // for a reader (a review's push, a pull) answer this server's page only
    if ((init.method ?? 'GET').toUpperCase() === 'POST' && !h.has('origin')) h.set('origin', u.origin);
    return fetch(url, { ...init, headers: h });
  };
  const token = await sessionOf(u.origin);
  const res = await send(token);
  if (res.status !== 403 || !remembered) return res;
  const now = await sessionOf(u.origin, { fresh: true });
  if (now === token) return res;
  await res.body?.cancel?.();
  return send(now);
}

/** A served deck page as the file has it: the session meta the server wrote into the response taken back out. */
export const withoutSession = (html) => html.replace(/<meta name="decklight-token" content="[^"]+">/, '');

// ── the bridges' session (SPEC PRESENTING_VOICE) ────────────────────────────
// A voice or lip-sync bridge asks for its run's token on every route
// (tools/bridge.mjs). A test starts its bridge the way `decklight <deck>` does,
// handing it a known token in the environment, and sends it back.

/** The token a test hands its bridge. */
export const BRIDGE_TOKEN = 'test-bridge-session-0123456789-abcdefghij';
/** The environment that hands it over (cli/session.mjs `SESSION_ENV`). */
export const bridgeEnv = { DECKLIGHT_SESSION: BRIDGE_TOKEN };

/** `fetch` with the bridge's token. Import it AS `fetch` in a file that drives a bridge; a test that must send none uses `globalThis.fetch`. */
export function bridgeFetch(url, init = {}) {
  const headers = new Headers(init.headers ?? undefined);
  if (!headers.has('x-decklight-token')) headers.set('x-decklight-token', BRIDGE_TOKEN);
  return fetch(url, { ...init, headers });
}
