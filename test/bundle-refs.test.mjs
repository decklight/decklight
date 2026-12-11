// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// A bundle reads a deck's markup the way a browser does (#1095): a stylesheet
// link is one whatever order its attributes are in, a srcset's pictures and an
// SVG <image href> are carried, and every relative reference still left in the
// file is named, so a bundle that is not one file says so.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers.mjs';
import {
  formatSrcset, inlinePictureRefs, inlineStyle, isLocalRef, parseSrcset, relativeRefs, stylesheetLinks, themeLink,
} from '../cli/bundle-refs.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(here, '..', 'cli/decklight.mjs');
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');

// ── the readers ─────────────────────────────────────────────────────────────

test('a stylesheet link is found whatever order and quoting its attributes have', () => {
  const html = [
    '<link rel="stylesheet" href="a.css">',
    '<link href="b.css" rel="stylesheet">',
    "<link href='c.css' data-x=1 rel='stylesheet'>",
    '<link href=d.css rel=stylesheet>',
    '<link rel="stylesheet preload" href="e.css">',
    '<link rel="STYLESHEET" href="f.css">',
  ].join('\n');
  assert.deepEqual(stylesheetLinks(html).map((l) => l.href), ['a.css', 'b.css', 'c.css', 'd.css', 'e.css', 'f.css']);
});

test('what is not an applied stylesheet link is not one', () => {
  const html = [
    '<link rel="icon" href="i.png">',
    '<link rel="alternate stylesheet" href="alt.css">',
    '<link rel="stylesheet">',
    '<!-- <link rel="stylesheet" href="commented.css"> -->',
    '<script>const s = \'<link rel="stylesheet" href="in-a-string.css">\';</script>',
  ].join('\n');
  assert.deepEqual(stylesheetLinks(html), []);
});

test('the theme link is the stylesheet link into themes/, with its name, the tag as written', () => {
  const tag = '<link href="../themes/eclipse.css" rel="stylesheet">';
  const html = `<link href="dist/decklight.css" rel="stylesheet">${tag}`;
  const t = themeLink(html);
  assert.equal(t.name, 'eclipse');
  assert.equal(t.href, '../themes/eclipse.css');
  assert.equal(t.tag, tag);
  assert.equal(themeLink('<link rel="stylesheet" href="dist/decklight.css">'), null);
});

test('a srcset reads as its candidates, and writes back the same', () => {
  assert.deepEqual(parseSrcset('a.png 1x, b.png 2x'), [{ url: 'a.png', descriptor: '1x' }, { url: 'b.png', descriptor: '2x' }]);
  assert.deepEqual(parseSrcset('a.png, b.png 640w'), [{ url: 'a.png', descriptor: '' }, { url: 'b.png', descriptor: '640w' }]);
  // with no space a comma is part of the URL, as a browser reads it
  assert.deepEqual(parseSrcset('a.png,b.png 640w'), [{ url: 'a.png,b.png', descriptor: '640w' }]);
  assert.deepEqual(parseSrcset('data:image/png;base64,AAAA 1x').map((c) => c.url), ['data:image/png;base64,AAAA']);
  assert.equal(formatSrcset(parseSrcset(' a.png  1x ,b.png 2x ')), 'a.png 1x, b.png 2x');
});

test('a srcset and an SVG <image href> are inlined; what is missing is reported and left', () => {
  const html = '<img srcset="a.png 1x, gone.png 2x, https://x.test/c.png 3x" alt="">'
    + '<svg><image href="s.png"/><image xlink:href=\'t.png\'/><image href="#frag"/></svg>';
  const missing = [];
  const out = inlinePictureRefs(html, (u) => (u === 'gone.png' ? null : `data:,${u}`), (u) => missing.push(u));
  assert.equal(out, '<img srcset="data:,a.png 1x, gone.png 2x, https://x.test/c.png 3x" alt="">'
    + '<svg><image href="data:,s.png"/><image xlink:href=\'data:,t.png\'/><image href="#frag"/></svg>');
  assert.deepEqual(missing, ['gone.png']);
});

test('a local reference is one a bundle would have to carry', () => {
  for (const u of ['a.png', './a.png', '../x/a.png', 'dir/a b.png']) assert.equal(isLocalRef(u), true, u);
  for (const u of ['', '#top', '//cdn.test/a.js', 'https://x.test', 'data:,x', 'mailto:a@b.test', 'blob:x']) assert.equal(isLocalRef(u), false, u);
});

test('every relative reference left is found once, from attributes, srcset and CSS, never from a script', () => {
  const html = '<style>.a{background:url("bg.png")} @import "more.css";</style>'
    + '<a href="appendix.pdf">x</a><a href="#top">top</a><a href="https://x.test">x</a>'
    + '<video src="clip.mp4" poster="poster.png"></video>'
    + '<img srcset="data:,a 1x, big.png 2x"><img src="data:,x">'
    + '<div style="background-image: url(tile.png)"></div>'
    + '<svg><image href="pic.png"/></svg><a href="appendix.pdf">again</a>'
    + '<script>el.src = "code.png"; const s = \'<img src="in-a-string.png">\';</script>';
  assert.deepEqual(relativeRefs(html),
    ['bg.png', 'more.css', 'appendix.pdf', 'clip.mp4', 'poster.png', 'big.png', 'tile.png', 'pic.png']);
  assert.deepEqual(relativeRefs('<img src="data:,x"><a href="#a">a</a>'), []);
});

// ── the command ─────────────────────────────────────────────────────────────

function bundleDeck(t, links, body = '') {
  const dir = tmp('bundle-refs', t);
  mkdirSync(path.join(dir, 'pics'));
  writeFileSync(path.join(dir, 'extra.css'), '.extra-rule { color: red }\n');
  for (const n of ['a', 'b', 'svg']) writeFileSync(path.join(dir, 'pics', `${n}.png`), PNG);
  const file = path.join(dir, 'talk.html');
  writeFileSync(file, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title>\n${links}\n</head><body>`
    + `<div class="decklight"><section><h1>Bundle me</h1>${body}</section></div>`
    + '<script src="dist/decklight.js"></script><script>Decklight.init({});</script></body></html>');
  const out = path.join(dir, 'out.html');
  const r = spawnSync(process.execPath, [CLI, 'bundle', file, '-o', out], { encoding: 'utf8', cwd: dir });
  return { r, html: r.status === 0 ? readFileSync(out, 'utf8') : '' };
}

for (const [order, links] of [
  ['rel before href', '<link rel="stylesheet" href="dist/decklight.css">\n<link rel="stylesheet" href="themes/eclipse.css">\n<link rel="stylesheet" href="extra.css">'],
  ['href before rel', '<link href="dist/decklight.css" rel="stylesheet">\n<link href="themes/eclipse.css" rel="stylesheet">\n<link href="extra.css" rel="stylesheet">'],
]) {
  test(`bundle inlines all three stylesheets with ${order}, and says nothing is left`, (t) => {
    const { r, html } = bundleDeck(t, links);
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(html, /<link\b[^>]*stylesheet/i, 'no stylesheet link is left');
    assert.match(html, /<style data-theme="eclipse">/, 'the theme');
    assert.match(html, /\.extra-rule \{ color: red \}/, 'the deck\'s own stylesheet');
    assert.doesNotMatch(r.stdout, /relative reference/, 'none left means no notice');
  });
}

test('bundle carries a srcset and an SVG <image>, and names what it leaves outside', (t) => {
  const { r, html } = bundleDeck(t,
    '<link href="dist/decklight.css" rel="stylesheet"><link href="themes/eclipse.css" rel="stylesheet">',
    '<img srcset="pics/a.png 1x, pics/b.png 2x" alt=""><svg><image href="pics/svg.png"/></svg>'
    + '<a href="appendix.pdf">appendix</a><section data-background-video="clip.mp4"></section>');
  assert.equal(r.status, 0, r.stderr);
  assert.match(html, /srcset="data:image\/png;base64,[^ ]+ 1x, data:image\/png;base64,[^ ]+ 2x"/);
  assert.match(html, /<image href="data:image\/png;base64,/);
  assert.match(r.stdout, /1 relative reference\(s\) stay outside the bundle[^\n]*\n\s+appendix\.pdf/);
  assert.equal(r.stdout.match(/clip\.mp4/g)?.length, 1, 'the background video is named once, by its own notice');
});

// ── a stylesheet's media ────────────────────────────────────────────────────

test('an inlined stylesheet keeps its media, and one without media gets none', () => {
  assert.equal(inlineStyle('a{}', 'print'), '<style media="print">\na{}\n</style>');
  assert.equal(inlineStyle('a{}'), '<style>\na{}\n</style>');
  assert.equal(inlineStyle('a{}', 'screen and (min-width: 1px), "x"'), '<style media="screen and (min-width: 1px), &quot;x&quot;">\na{}\n</style>');
  assert.deepEqual(stylesheetLinks('<link media=print href="p.css" rel="stylesheet"><link rel="stylesheet" href="s.css">')
    .map((l) => l.media), ['print', null]);
});

test('bundle keeps a print stylesheet print-only', (t) => {
  const dir = tmp('bundle-refs', t);
  writeFileSync(path.join(dir, 'print.css'), '.print-rule { color: black }\n');
  writeFileSync(path.join(dir, 'screen.css'), '.screen-rule { color: red }\n');
  const file = path.join(dir, 'talk.html');
  writeFileSync(file, '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title>'
    + '<link href="dist/decklight.css" rel="stylesheet"><link href="themes/eclipse.css" rel="stylesheet">'
    + '<link rel="stylesheet" href="print.css" media="print"><link rel="stylesheet" href="screen.css"></head><body>'
    + '<div class="decklight"><section><h1>One</h1></section></div>'
    + '<script src="dist/decklight.js"></script><script>Decklight.init({});</script></body></html>');
  const out = path.join(dir, 'out.html');
  const r = spawnSync(process.execPath, [CLI, 'bundle', file, '-o', out], { encoding: 'utf8', cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  const html = readFileSync(out, 'utf8');
  assert.match(html, /<style media="print">\n\.print-rule/);
  assert.match(html, /<style>\n\.screen-rule/);
});
