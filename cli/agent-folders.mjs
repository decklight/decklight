// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Trust for a folder an agent runs in (SPEC PRESENTING_EDITING, agents).
//
// A coding agent started in a folder reads that folder's own configuration:
// instruction files such as AGENTS.md and CLAUDE.md, and each CLI's settings
// folder, hooks and tool servers included. In a folder `decklight <git url>`
// cloned, those are somebody else's, and a headless run shows none of the
// trust dialog an interactive session would. So the first agent run in a
// clone, or in any folder that carries such files, asks the user once; the
// yes is remembered against the folder AND the bytes of those files, the way
// deck trust is remembered against a deck's script (cli/trust.mjs). A
// folder whose agent configuration changed asks again. A folder of your own
// with none of it never asks.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { configHome } from './marketplace.mjs';

/** Files at a folder's top that an agent CLI reads as its instructions or settings. */
export const AGENT_CONFIG_FILES = [
  'AGENTS.md', 'CLAUDE.md', 'CLAUDE.local.md', 'GEMINI.md', 'QWEN.md', '.goosehints', '.cursorrules',
  '.mcp.json', 'opencode.json', 'opencode.jsonc', '.aider.conf.yml', '.aiderignore',
  '.github/copilot-instructions.md',
];
/** Folders an agent CLI reads its project settings, hooks and tool servers from. */
export const AGENT_CONFIG_DIRS = [
  '.claude', '.codex', '.gemini', '.qwen', '.cursor', '.opencode', '.goose', '.bob', '.github/instructions', '.github/hooks',
];
// Skills are left out: decklight installs its own there, on the user's word,
// and a skill is read only when its task comes up.
const SKIP = new Set(['skills', 'node_modules', '.git']);
const MAX_FILES = 400;

function walk(dir, out) {
  let names;
  try { names = readdirSync(dir).sort(); } catch { return; }
  for (const n of names) {
    if (out.length >= MAX_FILES) return;
    if (SKIP.has(n)) continue;
    const p = join(dir, n);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) walk(p, out);
    else if (st.isFile()) out.push(p);
  }
}

/** The agent configuration files in `dirs` (deduplicated), as absolute paths in a stable order. */
export function agentConfigFiles(dirs) {
  const out = [];
  for (const d of [...new Set(dirs.map((x) => resolve(x)))]) {
    for (const f of AGENT_CONFIG_FILES) {
      const p = join(d, f);
      try { if (statSync(p).isFile()) out.push(p); } catch { /* not there */ }
    }
    for (const sub of AGENT_CONFIG_DIRS) walk(join(d, sub), out);
  }
  return [...new Set(out)];
}

/** What the yes is about: the files' paths (relative to `root`) and bytes, hashed. */
export function configHash(root, files) {
  const h = createHash('sha256');
  for (const f of files) {
    h.update(relative(root, f).split(sep).join('/')).update('\0');
    try { h.update(readFileSync(f)); } catch { /* gone between the list and the read */ }
    h.update('\n\0\n');
  }
  return h.digest('hex');
}

export const foldersFile = (home = configHome()) => join(home, 'agent-folders.json');

function readStore(home) {
  try {
    const s = JSON.parse(readFileSync(foldersFile(home), 'utf8'));
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch { return {}; }
}

const key = (dir) => { try { return realpathSync(dir); } catch { return resolve(dir); } };

/**
 * Where an agent run in `root` stands: `{ ask, cloned, files, hash }`. `ask`
 * is whether the user has to be asked first: the folder was cloned, or it
 * carries agent configuration, and the answer remembered for it (if any) was
 * about other bytes. `files` are relative to `root`, for the question.
 */
export function folderState(root, { cloned = false, also = [], home = configHome() } = {}) {
  const files = agentConfigFiles([root, ...also]);
  const hash = configHash(root, files);
  const remembered = readStore(home)[key(root)]?.hash === hash;
  return {
    ask: (cloned || files.length > 0) && !remembered,
    cloned,
    files: files.map((f) => relative(root, f).split(sep).join('/')),
    hash,
  };
}

/** Remember the yes for `root`, against its agent configuration as it is now. */
export function trustFolder(root, { also = [], home = configHome() } = {}) {
  const store = readStore(home);
  store[key(root)] = { hash: configHash(root, agentConfigFiles([root, ...also])), at: new Date().toISOString() };
  if (!existsSync(home)) mkdirSync(home, { recursive: true });
  writeFileSync(foldersFile(home), JSON.stringify(store, null, 2) + '\n');
}

/** Take it back. */
export function forgetFolder(root, home = configHome()) {
  const store = readStore(home);
  if (!(key(root) in store)) return false;
  delete store[key(root)];
  writeFileSync(foldersFile(home), JSON.stringify(store, null, 2) + '\n');
  return true;
}
