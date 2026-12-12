// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The 16-bit mono PCM and WAV files the recorders write and read back (SPEC
// PRESENTING): pure, no browser. Part of the narration; narration.js re-exports
// these, so they are reached by the same names as before.

/**
 * One buffer of mic audio as the 16-bit little-endian PCM every other part of
 * this toolchain speaks: `stitchWav` frames it, tools/lipsync.mjs reads it,
 * tools/video.mjs muxes it, and every TTS engine already returns it.
 *
 * Clamped before scaling, because a Web Audio sample is nominally -1..1 and
 * genuinely is not: a hot input overshoots, and a bare `s * 32768` wraps at the
 * Int16 boundary — the loudest moment of a take turning into a burst of noise
 * exactly where it is most audible.
 */
export function floatToPcm16(samples) {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, Math.round(s * (s < 0 ? 32768 : 32767)), true);
  }
  return out;
}

/**
 * One RIFF/WAVE container round `chunks` of 16-bit mono PCM at `rate`.
 * A wrong field here is a file every player refuses; the header is 44 bytes
 * and every one of them is asserted in test/narration.test.mjs.
 */
export function stitchWav(chunks, rate) {
  const dataLen = chunks.reduce((n, c) => n + c.length, 0);
  const h = new DataView(new ArrayBuffer(44));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) h.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); h.setUint32(4, 36 + dataLen, true); w(8, 'WAVE');
  w(12, 'fmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
  h.setUint32(24, rate, true); h.setUint32(28, rate * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true);
  w(36, 'data'); h.setUint32(40, dataLen, true);
  return new Blob([h.buffer, ...chunks], { type: 'audio/wav' });
}

/**
 * A WAV the recorders wrote, read back: `{ rate, pcm }` for 16-bit mono PCM,
 * else null. Walks the chunks rather than assuming a 44-byte header, because
 * a beat file that was re-saved by an editor can carry a LIST chunk before
 * its data. What a partial re-record keeps of the beats it does not redo.
 */
export function wavPcm(buf) {
  const v = new DataView(buf);
  const id = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (buf.byteLength < 12 || id(0) !== 'RIFF' || id(8) !== 'WAVE') return null;
  let rate = 0, pcm16 = false;
  for (let o = 12; o + 8 <= buf.byteLength;) {
    const len = v.getUint32(o + 4, true);
    if (id(o) === 'fmt ' && len >= 16) {
      rate = v.getUint32(o + 12, true);
      pcm16 = v.getUint16(o + 8, true) === 1 && v.getUint16(o + 10, true) === 1 && v.getUint16(o + 22, true) === 16;
    } else if (id(o) === 'data') {
      if (!pcm16 || !rate) return null;
      return { rate, pcm: new Uint8Array(buf, o + 8, Math.min(len, buf.byteLength - o - 8)) };
    }
    o += 8 + len + (len & 1);
  }
  return null;
}

/** `seconds` of 16-bit mono silence at `rate` — the gap between beats. */
export const silencePcm = (rate, seconds) => new Uint8Array(2 * Math.round(rate * seconds));
