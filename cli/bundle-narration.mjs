// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `decklight bundle`: the narration a deck names — a recorded track's lip-sync
// sidecars, a manifest track's manifest, and with `--audio` the recorded audio
// itself — as JSON blocks the runtime reads in place of a fetch, which is
// dead on file://. Each step returns those blocks; what stays outside it says
// in `notices`. `chapter` (from `--module`) renumbers what it carries.

import fs from 'node:fs';
import path from 'node:path';
import { makeFail, scriptSafe } from './util.mjs';
import { escapeHtml } from '../shared/escape.mjs';
import { faceKeyParams } from '../shared/face-key.mjs';
import { readManifest } from '../tools/deck-family.mjs';
import { CODECS, estimateAudio, inlineAudio, narrationAudio, sizeLabel } from './bundle-audio.mjs';
import { renumber, sliceManifest } from './bundle-module.mjs';

const fail = makeFail('bundle');

/**
 * slide-NN.visemes.json next to a narration track (tools/lipsync.mjs, or the
 * recorder's export) inlines as a data-decklight-visemes block — a bundle
 * should not depend on a sidecar folder. Per-slide MP4s stay external: video
 * cannot inline sanely (a deck's worth is 50–150 MB), same posture as
 * playlist links. A filmed track's manifest is kept, cut to the key and which
 * slides were filmed, for `narrationManifests`.
 * @returns {{ embeds: string[], cameraManifests: Map<string, object> }}
 */
export function narrationSidecars(html, { deckDir, chapter, inside }, notices) {
  const embeds = [];
  const cameraManifests = new Map();
  const seen = new Set();
  // `dir: 'voices'` in a boot call, `"dir": "voices"` in a configuration block
  const narrDirs = [...new Set(
    [...html.matchAll(/\b(?:dir|files)["']?\s*:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]))];
  for (const d of narrDirs) {
    const abs = path.resolve(deckDir, d);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) continue;
    inside('the narration folder', d);
    inside('the narration manifest', `${d}/manifest.json`);
    const track = readManifest(abs);
    if (Array.isArray(track?.slides) && (track.slides.some((s) => s?.face) || faceKeyParams(track.faceKey))) {
      // A directory track only needs the key and which slides were filmed.
      // Recorder manifests also contain the words read aloud on every beat.
      cameraManifests.set(d + '/manifest.json', {
        faceKey: track.faceKey, faceZoom: track.faceZoom, faceCrop: track.faceCrop, faceSpill: track.faceSpill, recorder: track.recorder, slides: track.slides.map((s) => s?.face ? { face: true } : null),
      });
    }
    let mp4s = 0;
    for (const f of fs.readdirSync(abs).sort()) {
      // slide-NN and slide-NN-KK alike: a beat-paced track carries a sidecar
      // per ⟨CLICK⟩ beat, and a bundle that inlined only the slide ones would
      // leave the character animating from amplitude the moment it is opened
      // from file:// — which is the one place a bundle is always opened.
      const vm = f.match(/^(slide-\d+(?:-\d+)?)\.visemes\.json$/);
      if (vm) {
        // vm[1] is the whole STEM (`slide-07`, `slide-07-02`) — the same name
        // the runtime looks the block up by, so the two cannot drift apart.
        if (chapter) {
          // the chapter's own timelines, under the slide number the bundle asks for
          vm[1] = renumber(vm[1], chapter);
          if (!vm[1]) continue;
        }
        if (seen.has(vm[1])) {
          notices.push(`character visemes: ${d}/${f} skipped — ${vm[1]} already inlined from another track`);
          continue;
        }
        seen.add(vm[1]);
        const file = inside('the narration folder', `${d}/${f}`);
        embeds.push(`<script type="application/json" data-decklight-visemes="${vm[1]}">\n`
          + `${scriptSafe(fs.readFileSync(file, 'utf8'))}\n</script>`);
      } else if (/^slide-\d+\.mp4$/.test(f)) mp4s++;
    }
    if (mp4s && chapter) {
      notices.push(`character video: ${mp4s} slide-NN.mp4 in ${d}/ are numbered for the whole deck and stay external — the chapter's character plays from its visemes`);
    } else if (mp4s) {
      notices.push(`character video: ${mp4s} slide-NN.mp4 in ${d}/ stay external — ship the folder next to the bundle`);
    }
  }
  if (seen.size) {
    const beats = [...seen].filter((k) => /^slide-\d+-\d+$/.test(k)).length;
    notices.push(`character visemes: inlined ${seen.size} timeline(s)`
      + (beats ? ` (${seen.size - beats} slides + ${beats} [click] beats)` : ''));
  }
  return { embeds, cameraManifests };
}

/**
 * A `manifest:` track is a fetch, so a bundle that kept only the path would
 * play nothing when opened from disk. The manifest is a few KB of JSON naming
 * URLs, so it inlines under its own path, exactly like the viseme sidecars.
 * The AUDIO stays in the bucket: that is the entire point of the manifest,
 * and inlining it would undo the feature.
 * @returns {string[]} the blocks
 */
export function narrationManifests(html, { deckDir, chapter, inside, cameraManifests }, notices) {
  const embeds = [];
  let n = 0;
  // `manifest: '…'` in a boot call, `"manifest": "…"` in a configuration block
  const manifests = [...new Set(
    [...html.matchAll(/\bmanifest["']?\s*:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]))];
  for (const rel of manifests) {
    const abs = path.resolve(deckDir, rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      notices.push(`narration manifest: ${rel} not found — the bundle will fetch it at runtime`);
      continue;
    }
    let text = fs.readFileSync(inside('the narration manifest', rel), 'utf8');
    if (chapter) {
      // the manifest is indexed by slide: cut it to the chapter's
      try { text = JSON.stringify(sliceManifest(JSON.parse(text), chapter), null, 1); } catch { /* not JSON: inlined as it is */ }
    }
    embeds.push(`<script type="application/json" data-decklight-voices="${rel.replace(/"/g, '&quot;')}">\n`
      + `${scriptSafe(text)}\n</script>`);
    n++;
  }
  for (const [rel, camera] of cameraManifests) {
    if (manifests.includes(rel)) continue;
    embeds.push(`<script type="application/json" data-decklight-voices="${escapeHtml(rel)}">\n`
      + `${JSON.stringify(sliceManifest(camera, chapter))}\n</script>`);
  }
  if (n) notices.push(`narration: inlined ${n} voice manifest(s) — the audio stays in its bucket`);
  return embeds;
}

/**
 * A recorded track's audio is the one part of a deck too big to carry by
 * default: a slide's clip is half a megabyte to a few, a talk's worth tens,
 * and base64 adds a third. So it stays beside the deck unless asked for:
 * `--audio` carries it inside as recorded, `--audio aac` / `--audio opus`
 * re-encoded small (cli/bundle-audio.mjs). Either way the bundle says which
 * files it left out or took in. An `estimate` carries nothing and answers
 * what each way of carrying it would add.
 * @returns {Promise<{ embeds: string[], audioEstimate: object | null }>}
 */
export async function narrationAudioBlocks(html, { deckDir, chapter, inside, estimate, audioChoice }, notices) {
  const embeds = [];
  let audioEstimate = null;
  const { found, remote, folders } = narrationAudio(html, deckDir, chapter, inside);
  if (estimate) {
    if (found.size) audioEstimate = { ...(await estimateAudio(found)), folders };
  } else if (found.size && audioChoice) {
    let carried;
    try { carried = await inlineAudio(found, audioChoice); } catch (e) { fail(e.message); }
    embeds.push(...carried.blocks);
    notices.push(`narration audio: inlined ${found.size} file(s), ${sizeLabel(carried.bytes)}`
      + `${CODECS[audioChoice] ? ` (re-encoded from ${sizeLabel(carried.before)}, ${CODECS[audioChoice].label})` : ''}, from ${folders}`);
  } else if (found.size) {
    notices.push(`narration audio: ${found.size} file(s) stay beside the deck, in ${folders} — ship them next to the bundle, or bundle with --audio [original|aac|opus] to carry them inside`);
  }
  if (remote && audioChoice) notices.push(`narration audio: ${remote} manifest file(s) live at a URL and stay there`);
  return { embeds, audioEstimate };
}
