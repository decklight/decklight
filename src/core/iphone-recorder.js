// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { escapeHtml } from '../../shared/escape.mjs';
import { wavPcm } from './narration-wav.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { deckFetch, fetchEditRoute } from './session.js';

const { path } = EDIT_ROUTES.postNarrationIPhone;

export async function iphoneRecorderAvailable(base) {
  if (base == null || new URL(base || '.', location.href).origin !== location.origin) return false;
  try {
    const reply = await deckFetch(base + path, { signal: AbortSignal.timeout(3000) });
    return reply.ok && (await reply.json()).available === true;
  } catch { return false; }
}

export function createIPhoneRecorder(base, onState) {
  let key, disposed = false, timer;
  const abort = new AbortController();

  const send = async (action, data, { signal = abort.signal, keepalive = false } = {}) => {
    const ms = action === 'pair' ? 45_000 : 25_000;
    const reply = await fetchEditRoute(EDIT_ROUTES.postNarrationIPhone, base, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, key, ...data }),
      signal,
      keepalive,
    }, { ms });
    if (reply.ok && (action === 'wav' || action === 'face')) return reply;
    const value = await reply.json().catch(() => null);
    if (!reply.ok || !value?.ok) throw new Error(value?.error || 'The Mac recorder could not reach your iPhone.');
    return value;
  };

  const release = () => send('disconnect', {}, { signal: AbortSignal.timeout(2000), keepalive: true }).catch(() => {});
  const close = () => {
    disposed = true;
    clearTimeout(timer);
    abort.abort();
    window.removeEventListener('pagehide', close);
    if (key) release();
  };

  async function heartbeat() {
    try { onState(await send('status')); }
    catch (error) { if (!disposed) onState({ ready: false, online: false, error: error.message }); }
    if (!disposed) timer = setTimeout(heartbeat, 800);
  }

  return {
    close,
    async pair() {
      // If the card closes during pairing, finish the request so the new
      // listener can be explicitly released rather than waiting for its lease.
      const pairing = await send('pair', {}, { signal: AbortSignal.timeout(45_000) });
      key = pairing.key;
      if (disposed) { release(); throw new Error('The recording screen closed.'); }
      window.addEventListener('pagehide', close, { once: true });
      heartbeat();
      return pairing;
    },
    cue: (script) => send('cue', { script }),
    start: (script, rate) => send('start', { script, rate }),
    discard: () => send('discard').catch(() => {}),
    finish: (id) => send('finish', { id }),
    wav: async (id) => (await send('wav', { id })).arrayBuffer(),
    face: async (id) => (await send('face', { id })).blob(),
    async waitFor(predicate, message, { id, signal, ms = 7500 } = {}) {
      const stop = signal ? AbortSignal.any([abort.signal, signal]) : abort.signal;
      const deadline = Date.now() + ms;
      do {
        const status = await send('status', {}, { signal: stop });
        if (id && status.id !== id) throw new Error('This iPhone take was discarded.');
        if (id && status.state === 'failed') throw new Error(status.error);
        if (predicate(status)) return;
        await new Promise((resolve) => setTimeout(resolve, 220));
        stop.throwIfAborted();
      } while (Date.now() < deadline);
      throw new Error(message);
    },
  };
}

// The camera source and its controls are installed only in write mode.
export function createIPhoneSource({ editBase, changed: onChange, pairing, mac }) {
  let micPhone = null, micPairing = null, micPhoneState = {}, micPhoneError = null;
  let micPhoneAvailable = false;

  function iphoneSourceRow() {
    if (!micPhoneAvailable) return '';
    const error = micPhoneError || (micPhoneState.online ? null : micPhoneState.error);
    const status = micPhoneState.ready ? 'iPhone ready'
      : micPhoneState.online ? 'Waiting for the iPhone camera and microphone…'
        : 'Scan this code in Decklight Recorder, then enable the camera and mic.';
    return `<div class="rec-sect">Recording device</div><div class="rec-iphone">
      ${!micPhone ? '<button type="button" class="rec-chip" data-iphone="pair">Pair iPhone</button>'
    : `<div class="rec-line" role="status">${micPairing ? status : 'Creating pairing code…'}</div>
      ${micPairing && !micPhoneState.online ? `<div class="rec-iphone-pair">
        <img alt="Decklight Recorder pairing QR code" width="176" height="176" src="data:image/svg+xml,${encodeURIComponent(micPairing.qr)}">
        <button type="button" class="rec-chip" data-iphone="copy">Copy pairing link</button>
      </div>` : ''}
      <button type="button" class="rec-chip" data-iphone="disconnect">Use Mac inputs</button>`}
      ${error ? `<div class="rec-line rec-warn" role="alert">${escapeHtml(error)}</div>` : ''}
    </div>`;
  }

  function closeIPhone() {
    micPhone?.close();
    micPhone = micPairing = micPhoneError = null;
    micPhoneState = {};
  }

  function wireIPhone(card) {
    card.querySelector('[data-iphone="pair"]')?.addEventListener('click', async () => {
      micPhoneError = null;
      const phone = micPhone = createIPhoneRecorder(editBase(), (state) => {
        if (micPhone !== phone) return;
        const changed = state.ready !== micPhoneState.ready || state.online !== micPhoneState.online
          || state.error !== micPhoneState.error;
        micPhoneState = state;
        if (changed) onChange();
      });
      pairing();
      onChange();
      try {
        const offer = await phone.pair();
        if (micPhone !== phone) return;
        micPairing = offer;
      } catch (error) {
        if (micPhone !== phone) return;
        closeIPhone();
        micPhoneError = error.message;
        mac();
      }
      onChange();
    });
    card.querySelector('[data-iphone="disconnect"]')?.addEventListener('click', () => {
      closeIPhone();
      onChange();
      mac();
    });
    card.querySelector('[data-iphone="copy"]')?.addEventListener('click', async (event) => {
      try {
        await navigator.clipboard.writeText(micPairing.link);
        event.target.textContent = 'Copied';
      } catch {
        const field = document.createElement('input');
        field.className = 'narr-input';
        field.readOnly = true;
        field.setAttribute('aria-label', 'Pairing link');
        field.value = micPairing.link;
        event.target.after(field);
        field.select();
      }
    });
  }

  /** The phone acknowledges capture before the card shows REC. Each beat ends
   * with a movie and WAV delivered through the paired listener. */
  async function capture(slide, index, text, rate, { waitForEnd, phase, running, received }) {
    const phone = micPhone;
    const stop = new AbortController();
    const ended = waitForEnd();
    phase('phone-start');
    const starting = (async () => {
      await phone.waitFor(({ ready }) => ready, 'Wait for your iPhone to be ready.', { signal: stop.signal });
      stop.signal.throwIfAborted();
      return phone.start({ slide, beat: index + 1, text }, rate);
    })();
    let id;
    try {
      const ack = starting.then(async (result) => {
        id = result.id;
        await phone.waitFor(({ state }) => state === 'recording' || state === 'held',
          'The iPhone did not start recording.', { id, signal: stop.signal });
        return 'recording';
      });
      let how = await Promise.race([ended, ack]);
      if (how === 'recording') {
        phase('rec');
        how = await ended;
      }
      if (!running()) return 'stop';
      if (how !== 'next') {
        stop.abort();
        await starting.catch(() => {});
        await phone.discard();
        return how;
      }

      phase('phone-save');
      await phone.finish(id);
      await phone.waitFor(({ state }) => state === 'uploading' || state === 'complete',
        'The iPhone did not send the take. Check its connection and retry.', { id, ms: 60_000 });
      await phone.waitFor(({ state }) => state === 'complete',
        'Decklight did not finish receiving the take.', { id, ms: 175_000 });
      const [wav, face] = await Promise.all([phone.wav(id), phone.face(id)]);
      const audio = wavPcm(wav);
      if (!audio || audio.rate !== rate || !face.size) throw new Error('Decklight did not receive a complete iPhone take.');
      await phone.discard();
      if (!running()) return 'stop';
      received(audio.pcm, face);
      phase(null);
      return 'next';
    } catch (error) {
      if (!running()) return 'stop';
      await phone.discard();
      if (!running()) return 'stop';
      phase('phone-error', error.message);
      return waitForEnd();
    } finally { stop.abort(); }
  }
  function actions(more) {
    return micPhone ? `<div class="rec-iphone-actions">
          <button type="button" class="rec-chip" data-iphone-take="next" disabled>${more ? 'Next beat' : 'Finish beat'}</button>
          <button type="button" class="rec-chip" data-iphone-take="retake" disabled>Redo beat</button>
          <button type="button" class="rec-chip" data-iphone-take="stop">Stop recording</button>
        </div>` : '';
  }
  function wireActions(card, onAction) {
    for (const button of card.querySelectorAll('[data-iphone-take]')) {
      button.addEventListener('click', () => onAction(button.dataset.iphoneTake));
    }
  }
  function paintStatus(card, el, phase, message) {
    if (!micPhone) return false;
      for (const button of card?.querySelectorAll('[data-iphone-take]') ?? []) {
        button.disabled = button.dataset.iphoneTake === 'next' ? phase !== 'rec'
          : button.dataset.iphoneTake === 'retake' ? phase !== 'rec' && phase !== 'phone-error' : false;
      }
      const text = {
        'phone-start': 'Starting the iPhone…',
        'phone-save': 'Receiving the iPhone take…',
        'phone-error': typeof message === 'string' ? message : 'The iPhone take could not be saved.',
      }[phase];
      if (text) {
        el.textContent = text;
        return true;
      }
    return false;
  }
  return {
    async probe() { micPhoneAvailable = await iphoneRecorderAvailable(editBase()); },
    get phone() { return micPhone; },
    get ready() { return !!micPairing && !!micPhoneState.ready; },
    cue(slide, index, text) { if (micPairing) micPhone?.cue({ slide, beat: index + 1, text }).catch(() => {}); },
    sourceRow: iphoneSourceRow, wireSource: wireIPhone, close: closeIPhone,
    actions, wireActions, paintStatus, capture,
  };
}
