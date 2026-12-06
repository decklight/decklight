// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * Outliving your parent is the one way a decklight server leaks.
 *
 * `open` runs the deck server and the bridges as child processes and reaps
 * them on its way out — but only for the signals it can catch. SIGKILL it (a
 * test harness, the OOM killer, an impatient `kill -9`) and `open` vanishes
 * with no chance to pass the signal on: the servers are reparented to init and
 * go on holding their ports, and the next `decklight <deck>` finds a port
 * taken by something nobody remembers starting.
 *
 * The fix is a channel the OS closes for us. `open` opens a pipe to each
 * child's stdin and never writes a byte to it; the child reads it and exits at
 * EOF. However `open` dies, the write end dies with it and every child hears
 * about it at once — no polling, no pid to watch, no signal to catch, and
 * nothing for a dying parent to remember to do.
 *
 * Opt-in, because stdin means something else to a server you started
 * yourself: `node cli/edit.mjs deck.html < /dev/null` would EOF immediately,
 * and a terminal never EOFs at all. `open` sets LEASH in the child's
 * environment; only then does anything here read stdin.
 */

/** Set to '1' by a supervising parent in the child's environment. */
export const LEASH = 'DECKLIGHT_PARENT_PIPE';

/** Is this process on a parent's leash? */
export const onLeash = (env = process.env) => env[LEASH] === '1';

/** The environment a supervising parent hands a child. */
export const leashEnv = (env = process.env) => ({ ...env, [LEASH]: '1' });

/**
 * The environment for a process that is NOT on `open`'s leash: a tool the
 * edit server runs. (An agent it starts gets less still: `agentEnv` in
 * cli/agents.mjs, an allowlist, which leaves the leash behind too.) Without this they inherit the
 * server's own, and every `decklight` command an agent runs arms a leash on
 * its shell's stdin, which is at EOF at once: `decklight pdf` exits 0 while
 * Chrome is still launching, and DECKLIGHT_BANNER has hidden even the version
 * line, so nothing at all is printed (#901). The leash never tracked the
 * server from there anyway: that stdin is the agent's, not `open`'s pipe.
 */
export function unleashedEnv(env = process.env) {
  const { [LEASH]: _leash, DECKLIGHT_BANNER: _banner, ...rest } = env;
  return rest;
}

/**
 * Exit when the supervising parent goes away. A no-op when unsupervised, so
 * the dispatcher can call it unconditionally. Returns whether it armed.
 *
 * stdin is resumed (nothing else is reading it, so without a consumer the
 * `end` never arrives) and then unref'd, so holding the leash cannot by itself
 * keep a command alive that would otherwise have finished.
 */
export function exitWhenOrphaned({
  env = process.env,
  stdin = process.stdin,
  exit = (code) => process.exit(code),
} = {}) {
  if (!onLeash(env)) return false;
  // An orphan is not a failure — the parent asked for this by dying.
  const done = () => exit(0);
  stdin.on('end', done);
  stdin.on('close', done);
  stdin.on('error', done); // a broken pipe says the same thing as EOF
  stdin.resume();
  stdin.unref?.();
  return true;
}
