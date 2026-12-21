// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render:navigation: its modes, in the order verify runs them, each with
// the file in this folder that holds it. A new mode is its file and one line
// here; a mode with `&` is the same file, run with more in its query string.
engineModes('navigation', {
  overviewedit: 'overviewedit.js',
  overviewplain: 'overviewedit.js',
  restore: 'restore.js',
  historydetails: 'historydetails.js',
  historycaptions: 'historycaptions.js',
  historychanges: 'historychanges.js',
  historybuilds: 'historybuilds.js',
  historysteps: 'historysteps.js',
  'historysteps&nogit': 'historysteps.js',
  'historysteps&cold': 'historysteps.js',
  escapeall: 'escapeall.js',
  hidden: 'hidden.js',
  'hidden&all': 'hidden.js',
  emptydeck: 'emptydeck.js',
  'emptydeck&print': 'emptydeck.js',
  videoslide: 'videoslide.js',
  'videoslide&print': 'videoslide.js',
  shiftarrows: 'shiftarrows.js',
  chapters: 'chapters.js',
  chaptersplaylist: 'chaptersplaylist.js',
  chapterslabel: 'chapterslabel.js',
  'chapterslabel&numbers': 'chapterslabel.js',
  'chapterslabel&capture': 'chapterslabel.js',
  'chapterslabel&capture&label': 'chapterslabel.js',
  'chapterslabel&capture=print': 'chapterslabel.js',
  'chapterslabel&capture=print&label': 'chapterslabel.js',
  'chapterslabel&print': 'chapterslabel.js',
  'chapterslabel&print&label': 'chapterslabel.js',
  pinch: 'pinch.js',
  chromescale: 'chromescale.js',
}, {
  // pages a mode here opens in a frame: loaded by name, never run on their own
  captionchild: 'historycaptions.js',
  buildchild: 'historybuilds.js',
});
