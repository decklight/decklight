// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { boundedFetch } from './devmode.js';
import { deckFetch } from './session.js';

/** Stream the file to the deck and return its path beside the deck. */
export async function uploadAsset(base, file, { ms } = {}) {
  const headers = { 'content-type': file.type };
  if (file.name) headers['x-decklight-name'] = encodeURIComponent(file.name);
  const url = base + '/deck/edit/asset';
  const init = { method: 'POST', headers, body: file };
  const res = await (ms ? boundedFetch(url, init, { ms }) : deckFetch(url, init));
  const result = await res.json().catch(() => ({}));
  if (!res.ok || !result.src) throw new Error(result.error || (res.ok ? 'the server returned no asset path' : 'the edit server answered ' + res.status));
  return result.src;
}
