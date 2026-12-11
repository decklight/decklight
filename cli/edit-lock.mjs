// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { dirname } from 'node:path';
import { applyPlans, planFolder, planMoves } from '../tools/voice-renumber.mjs';
import { writeFileAtomic } from '../tools/atomic-write.mjs';
import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { oneline } from './git.mjs';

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

  function undoRedoRoute({ url, json }) {
    const dir = url.pathname.endsWith('undo') ? 'undo' : 'redo';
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
  return {
    get locked() { return locked; },
    lockRoute,
    shutdownRoute,
    undoRedoRoute,
  };
}

/** The lock, the shutdown and undo/redo, on the route table. */
export function registerLockRoutes(routes, { lockRoute, shutdownRoute, undoRedoRoute }) {
  routes.set(routeKey(EDIT_ROUTES.postLock), lockRoute);
  routes.set(routeKey(EDIT_ROUTES.postShutdown), shutdownRoute);
  routes.set(routeKey(EDIT_ROUTES.postUndo), undoRedoRoute);
  routes.set(routeKey(EDIT_ROUTES.postRedo), undoRedoRoute);
}
