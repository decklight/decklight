// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Shared "the port's taken" resolution for `decklight <deck>`'s edit server.
// The occupant is usually a PAST edit server (you started one
// yesterday, forgot, and now `init`/`open` wants the same default port) — so
// rather than guess at a PID, ask it directly: every edit server answers
// GET /deck/ping with the deck it's serving, and POST /deck/edit/shutdown stops it
// as cleanly as its own Ctrl-C (final autocommit included). That makes "kill
// it and take over" a plain HTTP round trip, no lsof/ps, no platform split.
//
// Used two ways: reactively, when edit's own server.listen() hits
// EADDRINUSE, and proactively, by author BEFORE it spawns the edit child —
// that child's stdin is closed (piped, not a TTY), so it could never ask.

import { createConnection, createServer } from 'node:net';
import { execFileSync } from 'node:child_process';
import { SESSION_HEADER, readRunToken } from './session.mjs';

/** Is something listening on `port`? Port 0 ("OS picks one") never conflicts. */
export function isPortOpen(port, host = '127.0.0.1', timeout = 400) {
  if (!port) return Promise.resolve(false);
  return new Promise((done) => {
    const socket = createConnection({ host, port, timeout });
    socket.once('connect', () => { socket.destroy(); done(true); });
    socket.once('timeout', () => { socket.destroy(); done(false); });
    socket.once('error', () => done(false));
  });
}

/**
 * Where to dial a server that was asked to listen on `host`: a wildcard is
 * not an address, and the deck server answers only a `Host` that names it
 * (serve.mjs `gateRequest`), which on this machine is loopback.
 */
const dial = (host) => (host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host);

/** Ask the occupant what it's editing — null if it isn't an edit server at all. */
export async function identifyEditServer(port, host = '127.0.0.1') {
  try {
    const res = await fetch(`http://${dial(host)}:${port}/deck/ping`, { signal: AbortSignal.timeout(800) });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.ok ? data : null;
  } catch {
    return null;
  }
}

/**
 * The same question for a BRIDGE — the voice bridge answers `/tts/ping` and
 * the lip-sync bridge `/ping`, not `/deck/ping`, so an edit-server probe
 * reports them as strangers and the offer to take the port over never
 * appears.
 *
 * Returns the same shape the caller already handles: something with a `name`
 * to put in a sentence.
 */
export async function identifyBridge(port, host = '127.0.0.1') {
  try {
    // a bridge answers the holders of its session only (tools/bridge.mjs),
    // which it recorded under its port for this; a bridge from before there
    // was one answers without
    const token = readRunToken(port);
    const init = { signal: AbortSignal.timeout(800), ...(token ? { headers: { [SESSION_HEADER]: token } } : {}) };
    let res = await fetch(`http://${host}:${port}/tts/ping`, init);
    if (!res.ok) res = await fetch(`http://${host}:${port}/ping`, { ...init, signal: AbortSignal.timeout(800) });
    if (!res.ok) return null;
    const d = await res.json();
    if (!d?.ok) return null;
    // tts answers with an engine, lipsync with its own shape; either way the
    // point is that a decklight bridge is there and can be asked to stop.
    return { ...d, bridge: true, name: d.engine ? `the ${d.engine} voice bridge` : 'a decklight bridge' };
  } catch {
    return null;
  }
}

/**
 * Who holds this port, when it is NOT one of ours.
 *
 * This file's whole premise was "ask it over HTTP, never guess at a PID — no
 * lsof, no platform split", and that is still right for anything decklight can
 * stop cleanly. But it left the commonest real case mute: a stranger's process
 * on the port produced a bare "using a different port", or — for the bridges,
 * which never called any of this — a raw EADDRINUSE stack trace.
 *
 * So a stranger gets NAMED, best effort, and only to put in a question. `lsof`
 * is macOS/Linux; Windows and a missing lsof simply return null and the caller
 * falls back to moving ports, which is what it did before.
 */
export function identifyStranger(port, { exec = null } = {}) {
  if (process.platform === 'win32') return null;
  try {
    const run = exec ?? ((cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', timeout: 2000 }));
    const out = run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-F', 'pc']);
    // `-F pc` prints `p<pid>` and `c<command>` on their own lines
    const pid = /^p(\d+)$/m.exec(out)?.[1];
    const command = /^c(.+)$/m.exec(out)?.[1];
    return pid ? { pid: Number(pid), command: command ?? 'an unknown process' } : null;
  } catch {
    return null;   // no lsof, no permission, nothing listening — all "we cannot say"
  }
}

/** Ask it to stop — it saves (a snapshot, or a commit under --git-mode timer) and exits, same as its own Ctrl-C. Resolves once the port is free. */
export async function shutdownEditServer(port, host = '127.0.0.1') {
  try {
    // its session token, which it left for exactly this (session.mjs); a
    // server from before there was one answers without
    const token = readRunToken(port);
    await fetch(`http://${dial(host)}:${port}/deck/edit/shutdown`, {
      method: 'POST', signal: AbortSignal.timeout(800),
      ...(token ? { headers: { [SESSION_HEADER]: token } } : {}),
    });
  } catch {
    // it may hang up mid-response as it exits — that's the expected shape
  }
  for (let i = 0; i < 30 && (await isPortOpen(port, host)); i++) await new Promise((r) => setTimeout(r, 100));
  return !(await isPortOpen(port, host));
}

/**
 * Can we actually LISTEN on this port?
 *
 * `isPortOpen` asks a different question — it connects, so it answers "is
 * somebody there". For "may I have this port" that is the wrong question, and
 * on Windows it is wrong in a way that fails: Hyper-V and WinNAT reserve blocks
 * of ephemeral ports (`netsh int ipv4 show excludedportrange`), and a reserved
 * port has NOTHING LISTENING on it. Connect is refused, `isPortOpen` says
 * "free", and the bind that follows gets `EACCES` — a permission error, not
 * `EADDRINUSE`, which is why it read as a crash rather than a busy port (#334).
 *
 * Binding is the only probe that answers the question being asked. It costs one
 * listen/close per candidate, which is cheaper than the connect it replaces.
 */
export function canBind(port, host = '127.0.0.1') {
  return new Promise((done) => {
    const server = createServer();
    // Every reason a bind can fail is a reason to try the next port: taken
    // (EADDRINUSE), reserved or privileged (EACCES), or an address this host
    // does not have (EADDRNOTAVAIL). None of them become usable by waiting.
    server.once('error', () => done(false));
    server.once('listening', () => server.close(() => done(true)));
    try { server.listen(port, host); } catch { done(false); }
  });
}

/**
 * The next port at or after `port` this process can actually bind.
 *
 * Bounded, because the failure it now catches can repeat: a Hyper-V reservation
 * is a BLOCK of ports, often 16 or more, and an unbounded walk through one is
 * indistinguishable from a hang. Giving up returns the original port so the
 * caller fails with the real bind error rather than on a number this function
 * invented.
 */
export async function nextFreePort(port, host = '127.0.0.1', tries = 64) {
  for (let p = port; p < port + tries && p <= 65535; p++) {
    if (await canBind(p, host)) return p;
  }
  return port;
}

/**
 * Pure: what to do about a taken port — testable without a socket or a
 * terminal. Only offers to kill an occupant we can actually identify AND
 * only when something can be asked.
 *
 * A BRIDGE MAY NEVER MOVE, and that is the whole reason `kind` exists. The
 * two servers fail differently because only one of them gets to announce
 * where it landed:
 *
 *   the EDIT server hands its address to a human. It prints the URL it
 *   actually bound and you open that one, so bumping costs nothing.
 *
 *   a BRIDGE hands its address to nobody. The deck does not discover the
 *   bridge, it ASSUMES it: served over http, `src/core/narration.js` asks its
 *   own origin for `/tts` (and derives /ping, /engines, /voices from it) and
 *   `src/core/character.js` for `/lipsync`, which the edit server proxies
 *   to the ports it gave the bridges (#520); opened from disk, both fall back
 *   to `127.0.0.1:8787` and `:8789`, and the only override is a
 *   `liveUrl`/`bridgeUrl` written into the deck itself. A bridge run alone
 *   for a file:// deck is therefore still assumed at its literal port.
 *
 * So a bridge that bumps is a bridge nobody is talking to: the deck keeps
 * knocking on 8787, reaches whatever squats there, and reports no live voice
 * with nothing on screen to explain it. That is strictly worse than the
 * EADDRINUSE crash this replaced — the crash at least said something. A
 * bridge therefore either takes ITS port, or stands aside for the bridge
 * already serving it (`reuse`), or declines to start and says why
 * (`refuse`).
 */
export function planPortConflict({ tty = false, identified = null, stranger = null, kind = 'edit' } = {}) {
  // What happens with no terminal — and what a DECLINED offer falls back to.
  const fallback = kind !== 'bridge' ? 'bump'    // an edit server announces itself
    : identified ? 'reuse'                       // ours, already answering: use it
    : 'refuse';                                  // a bridge off its port is a lie
  if (!tty) return fallback;                     // never kill anything unattended
  if (identified) return 'ask';                  // ours: offer a CLEAN shutdown
  if (stranger) return 'ask-stranger';           // somebody else's: offer, never assume
  return fallback;                               // nothing we can name
}

/**
 * The port is already bound. Work out who's there and either take it over or
 * step aside. `ask` is `(prompt) => Promise<string>`; its absence means no
 * TTY to ask on, and nothing is ever killed without one.
 *
 * Returns the port to bind, or **null meaning "do not listen at all"** — a
 * bridge whose port is spoken for, which cannot just move (see
 * planPortConflict). `kind: 'edit'` never returns null, so the two existing
 * callers are unaffected.
 */
/**
 * The sentence a caller prints for how a conflict ended, when it prints one
 * itself (`outcome` below) rather than taking this file's lines. Pure, so the
 * banner row and the standalone line are tested as words, not by binding ports.
 */
export function describePortOutcome({ ending, port, next = null, identified = null, stranger = null, kind = 'edit' }) {
  const holder = identified
    ? (identified.bridge ? identified.name : `another decklight editing "${identified.name}"`)
    : stranger ? `${stranger.command} (pid ${stranger.pid})` : null;
  if (ending === 'moved') {
    return `${port} ${holder ? (identified ? `has ${holder}` : `is held by ${holder}`) : 'was taken'} — this one is on ${next}`;
  }
  if (ending === 'reuse') return `${identified?.name ?? 'a decklight bridge'} is already on :${port} — using it`;
  // refuse: a bridge that may not move, on a port somebody else holds
  const sides = kind === 'bridge'
    ? '; free it, or move both sides (--port N and narration.liveUrl in the deck, or --tts-port N alone in write mode)'
    : '';
  return `port ${port} is held by ${holder ?? 'another program'} — not a decklight bridge${sides}`;
}

export async function resolvePortConflict(port, {
  host = '127.0.0.1', ask, log = () => {}, kind = 'edit', stranger = identifyStranger,
  identify = null,
  // How it ENDED, for a caller that says so in its own shape — a banner row
  // under `open` — instead of this file's lines: called with { ending:
  // 'moved' | 'reuse' | 'refuse', port, next, identified, stranger }. The
  // questions above it still print through `log`, since they are asked live.
  outcome = null,
} = {}) {
  // Ours, whichever kind: an edit server answers /deck/ping, a bridge answers
  // /ping. Asking only the first reported every bridge as a stranger.
  //
  // Injectable for the same reason `stranger` is: this REALLY CONNECTS to the
  // port, so a test naming a plausible number is at the mercy of whatever the
  // developer happens to be running. That is not hypothetical — the refusal
  // test named 8787, and passed everywhere except on a machine with a live
  // voice bridge on it, which is every machine this feature is for.
  const whoIsThere = identify ?? ((p, h) => (kind === 'bridge'
    ? identifyBridge(p, h)
    : identifyEditServer(p, h).then((e) => e ?? identifyBridge(p, h))));
  const identified = await whoIsThere(port, host);
  const other = identified ? null : stranger(port);
  const action = planPortConflict({ tty: Boolean(ask), identified, stranger: other, kind });

  // Somebody ELSE's process. decklight cannot ask it to stop the way it asks
  // its own — there is no endpoint to POST to — so the only lever is a signal,
  // and a signal is not something to send on decklight's own judgement: that
  // process may be a dev server with unsaved work in it. Named, offered, and
  // DEFAULTED TO THE HARMLESS ANSWER, so the destructive one is only ever
  // reached by typing it.
  let named = false;   // the occupant is worth naming once, not once per branch
  if (action === 'ask-stranger') {
    log(`  port ${port} is held by ${other.command} (pid ${other.pid}) — not a decklight server`);
    named = true;
    // The alternative to killing is NOT the same for both kinds, so it must not
    // be worded the same: an edit server moves, a bridge does not get to.
    const or = kind === 'bridge' ? '[c]arry on without this bridge? [k/C]' : 'use a [d]ifferent port? [k/D]';
    const answer = (await ask(`  [k]ill pid ${other.pid} and take the port, or ${or} `)).trim().toLowerCase();
    if (answer.startsWith('k')) {
      try {
        process.kill(other.pid, 'SIGTERM');
        for (let i = 0; i < 30 && (await isPortOpen(port, host)); i++) await new Promise((r) => setTimeout(r, 100));
        if (!(await isPortOpen(port, host))) { log(`  stopped pid ${other.pid}`); return port; }
        log('  it did not stop in time — using a different port instead');
      } catch (e) {
        log(`  could not stop pid ${other.pid} (${e.code ?? e.message}) — using a different port instead`);
      }
    }
  } else if (action === 'ask') {
    log(identified.bridge
      ? `  port ${port} is already in use — ${identified.name} is running there`
      : `  port ${port} is already in use — decklight is editing "${identified.name}" there`);
    const answer = (await ask('  [k]ill that session and take it over, or use a [d]ifferent port? [k/D] ')).trim().toLowerCase();
    if (answer.startsWith('k')) {
      log(`  stopping ${identified.bridge ? identified.name : `the session editing "${identified.name}"`}…`);
      // An edit server is asked to stop, because it has a final autocommit to
      // make and losing that would be losing work. A BRIDGE has no such
      // endpoint and nothing to lose — it is a stateless synthesiser — so it
      // gets a signal, using the pid the stranger lookup finds. Without a pid
      // (Windows, no lsof) there is nothing to do but move ports, which is
      // exactly what happens.
      if (!identified.bridge) {
        if (await shutdownEditServer(port, host)) return port;
      } else {
        const who = stranger(port);
        if (who) {
          try {
            process.kill(who.pid, 'SIGTERM');
            for (let i = 0; i < 30 && (await isPortOpen(port, host)); i++) await new Promise((r) => setTimeout(r, 100));
            if (!(await isPortOpen(port, host))) return port;
          } catch { /* fall through to the bump */ }
        }
      }
      log("  it didn't stop in time — using a different port instead");
    }
  }

  // Whatever was offered was declined, or there was nobody to ask. How that
  // ends is the caller's kind, not this function's mood.
  const ending = planPortConflict({ tty: false, identified, stranger: other, kind });

  // Ours, and already doing the job. A second bridge would bind a port the
  // deck never calls, so the useful move is to stand aside and say so: null
  // means "do not listen", and the one on `port` serves the deck as before.
  if (ending === 'reuse') {
    if (outcome) outcome({ ending, port, identified });
    else log(`  port ${port} already has ${identified.name} on it — using that one rather than starting a second`);
    return null;
  }

  // Somebody else's, and a bridge cannot work anywhere but here. Say who has
  // it and both ways out, then decline: `open` reports the bridge as gone and
  // the deck degrades honestly, which beats a live voice that fails silently.
  if (ending === 'refuse') {
    if (outcome) { outcome({ ending, port, stranger: other, named }); return null; }
    if (!named) {
      log(other
        ? `  port ${port} is held by ${other.command} (pid ${other.pid}) — not a decklight bridge`
        : `  port ${port} is already in use`);
    }
    log(`  the deck asks for this bridge on ${port} and nowhere else, so it will not start.`);
    log(`  free the port (kill ${other ? other.pid : 'the process holding it'}), or move BOTH sides:`);
    log(`  run with --port N and set narration.liveUrl in the deck to match — or, in write mode,`);
    log(`  --tts-port N alone: the deck reaches the bridge on the edit server's own origin (/tts).`);
    return null;
  }

  const next = await nextFreePort(port + 1, host);
  if (outcome) { outcome({ ending: 'moved', port, next, identified, stranger: other }); return next; }
  log(identified
    ? `  port ${port} is already in use — ${identified.bridge ? identified.name : `decklight is editing "${identified.name}"`} there; using a different port`
    : `  port ${port} is already in use; using a different port`);
  log(`  → using port ${next}`);
  return next;
}

// Fetch's bad-port list above the privileged range (WHATWG Fetch, "port
// blocking"). A browser refuses these before it sends a request, and so does
// Node's fetch ("bad port"). Some Windows hosts hand out ephemeral ports from
// 1024 (the default starts at 49152), so `listen(0)` can settle on one: a
// bridge or deck URL nothing can load, and a test that fails about one run in
// several hundred.
const REFUSED_BY_FETCH = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

/** A port `listen(0)` must not settle on: privileged, or one a browser refuses. */
export const unusableEphemeralPort = (port) => port < 1024 || REFUSED_BY_FETCH.has(port);

/**
 * `server.listen(port, host)`, then `onListening()` once it is bound. Asked
 * for port 0, it binds again until the OS picks a port a browser will load.
 * Any other port is taken as asked: that number was chosen by someone.
 */
export function listenLoadable(server, port, host, onListening) {
  const listening = () => {
    if (port === 0 && unusableEphemeralPort(server.address().port)) {
      server.close(() => server.listen(0, host));
      return;
    }
    server.off('listening', listening);
    onListening?.();
  };
  server.on('listening', listening);
  server.listen(port, host);
}

/** The same, as a promise of the bound port: for a server nothing else will ask about. */
export const listenLoadablePort = (server, host = '127.0.0.1') =>
  new Promise((done) => listenLoadable(server, 0, host, () => done(server.address().port)));
