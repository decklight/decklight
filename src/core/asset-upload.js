// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { fetchEditRoute } from './session.js';

/** Stream the file to the deck and return the asset response. */
export async function uploadAsset(base, file, { ms } = {}) {
  const headers = { 'content-type': file.type };
  if (file.name) headers['x-decklight-name'] = encodeURIComponent(file.name);
  const res = await fetchEditRoute(EDIT_ROUTES.postAsset, base, { headers, body: file }, { ms });
  const result = await res.json().catch(() => ({}));
  if (!res.ok || !result.src) throw new Error(result.error || (res.ok ? 'the server returned no asset path' : 'the edit server answered ' + res.status));
  return result;
}
