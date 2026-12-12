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
 */

// The window globals the speaker view uses are not here and cannot be: the
// popup is another window, and a window reaches another only through its
// globals. speaker.js sets them:
//   window.__decklightBridge        on the deck's window: what the popup reads and drives
//   window.__decklightSpeakerRec    on the popup: the deck's palette starts its recorder
//   window.__decklightSpeakerToggle on the popup: the deck's ⌥⏎ flips its mode
//   window.__decklightSpeakerScript on the popup: the deck opens its script view

export {};
