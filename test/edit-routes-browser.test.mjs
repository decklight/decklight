// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The edit route table as the browser bundles get it (tools/edit-routes-browser.mjs):
// every route is still there with its method and path, only the server's body
// schemas are gone, and the keys the minifier may shorten are named only as
// `EDIT_ROUTES.key` in the browser code.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EDIT_ROUTES } from '../shared/edit-routes.mjs';
import { browserRoutesSource, editRouteProps } from '../tools/edit-routes-browser.mjs';

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(path.join(repo, 'shared/edit-routes.mjs'), 'utf8');
const load = (src) => import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'));

test('the browser table has every route, each with the same method and path, and no body schema', async () => {
  const { EDIT_ROUTES: browser, EDIT_RELAY_PATHS } = await load(browserRoutesSource(source, repo));
  assert.deepEqual(Object.keys(browser), Object.keys(EDIT_ROUTES));
  for (const [key, route] of Object.entries(EDIT_ROUTES)) {
    assert.equal(browser[key].method, route.method, key);
    assert.equal(browser[key].path, route.path, key);
    assert.equal(browser[key].fields, null, key);
    assert.equal(browser[key].when, null, key);
  }
  assert.ok(EDIT_RELAY_PATHS.lipSync, 'the rest of the module is untouched');
});

test('a field list with commas, brackets and nested calls is cut whole', async () => {
  const src = [
    "function route(method, path, fields = null, when = null) { return { method, path, fields, when }; }",
    "export const EDIT_ROUTES = {",
    "  a: route('POST', 'a', { 'x?': ['one', 'two)'], y: { z: f(1, 2) } }, 'pull'),",
    "  b: route('GET', '/deck/b'),",
    "};",
    "function f() {}",
  ].join('\n');
  const { EDIT_ROUTES: r } = await load(browserRoutesSource(src, repo));
  assert.deepEqual(r.a, { method: 'POST', path: 'a', fields: null, when: null });
  assert.deepEqual(r.b, { method: 'GET', path: '/deck/b', fields: null, when: null });
});

test('the keys to shorten are table keys, and the browser names each only through EDIT_ROUTES', () => {
  const keys = editRouteProps(repo);
  assert.ok(keys.length > 100, `${keys.length} keys`);
  for (const k of keys) assert.ok(Object.hasOwn(EDIT_ROUTES, k), k);
  // nothing in the browser code looks a route up by a computed name
  const engine = readFileSync(path.join(repo, 'src/core/editor-connection.js'), 'utf8');
  assert.doesNotMatch(engine, /EDIT_ROUTES\[/);
});
