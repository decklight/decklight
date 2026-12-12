// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The agent in write mode: the chip that says one is still working, the A
// panel that asks one, and the jobs handed to one (a design system's
// migration, a skill it needs first, the folder it must be trusted in).
//
// A section of editmode.js until it was cut along its banners. The two typing
// cards (this panel and the notes editor) are built here too, since the panel
// is the first of them.

import { agentChipText } from './devmode.js';
import { isImeKey, mountOverlay } from './overlay.js';
import { holdDraft } from './drafts.js';
import { createDock } from './dock.js';
import { markdownNodes } from './mdtext.js';
import { aiIcon } from './aiicon.js';
import { deckFetch } from './session.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { askReviewOn } from './fixreview.js';
import { SAVE_CHORD_HINT } from './undo-chord.js';
import { TOAST } from './durations.js';

/**
 * The chip shown for as long as an agent runs, with its Stop.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createAgentChip(ctx) {
  const { root } = ctx;
  // The chip that says an agent is STILL working. A toast cannot: it expires,
  // and the job does not. This lives as long as the run does, and ticks, so the
  // difference between "thinking" and "wedged" is visible without pressing A to
  // ask. Built lazily and removed outright — a deck that never asks an agent
  // never grows the node, and `--no-trust` never reaches this code at all.
  let agentChip = null;
  let agentTick = 0;
  function paintAgentChip() {
    const text = agentChipText(ctx.agentBusy);
    if (!text) {
      clearInterval(agentTick);
      agentTick = 0;
      agentChip?.remove();
      agentChip = null;
      return;
    }
    if (!agentChip) {
      agentChip = document.createElement('div');
      agentChip.className = 'decklight-agent-chip';
      // A live region, so a screen reader is told an agent started working
      // without having to be watching the corner. Polite: it is status, and it
      // must not interrupt what is being read.
      agentChip.setAttribute('role', 'status');
      agentChip.setAttribute('aria-live', 'polite');
      const said = document.createElement('span');
      said.className = 'agent-chip-text';
      // Stop where the run is watched (PRESENTING_EDITING): it was a palette
      // row and nothing else, so an agent going the wrong way was stopped by
      // typing while it worked
      const stop = document.createElement('button');
      stop.type = 'button';
      stop.className = 'agent-chip-stop';
      stop.textContent = 'Stop';
      stop.title = 'stop the agent: what it has written so far stays, and one undo takes it back';
      stop.addEventListener('click', (e) => { e.stopPropagation(); stop.disabled = true; ctx.stopRunning(); });
      agentChip.append(said, stop);
      root.appendChild(agentChip);
    }
    // textContent, never innerHTML: `agent` is a name from the server and
    // `prompt` is the user's own words, and neither is markup.
    agentChip.querySelector('.agent-chip-text').textContent = `🤖 ${text}`;
    agentChip.title = ctx.agentBusy.prompt ? `asked: ${ctx.agentBusy.prompt}` : '';
    if (!agentTick) agentTick = setInterval(paintAgentChip, 1000);
  }
  return {
    paintAgentChip,
  };
}

/**
 * The agent panel (A), the typing card it shares with the notes editor, and the agent's jobs.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createAgentPanel(ctx) {
  const { cannot, choiceCard, debugLog, instance, root, runtime, toast, writeFetch } = ctx;
  // The two typing cards — the agent ask and the notes editor — sit BESIDE
  // the slide like the content editor (dock.js): float, or docked to an edge
  // with the stage reflowing away from the gutter, each remembered per deck
  // under its own key. Docked, you write a slide's notes while reading the
  // slide, or ask the agent about it while it is on screen.
  function typingCard(kind, dock, heading, onClose) {
    const el = document.createElement('div');
    el.className = `decklight-narr decklight-dockable decklight-editor decklight-${kind}`;
    const card = document.createElement('div');
    card.className = 'narr-card';
    const head = document.createElement('div');
    head.className = 'narr-head';
    const title = Object.assign(document.createElement('span'), { className: 'ed-heading dk-title', textContent: heading });
    head.append(title, dock.controls(onClose));
    dock.wireHeader(head);
    card.append(head);
    el.append(card);
    return { el, card, title };
  }
  function mountTypingCard(el, dock) {
    el.classList.add('dl-editor-region');
    mountOverlay(root, el, {
      modal: () => dock.isFloat(), label: el.querySelector('.ed-heading').textContent, initial: 'textarea',
    });
    // no backdrop to click: a dockable card dims nothing (the × and Esc close)
    dock.reserveGutter();
    const onResize = () => dock.reserveGutter();
    window.addEventListener('resize', onResize);
    return () => {
      el.remove();
      window.removeEventListener('resize', onResize);
      dock.release();   // or the stage keeps reflowing around a gutter nothing sits in
    };
  }

  // ask an agent (A) — hand an installed coding agent (claude, codex, bob, …)
  // a one-shot editing task; the file watcher reloads the deck when it saves,
  // and the server snapshots first so Z takes the agent's edit back.
  let agentEl = null;
  let unmountAgent = null;
  // An ask typed and not sent outlives the card (PRESENTING_EDITING): Esc,
  // ×, or another tab taking the slot keeps it, and the card opens on it
  // again. The reload waits for it, open or kept (drafts.js).
  let agentText = () => '';
  let agentKept = '';
  holdDraft(() => ((agentEl ? agentText() : agentKept).trim() ? 'your message to the agent' : null));
  const agentDock = createDock({
    root,
    reflow: () => runtime.reflow?.(),
    getEl: () => agentEl,
    closeLabel: 'close (esc)',
    name: 'Agent',
    open: () => { if (!agentEl) toggleAgentAsk(); },
    close: () => { if (agentEl) toggleAgentAsk(); },
    // with no agent CLI it still opens when there is something to show: a
    // migration decklight ran itself is recorded here (DESIGN_SYSTEM_MIGRATIONS)
    available: () => ctx.editAvailable && (ctx.editAgents.length > 0 || ctx.agentAsks.length > 0),
  });
  // A DOCKED card stays open across the reload an agent's edit causes: the
  // author asked from beside the slide and is waiting beside it for the
  // answer. Per tab, like the dock itself is per deck.
  const AGENT_OPEN_KEY = 'decklight-agent-open:' + location.pathname;
  const rememberAgentOpen = (open) => {
    try { if (open) sessionStorage.setItem(AGENT_OPEN_KEY, '1'); else sessionStorage.removeItem(AGENT_OPEN_KEY); } catch { /* no storage: it just closes */ }
  };

  function reopenAgentAsk() {
    let open = false;
    try { open = sessionStorage.getItem(AGENT_OPEN_KEY) === '1'; } catch { /* no storage */ }
    if (open && !agentEl && !agentDock.isFloat() && (ctx.editAgents.length || ctx.agentAsks.length)) toggleAgentAsk();
  }
  /** One past ask, as the card lists it: where it was asked, what, and what came of it. */
  function askRow(a) {
    const row = document.createElement('div');
    row.className = `agent-ask agent-ask-${a.state === 'running' ? 'running' : a.ok ? 'ok' : 'failed'}`;
    const meta = document.createElement('div');
    meta.className = 'agent-ask-meta';
    const at = new Date(a.startedAt || Date.now());
    meta.textContent = [a.slide ? `slide ${a.slide}` : null, a.title, a.agent,
      `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`].filter(Boolean).join(' · ');
    if (a.slide) {
      // the slide it was asked about is one click away
      meta.classList.add('agent-ask-link');
      meta.title = `go to slide ${a.slide}`;
      meta.addEventListener('click', () => instance.goto(a.slide, 0));
    }
    const said = document.createElement('div');
    said.className = 'agent-ask-prompt';
    said.textContent = a.prompt;   // textContent: the user's words are not markup
    const out = document.createElement('div');
    out.className = 'agent-ask-out';
    if (a.state === 'running') {
      out.textContent = `working…${a.activity ? ` ${a.activity}` : ''}`;
      // the run this page can stop, stopped from its own row
      if (ctx.agentBusy && (a.id == null || a.id === ctx.agentBusy.id)) {
        const stop = document.createElement('button');
        stop.type = 'button';
        stop.className = 'narr-prev-btn agent-ask-stop';
        stop.textContent = 'Stop';
        stop.title = 'stop the agent: what it has written so far stays, and one undo takes it back';
        stop.addEventListener('click', (e) => { e.stopPropagation(); stop.disabled = true; ctx.stopRunning(); });
        out.append(' ', stop);
      }
    }
    else {
      out.textContent = a.error ? `failed — ${a.error}` : !a.ok ? `failed (exit ${a.code ?? '?'})` : a.kind === 'explain' ? 'explained — nothing changed' : a.changed ? (a.kind === 'migrate' ? 'migrated the deck' : a.kind === 'fix' ? 'fixed the deck' : 'edited the deck') : 'no changes';
      // what the agent said, in the markdown it said it in: **bold** shown
      // bold, never as asterisks (mdtext.js builds nodes, never markup)
      const tail = (a.tail || '').trim();
      if (tail) {
        const md = document.createElement('div');
        md.className = 'agent-ask-md';
        md.append(...markdownNodes(tail));
        out.append(md);
      }
      // the way on from an explanation: the fix, one click away
      if (a.kind === 'explain' && a.ok && a.follow) {
        const fix = document.createElement('button');
        fix.type = 'button';
        fix.className = 'agent-ask-fix';
        fix.append(aiIcon(), 'Fix it');
        fix.title = 'the agent makes the fix: one edit, one undo entry, one commit';
        fix.addEventListener('click', () => ctx.askAgent({ ...a.follow, review: true }));
        out.append(fix);
      }
      // what the run created beside the deck and left there, kept out of its commit
      if (a.left?.length) out.append(Object.assign(document.createElement('div'), { textContent: `left beside the deck, not committed: ${a.left.join(', ')}` }));
    }
    row.append(meta, said, out);
    return row;
  }
  function toggleAgentAsk() {
    if (agentEl) {
      agentKept = agentText();
      agentText = () => '';
      unmountAgent(); agentEl = null; unmountAgent = null; ctx.paintAsks = null;
      rememberAgentOpen(false);
      return;
    }
    if (!ctx.editAvailable) {
      toast(cannot('asking an agent'), TOAST.normal);
      return;
    }
    if (!ctx.editAgents.length && !ctx.agentAsks.length) {
      toast('no agent CLI detected on the dev machine (claude, codex, bob, …)', TOAST.short);
      return;
    }
    const canAsk = ctx.editAgents.length > 0;
    const { el, card } = typingCard('agent', agentDock,
      canAsk ? 'edits the deck file' : 'what decklight ran — no agent CLI on this machine to ask', toggleAgentAsk);
    agentEl = el;
    // what was asked this session and what came of it — newest at the bottom,
    // right above where the next one is typed
    const log = document.createElement('div');
    log.className = 'agent-log';
    if (!canAsk) {
      // nothing to type to: the log alone, for what this server ran itself
      ctx.paintAsks = () => {
        log.replaceChildren(...ctx.agentAsks.map(askRow));
        log.scrollTop = log.scrollHeight;
      };
      ctx.paintAsks();
      card.append(log);
      unmountAgent = mountTypingCard(el, agentDock);
      if (!agentDock.isFloat()) rememberAgentOpen(true);
      return;
    }
    const ta = document.createElement('textarea');
    ta.className = 'narr-input edit-notes';
    ta.placeholder = `e.g. "make slide ${instance.state.slide} a split layout with the diagram on the left"`;
    ta.spellcheck = false;
    // Opens on the remembered agent, not on whichever was detected first —
    // the point of remembering one (#125). A preference naming an agent this
    // machine no longer has is ignored rather than offered.
    let pickedAgent = (ctx.preferredAgent && ctx.editAgents.some((a) => a.name === ctx.preferredAgent))
      ? ctx.preferredAgent
      : ctx.editAgents[0].name;
    const actions = document.createElement('div');
    actions.className = 'tr-actions';
    if (ctx.editAgents.length > 1) {
      const sel = document.createElement('select');
      sel.className = 'narr-prev-btn';
      for (const a of ctx.editAgents) {
        const o = document.createElement('option');
        o.value = a.name;
        o.textContent = a.label;
        sel.appendChild(o);
      }
      sel.value = pickedAgent;
      // Changing the agent REMEMBERS it: the next session's A opens here too.
      // Fire-and-forget — a preference that failed to save must not block the
      // ask the presenter actually came to make.
      sel.addEventListener('change', () => {
        pickedAgent = sel.value;
        ctx.preferredAgent = sel.value;
        paintModel();
        deckFetch(ctx.editBase + EDIT_ROUTES.postAgentPrefer.path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ agent: sel.value }),
        }).catch(() => {});
        debugLog('agent', `preferred agent → ${sel.value}`);
      });
      sel.addEventListener('keydown', (e) => e.stopPropagation());
      actions.appendChild(sel);
    }
    // The model it runs on (#918), remembered per agent beside the preference
    // and for decklight's runs only: empty is the agent's own default. An
    // agent whose CLI has no model flag shows the field disabled and says so,
    // rather than taking a value it would ignore.
    const model = document.createElement('input');
    model.className = 'narr-input agent-model';
    model.spellcheck = false;
    model.size = 12;
    model.setAttribute('aria-label', 'model');
    const suggest = document.createElement('datalist');
    suggest.id = 'decklight-agent-models';
    model.setAttribute('list', suggest.id);
    // What the picked agent is allowed to do, said under the field (SPEC
    // PRESENTING_EDITING, agents), and the one switch that widens it: an
    // agent that has an approve-everything mode runs in it only once this is
    // ticked, and one with no narrower mode does not edit until it is.
    const perm = document.createElement('div');
    perm.className = 'agent-perm';
    const permSays = document.createElement('span');
    const wideBox = document.createElement('input');
    wideBox.type = 'checkbox';
    const wideLabel = document.createElement('label');
    wideLabel.className = 'agent-perm-wide';
    wideLabel.append(wideBox, ' run without asking');
    perm.append(permSays, ' ', wideLabel);
    function paintPerm() {
      const a = ctx.editAgents.find((x) => x.name === pickedAgent);
      const name = a?.label ?? 'the agent';
      wideLabel.hidden = !a?.wide;
      wideBox.checked = !!a?.unrestricted;
      wideLabel.title = `${name} approves every command it decides on, and every file it writes, without asking`;
      permSays.textContent = a?.unrestricted ? `${name} runs without asking: every command it decides on runs.`
        : a?.allows ? `${name} ${a.allows}.`
          : a?.needsOptIn ? `${name} has no mode that asks first: it edits only once allowed to run without asking.`
            : '';
      perm.classList.toggle('agent-perm-open', !!a?.unrestricted);
    }
    wideBox.addEventListener('change', async () => {
      const a = ctx.editAgents.find((x) => x.name === pickedAgent);
      if (!a) return;
      const on = wideBox.checked;
      try {
        const res = await deckFetch(ctx.editBase + EDIT_ROUTES.postAgentUnrestricted.path, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent: a.name, on }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || res.status);
        a.unrestricted = !!j.unrestricted;
        toast(`${a.label}: ${a.unrestricted ? 'runs without asking' : 'asks before anything it is not allowed'}`, TOAST.short);
      } catch (e) {
        toast(`not saved: ${String(e.message || e)}`, TOAST.sentence);
      }
      paintPerm();
    });
    wideBox.addEventListener('keydown', (e) => e.stopPropagation());
    function paintModel() {
      paintPerm();
      const a = ctx.editAgents.find((x) => x.name === pickedAgent);
      const can = a?.takesModel !== false;
      model.disabled = !can;
      model.value = can && typeof a?.model === 'string' ? a.model : '';
      model.placeholder = can ? 'default model' : 'no model flag';
      model.title = can
        ? `the model ${a?.label ?? 'the agent'} runs on for decklight — empty for its own default`
        : `${a?.label ?? 'this agent'} takes no model flag: it runs on its own default`;
      suggest.replaceChildren(...(Array.isArray(a?.suggest) ? a.suggest : []).map((m) => {
        const o = document.createElement('option');
        o.value = m;
        return o;
      }));
    }
    model.addEventListener('change', async () => {
      const a = ctx.editAgents.find((x) => x.name === pickedAgent);
      if (!a || a.takesModel === false) return;
      const wanted = model.value.trim() || null;
      try {
        const res = await deckFetch(ctx.editBase + EDIT_ROUTES.postAgentModel.path, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ agent: a.name, model: wanted }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || res.status);
        a.model = j.model ?? null;
        toast(`${a.label}: ${a.model ? `runs on ${a.model}` : 'its own default model'}`, TOAST.brief);
        debugLog('agent', `${a.name} model → ${a.model ?? 'default'}`);
      } catch (e) {
        toast(`model not saved: ${String(e.message || e)}`, TOAST.sentence);
      }
      paintModel();
    });
    model.addEventListener('keydown', (e) => {
      if (isImeKey(e)) return;
      if (e.key === 'Enter') { model.blur(); e.preventDefault(); }
      else if (e.key === 'Escape') { toggleAgentAsk(); e.preventDefault(); }
      e.stopPropagation();
    });
    paintModel();
    actions.append(model, suggest);
    const send = async () => {
      const prompt = ta.value.trim();
      if (!prompt) return;
      if (ctx.agentBusy) { toast(`${ctx.agentBusy.agent} is still working on the last ask`, TOAST.short); return; }
      try {
        // The server runs its saved agent and refuses a request naming
        // another: what this card shows is made the saved one first.
        if (pickedAgent !== ctx.preferredAgent) {
          const r = await deckFetch(ctx.editBase + EDIT_ROUTES.postAgentPrefer.path, {
            method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agent: pickedAgent }),
          });
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || r.status);
          ctx.preferredAgent = pickedAgent;
        }
        // held for review unless Settings → Review agent asks is off (#907)
        const sent = await postAgentJob(ctx.editBase + EDIT_ROUTES.postAgent.path, { prompt, agent: pickedAgent, slide: instance.state.slide, ...(askReviewOn() ? { review: true } : {}) });
        if (!sent) { ta.focus(); return; }   // the skill card closed: the ask stays typed
        const { res, j } = sent;
        if (!res.ok) throw new Error(j.error || res.status);
        // Docked, the card stays: the ask joins its log and the answer lands
        // under it. Floating, it is a modal in the way of the slide — it goes.
        if (agentDock.isFloat()) { ta.value = ''; toggleAgentAsk(); }   // sent: nothing to keep
        else { ta.value = ''; rememberAgentOpen(true); }
        // progress lands as SSE 'agent' events → toasts and the log; the reload follows the save
      } catch (e) {
        toast(`ask failed: ${String(e.message || e)}`, TOAST.sentence);
      }
    };
    ta.addEventListener('keydown', (e) => {
      if (isImeKey(e)) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { send(); e.preventDefault(); }
      else if (e.key === 'Escape') { toggleAgentAsk(); e.preventDefault(); }
      e.stopPropagation();
    });
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'narr-prev-btn';
    btn.textContent = '🤖 send to agent';
    btn.addEventListener('click', send);
    actions.appendChild(btn);
    // before the first ask: what this is for, and three asks to start from
    // (a click types one into the box, about the slide on screen)
    const empty = document.createElement('div');
    empty.className = 'agent-empty';
    empty.append(Object.assign(document.createElement('div'), { className: 'agent-empty-say',
      textContent: 'Say what should change. The agent edits the deck file, and each ask is listed here with what came of it.' }));
    for (const text of [
      'Tighten the text on this slide',
      'Write speaker notes for this slide',
      'Split this slide in two',
    ]) {
      const b = Object.assign(document.createElement('button'), { type: 'button', className: 'agent-try', textContent: text });
      b.addEventListener('click', () => {
        ta.value = text.replace('this slide', `slide ${instance.state.slide}`);
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      });
      empty.append(b);
    }
    ctx.paintAsks = () => {
      log.replaceChildren(...ctx.agentAsks.map(askRow));
      log.hidden = !ctx.agentAsks.length;
      empty.hidden = !log.hidden;
      btn.disabled = !!ctx.agentBusy;
      log.scrollTop = log.scrollHeight;
    };
    ctx.paintAsks();
    card.append(empty, log, ta, actions, perm, agentDock.foot(`${SAVE_CHORD_HINT} sends · Esc closes`, 'ed-foot'));
    if (agentKept) { ta.value = agentKept; agentKept = ''; }
    agentText = () => ta.value;
    unmountAgent = mountTypingCard(el, agentDock);
    if (!agentDock.isFloat()) rememberAgentOpen(true);
    setTimeout(() => ta.focus(), 0);
  }

  /**
   * Migrate (DESIGN_SYSTEM_MIGRATIONS): move the deck onto the version of a
   * design system this machine serves — from the behind toast, or the
   * marketplace update's what's new. A job watched in the agent panel, which
   * opens docked on it and stays open across the reload the migration
   * causes: the agent's ask when the migration has a skill and an agent is
   * installed, the server's own entry otherwise. A skill the agent does not
   * have yet is offered first (`postAgentJob`). Answers whether it started.
   */
  async function migrateDesignSystem(ref) {
    if (!ctx.editAvailable) { toast(cannot('migrating a design system'), TOAST.normal); return false; }
    if (ctx.agentBusy) { toast(`${ctx.agentBusy.agent} is still working on the last ask`, TOAST.short); return false; }
    const wasOpen = !!agentEl;
    rememberAgentOpen(true);   // before the request: the reload may beat its answer
    try {
      const sent = await postAgentJob(ctx.editBase + EDIT_ROUTES.postDesignSystemMigrate.path,
        { ref, ...(ctx.preferredAgent && ctx.editAgents.some((a) => a.name === ctx.preferredAgent) ? { agent: ctx.preferredAgent } : {}) }, writeFetch);
      if (!sent) { if (!wasOpen) rememberAgentOpen(false); return false; }
      const { res, j } = sent;
      if (!res.ok || !j.ok) throw new Error(j.error || res.status);
      debugLog('design-system', `migrate ${ref}: ${j.nothing ? 'nothing to do' : `by ${j.by}${j.agent ? ` (${j.agent})` : ''}`}`);
      if (j.nothing) { if (!wasOpen) rememberAgentOpen(false); toast(j.said, TOAST.normal); return true; }
      // the server's own run is over by its answer: listed even if its event has not landed yet
      if (j.ask && !ctx.agentAsks.some((x) => x.id === j.ask.id)) ctx.agentAsks.push(j.ask);
      if (!agentEl) toggleAgentAsk();
      else ctx.paintAsks?.();
      return true;
    } catch (e) {
      if (!wasOpen) rememberAgentOpen(false);
      toast(`migrate failed — ${String(e.message || e)}`, TOAST.sentence);
      return false;
    }
  }

  /**
   * Where the skills an agent job needs go, when the agent does not have
   * them yet (#893): every project (the one recommended), this project, or
   * not now, and the job goes ahead with what the agent has. Resolves to the
   * answer, or null when the card was closed without one.
   */
  function chooseSkillPlace({ agent = null, skills = [], places = [] }) {
    if (!choiceCard) return Promise.resolve('none');
    const who = ctx.editAgents.find((a) => a.name === agent)?.label ?? agent ?? 'your agent';
    const names = skills.map((x) => (x === 'decklight' ? 'Decklight’s skill' : `the ${x} skill`)).join(' and ');
    const at = (k) => places.map((p) => p[k]).join(', ');
    return new Promise((done) => {
      choiceCard.open({
        title: `install ${names} for ${who}?`,
        lines: [`${who} reads ${skills.length === 1 ? 'it' : 'them'} for this, and does not have ${skills.length === 1 ? 'it' : 'them'} yet`],
        rows: [
          { value: 'global', label: 'Every project', note: `${at('global')} · recommended` },
          { value: 'project', label: 'This project only', note: at('project') },
          { value: 'none', label: 'Not now', note: 'nothing is installed, and this goes ahead without it' },
        ],
        current: 'global',
        onPick: done,
        onCancel: () => done(null),
      });
    });
  }

  /**
   * POST an agent job with the skills it needs offered first: the server
   * answers `choose: 'skill'` when the agent lacks one (only to a page that
   * says it can ask, `offer`), the card asks where it goes, and the job is
   * posted again with the answer. Resolves to `{ res, j }`, or null when the
   * card was closed and nothing was sent.
   */
  async function postAgentJob(url, body, send = deckFetch) {
    const post = (extra) => send(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, ...extra }),
    });
    const first = await withFolderTrust(() => post({ offer: true }), send);
    if (!first) return null;
    let { res, j } = first;
    if (res.ok && j.choose === 'skill') {
      const place = await chooseSkillPlace(j);
      if (!place) return null;
      res = await post({ place });
      j = await res.json().catch(() => ({}));
    }
    return { res, j };
  }

  /**
   * The question an agent's first run in a folder asks (PRESENTING_EDITING,
   * agents): the server answers `choose: 'folder'` until the user says yes
   * to letting agents run where this deck is, a folder cloned from
   * elsewhere, or one carrying agent configuration of its own. Resolves true
   * for yes, which the server remembers for the folder.
   */
  function askFolderTrust({ cloned = false, files = [] } = {}, send = deckFetch) {
    const shown = files.slice(0, 6).join(', ') + (files.length > 6 ? `, and ${files.length - 6} more` : '');
    const lines = [
      cloned ? 'This deck’s folder was cloned from somewhere else.' : 'This deck’s folder has agent configuration of its own.',
      'An agent started here reads that folder’s own instructions and settings, and can act on them.',
      ...(files.length ? [`Agent configuration here: ${shown}`] : []),
    ];
    const yes = choiceCard
      ? new Promise((done) => {
        choiceCard.open({
          title: 'let agents run in this folder?',
          lines,
          rows: [
            { value: 'yes', label: 'Yes, I trust this folder', note: 'remembered until its agent configuration changes' },
            { value: 'no', label: 'Not now', note: 'no agent is started' },
          ],
          current: 'no',
          onPick: (v) => done(v === 'yes'),
          onCancel: () => done(false),
        });
      })
      : Promise.resolve(false);
    return yes.then(async (ok) => {
      if (!ok) return false;
      const r = await send(ctx.editBase + EDIT_ROUTES.postAgentTrustFolder.path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trust: true }),
      });
      return r.ok;
    });
  }
  /**
   * Run `request` (a function returning a fetch), and when the server says
   * agents may not run in this folder yet, ask, and on a yes run it again.
   * Resolves to `{ res, j }`, or null when the answer was no.
   */
  async function withFolderTrust(request, send = deckFetch) {
    let res = await request();
    let j = await res.json().catch(() => ({}));
    if (j?.choose === 'folder') {
      if (!(await askFolderTrust(j, send))) return null;
      res = await request();
      j = await res.json().catch(() => ({}));
    }
    return { res, j };
  }
  return {
    typingCard,
    mountTypingCard,
    get agentEl() { return agentEl; },
    agentDock,
    rememberAgentOpen,
    reopenAgentAsk,
    toggleAgentAsk,
    migrateDesignSystem,
    postAgentJob,
    withFolderTrust,
  };
}
