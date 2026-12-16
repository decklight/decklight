// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The edit server's editing surface: layout write-back, the undo/redo
// history, git autocommit, and the AI-agent roster. Pure functions are
// tested directly; the HTTP endpoints against a real server on an
// ephemeral port with a throwaway deck.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { chmodSync, renameSync, mkdtempSync, writeFileSync, readFileSync, readdirSync, mkdirSync, existsSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { childEnv, rmTemp, writeFakeBin, stop, homeEnv, have, sessionOf } from './helpers.mjs';
// a request under /deck/ carries the session token, as the deck's own page does
import { sessionFetch as fetch } from './helpers.mjs';

import http from 'node:http';

import {
  upsertNarrationTrack, narrationLiteral, initArgument, configuredTrackDirs,
  setSlideLayout, setSlideTiming, setSlideHidden, setSlideFace, createHistory, undoMeta, STRETCH_MS, gitAutocommit, inGitRepo, STARTER_GITIGNORE, lanAddress,
  removeSlideElement, setSlideElementHtml, setSlideElementBuild, BUILD_EFFECTS, setElementBuildAttrs, ANIMATIONS, setSlideBuildOrder, removeSlideElements, duplicateSlideElements, moveSlideElements,
} from '../cli/edit.mjs';
import { gateRequest, isOwnOrigin, ownHosts, isLoopbackOrigin } from '../cli/serve.mjs';
import { tokenMatches, withSessionMeta, mintSession } from '../cli/session.mjs';
import { AGENTS, detectAgents, agentCommand, setUnrestricted } from '../cli/agents.mjs';
import { zipEntries } from '../tools/zip.mjs';
import { parseReady } from '../cli/banner.mjs';
import { selfCommand } from '../cli/pkg.mjs';
import { resolveGitMode, shouldCommit, commitSubject } from '../cli/git.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The server's entry since `edit` stopped being a dispatcher command: the
// module itself, exactly as `decklight <deck>` spawns it.
const EDIT = path.resolve(here, '../cli/edit.mjs');

const DECK = `<!doctype html>
<html><body>
  <div class="decklight">
    <section>
      <h2>Alpha</h2>
      <ul><li>one</li></ul>
    </section>
    <section data-layout="centered">
      <h2>Beta</h2>
    </section>
  </div>
</body></html>
`;

// ── setSlideLayout: the file is the source of truth ───────────────────────

// ── the recorder's last manual step, removed (PRESENTING) ────────────────
// The recorder writes the files and then asked you to paste a config line into
// the deck by hand. This server already owns the file — notes, layouts, element
// edits all go through applyEdit — so it can take that step too.

const boot = (init) => '<!doctype html><div class="decklight"><section><h1>x</h1></section></div>\n'
  + '<script src="decklight.js"></script>\n<script>' + init + '</script>\n';
/** DECK has no boot call; the narration route needs one to edit. */
const BOOT_DECK = boot;
const initOf = (html) => html.match(/<script>([^<]*)<\/script>/g).pop().replace(/<\/?script>/g, '').trim();
const TRACK = { label: 'Mine', dir: 'voiceover', ext: 'wav', segments: true };

// Shapes captured over HTTP from main at 7f0797e, before the route table.
test('editor route families keep their existing HTTP response shapes', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), '<!doctype html><div class="decklight"><section><h2>Alpha</h2></section><section><h2>Beta</h2></section></div><script src="decklight.js"></script><script>Decklight.init({});</script>');
  const { base } = await startEdit(t, dir, { extraArgs: ['--no-git'] });
  const cases = JSON.parse(readFileSync(path.join(here, 'fixtures/edit-route-wire.json'), 'utf8'));
  for (const { url, body, status, keys, ok } of cases) {
    const res = body ? await post(base, url, body) : await fetch(base + url);
    const result = await res.json();
    assert.deepEqual({ status: res.status, keys: Object.keys(result).sort(), ok: result.ok }, { status, keys, ok }, url);
  }
  const invalid = await post(base, '/deck/edit/element/text', { slide: 'two', index: 0 });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /slide must be integer/);
});

test('the narration config is written into the deck, whatever shape it was in', () => {
  const set = (init) => initOf(upsertNarrationTrack(boot(init), TRACK));
  const want = "narration: { files: [{ label: 'Mine', dir: 'voiceover', ext: 'wav', segments: true }] }";

  // an empty config, and no config at all
  assert.equal(set('Decklight.init({});'), `Decklight.init({ ${want} });`);
  assert.equal(set('Decklight.init();'), `Decklight.init({ ${want} });`);
  // a config with other keys keeps them
  assert.match(set("Decklight.init({ theme: 'midnight' });"), /theme: 'midnight'/);
  // …and the scaffolder's own assigned form
  assert.match(set('const deck = Decklight.init({});'), /^const deck = Decklight/);

  // an existing narration key is EXTENDED, never duplicated and never thrown
  // away — a second voice is exactly when a multi-track deck exists
  const twice = set("Decklight.init({ narration: { files: 'old', ext: 'm4a' }, theme: 'x' });");
  assert.equal(twice.match(/narration:/g).length, 1);
  assert.match(twice, /dir: 'voiceover'/);
  assert.match(twice, /dir: 'old'/, 'the earlier track is kept, as a list entry');
  assert.match(twice, /theme: 'x'/, 'the rest of the config survives');
});

test('the config walker is not fooled by braces and parens inside strings', () => {
  // The reason this is a walker and not a regex. Both of these are things a
  // real deck contains, and a bracket-counting regex reads them as structure —
  // which would splice the config into the middle of somebody's title.
  const set = (init) => initOf(upsertNarrationTrack(boot(init), TRACK));
  assert.match(set("Decklight.init({ title: 'Acme (Inc)' });"), /title: 'Acme \(Inc\)'/);
  assert.match(set("Decklight.init({ title: 'a } b' });"), /title: 'a \} b'/);
  // a `narration:` nested inside another key is not this object's key
  const nested = set("Decklight.init({ character: { narration: 1 }, theme: 'x' });");
  assert.match(nested, /character: \{ narration: 1 \}/, 'the nested key is left alone');
  assert.match(nested, /narration: \{ files: \[\{ label: 'Mine'/, 'and a real top-level one is added');
});

test('the config walker is not fooled by comments either', () => {
  // A commented-out earlier track is exactly what an author leaves behind, and
  // a walker that skips strings but not comments FINDS that key: the splice
  // lands inside the comment, the UI says ✓, and the deck plays nothing.
  const set = (init) => initOf(upsertNarrationTrack(boot(init), TRACK));
  const REAL = /narration: \{ files: \[\{ label: 'Mine'/;

  const block = set("Decklight.init({ theme: 'x', /* narration: { files: 'old' }, */ });");
  assert.match(block, /\/\* narration: \{ files: 'old' \}, \*\//, 'the comment is left exactly as written');
  assert.match(block, REAL, 'the real key is added OUTSIDE it');
  const line = set("Decklight.init({\n  theme: 'x',\n  // narration: { files: 'old' },\n});");
  assert.match(line, /\/\/ narration: \{ files: 'old' \},/, 'the line comment survives');
  assert.match(line, REAL);

  // an unbalanced ')' in a comment must not end the init argument early —
  // a splice into a truncated span lands mid-expression and corrupts the deck
  const paren = set("Decklight.init({ theme: 'x' /* ) */ });");
  assert.match(paren, REAL);
  assert.match(paren, /\/\* \) \*\//, 'the comment is untouched');

  // and a key SUFFIX is not the key: the old prefix guard matched ^ at every
  // slice, so `mynarration:` was found at its own `n`
  const suffix = set("Decklight.init({ mynarration: 1, theme: 'x' });");
  assert.match(suffix, /mynarration: 1/, 'the impostor key is left alone');
  assert.match(suffix, REAL, 'the real key is added beside it');
});

test('a config built outside the init call is refused, never guessed at', () => {
  // `const cfg = {…}; Decklight.init(cfg)` has nothing at the call site to
  // edit. Guessing which `cfg`, in which scope, is how an editor corrupts a
  // file — so this returns null and the card keeps printing the line.
  assert.equal(upsertNarrationTrack(boot('const cfg = { theme: 1 }; Decklight.init(cfg);'), TRACK), null);
  assert.equal(upsertNarrationTrack(boot('Decklight.init(window.CFG);'), TRACK), null);
  // and a deck with no boot call at all
  assert.equal(upsertNarrationTrack('<div class="decklight"></div>', TRACK), null);
  assert.equal(initArgument('<div class="decklight"></div>'), null);
});

test('the literal reads as a person would have typed it', () => {
  // It lands in someone's source file and stays there — JSON.stringify's
  // double quotes and missing spaces would look like a machine had been in.
  assert.equal(narrationLiteral({ files: 'voiceover', ext: 'wav', segments: true }),
    "{ files: 'voiceover', ext: 'wav', segments: true }");
  assert.equal(narrationLiteral({ files: 'voiceover' }), "{ files: 'voiceover' }");
  // undefined keys are omitted rather than written out
  assert.equal(narrationLiteral({ files: 'a', ext: undefined }), "{ files: 'a' }");
  // …and a quote in a folder name cannot end the string early
  assert.equal(narrationLiteral({ files: "it's" }), "{ files: 'it\\'s' }");
});

test('setSlideLayout writes, replaces, and (for auto) removes data-layout', () => {
  const set = setSlideLayout(DECK, 1, 'split');
  assert.match(set, /<section data-layout="split">\s*<h2>Alpha<\/h2>/);

  const replaced = setSlideLayout(DECK, 2, 'top');
  assert.match(replaced, /<section data-layout="top">\s*<h2>Beta<\/h2>/);
  assert.doesNotMatch(replaced, /centered/);

  const removed = setSlideLayout(DECK, 2, 'auto');
  assert.match(removed, /<section>\s*<h2>Beta<\/h2>/);

  // single-quoted attributes are an author's prerogative
  const single = setSlideLayout(DECK.replace('data-layout="centered"', "data-layout='centered'"), 2, 'pinned');
  assert.match(single, /<section data-layout="pinned">/);
});

test('setSlideLayout is exact about its inputs', () => {
  assert.throws(() => setSlideLayout(DECK, 3, 'top'), /no slide 3 \(deck has 2\)/);
  assert.throws(() => setSlideLayout(DECK, 1, 'sideways'), /unknown layout/);
  // idempotence: same layout in → identical file out (the server skips the write)
  assert.equal(setSlideLayout(DECK, 2, 'centered'), DECK);
});

// ── element edit mode (#112): remove / replace content / build effect ─────

test('removeSlideElement deletes the element at its raw child index (title included)', () => {
  const removed = removeSlideElement(DECK, 1, 0); // index 0 is <h2>Alpha</h2>
  assert.doesNotMatch(removed, /Alpha/);
  assert.match(removed, /<section>\s*<ul><li>one<\/li><\/ul>\s*<\/section>/);

  assert.throws(() => removeSlideElement(DECK, 1, 5), /no element at index 5/);
});

test('setSlideElementHtml replaces just that element\'s outerHTML', () => {
  const edited = setSlideElementHtml(DECK, 1, 0, '<h2>Renamed</h2>');
  assert.match(edited, /<section>\s*<h2>Renamed<\/h2>\s*<ul>/);
  assert.doesNotMatch(edited, /Alpha/);
});

test('setSlideElementBuild writes data-build, "none" is a real value, null strips the attribute', () => {
  const withFade = setSlideElementBuild(DECK, 1, 0, 'fade-up');
  assert.match(withFade, /<h2 data-build="fade-up">Alpha<\/h2>/);

  // 'none' is a real, explicit build step — distinct from having no attribute
  const withNone = setSlideElementBuild(DECK, 1, 0, 'none');
  assert.match(withNone, /<h2 data-build="none">Alpha<\/h2>/);

  // switching effects replaces, it doesn't accumulate
  const switched = setSlideElementBuild(withFade, 1, 0, 'zoom');
  assert.match(switched, /<h2 data-build="zoom">Alpha<\/h2>/);
  assert.equal((switched.match(/data-build/g) || []).length, 1);

  // null is "remove effect": the attribute disappears entirely
  const stripped = setSlideElementBuild(withFade, 1, 0, null);
  assert.match(stripped, /<h2>Alpha<\/h2>/);
  assert.doesNotMatch(stripped, /data-build/);

  assert.throws(() => setSlideElementBuild(DECK, 1, 0, 'sideways'), /unknown build effect/);
  assert.ok(BUILD_EFFECTS.includes('none') && BUILD_EFFECTS.length === 8);
});

test('setSlideElementBuild replaces and removes a bare data-build (the default build), never adds a second', () => {
  const deck = '<div class="decklight">\n<section>\n  <h2>T</h2>\n  <ul data-build class="tight">\n    <li>a</li>\n  </ul>\n</section>\n</div>';
  const zoomed = setSlideElementBuild(deck, 1, 1, 'zoom');
  assert.match(zoomed, /<ul data-build="zoom" class="tight">/);
  assert.equal((zoomed.match(/data-build/g) || []).length, 1);
  const removed = setSlideElementBuild(deck, 1, 1, null);
  assert.match(removed, /<ul class="tight">/);
  assert.doesNotMatch(removed, /data-build/);
  // a single-quoted one keeps its quote, where it stands
  assert.match(setSlideElementBuild(deck.replace('data-build class', "data-build='fade' class"), 1, 1, 'pop'), /<ul data-build='pop' class="tight">/);
});

test('setElementBuildAttrs: effect, stay, self and animate, each written where it stands and left alone when not given', () => {
  const deck = '<div class="decklight">\n<section>\n  <h2>T</h2>\n  <ul data-build class="tight">\n    <li>a</li>\n    <li>b</li>\n  </ul>\n</section>\n</div>';
  // the whole list at once, and its first point there from the start: bare attributes
  const once = setElementBuildAttrs(deck, 1, 1, { self: true });
  assert.match(once, /<ul data-build class="tight" data-build-self>/);
  const stays = setElementBuildAttrs(once, 1, 1, { path: [0], tag: 'li', stay: true });
  assert.match(stays, /<li data-build-stay>a<\/li>/);
  // each field left out is left alone
  const zoomed = setElementBuildAttrs(stays, 1, 1, { effect: 'zoom' });
  assert.match(zoomed, /<ul data-build="zoom" class="tight" data-build-self>/);
  assert.match(zoomed, /<li data-build-stay>a<\/li>/);
  // '' is the bare default, false and null take each off
  const back = setElementBuildAttrs(zoomed, 1, 1, { effect: '', self: false });
  assert.match(back, /<ul data-build class="tight">/);
  assert.match(setElementBuildAttrs(back, 1, 1, { path: [0], tag: 'li', stay: false }), /<li>a<\/li>/);
  // a step added to a block with none, and taken off
  const added = setElementBuildAttrs(deck, 1, 0, { effect: 'fade' });
  assert.match(added, /<h2 data-build="fade">T<\/h2>/);
  assert.match(setElementBuildAttrs(added, 1, 0, { effect: null }), /<h2>T<\/h2>/);
  // the looping animations are the vocabulary's
  assert.deepEqual(ANIMATIONS, ['pulse', 'float', 'shake', 'spin', 'blink', 'bounce', 'swing', 'glow', 'breathe']);
  const pulsing = setElementBuildAttrs(deck, 1, 0, { animate: 'pulse' });
  assert.match(pulsing, /<h2 data-animate="pulse">T<\/h2>/);
  assert.match(setElementBuildAttrs(pulsing, 1, 0, { animate: null }), /<h2>T<\/h2>/);
  // closed names and values
  assert.throws(() => setElementBuildAttrs(deck, 1, 0, { effect: 'sideways' }), /unknown build effect/);
  assert.throws(() => setElementBuildAttrs(deck, 1, 0, { animate: 'wobble' }), /unknown animation/);
  assert.throws(() => setElementBuildAttrs(deck, 1, 0, { stay: 'yes' }), /true or false/);
  assert.throws(() => setElementBuildAttrs(deck, 1, 0, {}), /nothing to set/);
  assert.throws(() => setElementBuildAttrs(deck, 1, 1, { path: [0], tag: 'p', stay: true }), (e) => e.code === 'STALE');
});

test('setElementBuildAttrs: a stroke drawn in stages, at a pace, and back to one draw', () => {
  const deck = '<div class="decklight">\n<section>\n  <svg data-build="draw" viewBox="0 0 100 10">\n    <path d="M0 5H100"/>\n  </svg>\n</section>\n</div>';
  const staged = setElementBuildAttrs(deck, 1, 0, { path: [0], tag: 'path', drawStops: '0.333 0.667 1', drawSpeed: 400 });
  assert.match(staged, /<path d="M0 5H100" data-draw-stops="0.333 0.667 1" data-draw-speed="400"\/>/);
  assert.match(setElementBuildAttrs(staged, 1, 0, { path: [0], tag: 'path', drawStops: null, drawSpeed: null }), /<path d="M0 5H100"\/>/);
  for (const bad of ['0.5 0.4 1', '0.5', '0 1', 'a b', '']) assert.throws(() => setElementBuildAttrs(deck, 1, 0, { path: [0], drawStops: bad }), /fractions of its length/, bad);
  assert.throws(() => setElementBuildAttrs(deck, 1, 0, { path: [0], drawSpeed: 1 }), /path units a second/);
});

test('setSlideBuildOrder stamps every step with its click, ties sharing a key, and leaves nothing when it is the file\'s own order', async () => {
  const { buildClicks, parseTree } = await import('../cli/check.mjs');
  const deck = '<div class="decklight">\n<section>\n  <h2>T</h2>\n  <ul data-build>\n    <li>a</li>\n    <li>b</li>\n    <li>c</li>\n  </ul>\n  <img data-build src="p.png" alt="">\n</section>\n</div>';
  const li = (i) => ({ index: 1, path: [i], tag: 'li' });
  const pic = { index: 2, tag: 'img' };
  // c first, then a with the picture, then b: three clicks
  const { html, orders } = setSlideBuildOrder(deck, 1, [[li(2)], [li(0), pic], [li(1)]]);
  assert.match(html, /<li data-build-order="2">a<\/li>\n {4}<li data-build-order="3">b<\/li>\n {4}<li data-build-order="1">c<\/li>/);
  assert.match(html, /<img data-build src="p.png" alt="" data-build-order="2">/);
  assert.deepEqual(orders.map((o) => o.order), ['1', '2', '2', '3']);
  assert.equal(html.indexOf('<h2>T</h2>') > 0 && html.replace(/ data-build-order="\d"/g, '') === deck, true, 'nothing else moved');
  // decklight check counts the clicks the panel arranged
  const section = html.slice(html.indexOf('<section>'), html.indexOf('</section>') + 10);
  assert.equal(buildClicks(parseTree(section)), 3);
  // the file's own order again: every key taken off, the deck as it was
  const back = setSlideBuildOrder(html, 1, [[li(0)], [li(1)], [li(2)], [pic]]);
  assert.equal(back.html, deck);
  assert.ok(back.orders.every((o) => o.order === null));
  // a code block's three line steps take three keys: what follows it counts on from there
  const code = '<div class="decklight">\n<section>\n  <pre data-lines="1|2|3"><code>a\nb\nc</code></pre>\n  <p data-build>x</p>\n</section>\n</div>';
  const before = setSlideBuildOrder(code, 1, [[{ index: 1, tag: 'p' }], [{ index: 0, tag: 'pre', count: 3 }]]);
  assert.match(before.html, /<p data-build data-build-order="1">x<\/p>/);
  assert.match(before.html, /<pre data-lines="1\|2\|3" data-build-order="2">/);
  const after = setSlideBuildOrder(code, 1, [[{ index: 0, tag: 'pre', count: 3 }], [{ index: 1, tag: 'p' }]]);
  assert.equal(after.html, code, 'as written: nothing stamped');
  // refused: a node named twice, an empty click, a path the file does not have
  assert.throws(() => setSlideBuildOrder(deck, 1, [[li(0)], [li(0)]]), /named twice/);
  assert.throws(() => setSlideBuildOrder(deck, 1, [[li(0)], []]), /groups are lists/);
  assert.throws(() => setSlideBuildOrder(deck, 1, [[{ index: 1, path: [7] }]]), (e) => e.code === 'STALE');
});

test('setSlideBuildOrder ties two rows of a table that builds: one key on both, the rest renumbered, one click fewer', async () => {
  const { buildClicks, parseTree } = await import('../cli/check.mjs');
  const deck = '<div class="decklight">\n<section>\n  <table data-build>\n    <thead><tr><th>Risk</th><th>Bound</th></tr></thead>\n    <tbody>\n'
    + '      <tr><td>Tools fail</td><td>Retry</td></tr>\n      <tr><td>Models guess</td><td>Schema</td></tr>\n'
    + '      <tr><td>Loops repeat</td><td>Limit</td></tr>\n      <tr><td>Costs grow</td><td>Cap</td></tr>\n    </tbody>\n  </table>\n'
    + '  <aside class="notes">Intro. [click] Tools and models. [click] Loops. [click] Costs.</aside>\n</section>\n</div>';
  const tr = (i) => ({ index: 0, path: [1, i], tag: 'tr' });
  // the second row dropped onto the first (Arrive with the one before)
  const { html, orders } = setSlideBuildOrder(deck, 1, [[tr(0), tr(1)], [tr(2)], [tr(3)]]);
  assert.deepEqual(orders.map((o) => o.order), ['1', '1', '2', '3']);
  assert.match(html, /<tr data-build-order="1"><td>Tools fail[^\n]*\n {6}<tr data-build-order="1"><td>Models guess[^\n]*\n {6}<tr data-build-order="2">[^\n]*\n {6}<tr data-build-order="3">/);
  assert.equal(html.replace(/ data-build-order="\d"/g, ''), deck, 'nothing else changed');
  // check counts the tied rows as one click, and the three beats agree with it
  const section = html.slice(html.indexOf('<section>'), html.indexOf('</section>') + 10);
  assert.equal(buildClicks(parseTree(section)), 3);
  const { staticFindings } = await import('../cli/check.mjs');
  assert.ok(!staticFindings(`<!doctype html><html><body>${html}</body></html>`, {}).some((f) => f.rule === 'clicks-vs-builds'), 'no clicks-vs-builds once tied');
  assert.ok(staticFindings(`<!doctype html><html><body>${deck}</body></html>`, {}).some((f) => f.rule === 'clicks-vs-builds'), 'the untied table is one click over its beats');
  // On its own click: the file's own order again, every key off
  assert.equal(setSlideBuildOrder(html, 1, [[tr(0)], [tr(1)], [tr(2)], [tr(3)]]).html, deck);
});

test('setSlideElementBuild writes to a nested node: a point of a list, not the list', () => {
  const deck = '<div class="decklight">\n<section>\n  <h2>T</h2>\n  <ul data-build>\n    <li>a</li>\n    <li>b</li>\n  </ul>\n</section>\n</div>';
  const pointed = setSlideElementBuild(deck, 1, 1, 'zoom', { path: [1], tag: 'li' });
  assert.match(pointed, /<ul data-build>\n {4}<li>a<\/li>\n {4}<li data-build="zoom">b<\/li>/);
  assert.match(setSlideElementBuild(pointed, 1, 1, null, { path: [1], tag: 'li' }), /<ul data-build>\n {4}<li>a<\/li>\n {4}<li>b<\/li>/);
  // the page saw another tag there: stale, not a guess
  assert.throws(() => setSlideElementBuild(deck, 1, 1, 'zoom', { path: [1], tag: 'p' }), (e) => e.code === 'STALE');
  assert.throws(() => setSlideElementBuild(deck, 1, 1, 'zoom', { path: [5] }), (e) => e.code === 'STALE');
});

// ── the history: one stack for every mutation, independent of git ─────────

test('history: record/undo/redo round-trips, external edits are never lost', () => {
  const h = createHistory();
  assert.equal(h.undo('v1'), null, 'empty stack says so');

  h.record('v1'); // v1 → v2
  h.record('v2'); // v2 → v3
  assert.deepEqual(h.counts(), { undo: 2, redo: 0 });

  assert.equal(h.undo('v3'), 'v2');
  assert.equal(h.undo('v2'), 'v1');
  assert.deepEqual(h.counts(), { undo: 0, redo: 2 });
  assert.equal(h.redo('v1'), 'v2');

  // an edit made OUTSIDE the server between undo and redo rides the redo
  // stack instead of vanishing: whatever was current goes on the other side
  assert.equal(h.undo('v2-external'), 'v1');
  assert.equal(h.redo('v1'), 'v2-external');

  // a new edit clears the future
  h.record('v2');
  assert.deepEqual(h.counts(), { undo: 2, redo: 0 });
});

test('history is capped — the oldest snapshots fall off, not the newest', () => {
  const h = createHistory(3);
  for (const v of ['a', 'b', 'c', 'd']) h.record(v);
  assert.deepEqual(h.counts(), { undo: 3, redo: 0 });
  assert.equal(h.undo('e'), 'd');
  assert.equal(h.undo('d'), 'c');
  assert.equal(h.undo('c'), 'b'); // 'a' fell off
  assert.equal(h.undo('b'), null);
});

test('history: every entry says what it was and where, for the undo to say it', () => {
  const h = createHistory(200, { describe: () => ({ what: 'layout', slide: 4 }) });
  assert.equal(h.next('undo'), null, 'nothing yet');
  h.record('v1');
  h.record('v2', { what: "Claude Code's edit", slide: null });
  assert.deepEqual(h.next('undo'), { what: "Claude Code's edit", slide: null });
  h.undo('v3');
  assert.deepEqual(h.next('undo'), { what: 'layout', slide: 4 });
  assert.deepEqual(h.next('redo'), { what: "Claude Code's edit", slide: null }, 'redo says what it puts back');
});

test('history: a stretch of note typing is one undo, back to before it began', () => {
  let t = 0;
  const h = createHistory(200, { clock: () => t });
  const notes = { what: 'notes', slide: 2, stretch: 'notes:2:page' };
  h.record('a', notes, 'ab');
  t += 500; h.record('ab', notes, 'abc');
  t += 500; h.record('abc', notes, 'abcd');
  assert.deepEqual(h.counts(), { undo: 1, redo: 0 });
  assert.equal(h.undo('abcd'), 'a', 'the whole stretch, in one step');
  // broken by another slide, by a pause past the window, or by a write in between
  h.record('a', notes, 'ab');
  h.record('ab', { ...notes, stretch: 'notes:3:page', slide: 3 }, 'abX');
  t += 500; h.record('abX', notes, 'abXc');
  assert.equal(h.counts().undo, 3);
  t += STRETCH_MS + 1; h.record('abXc', notes, 'abXcd');
  assert.equal(h.counts().undo, 4);
  t += 500; h.record('changed outside', notes, 'abXcde');
  assert.equal(h.counts().undo, 5, 'the file moved under it: a new step');
});

test('undoMeta names the write by its route and its slide, and the notes stretch by slide and page', () => {
  assert.deepEqual(undoMeta('/deck/edit/slide/notes', JSON.stringify({ slide: 7, text: 'x', from: 'p1' })),
    { what: 'notes', slide: 7, stretch: 'notes:7:p1' });
  assert.deepEqual(undoMeta('/deck/edit/element/content', JSON.stringify({ slide: 2, index: 0 })), { what: 'text edit', slide: 2 });
  assert.deepEqual(undoMeta('/deck/edit/theme', JSON.stringify({ theme: 'nord' })), { what: 'theme', slide: null });
  assert.deepEqual(undoMeta('/deck/edit/slide/layout', 'not json'), { what: 'layout', slide: null });
});

// ── the agent roster ───────────────────────────────────────────────────────

test('the big three are in the roster — claude, codex, and bob are non-negotiable', () => {
  for (const name of ['claude', 'codex', 'bob']) {
    assert.ok(AGENTS.some((a) => a.name === name), `${name} missing from the roster`);
  }
});

test('detectAgents reports only what the machine can run, in preference order', () => {
  assert.deepEqual(detectAgents({ hasBin: () => false }), []);
  const all = detectAgents({ hasBin: () => true });
  assert.deepEqual(all.slice(0, 3).map((a) => a.name), ['claude', 'codex', 'bob']);

  const some = detectAgents({ hasBin: (bin) => bin === 'codex' });
  assert.deepEqual(some.map((a) => a.name), ['codex']);
});

test('agentCommand builds each agent\'s headless one-shot invocation', () => {
  // The command as written, not as this machine would spawn it: on Windows
  // spawnSpec answers with where the agent is installed (`C:\\…\\claude.exe`),
  // which made this pass or fail by what the machine running it has on PATH.
  const bare = () => null;
  const claude = agentCommand('claude', 'center slide 2', 'deck.html', { hasBin: () => true, spec: bare });
  assert.equal(claude.bin, 'claude');
  assert.equal(claude.args[0], '-p');
  assert.match(claude.args[1], /deck\.html/, 'the prompt names the file');
  assert.match(claude.args[1], /center slide 2/, 'the prompt carries the instruction');
  assert.deepEqual(claude.args.slice(2),
    ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash(npx decklight:*)', 'Bash(npx decklight@latest:*)', 'Bash(decklight:*)', '--output-format', 'stream-json', '--verbose'],
    'acceptEdits, decklight\'s own CLI in the shell, and the stream that narrates the run');
  // "this slide" means the one on screen: the prompt names it, and says the
  // commit is decklight's — an agent started by A never calls the route
  const here = agentCommand('claude', 'add a basic svg on this slide', 'deck.html', { hasBin: () => true, spec: bare, slide: 2 });
  assert.match(here.args[1], /The presenter is on slide 2, the second top-level <section>/);
  assert.match(here.args[1], /do not call the commit route/);
  assert.match(here.args[1], /name a slide by its title, or by a few words describing it when it has none, never by its number/, 'the summary is the subject');
  assert.doesNotMatch(claude.args[1], /The presenter is on slide/, 'no slide, no sentence');

  // a folder outside the project the job must read: claude is given it, and only it
  const skill = agentCommand('claude', 'migrate', 'deck.html', { hasBin: () => true, spec: bare, dirs: ['/home/me/.decklight/skills/acme-migrate'] });
  assert.deepEqual(skill.args.slice(skill.args.indexOf('--add-dir'), skill.args.indexOf('--add-dir') + 2), ['--add-dir', '/home/me/.decklight/skills/acme-migrate']);
  assert.ok(!claude.args.includes('--add-dir'), 'no dirs, no --add-dir');

  const codex = agentCommand('codex', 'x', 'deck.html', { hasBin: () => true, spec: bare });
  assert.deepEqual(codex.args.slice(0, 3), ['exec', '--sandbox', 'workspace-write'], 'its workspace sandbox, never more');

  // bob has no mode that asks first: it runs only once allowed to run without asking
  const home = mkdtempSync(path.join(tmpdir(), 'decklight-edit-home-'));
  try {
    assert.equal(agentCommand('bob', 'x', 'deck.html', { hasBin: () => true, spec: bare, home }), null);
    setUnrestricted('bob', true, home);
    const bob = agentCommand('bob', 'x', 'deck.html', { hasBin: () => true, spec: bare, home });
    assert.equal(bob.args[0], '-p');
    assert.ok(bob.args.includes('--accept-license'), 'bob must not hang on the license prompt');
  } finally { rmTemp(home); }

  // no name → the first detected agent; nothing detected → null
  assert.equal(agentCommand(undefined, 'x', 'd', { hasBin: () => true, spec: bare }).name, 'claude');
  assert.equal(agentCommand('claude', 'x', 'd', { hasBin: () => false }), null);
  assert.equal(agentCommand('sideways', 'x', 'd', { hasBin: () => true, spec: bare }), null);
});

// ── git: the durable record ────────────────────────────────────────────────

/**
 * A temp directory, and the children living in it, cleaned up in that order.
 *
 * The order is the point. `tmp(t)` runs before `startEdit`, so its cleanup hook
 * is registered first and runs first — removing the directory while the server
 * still has it as a cwd. POSIX unlinks it anyway; Windows locks it and the
 * teardown fails EBUSY on a test that passed (26 of them, on the first Windows
 * run to get this far). So the servers are tracked and killed HERE, before the
 * directory goes, and rmTemp retries what a lingering handle still holds.
 */

const kids = new Set();
const gone = (child) => new Promise((done) => {
  if (child.exitCode !== null || child.signalCode !== null) return done();
  const t = setTimeout(done, 5000);
  child.on('exit', () => { clearTimeout(t); done(); });
});

const tmp = (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'decklight-edit-'));
  t.after(async () => {
    await Promise.all([...kids].map((c) => stop(c)));
    await Promise.all([...kids].map(gone));
    kids.clear();
    rmTemp(dir);
  });
  return dir;
};
const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

test('gitAutocommit commits the deck only when it changed', (t) => {
  const dir = tmp(t);
  git(['init', '-q'], dir);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);

  assert.equal(gitAutocommit(deck, dir), true, 'first sight of the deck is a commit');
  assert.equal(gitAutocommit(deck, dir), false, 'unchanged deck, no commit');
  writeFileSync(deck, DECK + '<!-- more -->');
  assert.equal(gitAutocommit(deck, dir), true);
  assert.equal(git(['rev-list', '--count', 'HEAD'], dir), '2');
  assert.match(git(['log', '-1', '--format=%s'], dir), /decklight: autosave deck\.html/);

  // …and with it the review sidecar, when asked and when it is there: a
  // resolve the author pressed R for reaches the reviewer by the deck's push
  const side = path.join(dir, 'deck.review.jsonl');
  assert.equal(gitAutocommit(deck, dir, 'k', { also: [side] }), false, 'a sidecar that does not exist is not a change');
  writeFileSync(side, '{"op":"resolve","re":"yc9lhw"}\n');
  assert.equal(gitAutocommit(deck, dir, 'resolve one', { also: [side] }), true, 'a sidecar-only change is a commit');
  assert.match(git(['show', '--stat', '--format=', 'HEAD'], dir), /deck\.review\.jsonl/);
  assert.doesNotMatch(git(['status', '--porcelain'], dir), /review\.jsonl/, 'it is committed, not left behind');
  // the deck's path is the commit's; another file beside it is nobody's business
  writeFileSync(path.join(dir, 'unrelated.txt'), 'x');
  assert.equal(gitAutocommit(deck, dir, 'k', { also: [side] }), false);
  assert.match(git(['status', '--porcelain'], dir), /unrelated\.txt/, 'an unrelated file was swept in');
});

test('inGitRepo tells a work tree from a plain directory', (t) => {
  const dir = tmp(t);
  assert.equal(inGitRepo(dir), false);
  git(['init', '-q'], dir);
  assert.equal(inGitRepo(dir), true);
});

// ── the HTTP surface, against a real server ────────────────────────────────

async function startEdit(t, dir, { extraArgs = [], env = {} } = {}) {
  const child = spawn(process.execPath, [EDIT, 'deck.html', '--port', '0', ...extraArgs], {
    cwd: dir,
    // childEnv, not a spread: Windows spells it `Path`, so `{...process.env,
    // PATH: dir}` hands the child BOTH and the narrowing silently does nothing.
    env: childEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  kids.add(child);
  child.on('exit', () => kids.delete(child));
  t.after(() => stop(child));
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  const base = await new Promise((resolve, reject) => {
    const scan = setInterval(() => {
      const m = out.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) { clearInterval(scan); clearTimeout(bell); resolve(`http://127.0.0.1:${m[1]}`); }
    }, 25);
    child.on('exit', () => { clearInterval(scan); clearTimeout(bell); reject(new Error('edit exited early:\n' + out)); });
    const bell = setTimeout(() => { clearInterval(scan); reject(new Error('timeout waiting for edit server:\n' + out)); }, 10000);
  });
  /**
   * Wait for a line the server prints AFTER the URL.
   *
   * `base` resolves on the loopback URL, which is the first thing printed —
   * so a test that immediately reads the log for anything printed after it is
   * racing the server's own stdout. That race took a PR out of the merge queue
   * despite passing locally and on the PR head.
   */
  const waitFor = (re, ms = 5000) => new Promise((resolve, reject) => {
    const scan = setInterval(() => {
      const m = out.match(re);
      if (m) { clearInterval(scan); clearTimeout(bell); resolve(m); }
    }, 25);
    const bell = setTimeout(() => {
      clearInterval(scan);
      reject(new Error(`timed out waiting for ${re}\n${out}`));
    }, ms);
  });

  return { child, base, log: () => out, waitFor };
}

/**
 * A POST on a socket of its own.
 *
 * `fetch` pools connections per origin, so two requests fired together can
 * share one socket and run in sequence — which is not what a test about
 * CONCURRENT requests means, and it failed on CI exactly that way while
 * passing locally. node:http with `agent: false` opens a new connection every
 * time, so "at the same time" means it.
 */
const rawPost = async (base, ep, body) => { const token = await sessionOf(base); return new Promise((resolve, reject) => {
  const u = new URL(base + ep);
  const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST', agent: false,
    headers: { 'x-decklight-token': token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) } },
    (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
  req.on('error', reject);
  req.end(body === undefined ? undefined : JSON.stringify(body));
}); };

const post = (base, ep, body) => fetch(base + ep, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

test('a project skill older than this install is named at startup, with the refresh to run', async (t) => {
  // The agent that reads .claude/skills/decklight reads whatever decklight
  // wrote it — and one written before 0.9.0 teaches `decklight author` and
  // routes that moved. The agent cannot know; the server can.
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  mkdirSync(path.join(dir, '.claude', 'skills', 'decklight'), { recursive: true });
  writeFileSync(path.join(dir, '.claude', 'skills', 'decklight', 'SKILL.md'), '---\nname: decklight\n---\n<!-- decklight skill 0.8.1 -->\nold');
  writeFileSync(path.join(dir, 'AGENTS.md'), '# notes\n\n<!-- decklight:skill -->\n## Decklight decks\nold\n<!-- decklight:skill -->\n');
  const { log } = await startEdit(t, dir, { env: { PATH: dir } });
  await new Promise((r) => setTimeout(r, 300));
  assert.match(log(), /skill: \.claude\/skills\/decklight\/SKILL\.md \(v0\.8\.1\), AGENTS\.md \(before 0\.9\.0\) — older than this install/, 'both are named, with what they are');
  assert.match(log(), /run decklight skills/, 'and the fix');
});

test('under the banner the stale skill is one short row: the file, its version, and the command to type', async (t) => {
  // Found by hand: the row ended "an agent reads an old contract; decklight
  // skills", and the command read as part of the remark.
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  mkdirSync(path.join(dir, '.claude', 'skills', 'decklight'), { recursive: true });
  writeFileSync(path.join(dir, '.claude', 'skills', 'decklight', 'SKILL.md'), '---\nname: decklight\n---\n<!-- decklight skill 0.1.0 -->\nold');
  const { log } = await startEdit(t, dir, { env: { PATH: dir, DECKLIGHT_BANNER: '1' } });
  await new Promise((r) => setTimeout(r, 300));
  const fact = log().split('\n').map(parseReady).find((f) => f?.key === 'skill');
  assert.ok(fact, 'no skill row');
  assert.equal(fact.mark, 'warn');
  assert.match(fact.text, /^SKILL\.md v0\.1\.0, older than \d+\.\d+\.\d+ · run: (npx )?decklight skills$/);
});

test('the command to type is npx decklight in a project that installed it, plain decklight otherwise', (t) => {
  const pkg = tmp(t);
  writeFileSync(path.join(pkg, 'package.json'), '{}');
  const project = tmp(t);
  mkdirSync(path.join(project, 'node_modules'), { recursive: true });
  // a junction on Windows: it needs no admin, and `ln -s` there copies the folder
  symlinkSync(pkg, path.join(project, 'node_modules', 'decklight'), process.platform === 'win32' ? 'junction' : 'dir');
  mkdirSync(path.join(project, 'talks', 'q3'), { recursive: true });
  assert.equal(selfCommand(project, pkg), 'npx decklight', 'the project itself');
  assert.equal(selfCommand(path.join(project, 'talks', 'q3'), pkg), 'npx decklight', 'a folder inside it');
  assert.equal(selfCommand(tmp(t), pkg), 'decklight', 'anywhere else: global or linked, so on PATH');
  assert.equal(selfCommand(project, tmp(t)), 'decklight', 'a project whose decklight is another install');
});

test('a deck carrying code in the runtime\'s place is named at startup as not decklight\'s, not as an upgrade', async (t) => {
  // An embedded runtime is decklight's when its bytes are a known build (this
  // install's or a published one: an older release is named with the upgrade
  // to run, cli/audit.mjs). Bytes that are neither are no version of anything,
  // so the line says what they are and offers no upgrade.
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK.replace('</body>', '<script data-decklight-runtime="js">var Decklight = { init() {} }</script>\n</body>'));
  const { log } = await startEdit(t, dir, { env: { PATH: dir } });
  await new Promise((r) => setTimeout(r, 300));
  assert.match(log(), /runtime: deck\.html carries code that is not decklight's in place of its runtime/, 'what it is is named');
  assert.doesNotMatch(log(), /decklight upgrade deck\.html/, 'and it is not called a version to bring up to date');
});

test('a deck that is data, or links the runtime, gets no runtime warning', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DATA_DECK({ decklight: '0.9.0', theme: 'aurora' }));
  const { log } = await startEdit(t, dir, { env: { PATH: dir } });
  await new Promise((r) => setTimeout(r, 300));
  assert.doesNotMatch(log(), /runtime:/, 'nothing to upgrade, nothing said');
});

test('the lock: locked, no edit route writes; the ping and the channel say so; unlock lifts it', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DATA_DECK({ decklight: '0.9.0', theme: 'aurora' }));
  const before = readFileSync(deck, 'utf8');
  const { base } = await startEdit(t, dir);
  const ping = async () => (await (await fetch(base + '/deck/ping')).json());
  assert.equal((await ping()).noTrust, false, 'write mode says so');
  assert.equal((await ping()).locked, false, 'and starts unlocked');

  // the channel hears the lock turn
  const events = [];
  const es = await fetch(base + '/deck/events');
  const reader = es.body.getReader();
  const pump = (async () => {
    try { for (;;) { const { value, done } = await reader.read(); if (done) break; events.push(new TextDecoder().decode(value)); } }
    catch { /* terminated with the server */ }
  })();
  t.after(() => reader.cancel().catch(() => {}));

  const lock = await (await post(base, '/deck/edit/lock', { locked: true })).json();
  assert.equal(lock.ok, true);
  assert.equal(lock.locked, true);
  assert.equal((await ping()).locked, true);
  const refused = await post(base, '/deck/edit/slide/notes', { slide: 1, text: 'should not land' });
  assert.equal(refused.status, 423);
  assert.match((await refused.json()).error, /deck is locked/);
  assert.equal(readFileSync(deck, 'utf8'), before, 'nothing was written');
  const op = await post(base, '/deck/edit/slide', { op: 'duplicate', slide: 1 });
  assert.equal(op.status, 423, 'every edit route, not one');
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(events.join('').includes('event: lock') && events.join('').includes('"locked":true'), 'every open page is told');

  const unlock = await (await post(base, '/deck/edit/lock', { locked: false })).json();
  assert.equal(unlock.locked, false);
  const saved = await post(base, '/deck/edit/slide/notes', { slide: 1, text: 'lands now' });
  assert.equal(saved.status, 200, 'unlocked, the same route writes');
  const bad = await post(base, '/deck/edit/lock', { locked: 'yes' });
  assert.equal(bad.status, 400);
  await reader.cancel().catch(() => {});
  await pump;
});

test('POST /deck/edit/theme writes the deck\'s theme in place: quiet, a theme event to every page, one undo entry', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DATA_DECK({ decklight: '0.9.0', theme: 'aurora' }));
  const { base, log } = await startEdit(t, dir, { env: { PATH: dir } });
  const events = [];
  const es = await fetch(base + '/deck/events');
  const reader = es.body.getReader();
  const pump = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; events.push(new TextDecoder().decode(value)); } } catch { /* closed */ } })();
  t.after(() => reader.cancel().catch(() => {}));
  const r = await post(base, '/deck/edit/theme', { theme: 'paper', quiet: true, from: 'page-1' });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual([j.changed, j.inPlace, j.undo], [true, true, 1]);
  assert.match(readFileSync(deck, 'utf8'), /"theme":\s*"paper"/, 'the configuration block says so');
  await new Promise((res) => setTimeout(res, 300));
  assert.ok(events.join('').includes('event: theme') && events.join('').includes('"theme":"paper"'), 'every open page is told');
  assert.ok(!events.join('').includes('data: {"reload"'), 'and not reloaded');
  assert.match(log(), /theme saved: paper/);
  const same = await (await post(base, '/deck/edit/theme', { theme: 'paper', quiet: true })).json();
  assert.deepEqual([same.changed, same.inPlace], [false, false], 'already the theme: nothing written, nothing sent');
  assert.equal((await post(base, '/deck/edit/theme', { theme: 'not a name' })).status, 400);
  const undo = await (await post(base, '/deck/edit/undo')).json();
  assert.equal(undo.undo, 0, 'one entry, taken back');
  await new Promise((res) => setTimeout(res, 300));
  assert.match(readFileSync(deck, 'utf8'), /"theme":\s*"aurora"/);
  await reader.cancel().catch(() => {});
  await pump;
});

test('layout, undo, and redo write the deck FILE — and share one history', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } }); // PATH=dir: no git, no agents

  const ping = await (await fetch(base + '/deck/ping')).json();
  assert.deepEqual(
    { ok: ping.ok, undo: ping.undo, redo: ping.redo, git: ping.git, agents: ping.agents },
    { ok: true, undo: 0, redo: 0, git: false, agents: [] });

  // layout lands in the file
  let r = await (await post(base, '/deck/edit/slide/layout', { slide: 1, layout: 'split' })).json();
  assert.deepEqual({ changed: r.changed, undo: r.undo }, { changed: true, undo: 1 });
  assert.match(readFileSync(deck, 'utf8'), /<section data-layout="split">/);

  // same layout again: no write, no history entry
  r = await (await post(base, '/deck/edit/slide/layout', { slide: 1, layout: 'split' })).json();
  assert.deepEqual({ changed: r.changed, undo: r.undo }, { changed: false, undo: 1 });

  // notes go on the SAME stack
  await post(base, '/deck/edit/slide/notes', { slide: 1, text: 'hello ⟨CLICK⟩ world' });
  assert.match(readFileSync(deck, 'utf8'), /<aside class="notes">/);

  // undo twice: notes off, then layout off — back to the original file
  r = await (await post(base, '/deck/edit/undo')).json();
  assert.deepEqual({ undo: r.undo, redo: r.redo }, { undo: 1, redo: 1 });
  r = await (await post(base, '/deck/edit/undo')).json();
  assert.deepEqual({ undo: r.undo, redo: r.redo }, { undo: 0, redo: 2 });
  assert.equal(readFileSync(deck, 'utf8'), DECK);

  // a third undo is a clean 409, not a crash
  const empty = await post(base, '/deck/edit/undo');
  assert.equal(empty.status, 409);
  assert.match((await empty.json()).error, /nothing to undo/);

  // redo replays the layout
  r = await (await post(base, '/deck/edit/redo')).json();
  assert.deepEqual({ undo: r.undo, redo: r.redo }, { undo: 1, redo: 1 });
  assert.match(readFileSync(deck, 'utf8'), /data-layout="split"/);

  // garbage in, 400 out
  assert.equal((await post(base, '/deck/edit/slide/layout', { slide: 1, layout: 'sideways' })).status, 400);
  assert.equal((await post(base, '/deck/edit/slide/layout', { slide: 'x', layout: 'top' })).status, 400);
});

test('history: the steps are listed newest first, each with the deck it left, and say how far away they are', () => {
  let t = 1000;
  const h = createHistory(200, { clock: () => t });
  assert.deepEqual(h.steps(), []);
  assert.deepEqual(h.stepAt('base', 'v1'), { before: null, after: 'v1', parent: null }, 'no steps: the deck as it is');
  h.record('v1', { what: 'layout', slide: 1 }, 'v2');
  t = 2000; h.record('v2', { what: 'notes', slide: 2 }, 'v3');
  t = 3000; h.record('v3', { what: 'text edit', slide: 3 }, 'v4');
  const [c, b, a] = h.steps();
  assert.deepEqual(h.steps().map((s) => [s.what, s.slide, s.at, s.undone, s.committed]),
    [['text edit', 3, 3000, false, false], ['notes', 2, 2000, false, false], ['layout', 1, 1000, false, false]]);
  // the deck around each: the newest that stands left the deck as it is now
  assert.deepEqual(h.stepAt(c.id, 'v4'), { before: 'v3', after: 'v4', parent: b.id });
  assert.deepEqual(h.stepAt(b.id, 'v4'), { before: 'v2', after: 'v3', parent: a.id });
  assert.deepEqual(h.stepAt(a.id, 'v4'), { before: 'v1', after: 'v2', parent: 'base' });
  assert.deepEqual(h.stepAt('base', 'v4'), { before: null, after: 'v1', parent: null });
  assert.equal(h.stepAt(999, 'v4'), null);
  assert.deepEqual([h.distance(c.id), h.distance(b.id), h.distance(a.id), h.distance('base'), h.distance(999)], [0, -1, -2, -3, null]);

  // two undone: they keep their names, turn undone, and still show what they left
  h.undo('v4'); h.undo('v3');
  assert.deepEqual(h.steps().map((s) => [s.id, s.undone]), [[c.id, true], [b.id, true], [a.id, false]]);
  assert.deepEqual(h.stepAt(c.id, 'v2'), { before: 'v3', after: 'v4', parent: b.id });
  assert.deepEqual(h.stepAt(b.id, 'v2'), { before: 'v2', after: 'v3', parent: a.id });
  assert.deepEqual(h.stepAt(a.id, 'v2'), { before: 'v1', after: 'v2', parent: 'base' });
  assert.deepEqual([h.distance(c.id), h.distance(b.id), h.distance(a.id), h.distance('base')], [2, 1, 0, -1]);

  // everything undone: the deck stands before them all
  h.undo('v2');
  assert.deepEqual(h.stepAt('base', 'v1'), { before: null, after: 'v1', parent: null });
  assert.equal(h.distance('base'), 0);
  h.redo('v1');

  // a new edit drops the undone steps, and is its own step with its own name
  h.record('v2', { what: 'colours', slide: 1 }, 'v2b');
  assert.deepEqual(h.steps().map((s) => s.what), ['colours', 'layout']);
  assert.ok(h.steps()[0].id > c.id, 'a name is never used twice');
});

test('history: which steps the last commit holds is one mark, right after an undo past a commit and a commit there', () => {
  const h = createHistory();
  const held = () => h.steps().map((s) => s.committed);
  h.record('v1', null, 'v2'); h.record('v2', null, 'v3'); h.record('v3', null, 'v4');
  assert.equal(h.baseCommitted(), false, 'no commit is known to hold anything yet');
  assert.deepEqual(held(), [false, false, false]);
  h.markCommitted();
  assert.deepEqual(held(), [true, true, true]);
  assert.equal(h.baseCommitted(), true);
  // undone past the commit: the commit still holds all three
  h.undo('v4');
  assert.deepEqual(held(), [true, true, true]);
  // …and committed THERE: the undone one is no longer in the last commit, redone or not
  h.markCommitted();
  assert.deepEqual(held(), [false, true, true]);
  h.redo('v3');
  assert.deepEqual(h.steps().map((s) => [s.undone, s.committed]), [[false, false], [false, true], [false, true]]);
  // a reading that began before the newest step does not take it in
  const before = h.newest();
  h.record('v4', null, 'v5');
  h.markCommitted(before);
  assert.deepEqual(held(), [false, true, true, true]);
  // the commit stood on a step a new edit dropped: it holds what the deck still stands on
  h.markCommitted();
  h.undo('v5'); h.undo('v4');
  h.record('v3', null, 'v3b');
  assert.deepEqual(held(), [false, true, true]);
  // a commit made before any step holds the deck before them all, until that step is dropped
  const small = createHistory(2);
  small.markCommitted();
  small.record('a', null, 'b'); small.record('b', null, 'c');
  assert.equal(small.baseCommitted(), true);
  small.record('c', null, 'd');
  assert.equal(small.baseCommitted(), false, 'the deck before the steps left is past the commit');
  small.markCommitted();
  small.record('d', null, 'e');
  assert.deepEqual([small.baseCommitted(), small.steps().map((s) => s.committed)], [true, [false, true]]);
  small.record('e', null, 'f');
  assert.deepEqual([small.baseCommitted(), small.steps().map((s) => s.committed)], [true, [false, false]], 'the commit is the deck before them');
});

test('the History panel\'s steps: listed, previewed, and gone to in one request, with or without git', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } }); // PATH=dir: no git, no agents
  const steps = async () => (await (await fetch(base + '/deck/edit/steps')).json());
  assert.deepEqual(await steps(), { ok: true, steps: [], base: false, baseCommitted: false, baseSlides: 2, dirty: null, undo: 0, redo: 0 });

  await post(base, '/deck/edit/slide/layout', { slide: 1, layout: 'split' });
  const afterLayout = readFileSync(deck, 'utf8');
  await post(base, '/deck/edit/slide/notes', { slide: 1, text: 'hello' });
  const afterNotes = readFileSync(deck, 'utf8');
  await post(base, '/deck/edit/slide/layout', { slide: 1, layout: 'top' });
  const afterTop = readFileSync(deck, 'utf8');

  let list = await steps();
  assert.deepEqual(list.steps.map((s) => [s.what, s.slide, s.undone, s.committed, s.slides]),
    [['layout', 1, false, false, 2], ['notes', 1, false, false, 2], ['layout', 1, false, false, 2]]);
  const [top, notes, layout] = list.steps;

  // each step's deck, served as a page: the newest is the deck as it is
  const at = async (id) => (await fetch(`${base}/deck/edit/steps/at?id=${id}`)).text();
  assert.match(await at(layout.id), /data-layout="split"/);
  assert.doesNotMatch(await at(layout.id), /class="notes"/);
  assert.match(await at(notes.id), /class="notes"/);
  assert.match(await at(top.id), /data-layout="top"/);
  assert.doesNotMatch(await at('base'), /data-layout="split"|class="notes"/);
  assert.equal((await fetch(`${base}/deck/edit/steps/at?id=999`)).status, 404);
  assert.equal((await fetch(`${base}/deck/edit/steps/at?id=../x`)).status, 404);

  // what a step changed, in slides, and the step a removed slide would be shown from
  const ch = await (await fetch(`${base}/deck/edit/steps/changes?id=${notes.id}`)).json();
  assert.deepEqual({ ok: ch.ok, ref: ch.ref, parent: ch.parent, changed: ch.changed }, { ok: true, ref: `step:${notes.id}`, parent: `step:${layout.id}`, changed: 1 });
  assert.equal((await (await fetch(`${base}/deck/edit/steps/changes?id=${layout.id}`)).json()).parent, 'step:base');

  // back two steps in one request
  let r = await (await post(base, '/deck/edit/undo/to', { id: layout.id })).json();
  assert.deepEqual({ ok: r.ok, dir: r.dir, moved: r.moved, undo: r.undo, redo: r.redo }, { ok: true, dir: 'undo', moved: 2, undo: 1, redo: 2 });
  assert.equal(readFileSync(deck, 'utf8'), afterLayout);
  list = await steps();
  assert.deepEqual(list.steps.map((s) => [s.id, s.undone]), [[top.id, true], [notes.id, true], [layout.id, false]]);
  assert.match(await at(top.id), /data-layout="top"/, 'an undone step still shows what it left');

  // already there: nothing moves
  r = await (await post(base, '/deck/edit/undo/to', { id: layout.id })).json();
  assert.deepEqual({ ok: r.ok, moved: r.moved }, { ok: true, moved: 0 });

  // forward one, then all the way, then before them all
  r = await (await post(base, '/deck/edit/undo/to', { id: notes.id })).json();
  assert.deepEqual({ dir: r.dir, moved: r.moved }, { dir: 'redo', moved: 1 });
  assert.equal(readFileSync(deck, 'utf8'), afterNotes);
  await post(base, '/deck/edit/undo/to', { id: top.id });
  assert.equal(readFileSync(deck, 'utf8'), afterTop);
  r = await (await post(base, '/deck/edit/undo/to', { id: 'base' })).json();
  assert.deepEqual({ dir: r.dir, moved: r.moved, undo: r.undo, redo: r.redo }, { dir: 'undo', moved: 3, undo: 0, redo: 3 });
  assert.equal(readFileSync(deck, 'utf8'), DECK);

  // a step that is not there is refused, and the deck is left alone
  const gone = await post(base, '/deck/edit/undo/to', { id: 999 });
  assert.equal(gone.status, 409);
  assert.match((await gone.json()).error, /no such step/);
  assert.equal((await post(base, '/deck/edit/undo/to', {})).status, 400);
  assert.equal(readFileSync(deck, 'utf8'), DECK);
});

test('the History panel\'s steps say which of them the last commit holds, across an undo past a commit, and say a restart\'s uncommitted work', async (t) => {
  const repo = tmp(t);
  const deck = path.join(repo, 'deck.html');
  writeFileSync(deck, DECK);
  git(['init', '-q', '.'], repo);
  git(['config', 'user.email', 't@example.com'], repo);
  git(['config', 'user.name', 'Test'], repo);
  git(['add', 'deck.html'], repo);
  git(['commit', '-q', '-m', 'first draft'], repo);
  const on = await startEdit(t, repo, { extraArgs: ['--git'] });
  const steps = async () => (await (await fetch(on.base + '/deck/edit/steps')).json());
  const marks = (list) => list.steps.map((s) => [s.what, s.undone, s.committed]);

  // nothing yet, and the deck is what the commit holds
  let list = await steps();
  assert.deepEqual({ steps: list.steps, dirty: list.dirty, baseCommitted: list.baseCommitted }, { steps: [], dirty: false, baseCommitted: true });

  await post(on.base, '/deck/edit/slide/layout', { slide: 1, layout: 'split' });
  await post(on.base, '/deck/edit/slide/notes', { slide: 1, text: 'hello' });
  await post(on.base, '/deck/edit/slide/layout', { slide: 2, layout: 'top' });
  list = await steps();
  assert.deepEqual([list.dirty, list.baseCommitted, marks(list)], [true, true, [['layout', false, false], ['notes', false, false], ['layout', false, false]]]);

  assert.equal((await post(on.base, '/deck/edit/commit', { message: 'three edits' })).status, 200);
  list = await steps();
  assert.deepEqual([list.dirty, marks(list)], [false, [['layout', false, true], ['notes', false, true], ['layout', false, true]]]);

  // undone past the commit: the deck differs from it, and the commit still holds the step
  await post(on.base, '/deck/edit/undo');
  list = await steps();
  assert.deepEqual([list.dirty, marks(list)], [true, [['layout', true, true], ['notes', false, true], ['layout', false, true]]]);

  // committed there, then put back: the step is not in the last commit, and the deck says so
  assert.equal((await post(on.base, '/deck/edit/commit', { message: 'without the last' })).status, 200);
  await post(on.base, '/deck/edit/redo');
  list = await steps();
  assert.deepEqual([list.dirty, marks(list)], [true, [['layout', false, false], ['notes', false, true], ['layout', false, true]]]);

  // the deck before the steps, against the commit: nothing, since a commit held it
  const base = await (await fetch(on.base + '/deck/edit/steps/changes?id=base')).json();
  assert.deepEqual({ ok: base.ok, stops: base.stops }, { ok: true, stops: [] });

  // a server that starts on uncommitted work has no steps for it, and says the work is there
  const again = tmp(t);
  writeFileSync(path.join(again, 'deck.html'), DECK);
  git(['init', '-q', '.'], again);
  git(['config', 'user.email', 't@example.com'], again);
  git(['config', 'user.name', 'Test'], again);
  git(['add', 'deck.html'], again);
  git(['commit', '-q', '-m', 'first draft'], again);
  writeFileSync(path.join(again, 'deck.html'), DECK.replace('Beta', 'Beta, reworded'));
  const late = await startEdit(t, again, { extraArgs: ['--git'] });
  const cold = await (await fetch(late.base + '/deck/edit/steps')).json();
  assert.deepEqual({ steps: cold.steps, dirty: cold.dirty, baseCommitted: cold.baseCommitted, baseSlides: cold.baseSlides },
    { steps: [], dirty: true, baseCommitted: false, baseSlides: 2 });
  // what that work changed, read against the commit, and shown as the deck is
  const work = await (await fetch(late.base + '/deck/edit/steps/changes?id=base')).json();
  assert.deepEqual([work.changed, work.stops], [1, [{ kind: 'changed', slide: 2, was: 2 }]]);
  assert.match(await (await fetch(late.base + '/deck/edit/steps/at?id=base')).text(), /Beta, reworded/);
  // an edit on top of it: the deck before the step is still work no commit holds
  await post(late.base, '/deck/edit/slide/layout', { slide: 1, layout: 'split' });
  const warm = await (await fetch(late.base + '/deck/edit/steps')).json();
  assert.deepEqual([warm.baseCommitted, warm.steps.map((s) => s.committed)], [false, [false]]);
});

test('element edit mode: source, content, effect, and remove all land on the undo stack', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });

  // GET source reads fresh from the FILE — index 0 is slide 1's <h2>
  let r = await (await fetch(base + '/deck/edit/element/source?slide=1&index=0')).json();
  assert.deepEqual(r, { ok: true, html: '<h2>Alpha</h2>' });
  assert.equal((await fetch(base + '/deck/edit/element/source?slide=1&index=9')).status, 404);

  // content: replace that element's outerHTML
  r = await (await post(base, '/deck/edit/element/content', { slide: 1, index: 0, html: '<h2>Renamed</h2>' })).json();
  assert.deepEqual({ changed: r.changed, undo: r.undo }, { changed: true, undo: 1 });
  assert.match(readFileSync(deck, 'utf8'), /<h2>Renamed<\/h2>/);

  // effect: writes data-build; 'none' is accepted as a real value
  r = await (await post(base, '/deck/edit/element/effect', { slide: 1, index: 0, effect: 'fade-up' })).json();
  assert.deepEqual({ changed: r.changed, undo: r.undo }, { changed: true, undo: 2 });
  assert.match(readFileSync(deck, 'utf8'), /<h2 data-build="fade-up">Renamed<\/h2>/);

  // effect: null strips it back off — the separate "remove effect" action
  r = await (await post(base, '/deck/edit/element/effect', { slide: 1, index: 0, effect: null })).json();
  assert.equal(r.changed, true);
  assert.doesNotMatch(readFileSync(deck, 'utf8'), /data-build/);

  // remove: the element is gone; Z takes every one of these back in order
  r = await (await post(base, '/deck/edit/element/remove', { slide: 1, index: 0 })).json();
  assert.equal(r.changed, true);
  assert.doesNotMatch(readFileSync(deck, 'utf8'), /Renamed/);
  assert.deepEqual((await (await post(base, '/deck/edit/undo')).json()).undo, 3);
  assert.match(readFileSync(deck, 'utf8'), /Renamed/, 'undo brought the element back');

  // garbage in, 400 out — same contract as /deck/edit/slide/layout
  assert.equal((await post(base, '/deck/edit/element/remove', { slide: 1, index: -1 })).status, 400);
  assert.equal((await post(base, '/deck/edit/element/content', { slide: 1, index: 0, html: 5 })).status, 400);
  assert.equal((await post(base, '/deck/edit/element/effect', { slide: 1, index: 0, effect: 'sideways' })).status, 400);
  assert.equal((await post(base, '/deck/edit/element/remove', { slide: 1, index: 99 })).status, 400);
});

test('element colours: a shape and its label in one edit, by path, and only ever a colour, a width or a type setting', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  const SVG = '<svg viewBox="0 0 100 50"><!-- a note --><g><rect width="40" height="20" style="fill: var(--d-fill-1); stroke: red"/><text x="5" y="10">hi</text></g><circle r="3"/></svg>';
  writeFileSync(deck, DECK.replace('<h2>Alpha</h2>', '<h2>Alpha</h2>' + SVG));
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const rect = { path: [0, 0], tag: 'rect', prop: 'fill' };
  const text = { path: [0, 1], tag: 'text', prop: 'fill' };

  // a theme token by reference for the box, a literal for its label: ONE undo entry
  let r = await (await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [{ ...rect, value: 'var(--accent)' }, { ...text, value: '#ffb319' }] })).json();
  assert.deepEqual({ changed: r.changed, undo: r.undo }, { changed: true, undo: 1 });
  let html = readFileSync(deck, 'utf8');
  assert.match(html, /<rect width="40" height="20" style="stroke: red; fill: var\(--accent\)"\/>/, 'the old fill is replaced, the stroke kept');
  assert.match(html, /<text x="5" y="10" style="fill: #ffb319">hi<\/text>/);
  assert.match(html, /viewBox="0 0 100 50"><!-- a note -->/, 'nothing else in the element moved');

  // the border is the same shape's stroke, with its width beside it (#717) — one edit for the pair
  const stroke = { path: [0, 0], tag: 'rect', prop: 'stroke' };
  r = await (await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [{ ...stroke, value: 'var(--d-stroke)' }, { ...stroke, prop: 'stroke-width', value: '3' }] })).json();
  assert.equal(r.changed, true);
  assert.match(readFileSync(deck, 'utf8'), /<rect width="40" height="20" style="fill: var\(--accent\); stroke: var\(--d-stroke\); stroke-width: 3"\/>/, 'the stroke replaced, the width added, the fill kept');
  for (const bad of ['3;x', 'calc(1px)', '-1', '300', 'url(x)']) {
    assert.equal((await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [{ ...stroke, prop: 'stroke-width', value: bad }] })).status, 400, `width ${bad}`);
  }
  assert.equal((await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [{ ...stroke, prop: 'border-width', value: '2px' }] })).status, 200, 'a box takes px');

  // the Type side: size, weight, a font ROLE by reference, italic, where the line sits — one edit
  const type = (prop, value) => ({ path: [0, 1], tag: 'text', prop, value });
  r = await (await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [
    type('font-size', '18px'), type('font-weight', '700'), type('font-family', 'var(--font-heading)'), type('font-style', 'italic'), type('text-anchor', 'middle'),
  ] })).json();
  assert.deepEqual({ changed: r.changed, undo: r.undo }, { changed: true, undo: 4 });
  assert.match(readFileSync(deck, 'utf8'), /<text x="5" y="10" style="fill: #ffb319; font-size: 18px; font-weight: 700; font-family: var\(--font-heading\); font-style: italic; text-anchor: middle">hi<\/text>/);
  for (const [prop, bad] of [['font-size', '18'], ['font-size', '0px'], ['font-size', '1em'], ['font-size', '2000px'], ['font-weight', 'bold'], ['font-weight', '750'],
    ['font-family', 'Comic Sans'], ['font-family', 'var(--font-x)'], ['font-family', 'var(--font-body), serif'], ['font-style', 'oblique'],
    ['text-anchor', 'center'], ['text-align', 'justify'], ['constructor', 'x'], ['font-variant', 'small-caps']]) {
    assert.equal((await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [type(prop, bad)] })).status, 400, `${prop} ${bad}`);
  }
  r = await (await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: ['font-size', 'font-weight', 'font-family', 'font-style', 'text-anchor'].map((p) => type(p, null)) })).json();
  assert.match(readFileSync(deck, 'utf8'), /<text x="5" y="10" style="fill: #ffb319">hi<\/text>/, 'and every one of them comes back off');

  // null takes it back off, and an emptied style attribute goes with it
  r = await (await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [{ ...text, value: null }] })).json();
  assert.equal(r.changed, true);
  assert.match(readFileSync(deck, 'utf8'), /<text x="5" y="10">hi<\/text>/);

  // an HTML element is its own path
  r = await (await post(base, '/deck/edit/element/style', { slide: 1, index: 0, edits: [{ path: [], tag: 'h2', prop: 'background-color', value: 'var(--d-fill-2)' }, { path: [], tag: 'h2', prop: 'color', value: '#fff' }] })).json();
  assert.match(readFileSync(deck, 'utf8'), /<h2 style="background-color: var\(--d-fill-2\); color: #fff">Alpha<\/h2>/);

  // the page and the file disagree (the engine drew it, or the deck moved on): 409, file untouched
  const before = readFileSync(deck, 'utf8');
  let res = await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [{ ...rect, tag: 'text', value: '#fff' }] });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /the file has <rect>/);
  assert.equal((await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [{ path: [0, 7], tag: 'rect', prop: 'fill', value: '#fff' }] })).status, 409);

  // the value lands inside an attribute: a colour, or nothing
  // a design system's token carries exactly one hex fallback (SPEC DESIGN_SYSTEMS)
  for (const good of ['var(--x)', 'var(--x,#fff)', 'var(--x, #0a1b2c)']) {
    const r2 = await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [{ ...rect, value: good }] });
    assert.equal(r2.status, 200, good);
  }
  assert.match(readFileSync(deck, 'utf8'), /fill: var\(--x, #0a1b2c\)/);
  writeFileSync(deck, before);
  for (const bad of ['red" onload="x', 'url(javascript:1)', 'var(--x); position: fixed', 'expression(1)',
    'var(--x, red)', 'var(--x,#fff);x', 'var(--a, var(--b))', 'var(--x, #fff, #000)']) {
    assert.equal((await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [{ ...rect, value: bad }] })).status, 400, bad);
  }
  assert.equal((await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [{ ...rect, prop: 'position', value: '#fff' }] })).status, 400);
  assert.equal((await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [] })).status, 400);
  assert.equal((await post(base, '/deck/edit/element/style', { slide: 1, index: 1, edits: [{ ...rect, path: [-1], value: '#fff' }] })).status, 400);
  assert.equal(readFileSync(deck, 'utf8'), before);
});

test('a notes save is announced as `notes`, never a reload; any other change to the file still reloads', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { extraArgs: ['--no-git'] });
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const res = await fetch(`${base}/deck/events`, { signal: ctrl.signal });
  const reader = res.body.getReader();
  let stream = '';
  (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; stream += new TextDecoder().decode(value); } } catch { /* aborted */ } })();
  await new Promise((ok) => setTimeout(ok, 200));
  const r = await (await post(base, '/deck/edit/slide/notes', { slide: 1, text: 'Said in place.', from: 'p1' })).json();
  assert.deepEqual([r.changed, r.inPlace], [true, true]);
  await new Promise((ok) => setTimeout(ok, 700));   // past the watcher's debounce
  assert.match(stream, /event: notes\ndata: \{"slide":1,"aside":"<p>Said in place\.<\/p>","from":"p1"\}/);
  assert.doesNotMatch(stream, /data: {"reload"/, 'the page already shows what it saved');
  assert.match(readFileSync(deck, 'utf8'), /<p>Said in place\.<\/p>/);
  // an edit from anywhere else is not quiet: it reloads as it always has
  writeFileSync(deck, readFileSync(deck, 'utf8').replace('</body>', '<!-- edited elsewhere -->\n</body>'));
  await new Promise((ok) => setTimeout(ok, 700));
  assert.match(stream, /data: {"reload"/);
});

test('--git auto-commits on a cadence; undo/redo never consume the commits', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { extraArgs: ['--git', '--commit-every', '5'] });

  assert.equal((await (await fetch(base + '/deck/ping')).json()).git, true);
  assert.equal(inGitRepo(dir), true, '--git created the repository');
  assert.equal(git(['rev-list', '--count', 'HEAD'], dir), '1', 'the opening commit');

  // a repository decklight created starts with the starter .gitignore
  assert.equal(readFileSync(path.join(dir, '.gitignore'), 'utf8'), STARTER_GITIGNORE);

  // edit + undo + redo through the server: the file churns, git holds still
  await post(base, '/deck/edit/slide/layout', { slide: 1, layout: 'top' });
  await post(base, '/deck/edit/undo');
  await post(base, '/deck/edit/redo');
  assert.equal(git(['rev-list', '--count', 'HEAD'], dir), '1', 'history moves the file, never git');
  assert.match(readFileSync(deck, 'utf8'), /data-layout="top"/);
});

test('a repository decklight did not create never gets ignore rules', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  git(['init', '-q'], dir);
  const { base } = await startEdit(t, dir, { extraArgs: ['--git', '--commit-every', '5'] });

  assert.equal((await (await fetch(base + '/deck/ping')).json()).git, true);
  assert.equal(existsSync(path.join(dir, '.gitignore')), false,
    'the repo-creation moment is the only time decklight touches ignore rules');
});

/** Until the agent job in flight is over. */
async function agentSettled(base) {
  for (let i = 0; i < 200; i++) {
    const p = await (await fetch(base + '/deck/ping')).json();
    if (!p.agentBusy && p.agentAsks?.at(-1)?.state === 'done') return p;
    await new Promise((res) => setTimeout(res, 50));
  }
  return null;
}

test('an agent ask offers Decklight\'s skill first when the agent has neither copy, and a no is not asked again here', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFakeBin(bin, 'claude', "import { appendFileSync } from 'node:fs';\nappendFileSync('deck.html', '<!-- agent-was-here -->');\n");
  const claude = path.join(dir, 'claude-home');
  const { base } = await startEdit(t, dir, { env: { PATH: bin, CLAUDE_CONFIG_DIR: claude, DECKLIGHT_HOME: path.join(dir, 'home') } });

  const asked = await (await post(base, '/deck/edit/agent', { prompt: 'sign the deck', offer: true })).json();
  assert.deepEqual([asked.choose, asked.agent, asked.skills], ['skill', 'claude', ['decklight']], JSON.stringify(asked));
  // said as the author reads it: relative to the server's folder when it is inside it, as this temp one is
  assert.ok(path.resolve(dir, asked.places[0].global) === path.join(claude, 'skills', 'decklight')
    || asked.places[0].global.endsWith(path.join('claude-home', 'skills', 'decklight')), asked.places[0].global);
  assert.equal(asked.places[0].project, path.join('.claude', 'skills', 'decklight'));
  assert.equal(readFileSync(path.join(dir, 'deck.html'), 'utf8'), DECK, 'nothing ran before the answer');

  // a client that cannot ask (no offer) is never held up
  assert.equal((await (await post(base, '/deck/edit/agent', { prompt: 'sign the deck' })).json()).agent, 'claude');
  await agentSettled(base);

  // not now: nothing installed, the ask runs, and the next one is not asked
  assert.equal((await (await post(base, '/deck/edit/agent', { prompt: 'sign it', offer: true, place: 'none' })).json()).agent, 'claude');
  await agentSettled(base);
  assert.ok(!existsSync(path.join(claude, 'skills')) && !existsSync(path.join(dir, '.claude')), 'nothing installed');
  const later = await (await post(base, '/deck/edit/agent', { prompt: 'sign it again', offer: true })).json();
  assert.deepEqual([later.choose, later.agent], [undefined, 'claude'], JSON.stringify(later));
  await agentSettled(base);
});

test('Decklight\'s skill installed from the offer: every project puts it in the agent\'s config home, and it is not offered again', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFakeBin(bin, 'claude', "import { appendFileSync } from 'node:fs';\nappendFileSync('deck.html', '<!-- agent-was-here -->');\n");
  const claude = path.join(dir, 'claude-home');
  const { base } = await startEdit(t, dir, { env: { PATH: bin, CLAUDE_CONFIG_DIR: claude, DECKLIGHT_HOME: path.join(dir, 'home') } });
  assert.equal((await (await post(base, '/deck/edit/agent', { prompt: 'sign it', offer: true, place: 'global' })).json()).agent, 'claude');
  await agentSettled(base);
  assert.ok(existsSync(path.join(claude, 'skills', 'decklight', 'SKILL.md')), 'in Claude\'s config home');
  assert.ok(!existsSync(path.join(dir, '.claude')), 'not in the project');
  assert.equal((await (await post(base, '/deck/edit/agent', { prompt: 'again', offer: true })).json()).choose, undefined);
  await agentSettled(base);
});


test('an agent ask runs the detected CLI, and Z takes its edit back', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);

  // a fake `claude` on PATH: appends to the deck like a real edit would
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  // A .mjs with a per-OS shim, so the same fake agent runs on Windows too
  // (a `#!/bin/sh` script is not something Windows executes) — and on Windows
  // that shim is a .cmd, which is the whole of #307: decklight has to resolve
  // it back to the .mjs and spawn node, because handing an untrusted prompt to
  // cmd.exe is not an option.
  writeFakeBin(bin, 'claude',
    "import { appendFileSync } from 'node:fs';\nappendFileSync('deck.html', '<!-- agent-was-here -->');\n");
  // its own home: a model remembered on this machine is not the test's
  const { base } = await startEdit(t, dir, { env: { PATH: bin, DECKLIGHT_HOME: path.join(dir, 'home') } });

  const ping = await (await fetch(base + '/deck/ping')).json();
  // with the model it runs on (#918): none set, so its own default, and no flag
  assert.deepEqual(ping.agents, [{ name: 'claude', label: 'Claude Code', model: null, modelSource: null, takesModel: true,
    suggest: ['opus', 'sonnet', 'haiku'],
    // what it may do, said in the card (PRESENTING_EDITING, agents)
    allows: 'edits files in this folder and runs only decklight commands', wide: false, needsOptIn: false, unrestricted: false }]);

  const started = await (await post(base, '/deck/edit/agent', { prompt: 'sign the deck' })).json();
  assert.deepEqual({ ok: started.ok, agent: started.agent }, { ok: true, agent: 'claude' });

  // the run is async — wait for the edit to land on the undo stack
  for (let i = 0; i < 200; i++) {
    const p = await (await fetch(base + '/deck/ping')).json();
    if (p.undo === 1 && !p.agentBusy) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.match(readFileSync(deck, 'utf8'), /agent-was-here/);

  await post(base, '/deck/edit/undo');
  assert.equal(readFileSync(deck, 'utf8'), DECK, 'undo takes the agent edit back');

  // the request cannot choose the agent: one other than the saved preference is refused
  const missing = await post(base, '/deck/edit/agent', { prompt: 'x', agent: 'codex' });
  assert.equal(missing.status, 403);
  assert.match((await missing.json()).error, /pick codex in the agent card first/);
});

test('in a cloned folder the first agent run asks, the yes is remembered, and the agent gets only its own keys', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  // a fake `claude` that edits, and says which of the server's variables reached it
  writeFakeBin(bin, 'claude', "import { appendFileSync, writeFileSync } from 'node:fs';\n"
    + "writeFileSync('env.json', JSON.stringify(Object.keys(process.env)));\nappendFileSync('deck.html', '<!-- agent-was-here -->');\n");
  const home = path.join(dir, 'home');
  const env = { PATH: bin, DECKLIGHT_HOME: home, ELEVENLABS_API_KEY: 'e', GH_TOKEN: 'g', AWS_SECRET_ACCESS_KEY: 'a', ANTHROPIC_API_KEY: 'k' };
  const { base } = await startEdit(t, dir, { extraArgs: ['--cloned'], env });

  // asked, and nothing runs before the answer: an edit, a question, a review alike
  const asked = await post(base, '/deck/edit/agent', { prompt: 'sign the deck', offer: true });
  assert.equal(asked.status, 409);
  const j = await asked.json();
  assert.deepEqual([j.choose, j.cloned, j.files], ['folder', true, []], JSON.stringify(j));
  assert.equal((await (await post(base, '/deck/edit/agent', { prompt: 'why?', explain: true, slide: 1 })).json()).choose, 'folder');
  assert.equal((await (await post(base, '/deck/edit/review', {})).json()).choose, 'folder');
  assert.equal(readFileSync(deck, 'utf8'), DECK, 'nothing ran');

  // the yes, its own action; then the run goes ahead, and the next one is not asked
  assert.equal((await post(base, '/deck/edit/agent/trust-folder', { trust: true })).status, 200);
  const started = await (await post(base, '/deck/edit/agent', { prompt: 'sign the deck', offer: true, place: 'none' })).json();
  assert.equal(started.agent, 'claude', JSON.stringify(started));
  assert.ok(await agentSettled(base));
  assert.match(readFileSync(deck, 'utf8'), /agent-was-here/);
  const seen = JSON.parse(readFileSync(path.join(dir, 'env.json'), 'utf8'));
  assert.ok(seen.includes('ANTHROPIC_API_KEY'), 'its own credential');
  for (const k of ['ELEVENLABS_API_KEY', 'GH_TOKEN', 'AWS_SECRET_ACCESS_KEY']) assert.ok(!seen.includes(k), `${k} stays behind`);
  assert.notEqual((await (await post(base, '/deck/edit/agent', { prompt: 'again', offer: true, place: 'none' })).json()).choose, 'folder');
  await agentSettled(base);
});

test('the agent card turns approve-everything on per agent, and only for one that has such a mode', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFakeBin(bin, 'claude', "process.exit(0);\n");
  writeFakeBin(bin, 'gemini', "process.exit(0);\n");
  const { base } = await startEdit(t, dir, { env: { PATH: bin, DECKLIGHT_HOME: path.join(dir, 'home') } });
  const card = async () => Object.fromEntries((await (await fetch(base + '/deck/ping')).json()).agents.map((a) => [a.name, a]));
  assert.deepEqual([(await card()).gemini.wide, (await card()).gemini.unrestricted], [true, false]);
  assert.equal((await post(base, '/deck/edit/agent/unrestricted', { agent: 'claude', on: true })).status, 400, 'claude has no such mode');
  const on = await (await post(base, '/deck/edit/agent/unrestricted', { agent: 'gemini', on: true })).json();
  assert.equal(on.unrestricted, true);
  assert.equal((await card()).gemini.unrestricted, true, 'shown in the card');
  // and the request still cannot choose it: the preference is claude's until changed
  assert.equal((await post(base, '/deck/edit/agent', { prompt: 'x', agent: 'gemini' })).status, 403);
  assert.equal((await post(base, '/deck/edit/enhance', { slides: [1], agent: 'gemini' })).status, 403);
});

test('undoing an agent keeps what the author wrote while it ran, and says what it undid', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  // waits for the author to have written, then makes its own edit
  writeFakeBin(bin, 'claude',
    "import { appendFileSync, existsSync } from 'node:fs';\n"
    + "const wait = () => existsSync('go') ? appendFileSync('deck.html', '<!-- agent-was-here -->') : setTimeout(wait, 25);\nwait();\n");
  const { base } = await startEdit(t, dir, { env: { PATH: bin, DECKLIGHT_HOME: path.join(dir, 'home') } });
  await post(base, '/deck/edit/agent', { prompt: 'sign the deck' });
  // the author types notes while it runs
  const saved = await post(base, '/deck/edit/slide/notes', { slide: 1, text: 'Said while the agent ran.', from: 'page' });
  assert.equal(saved.status, 200);
  const authored = readFileSync(deck, 'utf8');
  assert.match(authored, /Said while the agent ran\./);
  writeFileSync(path.join(dir, 'go'), '');
  let p;
  for (let i = 0; i < 200; i++) {
    p = await (await fetch(base + '/deck/ping')).json();
    if (p.undo === 2 && !p.agentBusy) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.match(readFileSync(deck, 'utf8'), /agent-was-here/);
  const undone = await (await post(base, '/deck/edit/undo')).json();
  assert.equal(readFileSync(deck, 'utf8'), authored, "the agent's edit goes, the author's notes stay");
  assert.deepEqual({ what: undone.what, slide: undone.slide }, { what: "Claude Code's edit", slide: null });
  const again = await (await post(base, '/deck/edit/undo')).json();
  assert.deepEqual({ what: again.what, slide: again.slide }, { what: 'notes', slide: 1 }, 'the next undo names the notes and their slide');
  assert.equal(readFileSync(deck, 'utf8'), DECK);
});

test('an agent run can be stopped — locked or not — and what it wrote by then is one undo away', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  // writes, then thinks for a minute: the run somebody wants back
  writeFakeBin(bin, 'claude',
    "import { appendFileSync } from 'node:fs';\nappendFileSync('deck.html', '<!-- half-done -->');\nsetTimeout(() => {}, 60_000);\n");
  const { base } = await startEdit(t, dir, { env: { PATH: bin } });

  assert.equal((await post(base, '/deck/edit/agent/stop')).status, 409, 'nothing to stop yet');
  await post(base, '/deck/edit/agent', { prompt: 'rewrite everything' });
  for (let i = 0; i < 200 && !/half-done/.test(readFileSync(deck, 'utf8')); i++) await new Promise((res) => setTimeout(res, 50));
  // a stop writes nothing, so the lock does not refuse it
  await post(base, '/deck/edit/lock', { locked: true });
  const t0 = Date.now();
  const stopped = await post(base, '/deck/edit/agent/stop');
  assert.equal(stopped.status, 200);
  assert.deepEqual(await stopped.json(), { ok: true, stopping: "claude's edit" });
  let p;
  for (let i = 0; i < 200; i++) {
    p = await (await fetch(base + '/deck/ping')).json();
    if (!p.agentBusy) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.equal(p.agentBusy, null, 'the run is over');
  assert.ok(Date.now() - t0 < 8000, 'when it was stopped, not when the agent gave up');
  assert.equal(p.agentAsks.at(-1).stopped, true, 'and the ask says it was stopped');
  assert.equal(p.undo, 1, 'what it had written is on the undo stack');
  assert.match(readFileSync(deck, 'utf8'), /half-done/);
  await post(base, '/deck/edit/lock', { locked: false });
  await post(base, '/deck/edit/undo');
  assert.equal(readFileSync(deck, 'utf8'), DECK);
});

test('the asks of a session are kept on the server — slide, prompt and outcome — so a reload still shows them', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFakeBin(bin, 'claude',
    "import { appendFileSync } from 'node:fs';\nappendFileSync('deck.html', '<!-- x -->');\nconsole.log(JSON.stringify({ type: 'result', result: 'Moved the diagram left.' }));\n");
  const { base } = await startEdit(t, dir, { env: { PATH: bin } });
  assert.deepEqual((await (await fetch(base + '/deck/ping')).json()).agentAsks, [], 'none yet');

  await post(base, '/deck/edit/agent', { prompt: 'move the diagram left', slide: 3 });
  let p;
  for (let i = 0; i < 200; i++) {
    p = await (await fetch(base + '/deck/ping')).json();
    if (p.agentAsks?.[0]?.state === 'done') break;
    await new Promise((res) => setTimeout(res, 50));
  }
  const [ask] = p.agentAsks;
  assert.equal(ask.prompt, 'move the diagram left');
  assert.equal(ask.slide, 3, 'the slide on screen when it was asked');
  assert.equal(ask.agent, 'claude');
  assert.equal(ask.ok, true);
  assert.equal(ask.changed, true);
  assert.match(ask.tail ?? '', /Moved the diagram left\./, "the agent's own output");

  await post(base, '/deck/edit/agent', { prompt: 'no slide given', slide: 'x' });
  for (let i = 0; i < 200; i++) {
    p = await (await fetch(base + '/deck/ping')).json();
    if (p.agentAsks.length === 2 && p.agentAsks[1].state === 'done') break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.equal(p.agentAsks[1].slide, undefined, 'a slide that is not a slide number is left out');
});

test('POST /deck/edit/enhance: the agent drafts tags read-only, the slides that kept their words are HELD for review, then applied in ONE undo', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  const withNotes = DECK
    .replace('<ul><li>one</li></ul>', '<ul><li>one</li></ul>\n      <aside class="notes"><p>Hello there.</p><p>[click]</p><p>Next beat.</p></aside>')
    .replace('<h2>Beta</h2>', '<h2>Beta</h2>\n      <aside class="notes"><p>Keep my words.</p></aside>');
  writeFileSync(deck, withNotes);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  // a fake `claude -p <prompt>`: answers slide 1 with tags, slide 2 reworded
  writeFakeBin(bin, 'claude', [
    "const prompt = process.argv[process.argv.indexOf('-p') + 1] ?? '';",
    "const script = prompt.split('# Script\\n\\n')[1] ?? '';",
    "console.log(script.startsWith('Keep') ? 'Change my words.' : script.replace('Hello there.', '[warm] Hello there!'));",
  ].join('\n'));
  const { base } = await startEdit(t, dir, { env: { PATH: bin } });

  const bad = await post(base, '/deck/edit/enhance', { slides: [0] });
  assert.equal(bad.status, 400, 'slide numbers are 1-based');
  const started = await (await post(base, '/deck/edit/enhance', { slides: 'all' })).json();
  assert.deepEqual({ ok: started.ok, of: started.of, agent: started.agent }, { ok: true, of: 2, agent: 'claude' });
  const again = await post(base, '/deck/edit/enhance', { slides: 'all' });
  assert.equal(again.status, 409, 'one run at a time');

  // HELD for review (#907): the deck is untouched, the ping names the candidate
  let p = null;
  for (let i = 0; i < 200; i++) {
    p = await (await fetch(base + '/deck/ping')).json();
    if (p.candidate?.id) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(p?.candidate?.id, 'the ping says a rewrite waits for review');
  assert.equal(readFileSync(deck, 'utf8'), withNotes, 'nothing written');
  assert.equal(p.undo, 0, 'nothing landed, so nothing to undo');
  const c = await (await fetch(`${base}/deck/edit/candidate`)).json();
  assert.equal(c.what, 'script: audio tags');
  assert.equal(c.kind, 'script');
  assert.deepEqual(c.units.map((u) => [u.key, u.kind, u.notes.after]), [['s1', 'changed', '[warm] Hello there!\n\n[click]\n\nNext beat.']],
    'only the slide whose answer passed is a change');
  assert.deepEqual(c.left, [{ slide: 2, why: c.left[0]?.why }], 'the slide whose answer failed is listed, with why');
  assert.match(c.left[0].why, /changed the words/);

  const applied = await (await post(base, '/deck/edit/candidate/apply', { id: c.id, take: ['s1'] })).json();
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.commit.subject, 'script: audio tags on "Alpha"');
  const after = readFileSync(deck, 'utf8');
  assert.match(after, /<p>\[warm\] Hello there!<\/p>\s*<p>\[click\]<\/p>\s*<p>Next beat\.<\/p>/);
  assert.match(after, /Keep my words\./, 'the reworded answer was not written');
  assert.doesNotMatch(after, /Change my words/);
  await post(base, '/deck/edit/undo');
  assert.equal(readFileSync(deck, 'utf8'), withNotes, 'Z takes the whole apply back');

  const none = await post(base, '/deck/edit/enhance', { slides: [2] });
  assert.equal(none.status, 200, 'slide 2 has notes');
  for (let i = 0; i < 200; i++) {
    const r = await post(base, '/deck/edit/enhance', { slides: [1] });
    if (r.status !== 409) break;
    await new Promise((res) => setTimeout(res, 50));
  }
});

test('POST /deck/edit/enhance { kind: "spoken" }: the notes written for the ear, held, then applied as ONE undo', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  const withNotes = DECK
    .replace('<ul><li>one</li></ul>', '<ul><li>one</li></ul>\n      <aside class="notes"><p>Fluffed a line? Backspace retakes it.</p></aside>');
  writeFileSync(deck, withNotes);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  // a fake agent that writes for the ear only when asked to
  writeFakeBin(bin, 'claude', [
    "const prompt = process.argv[process.argv.indexOf('-p') + 1] ?? '';",
    "const script = prompt.split('# Script\\n\\n')[1] ?? '';",
    "console.log(prompt.includes('writing for the ear') ? script.replace('Fluffed a line? Backspace retakes it.', 'And if you fluff a line, just press Backspace to take it again.') : script);",
  ].join('\n'));
  const { base } = await startEdit(t, dir, { env: { PATH: bin } });
  const started = await (await post(base, '/deck/edit/enhance', { slides: [1], kind: 'spoken' })).json();
  assert.deepEqual({ ok: started.ok, of: started.of, kind: started.kind }, { ok: true, of: 1, kind: 'spoken' });
  let p = null;
  for (let i = 0; i < 200; i++) {
    p = await (await fetch(base + '/deck/ping')).json();
    if (p.candidate?.id) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(p?.candidate?.id, 'held for review');
  assert.equal(readFileSync(deck, 'utf8'), withNotes, 'the rewrite writes nothing');
  const c = await (await fetch(`${base}/deck/edit/candidate`)).json();
  assert.equal(c.what, 'script: written for the ear');
  await post(base, '/deck/edit/candidate/apply', { id: c.id, take: c.units.map((u) => u.key) });
  assert.match(readFileSync(deck, 'utf8'), /<p>And if you fluff a line, just press Backspace to take it again\.<\/p>/);
  await post(base, '/deck/edit/undo');
  assert.equal(readFileSync(deck, 'utf8'), withNotes, 'Z takes it back');
});

test('POST /deck/edit/enhance { kind: "rewrite", passage }: only the selected words are asked about, put back in place, held for review', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  const withNotes = DECK
    .replace('<ul><li>one</li></ul>', '<ul><li>one</li></ul>\n      <aside class="notes"><p>Keep this sentence. The cache it pays off later.</p><p>[click]</p><p>Second beat stays.</p></aside>');
  writeFileSync(deck, withNotes);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  // a fake agent: it answers the marked passage, reworded, and records what it was shown
  writeFakeBin(bin, 'claude', [
    "import { writeFileSync } from 'node:fs';",
    "const prompt = process.argv[process.argv.indexOf('-p') + 1] ?? '';",
    "writeFileSync('asked.txt', prompt);",
    "const m = /⟦([\\s\\S]*?)⟧/.exec(prompt);",
    "console.log(m ? 'Later on, the cache pays off.' : 'whole script');",
  ].join('\n'));
  const { base } = await startEdit(t, dir, { env: { PATH: bin } });
  // matching the slide reads the whole script: no passage
  const whole = await post(base, '/deck/edit/enhance', { slides: [1], kind: 'match-slide', passage: { text: 'The cache' } });
  assert.equal(whole.status, 400);
  // words that are not in the notes are refused before the agent is asked
  const gone = await post(base, '/deck/edit/enhance', { slides: [1], kind: 'rewrite', passage: { text: 'not in the notes' } });
  assert.equal(gone.status, 422);
  assert.match((await gone.json()).error, /select them again/);
  const started = await (await post(base, '/deck/edit/enhance', { slides: [1], kind: 'rewrite', passage: { from: 0, to: 4, text: 'The cache it pays off later.' } })).json();
  assert.deepEqual({ ok: started.ok, kind: started.kind, passage: started.passage }, { ok: true, kind: 'rewrite', passage: true });
  let p = null;
  for (let i = 0; i < 200; i++) {
    p = await (await fetch(base + '/deck/ping')).json();
    if (p.candidate?.id) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(p?.candidate?.id, 'held for review');
  const asked = readFileSync(path.join(dir, 'asked.txt'), 'utf8');
  assert.match(asked, /Keep this sentence\. ⟦The cache it pays off later\.⟧/, 'the whole script, the passage marked');
  assert.match(asked, /Change ONLY the passage/);
  const c = await (await fetch(`${base}/deck/edit/candidate`)).json();
  assert.equal(c.what, 'script: rewritten');
  assert.deepEqual(c.units.map((u) => u.notes.after), ['Keep this sentence. Later on, the cache pays off.\n\n[click]\n\nSecond beat stays.'],
    'the passage in its place, the rest as it was');
});

test('POST /deck/edit/enhance { kind: "match-slide" }: the notes reworded to the slide, sent the slide\'s text, held for review', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  const withNotes = DECK
    .replace('<ul><li>one</li></ul>', '<ul><li>one</li></ul>\n      <aside class="notes"><p>Here is the first point.</p></aside>');
  writeFileSync(deck, withNotes);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  // a fake agent that names the slide's item only when it was shown the slide
  writeFakeBin(bin, 'claude', [
    "const prompt = process.argv[process.argv.indexOf('-p') + 1] ?? '';",
    "const script = prompt.split('# Script\\n\\n')[1] ?? '';",
    "const slide = (prompt.split('# Slide\\n\\n')[1] ?? '').split('\\n\\n# Script')[0];",
    "console.log(slide.split('\\n').includes('one') ? script.replace('the first point', 'point one') : script);",
  ].join('\n'));
  const { base } = await startEdit(t, dir, { env: { PATH: bin } });
  const started = await (await post(base, '/deck/edit/enhance', { slides: [1], kind: 'match-slide' })).json();
  assert.deepEqual({ ok: started.ok, kind: started.kind }, { ok: true, kind: 'match-slide' });
  let p = null;
  for (let i = 0; i < 200; i++) {
    p = await (await fetch(base + '/deck/ping')).json();
    if (p.candidate?.id) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(p?.candidate?.id, 'held for review');
  assert.equal(readFileSync(deck, 'utf8'), withNotes, 'the rewrite writes nothing');
  const c = await (await fetch(`${base}/deck/edit/candidate`)).json();
  assert.equal(c.what, 'script: matched to the slide');
  await post(base, '/deck/edit/candidate/apply', { id: c.id, take: c.units.map((u) => u.key) });
  assert.match(readFileSync(deck, 'utf8'), /<p>Here is point one\.<\/p>/);
});

test('POST /deck/edit/rewrite: the slide text, tightened by the agent run by run, HELD for review, then applied in ONE undo', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  // a fake agent: answers the numbered runs back, "Alpha" tightened to "A";
  // on the slide with "Beta" it answers with markup, which the check refuses
  writeFakeBin(bin, 'claude', [
    "const prompt = process.argv[process.argv.indexOf('-p') + 1] ?? '';",
    "const runs = prompt.split('# Runs\\n\\n')[1] ?? '';",
    "console.log(runs.includes('Beta') ? runs.replace('Beta', '<b>Beta</b>') : runs.replace('Alpha', 'A'));",
  ].join('\n'));
  const { base } = await startEdit(t, dir, { env: { PATH: bin } });

  assert.equal((await post(base, '/deck/edit/rewrite', { slides: 'all', tool: 'nope' })).status, 400, 'an unknown tool is refused');
  assert.equal((await post(base, '/deck/edit/rewrite', { slides: 'all', tool: 'custom' })).status, 400, 'custom needs an instruction');
  const started = await (await post(base, '/deck/edit/rewrite', { slides: 'all', tool: 'tighten' })).json();
  assert.deepEqual({ ok: started.ok, of: started.of, agent: started.agent, kind: started.kind }, { ok: true, of: 2, agent: 'claude', kind: 'tighten' });
  assert.equal((await post(base, '/deck/edit/rewrite', { slides: 'all', tool: 'tighten' })).status, 409, 'one run at a time');

  let p = null;
  for (let i = 0; i < 200; i++) {
    p = await (await fetch(base + '/deck/ping')).json();
    if (p.candidate?.id) break;
    await new Promise((res) => setTimeout(res, 50));
  }
  assert.ok(p?.candidate?.id, 'held for review');
  assert.equal(readFileSync(deck, 'utf8'), DECK, 'nothing written');
  const c = await (await fetch(`${base}/deck/edit/candidate`)).json();
  assert.equal(c.what, 'text: tightened');
  assert.equal(c.kind, 'text');
  assert.deepEqual(c.units.map((u) => [u.key, u.kind, u.notesOnly ?? false]), [['s1', 'changed', false]], 'the slide text changed, so the slide looks different');
  assert.deepEqual(c.left.map((l) => l.slide), [2]);
  assert.match(c.left[0].why, /markup/);
  const after = await (await fetch(`${base}/deck/edit/candidate/at?id=${c.id}&side=after`)).text();
  assert.match(after, /<h2>A<\/h2>/);

  const applied = await (await post(base, '/deck/edit/candidate/apply', { id: c.id, take: ['s1'] })).json();
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.commit.subject, 'text: tightened on "A"');
  assert.match(readFileSync(deck, 'utf8'), /<h2>A<\/h2>/);
  assert.match(readFileSync(deck, 'utf8'), /<h2>Beta<\/h2>/, 'the refused slide is as it was');
  await post(base, '/deck/edit/undo');
  assert.equal(readFileSync(deck, 'utf8'), DECK, 'Z takes the apply back');
});

test('POST /deck/edit/enhance with no agent on the machine is a 400 that says so', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK.replace('<h2>Beta</h2>', '<h2>Beta</h2><aside class="notes"><p>Words.</p></aside>'));
  const { base } = await startEdit(t, dir, { env: { PATH: '' } });
  const r = await post(base, '/deck/edit/enhance', { slides: 'all' });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /no agent CLI|install one/);
});

// ── the server is loopback-only unless --remote (NO_TRUST#REMOTE) ─────────

test('--remote in write mode: the relay answers, the probe says so, and nothing else is widened', async (t) => {
  // The phone remote is the server's in either mode. Off this machine only
  // /deck/remote/* answers, with the token — allowRemote, tested in
  // no-trust.test.mjs — so a clicker no longer costs a second server.
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base, log } = await startEdit(t, dir, { extraArgs: ['--remote', '--host', '127.0.0.1'], env: { PATH: dir } });
  // The URL line is what startEdit waits for, and the remote's line follows
  // it — on Windows the gap was wide enough to read the log in between.
  for (let i = 0; i < 40 && !/remote: listening/.test(log()); i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(log(), /remote: listening on 127\.0\.0\.1/, 'the LAN URL is advertised');
  const ping = await (await fetch(base + '/deck/ping')).json();
  assert.equal(ping.phone, true);
  assert.equal(ping.noTrust, false, 'still write mode');
  assert.equal((await fetch(base + '/deck/remote/qr.svg')).status, 200, 'the QR has a URL to encode');
  const key = await (await post(base, '/deck/remote/key', { key: 'next' })).json();
  assert.equal(key.ok, true);
});

test('the edit server binds 127.0.0.1 — the LAN cannot even connect', async (t) => {
  const lan = lanAddress();
  if (!lan) return t.skip('no non-loopback IPv4 interface on this machine');
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base, log } = await startEdit(t, dir, { env: { PATH: dir } });
  const port = new URL(base).port;

  assert.doesNotMatch(log(), /remote:/, 'and advertises no LAN URL, because there is none');
  await assert.rejects(
    fetch(`http://${lan}:${port}/deck/ping`, { signal: AbortSignal.timeout(2000) }),
    'the LAN address must not be listening');
});

test('without --remote the controller still answers on loopback, and the QR refuses', async (t) => {
  // The relay is the server's in both modes: a deck on this machine gets its
  // position readout flag or no flag. What --remote adds is the LAN listener
  // and a QR with a URL a phone can use; without it the QR says so.
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  assert.equal((await fetch(base + '/deck/remote')).status, 200);
  const qr = await fetch(base + '/deck/remote/qr.svg');
  assert.equal(qr.status, 404);
  assert.match((await qr.json()).error, /--remote/);
  assert.equal((await (await fetch(base + '/deck/ping')).json()).phone, false);
});

// ── CSRF: a foreign web origin cannot drive the edit server (#222) ───────
//
// The threat is the user's OWN browser: while `decklight <deck>` runs on
// loopback, any page in any tab can fetch() this port, a presenter plugin runs
// in a sandboxed frame this server mounts, and a rebound hostname is
// same-origin with it. The gate is the request's Host, its Origin, and the
// per-run session token the deck page was served with (SPEC PRESENTING_EDITING).

test('isLoopbackOrigin reads a hostname, not a prefix', () => {
  for (const o of ['http://127.0.0.1:8788', 'http://localhost:5173', 'https://localhost', 'http://[::1]:9000']) {
    assert.equal(isLoopbackOrigin(o), true, o);
  }
  for (const o of ['https://evil.example', 'http://attacker.test:1234', 'http://127.0.0.1.evil.example', 'null-ish', 'null']) {
    assert.equal(isLoopbackOrigin(o), false, o);
  }
});

test('the session token: compared whole, in constant time, and never true for nothing', () => {
  const t = mintSession();
  assert.match(t, /^[A-Za-z0-9_-]{32}$/, '192 bits, URL-safe');
  assert.notEqual(mintSession(), t, 'a new one every run');
  assert.equal(tokenMatches(t, t), true);
  // a different length never reaches timingSafeEqual (it throws on one), and
  // is still just "no"
  for (const bad of [t.slice(0, -1), t + 'x', '', undefined, null, 5, [t], t.toUpperCase() === t ? t.toLowerCase() : t.toUpperCase()]) {
    assert.equal(tokenMatches(bad, t), false, String(bad));
  }
  // same length, one byte off: the constant-time path
  assert.equal(tokenMatches((t[0] === 'A' ? 'B' : 'A') + t.slice(1), t), false);
  // no token to compare against is never a match, even for an empty one
  for (const none of ['', undefined, null]) assert.equal(tokenMatches('', none), false);
});

test('the session reaches the page as a meta, after the doctype and never before it', () => {
  assert.equal(withSessionMeta('<!doctype html>\n<html></html>', 'tok'),
    '<!doctype html><meta name="decklight-token" content="tok">\n<html></html>');
  // a comment or a blank line ahead of the doctype stays ahead of it: a meta
  // before the doctype would put the deck in quirks mode
  assert.match(withSessionMeta('\n<!-- made by hand -->\n<!DOCTYPE html><p>', 'tok'), /^\n<!-- made by hand -->\n<!DOCTYPE html><meta /);
  // a `<!doctype` further in (a code sample, an inlined template) is not the document's
  assert.match(withSessionMeta('<p>about <!doctype html></p>', 'tok'), /^<meta name="decklight-token" content="tok"><p>/);
  assert.equal(withSessionMeta('<p>x</p>', null), '<p>x</p>', 'no token, no change');
});

test('gateRequest: Host, Origin and the session token, in that order', () => {
  const PORT = 8788, S = 'session-token-session-token-0000', R = 'phone-token';
  const OWN = `http://127.0.0.1:${PORT}`;
  const req = (path, { method = 'GET', origin, host = `127.0.0.1:${PORT}`, token, addr = '127.0.0.1' } = {}) => ({
    method, url: path, socket: { remoteAddress: addr },
    headers: { ...(host === null ? {} : { host }), ...(origin === undefined ? {} : { origin }), ...(token === undefined ? {} : { 'x-decklight-token': token }) },
  });
  const routes = new Set(['GET /deck/ping', 'GET /deck/events', 'POST /deck/edit/agent', 'GET /deck/edit/history',
    'POST /deck/review/submit', 'POST /deck/review/comments', 'GET /deck/review/comments', 'POST /deck/upstream/pull']);
  const opts = { port: PORT, session: S, remote: null, lanHosts: [],
    routed: (m, p) => routes.has(`${m} ${p}`) || p === '/deck/remote' || p.startsWith('/deck/remote/') };
  const gate = (path, o) => gateRequest(req(path, o), opts);
  const ok = (path, o, why) => assert.equal(gate(path, o).ok, true, why ?? `${path} ${JSON.stringify(o)}`);
  const no = (path, o, why) => {
    const g = gate(path, o);
    assert.equal(g.ok, false, why ?? `${path} ${JSON.stringify(o)}`);
    assert.equal(g.status, 403);
    assert.equal(g.cors, undefined, 'a refusal grants no CORS');
  };
  const POST = { method: 'POST' };

  // ── no Origin: the CLI, a test, a same-origin GET. The token decides.
  ok('/deck/edit/history', { token: S });
  ok('/deck/edit/agent', { ...POST, token: S });
  no('/deck/edit/history', {}, 'missing token');
  no('/deck/edit/agent', POST, 'missing token on a state-changing route');
  no('/deck/edit/agent', { ...POST, token: 'x'.repeat(S.length) }, 'wrong token, right length');
  no('/deck/edit/agent', { ...POST, token: S + 'x' }, 'wrong token, wrong length');
  no('/deck/edit/agent', { ...POST, token: '' }, 'empty token');

  // ── own origin, at any of this server's names: answered WITH the token only
  for (const own of [OWN, `http://localhost:${PORT}`, `http://[::1]:${PORT}`]) {
    ok('/deck/edit/agent', { ...POST, origin: own, token: S }, own);
    no('/deck/edit/agent', { ...POST, origin: own }, `${own} without the token`);
  }
  // ── another loopback port: a different server's page, token or not
  no('/deck/edit/agent', { ...POST, origin: 'http://127.0.0.1:5173', token: S });
  no('/deck/edit/history', { origin: 'http://localhost:5173', token: S });
  // ── `null`: a sandboxed frame (a presenter plugin) or a deck opened from disk
  no('/deck/edit/agent', { ...POST, origin: 'null' });
  no('/deck/edit/agent', { ...POST, origin: 'null', token: S }, 'even holding the token');
  no('/deck/edit/history', { origin: 'null', token: S });
  no('/deck.html', { origin: 'null' }, 'nor may it read the deck page, where the token is');
  // ── foreign
  no('/deck/edit/agent', { ...POST, origin: 'https://evil.example', token: S });
  no('/deck/ping', { origin: 'https://evil.example' });
  no('/deck.html', { origin: 'https://evil.example' });

  // ── a bad Host is refused on every path, whatever else is right
  for (const host of ['attacker.example:8788', 'attacker.example', '127.0.0.1:9999', '127.0.0.1', '', null, '127.0.0.1.evil.example:8788']) {
    for (const [path, o] of [['/deck/ping', {}], ['/', {}], ['/deck.html', {}], ['/deck/edit/history', { token: S }],
      ['/deck/edit/agent', { ...POST, origin: OWN, token: S }], ['/deck/remote', {}], ['/deck/remote/key', { ...POST, token: S }]]) {
      no(path, { ...o, host }, `Host ${host} on ${path}`);
    }
  }
  for (const host of ownHosts(PORT)) ok('/deck/edit/history', { host, token: S }, host);
  ok('/deck/edit/history', { host: `LOCALHOST:${PORT}`, token: S }, 'a hostname is case-insensitive');
  assert.deepEqual(ownHosts(80), ['127.0.0.1:80', 'localhost:80', '[::1]:80', '127.0.0.1', 'localhost', '[::1]'], 'port 80 is also named bare');

  // ── what answers without a token: the deck, its files, and the ping
  ok('/', {}); ok('/deck.html', {}); ok('/img/logo.png', { origin: OWN });
  assert.equal(gate('/deck.html', {}).session, false);
  // the ping: a deck opened from disk still learns a server is there (and is
  // the only thing a `null` origin may read), but is not taken for the page
  const disk = gate('/deck/ping', { origin: 'null' });
  assert.equal(disk.ok, true);
  assert.equal(disk.session, false);
  assert.deepEqual(disk.cors, { 'access-control-allow-origin': 'null', vary: 'Origin' });
  assert.equal(gate('/deck/ping', { origin: 'null', token: S }).session, false, 'a null origin is never the page, token or not');
  assert.deepEqual(gate('/deck/ping', {}), { ok: true, url: new URL('http://x/deck/ping'), session: false, cors: {} });
  assert.equal(gate('/deck/ping', { token: S }).session, true);
  assert.equal(gate('/deck/ping', { origin: OWN, token: S }).session, true);
  assert.equal(gate('/deck/ping', { origin: OWN, token: 'nope' }).session, false);
  no('/deck/ping', { origin: 'http://127.0.0.1:5173' });
  // …and only as a GET
  no('/deck/ping', { method: 'OPTIONS', origin: 'null', host: 'attacker.example' });

  // ── a GET may carry the token in the URL (an event stream, a frame, an image); a POST may not
  ok(`/deck/events?t=${S}`, {});
  no('/deck/events?t=wrong', {});
  no(`/deck/edit/agent?t=${S}`, POST, 'a POST takes it in the header only');
  no(`/deck/events?t=${S}`, { origin: 'null' });

  // ── routes that act for a reader: this server's own page, never a bare caller
  for (const path of ['/deck/review/submit', '/deck/review/comments', '/deck/upstream/pull']) {
    ok(path, { ...POST, origin: OWN, token: S }, path);
    no(path, { ...POST, token: S }, `${path} with no Origin`);
    no(path, { ...POST, origin: OWN }, `${path} without the token`);
    no(path, { ...POST, origin: 'null', token: S }, `${path} from a sandboxed frame`);
    no(path, { ...POST, origin: 'http://127.0.0.1:9999', token: S }, `${path} from another loopback port`);
  }
  ok('/deck/review/comments', { token: S }, 'reading them is an ordinary route');

  // ── the phone remote, on this machine: the same check as everything else
  ok('/deck/remote', {}, 'the controller page is a navigation');
  ok('/deck/remote/key', { ...POST, origin: OWN, token: S });
  no('/deck/remote/key', { ...POST, origin: OWN }, 'own origin, no token');
  no('/deck/remote/key', POST, 'no origin, no token');
  no('/deck/remote/key', { ...POST, origin: 'http://127.0.0.1:5173', token: S }, 'another loopback page');
  no('/deck/remote/key', { ...POST, origin: 'null', token: S });
  no('/deck/remote/qr.svg', {}, 'the QR carries the phone\'s token');
  ok(`/deck/remote/qr.svg?t=${S}`, {});
  no('/deck/remote/pos', POST);

  // ── with --remote: the phone, off this machine, with ITS token and the printed address
  const far = { ...opts, remote: R, lanHosts: ['192.168.1.20:8788'] };
  const phone = (path, o = {}) => gateRequest(req(path, { addr: '192.168.1.77', host: '192.168.1.20:8788', ...o }), far);
  assert.equal(phone(`/deck/remote?t=${R}`).ok, true);
  assert.equal(phone(`/deck/remote/key?t=${R}`, POST).ok, true);
  assert.equal(phone('/deck/remote/key', { ...POST, token: R }).ok, true, 'or in the header');
  assert.equal(phone(`/deck/remote/events?t=${R}`).ok, true);
  assert.equal(phone('/deck/remote/key', POST).ok, false, 'no token');
  assert.equal(phone(`/deck/remote/key?t=${S}`, POST).ok, false, 'the session is not the phone\'s token');
  assert.equal(phone(`/deck/remote/qr.svg?t=${R}`).ok, false, 'the QR is the deck\'s');
  assert.equal(phone(`/deck/remote/pos?t=${R}`, POST).ok, false, 'and so are position reports');
  assert.equal(phone(`/deck/ping?t=${R}`).ok, false, 'nothing but the remote answers off this machine');
  assert.equal(phone(`/deck.html?t=${R}`).ok, false);
  assert.equal(phone(`/deck/remote/key?t=${R}`, { ...POST, host: 'attacker.example:8788' }).ok, false, 'a rebound name');
  // the LAN address names the remote and nothing else, even from this machine
  assert.equal(gateRequest(req('/deck/edit/history', { host: '192.168.1.20:8788', token: S }), far).ok, false);
  // on this machine the phone's token works where the phone's would, and not for the deck's own
  assert.equal(gateRequest(req(`/deck/remote/key?t=${R}`, POST), far).ok, true);
  assert.equal(gateRequest(req(`/deck/remote/qr.svg?t=${R}`), far).ok, false);
  // without --remote there is no phone token to match, and no LAN host
  assert.equal(gateRequest(req('/deck/remote/key?t=', POST), opts).ok, false);

  assert.equal(isOwnOrigin({ headers: {} }, PORT), false, 'an absent Origin is not this server\'s');
});

// http.request, not fetch: nothing here is added for the caller (no session
// token, no Origin), so each test sends exactly the headers it names.
function rawReq(base, { method = 'GET', path = '/deck/ping', headers = {}, body } = {}) {
  const u = new URL(base + path);
  return new Promise((resolve, reject) => {
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname + u.search, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    r.on('error', reject);
    if (body !== undefined) r.write(body);
    r.end();
  });
}

test('a foreign web origin is refused at every /deck/edit/* route, with no CORS grant', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const EVIL = 'https://evil.example';

  // the RCE vector itself: a POST that runs a coding agent against the deck dir
  const agent = await rawReq(base, {
    method: 'POST', path: '/deck/edit/agent', body: JSON.stringify({ prompt: 'rm the repo' }),
    headers: { origin: EVIL, 'content-type': 'application/json' },
  });
  assert.equal(agent.status, 403, 'the agent endpoint refuses a foreign origin');
  assert.notEqual(agent.headers['access-control-allow-origin'], '*', 'and hands out no wildcard grant');
  assert.notEqual(agent.headers['access-control-allow-origin'], EVIL, 'nor echoes the attacker back');

  // reads leak the deck too — refused the same way
  for (const path_ of ['/deck/ping', '/deck/edit/history']) {
    const r = await rawReq(base, { path: path_, headers: { origin: EVIL } });
    assert.equal(r.status, 403, path_);
  }
  // disk-writing mutations, all refused — including the one that writes a file
  // BESIDE the deck rather than the deck itself
  for (const [path_, payload] of [
    ['/deck/edit/slide/notes', { slide: 1, text: 'x' }], ['/deck/edit/restore', { ref: 'HEAD' }],
    ['/deck/edit/element/remove', { slide: 1, index: 0 }],
    ['/deck/edit/narration/record?slide=1&kind=wav&dir=voiceover', 'RIFF'],
  ]) {
    const r = await rawReq(base, {
      method: 'POST', path: path_, body: JSON.stringify(payload),
      headers: { origin: EVIL, 'content-type': 'application/json' },
    });
    assert.equal(r.status, 403, path_);
  }
  // and the browser's preflight for such a POST is refused before it is sent
  const pre = await rawReq(base, {
    method: 'OPTIONS', path: '/deck/edit/agent',
    headers: { origin: EVIL, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
  });
  assert.equal(pre.status, 403, 'the preflight itself is refused');
  assert.equal(pre.headers['access-control-allow-origin'], undefined);
  // holding the session token changes none of it: the origin is refused first
  const token = await sessionOf(base);
  const held = await rawReq(base, {
    method: 'POST', path: '/deck/edit/agent', body: JSON.stringify({ prompt: 'rm the repo' }),
    headers: { origin: EVIL, 'content-type': 'application/json', 'x-decklight-token': token },
  });
  assert.equal(held.status, 403);

  // the deck on disk is untouched by any of it — and nothing was written next
  // to it either
  assert.equal(readFileSync(path.join(dir, 'deck.html'), 'utf8'), DECK);
  assert.deepEqual(readdirSync(dir).sort(), ['deck.html']);
});

// ── ⇧V recordings land next to the deck (PRESENTING) ──────────────────────
// The bug this closes: the player handed every stitched slide to the browser's
// download path, so a recorded deck arrived as thirty slide-NN.wav in the OS
// download folder — never the deck's, which is the only folder `bundle` reads.

test('POST /deck/edit/narration writes the config, undoes like any other edit', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, BOOT_DECK('Decklight.init({});'));
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });

  const r = await (await post(base, '/deck/edit/narration',
    { files: 'voiceover', ext: 'wav', segments: true, label: 'My voice' })).json();
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  // a LIST, always: a deck carries as many tracks as you have voices, and the
  // one-track shape is the case where you happen to have one
  assert.match(readFileSync(deck, 'utf8'),
    /narration: \{ files: \[\{ label: 'My voice', dir: 'voiceover', ext: 'wav', segments: true \}\] \}/);

  // one door for every mutation, so Z takes this back like a notes edit
  assert.equal(r.undo, 1);
  await post(base, '/deck/edit/undo');
  assert.doesNotMatch(readFileSync(deck, 'utf8'), /narration:/);

  // the same three shapes /deck/edit/narration/record refuses for a folder — this one is
  // written INTO the deck, where a bad value is not a failed request but a
  // deck that no longer plays
  for (const bad of [{ files: '/etc' }, { files: '../..' }, { files: 'C:\\x' },
    { files: '' }, { files: 5 }, { files: 'ok', ext: '../x' }, { files: 'ok', segments: 'yes' }]) {
    assert.equal((await post(base, '/deck/edit/narration', bad)).status, 400, JSON.stringify(bad));
  }
});

test('a second voice is ADDED to the deck, never written over the first', async (t) => {
  // The bug this closes, in one test. A deck carrying four cloned voices and
  // the system one had them all replaced the moment somebody recorded a sixth
  // — which is precisely when a multi-track deck exists.
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, BOOT_DECK("Decklight.init({ narration: { files: ["
    + "{ label: 'Rachel · elevenlabs', dir: 'voices/rachel' }, "
    + "{ label: 'Adam · elevenlabs', dir: 'voices/adam' }] } });"));
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });

  await post(base, '/deck/edit/narration',
    { files: 'voices/me', ext: 'wav', segments: true, label: 'My voice' });
  let html = readFileSync(deck, 'utf8');
  assert.match(html, /voices\/rachel/, 'the first cloned voice survives');
  assert.match(html, /voices\/adam/, 'and the second');
  assert.match(html, /label: 'My voice', dir: 'voices\/me'/);

  // …and recording into the same folder again UPDATES it rather than listing
  // it twice — the picker must not show one folder as two rows
  await post(base, '/deck/edit/narration',
    { files: 'voices/me', ext: 'wav', segments: true, label: 'My voice, take 2' });
  html = readFileSync(deck, 'utf8');
  assert.equal(html.match(/dir: 'voices\/me'/g).length, 1);
  assert.match(html, /My voice, take 2/);
  assert.doesNotMatch(html, /label: 'My voice',/);
  assert.equal(html.match(/dir: 'voices\//g).length, 3, 'three tracks, still');
});

test('updating a track keeps the keys the update does not mention (#926)', () => {
  // A take with no ⟨CLICK⟩ sends no `segments`; replacing the entry wholesale
  // read that as "segments off", and a folder of per-beat files went back to
  // playing whole slides.
  const UPDATE = { label: 'My voice', dir: 'voices/me', ext: 'wav' };
  const lit = initOf(upsertNarrationTrack(boot("Decklight.init({ narration: { files: ["
    + "{ label: 'Old', dir: 'voices/me', ext: 'wav', segments: true, rate: 1.1 }, { dir: 'voices/adam' }] } });"), UPDATE));
  assert.match(lit, /\{ label: 'My voice', dir: 'voices\/me', ext: 'wav', segments: true, rate: 1\.1 \}/);
  assert.match(lit, /\{ dir: 'voices\/adam' \}/, 'the other track is untouched');
  // a key the entry did not have is added beside the ones it did
  assert.match(initOf(upsertNarrationTrack(boot("Decklight.init({ narration: { files: [{ dir: 'voices/me' }] } });"),
    { ...UPDATE, segments: true })), /\{ dir: 'voices\/me', label: 'My voice', ext: 'wav', segments: true \}/);
  // the one-string form naming the same folder carries its `segments` across
  assert.match(initOf(upsertNarrationTrack(boot("Decklight.init({ narration: { files: 'voices/me', segments: true } });"), UPDATE)),
    /\{ label: 'My voice', dir: 'voices\/me', segments: true, ext: 'wav' \}/);

  // …and a deck as data merges the same way
  const json = (cfg) => '<!doctype html><div class="decklight"><section><h1>x</h1></section></div>\n'
    + `<script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>\n`;
  const read = (html) => JSON.parse(/data-decklight-config>([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.deepEqual(read(upsertNarrationTrack(json({ narration: { files: [
    { label: 'Old', dir: 'voices/me', ext: 'wav', segments: true, note: 'by hand' }] } }), UPDATE)).narration.files,
  [{ label: 'My voice', dir: 'voices/me', ext: 'wav', segments: true, note: 'by hand' }]);
  assert.deepEqual(read(upsertNarrationTrack(json({ narration: { files: 'voices/me', segments: true } }), UPDATE)).narration.files,
    [{ label: 'My voice', dir: 'voices/me', segments: true, ext: 'wav' }]);
});

test('POST /deck/edit/narration reads `segments` off the folder, not the take (#926)', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, BOOT_DECK('Decklight.init({});'));
  mkdirSync(path.join(dir, 'voices', 'me'), { recursive: true });
  for (const f of ['slide-01-01.wav', 'slide-01-02.wav', 'slide-02.wav']) writeFileSync(path.join(dir, 'voices', 'me', f), 'RIFF');
  mkdirSync(path.join(dir, 'voices', 'whole'), { recursive: true });
  writeFileSync(path.join(dir, 'voices', 'whole', 'slide-01.wav'), 'RIFF');
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });

  // a beat-less take into a folder of beats still plays by beats
  await post(base, '/deck/edit/narration', { files: 'voices/me', ext: 'wav', label: 'My voice' });
  assert.match(readFileSync(deck, 'utf8'), /dir: 'voices\/me', ext: 'wav', segments: true/);
  // a folder of whole slides is not opted in
  await post(base, '/deck/edit/narration', { files: 'voices/whole', ext: 'wav', label: 'Whole' });
  assert.match(readFileSync(deck, 'utf8'), /\{ label: 'Whole', dir: 'voices\/whole', ext: 'wav' \}/);
  // and an explicit `false` still turns a track's beats off
  await post(base, '/deck/edit/narration', { files: 'voices/me', ext: 'wav', segments: false, label: 'My voice' });
  assert.match(readFileSync(deck, 'utf8'), /dir: 'voices\/me', ext: 'wav', segments: false/);
});

test('POST /deck/edit/narration says WHY when a deck builds its config elsewhere', async (t) => {
  // Not a failure of this server — a deck whose config is not a literal at the
  // call site. Naming that is the difference between "paste this line" and
  // "it did not work".
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, BOOT_DECK('const cfg = { theme: 1 }; Decklight.init(cfg);'));
  const before = readFileSync(deck, 'utf8');
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });

  const res = await post(base, '/deck/edit/narration', { files: 'voiceover', ext: 'wav' });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /outside the Decklight\.init/);
  assert.equal(readFileSync(deck, 'utf8'), before, 'and it wrote nothing');
});

test('POST /deck/edit/narration/record writes slide-NN.wav into a folder beside the deck', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });

  const wav = Buffer.from('RIFF....WAVEfmt ');
  const r = await (await fetch(base + '/deck/edit/narration/record?slide=7&kind=wav&dir=voiceover', {
    method: 'POST', body: wav,
  })).json();
  assert.deepEqual(r, { ok: true, dir: 'voiceover', file: 'slide-07.wav' });
  // the folder is created on demand, and the bytes arrive intact — a string
  // read would have mangled them
  assert.deepEqual(readFileSync(path.join(dir, 'voiceover', 'slide-07.wav')), wav);

  // the character's sidecar rides the same route under the name bundle looks for
  const tl = JSON.stringify({ frames: [] });
  const v = await (await fetch(base + '/deck/edit/narration/record?slide=7&kind=visemes&dir=voiceover', {
    method: 'POST', body: tl,
  })).json();
  assert.equal(v.file, 'slide-07.visemes.json');
  // …stamped with the WAV it was cut from (#1244), so no reader takes it for
  // the lip-sync of a later take
  const { audioStamp } = await import('../tools/viseme-match.mjs');
  const sidecar = path.join(dir, 'voiceover', 'slide-07.visemes.json');
  assert.deepEqual(JSON.parse(readFileSync(sidecar, 'utf8')), { frames: [], audio: audioStamp(wav) });

  // A new take of the audio takes the old sidecar away: when the deck cannot
  // cut a new one (the bridge is down), nothing is left to mouth the old take.
  await fetch(base + '/deck/edit/narration/record?slide=7&kind=wav&dir=voiceover', { method: 'POST', body: Buffer.from('RIFF....WAVEfmt 2') });
  assert.ok(!existsSync(sidecar), "the old take's sidecar is gone");

  // a deck that names its own narration folder records into THAT one
  await fetch(base + '/deck/edit/narration/record?slide=1&kind=wav&dir=audio%2Ftake-2', { method: 'POST', body: wav });
  assert.ok(existsSync(path.join(dir, 'audio', 'take-2', 'slide-01.wav')));
});

// #1244: the voice card is told which tracks' 2D-character lip-sync is not
// their audio's, and can ask for it to be cut again
test('GET /deck/edit/narration/tracks?character=viseme says whose lip-sync is stale; POST …/lipsync remakes it, or says how to get Rhubarb', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  // no Rhubarb on PATH, and none saved: XDG_CONFIG_HOME is this test's own
  const { base } = await startEdit(t, dir, { env: { PATH: dir, XDG_CONFIG_HOME: dir } });
  const vo = path.join(dir, 'voiceover');
  mkdirSync(vo, { recursive: true });
  const take1 = Buffer.from('RIFF....WAVEfmt one');
  writeFileSync(path.join(vo, 'slide-01.wav'), take1);
  writeFileSync(path.join(vo, 'slide-02.wav'), Buffer.from('RIFF....WAVEfmt two'));
  const { audioStamp } = await import('../tools/viseme-match.mjs');
  const tl = (audio) => JSON.stringify({ v: 1, cues: [{ t: 0, v: 'X' }], duration: 1, audio: audioStamp(audio) });
  writeFileSync(path.join(vo, 'slide-01.visemes.json'), tl(take1));
  writeFileSync(path.join(vo, 'slide-02.visemes.json'), tl(take1));   // slide 1's: another recording

  const track = async (q = '?character=viseme') => (await (await fetch(`${base}/deck/edit/narration/tracks${q}`)).json())
    .tracks.find((x) => x.dir === 'voiceover');
  assert.equal((await track('')).lipsync, undefined, 'no 2D character, nothing to say');
  const l = (await track()).lipsync;
  assert.equal(l.of, 2);
  assert.equal(l.stale, 1);
  assert.match(l.why, /^slide-02: it was made from another recording/);

  // no Rhubarb here (as in CI): the job still starts, reading the mouth from the voice
  const r = await fetch(`${base}/deck/edit/narration/lipsync?dir=voiceover`, { method: 'POST' });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.running, true);
  assert.equal(j.total, 1);
  assert.equal(j.fromVoice, true);
  // these WAVs are stand-ins no decoder can read: the job ends, saying so, and is not left running
  let job;
  for (let i = 0; i < 100 && (job = (await track()).lipsync.job)?.running; i++) await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(job?.running, false);
  // a folder outside the deck is refused before anything is read
  assert.equal((await fetch(`${base}/deck/edit/narration/lipsync?dir=..%2Fx`, { method: 'POST' })).status, 400);

  // up to date: nothing to cut, whatever is installed
  writeFileSync(path.join(vo, 'slide-02.visemes.json'), tl(readFileSync(path.join(vo, 'slide-02.wav'))));
  assert.equal((await track()).lipsync.stale, 0);
  assert.deepEqual(await (await fetch(`${base}/deck/edit/narration/lipsync?dir=voiceover`, { method: 'POST' })).json(),
    { ok: true, total: 0, done: 0, made: 0, error: null, running: false });
});

// ── ⇧R: one file per ⟨CLICK⟩ beat, which is what steps the builds ─────────
test('POST /deck/edit/narration/record?seg writes slide-NN-KK.wav — and refuses a seg it cannot name', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const wav = Buffer.from('RIFF....WAVEfmt seg');

  const r = await (await fetch(base + '/deck/edit/narration/record?slide=4&kind=wav&seg=2&dir=voiceover', {
    method: 'POST', body: wav,
  })).json();
  // zero-padded on BOTH halves — the name tools/voiceover.mjs writes and the
  // runtime resolves; one unpadded field and the whole track goes missing
  assert.deepEqual(r, { ok: true, dir: 'voiceover', file: 'slide-04-02.wav' });
  assert.deepEqual(readFileSync(path.join(dir, 'voiceover', 'slide-04-02.wav')), wav);

  // the whole-slide file is still its own name — the two live side by side,
  // because every reader that predates segments only knows the short one
  await fetch(base + '/deck/edit/narration/record?slide=4&kind=wav&dir=voiceover', { method: 'POST', body: wav });
  assert.deepEqual(readdirSync(path.join(dir, 'voiceover')).sort(), ['slide-04-02.wav', 'slide-04.wav']);

  const post = (qs) => fetch(`${base}/deck/edit/narration/record?${qs}`, { method: 'POST', body: 'x' });
  // `seg` is half of a filename this server builds, so it is bounded exactly
  // like `slide`
  for (const bad of ['seg=0', 'seg=-1', 'seg=1.5', 'seg=x', 'seg=1000', 'seg=..%2F..%2Fx']) {
    assert.equal((await post(`slide=1&kind=wav&${bad}&dir=voiceover`)).status, 400, bad);
  }
  assert.deepEqual(readdirSync(path.join(dir, 'voiceover')).sort(), ['slide-04-02.wav', 'slide-04.wav']);

  // A viseme sidecar is cut per beat too, for the same reason the audio is:
  // the player plays one beat at a time, so a timeline for the whole slide
  // starts at zero against every one of them.
  const tl = JSON.stringify({ cues: [], duration: 0.4 });
  const v = await (await fetch(base + '/deck/edit/narration/record?slide=4&kind=visemes&seg=2&dir=voiceover', {
    method: 'POST', body: tl,
  })).json();
  assert.equal(v.file, 'slide-04-02.visemes.json');
  const { audioStamp } = await import('../tools/viseme-match.mjs');
  assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'voiceover', 'slide-04-02.visemes.json'), 'utf8')),
    { ...JSON.parse(tl), audio: audioStamp(wav) }, "stamped with the BEAT's audio, not the slide's");
});

// ── the Camera option: your face, filmed with every beat ─────────────────
/** A 16-bit mono WAV of `secs` of silence. */
const silentWav = (secs, rate = 24000) => {
  const data = Math.round(secs * rate) * 2;
  const b = Buffer.alloc(44 + data);
  b.write('RIFF', 0); b.writeUInt32LE(36 + data, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(data, 40);
  return b;
};
const ffmpegDir = (() => { try { return path.dirname(execFileSync('which', ['ffmpeg'], { encoding: 'utf8' }).trim()); } catch { return null; } })();

test('POST /deck/edit/narration/record?kind=face makes each beat\'s clip, joins the slide\'s, and a missing beat takes the slide\'s away', { skip: !ffmpegDir || process.platform === 'win32' }, async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: `${ffmpegDir}:${dir}` } });
  const take = (secs) => execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=30', '-t', String(secs), '-c:v', 'libvpx', '-f', 'webm', '-'], { maxBuffer: 1 << 26 });
  const post = (qs, body) => fetch(`${base}/deck/edit/narration/record?${qs}&dir=voices%2Fme`, { method: 'POST', ...(body ? { body } : {}) }).then((r) => r.json());
  const me = (f) => path.join(dir, 'voices', 'me', f);

  // the WAV first, then the beat's film: the clip comes out as long as the WAV
  await post('slide=3&kind=wav&seg=1', silentWav(1.2));
  assert.deepEqual(await post('slide=3&kind=face&seg=1', take(2)), { ok: true, dir: 'voices/me', file: 'slide-03-01.mp4' });
  await post('slide=3&kind=wav&seg=2', silentWav(0.8));
  assert.equal((await post('slide=3&kind=face&seg=2', take(0.5))).ok, true);
  const j = await post('slide=3&kind=face-join&segs=1,2');
  assert.deepEqual(j, { ok: true, dir: 'voices/me', file: 'slide-03.mp4' });
  const secs = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', me('slide-03.mp4')]).toString());
  assert.ok(Math.abs(secs - 2) <= 0.081, `the slide's face runs as long as its voice: ${secs}`);
  assert.ok(!readdirSync(path.join(dir, 'voices', 'me')).some((f) => /\.(take|tmp\.mp4|list\.txt)$/.test(f)), 'no scratch left beside the clips');

  // a beat of the slide recorded without the camera: the slide's clip would
  // show a face saying something else, so it goes, and the answer says which
  const miss = await post('slide=3&kind=face-join&segs=1,2,3');
  assert.deepEqual(miss, { ok: false, dir: 'voices/me', missing: [3] });
  assert.equal(existsSync(me('slide-03.mp4')), false);

  // and the shape is checked, like seg's
  for (const bad of ['segs=', 'segs=0', 'segs=1,x', 'segs=1000']) {
    assert.equal((await fetch(`${base}/deck/edit/narration/record?slide=3&kind=face-join&${bad}&dir=voices%2Fme`, { method: 'POST' })).status, 400, bad);
  }
});

test('POST /deck/edit/narration/record?kind=face without ffmpeg says so, and writes nothing', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const r = await fetch(`${base}/deck/edit/narration/record?slide=1&kind=face&dir=voices%2Fme`, { method: 'POST', body: 'webm' });
  assert.equal(r.status, 501);
  assert.match((await r.json()).error, /ffmpeg/);
  assert.equal(existsSync(path.join(dir, 'voices', 'me', 'slide-01.mp4')), false);
});

test('a turn of a dialogue: its take is slide-NN-KK-tT.wav, its words the notes\' as they read now, and a turn not taken again stands (DIALOGUE)', async (t) => {
  const dir = tmp(t);
  const cfg = { narration: { voices: { presenter: { dir: 'voices/me' }, batchy: { engine: 'say', voice: 'Samantha' } } } };
  writeFileSync(path.join(dir, 'deck.html'), `<!doctype html><html><body><script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>
<div class="decklight"><section><h2>One</h2><aside class="notes"><p>Ask this.</p><p data-voice="batchy">The answer.</p><p data-voice="presenter">Close it.</p></aside></section></div></body></html>`);
  const { base } = await startEdit(t, dir);
  const me = path.join(dir, 'voices', 'me');
  const record = (q, body) => fetch(`${base}/deck/edit/narration/record?slide=1&${q}&dir=voices%2Fme`, { method: 'POST', body });
  assert.equal((await record('kind=wav&seg=1&turn=1', 'RIFF1')).status, 200);
  assert.equal((await record('kind=wav&seg=1&turn=3', 'RIFF3')).status, 200);
  assert.equal(readFileSync(path.join(me, 'slide-01-01-t3.wav'), 'utf8'), 'RIFF3');
  assert.equal((await record('kind=wav&turn=2', 'x')).status, 400, 'a turn is of a beat');
  assert.equal((await record('kind=visemes&seg=1&turn=2', '{}')).status, 400, 'a turn is audio');
  assert.equal((await record('kind=wav&seg=1&turn=0', 'x')).status, 400);
  const manifest = (slides) => record('kind=manifest', JSON.stringify({ mine: true, range: [1, 1], slides })).then((r) => r.json());
  assert.equal((await manifest({ 1: { segments: [], turns: ['slide-01-01-t1.wav', 'slide-01-01-t3.wav', '../x.wav'] } })).ok, true);
  const read = () => JSON.parse(readFileSync(path.join(me, 'manifest.json'), 'utf8')).slides[0].turns;
  assert.deepEqual(read(), [{ file: 'slide-01-01-t1.wav', words: 'Ask this.' }, { file: 'slide-01-01-t3.wav', words: 'Close it.' }]);
  for (const n of [1, 3]) writeFileSync(path.join(me, `slide-01-01-t${n}.mp4`), 'film');
  await manifest({ 1: { segments: [], turns: ['slide-01-01-t1.wav', 'slide-01-01-t3.wav'] } });
  assert.deepEqual(read().map((t) => t.face), [true, true]);
  const { tracks } = await (await fetch(`${base}/deck/edit/narration/tracks`)).json();
  assert.deepEqual(tracks.find((t) => t.dir === 'voices/me')?.faces, [1]);
  // the first turn taken again alone: the third stands
  await record('kind=wav&seg=1&turn=1', 'new audio');
  assert.equal((await manifest({ 1: { segments: [], turns: ['slide-01-01-t1.wav'] } })).ok, true);
  assert.deepEqual(read(), [{ file: 'slide-01-01-t1.wav', words: 'Ask this.' }, { file: 'slide-01-01-t3.wav', face: true, words: 'Close it.' }]);
  assert.ok(!existsSync(path.join(me, 'slide-01-01-t1.mp4')));
  assert.ok(existsSync(path.join(me, 'slide-01-01-t3.mp4')));
});

// #1392: the joined track is ready to play with the character once it is built
test('POST /deck/edit/narration/dialogue: the beats it built get their lip-sync, and only they do; none without a character', async (t) => {
  /** Half a second of a tone: something a mouth can be read from. */
  const tone = (hz) => {
    const n = 12000, b = Buffer.alloc(44 + 2 * n);
    b.write('RIFF', 0); b.writeUInt32LE(36 + 2 * n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28);
    b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(2 * n, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * hz * i) / 24000)), 44 + 2 * i);
    return b;
  };
  for (const [what, onScreen, makes] of [['a voice has a character', { svg: '#batchy' }, true], ['nobody is drawn', undefined, false]]) {
    const dir = tmp(t);
    const cfg = { narration: { voices: { presenter: { dir: 'voices/me' }, batchy: { dir: 'voices/b', ...(onScreen ? { onScreen } : {}) } } } };
    writeFileSync(path.join(dir, 'deck.html'), `<!doctype html><html><body><script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>
<div class="decklight"><section><h2>One</h2><aside class="notes"><p>Ask this.</p>[click]<p data-voice="batchy">The answer.</p></aside></section></div></body></html>`);
    for (const [voice, k] of [['me', 1], ['b', 2]]) {
      const d = path.join(dir, 'voices', voice);
      mkdirSync(d, { recursive: true });
      writeFileSync(path.join(d, `slide-01-0${k}.wav`), tone(200 * k));
      writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ recorder: 'mic', slides: [{ file: 'slide-01.wav', hash: 'x', segments: [{ file: `slide-01-0${k}.wav` }] }] }));
    }
    const { base } = await startEdit(t, dir, { env: { PATH: dir, XDG_CONFIG_HOME: dir } });
    const state = async () => (await (await fetch(`${base}/deck/edit/narration/tracks`)).json()).dialogue;
    const build = async (body = {}) => {
      await fetch(`${base}/deck/edit/narration/dialogue`, { method: 'POST', body: JSON.stringify(body) });
      let s;
      for (let i = 0; i < 150 && ((s = await state()).job?.running || s.lipsync?.running); i++) await new Promise((ok) => setTimeout(ok, 100));
      return s;
    };
    const s = await build();
    assert.equal(s.job.error, null, what);
    const sides = () => readdirSync(path.join(dir, 'voices', 'dialogue')).filter((f) => f.endsWith('.visemes.json')).sort();
    if (!makes) { assert.deepEqual(sides(), []); assert.equal(s.lipsync, undefined); continue; }
    assert.equal(s.lipsync.error, null);
    assert.deepEqual(sides(), ['slide-01-01.visemes.json', 'slide-01-02.visemes.json', 'slide-01.visemes.json']);
    // one voice records its beat again: that beat and the slide are cut again, the other stands
    const first = path.join(dir, 'voices', 'dialogue', 'slide-01-01.visemes.json');
    const before = statSync(first).mtimeMs;
    writeFileSync(path.join(dir, 'voices', 'b', 'slide-01-02.wav'), tone(700));
    const again = await build();
    assert.equal(again.lipsync.total, 2, 'the beat that moved, and its slide');
    assert.equal(statSync(first).mtimeMs, before);
    assert.equal(sides().length, 3);
  }
});

test('a slide filmed, then recorded again without the camera, loses its face, and only the face it was filmed with', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const me = path.join(dir, 'voices', 'me');
  mkdirSync(me, { recursive: true });
  const manifest = (slides) => fetch(`${base}/deck/edit/narration/record?slide=1&kind=manifest&dir=voices%2Fme`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mine: true, range: [1, 1], slides }),
  }).then((r) => r.json());

  for (const f of ['slide-01.mp4', 'slide-01-01.mp4', 'slide-01-02.mp4']) writeFileSync(path.join(me, f), 'clip');
  assert.equal((await manifest({ 1: { segments: [1, 2], face: true } })).ok, true);
  const setKey = (key, zoom, extras) => fetch(`${base}/deck/edit/narration/face-key`, {
    method: 'POST', body: JSON.stringify({ dir: 'voices/me', key, zoom, ...extras }),
  });
  const crop = { left: 15, right: 8, top: 4, bottom: 0 };
  assert.equal((await setKey('green', 1.5, { crop, spill: false })).status, 200);
  const read = () => JSON.parse(readFileSync(path.join(me, 'manifest.json'), 'utf8'));
  assert.equal(read().faceKey, 'green', 'the Camera checkbox sets the key with the take');
  assert.equal(JSON.parse(readFileSync(path.join(me, 'manifest.json'), 'utf8')).slides[0].face, true);
  assert.equal(readdirSync(me).filter((f) => f.endsWith('.mp4')).length, 3, 'filmed: kept');

  await manifest({ 1: { segments: [1, 2] } });
  assert.equal(read().faceKey, 'green', 'a voice-only retake keeps the track setting');
  assert.equal(read().faceZoom, 1.5);
  assert.deepEqual(read().faceCrop, crop);
  assert.equal(read().faceSpill, false);
  assert.equal((await setKey('off', 1, { crop: { ...crop, right: 85 } })).status, 400);
  assert.equal((await setKey('off', 4.5)).status, 400);
  assert.equal((await setKey('#777777')).status, 400);
  assert.equal(read().faceKey, 'green');
  assert.equal((await setKey('off')).status, 200);
  assert.equal('faceKey' in read(), false, 'the voice card can turn it off after the take');
  assert.deepEqual(readdirSync(me).filter((f) => f.endsWith('.mp4')), [], 'recorded again voice only: its face goes');
  assert.equal('face' in JSON.parse(readFileSync(path.join(me, 'manifest.json'), 'utf8')).slides[0], false);

  // a talking head `decklight lipsync` rendered is not the recorder's to take
  writeFileSync(path.join(me, 'slide-01.mp4'), 'rendered');
  await manifest({ 1: { segments: [1, 2] } });
  assert.equal(readFileSync(path.join(me, 'slide-01.mp4'), 'utf8'), 'rendered');
});

test('POST /deck/edit/narration/dialogue {slide, beat, turn}: one line said again, refused where it is not an AI voice\'s (#1391)', async (t) => {
  const dir = tmp(t);
  const cfg = { narration: { voices: { presenter: { dir: 'voices/me' }, batchy: { engine: 'say', voice: 'Samantha' } } } };
  writeFileSync(path.join(dir, 'deck.html'), `<!doctype html><html><body><script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>
<div class="decklight"><section><h2>One</h2><aside class="notes"><p>Ask this.</p>[click]<p data-voice="batchy">The answer.</p><p data-voice="presenter">Close it.</p></aside></section></div></body></html>`);
  // a joined track with a filmed beat is nobody's own recording: nothing records into it
  const joined = path.join(dir, 'voices', 'dialogue');
  mkdirSync(joined, { recursive: true });
  writeFileSync(path.join(joined, 'slide-01.wav'), 'x');
  writeFileSync(path.join(joined, 'manifest.json'), JSON.stringify({ recorder: 'dialogue', slides: [{ file: 'slide-01.wav', hash: 'x', face: true }] }));
  const { base } = await startEdit(t, dir);
  const { tracks } = await (await fetch(`${base}/deck/edit/narration/tracks`)).json();
  const seen = tracks.find((x) => x.dir === 'voices/dialogue');
  assert.deepEqual([seen.joined, seen.mine, seen.faces], [true, false, [1]]);
  const ask = async (body) => {
    const r = await fetch(`${base}/deck/edit/narration/dialogue`, { method: 'POST', body: JSON.stringify(body) });
    return [r.status, (await r.json()).error];
  };
  assert.deepEqual(await ask({ slide: 1, beat: 1 }), [409, 'that line is recorded: record it again']);
  assert.deepEqual(await ask({ slide: 1, beat: 2, turn: 2 }), [409, 'that line is recorded: record it again']);
  assert.deepEqual(await ask({ slide: 1, beat: 2 }), [400, 'say which turn of the beat']);
  for (const gone of [{ slide: 2, beat: 1 }, { slide: 1, beat: 3 }, { slide: 1, beat: 2, turn: 3 }, { slide: 1, beat: 1, turn: 1 }, { slide: 1 }]) {
    assert.equal((await ask(gone))[0], 409, JSON.stringify(gone));
  }
});

test('POST /deck/edit/narration/record names the folder only — never the file, and never one outside the deck', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const post = (qs) => fetch(`${base}/deck/edit/narration/record?${qs}`, { method: 'POST', body: 'x' });

  // the file name is built server-side, so the only lever a caller has is the
  // folder — and every way out of the served root is refused
  for (const bad of ['dir=..', 'dir=../..%2Fetc', 'dir=%2Fetc', 'dir=C%3A%5CWindows', 'dir=a%2F..%2F..%2Fb']) {
    assert.equal((await post(`slide=1&kind=wav&${bad}`)).status, 400, bad);
  }
  // and the shape of the request itself is checked before anything is written
  for (const bad of ['slide=0&kind=wav', 'slide=x&kind=wav', 'slide=1&kind=exe', 'slide=1']) {
    assert.equal((await post(bad)).status, 400, bad);
  }
  assert.deepEqual(readdirSync(dir).sort(), ['deck.html']);
});

test('a sandboxed frame (Origin: null) is refused at every route, with no CORS grant', async (t) => {
  // What a presenter plugin's frame sends, and what any page's
  // `<iframe sandbox="allow-scripts">` sends: Origin `null`.
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const token = await sessionOf(base);
  const json = { origin: 'null', 'content-type': 'application/json' };

  for (const [path_, payload] of [
    ['/deck/edit/agent', { prompt: 'x', agent: 'claude' }],
    ['/deck/edit/element/content', { slide: 1, index: 0, html: '<h2>owned</h2>' }],
    ['/deck/edit/slide/notes', { slide: 1, text: 'x' }],
    ['/deck/edit/commit', {}], ['/deck/edit/commit/push', {}], ['/deck/edit/publish', {}],
    ['/deck/edit/undo', undefined], ['/deck/edit/shutdown', undefined],
    ['/deck/review/submit', undefined], ['/deck/review/comments', { slide: 1, text: 'x' }],
    ['/deck/remote/key', { key: 'next' }], ['/deck/remote/pos', { i: 1, n: 2 }],
  ]) {
    // without the token, and (were it ever to leak) with it
    for (const extra of [{}, { 'x-decklight-token': token }]) {
      const r = await rawReq(base, { method: 'POST', path: path_, headers: { ...json, ...extra }, body: payload === undefined ? undefined : JSON.stringify(payload) });
      assert.equal(r.status, 403, path_);
      assert.equal(r.headers['access-control-allow-origin'], undefined, `${path_}: no CORS grant`);
    }
  }
  // reads: the element's source, the history, the comments, the stream, the QR, the deck itself
  for (const path_ of ['/deck/edit/element/source?slide=1&index=0', '/deck/edit/history', '/deck/review/comments',
    '/deck/events', '/deck/remote/qr.svg', '/deck/remote/events', '/', '/deck.html']) {
    const r = await rawReq(base, { path: path_, headers: { origin: 'null' } });
    assert.equal(r.status, 403, path_);
    assert.equal(r.headers['access-control-allow-origin'], undefined, `${path_}: no CORS grant`);
  }
  assert.equal(readFileSync(path.join(dir, 'deck.html'), 'utf8'), DECK, 'the deck is untouched');
  // …and the server is still up: the shutdown was refused too
  assert.equal((await rawReq(base, {})).status, 200);
});

test('no state-changing route answers without the session token, whatever the origin', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const token = await sessionOf(base);
  assert.match(token, /^[A-Za-z0-9_-]{32}$/, 'the deck page carries it');
  assert.doesNotMatch(readFileSync(path.join(dir, 'deck.html'), 'utf8'), /decklight-token/, 'the file never does');

  const notes = (headers) => rawReq(base, {
    method: 'POST', path: '/deck/edit/slide/notes', body: JSON.stringify({ slide: 1, text: 'said' }),
    headers: { 'content-type': 'application/json', ...headers },
  });
  // no Origin (curl, a script), the deck's own origin, another loopback page: all refused without it
  for (const headers of [{}, { origin: base }, { origin: base.replace('127.0.0.1', 'localhost') }, { origin: 'http://127.0.0.1:1' },
    { 'x-decklight-token': '' }, { 'x-decklight-token': 'A'.repeat(token.length) }, { origin: base, 'x-decklight-token': token.slice(0, -1) }]) {
    const r = await notes(headers);
    assert.equal(r.status, 403, JSON.stringify(headers));
    assert.equal(r.headers['access-control-allow-origin'], undefined);
  }
  assert.equal(readFileSync(path.join(dir, 'deck.html'), 'utf8'), DECK, 'nothing was written');
  // a POST does not take it in the URL
  assert.equal((await rawReq(base, { method: 'POST', path: `/deck/edit/undo?t=${token}` })).status, 403);
  // reads that return the deck's content are behind it too
  for (const path_ of ['/deck/edit/element/source?slide=1&index=0', '/deck/edit/history', '/deck/edit/config', '/deck/review/comments', '/deck/events']) {
    assert.equal((await rawReq(base, { path: path_ })).status, 403, path_);
  }

  // with it, from the deck's own origin, it is answered as before
  const ok = await notes({ origin: base, 'x-decklight-token': token });
  assert.equal(ok.status, 200, ok.body);
  assert.equal(JSON.parse(ok.body).ok, true);
  assert.match(readFileSync(path.join(dir, 'deck.html'), 'utf8'), /<aside class="notes">/);
  assert.equal(ok.headers['access-control-allow-origin'], undefined, 'same-origin needs no CORS, so none is granted');
  const src = await rawReq(base, { path: '/deck/edit/element/source?slide=1&index=0', headers: { 'x-decklight-token': token } });
  assert.equal(src.status, 200);
});

test('a request that does not name this server in Host is refused on every path', async (t) => {
  // DNS rebinding: attacker.example now resolves to 127.0.0.1, so the
  // attacker's page is same-origin with this server as the browser sees it.
  // Its requests carry its own hostname.
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  writeFileSync(path.join(dir, 'notes.txt'), 'beside the deck');
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const token = await sessionOf(base);
  const port = new URL(base).port;
  for (const host of [`attacker.example:${port}`, 'attacker.example', `127.0.0.1.attacker.example:${port}`]) {
    for (const [method, path_] of [['GET', '/'], ['GET', '/deck.html'], ['GET', '/notes.txt'], ['GET', '/deck/ping'],
      ['GET', '/deck/edit/history'], ['GET', '/deck/events'], ['GET', '/deck/remote'], ['POST', '/deck/edit/undo'], ['POST', '/deck/remote/key']]) {
      const r = await rawReq(base, { method, path: path_, headers: { host, 'x-decklight-token': token } });
      assert.equal(r.status, 403, `${method} ${path_} as ${host}`);
      assert.doesNotMatch(r.body, /decklight-token|beside the deck/);
    }
  }
  // the same file, asked for by this server's own name
  assert.equal((await rawReq(base, { path: '/notes.txt' })).body, 'beside the deck');
  assert.equal((await rawReq(base, { path: '/notes.txt', headers: { host: `localhost:${port}` } })).status, 200);
});

test('a disk ping discloses only the deck name and path fingerprints', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const token = await sessionOf(base);

  // a file://-opened deck probes with Origin: null — the double-click path
  const file = await rawReq(base, { path: '/deck/ping', headers: { origin: 'null' } });
  assert.equal(file.status, 200);
  assert.equal(file.headers['access-control-allow-origin'], 'null', 'it can read the answer');
  const { fileIds, ...identity } = JSON.parse(file.body);
  assert.deepEqual(identity, { ok: true, name: 'deck.html', session: false });
  assert.ok(fileIds?.length && fileIds.every((id) => /^[0-9a-f]{64}$/.test(id)));
  // …and a second decklight asking who holds the port (no Origin, no token) gets the same
  const cli = await rawReq(base, { path: '/deck/ping' });
  assert.deepEqual(JSON.parse(cli.body), { ok: true, name: 'deck.html', session: false });
  assert.equal(cli.headers['access-control-allow-origin'], undefined);
  // the token does not make a `null` origin the page
  const framed = await rawReq(base, { path: '/deck/ping', headers: { origin: 'null', 'x-decklight-token': token } });
  assert.deepEqual(JSON.parse(framed.body), { ...identity, fileIds });

  // the deck's own page gets the whole answer
  const own = JSON.parse((await rawReq(base, { path: '/deck/ping', headers: { 'x-decklight-token': token } })).body);
  assert.equal(own.session, true);
  assert.equal(own.noTrust, false);
  assert.ok(Array.isArray(own.agents) && own.review, 'the roster and the review block are the page\'s');

  // another loopback server's page is not this deck's: not even the ping
  assert.equal((await rawReq(base, { path: '/deck/ping', headers: { origin: 'http://127.0.0.1:1' } })).status, 403);
  // and a preflight is granted to nobody: the deck's own page never sends one
  for (const origin of [base, 'null']) {
    const pre = await rawReq(base, { method: 'OPTIONS', path: '/deck/edit/slide/notes',
      headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'x-decklight-token' } });
    assert.notEqual(pre.status, 204, origin);
    assert.equal(pre.headers['access-control-allow-origin'], undefined, origin);
    assert.equal(pre.headers['access-control-allow-headers'], undefined, origin);
  }
});

test('the phone remote on this machine: the deck\'s page may click, another tab may not', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const token = await sessionOf(base);
  const key = (headers) => rawReq(base, { method: 'POST', path: '/deck/remote/key', body: '{"key":"next"}', headers: { 'content-type': 'application/json', ...headers } });

  for (const headers of [{ origin: 'http://127.0.0.1:1' }, { origin: 'http://localhost:5173' }, { origin: 'null' }, { origin: 'https://evil.example' },
    { origin: base }, {}]) {
    const r = await key(headers);
    assert.equal(r.status, 403, JSON.stringify(headers));
    assert.equal(r.headers['access-control-allow-origin'], undefined, 'and no wildcard grant');
  }
  // another loopback page holding the token is still another page
  assert.equal((await key({ origin: 'http://127.0.0.1:1', 'x-decklight-token': token })).status, 403);
  const ok = await key({ origin: base, 'x-decklight-token': token });
  assert.equal(ok.status, 200, ok.body);
  assert.equal(JSON.parse(ok.body).key, 'next');
  // the controller page, opened on this machine, is handed the session; its own calls then pass
  const page = await rawReq(base, { path: '/deck/remote' });
  assert.equal(page.status, 200);
  assert.ok(page.body.includes(JSON.stringify(token)), 'the loopback controller carries the session');
  assert.equal(page.headers['access-control-allow-origin'], undefined);
});

test('a second decklight stops the first with the token it left for it; a caller without it cannot', async (t) => {
  // The clean takeover (port-conflict.mjs): the newcomer runs as the same
  // user, so it reads the session from a file only that user can read.
  const dir = tmp(t);
  const home = mkdtempSync(path.join(tmpdir(), 'decklight-home-'));
  t.after(() => rmTemp(home));
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir, DECKLIGHT_HOME: home } });
  const port = Number(new URL(base).port);
  const file = path.join(home, 'run', `${port}.json`);

  const left = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(left.token, await sessionOf(base), 'the token the page was served with');
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600, 'readable by this user only');
    assert.equal(statSync(path.dirname(file)).mode & 0o777, 0o700);
  }
  // not under the folder the server serves, and a dot-directory if it ever were
  assert.equal((await rawReq(base, { path: `/run/${port}.json` })).status, 404);

  // anyone else asking it to stop is refused, and it stays up
  assert.equal((await rawReq(base, { method: 'POST', path: '/deck/edit/shutdown' })).status, 403);
  assert.equal((await rawReq(base, { method: 'POST', path: '/deck/edit/shutdown', headers: { origin: 'null' } })).status, 403);
  assert.equal((await rawReq(base, {})).status, 200);

  const { shutdownEditServer } = await import('../cli/port-conflict.mjs');
  const before = process.env.DECKLIGHT_HOME;
  process.env.DECKLIGHT_HOME = home;
  t.after(() => { if (before === undefined) delete process.env.DECKLIGHT_HOME; else process.env.DECKLIGHT_HOME = before; });
  assert.equal(await shutdownEditServer(port), true, 'the newcomer stops it and the port is free');
  for (let i = 0; i < 40 && existsSync(file); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(existsSync(file), false, 'and the token goes with the server');
});

// ── when to commit (#128): the policy, and the untrusted message ───────────

test('resolveGitMode: agent by default, and a typo does not cost the safety net', () => {
  // agent is a superset of timer (the cadence still runs), so defaulting to it
  // adds real messages for agent edits without removing anyone's safety net
  assert.equal(resolveGitMode([]), 'agent');
  assert.equal(resolveGitMode(['--git']), 'agent');
  assert.equal(resolveGitMode(['--git-mode', 'timer']), 'timer');
  assert.equal(resolveGitMode(['--no-git']), 'off');
  assert.equal(resolveGitMode(['--git-mode', 'agent']), 'agent');
  assert.equal(resolveGitMode(['--git-mode', 'off']), 'off');
  // unrecognised falls back rather than throwing — losing autocommit to a
  // typo would be a worse outcome than ignoring it
  assert.equal(resolveGitMode(['--git-mode', 'nonsense']), 'agent');
  assert.equal(resolveGitMode(['--git-mode']), 'agent');
  // --no-git wins: it is the explicit "touch nothing"
  assert.equal(resolveGitMode(['--git-mode', 'agent', '--no-git']), 'off');
});

test('shouldCommit: the whole decision table', () => {
  // the cadence is the BACKSTOP and runs in agent mode too: an agent job only
  // sees edits it made, so hand edits (and agents driven from outside the A
  // flow) would otherwise reach git only via the Ctrl-C bookend
  assert.equal(shouldCommit('timer', { kind: 'timer' }), true);
  assert.equal(shouldCommit('agent', { kind: 'timer' }), true);
  assert.equal(shouldCommit('off', { kind: 'timer' }), false);
  // …but never WHILE a job is in flight, or it commits half an agent edit
  assert.equal(shouldCommit('agent', { kind: 'timer', agentBusy: true }), false);
  assert.equal(shouldCommit('timer', { kind: 'timer', agentBusy: true }), false);

  // an agent edit commits only in agent mode, and only when it worked AND changed something
  assert.equal(shouldCommit('agent', { kind: 'agent', ok: true, changed: true }), true);
  assert.equal(shouldCommit('agent', { kind: 'agent', ok: true, changed: false }), false);
  assert.equal(shouldCommit('agent', { kind: 'agent', ok: false, changed: true }), false);
  assert.equal(shouldCommit('timer', { kind: 'agent', ok: true, changed: true }), false);
  assert.equal(shouldCommit('off', { kind: 'agent', ok: true, changed: true }), false);

  // session bookends still commit in any live mode, and never when off
  assert.equal(shouldCommit('timer', { kind: 'bookend' }), true);
  assert.equal(shouldCommit('agent', { kind: 'bookend' }), true);
  assert.equal(shouldCommit('off', { kind: 'bookend' }), false);
});

test('commitSubject treats an agent message as the untrusted text it is', () => {
  assert.equal(commitSubject('split the video slides', 'fb'), 'split the video slides');
  // a subject is one line by definition
  assert.equal(commitSubject('first line\nsecond line', 'fb'), 'first line second line');
  assert.equal(commitSubject('  padded \t out  ', 'fb'), 'padded out');
  // nothing usable → the caller's fallback
  for (const empty of ['', '   ', '\n', null, undefined]) {
    assert.equal(commitSubject(empty, 'decklight: autosave'), 'decklight: autosave');
  }
  // never let it read as an option
  assert.match(commitSubject('--amend everything', 'fb'), /^agent: --amend/);
  assert.match(commitSubject('-f', 'fb'), /^agent: -f/);
  // capped, and the cap is visible rather than a silent truncation
  const long = commitSubject('x'.repeat(200), 'fb');
  assert.ok(long.length <= 72, `got ${long.length}`);
  assert.match(long, /…$/);
});

test('an agent can mark its own commit boundary, and cannot when git is off', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);

  // no repo and --no-git: the endpoint refuses rather than pretending
  const off = await startEdit(t, dir, { env: { PATH: dir }, extraArgs: ['--no-git'] });
  const refused = await post(off.base, '/deck/edit/commit', { message: 'nope' });
  assert.equal(refused.status, 409);

  // a real repo: the agent's message becomes the subject
  const repo = tmp(t);
  writeFileSync(path.join(repo, 'deck.html'), DECK);
  git(['init', '-q', '.'], repo);
  git(['config', 'user.email', 't@example.com'], repo);
  git(['config', 'user.name', 'Test'], repo);
  const on = await startEdit(t, repo, { extraArgs: ['--git'] });

  writeFileSync(path.join(repo, 'deck.html'), DECK.replace('Alpha', 'Beta'));
  const res = await post(on.base, '/deck/edit/commit', { message: 'split the crowded slides' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.committed, true);
  assert.equal(body.subject, 'split the crowded slides');
  assert.match(git(['log', '-1', '--format=%s'], repo), /split the crowded slides/);

  // K commits the review sidecar WITH the deck (REVIEW): a resolve the
  // author pressed R for is counted as work to commit, and lands in the
  // same commit the deck does, so the reviewer sees it after the push
  const resolved = await post(on.base, '/deck/review/comments', { op: 'resolve', re: 'yc9lhw' });
  assert.equal(resolved.status, 200);
  const state = await (await fetch(on.base + '/deck/edit/commit')).json();
  assert.equal(state.dirty, true, 'a sidecar-only change is uncommitted work the card must offer');
  // …and the union attribute the first record wrote, which K carries too
  assert.deepEqual(state.files, ['deck.review.jsonl', '.gitattributes'], 'the card says which files, not the deck');
  const written = await (await post(on.base, '/deck/edit/commit/subject', {})).json();
  assert.equal(written.ok, true);
  assert.equal(written.subject, 'review: resolve 1 comment', 'a review-only change writes its own subject, no agent needed');
  const res2 = await post(on.base, '/deck/edit/commit', { message: "resolve ana's point" });
  assert.equal((await res2.json()).committed, true);
  const shown = git(['show', '--stat', '--format=', 'HEAD'], repo);
  assert.match(shown, /deck\.review\.jsonl/);
  // …and the union attribute the first record had to write (REVIEW), in the
  // same commit, so the reviewer's clone can merge the sidecar after a pull
  assert.match(shown, /\.gitattributes/);
  assert.match(git(['check-attr', 'merge', 'deck.review.jsonl'], repo), /merge: union/);
  assert.equal(git(['status', '--porcelain'], repo), '', 'nothing left behind');
});

test('the commit window cuts the work into the commits an agent proposes, tags HEAD and pushes both', async (t) => {
  const repo = tmp(t);
  writeFileSync(path.join(repo, 'deck.html'), DECK);
  git(['init', '-q', '-b', 'main', '.'], repo);
  git(['config', 'user.email', 't@example.com'], repo);
  git(['config', 'user.name', 'Test'], repo);
  git(['add', '-A'], repo);
  git(['commit', '-q', '-m', 'the deck'], repo);
  const hub = tmp(t);
  git(['init', '-q', '--bare', '-b', 'main', '.'], hub);
  git(['remote', 'add', 'origin', hub], repo);
  const bin = path.join(tmp(t), 'bin');
  mkdirSync(bin);
  // a fake `claude -p <prompt>`: two commits, one per slide
  writeFakeBin(bin, 'claude', "console.log('Here you go:\\n1 | rename the first slide\\n2 | rename the second slide');");
  const { base } = await startEdit(t, repo, { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` }, extraArgs: ['--git'] });

  const before = await (await fetch(base + '/deck/edit/commit')).json();
  assert.equal(before.push.state, 'no-upstream');
  assert.equal(before.push.blocked, null, 'a branch not pushed yet can be');

  writeFileSync(path.join(repo, 'deck.html'), DECK.replace('Alpha', 'First').replace('Beta', 'Second'));
  const counted = await (await fetch(base + '/deck/edit/commit')).json();
  assert.deepEqual(counted.slides, { changed: 2, added: 0, removed: 0 }, 'the window counts the work in slides');
  const plan = await (await post(base, '/deck/edit/commit/plan', {})).json();
  assert.equal(plan.ok, true, plan.error);
  assert.deepEqual(plan.commits, [{ subject: 'rename the first slide', units: [1] }, { subject: 'rename the second slide', units: [2] }]);
  assert.deepEqual(plan.units.map((u) => u.where), ['slide 1 — "First"', 'slide 2 — "Second"']);

  const split = await (await post(base, '/deck/edit/commit/split', {
    base: plan.base, commits: plan.commits.map((c) => ({ message: c.subject, units: c.units })),
  })).json();
  assert.equal(split.ok, true, split.error);
  assert.equal(split.count, 2);
  assert.equal(split.dirty, false);
  assert.deepEqual(git(['log', '--format=%s', '-3'], repo).split('\n'), ['rename the second slide', 'rename the first slide', 'the deck']);
  assert.equal(split.push.ahead, 3);

  const tagged = await (await post(base, '/deck/edit/commit/tag', { name: 'v1.0' })).json();
  assert.equal(tagged.ok, true, tagged.error);
  assert.deepEqual(tagged.tags, ['v1.0']);
  assert.equal((await post(base, '/deck/edit/commit/tag', { name: 'v1.0' })).status, 409, 'a tag that exists');
  assert.equal((await post(base, '/deck/edit/commit/tag', { name: '-f' })).status, 409, 'a name that is an option');

  const pushed = await (await post(base, '/deck/edit/commit/push', {})).json();
  assert.equal(pushed.ok, true, pushed.error);
  assert.equal(git(['rev-parse', 'main'], hub), git(['rev-parse', 'HEAD'], repo));
  assert.equal(git(['cat-file', '-t', 'refs/tags/v1.0'], hub), 'tag');
  assert.deepEqual({ state: pushed.push.state, ahead: pushed.push.ahead }, { state: 'ok', ahead: 0 });
  assert.equal(pushed.pushedTags, true, 'tags go by default');

  // Settings… → Push tags off: the page asks for the branch alone, and a tag
  // made since stays here
  assert.equal((await post(base, '/deck/edit/commit/tag', { name: 'v1.1' })).status, 200);
  const branchOnly = await (await post(base, '/deck/edit/commit/push', { tags: false })).json();
  assert.equal(branchOnly.ok, true, branchOnly.error);
  assert.equal(branchOnly.pushedTags, false);
  assert.deepEqual(branchOnly.tags, ['v1.0', 'v1.1'], 'the tags on HEAD, as ever');
  assert.equal(git(['tag', '--list', 'v1.1'], hub), '', 'v1.1 did not leave this machine');

  // a plan made on other work is refused, and nothing lands
  writeFileSync(path.join(repo, 'deck.html'), DECK.replace('Alpha', 'Third'));
  const stalePlan = await (await post(base, '/deck/edit/commit/plan', {})).json();
  writeFileSync(path.join(repo, 'deck.html'), DECK.replace('Alpha', 'Fourth'));
  const stale = await post(base, '/deck/edit/commit/split', { base: stalePlan.base, commits: [{ message: 'x', units: [1] }] });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'STALE');
  assert.equal(git(['log', '-1', '--format=%s'], repo), 'rename the second slide');
});

test('the commit window makes only the ticked commits: the rest stays uncommitted and comes back to be made later', async (t) => {
  const repo = tmp(t);
  writeFileSync(path.join(repo, 'deck.html'), DECK);
  git(['init', '-q', '-b', 'main', '.'], repo);
  git(['config', 'user.email', 't@example.com'], repo);
  git(['config', 'user.name', 'Test'], repo);
  git(['add', '-A'], repo);
  git(['commit', '-q', '-m', 'the deck'], repo);
  const bin = path.join(tmp(t), 'bin');
  mkdirSync(bin);
  writeFakeBin(bin, 'claude', "console.log('1 | rename the first slide\\n2 | rename the second slide');");
  const { base } = await startEdit(t, repo, { env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` }, extraArgs: ['--git'] });

  const work = DECK.replace('Alpha', 'First').replace('Beta', 'Second');
  writeFileSync(path.join(repo, 'deck.html'), work);
  const plan = await (await post(base, '/deck/edit/commit/plan', {})).json();
  assert.equal(plan.ok, true, plan.error);
  assert.equal(plan.commits.length, 2);

  const none = await post(base, '/deck/edit/commit/split', {
    base: plan.base, commits: plan.commits.map((c) => ({ message: c.subject, units: c.units, skip: true })),
  });
  assert.equal(none.status, 400, 'nothing ticked is nothing to commit');
  assert.equal(git(['log', '-1', '--format=%s'], repo), 'the deck');

  // the second unticked, its subject emptied: no message is asked of it
  const split = await (await post(base, '/deck/edit/commit/split', {
    base: plan.base, commits: [{ message: plan.commits[0].subject, units: plan.commits[0].units }, { message: '', units: plan.commits[1].units, skip: true }],
  })).json();
  assert.equal(split.ok, true, split.error);
  assert.equal(split.count, 1);
  assert.equal(split.dirty, true, 'what was left out is uncommitted work');
  assert.deepEqual(git(['log', '--format=%s', '-2'], repo).split('\n'), ['rename the first slide', 'the deck']);
  assert.equal(readFileSync(path.join(repo, 'deck.html'), 'utf8'), work, 'the working file is untouched');
  assert.deepEqual(split.left.commits, [{ subject: '', units: [1] }]);
  assert.deepEqual(split.left.units.map((u) => u.where), ['slide 2 — "Second"']);

  const rest = await (await post(base, '/deck/edit/commit/split', {
    base: split.left.base, commits: [{ message: 'rename the second slide', units: split.left.commits[0].units }],
  })).json();
  assert.equal(rest.ok, true, rest.error);
  assert.equal(rest.dirty, false);
  assert.equal(git(['status', '--porcelain'], repo), '');
});

// ── the restore overlay's server side (#129) ───────────────────────────────

const gitRepoWithDeck = (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  git(['init', '-q', '.'], dir);
  git(['config', 'user.email', 't@example.com'], dir);
  git(['config', 'user.name', 'Test'], dir);
  git(['add', '-A'], dir);
  git(['commit', '-qm', 'first version'], dir);
  writeFileSync(path.join(dir, 'deck.html'), DECK.replace('Alpha', 'Second'));
  git(['commit', '-qam', 'second version'], dir);
  return dir;
};

test('a quick fix asked for review is held: the deck is not written or committed, a hand edit waits, and apply lands it as one undo entry (#907)', async (t) => {
  const dir = gitRepoWithDeck(t);
  const deck = path.join(dir, 'deck.html');
  const before = readFileSync(deck, 'utf8');
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  // slow enough that a write can be tried while it works
  writeFakeBin(bin, 'claude', "import { readFileSync, writeFileSync } from 'node:fs';\n"
    + "await new Promise((r) => setTimeout(r, 700));\n"
    + "writeFileSync('deck.html', readFileSync('deck.html', 'utf8').replace('<h2>Beta</h2>', '<h2>Beta, fixed</h2>'));\n");
  const { base, log } = await startEdit(t, dir, { extraArgs: ['--git'], env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, DECKLIGHT_HOME: path.join(dir, 'home') } });
  const commits = () => git(['rev-list', '--count', 'HEAD'], dir);
  const was = commits();

  const started = await (await post(base, '/deck/edit/agent', { prompt: 'fix slide 2', message: 'fix: off-role on slide 2', slide: 2, review: true, rule: 'off-role' })).json();
  assert.equal(started.agent, 'claude');
  const meanwhile = await post(base, '/deck/edit/slide/notes', { slide: 1, text: 'typed while the agent works' });
  assert.equal(meanwhile.status, 409, 'the put-back would undo a hand edit made now');
  const p = await agentSettled(base);
  assert.ok(p, 'the agent finished');
  assert.equal(readFileSync(deck, 'utf8'), before, 'the deck file is exactly as it was');
  assert.equal(p.undo, 0, 'nothing landed, so nothing to undo');
  assert.equal(commits(), was, 'nothing committed, before or after');
  assert.ok(p.candidate?.id, 'the ping says a fix waits for review');
  assert.doesNotMatch(log(), /reload × [1-9]/, 'no page reloaded for any of it');

  const c = await (await fetch(`${base}/deck/edit/candidate`)).json();
  assert.deepEqual(c.units.map((u) => [u.key, u.kind, u.title]), [['s2', 'changed', 'Beta, fixed']]);
  const after = await (await fetch(`${base}/deck/edit/candidate/at?id=${c.id}&side=after`)).text();
  assert.match(after, /Beta, fixed/);

  const applied = await (await post(base, '/deck/edit/candidate/apply', { id: c.id, take: ['s2'] })).json();
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.deepEqual(applied.commit, { subject: 'fix: off-role on "Beta, fixed"', body: '' });
  assert.match(readFileSync(deck, 'utf8'), /Beta, fixed/);
  const now = await (await fetch(base + '/deck/ping')).json();
  assert.equal(now.undo, 1, 'one undo entry for the whole apply');
  assert.equal(now.candidate, null);
  assert.equal(commits(), was, 'applied is not committed: the commit window offers that');
});

test('/deck/edit/history lists the deck history, newest first', async (t) => {
  const dir = gitRepoWithDeck(t);
  const { base } = await startEdit(t, dir, { extraArgs: ['--git'] });

  const j = await (await fetch(base + '/deck/edit/history')).json();
  assert.equal(j.ok, true);
  assert.ok(j.entries.length >= 2);
  assert.equal(j.entries[0].subject, 'second version');
  assert.match(j.entries[0].hash, /^[0-9a-f]{7,}$/);
  assert.ok(j.entries[0].when, 'a human-readable age');
});

test('/deck/edit/history carries what each version was and what it changed', async (t) => {
  // The overlay draws a slide count and a +/− pair on every row, and it has no
  // way to compute either: the runtime has zero dependencies and cannot spawn
  // git, so if this route does not send the numbers there are no numbers.
  const dir = gitRepoWithDeck(t);
  const { base } = await startEdit(t, dir, { extraArgs: ['--git'] });

  const { entries } = await (await fetch(base + '/deck/edit/history')).json();
  for (const e of entries) {
    assert.equal(typeof e.slides, 'number', `${e.subject}: no slide count`);
    assert.ok(e.slides > 0, `${e.subject}: a deck with no slides`);
    assert.equal(typeof e.add, 'number', `${e.subject}: no additions`);
    assert.equal(typeof e.del, 'number', `${e.subject}: no deletions`);
  }
  // the commit that created the file added lines and removed none
  const first = entries[entries.length - 1];
  assert.equal(first.del, 0);
  assert.ok(first.add > 0);
});

test('/deck/edit/history/changes names the slides a version changed, added and removed', async (t) => {
  const dir = gitRepoWithDeck(t);
  // a third version: slide 2 out, a new one in at the end
  writeFileSync(path.join(dir, 'deck.html'), DECK.replace('Alpha', 'Second').replace(/<section data-layout="centered">[\s\S]*?<\/section>/, '<section>\n      <h2>Gamma</h2>\n    </section>'));
  git(['commit', '-qam', 'third version'], dir);
  const { base } = await startEdit(t, dir, { extraArgs: ['--git'] });
  const { entries } = await (await fetch(base + '/deck/edit/history')).json();
  const at = async (e) => (await fetch(`${base}/deck/edit/history/changes?ref=${e.hash}`)).json();

  const third = await at(entries[0]);
  assert.equal(third.ok, true, third.error);
  assert.equal(third.parent, entries[1].hash, 'removed slides are shown from the version before');
  assert.deepEqual(third.stops, [{ kind: 'removed', was: 2 }, { kind: 'added', slide: 2 }]);
  const second = await at(entries[1]);
  assert.deepEqual(second.stops, [{ kind: 'changed', slide: 1, was: 1 }]);
  const first = await at(entries[2]);
  assert.equal(first.parent, null, 'the first version has nothing before it');
  assert.deepEqual(first.stops.map((x) => x.kind), ['added', 'added']);

  assert.equal((await fetch(base + '/deck/edit/history/changes?ref=--output=x')).status, 400, 'an option is not a hash');
  assert.equal((await fetch(base + '/deck/edit/history/changes?ref=deadbeef')).status, 404);
});

test('/deck/edit/history/at previews a version — with a base href so its assets resolve', async (t) => {
  const dir = gitRepoWithDeck(t);
  const { base } = await startEdit(t, dir, { extraArgs: ['--git'] });

  const { entries } = await (await fetch(base + '/deck/edit/history')).json();
  const oldest = entries[entries.length - 1].hash;

  const res = await fetch(`${base}/deck/edit/history/at?ref=${oldest}`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Alpha/, 'the OLD content, not the current file');
  assert.doesNotMatch(html, /Second/);
  // served from /deck/edit/, so relative ../dist paths need a root base to resolve
  assert.match(html, /<base href="\/">/);
  // a deck that is data carries no runtime: the preview must be given one, or
  // the frame shows bare markup — dark text on a dark panel, a black box
  assert.match(html, /<script src="decklight\.js" data-decklight-runtime="js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="decklight\.css" data-decklight-runtime="css">/);
  assert.match(html, /<link rel="stylesheet" href="themes\/aurora\.css">/);
  assert.ok(html.indexOf('<base href="/">') < html.indexOf('decklight.css'), 'and they resolve from the root');

  assert.equal((await fetch(base + '/deck/edit/history/at?ref=deadbeef')).status, 404);
});

test('/deck/edit/restore rides on top and lands on the undo stack', async (t) => {
  const dir = gitRepoWithDeck(t);
  const { base } = await startEdit(t, dir, { extraArgs: ['--git'] });

  const { entries } = await (await fetch(base + '/deck/edit/history')).json();
  const oldest = entries[entries.length - 1].hash;
  const before = git(['log', '--oneline'], dir).split('\n').length;

  const j = await (await post(base, '/deck/edit/restore', { ref: oldest })).json();
  assert.equal(j.ok, true);
  assert.equal(j.changed, true);
  assert.match(readFileSync(path.join(dir, 'deck.html'), 'utf8'), /Alpha/);
  assert.equal(git(['log', '--oneline'], dir).split('\n').length, before + 1, 'a new commit, not a rewrite');
  assert.ok(j.undo >= 1, 'Z can take the restore back');

  assert.equal((await post(base, '/deck/edit/restore', { ref: 'nosuchref' })).status, 400);
  assert.equal((await post(base, '/deck/edit/restore', {})).status, 400);
});

test('the history endpoints refuse when git is off, rather than pretending', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir }, extraArgs: ['--no-git'] });

  assert.equal((await fetch(base + '/deck/edit/history')).status, 409);
  assert.equal((await fetch(base + '/deck/edit/history/at?ref=HEAD')).status, 409);
  assert.equal((await post(base, '/deck/edit/restore', { ref: 'HEAD' })).status, 409);
});

test('an agent commit contains the agent\'s work only, not what you left uncommitted', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  git(['init', '-q', '.'], dir);
  git(['config', 'user.email', 't@example.com'], dir);
  git(['config', 'user.name', 'Test'], dir);
  git(['add', '-A'], dir);
  git(['commit', '-qm', 'first'], dir);

  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  // A .mjs with a per-OS shim, so the same fake agent runs on Windows too
  // (a `#!/bin/sh` script is not something Windows executes) — and on Windows
  // that shim is a .cmd, which is the whole of #307: decklight has to resolve
  // it back to the .mjs and spawn node, because handing an untrusted prompt to
  // cmd.exe is not an option.
  writeFakeBin(bin, 'claude',
    "import { appendFileSync } from 'node:fs';\nappendFileSync('deck.html', '<!-- agent-was-here -->');\n");
  // the real PATH too, so git is reachable from the server
  const { base } = await startEdit(t, dir, {
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    extraArgs: ['--git', '--git-mode', 'agent'],
  });

  // a hand edit the player never committed, made BEFORE asking the agent
  writeFileSync(deck, DECK.replace('Alpha', 'MY OWN EDIT'));
  await post(base, '/deck/edit/agent', { prompt: 'sign the deck', message: 'sign the deck' });

  for (let i = 0; i < 200; i++) {
    const p = await (await fetch(base + '/deck/ping')).json();
    if (!p.agentBusy && /agent-was-here/.test(readFileSync(deck, 'utf8'))) break;
    await new Promise((res) => setTimeout(res, 50));
  }

  const log = git(['log', '--format=%s'], dir).split('\n');
  assert.match(log[0], /sign the deck/, "the agent's commit carries its own message");
  assert.match(log[1], /save before claude edits/, 'the hand edit was committed first, separately');

  // the agent's commit must not contain the player's line
  const agentDiff = git(['show', '--format=', 'HEAD'], dir);
  assert.match(agentDiff, /agent-was-here/);
  assert.doesNotMatch(agentDiff, /MY OWN EDIT/, 'the hand edit is not attributed to the agent');
  // …and the player's own commit is where it actually went
  assert.match(git(['show', '--format=', 'HEAD~1'], dir), /MY OWN EDIT/);
});


// ── setSlideTiming: a rehearsal, written onto the section ─────────────────

test('setSlideTiming writes whole seconds, replaces, and removes for null or zero', () => {
  const set = setSlideTiming(DECK, 1, 42.4);
  assert.match(set, /<section data-timing="42">\s*<h2>Alpha<\/h2>/);
  const replaced = setSlideTiming(set, 1, 90);
  assert.match(replaced, /<section data-timing="90">/);
  assert.doesNotMatch(replaced, /data-timing="42"/);
  // the other slides are untouched — an attribute on slide 2 is not disturbed
  assert.match(setSlideTiming(DECK, 1, 10), /<section data-layout="centered">\s*<h2>Beta<\/h2>/);
  const removed = setSlideTiming(replaced, 1, 0);
  assert.match(removed, /<section>\s*<h2>Alpha<\/h2>/);
  assert.match(setSlideTiming(replaced, 1, null), /<section>\s*<h2>Alpha<\/h2>/);
  assert.throws(() => setSlideTiming(DECK, 99, 5), /no such slide|slide 99/i);
});


// ── setSlideHidden: a slide kept in the file, taken out of the talk ───────

test('setSlideHidden adds data-hidden once, beside what the section already carries, and removes it cleanly', () => {
  const hidden = setSlideHidden(DECK, 2, true);
  assert.match(hidden, /<section data-layout="centered" data-hidden>\s*<h2>Beta<\/h2>/);
  assert.equal(setSlideHidden(hidden, 2, true), hidden, 'hiding a hidden slide is a no-op, not a second attribute');
  const shown = setSlideHidden(hidden, 2, false);
  assert.equal(shown, DECK, 'unhiding restores the tag byte for byte');
  assert.equal(setSlideHidden(DECK, 1, false), DECK, 'unhiding a shown slide changes nothing');
  // the valued form PowerPoint import never writes, but a hand still might
  const valued = setSlideHidden(DECK.replace('<section data-layout="centered">', '<section data-hidden="" data-layout="centered">'), 2, false);
  assert.equal(valued, DECK);
  // data-hidden-not is not data-hidden
  const lookalike = DECK.replace('<section data-layout="centered">', '<section data-hidden-not data-layout="centered">');
  assert.match(setSlideHidden(lookalike, 2, true), /<section data-hidden-not data-layout="centered" data-hidden>/);
  assert.throws(() => setSlideHidden(DECK, 3, true), /no slide 3 \(deck has 2\)/);
});

test('/deck/edit/slide/hidden hides and unhides one slide through the same undo stack, and refuses a bad payload', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  let r = await (await post(base, '/deck/edit/slide/hidden', { slide: 2, hidden: true })).json();
  assert.deepEqual({ changed: r.changed, undo: r.undo }, { changed: true, undo: 1 });
  assert.match(readFileSync(deck, 'utf8'), /<section data-layout="centered" data-hidden>/);
  r = await (await post(base, '/deck/edit/slide/hidden', { slide: 2, hidden: true })).json();
  assert.equal(r.changed, false, 'already hidden — nothing written, nothing to undo');
  r = await (await post(base, '/deck/edit/slide/hidden', { slide: 2, hidden: false })).json();
  assert.deepEqual({ changed: r.changed, undo: r.undo }, { changed: true, undo: 2 });
  assert.equal(readFileSync(deck, 'utf8'), DECK);
  assert.equal((await post(base, '/deck/edit/slide/hidden', { slide: 2, hidden: 'yes' })).status, 400);
  assert.equal((await post(base, '/deck/edit/slide/hidden', { slide: 0, hidden: true })).status, 400);
});

test('setSlideFace writes data-face on one section, replaces it, and removes it for the default corner', () => {
  const placed = setSlideFace(DECK, 2, 'full 1.5');
  assert.match(placed, /<section data-layout="centered" data-face="full 1.5">/);
  assert.match(setSlideFace(placed, 2, 'top-right'), /<section data-layout="centered" data-face="top-right">/, 'one attribute, replaced');
  assert.equal(setSlideFace(placed, 2, ''), DECK, 'the default corner is no attribute at all');
  assert.throws(() => setSlideFace(DECK, 3, 'hide'), /no slide 3 \(deck has 2\)/);
});

test('/deck/edit/slide/face places the face on several slides in one undo step, and refuses what the reader cannot read', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  let r = await (await post(base, '/deck/edit/slide/face', { slides: [1, 2], face: 'hide' })).json();
  assert.deepEqual({ changed: r.changed, undo: r.undo }, { changed: true, undo: 1 });
  assert.equal((readFileSync(deck, 'utf8').match(/data-face="hide"/g) ?? []).length, 2);
  r = await (await post(base, '/deck/edit/slide/face', { slides: [1, 2], face: '' })).json();
  assert.equal(r.changed, true);
  assert.equal(readFileSync(deck, 'utf8'), DECK);
  assert.equal((await post(base, '/deck/edit/slide/face', { slides: [2], face: 'sideways' })).status, 400);
  assert.equal((await post(base, '/deck/edit/slide/face', { slides: [], face: 'hide' })).status, 400);
  await post(base, '/deck/edit/slide/face', { slides: [1], face: 'corner 2:hide 4:full' });
  assert.equal((await post(base, '/deck/edit/slide/face', { slides: [1], atBeat: 2, face: 'overlay 0.75' })).status, 200);
  assert.match(readFileSync(deck, 'utf8'), /data-face="corner 2:overlay 0\.75 4:full"/);
  assert.equal((await post(base, '/deck/edit/slide/face', { slides: [1], atBeat: 0, face: 'full' })).status, 400);
  assert.equal((await post(base, '/deck/edit/slide/face', { slides: [2], face: '"><script>' })).status, 400);
});

test('/deck/edit/slide/sources writes a slide\u2019s sources, replaces them, and clears them', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir);
  const before = readFileSync(deck, 'utf8');

  const r = await (await post(base, '/deck/edit/slide/sources', {
    slide: 2,
    facts: [['owner', 'platform-team'], ['', 'dropped: no name']],
    links: [{ title: 'KIP-98', href: 'https://example.invalid/kip', note: 'the original' }],
  })).json();
  assert.equal(r.ok, true);
  const after = readFileSync(deck, 'utf8');
  assert.match(after, /<aside class="sources">/);
  assert.match(after, /<dt>owner<\/dt><dd>platform-team<\/dd>/);
  assert.doesNotMatch(after, /dropped: no name/, 'a half-filled row is not a fact');
  assert.match(after, /<a href="https:\/\/example\.invalid\/kip">KIP-98<\/a> \u2014 the original/);

  // editing again replaces the aside rather than stacking a second one
  await post(base, '/deck/edit/slide/sources', { slide: 2, facts: [['owner', 'docs-team']], links: [] });
  const again = readFileSync(deck, 'utf8');
  assert.equal((again.match(/<aside class="sources">/g) ?? []).length, 1);
  assert.match(again, /<dd>docs-team<\/dd>/);

  // and emptying it takes the aside away rather than leaving an empty one
  await post(base, '/deck/edit/slide/sources', { slide: 2, facts: [], links: [] });
  assert.doesNotMatch(readFileSync(deck, 'utf8'), /aside class="sources"/);

  // three edits, three undo entries
  for (let i = 0; i < 3; i++) await post(base, '/deck/edit/undo', {});
  assert.equal(readFileSync(deck, 'utf8'), before, 'Z walks all the way back');
});

test('/deck/edit/slide/sources refuses a link that would RUN, and says which', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir);

  const r = await (await post(base, '/deck/edit/slide/sources', {
    slide: 1,
    facts: [],
    links: [
      { title: 'fine', href: 'https://example.invalid/ok' },
      { title: 'nope', href: 'javascript:alert(1)' },
      { title: 'also nope', href: 'data:text/html,<script>x</script>' },
    ],
  })).json();
  // this aside travels: a slide taken from a marketplace template carries its
  // sources into your deck, so the editor must never write an executable link
  assert.deepEqual(r.dropped, ['javascript:alert(1)', 'data:text/html,<script>x</script>']);
  const after = readFileSync(deck, 'utf8');
  assert.doesNotMatch(after, /javascript:/);
  assert.doesNotMatch(after, /data:text\/html/);
  assert.match(after, /example\.invalid\/ok/, 'the honest one is still written');
});

test('/deck/edit/timings writes every slide\'s rehearsed time in ONE edit, and refuses a bad payload', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const r = await (await post(base, '/deck/edit/timings', { timings: [{ slide: 1, seconds: 42.6 }, { slide: 2, seconds: 90 }] })).json();
  assert.deepEqual({ changed: r.changed, undo: r.undo }, { changed: true, undo: 1 }, 'two slides, one history entry');
  const html = readFileSync(deck, 'utf8');
  assert.match(html, /<section data-timing="43">\s*<h2>Alpha<\/h2>/);
  assert.match(html, /<section data-layout="centered" data-timing="90">\s*<h2>Beta<\/h2>/, 'beside the layout it already had');
  assert.equal((await post(base, '/deck/edit/timings', { timings: [{ slide: 'one', seconds: 5 }] })).status, 400);
  assert.equal((await post(base, '/deck/edit/timings', { timings: 'nope' })).status, 400);
});

// ── /deck/edit/export — the palette's hand-over rows (PRESENTING) ───────────────
//
// The export itself is `decklight pptx`, tested in test/pptx-export.test.mjs
// and run for real in test/pptx-render.mjs. What is under test HERE is the
// three promises the route makes to the session it runs inside: it hands back
// the file it wrote, it refuses a second export rather than pointing two
// browsers at one path, and a failure is a sentence — not a dead author
// server. So Chrome is a stand-in that writes a PNG and exits, which keeps
// these fast and makes them run on a machine with no browser at all.
const FAKE_CHROME = `
import { writeFileSync, appendFileSync } from 'node:fs';
// what it was asked to render, when a test wants to know (#547)
if (process.env.FAKE_CHROME_LOG) {
  appendFileSync(process.env.FAKE_CHROME_LOG, (process.argv.find((a) => /^https?:/.test(a)) ?? '') + '\\n');
}
// a 1×1 PNG — pptx only asks that the file exist and have bytes
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64');
const shot = process.argv.find((a) => a.startsWith('--screenshot='));
const printed = process.argv.find((a) => a.startsWith('--print-to-pdf='));
if (process.env.FAKE_CHROME_SLOW) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CHROME_SLOW)));
if (process.env.FAKE_CHROME_BLANK) process.exit(0);        // renders nothing, exits clean
if (shot) writeFileSync(shot.slice('--screenshot='.length), PIXEL);
// Enough of a PDF for the pdf command to accept: it checks the file exists
// and has bytes, and reads a page count out of it if it can. The \\n are
// doubled because this whole script is a template literal — a single one is a
// real newline inside a single-quoted string, which is a syntax error in the
// file that gets written, thirteen lines from where you are reading.
if (printed) writeFileSync(printed.slice('--print-to-pdf='.length), '%PDF-1.4\\n/Count 2\\n%%EOF\\n');
`;

// Windows sits these out: `writeFakeBin` leaves a `.cmd` shim there, and
// `execFile` (which is how the export runs Chrome, deliberately — #452) refuses
// to spawn a .cmd without a shell since Node's spawn hardening. A real Chrome
// is an .exe, so this is the stand-in's limitation and not the route's; the
// browser half of the row runs on every platform in engine-render.
const noFakeChrome = process.platform === 'win32';

test('/deck/edit/export writes the PowerPoint and names the file it wrote', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const chrome = writeFakeBin(dir, 'fake-chrome', FAKE_CHROME);
  const { base, log } = await startEdit(t, dir, { env: { PATH: dir, DECKLIGHT_CHROME: chrome } });

  const r = await (await post(base, '/deck/edit/export', { kind: 'pptx' })).json();
  assert.equal(r.ok, true, `export refused: ${r.error}`);
  assert.equal(r.file, 'deck.pptx', 'the path is relative to where the deck is open');
  assert.equal(typeof r.seconds, 'number');
  const out = path.join(dir, 'deck.pptx');
  assert.ok(existsSync(out), 'the file landed beside the deck');

  // decklight's own reader, so this asserts a file `decklight import` could
  // open rather than "some bytes were written"
  const buf = readFileSync(out);
  const names = zipEntries(buf).map((e) => e.name);
  assert.equal(names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length, 2, 'a slide part per slide');
  assert.equal(names.filter((n) => /^ppt\/media\/slide\d+\.png$/.test(n)).length, 2, 'a picture per slide');
  assert.match(log(), /export: deck\.html → PowerPoint/, 'the terminal says what the palette asked for');

  // the deck FILE is untouched: an export is not an edit, so it takes no
  // history entry and undo has nothing to take back
  assert.equal(readFileSync(deck, 'utf8'), DECK);
  assert.equal((await (await fetch(base + '/deck/ping')).json()).undo, 0);
});

test('/deck/edit/export runs one export at a time, and the deck is told which', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const chrome = writeFakeBin(dir, 'fake-chrome', FAKE_CHROME);
  // Slow enough that the second request lands while the first still holds
  // Chrome: the lock is held from the announce line (awaited below) to the
  // end of the export, and a two-slide PowerPoint renders two stills, so the
  // window is at least 2× this. 400ms is ample for a POST that leaves the
  // moment the line is seen; 1200ms spent most of this test waiting on it.
  const { base, waitFor } = await startEdit(t, dir, { env: { PATH: dir, DECKLIGHT_CHROME: chrome, FAKE_CHROME_SLOW: '400' } });

  // Not two races fetches: the server ANNOUNCES the export before it starts,
  // so waiting for that line is a fact rather than a guess about scheduling.
  // (Two `Promise.all`ed fetches passed here and failed on CI, where they
  // shared one keep-alive socket and simply ran in sequence.)
  const first = post(base, '/deck/edit/export', { kind: 'pptx' });
  await waitFor(/export: deck\.html → PowerPoint/);
  // its own socket, for the same reason — and a DIFFERENT kind, because the
  // lock is one browser on one machine, not one output path
  const second = await rawPost(base, '/deck/edit/export', { kind: 'pdf' });
  assert.equal(second.status, 409, 'a second export while one is in flight');
  assert.match(second.body, /already running/);

  assert.equal((await first).status, 200, 'the first one still finishes');
  // and once it is done, the row works again
  assert.equal((await post(base, '/deck/edit/export', { kind: 'pptx' })).status, 200);
});

test('an export that fails says so and leaves the edit server serving', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const chrome = writeFakeBin(dir, 'fake-chrome', FAKE_CHROME);
  const { base } = await startEdit(t, dir, { env: { PATH: dir, DECKLIGHT_CHROME: chrome, FAKE_CHROME_BLANK: '1' } });

  const res = await post(base, '/deck/edit/export', { kind: 'pptx' });
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /export refused/);
  assert.ok(!existsSync(path.join(dir, 'deck.pptx')), 'nothing half-written was left behind');

  // the point of the whole route: the session survives its own failure
  assert.equal((await (await fetch(base + '/deck/ping')).json()).ok, true);
});

// ── the bundle row: the file most often sent ─────────────────────────────

const DATA_DECK = (cfg) => '<!doctype html><html><head><title>T</title>\n'
  + `<script type="application/json" data-decklight-config>${JSON.stringify(cfg)}</script>\n`
  + '</head><body><div class="decklight"><section><h1>One</h1></section><section><h1>Two</h1></section></div></body></html>\n';
const cfgIn = (html) => JSON.parse(html.match(/data-decklight-config>([\s\S]*?)<\/script>/)[1]);

test('/deck/edit/export bundles the deck into one file — every marked theme in it, opening on the one on screen, no browser launched', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  const source = DATA_DECK({ decklight: '0.9.0', theme: 'aurora', markedThemes: ['ember', 'fjord'] });
  writeFileSync(deck, source);
  // a Chrome that logs every launch: bundling must never start one
  const launches = path.join(dir, 'launches.log');
  const chrome = writeFakeBin(dir, 'fake-chrome', FAKE_CHROME);
  const { base, log } = await startEdit(t, dir, { env: { PATH: dir, DECKLIGHT_CHROME: chrome, FAKE_CHROME_LOG: launches } });

  const r = await (await post(base, '/deck/edit/export', { kind: 'bundle', theme: 'fjord' })).json();
  assert.equal(r.ok, true, `bundle refused: ${r.error}`);
  assert.equal(r.file, 'deck-standalone.html', "the CLI's own name for it, beside the deck");
  assert.equal(r.what, 'one file');
  const out = readFileSync(path.join(dir, 'deck-standalone.html'), 'utf8');
  assert.equal(cfgIn(out).theme, 'fjord', 'it opens on the theme on screen');
  for (const n of ['aurora', 'ember', 'fjord']) assert.match(out, new RegExp(`<style data-theme="${n}"`), `${n} is in it`);
  assert.match(out, /\/\*!\s*Decklight v/, 'with the runtime embedded');
  assert.ok(!existsSync(launches) || readFileSync(launches, 'utf8') === '', 'no browser was launched to bundle');
  assert.match(log(), /export: deck\.html → one file/);
  assert.equal(readFileSync(deck, 'utf8'), source, 'the deck itself is untouched');

  // the theme the deck opens on needs no mark — every bundle carries it
  const configured = await (await post(base, '/deck/edit/export', { kind: 'bundle', theme: 'aurora' })).json();
  assert.equal(configured.ok, true, configured.error);
});

test('the bundle row asks first when the theme on screen is not marked — a shipped one included — and a render does not', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  const source = DATA_DECK({ decklight: '0.9.0', theme: 'aurora', markedThemes: ['ember'] });
  writeFileSync(deck, source);
  const chrome = writeFakeBin(dir, 'fake-chrome', FAKE_CHROME);
  const { base } = await startEdit(t, dir, { env: { PATH: dir, DECKLIGHT_CHROME: chrome } });

  const asked = await post(base, '/deck/edit/export', { kind: 'bundle', theme: 'midnight' });
  assert.equal(asked.status, 409);
  assert.equal((await asked.json()).unmarked, 'midnight', 'the shipped theme on screen, by name — what the mark route takes');
  assert.ok(!existsSync(path.join(dir, 'deck-standalone.html')), 'nothing written before the answer');
  assert.equal(readFileSync(deck, 'utf8'), source, 'and the deck untouched');

  // a PDF renders the theme and carries nothing: no question there
  const pdf = await post(base, '/deck/edit/export', { kind: 'pdf', theme: 'midnight' });
  assert.notEqual(pdf.status, 409);

  // the second press marks it, and the bundle then carries both marks
  assert.equal((await post(base, '/deck/edit/theme/mark', { ref: 'midnight', marked: true })).status, 200);
  const r = await (await post(base, '/deck/edit/export', { kind: 'bundle', theme: 'midnight' })).json();
  assert.equal(r.ok, true, r.error);
  const out = readFileSync(path.join(dir, 'deck-standalone.html'), 'utf8');
  assert.equal(cfgIn(out).theme, 'midnight');
  for (const n of ['ember', 'midnight']) assert.match(out, new RegExp(`<style data-theme="${n}"`));
});

test('the bundle row carries the narration audio only when asked, and estimates each way first', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DATA_DECK({ decklight: '0.9.0', theme: 'aurora', narration: { files: 'voices' } }));
  mkdirSync(path.join(dir, 'voices'));
  writeFileSync(path.join(dir, 'voices', 'slide-01.m4a'), 'one');
  const { base } = await startEdit(t, dir);
  const standalone = path.join(dir, 'deck-standalone.html');
  const audioIn = () => /data-decklight-audio="voices\/slide-01\.m4a"/.test(readFileSync(standalone, 'utf8'));

  // the card's figures, before anything is written
  const est = await (await fetch(base + '/deck/edit/export/estimate?kind=bundle&theme=aurora')).json();
  assert.equal(est.ok, true, est.error);
  assert.equal(est.audio.files, 1);
  assert.equal(est.audio.folders, 'voices/ (1)');
  assert.ok(est.audio.original > 0 && est.base > 0);
  assert.ok(!existsSync(standalone), 'an estimate writes nothing');

  const plain = await (await post(base, '/deck/edit/export', { kind: 'bundle', theme: 'aurora' })).json();
  assert.equal(plain.ok, true, plain.error);
  assert.equal(audioIn(), false, 'with no audio asked for, it stays beside the deck');
  assert.equal(statSync(standalone).size, est.base, 'and the file is the size the card said');
  const voiced = await (await post(base, '/deck/edit/export', { kind: 'bundle', theme: 'aurora', audio: 'original' })).json();
  assert.equal(voiced.ok, true, voiced.error);
  assert.equal(audioIn(), true, 'asked, it is carried inside');
  assert.equal(statSync(standalone).size, est.base + est.audio.original, 'at exactly the size the card said');
  // 'aac' is --audio aac: here the file is not audio, so ffmpeg refuses it,
  // and that refusal is the proof the route asked for the re-encode
  if (have('ffmpeg')) {
    const small = await post(base, '/deck/edit/export', { kind: 'bundle', theme: 'aurora', audio: 'aac' });
    assert.equal(small.status, 500);
    assert.match((await small.json()).error, /--audio aac could not re-encode voices\/slide-01\.m4a/);
  }
});

test('the bundle estimate says there is no audio to carry, and why it cannot bundle', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DATA_DECK({ decklight: '0.9.0', theme: 'aurora' }));
  const { base } = await startEdit(t, dir);
  const none = await (await fetch(base + '/deck/edit/export/estimate?kind=bundle')).json();
  assert.equal((await fetch(base + '/deck/edit/export/estimate')).status, 400, 'an estimate is of one kind');
  assert.equal((await fetch(base + '/deck/edit/export/estimate?kind=pptx')).status, 400, 'and only the bundle has one');
  assert.equal(none.ok, true, none.error);
  assert.equal(none.audio, null, 'no recorded audio, no question to ask');
  // a theme on screen the bundle cannot carry yet is estimated in the deck's own
  const elsewhere = await (await fetch(base + '/deck/edit/export/estimate?kind=bundle&theme=nosuchtheme')).json();
  assert.equal(elsewhere.ok, true, elsewhere.error);
  assert.equal(elsewhere.base, none.base);
  const { execFileSync: run } = await import('node:child_process');
  run(process.execPath, [path.resolve(here, '../cli/decklight.mjs'), 'bundle', 'deck.html', '-o', 'one.html'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(deck, readFileSync(path.join(dir, 'one.html')));
  const one = await fetch(base + '/deck/edit/export/estimate?kind=bundle');
  assert.equal(one.status, 409);
  assert.match((await one.json()).error, /already self-contained/);
});

test('the bundle row refuses what it cannot bundle, with a sentence', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DATA_DECK({ decklight: '0.9.0', theme: 'aurora' }));
  const { base } = await startEdit(t, dir);
  // a generated theme is tokens in a browser, with no file to embed
  const gen = await post(base, '/deck/edit/export', { kind: 'bundle', gen: 'eyJuYW1lIjoiZ2VuLXgifQ' });
  assert.equal(gen.status, 400);
  assert.match((await gen.json()).error, /a generated theme lives only in this browser — save it/);
  // a deck that already IS one file has nothing to bundle
  const { execFileSync: run } = await import('node:child_process');
  run(process.execPath, [path.resolve(here, '../cli/decklight.mjs'), 'bundle', 'deck.html', '-o', 'one.html'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(deck, readFileSync(path.join(dir, 'one.html')));
  const one = await post(base, '/deck/edit/export', { kind: 'bundle' });
  assert.equal(one.status, 409);
  assert.match((await one.json()).error, /already one file — send it as it is/);
});

test('/deck/edit/export writes each of the PDFs `decklight pdf` writes, under its own name', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const chrome = writeFakeBin(dir, 'fake-chrome', FAKE_CHROME);
  const { base } = await startEdit(t, dir, { env: { PATH: dir, DECKLIGHT_CHROME: chrome } });

  // The variant names are `pdfOut`'s, not this route's — a handout that landed
  // on deck.pdf would quietly replace the slides somebody exported first.
  for (const [kind, file] of [['pdf', 'deck.pdf'], ['pdf-notes', 'deck.notes.pdf'], ['pdf-handout', 'deck.handout.pdf']]) {
    const r = await (await post(base, '/deck/edit/export', { kind })).json();
    assert.equal(r.ok, true, `${kind} refused: ${r.error}`);
    assert.equal(r.file, file);
    assert.ok(existsSync(path.join(dir, file)), `${kind} wrote no ${file}`);
  }
});

test('/deck/edit/export validates theme options before launching a renderer', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir);

  // A name, and nothing else — it becomes an argument and a query parameter
  for (const theme of ['../x', 'a b', 42, 'x'.repeat(65)]) {
    const bad = await post(base, '/deck/edit/export', { kind: 'pptx', theme });
    assert.equal(bad.status, 400, `took ${JSON.stringify(theme)}`);
    assert.match((await bad.json()).error, /theme name/);
  }

  const gen = Buffer.from(JSON.stringify({ name: 'mine', tokens: { '--bg': '#123456' } })).toString('base64url');
  for (const [body, why] of [
    [{ kind: 'pptx', gen: 42 }, /base64url/],
    [{ kind: 'pptx', gen: 'not base64!' }, /base64url/],
    [{ kind: 'pptx', gen: 'a'.repeat(16385) }, /base64url/],
    [{ kind: 'pptx', gen, theme: 'eclipse' }, /one theme/],
  ]) {
    const bad = await post(base, '/deck/edit/export', body);
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, why);
  }
});

test('/deck/edit/export renders in the theme on screen — the browser names it, the render is told (#547)', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const chrome = writeFakeBin(dir, 'fake-chrome', FAKE_CHROME);
  const seen = path.join(dir, 'urls.log');
  const { base } = await startEdit(t, dir, { env: { PATH: dir, DECKLIGHT_CHROME: chrome, FAKE_CHROME_LOG: seen } });

  // The render is a fresh browser: the pick in the presenter's localStorage is
  // invisible to it, so the route passes it on as --theme, which every render
  // applies as ?theme= — reaching an inline block as well as a file.
  for (const kind of ['pptx', 'pdf']) {
    writeFileSync(seen, '');
    const r = await (await post(base, '/deck/edit/export', { kind, theme: 'eclipse' })).json();
    assert.equal(r.ok, true, `${kind} refused: ${r.error}`);
    const urls = readFileSync(seen, 'utf8').trim().split('\n').filter(Boolean);
    assert.ok(urls.length && urls.every((u) => /[?&]theme=eclipse(?:[&#]|$)/.test(u)),
      `${kind} rendered without the theme: ${urls.join(' ')}`);
  }

  // A theme that lives only in the presenter's browser goes as its tokens —
  // base64url JSON, handed on as --gen and loaded by the render as ?gen=
  const gen = Buffer.from(JSON.stringify({ name: 'mine', tokens: { '--bg': '#123456' } })).toString('base64url');
  writeFileSync(seen, '');
  const g = await (await post(base, '/deck/edit/export', { kind: 'pptx', gen })).json();
  assert.equal(g.ok, true, `gen refused: ${g.error}`);
  assert.ok(readFileSync(seen, 'utf8').trim().split('\n').every((u) => u.includes(`gen=${gen}`)), 'rendered without the tokens');
});

test('/deck/edit/export refuses a file it does not write, and still answers the old name', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const chrome = writeFakeBin(dir, 'fake-chrome', FAKE_CHROME);
  const { base } = await startEdit(t, dir, { env: { PATH: dir, DECKLIGHT_CHROME: chrome } });

  const bad = await post(base, '/deck/edit/export', { kind: 'keynote' });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /not a file this server writes: keynote/);
});

// `decklight video` shells out to ffmpeg and ffprobe as well as Chrome. The
// stand-ins do the least the command checks: `-version` answers, ffmpeg writes
// its last argument (always the output), ffprobe reports a duration.
const FAKE_FFMPEG = `
import { appendFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
if (args[0] !== '-version') {
  writeFileSync(args[args.length - 1], 'mp4');
  appendFileSync('ffmpeg-calls.log', args.join(' ') + '\\n');
}
`;
const FAKE_FFPROBE = `
if (process.argv[2] !== '-version') console.log('2.5');
`;

// A stand-in piper: `--help` answers, and each line on stdin becomes a small
// valid WAV in the spool dir, announced the way piper announces it.
const FAKE_PIPER = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
if (args.includes('--help')) process.exit(0);
const spool = args[args.indexOf('-d') + 1];
const pcm = Buffer.alloc(800);
const head = Buffer.alloc(44);
head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8);
head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
head.writeUInt32LE(16000, 24); head.writeUInt32LE(32000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
let n = 0;
createInterface({ input: process.stdin }).on('line', () => {
  const file = join(spool, (++n) + '.wav');
  writeFileSync(file, Buffer.concat([head, pcm]));
  process.stderr.write('INFO:__main__:Wrote ' + file + '\\n');
});
`;

// DECK with something to say on every slide — voiceover skips a silent one.
const SPOKEN_DECK = DECK.replace(/<\/section>/g, '<aside class="notes">Said aloud.</aside></section>');

async function videoSession(t, { deck = DECK } = {}) {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), deck);
  const chrome = writeFakeBin(dir, 'fake-chrome', FAKE_CHROME);
  writeFakeBin(dir, 'ffmpeg', FAKE_FFMPEG);
  writeFakeBin(dir, 'ffprobe', FAKE_FFPROBE);
  writeFakeBin(dir, 'piper', FAKE_PIPER);
  // A home, a cache and a config of its own: a voiced export writes the shared
  // clip cache, and a stand-in voice filed under a real model name would be
  // served to the next real run. No key either — nothing here may bill anyone.
  const env = { PATH: dir, DECKLIGHT_CHROME: chrome, ...homeEnv(dir),
    XDG_CACHE_HOME: path.join(dir, '.cache'), XDG_CONFIG_HOME: path.join(dir, '.config'),
    ELEVENLABS_API_KEY: '', GOOGLE_CLOUD_PROJECT: '' };
  // The stand-in implements one-shot screenshots. With a global WebSocket,
  // exact rendering tries to open a DevTools connection the stand-in cannot serve.
  if (typeof WebSocket !== 'undefined') {
    env.NODE_OPTIONS = [process.env.NODE_OPTIONS, '--no-experimental-websocket'].filter(Boolean).join(' ');
  }
  return { dir, ...(await startEdit(t, dir, { env })) };
}

test('/deck/edit/export checks a hand-recorded track before starting capture', async (t) => {
  const dir = tmp(t);
  const track = path.join(dir, 'voices', 'mine');
  mkdirSync(track, { recursive: true });
  writeFileSync(path.join(dir, 'deck.html'), SPOKEN_DECK);
  writeFileSync(path.join(track, 'slide-01.wav'), 'recorded audio');
  const { base, log } = await startEdit(t, dir);
  for (const fix of [false, true]) {
    const response = await post(base, '/deck/edit/export', { kind: 'video', narration: 'voices/mine', fix });
    assert.equal(response.status, 409);
    const { preflight } = await response.json();
    assert.deepEqual(preflight.missing, [2]);
    assert.equal(preflight.canFix, false);
  }
  assert.ok(!existsSync(path.join(dir, 'deck.mp4')));
  assert.doesNotMatch(log(), /export: deck\.html/);
});

test('/deck/edit/export asks for an unknown track voice before repairing narration', async (t) => {
  const dir = tmp(t);
  const track = path.join(dir, 'voices', 'legacy');
  mkdirSync(track, { recursive: true });
  writeFileSync(path.join(dir, 'deck.html'), SPOKEN_DECK);
  writeFileSync(path.join(track, 'slide-01.wav'), 'recorded audio');
  writeFileSync(path.join(track, 'manifest.json'), JSON.stringify({
    engine: 'elevenlabs', voice: null, slides: [{ file: 'slide-01.wav' }, null],
  }));
  const { base, log } = await startEdit(t, dir);
  const response = await post(base, '/deck/edit/export', { kind: 'video', narration: 'voices/legacy', fix: true });
  assert.equal(response.status, 409);
  const { preflight } = await response.json();
  assert.deepEqual(preflight.missing, [2]);
  assert.equal(preflight.canFix, false);
  assert.equal(preflight.voiceUnknown, true);
  assert.doesNotMatch(log(), /export: deck\.html/);
});

test('/deck/edit/export renders a chapter to the filename previewed on the card', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const deck = DECK.replace('<body>', '<head><title>Kafka in Practice</title></head><body>')
    .replace('<section>', '<section data-module="Introduction">')
    .replace('<section data-layout', '<section data-module="Consumer Groups" data-layout');
  const { dir, base, log } = await videoSession(t, { deck });
  const naming = await (await fetch(base + '/deck/edit/export/video-name')).json();
  assert.deepEqual(naming, { stem: 'kafka-in-practice', chapters: { 1: '01-introduction', 2: '02-consumer-groups' }, total: 2 });
  const r = await (await post(base, '/deck/edit/export', { kind: 'video', slides: '2', narration: null })).json();
  assert.equal(r.ok, true, `export refused: ${r.error}`);
  assert.equal(r.file, 'kafka-in-practice-02-consumer-groups.mp4');
  assert.ok(existsSync(path.join(dir, r.file)), 'the file landed beside the deck');
  assert.match(log(), /export: deck\.html → video of slides 2/);
  assert.match(log(), /slide 02/, 'the render reports each slide to the terminal');
  assert.doesNotMatch(log(), /slide 01/, 'slide 1 is outside the range');
  assert.equal(readFileSync(path.join(dir, 'deck.html'), 'utf8'), deck, 'an export is not an edit');
});

test('/deck/edit/export refuses a video it cannot make as asked, and says why', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const { dir, base } = await videoSession(t);
  const ask = async (body) => {
    const res = await post(base, '/deck/edit/export', { kind: 'video', ...body });
    return { status: res.status, error: (await res.json()).error };
  };
  // checked before anything runs: both fields come from a page
  let r = await ask({ slides: 'two' });
  assert.equal(r.status, 400);
  assert.match(r.error, /slides must be a-b/);
  r = await ask({ narration: '../elsewhere' });
  assert.equal(r.status, 400);
  assert.match(r.error, /inside the deck's folder/);
  r = await ask({ narration: 'voices' });
  assert.equal(r.status, 400);
  assert.match(r.error, /no recorded narration in voices\//, 'a track with no audio refuses rather than rendering silent');
  // The range is checked before trying to record.
  r = await ask({ slides: '9' });
  assert.equal(r.status, 400);
  assert.match(r.error, /--slides 9 is outside this deck/);
  assert.ok(!existsSync(path.join(dir, 'deck-slides-9.mp4')));
  assert.equal((await (await fetch(base + '/deck/ping')).json()).ok, true, 'the session survives its refusal');
});

test('/deck/edit/export voices the range with the live voice first, into a folder a second export reuses', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const { dir, base, log } = await videoSession(t, { deck: SPOKEN_DECK });
  const synthesize = { engine: 'piper', model: 'en_US-ryan-high', voice: 'en_US-ryan-high', style: 'warm', dir: 'voices/en-us-ryan-high' };
  const pick = { kind: 'video', slides: '2', synthesize };
  const check = await post(base, '/deck/edit/export', pick);
  assert.equal(check.status, 409);
  assert.deepEqual((await check.json()).preflight.missing, [2]);
  assert.ok(!existsSync(path.join(dir, synthesize.dir)));
  const r = await (await post(base, '/deck/edit/export', { ...pick, fix: true })).json();
  assert.equal(r.ok, true, `export refused: ${r.error}\n${log()}`);
  assert.equal(r.file, 'deck-slides-2.mp4');
  assert.equal(r.voiced, 'voices/en-us-ryan-high', 'the deck is told where the voice went');
  const voices = path.join(dir, 'voices', 'en-us-ryan-high');
  const manifest = JSON.parse(readFileSync(path.join(voices, 'manifest.json'), 'utf8'));
  assert.equal(manifest.engine, 'piper', 'the shape `decklight narrate -o` writes');
  assert.equal(manifest.slides[0], null, 'slide 1 is outside the range and was not voiced');
  assert.equal(manifest.slides[1]?.file, 'slide-02.m4a');
  assert.ok(existsSync(path.join(voices, 'slide-02.m4a')));
  assert.ok(existsSync(path.join(dir, 'deck-slides-2.mp4')), 'and then the video rendered from it');
  assert.match(log(), /export: deck\.html → video of slides 2, voiced by piper into voices\/en-us-ryan-high\//);
  assert.match(log(), /voicing slide 2 only · 1 to voice/);
  assert.match(log(), /1 narrated/, 'the render found the voice it had just been given');

  // A clean track goes straight to video the second time.
  const again = await (await post(base, '/deck/edit/export', pick)).json();
  assert.equal(again.ok, true, again.error);
  assert.equal(log().match(/voice work:/g)?.length, 1);
});

test('/deck/edit/export re-voices a machine-voiced track\'s stale slide in the track\'s own voice, then renders (#553)', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const { dir, base, log } = await videoSession(t, { deck: SPOKEN_DECK });
  // the voice is "downloaded": engineStatus looks for the model before a render may use it
  mkdirSync(path.join(dir, '.local', 'share', 'piper'), { recursive: true });
  writeFileSync(path.join(dir, '.local', 'share', 'piper', 'en_US-ryan-high.onnx'), '');
  const synthesize = { engine: 'piper', model: 'en_US-ryan-high', voice: 'en_US-ryan-high', style: 'warm', dir: 'voices/ryan' };
  assert.equal((await (await post(base, '/deck/edit/export', { kind: 'video', synthesize, fix: true })).json()).ok, true, log());
  const track = path.join(dir, 'voices', 'ryan');
  const before = JSON.parse(readFileSync(path.join(track, 'manifest.json'), 'utf8'));

  // the notes of slide 2 move on — the track now speaks old words there
  const deckFile = path.join(dir, 'deck.html');
  let n = 0;
  writeFileSync(deckFile, readFileSync(deckFile, 'utf8').replace(/Said aloud\./g, (m) => (++n === 2 ? 'Said differently now.' : m)));

  const r = await (await post(base, '/deck/edit/export', { kind: 'video', narration: 'voices/ryan', fix: true })).json();
  assert.equal(r.ok, true, `the stale slide was refused rather than re-voiced: ${r.error}\n${log()}`);
  assert.match(log(), /re-voicing slide 2 in the track's own voice — 1 clip from piper \(en_US-ryan-high\)/);
  const after = JSON.parse(readFileSync(path.join(track, 'manifest.json'), 'utf8'));
  const { manifestHash, slideTexts } = await import('../tools/narration-manifest.mjs');
  assert.equal(after.slides[1].hash, manifestHash(after, slideTexts(readFileSync(deckFile, 'utf8'))[1]), 'slide 2 is current again');
  assert.equal(after.slides[1].file, before.slides[1].file, 'in the track\'s own file name and format');
  assert.deepEqual(after.slides[0], before.slides[0], 'every other slide untouched');
  assert.deepEqual([after.engine, after.voice], [before.engine, before.voice]);
});

test('/deck/edit/export never synthesizes over a recorded take, and passes an engine\'s refusal through', async (t) => {
  const { dir, base } = await videoSession(t, { deck: SPOKEN_DECK });
  const ask = async (body) => {
    const res = await post(base, '/deck/edit/export', { kind: 'video', ...body });
    return { status: res.status, ...await res.json() };
  };
  // your own voice: audio, and no manifest
  mkdirSync(path.join(dir, 'voices', 'me'), { recursive: true });
  writeFileSync(path.join(dir, 'voices', 'me', 'slide-01.wav'), 'a take');
  let r = await ask({ synthesize: { engine: 'piper', voice: 'en_US-ryan-high', dir: 'voices/me' } });
  assert.equal(r.status, 400);
  assert.match(r.error, /voices\/me\/ already holds a recording/);
  // another voice's folder
  mkdirSync(path.join(dir, 'voices', 'rachel'), { recursive: true });
  writeFileSync(path.join(dir, 'voices', 'rachel', 'slide-01.m4a'), 'audio');
  writeFileSync(path.join(dir, 'voices', 'rachel', 'manifest.json'), JSON.stringify({ engine: 'elevenlabs', voice: 'Rachel', slides: [] }));
  r = await ask({ synthesize: { engine: 'piper', voice: 'en_US-ryan-high', dir: 'voices/rachel' } });
  assert.equal(r.status, 400);
  assert.match(r.error, /Rachel's recording/);
  assert.equal(readFileSync(path.join(dir, 'voices', 'me', 'slide-01.wav'), 'utf8'), 'a take', 'untouched');

  r = await ask({ synthesize: { engine: 'piper', voice: 'x', dir: '../elsewhere' } });
  assert.equal(r.status, 400);
  assert.match(r.error, /inside the deck's folder/);
  r = await ask({ synthesize: { engine: 'piper --no-cache', voice: 'x', dir: 'voices/x' } });
  assert.equal(r.status, 400);
  assert.match(r.error, /name the engine/);
  r = await ask({ silent: true, synthesize: { engine: 'piper', voice: 'x', dir: 'voices/x' } });
  assert.equal(r.status, 400);
  assert.match(r.error, /one voice at a time/);

  const request = { slides: '2', synthesize: { engine: 'elevenlabs', voice: 'Rachel', dir: 'voices/eleven' } };
  r = await ask(request);
  assert.equal(r.status, 409);
  assert.deepEqual(r.preflight.missing, [2]);
  assert.equal(r.preflight.repairError, undefined);
  // An approved repair that cannot start returns the engine's reason and
  // lets the user decide whether to export as-is.
  r = await ask({ ...request, fix: true });
  assert.equal(r.status, 409);
  assert.match(r.preflight.repairError, /ElevenLabs needs an API key/);
  assert.ok(!existsSync(path.join(dir, 'deck-slides-2.mp4')));
});

test('/deck/edit/export renders silent when silence is picked, even beside a voiceover/', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const { dir, base, log } = await videoSession(t);
  const vo = path.join(dir, 'voiceover');
  mkdirSync(vo, { recursive: true });
  writeFileSync(path.join(vo, 'slide-01.m4a'), 'audio');
  writeFileSync(path.join(vo, 'manifest.json'), JSON.stringify({ engine: 'say', voice: 'Samantha', slides: [{ file: 'slide-01.m4a', hash: 'x' }, null] }));
  const r = await (await post(base, '/deck/edit/export', { kind: 'video', silent: true })).json();
  assert.equal(r.ok, true, r.error);
  assert.match(log(), /0 narrated \(silent\)/, 'the voiceover/ beside it was not used');
});

test('/deck/edit/export writes the format, quality and subtitles the card asked for', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const { dir, base, log } = await videoSession(t);
  const vo = path.join(dir, 'voiceover');
  mkdirSync(vo, { recursive: true });
  writeFileSync(path.join(vo, 'slide-01.m4a'), 'audio');
  writeFileSync(path.join(vo, 'slide-01.txt'), 'Hello there. This is the first slide.');
  // a take in your own voice carries no hash — the freshness check (#536) has nothing to hold it to
  writeFileSync(path.join(vo, 'manifest.json'), JSON.stringify({ engine: 'say', voice: 'Samantha', slides: [{ file: 'slide-01.m4a' }, null] }));
  const calls = () => readFileSync(path.join(dir, 'ffmpeg-calls.log'), 'utf8');

  const r = await (await post(base, '/deck/edit/export', { kind: 'video', narration: 'voiceover', format: 'webm', quality: 'draft', subtitles: 'file' })).json();
  assert.equal(r.ok, true, `export refused: ${r.error}\n${log()}`);
  assert.equal(r.file, 'deck.webm');
  assert.equal(r.subtitles, 'deck.vtt', 'WebM carries WebVTT, and the deck is told where');
  assert.match(calls(), /libvpx-vp9 .*-crf 40 .*libopus/, 'the draft VP9 encode reached ffmpeg');
  // ffprobe stands in at 2.5s: the two sentences share it by length (12 + 24 characters)
  assert.equal(readFileSync(path.join(dir, 'deck.vtt'), 'utf8'),
    'WEBVTT\n\n00:00:00.000 --> 00:00:00.833\nHello there.\n\n00:00:00.833 --> 00:00:02.500\nThis is the first slide.\n');

  const embedded = await (await post(base, '/deck/edit/export', { kind: 'video', narration: 'voiceover', format: 'mov', quality: 'high', subtitles: 'embed' })).json();
  assert.equal(embedded.ok, true, embedded.error);
  assert.equal(embedded.file, 'deck.mov');
  assert.equal(embedded.subtitles, undefined, 'an embedded track is not a file to open');
  assert.match(calls(), /-crf 18 /);
  assert.match(calls(), /-map 0 -map 1 -c copy -c:s mov_text .*deck\.mov/);
  assert.ok(!existsSync(path.join(dir, 'deck.srt')));

  // refused before anything runs
  for (const [body, why] of [[{ format: 'avi' }, /format must be mp4, mov, webm/],
    [{ quality: 'ultra' }, /quality must be draft, standard, high/], [{ subtitles: 'burn' }, /subtitles must be none, embed, file/]]) {
    const res = await post(base, '/deck/edit/export', { kind: 'video', ...body });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, why);
  }
});

test('/deck/edit/export writes no subtitles for a render with nothing spoken, and says so', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const { dir, base, log } = await videoSession(t);
  const r = await (await post(base, '/deck/edit/export', { kind: 'video', silent: true, subtitles: 'file' })).json();
  assert.equal(r.ok, true, r.error);
  assert.equal(r.subtitles, undefined);
  assert.ok(!existsSync(path.join(dir, 'deck.srt')));
  assert.match(log(), /subtitles: nothing is spoken in this render — none written/);
});

test('/deck/edit/history/at previews a deck over 1MB, and says why when it cannot (#508)', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  // over Node's 1 MB execFileSync default, which used to throw ENOBUFS and be
  // reported as a missing revision — a black rectangle in the history panel
  const big = `${DECK}<!-- ${'pad '.repeat(420_000)}-->\n`;
  writeFileSync(deck, big);
  const g = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  g(['init', '-q', '.']);
  g(['config', 'user.email', 't@example.com']);
  g(['config', 'user.name', 'Test']);
  g(['add', '-A']);
  g(['commit', '-qm', 'big deck']);
  const at = g(['rev-parse', '--short', 'HEAD']).trim();
  const { base } = await startEdit(t, dir, { extraArgs: ['--git'] });

  const r = await fetch(`${base}/deck/edit/history/at?ref=${at}&embedded`);
  assert.equal(r.status, 200, 'a big deck is not a missing revision');
  const html = await r.text();
  assert.ok(html.length > 1024 * 1024, `the whole deck came back (${html.length} bytes)`);
  assert.match(html, /<base href="\/">/, 'and it is the preview shape, with its base href');

  // a ref git really does not know is still a 404 — but a legible one, because
  // this body is rendered inside the preview frame
  const missing = await fetch(`${base}/deck/edit/history/at?ref=deadbeef&embedded`);
  assert.equal(missing.status, 404);
  const body = await missing.text();
  assert.match(body, /no such revision of this deck/);
  assert.match(body, /<!doctype html>/i, 'a page, not a bare line that renders as a black rectangle');
});

// The shape `decklight init` scaffolds: themes already inline, nothing left
// for the bundler to flatten. It is the common deck to publish, and the one
// `decklight publish` needs --no-bundle for — which the route works out rather
// than handing a presenter a refusal about a flag.
// one file: an embedded theme AND an embedded runtime — a deck with only the
// theme in it (an import with a derived theme, #520) still has the runtime to
// bundle in
const ONE_FILE_DECK = DECK.replace('<html><body>', '<html><head><style data-theme="ink"></style></head><body>')
  .replace('</body>', '<script data-decklight-runtime="js">var Decklight = {}</script>\n</body>');

/** A repo with a GitHub remote and one commit — what a plan can be made from. */
function repoWithRemote(dir, html = ONE_FILE_DECK, { remote = 'git@github.com:acme/talks.git' } = {}) {
  writeFileSync(path.join(dir, 'deck.html'), html);
  git(['init', '-q', '-b', 'main'], dir);
  if (remote) git(['remote', 'add', 'origin', remote], dir);
  git(['add', 'deck.html'], dir);
  git(['-c', 'user.email=a@b.c', '-c', 'user.name=A', 'commit', '-qm', 'first'], dir);
}

test('/deck/edit/publish/plan names where the deck would go, without putting it there', async (t) => {
  const dir = tmp(t);
  repoWithRemote(dir);
  const { base } = await startEdit(t, dir);

  const j = await (await fetch(base + '/deck/edit/publish/plan')).json();
  assert.equal(j.ok, true, j.error);
  assert.equal(j.remote, 'origin');
  assert.equal(j.branch, 'gh-pages');
  // The URL is the point of asking: it is what somebody will be sent, and the
  // deck shows it BEFORE taking a confirmation.
  assert.equal(j.url, 'https://acme.github.io/talks/');
  assert.equal(typeof j.signing, 'boolean');
  // The words a deck would show come from HERE, because the runtime is not
  // allowed to name the signing client at all (test/sign.test.mjs).
  if (!j.signing) assert.match(j.why, /npm install sigstore/);
  assert.equal(j.bundled, false, 'a deck that is already one file would be bundled again');

  // A plan is a read. Nothing was pushed, nothing was committed, nothing moved.
  assert.equal(git(['rev-list', '--count', 'HEAD'], dir), '1');
  assert.equal(git(['branch', '--list', 'gh-pages'], dir), '');
  assert.equal(git(['status', '--porcelain'], dir), '');
});

test('/deck/edit/publish/plan refuses when there is nowhere to publish to', async (t) => {
  const dir = tmp(t);
  repoWithRemote(dir, ONE_FILE_DECK, { remote: null });
  const { base } = await startEdit(t, dir);

  const r = await fetch(base + '/deck/edit/publish/plan');
  assert.equal(r.status, 409);
  assert.match((await r.json()).error, /nowhere to publish to/);
});

test('publishing without the client that signs it is a refusal, not an unsigned page', async (t) => {
  const dir = tmp(t);
  repoWithRemote(dir);
  const { base } = await startEdit(t, dir);

  // sigstore is an OPTIONAL dependency and CI installs with --omit=optional,
  // so this is the shape the suite actually runs in — and the one that must
  // never end with a page on the internet that nothing vouches for.
  const { loadClient } = await import('../cli/sign.mjs');
  if (await loadClient()) return t.skip('sigstore is installed here — the refusal cannot be provoked');

  const plan = await (await fetch(base + '/deck/edit/publish/plan')).json();
  assert.equal(plan.signing, false, 'the plan claims it could sign');

  const r = await post(base, '/deck/edit/publish');
  assert.equal(r.status, 500);
  assert.match((await r.json()).error, /sign/i);
  assert.equal(git(['branch', '--list', 'gh-pages'], dir), '', 'a branch was written anyway');
});

test('a long export says where it is, slide by slide, on the event stream', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);          // two slides
  const chrome = writeFakeBin(dir, 'fake-chrome', FAKE_CHROME);
  const { base } = await startEdit(t, dir, { env: { PATH: dir, DECKLIGHT_CHROME: chrome } });

  // The deck's own channel, read the way the deck reads it. Without this the
  // progress row can only say "this takes a moment" and then sit there.
  const events = [];
  const res = await fetch(base + '/deck/events');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  (async () => {
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true }));
      if (done) return;
      buf += dec.decode(value, { stream: true });
      for (const m of buf.matchAll(/event: export\ndata: (.*)\n/g)) events.push(JSON.parse(m[1]));
      buf = buf.slice(buf.lastIndexOf('\n\n') + 1);
    }
  })();
  t.after(() => reader.cancel().catch(() => { /* already closed */ }));

  assert.equal((await post(base, '/deck/edit/export', { kind: 'pptx' })).status, 200);
  const stop = Date.now() + 4000;
  while (!events.some((e) => e.state === 'done') && Date.now() < stop) await new Promise((ok) => setTimeout(ok, 25));

  assert.deepEqual(events.map((e) => e.state), ['start', 'slide', 'slide', 'done'], JSON.stringify(events));
  assert.deepEqual(events.filter((e) => e.state === 'slide').map((e) => [e.n, e.of]), [[1, 2], [2, 2]]);
  assert.equal(events.at(-1).file, 'deck.pptx');
});

// ── the deck is written atomically (tools/atomic-write.mjs) ────────────────

test('a server-side edit lands whole, leaves no staging file, and reloads exactly once', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } }); // PATH=dir: no git, no agents

  // The deck's own reload stream. The watcher listens to the DIRECTORY (a path
  // watch follows the inode a rename replaces), so an atomic write is two
  // directory events — the staging file appearing, and the rename over the
  // deck. Only the second is about this deck, and the deck must be told once.
  let reloads = 0;
  const res = await fetch(base + '/deck/events');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  (async () => {
    for (;;) {
      const { done, value } = await reader.read().catch(() => ({ done: true }));
      if (done) return;
      reloads += (dec.decode(value, { stream: true }).match(/data: {"reload"/g) ?? []).length;
    }
  })();
  t.after(() => reader.cancel().catch(() => { /* already closed */ }));

  assert.equal((await post(base, '/deck/edit/slide/layout', { slide: 1, layout: 'split' })).status, 200);
  // well past the 150 ms debounce, so a second event would have arrived
  const stop = Date.now() + 2500;
  while (reloads < 1 && Date.now() < stop) await new Promise((ok) => setTimeout(ok, 25));
  await new Promise((ok) => setTimeout(ok, 600));

  assert.equal(reloads, 1, 'one edit must be one reload — the staging file is not a change to the deck');
  assert.match(readFileSync(deck, 'utf8'), /<section data-layout="split">/);
  assert.deepEqual(readdirSync(dir).sort(), ['deck.html'],
    'a staging file left beside the deck is one `decklight bundle` would find');
});

// ── a deck as data (#520): the configuration is JSON, and is edited as such ──
test('a recorded track is written into the configuration block, as JSON, every other key kept', () => {
  const data = (json) => '<!doctype html><html><head>\n  <script type="application/json" data-decklight-config>\n  ' + json + '\n  </script>\n</head><body><div class="decklight"><section><h1>x</h1></section></div></body></html>';
  const blockOf = (html) => JSON.parse(/data-decklight-config>\n([\s\S]*?)\n\s*<\/script>/.exec(html)[1]);
  const want = [{ label: 'Mine', dir: 'voiceover', ext: 'wav', segments: true }];
  // an empty block, and a block with other keys
  assert.deepEqual(blockOf(upsertNarrationTrack(data('{}'), TRACK)).narration.files, want);
  const kept = upsertNarrationTrack(data('{ "decklight": "0.8.1", "theme": "aurora", "transition": "zoom" }'), TRACK);
  assert.deepEqual(blockOf(kept), { decklight: '0.8.1', theme: 'aurora', transition: 'zoom', narration: { files: want } });
  assert.match(kept, /\n  <script type="application\/json" data-decklight-config>\n  \{\n    "decklight": "0\.8\.1",/, 'indented where the block sits');
  // the same folder twice updates in place; another folder is added
  const twice = upsertNarrationTrack(upsertNarrationTrack(data('{}'), TRACK), { ...TRACK, label: 'Take 2' });
  assert.deepEqual(blockOf(twice).narration.files, [{ ...want[0], label: 'Take 2' }]);
  const two = upsertNarrationTrack(twice, { label: 'Cloned', dir: 'voices/clone' });
  assert.equal(blockOf(two).narration.files.length, 2);
  // the one-string form becomes the first entry, ext/segments moving into it
  const one = upsertNarrationTrack(data('{ "narration": { "files": "old", "ext": "m4a", "liveUrl": "/tts" } }'), TRACK);
  assert.deepEqual(blockOf(one).narration, { liveUrl: '/tts', files: [{ label: 'old', dir: 'old', ext: 'm4a' }, want[0]] });
  // and the dirs read back the same way
  assert.deepEqual(configuredTrackDirs(two), ['voiceover', 'voices/clone']);
  assert.deepEqual(configuredTrackDirs(data('{ "narration": { "files": "old" } }')), ['old']);
  assert.deepEqual(configuredTrackDirs(data('{}')), []);
  // a block that is not JSON is refused, never guessed at
  assert.equal(upsertNarrationTrack(data('{ nope }'), TRACK), null);
  assert.deepEqual(configuredTrackDirs(data('{ nope }')), []);
});

// ── the deck recorder's take gets a manifest (#535) ───────────────────────
test('POST /deck/edit/narration/record?kind=manifest writes the take’s manifest.json — hashed from the deck’s notes, merged per range, and the folder becomes a track', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), SPOKEN_DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const { manifestHash, slideTexts } = await import('../tools/narration-manifest.mjs');
  const wav = Buffer.from('RIFF....WAVEfmt ');
  await fetch(base + '/deck/edit/narration/record?slide=1&kind=wav&dir=voices%2Fkore', { method: 'POST', body: wav });
  await fetch(base + '/deck/edit/narration/record?slide=1&kind=wav&seg=1&dir=voices%2Fkore', { method: 'POST', body: wav });
  const header = { engine: 'gemini', model: 'gemini-2.5-pro-tts', voice: 'Kore', voiceId: 'Kore', style: 'warm, welcoming' };
  const post = (body) => fetch(base + '/deck/edit/narration/record?slide=1&kind=manifest&dir=voices%2Fkore', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  // after slide 1 of a whole-deck take: one entry, the rest of the range null
  const r1 = await (await post({ ...header, range: [1, 2], slides: { 1: { segments: [1] } } })).json();
  assert.deepEqual(r1, { ok: true, dir: 'voices/kore', file: 'manifest.json', slides: 1 });
  const texts = slideTexts(SPOKEN_DECK);
  let m = JSON.parse(readFileSync(path.join(dir, 'voices', 'kore', 'manifest.json'), 'utf8'));
  assert.equal(m.engine, 'gemini'); assert.equal(m.voice, 'Kore'); assert.equal(m.model, 'gemini-2.5-pro-tts');
  assert.deepEqual(m.slides[0], { file: 'slide-01.wav', hash: manifestHash(header, texts[0]), segments: [{ file: 'slide-01-01.wav' }] },
    'the hash is the clip key of the deck’s own notes for the slide — the one voiceover.mjs would write');
  assert.equal(m.slides[1], null, 'not recorded yet');
  assert.equal(readFileSync(path.join(dir, 'voices', 'kore', 'slide-01.txt'), 'utf8'), texts[0], 'the script beside the file, as voiceover writes it');
  // after slide 2: both
  await post({ ...header, range: [1, 2], slides: { 1: { segments: [1] }, 2: { segments: [] } } });
  m = JSON.parse(readFileSync(path.join(dir, 'voices', 'kore', 'manifest.json'), 'utf8'));
  assert.equal(m.slides[1]?.file, 'slide-02.wav');
  // a ranged re-record of slide 2 keeps slide 1's entry
  await post({ ...header, range: [2, 2], slides: { 2: { segments: [] } } });
  m = JSON.parse(readFileSync(path.join(dir, 'voices', 'kore', 'manifest.json'), 'utf8'));
  assert.equal(m.slides[0]?.file, 'slide-01.wav', 'outside the range, the take stands');
  // the folder is now a track the export can offer, refreshed into by this voice
  const tracks = (await (await fetch(base + '/deck/edit/narration/tracks')).json()).tracks;
  const kore = tracks.find((x) => x.dir === 'voices/kore');
  assert.equal(kore?.manifest, true);
  assert.equal(kore?.engine, 'gemini');
  assert.equal(kore?.voice, 'Kore');
  assert.equal(kore?.voiceId, 'Kore');
  assert.ok(kore?.slides?.includes(1), 'which slides it holds, for the recorder\'s plan card');
  // …and how many of its clips have no lip-sync beside them: what the export
  // card says is made first when a cartoon character is on screen
  assert.equal(kore?.nolips, kore?.files, 'no sidecars yet: every clip needs one');
  writeFileSync(path.join(dir, 'voices', 'kore', 'slide-01.visemes.json'), '{"v":1,"duration":1,"cues":[]}');
  const lipped = (await (await fetch(base + '/deck/edit/narration/tracks')).json()).tracks.find((x) => x.dir === 'voices/kore');
  assert.equal(lipped.nolips, kore.files - 1, 'a clip with its sidecar is not counted');
  // …and whether this machine can make it at all: a reason, or null
  const said = (await (await fetch(base + '/deck/edit/narration/tracks')).json()).visemes;
  assert.ok(said === null || typeof said === 'string', 'visemes: why not, or null');
  // what it refuses: no engine, a bad range, not JSON, a folder outside the deck
  assert.equal((await post({ voice: 'Kore', range: [1, 2], slides: {} })).status, 400);
  assert.equal((await post({ ...header, range: [2, 1], slides: {} })).status, 400);
  assert.equal((await fetch(base + '/deck/edit/narration/record?slide=1&kind=manifest&dir=voices%2Fkore', { method: 'POST', body: '{nope' })).status, 400);
  assert.equal((await fetch(base + '/deck/edit/narration/record?slide=1&kind=manifest&dir=..%2Fout', { method: 'POST', body: '{}' })).status, 400);
});

test('setting a legacy track’s voice only updates its manifest and preserves note freshness', async (t) => {
  const dir = tmp(t);
  const track = path.join(dir, 'voices', 'legacy');
  mkdirSync(track, { recursive: true });
  writeFileSync(path.join(dir, 'deck.html'), SPOKEN_DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const { recorderManifest, slideTexts, staleSlides } = await import('../tools/narration-manifest.mjs');
  const header = { engine: 'elevenlabs', model: 'eleven_v4', voice: null, style: '' };
  const texts = slideTexts(SPOKEN_DECK);
  const original = recorderManifest({ header, texts, range: { from: 1, to: 2 }, recorded: { 1: {}, 2: {} } });
  original.slides[1].hash = 'older-notes-hash';
  const file = path.join(track, 'manifest.json');
  writeFileSync(file, JSON.stringify(original));
  const wav = path.join(track, 'slide-01.wav');
  writeFileSync(wav, 'original audio');
  const setVoice = (voice, voiceId) => fetch(base + '/deck/edit/narration/record?slide=1&kind=voice&dir=voices%2Flegacy', {
    method: 'POST', body: JSON.stringify({ engine: header.engine, voice, voiceId }),
  });

  const r = await setVoice('Capucine, voix française', 'capucine-id');
  assert.equal(r.status, 200);
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual([saved.voice, saved.voiceId], ['Capucine, voix française', 'capucine-id']);
  assert.deepEqual(staleSlides(saved, texts).stale, [2]);
  assert.equal(readFileSync(wav, 'utf8'), 'original audio');
  assert.equal((await setVoice('Another voice', 'another-id')).status, 409);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).voiceId, 'capucine-id');
});

// ── your own voice keeps a manifest: the beats as read (#850) ───────────────
test('your own voice\'s manifest records the beats as read, keeps the slides already on disk, and the track list says what drifted', async (t) => {
  const dir = tmp(t);
  // slide 1 speaks; the first </section> is slide 1's
  const deck = (one) => DECK.replace('</section>', `<aside class="notes">${one}</aside></section>`);
  writeFileSync(path.join(dir, 'deck.html'), deck('One. Two. [click] Three.'));
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const me = path.join(dir, 'voices', 'me');
  mkdirSync(me, { recursive: true });
  // recorded before #850: slide 2's take is on disk with no manifest
  writeFileSync(path.join(me, 'slide-02.wav'), 'audio');
  const wav = Buffer.from('RIFF....WAVEfmt ');
  for (const q of ['slide=1&kind=wav', 'slide=1&kind=wav&seg=1', 'slide=1&kind=wav&seg=2']) {
    await fetch(base + `/deck/edit/narration/record?${q}&dir=voices%2Fme`, { method: 'POST', body: wav });
  }
  const r = await fetch(base + '/deck/edit/narration/record?slide=1&kind=manifest&dir=voices%2Fme', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mine: true, range: [1, 1], slides: { 1: { segments: [1, 2] } } }),
  });
  assert.equal((await r.json()).ok, true, 'no engine is needed for your own voice');
  const m = JSON.parse(readFileSync(path.join(me, 'manifest.json'), 'utf8'));
  assert.equal(m.recorder, 'mic');
  assert.equal(m.engine, null);
  assert.deepEqual(m.slides[0].beats, ['One. Two.', 'Three.'], 'the beats as they were read');
  assert.deepEqual(m.slides[1], { file: 'slide-02.wav' }, 'the take already on disk is kept, with no script: unknown');
  // in step: nothing drifted
  const tracks = async () => (await (await fetch(base + '/deck/edit/narration/tracks')).json()).tracks.find((x) => x.dir === 'voices/me');
  assert.deepEqual((await tracks()).drift, []);
  assert.equal((await tracks()).mine, true);
  // the [click] moves a sentence: the track list says so, by slide and by kind
  writeFileSync(path.join(dir, 'deck.html'), deck('One. [click] Two. Three.'));
  assert.deepEqual((await tracks()).drift, [{ slide: 1, why: 'clicks', was: 2, now: 2 }]);
  // put back: in step again
  writeFileSync(path.join(dir, 'deck.html'), deck('One. Two. [click] Three.'));
  assert.deepEqual((await tracks()).drift, []);
});

// ── a voice folder follows its slides (#916) ────────────────────────────────
test('a slide inserted moves the recordings with their slides, and Z and ⇧Z move them back and forth', async (t) => {
  const dir = tmp(t);
  const words = ['One says this.', 'Two says this.', 'Three says this.'];
  const deckOf = (list) => DECK.replace(/<section>[\s\S]*<\/section>/, list.map((w, i) => `<section><h2>S${i + 1}</h2><aside class="notes">${w}</aside></section>`).join('\n    '));
  const deckPath = path.join(dir, 'deck.html');
  writeFileSync(deckPath, deckOf(words));
  const { slideBeats } = await import('../tools/narration-manifest.mjs');
  const me = path.join(dir, 'voices', 'me');
  mkdirSync(me, { recursive: true });
  const beats = slideBeats(deckOf(words));
  beats.forEach((_, i) => writeFileSync(path.join(me, `slide-0${i + 1}.wav`), `take ${i + 1}`));
  const manifest = { engine: null, model: null, voice: null, style: null, recorder: 'mic', slides: beats.map((b, i) => ({ file: `slide-0${i + 1}.wav`, beats: b })) };
  writeFileSync(path.join(me, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const take = (n) => readFileSync(path.join(me, `slide-0${n}.wav`), 'utf8');
  const track = async () => (await (await fetch(base + '/deck/edit/narration/tracks')).json()).tracks.find((x) => x.dir === 'voices/me');

  assert.equal((await post(base, '/deck/edit/slide', { op: 'new', slide: 1 })).status, 200);
  assert.equal(take(3), 'take 2', 'slide 2\'s take is slide 3\'s now');
  assert.equal(existsSync(path.join(me, 'slide-02.wav')), false, 'the new slide has nothing recorded');
  assert.deepEqual((await track()).drift, [], 'an insert flags nothing');
  assert.equal((await (await post(base, '/deck/edit/undo')).json()).ok, true);
  assert.equal(take(2), 'take 2', 'Z moved the folder back with the deck');
  assert.equal(existsSync(path.join(me, 'slide-04.wav')), false);
  assert.equal((await (await post(base, '/deck/edit/redo')).json()).ok, true);
  assert.equal(take(4), 'take 3', '⇧Z moved it forward again');
});

// ── an edit made with no server running is offered a realign ────────────────
test('a slide pasted in while no server ran is offered a realign, which Z takes back', async (t) => {
  const dir = tmp(t);
  const words = ['One says this.', 'Two says this.', 'Three says this.'];
  const deckOf = (list) => DECK.replace(/<section>[\s\S]*<\/section>/, list.map((w, i) => `<section><h2>S${i + 1}</h2><aside class="notes">${w}</aside></section>`).join('\n    '));
  const { slideBeats } = await import('../tools/narration-manifest.mjs');
  const me = path.join(dir, 'voices', 'me');
  mkdirSync(me, { recursive: true });
  const beats = slideBeats(deckOf(words));
  beats.forEach((_, i) => writeFileSync(path.join(me, `slide-0${i + 1}.wav`), `take ${i + 1}`));
  writeFileSync(path.join(me, 'manifest.json'), JSON.stringify({ recorder: 'mic', slides: beats.map((b, i) => ({ file: `slide-0${i + 1}.wav`, beats: b })) }, null, 2) + '\n');
  // a slide pasted in by an editor before the server started: positions are off, the words say where each belongs
  writeFileSync(path.join(dir, 'deck.html'), deckOf(['Pasted in.', ...words]));
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const take = (n) => readFileSync(path.join(me, `slide-0${n}.wav`), 'utf8');
  const track = async () => (await (await fetch(base + '/deck/edit/narration/tracks')).json()).tracks.find((x) => x.dir === 'voices/me');
  const t2 = await track();
  assert.equal(t2.drift.length, 3);
  assert.deepEqual(t2.realign, { moves: [[1, 2], [2, 3], [3, 4]], said: '3 recordings look shifted by one from slide 1' });
  const r = await (await post(base, '/deck/edit/narration/realign', { dir: 'voices/me' })).json();
  assert.equal(r.ok, true);
  assert.equal(r.moved, 3);
  assert.equal(take(2), 'take 1');
  assert.deepEqual((await track()).drift, []);
  assert.equal((await track()).realign, undefined);
  assert.equal((await (await post(base, '/deck/edit/undo')).json()).ok, true);
  assert.equal(take(1), 'take 1', 'Z takes a realign back too');
  assert.equal((await post(base, '/deck/edit/narration/realign', { dir: '../x' })).status, 400);
  assert.equal((await post(base, '/deck/edit/narration/realign', { dir: 'voices/nope' })).status, 404);
});

// ── deleting a recorded voice ───────────────────────────────────────────────
test('a recorded voice is deleted from the disk and the deck stops listing it', async (t) => {
  const dir = tmp(t);
  const me = path.join(dir, 'voices', 'me');
  const ai = path.join(dir, 'voices', 'ai');
  mkdirSync(path.join(me, 'faces'), { recursive: true });
  mkdirSync(ai, { recursive: true });
  writeFileSync(path.join(me, 'slide-01.wav'), 'take 1');
  writeFileSync(path.join(me, 'slide-01-01.wav'), 'beat 1');
  writeFileSync(path.join(me, 'slide-01.mp4'), 'footage');
  writeFileSync(path.join(me, 'faces', 'x.json'), '{}');
  writeFileSync(path.join(me, 'manifest.json'), JSON.stringify({ recorder: 'mic', slides: [{ file: 'slide-01.wav' }] }));
  writeFileSync(path.join(ai, 'slide-01.wav'), 'ai take');
  const config = "Decklight.init({ narration: { files: [{ label: 'me', dir: 'voices/me' }, { label: 'ai', dir: 'voices/ai' }] } });";
  writeFileSync(path.join(dir, 'deck.html'), DECK.replace('</body>', `<script>${config}</script>\n</body>`));
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const dry = await (await post(base, '/deck/edit/narration/delete', { dir: 'voices/me', dry: true })).json();
  assert.equal(dry.ok, true);
  assert.equal(dry.files, 5, 'every file in the folder is counted, sub-folders too');
  assert.equal(existsSync(me), true, 'a dry run touches nothing');
  const r = await (await post(base, '/deck/edit/narration/delete', { dir: './voices/me/' })).json();
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(existsSync(me), false, 'the folder is gone with everything in it');
  assert.equal(readFileSync(path.join(ai, 'slide-01.wav'), 'utf8'), 'ai take', 'the other voice is untouched');
  const html = readFileSync(path.join(dir, 'deck.html'), 'utf8');
  assert.doesNotMatch(html, /voices\/me/);
  assert.match(html, /dir: 'voices\/ai'/);
  const tracks = (await (await fetch(base + '/deck/edit/narration/tracks')).json()).tracks.map((x) => x.dir);
  assert.deepEqual(tracks, ['voices/ai']);
  assert.equal((await post(base, '/deck/edit/narration/delete', { dir: 'voices/me' })).status, 404, 'a voice deleted is not there to delete again');
  assert.equal((await post(base, '/deck/edit/narration/delete', { dir: '../x' })).status, 400);
  assert.equal((await post(base, '/deck/edit/narration/delete', { dir: '.' })).status, 404, 'never the deck\'s own folder');
  assert.equal(existsSync(path.join(dir, 'deck.html')), true);
});

test('a folder that holds more than one voice, or a page, is never deleted whole', async (t) => {
  const dir = tmp(t);
  for (const d of ['voices', 'voices/ai', 'talk']) mkdirSync(path.join(dir, d), { recursive: true });
  writeFileSync(path.join(dir, 'voices', 'slide-01.wav'), 'parent take');
  writeFileSync(path.join(dir, 'voices', 'ai', 'slide-01.wav'), 'ai take');
  writeFileSync(path.join(dir, 'talk', 'slide-01.wav'), 'talk take');
  writeFileSync(path.join(dir, 'talk', 'other.html'), '<!doctype html>');
  const config = "Decklight.init({ narration: { files: ['voices', { dir: 'voices/ai' }, 'talk'] } });";
  writeFileSync(path.join(dir, 'deck.html'), DECK.replace('</body>', `<script>${config}</script>\n</body>`));
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const parent = await post(base, '/deck/edit/narration/delete', { dir: 'voices' });
  assert.equal(parent.status, 409);
  assert.match((await parent.json()).error, /holds another voice, voices\/ai/);
  const page = await post(base, '/deck/edit/narration/delete', { dir: 'talk' });
  assert.equal(page.status, 409);
  assert.match((await page.json()).error, /talk\/other\.html/);
  assert.equal(readFileSync(path.join(dir, 'voices', 'ai', 'slide-01.wav'), 'utf8'), 'ai take');
  assert.equal(existsSync(path.join(dir, 'talk', 'other.html')), true);
  // the inner voice itself can go, and the list stays a list
  assert.equal((await (await post(base, '/deck/edit/narration/delete', { dir: 'voices/ai' })).json()).ok, true);
  assert.match(readFileSync(path.join(dir, 'deck.html'), 'utf8'), /files: \['voices', 'talk'\]/);
});

test('without trust the delete route is refused and nothing goes', async (t) => {
  const dir = tmp(t);
  mkdirSync(path.join(dir, 'voices', 'me'), { recursive: true });
  writeFileSync(path.join(dir, 'voices', 'me', 'slide-01.wav'), 'take');
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { extraArgs: ['--no-trust'], env: { PATH: dir } });
  assert.equal((await post(base, '/deck/edit/narration/delete', { dir: 'voices/me' })).status, 403);
  assert.equal(existsSync(path.join(dir, 'voices', 'me', 'slide-01.wav')), true);
});

test('removeNarrationTrack takes one folder out of every shape of narration.files', async () => {
  const { removeNarrationTrack: rm } = await import('../cli/edit.mjs');
  const lit = (files) => `<script>Decklight.init({ narration: { files: ${files} } })</script>`;
  const files = (html) => /files: ([\s\S]*?) \} \}\)/.exec(html)[1];
  assert.equal(files(rm(lit("[{ dir: 'voices/me' }, 'voices/b']"), 'voices/me')), "['voices/b']");
  assert.equal(files(rm(lit("['voices/b', { dir: 'voices/me' }]"), 'voices/me')), "['voices/b']");
  assert.equal(files(rm(lit("['a', './voices/me/', 'b']"), 'voices/me')), "['a', 'b']");
  assert.equal(files(rm(lit("[{ label: 'me', dir: 'voices/me', segments: true }]"), './voices/me/')), '[]');
  assert.equal(files(rm(lit("'voices/me'"), 'voices/me')), '[]', 'the one-string form');
  assert.equal(rm(lit("['x']"), 'voices/me'), lit("['x']"), 'a folder the deck does not list leaves it as it was');
  assert.equal(files(rm(lit("[{ manifest: 'https://x/m.json', dir: 'voices/me' }]"), 'voices/me')), "[{ manifest: 'https://x/m.json', dir: 'voices/me' }]", 'a hosted track is not a folder');
  const block = '<script type="application/json" data-decklight-config>\n{"narration":{"files":[{"dir":"voices/me"},"voices/b"],"engine":"say"}}\n</script>';
  const after = JSON.parse(/>([\s\S]*)<\/script>/.exec(rm(block, 'voices/me/'))[1]);
  assert.deepEqual(after.narration, { files: ['voices/b'], engine: 'say' });
  assert.equal(rm('<script>Decklight.init(makeConfig())</script>', 'voices/me'), '<script>Decklight.init(makeConfig())</script>');
});

// ── an edit from outside the server renumbers them too (#954) ───────────────
test('a slide put in or taken out of the file by hand moves the recordings with their slides, and Z moves them back', async (t) => {
  const dir = tmp(t);
  const words = ['One says this.', 'Two says this.', 'Three says this.'];
  const deckOf = (list) => DECK.replace(/<section>[\s\S]*<\/section>/, list.map((w) => `<section><h2>${w.split(' ')[0]}</h2><aside class="notes">${w}</aside></section>`).join('\n    '));
  const deckPath = path.join(dir, 'deck.html');
  const start = deckOf(words);
  writeFileSync(deckPath, start);
  const { slideBeats } = await import('../tools/narration-manifest.mjs');
  const me = path.join(dir, 'voices', 'me');
  mkdirSync(me, { recursive: true });
  const beats = slideBeats(start);
  beats.forEach((_, i) => writeFileSync(path.join(me, `slide-0${i + 1}.wav`), `take ${i + 1}`));
  writeFileSync(path.join(me, 'manifest.json'), JSON.stringify({ recorder: 'mic', slides: beats.map((b, i) => ({ file: `slide-0${i + 1}.wav`, beats: b })) }, null, 2) + '\n');
  const { base, waitFor, log } = await startEdit(t, dir, { env: { PATH: dir } });
  const take = (n) => readFileSync(path.join(me, `slide-0${n}.wav`), 'utf8');
  const manifest = () => JSON.parse(readFileSync(path.join(me, 'manifest.json'), 'utf8')).slides.map((x) => x?.file ?? null);
  const track = async () => (await (await fetch(base + '/deck/edit/narration/tracks')).json()).tracks.find((x) => x.dir === 'voices/me');
  const reloads = () => (log().match(/changed → reload/g) ?? []).length;

  // an editor puts a slide in before slide 2
  writeFileSync(deckPath, deckOf([words[0], 'New says this.', words[1], words[2]]));
  await waitFor(/narration: voices\/me: 2 recordings moved with the new slide 2/);
  assert.equal(take(1), 'take 1');
  assert.equal(existsSync(path.join(me, 'slide-02.wav')), false, 'the new slide has nothing recorded');
  assert.equal(take(3), 'take 2');
  assert.equal(take(4), 'take 3');
  assert.deepEqual(manifest(), ['slide-01.wav', null, 'slide-03.wav', 'slide-04.wav'], 'the manifest moved with the files');
  assert.deepEqual((await track()).drift, [], 'nothing reads as out of step');
  assert.equal((await track()).realign, undefined);
  // Z puts the deck back, and the folder with it — and that write is not followed a second time
  const before = reloads();
  assert.equal((await (await post(base, '/deck/edit/undo')).json()).ok, true);
  assert.equal(readFileSync(deckPath, 'utf8'), start);
  assert.equal(take(2), 'take 2');
  assert.equal(existsSync(path.join(me, 'slide-04.wav')), false);
  await waitFor(new RegExp(`(?:changed → reload[\\s\\S]*){${before + 1}}`));
  assert.equal(take(2), 'take 2', 'the server\'s own write moved nothing again');

  // an editor takes slide 2 out: its take goes to .trash/, the rest shift down
  writeFileSync(deckPath, deckOf([words[0], words[2]]));
  await waitFor(/narration: voices\/me: 1 recording moved as slide 2 went; slide 2's set aside in \.trash\//);
  assert.equal(take(1), 'take 1');
  assert.equal(take(2), 'take 3');
  assert.equal(existsSync(path.join(me, 'slide-03.wav')), false);
  assert.ok(readdirSync(path.join(me, '.trash')).length, 'the deleted slide\'s take is set aside, not lost');
  assert.equal((await (await post(base, '/deck/edit/undo')).json()).ok, true);
  assert.equal(take(2), 'take 2', 'Z brings it back');
  assert.equal(take(3), 'take 3');

  // Notes reworded without a slide move leave recordings in place and add an undo.
  const { undo } = await (await fetch(base + '/deck/ping')).json();
  const n = reloads();
  writeFileSync(deckPath, deckOf([words[0], 'Two says something else.', words[2]]));
  await waitFor(new RegExp(`(?:changed → reload[\\s\\S]*){${n + 1}}`));
  assert.equal(take(2), 'take 2');
  assert.equal(take(3), 'take 3');
  assert.equal((await (await fetch(base + '/deck/ping')).json()).undo, undo + 1);
});

test('an outside agent\'s commit moves the recordings first, even before the file watch looks', async (t) => {
  const dir = tmp(t);
  const deckOf = (list) => DECK.replace(/<section>[\s\S]*<\/section>/, list.map((w) => `<section><h2>${w}</h2><aside class="notes">${w} says this.</aside></section>`).join('\n    '));
  const deckPath = path.join(dir, 'deck.html');
  writeFileSync(deckPath, deckOf(['One', 'Two']));
  const me = path.join(dir, 'voices', 'me');
  mkdirSync(me, { recursive: true });
  writeFileSync(path.join(me, 'slide-01.wav'), 'take 1');
  writeFileSync(path.join(me, 'slide-02.wav'), 'take 2');
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  writeFileSync(deckPath, deckOf(['Zero', 'One', 'Two']));
  await post(base, '/deck/edit/commit', { message: 'put a slide first' });
  assert.equal(readFileSync(path.join(me, 'slide-02.wav'), 'utf8'), 'take 1');
  assert.equal(readFileSync(path.join(me, 'slide-03.wav'), 'utf8'), 'take 2');
});

// ── an agent's edit renumbers the voice folders too (#920) ─────────────────
test('an agent that puts a slide in moves the recordings with their slides in the same undo step, and says so', async (t) => {
  const dir = tmp(t);
  const words = ['One says this, and then two more lines.', 'Two says this.', 'Three says this.'];
  const deckOf = (list) => DECK.replace(/<section>[\s\S]*<\/section>/, list.map((w, i) => `<section><h2>S${i + 1}</h2><aside class="notes">${w}</aside></section>`).join('\n    '));
  const deckPath = path.join(dir, 'deck.html');
  const start = deckOf(words);
  writeFileSync(deckPath, start);
  const { slideBeats } = await import('../tools/narration-manifest.mjs');
  const me = path.join(dir, 'voices', 'me');
  mkdirSync(me, { recursive: true });
  const beats = slideBeats(start);
  beats.forEach((_, i) => writeFileSync(path.join(me, `slide-0${i + 1}.wav`), `take ${i + 1}`));
  writeFileSync(path.join(me, 'manifest.json'), JSON.stringify({ recorder: 'mic', slides: beats.map((b, i) => ({ file: `slide-0${i + 1}.wav`, beats: b })) }, null, 2) + '\n');
  // the agent splits slide 1: its last lines go to a new slide after it
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFakeBin(bin, 'claude', [
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "const d = readFileSync('deck.html', 'utf8');",
    "writeFileSync('deck.html', d.replace('One says this, and then two more lines.</aside></section>', 'One says this.</aside></section>\\n    <section><h2>New</h2><aside class=\"notes\">And then two more lines.</aside></section>'));",
  ].join('\n'));
  const { base, waitFor } = await startEdit(t, dir, { env: { PATH: bin, CLAUDE_CONFIG_DIR: path.join(dir, 'claude-home'), DECKLIGHT_HOME: path.join(dir, 'home') } });
  const take = (n) => readFileSync(path.join(me, `slide-0${n}.wav`), 'utf8');
  const track = async () => (await (await fetch(base + '/deck/edit/narration/tracks')).json()).tracks.find((x) => x.dir === 'voices/me');

  await post(base, '/deck/edit/agent', { prompt: 'move the last two lines to a new slide after this one', slide: 1 });
  const p = await agentSettled(base);
  assert.equal(p.agentAsks.at(-1).changed, true);
  assert.equal(p.agentAsks.at(-1).voicesFollowed, 'voices/me: 2 recordings moved with the new slide 2');
  await waitFor(/narration: voices\/me: 2 recordings moved with the new slide 2/);
  assert.equal(take(1), 'take 1');
  assert.equal(existsSync(path.join(me, 'slide-02.wav')), false, 'the new slide has nothing recorded');
  assert.equal(take(3), 'take 2');
  assert.equal(take(4), 'take 3');
  assert.deepEqual((await track()).drift.map((d) => d.slide), [1], 'only the slide whose words changed');
  assert.equal((await track()).realign, undefined, 'nothing reads as shifted');

  assert.equal((await (await post(base, '/deck/edit/undo')).json()).ok, true);
  assert.equal(readFileSync(deckPath, 'utf8'), start, 'Z puts the deck back…');
  assert.equal(take(2), 'take 2', '…and the folder with it');
  assert.equal(existsSync(path.join(me, 'slide-04.wav')), false);
  assert.equal((await (await post(base, '/deck/edit/redo')).json()).ok, true);
  assert.equal(take(4), 'take 3', '⇧Z moves it forward again');
});

test('an agent edit whose recordings cannot follow leaves the folder as it was and says so', async (t) => {
  const dir = tmp(t);
  const deckOf = (list) => DECK.replace(/<section>[\s\S]*<\/section>/, list.map((w, i) => `<section><h2>S${i + 1}</h2><aside class="notes">${w}</aside></section>`).join('\n    '));
  writeFileSync(path.join(dir, 'deck.html'), deckOf(['One.', 'Two.']));
  const me = path.join(dir, 'voices', 'me');
  mkdirSync(me, { recursive: true });
  writeFileSync(path.join(me, 'slide-01.wav'), 'take 1');
  writeFileSync(path.join(me, 'slide-02.wav'), 'take 2');
  writeFileSync(path.join(me, 'slide-03.wav'), 'a stray take past the deck');
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFakeBin(bin, 'claude', [
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "const d = readFileSync('deck.html', 'utf8');",
    "writeFileSync('deck.html', d.replace('<section><h2>S1</h2>', '<section><h2>New</h2><aside class=\"notes\">Zero.</aside></section>\\n    <section><h2>S1</h2>'));",
  ].join('\n'));
  const { base } = await startEdit(t, dir, { env: { PATH: bin, CLAUDE_CONFIG_DIR: path.join(dir, 'claude-home'), DECKLIGHT_HOME: path.join(dir, 'home') } });
  await post(base, '/deck/edit/agent', { prompt: 'put a slide first' });
  const p = await agentSettled(base);
  assert.equal(p.agentAsks.at(-1).changed, true, 'the edit stands');
  assert.equal(p.agentAsks.at(-1).voicesFollowed, undefined);
  assert.equal(readFileSync(path.join(me, 'slide-01.wav'), 'utf8'), 'take 1', 'nothing moved');
  assert.equal(readFileSync(path.join(me, 'slide-03.wav'), 'utf8'), 'a stray take past the deck', 'nothing overwritten');
  assert.equal((await (await post(base, '/deck/edit/undo')).json()).ok, true);
  assert.equal(readFileSync(path.join(dir, 'deck.html'), 'utf8'), deckOf(['One.', 'Two.']));
});

// ── a track recorded from older notes is named, and refused unless allowed (#536) ──
test('/deck/edit/export refuses a narration recorded from other notes, names the slides, and renders it when the card says so', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const { dir, base, log } = await videoSession(t, { deck: SPOKEN_DECK });
  const { manifestHash, slideTexts } = await import('../tools/narration-manifest.mjs');
  const header = { engine: 'say', model: 'Samantha', voice: 'Samantha', style: '' };
  const texts = slideTexts(SPOKEN_DECK);
  const vo = path.join(dir, 'voices', 'samantha');
  mkdirSync(vo, { recursive: true });
  writeFileSync(path.join(vo, 'slide-01.m4a'), 'audio');
  writeFileSync(path.join(vo, 'slide-02.m4a'), 'audio');
  // slide 1 voiced from the notes the deck has; slide 2 from notes it no longer has
  writeFileSync(path.join(vo, 'manifest.json'), JSON.stringify({ ...header, slides: [
    { file: 'slide-01.m4a', hash: manifestHash(header, texts[0]) },
    { file: 'slide-02.m4a', hash: manifestHash(header, 'what the notes used to say') },
  ] }));
  // the card learns it from the track list
  const tracks = (await (await fetch(base + '/deck/edit/narration/tracks')).json()).tracks;
  assert.equal(tracks.find((x) => x.dir === 'voices/samantha')?.stale, 1, 'one slide recorded from older notes');
  // refused by default, with the slide and the way out
  let r = await post(base, '/deck/edit/export', { kind: 'video', narration: 'voices/samantha' });
  assert.equal(r.status, 409);
  const { preflight } = await r.json();
  assert.deepEqual(preflight.stale, [2]);
  assert.equal(preflight.canFix, true);
  assert.ok(!existsSync(path.join(dir, 'deck.mp4')));
  // a range that does not reach the stale slide is not stopped by it
  r = await post(base, '/deck/edit/export', { kind: 'video', narration: 'voices/samantha', slides: '1' });
  assert.equal((await r.json()).ok, true, 'slide 1 alone is in step');
  // picked on the card with the mark showing: rendered, and still said
  r = await post(base, '/deck/edit/export', { kind: 'video', narration: 'voices/samantha', allowStale: true });
  assert.equal((await r.json()).ok, true);
  assert.match(log(), /--allow-stale: rendering slide 2 with the older narration/);
  assert.equal((await post(base, '/deck/edit/export', { kind: 'video', narration: 'voices/samantha', allowStale: 'yes' })).status, 400, 'a flag, not a string');
});

// ── your own voice exports: no manifest, read off the disk ──────────────────
test('/deck/edit/export renders your own voice, which leaves no manifest — and refuses a folder of beats alone', async (t) => {
  if (noFakeChrome) return t.skip('the stand-in Chrome is a script, and execFile will not spawn a .cmd');
  const { dir, base, log } = await videoSession(t, { deck: SPOKEN_DECK });
  const me = path.join(dir, 'voices', 'me');
  mkdirSync(me, { recursive: true });
  for (const f of ['slide-01.wav', 'slide-01-01.wav', 'slide-01-02.wav', 'slide-02.wav']) writeFileSync(path.join(me, f), 'audio');
  const beats = path.join(dir, 'voices', 'beats');
  mkdirSync(beats, { recursive: true });
  writeFileSync(path.join(beats, 'slide-01-01.wav'), 'audio');
  // the card learns both from the track list: one renders, one does not
  const tracks = (await (await fetch(base + '/deck/edit/narration/tracks')).json()).tracks;
  const mine = tracks.find((x) => x.dir === 'voices/me');
  assert.equal(mine?.manifest, false);
  assert.equal(mine?.renders, true, 'a whole-slide file is something a render plays');
  assert.equal(tracks.find((x) => x.dir === 'voices/beats')?.renders, false);
  const r = await post(base, '/deck/edit/export', { kind: 'video', narration: 'voices/me' });
  assert.equal((await r.json()).ok, true);
  assert.match(log(), /carr(y|ies) no notes hash \(recorded by hand\) — not checked/, 'and it says the take was not checked');
  const no = await post(base, '/deck/edit/export', { kind: 'video', narration: 'voices/beats' });
  assert.equal(no.status, 409);
  const { preflight } = await no.json();
  assert.deepEqual(preflight.missing, [1, 2]);
  assert.equal(preflight.canFix, false);
});

// ── the inspector's file facts (I, PRESENTING) ────────────────────────────

test('the inspector hears where a slide and its blocks live, and what check says about it', async (t) => {
  const dir = tmp(t);
  const deck = DECK.replace('<ul><li>one</li></ul>', '<ul><li>one</li></ul>\n      <img src="gone.png" alt="">');
  writeFileSync(path.join(dir, 'deck.html'), deck);
  const { base } = await startEdit(t, dir);
  const j = await (await fetch(base + '/deck/edit/inspect?slide=1')).json();
  assert.equal(j.ok, true, j.error);
  assert.equal(j.file, 'deck.html');
  assert.deepEqual(j.lines, [4, 8], 'the section, open tag to close tag');
  assert.deepEqual(j.blocks.map((b) => b.tag), ['h2', 'ul', 'img'], 'by the raw index the element routes use');
  assert.deepEqual(j.blocks.map((b) => b.lines), [[5, 5], [6, 6], [7, 7]]);
  assert.ok(j.findings.some((f) => /gone\.png/.test(f.message)), 'a missing asset is said on its slide');
  const two = await (await fetch(base + '/deck/edit/inspect?slide=2')).json();
  assert.deepEqual(two.lines, [9, 11]);
  assert.deepEqual(two.findings, [], "slide 1's asset is not slide 2's");
  for (const bad of ['0', '3', 'x', '']) {
    const r = await fetch(base + '/deck/edit/inspect?slide=' + bad);
    assert.equal(r.status, 400, `slide=${bad}`);
    assert.match((await r.json()).error, /the deck has 2/);
  }
});

// ── several elements at once (selecting several) ───────────────────────────

const SEVERAL = '<div class="decklight">\n<section>\n  <h2>T</h2>\n  <p>a</p>\n  <p>b</p>\n  <p>c</p>\n  <aside class="notes">n</aside>\n</section>\n</div>';

test('removeSlideElements: several taken off in one edit, each with its line, whatever order they are named in', () => {
  assert.equal(removeSlideElements(SEVERAL, 1, [{ index: 3, tag: 'p' }, { index: 1 }]),
    '<div class="decklight">\n<section>\n  <h2>T</h2>\n  <p>b</p>\n  <aside class="notes">n</aside>\n</section>\n</div>');
  assert.throws(() => removeSlideElements(SEVERAL, 1, [{ index: 1, tag: 'h2' }]), (e) => e.code === 'STALE');
  assert.throws(() => removeSlideElements(SEVERAL, 1, [{ index: 9 }]), (e) => e.code === 'STALE');
  assert.throws(() => removeSlideElements(SEVERAL, 1, [{ index: 1 }, { index: 1 }]), /named twice/);
  assert.throws(() => removeSlideElements(SEVERAL, 1, []), /one to 64/);
});

test('duplicateSlideElements: each copied right after itself, and the copies said where they are now', () => {
  const { html, copies } = duplicateSlideElements(SEVERAL, 1, [{ index: 3 }, { index: 1 }]);
  assert.match(html, /<h2>T<\/h2>\n {2}<p>a<\/p>\n {2}<p>a<\/p>\n {2}<p>b<\/p>\n {2}<p>c<\/p>\n {2}<p>c<\/p>\n {2}<aside/);
  assert.deepEqual(copies, [{ index: 2, markup: '<p>a</p>' }, { index: 5, markup: '<p>c</p>' }]);
});

test('moveSlideElements: a block steps past its neighbour together, a gap closes, and the end refuses', () => {
  const up = moveSlideElements(SEVERAL, 1, [{ index: 2 }, { index: 3 }], -1);
  assert.match(up.html, /<h2>T<\/h2>\n {2}<p>b<\/p>\n {2}<p>c<\/p>\n {2}<p>a<\/p>\n {2}<aside/);
  assert.deepEqual(up.indices, [1, 2]);
  // a and c, with b between: down, each steps past what follows it
  const twoDeck = SEVERAL.replace('<p>c</p>\n', '<p>c</p>\n  <p>d</p>\n');
  const down = moveSlideElements(twoDeck, 1, [{ index: 1 }, { index: 3 }], 1);
  assert.match(down.html, /<h2>T<\/h2>\n {2}<p>b<\/p>\n {2}<p>a<\/p>\n {2}<p>d<\/p>\n {2}<p>c<\/p>/);
  assert.deepEqual(down.indices, [2, 4]);
  assert.throws(() => moveSlideElements(SEVERAL, 1, [{ index: 0 }, { index: 2 }], -1), (e) => e.code === 'REFUSED' && /already first/.test(e.message));
  assert.throws(() => moveSlideElements(SEVERAL, 1, [{ index: 3 }], 1), (e) => e.code === 'REFUSED');
  assert.throws(() => moveSlideElements(SEVERAL, 1, [{ index: 4 }], -1), (e) => e.code === 'REFUSED' && /notes and sources/.test(e.message));
});

test('edit JSON decodes once across real socket chunks and caps bodies in bytes', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { extraArgs: ['--no-git'] });
  const token = await sessionOf(base);
  const path_ = '/deck/edit/slide/notes';
  const text = 'café 日本語 '.repeat(11_000).trim();
  const bytes = Buffer.from(JSON.stringify({ slide: 1, text }));
  assert.ok(bytes.length > 100_000);
  const split = bytes.indexOf(Buffer.from('é')) + 1;
  async function send(first, rest) {
    return await new Promise((resolve, reject) => {
      const req = http.request(base + path_, {
        method: 'POST', agent: false, headers: { 'x-decklight-token': token, 'content-type': 'application/json' },
      }, (res) => {
        res.setEncoding('utf8');
        let reply = '';
        res.on('data', (chunk) => { reply += chunk; });
        res.on('end', () => resolve([res.statusCode, JSON.parse(reply)]));
      });
      req.on('error', reject);
      req.write(first);
      setTimeout(() => req.end(rest), 25);
    });
  }
  assert.equal((await send(bytes.subarray(0, split), bytes.subarray(split)))[0], 200);
  assert.ok(readFileSync(deck, 'utf8').includes(text));
  const tooBig = Buffer.from(JSON.stringify({ slide: 1, text: '界'.repeat(340_000) }));
  const [status, error] = await send(tooBig.subarray(0, 100), tooBig.subarray(100));
  assert.equal(status, 413);
  assert.match(error.error, /1000000 bytes/);
  const declared = await post(base, path_, { slide: 1, text: '界'.repeat(340_000) });
  assert.equal(declared.status, 413);
});

test('edit requests distinguish refused input, malformed JSON, and a real disk failure', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { extraArgs: ['--no-git'] });
  const ep = '/deck/edit/slide/notes';
  const bad = await post(base, ep, { slide: 1, text: 10 });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { ok: false, error: 'bad payload: text must be string' });
  const invalid = await fetch(base + ep, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{invalid' });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { ok: false, error: 'the request body is not JSON' });
  renameSync(deck, path.join(dir, 'saved.html'));
  mkdirSync(deck);
  const failed = await post(base, ep, { slide: 1, text: 'new notes' });
  assert.equal(failed.status, 500);
  assert.match((await failed.json()).error, /directory|EISDIR|EPERM/i);
});

test('an immediate undo names and takes back the outside change before undoing editor work', async (t) => {
  const dir = tmp(t);
  const deck = path.join(dir, 'deck.html');
  writeFileSync(deck, DECK);
  const { base } = await startEdit(t, dir, { extraArgs: ['--no-git'] });
  await post(base, '/deck/edit/slide/notes', { slide: 1, text: 'Notes from the editor.' });
  const saved = readFileSync(deck, 'utf8');
  const outside = saved.replace('</body>', '<!-- saved outside -->\n</body>');
  assert.notEqual(outside, saved);
  writeFileSync(deck, outside);
  const undo1 = await (await post(base, '/deck/edit/undo', {})).json();
  assert.equal(undo1.what, 'a change made outside the editor');
  assert.equal(readFileSync(deck, 'utf8'), saved);
  const undo2 = await (await post(base, '/deck/edit/undo', {})).json();
  assert.equal(undo2.what, 'notes');
  assert.equal(readFileSync(deck, 'utf8'), DECK);
  await post(base, '/deck/edit/redo', {});
  await post(base, '/deck/edit/redo', {});
  assert.equal(readFileSync(deck, 'utf8'), outside);
});

test('undo history shares equal snapshots and evicts old entries by bytes', () => {
  const history = createHistory(10, { maxBytes: 9 });
  history.record('aaa', { what: 'first' }, 'bbb');
  history.record('bbb', { what: 'second' }, 'ccc');
  assert.deepEqual(history.counts(), { undo: 2, redo: 0 });
  assert.equal(history.matches('undo', 'external'), false);
  history.record('ccc', { what: 'third' }, 'ddd');
  assert.deepEqual(history.counts(), { undo: 2, redo: 0 });
  assert.equal(history.next('undo').what, 'third');
  assert.equal(history.undo('ddd'), 'ccc');
  assert.equal(history.next('undo').what, 'second');
});

test('the editor serves probes and new edits while a pre-commit hook is running', async (t) => {
  const dir = gitRepoWithDeck(t);
  const deck = path.join(dir, 'deck.html');
  const hooks = path.join(dir, '.git', 'hooks');
  mkdirSync(hooks, { recursive: true });
  const hook = path.join(hooks, 'pre-commit');
  git(['config', 'core.hooksPath', '.git/hooks'], dir);
  writeFileSync(hook, '#!/bin/sh\n: > hook-started\nsleep 15\n');
  chmodSync(hook, 0o755);
  const { base } = await startEdit(t, dir, { extraArgs: ['--git', '--no-commit-messages'] });
  await post(base, '/deck/edit/slide/notes', { slide: 1, text: 'First note.' });
  const commit = post(base, '/deck/edit/commit', { message: 'Keep first note' });
  // Observe the hook itself: a fast ping before Git started would prove nothing.
  const at = Date.now();
  while (!existsSync(path.join(dir, 'hook-started')) && Date.now() - at < 5000) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.ok(existsSync(path.join(dir, 'hook-started')));
  const ping = await fetch(base + '/deck/ping', { signal: AbortSignal.timeout(1000) });
  assert.equal(ping.status, 200);
  const edit = await post(base, '/deck/edit/slide/notes', { slide: 1, text: 'Second note.' });
  assert.equal(edit.status, 200);
  const committed = await (await commit).json();
  assert.equal(committed.committed, true);
  assert.match(readFileSync(deck, 'utf8'), /Second note/);
  assert.match(git(['show', 'HEAD:deck.html'], dir), /First note/);
  assert.match(git(['diff', 'HEAD', '--', 'deck.html'], dir), /Second note/);
});

test('agent output preserves a UTF-8 character split between writes', async (t) => {
  const dir = tmp(t);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const result = 'Résumé 日本語';
  const line = JSON.stringify({ type: 'result', result }) + '\n';
  writeFakeBin(bin, 'claude', [
    'const buf = Buffer.from(' + JSON.stringify(line) + ');',
    "const split = buf.indexOf(Buffer.from('é')) + 1;",
    'process.stdout.write(buf.subarray(0, split));',
    'await new Promise((resolve) => setTimeout(resolve, 75));',
    'process.stdout.write(buf.subarray(split));',
  ].join('\n'));
  const { base } = await startEdit(t, dir, { extraArgs: ['--no-git'], env: { PATH: bin } });
  assert.equal((await post(base, '/deck/edit/agent', { prompt: 'Summarize this deck.' })).status, 200);
  const state = await agentSettled(base);
  assert.equal(state.agentAsks.at(-1).tail, result);
});

// ── a take not the length of its words is listed for a listen (#1005) ──────
test('the track list names an engine track\'s clips whose length does not fit their script', async (t) => {
  const dir = tmp(t);
  writeFileSync(path.join(dir, 'deck.html'), DECK);
  const { base } = await startEdit(t, dir, { env: { PATH: dir } });
  const v = path.join(dir, 'voices', 'gilles');
  mkdirSync(v, { recursive: true });
  // 16-bit mono at 24 kHz: `seconds` of silence, with a header that says so
  const wavOf = (seconds) => {
    const n = 2 * Math.round(seconds * 24000);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + n, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
    h.write('data', 36); h.writeUInt32LE(n, 40);
    return Buffer.concat([h, Buffer.alloc(n)]);
  };
  const put = (stem, text, seconds) => {
    writeFileSync(path.join(v, `${stem}.wav`), wavOf(seconds));
    writeFileSync(path.join(v, `${stem}.txt`), text);
  };
  put('slide-01', 'You ask, it answers.', 2.1);
  put('slide-02-01', 'You ask, it answers.', 3.28);
  writeFileSync(path.join(v, 'manifest.json'), JSON.stringify({
    engine: 'elevenlabs', model: 'eleven_v4_turbo', voice: 'Gilles', style: 'warmly',
    slides: [{ file: 'slide-01.wav', hash: 'x' }, { file: 'slide-02.wav', hash: 'y', segments: [{ file: 'slide-02-01.wav' }] }],
  }));
  const tracks = (await (await fetch(base + '/deck/edit/narration/tracks')).json()).tracks;
  const odd = tracks.find((x) => x.dir === 'voices/gilles')?.odd;
  assert.equal(odd?.length, 1, 'slide 1 runs its length; slide 2\'s first beat does not');
  assert.deepEqual({ ...odd[0], seconds: Number(odd[0].seconds.toFixed(2)) }, { slide: 2, beat: 1, seconds: 3.28, expected: 20 / 14 });
});
