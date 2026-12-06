// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The AI-agent roster for `decklight <deck>` — which coding agents this machine
// can run, and how to hand one a single editing task without a TTY.
//
// Every entry is a one-shot, non-interactive invocation: the agent gets the
// instruction, edits the deck file in place, and exits. The dev server's file
// watcher then reloads every connected browser, and the pre-run snapshot goes
// on the same undo stack as the player's own edits — Z takes an agent's edit
// back exactly like a layout change.
//
// The roster is data: adding an agent is one entry (bin to probe + the args
// of its headless mode). Order is preference order — the first detected
// agent is the default when the player doesn't name one.

// The roster is EXTENSIBLE the same way (SPEC AGENT_UNITS): an agent unit is a
// reference — a JSON descriptor naming a binary you already installed and the
// argv of its headless mode — never code decklight downloads and runs. That is
// what keeps this list open without putting it in UNIT_PINNING's risk class:
// the three shapes below (`-p …`, `exec --sandbox workspace-write …`, `run -t …`) are a
// small, closed vocabulary, and a template expresses all of them.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path, { dirname, join } from 'node:path';
import { configHome } from './marketplace.mjs';
import { listUnits } from './units.mjs';

// Permission (SPEC PRESENTING_EDITING, agents): each entry's `args` is the
// NARROWEST headless mode its CLI documents that can still edit the deck,
// and `allows` says in plain words what that mode lets it do; the agent card
// shows it. `wide` is the CLI's approve-everything mode, used only for an
// agent the user has said, once and in the card, may run without asking
// (`setUnrestricted`). An entry whose `args` is null has no narrower mode
// that can write: it does not edit until that opt-in is given. `askWide`
// marks a CLI whose question run is just as unrestricted (its defaults ask
// nothing), so a question needs the same opt-in. `env` names the variables
// that are the CLI's own credentials and settings, the only ones beyond the
// common allowlist it is started with (`agentEnv`).
export const AGENTS = [
  {
    name: 'claude', label: 'Claude Code', bin: 'claude',
    // -p is print (headless) mode; acceptEdits lets it write the deck file
    // without an interactive approval it has no TTY to ask on. stream-json
    // (which requires --verbose) narrates the run as it happens: each tool
    // call is a line, so the deck's chip can say WHAT the agent is doing
    // instead of only how long it has been doing it.
    // --allowedTools: acceptEdits covers the file, not the shell, and the
    // skill asks the agent to render the deck (`npx decklight@latest pdf …`) to
    // check nothing overflows before it is done. Only decklight's own CLI
    // is allowed, in each form the skill and AGENTS.md name (a rule is a
    // prefix, so `npx decklight` does not cover `npx decklight@latest`,
    // #901); everything else still needs a permission it has no TTY to ask
    // for, which is the point.
    // --add-dir: claude reads only inside the project unless told, and a
    // migration's skill lives in a marketplace checkout under ~/.decklight
    // (#893): each folder a job must read is named, and nothing more.
    args: (prompt, deck, { dirs = [] } = {}) => ['-p', prompt, '--permission-mode', 'acceptEdits',
      '--allowedTools', 'Bash(npx decklight:*)', 'Bash(npx decklight@latest:*)', 'Bash(decklight:*)',
      ...dirs.flatMap((d) => ['--add-dir', d]),
      '--output-format', 'stream-json', '--verbose'],
    allows: 'edits files in this folder and runs only decklight commands',
    wide: null,
    stream: 'claude-json',
    // no --permission-mode: an ASK is read-only by construction, and a
    // commit-message call has no business being able to edit the deck.
    ask: (prompt) => ['-p', prompt],
    // How each CLI takes a model (#918): appended after the rest, which every
    // parser here accepts. `model: null` is a CLI with no flag for it, said
    // as such rather than a setting quietly dropped.
    model: (id) => ['--model', id],
    // what the card's model field offers; any other id can still be typed
    models: ['opus', 'sonnet', 'haiku'],
    // its own credentials; the cloud ones only when it is set to use that cloud
    env: ['ANTHROPIC_*', 'CLAUDE_*'],
    envWhen: { CLAUDE_CODE_USE_BEDROCK: ['AWS_*'], CLAUDE_CODE_USE_VERTEX: ['GOOGLE_*', 'GCLOUD_*', 'CLOUDSDK_*', 'CLOUD_ML_REGION', 'VERTEX_*'] },
  },
  {
    name: 'codex', label: 'Codex CLI', bin: 'codex',
    // exec is the non-interactive subcommand; the workspace-write sandbox
    // lets it write inside this folder and nowhere else. (--full-auto, which
    // it used to be started with, is the same sandbox under an older name.)
    args: (prompt) => ['exec', '--sandbox', 'workspace-write', prompt],
    allows: 'edits files in this folder; its commands run inside its sandbox',
    wide: null,
    ask: (prompt) => ['exec', '--sandbox', 'read-only', prompt],
    model: (id) => ['-m', id],
    env: ['OPENAI_*', 'CODEX_*'],
  },
  {
    name: 'bob', label: 'IBM Bob', bin: 'bob',
    // -p is Bob Shell's non-interactive prompt mode; --accept-license keeps
    // it from hanging on the license prompt when there is no TTY. It has no
    // documented narrower mode: what it does headless is its own default.
    args: null,
    allows: null,
    wide: (prompt) => ['-p', prompt, '--accept-license'],
    ask: (prompt) => ['-p', prompt, '--accept-license'],
    askWide: true,
    model: null,
    env: ['BOB_*', 'BOBSHELL_*'],
  },
  {
    name: 'gemini', label: 'Gemini CLI', bin: 'gemini',
    // auto_edit approves its edit tools and nothing else; headless, a tool
    // that would need approval (the shell) is denied.
    args: (prompt) => ['--approval-mode', 'auto_edit', '-p', prompt],
    allows: 'edits files in this folder; runs no commands',
    wide: (prompt) => ['--approval-mode', 'yolo', '-p', prompt],
    ask: (prompt) => ['-p', prompt],
    model: (id) => ['-m', id],
    env: ['GEMINI_*', 'GOOGLE_API_KEY', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_APPLICATION_CREDENTIALS'],
  },
  {
    name: 'copilot', label: 'GitHub Copilot CLI', bin: 'copilot',
    // -p denies whatever is not allowed: `write` alone edits, and no shell
    args: (prompt) => ['-p', prompt, '--allow-tool', 'write'],
    allows: 'edits files in this folder; runs no commands',
    wide: (prompt) => ['-p', prompt, '--allow-all-tools'],
    ask: (prompt) => ['-p', prompt],
    model: (id) => ['--model', id],
    env: ['COPILOT_*', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST'],
  },
  {
    name: 'opencode', label: 'OpenCode', bin: 'opencode',
    // `run` has no flag for its permissions, and its default allows every
    // tool: no narrower mode to start it in.
    args: null,
    allows: null,
    wide: (prompt) => ['run', prompt],
    ask: (prompt) => ['run', prompt],
    askWide: true,
    // provider/model, e.g. anthropic/claude-sonnet-4
    model: (id) => ['-m', id],
    env: ['OPENCODE_*', 'ANTHROPIC_*', 'OPENAI_*', 'OPENROUTER_*', 'GEMINI_*', 'GROQ_*', 'MISTRAL_*', 'DEEPSEEK_*', 'XAI_*'],
  },
  {
    name: 'goose', label: 'Goose', bin: 'goose',
    // `goose run` takes no permission flag and its default mode is fully
    // autonomous: no narrower mode that can still edit.
    args: null,
    allows: null,
    wide: (prompt) => ['run', '-t', prompt],
    ask: (prompt) => ['run', '-t', prompt],
    askWide: true,
    // goose reads its model from its own config (GOOSE_MODEL), not argv
    model: null,
    env: ['GOOSE_*', 'ANTHROPIC_*', 'OPENAI_*', 'OPENROUTER_*', 'GEMINI_*', 'GOOGLE_API_KEY', 'GROQ_*', 'OLLAMA_*', 'DATABRICKS_*'],
  },
  {
    name: 'aider', label: 'Aider', bin: 'aider',
    // aider wants the file on the command line; --no-auto-commits because
    // dev's own autocommit (and the undo stack) owns history here. Its edit
    // to a file it was given needs no confirmation; with shell suggestions,
    // lint, test and URL fetching off there is nothing left to say yes to.
    args: (prompt, deck) => ['--no-auto-commits', '--no-suggest-shell-commands', '--no-auto-lint', '--no-auto-test',
      '--no-detect-urls', '--message', prompt, deck],
    allows: 'edits the deck it is given; runs no commands',
    wide: (prompt, deck) => ['--yes-always', '--no-auto-commits', '--message', prompt, deck],
    // no deck on the command line either: aider edits what it is given
    ask: (prompt) => ['--no-auto-commits', '--no-suggest-shell-commands', '--no-auto-lint', '--no-auto-test', '--no-detect-urls', '--message', prompt],
    model: (id) => ['--model', id],
    env: ['AIDER_*', 'ANTHROPIC_*', 'OPENAI_*', 'OPENROUTER_*', 'GEMINI_*', 'DEEPSEEK_*', 'GROQ_*', 'MISTRAL_*', 'XAI_*', 'OLLAMA_*'],
  },
  {
    name: 'cursor', label: 'Cursor CLI', bin: 'cursor-agent',
    // print mode writes and runs commands only with --force, and no flag
    // scopes that: no narrower mode that can still edit.
    args: null,
    allows: null,
    wide: (prompt) => ['-p', prompt, '--force'],
    ask: (prompt) => ['-p', prompt],
    model: (id) => ['--model', id],
    env: ['CURSOR_*'],
  },
  {
    name: 'qwen', label: 'Qwen Code', bin: 'qwen',
    // auto-edit (hyphenated, unlike gemini's) approves edits and nothing else
    args: (prompt) => ['--approval-mode', 'auto-edit', '-p', prompt],
    allows: 'edits files in this folder; runs no commands',
    wide: (prompt) => ['--approval-mode', 'yolo', '-p', prompt],
    ask: (prompt) => ['-p', prompt],
    model: (id) => ['-m', id],
    env: ['QWEN_*', 'OPENAI_*', 'DASHSCOPE_*'],
  },
];

/**
 * Fill an installed agent's argv template (SPEC `AGENT_UNITS`).
 *
 * The whole vocabulary: `{prompt}` and `{deck}`, each substituted into ONE
 * argv element. Never a shell string — the result is spawned as an argv
 * array, so an agent name or a deck path containing a space, a quote or a
 * semicolon is an argument and can never become a command.
 */
export function expandArgs(template, prompt, deck) {
  return template.map((a) => String(a)
    .replaceAll('{prompt}', prompt)
    .replaceAll('{deck}', deck ?? ''));
}

/**
 * Agents installed as units, as roster entries shaped like the built-ins.
 *
 * Read from the library, never the network — the same offline guarantee every
 * other `findUnit`/`listUnits` lookup keeps. An installed descriptor that is
 * malformed is SKIPPED rather than thrown on: a broken third-party entry must
 * not take `A` down for the built-in agents beside it.
 */
export function installedAgents(home = configHome()) {
  const out = [];
  for (const unit of listUnits('agent', home)) {
    try {
      const d = JSON.parse(readFileSync(unit.path, 'utf8'));
      if (typeof d.bin !== 'string' || !Array.isArray(d.args)) continue;
      out.push({
        name: unit.name,
        label: typeof d.label === 'string' && d.label ? d.label : unit.name,
        bin: d.bin,
        installed: true,
        // A unit names its own argv, and nothing here can tell a narrow one
        // from an approve-everything one: it runs only once the user has
        // said, in the agent card, that it may run without asking.
        args: null,
        allows: null,
        wide: (prompt, deck) => expandArgs(d.args, prompt, deck),
        askWide: true,
        // optional: the names (or `PREFIX_*`) of its own credentials
        env: Array.isArray(d.env) ? d.env.filter((v) => typeof v === 'string' && /^[A-Za-z_][A-Za-z0-9_]*\*?$/.test(v)) : [],
        // optional: `"model": ["--model", "{model}"]`, a template like `args`
        model: Array.isArray(d.model) && d.model.every((a) => typeof a === 'string')
          ? (id) => d.model.map((a) => a.replaceAll('{model}', id)) : null,
      });
    } catch { /* a descriptor we cannot read is one agent, not the roster */ }
  }
  return out;
}

/**
 * Where `bin` resolves — the file $PATH would find, or null.
 *
 * The Windows extension list is the one Windows itself searches, in its order,
 * and the empty string is in it because a unit descriptor may name a file that
 * genuinely has no extension. WHICH one matched is the thing this returns and
 * `onPath` throws away, and it is exactly what `spawnSpec` below needs.
 */
export function whichBin(bin, env = process.env, platform = process.platform, exists = existsSync) {
  if (!bin) return null;
  // An explicit path, spelled either way — a Windows one carries backslashes,
  // and treating it as a bare name would send it looking down $PATH instead.
  if (bin.includes('/') || bin.includes('\\')) return exists(bin) ? bin : null;
  // PATH, whatever the case of the variable: Windows spells it `Path`, and a
  // child env built by hand may carry either.
  const list = env.PATH ?? env.Path ?? env.path ?? '';
  // The path grammar of the platform being DESCRIBED, not the one running —
  // test/soak-platform.mjs learned this the hard way. The host's `join` and
  // `delimiter` would split a Windows PATH on `:` (cutting `C:` off the drive)
  // and answer in the wrong separator, from a function whose whole contract is
  // to be pure over its `platform` argument.
  const p = platform === 'win32' ? path.win32 : path.posix;
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  for (const dir of list.split(p.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = p.join(dir, bin + ext);
      if (exists(file)) return file;
    }
  }
  return null;
}

/** Is `bin` on this machine at all? Detection, not runnability — see `canRun`. */
export function onPath(bin, env = process.env) {
  return whichBin(bin, env) !== null;
}

/**
 * The JS file a `.cmd`/`.bat` shim runs, or null if it does not run one.
 *
 * npm installs every JS CLI on Windows as a generated batch shim whose last
 * line hands a script to node; `npx`, `pnpm` and this repo's own test stubs
 * write the same shape with different spelling. So rather than pattern-match
 * one vendor's template, this takes every JS-looking token in the file, expands
 * whichever "the directory I am in" spelling it uses (`%~dp0`, `%dp0%`,
 * `$basedir`), and returns the first that is really there. A batch file that
 * names no such script is not a shim, and gets null.
 */
export function shimTarget(text, dir, { exists = existsSync, platform = process.platform } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  for (const m of String(text).matchAll(/(?:"([^"\r\n]+?\.[cm]?js)"|(\S+?\.[cm]?js))(?=["\s]|$)/gi)) {
    const token = (m[1] ?? m[2])
      .replaceAll(/%~dp0\\?|%dp0%\\?|\$basedir\//gi, `${dir}${p.sep}`)
      .replaceAll('"', '');
    const file = p.resolve(dir, token);
    // The existence check is what makes the loose match safe: npm's own
    // template mentions `.JS` in a PATHEXT edit several lines above the one
    // that matters, and no such file is ever on disk.
    if (exists(file)) return file;
  }
  return null;
}

/**
 * How to spawn `bin` AS ARGV — `{ bin, prefix }` — or null when this machine
 * cannot run it that way.
 *
 * The whole point is that `shell` is never part of the answer. Since
 * CVE-2024-27980 Node refuses to spawn a `.cmd` or `.bat` without `shell:
 * true`, and turning that on would stop the arguments being arguments: they
 * become one command line for `cmd.exe` to re-split, and one of them is the
 * user's PROMPT — untrusted text that may hold `"`, `&`, `|`, `^` or `%VAR%`.
 * `cmd.exe` quoting cannot make that safe (percent expansion happens before
 * any escaping the caller can do), so decklight does not try: it resolves the
 * shim to the script it would have run and spawns node on it directly. argv
 * stays argv, on both platforms, and a prompt is never anything but one
 * argument.
 *
 * A `.cmd` that is a real batch program rather than a shim resolves to null —
 * DETECTED BUT NOT RUNNABLE is the state #307 is about, and reporting it as
 * available is what made it a bug rather than a gap.
 */
export function spawnSpec(bin, {
  env = process.env, platform = process.platform, node = process.execPath,
  read = (f) => readFileSync(f, 'utf8'), exists = existsSync,
} = {}) {
  const found = whichBin(bin, env, platform, exists);
  if (!found) return null;
  // POSIX is untouched: the name goes to spawn exactly as it always did, so
  // $PATH resolution, shebangs and argv all behave as before.
  if (platform !== 'win32') return { bin, prefix: [] };
  const p = path.win32;
  if (!/\.(cmd|bat)$/i.test(found)) return { bin: found, prefix: [] };
  let target = null;
  try { target = shimTarget(read(found), p.dirname(found), { exists, platform }); } catch { /* unreadable */ }
  return target ? { bin: node, prefix: [target] } : null;
}

/** Can an agent whose command is `bin` actually be run here? */
export const canRun = (bin, env = process.env) => spawnSpec(bin, { env }) !== null;

/**
 * Every agent this machine can actually run, in preference order.
 *
 * Built-ins first, then installed units (SPEC `AGENT_UNITS`) — a unit whose
 * name collides with a built-in is dropped rather than shadowing it, because
 * silently replacing how `claude` is invoked is not something a catalog
 * should be able to do to a machine.
 */
export function detectAgents({ env = process.env, hasBin = canRun, home } = {}) {
  const builtIn = AGENTS.filter((a) => hasBin(a.bin, env));
  const known = new Set(AGENTS.map((a) => a.name));
  const extra = installedAgents(home).filter((a) => !known.has(a.name) && hasBin(a.bin, env));
  return [...builtIn, ...extra];
}

// ── the remembered preference (#125) ───────────────────────────────────────

/** Where the preferred agent is remembered — beside the unit library. */
export const agentConfigPath = (home = configHome()) => join(home, 'agent.json');

/** What agent.json holds, `{}` when there is none (first run) or it is unreadable. */
function readAgentConfig(home) {
  try {
    const saved = JSON.parse(readFileSync(agentConfigPath(home), 'utf8'));
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {};
  } catch { return {}; }
}

/** Write agent.json; each setter changes its own key and keeps the others. */
function writeAgentConfig(change, home) {
  const file = agentConfigPath(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ ...readAgentConfig(home), ...change }, null, 2)}\n`);
  return file;
}

/** The remembered agent's name, or null. A missing file is first-run. */
export function preferredAgent(home = configHome()) {
  const saved = readAgentConfig(home);
  return typeof saved.preferred === 'string' ? saved.preferred : null;
}

/** Remember `name` as the agent `A` reaches for; `null` forgets it. */
export function setPreferredAgent(name, home = configHome()) {
  return writeAgentConfig({ preferred: name ?? null }, home);
}

// ── running without asking: the opt-in (SPEC PRESENTING_EDITING) ───────────

/** The agents the user has said may run without asking, by name. */
export function unrestrictedAgents(home = configHome()) {
  const saved = readAgentConfig(home).unrestricted;
  return saved && typeof saved === 'object' && !Array.isArray(saved)
    ? Object.keys(saved).filter((k) => saved[k] === true) : [];
}

/** Say once, for `name`, that it may (or may no longer) run without asking. */
export function setUnrestricted(name, on, home = configHome()) {
  const all = { ...(readAgentConfig(home).unrestricted ?? {}) };
  if (on) all[name] = true; else delete all[name];
  return writeAgentConfig({ unrestricted: all }, home);
}

/**
 * What `agent` is started with, for the agent card: `{ allows, wide, needsOptIn,
 * unrestricted }`. `allows` is its narrow mode in plain words (null when it has
 * none), `wide` whether it has an approve-everything mode at all, `needsOptIn`
 * whether it cannot edit until that is allowed, `unrestricted` whether it is.
 */
export function agentPermission(agent, home = configHome()) {
  const unrestricted = !!agent.wide && unrestrictedAgents(home).includes(agent.name);
  return {
    allows: agent.allows ?? null,
    wide: !!agent.wide,
    needsOptIn: !agent.args,
    unrestricted,
  };
}

/** The argv builder an edit uses, or null when the agent may not edit yet. */
function editArgs(agent, home) {
  if (agent.wide && unrestrictedAgents(home).includes(agent.name)) return agent.wide;
  return agent.args ?? null;
}

/** The argv builder a question uses, or null when even a question needs the opt-in. */
function askArgs(agent, home) {
  const build = agent.ask ?? null;
  if (agent.askWide || !build) return agent.wide && unrestrictedAgents(home).includes(agent.name) ? (build ?? agent.wide) : null;
  return build;
}

// ── the environment an agent gets ───────────────────────────────────────────
// An allowlist, never the server's whole environment: what any program needs
// to find itself, its home, its language and the network, plus the variables
// that are the agent's OWN credentials and settings (`env` in its entry).
// Everything else, the voice engines' keys, a cloud's credentials, a GitHub
// or npm token, stays behind. Matched without case on Windows, where `Path`
// and `PATH` are one variable.

const COMMON_ENV = [
  'PATH', 'PATHEXT', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM', 'COLORTERM', 'NO_COLOR', 'FORCE_COLOR', 'TZ',
  'LANG', 'LANGUAGE', 'LC_*', 'TMPDIR', 'TMP', 'TEMP',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  // Windows: what a process needs to start at all, and where a user's things are
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC',
  'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'COMMONPROGRAMFILES', 'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE', 'OS',
  // decklight's own, for the `decklight` commands the agent runs: where its
  // config lives and which Chrome renders
  'DECKLIGHT_HOME', 'CHROME',
];

const envMatch = (pattern, name) => {
  const p = pattern.toUpperCase();
  const n = name.toUpperCase();
  return p.endsWith('*') ? n.startsWith(p.slice(0, -1)) : n === p;
};

/**
 * The environment `agent` is spawned with: `env` cut to the common allowlist
 * and the agent's own variables. Pure, so a test can hold the built command.
 */
export function agentEnv(env = process.env, agent = null) {
  const keep = [...COMMON_ENV, ...(agent?.env ?? [])];
  for (const [flag, more] of Object.entries(agent?.envWhen ?? {})) {
    const v = Object.entries(env).find(([k]) => k.toUpperCase() === flag)?.[1];
    if (v && v !== '0' && v.toLowerCase() !== 'false') keep.push(...more);
  }
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined && keep.some((p) => envMatch(p, k))) out[k] = v;
  }
  return out;
}

// ── the model it runs on (#918) ─────────────────────────────────────────────
// Decklight's own choice, for decklight's runs only: passed as the agent's
// model flag, so the user's own default (`"model"` in ~/.claude/settings.json)
// stays what a plain `claude` opens on. Nothing set means no flag at all, and
// the agent's own default applies exactly as it always did.

/** The two kinds of run: an edit (`args`) and a question (`ask`). */
const MODEL_KEYS = { edit: 'models', ask: 'askModels' };
/** The per-run override for each kind; `--agent-model` and `--agent-ask-model` set them. */
export const MODEL_ENV = { edit: 'DECKLIGHT_AGENT_MODEL', ask: 'DECKLIGHT_AGENT_ASK_MODEL' };

const modelId = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The models remembered for `name`: `{ edit, ask }`, each an id or null. */
export function rememberedModels(name, home = configHome()) {
  const saved = readAgentConfig(home);
  const pick = (key) => modelId(saved[key]?.[name]);
  return { edit: pick(MODEL_KEYS.edit), ask: pick(MODEL_KEYS.ask) };
}

/** Remember `model` for `name`'s `task` (edit | ask); `null` forgets it. */
export function setAgentModel(name, model, { task = 'edit', home = configHome() } = {}) {
  const key = MODEL_KEYS[task];
  if (!key) throw new Error(`no such task: ${task}`);
  const all = { ...(readAgentConfig(home)[key] ?? {}) };
  const id = modelId(model);
  if (id) all[name] = id; else delete all[name];
  return writeAgentConfig({ [key]: all }, home);
}

/**
 * Which model `name` runs `task` on, and where that came from: `{ model,
 * source }`, `source` one of 'run' (the flag or env var), 'saved' or null.
 *
 * The same precedence as the agent itself — this run's choice, then the
 * remembered one, then the agent's own default — with one step more for a
 * question: its own setting first, then the edit's, so `--agent-model haiku`
 * alone moves a run's commit subjects too. A run's choice of either kind beats
 * a remembered one of either kind: it was made later, for this run.
 */
export function agentModel(name, { task = 'edit', env = process.env, home = configHome() } = {}) {
  const saved = rememberedModels(name, home);
  const order = task === 'ask'
    ? [[env[MODEL_ENV.ask], 'run'], [env[MODEL_ENV.edit], 'run'], [saved.ask, 'saved'], [saved.edit, 'saved']]
    : [[env[MODEL_ENV.edit], 'run'], [saved.edit, 'saved']];
  for (const [v, source] of order) if (modelId(v)) return { model: modelId(v), source };
  return { model: null, source: null };
}

/**
 * The argv tail that puts `agent` on its model, and what the run reports:
 * `{ flag, model, unsupported }`. An agent whose CLI takes no model flag gets
 * no flag and says which model it could not take, so the caller can show the
 * setting as unavailable instead of pretending it applied.
 */
function modelFlag(agent, task, { env, home, model }) {
  const id = model !== undefined ? modelId(model) : agentModel(agent.name, { task, env, home }).model;
  if (!id) return { flag: [], model: null, unsupported: null };
  if (typeof agent.model !== 'function') return { flag: [], model: null, unsupported: id };
  return { flag: agent.model(id), model: id, unsupported: null };
}

/** Put `--agent-model` / `--agent-ask-model` into `env` for every agent this process starts. */
export function applyModelFlags(opt, env = process.env) {
  for (const [task, flag] of [['edit', '--agent-model'], ['ask', '--agent-ask-model']]) {
    const v = opt(flag);
    if (typeof v === 'string' && v.trim()) env[MODEL_ENV[task]] = v.trim();
  }
}

/** Can `agent` be told a model at all? */
export const takesModel = (agent) => typeof agent?.model === 'function';

/**
 * Why `name` cannot be run, as a line naming the way out (#125).
 *
 * Never a silent fallback to a different agent: which agent edits your deck
 * is not a substitutable detail, and one that quietly changed under a
 * remembered preference would be the worst version of this feature.
 */
export function agentUnavailable(name, roster, home = configHome(),
  { env = process.env, spec = spawnSpec, platform = process.platform, exists = existsSync } = {}) {
  const have = roster.length
    ? `available here: ${roster.map((a) => a.name).join(', ')}`
    : 'no agent CLI is detected on this machine';
  if (!name) return `${have} — install one (claude, codex, bob, …), or: decklight library add agent <name>`;
  const entry = AGENTS.find((a) => a.name === name) ?? installedAgents(home).find((a) => a.name === name);
  if (!entry) return `no agent named "${name}" — ${have}; a marketplace can teach decklight a new one: decklight library add agent ${name}`;
  // Found but not runnable is its own answer, and it names the reason rather
  // than the symptom: telling someone their agent "is not on PATH" while
  // `where claude` prints a path is how #307 stayed invisible.
  // known and runnable, but it has no mode that asks first and nobody has
  // said it may run without asking
  if (!entry.args && entry.wide && !unrestrictedAgents(home).includes(name) && spec(entry.bin, { env, platform, exists })) {
    return `${entry.label ?? name} has no mode that asks before it acts: it runs every command it decides on. `
      + 'Allow it to run without asking in the agent card, or pick another agent';
  }
  const where = whichBin(entry.bin, env, platform, exists);
  if (where && !spec(entry.bin, { env, platform, exists })) {
    return `"${name}" is installed at ${where}, but decklight cannot run it as a program: `
      + 'that file is a batch shim and the script it runs cannot be found. '
      + 'decklight will not hand your prompt to cmd.exe instead — reinstall the agent, '
      + `or point one at its real entry point: decklight library add agent ${name}`;
  }
  return `"${name}" is known but its command is not on PATH — install it, or pick another (${have})`;
}

/**
 * The exact spawn for one editing task: `name` picks the agent (or the first
 * detected one when omitted), `instruction` is the user's ask, `deck` the
 * file it should edit, `dirs` folders outside the project it must be able to
 * read (an agent that confines its reads to the project is given them; one
 * whose sandbox already reads anywhere ignores them). Returns { bin, args,
 * label } or null when the agent isn't available.
 */
/**
 * The same agent, asked a QUESTION rather than told to edit (SPEC `PRESENTING`).
 *
 * Two things differ from `agentCommand` and both matter. There is no
 * deck-editing preamble — the prompt is passed through verbatim, because the
 * caller is asking about a diff, not about a file. And the argv comes from the
 * agent's `ask` template, which drops every write permission the edit path
 * turns on: `claude` loses `--permission-mode acceptEdits`, `codex` gains
 * `--sandbox read-only`, `aider` is handed no deck at all. An agent invoked to
 * write a commit message has no business being able to change what it is
 * describing.
 *
 * Falls back to the edit argv for an INSTALLED agent (SPEC `AGENT_UNITS`),
 * whose unit declares one template and cannot be asked for a second — noted
 * rather than hidden, since it is the one path here that stays writable.
 */
export function agentAsk(name, prompt, { env = process.env, hasBin = canRun, home, spec = spawnSpec, model } = {}) {
  const roster = detectAgents({ env, hasBin, home });
  const wanted = name ?? preferredAgent(home);
  const agent = wanted ? roster.find((a) => a.name === wanted) : roster[0];
  if (!agent) return null;
  // a CLI whose question run asks nothing either waits for the same opt-in
  const build = askArgs(agent, home);
  if (!build) return null;
  const how = spec(agent.bin, { env }) ?? { bin: agent.bin, prefix: [] };
  const m = modelFlag(agent, 'ask', { env, home, model });
  return {
    bin: how.bin,
    args: [...how.prefix, ...build(prompt), ...m.flag],
    label: agent.label,
    name: agent.name,
    model: m.model,
    modelUnsupported: m.unsupported,
    readOnly: !!agent.ask && !agent.askWide,
    // the allowlist, never the server's own (agentEnv): which also leaves
    // `open`'s leash behind, or every decklight command it runs exits at once (#901)
    env: agentEnv(env, agent),
  };
}

/** 1 → first, 2 → second … for a sentence an agent reads. */
const ordinal = (n) => (n === 1 ? 'first' : n === 2 ? 'second' : n === 3 ? 'third' : `${n}th`);

export function agentCommand(name, instruction, deck, { env = process.env, hasBin = canRun, home, spec = spawnSpec, slide = null, dirs = [], model } = {}) {
  const roster = detectAgents({ env, hasBin, home });
  // Precedence, matching how every other saved choice resolves (PRESENTING):
  // an explicit name > the remembered preference > the first detected agent.
  // A remembered agent that is NOT available falls through to null rather
  // than to roster[0] — `agentUnavailable` then says which one is missing,
  // because a different agent silently editing your deck is worse than none.
  const wanted = name ?? preferredAgent(home);
  const agent = wanted ? roster.find((a) => a.name === wanted) : roster[0];
  if (!agent) return null;
  // its narrow mode, or the approve-everything one the user allowed for it;
  // an agent with no narrow mode and no opt-in does not edit (agentUnavailable says why)
  const build = editArgs(agent, home);
  if (!build) return null;
  const prompt = `Edit the Decklight deck file "${deck}" — a single-file HTML presentation ` +
    '(one top-level <section> per slide; see SPEC.md or the decklight skill if present). ' +
    // Prevention, paired with the server's detection: a track is minutes of a
    // recorded voice, and "rewrite the voiceover" reads like license to
    // replace the init call wholesale. Say the config is load-bearing.
    'Preserve the deck\'s existing narration config (the `narration` key of ' +
    'Decklight.init, which points at recorded audio) and any `data-narration-*` ' +
    'attributes on sections, unless the change is explicitly about them. ' +
    // WHERE the presenter is: "this slide" in an ask means the slide on
    // screen, and an agent that cannot resolve it asks which one — a round
    // trip for a word the page already knew.
    (Number.isInteger(slide) && slide > 0
      ? `The presenter is on slide ${slide}, the ${ordinal(slide)} top-level <section> of the file: "this slide" means that one. `
      : '') +
    // The commit is decklight's: the server that started this agent commits
    // its edit under its own summary when it finishes (PRESENTING, agent
    // mode). The skill tells an agent that opened the deck on its own to call
    // the commit route; one started by A must not, or the edit lands twice.
    'decklight started you and will commit your edit itself when you finish, under your summary: do not call the commit route. ' +
    // The summary is the commit subject, and the slide number above is the
    // likeliest word in it. A number stops being true when a slide is
    // inserted above it, and `git log` then points at the wrong slide.
    'In that summary, name a slide by its title, or by a few words describing it when it has none, never by its number. ' +
    `Apply this change, editing the file in place: ${instruction}`;
  // The spawn spec, not the bare name: on Windows an npm-installed agent is a
  // batch shim, and `prefix` is the script node has to be handed for the
  // arguments below to stay arguments (#307). On POSIX it is empty and this is
  // the same command it always was.
  const how = spec(agent.bin, { env }) ?? { bin: agent.bin, prefix: [] };
  // the model (#918): `model` given wins, else this run's, else the remembered one
  const m = modelFlag(agent, 'edit', { env, home, model });
  return {
    bin: how.bin,
    args: [...how.prefix, ...build(prompt, deck, { dirs }), ...m.flag],
    // whether this run approves everything, which the user opted into for it
    unrestricted: build === agent.wide,
    label: agent.label,
    name: agent.name,
    // the model it was told to run on, or null for its own default; and one
    // it was set to but cannot take (no model flag), for the caller to say so
    model: m.model,
    modelUnsupported: m.unsupported,
    // which stream dialect stdout speaks, if any — the server's activity
    // parser keys off it, and agents without one still get the generic
    // last-line clue
    stream: agent.stream ?? null,
    // what to spawn it with: the allowlist and its own credentials, never
    // the server's whole environment (agentEnv), and so never `open`'s leash,
    // or every decklight command the agent runs exits at once (#901)
    env: agentEnv(env, agent),
  };
}

/**
 * One line of claude's stream-json → a short human clue, or null.
 *
 * `{activity}` while the run is going ("editing talk.html", "running: npm
 * test"), `{result}` when the final answer arrives — which is also the text
 * the done-toast should carry, because with stream-json the raw stdout is a
 * wall of JSON nobody should ever be shown. Unparseable lines are null, not
 * errors: the stream carries system chatter this deliberately ignores.
 */
export function claudeActivity(line) {
  let j;
  try { j = JSON.parse(line); } catch { return null; }
  if (j?.type === 'result') {
    return { result: typeof j.result === 'string' ? j.result : '' };
  }
  if (j?.type !== 'assistant') return null;
  for (const block of j.message?.content ?? []) {
    if (block?.type !== 'tool_use') continue;
    const file = block.input?.file_path ? String(block.input.file_path).split(/[/\\]/).pop() : null;
    switch (block.name) {
      case 'Edit': case 'Write': case 'MultiEdit': case 'NotebookEdit':
        return { activity: `editing ${file ?? 'the deck'}` };
      case 'Read':
        return { activity: `reading ${file ?? 'a file'}` };
      case 'Bash':
        return { activity: `running: ${String(block.input?.command ?? '').slice(0, 48) || 'a command'}` };
      case 'Grep': case 'Glob':
        return { activity: `searching for ${String(block.input?.pattern ?? '').slice(0, 40) || '…'}` };
      default:
        return { activity: `${block.name}…` };
    }
  }
  return null;
}
