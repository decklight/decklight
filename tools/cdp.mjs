// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// A minimal Chrome DevTools Protocol driver — the one thing `decklight video`
// needs that a one-shot `--screenshot` cannot do: hold ONE page open, move its
// clock by hand, and photograph it at each tick. The render harnesses use the
// same browser for many pages (`launchBrowser` + `newPage`), one per mode, so a
// run pays for one Chrome instead of one per mode (#1157).
//
// No dependency: Node ≥22 ships a global WebSocket client, and Chrome says
// where it listens on stderr (`--remote-debugging-port=0`). The page is still
// whatever URL the caller gives it — the video tool passes the deck served over
// http://127.0.0.1 under the `--no-trust` CSP (#229), so this adds no file://
// access: the debugging port is bound to loopback and lives only as long as the
// browser, which is killed in `close()`.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromeArgs } from './chrome.mjs';

const LISTENING = /DevTools listening on (ws:\/\/\S+)/;

/**
 * Start a headless Chrome with its debugging port open, and connect to it.
 * `args` are extra Chrome flags. Pages are opened with `newPage`; `close()`
 * ends the browser and removes its profile.
 * @returns {Promise<{ newPage, close, kill, alive, exited }>}
 */
export async function launchBrowser(bin, { signal, startupMs = 15000, args = [] } = {}) {
  if (typeof WebSocket === 'undefined') throw new Error('animated capture needs Node 22 or newer (no WebSocket client here)');
  signal?.throwIfAborted();
  const profile = mkdtempSync(join(tmpdir(), 'decklight-cdp-'));
  const child = spawn(bin, chromeArgs(
    '--remote-debugging-port=0', `--user-data-dir=${profile}`, ...args, 'about:blank',
  ), { stdio: ['ignore', 'ignore', 'pipe'] });
  child.on('error', () => {});   // an abort kills the child; the rejection below says why
  const exited = new Promise((ok) => child.once('close', ok));
  let stopBrowser = () => child.kill();
  const abort = () => stopBrowser();
  signal?.addEventListener('abort', abort, { once: true });
  // the profile goes only once Chrome has let go of it — it writes on the way out
  const cleanup = async () => {
    signal?.removeEventListener('abort', abort);
    if (child.exitCode === null && child.signalCode === null) child.kill();
    // `close` waits for every holder of Chrome's stderr, and on Windows a
    // helper process can outlive the browser holding it: the wait never ended,
    // and the open pipe kept a harness that had printed PASS running until
    // verify killed it (pin-render, 180s). So the wait is bounded: past it the
    // whole tree is ended and the pipe let go of, and the process can exit.
    if (!await Promise.race([exited.then(() => true), delay(3000, false, { ref: false })])) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
      child.stderr?.destroy();
      await Promise.race([exited, delay(2000, undefined, { ref: false })]);
      child.unref();
    }
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
    } catch (error) {
      // Windows can hold a profile lock briefly after the browser exits.
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'ENOTEMPTY'].includes(error.code)) throw error;
    }
  };

  let endpoint;
  try {
    endpoint = await new Promise((ok, no) => {
      let seen = '';
      const timer = setTimeout(() => no(new Error('Chrome did not open its debugging port')), startupMs);
      const readEndpoint = (d) => {
        seen += d;
        const m = LISTENING.exec(seen);
        if (m) {
          child.stderr.off('data', readEndpoint);
          child.stderr.resume();
          clearTimeout(timer);
          ok(m[1]);
        }
      };
      child.stderr.on('data', readEndpoint);
      child.on('exit', () => { clearTimeout(timer); no(new Error('Chrome exited before it was ready')); });
      child.once('error', (error) => { clearTimeout(timer); no(error); });
    });
  } catch (e) { await cleanup(); throw e; }

  const ws = new WebSocket(endpoint);
  try {
    await new Promise((ok, no) => {
      const fail = () => { clearTimeout(timer); no(new Error('could not reach Chrome\'s debugging port')); };
      const timer = setTimeout(fail, startupMs);
      ws.onopen = () => { clearTimeout(timer); ok(); };
      ws.onerror = fail;
      exited.then(fail);
    });
  } catch (e) { await cleanup(); throw e; }

  let id = 0;
  let open = true;
  const pending = new Map();
  const waiting = [];   // { method, sessionId, ok, no }
  const listeners = new Set();
  // Chrome gone mid-capture: every call still waiting on it fails, rather than
  // the render hanging on an answer that will never come
  ws.onclose = () => {
    open = false;
    const gone = new Error('Chrome closed its debugging connection');
    for (const p of pending.values()) p.no(gone);
    for (const x of waiting.splice(0)) x.no(gone);
    pending.clear();
  };
  ws.onmessage = ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p?.no(new Error(`${p.method}: ${msg.error.message}`)); else p?.ok(msg.result);
    } else {
      const i = waiting.findIndex((x) => x.method === msg.method && x.sessionId === msg.sessionId);
      if (i >= 0) waiting.splice(i, 1)[0].ok(msg.params);
      for (const listener of listeners) listener(msg);
    }
  };
  const call = (method, params = {}, sessionId) => new Promise((ok, no) => {
    if (!open) { no(new Error('Chrome closed its debugging connection')); return; }
    const n = ++id;
    pending.set(n, { ok, no, method });
    ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  stopBrowser = () => {
    if (ws.readyState !== WebSocket.OPEN) return child.kill();
    call('Browser.close').catch(() => {});
    const timer = setTimeout(() => child.kill(), 1000);
    exited.then(() => clearTimeout(timer));
  };

  /**
   * Open a page of `w`×`h` CSS pixels. With `isolated`, the page gets a browser
   * context of its own (its own storage, cookies and cache), which is what a
   * fresh Chrome per page used to give. Its `close()` closes the page (and
   * that context) and leaves the browser running.
   */
  async function newPage({ w, h, isolated = false, window } = {}) {
    signal?.throwIfAborted();
    const { browserContextId } = isolated ? await call('Target.createBrowserContext', { disposeOnDetach: true }) : {};
    // `window` sizes the target's window, as `--window-size` sized the one window
    // a `--dump-dom` Chrome had; without it Chrome picks, and versions differ
    const { targetId } = await call('Target.createTarget', {
      url: 'about:blank', ...(browserContextId ? { browserContextId } : {}), ...(window ?? {}),
    });
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => call(method, params, sessionId);
    const once = (method) => new Promise((ok, no) => waiting.push({ method, sessionId, ok, no }));
    await send('Page.enable');
    await send('Runtime.enable');
    if (w && h) await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });

    return {
      send,
      /** The page's next `method` event, its params. */
      once,
      on(method, callback) {
        const listener = (msg) => {
          if (msg.method === method && msg.sessionId === sessionId) callback(msg.params);
        };
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      /** Run an expression in the page; its (awaited) value comes back. */
      async evaluate(expression) {
        const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
        return r.result.value;
      },
      /** Load `url` and resolve once the page's load event has fired. */
      async navigate(url) {
        const loaded = once('Page.loadEventFired');
        loaded.catch(() => {});   // a failed navigate below is the error that gets reported
        const { errorText } = await send('Page.navigate', { url });
        if (errorText) throw new Error(`could not load ${url}: ${errorText}`);
        await loaded;
      },
      /** A PNG of the viewport, as a Buffer. */
      async screenshot(format = 'png') {
        const { data } = await send('Page.captureScreenshot', { format, optimizeForSpeed: true });
        return Buffer.from(data, 'base64');
      },
      /** Close this page (and its own context); the browser stays up. */
      async close() {
        // a page a hung script holds may never answer: give up after a while,
        // the context goes with the browser in the end anyway
        const gone = Promise.allSettled([
          call('Target.closeTarget', { targetId }),
          ...(browserContextId ? [call('Target.disposeBrowserContext', { browserContextId })] : []),
        ]);
        await Promise.race([gone, delay(5000, undefined, { ref: false })]);
      },
    };
  }

  return {
    newPage,
    /** False once the browser has gone, whoever ended it. */
    alive: () => open && child.exitCode === null && child.signalCode === null,
    exited,
    /** End the browser now, synchronously: for a process `exit` hook, where nothing can be awaited. */
    kill() { if (child.exitCode === null && child.signalCode === null) child.kill(); },
    async close() {
      if (ws.readyState === WebSocket.OPEN) {
        // Browser.close lets Chrome stop its renderer processes and release
        // the profile before Windows tries to remove it.
        call('Browser.close').catch(() => {});
        await Promise.race([exited, delay(1500, undefined, { ref: false })]);
      }
      try { ws.close(); } catch { /* already gone */ }
      await cleanup();
    },
  };
}

/**
 * Start a headless Chrome and open one page of `w`×`h` CSS pixels.
 * `args` are extra Chrome flags (`decklight check --watch` reads a file://
 * deck, so it needs `--allow-file-access-from-files`). Closing the page ends
 * the browser.
 * @returns {Promise<{ send, once, on, evaluate, navigate, screenshot, close }>}
 */
export async function openPage(bin, { w, h, signal, startupMs = 15000, args = [] } = {}) {
  const browser = await launchBrowser(bin, {
    signal, startupMs,
    args: ['--hide-scrollbars', '--autoplay-policy=no-user-gesture-required', `--window-size=${w},${h}`, ...args],
  });
  try {
    const page = await browser.newPage({ w, h });
    return { ...page, close: () => browser.close() };
  } catch (e) { await browser.close(); throw e; }
}
