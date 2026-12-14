// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The inspector's Options tab (src/core/options-tab.js): which block a
// selection is, what a code block's settings read as, what a video's changed
// fields write, and where a figure may count from. The tab itself is the
// `options*` engine harness modes'; these are its pure parts.

import test from 'node:test';
import assert from 'node:assert/strict';
import { codeBlockOf, videoOf, terminalOf, frameOf, figureOf, codeSettingsOf, videoSet, isCountFrom } from '../src/core/options-tab.js';
import { h } from './fake-nodes.mjs';

const code = (lang = 'js', attrs = {}) => h('pre', attrs, h('code', lang ? { class: `language-${lang}` } : {}, 'let x = 1;'));

// ── which block the selection is ───────────────────────────────────────────

test('nothing selected is no block', () => {
  for (const of of [codeBlockOf, videoOf, terminalOf, frameOf, figureOf]) {
    assert.equal(of(null), null, of.name);
    assert.equal(of({}), null, of.name);
  }
});

test('a code block: the one clicked, else the only one in the element', () => {
  const a = code();
  const b = code('py');
  const top = h('div', {}, a, b);
  assert.equal(codeBlockOf({ top }), null, 'two blocks, no click: none');
  assert.equal(codeBlockOf({ top, clicked: b.children[0] }), b);
  assert.equal(codeBlockOf({ top: h('div', {}, a) }), a);
  assert.equal(codeBlockOf({ top: a }), a);
});

test('a <pre> with no <code>, a terminal\'s and one in the notes are not code blocks', () => {
  assert.equal(codeBlockOf({ top: h('pre', {}, 'plain') }), null);
  assert.equal(codeBlockOf({ top: h('div', { class: 'terminal' }, code()) }), null);
  assert.equal(codeBlockOf({ top: h('aside', {}, code()) }), null);
});

test('a click on a node no longer in the page is not followed', () => {
  const a = code();
  const top = h('div', {}, a, code());
  const gone = a.children[0];
  gone.isConnected = false;
  assert.equal(codeBlockOf({ top, clicked: gone }), null);
});

test('a video: the author\'s, never the slide\'s background clip', () => {
  const v = h('video', { src: 'a.mp4' });
  assert.equal(videoOf({ top: h('div', {}, v) }), v);
  assert.equal(videoOf({ top: h('div', { class: 'slide-bg' }, h('video')) }), null);
  assert.equal(videoOf({ top: h('div', {}, h('video'), h('video')) }), null);
});

test('a terminal is a div.terminal, clicked in or the only one', () => {
  const t = h('div', { class: 'terminal' }, h('pre', {}, '$ ls'));
  assert.equal(terminalOf({ top: t }), t);
  assert.equal(terminalOf({ top: h('section', {}, t) }), t);
  assert.equal(terminalOf({ top: h('section', {}, h('div', { class: 'terminal' }), h('div', { class: 'terminal' })), clicked: null }), null);
});

test('a framed page: the selection itself, or the only one in it', () => {
  const f = h('iframe', { src: 'https://example.org' });
  assert.equal(frameOf({ top: f }), f);
  assert.equal(frameOf({ top: h('div', {}, f) }), f);
  assert.equal(frameOf({ top: h('div', {}, h('iframe'), h('iframe')) }), null);
});

test('a figure\'s value: from a click anywhere in its figure, or the only one', () => {
  const value = h('span', { 'data-figure': '' }, '42');
  const label = h('span', {}, 'customers');
  const fig = h('div', { class: 'figure' }, value, label);
  const top = h('div', {}, fig, h('div', { class: 'figure' }, h('span', { 'data-figure': '' }, '7')));
  assert.equal(figureOf({ top, clicked: label }), value);
  assert.equal(figureOf({ top }), null);
  assert.equal(figureOf({ top: fig }), value);
});

// ── codeSettingsOf ─────────────────────────────────────────────────────────

test('a bare code block has the defaults', () => {
  assert.deepEqual(codeSettingsOf(code('')), {
    raw: '', language: '', numbers: false, fit: 'off', steps: [], endLit: false, labels: [], keep: false,
  });
});

test('a code block reads its language, numbers, fit, steps and callouts', () => {
  const pre = code('js', {
    'data-lines-numbers': '', 'data-fit': 'fill', 'data-lines': '1-2|4', 'data-lines-end': 'all',
    'data-callouts': 'set up|résultat', 'data-callouts-keep': '',
  });
  assert.deepEqual(codeSettingsOf(pre), {
    raw: 'js', language: 'javascript', numbers: true, fit: 'fill', steps: ['1-2', '4'], endLit: true, labels: ['set up', 'résultat'], keep: true,
  });
});

test('a language the field does not offer is kept as written, and read as none of them', () => {
  const s = codeSettingsOf(code('klingon'));
  assert.equal(s.raw, 'klingon');
  assert.equal(s.language, null);
});

test('bare data-fit shrinks; data-lines-end other than all is not lit', () => {
  const s = codeSettingsOf(code('js', { 'data-fit': '', 'data-lines-end': 'last' }));
  assert.equal(s.fit, 'shrink');
  assert.equal(s.endLit, false);
});

// ── videoSet ───────────────────────────────────────────────────────────────

test('nothing changed writes nothing', () => {
  assert.deepEqual(videoSet(new Set(), { src: 'a.mp4' }), {});
});

test('a video writes only what changed: switches as true or null, an emptied poster as null', () => {
  const state = { src: 'clips/été.mp4', poster: '', controls: true, loop: false, muted: true, autoplay: false };
  assert.deepEqual(videoSet(new Set(['src', 'poster', 'controls', 'loop']), state), { src: 'clips/été.mp4', poster: null, controls: true, loop: null });
  assert.deepEqual(videoSet(['poster', 'autoplay'], { ...state, poster: 'still.jpg', autoplay: true }), { poster: 'still.jpg', autoplay: true });
});

test('a source cleared is written as typed: the server refuses it, not the field', () => {
  assert.deepEqual(videoSet(['src'], { src: '' }), { src: '' });
});

// ── isCountFrom ────────────────────────────────────────────────────────────

test('a figure counts from a plain number', () => {
  for (const ok of ['0', '50', '-3', '1.5', '999999999999', '0.123456']) assert.ok(isCountFrom(ok), ok);
});

test('a comma, a unit, a space, a sign alone or too many digits is not a count', () => {
  for (const bad of ['', '1,5', '50%', '1 000', '-', '+5', '.5', '5.', '1e3', '1234567890123', '0.1234567', '٣']) {
    assert.equal(isCountFrom(bad), false, bad);
  }
});
