// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · navigation · historycaptions (and the frame it opens: captionchild)
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // The `narration` mode needs a deck that HAS a voice — that is the whole
    // condition ⎵ branches on. A files track is enough and needs no bridge; the
    // clips themselves never load here, because what is under test is which key
    // does what, not whether audio decodes.
    // in-file chapters (#479): the markers must be on the sections BEFORE init,
    // because createPlaylist reads them once at setup
    // Line Draw (#522): one more slide, only for the mode that looks at it —
    // every other mode counts on four
    // historycaptions, and the preview frame it opens (captionchild): notes on
    // the first two slides, for a caption bar to have something to say
    if (HARNESS_MODE === 'historycaptions' || HARNESS_MODE === 'captionchild') {
      const s = document.querySelectorAll('.decklight > section');
      s[0].insertAdjacentHTML('beforeend', '<aside class="notes"><p>Welcome to the first slide.</p></aside>');
      s[1].insertAdjacentHTML('beforeend', '<aside class="notes"><p>The second slide speaks.</p></aside>');
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'captionchild') {
      // The history's preview frame, run for historycaptions: it answers a
      // probe with whether its caption bar is up and what it says.
      const probe = () => {
        const c = document.querySelector('.decklight-captions');
        window.parent.postMessage({ captionProbe: { shown: !!c && c.classList.contains('show'), text: c?.textContent ?? '' } }, '*');
      };
      window.addEventListener('message', (e) => { if (e.data?.probeCaptions) setTimeout(probe, 30); });
      await settle();
      probe();
      return;
    }
    if (mode === 'historycaptions') {
      // C and CC in the history are the deck's closed captions, and the
      // preview shows them: the version's own notes for the slide on screen.
      // The frame is told by its URL (&captions) when it loads and by a
      // message when C flips them; a finder thumbnail still shows none.
      const O = '.decklight-history', KEY = 'decklight-captions:' + location.pathname;
      const cc = () => document.querySelector(`${O} .hs-cc`);
      const src = () => document.querySelector(`${O} iframe`)?.getAttribute('src') ?? '';
      try { localStorage.removeItem(KEY); } catch { /* no storage: the default is the test */ }
      await settle();                       // let /deck/ping resolve
      press('h');
      await settle();                       // let /deck/edit/history resolve
      await until(() => src());
      r.opens = !!document.querySelector(O);
      r.ccButton = /^captions/.test(cc()?.textContent ?? '') && cc()?.getAttribute('aria-checked') === 'false';
      r.hintNamesC = cc()?.querySelector('kbd')?.textContent === 'C';
      r.srcWithout = !!src() && !/&captions/.test(src());
      press('c');
      r.cTurnsDeckCaptionsOn = localStorage.getItem(KEY) === '1' && !!document.querySelector('.decklight-captions');
      r.buttonOn = cc()?.getAttribute('aria-checked') === 'true';
      r.staysOpen = !!document.querySelector(O);
      press('ArrowDown');
      await until(() => /&captions#/.test(src()));
      r.nextVersionAsks = /&captions#/.test(src());
      cc()?.click();
      r.buttonTurnsOff = localStorage.getItem(KEY) === '0' && cc()?.getAttribute('aria-checked') === 'false';
      press('ArrowUp');
      await until(() => src() && !/&captions/.test(src()));
      r.offAsksNot = !/&captions/.test(src());
      escapeUntilClosed(O);

      // the frame's side: the URL turns the bar on, a message flips it
      const answers = [];
      window.addEventListener('message', (e) => { if (e.data?.captionProbe) answers.push({ from: e.source, ...e.data.captionProbe }); });
      const kid = (q) => {
        const f = document.createElement('iframe');
        f.style.cssText = 'width:640px;height:360px';
        f.src = `engine.html?mode=captionchild&embedded&decklight-test${q}`;
        document.body.appendChild(f);
        return f;
      };
      const said = (f) => answers.filter((a) => a.from === f.contentWindow).at(-1);
      const ask = async (f, msg) => {
        const n = answers.length;
        if (msg) f.contentWindow.postMessage({ __decklightPreview: msg }, '*');
        f.contentWindow.postMessage({ probeCaptions: true }, '*');
        await until(() => answers.length > n && said(f));
        return said(f);
      };
      const on = kid('&captions'), off = kid('');
      await until(() => said(on) && said(off), 80);
      r.frameShowsNotes = said(on)?.shown === true && /first slide/.test(said(on)?.text ?? '');
      r.thumbnailShowsNone = said(off)?.shown === false;
      r.messageHides = (await ask(on, { captions: false }))?.shown === false;
      const back = await ask(on, { captions: true });
      r.messageShows = back?.shown === true && /first slide/.test(back?.text ?? '');
      const moved = await ask(on, { goto: [2, 0] });
      r.followsTheSlide = /second slide speaks/.test(moved?.text ?? '');
      on.remove(); off.remove();
      try { localStorage.removeItem(KEY); } catch { /* ignore */ }
      r.PASS = r.opens && r.ccButton && r.hintNamesC && r.srcWithout && r.cTurnsDeckCaptionsOn && r.buttonOn && r.staysOpen
        && r.nextVersionAsks && r.buttonTurnsOff && r.offAsksNot && r.frameShowsNotes && r.thumbnailShowsNone
        && r.messageHides && r.messageShows && r.followsTheSlide;
    }
    return true;
  },
});
