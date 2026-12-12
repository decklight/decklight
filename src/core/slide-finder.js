// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The slide finder (G, or the slide number): find a slide, a run's group or a
// module by the words on it, with a live preview. finder.js is the index and
// the ranking, tested on their own; this is the panel over them.
//
// Same panel anatomy and lazy-preview mechanism as the theme picker: the
// embedded deck boots once, then selections postMessage a goto into it.
// Matching is word-AND over the slide's text; title hits rank above
// body-only hits, and each match is listed by its title.

import { activeOption, mountOverlay, closeOnBackdrop, selectInList, typeaheadKeydown, queryInput } from './overlay.js';
import { buildIndex, rankMatches } from './finder.js';
import { createPreview } from './preview.js';

/**
 * @param {object} o
 * @param {HTMLElement} o.root
 * @param {*} o.overlays the overlay registry (overlay.js)
 * @param {() => *} o.deck the instance, which init() has not built yet when this is made
 * @param {*} o.themes themes.js, for the preview's theme
 * @param {*} o.moduleNav playlist.js: the playlist, its in-file chapter markers
 * @param {(i: number) => void} o.navigateToModule load another module of the playlist
 */
export function createSlideFinder({ root, overlays, deck, themes, moduleNav, navigateToModule }) {
  const playlist = moduleNav.playlist;
  const playlistIndex = moduleNav.index;
  const hasMarkersDOM = moduleNav.hasMarkers;

  let finderEl = null, finderSel = 0, finderQuery = '', finderMatches = [], finderDebounce;
  // `entry` is a finder row: a slide of THIS deck, or a module — another file,
  // which the iframe has to actually load rather than postMessage a goto into.
  // Faithful preview: the src carries the active theme (generated/custom
  // travel as tokens).
  const finderPreview = createPreview({
    docOf: (entry) => entry.href ?? location.pathname,
    srcFor: (entry) => (entry.href ?? location.pathname) + themes.previewQuery() + '#/' + (entry.slide ?? 1) + '/0',
    messageFor: (entry) => ({ __decklightPreview: { goto: [entry.slide ?? 1, 0] } }),
  });
  function finderIndex() {
    const rows = buildIndex({
      sections: deck()._sections,
      modules: playlist?.modules ?? [],
      skipModule: playlistIndex,
    });
    // a slide in a run is found by its group's name too (#1188): "fresh context" finds its slides
    const steps = deck()._steps;
    if (steps?.runs.length) {
      for (const r of rows) {
        const w = r.href ? null : steps.at[r.slide - 1];
        if (w) r.haystack += ' ' + steps.runs[w.run].groups[w.group].toLowerCase();
      }
    }
    // A multi-module deck's chapters get rows of their own, ahead of the slide list.
    // `buildIndex` used to hold that in-file chapters "need nothing special —
    // they are already indexed as ordinary slides", which is true of FINDING
    // one and false of seeing that the deck has any: in a 100-slide merge the
    // chapter headings are five rows scattered through ninety-five others,
    // indistinguishable unless you already know their titles (#479).
    //
    // Only for the in-file shape. The two never coexist — `playlist.js` gives
    // markers precedence — so this is an `else`, not a second list.
    if (!hasMarkersDOM || playlist) return rows;
    const chapters = moduleNav.markers().map((m) => ({
      slide: m.slide,
      title: m.title,
      chapter: true,
      haystack: (m.title || '').toLowerCase(),
    }));
    return [...chapters, ...rows];
  }
  // ── the outline (#489) ────────────────────────────────────────────────────
  // With chapters and nothing typed, the finder is the deck's OUTLINE: each
  // chapter folds its own slides underneath it. #479 made chapters visible as
  // rows ahead of the slides; in a 150-slide merge that was ten useful rows
  // bolted onto a dump of everything. Typing drops the fold and shows the flat
  // ranked list, because a query's answer is sorted by relevance and a tree
  // would hide half of it — folding is a BROWSING aid, not a search one.
  let finderOpen = new Set();        // chapter slide numbers currently unfolded
  // a deck with runs of slides (DECK_ANATOMY, #1188) is an outline too: its slides under their groups
  const hasRuns = () => !!deck()._steps?.runs.length;
  const finderOutlined = () => (hasMarkersDOM || hasRuns()) && !playlist && !finderQuery;
  /**
   * `rows` (slides, in deck order) with a row for each group of a run ahead of
   * its slides: `{ group: true, title, step, of, count }`, standing where its
   * first slide does (⏎ goes there), the slides under it marked `inGroup`.
   * A group is the slides in a row that share it; each row keeps its place in
   * the fold (`child`, `parent`) so ← climbs out of a group as out of a slide.
   */
  function withGroups(rows) {
    const steps = deck()._steps;
    if (!steps?.runs.length) return rows;
    const keyOf = (r) => { const w = steps.at[r.slide - 1]; return w ? `${w.run}:${w.group}` : null; };
    const out = [];
    rows.forEach((r, i) => {
      const key = keyOf(r);
      if (!key) { out.push(r); return; }
      if (i === 0 || keyOf(rows[i - 1]) !== key) {
        let count = 1;
        while (i + count < rows.length && keyOf(rows[i + count]) === key) count++;
        const w = steps.at[r.slide - 1];
        const run = steps.runs[w.run];
        out.push({ slide: r.slide, title: run.groups[w.group], group: true, step: w.group + 1, of: run.groups.length, count,
          ...(r.child ? { child: true, parent: r.parent } : {}) });
      }
      out.push({ ...r, inGroup: true });
    });
    return out;
  }
  /** The chapter a slide belongs to — the last marker at or before it — or null. */
  const chapterOf = (slide) => {
    let at = null;
    for (const m of moduleNav.markers()) if (m.slide <= slide) at = m.slide;
    return at;
  };
  function finderOutline() {
    const slides = finderEl.__index.filter((m) => !m.chapter && !m.href);
    const marks = moduleNav.markers();
    const out = [];
    // slides before the first chapter belong to none, and stay top-level
    out.push(...withGroups(slides.filter((sl) => !marks.length || sl.slide < marks[0].slide)));
    marks.forEach((mk, i) => {
      const end = marks[i + 1]?.slide ?? Infinity;
      const kids = slides.filter((sl) => sl.slide >= mk.slide && sl.slide < end);
      const open = finderOpen.has(mk.slide);
      out.push({ slide: mk.slide, title: mk.title, chapter: true, count: kids.length, open });
      if (open) out.push(...withGroups(kids.map((k) => ({ ...k, child: true, parent: mk.slide }))));
    });
    return out;
  }
  /** Re-render the outline keeping the cursor on `pick`, a row predicate. */
  function refold(pick) {
    renderFinderList();
    const i = finderMatches.findIndex(pick);
    if (i >= 0) selectFinderRow(i, false);
  }
  /** ← and → over the outline: unfold, step in, fold, climb out. */
  function finderFold(right) {
    const m = finderMatches[finderSel];
    if (!m) return true;
    if (right) {
      if (m.chapter && !m.open) {
        finderOpen.add(m.slide);
        refold((r) => r.chapter && r.slide === m.slide);
      } else if (m.chapter && finderMatches[finderSel + 1]?.child) {
        selectFinderRow(finderSel + 1, false);
      }
      return true;
    }
    const at = m.chapter ? m.slide : m.parent;
    if (at == null) return true;     // a slide before the first chapter: no parent
    finderOpen.delete(at);
    refold((r) => r.chapter && r.slide === at);
    return true;
  }
  function renderFinderList() {
    const listBox = finderEl.querySelector('.tp-list');
    finderMatches = finderOutlined() ? finderOutline() : rankMatches(finderEl.__index, finderQuery);
    listBox.textContent = '';
    finderMatches.forEach((m, i) => {
      const row = document.createElement('div');
      row.setAttribute('role', 'option');
      row.className = 'tp-row' + (m.slide === deck().state.slide && !m.chapter && !m.group ? ' tp-current' : '')
        + (m.href || m.chapter ? ' tp-module' : '') + (m.child ? ' tp-child' : '')
        + (m.group ? ' tp-group' : '') + (m.inGroup ? ' tp-in-group' : '');
      // Both shapes read the same, because they mean the same thing to the
      // person looking for one (`playlist.js`: two shapes, one vocabulary).
      // What differs is what happens on ⏎ — a page load or a goto — and the
      // caption is where that is said.
      if (m.chapter && m.count != null) {
        // In the outline the glyph is a real control: clicking it folds, and
        // clicking the rest of the row still goes there, as every row does.
        const fold = document.createElement('span');
        fold.className = 'tp-fold';
        fold.textContent = m.open ? '▾' : '▸';
        fold.title = m.open ? 'fold (←)' : 'unfold (→)';
        fold.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (m.open) finderOpen.delete(m.slide); else finderOpen.add(m.slide);
          refold((r) => r.chapter && r.slide === m.slide);
        });
        row.append(fold, ` ${m.title} — module`);
        const count = document.createElement('span');
        count.className = 'tp-count';
        count.textContent = ` · ${m.count} slide${m.count === 1 ? '' : 's'}`;
        row.append(count);
      } else if (m.group) {
        // a run's group (#1188): its name, its place in the run, and how many slides it holds
        row.append(m.title);
        const count = document.createElement('span');
        count.className = 'tp-count';
        count.textContent = ` · step ${m.step} of ${m.of} · ${m.count} slide${m.count === 1 ? '' : 's'}`;
        row.append(count);
      } else {
        row.textContent = m.href || m.chapter ? `▸ ${m.title} — module` : `${m.slide} · ${m.title}`;
      }
      row.addEventListener('mouseenter', () => selectFinderRow(i, false));
      row.addEventListener('click', () => { selectFinderRow(i, true); commitFinder(); });
      listBox.appendChild(row);
    });
    if (!finderMatches.length) {
      const none = document.createElement('div');
      none.className = 'tp-none';
      none.textContent = 'no matches';
      listBox.appendChild(none);
    }
    const bar = finderEl.querySelector('.tp-filter');
    if (bar.value !== finderQuery) bar.value = finderQuery;
    bar.classList.toggle('tp-active', !!finderQuery);
  }
  const finderPreviewSwap = (frame, entry) => finderPreview.show(frame, entry);
  function selectFinderRow(i, immediate) {
    const input = finderEl.querySelector('.tp-filter');
    if (!finderMatches.length) { activeOption(input, null); return; }
    const rows = finderEl.querySelectorAll('.tp-row');
    finderSel = selectInList(rows, i, 'tp-selected');
    activeOption(input, rows[finderSel]);
    const m = finderMatches[finderSel];
    finderEl.querySelector('.tp-caption').textContent = m.href
      ? `module — ${m.title} (${m.href})`
      : m.chapter ? `module — ${m.title} (slide ${m.slide} of this deck)`
        : m.group ? `step ${m.step} of ${m.of} — ${m.title} (from slide ${m.slide})`
          : `slide ${m.slide} — ${m.title}`;
    clearTimeout(finderDebounce);
    const frame = finderEl.querySelector('iframe');
    if (immediate) finderPreviewSwap(frame, m);
    else finderDebounce = setTimeout(() => finderPreviewSwap(frame, m), 60);
  }
  function setFinderQuery(q) {
    const had = finderMatches[finderSel];
    const prevQuery = finderQuery;
    finderQuery = q;
    if (finderOutlined() && had && !had.href) {
      // back to the outline: unfold the chapter of whatever the query had found,
      // and land on it, rather than dropping you at the top of a folded tree
      const ch = had.chapter ? had.slide : chapterOf(had.slide);
      if (ch != null) finderOpen.add(ch);
      renderFinderList();
      const i = finderMatches.findIndex((r) => r.slide === had.slide && !!r.chapter === !!had.chapter && !!r.group === !!had.group);
      selectFinderRow(Math.max(0, i), false);
      return;
    }
    const widening = q.length < prevQuery.length && prevQuery.startsWith(q);
    renderFinderList();
    if (!finderMatches.length) {
      finderEl.querySelector('.tp-caption').textContent = 'no match';
      return;
    }
    // Backspacing WIDENS the query, and every row you could see is still there:
    // keep the one you had rather than snapping to the top on each keystroke —
    // otherwise, by the time the query is empty, "where you were" is whatever
    // `t` happened to rank first. Typing narrows, so it picks the best hit.
    const kept = widening && had
      ? finderMatches.findIndex((r) => r.slide === had.slide && !!r.chapter === !!had.chapter && r.href === had.href)
      : -1;
    selectFinderRow(Math.max(0, kept), false);
  }
  function commitFinder() {
    const m = finderMatches[finderSel];
    closeSlideFinder();
    if (!m) return;
    if (m.href) return navigateToModule(m.module); // another file — a page load
    deck().goto(m.slide, 0);
  }
  function openSlideFinder() {
    if (finderEl) return closeSlideFinder();
    if (!deck().state.totalSlides) return;
    overlays.opening();
    finderQuery = '';
    finderEl = document.createElement('div');
    finderEl.className = 'decklight-theme-picker decklight-finder';
    finderEl.innerHTML =
      '<div class="tp-panel">' +
        '<div class="tp-side">' +
        '<div class="tp-list" role="listbox" aria-label="Slides"></div></div>' +
        '<div class="tp-preview"><iframe title="Slide preview" tabindex="-1" inert></iframe>' +
        '<div class="tp-caption"></div></div></div>';
    // the query is a real text box (overlay.js queryInput): a phone's
    // keyboard, a paste and an accented letter all reach it
    const box = queryInput({
      placeholder: playlist || hasMarkersDOM ? 'type to find a slide or module…' : 'type to find a slide…',
      label: 'Find a slide',
      onQuery: (q) => setFinderQuery(q),
      onMove: (d) => selectFinderRow(finderSel + d, false),
      onCommit: commitFinder,
      onClose: closeSlideFinder,
      onArrow: (e) => (finderOutlined() ? finderFold(e.key === 'ArrowRight') : false),
    });
    box.classList.add('tp-filter');
    finderEl.querySelector('.tp-side').prepend(box);
    const frame = finderEl.querySelector('iframe');
    // A deck in the preview can focus its own document while loading.
    frame.addEventListener('load', () => {
      if (box.isConnected && document.activeElement === frame) box.focus({ preventScroll: true });
    });
    finderEl.__index = finderIndex();
    // the outline opens folded, except where you are standing
    finderOpen = new Set();
    const here = hasMarkersDOM && !playlist ? chapterOf(deck().state.slide) : null;
    if (here != null) finderOpen.add(here);
    renderFinderList();
    closeOnBackdrop(finderEl, closeSlideFinder);
    mountOverlay(root, finderEl, { modal: false });
    selectFinderRow(Math.max(0, finderMatches.findIndex((m) => !m.chapter && !m.group && m.slide === deck().state.slide)), true);
    finderEl.querySelector('.tp-filter')?.focus({ preventScroll: true });
  }
  function closeSlideFinder() {
    clearTimeout(finderDebounce);
    finderEl?.remove();
    finderEl = null;
  }

  return {
    open: openSlideFinder,
    close: closeSlideFinder,
    isOpen: () => !!finderEl,
    /** Type `q` into it, as the palette does with what it was searching for. */
    setQuery: setFinderQuery,
    /** Its keyboard, for the overlay registry: the outline's folds, else the typeahead. */
    keydown: (e) => ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && finderOutlined()
      ? finderFold(e.key === 'ArrowRight')
      : typeaheadKeydown(e, {
        query: finderQuery,
        onMove: (d) => selectFinderRow(finderSel + d, false),
        onCommit: commitFinder,
        onType: (ch) => setFinderQuery(finderQuery + ch),
        onBackspace: () => setFinderQuery(finderQuery.slice(0, -1)),
        onClear: () => setFinderQuery(''),
        onClose: closeSlideFinder,
      })),
  };
}
