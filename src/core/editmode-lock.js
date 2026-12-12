// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The deck's lock as this page shows it, and why the page cannot write right
// now, said for a toast.
//
// A section of editmode.js until it was cut along its banners.

import { needsDevMode } from './devmode.js';
import { deckFetch } from './session.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { TOAST } from './durations.js';

/**
 * The lock chip, flipping the lock, and `cannot`.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createLock(ctx) {
  const { root, toast } = ctx;
  // ── the lock (PRESENTING) ─────────────────────────────────────────────────
  // Editing is on from the moment write mode answers; the lock is the one
  // switch that turns changes off, to avoid making one by mistake, and back
  // on. The state is the SERVER's (POST /deck/edit/lock), so every tab and
  // the agent see the same thing; this is what the page shows of it: a chip
  // while locked, the bar gone, and every author affordance saying so, since
  // `available()` is false until it is lifted.
  /**
   * Why this page cannot write right now, for a toast. Three answers, in the
   * order they are true: the deck is locked (your own, and a click away),
   * it was opened without trust (the flag's doing, and the flag's to undo),
   * or nothing serves it that takes edits (the command to run).
   */
  function cannot(what) {
    // Every write reloads every page, and a key pressed in the moment between
    // the reload and the new page's probe answering finds no server YET: that
    // is not "run decklight", it is "one moment".
    if (!ctx.probed) return `one moment — the deck is still connecting to its server; ${what} again`;
    if (ctx.served && ctx.locked) return `the deck is locked — unlock it from the palette or the 🔒 chip, then ${what}`;
    if (ctx.served && ctx.noTrust) return `this deck is open without trust — ${what} needs write mode: open it again and say you trust it, or pass --trust`;
    return needsDevMode(what, location);
  }
  let lockChip = null;
  function paintLockChip() {
    if (!ctx.locked || !ctx.served || ctx.noTrust) { lockChip?.remove(); lockChip = null; return; }
    if (!lockChip) {
      lockChip = document.createElement('div');
      lockChip.className = 'decklight-lock-chip';
      lockChip.setAttribute('role', 'status');
      lockChip.tabIndex = 0;
      lockChip.title = 'the deck is locked: nothing you do here changes the file — click to unlock';
      const flip = () => toggleLock();
      lockChip.addEventListener('click', flip);
      lockChip.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
      root.appendChild(lockChip);
    }
    lockChip.textContent = '🔒 locked — click to unlock';
  }
  function setLocked(on) {
    if (on === ctx.locked) return;
    ctx.locked = on;
    ctx.editAvailable = ctx.served && !ctx.noTrust && !ctx.locked;
    ctx.syncEditing();   // the bar and its selection go with the capability
    paintLockChip();
    for (const fn of lockListeners) fn(ctx.locked);
    toast(ctx.locked ? 'deck locked — nothing changes the file until you unlock it' : 'deck unlocked', TOAST.short);
  }
  const lockListeners = new Set();
  /** Flip the lock on the server; every page, this one included, follows the channel. */
  async function toggleLock(want = !ctx.locked) {
    if (!ctx.served || ctx.noTrust) { toast('this deck is open without trust (--no-trust) — there is no lock to turn', TOAST.normal); return; }
    try {
      const r = await deckFetch(ctx.editBase + EDIT_ROUTES.postLock.path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ locked: want }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || `the server said ${r.status}`);
      setLocked(j.locked === true);
    } catch (e) {
      toast(`could not ${want ? 'lock' : 'unlock'} the deck — ${e.message}`, TOAST.long);
    }
  }
  return {
    cannot,
    paintLockChip,
    setLocked,
    lockListeners,
    toggleLock,
  };
}
