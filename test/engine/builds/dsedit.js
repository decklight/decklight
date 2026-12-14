// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · builds · dsedit
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before init, once storage is primed
  setup() {
    // Referenced layouts (SPEC DESIGN_SYSTEMS): the page carries a design
    // system as a server would inject it — the fixture package's stylesheet,
    // its meta and its layouts inline — and one slide per case.
    if (HARNESS_MODE === 'dstemplates' || HARNESS_MODE === 'dsedit') {
      document.head.insertAdjacentHTML('beforeend', `
        <link rel="stylesheet" href="fixtures/design-systems/ok/design-system.css" data-design-system="acme">
        <script type="application/json" data-design-system-meta="acme">{"name":"acme","version":"1.2.0","title":"Acme Brand","palette":[],"templates":[{"id":"section-divider","title":"Section divider","slots":[{"name":"kicker","hint":"p","required":false,"default":false},{"name":"title","hint":"h1,h2","required":true,"default":false},{"name":"subtitle","hint":"p","required":false,"default":false},{"name":"body","hint":"","required":false,"default":true}]},{"id":"statement","title":"Statement","slots":[{"name":"title","hint":"","required":true,"default":false},{"name":"body","hint":"","required":false,"default":true}]},{"id":"quote","title":"quote","slots":[{"name":"quote","hint":"","required":false,"default":false}]}]}<\/script>
        <template data-design-system-templates="acme">
          <template data-template="section-divider" data-title="Section divider">
            <div class="acme-divider" data-ds-bleed>
              <div data-slot="kicker" data-slot-hint="p">Module 01</div>
              <div data-slot="title" data-slot-hint="h1,h2" data-slot-required></div>
              <div data-slot="subtitle" data-slot-hint="p"></div>
              <div data-slot="body" data-slot-default></div>
            </div>
          </template>
          <template data-template="statement" data-title="Statement">
            <div class="acme-statement"><div data-slot="title" data-slot-required></div><div data-slot="body" data-slot-default></div></div>
          </template>
          <template data-template="quote"><figure class="acme-quote"><blockquote data-slot="quote"></blockquote></figure></template>
          <template data-template="booby"><div class="acme-booby"><img src="https://evil.invalid/x.png" onerror="window.__ran = true" alt=""><div data-slot="title"></div></div></template>
        </template>`);
      document.querySelector('.decklight').insertAdjacentHTML('beforeend', `
        <section class="ds-filled" data-template="acme/section-divider">
          <p data-slot="kicker">Module 07</p>
          <h2 data-slot="title">Flink on Confluent Cloud</h2>
          <p data-slot="subtitle">Managed runtime doesn't manage correctness.</p>
          <aside class="notes">The divider, every slot filled.</aside>
        </section>
        <section class="ds-defaults" data-template="acme/section-divider"><h2 data-slot="title">Only a title</h2></section>
        <section class="ds-unslotted" data-template="acme/quote"><blockquote data-slot="quote">Said once.</blockquote><p class="loose">Nobody put me in a slot.</p></section>
        <section class="ds-builds" data-template="acme/statement"><h2 data-slot="title">Steps</h2><ul data-slot="body" data-build><li>one</li><li>two</li></ul></section>
        <section class="ds-nolayout" data-template="acme/nope"><h2>Plain, still here</h2></section>
        <section class="ds-nosystem" data-template="other/x"><h2>Also plain</h2></section>
        <section class="ds-booby" data-template="acme/booby"><h2 data-slot="title">Booby-trapped layout</h2></section>
        <section class="ds-diagram" data-template="acme/statement"><h2 data-slot="title">Diagram</h2><svg viewBox="0 0 400 200" width="400"><rect class="dd-box" x="10" y="10" width="120" height="60"/><circle cx="200" cy="40" r="20"/><path d="M130 40h50"/><text class="dd-label" x="70" y="45">Label</text></svg></section>`);
    }
  },
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'dsedit') {
      // A right-click inside an expanded slide addresses what the AUTHOR
      // wrote, by its index in the FILE — never the layout's decoration
      await settle();
      const M = '.decklight-ctxmenu', ROW = '.cm-row';
      const rows = () => [...document.querySelectorAll(`${M} ${ROW}`)].map((x) => x.firstChild?.textContent);
      const filled = document.querySelector('section.ds-filled');
      const n = deck._sections.indexOf(filled) + 1;
      deck.goto(n, 0);
      await settle();
      press('e');
      const title = filled.querySelector('h2[data-slot="title"]');
      title.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
      await settle();
      r.titleIsAnElement = rows().includes('Remove');
      [...document.querySelectorAll(`${M} ${ROW}`)].find((x) => x.firstChild?.textContent === 'Remove')?.click();
      await settle();
      const rm = CALLS.post.filter((c) => c.u.includes('/deck/edit/element/remove')).pop()?.body;
      // in the file: kicker 0, title 1, subtitle 2 — whatever order the layout put them in
      r.fileIndex = rm?.slide === n && rm?.index === 1;
      if (document.querySelector(M)) press('Escape');
      const decoration = filled.querySelector('.acme-divider');
      decoration.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 }));
      await settle();
      r.decorationIsNothing = !!document.querySelector(M) && !rows().includes('Remove');
      if (document.querySelector(M)) press('Escape');
      // a diagram in a template's slot is the author's (#831): a click picks the
      // shape, a double-click edits the label, check lints it — the slot
      // container above the svg is no reason to treat it as decoration
      const dslide = document.querySelector('section.ds-diagram');
      const dn = deck._sections.indexOf(dslide) + 1;
      deck.goto(dn, 0);
      await settle();
      const dbox = dslide.querySelector('.dd-box'), dlabel = dslide.querySelector('.dd-label'), dsvg = dbox.closest('svg');
      r.diagramInASlot = !!dsvg.closest('[data-ds-injected][data-slot="body"]');
      const fireOn = (el, type) => el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      fireOn(dbox, 'click');
      await settle();
      r.slottedClickPicksTheShape = RT.selection?.()?.node === dbox;
      fireOn(dsvg, 'click');
      r.slottedCanvasPicksTheSvg = RT.selection?.()?.node === dsvg;
      if (RT.selection?.()) press('Escape');
      fireOn(dlabel, 'dblclick');
      await settle();
      const lbox = document.querySelector('.dl-label-edit');
      r.slottedLabelOpensTheEditor = !!lbox && lbox.value === 'Label';
      if (lbox) {
        lbox.value = 'Edited'; lbox.dispatchEvent(new Event('input', { bubbles: true }));
        lbox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await settle(); await settle();
      }
      const lw = CALLS.post.filter((c) => c.u.includes('/deck/edit/element/text')).pop()?.body;
      r.slottedLabelSavesThatText = lw?.slide === dn && lw?.index === 1 && JSON.stringify(lw?.path) === '[3]'
        && lw?.tag === 'text' && lw?.was === 'Label' && lw?.text === 'Edited';
      r.slottedDiagramChecked = deck.check().some((f) => f.rule === 'static-diagram' && f.slide === dn);
      deck.goto(n, 0);
      await settle();
      press('e');
      await settle();
      // the palette's "Use slide template…": the deck's layouts, a live preview, one write
      const Q = '.decklight-palette', PROW = '.pal-row';
      press('/');
      for (const ch of 'slide template') press(ch);
      await settle();
      const found = [...document.querySelectorAll(`${Q} ${PROW}`)].find((x) => /Use slide template…/.test(x.textContent));
      r.paletteRow = !!found;
      const prow = [...document.querySelectorAll(`${Q} ${PROW}`)];
      for (let i = 0; found && i < prow.indexOf(found); i++) press('ArrowDown');
      press('Enter');
      await settle();
      const picker = document.querySelector('.decklight-ds-templates');
      const labels = [...(picker?.querySelectorAll('.dsl-row') ?? [])].map((x) => x.textContent);
      r.offersRemove = /Take slide \d+ out of acme\/section-divider/.test(labels[0] ?? '');
      r.listsLayouts = labels.some((t) => /^acme\/statement/.test(t)) && labels.some((t) => /^acme\/quote/.test(t));
      press('ArrowDown'); press('ArrowDown');     // past "take out", past section-divider → statement
      await settle();
      const pv = picker?.querySelector('.dsl-preview .dsl-preview-slide');
      r.livePreview = pv?.getAttribute('data-ds-expanded') === 'statement@1.2.0' && !!pv.querySelector('.acme-statement');
      press('Enter');                              // → its actions
      await settle();
      r.actions = /Switch slide \d+ to it/.test(picker?.textContent ?? '') && /Insert a new slide in it after slide/.test(picker?.textContent ?? '');
      press('Enter');                              // switch
      await settle(); await settle();
      const sent = CALLS.post.filter((c) => c.u.includes('/deck/edit/slide/template')).pop()?.body;
      r.posted = sent?.slide === n && sent?.template === 'acme/statement' && !sent?.insert;
      r.said = [...document.querySelectorAll('.decklight-toast')].some((x) => /now acme\/statement — content stays by slot name — (⌘Z|Ctrl\+Z) takes it back/.test(x.textContent));
      r.PASS = r.titleIsAnElement && r.fileIndex && r.decorationIsNothing && r.diagramInASlot && r.slottedClickPicksTheShape
        && r.slottedCanvasPicksTheSvg && r.slottedLabelOpensTheEditor && r.slottedLabelSavesThatText && r.slottedDiagramChecked && r.paletteRow && r.offersRemove && r.listsLayouts
        && r.livePreview && r.actions && r.posted && r.said;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
