// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// decklight config — settings of this machine that are the person's to make,
// at the terminal, never from a deck's page.
//
//   decklight config editor                     what is chosen, and what this machine offers
//   decklight config editor '<command>'         a command of your own, with {file}, {line}, {column}
//   decklight config editor vscode|cursor|zed|env
//   decklight config editor --forget
//
// The code editor's own command (PRESENTING_EDITING, Open in your editor) is
// a program decklight starts, so it is set here: the page can pick among the
// editors this machine has, and nothing it sends can name a program.

import { detectEditors, loadEditorChoice, saveEditorChoice, checkChoice, choiceLabel, editorConfigPath, EDITORS } from './code-editor.mjs';

const USAGE = `decklight config — this machine's settings, set at the terminal

Usage:
  decklight config editor                    the code editor chosen, and the ones this machine has
  decklight config editor '<command>'        a command of your own: decklight fills in {file},
                                             {line} and {column}, and runs it without a shell
  decklight config editor vscode|cursor|zed|env
                                             one of the editors by name (env: $VISUAL or $EDITOR)
  decklight config editor --forget           no editor chosen: the next "Open in your editor" asks

EXAMPLE: decklight config editor 'subl {file}:{line}:{column}'
EXAMPLE: decklight config editor 'idea --line {line} --column {column} {file}'

A command of your own is only ever set here: a deck's page can choose among the
editors this machine has, and never a command.`;

function editorMain(rest, { env, log, err }) {
  if (rest.includes('--forget')) {
    saveEditorChoice(null, env);
    log('code editor: none chosen — the next "Open in your editor" asks');
    return 0;
  }
  const value = rest.join(' ').trim();
  if (!value) {
    const chosen = loadEditorChoice(env);
    log(`code editor: ${chosen ? choiceLabel(chosen, { env }) : 'none chosen yet'}${chosen?.editor === 'custom' ? ` — ${chosen.template}` : ''}`);
    for (const e of detectEditors({ env }).filter((x) => x.id !== 'custom')) {
      log(`  ${e.id.padEnd(7)} ${e.label}${e.note ? ` (${e.note})` : ''}${e.blocked ? ` — not offered: ${e.blocked}` : ''}`);
    }
    log(`  a command of your own: decklight config editor '<command with {file}>'`);
    log(`  (kept in ${editorConfigPath(env)})`);
    return 0;
  }
  const named = EDITORS.some((e) => e.id === value) || value === 'env';
  let choice;
  try { choice = checkChoice(named ? { editor: value } : { editor: 'custom', template: value }); } catch (e) {
    err(`decklight config editor: ${e.message}`);
    return 1;
  }
  if (named) {
    const offered = detectEditors({ env }).find((e) => e.id === value);
    if (!offered) { err(`decklight config editor: ${choiceLabel(choice, { env })} is not on this machine`); return 1; }
    if (offered.blocked) { err(`decklight config editor: ${offered.blocked}`); return 1; }
  }
  saveEditorChoice(choice, env);
  log(`code editor: ${choiceLabel(choice, { env })}${choice.editor === 'custom' ? ` — ${choice.template}` : ''}`);
  return 0;
}

export async function configMain(argv = [], { env = process.env, log = console.log, err = console.error } = {}) {
  const [what, ...rest] = argv;
  if (!what || what === '--help' || what === '-h' || rest.includes('--help') || rest.includes('-h')) { log(USAGE); return 0; }
  if (what === 'editor') return editorMain(rest, { env, log, err });
  err(`decklight config: no setting called "${what}"\n${USAGE}`);
  return 1;
}
