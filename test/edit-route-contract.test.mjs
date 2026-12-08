// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import test from 'node:test';
import { checkEditRouteHandlers, editBodyProblem } from '../cli/edit-route-contract.mjs';
import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { fetchEditRoute } from '../src/core/session.js';
import { stalledMessage } from '../src/core/request-timeout.js';

test('editor startup rejects undeclared handlers, missing handlers and duplicate wire routes', () => {
  const a = EDIT_ROUTES.getPing;
  const b = EDIT_ROUTES.postElementText;
  const aKey = routeKey(a);
  const bKey = routeKey(b);
  const handler = () => {};
  const handlers = new Map([[aKey, handler]]);
  assert.equal(checkEditRouteHandlers(handlers, {}, { a }).get(aKey), a);
  assert.throws(() => checkEditRouteHandlers(handlers, {}, { a, b }), /missing editor handler for b/);
  handlers.set(bKey, handler);
  assert.throws(() => checkEditRouteHandlers(handlers, {}, { a }), /handler has no route definition/);
  assert.throws(() => checkEditRouteHandlers(handlers, {}, { a, b, copy: b }), /duplicate editor route copy/);
});

test('JSON body validation names the first required field, kind or invalid choice', () => {
  const { fields } = EDIT_ROUTES.postElementShape;
  assert.match(editBodyProblem(fields, {}), /slide is required/);
  assert.match(editBodyProblem(fields, { slide: 'one', index: 0 }), /slide must be integer/);
  assert.match(editBodyProblem(fields, { slide: 1, index: 0, path: [true], op: 'add' }), /path must be path/);
  assert.match(editBodyProblem(fields, { slide: 1, index: 0, op: 'unknown' }), /op must be add, duplicate/);
  assert.equal(editBodyProblem(fields, { slide: 1, index: 0, path: [0, 1], op: 'add' }), null);
  assert.equal(editBodyProblem(fields, { slide: 1, index: 0, path: null, op: 'duplicate' }), null);
});

test('a named undo request uses its wire method and recovers after a deadline', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', (url, init) => {
    calls.push({ url, method: init.method });
    if (calls.length > 1) return Promise.resolve(Response.json({ ok: true }));
    return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
  });
  const base = 'http://127.0.0.1:8000';
  const route = EDIT_ROUTES.postUndo;
  await assert.rejects(fetchEditRoute(route, base, {}, { ms: 10 }), { message: stalledMessage(10) });
  const result = await fetchEditRoute(route, base);
  assert.deepEqual(await result.json(), { ok: true });
  const wire = { url: base + '/deck/edit/undo', method: 'POST' };
  assert.deepEqual(calls, [wire, wire]);
});
