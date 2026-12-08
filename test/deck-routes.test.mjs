// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The deck's channel is one implementation for both modes (cli/deck-routes.mjs,
// SPEC PRESENTING): the probe's shape is this module's, and a mode adds its
// extras rather than its own copy of the whole.

import { EDIT_ROUTES } from '../shared/edit-routes.mjs';
import { createHash } from 'node:crypto';
import { normalizeDeckPath } from '../shared/deck-identity.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDeckRoutes } from '../cli/deck-routes.mjs';

const review = { ping: () => ({ mode: 'write', git: false, by: 'Me <me@x>', store: 'talk.review.jsonl' }) };

/** A handler's answer, captured. */
function call(handler, extra = {}) {
  let out;
  const json = (code, obj, headers = {}) => { out = { code, obj, headers }; };
  return Promise.resolve(handler({ json, CORS: { 'access-control-allow-origin': 'null' }, ...extra })).then(() => out);
}

test('the probe says the mode, the lock, the review block and then the mode\'s extras, computed per call', async () => {
  let locked = false;
  let n = 0;
  const d = createDeckRoutes('/tmp/talk.html', { noTrust: false, locked: () => locked, review, extras: async () => ({ undo: ++n }) });
  assert.equal(d.name, 'talk.html');
  // `session`: the gate's word that the caller is the deck's own page (serve.mjs)
  const first = await call(d.routes.get('GET /deck/ping'), { session: true });
  assert.equal(first.code, 200);
  assert.deepEqual(first.obj, { ok: true, name: 'talk.html', noTrust: false, locked: false, review: review.ping(), undo: 1, session: true });
  locked = true;
  const second = await call(d.routes.get('GET /deck/ping'), { session: true });
  assert.equal(second.obj.locked, true, 'the lock is read when asked, not when the routes were made');
  assert.equal(second.obj.undo, 2, 'and so are the extras');
});

test('no trust answers locked whatever is passed, with its own extras', async () => {
  const d = createDeckRoutes('/x/deck.html', { noTrust: true, review, extras: () => ({ remote: true }) });
  const { obj } = await call(d.routes.get('GET /deck/ping'), { session: true });
  assert.deepEqual(obj, { ok: true, name: 'deck.html', noTrust: true, locked: true, review: review.ping(), remote: true, session: true });
});

test('a caller that is not the deck\'s page learns a server is here, which file it serves, and nothing else', async () => {
  // a deck opened from disk, a second decklight asking who holds the port
  let asked = 0;
  const d = createDeckRoutes('/tmp/talk.html', { noTrust: false, locked: () => false, review, extras: async () => ({ undo: ++asked, agents: ['claude'] }) });
  for (const extra of [{}, { session: false }]) {
    const out = await call(d.routes.get('GET /deck/ping'), extra);
    assert.equal(out.code, 200);
    assert.deepEqual(out.obj, { ok: true, name: 'talk.html', session: false });
    assert.equal(out.headers['access-control-allow-origin'], 'null', 'with the CORS the gate granted, so a deck opened from disk can read it');
  }
  assert.equal(asked, 0, 'the mode\'s extras are not even computed for it');
});

test('the stream is the channel every tab joins, and broadcast reaches it', async () => {
  const d = createDeckRoutes('/x/deck.html', { noTrust: true, review });
  const written = [];
  const res = { writeHead: () => {}, write: (c) => written.push(c) };
  const req = { on: () => {} };
  await call(d.routes.get('GET /deck/events'), { req, res });
  assert.equal(d.channel.size, 1);
  d.broadcast('reload', { why: 'test' });
  assert.ok(written.some((c) => c.includes('event: reload') && c.includes('"why":"test"')));
});

// ── the one rule: the server owns /deck/, every other path is a file ─────────

test('every route either server registers is under /deck/ — nothing decklight answers sits at the root', () => {
  // Read from the sources rather than a running server, so a route added
  // anywhere is seen here without a fixture knowing to ask for it. Comments
  // are stripped first: prose may name an old path to say it is gone.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const files = ['edit.mjs', 'edit-slides.mjs', 'edit-look.mjs', 'edit-handover.mjs', 'edit-git.mjs', 'review-routes.mjs', 'remote.mjs', 'deck-routes.mjs'];
  const strays = [];
  const paths = Object.values(EDIT_ROUTES).map((route) => route.path);
  assert.ok(paths.length > 100, 'the shared table covers the editor routes');
  for (const route of paths) if (!route.startsWith('/deck/')) strays.push('shared: ' + route);
  let seen = paths.length;
  for (const f of files) {
    // line-based: a `/*` inside a glob or a regex is not a comment, and a
    // block stripper that thought so once swallowed the whole route table
    const src = readFileSync(path.join(here, '..', 'cli', f), 'utf8')
      .replace(/^\s*(?:\/\/|\/\*|\*).*$/gm, '');
    // `'GET /x'` / `'POST /x'` table keys, `prefix: '/x'`, and `pathname === '/x'`
    for (const m of src.matchAll(/['"`](?:GET|POST|DELETE) (\/[^'"`\s]*)['"`]|prefix: ['"`](\/[^'"`]+)['"`]|pathname === ['"`](\/[^'"`]*)['"`]/g)) {
      const route = m[1] ?? m[2] ?? m[3];
      seen += 1;
      if (route === '/' || route.startsWith('/deck/')) continue;
      strays.push(`${f}: ${route}`);
    }
  }
  assert.ok(seen > 60, `the scan saw only ${seen} routes — the literals changed shape and this test reads nothing`);
  assert.deepEqual(strays, [], 'a route outside /deck/ would shadow a file beside the deck');
});

test('same-named disk decks have distinct identities and encoded Windows paths match', async () => {
  const hash = (path) => createHash('sha256').update(normalizeDeckPath(path)).digest('hex');
  const d = createDeckRoutes('C:\\a\\mon été.html', { noTrust: false, review });
  const { obj } = await call(d.routes.get('GET /deck/ping'), { req: { headers: { origin: 'null' } } });
  assert.equal(obj.session, false);
  assert.ok(obj.fileIds.includes(hash(decodeURIComponent(new URL('file:///c:/a/mon%20%C3%A9t%C3%A9.html').pathname))));
  assert.ok(!obj.fileIds.includes(hash('C:\\b\\mon été.html')));
  assert.ok(!JSON.stringify(obj.fileIds).includes('mon été'));
});
