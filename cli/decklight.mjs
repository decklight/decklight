#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * decklight — the Decklight command line.
 *
 * This file is the boundary and nothing else: it prints the banner, reads the
 * command name, and hands the rest of argv to the command's main. The roster
 * of commands — which module, which export, and the help text — lives in
 * cli/commands.mjs, so adding a command is one row and one paragraph there.
 * Every command module is also runnable directly (`node cli/bundle.mjs …`).
 */

import { readFileSync, existsSync } from 'node:fs';
import { versionLine, parseDescribe } from './util.mjs';
import { GLOBAL_HELP, resolveCommand, routeForPath, shortHelp, suggestCommand } from './commands.mjs';


function globalHelp(exitCode = 0) {
  process.stdout.write(GLOBAL_HELP);
  process.exit(exitCode);
}

const argv = process.argv.slice(2);
let cmd = argv[0];
let rest = argv.slice(1);

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
);
// which BUILD of that version — commits past the release tag and the sha.
// TWO sources, strictly ordered: a git CHECKOUT answers live (one ~10ms
// describe, dev machines only), because the stamped dist/build-info.json
// describes the tree at BUILD time and dist/ survives `git checkout` — a
// stale stamp once named the feature-branch build while main was the thing
// actually running, which is the exact misdirection this banner exists to
// prevent. A tarball ships no .git, pays nothing, and reads the stamp its
// build froze beside the code — there the two cannot diverge.
let buildInfo = null;
if (existsSync(new URL('../.git', import.meta.url))) {
  try {
    const { execFileSync } = await import('node:child_process');
    buildInfo = parseDescribe(execFileSync('git', ['describe', '--tags', '--match', 'v*', '--long', '--dirty=.dirty'],
      { cwd: new URL('..', import.meta.url), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch { buildInfo = null; }   // a tagless clone: plain is the whole truth
} else {
  try { buildInfo = JSON.parse(readFileSync(new URL('../dist/build-info.json', import.meta.url), 'utf8')); }
  catch { buildInfo = null; }
}
const banner = versionLine(version, buildInfo);

if (cmd === '--help' || cmd === '-h') globalHelp();
// Bare `decklight`, on a terminal, reads the room: no deck here offers to
// start one, one deck offers to open it, several offer a choice (cli/start.mjs).
// Off a terminal — a script, a pipe, a test — it prints the short help and
// exits 0, the way `git` does.
if (!cmd) {
  if (process.stdin.isTTY && process.stdout.isTTY) {
    cmd = 'start';
  } else {
    process.stdout.write(shortHelp());
    process.exit(0);
  }
}
// A newer decklight than the one npx pinned (#314). Read from a cache the last
// run left behind — never a fetch on this path — and written to stderr like the
// banner below, for the same reason: piped output stays clean.
const { updateNotice, refreshInBackground } = await import('./update-check.mjs');
const notice = updateNotice(version);
refreshInBackground();

if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
  process.stdout.write(`${banner}\n`);
  if (notice) process.stderr.write(`${notice}\n`);
  process.exit(0);
}
if (cmd === 'help') {
  if (!rest[0]) globalHelp();
  cmd = rest[0];
  rest = ['--help'];
}

// every real command announces the version it runs as — on stderr, so piped
// output (export, bundle) stays clean.
//
// EXCEPT in write mode, which spawns this same CLI two or three times: the
// parent has already said which version everything runs as, and repeating it
// once per child was the first third of author's startup wall.
function announceVersion() {
  process.off('exit', announceVersion);
  if (process.env.DECKLIGHT_BANNER) return;
  process.stderr.write(`${banner}\n`);
  if (notice) process.stderr.write(`${notice}\n`);
}
// A video export opens with its destination, including when both streams
// share a terminal. Print the usual version immediately after that line.
const videoRender = cmd === 'video' && !rest.some((arg) => arg === '--help' || arg === '-h');
if (videoRender) process.once('exit', announceVersion);  // a refusal still reports the build
else announceVersion();

// When a parent supervises us (the edit server runs the deck server and the bridges), go when it
// goes — a SIGKILLed parent never gets to reap its children. No-op otherwise.
const { exitWhenOrphaned } = await import('./supervise.mjs');
exitWhenOrphaned();

// The first-party marketplace is REGISTERED on first run, never fetched
// (SPEC MARKETPLACE_REGISTRY): this writes two files under ~/.decklight/ and
// touches nothing else — offline first run is silent and instant. A config
// home that cannot be written must never cost a command.
try {
  const { ensureFirstPartyRegistered } = await import('./marketplace.mjs');
  ensureFirstPartyRegistered();
} catch { /* registration is a courtesy, not a dependency */ }

// ONE ERROR BOUNDARY FOR EVERY COMMAND. A command refuses by throwing a
// CommandError (cli/util.mjs) and it is printed here, once, in the shape
// commands have always printed: `decklight <cmd>: <message>`. Anything else
// reaching this point is a bug rather than a refusal, and prints as a message
// with the stack behind DECKLIGHT_DEBUG — never as the raw Node stack a user
// used to get (`decklight import` did exactly that on any install path with a
// space in it, #275).
// The file is the command: `decklight talk.html` opens it in write mode,
// `decklight talk.pptx` imports it, `decklight talk.decklight` presents it.
let command = resolveCommand(cmd);
if (!command && cmd.startsWith('-')) {
  // `decklight --no-trust talk.html`, `decklight --port 0 talk.html`: the deck
  // is the command wherever it sits on the line, and the flags go with it
  const deck = argv.find((a) => !a.startsWith('-') && routeForPath(a));
  if (deck) { rest = argv; cmd = routeForPath(deck); command = resolveCommand(cmd); }
}
if (!command) {
  const verb = cmd === 'start' ? 'start' : routeForPath(cmd);
  if (verb) {
    if (cmd !== 'start') rest = [cmd, ...rest];
    cmd = verb;
    command = cmd === 'start' ? { module: './start.mjs', main: 'startMain' } : resolveCommand(cmd);
  }
}
if (!command) {
  const meant = suggestCommand(cmd);
  process.stderr.write(`decklight: unknown command "${cmd}"\n`);
  // `open` is not a word to type: the deck is the command
  if (meant === 'open') {
    const deck = rest.find((a) => !a.startsWith('-')) ?? '<deck.html>';
    process.stderr.write(`  did you mean:  decklight ${[deck, ...rest.filter((a) => a !== deck)].join(' ')}\n`);
  }
  else if (meant === 'library') {
    // the seven commands `library` replaced, said the new way
    const { libraryForm } = await import('./library.mjs');
    process.stderr.write(`  did you mean:  decklight ${libraryForm(cmd, rest).join(' ')}\n`);
  }
  // `record` was the microphone half of what `narrate` does now
  else if (meant === 'narrate' && cmd === 'record') process.stderr.write(`  did you mean:  decklight ${['narrate', ...rest, '--mic'].join(' ')}\n`);
  else if (meant) process.stderr.write(`  did you mean:  decklight ${[meant, ...rest].join(' ')}\n`);
  process.stderr.write('\n');
  process.stdout.write(shortHelp());
  process.exit(1);
}
try {
  if (command.spawn) {
    const { spawnSync } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const script = fileURLToPath(new URL(command.spawn, import.meta.url));
    const r = spawnSync(process.execPath, [script, ...rest], { stdio: 'inherit' });
    process.exitCode = r.status ?? 1;
  } else {
    const mod = await import(new URL(command.module, import.meta.url));
    const renderOption = rest.indexOf('--render');
    const display = cmd === 'video' && renderOption >= 0 && rest[renderOption + 1] === 'live';
    const awake = ['video', 'pdf', 'pptx', 'bundle'].includes(cmd)
      && !rest.some((arg) => arg === '--help' || arg === '-h')
      ? await (await import('./keep-awake.mjs')).keepAwake({ display }) : null;
    let code;
    try {
      const args = command.args ? command.args(rest, cmd) : [rest];
      if (videoRender) args.push({ onStart: announceVersion });
      code = await mod[command.main](...args);
    } finally {
      await awake?.release();
    }
    // A main that returns a number is naming its exit code; one that returns
    // nothing exits 0 unless it threw. Both conventions exist today, and this
    // is the one place that has to know.
    if (typeof code === 'number') process.exitCode = code;
  }
} catch (e) {
  const { reportFailure } = await import('./util.mjs');
  reportFailure(e, cmd);
  process.exitCode = 1;
}
