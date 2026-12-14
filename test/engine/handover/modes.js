// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render:handover: its modes, in the order verify runs them, each with
// the file in this folder that holds it. A new mode is its file and one line
// here; a mode with `&` is the same file, run with more in its query string.
engineModes('handover', {
  exportpptx: 'exportpptx.js',
  exportreconnect: 'exportreconnect.js',
  exportfail: 'exportpptx.js',
  exportvideo: 'exportvideo.js',
  exportmodule: 'exportmodule.js',
  publish: 'publish.js',
});
