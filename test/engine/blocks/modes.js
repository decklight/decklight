// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render:blocks: its modes, in the order verify runs them, each with
// the file in this folder that holds it. A new mode is its file and one line
// here; a mode with `&` is the same file, run with more in its query string.
// what is on a slide: selecting, moving, adding and pasting, pictures and options, colours and brands, the Builds tab
engineModes('blocks', {
  colors: 'colors.js',
  dscolors: 'dscolors.js',
  copystyle: 'copystyle.js',
  brandthemes: 'brandthemes.js',
  brandoffconfig: 'brandoffconfig.js',
  brandunlocked: 'brandoffconfig.js',
  designroles: 'designroles.js',
  inspectpick: 'inspectpick.js',
  movemenu: 'movemenu.js',
  movekeys: 'movemenu.js',
  movedrag: 'movemenu.js',
  moveinplace: 'movemenu.js',
  movereselect: 'movemenu.js',
  moveatdepth: 'movemenu.js',
  bgindex: 'bgindex.js',
  addmenu: 'addmenu.js',
  turninto: 'turninto.js',
  addcolumn: 'addcolumn.js',
  addpaste: 'addpaste.js',
  addslidekinds: 'addslidekinds.js',
  multiselect: 'multiselect.js',
  pictureresize: 'pictureresize.js',
  picturefit: 'pictureresize.js',
  blockresize: 'blockresize.js',
  elementpaste: 'elementpaste.js',
  slidepaste: 'slidepaste.js',
  picturealt: 'pictureresize.js',
  picturebg: 'pictureresize.js',
  picturepaste: 'pictureresize.js',
  pictureslidetab: 'pictureresize.js',
  chartdata: 'chartdata.js',
  codeoptions: 'codeoptions.js',
  videooptions: 'videooptions.js',
  terminaloptions: 'terminaloptions.js',
  figureoptions: 'figureoptions.js',
  dupkeys: 'dupkeys.js',
});
