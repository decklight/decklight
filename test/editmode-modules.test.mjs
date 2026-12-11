// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The editor's modules, each loaded alone with a context made here.
//
// createEditMode was one closure, so none of it could be reached without a
// browser and an edit server. Its sections are factories now, each handed one
// context (src/core/editmode-context.js); a test builds that context from
// plain values and calls what the factory answers with. What is covered here
// is what a module DECIDES: the sentence, the order, whether a request is
// sent. What it paints is the engine harness's and edit-e2e's.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { EDIT_ROUTES } from '../shared/edit-routes.mjs';

// a page served by an edit server, as far as these modules read one
globalThis.location = { protocol: 'http:', pathname: '/talk.html', href: 'http://127.0.0.1:1/talk.html', origin: 'http://127.0.0.1:1' };

const { createLock } = await import('../src/core/editmode-lock.js');
const { createPublishing } = await import('../src/core/editmode-publish.js');
const { createHandover } = await import('../src/core/editmode-handover.js');
const { createScriptRewrite } = await import('../src/core/editmode-rewrite.js');

/** A context with a connected, trusted, unlocked server, and every toast kept. */
function context(over = {}) {
  const said = [];
  return {
    said,
    root: { appendChild() {} },
    toast: (text) => { said.push(text); },
    debugLog() {},
    probed: true, served: true, noTrust: false, locked: false, editAvailable: true,
    editBase: 'http://127.0.0.1:1',
    agentBusy: null,
    ...over,
  };
}

/** Answer every request from `answers` (by path), keeping what was asked. */
function serve(t, answers) {
  const asked = [];
  const real = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    const path = new URL(String(url)).pathname;
    asked.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : null });
    const answer = answers[path];
    if (!answer) return Promise.reject(new Error(`nothing answers ${path}`));
    return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'content-type': 'application/json' } }));
  };
  t.after(() => { globalThis.fetch = real; });
  return asked;
}

// ── the lock ────────────────────────────────────────────────────────────────

test('cannot: one moment before the probe answers, then the lock, then no trust, then the command', () => {
  const ctx = context({ probed: false });
  const { cannot } = createLock(ctx);
  assert.match(cannot('undo'), /^one moment — the deck is still connecting to its server; undo again$/);
  ctx.probed = true;
  ctx.locked = true;
  assert.match(cannot('undo'), /^the deck is locked — unlock it .* then undo$/);
  ctx.locked = false;
  ctx.noTrust = true;
  assert.match(cannot('undo'), /^this deck is open without trust — undo needs write mode/);
  ctx.served = false;
  ctx.noTrust = false;
  assert.match(cannot('undo'), /^undo needs write mode: .*npx decklight talk\.html/);
});

test('cannot: a locked deck with no server is told the command, not the lock', () => {
  const { cannot } = createLock(context({ served: false, locked: true }));
  assert.match(cannot('layout'), /^layout needs write mode: /);
});

test('setLocked: the capability follows the lock, editing is synced, listeners and a toast say it', () => {
  let synced = 0;
  const ctx = context({ syncEditing: () => { synced++; } });
  const lock = createLock(ctx);
  const heard = [];
  lock.lockListeners.add((on) => heard.push(on));
  // unlocking an unlocked deck is nothing: no toast, no listener
  lock.setLocked(false);
  assert.deepEqual([synced, heard, ctx.said], [0, [], []]);
  // locking paints the chip: the one node this needs
  const made = [];
  globalThis.document = { createElement: () => { const el = { setAttribute() {}, addEventListener() {}, remove() { el.removed = true; } }; made.push(el); return el; } };
  try {
    lock.setLocked(true);
    assert.equal(ctx.locked, true);
    assert.equal(ctx.editAvailable, false, 'a locked deck cannot be written');
    assert.equal(made.length, 1);
    assert.match(made[0].textContent, /locked — click to unlock/);
    lock.setLocked(false);
    assert.equal(ctx.editAvailable, true);
    assert.equal(made[0].removed, true, 'the chip goes with the lock');
  } finally { delete globalThis.document; }
  assert.deepEqual(heard, [true, false]);
  assert.equal(synced, 2);
  assert.match(ctx.said[0], /^deck locked/);
  assert.equal(ctx.said[1], 'deck unlocked');
});

test('setLocked: without trust, unlocking does not hand out the capability', () => {
  const ctx = context({ noTrust: true, locked: true, editAvailable: false, syncEditing() {} });
  createLock(ctx).setLocked(false);
  assert.equal(ctx.editAvailable, false);
});

test('toggleLock: without trust there is no lock to turn, and nothing is asked', async (t) => {
  const asked = serve(t, {});
  const ctx = context({ noTrust: true });
  await createLock(ctx).toggleLock();
  assert.equal(asked.length, 0);
  assert.match(ctx.said[0], /no lock to turn/);
});

test('toggleLock: asks the server for the other state and follows its answer', async (t) => {
  const asked = serve(t, { [EDIT_ROUTES.postLock.path]: { body: { ok: true, locked: false } } });
  // the server says it stayed unlocked: the page believes the server, not the wish
  const ctx = context({ syncEditing() {} });
  await createLock(ctx).toggleLock();
  assert.deepEqual(asked, [{ path: EDIT_ROUTES.postLock.path, method: 'POST', body: { locked: true } }]);
  assert.equal(ctx.locked, false);
});

test('toggleLock: a refusal is said with the server\'s reason', async (t) => {
  serve(t, { [EDIT_ROUTES.postLock.path]: { status: 409, body: { error: 'an agent is writing' } } });
  const ctx = context();
  await createLock(ctx).toggleLock(true);
  assert.equal(ctx.said[0], 'could not lock the deck — an agent is writing');
  assert.equal(ctx.locked, false);
});

// ── publishing ──────────────────────────────────────────────────────────────

/** A publishing context: progress lines kept, no theme mark pending. */
function publishing(over = {}) {
  const lines = [];
  const ctx = context({
    lines,
    renderTheme: () => ({ theme: 'paper' }),
    markConfirmed: () => false,
    markArmed: null,
    armMark: (...args) => { ctx.armed = args; },
    progress: (text) => { lines.push(text); return { done: (said) => lines.push(said) }; },
    ...over,
  });
  return ctx;
}
const PLAN = { ok: true, signing: true, remote: 'origin', branch: 'gh-pages', url: 'https://example.test/talk/', bundled: true };

test('publish: the first press asks what it would do and says it; nothing is published', async (t) => {
  const asked = serve(t, { [EDIT_ROUTES.getPublishPlan.path]: { body: PLAN } });
  const ctx = publishing();
  await createPublishing(ctx).publishDeck();
  assert.deepEqual(asked.map((a) => `${a.method} ${a.path}`), [`GET ${EDIT_ROUTES.getPublishPlan.path}`]);
  assert.equal(ctx.said[0], 'publish to origin gh-pages → https://example.test/talk/? — pick the row again to confirm');
});

test('publish: the second press publishes, with the theme on screen', async (t) => {
  const asked = serve(t, {
    [EDIT_ROUTES.getPublishPlan.path]: { body: PLAN },
    [EDIT_ROUTES.postPublish.path]: { body: { ok: true, url: 'https://example.test/talk/' } },
  });
  const ctx = publishing();
  const { publishDeck } = createPublishing(ctx);
  await publishDeck();
  await publishDeck();
  assert.deepEqual(asked.at(-1), { path: EDIT_ROUTES.postPublish.path, method: 'POST', body: { theme: 'paper' } });
  assert.deepEqual(ctx.lines, ['publishing — bundling the deck and pushing it…', 'published — https://example.test/talk/']);
  // …and the press after that asks again: one confirmation publishes once
  await publishDeck();
  assert.equal(asked.at(-1).path, EDIT_ROUTES.getPublishPlan.path);
});

test('publish: a machine that cannot sign is told at the first press, and is never armed', async (t) => {
  const asked = serve(t, { [EDIT_ROUTES.getPublishPlan.path]: { body: { ...PLAN, signing: false, why: 'no signing key on this machine' } } });
  const ctx = publishing();
  const { publishDeck } = createPublishing(ctx);
  await publishDeck();
  await publishDeck();
  assert.deepEqual(ctx.said, ['cannot publish — no signing key on this machine', 'cannot publish — no signing key on this machine']);
  assert.ok(asked.every((a) => a.method === 'GET'), 'nothing was published');
});

test('publish: an unmarked marketplace theme stops the publish and arms the question instead', async (t) => {
  serve(t, {
    [EDIT_ROUTES.getPublishPlan.path]: { body: PLAN },
    [EDIT_ROUTES.postPublish.path]: { body: { unmarked: 'acme/brand' } },
  });
  const ctx = publishing();
  const { publishDeck } = createPublishing(ctx);
  await publishDeck();
  await publishDeck();
  assert.equal(ctx.armed[0], 'acme/brand');
  assert.equal(ctx.armed[1], 'paper');
  assert.deepEqual(ctx.armed[3], { bundles: true });
  assert.equal(ctx.lines.length, 1, 'the progress line is handed to the question, not finished here');
});

test('publish: a press that answers the theme question publishes without asking twice', async (t) => {
  const asked = serve(t, { [EDIT_ROUTES.postPublish.path]: { body: { ok: true, remote: 'origin', branch: 'gh-pages' } } });
  const ctx = publishing({ markArmed: { ref: 'acme/brand', at: Date.now() } });
  await createPublishing(ctx).publishDeck();
  assert.deepEqual(asked.map((a) => a.path), [EDIT_ROUTES.postPublish.path]);
  assert.equal(ctx.lines.at(-1), 'published — pushed to origin gh-pages');
});

// ── hand-over: which long job Stop would stop ───────────────────────────────

/** A hand-over context; `running` reads only the connection and the runs. */
const handover = (over = {}) => createHandover(context({ enhanceRun: null, reviewRun: null, ...over }));

test('running: nothing to stop with no server, without trust, or with nothing running', () => {
  assert.equal(handover({ served: false, agentBusy: { agent: 'claude' } }).running(), null);
  assert.equal(handover({ noTrust: true, agentBusy: { agent: 'claude' } }).running(), null);
  assert.equal(handover().running(), null);
});

test('running: a locked deck can still stop a job (a stop writes nothing)', () => {
  const job = handover({ locked: true, editAvailable: false, agentBusy: { agent: 'claude' } }).running();
  assert.deepEqual(job, { label: 'Stop claude\'s edit', path: EDIT_ROUTES.postAgentStop.path });
});

test('running: an export is stopped before an agent, and a bundle is not a job to stop', () => {
  const h = handover({ agentBusy: { agent: 'codex' } });
  h.exportBusy = { kind: 'pdf', what: 'PDF' };
  assert.equal(h.running().label, 'Stop the PDF export');
  assert.equal(h.running().path, EDIT_ROUTES.postExportStop.path);
  h.exportBusy = { kind: 'bundle', what: 'bundle' };
  assert.equal(h.running().label, 'Stop codex\'s edit');
});

test('running: a script rewrite, then the agent review, each by the server\'s word or this page\'s own run', () => {
  const h = handover();
  h.enhanceBusy = true;
  h.reviewBusy = true;
  assert.equal(h.running().label, 'Stop rewriting the script');
  h.enhanceBusy = false;
  assert.equal(h.running().label, 'Stop the agent review');
  const run = { done() {} };
  assert.equal(handover({ reviewRun: { run } }).running().run, run);
});

// ── the script rewrite: the chapter a slide is in ───────────────────────────

const section = (module) => ({ hasAttribute: (n) => n === 'data-module' && module != null, getAttribute: () => module });

test('moduleOf: the chapter a slide is in, from the data-module markers', () => {
  const ctx = context({
    instance: { state: { slide: 3 }, _sections: [section(null), section('Basics'), section(null), section(null), section('Advanced'), section(null)] },
    overlays: { register() {} },
  });
  const { moduleOf } = createScriptRewrite(ctx);
  assert.equal(moduleOf(1), null, 'a slide before the first marker is in no chapter');
  assert.deepEqual(moduleOf(2), { title: 'Basics', from: 2, to: 4 });
  assert.deepEqual(moduleOf(), { title: 'Basics', from: 2, to: 4 }, 'the current slide by default');
  assert.deepEqual(moduleOf(6), { title: 'Advanced', from: 5, to: 6 }, 'the last chapter runs to the end');
});

test('moduleOf: a deck with no chapters has none', () => {
  const ctx = context({ instance: { state: { slide: 1 }, _sections: [section(null), section(null)] }, overlays: { register() {} } });
  assert.equal(createScriptRewrite(ctx).moduleOf(2), null);
});

// ── the cut itself ──────────────────────────────────────────────────────────

const core = new URL('../src/core/', import.meta.url);
const modules = readdirSync(core).filter((f) => /^editmode-.*\.js$/.test(f) && f !== 'editmode-context.js');

test('every module is a factory of the one context, and reaches the others only through it', () => {
  assert.ok(modules.length >= 14, `${modules.length} modules`);
  for (const file of modules) {
    const src = readFileSync(new URL(file, core), 'utf8');
    const factories = [...src.matchAll(/^export function (\w+)\(([^)]*)\)/gm)];
    assert.ok(factories.length, `${file} exports a factory`);
    for (const [, name, args] of factories) assert.equal(args, 'ctx', `${file}: ${name} takes the context and nothing else`);
    assert.doesNotMatch(src, /from '\.\/editmode(-[a-z]+)?\.js'/, `${file} imports no other module of the editor`);
    assert.match(src, /@param \{import\('\.\/editmode-context\.js'\)\.EditContext\} ctx/, `${file} types its context`);
  }
});

test('the typedef names everything the context carries, and nothing it does not', () => {
  const host = readFileSync(new URL('editmode.js', core), 'utf8');
  const literal = host.slice(host.indexOf('  const ctx = {'), host.indexOf('\n  };', host.indexOf('  const ctx = {')));
  const carried = [...literal.matchAll(/^ {4}get (\w+)\(\)/gm)].map((m) => m[1]).sort();
  const typed = [...readFileSync(new URL('editmode-context.js', core), 'utf8').matchAll(/^ \* @property \{[^}]+\} (\w+)/gm)].map((m) => m[1]).sort();
  assert.ok(carried.length > 100);
  assert.deepEqual(typed, carried);
  // …and every name a module reads off the context is one it carries
  for (const file of modules) {
    const src = readFileSync(new URL(file, core), 'utf8');
    const read = new Set([...src.matchAll(/\bctx\.(\w+)/g)].map((m) => m[1]));
    for (const m of src.matchAll(/^ {2}const \{ ([^}]+) \} = ctx;/gm)) for (const n of m[1].split(', ')) read.add(n);
    for (const name of read) assert.ok(carried.includes(name), `${file} reads ctx.${name}, which the context does not carry`);
  }
});

test('editmode.js is the connection and the assembly: under 1,000 lines', () => {
  const lines = readFileSync(new URL('editmode.js', core), 'utf8').split('\n').length;
  assert.ok(lines < 1000, `${lines} lines`);
});
