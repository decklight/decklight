// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · elementpaste
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.

// elementpaste: slide 1's blocks as the file writes them, and a node inside the diagram by its path
const EP_SOURCE = ['<h2>Clip</h2>', '<p class="ep-p" data-build>Words to <b>copy</b></p>', '<ul class="ep-list"><li>a</li><li>b</li></ul>',
  '<svg class="ep-svg" viewBox="0 0 200 100"><g data-node="a"><rect class="ep-box" x="10" y="10" width="40" height="20"/></g></svg>'];
const EP_NODE = { '0': '<g data-node="a"><rect class="ep-box" x="10" y="10" width="40" height="20"/></g>', '0.0': '<rect class="ep-box" x="10" y="10" width="40" height="20"/>' };
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'elementpaste') {
      // PRESENTING_EDITING, the clipboard: ⌘C puts the selected element on
      // the system clipboard as the file has it (marked as the editor's,
      // its words as plain text); ⌘V sends it to the server, which cleans
      // and places it, and the page shows it and selects it; ⌘X is copy and
      // remove; words selected on the page and typing are the browser's; a
      // shape pastes only in its own diagram
      let reloads = 0;
      // a reload would start the mode again: none is let through, and the pastes must not ask for one
      document.querySelector('.decklight').addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const sec = document.querySelectorAll('.decklight-stage > section')[0];
      sec.innerHTML = EP_SOURCE.join('\n');
      deck.refreshSlide(sec, { scan: false });
      const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const clip = (type, dt = new DataTransfer(), target = document.body) => {
        const e = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: dt });
        target.dispatchEvent(e);
        return { dt, prevented: e.defaultPrevented };
      };
      const posts = (route) => CALLS.post.filter((c) => c.u.includes(route)).map((c) => c.body);
      const toasts = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent).join(' | ');
      const until = async (f, n = 40) => { for (let i = 0; i < n && !f(); i++) await settle(); return f(); };
      await settle(); await settle();
      deck.goto(1, 0); await settle();
      const p = sec.querySelector('.ep-p');
      click(p); await settle();
      r.sourceReadOnSelect = await until(() => RT.clipboard.ready());
      const c1 = clip('copy');
      const html = c1.dt.getData('text/html');
      r.copyIsTheFilesSource = c1.prevented && html === '<!--decklight:element-->' + EP_SOURCE[1];
      r.plainTextIsTheWords = c1.dt.getData('text/plain') === 'Words to copy';
      r.copySaid = /copied/.test(toasts());

      // paste: the server's, after the selection; shown and selected
      const pd = new DataTransfer();
      pd.setData('text/html', '<meta charset="utf-8">' + html + '<script>evil()<\/script>');
      pd.setData('text/plain', 'Words to copy');
      const before = sec.children.length;
      const c2 = clip('paste', pd);
      await settle(); await settle();
      const sent = posts('/deck/edit/element/paste').pop();
      // the page cleans the clip before it sends it (the server cleans it again): the script never leaves
      r.pasteSentAfterTheSelection = c2.prevented && sent?.slide === 1 && sent?.index === 1 && sent?.html.startsWith('<p class="ep-p" data-build') && !sent?.html.includes('decklight:element');
      r.pageCleansTheClip = typeof sent?.html === 'string' && !/<script/i.test(sent.html) && sent.html.includes('Words to <b>copy</b>');
      // a clip with nothing to clean is sent exactly as it was copied
      r.cleanClipSentAsCopied = sent?.html !== undefined && RT.clipboard.clean(EP_SOURCE[3]) === EP_SOURCE[3]
        && RT.clipboard.clean('<p>a</p><img src="x.png" onerror="e()">') === '<p>a</p><img src="x.png">';
      const pasted = sec.children[2];
      r.shownAndSelected = sec.children.length === before + 1 && pasted?.matches('p.ep-p') && RT.selection()?.top === pasted;

      // what the server left out, and a picture this deck lacks, are said
      window.EP_SAYS = { dropped: ['a script'], missing: ['assets/chart.png'] };
      clip('paste', pd);
      await settle(); await settle();
      r.leftOutAndMissingSaid = /Pasted\. A script left out; assets\/chart\.png is not in this deck's folder/.test(toasts());
      window.EP_SAYS = null;
      r.pastesNeverReload = reloads === 0;

      // cut: the clipboard filled, then the remove ⌫ makes
      const list = sec.querySelector('.ep-list');
      click(list); await settle();
      await until(() => RT.clipboard.ready());
      const c3 = clip('cut');
      await settle(); await settle();
      r.cutIsCopyAndRemove = c3.dt.getData('text/html') === '<!--decklight:element-->' + EP_SOURCE[2]
        && posts('/deck/edit/element/remove').some((b) => b.index === sec.children.length - 1 || b.index >= 0);

      // words selected on the page are the browser's to copy, and so is a box being typed in
      click(p); await settle();
      await until(() => RT.clipboard.ready());
      const range = document.createRange(); range.selectNodeContents(p.querySelector('b'));
      getSelection().removeAllRanges(); getSelection().addRange(range);
      r.selectedWordsAreTheBrowsers = !clip('copy').prevented;
      getSelection().removeAllRanges();
      const box = document.createElement('input'); document.body.append(box);
      r.typingIsTheBrowsers = !clip('paste', pd, box).prevented;
      box.remove();
      // text from another app is not an element: left alone here
      const td = new DataTransfer(); td.setData('text/plain', 'just words');
      const pastes = posts('/deck/edit/element/paste').length;
      clip('paste', td);
      await settle();
      r.otherTextLeftAlone = posts('/deck/edit/element/paste').length === pastes;

      // a shape: copied as a shape, pasted in its own diagram as a duplicate, refused elsewhere
      const rect = sec.querySelector('.ep-box');
      rect.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle();
      await until(() => RT.clipboard.ready());
      const c4 = clip('copy');
      r.shapeCopiedAsAShape = c4.dt.getData('text/html').startsWith('<!--decklight:shape-->');
      const sd = new DataTransfer(); sd.setData('text/html', c4.dt.getData('text/html'));
      const before2 = CALLS.post.length;
      clip('paste', sd);
      await settle(); await settle();
      r.shapePastedInItsDiagram = CALLS.post.slice(before2).some((c) => /\/deck\/edit\/element\/(shape|duplicate)/.test(c.u));
      click(sec.querySelector('h2')); await settle();
      clip('paste', sd);
      await settle();
      r.shapeElsewhereSaysNotYet = /only into its own diagram/.test(toasts());

      // several selected (⇧-click): copied back to back in the slide's order, cut as one remove
      const shift = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
      const firstP = sec.querySelector('.ep-p');
      const theList = sec.querySelector('.ep-list') ?? sec.querySelector('ul');
      click(theList); await settle();
      shift(firstP); await settle();
      r.severalSelected = (RT.selectionAll?.() ?? []).length === 2;
      await until(() => RT.clipboard.ready());
      const c5 = clip('copy');
      const many = c5.dt.getData('text/html');
      r.severalCopiedInOrder = c5.prevented && many.startsWith('<!--decklight:element-->' + EP_SOURCE[1]) && many.includes('\n<ul') && many.indexOf('<p') < many.indexOf('<ul')
        && c5.dt.getData('text/plain').startsWith('Words to copy\n\n');
      r.severalSaid = /2 elements copied/.test(toasts());
      const removes = posts('/deck/edit/element/remove').length;
      clip('cut');
      await settle(); await settle();
      const rm = posts('/deck/edit/element/remove').slice(removes);
      r.severalCutAsOneRemove = rm.length === 1 && Array.isArray(rm[0].items) && rm[0].items.length === 2;

      // the menu has Copy, Cut and Paste
      sec.querySelector('h2').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
      await settle();
      const rows = [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].map((n) => n.firstChild?.textContent ?? '');
      r.menuRows = ['Copy', 'Cut', 'Paste'].every((x) => rows.includes(x)) && rows.indexOf('Copy') === rows.indexOf('Duplicate') + 1;
      press('Escape');
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
