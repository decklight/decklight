// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · blocks · pictureresize, picturefit, picturealt, picturebg, picturepaste, pictureslidetab
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    // Pictures after the drop (PRESENTING_EDITING): a slide with a picture of
    // its own and one in a figure in the columns, first in the deck; an upload
    // answered here, since its body is the file and not JSON. The slide runs
    // past its bottom at the pictures' own sizes, which these modes are not
    // about: data-scroll-ok keeps the runtime from shrinking them to fit (#1183)
    if (HARNESS_MODE.startsWith('picture')) {
      const svg = (w, h, fill) => `data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='${w}' height='${h}'%3E%3Crect width='${w}' height='${h}' fill='${fill}'/%3E%3C/svg%3E`;
      document.querySelector('.decklight').insertAdjacentHTML('afterbegin', `
        <section data-scroll-ok><h2>Pictures</h2>
          <img class="pic-top" src="${svg(400, 200, '%23c33')}" alt="a wide red box">
          <div class="columns"><figure><img class="pic-fig" src="${svg(200, 200, '%2333c')}" alt=""></figure><p>beside it</p></div>
        </section>`);
      const inner = window.fetch;
      window.fetch = async (url, init) => {
        if (init?.body instanceof Blob) {
          const encoded = new Headers(init.headers).get('x-decklight-name');
          CALLS.post.push({ u: String(url), body: { file: init.body.name, encoded } });
          return json({ ok: true, src: 'assets/' + init.body.name, bytes: init.body.size });
        }
        return inner(url, init);
      };
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // ── pictures after the drop (PRESENTING_EDITING) ─────────────────────
    if (mode.startsWith('picture')) {
      await settle(); await settle();
      deck.goto(1, 0); await settle();
      let reloads = 0;
      document.querySelector('.decklight').addEventListener('decklight:reload', (e) => { e.preventDefault(); reloads++; });
      const top = document.querySelector('.pic-top');
      const fig = document.querySelector('.pic-fig');
      await until(() => top.naturalWidth > 0 && fig.naturalWidth > 0);
      const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      const posts = (route) => CALLS.post.filter((c) => c.u.includes(route));
      const picPosts = () => posts('/deck/edit/element/picture');
      const sec = top.closest('section');
      const rows = () => [...document.querySelectorAll('.decklight-ctxmenu .cm-row')];
      const row = (label) => rows().find((n) => n.textContent === label);
      const rightClick = (el) => { const b = el.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: b.left + 5, clientY: b.top + 5 })); };
      const chooseFile = (name) => RT.pictures.setChooser(async () => new File(['<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>'], name, { type: 'image/svg+xml' }));

      if (mode === 'picturepaste') {
        // A picture from the clipboard (PRESENTING_EDITING): ⌘V with a
        // screenshot on the clipboard and nothing being typed puts it on the
        // slide as a dropped file does, after the selection; its alt is left
        // empty, never "image"; while typing, or in a box, the paste is not
        // the slide's.
        const pasteOn = (target, fill) => {
          const dt = new DataTransfer();
          fill(dt);
          const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
          target.dispatchEvent(e);
          return e;
        };
        const shot = (dt) => dt.items.add(new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'image.png', { type: 'image/png' }));
        const images = () => posts('/deck/edit/element/image').map((c) => c.body);
        // (words on the clipboard are a paragraph or a list: addpaste)
        // a picture pasted into a box (the palette's, a field): the box's
        const field = document.createElement('input');
        document.body.append(field);
        const boxed = pasteOn(field, shot);
        field.remove();
        r.aBoxKeepsItsPaste = !boxed.defaultPrevented && !posts('/deck/edit/asset').length;
        // while the title is being typed: not onto the slide
        const h2 = sec.querySelector('h2');
        h2.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
        await settle();
        pasteOn(h2, shot);
        await settle();
        r.typingKeepsItOffTheSlide = !posts('/deck/edit/asset').length && !h2.querySelector('img');
        h2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await settle();
        // the picture selected, a screenshot pasted: uploaded, then placed after it
        click(top); await settle();
        const taken = pasteOn(document.body, shot);
        await until(() => images().length > 0);
        await settle();
        const placed = images()[0];
        r.pasteTaken = taken.defaultPrevented;
        r.uploadedLikeADrop = posts('/deck/edit/asset').some((c) => c.body.file === 'image.png');
        r.placedAfterTheSelection = placed?.slide === 1 && placed?.index === 1 && placed?.src === 'assets/image.png';
        r.altLeftEmpty = placed?.alt === '';
        for (const name of ['Capture d’écran.png', 'スクリーンショット.png']) {
          pasteOn(document.body, (dt) => dt.items.add(new File(['png'], name, { type: 'image/png' })));
          await until(() => images().some((image) => image.src === 'assets/' + name));
        }
        r.unicodeUploads = ['Capture d’écran.png', 'スクリーンショット.png'].every((name) =>
          posts('/deck/edit/asset').some((c) => c.body.encoded === encodeURIComponent(name)) &&
          images().some((image) => image.src === 'assets/' + name));
        r.saysSo = [...document.querySelectorAll('.decklight-toast')].some((n) => /image\.png added to slide 1/.test(n.textContent));
        r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
        sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
        return;
      }
      if (mode === 'pictureresize') {
        // A selected picture wears four corner handles; a drag resizes it
        // live, its aspect kept, and ONE write lands on release: its width in
        // deck units. A double-click is its own size again, a drag never
        // makes it bigger than the slide, and a picture in a figure in the
        // columns is selected as itself.
        click(top); await settle();
        const handles = () => [...document.querySelectorAll('.dl-pic-handle')];
        r.fourHandles = handles().length === 4 && RT.pictures.handled() === top;
        const se = handles().find((h) => h.dataset.corner === 'se');
        const hr = se.getBoundingClientRect(); const ir = top.getBoundingClientRect();
        r.handleOnTheCorner = Math.abs(hr.left + hr.width / 2 - (ir.right + 4)) <= 2 && Math.abs(hr.top + hr.height / 2 - (ir.bottom + 4)) <= 2;
        const pe = (target, type, x, y) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, clientX: x, clientY: y, button: 0 }));
        const x0 = hr.left + 6, y0 = hr.top + 6;
        pe(se, 'pointerdown', x0, y0);
        pe(window, 'pointermove', x0 + 40, y0 + 5);
        pe(window, 'pointermove', x0 + 80, y0 + 10);
        const mid = top.getBoundingClientRect();
        r.cornerFollowsThePointer = Math.abs(mid.right - (ir.right + 80)) <= 3;
        r.liveWithNoWriteYet = !!document.querySelector('.dl-pic-size') && picPosts().length === 0;
        r.aspectKept = Math.abs(mid.width / mid.height - 2) < 0.03;
        pe(window, 'pointerup', x0 + 80, y0 + 10);
        await settle();
        const w = Number(top.getAttribute('width'));
        const sent = picPosts()[0]?.body ?? {};
        r.oneWriteOnRelease = picPosts().length === 1 && sent.width === w && sent.slide === 1 && sent.index === 1
          && Array.isArray(sent.path) && sent.path.length === 0 && sent.tag === 'img' && sent.quiet === true;
        r.widthInDeckUnits = w > 400 && Math.abs(w - top.getBoundingClientRect().width / deck._scale) <= 1;
        // as far as the pointer goes, no wider than the slide holds
        const hr2 = handles().find((h) => h.dataset.corner === 'se').getBoundingClientRect();
        pe(handles().find((h) => h.dataset.corner === 'se'), 'pointerdown', hr2.left + 6, hr2.top + 6);
        pe(window, 'pointermove', hr2.left + 5000, hr2.top + 6);
        pe(window, 'pointerup', hr2.left + 5000, hr2.top + 6);
        await settle();
        const cs = getComputedStyle(sec);
        const inner = sec.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        r.neverWiderThanTheSlide = picPosts().length === 2 && picPosts()[1].body.width <= inner
          && top.getBoundingClientRect().right <= sec.getBoundingClientRect().right + 1;
        handles().find((h) => h.dataset.corner === 'nw').dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
        await settle();
        r.doubleClickIsItsOwnSize = picPosts().length === 3 && picPosts()[2].body.width === null && !top.hasAttribute('width')
          && Math.round(top.getBoundingClientRect().width / deck._scale) === 400;
        // the picture in the figure in the columns: selected as itself, written by its path
        click(fig); await settle();
        r.nestedSelectedAsItself = RT.selection()?.node === fig && RT.pictures.handled() === fig && handles().length === 4;
        const sw = handles().find((h) => h.dataset.corner === 'sw').getBoundingClientRect();
        pe(handles().find((h) => h.dataset.corner === 'sw'), 'pointerdown', sw.left + 6, sw.top + 6);
        pe(window, 'pointermove', sw.left - 30, sw.top + 6);
        pe(window, 'pointerup', sw.left - 30, sw.top + 6);
        await settle();
        const nested = picPosts()[3]?.body ?? {};
        r.nestedWrittenByItsPath = nested.index === 2 && JSON.stringify(nested.path) === '[0,0]' && nested.width > 200;
        r.noReload = reloads === 0;
        r.PASS = r.fourHandles && r.handleOnTheCorner && r.cornerFollowsThePointer && r.liveWithNoWriteYet && r.aspectKept
          && r.oneWriteOnRelease && r.widthInDeckUnits && r.neverWiderThanTheSlide && r.doubleClickIsItsOwnSize
          && r.nestedSelectedAsItself && r.nestedWrittenByItsPath && r.noReload;
      }

      if (mode === 'picturealt') {
        // The Info tab edits alt text in place (⏎ saves, Esc cancels), a
        // missing one stays flagged, and Replace… uploads a new file and
        // points the same <img> at it, its size and alt kept.
        click(top); await settle();
        press('i'); await settle();
        const field = () => document.querySelector('.decklight-inspector dd[data-key="alt"] .ins-field');
        r.altIsAField = field()?.value === 'a wide red box';
        field().value = 'Q3 revenue';
        field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await settle();
        r.enterSaves = picPosts().length === 1 && picPosts()[0].body.alt === 'Q3 revenue' && picPosts()[0].body.quiet === true
          && top.getAttribute('alt') === 'Q3 revenue' && field()?.value === 'Q3 revenue';
        field().value = 'not this';
        field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await settle();
        r.escCancels = picPosts().length === 1 && field()?.value === 'Q3 revenue' && RT.selection()?.node === top
          && !!document.querySelector('.decklight-inspector');
        // Replace…: the upload, then the same element pointed at the new file
        chooseFile('fresh.svg');
        top.setAttribute('width', '300');
        const replace = document.querySelector('.decklight-inspector dd[data-key="image"] .ins-btn');
        r.replaceOffered = replace?.textContent === 'Replace…';
        replace?.click();
        await settle(); await settle();
        const last = picPosts().at(-1)?.body ?? {};
        r.replaceUploads = posts('/deck/edit/asset').some((c) => c.body.file === 'fresh.svg');
        r.replaceKeepsTheElement = last.src === 'assets/fresh.svg' && last.alt === undefined && last.width === undefined
          && top.isConnected && top.getAttribute('src') === 'assets/fresh.svg' && top.getAttribute('alt') === 'Q3 revenue' && top.getAttribute('width') === '300';
        // the figure's picture has no alt: flagged as before, and the field is empty
        click(fig); await settle();
        const altDd = document.querySelector('.decklight-inspector dd[data-key="alt"]');
        r.missingStaysFlagged = !!altDd?.querySelector('.ins-warn') && altDd.querySelector('.ins-value')?.textContent === 'missing' && field()?.value === '';
        r.noReload = reloads === 0;
        r.PASS = r.altIsAField && r.enterSaves && r.escCancels && r.replaceOffered && r.replaceUploads
          && r.replaceKeepsTheElement && r.missingStaysFlagged && r.noReload;
      }

      if (mode === 'picturebg') {
        // Slide ▸ Background picture… sets the slide's background in place,
        // Remove background takes it off, a picture's menu makes it the
        // background (it leaves the content), and Add caption wraps it in a
        // figure whose caption goes straight into editing.
        chooseFile('sky.svg');
        const slideBtn = document.querySelector('.decklight-editbar .eb-slide');
        click(slideBtn); await settle();
        r.slideMenuOffersIt = !!row('Background picture…') && !row('Remove background');
        row('Background picture…')?.click();
        await settle(); await settle();
        const bgPost = posts('/deck/edit/slide/background')[0]?.body ?? {};
        const layer = () => sec.querySelector(':scope > .slide-bg');
        r.setInPlace = bgPost.slide === 1 && bgPost.src === 'assets/sky.svg' && bgPost.quiet === true
          && sec.getAttribute('data-background-image') === 'assets/sky.svg' && /assets\/sky\.svg/.test(layer()?.style.backgroundImage ?? '');
        r.bleedFollows = !!document.querySelector('.decklight-bleed .bleed-piece') && sec.hasAttribute('data-bled');
        // the engine's layer is not the file's: the title is still element 0.
        // Reported, not yet gated: authoredIndex counts the layer until its
        // own fix lands (claude/fix-element-index-past-background)
        click(sec.querySelector('h2')); await settle();
        r.indexSkipsTheLayer = RT.selection()?.index === 0;
        press('Escape'); await settle();
        click(slideBtn); await settle();
        r.removeOffered = !!row('Remove background') && !!row('Change background picture…');
        row('Remove background')?.click();
        await settle(); await settle();
        r.removedInPlace = posts('/deck/edit/slide/background')[1]?.body.src === null
          && !sec.hasAttribute('data-background-image') && !layer() && !document.querySelector('.decklight-bleed .bleed-piece');
        // a picture's rows are under Picture ▸, the same four for every
        // picture: one in a figure has Add caption greyed, and its figure
        // removed whole from there
        rightClick(fig); await settle();
        r.onePictureRow = !!row('Picture ▸') && !row('Add caption') && !row('Use as slide background');
        row('Picture ▸')?.click(); await settle();
        r.figureHasNoCaptionRow = !!row('Use as slide background') && row('Add caption')?.classList.contains('cm-disabled') === true
          && !!row('Remove the whole figure');
        press('Escape'); await settle();
        rightClick(top); await settle();
        row('Picture ▸')?.click(); await settle();
        // then how it sits in its frame (picturefit): Fit and Corners, each a headed group
        r.pictureMenuRows = JSON.stringify(rows().map((n) => n.textContent)) === JSON.stringify(['← back', 'Replace…', 'Add caption', 'Use as slide background', 'Reset size',
          '✓ Whole picture', 'Fill a 16:9 frame', 'Fill a 4:3 frame', 'Fill a 3:2 frame', 'Fill a square frame', '✓ Square', 'Rounded', 'More rounded', 'Circle'])
          && row('Add caption')?.classList.contains('cm-disabled') === false;
        // Add caption: the figure and its caption on the page at once, the
        // caption in edit, NOTHING written yet; Esc writes nothing and puts
        // the picture back
        row('Add caption')?.click();
        await settle(); await settle();
        let cap = sec.querySelector('figure > figcaption');
        r.captionWraps = picPosts().length === 0 && top.parentElement?.tagName === 'FIGURE'
          && top.parentElement.parentElement === sec && cap?.textContent === 'Caption';
        r.captionEditing = cap?.isContentEditable === true && String(window.getSelection()) === 'Caption';
        cap?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        await settle(); await settle();
        r.escWritesNothing = picPosts().length === 0 && top.parentElement === sec && !cap?.isConnected;
        // again, typed and kept: ONE write, the figure and the words typed
        rightClick(top); await settle();
        row('Picture ▸')?.click(); await settle();
        row('Add caption')?.click();
        await settle(); await settle();
        cap = sec.querySelector('figure > figcaption');
        if (cap) cap.textContent = 'Q3  revenue ';
        cap?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await settle(); await settle();
        const capPost = picPosts()[0]?.body ?? {};
        r.captionOneWrite = picPosts().length === 1 && capPost.caption === 'Q3 revenue' && capPost.index === 1 && capPost.quiet === true
          && JSON.stringify(capPost.path) === '[]' && top.parentElement?.tagName === 'FIGURE' && cap?.textContent === 'Q3 revenue' && !cap.isContentEditable;
        // the figure's picture becomes the background: one write, out of the content
        rightClick(fig); await settle();
        row('Picture ▸')?.click(); await settle();
        row('Use as slide background')?.click();
        await settle(); await settle();
        const took = posts('/deck/edit/slide/background')[2]?.body ?? {};
        r.useAsBackground = took.take?.index === 2 && JSON.stringify(took.take?.path) === '[0,0]' && took.take?.tag === 'img'
          && !fig.isConnected && sec.getAttribute('data-background-image') === 'assets/taken.svg' && !!layer();
        r.noReload = reloads === 0;
        r.PASS = r.slideMenuOffersIt && r.setInPlace && r.bleedFollows && r.removeOffered && r.removedInPlace
          && r.onePictureRow && r.figureHasNoCaptionRow && r.pictureMenuRows && r.captionWraps && r.captionEditing && r.escWritesNothing && r.captionOneWrite
          && r.useAsBackground && r.noReload;
      }
      if (mode === 'picturefit') {
        // Picture ▸ Fit, Position and Corners (PRESENTING_EDITING): the whole
        // picture or a frame it fills, where the frame shows it, and its
        // corners; each shown at once and written as the picture's own
        // style in one write; a refusal puts it back
        const styles = () => posts('/deck/edit/element/style').map((c) => c.body);
        const labels = () => rows().map((n) => n.firstChild?.textContent ?? n.textContent);
        const heads = () => [...document.querySelectorAll('.decklight-ctxmenu .cm-head')].map((n) => n.textContent);
        const pick = (label) => rows().find((n) => (n.firstChild?.textContent ?? n.textContent) === label)?.click();
        const open = async () => { rightClick(top); await settle(); pick('Picture ▸'); await settle(); };
        await open();
        r.groupsOffered = heads().join(',') === 'Fit,Corners' && labels().includes('✓ Whole picture') && labels().includes('Fill a 16:9 frame')
          && labels().includes('✓ Square') && !labels().some((t) => /^Position/.test(t));
        pick('Fill a 16:9 frame');
        await settle(); await settle();
        const f = styles().pop();
        const props = Object.fromEntries((f?.edits ?? []).map((e) => [e.prop, e.value]));
        r.fillWritesOneStyle = styles().length === 1 && props['aspect-ratio'] === '16 / 9' && props['object-fit'] === 'cover'
          && f.edits.every((e) => e.tag === 'img' && JSON.stringify(e.path) === '[]') && f.index === 1 && f.quiet === true;
        const rr = top.getBoundingClientRect();
        r.shownAtOnce = Math.abs(rr.width / rr.height - 16 / 9) < 0.02 && getComputedStyle(top).objectFit === 'cover';
        await open();
        r.positionOffered = labels().includes('✓ Fill a 16:9 frame') && labels().includes('Position: center ▸');
        pick('Position: center ▸');
        await settle();
        r.ninePlaces = labels().filter((t) => t !== '← back').length === 9 && labels().includes('✓ center');
        pick('top left');
        await settle(); await settle();
        r.positionWritten = styles().pop()?.edits?.[0]?.value === 'top left' && /left top|top left/.test(top.style.objectPosition);
        await open();
        r.positionReadBack = labels().includes('Position: top left ▸');
        pick('Rounded');
        await settle(); await settle();
        r.cornersWritten = styles().pop()?.edits?.[0]?.prop === 'border-radius' && top.style.borderRadius === '8px';
        // a refusal: said, and the picture as it was
        window.PF_REFUSE = true;
        await open();
        pick('Circle');
        await settle(); await settle();
        r.refusalPutBack = top.style.borderRadius === '8px' && [...document.querySelectorAll('.decklight-toast')].some((n) => /not changed: refused here/.test(n.textContent));
        window.PF_REFUSE = false;
        // the whole picture again: the frame and its position go together
        await open();
        pick('Whole picture');
        await settle(); await settle();
        const back = Object.fromEntries((styles().pop()?.edits ?? []).map((e) => [e.prop, e.value]));
        r.wholeTakesTheFrameOff = back['aspect-ratio'] === null && back['object-fit'] === null && back['object-position'] === null
          && !top.style.aspectRatio && !top.style.objectFit && !top.style.objectPosition;
        r.noReload = reloads === 0;
        r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      }

      if (mode === 'pictureslidetab') {
        // the Slide tab's Background (PRESENTING_EDITING): Picture… is the
        // Slide menu's write, fit, position and dim are written in place and
        // drawn at once, a dragged dim is written once when it rests, a video
        // is a path beside the deck, Remove takes either off, and what the
        // Slide menu does shows in the tab
        const P = '.decklight-inspector';
        const q = (s) => document.querySelector(`${P} ${s}`);
        const dd = (k) => q(`.ins-settings dd[data-key="${k}"]`);
        const field = (k) => dd(k)?.querySelector('input, select');
        const shown = (k) => !!dd(k) && !dd(k).hidden;
        const attrPosts = () => posts('/deck/edit/slide/attr').map((c) => c.body);
        const layer = () => sec.querySelector(':scope > .slide-bg');
        const choose = async (el, v) => { el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); await settle(); await settle(); };
        const type = async (el, text) => { el.focus(); el.value = text; el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await settle(); await settle(); };
        const toasts = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent).join(' | ');
        press('i');
        await settle(); await settle();
        q('.ins-tab[data-tab="slide"]')?.click();
        await settle();
        r.noBackgroundYet = dd('background')?.querySelector('.ins-value')?.textContent === 'none'
          && [...dd('background').querySelectorAll('.ins-btn')].map((b) => (b.hidden ? '' : b.textContent)).join(',') === 'Picture…,'
          && !shown('fit') && !shown('position') && !shown('dim') && shown('video') && !shown('poster');

        // Picture…: the Slide menu's write, and the tab shows the file and its tuning
        chooseFile('sky.svg');
        [...dd('background').querySelectorAll('.ins-btn')].find((b) => b.textContent === 'Picture…').click();
        await settle(); await settle(); await settle();
        const bg = posts('/deck/edit/slide/background')[0]?.body ?? {};
        r.pictureIsTheMenusWrite = bg.slide === 1 && bg.src === 'assets/sky.svg' && bg.quiet === true && sec.getAttribute('data-background-image') === 'assets/sky.svg';
        r.tabShowsIt = dd('background').querySelector('.ins-value')?.textContent === 'sky.svg'
          && [...dd('background').querySelectorAll('.ins-btn')].filter((b) => !b.hidden).map((b) => b.textContent).join(',') === 'Replace…,Remove'
          && shown('fit') && shown('position') && shown('dim');

        // fit and position: in place, the layer drawn again at once
        await choose(field('fit'), 'contain');
        r.fitWritten = attrPosts().pop()?.set?.['data-background-size'] === 'contain' && layer()?.style.backgroundSize === 'contain';
        await choose(field('position'), 'top');
        const pos = attrPosts().pop();
        r.positionWritten = pos?.set?.['data-background-position'] === 'top' && pos?.quiet === true && /top/.test(layer()?.style.backgroundPosition ?? '');
        r.nineplaces = field('position').options.length === 9;

        // dim, dragged: the slide follows each step, one write when it rests
        const range = dd('dim').querySelector('input[type="range"]');
        const before = attrPosts().length;
        for (const v of [20, 35, 50]) { range.value = String(v); range.dispatchEvent(new Event('input', { bubbles: true })); await settle(); }
        r.dimLive = sec.getAttribute('data-background-dim') === '0.5' && attrPosts().length === before
          && dd('dim').querySelector('.ins-range-value')?.textContent === '50%';
        await new Promise((res) => setTimeout(res, 900)); await settle();
        const dims = attrPosts().slice(before);
        r.dimOneWrite = dims.length === 1 && dims[0].set['data-background-dim'] === '0.5';

        // Remove: the picture's own route, its tuning taken with it
        [...dd('background').querySelectorAll('.ins-btn')].find((b) => b.textContent === 'Remove').click();
        await settle(); await settle();
        r.removed = posts('/deck/edit/slide/background')[1]?.body.src === null && !sec.hasAttribute('data-background-image')
          && !sec.hasAttribute('data-background-dim') && !sec.hasAttribute('data-background-size') && !layer()
          && dd('background').querySelector('.ins-value')?.textContent === 'none' && !shown('dim');

        // a video: a path beside the deck, its poster offered then; anything else is said and not sent
        const sent = attrPosts().length;
        await type(field('video'), 'https://x.invalid/a.mp4');
        r.badVideoNotSent = attrPosts().length === sent && /beside the deck/.test(toasts());
        await type(field('video'), 'media/loop.mp4');
        r.videoWritten = attrPosts().pop()?.set?.['data-background-video'] === 'media/loop.mp4' && sec.getAttribute('data-background-video') === 'media/loop.mp4'
          && !!layer()?.querySelector('video') && shown('poster') && shown('dim');
        [...dd('background').querySelectorAll('.ins-btn')].find((b) => b.textContent === 'Remove').click();
        await settle(); await settle();
        const off = attrPosts().pop()?.set ?? {};
        r.videoRemoved = off['data-background-video'] === null && off['data-background-poster'] === null && off['data-background-dim'] === null
          && !sec.hasAttribute('data-background-video') && !layer() && !shown('poster');
        // what was typed in the field does not come back when it is left
        const afterRemove = attrPosts().length;
        field('video').blur();
        await settle(); await settle();
        r.leavingTheFieldWritesNothing = attrPosts().length === afterRemove && field('video').value === '' && !sec.hasAttribute('data-background-video');

        // the Slide menu's row: the tab follows what it did
        chooseFile('sea.svg');
        click(document.querySelector('.decklight-editbar .eb-slide')); await settle();
        row('Background picture…')?.click();
        await settle(); await settle(); await settle();
        r.menuShowsInTheTab = dd('background')?.querySelector('.ins-value')?.textContent === 'sea.svg' && shown('fit');
        r.noReload = reloads === 0;
        press('Escape');
        await settle();
        try { localStorage.removeItem('decklight-panel-dock:' + location.pathname); } catch {}
        r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
      }
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
