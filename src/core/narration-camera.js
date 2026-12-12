// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The camera, SPEC PRESENTING: the your-voice recorder films your face with
// every beat, when you ask it to. Part of the narration (createNarration,
// narration.js), which hands it the context below.

import { escapeHtml } from '../../shared/escape.mjs';
import { NO_SCREEN, SAMPLE_HEIGHT, SAMPLE_WIDTH, sampleFaceKey } from '../../shared/face-key.mjs';
import { validFaceZoom } from '../../shared/face-layout.mjs';
import { createFaceCam, hasCamera } from './facecam.js';
import { cameraUnavailable, refusal as cameraRefusal } from './film.js';
import { readJson, writeJson } from './prefs.js';

/**
 * @typedef {object} CameraContext
 * @property {*} cameraAsked (read and written: a live getter/setter)
 * @property {*} character
 * @property {*} cropControls
 * @property {*} debugLog
 * @property {*} editBase
 * @property {*} MIC_PREFS
 * @property {*} micCam (read and written: a live getter/setter)
 * @property {*} micCamHas (read and written: a live getter/setter)
 * @property {*} micCamView (read and written: a live getter/setter)
 * @property {*} micCamWhy (read and written: a live getter/setter)
 * @property {*} micEl (read live: a getter)
 * @property {*} micFaceCrop (read and written: a live getter/setter)
 * @property {*} micFaceKey (read and written: a live getter/setter)
 * @property {*} micFaceSpill (read and written: a live getter/setter)
 * @property {*} micFaceZoom (read and written: a live getter/setter)
 * @property {*} micPrefs
 * @property {*} micTarget (read live: a getter)
 * @property {*} micView (read live: a getter)
 * @property {*} repaintIntro
 */

/** @param {CameraContext} nx */
export function createCamera(nx) {
  const {
    MIC_PREFS, character, cropControls, debugLog, editBase, micPrefs, repaintIntro,
  } = nx;
  // Offered only where there is one to film with: the device list names a
  // camera before it is allowed, so the row shows without asking for it, and
  // the camera opens only once the row is turned on. Then its mirrored
  // preview sits on the card, from the plan to the last take, so you see how
  // you are framed before you start and while you read.
  const camAvailable = () => nx.micCamHas && !cameraUnavailable(window);
  async function camProbe() {
    nx.micCamHas = await hasCamera(window);
    if (nx.micCamHas && nx.micEl && nx.micView === 'intro') repaintCamRow();
  }
  async function camOpen() {
    if (nx.micCam?.stream) return true;
    nx.micCam ??= createFaceCam({ debugLog });
    try {
      await nx.micCam.open(micPrefs().camera);
      nx.micCamWhy = null;
    } catch (e) {
      nx.micCam = null;
      nx.micCamWhy = cameraRefusal(e);
      debugLog('narr', `camera: ${nx.micCamWhy}`);
      return false;
    }
    if (!nx.micCamView) {
      nx.micCamView = document.createElement('video');
      nx.micCamView.className = 'rec-cam-view';
      nx.micCamView.muted = true;
      nx.micCamView.playsInline = true;
      nx.micCamView.autoplay = true;
    }
    nx.micCamView.srcObject = nx.micCam.stream;
    nx.micCamView.play?.()?.catch?.(() => { /* muted: it plays */ });
    return true;
  }
  function camClose() {
    nx.micCam?.close();
    nx.micCam = null;
    if (nx.micCamView) { nx.micCamView.srcObject = null; nx.micCamView.remove(); }
  }
  function recorderZoom() {
    const zoom = nx.micFaceZoom ?? nx.micTarget?.clash?.faceZoom;
    return validFaceZoom(zoom) ? zoom : 1;
  }
  /** The preview, into the card that is up: the element is kept, so the picture never restarts. */
  function mountCamView(card) {
    const slot = card?.querySelector('.rec-cam-slot');
    if (slot && nx.micCamView && nx.micCam?.stream) {
      const mini = slot.classList.contains('rec-cam-mini');
      character.keyVideo(nx.micCamView, mini ? null : nx.micFaceKey ?? nx.micTarget?.clash?.faceKey, mini ? null : {
        faceCrop: nx.micFaceCrop ?? nx.micTarget?.clash?.faceCrop, faceSpill: nx.micFaceSpill ?? nx.micTarget?.clash?.faceSpill,
      });
      const zoom = mini ? 1 : recorderZoom();
      nx.micCamView.style.transform = 'scale(' + (-zoom) + ', ' + zoom + ')';
      nx.micCamView.style.transformOrigin = zoom < 1 ? 'center bottom' : '50% 40%';
      slot.appendChild(nx.micCamView);
    }
  }
  function camRow() {
    if (!camAvailable()) return '';
    const { face } = micPrefs();
    const seg = (v, label, on) => `<button type="button" tabindex="-1" data-face="${v}" aria-pressed="${on}" class="${on ? 'on' : ''}">${label}</button>`;
    const says = nx.micCamWhy
      ? `<span class="rec-check-why">${escapeHtml(nx.micCamWhy)}: your voice is recorded without it</span>`
      : face
        ? 'The words will appear under the camera. Place this window at the top of the screen with your camera so you can read while looking toward the lens.'
        : 'Record with your camera too, while you read: you are on screen with your voice, in the deck and in its exported video.';
    return `<div class="rec-cam-row"><div class="rec-line"><span class="rec-seg" role="group" aria-label="record with my camera">${
      seg('on', 'Film my face', face)}${seg('off', 'Voice only', !face)}</span></div>
      ${face && editBase() != null ? `<label class="rec-line">Behind me <select class="rec-screen" ${nx.micCam?.stream ? '' : 'disabled'}>
        <option value="off">A room</option><option value="auto" ${(nx.micFaceKey ?? nx.micTarget?.clash?.faceKey ?? 'off') !== 'off' ? 'selected' : ''}>A green or blue screen</option>
      </select></label><span class="rec-screen-why rec-warn" role="status"></span>
      <label class="rec-line"><input type="checkbox" class="rec-face-spill" ${(nx.micFaceSpill ?? nx.micTarget?.clash?.faceSpill) !== false ? 'checked' : ''}>Suppress colour spill</label>
      <div class="rec-crop"></div>
      <label class="rec-line">Size in the corner <input class="rec-face-zoom" type="number" min="0.5" max="4" step="0.25" value="${recorderZoom()}">×</label>` : ''}
      <div class="rec-cam-slot"></div>
      <div class="rec-opt-why rec-cam-says">${says}</div></div>`;
  }
  function repaintCamRow() {
    const card = nx.micEl?.querySelector('.narr-card');
    const row = card?.querySelector('.rec-cam-row');
    if (row) row.outerHTML = camRow();
    else if (nx.micView === 'intro') { repaintIntro(); return; }
    wireCamera(card);
  }
  function wireCamera(card) {
    const screen = card?.querySelector('.rec-screen');
    const cropSlot = card?.querySelector('.rec-crop');
    if (cropSlot && !cropSlot.firstChild) cropControls(cropSlot, nx.micFaceCrop ?? nx.micTarget?.clash?.faceCrop, (crop) => {
      nx.micFaceCrop = crop;
      mountCamView(card);
    });
    card?.querySelector('.rec-face-spill')?.addEventListener('change', (event) => {
      nx.micFaceSpill = event.target.checked;
      mountCamView(card);
    });
    const samplePreview = () => {
      if (!screen?.isConnected || screen.value !== 'auto') return;
      const why = card.querySelector('.rec-screen-why');
      if (!nx.micCamView?.videoWidth) {
        why.textContent = 'Waiting for the camera preview…';
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = SAMPLE_WIDTH;
      canvas.height = SAMPLE_HEIGHT;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(nx.micCamView, 0, 0, canvas.width, canvas.height);
      const key = sampleFaceKey(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height,
        nx.micFaceCrop ?? nx.micTarget?.clash?.faceCrop);
      if (key) nx.micFaceKey = key;
      else screen.value = (nx.micFaceKey ?? nx.micTarget?.clash?.faceKey ?? 'off') === 'off' ? 'off' : 'auto';
      why.textContent = key ? '' : NO_SCREEN;
      mountCamView(card);
    };
    screen?.addEventListener('change', () => {
      if (screen.value === 'auto') {
        samplePreview();
        if (nx.micCamView && !nx.micCamView.videoWidth) nx.micCamView.addEventListener('loadeddata', samplePreview, { once: true });
      } else {
        nx.micFaceKey = 'off';
        card.querySelector('.rec-screen-why').textContent = '';
        mountCamView(card);
      }
    });
    card?.querySelector('.rec-face-zoom')?.addEventListener('input', (event) => {
      const zoom = event.target.valueAsNumber;
      if (validFaceZoom(zoom)) { nx.micFaceZoom = zoom; mountCamView(card); }
    });
    card?.querySelectorAll('.rec-cam-row [data-face]').forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', async () => {
        const on = b.dataset.face === 'on';
        nx.cameraAsked = null;   // a click is newer than ?camera
        writeJson(MIC_PREFS, { ...readJson(MIC_PREFS, {}), face: on });
        nx.micCamWhy = null;
        if (on) await camOpen(); else camClose();
        if (nx.micEl && nx.micView === 'intro') repaintCamRow();
      });
    });
    mountCamView(card);
  }

  return {
    camAvailable,
    camProbe,
    camClose,
    camRow,
    repaintCamRow,
    wireCamera,
    mountCamView,
    camOpen,
  };
}
