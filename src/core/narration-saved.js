// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The lines of a dialogue saved with the deck (SPEC DIALOGUE), as the live
// voice plays them: the joined track's file for a line when it is in step
// with the notes, else the take in its voice's own folder. What is in step is
// read off the manifests (shared/saved-lines.mjs), so a deck with no edit
// server behind it plays its saved lines too, and the joined track need not
// be listed in `narration.files`. A deck with no voices never loads any of it.

import { joinedBeat, ownTake } from '../../shared/saved-lines.mjs';
import { restingClip } from '../../shared/together.mjs';
import { performedBy } from '../../shared/voice-marks.mjs';
import { deckFetch } from './session.js';

const dirKey = (dir) => String(dir ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
const TAG = '[a-z]{2,3}(?:-[a-z0-9]{2,8})*';

/** Where the joined track of the deck at `path` may be, most likely first. */
export function joinedDirs(path, lang, listed = []) {
  const out = listed.map(dirKey).filter((d) => /(?:^|\/)dialogue$/.test(d));
  // another language of a deck keeps its tracks under voices-<lang>/ (TRANSLATION_VOICE)
  const m = new RegExp(`\\.(${TAG})\\.html?$`, 'i').exec(String(path ?? ''));
  const primary = (t) => String(t ?? '').toLowerCase().split(/[-_]/)[0];
  if (m && lang && primary(m[1]) === primary(lang)) out.push(`voices-${m[1].toLowerCase()}/dialogue`);
  out.push('voices/dialogue');
  return [...new Set(out)];
}

/**
 * @param {object} ctx
 * @param {() => Array<object> | null} ctx.voices the deck's voices (`deckVoices`), or null
 * @param {() => Array<{ dir?: string }>} ctx.tracks the tracks the deck lists
 * @param {(url: string) => Promise<object>} ctx.loadManifest a manifest, bundled or fetched
 * @param {(url: string) => string} ctx.audioUrl a file's URL as the deck plays it (a bundle's is inline)
 */
export function createSavedLines({ voices, tracks, loadManifest, audioUrl }) {
  let joined = null;         // { dir, manifest }
  const takes = new Map();   // a recorded voice's folder → its manifest, or null
  let asked = null;          // the load in flight, or done
  let stamp = 0;             // set once files may have changed under the page
  let version = 0;           // moves whenever `fileOf` may answer differently

  const read = async (url) => {
    try {
      if (!stamp) return await loadManifest(url);
      const r = await deckFetch(`${url}?t=${stamp}`);
      return r.ok ? await r.json() : null;
    } catch { return null; }
  };

  /** Read what the deck has saved. Once, until `refresh()`. */
  function load() {
    asked ??= (async () => {
      const list = voices();
      if (!list) return;
      let found = null;
      for (const dir of joinedDirs(location.pathname, document.documentElement.lang, tracks().map((t) => t.dir))) {
        const manifest = await read(`${dir}/manifest.json`);
        if (manifest?.recorder === 'dialogue') { found = { dir, manifest }; break; }
      }
      const mine = new Map();
      for (const v of list) {
        if (performedBy(v) !== 'recorded' || mine.has(dirKey(v.dir))) continue;
        mine.set(dirKey(v.dir), await read(`${dirKey(v.dir)}/manifest.json`));
      }
      joined = found;
      takes.clear();
      for (const [dir, m] of mine) takes.set(dir, m);
      version++;
    })();
    return asked;
  }

  const url = (dir, file) => {
    const at = audioUrl(`${dir}/${file}`);
    return stamp && at === `${dir}/${file}` ? `${at}?t=${stamp}` : at;
  };

  /**
   * The file that says one line now, or null. `beat` is `joinedBeat`'s
   * (`{ n, k, count, text, voice, parts }`, each part with its own `text`),
   * `turn` the line's index in `parts`.
   */
  function fileOf(beat, turn = 0) {
    const files = joined && joinedBeat(joined.manifest, beat);
    if (files?.[turn]) {
      return { from: 'joined', dir: joined.dir, file: files[turn], url: url(joined.dir, files[turn]),
        seg: beat.parts.length > 1 ? undefined : beat.count > 1 ? beat.k : null };
    }
    const part = beat.parts[turn];
    if (performedBy(part?.entry) !== 'recorded') return null;
    const dir = dirKey(part.entry.dir);
    const file = ownTake(takes.get(dir), { n: beat.n, k: beat.k, count: beat.count, text: part.text,
      turn: beat.parts.length > 1 ? turn + 1 : null });
    if (!file) return null;
    return { from: 'take', dir, file, url: url(dir, file), seg: beat.parts.length > 1 ? undefined : beat.count > 1 ? beat.k : null };
  }

  /** The clip voice `id` (recorded in `own`) rests on as of `beat` of `slide`: `{ dir, manifest, stem, end }`, or null. */
  function restOf(id, own, slide, beat) {
    const from = [joined, own && { dir: dirKey(own), manifest: takes.get(dirKey(own)) }];
    for (const t of from) {
      const at = t && restingClip(t.manifest, id, slide, beat);
      if (at) return { ...t, ...at };
    }
    return null;
  }

  return {
    load,
    fileOf,
    restOf,
    /** Files changed under the page (a build, a kept take): read them again at the next `load()`. */
    refresh() { asked = null; stamp = Date.now(); },
    /** Moves whenever `fileOf` may answer differently: what a reader caches its answers under. */
    get version() { return version; },
    /** Where the joined track was found, or null. */
    get joinedDir() { return joined?.dir ?? null; },
  };
}
