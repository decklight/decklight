// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { createReadStream } from 'node:fs';
import { mkdtemp, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { readManifest } from '../tools/deck-family.mjs';
import { faceKeyParams } from '../shared/face-key.mjs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { detectGreenScreen, muxRecordingPreview } from '../tools/face-clip.mjs';

export async function recordingPreview({ body, res, json }, deckPath) {
  const { dir, slide, beat, turn, rotation = 0, keyScreen = true } = JSON.parse(body) ?? {};
  if (typeof dir !== 'string' || !dir || dir.length > 200 || /^[/\\]|^[a-zA-Z]:/.test(dir)
    || dir.split(/[/\\]/).includes('..') || !Number.isInteger(slide) || slide < 1 || slide > 9999
    || (beat != null && (!Number.isInteger(beat) || beat < 1 || beat > 999))
    || (turn != null && (!Number.isInteger(turn) || turn < 1 || turn > 999 || beat == null))
    || ![0, 90, 180, 270].includes(rotation)) return json(400, { ok: false, error: 'Invalid recording preview.' });
  const deckDir = await realpath(dirname(deckPath));
  const stem = `slide-${String(slide).padStart(2, '0')}` + (beat == null ? '' : `-${String(beat).padStart(2, '0')}`)
    + (turn == null ? '' : `-t${turn}`);
  const take = resolve(deckDir, dir, stem);
  const inputs = await Promise.all(['.mp4', '.wav'].map((ext) => realpath(take + ext))).catch(() => null);
  if (!inputs || inputs.some((file) => !file.startsWith(deckDir + sep) || relative(deckDir, file).split(sep).some((part) => part.startsWith('.')))) {
    return json(404, { ok: false, error: 'This take has no available video.' });
  }

  const files = await Promise.all(inputs.map((input) => stat(input))).catch(() => []);
  if (files.length !== 2 || files.some((file) => !file.isFile())) {
    return json(404, { ok: false, error: 'This take has no available video.' });
  }

  const [face, audio] = inputs;
  const folder = await mkdtemp(join(tmpdir(), 'decklight-review-'));
  const out = join(folder, 'replay.mp4');
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  try {
    const { signal } = controller;
    const settings = readManifest(dirname(face));
    const key = faceKeyParams(settings?.faceKey)
      ? settings.faceKey : await detectGreenScreen(face, { signal }).catch(() => null);
    await muxRecordingPreview({ face, audio, out, rotation, signal, key: keyScreen ? key : null,
      spill: settings?.faceSpill !== false });
    const { size } = await stat(out);
    res.writeHead(200, {
      'content-type': 'video/mp4',
      'content-length': size,
      'cache-control': 'no-store',
      ...(key ? { 'x-decklight-face-key': key } : {}),
    });
    await pipeline(createReadStream(out), res, { signal });
  } catch {
    if (!res.destroyed && !res.headersSent) json(422, { ok: false, error: 'Decklight could not prepare the video preview.' });
  } finally {
    controller.abort();
    res.off('close', cancel);
    await rm(folder, { recursive: true, force: true });
  }
}
