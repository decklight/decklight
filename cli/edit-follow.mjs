// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The voice folders follow the slides: when an edit moves, adds or removes a
// slide, each recorded voice folder is renumbered to match (#916, #920, #954).
// One factory handed the edit server's context (cli/edit.mjs `srv`); the
// deck the server last knew (`knownDeck`), whether a hold is in flight and the
// agent's job are read off it when used, so they are always current.

import { dirname } from 'node:path';
import { slideRenumber } from './commit-split.mjs';
import { deckOutline } from './commit-message.mjs';
import { oneline } from './git.mjs';
import { configuredTrackDirs } from './edit.mjs';
import { applyPlans, voiceFolders, planSteps, movesRenumber, followedSaid } from '../tools/voice-renumber.mjs';

export function createVoiceFollow(srv) {
  const { deckPath, history, noTrust, readDeck } = srv;

  /**
   * The voice folders follow an edit that rewrote the deck at once — an
   * agent's (#920) — as a slide op's do (#916): where each slide went is read
   * off the sections before and after (slideRenumber), never off the audio,
   * so a stale take moves with its slide too. The deck is already written, so
   * nothing here can refuse it: a folder that cannot follow is left exactly
   * as it was and said, and realign is still there for it.
   *
   * `null` when no slide moved; else `{ voices, said, renumber }`: the steps
   * that undo the moves (for the edit's undo entry), one line per folder, and
   * Map dir → renumbering for the folders that moved — or `{ error }`.
   */
  const followSlides = (before, after) => {
    const pairs = slideRenumber(before, after);
    if (!pairs.length) return null;
    const deckDir = dirname(deckPath);
    const dirs = voiceFolders(deckPath, [...configuredTrackDirs(before), ...configuredTrackDirs(after)]);
    const r = planSteps(deckDir, dirs.map((dir) => ({ dir, pairs })));
    if (r.error) return { error: `${r.error} — they were left where they were; realign them from the narration panel` };
    if (!r.plans.length) return null;
    try { applyPlans(deckDir, r.plans); } catch (e) {
      return { error: `the recordings could not follow the slides — ${oneline(e)} — they were left where they were` };
    }
    const was = deckOutline(before).length, now = deckOutline(after).length;
    const said = r.plans.map((p) => followedSaid(p, pairs, was, now)).filter(Boolean);
    const renumber = new Map(r.plans.map((p) => [p.dir, movesRenumber(pairs)]));
    return { voices: r.plans.map((p) => p.inverse), said, renumber };
  };

  /**
   * The voice folders follow an edit made OUTSIDE this server (#954) — a
   * terminal agent, a text editor — as they follow an `A`-panel agent's: read
   * against the last deck the server knew, on the file watch and before an
   * outside commit. The move is an undo entry, so Z puts the files back with
   * the deck. Other outside edits have their own undo entry too.
   * Skipped while a held fix or this server's agent is writing; its route
   * owns that entry.
   */
  const followOutside = (current) => {
    if (noTrust || srv.holding || srv.agentJob) return null;
    let now = current;
    try { now ??= readDeck(); } catch { return null; }
    const was = srv.knownDeck;
    srv.knownDeck = now;
    if (was === null || was === now) return null;
    let followed = null;
    try { followed = followSlides(was, now); } catch (e) { followed = { error: oneline(e) }; }
    const entry = followed?.voices ? { deck: was, voices: followed.voices } : was;
    const meta = { what: 'a change made outside the editor', ...(followed?.voices ? {} : { stretch: 'outside' }) };
    history.record(entry, meta, now);
    for (const line of followed?.said ?? []) console.log(`  narration: ${line}`);
    if (followed?.error) console.log(`  narration: ${followed.error}`);
    return followed;
  };

  return { followSlides, followOutside };
}
