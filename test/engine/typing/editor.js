// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · typing · editor
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'editor') {
      // The element content editor (#529): a highlighted <pre> painted BEHIND
      // a transparent textarea, which only works while the two agree on
      // every metric — the code-slide rule had reached the painted <code>
      // and shrunk it. Opened on an 80-line element with a 400-character
      // line, the layers measure the same, the paint follows the scroll,
      // and the editor opens at the top.
      await settle();
      deck.goto(1, 0); await settle();
      press('e');
      const h1 = document.querySelector('.decklight-stage > section.active h1');
      h1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
      await settle();
      const row = [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => /Edit content/.test(n.textContent));
      row?.click();
      const W = '.decklight-editor';
      const ta = document.querySelector(`${W} textarea`);
      const pre = document.querySelector(`${W} .edit-code > pre`);
      const code = pre?.querySelector('code');
      r.opens = !!ta && !!code;
      r.loaded = await until(() => !ta.disabled && ta.value.length > 3000);
      await settle();
      const cs = (el) => getComputedStyle(el);
      r.codeInheritsTheMetrics = cs(code).fontSize === cs(ta).fontSize && cs(code).lineHeight === cs(ta).lineHeight
        && cs(code).whiteSpace === 'pre-wrap' && cs(code).display === 'inline';
      r.layersMeasureTheSame = Math.abs(pre.scrollHeight - ta.scrollHeight) <= 1;
      r.longLineWraps = ta.scrollWidth <= ta.clientWidth + 1 && pre.scrollWidth <= pre.clientWidth + 1;
      r.opensAtTheTop = ta.selectionStart === 0 && ta.scrollTop === 0 && pre.scrollTop === 0;
      // scrolling the textarea moves the paint with it, all the way down
      const bottom = ta.scrollHeight - ta.clientHeight;
      r.hasRoomToScroll = bottom > 400;
      ta.scrollTop = bottom; ta.dispatchEvent(new Event('scroll'));
      r.paintFollowsToTheEnd = Math.abs(pre.scrollTop - ta.scrollTop) <= 1 && ta.scrollTop >= bottom - 1;
      // #530: the editor is dockable — ◨ docks it right, the stage reflows
      // away from the gutter, the deck's keys work while the caret is out of
      // the textarea, the edited element is outlined, the placement is
      // remembered per deck and restored on the next open, and closing
      // hands the stage back
      const editorEl = document.querySelector(W);
      r.dockable = editorEl.classList.contains('decklight-dockable') && !!editorEl.querySelector('.narr-head .dk-btn[data-mode="right"]');
      r.outlinesTheElement = h1.classList.contains('dl-editing');
      r.noBackdrop = getComputedStyle(editorEl).backgroundColor === 'rgba(0, 0, 0, 0)';
      editorEl.querySelector('.dk-btn[data-mode="right"]').click();
      await settle();
      const gutter = () => document.querySelector('.decklight').style.getPropertyValue('--dock-right');
      r.docksRight = editorEl.dataset.dock === 'right' && parseFloat(gutter()) > 100;
      r.fillsTheGutter = ta.clientHeight >= editorEl.querySelector('.narr-card').clientHeight - 200;
      r.layersStillAgree = Math.abs(pre.scrollHeight - ta.scrollHeight) <= 1;
      ta.blur();
      press('ArrowRight'); await settle();
      r.deckStaysNavigable = deck.state.slide === 2;
      press('ArrowLeft'); await settle();
      r.persists = JSON.parse(localStorage.getItem('decklight-panel-dock:' + location.pathname) ?? '{}').mode === 'right';
      press('Escape'); await settle();
      r.escapeCloses = !document.querySelector(W);
      r.releasesTheStage = gutter() === '0px' && !h1.classList.contains('dl-editing');
      // reopened, it comes back docked where it was left
      h1.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
      await settle();
      [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => /Edit content/.test(n.textContent))?.click();
      await settle();
      r.restoresTheDock = document.querySelector(W)?.dataset.dock === 'right' && parseFloat(gutter()) > 100;
      press('Escape'); await settle();
      try { localStorage.removeItem('decklight-panel-dock:' + location.pathname); } catch {}
      r.PASS = r.opens && r.loaded && r.codeInheritsTheMetrics && r.layersMeasureTheSame && r.longLineWraps
        && r.opensAtTheTop && r.hasRoomToScroll && r.paintFollowsToTheEnd
        && r.dockable && r.outlinesTheElement && r.noBackdrop && r.docksRight && r.fillsTheGutter && r.layersStillAgree
        && r.deckStaysNavigable && r.persists && r.escapeCloses && r.releasesTheStage && r.restoresTheDock;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
