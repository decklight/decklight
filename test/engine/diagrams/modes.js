// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render:diagrams: its modes, in the order verify runs them, each with
// the file in this folder that holds it. A new mode is its file and one line
// here; a mode with `&` is the same file, run with more in its query string.
// inside a diagram: its shapes, wires, labels and concepts
engineModes('diagrams', {
  labeledit: 'labeledit.js',
  concepts: 'concepts.js',
  conceptsfind: 'conceptsfind.js',
  shapedrag: 'shapedrag.js',
  shapeadd: 'shapedrag.js',
  shaperesize: 'shaperesize.js',
  shapeorder: 'shapeorder.js',
  canvas: 'canvas.js',
  severalshapes: 'severalshapes.js',
  shapegroup: 'shapegroup.js',
  groupbuild: 'groupbuild.js',
  connectors: 'connectors.js',
  connectmenu: 'connectors.js',
  wirelabel: 'connectors.js',
  linestyle: 'linestyle.js',
  guides: 'connectors.js',
});
