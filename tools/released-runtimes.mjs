#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The runtime every published decklight inlines, by hash: cli/released-runtimes.json.
//
//   node tools/released-runtimes.mjs           fetch what is missing, write the file
//   node tools/released-runtimes.mjs --check   exit 1 when a published version is missing
//
// The ingredients label (cli/audit.mjs, NO_TRUST#AUDIT) calls an inlined block
// the engine only when its bytes are a build decklight knows: this install's
// own, or one of these. A release adds its own entry once it is on npm, so the
// next version still opens a deck the last one bundled without a question.
//
// Each hash is of the published tarball's dist/decklight.js, put through the
// same `inlineRuntime` every command that embeds the runtime uses, trimmed:
// exactly what auditDeck computes for the block. Read from npm, never from a
// local build, because the tarball is what a deck was bundled from.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inlineRuntime, PKG } from '../cli/pkg.mjs';
import { semverCompare } from '../shared/semver.mjs';
import { isMain } from './args.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const RELEASED_FILE = path.join(ROOT, 'cli', 'released-runtimes.json');

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** The hash auditDeck computes for a block holding this dist/decklight.js inlined. */
export const runtimeHash = (distJs) => sha256(inlineRuntime(distJs).trim());

function published() {
  const out = execFileSync('npm', ['view', PKG.name, 'versions', '--json'], { encoding: 'utf8' });
  const list = JSON.parse(out);
  return (Array.isArray(list) ? list : [list]).filter((v) => !/-/.test(v)).sort(semverCompare);
}

function hashOf(version, dir) {
  execFileSync('npm', ['pack', `${PKG.name}@${version}`, '--silent', '--pack-destination', dir], { stdio: ['ignore', 'ignore', 'inherit'] });
  const tgz = path.join(dir, `${PKG.name}-${version}.tgz`);
  const js = execFileSync('tar', ['-xzOf', tgz, 'package/dist/decklight.js'], { encoding: 'utf8', maxBuffer: 64 << 20 });
  return runtimeHash(js);
}

function main(argv) {
  const known = existsSync(RELEASED_FILE) ? JSON.parse(readFileSync(RELEASED_FILE, 'utf8')) : {};
  const missing = published().filter((v) => !known[v]);
  if (argv.includes('--check')) {
    if (missing.length) { console.error(`released-runtimes.json is missing ${missing.join(', ')}: run node tools/released-runtimes.mjs`); return 1; }
    console.log('released-runtimes.json covers every published version');
    return 0;
  }
  if (!missing.length) { console.log('released-runtimes.json is current'); return 0; }
  const dir = mkdtempSync(path.join(tmpdir(), 'decklight-released-'));
  try {
    for (const v of missing) { known[v] = hashOf(v, dir); console.log(`  ${v}  ${known[v].slice(0, 12)}`); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
  const sorted = Object.fromEntries(Object.keys(known).sort(semverCompare).map((v) => [v, known[v]]));
  writeFileSync(RELEASED_FILE, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(`wrote ${path.relative(process.cwd(), RELEASED_FILE)}`);
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));
