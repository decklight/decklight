// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// ⇧R end to end: a real browser, a real audio graph, a real server, real files.
//
// WHY THIS HARNESS IS SHAPED DIFFERENTLY FROM THE OTHERS. Every other render
// harness here dumps the DOM under `--virtual-time-budget`, which fast-forwards
// Chrome's clock so a one-second animation costs a millisecond. That is exactly
// what recording cannot survive: an AudioContext runs on the REAL clock, so
// under virtual time the page's timers race to the end while nothing has been
// captured — and an open MediaStream keeps the virtual clock from draining at
// all, so `--dump-dom` sits there until the wall clock kills it. (Measured, not
// assumed: a 120s hang, every time.)
//
// So this one runs Chrome on the real clock with no dump, and the PAGE reports
// back over HTTP when it is finished — the same shape the feature itself has, a
// deck talking to the server that owns its file.
//
// AND WHY THE MICROPHONE IS AN OSCILLATOR. `--use-fake-device-for-media-stream`
// is the obvious answer and it does not work: on macOS the capture subsystem is
// gated by the OS, headless has nobody to grant it, and getUserMedia never
// settles — not a rejection, a hang. So the page hands `getUserMedia` a stream
// from `createMediaStreamDestination()` with an oscillator on it. That is a
// REAL MediaStream carrying REAL audio: `createMediaStreamSource`, the
// ScriptProcessor, `floatToPcm16`, `stitchWav`, `/deck/edit/narration/record` and the files on
// disk are all the shipping code path, and the only thing substituted is the
// one thing a headless machine has no honest version of — a person and a
// microphone. The refusal path gets its own run, where getUserMedia rejects.

import { spawn, execFileSync } from 'node:child_process';
import http from 'node:http';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, copyFileSync, rmSync, existsSync, statSync, symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromeBin, chromeArgs } from '../tools/chrome.mjs';
import { manifestHash, slideTexts } from '../tools/narration-manifest.mjs';
import { sessionFetch } from './helpers.mjs';
import { listenLoadablePort } from '../cli/port-conflict.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const EDIT = path.join(root, 'cli', 'edit.mjs');

/** How long one run may take before it is called stuck. */
const WALL_MS = Number(process.env.RECORD_WALL_MS ?? 90_000);
/** How long the page holds each beat, in real milliseconds of real audio. */
const BEAT_MS = 250;

// Two slides that speak and one that does not, which is where every interesting
// case lives:
//   1 — three ⟨CLICK⟩ beats over two builds: three segment files AND a
//       whole-slide file, and the deck must step its builds as they are read
//   2 — notes with no ⟨CLICK⟩: one take, one file, no segments
//   3 — no notes: nothing was ever said, and nothing must be written
const DECK = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Record harness</title>
<link rel="stylesheet" href="decklight.css"></head><body>
<div class="decklight">
  <section><h1>One</h1><ul data-build><li>First</li><li>Second</li></ul>
    <aside class="notes">Beat one. ⟨CLICK⟩ Beat two. ⟨CLICK⟩ Beat three.</aside></section>
  <section><h2>Two</h2><aside class="notes">Slide two, all in one breath.</aside></section>
  <section><h2>Three</h2></section>
</div>
<script>
  // ── the microphone ──────────────────────────────────────────────────────
  // Installed BEFORE the runtime, because the runtime reads
  // navigator.mediaDevices to decide whether recording is possible at all.
  const params = new URLSearchParams(location.search);
  const mode = params.get('mic') ?? 'tone';
  if (mode === 'blocked') {
    // exactly what a browser throws when the user (or a policy) says no
    navigator.mediaDevices.getUserMedia = () => Promise.reject(
      Object.assign(new DOMException('Permission denied', 'NotAllowedError')));
  } else if (mode !== 'real') {
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      // ── the camera (?cam): a canvas, for the reason the microphone is an
      // oscillator. A REAL MediaStream of REAL frames, so MediaRecorder, the
      // upload and ffmpeg on the server are all the shipping path. ?cam=blocked
      // refuses it, the way a browser does when the camera is not allowed.
      if (constraints?.video) {
        if (params.get('cam') === 'blocked') throw new DOMException('Permission denied', 'NotAllowedError');
        const c = document.createElement('canvas');
        c.width = 320; c.height = 240;
        const g = c.getContext('2d');
        let n = 0;
        window.__camTimer = setInterval(() => {
          n++;
          g.fillStyle = '#a0b05e';
          g.fillRect(0, 0, 320, 240);
          g.fillStyle = '#4e823c';
          g.fillRect(160, 0, 160, 240);
          g.fillStyle = '#fff';
          g.fillRect(140 + (n % 40), 100, 40, 40);
        }, 40);
        window.__camAsked = constraints.video;
        return c.captureStream(25);
      }
      window.__gum = constraints;   // what the recorder asked the microphone for
      const ctx = new AudioContext();
      if (ctx.state === 'suspended') await ctx.resume();
      // DOES THE AUDIO GRAPH ACTUALLY RUN HERE? ctx.state says "running" on a
      // machine with no output device driving the render quantum, and then
      // renders nothing: currentTime crawls, no ScriptProcessor callback ever
      // fires, and every WAV comes out as a 44-byte header. That is a fact
      // about the host, not about the recorder, so it is measured and reported
      // rather than left to look like a failure.
      // (No backticks in here: this lives inside the deck's template literal.)
      const t0 = ctx.currentTime;
      await new Promise((ok) => setTimeout(ok, 250));
      window.__audioRan = ctx.currentTime - t0 > 0.05;
      const dest = ctx.createMediaStreamDestination();
      // A tone, not noise: "did it capture audio" then has a deterministic
      // answer instead of one that depends on what the room sounds like.
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = 440;
      const gain = ctx.createGain();
      gain.gain.value = 0.4;
      osc.connect(gain); gain.connect(dest);
      osc.start();
      window.__micCtx = ctx;   // kept alive: a collected context stops the tone
      return dest.stream;
    };
  }
  // a camera in the device list, before it is allowed, as a browser lists one
  if (params.has('cam')) {
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: 'audioinput', deviceId: 'mic', label: '', groupId: 'a' },
      { kind: 'videoinput', deviceId: 'cam', label: '', groupId: 'b' },
    ];
  } else if (params.has('nocam')) {
    // …and none, whatever this machine has plugged in
    navigator.mediaDevices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'mic', label: '', groupId: 'a' }];
  }
  try {
    localStorage.setItem('decklight-onboarded', '1');
    localStorage.setItem('decklight-onboarded-tour', '1');   // nor the editing tour: it takes the first key
    // ?storedtakes: what an older recorder left behind after a "per beat"
    // click, which must no longer outlive the visit
    if (params.has('storedtakes')) localStorage.setItem('decklight-mic', JSON.stringify({ takes: params.get('storedtakes') }));
  } catch (e) { /* private mode */ }
</script>
<script src="decklight.js"></script>
<script>
  // ?cfg: a deck that names a narration folder of its own, as one voiced by an
  // engine does. Your voice must not land in it.
  // ?dialogue: a deck in two voices (SPEC DIALOGUE), where slide 1's second
  // beat is Batchy's, an AI voice: recording records the presenter's part
  if (params.has('dialogue')) {
    document.querySelector('.decklight > section aside.notes').innerHTML = params.has('onlyturns')
      // &onlyturns: slide 1 is one beat, in turns: no whole beat of yours on it
      ? '<p>Ask this.</p><p data-voice="batchy">The answer.</p><p data-voice="presenter">Close it.</p><p data-voice="batchy">Bye.</p>'
      : params.has('turns')
      // &turns: beat two is a turn each, the presenter's, Batchy's, the presenter's
      ? '<p>Beat one. [click]</p><p>Ask this.</p><p data-voice="batchy">The answer.</p><p data-voice="presenter">Close it. [click]</p><p>Beat three.</p>'
      : '<p>Beat one. [click]</p><p data-voice="batchy">Beat two. [click]</p><p data-voice="presenter">Beat three.</p>';
  }
  const deck = Decklight.init(params.has('dialogue')
    ? { narration: { voices: { presenter: { dir: 'voices/presenter' }, batchy: { name: 'Batchy', engine: 'say', voice: 'Samantha' } } } }
    : params.has('cfg') ? { narration: { files: params.get('cfg') || 'voiceover', ext: 'wav', segments: true } } : {});
  const RESULTS = params.get('results');
  const r = { mode, beats: [], steps: [] };
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const card = () => document.querySelector('.decklight-mic .narr-card');
  const reading = () => document.querySelector('.decklight-mic .rec-read')?.textContent ?? null;
  const done = () => /your recording is saved|recording stopped/.test(card()?.textContent ?? '');
  // the indicator: 'countdown' during the 3-2-1, 'rec' once the take runs.
  // A new element per beat, which is how a re-render (a retake, a ←) is seen.
  const status = () => document.querySelector('.decklight-mic .rec-status');
  const phase = () => status()?.dataset.phase ?? null;
  // ?keys=R,L,…: what to answer each beat the deck puts up (R → or the
  // phone's next, L ←, B ⌫, S ⇧⌫, X E: edit the words to ?words=); past the end of the list, R
  const KEYS = (params.get('keys') || '').split(',').filter(Boolean);
  const press = (key, opts = {}) => document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }));
  // ?via=phone: every beat is ended by the phone remote instead (#848), the
  // same POST its next and retake buttons make, relayed back over the deck's
  // own stream. On this machine it is the deck's session that opens the
  // relay (SPEC PRESENTING_EDITING): the relay is not what is under test.
  const VIA = params.get('via') ?? 'keys';
  const tap = (key) => fetch('/deck/remote/key', {
    method: 'POST', body: JSON.stringify({ key }),
    headers: { 'content-type': 'application/json', 'x-decklight-token': document.querySelector('meta[name="decklight-token"]')?.content ?? '' } });
  async function until(fn, ms = 15000) {
    const stop = Date.now() + ms;
    for (;;) {
      const v = fn();
      if (v) return v;
      if (Date.now() > stop) return null;
      await wait(30);
    }
  }
  (async () => {
    try {
      if (params.has('reviewtake')) {
        deck.goto(2, 0);
        press('v');
        const find = (label) => [...document.querySelectorAll('.decklight-narr-workspace button, .decklight-mic button')].find((b) => b.textContent === label);
        // Record at the foot of the panel, then Start: no setup card in between
        (await until(() => document.querySelector('.nw-record-button'))).click();
        (await until(() => find('Start recording'))).click();
        const read = async (ms) => {
          await until(() => phase() === 'rec');
          await wait(ms);
          press('ArrowRight');
          return until(() => find('Keep take'));
        };
        const before = async () => new Uint8Array(await (await fetch('takes/slide-02.wav', { cache: 'no-store' })).arrayBuffer());
        const original = await before();
        await read(400);
        // heard before it is kept, beside the slide and not over it
        r.review = !!document.querySelector('.nw-review [data-play=take]') && document.querySelector('.decklight-mic').classList.contains('rec-inplace');
        find('Record again').click();
        const keep = await read(1400);
        const still = await before();
        r.untouched = original.length === still.length && original.every((v, i) => v === still[i]);
        keep.click();
        r.returned = !!(await until(() => !document.querySelector('.decklight-mic') && document.querySelector('.nw-beat .nw-chip.ok'))) && deck.state.slide === 2
          && !/Nobody/.test(document.querySelector('.decklight-narr-workspace nav [data-view="Voice"]').textContent);
        throw 'introonly';
      }
      // ?retake=N: a deck with voices, whose rows offer each line's own redo
      // (#1391): press the Nth Retake of slide 1 and keep the take
      if (params.has('retake')) {
        await wait(1500);
        press('v');
        // The panel draws once before the saved manifests arrive, then shows
        // which lines have a take and which of those have film.
        const rows = await until(() => document.querySelector('.nw-beats button[aria-label^="Retake"]')
          && [...document.querySelectorAll('.nw-beat-voice')].some((el) => el.textContent.includes('AI voice'))
          && document.querySelectorAll('.nw-beats .nw-beat'));
        r.lineStatus = [...document.querySelectorAll('.nw-beat-voice')].map((el) => el.textContent).join(' / ');
        const redo = () => [...document.querySelectorAll('.nw-beats button')].filter((b) => /^(Retake|Record|Regenerate)/.test(b.textContent));
        r.rowButtons = [...(rows ?? [])].map((li) => [...li.querySelectorAll('button')].map((b) => b.textContent).filter((x) => /^(Retake|Record|Regenerate)/.test(x)));
        redo().filter((b) => /^(Retake|Record)/.test(b.textContent))[Number(params.get('retake'))].click();
        await until(() => phase() === 'rec');
        r.partLine = reading();
        await wait(400);
        press('ArrowRight');
        (await until(() => [...document.querySelectorAll('.decklight-mic button')].find((b) => b.textContent === 'Keep take')))?.click();
        r.returned = !!(await until(() => !document.querySelector('.decklight-mic') && document.querySelector('.nw-beats')));
        throw 'introonly';
      }
      // ?vpanel: no recording — open V and read what it says about the track
      if (params.has('vpanel')) {
        await wait(1500);   // the probe, then the track list the panel asks for
        press('v');
        // #919 and its redesign: no banner — the voice's row says it on its
        // own line, beside the named button that fixes it
        (await until(() => document.querySelector('.decklight-narr-workspace nav [data-view="Voice"]')))?.click();
        const warn = await until(() => document.querySelector('.decklight-narr small.nw-drift'), 6000);
        r.vWarn = warn?.textContent ?? null;
        r.vFix = warn?.closest('.nw-choice').querySelector('button:not([role=radio]):not(.nw-listen)')?.textContent ?? null;
        r.vRows = [...document.querySelectorAll('.decklight-narr .narr-row')].map((n) => n.textContent).join(' | ');
        r.vBanner = !!document.querySelector('.decklight-narr .narr-warn');
        // the card of the voice that says something, else the first one's
        [...(warn?.closest('.nw-choice') ?? document).querySelectorAll('button')].find((b) => b.textContent === 'Manage…')?.click();
        await wait(50);
        r.vCard = document.querySelector('.decklight-narr .narr-card')?.textContent ?? null;
        // a clip worth a listen plays from the slide it is on (#1005)
        const listen = [...document.querySelectorAll('.decklight-narr .narr-row')].find((n) => /^Listen to slide/.test(n.textContent));
        if (listen) {
          const play = HTMLMediaElement.prototype.play;
          let src = null;
          HTMLMediaElement.prototype.play = function () { src ??= this.currentSrc || this.src; return play.call(this); };
          listen.click();
          await until(() => src, 4000);
          HTMLMediaElement.prototype.play = play;
          r.vHeard = 'slide ' + deck.state.slide + ', ' + String(src).split('/').pop().split('?')[0];
        }
        throw 'introonly';
      }
      // ?record opened it — no keystroke, which is the command's whole promise
      r.autoOpened = !!(await until(() => card()));
      // the beat count is read off the notes before a single sample is captured
      r.introLine = card()?.querySelector('.rec-line')?.textContent ?? '';
      // ?offstep (#929): slide 2's notes carry a [click] it has no build for.
      // The card says so before a take, Fix the notes goes to that slide's
      // notes and comes back when they close, and Record anyway lets it start
      if (params.has('offstep')) {
        const off = await until(() => card()?.querySelector('.rec-offstep'), 5000);
        r.offListed = off?.textContent.replace(/\\s+/g, ' ').trim() ?? null;
        r.offBlocked = !card()?.querySelector('.rec-start');
        card()?.querySelector('[data-off-fix="2"]')?.click();
        const notes = await until(() => document.querySelector('.decklight-notes textarea.edit-notes'), 5000);
        r.fixOpenedNotes = !!notes && deck.state.slide === 2 && !card();
        notes?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        r.fixCameBack = !!(await until(() => card()?.querySelector('.rec-offstep'), 5000));
        card()?.querySelector('[data-off-anyway="2"]')?.click();
        r.offStarts = !!(await until(() => card()?.querySelector('.rec-start'), 2000));
      }
      // the choices sit under HOW, behind one line: open it, as a person
      // changing them would (the card keeps it open through its re-renders)
      (await until(() => card()?.querySelector('.rec-how'), 5000))?.click();
      // ?pick: choose noise suppression off and 48 kHz on the card, by click,
      // once the deferred render has settled (it re-renders with the folder)
      if (params.has('pick')) {
        await until(() => card()?.querySelector('.rec-folder'), 5000);
        card().querySelector('[data-noise="off"]').click();
        card().querySelector('[data-rate="48000"]').click();
        card().querySelector('[data-count="1"]').click();   // the count-in, by click
      }
      r.countSays = card()?.querySelector('.rec-count-says')?.textContent ?? null;
      // ?from=N: step the start point N beats on with → before Enter
      for (let k = 0; k < Number(params.get('from') ?? 0); k++) { press('ArrowRight'); await wait(50); }
      // ?to=N: pull the end of the take N beats in with ⇧← before Enter
      for (let k = 0; k < Number(params.get('to') ?? 0); k++) { press('ArrowLeft', { shiftKey: true }); await wait(50); }
      // ?pickbeat=K: click beat K (0-based) of the start slide, ⇧ with ?pickshift
      if (params.has('pickbeat')) {
        card()?.querySelector('[data-beat="' + params.get('pickbeat') + '"]')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: params.has('pickshift') }));
        await wait(50);
      }
      r.fromLine = card()?.querySelector('.rec-from')?.textContent.replace(/\\s+/g, ' ').trim() ?? null;
      // the beats this take reads, lit among the start slide's
      r.beatsLine = [...(card()?.querySelectorAll('.rec-beats .rec-beat.on') ?? [])]
        .map((b) => b.textContent.replace(/\\s+/g, ' ').trim()).join(' ') || null;
      r.beatsListed = card()?.querySelectorAll('.rec-beats .rec-beat').length ?? 0;
      r.howSum = card()?.querySelector('.rec-how-sum')?.textContent ?? null;
      r.folder = (await until(() => card()?.querySelector('.rec-dir'), 5000))?.value ?? null;
      r.partLine = card()?.querySelector('.rec-part')?.textContent ?? null;
      r.estimate = card()?.querySelector('.rec-estimate')?.textContent ?? null;
      r.clash = !!card()?.querySelector('.rec-warn');
      r.warnText = [...(card()?.querySelectorAll('.rec-warn') ?? [])].map((w) => w.textContent).join(' | ');
      r.canStart = !!card()?.querySelector('.narr-row');
      // ?cam: the Camera row, on (?camera turned it on for this visit) with its preview
      if (params.has('cam')) {
        r.camRow = !!(await until(() => card()?.querySelector('.rec-cam-row'), 5000));
        r.camOn = card()?.querySelector('.rec-cam-row [data-face="on"]')?.classList.contains('on') ?? null;
        r.camPreview = !!(await until(() => card()?.querySelector('.rec-cam-slot video'), 3000));
        if (r.camPreview) {
          await until(() => card()?.querySelector('.rec-cam-slot video')?.videoWidth, 3000);
          const screen = card().querySelector('.rec-screen');
          screen.value = 'auto'; screen.dispatchEvent(new Event('change'));
          const size = card().querySelector('.rec-face-zoom');
          size.value = '1.5'; size.dispatchEvent(new Event('input'));
          r.keyedPreview = !!card().querySelector('.rec-cam-slot video.face-keyed');
        }
        r.camSays = card()?.querySelector('.rec-cam-says')?.textContent ?? null;
      } else {
        await wait(300);
        r.camRow = !!card()?.querySelector('.rec-cam-row');
      }
      if (params.has('introonly')) throw 'introonly';
      r.introOpts = [...(card()?.querySelectorAll('.rec-opts .rec-seg button.on') ?? [])].map((b) => b.textContent);
      r.introWhy = card()?.querySelector('.rec-rate-says')?.textContent ?? '';
      // with --remote on, the card carries the QR (the speaker view is not open)
      r.introQr = !!(await until(() => card()?.querySelector('.rec-phone img'), 5000));
      press('Enter');
      if (mode === 'blocked') {
        // a refusal must SAY so and change nothing — no take, no file, and the
        // card still offering to try again
        await wait(1200);
        r.card = card()?.textContent ?? '';
        r.stillOnTheCard = !!card();
        r.recordedNothing = reading() === null;
      } else {
        // Read every beat the deck puts up, holding each one long enough that
        // there is real audio in it, and answer it the way a presenter does.
        r.counted = [];
        for (let i = 0; i < 16; i++) {
          const text = await until(() => reading());
          if (text === null) break;
          // another voice's line (?dialogue): heard, greyed, and not recorded
          if (phase() === 'partner') {
            (r.partners ??= []).push({ text, greyed: !!document.querySelector('.decklight-mic .rec-read.rec-partner'), at: deck.state.slide + '.' + deck.state.step });
            const el = status();
            await until(() => status() !== el || done(), 8000);
            i--;
            continue;
          }
          r.beats.push(text);
          // the build the beat is filmed at — the claim that → both ends a file
          // AND reveals the next build has to be visible from outside
          r.steps.push(deck.state.slide + '.' + deck.state.step);
          // the header's out-of-step note, on a slide recorded anyway (#929)
          (r.whereOff ??= []).push(document.querySelector('.decklight-mic .rec-where-off')?.textContent.trim() ?? null);
          // every take is counted in, from the count-in asked for, and nothing
          // is captured while it counts: the first number seen, or null for none
          r.counted.push(phase() === 'countdown' ? ((status()?.textContent ?? '').match(/\\d/)?.[0] ?? '?') : null);
          if (i === 1) {
            // the card around beat two: beat one ticked off above it with the
            // moment → cut it, the take's clock running, the bar on slide 1 of 2
            r.pastSeen = [...document.querySelectorAll('.decklight-mic .rec-past')].map((e) => e.textContent.replace(/\\s+/g, ' ').trim());
            r.cutLine = document.querySelector('.decklight-mic .rec-cut')?.textContent.replace(/\\s+/g, ' ').trim() ?? null;
            r.progress = [...document.querySelectorAll('.decklight-mic .rec-progress span')].map((e) => e.className).join(',');
            r.clock = document.querySelector('.decklight-mic .rec-clock')?.textContent ?? null;
            // you, as the camera films you, beside the words
            const thumbnail = card().querySelector('.rec-cam-mini video');
            r.camMini = !!thumbnail;
            const script = card().querySelector('.rec-script');
            const read = card().querySelector('.rec-read');
            const cardRect = card().getBoundingClientRect();
            r.eyeLine = cardRect.top < 8 && cardRect.width <= 562
              && script.getBoundingClientRect().bottom <= card().querySelector('.rec-strip').getBoundingClientRect().top + 1
              && getComputedStyle(read).textAlign === 'center'
              && parseFloat(getComputedStyle(script).maxHeight) <= innerHeight / 3 + 1
              && [...card().querySelectorAll('.rec-past')].every((e) => getComputedStyle(e).display === 'none')
              && !thumbnail?.classList.contains('face-keyed');
          }
          if (i === 0 && params.has('early')) {
            // → during the 3-2-1 waits for the take, it does not skip the beat
            press('ArrowRight');
            await wait(200);
            r.earlyIgnored = phase() === 'countdown' && reading() === text;
          }
          if (!(await until(() => phase() === 'rec', 6000))) { r.noTake = text; break; }
          await wait(${BEAT_MS});
          if (VIA === 'phone' && i === 0) {
            // retake from the phone: the same beat comes back, at the same
            // build, counted in again
            const el = status();
            await tap('retake');
            await until(() => status() !== el, 5000);
            r.retook = reading() === text && (deck.state.slide + '.' + deck.state.step) === r.steps[0]
              && phase() === 'countdown';
            if (!(await until(() => phase() === 'rec', 6000))) { r.noTake = text; break; }
            await wait(${BEAT_MS});
          }
          if ((KEYS[i] ?? 'R') === 'X') {
            // E, the words typed into the box, Enter: the beat comes back
            // with them, to be read again
            press('e');
            const box = await until(() => document.querySelector('.decklight-mic .rec-edit'), 5000);
            r.editBox = box?.value ?? null;
            if (!box) break;
            box.value = params.get('words');
            box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
            if (!(await until(() => reading(), 8000))) break;
            continue;
          }
          const el = status();
          if ((KEYS[i + 1] ?? 'R') === 'E' && params.has('escnext')) {
            // stop on the NEXT beat's count-in, once this one is saved
            if (VIA === 'phone') await tap('next'); else press('ArrowRight');
            await until(() => status() !== el, 15000);
            await wait(300);
            press('Escape');
            r.escaped = true;
            break;
          }
          if ((KEYS[i] ?? 'R') === 'L') press('ArrowLeft');
          // B: the whole slide again (⇧⌫); S: the beat being read (⌫); D: ⌫ ⌫, one beat back
          else if ((KEYS[i] ?? 'R') === 'B') press('Backspace', { shiftKey: true });
          else if ((KEYS[i] ?? 'R') === 'S') press('Backspace');
          else if ((KEYS[i] ?? 'R') === 'D') { press('Backspace'); await wait(150); press('Backspace'); }
          else if (VIA === 'phone') await tap('next');
          else press('ArrowRight');
          const moved = await until(() => status() !== el || done(), 15000);
          if (!moved || done()) break;
        }
        if (!r.escaped) await until(() => done());
        r.card = card()?.textContent ?? '';
        r.finished = done();
        // the review: one row per slide recorded, with its length and a play button
        r.doneRows = [...(card()?.querySelectorAll('.rec-take:not(.rec-take-beat)') ?? [])].map((e) => e.textContent.replace(/\\s+/g, ' ').trim());
        r.donePlays = card()?.querySelectorAll('.rec-take:not(.rec-take-beat) .rec-play').length ?? 0;
        r.faceLine = card()?.querySelector('.rec-done-face')?.textContent ?? null;
        r.faceRows = card()?.querySelectorAll('.rec-take-face').length ?? 0;
        if (params.has('playtake')) {
          card()?.querySelector('.rec-take .rec-play')?.click();
          const preview = await until(() => card()?.querySelector('.rec-review :is(audio, video)'), 15000);
          r.replay = preview?.tagName ?? null;
          r.replayAdvanced = !!(preview && await until(() => preview.currentTime > 0.05, 8000));
          r.replayKeyed = card()?.querySelector('.rec-review input')?.checked === true
            && card()?.querySelector('.rec-review input').closest('label').hidden === false;
          card()?.querySelector('[data-close-preview]')?.click();
        }
        r.doneWarn = [...(card()?.querySelectorAll('.rec-warn') ?? [])].map((w) => w.textContent).join(' | ');
        try { r.charMode = JSON.parse(localStorage.getItem('decklight-character:' + location.pathname) || 'null')?.mode ?? null; } catch (e) { r.charMode = null; }
        // …and a slide's beats folded under it, opened, each heard and redone alone
        card()?.querySelector('[data-beats="1"]')?.click();
        r.doneBeatRows = [...(card()?.querySelectorAll('.rec-take-beat:not([hidden])') ?? [])]
          .map((e) => e.textContent.replace(/\\s+/g, ' ').trim());
        r.doneBeatPlays = card()?.querySelectorAll('.rec-take-beat .rec-play').length ?? 0;
        if (r.faceRows && !params.has('dialogue')) {
          press('Escape');
          if (!document.querySelector('.decklight-editbar')) press('e');
          deck.goto(3, 0);
          deck.narration.openPicker('tracks');
          const row = (label) => [...document.querySelectorAll('.decklight-narr .narr-row')].find((e) => e.textContent.startsWith(label));
          (await until(() => row('My face…'), 4000))?.click();
          const preview = document.querySelector('.decklight-character-preview');
          const video = await until(() => preview?.querySelector('video'), 3000);
          r.loopsFilm = !!video && !!(await until(() => video.readyState >= 2 && !video.paused, 3000))
            && video.muted && video.loop && video.currentSrc.endsWith('/filmed/slide-01.mp4')
            && getComputedStyle(preview).opacity === '1' && video.classList.contains('face-keyed');
          row('Green screen')?.click();
          row('Size in the corner')?.querySelector('[aria-label="more size in the corner"]')?.click();
          r.previewDraft = !!video && !video.classList.contains('face-keyed') && preview.style.getPropertyValue('--face-zoom') === '1.75';
          row('Full screen')?.click();
          r.previewDraft &&= preview.classList.contains('face-full') && preview.querySelector('video') === video;
          press('Escape');
          r.previewStopped = !video?.isConnected && !preview?.querySelector('video');
        }
        // ?redobeat=K: that beat's redo reopens the plan card on it alone
        if (params.has('redobeat')) {
          card()?.querySelector('[data-redo="1"][data-redo-beat="' + params.get('redobeat') + '"]')?.click();
          await until(() => card()?.querySelector('.rec-from'), 5000);
          r.redoFromLine = card()?.querySelector('.rec-from')?.textContent.replace(/\\s+/g, ' ').trim() ?? null;
          r.redoBeatsLine = [...(card()?.querySelectorAll('.rec-beats .rec-beat.on') ?? [])]
            .map((b) => b.textContent.replace(/\\s+/g, ' ').trim()).join(' ') || null;
        }
      }
      r.audioRan = window.__audioRan !== false;
      r.gum = window.__gum?.audio ?? null;
    } catch (e) { if (e !== 'introonly') r.exception = String(e && (e.stack || e.message || e)); }
    // The page is the only thing that knows it is finished; nothing is dumped,
    // so this is how the harness finds out.
    try {
      await fetch(RESULTS, { method: 'POST', body: JSON.stringify(r) });
    } catch (e) { /* the harness already gave up */ }
  })();
</script></body></html>
`;

let bad = 0;
let skipped = 0;
function check(label, ok, detail) {
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label.padEnd(9)} ${detail}`);
}
/**
 * A check this machine cannot answer.
 *
 * Reported as its own state — never silently passed, never failed. The one
 * check here that needs the host to have a working audio output device is the
 * one that reads the captured bytes, and a machine without one is not a
 * regression in the recorder. Counted in the summary so a run that skipped it
 * cannot read as a run that made the check.
 */
function skip(label, why) {
  skipped++;
  console.log(`skip ${label.padEnd(9)} ${why}`);
}
function fail(msg) {
  console.error(`FAIL record-render — ${msg}`);
  console.error('record-render: FAILED');
  process.exit(1);
}

const tmp = mkdtempSync(path.join(tmpdir(), 'dl-recrender-'));
const kill = new Set();
process.on('exit', () => {
  for (const c of kill) { try { c.kill('SIGKILL'); } catch { /* gone */ } }
  try { rmSync(tmp, { recursive: true, force: true }); } catch { /* windows holds handles */ }
});

// ── the deck, the runtime beside it, and the real edit server ────────────
if (!existsSync(path.join(root, 'dist', 'decklight.js'))) fail('dist/decklight.js is missing — run npm run build');
writeFileSync(path.join(tmp, 'deck.html'), DECK);
for (const f of ['decklight.js', 'decklight.css']) copyFileSync(path.join(root, 'dist', f), path.join(tmp, f));

// ffmpeg beside the deck, the one binary the narrowed PATH lets through: the
// server makes the filmed face into clips with it. Without one, the face
// checks are skipped, said as such, never passed.
const windows = process.platform === 'win32';
const which = (bin) => {
  try { return execFileSync(windows ? 'where.exe' : 'which', [bin], { encoding: 'utf8' }).trim().split(/\r?\n/)[0]; }
  catch { return null; }
};
const FFMPEG = which('ffmpeg');
const FFPROBE = FFMPEG ? which('ffprobe') : null;
if (FFMPEG && !windows) symlinkSync(FFMPEG, path.join(tmp, 'ffmpeg'));

// --remote: the QR on the recorder's card is only offered when the remote is
// on. The phone's taps go over loopback, which answers either way.
const server = spawn(process.execPath, [EDIT, 'deck.html', '--port', '0', '--no-git', '--remote', '--host', '127.0.0.1'], {
  cwd: tmp,
  stdio: ['ignore', 'pipe', 'pipe'],
  // PATH narrowed to the temp dir: no git, no agents, no surprises
  env: { ...process.env, PATH: windows && FFMPEG ? tmp + path.delimiter + path.dirname(FFMPEG) : tmp },
});
kill.add(server);
let log = '';
server.stdout.on('data', (c) => { log += c; });
server.stderr.on('data', (c) => { log += c; });

const deckBase = await new Promise((resolve, reject) => {
  const scan = setInterval(() => {
    const m = log.match(/http:\/\/127\.0\.0\.1:(\d+)/);
    if (m) { clearInterval(scan); resolve(`http://127.0.0.1:${m[1]}`); }
  }, 25);
  server.on('exit', () => { clearInterval(scan); reject(new Error(`the edit server exited early:\n${log}`)); });
  setTimeout(() => { clearInterval(scan); reject(new Error(`no edit server after 20s:\n${log}`)); }, 20_000);
}).catch((e) => fail(e.message));

// ── the channel the page reports through ───────────────────────────────────
let report = null;
const results = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    try { report = JSON.parse(body); } catch { report = { exception: `unparseable report: ${body.slice(0, 200)}` }; }
    res.writeHead(200, { 'access-control-allow-origin': '*' });
    res.end('ok');
  });
});
await listenLoadablePort(results);
const resultsUrl = `http://127.0.0.1:${results.address().port}/`;

let runs = 0;
/** One run of the deck in a fresh browser: returns what the page reported. */
async function run(mic, dir, via = 'keys', extra = '') {
  report = null;
  const profile = path.join(tmp, `profile-${++runs}`);
  mkdirSync(profile, { recursive: true });
  const url = `${deckBase}/deck.html?${/vpanel|reviewtake|retake=/.test(extra) ? '' : 'record&'}mic=${mic}${dir ? `&dir=${dir}` : ''}&via=${via}${extra}`
    + `&results=${encodeURIComponent(resultsUrl)}`;
  // --autoplay-policy: the deck's own audio elements are not what is under
  // test, and a blocked one would toast over the recorder. A throwaway
  // --user-data-dir keeps one run's localStorage out of the next.
  const chrome = spawn(chromeBin('record-render'), chromeArgs(
    '--autoplay-policy=no-user-gesture-required', `--user-data-dir=${profile}`, url,
  ), { stdio: ['ignore', 'ignore', 'ignore'] });
  kill.add(chrome);
  const t0 = Date.now();
  while (!report && Date.now() - t0 < WALL_MS) {
    await new Promise((r) => { setTimeout(r, 100); });
  }
  try { chrome.kill('SIGTERM'); } catch { /* gone */ }
  kill.delete(chrome);
  if (!report) fail(`mic=${mic}: the page never reported within ${WALL_MS / 1000}s`);
  if (report.exception) fail(`mic=${mic}: the page threw — ${report.exception.split('\n')[0]}`);
  return report;
}

// ── run 1: a take, start to finish ─────────────────────────────────────────
const t0 = Date.now();
// …and after it, slide 1's second beat redone from the done card (run 1's
// last act: the plan card it reopens is what is read)
const took = await run('tone', 'takes', 'keys', '&redobeat=1&playtake');
const outDir = path.join(tmp, 'takes');
// the audio; the manifest and the slide-NN.txt scripts beside it are #850's, checked below
const wavs = (d) => (existsSync(d) ? readdirSync(d).filter((f) => f.endsWith('.wav')).sort() : []);
const files = wavs(outDir);
const sizes = Object.fromEntries(files.map((f) => [f, readFileSync(path.join(outDir, f)).length]));

check('record', took.autoOpened === true && /2 slides · 4 beats/.test(took.introLine ?? ''),
  `?record opened it=${took.autoOpened} · counted the beats off the notes: "${took.introLine}"`);

// Per SEGMENT, not per step — and the whole-slide file beside them, because
// every reader that predates segments only knows the short name.
check('files', JSON.stringify(files) === JSON.stringify([
  'slide-01-01.wav', 'slide-01-02.wav', 'slide-01-03.wav', 'slide-01.wav', 'slide-02.wav',
]), `--dir takes → ${files.join(' ') || '(nothing)'}`);
// slide 2 has one beat, so it is not a segmented slide — the same threshold
// tools/voiceover.mjs gives up at. Slide 3 never spoke.
check('quiet', !files.includes('slide-02-01.wav') && !files.some((f) => f.startsWith('slide-03')),
  `one-beat slide got no segments=${!files.includes('slide-02-01.wav')}`
  + ` · a slide with no notes wrote nothing=${!files.some((f) => f.startsWith('slide-03'))}`);

// Real WAVs with real audio in them: a 44-byte header proves only that the
// plumbing ran. 24 kHz mono 16-bit is 48 bytes a millisecond, and every beat
// was held for BEAT_MS.
const riff = files.every((f) => {
  const b = readFileSync(path.join(outDir, f));
  return b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WAVE';
});
const audible = files.length > 0 && files.every((f) => sizes[f] > 44 + 2000);
const segBytes = ['slide-01-01.wav', 'slide-01-02.wav', 'slide-01-03.wav']
  .reduce((n, f) => n + ((sizes[f] ?? 0) - 44), 0);
// the whole-slide file IS its beats, back to back — no synthetic gap, because a
// human take already contains every pause the person took
const sums = files.length > 0 && Math.abs((sizes['slide-01.wav'] - 44) - segBytes) <= 4;
// The header is structure and is checked on any machine; the CONTENT needs an
// audio device that renders. Splitting them is what keeps the useful half of
// this check alive on a laptop with no output device plugged in.
check('wav', riff, `every file is a real RIFF/WAVE (${files.length} of them)`);
if (took.audioRan === false) {
  skip('audio', 'this machine\'s audio graph does not render — AudioContext says "running" while'
    + ' currentTime stands still, so nothing was captured to measure. The recorder is untested here,'
    + ' not broken: plug in an output device, or read this check on CI.');
} else {
  // `sums` is under the same gate on purpose: 44-byte files sum to 44 bytes and
  // would pass this trivially, which is a false pass rather than a check.
  check('audio', audible && sums,
    `not silence=${audible} · whole slide = its beats back to back=${sums}`
    + ` (${Object.entries(sizes).map(([f, n]) => `${f.replace('slide-0', '')}:${n}`).join(' ')})`);
}

// The claim, in one line: → ended a file AND revealed the next build. Beat k of
// slide 1 is read at build step k; slide 2 has no builds and starts at 0.
check('pacing', JSON.stringify(took.beats) === JSON.stringify([
  'Beat one.', 'Beat two.', 'Beat three.', 'Slide two, all in one breath.',
]) && JSON.stringify(took.steps) === JSON.stringify(['1.0', '1.1', '1.2', '2.0']),
`read ${took.beats.length} beats at builds ${took.steps.join(' ')}`);

// The card around a beat (per slide, beat two of slide 1): the beat already
// read is ticked off above it with the moment → cut it, the take's clock is
// running, and the bar says slide 1 of 2.
check('card', JSON.stringify(took.pastSeen) === JSON.stringify(['✓ Beat one.'])
  && /^\[click\] · you pressed → at 0:0\d$/.test(took.cutLine ?? '') && took.progress === 'now,' && /^\d:\d\d$/.test(took.clock ?? ''),
`read above=${JSON.stringify(took.pastSeen)} · cut=${JSON.stringify(took.cutLine)} · bar=${took.progress} · clock=${took.clock}`);

// Where a presenter learns what they just made and how to play it back — the
// flag included, because without it the files are there and nothing uses them.
check('done', took.finished === true && /takes\//.test(took.card ?? '')
  && /segments: true/.test(took.card ?? '') && /ext: 'wav'/.test(took.card ?? ''),
`names the folder=${/takes\//.test(took.card ?? '')} · prints segments: true=${/segments: true/.test(took.card ?? '')}`);

// The done card is a review: a row per slide recorded, its title and length,
// a play button each (the server serves the file back), and the offer.
check('review', JSON.stringify(took.doneRows?.map((t) => t.replace(/\d:\d\d/, 'M:SS'))) === JSON.stringify(['1 One 3 beats › M:SS Listen redo', '2 Two M:SS Listen redo'])
  && took.donePlays === 2 && /Use my voice in this deck/.test(took.card ?? '')
  && took.replay === 'AUDIO' && took.replayAdvanced,
`rows=${JSON.stringify(took.doneRows)} · play buttons=${took.donePlays} · audio advances=${took.replayAdvanced}`);

// A slide of several beats folds them under its row: opened, each is heard
// and redone alone, and a beat's redo reopens the plan card on that beat
// only, every other beat of the slide kept
check('beat redo', JSON.stringify(took.doneBeatRows?.map((t) => t.replace(/\d:\d\d/, 'M:SS'))) === JSON.stringify(
  ['1.1 Beat one. M:SS Listen redo', '1.2 Beat two. M:SS Listen redo', '1.3 Beat three. M:SS Listen redo'])
  && took.doneBeatPlays === 3
  && /slide 1 · beat 2 of 3/.test(took.redoFromLine ?? '') && /beat 2 of 3 only/.test(took.redoFromLine ?? '')
  && /beat 1 and beat 3 kept/.test(took.redoFromLine ?? '') && /^2 Beat two\.$/.test(took.redoBeatsLine ?? ''),
`beats=${JSON.stringify(took.doneBeatRows)} · plays=${took.doneBeatPlays} · redo opened "${took.redoFromLine}" lit "${took.redoBeatsLine}"`);

// ── run 2: the browser says no ─────────────────────────────────────────────
const blocked = await run('blocked', 'denied');
check('refusal', /microphone was blocked/.test(blocked.card ?? '')
  // …and says HOW to try again. It used to name ⇧R; recording lives in the
  // narration panel now, so the refusal has to name the route that exists —
  // a card that tells you to press a freed key is worse than one that says
  // nothing, because it reads as a bug in the microphone.
  && /open the recorder again from the V panel/.test(blocked.card ?? '')
  && blocked.recordedNothing === true && !existsSync(path.join(tmp, 'denied')),
`explains and offers a retry=${/microphone was blocked/.test(blocked.card ?? '')}`
  + ` · wrote nothing=${!existsSync(path.join(tmp, 'denied'))}`);

// ── run 3: the phone ends every beat, and retakes one (#848) ────────────────
// The phone's view of the take, from the relay's own readout stream: what a
// phone subscribed to /deck/remote/events would have shown.
const phoneSaw = [];
const phoneStream = await sessionFetch(`${deckBase}/deck/remote/events`);
const phoneReader = phoneStream.body.getReader();
(async () => {
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done: end } = await phoneReader.read().catch(() => ({ done: true }));
    if (end) return;
    buf += dec.decode(value, { stream: true });
    for (let k; (k = buf.indexOf('\n\n')) !== -1;) {
      const ev = buf.slice(0, k); buf = buf.slice(k + 2);
      const data = /^event: pos\ndata: (.*)$/m.exec(ev)?.[1];
      if (data) { try { phoneSaw.push(JSON.parse(data)); } catch { /* malformed */ } }
    }
  }
})();
// a one-second count-in, asked for in the URL as narrate --countdown 1 does
const tapped = await run('tone', 'phone', 'phone', '&countdown=1&takes=beat');
phoneReader.cancel().catch(() => {});
const phoneFiles = wavs(path.join(tmp, 'phone'));
check('qr', took.introQr === true, `--remote puts the phone's QR on the recorder's intro card=${took.introQr}`);
// The phone's next ENDS the beat; the recorder reveals the next build. Had the
// deck also stepped, beat two would be read at 1.2 and the third at slide 2.
check('phone', JSON.stringify(tapped.steps) === JSON.stringify(['1.0', '1.1', '1.2', '2.0'])
  && tapped.finished === true && JSON.stringify(phoneFiles) === JSON.stringify(files),
`phone next read ${tapped.beats.length} beats at builds ${tapped.steps.join(' ')} · wrote ${phoneFiles.join(' ') || '(nothing)'}`);
check('retake', tapped.retook === true && tapped.beats[0] === 'Beat one.' && tapped.counted.every((c) => c === '1'),
  `phone retake kept the same beat at the same build=${tapped.retook}`);
const recs = phoneSaw.map((p) => p.rec).filter(Boolean);
check('readout', recs.some((r) => r.slide === 1 && r.beat === 2 && r.of === 3)
  && recs.some((r) => r.slide === 2 && r.beat === 1 && r.of === 1) && phoneSaw.at(-1)?.rec === null,
`the phone saw ${recs.length} beat reports, ending on not-recording=${phoneSaw.at(-1)?.rec === null}`);

// ── run 4: ← goes back, the 3-2-1 holds, and the microphone choices stick ──
// ← on beat two goes back to beat one; ← on slide 2's first beat goes back to
// slide 1, which is recorded again over its own files. 48 kHz with noise
// suppression off, clicked on the intro card before Enter starts it.
const backed = await run('tone', 'back', 'keys',
  '&early&keys=R,L,R,R,R,L&pick&takes=beat');
const backDir = path.join(tmp, 'back');
const backFiles = wavs(backDir);
const rateOf = (f) => readFileSync(path.join(backDir, f)).readUInt32LE(24);
check('back', JSON.stringify(backed.steps) === JSON.stringify(
  ['1.0', '1.1', '1.0', '1.1', '1.2', '2.0', '1.0', '1.1', '1.2', '2.0'])
  && backed.finished === true && /2 slides · 5 files/.test(backed.card ?? '')
  && JSON.stringify(backFiles) === JSON.stringify(files),
`← read ${backed.steps.join(' ')} · done card: "${/\d+ slides? · \d+ files?/.exec(backed.card ?? '')?.[0]}" · wrote ${backFiles.join(' ') || '(nothing)'}`);
check('options', JSON.stringify(took.introOpts) === JSON.stringify(['per slide', '3 s', 'on', '24 kHz'])
  && JSON.stringify(backed.introOpts) === JSON.stringify(['per beat', '1 s', 'off', '48 kHz'])
  && /after a 3, 2, 1, and/.test(took.countSays ?? '') && /after a 1, and/.test(backed.countSays ?? '') && /5\.8 MB/.test(backed.introWhy)
  && took.gum?.noiseSuppression === true && backed.gum?.noiseSuppression === false
  && rateOf('slide-01.wav') === 48000 && readFileSync(path.join(outDir, 'slide-01.wav')).readUInt32LE(24) === 24000,
`defaults on/24 kHz=${JSON.stringify(took.introOpts)} · chosen ${JSON.stringify(backed.introOpts)}`
  + ` · asked noiseSuppression=${backed.gum?.noiseSuppression} · wrote ${backFiles.length ? rateOf('slide-01.wav') : '?'} Hz`);

// ── run 5: no --dir, on a deck that names its own folder: voices/me ─────────
const mine = await run('tone', '', 'keys', '&cfg&countdown=0');
const meDir = path.join(tmp, 'voices', 'me');
const meFiles = wavs(meDir);
// …and the next visit refreshes that folder, rather than proposing voices/me-2
const again = await run('tone', '', 'keys', '&cfg&introonly&countdown=0');
check('voices/me', mine.folder === 'voices/me' && mine.finished === true
  && JSON.stringify(meFiles) === JSON.stringify(files) && !existsSync(path.join(tmp, 'voiceover'))
  && again.folder === 'voices/me' && again.clash === false,
`proposed ${mine.folder} over the deck's voiceover/ · wrote ${meFiles.length} files there`
  + ` · voiceover/ untouched=${!existsSync(path.join(tmp, 'voiceover'))} · next time ${again.folder}, no clash warning=${again.clash === false}`);

// per slide (the default), only a slide's first beat is counted in: the rest
// of it is the same take, cut at the →
check('count-in', JSON.stringify(took.counted) === JSON.stringify(['3', null, null, '3']) && backed.earlyIgnored === true
  && backed.counted.every((c) => c === '1') && mine.counted.every((c) => c === null),
`by default from 3, once a slide=${took.counted.map((c) => c ?? '·').join('')} · clicked 1 s=${backed.counted.join('')}`
  + ` · → during the count waited=${backed.earlyIgnored} · ?countdown=0 none=${mine.counted.every((c) => c === null)}`);

// ── run 6+: part of a slide (#851), against run 1's takes/ ──────────────────
const bytes = (f) => readFileSync(path.join(outDir, f));
const before = Object.fromEntries(files.map((f) => [f, bytes(f)]));
const same = (f) => before[f] && Buffer.compare(before[f], bytes(f)) === 0;
const pcmLen = (f) => bytes(f).length - 44;
// --beats 2-3, stopped on beat 3's count-in: beat 2 is new, 1 and 3 are byte
// for byte as recorded, and slide-01.wav is the three beats back to back
const part = await run('tone', 'takes', 'keys', '&slides=1&beats=2-3&keys=R,E&escnext&countdown=0&takes=beat');
check('beats', part.fromLine?.includes('beats 2–3 of 3 only') && part.steps[0] === '1.1'
  && !same('slide-01-02.wav') && same('slide-01-01.wav') && same('slide-01-03.wav') && same('slide-02.wav')
  && pcmLen('slide-01.wav') === pcmLen('slide-01-01.wav') + pcmLen('slide-01-02.wav') + pcmLen('slide-01-03.wav'),
`--beats 2-3 started at build ${part.steps[0]} · Esc after beat 2 · rewrote 01-02=${!same('slide-01-02.wav')}`
  + ` · kept 01-01, 01-03, 02 byte for byte=${same('slide-01-01.wav') && same('slide-01-03.wav') && same('slide-02.wav')}`
  + ' · slide-01.wav rebuilt from all three');
// a beat the slide does not have is refused with the count, and nothing starts
const nope = await run('tone', 'takes', 'keys', '&slides=1&beats=5&introonly');
check('no beat', /slide 1 has 3 beats: there is no beat 5/.test(nope.warnText ?? '') && nope.canStart === false,
  `--beats 5 on a 3-beat slide: "${nope.warnText}" · offers to start=${nope.canStart}`);
// → twice on the intro card starts at beat 3; that one is redone, then slide 2
const now = Object.fromEntries(files.map((f) => [f, bytes(f)]));
const picked = await run('tone', 'takes', 'keys', '&from=2&keys=R,R&countdown=0');
check('start at', /slide 1 · beat 3 of 3/.test(picked.fromLine ?? '') && /beats 1–2 of slide 1 kept/.test(picked.fromLine ?? '')
  && JSON.stringify(picked.steps) === JSON.stringify(['1.2', '2.0']) && picked.finished === true
  && Buffer.compare(now['slide-01-01.wav'], bytes('slide-01-01.wav')) === 0
  && Buffer.compare(now['slide-01-02.wav'], bytes('slide-01-02.wav')) === 0
  && Buffer.compare(now['slide-01-03.wav'], bytes('slide-01-03.wav')) !== 0,
`picked "${picked.fromLine}" · read ${picked.steps.join(' ')} · beats 1–2 untouched, 3 redone`);

// …and per slide, --beats 2-3 is one take: both written once it ends, beat 1
// kept, and slide-01.wav rebuilt from all three. Rewritten is told by the
// write time, not the bytes: a steady test tone can read the same twice
const mtime = (f) => statSync(path.join(outDir, f)).mtimeMs;
const was = Object.fromEntries(files.map((f) => [f, { b: bytes(f), t: mtime(f) }]));
const rolledPart = await run('tone', 'takes', 'keys', '&slides=1&beats=2-3&countdown=0');
const kept1 = Buffer.compare(was['slide-01-01.wav'].b, bytes('slide-01-01.wav')) === 0
  && was['slide-01-01.wav'].t === mtime('slide-01-01.wav');
const redone23 = ['slide-01-02.wav', 'slide-01-03.wav'].every((f) => mtime(f) > was[f].t);
check('one take', JSON.stringify(rolledPart.steps) === JSON.stringify(['1.1', '1.2']) && rolledPart.finished === true
  && kept1 && redone23
  && pcmLen('slide-01.wav') === pcmLen('slide-01-01.wav') + pcmLen('slide-01-02.wav') + pcmLen('slide-01-03.wav'),
`--beats 2-3 per slide read ${rolledPart.steps.join(' ')} · 01-01 kept=${kept1} · 01-02 and 01-03 redone=${redone23}`
  + ' · slide-01.wav rebuilt from all three');

// ── the row's end: ⇧← pulls the last beat in, and the take stops there ──────
// → once then ⇧← once on the card: beat 2 alone, read at its build, redone
// while 1 and 3 are kept byte for byte, and nothing after it is recorded
const mid = Object.fromEntries(files.map((f) => [f, { b: bytes(f), t: mtime(f) }]));
const ranged = await run('tone', 'takes', 'keys', '&from=1&to=1&countdown=0');
check('to beat', /slide 1 · beat 2 of 3/.test(ranged.fromLine ?? '') && /beat 2 of 3 only/.test(ranged.fromLine ?? '')
  && /beat 1 and beat 3 kept/.test(ranged.fromLine ?? '') && /stops after beat 2/.test(ranged.fromLine ?? '')
  && /^2 Beat two\.$/.test(ranged.beatsLine ?? '') && ranged.beatsListed === 3
  && JSON.stringify(ranged.steps) === JSON.stringify(['1.1']) && ranged.finished === true
  && Buffer.compare(mid['slide-01-01.wav'].b, bytes('slide-01-01.wav')) === 0 && mid['slide-01-01.wav'].t === mtime('slide-01-01.wav')
  && Buffer.compare(mid['slide-01-03.wav'].b, bytes('slide-01-03.wav')) === 0 && mid['slide-01-03.wav'].t === mtime('slide-01-03.wav')
  && mtime('slide-01-02.wav') > mid['slide-01-02.wav'].t
  && pcmLen('slide-01.wav') === pcmLen('slide-01-01.wav') + pcmLen('slide-01-02.wav') + pcmLen('slide-01-03.wav'),
`picked "${ranged.fromLine}" · listed "${ranged.beatsLine}" · read ${ranged.steps.join(' ')} · beats 1 and 3 untouched, 2 redone`);

// ── per slide: ⇧⌫ retakes the whole slide, ← goes back a slide ─────────────
// ⇧⌫ on slide 1's beat two starts the slide over, counted in again; ← on
// slide 2 goes back to slide 1, which is read again over its own files
const rolled = await run('tone', 'slide', 'keys', '&keys=R,B,R,R,R,L&countdown=1');
const rolledFiles = wavs(path.join(tmp, 'slide'));
check('per slide', JSON.stringify(rolled.steps) === JSON.stringify(
  ['1.0', '1.1', '1.0', '1.1', '1.2', '2.0', '1.0', '1.1', '1.2', '2.0'])
  && JSON.stringify(rolled.counted) === JSON.stringify(['1', null, '1', null, null, '1', '1', null, null, '1'])
  && rolled.finished === true && /2 slides · 5 files/.test(rolled.card ?? '')
  && JSON.stringify(rolledFiles) === JSON.stringify(files),
`read ${rolled.steps.join(' ')} · counted ${rolled.counted.map((c) => c ?? '·').join('')}`
  + ` · wrote ${rolledFiles.join(' ') || '(nothing)'}`);

// ── per slide: ⌫ redoes the beat being read, and only it ──────────────────
// ⌫ on slide 1's beat two counts that beat in again and the take runs on
// from it; beat one is never read twice, and the slide's files are the same
// five, its whole file still the sum of its beats
const beatAgain = await run('tone', 'again', 'keys', '&keys=R,S,R,R&countdown=1');
const againDir = path.join(tmp, 'again');
const againLen = (f) => readFileSync(path.join(againDir, f)).length - 44;
check('beat again', JSON.stringify(beatAgain.steps) === JSON.stringify(['1.0', '1.1', '1.1', '1.2', '2.0'])
  && JSON.stringify(beatAgain.counted) === JSON.stringify(['1', null, '1', null, '1'])
  && beatAgain.finished === true && JSON.stringify(wavs(againDir)) === JSON.stringify(files)
  && againLen('slide-01.wav') === againLen('slide-01-01.wav') + againLen('slide-01-02.wav') + againLen('slide-01-03.wav'),
`read ${beatAgain.steps.join(' ')} · counted ${(beatAgain.counted ?? []).map((c) => c ?? '·').join('')} · wrote ${wavs(againDir).join(' ') || '(nothing)'}`);

// ── per slide: ⌫ ⌫ goes one beat back ───────────────────────────────────
// ⌫ twice quickly on slide 1's beat three drops it and beat two, and the
// take is counted in again on beat two; beat one is never read twice, and
// the slide's files are the same five, its whole file the sum of its beats
const beatBack = await run('tone', 'twice', 'keys', '&keys=R,R,D,R,R,R&countdown=1');
const twiceDir = path.join(tmp, 'twice');
const backLen = (f) => readFileSync(path.join(twiceDir, f)).length - 44;
check('beat back', JSON.stringify(beatBack.steps) === JSON.stringify(['1.0', '1.1', '1.2', '1.1', '1.2', '2.0'])
  && JSON.stringify(beatBack.counted) === JSON.stringify(['1', null, null, '1', null, '1'])
  && beatBack.finished === true && JSON.stringify(wavs(twiceDir)) === JSON.stringify(files)
  && backLen('slide-01.wav') === backLen('slide-01-01.wav') + backLen('slide-01-02.wav') + backLen('slide-01-03.wav'),
`read ${beatBack.steps.join(' ')} · counted ${(beatBack.counted ?? []).map((c) => c ?? '·').join('')} · wrote ${wavs(twiceDir).join(' ') || '(nothing)'}`);

// ── per slide every visit: a "per beat" an older recorder stored is ignored ──
const fresh = await run('tone', '', 'keys', '&storedtakes=beat&introonly&nocam');
check('default', /^One take per slide/.test(fresh.howSum ?? ''), `the card says "${fresh.howSum}"`);
// no camera in the device list, no Camera row
check('no camera', fresh.camRow === false, `a machine with no camera is not offered one: row=${fresh.camRow}`);

// ── the plan card's beats are buttons: a click picks one alone ──────────────
// the same take the row's ← → ⇧← ⇧→ gave above, by its words; ⇧click runs
// the pick from the start to the beat clicked
const clicked = await run('tone', 'takes', 'keys', '&pickbeat=1&introonly');
const shifted = await run('tone', 'takes', 'keys', '&from=1&pickbeat=2&pickshift&introonly');
check('click beat', /slide 1 · beat 2 of 3/.test(clicked.fromLine ?? '') && /beat 2 of 3 only/.test(clicked.fromLine ?? '')
  && /^2 Beat two\.$/.test(clicked.beatsLine ?? '') && clicked.beatsListed === 3
  && /^2 Beat two\. 3 Beat three\.$/.test(shifted.beatsLine ?? '') && /beat 1 of slide 1 kept/.test(shifted.fromLine ?? ''),
`click "${clicked.beatsLine}" · ⇧click "${shifted.beatsLine}"`);

// ── #850: the take kept its script, and V says when the notes move on ────────
const takeManifest = JSON.parse(readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
check('manifest', takeManifest.recorder === 'mic' && takeManifest.engine === null
  && JSON.stringify(takeManifest.slides[0]?.beats) === JSON.stringify(['Beat one.', 'Beat two.', 'Beat three.'])
  && JSON.stringify(takeManifest.slides[1]?.beats) === JSON.stringify(['Slide two, all in one breath.'])
  && takeManifest.slides[0]?.segments?.length === 3 && !takeManifest.slides[2],
`recorder=${takeManifest.recorder} · slide 1 beats=${JSON.stringify(takeManifest.slides[0]?.beats)}`);
// move slide 1's second [click] one sentence on: the words are the same
const deckFile = path.join(tmp, 'deck.html');
writeFileSync(deckFile, DECK.replace('Beat two. ⟨CLICK⟩ Beat three.', 'Beat two. Beat three. ⟨CLICK⟩'));
const moved = await run('tone', '', 'keys', '&cfg=takes&vpanel');
writeFileSync(deckFile, DECK);
const steady = await run('tone', '', 'keys', '&cfg=takes&vpanel');
// #919: the row says it once, on the button that opens the card, and the
// card's first row IS the fix — no banner above, and no command to paste
check('drift', /slide 1 out of date/.test(moved.vWarn ?? '') && moved.vFix === 'Re-record' && moved.vBanner === false
  && /Re-record slide 1/.test(moved.vCard ?? '') && /the \[click\] moved \(3 beats → 2\)/.test(moved.vCard ?? '')
  && /read those beats again/.test(moved.vCard ?? '') && !/decklight narrate/.test(moved.vCard ?? '')
  && steady.vWarn === null,
`V says: "${moved.vWarn}" [${moved.vFix}] · card "${moved.vCard}" · put back, says nothing=${steady.vWarn === null}`);

// ── #1005: an engine's take that is not the length of its words ─────────────
// in step with the notes, but slide 2's take runs three times its words: V
// flags the row, and the card offers that clip to hear, from where it starts
{
  const eleven = path.join(tmp, 'voices', 'eleven');
  mkdirSync(eleven, { recursive: true });
  const header = { engine: 'elevenlabs', model: 'eleven_v4_turbo', voice: 'Gilles', style: 'warmly', format: 'wav' };
  const texts = slideTexts(DECK);
  const wavOf = (seconds) => {
    const n = 2 * Math.round(seconds * 24000);
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + n, 4); h.write('WAVE', 8);
    h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
    h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
    h.write('data', 36); h.writeUInt32LE(n, 40);
    return Buffer.concat([h, Buffer.alloc(n)]);
  };
  writeFileSync(path.join(eleven, 'slide-01.wav'), wavOf(2.4));
  writeFileSync(path.join(eleven, 'slide-01.txt'), texts[0]);
  writeFileSync(path.join(eleven, 'slide-02.wav'), wavOf(7));
  writeFileSync(path.join(eleven, 'slide-02.txt'), texts[1]);
  writeFileSync(path.join(eleven, 'manifest.json'), JSON.stringify({
    ...header, slides: [{ file: 'slide-01.wav', hash: manifestHash(header, texts[0]) }, { file: 'slide-02.wav', hash: manifestHash(header, texts[1]) }],
  }));
  const heard = await run('tone', '', 'keys', '&cfg=voices/eleven&vpanel');
  check('listen', /2 slides, up to date · slide 2 worth a listen/.test(heard.vWarn ?? '') && /Listen to slide 2/.test(heard.vCard ?? '')
    && /7\.0 s where its words run about 2\.\d s · a phrase may be repeated/.test(heard.vCard ?? '')
    && !/Listen to slide 1/.test(heard.vCard ?? '') && heard.vHeard === 'slide 2, slide-02.wav',
  `V says: "${heard.vWarn}" · plays ${heard.vHeard} · card "${heard.vCard}"`);
}

const originalTake = readFileSync(path.join(outDir, 'slide-02.wav'));
const review = await run('tone', '', 'keys', '&cfg=takes&reviewtake&countdown=0');
check('workspace review', review.review && review.untouched && review.returned
  && !readFileSync(path.join(outDir, 'slide-02.wav')).equals(originalTake),
  JSON.stringify(review));

// ── the words, edited mid-take ───────────────────────────────────────────
// E on slide 1's beat two: the box holds that beat's words, Enter writes them
// to the deck's notes, and the beat is read again with them, counted in; per
// slide, beat one is kept. The [click] split is untouched.
const edited = await run('tone', 'edited', 'keys', `&keys=R,X&words=${encodeURIComponent('Beat two, and then some.')}&countdown=1`);
const editedDeck = readFileSync(deckFile, 'utf8');
writeFileSync(deckFile, DECK);
const slide1Notes = /<aside class="notes">([\s\S]*?)<\/aside>/.exec(editedDeck)?.[1] ?? '';
check('edit', edited.editBox === 'Beat two.'
  && JSON.stringify(edited.beats) === JSON.stringify(['Beat one.', 'Beat two.', 'Beat two, and then some.', 'Beat three.', 'Slide two, all in one breath.'])
  && JSON.stringify(edited.steps) === JSON.stringify(['1.0', '1.1', '1.1', '1.2', '2.0'])
  && JSON.stringify(edited.counted) === JSON.stringify(['1', null, '1', null, '1'])
  && /Beat two, and then some\./.test(slide1Notes) && (slide1Notes.match(/\[click\]/g) ?? []).length === 2
  && edited.finished === true && JSON.stringify(wavs(path.join(tmp, 'edited'))) === JSON.stringify(files)
  // the manifest has the words as read, so V does not call the slide drifted
  && JSON.parse(readFileSync(path.join(tmp, 'edited', 'manifest.json'), 'utf8')).slides[0]?.beats?.[1] === 'Beat two, and then some.',
`box held "${edited.editBox}" · read ${edited.beats.join(' | ')} at ${edited.steps.join(' ')}`
  + ` · counted ${(edited.counted ?? []).map((c) => c ?? '·').join('')} · notes on disk: ${slide1Notes.replace(/\s+/g, ' ').trim()}`);

// ── #929: a slide out of step, caught on the plan card ───────────────────
// Slide 2's one breath gets a [click] it has no build for. The take does not
// start until it is decided: Fix the notes opens its notes card and comes back
// when it closes, Record anyway starts it and the header keeps saying so.
writeFileSync(deckFile, DECK.replace('Slide two, all in one breath.', 'Slide two, ⟨CLICK⟩ all in one breath.'));
const outOfStep = await run('tone', 'offstep', 'keys', '&offstep&countdown=0');
writeFileSync(deckFile, DECK);
check('offstep', /slide 2: 1 \[click\] marker, 0 build clicks/.test(outOfStep.offListed ?? '')
  && !/slide 1:/.test(outOfStep.offListed ?? '') && outOfStep.offBlocked === true
  && outOfStep.fixOpenedNotes === true && outOfStep.fixCameBack === true && outOfStep.offStarts === true
  && outOfStep.finished === true
  && (outOfStep.whereOff ?? []).every((w, k) => (outOfStep.steps[k]?.startsWith('2.') ? /out of step: 1 \[click\] marker, 0 build clicks/.test(w ?? '') : w === null))
  && outOfStep.doneRows?.some((row) => /recorded anyway · 1 \[click\] marker, 0 build clicks/.test(row)),
`listed "${outOfStep.offListed}" · held=${outOfStep.offBlocked} · fix opened slide 2's notes=${outOfStep.fixOpenedNotes} and came back=${outOfStep.fixCameBack}`
  + ` · anyway starts=${outOfStep.offStarts} · header ${JSON.stringify(outOfStep.whereOff)} · done ${JSON.stringify(outOfStep.doneRows)}`);

// ── the Camera option: your face, filmed with every beat ─────────────────
// ?camera turns it on for the visit, as narrate --mic --camera does. Per
// slide, ⇧⌫ on slide 1's beat two drops that beat's film with its audio, so
// every beat ends with one clip, as long as its WAV, and the slide's is
// joined from them.
if (!FFMPEG || !FFPROBE) {
  skip('face', 'no ffmpeg on this machine: the server cannot make the clips it saves');
} else {
  const filmed = await run('tone', 'filmed', 'keys', '&cam&camera&keys=R,S,R,R&countdown=0&playtake');
  const fDir = path.join(tmp, 'filmed');
  const mp4s = existsSync(fDir) ? readdirSync(fDir).filter((f) => f.endsWith('.mp4')).sort() : [];
  const secs = (f) => Number(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(fDir, f)]).toString());
  const wavSecs = (f) => (readFileSync(path.join(fDir, f)).length - 44) / 48000;
  const drift = mp4s.map((f) => Math.abs(secs(f) - wavSecs(f.replace('.mp4', '.wav'))));
  const fManifest = existsSync(path.join(fDir, 'manifest.json')) ? JSON.parse(readFileSync(path.join(fDir, 'manifest.json'), 'utf8')) : {};
  check('face card', filmed.camRow === true && filmed.camOn === true && filmed.camPreview === true && filmed.camMini === true,
    `row=${filmed.camRow} · on=${filmed.camOn} · preview on the plan=${filmed.camPreview} · and beside the words=${filmed.camMini}`);
  check('eye line', filmed.eyeLine && /top of the screen/.test(filmed.camSays), 'script first under the lens, with the raw camera thumbnail below');
  check('film preview', filmed.loopsFilm && filmed.previewDraft && filmed.previewStopped,
    `decoded loop=${filmed.loopsFilm}, draft=${filmed.previewDraft}, stopped=${filmed.previewStopped} · ${filmed.exception ?? ''}`);
  check('green screen', filmed.keyedPreview && /^#[0-9a-f]{6}$/.test(fManifest.faceKey) && fManifest.faceZoom === 1.5,
    `camera preview keyed=${filmed.keyedPreview} · track screen colour=${fManifest.faceKey}`);
  check('face files', JSON.stringify(mp4s) === JSON.stringify(['slide-01-01.mp4', 'slide-01-02.mp4', 'slide-01-03.mp4', 'slide-01.mp4', 'slide-02.mp4'])
    && JSON.stringify(wavs(fDir)) === JSON.stringify(files),
  `beside the audio: ${mp4s.join(' ') || '(nothing)'}`);
  // a frame is 1/25 s; the slide's clip is three beats' worth of rounding
  check('face sync', drift.length > 0 && drift.every((d) => d <= 0.125),
    `each clip as long as its WAV: ${mp4s.map((f, k) => `${f.replace('slide-0', '')}±${drift[k].toFixed(3)}`).join(' ')}`);
  check('face done', fManifest.slides?.[0]?.face === true && fManifest.slides?.[1]?.face === true && !fManifest.slides?.[2]
    && /Video and audio are ready to review/.test(filmed.faceLine ?? '') && filmed.faceRows === 2,
  `manifest face=${fManifest.slides?.map((e) => e?.face ?? '-').join(',')} · card "${filmed.faceLine}" · character ${filmed.charMode}`);

  check('face replay', filmed.replay === 'VIDEO' && filmed.replayAdvanced && filmed.replayKeyed,
    `media=${filmed.replay} · video advances=${filmed.replayAdvanced} · green screen removed=${filmed.replayKeyed}`);

  // a camera refused costs the face, never the take: the voice is recorded, and the card says why
  const refused = await run('tone', 'refused', 'keys', '&cam=blocked&camera&countdown=0');
  const rDir = path.join(tmp, 'refused');
  check('face refused', refused.finished === true && JSON.stringify(wavs(rDir)) === JSON.stringify(files)
    && !readdirSync(rDir).some((f) => f.endsWith('.mp4')) && /refused/.test(refused.camSays ?? '') && /not filmed/.test(refused.doneWarn ?? ''),
  `the voice: ${wavs(rDir).length} files · the card: "${refused.camSays}" · done: "${refused.doneWarn}"`);
}

// ── your part of a dialogue (SPEC DIALOGUE) ─────────────────────────────────
// slide 1's second beat is Batchy's: the deck steps to it, its line is held
// greyed (no bridge here, so the words), and only the presenter's beats are
// written, into the presenter's own folder
{
  const part = await run('tone', '', 'keys', '&dialogue&countdown=0');
  const pDir = path.join(tmp, 'voices', 'presenter');
  const pFiles = wavs(pDir);
  const pManifest = existsSync(path.join(pDir, 'manifest.json')) ? JSON.parse(readFileSync(path.join(pDir, 'manifest.json'), 'utf8')) : {};
  const segs = pManifest.slides?.[0]?.segments?.map((x) => x.file) ?? [];
  check('your part card', /2 slides · 3 beats/.test(part.estimate ?? ''), `the plan counts your beats only: "${part.estimate}"`);
  check('your part', part.folder === 'voices/presenter' && /presenter's part/.test(part.partLine ?? '') && part.finished === true
    && JSON.stringify(part.beats) === JSON.stringify(['Beat one.', 'Beat three.', 'Slide two, all in one breath.'])
    && part.partners?.length === 1 && /Beat two\./.test(part.partners[0].text) && part.partners[0].greyed && part.partners[0].at === '1.1'
    && !pFiles.includes('slide-01-02.wav') && pFiles.includes('slide-01-01.wav') && pFiles.includes('slide-01-03.wav')
    && JSON.stringify(segs) === JSON.stringify(['slide-01-01.wav', 'slide-01-03.wav']),
  `folder ${part.folder} · "${part.partLine}" · read ${JSON.stringify(part.beats)} · heard ${JSON.stringify(part.partners)}`
    + ` · wrote ${pFiles.join(' ')} · manifest segments ${segs.join(' ')}`);

  // from the panel (#1391): each row redoes its line by who says it, and a
  // Retake writes that beat and the slide around it, nothing else
  const stamp = (f) => statSync(path.join(pDir, f)).mtimeMs;
  const stood = ['slide-01-01.wav', 'slide-01-03.wav', 'slide-02.wav'].map(stamp);
  const retake = await run('tone', '', 'keys', '&dialogue&retake=1&countdown=0');
  const after = ['slide-01-01.wav', 'slide-01-03.wav', 'slide-02.wav'].map(stamp);
  check('retake your line', JSON.stringify(retake.rowButtons) === JSON.stringify([['Retake'], ['Regenerate…'], ['Retake']])
    && retake.partLine === 'Beat three.' && retake.returned === true
    && after[0] === stood[0] && after[1] > stood[1] && after[2] === stood[2] && !wavs(pDir).includes('slide-01-02.wav'),
  `rows ${JSON.stringify(retake.rowButtons)} · read "${retake.partLine}" · back in the panel=${retake.returned} · beat 3 rewritten=${after[1] > stood[1]}, beat 1 kept=${after[0] === stood[0]}`);

  // beats 1–2 of slide 1, which end on Batchy's line: your beat 1 is still
  // written, never held for a beat of yours that does not come
  const one = path.join(pDir, 'slide-01-01.wav');
  const before = statSync(one).mtimeMs;
  const ending = await run('tone', '', 'keys', '&dialogue&countdown=0&to=1');
  check('part ends on theirs', ending.finished === true && statSync(one).mtimeMs > before
    && JSON.stringify(ending.beats) === JSON.stringify(['Beat one.']) && ending.partners?.length === 1,
  `read ${JSON.stringify(ending.beats)} · heard ${ending.partners?.length ?? 0} · beat 1 rewritten=${statSync(one).mtimeMs > before} · "${ending.fromLine}"`);

  // a beat in turns: your turns are each a take of their own, Batchy's plays
  // between them, and the manifest keeps each turn's words
  rmSync(pDir, { recursive: true, force: true });
  const turns = await run('tone', '', 'keys', '&dialogue&turns&countdown=0');
  const tFiles = wavs(pDir);
  const tManifest = existsSync(path.join(pDir, 'manifest.json')) ? JSON.parse(readFileSync(path.join(pDir, 'manifest.json'), 'utf8')) : {};
  const tTurns = JSON.stringify(tManifest.slides?.[0]?.turns ?? null);
  check('your turns', turns.finished === true
    && JSON.stringify(turns.beats) === JSON.stringify(['Beat one.', 'Ask this.', 'Close it.', 'Beat three.', 'Slide two, all in one breath.'])
    && turns.partners?.length === 1 && /The answer\./.test(turns.partners[0].text) && turns.partners[0].at === '1.1'
    && tFiles.includes('slide-01-02-t1.wav') && tFiles.includes('slide-01-02-t3.wav') && !tFiles.includes('slide-01-02.wav')
    && !tFiles.includes('slide-01-02-t2.wav') && tFiles.includes('slide-01-03.wav')
    && JSON.stringify(tManifest.slides?.[0]?.segments?.map((x) => x.file)) === JSON.stringify(['slide-01-01.wav', 'slide-01-03.wav'])
    // the words come from the deck's file, which this page's injected notes are not in (edit.test covers them)
    && JSON.stringify(tManifest.slides?.[0]?.turns?.map((x) => x.file)) === JSON.stringify(['slide-01-02-t1.wav', 'slide-01-02-t3.wav']),
  `read ${JSON.stringify(turns.beats)} · heard ${JSON.stringify(turns.partners)} · wrote ${tFiles.join(' ')} · turns ${tTurns}`);

  // …and one turn of it taken again from its row: that file alone, with the
  // slide's whole beats as they were
  const tStood = ['slide-01-02-t1.wav', 'slide-01-02-t3.wav', 'slide-01-01.wav'].map(stamp);
  const again = await run('tone', '', 'keys', '&dialogue&turns&retake=2&countdown=0');
  const tAfter = ['slide-01-02-t1.wav', 'slide-01-02-t3.wav', 'slide-01-01.wav'].map(stamp);
  check('retake your turn', JSON.stringify(again.rowButtons?.[1]) === JSON.stringify(['Retake turn 1 (presenter)', 'Regenerate turn 2 (Batchy)…', 'Retake turn 3 (presenter)'])
    && again.partLine === 'Close it.' && again.returned === true
    && tAfter[0] === tStood[0] && tAfter[1] > tStood[1] && tAfter[2] === tStood[2],
  `rows ${JSON.stringify(again.rowButtons)} · read "${again.partLine}" · turn 3 rewritten=${tAfter[1] > tStood[1]}, turn 1 kept=${tAfter[0] === tStood[0]}`);

  // a slide that is turns alone holds no whole beat to take a rate from: its
  // turn is recorded all the same, and no slide file is made of nothing
  rmSync(pDir, { recursive: true, force: true });
  await run('tone', '', 'keys', '&dialogue&onlyturns&slides=1&countdown=0' + (FFMPEG ? '&cam&camera' : ''));
  const turnFilms = () => JSON.parse(readFileSync(path.join(pDir, 'manifest.json'), 'utf8')).slides[0].turns
    .filter((t) => t.face && existsSync(path.join(pDir, t.file.replace(/\.wav$/, '.mp4')))).map((t) => t.file);
  if (FFMPEG) check('filmed turns', turnFilms().join() === 'slide-01-01-t1.wav,slide-01-01-t3.wav', 'both camera clips saved beside their WAVs');
  const oStood = ['slide-01-01-t1.wav', 'slide-01-01-t3.wav'].map((f) => existsSync(path.join(pDir, f)) && stamp(f));
  const only = await run('tone', '', 'keys', '&dialogue&onlyturns&retake=1&countdown=0');
  if (FFMPEG) check('filmed turn labels', (only.lineStatus.match(/your take, filmed/g) ?? []).length === 2
    && (only.lineStatus.match(/AI voice/g) ?? []).length === 2, only.lineStatus);
  if (FFMPEG) check('voice-only retake', turnFilms().join() === 'slide-01-01-t1.wav'
    && !existsSync(path.join(pDir, 'slide-01-01-t3.mp4')), 'only the third turn loses its film');
  const oAfter = ['slide-01-01-t1.wav', 'slide-01-01-t3.wav'].map((f) => existsSync(path.join(pDir, f)) && stamp(f));
  check('a slide of turns', only.partLine === 'Close it.' && only.returned === true && oStood[0] && oAfter[0] === oStood[0] && oAfter[1] > oStood[1]
    && !wavs(pDir).includes('slide-01.wav'),
  `rows ${JSON.stringify(only.rowButtons)} · read "${only.partLine}" · turn 3 rewritten=${oAfter[1] > oStood[1]}, turn 1 kept=${oAfter[0] === oStood[0]} · files ${wavs(pDir).join(' ')}`);
}

if (bad) fail(`${bad} check${bad === 1 ? '' : 's'} failed`);
console.log(`record-render: PASS (${((Date.now() - t0) / 1000).toFixed(1)}s)`
  + (skipped ? ` — ${skipped} check${skipped === 1 ? '' : 's'} SKIPPED, see above` : ''));
process.exit(0);
