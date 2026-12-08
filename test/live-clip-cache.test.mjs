// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLiveClipCache } from '../src/core/live-clip-cache.js';

const position = (n, voice = 'voice') => ({ slot: String(n), voice });
const clip = (name, size = 1) => ({ url: name, blob: new Blob([new Uint8Array(size)]) });

test('live clips deduplicate, evict least recently used URLs, and honor the byte cap', async () => {
  const revoked = [];
  const cache = createLiveClipCache({ maxClips: 3, maxBytes: 4, revoke: (url) => revoked.push(url) });
  const a = cache.load('a', position(1), () => clip('a'));
  assert.equal(cache.load('a', position(1), () => assert.fail('sent twice')), a);
  await a;
  await cache.load('b', position(2), () => clip('b'));
  cache.get('a');
  await cache.load('c', position(3), () => clip('c', 3));
  assert.deepEqual(revoked, ['b']);
  assert.deepEqual(cache.stats(), { clips: 2, bytes: 4 });
});

test('look-ahead, playback, and recording keep clips alive until their last use', async () => {
  const revoked = [];
  const cache = createLiveClipCache({ maxClips: 2, revoke: (url) => revoked.push(url) });
  cache.protect(['next']);
  const releasePlay = cache.hold('playing', 'playback');
  const releaseTake = cache.hold('recording', 'recording');
  for (const [i, key] of ['next', 'playing', 'recording'].entries()) await cache.load(key, position(i), () => clip(key));
  assert.deepEqual(revoked, []);
  cache.invalidate((slot) => slot === '1');
  releasePlay();
  assert.deepEqual(revoked, ['playing']);
  releaseTake();
  cache.protect([]);
  await cache.load('edited', position(0), () => clip('edited'));
  assert.deepEqual(revoked, ['playing', 'next']);
});

test('navigation drops requests outside the look-ahead without canceling a shared playback', async () => {
  const cache = createLiveClipCache();
  const request = (ctl) => new Promise((ok, reject) => {
    ctl.signal.addEventListener('abort', () => reject(ctl.signal.reason), { once: true });
  });
  const held = cache.hold('playing', 'playback');
  cache.protect(['playing', 'prefetch']);
  const playing = cache.load('playing', position(1), () => clip('playing'));
  const missed = cache.load('prefetch', position(2), request);
  await Promise.resolve();
  cache.protect(['new slide']);
  await assert.rejects(missed, { name: 'AbortError' });
  assert.equal((await playing).url, 'playing');
  held();
});

test('stopping cancels in-flight live clips, keeps recordings, and allows retries', async () => {
  const cache = createLiveClipCache();
  const hold = cache.hold('recording', 'recording');
  const wait = (ctl) => new Promise((ok, reject) => {
    ctl.signal.addEventListener('abort', () => reject(ctl.signal.reason), { once: true });
  });
  const stopped = cache.load('live', position(0), wait);
  const recording = cache.load('recording', position(1), wait);
  await Promise.resolve();
  cache.abortPending();
  await assert.rejects(stopped, { name: 'AbortError' });
  assert.equal(cache.has('live'), false);
  assert.equal(cache.has('recording'), true);
  cache.discardRecordings();
  await assert.rejects(recording, { name: 'AbortError' });
  hold();
  assert.equal(await cache.load('live', position(0), () => null), null);
  assert.deepEqual(await cache.load('speech', position(1), () => ({ speech: 'Hello' })), { speech: 'Hello' });
});
