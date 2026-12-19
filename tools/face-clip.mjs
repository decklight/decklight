// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Your face, filmed while you recorded the deck (PRESENTING, the your-voice
// recorder), made into the clips the character plays and `decklight video`
// composes: slide-NN-KK.mp4 beside each beat's slide-NN-KK.wav, and
// slide-NN.mp4 joined from them beside the whole-slide file.
//
// The browser films with MediaRecorder: webm in Chrome, mp4 in Safari, a
// variable frame rate in both, and a start that lands a few frames after the
// audio's. So every clip is made the same thing here: H.264, 25 fps, no sound
// (the voice is the WAV's), and exactly as long as the beat's WAV, cut or held
// on its last frame. A clip a tenth of a second long or short is invisible on
// one beat and a visible drift by the end of a slide of eight; the WAV is the
// clock both players already follow.

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { faceKeyParams, NO_SCREEN, SAMPLE_WIDTH, SAMPLE_HEIGHT, sampleFaceKey, setManifestFaceKey, validFaceCrop } from '../shared/face-key.mjs';
import { validFaceZoom } from '../shared/face-layout.mjs';
import { readManifest } from './deck-family.mjs';
import { writeFileAtomic } from './atomic-write.mjs';
import { runAsync, CODEC_MS, PROBE_MS } from './exec.mjs';

export const FACE_FPS = 25;

/** Use the darker part of a green backdrop as the key. Blue clothes and weak
 * colour casts should stay opaque even when they occupy much of the frame. */
export function sampleGreenScreen(rgb, width, height) {
  const edges = [], green = [];
  let perimeter = 0;
  const band = Math.max(1, Math.floor(Math.min(width, height) / 8));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const [r, g, b] = [rgb[i], rgb[i + 1], rgb[i + 2]];
      const edge = x < band || y < band || x >= width - band || y >= height - band;
      if (edge) perimeter++;
      if (g < 40 || g - Math.max(r, b) < 14 || g < 1.16 * Math.max(r, b)) continue;
      const pixel = { r, g, b, excess: g - Math.max(r, b) };
      green.push(pixel);
      if (edge) edges.push(pixel);
    }
  }
  if (green.length < width * height * 0.10 || edges.length < perimeter * 0.18) return null;
  edges.sort((a, b) => a.excess - b.excess);
  const { r, g, b } = edges[Math.floor(edges.length / 10)];
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

/** Sample a few small frames. Retain the original recording for replay and export. */
export async function detectGreenScreen(face, { signal } = {}) {
  const width = 64, height = 48, size = width * height * 3;
  const frames = await runAsync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file',
    '-i', face, '-vf', `select=not(mod(n\\,12)),scale=${width}:${height}:flags=area`,
    '-frames:v', '3', '-an', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'],
  { encoding: 'buffer', maxBuffer: size * 4, timeout: PROBE_MS, signal });
  const samples = [];
  for (let offset = 0; offset + size <= frames.length; offset += size) {
    samples.push(sampleGreenScreen(frames.subarray(offset, offset + size), width, height));
  }
  const matches = samples.filter(Boolean);
  return matches.length && matches.length >= Math.ceil(samples.length / 2) ? matches[0] : null;
}

async function faceStream(path, { env, signal } = {}) {
  const result = await runAsync('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0',
    '-show_entries', 'stream=width,height:stream_side_data=rotation', '-of', 'json', path],
  { timeout: PROBE_MS, env, signal });
  return JSON.parse(result).streams[0];
}

// Evaluate the deck's key ramp once in a 3D colour lookup table. The
// native replay player can then show keyed video without per-pixel expressions.
function reviewMatte(key, spill) {
  const params = faceKeyParams(key);
  if (!params) return null;
  const { channel, low, high } = params;
  const corners = 32;
  const lines = [`LUT_3D_SIZE ${corners + 1}`];
  const matte = [23, 24, 29];
  for (let b = 0; b <= corners; b++) {
    for (let g = 0; g <= corners; g++) {
      for (let r = 0; r <= corners; r++) {
        const rgb = [r, g, b].map((v) => v * 255 / corners);
        const other = Math.max(rgb[(channel + 1) % 3], rgb[(channel + 2) % 3]);
        const opacity = Math.max(0, Math.min(1, (high - rgb[channel] + other) / (high - low)));
        if (spill) rgb[channel] = Math.min(rgb[channel], other);
        lines.push(rgb.map((v, i) => ((matte[i] + (v - matte[i]) * opacity) / 255).toFixed(5)).join(' '));
      }
    }
  }
  return lines.join('\n') + '\n';
}

export async function muxRecordingPreview({ face, audio, out, rotation, signal, key, spill = true }) {
  const angle = rotation ? ((await faceStream(face, { signal })).side_data_list?.[0]?.rotation ?? 0) - rotation : null;
  const matte = reviewMatte(key, spill);
  const cwd = dirname(out);
  const table = join(cwd, 'review.cube');
  const filter = "scale=w='min(iw,720)':h='min(ih,720)':force_original_aspect_ratio=decrease:force_divisible_by=2,"
    + 'format=gbrp,lut3d=file=review.cube:interp=tetrahedral,format=yuv420p';
  if (matte) writeFileSync(table, matte);
  try {
    await runAsync('ffmpeg', ['-nostdin', '-y', '-loglevel', 'error', '-protocol_whitelist', 'file',
      ...(angle == null ? [] : ['-display_rotation', String(angle)]), '-i', face,
      '-protocol_whitelist', 'file', '-i', audio, '-map', '0:v:0', '-map', '1:a:0',
      ...(matte ? ['-vf', filter, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '22'] : ['-c:v', 'copy']),
      '-c:a', 'aac', '-movflags', '+faststart', out],
    { cwd, timeout: CODEC_MS, signal, why: 'preparing a filmed take for review' });
  } finally {
    if (matte) rmSync(table, { force: true });
  }
}

export async function updateTrackFace(dir, { key, zoom, crop, spill }) {
  if (zoom !== undefined && !validFaceZoom(zoom)) throw new Error('Corner size must be between 0.5 and 4.');
  if (crop !== undefined && !validFaceCrop(crop)) throw new Error('Crop percentages must leave part of the frame visible.');
  if (spill !== undefined && typeof spill !== 'boolean') throw new Error('Spill suppression must be on or off.');
  if ([key, zoom, crop, spill].every((v) => v === undefined)) throw new Error('Choose a footage setting.');
  const read = () => {
    const m = readManifest(dir);
    if (!Array.isArray(m?.slides)) throw new Error('No recorded track manifest in ' + dir);
    return m;
  };
  if (key === 'auto') key = await sampleTrackScreen(dir, read(), crop);
  // Merge into the latest take after FFmpeg returns.
  const manifest = read();
  if (key !== undefined) setManifestFaceKey(manifest, key);
  if (zoom !== undefined) manifest.faceZoom = zoom;
  if (crop !== undefined) {
    if (Object.values(crop).some(Boolean)) manifest.faceCrop = crop;
    else delete manifest.faceCrop;
  }
  if (spill !== undefined) manifest.faceSpill = spill;
  writeFileAtomic(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { faceKey: manifest.faceKey ?? null, faceZoom: manifest.faceZoom ?? 1,
    faceCrop: manifest.faceCrop, faceSpill: manifest.faceSpill };
}

export async function sampleTrackScreen(dir, manifest, crop = manifest?.faceCrop) {
  for (const [i, slide] of (manifest?.slides ?? []).entries()) {
    if (!slide) continue;
    const stem = 'slide-' + String(i + 1).padStart(2, '0');
    const parts = [...(slide.segments ?? []), ...(slide.turns ?? []), ...(slide.voices ?? []).flatMap((v) => v.turns ?? [])];
    const clips = parts.filter((p) => p?.face ?? slide.face).map((p) => p.file?.replace(/\.\w+$/, ''))
      .filter((name) => /^slide-\d+-\d+(?:-t\d+)?$/.test(name));
    if (slide.face) clips.unshift(stem);
    const file = clips.map((name) => join(dir, name + '.mp4')).find(existsSync);
    if (!file) continue;
    const rgba = await runAsync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-vf',
      `scale=${SAMPLE_WIDTH}:${SAMPLE_HEIGHT}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', 'pipe:1'],
    { encoding: 'buffer', timeout: PROBE_MS, why: 'sampling the screen colour' });
    const key = sampleFaceKey(rgba, SAMPLE_WIDTH, SAMPLE_HEIGHT, crop);
    if (!key) throw new Error(NO_SCREEN);
    return key;
  }
  throw new Error('This track has no filmed clip to sample.');
}

/** The seconds a 16-bit PCM WAV runs, from its own header; null when it is not one. */
export function wavSeconds(buf) {
  if (!buf || buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let byteRate = 0;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('ascii', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ' && at + 16 <= buf.length) byteRate = buf.readUInt32LE(at + 16);
    if (id === 'data') return byteRate ? Math.min(size, buf.length - at - 8) / byteRate : null;
    at += 8 + size + (size % 2);
  }
  return null;
}

/**
 * ffmpeg argv: one filmed take → a clip of exactly `seconds`. `tpad` holds the
 * last frame long enough for a take that came in short, and `-t` cuts one
 * that came in long. Even dimensions, because yuv420p refuses odd ones.
 */
export function faceClipArgs({ input, out, seconds }) {
  const t = Math.max(0.04, Number(seconds) || 0).toFixed(3);
  return ['-y', '-loglevel', 'error', '-i', input, '-an',
    '-vf', `fps=${FACE_FPS},scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1,tpad=stop_mode=clone:stop_duration=${t}`,
    '-t', t, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', out];
}

/** ffmpeg argv: the beats' clips, made alike by faceClipArgs, joined without re-encoding. */
export function faceJoinArgs({ list, out }) {
  return ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', out];
}

/** Is there an ffmpeg to make clips with? */
export async function hasFfmpeg({ env = process.env } = {}) {
  try { await runAsync('ffmpeg', ['-version'], { timeout: PROBE_MS, env }); return true; } catch { return false; }
}

/**
 * Write `out` from the filmed `bytes`, as long as the WAV at `wav` (or as
 * filmed, when there is no WAV to measure). The take goes through a scratch
 * file beside `out`, since ffmpeg reads a webm's duration by seeking in it.
 */
export async function writeFaceClip({ bytes, out, wav = null, env = process.env }) {
  let seconds = null;
  if (wav && existsSync(wav)) seconds = wavSeconds(readFileSync(wav));
  const raw = `${out}.take`;
  const tmp = out.replace(/\.mp4$/, '.tmp.mp4');
  writeFileSync(raw, bytes);
  try {
    const args = seconds == null
      ? ['-y', '-loglevel', 'error', '-i', raw, '-an', '-vf', `fps=${FACE_FPS},scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1`,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', tmp]
      : faceClipArgs({ input: raw, out: tmp, seconds });
    await runAsync('ffmpeg', args, { timeout: CODEC_MS, env, why: 'making a filmed beat into a clip' });
    renameSync(tmp, out);
  } finally {
    rmSync(raw, { force: true });
    rmSync(tmp, { force: true });
  }
  return { seconds };
}

/** Join a slide's beats, letterboxing when the phone was turned between beats. */
export async function joinFaceClips({ parts, out, env = process.env }) {
  const list = `${out}.list.txt`;
  const tmp = out.replace(/\.mp4$/, '.tmp.mp4');
  try {
    // Older FFmpeg installs may ship the encoder without ffprobe. Use the
    // normal concat demuxer if dimensions cannot be read.
    const streams = await Promise.all(parts.map((part) => faceStream(part, { env }))).catch(() => []);
    const { width, height } = streams[0] ?? {};
    const mixed = streams.some((s) => s.width !== width || s.height !== height);
    let args;
    if (mixed) {
      const filters = parts.map((_, i) => `[${i}:v]scale=${width}:${height}:force_original_aspect_ratio=decrease,`
        + `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1[v${i}];`).join('')
        + parts.map((_, i) => `[v${i}]`).join('') + `concat=n=${parts.length}:v=1:a=0[v]`;
      args = ['-y', '-loglevel', 'error', ...parts.flatMap((part) => ['-i', part]),
        '-filter_complex', filters, '-map', '[v]', '-c:v', 'libx264', '-preset', 'veryfast',
        '-crf', '20', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', tmp];
    } else {
      writeFileSync(list, parts.map((p) => `file '${p.replaceAll("'", "'\\''")}'`).join('\n') + '\n');
      args = faceJoinArgs({ list, out: tmp });
    }
    await runAsync('ffmpeg', args, { timeout: CODEC_MS, env, why: 'joining the filmed beats of a slide' });
    renameSync(tmp, out);
  } finally {
    rmSync(list, { force: true });
    rmSync(tmp, { force: true });
  }
}
