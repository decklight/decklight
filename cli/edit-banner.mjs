// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { auditDeck } from './audit.mjs';
import { basename, relative, resolve } from 'node:path';
import { selfCommand } from './pkg.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { AGENTS_MARKER, PKG, skillVersionOf } from './skill-content.mjs';
import { semverCompare } from '../shared/semver.mjs';
import { messagesLine } from './commit-message.mjs';
import { UNSIGNED, isVerified } from './sign.mjs';
import { readyLine } from './banner.mjs';
import { lanAddress } from './serve.mjs';
import { reviewCheckSuppressed, reviewLine, reviewsWaiting } from './review-remote.mjs';
import { autoCheckInBackground } from './edit-look.mjs';

/**
 * Say a startup fact.
 *
 * Under `open` (DECKLIGHT_BANNER) it becomes a row on the one banner author
 * prints, so it cannot land above the URL. Run standalone — `decklight edit` —
 * it prints the line it always printed, which is why every call passes both:
 * the SHORT text a banner row wants, and the full sentence a bare terminal
 * needs because it has no banner to sit under. `mark` is the banner's: 'ok'
 * for something installed and on (a green tick), 'warn' for something to fix.
 */
export const startup = (key, text, human, mark) => {
  if (process.env.DECKLIGHT_BANNER) console.log(readyLine({ key, text, ...(mark ? { mark } : {}) }));
  else console.log(human);
};

export function sayStartupChecks(srv) {
  const { agents, chrome, deckPath, deckRel, noTrust, readDeck, root, wantMessages } = srv;
  // A deck that EMBEDS a runtime older than this install is served as it is
  // (the file is the author's), and that runtime probes routes this server
  // may no longer have: it gets a 404, concludes there is no server, and
  // hides every write-mode affordance without a word. No-trust mode's label
  // already says "DIFFERS"; write mode has to say it too, and name the fix,
  // because a page that silently will not wire up is the one failure nobody
  // can diagnose from the page. The audit is the same comparison --check
  // makes: this install's bytes, or a version it cannot vouch for.
  if (!noTrust) {
    let rt = null;
    try { rt = auditDeck(readDeck()).runtime; } catch { /* the deck is read again by every route; a bad read fails there */ }
    if (rt?.kind === 'inline' && rt.state === 'other-version') {
      const what = `embeds runtime ${rt.version}; this install is ${rt.installedVersion}`;
      startup('runtime',
        `${basename(deckPath)} ${what} · run: ${selfCommand()} upgrade ${deckRel}`,
        `  runtime: ${basename(deckPath)} ${what} — the deck may not wire up to this server; run decklight upgrade ${deckRel}`, 'warn');
    } else if (rt?.kind === 'inline' && rt.state === 'unknown') {
      // not a version to bring up to date: no decklight wrote these bytes, and
      // you said you trust them when the deck opened
      const what = 'carries code that is not decklight\'s in place of its runtime';
      startup('runtime', `${basename(deckPath)} ${what}`, `  runtime: ${basename(deckPath)} ${what}`, 'warn');
    }
  }
  // The project's skill, if any, against this install (the same question the
  // runtime row asks of the deck): an agent that reads a skill written by an
  // older decklight reads an old contract — commands that went, routes that
  // moved — and the only place that can be noticed is here, since the agent
  // itself has no way to know. `decklight skills` refreshes it.
  if (!noTrust) {
    const older = [];
    for (const rel of ['.claude/skills/decklight/SKILL.md', 'AGENTS.md']) {
      const file = resolve(root, rel);
      if (!existsSync(file)) continue;
      let text = '';
      try { text = readFileSync(file, 'utf8'); } catch { continue; }
      if (rel === 'AGENTS.md' && !text.includes(AGENTS_MARKER)) continue;
      const v = skillVersionOf(text);
      if (v === null || (semverCompare(v, PKG.version) ?? -1) < 0) older.push({ rel, v });
    }
    if (older.length) {
      startup('skill',
        // the row is the fact and the command to type, nothing else
        `${older.map((o) => `${basename(o.rel)} ${o.v ? `v${o.v}` : 'before 0.9.0'}`).join(', ')}, older than ${PKG.version} · run: ${selfCommand()} skills`,
        `  skill: ${older.map((o) => `${o.rel} (${o.v ? `v${o.v}` : 'before 0.9.0'})`).join(', ')} — older than this install (${PKG.version}): an agent reads an old contract; run ${selfCommand()} skills`, 'warn');
    }
  }
  // The presenter's chrome, named here as no-trust mode names it under its
  // label: what is layered over the slides, and which plugin reads the notes.
  if (!noTrust && (chrome.plugins.length || chrome.refused.length)) {
    const names = chrome.plugins.map((pl) => `${pl.name}${pl.needs.includes('notes') ? ' (reads your notes)' : ''}`);
    const refused = chrome.refused.map((r) => `${r.name} refused`);
    startup('plugins', [...names, ...refused].join(', ') + ' · --no-plugins plays without them',
      `  chrome: ${[...names, ...refused].join(', ')} — yours, not in the deck (--no-plugins plays without them)`,
      refused.length ? 'warn' : 'ok');
  }
  // Said out loud, every session it is on: this is the switch that starts
  // sending the deck somewhere, and a capability nobody is reminded of is one
  // they stop counting on being off. Printed HERE rather than up with the other
  // git lines because it names the agent, and the roster is only resolved now.
  if (srv.gitOn && wantMessages) {
    const who = agents.find((a) => a.name === srv.agentPref) ?? agents[0];
    startup('git',
      who?.name ? `subjects by ${who.name}` : '--commit-messages needs an agent on PATH',
      `  ${messagesLine(who?.name ?? null)}`, who?.name ? 'ok' : 'warn');
  }
}

export function printBanner(srv) {
  const { actual, args, chrome, deckPath, deckUrl, host, intervalMs, noTrust, onListen, printLabel, pullArmed, root, rootArg, server, suppressed, token, upstream } = srv;
  // `decklight narrate --mic` runs this same server in-process and needs to know
  // WHICH port it ended up on (a taken --port moves to the next free one) and
  // to print its own banner instead of the authoring one.
  if (onListen) onListen({ port: actual, deckUrl, server });
  else if (noTrust) {
    // Before the first slide renders, not after — the point of the label is
    // to be able to decide not to open it. The audience is looking at the
    // deck; none of this goes on the page.
    console.log(`decklight · ${basename(deckPath)} on http://127.0.0.1:${actual}${deckUrl} — no trust: its code stripped, CSP enforced. Ctrl-C stops`);
    console.log(`  serving ${root} — ${rootArg ? '--root as given' : "the deck's own directory"};`
      + ' dotfiles and non-deck file types refused; every edit route refuses, nothing is written');
    printLabel();
    if (upstream) {
      console.log(`  upstream: tracking ${upstream.upstream} — ${intervalMs ? `checking every ${intervalMs / 60000} min` : 'checked when asked'}`
        + (pullArmed ? ', update control ON (--upstream-pull)' : ''));
      if (!pullArmed && args.includes('--upstream-pull') && token) {
        console.log('  upstream: --remote is on — the update control is off; pull from your own terminal');
      }
    } else if (suppressed && suppressed !== 'write mode') {
      console.log(`  upstream: not checked — ${suppressed}`);
    }
    // Reported UNDER the label and never inside it: a plugin is not in the
    // file. Naming which plugins read the speaker notes is the other half of
    // `needs: ["notes"]` being a declaration rather than a silent grant.
    for (const pl of chrome.plugins) {
      console.log(`  chrome: ${pl.name} (${pl.slot}) — yours, not in the deck`
        + `${pl.needs.includes('notes') ? '; reads your speaker notes' : ''}`);
    }
    for (const r of chrome.refused) {
      console.log(`  chrome: ${r.name} REFUSED — not loaded, the deck plays without it`);
      console.log(`    ${r.reason.replace(/\n/g, '\n    ')}`);
    }
    if (srv.audited.strict) {
      const n = srv.audited.report.counts.unaccounted, h = srv.audited.report.counts.handlers;
      if (srv.signature.state !== UNSIGNED && !isVerified(srv.signature)) console.log('  the signature did not verify — serving strict');
      const removed = [
        n ? `${n} unaccounted script block${n === 1 ? '' : 's'}` : '',
        h ? `${h} executable attribute${h === 1 ? '' : 's'}` : '',
      ].filter(Boolean).join(' and ');
      console.log(removed
        ? `  ${removed} stripped — serving strict. The file on disk is untouched`
        : `  nothing to strip — this deck is served exactly as ${srv.container ? 'the container carries it' : 'it was read from disk'}`);
    }
  } else if (process.env.DECKLIGHT_BANNER) {
    // The port is reported rather than assumed: `listenTakingOverIfNeeded` can
    // land somewhere other than the port `open` resolved, and the URL on the
    // banner has to be the one that actually answers.
    console.log(readyLine({
      url: `http://127.0.0.1:${actual}${deckUrl}`,
      keys: 'Ctrl-C stops',
    }));
  } else console.log(`decklight · ${basename(deckPath)} on http://127.0.0.1:${actual}${deckUrl} — editing on, ${process.platform === 'darwin' ? '⌘Z' : 'Ctrl+Z'} undo, A agent, / everything else. Ctrl-C stops`);
  if (token) {
    console.log(`  remote: listening on ${host} — http://${lanAddress() ?? host}:${actual}/deck/remote?t=${token}`);
    console.log('  off this machine ONLY /deck/remote/* answers, with that token — the deck itself does not');
  }
}

export function checkAfterStartup(srv) {
  const { args, broadcast, deckPath, gitQueue, noTrust, onListen } = srv;
  // Did somebody review this deck? Asked ONCE, after the last startup line,
  // detached and never awaited — the update-check shape: nothing about it can
  // delay the server coming up or hang authoring on a remote that is down. It
  // is a fetch the author did not type, which is why it is the sanctioned
  // exception cli/git.mjs names, why it is never on a timer, and why it is
  // nowhere near the SIGINT path (`stopServer`, cli/edit-cadence.mjs, says what
  // lives there and why nothing else may).
  if (!onListen && !noTrust) {
    const skipped = reviewCheckSuppressed({ args });
    if (skipped) {
      startup('reviews', `not checked — ${skipped}`, `  reviews: not checked — ${skipped}`);
    } else {
      gitQueue.run(() => reviewsWaiting(deckPath))
        .then((r) => {
          const line = reviewLine(r, { deck: relative(process.cwd(), deckPath) || basename(deckPath) });
          if (line) startup('reviews', line.replace(/^reviews:\s*/, ''), `  ${line}`);
        })
        .catch(() => {});
    }
    // Are the marketplaces behind their sources? Only when the author turned
    // the auto-check on (SPEC MARKETPLACES_SCREEN), at most once in its
    // window, and the same detached shape: the deck is told when the answer
    // lands and offers it; a source that does not answer is said on the
    // screen, never here.
    autoCheckInBackground({ broadcast }).then((rec) => {
      const behind = rec?.marketplaces.filter((r) => r.state === 'behind') ?? [];
      if (behind.length) startup('marketplaces', `${behind.map((r) => r.name).join(', ')} out of date`, `  marketplaces: ${behind.map((r) => r.name).join(', ')} out of date — / → Marketplaces… updates ${behind.length === 1 ? 'it' : 'them'}`);
    });
  }
}
