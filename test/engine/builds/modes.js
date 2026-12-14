// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render:builds: its modes, in the order verify runs them, each with
// the file in this folder that holds it. A new mode is its file and one line
// here; a mode with `&` is the same file, run with more in its query string.
engineModes('builds', {
  linedraw: 'linedraw.js',
  dasheddraw: 'dasheddraw.js',
  drawfill: 'drawfill.js',
  nestedfills: 'nestedfills.js',
  rolefills: 'rolefills.js',
  dstemplates: 'dstemplates.js',
  dsedit: 'dsedit.js',
  connectdraw: 'connectdraw.js',
  buildsettings: 'buildsettings.js',
  buildorder: 'buildorder.js',
  drawstages: 'drawstages.js',
  buildpanel: 'buildpanel.js',
  buildselect: 'buildselect.js',
  buildreselect: 'buildselect.js',
  waitinghidden: 'waitinghidden.js',
});
