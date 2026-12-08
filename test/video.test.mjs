// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// tools/video.mjs — the timeline math and the ffmpeg/Chrome arg builders,
// without ffmpeg or a browser: what matters here is that every slide gets the
// right duration (narration + tail, or its hold), that silent slides still
// carry an audio stream, and that the narration dir resolves in the documented
// order. The end-to-end (real Chrome + ffmpeg) lives in test/video-e2e.mjs,
// runnable manually — deliberately not part of this suite or `npm run verify`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { rmTemp } from './helpers.mjs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  TAIL_SECONDS, LAST_STEP, SLIDE_PAUSE_DEFAULT, parseSize, parseSlideRange, extractHolds, extractPauses, planTimeline,
  segmentArgs, concatList, concatArgs, ffprobeArgs, resolveNarration, folderNarration, parseBuildSteps, voiceoverArgs,
  videoOut, videoProgress, voiceoverProgress, ENCODINGS, videoOptions, subtitleCues, toSrt, toVtt, subtitlesOut,
  pauseMarks, parseSilences, parseMotion, motionFrames, motionPlan, MOTION_WINDOW_S,
  extractFaces, exportFaceLayout, characterFrames, parseCharacterConfig, captureMotion, characterPlan, checkVideoTrack,
} from '../tools/video.mjs';
import { manifestHash, slideTexts } from '../tools/narration-manifest.mjs';
import { audioStamp } from '../tools/viseme-match.mjs';
import { SLIDE_PAUSE_S } from '../src/core/narration.js';

test('exact character capture loads the deck once per beat regardless of mouth changes', async () => {
  const navigations = [];
  const frames = [];
  const shapes = [];
  const page = {
    navigate: async (url) => navigations.push(url),
    evaluate: async (script) => {
      const match = /character\.capture\("([^"]+)"/.exec(script);
      if (match) shapes.push(match[1]);
    },
    screenshot: async () => Buffer.from('frame'),
  };
  const url = 'http://localhost/deck.html?capture';
  const poses = characterFrames(
    { audio: 'slide.wav', duration: 0.4, placement: { kind: 'corner', at: 'br' } },
    { cues: [{ t: 0, v: 'A' }, { t: 0.1, v: 'B' }, { t: 0.2, v: 'C' }, { t: 0.3, v: 'X' }] },
  );
  for (const step of [0, 1]) {
    await captureMotion(page, { url, slide: 1, to: step, count: 4, fps: 10, poses, frameAt: (i) => frames.push(i) });
  }
  assert.deepEqual(navigations.filter((nav) => nav !== 'about:blank'), [
    'http://localhost/deck.html?capture=&motion=#/1/0', 'http://localhost/deck.html?capture=&motion=#/1/1',
  ]);
  assert.deepEqual(shapes, ['A', 'B', 'C', 'X', 'A', 'B', 'C', 'X']);
  assert.deepEqual(frames, [0, 1, 2, 3, 0, 1, 2, 3]);
});

// --- planTimeline -------------------------------------------------------------

const manifest = [
  { file: 'slide-01.m4a', hash: 'aa' },
  null,                                  // slide 2: no notes → silent
  { file: 'slide-03.m4a', hash: 'cc' },
];
const durations = { 'slide-01.m4a': 3.2, 'slide-03.m4a': 7.05 };

test('a narrated slide holds for its REAL audio duration plus the tail', () => {
  const plan = planTimeline(manifest, durations, [5, 5, 5]);
  assert.deepEqual(plan[0], { slide: 1, step: LAST_STEP, audio: 'slide-01.m4a', duration: 3.2 + TAIL_SECONDS, pad: TAIL_SECONDS });
  assert.deepEqual(plan[2], { slide: 3, step: LAST_STEP, audio: 'slide-03.m4a', duration: 7.45, pad: TAIL_SECONDS });
});

test('a slide without narration holds --hold seconds, per-slide override included', () => {
  const plan = planTimeline(manifest, durations, [5, 8, 5]);   // slide 2: data-video-hold="8"
  assert.deepEqual(plan[1], { slide: 2, step: LAST_STEP, audio: null, duration: 8 });
});

test('a fully silent deck (no manifest) is all holds — and still one entry per slide', () => {
  const plan = planTimeline(null, {}, [5, 1.5, 5]);
  assert.deepEqual(plan.map((p) => p.audio), [null, null, null]);
  assert.deepEqual(plan.map((p) => p.duration), [5, 1.5, 5]);
});

test('a manifest entry whose audio has no measured duration falls back to the hold', () => {
  const plan = planTimeline(manifest, { 'slide-01.m4a': 3.2 }, [5, 5, 6]);
  assert.deepEqual(plan[2], { slide: 3, step: LAST_STEP, audio: null, duration: 6 });
});

test('data-narration-pause adds its beat to a narrated slide, and to the pad', () => {
  // The mp4 must breathe where the live deck does: src/core/narration.js holds
  // the same seconds after the slide's last sentence. It rides on the TAIL, and
  // it has to reach `pad` as well as `duration` — widening -t without padding
  // the audio would leave the concat demuxer's stream short.
  const plan = planTimeline(manifest, durations, [5, 5, 5], null, { pauses: [2, 0, 0] });
  assert.deepEqual(plan[0], {
    slide: 1, step: LAST_STEP, audio: 'slide-01.m4a', duration: 5.6, pad: TAIL_SECONDS + 2,
  });
  assert.equal(plan[2].duration, 7.45, 'a slide that asked for nothing is untouched');
  assert.equal(plan[2].pad, TAIL_SECONDS);
});

test('a pause on a SILENT slide changes nothing — --hold is that slide\'s knob', () => {
  // One knob per job: a slide with no narration has no narration to pause after.
  const plan = planTimeline(manifest, durations, [5, 8, 5], null, { pauses: [0, 3, 0] });
  assert.deepEqual(plan[1], { slide: 2, step: LAST_STEP, audio: null, duration: 8 });
});

test('a SILENT frame holds its step\'s ⟨PAUSE⟩ markers itself; a narrated one has them in its audio (#560)', () => {
  const html = `<div class="decklight">
<section><h1>A</h1><aside class="notes">Arrive. ⟨PAUSE⟩ ⟨CLICK⟩ First. ⟨CLICK⟩ ⟨PAUSE⟩ Second. ⟨PAUSE⟩</aside></section>
<section data-narration-beat-pause="0.25"><h1>B</h1><aside class="notes">One. ⟨CLICK⟩ Two. ⟨PAUSE⟩ ⟨CLICK⟩ Surplus. ⟨PAUSE⟩</aside></section>
<section><h1>C</h1></section>
</div>`;
  // slide 1: two builds, one marker per step (the last step's two fold together)
  // slide 2: no builds — every segment folds onto its one step, held at 2×0.25s
  const marks = pauseMarks(html, [2, 0, 0]);
  assert.deepEqual(marks, [[1, 0, 2], [1], [0]]);
  const plan = planTimeline(null, {}, [4, 4, 4], null, { steps: [2, 0, 0], buildHold: 2, marks });
  assert.deepEqual(plan.map((p) => p.duration), [3, 2, 6, 5, 4]);
  // with audio, the hold is in the ffprobed duration already — never counted twice
  const voiced = planTimeline([{ file: 'slide-01.m4a' }], { 'slide-01.m4a': 6 }, [4], null, { marks: [[3]] });
  assert.equal(voiced[0].duration, 6 + TAIL_SECONDS);
});

test('only the FINISHED frame of a segmented slide gets the pause, never a build', () => {
  // A build that paused would read as hesitation rather than as a beat — the
  // same reason the plain tail skips them.
  const segmented = [{ file: 'slide-01.m4a', segments: [{ file: 's-1-0.m4a' }, { file: 's-1-1.m4a' }] }];
  const durs = { 'slide-01.m4a': 4, 's-1-0.m4a': 1.5, 's-1-1.m4a': 2.5 };
  const plan = planTimeline(segmented, durs, [5], null, { steps: [1], pauses: [2] });
  assert.deepEqual(plan.map((p) => [p.step, p.duration, p.pad]), [
    [0, 1.5, 0],
    [LAST_STEP, 2.5 + TAIL_SECONDS + 2, TAIL_SECONDS + 2],
  ]);
});

test('--slides a-b keeps absolute slide numbers and manifest alignment', () => {
  const plan = planTimeline(manifest, durations, [5, 5, 5], { from: 2, to: 3 });
  assert.deepEqual(plan.map((p) => p.slide), [2, 3]);
  assert.equal(plan[1].audio, 'slide-03.m4a');
});

// --- flag parsing -------------------------------------------------------------

test('parseSlideRange: a-b, a single slide, and the honest failures', () => {
  assert.deepEqual(parseSlideRange('2-3', 5), { from: 2, to: 3 });
  assert.deepEqual(parseSlideRange('4', 5), { from: 4, to: 4 });
  assert.deepEqual(parseSlideRange(undefined, 5), { from: 1, to: 5 });
  assert.throws(() => parseSlideRange('0-2', 5), /outside this deck/);
  assert.throws(() => parseSlideRange('3-9', 5), /outside this deck/);
  assert.throws(() => parseSlideRange('3-2', 5), /outside this deck/);
  assert.throws(() => parseSlideRange('a-b', 5), /--slides/);
});

test('videoOut names whole decks, exact chapters and other ranges beside the deck', () => {
  const deck = join('course', 'My Talk.htm');
  const html = `<head><title>Caf&#233; &amp; Kafka</title></head><body><div class="decklight">
    <section><svg><title>Diagram</title></svg></section>
    <section data-module="3. Consumers"></section><section></section>
    <section data-module="Consumers"></section>
    <section data-module="003. Consumers"></section>
  </div></body>`;
  const out = (slides, format, source = html) => videoOut(deck, slides, format, source);
  assert.equal(out(), join('course', 'cafe-kafka.mp4'));
  assert.equal(out('1-5'), out());
  assert.equal(out('1'), join('course', 'cafe-kafka-slides-1.mp4'));
  assert.equal(out('2-3'), join('course', 'cafe-kafka-03-consumers.mp4'));
  assert.equal(out('2-3', 'mp4', html.replace('3. Consumers', '🎤')), join('course', 'cafe-kafka-01-module.mp4'));
  assert.equal(out('4-4', 'mov'), join('course', 'cafe-kafka-02-consumers.mov'));
  assert.equal(out('5'), join('course', 'cafe-kafka-slides-5.mp4'));
  assert.equal(out('03-04', 'webm'), join('course', 'cafe-kafka-slides-3-4.webm'));
  assert.equal(subtitlesOut(out('2-3', 'webm'), 'webm'), join('course', 'cafe-kafka-03-consumers.vtt'));
  for (const head of ['', '<title>🎤</title>', '<script>const text = "<title>example</title>";</script>']) {
    assert.equal(out(null, 'mov', html.replace(/<head>.*?<\/head>/, head)), join('course', 'My Talk.mov'));
  }
});

test('videoProgress: one tick per slide, counted against the slides in the render', () => {
  const ticks = [];
  const read = videoProgress((n, of) => ticks.push(`${n}/${of}`));
  read('  slide 05: before any plan line, nothing to count against');
  read('talk.html: 2 slides, 1 narrated, 4 frames (/d/voiceover)');
  read('  slide 05 · build 1: 5.0s (silence)');
  read('  slide 05: 5.0s (silence)');
  read('  slide 06: 3.1s slide-06.m4a');
  read('done → /d/talk-slides-5-6.mp4 (13.1s)');
  assert.deepEqual(ticks, ['1/2', '2/2'], 'a slide that builds is still one slide');
});

test('voiceoverProgress: a fully kept track emits no ticks', () => {
  const ticks = [];
  const read = voiceoverProgress((n, of) => ticks.push(`${n}/${of}`));
  read('talk.html: 2 slides, 2 with notes · 2 to voice');
  read('  voice work: 0 slides to synthesize');
  read('  slide 01: unchanged — kept');
  read('  slide 02: unchanged — kept (2 segments)');
  assert.deepEqual(ticks, []);
});

test('voiceoverProgress: only synthesized slides count in a partly kept track', () => {
  const ticks = [];
  const read = voiceoverProgress((n, of) => ticks.push(`${n}/${of}`));
  read('  slide 02: before the plan line, nothing to count against');
  read('talk.html: 5 slides, 4 with notes — voicing slides 2–4 only · 3 to voice');
  read('  voice work: 2 slides to synthesize');
  read('  slide 02: 24 chars → slide-02.m4a · cached');
  read('  slide 03: unchanged — kept');
  read('  slide 04: 31 chars → slide-04.m4a (2 [click] segments)');
  read('done → /d/voices/ryan');
  assert.deepEqual(ticks, ['1/2', '2/2']);
});

test('video track preflight reports only missing audio, old notes, and bad lip-sync in scope', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'decklight-video-track-'));
  t.after(() => rmTemp(dir));
  const html = '<script type="application/json" data-decklight-config>{"narration":{"character":{"mode":"viseme"}}}</script>'
    + ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((note, i) =>
      `<section${i === 5 ? ' data-face="hide"' : ''}><aside class="notes">${note}</aside></section>`).join('');
  const header = { engine: 'piper', model: 'voice', voice: 'voice' };
  const slides = slideTexts(html).map((notes, i) => ({
    file: `slide-0${i + 1}.wav`, hash: manifestHash(header, i === 2 ? 'Old notes' : notes),
  }));
  slides[1].segments = [{ file: 'slide-02-01.wav' }, { file: 'slide-02-02.wav' }];
  for (const n of [1, 3, 4, 5, 6]) writeFileSync(join(dir, `slide-0${n}.wav`), `take ${n}`);
  for (const n of [1, 3, 5]) {
    const audio = audioStamp(Buffer.from(n === 5 ? 'previous take' : `take ${n}`));
    writeFileSync(join(dir, `slide-0${n}.visemes.json`), JSON.stringify({ audio, cues: [] }));
  }
  const track = { ...header, dir, slides };
  const clean = { missing: [], stale: [], lipsync: [] };
  assert.deepEqual(await checkVideoTrack(html, track, { from: 1, to: 1 }), clean);
  assert.deepEqual(await checkVideoTrack(html, track, { from: 6, to: 6 }), clean);
  const scope = { from: 2, to: 5 };
  assert.deepEqual(await checkVideoTrack(html, track, scope), {
    missing: [2], stale: [3], lipsync: [
      { slide: 4, audio: 'slide-04.wav', why: 'it is missing' },
      { slide: 5, audio: 'slide-05.wav', why: 'it was made from another recording' },
    ],
  });
  writeFileSync(join(dir, 'slide-02.wav'), 'whole slide 2');
  assert.deepEqual(await checkVideoTrack(html, track, scope, { face: false }), {
    missing: [2], stale: [3], lipsync: [],
  }, 'a missing beat is reported even when the whole slide exists');
});

// --- formats, quality and subtitles ------------------------------------------

test('every format the export card offers is one this command encodes, at every quality', async () => {
  const { VIDEO_FORMATS, VIDEO_QUALITIES } = await import('../shared/video-options.mjs');
  assert.deepEqual(VIDEO_FORMATS.map((o) => o.value).sort(), Object.keys(ENCODINGS).sort());
  for (const format of Object.keys(ENCODINGS)) {
    for (const { value: quality } of VIDEO_QUALITIES) {
      const a = segmentArgs({ frame: 'f.png', audio: null, duration: 1, fps: 30, out: `o.${format}`, format, quality });
      assert.ok(a.includes('-crf'), `${format}/${quality} asks for a quality`);
    }
  }
});

test('segmentArgs: webm is VP9 and Opus at 48 kHz, with no mp4 flags', () => {
  const a = segmentArgs({ frame: 'f.png', audio: null, duration: 2, fps: 30, out: 'o.webm', format: 'webm', quality: 'high' });
  const arg = (flag) => a[a.indexOf(flag) + 1];
  assert.equal(arg('-c:v'), 'libvpx-vp9');
  assert.equal(arg('-b:v'), '0', 'constant quality, which is what makes -crf mean it');
  assert.equal(arg('-crf'), '24');
  assert.equal(arg('-c:a'), 'libopus');
  assert.equal(arg('-b:a'), '192k');
  assert.ok(a.includes('anullsrc=channel_layout=stereo:sample_rate=48000'), 'Opus takes 48 kHz only — the silence must match');
  assert.ok(!a.includes('-movflags'));
});

test('segmentArgs: quality moves the encoder, and standard mp4 is what it always was', () => {
  const pick = (quality) => {
    const a = segmentArgs({ frame: 'f.png', audio: null, duration: 1, fps: 30, out: 'o.mp4', quality });
    return [a[a.indexOf('-preset') + 1], a[a.indexOf('-crf') + 1], a[a.indexOf('-b:a') + 1]];
  };
  assert.deepEqual(pick('draft'), ['veryfast', '28', '96k']);
  assert.deepEqual(pick('standard'), ['medium', '23', '128k'], "x264's own defaults and the old 128k");
  assert.deepEqual(pick('high'), ['slow', '18', '192k']);
});

test('concatArgs: an embedded subtitle track is mapped in, as the container encodes subtitles', () => {
  assert.deepEqual(concatArgs('l.txt', 'o.mp4'),
    ['-y', '-f', 'concat', '-safe', '0', '-i', 'l.txt', '-c', 'copy', '-movflags', '+faststart', 'o.mp4'], 'no subtitles: unchanged');
  const mp4 = concatArgs('l.txt', 'o.mp4', { subtitles: 's.srt' });
  const i = mp4.indexOf('s.srt');
  assert.deepEqual(mp4.slice(i - 1, i + 5), ['-i', 's.srt', '-map', '0', '-map', '1']);
  assert.equal(mp4[mp4.indexOf('-c:s') + 1], 'mov_text');
  const webm = concatArgs('l.txt', 'o.webm', { format: 'webm', subtitles: 's.vtt' });
  assert.equal(webm[webm.indexOf('-c:s') + 1], 'webvtt');
  assert.ok(!webm.includes('-movflags'));
});

test('videoOptions: the format follows -o, and a name and a flag that disagree are refused', () => {
  assert.deepEqual(videoOptions({}), { format: 'mp4', quality: 'standard', subtitles: 'none' });
  assert.equal(videoOptions({ out: 'talk.webm' }).format, 'webm');
  assert.equal(videoOptions({ out: '/d/my.talk.MOV' }).format, 'mov');
  assert.equal(videoOptions({ out: 'talk.webm', format: 'webm' }).format, 'webm');
  assert.throws(() => videoOptions({ out: 'talk.mp4', format: 'webm' }), /talk\.mp4 is not a \.webm/);
  assert.throws(() => videoOptions({ out: 'talk.avi' }), /\.avi is not a format this writes/);
  assert.throws(() => videoOptions({ format: 'gif' }), /--format must be mp4, mov, webm/);
  assert.throws(() => videoOptions({ quality: 'ultra' }), /--quality must be draft, standard, high/);
  assert.throws(() => videoOptions({ subtitles: 'burn' }), /--subtitles must be none, embed, file/);
  assert.equal(subtitlesOut('/d/talk-slides-5-9.webm', 'webm'), '/d/talk-slides-5-9.vtt');
  assert.equal(subtitlesOut('/d/talk.mov', 'mov'), '/d/talk.srt');
});

test('subtitleCues: sentences share their beat by length, from where the speech starts', () => {
  const plan = [
    { slide: 1, step: 999, audio: null, duration: 5 },
    { slide: 2, step: 0, audio: 'slide-02-01.m4a', duration: 3, pad: 0 },
    { slide: 2, step: 999, audio: 'slide-02-02.m4a', duration: 2.4, pad: 0.4 },
  ];
  const said = { 'slide-02-01.m4a': 'One two. Three four five six.', 'slide-02-02.m4a': 'Done.' };
  const cues = subtitleCues(plan, (p) => said[p.audio]);
  assert.deepEqual(cues.map((c) => c.text), ['One two.', 'Three four five six.', 'Done.']);
  assert.equal(cues[0].start, 5, 'after the silent slide');
  assert.equal(cues[0].end, 5.857, 'eight of the beat\'s 28 characters');
  assert.equal(cues[1].end, 8, 'a beat\'s last sentence ends with its audio');
  assert.equal(cues[2].start, 8);
  assert.equal(cues[2].end, 10, 'the breath after the slide carries no caption');
});

test('subtitleCues: a ⟨PAUSE⟩ in the script is uncaptioned silence, and the words share what is left (#560)', () => {
  const plan = [{ slide: 1, step: 999, audio: 'slide-01.m4a', duration: 5.4, pad: 0.4 }];
  // 3s of speech in a 5s clip: 1s held before the first words, 1s between the two sentences
  const cues = subtitleCues(plan, () => '⟨PAUSE⟩ Look at this. ⟨PAUSE⟩ Now more.', () => 1);
  assert.deepEqual(cues.map((c) => c.text), ['Look at this.', 'Now more.']);
  assert.equal(cues[0].start, 1, 'the leading hold carries no caption');
  assert.equal(cues[0].end, 2.773, 'thirteen of the 22 spoken characters, of 3s');
  assert.equal(cues[1].start, 3.773, 'the hold between them is a gap, not a caption');
  assert.equal(cues[1].end, 5);
  assert.ok(!toVtt(cues).includes('⟨') && !toSrt(cues).includes('⟨'), 'the marker is never subtitled');
  // a script without markers times exactly as it did
  assert.deepEqual(subtitleCues(plan, () => 'Look at this. Now more.', () => 1).map((c) => c.start), [0, 2.955]);
});

test('subtitleCues: a long sentence becomes cues of two short lines, never a wall', () => {
  const long = 'This sentence is deliberately long enough that no player could show it on one line, or even two of them.';
  const cues = subtitleCues([{ slide: 1, step: 999, audio: 'a.m4a', duration: 4, pad: 0 }], () => long);
  assert.ok(cues.length >= 2, `split into ${cues.length} cues`);
  for (const c of cues) {
    const lines = c.text.split('\n');
    assert.ok(lines.length <= 2 && lines.every((l) => l.length <= 50), JSON.stringify(c.text));
  }
  assert.equal(cues.at(-1).end, 4);
  assert.deepEqual(subtitleCues([{ slide: 1, step: 999, audio: null, duration: 4 }], () => 'unheard'), [], 'silence says nothing');
});

test('subtitleCues: beats start where the segments really landed, so the clock does not drift (#1312)', () => {
  const plan = [
    { slide: 1, step: 0, audio: 'a.m4a', duration: 2, pad: 0 },
    { slide: 1, step: 999, audio: 'b.m4a', duration: 2, pad: 0 },
  ];
  const cues = subtitleCues(plan, (p) => (p.audio === 'a.m4a' ? 'One.' : 'Two.'), () => 0, { starts: [0, 2.04] });
  assert.equal(cues[1].start, 2.04, 'the second beat starts at its measured offset, not the summed plan');
});

const ONE_CLIP = [{ slide: 1, step: 999, audio: 'a.m4a', duration: 10, pad: 0 }];
const cuesWith = (text, silences, hold = 0) => subtitleCues(ONE_CLIP, () => text, () => hold, { silencesOf: () => silences });

test('subtitleCues: a sentence starts where the clip\'s pause ends, not where its length predicts (#1312)', () => {
  const cues = cuesWith('Aaaa aaaa. Bbbb bbbb. Cccc cccc.', [
    { start: 0, end: 0.8 }, { start: 3.6, end: 4 }, { start: 7, end: 7.5 }, { start: 9.8, end: 10 }]);
  assert.deepEqual(cues.map((c) => c.start), [0.8, 4, 7.5], 'the first waits out the clip\'s lead-in');
  assert.deepEqual(cues.map((c) => c.end), [4, 7.5, 10]);
});

test('subtitleCues: a comma\'s short pause is not taken for the sentence\'s (#1312)', () => {
  // by length the second sentence starts after 4.3s of voice, right on the comma
  const cues = cuesWith('Aaaa aaaa aaaa. Bbbb, bbbb bbbb.', [{ start: 4.3, end: 4.52 }, { start: 4.9, end: 5.8 }]);
  assert.deepEqual(cues.map((c) => c.start), [0, 5.8]);
});

test('subtitleCues: cues stay in order when a sentence has no pause of its own (#1312)', () => {
  const cues = cuesWith('Aaaa aaaa. Bbbb bbbb. Cccc cccc. Dddd dddd.', [{ start: 5.5, end: 6 }]);
  assert.ok(cues.some((c) => c.start === 6));
  cues.forEach((c, i) => assert.ok(c.end > c.start && (!i || c.start >= cues[i - 1].end), JSON.stringify(cues)));
});

test('subtitleCues: a ⟨PAUSE⟩ is the clip\'s real silence, or the script\'s when none is heard (#1312)', () => {
  const text = 'Look at this. ⟨PAUSE⟩ Now see more.';
  const heard = cuesWith(text, [{ start: 4, end: 5.5 }], 1);
  assert.deepEqual(heard.map((c) => [c.start, c.end]), [[0, 4], [5.5, 10]]);
  assert.deepEqual(cuesWith(text, [{ start: 0, end: 0.2 }], 1), cuesWith(text, [], 1));
});

test('parseSilences reads ffmpeg silencedetect output', () => {
  const log = '[silencedetect @ 0x1] silence_start: 0\n[silencedetect @ 0x1] silence_end: 0.15 | silence_duration: 0.15\n[silencedetect @ 0x1] silence_start: 3.2\n[silencedetect @ 0x1] silence_end: 3.9 | silence_duration: 0.7\n';
  assert.deepEqual(parseSilences(log), [{ start: 0, end: 0.15 }, { start: 3.2, end: 3.9 }]);
});

test('toSrt and toVtt: the two files, and text that would break them made safe', () => {
  const cues = [{ start: 0, end: 1.5, text: 'Hi.' }, { start: 61.25, end: 3725.004, text: 'a --> b <i> & c' }];
  const srt = toSrt(cues);
  assert.equal(srt, '1\n00:00:00,000 --> 00:00:01,500\nHi.\n\n2\n00:01:01,250 --> 01:02:05,004\na → b ‹i> & c\n');
  const vtt = toVtt(cues);
  assert.equal(vtt, 'WEBVTT\n\n00:00:00.000 --> 00:00:01.500\nHi.\n\n00:01:01.250 --> 01:02:05.004\na → b &lt;i> &amp; c\n');
});

test('--voiceover voices only the --slides range it renders', () => {
  const [script, ...rest] = voiceoverArgs('/d/talk.html', { slides: '5-9' });
  assert.match(script, /voiceover\.mjs$/);
  assert.deepEqual(rest, ['/d/talk.html', '--slides', '5-9']);
  assert.deepEqual(voiceoverArgs('/d/talk.html').slice(1), ['/d/talk.html'], 'no range, the whole deck');
  const withDir = voiceoverArgs('/d/talk.html', { narration: 'voices', slides: '3' }).slice(1);
  assert.deepEqual(withDir.slice(1, 2), ['-o']);
  assert.deepEqual(withDir.slice(-2), ['--slides', '3']);
});

test('parseSize accepts WxH and refuses odd dimensions (yuv420p would)', () => {
  assert.deepEqual(parseSize('1280x720'), { w: 1280, h: 720 });
  assert.throws(() => parseSize('1281x720'), /even/);
  assert.throws(() => parseSize('720p'), /WxH/);
});

test('extractHolds reads data-video-hold off each section, default elsewhere', () => {
  const html = `<div class="decklight">
    <section><h2>one</h2></section>
    <section data-video-hold="8" data-layout="top"><h2>two</h2></section>
    <section data-transition="fade"><p data-video-hold="9">an attr on CONTENT is not a slide hold</p></section>
  </div>`;
  assert.deepEqual(extractHolds(html, 5), [5, 8, 5]);
});

test('extractPauses reads data-narration-pause off each section, the built-in hold elsewhere', () => {
  const html = `<div class="decklight">
    <section><h2>one</h2></section>
    <section data-narration-pause="2" data-layout="top"><h2>two</h2></section>
    <section data-narration="hold"><p data-narration-pause="9">an attr on CONTENT is not a slide beat</p></section>
  </div>`;
  // a slide that says nothing breathes the runtime's default before it
  // turns — the mp4 must hold exactly where the live deck holds
  assert.deepEqual(extractPauses(html), [SLIDE_PAUSE_DEFAULT, 2, SLIDE_PAUSE_DEFAULT]);
  assert.equal(SLIDE_PAUSE_DEFAULT, SLIDE_PAUSE_S,
    'video.mjs and the runtime disagree about the built-in slide pause — src/ does not ship, so the constant is duplicated and this is its leash');
});

test('animated character frames follow viseme changes without changing total timing', () => {
  const p = { slide: 2, step: 999, audio: 'slide-02.m4a', duration: 2.4, pad: 0.4 };
  const frames = characterFrames(p, { cues: [{ t: 0, v: 'A' }, { t: .25, v: 'B' }, { t: .6, v: 'B' }, { t: 1, v: 'X' }] });
  assert.deepEqual(frames.map((x) => [x.character, x.audioOffset, x.duration, x.pad]), [
    ['A', 0, .25, 0], ['B', .25, .75, 0], ['X', 1, 1.4, .4],
  ]);
  assert.equal(frames.reduce((n, x) => n + x.duration, 0), p.duration);
  const args = segmentArgs({ frame: 'f.png', audio: 'a.m4a', audioOffset: .25, duration: .75, pad: 0, fps: 30, out: 'o.mp4' });
  assert.deepEqual(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 2), ['-ss', '0.250']);
});

test('character capture follows data-face hide and reads the browser probe config', () => {
  const faces = extractFaces(`<section data-face="hide 3:full 9 4:corner"></section><section data-face='top-left'></section>`);
  const layout = (slide, audio) => exportFaceLayout({ slide, audio }, faces);
  assert.equal(layout(1, 'slide-01-02.wav').kind, 'hide');
  assert.deepEqual(layout(1, 'slide-01-03.wav'), { kind: 'full', zoom: 4 });
  assert.deepEqual(layout(1, 'slide-01-04.wav'), { kind: 'corner', zoom: 1 });
  assert.deepEqual(layout(2, 'slide-02.wav'), { kind: 'corner', zoom: 1, at: 'tl' });
  assert.deepEqual(parseCharacterConfig('<pre>DECKLIGHT-CHARACTER {"mode":"viseme","position":"br"}</pre>'), { mode: 'viseme', position: 'br' });
});

test('--character overrides the deck for one render: the export card sends who is on screen', () => {
  // unasked, the deck's own config decides, and nothing is forced on the page
  assert.deepEqual(characterPlan(undefined, 'viseme'), { on: true, force: false });
  assert.deepEqual(characterPlan(undefined, undefined), { on: false, force: false });
  // asked for by name on a deck that does not turn it on: drawn, and the page is told
  assert.deepEqual(characterPlan('viseme', undefined), { on: true, force: true });
  assert.deepEqual(characterPlan('viseme', 'video'), { on: true, force: true });
  // nobody on screen in the deck's panel: left out, whatever the config says
  assert.deepEqual(characterPlan('off', 'viseme'), { on: false, force: false });
  // --no-face leaves it out either way
  assert.deepEqual(characterPlan('viseme', 'viseme', true), { on: false, force: false });
  assert.throws(() => characterPlan('cartoon', 'viseme'), /--character must be viseme or off/);
});

// --- ffmpeg arg builders --------------------------------------------------------

test('a narrated segment loops the still under the audio, padded by the tail', () => {
  const a = segmentArgs({ frame: 'f.png', audio: 'slide-01.m4a', duration: 3.6, fps: 30, out: 'seg.mp4' });
  const arg = (flag) => a[a.indexOf(flag) + 1];
  assert.equal(arg('-framerate'), '30');
  assert.equal(a.filter((x) => x === '-i').length, 2, 'two inputs: the still and the audio');
  assert.equal(a[a.lastIndexOf('-i') + 1], 'slide-01.m4a');
  assert.equal(arg('-af'), `apad=pad_dur=${TAIL_SECONDS}`);
  assert.equal(arg('-tune'), 'stillimage');
  assert.equal(arg('-pix_fmt'), 'yuv420p');
  assert.equal(arg('-t'), '3.600');
  assert.equal(a[a.length - 1], 'seg.mp4');
});

test('a segment pads the audio by however long the slide asked to breathe', () => {
  const a = segmentArgs({ frame: 'f.png', audio: 'x.m4a', duration: 5.6, fps: 30, out: 'o.mp4', pad: 2.4 });
  assert.equal(a[a.indexOf('-af') + 1], 'apad=pad_dur=2.4');
  const dflt = segmentArgs({ frame: 'f.png', audio: 'x.m4a', duration: 1, fps: 30, out: 'o.mp4' });
  assert.equal(dflt[dflt.indexOf('-af') + 1], `apad=pad_dur=${TAIL_SECONDS}`, 'unasked, it is the plain tail');
});

test('a silent segment still carries an audio stream — anullsrc, same codec params', () => {
  const a = segmentArgs({ frame: 'f.png', audio: null, duration: 5, fps: 30, out: 'seg.mp4' });
  assert.ok(a.includes('anullsrc=channel_layout=stereo:sample_rate=44100'),
    'concat with -c copy needs every segment to have audio');
  assert.ok(!a.includes('-af'), 'nothing to pad — the hold IS the silence');
  assert.equal(a[a.indexOf('-t') + 1], '5.000');
  // identical audio encode params to the narrated case, or -c copy concat breaks
  for (const flag of ['-c:a', '-ar', '-ac']) {
    const narrated = segmentArgs({ frame: 'f.png', audio: 'x.m4a', duration: 1, fps: 30, out: 'o.mp4' });
    assert.equal(a[a.indexOf(flag) + 1], narrated[narrated.indexOf(flag) + 1]);
  }
});

test('concat is the demuxer with -c copy, list quoting included', () => {
  assert.equal(concatList(['/tmp/a.mp4', "/tmp/it's.mp4"]),
    "file '/tmp/a.mp4'\nfile '/tmp/it'\\''s.mp4'\n");
  const a = concatArgs('list.txt', 'out.mp4');
  assert.deepEqual(a.slice(a.indexOf('-f'), a.indexOf('-f') + 2), ['-f', 'concat']);
  assert.ok(a.includes('copy'));
  assert.equal(a[a.length - 1], 'out.mp4');
});

test('ffprobe asks for the format duration, one bare number', () => {
  const a = ffprobeArgs('x.m4a');
  assert.ok(a.includes('format=duration'));
  assert.equal(a[a.length - 1], 'x.m4a');
});

// --- narration resolution -------------------------------------------------------

test('narration resolves --narration → deck voiceover/ → silent, in that order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'video-test-'));
  try {
    const deck = join(dir, 'deck.html');
    writeFileSync(deck, '<section></section>');

    // nothing anywhere → silent
    assert.equal(resolveNarration(deck, undefined), null);

    // the deck's own voiceover/ artifact is picked up automatically
    const vo = join(dir, 'voiceover');
    mkdirSync(vo);
    writeFileSync(join(vo, 'manifest.json'),
      JSON.stringify({ engine: 'piper', slides: [{ file: 'slide-01.m4a', hash: 'x' }] }));
    assert.equal(resolveNarration(deck, undefined).dir, vo);

    // an explicit --narration dir wins over it
    const other = join(dir, 'take2');
    mkdirSync(other);
    writeFileSync(join(other, 'manifest.json'), JSON.stringify({ slides: [null] }));
    assert.equal(resolveNarration(deck, other).dir, other);

    // …and an explicit dir WITHOUT a manifest is an error, not a silent fallback
    const empty = join(dir, 'empty');
    mkdirSync(empty);
    assert.throws(() => resolveNarration(deck, empty), /no manifest\.json and no slide-NN audio/);

    // a manifest that is not a voiceover manifest is named, not half-read
    writeFileSync(join(other, 'manifest.json'), JSON.stringify({ files: [] }));
    assert.throws(() => resolveNarration(deck, other), /not a voiceover manifest/);
  } finally {
    rmTemp(dir);
  }
});

// --- the help convention ------------------------------------------------------

test('--help is an answer, not a failure — like every other command', () => {
  // `video` was the one command in the roster that answered `--help` on stderr
  // with exit 1, because one branch served two situations and took its stream
  // and its exit code from whether a deck was named rather than from which
  // situation it was in. Asking for help is not a failure; naming no deck is.
  // (Found by the `npm run soak` help sweep across all 26 commands.)
  const CLI = fileURLToPath(new URL('../cli/decklight.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [CLI, 'video', ...args], { encoding: 'utf8' });

  for (const flag of ['--help', '-h']) {
    const r = run(flag);
    assert.equal(r.status, 0, `video ${flag} exited ${r.status}`);
    assert.match(r.stdout, /decklight video/, `video ${flag} wrote nothing to stdout`);
  }
  // No deck is still a refusal, and still on stderr.
  const bare = run();
  assert.equal(bare.status, 1);
  assert.equal(bare.stdout, '');
  assert.match(bare.stderr, /decklight video/);
});

// --- builds get frames of their own (silent slides only) ----------------------

test('a silent slide with builds becomes one frame per step, each holding --hold', () => {
  // Every frame gets the slide's hold, so a build lands at the pace the rest of
  // the deck moves at. Splitting the hold across the frames instead was tried
  // and reads far too fast — the more a slide has to say, the less time each
  // beat of it got.
  const plan = planTimeline(null, {}, [2, 2], null, { steps: [0, 3] });
  assert.deepEqual(plan.map((p) => [p.slide, p.step, p.duration]), [
    [1, LAST_STEP, 2],
    [2, 0, 2], [2, 1, 2], [2, 2, 2], [2, LAST_STEP, 2],
  ]);
});

test('--build-hold paces the build-up frames alone; the finished slide keeps its hold', () => {
  const plan = planTimeline(null, {}, [2, 2], null, { steps: [0, 3], buildHold: 0.5 });
  assert.deepEqual(plan.map((p) => p.duration), [2, 0.5, 0.5, 0.5, 2]);
});

test("a per-slide data-video-hold paces that slide's builds too", () => {
  // extractHolds already gives each slide its own hold; builds inherit it, so
  // `data-video-hold="8"` slows a slide's build-up as well as its final state.
  const plan = planTimeline(null, {}, [1, 8], null, { steps: [0, 2] });
  assert.deepEqual(plan.map((p) => p.duration), [1, 8, 8, 8]);
});

test('the final frame of a slide is always LAST_STEP, never a counted step', () => {
  // A miscount can shorten a build-up; it must never leave the slide unfinished,
  // so the last frame is the same oversized step this command always used.
  const plan = planTimeline(null, {}, [3], null, { steps: [2] });
  assert.equal(plan.at(-1).step, LAST_STEP);
});

test('a narrated slide stays one fully-built still, builds or not', () => {
  // Splitting narration across builds needs ⟨CLICK⟩ markers mapped to real
  // timestamps; until that exists, guessing would put words under the wrong
  // build.
  const plan = planTimeline(manifest, durations, [5, 5, 5], null, { steps: [4, 4, 4] });
  assert.equal(plan.filter((p) => p.slide === 1).length, 1);
  assert.equal(plan[0].step, LAST_STEP);
  assert.equal(plan.filter((p) => p.slide === 2).length, 5, 'the silent slide still steps');
});

test('no step counts at all ⇒ exactly the old plan, one still per slide', () => {
  const plan = planTimeline(null, {}, [5, 5, 5]);
  assert.deepEqual(plan.map((p) => p.step), [LAST_STEP, LAST_STEP, LAST_STEP]);
});

test('the build-step probe is read strictly, or not at all', () => {
  assert.deepEqual(parseBuildSteps('x DECKLIGHT-BUILD-STEPS [0,3,1] y', 3), [0, 3, 1]);
  assert.equal(parseBuildSteps('nothing here', 3), null, 'a deck that did not report');
  assert.equal(parseBuildSteps('DECKLIGHT-BUILD-STEPS [0,3]', 3), null, 'a count for the wrong slide count');
  assert.equal(parseBuildSteps('DECKLIGHT-BUILD-STEPS ["err","boom"]', 2), null, 'the probe reporting a failure');
  assert.equal(parseBuildSteps('DECKLIGHT-BUILD-STEPS [1,-2]', 2), null, 'a negative count');
});

// ── slides that move are filmed moving (#914) ──────────────────────────────

test('parseMotion: one kind per slide from the probe, and null for anything else', () => {
  const dom = 'DECKLIGHT-BUILD-STEPS [0,2,0]\nDECKLIGHT-MOTION [0,1,2]';
  assert.deepEqual(parseMotion(dom, 3), [0, 1, 2]);
  assert.equal(parseMotion('DECKLIGHT-BUILD-STEPS [0]', 1), null, 'a deck from before the probe asked');
  assert.equal(parseMotion('DECKLIGHT-MOTION []', 2), null, 'the probe failing part-way reports nothing');
  assert.equal(parseMotion('DECKLIGHT-MOTION [0,3]', 2), null, 'a kind it does not know');
});

test('motionFrames: an animating slide moves its whole hold, a build only its first window', () => {
  assert.equal(motionFrames(0, { duration: 5, fps: 30, entered: true }), 0, 'a still stays a still');
  assert.equal(motionFrames(2, { duration: 2.5, fps: 30, entered: false }), 75);
  assert.equal(motionFrames(1, { duration: 5, fps: 30, entered: false }), 0, 'the bare slide has no build to play');
  assert.equal(motionFrames(1, { duration: 5, fps: 30, entered: true }), MOTION_WINDOW_S * 30);
  assert.equal(motionFrames(1, { duration: 0.5, fps: 30, entered: true }), 15, 'never longer than the frame itself');
});

test('exact counts start on their own step, continue across short beats and hold their final frame', () => {
  const kinds = parseMotion('DECKLIGHT-MOTION [{"kind":0,"figures":[0,2]},0]', 2);
  const plan = [
    { slide: 1, step: 0, duration: 0.4 },
    { slide: 1, step: 1, duration: 0.4 },
    { slide: 1, step: LAST_STEP, duration: 5 },
    { slide: 2, step: LAST_STEP, duration: 5 },
  ];
  const motion = motionPlan(plan, kinds, 10);
  assert.deepEqual(motion.map(m => m.figureAges), [[0, null], [400, null], [800, 0], undefined]);
  assert.deepEqual(motion.map(m => m.count), [4, 4, 15, 0]);
  const [whole] = motionPlan([{ slide: 1, step: LAST_STEP, duration: 3 }], kinds, 2);
  assert.deepEqual(whole.figureAges, [0, null], 'a built figure needs an actual build in the timeline');
  assert.equal(whole.count, 4, 'at 2 fps, hold the frame sampled at 1.5 s');
});

test('motionPlan: a build plays from the step before it, and a loop keeps the slide\'s clock', () => {
  const plan = [
    { slide: 1, step: LAST_STEP, duration: 3 },
    { slide: 2, step: 0, duration: 2 },
    { slide: 2, step: 1, duration: 1.5 },
    { slide: 2, step: LAST_STEP, duration: 4 },
    { slide: 3, step: 0, duration: 2 },
    { slide: 3, step: LAST_STEP, duration: 2 },
  ];
  const m = motionPlan(plan, [0, 2, 1], 10);
  assert.deepEqual(m.map((x) => x.count), [0, 20, 15, 40, 0, 10]);
  assert.deepEqual(m.map((x) => x.from), [null, null, 0, 1, null, 0]);
  assert.deepEqual(m.map((x) => x.offset), [0, 0, 2, 3.5, 0, 2], 'seconds the slide has been on screen');
  assert.deepEqual(motionPlan(plan, null, 10).map((x) => x.count), [0, 0, 0, 0, 0, 0], 'no answer ⇒ every frame a still');
});

test('segmentArgs: a moving segment reads its frames and holds the last one, and is not tuned for stills', () => {
  const still = segmentArgs({ frame: 'f.png', audio: null, duration: 3, fps: 30, out: 'o.mp4' });
  assert.ok(still.includes('stillimage') && still.includes('-loop'));
  const moving = segmentArgs({ frames: { pattern: 'd/%05d.png', count: 30 }, audio: null, duration: 3, fps: 30, out: 'o.mp4' });
  assert.ok(!moving.includes('stillimage') && !moving.includes('-loop'));
  assert.equal(moving[moving.indexOf('-i') + 1], 'd/%05d.png');
  assert.equal(moving[moving.indexOf('-vf') + 1], 'tpad=stop_mode=clone:stop_duration=2.000', 'the 2s the sequence does not cover');
  assert.ok(moving.indexOf('-vf') > moving.lastIndexOf('-i'), 'a filter is an output option, after every input');
  assert.equal(moving[moving.indexOf('-t') + 1], '3.000', 'exactly as long as the still would have been');
  const whole = segmentArgs({ frames: { pattern: 'd/%05d.png', count: 90 }, audio: null, duration: 3, fps: 30, out: 'o.mp4' });
  assert.ok(!whole.includes('-vf'), 'a sequence that covers the hold needs no padding');
});

// ── narrated slides build too, when their notes say where (#310) ───────────

const segManifest = [{
  file: 'slide-01.m4a',
  segments: [{ file: 's1.m4a' }, { file: 's2.m4a' }, { file: 's3.m4a' }],
}];
const segDurations = { 'slide-01.m4a': 9, 's1.m4a': 2, 's2.m4a': 3, 's3.m4a': 4 };

test('segment k narrates build step k, each holding its own real audio', () => {
  // Not invented here: src/core/narration.js already does this in live
  // playback, "exactly like a presenter reading the notes and clicking between
  // segments". This is the recorded render mirroring a rule that ships.
  const plan = planTimeline(segManifest, segDurations, [5], null, { steps: [2] });
  assert.deepEqual(plan.map((p) => [p.step, p.audio, p.duration]), [
    [0, 's1.m4a', 2],
    [1, 's2.m4a', 3],
    [LAST_STEP, 's3.m4a', 4 + TAIL_SECONDS],
  ]);
});

test('only the finished slide gets the breath', () => {
  // A build that paused for the tail would read as hesitation rather than as a
  // beat; the pause belongs at the end of the slide, where it always was.
  const plan = planTimeline(segManifest, segDurations, [5], null, { steps: [2] });
  assert.deepEqual(plan.slice(0, -1).map((p) => p.duration), [2, 3], 'no tail mid-slide');
});

test('a marker count that does not match the builds is refused, by name', () => {
  // A wrong sync baked into an mp4 is worse than no sync.
  const warns = [];
  const plan = planTimeline(segManifest, segDurations, [5], null,
    { steps: [3], onWarn: (w) => warns.push(w) });
  assert.equal(plan.length, 1, 'one still, the whole slide');
  assert.equal(plan[0].audio, 'slide-01.m4a');
  assert.match(warns[0], /slide 1: 3 narration segments but 4 frames/);
  assert.match(warns[0], /narrating the whole slide over one still/);
});

test('a segment whose audio was never measured falls back rather than guessing', () => {
  const plan = planTimeline(segManifest, { 'slide-01.m4a': 9, 's1.m4a': 2 }, [5], null, { steps: [2] });
  assert.equal(plan.length, 1);
  assert.equal(plan[0].audio, 'slide-01.m4a');
});

test('a slide with segments but no builds is still one still', () => {
  // Markers in the notes of a slide that never builds are the speaker's own
  // pacing, not cues — there is nothing to sync them to.
  const plan = planTimeline(segManifest, segDurations, [5], null, { steps: [0] });
  assert.equal(plan.length, 1);
  assert.equal(plan[0].step, LAST_STEP);
});

test('a manifest from before all this renders exactly as it did', () => {
  // The field is additive: an entry with no `segments` is the old shape, and
  // the old shape is one fully-built still for the length of its audio.
  const old = [{ file: 'slide-01.m4a', hash: 'x' }];
  const plan = planTimeline(old, { 'slide-01.m4a': 9 }, [5], null, { steps: [4] });
  assert.deepEqual(plan.map((p) => [p.step, p.audio]), [[LAST_STEP, 'slide-01.m4a']]);
});

test('resolveNarration carries the manifest header, which the freshness check hashes under (#536)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'decklight-video-hdr-'));
  const deck = join(dir, 'deck.html');
  writeFileSync(deck, '<div class="decklight"><section><aside class="notes">a</aside></section></div>');
  const vo = join(dir, 'voiceover');
  mkdirSync(vo);
  writeFileSync(join(vo, 'manifest.json'), JSON.stringify({ engine: 'gemini', model: 'gemini-2.5-pro-tts', voice: 'Kore', style: 'warm', slides: [null] }));
  const n = resolveNarration(deck);
  assert.equal(n.dir, vo);
  assert.deepEqual([n.engine, n.model, n.voice, n.style], ['gemini', 'gemini-2.5-pro-tts', 'Kore', 'warm']);
  rmSync(dir, { recursive: true, force: true });
});

test('a folder recorded by hand renders off the disk: its files are the manifest it never wrote', async () => {
  const { staleSlides } = await import('../tools/narration-manifest.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'video-hand-'));
  try {
    const deck = join(dir, 'deck.html');
    writeFileSync(deck, '<section></section>');
    const me = join(dir, 'voices', 'me');
    mkdirSync(me, { recursive: true });
    // slide 1 in two beats (and a stray m4a twin the wav wins over), no slide 2, slide 3 whole
    for (const f of ['slide-01.wav', 'slide-01.m4a', 'slide-01-02.wav', 'slide-01-01.wav', 'slide-03.wav', 'notes.txt']) {
      writeFileSync(join(me, f), 'audio');
    }
    const n = resolveNarration(deck, me);
    assert.equal(n.dir, me);
    assert.deepEqual(n.slides, [
      { file: 'slide-01.wav', segments: [{ file: 'slide-01-01.wav' }, { file: 'slide-01-02.wav' }] },
      null,
      { file: 'slide-03.wav' },
    ]);
    assert.equal(n.engine, undefined, 'nobody voiced it: nothing to re-voice it with');
    // no hashes: counted as recorded by hand, never called stale
    assert.deepEqual(staleSlides(n, ['a', 'b', 'c']), { stale: [], hashless: 2 });
    // beats with no whole-slide file are nothing a render can play
    const beats = join(dir, 'beats');
    mkdirSync(beats);
    writeFileSync(join(beats, 'slide-01-01.wav'), 'audio');
    assert.equal(folderNarration(beats), null);
    assert.equal(folderNarration(join(dir, 'missing')), null);
  } finally {
    rmTemp(dir);
  }
});
