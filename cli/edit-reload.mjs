// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { basename, dirname, resolve } from 'node:path';
import { PKG_ROOT } from './pkg.mjs';
import { readFileSync, watch } from 'node:fs';
import { createDeckRoutes } from './deck-routes.mjs';
import { agentPermission } from './agents.mjs';
import { describeReload } from './edit.mjs';

export function createLiveReload(srv) {
  const { agentAsks, agentModelState, agents, commitState, deckPath, deckUrl, followOutside, history, noTrust, readDeck, refreshDirty, review, token } = srv;
  // ── live reload: watch the deck, broadcast SSE (debounced — editors fire
  // multiple fs events per save) ─────────────────────────────────────────
  const editorFile = resolve(PKG_ROOT, 'dist/decklight-edit.js');
  let editorVersion = null;
  try { editorVersion = / · ([^\s]+) \*\//.exec(readFileSync(editorFile, 'utf8').split('\n', 1)[0])?.[1] ?? null; }
  catch { /* a source checkout can run the CLI before the runtime is built */ }
  const deck = createDeckRoutes(deckPath, {
    noTrust,
    locked: () => noTrust || srv.locked,
    review,
    editorVersion,
    extras: async () => {
      refreshDirty();
      return noTrust ? {
      // No-trust mode names nothing that edits: no roster, no history, no
      // git. What the page needs is whether the phone remote is on
      // (NO_TRUST#REMOTE: the clicker, and the QR in the speaker view) and
      // whether this deck can ever leave the mode.
      phone: !!token,
      container: !!srv.container,
    } : {
      deck: deckUrl,
      phone: !!token,
      container: !!srv.container,
      ...history.counts(), git: srv.gitOn,
      // What the player's one push nudge reads. Computed once, like everything
      // else on ping: the toast is threshold-driven, not live.
      remote: srv.measuredRemote,
      // with the model each runs on (#918): null for the agent's own default,
      // `takesModel: false` for one whose CLI has no flag for it
      agents: agents.map((a) => ({ name: a.name, label: a.label, ...agentModelState(a), ...agentPermission(a) })),
      // which one A reaches for, so the picker opens on it rather than
      // defaulting to the first detected agent every session (#125)
      preferredAgent: srv.agentPref ?? null,
      agentBusy: srv.agentJob && { agent: srv.agentJob.agent, label: srv.agentJob.label, model: srv.agentJob.model, prompt: srv.agentJob.prompt, startedAt: srv.agentJob.startedAt, id: srv.agentJob.id },
      // the long jobs a page that loads mid-run can still stop
      exportBusy: srv.exportJob,
      enhanceBusy: !!srv.enhancing,
      reviewBusy: !!srv.reviewing,
      agentAsks,
      // a quick fix waiting for review: a page that loads mid-review opens it again
      candidate: srv.fixReview?.held() ? { id: srv.fixReview.held().id } : null,
      wizards: await srv.configurableEngines(),
      // What is uncommitted, so a deck that loads mid-session shows the
      // chip without waiting for the next tick to broadcast one.
      commit: commitState(),
      };
    },
  });
  const clients = deck.channel;
  const broadcast = deck.broadcast;


  let pending = null;
  let quietWrite = null; // the bytes of a write that updates the page itself (themeMarkRoute, cli/edit-look.mjs)
  // An agent working on a fix held for review (#907) edits the deck file in
  // place, and the file goes back to what it was when it is done: no page
  // reloads for any of it, because nothing it wrote has landed.
  let holding = false;
  // The deck as the pages show it: the bytes the last change sent them to.
  // An outside edit is measured against it. Kept apart from `knownDeck`,
  // which is the voice folders' and stands still through an agent's run.
  let shownDeck = null;
  try { shownDeck = readDeck(); } catch { /* not there yet: the first change reloads */ }
  // The DIRECTORY, not the file. A path watch follows the inode, and an
  // atomic write — temp file + rename, which is how an agent's editor and
  // most careful tools save — replaces the inode: the watcher then sits deaf
  // on the old one, and every later edit, restore included, reloads nobody.
  // Found in 0.7.0 manual testing as "restore worked but the deck kept
  // showing the old slides". A directory watch names the entry that changed
  // and survives any number of replacements.
  watch(dirname(deckPath), (kind, filename) => {
    if (filename && filename !== basename(deckPath)) return;
    clearTimeout(pending);
    pending = setTimeout(() => {
      // No-trust mode serves the audited bytes, never the disk: a file that
      // changed underneath it is not reloaded, because that would be new
      // bytes under the old label. A pull re-audits.
      if (noTrust) return;
      if (holding) return;
      // an edit from outside the server moves the recordings with its slides
      // (#954); one the server wrote itself reads as no change here
      const followed = followOutside();
      broadcast('history', history.counts());
      refreshDirty();
      const voices = followed?.error ? `🎙 ${followed.error}` : followed?.said?.length ? `🎙 ${followed.said.join('; ')}` : null;
      // A QUIET write is one the pages update themselves in place, which must
      // not reload: a theme marked from the open picker (a reload closes the
      // picker the author is still choosing in), or a notes save, whose new
      // notes every page is sent as a `notes` event. Skipped only when
      // the file is still exactly what that write put there; any other change
      // since (an editor save, an undo) reloads as it always has.
      const quiet = quietWrite;
      quietWrite = null;
      let now = null;
      try { now = readFileSync(deckPath, 'utf8'); } catch { /* gone — reload says so */ }
      if (quiet !== null && now === quiet) { shownDeck = now; srv.lastWrite = null; console.log('  changed → updated in place, no reload'); return; }
      // The message names what wrote the file (`describeReload`): the page
      // stashes it with its debug log and says it first thing after the
      // reload. An outside edit is read against what the pages show: only
      // slides' own markup changed, and they are swapped in place (`patch`);
      // else the reload carries where each slide went (`land`). An older
      // page reloads on any message, as it always did.
      const why = describeReload({ write: srv.lastWrite, agent: srv.agentJob, before: shownDeck, after: now });
      if (now !== null) shownDeck = now;
      srv.lastWrite = null;
      if (!why) { console.log('  changed → nothing the slides show, no reload'); return; }
      // recordings that moved with the slides reload with them (#978)
      if (voices) { why.reload += ` — ${voices}`; delete why.patch; }
      clients.raw(`data: ${JSON.stringify(why)}\n\n`);
      console.log(why.patch
        ? `  changed → ${why.reload} · in place × ${clients.size}`
        : `  changed → reload × ${clients.size} — ${why.reload}${why.from ? ` (page ${why.from})` : ''}`);
    }, 150);
  });
  return {
    editorFile,
    get editorVersion() { return editorVersion; },
    deck,
    clients,
    broadcast,
    get quietWrite() { return quietWrite; }, set quietWrite(v) { quietWrite = v; },
    get holding() { return holding; }, set holding(v) { holding = v; },
  };
}
