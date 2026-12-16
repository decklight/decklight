#!/usr/bin/env node
// Lip-sync generator for RECORDED narration: sidecar files for every
// slide-NN audio clip in a voiceover directory (tools/voiceover.mjs or a
// deck-recorded set — V → Save with the deck), so a deck plays back with an animated character and no
// bridge running. Fully offline, like everything else here.
//
//   node tools/lipsync.mjs <voiceover-dir> [--visemes] [--video]
//                          [--rhubarb <bin>] [--remake slide-01,slide-02-01]
//                          [--jobs N]
//                          [--engine sadtalker|wav2lip] [--portrait <img>]
//                          [--wav2lip-dir <repo> --wav2lip-ckpt <pth>]
//                          [--sadtalker-dir <repo>] [--python python3]
//
// Outputs, next to the audio they belong to (config: narration.files dir):
//   --visemes (default) — slide-NN.visemes.json  (timeline v1, via Rhubarb;
//                         without it, read from the voice: shared/mouth.mjs)
//   --video             — slide-NN.mp4           (muted talking head)
//
// Rhubarb wants WAV: slide-NN.wav is used when present (voiceover.mjs
// --keep-wav, or a set the deck recorded); otherwise the .m4a is decoded on the fly with
// ffmpeg (afconvert fallback on macOS). The transcript slide-NN.txt, when
// present, markedly improves cue accuracy. For batch video SadTalker is the
// default engine — per-slide clips are long enough that its natural head
// motion beats Wav2Lip's static pose (live mode is the reverse).
//
// `decklight narrate <deck> --face [--video]` is the command in front of this
// (cli/narrate.mjs): it finds the deck's narration folders and runs this once
// per folder. What `decklight setup face` saved (tools/lipsync-config.mjs)
// fills every flag not given: rhubarb, python, the engine checkouts, the
// first portrait, and Veo. Flags win, as they do for the live bridge.
//
// Incremental like voiceover.mjs: lipsync.json stores a hash of
// (audio bytes, tool, engine, portrait) per slide, persisted after every
// slide, so a rerun only regenerates what actually changed. Each sidecar also
// carries `audio`, the hash of the audio it was cut from (tools/viseme-match.mjs),
// so a reader can tell it from one another recording left behind (#1244): a
// sidecar whose hash is current but which is NOT this audio's (copied in, or
// written by another tool) is made again rather than kept. `--remake` names the
// stems to make whatever the state says — what `decklight video` passes for
// the sidecars it found out of step with their audio.
//
// Rhubarb is slow — minutes for a long slide — so viseme-only runs cut
// `--jobs` files at once (default: a quarter of the cores, 1–4), and each line
// says how far along the run is (`[3/12]`). A run that also renders video stays
// one file at a time: a talking head already fills the GPU.

import { readFileSync, writeFileSync, existsSync, readdirSync, rmSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join, basename } from 'node:path';
import { availableParallelism } from 'node:os';
import { createVeo, DEFAULT_PROMPT, VEO_MODELS } from './veo.mjs';
import { argReader } from './args.mjs';
import { runRhubarb, runWav2lip, runSadtalker, muteFaststart } from './lipsync-engines.mjs';
import { run, PROBE_MS, CODEC_MS } from './exec.mjs';
import { captioned, canonMarks } from '../shared/sentences.mjs';
import { loadLipsyncConfig, parsePortrait } from './lipsync-config.mjs';
import { audioStamp, visemeHash, visemeMismatch, wavDuration } from './viseme-match.mjs';
import { mouthFromFile } from './mouth-file.mjs';
import { isDialogueTrack, readTrackFile } from './dialogue-track.mjs';

const args = process.argv.slice(2);
const dirArg = args.find((a) => !a.startsWith('-'));
if (!dirArg || args.includes('--help')) {
  console.error('usage: lipsync.mjs <voiceover-dir> [--visemes] [--video] [--rhubarb bin] [--lang fr]\n'
    + '                   [--engine sadtalker|wav2lip] [--portrait img]\n'
    + '                   [--wav2lip-dir repo --wav2lip-ckpt pth] [--sadtalker-dir repo] [--python bin]');
  process.exit(dirArg ? 0 : 1);
}
const dir = resolve(dirArg);
const { opt } = argReader(args);
const doVideo = args.includes('--video');
const doVisemes = args.includes('--visemes') || !doVideo; // visemes by default
const saved = loadLipsyncConfig() ?? {};
const rhubarb = opt('--rhubarb', saved.rhubarb ?? 'rhubarb');
// the language spoken in this folder (`decklight narrate --face` passes the
// deck's own): anything but English is heard by sound, not by English words
const lang = opt('--lang');
const wav2lipDir = opt('--wav2lip-dir', saved.wav2lipDir);
const wav2lipCkpt = opt('--wav2lip-ckpt', saved.wav2lipCkpt);
const sadtalkerDir = opt('--sadtalker-dir', saved.sadtalkerDir);
// SadTalker by default (see above), unless the machine was set up for Wav2Lip only
const engine = opt('--engine', !sadtalkerDir && wav2lipDir && wav2lipCkpt ? 'wav2lip' : 'sadtalker');
// --portrait is a file, or the name of a portrait `setup face` saved; none
// given, the first saved one, which the live bridge also calls 'default'
const savedPortraits = (saved.portraits ?? []).map(parsePortrait);
const portraitArg = opt('--portrait');
const portrait = portraitArg
  ? savedPortraits.find(([name]) => name === portraitArg)?.[1] ?? resolve(portraitArg)
  : savedPortraits[0]?.[1];
const python = opt('--python', saved.python ?? 'python3');
const remake = opt('--remake') ? new Set(opt('--remake').split(',').filter(Boolean)) : null;
// A video export names the exact take it will play, even if a lossless
// intermediate with the same stem sits beside it.
const requestedAudio = opt('--audio-files');
const audioFiles = requestedAudio ? JSON.parse(requestedAudio) : null;
if (audioFiles && (!Array.isArray(audioFiles) || audioFiles.some((file) =>
  typeof file !== 'string' || !/^slide-\d+(?:-\d+)?\.(wav|m4a|mp3)$/.test(file)))) {
  console.error('--audio-files must name slide audio files in the track');
  process.exit(1);
}
const audioByStem = new Map(audioFiles?.map((file) => [file.replace(/\.[^.]+$/, ''), file]));
// --veo: animate the portrait ONCE through Vertex (tools/veo.mjs) and give
// wav2lip that clip instead of the still, so the recorded narrator moves
// instead of staring. One billed call per portrait, cached next to the audio.
// A saved `veo: true` turns it on here too, and --no-veo off.
const jobsArg = Number(opt('--jobs', 0));
const jobs = doVideo ? 1 : jobsArg >= 1 ? Math.floor(jobsArg) : defaultJobs();
const veoOn = args.includes('--veo') || (saved.veo === true && !args.includes('--no-veo'));

const veo = veoOn ? createVeo({
  project: opt('--veo-project', saved.veoProject ?? process.env.GOOGLE_CLOUD_PROJECT),
  location: opt('--veo-location', saved.veoLocation ?? 'us-central1'),
  model: opt('--veo-model', saved.veoModel ?? VEO_MODELS[0]),
  seconds: Number(opt('--veo-seconds', saved.veoSeconds ?? 8)),
  prompt: opt('--veo-prompt', saved.veoPrompt ?? DEFAULT_PROMPT),
  faceY: Number(opt('--veo-face-y', saved.veoFaceY ?? 0.12)),
  cacheDir: dir,
}) : null;

/** A quarter of the cores, 1–4: Rhubarb threads within a file too. */
function defaultJobs() {
  return Math.max(1, Math.min(4, Math.floor(availableParallelism() / 4)));
}

const have = (bin, flags = ['--version']) => {
  try { run(bin, flags, { stdio: 'ignore', timeout: PROBE_MS }); return true; } catch (e) { return e?.code !== 'ENOENT'; }
};
// Without Rhubarb the mouth is read from the voice (shared/mouth.mjs): less
// exact, seconds for a whole track, and marked `source: 'builtin'`, so every
// reader takes it as out of date once Rhubarb is here (tools/viseme-match.mjs).
const rhubarbHere = !doVisemes || have(rhubarb);
if (!rhubarbHere) {
  console.log('  Rhubarb is not installed: the mouth is read from the voice instead, less exactly. '
    + 'For Rhubarb\'s, install https://github.com/DanielSWolf/rhubarb-lip-sync, then decklight setup face --rhubarb <bin>');
}
if (doVideo) {
  if (!portrait || !existsSync(portrait)) { console.error(portrait ? `portrait not found: ${portrait}` : '--video needs a portrait: --portrait <image>, or decklight setup face --portrait me=<image>'); process.exit(1); }
  if (engine === 'wav2lip' && !(wav2lipDir && wav2lipCkpt)) { console.error('--engine wav2lip needs --wav2lip-dir and --wav2lip-ckpt'); process.exit(1); }
  if (engine === 'sadtalker' && !sadtalkerDir) { console.error('--engine sadtalker needs --sadtalker-dir'); process.exit(1); }
}
const ffmpegOk = have('ffmpeg', ['-version']);

/** A beat's stem, or a turn's: a piece of a slide, which gets visemes only. */
const BEAT = /-\d+-\d+(-t\d+)?$/;
const TURN = /-t\d+$/;
const joinedTrack = isDialogueTrack(readTrackFile(dir));

// Every stem with audio, wav preferred over m4a: slide-NN, and slide-NN-KK for
// a track whose ⟨CLICK⟩ beats were recorded separately.
//
// A beat needs its OWN sidecar. The player plays one beat's audio at a time on
// a beat-paced track (PRESENTING), so a timeline cut for the whole slide starts
// at zero against every one of them — right for the first beat and
// progressively wronger after it. Cutting one per beat is the fix, and it costs
// only Rhubarb passes: they are seconds each, and incremental like everything
// else here.
const stems = (audioFiles ? [...audioByStem.keys()] : [...new Set(readdirSync(dir)
  .map((f) => f.match(/^(slide-\d+(?:-\d+(?:-t\d+)?)?)\.(wav|m4a)$/)?.[1])
  // a turn of a dialogue's beat (slide-NN-KK-tT): the joined track's are
  // played, by the video; a voice's own folder's are not
  .filter((st) => st && (!TURN.test(st) || joinedTrack)))]).sort().filter((st) => !remake || remake.has(st));
const slides = stems.filter((st) => !BEAT.test(st));
const beats = stems.filter((st) => BEAT.test(st));
if (!stems.length) { console.error(`${dir}: no slide-NN.wav/.m4a files`); process.exit(1); }
console.log(`${basename(dir)}: ${slides.length} slides with audio`
  + (beats.length ? ` · ${beats.length} [click] beats` : ''));

// Slides you filmed while you recorded them (the manifest says `face`): their
// slide-NN.mp4 is your own face, and a talking head rendered over it would
// throw the real thing away for a likeness of it.
const filmed = new Set();
try {
  const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  (m.slides ?? []).forEach((e, i) => { if (e?.face) filmed.add(`slide-${String(i + 1).padStart(2, '0')}`); });
} catch { /* no manifest: nothing was filmed by the recorder */ }

// incremental state — its own file so voiceover.mjs reruns can't clobber it
const statePath = join(dir, 'lipsync.json');
let state = {};
try { state = JSON.parse(readFileSync(statePath, 'utf8')); } catch { /* first run */ }

const sha = (...parts) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest('hex').slice(0, 16);
};

// A sidecar on disk under a current hash is kept only if it is THIS audio's:
// the hash says what was made last, not what is in the file now.
function keepsVisemes(file, audioBytes) {
  try {
    return !visemeMismatch(JSON.parse(readFileSync(file, 'utf8')), { audioBytes, duration: wavDuration(audioBytes), rhubarb: rhubarbHere });
  } catch { return false; }
}

function toWav(stem, audioFile) {
  if (audioFile.endsWith('.wav')) return { path: audioFile, tmp: false };
  const tmp = join(dir, `${stem}.tmp.wav`);
  if (ffmpegOk) run('ffmpeg', ['-y', '-i', audioFile, tmp], { stdio: 'ignore', timeout: CODEC_MS, why: 'the encoder is stuck on this file — check it plays, then retry' });
  else run('afconvert', ['-f', 'WAVE', '-d', 'LEI16', audioFile, tmp], { timeout: CODEC_MS, why: 'the encoder is stuck on this file — check it plays, then retry' });
  return { path: tmp, tmp: true };
}

// One portrait → one motion clip → every slide. Bought before the loop so the
// cost is one call, not one per slide, and so a failure stops us before any
// GPU time is spent.
const face = veo && engine === 'wav2lip' ? await veo.motionFor(portrait) : portrait;

let made = 0, kept = 0, finished = 0;
const unread = [];   // stems whose voice could not be read (no Rhubarb, no decoder)
// how far along the run is, counted in files: a stem's last job finishes it
const of = (last) => `[${last ? ++finished : finished + 1}/${stems.length}]`;
async function oneStem(stem) {
  // A beat gets visemes only. A talking head is minutes of GPU time per clip,
  // and the player's video element mirrors the audio's transport rather than
  // seeking a timeline — so cutting video per beat would cost a great deal to
  // fix a smaller error than the visemes had.
  const isBeat = BEAT.test(stem);
  const audioFile = audioFiles ? join(dir, audioByStem.get(stem))
    : ['wav', 'm4a'].map((e) => join(dir, `${stem}.${e}`)).find(existsSync);
  const audioBytes = readFileSync(audioFile);
  const txtPath = join(dir, `${stem}.txt`);
  const text = existsSync(txtPath) ? readFileSync(txtPath, 'utf8').trim() : '';
  const st = (state[stem] ??= {});
  const work = [];
  if (doVisemes) work.push('visemes');
  if (doVideo && !isBeat && filmed.has(stem)) console.log(`  ${stem}: video filmed with the recording — kept`);
  else if (doVideo && !isBeat) work.push('video');

  for (const job of work) {
    const outFile = join(dir, job === 'visemes' ? `${stem}.visemes.json` : `${stem}.mp4`);
    const hash = job === 'visemes'
      ? visemeHash(text, audioBytes)
      : sha('video|', engine, '|', readFileSync(face), '|', audioBytes);   // `face`, so --veo re-renders
    if (st[job] === hash && existsSync(outFile) && !remake && !audioFiles && (job !== 'visemes' || keepsVisemes(outFile, audioBytes))) {
      kept++;
      console.log(`  ${of(job === work.at(-1))} ${stem}: ${job} unchanged — kept`);
      continue;
    }
    if (job === 'visemes' && !rhubarbHere) {
      // read from the voice: no WAV to make, and seconds for the whole track
      const t0 = Date.now();
      let read;
      try { read = mouthFromFile(audioFile); } catch (e) {
        // one unreadable file is said and skipped, not the end of the track
        unread.push(stem);
        console.log(`  ${of(job === work.at(-1))} ${stem}: skipped · ${e.message}`);
        continue;
      }
      const tl = { ...read, audio: audioStamp(audioBytes) };
      writeFileSync(outFile, JSON.stringify(tl));
      console.log(`  ${of(job === work.at(-1))} ${stem}: ${tl.cues.length} cues → ${basename(outFile)} · read from the voice · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      st[job] = hash;
      made++;
      writeFileSync(statePath, JSON.stringify(state, null, 1));
      continue;
    }
    const wav = toWav(stem, audioFile);
    try {
      const t0 = Date.now();
      if (job === 'visemes') {
        const tmpOut = join(dir, `${stem}.tmp.visemes.json`);
        let dialogFile;
        // the script keeps its ⟨PAUSE⟩ holds (#560); Rhubarb is told the words
        const words = captioned(canonMarks(text));
        if (words) { dialogFile = join(dir, `${stem}.tmp.txt`); writeFileSync(dialogFile, words); }
        // stamped with the audio it was cut from, so no reader takes it for
        // another recording's lip-sync, or another's for this one's
        const tl = { ...await runRhubarb(rhubarb, { wav: wav.path, dialogFile, out: tmpOut, lang }), audio: audioStamp(audioBytes) };
        writeFileSync(outFile, JSON.stringify(tl));
        rmSync(tmpOut, { force: true });
        rmSync(join(dir, `${stem}.tmp.txt`), { force: true });
        console.log(`  ${of(job === work.at(-1))} ${stem}: ${tl.cues.length} cues → ${basename(outFile)} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      } else {
        const tmpMp4 = join(dir, `${stem}.tmp.mp4`);
        if (engine === 'wav2lip') {
          // a --veo clip is hundreds of frames to detect faces in, not one:
          // batch small or an 8GB card dies with "Image too big to run face
          // detection on GPU" (see lipsync-server.mjs)
          await runWav2lip(python, { dir: wav2lipDir, checkpoint: wav2lipCkpt, face,
            wav: wav.path, out: tmpMp4, smallBatches: face !== portrait, inherit: true });
        } else {
          const resDir = join(dir, `${stem}.tmp.d`);
          await runSadtalker(python, { dir: sadtalkerDir, still: portrait,
            wav: wav.path, out: tmpMp4, resultDir: resDir, inherit: true });
          rmSync(resDir, { recursive: true, force: true });
        }
        // mute + faststart: the player's audio always comes from narrAudio
        if (ffmpegOk) {
          await muteFaststart(tmpMp4, outFile);
          rmSync(tmpMp4, { force: true });
        } else renameSync(tmpMp4, outFile);
        console.log(`  ${of(job === work.at(-1))} ${stem}: ${engine} → ${basename(outFile)} · ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      }
      st[job] = hash;
      made++;
      // crash-safe: persist progress after every slide (voiceover.mjs idiom)
      writeFileSync(statePath, JSON.stringify(state, null, 1));
    } finally {
      if (wav.tmp) rmSync(wav.path, { force: true });
    }
  }
}
// a pool of `jobs` workers over the stems; the state is written by this one
// process, so parallel files never clobber each other's entries
if (jobs > 1 && stems.length > 1) console.log(`  cutting up to ${jobs} files at once`);
const queue = [...stems];
await Promise.all(Array.from({ length: Math.min(jobs, stems.length) }, async () => {
  while (queue.length) await oneStem(queue.shift());
}));
writeFileSync(statePath, JSON.stringify(state, null, 1));
console.log(`done → ${dir} (${made} generated${kept ? `, ${kept} unchanged` : ''})`);
if (unread.length) {
  console.error(`${unread.length} file${unread.length === 1 ? '' : 's'} got no lip-sync: ${unread.join(', ')} · install ffmpeg (or Rhubarb) to read ${unread.length === 1 ? 'it' : 'them'}`);
  process.exitCode = 1;
}
