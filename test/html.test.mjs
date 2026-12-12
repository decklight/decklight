// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The markup tag (src/core/html.js): every interpolation is escaped unless it
// is markup the tag built or a string wrapped in raw().

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { html, raw } from '../src/core/html.js';

const evil = '<img src=x onerror="alert(1)"> & co';

test('element content is escaped', () => {
  assert.equal(String(html`<li>${evil}</li>`),
    '<li>&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; co</li>');
});

test('a double-quoted attribute cannot be closed from inside', () => {
  const out = String(html`<div title="${'" onclick="x'}">a</div>`);
  assert.equal(out, '<div title="&quot; onclick=&quot;x">a</div>');
});

test('raw() goes in as it is, and only what it wraps', () => {
  assert.equal(String(html`<p>${raw('<b>bold</b>')} ${'<i>'}</p>`), '<p><b>bold</b> &lt;i&gt;</p>');
});

test('nested html`` is not escaped twice; arrays join, each item escaped', () => {
  const items = ['a<b', 'c&d'];
  assert.equal(String(html`<ul>${items.map((i) => html`<li>${i}</li>`)}</ul>`),
    '<ul><li>a&lt;b</li><li>c&amp;d</li></ul>');
  assert.equal(String(html`${['<x>', raw('<y>')]}`), '&lt;x&gt;<y>');
});

test('nothing for null, undefined and false; numbers as text', () => {
  assert.equal(String(html`[${null}${undefined}${false}${0}${12.5}]`), '[012.5]');
});

test('it reads as a string where a string is expected', () => {
  const m = html`<i>${'x'}</i>`;
  assert.equal(`${m}`, '<i>x</i>');
  assert.equal('<b>'.concat(m), '<b><i>x</i>');
  assert.equal([m, m].join(''), '<i>x</i><i>x</i>');
});
