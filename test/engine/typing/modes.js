// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render:typing: its modes, in the order verify runs them, each with
// the file in this folder that holds it. A new mode is its file and one line
// here; a mode with `&` is the same file, run with more in its query string.
// write mode and words: the bar, typing and its emphasis, notes and their saving, lists and tables
engineModes('typing', {
  lockmode: 'lockmode.js',
  clipbadge: 'clipbadge.js',
  notrustmode: 'notrustmode.js',
  authoring: 'authoring.js',
  emphasis: 'emphasis.js',
  pasteclean: 'pasteclean.js',
  editbar: 'editbar.js',
  codeedit: 'codeedit.js',
  mathedit: 'mathedit.js',
  editor: 'editor.js',
  notessave: 'notessave.js',
  notesinplace: 'notesinplace.js',
  notesbuilds: 'notesbuilds.js',
  notesauto: 'notesauto.js',
  notesautofail: 'notesauto.js',
  heldreload: 'heldreload.js',
  savefail: 'savefail.js',
  slideinplace: 'slideinplace.js',
  outsideedit: 'outsideedit.js',
  esckeeps: 'esckeeps.js',
  debugreload: 'debugreload.js',
  notesreopen: 'notesreopen.js',
  notesreopenstale: 'notesreopen.js',
  typingdock: 'typingdock.js',
  editingtour: 'editingtour.js',
  editingtourwelcome: 'editingtour.js',
  welcomekeys: 'welcomekeys.js',
  links: 'links.js',
  listkeys: 'listkeys.js',
  listplain: 'listkeys.js',
  tablekeys: 'listkeys.js',
  tablemenu: 'listkeys.js',
  listmove: 'listkeys.js',
  neworderpoint: 'listkeys.js',
});
