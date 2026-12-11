// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { createRemoteRelay } from './remote.mjs';
import { basename } from 'node:path';
import { isOwnOrigin, lanAddress } from './serve.mjs';
import { SAFE_CONFIG, canPull, checkUpstream, resolveInterval, resolveUpstream, runGit, upstreamSuppressed } from './upstream.mjs';
import { formatLabel } from './audit.mjs';
import { formatManifest } from './deckfile.mjs';
import { formatSignature } from './sign.mjs';
import { oneline } from './git.mjs';
import { existsSync } from 'node:fs';
import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { whatWrote } from './edit.mjs';

export async function createPhoneAndUpstream(srv) {
  const { args, audit, broadcast, clients, deckPath, gitQueue, host, noTrust, noteWrite, session, token } = srv;
  // The controller answers on loopback in either mode, flag or no flag (a
  // deck on this machine gets its position readout); only the LAN listener,
  // and the QR that points a phone at it, are what --remote adds.
  const relay = createRemoteRelay({
    deckName: basename(deckPath),
    token,
    remoteUrl: () => `http://${lanAddress() ?? host}:${srv.actualPort}/deck/remote?t=${token}`,
    relayToDeck: (event, data) => broadcast(event, data),
    deckCount: () => clients.size,
    session,
  });

  // ── the upstream check (NO_TRUST#UPSTREAM) ───────────────────────────────
  // A deck opened without trust from a clone: has its author pushed since? Absent
  // unless the deck is a tracked file in a clone with an upstream — that is
  // the whole safety argument: a deck you were emailed is a single file and
  // never reaches any of it. Write mode has H for the deck's own history and
  // never resolves this; the routes are registered only when it applies.
  const suppressed = !noTrust ? 'write mode' : upstreamSuppressed({ args, env: process.env });
  const upstreamCtx = suppressed ? { state: 'disabled' } : await resolveUpstream(deckPath);
  const upstream = upstreamCtx.state === 'ok' ? upstreamCtx : null;
  // The PULL is a second, explicit opt-in. Server-side there is no way to tell
  // "the presenter clicked" from "a script in the deck called fetch()" — a
  // page's own script is indistinguishable from its user — so the capability
  // is "a deck served from a clone can update itself from that clone's
  // upstream", which is a thing someone should have typed rather than
  // something the cwd decided. And never with --remote: a phone must not move
  // somebody's repo.
  const pullArmed = Boolean(upstream) && args.includes('--upstream-pull') && !token;
  let upstreamStatus = upstream
    ? { state: 'unchecked', branch: upstream.branch, upstream: upstream.upstream, message: 'not checked yet' }
    : { state: upstreamCtx.state, message: suppressed || null };
  let checking = null;
  const intervalMs = resolveInterval(args);
  let lastReported = null;
  const pullOffer = () => (pullArmed
    ? { offered: true }
    : { offered: false, reason: !upstream ? upstreamCtx.state : token ? '--remote is on' : 'start with --upstream-pull' });
  async function refreshUpstream() {
    if (!upstream) return upstreamStatus;
    // Single-flight: a script in a loop must not spawn a hundred fetches.
    if (!checking) {
      checking = gitQueue.run(() => checkUpstream(upstream))
        .then((state) => { upstreamStatus = state; return state; })
        .finally(() => { checking = null; });
    }
    return checking;
  }
  /** The label, re-printed: what the audience gets from here on. */
  const printLabel = () => {
    for (const line of formatLabel(srv.audited.report)) console.log(line);
    if (srv.container) console.log(formatManifest(srv.container.manifest));
    console.log(formatSignature(srv.signature));
  };
  /**
   * Fast-forward, then re-read, re-audit and RE-PRINT. SPEC's condition on
   * live reload in no-trust mode is exactly this: never new bytes under the
   * old verdict. So the label the presenter can see always describes the
   * bytes being served, and the two move together.
   */
  async function doPull() {
    // Re-checked against a FRESH fetch rather than trusted from the cached
    // status: what was true ten minutes ago is not a licence to check out now.
    const fresh = await refreshUpstream();
    const allowed = canPull(fresh, { offered: pullArmed });
    if (!allowed.ok) return { ok: false, ...allowed, http: 409 };

    const pull = await gitQueue.run(async () => {
      const from = (await runGit(['rev-parse', '--short', 'HEAD'], { cwd: upstream.repoRoot })).stdout;
      console.log(`  upstream: PULL requested by the deck — fast-forward only, onto ${upstream.upstream}`);
      const merged = await runGit([...SAFE_CONFIG, '-c', `core.hooksPath=${upstream.repoRoot}/.git/decklight-no-hooks`,
        'merge', '--ff-only', '--no-verify', '@{upstream}'], { cwd: upstream.repoRoot, timeoutMs: 20000 });
      if (!merged.ok) {
        const why = oneline(merged.stderr || merged.err);
        console.log(`  upstream: the fast-forward was refused — ${why}`);
        return { ok: false, state: 'not-fast-forward', message: why };
      }
      const to = (await runGit(['rev-parse', '--short', 'HEAD'], { cwd: upstream.repoRoot })).stdout;
      return { ok: true, from, to };
    });
    if (!pull.ok) return pull;
    const { from, to } = pull;

    // An upstream commit must never blank somebody's talk.
    if (!existsSync(deckPath)) {
      console.log(`  upstream: fast-forwarded ${from} → ${to}, but the deck is gone from that commit`);
      console.log('  still serving the bytes the label above describes');
      return { ok: false, state: 'deck-gone', to, message: 'the deck is not in that commit — still serving the old bytes' };
    }

    const wasStrict = srv.audited.strict;
    const hadFindings = srv.audited.report.counts.unaccounted > 0 || srv.audited.report.counts.handlers > 0;
    if (!audit()) {
      console.log(`  upstream: fast-forwarded ${from} → ${to} — the deck itself is unchanged`);
      await refreshUpstream();
      return { ok: true, state: 'pulled', from, to, deck: 'unchanged', reload: false, message: `fast-forwarded to ${to} — the deck is unchanged` };
    }
    const findings = { unaccounted: srv.audited.report.counts.unaccounted, handlers: srv.audited.report.counts.handlers };
    const degraded = (findings.unaccounted > 0 || findings.handlers > 0) && !hadFindings;

    console.log(`  upstream: fast-forwarded ${from} → ${to}`);
    console.log('  the deck file changed — re-read and re-audited; the label below replaces the one above');
    noteWrite(whatWrote('/deck/upstream/pull'));
    printLabel();
    if (srv.audited.strict) {
      console.log(wasStrict && !(findings.unaccounted > 0 || findings.handlers > 0)
        ? '  still serving strict — a pull cannot turn it off'
        : '  serving strict — what could not be accounted for is stripped');
    }
    console.log('  the label above describes what the audience gets when the deck is reloaded');
    await refreshUpstream();
    return {
      ok: true, state: 'pulled', from, to, deck: 'changed',
      strict: srv.audited.strict, degraded, findings,
      // A degraded deck does NOT reload itself: the swap executes nothing (the
      // browser is still showing the old DOM), so the reload can wait for a
      // second confirmation that names what was found.
      reload: !degraded,
      message: degraded
        ? `the updated deck runs ${findings.unaccounted} unaccounted script block(s) and `
          + `${findings.handlers} inline handler(s) — they are stripped. Reload to show it`
        : `fast-forwarded to ${to}`,
    };
  }
  return {
    relay,
    suppressed,
    upstream,
    pullArmed,
    get upstreamStatus() { return upstreamStatus; },
    intervalMs,
    get lastReported() { return lastReported; }, set lastReported(v) { lastReported = v; },
    pullOffer,
    refreshUpstream,
    printLabel,
    doPull,
  };
}

export function registerUpstreamRoutes(srv) {
  const { doPull, pullArmed, pullOffer, refreshUpstream, routes, upstream } = srv;
  // The upstream routes are REGISTERED ONLY when the deck is a tracked file in
  // a clone whose branch tracks something (NO_TRUST#UPSTREAM): on a deck you
  // were emailed they are not refused, they do not exist. The gate holds their POSTs
  // to this server's own page (an `Origin` that is this server, plus the
  // session), and the check is repeated here, beside what it protects:
  // presenter chrome must not be able to fast-forward the presenter's
  // repository.
  if (upstream) {
    routes.set(routeKey(EDIT_ROUTES.getUpstream), ({ json }) => json(200, { ok: true, ...srv.upstreamStatus, pull: pullOffer() }));
    routes.set(routeKey(EDIT_ROUTES.postUpstreamCheck), ({ req, res, json }) => {
      if (!isOwnOrigin(req, srv.actualPort)) { res.writeHead(403); res.end('forbidden'); return; }
      return refreshUpstream().then(() => json(200, { ok: true, ...srv.upstreamStatus, pull: pullOffer() }));
    });
  }
  if (pullArmed) {
    routes.set(routeKey(EDIT_ROUTES.postUpstreamPull), ({ req, res, json }) => {
      if (!isOwnOrigin(req, srv.actualPort)) { res.writeHead(403); res.end('forbidden'); return; }
      // The body is never read. No field of the request reaches git or the
      // filesystem; the repository, the branch and `@{upstream}` are all
      // constants resolved before the server existed.
      return doPull().then((out) => json(out.ok ? 200 : (out.http ?? 409), out));
    });
  }
}

export function watchUpstream(srv) {
  const { intervalMs, refreshUpstream, upstream } = srv;
  // The upstream, said once at startup and then only when it CHANGES. `up to
  // date` every ten minutes for an hour is noise that trains people to stop
  // reading the terminal — which is where the ingredients label lives. Kicked
  // AFTER the last startup line and never awaited: nothing about it can delay
  // the server coming up or hang a talk on a remote that is down.
  if (upstream) {
    const tick = () => refreshUpstream().then((st) => {
      if (st.state !== srv.lastReported) {
        srv.lastReported = st.state;
        console.log(`  upstream: ${st.message}`);
      }
    }).catch(() => {});
    tick();
    // unref'd so a Ctrl-C exits now rather than after an in-flight fetch.
    // `--upstream-every 0` keeps the manual check and drops only the timer.
    if (intervalMs > 0) setInterval(tick, intervalMs).unref();
  }
}
