// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * What a bundle may read (SPEC PRESENTING_OUTPUT): the files inside the deck's
 * own folder, and nothing else unless the person running the command named a
 * further folder. A bundle is the thing that gets sent and published, so every
 * file it inlines is a file handed to whoever opens it. A reference in the deck
 * is the deck's say, not the user's: it never widens what is carried.
 *
 * ONE HELPER, EVERY READ SITE. Stylesheets, scripts, casts, images, background
 * images and posters, a theme folder, merged modules, narration sidecars,
 * manifests and audio all go through `insideDeck` before a byte is read.
 *
 * What passes:
 *   - a file whose real path (symlinks followed) is under the deck's folder,
 *     or under a folder named on the command line (`--allow-outside`, or a
 *     deck given as an input of its own when several are merged);
 *   - the runtime and themes, which a deck that LINKS the runtime reads by
 *     design (#517): this install's `dist/` and `themes/`, a
 *     `node_modules/decklight/{dist,themes}` the deck names directly, and a
 *     project's own `decklight.js`, `decklight.css` or `themes/<name>.css`
 *     above the deck (a file by exactly that name, and nothing else there);
 * and in every case no path segment, as written or as resolved, that starts
 * with a dot: a hidden file or folder is never deck material.
 */

import fs from 'node:fs';
import path from 'node:path';

import { PKG_ROOT, THEMES_DIR } from './pkg.mjs';

const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };

/** `child` is `root` or below it. Both absolute and already real. */
const under = (root, child) => {
  const rel = path.relative(root, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

/** The first segment of `rel` that is hidden (`.env`, `.ssh`), ignoring `.` and `..`. */
export function hiddenSegment(rel) {
  return String(rel).split(/[\\/]+/).find((s) => s.startsWith('.') && s !== '.' && s !== '..') ?? null;
}

/** The runtime or a theme by name, as a linked deck references them: `decklight.js`, `themes/aurora.css`. */
const RUNTIME_SHAPED = /(?:^|[\\/])(?:decklight\.(?:js|css)|themes[\\/][\w-]+\.css)$/;

/** A decklight package's runtime or theme folder, wherever it is installed. */
const PACKAGE_ASSET = /[\\/]node_modules[\\/]decklight[\\/](?:dist|themes)[\\/][^\\/]+$/;

/**
 * The containment check for one bundle. `deckDir` is the deck's folder;
 * `roots` further folders the command line named. Returns
 * `insideDeck(rel, base = deckDir)`, which resolves `rel` against `base` and
 * answers `{ ok: true, abs }` for a file it may read (or one that is not on
 * disk at all: there is nothing to read, and the caller says it is missing), or
 * `{ ok: false, abs, why }` with the reason in words.
 */
export function containment(deckDir, { roots = [] } = {}) {
  const allowed = [...new Set([deckDir, ...roots].map((r) => real(path.resolve(r))).filter(Boolean))];
  const shipped = [path.join(PKG_ROOT, 'dist'), THEMES_DIR].map(real).filter(Boolean);
  // the folder one above the deck's: where a project keeps its own runtime copy
  const projectTop = real(path.dirname(path.resolve(deckDir)));
  return function insideDeck(rel, base = deckDir) {
    const abs = path.resolve(base, String(rel));
    const r = real(abs);
    // The package's own runtime and themes first: a linked deck names them by
    // design (#517), wherever the install happens to sit on this disk.
    if (r !== null) {
      const pkg = shipped.find((root) => under(root, r));
      if (pkg && !hiddenSegment(path.relative(pkg, r))) return { ok: true, abs };
      // an installed decklight the deck names directly, pnpm's .pnpm store included
      if (PACKAGE_ASSET.test(r) && !hiddenSegment(r.split(/[\\/]node_modules[\\/]/).pop())) return { ok: true, abs };
      // a project's own copy of the runtime or a theme at its top, the deck one
      // folder down (`../dist/decklight.js`, `../themes/aurora.css`): what the
      // servers answer for those names too, and nothing but a file so named,
      // written as a relative path and sitting under the folder that holds
      // the deck's own: not a file of that name anywhere on the disk
      if (RUNTIME_SHAPED.test(r) && !path.isAbsolute(String(rel)) && !hiddenSegment(rel)
        && projectTop && under(projectTop, r)) return { ok: true, abs };
    }
    const hidden = hiddenSegment(rel);
    if (hidden) return { ok: false, abs, why: `it names a hidden file or folder (${hidden}), which a bundle never carries` };
    if (r === null) return { ok: true, abs, missing: true };
    const root = allowed.find((a) => under(a, r));
    if (!root) return { ok: false, abs, why: 'it is outside the deck\'s folder' };
    const deep = hiddenSegment(path.relative(root, r));
    if (deep) return { ok: false, abs, why: `it leads to a hidden file or folder (${deep}), which a bundle never carries` };
    return { ok: true, abs };
  };
}

/**
 * Where in the deck `ref` is written, for a message: ` on slide N`, ` in the
 * deck's head`, or nothing when the text is not found (a reference the bundle
 * added itself). `html` is the deck as authored.
 */
export function placeOf(html, ref) {
  const src = String(html ?? '');
  const i = [`"${ref}"`, `'${ref}'`].map((q) => src.indexOf(q)).filter((n) => n !== -1).sort((a, b) => a - b)[0];
  if (i === undefined) return '';
  const masked = src.replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length));
  const open = masked.search(/<div\b[^>]*class=["'][^"']*\bdecklight\b/i);
  if (open === -1 || i < open) return ' in the deck\'s head';
  const n = (masked.slice(open, i).match(/<section\b/gi) ?? []).length;
  return n ? ` on slide ${n}` : '';
}

/**
 * A reference the author can see leaves the deck's folder without touching
 * the disk, for `decklight check`: absolute, or climbing above the folder, and
 * not one of the package's own runtime or theme files that a linked deck names
 * on purpose. `null` when it stays inside; else the reason.
 */
export function leavesFolder(rel) {
  const p = String(rel).split('\\').join('/');
  const hidden = hiddenSegment(p);
  if (hidden) return `it names a hidden file or folder (${hidden})`;
  const norm = path.posix.normalize(p);
  if (!(p.startsWith('/') || /^[a-z]:\//i.test(p) || norm === '..' || norm.startsWith('../'))) return null;
  // the runtime and themes a deck links (#517) are answered by the installed package
  if (/(?:^|\/)decklight\.(?:js|css)$/.test(norm) || /(?:^|\/)themes\/[\w-]+\.css$/.test(norm)) return null;
  return 'it is outside the deck\'s folder';
}
