// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render:themes: its modes, in the order verify runs them, each with
// the file in this folder that holds it. A new mode is its file and one line
// here; a mode with `&` is the same file, run with more in its query string.
engineModes('themes', {
  decktheme: 'decktheme.js',
  themepicker: 'themepicker.js',
  markedread: 'markedread.js',
  dsrecommended: 'dsrecommended.js',
  fonts: 'fonts.js',
  fontslegacy: 'fonts.js',
  fontswrite: 'fonts.js',
  dslook: 'dslook.js',
  bleed: 'bleed.js',
  bleedoff: 'bleed.js',
  added: 'added.js',
  browse: 'browse.js',
  nobrowse: 'browse.js',
  wizard: 'wizard.js',
});
