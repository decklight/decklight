// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { agentAsk } from './agents.mjs';
import { createRepo, exitPushLine, gitAsync, gitAutocommitAsync, inGitRepo, oneline, resolveGitMode } from './git.mjs';
import { basename, sep } from 'node:path';
import { reviewPathFor } from './review-store.mjs';
import { WIP_REF, nagText, planNag, wipLine } from './commit-flow.mjs';
import { startup } from './edit-banner.mjs';

export async function createGitCadence(srv) {
  const { args, deckPath, deckRel, gitQueue, noTrust, opt, root, runCommit } = srv;
 // its last result: { at, agent, findings, failed } — kept for Check deck… to re-ask

  // ── git autocommit — the durable record, independent of undo/redo ──────
  const noGit = args.includes('--no-git');
  const wantGit = args.includes('--git');
  const commitEvery = Math.max(5, Number(opt('--commit-every', 300)) || 300);
  // Commit subjects written by an agent, from the deck's diff. Two levels:
  //
  //  - ON CLICK, by default: the commit window's "write it for me" asks the
  //    agent installed on this machine when — and only when — it is pressed,
  //    and its tooltip names the agent and says the changes go to it (and may
  //    go on to its provider). Nothing leaves without that click.
  //  - AUTOMATIC, with --commit-messages: the window drafts one as it opens,
  //    and every commit decklight makes on its own is given one.
  //
  // --no-commit-messages turns both off for the session. Nothing is stored:
  // the setting is the command line's, and the button is the consent.
  const subjectsOff = args.includes('--no-commit-messages');
  const wantMessages = !subjectsOff && args.includes('--commit-messages');
  // The agent a subject would be asked of — named in the button's tooltip, so
  // it is the SAME resolution describeWorking makes (agentAsk). Remembered per
  // preference: commitState goes out on every ping and SSE tick, and probing
  // PATH that often is waste.
  let describerFor = null, describerIs = null;
  const describer = () => {
    if (subjectsOff) return null;
    if (describerFor !== (srv.agentPref ?? '')) {
      const a = agentAsk(srv.agentPref ?? null, 'x');
      describerIs = a ? { name: a.name, label: a.label } : null;
      describerFor = srv.agentPref ?? '';
    }
    return describerIs;
  };

  /**
   * Every commit decklight authors ITSELF goes through here — the cadence, the
   * session bookends, the save that clears the way before an agent edit.
   *
   * One funnel, because the amend has to happen right after the commit while
   * the sha is still the tip, and a second call site that forgot to ask would
   * silently be the one that keeps saying "autosave". Commits made from an
   * AGENT'S OWN message do not come through here: they already say what
   * happened, and asking an agent to rewrite an agent's sentence is a call
   * that buys nothing.
   *
   * The describe is deliberately unawaited. The commit has landed by the time
   * this returns, which is the whole contract of autocommit — the subject is
   * an improvement that arrives late or not at all.
   */
  async function commitFiles(message, paths = alsoNow()) {
    try {
      return await runCommit(() => gitAutocommitAsync(deckPath, root, message, paths));
    } catch (error) {
      console.error('  git autocommit failed: ' + oneline(error));
      return null;
    }
  }

  async function ownCommit(message, also = []) {
    const paths = { also: [...alsoNow().also, ...also] };
    const made = await commitFiles(message, paths);
    if (!made) return false;
    pendingAttr = null;
    // Whatever wrote it — the overlay, an agent, a bookend — this stretch of
    // uncommitted work is over, so the nag re-arms for the NEXT one.
    resetEpisode();
    const sha = made;
    // no agent is asked in a folder the user has not let agents run in (folderAsk)
    if (wantMessages && sha && !srv.folderAsk()) {
      const template = message ?? `decklight: autosave ${basename(deckPath)}`;
      gitQueue.job('describeCommit', { cwd: root, sha, deckPath, template, agent: srv.agentPref })
        .then((subject) => { if (subject) console.log(`  git: subject → "${subject}"`); })
        .catch(() => { /* the commit stands; the wording was the optional part */ });
    }
    return true;
  }
  // timer (the old cadence) · agent (one commit per agent edit, the default) · off
  const gitMode = resolveGitMode(args);
  let gitOn = false;

  // ── the commit watch (cli/commit-flow.mjs) ──────────────────────────────
  // How often the snapshot is refreshed and the nag rule re-read. Far shorter
  // than the old commit cadence because nothing here writes history: a tick is
  // one `git diff --numstat` and, when the deck moved, one loose commit object.
  // The NAG is governed by its own rule, not by this interval — see planNag.
  const WATCH_EVERY_MS = 30_000;
  // …but never slower than the cadence the author asked for. `--commit-every`
  // governs `--git-mode timer` outright; in the default mode it is still the
  // knob for "how often should decklight look at my deck", so a tighter number
  // tightens the snapshot too. Without this the interval was a constant nobody
  // could reach, which is also what made it untestable end to end.
  const watchEveryMs = Math.min(commitEvery * 1000, WATCH_EVERY_MS);
  let dirtySince = 0;      // when this stretch of uncommitted work began
  let dirtyLines = 0;      // how much of the deck (and its sidecar) differs from HEAD
  let dirtySlides = null;  // { changed, added, removed } against HEAD, or null
  let dirtyFiles = [];     // which of them, by name beside the deck
  // The review sidecar rides the deck's own commits in write mode (REVIEW):
  // K, the agent's boundary and the session's bookends stage it beside the
  // deck when it changed, and the card counts its lines. The snapshot ref
  // stays deck-only: it is a backup of the thing being edited.
  const sidecarPath = reviewPathFor(deckPath);
  const sidecarRel = sidecarPath.slice(root.length + 1).split(sep).join('/');
  let pendingAttr = null;  // a .gitattributes decklight just wrote, until a commit carries it
  // The attribute's path RELATIVE TO ROOT, asked of git rather than computed
  // from two absolute paths: `--show-toplevel` answers in forward slashes and
  // the long form of a path, and `root` may be the short form of the same
  // directory (a Windows temp dir), so `relative()` between them walks out of
  // the repository and every git call that takes the result refuses.
  let attrPath = null;
  const attrRel = () => attrPath;
  const alsoNow = () => ({ also: [sidecarPath, ...(pendingAttr ? [pendingAttr] : [])] });
  const alsoRels = () => [sidecarRel, ...(pendingAttr ? [attrRel()] : [])].filter(Boolean);
  let nagged = false;      // the episode latch: asked once, then quiet
  let nagDismissed = false;
  let lastWip = null;      // the snapshot sha, so the ping can prove it exists
  /** A commit happened: this stretch of uncommitted work is over. */
  const resetEpisode = () => {
    dirtySince = 0; dirtyLines = 0; dirtyFiles = []; dirtySlides = null; nagged = false; nagDismissed = false;
    // the deck is what the last commit holds: the History panel marks the steps under it
    srv.history?.markCommitted();
  };
  /**
   * Re-read what is uncommitted, right now.
   *
   * Anything ANSWERING A QUESTION calls this rather than reporting the last
   * tick's numbers. The tick is 30s apart, and K is pressed the moment after an
   * edit: a cached "clean" would refuse to commit work that plainly exists,
   * which is the worst possible answer from the button whose whole job is to
   * commit it. The nag latch is deliberately untouched here — measuring is not
   * asking.
   */
  let measuring = null;
  let measuredAt = 0;
  let measuredRemote = null;
  function measureDirty() {
    if (measuring) return measuring;
    // the newest step as the measuring starts: an edit that lands while git is
    // asked is not in the answer, and must not be marked as committed by it
    const newest = srv.history?.newest();
    const pending = gitQueue.job('dirty', root, deckRel, alsoRels());
    measuring = pending.then(({ dirty, slides, remote }) => {
      if (!dirty.dirty) srv.history?.markCommitted(newest);
      measuredAt = Date.now();
      measuredRemote = remote;
      dirtySince = dirty.dirty ? (dirtySince || measuredAt) : 0;
      dirtyLines = dirty.lines ?? 0;
      dirtyFiles = (dirty.files ?? []).map((file) => basename(file));
      dirtySlides = slides;
      return dirty;
    }).finally(() => { measuring = null; });
    return measuring;
  }
  function refreshDirty() {
    if (!gitOn || stopping || measuring || Date.now() - measuredAt < 1000) return;
    measureDirty().then(() => srv.broadcast('commit', commitState()), (error) => {
      console.error('  git status failed: ' + oneline(error));
    });
  }
  /** What the deck knows about uncommitted work — ping and SSE both send this. */
  const commitState = () => ({
    dirty: dirtySince > 0,
    committing: srv.gitCommitting,
    lines: dirtyLines,
    files: dirtyFiles,
    slides: dirtySlides,
    sinceMs: dirtySince ? Date.now() - dirtySince : 0,
    nag: nagged && !nagDismissed,
    wip: lastWip,
    canWrite: gitOn && gitMode !== 'off',
    messages: wantMessages,
    // who "write it for me" would ask — null when the session turned subjects
    // off, or no agent is installed; `subjectsOff` says which
    describer: describer(),
    subjectsOff,
  });
  // Write mode's. A deck in no-trust mode is somebody else's: no repository
  // is created beside it, no snapshot is taken, nothing of it is committed.
  async function startGit() {
    if (noGit || !(wantGit || inGitRepo(root))) return;
    if (!inGitRepo(root)) {
      try {
        const wroteIgnore = createRepo(root);
        console.log(`  git: initialized a repository in ${root}${wroteIgnore ? ' (with a starter .gitignore)' : ''}`);
      } catch (e) {
        console.error(`  git init failed: ${String(e.stderr || e.message || e).slice(0, 160)}`);
      }
    }
    if (inGitRepo(root)) {
      gitOn = true;
      try {
        const prefix = await gitAsync(['rev-parse', '--show-prefix'], root);
        attrPath = '../'.repeat(prefix.split('/').filter(Boolean).length) + '.gitattributes';
      } catch { /* the attribute is left for its own commit */ }
      // The session bookends are the cadence's siblings: generic subjects for
      // moments nobody described, and in the default mode the snapshot covers
      // what they were covering. THE FIRST COMMIT IS NOT ONE OF THEM. A
      // repository decklight just created has no commits at all: there is no
      // HEAD for the snapshot to parent on, so this commit is how the deck
      // ENTERS history rather than an autosave of it.
      //
      // A deck git has never seen, in a repository that HAS history, is not
      // that case. It used to be committed here too, on whatever branch was
      // checked out, before anyone pressed anything: a scratch deck in a repo
      // landed on main. Whether a deck is versioned is the author's call, so it
      // stays untracked until K, and the snapshot (which needs only a HEAD, not
      // the deck in it) keeps it safe meanwhile; the chip already reads an
      // untracked deck as uncommitted work and asks once, like any other.
      const opening = await measureDirty();
      if (gitMode === 'timer') await ownCommit(`decklight: start editing ${basename(deckPath)}`);
      else if (opening.firstCommit) await ownCommit(`decklight: add ${basename(deckPath)}`);
      else lastWip = await gitQueue.job('snapshot', root, deckPath, deckRel) ?? lastWip;
      // The cadence no longer WRITES HISTORY. It used to commit every
      // --commit-every seconds, and what that produced was a column of
      // `decklight: autosave talk.html` in which no commit marked anything —
      // a backup wearing a history's clothes. The two jobs are now separate:
      // the tick takes a silent snapshot (refs/decklight/wip, off every branch)
      // so a crash still costs nothing, and asks ONCE per stretch of
      // uncommitted work whether you want to commit it. `--git-mode timer`
      // keeps the old cadence for anyone who wants the wall back.
      let ticking = false;
      setInterval(() => {
        if (srv.agentJob || stopping || ticking) return;              // never mid-run: see shouldCommit
        ticking = true;
        const tick = gitMode === 'timer' ? ownCommit() : commitWatchTick();
        tick.catch((error) => console.error('  git watch failed: ' + oneline(error)))
          .finally(() => { ticking = false; });
      }, gitMode === 'timer' ? commitEvery * 1000 : watchEveryMs).unref();
      startup('git',
        gitMode === 'timer'
          ? `auto-commit every ${commitEvery}s`
          : `snapshots on decklight/wip · ${opening.untracked ? `${basename(deckPath)} is not in git: K adds it` : 'commits on K'}`,
        gitMode === 'timer'
          ? `  git: auto-committing ${deckRel} every ${commitEvery}s (and on Ctrl-C)`
          : wipLine(deckRel, { untracked: opening.untracked }),
        'ok');
    }
  }
  let stopping = false;
  if (!noTrust) await startGit();
  /**
   * One tick: refresh the snapshot, and decide whether to ask.
   *
   * Order matters. The snapshot is taken FIRST and unconditionally, because it
   * is the safety net and must not depend on any nag rule being right. Only
   * then is the question considered — and `planNag` answers it once per episode,
   * so an ignored nag stays ignored instead of becoming a five-minute alarm.
   */
  async function commitWatchTick() {
    const d = await measureDirty();
    if (!d.dirty) { resetEpisode(); return; }
    if (!stopping) lastWip = await gitQueue.job('snapshot', root, deckPath, deckRel) ?? lastWip;
    if (planNag({ dirty: true, lines: dirtyLines, sinceMs: Date.now() - dirtySince, nagged, dismissed: nagDismissed })) {
      nagged = true;
      srv.broadcast('commit', commitState());
      console.log(`  git: ${nagText({ lines: dirtyLines, sinceMs: Date.now() - dirtySince })}`
        + ' — K in the deck commits it');
    }
  }

  async function stopServer() {
    if (stopping) return;
    stopping = true;
    try {
      await gitQueue.idle();
      if (gitOn) {
        if (gitMode === 'timer') await commitFiles('decklight: stop editing ' + basename(deckPath));
        else if ((await measureDirty()).dirty) {
          await gitQueue.job('snapshot', root, deckPath, deckRel);
          console.log('  git: ' + deckRel + ' has uncommitted changes — they are safe on '
            + WIP_REF.replace('refs/', '') + ' (git show decklight/wip:' + deckRel + ')');
        }
        const line = exitPushLine(await gitQueue.job('remote', root));
        if (line) console.log(line);
      }
    } catch (error) {
      console.error('  shutdown: ' + oneline(error));
    } finally { process.exit(0); }
  }
  process.on('SIGINT', stopServer);
  process.on('SIGTERM', stopServer);
  return {
    noGit,
    subjectsOff,
    wantMessages,
    describer,
    commitFiles,
    ownCommit,
    gitMode,
    get gitOn() { return gitOn; },
    get pendingAttr() { return pendingAttr; }, set pendingAttr(v) { pendingAttr = v; },
    attrRel,
    alsoNow,
    alsoRels,
    get nagDismissed() { return nagDismissed; }, set nagDismissed(v) { nagDismissed = v; },
    resetEpisode,
    get measuredRemote() { return measuredRemote; },
    measureDirty,
    refreshDirty,
    commitState,
    get stopping() { return stopping; },
    stopServer,
  };
}
