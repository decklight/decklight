// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { createElementMove } from './element-move.js';
import { createAddContent } from './add-content.js';
import { createClipboard } from './clipboard.js';
import { createPictures } from './pictures.js';
import { createShapes } from './shapes.js';
import { createCanvas } from './canvas.js';
import { createSeveral } from './several.js';
import { createDeckSettings } from './deck-settings.js';
import { createFindReplace } from './find-replace.js';
import { createTurnInto } from './turn-into.js';
import { createConversationMenu } from './conversation-menu.js';
import { createBlockResize } from './block-resize.js';
import { createOpenInEditor } from './open-in-editor.js';

/** Wire the slide editing tools to the edit session and selection bar. */
export function installEditorTools({
  root, instance, editmode, authoring, editbar, overlays,
  toast, actionToast, debugLog, choiceCard, styleClip, inspector, overviewSlide, setHidden,
}) {
  // Moving things within a slide (element-move.js): the menu's Move rows, Control-Shift-↑ / ↓ and the handle's drag
  editmode.setElementMove(createElementMove({
    root, instance, editmode, toast, debugLog, select: (el) => editbar.selectNode(el, { exact: true }),
  }));
  // Several selected (several.js): ⇧-click adds to the selection, and what changes one changes all, one undo
  const several = createSeveral({ instance, editmode, editbar, toast, styleClip: () => styleClip, shapes: () => instance._shapes });
  editmode.setSeveral(several, () => editbar.selectedAll());
  // Open in your editor (open-in-editor.js): a slide or an element at its
  // line in the deck file, in the author's code editor, asked once which
  const openInEditor = createOpenInEditor({ editmode, choiceCard, toast, actionToast, debugLog });
  editmode.setOpenInEditor(openInEditor);
  editmode.settled?.().then(() => openInEditor.refresh());
  // Add ▾ (add-content.js): a heading, words, a list, a table, code, two
  // columns, a diagram or a chart onto the slide, in place and ready to type
  const addContent = createAddContent({ root, instance, editmode, authoring, editbar, toast, debugLog });
  // …and Duplicate (the menu's row, ⌘D), which puts a copy in the same way
  editmode.setAddContent(addContent);
  // ⌘C / ⌘X / ⌘V in write mode (clipboard.js): a selected element copied as the
  // file has it, cut, and pasted after the selection here or in another deck;
  // a picture on the clipboard goes on the slide as a dropped one does, words as a paragraph or a list
  const clipboard = createClipboard({ editmode, authoring, editbar, addContent, toast, several,
    // a slide copied and pasted (Slide ▸, ⌘C / ⌘V in the overview): the overview's chosen cell, else the slide on screen
    overviewSlide, currentSlide: () => instance.state.slide });
  editmode.setClipboard?.(clipboard);
  instance._clipboard = clipboard;
  instance._addContent = addContent;   // the render harness drives Add's video path through it
  // Pictures after the drop (pictures.js, PRESENTING_EDITING): resize, alt,
  // replace, caption, and the slide's background, each shown at once. A
  // background is the engine's to draw: its layer again for the one slide,
  // and the bleed behind the stage when that slide is the one on screen.
  const pictures = createPictures({
    root, instance, editmode, editbar, authoring, toast, debugLog,
    inspector,
  });
  editmode.setPictures(pictures);
  // how wide a block may be: side handles on a chart, text, a list, a quote, a table, code (block-resize.js)
  instance._blockResize = createBlockResize({ root, instance: () => instance, editmode: () => editmode, editbar: () => editbar, toast });
  // Deck-wide settings and Find/Replace are also reachable from the palette.
  const deckSettings = createDeckSettings({ root, overlays, editmode: () => editmode, toast });
  instance._deckSettings = deckSettings;
  const findReplace = createFindReplace({ root, overlays, toast, instance: () => instance, editmode: () => editmode });
  instance._findReplace = findReplace;
  // Turn into ▸ on the element menu: a text block made another kind (turn-into.js)
  editmode.setTurnInto(createTurnInto({ instance: () => instance, editmode: () => editmode, toast }));
  editmode.setConversationMenu(createConversationMenu({ editmode: () => editmode, toast }));
  editmode.setSlideRows((slide) => {
    const hidden = !!instance._sections?.[slide - 1]?.hasAttribute('data-hidden');
    return [
      { label: `${hidden ? 'Unhide' : 'Hide'} this slide`, run: () => setHidden(slide, !hidden) },
      // copy and paste a whole slide, here or in another deck (clipboard.js); its source read as the menu opens
      ...(clipboard ? (clipboard.holdSlide(slide), [
        { label: 'Copy slide', run: () => clipboard.copySlide(slide) },
        { label: 'Paste slide', run: () => clipboard.paste() },
      ]) : []),
      { label: 'Deck settings…', run: () => deckSettings.open() },
    ];
  });
  instance._pictures = pictures;
  // A diagram's shapes moved, resized, added and duplicated (shapes.js): over
  // the selection the bar makes, through the element menu's rows
  const shapes = createShapes({ root, instance, editmode, editbar, authoring, toast, debugLog });
  editmode.setShapes(shapes);
  instance._shapes = shapes;
  // a diagram's canvas: more room or less from its edges, fitted to the drawing (canvas.js)
  const canvas = createCanvas({ root, instance, editmode, editbar, toast, debugLog });
  editmode.setCanvas?.(canvas);
  instance._canvas = canvas;

  return { addContent, clipboard, deckSettings, findReplace, openInEditor, pictures };
}
