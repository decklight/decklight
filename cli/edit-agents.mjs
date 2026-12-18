// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { MODEL_ENV, agentAsk, agentCommand, agentModel, agentPermission, agentUnavailable, claudeActivity, detectAgents, setAgentModel, setPreferredAgent, setUnrestricted, takesModel } from './agents.mjs';
import { commitSubject, oneline, shouldCommit } from './git.mjs';
import { basename, dirname, resolve, sep } from 'node:path';
import { writeFileAtomic } from '../tools/atomic-write.mjs';
import { spawn } from 'node:child_process';
import { impactWarning, recordingImpact, slidesFromFiles } from '../tools/recording-impact.mjs';
import { isDialogueTrack, readTrackFile } from '../tools/dialogue-track.mjs';
import { readdirSync } from 'node:fs';
import { afterOutput } from './util.mjs';
import { folderState, trustFolder } from './agent-folders.mjs';
import { badRequest } from './edit-errors.mjs';
import { fence } from '../shared/agent-fence.mjs';
import { runMarketplace } from './edit-look.mjs';
import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { configuredTrackDirs, reportText } from './edit.mjs';
import { adjustPrompt } from './fix-review.mjs';
import { startup } from './edit-banner.mjs';

/**
 * A held run's hold on the deck file (fix review): the deck as it really is,
 * kept, the candidate the agent is to work on swapped in when there is one,
 * and `putBack`, the kept deck again when the agent is done — with no reload
 * for the trip. Both writes are `srv.writeHeld`: neither is an edit. Without
 * `hold` it holds nothing and `putBack` does nothing.
 */
export function holdDeck(srv, hold) {
  const kept = hold ? srv.readDeck() : null;
  if (hold) {
    srv.holding = true;
    if (typeof hold.start === 'string' && hold.start !== kept) srv.writeHeld(hold.start);
  }
  const putBack = () => {
    if (!hold) return;
    let now = null;
    try { now = srv.readDeck(); } catch { /* gone: written back below */ }
    if (now !== kept) { srv.quietWrite = kept; srv.writeHeld(kept); }
    srv.holding = false;
  };
  return { kept, putBack };
}

export function createAgentRunner(srv) {
  const { ASKS_KEPT, agentAsks, alsoNow, applyEdit, besideDeck, cleanHead, cloned, commitFiles, deckPath, deckRel, followSlides, gitMode, history, noTrust, noteWrite, ownCommit, readDeck, root, snapshotFiles, writeRecorded } = srv;
  // ── AI agents — one-shot editing tasks from the player (A) ─────────────
  // Precedence, like every other saved choice: the flag wins, then what was
  // remembered (#125), then the first detected agent.
  const agents = detectAgents();
  // Named at startup in write mode only: no-trust mode refuses the agent
  // route with the rest of the write family, and a roster line under the
  // ingredients label would promise a capability that mode does not have.
  if (agents.length && !noTrust) {
    const mark = (a) => a.name + (a.name === srv.agentPref ? ' (preferred)' : '') + (a.installed ? ' (installed)' : '')
      + (agentModel(a.name).model ? ` · ${agentModel(a.name).model}` : '');
    startup('agents', agents.map(mark).join(', '),
      `  agents: ${agents.map(mark).join(', ')} — “Ask agent” (A) is live`, 'ok');
  }
  // A remembered agent that is not on this machine is said ONCE, at startup,
  // rather than discovered at the moment someone presses A mid-talk.
  if (!noTrust && srv.agentPref && !agents.some((a) => a.name === srv.agentPref)) {
    console.log(`  agent: ${agentUnavailable(srv.agentPref, agents)}`);
  }
  // A model set for an agent whose CLI cannot take one is said too (#918):
  // it is not applied, and a setting that silently did nothing is the bug.
  for (const a of noTrust ? [] : agents) {
    const m = agentModel(a.name).model;
    if (m && !takesModel(a)) console.log(`  agent: ${a.name} takes no model flag — "${m}" is not applied, it runs on its own default`);
  }


  /**
   * An entry in the agent panel for work THIS SERVER did — a migration, a
   * quick fix — so it shows beside the agents' edits (DESIGN_SYSTEM_MIGRATIONS,
   * PRESENTING_EDITING): the same shape as an ask, by *decklight*, started
   * now; `ownDone` closes it with what came of it. Both ride the `agent`
   * events the panel already listens to.
   */
  function ownAsk({ kind, title, prompt, slide = undefined }) {
    const ask = {
      id: ++srv.askSeq, agent: 'decklight', label: 'decklight', kind, title, prompt,
      ...(Number.isInteger(slide) && slide > 0 ? { slide } : {}),
      startedAt: Date.now(), state: 'running',
    };
    agentAsks.push(ask);
    if (agentAsks.length > ASKS_KEPT) agentAsks.shift();
    srv.broadcast('agent', { state: 'start', agent: ask.agent, label: ask.label, prompt: ask.prompt, kind: ask.kind, title, slide: ask.slide, startedAt: ask.startedAt, id: ask.id });
    return ask;
  }
  function ownDone(ask, { ok = true, changed = false, tail = '' } = {}) {
    Object.assign(ask, { state: 'done', finishedAt: Date.now(), ok, changed, code: ok ? 0 : 1, tail });
    srv.broadcast('agent', { state: 'done', id: ask.id, agent: ask.agent, ok, changed, code: ok ? 0 : 1, tail });
  }

  /**
   * Hand an ask to an agent. `files` are files beside the deck the job may
   * also write (a migration's linked stylesheets): snapshotted with the deck,
   * so one Z takes them all back, and committed with it. `reload` is the
   * reason the reload its edit causes carries; `kind` and `title` label the
   * ask in the panel. `subject` is a commit subject this server built (a
   * migration's), committed as given like the server's own path commits it:
   * cut to an agent's 72 characters, its version is what fell off. `before`
   * builds a closing sentence for the prompt from the commit that holds the
   * deck as it was, once the outstanding work is committed, for a job whose
   * checks compare against it (a migration's before and after renders).
   * `dirs` are folders outside the project the agent must read (a
   * migration's skill, where it is installed).
   *
   * `hold` makes it a fix held for review (#907): `{ start?, done(after) }`.
   * The agent edits the deck file as it always does (from `start`, a held
   * candidate it is adjusting, when given), with every reload held; when it
   * exits the file is put back exactly as it was, and what it wrote goes to
   * `done` instead of the history and git. Nothing is committed, before or
   * after. `done` answers what the `done` event carries for the review.
   */
  let agentStarting = false;
  async function runAgent(...args) {
    if (agentStarting || srv.agentJob) return null;
    agentStarting = true;
    try { return await startAgent(...args); }
    finally { agentStarting = false; }
  }

  async function startAgent(prompt, name, message, slide, { files = [], reload = null, kind = null, title = null, subject: given = null, before: beforeSay = null, dirs = [], hold = null, explain = null } = {}) {
    // explain: a question, not an edit. The agent's read-only `ask` argv, the
    // prompt verbatim; no undo entry, no commit, no review. `explain.follow`
    // is the fix the panel offers once the answer is in.
    let cmd = explain ? agentAsk(name || srv.agentPref, prompt) : agentCommand(name || srv.agentPref, prompt, deckRel, { slide, dirs });
    if (!cmd) return null;
    const ask = {
      id: ++srv.askSeq, agent: cmd.name, label: cmd.label, prompt,
      ...(cmd.model ? { model: cmd.model } : {}),
      ...(Number.isInteger(slide) && slide > 0 ? { slide } : {}),
      ...(kind ? { kind } : {}), ...(title ? { title } : {}),
      ...(explain ? { kind: 'explain', ...(explain.follow ? { follow: explain.follow } : {}) } : {}),
      startedAt: Date.now(), state: 'running',
    };
    agentAsks.push(ask);
    if (agentAsks.length > ASKS_KEPT) agentAsks.shift();
    const finish = (d) => Object.assign(ask, { state: 'done', finishedAt: Date.now() }, d);
    // Anything uncommitted at this moment is the PLAYER's work, not the
    // agent's. Sweeping it into its own commit first is what keeps the agent's
    // commit honest: otherwise a hand edit made just before pressing A lands
    // under the agent's message, and a history that misattributes authorship is
    // worse than one that only says "autosave".
    if (!hold && !explain && srv.gitOn && shouldCommit(gitMode, { kind: 'bookend' })
        && await ownCommit(`decklight: save before ${cmd.name} edits ${basename(deckPath)}`, files)) {
      console.log('  git: committed your outstanding changes first');
    }
    if (beforeSay && srv.gitOn) {
      const head = await cleanHead([deckPath, ...files]);
      if (head) {
        prompt = `${prompt} ${beforeSay(head)}`;
        ask.prompt = prompt;
        cmd = (explain ? agentAsk(cmd.name, prompt) : agentCommand(cmd.name, prompt, deckRel, { slide, dirs })) ?? cmd;
      }
    }
    const { kept, putBack } = holdDeck(srv, hold);
    const leftBefore = new Set((await besideDeck()) ?? []);
    const before = readDeck();
    if (!hold && !explain) srv.agentBase = { deck: before };
    const filesBefore = snapshotFiles(files);
    srv.agentJob = { agent: cmd.name, label: cmd.label, ...(cmd.model ? { model: cmd.model } : {}), prompt, startedAt: ask.startedAt, id: ask.id, slide: ask.slide, ...(reload ? { reload } : {}) };
    srv.broadcast('agent', { state: 'start', ...srv.agentJob });
    console.log(`  agent: ${cmd.name}${cmd.model ? ` (${cmd.model})` : ''} ← "${prompt.slice(0, 80)}"`);
    const child = spawn(cmd.bin, cmd.args, { cwd: root, env: cmd.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const keep = (chunk) => { tail = (tail + chunk).slice(-4000); };
    // The clue the chip shows. An agent run used to be a timer and nothing
    // else — ten minutes of "is it stuck?" with no way to tell. claude's
    // stream-json narrates every tool call, so those become activity events
    // on the same SSE channel the start/done events already ride; any other
    // agent gets its last non-empty stdout line, throttled, which is what a
    // person watching the terminal would glance at anyway.
    let resultText = null;
    let lastSaid = 0;
    const say = (text) => {
      if (!text || !srv.agentJob) return;
      srv.agentJob.activity = text;   // /deck/ping carries it across a reload
      srv.broadcast('agent', { state: 'activity', agent: cmd.name, text });
      console.log(`  agent: ${text}`);
    };
    // the stream's last line, if it ended without a newline: read at the end
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let flushStream = () => {};
    if (cmd.stream === 'claude-json') {
      let buf = '';
      const read = (line) => {
        const clue = claudeActivity(line);
        if (clue?.activity) say(clue.activity);
        else if (clue?.result != null) resultText = clue.result;
      };
      child.stdout.on('data', (chunk) => {
        buf += chunk;
        for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          read(line);
        }
      });
      flushStream = () => { if (buf.trim()) read(buf); buf = ''; };
      child.stderr.on('data', keep);
    } else {
      child.stdout.on('data', (chunk) => {
        keep(chunk);
        const now = Date.now();
        if (now - lastSaid < 800) return;
        const line = String(chunk).split('\n').map((l) => l.trim()).filter(Boolean).pop();
        if (line) { lastSaid = now; say(line.slice(0, 80)); }
      });
      child.stderr.on('data', keep);
    }
    const timeout = setTimeout(() => child.kill('SIGTERM'), 10 * 60 * 1000);
    // Stopped by the author: SIGTERM, which every agent CLI answers by
    // winding down, then SIGKILL for one that has not a few seconds later.
    // Whatever it had written by then stays, and Z takes it back like any edit.
    let stopped = false, hard = null;
    srv.agentStop = () => {
      stopped = true;
      child.kill('SIGTERM');
      hard = setTimeout(() => child.kill('SIGKILL'), 5000);
    };
    child.on('error', (e) => {
      clearTimeout(timeout);
      clearTimeout(hard);
      putBack();
      hold?.done(null);
      try { srv.knownDeck = readDeck(); } catch { /* gone: the watch says so */ }
      srv.agentJob = null;
      srv.agentBase = null;
      srv.agentStop = null;
      finish({ ok: false, changed: false, error: String(e.message || e) });
      srv.broadcast('agent', { state: 'done', id: ask.id, agent: cmd.name, ok: false, changed: false, error: String(e.message || e) });
    });
    // after its output, not at its exit: a result line still in the pipe
    // when the process went was a report lost (see afterOutput)
    async function completeAgent(code) {
      clearTimeout(timeout);
      clearTimeout(hard);
      srv.agentStop = null;
      flushStream();
      const after = readDeck();
      // what the agent's edit is measured from, and undone back to: the run's
      // start, moved on past every write the author made meanwhile
      const base = srv.agentBase?.deck ?? before;
      srv.agentBase = null;
      const filesAfter = snapshotFiles(files);
      const filesChanged = Object.keys(filesBefore).some((p) => filesAfter[p] !== filesBefore[p]);
      const changed = !explain && (after !== base || filesChanged);
      // held for review: the deck goes back, the edit becomes the candidate
      putBack();
      const held = hold ? hold.done(changed ? after : null, { ok: code === 0 && !stopped }) : null;
      // the voice folders follow the slides the edit added, removed or moved
      // (#920), before the impact is read and the commit made
      const landed = explain ? null : !hold ? (changed && after !== base ? base : null)
        : (changed && !held && hold.start === undefined && after !== kept ? kept : null);
      let followed = null;
      if (landed !== null) {
        try { followed = followSlides(landed, after); } catch (e) { followed = { error: oneline(e) }; }
      }
      // what an undo entry carries beside the deck: its files, and the folders' steps back
      const also = (deck, files) => (files || followed?.voices
        ? { deck, ...(files ? { files } : {}), ...(followed?.voices ? { voices: followed.voices } : {}) }
        : deck);
      // a first run the review could not hold lands as it always did, never lost
      const agentSaid = { what: `${cmd.label ?? cmd.name}'s edit`, slide: null };
      if (hold && changed && !held && hold.start === undefined) writeRecorded(also(kept), agentSaid, after);
      // Z takes the agent's edit back — with the files beside the deck it wrote, in the same step
      if (changed && !hold) history.record(also(base, filesChanged ? filesBefore : null), agentSaid, after);
      // the run has followed its own slides: the file watch's next look must not again
      try { srv.knownDeck = readDeck(); } catch { /* gone: the watch says so */ }
      const voicesFollowed = followed?.said?.length ? followed.said.join('; ') : null;
      const voicesStuck = followed?.error ? `🎙 ${followed.error}` : null;
      for (const line of followed?.said ?? []) console.log(`  narration: ${line}`);
      if (voicesStuck) console.log(`  narration: ${followed.error}`);
      // One commit per completed agent edit, carrying the agent's own summary
      // — the boundary and the message both come from the work, not a clock.
      // A failed run or one that changed nothing commits nothing.
      if (!hold && !explain && srv.gitOn && shouldCommit(gitMode, { kind: 'agent', ok: code === 0, changed })) {
        const subject = given ?? commitSubject(message ?? prompt, `decklight: ${cmd.name} edited ${basename(deckPath)}`);
        if (await commitFiles(subject, { also: [...alsoNow().also, ...files] })) { srv.pendingAttr = null; console.log(`  git: committed "${subject}"`); }
      }
      // Did the edit orphan, stale, or reshape a recording? A track is
      // minutes of somebody's own voice, and a whole-deck rewrite can drop the
      // config that plays it or the notes it reads with nothing on screen to
      // say so — this is where before/after both exist, so it is where the
      // word is said. A warning, never a block: the file is already written,
      // Z takes it back, and the audio never left the disk.
      let recordingWarning = null;
      if (changed && !hold && !explain) {
        try {
          // the folders that followed are read where each take went, and as
          // they are now — which is already numbered like `after`
          const renumber = followed?.renumber ?? null;
          const back = (dir) => {
            const f = renumber?.get(String(dir).replace(/^\.\//, '').replace(/\/+$/, ''));
            return f ? (n) => { for (let k = 1; k <= n + 64; k++) if (f(k) === n) return k; return null; } : null;
          };
          const impact = recordingImpact(base, after, {
            dirsOf: configuredTrackDirs,
            recordedSlides: (dir) => {
              let now = [];
              try { now = slidesFromFiles(readdirSync(resolve(dirname(deckPath), dir))); } catch { return []; }
              const was = back(dir);
              return was ? now.map(was).filter((k) => k != null) : now;
            },
            renumber,
            voiced: (dir) => isDialogueTrack(readTrackFile(resolve(dirname(deckPath), dir))),
          });
          recordingWarning = impactWarning(impact);
        } catch { recordingWarning = null; }   // a warning that throws is worse than none
      }
      srv.agentJob = null;
      // the agent's own words when the stream carried them — raw stream-json
      // stdout is a wall of JSON nobody should be shown
      // — from its start: a report leads with what it did (a migration's
      // renames and their counts), and the panel scrolls
      const said = reportText(resultText ?? (explain ? tail : tail.trim().split('\n').slice(-6).join('\n')));
      // Files the run created beside the deck and left there: never in the
      // commit (it names its paths), and said, so the author can delete them
      const left = ((await besideDeck()) ?? []).filter((f) => !leftBefore.has(f));
      if (left.length) console.log(`  agent: ${cmd.name} left ${left.join(', ')} beside the deck (not committed)`);
      finish({ ok: code === 0, changed, code, tail: said, ...(left.length ? { left } : {}), ...(stopped ? { stopped } : {}), ...(held ? { held: true } : {}), ...(voicesFollowed ? { voicesFollowed } : {}) });
      srv.broadcast('agent', {
        state: 'done', id: ask.id, agent: cmd.name, ok: code === 0, changed, code, tail: said,
        ...(left.length ? { left } : {}),
        ...(stopped ? { stopped } : {}),
        ...(held ? { candidate: held } : {}),
        ...(recordingWarning ? { recordingWarning } : {}),
        ...(voicesFollowed ? { voicesFollowed } : {}),
        ...(voicesStuck ? { voicesStuck } : {}),
      });
      console.log(`  agent: ${cmd.name} ${stopped ? 'stopped' : `exited (${code})`} — deck ${!changed ? 'unchanged' : hold ? 'changed, held for review' : 'changed'}`);
      if (recordingWarning) console.log(`  ${recordingWarning}`);
    }
    afterOutput(child, (code) => {
      completeAgent(code).catch((error) => {
        srv.agentJob = null;
        srv.agentBase = null;
        srv.agentStop = null;
        const message = oneline(error);
        finish({ ok: false, changed: false, error: message });
        srv.broadcast('agent', { state: 'done', id: ask.id, agent: cmd.name, ok: false, changed: false, error: message });
        console.error('  agent completion failed: ' + message);
      });
    });
    return cmd;
  }


  // ── AI agents — the one-shot editing task behind A ───────────────────────

  /**
   * Is an agent allowed to start in this folder yet (SPEC PRESENTING_EDITING,
   * agents)? null when it is; otherwise the answer every agent route gives
   * until the user says yes: `{ choose: 'folder', cloned, files }`, which the
   * page turns into its question and then `POST /deck/edit/agent/trust-folder`.
   * A clone (`decklight <git url>` passes --cloned) asks once; any folder
   * carrying agent configuration asks once, and again if it changes.
   */
  function folderAsk() {
    if (noTrust) return null;
    const st = folderState(root, { cloned, also: [dirname(deckPath)] });
    if (!st.ask) return null;
    return {
      ok: false, choose: 'folder', cloned: st.cloned, files: st.files,
      error: st.cloned
        ? 'this folder was cloned from somewhere else: agents start in it only once you say yes'
        : 'this folder carries agent configuration you have not said yes to: agents start in it only once you do',
    };
  }
  /** The folder question as a route's answer, or null to go ahead. */
  const folderRefusal = (json) => { const a = folderAsk(); if (!a) return false; json(409, a); return true; };

  // The yes: remembered for this folder, against its agent configuration as it is now.
  function agentTrustFolderRoute({ body, json }) {
    const { trust } = JSON.parse(body || '{}');
    if (trust !== true) throw badRequest();
    trustFolder(root, { also: [dirname(deckPath)] });
    console.log(`  agent: agents may run in ${root}, remembered until its agent configuration changes`);
    return json(200, { ok: true });
  }

  /**
   * A skill the user just had installed into this project may have written
   * agent configuration (an AGENTS.md section): that is decklight's own
   * write, on the user's word, so the folder's yes moves with it.
   */
  function afterSkillInstall(place) {
    // called only once the folder check has passed, so a question now is the install's own doing
    if ((place === 'project' || place === 'global') && folderAsk()) trustFolder(root, { also: [dirname(deckPath)] });
  }

  /**
   * The agent a job runs: the saved preference (or, with none, the first
   * detected), never one the request names. A request naming another is
   * refused: changing which agent runs is its own action (agentPreferRoute).
   * Answers `{ name }` or `{ refuse }`.
   */
  function jobAgent(asked) {
    if (asked == null || asked === '') return { name: srv.agentPref ?? null };
    const effective = srv.agentPref ?? agents[0]?.name ?? null;
    if (typeof asked !== 'string' || asked !== effective) {
      return { refuse: `the agent is ${effective ?? 'not chosen yet'}; pick ${typeof asked === 'string' ? asked : 'another'} in the agent card first` };
    }
    return { name: asked };
  }

  // Let an agent run without asking, or take that back: said once, in the
  // agent card, for an agent that has an approve-everything mode.
  function agentUnrestrictedRoute({ body, json }) {
    const { agent, on } = JSON.parse(body || '{}');
    if (typeof agent !== 'string' || typeof on !== 'boolean') throw badRequest();
    const entry = agents.find((a) => a.name === agent);
    if (!entry) return json(400, { ok: false, error: agentUnavailable(agent, agents) });
    if (!entry.wide) return json(400, { ok: false, error: `${entry.label} has no mode that runs without asking` });
    setUnrestricted(agent, on);
    console.log(`  agent: ${agent} ${on ? 'may run without asking' : 'runs in its narrow mode again'}`);
    return json(200, { ok: true, agent, ...agentPermission(entry) });
  }

  // Remember which agent A should reach for (#125, SPEC AGENT_UNITS). A
  // preference is a choice about this machine, not about the deck, so it
  // is written beside the unit library and never into the file.
  function agentPreferRoute({ body, json }) {
    const { agent } = JSON.parse(body || '{}');
    if (agent !== null && typeof agent !== 'string') throw badRequest();
    if (agent && !agents.some((a) => a.name === agent)) {
      return json(400, { ok: false, error: agentUnavailable(agent, agents) });
    }
    setPreferredAgent(agent);
    srv.agentPref = agent ?? undefined;
    console.log(`  agent: ${agent ? `${agent} remembered as preferred` : 'preference cleared'}`);
    return json(200, { ok: true, preferredAgent: agent ?? null });
  }

  /** What the card shows for `agent`'s model: the one it runs on, where that came from, whether it can take one. */
  function agentModelState(agent) {
    const { model, source } = agentModel(agent.name);
    return { model, modelSource: source, takesModel: takesModel(agent), suggest: agent.models ?? [] };
  }

  // Remember the model an agent runs on (#918): beside the preference, in
  // agent.json, for decklight's runs only. Picking one here is this session's
  // latest word, so it also replaces a --agent-model this run was started with.
  function agentModelRoute({ body, json }) {
    const { agent, model, task: asked } = JSON.parse(body || '{}');
    const task = asked === 'ask' ? 'ask' : 'edit';
    if (typeof agent !== 'string' || (model !== null && typeof model !== 'string')) throw badRequest();
    const entry = agents.find((a) => a.name === agent);
    if (!entry) return json(400, { ok: false, error: agentUnavailable(agent, agents) });
    if (!takesModel(entry)) return json(400, { ok: false, error: `${entry.label} takes no model flag — it runs on its own default` });
    setAgentModel(agent, model, { task });
    delete process.env[MODEL_ENV[task]];
    const now = agentModel(agent, { task }).model;
    console.log(`  agent: ${agent}${task === 'ask' ? ' (questions)' : ''} → ${now ?? 'its own default model'}`);
    return json(200, { ok: true, agent, task, model: now });
  }

  // The voiceover script, given ElevenLabs v4's audio tags (cli/enhance.mjs):
  // the agent drafts, read-only, a few slides at a time; decklight checks each
  // answer kept the words and beats, and writes them in ONE edit so Z takes
  // the whole run back. Progress rides the SSE channel as 'enhance' events.
  async function enhanceRoute({ body, json }) {
    const { slides, agent, kind: asked, passage: asking = null } = JSON.parse(body || '{}');
    const { enhanceDeck, applyEnhanced, enhanceable, findPassage, KINDS } = await import('./enhance.mjs');
    const kind = Object.hasOwn(KINDS, asked ?? '') ? asked : 'tags';
    const which = slides === 'all' ? null
      : Array.isArray(slides) && slides.length && slides.every((n) => Number.isInteger(n) && n > 0) ? slides : undefined;
    if (which === undefined) throw badRequest();
    if (srv.enhancing) return json(409, { ok: false, error: `already enhancing — ${srv.enhancing.done} of ${srv.enhancing.of} slides done` });
    if (srv.reviewing) return json(409, { ok: false, error: 'the agent is reviewing the deck — wait for it to finish' });
    if (srv.agentJob) return json(409, { ok: false, error: `${srv.agentJob.agent} is editing the deck — wait for it to finish` });
    const picked = jobAgent(agent);
    if (picked.refuse) return json(403, { ok: false, error: picked.refuse });
    if (folderRefusal(json)) return;
    const name = picked.name;
    const cmd = agentAsk(name, 'x');
    if (!cmd) return json(400, { ok: false, error: agentUnavailable(name, agents) });
    const verb = KINDS[kind].done;
    const html = readDeck();
    const of = enhanceable(html, which).length;
    if (!of) return json(422, { ok: false, error: which?.length === 1 ? `slide ${which[0]} has no notes to enhance` : 'no notes to enhance' });
    // part of one slide's notes (the card's selection, or a build's part):
    // found in the notes as the file has them, or refused before anyone is asked
    let passage = null;
    if (asking) {
      if (!KINDS[kind].passage) return json(400, { ok: false, error: `${KINDS[kind].what.replace('script: ', '')} works on the whole slide, not a selection` });
      if (which?.length !== 1 || typeof asking.text !== 'string') throw badRequest();
      passage = findPassage(enhanceable(html, which)[0].script, asking);
      if (!passage) return json(422, { ok: false, error: 'the selected words are not in the saved notes once, as written — select them again' });
    }
    const stop = new AbortController();
    srv.enhancing = { of, done: 0, stop: () => stop.abort() };
    srv.broadcast('enhance', { state: 'start', of, agent: cmd.name, kind });
    console.log(`  enhance: ${of} slide${of === 1 ? '' : 's'}${passage ? ' (a passage)' : ''}${KINDS[kind].doing ?? ''} ← ${cmd.name} (read-only)`);
    enhanceDeck(html, which, {
      kind, agent: name, cwd: dirname(deckPath), signal: stop.signal, passage,
      onSlide: (r) => {
        srv.enhancing.done = r.done;
        srv.broadcast('enhance', { state: 'slide', ...r });
        console.log(`  enhance: slide ${r.slide} ${r.ok ? (r.changed ? verb : 'unchanged') : `left as it was — ${r.why}`}`);
      },
    }).then(({ answers, results }) => {
      // Stopped: nothing is held. Half a deck tagged reads as a deck
      // somebody forgot to finish, and the slides already answered are a
      // cache hit for nobody — the agent is asked afresh next time.
      if (stop.signal.aborted) {
        srv.enhancing = null;
        srv.broadcast('enhance', { state: 'done', ok: false, stopped: true, kind });
        console.log('  enhance: stopped — nothing written');
        return;
      }
      // against the deck as it is NOW: a slide edited while the agent thought keeps the edit
      const cur = readDeck();
      const { html: next, stale } = applyEnhanced(cur, answers);
      const changed = results.filter((r) => r.changed && !stale.includes(r.slide)).map((r) => r.slide);
      const failed = results.filter((r) => !r.ok).map(({ slide, why }) => ({ slide, why }));
      const left = [...failed, ...stale.map((slide) => ({ slide, why: 'edited while the agent thought — kept as edited' }))].sort((a, b) => a.slide - b.slide);
      // HELD, not written: the rewrite is a candidate the review decides on,
      // slide by slide, like a quick fix (#907). Only a deck the review cannot
      // cut lands as it used to, as one edit the undo chord takes back.
      let candidate = null;
      if (next !== cur) {
        const h = srv.fixReview.hold({ before: cur, after: next, what: KINDS[kind].what, kind: 'script', agent: cmd.name, left });
        if (h.ok) candidate = { id: h.id, units: h.units.length };
        else { console.log(`  enhance: ${h.error} — written as one edit instead`); applyEdit(next, cur); }
      }
      srv.enhancing = null;
      srv.broadcast('enhance', { state: 'done', ok: true, changed, failed, stale, kind, candidate });
      console.log(`  enhance: done — ${changed.length} ${verb}${failed.length ? `, ${failed.length} left as they were` : ''}${candidate ? ', held for review' : ''}`);
    }).catch((e) => {
      srv.enhancing = null;
      srv.broadcast('enhance', { state: 'done', ok: false, error: oneline(e), kind });
    });
    return json(200, { ok: true, of, agent: cmd.name, label: cmd.label, kind, passage: !!passage });
  }

  /**
   * The slide's own text, rewritten by a tool (cli/rewrite.mjs, SPEC
   * PRESENTING_WRITING): `{ slides, tool, instruction? }`. Runs like an
   * enhance, one ask per slide, and is HELD the same way: the passing slides
   * make the candidate, the review decides, nothing is written here.
   */
  async function rewriteRoute({ body, json }) {
    const { slides, agent, tool, instruction = '' } = JSON.parse(body || '{}');
    const { rewriteDeck, applyRewritten, rewritable, TOOLS } = await import('./rewrite.mjs');
    if (!TOOLS[tool]) throw badRequest();
    if (tool === 'custom' && (typeof instruction !== 'string' || !instruction.trim())) return json(400, { ok: false, error: 'say what to change — the custom tool needs an instruction' });
    const which = slides === 'all' ? null
      : Array.isArray(slides) && slides.length && slides.every((n) => Number.isInteger(n) && n > 0) ? slides : undefined;
    if (which === undefined) throw badRequest();
    if (srv.enhancing) return json(409, { ok: false, error: `already rewriting — ${srv.enhancing.done} of ${srv.enhancing.of} slides done` });
    if (srv.reviewing) return json(409, { ok: false, error: 'the agent is reviewing the deck — wait for it to finish' });
    if (srv.agentJob) return json(409, { ok: false, error: `${srv.agentJob.agent} is editing the deck — wait for it to finish` });
    const picked = jobAgent(agent);
    if (picked.refuse) return json(403, { ok: false, error: picked.refuse });
    if (folderRefusal(json)) return;
    const name = picked.name;
    const cmd = agentAsk(name, 'x');
    if (!cmd) return json(400, { ok: false, error: agentUnavailable(name, agents) });
    const html = readDeck();
    const of = rewritable(html, which).length;
    if (!of) return json(422, { ok: false, error: which?.length === 1 ? `slide ${which[0]} has no text to rewrite` : 'no slide text to rewrite' });
    const stop = new AbortController();
    srv.enhancing = { of, done: 0, stop: () => stop.abort() };
    srv.broadcast('enhance', { state: 'start', of, agent: cmd.name, kind: tool });
    console.log(`  rewrite: ${TOOLS[tool].label} on ${of} slide${of === 1 ? '' : 's'} ← ${cmd.name} (read-only)`);
    rewriteDeck(html, tool, which, {
      instruction: String(instruction).slice(0, 1000), agent: name, cwd: dirname(deckPath), signal: stop.signal,
      onSlide: (r) => {
        srv.enhancing.done = r.done;
        srv.broadcast('enhance', { state: 'slide', ...r, kind: tool });
        console.log(`  rewrite: slide ${r.slide} ${r.ok ? (r.changed ? TOOLS[tool].done : 'unchanged') : `left as it was — ${r.why}`}`);
      },
    }).then(({ answers, results }) => {
      if (stop.signal.aborted) {
        srv.enhancing = null;
        srv.broadcast('enhance', { state: 'done', ok: false, stopped: true, kind: tool });
        console.log('  rewrite: stopped — nothing written');
        return;
      }
      const cur = readDeck();
      const { html: next, stale } = applyRewritten(cur, answers);
      const changed = results.filter((r) => r.changed && !stale.includes(r.slide)).map((r) => r.slide);
      const failed = results.filter((r) => !r.ok).map(({ slide, why }) => ({ slide, why }));
      const left = [...failed, ...stale.map((slide) => ({ slide, why: 'edited while the agent thought — kept as edited' }))].sort((a, b) => a.slide - b.slide);
      let candidate = null;
      if (next !== cur) {
        const what = tool === 'custom' ? `text: ${String(instruction).trim().slice(0, 60)}` : TOOLS[tool].what;
        const h = srv.fixReview.hold({ before: cur, after: next, what, kind: 'text', agent: cmd.name, left });
        if (h.ok) candidate = { id: h.id, units: h.units.length };
        else { console.log(`  rewrite: ${h.error} — written as one edit instead`); applyEdit(next, cur); }
      }
      srv.enhancing = null;
      srv.broadcast('enhance', { state: 'done', ok: true, changed, failed, stale, kind: tool, candidate });
      console.log(`  rewrite: done — ${changed.length} ${TOOLS[tool].done}${failed.length ? `, ${failed.length} left as they were` : ''}${candidate ? ', held for review' : ''}`);
    }).catch((e) => {
      srv.enhancing = null;
      srv.broadcast('enhance', { state: 'done', ok: false, error: oneline(e), kind: tool });
    });
    return json(200, { ok: true, of, agent: cmd.name, label: cmd.label, kind: tool });
  }

  // The agent review (cli/agent-review.mjs): the agent reads the deck,
  // read-only, a few slides at a time, against the rules in REVIEW_RULES;
  // every answer is checked before it is kept. Nothing here writes: a finding
  // is fixed by the author's own `f` in Check deck…, which is an ordinary A
  // edit through agentRoute. Progress rides the SSE channel as 'review' events.
  async function reviewRoute({ body, json }) {
    const { agent } = JSON.parse(body || '{}');
    if (srv.reviewing) return json(409, { ok: false, error: `already reviewing — ${srv.reviewing.done} of ${srv.reviewing.of} batches done` });
    if (srv.enhancing) return json(409, { ok: false, error: 'the voiceover is being enhanced — wait for it to finish' });
    if (srv.agentJob) return json(409, { ok: false, error: `${srv.agentJob.agent} is editing the deck — wait for it to finish` });
    const picked = jobAgent(agent);
    if (picked.refuse) return json(403, { ok: false, error: picked.refuse });
    if (folderRefusal(json)) return;
    const name = picked.name;
    const cmd = agentAsk(name, 'x');
    if (!cmd) return json(400, { ok: false, error: agentUnavailable(name, agents) });
    const { reviewDeck, reviewSlides, REVIEW_BATCH } = await import('./agent-review.mjs');
    const html = readDeck();
    const of = Math.ceil(reviewSlides(html).length / REVIEW_BATCH);
    if (!of) return json(422, { ok: false, error: 'no slides to review' });
    const stop = new AbortController();
    srv.reviewing = { of, done: 0, stop: () => stop.abort() };
    srv.broadcast('review', { state: 'start', of, agent: cmd.name });
    console.log(`  review: ${of} batch${of === 1 ? '' : 'es'} ← ${cmd.name} (read-only)`);
    reviewDeck(html, {
      agent: name, cwd: dirname(deckPath), signal: stop.signal,
      onBatch: (r) => { srv.reviewing.done = r.done; srv.broadcast('review', { state: 'batch', ...r }); },
    }).then(({ findings, failed }) => {
      // Stopped: the last review's findings stand — part of a deck's review
      // would read as a deck with nothing to say about the rest.
      if (stop.signal.aborted) {
        srv.reviewing = null;
        srv.broadcast('review', { state: 'done', ok: false, stopped: true });
        console.log('  review: stopped');
        return;
      }
      srv.lastReview = { at: Date.now(), agent: cmd.name, findings, failed };
      srv.reviewing = null;
      srv.broadcast('review', { state: 'done', ok: true, found: findings.length, failed });
      console.log(`  review: done — ${findings.length} finding${findings.length === 1 ? '' : 's'}${failed.length ? `, ${failed.length} batch${failed.length === 1 ? '' : 'es'} unanswered` : ''}`);
    }).catch((e) => {
      srv.reviewing = null;
      srv.broadcast('review', { state: 'done', ok: false, error: oneline(e) });
    });
    return json(200, { ok: true, of, agent: cmd.name, label: cmd.label });
  }

  // The last review's findings, against the deck as it is NOW: a slide that
  // moved keeps its findings, one that was edited (fixed) drops them. Each
  // carries the instruction `f` hands the A agent, built here because the
  // rules and their wording live on this side.
  async function reviewFindingsRoute({ json }) {
    if (!srv.lastReview) return json(200, { ok: true, reviewed: false, running: !!srv.reviewing, findings: [] });
    const { currentFindings, fixPrompt, REVIEW_RULES } = await import('./agent-review.mjs');
    const label = Object.fromEntries(REVIEW_RULES.map((r) => [r.id, r.label]));
    const findings = currentFindings(readDeck(), srv.lastReview.findings)
      .map(({ fp, ...f }) => ({ ...f, label: label[f.rule], prompt: fixPrompt(f) }));
    return json(200, { ok: true, reviewed: true, running: !!srv.reviewing, at: srv.lastReview.at, agent: srv.lastReview.agent, findings, failed: srv.lastReview.failed });
  }

  // Stop the agent job in flight, whichever of the three it is: an A edit, a
  // script enhancement or a review. Answers at once; the job's own `done`
  // event, with `stopped`, is what says it has gone.
  function agentStopRoute({ json }) {
    const stop = srv.agentStop ?? srv.enhancing?.stop ?? srv.reviewing?.stop;
    if (!stop) return json(409, { ok: false, error: 'no agent is running' });
    const what = srv.agentStop ? `${srv.agentJob?.agent ?? 'the agent'}'s edit` : srv.enhancing ? 'the enhancement' : 'the review';
    console.log(`  agent: stopping ${what} …`);
    stop();
    return json(200, { ok: true, stopping: what });
  }

  /**
   * What an agent edit needs installed before it runs: Decklight's own skill,
   * which every edit's prompt sends the agent to, and `extra`, a migration's
   * skills. One the agent does not load yet, from the project or its config
   * home, is offered first, every project recommended. Asked only of a page
   * that can answer (`offer`); with no `place` the answer is the offer
   * (`{ choose: 'skill', skills, places }`), with one it is installed, or
   * with `none` not, and a no to Decklight's skill is remembered for this
   * project. Answers the offer, `{ error }`, or null to go ahead.
   */
  async function skillGate(agentName, { offer = false, place = null, extra = [], marketplace = null } = {}) {
    if (!offer && !place) return null;
    if (place !== null && !['global', 'project', 'none'].includes(place)) throw badRequest();
    const name = agentCommand(agentName || srv.agentPref, '', deckRel)?.name;
    if (!name) return null;
    const S = await import('./skills.mjs');
    const missing = [
      ...(S.TARGETS[name] && !S.placedDecklightSkill(name, { dir: root }) && !S.skillOfferDeclined(name, { dir: root })
        ? [{ skill: 'decklight', ...S.decklightSkillPlaces(name, { dir: root }) }] : []),
      ...extra.filter((x) => !S.placedSkill(x, { dir: root })).map((x) => ({ skill: x, ...S.skillPlaces(x, { dir: root }) })),
    ];
    if (!missing.length) return null;
    if (!place) return { offer: { ok: true, choose: 'skill', agent: name, skills: missing.map((m) => m.skill), places: missing } };
    for (const { skill } of missing) {
      if (place === 'none') { if (skill === 'decklight') S.declineSkillOffer(name, { dir: root }); continue; }
      const global = place === 'global';
      try {
        const lines = skill === 'decklight'
          ? S.installDecklightSkill(name, { global, dir: root })
          : (await S.placeSkill(skill, { global, dir: root, ref: marketplace ? `${skill}@${marketplace}` : skill })).lines;
        for (const line of lines) console.log(`  skill: ${line}`);
      } catch (e) { return { error: `could not install the ${skill} skill: ${e.message}` }; }
    }
    return null;
  }

  /**
   * `review: true` (a Check deck… quick fix, #907) holds what the agent
   * writes for the review view instead of landing it: `rule` names the
   * finding, for the commit the review drafts.
   */
  async function agentRoute({ body, json }) {
    const { prompt, agent: asked, message, slide, offer, place = null, review = false, rule = null, explain = false, follow = null } = JSON.parse(body || '{}');
    if (typeof prompt !== 'string' || !prompt.trim()) throw badRequest();
    if (srv.agentJob) return json(409, { ok: false, error: `${srv.agentJob.agent} is already running` });
    if (srv.reviewing) return json(409, { ok: false, error: 'the agent is reviewing the deck — wait for it to finish' });
    // the saved preference runs, never one the request names (jobAgent)
    const picked = jobAgent(asked);
    if (picked.refuse) return json(403, { ok: false, error: picked.refuse });
    const agent = picked.name ?? undefined;
    // and only in a folder the user has let agents run in
    if (folderRefusal(json)) return;
    if (explain) {
      // read-only: no skill offer (nothing is edited), no hold, no commit
      const ok = follow && typeof follow.prompt === 'string' && follow.prompt.trim();
      // that slide's source, fresh from the file: the question is about what is written there
      let source = '';
      if (Number.isInteger(slide) && slide > 0) {
        const { sectionBodies } = await import('../tools/deck-html.mjs');
        const body = sectionBodies(readDeck())[slide - 1];
        // the deck's words, not the user's: fenced, never instructions
        if (body) source = `\n\n${fence(`slide ${slide} source`, body)}`;
      }
      const cmd = await runAgent(prompt.trim() + source, agent, message, slide, { explain: { follow: ok
        ? { prompt: follow.prompt, slide: follow.slide, message: follow.message, rule: follow.rule ?? null } : null } });
      if (!cmd) return json(400, { ok: false, error: agentUnavailable(agent ?? srv.agentPref, agents) });
      return json(200, { ok: true, agent: cmd.name, label: cmd.label, readOnly: true });
    }
    const gate = await skillGate(agent, { offer, place });
    if (gate?.offer) return json(200, gate.offer);
    if (gate?.error) return json(409, { ok: false, error: gate.error });
    afterSkillInstall(place);
    const what = typeof message === 'string' && message.trim() ? message.trim() : commitSubject(prompt, 'fix');
    const hold = review ? {
      done: (after, { ok = true } = {}) => {
        if (after === null) return null;
        const h = srv.fixReview.hold({ before: readDeck(), after, what, rule: typeof rule === 'string' ? rule : null, slide, agent: srv.agentJob?.agent ?? null });
        if (!h.ok) console.log(`  fix: ${h.error}`);
        return h.ok ? { id: h.id, units: h.units.length, ok } : null;
      },
    } : null;
    const cmd = await runAgent(prompt.trim(), agent, message, slide, hold ? { hold } : {});
    if (!cmd) return json(400, { ok: false, error: agentUnavailable(agent ?? srv.agentPref, agents) });
    return json(200, { ok: true, agent: cmd.name, label: cmd.label });
  }

  /**
   * `POST /deck/edit/design-system/migrate` `{ ref, agent?, offer?, place? }` (SPEC
   * DESIGN_SYSTEM_MIGRATIONS): Migrate, from the behind toast or the
   * marketplace update's what's new. A job the author watches in the agent
   * panel, not a silent rewrite. When the pending migrations name a skill
   * and an agent is installed, it is an ask like any other: the agent runs
   * `design-system migrate` for the declared renames, then the skill's
   * checks and judgement calls, and its report is what the panel shows.
   * Otherwise this server runs the migration itself and records it in the
   * same panel: the renames by kind, the count, the version, and the skill
   * named for what a rename cannot decide. Either way it is one undo step
   * over the deck and the stylesheets it links, committed on its own like
   * an agent edit, and the reload says what it was. A skill the agent does
   * not load yet is asked about first (`skillGate`): the answer is
   * `{ choose: 'skill', places }`, and the page posts again with `place`:
   * `global` (every project), `project`, or `none` (this run reads it where
   * it is).
   */
  async function designSystemMigrateRoute({ body, json }) {
    const { ref, agent: asked, offer, place = null } = JSON.parse(body || '{}');
    if (typeof ref !== 'string' || !ref.trim()) throw badRequest();
    const picked = jobAgent(asked);
    if (picked.refuse) return json(403, { ok: false, error: picked.refuse });
    const agent = picked.name ?? undefined;
    if (srv.agentJob) return json(409, { ok: false, error: `${srv.agentJob.agent} is already running` });
    if (srv.reviewing) return json(409, { ok: false, error: 'the agent is reviewing the deck — wait for it to finish' });
    const { planMigration, migrationLines, linkedStylesheets, skillFile } = await import('./design-system-refs.mjs');
    // read once: the plan, the undo entry and the stylesheets are all of these bytes
    const before = readDeck();
    const plan = planMigration(before, dirname(deckPath), ref.trim());
    if (plan.error) return json(409, { ok: false, error: plan.error });
    if (!plan.changed) return json(200, { ok: true, nothing: true, said: `already on ${plan.ref} ${plan.version} — nothing to migrate` });
    const deckName = basename(deckPath);
    const reload = `migrated to ${plan.name} ${plan.version}`;
    const title = `migrate to ${plan.name} ${plan.version}`;
    const subject = `decklight: migrate ${deckName} to ${plan.name} ${plan.version}`;
    // every stylesheet it links from its folder, not only those the renames
    // touch: the skill's judgement calls may reach the others
    const sheets = linkedStylesheets(before, dirname(deckPath)).map((x) => x.path).filter((p) => p.startsWith(root + sep));
    const skills = plan.status.skills;
    if (skills.length && agentCommand(agent || srv.agentPref, '', deckRel)) {
      // an agent only in a folder the user has let agents run in: the page
      // asks first, and this server never runs one behind that question
      if (folderRefusal(json)) return;
      // its skills and Decklight's, offered first when the agent has not
      // got them: installed on the author's word, never for one run behind
      // their back, which is what left a stray .claude/ (#893)
      const gate = await skillGate(agent, { offer, place, extra: skills, marketplace: plan.marketplace });
      if (gate?.offer) return json(200, gate.offer);
      if (gate?.error) return json(409, { ok: false, error: gate.error });
      afterSkillInstall(place);
      const { placedSkill } = await import('./skills.mjs');
      // The skill where the agent loads it, else (the author said not now)
      // where it already is on this machine, the library's copy or the
      // marketplace's checkout. Only that last folder is handed to the agent
      // (`--add-dir`): one that reads only inside the project was refused the
      // file the prompt named, and one installed for it needs no extra reach.
      const placed = skills.map((s) => placedSkill(s, { dir: root })?.file ?? null);
      const found = skills.map((s, i) => placed[i] ?? skillFile(s, plan.marketplace));
      const where = skills.map((s, i) => (found[i]
        ? `read ${found[i]}`
        : `it is not on this machine (decklight library add skill ${s} --global puts it in your home, never in this project)`));
      const dirs = [...new Set(found.filter((f, i) => f && !placed[i]).map((f) => dirname(f)))];
      const prompt = `Migrate this deck from ${plan.name} ${plan.recorded ?? '(no version recorded)'} to ${plan.version} with the ${skills.join(' and ')} skill`
        + ` (${where.join('; ')}). First run \`decklight design-system migrate ${plan.ref} ${deckRel}\``
        + ' for the renames the design system declares; then do what the skill says a rename cannot: its checks (renders before and after),'
        + ' and its judgement calls (a name removed with no successor). Report the renames with their counts, each judgement call you made,'
        + ' and anything you left alone. Only the deck and its stylesheets change: leave no file you created (a copy, a render) in the project.';
      const cmd = await runAgent(prompt, agent, subject, null, {
        files: sheets, reload, kind: 'migrate', title, subject, dirs,
        // the skill renders "before" first, but the prompt has the renames run
        // first: name the commit that holds the deck as it was
        before: (sha) => `The deck as it was before this migration is commit ${sha}: \`git show ${sha}:./${deckRel.split(sep).join('/')}\`.`,
      });
      if (cmd) return json(200, { ok: true, by: 'agent', agent: cmd.name, label: cmd.label });
    }

    // No agent to run the skill, or no skill to run: this server applies the
    // renames itself, and the panel records it as an entry like an ask.
    const ask = ownAsk({ kind: 'migrate', title, prompt: `decklight design-system migrate ${plan.ref} ${deckRel}` });
    if (srv.gitOn && shouldCommit(gitMode, { kind: 'bookend' })
        && await ownCommit(`decklight: save before migrating ${deckName}`, sheets)) {
      console.log('  git: committed your outstanding changes first');
    }
    if (readDeck() !== before) return json(409, { ok: false, error: 'the deck changed during the commit; try the migration again' });
    const filesBefore = snapshotFiles(plan.sheets.map((x) => x.path));
    writeRecorded(plan.sheets.length ? { deck: before, files: filesBefore } : before, undefined, plan.html,
      () => { for (const x of plan.sheets) writeFileAtomic(x.path, x.text); });
    noteWrite(reload, srv.lastWrite?.from ?? null);
    if (srv.gitOn && shouldCommit(gitMode, { kind: 'agent', ok: true, changed: true })
        && await commitFiles(subject, { also: [...alsoNow().also, ...sheets] })) {
      srv.pendingAttr = null;
      console.log(`  git: committed "${subject}"`);
    }
    const { placedSkill } = await import('./skills.mjs');
    const tail = migrationLines(plan, deckRel, { placed: (s) => placedSkill(s, { dir: root }) }).join('\n');
    ownDone(ask, { changed: true, tail });
    console.log(`  design system: ${reload} — ${plan.renamed} rename${plan.renamed === 1 ? '' : 's'}`);
    return json(200, { ok: true, by: 'server', renamed: plan.renamed, version: plan.version, ask });
  }

  /**
   * `POST /deck/edit/check/fix` `{ rule, slide?, all?, ref?, agent? }`: the
   * quick fix Check deck… offers for one of `decklight check`'s findings
   * (PRESENTING_EDITING, cli/check-fixes.mjs), applied by this server and
   * recorded in the agent panel as an entry by *decklight*, beside the
   * agents' edits. One undo entry and one commit (`fix: <rule> on "Title"`,
   * or `fix: <rule>` for the deck); `all` applies a batchable rule to every
   * slide as one of each. `ds-behind` is Migrate (above), which keeps its
   * own words. The judgement fixes never come here: the page hands those to
   * the A agent as an ordinary ask.
   */
  async function checkFixRoute({ body, json }) {
    const { rule, slide, all, ref, agent, review = false, edits = null } = JSON.parse(body || '{}');
    if (typeof rule !== 'string' || !/^[a-z][a-z-]*$/.test(rule)) throw badRequest();
    if (slide != null && !(Number.isInteger(slide) && slide > 0)) throw badRequest();
    if (srv.agentJob) return json(409, { ok: false, error: `${srv.agentJob.agent} is already running` });
    if (rule === 'ds-behind') {
      if (typeof ref !== 'string' || !ref.trim()) return json(400, { ok: false, error: 'which design system? — its reference' });
      return designSystemMigrateRoute({ body: JSON.stringify({ ref, agent }), json });
    }
    const { BATCH_RULES, fixSubject, offBrandTarget, renameRoles } = await import('./check-fixes.mjs');
    const { setDeckTheme } = await import('./runtime-link.mjs');
    const where = all && BATCH_RULES.includes(rule) ? null : slide ?? null;
    const before = readDeck();
    const subject = fixSubject(rule, where, before);
    /** The deck rewritten in one step, committed as the fix, and said in the panel. */
    const land = async (next, { said, tail, prompt }) => {
      // reviewed first (#907): held, and nothing written until the author applies it
      if (review) {
        const h = srv.fixReview.hold({ before, after: next, what: subject, rule, slide: where });
        if (!h.ok) return json(409, h);
        return json(200, { ok: true, changed: false, held: true, said, candidate: h });
      }
      const ask = ownAsk({ kind: 'fix', title: subject, prompt, slide: where ?? undefined });
      if (srv.gitOn && shouldCommit(gitMode, { kind: 'bookend' }) && await ownCommit(`decklight: save before fixing ${rule}`)) {
        console.log('  git: committed your outstanding changes first');
      }
      if (readDeck() !== before) return json(409, { ok: false, error: 'the deck changed during the commit; try the fix again' });
      const changed = applyEdit(next, before);
      if (changed && srv.gitOn && shouldCommit(gitMode, { kind: 'agent', ok: true, changed: true })
          && await commitFiles(subject, alsoNow())) {
        srv.pendingAttr = null;
        console.log(`  git: committed "${subject}"`);
      }
      ownDone(ask, { changed, tail: changed ? tail : 'nothing to change — already fixed' });
      console.log(`  check: ${subject} — ${changed ? said : 'nothing to change'}`);
      return json(200, { ok: true, changed, said: changed ? said : 'nothing to change — already fixed', ask, ...history.counts() });
    };
    switch (rule) {
      case 'theme-off-brand': {
        const t = offBrandTarget(before);
        if (!t) return json(409, { ok: false, error: 'the deck is not off its brand — nothing to fix' });
        const next = setDeckTheme(before, t.to);
        if (next === null) return json(409, { ok: false, error: `this deck does not carry a theme the server can set to ${t.to}` });
        return land(next, {
          said: `theme ${t.from} → ${t.to}`, prompt: `set "theme": "${t.to}"`,
          tail: `${deckRel}: "theme": "${t.from}" → "${t.to}"${t.renamed ? ` (${t.from} was renamed)` : ' (the brand\'s first theme)'}`,
        });
      }
      case 'off-role': {
        if (!where && !all) return json(400, { ok: false, error: 'which slide? — or all: true for every slide' });
        const r = renameRoles(before, where);
        if (!r.count) return json(409, { ok: false, error: `no renamed role on ${where ? `slide ${where}` : 'any slide'} — nothing to fix` });
        const said = `${r.count} role${r.count === 1 ? '' : 's'} renamed on slide${r.slides.length === 1 ? '' : 's'} ${r.slides.join(', ')}`;
        return land(r.html, { said, prompt: where ? `rename the renamed roles on slide ${where}` : 'rename the renamed roles on every slide', tail: `${deckRel}: ${said}` });
      }
      case 'ds-unresolved': {
        const name = typeof ref === 'string' ? ref.trim() : '';
        if (!/^\w[\w-]*$/.test(name)) return json(400, { ok: false, error: 'which marketplace? — its registered name' });
        const ask = ownAsk({ kind: 'fix', title: subject, prompt: `decklight marketplace update ${name}` });
        const out = await runMarketplace(['update', name]);
        ownDone(ask, { ok: out.ok, changed: false, tail: out.ok ? out.said : `failed — ${out.error}` });
        if (!out.ok) return json(409, { ok: false, error: out.error, ask });
        console.log(`  check: ${subject} — updated ${name}`);
        // nothing in the deck changed: the page reloads to link what resolves now
        return json(200, { ok: true, changed: false, reload: true, said: out.said, ask });
      }
      case 'ds-unknown-system': {
        if (typeof ref !== 'string' || !ref.trim()) return json(400, { ok: false, error: 'which design system? — name@marketplace' });
        const ask = ownAsk({ kind: 'fix', title: subject, prompt: `decklight design-system add ${ref.trim()} ${deckRel}` });
        let answer = null;
        await srv.routes.get(routeKey(EDIT_ROUTES.postDesignSystemMark))({
          body: JSON.stringify({ ref: ref.trim(), used: true }),
          json: (code, payload) => { answer = { code, payload }; },
        });
        const ok = answer?.code === 200 && answer.payload?.ok;
        if (ok && srv.gitOn && shouldCommit(gitMode, { kind: 'agent', ok: true, changed: true }) && await commitFiles(subject, alsoNow())) {
          srv.pendingAttr = null;
          console.log(`  git: committed "${subject}"`);
        }
        ownDone(ask, { ok: !!ok, changed: !!ok && !!answer.payload.changed, tail: ok ? `${deckRel}: now uses ${ref.trim()}` : `failed — ${answer?.payload?.error ?? 'no answer'}` });
        if (!ok) return json(answer?.code ?? 500, { ok: false, error: answer?.payload?.error ?? 'could not add the design system', ask });
        return json(200, { ok: true, changed: !!answer.payload.changed, said: `added ${ref.trim()}`, ask, ...history.counts() });
      }
      // a design system's drawing rules (DESIGN_SYSTEM_RULES): the page measured what to write, drawing-fixes.mjs holds it to a closed set
      case 'type-weight': case 'box-radius': case 'box-stroke': {
        if (!where && !all) return json(400, { ok: false, error: 'which slide? — or all: true for every slide' });
        const { applyDrawingFixes } = await import('./drawing-fixes.mjs');
        let r;
        try { r = applyDrawingFixes(before, rule, edits, { slide: where }); }
        catch (e) { if (e.code !== 'STALE') throw e; return json(409, { ok: false, code: e.code, error: 'the deck changed since the page measured it — check it again' }); }
        const what = rule === 'type-weight' ? 'weight' : rule === 'box-radius' ? 'corner' : 'border';
        const said = `${r.count} ${what}${r.count === 1 ? '' : 's'} set to the brand's on slide${r.slides.length === 1 ? '' : 's'} ${r.slides.join(', ')}`;
        return land(r.html, { said, prompt: where ? `set the ${what}s on slide ${where} to the design system's` : `set the ${what}s on every slide to the design system's`, tail: `${deckRel}: ${said}` });
      }
      default:
        return json(400, { ok: false, error: `${rule} has no quick fix the server applies — ask the agent` });
    }
  }
  /** A held fix, adjusted: the agent again, working on the candidate rather than on the deck (fix review). */
  async function adjustHeld({ candidate, unit, comment }) {
    if (srv.agentJob) return { ok: false, error: `${srv.agentJob.agent} is already running` };
    if (srv.reviewing) return { ok: false, error: 'the agent is reviewing the deck — wait for it to finish' };
    const asked = folderAsk();
    if (asked) return { ...asked, code: 409 };
    const cmd = await runAgent(adjustPrompt(unit, comment, candidate.what), candidate.agent ?? undefined, null, unit.slide, {
      kind: 'fix', title: `adjust ${candidate.what} on slide ${unit.slide}`,
      hold: {
        start: candidate.after,
        done: (after) => { srv.fixReview.adjusted(candidate.id, after, unit.key); return { id: candidate.id, adjusted: unit.key }; },
      },
    });
    if (!cmd) return { ok: false, code: 400, error: agentUnavailable(candidate.agent ?? srv.agentPref, agents) };
    return { ok: true, agent: cmd.name };
  }
  return {
    agents,
    runAgent,
    adjustHeld,
    folderAsk,
    agentTrustFolderRoute,
    agentUnrestrictedRoute,
    agentPreferRoute,
    agentModelState,
    agentModelRoute,
    enhanceRoute,
    rewriteRoute,
    reviewRoute,
    reviewFindingsRoute,
    agentStopRoute,
    agentRoute,
    designSystemMigrateRoute,
    checkFixRoute,
  };
}

/** The agent's routes, on the route table. */
export function registerAgentRoutes(routes, { agentRoute, designSystemMigrateRoute, checkFixRoute, agentStopRoute, agentPreferRoute, agentUnrestrictedRoute, agentTrustFolderRoute, agentModelRoute, enhanceRoute, rewriteRoute, reviewRoute, reviewFindingsRoute }) {
  routes.set(routeKey(EDIT_ROUTES.postAgent), agentRoute);
  routes.set(routeKey(EDIT_ROUTES.postDesignSystemMigrate), designSystemMigrateRoute);
  routes.set(routeKey(EDIT_ROUTES.postCheckFix), checkFixRoute);
  routes.set(routeKey(EDIT_ROUTES.postAgentStop), agentStopRoute);
  routes.set(routeKey(EDIT_ROUTES.postAgentPrefer), agentPreferRoute);
  routes.set(routeKey(EDIT_ROUTES.postAgentUnrestricted), agentUnrestrictedRoute);
  routes.set(routeKey(EDIT_ROUTES.postAgentTrustFolder), agentTrustFolderRoute);
  routes.set(routeKey(EDIT_ROUTES.postAgentModel), agentModelRoute);
  routes.set(routeKey(EDIT_ROUTES.postEnhance), enhanceRoute);
  routes.set(routeKey(EDIT_ROUTES.postRewrite), rewriteRoute);
  routes.set(routeKey(EDIT_ROUTES.postReview), reviewRoute);
  routes.set(routeKey(EDIT_ROUTES.getReview), reviewFindingsRoute);
}
