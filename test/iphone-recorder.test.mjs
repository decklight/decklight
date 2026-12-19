// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createIPhoneRecorder } from '../cli/iphone-recorder.mjs';
import { recordingPreview } from '../cli/recording-preview.mjs';
import { iphoneRecorderAvailable } from '../src/core/iphone-recorder.js';
import { createTakePreview } from '../src/core/recording-review.js';

test('iPhone recorder availability is requested from the deck origin only', async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true,
    value: new URL('http://127.0.0.1:8788/deck.html'),
  });
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'location', descriptor);
    else delete globalThis.location;
  });
  const fetch = t.mock.method(globalThis, 'fetch', () => Promise.resolve(Response.json({ available: true })));
  assert.equal(await iphoneRecorderAvailable(null), false);
  assert.equal(await iphoneRecorderAvailable('http://127.0.0.1:8789'), false);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(await iphoneRecorderAvailable(''), true);
  assert.equal(fetch.mock.calls[0].arguments[0], '/deck/edit/narration/iphone');
});

test('the recorder requires pairing before it serves take controls', async () => {
  const recorder = createIPhoneRecorder({ deck: 'Test deck' });
  try {
    for (const [body, status] of [['{', 400], ['null', 400], ['{"action":"status"}', 409], ['{"action":"wav"}', 409]]) {
      let reply;
      await recorder.route({ body, res: {}, json: (code, data) => { reply = { code, data }; } });
      assert.equal(reply.code, status);
      assert.equal(reply.data.ok, false);
    }
  } finally {
    recorder.close();
  }
});

test('recording preview distinguishes invalid takes from missing sidecars', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'decklight-review-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const deck = join(dir, 'deck.html');
  const json = (status, data) => ({ status, data });
  const preview = (value) => recordingPreview({ body: JSON.stringify(value), res: {}, json }, deck);
  for (const value of [
    { dir: 'takes', slide: 1, rotation: 45 },
    { dir: 'takes', slide: 0 },
    { dir: 'takes', slide: 1, turn: 1 },
  ]) assert.equal((await preview(value)).status, 400);
  const missing = await preview({ dir: 'takes', slide: 1 });
  assert.equal(missing.status, 404);
  assert.match(missing.data.error, /no available video/);
});

test('the recording card offers video on filmed slides and audio elsewhere', () => {
  const preview = createTakePreview({ editBase: () => '' });
  const saved = { dir: 'takes', mine: true, slides: [1, 2], faces: [1] };
  const ai = { dir: 'generated', slides: [1] };
  assert.equal(preview.selectTrack(null, [ai, saved], ai, (dir) => dir), saved);
  const button = {};
  const card = { querySelector: () => button, querySelectorAll: () => [] };
  preview.wirePlan(card, saved, 1);
  assert.match(button.innerHTML, /data-video[\s\S]*Watch recording · Slide 1/);
  preview.wirePlan(card, saved, 2);
  assert.match(button.innerHTML, /Listen to recording · Slide 2/);
  assert.doesNotMatch(button.innerHTML, /data-video/);
});
