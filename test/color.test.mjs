// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { colorsIn, parseColor, parseColorAlpha } from '../shared/color.mjs';
import { minContrast, validateTheme } from '../shared/theme-check.mjs';

test('CSS literals normalize angle units, scale percentages, and reject malformed input', () => {
  for (const value of ['hsl(-30,50%,50%)', 'hsl(330 50% 50%)']) {
    assert.deepEqual(parseColor(value), [191, 64, 128], value);
  }
  assert.deepEqual(parseColor('hsl(200grad 50% 50%)'), parseColor('hsl(180deg 50% 50%)'));
  assert.deepEqual(parseColor('hsl(390 50% 50%)'), parseColor('hsl(30deg 50% 50%)'));
  assert.deepEqual(parseColor('hsl(0.5turn 50% 50%)'), parseColor('hsl(3.141592653589793rad 50% 50%)'));
  assert.deepEqual(parseColor('hsl(0 200% 60%)'), parseColor('hsl(0 100% 60%)'));
  assert.deepEqual(parseColor('rgb(100%,0%,0%)'), [255, 0, 0]);
  for (const value of ['#12345', '#1234567', 'rgb(25oops 0 0)', 'hsl(20percent 20% 20%)', 'rgb(1,,3)', 'oklch(0.5 0.1 30)', null]) {
    assert.equal(parseColor(value), null, String(value));
  }
  assert.deepEqual(parseColorAlpha('#abcd'), [170, 187, 204, 221 / 255]);
  assert.deepEqual(parseColorAlpha('#aabbccdd'), [170, 187, 204, 221 / 255]);
  assert.deepEqual(parseColorAlpha('rgb(255 0 0 / 50%)'), [255, 0, 0, 0.5]);
  assert.deepEqual(parseColor('rgba(0,0,0,0.3)'), [0, 0, 0]);
  assert.equal(parseColorAlpha('rgba(0,0,0,0.3)')[3], 0.3);
});

test('theme contrast grades translucent foregrounds and recognizes unsupported gradient stops', () => {
  assert.ok(minContrast('rgba(0,0,0,0.3)', '#fff') < 2.2);
  assert.deepEqual(colorsIn('linear-gradient(90deg, #0008, rgb(255 0 0 / 50%) 80%)', { alpha: true }),
    [[0, 0, 0, 136 / 255], [255, 0, 0, 0.5]]);
  assert.deepEqual(colorsIn('linear-gradient(oklch(0.5 0.1 50), #f00, #fff)'), []);
  const css = readFileSync(new URL('../themes/coastal.css', import.meta.url), 'utf8');
  assert.equal(validateTheme(css).ok, true);
  const check = validateTheme(css.replace(/--fg:[^;]+;/, '--fg: rgba(0,0,0,0.3);'));
  assert.ok(check.failures.some((f) => f.fg === 'fg' && f.bg === 'bg' && f.ratio < 4.5));
});
