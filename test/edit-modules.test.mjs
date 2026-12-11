// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// editMain's sections, each a module of its own (#1152): the context they
// share is a plain object, so a section can be called here with a fake one
// — no edit server, no socket of its own. And the one rule the split must
// not loosen: the deck file is written in cli/edit.mjs, by `writeDeck` (what
// `applyEdit` calls) and nowhere else but the held-run swap beside it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../cli/edit.mjs';
import { createLockAndUndo, registerLockRoutes } from '../cli/edit-lock.mjs';
import { createBridges, registerBridgeRoutes } from '../cli/edit-bridges.mjs';
import { createCatalogs, registerWizardRoutes } from '../cli/edit-catalogs.mjs';
import { registerReviewOwnerRoutes } from '../cli/edit-review.mjs';
import { registerRecordingRoutes } from '../cli/edit-recordings.mjs';
import { registerAgentRoutes } from '../cli/edit-agents.mjs';
import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { SESSION_HEADER } from '../cli/session.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cli');
const json = (code, body) => ({ code, body });
const quiet = (t) => t.mock.method(console, 'log', () => {});

test('the deck file is written only by writeDeck, and the held-run swap beside it', () => {
  const files = readdirSync(CLI).filter((f) => f === 'edit.mjs' || /^edit-.*\.mjs$/.test(f));
  const hits = [];
  for (const f of files) {
    readFileSync(path.join(CLI, f), 'utf8').split('\n').forEach((line, i) => {
      if (/write(FileAtomic|FileSync)\(\s*(srv\.)?deckPath\b/.test(line)) hits.push({ f, n: i + 1, line: line.trim() });
    });
  }
  const allowed = (h) => (h.f === 'edit.mjs' && (h.line === 'writeFileAtomic(deckPath, next);'
      || h.line === 'const writeHeld = (text) => writeFileAtomic(deckPath, text);'))
    // edit-git's default for a caller that passes none: editMain passes applyEdit
    || (h.f === 'edit-git.mjs' && h.line.startsWith('writeRestored = (before, after) => { writeFileAtomic(deckPath'));
  assert.deepEqual(hits.filter((h) => !allowed(h)), []);
  const edit = readFileSync(path.join(CLI, 'edit.mjs'), 'utf8');
  assert.match(edit, /const writeDeck = \(next\) => \{\n {4}writeFileAtomic\(deckPath, next\);/, 'the deck write is writeDeck\'s');
  assert.match(edit, /writeRestored: \(before, after\) => applyEdit\(after, before\)/, 'a restore goes through applyEdit');
});

test('each section registers its routes under their contract keys, and no two claim one', () => {
  const routes = new Map();
  const claimed = [];
  const into = (register, handlers) => {
    const before = new Set(routes.keys());
    register(routes, handlers);
    claimed.push(...[...routes.keys()].filter((k) => !before.has(k)));
  };
  const fn = (name) => Object.defineProperty(() => {}, 'name', { value: name });
  const all = new Proxy({}, { get: (_, k) => (k === 'trackDir' ? () => null : fn(String(k))) });
  into(registerLockRoutes, all);
  into(registerBridgeRoutes, all);
  into(registerReviewOwnerRoutes, all);
  into(registerWizardRoutes, all);
  into(registerRecordingRoutes, all);
  into(registerAgentRoutes, all);
  const keys = new Set(Object.values(EDIT_ROUTES).map(routeKey));
  for (const k of claimed) assert.ok(keys.has(k), `${k} is a route in shared/edit-routes.mjs`);
  assert.equal(routes.get(routeKey(EDIT_ROUTES.postUndo)), routes.get(routeKey(EDIT_ROUTES.postRedo)), 'undo and redo share a handler');
  assert.equal(claimed.length, routes.size, 'no section registered a key another one had');
  assert.equal(routes.size, 29);
});

// ── the lock and undo/redo

function lockFixture(over = {}) {
  const said = [];
  const wrote = [];
  let deck = '<new>';
  const srv = {
    broadcast: (type, data) => said.push({ type, data }),
    deckPath: '/nowhere/deck.html',
    followOutside: () => {},
    readDeck: () => deck,
    snapshotFiles: () => ({}),
    stopServer: () => {},
    writeDeck: (next) => { wrote.push(next); deck = next; },
    knownDeck: '<new>',
    history: {
      matches: () => true,
      counts: () => ({ undo: 1, redo: 0 }),
      next: () => ({ what: 'a title', slide: 3 }),
      undo: (snapshot, apply) => { snapshot('<new>'); apply('<old>'); return '<old>'; },
      redo: () => null,
    },
    ...over,
  };
  return { srv, said, wrote, lock: createLockAndUndo(srv) };
}

test('lock: the switch is a boolean, said once on the channel when it changes', (t) => {
  quiet(t);
  const { said, lock } = lockFixture();
  assert.equal(lock.lockRoute({ body: '{"locked":"yes"}', json }).code, 400);
  assert.deepEqual(lock.lockRoute({ body: '{"locked":true}', json }), { code: 200, body: { ok: true, locked: true } });
  assert.equal(lock.locked, true);
  lock.lockRoute({ body: '{"locked":true}', json });
  assert.deepEqual(said, [{ type: 'lock', data: { locked: true } }]);
});

test('undo: writes the earlier deck through writeDeck and says what it took back', (t) => {
  quiet(t);
  const { wrote, lock } = lockFixture();
  const r = lock.undoRedoRoute({ url: new URL('http://x/deck/edit/undo'), json });
  assert.deepEqual(wrote, ['<old>']);
  assert.deepEqual(r, { code: 200, body: { ok: true, undo: 1, redo: 0, what: 'a title', slide: 3 } });
});

test('undo: a deck changed on disk since the server knew it is a 409, and nothing is written', (t) => {
  quiet(t);
  const { wrote, lock } = lockFixture({ knownDeck: '<what the server last wrote>' });
  assert.equal(lock.undoRedoRoute({ url: new URL('http://x/deck/edit/undo'), json }).code, 409);
  assert.equal(lock.undoRedoRoute({ url: new URL('http://x/deck/edit/redo'), json }).code, 409);
  assert.deepEqual(wrote, []);
});

test('redo with nothing to redo is a 409 that says so', (t) => {
  quiet(t);
  const { lock } = lockFixture();
  const r = lock.undoRedoRoute({ url: new URL('http://x/deck/edit/redo'), json });
  assert.equal(r.code, 409);
  assert.equal(r.body.error, 'nothing to redo');
});

test('shutdown answers first and stops the server once the answer has left', () => {
  let stopped = 0;
  const { lock } = lockFixture({ stopServer: () => { stopped++; } });
  const res = Object.assign(new EventEmitter(), {
    head: null, body: null,
    writeHead(code, headers) { this.head = { code, headers }; },
    end(body) { this.body = body; },
  });
  lock.shutdownRoute({ res });
  assert.equal(res.head.code, 200);
  assert.equal(stopped, 0);
  res.emit('finish');
  assert.equal(stopped, 1);
});

// ── the bridges

function fakeExchange(method, pathname, headers = {}) {
  const req = Object.assign(new EventEmitter(), { method, headers });
  const chunks = [];
  const res = new (class extends EventEmitter {
    headersSent = false;
    writeHead(code, h) { this.code = code; this.headers = h; this.headersSent = true; }
    write(c) { chunks.push(Buffer.from(c)); return true; }
    end(c) { if (c) chunks.push(Buffer.from(c)); this.emit('finish'); }
    get text() { return Buffer.concat(chunks).toString('utf8'); }
  })();
  return { req, res, url: new URL(`http://127.0.0.1${pathname}`) };
}

test('bridges: /deck/tts reaches the voice bridge at its own root, with the bridge\'s token and not the page\'s', async () => {
  const seen = [];
  const bridge = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { seen.push({ url: req.url, headers: req.headers, body }); res.writeHead(201, { 'x-from': 'bridge' }); res.end('spoken'); });
  });
  await new Promise((r) => bridge.listen(0, '127.0.0.1', r));
  try {
    const port = bridge.address().port;
    const { ttsProxy } = createBridges({ opt: (name, d) => (name === '--tts-port' ? String(port) : d), session: 'run-token' });
    const x = fakeExchange('POST', '/deck/tts?voice=a&t=page-token', {
      host: 'localhost:4000', origin: 'http://localhost:4000', cookie: 'c=1', [SESSION_HEADER]: 'page-token', 'content-type': 'application/json',
    });
    await ttsProxy({ ...x, body: '{"text":"hi"}' });
    assert.equal(x.res.code, 201);
    assert.equal(x.res.text, 'spoken');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, '/tts?voice=a');
    assert.equal(seen[0].body, '{"text":"hi"}');
    assert.equal(seen[0].headers[SESSION_HEADER], 'run-token');
    assert.equal(seen[0].headers.origin, undefined);
    assert.equal(seen[0].headers.cookie, undefined);
    assert.equal(seen[0].headers['content-type'], 'application/json');
  } finally { bridge.close(); }
});

test('bridges: no bridge on the port is a 503 that names it', async () => {
  const closed = createServer();
  await new Promise((r) => closed.listen(0, '127.0.0.1', r));
  const port = closed.address().port;
  await new Promise((r) => closed.close(r));
  const { lipsyncProxy } = createBridges({ opt: (name, d) => (name === '--lipsync-port' ? String(port) : d), session: 's' });
  const x = fakeExchange('POST', '/deck/lipsync/align');
  await lipsyncProxy({ ...x, body: '' });
  assert.equal(x.res.code, 503);
  assert.match(x.res.text, new RegExp(`the lip-sync bridge is not running on port ${port}`));
});

// ── the engine wizard

test('wizard: an answer without an engine is refused before anything is read or stored', async (t) => {
  quiet(t);
  const { wizardConfigureRoute, wizardForgetRoute } = createCatalogs({ session: 's' });
  assert.deepEqual(await wizardConfigureRoute({ body: '{"answers":{}}', json }), { code: 400, body: { ok: false, error: 'which engine?' } });
  assert.deepEqual(wizardForgetRoute({ body: '{}', json }), { code: 400, body: { ok: false, error: 'which engine?' } });
});
