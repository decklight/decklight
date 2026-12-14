// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · diagrams · labeledit
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // diagram labels to type into (SVG_DIAGRAMS): a box and its label, a
    // label of two lines, and a stroke a draw build puts its head after
    if (HARNESS_MODE === 'labeledit') {
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `<section><h2>Labels</h2>
        <svg viewBox="0 0 800 300" width="800" aria-label="a labelled box">
          <line class="le-line" x1="0" y1="10" x2="100" y2="10" stroke="#888"/>
          <g><rect class="le-box" x="40" y="40" width="300" height="120" fill="#223355"/><text class="le-text" x="190" y="108" text-anchor="middle" font-size="32" fill="#f2ece4">Producer</text></g>
          <text class="le-lines" x="500" y="80" font-size="24" fill="#f2ece4"><tspan class="le-one" x="500">Line one</tspan><tspan class="le-two" x="500" dy="30">Line two</tspan></text>
        </svg>
      </section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'labeledit') {
      // SVG_DIAGRAMS: a double-click on a diagram label lays a box of rows
      // over it in the label's font and ink; ⏎ or leaving it sends the words
      // alone, addressed by the FILE's path; Esc and an unchanged box write
      // nothing; a label of lines opens whole; words too wide for the box
      // wrap into tspan lines, ⇧⏎ makes one, one that cannot fit marks its
      // shape and Check deck… lists it; a refused save puts it back.
      await settle();
      deck.goto(deck._sections.length);
      await settle();
      const dbl = (el) => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
      const box = () => document.querySelector('.dl-label-edit');
      const writes = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/text'));
      const typeIn = (v) => { box().value = v; box().dispatchEvent(new Event('input', { bubbles: true })); };
      const key = (k) => box().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
      const label = document.querySelector('.le-text');
      // the engine's own nodes, before the group: never on the file's path
      const head = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      head.setAttribute('class', 'draw-head');
      document.querySelector('.le-line').after(head);
      const mask = document.createElementNS('http://www.w3.org/2000/svg', 'mask');
      mask.setAttribute('class', 'draw-mask');
      head.after(mask);

      dbl(label);
      await settle();
      const lr = label.getBoundingClientRect();
      const br = box()?.getBoundingClientRect();
      const onScreen = 32 * label.getScreenCTM().a;
      r.boxOverTheLabel = !!br && document.activeElement === box() && box().value === 'Producer'
        && Math.abs((br.left + br.width / 2) - (lr.left + lr.width / 2)) < 3
        && Math.abs((br.top + br.height / 2) - (lr.top + lr.height / 2)) < 4;
      r.inTheLabelsType = !!br && Math.abs(parseFloat(box().style.fontSize) - onScreen) < 0.5
        && getComputedStyle(box()).color === 'rgb(242, 236, 228)';
      r.labelHiddenUnderIt = getComputedStyle(label).visibility === 'hidden';
      const w0 = br?.width ?? 0;
      typeIn('Producer & co');
      r.boxGrowsAroundTheMiddle = box().getBoundingClientRect().width > w0
        && Math.abs((box().getBoundingClientRect().left + box().getBoundingClientRect().width / 2) - (lr.left + lr.width / 2)) < 3;
      r.aBoxOfRows = box().tagName === 'TEXTAREA';
      press('ArrowRight');
      r.deckKeysStandAside = deck.state.slide === deck._sections.length;
      key('Enter');
      await settle(); await settle();
      const sent = writes()[0]?.body;
      // words that fit on one line are sent as words, the way they always were
      r.enterSendsTheWords = !!sent && sent.slide === deck._sections.length && sent.index === 1
        && JSON.stringify(sent.path) === '[1,1]' && sent.tag === 'text' && sent.was === 'Producer' && sent.text === 'Producer & co' && !sent.lines
        && sent.quiet === true && typeof sent.from === 'string';   // in place: a quiet write from this page
      r.labelShowsItAndTheBoxGoes = !box() && label.textContent === 'Producer & co' && getComputedStyle(label).visibility === 'visible'
        && ![...document.querySelectorAll('.decklight-toast')].some((n) => /reloading/.test(n.textContent));

      dbl(label);
      typeIn('junk');
      key('Escape');
      await settle();
      r.escapeWritesNothing = !box() && writes().length === 1 && label.textContent === 'Producer & co';
      dbl(label);
      key('Enter');
      await settle();
      r.unchangedWritesNothing = !box() && writes().length === 1;

      // a label of lines is ONE label: a double-click on either line opens both, one per row
      dbl(document.querySelector('.le-two'));
      await settle();
      r.linesEditTogether = box()?.value === 'Line one\nLine two';
      typeIn('Line one\nLine 2');
      box().blur();
      await settle(); await settle();
      const ln = writes()[1]?.body;
      const pair = document.querySelector('.le-lines');
      r.leavingSavesTheLines = !!ln && JSON.stringify(ln.path) === '[2]' && ln.tag === 'text' && ln.was === 'Line one\nLine two'
        && JSON.stringify(ln.lines) === '["Line one","Line 2"]' && !('text' in ln)
        && [...pair.children].map((t) => `${t.getAttribute('x')} ${t.getAttribute('dy')} ${t.textContent}`).join('|') === '500 -0.6em Line one|500 1.2em Line 2';

      // words wider than the box break to fit it, centred in it, as real tspan lines
      dbl(label);
      typeIn('Payment service (primary region)');
      key('Enter');
      await settle(); await settle();
      const wr = writes()[2]?.body;
      const room = 300 * 0.88;
      r.wrapsToTheBox = !!wr && JSON.stringify(wr.path) === '[1,1]' && wr.tag === 'text' && wr.was === 'Producer & co'
        && wr.lines?.length >= 2 && wr.lines.join(' ') === 'Payment service (primary region)'
        && [...label.children].length === wr.lines.length && [...label.children].every((t) => t.getAttribute('x') === '190' && t.getComputedTextLength() <= room + 0.5);
      // ⇧⏎ is a new row, ⏎ saves
      dbl(label);
      r.reopensAsRows = box()?.value === wr?.lines.join('\n');
      typeIn('One\nTwo');
      box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
      await settle();
      r.shiftEnterKeepsTyping = !!box() && writes().length === 3;
      key('Enter');
      await settle(); await settle();
      r.typedBreaksKept = JSON.stringify(writes()[3]?.body.lines) === '["One","Two"]';

      // a word too long for the box even wrapped: its shape is marked, and Check deck… says so
      dbl(label);
      typeIn('Supercalifragilisticexpialidocious');
      key('Enter');
      await settle(); await settle();
      const rect = document.querySelector('.le-box');
      r.overflowMarked = rect.classList.contains('dl-label-overflow') && writes().length === 5;
      r.checkDeckListsIt = deck.check().some((f) => f.rule === 'label-overflow' && f.slide === deck._sections.length && /Supercalifragilistic/.test(f.message));

      dbl(label);
      typeIn('refused');
      key('Enter');
      await settle(); await settle();
      // refused, the words stay, marked unsaved, for another try (PRESENTING_EDITING)
      r.refusedKeepsTheWords = writes().length === 6 && label.textContent === 'refused' && label.classList.contains('dl-unsaved') && !box();

      // the bar's way in: click selects, ⏎ edits the label clicked — the
      // unsaved words, and Esc there puts the file's back
      label.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await settle();
      press('Enter');
      await settle();
      r.selectThenEnterEdits = !!box() && box().value === 'refused';
      if (box()) key('Escape');
      await settle();
      r.escapePutsTheFilesBack = label.textContent === 'Supercalifragilisticexpialidocious' && !label.classList.contains('dl-unsaved');

      r.PASS = Object.values(r).every((v) => v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
