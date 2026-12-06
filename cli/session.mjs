// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The deck session (SPEC PRESENTING_EDITING): the one secret a run of the deck
// server shares with the page it serves, and with nothing else.
//
// A request's `Origin` says where a page came from, never who wrote the code
// that is asking: a sandboxed frame says `null`, and so does a deck opened
// from disk. So the server mints a token when it starts, writes it into the
// deck page on its way out (a `<meta>`, never into the file), and asks for it
// back on every route that reads or changes the deck. Code that cannot read
// the deck's own document cannot learn it.
//
// The one other reader is a second `decklight` on the same machine, which
// stops the first cleanly before taking its port (port-conflict.mjs). It runs
// as the same user, so it is handed the token the way one process hands
// another anything: a file only that user can read, under the config home,
// gone when the server exits.
//
// The voice and lip-sync bridges hold a session too, and ask for it on every
// route (tools/bridge.mjs `gateBridge`). `decklight <deck>` hands the deck
// server and the bridges it starts the same one (`SESSION_ENV`); a bridge
// started on its own mints its own. Each records it under its port, like the
// deck server, which is how the deck server's proxy reaches a bridge another
// run started.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';

/** The header a page sends the token in. */
export const SESSION_HEADER = 'x-decklight-token';
/** The `<meta name>` the served deck carries it in. */
export const SESSION_META = 'decklight-token';

/** A new token: 192 bits, URL-safe. */
export const mintSession = () => randomBytes(24).toString('base64url');

/**
 * The environment variable `decklight <deck>` hands its token to the servers
 * it starts in, so the deck server and the voice and lip-sync bridges of one
 * run share one session (SPEC PRESENTING_VOICE). An environment, not an
 * argument: another user can list a process's arguments, not its environment.
 */
export const SESSION_ENV = 'DECKLIGHT_SESSION';

/**
 * This process's session: the one it was handed, or a new one. Taken out of
 * the environment as it is read, so nothing this process starts in turn (an
 * agent, a synthesizer, a GPU model) inherits it.
 */
export function takeSession(env = process.env) {
  const handed = env[SESSION_ENV];
  delete env[SESSION_ENV];
  return typeof handed === 'string' && /^[A-Za-z0-9_-]{32,}$/.test(handed) ? handed : mintSession();
}

/** Is `sent` the token `want`? Constant-time in the token's bytes; never true for a missing `want`. */
export function tokenMatches(sent, want) {
  if (typeof want !== 'string' || !want || typeof sent !== 'string') return false;
  const a = Buffer.from(sent);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The deck page with its session written in, for the response only.
 *
 * Right after the doctype, where the parser files a `<meta>` under `<head>`
 * whether or not the document wrote one: a search for `<head>` could land in
 * a string of an inlined runtime, and a meta BEFORE the doctype would put the
 * page in quirks mode. A document with no doctype is in quirks mode already.
 */
export function withSessionMeta(html, token) {
  if (!token) return html;
  const meta = `<meta name="${SESSION_META}" content="${token}">`;
  const m = /^(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i.exec(html);
  return m ? html.slice(0, m[0].length) + meta + html.slice(m[0].length) : meta + html;
}

// ── the hand-off to a second decklight on this machine ────────────────────

const runDir = (env = process.env) => join(env.DECKLIGHT_HOME || join(homedir(), '.decklight'), 'run');
const runFile = (port, env) => join(runDir(env), `${Number(port)}.json`);

/** Record this run's token for the port it bound, readable by this user only. Best effort: a read-only home costs the clean takeover, nothing else. */
export function writeRunFile(port, token, env = process.env) {
  try {
    mkdirSync(runDir(env), { recursive: true, mode: 0o700 });
    writeFileSync(runFile(port, env), JSON.stringify({ pid: process.pid, token }), { mode: 0o600 });
    return true;
  } catch { return false; }
}

/** The token of the server on `port`, or null when nothing recorded one. */
export function readRunToken(port, env = process.env) {
  try {
    const { token } = JSON.parse(readFileSync(runFile(port, env), 'utf8'));
    return typeof token === 'string' && token ? token : null;
  } catch { return null; }
}

/** Forget it, if it is still this process's. */
export function removeRunFile(port, env = process.env) {
  try {
    const { pid } = JSON.parse(readFileSync(runFile(port, env), 'utf8'));
    if (pid === process.pid) rmSync(runFile(port, env), { force: true });
  } catch { /* already gone */ }
}
