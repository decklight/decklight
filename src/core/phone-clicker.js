// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { EDIT_RELAY_PATHS } from '../../shared/edit-routes.mjs';
import { deckFetch, sessionUrl } from './session.js';

/** The clicker: the phone's taps arrive on the deck's stream, the position goes back. Either mode. */
export function wireClicker(instance, runtime, base, es, j) {
  runtime.remoteQr = j.phone ? sessionUrl(`${base || location.origin}${EDIT_RELAY_PATHS.phoneQr}`) : null;
  es.addEventListener('remote', (ev) => {
    try {
      const { key } = JSON.parse(ev.data);
      // the voice recorder takes the tap while a beat is being captured (#848)
      if (runtime.recorder?.remote(key)) return;
      if (key === 'next') instance.next();
      else if (key === 'prev') instance.prev();
    } catch { /* malformed event */ }
  });
  const postPos = () => {
    deckFetch(base + EDIT_RELAY_PATHS.phonePosition, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // `rec`: the beat the voice recorder is capturing, or null — the phone
      // shows it, so recording needs no glance at the laptop (#848)
      body: JSON.stringify({ i: instance.state.slide, n: instance.state.totalSlides, rec: runtime.recorder?.state ?? null }),
    }).catch(() => {});
  };
  if (runtime.recorder) runtime.recorder.onChange = postPos;
  instance.on('slide', postPos);
  instance.on('build', postPos);
  postPos();
}
