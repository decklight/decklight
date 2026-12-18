#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// decklight video — render a deck to a narrated mp4.
//
//   decklight video deck.html -o deck.mp4
//                   [--narration <dir>] [--size 1280x720] [--fps 30] [--hold 5]
//                   [--build-hold <s>] [--theme <name> | --gen <b64url>] [--slides a-b] [--voiceover]
//
// The timeline is shared by both render modes. Exact renders slides in a
// bounded pool, prepares one document per beat, and seeks its animation and
// mouth pose on the output frame clock. It encodes the beat with its whole
// audio clip and caches completed slides. Live plays that timeline once
// against the browser's audio clock and records its viewport in real time.
//
// Both render modes use the loopback render server's CSP. The capture process
// never grants a deck file:// access to the rest of the machine.

import { execFile, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { chromeBin, chromeArgs } from './chrome.mjs';
import { openPage } from './cdp.mjs';
import { argReader, isMain } from './args.mjs';
import { renderThemeParams } from './render-theme.mjs';
import { injectBeforeBodyEnd, sectionBodies, isHiddenSection, NOTES_ASIDE, cleanNotes, notesSegments, deckLang } from './deck-html.mjs';
import { VIDEO_FORMATS, VIDEO_QUALITIES, VIDEO_SUBTITLES, VIDEO_RENDER_MODES, valuesOf, videoFileName } from '../shared/video-options.mjs';
import { containerBounds, deckModules, slug } from '../cli/bundle-module.mjs';
import { deckTitle } from '../cli/runtime-link.mjs';
import { splitSentences, speechRuns, stripAudioTags, PAUSE_MARK, CLICK_MARK, canonMarks, hasWords } from '../shared/sentences.mjs';
import { serveForRender } from '../cli/serve.mjs';
import { run as runBounded, PROBE_MS } from './exec.mjs';
import { staleSlides, slideTexts, priorSlideTexts, slideNotes, slideBeats, scriptDrift, markerPauses } from './narration-manifest.mjs';
import { defaultTrackDir } from './deck-family.mjs';
import { synthesizeSlides, readTrack, trackFormat } from './narration-synth.mjs';
import { characterMode, lipsyncAfterVoicing, haveRhubarb } from './lipsync-auto.mjs';
import { createEngine, engineStatus, engineBlocker, ENGINES, piperModelDir } from './tts-engines.mjs';
import { loadTtsConfig } from './tts-setup.mjs';
import { createTtsCache } from './tts-cache.mjs';
import { faceLayout } from '../shared/face-layout.mjs';
import { restingClip, withPair } from '../shared/together.mjs';
import { faceKeyParams, validFaceCrop } from '../shared/face-key.mjs';
import { videoCache, videoDigest, videoMarkup } from './video-cache.mjs';
import { COUNT_MS } from '../shared/figure-count.mjs';
import { captureLive } from './video-live.mjs';
import { visemeMismatch, wavDuration } from './viseme-match.mjs';
import { mouthFromFile } from './mouth-file.mjs';

const run = promisify(execFile);

/** Every slide breathes before the next one starts talking. */
export const TAIL_SECONDS = 0.4;

const HELP = `decklight video <deck.html> [options] — render the deck to a narrated mp4

  -o, --out <file>     default beside the deck: <title>.mp4 (deck filename if
                       the title has no slug). An exact chapter adds -NN-title,
                       with its written number or chapter position, padded to
                       two digits. Other ranges add -slides-a-b. --format sets
                       the extension (.mp4, .mov or .webm).
  --narration <dir>    narration dir (default: <deckdir>/voiceover if it has a
                       manifest.json; otherwise the deck renders silent)
  --no-narration       render silent, even with a voiceover/ beside the deck
  --allow-stale        render although the narration was recorded from other
                       notes than the deck has now (the slides are still named)
                       — for what cannot be re-voiced; a machine-voiced track's
                       stale slides are re-voiced first (below)
  --no-revoice         leave a machine-voiced track's stale slides as they are:
                       refuse them, or render them old with --allow-stale
  --no-remake-visemes  leave missing or mismatched lip-sync unused
  --format <f>         mp4 (H.264/AAC, the default) · mov (H.264/AAC) · webm
                       (VP9/Opus); read off -o's extension when that names one
  --quality <q>        draft (quick, small) · standard (the default) · high
                       (slower to render, sharper, larger)
  --subtitles <how>    none (the default) · embed (a track the player can turn
                       on) · file (a .srt beside the video, .vtt for webm) —
                       what the narration says, timed against its audio, cut
                       to the lengths the deck's language reads at
  --disclose           a video voiced by an AI voice says so in its metadata
                       by default; this also shows it, a line on the first
                       slide in the deck's language
  --no-disclose        write neither
  --render <mode>     exact (default, repeatable) or live (real-time capture,
                      may drop frames and cannot resume)
  --parallel <n>      maximum Chrome pages for exact render (default: up to 6,
                      bounded by available cores); 1 renders serially
  --no-cache         render every slide again in exact mode
  --size <WxH>         frame size (default 1280x720; both must be even)
  --fps <n>            video frame rate (default 30)
  --hold <s>           seconds a slide without narration holds (default 5;
                       per-slide override: data-video-hold="8" on the section).
                       A NARRATED slide holds for its audio instead — give that
                       one a beat with data-narration-pause="2", the same
                       attribute the live deck pauses on
  --build-hold <s>     seconds each build-up frame holds on a silent slide
                       (default: the slide's own hold, so builds move at the
                       pace the deck does)
  --theme <name>       render in another theme — one of the deck's own, an added
                       one, or a themes/<name>.css file (rides ?theme=)
  --gen <b64url>       render in a theme that has no name the deck knows — a
                       custom or generated one, as {name, tokens} base64url JSON
                       (rides ?gen=; the export row sends it for you)
  --slides <a-b>       only this slide range (1-based, inclusive)
  --voiceover          run the voiceover batch (tools/voiceover.mjs) first —
                       over the --slides range only, when one is given
  --character <how>    viseme draws the animated character in every narrated
                       frame, off leaves it out; by default the deck's own
                       narration.character.mode decides
  --no-face            leave out the face you filmed while recording the
                       narration and the animated character. By default they
                       show the way each slide says
                       (data-face: the corner medallion, hidden, or full
                       screen at a zoom), in time with your voice

Every slide BUILDS, one frame per step, and each build fades or slides in as it
does in the deck. A slide that animates (an SVG <animate>, a looping CSS
animation) plays at --fps for its whole hold, from the start of its loop; a
slide with no motion stays a cheap still. Moving capture needs Node 22+.
A narrated slide takes its timing from its own audio: [click] in the speaker
notes splits the narration, and segment k is spoken over build step k — the
same rule the live player follows. Without
markers it holds fully built for the audio's real duration. A silent slide holds
--hold seconds, --build-hold per step. Either way the audio track is continuous
and the finished slide gets a ${TAIL_SECONDS}s breath before the cut — plus
whatever data-narration-pause="2" asks for, so the mp4 breathes where the
live deck does.
Needs ffmpeg + ffprobe on PATH, and a Chrome ($CHROME or an installed one).
`;

/** '1280x720' → { w, h }. Both even — libx264 yuv420p refuses odd dimensions. */
export function parseSize(s) {
  const m = /^(\d+)x(\d+)$/.exec(s ?? '');
  if (!m) throw new Error(`--size must be WxH, e.g. 1280x720 (got "${s}")`);
  const w = Number(m[1]); const h = Number(m[2]);
  if (w % 2 || h % 2) throw new Error(`--size must be even in both dimensions (yuv420p), got ${w}x${h}`);
  return { w, h };
}

/** '2-5' or '3' → { from, to } (1-based, inclusive), validated against the deck. */
export function parseSlideRange(s, total) {
  if (!s) return { from: 1, to: total };
  const m = /^(\d+)(?:-(\d+))?$/.exec(s);
  if (!m) throw new Error(`--slides must be a-b or a single slide number (got "${s}")`);
  const from = Number(m[1]); const to = m[2] ? Number(m[2]) : from;
  if (from < 1 || to > total || from > to) {
    throw new Error(`--slides ${s} is outside this deck (${total} slide${total === 1 ? '' : 's'})`);
  }
  return { from, to };
}

/** Read the source once so the card can preview every range and format locally. */
export function videoNaming(deck, html) {
  const stem = slug(deckTitle(html), basename(deck).replace(/\.html?$/i, ''));
  const bounds = containerBounds(html) ?? { contentStart: 0, contentEnd: html.length };
  const { modules, spans } = deckModules(html, bounds);
  const chapters = {};
  const used = new Set();
  for (const { title, n, offset, count } of modules) {
    const prefix = /^(\d+)(?:[\s._):–—-]+|$)/.exec(title);
    const number = (prefix?.[1] ?? String(n)).replace(/^0+(?=\d)/, '').padStart(2, '0');
    const words = prefix ? slug(title.slice(prefix[0].length), '') : slug(title);
    const chapter = words ? `${number}-${words}` : number;
    const range = count === 1 ? String(offset + 1) : `${offset + 1}-${offset + count}`;
    // A repeated written number AND title leaves the later chapter its range.
    if (!used.has(chapter)) chapters[range] = chapter;
    used.add(chapter);
  }
  return { stem, chapters, total: spans.length };
}

export function videoOut(deck, slides = null, format = 'mp4', html = readFileSync(deck, 'utf8')) {
  return join(dirname(deck), videoFileName(videoNaming(deck, html), slides, format));
}

/** The sidecar subtitles of a render: the video's name, with the container's own subtitle extension. */
export function subtitlesOut(out, format = 'mp4') {
  return `${out.replace(/\.[^./\\]+$/, '')}.${ENCODINGS[format].subtitleExt}`;
}

/**
 * --format, --quality and --subtitles, checked. The format is read off `-o`
 * when only the file name says it, and a name and a flag that disagree are
 * refused rather than settled: `-o talk.mp4 --format webm` would otherwise write
 * a WebM that every player then refuses by its extension.
 */
export function videoOptions({ out = null, format = null, quality = null, subtitles = null } = {}) {
  const formats = valuesOf(VIDEO_FORMATS);
  if (format != null && !formats.includes(format)) throw new Error(`--format must be ${formats.join(', ')} (got "${format}")`);
  const named = out ? /\.([a-z0-9]+)$/i.exec(basename(out))?.[1]?.toLowerCase() ?? null : null;
  if (format && named && named !== ENCODINGS[format].ext) {
    throw new Error(`-o ${basename(out)} is not a .${ENCODINGS[format].ext} — drop --format, or name the file .${ENCODINGS[format].ext}`);
  }
  if (!format && named && !formats.includes(named)) {
    throw new Error(`-o ${basename(out)}: .${named} is not a format this writes — use ${formats.map((f) => `.${f}`).join(', ')}`);
  }
  const qualities = valuesOf(VIDEO_QUALITIES);
  if (quality != null && !qualities.includes(quality)) throw new Error(`--quality must be ${qualities.join(', ')} (got "${quality}")`);
  const modes = valuesOf(VIDEO_SUBTITLES);
  if (subtitles != null && !modes.includes(subtitles)) throw new Error(`--subtitles must be ${modes.join(', ')} (got "${subtitles}")`);
  return { format: format ?? named ?? 'mp4', quality: quality ?? 'standard', subtitles: subtitles ?? 'none' };
}

/**
 * Read this command's own output as progress: the plan line names how many
 * slides the render covers, and each frame line names its slide. `onSlide(n, of)`
 * fires once per slide, when its first frame is done — the edit server
 * relays it to the deck's export row, which is how a render that takes minutes
 * keeps saying where it is.
 */
export function videoProgress(onSlide) {
  let of = 0;
  const seen = new Set();
  return (line) => {
    const head = /^\S.*: (\d+) slides?, \d+ narrated/.exec(line);
    if (head) { of = Number(head[1]); return; }
    const frame = /^\s+slide (\d+)[:\s·]/.exec(line);
    if (frame && of && !seen.has(frame[1])) { seen.add(frame[1]); onSlide(seen.size, of); }
  };
}

/**
 * The same, for `tools/voiceover.mjs` when an export voices its slides first:
 * count completed synthesis against the work left after checking the track.
 */
export function voiceoverProgress(onSlide) {
  let of = 0;
  let n = 0;
  return (line) => {
    const head = /^\s+voice work: (\d+) slides to synthesize$/.exec(line);
    if (head) { of = Number(head[1]); return; }
    if (of && /^\s+slide \d+: \d+ chars → /.test(line)) onSlide(++n, of);
  };
}

/**
 * argv for the `--voiceover` batch. The range rides along: rendering slides 5-9
 * should not synthesise the other thirty, and on a paid engine that is a bill.
 */
export function voiceoverArgs(deck, { narration, slides } = {}) {
  return [fileURLToPath(new URL('./voiceover.mjs', import.meta.url)), deck,
    ...(narration ? ['-o', resolve(narration)] : []), ...(slides ? ['--slides', slides] : [])];
}

/** Per-slide `data-face` (FACE_LAYOUT), read off the open tag like extractHolds; null where there is none. */
export function extractFaces(html) {
  return sectionBodies(html).map((sec) => {
    const tag = sec.slice(0, sec.indexOf('>'));
    const match = /\sdata-face\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    return match?.[1] ?? match?.[2] ?? null;
  });
}

/** The medallion in the frame: the deck's own size and corner margin (CSS px, and a frame is a window of them). */
export const FACE_CORNER_PX = { size: 220, margin: 28 };

/**
 * The filmed face for one planned frame, or null: the clip beside its audio
 * (slide-NN-KK.mp4 beside slide-NN-KK.wav), on a slide whose manifest entry
 * says it was filmed, placed as the slide's `data-face` says for that beat.
 */
export function faceFor(p, { narration, faces, defaultCorner, resolved, place = null, exists = existsSync }) {
  if (!p.audio || !narration?.slides?.[p.slide - 1]?.face) return null;
  const clip = join(narration.dir, p.audio.replace(/\.[^.]+$/, '.mp4'));
  if (!exists(clip)) return null;
  // beside another presenter (DIALOGUE), in its own place, cropped as any corner
  const at = place ? { ...place, zoom: exportFaceLayout(p, null, narration.faceZoom).zoom } : exportFaceLayout(p, faces, narration.faceZoom, resolved);
  if (at.kind === 'hide') return null;
  const face = { clip, ...at };
  if (at.kind === 'corner' && !at.at && defaultCorner) face.at = defaultCorner;
  if (faceKeyParams(narration.faceKey)) face.key = narration.faceKey;
  if (validFaceCrop(narration.faceCrop)) face.faceCrop = narration.faceCrop;
  if (narration.faceSpill === false) face.faceSpill = false;
  return face;
}

/** The beat of its slide a plan entry says, from 1. */
const beatOf = (p) => {
  const segment = /^slide-\d+-(\d+)(?:-t\d+)?\./.exec(basename(p.audio ?? ''));
  return segment ? Number(segment[1]) : (p.step ?? 0) + 1;
};

/**
 * Where the presenters of a dialogue are on one beat (SPEC DIALOGUE), when
 * their voices have places: `{ place, resting }`, where the one who speaks stands and
 * who is drawn at rest as `{ slot, side, at, clip? }`: the other one, and a
 * filmed speaker whose beat has no film of its own. Nobody rests
 * when whoever speaks is alone there. Null when the slide places the speaker.
 * `pairs` is where the deck stands each voice, `clipOf(side, p)` the
 * filmed frame a camera rests on.
 */
export function pairOnBeat(p, presence, pairs, { clipOf, filmed = () => true }) {
  const steps = pairs?.[p.slide - 1];
  const places = presence?.pair && steps?.[Math.min(beatOf(p), steps.length) - 1];
  const { slot, sides } = presence?.pair ?? {};
  const place = places?.[sides[slot].id];
  if (!place) return null;
  if (place.alone) return { place, resting: [] };
  const resting = [];
  for (const i of [0, 1]) {
    if (i === slot && (sides[i].kind !== 'camera' || filmed(p))) continue;
    const rest = { slot: i, side: sides[i], at: places[sides[i].id] };
    if (sides[i].kind === 'camera') {
      rest.clip = clipOf(sides[i], p);
      if (!rest.clip) continue;
    }
    resting.push(rest);
  }
  return { place, resting };
}

export function exportFaceLayout(p, faces, cornerZoom, resolved) {
  const beat = beatOf(p);
  const steps = resolved?.[p.slide - 1];
  const choice = steps?.[Math.min(beat, steps.length) - 1];
  const rule = faceLayout(faces?.[p.slide - 1], beat, cornerZoom);
  return choice ? { ...choice, zoom: rule.zoom } : rule;
}

/** Per-slide hold seconds: data-video-hold="8" on the section, else the default. */
export function extractHolds(html, defaultHold) {
  return sectionBodies(html).map((sec) => {
    const tag = sec.slice(0, sec.indexOf('>'));
    const m = tag.match(/data-video-hold="([\d.]+)"/);
    return m ? Number(m[1]) : defaultHold;
  });
}

/**
 * The runtime's built-in hold before a slide turns (SLIDE_PAUSE_S in
 * src/core/narration.js — not imported, because src/ does not ship in the
 * package; test/video.test.mjs pins the two equal). An exported mp4 must
 * breathe where the live deck does, and the live deck now breathes here by
 * default.
 */
export const SLIDE_PAUSE_DEFAULT = 1;

/**
 * Seconds of ⟨PAUSE⟩ hold each build step of each slide asks for (#560): the
 * markers in the ⟨CLICK⟩ segments that step narrates, each two beat pauses
 * (`markerPauses`). `steps[i]` is slide i+1's build count; the array for a
 * slide has one entry per frame, the finished slide last. Segments fold the
 * way the runtime's `stepAudio` folds them — empty ones kept, so segment k is
 * step k, and every surplus segment on the last step.
 *
 * A render with narration has the holds IN its audio — the deck's recorder and
 * the synthesis core both bake them — so only a SILENT frame reads this.
 */
export function pauseMarks(html, steps = null) {
  const holds = markerPauses(html);
  return slideNotes(html).map((notes, i) => {
    const segs = notes.split(CLICK_MARK).map((t) => t.split(PAUSE_MARK).length - 1);
    const builds = steps?.[i] ?? 0;
    return Array.from({ length: builds + 1 }, (_, k) => (k < builds ? segs[k] ?? 0 : segs.slice(k).reduce((a, b) => a + b, 0)) * holds[i]);
  });
}

/**
 * Per-slide narration beat: data-narration-pause="2" on the section, else
 * the built-in default above.
 *
 * The recorded mirror of the live rule (PRESENTING): src/core/narration.js
 * holds that many seconds after a slide's last sentence before moving on, and
 * an exported mp4 must breathe in the same places the deck does. Read off the
 * raw open tag, like extractHolds, so the same attribute appearing in a
 * slide's CONTENT cannot be mistaken for the slide's own. (The deck-wide
 * `narration.slidePause` config tier is not read here: it lives inside the
 * boot call, and this reads sections, not scripts.)
 */
export function extractPauses(html) {
  return sectionBodies(html).map((sec) => {
    const tag = sec.slice(0, sec.indexOf('>'));
    const m = tag.match(/data-narration-pause="([\d.]+)"/);
    return m ? Number(m[1]) : SLIDE_PAUSE_DEFAULT;
  });
}

/** Read and validate one recorded viseme sidecar. */
export function readVisemes(file) {
  if (!existsSync(file)) return null;
  try {
    const tl = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(tl?.cues)) return null;
    return { ...tl, cues: tl.cues.filter((c) => Number.isFinite(c?.t) && typeof c?.v === 'string').sort((a, b) => a.t - b.t) };
  } catch { return null; }
}

const LIPSYNC = fileURLToPath(new URL('./lipsync.mjs', import.meta.url));

// whether Rhubarb runs here, asked once per process: a sidecar read from the
// voice stands in for Rhubarb's only while it does not (tools/viseme-match.mjs)
let rhubarbKnown;
const rhubarbHere = () => (rhubarbKnown ??= haveRhubarb());

function visemeCheck(dir, rhubarb = rhubarbHere()) {
  let state = {};
  try { state = JSON.parse(readFileSync(join(dir, 'lipsync.json'), 'utf8')); } catch { /* none kept */ }
  return (it) => {
    const tl = readVisemes(it.file);
    if (!tl) return { tl: null, why: existsSync(it.file) ? 'it is not a viseme timeline' : 'it is missing' };
    const stem = basename(it.file, '.visemes.json');
    const txt = join(dirname(it.file), `${stem}.txt`);
    const audioBytes = existsSync(it.audio) ? readFileSync(it.audio) : null;
    const why = visemeMismatch(tl, {
      audioBytes,
      stateHash: state[stem]?.visemes ?? null,
      text: existsSync(txt) ? readFileSync(txt, 'utf8').trim() : '',
      duration: it.duration ?? wavDuration(audioBytes),
      rhubarb,
    });
    return { tl, why };
  };
}

/**
 * The viseme timeline for each `{ audio, file, duration }`, checked against
 * that audio. The CLI remakes bad sidecars by default (tools/lipsync.mjs);
 * when that cannot run (no Rhubarb), the mouth is read from the voice itself
 * (shared/mouth.mjs), less exact than Rhubarb and nothing written to disk,
 * rather than stopping. Only audio that cannot even be read stops the export.
 * `skipBad` (exporting as-is) neither remakes nor reads.
 * Returns file → timeline.
 */
export async function visemesFor(items, { dir, deck, log = console.log, remakeWith = remakeVisemes, readMouth = mouthFromFile, skipBad = false, rhubarb } = {}) {
  if (!items.length) return new Map();
  const unique = [...new Map(items.map((it) => [it.file, it])).values()];
  const check = visemeCheck(dir, rhubarb);
  const out = new Map();
  const bad = [];
  for (const it of unique) {
    const r = check(it);
    if (r.why) bad.push({ ...it, why: r.why }); else out.set(it.file, r.tl);
  }
  if (!bad.length) return out;
  const n = bad.length;
  const files = (list) => list.map((b) => basename(b.file)).join(', ');
  for (const b of bad) log(`  lip-sync: ${basename(b.file)} does not match its audio — ${b.why}`);
  if (skipBad) return out;
  log(`  lip-sync: remaking ${n} file${n === 1 ? '' : 's'} with Rhubarb…`);
  const failed = await remakeWith(dir, bad.map((b) => basename(b.file, '.visemes.json')));
  const left = [];
  for (const b of bad) {
    const r = check(b);
    if (r.why) left.push(b); else out.set(b.file, r.tl);
  }
  const unread = [];
  for (const b of left) {
    try { out.set(b.file, readMouth(b.audio)); } catch { unread.push(b); }
  }
  if (unread.length) {
    throw new Error(`the animated character's lip-sync does not match its audio in ${files(unread)}`
      + `${failed ? ` and could not be remade here: ${failed}` : ''}`
      + ` — run decklight narrate ${basename(deck)} --face, or pass --no-face`);
  }
  const read = left.length;
  if (n > read) log(`  lip-sync: remade ${n - read} file${n - read === 1 ? '' : 's'} to match ${n - read === 1 ? 'its' : 'their'} audio`);
  if (read) {
    log(`  lip-sync: ${failed ? `Rhubarb could not run (${failed}), so ` : ''}`
      + `${read} file${read === 1 ? ' is' : 's are'} read from the voice instead · install Rhubarb for a more exact mouth`);
  }
  return out;
}


/** tools/lipsync.mjs on just these stems; the reason it failed, or null. */
function remakeVisemes(dir, stems) {
  const r = spawnSync(process.execPath, [LIPSYNC, dir, '--visemes', '--remake', stems.join(',')],
    { stdio: ['ignore', 'inherit', 'pipe'], encoding: 'utf8' });
  if (r.status === 0) return null;
  return String(r.stderr ?? r.error?.message ?? '').trim().split('\n').pop() || `lipsync exited ${r.status}`;
}

/**
 * Split one planned narration beat into deterministic character poses. Audio
 * offsets keep the original recording continuous; the final interval retains
 * the beat/slide padding. Duplicate adjacent shapes do not create extra work.
 */
export function characterFrames(p, timeline) {
  if (!timeline?.cues?.length || !p.audio) return [{ ...p, character: null, audioOffset: 0 }];
  const changes = [];
  for (const cue of timeline.cues) {
    const t = Math.max(0, Number(cue.t));
    if (t >= p.duration) break;
    if (changes.at(-1)?.v === cue.v) continue;
    changes.push({ t, v: cue.v });
  }
  if (!changes.length || changes[0].t > 0) changes.unshift({ t: 0, v: 'X' });
  return changes.map((cue, i) => {
    const end = changes[i + 1]?.t ?? p.duration;
    return { ...p, duration: round(end - cue.t), pad: i === changes.length - 1 ? p.pad : 0,
      character: cue.v, audioOffset: round(cue.t) };
  }).filter((x) => x.duration > 0);
}

/**
 * An oversized step: the engine clamps it to the slide's last build, so this
 * always renders a slide fully built however many steps it turns out to have.
 * Every slide's FINAL frame is captured here rather than at a counted step, so
 * a miscount can shorten the build-up but can never lose the finished slide.
 */
export const LAST_STEP = 999;

/** A build's own transition plays in this long; the rest of its frame is its last picture, held. */
export const MOTION_WINDOW_S = 1;

const round = (s) => Math.round(s * 1000) / 1000;

/**
 * The schedule: which frame of which slide is on screen, under what audio, for
 * how long.
 *
 * ONE ENTRY PER FRAME, not per slide. A silent slide with builds is a sequence
 * — the slide bare, then each build revealed — because a video of a built slide
 * that opens fully built has thrown away the thing the builds were for. A
 * A NARRATED slide follows its own notes: where those notes are segmented by
 * ⟨CLICK⟩ and the segment count matches the build count, segment k narrates
 * build step k and holds for that segment's REAL audio. Nothing is inferred —
 * the markers are the author's, tools/voiceover.mjs synthesises one file per
 * segment, and this reads their ffprobe'd durations. A narrated slide with no
 * markers, or a count that does not line up, is one fully-built still for the
 * length of its audio, as it always was.
 *
 * Timing, for a silent slide with `b` build steps (so `b + 1` frames): EVERY
 * frame holds for the slide's hold, so a build lands at the pace the rest of
 * the deck moves at and the deck gets longer the more it builds. Splitting the
 * hold across the frames instead — keeping the deck's length fixed — was tried
 * first and reads far too fast: the more a slide has to say, the less time each
 * beat of it got, which is exactly backwards. `buildHold` overrides the
 * build-up frames alone, for a deck that wants its builds quicker (or slower)
 * than its slides.
 *
 * @param {Array|null} manifest   manifest.slides from tools/voiceover.mjs
 *                                ({ file } per slide, null for silent slides) —
 *                                or null for a fully silent deck
 * @param {object} durations      audio file → real (ffprobe) seconds
 * @param {number[]} holds        per-slide hold seconds (one per section)
 * @param {{from,to}} [range]     1-based inclusive slide range
 * @param {object} [opts]         steps: per-slide build-step counts (null ⇒ one
 *                                frame per slide); buildHold: seconds per
 *                                build-up frame (null ⇒ the slide's own hold);
 *                                pauses: per-slide data-narration-pause seconds
 *                                added to a NARRATED slide's finished frame;
 *                                marks: pauseMarks — ⟨PAUSE⟩ seconds per frame
 *                                added to a SILENT one (narrated audio has them)
 * @returns {Array<{slide, step, audio, duration, pad}>}  audio null ⇒ silent hold;
 *                                `pad` is the silence ffmpeg appends to the audio
 */
export function planTimeline(manifest, durations, holds, range = null, { steps = null, buildHold = null, pauses = null, marks = null, onWarn = null } = {}) {
  const from = range?.from ?? 1;
  const to = range?.to ?? holds.length;
  const plan = [];
  for (let n = from; n <= to; n++) {
    const entry = manifest?.[n - 1] ?? null;
    const file = entry?.file ?? null;
    const dur = file ? durations?.[file] : null;

    // A narrated slide whose notes are segmented by ⟨CLICK⟩ builds AS IT
    // SPEAKS: segment k narrates build step k. That rule is not invented here —
    // src/core/narration.js already speaks live narration that way ("exactly
    // like a presenter reading the notes and clicking between segments"), and
    // captions, rehearse mode and the notes editor all run on the same
    // segmentation. This makes the recorded render the mirror of it.
    const segs = entry?.segments ?? null;
    const builds = steps?.[n - 1] ?? 0;
    // The slide's own beat rides on the tail of its finished frame — the one
    // place the live deck pauses too. A silent slide has no narration to pause
    // after; --hold and data-video-hold are its knobs.
    const tail = TAIL_SECONDS + (pauses?.[n - 1] ?? 0);
    if (Number.isFinite(dur) && segs?.length && builds) {
      const times = segs.map((sg) => durations?.[sg.file]);
      if (segs.length === builds + 1 && times.every((t) => Number.isFinite(t))) {
        segs.forEach((sg, k) => {
          const last = k === segs.length - 1;
          plan.push({
            slide: n,
            step: last ? LAST_STEP : k,
            audio: sg.file,
            // Only the finished slide gets the breath. A build that paused for
            // it would read as hesitation rather than as a beat.
            duration: round(times[k] + (last ? tail : 0)),
            pad: last ? tail : 0,
          });
        });
        continue;
      }
      // A marker count that does not match the build count is the author's to
      // fix, and guessing which build a segment belongs to would bake a wrong
      // sync into an mp4 — worse than no sync. Say which slide, and render it
      // the way an unsegmented one renders.
      onWarn?.(`slide ${n}: ${segs.length} narration segment${segs.length === 1 ? '' : 's'}`
        + ` but ${builds + 1} frames (${builds} build${builds === 1 ? '' : 's'} + the finished slide)`
        + ' — narrating the whole slide over one still instead');
    }

    if (Number.isFinite(dur)) {
      plan.push({ slide: n, step: LAST_STEP, audio: file, duration: round(dur + tail), pad: tail });
      continue;
    }
    // No audio to carry them, so a silent frame holds its ⟨PAUSE⟩ markers
    // itself — the same seconds a narrated one has baked into its file.
    const hold = holds[n - 1];
    const mark = (k) => marks?.[n - 1]?.[k] ?? 0;
    if (!builds) { plan.push({ slide: n, step: LAST_STEP, audio: null, duration: round(hold + mark(0)) }); continue; }
    const each = buildHold ?? hold;
    for (let k = 0; k < builds; k++) plan.push({ slide: n, step: k, audio: null, duration: round(each + mark(k)) });
    plan.push({ slide: n, step: LAST_STEP, audio: null, duration: round(hold + mark(builds)) });
  }
  return plan;
}

/**
 * A joined track's slide that plays as one file (no builds to step) is played
 * beat by beat instead, over the same frame: who is on screen is the voice of
 * each beat (DIALOGUE), as the deck plays a joined track's beat files in turn.
 * Each beat keeps the gap the slide file had after it (`gap`), and the last
 * the slide's own tail, so the timing is the slide file's.
 */
export function splitDialogueBeats(plan, narration, durations, gap = 0.35) {
  if (narration?.recorder !== 'dialogue') return plan;
  const beats = plan.flatMap((p) => {
    const entry = narration.slides?.[p.slide - 1];
    const segs = entry?.segments ?? [];
    if (!p.audio || p.audio !== entry?.file || segs.length < 2) return [p];
    const times = segs.map((sg) => durations?.[sg.file]);
    if (!times.every((t) => Number.isFinite(t))) return [p];
    return segs.map((sg, k) => {
      const pad = k === segs.length - 1 ? p.pad ?? 0 : (narration.gap ?? gap);
      return { ...p, audio: sg.file, duration: round(times[k] + pad), pad };
    });
  });
  // …and a beat in turns into its turns, so each turn shows its own speaker:
  // the pause between two turns is the one the beat's file was joined with
  return beats.flatMap((p) => {
    const turns = beatRecord(narration, p)?.turns ?? [];
    if (turns.length < 2 || !turns.every((t) => t.file && Number.isFinite(durations?.[t.file]))) return [p];
    return turns.map((t, j) => {
      const pad = j === turns.length - 1 ? p.pad ?? 0 : Math.max(0, round(turns[j + 1].at - t.at - t.dur));
      return { ...p, audio: t.file, duration: round(durations[t.file] + pad), pad };
    });
  });
}

/** The joined track's record of the beat a plan entry plays, by its file: `voices[k]` of its slide, or null. */
function beatRecord(narration, p) {
  const entry = narration?.slides?.[p.slide - 1];
  if (!entry || !p.audio) return null;
  const segs = entry.segments ?? [];
  const k = segs.length ? segs.findIndex((sg) => sg.file === p.audio) : p.audio === entry.file ? 0 : -1;
  return k >= 0 ? entry.voices?.[k] ?? null : null;
}

/**
 * How each container is encoded, at each quality.
 *
 * `standard` for mp4 is what this command always wrote (x264's own defaults,
 * AAC at 128k), so a render that asks for nothing comes out as it did. WebM is
 * VP9 in constant-quality mode (`-b:v 0` is what makes `-crf` mean that) with
 * Opus, which takes 48 kHz and nothing else — so its silent segments are
 * synthesized at 48 kHz too, or the concat's `-c copy` audio would change rate
 * mid-file. Draft trades VP9's quality search for speed (`realtime`), because a
 * draft is for checking the timing, not the picture.
 */
const X264 = { draft: { preset: 'veryfast', crf: '28' }, standard: { preset: 'medium', crf: '23' }, high: { preset: 'slow', crf: '18' } };
const VP9 = { draft: { crf: '40', deadline: 'realtime', cpu: '8' }, standard: { crf: '32', deadline: 'good', cpu: '4' }, high: { crf: '24', deadline: 'good', cpu: '2' } };
const AUDIO_KBPS = { draft: '96k', standard: '128k', high: '192k' };
const H264 = {
  faststart: true, subtitleCodec: 'mov_text', subtitleExt: 'srt', sampleRate: 44100,
  video: (q, moving = false) => ['-c:v', 'libx264', ...(moving ? [] : ['-tune', 'stillimage']), '-pix_fmt', 'yuv420p', '-preset', X264[q].preset, '-crf', X264[q].crf],
  audio: (q) => ['-c:a', 'aac', '-b:a', AUDIO_KBPS[q], '-ar', '44100', '-ac', '2'],
};
export const ENCODINGS = {
  mp4: { ext: 'mp4', ...H264 },
  mov: { ext: 'mov', ...H264 },
  webm: {
    ext: 'webm', faststart: false, subtitleCodec: 'webvtt', subtitleExt: 'vtt', sampleRate: 48000,
    video: (q) => ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', '-b:v', '0', '-crf', VP9[q].crf,
      '-deadline', VP9[q].deadline, '-cpu-used', VP9[q].cpu, '-row-mt', '1'],
    audio: (q) => ['-c:a', 'libopus', '-b:a', AUDIO_KBPS[q], '-ar', '48000', '-ac', '2'],
  },
};

/**
 * ffmpeg argv for one slide's segment: the still looped at --fps under its
 * audio, or a moving frame's sequence (`frames`) with its last picture held. Narrated slides pad the audio with `pad` — the tail, plus whatever
 * beat the slide asked for (`data-narration-pause`) — and stop there; silent
 * slides synthesize the same stereo/44.1k silence (anullsrc), so every segment
 * carries an audio stream and the concat-demuxer's `-c copy` audio track never
 * goes discontinuous. -t bounds both the infinite loop and the infinite
 * anullsrc (-shortest can't end a segment whose streams are both endless).
 */
export function segmentArgs({ frame, frames = null, audio, audioOffset = 0, duration, fps, out, pad = TAIL_SECONDS, format = 'mp4', quality = 'standard', face = null, size = null }) {
  const enc = ENCODINGS[format];
  // A moving segment reads a numbered sequence (`frames: { pattern, count }`)
  // and holds its last picture for whatever the sequence does not cover, so
  // the segment is as long as the still would have been.
  const rest = frames ? Math.max(0, duration - frames.count / fps) : 0;
  if (face && audio && size) return faceSegmentArgs({ frame, frames, rest, audio, audioOffset, duration, fps, out, pad, enc, quality, face, size });
  return [
    '-y', ...(frames
      ? ['-framerate', String(fps), '-i', frames.pattern]
      : ['-loop', '1', '-framerate', String(fps), '-i', frame]),
    ...(audio
      ? [...(audioOffset ? ['-ss', Number(audioOffset).toFixed(3)] : []), '-i', audio, '-af', `apad=pad_dur=${pad}`]
      : ['-f', 'lavfi', '-i', `anullsrc=channel_layout=stereo:sample_rate=${enc.sampleRate}`]),
    ...(rest > 0 ? ['-vf', `tpad=stop_mode=clone:stop_duration=${rest.toFixed(3)}`] : []),
    ...enc.video(quality, !!frames), ...enc.audio(quality),
    '-t', Number(duration).toFixed(3), ...(enc.faststart ? ['-movflags', '+faststart'] : []), out,
  ];
}

/**
 * segmentArgs with your face in it: the medallion over the still, cut round
 * in the corner (`corner`), or the face alone over the whole frame, cropped
 * to fill it and zoomed on itself the way the deck's `transform-origin: 50%
 * 40%` zooms it (`full`). The clip is exactly as long as the audio (the
 * recorder made it so); it holds its last frame through the slide's breath,
 * as the deck holds it between beats. Same encoder, frame rate and size as
 * every other segment, so the concat's `-c copy` still joins them.
 */
function faceSegmentArgs({ frame, frames, rest, audio, audioOffset = 0, duration, fps, out, pad, enc, quality, face, size }) {
  const { w, h } = size;
  const hold = `tpad=stop_mode=clone:stop_duration=${Number(pad + 1).toFixed(3)}`;
  const key = faceKeyParams(face.key);
  const crop = face.faceCrop;
  const mask = [];
  const rgb = ['r(X,Y)', 'g(X,Y)', 'b(X,Y)'];
  if (key) {
    const other = `max(${rgb.filter((_, i) => i !== key.channel).join(',')})`;
    const excess = `(${rgb[key.channel]}-${other})`;
    const opacity = `clip((${key.high}-${excess})/${key.high - key.low},0,1)`;
    mask.push(opacity);
    if (face.faceSpill !== false) rgb[key.channel] = `min(${rgb[key.channel]},${other})`;
  }
  if (crop) {
    mask.push(`gte(X,W*${crop.left / 100})*lt(X,W*${1 - crop.right / 100})`,
      `gte(Y,H*${crop.top / 100})*lt(Y,H*${1 - crop.bottom / 100})`);
  }
  const footageFilter = mask.length
    ? `format=gbrap,geq=r='${rgb[0]}':g='${rgb[1]}':b='${rgb[2]}':a='alpha(X,Y)*${mask.join('*')}':i=nearest,` : '';
  const full = face.kind === 'full' || face.kind === 'overlay';
  const width = full ? w : face.frame?.diameter ?? FACE_CORNER_PX.size;
  const height = full ? h : width;
  let graph = `[2:v]fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=increase,`
    + `${crop ? footageFilter : ''}crop=${width}:${height},setsar=1,${hold},${crop ? '' : footageFilter}format=yuva420p,`;
  if (face.zoom !== 1) {
    const zw = Math.ceil(width * face.zoom / 2) * 2;
    const zh = Math.ceil(height * face.zoom / 2) * 2;
    graph += `scale=${zw}:${zh},` + (face.zoom < 1
      ? `pad=${width}:${height}:(ow-iw)/2:oh-ih:color=black@0,`
      : `crop=${width}:${height}:(iw-${width})/2:(ih-${height})*0.4,`);
  }
  if (full) {
    if (key || crop || face.zoom < 1 || face.kind === 'overlay') {
      const bg = face.keep ? '3:v' : '0:v';
      const slide = face.kind === 'overlay' && rest > 0 ? `tpad=stop_mode=clone:stop_duration=${rest.toFixed(3)}[s];[s]` : '';
      graph += `format=yuva420p[fg];[${bg}]${slide}[fg]overlay=eof_action=repeat,`;
    }
    graph += 'format=yuv420p' + (face.keep ? '[f];[f][0:v]overlay=eof_action=repeat,format=yuv420p[v]' : '[v]');
  } else {
    const d = width;
    const m = FACE_CORNER_PX.margin;
    const radius = face.frame?.radius ?? d / 2;
    const dx = `max(abs(X-${d / 2})-${d / 2 - radius},0)`;
    const dy = `max(abs(Y-${d / 2})-${d / 2 - radius},0)`;
    graph += `geq=lum='lum(X,Y)':cb='cb(X,Y)':cr='cr(X,Y)':a='if(lte(hypot(${dx},${dy}),${radius}),alpha(X,Y),0)':i=nearest[f];`
      // the corner the slide names (data-face="top-left"), else the deck's bottom right
      + `[0:v]${rest > 0 ? `tpad=stop_mode=clone:stop_duration=${rest.toFixed(3)},` : ''}setsar=1[s];[s][f]overlay=`
      + `${face.frame?.x ?? (/l$/.test(face.at ?? '') ? m : w - d - m)}:${face.frame?.y ?? (/^t/.test(face.at ?? '') ? m : h - d - m)}:eof_action=repeat,format=yuv420p[v]`;
  }
  return [
    '-y', ...(frames
      ? ['-framerate', String(fps), '-i', frames.pattern]
      : ['-loop', '1', '-framerate', String(fps), '-i', frame]),
    ...(audioOffset ? ['-ss', Number(audioOffset).toFixed(3)] : []), '-i', audio, '-i', face.clip,
    ...(face.background ? ['-loop', '1', '-framerate', String(fps), '-i', face.background] : []),
    '-filter_complex', `${graph};[1:a]apad=pad_dur=${pad}[a]`,
    '-map', '[v]', '-map', '[a]', '-r', String(fps),
    ...enc.video(quality, true), ...enc.audio(quality),
    '-t', Number(duration).toFixed(3), ...(enc.faststart ? ['-movflags', '+faststart'] : []), out,
  ];
}

/** The concat-demuxer list: one `file '…'` line per segment, quotes escaped. */
export function concatList(segments) {
  return segments.map((s) => `file '${s.replaceAll("'", "'\\''")}'`).join('\n') + '\n';
}

/**
 * ffmpeg argv joining the segments into the output without re-encoding — and,
 * when there are subtitles to embed, mapping them in as a track of the
 * container's own kind (the only step that encodes anything, and it is text).
 */
export function concatArgs(input, out, { format = 'mp4', subtitles = null, concat = true, lang = null, audio = false, comment = null } = {}) {
  const enc = ENCODINGS[format];
  const code = iso639b(lang);
  return ['-y', ...(concat ? ['-f', 'concat', '-safe', '0'] : []), '-i', input,
    ...(subtitles ? ['-i', subtitles, '-map', '0', '-map', '1'] : []),
    '-c', 'copy', ...(subtitles ? ['-c:s', enc.subtitleCodec] : []),
    ...(code && audio ? ['-metadata:s:a:0', `language=${code}`] : []),
    ...(code && subtitles ? ['-metadata:s:s:0', `language=${code}`] : []),
    ...(comment ? ['-metadata', `comment=${comment}`] : []),
    ...(enc.faststart ? ['-movflags', '+faststart'] : []), out];
}

/** A subtitle longer than this is split into cues of its own; two lines of about half each is what a player shows. */
export const CUE_MAX_CHARS = 84;

/**
 * The longest cue for a language (SPEC TRANSLATION_VOICE): two lines of 42 for
 * a language written in words, and of what a reader takes in at a glance for
 * one written without spaces (Japanese 13 a line, Chinese and Korean 16,
 * the lengths broadcasters set).
 */
export function cueMaxChars(lang) {
  let script = null;
  try { script = lang ? new Intl.Locale(lang).maximize().script : null; } catch { script = null; }
  if (script === 'Jpan') return 26;
  if (script === 'Hans' || script === 'Hant' || script === 'Kore') return 32;
  return CUE_MAX_CHARS;
}

/** Words into runs of at most `max` characters, never mid-word. */
function chunkCue(text, max) {
  if (text.length <= max) return [text];
  // a language written without spaces is cut by characters
  if (!/\s/.test(text)) return text.match(new RegExp(`[\\s\\S]{1,${max}}`, 'gu')) ?? [text];
  const out = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line && line.length + 1 + word.length > max) { out.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(line);
  return out;
}

/** One cue's text on at most two lines, broken at the space nearest the middle. */
function wrapCue(text, line = CUE_MAX_CHARS / 2) {
  if (text.length <= line) return text;
  const mid = text.length / 2;
  if (!/\s/.test(text)) return `${text.slice(0, Math.ceil(mid))}\n${text.slice(Math.ceil(mid))}`;
  let at = -1;
  for (let i = text.indexOf(' '); i >= 0; i = text.indexOf(' ', i + 1)) if (at < 0 || Math.abs(i - mid) < Math.abs(at - mid)) at = i;
  return at < 0 ? text : `${text.slice(0, at)}\n${text.slice(at + 1)}`;
}

/**
 * The subtitles of a render: what each narrated frame SAYS, timed against the
 * frame's real audio.
 *
 * The unit is the sentence, split by the very function the live captions use
 * (`splitSentences`, shared/sentences.mjs), so a video's subtitles break
 * where the deck's captions do. Within one beat the audio is ONE file, so
 * where a sentence starts inside it is read off the clip's own pauses
 * (`alignToPauses`); a clip with none to read is shared out by length. The breath
 * after a slide (`pad`) carries no caption, and a silent frame none at all.
 * Nor does a ⟨PAUSE⟩ (#560): the script beside a clip keeps its markers, and
 * each one is `holdOf(frame)` seconds of the clip's silence — taken out of the
 * time shared among the words, and left uncaptioned where it falls.
 *
 * @param plan    planTimeline's frames, in order
 * @param textOf  frame → the words its audio speaks, ⟨PAUSE⟩ markers and all
 * @param holdOf  frame → seconds one ⟨PAUSE⟩ holds on its slide
 * @param opts    starts: where each frame really begins in the video (an encoded
 *                segment is whole frames and whole audio packets, so it runs
 *                longer than planned and the plan's own sum drifts, #1312);
 *                silencesOf: frame → its clip's parseSilences
 * @returns {Array<{start, end, text}>} seconds from the start of the video
 */
export function subtitleCues(plan, textOf, holdOf = () => 0, { max = CUE_MAX_CHARS, starts = null, silencesOf = () => [] } = {}) {
  const cues = [];
  let planned = 0;
  for (const [i, p] of plan.entries()) {
    const t = starts?.[i] ?? planned;
    planned += p.duration;
    const speech = p.audio ? Math.max(0, p.duration - (p.pad ?? 0)) : 0;
    const { lead, runs } = speechRuns(speech ? String(textOf(p) ?? '') : '');
    if (!runs.length) continue;
    const hold = holdOf(p);
    // `opens`: the first cue of a sentence. `held`: the ⟨PAUSE⟩ seconds after a cue.
    const pieces = [];
    let held = lead * hold;
    for (const r of runs) {
      // an audio tag is direction for the voice, never a subtitle
      for (const sentence of splitSentences(r.text).map(stripAudioTags).filter(Boolean)) {
        chunkCue(sentence, max).forEach((text, k) => pieces.push({ text, weight: text.length, opens: k === 0, held: 0 }));
      }
      held += r.pause * hold;
      if (pieces.length) pieces.at(-1).held += r.pause * hold;
    }
    const times = alignToPauses(pieces, silencesOf(p) ?? [], speech)
      ?? shareByLength(pieces, lead * hold, Math.max(0, speech - held));
    pieces.forEach((piece, k) => cues.push({
      start: round(t + times[k].start), end: round(t + times[k].end), text: wrapCue(piece.text, max / 2),
    }));
  }
  return cues;
}

/** Cue times in a clip nothing is known about but its length. */
function shareByLength(pieces, from, spoken) {
  const total = pieces.reduce((n, x) => n + x.weight, 0);
  let at = from;
  return pieces.map((x) => {
    const start = at;
    const end = start + spoken * (x.weight / total);
    at = end + x.held;
    return { start, end };
  });
}

/**
 * Cue times in a clip whose pauses are known, or null when they say nothing.
 *
 * Text length predicts how much VOICED time comes before each sentence; the
 * sentence starts where one of the clip's pauses ends. Which pause is whose is
 * settled for the whole clip at once, in order: the choice that keeps every
 * stretch of voice near its predicted length while preferring long pauses (a
 * comma's is short). A sentence the voice ran into without a pause goes
 * unmatched, and it and a long sentence's later cues are placed by length
 * between the matched ones.
 */
function alignToPauses(pieces, silences, speech) {
  const edge = 0.05;
  const from = silences.find((s) => s.start <= edge)?.end ?? 0;
  const to = silences.find((s) => s.start > edge && s.end >= speech - edge)?.start ?? speech;
  const inner = silences.filter((s) => s.start > from && s.end < to);
  if (!silences.length || to <= from) return null;
  // written pauses the detector cannot hear (a noisy room): trust the script
  if (!inner.length && pieces.slice(0, -1).some((x) => x.held)) return null;

  let quiet = 0;
  const gaps = inner.map((s) => {
    const gap = { ...s, length: s.end - s.start, voiced: s.start - from - quiet };
    quiet += gap.length;
    return gap;
  });
  const voiced = to - from - quiet;
  const total = pieces.reduce((n, x) => n + x.weight, 0);
  let before = 0;
  const expected = pieces.map((x) => { const v = voiced * (before / total); before += x.weight; return v; });

  // best[k]: the cheapest matching so far that ends on (cue, gap)
  const SKIP = 3;
  const REWARD = 5;
  const nodes = [{ cue: 0, gap: -1, voiced: 0, cost: 0, prev: null }];
  const step = (a, voicedAt, expectedAt, skipped) => {
    const predicted = expectedAt - expected[a.cue];
    const off = voicedAt - a.voiced - predicted;
    return a.cost + skipped * SKIP + off * off / (2 * (0.06 * predicted + 0.02));
  };
  const openings = pieces.map((x, k) => k).filter((k) => k > 0 && (pieces[k].opens || pieces[k - 1].held));
  const skippedBetween = (a, b) => openings.filter((k) => k > a && k < b).length;
  const pick = (candidates) => candidates.reduce((a, b) => (b.cost < a.cost ? b : a));
  for (const cue of openings) {
    const held = pieces[cue - 1].held;
    const found = gaps.map((g, gap) => {
      const prior = nodes.filter((a) => a.cue < cue && a.gap < gap)
        .map((a) => ({ cue, gap, voiced: g.voiced, prev: a, cost: step(a, g.voiced, expected[cue], skippedBetween(a.cue, cue)) }));
      const node = pick(prior);
      node.cost -= REWARD * Math.min(g.length, Math.max(1, held));
      return node;
    });
    nodes.push(...found);
  }
  let last = pick(nodes.map((a) => ({ prev: a, cost: step(a, voiced, voiced, skippedBetween(a.cue, pieces.length)) }))).prev;
  const matched = new Map();
  const anchors = [{ cue: pieces.length, voiced }];
  for (; last; last = last.prev) {
    anchors.unshift(last);
    if (last.gap >= 0) matched.set(last.cue, gaps[last.gap]);
  }

  const clock = (v) => from + v + gaps.reduce((n, g) => n + (g.voiced <= v ? g.length : 0), 0);
  const starts = [];
  for (let a = 0; a < anchors.length - 1; a++) {
    const [x, y] = [anchors[a], anchors[a + 1]];
    const span = (y.cue < pieces.length ? expected[y.cue] : voiced) - expected[x.cue];
    for (let k = x.cue; k < y.cue; k++) {
      starts.push(matched.get(k)?.end ?? clock(x.voiced + (y.voiced - x.voiced) * ((expected[k] - expected[x.cue]) / span)));
    }
  }
  return pieces.map((x, k) => {
    const start = starts[k];
    if (k === pieces.length - 1) return { start, end: x.held ? to : speech };
    // a written ⟨PAUSE⟩ is a gap, any other silence is bridged
    return { start, end: x.held ? matched.get(k + 1)?.start ?? starts[k + 1] : starts[k + 1] };
  });
}

/** ffmpeg argv that reports a clip's silences on stderr, for parseSilences. */
export function silenceArgs(file) {
  return ['-hide_banner', '-nostats', '-i', file, '-map', '0:a', '-af', 'silencedetect=n=-40dB:d=0.2', '-f', 'null', '-'];
}

/** The silences ffmpeg's silencedetect reports on stderr, as clip-relative `{start, end}` seconds. */
export function parseSilences(log) {
  const out = [];
  let start = null;
  for (const line of String(log ?? '').split('\n')) {
    const a = /silence_start: (-?[\d.]+)/.exec(line);
    if (a) start = Math.max(0, Number(a[1]));
    const b = /silence_end: (-?[\d.]+)/.exec(line);
    if (b && start != null) { out.push({ start, end: Number(b[1]) }); start = null; }
  }
  // an ffmpeg that stops before saying so: silent to the end
  if (start != null) out.push({ start, end: Infinity });
  return out;
}

const stamp = (s, mark) => {
  const ms = Math.round(s * 1000);
  const two = (n) => String(n).padStart(2, '0');
  return `${two(Math.floor(ms / 3600000))}:${two(Math.floor(ms / 60000) % 60)}:${two(Math.floor(ms / 1000) % 60)}${mark}${String(ms % 1000).padStart(3, '0')}`;
};
// An arrow inside a line would read as a timing line to a strict parser.
const safeCue = (text) => text.replaceAll('-->', '→');

/** SubRip: numbered cues, comma before the milliseconds. */
export function toSrt(cues) {
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start, ',')} --> ${stamp(c.end, ',')}\n${safeCue(c.text).replaceAll('<', '‹')}\n`).join('\n');
}

/** WebVTT: a header, a dot before the milliseconds, and `<` / `&` escaped — cue text is markup there. */
export function toVtt(cues, { lang = null } = {}) {
  const esc = (t) => safeCue(t).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
  return `WEBVTT\n${lang ? `Language: ${lang}\n` : ''}\n${cues.map((c) => `${stamp(c.start, '.')} --> ${stamp(c.end, '.')}\n${esc(c.text)}\n`).join('\n')}`;
}

/**
 * The ISO 639-2 code a container tags a stream's language with (`fre` for
 * `fr`), or null for a language not listed: an untagged stream rather than a
 * wrong tag.
 */
export function iso639b(lang) {
  const p = String(lang ?? '').trim().split(/[-_]/)[0].toLowerCase();
  return ({
    en: 'eng', fr: 'fre', de: 'ger', es: 'spa', it: 'ita', pt: 'por', nl: 'dut', ja: 'jpn', zh: 'chi', ko: 'kor',
    ru: 'rus', pl: 'pol', sv: 'swe', da: 'dan', fi: 'fin', no: 'nor', nb: 'nob', tr: 'tur', ar: 'ara', he: 'heb',
    hi: 'hin', cs: 'cze', el: 'gre', hu: 'hun', ro: 'rum', uk: 'ukr', vi: 'vie', th: 'tha', id: 'ind', ca: 'cat',
  })[p] ?? null;
}

/**
 * "Narrated by an AI voice (ElevenLabs)" in the deck's language, English where
 * it has no line of its own. `engine` may be a list: a dialogue's voices
 * (DIALOGUE) name every engine that speaks in the video.
 */
export function disclosureLine(engine, lang) {
  const names = [...new Set([].concat(engine ?? []).filter(Boolean))].map((e) => ENGINE_NAMES[e] ?? e);
  const by = names.length ? ` (${names.join(', ')})` : '';
  const p = String(lang ?? '').split(/[-_]/)[0].toLowerCase();
  const line = ({
    fr: 'Narration par une voix de synthèse', de: 'Gesprochen von einer KI-Stimme', es: 'Narrado por una voz sintética',
    it: 'Narrazione con una voce sintetica', pt: 'Narrado por uma voz sintética', nl: 'Ingesproken door een AI-stem',
    ja: 'AI音声によるナレーション', zh: '由AI合成语音讲解', ko: 'AI 음성 내레이션',
  })[p] ?? 'Narrated by an AI voice';
  return `${line}${by}`;
}
const ENGINE_NAMES = { elevenlabs: 'ElevenLabs', gemini: 'Gemini', chirp: 'Google Chirp', piper: 'Piper', say: 'macOS', sapi: 'Windows' };

/** The deck with the disclosure line on its first slide, for the frames of a render. */
export function withDisclosure(html, line) {
  const esc = String(line).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  let done = false;
  return String(html).replace(/<\/section>/i, (m) => { done = true; return `<p class="decklight-disclose" data-decklight-disclose>${esc}</p>${m}`; }) + (done ? '' : '');
}

/** ffprobe argv for a file's real duration in seconds (prints one number). */
export function ffprobeArgs(file) {
  return ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1', file];
}

/**
 * A folder recorded by hand, read off the disk: what a manifest would say
 * about its files, and nothing it would say about the notes. Your own voice
 * (`narrate --mic`) wrote no manifest, and a folder of `slide-NN.wav` with its
 * `slide-NN-KK.wav` beats is everything a render plays; with no hash per
 * slide, the freshness check counts it as hand-recorded and says so.
 * Null when the folder holds no whole-slide audio at all.
 */
export function folderNarration(dir) {
  let names;
  try { names = readdirSync(dir); } catch { return null; }
  const EXT = ['wav', 'm4a', 'mp3'];   // a folder holding two, the recorder's first
  const whole = new Map();
  const beats = new Map();
  for (const f of names) {
    const m = /^slide-(\d+)(?:-(\d+))?\.(wav|m4a|mp3)$/.exec(f);
    if (!m) continue;
    const n = Number(m[1]);
    if (m[2] == null) {
      const had = whole.get(n);
      if (!had || EXT.indexOf(m[3]) < EXT.indexOf(had.split('.').pop())) whole.set(n, f);
    } else {
      if (!beats.has(n)) beats.set(n, new Map());
      const k = Number(m[2]);
      const had = beats.get(n).get(k);
      if (!had || EXT.indexOf(m[3]) < EXT.indexOf(had.split('.').pop())) beats.get(n).set(k, f);
    }
  }
  if (!whole.size) return null;
  const slides = [];
  for (let n = 1; n <= Math.max(...whole.keys()); n++) {
    const file = whole.get(n);
    if (!file) { slides.push(null); continue; }
    const segs = [...(beats.get(n) ?? new Map()).entries()].sort((a, b) => a[0] - b[0]).map(([, f]) => ({ file: f }));
    slides.push(segs.length ? { file, segments: segs } : { file });
  }
  return { dir, slides, engine: undefined, model: undefined, voice: undefined, style: undefined };
}

/**
 * Where the narration lives: --narration <dir> (its manifest, else the audio
 * files in it, recorded by hand) → <deckdir>/voiceover/manifest.json → null
 * (a silent deck).
 * @returns {{ dir, slides }|null}
 */
export function resolveNarration(deckPath, narrationDir, { allowEmpty = false } = {}) {
  const load = (dir, required) => {
    const path = join(dir, 'manifest.json');
    if (!existsSync(path)) {
      if (required) {
        const byHand = folderNarration(dir);
        if (byHand) return byHand;
        if (allowEmpty) return { dir, slides: [] };
        throw new Error(`--narration: no manifest.json and no slide-NN audio in ${dir} — `
          + 'record it first (decklight narrate, or decklight video --voiceover)');
      }
      return null;
    }
    const m = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(m?.slides)) {
      throw new Error(`${path}: not a voiceover manifest (no slides array) — regenerate it with tools/voiceover.mjs`);
    }
    // the header rides along: the freshness check hashes the deck's notes under it
    return { dir, slides: m.slides, engine: m.engine, model: m.model, voice: m.voice, voiceId: m.voiceId, style: m.style, format: m.format, recorder: m.recorder,
      ...(m.faceKey ? { faceKey: m.faceKey } : {}), ...(m.faceZoom ? { faceZoom: m.faceZoom } : {}), faceCrop: m.faceCrop, faceSpill: m.faceSpill };
  };
  if (narrationDir) return load(resolve(narrationDir), true);
  return load(join(resolve(deckPath, '..'), defaultTrackDir(resolve(deckPath))), false);
}

/**
 * The AI engines a track speaks with over `range`: its header's, or for a
 * dialogue's joined track (DIALOGUE) every engine a beat of it was voiced by.
 * Empty for a track that is all recordings.
 */
export function trackEngines(narration, range = null) {
  if (narration?.recorder !== 'dialogue') return narration?.engine ? [narration.engine] : [];
  const out = new Set();
  (narration.slides ?? []).forEach((entry, i) => {
    if (range && (i + 1 < range.from || i + 1 > range.to)) return;
    for (const v of entry?.voices ?? []) {
      for (const s of v?.source?.turns ?? [v?.source]) if (s?.engine) out.add(s.engine);
    }
  });
  return [...out];
}

/**
 * A deck in several voices: its joined track, built where it is out of step,
 * as the folder to export from. Null for a deck with no voices. Throws when a
 * beat has nobody's audio, naming the beats to record.
 */
export async function dialogueTrackFor(deck, html, { log = console.log } = {}) {
  // read off the config alone: a deck with no voices loads nothing more
  const { deckConfig } = await import('../cli/runtime-link.mjs');
  const { deckVoices } = await import('../shared/voice-marks.mjs');
  const voices = deckVoices(deckConfig(html)?.narration);
  if (!voices) return null;
  const { dialogueVoicers } = await import('../cli/narrate-dialogue.mjs');
  const { buildDialogueTrack, dialogueDir } = await import('./dialogue-track.mjs');
  const { findEncoder } = await import('./narration-synth.mjs');
  const dir = join(resolve(deck, '..'), dialogueDir(resolve(deck)));
  log(`  narration: the joined track of ${voices.length} voices (${dialogueDir(resolve(deck))}/), rebuilt where it is out of step`);
  const { voicerFor, close } = await dialogueVoicers({ html, dir, log });
  let r;
  try {
    r = await buildDialogueTrack({ html, deckPath: deck, voices, dir, voicerFor, haveFfmpeg: findEncoder() === 'ffmpeg', log });
  } finally { close(); }
  if (r.missing.length) {
    const list = r.missing.map((m) => `slide ${m.slide} beat ${m.beat} (${m.voice})`).join(', ');
    throw new Error(`the joined track has no audio for ${list}: record ${r.missing.length === 1 ? 'it' : 'them'} first `
      + `(decklight narrate ${basename(deck)} --check says how), or pass --narration <dir>`);
  }
  return dir;
}

/** Check the chosen track without writing audio, sidecars, or video. */
export async function checkVideoTrack(html, narration, range, { face = true, character, rhubarb } = {}) {
  const report = { missing: [], stale: [], lipsync: [] };
  if (!narration) return report;
  const texts = slideTexts(html);
  const hidden = sectionBodies(html).map(isHiddenSection);
  const faces = extractFaces(html);
  const { on } = characterPlan(character, characterMode(html), !face);
  const checkVisemes = on ? visemeCheck(narration.dir, rhubarb) : null;
  const { stale } = staleSlides(narration, texts, range, priorSlideTexts(html));
  const oldNotes = new Set(stale);
  const manualBeats = narration.engine ? null : slideBeats(html);
  const checked = new Set();
  for (let n = range.from; n <= range.to; n++) {
    if (hidden[n - 1]) continue;
    const entry = narration.slides[n - 1];
    if (oldNotes.has(n) || (manualBeats && scriptDrift(entry, manualBeats[n - 1]))) report.stale.push(n);
    const files = [entry?.file, ...(entry?.segments ?? []).map((segment) => segment.file)];
    const recordedBeats = entry?.segments?.length ?? 0;
    const missingBeat = recordedBeats > 0 && recordedBeats < (entry.beats?.length
      ?? (entry.hash ? 0 : manualBeats?.[n - 1]?.length ?? 0));
    if (missingBeat || ((hasWords(texts[n - 1] ?? '') || entry)
      && files.some((file) => !file || !existsSync(join(narration.dir, file))))) {
      report.missing.push(n);
    }
    if (!checkVisemes) continue;
    for (const audioName of files) {
      if (!audioName || checked.has(audioName)) continue;
      const p = { slide: n, audio: audioName };
      const audio = join(narration.dir, audioName);
      if (!existsSync(audio) || exportFaceLayout(p, faces).kind === 'hide' || (character !== 'viseme' && faceFor(p, { narration, faces }))) continue;
      checked.add(audioName);
      const file = audio.replace(/\.[^.]+$/, '.visemes.json');
      const { why, tl } = checkVisemes({ audio, file });
      let mismatch = why;
      // Older sidecars may only have a duration to compare.
      if (!mismatch && typeof tl.audio !== 'string' && !audio.endsWith('.wav')) {
        let duration;
        try { duration = Number((await run('ffprobe', ffprobeArgs(audio), { timeout: PROBE_MS })).stdout.trim()); } catch { /* unavailable */ }
        mismatch = visemeMismatch(tl, { duration });
      }
      if (mismatch) report.lipsync.push({ slide: n, audio: audioName, why: mismatch });
    }
  }
  return report;
}

/**
 * Re-voice a machine-voiced track's stale slides, before a render (#553).
 *
 * A slide whose notes changed since it was voiced would speak against its own
 * captions, so the render refuses it (#536). When the track was voiced by an
 * ENGINE — its manifest header names one — and that engine is available here,
 * the refusal has an obvious fix the render can make itself: voice just those
 * slides again, in the track's own engine, model, voice and style, into its
 * own format and file names. That is a range-scoped call into the one
 * synthesis core every producer of a track shares (tools/narration-synth.mjs,
 * #555), so the refreshed slide is exactly what `voiceover` or the deck's
 * recorder would have written, and the freshness check it then passes is the
 * same hash.
 *
 * Returns `{ ok: true }` once every stale slide is voiced, or `{ ok: false,
 * why }` for a track that cannot be re-voiced — a human take (no engine), or an
 * engine this machine cannot run (no key, no model) — naming what is missing.
 * Before any synthesis it says how many clips it will ask for, from which
 * engine: on a cloud engine that is money, and the clip cache makes any
 * sentence already paid for free.
 */
export async function revoiceStale({
  html, narration, stale, log = console.log, env = process.env,
  create = createEngine, status = engineStatus, cache = createTtsCache(),
  lipsync = lipsyncAfterVoicing, missing = [], onSlide = null, signal = null,
}) {
  const { dir, engine } = narration;
  if (!engine || !ENGINES.includes(engine)) {
    return { ok: false, why: `${basename(dir)}/ names no engine it was voiced with — a take in somebody's own voice is re-recorded, not re-voiced` };
  }
  // the engine's settings as the edit server passes them to voiceover: the
  // environment, then tts.json for THIS engine
  const saved = loadTtsConfig(env);
  const savedFor = saved?.engine === engine ? saved : null;
  const project = env.GOOGLE_CLOUD_PROJECT ?? saved?.project ?? null;
  const dataDir = savedFor?.dataDir ?? (engine === 'piper' ? piperModelDir(env) : null);
  const voice = narration.voice ?? undefined;
  if (!voice && !narration.voiceId) {
    return { ok: false, why: `${basename(dir)}/ has no recorded voice — set it in the voice panel before regenerating` };
  }
  const st = status(engine, { env, project, dataDir, voice: engine === 'piper' ? (voice ?? narration.model) : voice });
  if (!st.ready) {
    const b = engineBlocker(st, { env });
    return { ok: false, why: `it was voiced by ${engine}, which ${b ? `${b.why} — ${b.fix}` : `is not available here (${st.reason})`}` };
  }
  let tts;
  try {
    tts = create({
      engine, voice, project, dataDir, env,
      // the model is identity only where an engine has more than one per voice
      model: engine === 'elevenlabs' || engine === 'gemini' ? (narration.model ?? undefined) : undefined,
      format: savedFor?.format,
    });
  } catch (e) {
    return { ok: false, why: `it was voiced by ${engine}, which cannot start here — ${e.message}` };
  }
  try {
    const raw = slideNotes(html);
    const clips = stale.reduce((sum, n) => sum + (notesSegments(raw[n - 1] ?? '')?.length ?? 1), 0);
    log(`  re-voicing ${stale.length === 1 ? `slide ${stale[0]}` : `slides ${stale.join(', ')}`} in the track's own voice — `
      + `${clips} clip${clips === 1 ? '' : 's'} from ${engine}${voice ? ` (${voice})` : ''}`
      + `${typeof tts.cost === 'string' ? `, ${tts.cost}` : ''}; any sentence already voiced comes from the clip cache`);
    for (const [i, n] of stale.entries()) {
      signal?.throwIfAborted();
      const prev = readTrack(dir);
      await synthesizeSlides({
        html, dir, tts, voice, voiceId: narration.voiceId, style: narration.style ?? undefined,
        format: trackFormat(prev) ?? 'wav', range: { from: n, to: n }, prev, cache, log,
        force: missing.includes(n),
      });
      onSlide?.(i + 1, stale.length);
    }
    // the re-voiced slides' lip-sync, cut from their new audio in one parallel
    // run (#1244) — before the export checks every sidecar it will play
    if (lipsync) await lipsync({ html, dir, log });
    return { ok: true };
  } catch (e) {
    return { ok: false, why: e.message };
  } finally {
    tts.synth.close?.();
  }
}

const have = (bin) => {
  try { runBounded(bin, ['-version'], { stdio: 'ignore', timeout: PROBE_MS }); return true; }
  catch (e) { return e?.code !== 'ENOENT'; }
};

const FIGURE_SELECTOR = '[data-figure][data-count]';
const FIGURE_MODULE = '/decklight-video/figure-count.mjs';

/**
 * The probe that answers "how many build steps does each slide have?".
 *
 * Asked of the DECK, in a browser, because that is the only place the answer
 * exists: grouping is the runtime's (`src/core/builds.js` — `data-build-stay`,
 * `data-build-self`, nesting, ⟨CLICK⟩ markers), and a second counter written in
 * Node would be a copy that drifts. It reads the count the same way the capture
 * URLs do: `goto(n, LAST_STEP)` clamps, so the resulting `state.step` IS the
 * slide's last step.
 *
 * Injected only for this one load, never for the frame captures — a probe that
 * called `goto` during a screenshot would photograph the wrong slide.
 */
const stepProbe = (width, height) => `<script>
(function () {
  // 0 still · 1 only its builds move · 2 it animates (SMIL, or a CSS animation
  // that loops or outlasts a build's window). The slide's own entry animation
  // is on the section itself and does not count: a cut between slides stays a cut.
  function motion(d, i) {
    var sec = d._sections[i - 1];
    if (d._hasWrittenText?.(i)) return 2;
    var inside = function (a) { var t = a.effect && a.effect.target; return t && t !== sec && sec.contains(t); };
    var long = function (a) { return !(a instanceof CSSTransition) && a.effect.getComputedTiming().endTime > ${MOTION_WINDOW_S * 1000}; };
    if (sec.querySelector('animate, animateMotion, animateTransform, set') || document.getAnimations().filter(inside).some(long)) return 2;
    d.goto(i, 0);
    document.getAnimations().forEach(function (a) { try { a.finish(); } catch (e) {} });
    d.goto(i, 1);
    return d.state.step > 0 && document.getAnimations().some(inside) ? 1 : 0;
  }
  function report() {
    var d = window.__decklightProbe, out = [], moves = [];
    // --dump-dom uses the browser's window size. CDP captures the requested
    // viewport. Lay out the probe at that same viewport before reading boxes.
    var root = document.querySelector('.decklight');
    if (root) { root.style.width = '${width}px'; root.style.height = '${height}px'; window.Decklight?.__runtime?.(root)?.reflow?.(); }
    try {
      for (var i = 1; i <= d.state.totalSlides; i++) { d.goto(i, ${LAST_STEP}); out.push(d.state.step); }
    } catch (e) { out = ['err', String(e && e.message)]; }
    try {
      for (var j = 1; j <= d.state.totalSlides; j++) {
        d.goto(j, ${LAST_STEP});
        var kind = motion(d, j);
        var values = d._sections[j - 1].querySelectorAll('${FIGURE_SELECTOR}');
        if (!values.length || matchMedia('(prefers-reduced-motion: reduce)').matches) { moves.push(kind); continue; }
        var rec = d._records[j - 1], steps = new Map();
        rec.groups.forEach((group, i) => group.forEach(k => steps.set(rec.steps[k].el, i + 1)));
        moves.push({ kind, figures: Array.from(values, el => steps.get(el.closest('.build-step')) ?? 0) });
      }
    } catch (e) { moves = []; }
    var pre = document.createElement('pre');
    pre.textContent = 'DECKLIGHT-BUILD-STEPS ' + JSON.stringify(out) + '\\nDECKLIGHT-MOTION ' + JSON.stringify(moves);
    document.body.appendChild(pre);
    var planner = d?.character?.placement;
    var cfg = planner?.settings();
    var faces = d?._sections?.map(s => planner ? planner.attribute(s) : s.getAttribute('data-face'));
    var placements = planner && out.map((last, i) => Array.from({length: last + 1}, (_, step) => {
      var slideCfg = planner.settings(i + 1);
      return framed(planner.resolve(i + 1, step + 1), i, slideCfg);
    }));
    var pairs = planner?.places && out.map((last, i) => Array.from({length: last + 1}, (_, step) =>
      Object.fromEntries(Object.entries(planner.places(i + 1, step + 1) ?? {}).map(([id, at]) => [id, framed(at, i, planner.settings(i + 1))]))));
    function framed(at, i, slideCfg) {
      if (at.kind !== 'corner') return at;
      var frame = document.createElement('div');
      frame.className = 'decklight-character show mode-video';
      d.character.placeOverlay(frame, at, i + 1);
      frame.style.transition = 'none';
      document.querySelector('.decklight').append(frame);
      var box = frame.getBoundingClientRect();
      frame.remove();
      var diameter = Math.max(2, 2 * Math.round(box.width / 2));
      return {...at, at: at.at ?? (cfg.position === 'auto' ? cfg.order[0] : cfg.position),
        frame: {x: Math.round(box.x), y: Math.round(box.y), diameter,
          radius: diameter * (slideCfg.shape === 'square' ? 0 : slideCfg.shape === 'rounded' ? 0.15 : 0.5)}};
    }
    var ch = document.createElement('pre');
    ch.textContent = 'DECKLIGHT-CHARACTER ' + JSON.stringify({ mode: d?.character?.mode ?? d?.config?.narration?.character?.mode, position: cfg?.position ?? d?.config?.narration?.character?.position, faces, placements, pairs,
      keep: d?._sections?.map(s => !s.matches('[data-face-keep="none"]') && !!s.querySelector('[data-face-keep]')) });
    document.body.appendChild(ch);
  }
  if (document.readyState === 'complete') document.fonts.ready.then(() => setTimeout(report, 30));
  else window.addEventListener('load', function () { document.fonts.ready.then(() => setTimeout(report, 30)); });
})();
</script>`;

/**
 * Make the deck's instance reachable, the way test/import-render.mjs does: a
 * deck that boots itself from its `init` call has the call's result exposed; a
 * deck as data (#520) boots itself, so the probe reads the instance off the
 * stage — lazily, since the engine is served into the page after this runs.
 */
const PROBE_GETTER = '<script>Object.defineProperty(window, "__decklightProbe", { get: () => document.querySelector(".decklight")?.__decklight });</script>\n';
const exposeInstance = (html) => {
  const out = html.replace(/\bDecklight\s*\.\s*init\s*\(/, 'window.__decklightProbe = Decklight.init(');
  return out !== html ? out : (injectBeforeBodyEnd(html, PROBE_GETTER) ?? html);
};

/** Parse the probe's answer out of a dumped DOM; null when it did not report. */
export function parseBuildSteps(dom, slides) {
  const m = /DECKLIGHT-BUILD-STEPS (\[[^\]]*\])/.exec(dom);
  if (!m) return null;
  let counts;
  try { counts = JSON.parse(m[1]); } catch { return null; }
  if (!Array.isArray(counts) || counts.some((c) => !Number.isInteger(c) || c < 0)) return null;
  return counts.length === slides ? counts : null;
}

/**
 * Parse the probe's per-slide motion out of a dumped DOM: 0 still, 1 only its
 * builds move, 2 it animates. A slide with counts also reports each figure's
 * arrival step in DOM order. Null when the deck did not report.
 */
export function parseMotion(dom, slides) {
  const m = /DECKLIGHT-MOTION (\[.*?\])(?=\s|<|$)/.exec(dom);
  if (!m) return null;
  let kinds;
  try { kinds = JSON.parse(m[1]); } catch { return null; }
  const valid = (k) => [0, 1, 2].includes(k);
  if (!Array.isArray(kinds) || !kinds.every(k => valid(k) || (valid(k?.kind)
    && Array.isArray(k.figures) && k.figures.every(s => Number.isInteger(s) && s >= 0)))) return null;
  return kinds.length === slides ? kinds : null;
}

/**
 * How many frames of a plan entry are captured moving (0 ⇒ the cheap still).
 * An animating slide (2) moves for the whole hold; a slide that only builds (1)
 * moves just in the first MOTION_WINDOW_S of a frame that a build led into —
 * `entered` — and every other frame of it is a still.
 */
export function motionFrames(kind, { duration, fps, entered }) {
  if (kind === 2) return Math.ceil(duration * fps);
  if (kind === 1 && entered) return Math.min(Math.ceil(duration * fps), Math.ceil(MOTION_WINDOW_S * fps));
  return 0;
}

/**
 * The motion of every plan entry: how many frames to capture moving (`count`,
 * 0 ⇒ a still), the step the page shows first when a build leads into it
 * (`from`), and how long the slide has been on screen when it starts
 * (`offset`). `kinds` is parseMotion's answer, or null for an all-still render.
 */
export function motionPlan(plan, kinds, fps) {
  let offset = 0;
  let starts = [];
  return plan.map((p, i) => {
    const prev = plan[i - 1];
    const same = prev?.slide === p.slide;
    offset = same ? offset + prev.duration : 0;
    const entered = same && prev.step !== p.step;
    const from = entered ? prev.step : null;
    const info = kinds?.[p.slide - 1] ?? 0;
    const kind = p.character || p.face?.keep ? 2 : (info.kind ?? info);
    const motion = { count: motionFrames(kind, { duration: p.duration, fps, entered }), from, offset: round(offset) };
    if (info.figures) {
      if (!same) starts = [];
      // LAST_STEP also denotes an unsegmented, already-built slide. Only
      // figures present on arrival count when no individual build was played.
      const step = p.step === LAST_STEP ? (from == null ? 0 : from + 1) : p.step;
      if (!same || entered) starts[step] = motion.offset;
      const ages = info.figures.map(s => {
        if (starts[s] == null) return null;
        const ms = Math.round((motion.offset - starts[s]) * 1000);
        return ms < COUNT_MS ? ms : null;
      });
      const active = ages.filter(ms => ms != null);
      if (active.length) {
        motion.figureAges = ages;
        // Include the first frame at or after completion: it is the still
        // ffmpeg will hold, even for large numbers or a very low frame rate.
        const frames = Math.ceil((COUNT_MS - Math.min(...active)) * fps / 1000) + 1;
        motion.count = Math.max(motion.count, Math.min(Math.ceil(p.duration * fps), frames));
      }
    }
    return motion;
  });
}

async function loadBeat(page, url, slide, step) {
  // A hash-only navigation doesn't fire load. Start each beat fresh.
  await page.navigate('about:blank');
  await page.navigate(`${url}#/${slide}/${step}`);
  await page.evaluate('(document.fonts ? document.fonts.ready : Promise.resolve()).then(() => window.__decklightResting).then(() => new Promise((r) => setTimeout(r, 400)))');
}

/**
 * Photograph a moving frame: one page, every animation paused, the clock set by
 * hand to 0, 1/fps, 2/fps… — so frames are exactly a tick apart whatever the
 * machine's speed, and a loop starts from its beginning. SMIL has its own clock
 * (`setCurrentTime` on the svg); CSS animations and transitions share the
 * document's (`getAnimations`). `from` is the build step shown first: the page
 * then moves to `to`, and that transition is what the frames show — from its
 * own start, while whatever was already moving carries on from `offset`, the
 * seconds the slide has been on screen, so a loop does not restart at a build.
 * A slide's own entry animation (on the section) is finished, never played: a
 * still cuts between slides, and so does this.
 */
export async function captureMotion(page, { url, slide, from = null, to, offset = 0, count, fps, frameAt, poses = [], figureAges }) {
  const movie = new URL(url);
  movie.searchParams.set('motion', '');
  await loadBeat(page, movie, slide, from ?? to);
  if (poses.length) await page.evaluate(characterPose(poses[0]));
  await page.evaluate(`window.__dlBefore = new Set(document.getAnimations()); window.__dlSeek = (t, offset) => {
    window.__dlFigures?.(t);
    const own = (el) => el && el.tagName === 'SECTION' && !el.parentElement.closest('section');
    for (const s of document.querySelectorAll('svg')) { try { s.pauseAnimations(); s.setCurrentTime(t + offset); } catch {} }
    for (const a of document.getAnimations()) {
      try {
        if (own(a.effect && a.effect.target)) { a.finish(); continue; }
        a.pause();
        a.currentTime = (window.__dlBefore.has(a) ? t + offset : t) * 1000;
      } catch {}
    }
  }`);
  // The build steps through the deck itself, the way a presenter's click does:
  // a hash change is a jump, and a jump applies its builds without animating.
  if (from != null) {
    await page.evaluate(`new Promise((r) => { document.querySelector('.decklight').__decklight.goto(${slide}, ${to}); requestAnimationFrame(() => setTimeout(r, 0)); })`);
  }
  if (figureAges) {
    await page.evaluate(`(async () => {
      const { figureCount } = await import('${FIGURE_MODULE}');
      const ages = ${JSON.stringify(figureAges)};
      const sec = document.querySelector('.decklight').__decklight._sections[${slide - 1}];
      const counts = Array.from(sec.querySelectorAll('${FIGURE_SELECTOR}'), (el, i) =>
        ages[i] == null ? null : { count: figureCount(el), age: ages[i] }).filter(r => r?.count);
      window.__dlFigures = t => {
        for (const { count, age } of counts) {
          const value = count.at(age + t * 1000);
          if (count.node.data !== value) count.node.data = value;
        }
      };
    })()`);
  }
  let poseIndex = 0;
  for (let i = 0; i < count; i++) {
    const time = i / fps;
    const prior = poseIndex;
    while (poses[poseIndex + 1]?.audioOffset <= time) poseIndex++;
    const pose = poseIndex !== prior ? poses[poseIndex] : null;
    await page.evaluate(`(async () => { ${pose ? `await ${characterPose(pose)};` : ''} return window.__dlSeek(${time}, ${offset}); })()`);
    await frameAt(i, await page.screenshot());
  }
}

function characterPose({ character, placement, force = false, art }) {
  const c = "document.querySelector('.decklight').__decklight.character";
  // a dialogue's beat said by a voice with a character of its own (DIALOGUE)
  // awaited: the frame is taken once that voice's art is in, never the art before it
  const presence = art !== undefined ? `await ${c}.presence(${JSON.stringify({ kind: 'character', art })}); ` : '';
  return `(async () => { ${presence}return ${c}.capture(${JSON.stringify(character)}, ${JSON.stringify(placement)}, ${force}); })()`;
}

/**
 * Who is on screen on each beat of a deck in several voices (DIALOGUE), read
 * off its joined track: `(p) => presence` (shared/voice-marks.mjs
 * `beatPresence`), or null for every beat of any other deck or track.
 */
export async function dialoguePresence(html, narration) {
  if (narration?.recorder !== 'dialogue') return () => null;
  const { deckConfig } = await import('../cli/runtime-link.mjs');
  const { deckVoices, beatPresence } = await import('../shared/voice-marks.mjs');
  const cfg = deckConfig(html)?.narration;
  const voices = deckVoices(cfg);
  if (!voices) return () => null;
  // only for a deck that shows two presenters somewhere, or gives one a place
  const both = cfg.together === true || Object.values(cfg.voices).some((v) => v?.place) || /\sdata-together\b/.test(html);
  return (p) => {
    if (!p.audio) return null;
    const records = narration.slides?.[p.slide - 1]?.voices ?? [];
    const record = records.length === 1 ? records[0] : records[beatOf(p) - 1];
    const turn = Number(/-t(\d+)\./.exec(basename(p.audio))?.[1] ?? 0);
    const line = turn ? record?.turns?.[turn - 1] : record;
    const said = line?.said ?? null;
    const presence = beatPresence(voices, said, line?.face);
    return both ? withPair(presence, cfg, said, null, turn,
      (side) => records.some((b) => (b.turns ?? [b]).some((t) => t.said === side.id && t.face))) : presence;
  };
}

/**
 * The speaker label each cue of a deck in several voices starts with
 * (DIALOGUE, `"labels": true`), read off its joined track: `(p) => 'Batchy: '`
 * for the voice a plan entry's file is written for (a turn's, else its
 * beat's), and '' for every entry of any other deck, track or config.
 */
export async function dialogueLabels(html, narration) {
  if (narration?.recorder !== 'dialogue') return () => '';
  const { deckConfig } = await import('../cli/runtime-link.mjs');
  const { deckVoices, voiceLabel, wantsLabels } = await import('../shared/voice-marks.mjs');
  const cfg = deckConfig(html)?.narration;
  if (!wantsLabels(cfg)) return () => '';
  const voices = deckVoices(cfg);
  return (p) => {
    if (!p.audio) return '';
    const entry = narration.slides?.[p.slide - 1];
    const turn = (entry?.voices ?? []).flatMap((v) => v?.turns ?? []).find((t) => t.file === basename(p.audio));
    const m = /^slide-\d+-(\d+)\./.exec(basename(p.audio));
    const id = turn ? turn.voice ?? turn.said : entry?.voices?.[m ? Number(m[1]) - 1 : 0]?.voice;
    // a whole slide's file in several voices has no one speaker to name
    if (!turn && !m && (entry?.voices?.length ?? 0) > 1) return '';
    return id ? `${voiceLabel(voices, id)}: ` : '';
  };
}
async function renderExact({ plan, kinds, chrome, url, settings, work, exec, signal, log, parallel, cache, markup, refresh }) {
  const { w, h, fps, format, quality } = settings;
  const slides = new Map();
  const motion = motionPlan(plan, kinds, fps);
  for (const [i, beat] of plan.entries()) {
    if (!slides.has(beat.slide)) slides.set(beat.slide, []);
    slides.get(beat.slide).push({ beat, motion: motion[i] });
  }
  const jobs = [...slides];
  const outputs = [];
  const failed = new AbortController();
  const captureSignal = AbortSignal.any([signal, failed.signal]);
  const run = (bin, args) => exec(bin, args, { signal: captureSignal });
  let next = 0;
  let reused = 0;
  let firstError;
  let pages = 0;
  const shared = videoDigest(JSON.stringify([markup.shared, url.slice(url.indexOf('?')), settings, 4]));
  const files = new Map();
  const digestFile = (file) => {
    if (!files.has(file)) files.set(file, videoDigest(readFileSync(file)));
    return files.get(file);
  };
  async function worker() {
    let page;
    try {
      while (next < jobs.length) {
        captureSignal.throwIfAborted();
        const index = next++;
        const [slide, beats] = jobs[index];
        const nn = String(slide).padStart(2, '0');
        const key = videoDigest(JSON.stringify([shared, markup.slides[slide - 1], beats.map(({ beat, motion }) => [
          beat, motion, beat.audio && digestFile(beat.audio), beat.face && digestFile(beat.face.clip),
          // a mouth read from the voice has no file (its poses, in `beat`, are the key)
          beat.visemeFile && existsSync(beat.visemeFile) && digestFile(beat.visemeFile),
          beat.resting?.map((r) => r.clip && digestFile(r.clip.file)),
        ])]));
        const cached = !refresh && await cache.load(slide, key, work);
        if (cached) {
          reused++;
          outputs[index] = cached;
          log(`  slide ${nn}: reused`);
          continue;
        }
        if (!page && typeof WebSocket !== 'undefined') {
          page = await openPage(chrome, { w, h, signal: captureSignal });
          await page.send('Page.addScriptToEvaluateOnNewDocument', { source: 'performance.setResourceTimingBufferSize(4096)' });
          pages++;
        }
        const resources = new Set();
        const collectResources = async () => {
          if (!page) return;
          for (const resource of await page.evaluate("performance.getEntriesByType('resource').map((entry) => entry.name)")) {
            resources.add(resource);
          }
        };
        const segments = [];
        for (const [i, { beat, motion: m }] of beats.entries()) {
          const id = `${nn}-${i}`;
          const dir = join(work, 'frames-' + id);
          const frame = join(dir, '00000.png');
          mkdirSync(dir);
          const layer = beat.face?.keep;
          const needsBackground = beat.face?.kind === 'full' && (beat.face.key || beat.face.faceCrop || beat.face.zoom < 1);
          const count = beat.poses.length ? Math.ceil(beat.duration * fps) : needsBackground && !layer ? 0 : m.count;
          const beatUrl = new URL(url);
          if (beat.face?.kind === 'corner' && beat.face.frame) {
            beatUrl.searchParams.set('face-frame', JSON.stringify({ at: beat.face.at, size: beat.face.size }));
          }
          if (beat.resting?.length) beatUrl.searchParams.set('resting', JSON.stringify(beat.resting.map(({ slot, side, at }) => ({ slot, side, at }))));
          if (needsBackground) beatUrl.searchParams.set('capture', 'face-background');
          const still = async (file) => {
            if (page) {
              await loadBeat(page, beatUrl, slide, beat.step);
              writeFileSync(file, await page.screenshot());
            } else {
              await run(chrome, chromeArgs(
                '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required', `--window-size=${w},${h}`,
                ...(beatUrl.searchParams.get('capture') === 'face-layer' ? ['--default-background-color=00000000'] : []),
                '--virtual-time-budget=1500', `--screenshot=${file}`, `${beatUrl}#/${slide}/${beat.step}`,
              ));
            }
          };
          let face = beat.face;
          if (needsBackground && layer) {
            face = { ...face, background: join(dir, 'background.png') };
            await still(face.background);
            await collectResources();
          }
          if (layer) beatUrl.searchParams.set('capture', 'face-layer');
          if (page) await page.send('Emulation.setDefaultBackgroundColorOverride', layer ? { color: { r: 0, g: 0, b: 0, a: 0 } } : {});
          if (page && count) {
            await captureMotion(page, {
              url: beatUrl, slide, from: m.from, to: beat.step, offset: m.offset, count, fps, poses: beat.poses,
              figureAges: m.figureAges,
              frameAt: (f, png) => writeFile(join(dir, String(f).padStart(5, '0') + '.png'), png, { signal: captureSignal }),
            });
          } else {
            if (!page && beat.poses.length) throw new Error('animated character export needs Node 22 or later');
            await still(frame);
          }
          await collectResources();
          const out = join(work, `seg-${id}.${format}`);
          const args = segmentArgs({
            ...beat, face, frame, frames: count && page ? { pattern: join(dir, '%05d.png'), count } : null,
            fps, out, format, quality, size: { w, h },
          });
          // Each worker can encode at the same time. Use the same encoder
          // thread count in serial and parallel exports.
          await run('ffmpeg', ['-filter_threads', '1', '-filter_complex_threads', '1',
            ...args.slice(0, -1), '-threads:v', '2', out]);
          rmSync(dir, { recursive: true, force: true });
          segments.push(out);
          const where = beat.step === LAST_STEP ? '' : ` · build ${beat.step}`;
          const moving = count && page ? ` · moving ${(count / fps).toFixed(1)}s` : '';
          log(`  slide ${nn}${where}: ${beat.duration.toFixed(1)}s ${beat.audio ? basename(beat.audio) : '(silence)'}${moving}`);
        }
        outputs[index] = segments;
        if (page && markup.slides.length >= slide) {
          await cache.save(slide, key, segments, resources).catch((error) => console.warn(`  video cache: ${error.message}`));
        }
      }
    } catch (error) {
      firstError ??= error;
      failed.abort();
    } finally {
      await page?.close();
    }
  }
  log(`  exact: up to ${parallel} Chrome pages in parallel`);
  const results = await Promise.allSettled(Array.from({ length: parallel }, worker));
  firstError ??= results.find((result) => result.status === 'rejected')?.reason;
  if (firstError) throw firstError;
  log(`  exact: ${pages} Chrome pages ran in parallel; reused ${reused} of ${jobs.length} slides`);
  return outputs.flat();
}

export function parseCharacterConfig(dom) {
  const m = /DECKLIGHT-CHARACTER (\{[^\n<]*\})/.exec(dom);
  if (!m) return {};
  try { return JSON.parse(m[1]); } catch { return {}; }
}

/**
 * Is the animated character in this render, and must the page be told to draw
 * it? `--character` says it outright (the export card sends who is on screen
 * in the deck, which a fresh browser cannot see); without it the deck's own
 * `narration.character.mode` decides. `--no-face` leaves it out either way.
 * Forced only when asked for by name: a deck whose config already turns the
 * character on draws it unprompted.
 */
export function characterPlan(ask, configMode, noFace = false) {
  if (ask !== undefined && !['viseme', 'off'].includes(ask)) throw new Error('--character must be viseme or off');
  const on = (ask ?? configMode) === 'viseme' && !noFace;
  return { on, force: on && ask === 'viseme' };
}

export async function videoMain(argv, { exec: execRaw = run, log = console.log, onStart } = {}) {
  const { opt } = argReader(argv);
  const deckArg = argv.find((a) => !a.startsWith('-') && /\.html?$/i.test(a));
  // Two different situations, and the stream and the exit code follow WHICH
  // one happened rather than whether a deck was named. Asking for help is not
  // a failure: it goes to stdout and exits 0, the way every other command
  // answers `--help`. Naming no deck IS a failure: stderr, exit 1.
  const wantsHelp = argv.includes('--help') || argv.includes('-h');
  if (wantsHelp || !deckArg) {
    (wantsHelp ? process.stdout : process.stderr).write(HELP);
    process.exit(wantsHelp ? 0 : 1);
  }
  const deck = resolve(deckArg);
  if (!existsSync(deck)) { console.error(`decklight video: no such deck: ${deck}`); process.exit(1); }

  // The served root is the directory you run from — the deck must sit inside it
  // so its relative assets (`../dist/decklight.js`, `themes/…`) resolve as URLs
  // off the loopback origin the frames are captured against. This is the no-trust mode's
  // rule, for the same reason (#229): the deck runs under the CSP, and a read
  // cannot escape the served tree. `cd` to a directory containing the deck.
  const root = process.cwd();
  if (deck !== root && !deck.startsWith(root + sep)) {
    console.error(`decklight video: the deck must live under the current directory (${root}) — cd there first`);
    process.exit(1);
  }

  // the voiceover encoder-detection policy: a missing tool is a hard, friendly
  // error naming what to install — not a stack trace three steps later
  if (!have('ffmpeg') || !have('ffprobe')) {
    console.error('decklight video needs ffmpeg and ffprobe — install ffmpeg '
      + '(apt install ffmpeg / brew install ffmpeg)');
    process.exit(1);
  }

  // The editor and Ctrl-C share cancellation. Abort the renderer's child
  // processes and clean up the work directory before reporting completion.
  const stopping = new AbortController();
  const stop = () => stopping.abort();
  const onMessage = (message) => { if (message === 'stop-video') stop(); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  if (process.channel) {
    process.on('message', onMessage);
    process.channel.unref();
  }
  const exec = (bin, args, opts = {}) => execRaw(bin, args, { signal: stopping.signal, ...opts });

  try {
    const named = opt('-o', opt('--out'));
    const { format, quality, subtitles } = videoOptions({
      out: named, format: opt('--format'), quality: opt('--quality'), subtitles: opt('--subtitles'),
    });
    const render = opt('--render', 'exact');
    if (!valuesOf(VIDEO_RENDER_MODES).includes(render)) throw new Error('--render must be exact or live');
    const parallel = Number(opt('--parallel', String(Math.min(availableParallelism(), 6))));
    if (!Number.isSafeInteger(parallel) || parallel < 1) throw new Error('--parallel must be a positive integer');
    const { w, h } = parseSize(opt('--size', '1280x720'));
    const fps = Number(opt('--fps', '30'));
    const hold = Number(opt('--hold', '5'));
    const buildHoldArg = opt('--build-hold');
    const buildHold = buildHoldArg === undefined ? null : Number(buildHoldArg);
    if (!Number.isFinite(fps) || fps <= 0) throw new Error(`--fps must be a positive number`);
    if (!Number.isFinite(hold) || hold <= 0) throw new Error(`--hold must be positive seconds`);
    if (buildHold !== null && (!Number.isFinite(buildHold) || buildHold <= 0)) {
      throw new Error(`--build-hold must be positive seconds`);
    }
    const theme = opt('--theme');
    const themeParams = renderThemeParams({ theme, gen: opt('--gen') });   // throws on a bad value, before any work

    const html = readFileSync(deck, 'utf8');
    const holds = extractHolds(html, hold);
    const pauses = extractPauses(html);
    if (!holds.length) throw new Error(`${basename(deck)} has no <section> slides`);
    const range = parseSlideRange(opt('--slides'), holds.length);
    const out = resolve(named ?? videoOut(deck, opt('--slides'), format, html));
    log(`exporting → ${out}`);
    onStart?.();

    // a deck in several voices (DIALOGUE) is exported from its joined track
    // when --narration names no other: rebuilt first where it is stale, and a
    // beat nobody's audio can say stops the export with the beats to record
    const dialogue = !argv.includes('--no-narration') && !opt('--narration') ? await dialogueTrackFor(deck, html, { log }) : null;
    if (argv.includes('--voiceover') && !dialogue) {
      const vo = voiceoverArgs(deck, { narration: opt('--narration'), slides: opt('--slides') });
      const r = spawnSync(process.execPath, vo, { stdio: 'inherit' });
      if (r.status !== 0) throw new Error('voiceover batch failed — see its output above');
    }

    // --no-narration is silence asked for by name: without it, a voiceover/
    // beside the deck narrates whether or not that was the voice wanted
    let narration = argv.includes('--no-narration') ? null : resolveNarration(deck, dialogue ?? opt('--narration'));
    // Is the track still THIS deck's notes? Each manifest slide carries the
    // hash of the notes it was voiced from; a slide whose notes moved since
    // would speak against its own captions, so it is named and, unless asked
    // for by name, refused (#536). Only the slides being rendered are checked.
    if (narration) {
      const visible = argv.includes('--no-remake-visemes') ? sectionBodies(html).map((sec) => !isHiddenSection(sec)) : null;
      let { stale, hashless } = staleSlides(narration, slideTexts(html), range, priorSlideTexts(html));
      if (visible) stale = stale.filter((n) => visible[n - 1]);
      if (hashless) log(`  narration: ${hashless} slide${hashless === 1 ? '' : 's'} in ${basename(narration.dir)}/ carr${hashless === 1 ? 'ies' : 'y'} no notes hash (recorded by hand) — not checked`);
      for (const n of stale) console.warn(`  slide ${n}: narration was recorded from different notes`);
      // A machine-voiced track fixes itself: its stale slides are voiced again
      // in its own voice, and the check runs again on what that wrote (#553).
      let unrevoiced = null;
      if (stale.length && !argv.includes('--no-revoice')) {
        const r = await revoiceStale({ html, narration, stale, log, ...(argv.includes('--no-face') ? { lipsync: null } : {}) });
        if (r.ok) {
          narration = resolveNarration(deck, narration.dir);
          ({ stale } = staleSlides(narration, slideTexts(html), range, priorSlideTexts(html)));
          if (visible) stale = stale.filter((n) => visible[n - 1]);
        } else {
          unrevoiced = r.why;
          console.warn(`  not re-voiced: ${r.why}`);
        }
      }
      if (stale.length) {
        const which = stale.length === 1 ? `slide ${stale[0]}` : `slides ${stale.join(', ')}`;
        if (!argv.includes('--allow-stale')) {
          // the two fixes have two names (#919): your own voice is
          // re-recorded at the microphone, an engine's track is re-voiced
          const fix = narration.engine ? 're-voice' : 're-record';
          throw new Error(`the narration in ${narration.dir} was recorded from older notes on ${which}`
            + `${unrevoiced ? ` and cannot be re-voiced here: ${unrevoiced}` : ''} — `
            + `${fix} ${stale.length === 1 ? 'it' : 'them'} from the deck (V, then › on ${basename(narration.dir)}) or pass --allow-stale`);
        }
        console.warn(`  --allow-stale: rendering ${which} with the older narration`);
      }
    }

    // real durations, not the manifest's word count: ffprobe each audio file
    const durations = {};
    const hidden = sectionBodies(html).map(isHiddenSection);
    for (let n = range.from; n <= range.to; n++) {
      if (hidden[n - 1]) continue;   // a hidden slide keeps its number and gets no frame
      const entry = narration?.slides?.[n - 1];
      // The slide's own audio AND its ⟨CLICK⟩ segments. Measured here rather
      // than trusted from the manifest, for the reason the per-slide durations
      // already are: what a file says it is worth is not what ffprobe says.
      // …and a dialogue's turns, each a file beside its beat (DIALOGUE)
      const turnFiles = (entry?.voices ?? []).flatMap((v) => (v?.turns ?? []).map((t) => t.file));
      const files = [entry?.file, ...(entry?.segments ?? []).map((sg) => sg.file), ...turnFiles].filter(Boolean);
      for (const file of files) {
        if (durations[file] != null) continue;
        const path = join(narration.dir, file);
        if (!existsSync(path)) {
          console.warn(`  slide ${String(n).padStart(2, '0')}: ${file} is in the manifest but not on disk`
            + `${file === entry?.file ? ` — holding ${holds[n - 1]}s of silence` : ' — narrating the whole slide instead'}`);
          continue;
        }
        durations[file] = Number((await exec('ffprobe', ffprobeArgs(path))).stdout.trim());
      }
    }


    // --theme rides the deck URL as `?theme=` — the runtime's own startup
    // override, as `decklight pdf` has always used it — so it reaches every
    // kind of theme a deck can hold: one of its inline blocks, an added one, or
    // a themes/<name>.css file. It used to inject a <link> to that file, which
    // on a deck whose themes are inline blocks (every `upgrade --link` deck)
    // pointed at nothing, and the render came out in the first block (#547).
    // …and every load is declared a render (`?capture`, #548). --gen rides
    // `?gen=` the same way, for a theme that lives only in a browser.
    const renderQuery = `?${['capture', ...themeParams].join('&')}`;
    let probing = false;
    // a video voiced by an AI voice says so (TRANSLATION_VOICE): in its
    // metadata unless --no-disclose, and on its first slide with --disclose
    const deckLanguage = deckLang(html);
    const engines = narration ? trackEngines(narration, range) : [];
    const aiVoice = engines.length && !argv.includes('--no-disclose') ? engines : null;
    const disclosure = aiVoice ? disclosureLine(aiVoice, deckLanguage) : null;
    const showDisclosure = !!disclosure && argv.includes('--disclose');
    const inject = (text, file) => {
      if (resolve(file) !== deck) return text;
      if (probing) return injectBeforeBodyEnd(exposeInstance(text), stepProbe(w, h)) ?? text;
      return showDisclosure ? withDisclosure(text, disclosure) : text;
    };
    const deckPath = '/' + relative(root, deck).split(sep).map(encodeURIComponent).join('/');

    const chrome = chromeBin('video');
    const work = mkdtempSync(join(tmpdir(), 'decklight-video-'));
    const media = new Map();
    media.set(FIGURE_MODULE, fileURLToPath(new URL('../shared/figure-count.mjs', import.meta.url)));
    let server;
    let total;
    try {
      server = await serveForRender(root, { html: inject, media });

      // Ask the deck how far each slide builds, in one extra load, before any
      // frame is captured. A deck that will not answer is not an error: the
      // plan falls back to one fully-built still per slide, which is what this
      // command did before builds had frames of their own.
      probing = true;
      let steps = null;
      let kinds = null;
      let characterConfig = {};
      try {
        const dom = await exec(chrome, chromeArgs(
          '--hide-scrollbars', `--window-size=${w},${h}`, `--user-data-dir=${join(work, 'probe')}`,
          '--virtual-time-budget=2500', '--dump-dom', `${server.origin}${deckPath}${renderQuery}`,
        ), { maxBuffer: 64 * 1024 * 1024, timeout: 20000 });
        steps = parseBuildSteps(dom.stdout, holds.length);
        kinds = parseMotion(dom.stdout, holds.length);
        characterConfig = parseCharacterConfig(dom.stdout);
      } catch { /* fall through to one frame per slide */ }
      probing = false;
      if (!steps) console.warn('  builds: the deck did not report its build steps — one still per slide');
      else if (!kinds) console.warn('  motion: the deck did not report which slides move — every frame a still');

      const basePlan = splitDialogueBeats(planTimeline(narration?.slides ?? null, durations, holds, range,
        { steps, buildHold, pauses, marks: pauseMarks(html, steps), onWarn: (w) => console.warn(`  ${w}`) }), narration, durations);
      const faces = characterConfig.faces ?? extractFaces(html);
      const faceOn = !argv.includes('--no-face');
      const faceContext = { narration, faces, defaultCorner: characterConfig.position, resolved: characterConfig.placements };
      // the drawn character: the export card names it (a fresh browser cannot
      // see the panel's choice), else the deck's own config decides
      const { on: characterOn, force: characterForce } = characterPlan(opt('--character'), characterConfig.mode, !faceOn);
      // a deck in several voices (DIALOGUE): who is on screen on each beat is
      // the voice that says it, read off the joined track's manifest
      const presenceOf = await dialoguePresence(html, narration);
      const restClip = (side, p) => {
        const at = restingClip(narration, side.id, p.slide, beatOf(p), side.turn);
        const file = at && join(narration.dir, at.stem + '.mp4');
        return file && existsSync(file) ? { file, end: at.end } : null;
      };
      const drafts = basePlan.map((p) => {
        const presence = presenceOf(p);
        const own = presence && presence.kind !== 'deck';
        const both = own && !characterForce ? pairOnBeat(p, presence, characterConfig.pairs, {
          filmed: () => !!faceFor(p, faceContext), clipOf: (side) => (faceOn ? restClip(side, p) : null) }) : null;
        let face = faceOn && !characterForce ? faceFor(p, { ...faceContext, place: both?.place }) : null;
        if (own && presence.kind !== 'camera') face = null;
        if (face?.kind === 'full' && characterConfig.keep?.[p.slide - 1]) face.keep = true;
        const placement = both?.place ?? exportFaceLayout(p, faces, 1, characterConfig.placements);
        const audio = p.audio ? join(narration.dir, p.audio) : null;
        // a voice's character is drawn on its beats whatever the deck's own
        // character is; a beat whose voice is the camera or nobody has none
        const drawn = own ? presence.kind === 'character' : characterOn;
        // the deck's own character, while another voice speaks, rests
        const listening = !own && !!presence?.listening;
        const visemeFile = drawn && !listening && audio && !face && placement.kind !== 'hide'
          ? audio.replace(/\.[^.]+$/, '.visemes.json') : null;
        const rests = drawn && listening && !face && placement.kind !== 'hide';
        return { p, audio, face, placement, visemeFile, rests, resting: both?.resting, art: own && presence.kind === 'character' ? presence.art : undefined };
      });
      // Every sidecar is checked against the audio it will play beside before
      // a frame is drawn (#1244): one another recording left behind would have
      // the character mouth that recording. Missing or out of step, it is
      // made again when Rhubarb is here, and the export stops otherwise.
      const timelines = await visemesFor(drafts.filter((d) => d.visemeFile)
        .map((d) => ({ audio: d.audio, file: d.visemeFile, duration: durations[d.p.audio] })),
      { dir: narration?.dir, deck, log, skipBad: argv.includes('--no-remake-visemes') });
      // the frame a filmed presenter rests on, as a picture the page can draw
      const stills = new Map();
      for (const rest of drafts.flatMap((d) => d.resting ?? [])) {
        if (!rest.clip) continue;
        const id = `${rest.clip.file}|${rest.clip.end}`;
        if (!stills.has(id)) {
          const still = `/decklight-video/resting-${stills.size}.png`;
          const file = join(work, basename(still));
          await exec('ffmpeg', ['-y', ...(rest.clip.end ? ['-sseof', '-0.2'] : []), '-i', rest.clip.file,
            ...(rest.clip.end ? ['-update', '1'] : ['-frames:v', '1']), file]);
          media.set(still, file);
          stills.set(id, still);
        }
        const { faceKey, faceCrop, faceSpill, faceZoom } = narration;
        rest.side = { ...rest.side, face: { still: stills.get(id), settings: { faceKey, faceCrop, faceSpill, faceZoom } } };
      }
      const plan = drafts.map(({ p, audio, face, placement, visemeFile, rests, resting, art }) => {
        // the art's listening pose, which the page falls back from to the rest pose
        const poses = rests ? [{ ...p, placement, character: 'listening', audioOffset: 0, force: characterForce }]
          : visemeFile && timelines.has(visemeFile)
            ? characterFrames({ ...p, placement }, timelines.get(visemeFile)).filter((pose) => pose.character)
              .map((pose) => ({ ...pose, force: art !== undefined || characterForce, ...(art !== undefined ? { art } : {}) }))
            : [];
        return { ...p, audio, face, poses, visemeFile, ...(resting?.length ? { resting } : {}) };
      });
      if (!plan.length) throw new Error('the selected range has no visible slides');
      const slideCount = new Set(plan.map((p) => p.slide)).size;
      log(basename(deck) + ': ' + slideCount + (slideCount === 1 ? ' slide, ' : ' slides, ')
        + plan.filter((p) => p.audio).length + ' narrated (' + (narration?.dir ?? 'silent') + ')');
      const characterBeats = plan.filter((p) => p.poses.length).length;
      if (characterBeats) log(`  animated character: ${characterBeats} narration beat(s)`);
      const url = server.origin + deckPath + renderQuery;
      const settings = { w, h, fps, format, quality };
      const segments = render === 'live'
        ? [await captureLive({
          plan, chrome, url: server.origin + deckPath + '?' + ['capture=live', ...themeParams].join('&'),
          settings, work, exec, signal: stopping.signal, media, log,
          encoding: ENCODINGS[format],
        })]
        : await renderExact({
          plan, kinds, chrome, url, settings, work, exec, signal: stopping.signal, log,
          parallel: Math.min(parallel, availableParallelism(), slideCount),
          cache: videoCache({ out, origin: server.origin, deckUrl: url, signal: stopping.signal }),
          markup: videoMarkup(await (await fetch(url, { signal: stopping.signal })).text()),
          refresh: argv.includes('--no-cache'),
        });

      // Subtitles are the words the audio speaks: the script voiceover wrote
      // beside each clip when there is one (it may have been edited to change
      // what is said), the deck's own notes for that beat when there is not.
      let embedded = null;
      let sidecar = null;
      if (subtitles !== 'none') {
        const sections = sectionBodies(html);
        // with speaker labels (DIALOGUE), each cue starts with its voice's name
        const labelOf = await dialogueLabels(html, narration);
        const textOf = (p) => {
          const label = labelOf(p);
          const script = join(narration.dir, p.audio.replace(/\.[^.]+$/, '.txt'));
          // an edited script may spell its markers the way a person does — `[pause]`
          if (existsSync(script)) return label + canonMarks(readFileSync(script, 'utf8'));
          const notes = sections[p.slide - 1]?.match(NOTES_ASIDE)?.[1] ?? '';
          const k = narration.slides?.[p.slide - 1]?.segments?.findIndex((sg) => sg.file === p.audio) ?? -1;
          return label + (k >= 0 ? (notesSegments(notes, { marks: true })?.[k] ?? '') : cleanNotes(notes, { marks: true }));
        };
        const markHolds = markerPauses(html);
        // Where each beat really starts, and where each clip really pauses.
        // A probe that fails leaves that part on the planned timing.
        let starts = null;
        const pauses = new Map();
        if (narration) {
          if (render === 'exact') {
            try {
              let at = 0;
              const measured = [];
              for (const segment of segments) {
                measured.push(at);
                at += Number((await exec('ffprobe', ffprobeArgs(segment))).stdout.trim());
              }
              if (Number.isFinite(at)) starts = measured;
            } catch { /* the plan's clock */ }
          }
          for (const file of new Set(basePlan.map((p) => p.audio).filter(Boolean))) {
            try { pauses.set(file, parseSilences((await exec('ffmpeg', silenceArgs(join(narration.dir, file)))).stderr)); } catch { /* by length */ }
          }
          stopping.signal.throwIfAborted();
        }
        const cues = narration ? subtitleCues(basePlan, textOf, (p) => markHolds[p.slide - 1] ?? 0,
          { max: cueMaxChars(deckLanguage), starts, silencesOf: (p) => pauses.get(p.audio) }) : [];
        const enc = ENCODINGS[format];
        if (!cues.length) {
          console.warn('  subtitles: nothing is spoken in this render — none written');
        } else {
          const file = join(work, `subtitles.${enc.subtitleExt}`);
          writeFileSync(file, enc.subtitleExt === 'vtt' ? toVtt(cues, { lang: deckLanguage }) : toSrt(cues));
          if (subtitles === 'embed') embedded = file;
          else sidecar = file;
          log(`  subtitles: ${cues.length} cue${cues.length === 1 ? '' : 's'} ${embedded ? 'embedded' : `→ ${subtitlesOut(out, format)}`}`);
        }
      }

      const concat = render === 'exact';
      const input = concat ? join(work, 'concat.txt') : segments[0];
      if (concat) writeFileSync(input, concatList(segments));
      const outputDir = mkdtempSync(join(dirname(out), '.decklight-output-'));
      try {
        const name = basename(out);
        const staged = join(outputDir, name.toLowerCase().endsWith('.' + format) ? name : name + '.' + format);
        await exec('ffmpeg', concatArgs(input, staged, {
          format, subtitles: embedded, concat, lang: deckLanguage, audio: !!narration,
          comment: disclosure ? `${disclosure} — a synthetic voice, not a recording of a person` : null,
        }));
        total = Number((await exec('ffprobe', ffprobeArgs(staged))).stdout.trim());
        const stagedSidecar = sidecar && join(outputDir, basename(sidecar));
        if (stagedSidecar) writeFileSync(stagedSidecar, readFileSync(sidecar));
        stopping.signal.throwIfAborted();
        renameSync(staged, out);
        if (stagedSidecar) renameSync(stagedSidecar, subtitlesOut(out, format));
      } finally {
        rmSync(outputDir, { recursive: true, force: true });
      }
    } finally {
      try { await server?.close(); } finally {
        rmSync(work, { recursive: true, force: true, maxRetries: 5 });
      }
    }

    log(`done → ${out} (${total.toFixed(1)}s)`);
  } catch (e) {
    if (stopping.signal.aborted) {
      console.error('decklight video: stopped — no video written');
      process.exit(143);
    }
    console.error(`decklight video: ${e.message}`);
    process.exit(1);
  } finally {
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGINT', stop);
    process.removeListener('message', onMessage);
  }
}

// direct execution still works: node tools/video.mjs deck.html -o deck.mp4
if (isMain(import.meta.url)) {
  await videoMain(process.argv.slice(2));
}
