// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The versions overlay (H): the deck's commits, each previewed in a frame,
// stepped through, and restored from.
//
// A section of editmode.js until it was cut along its banners.

import { createPreview } from './preview.js';
import { deckFetch, sessionUrl } from './session.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { readPref, writePref } from './prefs.js';
import { closeOnBackdrop, mountOverlay, selectInList } from './overlay.js';
import { shortAge } from './devmode.js';
import { REDO_CHORD, UNDO_CHORD } from './undo-chord.js';
import { TOAST } from './durations.js';

/**
 * The history overlay, its preview, and restoring a version.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createHistoryOverlay(ctx) {
  const { agentDock, cannot, captionsOn, notesDock, openCommit, overlays, previewQuery, root, toast, toggleAgentAsk, toggleCaptions, toggleEditor, writeFetch } = ctx;
  // ----- the versions overlay (H) — SPEC PRESENTING -------------------------
  // The git-level sibling of the undo chord: ⌘Z takes back an edit, H takes
  // back a session. Rows are the deck's commits (from `decklight restore`'s own
  // helper, over the edit server); the preview is that commit's deck rendered
  // for real, because a hash and a subject are not enough to recognise the
  // version you actually want.
  //
  // ONE OVERLAY, TWO DOORS. `H` opens it as a readout — it adds the ↑ marks and
  // the branch's standing against its remote — and `R` opens it as the thing
  // that takes you back. They share their data, their markup, their preview,
  // their debounce and their keyboard, and the only differences are a title, a
  // footer and some marks. Two copies of ninety lines is how they end up
  // disagreeing about what a commit subject looks like six months from now.
  let restoreEl = null, restoreRows = [], restoreSel = 0, restoreDebounce = null;
  // THE STEPS, ABOVE THE VERSIONS (SPEC HISTORY_STEPS). What the undo chord
  // walks blind is listed here, newest first, over the commits: each edit made
  // since the server started, by name and slide, previewed as it left the deck
  // and gone to with the same ⏎ ⏎ a restore takes. A step row is a row like
  // any other, its `hash` a name no commit can have (`step:12`, `step:base`),
  // so the preview, the changes view and the keyboard are the ones a version
  // has. `hereAt` is the row the deck stands on: the newest step not undone,
  // or the row for the deck before them all.
  let hereAt = -1;
  const isStep = (entry) => !!entry?.step;
  const stepOf = (doc) => (String(doc).startsWith('step:') ? String(doc).slice(5) : null);
  /** Where a version or a step is read from: the two routes answer alike. */
  const docUrl = (doc, forChanges) => {
    const id = stepOf(doc);
    const r = id !== null ? (forChanges ? EDIT_ROUTES.getStepChanges : EDIT_ROUTES.getStepAt)
      : (forChanges ? EDIT_ROUTES.getHistoryChanges : EDIT_ROUTES.getHistoryAt);
    return `${ctx.editBase}${r.path}?${id !== null ? 'id' : 'ref'}=${encodeURIComponent(id ?? doc)}`;
  };
  /** A step's age, as short as a commit's: `40s`, `12m`, `3h`. */
  function stepAge(at) {
    const s = Math.max(0, Math.round((Date.now() - at) / 1000));
    return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
  }
  // Is the deck, as it is, different from the last commit? The server's
  // answer with the steps; null when there is no git to ask.
  let stepsDirty = null;
  /**
   * The server's steps as rows, the row for the deck before them last. A step
   * the last commit holds is `committed` once it stands: an undone one is
   * above where the deck is, whatever commit has it.
   *
   * The last row is the deck before the steps. A commit holds it, or it is
   * work no commit has: the session began on uncommitted changes, or the
   * oldest steps were dropped. A server that started on such work has no
   * steps at all, and that row alone says the work is there.
   */
  function stepRows(j) {
    const steps = Array.isArray(j?.steps) ? j.steps : [];
    stepsDirty = typeof j?.dirty === 'boolean' ? j.dirty : null;
    const loose = stepsDirty !== null && j.baseCommitted === false;
    if (!steps.length && !(loose && stepsDirty)) return [];
    const rows = steps.map((st) => ({
      step: st.id, hash: `step:${st.id}`, undone: !!st.undone, committed: !!st.committed && !st.undone, at: st.at,
      slides: st.slides,
      subject: `${st.what || 'edit'}${Number.isInteger(st.slide) ? ` · slide ${st.slide}` : ''}`,
    }));
    rows.push({
      step: 'base', hash: 'step:base', undone: false, committed: !loose && j.baseCommitted === true, at: null, slides: j.baseSlides,
      subject: !loose ? 'before these steps' : steps.length ? 'earlier changes, not committed' : 'changes not committed',
    });
    return rows;
  }
  /** How many steps a row is from where the deck stands: redos above it, undos below. */
  const stepsAway = (i) => Math.abs(i - hereAt);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  // The preview's own position, and the handshake that lets us move it without
  // reloading it. A bundled deck is most of a megabyte; stepping a slide by
  // setting `src` to a new hash would re-parse all of it, and the arrows would
  // feel broken. `?embedded` decks accept a `goto` from their parent (the same
  // one the slide finder uses), so once the frame is up we only ever message it.
  let previewSlide = 1;
  // The build on that slide, and how many it has. Only the frame knows the
  // count — it reports it after every move (engine.js `runtime.reportToParent`) — so
  // it is null from the moment the preview leaves a slide until it hears.
  let previewStep = 0, previewSteps = null;
  let previewDoc = null; // the commit the preview frame is showing, by hash
  let previewEntry = null; // the ROW the preview belongs to (a removed slide shows its parent)
  const preview = createPreview({
    docOf: (t) => t.doc,
    // in the theme on screen: an old version opens on ITS configured theme,
    // and the history is for seeing what changed, not the theme it had then
    // the slide rides the URL (`#/N`, the deck's deep link): a new document
    // used to open on slide 1 and only then hear where to go, which never
    // mattered while every version opened on slide 1 — but a slide the
    // version REMOVED is shown from the one before it, at its old number
    srcFor: (t) => sessionUrl(`${docUrl(t.doc, false)}&${previewQuery().replace(/^\?/, '')}`
      + `${captionsOn() ? '&captions' : ''}`) + `#/${t.slide || 1}/${t.step || 0}`,
    messageFor: (t) => ({ __decklightPreview: { goto: [t.slide, t.step || 0] } }),
  });
  // "Its last build" without knowing how many there are: the deck clamps a
  // step to the slide's own count, so asking for more than any slide has lands
  // on the final one, and the frame's report says which that was.
  const LAST_BUILD = 9999;
  /** Point the preview at build `step` of `slide` of `doc`. */
  function aim(doc, slide, step) {
    if (doc !== previewDoc || slide !== previewSlide) previewSteps = null;
    previewDoc = doc;
    previewSlide = slide;
    previewStep = step;
    const frame = restoreEl?.querySelector('iframe');
    if (frame && doc) preview.show(frame, { doc, slide, step });
    renderNav();
  }
  /** The frame saying where it is. A report from a slide it has since been sent away from is stale. */
  function onPreviewState(e) {
    const m = e.data?.__decklightPreviewState;
    const frame = restoreEl?.querySelector('iframe');
    if (!m || !frame || e.source !== frame.contentWindow || m.slide !== previewSlide) return;
    previewStep = m.step;
    previewSteps = m.steps;
    renderNav();
  }
  // Armed, not fired. `⏎` on a row used to restore it on the spot, and a CLICK
  // did too — which is a keystroke and a half between browsing your history and
  // rewriting the deck on disk. Restoring is recoverable (it only ever adds a
  // commit), but "recoverable" is not the same as "intended", and the whole
  // point of a history is that you were looking rather than deciding.
  let restoreArmed = false;
  // The caption under the preview — hash · age · subject · counts — is the
  // selected row said again in a sentence. Useful when the rail is too narrow
  // to read, noise when it is not, and it sits right under the slide you are
  // trying to judge, so it is off until asked for. Per BROWSER, not per deck:
  // it is how you like this overlay, not a fact about any one deck.
  // Push tags (Settings…): whether the commit window's Push sends the
  // annotated tags with the branch. On unless turned off, per deck, because a
  // tag is often a release name for one repo and a scratch mark in another.
  const PUSH_TAGS_KEY = 'decklight-push-tags:' + location.pathname;
  const pushTagsOn = () => readPref(PUSH_TAGS_KEY) !== 'off';
  function setPushTags(on) {
    writePref(PUSH_TAGS_KEY, on ? null : 'off');
    toast(on ? 'push: the branch and its tags' : 'push: the branch only — tags stay on this machine', TOAST.short);
  }
  // The more-info line under the preview — hash · age · subject · counts — is
  // the selected row said again in a sentence: off until asked for, since it
  // repeats a row you can read, right under the slide you are judging. Per
  // BROWSER, not per deck. It used to be "captions", a CC button on C: the
  // mark everyone reads as CLOSED captions, which the preview had none of (a
  // preview was embedded, and embedded showed no captions), so the button
  // looked broken to anyone who pressed it for the voice's words. C and CC
  // are the real captions now (applyHistoryCaptions, below).
  const HISTORY_DETAILS_KEY = 'decklight-history-details';
  const historyDetailsOn = () => readPref(HISTORY_DETAILS_KEY) === '1';
  function applyHistoryDetails() {
    if (!restoreEl) return;
    const on = historyDetailsOn();
    restoreEl.querySelector('.tp-caption').hidden = !on;
    const b = restoreEl.querySelector('.hs-details');
    b.setAttribute('aria-checked', String(on));
    b.title = `the selected version in a sentence under the preview — hash, age, subject, slide and line counts (I ${on ? 'hides' : 'shows'} it)`;
  }
  // Closed captions, for real this time: the version's own notes for the slide
  // on screen, in the preview's caption bar. Not a setting of the history's:
  // the deck's captions (C), which the preview follows, so C here flips the
  // same switch C flips everywhere else, and an author reading the notes
  // under the live deck reads them under every version too.
  function applyHistoryCaptions() {
    if (!restoreEl) return;
    const b = restoreEl.querySelector('.hs-cc');
    if (!b) return;
    const on = captionsOn();
    b.setAttribute('aria-checked', String(on));
    b.title = `this version's notes under the slide (C ${on ? 'hides' : 'shows'} them)`;
  }
  function toggleHistoryCaptions() {
    if (!toggleCaptions) return;
    toggleCaptions();
    applyHistoryCaptions();
    const frame = restoreEl?.querySelector('iframe');
    const say = () => frame?.contentWindow?.postMessage({ __decklightPreview: { captions: captionsOn() } }, '*');
    say();
    // a frame still loading was asked for its src before the flip: tell it again once it is up
    frame?.addEventListener('load', say, { once: true });
  }
  function toggleHistoryDetails() {
    writePref(HISTORY_DETAILS_KEY, historyDetailsOn() ? '0' : '1');
    applyHistoryDetails();
  }

  // "All slides" or "changes" (D): the transport walks every slide of the
  // version, or only the ones it changed, added or removed against the one
  // before it — the slides a version is ABOUT. A removed slide exists only in
  // the version before, so it is shown from there. Per browser, like the
  // captions: it is how you read history, not a fact about a deck.
  const HISTORY_CHANGES_KEY = 'decklight-history-changes';
  const historyChangesOn = () => readPref(HISTORY_CHANGES_KEY) === '1';
  const changesOf = new Map();   // hash → the server's answer, or the promise of it
  let stopAt = 0;
  async function loadChanges(entry) {
    if (!changesOf.has(entry.hash)) {
      changesOf.set(entry.hash, deckFetch(docUrl(entry.hash, true))
        .then((r) => r.json()).then((j) => (j?.ok ? j : null)).catch(() => null)
        .then((j) => { changesOf.set(entry.hash, j); return j; }));
    }
    return changesOf.get(entry.hash);
  }
  /** The selected version's changes, when they are here and the view wants them. */
  function currentChanges() {
    const entry = restoreRows[restoreSel];
    const c = entry && changesOf.get(entry.hash);
    return historyChangesOn() && c && !(c instanceof Promise) ? c : null;
  }
  function applyHistoryChanges() {
    const b = restoreEl?.querySelector('.hs-only');
    if (!b) return;
    const on = historyChangesOn();
    b.setAttribute('aria-checked', String(on));
    b.title = `walk only the slides this version changed, added or removed (D ${on ? 'shows every slide' : 'turns it on'})`;
  }
  function toggleHistoryChanges() {
    writePref(HISTORY_CHANGES_KEY, historyChangesOn() ? '0' : '1');
    applyHistoryChanges();
    const frame = restoreEl?.querySelector('iframe');
    if (frame) { stopAt = 0; previewSlide = 1; previewStep = 0; restorePreview(frame, restoreRows[restoreSel], { force: true }); }
  }
  /** Show stop `i` of the selected version's changes, on its first build (or its last). */
  function showStop(i, { atEnd = false, step } = {}) {
    const c = currentChanges();
    if (!c || !restoreEl?.querySelector('iframe')) return;
    const entry = restoreRows[restoreSel];
    stopAt = Math.max(0, Math.min(i, c.stops.length - 1));
    const stop = c.stops[stopAt];
    // a slide this version removed is only in the one before it
    const doc = stop?.kind === 'removed' && c.parent ? c.parent : entry.hash;
    aim(doc, stop ? (stop.kind === 'removed' ? stop.was : stop.slide) : 1, step ?? (atEnd ? LAST_BUILD : 0));
  }

  // Stroke icons in the shape of the transport controls everyone already
  // knows. Constant markup, so innerHTML is the same call the touch chrome
  // makes for its own icons — nothing here comes from the deck or from git.
  // Single chevrons step a build, doubles skip a slide, barred ones go to an end.
  const NAV_ICON = {
    first: '<path d="M17 6l-6 6 6 6"/><path d="M7 6v12"/>',
    prevSlide: '<path d="M12 6l-6 6 6 6"/><path d="M19 6l-6 6 6 6"/>',
    prev: '<path d="M15 6l-6 6 6 6"/>',
    next: '<path d="M9 6l6 6-6 6"/>',
    nextSlide: '<path d="M5 6l6 6-6 6"/><path d="M12 6l6 6-6 6"/>',
    last: '<path d="M7 6l6 6-6 6"/><path d="M17 6v12"/>',
  };
  const NAV_LABEL = {
    first: 'first slide (Home)', prevSlide: 'previous slide (⇧←)', prev: 'previous build (←)',
    next: 'next build (→)', nextSlide: 'next slide (⇧→)', last: 'last slide (End)',
  };
  const navSvg = (d) => '<svg viewBox="0 0 24 24" width="16" height="16" fill="none"'
    + ' stroke="currentColor" stroke-width="2" stroke-linecap="round"'
    + ` stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

  /** Slides in the selected version, or 0 when this row is past STAT_DEPTH. */
  const previewTotal = () => Number(restoreRows[restoreSel]?.slides) || 0;

  function previewGoto(n, { atEnd = false } = {}) {
    if (currentChanges()) return showStop(n - 1, { atEnd });
    const total = previewTotal();
    aim(previewDoc, Math.max(1, total ? Math.min(n, total) : n), atEnd ? LAST_BUILD : 0);
  }
  function renderNav() {
    const nav = restoreEl?.querySelector('.hs-nav');
    if (!nav) return;
    const kind = restoreEl.querySelector('.hs-kind');
    const c = currentChanges();
    const total = previewTotal();
    const n = c ? c.stops.length : 0;
    const stop = c?.stops[stopAt];
    // With no slide count for this row (past the stat depth) the buttons still
    // work — they just cannot know where the end is, so none of them is greyed
    // out. Guessing a limit would strand somebody one slide short of it.
    const atStart = c ? stopAt <= 0 : previewSlide <= 1;
    const atEnd = c ? stopAt >= n - 1 : !!total && previewSlide >= total;
    // the builds only once the frame has said how many: before that a count
    // would be a guess, and a slide with none has nothing to step
    const builds = previewSteps ? ` · build ${Math.min(previewStep, previewSteps)} / ${previewSteps}` : '';
    nav.querySelector('.hs-pos').textContent = c
      ? (n ? `change ${stopAt + 1} / ${n}${builds}` : 'no slide changed')
      : `slide ${previewSlide}${total ? ` / ${total}` : ''}${builds}`;
    kind.hidden = !stop;
    kind.className = `hs-kind${stop ? ` hs-k-${stop.kind}` : ''}`;
    kind.textContent = !stop ? '' : stop.kind === 'removed' ? `slide ${stop.was} removed`
      : `slide ${stop.slide} ${stop.kind}`;
    const lastBuild = previewSteps != null && previewStep >= previewSteps;
    for (const b of nav.querySelectorAll('.hs-btn[data-go]')) {
      const at = b.dataset.go;
      b.disabled = (!!c && !n)
        || (atStart && (at === 'first' || at === 'prevSlide' || (at === 'prev' && previewStep <= 0)))
        || (atEnd && (at === 'last' || at === 'nextSlide' || (at === 'next' && lastBuild)));
    }
  }
  /** The next or previous slide (or change), on its first build — or its last, walking back. */
  function slideBy(d, { atEnd = false } = {}) {
    const c = currentChanges();
    if (c) {
      if (stopAt + d >= 0 && stopAt + d < c.stops.length) showStop(stopAt + d, { atEnd });
      return;
    }
    const total = previewTotal();
    if (previewSlide + d >= 1 && (!total || previewSlide + d <= total)) previewGoto(previewSlide + d, { atEnd });
  }
  /**
   * One build, the way → and ← step a talk: through the slide's builds, then on
   * to the next slide's first — or back to the previous one's last.
   */
  function stepBy(d) {
    if (d > 0 && previewSteps != null && previewStep < previewSteps) return aim(previewDoc, previewSlide, previewStep + 1);
    if (d < 0 && previewStep > 0) {
      return aim(previewDoc, previewSlide, Math.min(previewStep, previewSteps ?? previewStep) - 1);
    }
    slideBy(d, { atEnd: d < 0 });
  }
  function navTo(where) {
    if (where === 'prev') return stepBy(-1);
    if (where === 'next') return stepBy(+1);
    if (where === 'prevSlide') return slideBy(-1);
    if (where === 'nextSlide') return slideBy(+1);
    const c = currentChanges();
    if (c) return showStop(where === 'first' ? 0 : c.stops.length - 1);
    if (where === 'first') return previewGoto(1);
    return previewGoto(previewTotal() || previewSlide + 1);
  }

  async function restorePreview(frame, entry, { force = false } = {}) {
    if (!entry) return;
    if (historyChangesOn()) {
      const fresh = force || entry.hash !== previewEntry;
      previewEntry = entry.hash;
      const c = await loadChanges(entry);
      // the row moved on while the answer was on its way
      if (restoreRows[restoreSel] !== entry || !restoreEl) return;
      if (c) return fresh ? showStop(0) : showStop(stopAt, { step: previewStep });
      // no answer (git could not say): fall back to every slide, quietly
    }
    previewEntry = entry.hash;
    // a row re-selected is a message, not a reload — the same short-circuit the
    // finder and the pickers have always had
    const same = entry.hash === previewDoc;
    aim(entry.hash, same ? previewSlide : 1, same ? previewStep : 0);
  }
  function selectRestoreRow(i, immediate) {
    const rows = [...restoreEl.querySelectorAll('.tp-row')];
    if (!rows.length) return;
    disarmRestore();
    restoreSel = selectInList(rows, i, 'tp-selected');
    const entry = restoreRows[restoreSel];
    // The caption spells out what the row's badges abbreviate — the badges are
    // for scanning the column, this is for reading the one you landed on.
    restoreEl.querySelector('.tp-caption').textContent = !entry ? ''
      : isStep(entry) ? `${entry.subject} · ${stepSaid(entry, restoreSel)}`
        : `${entry.hash} · ${entry.when} · ${entry.subject}${statSentence(entry)}`;
    const frame = restoreEl.querySelector('iframe');
    clearTimeout(restoreDebounce);
    // debounced like the finder: holding ↓ must not fire a page load per row
    if (immediate) restorePreview(frame, entry);
    else restoreDebounce = setTimeout(() => restorePreview(frame, entry), 60);
  }
  /** Where a step stands, in a few words: the mark its row carries, said in full under the preview. */
  function stepSaid(entry, i) {
    if (i === hereAt) return 'the deck is here';
    if (entry.undone) return `undone, ${plural(stepsAway(i), 'step')} forward`;
    return `${plural(stepsAway(i), 'step')} back${entry.committed ? ', in the last commit' : ''}`;
  }
  function statSentence(e) {
    const bits = [];
    if (Number.isFinite(e.slides)) bits.push(`${e.slides} slide${e.slides === 1 ? '' : 's'}`);
    // Same rule as the badges: a zero side is left out rather than printed as
    // `−0`, so the two readouts of the same commit say the same thing.
    const diff = [e.add ? `+${e.add}` : '', e.del ? `−${e.del}` : ''].filter(Boolean);
    if (diff.length) bits.push(`${diff.join(' ')} lines`);
    return bits.length ? ` · ${bits.join(' · ')}` : '';
  }
  async function openHistory() {
    if (restoreEl) return closeRestore();
    // The migration string, and it is load-bearing for one release at least: H
    // used to be the progress bar, it worked offline and mid-talk, and somebody
    // reaching for it during a presentation must be told where it went rather
    // than getting a shrug.
    if (!ctx.editAvailable) {
      return toast(`the progress bar moved to J — ${cannot('history')}`, TOAST.long);
    }
    const label = 'history';
    let entries = [];
    let remote = null;
    // the steps and the versions, asked for together: a deck with no git, or
    // none yet, still has its steps, and the panel opens on those alone
    const [steps, versions] = await Promise.all([
      deckFetch(ctx.editBase + EDIT_ROUTES.getSteps.path).then((r) => r.json()).then((j) => (j?.ok ? stepRows(j) : [])).catch(() => []),
      deckFetch(ctx.editBase + EDIT_ROUTES.getHistory.path).then((r) => r.json()).catch(() => null),
    ]);
    if (restoreEl) return;   // H pressed twice while the two were on their way
    if (versions?.ok) {
      entries = versions.entries || [];
      remote = versions.remote || null;
    }
    if (!steps.length) {
      if (!versions) return toast(`${label}: could not read the deck history`, TOAST.normal);
      if (!versions.ok) return toast(`${label}: ${versions.error}`, TOAST.normal);
      if (!entries.length) return toast(`${label}: git has no record of this deck yet`, TOAST.normal);
    }
    overlays.opening();
    restoreRows = [...steps, ...entries];
    hereAt = steps.findIndex((row) => !row.undone);
    restoreArmed = false;
    restoreEl = document.createElement('div');
    restoreEl.className = 'decklight-theme-picker decklight-finder decklight-restore decklight-history';
    restoreEl.innerHTML =
      '<div class="tp-panel">' +
        '<div class="tp-side"><div class="tp-filter"></div>' +
        '<div class="hs-remote"></div>' +
        '<div class="tp-list" role="listbox" aria-label="Deck history"></div>' +
        '<div class="hs-confirm" hidden></div></div>' +
        '<div class="tp-preview"><iframe title="Version preview"></iframe>' +
        '<div class="hs-nav" role="group" aria-label="Preview navigation">' +
          ['first', 'prevSlide', 'prev'].map((k) => navBtn(k)).join('') +
          '<span class="hs-pos" aria-live="polite"></span>' +
          ['next', 'nextSlide', 'last'].map((k) => navBtn(k)).join('') +
        '</div>' +
        '<div class="hs-kind" hidden></div>' +
        '<div class="tp-caption"></div>' +
        // Two rows, because they are two kinds of control: the transport moves
        // through the version, these change what you see of it. Each switch
        // keeps ONE label and shows its state in the box: "all slides" that
        // turned into "changes" when pressed read as a state to some and as
        // an action to others, and "CC" and "details" said too little.
        '<div class="hs-view" role="group" aria-label="View">' +
          viewSwitch('hs-only', 'changed slides only', 'D') +
          (toggleCaptions ? viewSwitch('hs-cc', 'captions', 'C') : '') +
          viewSwitch('hs-details', 'more info', 'I') +
        '</div></div></div>';
    // textContent for both: a branch name is arbitrary text, and the title is
    // built from a mode rather than pasted in.
    // Short on purpose. This bar is `white-space: nowrap`, so its text is the
    // rail's min-content width — the long version of this string is literally
    // what collapsed the preview to 57px. The keys it drops are all on screen:
    // the transport draws ←→, the switches name D, C and I, and ⏎/Esc are in
    // the confirmation card.
    restoreEl.querySelector('.tp-filter').textContent = 'History — ↑↓ browse · ←→ build · ⇧←→ slide · ⏎ restore';
    const remoteEl = restoreEl.querySelector('.hs-remote');
    // The server sends the sentence ready-made — cli/git.mjs spawns git and the
    // runtime cannot import it, so the words live in one place on that side.
    if (remote?.line) remoteEl.textContent = remote.line;
    else remoteEl.remove();
    for (const b of restoreEl.querySelectorAll('.hs-btn[data-go]')) {
      b.addEventListener('click', () => navTo(b.dataset.go));
    }
    restoreEl.querySelector('.hs-details').addEventListener('click', toggleHistoryDetails);
    applyHistoryDetails();
    restoreEl.querySelector('.hs-cc')?.addEventListener('click', toggleHistoryCaptions);
    applyHistoryCaptions();
    restoreEl.querySelector('.hs-only').addEventListener('click', toggleHistoryChanges);
    applyHistoryChanges();
    // Built as nodes, not innerHTML: a commit subject is somebody else's text
    // and may contain anything — textContent escapes it by construction.
    const list = restoreEl.querySelector('.tp-list');
    // The list's headings, only when there are steps to tell from versions:
    // not rows, so the arrows step over them.
    const heading = (text, { commits = false } = {}) => {
      const h = document.createElement('div');
      h.className = 'hs-section';
      h.setAttribute('role', 'presentation');
      h.textContent = text;
      // the heading over the work no commit holds is the way to commit it
      if (commits && openCommit && ctx.commitNow?.canWrite) {
        const k = document.createElement('button');
        k.type = 'button';
        k.className = 'hs-commit';
        k.textContent = 'commit…';
        k.title = 'open the commit window (K)';
        k.tabIndex = -1;   // the list keeps the keyboard: ⏎ is for the row, never this button
        k.addEventListener('click', () => { closeRestore(); openCommit(); });
        h.append(k);
      }
      list.appendChild(h);
    };
    restoreRows.forEach((e, i) => {
      if (steps.length) {
        const prev = restoreRows[i - 1];
        if (i === 0) {
          // "not committed" is the deck against the last commit, which the
          // steps alone cannot say: steps undone past a commit leave the deck
          // different from it with every standing step in it
          const loose = steps.filter((r) => r.step !== 'base' && !r.committed && !r.undone).length;
          // …and with no git there is no commit for a step to be out of
          heading(stepsDirty ? `Not committed${loose ? ` · ${plural(loose, 'step')}` : ''}` : 'Steps', { commits: stepsDirty === true });
        }
        else if (isStep(e) && e.committed && !prev.committed) heading('In the last commit');
        else if (!isStep(e) && isStep(prev)) heading('Versions');
      }
      const row = document.createElement('div');
      row.className = 'tp-row';
      row.setAttribute('role', 'option');
      if (isStep(e)) {
        // a step is its name and where it stands: undone, here, or how old
        row.classList.add('hs-step');
        if (e.undone) row.classList.add('hs-undone');
        if (i === hereAt) { row.classList.add('hs-here'); row.setAttribute('aria-current', 'true'); }
        const subject = document.createElement('span');
        subject.className = 'rs-subject';
        subject.textContent = e.subject;
        const meta = document.createElement('span');
        meta.className = 'hs-meta';
        const mark = document.createElement('span');
        mark.className = 'hs-mark';
        mark.textContent = i === hereAt ? 'you are here' : e.undone ? 'undone' : '';
        const when = document.createElement('span');
        when.className = 'rs-when';
        when.textContent = e.at ? stepAge(e.at) : '';
        meta.append(mark, when);
        row.append(subject, meta);
        row.addEventListener('click', () => { selectRestoreRow(i, true); armRestore(); });
        list.appendChild(row);
        return;
      }
      // TWO LINES, and the reason is structural rather than aesthetic. On one
      // line the row carried four things that all wanted room — hash, subject,
      // badges, age — so the column's min-content width was the sum of them,
      // and a flex column cannot shrink below that. `flex: 0 0 300px` became a
      // suggestion its own content could veto, and the preview got what was
      // left: 57px. With the subject on its own line under `min-width: 0`,
      // nothing in this rail wants to be wide, and the preview's size stops
      // being an accident of how somebody worded a commit message.
      const subject = document.createElement('span');
      subject.className = 'rs-subject';
      subject.textContent = e.subject;
      const meta = document.createElement('span');
      meta.className = 'hs-meta';
      const hash = document.createElement('span');
      hash.className = 'rs-hash';
      hash.textContent = e.hash;
      meta.append(hash, statBadges(e));
      // The ↑ is only shown where it means something: `pushed === false` is
      // "this exists nowhere but here", while null is "not a question worth
      // answering" (no remote, or git could not say).
      if (e.pushed === false) {
        const up = document.createElement('span');
        up.className = 'hs-push';
        up.title = 'only on this machine';
        up.textContent = '↑';
        meta.append(up);
      }
      const when = document.createElement('span');
      when.className = 'rs-when';
      when.title = e.when;          // the long form is one hover away
      when.textContent = shortAge(e.when);
      meta.append(when);
      row.append(subject, meta);
      // A click SELECTS and asks. It used to restore, which meant a mis-aimed
      // click on a list you opened to read rewrote the deck.
      row.addEventListener('click', () => { selectRestoreRow(i, true); armRestore(); });
      list.appendChild(row);
    });
    closeOnBackdrop(restoreEl, closeRestore);
    // The panel itself takes the focus, not its first control: that is the
    // preview frame, and a key pressed with the focus in a frame goes to the
    // deck inside it, so ↑↓ and ⏎ never reached this list.
    mountOverlay(root, restoreEl, { label: 'Deck history', dialog: () => restoreEl?.querySelector('.tp-panel'), initial: false });
    window.addEventListener('message', onPreviewState);
    // on the row the deck stands on, when there are steps: what is above it
    // can be put back and what is below it gone back to
    selectRestoreRow(Math.max(0, hereAt), true);
  }
  function viewSwitch(cls, label, key) {
    return `<button type="button" role="switch" aria-checked="false" class="hs-switch ${cls}">`
      + `<span class="hs-box" aria-hidden="true"></span>${label}<kbd>${key}</kbd></button>`;
  }
  function navBtn(k) {
    return `<button type="button" class="hs-btn" data-go="${k}" title="${NAV_LABEL[k]}"`
      + ` aria-label="${NAV_LABEL[k]}">${navSvg(NAV_ICON[k])}</button>`;
  }
  /**
   * What this version was, and what it changed: a slide count and the line
   * counts, in the two colours everybody already reads as added and removed.
   *
   * A zero side is omitted rather than shown as `−0`: every commit that only
   * adds would carry a red zero, and the eye stops trusting the colour.
   */
  function statBadges(e) {
    const wrap = document.createElement('span');
    wrap.className = 'hs-stat';
    if (Number.isFinite(e.slides)) {
      const sl = document.createElement('span');
      sl.className = 'hs-slides';
      sl.title = `${e.slides} slide${e.slides === 1 ? '' : 's'} in this version`;
      sl.textContent = String(e.slides);
      wrap.append(sl);
    }
    if (e.add) {
      const add = document.createElement('span');
      add.className = 'hs-add';
      add.title = `${e.add} line${e.add === 1 ? '' : 's'} added`;
      add.textContent = `+${e.add}`;
      wrap.append(add);
    }
    if (e.del) {
      const del = document.createElement('span');
      del.className = 'hs-del';
      del.title = `${e.del} line${e.del === 1 ? '' : 's'} removed`;
      del.textContent = `−${e.del}`;
      wrap.append(del);
    }
    return wrap;
  }
  function closeRestore() {
    clearTimeout(restoreDebounce);
    window.removeEventListener('message', onPreviewState);
    restoreEl?.remove();
    restoreEl = null;
    restoreArmed = false;
    hereAt = -1;
    // a step's changes are not a commit's: the same name is another step after the next edit
    for (const key of changesOf.keys()) if (stepOf(key) !== null) changesOf.delete(key);
    previewDoc = null;
    previewEntry = null;
    previewStep = 0;
    previewSteps = null;
  }

  /**
   * Ask before writing. The card names the version, says what restoring will
   * do, and — the part that matters — says what it will NOT do: history is
   * never rewritten, so the deck you are on right now stays in this same list.
   * That sentence is why the confirmation can be one keystroke rather than a
   * typed hash.
   */
  function armRestore() {
    const entry = restoreRows[restoreSel];
    if (!entry) return;
    restoreArmed = true;
    const card = restoreEl.querySelector('.hs-confirm');
    card.hidden = false;
    card.textContent = '';
    const q = document.createElement('div');
    q.className = 'hs-q';
    const why = document.createElement('div');
    why.className = 'hs-why';
    const row = document.createElement('div');
    row.className = 'hs-buttons';
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'hs-yes';
    if (isStep(entry)) {
      // A step is gone to, not restored: the chord's own steps, as many as it
      // is far, and every one of them still in this list afterwards.
      const n = stepsAway(restoreSel);
      const sub = Object.assign(document.createElement('span'), { className: 'hs-q-sub', textContent: entry.subject });
      if (restoreSel === hereAt) {
        q.append('the deck is here: ', sub);
        // alone, it is work from before the server started: no step to go to
        why.textContent = restoreRows.filter(isStep).length > 1 ? 'Pick a step below to go back to it, or an undone one above to put it back.'
          : 'Made before this session, so there are no steps to go back through. Commit them, or restore a version below.';
        yes.hidden = true;
      } else if (entry.undone) {
        q.append('put back up to ', sub, '?');
        why.textContent = `Redoes ${plural(n, 'step')}. ${UNDO_CHORD} takes each back again.`;
        yes.textContent = `redo ${plural(n, 'step')}`;
      } else {
        q.append('go back to ', sub, '?');
        why.textContent = `Undoes ${plural(n, 'step')}. They stay in this list, undone, until the next edit, and ${REDO_CHORD} puts each back.`;
        yes.textContent = `undo ${plural(n, 'step')}`;
      }
    } else {
      q.append('restore ', Object.assign(document.createElement('span'), {
        className: 'hs-q-hash', textContent: entry.hash }),
        Object.assign(document.createElement('span'), {
          className: 'hs-q-sub', textContent: ` ${entry.subject}` }), '?');
      why.textContent = `${(Number.isFinite(entry.slides) ? `${entry.slides} slides. ` : '')}`
        + 'Written as a NEW commit — nothing is rewritten, and where you are now stays in this list.';
      yes.textContent = 'restore this version';
    }
    yes.addEventListener('click', commitRestore);
    const no = document.createElement('button');
    no.type = 'button';
    no.className = 'hs-no';
    no.textContent = 'cancel';
    no.addEventListener('click', disarmRestore);
    row.append(yes, no);
    const keys = document.createElement('div');
    keys.className = 'hs-keys';
    keys.textContent = '⏎ confirms · Esc cancels';
    card.append(q, why, row, keys);
  }
  function disarmRestore() {
    restoreArmed = false;
    const card = restoreEl?.querySelector('.hs-confirm');
    if (card) { card.hidden = true; card.textContent = ''; }
  }
  async function commitRestore() {
    const entry = restoreRows[restoreSel];
    if (!entry || !restoreArmed) return;
    if (isStep(entry)) {
      // ⏎ on the row the deck stands on answers the card and nothing else
      if (restoreSel === hereAt) return disarmRestore();
      closeRestore();
      return gotoStep(entry);
    }
    closeRestore();
    try {
      const r = await writeFetch(ctx.editBase + EDIT_ROUTES.postRestore.path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ref: entry.hash }),
      });
      const j = await r.json();
      if (!j.ok) return toast(`restore failed: ${j.error}`, TOAST.normal);
      if (!j.changed) return toast(`already at ${entry.hash}`, TOAST.brief);
      // the write lands on disk; the watcher's reload brings the deck back up
      toast(`restored ${entry.hash} — ${UNDO_CHORD} takes it back`, TOAST.short);
    } catch { toast('restore failed: the edit server did not answer', TOAST.normal); }
  }
  /** Go to a step: the server undoes or redoes as far as it is, and the reload shows the deck there. */
  async function gotoStep(entry) {
    // behind any write still on its way, as the chord is: an undo that
    // overtook one would take back the step before it
    await ctx.writesSettled();
    try {
      const r = await writeFetch(ctx.editBase + EDIT_ROUTES.postUndoTo.path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: entry.step }),
      });
      const j = await r.json().catch(() => ({}));
      if (!j.ok) return toast(j.error || 'could not go to that step', TOAST.normal);
      const undid = j.dir === 'undo';
      const said = `${undid ? 'Undid' : 'Redid'} ${plural(j.moved, 'step')}`
        + (j.stopped ? `, then stopped: ${j.stopped}` : ` — ${undid ? REDO_CHORD : UNDO_CHORD} ${undid ? 'puts' : 'takes'} one back`);
      toast(said, TOAST.normal);
      // the file changed, so the page reloads: said again by the page that loads next
      try { sessionStorage.setItem(ctx.SAID_KEY, JSON.stringify({ said, t: Date.now() })); } catch { /* said here only */ }
    } catch { toast('could not go to that step: the edit server did not answer', TOAST.normal); }
  }
  // typing surfaces — the textarea handles its own keys. Floating, each is
  // the modal it always was; docked, the deck's keys work whenever the caret
  // is not in the textarea.
  overlays.register({
    isOpen: () => !!ctx.editEl,
    close: toggleEditor,
    panel: true,
    // read-only (no edit server) it is never modal: nothing in it is being
    // written, so → and the rest go on to the deck, floating or docked
    modal: () => !ctx.notesReadOnly && notesDock.isFloat(),
    keydown: (e) => e.key === 'Escape' && (toggleEditor(), true),
    // ⌘⏎ from anywhere while the card is up (engine.js); the read-only card has none
    save: () => (ctx.notesSave ? (ctx.notesSave(), true) : false),
  });
  overlays.register({
    isOpen: () => !!ctx.agentEl,
    close: toggleAgentAsk,
    panel: true,
    modal: () => agentDock.isFloat(),
    keydown: (e) => e.key === 'Escape' && (toggleAgentAsk(), true),
  });
  overlays.register({
    isOpen: () => !!restoreEl,
    close: closeRestore,
    transient: true,
    keydown(e) {
      switch (e.key) {
        case 'ArrowDown': selectRestoreRow(restoreSel + 1, false); break;
        case 'ArrowUp': selectRestoreRow(restoreSel - 1, false); break;
        // ←→ and Home/End drive the PREVIEW, which has no chrome of its own.
        // They used to fall through to the deck behind the overlay, which
        // moved a presentation nobody could see.
        // ←→ a build at a time, as in the talk; ⇧ for a whole slide
        case 'ArrowLeft': navTo(e.shiftKey ? 'prevSlide' : 'prev'); break;
        case 'ArrowRight': navTo(e.shiftKey ? 'nextSlide' : 'next'); break;
        case 'Home': navTo('first'); break;
        case 'End': navTo('last'); break;
        // I, as in more info; C is the deck's closed captions, which the
        // preview now shows: the version's own notes under its slide
        case 'i': case 'I': toggleHistoryDetails(); break;
        case 'c': case 'C': toggleHistoryCaptions(); break;
        case 'd': case 'D': toggleHistoryChanges(); break;
        // Two steps, and the first one is not a write: ⏎ asks, ⏎ again does it.
        case 'Enter': restoreArmed ? commitRestore() : armRestore(); break;
        // Esc backs out of the question before it backs out of the overlay —
        // cancelling a restore must not also close the history you were reading.
        case 'Escape': restoreArmed ? disarmRestore() : closeRestore(); break;
        default: return false;
      }
      return true;
    },
  });
  return {
    get restoreRows() { return restoreRows; },
    pushTagsOn,
    setPushTags,
    openHistory,
    closeRestore,
  };
}
