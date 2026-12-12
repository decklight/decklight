// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { normalizeDeckPath } from '../../shared/deck-identity.mjs';
import { deckFetch, sessionToken } from './session.js';
import { sharedEventSource } from './shared-events.js';
import { needsDevMode } from './devmode.js';
import { closeOnBackdrop, mountOverlay } from './overlay.js';
import { unsavedDrafts } from './drafts.js';
import { wireClicker } from './phone-clicker.js';
import { TOAST } from './durations.js';

const EDITOR_FILE = '/decklight-edit.js';

export function editorFixture() {
  return document.querySelector('script#decklight-editor-fixture')?.decklightEditor ?? null;
}

function loadEditor(version) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timer = setTimeout(() => finish(null, new Error('editor download timed out')), 8000);
    function finish(editor, error) {
      clearTimeout(timer);
      script.remove();
      if (error) reject(error);
      else resolve(editor);
    }
    script.onload = () => script.decklightEditor?.version === version
      ? finish(script.decklightEditor)
      : finish(null, new Error('the editor and the presenter are different builds'));
    script.onerror = () => finish(null, new Error('the server could not load its editor'));
    script.src = EDITOR_FILE + '?v=' + encodeURIComponent(version);
    document.head.append(script);
  });
}

export async function probeDeckServer({ config, toast, actionToast, debugLog }) {
  const bases = config.edit?.url ? [config.edit.url]
    : /^https?:$/.test(location.protocol) ? [''] : ['http://127.0.0.1:8788'];
  for (const base of bases) {
    try {
      const r = await deckFetch(base + EDIT_ROUTES.getPing.path);
      if (!r.ok) continue;
      const j = await r.json();
      if (!j?.ok) continue;
      const here = decodeURIComponent(location.pathname.split('/').pop() || '');
      if (here && j.name && here !== j.name) {
        debugLog('edit', `server edits ${j.name}, this deck is ${here} — not wiring up`);
        continue;
      }
      if (location.protocol === 'file:' && here && j.name === here) {
        const host = location.hostname ? '//' + location.hostname : '';
        const path = normalizeDeckPath(host + decodeURIComponent(location.pathname));
        const bytes = globalThis.crypto?.subtle
          ? await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(path))
          : null;
        const id = bytes && Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
        if (!id || !Array.isArray(j.fileIds) || !j.fileIds.includes(id)) {
          toast('an edit server is running for another ' + here + ': open this one with decklight ' + here, TOAST.sentence);
          continue;
        }
      }
      if (j.session === false) {
        const at = base || 'the address decklight printed';
        debugLog('edit', 'this page was not served by the editor at ' + at);
        if (location.protocol === 'file:' && j.name === here) {
          const address = new URL(base);
          if (['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname)) {
            address.pathname = '/' + encodeURIComponent(here);
            address.hash = location.hash;
            if (actionToast) actionToast('This deck is open from disk. Open the served deck to edit it.', [['Open served deck', () => location.assign(address.href)]]);
            else toast('this deck is open from disk: to edit it, open ' + at, TOAST.sentence);
          }
        }
        continue;
      }
      return { base, ping: j, editorVersion: r.headers?.get?.('x-decklight-editor-version') };
    } catch { /* there is no compatible server here */ }
  }
  return null;
}

export function createEditorConnection({ root, config, params, printMode, captureMode, instance, runtime, overlays, toast, actionToast, debugLog, debugReload }) {
  let ready = false, noTrust = false;
  let settled = Promise.resolve();
  let pending = false;
  // ── the deck update overlay (H, no-trust mode) — SPEC NO_TRUST#UPSTREAM ─────
  //
  // The author's H is the deck's own history. A PRESENTED deck has no history
  // to show — there is no edit server and no /deck/edit/history/at to preview a commit with
  // — so the same key answers the question that IS live there: has the person
  // who wrote this pushed anything since I cloned it?
  //
  // It never draws on the slides. no-trust mode is right that the audience cannot
  // act on any of this, and this is an overlay somebody opened, not a banner.
  // `''` is a REAL value here — it is the base for a deck served over http,
  // where every fetch is same-origin — so a separate flag says whether we are
  // presenting. `!deckBase` would read the empty string as "not wired" and
  // send H down the author path on exactly the decks this exists for.
  let deckBase = null;
  let upEl = null;

  function closeUpstream() { upEl?.remove(); upEl = null; }

  function upstreamRow(text, cls) {
    const d = document.createElement('div');
    d.className = cls;
    d.textContent = text;   // a commit subject is somebody else's text
    return d;
  }

  async function renderUpstream(status) {
    const list = upEl?.querySelector('.tp-list');
    if (!list) return;
    list.textContent = '';
    list.appendChild(upstreamRow(status.message ?? status.state, 'hs-remote'));
    for (const c of status.commits ?? []) {
      list.appendChild(upstreamRow(`${c.hash}  ${c.subject}`, 'tp-row'));
    }
    const actions = upEl.querySelector('.up-actions');
    actions.textContent = '';
    const button = (label, run) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'narr-prev-btn';
      b.textContent = label;
      b.addEventListener('click', run);
      actions.appendChild(b);
      return b;
    };
    button('check now', async () => {
      actions.textContent = 'checking…';
      await renderUpstream(await postUpstream(EDIT_ROUTES.postUpstreamCheck.path));
    });
    if (status.state === 'behind' && status.pull?.offered) {
      button('update the deck', async () => {
        actions.textContent = 'pulling…';
        const out = await postUpstream(EDIT_ROUTES.postUpstreamPull.path);
        if (out.reload) { debugReload('git pull'); return location.reload(); }
        // A pull that DEGRADED the label does not reload itself: swapping the
        // bytes executes nothing, so the choice to show them can wait for a
        // second, informed click.
        await renderUpstream({ ...out, commits: [], message: out.message });
        if (out.state === 'pulled') button('show it anyway', () => { debugReload('git pull — shown anyway'); location.reload(); });
      });
    } else if (status.pull && !status.pull.offered && status.state === 'behind') {
      actions.appendChild(upstreamRow(`update control off — ${status.pull.reason}`, 'hs-remote'));
    }
  }

  async function postUpstream(path) {
    try {
      const r = await deckFetch(deckBase + path, { method: 'POST' });
      return await r.json();
    } catch { return { state: 'error', message: 'the presenting server did not answer' }; }
  }

  async function openUpstream() {
    if (upEl) return closeUpstream();
    let status;
    try {
      const r = await deckFetch(deckBase + EDIT_ROUTES.getUpstream.path);
      if (!r.ok) return toast('this deck is not a tracked file in a git clone — nothing to update from', TOAST.normal);
      status = await r.json();
    } catch { return toast('deck update: the presenting server did not answer', TOAST.normal); }
    overlays.opening();
    upEl = document.createElement('div');
    upEl.className = 'decklight-theme-picker decklight-finder decklight-restore decklight-history';
    upEl.innerHTML =
      '<div class="tp-panel"><div class="tp-side">'
      + '<div class="tp-filter">Deck update — Esc closes</div>'
      + '<div class="tp-list" role="listbox" aria-label="Upstream commits"></div>'
      + '<div class="up-actions tr-actions"></div></div></div>';
    closeOnBackdrop(upEl, closeUpstream);
    mountOverlay(root, upEl, { label: 'Deck update', dialog: () => upEl?.querySelector('.tp-panel') });
    await renderUpstream(status);
  }

  overlays.register({
    isOpen: () => !!upEl,
    close: closeUpstream,
    transient: true,
    keydown: (e) => e.key === 'Escape' && (closeUpstream(), true),
  });

  function cannot(what) {
    if (!ready) return "one moment — the deck is still connecting to its server; " + what + " again";
    if (noTrust) return 'this deck is open without trust — ' + what + ' needs write mode: open it again and say you trust it, or pass --trust';
    return needsDevMode(what, location);
  }
  const refuse = (what, duration = 3200) => () => toast(cannot(what), duration);
  const nothing = () => {};
  const empty = () => [];
  const history = {
    open: () => noTrust ? openUpstream() : toast('the progress bar moved to J — ' + cannot('history'), TOAST.long),
    close: closeUpstream, list: empty,
  };
  const readOnly = {
    available: () => false, served: () => noTrust, noTrust: () => noTrust,
    elementEditOn: () => false, base: () => null, probed: () => ready,
    locked: () => false, pageId: () => "", settled: () => settled, cannot,
    running: () => null, wizards: empty, agents: empty, reviewFindings: empty,
    history, restore: { open: refuse('history'), close: nothing, list: empty },
    commit: { open: refuse('committing'), close: nothing, state: () => null },
    wizard: refuse('configuring an engine'),
    deckHistory: (dir) => refuse(dir === 'undo' ? 'undoing' : 'redoing')(),
    toggleAgentAsk: refuse('asking an agent'),
    toggleEdit: refuse('editing'),
    onElementEditChange: nothing, onLockChange: nothing,
  };

  function connectPresenting(base, ping) {
    noTrust = true;
    deckBase = base;
    const es = sharedEventSource(base + EDIT_ROUTES.getEvents.path);
    es.onerror = () => {
      if (!markSessionEnded(es)) return;
      const reload = () => {
        if (unsavedDrafts().length) { setTimeout(reload, 400); return; }
        debugReload('the deck server was started again');
        location.reload();
      };
      reload();
    };
    wireClicker(instance, runtime, base, es, ping);
  }

  function start(fixture, install) {
    if (fixture) {
      settled = install(fixture);
      return;
    }
    const bundled = !!document.querySelector('meta[name="decklight-bundled"]');
    if (printMode || captureMode || params.has('embedded') || (bundled && !sessionToken())) {
      ready = true;
      return;
    }
    pending = true;
    settled = (async () => {
      // A regular web page or a published deck has no Decklight session.
      if (location.protocol !== 'file:' && !sessionToken()) return;
      const connection = await probeDeckServer({ config, toast, actionToast, debugLog });
      if (!connection || connection.ping.session !== true || location.protocol === 'file:') return;
      const { base, ping, editorVersion } = connection;
      if (new URL(base || location.href, location.href).origin !== location.origin) return;
      if (ping.noTrust) {
        connectPresenting(base, ping);
        return;
      }
      if (bundled) return;
      if (editorVersion !== __DECKLIGHT_VERSION__) {
        toast('This deck’s presenter and edit server are different builds. Refresh the deck’s runtime to edit it.', TOAST.error);
        return;
      }
      await install(await loadEditor(editorVersion), connection);
    })().catch((error) => {
      debugLog('edit', error.message);
      toast('Could not start the editor: ' + error.message, TOAST.sentence);
    }).finally(() => { pending = false; ready = true; });
  }

  return { readOnly, start, connectPresenting, call: (fn) => pending ? settled.then(fn) : fn() };
}

// A refused stream after a restart needs a new session. Reload once per stale token.
export function markSessionEnded(es) {
  if (es.readyState !== 2) return false;
  const token = sessionToken();
  if (!token) return false;
  try {
    if (sessionStorage.getItem('decklight-session-reload') === token) return false;
    sessionStorage.setItem('decklight-session-reload', token);
  } catch { return false; }
  return true;
}
