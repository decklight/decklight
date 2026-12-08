// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// ElevenLabs TTS — the engine you reach for when the voice should be YOURS.
//
// The other three engines offer a fixed roster: Google's thirty star names, or
// whichever piper model is on disk. ElevenLabs is the one whose roster is your
// account's, so a voice you cloned shows up in the deck's V picker beside the
// stock ones. That is the whole reason it is here, and it is why this engine
// alone fetches its voices instead of shipping them: they are not knowable
// until someone's key is in hand.
//
// The key is read from $ELEVENLABS_API_KEY and is NEVER written to
// ~/.config/decklight/tts.json. That file records choices (which engine, which
// project, which voice) in plain text and is meant to be boring enough to sit
// in a dotfiles repo. A key is not boring, so decklight remembers that you
// chose ElevenLabs and lets your environment remember the secret.

import { wavFromPcm } from './gemini-tts.mjs';
import { styleTag } from '../shared/tone-cue.mjs';

export const KEY_ENV = 'ELEVENLABS_API_KEY';
const API = 'https://api.elevenlabs.io/v1';

// eleven_v4_turbo is the default: it reads the audio tags a script is written
// with ([whispers], [laughs], [long pause]) as direction, follows them more
// reliably than v3, and answers soonest. --tts-model eleven_v4 trades that
// latency for a little more quality; eleven_multilingual_v2 is the pre-tag voice.
// A track already recorded keeps the model its manifest names — voiceover
// reads it back — so changing this default re-voices nothing.
export const DEFAULT_MODEL = 'eleven_v4_turbo';

// v3 was the first ElevenLabs model to read bracketed audio tags as
// performance direction instead of words to pronounce; v4 follows them more
// reliably. Every other model reads the brackets ALOUD, so tags — a deck's
// own and the style channel gemini has always had — reach only these
// (SPEC PRESENTING).
export const V3_MODEL = 'eleven_v3';
export const TAG_MODELS = ['eleven_v3', 'eleven_v4', 'eleven_v4_turbo'];
/** Does this ElevenLabs model act on `[whispers]`-style audio tags? */
export const readsAudioTags = (model) => TAG_MODELS.includes(model);

// The models that are sent `language_code`. Left to itself a model guesses the
// language from the text, and a beat that is a product name, a number or two
// words is exactly the text it guesses wrong. A model outside this list is
// sent none, as before: eleven_multilingual_v2 does not take the field.
export const LANGUAGE_MODELS = [...TAG_MODELS, 'eleven_turbo_v2_5', 'eleven_flash_v2_5'];

/**
 * The `language_code` a deck's language asks of `model`, or undefined: the
 * two-letter code of a deck that is not in English, on a model that takes one.
 * English is sent nothing, which is what every deck was sent before the
 * language reached the voice: an English take recorded then is still the take.
 */
export function languageCode(model, lang) {
  const code = String(lang ?? '').trim().split(/[-_]/)[0].toLowerCase();
  return /^[a-z]{2}$/.test(code) && code !== 'en' && LANGUAGE_MODELS.includes(model) ? code : undefined;
}

// The tag models' stability slider is not the continuous 0–1 knob older
// models expose: ElevenLabs documents exactly these three named positions.
// Creative follows a tag hardest and drifts most; Robust barely moves and
// mostly ignores tags; Natural is the middle ground. Unnamed values are
// refused rather than silently rounded to the nearest preset.
export const STABILITY_PRESETS = { creative: 0, natural: 0.5, robust: 1 };

// A very short input is where a tag model is least stable: ElevenLabs' own
// guidance, and how "You ask, it answers." came back as "You ask, you ask, it
// answers" (#1005). Below this many characters a sentence goes at Robust,
// unless --tts-stability chose a position for every sentence.
export const SHORT_TEXT = 60;

// The tag a tone becomes, and where it is cut, live with the built-in tones:
// the deck's tone picker needs both too (shared/tone-cue.mjs).
export { styleTag, cutTag, cueFor, MAX_TAG_LEN } from '../shared/tone-cue.mjs';

// PCM is what the rest of decklight is built on: the deck's recorder stitches per-slide WAVs
// out of the sentence cache, and rhubarb reads WAV to find visemes. mp3 plays
// perfectly well in the deck but does neither, so it is opt-in rather than a
// silent downgrade. PCM output needs a paid ElevenLabs tier; see synthError.
export const FORMATS = ['pcm', 'mp3'];
const OUTPUT = { pcm: 'pcm_24000', mp3: 'mp3_44100_128' };
const PCM_RATE = 24000;

export const apiKey = (env = process.env) => env[KEY_ENV]?.trim() || null;

/**
 * The account's voices as the picker wants them: `[[name, flavor], …]`.
 *
 * YOUR voices come first. The picker lists them in order and preselects the
 * first, and someone who cloned a voice came here to use that voice — burying
 * it under twenty stock ones would make the feature technically present and
 * practically useless. Within a group the API's own order is kept.
 */
/**
 * The languages a voice speaks, as two-letter codes (`['en', 'fr']`): what
 * ElevenLabs verified it for, and the language its labels name. The picker
 * filters on these (`lang:es`), and opens on the deck's own language, so a
 * deck translated to Spanish offers the voices that sound Spanish first.
 */
export function voiceLangs(v) {
  const codes = [
    ...(v?.verified_languages ?? []).map((l) => l?.language ?? l?.locale),
    v?.labels?.language, v?.labels?.locale, v?.language, v?.locale,
  ];
  return [...new Set(codes.filter(Boolean).map((c) => String(c).toLowerCase().split(/[-_]/)[0]).filter((c) => /^[a-z]{2,3}$/.test(c)))];
}

export function shapeVoices(json) {
  const rank = { cloned: 0, professional: 1, generated: 2, premade: 3 };
  return (json?.voices ?? [])
    .map((v, i) => ({
      name: String(v.name ?? '').trim() || v.voice_id,
      id: v.voice_id,
      langs: voiceLangs(v),
      // `category` is ElevenLabs' own word for where a voice came from, and
      // "cloned" is exactly the label that makes yours findable at a glance
      flavor: v.category === 'premade'
        ? (v.labels?.description || v.labels?.accent || 'premade')
        : (v.category ?? 'voice'),
      order: [rank[v.category] ?? 2, i],
    }))
    .filter((v) => v.id)
    .sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1]);
}

/**
 * The ElevenLabs voice LIBRARY (GET /v1/shared-voices) as the picker lists it:
 * voices other people share, searchable by language — where the native
 * Spanish or Portuguese voice for a translated deck is, when the account's
 * own are English. `preview` is ElevenLabs' own sample (free to play);
 * `owner` + `id` are what adding one to the account takes.
 */
export function shapeLibrary(json) {
  return (json?.voices ?? []).filter((v) => v?.voice_id && v?.public_owner_id).map((v) => ({
    owner: v.public_owner_id,
    id: v.voice_id,
    name: String(v.name ?? '').trim() || v.voice_id,
    // "young · female · british · narrative_story" — what a stranger's voice is, in its own labels
    flavor: [v.age, v.gender, v.accent, v.use_case ?? v.descriptive].filter(Boolean).join(' · ').replace(/_/g, ' '),
    description: String(v.description ?? '').trim().slice(0, 200),
    langs: voiceLangs(v),
    preview: v.preview_url ?? null,
  }));
}

/**
 * Which voice the player meant. It sends a NAME — that is what it persists per
 * deck and what a human recognises — but a raw voice_id is accepted too, so an
 * id pasted from the ElevenLabs dashboard works without a lookup. Matching is
 * case- and space-insensitive because the name came from a text field.
 *
 * The premade voices carry a tagline after the name ("Chris - Charming,
 * Down-to-Earth"), and nobody types the tagline: the name before " - " is
 * the voice's name too, when exactly one voice answers to it. Two that do
 * (a cloned "Chris" beside the premade one) is nobody's guess to make, so
 * that is no match, and the refusal lists them.
 */
export function pickVoice(roster, requested) {
  if (!roster.length) return null;
  if (!requested) return roster[0];
  const squash = (t) => String(t).trim().toLowerCase().replace(/\s+/g, '');
  const want = String(requested).trim().toLowerCase();
  const byId = roster.find((v) => v.id === requested);
  if (byId) return byId;
  const exact = roster.filter((v) => v.name.toLowerCase() === want);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const normalized = roster.filter((v) => squash(v.name) === squash(want));
  if (normalized.length) return normalized.length === 1 ? normalized[0] : null;
  const byShortName = roster.filter((v) => squash(shortName(v.name)) === squash(want));
  return byShortName.length === 1 ? byShortName[0] : null;
}

/** "Chris - Charming, Down-to-Earth" → "Chris": the name before the tagline's " - ". */
export const shortName = (name) => String(name).split(/\s+-\s+/)[0].trim();

/**
 * Turn an API failure into a sentence that names the way out. The two that
 * actually happen are a key that isn't one (401) and PCM on a tier that does
 * not include it (422) — and the second is worth catching by hand, because
 * ElevenLabs phrases it as a validation error on a query parameter and nobody
 * would guess that means "upgrade, or pass --tts-format mp3".
 */
export function synthError(status, body, { format = 'pcm' } = {}) {
  const text = String(body ?? '').slice(0, 300);
  if (status === 401 || status === 403) {
    return `ElevenLabs rejected the key (${status}) — check $${KEY_ENV}`;
  }
  if (format === 'pcm' && /output_format|pcm|tier|subscription/i.test(text)) {
    return 'ElevenLabs will not serve pcm_24000 on this plan (PCM output is a paid tier). '
      + 'Pass --tts-format mp3 to use mp3 instead — the deck plays it fine, but the panel\'s Save with the deck '
      + 'and the lip-sync bridge both need WAV and will not work with it.';
  }
  if (status === 429) return 'ElevenLabs rate limit (429) — the lookahead buffer is bursty; try a smaller deck or wait';
  return `${status} ${text}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Returns `{ listVoices, synth }`.
 *
 * `listVoices()` resolves the account roster once and caches the promise — the
 * bridge's /ping, its /voices, and every synth share that one call. A failure
 * evicts itself, so a key fixed in another terminal is picked up on the next
 * probe rather than needing a restart.
 */
export function createSynth({
  key, model = DEFAULT_MODEL, format = 'pcm', stability, lang, fetchImpl = fetch,
} = {}) {
  const language = languageCode(model, lang);
  if (!key) {
    throw new Error(`ElevenLabs needs an API key — set $${KEY_ENV} `
      + '(create one at https://elevenlabs.io/app/settings/api-keys)');
  }
  if (!FORMATS.includes(format)) throw new Error(`unknown --tts-format '${format}' — use ${FORMATS.join(' or ')}`);
  // A stability preset means nothing to a model with no such slider — refused
  // up front, at construction, rather than accepted and quietly doing nothing.
  let stabilityValue;
  if (stability != null) {
    if (!readsAudioTags(model)) {
      throw new Error(`--tts-stability is a v3/v4 feature — pass --tts-model ${DEFAULT_MODEL}, or drop --tts-stability`);
    }
    stabilityValue = STABILITY_PRESETS[stability];
    if (stabilityValue == null) {
      throw new Error(`unknown --tts-stability '${stability}' — use ${Object.keys(STABILITY_PRESETS).join(', ')}`);
    }
  }
  const headers = { 'xi-api-key': key };

  let roster = null;
  function listVoices({ refresh = false } = {}) {
    if (refresh) roster = null;
    roster ??= (async () => {
      const res = await fetchImpl(`${API}/voices`, { headers });
      if (!res.ok) throw new Error(synthError(res.status, await res.text(), { format }));
      return shapeVoices(await res.json());
    })();
    const pending = roster;
    pending.catch(() => { if (roster === pending) roster = null; });
    return pending;
  }

  /**
   * Search the voice library — `language` a two-letter code, `search` free
   * text. Reading it costs nothing and changes nothing.
   */
  async function searchLibrary({ language, search, page = 0, pageSize = 30 } = {}) {
    const q = new URLSearchParams({ page_size: String(pageSize), page: String(page) });
    if (language) q.set('language', language);
    if (search) q.set('search', search);
    const res = await fetchImpl(`${API}/shared-voices?${q}`, { headers });
    if (!res.ok) throw new Error(synthError(res.status, await res.text(), { format }));
    const j = await res.json();
    return { voices: shapeLibrary(j), hasMore: j.has_more === true };
  }
  /**
   * Add a library voice to the account (POST /v1/voices/add/{owner}/{id}) —
   * the one call here that CHANGES the account, and only ever on the
   * presenter's own ⏎. The roster is fetched afresh after, so it is offered
   * at once.
   */
  async function addLibraryVoice({ owner, id, name }) {
    if (!owner || !id || !name) throw new Error('adding a library voice needs its owner, id and name');
    const res = await fetchImpl(`${API}/voices/add/${encodeURIComponent(owner)}/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ new_name: name }),
    });
    if (!res.ok) {
      const text = await res.text();
      // a plan's voice slots are the one limit a presenter will meet here
      if (/voice_limit|limit_reached|maximum/i.test(text)) {
        throw new Error('your ElevenLabs plan has no free voice slot — remove a voice at elevenlabs.io/app/voice-lab, then try again');
      }
      throw new Error(synthError(res.status, text, { format }));
    }
    const j = await res.json().catch(() => ({}));
    roster = null;   // the next listVoices() asks again, and finds it
    return { id: j.voice_id ?? id, name };
  }

  async function call(text, voice, short) {
    const payload = { text, model_id: model, ...(language ? { language_code: language } : {}) };
    // Unasked, the account's own voice settings are left alone — sending a
    // voice_settings object at all overrides them, even to "no opinion".
    // The one exception is a short sentence on a tag model, held at Robust.
    const stable = stabilityValue ?? (short ? STABILITY_PRESETS.robust : null);
    if (stable != null) payload.voice_settings = { stability: stable };
    const res = await fetchImpl(
      `${API}/text-to-speech/${encodeURIComponent(voice.id)}?output_format=${OUTPUT[format]}`,
      {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      },
    );
    if (!res.ok) {
      const e = new Error(synthError(res.status, await res.text(), { format }));
      e.status = res.status;
      throw e;
    }
    const body = Buffer.from(await res.arrayBuffer());
    // pcm_24000 is headerless 16-bit mono; mp3 is already a container
    return format === 'pcm' ? wavFromPcm(body, PCM_RATE) : body;
  }

  async function synth(text, { voice, style } = {}) {
    const list = await listVoices();
    const picked = pickVoice(list, voice);
    if (!picked) {
      throw new Error(`no ElevenLabs voice named ${JSON.stringify(voice)} on this key — have: `
        + list.map((v) => v.name).join(', '));
    }
    // Audio tags reach only the models that act on them (SPEC PRESENTING).
    // Sent to any other model the brackets are read aloud as words, so a tone
    // is NEVER attached unless this is a model that can act on it.
    const tag = readsAudioTags(model) ? styleTag(style) : '';
    const sent = tag ? `${tag} ${text}` : text;
    const short = readsAudioTags(model) && String(text).trim().length < SHORT_TEXT;
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return {
          wav: await call(sent, picked, short),
          usage: {
            model,
            // Billed on what actually went out — the tag rides inside the same
            // text field ElevenLabs meters, so a report that ignored it would
            // undercount every styled sentence.
            chars: sent.length,
            // ElevenLabs meters CHARACTERS against a monthly plan allowance, and
            // the per-character rate depends on a tier we cannot see. Reporting a
            // dollar figure would be inventing one, so the bridge shows characters.
            cost: 0,
            note: [`${sent.length} chars`, picked.name, tag, short && stabilityValue == null ? 'robust (short)' : '']
              .filter(Boolean).join(' · '),
          },
        };
      } catch (e) {
        lastErr = e;
        if (e.status === 429 || e.status >= 500) { await sleep(2000 * (attempt + 1)); continue; }
        break;
      }
    }
    throw lastErr;
  }
  synth.mimeType = format === 'pcm' ? 'audio/wav' : 'audio/mpeg';
  return { listVoices, synth, searchLibrary, addLibraryVoice };
}
