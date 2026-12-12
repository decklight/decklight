// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Publishing: the one row that reaches off this machine. The first call asks
// and arms, the second publishes.
//
// A section of editmode.js until it was cut along its banners.

import { deckFetch } from './session.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { TOAST } from './durations.js';

/**
 * The Publish row.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createPublishing(ctx) {
  const { armMark, debugLog, markConfirmed, progress, renderTheme, toast } = ctx;
  // ── publishing: the one row that reaches off this machine ────────────────
  //
  // Every other hand-over row writes a file next to the deck. This one pushes
  // a page anybody can read, and `Z` does not take that back — so the row is
  // two presses. The first asks the server what publishing WOULD do and says
  // it: the remote, the branch, the URL somebody will be sent. The second,
  // within the arming window, does it. Doing nothing disarms it, which is the
  // cheapest possible "no".
  const PUBLISH_ARM_MS = 20000;
  let publishArmed = 0;
  let publishPlan = null;
  // The confirmed half, on its own: a publish resumed after marking its theme
  // has been confirmed already, and does not ask twice.
  async function publishNow() {
    const { theme } = renderTheme() ?? {};
    if (markConfirmed(theme, { publish: true })) return;
    // The plan already said whether this deck still needs flattening, so the
    // line describes what is actually about to happen rather than the longer
    // of the two things it might be.
    const run = progress(publishPlan?.bundled === false
      ? 'publishing — pushing the deck…'
      : 'publishing — bundling the deck and pushing it…');
    try {
      const r = await deckFetch(ctx.editBase + EDIT_ROUTES.postPublish.path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        // the theme on screen is the one the published page opens on
        body: JSON.stringify(theme ? { theme } : {}),
      });
      const j = await r.json().catch(() => ({}));
      if (j.unmarked) { armMark(j.unmarked, theme, run, { bundles: true }); return; }
      if (!r.ok || !j.ok) throw new Error(j.error || `the server said ${r.status}`);
      run.done(j.url ? `published — ${j.url}` : `published — pushed to ${j.remote} ${j.branch}`, 9000);
      debugLog('publish', j.url ?? `${j.remote} ${j.branch}`);
    } catch (e) {
      run.done(`could not publish — ${e.message}`, 6000);
      debugLog('publish', `failed: ${e.message}`);
    }
  }
  async function publishDeck() {
    // Confirmed already, and stopped only to ask about an unmarked theme: this
    // press answers that question, not the "publish?" one again.
    const markPending = ctx.markArmed?.ref && Date.now() - ctx.markArmed.at < PUBLISH_ARM_MS;
    if (markPending || (publishArmed && Date.now() - publishArmed < PUBLISH_ARM_MS)) {
      publishArmed = 0;
      await publishNow();
      return;
    }
    try {
      const r = await deckFetch(ctx.editBase + EDIT_ROUTES.getPublishPlan.path);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || `the server said ${r.status}`);
      // Never arm something that cannot happen: publish signs the deck and
      // refuses rather than publishing it unsigned, so a machine that cannot
      // is told now — not after a confirmation the publish was never going to
      // honour. The sentence is the SERVER's, shown as it arrived: the runtime
      // is not allowed to know what does the signing (test/sign.test.mjs).
      if (!j.signing) { toast(`cannot publish — ${j.why}`, TOAST.linger); return; }
      publishArmed = Date.now();
      publishPlan = j;
      toast(`publish to ${j.remote} ${j.branch}${j.url ? ` → ${j.url}` : ''}?`
        + ' — pick the row again to confirm', TOAST.linger);
    } catch (e) {
      toast(`could not publish — ${e.message}`, TOAST.read);
    }
  }
  return {
    PUBLISH_ARM_MS,
    publishNow,
    publishDeck,
  };
}
