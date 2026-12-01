// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { stitchWav } from '../src/core/narration.js';
import { recorderManifest, trackDrift } from '../tools/narration-manifest.mjs';
import { readWav } from '../tools/narration-synth.mjs';
import { replaceNarrationBeat } from '../tools/replace-narration-beat.mjs';

test('regenerating one beat preserves the other WAV, rebuilds the slide, and checks for concurrent edits', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'decklight-synth-beat-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const before = ['One.', 'Two.'];
  const html = '<section><aside class="notes">One. [click] Revised.</aside></section>';
  const manifest = recorderManifest({ header: { engine: 'piper', voice: 'test' }, texts: [before.join(' ')],
    range: { from: 1, to: 1 }, recorded: { 1: { segments: [1, 2] } } });
  const write = (name, data) => writeFileSync(join(dir, name), data);
  const read = (name) => readFileSync(join(dir, name));
  const wav = async (value) => Buffer.from(await stitchWav([Uint8Array.of(value, 0)], 24000).arrayBuffer());
  const kept = await wav(1);
  write('manifest.json', JSON.stringify(manifest));
  write('slide-01-01.wav', kept);
  write('slide-01-02.wav', await wav(2));
  write('slide-01.wav', kept);
  const params = { before, words: 'Revised.' };
  const { hash } = replaceNarrationBeat(dir, html, 1, 2, params);
  const changed = await wav(3);
  const save = { ...params, hash, wav: changed.toString('base64') };
  assert.throws(() => replaceNarrationBeat(dir, html.replace('One.', 'Other.'), 1, 2, save), /other passages differ/);
  assert.deepEqual(read('slide-01-01.wav'), kept);
  replaceNarrationBeat(dir, html, 1, 2, save);
  assert.deepEqual(read('slide-01-01.wav'), kept);
  assert.deepEqual(read('slide-01-02.wav'), changed);
  const { data } = readWav(read('slide-01.wav'));
  assert.equal(data.length, 4 + 0.35 * 24000 * 2);
  assert.equal(data[0], 1);
  assert.equal(data.at(-2), 3);
  assert.deepEqual(trackDrift(JSON.parse(read('manifest.json')), html).drift, []);
  assert.throws(() => replaceNarrationBeat(dir, html, 1, 2, save), /other passages differ/);
  const twoEdits = html.replace('One.', 'New first.').replace('Revised.', 'New second.');
  const next = { words: 'New second.' };
  const again = replaceNarrationBeat(dir, twoEdits, 1, 2, next);
  replaceNarrationBeat(dir, twoEdits, 1, 2, { ...next, ...again, wav: changed.toString('base64') });
  assert.equal(read('slide-01.txt').toString(), 'One. New second.');
  assert.equal(trackDrift(JSON.parse(read('manifest.json')), twoEdits).drift.length, 1);
});
