// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The ElevenLabs engine. Everything here is exercised against an injected
// fetch, so the whole engine — roster shaping, voice resolution, the WAV
// wrapping, the retry — is testable without a key, a network, or an account.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  KEY_ENV, DEFAULT_MODEL, V3_MODEL, STABILITY_PRESETS, SHORT_TEXT, FORMATS,
  apiKey, shapeVoices, pickVoice, shortName, synthError, createSynth, styleTag, cutTag, cueFor, MAX_TAG_LEN,
  voiceLangs, shapeLibrary,
} from '../tools/elevenlabs-tts.mjs';
import { TONES, cutNote } from '../shared/tone-cue.mjs';
import { createEngine, ENGINES, resolveTtsVoice } from '../tools/tts-engines.mjs';
import { suggestEngine } from '../tools/tts-setup.mjs';
import { planServices } from '../cli/open.mjs';

const VOICES = {
  voices: [
    { voice_id: 'p1', name: 'Rachel', category: 'premade', labels: { description: 'calm' } },
    { voice_id: 'c1', name: 'Gilles', category: 'cloned' },
    { voice_id: 'p2', name: 'Adam', category: 'premade', labels: { accent: 'american' } },
    { voice_id: 'pro1', name: 'Studio Read', category: 'professional' },
  ],
};

/** A fetch that answers the two endpoints from a script, and records calls. */
function fakeFetch({ voices = VOICES, audio = Buffer.from('pcmpcmpcm'), fail = null } = {}) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/voices')) {
      return { ok: true, json: async () => voices };
    }
    if (fail) {
      const { status, body } = fail;
      fail = fail.once ? null : fail;
      return { ok: false, status, text: async () => body };
    }
    return { ok: true, arrayBuffer: async () => audio.buffer.slice(audio.byteOffset, audio.byteOffset + audio.length) };
  };
  f.calls = calls;
  return f;
}

// ── the roster: yours first ────────────────────────────────────────────────

test('the account roster puts YOUR voices above the stock ones', () => {
  const shaped = shapeVoices(VOICES);
  assert.deepEqual(shaped.map((v) => v.name), ['Gilles', 'Studio Read', 'Rachel', 'Adam'],
    'cloned, then professional, then premade — the reason to pick this engine goes first');
  assert.equal(shaped[0].flavor, 'cloned', 'and it says so, so it is findable at a glance');
});

test('a premade voice borrows its flavor from the labels, never the bare category', () => {
  const byName = Object.fromEntries(shapeVoices(VOICES).map((v) => [v.name, v.flavor]));
  assert.equal(byName.Rachel, 'calm');
  assert.equal(byName.Adam, 'american', 'no description — the accent is the next best word');
});

test('voices without an id are dropped, and an empty answer is empty, not a crash', () => {
  assert.deepEqual(shapeVoices({ voices: [{ name: 'ghost' }] }), []);
  assert.deepEqual(shapeVoices({}), []);
  assert.deepEqual(shapeVoices(null), []);
});

test('a nameless voice falls back to its id rather than rendering as blank', () => {
  assert.equal(shapeVoices({ voices: [{ voice_id: 'x9' }] })[0].name, 'x9');
});

// ── picking one ────────────────────────────────────────────────────────────

test('the player sends a name; an id pasted from the dashboard works too', () => {
  const r = shapeVoices(VOICES);
  assert.equal(pickVoice(r, 'Gilles').id, 'c1');
  assert.equal(pickVoice(r, 'gilles').id, 'c1', 'case came from a text field');
  assert.equal(pickVoice(r, ' Studio  Read ').id, 'pro1', 'and so did the spacing');
  assert.equal(pickVoice(r, 'p2').id, 'p2', 'a raw voice_id needs no lookup');
});

test('the name before the tagline is the voice\'s name too, when exactly one voice answers to it', () => {
  const r = shapeVoices({ voices: [
    ...VOICES.voices,
    { voice_id: 'p3', name: 'Chris - Charming, Down-to-Earth', category: 'premade' },
    { voice_id: 'p4', name: 'Brian - Deep, Resonant and Comforting', category: 'premade' },
  ] });
  assert.equal(pickVoice(r, 'Chris').id, 'p3', 'nobody types the tagline');
  assert.equal(pickVoice(r, 'chris').id, 'p3');
  assert.equal(pickVoice(r, 'Chris - Charming, Down-to-Earth').id, 'p3', 'the full name still wins outright');
  assert.equal(shortName('Brian - Deep, Resonant and Comforting'), 'Brian');
  assert.equal(shortName('Studio Read'), 'Studio Read', 'no tagline, no change');
  // a cloned Chris beside the premade one: nobody's guess to make
  const two = shapeVoices({ voices: [...r.map((v) => ({ voice_id: v.id, name: v.name, category: 'premade' })), { voice_id: 'c2', name: 'Chris - my clone', category: 'cloned' }] });
  assert.equal(pickVoice(two, 'Chris'), null);
  assert.equal(pickVoice(two, 'Chris - my clone').id, 'c2');
});

test('no voice asked for means the first one — which is yours', () => {
  assert.equal(pickVoice(shapeVoices(VOICES), undefined).name, 'Gilles');
  assert.equal(pickVoice([], 'Gilles'), null);
  assert.equal(pickVoice(shapeVoices(VOICES), 'Nobody'), null);
});

// ── errors that name the way out ───────────────────────────────────────────

test('a rejected key names the environment variable to fix', () => {
  assert.match(synthError(401, 'unauthorized'), new RegExp(`\\$${KEY_ENV}`));
  assert.match(synthError(403, 'forbidden'), new RegExp(`\\$${KEY_ENV}`));
});

test('PCM refused by the plan is translated — nobody would guess what it means', () => {
  const msg = synthError(422, '{"detail":"output_format pcm_24000 requires a paid subscription"}');
  assert.match(msg, /--tts-format mp3/);
  assert.match(msg, /Save with the deck and the lip-sync bridge/, 'and what mp3 costs you');
  // the same body under mp3 is not that error, so it must not claim to be
  assert.doesNotMatch(synthError(422, 'output_format bad', { format: 'mp3' }), /--tts-format mp3/);
});

test('a rate limit says what is bursty about narration', () => {
  assert.match(synthError(429, ''), /429/);
  assert.match(synthError(429, ''), /lookahead/);
});

// ── the synth ──────────────────────────────────────────────────────────────

test('a key is required, and the message says where to make one', () => {
  assert.throws(() => createSynth({ key: null }), new RegExp(`\\$${KEY_ENV}`));
  assert.throws(() => createSynth({ key: null }), /elevenlabs\.io/);
});

test('an unknown format is refused up front, not at the first sentence', () => {
  assert.throws(() => createSynth({ key: 'k', format: 'flac' }), /use pcm or mp3/);
  assert.deepEqual(FORMATS, ['pcm', 'mp3']);
});

test('pcm comes back as a real WAV — a header the recorder can read', async () => {
  const fetchImpl = fakeFetch({ audio: Buffer.alloc(100, 7) });
  const { synth } = createSynth({ key: 'k', fetchImpl });
  const { wav, usage } = await synth('hello', { voice: 'Gilles' });

  assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
  assert.equal(wav.subarray(8, 12).toString(), 'WAVE');
  assert.equal(wav.readUInt32LE(4) + 8, wav.length, 'the declared length is the real one');
  assert.equal(wav.readUInt32LE(24), 24000, '24 kHz, matching the other engines');
  assert.equal(wav.length, 144, '44-byte header + 100 bytes of samples');
  assert.equal(usage.chars, 5);
  assert.equal(usage.cost, 0, 'no invented dollar figure — the plan rate is not visible');
  assert.match(usage.note, /5 chars · Gilles/);
});

test('mp3 is passed through untouched — it is already a container', async () => {
  const fetchImpl = fakeFetch({ audio: Buffer.from('ID3mp3body') });
  const { synth } = createSynth({ key: 'k', format: 'mp3', fetchImpl });
  const { wav } = await synth('hello', {});
  assert.equal(wav.toString(), 'ID3mp3body');
  assert.equal(synth.mimeType, 'audio/mpeg', 'so the bridge does not label mp3 as audio/wav');
});

// ── v3 audio tags — style as a short bracketed cue, v3 only ────────────────

test('styleTag wraps plain text, keeps a well-formed cue verbatim, and drops a second one', () => {
  assert.equal(styleTag('excited'), '[excited]', 'someone who does not know v3 syntax still gets a cue');
  assert.equal(styleTag('[whispers]'), '[whispers]', 'someone who already knows it gets exactly that');
  assert.equal(styleTag('[whispers] [also excited]'), '[whispers]', 'only the first cue — a second is not invited');
  assert.equal(styleTag(''), '', 'nothing to say is not a tag');
  assert.equal(styleTag(null), '');
  assert.equal(styleTag('   '), '', 'whitespace is nothing, not a cue');
});

test('a persona too long to be a cue is cut back, not spoken', () => {
  const long = 'a'.repeat(80);
  const tag = styleTag(long, 10);
  assert.equal(tag, `[${'a'.repeat(10)}]`, 'one word longer than the cap has no boundary: cut there');
});

test('a long tone is cut at a word, and a dangling comma or connective goes with it (#1005)', () => {
  const r = cutTag('Read in a calm, low voice, like a friendly narrator of nature films');
  assert.deepEqual(r, { tag: '[Read in a calm, low voice]', cut: true }, '"like a f" was the old slice');
  assert.equal(styleTag('Speak like a pirate captain who is very angry today'), '[Speak like a pirate captain]');
  assert.deepEqual(cutTag('whispers'), { tag: '[whispers]', cut: false });
  // exactly at the cap is whole, not cut
  assert.deepEqual(cutTag('x'.repeat(MAX_TAG_LEN)), { tag: `[${'x'.repeat(MAX_TAG_LEN)}]`, cut: false });
});

test('every built-in tone reaches ElevenLabs whole, and its Gemini directive goes as its cue (#1005)', () => {
  for (const [label, directive, cue] of TONES) {
    assert.ok(cue.length <= MAX_TAG_LEN, `${label}: its cue fits a tag`);
    assert.ok(directive.length > MAX_TAG_LEN, `${label}: its directive would not`);
    assert.equal(cueFor(directive), cue);
    assert.deepEqual(cutTag(directive), { tag: `[${cue}]`, cut: false }, `${label}: the directive is sent as the cue, not cut`);
  }
  assert.equal(cueFor('in a hushed voice'), 'in a hushed voice', 'a tone of your own is itself');
  assert.equal(new Set(TONES.map(([label]) => label)).size, TONES.length, 'no two tones share a name');
  assert.deepEqual([...new Set(TONES.map((t) => t[3]))], ['presenting', 'moods', 'for a laugh'],
    'ways to present first, then moods, then the ones for a laugh, each group together (#1006)');
});

test('the cut is said in one line, and nothing is said for a tone that fits', () => {
  assert.equal(cutNote('warmly'), null);
  assert.equal(cutNote(TONES[0][1]), null, 'a built-in directive is sent as its cue');
  assert.equal(cutNote('Read in a calm, low voice, like a friendly narrator of nature films'),
    'cut to [Read in a calm, low voice] for ElevenLabs — tones here are short cues');
});

test('the warm directive goes out as its cue, not as "[Read in a warm, welcoming tone, like a f]" (#1005)', async () => {
  const fetchImpl = fakeFetch();
  const { synth } = createSynth({ key: 'k', model: DEFAULT_MODEL, fetchImpl });
  await synth('You ask, it answers.', { voice: 'Gilles', style: TONES[0][1] });
  const post = fetchImpl.calls.find((c) => c.init.method === 'POST');
  assert.equal(JSON.parse(post.init.body).text, '[warmly, like a seasoned engineer] You ask, it answers.');
});

test('a tag is prepended to the text and billed as part of what was sent — v3 only', async () => {
  const fetchImpl = fakeFetch();
  const { synth } = createSynth({ key: 'k', model: V3_MODEL, fetchImpl });
  const { usage } = await synth('Hello there.', { voice: 'Gilles', style: 'excited' });

  const post = fetchImpl.calls.find((c) => c.init.method === 'POST');
  assert.equal(JSON.parse(post.init.body).text, '[excited] Hello there.');
  assert.equal(usage.chars, '[excited] Hello there.'.length, 'billed on what actually went out');
  assert.match(usage.note, /\[excited\]/, 'the per-sentence line shows the cue it sent');
});

test('a style is never sent to a model with no audio tags — the brackets would just be read aloud', async () => {
  const fetchImpl = fakeFetch();
  const { synth } = createSynth({ key: 'k', model: 'eleven_multilingual_v2', fetchImpl });
  const { usage } = await synth('Hello there.', { voice: 'Gilles', style: 'excited' });

  const post = fetchImpl.calls.find((c) => c.init.method === 'POST');
  assert.equal(JSON.parse(post.init.body).text, 'Hello there.', 'unchanged — no tag riding along');
  assert.equal(usage.chars, 'Hello there.'.length);
  assert.doesNotMatch(usage.note, /\[/, 'nothing bracketed in the report either');
});

test('no style at all sends the sentence untouched, even on v3', async () => {
  const fetchImpl = fakeFetch();
  const { synth } = createSynth({ key: 'k', model: V3_MODEL, fetchImpl });
  await synth('Hello there.', { voice: 'Gilles' });
  const post = fetchImpl.calls.find((c) => c.init.method === 'POST');
  assert.equal(JSON.parse(post.init.body).text, 'Hello there.');
});

// ── stability presets — a v3/v4 knob, refused elsewhere ────────────────────

test('a stability preset maps to its documented number and rides in voice_settings', async () => {
  const fetchImpl = fakeFetch();
  const { synth } = createSynth({ key: 'k', model: V3_MODEL, stability: 'creative', fetchImpl });
  await synth('hi', { voice: 'Gilles' });
  const post = fetchImpl.calls.find((c) => c.init.method === 'POST');
  assert.equal(JSON.parse(post.init.body).voice_settings.stability, STABILITY_PRESETS.creative);
  assert.equal(STABILITY_PRESETS.creative, 0);
  assert.equal(STABILITY_PRESETS.natural, 0.5);
  assert.equal(STABILITY_PRESETS.robust, 1);
});

const LONG = 'This sentence runs long enough that the account\'s own voice settings are left alone.';

test('unasked, no voice_settings is sent for an ordinary sentence — the account setting is left alone', async () => {
  const fetchImpl = fakeFetch();
  const { synth } = createSynth({ key: 'k', model: V3_MODEL, fetchImpl });
  await synth(LONG, { voice: 'Gilles' });
  const post = fetchImpl.calls.find((c) => c.init.method === 'POST');
  assert.equal(JSON.parse(post.init.body).voice_settings, undefined);
});

test('a short sentence on a tag model goes at robust, unless a stability was chosen (#1005)', async () => {
  const sent = async (opts, text) => {
    const fetchImpl = fakeFetch();
    const { synth } = createSynth({ key: 'k', fetchImpl, ...opts });
    const { usage } = await synth(text, { voice: 'Gilles' });
    return { body: JSON.parse(fetchImpl.calls.find((c) => c.init.method === 'POST').init.body), usage };
  };
  const short = await sent({}, 'You ask, it answers.');
  assert.equal(short.body.voice_settings.stability, STABILITY_PRESETS.robust, 'the default v4 model, a short sentence');
  assert.match(short.usage.note, /robust \(short\)/, 'the bridge line says why');
  assert.equal((await sent({}, 'x'.repeat(SHORT_TEXT))).body.voice_settings, undefined, 'at the threshold it is ordinary');
  assert.equal((await sent({ stability: 'creative' }, 'You ask.')).body.voice_settings.stability, 0, 'a chosen position holds for every sentence');
  assert.equal((await sent({ model: 'eleven_multilingual_v2' }, 'You ask.')).body.voice_settings, undefined, 'no slider, nothing sent');
});

test('--tts-stability is taken by v4 as well as v3', () => {
  for (const model of ['eleven_v3', 'eleven_v4', 'eleven_v4_turbo']) {
    assert.doesNotThrow(() => createSynth({ key: 'k', model, stability: 'natural' }));
  }
});

test('a stability preset asked of a model with no such slider is refused up front', () => {
  assert.throws(
    () => createSynth({ key: 'k', model: 'eleven_multilingual_v2', stability: 'creative' }),
    /--tts-stability is a v3\/v4 feature/,
  );
});

test('an unknown stability name is refused, not silently rounded to the nearest preset', () => {
  assert.throws(
    () => createSynth({ key: 'k', model: V3_MODEL, stability: 'chill' }),
    /unknown --tts-stability 'chill'/,
  );
});

test('the request carries the key, the model and the resolved voice id', async () => {
  const fetchImpl = fakeFetch();
  const { synth } = createSynth({ key: 'sk-abc', fetchImpl });
  await synth('hi', { voice: 'Gilles' });

  const post = fetchImpl.calls.find((c) => c.init.method === 'POST');
  assert.match(post.url, /\/text-to-speech\/c1\?/, 'the NAME resolved to the id');
  assert.match(post.url, /output_format=pcm_24000/);
  assert.equal(post.init.headers['xi-api-key'], 'sk-abc');
  assert.equal(JSON.parse(post.init.body).model_id, DEFAULT_MODEL);
});

test('the roster is fetched once and shared by every synth', async () => {
  const fetchImpl = fakeFetch();
  const { synth, listVoices } = createSynth({ key: 'k', fetchImpl });
  await Promise.all([synth('a', {}), synth('b', {}), listVoices()]);
  assert.equal(fetchImpl.calls.filter((c) => c.url.endsWith('/voices')).length, 1);
});

test('recording resolves the live roster before synthesis, even after the saved voice is removed', async () => {
  const voices = { voices: [...VOICES.voices] };
  const fetchImpl = fakeFetch({ voices });
  const tts = { name: 'elevenlabs', ...createSynth({ key: 'k', fetchImpl }) };
  const picked = await resolveTtsVoice(tts);
  assert.deepEqual([picked.name, picked.id, picked.request], ['Gilles', 'c1', 'c1']);
  voices.voices = voices.voices.filter((v) => v.voice_id !== 'c1');
  await assert.rejects(resolveTtsVoice(tts, { voice: picked.name, voiceId: picked.id, refresh: true }), /Voice “Gilles” is unavailable/);
  assert.equal(fetchImpl.calls.filter((call) => call.url.endsWith('/voices')).length, 2);
  assert.ok(fetchImpl.calls.every((call) => call.init.method !== 'POST'));
});

test('a voice this key cannot speak is refused by name, listing the ones it can', async () => {
  const { synth } = createSynth({ key: 'k', fetchImpl: fakeFetch() });
  await assert.rejects(synth('hi', { voice: 'Alnilam' }), /no ElevenLabs voice named "Alnilam"/);
  await assert.rejects(synth('hi', { voice: 'Alnilam' }), /Gilles/);
});

test('a 429 is retried; a 4xx that retrying cannot fix is not', async () => {
  const transient = fakeFetch({ fail: { status: 429, body: 'slow down', once: true } });
  const { synth } = createSynth({ key: 'k', fetchImpl: transient });
  const { wav } = await synth('hi', {});
  assert.ok(wav.length > 44, 'the retry got audio');

  const permanent = fakeFetch({ fail: { status: 401, body: 'bad key' } });
  const bad = createSynth({ key: 'k', fetchImpl: permanent });
  await assert.rejects(bad.synth('hi', {}), new RegExp(`\\$${KEY_ENV}`));
  assert.equal(permanent.calls.filter((c) => c.init.method === 'POST').length, 1, 'not retried');
});

// ── how the rest of decklight sees it ──────────────────────────────────────

test('createEngine hands back the shape every engine has', () => {
  assert.ok(ENGINES.includes('elevenlabs'));
  const e = createEngine({ engine: 'elevenlabs', env: { [KEY_ENV]: 'k' } });
  assert.equal(e.name, 'elevenlabs');
  assert.equal(e.model, DEFAULT_MODEL);
  assert.equal(e.needsProject, false, 'no GCP project — a key is the whole prerequisite');
  assert.equal(DEFAULT_MODEL, 'eleven_v4_turbo', 'v4 turbo by default: it reads [whispers]-style tags and answers soonest');
  assert.equal(e.stylable, true, 'v4 is told HOW to say it by a tag, so the picker offers tones');
  assert.equal(e.audioTags, true, 'and tags written in the notes are sent, not taken out');
  assert.equal(e.caveat, undefined, 'v4 has none of v3\'s trade-offs to name');
  assert.deepEqual(e.voices, [], 'the roster belongs to the account, so it is fetched');
  assert.equal(typeof e.listVoices, 'function');
});

test('the tag models alone report stylable and audioTags — the tone step follows the model, not the engine name', () => {
  const v3 = createEngine({ engine: 'elevenlabs', model: V3_MODEL, env: { [KEY_ENV]: 'k' } });
  assert.equal(v3.stylable, true);
  assert.match(v3.caveat, /eleven_v3/, 'the trade-offs are named, ready for the startup line');
  assert.match(v3.caveat, /250 characters/);

  assert.equal(v3.audioTags, true);
  for (const model of ['eleven_v4', 'eleven_v4_turbo']) {
    const v4 = createEngine({ engine: 'elevenlabs', model, env: { [KEY_ENV]: 'k' } });
    assert.equal(v4.stylable, true, model);
    assert.equal(v4.audioTags, true, model);
  }

  const v2 = createEngine({ engine: 'elevenlabs', model: 'eleven_multilingual_v2', env: { [KEY_ENV]: 'k' } });
  assert.equal(v2.stylable, false);
  assert.equal(v2.audioTags, false, 'a tag would be read aloud, so it is taken out');
  assert.equal(v2.caveat, undefined);
});

test('the key is read from the environment, and only from there', () => {
  assert.equal(apiKey({ [KEY_ENV]: '  sk-x  ' }), 'sk-x');
  assert.equal(apiKey({}), null);
  assert.equal(apiKey({ [KEY_ENV]: '   ' }), null, 'an empty export is not a key');
  assert.throws(() => createEngine({ engine: 'elevenlabs', env: {} }), new RegExp(`\\$${KEY_ENV}`));
});

test('a key in the environment is the strongest hint about which engine to suggest', () => {
  const hasPiper = () => true;
  assert.equal(suggestEngine({ hasBin: hasPiper, env: { [KEY_ENV]: 'k' }, project: 'p' }), 'elevenlabs');
  assert.equal(suggestEngine({ hasBin: hasPiper, env: {} }), 'piper', 'unchanged without one');
});

test('dev starts the bridge only when the key is there, and says where to get one', () => {
  const plan = (env) => planServices({ args: ['deck.html', '--tts-engine', 'elevenlabs'], env, hasBin: () => false });

  const without = plan({});
  assert.equal(without.run.find((s) => s.name === 'tts'), undefined);
  const why = without.skip.find((s) => s.name === 'voice').why;
  assert.match(why, new RegExp(`\\$${KEY_ENV}`));
  assert.match(why, /elevenlabs\.io/);

  const with_ = plan({ [KEY_ENV]: 'sk-x' });
  const tts = with_.run.find((s) => s.name === 'tts');
  assert.deepEqual(tts.args, ['tts', '--port', '8787', '--engine', 'elevenlabs'],
    'no --project: this engine has none, and passing an empty one would be a lie');
});

test('format, model and stability are saved settings: decklight <deck> passes none of them', () => {
  // They were flags on every run, passed straight through; now they are given
  // once (decklight setup voice --format mp3 --model … --stability …) and the
  // bridge reads tts.json itself, so the plan carries only the engine.
  const p = planServices({
    args: ['deck.html', '--tts-engine', 'elevenlabs'],
    env: { [KEY_ENV]: 'k' },
    saved: { engine: 'elevenlabs', format: 'mp3', model: V3_MODEL, stability: 'natural' },
    hasBin: () => false,
  });
  const argv = p.run.find((s) => s.name === 'tts').args.join(' ');
  assert.equal(argv, 'tts --port 8787 --engine elevenlabs');
  assert.equal(p.deck, 'deck.html');
});

// ── languages, and the voice library ──────────────────────────────────────

test('a voice\'s languages: what ElevenLabs verified, and what its labels say — two letters, once each', () => {
  assert.deepEqual(voiceLangs({ verified_languages: [{ language: 'en', locale: 'en-US' }, { language: 'es', locale: 'es-MX' }], labels: { language: 'es' } }), ['en', 'es']);
  assert.deepEqual(voiceLangs({ labels: { locale: 'pt_BR' } }), ['pt']);
  assert.deepEqual(voiceLangs({ language: 'FR' }), ['fr']);
  assert.deepEqual(voiceLangs({}), []);
  const shaped = shapeVoices({ voices: [{ voice_id: 'x', name: 'Lucía', category: 'professional', verified_languages: [{ language: 'es' }] }] });
  assert.deepEqual(shaped[0].langs, ['es']);
});

test('the library, as the picker lists it: who shared it, what it is, its free sample, and what adding it takes', () => {
  const [v, ...rest] = shapeLibrary({ voices: [
    { public_owner_id: 'o1', voice_id: 'v1', name: 'Lucía', age: 'young', gender: 'female', accent: 'castilian',
      use_case: 'narrative_story', description: 'Warm Spanish narrator', preview_url: 'https://x/lucia.mp3', language: 'es' },
    { voice_id: 'v2', name: 'no owner' },   // cannot be added — left out
  ] });
  assert.deepEqual(v, { owner: 'o1', id: 'v1', name: 'Lucía', flavor: 'young · female · castilian · narrative story',
    description: 'Warm Spanish narrator', langs: ['es'], preview: 'https://x/lucia.mp3' });
  assert.equal(rest.length, 0);
});

test('searching the library asks shared-voices by language and text — and changes nothing', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return { ok: true, json: async () => ({ voices: [{ public_owner_id: 'o', voice_id: 'v', name: 'Lucía' }], has_more: true }) };
  };
  const { searchLibrary } = createSynth({ key: 'k', fetchImpl });
  const r = await searchLibrary({ language: 'es', search: 'warm narrator' });
  const u = new URL(calls[0].url);
  assert.equal(u.pathname, '/v1/shared-voices');
  assert.equal(u.searchParams.get('language'), 'es');
  assert.equal(u.searchParams.get('search'), 'warm narrator');
  assert.equal(calls[0].init.method, undefined, 'a GET');
  assert.equal(r.hasMore, true);
  assert.equal(r.voices[0].name, 'Lucía');
});

test('adding a library voice posts to voices/add/{owner}/{id} with its name, and the roster is asked again after', async () => {
  const calls = [];
  let added = false;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/voices/add/')) { added = true; return { ok: true, json: async () => ({ voice_id: 'v1' }) }; }
    return { ok: true, json: async () => ({ voices: [{ voice_id: 'c1', name: 'Gilles', category: 'cloned' }, ...(added ? [{ voice_id: 'v1', name: 'Lucía', category: 'professional' }] : [])] }) };
  };
  const { listVoices, addLibraryVoice } = createSynth({ key: 'k', fetchImpl });
  assert.equal((await listVoices()).length, 1);
  const r = await addLibraryVoice({ owner: 'o 1', id: 'v1', name: 'Lucía' });
  assert.deepEqual(r, { id: 'v1', name: 'Lucía' });
  const post = calls.find((c) => c.url.includes('/voices/add/'));
  assert.match(post.url, /\/v1\/voices\/add\/o%201\/v1$/);
  assert.equal(post.init.method, 'POST');
  assert.deepEqual(JSON.parse(post.init.body), { new_name: 'Lucía' });
  assert.deepEqual((await listVoices()).map((v) => v.name), ['Gilles', 'Lucía'], 'offered at once');
});

test('a plan with no free voice slot is said as what to do about it', async () => {
  const fetchImpl = async () => ({ ok: false, status: 400, text: async () => '{"detail":{"status":"voice_limit_reached"}}' });
  const { addLibraryVoice } = createSynth({ key: 'k', fetchImpl });
  await assert.rejects(addLibraryVoice({ owner: 'o', id: 'v', name: 'X' }), /no free voice slot — remove a voice/);
  await assert.rejects(addLibraryVoice({ owner: 'o', id: 'v' }), /needs its owner, id and name/);
});
