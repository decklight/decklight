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

import { EDIT_RELAY_PATHS, EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { FETCH_TIMEOUT_MS, requestWithDeadline } from './request-timeout.js';

const JOB_TIMEOUT_MS = 10 * 60_000;
const UPLOAD_TIMEOUT_MS = 2 * 60_000;
const BRIDGE_TIMEOUT_MS = 2 * 60_000;
const LONG_JOBS = new Set([
  EDIT_ROUTES.postAgent, EDIT_ROUTES.postCheckFix, EDIT_ROUTES.postDesignSystemMigrate,
  EDIT_ROUTES.postEnhance, EDIT_ROUTES.postRewrite, EDIT_ROUTES.postReview,
  EDIT_ROUTES.postCandidateAdjust, EDIT_ROUTES.postExport, EDIT_ROUTES.postPublish,
  EDIT_ROUTES.postNarrationLipsync, EDIT_ROUTES.postNarrationRealign, EDIT_ROUTES.postTranslate,
  EDIT_ROUTES.postMarketplaceAdd, EDIT_ROUTES.postMarketplaceUpdate, EDIT_ROUTES.postMarketplaceCheck,
  EDIT_ROUTES.postCommitPlan, EDIT_ROUTES.postCommitSubject, EDIT_ROUTES.postCommitSplit,
  EDIT_ROUTES.postCommitPush, EDIT_ROUTES.postWizard, EDIT_ROUTES.postUpstreamPull,
  EDIT_ROUTES.postReviewSubmit,
].map(({ path }) => path));
const UPLOADS = new Set([EDIT_ROUTES.postAsset.path, EDIT_ROUTES.postNarrationRecord.path]);

const META = 'meta[name="decklight-token"]';
export const SESSION_HEADER = 'x-decklight-token';

/** This page's session token, or null when it was not served by a deck server. */
export function sessionToken() {
  if (typeof document === 'undefined') return null;
  return document.querySelector?.(META)?.getAttribute('content') || null;
}

function routeAddress(url) {
  if (typeof location === 'undefined') return null;
  try { return new URL(String(url?.url ?? url), location.href); } catch { return null; }
}

/** Is this URL one of this page's own server routes? */
function isOwnRoute(url) {
  const address = routeAddress(url);
  return !!address && address.origin === location.origin && address.pathname.startsWith('/deck/');
}

/** `init` with the session header, for a request to this page's own server; untouched for any other. */
export function withSession(url, init) {
  const token = sessionToken();
  if (!token || !isOwnRoute(url)) return init;
  const headers = new Headers(init?.headers ?? undefined);
  headers.set(SESSION_HEADER, token);
  return { ...init, headers };
}

function fetchWithSession(url, init) {
  const withIt = withSession(url, init);
  return withIt === undefined ? fetch(url) : fetch(url, withIt);
}

/** The shared deadline for requests to the edit server. The event stream is separate. */
function deckDeadline(url, method) {
  const address = routeAddress(url);
  if (!address || (address.origin !== location.origin && !['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname))) return null;
  const path = address.pathname;
  if (!path?.startsWith('/deck/') || path === EDIT_ROUTES.getEvents.path) return null;
  if (method === 'POST' && UPLOADS.has(path)) return UPLOAD_TIMEOUT_MS;
  if (method === 'POST' && LONG_JOBS.has(path)) return JOB_TIMEOUT_MS;
  if (path === EDIT_ROUTES.postTts.path || path.startsWith(EDIT_ROUTES.postTts.path + '/')
    || path.startsWith(EDIT_RELAY_PATHS.lipSync + '/')) return BRIDGE_TIMEOUT_MS;
  return FETCH_TIMEOUT_MS;
}

/** Fetch with the deck session where applicable and a deadline for editor routes. */
export function deckFetch(url, init) {
  const ms = deckDeadline(url, init?.method?.toUpperCase() ?? url?.method ?? 'GET');
  if (ms === null) return fetchWithSession(url, init);
  return requestWithDeadline(url, init, { ms, fetchFn: fetchWithSession });
}

/**
 * Send a declared route using its method and the common request deadline.
 * @param {{method: string, path: string}} route
 * @param {string} [base]
 * @param {RequestInit} [init]
 * @param {{query?: string, ms?: number, committing?: () => boolean}} [options]
 */
export function fetchEditRoute(route, base = '', init = {}, { query = '', ms, committing } = {}) {
  const url = base + route.path + query;
  return requestWithDeadline(url, { ...init, method: route.method }, {
    ms: ms ?? deckDeadline(url, route.method) ?? FETCH_TIMEOUT_MS,
    fetchFn: fetchWithSession, committing,
  });
}

/** A GET address that carries the session itself: for an EventSource, a frame's `src`, an image. */
export function sessionUrl(url) {
  const token = sessionToken();
  if (!token || !isOwnRoute(url)) return url;
  return `${url}${String(url).includes('?') ? '&' : '?'}t=${encodeURIComponent(token)}`;
}
