// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Review comments — SPEC REVIEW.
//
// A reviewer's remarks on a deck, anchored to slides, stored in
// `<deck>.review.jsonl` beside it (cli/review-store.mjs) and carried by git.
//
// This file is the browser half, and it is two things that do not know about
// each other: a pure anchor resolver (below, unit-tested with no DOM) and the
// overlay that shows what it resolved.
//
// NOT "annotations". That word is taken in this codebase, and taken by the
// deliberate opposite: ink (src/core/annotate.js) is cleared on every slide
// change and never persisted, because it belongs to the moment somebody is
// talking. A review comment belongs to a different actor at a different time —
// somebody reading the deck before the talk, writing to its author — so it
// persists, and the two must not be confused in the vocabulary either.

// `closeOnBackdrop` is for the COMPOSE card only. The comments panel is
// deliberately click-through — it sits beside the slide and must not eat a
// click meant for the deck — but a card you are typing into is a dialog, and
// clicking away from one closes it everywhere else in this codebase.
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { mountOverlay, isImeKey, closeOnBackdrop, selectInList } from './overlay.js';
import { createDock } from './dock.js';
import { holdDraft } from './drafts.js';
import { readJson, writeJson } from './prefs.js';
// The anchor lives in tools/ because the CLI needs it too and src/ is not in
// the published package. Re-exported here so a browser-side caller has one
// place to look, and inlined by esbuild like any other import.
export {
  fingerprint, resolveAnchor, VERDICT_NOTE, indexSlides, foldReview,
} from '../../shared/review-anchor.mjs';
import {
  resolveAnchor, VERDICT_NOTE, indexSlides, foldReview,
} from '../../shared/review-anchor.mjs';
import { deckFetch } from './session.js';
import { TOAST } from './durations.js';

// ── anchoring ─────────────────────────────────────────────────────────────
//
// A slide has NO stable identity. `locateSlide` (tools/deck-html.mjs) is
// `parts[2 * n]` over a string split on `<section`, and `data-slide-index` is
// written by the engine from array position at every load. So a comment stored
// as `{ slide: 12 }` re-attaches to whatever is twelfth after somebody inserts
// a slide at 3 — silently, and pointing at prose that never said the thing the
// comment is about.
//
// A comment therefore records three facts, and resolution walks them in
// descending order of confidence, REPORTING which one answered. That last part
// is the point: the same three-valued honesty the ingredients label uses, where
// "unchecked is its own answer and never a pass".

// ── the overlay (M) ───────────────────────────────────────────────────────
//
// ONE overlay, and what it can do depends on which server answered — because a
// reviewer wants to read what others said before adding to it, and an author
// wants to read the same list. Splitting them into two overlays would have made
// the common half twice.
//
//   a no-trust mode  → your comments go to it, and `comments submit` can push them
//   an edit server → the same file, plus every review branch waiting on the
//                      remote, and a reviewer's comment can be marked done here
//   neither          → the list still reads, and says where comments come from
//
// M reads (grouped by who said it), and the panel can write too: a box at its
// FOOT, pinned there while the list scrolls, for the slide on screen — so a
// docked panel is a place to walk the deck and leave comments without opening
// anything else. At the foot, not the top: the composer once sat above the
// list, which put a text box over twenty comments you were trying to read.
// ⇧M still opens a card of its own when the panel is closed (with what is
// already said about the slide); with the panel open it goes to the box.
//
// Rows are built as NODES, never innerHTML. A comment is somebody else's text
// arriving over git — the same reasoning the history overlay records for commit
// subjects, and here the text has travelled further.

export function createReview({
  root, params, overlays, instance, runtime, toast, debugLog,
  sections = () => [], titleOf, bodyOf, editBase = () => null, editReady = () => Promise.resolve(),
}) {
  let el = null;
  let rows = [];
  let sel = 0;
  let armedSubmit = false; // S pressed once — the next S pushes the review
  let armedAnchor = null;  // the comment id a second A would move to this slide
  let armedDelete = null;  // the comment id a second ⌫ would delete
  let incomingNow = [];    // every listed review, done ones included — T's targets
  let context = null;      // {id, data} — an orphan's "what it said", unfolded
  let probed = null;       // the no-trust mode's base, '' for same-origin, null for none
  let engaged = false;     // last surface the user touched: the panel, or the deck
  // …and said on the panel: R, S, A and D act on comments only while it has
  // the keyboard, and nothing showed when that was (PRESENTING_EDITING)
  const setEngaged = (on) => { engaged = on; el?.classList.toggle('dl-has-keys', on && !dock.isFloat()); };
  let onResize = null;     // the viewport listener that re-sizes the gutter
  let onSurface = null;    // pointerdown/focusin router for `engaged`
  let writable = false;    // can anything here take a comment? asked on open
  let draft = null;        // the panel's composer, kept across renders AND closes
  let followsSlides = false;

  // Where the panel sits — float, or docked to an edge so the slide you are
  // commenting on stays in view and navigable. The mechanism is shared with the
  // sources panel (dock.js); the key names this deck AND this panel, so docking
  // one does not move the other.
  // D hides what is done — yours resolved, a reviewer's marked — and shows it
  // again. This browser's choice, per deck, like the dock: a filter on the
  // view, never on the file.
  const HIDE_KEY = 'decklight-review-hide-done:' + location.pathname;
  let hideDone = readJson(HIDE_KEY, false) === true;
  const hiddenLine = (n) => el_('div', 'rv-skipped', `${n} done hidden · D shows them`);
  const dock = createDock({
    root,
    reflow: () => runtime.reflow?.(),
    getEl: () => el,
    closeLabel: 'close (M)',
    name: 'Comments',
    open: () => { if (!el) open(); },
    close: () => { if (el) close(); },
  });

  const slidesNow = () => indexSlides(sections(), { titleOf, bodyOf });

  /**
   * Is a no-trust mode answering? Asked once, lazily.
   *
   * Its own fetch of the one probe rather than editmode's: a deck that never
   * reviews should not pay for the possibility, so this is asked the first
   * time M or ⇧M is pressed, and the answer's `review` block is what matters.
   */
  async function reviewBase() {
    if (probed !== null) return probed || (probed === '' ? '' : null);
    // The edit server answers the review routes too now (a review can be
    // left in write mode), but under it the overlay is still the OWNER's:
    // what is waiting, and resolving it. The reviewer's shape is the
    // no-trust mode's.
    await editReady();
    if (editBase() != null) { probed = false; return null; }
    try {
      const r = await deckFetch(EDIT_ROUTES.getPing.path);
      const j = r.ok ? await r.json() : null;
      probed = j?.ok && j.review ? '' : false;
    } catch { probed = false; }
    return probed === false ? null : probed;
  }

  async function load({ incoming = true } = {}) {
    const base = await reviewBase();
    const from = `${base !== null ? base : (editBase() ?? '')}${EDIT_ROUTES.getReviewComments.path}`;
    if (base === null && editBase() == null) return { records: [], skipped: 0, can: 'none' };
    try {
      const r = await deckFetch(from);
      const j = await r.json();
      if (!j?.ok) throw new Error(j?.error || 'unreadable');
      const state = { records: j.records ?? [], skipped: j.skipped ?? 0, can: base !== null ? 'comment' : 'resolve' };
      // The author also hears what reviews are WAITING on the remote — rows
      // the server reads on demand, behind this very keypress, and remembers
      // for a minute. A reviewer's overlay has no edit server and skips it.
      if (state.can === 'resolve' && incoming) {
        try {
          const ir = await deckFetch(`${editBase() ?? ''}${EDIT_ROUTES.getReviewIncoming.path}`);
          const ij = await ir.json();
          if (ij?.ok) state.incoming = ij;
        } catch { /* the section simply is not there */ }
      }
      return state;
    } catch (e) {
      debugLog('review', `could not read comments: ${String(e.message || e)}`);
      return { records: [], skipped: 0, can: 'none', error: String(e.message || e) };
    }
  }

  const el_ = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;   // never innerHTML — see above
    return n;
  };
  const who = (r) => (r.by ? r.by.replace(/\s*<[^>]*>$/, '') : 'someone');

  /**
   * One comment as a row — the same anatomy for a local comment and an
   * incoming one, because they are the same thing at different distances.
   * Registers the row for arrow/⏎ selection and returns the node.
   */
  function commentRow(c, slides, { branch = null, done = false } = {}) {
    const anchor = resolveAnchor(c, slides);
    // `rv-done` strikes the row through: the review it belongs to is finished
    // with. Still rendered, still jumpable — a done review is kept so it can be
    // un-done, and so its comments stay readable after the fact.
    const row = el_('div', `rv-row${c.resolved ? ' rv-resolved' : ''}${branch ? ' rv-inc' : ''}${done ? ' rv-done' : ''}`);
    row.setAttribute('role', 'option');
    row.dataset.id = c.id;
    const head = el_('div', 'rv-head');
    head.append(el_('span', 'rv-slide', anchor.slide ? `slide ${anchor.slide}` : 'slide gone'));
    head.append(el_('span', 'rv-who', who(c)));
    // WHICH VERSION this was written against. The anchor answers whether the
    // SLIDE is still the slide; this answers which deck they were reading,
    // and neither implies the other — a slide can be untouched in a deck that
    // has moved a long way since somebody looked at it.
    if (c.deck) head.append(el_('span', 'rv-at', `@${c.deck}`));
    if (anchor.movedFrom) head.append(el_('span', 'rv-moved', `was ${anchor.movedFrom}`));
    if (c.resolved) head.append(el_('span', 'rv-tick', '✓'));
    row.append(head);
    row.append(el_('div', 'rv-body', c.body ?? ''));
    const note = VERDICT_NOTE[anchor.verdict];
    if (note) row.append(el_('div', 'rv-note', `⚠ ${note}`));
    // An orphan, unfolded: what the slide SAID when the comment was written.
    // The objection back under the prose it was about — most orphans dissolve
    // right here, into a resolve.
    if (context?.id === c.id) {
      const d = context.data;
      row.append(el_('div', 'rv-then', d.known
        ? `what it said — slide ${d.slide}${d.title ? ` · ${d.title}` : ''}${d.deck ? ` · @${d.deck}` : ''}:\n${d.text || '(nothing)'}`
        : `cannot show what it said — ${d.why}`));
    }
    if (armedAnchor === c.id) {
      row.append(el_('div', 'rv-arm',
        `move this comment to slide ${instance.state.slide} (the one on screen)? A again to confirm · Esc backs out`));
    }
    if (armedDelete === c.id) {
      row.append(el_('div', 'rv-arm', 'delete this comment? ⌫ again to confirm · Esc backs out'));
    }
    const entry = { id: c.id, slide: anchor.slide, node: row, resolved: !!c.resolved, branch, done };
    row.addEventListener('click', () => { select(rows.indexOf(entry)); jump(); });
    rows.push(entry);
    return row;
  }

  function render(state) {
    // The comment the cursor was on, by id. Rows are rebuilt from scratch on
    // every render and they MOVE: marking one done sinks it below the open ones
    // in its group, so an index-based restore quietly lands you on a different
    // comment — and R, pressed twice to toggle, would mark a second one instead
    // of un-marking the first.
    const wasOn = rows[sel]?.id ?? null;
    const card = el.querySelector('.narr-card');
    // The composer is the same node every render, so what is typed survives a
    // repaint — but a node taken out of the document loses focus, so a caret
    // that was in it is put back where it was.
    const typing = draft && document.activeElement === draft.input;
    const caret = typing ? [draft.input.selectionStart, draft.input.selectionEnd] : null;
    card.replaceChildren();
    const slides = slidesNow();
    const here = instance.state.slide;
    rows = [];
    // Every review the server listed, done ones included — `state` says whether
    // anything is WAITING (the nag), not what exists. Filtering by it here left
    // T unable to reopen the review it had just marked done: the list it reads
    // the current mark from had gone empty.
    incomingNow = state.incoming?.reviews ?? [];

    const head = el_('div', 'narr-head');
    // how many are still asking something: yours, and what reviewers sent
    const mine = foldReview(state.records);
    const sent = (state.incoming?.reviews ?? []).flatMap((v) => {
      const doneIds = new Set(v.doneIds ?? []);
      return foldReview(v.records ?? []).filter((c) => !c.resolved).map((c) => doneIds.has(c.id));
    });
    const openN = mine.filter((c) => !c.resolved).length + sent.filter((d) => !d).length;
    const doneN = mine.length + sent.length - openN;
    head.append(el_('span', 'rv-heading dk-title', mine.length + sent.length
      ? `${openN} open${doneN ? ` · ${doneN} done` : ''}`
      : 'none yet'));
    head.append(dock.controls(close));
    dock.wireHeader(head);
    card.append(head);

    // What reviewers have SENT — above your own, because it is the thing you do
    // not already know. Not a count and a git command: the COMMENTS themselves,
    // anchored against the deck as it is now and walkable like any others.
    //
    // GROUPED BY SOURCE, one heading per review branch (and one below for your
    // own), because "who said this" is the first thing you want when four
    // people have read the same deck — and because doneness is per comment now,
    // a half-finished review has to show which half.
    //
    // NOTHING IS COPIED. A reviewer's comments stay on their branch; R marks one
    // done in this clone's git config. (The merge/PR path still works for anyone
    // who wants the records; it is simply not what this overlay does.)
    if (state.incoming) {
      const inc = state.incoming;
      // Rendered whenever there ARE reviews, not only when something is
      // waiting: `state` answers "should this nag?" and goes to 'none' once
      // everything is marked — but a done comment has to stay on screen,
      // struck through, or there is no way to un-mark it.
      if (inc.reviews?.length) {
        const boxI = el_('div', 'rv-incoming');
        // Reviews still to read first, the ones you are finished with after —
        // an inbox sorts that way.
        const ordered = [...inc.reviews].sort((a, b) => Number(a.done) - Number(b.done));
        for (const v of ordered) {
          const doneIds = new Set(v.doneIds ?? []);
          const open = foldReview(v.records ?? []).filter((c) => !c.resolved);
          const left = open.filter((c) => !doneIds.has(c.id)).length;
          boxI.append(el_('div', `rv-src${v.done ? ' rv-done' : ''}`, v.done
            ? `✓ ${v.who} — all ${open.length} done · ${v.branch}`
            : `↓ ${v.who} — ${left} of ${open.length} left · ${v.branch}`));
          // Open first, done struck through below them: the mark is reversible,
          // so a finished comment is moved out of the way rather than hidden —
          // unless D asked for exactly that, and then a line says how many.
          const inOrder = [...open].sort((a, b) => Number(doneIds.has(a.id)) - Number(doneIds.has(b.id)));
          for (const c of inOrder) {
            if (hideDone && doneIds.has(c.id)) continue;
            boxI.append(commentRow(c, slides, { branch: v.branch, done: doneIds.has(c.id) }));
          }
          const hid = hideDone ? open.length - left : 0;
          if (hid) boxI.append(hiddenLine(hid));
        }
        card.append(boxI);
      } else if (inc.state && !['ok', 'none', 'no-repo', 'untracked', 'no-remote', 'suppressed'].includes(inc.state)) {
        // a FAILED check is said out loud — never rendered as "none waiting"
        card.append(el_('div', 'rv-inc-how', `incoming reviews: not checked — ${inc.state}`));
      }
    }

    const list = el_('div', 'rv-list');
    list.setAttribute('role', 'listbox');
    const comments = foldReview(state.records);
    if (state.error) {
      list.append(el_('div', 'rv-none', `could not read the comments — ${state.error}`));
    } else if (!comments.length) {
      list.append(el_('div', 'rv-none', state.can === 'none'
        ? 'no comments, and nothing here can take one — open the deck with decklight to leave one'
        : 'no comments yet'));
    }
    if (state.skipped) {
      list.append(el_('div', 'rv-skipped', `${state.skipped} line(s) could not be read and were skipped`));
    }

    // Its own heading, so the grouping reads the same way all the way down: a
    // reviewer's branch, then another's, then this — the comments that are in
    // the deck's own sidecar. Only when there is an incoming section to tell it
    // apart FROM; on a deck nobody has reviewed, one heading over one list is
    // furniture.
    if (state.incoming?.reviews?.length && comments.length) {
      const openLocal = comments.filter((c) => !c.resolved).length;
      list.append(el_('div', 'rv-src', openLocal
        ? `✎ your comments — ${openLocal} of ${comments.length} left`
        : `✓ your comments — all ${comments.length} done`));
    }
    // Open first, then resolved — the ones still asking something are the ones
    // somebody has to do something about. Resolved IS done here: your own
    // comments already had a way to be finished with, and a second state beside
    // it would be two names for one thing.
    const order = [...comments].sort((a, b) => Number(!!a.resolved) - Number(!!b.resolved));
    for (const c of order) if (!(hideDone && c.resolved)) list.append(commentRow(c, slides));
    const hid = hideDone ? comments.filter((c) => c.resolved).length : 0;
    if (hid) list.append(hiddenLine(hid));
    card.append(list);

    // The way out of the room. A review that stays on the reviewer's laptop is
    // a review that did not happen — so the door to sending it lives in the
    // same overlay the comments were written in.
    if (state.can === 'comment') {
      const row = el_('div', `rv-submit${armedSubmit ? ' rv-arm' : ''}`, armedSubmit
        ? 'push this review to the author? S again to confirm · Esc backs out'
        : 'S sends this review to the author (a review/… branch on the remote)');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      row.addEventListener('click', () => submitAll());
      card.append(row);
    }

    card.append(dock.foot(state.can === 'resolve'
      ? (incomingNow.length
        ? '⏎ jumps · R marks one done, again reopens it · D hides done · A moves here · ⌫ deletes yours · ⇧M writes · Esc closes'
        : '⏎ jumps (on a gone slide: shows what it said) · R marks one done, again reopens it · D hides done · A moves here · ⌫ deletes yours · ⇧M writes · Esc closes')
      : state.can === 'comment'
        ? '⏎ jumps to the slide · ⇧M writes · ⌫ deletes yours · S submits the review · Esc closes'
        : '⏎ jumps to the slide · Esc closes', 'rec-hint'));
    // Last, so it is the card's foot — where the sticky pin holds it while the
    // list scrolls above.
    if (writable) {
      card.append(composer());
      if (typing) { draft.input.focus(); draft.input.setSelectionRange(...caret); }
    }
    const back = wasOn === null ? -1 : rows.findIndex((r) => r.id === wasOn);
    select(back >= 0 ? back : Math.min(sel, Math.max(0, rows.length - 1)));
    // The card's height just changed; a floating one re-clamps into view.
    dock.placeCard();
  }

  function select(i) {
    if (!rows.length) return;
    sel = selectInList(rows.map((r) => r.node), i, 'rv-sel');
  }

  /**
   * The panel's composer: a comment on the slide ON SCREEN, whichever that is
   * when you post. Docked, you walk the deck beside the panel, and the line
   * above the box follows you — the thing it names is the thing ⌘⏎ anchors to.
   */
  function paintOn() {
    if (!draft) return;
    const here = instance.state.slide;
    const title = slidesNow()[here - 1]?.title;
    draft.on.textContent = `on slide ${here}${title ? ` · ${title}` : ''}`;
  }
  function composer() {
    if (!draft) {
      const box = el_('div', 'rv-compose');
      const on = el_('div', 'rv-on');
      const input = el_('textarea', 'narr-input rv-input');
      input.placeholder = 'leave a comment on this slide…';
      input.rows = 2;
      input.setAttribute('aria-label', 'Leave a comment on the slide on screen');
      const send = el_('div', 'narr-row narr-sel rv-send', 'Leave this comment');
      send.setAttribute('role', 'button');
      send.tabIndex = 0;
      const post = async () => {
        const text = input.value;
        if (!text.trim()) { input.focus(); return; }
        const here = instance.state.slide;
        input.value = '';
        // put the words back if they did not land — and only if nothing new
        // has been typed over them in the meantime
        if (!(await submit(text, here, slidesNow()[here - 1])) && !input.value) input.value = text;
      };
      send.addEventListener('click', post);
      input.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        // ⌘/⌃⏎ posts, as in the ⇧M card; a bare ⏎ is a newline. Esc closes the
        // panel from here, like every panel: the draft is this same node,
        // kept across closes, so it is there when M opens it again.
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); post(); }
        else if (e.key === 'Escape') { e.preventDefault(); close(); }
        e.stopPropagation();         // the deck must not advance while somebody types
      });
      box.append(on, input, send);
      draft = { box, on, input };
      // kept across closes, and so across nothing else: the reload waits for it (drafts.js)
      holdDraft(() => (input.value.trim() ? 'your comment in the review panel' : null));
    }
    paintOn();
    return draft.box;
  }
  /** ⇧M with the panel up: into the box, and the panel owns the keyboard. */
  function focusDraft() {
    if (!draft?.box.isConnected) return false;
    setEngaged(true);
    draft.input.focus();
    return true;
  }
  function jump() {
    const r = rows[sel];
    if (!r) return;
    // An orphan has nowhere to jump TO — so ⏎ shows where it pointed: the
    // slide's content at the commit the comment was written against.
    if (!r.slide) { toggleContext(r); return; }
    instance.goto(r.slide, 0, { force: true });
    // The panel STAYS. Closing was right when this was a modal covering the
    // deck — the only way to see the slide you had just jumped to was to get
    // the overlay out of the way. Beside the slide that reasoning inverts:
    // walking a review is jump, read, jump, and a panel that dismissed itself
    // on the first comment made you press M again for every one after it.
    //
    // Nothing more to do here: `force: true` means goto always emits `slide`,
    // and the subscription open() holds moves the compose target — one path for
    // "the deck went somewhere", whether it was an arrow key or this jump.
  }

  /** Unfold (or fold) an orphan's "what it said", from the edit server. */
  async function toggleContext(r) {
    if (context?.id === r.id) { context = null; render(await load()); return; }
    const base = editBase();
    if (base == null) { toast('only the edit server can look that far back'); return; }
    try {
      const res = await deckFetch(`${base}${EDIT_ROUTES.getReviewAt.path}?id=${encodeURIComponent(r.id)}`);
      const j = await res.json();
      if (!j?.ok) throw new Error(j?.error || `HTTP ${res.status}`);
      context = { id: r.id, data: j };
    } catch (e) {
      context = { id: r.id, data: { known: false, why: String(e.message || e) } };
    }
    render(await load());
  }

  /**
   * A — move the selected comment to the slide ON SCREEN, armed then
   * confirmed. The reconciliation for a slide deleted or rewritten past what
   * fingerprint + title can find: an append-only `anchor` op, so the
   * reviewer's original line is never edited and a union merge stays safe.
   */
  async function anchorHere() {
    const r = rows[sel];
    if (!r || r.resolved) return;
    const base = editBase();
    if (base == null) return;
    if (armedAnchor !== r.id) { armedAnchor = r.id; armedDelete = null; render(await load()); return; }
    armedAnchor = null;
    // Same as resolve: a comment on a review branch is not ours to move.
    if (r.branch) { toast('this comment is on a review branch — only your own comments can be moved'); return; }
    const here = instance.state.slide;
    const at = slidesNow()[here - 1];
    try {
      const res = await deckFetch(`${base}${EDIT_ROUTES.postReviewComments.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op: 'anchor', re: r.id, slide: here, title: at?.title, fp: at?.fp }),
      });
      if (!(await res.json())?.ok) throw new Error('refused');
      toast(`moved to slide ${here}`);
      context = null;
    } catch (e) { toast(`could not move that — ${String(e.message || e)}`); }
    render(await load());
  }

  /**
   * ⌫ — delete the selected comment of your own, armed then confirmed: an
   * appended `{op:"delete", re}` that folds the comment out of every view
   * while its line stays in the file. Confirmed because, unlike a resolve,
   * this append has no key that takes it back. A reviewer's comment is not
   * ours to delete, as it is not ours to move.
   */
  async function deleteOwn() {
    const r = rows[sel];
    if (!r) return;
    // Whichever server is here takes it, as a new comment goes: the reviewer's
    // own are deleted through the no-trust server, the author's through theirs.
    const rbase = await reviewBase();
    const base = rbase !== null ? rbase : editBase();
    if (base == null) return;
    if (r.branch) { toast('this comment is on a review branch — only your own comments can be deleted'); return; }
    if (armedDelete !== r.id) { armedDelete = r.id; armedAnchor = null; render(await load()); return; }
    armedDelete = null;
    try {
      const res = await deckFetch(`${base}${EDIT_ROUTES.postReviewComments.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op: 'delete', re: r.id }),
      });
      if (!(await res.json())?.ok) throw new Error('refused');
      toast('deleted');
      debugLog('review', `${r.id} deleted`);
      context = null;
    } catch (e) { toast(`could not delete that — ${String(e.message || e)}`); }
    render(await load());
  }

  async function submit(text, slide, anchor) {
    const body = String(text ?? '').trim();
    if (!body) return false;
    // Whichever server is here takes it. A reviewer's goes to the review
    // server; an author's to their own — same file, same append-only rule, same
    // record shape (the two servers share `reviewRecord`, so a union merge of
    // both never meets two shapes of the same thing).
    const rbase = await reviewBase();
    const where = rbase !== null
      ? { url: `${rbase}${EDIT_ROUTES.getReviewComments.path}`, mine: false }
      : editBase() != null ? { url: `${editBase()}${EDIT_ROUTES.getReviewComments.path}`, mine: true } : null;
    if (!where) return false;
    try {
      const r = await deckFetch(where.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ slide, title: anchor?.title, fp: anchor?.fp, body }),
      });
      const j = await r.json();
      if (!j?.ok) throw new Error(j?.error || `HTTP ${r.status}`);
      toast(`comment left on slide ${slide}`);
      debugLog('review', `comment ${j.id} on slide ${slide}`);
      // …and repaint the list only if it is up. ⇧M can post with M closed,
      // and `render` reads `el` — this used to be reachable only from inside
      // the list, which is exactly the assumption that stops being true.
      if (el) render(await load());
      return true;
    } catch (e) {
      toast(`could not leave that comment — ${String(e.message || e)}`);
      return false;
    }
  }

  /**
   * R — one comment, finished with. What that MEANS depends on whose it is,
   * and the difference is ownership rather than taste:
   *
   *   yours          an append-only `resolve` record in the deck's own sidecar,
   *                  and R again an append-only `reopen`. Both travel, so the
   *                  reviewer can see you dealt with their point, or took that
   *                  back; the latest wins in the fold. The log only grows,
   *                  but a resolve is one keypress from reopened, so it fires
   *                  immediately: an arm protects you from a write you cannot
   *                  take back, and this is not one.
   *
   *   a reviewer's   their comments live on their branch, which is not ours to
   *                  write. The same record, in THIS deck's sidecar, naming
   *                  their id: the server folds the two together, and after
   *                  a pull the reviewer sees the tick. Immediate for the
   *                  same reason.
   */
  async function resolve() {
    const r = rows[sel];
    if (!r) return;
    const base = editBase();
    if (base == null) return;
    // Yours or a reviewer's: resolve, or reopen a resolved one — each an
    // appended record in THIS deck's sidecar that travels, and the latest
    // wins. A reviewer's comment lives on their branch, which is not ours to
    // write, so the record names their id from here, and the server folds
    // the two together; after a pull the reviewer sees the tick. No arm: a
    // resolve can be taken back with the same key, so there is nothing a
    // two-step would protect.
    const op = (r.branch ? r.done : r.resolved) ? 'reopen' : 'resolve';
    try {
      const res = await deckFetch(`${base}${EDIT_ROUTES.postReviewComments.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op, re: r.id }),
      });
      if (!(await res.json())?.ok) throw new Error('refused');
      toast(op === 'resolve' ? (r.branch ? 'done' : 'resolved') : 'reopened');
      debugLog('review', `${r.branch ? `${r.branch} ` : ''}${r.id} ${op === 'resolve' ? 'resolved' : 'reopened'}`);
    } catch (e) { toast(`could not ${op} that — ${String(e.message || e)}`); }
    render(await load());
  }

  /** Push the review — armed, then confirmed, then the SERVER does the git. */
  async function submitAll() {
    const base = await reviewBase();
    if (base === null) { toast('nothing here can submit — open the deck with decklight <deck> --no-trust'); return; }
    if (!armedSubmit) { armedSubmit = true; render(await load()); return; }
    armedSubmit = false;
    try {
      const r = await deckFetch(`${base}${EDIT_ROUTES.postReviewSubmit.path}`, { method: 'POST' });
      const j = await r.json();
      if (!j?.ok) throw new Error(j?.error || `HTTP ${r.status}`);
      toast(`review pushed → ${j.branch}`);
      debugLog('review', `submitted ${j.comments} comment(s) to ${j.branch}`);
    } catch (e) {
      // The server's refusal carries the way forward (no remote, nothing to
      // send) — the toast is where the reviewer is looking.
      toast(`could not submit — ${String(e.message || e)}`);
    }
    render(await load());
  }

  /**
   * ⇧M — say something about the slide on screen.
   *
   * Its own overlay, and its own key, because reading and writing are different
   * moments. The composer used to live at the top of the list, which put a text
   * box above twenty comments you were trying to read, and — worse — only
   * appeared when a `decklight <deck> --no-trust` server answered. An author leaving
   * themselves a note had to start a second server on a second port, in a mode
   * that would not let them edit the slide they were commenting on.
   *
   * WHAT IS ALREADY SAID about this slide rides along, because the thing you
   * most want to know before adding a comment is whether somebody has already made the
   * point. Everyone's: your own sidecar and every review branch, the same
   * grouping M uses, filtered to this slide.
   */
  let composeEl = null;
  // A comment typed and not left outlives the card (PRESENTING_EDITING): Esc
  // or a click outside keeps it, and ⇧M on that slide opens the card on it
  // again. The reload waits for it, open or kept (drafts.js).
  let composeText = () => null;     // the open card's { slide, text }
  let composeKept = null;           // …kept when it closed unsent
  holdDraft(() => {
    const d = composeEl ? composeText() : composeKept;
    return d?.text.trim() ? `your comment on slide ${d.slide}` : null;
  });
  function closeCompose() {
    const d = composeEl ? composeText() : null;
    if (d?.text.trim()) {
      composeKept = d;
      toast(`your comment on slide ${d.slide} is kept: ⇧M there opens it again`, TOAST.normal);
    }
    composeText = () => null;
    composeEl?.remove(); composeEl = null;
  }
  async function openCompose() {
    if (composeEl) return closeCompose();
    // The panel is up and can write: its own box is the place, not a second card
    if (el && focusDraft()) return;
    const base = await reviewBase();
    const author = editBase();
    if (base === null && author == null) {
      toast('nothing here can take a comment — open the deck with decklight <deck>');
      return;
    }
    overlays.opening();
    close();                       // one review surface at a time
    const here = instance.state.slide;
    composeEl = document.createElement('div');
    composeEl.className = 'decklight-narr decklight-compose';
    composeEl.innerHTML = '<div class="narr-card" role="dialog" aria-label="Leave a comment"></div>';
    closeOnBackdrop(composeEl, closeCompose);
    mountOverlay(root, composeEl, { initial: 'textarea, input' });
    const card = composeEl.querySelector('.narr-card');
    const slides = slidesNow();

    card.append(el_('div', 'narr-head', 'leave a comment'));
    card.append(el_('div', 'rv-on', `on slide ${here}${slides[here - 1]?.title ? ` · ${slides[here - 1].title}` : ''}`));
    const input = el_('textarea', 'narr-input rv-input');
    input.placeholder = 'what you want remembered about this slide…';
    input.rows = 3;
    const send = el_('div', 'narr-row narr-sel rv-send', 'Leave this comment');
    send.setAttribute('role', 'button');
    send.tabIndex = 0;
    const post = async () => {
      if (!input.value.trim()) { input.focus(); return; }
      // left, there is nothing to keep; not left, the words stay kept for another go
      if (await submit(input.value, here, slides[here - 1])) input.value = '';
      closeCompose();
    };
    send.addEventListener('click', post);
    input.addEventListener('keydown', (e) => {
      if (isImeKey(e)) return;
      // ⌘/⌃⏎ posts, which is what every composer in every tool does; a bare ⏎
      // is a newline, because a comment is prose and often more than a line.
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); post(); }
      // the hint says Esc closes, and it has to from here: the deck's key
      // handler never hears a key typed into this box
      if (e.key === 'Escape') { e.preventDefault(); closeCompose(); }
      e.stopPropagation();         // the deck must not advance while somebody types
    });
    card.append(input, send);
    if (composeKept?.slide === here) { input.value = composeKept.text; composeKept = null; }
    composeText = () => ({ slide: here, text: input.value });
    card.append(el_('div', 'rec-hint', '⌘⏎ leaves it · Esc closes, keeping it · M reads them all'));
    setTimeout(() => input.focus(), 0);

    // …and what is already said about THIS slide, so a point is not made twice.
    const said = await load();
    if (!composeEl) return;
    const mine = foldReview(said.records ?? []).filter((c) => !c.resolved
      && resolveAnchor(c, slides).slide === here);
    const theirs = (said.incoming?.reviews ?? []).flatMap((v) => foldReview(v.records ?? [])
      .filter((c) => !c.resolved && resolveAnchor(c, slides).slide === here)
      .map((c) => ({ c, who: v.who })));
    if (!mine.length && !theirs.length) return;
    const already = el_('div', 'rv-already');
    already.append(el_('div', 'rv-src',
      `already on this slide — ${mine.length + theirs.length}`));
    for (const c of mine) already.append(el_('div', 'rv-said', `${who(c)}: ${c.body}`));
    for (const { c, who: w } of theirs) already.append(el_('div', 'rv-said', `${w}: ${c.body}`));
    card.append(already);
  }

  async function open() {
    if (el) return close();
    overlays.opening();
    armedSubmit = false;
    armedAnchor = null;
    armedDelete = null;
    context = null;
    sel = 0;
    el = document.createElement('div');
    el.className = 'decklight-narr decklight-dockable decklight-review';
    el.dataset.dock = dock.mode;
    el.classList.add('dl-editor-region');
    el.setAttribute('role', 'complementary');
    el.setAttribute('aria-label', 'Review comments');
    el.tabIndex = -1;
    el.innerHTML = '<div class="narr-card"></div>';
    root.appendChild(el);
    // Which surface the keyboard belongs to follows the last thing you touched:
    // a click (or focus) inside the panel makes its list keys live; one on the
    // deck hands the arrows back to the slides. It opens with the keyboard,
    // docked or not: M was asking for it, and since every panel opens docked
    // (dock.js) a docked panel that did not would ignore its own keys until
    // clicked. The ring and its "keys here" say which surface has them.
    setEngaged(true);
    onSurface = (e2) => { setEngaged(!!el && el.contains(e2.target)); };
    document.addEventListener('pointerdown', onSurface, true);
    document.addEventListener('focusin', onSurface, true);
    onResize = () => dock.reserveGutter();
    window.addEventListener('resize', onResize);
    dock.reserveGutter();
    render({ records: [], skipped: 0, can: 'none' });
    // The line above the composer names the slide on screen, so it moves with
    // the deck — subscribed once, and a no-op while the panel is closed.
    if (!followsSlides) { followsSlides = true; instance.on('slide', () => { if (el) paintOn(); }); }
    await editReady();
    writable = (await reviewBase()) !== null || editBase() != null;
    if (el) render(await load());
  }
  function close() {
    el?.remove();
    el = null;
    armedSubmit = false;
    armedAnchor = null;
    armedDelete = null;
    context = null;
    setEngaged(false);
    // Hand the stage back this panel's gutter (and only this panel's) and refit.
    dock.release();
    if (onResize) window.removeEventListener('resize', onResize), onResize = null;
    if (onSurface) {
      document.removeEventListener('pointerdown', onSurface, true);
      document.removeEventListener('focusin', onSurface, true);
      onSurface = null;
    }
  }

  // Registered BEFORE the list, so a compose card that is up owns the keyboard
  // while it is: it is the thing you are typing into.
  overlays.register({
    isOpen: () => !!composeEl,
    close: closeCompose,
    keydown(e) {
      if (e.key === 'Escape') { closeCompose(); return true; }
      // everything else belongs to the textarea, which stops its own keys
      return false;
    },
  });
  overlays.register({
    isOpen: () => !!el,
    close,
    panel: true,   // ←/→ move the deck even while you work in it (engine.js)
    // Modal only while you are working IN the panel — then it owns the keyboard
    // like any dialog. When your last touch was the deck it goes transparent, so
    // arrows walk the slides beside it (see the dispatch in engine.js).
    modal: () => engaged,
    keydown(e) {
      const typing = /^(input|textarea)$/i.test(e.target?.tagName ?? '');
      // Esc and M always answer; every other key is the panel's only while it is
      // the engaged surface — otherwise it falls through to the deck.
      if (e.key !== 'Escape' && !(e.key === 'm' || e.key === 'M') && !engaged) return false;
      if (e.key === 'Escape') {
        // Escape backs out of an arm before it closes the overlay — the same
        // two-step every other confirming surface here uses.
        if (armedSubmit || armedAnchor || armedDelete) {
          armedSubmit = false; armedAnchor = null; armedDelete = null;
          load().then((s) => el && render(s));
          return true;
        }
        close();
        return true;
      }
      if (typing) return false;
      switch (e.key) {
        case 'ArrowDown': select(sel + 1); break;
        case 'ArrowUp': select(sel - 1); break;
        case 'Enter': jump(); break;
        case 'r': case 'R': resolve(); break;
        case 's': case 'S': submitAll(); break;
        case 'a': case 'A': anchorHere(); break;
        case 'Backspace': case 'Delete': deleteOwn(); break;
        case 'd': case 'D':
          hideDone = !hideDone;
          writeJson(HIDE_KEY, hideDone);
          debugLog('review', hideDone ? 'done comments hidden' : 'done comments shown');
          load().then((s) => el && render(s));
          break;
        // ⇧M writes, M closes — the same pair the deck's own keys are
        case 'm': case 'M': if (e.shiftKey) { if (!focusDraft()) openCompose(); } else close(); break;
        default: return false;
      }
      return true;
    },
  });

  // `?review` — `decklight <deck> --no-trust` opened this deck, so the reason it did is
  // the first thing that should be on screen.
  if (params?.has?.('review')) setTimeout(() => { if (!overlays.active()) open(); }, 700);

  // `submit` opens the overlay with the send row already armed — the palette's
  // "Submit review…" is a statement of intent, so the only question left is
  // the confirmation.
  return {
    open,
    close,
    isOpen: () => !!el,
    /** ⇧M — say something about the slide on screen. */
    compose: openCompose,
    submit: async () => { if (!el) await open(); armedSubmit = true; if (el) render(await load()); },
    /**
     * `{ open, resolved }` for slide `here`, or null where there is nowhere to
     * read comments from — the inspector's comments row (PRESENTING). This
     * deck's own comments only: what waits on the remote is the panel's to
     * show, and asking for it on every slide change would ask the remote too.
     */
    countFor: async (here) => {
      const said = await load({ incoming: false });
      if (said.can === 'none') return null;
      const slides = slidesNow();
      let open = 0, resolved = 0;
      for (const c of foldReview(said.records ?? [])) {
        if (resolveAnchor(c, slides).slide !== here) continue;
        if (c.resolved) resolved++; else open++;
      }
      return { open, resolved };
    },
  };
}
