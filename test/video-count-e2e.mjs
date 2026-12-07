// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Run with node test/video-count-e2e.mjs after building. Needs Chrome and ffmpeg.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = mkdtempSync(join(root, 'video-count-'));
const deck = join(dir, 'counts.html');
const movie = join(dir, 'counts.mp4');
try {
  // Reflect the sampled text in a solid swatch so we can read the encoded
  // frames without OCR. No CSS transition or SMIL drives this slide.
  const fixture = (reduced) => `<!doctype html><html><head><meta charset="utf-8">
    <link rel="stylesheet" href="../dist/decklight.css">
    <style>.decklight section.active { background: var(--swatch, black); }</style>
    </head><body><div class="decklight"><section><svg viewBox="0 0 1000 240" data-build>
      <g><text y="100">Pending</text></g>
      <g><text y="100" data-figure data-count data-count-from="7.5">2.5M</text></g>
    </svg></section><section>End</section></div>
    <script src="../dist/decklight.js"></script><script>
      const media = window.matchMedia.bind(window);
      window.matchMedia = q => q === '(prefers-reduced-motion: reduce)'
        ? {matches:${reduced}, addEventListener(){}, removeEventListener(){}} : media(q);
      Decklight.init({transition:'none'});
      const el = document.querySelector('[data-count]');
      function swatch() {
        const colors = {'7.5M':'red', '3.1M':'lime', '2.5M':'blue'};
        el.closest('section').style.setProperty('--swatch', colors[el.textContent] || 'black');
      }
      swatch();
      new MutationObserver(swatch).observe(el, {characterData:true, subtree:true});
    </script></body></html>`;
  function render(parallel, ...flags) {
    return execFileSync(process.execPath, ['cli/decklight.mjs', 'video', deck, '-o', movie,
      '--size', '320x180', '--fps', '10', '--hold', '2', '--parallel', String(parallel), ...flags],
    { cwd: root, encoding: 'utf8' });
  }
  // Sample the slide's center background, clear of the text on its left.
  const frames = () => execFileSync('ffmpeg', ['-v', 'error', '-i', movie,
    '-vf', 'crop=8:8:iw/2:ih/2,scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
  writeFileSync(deck, fixture(false));
  render(2);
  const pixels = frames();
  for (const [frame, channel] of [[40, 0], [47, 1], [54, 2], [59, 2]]) {
    const rgb = [...pixels.subarray(frame * 3, frame * 3 + 3)];
    assert.ok(rgb[channel] > 200 && rgb.filter((_, i) => i !== channel).every(v => v < 50),
      `frame ${frame} should show ${['7.5M', '3.1M', '2.5M'][channel]}, got RGB ${rgb}`);
  }
  render(1, '--no-cache');
  assert.deepEqual(frames(), pixels, 'serial and parallel renders sample the same values');
  assert.match(render(2), /reused 2 of 2 slides/);
  assert.deepEqual(frames(), pixels, 'cached count frames match the fresh render');
  writeFileSync(deck, fixture(true));
  render(1);
  const reduced = frames();
  for (let frame = 40; frame < 60; frame++) {
    assert.ok(reduced[frame * 3 + 2] > 200, 'reduced motion holds the authored 2.5M throughout the build');
  }
  console.log('video-count-e2e: countdown verified in parallel, serial, cached and reduced-motion exports');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
