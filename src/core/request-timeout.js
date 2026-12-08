// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/** How long an editor read or write may go unanswered before it fails visibly. */
export const FETCH_TIMEOUT_MS = 8000;

/** What the toast says when the edit server was never even asked — under 60 chars, the toasts' slice. */
export function stalledMessage(ms = FETCH_TIMEOUT_MS) {
  return `no answer in ${Math.round(ms / 1000)}s — the edit server may be busy`;
}

/**
 * `fetch` that rejects after `ms` instead of waiting forever. A timeout rejects
 * with a plain Error carrying `stalledMessage()` (never the browser's own
 * "signal is aborted" wording, which says nothing an author can act on); any
 * other failure, and any answer, passes through untouched. A caller's own
 * `signal` in `init` still wins — it is honored alongside the timer.
 */
export async function requestWithDeadline(url, init = {}, { ms = FETCH_TIMEOUT_MS, fetchFn, committing = () => false }) {
  const ctl = new AbortController();
  let stalled = false;
  const timer = setTimeout(() => { stalled = true; ctl.abort(); }, ms);
  const outer = init.signal;
  const cancel = () => ctl.abort(outer.reason);
  if (outer?.aborted) cancel();
  else outer?.addEventListener('abort', cancel, { once: true });
  try {
    return await fetchFn(url, { ...init, signal: ctl.signal });
  } catch (e) {
    throw stalled ? new Error(committing() ? 'the edit server is busy: git is committing' : stalledMessage(ms)) : e;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', cancel);
  }
}
