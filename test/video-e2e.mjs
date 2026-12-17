// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// decklight video, end to end: a real headless Chrome and a real ffmpeg render
// a 2-slide fixture to an mp4, and ffprobe vouches for the result. Runnable
// manually — `node test/video-e2e.mjs` — and deliberately NOT part of
// `npm test` (the *.test.mjs glob) or `npm run verify`: it needs ffmpeg, which
// a contributor's machine may not have, and skipping inside the blessed suites
// would let "green" mean "not actually run". When ffmpeg (or a Chrome) is
// missing it says so and exits 0 — except when CI is set, where a SKIP exits 1:
// the `video + cdp end to end` step of `unit tests · Ubuntu · node 24` runs it,
// and a gating step that skipped would be a green tick for nothing.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { unzip } from '../tools/zip.mjs';
import { ffprobeArgs } from '../tools/video.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skip = (why) => {
  console.log(`video-e2e: SKIP — ${why}`);
  process.exit(process.env.CI ? 1 : 0);
};

const have = (bin) => {
  try { execFileSync(bin, ['-version'], { stdio: 'ignore' }); return true; }
  catch (e) { return e?.code !== 'ENOENT'; }
};
if (!have('ffmpeg') || !have('ffprobe')) {
  skip('ffmpeg/ffprobe not installed (apt install ffmpeg / brew install ffmpeg)');
}
// chromeBin() exits the process when no browser exists, so probe it out-of-process
const { spawnSync } = await import('node:child_process');
const probe = spawnSync(process.execPath,
  ['-e', `import(${JSON.stringify(pathToFileURL(join(root, 'tools', 'chrome.mjs')).href)}).then(m => m.chromeBin('probe'))`]);
if (probe.status !== 0) {
  skip('no Chrome found (install one, or point $CHROME at it)');
}
if (!existsSync(join(root, 'dist', 'decklight.js'))) {
  skip('dist/ not built (run npm install or npm run build)');
}

// A 2-slide fixture: slide 2 opts into a per-slide hold via data-video-hold —
// with --hold 1 both slides hold 1s, so the whole video comes out ≈ 2s.
//
// The fixture lives UNDER the repo root and references the runtime with a
// RELATIVE `../dist/…`. video serves the deck over http://127.0.0.1 rooted at
// the cwd (#229) instead of over file://, so an absolute-path <link> would not
// resolve as a URL and the deck must sit inside the served tree — both of which
// a repo-root-relative fixture, run with cwd=root, satisfies.
//
// NOT a dot-prefixed directory. That is the one shape the serving core refuses
// outright — no path segment may start with a dot (PRESENT) — so `.video-e2e-x/
// deck.html` was answered 403 and this harness spent every run filming the word
// `forbidden` on a black page. Everything it asserted (the file exists, ~2s
// long, an h264 and an aac stream) was true of that error page, which is why it
// went unnoticed; the frame assertion below is what makes that impossible now.
const dir = mkdtempSync(join(root, 'video-e2e-'));
const deck = join(dir, 'deck.html');
writeFileSync(deck, `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="../dist/decklight.css">
<style>.decklight { --bg:#1d4ed8; --fg:#e8eaf2; --muted:#8b90a3; --heading-color:#fff; }</style>
</head><body>
<div class="decklight">
  <section><h2>Slide one</h2><ul data-build><li>built</li><li>fully</li></ul></section>
  <section data-video-hold="1"><h2>Slide two</h2><p>the end</p></section>
</div>
<script src="../dist/decklight.js"></script>
<script>Decklight.init({ transition: 'none' });</script>
</body></html>`);

const out = join(dir, 'exact.mp4');
const webm = join(dir, 'live.webm');
const subbed = join(dir, 'subtitles.mp4');
try {
  const log = execFileSync(process.execPath,
    [join(root, 'cli', 'decklight.mjs'), 'video', deck, '-o', out, '--hold', '1', '--fps', '10'],
    { encoding: 'utf8', cwd: root });
  console.log(log.trim());

  assert.ok(existsSync(out), 'the mp4 exists');
  assert.ok(statSync(out).size > 1000, 'and is not an empty shell');
  assert.match(log, /reused 0 of 2 slides/);
  const source = readFileSync(deck, 'utf8');
  writeFileSync(deck, source.replace('Slide two', 'Second slide'));
  const rerendered = execFileSync(process.execPath,
    [join(root, 'cli', 'decklight.mjs'), 'video', deck, '-o', out, '--hold', '1', '--fps', '10', '--parallel', '1'],
    { encoding: 'utf8', cwd: root });
  assert.match(rerendered, /slide 01: reused/);
  assert.match(rerendered, /reused 1 of 2 slides/);
  writeFileSync(deck, source);

  // Slide one's `data-build` list steps twice, and a silent slide gives every
  // build its own frame at the slide's hold — so 3 frames of 1s, then slide
  // two's own 1s: ~4s, not the ~2s this asserted when a whole slide was one
  // still. The build-up is the point; the arithmetic moving is the proof.
  const duration = Number(execFileSync('ffprobe', ffprobeArgs(out), { encoding: 'utf8' }).trim());
  assert.ok(Math.abs(duration - 4) < 0.5,
    `slide 1 builds twice (3 × 1s) + slide 2's 1s ≈ 4s, got ${duration}s`);

  // The PICTURE, not just the container: average one frame down to a single
  // pixel. An error page and a rendered slide both produce a playable mp4 with
  // the right streams — only the colour tells them apart, and for four releases
  // nothing looked (this harness filmed the word `forbidden` on black).
  //
  // The test is the HUE, not a tolerance around the exact background: which
  // frame lands at 0.3s depends on how the slide builds, and each one averages
  // its own mix of background, heading and body text (#1d4ed8 flat vs #15358d
  // with content over it). What no refusal page can fake is being blue.
  const px = execFileSync('ffmpeg', ['-v', 'error', '-ss', '0.3', '-i', out, '-frames:v', '1',
    '-vf', 'scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { encoding: 'buffer' });
  const [r, g, b] = px;
  const hex = `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  assert.ok(b > 80 && b > r + 40 && b > g + 40,
    `the frame should be the deck's blue (#1d4ed8 under its content), got ${hex}`
    + ' — a grey or black frame here means the deck was never served (403) and this filmed the error page');

  // one video stream, one CONTINUOUS audio stream — silent slides still carry audio
  const streams = execFileSync('ffprobe', ['-v', 'error', '-show_entries',
    'stream=codec_type,codec_name', '-of', 'csv=p=0', out], { encoding: 'utf8' }).trim().split('\n');
  assert.ok(streams.some((s) => s.includes('h264,video')), `has an h264 video stream (${streams})`);
  assert.ok(streams.some((s) => s.includes('aac,audio')), `has an aac audio stream (${streams})`);

  console.log(`video-e2e: OK — ${out} is ${duration.toFixed(2)}s of playable mp4`);

  // A slide that MOVES is filmed moving (#914): a dot crossing an SVG under
  // SMIL is at a different place half a second in — two frames that hash alike
  // are a still looped, which is what every slide was before — and the segment
  // is exactly as long as the still would have been.
  const moverDeck = join(dir, 'mover.html');
  writeFileSync(moverDeck, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><link rel="stylesheet" href="../dist/decklight.css"></head><body>
<div class="decklight"><section><svg width="600" height="200"><circle r="30" cy="100" fill="#f43f5e">
  <animate attributeName="cx" from="30" to="570" dur="1s" repeatCount="indefinite"/></circle></svg></section></div>
<script src="../dist/decklight.js"></script><script>Decklight.init({ transition: 'none' });</script>
</body></html>`);
  const mover = join(dir, 'mover.mp4');
  try {
    const moved = execFileSync(process.execPath,
      [join(root, 'cli', 'decklight.mjs'), 'video', moverDeck, '-o', mover, '--hold', '1', '--fps', '10'],
      { encoding: 'utf8', cwd: root });
    // `moving` is printed only when the frames came from a page held open over
    // CDP (tools/cdp.mjs, Node 22's WebSocket); a slide that fell back to a
    // still has no `moving` in its line, and fails here.
    assert.match(moved, /slide 01: 1\.0s \(silence\) · moving 1\.0s/, `the moving slide fell back to a still:\n${moved}`);
    const frameHash = (t) => execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', mover, '-frames:v', '1', '-f', 'md5', '-'], { encoding: 'utf8' }).trim();
    assert.notEqual(frameHash(0.1), frameHash(0.6), 'the dot moved between 0.1s and 0.6s');
    const len = Number(execFileSync('ffprobe', ffprobeArgs(mover), { encoding: 'utf8' }).trim());
    assert.ok(Math.abs(len - 1) < 0.1, `a moving slide holds what a still would (1s), got ${len}s`);
    console.log('video-e2e: OK — an SMIL slide is filmed moving, at its hold');
  } finally { rmSync(mover, { force: true }); }

  // Formats and subtitles, with ffprobe as the judge. Slide two gets a voice —
  // a generated tone and the script beside it, which is all a voiceover folder
  // is to this command — and the deck renders as a WebM with its subtitles as a
  // track, then as an mp4 with a .srt beside it.
  const vo = join(dir, 'voiceover');
  mkdirSync(vo);
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5', '-c:a', 'aac', join(vo, 'slide-02.m4a')]);
  writeFileSync(join(vo, 'slide-02.txt'), 'Slide two speaks. Then it stops.');
  writeFileSync(join(vo, 'manifest.json'), JSON.stringify({ slides: [null, { file: 'slide-02.m4a' }] }));
  const streamsOf = (file) => execFileSync('ffprobe', ['-v', 'error', '-show_entries',
    'stream=codec_type,codec_name', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim().split('\n');
  const render = (file, ...flags) => console.log(execFileSync(process.execPath,
    [join(root, 'cli', 'decklight.mjs'), 'video', deck, '-o', file, '--hold', '1', '--fps', '10', ...flags],
    { encoding: 'utf8', cwd: root }).trim());

  render(webm, '--render', 'live', '--quality', 'draft', '--subtitles', 'embed');
  const ws = streamsOf(webm);
  for (const want of ['vp9,video', 'opus,audio', 'webvtt,subtitle']) assert.ok(ws.some((s) => s.includes(want)), `webm has ${want} (${ws})`);
  // The picture still moves near the end: the last slide, not a frame frozen
  // earlier in the talk (#1254).
  const liveLen = Number(execFileSync('ffprobe', ffprobeArgs(webm), { encoding: 'utf8' }).trim());
  const liveHash = (t) => execFileSync('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', webm, '-frames:v', '1', '-f', 'md5', '-'], { encoding: 'utf8' }).trim();
  assert.notEqual(liveHash(0.5), liveHash(liveLen - 0.3), 'the live capture reaches the last slide');

  // A stall stops the capture and says where and why, rather than writing a
  // video whose rest is one frame: a dead animation loop, then a page error.
  for (const [fault, reason] of [['freeze@1.5', /stopped animating/], ['throw@3.5', /page error: Error: simulated failure/]]) {
    const stalled = join(dir, 'stalled.webm');
    const run = spawnSync(process.execPath,
      [join(root, 'cli', 'decklight.mjs'), 'video', deck, '-o', stalled, '--hold', '1', '--fps', '10', '--render', 'live', '--quality', 'draft'],
      { encoding: 'utf8', cwd: root, env: { ...process.env, DECKLIGHT_TEST_LIVE_FAULT: fault } });
    const said = run.stdout + run.stderr;
    assert.notEqual(run.status, 0, `${fault}: the export fails\n${said}`);
    assert.match(said, /live capture stopped at slide \d+, 0:0\d into the talk/, said);
    assert.match(said, reason, said);
    assert.ok(!existsSync(stalled), `${fault}: no video is written`);
    console.log(`video-e2e: ${fault} → ${said.split('\n').find((line) => line.includes('live capture stopped')).trim()}`);
  }
  console.log('video-e2e: OK — a live capture reaches its end, and a stalled one fails naming the slide and the cause');

  render(subbed, '--subtitles', 'file');
  const srt = readFileSync(subbed.replace(/\.mp4$/, '.srt'), 'utf8');
  // slide one is three 1s frames of builds, so slide two starts speaking at 3s
  assert.match(srt, /^1\n00:00:03,000 --> 00:00:03,\d{3}\nSlide two speaks\.\n\n2\n/, srt);
  assert.match(srt, /Then it stops\.\n$/);
  assert.ok(!streamsOf(subbed).some((s) => s.includes('subtitle')), 'a sidecar is not also a track');
  console.log('video-e2e: OK — webm with an embedded WebVTT track, mp4 with a .srt beside it');

  // Sample the title, narrator and unmarked sibling independently. A green
  // character is also a stand-in for a filmed face composited by FFmpeg.
  writeFileSync(deck, `<!doctype html><html><head><link rel="stylesheet" href="../dist/decklight.css">
    <style>.decklight { --bg: black; --character-solo-size: 40vh; }
    .title, .body { position: absolute; left: 5%; width: 30%; height: 15%; margin: 0; }
    .title { top: 5%; } .title span { display:block; height:100%; background:red; animation:write-in .4s steps(1,end) both; }
    @keyframes write-in { from {opacity:0} to {opacity:1} }
    .body { bottom: 5%; background: blue; visibility: visible; }
    </style></head><body><div class="decklight"><section>Intro</section><section data-face="full" data-template="sample/divider">
    <h2 class="title" data-slot="title"><span>Divider</span></h2><p class="body">Body</p></section></div>
    <script type="application/json" data-design-system-meta="sample">{}</script>
    <template data-design-system-templates="sample"><template data-template="divider">
      <div><div data-slot="title" data-face-keep></div><div data-slot-default></div></div>
    </template></template>
    <script src="../dist/decklight.js"></script><script>
    Decklight.init({transition:'none', narration:{character:{mode:'viseme',
      svg:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="lime"/></svg>'}}});
    </script></body></html>`);
  writeFileSync(join(vo, 'slide-02.visemes.json'), JSON.stringify({ duration: 1.5, cues: [{ t: 0, v: 'X' }] }));
  const pixel = (file, x, y, time = '0.8') => [...execFileSync('ffmpeg', ['-v', 'error', '-ss', time, '-i', file,
    '-frames:v', '1', '-vf', `crop=8:8:iw*${x}:ih*${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])];
  for (const kind of ['exact', 'live', 'filmed']) {
    if (kind === 'filmed') {
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=lime:s=320x180:d=1.5', join(vo, 'slide-02.mp4')]);
      writeFileSync(join(vo, 'manifest.json'), JSON.stringify({ slides: [null, { file: 'slide-02.m4a', face: true }] }));
    }
    const file = join(dir, 'divider-' + kind + '.mp4');
    render(file, '--slides', '2', '--render', kind === 'live' ? 'live' : 'exact', '--quality', 'draft');
    const title = pixel(file, .08, .08), narrator = pixel(file, .5, .5), body = pixel(file, .08, .88);
    assert.ok(title[0] > 200 && title[1] < 40, `${kind}: kept title is red (${title})`);
    if (kind !== 'live') assert.ok(pixel(file, .08, .08, '0.1')[0] < 40, `${kind}: title animates into view`);
    assert.ok(narrator[1] > 200 && narrator[0] < 40, `${kind}: narrator is green (${narrator})`);
    assert.ok(body[2] < 40 && (kind === 'filmed' ? body[1] > 200 : body[1] < 40),
      `${kind}: the blue sibling is hidden (${body})`);
  }
  console.log('video-e2e: OK — template title over drawn and filmed full-screen narrators');
  // A template supplies auto. The red diagram occupies the preferred corner,
  // so both video renderers must draw the 132px camera and its role-coloured
  // ring at the other corner. Sample just inside and outside the footprint.
  const dividerDeck = readFileSync(deck, 'utf8');
  writeFileSync(deck, dividerDeck.replace('data-face="full" ', '')
    .replace('data-template="divider">', 'data-template="divider" data-face="auto">')
    .replace('data-design-system-meta="sample">{}</script>', 'data-design-system-meta="sample">{"character":{"size":132,"margin":28,"cornerOrder":["br","bl"],"shape":"square","ringWidth":12,"ringColor":"var(--frame-ring)"}}</script>')
    .replace('--bg: black;', '--bg: black; --frame-ring: red;')
    .replace('<p class="body">Body</p>', '<svg style="position:absolute;right:28px;bottom:28px;width:132px;height:132px"><rect width="132" height="132" fill="blue"/></svg>'));
  for (const mode of ['exact', 'live']) {
    const file = join(dir, 'auto-' + mode + '.mp4');
    render(file, '--slides', '2', '--render', mode, '--quality', 'draft');
    const inside = pixel(file, 32/1280, 564/720), ring = pixel(file, 160/1280, 620/720), outside = pixel(file, 180/1280, 620/720);
    assert.ok(inside[1] > 200 && inside[0] < 40, `${mode}: square camera in bottom left (${inside})`);
    assert.ok(ring[0] > 200 && ring[1] < 40, `${mode}: ring at the 132px boundary (${ring})`);
    assert.ok(outside.every((v) => v < 50), `${mode}: beyond the medallion (${outside})`);
  }
  writeFileSync(deck, dividerDeck);
  // The same H.264 camera clip against a blue theme. The green screen
  // clears, the white presenter survives, and the animated red title stays above.
  const filmedDeck = readFileSync(deck, 'utf8').replace('--bg: black', '--bg: #1830df')
    .replace('narration:{character:', "narration:{files:'voiceover',character:");
  writeFileSync(deck, filmedDeck.replace('data-face="full"', 'data-face="full 0.75"'));
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=0xa0b05e:s=320x180:d=1.5',
    '-vf', 'drawbox=x=160:y=0:w=160:h=180:color=0x4e823c:t=fill,drawbox=x=120:y=60:w=80:h=60:color=white:t=fill', join(vo, 'slide-02.mp4')]);
  execFileSync(process.execPath, [join(root, 'cli', 'decklight.mjs'), 'narrate', deck, '--face-key', 'auto', '--dir', 'voiceover']);
  for (const mode of ['exact', 'live']) {
    const file = join(dir, 'keyed-' + mode + '.mp4');
    render(file, '--slides', '2', '--render', mode, '--quality', 'draft');
    const bg = pixel(file, .8, .1);
    assert.ok(bg[2] > 180 && bg[1] < 80, `${mode}: keyed screen shows the blue deck (${bg})`);
    for (const x of [.22, .78]) assert.ok(pixel(file, x, .6)[2] > 180, `${mode}: both screen shades clear`);
    assert.ok(pixel(file, .5, .48)[2] > 180 && pixel(file, .5, .48)[0] < 80, `${mode}: presenter is bottom anchored`);
    assert.ok(pixel(file, .5, .63).every((c) => c > 200), `${mode}: foreground stays opaque`);
    assert.ok(pixel(file, .08, .08)[0] > 200, `${mode}: kept title shows over the keyed clip`);
  }
  const pptx = join(dir, 'filmed.pptx');
  execFileSync(process.execPath, [join(root, 'cli', 'decklight.mjs'), 'pptx', deck, '-o', pptx]);
  const still = join(dir, 'filmed.png');
  writeFileSync(still, unzip(readFileSync(pptx)).get('ppt/media/slide2.png'));
  assert.ok(pixel(still, .50, .63, '0').every((c) => c > 200), 'PowerPoint holds a decoded presenter frame');
  assert.ok(pixel(still, .78, .60, '0')[2] > 180 && pixel(still, .78, .60, '0')[0] < 80, 'PowerPoint keys the screen');

  const manifest = join(vo, 'manifest.json');
  writeFileSync(deck, filmedDeck.replace('data-face="full"', 'data-face="bottom-right"'));
  writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), faceZoom: 2 }));
  for (const mode of ['exact', 'live']) {
    const file = join(dir, 'corner-' + mode + '.mp4');
    render(file, '--slides', '2', '--render', mode, '--quality', 'draft');
    assert.ok(pixel(file, .832, .833).every((c) => c > 200), `${mode}: the presenter grows at the track's corner zoom`);
    const outside = pixel(file, .965, .66);
    assert.ok(outside[2] > 180 && outside[0] < 80, `${mode}: the medallion keeps its diameter`);
  }
  // A wall at the left edge of the camera, green reflected onto the subject,
  // and slide content with no keep marker all exercise different layers.
  writeFileSync(deck, filmedDeck.replace('data-face="full"', 'data-face="overlay 0.75"')
    .replace('--bg: #1830df', '--bg: black').replace('background: blue', 'background: yellow'));
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=lime:s=320x180:d=1.5',
    '-vf', 'drawbox=x=0:y=0:w=64:h=180:color=red:t=fill,drawbox=x=100:y=60:w=120:h=60:color=0x647864:t=fill,drawbox=x=130:y=60:w=60:h=60:color=white:t=fill', join(vo, 'slide-02.mp4')]);
  const original = JSON.parse(readFileSync(manifest, 'utf8'));
  writeFileSync(manifest, JSON.stringify({ ...original, faceKey: 'green', faceCrop: { top: 0, right: 0, bottom: 0, left: 22 } }));
  for (const mode of ['exact', 'live', 'pptx']) {
    let frame = join(dir, 'over-slide-' + mode + '.mp4');
    if (mode === 'pptx') {
      execFileSync(process.execPath, [join(root, 'cli', 'decklight.mjs'), 'pptx', deck, '-o', pptx]);
      frame = still;
      writeFileSync(frame, unzip(readFileSync(pptx)).get('ppt/media/slide2.png'));
    } else render(frame, '--slides', '2', '--render', mode, '--quality', 'draft');
    const rgb = (x, y) => pixel(frame, x, y, mode === 'pptx' ? '0' : '0.8');
    assert.ok(rgb(.08, .88)[1] > 200, `${mode}: unmarked yellow slide body shows behind presenter`);
    assert.ok(rgb(.20, .55).every((c) => c < 35), `${mode}: crop removes the red wall at 0.75×`);
    assert.ok(rgb(.5, .63).every((c) => c > 200), `${mode}: white foreground stays in place`);
    const edge = rgb(.40, .63);
    assert.ok(edge[0] > 50 && Math.max(...edge) - Math.min(...edge) < 8, `${mode}: green spill cleared from grey edge (${edge})`);
  }
  // Two presenters at once (DIALOGUE): a filmed one, green then blue, and a
  // drawn one, yellow, in two recorded voices taking turns. Both stay in their
  // corners on both beats; the filmed one rests on the last frame it spoke.
  const pairDeck = join(dir, 'pair.html');
  writeFileSync(pairDeck, `<!doctype html><html><head><link rel="stylesheet" href="../dist/decklight.css"></head><body>
    <div class="decklight"><section><h2>Both</h2><p data-build>Two</p><aside class="notes"><p>I start.</p>[click]<p data-voice="batchy">I answer.</p></aside></section>
    <section data-together="off"><h2>One</h2><aside class="notes"><p data-voice="batchy">Alone.</p></aside></section></div>
    <script type="application/json" data-decklight-config>${JSON.stringify({ transition: 'none', narration: { together: true, voices: {
      presenter: { dir: 'voices/me', onScreen: 'camera', place: 'top-left' },
      batchy: { dir: 'voices/batchy', place: 'bottom-right 160px', onScreen: {
        svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="yellow"/></svg>' } } } } })}</script>
    <script src="../dist/decklight.js"></script></body></html>`);
  for (const [who, files] of [['me', ['slide-01-01']], ['batchy', ['slide-01-02', 'slide-02']]]) {
    const voice = join(dir, 'voices', who);
    mkdirSync(voice, { recursive: true });
    for (const f of files) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=1.5', '-ar', '24000', '-ac', '1', join(voice, f + '.wav')]);
    writeFileSync(join(voice, 'manifest.json'), JSON.stringify({ recorder: 'mic', slides: [
      { file: 'slide-01.wav', face: who === 'me', segments: [{ file: 'slide-01-01.wav' }, { file: 'slide-01-02.wav' }], beats: ['I start.', 'I answer.'] },
      { file: 'slide-02.wav', beats: ['Alone.'] }] }));
  }
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=lime:s=320x180:d=1:r=25', '-f', 'lavfi', '-i', 'color=blue:s=320x180:d=0.5:r=25',
    '-filter_complex', '[0][1]concat=n=2,format=yuv420p', join(dir, 'voices', 'me', 'slide-01-01.mp4')]);
  for (const mode of ['exact', 'live']) {
    const file = join(dir, 'pair-' + mode + '.mp4');
    execFileSync(process.execPath, [join(root, 'cli', 'decklight.mjs'), 'video', pairDeck, '-o', file, '--render', mode, '--quality', 'draft'], { cwd: root, stdio: 'pipe' });
    const filmed = (t) => pixel(file, 138 / 1280, 138 / 720, t), drawn = (t) => pixel(file, 1172 / 1280, 612 / 720, t);
    const yellow = (c) => c[0] > 180 && c[1] > 180 && c[2] < 80;
    assert.ok(filmed('0.5')[1] > 180 && filmed('0.5')[2] < 80, `${mode}: the filmed presenter speaks (${filmed('0.5')})`);
    assert.ok(yellow(drawn('0.5')), `${mode}: the drawn one is there, listening (${drawn('0.5')})`);
    assert.ok(yellow(drawn('2.4')), `${mode}: the drawn one speaks (${drawn('2.4')})`);
    assert.ok(filmed('2.4')[2] > 180 && filmed('2.4')[1] < 80, `${mode}: the filmed one rests on its last frame (${filmed('2.4')})`);
    const seconds = Number(execFileSync('ffprobe', ffprobeArgs(file), { encoding: 'utf8' }).trim());
    assert.ok(filmed(String(seconds - 0.6)).every((v) => v < 60), `${mode}: a slide that asks for one shows one`);
  }
  console.log('video-e2e: OK — a filmed and a drawn presenter both on screen while they take turns');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
