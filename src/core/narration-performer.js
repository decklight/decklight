// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// An AI voice for ONE voice of the deck (SPEC DIALOGUE): what More AI voices…
// opens under that voice's Change…. It is the picker the live voice is chosen
// in (its engines, voices, tones and library), so the panel reads this pick's
// roster in place of the live voice's while one is under way. The live voice
// itself is never touched: it may be speaking, and it is another choice.

import { TONES } from '../../shared/tone-cue.mjs';

/** The picker's own views: leaving them for any other ends the pick. */
const VIEWS = new Set(['voices', 'tones', 'custom', 'engines', 'langs', 'library']);

/**
 * `live` is the live voice (narration-live.js), whose fields the pick carries
 * under the same names: engine, model, roster, menu, and the voice chosen now.
 */
export function createPerformerPick(live) {
  let pick = null;
  const start = ({ id, name, entry }) => {
    const usable = !!live.liveEngine && live.liveEngine !== 'browser';
    const chosen = TONES.some(([label]) => label === entry?.style) ? entry.style : entry?.style ? 'Custom' : null;
    const cfg = { voice: entry?.voice ?? null, tone: chosen, style: entry?.style ?? '' };
    pick = {
      id, name, entry: entry ?? {},
      liveEngine: usable ? live.liveEngine : null, liveModel: usable ? live.liveModel : null,
      liveCaveat: usable ? live.liveCaveat : null, liveVoices: usable ? live.liveVoices : [],
      liveStylable: live.liveStylable, liveAudioTags: live.liveAudioTags, liveMenu: null,
      // the voice it has now is marked only on the engine it is of
      get liveCfg() { return this.entry.engine === this.liveEngine ? cfg : { voice: null, tone: null, style: '' }; },
    };
    return pick;
  };
  return {
    start,
    get now() { return pick; },
    /** The roster the picker shows: this pick's, else the live voice's. */
    get roster() { return pick ?? live; },
    /** The panel went to `view`: the pick ends with the picker. */
    at(view) { if (pick && !VIEWS.has(view)) pick = null; },
    /** Take on another engine's answer to /ping, for this pick alone. */
    adopt(p) {
      Object.assign(pick, {
        liveEngine: p.engine ?? null, liveModel: p.model ?? null,
        liveCaveat: typeof p.caveat === 'string' ? p.caveat : null,
        liveVoices: Array.isArray(p.voices) ? p.voices : [],
        liveStylable: p.stylable !== false, liveAudioTags: p.audioTags === true, liveMenu: null,
      });
    },
    /** What the deck's config says of the voice picked: a built-in tone by its label, which each engine says its own way. */
    performer({ voice, voiceId, tone, style }) {
      const said = TONES.some(([label]) => label === tone) ? tone : style;
      return { engine: pick.liveEngine, voice, ...(voiceId && voiceId !== voice ? { voiceId } : {}), ...(said ? { style: said } : {}) };
    },
  };
}
