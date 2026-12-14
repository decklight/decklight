// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render:narration: its modes, in the order verify runs them, each with
// the file in this folder that holds it. A new mode is its file and one line
// here; a mode with `&` is the same file, run with more in its query string.
engineModes('narration', {
  narration: 'narration.js',
  nonarration: 'narration.js',
  panel: 'panel.js',
});
