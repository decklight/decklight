// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * `decklight narrate` for a deck in several voices (DIALOGUE): the joined
 * track built, and `--check` said voice by voice.
 *
 *   decklight narrate talk.html [--only <voice>] [--slides a-b] [--dir NAME] [--no-cache] [--no-face]
 *   decklight narrate talk.html --check [--only <voice>]
 *
 * A deck with no `narration.voices` never comes here: `narrate` routes it
 * exactly as before.
 */

import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, basename, join } from 'node:path';
import { homedir } from 'node:os';
import { deckConfig } from './runtime-link.mjs';
import { deckVoices, notesVoices } from '../shared/voice-marks.mjs';
import { lineSaid, recordedCount } from '../shared/saved-lines.mjs';
import { deckLang, sectionBodies } from '../tools/deck-html.mjs';
import { slideNotes } from '../tools/narration-manifest.mjs';
import { buildDialogueTrack, dialogueDrift, dialogueDir, readTrackFile, isDialogueTrack } from '../tools/dialogue-track.mjs';
import { lipsyncAfterVoicing } from '../tools/lipsync-auto.mjs';
import { configuredTrackDirs } from './edit.mjs';

/** The deck's voices, or null for a deck that has none. */
export const voicesOf = (html) => deckVoices(deckConfig(html)?.narration);

/** `--flag value` out of argv, or the fallback. */
const opt = (argv, flag, fallback = null) => {
  const at = argv.indexOf(flag);
  return at === -1 || argv[at + 1] === undefined ? fallback : argv[at + 1];
};

/** Who performs a voice, as a line of `--check` says it. `track` is its recorded track's manifest. */
export function performerLine(v, track = null) {
  if (v.dir) {
    const ai = v.engine && (v.voice || v.voiceId) ? ` · ${v.voice ?? v.voiceId} · ${v.engine}` : '';
    return `${v.id} · ${track && track.recorder !== 'mic' ? 'recorded' : 'your voice'} (${v.dir})${ai}`;
  }
  if (v.engine && (v.voice || v.voiceId)) return `${v.id} · ${[v.voice ?? v.voiceId, v.engine].join(' · ')}`;
  return `${v.id} · performed by nobody`;
}

/** What one beat out of step says, and the line that fixes it. */
export function driftLines(d, { deck, voices }) {
  const where = `slide ${d.slide}${d.beat ? `, beat ${d.beat}` : ''}${d.turn ? `, turn ${d.turn} (${d.said})` : ''}`;
  const by = voices.find((v) => v.id === (d.said ?? d.voice));
  const slides = `--slides ${d.slide}`;
  const rebuild = `decklight narrate ${deck} --only ${d.said ?? d.voice} ${slides}`;
  const record = (v) => `decklight narrate ${deck} --mic --dir ${v.dir} ${slides}`;
  switch (d.why) {
    case 'missing':
      if (!d.source) {
        const own = voices.find((v) => v.id === d.voice);
        return own?.dir ? [`${where}: not recorded`, record(own)]
          : [`${where}: nobody can say it`, `give "${d.voice}" a performer in V → Who speaks`];
      }
      return [`${where}: not in the joined track yet`, rebuild];
    case 'take': return [`${where}: the notes changed since it was recorded`, record(by)];
    case 'text': return [`${where}: the notes changed since it was ${d.source?.dir ? 'copied' : 'voiced'}`, rebuild];
    case 'voice': return [`${where}: the voice changed (${d.was} → ${d.now}), the words did not`, rebuild];
    case 'source': return [`${where}: ${d.source?.dir ? 'recorded again' : 'performer or film changed'} since it was built`, rebuild];
    default: return [`${where}: out of date`, rebuild];
  }
}

/**
 * `narrate --check` for a deck with voices: the joined track, voice by voice,
 * then the voices written in the notes that nobody performs. Returns the
 * exit code and the folders it spoke for, which the per-track check skips.
 */
export function checkDialogue({ deckPath, html, argv = [], log = console.log }) {
  const voices = voicesOf(html);
  const deckDir = dirname(resolve(deckPath));
  const rel = opt(argv, '--dir') ?? dialogueDir(resolve(deckPath));
  const dir = resolve(deckDir, rel);
  const only = opt(argv, '--only');
  const manifest = readTrackFile(dir);
  const deck = deckPath;
  const lines = [];
  let drift = dialogueDrift({ onLine: (line) => lines.push(line), manifest: isDialogueTrack(manifest) ? manifest : null, html, voices, deckDir, readTrackAt: readTrackFile });
  if (only) drift = drift.filter((d) => (d.said ?? d.voice) === only);
  // voices written in the notes and missing from narration.voices
  const listed = new Set(voices.map((v) => v.id));
  const strays = new Map();
  slideNotes(html).forEach((raw, i) => {
    for (const b of notesVoices(raw, { fallback: voices[0].id })) {
      for (const id of b.voices) if (id && !listed.has(id)) strays.set(id, [...(strays.get(id) ?? []), i + 1]);
    }
  });
  const toRecord = drift.filter((d) => d.why === 'take' || (d.why === 'missing' && !d.source)).length;
  const toVoice = drift.length - toRecord;
  const counts = [toVoice && `${toVoice} beat${toVoice === 1 ? '' : 's'} to re-voice`, toRecord && `${toRecord} beat${toRecord === 1 ? '' : 's'} to record`].filter(Boolean);
  log(`${rel}/  ${voices.length} voice${voices.length === 1 ? '' : 's'}: ${counts.length ? counts.join(', ') : 'in step with the notes'}`
    + (manifest && !isDialogueTrack(manifest) ? '  (this folder holds a track of one voice, not the joined track)' : ''));
  for (const v of voices) {
    if (only && v.id !== only) continue;
    const mine = drift.filter((d) => (d.said ?? d.voice) === v.id);
    const parts = lines.filter((l) => l.said === v.id);
    const who = performerLine(v, v.dir ? readTrackFile(resolve(deckDir, v.dir)) : null);
    log(`  ${who} · ${recordedCount(parts)}`);
    for (const l of parts) {
      log(`    slide ${l.slide}, beat ${l.beat}${l.turn ? ', turn ' + l.turn : ''}: ${lineSaid(l)}`);
    }
    for (const d of mine) {
      const [what, fix] = driftLines(d, { deck, voices });
      log(`    ${what}`);
      log(`      ${fix}`);
    }
  }
  for (const [id, slides] of strays) {
    const list = [...new Set(slides)];
    log(`  ${id}: written in the notes of slide${list.length === 1 ? '' : 's'} ${list.join(', ')}, performed by nobody (${voices[0].id} reads it)`);
  }
  const fails = drift.length || strays.size;
  if (!configuredTrackDirs(html).some((d) => resolve(deckDir, d) === dir)) {
    log(`  the deck does not play it yet: add "${rel}" to narration.files`);
  }
  return { code: fails ? 1 : 0, dirs: [rel, ...voices.filter((v) => v.dir).map((v) => v.dir)] };
}

/**
 * Build the joined track: an engine per AI voice, the shared clip cache, and
 * each engine closed after. Returns the exit code.
 */
export async function narrateDialogue({ deckPath, argv = [], log = console.log, error = console.error, lipsync = lipsyncAfterVoicing }) {
  const html = readFileSync(deckPath, 'utf8');
  const voices = voicesOf(html);
  const deckDir = dirname(resolve(deckPath));
  const rel = opt(argv, '--dir') ?? dialogueDir(resolve(deckPath));
  const dir = resolve(deckDir, rel);
  const only = opt(argv, '--only');
  if (only && !voices.some((v) => v.id === only)) {
    error(`decklight narrate: "${only}" is not a voice of this deck (${voices.map((v) => v.id).join(', ')})`);
    return 1;
  }
  let range = null;
  if (opt(argv, '--slides')) {
    // read here, not at the top: tools/video.mjs imports this module while its
    // own top-level await runs, and a static import back would never settle
    const { parseSlideRange } = await import('../tools/video.mjs');
    try { range = parseSlideRange(opt(argv, '--slides'), sectionBodies(html).length); } catch (e) { error(`decklight narrate: ${e.message}`); return 1; }
  }
  const { voicerFor, close } = await dialogueVoicers({ html, dir, argv, log });
  const { findEncoder } = await import('../tools/narration-synth.mjs');
  log(`${basename(deckPath)}: ${voices.length} voices (${voices.map((v) => v.id).join(', ')}) → ${rel}/${only ? `, only ${only}` : ''}`);
  try {
    const { built, kept, missing } = await buildDialogueTrack({
      html, deckPath, voices, dir, range, only, voicerFor, log,
      haveFfmpeg: findEncoder() === 'ffmpeg', force: argv.includes('--force'),
    });
    log(`done → ${dir}: ${built} beat${built === 1 ? '' : 's'} built${kept ? `, ${kept} unchanged` : ''}`);
    // the beats just built have no lip-sync: cut it as a one-voice track's is
    if (!argv.includes('--no-face')) await lipsync({ html, dir, log });
    for (const m of missing) log(`  slide ${m.slide}, beat ${m.beat} (${m.voice}): nobody's audio — decklight narrate ${deckPath} --check says how to fix it`);
    if (!configuredTrackDirs(html).some((d) => resolve(deckDir, d) === dir)) {
      log(`the deck plays it with  narration: { files: [{ label: 'Dialogue', dir: '${rel}', ext: 'wav', segments: true }] }`);
    }
    return missing.length ? 1 : 0;
  } catch (e) {
    error(`decklight narrate: ${e.message}`);
    return 1;
  } finally {
    close();
  }
}

/**
 * The AI voices of a joined track, made on demand: one engine per engine,
 * model and voice, one voicer per source (its style included), all reading
 * and writing the shared clip cache. `close()` ends every engine (piper is
 * held resident, and a run that leaves it running never exits). A `fresh`
 * voicer never answers from the cache, and leaves its take there.
 */
export async function dialogueVoicers({ html, dir, argv = [], log = console.log }) {
  const { createEngine, resolveTtsVoice, voiceLang } = await import('../tools/tts-engines.mjs');
  const { createTtsCache } = await import('../tools/tts-cache.mjs');
  const { createVoicer } = await import('../tools/narration-synth.mjs');
  const cache = createTtsCache({ enabled: !argv.includes('--no-cache') });
  cache.prune();
  const engines = new Map();
  const voicers = new Map();
  const lang = voiceLang({ flag: opt(argv, '--lang'), deck: deckLang(html) });
  const voicerFor = async (source, { fresh = false } = {}) => {
    const key = JSON.stringify([source, fresh]);
    if (voicers.has(key)) return voicers.get(key);
    const ek = JSON.stringify([source.engine, source.model ?? null, source.voice ?? null]);
    let tts = engines.get(ek);
    if (!tts) {
      tts = createEngine({
        engine: source.engine, voice: source.voice, model: source.model,
        project: opt(argv, '--project', process.env.GOOGLE_CLOUD_PROJECT),
        dataDir: resolve(opt(argv, '--data-dir', join(homedir(), '.local', 'share', 'piper'))),
        location: opt(argv, '--location'), lang,
      });
      engines.set(ek, tts);
    }
    const picked = await resolveTtsVoice(tts, { voice: source.voice, voiceId: source.voiceId });
    const v = createVoicer({ tts, picked, style: source.style, cache: fresh ? { ...cache, read: () => null } : cache, dir, log });
    voicers.set(key, v);
    return v;
  };
  const close = () => { for (const tts of engines.values()) tts.synth.close?.(); };
  return { voicerFor, close };
}

/** Is this argv a run the joined track answers? A deck with voices, no single-voice flags. */
export function wantsDialogue(argv, deckPath) {
  if (!deckPath || !existsSync(deckPath)) return false;
  if (argv.includes('--engine') || argv.includes('--voice') || argv.includes('-o') || argv.includes('--mic')) return false;
  return !!voicesOf(readFileSync(deckPath, 'utf8'));
}
