// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render:palette: its modes, in the order verify runs them, each with
// the file in this folder that holds it. A new mode is its file and one line
// here; a mode with `&` is the same file, run with more in its query string.
engineModes('palette', {
  palette: 'palette.js',
  paletteinput: 'paletteinput.js',
  palettecategories: 'palettecategories.js',
  paletteplain: 'palettecategories.js',
  settings: 'settings.js',
  decksettings: 'decksettings.js',
  findreplace: 'findreplace.js',
  deckcheck: 'deckcheck.js',
  display: 'display.js',
  exclusive: 'exclusive.js',
  presenterkeys: 'presenterkeys.js',
  touchmenu: 'touchmenu.js',
  a11y: 'a11y.js',
  contextmenu: 'contextmenu.js',
  commit: 'commit.js',
  agentlog: 'agentlog.js',
  enhance: 'enhance.js',
  reviewpanel: 'reviewpanel.js',
  agentreview: 'agentreview.js',
  designsystems: 'designsystems.js',
  marketplaces: 'marketplaces.js',
  skeys: 'skeys.js',
  'skeys&nosrv': 'skeys.js',
  speaker: 'speaker.js',
});
