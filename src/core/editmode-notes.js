// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The notes editor (S): a slide's speaker notes, written beside the slide and
// saved through the edit server, whole or one build at a time.
//
// A stretch of editmode.js with no banner of its own until it was cut out.

import { readPref, writePref } from './prefs.js';
import { createDock } from './dock.js';
import { writtenMarks } from '../../shared/sentences.mjs';
import { hasClick, notesParts, partFor, partLabel, wholeWhy, withPart } from './notesparts.js';
import { FONT_SIZES, NOTES_FONT_KEY, stepFontSize, storedFontSize } from './speaker.js';
import { holdDraft } from './drafts.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { isImeKey } from './overlay.js';
import { diffCounts, wordDiff } from './worddiff.js';
import { aiIcon } from './aiicon.js';
import { SAVE_CHORD_HINT } from './undo-chord.js';
import { TOAST } from './durations.js';

/**
 * The notes card, its dock, its saves, and a slide's notes patched in place.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createNotesEditor(ctx) {
  const { debugLog, instance, mountTypingCard, notesDraft, root, runtime, toast, typingCard, writeFetch } = ctx;
  /** After a save's reload: the notes card back open where the author was, caret and scroll included (#646). */
  function reopenNotes() {
    let rec = null;
    try { rec = JSON.parse(sessionStorage.getItem(NOTES_OPEN_KEY) ?? 'null'); } catch { /* no storage */ }
    forgetNotesOpen();
    // a minute is a save's reload; anything older is a different session
    if (!rec || Date.now() - rec.t > 60000 || rec.slide !== instance.state.slide || editEl) return;
    toggleEditor();
    const ta = editEl?.querySelector('textarea.edit-notes');
    if (!ta) return;
    ta.focus();
    const at = Math.min(Number(rec.caret) || 0, ta.value.length);
    ta.setSelectionRange(at, at);
    ta.scrollTop = Number(rec.scroll) || 0;
  }


  let editEl = null;
  let notesSave = null;      // the open card's save, when it can save — what ⌘⏎ reaches from anywhere (#646)
  let notesRefresh = null;   // the open card, told its slide's notes changed under it (another tab saved)

  /**
   * A slide's notes, replaced in this page as the edit server wrote them
   * (the `notes` event). The aside is the server's own markup, built from
   * the saved text. Narration reads it fresh (its memo keys on the markup),
   * the speaker view is nudged to re-read it, and an open card on that
   * slide follows unless it holds something unsaved.
   */
  function patchNotes(slide, asideInner, from = null) {
    const sec = instance._sections?.[slide - 1];
    if (!sec || typeof asideInner !== 'string') return;
    let aside = sec.querySelector(':scope > aside.notes');
    if (!aside) {
      aside = document.createElement('aside');
      aside.className = 'notes';
      sec.appendChild(aside);
    }
    aside.innerHTML = asideInner;
    notesCaughtUp?.(slide);
    instance._emit('notes', { slide });
    // the page that saved keeps its box exactly as typed: only the others follow
    if (from !== ctx.PAGE_ID) notesRefresh?.(slide);
    instance._notify();
  }
  // A save reloads the page (the server's watcher), which used to close the
  // card on every save that worked and leave it open on every one that did
  // not. The save records where the author was; the reload reopens the card
  // there (#646). Esc or × — closing on purpose — never leaves the record.
  const NOTES_OPEN_KEY = 'decklight-notes-open:' + location.pathname;
  // The quiet time after which the open card writes itself (PRESENTING): a
  // preference of the person typing, so per browser and not per deck. 0 is
  // off, and the card then saves on leaving only, as it did before.
  const NOTES_QUIET_KEY = 'decklight-notes-quiet';
  const NOTES_QUIET_STEPS = [250, 500, 1000, 2000, 0];
  const NOTES_QUIET_DEFAULT = 500;
  const notesQuiet = () => {
    const v = Number(readPref(NOTES_QUIET_KEY));
    return readPref(NOTES_QUIET_KEY) !== null && NOTES_QUIET_STEPS.includes(v) ? v : NOTES_QUIET_DEFAULT;
  };
  const notesQuietLabel = (ms = notesQuiet()) => (ms ? `${ms} ms after typing stops` : 'on leaving only');
  function cycleNotesQuiet() {
    const next = NOTES_QUIET_STEPS[(NOTES_QUIET_STEPS.indexOf(notesQuiet()) + 1) % NOTES_QUIET_STEPS.length];
    writePref(NOTES_QUIET_KEY, next === NOTES_QUIET_DEFAULT ? null : String(next));
    toast(`notes autosave: ${notesQuietLabel(next)}`, TOAST.short);
    return next;
  }
  const forgetNotesOpen = () => { try { sessionStorage.removeItem(NOTES_OPEN_KEY); } catch { /* no storage */ } };
  // Whole slide or per build: what the card shows (PRESENTING). Per build,
  // only the part of the notes the [click] lines give the build on screen.
  // A preference of the person editing, so per browser, like the quiet time.
  const NOTES_VIEW_KEY = 'decklight-notes-view';
  const notesPerBuild = () => readPref(NOTES_VIEW_KEY) === 'build';
  let unmountEditor = null;
  let notesFollow = null;   // re-points a clean notes card at the slide on screen
  let notesCaughtUp = null; // this page's notes now show the card's last save
  let notesPassage = null;  // the open card's selection or build part, for a tool that takes a passage
  let notesReadOnly = false; // the card opened with no edit server behind it
  // A DRAWER, not a dialog: the notes open docked along the bottom, the deck
  // stays navigable above them, and they save themselves (below). The dock
  // buttons still move it anywhere, remembered per deck.
  const notesDock = createDock({
    root,
    reflow: () => runtime.reflow?.(),
    getEl: () => editEl,
    closeLabel: 'close (esc)',
    defaultMode: 'bottom',
    name: 'Notes',
    open: () => { if (!editEl) toggleEditor(); },
    close: () => { if (editEl) toggleEditor(); },
  });
  let notesDirty = null;     // does the open card hold edits the file does not have?
  let notesHold = null;      // …said to the reload, which waits for them (drafts.js)
  let notesClosing = false;  // a close that is saving first
  // Docked, the deck stays navigable beside the notes card, so the card
  // follows the slide, once anything unsaved in it is written.
  instance.on('slide', () => notesFollow?.());
  // …and, per build, the build: each one has its own part of the notes
  instance.on('build', () => notesFollow?.());
  // Who is waiting for the notes card to close: the recorder, which sent the
  // author here to fix a slide's [click]s and reopens once they are done (#929).
  const notesClosed = new Set();
  /** The notes card on slide `sl`: the deck goes there, and a card already open follows it. */
  function editNotesFor(sl) {
    instance.goto(sl, 0);
    if (!editEl) toggleEditor();
    editEl?.querySelector('textarea.edit-notes')?.focus();
  }
  function toggleEditor() {
    if (editEl) {
      // A card holding edits saves them on the way out, and closes once they
      // are written; a save that fails leaves it open, still marked unsaved,
      // because closing would be the one way to lose what was typed.
      if (!notesClosing && notesSave && notesDirty?.()) {
        notesClosing = true;
        notesSave().then(() => { notesClosing = false; if (editEl && !notesDirty?.()) toggleEditor(); });
        return;
      }
      notesHold?.(); notesHold = null;
      unmountEditor(); editEl = null; unmountEditor = null; notesFollow = null; notesCaughtUp = null; notesSave = null; notesRefresh = null; notesDirty = null; forgetNotesOpen();
      for (const fn of [...notesClosed]) { notesClosed.delete(fn); fn(); }
      return;
    }
    // With no edit server behind the deck — without trust, a file —
    // the same card opens READ-ONLY: the notes to read, following the slide,
    // and nothing that could look like it saves. `decklight <deck>` edits them.
    const notesRO = notesReadOnly = !ctx.editAvailable;
    let sl = instance.state.slide;
    // Per build, the box holds one part of the notes (`shown.part`), and a
    // save writes it back into its place; null is the whole slide. Which part
    // is fixed when the box is filled, not read off the deck at save time:
    // the build may have moved on by then, and the words belong where they
    // were written.
    let perBuild = !notesRO && notesPerBuild();
    let shown = { part: null, why: 'none', count: 1, step: 0, builds: 0 };
    // The slide's script as this card last saved it, until the page's own
    // notes show it (the server sends them back a moment after the save
    // answers): a part saved, then the next build's part filled and saved
    // in that moment, must not write the first one back as it was.
    let pending = null;
    notesCaughtUp = (slide) => { if (pending?.sl === slide) pending = null; };
    const draftNow = () => (pending?.sl === sl ? pending.script : writtenMarks(notesDraft(sl)));
    const where = () => {
      const parts = notesParts(draftNow());
      const builds = instance._records?.[sl - 1]?.groups.length ?? 0;
      const step = sl === instance.state.slide ? instance.state.step : 0;
      const at = perBuild ? partFor(step, builds, parts.length) : { part: null, why: 'whole' };
      return { ...at, parts, count: parts.length, step, builds };
    };
    const heading = () => {
      if (notesRO) return `slide ${sl} · read-only (write mode edits them)`;
      const why = perBuild && shown.part == null ? wholeWhy(shown.why, shown) : '';
      const which = shown.part != null ? ` · ${partLabel(shown.part, shown.count)}` : why ? ` · whole slide: ${why}` : '';
      return `slide ${sl}${which}`;
    };
    const { el, card, title } = typingCard('notes', notesDock, heading(), toggleEditor);
    editEl = el;
    // A− / A+: the notes' type size, read-only or not (a presenter reads them
    // here too), per browser like the speaker view's own
    {
      let px = storedFontSize(readPref(NOTES_FONT_KEY), 13);
      const sizes = document.createElement('div');
      sizes.className = 'notes-size';
      sizes.setAttribute('role', 'group');
      sizes.setAttribute('aria-label', 'notes text size');
      const sizeBtn = (text, dir, label) => {
        const b = Object.assign(document.createElement('button'), { type: 'button', className: 'dk-btn notes-size-btn', textContent: text, title: label });
        b.setAttribute('aria-label', label);
        b.addEventListener('click', () => { px = stepFontSize(FONT_SIZES, px, dir, 13); writePref(NOTES_FONT_KEY, px); apply(); });
        return b;
      };
      const smaller = sizeBtn('A−', -1, 'smaller notes text');
      const bigger = sizeBtn('A+', 1, 'bigger notes text');
      const apply = () => {
        el.style.setProperty('--notes-px', px + 'px');
        smaller.disabled = px <= FONT_SIZES[0];
        bigger.disabled = px >= FONT_SIZES[FONT_SIZES.length - 1];
      };
      sizes.append(smaller, bigger);
      const head = title.parentNode;
      head.insertBefore(sizes, head.querySelector('.dk-ctl'));
      apply();
    }
    const ta = document.createElement('textarea');
    ta.className = 'narr-input edit-notes';
    // the markers as the author writes them — [click], [pause] — never ⟨…⟩ —
    // and the paragraphs as the author laid them out, a blank line apart
    const notesText = () => {
      shown = where();
      return shown.part == null ? draftNow() : shown.parts[shown.part];
    };
    let loaded = ta.value = notesText();
    title.textContent = heading();
    // …and as the card opened on this slide: what ↺ reset goes back to. Not
    // the last save — the card writes itself whenever the typing stops, so
    // the box IS the last save most of the time, and a reset against it
    // would have nothing to drop.
    let opened = loaded;
    ta.spellcheck = false;
    ta.readOnly = notesRO;
    if (notesRO) ta.classList.add('edit-notes-readonly');
    let syncChanged = () => {};   // the reset / before-after buttons, once they exist (not read-only)
    let saving = false;           // a save in flight: the mark says "saving…"
    let autosaving = false;       // …and it is the quiet time's own: "autosaving…"
    let justSaved = 0;            // an autosave that landed: the mark says so for a moment, in place of a toast
    if (!notesRO) notesDirty = () => ta.value !== loaded;
    if (!notesRO) notesHold = holdDraft(() => (ta.value !== loaded ? `the notes on slide ${sl}` : null));
    notesFollow = () => {
      if (instance.state.slide === sl && (!perBuild || where().part === shown.part)) return;
      // Edits go to the slide they were written for, and the card moves on
      // once they are written. A save that fails leaves it where it was,
      // marked unsaved, with the slide it belongs to in its heading.
      if (ta.value !== loaded) {
        if (!notesRO && !saving) save().then(() => { if (ta.value === loaded) notesFollow?.(); });
        return;
      }
      sl = instance.state.slide;
      opened = loaded = ta.value = notesText();
      title.textContent = heading();
      syncChanged();
      syncQuickView();
    };
    let syncView = () => {};   // the whole slide / per build switch, once it exists
    let syncQuickView = () => {};   // the quick actions' labels, which follow what the box shows
    let unmountQuick = () => {};
    // What the quick actions and the picker can rewrite short of the whole
    // slide: the words selected in the box, else (per build) the build's
    // part. `at`/`length` are in the box, `from`/`to` in the slide's whole
    // script; the server finds the words by their text, the offsets a hint.
    notesPassage = () => {
      if (ta.hidden) return null;   // the changes view is up
      const v = ta.value;
      const lead = v.length - v.trimStart().length;
      // where the box's first word sits in the slide's whole script
      const base = shown.part == null ? lead
        : withPart(notesParts(draftNow()), shown.part, '\u0000').indexOf('\u0000');
      const inScript = (i) => base + (i - lead);
      const raw = v.slice(ta.selectionStart, ta.selectionEnd);
      const text = raw.trim();
      if (text) {
        const at = ta.selectionStart + raw.length - raw.trimStart().length;
        const words = text.split(/\s+/).length;
        return { scope: 'selection', slide: sl, text, at, length: text.length, from: inScript(at), to: inScript(at) + text.length,
          label: `the selection · ${words} word${words === 1 ? '' : 's'}`,
          flavor: `“${text.length > 40 ? `${text.slice(0, 38).trimEnd()}…` : text}”` };
      }
      if (shown.part == null || !v.trim()) return null;
      const part = v.trim();
      return { scope: 'build', slide: sl, text: part, at: lead, length: part.length, from: inScript(lead), to: inScript(lead) + part.length,
        label: `this build · ${partLabel(shown.part, shown.count)}`, flavor: 'its part of the notes, the rest as it is' };
    };
    // Whole slide or per build. Edits in the box go first, into the view they
    // were typed in; a save that fails leaves the card as it was.
    async function setView(build, { remember = true } = {}) {
      if (remember) writePref(NOTES_VIEW_KEY, build ? 'build' : null);
      if (build === perBuild) return;
      if (ta.value !== loaded) {
        if (!saving) await save();
        if (ta.value !== loaded) return;
      }
      perBuild = build;
      opened = loaded = ta.value = notesText();
      title.textContent = heading();
      syncView();
      syncChanged();
      syncQuickView();
      ta.focus();
    }
    // the box as the slide's whole script: per build, its part put back in
    // place among the notes as they are now, every [click] around it kept
    const scriptOf = (text) => (shown.part == null ? text
      : withPart(notesParts(draftNow()), shown.part, text));
    // this slide's notes changed under the card (saved from another tab):
    // follow them, unless the box holds edits of its own
    notesRefresh = (slide) => {
      if (slide !== sl || saving) return;
      const fresh = notesText();
      if (ta.value === loaded) opened = ta.value = fresh;   // followed: the new starting point
      loaded = fresh;
      syncChanged();
    };
    const save = async ({ auto = false } = {}) => {
      saving = true;
      autosaving = auto;
      syncChanged();
      try { sessionStorage.setItem(NOTES_OPEN_KEY, JSON.stringify({ slide: sl, caret: ta.selectionStart, scroll: ta.scrollTop, t: Date.now() })); } catch { /* no storage: the card closes, as before */ }
      // what goes is what the box held when the save left: typed into (or
      // reset) meanwhile, the box differs from the file once it lands, and
      // the quiet time writes it again
      const text = ta.value;
      const script = scriptOf(text);
      const split = shown.part != null && hasClick(text);   // a [click] typed into one build's part
      pending = { sl, script };
      try {
        const res = await writeFetch(ctx.editBase + EDIT_ROUTES.postSlideNotes.path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ slide: sl, text: script, from: ctx.PAGE_ID }),
        });
        if (!res.ok) throw new Error(await res.text());
        const j = await res.json().catch(() => ({}));
        // nothing written (the box matches the file once normalised) means no
        // reload is coming: say so, rather than "reloading" forever (#646)
        if (j.changed === false) {
          forgetNotesOpen();   // no reload is coming
          pending = null;      // …nor any notes sent back
          saving = false;
          loaded = text;
          syncChanged();
          if (ta.value !== loaded) armAutosave();
          toast('nothing to save — the notes already match the file', TOAST.short);
          return;
        }
        debugLog('edit', `notes ${auto ? 'auto' : ''}saved — slide ${sl}`);
        // written, and IN PLACE: no reload is coming (the server sends every
        // page the new notes instead), so the card simply stays as it is
        saving = false;
        loaded = text;
        if (j.inPlace) forgetNotesOpen();
        // an autosave says so by the mark, not a toast: one every pause in
        // the typing would be a toast every sentence
        if (auto && j.inPlace) {
          clearTimeout(justSaved);
          justSaved = setTimeout(() => { justSaved = 0; syncChanged(); }, 1600);
        } else toast(j.inPlace ? 'notes saved' : 'notes saved — reloading', TOAST.brief);
        // a [click] typed into a build's part moved the split: the whole
        // slide, so the author sees where the builds now fall
        if (split && ta.value === loaded) {
          setView(false, { remember: false });
          toast('a [click] moved the split: the whole slide, to see where the builds fall', TOAST.normal);
        }
        syncChanged();
        if (ta.value !== loaded) armAutosave();
      } catch (e) {
        // long enough to read: the save did NOT happen, and the box still holds the text
        forgetNotesOpen();
        pending = null;
        saving = false;
        syncChanged();   // still unsaved, and the mark says so
        toast(`save failed: ${String(e.message || e)}`, TOAST.sentence);
      }
    };
    if (!notesRO) notesSave = save;
    ta.addEventListener('keydown', (e) => {
      if (isImeKey(e)) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { if (!notesRO) save(); e.preventDefault(); }
      else if (e.key === 'Escape') { toggleEditor(); e.preventDefault(); }
      // read-only, a box with the caret in it must not eat the deck's keys:
      // → still advances, and the notes follow the slide
      if (!notesRO) e.stopPropagation();
    });
    if (notesRO) {
      card.append(ta);
      unmountEditor = mountTypingCard(el, notesDock);
      return;
    }
    // Leaving the card saves it: a press on the slide, or the window losing
    // focus to another. Not a focus event: the card's own machinery drops
    // focus all the time (a button disabled while drafting, the box hidden
    // behind the changes view), and none of that is the author leaving.
    const leaving = () => { if (!saving && ta.value !== loaded) save(); };
    const onPress = (e) => { if (!el.contains(e.target)) leaving(); };
    root.addEventListener('pointerdown', onPress, true);
    window.addEventListener('blur', leaving);
    // …and so does a pause in the typing: once the box has been quiet for
    // the settings' quiet time (500 ms unless changed; Settings → Notes
    // autosave), it is written, and the mark says "autosaving…" while it
    // goes. There is no save button: a card that writes itself when you
    // stop typing has nothing for one to do that ⌘⏎ does not.
    let quietTimer = 0;
    const armAutosave = () => {
      clearTimeout(quietTimer);
      const ms = notesQuiet();
      if (!ms) return;
      quietTimer = setTimeout(() => { if (!saving && ta.value !== loaded) save({ auto: true }); }, ms);
    };
    const unmountLeaving = () => {
      clearTimeout(quietTimer);
      clearTimeout(justSaved);
      root.removeEventListener('pointerdown', onPress, true);
      window.removeEventListener('blur', leaving);
    };
    // The toolbar: what the box shows and how to undo it on the left, the
    // agent's rewrites on the right.
    //
    // ✎ edit / ⇄ changes is a switch, not a button that names the other
    // view: the lit half is what is on screen. Changes is the notes AS THE
    // CARD OPENED on this slide (`opened`) against the box, word by word,
    // the same starting point ↺ reset goes back to. Not the last save: the
    // card writes itself whenever the typing stops, so against the last save
    // there was nearly never anything to show.
    const actions = document.createElement('div');
    actions.className = 'tr-actions notes-bar';
    const tools = document.createElement('div');
    tools.className = 'notes-tools';
    const views = document.createElement('div');
    views.className = 'notes-views';
    views.setAttribute('role', 'group');
    views.setAttribute('aria-label', 'show');
    const diffEl = document.createElement('div');
    diffEl.className = 'notes-diff';
    diffEl.hidden = true;
    diffEl.tabIndex = 0;
    const button = (cls, text, tip) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `narr-prev-btn notes-btn ${cls}`;
      b.textContent = text;
      if (tip) b.title = tip;
      return b;
    };
    const editBtn = button('notes-edit', '✎ edit', 'the notes, to type into');
    const diffBtn = button('notes-compare', '⇄ changes', 'what changed since this card opened on this slide, word by word');
    const resetBtn = button('notes-reset', '↺ reset',
      'back to the notes as the card opened on this slide — drops every change made since, typed or rewritten by the agent, and writes them back');
    views.append(editBtn, diffBtn);
    const showDiff = (on) => {
      diffEl.hidden = !on;
      ta.hidden = on;
      if (on) {
        const runs = wordDiff(opened, ta.value);
        const { removed, added } = diffCounts(runs);
        diffEl.replaceChildren();
        const head = document.createElement('div');
        head.className = 'notes-diff-head';
        head.textContent = `since this card opened · −${removed} +${added} word${added === 1 ? '' : 's'} · ↺ reset puts it back`;
        const body = document.createElement('div');
        body.className = 'notes-diff-body';
        // built as nodes: the notes are text, and an agent's answer is somebody else's
        for (const r of runs) {
          const span = document.createElement(r.op === '-' ? 'del' : r.op === '+' ? 'ins' : 'span');
          span.textContent = r.text;
          body.appendChild(span);
        }
        diffEl.append(head, body);
        diffEl.focus();
      } else ta.focus();
      editBtn.classList.toggle('narr-sel', !on);
      diffBtn.classList.toggle('narr-sel', on);
      editBtn.setAttribute('aria-pressed', String(!on));
      diffBtn.setAttribute('aria-pressed', String(on));
    };
    // ● unsaved beside the heading while the box differs from the file —
    // at full strength, the heading itself dimmed — and saving… in flight
    const mark = Object.assign(document.createElement('span'), { className: 'notes-dirty-mark',
      title: 'written on its own once you stop typing (Settings → Notes autosave), when you leave the box, move to another slide, or close the card — ⌘⏎ saves now' });
    title.after(mark);
    syncChanged = () => {
      const changed = ta.value !== loaded;
      const edited = ta.value !== opened;
      mark.textContent = saving ? (autosaving ? 'autosaving…' : 'saving…') : changed ? '● unsaved' : justSaved ? 'saved' : '';
      mark.classList.toggle('notes-saved-mark', !saving && !changed && !!justSaved);
      mark.hidden = !mark.textContent;
      resetBtn.disabled = !edited;
      diffBtn.disabled = !edited;
      if (!edited && !diffEl.hidden) showDiff(false);
    };
    resetBtn.addEventListener('click', () => {
      clearTimeout(quietTimer);
      ta.value = opened;
      showDiff(false);
      syncChanged();
      // the file has moved on (the quiet time wrote the typing, or the
      // agent's rewrite saved itself): put it back too, the quiet way — the
      // mark says it; a save in flight lands first, and the box differing
      // from what it wrote is written again after it
      if (ta.value !== loaded && !saving) save({ auto: true });
      toast('back to the notes as the card opened on this slide', TOAST.short);
    });
    editBtn.addEventListener('click', () => showDiff(false));
    diffBtn.addEventListener('click', () => showDiff(true));
    // Whole slide / per build: a switch like the one beside it, the lit half
    // what the box holds. Per build follows the build on screen (→ steps it),
    // and is remembered for the next card; a switch made with edits in the
    // box saves them first, into the view they were typed in.
    const scopes = document.createElement('div');
    scopes.className = 'notes-views notes-scope';
    scopes.setAttribute('role', 'group');
    scopes.setAttribute('aria-label', 'notes for');
    const wholeBtn = button('notes-whole', 'whole slide', 'all of this slide\'s notes, every [click] line in them');
    const buildBtn = button('notes-per-build', 'per build',
      'only the part of the notes for the build on screen: the [click] lines decide what belongs to which build, and → / ← step it');
    scopes.append(wholeBtn, buildBtn);
    syncView = () => {
      wholeBtn.classList.toggle('narr-sel', !perBuild);
      buildBtn.classList.toggle('narr-sel', perBuild);
      wholeBtn.setAttribute('aria-pressed', String(!perBuild));
      buildBtn.setAttribute('aria-pressed', String(perBuild));
    };
    wholeBtn.addEventListener('click', () => setView(false));
    buildBtn.addEventListener('click', () => setView(true));
    diffEl.addEventListener('keydown', (e) => {
      if (isImeKey(e)) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { save(); e.preventDefault(); }
      else if (e.key === 'Escape') { showDiff(false); e.preventDefault(); }
      e.stopPropagation();
    });
    ta.addEventListener('input', () => { syncChanged(); armAutosave(); });
    tools.append(views, scopes, resetBtn);
    showDiff(false);
    syncView();
    syncChanged();
    // The writing tools (src/core/writing.js, cli/enhance.mjs): two quick
    // actions that run at once on what the card shows, and Writing tools…,
    // the picker, for every tool and scope. The box is saved first, so the
    // agent reads the notes as the file holds them, and the answer is HELD
    // for review (#907): the review opens over the card, and nothing lands
    // until it is applied.
    //
    // Rewrite follows the box: with words selected it rewrites only them
    // (and says so, on the button and while it runs); per build, with none
    // selected, only the build's part; otherwise the slide's notes.
    // Match slide always reads the whole slide's notes against the slide.
    if (ctx.editAgents.length) {
      const agent = ctx.editAgents.find((a) => a.name === ctx.preferredAgent) ?? ctx.editAgents[0];
      const rewrites = document.createElement('div');
      rewrites.className = 'notes-rewrites';
      const sends = 'The box is saved first; what comes back is reviewed before it lands. '
        + `The notes are sent to ${agent.label}, which may pass them to its provider.`;
      const quick = (cls, text, tip) => {
        const b = button(`notes-quick ${cls}`, '', tip);
        const label = Object.assign(document.createElement('span'), { className: 'notes-quick-label', textContent: text });
        b.append(aiIcon(), label);
        return { b, label };
      };
      const rewrite = quick('notes-rewrite', 'Rewrite', '');
      const match = quick('notes-match-slide', 'Match slide', '');
      const btn = button('notes-writing', 'Writing tools…',
        `every writing tool, and which slides it runs on: ${agent.label} rewrites the notes (or the slide's text). ${sends}`);
      // what the box is rewriting while a run goes: the selection's words, or the build
      const running = Object.assign(document.createElement('span'), { className: 'notes-running', hidden: true });
      const syncQuick = () => {
        const p = notesPassage?.();
        const busy = !running.hidden;
        rewrite.label.textContent = p?.scope === 'selection' ? 'Rewrite selection' : 'Rewrite';
        rewrite.b.title = `${p?.scope === 'selection' ? 'rewrites only the selected words, the notes around them as they are'
          : p?.scope === 'build' ? `rewrites ${partLabel(shown.part, shown.count)} only, the rest of the slide's notes as they are`
            : 'rewrites this slide\'s notes'}: the same meaning, said more clearly. ${sends}`;
        match.b.title = `rewords this slide's notes to agree with what the slide shows: its terms, names, numbers and order. `
          + `Always the whole slide's notes${p ? ', whatever is selected or shown' : ''}. ${sends}`;
        rewrite.b.disabled = match.b.disabled = busy;
      };
      const firstSave = async () => {
        if (ta.value !== loaded) await save();
        return ta.value === loaded;   // a save that failed said so
      };
      rewrite.b.addEventListener('click', async () => {
        const p = notesPassage?.();
        if (!(await firstSave())) return;
        // the selection stays lit while the box has the focus, and the mark says what is being rewritten
        if (p?.scope === 'selection') { ta.focus(); ta.setSelectionRange(p.at, p.at + p.length); }
        await ctx.enhanceScript(p ? p.scope : 'slide', { kind: 'rewrite', passage: p });
        // started (not refused, nor another run's): the mark says what is being rewritten until it ends
        if (p && ctx.enhanceRun?.passage === p) {
          running.textContent = `rewriting ${p.scope === 'selection' ? `the selection: ${p.flavor}` : partLabel(shown.part, shown.count)}…`;
          running.hidden = false;
          syncQuick();
        }
      });
      match.b.addEventListener('click', async () => {
        if (await firstSave()) ctx.enhanceScript('slide', { kind: 'match-slide' });
      });
      btn.addEventListener('click', () => ctx.openWriting({ before: firstSave }));
      const onRunEnd = () => { running.hidden = true; syncQuick(); };
      ctx.enhanceEnded.add(onRunEnd);
      unmountQuick = () => { ctx.enhanceEnded.delete(onRunEnd); document.removeEventListener('selectionchange', syncQuick); };
      // the label follows the selection as it is made
      document.addEventListener('selectionchange', syncQuick);
      for (const ev of ['select', 'input', 'keyup', 'mouseup']) ta.addEventListener(ev, syncQuick);
      const sep = Object.assign(document.createElement('span'), { className: 'notes-sep', textContent: '·' });
      rewrites.append(rewrite.b, match.b, sep, btn, running);
      actions.appendChild(rewrites);
      syncQuickView = syncQuick;
      syncQuick();
    }
    // what the box shows above it, what can be done with it below, the keys at the foot
    card.append(tools, ta, diffEl, actions, notesDock.foot(`saves itself · ${SAVE_CHORD_HINT} saves now · Esc closes`, 'ed-foot'));
    const unmountCard = mountTypingCard(el, notesDock);
    unmountEditor = () => { unmountCard(); unmountLeaving(); unmountQuick(); notesPassage = null; };
    setTimeout(() => ta.focus(), 0);
  }
  return {
    reopenNotes,
    get editEl() { return editEl; },
    get notesSave() { return notesSave; },
    get notesRefresh() { return notesRefresh; },
    patchNotes,
    notesQuiet,
    notesQuietLabel,
    cycleNotesQuiet,
    get notesPassage() { return notesPassage; },
    get notesReadOnly() { return notesReadOnly; },
    notesDock,
    notesClosed,
    editNotesFor,
    toggleEditor,
  };
}
