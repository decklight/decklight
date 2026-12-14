// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · handover · exportreconnect
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'exportreconnect') {
      const said = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent).join('\n');
      await settle();
      press('/');
      for (const ch of 'powerpoint') press(ch);
      press('Enter');
      await settle();
      r.checking = /checking export status/.test(said()) && !/could not export/.test(said());
      window.__exportDisconnected = false;
      window.__es.onopen();
      await settle();
      r.resumed = /slide 3 of 5/.test(said()) && /keeping this computer awake/.test(said());
      Object.assign(window.__exportJob, { state: 'done', result: { ok: true, file: 'deck.pptx' } });
      window.__es.onopen();
      await settle();
      r.finished = /wrote deck\.pptx/.test(said()) && !/could not export/.test(said());
      r.PASS = r.checking && r.resumed && r.finished;
    }
    return true;
  },
});
