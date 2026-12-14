// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * The machine-narration core: a deck's notes in, a track's audio and manifest
 * entries out (#555). Every path that synthesizes a track calls THIS —
 * `decklight narrate`, the export that voices a range before rendering it,
 * and whatever refreshes one stale slide later — so a track produced by one of
 * them can be refreshed by another without its format, voice or manifest
 * drifting.
 *
 * It sits BESIDE the identity layer, not over it: tools/narration-manifest.mjs
 * says what a slide's text is and what its hash is, tools/tts-cache.mjs whether
 * anyone has paid for the words. This owns the rest — sentence synthesis
 * through that cache, the ⟨CLICK⟩ beat files, stitching a slide from its beats,
 * encoding into the TRACK's format, and the skip-by-hash that makes a rerun
 * free.
 *
 * The format is the track's. Before this, `voiceover` always wrote m4a, so
 * pointing it at a track the deck's own recorder had made (wav) re-voiced it in
 * piper, wrote m4a beside the wav and rewrote the header — one stale slide
 * could not be refreshed in place. wav is the synthesis intermediate anyway, so
 * a wav track is written directly; only an m4a or mp3 track is encoded.
 *
 * A human voice is out of scope: a microphone is the browser's, and the deck's
 * recorder keeps that path.
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { clipKey, extFor } from './tts-cache.mjs';
import { resolveTtsVoice } from './tts-engines.mjs';
import { checkedSynth, takeLine } from './take-check.mjs';
import { cleanNotes, notesSegments } from './deck-html.mjs';
import { slideNotes, priorSlideTexts, manifestHash, markerPauses, entryMatches, withTrackVoice } from './narration-manifest.mjs';
import { PAUSE_MARK, speechRuns, hasWords, canonMarks, writtenMarks, forEngine, voicedPauses } from '../shared/sentences.mjs';
import { writeFileAtomic } from './atomic-write.mjs';
import { run as runBounded, PROBE_MS, CODEC_MS } from './exec.mjs';

/** The formats a track can be in — what a manifest's `file` names end with. */
export const TRACK_FORMATS = ['wav', 'm4a', 'mp3'];

/** A fresh track's format, as `decklight narrate` has always written it. */
export const DEFAULT_FORMAT = 'm4a';

/** The manifest header's own keys — everything else in a header is carried. */
const HEADER_KEYS = ['engine', 'model', 'voice', 'voiceId', 'style', 'format', 'lang', 'slides'];

/**
 * The format an existing track is in: the extension its slide files carry,
 * or null for a track with nothing in it yet. A track is one format — the
 * first file says which, and a refresh keeps to it.
 */
export function trackFormat(manifest) {
  for (const entry of manifest?.slides ?? []) {
    const ext = entry?.file ? extname(entry.file).slice(1).toLowerCase() : '';
    if (TRACK_FORMATS.includes(ext)) return ext;
  }
  return null;
}

/** A manifest.json in `dir`, or null — absent, unreadable, or the old array form. */
export function readTrack(dir) {
  try {
    const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
    return m && Array.isArray(m.slides) ? m : null;
  } catch { return null; }
}

/**
 * Why a RANGED run into this track would leave it in two voices, or null.
 *
 * A header can describe one voice. A run over slides 3–4 in another engine,
 * voice or model would write their audio and a header naming the new voice —
 * and every slide outside the range would then be "stale" against a header
 * it was never voiced under. Refused rather than resolved: the fix is to voice
 * the whole track, or to put the other voice in its own folder.
 */
export function voiceDrift(prev, { engine, model, voice, voiceId }, { modelIsVoice = true } = {}) {
  if (!prev?.slides?.some(Boolean)) return null;
  const was = [];
  if (prev.engine != null && prev.engine !== engine) was.push(`engine ${prev.engine}`);
  const differentVoice = prev.voiceId && voiceId
    ? prev.voiceId !== voiceId : prev.voice != null && voice != null && prev.voice !== voice;
  if (differentVoice) was.push(`voice ${prev.voice ?? prev.voiceId}`);
  // a header written before `model` was recorded has none to disagree with;
  // and for say/sapi the "model" is only the voice a bridge booted with — the
  // voice that spoke is `voice` — so it has nothing to say about identity
  if (modelIsVoice && prev.model != null && model != null && prev.model !== model) was.push(`model ${prev.model}`);
  return was.length ? was.join(', ') : null;
}

/**
 * A WAV's sample format and its PCM, or null for anything that is not one.
 * The chunks are WALKED rather than a 44-byte header assumed: an engine that
 * writes a LIST chunk before `data` would otherwise have its metadata spliced
 * into the audio as a click.
 */
export function readWav(buf) {
  const b = Buffer.from(buf);
  if (b.length < 12 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') return null;
  let fmt = null;
  for (let at = 12; at + 8 <= b.length;) {
    const id = b.toString('ascii', at, at + 4);
    const body = at + 8;
    let size = b.readUInt32LE(at + 4);
    if (id === 'fmt ' && size >= 16) {
      fmt = { format: b.readUInt16LE(body), channels: b.readUInt16LE(body + 2), rate: b.readUInt32LE(body + 4), bits: b.readUInt16LE(body + 14) };
    }
    if (id === 'data') {
      // a streamed WAV says 0 or 0xFFFFFFFF: its data runs to the end
      if (!size || body + size > b.length) size = b.length - body;
      return fmt ? { ...fmt, data: b.subarray(body, body + size) } : null;
    }
    at = body + size + (size & 1);
  }
  return null;
}

/**
 * WAV clips joined into one, `lead` seconds of silence before the first and
 * `gaps[j]` after clip j — how a ⟨PAUSE⟩ is baked into a take (#560). Null
 * when the clips do not share one sample format, which one engine never does.
 */
export function joinWav(clips, gaps = [], lead = 0) {
  const wavs = clips.map(readWav);
  const f = wavs[0];
  const same = (w) => w && w.format === f.format && w.channels === f.channels && w.rate === f.rate && w.bits === f.bits;
  if (!f || !wavs.every(same)) return null;
  const align = f.channels * (f.bits / 8);
  const silence = (s) => Buffer.alloc(align * Math.round(f.rate * Math.max(0, s || 0)));
  const data = Buffer.concat([silence(lead), ...wavs.flatMap((w, j) => [w.data, silence(gaps[j])])]);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(16, 16); h.writeUInt16LE(f.format, 20); h.writeUInt16LE(f.channels, 22);
  h.writeUInt32LE(f.rate, 24); h.writeUInt32LE(f.rate * align, 28); h.writeUInt16LE(align, 32); h.writeUInt16LE(f.bits, 34);
  h.write('data', 36, 'ascii'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** Which encoder is on this machine: ffmpeg first, then Core Audio's afconvert. */
export function findEncoder(run = runBounded) {
  const have = (bin) => {
    try { run(bin, ['-version'], { stdio: 'ignore', timeout: PROBE_MS }); return true; } catch (e) { return e?.code !== 'ENOENT'; }
  };
  return have('ffmpeg') ? 'ffmpeg' : have('afconvert') ? 'afconvert' : null;
}

/**
 * How one engine's voice says a stretch of notes, for the synthesis core and
 * for the joined track of a dialogue (tools/dialogue-track.mjs): `voiceText`
 * gives the audio of a text, cached under the shared clip key, its ⟨PAUSE⟩
 * holds baked in; `retried` collects the takes sampled again.
 *
 *   tts      an engine (createEngine); picked   resolveTtsVoice's answer
 *   style    the delivery asked for; cache   createTtsCache
 *   dir      where a non-wav run is decoded for joining
 */
export function createVoicer({ tts, picked, style, cache, dir, run = runBounded, log = console.log }) {
  const synthExt = extFor(tts.synth.mimeType ?? 'audio/wav');
  const keyVoice = picked.id ?? picked.request;
  // Every take that was sampled again because its length did not fit its
  // text (#1005), as `slide N: …` lines: the run ends with them, a list of
  // what is worth a listen.
  const retried = [];
  /**
   * `tts.synth`, but a sentence anyone has already paid for is free, and a
   * take whose length does not fit its text is sampled once more first.
   */
  const synth = async (text, where) => {
    const key = clipKey(tts, { voice: keyVoice, style, text });
    const hit = cache.read(key, synthExt);
    if (hit) return { wav: hit, usage: { chars: 0, cost: 0 }, cached: true };
    const out = await checkedSynth(tts, text, { voice: picked.request, style });
    if (out.take) {
      const line = `${where}: ${takeLine(text, out.take)}`;
      retried.push(line);
      log(`  retried ${line}`);
    }
    cache.write(key, out.wav, synthExt);
    return { ...out, cached: false };
  };
  /**
   * A stretch of notes voiced, its ⟨PAUSE⟩ holds (`hold` seconds each) baked
   * in as silence (#560). Without a marker it is exactly `synth`, so a note with none costs
   * and caches as it always has; with one, each run of words between markers
   * is its own clip — no marker ever reaches the engine — and the clips are
   * joined as WAV. `ext` is the format `wav` is in.
   *
   * An engine that cannot act on audio tags (`[whispers]`) is sent the words
   * without them — never the tag read aloud — and a run that was only
   * direction is no clip: its hold joins the one before it. One that CAN
   * (ElevenLabs v3/v4) holds each ⟨PAUSE⟩ itself: it is sent as `[pause]`,
   * in one clip, and nothing is joined.
   */
  const voiceText = async (text, hold, where) => {
    text = tts.audioTags ? voicedPauses(text) : forEngine(tts, text);
    if (!text.includes(PAUSE_MARK)) return { ...(await synth(text, where)), ext: synthExt };
    const { lead: bare, runs: all } = speechRuns(text);
    let lead = bare;
    const runs = [];
    for (const r of all) {
      if (r.text.trim()) runs.push({ ...r });
      else if (runs.length) runs[runs.length - 1].pause += r.pause;
      else lead += r.pause;
    }
    const outs = [];
    for (const r of runs) outs.push(await synth(r.text, where));
    let clips = outs.map((o) => o.wav);
    if (synthExt !== 'wav') {
      clips = clips.map((clip, j) => {
        const src = join(dir, `.pause-${j}.${synthExt}`);
        const dst = join(dir, `.pause-${j}.wav`);
        writeFileSync(src, clip);
        try {
          run('ffmpeg', ['-y', '-i', src, dst], { stdio: 'ignore', timeout: CODEC_MS, why: 'the decoder is stuck on this clip — retry' });
          return readFileSync(dst);
        } finally { rmSync(src, { force: true }); rmSync(dst, { force: true }); }
      });
    }
    const wav = joinWav(clips, runs.map((r) => r.pause * hold), lead * hold);
    if (!wav) throw new Error(`${tts.name} spoke the runs of one note in different sample formats — cannot join them`);
    return {
      wav, ext: 'wav', cached: outs.every((o) => o.cached),
      usage: { cost: outs.reduce((sum, o) => sum + (o.usage?.cost ?? 0), 0) },
    };
  };
  return { voiceText, retried, synthExt };
}

/**
 * Voice `html`'s notes into `dir`.
 *
 *   tts       an engine from tools/tts-engines.mjs `createEngine`
 *   voice, style   what each sentence is asked for with — the header records them
 *   format    'wav' | 'm4a' | 'mp3' — the track's (trackFormat), or a fresh one's
 *   range     { from, to }, 1-based — outside it every entry of `prev` stands
 *   prev      the track's manifest before this run (readTrack), or null
 *   cache     tools/tts-cache.mjs `createTtsCache`
 *   reuseTextFrom   folders whose slide-NN.txt is voiced instead of the notes
 *   keepWav   keep the lossless intermediates of an encoded track (lipsync)
 *
 * Returns `{ manifest, skipped, cost }`. The manifest is also written after
 * every slide, so an interrupted run resumes where it stopped. A slide whose
 * hash still matches and whose file is on disk is kept, whoever made it.
 */
export async function synthesizeSlides({
  html, dir, tts, voice, voiceId, style, format = DEFAULT_FORMAT, range = null, prev = null,
  cache, reuseTextFrom = [], keepWav = false, log = console.log,
  run = runBounded, encoder = undefined, force = false,
}) {
  if (!TRACK_FORMATS.includes(format)) throw new Error(`a track is ${TRACK_FORMATS.join(', ')} — not ${format}`);
  const raw = slideNotes(html);
  // ⟨PAUSE⟩ markers kept (#560): they are baked into the audio, so
  // they are part of the text a slide is hashed over and the script written
  // beside it
  const slides = raw.map((r) => (r ? cleanNotes(r, { marks: true }) : ''));
  const holds = markerPauses(html);
  const span = range ?? { from: 1, to: slides.length };
  const existing = prev?.slides?.some(Boolean) && prev.engine === tts.name;
  if (existing && !voice && !voiceId && !prev.voice && !prev.voiceId) {
    throw new Error(`${dir} has no recorded voice — set it in the voice panel or pass --voice`);
  }
  const picked = await resolveTtsVoice(tts, voice || voiceId
    ? { voice, voiceId } : { voice: existing ? prev.voice : null, voiceId: existing ? prev.voiceId : null });
  const identity = { voice: picked.name, voiceId: picked.id };
  const drift = voiceDrift(prev, {
    engine: tts.name, model: tts.model ?? null, ...identity,
    // Before IDs were stored, the saved name could be an engine alias.
    voice: existing && (!voice || voice === prev.voice) ? prev.voice ?? identity.voice : identity.voice,
  }, {
    modelIsVoice: !tts.modelIsDefaultVoice,
  });
  if (range && drift) {
    throw new Error(`${dir} is voiced in ${drift} — voicing slides ${span.from}–${span.to} in another would leave the `
      + 'track in two voices; voice the whole track, or give the other voice its own folder (-o)');
  }
  const sameVoice = !drift && existing;
  const priorTrack = sameVoice && (range || prev.voice || prev.voiceId) ? withTrackVoice(prev, identity) : null;

  const synthExt = extFor(tts.synth.mimeType ?? 'audio/wav');
  // An encoder is needed only to change what the engine spoke into something
  // else, and to stitch beats together — which the concat demuxer does, so
  // stitching needs ffmpeg specifically.
  const enc = encoder === undefined ? findEncoder(run) : encoder;
  if (format !== synthExt && !enc) {
    throw new Error(`no encoder for a ${format} track — install ffmpeg (apt install ffmpeg / brew install ffmpeg)`);
  }
  if (format === 'mp3' && enc !== 'ffmpeg') throw new Error('an mp3 track needs ffmpeg — install it (brew install ffmpeg)');
  // A hold is baked by joining WAVs; an engine that
  // speaks anything else has its clips decoded first, and only ffmpeg decodes.
  if (synthExt !== 'wav' && enc !== 'ffmpeg' && !tts.audioTags
    && slides.some((t, i) => t.includes(PAUSE_MARK) && i + 1 >= span.from && i + 1 <= span.to)) {
    throw new Error(`[pause] in the notes needs ffmpeg with an engine that speaks ${synthExt} — install it (brew install ffmpeg)`);
  }
  const canSegment = enc === 'ffmpeg';
  if (!canSegment && raw.some((r) => notesSegments(r))) {
    log('  note: [click] segments need ffmpeg to concatenate — narrating each slide whole');
  }
  /** `audio` (in `from`, the synthesis format by default) into `dst` in the track's, or a plain write. */
  const encode = (audio, dst, from = synthExt) => {
    // New audio takes its old lip-sync with it (#1244): a sidecar cut from the
    // last take would have the character mouth that take. `decklight video`
    // remakes what is missing; `decklight narrate <deck> --face` does too.
    rmSync(dst.replace(/\.\w+$/, '.visemes.json'), { force: true });
    if (format === from) { writeFileSync(dst, audio); return; }
    const src = `${dst}.${from}`;
    writeFileSync(src, audio);
    const args = format === 'm4a'
      ? (enc === 'ffmpeg' ? ['-y', '-i', src, '-c:a', 'aac', '-b:a', '128k', dst] : ['-f', 'm4af', '-d', 'aac', src, dst])
      : format === 'mp3' ? ['-y', '-i', src, '-c:a', 'libmp3lame', '-b:a', '128k', dst]
        : ['-y', '-i', src, dst];
    run(enc, args, { stdio: 'ignore', timeout: CODEC_MS, why: 'the encoder is stuck on this file — check it plays, then retry' });
    // keep the lossless intermediate beside it, named as it always was
    if (keepWav && from === 'wav') writeFileSync(dst.replace(/\.\w+$/, '.wav'), audio);
    rmSync(src, { force: true });
  };

  const keyVoice = picked.id ?? picked.request;
  const { voiceText, retried } = createVoicer({ tts, picked, style, cache, dir, run, log });
  // Match the hash to the header the freshness checker will read. An existing
  // track keeps its synthesis format, which is the format its hashes include.
  const headerFormat = existing ? prev.format : synthExt === 'wav' ? undefined : synthExt;
  // The language the engine is told (tts.lang), kept like the format: a track
  // recorded before a deck's language reached the voice keeps a header
  // without one, or its untouched slides would all read as stale.
  const headerLang = existing ? prev.lang : tts.lang;
  const header = {
    engine: tts.name, model: tts.model ?? null, voice: identity.voice, style,
    ...(identity.voiceId ? { voiceId: identity.voiceId } : {}),
    ...(headerFormat ? { format: headerFormat } : {}),
    ...(headerLang ? { lang: headerLang } : {}),
  };
  const slideHash = (text) => manifestHash(header, text);
  const clipHash = (text) => clipKey(tts, { voice: keyVoice, style, text }).slice(0, 16);
  // Before the header stored voice IDs, some takes used the voice name's clip key.
  const nameHash = (text) => clipKey(tts, { voice: picked.name, style, text }).slice(0, 16);
  const sameStyle = sameVoice && manifestHash(prev, '') === manifestHash({ ...prev, style }, '');
  // A slide the DECK's recorder voiced was stamped over the file's old reading
  // of the notes, before entities were decoded; it spoke the decoded words all
  // along, so a stamp matching that reading still vouches for them.
  const oldReading = prev?.recorder === 'deck' ? priorSlideTexts(html) : [];

  // Whatever else the header carried (the recorder's `recorder: 'deck'`) is
  // the track's, and a refresh of it keeps it.
  const extras = Object.fromEntries(Object.entries(prev ?? {}).filter(([k]) => !HEADER_KEYS.includes(k)));
  const manifestOf = (entries) => ({ ...extras, ...header, slides: entries });
  const save = (entries) => writeFileAtomic(join(dir, 'manifest.json'), JSON.stringify(manifestOf(entries), null, 1));

  const plan = slides.map((slide, i) => {
    const n = String(i + 1).padStart(2, '0');
    // Outside the range the track's own entry stands, segments and all: a
    // ranged run is a surgical redo, the promise `decklight narrate --mic --slides`
    // makes, and the video rendered from this folder still finds the rest.
    if (i + 1 < span.from || i + 1 > span.to) return { entry: priorTrack?.slides?.[i] ?? null };
    // no words — or nothing but ⟨PAUSE⟩ and audio tags: direction with nothing to direct
    if (!hasWords(slide)) return { entry: null };
    const txt = join(dir, `slide-${n}.txt`);
    // reused text: a second take (another engine or voice) narrates the SAME
    // words, not a re-roll
    const prior = reuseTextFrom.map((d) => join(d, `slide-${n}.txt`)).find((f) => existsSync(f));
    const text = prior ? canonMarks(readFileSync(prior, 'utf8')).replace(/\s+/g, ' ').trim() : slide;
    const file = `slide-${n}.${format}`;
    const hash = slideHash(text);

    // Unchanged: the audio on disk is still these words in this voice. The
    // file checked is the one the ENTRY names — a slide another producer wrote
    // (the deck's recorder) is kept as it is, never re-voiced to rename it.
    // A file in another format is not kept: a track is one format, and a run
    // asked for another (`--format`) is converting it.
    const was = prev?.slides?.[i];
    const kept = !force && was?.file && extname(was.file) === `.${format}`
      && (was.hash === hash || was.hash === clipHash(text) || (sameVoice && was.hash === nameHash(text))
        || (sameVoice && sameStyle && was.hash && (prev.voice || prev.voiceId)
          && (entryMatches(prev, was, text) || (oldReading[i] && entryMatches(prev, was, oldReading[i])))))
      && existsSync(join(dir, was.file));
    return { n, txt, prior, text, file, hash, was, kept };
  });
  log(`  voice work: ${plan.filter((slide) => slide.txt && !slide.kept).length} slides to synthesize`);

  mkdirSync(dir, { recursive: true });
  let skipped = 0;
  let cost = 0;
  const entries = plan.map((slide, i) => (slide.txt ? priorTrack?.slides?.[i] ?? null : slide.entry));
  for (const [i, slide] of plan.entries()) {
    const { n, txt, prior, text, file, hash, was, kept } = slide;
    if (!txt) continue;
    writeFileSync(txt, writtenMarks(text));   // read back through canonMarks: the hash is of `text`
    entries[i] = { file, hash };
    if (kept) {
      entries[i] = { ...was, hash };
      delete entries[i].hashVoice;
      // Carry the segments across only while they are still on disk — the
      // manifest is the one thing that knows they are there.
      if (!was.segments?.every((sg) => existsSync(join(dir, sg.file)))) delete entries[i].segments;
      skipped++;
      log(`  slide ${n}: unchanged — kept${entries[i].segments ? ` (${entries[i].segments.length} segments)` : ''}`);
      continue;
    }

    // A segmented slide is synthesized beat by beat and the slide's file is
    // CONCATENATED from the beats — one synthesis, both shapes; TTS is billed
    // per character. Reused text is one script, so it goes whole.
    const segs = prior || !canSegment ? null : notesSegments(raw[i], { marks: true });
    let slideCost = 0;
    let cachedBeats = 0;
    if (segs) {
      const parts = [];
      for (let k = 0; k < segs.length; k++) {
        const kk = String(k + 1).padStart(2, '0');
        const beat = `slide-${n}-${kk}.${format}`;
        const out = await voiceText(segs[k], holds[i], `slide ${i + 1} beat ${k + 1}`);
        if (out.cached) cachedBeats++;
        // the beat's own words beside its audio — tools/lipsync.mjs hands this
        // to Rhubarb as the dialog hint for that beat
        writeFileSync(join(dir, `slide-${n}-${kk}.txt`), writtenMarks(segs[k]));
        slideCost += out.usage?.cost ?? 0;
        encode(out.wav, join(dir, beat), out.ext);
        parts.push(beat);
      }
      const list = join(dir, `slide-${n}.concat`);
      writeFileSync(list, `${parts.map((p) => `file '${join(dir, p).replaceAll("'", "'\\''")}'`).join('\n')}\n`);
      rmSync(join(dir, `slide-${n}.visemes.json`), { force: true });   // the slide's audio is new too
      run('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', join(dir, file)], { stdio: 'ignore' });
      rmSync(list, { force: true });
      entries[i].segments = parts.map((p) => ({ file: p }));
    } else {
      const out = await voiceText(text, holds[i], `slide ${i + 1}`);
      if (out.cached) cachedBeats++;
      slideCost = out.usage?.cost ?? 0;
      encode(out.wav, join(dir, file), out.ext);
    }
    cost += slideCost;
    // "cached" is worth a word: on a paid engine it is the difference between
    // a rerun that costs nothing and one that quietly re-bills the deck
    const cacheNote = cachedBeats ? ` · ${segs ? `${cachedBeats}/${segs.length} ` : ''}cached` : '';
    log(`  slide ${n}: ${text.length} chars → ${file}`
      + `${segs ? ` (${segs.length} [click] segments)` : ''}${cacheNote}${slideCost ? ` · ~$${slideCost.toFixed(4)}` : ''}`);
    save(entries);   // crash-safe: an interrupted run resumes from here
  }
  save(entries);
  return { manifest: manifestOf(entries), skipped, cost, retried };
}

/** The notes and range summary `decklight narrate` prints. */
export function planLine(name, html, range, ranged) {
  const texts = slideNotes(html).map((r) => (r ? cleanNotes(r) : ''));
  const span = range ?? { from: 1, to: texts.length };
  const toVoice = texts.filter((s, i) => s && i + 1 >= span.from && i + 1 <= span.to).length;
  return `${name}: ${texts.length} slides, ${texts.filter(Boolean).length} with notes`
    + `${!ranged ? '' : span.from === span.to ? ` — voicing slide ${span.from} only` : ` — voicing slides ${span.from}–${span.to} only`}`
    + ` · ${toVoice} to voice`;
}
