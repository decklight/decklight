// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Both renderers measure channel excess in 8-bit sRGB. Grey noise stays
// opaque; a weakly saturated screen needs a narrower fade than a studio one.
export function faceKeyParams(key) {
  const hex = key === 'green' ? '#00b140' : key === 'blue' ? '#0047bb' : key;
  if (typeof hex !== 'string' || !/^#[\da-f]{6}$/i.test(hex)) return null;
  const [r, g, b] = hex.slice(1).match(/../g).map((pair) => parseInt(pair, 16));
  const blue = b > g;
  const excess = blue ? b - Math.max(r, g) : g - Math.max(r, b);
  if (excess <= 0) return null;
  const low = Math.max(3, excess * 0.12);
  const high = Math.max(low + 4, excess * 0.75);
  return { channel: blue ? 2 : 1, low, high };
}

export const SAMPLE_WIDTH = 64;
export const SAMPLE_HEIGHT = 48;
export const NO_SCREEN = 'The frame edges are not mostly green or blue. Show the screen along both sides and try again.';

// Sample the outer eighth on both sides. Use the tenth percentile among
// the dominant hue's pixels, so dark areas count and isolated noise does not.
export function sampleFaceKey(rgba, width = SAMPLE_WIDTH, height = SAMPLE_HEIGHT) {
  const greens = [], blues = [];
  const edge = Math.max(1, Math.floor(width / 8));
  for (let y = 0; y < height; y++) {
    for (let i = 0; i < 2 * edge; i++) {
      const x = i < edge ? i : width - 2 * edge + i;
      const p = (y * width + x) * 4;
      const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
      const excess = Math.max(g, b) - Math.max(r, Math.min(g, b));
      if (excess >= 8 && rgba[p + 3] > 240) (g > b ? greens : blues).push({ r, g, b, excess });
    }
  }
  const pixels = greens.length > blues.length ? greens : blues;
  if (pixels.length <= edge * height) return null;
  pixels.sort((a, b) => a.excess - b.excess);
  const { r, g, b } = pixels[Math.floor(pixels.length * 0.1)];
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

export function setManifestFaceKey(manifest, key) {
  if (key === 'off') delete manifest.faceKey;
  else if (faceKeyParams(key)) manifest.faceKey = key;
  else throw new Error('choose green, blue, auto, off or a #rrggbb colour whose green or blue channel leads both other channels');
}
