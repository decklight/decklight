// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// staticFiles and the edge of the served folder.
//
// What a request reads is held to the folder by where the read LANDS, not
// only by the path it asked for: a symlink inside the folder that leads out
// of it is refused like any other path outside, one that stays inside still
// serves, and a deck folder that is itself reached through a symlink (/var
// is /private/var on a Mac) still serves. A decoded backslash or NUL is
// refused on every platform, so the dotfile rule cannot be stepped around by
// a separator only one platform's `resolve` honours.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rmTemp } from './helpers.mjs';

import { staticFiles } from '../cli/serve.mjs';
import { listenLoadablePort } from '../cli/port-conflict.mjs';

/** A fresh temp dir, removed after the test. */
function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => rmTemp(dir));
  return dir;
}

/** Serve `root` (and only it) on a free port. */
async function serve(t, root, opts) {
  const files = staticFiles(root, opts);
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!files(req, res, url)) { res.writeHead(405); res.end(); }
  });
  await listenLoadablePort(server);
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

/** Make a symlink, or skip the test where the platform will not (Windows without the privilege). */
function linkOrSkip(t, target, link, type) {
  try { fs.symlinkSync(target, link, type); return true; }
  catch (e) { t.skip(`cannot create a symlink here (${e.code})`); return false; }
}

const SECRET = 'not-for-the-deck';

/** A served root holding a deck, plus a sibling folder outside it with a secret in it. */
function layout(t) {
  const base = tempDir(t, 'decklight-static-');
  const root = path.join(base, 'deck');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(root, 'deck.html'), '<!doctype html><title>d</title>');
  fs.writeFileSync(path.join(outside, 'known_hosts'), SECRET);
  fs.writeFileSync(path.join(outside, 'secret.json'), JSON.stringify({ SECRET }));
  return { root, outside };
}

async function refused(r) {
  assert.ok(r.status === 403 || r.status === 404, `expected a refusal, got ${r.status}`);
  assert.ok(!(await r.text()).includes(SECRET), 'the refusal must not carry the file');
}

test('a symlinked folder that leads out of the root is refused', async (t) => {
  const { root, outside } = layout(t);
  if (!linkOrSkip(t, outside, path.join(root, 'k'), 'dir')) return;
  const base = await serve(t, root);
  await refused(await fetch(`${base}/k/known_hosts`));
  await refused(await fetch(`${base}/k/secret.json`));
});

test('the same, in no-trust mode (known types only)', async (t) => {
  const { root, outside } = layout(t);
  if (!linkOrSkip(t, outside, path.join(root, 'k'), 'dir')) return;
  const base = await serve(t, root, { knownTypesOnly: true });
  await refused(await fetch(`${base}/k/secret.json`));
});

test('a symlinked file that leads out of the root is refused', async (t) => {
  const { root, outside } = layout(t);
  if (!linkOrSkip(t, path.join(outside, 'secret.json'), path.join(root, 'data.json'), 'file')) return;
  const base = await serve(t, root);
  await refused(await fetch(`${base}/data.json`));
});

test('a symlink that stays inside the root still serves its target', async (t) => {
  const { root } = layout(t);
  fs.mkdirSync(path.join(root, 'media'));
  fs.writeFileSync(path.join(root, 'media', 'clip.json'), '{"ok":true}');
  if (!linkOrSkip(t, path.join(root, 'media'), path.join(root, 'alias'), 'dir')) return;
  fs.symlinkSync(path.join(root, 'media', 'clip.json'), path.join(root, 'clip.json'), 'file');
  const base = await serve(t, root);
  for (const p of ['/alias/clip.json', '/clip.json']) {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.status, 200, p);
    assert.equal(await r.text(), '{"ok":true}');
  }
});

test('a symlink inside the root that lands on a dotfile is refused', async (t) => {
  const { root } = layout(t);
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, '.git', 'config'), SECRET);
  if (!linkOrSkip(t, path.join(root, '.git'), path.join(root, 'g'), 'dir')) return;
  const base = await serve(t, root);
  await refused(await fetch(`${base}/g/config`));
});

test('a deck folder reached through a symlink (/var → /private/var) still serves', async (t) => {
  const { root } = layout(t);
  const alias = path.join(path.dirname(root), 'via-link');
  if (!linkOrSkip(t, root, alias, 'dir')) return;
  const base = await serve(t, alias, { index: '/deck.html' });
  for (const p of ['/', '/deck.html']) {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.status, 200, p);
    assert.match(await r.text(), /<title>d<\/title>/);
  }
});

test('the system temp folder, symlinked or not, serves its decks', async (t) => {
  // os.tmpdir() is under /var on a Mac, which is /private/var: the case
  // open.mjs resolves for the deck path, served here with the root as given.
  const { root } = layout(t);
  const base = await serve(t, root);
  const r = await fetch(`${base}/deck.html`);
  assert.equal(r.status, 200);
});

// The backslash cases need no symlink and run on every platform: on Windows
// `\` would be a separator past the dotfile check, elsewhere it would be part
// of a file name. Either way it is refused.
test('an encoded backslash or NUL in the path is refused on every platform', async (t) => {
  const { root } = layout(t);
  fs.writeFileSync(path.join(root, '.env'), SECRET);
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, '.git', 'config'), SECRET);
  fs.mkdirSync(path.join(root, 'a'));
  fs.mkdirSync(path.join(root, 'x'));
  if (process.platform !== 'win32') {
    // where `\` is an ordinary name character, a file really called this must not serve either
    fs.writeFileSync(path.join(root, 'x\\.env'), SECRET);
  }
  const base = await serve(t, root);
  for (const p of ['/x%5C.env', '/a%5C..%5C.git%5Cconfig', '/x%5c.env', '/deck.html%00', '/deck%00.html']) {
    const r = await fetch(`${base}${p}`);
    assert.equal(r.status, 404, p);
    assert.ok(!(await r.text()).includes(SECRET), p);
  }
  // and the plain dotfile refusals still hold
  for (const p of ['/.env', '/.git/config']) assert.equal((await fetch(`${base}${p}`)).status, 403, p);
});
