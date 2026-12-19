// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// What the runtime's own modules hand each other, off the public instance.
//
// The instance `Decklight.init()` returns is a deck's script's (JS_API), and
// any script on the page reaches it as `.decklight`'s `__decklight`. The
// services the runtime's modules need from each other (the speaker window
// and its callbacks, the recorder the phone remote drives, the hooks a slide
// op calls) used to be underscore properties on it, so they were reachable
// too, and which module set one and which read it showed only in a search for
// its name. They are fields of one object now: `init()` makes it and passes
// it to each factory that sets or reads a field. It is passed, not imported:
// the editor is a chunk of its own (dist/decklight-edit.js), and a module-
// level object would be one object per chunk.
//
// Types only: nothing here runs.

/**
 * @typedef {object} Runtime
 *
 * The speaker view (speaker.js), whose popup is another window:
 * @property {Window | null} [speakerWin] the popup, while one is open. Set by speaker.js when it opens or
 *   subscribes one, and by engine.js when it opens one
 * @property {((state: object) => void) | null} [speakerCb] the popup's own callback, which the deck
 *   calls with its state on every move. Set by speaker.js when the popup subscribes
 * @property {() => void} [notifySpeaker] tell the popup the deck moved. Set by speaker.js, called by
 *   engine.js after every move
 * @property {(timings: Array<{ slide: number, seconds: number }>) => Promise<void>} [saveTimings] a
 *   rehearsal's timings, into the deck file. Set by editmode.js when the edit server owns the file;
 *   absent, speaker.js keeps them in this browser
 * @property {number} [deckRev] how many times slides were swapped in place by an outside edit, so the
 *   speaker view's previews load the deck again. Set by editmode-reload.js, read by speaker.js
 * @property {{ words: string, next: string | null, missing?: string } | null} [yourLine] a line you say yourself (or, with `missing`, one of that recorded voice with no take), while
 *   the narration waits for it (SPEC DIALOGUE). Set by narration-live.js, read by speaker.js
 * @property {((dir: number) => boolean) | null} [stepHook] while the narration waits for your line, it
 *   is handed → (+1) and ← (-1) first, and answers true when it took the key. Set by
 *   narration-live.js, asked by engine.js's next() and prev()
 *
 * The phone remote (phone-clicker.js):
 * @property {string | null} [remoteQr] the phone remote's QR address, or null when the remote is off.
 *   Set by phone-clicker.js from the server's ping; read by speaker.js and narration.js
 * @property {{ remote: (key: string) => boolean, state: object | null, onChange?: () => void }} [recorder]
 *   the microphone recorder, which the phone's next and retake drive. Set by narration.js; read by
 *   phone-clicker.js, which sets its `onChange`
 *
 * Slide ops made in place (editmode-slideops.js, editmode-reload.js):
 * @property {() => boolean} [slideOpsInPlace] whether a slide op may be applied to the page without a
 *   reload: not in a deck of chapters or a playlist. Set by engine.js
 * @property {() => void} [afterSlideOp] what the engine redraws after one. Set by engine.js
 *
 * The engine's own hooks, set late in init() and called from the instance's methods:
 * @property {() => void} [afterSync] after `sync()`: the bleed is measured again. Set by engine.js
 * @property {() => void} [reportToParent] after a move, an embedded deck tells the page around it
 *   where it is. Set by engine.js, only when embedded
 * @property {() => void} [onSpeakerWin] the deck learned which window the speaker view is (a popup
 *   that subscribed after a reload). Set by engine.js, called by speaker.js
 * @property {() => void} [reflow] fit the stage again now: what the resize observer runs, for a
 *   change that is not a resize (a docked panel's gutter). Set by engine.js; called by every docked
 *   panel, and by tools/video.mjs after it sizes the deck
 * @property {() => void} [redrawSteps] number a run's steps again from the slides as they are now.
 *   Set by engine.js; called by it and by slide-settings.js
 * @property {*} [slideMedia] the slides' video and audio driver. Set by engine.js; options-tab.js tells it
 *   a clip's ask changed
 * @property {*} [figures] the counting figures' driver (`start`, `stop`, `finish`, `running`, `tick`).
 *   Set by engine.js; read by it and by options-tab.js
 * @property {*} [travel] the travelling tokens' driver (`tick`, `running`, `finish`, `tokenOf`). Set by
 *   engine.js
 * @property {*} [deckCheck] the deck check (deckcheck.js). Set by engine.js
 *
 * The editor's tools, set when the editor installs (editor-tools.js, install-editor.js):
 * @property {*} [recordingTools] iPhone capture and saved-take review factories
 * @property {*} [clipboard] the deck's own clipboard; the overview holds a slide on it. Read by engine.js
 * @property {*} [addContent] Add (add-content.js)
 * @property {*} [blockResize] resizing a block (block-resize.js)
 * @property {*} [deckSettings] Deck settings (deck-settings.js)
 * @property {*} [pictures] pictures and backgrounds (pictures.js)
 * @property {*} [shapes] the shapes editor (shapes.js). several.js reads it
 * @property {*} [canvas] the free canvas (canvas.js)
 * @property {*} [inspector] the inspector (inspector.js)
 * @property {*} [buildEdit] a build changed in place (build-edit.js)
 * @property {*} [fixReview] a fix's review, before and after (fixreview.js)
 * @property {() => *} [selection] what is selected
 * @property {() => Array<*>} [selectionAll] everything selected, the primary first
 * @property {(node: Element, opts?: object) => void} [selectNode] select a node inside a block, as the
 *   breadcrumb does
 *
 * The fields with no reader in src/ are there for the render harnesses and tools/video.mjs, which
 * reach this object through `Decklight.__runtime(root)` (below).
 */

// THE TEST HOOK. `Decklight.__runtime(root)` hands a harness this object for
// the deck on `root`, and is null unless the page was loaded with
// `?decklight-test`, or with `?capture` (a render by decklight's own tools,
// tools/video.mjs among them). A deck's script cannot come to depend on it:
// it does not choose the address its deck is opened at.

// The window globals the speaker view uses are not here and cannot be: the
// popup is another window, and a window reaches another only through its
// globals. speaker.js sets them:
//   window.__decklightBridge        on the deck's window: what the popup reads and drives
//   window.__decklightSpeakerRec    on the popup: the deck's palette starts its recorder
//   window.__decklightSpeakerToggle on the popup: the deck's ⌥⏎ flips its mode
//   window.__decklightSpeakerScript on the popup: the deck opens its script view

export {};
