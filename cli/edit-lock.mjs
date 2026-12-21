// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { dirname } from 'node:path';
import { applyPlans, planFolder, planMoves } from '../tools/voice-renumber.mjs';
import { writeFileAtomic } from '../tools/atomic-write.mjs';
import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { oneline } from './git.mjs';
import { slideDiff } from './commit-split.mjs';
import { countSlides, withBaseHref } from './restore.mjs';
import { gitAsync } from './git.mjs';
import { linkRuntime } from './runtime-link.mjs';
import { linkReferences } from './deck-refs.mjs';

export function createLockAndUndo(srv) {
  const { broadcast, deckPath, followOutside, history, readDeck, snapshotFiles, stopServer, writeDeck } = srv;
  // ── the lock (PRESENTING) ─────────────────────────────────────────────────
  // Editing is on from the moment write mode answers; the lock is the one
  // switch that turns changes off, to avoid making one by mistake, and back
  // on. It lives here, not in a page, so every tab and the agent see the
  // same state: locked, every POST to /deck/edit/* but this one answers 423,
  // the ping says so, and the channel tells every open page. No-trust mode
  // has no lock to turn: the write family refuses there anyway.
  let locked = false;
  function lockRoute({ body, json }) {
    const { locked: want } = JSON.parse(body || '{}');
    if (typeof want !== 'boolean') return json(400, { ok: false, error: 'locked is true or false' });
    if (want !== locked) {
      locked = want;
      console.log(locked ? '  deck locked — nothing is written until it is unlocked' : '  deck unlocked');
      broadcast('lock', { locked });
    }
    return json(200, { ok: true, locked });
  }
  function shutdownRoute({ res }) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    // same shutdown a Ctrl-C takes — final autocommit, then actually exit —
    // once the response has cleared the socket, so the asker sees it land
    res.once('finish', stopServer);
    return;
  }

  /** One step back or forward: what to answer, as `[status, body]`. */
  function step(dir) {
    const json = (status, body) => [status, body];
    const cur = readDeck();
    followOutside(cur);
    if (srv.knownDeck !== cur || !history.matches(dir, cur)) {
      return json(409, { ok: false, error: 'the deck changed on disk; wait for it to reload and try again', ...history.counts() });
    }
    // what this step takes back, read before it moves: the page says it and goes there
    const said = history.next(dir);
    // an entry that wrote files beside the deck is answered by those files as they are now
    // …and one that renumbered voice folders (#916) by its steps, planned
    // against the folders as they are now: a take recorded since is carried
    // along, not written over, and redo gets the steps that undo this
    const deckDir = dirname(deckPath);
    let plans = null;
    const content = history[dir]((e) => {
      if (typeof e === 'string') return cur;
      plans = e.voices ? e.voices.map((step) => planFolder(deckDir, step)) : null;
      return {
        deck: cur,
        files: snapshotFiles(Object.keys(e.files ?? {})),
        ...(plans ? { voices: plans.map((p) => p.inverse) } : {}),
      };
    }, (content) => {
      if (readDeck() !== cur) {
        throw Object.assign(new Error('the deck changed on disk; wait for it to reload and try again'), { status: 409 });
      }
      if (typeof content !== 'string') {
        for (const [p, text] of Object.entries(content.files ?? {})) writeFileAtomic(p, text);
        if (plans) {
          // a file in the way is set aside in the folder's .trash/, never written over
          try {
            const { moved, setAside } = applyPlans(deckDir, plans.filter(planMoves), { aside: true });
            if (moved) console.log(`  ${dir}: ${moved} recording file${moved === 1 ? '' : 's'} moved with the slides`);
            for (const p of setAside) console.log(`  ${dir}: ${p} was in the way, set aside rather than overwritten`);
          } catch (e) { console.log(`  ${dir}: the voice folders could not follow — ${oneline(e)}; they are as they were`); }
        }
      }
      writeDeck(typeof content === 'string' ? content : content.deck);
    });
    if (content === null) return json(409, { ok: false, error: 'nothing to ' + dir, ...history.counts() });
    console.log(`  ${dir} → ${JSON.stringify(history.counts())}${said?.what ? ` — ${said.what}${said.slide ? ` on slide ${said.slide}` : ''}` : ''}`);
    return json(200, { ok: true, ...history.counts(), ...(said ? { what: said.what, slide: said.slide } : {}) });
  }
  function undoRedoRoute({ url, json }) {
    return json(...step(url.pathname.endsWith('undo') ? 'undo' : 'redo'));
  }

  // ── the steps, seen and gone to (SPEC HISTORY_STEPS) ─────────────────────
  // The History panel lists what the undo chord walks blind: every step, the
  // deck as each left it, and one request that goes to any of them. Going to a
  // step is the chord pressed as many times as it is far, each press the same
  // step the chord makes, so the files and recordings a step moved follow it.
  /** A step's name as a request says it: its number, or `base` for the deck before them all. */
  const stepId = (raw) => (raw === 'base' ? 'base' : /^\d+$/.test(String(raw ?? '')) ? Number(raw) : null);
  const NO_STEP = 'no such step: it was dropped, or the server restarted';

  async function stepsRoute({ json }) {
    // which steps a commit holds is as of the last look at git: look now, so
    // the list opened right after a commit says so. `dirty` is that look's
    // answer, null when there is no git to ask: a server that started on
    // uncommitted work has no steps for it, and the panel still has to say so.
    let dirty = null;
    if (srv.gitOn) { try { dirty = !!(await srv.measureDirty()).dirty; } catch { /* git could not say: the marks are as they were */ } }
    const cur = readDeck();
    // each step with the slides the deck had after it, as a version's row has
    const steps = history.steps().map((st) => ({ ...st, slides: countSlides(history.stepAt(st.id, cur)?.after) }));
    return json(200, {
      ok: true, steps, base: steps.length > 0, baseCommitted: history.baseCommitted(), baseSlides: countSlides(history.stepAt('base', cur).after),
      dirty, ...history.counts(),
    });
  }

  /** The deck as one step left it, served the way an old version is (cli/edit-git.mjs `deckAtRoute`). */
  function stepAtRoute({ res, url, json, CORS }) {
    const at = history.stepAt(stepId(url.searchParams.get('id')), readDeck());
    if (!at || typeof at.after !== 'string') return json(404, { ok: false, error: NO_STEP });
    res.writeHead(200, { ...CORS, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    return res.end(linkReferences(linkRuntime(withBaseHref(at.after))));
  }

  /** Which slides one step changed, added and removed: what "changed slides only" walks. */
  async function stepChangesRoute({ url, json }) {
    const id = stepId(url.searchParams.get('id'));
    const at = history.stepAt(id, readDeck());
    if (!at || typeof at.after !== 'string') return json(404, { ok: false, error: NO_STEP });
    if (typeof at.before !== 'string') {
      // the deck before the steps: what it changed is what no commit held of
      // it, read against the last commit when there is one to read
      let head = null;
      if (srv.gitOn && !history.baseCommitted()) {
        try { head = await srv.gitQueue.run(() => gitAsync(['show', '--end-of-options', 'HEAD:./' + srv.deckRel], srv.root, { raw: true })); } catch { /* no commit has this deck */ }
      }
      if (head === null) return json(200, { ok: true, ref: `step:${id}`, parent: null, stops: [], changed: 0, added: 0, removed: 0 });
      // a slide it removed has no version to be shown from: the stops that can be shown
      const diff = slideDiff(head, at.after);
      const stops = diff.stops.filter((stop) => stop.kind !== 'removed');
      return json(200, { ok: true, ref: `step:${id}`, parent: null, ...diff, stops });
    }
    return json(200, { ok: true, ref: `step:${id}`, parent: `step:${at.parent}`, ...slideDiff(at.before, at.after) });
  }

  function undoToRoute({ body, json }) {
    let id = null;
    try { id = stepId(JSON.parse(body || '{}').id); } catch { /* answered below */ }
    const far = id === null ? null : history.distance(id);
    if (far === null) return json(409, { ok: false, error: NO_STEP, ...history.counts() });
    const dir = far < 0 ? 'undo' : 'redo';
    let moved = 0, last = null;
    for (; moved < Math.abs(far); moved++) {
      const [status, answer] = step(dir);
      // stopped part of the way: the deck stands where the steps that worked left it
      if (status !== 200) return json(moved ? 200 : status, { ...answer, ok: moved > 0, dir, moved, stopped: answer.error, ...history.counts() });
      last = answer;
    }
    return json(200, { ok: true, dir, moved, ...history.counts(), ...(last?.what ? { what: last.what, slide: last.slide } : {}) });
  }
  return {
    get locked() { return locked; },
    lockRoute,
    shutdownRoute,
    undoRedoRoute,
    stepsRoute,
    stepAtRoute,
    stepChangesRoute,
    undoToRoute,
  };
}

/** The lock, the shutdown and undo/redo, on the route table. */
export function registerLockRoutes(routes, { lockRoute, shutdownRoute, undoRedoRoute, stepsRoute, stepAtRoute, stepChangesRoute, undoToRoute }) {
  routes.set(routeKey(EDIT_ROUTES.postLock), lockRoute);
  routes.set(routeKey(EDIT_ROUTES.postShutdown), shutdownRoute);
  routes.set(routeKey(EDIT_ROUTES.postUndo), undoRedoRoute);
  routes.set(routeKey(EDIT_ROUTES.postRedo), undoRedoRoute);
  routes.set(routeKey(EDIT_ROUTES.postUndoTo), undoToRoute);
  routes.set(routeKey(EDIT_ROUTES.getSteps), stepsRoute);
  routes.set(routeKey(EDIT_ROUTES.getStepAt), stepAtRoute);
  routes.set(routeKey(EDIT_ROUTES.getStepChanges), stepChangesRoute);
}
