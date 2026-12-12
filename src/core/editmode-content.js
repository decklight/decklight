// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The element content editor: one element's HTML, edited in a docked panel
// and saved through the edit server.
//
// A stretch of editmode.js with no banner of its own until it was cut out.

import { holdDraft } from './drafts.js';
import { createDock } from './dock.js';
import { hljs } from '../code/code.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { isImeKey, mountOverlay } from './overlay.js';
import { boundedFetch } from './devmode.js';
import { dedentHtml } from './htmlfmt.js';
import { SAVE_CHORD_HINT } from './undo-chord.js';
import { TOAST } from './durations.js';

/**
 * The HTML editor for one element, its dock, and its overlay registrations.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createContentEditor(ctx) {
  const { closeElementMenu, instance, overlays, root, runtime, selectElementRow, toast, writeFetch } = ctx;
  // "Edit content (HTML)" — the element's raw outerHTML, read fresh from the
  // FILE (never the live DOM: the engine mutates elements in place, so what
  // the player sees is not what a Save should write back over).
  let contentEl = null;
  let contentHold = null;   // the open editor's draft, said to the reload (drafts.js)
  let contentDraft = null;  // the open editor's draft as it stands: { slide, index, text, was }
  // Esc, ×, or another tab taking the slot never throws the draft away
  // (PRESENTING_EDITING): closed with changes, it is KEPT, and opening that
  // element's HTML again puts it back. The reload waits for it meanwhile.
  let keptHtml = null;
  holdDraft(() => (keptHtml ? `the HTML of element ${keptHtml.index} on slide ${keptHtml.slide}` : null));
  let inspectorOpen = null;   // set by the engine: back to the inspector from here
  let contentTarget = null;   // the element on the slide, outlined while its source is open
  let onEditorResize = null;
  // Beside the slide, not over it (#530): the review and sources panels'
  // placement, shared (dock.js). Docked, the slide stays whole and navigable
  // next to the editor — you change a `y=` while looking at the box it moves.
  const editorDock = createDock({
    root,
    reflow: () => runtime.reflow?.(),
    getEl: () => contentEl,
    closeLabel: 'close (esc)',
    // in the slot, so it takes the place of whatever panel was open; not a
    // tab, since it opens on an element and a tab would have nothing to open
    name: 'HTML', tab: false,
    close: () => closeContentEditor(),
  });
  // The editor open when its save reloads the deck is open after it, on the
  // same element (#807): the save remembers where it was, per tab, and the
  // reload reads it back. Closed on purpose, it is forgotten.
  const EDITOR_OPEN_KEY = 'decklight-editor-open:' + location.pathname;
  const forgetEditorOpen = () => { try { sessionStorage.removeItem(EDITOR_OPEN_KEY); } catch { /* no storage */ } };
  function reopenContentEditor() {
    let rec = null;
    try { rec = JSON.parse(sessionStorage.getItem(EDITOR_OPEN_KEY) ?? 'null'); } catch { /* no storage */ }
    forgetEditorOpen();
    // a minute is a save's reload; anything older is a different session
    if (!rec || Date.now() - rec.t > 60000 || contentEl || rec.slide !== instance.state.slide) return;
    const sec = instance._sections[rec.slide - 1];
    if (!sec || !sec.children?.[rec.index]) return;
    openElementContentEditor({ sec, slide: rec.slide, index: rec.index });
  }
  function closeContentEditor() {
    forgetEditorOpen();
    const d = contentDraft?.();
    contentDraft = null;
    if (d && d.was !== null && d.text !== d.was) {
      keptHtml = d;
      toast(`your HTML edit is kept: open element ${d.index}'s HTML on slide ${d.slide} again to finish it`, TOAST.long);
    }
    contentHold?.(); contentHold = null;
    contentEl?.remove(); contentEl = null;
    contentTarget?.classList.remove('dl-editing'); contentTarget = null;
    if (onEditorResize) { window.removeEventListener('resize', onEditorResize); onEditorResize = null; }
    editorDock.release();   // or the stage keeps reflowing around a gutter nothing sits in
  }
  function openElementContentEditor({ sec, slide, index }) {
    contentEl = document.createElement('div');
    contentEl.className = 'decklight-narr decklight-dockable decklight-editor';
    const card = document.createElement('div');
    card.className = 'narr-card';
    const head = document.createElement('div');
    head.className = 'narr-head';
    head.append(Object.assign(document.createElement('span'), {
      className: 'ed-heading dk-title', textContent: `HTML · slide ${slide}, element ${index}`,
    }));
    // back to the inspector on the same element, in the same slot: the two
    // read as tabs of one place (inspector.js offers HTML the other way)
    if (inspectorOpen) {
      const back = document.createElement('button');
      back.type = 'button';
      back.className = 'ins-tab ed-to-inspector';
      back.textContent = '← Inspector';
      back.title = 'back to the inspector, on this element';
      back.addEventListener('click', (e) => { e.stopPropagation(); closeContentEditor(); inspectorOpen(); });
      head.prepend(back);
    }
    head.append(editorDock.controls(closeContentEditor));
    editorDock.wireHeader(head);
    // A textarea cannot render markup, so the highlighting is a <pre> BEHIND a
    // textarea whose own text is transparent — the standard shape, and the only
    // one that keeps a real caret, real selection, real undo and real IME.
    // The two must agree on font, size, line-height, padding, wrapping and
    // tab-size or the layers drift apart mid-line; `.edit-code pre` and
    // `.edit-code textarea` inherit all of it from the same rule for exactly
    // that reason.
    const wrap = document.createElement('div');
    wrap.className = 'edit-code';
    const pre = document.createElement('pre');
    pre.setAttribute('aria-hidden', 'true');   // the textarea is the real control
    const code = document.createElement('code');
    code.className = 'hljs language-xml';
    pre.appendChild(code);
    const ta = document.createElement('textarea');
    ta.className = 'narr-input edit-notes';
    ta.value = 'loading…';
    ta.disabled = true;
    ta.spellcheck = false;
    wrap.append(pre, ta);
    // the source as the file has it, once read: the box differing from it is
    // a draft, and the reload waits for it (drafts.js)
    let sourceWas = null;
    contentHold?.();
    contentHold = holdDraft(() => (sourceWas !== null && ta.value !== sourceWas ? `the HTML of element ${index} on slide ${slide}` : null));
    contentDraft = () => ({ slide, index, text: ta.value, was: sourceWas });

    // The highlighter is the one already bundled for code slides (13 languages,
    // xml aliased to html) — so this costs no bytes. A trailing newline gets a
    // space so the last line still paints; without it the layers disagree by
    // one line at the bottom of the box.
    const repaint = () => {
      code.innerHTML = hljs.highlight(`${ta.value}\n`, { language: 'xml' }).value;
    };
    // The textarea's scrollbar, when it is a classic one, narrows its text by
    // a scrollbar's width; the painted layer has none (overflow hidden), so
    // it pads by the same amount and the two wrap identically. Re-measured
    // whenever the box changes size — a dock, a resize — or the content grows
    // past the fold and the scrollbar appears.
    const syncGutter = () => { pre.style.paddingRight = `${12 + (ta.offsetWidth - ta.clientWidth)}px`; };
    ta.addEventListener('input', () => { repaint(); syncGutter(); });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(syncGutter).observe(ta);
    ta.addEventListener('scroll', () => {
      pre.scrollTop = ta.scrollTop;
      pre.scrollLeft = ta.scrollLeft;
    });
    const save = async () => {
      // what goes is the file's from here, so the reload this save causes is
      // not held for it; a save that fails makes it a draft again
      const was = sourceWas;
      sourceWas = ta.value;
      try {
        try { sessionStorage.setItem(EDITOR_OPEN_KEY, JSON.stringify({ slide, index, t: Date.now() })); } catch { /* no storage: the reload closes it, as before */ }
        const res = await writeFetch(ctx.editBase + EDIT_ROUTES.postElementContent.path, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ slide, index, html: ta.value }),
        });
        if (!res.ok) throw new Error(await res.text());
        toast('element content saved — reloading');
      } catch (e) {
        forgetEditorOpen();   // no reload is coming
        sourceWas = was;
        toast(`save failed${ctx.offline ? ': the edit server is not answering' : `: ${String(e.message || e)}`} — your HTML is still in the box`, TOAST.sentence);
      }
    };
    ta.addEventListener('keydown', (e) => {
      if (isImeKey(e)) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { save(); e.preventDefault(); }
      else if (e.key === 'Escape') { closeContentEditor(); e.preventDefault(); }
      e.stopPropagation();
    });
    const actions = document.createElement('div');
    actions.className = 'tr-actions';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'narr-prev-btn';
    btn.textContent = '💾 save to file';
    btn.addEventListener('click', save);
    actions.appendChild(btn);
    card.append(head, wrap, actions, editorDock.foot(`${SAVE_CHORD_HINT} saves · Esc closes`, 'ed-foot'));
    contentEl.appendChild(card);
    contentEl.classList.add('dl-editor-region');
    mountOverlay(root, contentEl, { modal: () => editorDock.isFloat(), label: 'Edit HTML', initial: 'textarea' });
    // no backdrop to click: a dockable panel dims nothing (the × and Esc close)
    editorDock.reserveGutter();
    onEditorResize = () => editorDock.reserveGutter();
    window.addEventListener('resize', onEditorResize);
    // the element under edit keeps the same outline a double-click edit gets
    contentTarget = index === null ? null : (sec?.children?.[index] ?? null);
    contentTarget?.classList.add('dl-editing');
    (async () => {
      try {
        // Bounded, so a request the browser never sends (every socket to this
        // origin pinned by another tab's live reload) reaches the catch below
        // and its toast, rather than leaving the textarea on `loading…` for good.
        const res = await boundedFetch(`${ctx.editBase}${EDIT_ROUTES.getElementSource.path}?slide=${slide}&index=${index}`);
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.ok) throw new Error(j.error || res.status);
        // Dedented, so the element reads at its own depth rather than at the
        // depth it happened to sit at in the file. Never re-indented: adding a
        // line break between inline elements adds a visible space, and this
        // editor writes straight back over the deck (SPEC `DECK_ANATOMY`).
        ta.value = sourceWas = dedentHtml(j.html);
        // the draft this element's editor was closed on, back where it was
        if (keptHtml && keptHtml.slide === slide && keptHtml.index === index) {
          const stale = keptHtml.was !== sourceWas;
          ta.value = keptHtml.text;
          keptHtml = null;
          toast(stale ? 'your unsaved HTML edit is back, but the element changed since: saving writes your version over it'
            : 'your unsaved HTML edit is back', stale ? 6000 : 2400);
        }
        ta.disabled = false;
        repaint();
        syncGutter();
        ta.focus();
        // At the TOP, caret first: focus() lands after the last character and
        // scrolls to it, which opened a long element at its end (#529).
        ta.setSelectionRange(0, 0);
        ta.scrollTop = 0;
        pre.scrollTop = 0;
      } catch (e) {
        ta.value = '';
        toast(`could not read the element's source: ${String(e.message || e)}`, TOAST.sentence);
      }
    })();
  }

  overlays.register({
    // drawn over whatever opened it (the overview's New slide list sits on the overview): its keys first
    first: true,
    isOpen: () => !!ctx.menuEl,
    close: closeElementMenu,
    transient: true,
    keydown(e) {
      switch (e.key) {
        case 'ArrowDown': selectElementRow(ctx.menuSel + 1, true); break;
        case 'ArrowUp': selectElementRow(ctx.menuSel - 1, true); break;
        case 'Enter': ctx.menuRows[ctx.menuSel]?.run(); break;
        case 'Escape': closeElementMenu(); break;
        default: return false;
      }
      return true;
    },
  });
  overlays.register({
    isOpen: () => !!contentEl,
    close: closeContentEditor,
    panel: true,
    // floating, it is the modal it always was; docked, the deck's keys work
    // whenever the caret is not in the textarea (which stops its own keys)
    modal: () => editorDock.isFloat(),
    keydown: (e) => e.key === 'Escape' && (closeContentEditor(), true),
  });
  return {
    get inspectorOpen() { return inspectorOpen; }, set inspectorOpen(v) { inspectorOpen = v; },
    reopenContentEditor,
    openElementContentEditor,
  };
}
