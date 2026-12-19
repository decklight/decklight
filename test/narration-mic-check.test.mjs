// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The microphone check (narration-mic-check.js, SPEC PRESENTING), loaded on
// its own: a fake microphone, a fake audio graph and a fake card. No browser.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createMicCheck } from '../src/core/narration-mic-check.js';

let stopped, devices, refuse, store;
const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1 } });
class FakeCtx {
  constructor() { this.state = 'running'; this.destination = {}; this.closed = false; }
  createMediaStreamSource() { return node(); }
  createScriptProcessor() { this.proc = node(); return this.proc; }
  createGain() { return node(); }
  close() { this.closed = true; }
}

beforeEach(() => {
  stopped = 0;
  refuse = null;
  store = {};
  devices = [{ kind: 'audioinput', deviceId: 'a', label: 'Built-in' }, { kind: 'audioinput', deviceId: 'b', label: 'USB <mic>' },
    { kind: 'videoinput', deviceId: 'c', label: 'Camera' }];
  globalThis.window = { AudioContext: FakeCtx };
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: (c) => (refuse
          ? Promise.reject(Object.assign(new Error('no'), { name: refuse }))
          : Promise.resolve({ constraints: c, getTracks: () => [{ stop: () => { stopped++; } }] })),
        enumerateDevices: () => Promise.resolve(devices),
      },
    },
  });
});

function make(over = {}) {
  const card = { querySelector: () => null };
  const check = createMicCheck({
    micEl: () => card, micView: () => 'intro', micUnavailable: () => null,
    micPrefs: () => ({ noise: true, device: 'b' }),
    micDeviceConstraint: (d) => (d ? { deviceId: { exact: d } } : {}),
    MIC_PREFS: 'mic-prefs',
    ...over,
  });
  return { check };
}

test('before the microphone opens, the row offers a microphone test', () => {
  const { check } = make();
  assert.match(check.micCheckRow(), /Test Mac microphone/);
});

test('once open, the row lists the inputs, the chosen one selected, labels escaped', async () => {
  const { check } = make();
  await check.micPreviewStart();
  const row = check.micCheckRow();
  assert.match(row, /<select class="rec-device"/);
  assert.match(row, /<option value="b" selected>USB &lt;mic&gt;<\/option>/);
  assert.doesNotMatch(row, /Camera/, 'only audio inputs');
  assert.match(row, /say a word/);
  check.micPreviewStop();
  assert.equal(stopped, 1, 'the microphone is let go');
});

test('a refusal says why, in words the presenter can act on', async () => {
  for (const [name, re] of [['NotAllowedError', /blocked for this page/], ['NotFoundError', /no microphone was found/],
    ['NotReadableError', /busy in another app/], ['AbortError', /could not be opened/]]) {
    refuse = name;
    const { check } = make();
    await check.micPreviewStart();
    assert.match(check.micCheckRow(), re, name);
    check.micPreviewStop();
  }
});

test('where no microphone can be opened, the check does not try', async () => {
  let asked = 0;
  navigator.mediaDevices.getUserMedia = () => { asked++; return Promise.reject(new Error('x')); };
  const { check } = make({ micUnavailable: () => 'not on file://' });
  await check.micPreviewStart();
  assert.equal(asked, 0);
});

test('picking another input keeps the choice and reopens the microphone with it', async () => {
  const listeners = {};
  const sel = { value: 'a', addEventListener: (ev, fn) => { listeners[ev] = fn; } };
  const { check } = make();
  await check.micPreviewStart();
  check.wireDevice({ querySelector: (q) => (q === '.rec-device' ? sel : null) });
  listeners.change();
  assert.equal(stopped, 1, 'the old one is closed');
  assert.deepEqual(JSON.parse(store['mic-prefs']), { device: 'a' });
  check.micPreviewStop();
});
