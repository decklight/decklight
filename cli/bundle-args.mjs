// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// `decklight bundle`: what the command line asks for. Its help text, and the
// arguments read into one plain object the steps in cli/bundle.mjs take from.

import fs from 'node:fs';
import path from 'node:path';
import { makeFail } from './util.mjs';
import { AUDIO_CHOICES } from './bundle-audio.mjs';

const fail = makeFail('bundle');

export const BUNDLE_HELP = `decklight bundle — flatten deck(s) into one self-contained HTML file

Usage:
  decklight bundle <deck.html> [-o out.html] [--audio [original|aac|opus]] [--sign] [--deck] [--themes current|all|…]
  decklight bundle <deck.html> --module <title | n> [-o out.html] [--audio …] [--themes …]
  decklight bundle <deck.html> --all [-o out.html] [--title "…"] [--themes …]
  decklight bundle <a.html> <b.html> … [-o out.html] [--title "…"] [--themes …]

Options:
  --languages <all|fr,es>
                   carry the deck's translations too (decklight translate):
                   each as a self-contained file of its own beside the output
                   (out.html, out.fr.html), its language switch linking the
                   others. Without it the file is one language and shows no switch
  -o <file>        output path (default: <deck>-standalone.html, or
                   <deck>-course.html when merging)
  --all            follow the deck's playlist and merge EVERY module into
                   one single-file presentation (in-file module menu via
                   data-module markers)
  --sign           sign the output with Sigstore keyless and write a detached
                   <out>.sig beside it. There are no keys: signing mints a
                   short-lived certificate against an OIDC identity — the
                   ambient token in CI, or SIGSTORE_ID_TOKEN — and needs the
                   network. Plain bundle neither signs nor warns: offline-clean
                   by default, never silently unsigned.
  --deck           also write <out>.decklight — the deck, its signature and a
                   manifest as ONE file, which is what gets forwarded. Implies
                   --sign, because the container is the signed artifact. A
                   .decklight renamed to .html still plays in a browser: the
                   deck comes first in the file and the metadata is appended.
  --module <t|n>   bundle one chapter of the deck: the slides from its
                   <section data-module="…"> up to the next one, named by
                   title or by number. The chapter's narration comes with it,
                   renumbered to its slides (--audio carries it inside)
  --title <t>      <title> for the multi-module deck
  --transform <name>  run an installed build-time transform (decklight library
                   add transform <name>) on the deck's own source before anything else
                   is inlined — repeatable, applied in the order given
  --themes <sel>   which shipped themes to embed:
                     current       just the deck's linked theme (default)
                     all           every theme in the deck's themes/ directory
                     name,name,…   an explicit list (the deck's linked theme
                                   stays active when included, else the first)
                   every theme the deck MARKS ("markedThemes") is embedded as
                   well, whichever you choose
  --theme <name>   the theme the bundle opens on — a shipped theme (embedded
                   alongside the others) or one the deck marks
  --audio [how]    carry the narration's recorded audio inside the file, so
                   it plays from disk with nothing beside it:
                     original      the files as recorded (the default)
                     aac           mono AAC at 32 kbps, ~4 KB a second of
                                   voice, plays in every browser
                     opus          mono Opus at 24 kbps, ~3 KB a second,
                                   the smallest (Safari from 17)
                   aac and opus need ffmpeg and cost some quality. Off by
                   default: a talk's audio is tens of MB, so it stays beside
                   the deck and the bundle names the folder to send with it
                   (--no-audio says so explicitly)
  --allow-missing-design-systems
                   bundle even when a design system the deck uses cannot be
                   read on this machine: it is left out, and the slides that
                   name its layouts render plainly wherever the file opens
  --allow-missing-fonts
                   bundle even when a font the deck references cannot be read
                   on this machine: it is left out, and the theme's own font
                   stack shows wherever the file opens
  --allow-outside <dir>
                   also carry files the deck references from <dir>, a folder
                   outside the deck's own (shared assets one level up, say).
                   Repeatable. Without it a bundle reads only files inside the
                   deck's folder, and a reference that leaves it, or names a
                   hidden file, stops the bundle
`;

/**
 * The arguments, read in order. An unknown flag, a value flag missing its
 * value, a folder that is not one, and combinations that cannot mean anything
 * fail here, before a file is read.
 */
export function parseBundleArgs(argv) {
  const o = {
    inputs: [], outPath: null, themesSel: 'current', all: false, mergedTitle: null, sign: false, deckFile: false,
    openOn: null, allowMissingSystems: false, allowMissingFonts: false, allowOutside: [], audioChoice: null,
    moduleWant: null, transformNames: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-o') o.outPath = argv[++i];
    else if (a === '--themes') o.themesSel = argv[++i];
    else if (a === '--theme') o.openOn = argv[++i];
    else if (a === '--all') o.all = true;
    else if (a === '--transform') o.transformNames.push(argv[++i]);
    else if (a === '--sign') o.sign = true;
    // --deck implies --sign rather than erroring on the pair: the container IS
    // the signed artifact, so an unsigned one would be a zip wearing the name of
    // an attestation. Naming the implication beats refusing the obvious command.
    else if (a === '--deck') { o.deckFile = true; o.sign = true; }
    else if (a === '--title') o.mergedTitle = argv[++i];
    else if (a === '--module') {
      o.moduleWant = argv[++i];
      if (o.moduleWant == null || o.moduleWant.startsWith('-')) fail('--module takes a chapter: its title, or its number');
    }
    else if (a === '--allow-missing-design-systems') o.allowMissingSystems = true;
    else if (a === '--allow-missing-fonts') o.allowMissingFonts = true;
    else if (a === '--allow-outside') {
      const dir = argv[++i];
      if (dir == null || dir.startsWith('-')) fail('--allow-outside takes a folder');
      const abs = path.resolve(dir);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) fail(`--allow-outside: no such folder: ${dir} (${abs})`);
      o.allowOutside.push(abs);
    }
    // `--audio` alone is the files as recorded; a codec after it re-encodes them
    else if (a === '--audio') o.audioChoice = AUDIO_CHOICES.includes(argv[i + 1]) ? argv[++i] : 'original';
    else if (a === '--no-audio') o.audioChoice = null;
    else if (!a.startsWith('-')) o.inputs.push(a);
    else fail(`unknown argument: ${a}`);
  }
  if (!o.inputs.length) fail('no deck given');
  if (o.all && o.inputs.length > 1) fail('--all takes a single deck (it follows that deck’s playlist)');
  if (o.moduleWant != null && o.inputs.length > 1) fail('--module takes a single deck (it bundles one chapter of it)');
  return o;
}
