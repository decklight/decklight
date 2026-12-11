// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `decklight bundle`: the deck it starts from. The reader every later step
// reads files through, the playlist and the merge of several decks into one,
// the chapter `--module` cuts out, and the build-time transforms.

import fs from 'node:fs';
import path from 'node:path';
import { makeFail } from './util.mjs';
import { packageAsset } from './pkg.mjs';
import { containment, placeOf } from './bundle-contain.mjs';
import { escapeHtml } from '../shared/escape.mjs';
import { deckSections } from '../tools/deck-html.mjs';
import { containerBounds, deckModules, pickModule, sliceModule, slug } from './bundle-module.mjs';

const fail = makeFail('bundle');

// Unescape a single-quoted JS string body ('·', '’', \' …).
function unescapeJs(raw) {
  try {
    return JSON.parse('"' + raw.replace(/\\'/g, "'").replace(/"/g, '\\"') + '"');
  } catch {
    return raw;
  }
}

/** Cut `const PLAYLIST = {…};` (brace-matched) and the `playlist: X` init
 *  property out of the deck being bundled — cross-file navigation has no meaning
 *  inside one file; in-file data-module markers replace it. */
export function stripPlaylist(html) {
  const declM = html.match(/const\s+PLAYLIST\s*=\s*/);
  if (declM) {
    let i = declM.index + declM[0].length, depth = 0, end = -1;
    for (; i < html.length; i++) {
      const c = html[i];
      if (c === '{') depth++;
      else if (c === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end !== -1) {
      if (html[end] === ';') end++;
      html = html.slice(0, declM.index) + html.slice(end);
    }
  }
  html = html.replace(/,\s*playlist\s*:\s*(?:[A-Za-z_$][\w$]*|\{[^{}]*\})/, '');
  html = html.replace(/playlist\s*:\s*(?:[A-Za-z_$][\w$]*|\{[^{}]*\})\s*,\s*/, '');
  return html;
}

/** Parse the playlist modules ({title, href} pairs) out of a deck's source. */
export function parsePlaylist(html) {
  const out = [];
  const re = /\{\s*title:\s*'((?:[^'\\]|\\.)*)'\s*,\s*href:\s*'((?:[^'\\]|\\.)*)'\s*\}/g;
  let m;
  while ((m = re.exec(html))) out.push({ title: unescapeJs(m[1]), href: unescapeJs(m[2]) });
  return out;
}

export function titleOf(html, fallback) {
  const m = html.match(/<title>([^<]*)<\/title>/i);
  return m ? m[1].replace(/\s*\([^)]*port\)\s*$/i, '').trim() : fallback;
}

// ------------------------------------------------------------------- merge

/**
 * Merge module decks into the first one: concatenated sections, per-module
 * data-module markers on each first section, cast <script type=json> blocks
 * carried along with per-module id prefixes, relative asset refs rebased
 * onto the first deck's directory.
 */
export function mergeDecks(jobs, baseDir, notices) {
  const base = fs.readFileSync(jobs[0].path, 'utf8');
  const baseBounds = containerBounds(base);
  if (!baseBounds) fail(`no .decklight container in ${jobs[0].path}`);

  const markSections = (inner, title) => {
    const first = deckSections(inner).slides[0];
    if (!first) return inner;
    const at = first.start + '<section'.length;
    return inner.slice(0, at) + ' data-module="' + escapeHtml(title) + '"' + inner.slice(at);
  };

  const castScriptRe = /<script\b[^>]*type=["']application\/json["'][^>]*id=["']([^"']+)["'][^>]*>[\s\S]*?<\/script>/gi;

  let mergedInner = markSections(
    base.slice(baseBounds.contentStart, baseBounds.contentEnd), jobs[0].title);
  const carried = [];
  const seenIds = new Set([...base.matchAll(castScriptRe)].map((m) => m[1]));

  for (let k = 1; k < jobs.length; k++) {
    const { path: modPath, title } = jobs[k];
    let mod = fs.readFileSync(modPath, 'utf8');
    const modDir = path.dirname(modPath);
    const prefix = `m${k + 1}-`;

    // Pull the module's embedded cast blocks out (they live outside the
    // container) and prefix their ids so merged ids stay unique.
    const blocks = [];
    mod = mod.replace(castScriptRe, (tag, id) => {
      blocks.push(tag.replace(`id="${id}"`, `id="${prefix}${id}"`)
                     .replace(`id='${id}'`, `id='${prefix}${id}'`));
      return '';
    });

    const bounds = containerBounds(mod);
    if (!bounds) fail(`no .decklight container in ${modPath}`);
    let inner = mod.slice(bounds.contentStart, bounds.contentEnd);

    // Rewire inline-cast refs to the prefixed ids.
    inner = inner.replace(/data-cast-inline=["']#([^"']+)["']/g,
      (t, id) => `data-cast-inline="#${prefix}${id}"`);

    // Rebase relative asset urls onto the first deck's directory.
    if (path.resolve(modDir) !== path.resolve(baseDir)) {
      const rebase = (rel) => path.relative(baseDir, path.resolve(modDir, rel)).split(path.sep).join('/');
      inner = inner.replace(
        /\b(data-cast|data-background-image|data-background-video|data-background-poster|src)=["'](?!#|data:|https?:|\/\/)([^"']+)["']/g,
        (t, attr, rel) => `${attr}="${rebase(rel)}"`);
    }

    for (const b of blocks) {
      const id = b.match(/id=["']([^"']+)["']/)[1];
      if (seenIds.has(id)) fail(`duplicate embedded cast id after merge: ${id}`);
      seenIds.add(id);
      carried.push(b);
    }
    mergedInner += '\n\n    <!-- ==================== module: ' + title.replace(/--/g, '—') + ' ==================== -->\n'
      + markSections(inner, title);
  }

  // Carried cast blocks must land BEFORE the runtime/init scripts: classic
  // scripts execute while the parser is mid-document, so anything inserted
  // after them is not yet in the DOM when the player looks its id up.
  // Right after the container's closing </div> matches the layout of decks
  // that author their casts inline (which is why single-deck bundles worked).
  const tail = base.slice(baseBounds.contentEnd); // begins with the container's </div>
  const closeLen = tail.match(/^<\/div>/i)[0].length;
  let html = base.slice(0, baseBounds.contentStart) + mergedInner
    + tail.slice(0, closeLen)
    + (carried.length ? '\n' + carried.join('\n') : '')
    + tail.slice(closeLen);
  html = stripPlaylist(html);
  notices.push(`merged ${jobs.length} modules: ${jobs.map((j) => j.title).join(' · ')}`);
  return html;
}
// ------------------------------------------------------------------- reading

/**
 * What the bundle may read (SPEC PRESENTING_OUTPUT, cli/bundle-contain.mjs):
 * the deck's folder, the folders named on the command line, the installed
 * runtime and themes. Every read goes through `inside`, and a reference it
 * refuses stops the bundle with the reference and its slide named, the way a
 * missing file does: a bundle is what gets sent, and a deck's say-so is not
 * enough to put a file in it.
 *
 * `authored` is the deck as written, for naming where a refused reference is;
 * `fromInstall` collects decklight.js / decklight.css read from the installed
 * package, said once in the summary rather than a note per file.
 */
export function bundleReader(deckDir, roots) {
  const insideDeck = containment(deckDir, { roots });
  const io = {
    deckDir,
    authored: '',
    fromInstall: new Set(),
    inside: (what, rel, base = deckDir) => {
      const v = insideDeck(rel, base);
      if (!v.ok) {
        fail(`${what} ${JSON.stringify(rel)}${placeOf(io.authored, rel)} is not bundled: ${v.why}.\n`
          + `  A bundle carries only files inside the deck's folder (${deckDir}).`
          + (/outside/.test(v.why) ? '\n  If it is a shared folder you mean to send, name it: --allow-outside <dir>' : ''));
      }
      return v.abs;
    },
    read: (rel, what) => {
      const p = io.inside(what, rel);
      if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
      // A deck that LINKS the runtime ships no decklight.js beside itself: the
      // servers answer it from the installed package, and so does this (#517) —
      // what a bundle carries is what the deck was playing with.
      const asset = packageAsset(rel);
      if (asset) { io.fromInstall.add(path.basename(rel)); return fs.readFileSync(asset.file, 'utf8'); }
      fail(`referenced file not found: ${rel} (${p})`);
    },
    imageDataUri: (rel, what) => {
      const p = io.inside(what, rel);
      if (!fs.existsSync(p)) return null;
      const ext = path.extname(p).slice(1).toLowerCase();
      const mime = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext] || 'application/octet-stream';
      return `data:${mime};base64,${fs.readFileSync(p).toString('base64')}`;
    },
  };
  return io;
}

// ---------------------------------------------------------------- the source

/**
 * The deck to bundle: one file, one chapter of it (`--module`), or several
 * merged (`--all`, or several inputs), and where the bundle is written.
 * @returns {{ html: string, jobs: { path: string, title: string }[] | null, chapter: object | null, outPath: string }}
 */
export function readSource(o, io, firstPath, notices) {
  const deckDir = path.dirname(firstPath);
  // Build the job list (merge mode when --all or several inputs).
  let jobs = null;
  if (o.all) {
    const src = fs.readFileSync(firstPath, 'utf8');
    io.authored = src;
    const modules = parsePlaylist(src);
    if (!modules.length) fail('--all: the deck has no parseable playlist ({ title, href } modules)');
    if (o.moduleWant != null) {
      // A playlist's module is a file of its own: bundling it is bundling that file.
      const k = /^\d+$/.test(o.moduleWant.trim()) ? Number(o.moduleWant) - 1
        : modules.findIndex((m) => m.title.toLowerCase() === o.moduleWant.trim().toLowerCase());
      fail(modules[k]
        ? `--module with --all: a playlist module is a file of its own — bundle it as one:\n  decklight bundle ${path.join(path.relative(process.cwd(), deckDir) || '.', modules[k].href)}`
        : '--module bundles one chapter of a single deck; --all merges a playlist — use one or the other');
    }
    jobs = modules.map((m) => {
      const p = io.inside('the playlist module', m.href);
      if (!fs.existsSync(p)) fail(`playlist module not found: ${m.href} (${p})`);
      return { path: p, title: m.title };
    });
  } else if (o.inputs.length > 1) {
    jobs = o.inputs.map((rel, i) => {
      const p = path.resolve(rel);
      if (!fs.existsSync(p)) fail(`deck not found: ${p}`);
      return { path: p, title: titleOf(fs.readFileSync(p, 'utf8'), `Module ${i + 1}`) };
    });
  }

  let html;
  // `--module`: the chapter being bundled; its narration is renumbered to it
  let chapter = null;
  let outPath = o.outPath;
  if (jobs) {
    html = mergeDecks(jobs, deckDir, notices);
    const t = o.mergedTitle ||
      (jobs[0].title || '').replace(/^\d+\s*[·.:-]\s*/, '') || 'Presentation';
    html = html.replace(/<title>[^<]*<\/title>/i, `<title>${escapeHtml(t)}</title>`);
    outPath = path.resolve(outPath ||
      path.join(deckDir, path.basename(firstPath, '.html') + '-course.html'));
  } else {
    html = fs.readFileSync(firstPath, 'utf8');
    let suffix = '-standalone';
    if (o.moduleWant != null) {
      const bounds = containerBounds(html);
      if (!bounds) fail(`no .decklight container in ${firstPath}`);
      const { modules, spans } = deckModules(html);
      try { chapter = pickModule(modules, o.moduleWant); } catch (e) { fail(e.message); }
      html = sliceModule(html, bounds, spans, chapter);
      html = html.replace(/<title>([^<]*)<\/title>/i, (t, was) =>
        `<title>${was.trim() ? `${was.trim()} · ` : ''}${escapeHtml(chapter.title)}</title>`);
      suffix = `-${slug(chapter.title)}`;
      notices.push(`module ${chapter.n} of ${modules.length}: ${chapter.title} — slides ${chapter.offset + 1}–${chapter.offset + chapter.count} of the deck, 1–${chapter.count} in the bundle`);
    }
    outPath = path.resolve(outPath ||
      path.join(deckDir, path.basename(firstPath, '.html') + suffix + '.html'));
  }
  return { html, jobs, chapter, outPath };
}

// --------------------------------------------------------------- transforms

/**
 * EXTENSIONS#LOADER. Run BEFORE every other step: a transform sees the deck's
 * own source, the way the author wrote it, not decklight's runtime/theme/images
 * already spliced in (SPEC EXTENSIONS_TRANSFORMS) — and that puts it ahead of
 * signing for free.
 */
export async function applyTransforms(html, names, notices) {
  if (!names.length) return html;
  const { runTransform, LoaderError } = await import('./loader.mjs');
  for (const name of names) {
    let result;
    try {
      result = await runTransform(name, html);
    } catch (e) {
      if (e instanceof LoaderError) fail(e.message);
      throw e;
    }
    html = result.html;
    notices.push(`transform ${name} applied`
      + (result.checked ? '' : ' (no cached catalog entry — apiVersion not checked)'));
  }
  return html;
}

/** A deck that names a playlist, bundled alone: its cross-file links are listed, since they cannot resolve inside one file. */
export function playlistNotice(sourceHtml) {
  if (!sourceHtml.match(/playlist\s*:/)) return null;
  const hrefs = [...sourceHtml.matchAll(/href:\s*['"]([^'"]+\.html)['"]/g)].map((m) => m[1]);
  return 'deck has a playlist — cross-file module links cannot resolve inside a single file:' +
    (hrefs.length ? '\n    ' + [...new Set(hrefs)].join('\n    ') : '');
}
