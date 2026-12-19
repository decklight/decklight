// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { dirname, relative, resolve, sep } from 'node:path';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { oneline } from './git.mjs';
import { writeFileAtomic } from '../tools/atomic-write.mjs';
import { priorSlideTexts, slideTexts, staleSlides, trackDrift } from '../tools/narration-manifest.mjs';
import { deckFamily, ownsTrack, readManifest, tracksRoot } from '../tools/deck-family.mjs';
import { oddTakes } from '../tools/take-check.mjs';
import { applyPlans, planFolder, planMoves, realignMoves, trackScripts, voiceFolders } from '../tools/voice-renumber.mjs';
import { visemesWhyNot } from '../tools/lipsync-config.mjs';
import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { sampleTrackScreen, updateTrackFace } from '../tools/face-clip.mjs';
import { configuredTrackDirs, removeNarrationTrack, upsertNarrationTrack } from './edit.mjs';
import { deckConfig } from './runtime-link.mjs';
import { deckVoices } from '../shared/voice-marks.mjs';
import { buildDialogueTrack, dialogueBeats, dialogueDir, dialogueDrift, isDialogueTrack, lineSource, readTrackFile } from '../tools/dialogue-track.mjs';

export function createRecordings(srv) {
  const { applyEdit, deckPath, history, readDeck, root } = srv;
  // ── the recorder's offline recordings — V → Save with the deck, or your voice (PRESENTING) ───────────────────────────────
  // The player used to hand every stitched slide to the browser's DOWNLOAD
  // path, which is why a deck's voice arrived as thirty slide-NN.wav in
  // whatever folder the OS calls Downloads — never the deck's, and on
  // Windows not even near it. `bundle` only ever looks NEXT TO THE DECK, so
  // the recording was finished and in the wrong place, and the last step
  // was moving files by hand. In write mode the server that already owns
  // the deck file writes them itself.
  //
  // Ahead of the shared body read (cli/edit.mjs `BEFORE_BODY`) because this body is BINARY and
  // megabytes of it: a slide of speech is ~48 kB a second, so the string
  // concat and its 1 MB ceiling would both be wrong.
  /** A track folder named by a request, inside the served root; null for one that is not. */
  function trackDir(want) {
    const bad = want.length > 200 || /^[/\\]/.test(want) || /^[a-zA-Z]:/.test(want)
      || want.split(/[/\\]/).includes('..');
    const dir = bad ? null : resolve(deckPath, '..', want);
    return dir && (dir.startsWith(root + sep) || dir === root) ? dir : null;
  }
  async function recordRoute({ req, url, json }) {
    const slide = Number(url.searchParams.get('slide'));
    const kind = url.searchParams.get('kind');
    if (!Number.isInteger(slide) || slide < 1 || slide > 9999) return json(400, { ok: false, error: 'bad slide' });
    if (!['wav', 'visemes', 'manifest', 'voice', 'face', 'face-join', 'synth-beat'].includes(kind)) return json(400, { ok: false, error: 'bad kind' });
    // `seg` is the per-⟨CLICK⟩ file number — the audio that lets a recording
    // step the builds (slide-NN-KK.wav) and the viseme timeline cut to
    // match it (slide-NN-KK.visemes.json). Absent means the whole slide.
    // Bounded and integral like `slide`, and for the same reason: it is
    // half of a filename this server builds, and the only defence that
    // survives someone deciding the name should be more flexible one day.
    const segRaw = url.searchParams.get('seg');
    const seg = segRaw == null ? null : Number(segRaw);
    if (seg !== null && (!Number.isInteger(seg) || seg < 1 || seg > 999)) {
      return json(400, { ok: false, error: 'bad seg' });
    }
    // `turn`: a turn of a dialogue's beat (DIALOGUE), slide-NN-KK-tT.wav, a
    // take of one voice's words inside a beat others speak in too. Only with
    // a beat, audio or its film, bounded the same way.
    const turnRaw = url.searchParams.get('turn');
    const turn = turnRaw == null ? null : Number(turnRaw);
    if (turn !== null && (!Number.isInteger(turn) || turn < 1 || turn > 99 || seg === null || !['wav', 'face'].includes(kind))) {
      return json(400, { ok: false, error: 'bad turn' });
    }
    // The player names the FOLDER (its own `narration.files`, so a recorded
    // set lands where that deck already plays from) and nothing else: the
    // file name is built here, so no request can choose one. The folder is
    // contained to the served root by the same rule staticFiles reads by —
    // and `..`, absolute paths and Windows drive letters are refused before
    // it, because `resolve` would happily swallow all three.
    const want = url.searchParams.get('dir') || 'voiceover';
    const dir = trackDir(want);
    if (!dir) return json(400, { ok: false, error: 'the recording folder must sit inside the deck\'s own directory' });
    // a dialogue's joined track (DIALOGUE) is built beat by beat from its
    // voices, never recorded into: a take goes to the voice's own folder
    if (kind !== 'visemes' && isDialogueTrack(readTrackFile(dir))) {
      return json(409, { ok: false, error: `${want}/ is the joined track of the deck's voices: record into a voice's own folder, then Save all` });
    }
    const stem = `slide-${String(slide).padStart(2, '0')}`
      + (seg === null ? '' : `-${String(seg).padStart(2, '0')}`)
      + (turn === null ? '' : `-t${turn}`);
    const name = `${stem}.${kind === 'wav' ? 'wav' : kind === 'face' ? 'mp4' : 'visemes.json'}`;
    // Your face, filmed with the beat (PRESENTING, the your-voice recorder):
    // made into a clip exactly as long as the beat's WAV, which is uploaded
    // first, so the face cannot drift from the voice across a slide
    // (tools/face-clip.mjs). Then `face-join` makes the slide's clip from its
    // beats', the way the runtime stitches the whole-slide WAV from them. A
    // beat with no clip (recorded before the camera was on) cannot be joined:
    // the slide's old clip is taken away rather than left to play over audio
    // it was not filmed with, and the answer names what is missing.
    if (kind === 'face-join') {
      const segs = String(url.searchParams.get('segs') ?? '').split(',').filter(Boolean).map(Number);
      if (!segs.length || segs.some((k) => !Number.isInteger(k) || k < 1 || k > 999)) return json(400, { ok: false, error: 'bad segs' });
      const nn = String(slide).padStart(2, '0');
      const parts = segs.map((k) => resolve(dir, `slide-${nn}-${String(k).padStart(2, '0')}.mp4`));
      const missing = segs.filter((_, i) => !existsSync(parts[i]));
      const out = resolve(dir, `slide-${nn}.mp4`);
      if (missing.length) {
        rmSync(out, { force: true });
        return json(200, { ok: false, dir: want, missing });
      }
      const { joinFaceClips, hasFfmpeg } = await import('../tools/face-clip.mjs');
      if (!(await hasFfmpeg())) return json(501, { ok: false, error: 'the face needs ffmpeg to be saved: install it (brew install ffmpeg / apt install ffmpeg)' });
      try { await joinFaceClips({ parts, out }); } catch (e) { rmSync(out, { force: true }); return json(500, { ok: false, error: oneline(e) }); }
      console.log(`  filmed ${want}/slide-${nn}.mp4 (${segs.length} beat${segs.length === 1 ? '' : 's'})`);
      return json(200, { ok: true, dir: want, file: `slide-${nn}.mp4` });
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 64e6) return json(413, { ok: false, error: 'recording too large' });
      chunks.push(chunk);
    }
    // The take's manifest (#535), so a folder the deck recorded is a track
    // `decklight video` renders from, the export offers and the picker
    // refreshes into — the shape tools/voiceover.mjs writes, hashed the same
    // way. The runtime says WHICH slides it recorded and their beat numbers;
    // the notes each hash covers are read from the deck file here, the way
    // voiceover and video read them, so the three can never disagree on the
    // text. Written after every slide, so an aborted take is a valid partial.
    if (kind === 'synth-beat') {
      try {
        const { replaceNarrationBeat } = await import('../tools/replace-narration-beat.mjs');
        const result = replaceNarrationBeat(dir, readDeck(), slide, seg, JSON.parse(Buffer.concat(chunks).toString('utf8')));
        // the joined track copies that folder's beats (DIALOGUE): this slide's, again
        if (result.saved) rebuildForTake(want, { from: slide, to: slide });
        return json(200, { ok: true, ...result });
      } catch (e) { return json(400, { ok: false, error: oneline(e) }); }
    }
    if (kind === 'manifest' || kind === 'voice') {
      if (size > 1e6) return json(413, { ok: false, error: 'manifest too large' });
      let req2;
      try { req2 = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(400, { ok: false, error: 'the manifest is not JSON' }); }
      const str = (v, max = 120) => (typeof v === 'string' && v.length <= max && /^[\w .:+()'-]*$/.test(v) ? v : null);
      const voiceField = (v) => (typeof v === 'string' && v.length <= 500 && v.trim() && !/[\u0000-\u001f\u007f]/.test(v) ? v : null);
      const identity = { voice: voiceField(req2.voice), voiceId: voiceField(req2.voiceId) };
      const file = resolve(dir, 'manifest.json');
      const { recorderManifest, withTrackVoice, slideTexts, slideBeats } = await import('../tools/narration-manifest.mjs');
      let prev = null;
      try { prev = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first take here */ }
      if (kind === 'voice') {
        if (!identity.voice || !identity.voiceId) return json(400, { ok: false, error: 'choose a voice from the engine’s roster' });
        if (!Array.isArray(prev?.slides) || !prev.engine || prev.engine !== req2.engine || prev.voice || prev.voiceId) {
          return json(409, { ok: false, error: 'the track has changed — reopen the voice panel' });
        }
        writeFileAtomic(file, JSON.stringify(withTrackVoice(prev, identity), null, 2) + '\n');
        return json(200, { ok: true, ...identity });
      }
      // `mine`: your own voice (#850), which no engine voiced. Its manifest
      // carries the beats as you read them, so a moved ⟨CLICK⟩ can be told
      // from changed words, and the notes hash `decklight video` checks.
      const mine = req2.mine === true;
      const header = mine ? { engine: null, model: null, voice: null, style: null }
        : { engine: str(req2.engine, 40), model: str(req2.model), ...identity, style: typeof req2.style === 'string' && req2.style.length <= 400 ? req2.style : null };
      if (!mine && !header.engine) return json(400, { ok: false, error: 'the manifest names no engine' });
      const from = Number(req2.range?.[0]), to = Number(req2.range?.[1]);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > 9999) return json(400, { ok: false, error: 'bad range' });
      const recorded = {};
      for (const [k, v] of Object.entries(req2.slides ?? {})) {
        const n = Number(k);
        if (!Number.isInteger(n) || n < from || n > to) continue;
        recorded[n] = { segments: Array.isArray(v?.segments) ? v.segments.map(Number) : [], ...(v?.face === true ? { face: true } : {}) };
        // the turns of a dialogue taken on this slide (DIALOGUE), by file name
        const nn = String(n).padStart(2, '0');
        const turns = Array.isArray(v?.turns) ? v.turns.filter((f) => typeof f === 'string' && new RegExp(`^slide-${nn}-\\d{2}-t\\d{1,2}\\.wav$`).test(f)) : [];
        if (turns.length) recorded[n].turns = turns;
        if (mine && Array.isArray(v?.redone)) recorded[n].redone = v.redone.map(Number);
      }
      if (!mine && Array.isArray(prev?.slides) && prev.engine === header.engine && header.voice
        && (prev.voiceId ? prev.voiceId === header.voiceId : prev.voice === header.voice
          || (req2.revoice === true && prev.voice === req2.previousVoice))) {
        prev = withTrackVoice(prev, identity);
        if (prev.format) header.format = prev.format;
        if (req2.revoice === true) {
          header.model = prev.model;
          header.style = prev.style;
        }
      }
      // A folder of your voice recorded before it had a manifest: its other
      // slides are on disk, and a manifest naming only this one would hide
      // them from `decklight video`, which trusts a manifest over the files.
      // They are kept as found, with no record of what was read: unknown.
      if (!Array.isArray(prev?.slides) && mine) {
        const { folderNarration } = await import('../tools/video.mjs');
        prev = folderNarration(dir);
      }
      const deckNow = readDeck();
      const manifest = recorderManifest({
        prev: Array.isArray(prev?.slides) ? prev : null, header, texts: slideTexts(deckNow), range: { from, to }, recorded,
        ...(mine ? { recorder: 'mic', beats: slideBeats(deckNow) } : {}),
      });
      if (!mine) {
        const beats = slideBeats(deckNow);
        for (const n of Object.keys(recorded)) {
          const entry = manifest.slides[n - 1];
          if (entry?.segments?.length > 1 && entry.segments.length === beats[n - 1]?.length) entry.synthBeats = beats[n - 1];
        }
      }
      // A slide recorded again without the camera (or whose beats could not
      // all be filmed): its clips show a face saying what was said before.
      // A beat's clip is only ever filmed, so it goes; the slide's goes when
      // the manifest said it was filmed, never one `decklight lipsync` made.
      // A turn keeps its words as the notes read them now, which is how the
      // joined track tells a take of other words; the turns of a beat not
      // taken this time stand, as long as their files do.
      if (mine && Object.entries(recorded).some(([n, r]) => r.turns || prev?.slides?.[n - 1]?.turns)) {
        const { deckConfig } = await import('./runtime-link.mjs');
        const { deckVoices } = await import('../shared/voice-marks.mjs');
        const { dialogueBeats } = await import('../tools/dialogue-track.mjs');
        const voices = deckVoices(deckConfig(deckNow)?.narration);
        const beatsNow = voices ? dialogueBeats(deckNow, voices[0].id) : [];
        for (const [n, r] of Object.entries(recorded)) {
          const entry = manifest.slides[n - 1];
          if (!entry) continue;
          const fresh = (r.turns ?? []).map((f) => {
            const [, k, t] = /-(\d+)-t(\d+)\.wav$/.exec(f);
            const filmed = existsSync(resolve(dir, f.replace(/\.wav$/, '.mp4')));
            return { file: f, ...(filmed ? { face: true } : {}), words: beatsNow[n - 1]?.[k - 1]?.turns?.[t - 1]?.text ?? null };
          });
          const kept = (prev?.slides?.[n - 1]?.turns ?? [])
            .filter((t) => t?.file && !fresh.some((x) => x.file === t.file) && existsSync(resolve(dir, t.file)));
          const turns = [...kept, ...fresh].sort((a, b) => a.file.localeCompare(b.file));
          if (turns.length) entry.turns = turns;
        }
      }
      if (mine) {
        let names = [];
        try { names = readdirSync(dir); } catch { /* no folder, nothing filmed */ }
        for (const n of Object.keys(recorded)) {
          const entry = manifest.slides[n - 1];
          const { redone } = recorded[n];
          if (redone && entry) {
            // A partial take does not update the script or film of any other line.
            for (const seg of entry.segments ?? []) {
              const k = Number(/-(\d+)\.wav$/.exec(seg.file)[1]);
              if (!redone.includes(k)) entry.beats[k - 1] = prev?.slides?.[n - 1]?.beats?.[k - 1] ?? null;
              if (existsSync(resolve(dir, seg.file.replace(/\.wav$/, '.mp4')))) seg.face = true;
            }
          }
          if (recorded[n].face) continue;
          const nn = String(n).padStart(2, '0');
          const filmed = !!prev?.slides?.[n - 1]?.face;
          for (const f of names) {
            if ((!redone && new RegExp(`^slide-${nn}-\\d+\\.mp4$`).test(f)) || (filmed && f === `slide-${nn}.mp4`)) rmSync(resolve(dir, f), { force: true });
          }
        }
      }
      if (mine && req2.detectGreenScreen === true && !manifest.faceKey) {
        const { detectGreenScreen } = await import('../tools/face-clip.mjs');
        for (const [n, r] of Object.entries(recorded)) {
          if (!r.face) continue;
          const clip = resolve(dir, `slide-${String(n).padStart(2, '0')}.mp4`);
          const key = await detectGreenScreen(clip).catch(() => null);
          if (key) { manifest.faceKey = key; break; }
        }
      }
      try {
        mkdirSync(dir, { recursive: true });
        writeFileAtomic(file, JSON.stringify(manifest, null, 2) + '\n');
        // the script beside each file, as voiceover writes it — `--reuse-text` reads it back
        const texts = slideTexts(readDeck());
        for (const n of Object.keys(recorded)) writeFileSync(resolve(dir, `slide-${String(n).padStart(2, '0')}.txt`), texts[n - 1] ?? '');
      } catch (e) { return json(500, { ok: false, error: oneline(e) }); }
      // Keep take in a voice's own folder rebuilds the joined track's beats
      // for those slides (DIALOGUE), in the background
      const rebuilding = rebuildForTake(want, { from, to });
      return json(200, { ok: true, dir: want, file: 'manifest.json', slides: manifest.slides.filter(Boolean).length, ...(rebuilding ? { dialogue: rebuilding } : {}) });
    }
    if (kind === 'face') {
      const { writeFaceClip, hasFfmpeg } = await import('../tools/face-clip.mjs');
      if (!(await hasFfmpeg())) return json(501, { ok: false, error: 'the face needs ffmpeg to be saved: install it (brew install ffmpeg / apt install ffmpeg)' });
      try {
        mkdirSync(dir, { recursive: true });
        await writeFaceClip({ bytes: Buffer.concat(chunks), out: resolve(dir, name), wav: resolve(dir, `${stem}.wav`) });
      } catch (e) { rmSync(resolve(dir, name), { force: true }); return json(500, { ok: false, error: oneline(e) }); }
      console.log(`  filmed ${want}/${name} (${Math.round(size / 1024)} kB)`);
      return json(200, { ok: true, dir: want, file: name });
    }
    let body = Buffer.concat(chunks);
    // Lip-sync and its audio are one recording (#1244). A sidecar is stamped
    // with the hash of the WAV it was cut from (uploaded just before it), so
    // a reader can tell it from one another take left behind…
    if (kind === 'visemes') {
      try {
        const tl = JSON.parse(body.toString('utf8'));
        const wav = resolve(dir, `${stem}.wav`);
        if (tl && typeof tl === 'object' && existsSync(wav)) {
          const { audioStamp } = await import('../tools/viseme-match.mjs');
          body = Buffer.from(JSON.stringify({ ...tl, audio: audioStamp(readFileSync(wav)) }));
        }
      } catch { /* not JSON: written as sent, and the export will say so */ }
    }
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, name), body);
      // …and new audio takes the old sidecar away with it: when no new one
      // follows (the bridge was down), the character falls back to the voice's
      // loudness and the export remakes it, instead of mouthing the last take.
      if (kind === 'wav') {
        rmSync(resolve(dir, `${stem}.visemes.json`), { force: true });
        // A segment or turn clip belongs to this exact WAV. A fresh film follows the audio.
        if (seg !== null) rmSync(resolve(dir, `${stem}.mp4`), { force: true });
      }
    } catch (e) { return json(500, { ok: false, error: oneline(e) }); }
    console.log(`  recorded ${want}/${name} (${Math.round(size / 1024)} kB)`);
    return json(200, { ok: true, dir: want, file: name });
  }

  // Lip-sync that follows the audio (#1244, SPEC CHARACTER). A track's
  // sidecars are checked against its audio (tools/lipsync-auto.mjs) for the
  // voice card, and remade here in the background — Rhubarb takes minutes on
  // a long slide — after the deck generated a recording the bridge could not
  // cut lip-sync for, or when the card's "Update lip-sync" asks. One job per
  // folder; its progress is in the tracks answer, which the deck polls.
  const lipsyncJobs = new Map();   // track dir, as the deck names it → { total, done, made, error, running }
  async function lipsyncRoute({ url, json }) {
    const want = url.searchParams.get('dir') || 'voiceover';
    const dir = trackDir(want);
    if (!dir) return json(400, { ok: false, error: 'the track folder must sit inside the deck\'s own directory' });
    const job = await startLipsync(dir, want.split(/[/\\]/).filter(Boolean).join('/'));
    return json(200, { ok: true, ...(job ?? { total: 0, done: 0, made: 0, error: null, running: false }) });
  }
  /**
   * Cut the lip-sync `dir` is missing, in the background: the job, or null
   * when it is all there. While one runs it is the answer; `again` has it look
   * once more when it ends, for audio written after it started.
   */
  async function startLipsync(dir, key, { again = false } = {}) {
    const { lipsyncStatus, makeLipsync, haveRhubarb } = await import('../tools/lipsync-auto.mjs');
    const running = lipsyncJobs.get(key);
    if (running?.running) { if (again) running.again = true; return running; }
    const stems = lipsyncStatus(dir).stale.map((st) => st.stem);
    if (!stems.length) { lipsyncJobs.delete(key); return null; }
    // without Rhubarb the files are read from the voice (tools/lipsync.mjs), and the job says which
    const rhubarb = haveRhubarb();
    const job = { total: stems.length, done: 0, made: 0, error: null, running: true, ...(rhubarb ? {} : { fromVoice: true }) };
    lipsyncJobs.set(key, job);
    console.log(`  lip-sync: cutting ${stems.length} file${stems.length === 1 ? '' : 's'} in ${key}/${rhubarb ? ' with Rhubarb' : ', read from the voice'}…`);
    makeLipsync(dir, stems, {
      log: (line) => {
        console.log(line);
        const m = /\[(\d+)\/\d+\]/.exec(line);
        if (m) job.done = Math.max(job.done, Number(m[1]));
      },
    }).then((r) => {
      Object.assign(job, { running: false, made: r.made, error: r.why, done: r.ok ? job.total : job.done });
      console.log(r.ok ? `  lip-sync: ${r.made} file${r.made === 1 ? '' : 's'} made in ${key}/`
        : `  lip-sync: not made in ${key}/ — ${r.why}`);
      if (job.again) startLipsync(dir, key).catch(() => {});
    });
    return job;
  }

  /**
   * A track's lip-sync, for the voice card: of the files the 2D character
   * plays, how many have a sidecar that is missing or another recording's,
   * the first reason, and the job remaking them, if there is one.
   */
  function lipsyncOf(lips, rel) {
    const key = rel.split(/[/\\]/).filter(Boolean).join('/');
    const { stems, stale } = lips.lipsyncStatus(resolve(deckPath, '..', rel));
    const job = lipsyncJobs.get(key);
    return {
      of: stems.length,
      stale: stale.length,
      why: stale[0] ? `${stale[0].stem}: ${stale[0].why}` : null,
      ...(job ? { job: { ...job } } : {}),
    };
  }

  // What tracks already sit next to this deck. The runtime cannot see the
  // filesystem — which is why `segments: true` is opt-in at all — so it
  // cannot know that `voices/rachel` is taken before proposing it. One
  // question, asked when a recorder opens.
  async function tracksRoute({ url, json }) {
    const root2 = resolve(deckPath, '..');
    const seen = [];
    const deck = readDeck();
    // the deck says which character it plays (a viewer may have switched it
    // from what the file configures); only a 2D one mouths a sidecar
    const lips = url?.searchParams?.get('character') === 'viseme'
      ? await import('../tools/lipsync-auto.mjs') : null;
    const texts = slideTexts(deck);
    const prior = priorSlideTexts(deck);
    // the deck in another language beside this one has its own tracks
    // (PRESENTING_VOICE): a folder the deck's config names is always its own
    const family = deckFamily(deckPath);
    const named = new Set(configuredTrackDirs(deck).map((d) => d.replace(/^\.\//, '').replace(/\/+$/, '')));
    const mineToList = (rel) => {
      const key = rel.split(sep).join('/');
      return named.has(key) || ownsTrack(family, key, readManifest(resolve(root2, rel)));
    };
    const look = (rel) => {
      let entries;
      try { entries = readdirSync(resolve(root2, rel), { withFileTypes: true }); } catch { return; }
      const wav = entries.filter((e) => e.isFile() && /^slide-\d+(-\d+(-t\d+)?)?\.(wav|m4a|mp3)$/.test(e.name));
      if (wav.length && mineToList(rel)) {
        let joined = false; let engine = null; let voice = null; let voiceId = null; let model = null; let style = null; let manifest = false; let stale = 0; let mine = false;
        let drift = [];
        let odd = [];
        let realign = null;
        let faces = [];
        let faceKey, faceZoom, faceCrop, faceSpill;
        try {
          const m = JSON.parse(readFileSync(resolve(root2, rel, 'manifest.json'), 'utf8'));
          faceKey = m.faceKey; faceZoom = m.faceZoom; faceCrop = m.faceCrop; faceSpill = m.faceSpill;
          // a joined track is several voices', whatever face is in it: no
          // microphone records into it, and no one engine made it
          joined = isDialogueTrack(m);
          engine = m.engine ?? null; voice = m.voice ?? null; voiceId = m.voiceId ?? null; manifest = true; mine = m.recorder === 'mic';
          // …and the rest of who voiced it, so the V panel re-voices a
          // synthesized track as itself rather than as the live voice (#919)
          model = m.model ?? null; style = m.style ?? null;
          // how many of its slides were voiced from other notes than the deck
          // has now — the export card marks the track with it (#536)
          if (Array.isArray(m.slides)) {
            stale = staleSlides(m, texts, null, prior).stale.length;
            // …and which, and how (#850): the V panel and narrate --check
            // say "the [click] moved" rather than only "different notes"
            drift = trackDrift(m, deck).drift;
            // a joined track is out of step beat by beat, a change of voice included
            if (isDialogueTrack(m)) stale = new Set(dialogueBeatsOut(deck, m).map((d) => d.slide)).size;
            // …and whether those recordings are only in the wrong place (#916):
            // the deck was reordered outside the slide ops, and each one's
            // stored words say which slide it belongs to now
            realign = realignMoves(m, deck, { scripts: trackScripts(resolve(root2, rel)) });
            // …and which slides were filmed with your face (FACE_LAYOUT), so
            // the panel offers to place it only where there is one
            faces = m.slides.map((e, i) => (e?.face || e?.turns?.some((t) => t.face) || e?.segments?.some((s) => s.face) ? i + 1 : null)).filter(Boolean);
            if (faces.length) mine = !joined;
            // …and an engine's clips whose length does not fit their words
            // (#1005): a repeated or dropped phrase, worth a listen
            if (!mine) odd = oddTakes(resolve(root2, rel), engine);
          }
        } catch { /* a folder recorded by hand has no manifest, and needs none */ }
        seen.push({
          dir: rel.split(sep).join('/'),
          files: wav.length,
          // the beats are what let a track pace the builds, so whether it
          // has them is the one fact worth reporting beside the count
          segments: wav.some((e) => /^slide-\d+-\d+\./.test(e.name)),
          // …and which slides have a whole-slide file: the recorder's plan
          // card lists every slide as recorded, missing or out of step
          slides: wav.map((e) => /^slide-(\d+)\.(wav|m4a|mp3)$/.exec(e.name)).filter(Boolean)
            .map((m) => Number(m[1])).sort((a, b) => a - b),
          ext: (wav[0].name.split('.').pop()),
          engine,
          voice,
          voiceId,
          model,
          style,
          manifest,
          mine,
          ...(joined ? { joined } : {}),
          drift,
          odd,
          faces,
          ...(faceKey ? { faceKey } : {}), ...(faceZoom ? { faceZoom } : {}), faceCrop, faceSpill,
          // the clips with no viseme sidecar beside them: what the drawn
          // character needs made before a video can have it (the export card says so)
          nolips: wav.filter((e) => !entries.some((x) => x.name === e.name.replace(/\.[^.]+$/, '.visemes.json'))).length,
          ...(realign?.moves.length ? { realign: { moves: realign.moves, said: realign.said } } : {}),
          // what `decklight video` can render from: a manifest, or a
          // whole-slide file to read off the disk, which is what your own
          // voice leaves (folderNarration). Beats alone render nothing.
          renders: wav.some((e) => /^slide-\d+\./.test(e.name)) || (manifest && wav.some((e) => /^slide-\d+-\d+\./.test(e.name))),
          stale,
          // …and whether the 2D character's lip-sync is this audio's (#1244)
          ...(lips ? { lipsync: lipsyncOf(lips, rel) } : {}),
        });
      }
      return entries;
    };
    for (const e of look('.') ?? []) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
      const kids = look(e.name) ?? [];
      // one more level, because the convention is voices/<voice>
      for (const k of kids) {
        if (k.isDirectory() && !k.name.startsWith('.')) look(`${e.name}${sep}${k.name}`);
      }
    }
    // and whether the character's lip-sync can be made here, which a video
    // export with the character does before its render (PRESENTING_OUTPUT)
    // …and where a new take goes: `voices`, or `voices-fr` for the French of a deck
    return json(200, { ok: true, tracks: seen, root: tracksRoot(family), visemes: visemesWhyNot(), ...dialogueState(deck) });
  }

  /**
   * `POST /deck/edit/narration/realign` — `{ dir }`: move a track's recordings
   * back onto the slides they were recorded from (#916), after a reorder this
   * server did not make (an agent, an editor, a hand-pasted section). The
   * moves are worked out here, from the manifest and the deck as they are
   * now, never taken from the page. One undo entry, the deck unchanged in
   * it, so Z puts the folder back. A rename that would overwrite a file
   * outside the plan refuses the whole realign and says which.
   */
  function realignRoute({ body, json }) {
    const { dir: want } = JSON.parse(body || '{}');
    if (typeof want !== 'string' || !want.trim() || want.length > 200 || /^[/\\]/.test(want)
        || /^[a-zA-Z]:/.test(want) || want.split(/[/\\]/).includes('..')) {
      return json(400, { ok: false, error: 'bad narration folder' });
    }
    const deckDir = dirname(deckPath);
    const rel = want.trim().replace(/^\.\//, '').replace(/\/+$/, '');
    if (!voiceFolders(deckPath, configuredTrackDirs(readDeck())).includes(rel)) {
      return json(404, { ok: false, error: `${rel}/ is not one of this deck's voice folders` });
    }
    let m = null;
    try { m = JSON.parse(readFileSync(resolve(deckDir, rel, 'manifest.json'), 'utf8')); } catch { /* said below */ }
    if (!Array.isArray(m?.slides)) return json(409, { ok: false, error: `${rel}/ has no manifest — nothing records which slide each take was read from` });
    const cur = readDeck();
    const { moves, said } = realignMoves(m, cur, { scripts: trackScripts(resolve(deckDir, rel)) });
    if (!moves.length) return json(200, { ok: true, moved: 0, said: 'every recording is already on its slide', ...history.counts() });
    const plan = planFolder(deckDir, { dir: rel, pairs: moves });
    if (plan.conflicts.length) return json(409, { ok: false, error: `${plan.conflicts[0]} — nothing was moved` });
    if (!planMoves(plan)) return json(200, { ok: true, moved: 0, said: 'every recording is already on its slide', ...history.counts() });
    // the folder first, the undo entry once it has moved: a failed move is put back, and leaves nothing to undo
    try { applyPlans(deckDir, [plan]); } catch (e) { return json(409, { ok: false, error: oneline(e), ...history.counts() }); }
    history.record({ deck: cur, voices: [plan.inverse] });
    console.log(`  narration: ${rel}/ realigned — ${said}`);
    return json(200, { ok: true, moved: moves.filter(([, t]) => t !== null).length, said, ...history.counts() });
  }

  /**
   * `POST /deck/edit/narration/delete` — `{ dir, dry }`: delete a recorded
   * voice. The deck stops listing its folder (one edit, which Z takes back,
   * though only the listing comes back) and the folder goes from the disk
   * with everything in it: the takes, their beats, the footage, the
   * manifest, the lip-sync files. Only one of this deck's own voice folders
   * can go, never the deck's folder or one holding another deck. `dry`
   * answers what would go, `{ files, bytes }`, and touches nothing.
   */
  function deleteVoiceRoute({ body, json }) {
    const { dir: want, dry } = JSON.parse(body || '{}');
    if (typeof want !== 'string' || !want.trim() || want.length > 200 || /^[/\\]/.test(want)
        || /^[a-zA-Z]:/.test(want) || want.split(/[/\\]/).includes('..')) {
      return json(400, { ok: false, error: 'bad narration folder' });
    }
    const deckDir = dirname(deckPath);
    const rel = want.trim().replace(/^\.\//, '').replace(/\/+$/, '');
    const before = readDeck();
    if (!rel || rel === '.' || !voiceFolders(deckPath, configuredTrackDirs(before)).includes(rel)) {
      return json(404, { ok: false, error: `${rel}/ is not one of this deck's voice folders` });
    }
    const abs = resolve(deckDir, rel);
    if (!abs.startsWith(deckDir + sep)) return json(400, { ok: false, error: 'bad narration folder' });
    if (lipsyncJobs.get(rel)?.running) return json(409, { ok: false, error: `lip-sync is being made in ${rel}/: wait for it to finish` });
    // A folder that holds more than this voice is never deleted whole: a deck
    // listing `voices` itself, with another voice's folder inside it, or a
    // folder some other deck lives in
    const inner = voiceFolders(deckPath, configuredTrackDirs(before)).find((d) => d.startsWith(rel + '/'));
    if (inner) return json(409, { ok: false, error: `${rel}/ holds another voice, ${inner}/: nothing was deleted` });
    let files = 0, bytes = 0, deck = null;
    const walk = (at) => {
      for (const e of readdirSync(at, { withFileTypes: true })) {
        const p = resolve(at, e.name);
        if (e.isDirectory()) { walk(p); continue; }
        if (/\.html?$/i.test(e.name)) deck ??= relative(deckDir, p).split(sep).join('/');
        try { const st = statSync(p); if (st.isFile()) { files++; bytes += st.size; } } catch { /* gone meanwhile */ }
      }
    };
    try { walk(abs); } catch (e) { return json(409, { ok: false, error: `${rel}/ could not be read: ${oneline(e)}` }); }
    if (deck) return json(409, { ok: false, error: `${rel}/ holds a page, ${deck}, that is not a recording: nothing was deleted` });
    if (dry) return json(200, { ok: true, dir: rel, files, bytes });
    const next = removeNarrationTrack(before, rel);
    if (next === null) {
      return json(409, { ok: false,
        error: 'this deck builds its config outside the Decklight.init(…) call, so it cannot stop listing the folder: nothing was deleted' });
    }
    const changed = applyEdit(next, before);
    try { rmSync(abs, { recursive: true, force: true }); } catch (e) {
      return json(500, { ok: false, error: `${rel}/ could not be deleted: ${oneline(e)}`, changed, ...history.counts() });
    }
    lipsyncJobs.delete(rel);
    console.log(`  narration: ${rel}/ deleted (${files} file${files === 1 ? '' : 's'})${changed ? ' and no longer listed in the deck' : ''}`);
    return json(200, { ok: true, dir: rel, files, bytes, changed, ...history.counts() });
  }
  // ── the joined track of a dialogue (DIALOGUE) ─────────────────────────────
  // One build at a time per deck, in the background: an AI voice's beats
  // take seconds each. Its progress is in the tracks answer, which the panel
  // polls, the way lip-sync's is.
  let pendingTakes = null;   // slides saved while a previous take is still being joined
  let dialogueJob = null;   // { dir, running, built, missing, error, range }
  const voicesNow = (html) => deckVoices(deckConfig(html)?.narration);
  /** The beats of a joined track out of step with the deck now. */
  function dialogueBeatsOut(html, manifest) {
    const voices = voicesNow(html);
    if (!voices) return [];
    return dialogueDrift({ manifest, html, voices, deckDir: dirname(deckPath), readTrackAt: readTrackFile });
  }
  /** What the panel shows of the joined track: its folder, what is out of step, the build. */
  function dialogueState(html) {
    const voices = voicesNow(html);
    if (!voices) return {};
    const rel = dialogueDir(deckPath);
    const m = readTrackFile(resolve(dirname(deckPath), rel));
    const out = dialogueBeatsOut(html, isDialogueTrack(m) ? m : null);
    const named = configuredTrackDirs(html).map((d) => d.replace(/^\.\//, '').replace(/\/+$/, ''));
    return {
      dialogue: {
        dir: rel, built: isDialogueTrack(m), listed: named.includes(rel),
        out: out.map(({ slide, beat, why, voice, said, was, now }) => ({ slide, beat, why, voice, said, ...(was ? { was, now } : {}) })),
        ...(dialogueJob ? { job: { ...dialogueJob } } : {}),
        ...(lipsyncJobs.has(rel) ? { lipsync: { ...lipsyncJobs.get(rel) } } : {}),
      },
    };
  }
  /** Start (or join) a build of the joined track. Answers the job, or null for a deck with no voices. */
  function startDialogue({ range = null, only = null, force = false, redo = null } = {}) {
    const html = readDeck();
    const voices = voicesNow(html);
    if (!voices) return null;
    if (dialogueJob?.running) return dialogueJob;
    const rel = dialogueDir(deckPath);
    const dir = resolve(dirname(deckPath), rel);
    const job = { dir: rel, running: true, built: 0, missing: [], error: null, ...(range ? { range } : {}), ...(redo ? { redo } : {}) };
    dialogueJob = job;
    console.log(`  dialogue: building ${rel}/${range ? ` (slides ${range.from}-${range.to})` : ''}…`);
    (async () => {
      const { dialogueVoicers } = await import('./narrate-dialogue.mjs');
      const { findEncoder } = await import('../tools/narration-synth.mjs');
      const { voicerFor, close } = await dialogueVoicers({ html, dir, log: () => {} });
      try {
        const r = await buildDialogueTrack({
          html, deckPath, voices, dir, range, only, force, redo, voicerFor, haveFfmpeg: findEncoder() === 'ffmpeg',
          log: (line) => { console.log(line); job.built++; },
        });
        Object.assign(job, { built: r.built, missing: r.missing });
        // the deck plays it: listed once, as any other track (one undo step)
        const before = readDeck();
        if (!configuredTrackDirs(before).map((d) => d.replace(/^\.\//, '').replace(/\/+$/, '')).includes(rel)) {
          const next = upsertNarrationTrack(before, { label: 'Dialogue', dir: rel, ext: 'wav', segments: true });
          if (next) applyEdit(next, before);
        }
        // the beats just built have no lip-sync: cut it, when a character of the deck mouths it
        const { drawsMouth } = await import('../tools/lipsync-auto.mjs');
        if (drawsMouth(html)) await startLipsync(dir, rel, { again: true }).catch((e) => console.log(`  lip-sync: not made — ${oneline(e)}`));
        console.log(`  dialogue: ${r.built} beat${r.built === 1 ? '' : 's'} built in ${rel}/${r.missing.length ? `, ${r.missing.length} with nobody's audio` : ''}`);
      } catch (e) {
        job.error = oneline(e);
        console.log(`  dialogue: not built — ${job.error}`);
      } finally {
        job.running = false;
        close();
        if (pendingTakes) {
          const range = pendingTakes;
          pendingTakes = null;
          startDialogue({ range });
        }
      }
    })();
    return job;
  }
  /** A take kept in the folder of one of the deck's recorded voices rebuilds those slides. */
  function rebuildForTake(want, range) {
    const voices = voicesNow(readDeck());
    const rel = String(want).replace(/^\.\//, '').replace(/\/+$/, '');
    if (!voices?.some((v) => v.dir && v.dir.replace(/^\.\//, '').replace(/\/+$/, '') === rel)) return null;
    if (dialogueJob?.running) {
      pendingTakes = pendingTakes ? { from: Math.min(pendingTakes.from, range.from), to: Math.max(pendingTakes.to, range.to) } : range;
      return dialogueJob;
    }
    return startDialogue({ range });
  }
  /**
   * `POST /deck/edit/narration/dialogue` — `{ from?, to?, only?, force? }`:
   * build the joined track (Save all), only where it is out of step unless
   * `force`. Answers the job; a second call while one runs answers it too.
   * `{ slide, beat, turn? }` says one line of an AI voice again, a fresh take,
   * and leaves every other beat as it is: refused while a build runs, since
   * that one would not redo it.
   */
  function dialogueRoute({ body, json }) {
    const { from, to, only, force, slide, beat, turn } = JSON.parse(body || '{}');
    const range = Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to >= from ? { from, to } : null;
    if (only !== undefined && (typeof only !== 'string' || !/^[a-z][a-z0-9-]*$/.test(only))) return json(400, { ok: false, error: 'bad voice' });
    if (slide !== undefined || beat !== undefined || turn !== undefined) {
      const html = readDeck();
      const voices = voicesNow(html);
      const beats = voices && dialogueBeats(html, voices[0].id)[slide - 1];
      const line = beats?.[beat - 1];
      if (!line || (turn !== undefined && !(line.turns?.[turn - 1]))) return json(409, { ok: false, error: 'the notes have no such line now: reopen Narration' });
      if (!turn && line.turns) return json(400, { ok: false, error: 'say which turn of the beat' });
      const part = lineSource({ line: turn ? line.turns[turn - 1] : line, n: slide, k: beat, count: beats.length, turn, voices, deckDir: dirname(deckPath) });
      if (!part.source?.engine) return json(409, { ok: false, error: 'that line is recorded: record it again' });
      if (dialogueJob?.running) return json(409, { ok: false, error: 'the joined track is being built: try again when it is done' });
      const job = startDialogue({ range: { from: slide, to: slide }, redo: { slide, beat, ...(turn ? { turn } : {}) } });
      return json(200, { ok: true, job: { ...job } });
    }
    const job = startDialogue({ range, only: only ?? null, force: force === true });
    if (!job) return json(409, { ok: false, error: 'this deck lists no voices (narration.voices): it has no joined track' });
    return json(200, { ok: true, job: { ...job } });
  }
  return {
    trackDir,
    dialogueRoute,
    recordRoute,
    lipsyncRoute,
    tracksRoute,
    realignRoute,
    deleteVoiceRoute,
  };
}

/** The recorder's routes, on the route table. */
export function registerRecordingRoutes(routes, { recordRoute, tracksRoute, lipsyncRoute, realignRoute, deleteVoiceRoute, dialogueRoute, trackDir }) {
  routes.set(routeKey(EDIT_ROUTES.postNarrationRecord), recordRoute);
  routes.set(routeKey(EDIT_ROUTES.postNarrationDialogue), dialogueRoute);
  routes.set(routeKey(EDIT_ROUTES.getNarrationFaceKey), async ({ url, json }) => {
    const dir = url.searchParams.get('dir');
    const folder = dir?.trim() && trackDir(dir);
    if (!folder) return json(400, { ok: false, error: 'Choose a track folder beside this deck.' });
    try {
      const crop = url.searchParams.get('crop');
      return json(200, { ok: true, key: await sampleTrackScreen(folder, readManifest(folder), crop ? JSON.parse(crop) : undefined) });
    }
    catch (e) { return json(400, { ok: false, error: e.message }); }
  });
  routes.set(routeKey(EDIT_ROUTES.postNarrationFaceKey), async ({ body, json }) => {
    const { dir, key, zoom, crop, spill } = JSON.parse(body || '{}') ?? {};
    const folder = typeof dir === 'string' && dir.trim() && trackDir(dir);
    if (!folder) return json(400, { ok: false, error: 'Choose a track folder beside this deck.' });
    try { return json(200, { ok: true, ...await updateTrackFace(folder, { key, zoom, crop, spill }) }); }
    catch (e) { return json(400, { ok: false, error: e.message }); }
  });
  routes.set(routeKey(EDIT_ROUTES.getNarrationTracks), tracksRoute);
  routes.set(routeKey(EDIT_ROUTES.postNarrationLipsync), lipsyncRoute);
  routes.set(routeKey(EDIT_ROUTES.postNarrationRealign), realignRoute);
  routes.set(routeKey(EDIT_ROUTES.postNarrationDelete), deleteVoiceRoute);
}
