// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · addmenu
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'addmenu') {
      // Add ▾ (add-content.js, PRESENTING_EDITING): the bar's menu of kinds
      // and the palette's one row; a starter lands after the selection (or
      // before the notes), in place, selected, and its words in edit with
      // the placeholder selected; a diagram and a chart render in place;
      // a slide-template slide and a locked deck add nothing.
      await settle(); await settle();
      const deckEl = document.querySelector('.decklight');
      let reloads = 0;
      deckEl.addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const bar = () => document.querySelector('.decklight-editbar');
      const click = (el) => el?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const menuRows = () => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')].map((n) => n.textContent);
      const pick = (label) => click([...document.querySelectorAll('.decklight-ctxmenu .cm-row')].find((n) => n.textContent === label));
      const active = () => document.querySelector('.decklight-stage > section.active');
      const inserts = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/element/insert'));
      const KINDS = ['Heading', 'Text', 'Bullets', 'Numbered list', 'Quote', 'Figure', 'Conversation', 'Table', 'Code', 'Formula', 'Two columns', 'Diagram', 'Chart', 'Picture', 'Video', 'Terminal recording', 'Web page'];
      deck.goto(1, 0); await settle();
      const labels = [...(bar()?.querySelectorAll('.eb-btn .eb-label') ?? [])].map((n) => n.textContent);
      r.addSitsBesidePicture = labels.indexOf('Add ▾') === labels.indexOf('Picture') - 1;
      // the title selected, then Add ▾ → Bullets
      click(active().querySelector('h1')); await settle();
      click(bar().querySelector('.eb-add')); await settle();
      r.menuListsEveryKind = JSON.stringify(menuRows()) === JSON.stringify(KINDS);
      pick('Bullets'); await settle(); await settle();
      const ul = active().querySelector(':scope > ul');
      const li = ul?.querySelector('li');
      const sent = inserts().at(-1)?.body;
      r.askedAfterTheSelection = sent?.slide === 1 && sent?.index === 0 && sent?.kind === 'bullets' && sent?.quiet === true;
      r.landsAfterTheSelection = [...active().children].indexOf(ul) === 1;
      r.landsSelected = !!ul?.classList.contains('dl-selected');
      r.landsInEdit = !!li?.isContentEditable && li.classList.contains('dl-editing');
      r.placeholderSelected = window.getSelection().toString() === 'New point';
      document.execCommand('insertText', false, 'Fast feedback');
      // ⌘⏎ keeps: in a list, a bare Enter starts the next point
      li?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
      await settle(); await settle();
      const saved = CALLS.post.filter((c) => c.u.includes('/deck/edit/element/content')).at(-1)?.body;
      r.typingReplacesThePlaceholder = li?.textContent === 'Fast feedback' && saved?.index === 1 && /<li>Fast feedback<\/li>\n {2}<li>Another point<\/li>/.test(saved?.html ?? '');
      press('Escape'); await settle();
      // nothing selected: a diagram lands before the slide's asides, drawn whole and selected
      deck.goto(2, 0); await settle();
      click(bar().querySelector('.eb-add')); await settle();
      pick('Diagram'); await settle(); await settle();
      const svg = active().querySelector(':scope > svg');
      r.diagramBeforeTheAsides = !!svg?.nextElementSibling?.matches('aside') && inserts().at(-1)?.body.index === null;
      r.diagramIdsNamespaced = /^svgadd\d+-dl-wire-1$/.test(svg?.querySelector('marker')?.id ?? '') && /url\(#svgadd\d+-dl-wire-1\)/.test(svg?.querySelector('line')?.getAttribute('marker-end') ?? '');
      r.diagramShownWhole = deck.state.step > 0 && deck.state.step === (deck._records[1]?.groups.length ?? -1);
      r.diagramSelectedNotTyped = !!svg?.classList.contains('dl-selected') && !document.querySelector('[contenteditable]');
      press('Escape'); await settle();
      // two columns take the split layout; a chart is drawn in place by the engine
      deck.goto(3, 0); await settle();
      click(active().querySelector('h2')); await settle();
      click(bar().querySelector('.eb-add')); await settle();
      pick('Two columns'); await settle(); await settle();
      const cols = [...active().querySelectorAll(':scope > div')];
      r.columnsTakeTheSplit = active().getAttribute('data-layout') === 'split' && cols.length === 2 && [...active().children].indexOf(cols[0]) === 1
        && /split/.test(bar().querySelector('.eb-layout')?.textContent ?? '');
      r.columnsHeadingInEdit = !!cols[0]?.querySelector('h3')?.isContentEditable;
      cols[0]?.querySelector('h3')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      press('Escape'); await settle();
      click(bar().querySelector('.eb-add')); await settle();
      pick('Chart'); await settle(); await settle();
      const chart = active().querySelector(':scope > .chart');
      r.chartDrawnInPlace = !!chart?.querySelector('svg.chart-svg') && chart.classList.contains('dl-selected') && reloads === 0;
      press('Escape'); await settle();
      // code: highlighted in place, and its source open for typing
      deck.goto(4, 0); await settle();
      click(bar().querySelector('.eb-add')); await settle();
      pick('Code'); await settle(); await settle(); await settle();
      const code = active().querySelector(':scope > pre > code');
      r.codeInEdit = !!code && code.classList.contains('dl-editing') && /const answer = 42;/.test(code.textContent)
        && window.getSelection().toString().includes('const answer = 42;');
      code?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      r.codeHighlighted = !!code?.classList.contains('hljs') && !!code.querySelector('.code-line');
      press('Escape'); await settle();
      // a formula: the slide marked for math in the same write, typeset, and open as its TeX
      click(bar().querySelector('.eb-add')); await settle();
      pick('Formula'); await settle(); await settle(); await settle();
      const formula = [...active().querySelectorAll(':scope > p')].at(-1);
      r.formulaMarksTheSlide = active().hasAttribute('data-math') && inserts().at(-1)?.body.kind === 'formula';
      r.formulaOpenAsSource = !!formula?.isContentEditable && formula.textContent === '$$e^{i\\pi} + 1 = 0$$'
        && window.getSelection().toString() === '$$e^{i\\pi} + 1 = 0$$';
      formula?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      r.formulaTypeset = !!formula?.querySelector('math') && !formula.isContentEditable;
      press('Escape'); await settle();
      // a figure (DECK_ANATOMY): placed, given its length, its value typed first with the placeholder selected
      click(bar().querySelector('.eb-add')); await settle();
      pick('Figure'); await settle(); await settle();
      const figure = [...active().querySelectorAll(':scope > .figure')].at(-1);
      const figValue = figure?.querySelector('[data-figure]');
      r.figurePlaced = inserts().at(-1)?.body.kind === 'figure' && !!figure?.classList.contains('dl-selected')
        && figValue?.style.getPropertyValue('--figure-chars') === '3';
      r.figureValueInEdit = !!figValue?.isContentEditable && window.getSelection().toString() === '42%';
      figValue?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      press('Escape'); await settle();
      // a conversation (DECK_ANATOMY): placed, shown whole though it builds, its call coloured as code, its first turn typed first
      click(bar().querySelector('.eb-add')); await settle();
      pick('Conversation'); await settle(); await settle();
      const talk = [...active().querySelectorAll(':scope > .conversation')].at(-1);
      const firstTurn = talk?.querySelector(':scope > [data-role="user"]');
      r.conversationPlaced = inserts().at(-1)?.body.kind === 'conversation' && !!talk?.classList.contains('dl-selected')
        && [...(talk?.children ?? [])].every((t) => t.getAttribute('data-build-state') !== 'pending');
      r.conversationCallColoured = !!talk?.querySelector('[data-kind="tool-call"].turn-code .hljs-title, [data-kind="tool-call"].turn-code [class*="hljs-"]');
      r.conversationTurnInEdit = !!firstTurn?.isContentEditable && window.getSelection().toString() === 'A question the user asks';
      firstTurn?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await settle();
      press('Escape'); await settle();
      // a video: chosen (mp4 or webm), copied beside the deck, placed with its controls and selected
      click(bar().querySelector('.eb-add')); await settle();
      pick('Video'); await settle(); 
      const chooser = [...document.querySelectorAll('input[type=file]')].find((i) => i.accept === 'video/mp4,video/webm');
      r.videoChooserTakesVideos = !!chooser;
      const giveFiles = (input, files) => { const dt = new DataTransfer(); for (const f of files) dt.items.add(f); input.files = dt.files; input.dispatchEvent(new Event('change')); };
      if (chooser) giveFiles(chooser, [new File(['abc'], 'demo.mp4', { type: 'video/mp4' })]);
      await settle(); await settle(); await settle();
      const video = active().querySelector(':scope > video');
      const sentV = inserts().at(-1)?.body;
      const upV = CALLS.post.filter((c) => c.u.includes('/deck/edit/asset')).at(-1)?.body;
      r.videoCopiedThenPlaced = upV?.file === 'demo.mp4' && upV?.type === 'video/mp4' && sentV?.kind === 'video' && sentV?.with?.src === 'assets/demo.mp4';
      r.videoOnTheSlide = !!video && video.getAttribute('src') === 'assets/demo.mp4' && video.hasAttribute('controls') && video.classList.contains('dl-selected');
      r.videoSaysItIsNotCommitted = [...document.querySelectorAll('.decklight-toast')].some((n) => /demo\.mp4 is on slide 4 as assets\/demo\.mp4.*commit the video yourself/.test(n.textContent));
      press('Escape'); await settle();
      // one over the cap is refused before it is sent, the cap in the sentence
      const beforeUp = CALLS.post.filter((c) => c.u.includes('/deck/edit/asset')).length;
      const big = new File(['x'], 'huge.mp4', { type: 'video/mp4' });
      Object.defineProperty(big, 'size', { value: 250e6 });
      await RT.addContent?.addVideos?.([big], { slide: 4, sec: active() });
      r.videoOverTheCapRefused = CALLS.post.filter((c) => c.u.includes('/deck/edit/asset')).length === beforeUp
        && [...document.querySelectorAll('.decklight-toast')].some((n) => /huge\.mp4 was not added: a video on a slide is at most 200 MB, and it is 250 MB/.test(n.textContent));
      // dropped on the slide: placed the same way
      const dt = new DataTransfer();
      dt.items.add(new File(['def'], 'drop.webm', { type: 'video/webm' }));
      const at = active().querySelector('h2') ?? active();
      const rr = at.getBoundingClientRect();
      at.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: rr.left + 5, clientY: rr.top + 5 }));
      await settle(); await settle(); await settle();
      r.videoDropPlaced = inserts().at(-1)?.body.with?.src === 'assets/drop.webm' && !!active().querySelector(':scope > video[src="assets/drop.webm"]');
      // a terminal recording: with none beside the deck, it says how one is made and adds nothing
      const insertsBefore = inserts().length;
      click(bar().querySelector('.eb-add')); await settle();
      pick('Terminal recording'); await settle(); await settle();
      r.noRecordingSaysHow = inserts().length === insertsBefore && !document.querySelector('.decklight-ctxmenu')
        && [...document.querySelectorAll('.decklight-toast')].some((n) => /no terminal recording beside the deck yet.*\.term\.yaml.*decklight cast/.test(n.textContent));
      // with some, they are listed, and the one picked is placed, the deck reloading onto it
      window.__casts = [{ path: 'casts/demo.cast.json', bytes: 120 }, { path: 'casts/deep/b.cast.json', bytes: 80 }];
      click(bar().querySelector('.eb-add')); await settle();
      pick('Terminal recording'); await settle(); await settle();
      r.recordingsListed = JSON.stringify(menuRows()) === JSON.stringify(['casts/demo.cast.json', 'casts/deep/b.cast.json']);
      const reloadsBefore = reloads;
      pick('casts/demo.cast.json'); await settle(); await settle();
      const sentT = inserts().at(-1)?.body;
      r.recordingPlaced = sentT?.kind === 'terminal' && sentT?.with?.cast === 'casts/demo.cast.json' && sentT?.quiet === true;
      r.recordingReloadsOntoIt = reloads === reloadsBefore + 1;
      const terminalReloads = reloads - reloadsBefore;
      press('Escape'); await settle();
      // a web page: an https address asked above the bar, anything else said in the field
      click(bar().querySelector('.eb-add')); await settle();
      pick('Web page'); await settle();
      const ask = document.querySelector('.dl-url-ask input');
      const enter = (v) => { ask.value = v; ask.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); };
      const beforeW = inserts().length;
      if (ask) enter('http://example.com/');
      r.webPageAsksForHttps = !!ask && inserts().length === beforeW && /an https address/.test(document.querySelector('.dl-url-why')?.textContent ?? '');
      if (ask) enter('https://example.com/board');
      await settle(); await settle();
      const frame = active().querySelector(':scope > iframe');
      r.webPagePlaced = inserts().at(-1)?.body.kind === 'webpage' && inserts().at(-1)?.body.with?.url === 'https://example.com/board'
        && !!frame?.classList.contains('dl-selected') && getComputedStyle(frame).pointerEvents === 'none' && !document.querySelector('.dl-url-ask');
      r.webPageSaysWhereItIsBlank = [...document.querySelectorAll('.decklight-toast')].some((n) => /blank in no-trust mode, in a video export and offline/.test(n.textContent));
      press('Escape'); await settle();
      // the palette's one row opens the same menu
      runRow('add to slide'); await settle();
      r.paletteRowOpensTheMenu = JSON.stringify(menuRows()) === JSON.stringify(KINDS);
      press('Escape'); await settle();
      // a slide that follows a slide template: Add is off, says why, writes nothing
      const before = inserts().length;
      active().setAttribute('data-template', 'acme/divider');
      deck.goto(3, 0); await settle(); deck.goto(4, 0); await settle();
      const addBtn = bar().querySelector('.eb-add');
      r.templateSlideTurnsAddOff = addBtn?.getAttribute('aria-disabled') === 'true';
      click(addBtn); await settle();
      r.templateSlideSaysWhy = !document.querySelector('.decklight-ctxmenu') && inserts().length === before
        && [...document.querySelectorAll('.decklight-toast')].some((n) => /slide template/.test(n.textContent));
      active().removeAttribute('data-template');
      // locked: no bar, and no palette row
      click(bar().querySelector('.eb-lock')); await settle(); await settle();
      press('/');
      for (const ch of 'add to slide') press(ch);
      await settle();
      r.lockedAddsNothing = !bar() && !palNames().includes('Add to slide…');
      press('Escape');
      r.noReload = reloads === terminalReloads;
      r.PASS = r.figurePlaced && r.figureValueInEdit && r.addSitsBesidePicture && r.menuListsEveryKind && r.askedAfterTheSelection && r.landsAfterTheSelection && r.landsSelected
        && r.landsInEdit && r.placeholderSelected && r.typingReplacesThePlaceholder && r.diagramBeforeTheAsides && r.diagramIdsNamespaced
        && r.diagramShownWhole && r.diagramSelectedNotTyped && r.columnsTakeTheSplit && r.columnsHeadingInEdit && r.chartDrawnInPlace
        && r.codeInEdit && r.codeHighlighted && r.formulaMarksTheSlide && r.formulaOpenAsSource && r.formulaTypeset
        && r.videoChooserTakesVideos && r.videoCopiedThenPlaced && r.videoOnTheSlide && r.videoSaysItIsNotCommitted && r.videoOverTheCapRefused && r.videoDropPlaced
        && r.noRecordingSaysHow && r.recordingsListed && r.recordingPlaced && r.recordingReloadsOntoIt
        && r.webPageAsksForHttps && r.webPagePlaced && r.webPageSaysWhereItIsBlank
        && r.paletteRowOpensTheMenu && r.templateSlideTurnsAddOff && r.templateSlideSaysWhy
        && r.lockedAddsNothing && r.noReload;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
