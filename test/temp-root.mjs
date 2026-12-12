// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// One temp directory per run, removed when the run ends.
//
// A run of the suite used to leave a dozen or more directories in the system
// temp folder: tests that mkdtemp and never remove, CLI commands that stage a
// deck there, and Chrome's own scoped_dir profiles — about 540 after a few
// weeks on one machine. Chasing each one is a game nobody wins, so the entry
// points (test/run.mjs, verify.mjs, edit-e2e.mjs, cross-engine.mjs, soak.mjs)
// import this module FIRST. It points TEMP, TMP and TMPDIR at a fresh
// directory before anything else asks for os.tmpdir(), so the run itself and
// every process it starts (node --test workers, the CLI, Chrome, ffmpeg) put
// their scratch there, and on exit the whole directory goes.
//
// Nested entry points (verify runs the render scripts, which import this too)
// share the outermost run's directory: only the process that made it removes
// it. A run killed too hard for its exit handler (SIGKILL, a closed terminal
// on Windows) leaves its directory behind with its pid in the name, and the
// next run sweeps it once that pid is gone.

import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MARK = 'DECKLIGHT_TEST_TEMP';
const PREFIX = 'decklight-run-';

let kept = false;

/** Leave the run's directory in place, e.g. so a failed run can be looked at. */
export function keepTempRoot() { kept = true; }

function remove(dir) {
  // Windows keeps a file locked for a moment after the process holding it
  // exits (Chrome, a node --test worker): retry instead of leaking it.
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* best effort */ }
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function sweep(base) {
  let names = [];
  try { names = readdirSync(base); } catch { return; }
  for (const name of names) {
    const m = name.startsWith(PREFIX) && /^(\d+)-/.exec(name.slice(PREFIX.length));
    if (m && Number(m[1]) !== process.pid && !alive(Number(m[1]))) remove(join(base, name));
  }
}

/** The run's temp directory. */
export const tempRoot = process.env[MARK] || (() => {
  const base = tmpdir();
  sweep(base);
  const dir = mkdtempSync(join(base, `${PREFIX}${process.pid}-`));
  for (const k of ['TEMP', 'TMP', 'TMPDIR', MARK]) process.env[k] = dir;
  const done = () => {
    if (kept) console.log(`\n  kept the run's temp directory: ${dir}`);
    else remove(dir);
  };
  process.on('exit', done);
  // An exit handler does not run on a signal's default action: turn Ctrl-C
  // (and a CI cancel's SIGTERM) into an ordinary exit with the usual status.
  for (const [sig, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
    process.once(sig, () => process.exit(code));
  }
  return dir;
})();
