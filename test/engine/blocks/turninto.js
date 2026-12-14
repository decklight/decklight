// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · turninto
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.

// turninto: slide 1's blocks, as the file writes them (and as the page shows them)
const TI_SOURCE = ['<h2>Kinds</h2>', '<p class="ti-p">Some <em>words</em></p>',
  '<ul class="ti-list" data-build>\n  <li>a</li>\n  <li>b <strong>bold</strong></li>\n</ul>', '<table class="ti-table"><tr><td>x</td></tr></table>'];
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'turninto') {
      // PRESENTING_EDITING, Turn into ▸: a text block's menu offers the six
      // kinds, its own ticked; a pick writes the block retagged from its
      // source in one write; a list's build that becomes one step is said;
      // the slide's title stays a heading; a table is not offered it
      const M = '.decklight-ctxmenu', ROW = '.cm-row';
      const sec = document.querySelectorAll('.decklight-stage > section')[0];
      sec.innerHTML = TI_SOURCE.join('\n');
      deck.refreshSlide(sec, { scan: false });
      const rightClick = (el) => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
      const rowsText = () => [...document.querySelectorAll(`${M} ${ROW}`)].map((x) => x.firstChild?.textContent ?? '');
      const rowEl = (label) => [...document.querySelectorAll(`${M} ${ROW}`)].find((x) => (x.firstChild?.textContent ?? '') === label);
      const writes = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/content')).map((c) => c.body);
      const toasts = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent).join(' | ');
      await settle(); await settle();
      deck.goto(1, 0);
      await settle();
      const open = async (el) => { rightClick(el); await settle(); rowEl('Turn into ▸')?.click(); await settle(); };

      rightClick(sec.querySelector('.ti-p'));
      await settle();
      r.offeredOnText = rowsText().includes('Turn into ▸');
      rowEl('Turn into ▸')?.click();
      await settle();
      r.sixKindsItsOwnTicked = JSON.stringify(rowsText().filter((t) => t !== '← back')) === JSON.stringify(['✓ Text', 'Heading', 'Small heading', 'Quote', 'Bullets', 'Numbered']);
      rowEl('Heading').click();
      await settle(); await settle();
      const w1 = writes().pop();
      r.paragraphToHeading = w1?.slide === 1 && w1?.index === 1 && w1?.html === '<h2 class="ti-p">Some <em>words</em></h2>' && w1?.quiet !== true && !document.querySelector(M);

      await open(sec.querySelector('.ti-list li'));
      r.aPointMeansItsList = rowsText().includes('✓ Bullets');
      rowEl('Numbered').click();
      await settle(); await settle();
      r.bulletsToNumbered = writes().pop()?.html === TI_SOURCE[2].replace('<ul', '<ol').replace('</ul>', '</ol>');

      await open(sec.querySelector('.ti-list'));
      rowEl('Quote').click();
      await settle(); await settle();
      r.listToQuoteSaysTheBuild = writes().pop()?.html === '<blockquote class="ti-list" data-build>\n  <p>a</p>\n  <p>b <strong>bold</strong></p>\n</blockquote>'
        && /its build is now one step/.test(toasts());

      await open(sec.querySelector('h2'));
      r.titleStaysAHeading = rowsText().includes('✓ Heading') && rowEl('Text')?.classList.contains('cm-disabled')
        && /title stays a heading/.test(document.querySelector(`${M} .cm-head`)?.textContent ?? '');
      const n = writes().length;
      rowEl('Text')?.click();
      await settle();
      r.titleNotWritten = writes().length === n;
      press('Escape'); await settle();
      if (document.querySelector(M)) { press('Escape'); await settle(); }

      rightClick(sec.querySelector('.ti-table td'));
      await settle();
      r.notOnATable = !rowsText().includes('Turn into ▸');
      press('Escape');
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
