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
import { holdDeck, registerAgentRoutes } from '../cli/edit-agents.mjs';
import { createVoiceFollow } from '../cli/edit-follow.mjs';
import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { SESSION_HEADER, writeRunFile } from '../cli/session.mjs';
import { tmp } from './helpers.mjs';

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

test('a section is handed applyEdit or writeRecorded, never the bare write; the hold alone swaps the file', () => {
  // code only: a comment may name what a section is not handed
  const names = (f, word) => readFileSync(path.join(CLI, f), 'utf8').split('\n')
    .filter((line) => line.replace(/\/\/.*$/, '').replace(/^\s*\*.*$/, '').split(/\W+/).includes(word)).length;
  const sections = readdirSync(CLI).filter((f) => /^edit-.*\.mjs$/.test(f));
  // undo/redo IS the history, so it alone writes without recording
  const bare = sections.filter((f) => names(f, 'writeDeck'));
  assert.deepEqual(bare, ['edit-lock.mjs']);
  assert.deepEqual(sections.filter((f) => names(f, 'writeHeld')), ['edit-agents.mjs']);
  const agents = readFileSync(path.join(CLI, 'edit-agents.mjs'), 'utf8');
  const hold = agents.slice(agents.indexOf('export function holdDeck'), agents.indexOf('export function createAgentRunner'));
  assert.equal(agents.split('srv.writeHeld(').length - 1, hold.split('srv.writeHeld(').length - 1, 'writeHeld is called in holdDeck and nowhere else');
  const edit = readFileSync(path.join(CLI, 'edit.mjs'), 'utf8');
  assert.ok(edit.includes('const writeRecorded = (entry, said, after, beside = null) => {\n'
    + '    history.record(entry, said, after);\n    if (beside) beside();\n    writeDeck(after);\n'), 'writeRecorded records, then writes');
});

// ── a held run's hold on the deck file

function holdFixture(deck) {
  const wrote = [];
  const srv = {
    holding: false, quietWrite: null,
    readDeck: () => deck.text,
    writeHeld: (text) => { wrote.push(text); deck.text = text; },
  };
  return { srv, wrote };
}

test('hold: the candidate is swapped in, and the deck as it was is put back with no reload for the trip', () => {
  const deck = { text: '<real>' };
  const { srv, wrote } = holdFixture(deck);
  const { kept, putBack } = holdDeck(srv, { start: '<candidate>' });
  assert.equal(kept, '<real>');
  assert.equal(srv.holding, true);
  assert.deepEqual(wrote, ['<candidate>']);
  deck.text = '<candidate, adjusted by the agent>';
  putBack();
  assert.deepEqual(wrote, ['<candidate>', '<real>']);
  assert.equal(srv.quietWrite, '<real>', 'the watch is told this write is not news');
  assert.equal(srv.holding, false);
});

test('hold: a run that starts from the deck and leaves it alone writes nothing', () => {
  const deck = { text: '<real>' };
  const { srv, wrote } = holdFixture(deck);
  const { putBack } = holdDeck(srv, { done: () => null });
  assert.equal(srv.holding, true);
  putBack();
  assert.deepEqual(wrote, []);
  assert.equal(srv.quietWrite, null);
  assert.equal(srv.holding, false);
});

test('hold: a candidate equal to the deck is not written, and a deck gone missing is written back', () => {
  const deck = { text: '<real>' };
  const { srv, wrote } = holdFixture(deck);
  const { putBack } = holdDeck(srv, { start: '<real>' });
  assert.deepEqual(wrote, []);
  srv.readDeck = () => { throw new Error('ENOENT'); };
  putBack();
  assert.deepEqual(wrote, ['<real>']);
});

test('no hold: nothing is read, written or flagged', () => {
  const { srv, wrote } = holdFixture({ text: '<real>' });
  srv.readDeck = () => { throw new Error('not read'); };
  const { kept, putBack } = holdDeck(srv, null);
  putBack();
  assert.equal(kept, null);
  assert.deepEqual(wrote, []);
  assert.equal(srv.holding, false);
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

/**
 * The run records (cli/session.mjs) in a folder of this test's own: a bridge's
 * token is read from the record under its port, and this machine's records —
 * a server that once had the same port — are not this test's to read.
 */
function ownRunRecords(t) {
  const was = process.env.DECKLIGHT_HOME;
  process.env.DECKLIGHT_HOME = tmp('edit-modules', t);
  t.after(() => { if (was === undefined) delete process.env.DECKLIGHT_HOME; else process.env.DECKLIGHT_HOME = was; });
}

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

test('bridges: /deck/tts reaches the voice bridge at its own root, with the bridge\'s token and not the page\'s', async (t) => {
  ownRunRecords(t);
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
    // a bridge another run started recorded its own token under its port: that one goes on
    writeRunFile(port, 'the-bridge-own-token');
    const y = fakeExchange('POST', '/deck/tts', { [SESSION_HEADER]: 'page-token' });
    await ttsProxy({ ...y, body: '{}' });
    assert.equal(seen[1].headers[SESSION_HEADER], 'the-bridge-own-token');
  } finally { bridge.close(); }
});

test('bridges: no bridge on the port is a 503 that names it', async (t) => {
  ownRunRecords(t);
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

// ── the voice folders follow the slides (cli/edit-follow.mjs) ──────────────
const DECK = (...slides) => `<div class="decklight">${slides.map((t) => `<section><h2>${t}</h2></section>`).join('')}</div>`;

function followFixture(over = {}) {
  const recorded = [];
  let deck = DECK('One', 'Two');
  const srv = {
    deckPath: '/nowhere/deck.html',
    noTrust: false,
    holding: null,
    agentJob: null,
    knownDeck: deck,
    readDeck: () => deck,
    history: { record: (entry, meta, after) => recorded.push({ entry, meta, after }) },
    ...over,
  };
  return { srv, recorded, follow: createVoiceFollow(srv), set: (next) => { deck = next; } };
}

test('follow: an edit that moved no slide has nothing to follow', () => {
  const { follow } = followFixture();
  assert.equal(follow.followSlides(DECK('One', 'Two'), DECK('One!', 'Two')), null);
});

test('follow: an outside edit is one undo entry, and the server now knows that deck', (t) => {
  quiet(t);
  const { srv, recorded, follow, set } = followFixture();
  const now = DECK('One, retitled', 'Two');
  set(now);
  assert.equal(follow.followOutside(), null);
  assert.equal(srv.knownDeck, now);
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].entry, DECK('One', 'Two'));
  assert.equal(recorded[0].after, now);
  assert.deepEqual(recorded[0].meta, { what: 'a change made outside the editor', stretch: 'outside' });
  // the same deck again is no change
  follow.followOutside();
  assert.equal(recorded.length, 1);
});

test('follow: nothing is taken while a hold, our own agent or no-trust mode owns the write', () => {
  for (const over of [{ holding: { run: 1 } }, { agentJob: { name: 'claude' } }, { noTrust: true }]) {
    const { srv, recorded, follow, set } = followFixture(over);
    const before = srv.knownDeck;
    set(DECK('Changed'));
    assert.equal(follow.followOutside(), null);
    assert.equal(srv.knownDeck, before);
    assert.deepEqual(recorded, []);
  }
});

test('follow: the hold and the agent are read when used, not when the module was made', () => {
  const { srv, recorded, follow, set } = followFixture();
  srv.agentJob = { name: 'claude' };
  set(DECK('Changed'));
  follow.followOutside();
  assert.deepEqual(recorded, []);
});
