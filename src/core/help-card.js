// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The help card (?, PRESENTING_CHROME): every key, in short groups, in the
// order a talk needs them, and the chords spelled the way this machine
// spells them. The Write group shows only where the deck can be written.

import { mountOverlay } from './overlay.js';
import { IS_MAC, UNDO_CHORD, REDO_CHORD } from './undo-chord.js';

/**
 * @param {object} o
 * @param {HTMLElement} o.root
 * @param {{ palette: string, speaker: string, commit: string }} o.chords the engine's chords, spelled for this machine
 * @param {() => *} o.editmode the editor, or its read-only stand-in; replaced when the editor installs
 * @param {() => *} o.editbar the edit bar, once the editor has installed one
 */
export function createHelpCard({ root, chords, editmode, editbar }) {
  let helpEl = null;
  function toggleHelp() {
    if (helpEl) { helpEl.remove(); helpEl = null; return; }
    helpEl = document.createElement('div');
    helpEl.className = 'decklight-help';
    // Short groups, in the order a talk needs them (PRESENTING_CHROME):
    // getting around, presenting, the look, the voice, and writing, which is
    // listed only where the deck can be written. One line a key, and the
    // chords spelled the way this machine spells them.
    const enter = IS_MAC ? '⏎' : 'Enter';
    const presentChord = IS_MAC ? '⌘⏎' : 'Ctrl+Enter';
    const group = (title, rows) => `<div class="help-group"><h4>${title}</h4><table>${rows}</table></div>`;
    helpEl.innerHTML = `<div class="help-card" role="dialog" aria-label="Keyboard"><h3>Keyboard</h3><div class="help-groups">
      ${group('Navigate', `
      <tr><td>→ / PageDown / click</td><td>next (a click selects in write mode)</td></tr>
      <tr><td>← / PageUp</td><td>back</td></tr>
      <tr><td>⇧→ / ⇧←</td><td>next / previous slide, skipping builds</td></tr>
      <tr><td>Home / End</td><td>first / last slide</td></tr>
      <tr><td>O</td><td>overview</td></tr>
      <tr><td>G</td><td>find a slide</td></tr>
      <tr><td>/ · ${chords.palette}</td><td>every command (while editing text, ${chords.palette} links the selected words)</td></tr>
      <tr><td>&#96;</td><td>the messages so far</td></tr>
      <tr><td>?</td><td>this help</td></tr>`)}
      ${group('Present', `
      <tr><td>S</td><td>speaker view: notes, next slide, timer (in write mode, the notes card)</td></tr>
      <tr><td>${chords.speaker}</td><td>speaker view, in write mode too</td></tr>
      <tr><td>F / ${presentChord}</td><td>fullscreen (${presentChord} outside write mode)</td></tr>
      <tr><td>⇧F</td><td>the arrows and the slide number in fullscreen and the speaker view</td></tr>
      <tr><td>B / .</td><td>black screen; any key brings the slide back</td></tr>
      <tr><td>W</td><td>pen (⌫ clears)</td></tr>
      <tr><td>⇧W</td><td>laser pointer</td></tr>
      <tr><td>pinch · 0</td><td>zoom the slide · fit it again</td></tr>
      <tr><td>M</td><td>comments</td></tr>
      <tr><td>⇧M</td><td>leave a comment on this slide</td></tr>`)}
      ${group('Look', `
      <tr><td>T</td><td>themes</td></tr>
      <tr><td>[ / ]</td><td>fonts</td></tr>
      ${!editbar() ? '<tr><td>E</td><td>how to open the deck for editing</td></tr>' : ''}
      <tr><td>I</td><td>inspector: this slide, or the selected element</td></tr>${IS_MAC ? `
      <tr><td>⌃T</td><td>generate a theme</td></tr>
      <tr><td>⌃⇧T</td><td>save the generated theme</td></tr>` : ''}`)}
      ${group('Voice', `
      <tr><td>⎵</td><td>pause / resume the voice while it speaks, else next</td></tr>
      <tr><td>V</td><td>narration: voice, track, recording, speed</td></tr>
      <tr><td>C</td><td>captions</td></tr>
      <tr><td>&lt; / &gt;</td><td>voice speed</td></tr>`)}
      ${editmode().available() ? group('Write', `
      <tr><td>${UNDO_CHORD} / ${REDO_CHORD}</td><td>undo / redo</td></tr>
      <tr><td>A</td><td>ask an AI agent to edit the deck</td></tr>
      <tr><td>K</td><td>commit (${chords.commit} while typing)</td></tr>
      <tr><td>H</td><td>history: every version, ${enter} restores one</td></tr>
      <tr><td>D</td><td>show / hide the steps still to come, to step a slide as the audience sees it</td></tr>
      <tr><td>${IS_MAC ? '⌘C · ⌘X · ⌘V' : 'Ctrl+C · Ctrl+X · Ctrl+V'}</td><td>copy · cut · paste the selected element, here or in another deck</td></tr>
      <tr><td>${IS_MAC ? '⌥⌘C / ⌥⌘V' : 'Ctrl+Alt+C / V'}</td><td>copy / paste a shape's style</td></tr>
      <tr class="help-ctx"><td>${enter} · ⌫ · ${IS_MAC ? '⌘D' : 'Ctrl+D'} · Esc</td><td>on a selected element: edit · remove · duplicate · let go</td></tr>
      <tr class="help-ctx"><td>${IS_MAC ? '⌃⇧↑ / ⌃⇧↓' : 'Ctrl+Shift+↑ / ↓'}</td><td>on a selected element: move it up / down (or drag its ⋯)</td></tr>
      <tr class="help-ctx"><td>${enter} · ⇧${enter} · Esc</td><td>while editing text: keep · new line · cancel</td></tr>
      <tr class="help-ctx"><td>${enter} · ⇥ · ${IS_MAC ? '⌃⇧↑ / ⌃⇧↓' : 'Ctrl+Shift+↑ / ↓'}</td><td>while typing in a bullet: new point · indent · move it up or down</td></tr>
      <tr class="help-ctx"><td>${IS_MAC ? '⌘B · ⌘I · ⌘E · ⌘K' : 'Ctrl+B · Ctrl+I · Ctrl+E · Ctrl+K'}</td><td>while editing text: bold · italic · code · link the selected words (${chords.palette} is the palette everywhere else)</td></tr>
      <tr class="help-ctx"><td>${IS_MAC ? '⌘⇧H · ⌘⇧X' : 'Ctrl+Shift+H · Ctrl+Shift+X'}</td><td>while editing text: highlight · strike through the selected words (superscript and subscript are on the pill above them)</td></tr>
      <tr class="help-ctx"><td>N · D · ⌫ · ${IS_MAC ? '⌘C · ⌘V' : 'Ctrl+C · Ctrl+V'}</td><td>in the overview: new slide · duplicate · delete · copy · paste after it</td></tr>
      <tr class="help-ctx"><td>E</td><td>in the inspector: edit this slide's sources</td></tr>
      <tr class="help-ctx"><td>Tab / ⇧Tab</td><td>while drawing a connector: next / previous route</td></tr>
      <tr class="help-ctx"><td>F6 / ⇧F6</td><td>move focus between the slide and open editor panels</td></tr>
      <tr class="help-ctx"><td>⇧-click Layout</td><td>on the bar: the layout before</td></tr>`) : ''}
      </div></div>`;
    helpEl.addEventListener('click', toggleHelp);
    mountOverlay(root, helpEl);
  }

  return { toggle: toggleHelp, isOpen: () => !!helpEl };
}
