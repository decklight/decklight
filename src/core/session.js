// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The deck session, the page's half (SPEC PRESENTING_EDITING).
//
// `decklight <deck>` writes a per-run token into the page it serves (a
// `<meta name="decklight-token">`, never into the file) and asks for it back
// on every route under /deck/. Only this document can read it: a presenter
// plugin's sandboxed frame, a page in another tab and a framed web page
// cannot, which is the whole point. So every request the runtime makes to its
// own server goes through `deckFetch`, and the few callers that cannot set a
// header (an event stream, a preview frame, an image) through `sessionUrl`.
//
// The token goes to this page's own origin, under /deck/, and nowhere else:
// a voice bridge on another port, a CDN and a deck's own `fetch` never see it.
// A page with no token (opened from disk, published, served by anything else)
// asks exactly as it always did.

const META = 'meta[name="decklight-token"]';
export const SESSION_HEADER = 'x-decklight-token';

/** This page's session token, or null when it was not served by a deck server. */
export function sessionToken() {
  if (typeof document === 'undefined') return null;
  return document.querySelector?.(META)?.getAttribute('content') || null;
}

/** Is `url` one of this page's own server routes? */
function isOwnRoute(url) {
  if (typeof location === 'undefined') return false;
  let u;
  try { u = new URL(String(url?.url ?? url), location.href); } catch { return false; }
  return u.origin === location.origin && u.pathname.startsWith('/deck/');
}

/** `init` with the session header, for a request to this page's own server; untouched for any other. */
export function withSession(url, init) {
  const token = sessionToken();
  if (!token || !isOwnRoute(url)) return init;
  const headers = new Headers(init?.headers ?? undefined);
  headers.set(SESSION_HEADER, token);
  return { ...init, headers };
}

/** `fetch`, carrying the session to this page's own server and to nothing else. */
export function deckFetch(url, init) {
  const withIt = withSession(url, init);
  return withIt === undefined ? fetch(url) : fetch(url, withIt);
}

/** A GET address that carries the session itself: for an EventSource, a frame's `src`, an image. */
export function sessionUrl(url) {
  const token = sessionToken();
  if (!token || !isOwnRoute(url)) return url;
  return `${url}${String(url).includes('?') ? '&' : '?'}t=${encodeURIComponent(token)}`;
}
