// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The deck's own keyboard (PRESENTING): every key the deck answers when no
// overlay has taken it, in the order the guards run. The help card
// (help-card.js) lists them, and test/keymap.test.mjs holds the two to each
// other and to the palette's hints.

import { focusEditorRegion, isImeKey } from './overlay.js';
import { IS_MAC } from './undo-chord.js';
import { TOAST } from './durations.js';

/**
 * ⌘Z on a Mac, Ctrl+Z everywhere else — and ⇧ with it for redo: the undo
 * every editor has trained, and the only one since bare Z stopped undoing
 * (undo-chord.js). One platform's chord only, so Ctrl+Z on a Mac stays
 * whatever the Mac makes it, as ⌘Z on Windows does.
 */
const isUndoChord = (e) => (IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)
  && !e.altKey && (e.key === 'z' || e.key === 'Z');

/**
 * @param {() => object} ctx what the keys reach, read at each key press: the
 *   editor's parts are replaced when it installs, and the voice, the review
 *   and the HUD are built after the handler is
 * @returns {(e: KeyboardEvent) => void}
 */
export function createKeys(ctx) {
  // The messages key: physically the one left of "1". `code` is the layout-
  // independent name for that position; the `key` fallbacks cover browsers or
  // remappings that report no code (` and ~ on US/UK, ² on AZERTY).
  const isMsgKey = (e) => e.code === 'Backquote'
    || e.key === '`' || e.key === '~' || e.key === '²';
  function onKey(e) {
    const {
      root, stage, instance, overlays, access, editmode, authoring, editbar, styleClip, inspector, blackout,
      help, overview, logPanel, touch, themes, narration, review, hud, zoom, toggleMessages, toggleBlackout,
      toggleHelp, openPalette, saveGeneratedTheme, rollTheme, toast, toggleFullscreen, speakerView,
      deckHistory, toggleOverview, toggleCaptions, openSlideFinder, setFsChrome, fsChromeHidden,
      toggleEditor, changeNarrRate, cycleFont, toggleAgentAsk, toggleInk, cancelCyclePending, resetZoom,
    } = ctx();
    if (isImeKey(e)) return;
    if (e.key === 'F6' && !e.altKey && !e.ctrlKey && !e.metaKey &&
        focusEditorRegion(root, stage.querySelector('section.active'), e.shiftKey)) {
      e.preventDefault();
      return;
    }
    // Messages (`) — the ONE shortcut that must reach you wherever you are.
    // Every guard below this line drops keys: the notes editor swallows them
    // (a textarea owns its typing), pickers trap them, the finder eats letters
    // into its query. But the message that explains why the voice died has to
    // be readable while presenting AND while editing, so the modifier form is
    // handled first, before any of that — and the bare key falls through to the
    // main table, where a typing surface has already claimed it.
    //
    // Matched on e.code, not e.key: this is the key LEFT OF "1", and what it
    // prints depends on the layout (` on a US keyboard, ² on a French one).
    // The position is the shortcut; the character is an accident.
    if (isMsgKey(e) && (e.metaKey || e.ctrlKey || e.altKey)) {
      toggleMessages();
      e.preventDefault();
      return;
    }
    // ⌥⌘K / Ctrl+Alt+K — commit. The alias for the bare K below, and it earns
    // its place ABOVE the typing guard for the same reason the messages key
    // does: the moment you most want to commit is the moment you have just
    // finished typing, and a notes editor swallowing the shortcut would send
    // you hunting for the mouse. Inside the commit window's own box it toggles
    // the window, which is what K does everywhere else.
    //
    // It was ⌘K, until that turned out to be the chord almost every other app
    // opens its command palette with: a viewer pressing it got an error about
    // committing. ⌘K is the palette's now (below), and commit keeps ⌥ with it,
    // matched by code because ⌥ turns the K into another letter. Shift is
    // still excluded: ⌘⇧K is the web console in Firefox.
    if ((e.metaKey || e.ctrlKey) && e.altKey && !e.shiftKey && e.code === 'KeyK') {
      access.call(() => editmode.commit.open());
      e.preventDefault();
      return;
    }
    // a READ-ONLY box is not typing — the notes card under present/review lets → move the deck
    if ((/^(input|textarea|select)$/i.test(e.target.tagName) && !e.target.readOnly) || e.target.isContentEditable || authoring?.editing()) return;
    // Blackout HOLDS the room (PRESENTING_NAVIGATION): any key ends it and
    // does nothing else, so the → that brings the screen back does not also
    // move the deck on underneath. ⌘/Ctrl chords are the browser's and pass.
    if (blackout.isOn() && !e.metaKey && !e.ctrlKey && !['Shift', 'Alt', 'Control', 'Meta', 'CapsLock'].includes(e.key)) {
      toggleBlackout();
      e.preventDefault();
      return;
    }
    // Help is a modal card: the deck does not move behind it. ? and Esc close
    // it; every other key is left to the card (its own scrolling) and to nothing else.
    if (help.isOpen() && !e.metaKey && !e.ctrlKey) {
      if (e.key === '?' || e.key === 'Escape') { toggleHelp(); e.preventDefault(); }
      return;
    }
    // ⌘K / Ctrl+K — the palette. Below the typing guard, so a text box keeps the chord.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && (e.key === 'k' || e.key === 'K')) {
      openPalette();
      e.preventDefault();
      return;
    }
    // ⌃T generates, ⌃⇧T saves — both must precede the modifier early-return
    // (macOS tab shortcuts are ⌘-based, so Ctrl reaches the page; on
    // Windows/Linux the browser owns Ctrl+T and these can't be intercepted).
    if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'T' || e.key === 't')) {
      if (e.shiftKey) saveGeneratedTheme();
      else if (!themes.rollFromPicker()) rollTheme();
      e.preventDefault();
      return;
    }
    // ⌘⏎ / ⌃⏎ saves the open card that can save — the speaker notes card —
    // wherever the focus is: a button in it, its background, or (docked) the
    // slide beside it (#646). Below the typing guard, so a box's own ⌘⏎ (the
    // agent ask, the commit window, the content editor) is the one you get,
    // and before the modifier early-return below, which swallowed it.
    // The overlay is handed the event, for the one that reads ⇧ (Check
    // deck…: ⌘⏎ fixes the row, ⌘⇧⏎ every slide with it).
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === 'Enter' && overlays.active()?.save?.(e)) {
      e.preventDefault();
      return;
    }
    // ⌘⏎ / Ctrl+Enter — fullscreen: the present chord Google Slides taught a
    // Mac, and the one a browser leaves free (F5 is reload). Below the save
    // above, so a card that is open keeps its ⌘⏎; the deck gets it otherwise.
    // Not in write mode: there ⌘⏎ is "save" everywhere, and one pressed with
    // nothing to save hid the editing bar behind a fullscreen nobody asked
    // for. F is fullscreen there, and the message says so.
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === 'Enter') {
      e.preventDefault();
      if (editmode.available()) toast('nothing to save here — F is fullscreen', TOAST.brief);
      else toggleFullscreen();
      return;
    }
    // The undo chord is the one modifier combination that goes on: BELOW the
    // typing guard on purpose, so in a text box the browser's own undo is the
    // one you get, and past the overlays below, so an open dialog still owns it.
    const undoChord = isUndoChord(e);
    // ⌥⏎ / Alt+Enter — the speaker view: PowerPoint's presenter-view chord,
    // one that reads the same on every OS without reaching for an F-key.
    const speakerChord = e.altKey && !e.metaKey && !e.ctrlKey && e.key === 'Enter';
    // ⌥⌘C / ⌥⌘V (Ctrl+Alt elsewhere) — copy and paste a style, Keynote's and
    // PowerPoint's chords. By code, not key: ⌥ turns the C into a ç.
    const styleChord = e.altKey && (e.metaKey || e.ctrlKey) && !e.shiftKey && (e.code === 'KeyC' || e.code === 'KeyV')
      && editmode.elementEditOn() ? e.code : null;
    // Control-Shift-↑ / ↓, on every platform — move the selected element one place (PRESENTING_EDITING, Moving); the selection's keys below take it
    const moveChord = e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && editmode.elementEditOn();
    // ⌘D / Ctrl+D — duplicate the selection (PRESENTING_EDITING): the browser's
    // bookmark chord, taken only in write mode with something selected, as
    // Keynote and Slides take it; with nothing selected the browser keeps it
    const duplicateChord = (IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyD'
      && editmode.elementEditOn() && !!editbar.selected();
    // ⌘G / Ctrl+G, ⇧ to take apart — group a diagram's shapes (SVG_DIAGRAMS):
    // the browser's find-again chord, taken only with a diagram's shape selected
    const groupChord = (IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && e.code === 'KeyG'
      && editmode.elementEditOn() && !!editbar.selected()?.node?.ownerSVGElement;
    if (!undoChord && !speakerChord && !styleChord && !moveChord && !duplicateChord && !groupChord && (e.metaKey || e.ctrlKey || e.altKey)) return;
    // An overlay that is up owns the keyboard — whether or not it wants this
    // particular key. Registration order (see `overlays.register` calls) is the
    // priority order the long if-chain here used to encode.
    const top = overlays.active();
    // ←/→ always move the deck while a docked panel (the notes, the inspector,
    // the sources, the comments, the agent, the HTML editor) holds the keyboard:
    // a panel beside the slide is there to be used WHILE presenting, and what
    // the arrows did used to depend on which panel it was and how it was docked
    // (ROADMAP section 3). A text field keeps them for its caret: the typing
    // guard above has already returned for one.
    // ⇧ for a whole slide, as everywhere else.
    if (top?.panel && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      if (e.shiftKey) { if (e.key === 'ArrowRight') instance.nextSlide(); else instance.prevSlide(); }
      else if (e.key === 'ArrowRight') instance.next(); else instance.prev();
      e.preventDefault();
      return;
    }
    if (top) {
      // never offered to an overlay as a `z` — a filter would type it
      if (!undoChord && top.keydown(e)) { e.preventDefault(); return; }
      // Esc closes whatever is up, whether or not its keydown thought to say
      // so: a panel that cannot be closed from the keyboard is a trap, and
      // this is the one place every panel's keys pass through
      if (e.key === 'Escape') { top.close(); e.preventDefault(); return; }
      // A modal overlay swallows even the keys it did not want — that is what
      // stops `o` opening the overview behind an open dialog. A NON-modal one
      // lets the rest fall through to the deck, so you can arrow through slides
      // while the panel stays up beside them. `modal` may be a predicate: the
      // docked review is modal only while you are working IN it, transparent
      // while your last click was on the deck.
      const modal = typeof top.modal === 'function' ? top.modal() : top.modal;
      if (modal !== false) return;
    }
    if (speakerChord) { speakerView(); e.preventDefault(); return; }
    if (styleChord) {
      const sel = editbar.selected();
      if (!sel) toast(`select a shape first, then ${styleChord === 'KeyC' ? `${styleClip.keys.copy} copies` : `${styleClip.keys.paste} pastes`} its style`, TOAST.short);
      else if (styleChord === 'KeyC') styleClip?.copy(sel);
      else styleClip?.paste(sel).then((ok) => { if (ok) editbar.refresh?.(); });
      e.preventDefault();
      return;
    }
    if (undoChord) {
      deckHistory(e.shiftKey ? 'redo' : 'undo');
      e.preventDefault();   // ⌘Z / Ctrl+Z has no page default worth keeping here
      return;
    }
    // positional, so it cannot be a `case` in a switch over e.key
    if (isMsgKey(e)) { toggleMessages(); e.preventDefault(); return; }
    // something selected on the slide answers ⏎, ⌫ and Esc first (editbar.js)
    if (editbar?.keydown(e)) { e.preventDefault(); return; }
    // One key per action, and no bare letter that writes the file (ROADMAP,
    // section 2). R (history's second key), P (⎵'s alias), J (progress bar)
    // and D (debug log) went: the first two duplicated a key, the last two
    // are palette rows. L (cycle layout) and Z / ⇧Z (undo, redo) went because
    // a stray press while presenting changed the file; the bar's buttons, the
    // palette and the undo chord (⌘Z / Ctrl+Z, above) do those now.
    switch (e.key) {
      // ⎵ belongs to the voice only WHILE THE VOICE IS IN PLAY — pausing it,
      // resuming it — and to the deck at every other moment, including on a
      // deck that carries a track nobody has started. It can therefore never
      // start the narration, which is the point: presenting a narrated deck by
      // hand is ordinary, and a ⎵ that began talking over the presenter would
      // be a derailment in front of an audience rather than a stumble.
      //
      // Nothing is lost by the narrowing. A playing track advances the deck
      // itself, so ⎵ is free exactly when the voice wants it — and CHOOSING is
      // what makes the voice want it: narration is off until somebody picks a
      // track in V's panel, so a deck that merely ships audio still gets ⎵ for
      // the deck (see voiceInPlay, and the 🔇 Off row that hands it back).
      case ' ':
        if (narration.status().voiceInPlay) narration.playPause();
        else instance.next();
        break;
      // ←/→ a build at a time; ⇧ for a whole slide, whatever builds are left
      case 'ArrowRight': if (e.shiftKey) instance.nextSlide(); else instance.next(); break;
      case 'ArrowLeft': if (e.shiftKey) instance.prevSlide(); else instance.prev(); break;
      case 'PageDown': instance.next(); break;
      case 'PageUp': instance.prev(); break;
      case 'Home': instance.goto(1, 0); break;
      case 'End': instance.goto(instance.state.totalSlides, 0); break;
      case 'o': case 'O': toggleOverview(); break;
      case 'b': case 'B': case '.': toggleBlackout(); break;
      case 'c': case 'C': toggleCaptions(); break;
      case 'k': case 'K': access.call(() => editmode.commit.open()); break;
      case 'h': case 'H': access.call(() => editmode.history.open()); break;
      // G = go/grep — a direct slide-finder key. Deliberately NOT ⌘F:
      // browser find is sacred, and / already belongs to the palette.
      case 'g': case 'G': openSlideFinder(); break;
      // M is free because the module menu that held it was removed — the
      // finder does both of its jobs (see the `modules` harness mode).
      // M reads what people said; ⇧M says something — the same split every
      // other shift-variant here makes (the your-voice recorder records, the synthesized recorder the record dialog).
      case 'm': case 'M': if (e.shiftKey) review.compose(); else review.open(); break;
      case 'f': case 'F': if (e.shiftKey) setFsChrome(!fsChromeHidden()); else toggleFullscreen(); break;
      case 'v': case 'V': narration.openPicker('workspace'); break;
      case 'i': case 'I': inspector?.open(); break;        // (I)nspector: all about this slide, or the selection
      // S — this slide's speaker notes, in the notes editor, in write mode.
      // Anywhere else S is the speaker view: notes on the projected screen are
      // the one thing a presenter must never show the room.
      case 'e': case 'E':
        if (editbar) return;
        access.call(() => { if (!editbar) editmode.toggleEdit(); });
        break;
      case 's': case 'S': if (editmode.available()) toggleEditor(); else speakerView(); break;
      // D — the steps still to come, dimmed or hidden (PRESENTING_EDITING):
      // with the bar on only, and never while text is being edited
      case 'd': case 'D':
        if (!editbar?.isOpen() || authoring?.editing()) return;
        editbar.toggleWaiting();
        break;
      case 't': case 'T': themes.openPicker(); break;
      case '/': openPalette(); break;
      case '>': changeNarrRate(+0.25); break;  // youtube's ⇧>
      case '<': changeNarrRate(-0.25); break;  // youtube's ⇧<
      case ']': cycleFont(1); break;
      case '[': cycleFont(-1); break;
      // L right after a write lands while the reloaded page is still asking
      // its server: wait for the answer, then do what was asked
      case 'a': case 'A': toggleAgentAsk(); break;
      case 'w': case 'W': toggleInk(e.shiftKey ? 'laser' : 'pen'); break;
      case 'Backspace':
        if (!hud.annotator?.active) return; // no ink tool on — leave the key alone
        hud.annotator.clear();
        break;
      case '?': toggleHelp(); break;
      case 'Escape':
        if (touch.menuOpen()) { touch.closeMenu(); break; }
        if (cancelCyclePending()) break;
        if (zoom.k !== 1 && !overlays.active()) { resetZoom(); break; }
        if (overview.isOpen()) toggleOverview();
        // the two panels that are not overlays (they take no keys of their
        // own) still close on Esc, like every other panel
        else if (help.isOpen()) toggleHelp();
        else if (logPanel.isOpen()) logPanel.close();   // the log panel, on either tab
        break;
      case '0': if (zoom.k !== 1) resetZoom(); else return; break;
      default: return;
    }
    e.preventDefault();
  }

  return onKey;
}
