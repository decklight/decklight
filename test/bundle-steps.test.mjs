// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `decklight bundle` is a row of steps (#1153), each a function of plain
// values in cli/bundle-*.mjs. These take each one alone: a page or a few
// values in, the page and its notices out, with no deck folder unless the
// step reads files. The command end to end is test/bundle*.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmp } from './helpers.mjs';
import { CommandError } from '../cli/util.mjs';
import { PKG } from '../cli/pkg.mjs';
import { BUNDLE_HELP, parseBundleArgs } from '../cli/bundle-args.mjs';
import { bundleReader, parsePlaylist, playlistNotice, stripPlaylist, titleOf } from '../cli/bundle-source.mjs';
import { findTheme, openOnConfig, requestedThemes, settleThemes, themesLine } from '../cli/bundle-themes.mjs';
import { designsLine, fontsLine, insertPackages } from '../cli/bundle-packages.mjs';
import { embedCasts, inlineImages, inlineScripts, inlineStylesheets } from '../cli/bundle-assets.mjs';
import { narrationManifests, narrationSidecars } from '../cli/bundle-narration.mjs';
import { leftoverNotice, runtimeLine, withBundledMarker } from '../cli/bundle.mjs';

const refused = (fn, re) => assert.throws(fn, (e) => e instanceof CommandError && re.test(e.message));
const reader = (files) => (rel) => {
  if (!(rel in files)) throw new Error(`unexpected read: ${rel}`);
  return files[rel];
};

// ------------------------------------------------------------------ arguments

test('parseBundleArgs: each option lands in its field', () => {
  const o = parseBundleArgs(['deck.html', '-o', 'out.html', '--themes', 'all', '--theme', 'nord',
    '--transform', 'a', '--transform', 'b', '--title', 'T', '--audio', 'opus', '--allow-missing-fonts']);
  assert.deepEqual(o.inputs, ['deck.html']);
  assert.equal(o.outPath, 'out.html');
  assert.equal(o.themesSel, 'all');
  assert.equal(o.openOn, 'nord');
  assert.deepEqual(o.transformNames, ['a', 'b']);
  assert.equal(o.mergedTitle, 'T');
  assert.equal(o.audioChoice, 'opus');
  assert.equal(o.allowMissingFonts, true);
  assert.equal(o.allowMissingSystems, false);
});

test('parseBundleArgs: --audio alone is the recording, --deck implies --sign', () => {
  assert.equal(parseBundleArgs(['d.html', '--audio']).audioChoice, 'original');
  assert.equal(parseBundleArgs(['d.html', '--audio', '--no-audio']).audioChoice, null);
  const o = parseBundleArgs(['d.html', '--deck']);
  assert.equal(o.deckFile, true);
  assert.equal(o.sign, true);
});

test('parseBundleArgs: refuses what it cannot do, in words', () => {
  refused(() => parseBundleArgs(['--sign']), /no deck given/);
  refused(() => parseBundleArgs(['d.html', '--bogus']), /unknown argument: --bogus/);
  refused(() => parseBundleArgs(['a.html', 'b.html', '--all']), /--all takes a single deck/);
  refused(() => parseBundleArgs(['a.html', 'b.html', '--module', '2']), /--module takes a single deck/);
  refused(() => parseBundleArgs(['a.html', '--module', '--all']), /--module takes a chapter/);
  refused(() => parseBundleArgs(['a.html', '--allow-outside', path.join(tmp('steps-none'), 'missing')]), /no such folder/);
});

test('BUNDLE_HELP names the command and its options', () => {
  assert.match(BUNDLE_HELP, /^decklight bundle/);
  for (const flag of ['--themes', '--theme', '--all', '--module', '--audio', '--sign', '--deck', '--languages', '--allow-outside']) {
    assert.ok(BUNDLE_HELP.includes(flag), flag);
  }
});

// ------------------------------------------------------------------ the source

const PLAYLIST_DECK = `<script>
const PLAYLIST = { modules: [
  { title: 'One', href: 'one.html' },
  { title: 'It\\'s two', href: 'two.html' },
] };
Decklight.init({ theme: 'x', playlist: PLAYLIST });
</script>`;

test('parsePlaylist: titles and hrefs, JS escapes undone', () => {
  assert.deepEqual(parsePlaylist(PLAYLIST_DECK), [
    { title: 'One', href: 'one.html' },
    { title: "It's two", href: 'two.html' },
  ]);
  assert.deepEqual(parsePlaylist('<p>no playlist</p>'), []);
});

test('stripPlaylist: the declaration and the init key go, the rest stays', () => {
  const out = stripPlaylist(PLAYLIST_DECK);
  assert.doesNotMatch(out, /PLAYLIST|playlist/);
  assert.match(out, /Decklight\.init\(\{ theme: 'x' \}\)/);
});

test('titleOf: the <title>, without a dev server port; the fallback without one', () => {
  assert.equal(titleOf('<title> Intro (8080 port) </title>', 'f'), 'Intro');
  assert.equal(titleOf('<p>none</p>', 'deck.html'), 'deck.html');
});

test('playlistNotice: names the cross-file links once, and nothing without a playlist', () => {
  assert.equal(playlistNotice('<p>plain</p>'), null);
  const n = playlistNotice(PLAYLIST_DECK + "{ href: 'one.html' }");
  assert.match(n, /^deck has a playlist/);
  assert.equal(n.split('one.html').length - 1, 1);
  assert.match(n, /two\.html/);
});

test('bundleReader: reads inside the deck folder, refuses a file outside it', () => {
  const root = tmp('steps-reader');
  const deckDir = path.join(root, 'deck');
  mkdirSync(deckDir);
  writeFileSync(path.join(deckDir, 'a.css'), 'p{}');
  writeFileSync(path.join(deckDir, 'p.png'), Buffer.from([1, 2, 3]));
  writeFileSync(path.join(root, 'out.css'), 'x');
  const io = bundleReader(deckDir, []);
  assert.equal(io.read('a.css', 'the stylesheet'), 'p{}');
  assert.equal(io.imageDataUri('p.png', 'the image'), 'data:image/png;base64,AQID');
  assert.equal(io.imageDataUri('missing.png', 'the image'), null);
  io.authored = '<link rel="stylesheet" href="../out.css">';
  refused(() => io.read('../out.css', 'the stylesheet'), /the stylesheet "\.\.\/out\.css".* is not bundled/);
  refused(() => io.read('gone.css', 'the stylesheet'), /referenced file not found: gone\.css/);
  // a shared folder named on the command line is the user's choice
  assert.equal(bundleReader(deckDir, [root]).read('../out.css', 'the stylesheet'), 'x');
});

// ------------------------------------------------------------------ themes

const LINKED = '<head><link rel="stylesheet" href="themes/nord.css"></head><body></body>';

test('findTheme: the theme link, whatever order its attributes are in', () => {
  const t = findTheme('<link href="themes/dusk.css" rel="stylesheet">', false);
  assert.equal(t.linkedTheme, 'dusk');
  assert.equal(t.themeHref, 'themes/dusk.css');
  assert.equal(t.ownTheme, false);
});

test('findTheme: a deck as data keeps its own theme; an inline deck is told it is already flat', () => {
  const own = findTheme('<style data-theme="mine">p{}</style>', true);
  assert.equal(own.ownTheme, true);
  assert.equal(own.linkedTheme, null);
  refused(() => findTheme('<style data-theme="mine">p{}</style>', false), /already self-contained/);
  refused(() => findTheme('<p>bare</p>', false), /no theme <link>/);
});

test('requestedThemes: current, a list, or the deck\'s own', () => {
  const base = { html: LINKED, ownTheme: false, linkedTheme: 'nord', themesDir: '/nowhere' };
  const notices = [];
  assert.deepEqual(requestedThemes({ ...base, themesSel: 'current' }, notices), ['nord']);
  assert.deepEqual(requestedThemes({ ...base, themesSel: 'a, b,,c' }, notices), ['a', 'b', 'c']);
  assert.deepEqual(notices, []);
  const own = requestedThemes({ ...base, html: '<style data-theme="mine">', ownTheme: true, themesSel: 'a,b' }, notices);
  assert.deepEqual(own, ['mine']);
  assert.match(notices[0], /--themes ignored/);
});

test('settleThemes: --theme joins the list and opens; a carried name leaves it', () => {
  const none = () => false;
  const notices = [];
  const s = settleThemes({ themeNames: ['nord'], openOn: 'dusk', ownTheme: false, linkedTheme: 'nord', carried: none, sourceHtml: '' }, notices);
  assert.deepEqual(s.themeNames, ['nord', 'dusk']);
  assert.equal(s.activeTheme, 'dusk');
  assert.deepEqual(notices, []);
  const carried = settleThemes({ themeNames: ['nord', 'brand'], openOn: null, ownTheme: false, linkedTheme: 'nord', carried: (n) => n === 'brand', sourceHtml: '' }, notices);
  assert.deepEqual(carried.themeNames, ['nord']);
});

test('settleThemes: a list without the linked theme opens on its first, and says so', () => {
  const notices = [];
  const s = settleThemes({ themeNames: ['a', 'b'], openOn: null, ownTheme: false, linkedTheme: 'nord', carried: () => false, sourceHtml: '' }, notices);
  assert.equal(s.activeTheme, 'a');
  assert.match(notices[0], /linked theme "nord" not in --themes list; "a" is active/);
  refused(() => settleThemes({ themeNames: [], openOn: null, ownTheme: false, linkedTheme: 'x', carried: () => false, sourceHtml: '' }, []), /no themes selected/);
});

test('openOnConfig: --theme is written into the configuration block', () => {
  const cfg = (inner) => `<script type="application/json" data-decklight-config>${inner}</script>`;
  const none = () => false;
  assert.equal(openOnConfig(cfg('{ "theme": "a" }'), null, none), cfg('{ "theme": "a" }'));
  assert.match(openOnConfig(cfg('{ "theme": "a" }'), 'b', none), /"theme": "b"/);
  assert.match(openOnConfig(cfg('{ "x": 1 }'), 'b', none), /\{ "theme": "b", "x": 1 \}/);
  assert.equal(openOnConfig('<p></p>', 'b', none), '<p></p>');
  refused(() => openOnConfig('<p></p>', 'brand', () => true), /no configuration block/);
});

test('themesLine: the one it opens on, then the others, then where each came from', () => {
  const line = themesLine({
    html: '', openOn: null, ownTheme: false, themeNames: ['nord', 'dusk', 'mint'], activeTheme: 'nord',
    markedShippedNames: ['mint'], marked: [{ ref: 'aurora@home', name: 'aurora' }], brandNames: [], systems: [],
    ownThemeFiles: new Set(['dusk']),
  });
  assert.equal(line, '  themes   nord (opens on) · dusk (own file) · mint (marked) · aurora (marked, from home)\n');
});

// ------------------------------------------------------------------ packages

test('designsLine and fontsLine: empty with nothing to say', () => {
  assert.equal(designsLine([], []), '');
  assert.equal(fontsLine([], []), '');
});

test('designsLine and fontsLine: what went in, and what was left out', () => {
  const ds = [{ name: 'acme', version: '1.0', marketplace: 'home', block: { assets: 1, bytes: 2048, templates: 2 } }];
  assert.equal(designsLine(ds, [{ ref: 'other@x' }]),
    '  designs  acme 1.0 (from home) — stylesheet, 1 asset (2.0 KB), 2 templates · other@x — not carried\n');
  const fonts = [{ name: 'inter', version: '4', marketplace: 'home', family: 'Inter', block: { faces: 1, bytes: 1024 } }];
  assert.equal(fontsLine(fonts, []), "  fonts    inter 4 (from home) — 'Inter', 1 face (1.0 KB)\n");
});

test('insertPackages: a stylesheet at the end of <head>, the rest ahead of the first script', () => {
  const html = '<head><title>t</title></head><body><script>run()</script></body>';
  const systems = [{ block: { tags: ['<style id=ds></style>', '<meta id=ds-meta>'] } }];
  const fonts = [{ block: { tags: ['<style id=ff></style>', '<meta id=ff-meta>'] } }];
  const out = insertPackages(html, systems, fonts);
  const at = (s) => out.indexOf(s);
  assert.ok(at('<style id=ds>') < at('</head>') && at('<style id=ff>') < at('</head>'));
  assert.ok(at('<meta id=ds-meta>') < at('<script>run()') && at('<meta id=ff-meta>') < at('<script>run()'));
  assert.equal(insertPackages(html, [], []), html);
});

// ------------------------------------------------------------------ assets

test('inlineStylesheets: a local sheet becomes a <style>, a remote one stays with a notice', () => {
  const notices = [];
  const html = '<link rel="stylesheet" href="a.css"><link rel="stylesheet" href="https://cdn.example/x.css">';
  const out = inlineStylesheets(html, reader({ 'a.css': 'p{color:red}' }), notices);
  assert.equal(out, '<style>\np{color:red}\n</style><link rel="stylesheet" href="https://cdn.example/x.css">');
  assert.deepEqual(notices, ['external stylesheet kept as link: https://cdn.example/x.css']);
  // a print sheet stays print-only once it is inline
  assert.equal(inlineStylesheets('<link rel="stylesheet" media="print" href="p.css">', reader({ 'p.css': 'x' }), []),
    '<style media="print">\nx\n</style>');
});

test('inlineImages: local pictures become data: URIs; a missing one and a video say so', () => {
  const notices = [];
  const uri = (rel) => (rel === 'missing.png' ? null : `data:image/png;base64,${rel}`);
  const html = '<img alt="a" src="a.png"><img src="https://x/y.png"><img src="missing.png">'
    + '<section data-background-image="bg.png" data-background-video="clip.mp4"></section>';
  const out = inlineImages(html, uri, notices);
  assert.match(out, /<img alt="a" src="data:image\/png;base64,a\.png"/);
  assert.match(out, /src="https:\/\/x\/y\.png"/);
  assert.match(out, /data-background-image="data:image\/png;base64,bg\.png"/);
  assert.deepEqual(notices, [
    'image not found, left as-is: missing.png',
    'background video: 1 file(s) stay external — ship next to the bundle:\n    clip.mp4',
  ]);
});

test('inlineScripts: inlined with the runtime mark kept; the editor dropped; a remote one kept', () => {
  const notices = [];
  const html = '<script src="decklight.js" data-decklight-runtime="js"></script>'
    + '<script src="edit.js"></script><script src="//cdn.example/x.js"></script>';
  const out = inlineScripts(html, reader({ 'decklight.js': 'boot()', 'edit.js': '/*! Decklight editor v1 */' }), notices);
  assert.match(out, /^<script data-decklight-runtime="js">\n[^]*boot\(\)[^]*\n<\/script>/);
  assert.doesNotMatch(out, /editor/);
  assert.match(out, /<script src="\/\/cdn\.example\/x\.js"><\/script>$/);
  assert.deepEqual(notices, ['external script kept as src: //cdn.example/x.js']);
});

test('embedCasts: a terminal\'s cast file becomes a JSON block it points at', () => {
  const html = '<div class="terminal big" data-cast="demo.cast"></div><div class="terminal" data-cast-inline="#k"></div>';
  const { html: out, embeds } = embedCasts(html, reader({ 'demo.cast': '{"v":2}' }));
  assert.equal(out, '<div class="terminal big" data-cast-inline="#bundled-cast-1"></div><div class="terminal" data-cast-inline="#k"></div>');
  assert.deepEqual(embeds, ['<script type="application/json" id="bundled-cast-1">\n{"v":2}\n</script>']);
});

// ------------------------------------------------------------------ narration

test('narrationSidecars: each viseme timeline inlines under its stem; videos stay out, said once', () => {
  const deckDir = tmp('steps-narr');
  mkdirSync(path.join(deckDir, 'voices'));
  writeFileSync(path.join(deckDir, 'voices', 'slide-01.visemes.json'), '{"a":1}');
  writeFileSync(path.join(deckDir, 'voices', 'slide-01-02.visemes.json'), '{"b":2}');
  writeFileSync(path.join(deckDir, 'voices', 'slide-01.mp4'), '');
  const io = bundleReader(deckDir, []);
  const notices = [];
  const { embeds, cameraManifests } = narrationSidecars("Decklight.init({ narration: { dir: 'voices' } })",
    { deckDir, chapter: null, inside: io.inside }, notices);
  assert.deepEqual(embeds, [
    '<script type="application/json" data-decklight-visemes="slide-01-02">\n{"b":2}\n</script>',
    '<script type="application/json" data-decklight-visemes="slide-01">\n{"a":1}\n</script>',
  ]);
  assert.equal(cameraManifests.size, 0);
  assert.deepEqual(notices, [
    'character video: 1 slide-NN.mp4 in voices/ stay external — ship the folder next to the bundle',
    'character visemes: inlined 2 timeline(s) (1 slides + 1 [click] beats)',
  ]);
});

test('narrationManifests: a manifest inlines under its path; a missing one is fetched later', () => {
  const deckDir = tmp('steps-manifest');
  writeFileSync(path.join(deckDir, 'track.json'), '{"slides":[]}');
  const io = bundleReader(deckDir, []);
  const notices = [];
  const embeds = narrationManifests("manifest: 'track.json', other: { manifest: 'gone.json' }",
    { deckDir, chapter: null, inside: io.inside, cameraManifests: new Map() }, notices);
  assert.deepEqual(embeds, ['<script type="application/json" data-decklight-voices="track.json">\n{"slides":[]}\n</script>']);
  assert.deepEqual(notices, [
    'narration manifest: gone.json not found — the bundle will fetch it at runtime',
    'narration: inlined 1 voice manifest(s) — the audio stays in its bucket',
  ]);
});

// ------------------------------------------------------------------ finishing

test('leftoverNotice: names each relative reference a notice has not already named', () => {
  const html = '<img src="a.png"><img src="b.png"><img src="data:image/png;base64,x">';
  assert.equal(leftoverNotice(html, ['image not found, left as-is: a.png']),
    '1 relative reference(s) stay outside the bundle; ship them next to it, or they will not load:\n    b.png');
  assert.equal(leftoverNotice('<p>flat</p>', []), null);
});

test('withBundledMarker: the mark goes ahead of the first executable script', () => {
  const html = '<head><script type="application/json">{}</script><script>go()</script></head>';
  const out = withBundledMarker(html);
  assert.ok(out.indexOf('<meta name="decklight-bundled"') < out.indexOf('<script>go()'));
  assert.ok(out.indexOf('<meta name="decklight-bundled"') > out.indexOf('application/json'));
  assert.match(withBundledMarker('<p>no script</p>'), /^<meta name="decklight-bundled" content="">\n<p>/);
});

test('runtimeLine: says where the runtime in the file came from', () => {
  const v = PKG.version;
  assert.equal(runtimeLine(true, new Set()), `  runtime  decklight ${v} — embedded from this install (the source deck carries no runtime)\n`);
  assert.equal(runtimeLine(false, new Set(['decklight.js'])), `  runtime  decklight ${v} — embedded from this install (the source deck links it)\n`);
  assert.equal(runtimeLine(false, new Set()), `  runtime  decklight ${v} — embedded from the source deck's own copy\n`);
});
