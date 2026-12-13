// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The edit route table as the browser bundles get it.
//
// shared/edit-routes.mjs declares each editor route once: its method, its
// path, and for the server, the body fields it checks and the mode it needs
// (`fields`, `when`, read by cli/edit-route-contract.mjs). The browser only
// ever reads a route's method and path, to send a request, yet it bundled the
// whole table: 12.6 KB of the presenter, more than half of it body schemas
// nothing in a page reads. So the browser builds load the table through
// `browserRoutesSource`, which drops every `route()` call's arguments after
// the path, and the minifier may shorten the table's keys (`editRouteProps`).
// The declaration stays in one place, and the server reads it whole.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { libNames } from './narration-props.mjs';

/**
 * shared/edit-routes.mjs with each `route(method, path, fields, when)` call
 * cut to `route(method, path)`: the parser finds the calls, so a comma or a
 * bracket inside a field list cannot cut one in the wrong place.
 * @param {string} src the module's source
 * @param {string} repo the repository root (where TypeScript is installed)
 */
export function browserRoutesSource(src, repo) {
  const ts = createRequire(join(repo, 'package.json'))('typescript');
  const sf = ts.createSourceFile('edit-routes.mjs', src, ts.ScriptTarget.Latest, true);
  const cuts = [];
  (function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'route'
      && node.arguments.length > 2) {
      cuts.push([node.arguments[1].end, node.arguments[node.arguments.length - 1].end]);
    }
    ts.forEachChild(node, visit);
  })(sf);
  let out = src;
  for (const [from, to] of cuts.sort((a, b) => b[0] - a[0])) out = out.slice(0, from) + out.slice(to);
  return out;
}

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.m?js$/.test(n)) out.push(p);
  }
  return out;
}

/**
 * The route table's keys the minifier may shorten, sorted: those the browser
 * code (src/, shared/) names only as `EDIT_ROUTES.key`, and the table only in
 * its own `key: route(` line. A key written any other way (destructured, as a
 * string, on some other object) is left whole, and so is one the DOM or the
 * ES libraries declare. EDIT_ROUTES itself never leaves its module as a whole
 * object and is not on the public API, so a shortened key is never looked up
 * by its long name. Each bundle carries its own copy of the table, so the two
 * bundles need not shorten a key the same way.
 * @param {string} repo the repository root
 */
export function editRouteProps(repo) {
  const table = readFileSync(join(repo, 'shared/edit-routes.mjs'), 'utf8');
  const keys = [...table.matchAll(/^ {2}([\w$]+): route\(/gm)].map((m) => m[1]);
  const code = [...walk(join(repo, 'src')), ...walk(join(repo, 'shared'))]
    .map((p) => [relative(repo, p).replaceAll('\\', '/'), readFileSync(p, 'utf8')])
    // a comment line is prose, not code
    .map(([r, text]) => [r, text.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')]);
  const lib = libNames(repo);
  return keys.filter((k) => {
    if (lib.has(k)) return false;
    const any = new RegExp(`(?<![\\w$])${k.replace(/\$/g, '\\$')}(?![\\w$])`, 'g');
    for (const [r, text] of code) {
      for (const m of text.matchAll(any)) {
        const before = text.slice(Math.max(0, m.index - 12), m.index);
        const after = text.slice(m.index + k.length, m.index + k.length + 8);
        const access = before.endsWith('EDIT_ROUTES.');
        const declared = r === 'shared/edit-routes.mjs' && after.startsWith(': route(');
        if (!access && !declared) return false;
      }
    }
    return true;
  }).sort();
}
