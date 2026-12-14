// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · palette · commit
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'commit') {
      // K opens the commit window; ⌘K and ⌃K are aliases for it, and ⌘⏎ / ⌃⏎
      // commit the message. The two conventions this borrows from: ⌘K is what
      // JetBrains has meant by "commit" for twenty years, ⌘⏎ is what VS Code
      // and every GUI client mean by "send this".
      const O = '.decklight-commit';
      await settle();                       // let /deck/ping resolve
      // the chip leads with the slides, each count in its colour, a zero left out
      const chip = document.querySelector('.decklight-commit-chip');
      const chipSl = [...(chip?.querySelectorAll('.cc-sl') ?? [])];
      r.chipCountsSlides = chipSl.map((x) => x.textContent).join('|') === '2 changed|1 added'
        && /^⌥ 2 changed 1 added · 7 lines since the last commit — K commits$/.test(chip?.textContent ?? '');
      r.chipSlidesInColour = chipSl.length === 2 && getComputedStyle(chipSl[0]).color !== getComputedStyle(chipSl[1]).color;
      press('k');
      await settle();
      r.bareKopens = !!document.querySelector(`${O} .narr-card`);
      // the window names WHICH files changed: the sidecar rides the deck's
      // commits (REVIEW), and a resolve is a line in it, not in the deck
      r.cardNamesTheFiles = /7 lines in deck\.html and deck\.review\.jsonl/.test(document.querySelector(`${O} .cm-what`)?.textContent ?? '');
      // …and in slides: changed, added, removed, each in its own colour, a zero dimmed
      const sl = document.querySelector(`${O} .cm-slides`);
      r.slidesCounted = !!sl && !sl.hidden && sl.textContent === '3 slides2 changed1 added0 removed';
      const colour = (k) => getComputedStyle(document.querySelector(`${O} .cm-sl-${k}`)).color;
      r.slidesEachInItsColour = new Set([colour('changed'), colour('added'), colour('removed')]).size === 3;
      r.slidesZeroDimmed = document.querySelector(`${O} .cm-sl-removed`)?.classList.contains('cm-sl-zero')
        && !document.querySelector(`${O} .cm-sl-added`)?.classList.contains('cm-sl-zero');
      r.bareKtoggles = (press('k'), await settle(), !document.querySelector(O));

      // ⌥⌘K — the alias, from closed (⌘K alone is the palette's); by code,
      // because ⌥ turns the K into another letter
      press('˚', { metaKey: true, altKey: true, code: 'KeyK' });
      await settle();
      r.metaKopens = !!document.querySelector(`${O} .narr-card`);
      // …and it reaches the deck FROM INSIDE the message box, so the shortcut
      // that opened the window also closes it. The box stops every other key
      // (the deck must not advance while you type), which is exactly the trap
      // this asserts against.
      document.querySelector('.cm-input')?.focus();
      document.querySelector('.cm-input')
        ?.dispatchEvent(new KeyboardEvent('keydown', { key: '˚', code: 'KeyK', metaKey: true, altKey: true, bubbles: true, cancelable: true }));
      await settle();
      r.metaKclosesFromTheBox = !document.querySelector(O);

      // Ctrl+Alt+K — the same alias for Windows and Linux
      press('k', { ctrlKey: true, altKey: true, code: 'KeyK' });
      await settle();
      r.ctrlKopens = !!document.querySelector(`${O} .narr-card`);

      // ⌘⏎ commits what is typed, and the message is the author's own
      const box = document.querySelector('.cm-input');
      box.value = 'tighten the closing slide';
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await settle();
      r.cmdEnterCommits = window.__committed === 'tighten the closing slide';
      r.closesAfterCommitting = !document.querySelector(O);

      const subjectAsks = () => CALLS.post.filter((c) => c.u.includes('/deck/edit/commit/plan')).length;
      const hintNow = () => document.querySelector('.decklight-commit .rec-hint')?.textContent ?? '';
      // BY DEFAULT the button is there and asks only when pressed; before it
      // is pressed, its tooltip says where the changes go — the agent
      // installed on this machine, by name, and on to its provider.
      press('k');
      await settle();
      const dflt = document.querySelector('.cm-write');
      r.defaultOffersIt = dflt?.textContent === 'write it for me';
      r.tooltipNamesTheAgent = /Sends the deck's uncommitted changes to claude \(Claude Code\), the agent installed on this machine, which may pass them to its provider\./
        .test(dflt?.getAttribute('title') ?? '');
      r.nothingSentOnOpen = subjectAsks() === 0;
      escapeUntilClosed(O);
      // With no agent installed the button says so, and pressing it says why
      // on the hint line — without asking the server anything.
      window.__describer = null;
      press('k');
      await settle();
      const none = document.querySelector('.cm-write');
      r.noAgentSaysSo = /write it for me — no agent/.test(none?.textContent ?? '');
      none?.click();
      await settle();
      r.noAgentExplains = /no agent is installed on this machine/.test(hintNow()) && /decklight doctor/.test(hintNow());
      escapeUntilClosed(O);
      // …and a session started with --no-commit-messages says THAT.
      window.__subjectsOff = true;
      press('k');
      await settle();
      const off = document.querySelector('.cm-write');
      r.offSaysOff = /write it for me — off/.test(off?.textContent ?? '');
      off?.click();
      await settle();
      r.offExplains = /started with --no-commit-messages/.test(hintNow());
      r.offAsksNothing = subjectAsks() === 0;
      escapeUntilClosed(O);
      window.__subjectsOff = false;
      window.__describer = undefined;

      // Pressed, it asks — and shows it is thinking: ASCII only, moving, in
      // the box where the subject will land and on the button — and stops,
      // leaving the subject, once it arrives.
      press('k');
      await settle();
      const write = document.querySelector('.cm-write');
      const box2 = document.querySelector('.cm-input');
      const idle = 'what changed, in one line…';   // the box's own placeholder (with subjects on it is already thinking at open)
      write.click();
      await new Promise((ok) => setTimeout(ok, 60));
      const a = write.textContent;
      const aBox = box2.placeholder;          // read together: it is one frame
      // 700ms apart: long enough for either form to have moved on — the
      // turning bar at 120ms a frame, or the slow dots a machine asking for
      // reduced motion gets (CI runners do) at 600ms
      await new Promise((ok) => setTimeout(ok, 700));
      const b = write.textContent;
      const frame = /^thinking (?:[|/\\-]|\.{1,3} {0,2})$/;
      r.saysItIsThinking = frame.test(a) && aBox === a;
      r.itMoves = a !== b && frame.test(b);
      r.asciiOnly = /^[\x20-\x7e]+$/.test(a + b);
      await new Promise((ok) => setTimeout(ok, 1000));
      r.subjectLands = box2.value === 'split the crowded video slides';
      r.stopsThinking = write.textContent === 'write it again' && box2.placeholder === idle
        && !write.classList.contains('cm-thinking');
      const later = write.textContent;
      await new Promise((ok) => setTimeout(ok, 300));
      r.staysStopped = write.textContent === later;
      escapeUntilClosed(O);

      // With --commit-messages the window drafts one the moment it opens.
      window.__commitMessages = true;
      const asksBefore = subjectAsks();
      press('k');
      await settle();
      r.draftsOnOpenWhenAsked = subjectAsks() === asksBefore + 1;
      escapeUntilClosed(O);
      window.__commitMessages = false;
      await new Promise((ok) => setTimeout(ok, 1600));   // let that draft finish before the next window

      // An answer that could not be read says so, never "nothing to say"
      // (#908); that label is for a plan with nothing to describe.
      for (const [kind, key, label] of [['unread', 'unreadSaysSo', "couldn't read the agent's answer"], ['empty', 'emptySaysNothing', 'nothing to say about it']]) {
        window.__plan = kind;
        press('k');
        await settle();
        document.querySelector('.cm-write').click();
        await settle(); await settle();
        r[key] = document.querySelector('.cm-write')?.textContent === label && document.querySelector('.cm-input')?.value === '';
        escapeUntilClosed(O);
      }

      // Several commits proposed: a row each, the subject editable, where it
      // lands beside it, and one button that commits them all — with the
      // units each took and the plan's base, so the server can refuse a plan
      // made on other work.
      window.__plan = 'several';
      press('k');
      await settle();
      document.querySelector('.cm-write').click();
      await settle(); await settle();
      const rows = [...document.querySelectorAll('.cm-plan-row')];
      r.planShowsEachCommit = rows.length === 3
        && rows.map((x) => x.querySelector('.cm-plan-subject').value).join('|') === 'shorten the agent slide|recolour the tools box|review: resolve 1 comment';
      // each row is ticked to start with: Commit all means all
      r.planRowsTicked = rows.every((x) => x.querySelector('.cm-plan-take')?.checked === true);
      // unticking one says how many a press makes; unticking all makes none
      const tick = (row, on) => { const b = row.querySelector('.cm-plan-take'); b.checked = on; b.dispatchEvent(new Event('change', { bubbles: true })); };
      tick(rows[1], false);
      r.untickCounts = document.querySelector('.cm-go')?.textContent === 'Commit 2 of 3' && rows[1].classList.contains('cm-plan-off');
      tick(rows[0], false); tick(rows[2], false);
      r.noneTickedCommitsNothing = document.querySelector('.cm-go')?.disabled === true;
      tick(rows[0], true); tick(rows[1], true); tick(rows[2], true);
      r.retickedIsAll = document.querySelector('.cm-go')?.textContent === 'Commit all 3' && document.querySelector('.cm-go')?.disabled === false;
      r.planSaysWhere = rows[1]?.querySelector('.cm-plan-where')?.textContent === 'slides 3-4'
        && rows[2]?.querySelector('.cm-plan-where')?.textContent === 'deck.review.jsonl';
      r.planHidesTheBox = document.querySelector('.cm-input').closest('[hidden]') !== null || document.querySelector('.cm-input').hidden;
      r.commitAllCounts = document.querySelector('.cm-go')?.textContent === 'Commit all 3';
      // "one commit" sets the proposal aside and offers its first subject
      document.querySelector('.cm-single').click();
      await settle();
      r.oneCommitSetsItAside = !document.querySelector('.cm-plan-row') && document.querySelector('.cm-input').value === 'shorten the agent slide'
        && document.querySelector('.cm-go')?.textContent === 'Commit';
      document.querySelector('.cm-input').value = '';
      document.querySelector('.cm-write').click();
      await settle(); await settle();

      // Commit two of three: the unticked one is sent as skipped, nothing is
      // asked of its empty subject, and it comes back as the window's one row
      {
        const prows = [...document.querySelectorAll('.cm-plan-row')];
        const b = prows[1].querySelector('.cm-plan-take'); b.checked = false; b.dispatchEvent(new Event('change', { bubbles: true }));
        const s2 = prows[1].querySelector('.cm-plan-subject');
        s2.value = ''; s2.dispatchEvent(new Event('input', { bubbles: true }));
        const before = window.__splits ?? 0;
        document.querySelector('.cm-go').click();
        await settle(); await settle();
        const sentPart = window.__split;
        r.partialSendsSkips = window.__splits === before + 1
          && JSON.stringify(sentPart.commits.map((c) => !!c.skip)) === '[false,true,false]';
        const after = [...document.querySelectorAll('.cm-plan-row')];
        r.partialKeepsTheRest = !!document.querySelector(`${O} .narr-card`) && after.length === 1
          && after[0].querySelector('.cm-plan-take').checked
          && document.querySelector('.cm-go')?.textContent === 'Commit'
          && /the rest is still uncommitted/.test(document.querySelector('.cm-what')?.textContent ?? '');
        // its subject is empty: Commit asks for one instead of sending
        const n = window.__splits;
        document.querySelector('.cm-go').click();
        await settle();
        r.partialRestNeedsASubject = window.__splits === n && document.activeElement === after[0].querySelector('.cm-plan-subject');
      }
      document.querySelector('.cm-write').click();
      await settle(); await settle();
      const second = document.querySelectorAll('.cm-plan-subject')[1];
      second.value = 'repaint the tools concept';
      second.dispatchEvent(new Event('input', { bubbles: true }));
      // with a remote to push to, the window stays after the commit: commit
      // then push is one visit
      window.__push = { state: 'ok', remote: 'origin', branch: 'main', upstream: 'origin/main', ahead: 3, behind: 0, blocked: null };
      second.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await settle(); await settle();
      const sent = window.__split;
      r.commitAllSendsThePlan = sent?.base === 'b1' && sent.commits.length === 3
        && sent.commits[1].message === 'repaint the tools concept'
        && JSON.stringify(sent.commits.map((c) => c.units)) === '[[1],[2,3],[4]]';
      r.staysToPush = !!document.querySelector(`${O} .narr-card`) && /committed 3/.test(document.querySelector('.cm-what')?.textContent ?? '');
      r.pushSaysWhatIsAhead = document.querySelector('.cm-push-what')?.textContent === '↑3 commits not on origin/main';
      window.__plan = undefined;

      // Tag: the name, Enter, and the window says it is on HEAD
      const tagBox = document.querySelector('.cm-tag');
      tagBox.value = 'v1.0';
      tagBox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle(); await settle();
      r.tagSendsTheName = window.__tagged === 'v1.0';
      r.tagShowsOnHead = /on it: v1\.0/.test(document.querySelector('.cm-tags')?.textContent ?? '');
      r.tagLeftTheWindowOpen = !!document.querySelector(`${O} .narr-card`);

      // Push: says it is pushing while it does, then that it is up to date
      document.querySelector('.cm-push-go').click();
      await new Promise((ok) => setTimeout(ok, 150));
      r.pushSaysItIsPushing = /^pushing /.test(document.querySelector('.cm-push-go')?.textContent ?? '');
      await new Promise((ok) => setTimeout(ok, 500));
      r.pushLands = window.__pushes === 1 && document.querySelector('.cm-push-what')?.textContent === 'up to date with origin/main'
        && document.querySelector('.cm-push-go')?.textContent === 'Push';
      r.pushSendsTheTags = window.__pushBody?.tags === true;
      escapeUntilClosed(O);

      // Settings… → Push tags off: the window says the tag is not going, and
      // Push asks for the branch alone
      const pushTagsRow = () => deck.settings.rows().find((x) => x.label === 'Push tags');
      r.pushTagsRowInWriteMode = pushTagsRow()?.value === 'with the branch';
      pushTagsRow()?.run();
      await settle();
      r.pushTagsTurnsOff = pushTagsRow()?.value === 'off'
        && [...document.querySelectorAll('.decklight-toast')].some((n) => /tags stay on this machine/.test(n.textContent));
      window.__push = { ...window.__push, ahead: 1 };
      press('k');
      await settle();
      r.tagSaysNotPushed = /on it: v1\.0 · not pushed/.test(document.querySelector('.cm-tags')?.textContent ?? '');
      document.querySelector('.cm-push-go').click();
      await new Promise((ok) => setTimeout(ok, 650));
      r.pushLeavesTheTags = window.__pushes === 2 && window.__pushBody?.tags === false
        && [...document.querySelectorAll('.decklight-toast')].some((n) => /pushed main to origin · tags kept here/.test(n.textContent));
      escapeUntilClosed(O);
      pushTagsRow()?.run();
      r.pushTagsBackOn = pushTagsRow()?.value === 'with the branch';

      // Nothing to commit: the window still opens, for the tag and the push,
      // and says there is nothing to commit instead of offering a box
      window.__clean = true;
      window.__push = { state: 'no-remote', remote: null, branch: 'main', upstream: null, ahead: 4, behind: null,
        blocked: 'no remote to push to — git remote add origin <url>' };
      press('k');
      await settle();
      r.cleanStillOpens = !!document.querySelector(`${O} .narr-card`);
      r.cleanSaysNothingToCommit = /nothing to commit/.test(document.querySelector('.cm-what')?.textContent ?? '')
        && !!document.querySelector('.cm-input').closest('[hidden]') && document.querySelector('.cm-slides').hidden;
      // a push that cannot go says why, and asks the server nothing
      r.blockedPushSaysWhy = document.querySelector('.cm-push-what')?.textContent === 'no remote to push to — git remote add origin <url>'
        && document.querySelector('.cm-push-go').classList.contains('cm-off');
      document.querySelector('.cm-push-go').click();
      await settle();
      r.blockedPushAsksNothing = window.__pushes === 2;
      escapeUntilClosed(O);
      // Up to date, no tag to carry: Push has nothing to send and is off;
      // a commit ahead lights it again. Enter on Tag tags, never commits.
      window.__clean = true; window.__tags = [];
      window.__push = { state: 'ok', remote: 'origin', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 0, blocked: null };
      press('k');
      await settle();
      r.idlePushIsOff = document.querySelector('.cm-push-go')?.disabled === true;
      r.headNamesTheBranch = document.querySelector(`${O} .narr-head`)?.textContent === 'git · main';
      escapeUntilClosed(O);
      window.__push = { ...window.__push, ahead: 2 };
      window.__clean = false;
      press('k');
      await settle();
      r.aheadPushIsOn = document.querySelector('.cm-push-go')?.disabled === false;
      const committedBefore = window.__committed;
      document.querySelector('.cm-input').value = 'must not be committed by Enter on Tag';
      document.querySelector('.cm-tag').value = 'v2.0';
      const tagButton = document.querySelector('.cm-tag-go');
      tagButton.focus();
      tagButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      tagButton.click();   // what the browser does with that Enter on a button
      await settle(); await settle();
      r.enterOnTagTags = window.__tagged === 'v2.0' && window.__committed === committedBefore;
      escapeUntilClosed(O);
      window.__clean = false; window.__push = undefined; window.__tags = undefined;

      r.PASS = r.bareKopens && r.bareKtoggles && r.metaKopens && r.metaKclosesFromTheBox && r.cardNamesTheFiles
        && r.ctrlKopens && r.cmdEnterCommits && r.closesAfterCommitting
        && r.defaultOffersIt && r.tooltipNamesTheAgent && r.nothingSentOnOpen && r.draftsOnOpenWhenAsked
        && r.noAgentSaysSo && r.noAgentExplains && r.offSaysOff && r.offExplains && r.offAsksNothing
        && r.saysItIsThinking && r.itMoves && r.asciiOnly && r.subjectLands && r.stopsThinking && r.staysStopped && r.unreadSaysSo && r.emptySaysNothing
        && r.planShowsEachCommit && r.planSaysWhere && r.planHidesTheBox && r.commitAllCounts && r.oneCommitSetsItAside
        && r.commitAllSendsThePlan && r.staysToPush && r.pushSaysWhatIsAhead
        && r.tagSendsTheName && r.tagShowsOnHead && r.tagLeftTheWindowOpen && r.pushSaysItIsPushing && r.pushLands
        && r.pushSendsTheTags && r.pushTagsRowInWriteMode && r.pushTagsTurnsOff && r.tagSaysNotPushed && r.pushLeavesTheTags && r.pushTagsBackOn
        && r.cleanStillOpens && r.cleanSaysNothingToCommit && r.blockedPushSaysWhy && r.blockedPushAsksNothing
        && r.idlePushIsOff && r.headNamesTheBranch && r.aheadPushIsOn && r.enterOnTagTags
        && r.slidesCounted && r.slidesEachInItsColour && r.slidesZeroDimmed && r.chipCountsSlides && r.chipSlidesInColour;
      sink.textContent = 'DECKLIGHT-ENGINE-RESULTS ' + JSON.stringify(r);
      return;
    }
    return true;
  },
});
