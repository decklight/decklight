// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The property names the minifier may shorten: the narration's context objects.
//
// createNarration is cut into parts (src/core/narration-*.js, #1149), each a
// factory taking one context object and returning one handle. A closure
// variable minifies to a letter or two; a property name does not, so every
// `nx.narrSet`, every getter on the context and every name destructured from
// it is paid for in full: about 17 KB of the presenter, for wiring nobody
// outside the narration ever sees. esbuild can rename properties too
// (`mangleProps`), consistently across the bundle, if it is told exactly which
// ones. This says which: the fields each part lists in its `@typedef …Context`
// and the names its handle returns, minus any name that
//   - is used as a property anywhere outside the narration's own files (the
//     engine, the editor, the shared code, the tests and their fixtures, the
//     CLI, the demos, the docs): it may cross into code that reads it by that
//     name;
//   - is a property of the DOM or of JavaScript itself (lib.dom.d.ts and the
//     ES libs, read from TypeScript's own declarations): renaming `hidden`
//     would rename the element's `hidden` too;
//   - is written as a string anywhere in the narration (`'narrSet'`): a
//     dynamic lookup by that name would miss.
// What is left is private to the narration's wiring by construction.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';

const NARRATION = /^src\/core\/narration(-[a-z-]+)?\.js$/;

function walk(dir, out = []) {
  let names = [];
  try { names = readdirSync(dir); } catch { return out; }
  for (const n of names) {
    if (n === 'node_modules' || n.startsWith('.')) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(m?js|html|json|md)$/.test(n)) out.push(p);
  }
  return out;
}

/** The names a part's context typedef lists and its handle returns. */
export function partNames(src) {
  const names = new Set();
  for (const m of src.matchAll(/@typedef \{object\} \w+Context\n((?: \* @property .*\n)+)/g)) {
    for (const p of m[1].matchAll(/@property \{[^}]*\} ([\w$]+)/g)) names.add(p[1]);
  }
  const ret = /\n {2}return \{\n([\s\S]*?)\n {2}\};\n\}\s*$/.exec(src);
  if (ret) {
    for (const line of ret[1].split('\n')) {
      const m = /^\s*(?:get |set )?([\w$]+)/.exec(line);
      if (m) names.add(m[1]);
    }
  }
  return names;
}

/** Every property name the DOM and the ES libraries declare. */
export function libNames(repo) {
  const require = createRequire(join(repo, 'package.json'));
  const lib = dirname(require.resolve('typescript/lib/lib.dom.d.ts'));
  const names = new Set();
  for (const f of readdirSync(lib).filter((f) => /^lib\.(dom|es\d+|es5|webworker|scripthost).*\.d\.ts$/.test(f))) {
    for (const m of readFileSync(join(lib, f), 'utf8').matchAll(/^\s*(?:readonly\s+)?([\w$]+)\??\s*[:(<]/gm)) names.add(m[1]);
  }
  return names;
}

/**
 * The narration context names safe to mangle, sorted.
 * @param {string} repo the repository root
 */
export function narrationProps(repo) {
  const files = walk(repo).map((p) => [relative(repo, p).replaceAll('\\', '/'), p])
    // dist/ and a demo's published/ copy are built bundles: their names are an
    // old minifier's output, not code that reads a property.
    .filter(([r]) => !r.startsWith('dist/') && !r.startsWith('site/') && !r.startsWith('coverage/')
      && !/^demo\/[^/]+\/published\//.test(r));
  const own = files.filter(([r]) => NARRATION.test(r));
  const wanted = new Set();
  for (const [r, p] of own) if (r !== 'src/core/narration.js') for (const n of partNames(readFileSync(p, 'utf8'))) wanted.add(n);
  // A comment line in a script is prose, not code: `nx.narrSet` written in one
  // reads nothing. (Markdown is kept whole: SPEC is where an API's field names
  // are written down.) This file names a few of them too.
  const code = ([r, p]) => {
    const text = readFileSync(p, 'utf8');
    return /\.m?js$/.test(r) ? text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n') : text;
  };
  const ownText = own.map(code).join('\n');
  const elsewhere = files.filter(([r]) => !NARRATION.test(r) && r !== 'tools/narration-props.mjs').map(code).join('\n');
  // Every name another file could use as a property: `.name`, `name:` (a key,
  // or a ternary's branch: kept whole either way), a shorthand `{ name }`, a
  // string `'name'`. A local variable that merely shares the name is not one.
  const props = new Set();
  for (const re of [/\.\s*([\w$]+)/g, /([\w$]+)\s*:/g, /[{,]\s*([\w$]+)\s*(?=[,}])/g, /['"`]([\w$]+)['"`]/g]) {
    for (const m of elsewhere.matchAll(re)) props.add(m[1]);
  }
  const lib = libNames(repo);
  return [...wanted].filter((n) => !props.has(n) && !lib.has(n)
    && !new RegExp(`['"\`]${n.replace(/\$/g, '\\$')}['"\`]`).test(ownText)).sort();
}
