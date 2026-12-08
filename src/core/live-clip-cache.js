// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

export const LIVE_CACHE_CLIPS = 48;
export const LIVE_CACHE_BYTES = 8 * 1024 * 1024;

/** The LRU owns clip URLs. A caller holding a clip or the look-ahead window can keep it alive. */
export function createLiveClipCache({
  maxClips = LIVE_CACHE_CLIPS, maxBytes = LIVE_CACHE_BYTES, revoke = (url) => URL.revokeObjectURL(url),
} = {}) {
  const entries = new Map();
  const holds = new Map();
  let upcoming = new Set();
  let bytes = 0;
  let ready = 0;
  const pinned = (key) => upcoming.has(key) || holds.has(key);
  function drop(key, entry) {
    entries.delete(key);
    if (!entry.ready) entry.controller.abort();
    else {
      bytes -= entry.bytes; ready--;
      if (entry.clip?.url) revoke(entry.clip.url);
    }
  }
  function trim() {
    for (const [key, entry] of entries) {
      if (!pinned(key) && (entry.obsolete || (entry.ready && (ready > maxClips || bytes > maxBytes)))) drop(key, entry);
    }
  }
  function get(key) {
    const entry = entries.get(key);
    if (!entry) return undefined;
    entries.delete(key);
    entries.set(key, entry);
    return entry.promise;
  }
  function load(key, { slot, voice }, task) {
    const cached = get(key);
    if (cached) return cached;
    for (const entry of entries.values()) if (entry.slot === slot && entry.voice === voice) entry.obsolete = true;
    const controller = new AbortController();
    const entry = { slot, voice, controller, ready: false, obsolete: false, bytes: 0 };
    entries.set(key, entry);
    entry.promise = Promise.resolve().then(() => {
      controller.signal.throwIfAborted();
      return task(controller);
    }).then((clip) => {
      if (entries.get(key) !== entry) {
        if (clip?.url) revoke(clip.url);
        return clip;
      }
      entry.clip = clip;
      entry.ready = true;
      entry.bytes = clip?.blob?.size ?? 0;
      bytes += entry.bytes; ready++;
      trim();
      return clip;
    }, (error) => {
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    });
    trim();
    return entry.promise;
  }
  function hold(key, owner) {
    const used = holds.get(key) ?? new Map();
    used.set(owner, (used.get(owner) ?? 0) + 1);
    holds.set(key, used);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = used.get(owner) - 1;
      if (left) used.set(owner, left); else used.delete(owner);
      if (!used.size) holds.delete(key);
      trim();
    };
  }
  return {
    has: (key) => entries.has(key),
    get, load, hold,
    protect(keys) {
      upcoming = new Set(keys);
      for (const [key, entry] of entries) if (!entry.ready && !pinned(key)) drop(key, entry);
      trim();
    },
    abortPending(keepVoice = null) {
      for (const [key, entry] of entries) {
        if (!entry.ready && entry.voice !== keepVoice && !holds.get(key)?.has('recording')) drop(key, entry);
      }
    },
    discardRecordings() {
      for (const [key, entry] of entries) {
        if (!entry.ready && holds.get(key)?.has('recording') && !upcoming.has(key) && !holds.get(key)?.has('playback')) drop(key, entry);
      }
    },
    invalidate(predicate) {
      for (const [key, entry] of entries) if (predicate(entry.slot, key, entry.voice)) entry.obsolete = true;
      trim();
    },
    stats: () => ({ clips: ready, bytes }),
  };
}
