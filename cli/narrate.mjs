// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * decklight narrate — put the deck's narration into a folder beside it.
 *
 *   decklight narrate <deck.html> [--engine E] [--voice V] [--format F] [--slides a-b] [--dir NAME]
 *   decklight narrate <deck.html> --mic [--slides a-b] [--dir NAME] [--port N] [--remote] [--no-open]
 *   decklight narrate <deck.html> --face [--video] [--dir NAME]
 *
 * One command for the two ways a deck gets a recorded voice: an engine reads
 * the notes (what `decklight voiceover` did), or you do, into the microphone,
 * one [click] beat at a time (what `decklight record` did). Both write the
 * same files into the same folder, the deck's own `narration.files` or
 * `voiceover/`, and both refresh only `--slides` when asked. They were two
 * commands with two spellings of the folder (`-o PATH` and `--dir NAME`) and
 * a help that had to say which one was not `cast` (ROADMAP section 4).
 *
 * The implementations stay where they were: tools/voiceover.mjs (spawned: it
 * parses its argv at load) and cli/record.mjs. This is the grammar in front.
 * `video --voiceover` stays a flag of `video`, and `enhance` rewrites the
 * script rather than voicing it, so neither is here.
 *
 * `--face` is the third: the narration already in the folder gets the
 * character's lip-sync (tools/lipsync.mjs, which had no command). It never
 * voices anything, so a take recorded at the microphone cannot be replaced by
 * an engine on the way to getting a face; voice first, then `--face`.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { firstPositional, isMain } from '../tools/args.mjs';
import { deckLang } from '../tools/deck-html.mjs';
import { updateTrackFace } from '../tools/face-clip.mjs';
import { deckFamily, ownsTrack, readManifest, defaultTrackDir } from '../tools/deck-family.mjs';
import { runMain, wrongRecorder } from './util.mjs';
import { configuredTrackDirs } from './edit.mjs';

const VOICEOVER = fileURLToPath(new URL('../tools/voiceover.mjs', import.meta.url));
const LIPSYNC = fileURLToPath(new URL('../tools/lipsync.mjs', import.meta.url));
// the flags either side takes a value for, so the deck is found past them
const VALUE_FLAGS = new Set(['-o', '--dir', '--only', '--engine', '--voice', '--style', '--data-dir', '--project',
  '--format', '--slides', '--beats', '--countdown', '--takes', '--port', '--model', '--lang', '--location', '--tts-format', '--tts-stability',
  '--face-key', '--rhubarb', '--portrait', '--python', '--wav2lip-dir', '--wav2lip-ckpt', '--sadtalker-dir',
  '--veo-project', '--veo-location', '--veo-model', '--veo-seconds', '--veo-prompt', '--veo-face-y']);

export const USAGE = `usage: decklight narrate <deck.html> [--mic] [--slides a-b] [--dir NAME] …

  writes the deck's narration into a folder beside it: one slide-NN file per
  slide and one per [click] beat, which the deck then plays

  an engine reads the notes                       (the default)
    --engine E   piper (local, free) · chirp · gemini · elevenlabs · a native voice
    --voice V    the engine's voice name
    --format F   m4a (a new track's default) · wav · mp3
    --reuse-text, --keep-wav, --no-cache          (decklight narrate <deck> --help --engine)
    a deck with a 2D character gets the lip-sync of what was voiced too (--no-face: not)
    EXAMPLE: decklight narrate talk.html --engine chirp --voice Achernar

  you read the notes, into the microphone
    --mic        serves the deck on http://127.0.0.1 (a microphone needs it) and
                 opens it with the recorder up; → ends a beat and reveals the
                 next build, so your voice paces the deck as it will be presented
    --beats k-l  with --slides N: only these beats of slide N; the others are kept
    --takes slide|beat  one take per slide (→ cuts a beat and keeps going), or per beat
    --countdown N  seconds of count-in before each take, 0 for none
    --remote     the phone remote too: its next ends a beat, its retake redoes one,
                 so no keystroke gets into the take
    --camera     film your face too, beat by beat; the deck and decklight video show it
    --port N, --no-open
    EXAMPLE: decklight narrate talk.html --mic

  remove a screen colour from a recorded camera track
    --face-key auto|green|blue|'#rrggbb'|off   apply or remove the key across the track
    --dir NAME   choose the track when the deck has several recordings

  either way, an engine or the microphone
    --slides a-b only these slides; every other slide's files are left alone
    --dir NAME   the folder, relative to the deck
                 [an engine: its narration.files, else voiceover · --mic: voices/me]

  the character mouths what is already there                (--face)
    --face       lip-sync for every slide and [click] beat in the folder, which the
                 character plays with no bridge running; voices nothing, so voice first
    --video      a talking-head clip per slide too (SadTalker or Wav2Lip, slow)
    uses what decklight setup face saved: rhubarb, the portrait, the engine, Veo
    --rhubarb, --portrait NAME|FILE, --engine sadtalker|wav2lip, --no-veo   for this run only
    --dir NAME   only this folder  [every one the deck's narration.files names]
    EXAMPLE: decklight narrate talk.html --face

  a deck in several voices (narration.voices)
    the joined track, voices/dialogue: each beat copied from its voice's recording
    or voiced by its AI voice, rebuilt only where the words, voice or take moved
    --only ID    only the beats this voice of the deck says; the rest stand
    a 2D character, the deck's or a voice's, gets its lip-sync too (--no-face: not)
    EXAMPLE: decklight narrate talk.html --only batchy

  is the narration still the notes?                        (--check)
    --check      every track beside the deck, slide by slide: in step, the words
                 changed, or (your own voice) only the [click] split moved, which
                 a recording cannot follow; each with the command that fixes it.
                 An engine's clips far longer or shorter than their text runs are
                 listed as worth a listen. Exits 1 when something is out of step
    --dir NAME   only this folder
    a deck in several voices is checked voice by voice: who performs each, the
    beats not recorded or out of date and why; --only ID for one voice
    --realign    a track whose recordings are only in the wrong place (slides
                 inserted, moved or deleted outside decklight's own slide ops) is
                 moved back onto the slides they were read from; nothing is
                 deleted, and a rename onto a file outside the plan stops it
    EXAMPLE: decklight narrate talk.html --check

  the deck plays the folder back with
    narration: { files: '<dir>', segments: true }            (wav: ext: 'wav')
`;

/**
 * The argv for the side that does the work. Pure, so the folder translation
 * (`--dir NAME` relative to the deck, `-o PATH` from here) is testable.
 */
export function narratePlan(argv = [], cwd = process.cwd()) {
  const mic = argv.includes('--mic');
  const args = argv.filter((a) => a !== '--mic');
  const deck = firstPositional(args, VALUE_FLAGS);
  const deckDir = deck ? dirname(resolve(cwd, deck)) : cwd;
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--dir' || a === '-o') {
      const v = args[++i];
      if (v === undefined) { out.push(a); continue; }
      const abs = isAbsolute(v) ? v : (a === '--dir' ? join(deckDir, v) : resolve(cwd, v));
      // the recorder names its folder relative to the deck; the synthesizer takes a path
      if (mic) out.push('--dir', relative(deckDir, abs) || '.');
      else out.push('-o', abs);
      continue;
    }
    out.push(a);
  }
  return { mic, deck, args: out };
}

/** Audio a track folder holds: `slide-NN.wav|m4a`, the whole slide or one beat. */
const hasAudio = (dir) => existsSync(dir) && readdirSync(dir).some((f) => /^slide-\d+(?:-\d+)?\.(wav|m4a)$/.test(f));

/**
 * The folders `--face` cuts sidecars into: `--dir NAME`, else every local
 * folder the deck's `narration.files` names, else `voiceover/`. A folder
 * without audio is skipped, but only when the deck chose it; one named by
 * `--dir` that has nothing in it is the caller's mistake and is reported.
 */
export function faceFolders(deckPath, html, dirArg) {
  const deckDir = dirname(resolve(deckPath));
  if (dirArg) return [resolve(deckDir, dirArg)];
  const named = configuredTrackDirs(html).filter((d) => !/^[a-z][a-z0-9+.-]*:/i.test(d));
  const dirs = (named.length ? named : [defaultTrackDir(resolve(deckPath))]).map((d) => resolve(deckDir, d));
  return [...new Set(dirs)].filter(hasAudio);
}

/**
 * `--face`: the deck's narration folders, each through tools/lipsync.mjs.
 * `--slides` is refused rather than ignored: the batch is incremental by
 * audio hash, so a rerun already touches only what changed.
 */
function faceMain(plan, argv) {
  if (plan.mic) { console.error('decklight narrate: --face gives a recorded track its lip-sync; record it first (--mic), then run --face'); return 2; }
  if (argv.includes('--slides')) { console.error('decklight narrate: --face takes no --slides; a rerun only redoes the slides whose audio changed'); return 2; }
  if (!plan.deck || !existsSync(plan.deck)) { console.error(`decklight narrate: ${plan.deck ? `no deck at ${plan.deck}` : 'name the deck'}`); return 1; }
  const html = readFileSync(plan.deck, 'utf8');
  const dirAt = argv.indexOf('--dir');
  const dirArg = dirAt === -1 ? null : argv[dirAt + 1];
  const folders = faceFolders(plan.deck, html, dirArg);
  if (!folders.length || (dirArg && !hasAudio(folders[0]))) {
    console.error(`decklight narrate: no narration to give a face to${dirArg ? ` in ${dirArg}` : ''}; `
      + `voice it first: decklight narrate ${plan.deck}`);
    return 1;
  }
  // everything else passes through: the folder goes first, and the deck,
  // --face and --dir NAME are this command's, not the tool's
  const deckAt = argv.indexOf(plan.deck);
  const rest = argv.filter((a, i) => i !== deckAt && a !== '--face' && (dirAt === -1 || (i !== dirAt && i !== dirAt + 1)));
  // the deck's language picks the recogniser, unless --lang already did
  const lang = deckLang(html);
  const langArgs = lang && !rest.includes('--lang') ? ['--lang', lang] : [];
  for (const dir of folders) {
    const r = spawnSync(process.execPath, [LIPSYNC, dir, ...rest, ...langArgs], { stdio: 'inherit' });
    if (r.status !== 0) return r.status ?? 1;
  }
  return 0;
}

/**
 * The track folders beside a deck that carry a manifest: the same two levels
 * the edit server's track list walks (`voices/<voice>`), relative to the deck.
 * With `deckPath`, only that deck's: a track in the language of another file
 * of its family (`voices-fr/…` beside `talk.html`) is that file's to check.
 */
export function manifestTracks(deckDir, deckPath = null) {
  const family = deckPath ? deckFamily(deckPath) : null;
  const own = (rel) => !family || ownsTrack(family, rel, readManifest(join(deckDir, rel)));
  const out = [];
  const look = (rel) => {
    let entries;
    try { entries = readdirSync(join(deckDir, rel), { withFileTypes: true }); } catch { return []; }
    if (entries.some((e) => e.isFile() && e.name === 'manifest.json') && own(rel)) out.push(rel);
    return entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules');
  };
  for (const e of look('.')) {
    for (const k of look(e.name)) look(`${e.name}/${k.name}`);
  }
  return out.filter((d) => d !== '.');
}

/**
 * `--check` (#850): each track against the deck's notes, said per slide, with
 * the re-record line. A track recorded by hand before a manifest existed has
 * nothing to compare and is named as unchecked rather than passed.
 */
async function checkMain(plan, argv) {
  if (!plan.deck || !existsSync(plan.deck)) { console.error(`decklight narrate: ${plan.deck ? `no deck at ${plan.deck}` : 'name the deck'}`); return 1; }
  const { trackDrift, rerecordLine } = await import('../tools/narration-manifest.mjs');
  const { realignMoves, planFolder, applyPlans, trackScripts } = await import('../tools/voice-renumber.mjs');
  const { auditTrack } = await import('../tools/take-check.mjs');
  const realign = argv.includes('--realign');
  const html = readFileSync(plan.deck, 'utf8');
  const deckDir = dirname(resolve(plan.deck));
  const dirAt = argv.indexOf('--dir');
  let dirs = dirAt === -1 ? manifestTracks(deckDir, resolve(plan.deck)) : [argv[dirAt + 1]];
  let out = 0;
  // a deck in several voices (DIALOGUE) is checked voice by voice, and the
  // folders that answers for are not checked again as tracks of one voice
  const { voicesOf, checkDialogue } = await import('./narrate-dialogue.mjs');
  if (voicesOf(html) && !realign) {
    const said = checkDialogue({ deckPath: plan.deck, html, argv });
    out = said.code;
    const done = new Set(said.dirs.map((d) => resolve(deckDir, d)));
    dirs = dirs.filter((d) => !done.has(resolve(deckDir, d)));
    if (!dirs.length) return out;
  }
  if (!dirs.length) { console.log('no narration track with a manifest beside this deck — nothing to check'); return 0; }
  for (const dir of dirs) {
    let m = null;
    try { m = JSON.parse(readFileSync(join(deckDir, dir, 'manifest.json'), 'utf8')); } catch { /* reported below */ }
    if (!Array.isArray(m?.slides)) { console.log(`${dir}/  no manifest: recorded before decklight kept one, not checked`); continue; }
    const mine = m.recorder === 'mic';
    const who = mine ? 'your voice' : [m.voice, m.engine].filter(Boolean).join(' · ') || 'recorded';
    let { drift, unknown } = trackDrift(m, html);
    // only in the wrong place (#916): said, and with --realign, moved
    const { moves, said } = realignMoves(m, html, { scripts: trackScripts(join(deckDir, dir)) });
    if (moves.length && realign) {
      const plan = planFolder(deckDir, { dir, pairs: moves });
      if (plan.conflicts.length) { console.log(`${dir}/  ${said}, but ${plan.conflicts[0]} — nothing was moved`); out = 1; continue; }
      try { applyPlans(deckDir, [plan]); } catch (e) { console.log(`${dir}/  ${said}, but the move failed (${e.message}) — the folder is as it was`); out = 1; continue; }
      console.log(`${dir}/  ${said}: moved back onto their slides`);
      m = JSON.parse(readFileSync(join(deckDir, dir, 'manifest.json'), 'utf8'));
      ({ drift, unknown } = trackDrift(m, html));
    } else if (moves.length) {
      console.log(`${dir}/  ${said} — move them: decklight narrate ${plan.deck} --realign --dir ${dir}`);
    }
    const note = unknown ? ` (${unknown} slide${unknown === 1 ? '' : 's'} recorded before the script was kept: not checked)` : '';
    // an engine's takes whose length does not fit their text (#1005): a
    // repeated or dropped phrase, worth a listen; said, not failed on
    const odd = mine ? [] : auditTrack(join(deckDir, dir), m.engine);
    const listen = () => {
      if (!odd.length) return;
      console.log(`  ${odd.length} clip${odd.length === 1 ? '' : 's'} not the length ${odd.length === 1 ? 'its' : 'their'} text runs, worth a listen:`);
      for (const t of odd) console.log(`    ${t.file}: ${t.seconds.toFixed(2)} s against ~${t.expected.toFixed(2)} s`);
    };
    if (!drift.length) { console.log(`${dir}/  ${who}: in step with the notes${note}`); listen(); continue; }
    out = 1;
    // your own voice is re-recorded, an engine's track re-voiced (#919)
    console.log(`${dir}/  ${who}: ${drift.length} slide${drift.length === 1 ? '' : 's'} to ${mine ? 're-record' : 're-voice'}${note}`);
    for (const d of drift) {
      console.log(d.why === 'clicks'
        ? `  slide ${d.slide}: the [click] split moved${d.was !== d.now ? ` (${d.was} beats → ${d.now})` : ''}, the words did not`
          + (mine ? ' — a recorded beat is cut where you pressed →, so the marker alone cannot move a build' : '')
        : `  slide ${d.slide}: the notes changed since it was recorded`);
      console.log(`    ${rerecordLine(plan.deck, dir, [d.slide], { mine })}`);
    }
    listen();
  }
  return out;
}

export async function narrateMain(argv = []) {
  const wantsHelp = argv.includes('--help') || argv.includes('-h');
  if (!argv.length || (wantsHelp && !argv.includes('--engine') && !argv.includes('--mic'))) {
    console.log(USAGE);
    return argv.length ? 0 : 1;
  }
  const plan = narratePlan(argv);
  if (argv.includes('--face-key')) {
    if (!plan.deck || !existsSync(plan.deck)) { console.error('decklight narrate: name an existing deck'); return 1; }
    const index = argv.indexOf('--dir');
    const dirs = index < 0 ? manifestTracks(dirname(resolve(plan.deck)), resolve(plan.deck)) : [argv[index + 1]];
    if (dirs.length !== 1 || !dirs[0]) { console.error('decklight narrate: choose one recorded track with --dir NAME'); return 1; }
    const dir = resolve(dirname(plan.deck), dirs[0]);
    const key = argv[argv.indexOf('--face-key') + 1];
    try {
      const saved = await updateTrackFace(dir, { key });
      console.log(`${dirs[0]}: screen colour ${saved.faceKey ?? 'off'}`);
      return 0;
    } catch (e) { console.error(`decklight narrate: ${e.message}`); return 2; }
  }
  if (argv.includes('--check') || argv.includes('--realign')) return checkMain(plan, argv);
  if (argv.includes('--face')) return faceMain(plan, argv);
  // a deck in several voices is narrated into its joined track (DIALOGUE),
  // unless the run asks for one voice's track (--engine, --voice, -o, --mic)
  const dialogue = await import('./narrate-dialogue.mjs');
  if (dialogue.wantsDialogue(argv, plan.deck)) return dialogue.narrateDialogue({ deckPath: plan.deck, argv });
  if (argv.includes('--only')) {
    const several = plan.deck && existsSync(plan.deck) && dialogue.voicesOf(readFileSync(plan.deck, 'utf8'));
    console.error(several
      ? 'decklight narrate: --only builds one voice of the joined track; it does not go with --engine, --voice, -o or --mic'
      : 'decklight narrate: --only names a voice of a deck in several voices (narration.voices), and this deck lists none');
    return 2;
  }
  // a terminal script is `cast`'s, whichever way it was meant to be narrated
  const mixedUp = wrongRecorder('narrate', plan.deck);
  if (mixedUp) { console.error(mixedUp); return 2; }   // the code record and cast give it
  // an engine re-voices a slide from its notes in seconds; --beats exists
  // because reading a slide aloud again is what costs
  if (!plan.mic && argv.includes('--beats')) {
    console.error('decklight narrate: --beats re-records beats of your own voice; it goes with --mic');
    return 2;
  }
  if (plan.mic) {
    const { recordMain } = await import('./record.mjs');
    return recordMain(plan.args);
  }
  // spawned, exactly as `video --voiceover` spawns it: voiceover.mjs parses its
  // argv and exits at load. stdio inherited: its per-slide progress and cost
  // lines are the point of running it in a terminal.
  const r = spawnSync(process.execPath, [VOICEOVER, ...plan.args], { stdio: 'inherit' });
  return r.status ?? 1;
}

if (isMain(import.meta.url)) process.exitCode = await runMain('narrate', narrateMain);
