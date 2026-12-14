// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · addpaste
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'addpaste') {
      // Words from another app, outside typing (PRESENTING_EDITING, the
      // clipboard): ⌘V with words on the clipboard and nothing being typed
      // adds them after the selection, one line a paragraph and several a
      // list, cleaned as a paste while typing is; selected, not opened for
      // typing; a field keeps its own paste.
      await settle(); await settle();
      const deckEl = document.querySelector('.decklight');
      let reloads = 0;
      deckEl.addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const click = (el) => el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const active = () => document.querySelector('.decklight-stage > section.active');
      const inserts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/insert')).map((c) => c.body);
      const paste = (target, fill) => {
        const dt = new DataTransfer(); fill(dt);
        const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
        target.dispatchEvent(e);
        return e;
      };
      deck.goto(1, 0); await settle();
      click(active().querySelector('h1')); await settle();
      // several lines from a mail: a list after the title
      const lines = paste(document.body, (dt) => {
        dt.setData('text/html', '<div style="font: 31px Comic Sans; color: red">First <b>point</b></div><div>Second point</div>');
        dt.setData('text/plain', 'First point\nSecond point');
      });
      await settle(); await settle();
      const sent = inserts().at(-1);
      r.linesTaken = lines.defaultPrevented;
      r.askedAsAList = sent?.kind === 'bullets' && JSON.stringify(sent?.words) === '["First <strong>point</strong>","Second point"]' && sent?.index === 0 && sent?.quiet === true;
      const ul = active().querySelector(':scope > ul');
      r.listAfterTheTitle = !!ul && [...active().children].indexOf(ul) === 1 && ul.querySelectorAll('li').length === 2 && !ul.querySelector('[style], span, div');
      r.selectedNotTyped = RT.selection()?.top === ul && !document.querySelector('[contenteditable="true"]');
      // one line of plain text: a paragraph after the list
      paste(document.body, (dt) => dt.setData('text/plain', 'Just a <sentence>'));
      await settle(); await settle();
      const one = inserts().at(-1);
      r.oneLineIsAParagraph = one?.kind === 'text' && JSON.stringify(one?.words) === '["Just a &lt;sentence&gt;"]' && one?.index === 1;
      // a field keeps its paste; nothing is added
      const field = document.createElement('input'); document.body.append(field);
      const boxed = paste(field, (dt) => dt.setData('text/plain', 'in the box'));
      field.remove();
      await settle();
      r.aFieldKeepsItsPaste = !boxed.defaultPrevented && inserts().length === 2;
      r.noReload = reloads === 0;
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
