// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · deckcheck
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    // Check deck… (deckcheck): one slide per thing the open deck can find,
    // after the four clean ones, plus a crowded slide that says it is meant
    if (HARNESS_MODE === 'deckcheck') {
      // what the edit server would have put in the head (DESIGN_SYSTEM_MIGRATIONS): the toast points at the panel's row
      document.head.insertAdjacentHTML('beforeend', '<meta name="decklight-design-system-behind" data-ref="acme@acme-mkt" data-version="3.0.0" content="Acme Brand: written for acme 2.0.0, this machine serves 3.0.0: 3 renamed names (text-main → text-body, …). Migrate with the acme-migrate skill, or decklight design-system migrate acme@acme-mkt engine.html">');
      // the file's half, as GET /deck/edit/check answers it: three deck-wide, one a slide's with a batchable
      // fix, one the page also measures (dropped), one only the file can see (kept)
      window.__fileFindings = [
        { level: 'warn', rule: 'ds-behind', slide: null, title: 'head', message: 'acme@acme-mkt — written for acme 2.0.0, this machine serves 3.0.0: 3 renamed names (text-main → text-body, …). Migrate with the acme-migrate skill, or decklight design-system migrate acme@acme-mkt engine.html',
          fix: { kind: 'migrate', ref: 'acme@acme-mkt', label: 'Migrate to acme 3.0.0 · 3 renames', skills: ['acme-migrate'] } },
        { level: 'warn', rule: 'theme-off-brand', slide: null, title: 'head', message: '"theme": "aurora" is not one of the brand\'s themes (acme-dark, acme-light) — a deck held to its brand opens on acme-dark instead',
          fix: { kind: 'theme', theme: 'acme-dark', label: 'Switch to acme-dark, the brand’s first theme' } },
        { level: 'warn', rule: 'unaccounted-script', slide: null, title: 'head', message: 'line 3: unaccounted script block (120 B) — --no-trust --strict would strip this' },
        { level: 'warn', rule: 'off-role', slide: 2, title: 'Two', message: '--acme-color-text-main (was renamed text-body in 3.0.0) is not one of the design system\'s roles',
          fix: { kind: 'rename', slide: 2, batch: true, label: 'Rename text-main → text-body on slide 2' } },
        { level: 'warn', rule: 'clicks-vs-builds', slide: 9, title: 'Two clicks, no builds', message: 'the file\'s reading, which the page\'s measurement replaces' },
        { level: 'error', rule: 'missing-asset', slide: 10, title: 'Broken image', message: 'missing asset: no-such-image.png — <img src> points at nothing on disk' },
      ];
      const li = (n) => Array.from({ length: n }, (_, i) => `<li>point ${i + 1}</li>`).join('');
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `
        <section><h2>Seven points</h2><ul>${li(7)}</ul></section>
        <section data-layout="split"><h2>Pros and cons</h2><div><h3>Pros</h3><ul>${li(3)}</ul></div><div><h3>Cons</h3><ul>${li(6)}</ul></div></section>
        <section style="font-size:0.85em"><h2>Squeezed</h2><p>Short.</p></section>
        <section data-dense-ok><h2>Reference</h2><ul>${li(6)}</ul></section>
        <section><h2>Two clicks, no builds</h2><p>Nothing builds here.</p><aside class="notes"><p>One</p><p>[click]</p><p>Two</p><p>[click]</p><p>Three</p></aside></section>
        <section><h2>Broken image</h2><img src="no-such-image.png" alt=""></section>
        <section data-template="x/module-title"><p data-slot="number">01</p><p data-slot="eyebrow">Module 01</p><h2 data-slot="title">The AI Gap</h2><p data-slot="subtitle">Why systems fall short</p></section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'deckcheck') {
      // SLIDE_DENSITY, measured: the runtime marks a crowded slide the way it
      // marks a clipped one, so decklight check reads it off the print view
      const secs = deck._sections;
      await until(() => secs[9].querySelector('img').complete);
      await settle(); await settle();       // /deck/ping: write mode, and the behind toast
      // ⌘⏎ with nothing to save, in write mode, is not fullscreen: it says so
      const saysNow = (re) => [...document.querySelectorAll('.decklight-toast')].some((x) => re.test(x.textContent));
      press('Enter', { metaKey: true, ctrlKey: true });
      r.cmdEnterWithNothingToSaveStays = !document.fullscreenElement && saysNow(/nothing to save here — F is fullscreen/);
      r.cleanSlidesUnmarked = secs.slice(0, 4).every((x) => !x.hasAttribute('data-dense'));
      r.bulletsMarked = secs[4].getAttribute('data-dense') === '7 bullets';
      r.splitCountsPerColumn = secs[5].getAttribute('data-dense') === '6 bullets in one column';
      r.shrunkTypeMarked = secs[6].getAttribute('data-dense') === 'type shrunk to 0.85em';
      r.denseOkOptsOut = !secs[7].hasAttribute('data-dense');
      r.titleCompanionsNotParagraphs = !secs[10].hasAttribute('data-dense');

      // the page's own findings, as a list a headless probe can read (the file's join once the panel has asked)
      const found = deck.check();
      const at = (n) => found.filter((f) => f.slide === n).map((f) => f.rule).join(',');
      r.checkFindsEach = at(5) === 'dense' && at(6) === 'dense' && at(7) === 'dense' && at(8) === ''
        && at(9) === 'clicks-vs-builds' && at(10) === 'missing-media' && [1, 2, 3, 4].every((n) => at(n) === '');
      r.clicksSaysTheCounts = /^2 \[click\] markers, 0 build clicks: there is no build for a \[click\] to reveal/.test(found.find((f) => f.slide === 9)?.message ?? '');
      r.missingNamesTheFile = /no-such-image\.png/.test(found.find((f) => f.slide === 10)?.message ?? '');
      r.levels = found.find((f) => f.rule === 'missing-media')?.level === 'error' && found.find((f) => f.rule === 'dense')?.level === 'warn';
      // voice marks (SPEC DIALOGUE), read off the notes as they are now: a voice
      // the deck does not list, and a beat that two voices say
      const voiced = Object.assign(document.createElement('aside'), { className: 'notes', innerHTML: '<p>Question?</p><p data-voice="batchy">Answer.</p>' });
      secs[0].append(voiced);
      const marks = deck.check().filter((f) => f.slide === 1);
      voiced.remove();
      r.voiceMarksChecked = marks.map((f) => f.rule).join(',') === 'unknown-voice,beat-voices'
        && /put a \[click\] between them/.test(marks[1]?.message ?? '') && deck.check().every((f) => f.slide !== 1);

      // the behind toast is a POINTER (PRESENTING_EDITING): one line, and
      // a button that opens the panel on the row for it
      const Q = '.decklight-deckcheck';
      const ask = [...document.querySelectorAll('.decklight-toast-ask')].find((x) => /behind/.test(x.textContent));
      r.toastPointsAtThePanel = /Acme Brand: this deck is behind the version this machine serves — 1 problem with a fix/.test(ask?.querySelector('.toast-text')?.textContent ?? '')
        && [...ask?.querySelectorAll('.toast-act') ?? []].map((b) => b.textContent).join(',') === 'Check deck…,Dismiss';
      [...ask?.querySelectorAll('.toast-act') ?? []].find((b) => b.textContent === 'Check deck…')?.click();
      await settle(); await settle();
      const selectedRule = () => document.querySelector(`${Q} .dc-row.narr-sel`)?.dataset.rule;
      r.toastOpensOnTheRow = !!document.querySelector(Q) && selectedRule() === 'ds-behind';
      r.docksRightByDefault = document.querySelector(Q)?.dataset.dock === 'right';
      r.hasTabs = [...document.querySelectorAll(`${Q} .dk-tab`)].map((t) => t.textContent).includes('Inspector');
      r.escCloses = escapeUntilClosed(Q);

      // the palette row, first for its own words
      press('/');
      for (const ch of 'check deck') press(ch);
      r.paletteFindsIt = /Check deck…/.test(document.querySelector('.decklight-palette .pal-row')?.textContent ?? '');
      press('Enter');
      await settle(); await settle();
      const rows = () => [...document.querySelectorAll(`${Q} .dc-row`)];
      const all = deck.check();
      r.panelOpens = !!document.querySelector(Q);
      r.panelRowPerFinding = rows().length === all.length && all.length === 10;
      // the file's half joined: three deck-wide rows first, a slide's with its fix, one only the file sees;
      // the file's reading of a rule the page measured itself is dropped
      r.deckRowsFirst = rows().slice(0, 3).every((x) => x.classList.contains('dc-deck') && x.querySelector('.dc-where')?.textContent === '—' && x.querySelector('.dc-title')?.textContent === 'the deck')
        && rows().slice(0, 3).map((x) => x.dataset.rule).join(',') === 'ds-behind,theme-off-brand,unaccounted-script';
      r.fileDuplicateDropped = rows().filter((x) => x.dataset.rule === 'clicks-vs-builds').length === 1
        && /\[click\] markers, 0 build clicks/.test(rows().find((x) => x.dataset.rule === 'clicks-vs-builds')?.querySelector('.dc-msg')?.textContent ?? '');
      r.fileOnlyKept = rows().some((x) => x.dataset.rule === 'missing-asset' && x.querySelector('.dc-where')?.textContent === '10');
      r.panelHeadCounts = document.querySelector(`${Q} .dc-heading`)?.textContent === '10 issues on 6 slides and the deck · 2 errors · 3 with a fix';
      // every row with a fix says what it will do; one without says so
      const fixOf = (rule) => rows().find((x) => x.dataset.rule === rule)?.querySelector('.dc-fix')?.textContent ?? null;
      r.fixLabelsSayWhat = fixOf('ds-behind') === 'Migrate to acme 3.0.0 · 3 renames' && fixOf('theme-off-brand') === 'Switch to acme-dark, the brand’s first theme'
        && fixOf('off-role') === 'Rename text-main → text-body on slide 2';
      r.noFixSaysSo = rows().find((x) => x.dataset.rule === 'unaccounted-script')?.querySelector('.dc-nofix')?.textContent === 'no quick fix'
        && rows().find((x) => x.dataset.rule === 'dense')?.querySelector('.dc-nofix')?.textContent === 'no quick fix';
      r.batchOffered = rows().find((x) => x.dataset.rule === 'off-role')?.querySelector('.dc-fix-all')?.textContent?.match(/^every off-role \((⌘⇧⏎|Ctrl\+⇧Enter)\)$/) != null;
      const dense7 = rows().find((x) => x.dataset.rule === 'dense' && x.querySelector('.dc-where')?.textContent === '7');
      r.rowSaysSlideAndTitle = dense7?.querySelector('.dc-title')?.textContent === 'Squeezed' && /^crowded: type shrunk/.test(dense7?.querySelector('.dc-msg')?.textContent ?? '');
      r.errorMarked = rows().at(-1)?.classList.contains('dc-error') && rows().at(-1)?.querySelector('.dc-mark')?.textContent === '✗';
      r.footSaysTheKeys = /(⌘⏎|Ctrl\+Enter) applies the row's fix · (⌘⇧⏎|Ctrl\+⇧Enter) every slide · the file's findings included/.test(document.querySelector(`${Q} .dc-foot`)?.textContent ?? '');
      // ⏎ goes to the row's slide and the panel stays
      for (let i = 0; i < rows().indexOf(dense7); i++) press('ArrowDown');
      press('Enter');
      await settle();
      r.enterGoesAndStays = !!document.querySelector(Q) && deck.state.slide === 7;
      // ←/→ still move the deck under the panel
      press('ArrowRight');
      await settle();
      r.arrowsDriveTheDeck = deck.state.slide === 8 && !!document.querySelector(Q);
      // ⌘⏎ on the off-role row: the server's fix, on that slide; ⌘⇧⏎: every slide
      while (selectedRule() !== 'off-role') press('ArrowUp');
      // a bare f or F writes nothing and goes nowhere: it says where the fix went
      const fixedBefore = window.__fixed?.length ?? 0;
      press('f'); press('F', { shiftKey: true });
      await settle();
      r.bareFWritesNothing = (window.__fixed?.length ?? 0) === fixedBefore && saysNow(/applies the row's fix/) && !document.fullscreenElement;
      press('Enter', { metaKey: true, ctrlKey: true });   // ⌘⏎ / Ctrl+Enter: a fix is a deliberate chord
      await settle(); await settle();
      // asked for review (#907); this server lands it at once, as one with the review off would
      r.fPostsTheFix = JSON.stringify(window.__fixed?.at(-1)) === JSON.stringify({ rule: 'off-role', slide: 2, ref: null, all: false, review: true }) && deck.state.slide === 2;
      r.fixIsSaid = [...document.querySelectorAll('.decklight-toast')].some((x) => /fixed off-role — .* undoes · logged in the agent panel/.test(x.textContent));
      press('Enter', { metaKey: true, ctrlKey: true, shiftKey: true });   // ⌘⇧⏎: every slide
      await settle(); await settle();
      r.shiftFFixesAll = window.__fixed?.at(-1)?.all === true && window.__fixed.length === 2;
      // f on the theme row: a deck-wide fix, no slide
      while (selectedRule() !== 'theme-off-brand') press('ArrowUp');
      press('Enter', { metaKey: true, ctrlKey: true });   // ⌘⏎ / Ctrl+Enter: a fix is a deliberate chord
      await settle(); await settle();
      r.deckFixHasNoSlide = JSON.stringify(window.__fixed?.at(-1)) === JSON.stringify({ rule: 'theme-off-brand', slide: null, ref: null, all: false, review: true });
      // a server that HOLDS the fix: nothing lands, the review view opens on
      // it — the deck as it is beside the candidate — and Esc discards it
      window.__candidate = { id: 'c9', rev: 1, what: 'fix: off-role on slide 2', units: [
        { key: 's2', kind: 'changed', slide: 2, was: 2, title: 'Two', notes: { before: 'one way', after: 'the other way' } }] };
      while (selectedRule() !== 'off-role') press('ArrowDown');
      press('Enter', { metaKey: true, ctrlKey: true });   // ⌘⏎ / Ctrl+Enter: a fix is a deliberate chord
      await settle(); await settle();
      const fr = document.querySelector('.decklight-fixreview');
      const panes = [...(fr?.querySelectorAll('.fr-pane iframe') ?? [])].map((f) => f.getAttribute('src') ?? '');
      r.heldOpensTheReview = !!fr && /fix: off-role on slide 2/.test(fr.querySelector('.fr-title')?.textContent ?? '')
        && panes.length === 2 && /candidate\/at\?id=c9&side=before/.test(panes[0]) && /candidate\/at\?id=c9&side=after/.test(panes[1])
        && !!fr.querySelector('.fr-apply-all');
      press('Escape');
      await settle();
      r.escDiscardsIt = !document.querySelector('.decklight-fixreview') && window.__discarded?.id === 'c9'
        && [...document.querySelectorAll('.decklight-toast')].some((x) => /discarded — the deck is unchanged/.test(x.textContent));
      window.__candidate = null;
      // f on ds-behind is Migrate: the server's run, shown in the agent panel, which takes the slot
      while (selectedRule() !== 'ds-behind') press('ArrowUp');
      press('Enter', { metaKey: true, ctrlKey: true });   // ⌘⏎ / Ctrl+Enter: a fix is a deliberate chord
      await settle(); await settle(); await settle();
      r.migrateRuns = window.__migrated?.ref === 'acme@acme-mkt' && !document.querySelector(Q)
        && /migrate to acme 3\.0\.0/.test(document.querySelector('.decklight-agent .agent-log')?.textContent ?? '')
        && /fix: off-role/.test(document.querySelector('.decklight-agent .agent-log')?.textContent ?? '');
      escapeUntilClosed('.decklight-agent');
      // the Inspector's Info tab says it for the slide on screen
      deck.goto(7, 0);
      press('i');
      await settle();
      const dd = document.querySelector('.decklight-inspector dd[data-key="density"]');
      r.inspectorSaysCrowded = dd?.querySelector('.ins-value')?.textContent === 'crowded'
        && dd?.querySelector('.ins-extra')?.textContent === 'type shrunk to 0.85em' && !!dd?.querySelector('.ins-warn');
      escapeUntilClosed('.decklight-inspector');

      // a deck with nothing wrong says so, file included
      for (const x of secs.slice(4)) x.setAttribute('data-dense-ok', '');
      secs[8].querySelector('aside').remove();
      secs[9].remove();
      window.__fileFindings = [];
      deck.sync();
      press('/');
      for (const ch of 'check deck') press(ch);
      press('Enter');
      await settle(); await settle();
      r.cleanSaysSo = document.querySelector(`${Q} .dc-clean`)?.textContent === 'no issues: 10 slides checked, file included'
        && document.querySelector(`${Q} .dc-heading`)?.textContent === 'no issues';
      r.paletteTogglesIt = (press('/'), 'check deck'.split('').forEach((ch) => press(ch)), press('Enter'), await settle(), !document.querySelector(Q));

      // decklight check's diagram hint, asked of the open deck (cli/check.mjs)
      const shapes = '<rect width="9" height="9"/><rect x="20" width="9" height="9"/><path d="M0 0h9"/><text y="30">API</text>';
      // into the stage, where init moved the slides: sync() reads them from there
      secs[0].parentElement.insertAdjacentHTML('beforeend', `
          <section><h2>Still</h2><svg viewBox="0 0 60 40" width="60">${shapes}</svg></section>
          <section><h2>Built</h2><svg viewBox="0 0 60 40" width="60" data-build><g>${shapes}</g><g><rect width="5" height="5"/></g></svg></section>
          <section><h2>Meant</h2><svg viewBox="0 0 60 40" width="60" data-static-ok>${shapes}</svg></section>`);
      deck.sync();
      await settle();
      const hints = (rule) => deck.check().filter((f) => f.rule === rule);
      r.stillDiagramHinted = hints('static-diagram').map((f) => f.slide).join(',') === '11'
        && hints('static-diagram')[0].level === 'hint';

      // a word Decklight does not know (shared/vocabulary.mjs), read off the
      // live page: every slide above, the engine's own attributes all over
      // them by now, says nothing; a slip on a new one is named, with what
      // was meant, and an attribute of the author's own is left alone
      const words = () => deck.check().filter((f) => /^(unknown-attribute|unknown-value|config-)/.test(f.rule));
      r.engineOwnAttributesSayNothing = words().length === 0;
      secs[0].parentElement.insertAdjacentHTML('beforeend', `
          <section data-layuot="split"><h2>Typos</h2><ul data-build="fade-upp"><li>a</li><li>b</li></ul><p data-buld>x</p><p data-myapp="1">mine</p></section>`);
      document.head.insertAdjacentHTML('beforeend', '<script type="application/json" data-decklight-config>{ "trasition": "fade" }<\/script>');
      deck.sync();
      await settle();
      const said = words();
      const on14 = (rule, re) => said.some((f) => f.slide === 14 && f.rule === rule && re.test(f.message));
      r.attributeSlipNamed = on14('unknown-attribute', /^data-buld .*did you mean data-build\?/) && on14('unknown-attribute', /^data-layuot .*did you mean data-layout\?/);
      r.effectSlipNamed = on14('unknown-value', /^data-build="fade-upp" is not a build effect: did you mean fade-up\?/);
      r.authorsOwnLeftAlone = !said.some((f) => /data-myapp/.test(f.message));
      r.configKeySlipNamed = said.some((f) => f.slide === null && f.rule === 'config-key' && f.title === 'the deck' && /"trasition" .*did you mean "transition"\?/.test(f.message));
      r.wordsAreWarnings = said.length === 4 && said.every((f) => f.level === 'warn');

      r.PASS = Object.values(r).every((v) => v === true);
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
