// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · palettecategories, paletteplain
// test/engine.html loads this file for these modes only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'palettecategories' || mode === 'paletteplain') {
      // The palette's shape (palette.js): every command at the root, each
      // named by its category the way VS Code's palette reads (`Share:
      // Export to PDF…`), listed by category with nothing typed. No group
      // to drill into, no "(dev)", and a write-mode row says so with a tag.
      await settle();   // the ping, when there is one
      const Q = '.decklight-palette', ROW = '.pal-row';
      const titles = () => [...document.querySelectorAll(`${Q} ${ROW}`)].map((n) => n.textContent);
      const cats = () => [...document.querySelectorAll(`${Q} ${ROW}`)].map((n) => n.querySelector('.pal-cat')?.textContent ?? '');
      press('/');
      const top = titles();
      r.noDevSuffix = !top.some((t) => /\(dev\)/.test(t));
      r.noGroupRows = !document.querySelector(`${Q} .pal-head, ${Q} .pal-back`) && !top.some((t) => /▸$/.test(t));
      // every command carries its category, and the empty list runs category by category
      const seen = cats();
      r.everyRowHasACategory = seen.length > 20 && seen.every((c) => /^[A-Z][A-Za-z ]+: $/.test(c));
      const order = [...new Set(seen)];
      r.categoriesAreContiguous = order.length === seen.filter((c, i) => c !== seen[i - 1]).length;
      r.goToComesFirst = seen[0] === 'Go to: ';
      r.printAtTheRoot = top.some((t) => /^Share: Print handout/.test(t));
      if (mode === 'paletteplain') {
        // without an edit server, nothing that needs one is offered, and
        // nothing at all is tagged write
        r.noWriteRowsWithoutAServer = !top.some((t) => /^Share: Export|^Slide: (Duplicate|Delete)|^Git: |^Edit: Undo|^Slide: Cycle slide layout/.test(t))
          && !document.querySelector(`${Q} .pal-tag`);
        press('Escape');
        r.PASS = r.noDevSuffix && r.noGroupRows && r.everyRowHasACategory && r.categoriesAreContiguous
          && r.goToComesFirst && r.printAtTheRoot && r.noWriteRowsWithoutAServer;
        sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
        return;
      }
      // write mode: the hand-over rows are at the root, tagged
      r.exportAtTheRoot = ['Export to PowerPoint…', 'Export to PDF…', 'Export a PDF handout…', 'Export a video…', 'Bundle into one file…', 'Publish this deck…']
        .every((l) => top.some((t) => t.startsWith(`Share: ${l}`)));
      r.writeRowsTagged = [...document.querySelectorAll(`${Q} ${ROW}`)]
        .filter((n) => /^Share: Export|^Slide: Delete|^Git: History/.test(n.textContent))
        .every((n) => n.querySelector('.pal-tag')?.textContent === 'write');
      r.presenterRowsUntagged = [...document.querySelectorAll(`${Q} ${ROW}`)]
        .filter((n) => /^Look: Theme…|^Go to: Find slide…/.test(n.textContent))
        .every((n) => !n.querySelector('.pal-tag'));
      // typing the category narrows to it; the colon is optional
      for (const ch of 'share') press(ch);
      r.categoryNarrows = titles().length > 5 && titles().every((t) => /^Share: /.test(t) || /share/i.test(t));
      for (const ch of 'share') press('Backspace');
      // every word typed has to match, in any order
      for (const ch of 'pdf handout') press(ch);
      const found = titles();
      r.wordsInAnyOrder = found.some((t) => /^Share: Export a PDF handout…/.test(t)) && found.some((t) => /^Share: Print handout/.test(t))
        && !found.some((t) => /^Share: Export to PDF…/.test(t));
      for (const ch of 'pdf handout') press('Backspace');
      // the best match leads: a name that starts with what was typed
      for (const ch of 'theme') press(ch);
      r.bestMatchFirst = /^Look: Theme…/.test(titles()[0] ?? '');
      press('Escape');
      press('Escape');
      r.PASS = r.noDevSuffix && r.noGroupRows && r.everyRowHasACategory && r.categoriesAreContiguous && r.goToComesFirst
        && r.printAtTheRoot && r.exportAtTheRoot && r.writeRowsTagged && r.presenterRowsUntagged
        && r.categoryNarrows && r.wordsInAnyOrder && r.bestMatchFirst;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
