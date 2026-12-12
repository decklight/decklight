// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Where whoever is on screen shows on a slide, SPEC FACE_LAYOUT: the write
// preview, the crop and placement controls and saving a placement, plus the
// voice card's save and delete rows that sit beside them. Part of the
// narration (createNarration, narration.js), which hands it the context
// below.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { CROP_EDGES, NO_CROP, validFaceCrop } from '../../shared/face-key.mjs';
import { FACE_CORNERS, faceLayout, parseFaceLayout, placeFaceAtBeat } from '../../shared/face-layout.mjs';
import { TOAST } from './durations.js';
import { faceAttribute } from './face-placement.js';
import { readPref, writePref } from './prefs.js';
import { deckFetch } from './session.js';
import { UNDO_CHORD } from './undo-chord.js';

/**
 * @typedef {object} FacePlacingContext
 * @property {*} character
 * @property {*} closeNarrPicker
 * @property {*} config
 * @property {*} dirKey
 * @property {*} editBase
 * @property {*} filmedOf
 * @property {*} footageEdits
 * @property {*} instance
 * @property {*} knownOf
 * @property {*} knownTracks (read live: a getter)
 * @property {*} liveCfg (read live: a getter)
 * @property {*} liveEngine (read live: a getter)
 * @property {*} manifests
 * @property {*} narrating (read live: a getter)
 * @property {*} narrDelete (read and written: a live getter/setter)
 * @property {*} narrEl (read live: a getter)
 * @property {*} narrKnown
 * @property {*} narrPaused (read live: a getter)
 * @property {*} narrRows (read live: a getter)
 * @property {*} narrSel (read and written: a live getter/setter)
 * @property {*} narrSet (read and written: a live getter/setter)
 * @property {*} narrSets
 * @property {*} onBrowser
 * @property {*} openRecordDialog (read live: a getter)
 * @property {*} persistNarr
 * @property {*} placement
 * @property {*} placementEdits
 * @property {*} rememberTracks
 * @property {*} renderNarr
 * @property {*} showMyFace (read live: a getter)
 * @property {*} stopNarration
 * @property {*} switchWorkspace
 * @property {*} syncCamera
 * @property {*} toast
 * @property {*} useVoice
 * @property {*} voiceName
 * @property {*} workspaceTab (read live: a getter)
 */

/** @param {FacePlacingContext} nx */
export function createFacePlacing(nx) {
  const {
    character, closeNarrPicker, config, dirKey, editBase, filmedOf, footageEdits, instance, knownOf,
    manifests, narrKnown, narrSets, onBrowser, persistNarr, placement, placementEdits,
    rememberTracks, renderNarr, stopNarration, switchWorkspace, syncCamera, toast, useVoice,
    voiceName,
  } = nx;
  // Placement belongs to the slide, whichever voice plays it: written to the
  // slide's data-face (or the deck's default corner), read by the one reader
  // the deck and the video share.
  let narrFace = null;
  const writePreviewKey = 'decklight-face-preview:' + location.pathname;
  let writePreviewOn = readPref(writePreviewKey) !== 'off';
  let writing = false;
  const currentFaceTrack = () => knownOf(nx.narrSet);
  const canPreviewFace = () => writing && (character.mode === 'viseme' || !!currentFaceTrack()?.faces?.length);

  function refreshWritePreview() {
    if ((writing || nx.workspaceTab === 'Presenter') && narrFace?.track) {
      const slides = filmedOf(narrFace.track);
      const slide = slides.includes(narrFace.slide) ? narrFace.slide : slides[0];
      if (nx.showMyFace && slide) {
        const clip = narrFace.track.dir + '/slide-' + String(slide).padStart(2, '0') + '.mp4';
        character.showWritePreview('filmed', narrFace, clip, narrFace.faceKey);
      } else character.showWritePreview(null);
      return;
    }
    if ((!writePreviewOn || !canPreviewFace()) && !(nx.workspaceTab === 'Presenter' && narrFace)) {
      character.showWritePreview(null);
      return;
    }
    const { slide, step } = instance.state;
    const filmed = nx.showMyFace && currentFaceTrack()?.faces?.includes(slide);
    const kind = filmed ? 'filmed' : character.mode === 'viseme' ? 'viseme' : null;
    let at = placement.resolve(slide, step + 1, kind === 'filmed' ? currentFaceTrack()?.faceZoom : 1);
    if (narrFace?.slide === slide) {
      if (narrFace.scope === 'slide') at = narrFace;
      else if (at.kind === 'corner' && !at.at) at = { ...at, at: narrFace.at };
    }
    character.showWritePreview(kind, at);
  }
  async function setWriteMode(on) {
    writing = on;
    refreshWritePreview();
    if (!on) return;
    const tracks = await nx.knownTracks();
    rememberTracks(tracks);
  }
  function toggleWritePreview() {
    writePreviewOn = !writePreviewOn;
    writePref(writePreviewKey, writePreviewOn ? null : 'off');
    refreshWritePreview();
  }
  instance.on('slide', refreshWritePreview);
  instance.on('build', refreshWritePreview);
  instance.on('rescan', refreshWritePreview);

  const CORNER_ORDER = ['tl', 'tr', 'bl', 'br'];
  const deckCorner = () => {
    const cfg = placement.settings();
    return cfg.position === 'auto' ? cfg.order[0] : cfg.position;
  };
  const cornerSaid = (at) => Object.keys(FACE_CORNERS).find((k) => FACE_CORNERS[k] === at).replace('-', ' ');
  function cropControls(card, initial, onCrop) {
    let crop = validFaceCrop(initial) ? initial : NO_CROP;
    const group = document.createElement('fieldset');
    group.className = 'face-crop-controls';
    const legend = document.createElement('legend');
    legend.textContent = 'Crop camera edges (%)';
    group.append(legend);
    for (const edge of CROP_EDGES) {
      const label = document.createElement('label');
      label.textContent = edge;
      const input = document.createElement('input');
      Object.assign(input, { type: 'number', min: '0', max: '99', step: '1', value: String(crop[edge]) });
      input.addEventListener('input', () => {
        const next = { ...crop, [edge]: input.valueAsNumber };
        const valid = validFaceCrop(next);
        input.setCustomValidity(valid ? '' : 'Leave part of the camera frame visible.');
        if (valid) { crop = next; onCrop(crop); }
      });
      input.addEventListener('change', () => {
        input.value = String(crop[edge]);
        input.setCustomValidity('');
      });
      label.append(input);
      group.append(label);
    }
    card.append(group);
  }
  function openFacePlacement(from = 'tracks', scope = 'slide', track = null) {
    const slide = instance.state.slide;
    const attr = scope === 'slide' ? faceAttribute(instance._sections?.[slide - 1]) : null;
    const beat = instance.state.step + 1;
    const initial = faceLayout(attr, beat, knownOf(track)?.faceZoom, placement.settings().position === 'auto' ? 'auto' : 'corner');
    const rule = parseFaceLayout(attr).rules.filter((r) => r.from <= beat).at(-1);
    narrFace = {
      ...initial, from, scope, slide, track, beat,
      faceKey: knownOf(track)?.faceKey ?? null, cornerZoom: knownOf(track)?.faceZoom ?? 1,
      faceCrop: knownOf(track)?.faceCrop ?? NO_CROP, faceSpill: knownOf(track)?.faceSpill !== false,
      explicitZoom: rule?.zoom != null, at: initial.at ?? deckCorner(),
      byBeat: parseFaceLayout(attr).rules.some((r) => r.from > 1),
    };
    if (nx.workspaceTab) {
      narrFace.editKey = [slide, beat, track?.dir ?? '', attr ?? ''].join('/');
      Object.assign(narrFace, placementEdits.get(narrFace.editKey), footageEdits.get(track?.dir));
      if (narrFace.kind === 'corner' && !narrFace.explicitZoom) narrFace.zoom = narrFace.cornerZoom;
    }
    renderNarr('face');
  }
  async function saveFootage(dir, changes) {
    const base = editBase();
    if (base == null) throw new Error('Open the deck in write mode to change the recording.');
    const response = await deckFetch(base + EDIT_ROUTES.postNarrationFaceKey.path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dir: dirKey(dir), ...changes }),
    });
    const saved = await response.json();
    if (!response.ok || !saved.ok) throw new Error(saved.error || 'The camera settings could not be saved.');
    const k = knownOf({ dir });
    if (k) Object.assign(k, { faceKey: saved.faceKey, faceZoom: saved.faceZoom, faceCrop: saved.faceCrop, faceSpill: saved.faceSpill });
    manifests.delete(dir + '/manifest.json');
    refreshWritePreview();
  }
  async function saveFace(slides, face, placement, atBeat = null) {
    const draft = narrFace;
    const base = editBase();
    if (base == null || draft.saving || draft.sampling) return;
    draft.saving = true;
    const editingWorkspace = !!nx.workspaceTab;
    if (editingWorkspace) renderNarr('face');
    const isDefault = draft.scope === 'deck';
    const path = isDefault ? EDIT_ROUTES.postConfig.path : EDIT_ROUTES.postSlideFace.path;
    const corner = draft.kind === 'auto' ? 'auto' : draft.at;
    const payload = isDefault ? { set: { 'narration.character.position': corner } } : { slides, face, ...(atBeat ? { atBeat } : {}) };
    try {
      if (draft.track && (!editingWorkspace || !placement)) {
        const k = knownOf(draft.track);
        const changes = {};
        if (draft.faceKey !== (k.faceKey ?? null)) changes.key = draft.faceKey ?? 'off';
        if (draft.faceSpill !== (k.faceSpill !== false)) changes.spill = draft.faceSpill;
        if (CROP_EDGES.some((edge) => draft.faceCrop[edge] !== (k.faceCrop ?? NO_CROP)[edge])) changes.crop = draft.faceCrop;
        if (draft.cornerZoom !== (k.faceZoom ?? 1)) changes.zoom = draft.cornerZoom;
        if (Object.keys(changes).length) await saveFootage(draft.track.dir, changes);
        if (!placement) {
          if (nx.workspaceTab) toast('Footage settings saved for all filmed slides', TOAST.short);
          if (!nx.workspaceTab && narrFace === draft && nx.narrEl) renderNarr(draft.from);
          return;
        }
      }
      const r = await deckFetch(base + path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? r.status);
    } catch (e) {
      toast(`could not save placement: ${e.message}`, TOAST.long);
      return;
    } finally {
      draft.saving = false;
      if (nx.workspaceTab && narrFace === draft && nx.narrEl) renderNarr('face');
    }
    if (isDefault) {
      config.narration ??= {};
      config.narration.character ??= {};
      config.narration.character.position = corner;
    } else {
      for (const n of slides) {
        const sec = instance._sections?.[n - 1];
        const value = atBeat == null ? face : placeFaceAtBeat(sec?.getAttribute('data-face'), atBeat, face);
        if (value) sec?.setAttribute('data-face', value); else sec?.removeAttribute('data-face');
      }
    }
    refreshWritePreview();
    toast(`placement saved · ${UNDO_CHORD} undoes it`, TOAST.normal);
    if (nx.narrEl && narrFace === draft) renderNarr(nx.workspaceTab ? 'face' : draft.from);
  }
  /** The live voice into a folder: the synthesized recorder, offered where a voice is added or kept. */
  function saveLiveRow() {
    const why = onBrowser() ? "the browser's voice cannot be saved — it needs the voice bridge"
      : nx.liveEngine ? null : 'choose an AI voice first · Change voice…';
    return {
      text: 'Save with the deck…',
      flavor: why ? '' : `generates a recording of ${nx.liveCfg.voice} · it then plays anywhere, no connection needed`,
      blocked: why,
      commit: () => {
        if (why) return toast(why, TOAST.read);
        closeNarrPicker();
        nx.openRecordDialog();
      },
    };
  }
  /** The rows every voice's card ends with: hear it from here, and choose it. */
  function voiceTail(t) {
    nx.narrRows.push({
      text: `Listen from slide ${instance.state.slide}`,
      commit: () => useVoice(t, { play: true }),
    });
    if (t !== nx.narrSet) {
      nx.narrRows.push({
        text: 'Use this voice',
        flavor: nx.narrSet ? `instead of ${nx.narrSet.live ? nx.liveCfg.voice : voiceName(nx.narrSet)}` : 'the deck is silent now',
        commit: () => useVoice(t),
      });
    }
  }
  /**
   * Deleting a recorded voice: what would go is asked of the server first, so
   * the card can say it (how many files, how much) before anything is
   * touched. The yes deletes the folder and the deck's listing of it; the
   * deck reloads without it.
   */
  async function armDeleteVoice(t) {
    const base = editBase();
    if (base == null) return toast('needs write mode: deleting a voice removes its files', TOAST.read);
    const del = nx.narrDelete = { t, files: null, bytes: null, pending: true, error: null };
    // Cancel is the row selected: a stray ⏎ must not be the one that deletes
    nx.narrSel = 1;
    renderNarr('card');
    try {
      const r = await deckFetch(`${base}${EDIT_ROUTES.postNarrationDelete.path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir: dirKey(t.dir), dry: true }),
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error ?? 'the server did not say what it holds');
      Object.assign(del, { files: j.files, bytes: j.bytes });
    } catch (e) { del.error = String(e.message || e); }
    del.pending = false;
    if (nx.narrEl && nx.narrDelete === del) renderNarr('card');
  }
  async function confirmDeleteVoice(del) {
    if (del.pending || del.error || del.files == null) return;
    del.pending = true;
    renderNarr('card');
    const { t } = del;
    const name = voiceName(t);
    try {
      // the voice stops before its files go; it is un-chosen only once they have
      if (t === nx.narrSet && (nx.narrating || nx.narrPaused)) stopNarration();
      const r = await deckFetch(`${editBase()}${EDIT_ROUTES.postNarrationDelete.path}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir: dirKey(t.dir) }),
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error ?? 'the voice was not deleted');
      if (t === nx.narrSet) { nx.narrSet = null; syncCamera(); persistNarr(); }
      if (narrFace?.track === t) { narrFace = null; character.showWritePreview(null); }
      if (narrSets.includes(t)) narrSets.splice(narrSets.indexOf(t), 1);
      narrKnown.delete(dirKey(t.dir));
      nx.narrDelete = null;
      toast(`🗑 ${name} deleted: ${j.files} file${j.files === 1 ? '' : 's'} removed from ${j.dir}/`, TOAST.long);
      if (!nx.narrEl) return;
      if (nx.workspaceTab) switchWorkspace('Voice');
      else renderNarr('tracks');
    } catch (e) {
      del.pending = false;
      del.error = String(e.message || e);
      if (nx.narrEl && nx.narrDelete === del) renderNarr('card');
    }
  }

  return {
    refreshWritePreview,
    cornerSaid,
    deckCorner,
    openFacePlacement,
    saveLiveRow,
    saveFace,
    CORNER_ORDER,
    cropControls,
    confirmDeleteVoice,
    voiceTail,
    armDeleteVoice,
    saveFootage,
    setWriteMode,
    canPreviewFace,
    toggleWritePreview,
    get narrFace() { return narrFace; },
    set narrFace(v) { narrFace = v; },
    get writing() { return writing; },
    set writing(v) { writing = v; },
    get writePreviewOn() { return writePreviewOn; },
    set writePreviewOn(v) { writePreviewOn = v; },
  };
}
