// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `decklight theme` — the gates a third-party theme has to clear, and what
// MARKING one does to a deck (SPEC THEME_DISTRIBUTION).
//
// The gates themselves are the ones the shipped themes already pass
// (test/contrast.mjs runs the same function over themes/), so what is worth
// pinning here is the other direction: that a BROKEN file is refused, that it
// is refused with the reason, and that refusing it leaves the deck alone. And
// that marking a good one puts a reference in the deck — never its CSS.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { rmTemp } from './helpers.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateTheme, themeNameFrom, validThemeName, REQUIRED, markGates, MARK_TINT, calloutGates, figureGates, stepsGates } from '../shared/theme-check.mjs';
import { fetchTheme, reportLines } from '../cli/theme.mjs';
import { addedThemeLink, addedThemeStyle, setMarked, markedRefs, markedEntries, parseRef } from '../cli/theme-refs.mjs';
import { MarketplaceError } from '../cli/marketplace.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, '../cli/decklight.mjs');
const AURORA = path.resolve(here, '../themes/aurora.css');

/** A theme that passes everything — the shipped one, so the bar is the real bar. */
const good = () => readFileSync(AURORA, 'utf8');

test('a shipped theme satisfies its own contract', () => {
  const r = validateTheme(good());
  assert.equal(r.ok, true, r.errors.join('\n'));
  assert.equal(r.missing.length, 0);
  assert.equal(REQUIRED.length, 56, 'the contract is 56 tokens (SPEC THEMING)');
});

test('a missing token is named, and counted against the contract', () => {
  const r = validateTheme(good().replace(/--ansi-bright-cyan:[^;]+;/, ''));
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ['ansi-bright-cyan']);
  assert.ok(r.errors.some((e) => e === 'missing token --ansi-bright-cyan'));
  // this is what an old theme meeting a grown contract looks like, so the
  // report has to say how far off it is rather than just listing lines
  assert.ok(reportLines('x', r).some((l) => /1 of 56 tokens missing/.test(l)));
});

test('an unreadable pairing is named with the ratio it actually got', () => {
  const r = validateTheme(good().replace(/--fg:[^;]+;/, '--fg: #0b0f24;'));
  assert.equal(r.ok, false);
  const line = r.errors.find((e) => e.startsWith('--fg on --bg') || e.startsWith('--fg ('));
  assert.ok(line, r.errors.join('\n'));
  assert.match(line, /< 4\.5$/, 'the gate it missed');
  assert.match(line, /\d\.\d\d/, 'and the number it got');
});

test('a gradient canvas is judged at every stop, not just the first', () => {
  // aurora's --bg is a three-stop gradient; text readable over the first stop
  // and invisible over the last is not a readable theme
  const css = good().replace(/--bg:[^;]+;/,
    '--bg: linear-gradient(160deg, #05060a 0%, #e8eefc 100%);');
  const r = validateTheme(css);
  assert.equal(r.ok, false, 'the light stop must fail the light --fg');
  assert.ok(r.failures.some((f) => f.fg === 'fg' && f.bg === 'bg'));
});

test('a file that is not a theme says so once, not 56 times', () => {
  const r = validateTheme('body { color: red; }');
  assert.equal(r.ok, false);
  assert.equal(r.empty, true);
  assert.equal(r.errors.length, 1, 'one clear line beats 56 missing-token lines');
  assert.match(r.errors[0], /is this a Decklight theme/);
});

test('the theme name comes from the file, however it was addressed', () => {
  assert.equal(themeNameFrom('nord-deep.css'), 'nord-deep');
  assert.equal(themeNameFrom('/a/b/nord-deep.css'), 'nord-deep');
  assert.equal(themeNameFrom('https://gist.github.com/u/x/raw/abc/nord-deep.css?v=2'), 'nord-deep');
  assert.equal(themeNameFrom('https://example.com/themes/Nord_Deep.CSS'), 'Nord_Deep');
});

test('a name the runtime would silently ignore is refused instead', () => {
  // applyTheme only resolves [\w-]+ — a name outside it installs fine and then
  // does nothing when picked, which is the worst of both
  assert.equal(validThemeName('nord-deep'), true);
  assert.equal(validThemeName('nord deep'), false);
  assert.equal(validThemeName('nord.deep'), false);
  assert.equal(validThemeName(''), false);
});

// ── the reference, and the elements it becomes ───────────────────────────

const DATA_DECK = (cfg = '{ "decklight": "0.9.0", "theme": "aurora" }') => '<!doctype html><html><head><title>T</title>\n'
  + `  <script type="application/json" data-decklight-config>\n  ${cfg}\n  </script>\n`
  + '</head><body><div class="decklight"><section>a</section></div></body></html>';
const cfgOf = (html) => JSON.parse(html.match(/data-decklight-config>([\s\S]*?)<\/script>/)[1]);

test('a reference is name@marketplace, and nothing else passes for one', () => {
  assert.deepEqual(parseRef('nord-deep@acme-themes'), { name: 'nord-deep', marketplace: 'acme-themes', ref: 'nord-deep@acme-themes' });
  for (const bad of ['nord-deep', '@acme', 'a@b@c', '../x@m', 'x@../m', 'a b@m', '']) {
    assert.equal(parseRef(bad), null, bad);
  }
});

test('marking edits only the list, in the block\'s own layout', () => {
  const one = setMarked(DATA_DECK(), 'nord@acme', true);
  assert.equal(one.changed, true);
  assert.match(one.html, /\{ "decklight": "0\.9\.0", "theme": "aurora", "markedThemes": \["nord@acme"\] \}/,
    'a one-line block stays on one line');
  const two = setMarked(one.html, 'dusk@acme', true);
  assert.deepEqual(cfgOf(two.html).markedThemes, ['nord@acme', 'dusk@acme']);
  assert.equal(setMarked(two.html, 'dusk@acme', true).changed, false, 'marked already');

  const pretty = DATA_DECK('{\n    "decklight": "0.9.0",\n    "theme": "aurora"\n  }');
  const p = setMarked(pretty, 'nord@acme', true).html;
  assert.match(p, /"theme": "aurora",\n {4}"markedThemes": \["nord@acme"\]\n/, 'a pretty one gets a line of its own');

  const off = setMarked(setMarked(two.html, 'nord@acme', false).html, 'dusk@acme', false).html;
  assert.equal(cfgOf(off).markedThemes, undefined, 'unmarking the last leaves no empty key behind');
  assert.equal(off, DATA_DECK(), 'and the deck is what it was');
});

test('the marks that would make the list ambiguous are refused', () => {
  const refused = (fn, re) => assert.throws(fn, (e) => e instanceof MarketplaceError && re.test(e.message));
  refused(() => setMarked(DATA_DECK(), 'aurora@acme', true), /a theme decklight ships/);
  const marked = setMarked(DATA_DECK(), 'nord@acme', true).html;
  refused(() => setMarked(marked, 'nord@other', true), /already marks nord@acme/);
  const opensOnIt = setMarked(DATA_DECK('{ "decklight": "0.9.0", "theme": "nord" }'), 'nord@acme', true).html;
  refused(() => setMarked(opensOnIt, 'nord@acme', false), /the theme the deck opens on/);
  refused(() => setMarked('<html><head></head><body><div class="decklight"></div></body></html>', 'nord@acme', true),
    /upgrade --link/);
});

test('a shipped theme is marked by its name — so a bundle carries it — and unmarks freely', () => {
  const one = setMarked(DATA_DECK(), 'ember', true);
  assert.equal(one.changed, true);
  assert.deepEqual(cfgOf(one.html).markedThemes, ['ember']);
  const both = setMarked(one.html, 'nord@acme', true, { source: 'acme/themes' }).html;
  assert.deepEqual(cfgOf(both).markedThemes, ['ember', 'nord@acme'], 'beside marketplace themes, in one list');
  assert.deepEqual(cfgOf(both).themeSources, { acme: 'acme/themes' }, 'and a shipped one records no source');
  // the theme the deck opens on can be unmarked when it is shipped: every
  // bundle carries the theme it opens on, so nothing is left missing
  const opensOnIt = setMarked(DATA_DECK('{ "decklight": "0.9.0", "theme": "ember" }'), 'ember', true).html;
  assert.equal(setMarked(opensOnIt, 'ember', false).changed, true);
  assert.throws(() => setMarked(DATA_DECK(), 'not-a-shipped-theme', true),
    (e) => e instanceof MarketplaceError && /neither a theme decklight ships nor a marketplace theme/.test(e.message));
});

test('markedRefs drops what is not a reference rather than guessing at it', () => {
  const html = DATA_DECK('{ "decklight": "0.9.0", "markedThemes": ["nord@acme", "loose", 7, "x@../y"] }');
  assert.deepEqual(markedRefs(html).map((r) => r.ref), ['nord@acme']);
  assert.deepEqual(markedEntries(DATA_DECK('{ "decklight": "0.9.0", "markedThemes": ["ember", "nord@acme", "nope"] }')).map((r) => r.ref),
    ['ember', 'nord@acme'], 'a shipped name is kept, a name nothing ships is not');
});

test('a marked theme is linked inert, under its marketplace', () => {
  const link = addedThemeLink({ name: 'nord-deep', marketplace: 'acme-themes', title: 'Acme' });
  assert.match(link, /^<link rel="stylesheet" href="decklight-theme\/acme-themes\/nord-deep\.css"/);
  assert.match(link, /data-theme="nord-deep" data-theme-added/, 'an added theme, so the picker groups it');
  assert.match(link, /data-theme-marketplace="acme-themes" data-theme-source="Acme"/);
  assert.match(link, /media="not all">$/, 'and inert — marking a theme must not change what is on screen');
});

test('a bundle carries a marked theme as a block that cannot close itself', () => {
  // a downloaded file is somebody else's, which is exactly when to check
  const block = addedThemeStyle({ name: 'x', marketplace: 'm' }, '/* </style><script>alert(1)</script> */ .decklight { --bg: #000; }');
  assert.equal(/<\/style>/i.test(block.slice(0, -'</style>'.length)), false);
  assert.match(block, /<\\\/style>/);
  assert.match(block, /^<style data-theme="x" data-theme-added data-theme-marketplace="m" media="not all">/);
});

test('theme check passes a shipped theme and fails a broken one', () => {
  const ok = spawnSync('node', [CLI, 'theme', 'gate', AURORA], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /✔ aurora/);
  assert.match(ok.stdout, /56 tokens present/);

  const dir = mkdtempSync(path.join(tmpdir(), 'decklight-theme-'));
  try {
    const broken = path.join(dir, 'broken.css');
    writeFileSync(broken, '.decklight { --bg: #ffffff; --fg: #fefefe; }');
    const bad = spawnSync('node', [CLI, 'theme', 'gate', broken], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /✘ broken/);
    assert.match(bad.stdout, /missing token/);
  } finally { rmTemp(dir); }
});

/** A decklight home with one local marketplace, `acme`, holding a passing theme and a broken one. */
function sandbox() {
  const dir = mkdtempSync(path.join(tmpdir(), 'decklight-theme-'));
  const home = path.join(dir, 'home');
  const repo = path.join(dir, 'acme');
  mkdirSync(path.join(repo, '.decklight'), { recursive: true });
  mkdirSync(path.join(repo, 'themes'), { recursive: true });
  writeFileSync(path.join(repo, 'themes/nord.css'), good());
  writeFileSync(path.join(repo, 'themes/broken.css'), '.decklight { --bg: #ffffff; --fg: #fefefe; }');
  writeFileSync(path.join(repo, '.decklight/marketplace.json'), JSON.stringify({
    name: 'acme', title: 'Acme', entries: [
      { name: 'nord', type: 'theme', source: 'themes/nord.css' },
      { name: 'broken', type: 'theme', source: 'themes/broken.css' },
    ],
  }));
  const env = { ...process.env, DECKLIGHT_HOME: home };
  execFileSync('node', [CLI, 'marketplace', 'add', repo], { env, stdio: 'ignore' });
  const deckPath = path.join(dir, 'talk.html');
  writeFileSync(deckPath, DATA_DECK());
  const run = (...args) => spawnSync('node', [CLI, 'theme', ...args], { encoding: 'utf8', env, cwd: dir });
  return { dir, home, deckPath, run };
}

test('a theme that fails the gates is not marked, and the deck is untouched', () => {
  const { dir, deckPath, run } = sandbox();
  try {
    for (const src of ['broken@acme', (writeFileSync(path.join(dir, 'b.css'), '.decklight { --bg: #fff; }'), path.join(dir, 'b.css'))]) {
      const r = run('add', src, deckPath);
      assert.equal(r.status, 1, src);
      assert.match(r.stderr, /was NOT marked/);
      assert.equal(readFileSync(deckPath, 'utf8'), DATA_DECK(), 'the deck is byte-for-byte what it was');
    }
  } finally { rmTemp(dir); }
});

test('theme add marks a marketplace theme — a reference, never its CSS', () => {
  const { dir, deckPath, run } = sandbox();
  try {
    const dry = run('add', 'nord@acme', deckPath, '--dry-run');
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /would mark nord@acme/);
    assert.equal(readFileSync(deckPath, 'utf8'), DATA_DECK());

    const add = run('add', 'nord', deckPath); // a bare name one marketplace alone has
    assert.equal(add.status, 0, add.stderr);
    assert.match(add.stdout, /marked nord@acme in .* look under "Acme"/);
    const after = readFileSync(deckPath, 'utf8');
    assert.deepEqual(cfgOf(after).markedThemes, ['nord@acme']);
    assert.doesNotMatch(after, /<style|--bg/, 'the theme stayed in its marketplace');

    assert.match(run('add', 'nord@acme', deckPath).stdout, /already marked/);
    const named = run('add', 'nord@acme', deckPath, '--name', 'x');
    assert.equal(named.status, 1, 'a marketplace theme is marked under its own name');
  } finally { rmTemp(dir); }
});

test('a file is copied into the personal marketplace, registered once, and marked there', () => {
  const { dir, home, deckPath, run } = sandbox();
  try {
    const shipped = run('add', AURORA, deckPath);
    assert.equal(shipped.status, 1, 'aurora would sit beside the shipped aurora');
    assert.match(shipped.stderr, /a theme decklight ships.*--name/);
    assert.ok(!existsSync(path.join(home, 'local')), 'and a refusal copies nothing');

    const add = run('add', AURORA, deckPath, '--name', 'house');
    assert.equal(add.status, 0, add.stderr);
    assert.match(add.stdout, /registered your personal marketplace "local"/);
    assert.equal(readFileSync(path.join(home, 'local/themes/house.css'), 'utf8'), good());
    assert.deepEqual(cfgOf(readFileSync(deckPath, 'utf8')).markedThemes, ['house@local']);

    const again = run('add', AURORA, deckPath, '--name', 'house');
    assert.doesNotMatch(again.stdout, /registered/, 'once');
    assert.match(again.stdout, /replaced house/, 're-adding a file IS its update path');
    const reg = JSON.parse(readFileSync(path.join(home, 'marketplaces.json'), 'utf8'));
    assert.equal(reg.marketplaces.local.source, path.join(home, 'local'));
    assert.ok(!path.join(home, 'local').startsWith(path.join(home, 'marketplaces')),
      'outside the clones, so `marketplace remove local` cannot delete your themes');
  } finally { rmTemp(dir); }
});

test('theme add marks a shipped theme by name, and theme remove takes it off', () => {
  const { dir, deckPath, run } = sandbox();
  try {
    const add = run('add', 'ember', deckPath);
    assert.equal(add.status, 0, add.stderr);
    assert.match(add.stdout, /marked ember in .* it will be part of the bundle/);
    assert.deepEqual(cfgOf(readFileSync(deckPath, 'utf8')).markedThemes, ['ember']);
    const off = run('remove', 'ember', deckPath);
    assert.equal(off.status, 0, off.stderr);
    assert.equal(readFileSync(deckPath, 'utf8'), DATA_DECK(), 'back to what it was');
  } finally { rmTemp(dir); }
});

test('theme remove unmarks, and will not take the theme the deck opens on', () => {
  const { dir, deckPath, run } = sandbox();
  try {
    run('add', 'nord@acme', deckPath);
    const missing = run('remove', 'dusk', deckPath);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /not marked .* it marks nord@acme/);

    writeFileSync(deckPath, readFileSync(deckPath, 'utf8').replace('"theme": "aurora"', '"theme": "nord"'));
    const opens = run('remove', 'nord', deckPath);
    assert.equal(opens.status, 1);
    assert.match(opens.stderr, /the theme the deck opens on/);

    writeFileSync(deckPath, readFileSync(deckPath, 'utf8').replace('"theme": "nord"', '"theme": "aurora"'));
    const off = run('remove', 'nord@acme', deckPath);
    assert.equal(off.status, 0, off.stderr);
    assert.equal(readFileSync(deckPath, 'utf8'), DATA_DECK(), 'back to what it was');
  } finally { rmTemp(dir); }
});

test('theme is routed and documented by the dispatcher', () => {
  const help = execFileSync('node', [CLI, '--help'], { encoding: 'utf8' });
  assert.match(help, /^  theme {4}/m);

  const own = execFileSync('node', [CLI, 'theme', '--help'], { encoding: 'utf8' });
  assert.match(own, /decklight theme gate/);
  assert.match(own, /decklight theme add/);

  assert.match(own, /decklight theme remove/);

  const unknown = spawnSync('node', [CLI, 'theme', 'install'], { encoding: 'utf8' });
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown subcommand "install"/);

  const noArgs = spawnSync('node', [CLI, 'theme', 'gate'], { encoding: 'utf8' });
  assert.equal(noArgs.status, 1);
  assert.match(noArgs.stderr, /needs a theme file or url/);
});

// ── provenance: where a marked theme came from (#339) ─────────────────────
//
// The picker used to group every runtime install under one "Added" bucket,
// whatever catalog it came from. The heading has to survive the deck
// TRAVELLING: a bundled deck opened on another machine has no
// ~/.decklight/marketplaces.json to look a catalog up in, so it is written onto
// the link a server serves and the block a bundle carries, or it is not
// available at all.

test('a theme from a catalog carries its identity AND its label', () => {
  // Two attributes because they are two different things: the kebab name is
  // what a later dedup or upgrade keys on, the title is what a human reads.
  for (const el of [
    addedThemeLink({ name: 'confluent', marketplace: 'decklight-confluent', title: 'Confluent' }),
    addedThemeStyle({ name: 'confluent', marketplace: 'decklight-confluent', title: 'Confluent' }, 'body{}'),
  ]) {
    assert.match(el, /data-theme-marketplace="decklight-confluent"/);
    assert.match(el, /data-theme-source="Confluent"/);
    assert.match(el, /data-theme-added/, 'and it is still an added theme');
  }
});

test('a catalog with no title carries only its name — nothing is invented', () => {
  // Deriving "Acme" from "acme-themes" breaks on `confluent-decklight` and puts
  // decklight in the business of naming other people's catalogs.
  for (const el of [addedThemeLink({ name: 'x', marketplace: 'acme-themes' }),
    addedThemeStyle({ name: 'x', marketplace: 'acme-themes' }, 'body{}')]) {
    assert.match(el, /data-theme-marketplace="acme-themes"/);
    assert.ok(!el.includes('data-theme-source'), 'no label rather than a guessed one');
  }
});

test('a hostile title cannot escape its attribute', () => {
  // The title is free text out of a manifest somebody else wrote, and it lands
  // in a double-quoted attribute in a served page and in a bundle.
  for (const el of [
    addedThemeLink({ name: 'x', marketplace: 'm', title: '"><script>alert(1)</script>' }),
    addedThemeStyle({ name: 'x', marketplace: 'm', title: '"><script>alert(1)</script>' }, 'body{}'),
  ]) {
    assert.ok(!el.includes('<script>'), 'the tag did not survive');
    assert.ok(!/data-theme-source="[^"]*"[^ >]/.test(el), 'the attribute did not break out');
    assert.match(el, /&quot;&gt;&lt;script&gt;/);
  }
});

// ── the highlight (PRESENTING_EDITING: emphasis while typing) ─────────────

test('a highlight is the accent tinted over the slide, and marked words must stay readable on it', () => {
  const base = { bg: '#101418', fg: '#e8eaed', 'heading-color': '#ffffff', accent: '#5aa9ff' };
  assert.deepEqual(markGates(base), [], 'a dark theme with a clear accent passes');
  assert.equal(MARK_TINT, 0.25, 'the default the stylesheet uses: color-mix(… 25%, transparent)');
  // a pale ink on a strong accent: the tint drowns the words
  const loud = { ...base, fg: '#a9b0b8', accent: '#ffd400' };
  const failed = markGates(loud);
  assert.ok(failed.some((f) => f.fg === 'fg' && f.min === 4.5), JSON.stringify(failed));
  assert.match(failed[0].message, /lower --mark-tint, or set --mark-bg and --mark-fg/);
  // a lighter tint is the theme's own fix
  assert.deepEqual(markGates({ ...loud, 'mark-tint': '8%' }).filter((f) => f.fg === 'fg'), []);
});

test('a theme may set its own highlight and ink; a highlight that does not show is refused', () => {
  const light = { bg: '#fdf6e3', fg: '#5e737a', 'heading-color': '#586e75', accent: '#268bd2' };
  assert.ok(markGates(light).length > 0, 'solarized\'s grey has no contrast to spare for an accent tint');
  assert.deepEqual(markGates({ ...light, 'mark-bg': '#eddeb1', 'mark-fg': '#073642' }), []);
  const invisible = markGates({ ...light, 'mark-bg': '#fcf5e2', 'mark-fg': '#073642' });
  assert.ok(invisible.some((f) => f.fg === 'mark-bg' && /would not show/.test(f.message)));
});

test('every stop of a gradient background is checked under a highlight', () => {
  const grad = { bg: 'linear-gradient(180deg, #555a5f 0%, #1c1e20 100%)', fg: '#eeeeee', 'heading-color': '#eeeeee', accent: '#13daec' };
  assert.ok(markGates(grad).some((f) => f.fg === 'fg'), 'the light stop fails at the default tint');
  assert.deepEqual(markGates({ ...grad, 'mark-tint': '18%' }), []);
});

test('a theme from elsewhere whose highlight would not read is warned, not refused: it still applies', () => {
  const shipped = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'themes', 'reveal-solarized.css'), 'utf8');
  // the same theme as it was before highlights existed
  const older = shipped.replace(/\n\s*\/\*[^*]*highlight[^*]*\*\/\n\s*--mark-bg:[^;]*;\n\s*--mark-fg:[^;]*;/, '');
  assert.notEqual(older, shipped, 'the fixture took the highlight off');
  const r = validateTheme(older);
  assert.equal(r.ok, true, 'still a theme: it applies');
  assert.ok(r.warnings.some((w) => /on a highlight/.test(w)), JSON.stringify(r.warnings));
  const lines = reportLines('reveal-solarized', r);
  assert.match(lines[0], /^✔/);
  assert.ok(lines.some((l) => /^ {2}⚠ .*set --mark-bg and --mark-fg/.test(l)), lines.join('\n'));
  assert.deepEqual(validateTheme(shipped).warnings, [], 'the shipped one sets its own pair');
});

// ── a code callout's bracket (CODE_AND_MATH, #1182) ─────────────────────────

test('a code callout\'s bracket is the accent on the code\'s ground, unless the theme sets its own ink', () => {
  const dark = { 'code-bg': '#26251f', accent: '#51483d' };
  const faint = calloutGates(dark);
  assert.equal(faint.length, 1);
  assert.equal(faint[0].fg, 'accent');
  assert.match(faint[0].message, /--accent on --code-bg: 1\.\d\d < 3 — a code callout's bracket would not show: set --callout-ink/);
  assert.deepEqual(calloutGates({ ...dark, 'callout-ink': '#c9a978' }), [], 'its own ink reads');
  assert.equal(calloutGates({ ...dark, 'callout-ink': '#3a3a30' })[0].fg, 'callout-ink', 'and is what is judged once set');
  // a theme from elsewhere still applies: a warning, as the highlight's
  const shipped = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'themes', 'reveal-serif.css'), 'utf8');
  const older = shipped.replace(/\n\s*--callout-ink:[^\n]*/, '');
  assert.notEqual(older, shipped, 'the fixture took the ink off');
  const r = validateTheme(older);
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => /set --callout-ink/.test(w)), JSON.stringify(r.warnings));
  assert.deepEqual(validateTheme(shipped).warnings, [], 'the shipped one sets its own ink');
});

// ── a figure's value (DECK_ANATOMY, #1181) ──────────────────────────────────

test('a figure\'s value is the accent on the slide, unless the theme sets its own ink, at large type\'s 3:1', () => {
  const light = { bg: '#fafaf8', accent: '#eb811b' };
  const faint = figureGates(light);
  assert.equal(faint.length, 1);
  assert.equal(faint[0].fg, 'accent');
  assert.match(faint[0].message, /--accent on --bg: 2\.\d\d < 3 — a figure's value would not read: set --figure-ink/);
  assert.deepEqual(figureGates({ ...light, 'figure-ink': '#c4660f' }), [], 'its own ink reads');
  assert.equal(figureGates({ ...light, 'figure-ink': '#f0c090' })[0].fg, 'figure-ink', 'and is what is judged once set');
  assert.equal(figureGates({ bg: 'linear-gradient(180deg, #ffffff 0%, #1a1a1a 100%)', accent: '#444444' }).length, 1, 'on every stop of the slide: dark on the light end, too dark on the dark one');
  // a theme from elsewhere still applies: a warning, as the callout's
  const shipped = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'themes', 'metropolis.css'), 'utf8');
  const older = shipped.replace(/\n\s*--figure-ink:[^\n]*/, '');
  assert.notEqual(older, shipped, 'the fixture took the ink off');
  const r = validateTheme(older);
  assert.equal(r.ok, true);
  assert.ok(r.warnings.some((w) => /set --figure-ink/.test(w)), JSON.stringify(r.warnings));
  assert.deepEqual(validateTheme(shipped).warnings, [], 'the shipped one sets its own ink');
});

// ── a run's strip (DECK_ANATOMY, #1188) ─────────────────────────────────────

test('a run\'s current step is the accent on the slide, unless the theme sets its own ink, at bold type\'s 3:1', () => {
  const light = { bg: '#fafaf8', accent: '#eb811b' };
  const faint = stepsGates(light);
  assert.equal(faint.length, 1);
  assert.match(faint[0].message, /--accent on --bg: 2\.\d\d < 3 — a run's current step would not read: set --steps-ink/);
  assert.deepEqual(stepsGates({ ...light, 'steps-ink': '#c4660f' }), [], 'its own ink reads');
  assert.equal(stepsGates({ ...light, 'steps-ink': '#f0c090' })[0].fg, 'steps-ink', 'and is what is judged once set');
  const shipped = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'themes', 'coastal.css'), 'utf8');
  const older = shipped.replace(/\n\s*--steps-ink:[^\n]*/, '');
  assert.notEqual(older, shipped, 'the fixture took the ink off');
  const r = validateTheme(older);
  assert.equal(r.ok, true, 'a theme from before the strip still applies');
  assert.ok(r.warnings.some((w) => /set --steps-ink/.test(w)), JSON.stringify(r.warnings));
  assert.deepEqual(validateTheme(shipped).warnings, [], 'the shipped one sets its own ink');
});

test('remote themes have a deadline, byte cap and HTTPS-only redirect hops', async () => {
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push(url);
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.redirect, 'manual');
    return Response.redirect('http://example.test/theme.css');
  };
  await assert.rejects(fetchTheme('https://example.test/theme.css', { fetchImpl }), /must use HTTPS/);
  assert.deepEqual(requests, ['https://example.test/theme.css']);
  await assert.rejects(fetchTheme('https://example.test/theme.css', {
    fetchImpl: async () => new Response(new Uint8Array(1_000_001)),
  }), /exceeds 1000000 bytes/);
  assert.equal(await fetchTheme('https://example.test/theme.css', {
    fetchImpl: async () => new Response('/* thème */'),
  }), '/* thème */');
});
