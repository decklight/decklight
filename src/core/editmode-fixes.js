// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// What editmode adds around the quick-fix review (fixreview.js): the review
// itself wired to this page, the commit window drafted after a reviewed
// apply reloads, and the two settings that turn reviewing on and off.
//
// A section of editmode.js until it was cut along its banners.

import { askReviewOn, createFixReview, fixReviewOn, setAskReview, setFixReview } from './fixreview.js';
import { TOAST } from './durations.js';

/**
 * The fix review, its commit draft after the reload, and its two toggles.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createFixGlue(ctx) {
  const { captionsOn, debugLog, openCommit, overlays, previewQuery, root, speak, toast, toggleCaptions, writeFetch } = ctx;
  // ── a quick fix, reviewed before it lands (#907, fixreview.js) ───────────
  // Check deck…'s fixes are held by the server as a candidate; this is the
  // two-pane view that walks it, decides it slide by slide and applies it.
  const fixReview = createFixReview({
    root, overlays, toast, base: () => ctx.editBase, previewQuery, captionsOn, toggleCaptions, writeFetch, speak,
  });
  const FIX_COMMIT_KEY = 'decklight-fix-commit:' + location.pathname;
  /** The page a reviewed apply reloaded: the commit window, its message drafted. */
  function commitDraftAfterReload() {
    let kept = null;
    try { kept = JSON.parse(sessionStorage.getItem(FIX_COMMIT_KEY) || 'null'); sessionStorage.removeItem(FIX_COMMIT_KEY); } catch { /* nothing kept */ }
    if (!kept?.subject || Date.now() - kept.at > 30000) return;
    debugLog('check', `reviewed fix applied — ${kept.said ?? kept.subject}`);
    if (!ctx.commitNow?.canWrite) return;   // no git in this session: the toast before the reload said it all
    openCommit({ draft: kept.body ? `${kept.subject}\n\n${kept.body}` : kept.subject });
  }
  function toggleFixReview() {
    const on = !fixReviewOn();
    setFixReview(on);
    toast(on ? 'quick fixes: reviewed side by side before they land' : 'quick fixes: land at once, as one undo entry and one commit', TOAST.normal);
  }
  function toggleAskReview() {
    const on = !askReviewOn();
    setAskReview(on);
    toast(on ? 'agent asks: reviewed side by side before they land' : 'agent asks: land at once, as one undo entry and one commit', TOAST.normal);
  }
  return {
    fixReview,
    commitDraftAfterReload,
    toggleFixReview,
    toggleAskReview,
  };
}
