// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Review comments in a real browser (SPEC REVIEW).
//
// Three modes, and one thing that can only be checked here: the fingerprint the
// BROWSER computes for a slide has to be the one a tool reading the FILE
// computes, or a comment written in the deck cannot be found by `decklight
// comments` — silently, and only for some slides. The unit tests pin each
// reader on its own; a regex pretending to be a DOM would only prove that two
// regexes agree. So the browser's own index is carried out of the page and
// compared against the file reader here.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dumpPage, resultsOrExit } from './harness.mjs';
import { indexDeckFile } from '../cli/comments.mjs';
import { readFileSync } from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = path.join(here, 'review.html');

let bad = 0;
const run = async (mode, extra = '') => resultsOrExit(
  await dumpPage(`file://${page}?mode=${mode}${extra}`, {
    budget: 30_000, fileAccess: true, quietStderr: true, who: 'review-render',
  }), 'REVIEW', `mode=${mode}`);

// ── the seam ──────────────────────────────────────────────────────────────
{
  const r = await run('reviewer');
  const ok = r.PASS === true;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} reviewer   composer on the slide you are looking at=${r.saysWhichSlide}`
    + ` · what it posted carries the anchor=${r.anchoredToTheSlideOnScreen}`
    + ` · listed straight after=${r.listedAfterPosting} · the panel writes at its foot=${r.panelCanWrite}`
    + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));

  // The browser read this deck through the DOM; read the same file the way a
  // tool does and the two indexes must be identical, fingerprints included.
  const fromFile = indexDeckFile(readFileSync(page, 'utf8'));
  const fromDom = r.browserIndex ?? [];
  const same = JSON.stringify(fromFile) === JSON.stringify(fromDom);
  if (!same) bad++;
  console.log(`${same ? 'ok  ' : 'FAIL'} seam       the browser and the file agree on every slide's`
    + ` title and fingerprint (${fromDom.length} slides)`);
  if (!same) {
    console.error('  dom :', JSON.stringify(fromDom));
    console.error('  file:', JSON.stringify(fromFile));
  }
}

// ── the panel docks beside the slide ──────────────────────────────────────
{
  const r = await run('dock');
  const ok = r.PASS === true;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} dock       opens docked right=${r.defaultFloat}`
    + ` · docks right & reflows the stage=${r.dockedRight && r.stageReflowed}`
    + ` · the card really moves to the edge and fills it=${r.cardActuallyMoved && r.cardOnTheRightEdge && r.cardFillsGutter && r.cardFullHeight}`
    + ` · slide clear of the panel=${r.slideClearOfPanel}`
    + ` · deck still navigable=${r.arrowNavigatedDeck}`
    + ` · writes from the panel: box follows the slide=${r.boxFollowsTheSlide} ⇧M into it=${r.shiftMFocusesTheBox}`
    + ` typing keeps the slide=${r.typingDoesNotMoveTheDeck} posted on the slide on screen=${r.postedOnTheSlideOnScreen}`
    + ` listed=${r.listedFromThePanel} box kept=${r.boxEmptiedAndKept} Esc closes and keeps the draft=${r.escClosesThePanel && r.draftKept}`
    + ` · gutter released on close=${r.gutterReleased}`
    + ` · placement remembered=${r.persisted && r.restoredPlacement}`
    + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
}

// ── the deck moves under the comments ─────────────────────────────────────
{
  const r = await run('moved', '&seed');
  const ok = r.PASS === true;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} moved      found the moved slide=${r.foundTheMovedSlide}`
    + ` · flagged the edited one=${r.flaggedTheEdited}`
    + ` · the deleted one is not re-pinned=${r.orphanNotRepinned}`
    + ` · ⏎ went where it is NOW=${r.jumpedToWhereItIsNow} (slide ${r.jumpedTo})`
    + ` · the panel survives the jump=${r.panelSurvivedTheJump && r.secondJumpWorked}`
    + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
}

// ── the author's side ─────────────────────────────────────────────────────
{
  const r = await run('write', '&seed');
  const ok = r.PASS === true;
  if (!ok) bad++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} author     the panel writes for an author too=${r.editCanWrite}`
    + ` · R arms rather than fires=${r.armedNotFired} (nothing sent=${r.nothingPostedYet})`
    + ` · Esc disarms without closing=${r.escapeDisarmedNotClosed}`
    + ` · a resolve is an append=${r.resolveIsAnAppend}`
    + ` · R marks ONE done without importing=${r.markedOneDone && r.nothingImported}`
    + ` · only that one, heading counts what is left=${r.onlyOneMarked && r.headingCountsLeft}`
    + ` · reopens=${r.reopened}`
    + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
}

console.log(bad ? `review-render: ${bad} FAILED` : 'review-render: PASS');
process.exit(bad ? 1 : 0);
