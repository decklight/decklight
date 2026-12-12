// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// A slide operation done in place (add, duplicate, move, delete): the server
// writes the file and this page changes its own DOM, with no reload.
//
// A section of editmode.js until it was cut along its banners.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { TOAST } from './durations.js';

/**
 * Slide operations in place, and the new-slide chooser.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createSlideOps(ctx) {
  const { cannot, commit, debugLog, errText, instance, openElementMenu, overlays, root, runtime, toast, undoToast } = ctx;
  /**
   * The five things you do to a slide as a whole — new, duplicate, delete, up,
   * down (SPEC PRESENTING, write mode). Until now every one of them meant
   * opening the HTML in a text editor; the starter deck's own notes said
   * "duplicate the section for more". One POST, one undo entry; the server
   * answers with the slide to be on afterwards, and the hash is moved there
   * before the file watcher's reload lands, so the reload opens on it.
   */
  // ── a slide op, in place (PRESENTING_EDITING) ────────────────────────────
  // Adding, duplicating, moving or deleting a slide reloaded the whole page,
  // losing the selection, the scroll and the panel's place. The page now
  // makes the same change itself, asks the server for a quiet write, and
  // re-reads its slides (instance.sync). Where that cannot be trusted, it is
  // still a reload: a deck of chapters (their outline is built once), a
  // duplicate of a slide with something live on it (a terminal, a video, a
  // frame: a copy of the page would be a dead copy), or recordings that moved
  // with the slides (the server says so, and the voice reloads with them).
  const LIVE = '.terminal, video, audio, iframe, canvas';
  // the kinds New slide ▸ offers (tools/starters.mjs owns their markup)
  const NEW_SLIDE_KINDS = [['bullets', 'Title and bullets'], ['text', 'Title and text'], ['columns', 'Two columns'], ['section', 'Section title'], ['big-number', 'Big number'], ['blank', 'Blank']];
  function canDoInPlace(op, slide) {
    if (!instance.sync || runtime.slideOpsInPlace?.() === false) return false;
    if (op === 'duplicate' && instance._sections[slide - 1]?.querySelector(LIVE)) return false;
    return true;
  }
  /** A pasted slide with something live on it (a terminal, a video, a frame) is taken in by a reload, as a duplicate's is. */
  const liveIn = (section) => { const t = document.createElement('template'); t.innerHTML = section; return !!t.content.querySelector(LIVE); };
  function applySlideOp(op, slide, to, j) {
    const secs = instance._sections;
    const at = (n) => secs[n - 1];
    switch (op) {
      case 'delete': at(slide).remove(); break;
      case 'up': at(slide - 1).before(at(slide)); break;
      case 'down': at(slide + 1).after(at(slide)); break;
      case 'move': {
        const node = at(slide);
        const rest = secs.filter((x) => x !== node);
        if (to > rest.length) rest.at(-1).after(node); else rest[to - 1].before(node);
        break;
      }
      case 'duplicate': {
        const copy = at(slide).cloneNode(true);
        copy.classList.remove('active', 'prev', 'next', 'leaving', 'entering');
        at(slide).after(copy);
        break;
      }
      case 'new': case 'paste': {
        const tpl = document.createElement('template');
        tpl.innerHTML = j.section ?? '';
        const fresh = tpl.content.querySelector('section');
        if (!fresh) throw new Error('no slide came back');
        if (slide === 0) instance.stage.prepend(fresh);
        else at(slide).after(fresh);
        break;
      }
      default: throw new Error(`no in-place ${op}`);
    }
    instance.sync();
    if (instance.state.totalSlides !== j.total) throw new Error(`the page has ${instance.state.totalSlides} slides, the file ${j.total}`);
    instance.goto(j.slide, 0, { force: true });
    runtime.afterSlideOp?.();
  }
  async function slideOp(op, { slide = instance.state.slide, to = null, kind = null, typeTitle = true, section = null } = {}) {
    if (!ctx.editAvailable) { toast(cannot('editing slides'), TOAST.normal); return; }
    const inPlace = canDoInPlace(op, slide) && !(op === 'paste' && liveIn(section ?? ''));
    try {
      const j = await commit.post(EDIT_ROUTES.postSlide, { op, slide, ...(op === 'move' ? { to } : {}), ...(kind ? { kind } : {}), ...(op === 'paste' ? { section } : {}) }, { quiet: inPlace });
      // a pasted slide: what was left out, a picture this deck does not have, and its recordings, which stay behind
      const pasteSaid = op === 'paste' ? [
        j.dropped?.length ? `${j.dropped.join(', ')} left out` : '',
        j.missing?.length ? `${j.missing.join(', ')} ${j.missing.length === 1 ? 'is' : 'are'} not in this deck's folder` : '',
        'its recorded narration stays with the deck it came from',
      ].filter(Boolean).join('; ') : '';
      const said = {
        paste: `slide pasted after ${slide}: ${pasteSaid}`,
        new: slide === 0 ? 'first slide added' : kind ? `new slide (${NEW_SLIDE_KINDS.find(([k]) => k === kind)?.[1].toLowerCase() ?? kind}) added after ${slide}` : `new slide added after ${slide}`,
        duplicate: `slide ${slide} duplicated`,
        delete: `slide ${slide} deleted`,
        up: `slide ${slide} moved up`,
        down: `slide ${slide} moved down`,
        move: `slide ${slide} moved to ${to}`,
      }[op] ?? 'done';
      let placed = false;
      if (j.inPlace) {
        try { applySlideOp(op, slide, to, j); placed = true; } catch (e) {
          // the page could not follow: the file is right, so the page reloads to it
          debugLog('edit', `slide ${op} in place failed (${String(e.message || e)}) — reloading`);
          commit.reload(`slide ${op} — the page could not follow it in place`, { slide: j.slide });
        }
      } else if (Number.isInteger(j.slide)) location.hash = `#/${j.slide}/0`;
      // a new slide of a kind has its title typed next (add-content.js):
      // here, or on the page the reload brings
      if (op === 'new' && kind) for (const fn of slideAddedListeners) fn({ slide: j.slide, kind, placed, typeTitle });
      // a delete says how to take it back with a button, not in words
      if (op === 'delete') undoToast(said);
      else toast(placed || !j.inPlace ? (placed ? said : `${said} — reloading`) : said, op === 'paste' ? 5200 : 2000);
    } catch (e) {
      toast(`could not ${op === 'new' ? 'add a slide' : `${op} the slide`}: ${errText(e)}`, TOAST.sentence);
      throw e;
    }
  }
  /**
   * New slide, from any door (PRESENTING_EDITING): the bar's Slide ▾, the
   * menu's Slide ▸, the palette's row, the overview's + and N all open this
   * one short list of kinds, Title and bullets first and ready for ⏎. It
   * opens at `x, y` (the middle of the stage without them, `above` for a
   * point it opens up from), for a slide after `slide`; `run(kind)` is what
   * a pick does (slideOp's new, by default).
   */
  function chooseNewSlide({ x = null, y = null, slide = instance.state.slide, above = false, run = null } = {}) {
    if (!ctx.elementEditOn) { toast(cannot('adding a slide'), TOAST.normal); return; }
    const r = root.getBoundingClientRect();
    const target = {
      sec: instance._sections[slide - 1], slide, index: null, top: null, clicked: null, fromBar: true,
      newSlide: { run: run ?? ((kind) => slideOp('new', { slide, kind }).catch(() => {})) },
    };
    overlays.opening();
    openElementMenu(x ?? r.left + r.width / 2 - 90, y ?? r.top + r.height / 3, target, 'newslide', { above, label: 'New slide' });
  }
  const slideAddedListeners = new Set();
  return {
    LIVE,
    NEW_SLIDE_KINDS,
    slideOp,
    chooseNewSlide,
    slideAddedListeners,
  };
}
