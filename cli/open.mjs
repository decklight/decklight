#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// decklight <deck> — THE command: open a deck. One server (edit.mjs), two
// modes: write mode, the default, brings it up as a child plus whichever
// optional bridges this machine can actually run; --no-trust runs the same
// server in this process, in no-trust mode, with no bridge beside it.
//
//   decklight <deck.html | url> [--no-trust] [--port 8788] [--tts-port 8787] [--lipsync-port 8789]
//                    [--project <id>] [--rhubarb <bin>] [--portrait <name=img.png|clip.mp4>]…
//                    [--no-tts] [--no-lipsync] [--remote]
//
// The bridges keep their OWN PROCESSES on their own ports, exactly as if you
// had started them by hand — `open` only owns their lifetime, so one Ctrl-C
// stops everything. That split is the point: the deck server needs nothing (no
// credentials, no cost), tts holds Google credentials and spends money per
// call, lipsync pins a GPU. Folding them into one process would let a Wav2Lip
// crash or an expired token take down the server you are editing through.
//
// A bridge whose prerequisites are missing is SKIPPED with the reason and the
// fix, never a hard failure: `decklight deck.html` on a bare machine
// still gives you live reload and notes editing, and the player degrades on
// its own (each bridge is probed via /ping).

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { onPath, detectAgents, AGENTS } from './agents.mjs';
import { validProjectId } from '../tools/gemini-tts.mjs';
import {
  ENGINES as TTS_ENGINES, PIPER_DEFAULT_VOICE, piperModelDir, engineStatus,
  piperDownloadCmd, piperDownloadLine, voiceLang,
} from '../tools/tts-engines.mjs';
import { KEY_ENV as ELEVENLABS_KEY_ENV } from '../tools/elevenlabs-tts.mjs';
import { loadTtsConfig } from '../tools/tts-setup.mjs';
import { deckLang } from '../tools/deck-html.mjs';
import { detectLocalVoice } from '../tools/local-voice.mjs';
import { relative } from 'node:path';
import { argReader, firstPositional, isMain } from '../tools/args.mjs';
import { deckFromUrl } from './clone-deck.mjs';
import { runMain } from './util.mjs';
import { openUrl } from './open-browser.mjs';
import { loadLipsyncConfig, SETUP_HINT } from '../tools/lipsync-config.mjs';
import { isPortOpen, resolvePortConflict, describePortOutcome, identifyBridge, identifyStranger, canBind } from './port-conflict.mjs';
import { leashEnv } from './supervise.mjs';
import { mintSession, SESSION_ENV } from './session.mjs';
import { bannerRow, nextFlushDelay, parseReady, renderBanner } from './banner.mjs';
import { auditDeck, formatLabel } from './audit.mjs';
import { scriptHash, isTrusted, remember } from './trust.mjs';
import { staleSkills, refreshSkills, display as displayPath } from './skills.mjs';
import { configHome } from './marketplace.mjs';
import { PKG } from './skill-content.mjs';
import { selfCommand } from './pkg.mjs';
import { resolve as resolvePath } from 'node:path';

const CLI = fileURLToPath(new URL('./decklight.mjs', import.meta.url));
// The deck server's entry since `edit` stopped being a command: its module,
// run directly. The dispatcher would refuse `edit` out loud.
const EDIT = fileURLToPath(new URL('./edit.mjs', import.meta.url));

const USAGE = `usage: decklight <deck.html | git url> [--no-trust | --trust] [--open] [--port 8788]
                    [--git | --no-git] [--agent <name>] [--remote] [--no-tts] [--no-lipsync]
  brings up the deck server plus every bridge this machine can run, under one Ctrl-C

  A git URL clones the repository into ./<repo> and opens the deck inside it.
  Nothing is ever pushed.

  --open            open the deck in your browser once the server is up
  --port N          the deck server                                   [8788]
  --git / --no-git  keep the deck in git (snapshots, K commits) / never touch git
                    (no repository and no flag: decklight asks whether to create one)
  --agent <name>    preferred AI agent for A (default: first detected)
  --agent-model <id>  the model that agent runs on, this run only (default: the
                    one remembered from A's card, else the agent's own). Also
                    DECKLIGHT_AGENT_MODEL; --agent-ask-model for its quick questions
  --no-plugins      play without your presenter plugins (decklight library add plugin)
  --remote          also listen on the LAN for the phone remote
  --no-tts          don't start the voice bridge
  --no-lipsync      don't start the lip-sync bridge

  --no-trust        open a deck you did not write: served under a
                    Content-Security-Policy, every edit route refuses, no bridge
                    (decklight <deck> --no-trust --help for that mode's flags)
  --trust           open a deck that runs code of its own without the question

  The voice and the face are set up once and remembered: decklight setup voice,
  decklight setup face. --tts-engine E picks an engine for one session.

  decklight <deck> --help --all   every flag: cloning, ports, commit cadence,
                                  agent-written commit subjects, voice, lip-sync`;

const USAGE_ALL = `usage: decklight <deck.html | git url> [--no-trust] [--port 8788] [--tts-port 8787] [--lipsync-port 8789]
                    [--tts-engine gemini|chirp|piper|elevenlabs] [--project <id>] [--no-tts]
                    [--git | --no-git] [--commit-every <s>] [--agent <name>]
  brings up the deck server plus every bridge this machine can run, under one Ctrl-C

  A git URL clones the repository (in full — its history is the deck's) into
  ./<repo>, finds the deck in it, and opens that; a directory already cloned
  from the same remote is opened as it is. A GitHub link to the deck file
  itself (…/blob/<branch>/<path>) names branch and deck at once; so does
  <url>#<path>. Nothing is ever pushed.
  --branch <ref>    the branch or tag to clone
  --into <dir>      where to clone (default: ./<repo name>)

  --port N          the deck server (live reload + edit write-back)   [8788]
                    (taken already? decklight offers to take over that session
                    on a TTY, or moves to the next free port otherwise)
  --tts-port N      live voice bridge                                 [8787]
  --lipsync-port N  lip-sync bridge (visemes + talking head)          [8789]
  --open            open the deck in your browser once the server is up
  --remote          also listen on the LAN for the phone remote: off this machine
                    only /deck/remote/* answers, with the per-run token the QR carries
  --host A          the address --remote binds                          [0.0.0.0]
  --no-tts          don't start the voice bridge
  --no-lipsync      don't start the lip-sync bridge
  --git / --no-git  keep the deck in git (snapshot + K commits) / never touch git
  --git-mode M      when to commit: agent (one per agent edit, and whenever you
                    press K), timer (the old five-minute cadence), off  [agent]
                    (no repo + no flag: decklight ASKS whether to create one)
  --commit-every N  cadence in seconds, timer mode only                [300]
  --commit-messages an agent writes EVERY commit subject instead of the generic
                    "autosave" — reads each commit's diff and amends the subject
                    afterwards — and K drafts one as it opens. Without it, K's
                    "write it for me" asks only when you press it
  --no-commit-messages  no agent-written subjects at all this session. Either
                    way the deck's changes go to the agent installed on this
                    machine, which may pass them to its provider
  --agent <name>    preferred AI agent for A (default: first detected)
  --agent-model <id>  the model that agent runs on, this run only (default: the
                    one remembered from A's card, else the agent's own). Also
                    DECKLIGHT_AGENT_MODEL; --agent-ask-model for its quick questions

  --no-trust       the same server in no-trust mode: the deck is served from
                    its own directory under a Content-Security-Policy header,
                    the ingredients label runs first, every edit route refuses,
                    and no bridge is started. The way to open a deck you did
                    not write; --strict, --audit and --root apply here
                    (decklight <deck> --no-trust --help for that mode's flags)
  --trust           a deck that runs code of its own is opened in write mode
                    without the question. Without a flag, the ingredients
                    label runs first: a deck with nothing to account for opens
                    in write mode; one with script or executable attributes
                    names them, in yellow, and ASKS whether you trust its
                    source — yes is remembered against those bytes (so a
                    changed script asks again), no opens it without trust; off a
                    terminal, without trust
  the server binds 127.0.0.1 unless --remote asks for the LAN

  --tts-engine E    gemini  Vertex AI, best delivery, honors a style — no free tier  [default]
                    chirp   Cloud TTS Chirp 3: HD — same voices, ~1s, 1M chars/month free
                    piper   local, offline, unlimited, no project needed
                    elevenlabs  your own account's voices, the ones you cloned first
                            in the picker — needs $ELEVENLABS_API_KEY
                    (nothing configured? decklight asks nothing at startup: the
                    banner and the deck's V panel name decklight setup voice)

  the voice and the face are saved settings, not flags: decklight setup voice
  (--engine, --voice, --project, --model, --location, --lang, --format,
  --stability, --data-dir) and decklight setup face (--portrait, the models,
  --cache-dir, --veo …) write them once, and every deck opened after uses them`;

// flags that take a value (so the deck argument can be found past them)
const VALUE_FLAGS = new Set([
  '--port', '--tts-port', '--lipsync-port', '--tts-engine', '--commit-every', '--agent', '--agent-model', '--agent-ask-model', '--git-mode',
  '--branch', '--into', '--host',
]);

/**
 * The voice, lip-sync and Veo flags `decklight <deck>` no longer takes, and
 * where each went (ROADMAP section 1). They were passed straight through to
 * the bridges every run; every one is now saved once (`decklight setup voice
 * --model …`, `decklight setup face --veo …`) or picked in the deck. Refused
 * by name, never ignored: a flag that silently did nothing would be worse.
 */
export const MOVED_FLAGS = {
  '--project': 'setup voice --project <id> (or $GOOGLE_CLOUD_PROJECT)',
  '--tts-model': 'setup voice --model <model>',
  '--location': 'setup voice --location <region>',
  '--voice': 'setup voice --voice <name> (or V → Live voice in the deck)',
  '--data-dir': 'setup voice --data-dir <dir>',
  '--lang': 'setup voice --lang <code>',
  '--tts-format': 'setup voice --format pcm|mp3',
  '--tts-stability': 'setup voice --stability creative|natural|robust',
  '--rhubarb': 'setup face --rhubarb <bin>',
  '--portrait': 'setup face --portrait <name=photo>',
  '--wav2lip-dir': 'setup face --wav2lip-dir <checkout>',
  '--wav2lip-ckpt': 'setup face --wav2lip-ckpt <checkpoint>',
  '--sadtalker-dir': 'setup face --sadtalker-dir <checkout>',
  '--python': 'setup face --python <python>',
  '--cache-dir': 'setup face --cache-dir <dir>',
  '--veo': 'setup face --veo (billed once per portrait)',
  '--veo-project': 'setup face --veo-project <id>',
  '--veo-model': 'setup face --veo-model <model>',
  '--veo-seconds': 'setup face --veo-seconds 4|6|8',
  '--veo-prompt': 'setup face --veo-prompt "…"',
  '--veo-location': 'setup face --veo-location <region>',
  '--veo-face-y': 'setup face --veo-face-y <fraction>',
};

/** The moved flags present in `args`, as refusal lines; empty when none. Pure. */
export function movedFlagLines(args = []) {
  return args.filter((a) => MOVED_FLAGS[a]).map((a) => `  ${a} moved: decklight ${MOVED_FLAGS[a]}`);
}

/**
 * Decide what to bring up, WITHOUT starting anything — the whole capability
 * policy in one pure function, so it can be tested without binding a port.
 * `saved` is the machine-level tts config (~/.config/decklight/tts.json,
 * written by the setup wizard) — injected, not read here, so the plan stays
 * pure; precedence is flags > environment > saved config > built-in default.
 * Returns { deck, run: [{name, tag, entry, args, url}], skip: [{name, why}],
 * agents: [names the machine can run] } — `entry` is the script to spawn:
 * the bridges go through the dispatcher, the edit server (no longer a
 * command there) runs its own module.
 */
/** The `<html lang>` of the deck `args` names, or null: a URL, or a file not there yet, has none to read. */
function langOfDeck(args) {
  try { return deckLang(readFileSync(firstPositional(args, VALUE_FLAGS), 'utf8')); } catch { return null; }
}

export function planServices({
  args = [], env = process.env, hasBin = onPath, saved = null, lipsync = null,
  detect = detectLocalVoice, exists = existsSync,
  // the deck's `<html lang>`, read by the caller: this function touches no file
  deckLanguage = null,
} = {}) {
  const { opt } = argReader(args);
  // the language the voice is asked for: the deck's own when it is not in
  // English, else the one saved by `setup voice --lang` (PRESENTING_VOICE)
  const lang = voiceLang({ deck: deckLanguage, saved: saved?.lang });
  const langFromDeck = lang !== undefined && lang !== saved?.lang;
  const has = (flag) => args.includes(flag);
  const pass = (flag) => (opt(flag) !== undefined ? [flag, opt(flag)] : []);

  // first bare token is the deck — past the flags that consume a value, so
  // `author --port 8788 deck.html` doesn't mistake "8788" for the deck
  const deck = firstPositional(args, VALUE_FLAGS);

  const run = [];
  const skip = [];

  const editPort = opt('--port', '8788');
  run.push({
    name: 'edit',
    tag: 'deck',
    entry: EDIT,
    args: [deck, '--port', editPort,
      ...(has('--git') ? ['--git'] : []), ...(has('--no-git') ? ['--no-git'] : []),
      ...(has('--cloned') ? ['--cloned'] : []),
      ...pass('--commit-every'), ...pass('--agent'), ...pass('--agent-model'), ...pass('--agent-ask-model'), ...pass('--git-mode'),
      // the deck reaches both bridges on the edit server's own origin (#520):
      // `/tts` and `/lipsync/*` are proxied to the ports the bridges below take
      ...pass('--tts-port'), ...pass('--lipsync-port'),
      // BOTH directions travel: the first-run question can answer no, and a no
      // that did not reach the server would be a question asked and ignored.
      ...(has('--commit-messages') ? ['--commit-messages'] : []),
      ...(has('--no-commit-messages') ? ['--no-commit-messages'] : []),
      // the phone remote (NO_TRUST#REMOTE) is the server's, in either mode
      ...(has('--remote') ? ['--remote'] : []), ...pass('--host'),
      // the presenter's chrome loads in write mode too; this turns it off
      ...(has('--no-plugins') ? ['--no-plugins'] : [])],
    url: `http://127.0.0.1:${editPort}/${deck ?? ''}`,
  });

  // live voice — an engine that would exit for want of a credential should not
  // be started at all: the Google ones need a project, ElevenLabs needs a key,
  // and piper needs neither, only the binary
  const ttsPort = opt('--tts-port', '8787');
  const project = env.GOOGLE_CLOUD_PROJECT ?? saved?.project;

  // Nothing chosen, nothing saved, no cloud credential: rather than default to
  // an engine that will be skipped for want of a project, ask the machine what
  // it can already say. Every desktop OS ships a synthesizer, and on current
  // ones it is neural — free, offline, and nothing to download. An explicit
  // --tts-engine, a saved engine, or a project all win over this: flags decide,
  // detection only fills a vacuum.
  const chosen = opt('--tts-engine', saved?.engine);
  const native = chosen || project ? null : detect({ lang });
  // Only a NATIVE voice is claimed automatically. It is the one engine that
  // needs no setup at all — no install, no download, no credential — so using
  // it silently costs the presenter nothing. piper is deliberately NOT picked
  // here even when it is on PATH: it needs a toolchain and a ~120 MB model, and
  // choosing it behind the user's back would skip the first-run wizard that
  // exists to make (and save) exactly that choice.
  const ttsEngine = chosen ?? native?.engine ?? 'gemini';
  const cloudVoice = ttsEngine === 'gemini' || ttsEngine === 'chirp';
  const ttsArgs = () => [
    'tts', '--port', ttsPort,
    // also when DETECTION chose the engine: without this the bridge would be
    // started with no --engine and fall back to its own default, so a machine
    // picked for its system voice would try to reach Vertex AI instead
    ...(has('--tts-engine') || saved?.engine || ttsEngine !== 'gemini' ? ['--engine', ttsEngine] : []),
    ...(cloudVoice ? ['--project', project] : []),
    // the deck's language is the one setting the saved config cannot hold
    ...(langFromDeck ? ['--lang', lang] : []),
    // every other setting the bridge reads from the saved config itself
  ];
  // The SAME readiness check the bridge runs when the deck asks what it may
  // switch to (SPEC NARRATION). Sharing the decision is the point: a picker
  // that offered an engine `open` would have refused to start is a picker
  // that lies. Only the phrasing differs — here there is a terminal, a
  // presenter still setting things up, and room for the whole answer.
  const ttsVoice = saved?.voice ?? PIPER_DEFAULT_VOICE;
  const ttsData = saved?.dataDir ?? piperModelDir(env);
  const status = engineStatus(ttsEngine, {
    env, project, voice: ttsVoice, dataDir: ttsData, lang,
    // every probe threaded through, `detect` included: these are the injection
    // points that let planServices be tested on any machine, and a readiness
    // check reaching for the REAL PATH or the REAL synthesizer would decide a
    // test's answer from the host it happened to run on
    hasBin, exists, detect,
  });
  if (has('--no-tts')) {
    skip.push({ name: 'voice', why: 'disabled with --no-tts' });
  } else if (status.reason === 'unknown') {
    skip.push({ name: 'voice', why: `unknown --tts-engine '${ttsEngine}' — use ${TTS_ENGINES.join(', ')}` });
  } else if (status.reason === 'no-binary') {
    skip.push({ name: 'voice', why: 'piper not on PATH — install it (uv tool install piper-tts)' });
  } else if (status.reason === 'no-model') {
    // piper is installed but has no voice to speak with. The bridge would come
    // up looking healthy and fail on the first sentence — a keypress into
    // silence — so it is caught here, where the fix can be offered instead.
    const download = piperDownloadCmd(ttsVoice, ttsData, { hasBin: (b) => hasBin(b, env) });
    skip.push({
      name: 'voice',
      why: `the piper voice ${ttsVoice} is not in ${ttsData} (~120 MB, one time)`
        + ` — decklight setup voice fetches it, or: ${piperDownloadLine(download)}`,
      download,   // the command setup voice runs; nothing is ever pulled silently
    });
  } else if (status.reason === 'no-key') {
    // The key never lands in the saved config, so the environment is the only
    // place it can come from — say that, and where to make one.
    skip.push({ name: 'voice', why: `elevenlabs needs $${ELEVENLABS_KEY_ENV} — create a key at https://elevenlabs.io/app/settings/api-keys and export it` });
  } else if (status.reason === 'no-project') {
    skip.push({
      name: 'voice',
      why: `${ttsEngine} needs a GCP project — decklight setup voice --project <id>, or set GOOGLE_CLOUD_PROJECT`
        + (native?.why ? `\n    this machine has no system voice either: ${native.why}` : '')
        + (native?.suggest ? `\n    ${native.suggest}` : ' — or use --tts-engine piper'),
    });
  } else if (status.reason === 'bad-project') {
    // caught here rather than at the first narration: the bridge would start,
    // look healthy, and only fail on a keypress — with a 403 naming a project
    // nobody typed
    skip.push({ name: 'voice', why: `not a GCP project id: ${JSON.stringify(project)} — stray punctuation from a copy-paste?` });
  } else if (status.reason === 'no-native-voice') {
    // New with the shared check: `--tts-engine say` on a machine whose OS has
    // no synthesizer used to start a bridge that failed on the first keypress.
    skip.push({ name: 'voice', why: `${ttsEngine}: ${status.why ?? 'no system voice on this machine'}` });
  } else {
    run.push({ name: 'tts', tag: 'voice', entry: CLI, args: ttsArgs(), url: `http://127.0.0.1:${ttsPort}` });
  }

  // lip-sync — starts degraded (it probes its own engines), so only bother when
  // something it can actually use is present
  const lipPort = opt('--lipsync-port', '8789');
  // A talking head set up and saved once (`decklight setup face …`,
  // lipsync.json) counts as configured: `open` starts the bridge for it with
  // no flags, rhubarb or not. The bridge reads every setting (portraits,
  // models, cache, Veo) from that same file.
  const savedLips = lipsync;
  const rhubarb = savedLips?.rhubarb ?? 'rhubarb';
  const savedVideo = !!(savedLips?.wav2lipDir || savedLips?.sadtalkerDir);
  const configured = savedVideo || !!savedLips?.rhubarb;
  if (has('--no-lipsync')) {
    skip.push({ name: 'lip-sync', why: 'disabled with --no-lipsync' });
  } else if (!configured && !hasBin(rhubarb, env)) {
    skip.push({ name: 'lip-sync', why: `rhubarb not on PATH, and no talking head set up — ${SETUP_HINT}` });
  } else {
    run.push({
      name: 'lipsync',
      tag: 'lips',
      entry: CLI,
      // every setting comes from lipsync.json; Veo, the one that spends
      // money, only when `setup face --veo` asked for it there
      args: ['lipsync', '--port', lipPort, ...(deckLanguage ? ['--lang', deckLanguage] : [])],
      url: `http://127.0.0.1:${lipPort}`,
    });
  }

  return { deck, run, skip, agents: detectAgents({ env, hasBin }).map((a) => a.name) };
}

/**
 * Should author OFFER the tts setup wizard instead of just printing the skip
 * line? Only when the skip is the fixable kind — no engine configured, no
 * project to run the default cloud engine with — never when a flag chose the
 * outcome (--no-tts, an unknown engine, a malformed --project: the user's
 * hand is on the wheel, and the skip line already names the fix).
 */
/** The voice is skipped only for want of a model, and we know how to fetch it. */
/** The banner's agents row when none is installed: what A would run, and where the list is. */
export const noAgentRow = (roster = AGENTS) =>
  `none on PATH (${roster.slice(0, 3).map((a) => a.name).join(', ')}, … ${roster.length} known) · decklight doctor says how to install one`;

export const voiceModelOffer = (plan) => {
  const s = plan.skip.find((x) => x.name === 'voice');
  return s?.download ? s : null;
};

export const voiceSetupOffer = (plan) => {
  const s = plan.skip.find((x) => x.name === 'voice');
  return s && /needs a GCP project/.test(s.why) ? s : null;
};

// inGitRepo lives in git.mjs now; re-exported so importers (and the tests) keep
// finding it where dev grew it.
export { inGitRepo } from './git.mjs';
import { inGitRepo } from './git.mjs';

const COLORS = { deck: '\x1b[36m', voice: '\x1b[35m', lips: '\x1b[33m' };
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

export async function openMain(args) {
  // --no-trust: the same command, the same server, in no-trust mode
  // (PRESENTING). A .decklight container is without trust by nature — there is
  // nothing in it to edit in place — so naming one is the same as the flag.
  // It runs in THIS process: no-trust mode starts no bridge (a deck you were
  // handed does not get a voice engine beside it), so there is nothing for a
  // supervising parent to own, and the one thing the mode prints — the
  // ingredients label — belongs on a bare terminal, not under a banner.
  const named = args.find((a) => !a.startsWith('-') && /\.decklight$/i.test(a));
  const noTrust = args.includes('--no-trust') || Boolean(named);
  if (noTrust && args.includes('--help')) return (await import('./edit.mjs')).editMain(args.includes('--no-trust') ? args : [...args, '--no-trust']);
  if (args.includes('--help') || args.includes('-h')) { console.log(args.includes('--all') ? USAGE_ALL : USAGE); return; }
  // a voice, lip-sync or Veo flag from before they were saved settings: say where it went
  const moved = movedFlagLines(args);
  if (moved.length) {
    console.error(`decklight <deck> no longer takes these; set them once and every deck uses them:\n${moved.join('\n')}`);
    return 1;
  }

  let plan = planServices({ args, saved: loadTtsConfig(), lipsync: loadLipsyncConfig(), deckLanguage: langOfDeck(args) });
  let deck = plan.deck;
  if (!deck) {
    console.error('decklight needs a deck: decklight <deck.html>\n');
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  // A git URL: clone it (or open the clone already here), find the deck in
  // it, and carry on as `decklight <that path>` — in a repository, so
  // `--git` is a fact rather than a question.
  const { opt } = argReader(args);
  let got = null;
  try { got = deckFromUrl(deck, { branch: opt('--branch'), into: opt('--into') }); } catch (e) {
    console.error(`decklight: ${e.message}`);
    process.exitCode = 1;
    return;
  }
  if (got) {
    // The clone becomes the working directory. The edit server keeps its
    // git in `process.cwd()` — so does every bridge it starts — and without
    // this, `--git` created a fresh repository in the directory `open` was
    // run from, with the clone nested inside it.
    process.chdir(got.dir);
    const local = relative(got.dir, got.deckPath);
    args = args.map((a) => (a === deck ? local : a)).filter((a, i, all) => !(a === '--branch' || a === '--into' || all[i - 1] === '--branch' || all[i - 1] === '--into'));
    // no-trust mode never commits the deck; the clone's git is what H reads
    if (!noTrust && !args.includes('--no-git') && !args.includes('--git')) args.push('--git');
    // and the server knows it is somebody else's folder: an agent's first run
    // in it asks the user first (PRESENTING_EDITING, agents)
    if (!args.includes('--cloned')) args.push('--cloned');
    deck = local;
    plan = planServices({ args, saved: loadTtsConfig(), lipsync: loadLipsyncConfig(), deckLanguage: langOfDeck(args) });
  }
  // no-trust mode names a missing deck itself, the same way for a file, a
  // container and a --check
  if (!noTrust && !existsSync(deck)) {
    console.error(`decklight: no such deck: ${deck}`);
    process.exitCode = 1;
    return;
  }
  // ── script in the deck: trust its source, or not (PRESENTING) ───────
  // The ingredients label runs first, as it always did under --no-trust, and
  // decides nothing: a deck with nothing to account for opens in write mode
  // (that is your own deck, and any deck that is data); one that runs code of
  // its own names it and asks. The answer is yours, because the label cannot
  // tell your script from a stranger's — only you know where the file came
  // from. Yes is remembered against the bytes of that code (cli/trust.mjs), so
  // the question is asked once per script, not once per start; no is
  // without trust, strict. Off a terminal nobody can answer, and no trust is the
  // answer that costs nothing: --trust says yes on the command line.
  let untrusted = false;
  if (!noTrust) {
    // the real path, so a deck under a symlinked folder (/var → /private/var on a Mac) is one deck
    let deckPath = resolvePath(deck);
    try { deckPath = realpathSync(deckPath); } catch { /* resolved is as good as it gets */ }
    const html = readFileSync(deckPath, 'utf8');
    const report = auditDeck(html, { deckPath });
    const findings = report.counts.unaccounted + report.counts.handlers;
    if (findings) {
      const hash = scriptHash(html, report);
      const trustFlag = args.includes('--trust');
      if (isTrusted(deckPath, hash)) {
        console.log(`  script: ${findings} finding${findings === 1 ? '' : 's'} in this deck, trusted before — write mode`);
      } else if (trustFlag) {
        remember(deckPath, hash);
        console.log(`  script: ${findings} finding${findings === 1 ? '' : 's'} in this deck, trusted (--trust) — write mode, remembered until the script changes`);
      } else {
        const Y = process.stdout.isTTY ? '\x1b[33m' : '', R = process.stdout.isTTY ? '\x1b[0m' : '';
        // code standing where the runtime goes is named for what it is, not as a version to upgrade
        const imposter = report.unaccounted.some((b) => b.claims);
        console.log(`${Y}  ${imposter ? 'this deck carries code that is not decklight\'s, in place of its runtime' : 'this deck runs code that is not the runtime'}:${R}`);
        for (const line of formatLabel(report, { indent: '' })) {
          // the findings, and the counts that are not zero — the zero lines are the label's, not the question's
          if (/^\s+line\s+\d+/.test(line) || /^\s*[1-9]\d* (unaccounted|inline|executable)/.test(line)) console.log(`${Y}  ${line.trim().replace(' — this file runs code that is not the runtime:', ':')}${R}`);
        }
        if (process.stdin.isTTY && process.stdout.isTTY) {
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          let answer = '';
          try { answer = await rl.question(`${Y}  do you trust where this deck came from? yes opens it in write mode, and is remembered until its script changes; no opens it without trust [y/N] ${R}`); }
          finally { rl.close(); }
          if (/^y/i.test(answer.trim())) {
            remember(deckPath, hash);
            console.log('  trusted — write mode; decklight trust forget <deck> takes it back');
          } else {
            untrusted = true;
            console.log('  not trusted — without trust, with what could not be accounted for stripped (--trust next time says otherwise)');
          }
        } else {
          untrusted = true;
          console.log('  no terminal to ask on — opening without trust; --trust opens it in write mode');
        }
      }
    }
  }
  if (noTrust || untrusted) {
    if (named && !args.includes('--no-trust')) {
      console.log('  a .decklight container is opened without trust by nature: nothing in it can be edited in place');
    }
    if (!args.includes('--no-trust')) args = [...args, '--no-trust'];
    // The server, here. A number back is an exit code (--check, a refusal);
    // the server object means it is listening and Ctrl-C is the way out.
    const out = await (await import('./edit.mjs')).editMain(args);
    return typeof out === 'number' ? out : 0;
  }

  // A skill older than this install, on this machine: offer to bring it up
  // to date, here, where the banner would otherwise only name it. Write mode
  // only, like the banner's row, and only on a terminal.
  if (process.stdin.isTTY && process.stdout.isTTY) await offerSkillRefresh();

  // No repo, no flag: offer one. A repo is where the regular autocommits go —
  // the durable record behind the player's fast undo/redo loop. Only a TTY
  // can be asked; headless runs stay git-less until --git says otherwise.
  if (!args.includes('--git') && !args.includes('--no-git') && !inGitRepo(process.cwd())) {
    if (process.stdin.isTTY && process.stdout.isTTY) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = await rl.question('  no git repository here — create one so every version of the deck is kept? [Y/n] ');
      const yes = !/^n/i.test(answer.trim());
      args = [...args, yes ? '--git' : '--no-git'];
      // No follow-up about WHEN to commit: one per agent edit, and on K, is
      // already the default (resolveGitMode), so the question it used to ask
      // could only offer what was on. Init says so in a line; --git-mode
      // timer is the way to the plain cadence.
      rl.close();
      plan = planServices({ args, saved: loadTtsConfig(), lipsync: loadLipsyncConfig(), deckLanguage: langOfDeck(args) });
    } else {
      console.log('  git: no repository here — pass --git to create one and keep every version of the deck');
    }
  }
  // The voice asks nothing at startup (ROADMAP section 1). A piper model to
  // download or an engine to configure is named in the banner's skip row,
  // with the one command that does it (`decklight setup voice`), and the
  // deck's V panel says the same when the voice is not there. It used to ask
  // two questions here, between the trust question and the deck, on every
  // open of a machine with no voice set up.
  // The edit port might already be held — often an earlier decklight session
  // left running. Resolved here, with author's OWN stdin, because the edit
  // child below is spawned with its stdin piped (not a terminal) and could
  // never ask on its own.
  const editSvc = plan.run.find((s) => s.name === 'edit');
  let portRow = null;   // the edit port was taken: a banner row says by whom and where this one went
  if (editSvc) {
    const portIdx = editSvc.args.indexOf('--port');
    const editPort = Number(editSvc.args[portIdx + 1]);
    if (await isPortOpen(editPort)) {
      const askTty = process.stdin.isTTY && process.stdout.isTTY;
      let rl;
      const ask = askTty ? (q) => (rl ??= createInterface({ input: process.stdin, output: process.stdout })).question(q) : undefined;
      // How it ended is a banner row (`! port  8788 has another decklight
      // editing "deck.html" — this one is on 8790`), in the banner's own
      // shape and place, rather than two loose lines above it. The question
      // itself still prints live, since it is asked live.
      const freshPort = await resolvePortConflict(editPort, {
        ask, log: console.log,
        outcome: (o) => { portRow = { text: describePortOutcome(o), mark: 'warn' }; },
      });
      rl?.close();
      editSvc.args[portIdx + 1] = String(freshPort);
      editSvc.url = `http://127.0.0.1:${freshPort}/${deck}`;
      // Kept the port: the session that held it was taken over. Its edit
      // server is gone, but its bridges are still on their way out (its
      // `shutdown` gives them up to 500 ms), so wait for their ports before
      // deciding who holds them, or this session's own bridge moves off a
      // port that is about to be free and blames "another program" (#810).
      if (freshPort === editPort) await waitForBridgePorts(plan);
    }
  }
  // A bridge moved off a stranger's port: a row on the bridge's own line
  // (joined with what the bridge then reports from the port it took).
  const movedRows = (await moveBridgesOffStrangers(plan)).map((line) => {
    const m = /^(voice|lip-sync): (.*)$/.exec(line);
    return m ? { key: m[1] === 'voice' ? 'voice' : 'lips', text: m[2] } : { key: 'port', text: line };
  });
  const { run, skip, agents } = plan;

  const tty = process.stdout.isTTY;
  const paint = (tag) => (tty ? `${COLORS[tag] ?? ''}${tag.padEnd(5)}${RESET}` : `${tag.padEnd(5)}`);
  const note = (s) => (tty ? `${DIM}${s}${RESET}` : s);

  const children = new Map();
  let shuttingDown = false;

  // ── the startup banner ────────────────────────────────────────────────────
  // Children report a row and `open` prints all of them at once, so the URL is
  // last no matter which server woke up first (cli/banner.mjs says why).
  //
  // WHEN to print is the only hard part. Waiting for every service is wrong —
  // one that never comes up would hold the URL hostage — and printing on the
  // first fact is wrong too, since the rest arrive milliseconds later. So:
  // settle after a short quiet gap, with a hard cap in case a child is slow or
  // silent. The review check is the late one on purpose (edit.mjs fires it
  // detached, after listening), and GRACE is sized for it; if it misses, it
  // prints under the banner as its own row rather than delaying the URL.
  // The cap is generous because it is the LAST resort, not the schedule: in the
  // normal case every service reports and the banner goes out on the grace
  // timer, well inside a second. The cap only matters when a child is silent,
  // and then waiting is the right thing anyway — that row is missing from the
  // banner either way, and a fast wrong banner is not better than a slow right
  // one by four seconds.
  const BANNER_CAP_MS = 5000;
  const BANNER_GRACE_MS = 350;
  const banner = {
    done: false, held: [], rows: new Map(),
    url: editSvc?.url ?? null, keys: null, timer: null, start: Date.now(),
    // Who still owes us a row. The voice bridge enumerates the machine's
    // voices before it can say what it is, which takes longer than any grace
    // window worth having — so the banner waits on NAMES, not on a clock.
    waiting: new Set(run.map((svc) => svc.tag)),
  };
  // which child reports the deck's URL, and whether it has yet (see settle)
  const urlTag = editSvc?.tag ?? null;
  let urlReported = false;
  if (portRow) banner.rows.set('port', portRow);
  for (const r of movedRows) banner.rows.set(r.key, { text: r.text, mark: 'warn' });

  /**
   * A line from `open` itself. Held while the banner is still being assembled,
   * so nothing — an error included — can land above the URL; printed straight
   * away once it is out.
   */
  function say(line) {
    // Never a caller's choice. It was one, and the caller that passed its own
    // answer got it wrong in the one case that mattered: the LAST service to
    // exit computed "nobody is waiting" and printed straight away, while the
    // flush timer it had just armed was still mid-flight — so its line landed
    // above the banner it was supposed to sit under.
    if (banner.done) process.stderr.write(`${line}\n`);
    else banner.held.push(line);
  }

  function flushBanner({ force = false } = {}) {
    if (banner.done) return;
    // Not before the deck server has said where it listens, the cap included:
    // the url `open` planned is not one that answers yet — and with --port 0
    // it never is. A slow git setup ahead of the listen (seconds on Windows
    // CI) used to put http://127.0.0.1:0/ on the banner. Its exit forces it.
    if (!force && urlTag && !urlReported) {
      clearTimeout(banner.timer);
      banner.timer = setTimeout(flushBanner, 250);
      banner.timer.unref?.();
      return;
    }
    banner.done = true;
    clearTimeout(banner.timer);
    // Held output goes FIRST, and the banner closes. Everything in here is a
    // child explaining itself — a bridge saying why it stood aside, a service
    // saying why it exited — and an explanation belongs before the summary it
    // explains. It also keeps the promise that matters: whatever was said on
    // the way up, the deck's url is still the last line on screen.
    for (const l of banner.held) process.stdout.write(`${l}\n`);
    banner.held.length = 0;
    if (banner.url) {
      const rows = [...banner.rows].map(([key, row]) => ({ key, ...row }));
      // the deck's name on a line of its own is for debugging: the url says it
      const header = process.env.DECKLIGHT_DEBUG ? deck : undefined;
      for (const l of renderBanner({ deck: header, url: banner.url, keys: banner.keys, rows, color: tty })) {
        process.stdout.write(`${l}\n`);
      }
      // after the banner, so the URL is on screen before the browser takes the
      // focus — and a machine that cannot launch one gets its dim line here
      if (args.includes('--open')) openUrl(banner.url, { what: 'the deck' }).catch(() => {});
    }
  }

  /**
   * A service has said its piece. Print once nobody is still owed, and keep a
   * short grace after that for the genuinely late — the review check fires
   * detached, after the deck server is already listening.
   */
  function settle(tag, { exited = false } = {}) {
    // The deck server owes the URL, the one line the banner exists for. A row
    // it reports first (`git`, set up before it listens) does not settle it:
    // on a slow machine the grace timer then printed the PLANNED url — :0 for
    // --port 0 — before the real one arrived (windows CI, clone-deck test).
    if (tag === urlTag && !urlReported && !exited) return;
    banner.waiting.delete(tag);
    const delay = nextFlushDelay({
      waiting: banner.waiting.size,
      elapsed: Date.now() - banner.start,
      cap: BANNER_CAP_MS,
      grace: BANNER_GRACE_MS,
    });
    if (delay === null) return;
    clearTimeout(banner.timer);
    banner.timer = setTimeout(flushBanner, delay);
    banner.timer.unref?.();
  }

  function collect(tag, fact) {
    if (fact.url) { banner.url = fact.url; if (tag === urlTag) urlReported = true; }
    if (fact.keys) banner.keys = fact.keys;
    if (!fact.key || !fact.text) { if (fact.url) settle(tag); return; }
    if (banner.done) {
      // Arrived after the banner went out — still worth saying, in the shape
      // it would have had, rather than swallowed for being late.
      process.stdout.write(`${bannerRow(fact, { color: tty })}\n`);
      return;
    }
    // Two facts can share a key — `git` is both "snapshots on decklight/wip" and
    // "subjects by claude", reported by different parts of the child.
    // They join into one row rather than the later one erasing the earlier.
    // A warning in either makes the joined row a warning.
    const had = banner.rows.get(fact.key);
    const text = had && had.text !== fact.text ? `${had.text} · ${fact.text}` : fact.text;
    const mark = had?.mark === 'warn' || fact.mark === 'warn' ? 'warn' : (fact.mark ?? had?.mark);
    banner.rows.set(fact.key, { text, mark });
    settle(tag);
  }
  // Even if no child ever reports, the URL must still appear.
  banner.timer = setTimeout(flushBanner, BANNER_CAP_MS);
  banner.timer.unref?.();

  // Children write their own startup/progress lines; prefix each so three
  // servers in one terminal stay readable.
  const pipe = (stream, tag, out) => {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        // A startup FACT is for the banner, never for the terminal — it is the
        // child saying "here is my row", not "here is a line to show someone".
        const fact = parseReady(line);
        if (fact) { collect(tag, fact); continue; }
        // Anything else is ordinary output. Before the banner it is held back
        // so nothing lands above the URL; after, it streams as it always did.
        if (!banner.done) banner.held.push(`${paint(tag)} ${line}`);
        else out.write(`${paint(tag)} ${line}\n`);
      }
    });
  };

  // One session for the run (cli/session.mjs, SPEC PRESENTING_VOICE): the deck
  // server writes it into the page and asks for it back, and the bridges ask
  // the deck server's proxy for the same one. Handed over in the environment.
  const runSession = mintSession();
  for (const svc of run) {
    // stdin is a pipe `open` never writes to — it is the leash (see supervise.mjs).
    // Holding it open is what tells the child we are still here; losing it is
    // how the child finds out we are not, even when we were SIGKILLed and
    // never reached shutdown() below.
    const child = spawn(process.execPath, [svc.entry, ...svc.args], {
      stdio: ['pipe', 'pipe', 'pipe'],
      // DECKLIGHT_BANNER is how a child knows its startup lines belong to
      // somebody else's banner. Unset — `decklight edit`, `decklight tts` run
      // straight — and it prints exactly what it always printed.
      env: { ...leashEnv(), DECKLIGHT_BANNER: '1', [SESSION_ENV]: runSession },
    });
    children.set(svc.name, child);
    pipe(child.stdout, svc.tag, process.stdout);
    pipe(child.stderr, svc.tag, process.stderr);

    child.on('exit', (code) => {
      children.delete(svc.name);
      if (shuttingDown) return;
      // It owes no row now — a dead process is never going to report one, and
      // the banner must not sit on the URL waiting for it. This is the common
      // case, not a pathological one: a voice bridge that stands aside because
      // another already serves its port exits 0, seconds into startup.
      if (svc.name === 'edit') {
        // the deck server is the one service `open` cannot run without
        say(`${paint(svc.tag)} exited (${code}) — stopping decklight`);
        flushBanner({ force: true });
        shutdown(code ?? 1);
      } else {
        // A bridge that stood aside because its port already has one exits 0
        // on purpose, and its row says so (✓ voice  the say voice bridge is
        // already on :8787 — using it): nothing to add. Anything else is a
        // red row in the banner's own shape, not a loose line above it.
        if (!(code === 0 && banner.rows.has(svc.tag))) {
          const row = { text: `exited (${code}) — carrying on without it; the deck degrades on its own`, mark: 'fail' };
          if (banner.done) process.stderr.write(`${bannerRow({ key: svc.tag, ...row }, { color: tty })}\n`);
          else banner.rows.set(svc.tag, row);
        }
        settle(svc.tag, { exited: true });   // settle() does the delete and the "is anyone left" itself
      }
    });
  }

  // author's own facts join the children's rather than printing above them.
  // `Ctrl-C stops everything` is gone: the banner's key line already says it,
  // and saying it twice was most of why this block read as a wall.
  if (skip.length) banner.rows.set('skipped', { text: skip.map((s) => `${s.name} — ${s.why}`).join(' · ') });
  // Only when there are none — otherwise the edit child names them, and its
  // row (which knows which is preferred and which is installed) wins.
  // The roster, not three names typed here: the row used to name claude, codex
  // and bob after the roster had grown to ten.
  if (!agents.length) banner.rows.set('agents', { text: noAgentRow() });

  function shutdown(code = 0) {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const child of children.values()) child.kill('SIGTERM');
    // give them a beat to close their listeners, then go
    setTimeout(() => {
      for (const child of children.values()) child.kill('SIGKILL');
      process.exit(code);
    }, 500).unref();
  }

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
}

if (isMain(import.meta.url)) {
  // openMain sets process.exitCode itself; only a throw runMain caught lands here
  if (await runMain('open', () => openMain(process.argv.slice(2))) === 1) process.exitCode = 1;
}

/**
 * A bridge's port held by something that is NOT a decklight bridge — another
 * project's dev server on 8787 is the usual case. Alone, a bridge may not move
 * (port-conflict.mjs: a file:// deck assumes its literal port). Under `open` it
 * may, and should: the deck is served by author and reaches the bridges on ITS
 * origin (/tts, /lipsync — #520), so the bridge takes the next free port that
 * no other service of this run will use, and the edit server is told where to
 * forward. A decklight bridge already on its port is left alone — the bridge
 * reuses it itself. Mutates `plan`; returns one line per move, to print.
 */
/**
 * The skill, offered up to date at startup (PRESENTING).
 *
 * The banner names a project skill older than this install and says to run
 * `decklight skills`; an agent reading it reads an old contract. A row that
 * only names the fix is a fix nobody runs, and the moment you are already
 * at the terminal is the moment to make it one key: the stale files are
 * listed, project and global alike (`staleSkills`), and ⏎ refreshes them
 * with the same writers as the command. **No is remembered for this
 * version** (`skill-prompt-declined` in the config home): the question
 * comes back when decklight does, never at the next start.
 *
 * `ask` answers the question (a terminal by default); `log` prints. Nothing
 * is asked, and nothing printed, when every skill is current or none is
 * installed.
 */
export async function offerSkillRefresh({
  dir = process.cwd(), env = process.env,
  ask = null, log = console.log,
} = {}) {
  const stale = staleSkills({ dir, env });
  if (!stale.length) return { stale, refreshed: false };
  const declinedAt = resolvePath(configHome(env), 'skill-prompt-declined');
  let declined = '';
  try { declined = readFileSync(declinedAt, 'utf8').trim(); } catch { /* never declined */ }
  if (declined === PKG.version) return { stale, refreshed: false, declined: true };
  const named = stale.map((s) => `${displayPath(s.file)} ${s.version ? `v${s.version}` : 'before 0.9.0'}`).join(', ');
  log(`  skill: ${named} — older than this install (${PKG.version}): an agent reads an old contract`);
  let answer = '';
  if (ask) answer = await ask('  update it now? [Y/n] ');
  else {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { answer = await rl.question('  update it now? [Y/n] '); } finally { rl.close(); }
  }
  if (/^n/i.test(String(answer).trim())) {
    try {
      mkdirSync(configHome(env), { recursive: true });
      writeFileSync(declinedAt, PKG.version + '\n');
    } catch { /* not remembered: asked again next start */ }
    log(`  kept as it is — ${selfCommand()} skills refreshes it; not asked again for ${PKG.version}`);
    return { stale, refreshed: false };
  }
  const written = refreshSkills(stale, { dir, env });
  log(`  installed the Decklight skill (v${PKG.version})`);
  for (const w of written) log(`    ${w}`);
  return { stale, refreshed: true, written };
}

const nap = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * After a takeover, wait for the bridge ports this run is about to use to
 * close: the killed session's bridges sit on the same default ports and are
 * still exiting when its edit port frees up. Bounded (about 3 s in all) and
 * silent: a port still open at the end is left to `moveBridgesOffStrangers`,
 * which says who holds it. A holder `lsof` names as something other than node
 * is a real stranger, not a bridge on its way out, so the wait stops there.
 * Returns the ports still open.
 */
export async function waitForBridgePorts(plan, {
  isOpen = isPortOpen, stranger = identifyStranger, sleep = nap, timeoutMs = 3000, stepMs = 100,
} = {}) {
  const ports = plan.run
    .filter((s) => (s.name === 'tts' || s.name === 'lipsync') && s.args.includes('--port'))
    .map((s) => Number(s.args[s.args.indexOf('--port') + 1]));
  const open = new Set();
  for (const port of ports) if (await isOpen(port)) open.add(port);
  const waiting = new Set(open);   // open, and possibly a bridge on its way out
  for (let waited = 0; waiting.size && waited < timeoutMs; waited += stepMs) {
    for (const port of waiting) {
      const who = stranger(port);
      if (who && !/^node/i.test(who.command)) waiting.delete(port);
    }
    if (!waiting.size) break;
    await sleep(stepMs);
    for (const port of [...waiting]) if (!(await isOpen(port))) { waiting.delete(port); open.delete(port); }
  }
  return ports.filter((p) => open.has(p));
}

export async function moveBridgesOffStrangers(plan, {
  isOpen = isPortOpen, isBridge = identifyBridge, bindable = canBind, stranger = identifyStranger,
  sleep = nap, reprobes = 5, reprobeMs = 100,
} = {}) {
  const lines = [];
  const editSvc = plan.run.find((s) => s.name === 'edit');
  if (!editSvc) return lines;
  const portOf = (svc) => Number(svc.args[svc.args.indexOf('--port') + 1]);
  // every port this run will listen on — a moved bridge must not land on the
  // next one's (8787 held → not 8788, the edit server's, nor 8789, lip-sync's)
  const spoken = new Set(plan.run.filter((s) => s.args.includes('--port')).map(portOf));
  const freeFrom = async (port) => {
    for (let p = port; p < port + 64 && p <= 65535; p++) if (!spoken.has(p) && await bindable(p)) return p;
    return null;
  };
  for (const [name, flag] of [['tts', '--tts-port'], ['lipsync', '--lipsync-port']]) {
    const svc = plan.run.find((s) => s.name === name);
    if (!svc) continue;
    const at = svc.args.indexOf('--port');
    const port = Number(svc.args[at + 1]);
    if (!(await isOpen(port))) continue;
    // ours only if it is the SAME kind: a voice bridge that moved to 8789 is
    // not the lip-sync bridge, and "reusing" it would send /lipsync to /tts
    let there = await isBridge(port);
    let who = there ? null : stranger(port);
    // Open, yet nobody answers and lsof names no listener: a bridge exiting,
    // or a socket closing. Ask again for a moment before calling it a
    // stranger's (#810).
    let closed = false;
    for (let i = 0; !there && !who && i < reprobes; i++) {
      await sleep(reprobeMs);
      if (!(await isOpen(port))) { closed = true; break; }
      there = await isBridge(port);
      who = there ? null : stranger(port);
    }
    if (closed) continue;
    const sameKind = there && (name === 'tts' ? typeof there.engine === 'string' : typeof there.engines === 'object');
    if (sameKind) continue;
    const fresh = await freeFrom(port + 1);
    if (!fresh) continue;   // nothing free nearby: the bridge refuses with its own message, as before
    spoken.add(fresh);
    svc.args[at + 1] = String(fresh);
    svc.url = `http://127.0.0.1:${fresh}`;
    const e = editSvc.args.indexOf(flag);
    if (e >= 0) editSvc.args[e + 1] = String(fresh); else editSvc.args.push(flag, String(fresh));
    const label = name === 'tts' ? 'voice' : 'lip-sync';
    const tail = `so the bridge takes ${fresh}; the deck reaches it through this server`;
    // "not decklight" only when something was actually named; an unnamed
    // holder is said to be unnamed, not asserted to be somebody else's
    if (!there && !who) lines.push(`${label}: port ${port} is held by a process decklight could not identify, ${tail}`);
    else lines.push(`${label}: port ${port} is held by ${there ? there.name ?? 'another decklight bridge' : `${who.command} (pid ${who.pid})`}`
      + ` — ${there ? 'not this bridge' : 'not decklight'} — ${tail}`);
  }
  return lines;
}
