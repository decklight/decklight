// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// What the four render harnesses each hand-rolled: launch a headless Chrome,
// dump the DOM, and pull the results out of it. Chrome discovery already lives
// in tools/chrome.mjs; this is the layer above it — the dump, and the
// DECKLIGHT-<NAME>-RESULTS marker every self-verifying harness page emits.

import { execFileSync } from 'node:child_process';
import { chromeBin, chromeArgs } from '../tools/chrome.mjs';

/**
 * Render a file:// URL headless and return the dumped DOM. Budgets, buffer
 * sizes and the file-access / autoplay flags differ per harness, so they are
 * options; `quietStderr` drops a headless Chrome's D-Bus/UPower noise on a
 * machine that has neither.
 */
/**
 * The wall clock every dump gets, unless a caller asks for a tighter one.
 *
 * `--virtual-time-budget` is not a timeout. It bounds Chrome's own clock, and a
 * page that leaves work pending never drains it — so the child sits there with
 * no output and no exit, forever. That is not hypothetical: it is #323, where
 * `narration-render` normally takes ~73s on a Windows runner and once ran past
 * the 180s `verify` kills at. Every other harness in that run was fine and the
 * log said only that this one had been killed, because a stuck child looks
 * exactly like a slow one from outside.
 *
 * Two minutes is ~100x the slowest legitimate dump here (they finish in under a
 * second; a cold Chrome on Windows takes a few) and far under any harness
 * budget, so this can only ever convert a HANG into a named failure. It cannot
 * make a passing run fail.
 */
export const WALL_CLOCK_MS = Number(process.env.DUMP_TIMEOUT_MS ?? 120_000);

/** True when `err` is a child this module killed for running too long. */
export const timedOut = (err) => !!err
  && (err.killed === true || err.signal === 'SIGKILL' || err.code === 'ETIMEDOUT');

export function dumpDom(url, {
  budget = 5000, fileAccess = false, maxBuffer = 32 * 1024 * 1024,
  quietStderr = false, extraFlags = [], who = 'render', timeout = WALL_CLOCK_MS,
} = {}) {
  return execFileSync(chromeBin(who), chromeArgs(
    ...(fileAccess ? ['--allow-file-access-from-files'] : []),
    ...extraFlags,
    `--virtual-time-budget=${budget}`,
    '--dump-dom', url,
  ), {
    encoding: 'utf8',
    maxBuffer,
    // `--virtual-time-budget` bounds Chrome's own clock, not the real one: a
    // page whose virtual time never drains hangs the dump forever, with no
    // output and no exit. So every dump now carries a wall clock (see
    // WALL_CLOCK_MS) and a caller may tighten it — the same belt-and-braces
    // tools/extension-check.mjs already wears, made the default because the
    // harness that did not have it is the one that hung (#323).
    //
    // The way to drain a virtual clock is to leave no fetch pending, and one
    // page in this project cannot: a deck served by `decklight <deck> --no-trust` opens
    // an EventSource on /deck/events for the phone remote (NO_TRUST#REMOTE),
    // which by design never ends. Dump such a deck from file:// — or from a
    // server that does not answer /deck/ping — and it settles in ~2s.
    ...(timeout ? { timeout, killSignal: 'SIGKILL' } : {}),
    ...(quietStderr ? { stdio: ['ignore', 'pipe', 'ignore'] } : {}),
  });
}

/** The words a page with no results marker is reported in. CI logs match on them. */
export const NO_MARKER = 'no results marker found in rendered DOM';

/**
 * Pull the `DECKLIGHT-<NAME>-RESULTS {json}` object a harness page emits.
 *
 * A page that never wrote its marker (it threw before reporting, or Chrome
 * died mid-render) is a FAILED RESULT, not the end of the process: it comes
 * back as `{ PASS: false, crashed: true, exception }`. A harness that loops
 * over modes reports that mode and goes on to the next (#1156); one that has
 * nothing to go on to calls `resultsOrExit`.
 */
export function resultsFrom(html, name, ctx = '') {
  const m = html.match(new RegExp(`DECKLIGHT-${name}-RESULTS (\\{[\\s\\S]*?\\})\\s*<`));
  if (!m) return { PASS: false, crashed: true, exception: `${NO_MARKER}${ctx ? ` (${ctx})` : ''}` };
  return JSON.parse(m[1]);
}

/**
 * `resultsFrom` for a harness with nothing left to run after a page that did
 * not report: print what it always printed and exit 1.
 */
export function resultsOrExit(html, name, ctx = '') {
  const r = resultsFrom(html, name, ctx);
  if (r.crashed) {
    console.error(`${name.toLowerCase()}-render: ${r.exception}`);
    process.exit(1);
  }
  return r;
}

/**
 * Render one mode and read its results, never throwing: a dump that ran out
 * of wall clock, or a Chrome that died, comes back as a failed result naming
 * what happened, so the modes after it still run.
 *
 * A dump the wall clock ended is flagged `hung`, a name no harness page
 * reports: `timedOut` was the first choice, and narration's `livetimeout`
 * mode reports a `timedOut` of its own, so a mode that passed was rerun and
 * called STUCK.
 */
export function modeResults(url, opts, name, ctx = '') {
  let html;
  try {
    html = dumpDom(url, opts);
  } catch (e) {
    const exception = timedOut(e)
      ? `timed out after ${Math.round((opts.timeout ?? WALL_CLOCK_MS) / 1000)}s`
      : `chrome failed: ${String(e?.message ?? e).split('\n')[0]}`;
    return { PASS: false, crashed: true, hung: timedOut(e), exception: `${exception}${ctx ? ` (${ctx})` : ''}` };
  }
  return resultsFrom(html, name, ctx);
}

/**
 * The whole shape of a PASS/FAIL page harness: render it, parse its results,
 * log them, and exit non-zero unless it reported PASS. (player and character
 * are exactly this; narration and render do their own per-result reporting.)
 */
export function runResultsPage(page, name, opts = {}) {
  const label = `${name.toLowerCase()}-render`;
  const results = resultsOrExit(dumpDom(`file://${page}`, { fileAccess: true, budget: 60000, who: label, ...opts }), name);
  console.log(`${label} results:`, JSON.stringify(results, null, 2));
  if (results.PASS !== true) { console.error(`${label}: FAILED`); process.exit(1); }
  console.log(`${label}: PASS`);
}
