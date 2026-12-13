// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// What the four render harnesses each hand-rolled: launch a headless Chrome,
// dump the DOM, and pull the results out of it. Chrome discovery already lives
// in tools/chrome.mjs; this is the layer above it — the dump, and the
// DECKLIGHT-<NAME>-RESULTS marker every self-verifying harness page emits.

import { execFileSync } from 'node:child_process';
import { chromeBin, chromeArgs } from '../tools/chrome.mjs';
import { launchBrowser } from '../tools/cdp.mjs';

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
 * Render a page in a browser this process keeps, and return its DOM (#1157).
 *
 * The same options and the same failures as `dumpDom`, without a Chrome per
 * call. `--dump-dom` started a browser for every page, and on a harness of 180
 * modes the browser was most of the bill — and when harnesses run side by side
 * it is the part that does not share: starting browsers is what a busy machine
 * runs out of. Here a browser starts once per process (once per set of flags),
 * and each call gets a page in a BROWSER CONTEXT OF ITS OWN: its own storage,
 * so one mode's `localStorage` never reaches the next, which is the isolation a
 * process per page gave and the runtime needs, having no teardown.
 *
 * The page runs on the virtual clock `--virtual-time-budget` gave it: paused
 * while it loads, then let run until `budget` virtual milliseconds have passed
 * with no fetch pending, then the DOM is read.
 *
 * Every call keeps a wall clock (WALL_CLOCK_MS, or `timeout`): a page whose
 * virtual time never drains is closed alone and the call throws an error
 * `timedOut()` recognises, as `dumpDom`'s killed child did (#323); the browser
 * carries on. A browser that dies is started again, once; the call that saw it
 * die throws.
 *
 * A harness need not close anything: once no page has been in flight for
 * IDLE_MS the browsers close themselves, so a harness that ends simply exits
 * (an open browser connection would hold its process up forever), and one that
 * calls process.exit has its browsers killed on the way out.
 */
export async function dumpPage(url, {
  budget = 5000, fileAccess = false, extraFlags = [], who = 'render', timeout = WALL_CLOCK_MS,
} = {}) {
  inFlight++;
  clearTimeout(idle);
  try {
    return await renderIn(url, { budget, fileAccess, extraFlags, who, timeout });
  } finally {
    // a caller that renders its next page straight after this one (the usual
    // loop) is back in before the timer can run
    if (--inFlight === 0) idle = setTimeout(() => { closeBrowsers(); }, IDLE_MS).unref();
  }
}

const IDLE_MS = 1000;
let inFlight = 0;
let idle;

// `--window-size` sized the one window a `--dump-dom` Chrome had; in a shared
// browser it is the page's viewport instead, and stays out of the browser's key
const WINDOW = /^--window-size=(\d+),(\d+)$/;

// A frame of another origin (a sandboxed plugin's srcdoc is opaque) gets a
// renderer of its own under site isolation, and the page's virtual clock does
// not run it: the frame never starts, and plugin-render's frame never reports.
// `--dump-dom` ran the whole page, frames and all, on one clock; so does this.
// The sandbox is still the sandbox — an opaque origin stays opaque.
const ONE_PROCESS = ['--disable-features=IsolateOrigins,site-per-process', '--disable-site-isolation-trials'];

// Chrome 159 gives a window opened over CDP an infobar that `--dump-dom`'s
// window never had: 56px off the page's height (493 → 437 on Linux), which
// failed CI's `display` and `historydetails` modes and passed on 149/150.
const NO_INFOBAR = ['--disable-infobars'];

// The window a `--dump-dom` Chrome opens, 780×580 outside, which every harness
// page was written against (758×482 of it is page on Windows, 780×493 on
// Linux). A target made over CDP gets whatever window that Chrome version
// defaults to, so the size is given, not left to it (#1157).
const DUMP_WINDOW = { width: 780, height: 580 };

async function renderIn(url, { budget, fileAccess, extraFlags, who, timeout }) {
  const size = extraFlags.map((flag) => flag.match(WINDOW)).find(Boolean);
  const flags = extraFlags.filter((flag) => !WINDOW.test(flag));
  const browser = await browserFor(who, [...ONE_PROCESS, ...NO_INFOBAR, ...(fileAccess ? ['--allow-file-access-from-files'] : []), ...flags]);
  let page = null;
  let clock;
  const work = (async () => {
    page = await browser.newPage({
      isolated: true,
      ...(size ? { w: Number(size[1]), h: Number(size[2]) } : { window: DUMP_WINDOW }),
    });
    await page.send('Emulation.setVirtualTimePolicy', { policy: 'pause' });
    const drained = page.once('Emulation.virtualTimeBudgetExpired');
    // a page that never loads leaves this pending until its browser closes
    drained.catch(() => {});
    const { errorText } = await page.send('Page.navigate', { url });
    if (errorText) throw new Error(`could not load ${url}: ${errorText}`);
    await page.send('Emulation.setVirtualTimePolicy', { policy: 'pauseIfNetworkFetchesPending', budget });
    await drained;
    return page.evaluate('document.documentElement.outerHTML');
  })();
  const outcome = await Promise.race([
    work.then((html) => ({ html }), (error) => ({ error })),
    new Promise((ok) => { clock = setTimeout(() => ok({ late: true }), timeout); }),
  ]);
  clearTimeout(clock);
  work.catch(() => {});
  await page?.close().catch(() => {});
  if (outcome.late) {
    throw Object.assign(new Error(`${who}: no answer within ${Math.round(timeout / 1000)}s from ${url}`), { killed: true });
  }
  if (outcome.error) throw outcome.error;
  return outcome.html;
}

const browsers = new Map();   // flags → { browser, restarts }

async function browserFor(who, args) {
  const key = args.join(' ');
  const entry = browsers.get(key) ?? { browser: null, restarts: 0, starting: null };
  browsers.set(key, entry);
  if (entry.browser?.alive()) return entry.browser;
  // two calls at once wait for the same start
  if (entry.starting) return entry.starting;
  if (entry.browser) {
    if (entry.restarts >= 1) throw new Error('the browser died twice');
    entry.restarts++;
    await entry.browser.close().catch(() => {});
    console.log(`     ${who}: the browser died — starting it again (once)`);
  }
  entry.starting = launchBrowser(chromeBin(who), { args });
  try { entry.browser = await entry.starting; } finally { entry.starting = null; }
  return entry.browser;
}

/** Close every browser this process started. A harness awaits it before it exits. */
export async function closeBrowsers() {
  const all = [...browsers.values()];
  browsers.clear();
  await Promise.all(all.map((e) => e.browser?.close().catch(() => {})));
}

// A harness that calls process.exit without closeBrowsers must not leave its
// browsers running: on Windows a child outlives its parent.
process.on('exit', () => { for (const e of browsers.values()) e.browser?.kill(); });

/**
 * Render one mode and read its results, never throwing: a page that ran out
 * of wall clock, or a Chrome that died, comes back as a failed result naming
 * what happened, so the modes after it still run.
 *
 * A page the wall clock ended is flagged `hung`, a name no harness page
 * reports: `timedOut` was the first choice, and narration's `livetimeout`
 * mode reports a `timedOut` of its own, so a mode that passed was rerun and
 * called STUCK.
 */
export async function modeResults(url, opts, name, ctx = '') {
  let html;
  try {
    html = await dumpPage(url, opts);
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
export async function runResultsPage(page, name, opts = {}) {
  const label = `${name.toLowerCase()}-render`;
  const results = resultsOrExit(await dumpPage(`file://${page}`, { fileAccess: true, budget: 60000, who: label, ...opts }), name);
  console.log(`${label} results:`, JSON.stringify(results, null, 2));
  if (results.PASS !== true) { console.error(`${label}: FAILED`); process.exit(1); }
  console.log(`${label}: PASS`);
}
