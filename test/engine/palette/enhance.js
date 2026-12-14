// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · enhance
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    if (HARNESS_MODE.startsWith('chapters') || HARNESS_MODE === 'enhance' || HARNESS_MODE === 'exportmodule') {
      const secs = document.querySelectorAll('.decklight > section');
      secs[1].setAttribute('data-module', 'Foundations');
      secs[3].setAttribute('data-module', 'Operations');
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'enhance') {
      // The Writing picker (src/core/writing.js): one card from the palette,
      // the notes editor, the V panel and the slide's menu — which tool,
      // then which slides — and the run it starts is HELD (#907): the review
      // opens on what came back, nothing landed.
      const Q = '.decklight-palette', ROW = '.pal-row', W = '.decklight-writing';
      const paletteRun = async (typed, want) => {
        if (document.querySelector(Q)) press('Escape');
        press('/');
        for (const ch of typed) press(ch);
        const found = [...document.querySelectorAll(`${Q} ${ROW}`)].find((n) => want.test(n.textContent));
        const rows = [...document.querySelectorAll(`${Q} ${ROW}`)];
        for (let i = 0; found && i < rows.indexOf(found); i++) press('ArrowDown');
        press('Enter');
        await settle();
        return !!found;
      };
      const said = () => [...document.querySelectorAll('.decklight-toast')].map((e) => e.textContent).join(' | ');
      const review = () => document.querySelector('.decklight-fixreview');
      const wRows = () => [...document.querySelectorAll(`${W} .narr-row .narr-text`)].map((n) => n.textContent);
      const wHead = () => document.querySelector(`${W} .narr-head`)?.textContent ?? '';
      const pickRow = async (re) => {
        const rows = [...document.querySelectorAll(`${W} .narr-row`)];
        const i = rows.findIndex((n) => re.test(n.textContent));
        if (i < 0) return false;
        const sel = rows.findIndex((n) => n.classList.contains('narr-sel'));
        for (let k = sel; k < i; k++) press('ArrowDown');
        for (let k = sel; k > i; k--) press('ArrowUp');
        press('Enter');
        await settle();
        return true;
      };
      const held = (id, what, units) => {
        window.__candidate = { id, rev: 1, what, kind: 'script', units, left: [] };
        return { id, units: units.length };
      };
      const unit = (n) => ({ key: `s${n}`, kind: 'changed', slide: n, was: n, title: `Slide ${n}`, notes: { before: 'one way', after: '[warm] one way' } });
      const lastEnhance = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/enhance')).pop()?.body;
      await settle();
      deck.goto(2, 0);
      // the palette: Writing tools… opens the picker on the tools, in groups
      r.paletteRow = await paletteRun('writing', /Writing tools…/);
      r.picksTheTool = !!document.querySelector(W) && wHead() === 'writing tools'
        && JSON.stringify(wRows()) === JSON.stringify(['rewrite', 'add audio tags', '🗣 write it for the ear', '⇄ match the slide', '✂ tighten', '✓ fix typos and grammar', '⇄ match the script', '… custom instruction'])
        && JSON.stringify([...document.querySelectorAll(`${W} .narr-group`)].map((g) => g.textContent)) === JSON.stringify(['script — the speaker notes', 'slide text — the words on the slide']);
      r.footNamesTheAgent = /Claude Code/.test(document.querySelector(`${W} .narr-foot`)?.textContent ?? '');
      await pickRow(/add audio tags/);
      r.thenTheSlides = /add audio tags — which slides\?/.test(wHead())
        && JSON.stringify(wRows()) === JSON.stringify(['this slide · 2', 'module “Foundations” · 2', `whole deck · ${deck.state.totalSlides}`]);
      // ← goes back to the tools; Esc there closes
      press('ArrowLeft');
      await settle();
      r.leftGoesBack = wHead() === 'writing tools' && document.querySelector(`${W} .narr-sel .narr-text`)?.textContent === 'add audio tags';
      press('Escape');
      await settle();
      r.escCloses = !document.querySelector(W);
      // a tool's own palette row lands on its slides step; this slide runs it
      r.toolRow = await paletteRun('audio tags', /Add audio tags to the script…/);
      r.toolRowOnSlides = /add audio tags — which slides/.test(wHead());
      await pickRow(/this slide/);
      r.sentSlide = JSON.stringify(lastEnhance()?.slides) === '[2]' && lastEnhance()?.kind === 'tags' && !document.querySelector(W);
      r.saysDrafting = /Claude Code is drafting audio tags \(read-only\)/.test(said());
      window.__es.emit('enhance', { state: 'slide', slide: 2, ok: true, changed: true, done: 1, of: 1 });
      await settle();
      r.counts = /1 of 1 slide/.test(said());
      window.__es.emit('enhance', { state: 'done', ok: true, changed: [2], failed: [], stale: [], candidate: held('c1', 'script: audio tags', [unit(2)]) });
      await settle(); await settle();
      r.saysDone = /enhanced slide 2 — review it before it lands/.test(said());
      const panes = [...(review()?.querySelectorAll('.fr-pane iframe') ?? [])].map((f) => f.getAttribute('src') ?? '');
      r.heldOpensTheReview = !!review() && /script: audio tags/.test(review().querySelector('.fr-title')?.textContent ?? '')
        && panes.length === 2 && /candidate\/at\?id=c1&side=before/.test(panes[0]) && /candidate\/at\?id=c1&side=after/.test(panes[1]);
      press('Escape');
      await settle();
      r.escDiscardsIt = !review() && window.__discarded?.id === 'c1' && /discarded — the deck is unchanged/.test(said());
      // the whole deck, and what was left as it was is said
      await paletteRun('audio tags', /Add audio tags to the script…/);
      await pickRow(/whole deck/);
      r.sentAll = lastEnhance()?.slides === 'all';
      window.__es.emit('enhance', { state: 'done', ok: true, changed: [1, 3], failed: [{ slide: 2, why: 'the agent changed the words — the prompt allows only tags and emphasis' }], stale: [],
        candidate: held('c2', 'script: audio tags', [unit(1), unit(3)]) });
      await settle(); await settle();
      r.saysWhatWasLeft = /enhanced 2 slides — review it before it lands · slide 2 left as it was: the agent changed the words/.test(said());
      press('Escape');
      await settle();
      // written for the ear, for the MODULE this slide is in (slide 2 opens
      // "Foundations", which runs to slide 3 — slide 4 opens "Operations")
      r.earRow = await paletteRun('ear', /Write the script for the ear…/);
      await pickRow(/module/);
      const earBody = lastEnhance();
      r.sentModuleSpoken = JSON.stringify(earBody?.slides) === '[2,3]' && earBody?.kind === 'spoken';
      r.saysWritingForTheEar = /writing for the ear: the “Foundations” module \(slides 2–3\)/.test(said());
      window.__es.emit('enhance', { state: 'done', ok: true, changed: [2, 3], failed: [], stale: [], kind: 'spoken', candidate: held('c3', 'script: written for the ear', [unit(2), unit(3)]) });
      await settle(); await settle();
      r.saysWrote = /wrote 2 slides for the ear — review it before it lands/.test(said());
      press('Escape');
      await settle();
      // the script matched to what the slide shows: its own row, this slide
      r.matchSlideRow = await paletteRun('match the script to the slide', /Match the script to the slide…/)
        && /⇄ match the slide — which slides/.test(wHead());
      await pickRow(/this slide/);
      r.sentMatchSlide = JSON.stringify(lastEnhance()?.slides) === '[2]' && lastEnhance()?.kind === 'match-slide';
      r.saysMatchingToTheSlide = /matching the script to the slide: slide 2's script/.test(said());
      window.__es.emit('enhance', { state: 'done', ok: true, changed: [2], failed: [], stale: [], kind: 'match-slide', candidate: held('c3m', 'script: matched to the slide', [unit(2)]) });
      await settle(); await settle();
      r.saysMatched = /matched slide 2 to the slide — review it before it lands/.test(said());
      press('Escape');
      await settle();
      // the slide's own words (PRESENTING_WRITING): a tool's palette row,
      // this slide, and the run posts the rewrite route with the tool
      const lastRewrite = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/rewrite')).pop()?.body;
      r.tightenRow = await paletteRun('tighten', /Tighten the slide text…/);
      r.tightenOnSlides = /✂ tighten — which slides\?/.test(wHead());
      await pickRow(/this slide/);
      r.tightenPosted = JSON.stringify(lastRewrite()?.slides) === '[2]' && lastRewrite()?.tool === 'tighten' && !document.querySelector(W);
      r.saysTightening = /tightening: slide 2's text/.test(said());
      window.__es.emit('enhance', { state: 'done', ok: true, changed: [2], failed: [], stale: [], kind: 'tighten', candidate: held('c5', 'text: tightened', [unit(2)]) });
      await settle(); await settle();
      r.saysTightened = /tightened slide 2 — review it before it lands/.test(said()) && !!review();
      press('Escape');
      await settle();
      // the custom tool asks for a line first, then the slides
      await paletteRun('instruction', /Rewrite the slide text with an instruction…/);
      const ask = document.querySelector(`${W} .writing-ask`);
      r.customAsks = !!ask && /custom instruction — what should change/.test(wHead());
      if (ask) { ask.value = 'use British spelling'; ask.dispatchEvent(new Event('input', { bubbles: true })); ask.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); }
      await settle();
      r.customThenSlides = /custom instruction — which slides\?/.test(wHead());
      await pickRow(/whole deck/);
      r.customPosted = lastRewrite()?.slides === 'all' && lastRewrite()?.tool === 'custom' && lastRewrite()?.instruction === 'use British spelling';
      window.__es.emit('enhance', { state: 'done', ok: false, stopped: true, kind: 'custom' });
      await settle();
      // the V panel: ✍ Writing tools… opens the same picker
      press('v');
      await settle();
      const vRow = [...document.querySelectorAll('.decklight-narr-workspace button')].find((n) => /^Writing tools…/.test(n.textContent));
      vRow?.click();
      await settle();
      r.vPanelOpensIt = !!vRow && !!document.querySelector(W) && wHead() === 'writing tools';
      press('Escape');
      await settle();
      // …and the notes editor's own button: the box is SAVED first, the
      // rewrite of this slide asked for, and the review opens over the card
      if (document.querySelector(Q)) press('Escape');
      await settle();
      deck.goto(2, 0);
      await paletteRun('speaker notes', /Edit speaker notes/);
      const box = document.querySelector('.decklight-editor textarea');
      const saved = box?.value;
      const btnOf = (c) => document.querySelector(`.decklight-editor .${c}`);
      r.idleWhenUnchanged = !!btnOf('notes-reset')?.disabled && !!btnOf('notes-compare')?.disabled;
      if (box) box.value = 'An unsaved line. [pause] And another.';   // a draft, not yet saved
      const before = box?.value;
      const notesPosts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/slide/notes')).length;
      const posted = notesPosts();
      const enhancePosts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/enhance')).length;
      const asked = enhancePosts();
      r.editorButton = btnOf('notes-writing')?.textContent === 'Writing tools…';
      r.tooltipNamesTheAgent = /Claude Code rewrites the notes/.test(btnOf('notes-writing')?.title ?? '');
      btnOf('notes-writing')?.click();
      await settle();
      r.editorOpensThePicker = !!document.querySelector(W) && wHead() === 'writing tools';
      await pickRow(/add audio tags/);
      await pickRow(/this slide/);
      await settle(); await settle();
      const lastNotes = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/slide/notes')).pop()?.body;
      r.boxSavedFirst = notesPosts() === posted + 1 && lastNotes()?.text === before && lastNotes()?.slide === 2;
      r.boxAskedForTags = enhancePosts() === asked + 1 && JSON.stringify(lastEnhance()?.slides) === '[2]' && lastEnhance()?.kind === 'tags';
      window.__es.emit('enhance', { state: 'done', ok: true, changed: [2], failed: [], stale: [], candidate: held('c4', 'script: audio tags', [unit(2)]) });
      await settle(); await settle();
      r.reviewOverTheCard = !!review() && !!document.querySelector('.decklight-editor');
      press('Escape');
      await settle();
      r.cardStays = !review() && !!document.querySelector('.decklight-editor') && box?.value === before;
      // ⇄ changes and ↺ reset still work on what was typed
      btnOf('notes-compare')?.click();
      await settle();
      const diff = document.querySelector('.decklight-editor .notes-diff');
      r.diffShown = !!diff && !diff.hidden && box.hidden
        && [...diff.querySelectorAll('ins')].some((n) => n.textContent.includes('An unsaved line.'));
      btnOf('notes-edit')?.click();
      await settle();
      btnOf('notes-reset')?.click();
      await settle(); await settle();
      r.resetToSaved = box.value === saved && !!btnOf('notes-reset')?.disabled
        && notesPosts() === posted + 2 && lastNotes()?.text === saved;
      // the quick actions: Rewrite and Match slide, each with the AI mark,
      // then Writing tools…; Rewrite follows the selection
      const quickLabel = (c) => btnOf(c)?.querySelector('.notes-quick-label')?.textContent;
      r.quickActions = quickLabel('notes-rewrite') === 'Rewrite' && quickLabel('notes-match-slide') === 'Match slide'
        && !!btnOf('notes-rewrite')?.querySelector('.ai-icon') && !!btnOf('notes-match-slide')?.querySelector('.ai-icon')
        && [...document.querySelectorAll('.decklight-editor .notes-rewrites > button')].map((b) => b.className.match(/notes-(rewrite|match-slide|writing)\b/)?.[1]).join() === 'rewrite,match-slide,writing';
      box.value = 'Keep this. The cache it pays off later. And this.';
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.focus();
      box.setSelectionRange(10, 40);   // " The cache it pays off later." with its leading space
      box.dispatchEvent(new Event('select', { bubbles: true }));
      await settle();
      r.labelSaysSelection = quickLabel('notes-rewrite') === 'Rewrite selection' && /only the selected words/.test(btnOf('notes-rewrite')?.title ?? '')
        && /Always the whole slide's notes, whatever is selected/.test(btnOf('notes-match-slide')?.title ?? '');
      const savedBefore = notesPosts();
      btnOf('notes-rewrite')?.click();
      await settle(); await settle();
      const sel = lastEnhance();
      r.rewritesTheSelection = notesPosts() === savedBefore + 1 && sel?.kind === 'rewrite' && JSON.stringify(sel?.slides) === '[2]'
        && sel?.passage?.text === 'The cache it pays off later.' && sel.passage.from === 11 && sel.passage.to === 39;
      const runMark = document.querySelector('.decklight-editor .notes-running');
      r.saysWhatItRewrites = !!runMark && !runMark.hidden && /rewriting the selection: “The cache it pays off later\.”/.test(runMark.textContent)
        && /rewriting: the selection in slide 2's script/.test(said()) && box.selectionStart === 11 && box.selectionEnd === 39;
      window.__es.emit('enhance', { state: 'done', ok: true, changed: [], failed: [], stale: [], kind: 'rewrite' });
      await settle();
      r.markGoesWhenDone = runMark.hidden;
      // the picker, opened with words selected: the selection leads the scopes for Rewrite
      box.setSelectionRange(11, 20);
      box.dispatchEvent(new Event('select', { bubbles: true }));
      btnOf('notes-writing')?.click();
      await settle();
      await pickRow(/^rewrite/);
      r.pickerOffersTheSelection = JSON.stringify(wRows()) === JSON.stringify(['the selection · 2 words', 'this slide · 2', 'module “Foundations” · 2', `whole deck · ${deck.state.totalSlides}`])
        && document.querySelector(`${W} .narr-sel .narr-text`)?.textContent === 'the selection · 2 words';
      await pickRow(/the selection/);
      await settle(); await settle();
      r.pickerSendsTheSelection = lastEnhance()?.passage?.text === 'The cache';
      window.__es.emit('enhance', { state: 'done', ok: true, changed: [], failed: [], stale: [], kind: 'rewrite' });
      await settle();
      // Match slide: always the whole slide's notes
      btnOf('notes-match-slide')?.click();
      await settle(); await settle();
      r.matchSlideIsWhole = lastEnhance()?.kind === 'match-slide' && !lastEnhance()?.passage && JSON.stringify(lastEnhance()?.slides) === '[2]';
      window.__es.emit('enhance', { state: 'done', ok: true, changed: [], failed: [], stale: [], kind: 'match-slide' });
      await settle();
      // the slide's own menu (the background right-click) offers it too
      const sec = deck._sections?.[1] ?? document.querySelector('.decklight section');
      sec?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }));
      await settle();
      const menuRow = [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((x) => x.textContent === 'Writing tools…');
      menuRow?.click();
      await settle();
      r.menuOpensIt = !!menuRow && !!document.querySelector(W);
      press('Escape');
      await settle();
      r.PASS = r.paletteRow && r.picksTheTool && r.matchSlideRow && r.sentMatchSlide && r.saysMatchingToTheSlide && r.saysMatched && r.footNamesTheAgent && r.thenTheSlides && r.leftGoesBack && r.escCloses
        && r.toolRow && r.toolRowOnSlides && r.sentSlide && r.saysDrafting && r.counts && r.saysDone
        && r.heldOpensTheReview && r.escDiscardsIt && r.sentAll && r.saysWhatWasLeft
        && r.earRow && r.sentModuleSpoken && r.saysWritingForTheEar && r.saysWrote && r.vPanelOpensIt
        && r.editorButton && r.tooltipNamesTheAgent && r.editorOpensThePicker && r.boxSavedFirst && r.boxAskedForTags
        && r.reviewOverTheCard && r.cardStays && r.idleWhenUnchanged && r.diffShown && r.resetToSaved && r.menuOpensIt
        && r.tightenRow && r.tightenOnSlides && r.tightenPosted && r.saysTightening && r.saysTightened
        && r.customAsks && r.customThenSlides && r.customPosted
        && r.quickActions && r.labelSaysSelection && r.rewritesTheSelection && r.saysWhatItRewrites && r.markGoesWhenDone
        && r.pickerOffersTheSelection && r.pickerSendsTheSelection && r.matchSlideIsWhole;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
