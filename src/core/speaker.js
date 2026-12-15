// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Speaker view — SPEC PRESENTING. Opened with ⌥⏎ / Alt+Enter (S edits the notes); a popup written into about:blank
// (inherits the opener's origin, so the direct window.opener bridge works on
// file:// too — no server needed). Thumbnails are iframes of the same deck
// in ?embedded mode, driven by src hash.

import { readJson, writeJson, readPref, writePref } from './prefs.js';
import { notesMarks, markAudioTags, CLICK_MARK, PAUSE_MARK } from '../../shared/sentences.mjs';
import { speakerPopupDocument } from './speaker-popup.js';

/** Where a deck's rehearsal lives when no edit server can write it into the file. */
// `location` exists in the deck; the unit tests build speakerState without one
const timingsKey = () => 'decklight-timings:' + (typeof location !== 'undefined' ? location.pathname : '');

/**
 * Planned seconds per slide: the deck's own data-timing, else the timings a
 * rehearsal left in this browser, else null. Index 0 is slide 1.
 */
export function plannedTimings(sections, stored = null) {
  const own = sections.map((s) => { const n = Number(s?.dataset?.timing); return Number.isFinite(n) && n > 0 ? n : null; });
  if (own.some((n) => n != null) || !stored) return own;
  return sections.map((_, i) => { const n = Number(stored[i]); return Number.isFinite(n) && n > 0 ? n : null; });
}

/**
 * The notes' type sizes, in px, that A− / A+ step through: the speaker view's
 * notes and the notes card both. A presenter's eyes, not the deck's, so the
 * size is kept per browser (`SPEAKER_FONT_KEY`, `NOTES_FONT_KEY`).
 */
export const FONT_SIZES = [11, 12, 13, 14, 16, 18, 20, 24, 28, 32, 40, 48];
export const SPEAKER_FONT_KEY = 'decklight-speaker-font';
export const NOTES_FONT_KEY = 'decklight-notes-font';

/**
 * The next size on `sizes` (ascending, FONT_SIZES) from `size` in `dir` (+1
 * bigger, -1 smaller), held at either end. A size off the ladder (an old or
 * hand-set one) steps to its nearest neighbour that way; anything unreadable
 * is `fallback`. Self-contained, the ladder passed in: the popup's script
 * carries it as source, and a minified build renames anything it closes over.
 */
export function stepFontSize(sizes, size, dir, fallback = 16) {
  const n = Number(size);
  const cur = Number.isFinite(n) && n > 0 ? n : fallback;
  if (dir > 0) return sizes.find((s) => s > cur) ?? sizes[sizes.length - 1];
  if (dir < 0) return [...sizes].reverse().find((s) => s < cur) ?? sizes[0];
  return cur;
}

/** A remembered size, if it is one the ladder could have produced; else `fallback`. */
export function storedFontSize(stored, fallback) {
  const n = Number(stored);
  return Number.isFinite(n) && n >= FONT_SIZES[0] && n <= FONT_SIZES[FONT_SIZES.length - 1] ? n : fallback;
}

/** `mm:ss` — the presenter's clock, never a decimal. */
export const fmtClock = (secs) => `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(Math.floor(secs % 60)).padStart(2, '0')}`;

/** The pace line: how this slide is going against its plan, and the whole talk so far. */
export function paceLine({ slide, spent, planned, total, plannedTotal }) {
  const here = `slide ${slide} · ${fmtClock(spent)}${planned ? ` / ${fmtClock(planned)}` : ''}`;
  const delta = planned ? spent - planned : 0;
  const verdict = !planned ? '' : delta > 5 ? ` · ${fmtClock(delta)} over` : delta < -5 && spent > 0 ? '' : '';
  const sum = `total ${fmtClock(total)}${plannedTotal ? ` / ${fmtClock(plannedTotal)}` : ''}`;
  return { text: `${here}${verdict} · ${sum}`, over: !!planned && delta > 5 };
}

/**
 * Notes markup cut into its ⟨CLICK⟩ segments, every marker spelling read the
 * way narration reads it (`notesMarks`, shared/sentences.mjs) — `[click]`,
 * `<click>`, `&lt;CLICK&gt;` all cut — so the segment the view lights is the
 * one the voice is on. A hold shows as a cue beside CLICK's, and so does an
 * audio tag (`[whispers]`) — direction to read, not words to say. The popup
 * re-balances each segment's markup.
 */
export function notesSegments(notesHtml) {
  return notesMarks(notesHtml || '').split(CLICK_MARK).map((seg) => markAudioTags(seg, (w) => `<span class="cue tag">${w}</span>`)
    .replaceAll(PAUSE_MARK, '<span class="cue">PAUSE</span>'));
}

/**
 * What a key pressed in the speaker window asks for (PRESENTING): `'toggle'`
 * (speak ⇄ rehearse: S, or the ⌥⏎ that opened it), `'bigger'` / `'smaller'`
 * (the notes' type size: + and −), `'deck'` (the deck's own key, sent on to
 * it), or null. A clicker plugged into the laptop types
 * into whichever window has focus, and at a lectern that is this one: so
 * every key a clicker sends (→ ← ⎵ PageDown PageUp Home End, B and . for a
 * black screen) does here exactly what it does in the deck, by being the
 * deck's key. Self-contained: the popup's script carries it as source.
 */
export function speakerKeyAction({ key, shiftKey = false, altKey = false, metaKey = false, ctrlKey = false }) {
  if (metaKey || ctrlKey) return null;
  if (key === 's' || key === 'S' || (altKey && key === 'Enter')) return 'toggle';
  if (altKey) return null;
  // the notes' type size, as A+ / A− do: + (or =, its unshifted key) and −
  if (key === '+' || key === '=') return 'bigger';
  if (key === '-' || key === '_') return 'smaller';
  const deckKeys = ['ArrowRight', 'ArrowLeft', ' ', 'PageDown', 'PageUp', 'Home', 'End', 'b', 'B', '.'];
  return deckKeys.includes(key) ? 'deck' : null;
}

/**
 * The deck's side of the speaker view: what the popup reads and drives,
 * installed on the deck's window. On every load, not only when the popup is
 * opened: a deck that reloads (write mode's live reload) installs it again,
 * and the popup that was open finds the new one and carries on, where it
 * used to go on showing the slide from before the reload.
 */
export function installSpeakerBridge(instance, runtime) {
  const deckUrl = () => {
    const u = new URL(location.href);
    u.searchParams.set('embedded', '');
    // slides swapped in place by an outside edit (editmode-reload.js): a new address,
    // so the previews load the deck again rather than show the old slides
    if (runtime.deckRev) u.searchParams.set('rev', String(runtime.deckRev));
    u.hash = '';
    return u.href;
  };
  window.__decklightBridge = {
    // the popup says which window it is, so the deck can bring it forward
    // again after a reload it did not open it in
    subscribe(cb, win = null) {
      runtime.speakerCb = cb;
      if (win) runtime.speakerWin = win;
      runtime.onSpeakerWin?.();
    },
    /**
     * The rehearsal's result, onto the deck: into the file through the author
     * server when one owns it, else into this browser — and the speaker view
     * is told which, because "saved" means two different things.
     */
    async saveTimings(seconds) {
      const timings = seconds.map((s, i) => ({ slide: i + 1, seconds: Math.round(s || 0) })).filter((t) => t.seconds > 0);
      if (runtime.saveTimings) { await runtime.saveTimings(timings); return 'deck'; }
      writeJson(timingsKey(), seconds.map((s) => Math.round(s || 0)));
      return 'browser';
    },
    getState: () => speakerState(instance, deckUrl(), runtime),
    // the notes' type size, kept on the deck's side: on file:// the popup's
    // own storage may be out of reach, the deck's is the one the next popup reads
    saveFontSize: (px) => { writePref(SPEAKER_FONT_KEY, px); },
    next: () => instance.next(),
    prev: () => instance.prev(),
    nextSlide: () => instance.nextSlide(),
    prevSlide: () => instance.prevSlide(),
    // a key the speaker window sends on (speakerKeyAction): the deck's own
    // handler takes it, so blackout, ⎵ and the voice behave as they do here
    press: ({ key, shiftKey = false }) => {
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
    },
    // the script view: every slide's notes, and a slide to go to from it
    transcript: () => instance.transcript?.data?.() ?? [],
    goto: (n) => instance.goto(n, 0, { force: true }),
  };
  runtime.notifySpeaker = () => {
    const w = runtime.speakerWin;
    if (!runtime.speakerCb || !w || w.closed) return;
    try { runtime.speakerCb(speakerState(instance, deckUrl(), runtime)); } catch { /* a popup mid-close */ }
  };
  return deckUrl;
}

export function openSpeakerView(instance, runtime) {
  const FEATURES = 'width=1100,height=700';
  let win = window.open('', 'decklight-speaker', FEATURES);
  if (!win) return null;
  // Reloading the deck (e.g. an IDE's reload-on-save) orphans an open speaker
  // popup: the named-window lookup still finds it, but its realm is dead and
  // on file:// its inherited opaque origin no longer matches — document
  // access throws SecurityError and the old flow died mid-write, leaving the
  // popup blank or frozen. openSpeakerView only runs when no live popup is
  // tracked, so ANY discovered window with content is an orphan: close it
  // and take a fresh one.
  let orphaned = false;
  try { orphaned = win.document.body ? win.document.body.childNodes.length > 0 : false; }
  catch { orphaned = true; }
  if (orphaned) {
    try { win.close(); } catch { /* cross-origin close is allowed; be safe */ }
    win = window.open('', 'decklight-speaker', FEATURES);
    if (!win) return null;
    try { void win.document; } catch { return null; } // still blocked — give up cleanly
  }

  // Bridge lives on the opener. Install it BEFORE writing the popup —
  // document.write parsing runs the popup's script synchronously, so
  // assigning afterwards is a race the popup loses on http (it happened to
  // win on file://). The popup also polls as a second line of defense.
  installSpeakerBridge(instance, runtime);
  runtime.speakerWin = win;

  const ar = `${instance.config.width} / ${instance.config.height}`;
  const fontPx = storedFontSize(readPref(SPEAKER_FONT_KEY), 16);
  win.document.write(speakerPopupDocument({ ar, fontPx, FONT_SIZES, stepFontSize, speakerKeyAction }));
  win.document.close();

  return win;
}

export function speakerState(instance, url, runtime = {}) {
  const { slide, step, totalSlides } = instance.state;
  const rec = instance._records[slide - 1];
  const totalSteps = rec ? rec.groups.length : 0;
  const nextHash = step < totalSteps ? `/${slide}/${step + 1}`
    : slide < totalSlides ? `/${slide + 1}/0` : `/${slide}/${step}`;
  const notesEl = instance._sections[slide - 1]?.querySelector('aside.notes');
  const rehearseEl = instance._sections[slide - 1]?.querySelector('aside.rehearse');
  return {
    slide, step, totalSlides, totalSteps, url,
    nextHash,
    notesSegments: notesSegments(notesEl ? notesEl.innerHTML : ''),
    rehearseSegments: rehearseEl ? notesSegments(rehearseEl.innerHTML) : null,
    labels: instance._stepLabels(slide - 1),
    // planned seconds per slide (REHEARSAL_TIMINGS): the deck's, else this browser's
    timings: plannedTimings(instance._sections, readJson(timingsKey())),
    // The phone-remote QR, or null when the remote is off (#39) — editmode's
    // no-trust wiring sets it from /deck/ping (NO_TRUST#REMOTE); the edit
    // server serves no /deck/remote/* at all, so a deck in write mode never offers one.
    qr: runtime.remoteQr ?? null,
    // a line you say yourself, while the narration waits for it (DIALOGUE):
    // `{ words, next }`, next being who speaks after you; else null
    yourLine: runtime.yourLine ?? null,
  };
}
