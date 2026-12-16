// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeFileAtomic } from './atomic-write.mjs';
import { entryMatches, manifestHash, slideBeats, slideTexts } from './narration-manifest.mjs';
import { joinWav, readWav } from './narration-synth.mjs';

// The client sends the passage to the synthesizer only after this preflight.
// Check again at commit time, since the notes or voice can change while it speaks.
export function replaceNarrationBeat(dir, html, slide, seg, request) {
  const manifestPath = join(dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const entry = manifest.slides?.[slide - 1];
  const beats = slideBeats(html)[slide - 1] ?? [];
  const previous = entry?.synthBeats ?? request.before;
  const stem = 'slide-' + String(slide).padStart(2, '0');
  const names = beats.map((_, i) => stem + '-' + String(i + 1).padStart(2, '0') + '.wav');
  if (manifest.recorder !== 'deck' || !entry?.hash || entry.file !== stem + '.wav' || !seg || seg > beats.length ||
    beats.length < 2 || entry.segments?.length !== beats.length ||
    names.some((name, i) => entry.segments[i]?.file !== name || !existsSync(join(dir, name)))) {
    throw new Error('This take needs a whole-slide regeneration. Its original beat WAVs are unavailable.');
  }
  if (!Array.isArray(previous) || previous.length !== beats.length || previous.some((b) => typeof b !== 'string') ||
    !entryMatches(manifest, entry, previous.join(' ')) || beats[seg - 1] !== request.words ||
    (!entry.synthBeats && previous.some((b, i) => i !== seg - 1 && b !== beats[i])) ||
    (request.hash && request.hash !== entry.hash)) {
    throw new Error('The saved take and the other passages differ. Regenerate the slide to update them together.');
  }
  if (request.wav == null) return { hash: entry.hash };
  if (request.hash !== entry.hash || typeof request.wav !== 'string') throw new Error('The take changed. Review the beat again.');
  const changed = Buffer.from(request.wav, 'base64');
  const parsed = readWav(changed);
  if (parsed?.format !== 1 || parsed.bits !== 16 || parsed.channels !== 1 || !parsed.data.length ||
      parsed.rate < 8000 || parsed.rate > 192000) throw new Error('The voice returned an unreadable beat.');
  const clips = names.map((name, i) => i === seg - 1 ? changed : readFileSync(join(dir, name)));
  const whole = joinWav(clips, clips.slice(1).map(() => 0.35));
  if (!whole) throw new Error('The new beat and the saved take use different audio formats.');
  const recorded = previous.slice();
  recorded[seg - 1] = beats[seg - 1];
  const text = recorded.every((b, i) => b === beats[i]) ? slideTexts(html)[slide - 1] : recorded.join(' ');
  delete entry.hashVoice;
  entry.hash = manifestHash(manifest, text);
  entry.synthBeats = recorded;
  const segment = names[seg - 1].slice(0, -4);
  const changes = new Map([
    [names[seg - 1], changed], [stem + '.wav', whole], [stem + '.txt', text],
    [segment + '.visemes.json', null], [stem + '.visemes.json', null],
    ['manifest.json', JSON.stringify(manifest, null, 2) + '\n'],
  ]);
  if (existsSync(join(dir, segment + '.txt'))) changes.set(segment + '.txt', beats[seg - 1]);
  const undo = new Map();
  const write = (path, data) => data == null ? rmSync(path, { force: true }) : writeFileAtomic(path, data);
  try {
    for (const [name, data] of changes) {
      const path = join(dir, name);
      undo.set(path, existsSync(path) ? readFileSync(path) : null);
      write(path, data);
    }
  } catch (error) {
    for (const [path, data] of undo) write(path, data);
    throw error;
  }
  return { hash: entry.hash, saved: true };
}
