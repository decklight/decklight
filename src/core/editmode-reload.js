// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Reloads in write mode: one that waits for what is typed, the deck changed
// on disk by something else, and the edit server gone.
//
// Three sections of editmode.js until it was cut along its banners.

import { draftList, heldReloadText, unsavedDrafts } from './drafts.js';
import { reloadLine } from './debuglog.js';
import { landing } from './outside-edit.js';
import { TOAST } from './durations.js';

/**
 * The held reload, an outside change landing in place, and the offline notice.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createReloadHandling(ctx) {
  const { debugLog, debugReload, errText, instance, root, runtime, toast } = ctx;
  // ── a reload that waits for what is typed (drafts.js) ────────────────────
  // The file changed, so the page reloads; but not over a sentence half typed
  // into the notes, the HTML editor, a comment or the agent prompt. While
  // anything is held, a bar says the deck changed and what it waits on, and
  // the page reloads by itself the moment that is saved or closed. Reload now
  // is there for the author who would rather have the new deck.
  // the two notices (held, disconnected) share one stack at the top centre
  let alertsEl = null;
  function showAlert(el) {
    if (!alertsEl) {
      alertsEl = document.createElement('div');
      alertsEl.className = 'decklight-alerts';
      root.appendChild(alertsEl);
    }
    alertsEl.appendChild(el);
  }
  function dropAlert(el) {
    el?.remove();
    if (alertsEl && !alertsEl.childElementCount) { alertsEl.remove(); alertsEl = null; }
  }
  let heldEl = null;
  let heldTimer = 0;
  let heldWhy = '';
  function reloadWhenSafe(why) {
    heldWhy = why;
    const drafts = unsavedDrafts();
    if (!drafts.length) { reloadHeld(); return; }
    if (!heldTimer) {
      debugLog('edit', `reload held — ${why} · waiting on ${draftList(drafts)}`);
      heldTimer = setInterval(() => { if (unsavedDrafts().length) paintHeld(); else reloadHeld(); }, 400);
    }
    paintHeld();
  }
  function paintHeld() {
    if (!heldEl) {
      heldEl = document.createElement('div');
      heldEl.className = 'decklight-held';
      heldEl.setAttribute('role', 'alert');
      const text = document.createElement('span');
      text.className = 'held-text';
      const now = document.createElement('button');
      now.type = 'button';
      now.className = 'held-now';
      now.textContent = 'Reload now';
      now.title = 'reload at once: what is not saved yet is lost';
      now.addEventListener('click', () => { debugLog('edit', 'reload now — unsaved work dropped'); reloadHeld(); });
      heldEl.append(text, now);
      showAlert(heldEl);
    }
    heldEl.querySelector('.held-text').textContent = heldReloadText(unsavedDrafts());
  }
  function reloadHeld() {
    clearInterval(heldTimer);
    heldTimer = 0;
    dropAlert(heldEl);
    heldEl = null;
    debugReload(heldWhy);
    landHeld();
    // cancelable, for whatever has to see the reload without having it (the
    // engine harness, which a real reload would end)
    if (root.dispatchEvent(new CustomEvent('decklight:reload', { cancelable: true, detail: { why: heldWhy } }))) location.reload();
  }

  // ── the deck changed on disk (PRESENTING_EDITING, outside edits) ─────────
  // The server compares what the pages show with the file now
  // (cli/outside-edit.mjs) and says what changed. When only slides' own
  // markup did, it sends that markup and the page swaps those slides in place:
  // no reload, the speaker window and the docked panels left where they are.
  // Anything else reloads, and lands by the rule in outside-edit.js: a page
  // that is editing goes to what changed, any other stays on its content.
  // An open draft holds a patch as it holds a reload: the change waits, then
  // reloads. An older server sends no `land`, and that is the plain reload.
  const heldLands = [];
  let heldSaid = null;
  /** This page goes to what changed: it may edit, and is not presenting full screen. */
  const follows = () => ctx.editAvailable && !document.fullscreenElement;
  function fileChanged(data) {
    const why = reloadLine(data, ctx.PAGE_ID);
    let p = null;
    try { p = JSON.parse(data); } catch { /* an older server: a bare reload */ }
    const land = p?.land && typeof p.land === 'object' ? p.land : null;
    if (p?.patch && land && !heldTimer && !unsavedDrafts().length && patchInPlace(p.patch, land, why)) return;
    if (land) { heldLands.push(land); heldSaid = typeof p.reload === 'string' ? p.reload : null; }
    reloadWhenSafe(why);
  }
  /** The reload lands where the changes it waited for say, and the author hears what changed once it has. */
  function landHeld() {
    if (!heldLands.length) return;
    const to = landing(instance.state, heldLands.splice(0), { follow: follows() });
    try { history.replaceState(history.state, '', `#/${to.slide}/${to.step}`); } catch { /* the reload opens where the hash was */ }
    if (heldSaid && follows()) {
      try { sessionStorage.setItem(ctx.SAID_KEY, JSON.stringify({ said: heldSaid, t: Date.now() })); } catch { /* said in the log only */ }
    }
    heldSaid = null;
  }
  /**
   * The changed slides' new markup, swapped in where the old ones are, each
   * brought up to date as load does it (instance.refreshSlide). False when
   * the page cannot follow, and the caller reloads: a deck of chapters, a
   * slide count the file does not have, something live on the slide (a
   * terminal, a video, a frame: a swap would be a dead copy).
   */
  function patchInPlace(patch, land, why) {
    const secs = instance._sections ?? [];
    if (!instance.sync || !instance.refreshSlide || runtime.slideOpsInPlace?.() === false) return false;
    if (!Array.isArray(patch.slides) || !patch.slides.length || patch.total !== secs.length) return false;
    const swaps = [];
    for (const s of patch.slides) {
      const old = secs[(s?.slide ?? 0) - 1];
      if (!old || typeof s.html !== 'string') return false;
      const tpl = document.createElement('template');
      tpl.innerHTML = s.html;
      const fresh = tpl.content.firstElementChild;
      if (!fresh || fresh.tagName !== 'SECTION' || tpl.content.childElementCount !== 1) return false;
      if (old.querySelector(ctx.LIVE) || fresh.querySelector(ctx.LIVE)) return false;
      // a chapter starting or ending is the deck's, not the slide's: read once, when the deck loads
      if (old.getAttribute('data-module') !== fresh.getAttribute('data-module')) return false;
      swaps.push({ old, fresh, n: s.slide });
    }
    const follow = follows();
    const here = { slide: instance.state.slide, step: instance.state.step };
    try {
      for (const { old, fresh } of swaps) old.replaceWith(fresh);
      instance.sync();
      for (const { fresh } of swaps) instance.refreshSlide(fresh, { charts: true, math: true, svgs: [fresh], code: [fresh] });
      // the author goes to the first slide changed; a presenter stays, and the
      // slide on screen, if it was one, shows again at its step (clamped)
      const to = landing(here, [land], { follow });
      if (to.slide !== here.slide || swaps.some(({ n }) => n === to.slide)) instance.goto(to.slide, to.step, { force: true });
      // the speaker window's previews load the deck again (speaker.js)
      runtime.deckRev = (runtime.deckRev ?? 0) + 1;
      runtime.afterSlideOp?.();
      for (const { n } of swaps) ctx.notesRefresh?.(n);
      if (ctx.menuTarget && swaps.some(({ n }) => n === ctx.menuTarget.slide)) ctx.closeElementMenu();
      instance._notify();
    } catch (e) {
      // the page is part way: the file is right, so the page reloads to it
      debugLog('edit', `outside edit in place failed (${errText(e)}) — reloading`);
      heldLands.push(land);
      reloadWhenSafe(why);
      return true;
    }
    debugLog('edit', `↺ in place — ${why}`);
    if (follow) toast(why, TOAST.short);
    return true;
  }

  // ── the edit server gone ─────────────────────────────────────────────────
  // The live-reload stream is the page's line to the server: when it drops
  // and does not come straight back, nothing typed here can be saved, and the
  // author hears that now rather than from the first save that fails. The
  // browser keeps retrying; the sign goes once it reconnects.
  const OFFLINE_GRACE_MS = 1500;   // a blip (a server restarting) is not worth a sign
  let offline = false;
  let offlineTimer = 0;
  let offlineEl = null;
  function setOffline(on) {
    offline = on;
    if (on) {
      if (!offlineEl) {
        offlineEl = document.createElement('div');
        offlineEl.className = 'decklight-offline';
        offlineEl.setAttribute('role', 'alert');
        offlineEl.textContent = '⚠ disconnected: the edit server is not answering, so nothing can be saved until it is back';
        showAlert(offlineEl);
      }
      debugLog('edit', 'disconnected from the edit server');
    } else {
      dropAlert(offlineEl);
      offlineEl = null;
      debugLog('edit', 'reconnected to the edit server');
      toast('reconnected: edits save again', TOAST.short);
    }
  }
  return {
    reloadWhenSafe,
    fileChanged,
    OFFLINE_GRACE_MS,
    get offline() { return offline; },
    get offlineTimer() { return offlineTimer; }, set offlineTimer(v) { offlineTimer = v; },
    setOffline,
  };
}
