// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render:sources: its modes, in the order verify runs them, each with
// the file in this folder that holds it. A new mode is its file and one line
// here; a mode with `&` is the same file, run with more in its query string.
engineModes('sources', {
  inspector: 'inspector.js',
  inspectortabs: 'inspectortabs.js',
  slidesettings: 'slidesettings.js',
  slidemorph: 'slidemorph.js',
  sourcesedit: 'sourcesedit.js',
});
