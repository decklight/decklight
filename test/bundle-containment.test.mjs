// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// A bundle carries only the deck's own files (SPEC PRESENTING_OUTPUT). Every
// read site in cli/bundle.mjs goes through one containment check: a reference
// that leaves the deck's folder, or names a hidden file, stops the bundle with
// the reference and its slide named, and writes nothing. `--allow-outside`
// is the one way to widen it, and only from the command line.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers.mjs';
import { containment, hiddenSegment, leavesFolder, placeOf } from '../cli/bundle-contain.mjs';
import { staticFindings } from '../cli/check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const CLI = path.join(ROOT, 'cli/decklight.mjs');

const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const doc = (body, head = '') => `<!doctype html><html><head><title>t</title>${head}</head><body>${body}</body></html>`;
const slides = (...inner) => `<div class="decklight">${inner.map((s) => `<section>${s}</section>`).join('')}</div>`;

/**
 * A folder laid out as `base/deck/` (the deck's folder) with files beside it
 * in `base/` the deck must never carry, and `base/shared/` for --allow-outside.
 */
function layout(t) {
  const base = tmp('bundle-containment', t);
  const deck = path.join(base, 'deck');
  mkdirSync(path.join(deck, 'assets'), { recursive: true });
  mkdirSync(path.join(base, 'shared'));
  mkdirSync(path.join(base, 'other'));
  writeFileSync(path.join(base, 'x.png'), PNG);
  writeFileSync(path.join(base, 'x.css'), '.outside { color: red }');
  writeFileSync(path.join(base, 'x.cast'), '{"version":2,"width":80,"height":24}\n');
  writeFileSync(path.join(base, 'take.json'), '{"slides":[{"file":"slide-01.m4a"}]}');
  writeFileSync(path.join(base, 'shared', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(path.join(base, 'shared', '.hidden.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(path.join(base, 'other', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(path.join(deck, 'assets', 'ok.png'), PNG);
  writeFileSync(path.join(deck, '.env'), 'NOT=deck-material');
  return { base, deck };
}

function bundle(deckDir, html, args = [], { name = 'talk.html' } = {}) {
  const file = path.join(deckDir, name);
  writeFileSync(file, html);
  const out = path.join(deckDir, 'out.html');
  rmSync(out, { force: true });
  const r = spawnSync(process.execPath, [CLI, 'bundle', file, '-o', out, ...args], { encoding: 'utf8', cwd: deckDir });
  return { ...r, out, wrote: existsSync(out) };
}

/** Refused: a non-zero exit, no file, and a message naming the reference (and where it is). */
function refused(r, ref, where = null) {
  assert.notEqual(r.status, 0, `expected a refusal for ${ref}; stdout:\n${r.stdout}`);
  assert.equal(r.wrote, false, 'nothing is written');
  assert.ok(r.stderr.includes(JSON.stringify(ref)), `the message names ${ref}:\n${r.stderr}`);
  if (where) assert.ok(r.stderr.includes(where), `the message says ${where}:\n${r.stderr}`);
}

// ── the reference forms ─────────────────────────────────────────────────────

test('a srcset picture or an SVG <image> one folder up is refused like an <img> (#1095)', (t) => {
  const { deck } = layout(t);
  refused(bundle(deck, doc(slides('<img srcset="assets/ok.png 1x, ../x.png 2x" alt="">'))), '../x.png');
  refused(bundle(deck, doc(slides('<svg><image href="../x.png"/></svg>'))), '../x.png');
});

test('an <img> one folder up is refused, naming the reference and the slide', (t) => {
  const { deck } = layout(t);
  const r = bundle(deck, doc(slides('<h2>One</h2>', '<img src="../x.png" alt="">')));
  refused(r, '../x.png', 'on slide 2');
  assert.match(r.stderr, /outside the deck's folder/);
  assert.match(r.stderr, /--allow-outside/);
});

test('an absolute path is refused', (t) => {
  const { base, deck } = layout(t);
  const abs = path.join(base, 'x.png');
  refused(bundle(deck, doc(slides(`<img src="${abs}" alt="">`))), abs, 'on slide 1');
  if (existsSync('/etc/hosts')) refused(bundle(deck, doc(slides('<img src="/etc/hosts" alt="">'))), '/etc/hosts');
});

test('a stylesheet that climbs out through a subfolder is refused, and said to be in the head', (t) => {
  const { deck } = layout(t);
  refused(bundle(deck, doc(slides('<h2>One</h2>'), '<link rel="stylesheet" href="assets/../../x.css">')),
    'assets/../../x.css', "in the deck's head");
});

test('a symlink inside the folder that points outside it is refused', (t) => {
  const { base, deck } = layout(t);
  symlinkSync(path.join(base, 'x.png'), path.join(deck, 'assets', 'inner.png'));
  refused(bundle(deck, doc(slides('<img src="assets/inner.png" alt="">'))), 'assets/inner.png');
});

test('a hidden file in the deck\'s own folder is refused', (t) => {
  const { deck } = layout(t);
  const r = bundle(deck, doc(slides('<img src=".env" alt="">')));
  refused(r, '.env', 'on slide 1');
  assert.match(r.stderr, /hidden file or folder \(\.env\)/);
});

test('a symlink inside the folder to a hidden file inside it is refused', (t) => {
  const { deck } = layout(t);
  symlinkSync(path.join(deck, '.env'), path.join(deck, 'assets', 'env.png'));
  refused(bundle(deck, doc(slides('<img src="assets/env.png" alt="">'))), 'assets/env.png');
});

// ── each read site ──────────────────────────────────────────────────────────

test('a data-cast outside the folder is refused', (t) => {
  const { deck } = layout(t);
  refused(bundle(deck, doc(slides('<div class="terminal" data-cast="../x.cast"></div>'))), '../x.cast', 'on slide 1');
});

test('a narration manifest outside the folder is refused', (t) => {
  const { deck } = layout(t);
  const config = { narration: { files: [{ label: 'Cloud', manifest: '../take.json' }] } };
  refused(bundle(deck, doc(slides('<h2>One</h2>')
    + `<script type="application/json" data-decklight-config>${JSON.stringify(config)}</script>`)), '../take.json');
});

test('a background image and a background poster outside the folder are refused', (t) => {
  const { deck } = layout(t);
  refused(bundle(deck, doc(slides('<h2>One</h2>', '<h2>Two</h2>').replace(/<section>(?=<h2>Two)/, '<section data-background-image="../x.png">'))),
    '../x.png', 'on slide 2');
  refused(bundle(deck, doc(slides('<h2>One</h2>').replace('<section>', '<section data-background-video="v.mp4" data-background-poster="../x.png">'))),
    '../x.png', 'on slide 1');
});

test('a merged deck: a playlist module outside the folder is refused, and so is an asset a module inside it reaches out for', (t) => {
  const { base, deck } = layout(t);
  writeFileSync(path.join(base, 'b.html'), doc(slides('<h2>B</h2>')));
  const playlist = (href) => `<script>const PLAYLIST = { modules: [{ title: 'A', href: 'talk.html' }, { title: 'B', href: '${href}' }] };</script>`;
  refused(bundle(deck, doc(slides('<h2>A</h2>') + playlist('../b.html')), ['--all']), '../b.html');

  mkdirSync(path.join(deck, 'part'));
  writeFileSync(path.join(deck, 'part', 'b.html'), doc(slides('<img src="../../x.png" alt="">')));
  // the module's ../../x.png is rebased onto the first deck's folder: ../x.png
  refused(bundle(deck, doc(slides('<h2>A</h2>') + playlist('part/b.html')), ['--all']), '../x.png', 'on slide 2');
});

test('narration sidecars and audio from a folder outside the deck are refused', (t) => {
  const { base, deck } = layout(t);
  mkdirSync(path.join(base, 'voices'));
  writeFileSync(path.join(base, 'voices', 'slide-01.visemes.json'), '{"v":1,"cues":[]}');
  const config = { narration: { files: [{ label: 'Me', dir: '../voices' }] } };
  const html = doc(slides('<h2>One</h2>') + `<script type="application/json" data-decklight-config>${JSON.stringify(config)}</script>`);
  refused(bundle(deck, html), '../voices');
});

test('a theme that is not a theme file outside the deck is refused', (t) => {
  const { base, deck } = layout(t);
  // themes/eclipse.css by name, the outside x.css in fact
  mkdirSync(path.join(deck, 'themes'));
  symlinkSync(path.join(base, 'x.css'), path.join(deck, 'themes', 'eclipse.css'));
  refused(bundle(deck, doc(slides('<h2>One</h2>'), '<link rel="stylesheet" href="themes/eclipse.css">')), 'themes/eclipse.css', "in the deck's head");
});

// ── what still bundles ──────────────────────────────────────────────────────

test('a deck that links the runtime from the installed package still bundles', (t) => {
  const { deck } = layout(t);
  // a deck as data: the runtime and theme are answered by this install
  const r = bundle(deck, doc(slides('<h2>One</h2>', '<img src="assets/ok.png" alt="">')));
  assert.equal(r.status, 0, r.stderr);
  assert.match(readFileSync(r.out, 'utf8'), /data:image\/png;base64,/);
  // and one that names the package through a node_modules link, as an install does
  mkdirSync(path.join(deck, 'node_modules'));
  symlinkSync(ROOT, path.join(deck, 'node_modules', 'decklight'), 'dir');
  const linked = bundle(deck, doc(slides('<h2>One</h2>'),
    '<link rel="stylesheet" href="node_modules/decklight/dist/decklight.css">'
    + '<link rel="stylesheet" href="node_modules/decklight/themes/eclipse.css">')
    + '<script src="node_modules/decklight/dist/decklight.js"></script><script>Decklight.init()</script>');
  assert.equal(linked.status, 0, linked.stderr);
});

test('a deck beside the package\'s dist/ and themes/, the way demo/ links them, still bundles', (t) => {
  const deck = path.join(ROOT, 'demo');
  const out = path.join(tmp('bundle-containment-demo', t), 'intro.html');
  const r = spawnSync(process.execPath, [CLI, 'bundle', path.join(deck, 'intro.html'), '-o', out], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('a deck one folder below its project\'s own dist/ and themes/ still bundles, and carries nothing else from there', (t) => {
  const { base, deck } = layout(t);
  mkdirSync(path.join(base, 'dist'));
  mkdirSync(path.join(base, 'themes'));
  for (const f of ['decklight.js', 'decklight.css']) writeFileSync(path.join(base, 'dist', f), readFileSync(path.join(ROOT, 'dist', f)));
  writeFileSync(path.join(base, 'themes', 'aurora.css'), readFileSync(path.join(ROOT, 'themes', 'aurora.css')));
  const head = '<link rel="stylesheet" href="../dist/decklight.css"><link rel="stylesheet" href="../themes/aurora.css">';
  const boot = '<script src="../dist/decklight.js"></script><script>Decklight.init()</script>';
  const r = bundle(deck, doc(slides('<h2>One</h2>'), head) + boot);
  assert.equal(r.status, 0, r.stderr);
  writeFileSync(path.join(base, 'dist', 'notes.css'), '.x{}');
  refused(bundle(deck, doc(slides('<h2>One</h2>'), head + '<link rel="stylesheet" href="../dist/notes.css">') + boot), '../dist/notes.css');
});

test('a file merely NAMED like the runtime is carried only from the folder above the deck, never from anywhere on the disk', (t) => {
  const { base, deck } = layout(t);
  // a project laid out as base/project/talk/ beside an unrelated base/elsewhere/
  const project = path.join(base, 'project');
  const talk = path.join(project, 'talk');
  const elsewhere = path.join(base, 'elsewhere');
  mkdirSync(path.join(talk, 'assets'), { recursive: true });
  mkdirSync(path.join(elsewhere, 'themes'), { recursive: true });
  writeFileSync(path.join(elsewhere, 'decklight.css'), '.not-the-runtime{}');
  writeFileSync(path.join(elsewhere, 'themes', 'aurora.css'), '.not-a-theme{}');
  const inside = containment(talk);
  assert.equal(inside('../../elsewhere/decklight.css').ok, false, 'two folders up is not the project');
  assert.equal(inside('../../elsewhere/themes/aurora.css').ok, false);
  assert.equal(inside(path.join(elsewhere, 'decklight.css')).ok, false, 'an absolute path never counts as the project\'s copy');
  refused(bundle(talk, doc(slides('<h2>One</h2>'), '<link rel="stylesheet" href="../../elsewhere/decklight.css">')), '../../elsewhere/decklight.css');
  assert.ok(deck, 'layout made');
});

test('--allow-outside ../shared lets ../shared/logo.svg through, and nothing else', (t) => {
  const { deck } = layout(t);
  const ok = bundle(deck, doc(slides('<img src="../shared/logo.svg" alt="">')), ['--allow-outside', '../shared']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(readFileSync(ok.out, 'utf8'), /data:image\/svg\+xml;base64,/);

  refused(bundle(deck, doc(slides('<img src="../shared/logo.svg" alt="">'))), '../shared/logo.svg');
  refused(bundle(deck, doc(slides('<img src="../other/logo.svg" alt="">')), ['--allow-outside', '../shared']), '../other/logo.svg');
  refused(bundle(deck, doc(slides('<img src="../x.png" alt="">')), ['--allow-outside', '../shared']), '../x.png');
  refused(bundle(deck, doc(slides('<img src="../shared/.hidden.svg" alt="">')), ['--allow-outside', '../shared']), '../shared/.hidden.svg');
});

test('--allow-outside refuses a folder that is not there', (t) => {
  const { deck } = layout(t);
  const r = bundle(deck, doc(slides('<h2>One</h2>')), ['--allow-outside', '../nowhere']);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /--allow-outside: no such folder/);
});

// ── the helper and decklight check ──────────────────────────────────────────

test('containment: inside, outside, hidden, and the shipped runtime', (t) => {
  const { base, deck } = layout(t);
  const inside = containment(deck);
  assert.equal(inside('assets/ok.png').ok, true);
  assert.equal(inside('assets/missing.png').ok, true, 'nothing on disk is nothing to read: the caller says it is missing');
  assert.equal(inside('../x.png').ok, false);
  assert.equal(inside(path.join(base, 'x.png')).ok, false);
  assert.equal(inside('.env').ok, false);
  assert.equal(inside(path.relative(deck, path.join(ROOT, 'dist', 'decklight.css'))).ok, existsSync(path.join(ROOT, 'dist', 'decklight.css')));
  assert.equal(containment(deck, { roots: [path.join(base, 'shared')] })('../shared/logo.svg').ok, true);
  assert.equal(hiddenSegment('a/../b/.git/config'), '.git');
  assert.equal(hiddenSegment('./a/../b.png'), null);
});

test('placeOf names the slide or the head', () => {
  const html = doc(slides('<p>a</p>', '<img src="x.png">'), '<link rel="stylesheet" href="s.css">');
  assert.equal(placeOf(html, 'x.png'), ' on slide 2');
  assert.equal(placeOf(html, 's.css'), " in the deck's head");
  assert.equal(placeOf(html, 'absent.png'), '');
});

test('decklight check warns about a reference that leaves the folder', () => {
  const html = doc(slides('<img src="../x.png" alt="">', '<img src="assets/ok.png" alt=""><div class="terminal" data-cast="/etc/x.cast"></div>'),
    '<link rel="stylesheet" href="../dist/decklight.css"><link rel="stylesheet" href="../themes/eclipse.css">')
    + '<script src="../dist/decklight.js"></script>';
  const found = staticFindings(html, { dir: '/deck', exists: () => true }).filter((f) => f.rule === 'asset-outside-deck');
  assert.deepEqual(found.map((f) => [f.level, f.slide]), [['warn', 1], ['warn', 2]]);
  assert.match(found[0].message, /\.\.\/x\.png/);
  assert.match(found[1].message, /\/etc\/x\.cast/);
  assert.equal(leavesFolder('.env'), 'it names a hidden file or folder (.env)');
  assert.equal(leavesFolder('assets/a.png'), null);
  assert.equal(leavesFolder('../dist/decklight.js'), null, 'the runtime a linked deck names');
});
