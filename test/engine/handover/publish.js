// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · handover · publish
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // PRESENTING: publishing from inside the deck. Everything else the
    // palette hands over writes a file beside the deck; this one puts a page
    // on the internet, and Z does not take that back — so what is asserted
    // is that the FIRST press only asks, and names the URL a person is about
    // to send somebody, and that the second one is what publishes.
    if (mode === 'publish') {
      const Q = '.decklight-palette', ROW = '.pal-row';
      await settle();                       // let /deck/ping settle: editAvailable
      const pick = () => {
        press('/');
        for (const ch of 'publish this deck') press(ch);
        const rows = [...document.querySelectorAll(`${Q} ${ROW}`)].map((n) => n.textContent);
        press('Enter');
        return rows;
      };
      const said = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent);

      r.rowIsThere = pick().some((t) => /Publish this deck/.test(t));
      await settle();
      await settle();
      r.asksFirst = said().some((t) => /publish to origin gh-pages → https:\/\/acme\.github\.io\/talks\/\? — pick the row again/.test(t));
      r.askedWithAGet = CALLS.get.some((u) => u.includes('/deck/edit/publish/plan'));
      r.publishedNothingYet = !CALLS.post.some((c) => c.u.includes('/deck/edit/publish'));

      pick();
      await settle();
      await settle();
      r.secondPressPublishes = CALLS.post.some((c) => c.u.includes('/deck/edit/publish'));
      r.saysTheUrl = said().some((t) => /published — https:\/\/acme\.github\.io\/talks\//.test(t));

      r.PASS = r.rowIsThere && r.asksFirst && r.askedWithAGet && r.publishedNothingYet
        && r.secondPressPublishes && r.saysTheUrl;
    }
    return true;
  },
});
