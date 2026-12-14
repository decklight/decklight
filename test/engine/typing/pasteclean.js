// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · pasteclean
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'pasteclean') {
      // A paste while typing arrives clean (PRESENTING_EDITING): another
      // app's clipboard html (a red 31px Comic Sans span, a picture, its
      // paragraphs) brings only the words and the editor's own emphasis and
      // links; a picture alone brings nothing; plain text comes as text; and
      // the save cleans again whatever reached the words another way.
      await settle(); deck.goto(1, 0); await settle();
      const h1 = document.querySelector('.decklight-stage > section.active h1');
      h1.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      await settle();
      const selectAll = () => { const rg = document.createRange(); rg.selectNodeContents(h1); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(rg); };
      const caretEnd = () => { const rg = document.createRange(); rg.selectNodeContents(h1); rg.collapse(false); const sel = getSelection(); sel.removeAllRanges(); sel.addRange(rg); };
      const paste = (fill) => {
        const dt = new DataTransfer();
        fill(dt);
        const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
        h1.dispatchEvent(e);
        return e;
      };
      selectAll();
      const rich = paste((dt) => {
        dt.setData('text/html', '<meta charset="utf-8"><!--StartFragment--><p class="x"><span style="color: red; font: 31px \'Comic Sans MS\'">Hello <b>big</b> <a href="https://example.com" style="color:red">world</a></span></p><img src="x.png" onerror="alert(1)"><!--EndFragment-->');
        dt.setData('text/plain', 'Hello big world');
      });
      r.richTakenOver = rich.defaultPrevented;
      r.richWordsOnly = h1.innerHTML === 'Hello <strong>big</strong> <a href="https://example.com">world</a>';
      r.noLookFromTheSource = !h1.querySelector('[style], [class], span, font, img, p, div');
      // a picture alone is not words: nothing goes in
      caretEnd();
      const pic = paste((dt) => dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'image.png', { type: 'image/png' })));
      r.pictureBringsNothing = pic.defaultPrevented && h1.innerHTML === 'Hello <strong>big</strong> <a href="https://example.com">world</a>';
      // plain text, lines and all, comes in as text, at the caret
      caretEnd();
      paste((dt) => dt.setData('text/plain', ' and <more>\nlines'));
      r.plainTextAsText = h1.innerHTML.endsWith('</a>and &lt;more&gt; lines') || h1.innerHTML.endsWith('</a> and &lt;more&gt; lines');
      r.stillTyping = h1.isContentEditable;
      // what reached the words another way (a dragged run) is cleaned on save
      h1.insertAdjacentHTML('beforeend', '<span style="color: red"> red</span>');
      h1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle(); await settle();
      const saved = CALLS.post.find((c) => c.u.includes('/deck/edit/element/content'))?.body.html ?? '';
      r.savedClean = /^<h1>Hello <strong>big<\/strong> <a href="https:\/\/example.com">world<\/a> ?and &lt;more&gt; lines red<\/h1>$/.test(saved);
      r.pageShowsWhatTheFileGot = !h1.querySelector('span') && /lines red$/.test(h1.innerHTML);
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      if (!r.PASS) r.saved = saved;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
