// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Build: src/index.js → dist/decklight.js (IIFE, global Decklight) + CSS copy.
// 'virtual:terminal' resolves to src/terminal/player.mjs when it exists so
// the core bundle works before the terminal subsystem lands.

import { build } from 'esbuild';
import { existsSync, readFileSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { parseDescribe, versionLine } from './cli/util.mjs';
import { narrationProps } from './tools/narration-props.mjs';
import { browserRoutesSource, editRouteProps } from './tools/edit-routes-browser.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const playerPath = resolve(here, 'src/terminal/player.mjs');
const hasTerminal = existsSync(playerPath);

// The runtime's own version (src/index.js) rides the banner: minification
// renames the exported const, so the banner is the one place a tool can read
// an inlined bundle's version (deckRuntimeVersion in cli/init.mjs, upgrade).
const runtimeVersion = /^export const version = '([^']+)';$/m
  .exec(readFileSync(resolve(here, 'src/index.js'), 'utf8'))?.[1];
if (!runtimeVersion) throw new Error('src/index.js: exported version const not found');

// …and it has to be the version this package ships, checked here rather than
// hoped for. The two drifted silently once (src/index.js sat at 0.1.0 while
// package.json reached 0.3.0), and nothing noticed until the ingredients label
// started printing the banner to whoever opens someone else's deck — by which
// point every bundled deck had been claiming a version that was two releases
// stale. A stamped version nobody verifies is worse than no version at all: it
// is read as a fact. release.yml already refuses a tag that disagrees with
// package.json for the same reason; this is that check, one layer in.
const pkgVersion = JSON.parse(readFileSync(resolve(here, 'package.json'), 'utf8')).version;
if (runtimeVersion !== pkgVersion) {
  throw new Error(`version drift: src/index.js says ${runtimeVersion}, package.json says ${pkgVersion}\n`
    + `  The banner every deck carries is stamped from src/index.js, so these must agree.\n`
    + `  Fix: set "export const version = '${pkgVersion}';" in src/index.js (a release bumps both).`);
}

// Shipped theme names, baked into the bundle so the theme picker can list
// them without any config (directories aren't listable at runtime on file://).
const shippedThemes = readdirSync(resolve(here, 'themes'))
  .filter((f) => f.endsWith('.css'))
  .map((f) => f.replace(/\.css$/, ''))
  .sort();

// Theme packs (themes/packs.json), baked in with the same rationale. Build
// guardrail: every shipped theme belongs to exactly one pack, and every pack
// entry has a theme file.
const packs = JSON.parse(readFileSync(resolve(here, 'themes/packs.json'), 'utf8'));
{
  const seen = new Map();
  for (const [pack, names] of Object.entries(packs.packs)) {
    for (const n of names) {
      if (seen.has(n)) throw new Error(`packs.json: ${n} is in both ${seen.get(n)} and ${pack}`);
      seen.set(n, pack);
    }
  }
  for (const n of shippedThemes) {
    if (!seen.has(n)) throw new Error(`packs.json: shipped theme ${n} is not in any pack`);
  }
  for (const n of seen.keys()) {
    if (!shippedThemes.includes(n)) throw new Error(`packs.json: ${n} has no theme file`);
  }
}

// Temml resolves to upstream's terser-minified build, not dist/temml.mjs:
// esbuild's minifier leaves the .mjs ~27% larger (212 KB vs 167 KB) than the
// build Temml ships, and the whole point of Temml over KaTeX is the footprint.
// The min build is an IIFE (`var temml = …`), so a default export is appended.
const temmlDist = dirname(createRequire(import.meta.url).resolve('temml'));
const temmlPrebuilt = {
  name: 'temml-prebuilt',
  setup(b) {
    b.onResolve({ filter: /^temml$/ }, () => ({ path: 'temml.min.js', namespace: 'temml-min' }));
    b.onLoad({ filter: /.*/, namespace: 'temml-min' }, () => ({
      contents: readFileSync(resolve(temmlDist, 'temml.min.js'), 'utf8') + '\nexport default temml;',
      loader: 'js',
    }));
  },
};

// The edit route table without its body schemas, which only the server reads:
// see tools/edit-routes-browser.mjs.
const browserRoutes = {
  name: 'browser-routes',
  setup(b) {
    b.onLoad({ filter: /[\\/]shared[\\/]edit-routes\.mjs$/ }, (args) => ({
      contents: browserRoutesSource(readFileSync(args.path, 'utf8'), here),
      loader: 'js',
    }));
  },
};

const virtualTerminal = {
  name: 'virtual-terminal',
  setup(b) {
    b.onResolve({ filter: /^virtual:terminal$/ }, () =>
      hasTerminal
        ? { path: playerPath }
        : { path: 'virtual:terminal', namespace: 'vt-stub' });
    b.onLoad({ filter: /.*/, namespace: 'vt-stub' }, () => ({
      contents: 'export const registerTerminals = null;',
      loader: 'js',
    }));
  },
};

// A warning is a build failure here. The one that prompted this rule —
// "Import 'default' will always be undefined", esbuild pointing straight at a
// fallback in src/index.js that could never fire — printed on every build for
// as long as it existed and was read by nobody, because a build that says
// something and then succeeds anyway has said nothing.
// The build's provenance, baked in because a packed tarball ships no .git:
// three sandbox repacks in one afternoon all called themselves "0.6.0", and
// which build a bug lived in was anybody's guess. `git describe` against the
// release tags; a build outside a clone, or before any tag exists, writes
// nothing and the banner shows the plain version — absence is the honest
// answer there, not a made-up zero.
let buildInfo = null;
try {
  const desc = execFileSync('git', ['describe', '--tags', '--match', 'v*', '--long', '--dirty=.dirty'],
    { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  buildInfo = parseDescribe(desc);
} catch { /* not a clone — the plain version is the whole truth */ }
// …and the same stamp the CLI banner prints (`0.9.0+107.g6dad7a3`, plain on a
// release build), for the runtime's settings panel. Computed BEFORE the bundle
// is built so it can be baked in, and through the CLI's own versionLine so the
// panel and `decklight --version` can never spell one build two ways.
const versionStamp = versionLine(runtimeVersion, buildInfo).replace(/^decklight /, '');

// The narration's parts share one context object each (#1149). esbuild keeps
// property names whole, so their names are listed for it to shorten: see
// tools/narration-props.mjs for which names qualify and why that is safe. The
// edit route table's keys are shortened too (tools/edit-routes-browser.mjs).
const mangled = [...narrationProps(here), ...editRouteProps(here)];
const browserBuild = {
  bundle: true,
  minify: true,
  ...(mangled.length && { mangleProps: new RegExp(`^(?:${mangled.join('|')})$`) }),
  sourcemap: true,
  format: 'iife',
  banner: { js: `/*! Decklight v${runtimeVersion} — Copyright 2026 Gilles Philippart — SPDX-License-Identifier: Apache-2.0 · ${versionStamp} */` },
  plugins: [virtualTerminal, temmlPrebuilt, browserRoutes],
  define: {
    __DECKLIGHT_THEMES__: JSON.stringify(shippedThemes),
    __DECKLIGHT_PACKS__: JSON.stringify(packs),
    // The same string `decklight --version` prints — the version, plus the
    // build's `+N.gSHA` when it is not a release — for the settings panel
    // (PRESENTING). Baked rather than imported: src/index.js imports the
    // engine, so the engine cannot import it back without a cycle.
    __DECKLIGHT_VERSION__: JSON.stringify(versionStamp),
  },
  logLevel: 'info',
};
const presenter = resolve(here, 'dist/decklight.js');
const editor = resolve(here, 'dist/decklight-edit.js');
const results = await Promise.all([
  build({ ...browserBuild, entryPoints: [resolve(here, 'src/index.js')], globalName: 'Decklight', outfile: presenter }),
  build({
    ...browserBuild,
    entryPoints: [resolve(here, 'src/core/editor-entry.js')],
    outfile: editor,
    banner: { js: browserBuild.banner.js.replace('/*! Decklight v', '/*! Decklight editor v') },
  }),
]);
const buildStamp = (file) => / · ([^\s]+) \*\//.exec(readFileSync(file, 'utf8').split('\n', 1)[0])?.[1];
if (buildStamp(presenter) !== versionStamp || buildStamp(editor) !== versionStamp) {
  throw new Error('the presenter and the editor must carry the same build stamp');
}
const warnings = results.flatMap((result) => result.warnings);
if (warnings.length) {
  console.error(`\nbuild: ${warnings.length} warning(s) above — esbuild found something real, or the`
    + ' rule needs an exception it does not have yet. Either way this is not a green build.');
  process.exit(1);
}

// Check what esbuild actually emitted, including transitive dependencies.
const editorOnly = new Set([
  'add-content', 'authoring', 'block-resize', 'build-edit', 'builds-panel',
  'canvas', 'chartgrid', 'clipboard', 'colorpicker', 'concepts', 'concept-tools',
  'conversation-menu', 'deck-settings', 'design-systems', 'editbar', 'editmode',
  'editmode-agent', 'editmode-commit', 'editmode-content', 'editmode-element', 'editmode-fixes',
  'editmode-handover', 'editmode-history', 'editmode-lock', 'editmode-notes', 'editmode-publish',
  'editmode-reload', 'editmode-rewrite', 'editmode-slideops', 'editmode-wizard',
  'editor-entry', 'editor-tools', 'element-move', 'find-replace', 'fixreview',
  'inspector', 'install-editor', 'layout-picker', 'list-edit', 'list-session', 'marketplaces',
  'open-in-editor', 'options-tab', 'pictures', 'several', 'shapes',
  'slide-settings', 'style-clip', 'turn-into', 'writing',
]);
const presenterSources = JSON.parse(readFileSync(presenter + '.map', 'utf8')).sources;
const leaked = presenterSources.map((file) => /\/src\/core\/([^/]+)\.js$/.exec(file)?.[1])
  .filter((name) => editorOnly.has(name));
if (leaked.length) throw new Error('editor modules in presenter: ' + leaked.join(', '));

// …and a ceiling on what every viewer downloads. The deny-list above catches a
// module by name; this catches the editor growing back into the presenter
// through a dependency nobody listed. The split landed it at about 920 KB
// (Temml and narration are about 174 KB each and stay: math and the voice work
// offline). Raising this is allowed, but it is a decision a PR states, not
// something a build drifts into.
// Raised from 950 KB for a narration in several voices (#1375, DIALOGUE): who
// is on screen per beat, the listening pose and recording your part of a
// dialogue are narration, which stays here for the same reason as the rest of it.
// Raised from 960 KB with 31 bytes left under it: the panel names an AI voice's
// clips that are worth a listen (#1005), under 1 KB, in the same narration code.
// Raised from 965 KB for redoing one line of a dialogue from its row, by the
// voice that says it (#1391): under 4 KB, in the Narration panel and its recorder.
// Raised from 970 KB for a deck with voices playing on ⎵ (#1397): which saved
// file says each line, read off the manifests with no edit server, the hold at
// a line nobody has recorded and the one list of who speaks. About 9 KB, all
// of it what a viewer of a static copy needs to hear the deck.
// Raised from 980 KB for two presenters on screen at once (#1399): the one who
// listens, where the two stand, and the choice in the Narration panel. A viewer
// sees both, so it ships with the rest of the narration. About 14 KB, with 860
// bytes left before it.
// Raised from 996 KB for a design system's drawing rules (#1403): each slide
// measured against the weights, corners, borders and shadows its design system
// states. `decklight check` reads the result off the presenter's own print
// view, and Check deck… lists it with no edit server, so the measuring cannot
// live in the editor. About 11 KB, and it runs only on a deck whose design
// system states rules.
// A voice can alternate between its recording and AI on each line (#1407).
// Static decks need the same manifest reader, turn clips and resting frames
// as the editor. The recorder and line status also live in the presenter.
const PRESENTER_MAX_BYTES = 1_011_000;
const presenterBytes = statSync(presenter).size;
if (presenterBytes > PRESENTER_MAX_BYTES) {
  throw new Error(`dist/decklight.js is ${presenterBytes} bytes, over its ${PRESENTER_MAX_BYTES}-byte ceiling:`
    + ' every viewer downloads it. Read its source map for what grew, move write-mode code to the editor,'
    + ' or raise PRESENTER_MAX_BYTES in build.mjs and say why in the pull request.');
}

// dist CSS = core structure + the terminal player's stylesheet (chrome,
// ANSI-16 classes, screen sizing) — the player is bundled into decklight.js,
// so its CSS must ship in decklight.css too — + Temml's stylesheet (math is
// core per SPEC CODE_AND_MATH/NON_GOALS). Temml's optional woff2 @font-face is stripped: the
// deck budget is zero webfonts, and MathML Core renders on system math fonts;
// its body-level equation counter is scoped to the deck root.
{
  const core = readFileSync(resolve(here, 'src/decklight.css'), 'utf8');
  const termCss = hasTerminal
    ? '\n\n' + readFileSync(resolve(here, 'src/terminal/terminal.css'), 'utf8') : '';
  const mathCss = '\n\n' + readFileSync(resolve(temmlDist, 'Temml-Local.css'), 'utf8')
    .replace(/^\/\*[\s\S]*?\*\/\s*/, '')
    .replace(/@font-face\s*\{[^}]*\}\s*/, '')
    .replace(/^body \{/m, '.decklight {');
  writeFileSync(resolve(here, 'dist/decklight.css'), core + termCss + mathCss);
}

if (buildInfo) writeFileSync(resolve(here, 'dist/build-info.json'), JSON.stringify(buildInfo) + '\n');

const kb = (f) => (statSync(resolve(here, f)).size / 1024).toFixed(1) + ' KB';
console.log(`decklight.js ${kb('dist/decklight.js')} · decklight.css ${kb('dist/decklight.css')}` +
  ` · decklight-edit.js ${kb('dist/decklight-edit.js')}` +
  (hasTerminal ? ' · terminal: bundled' : ' · terminal: stub (src/terminal/player.mjs absent)'));
