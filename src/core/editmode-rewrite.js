// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// What the agent does to the deck's words: the voiceover script rewritten
// (tags, tone, a writing tool), and the agent review (Check deck…) with its
// fixes and its asks.
//
// Two sections of editmode.js until it was cut along its banners.

import { WRITING_TOOLS, createWritingPicker } from './writing.js';
import { deckFetch } from './session.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { UNDO_CHORD } from './undo-chord.js';
import { fixReviewOn } from './fixreview.js';
import { TOAST } from './durations.js';

/**
 * The script rewrite and the writing picker.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createScriptRewrite(ctx) {
  const { STOP_HOW, cannot, debugLog, fixReview, instance, overlays, progress, root, toast, withFolderTrust } = ctx;
  // ── the voiceover script, rewritten by the agent ──────────────────────────
  // Three rewrites (cli/enhance.mjs, SPEC PRESENTING): `tags` gives it the audio
  // tags ElevenLabs v4 performs, same words; `spoken` writes it for the ear —
  // terse notes turned into sentences a person would say; `match-slide`
  // rewords it to agree with what the slide shows. The agent drafts
  // (read-only), decklight checks and writes. One run at a time; `scope` is
  // 'slide', 'module' (the data-module chapter this slide is in) or 'all'.
  let enhanceRun = null;
  const enhanceEnded = new Set();   // told when a run ends, however it ends: the notes card's "rewriting…" mark
  const endEnhance = () => { enhanceRun = null; for (const fn of [...enhanceEnded]) fn(); };
  const REWRITES = {
    rewrite: { doing: 'rewriting', with: '', drafting: 'rewriting it', done: (x) => `rewrote ${x}` },
    tags: { doing: 'enhancing', with: ' with ElevenLabs audio tags', drafting: 'drafting audio tags', done: (x) => `enhanced ${x}` },
    spoken: { doing: 'writing for the ear', with: '', drafting: 'rewriting it as spoken sentences', done: (x) => `wrote ${x} for the ear` },
    'match-slide': { doing: 'matching the script to the slide', with: '', drafting: 'reading the slide', done: (x) => `matched ${x} to the slide` },
    // the slide's own text (cli/rewrite.mjs, PRESENTING_WRITING)
    tighten: { doing: 'tightening', with: '', drafting: 'tightening the slide text', done: (x) => `tightened ${x}`, text: true },
    typos: { doing: 'fixing typos and grammar', with: '', drafting: 'reading the slide text', done: (x) => `fixed ${x}`, text: true },
    match: { doing: 'matching the slide text to the script', with: '', drafting: 'reading the notes', done: (x) => `matched ${x} to the script`, text: true },
    custom: { doing: 'rewriting the slide text', with: '', drafting: 'rewriting the slide text', done: (x) => `rewrote ${x}`, text: true },
  };
  /**
   * The chapter slide `n` is in — `{ title, from, to }` from the deck's
   * `data-module` markers (DECK_ANATOMY) — or null when the deck has none, or
   * the slide comes before the first.
   */
  function moduleOf(n = instance.state.slide) {
    const secs = [...(instance._sections ?? [])];
    let from = 0, title = null;
    secs.forEach((sec, i) => { if (i + 1 <= n && sec.hasAttribute('data-module')) { from = i + 1; title = sec.getAttribute('data-module'); } });
    if (!from) return null;
    let to = secs.length;
    for (let i = from; i < secs.length; i++) if (secs[i].hasAttribute('data-module')) { to = i; break; }
    return { title, from, to };
  }
  // The Writing picker: which tool, which slides, then the run (writing.js)
  const writing = createWritingPicker({
    root, overlays, toast,
    tools: () => (ctx.editAvailable && ctx.editAgents.length ? WRITING_TOOLS : []),
    // the open notes card's selection or build part leads the scopes, for a tool that takes one
    where: () => ({ slide: instance.state.slide, total: instance.state.totalSlides, module: moduleOf(instance.state.slide), passage: ctx.notesPassage?.() ?? null }),
    agent: () => { const a = ctx.editAgents.find((x) => x.name === ctx.preferredAgent) ?? ctx.editAgents[0]; return a ? { label: a.label, model: a.model ?? null } : null; },
    run: (tool, scope, { instruction = '', passage = null } = {}) => enhanceScript(scope, { kind: tool.kind, instruction, passage }),
  });
  /** The picker, from any entry point: the notes editor, the V panel, the palette, the slide's menu. */
  function openWriting(opts = {}) {
    if (!ctx.editAvailable) { toast(cannot('rewriting the notes'), TOAST.normal); return; }
    if (!ctx.editAgents.length) { toast('no agent CLI detected on the dev machine (claude, codex, bob, …)', TOAST.short); return; }
    writing.open(opts);
  }
  /**
   * A writing tool, run: the notes (`tags`, `spoken` → /deck/edit/enhance) or
   * the slide's own text (`tighten`, `typos`, `match`, `custom` →
   * /deck/edit/rewrite), over this slide, its module or the deck. Either way
   * the answer is held for review (#907); the run itself only reports.
   */
  async function enhanceScript(scope = 'slide', { kind = 'tags', instruction = '', passage = null } = {}) {
    const k = REWRITES[kind] ?? REWRITES.tags;
    if (!ctx.editAvailable) { toast(cannot(k.text ? 'rewriting the slide text' : kind !== 'tags' ? 'rewriting the notes' : 'enhancing the script'), TOAST.normal); return; }
    if (!ctx.editAgents.length) { toast('no agent CLI detected on the dev machine (claude, codex, bob, …)', TOAST.short); return; }
    if (enhanceRun) { toast('the agent is already rewriting — one run at a time'); return; }
    // a passage (the notes card's selection, or a build's part) is of its own slide
    const part = (scope === 'selection' || scope === 'build') && passage ? passage : null;
    const slide = part?.slide ?? instance.state.slide;
    const mod = scope === 'module' ? moduleOf(slide) : null;
    if (scope === 'module' && !mod) { toast('this slide is not in a module — the deck marks none before it (data-module)', TOAST.long); return; }
    const slides = scope === 'all' ? 'all'
      : mod ? Array.from({ length: mod.to - mod.from + 1 }, (_, i) => mod.from + i) : [slide];
    const noun = k.text ? 'text' : 'script';
    const what = part ? `${part.scope === 'selection' ? 'the selection in' : `${part.label.replace('this build · ', '')} of`} slide ${slide}'s ${noun}`
      : scope === 'all' ? `every slide's ${noun}`
        : mod ? `the “${mod.title}” module (slides ${mod.from}–${mod.to})` : `slide ${slide}'s ${noun}`;
    const run = progress(`${k.doing}: ${what}${k.with} — asking the agent… (${STOP_HOW})`);
    enhanceRun = { run, what, kind, passage: part };
    try {
      const asked = await withFolderTrust(() => deckFetch(ctx.editBase + (k.text ? EDIT_ROUTES.postRewrite.path : EDIT_ROUTES.postEnhance.path), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(k.text ? { slides, tool: kind, instruction }
          : { slides, kind, ...(part ? { passage: { from: part.from, to: part.to, text: part.text } } : {}) }),
      }));
      if (!asked) throw new Error('no agent runs in this folder until you say yes');
      const { res: r, j } = asked;
      if (!r.ok || !j.ok) throw new Error(j.error || `the server said ${r.status}`);
      enhanceRun.of = j.of;
      run.update(`${k.doing}: ${what} — ${j.label || j.agent} is ${k.drafting} (read-only)…`);
      debugLog('enhance', `${kind}: ${j.of} slide(s) → ${j.agent}`);
    } catch (e) {
      run.done(`could not rewrite ${what} — ${e.message}`, 5200);
      endEnhance();
    }
  }
  /** What a finished run says, in one line. */
  function enhanceSummary(d) {
    const k = REWRITES[d.kind] ?? REWRITES.tags;
    if (d.stopped) return 'stopped — the script is as it was';
    if (!d.ok) return `could not rewrite the script — ${d.error}`;
    const n = d.changed.length;
    const parts = [n ? `${k.done(n === 1 ? `slide ${d.changed[0]}` : `${n} slides`)} — ${d.candidate ? 'review it before it lands' : `${UNDO_CHORD} undoes`}` : 'no slide changed'];
    if (d.failed.length) {
      parts.push(d.failed.length === 1 ? `slide ${d.failed[0].slide} left as it was: ${d.failed[0].why}`
        : `${d.failed.length} left as they were (the agent's answer did not pass the check)`);
    }
    if (d.stale.length) parts.push(`${d.stale.length === 1 ? `slide ${d.stale[0]}` : `${d.stale.length} slides`} edited meanwhile, kept`);
    return parts.join(' · ');
  }
  function enhanceEvent(d) {
    if (d.state === 'start') ctx.enhanceBusy = true;
    else if (d.state === 'done') ctx.enhanceBusy = false;
    if (d.state === 'slide' && enhanceRun) {
      enhanceRun.run.update(`${(REWRITES[enhanceRun.kind] ?? REWRITES.tags).doing}: ${enhanceRun.what} — ${d.done} of ${d.of} slide${d.of === 1 ? '' : 's'}…`);
    } else if (d.state === 'done') {
      const line = enhanceSummary(d);
      if (enhanceRun) enhanceRun.run.done(line, 6000); else toast(line, TOAST.sentence);
      endEnhance();
      debugLog('enhance', line);
      // held for review (#907): nothing landed, the review opens on it
      if (d.candidate?.id) fixReview.open(d.candidate.id);
    }
  }
  return {
    get enhanceRun() { return enhanceRun; },
    enhanceEnded,
    moduleOf,
    openWriting,
    enhanceScript,
    enhanceEvent,
  };
}

/**
 * The agent review, a fix for a finding, and an ask or an explanation from the A agent.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createAgentReview(ctx) {
  const { STOP_HOW, cannot, debugLog, fixReview, migrateDesignSystem, postAgentJob, progress, rememberAgentOpen, toast, toggleAgentAsk, withFolderTrust, writeFetch } = ctx;
  // ── the agent review (Check deck…, SPEC PRESENTING) ────────────────────────
  // The agent reads the deck, read-only, against cli/agent-review.mjs's rules;
  // the server checks every answer and keeps the findings. This page fetches
  // them on every connect (a fix reloads it) and hands them to Check deck…,
  // where `f` on one sends its prepared instruction to the A agent.
  let reviewRun = null;
  let review = { reviewed: false, findings: [] };
  const reviewListeners = new Set();

  async function loadReview() {
    try {
      const j = await (await deckFetch(ctx.editBase + EDIT_ROUTES.getReview.path)).json();
      if (j?.ok) review = { reviewed: !!j.reviewed, findings: Array.isArray(j.findings) ? j.findings : [], failed: j.failed ?? [], agent: j.agent };
    } catch { /* no server: no findings */ }
    return review;
  }
  async function reviewDeck() {
    if (!ctx.editAvailable) { toast(cannot('reviewing the deck'), TOAST.normal); return; }
    if (!ctx.editAgents.length) { toast('no agent CLI detected on the dev machine (claude, codex, bob, …)', TOAST.short); return; }
    if (reviewRun) { toast('the agent is already reviewing the deck — one review at a time'); return; }
    const run = progress(`agent review: asking the agent… (${STOP_HOW})`);
    reviewRun = { run };
    try {
      const asked = await withFolderTrust(() => deckFetch(ctx.editBase + EDIT_ROUTES.postReview.path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
      if (!asked) throw new Error('no agent runs in this folder until you say yes');
      const { res: r, j } = asked;
      if (!r.ok || !j.ok) throw new Error(j.error || `the server said ${r.status}`);
      run.update(`agent review: ${j.label || j.agent} is reading the deck (read-only)…`);
      debugLog('review', `${j.of} batch(es) → ${j.agent}`);
    } catch (e) {
      run.done(`could not review the deck — ${e.message}`, 5200);
      reviewRun = null;
    }
  }
  async function reviewEvent(d) {
    if (d.state === 'start') ctx.reviewBusy = true;
    else if (d.state === 'done') ctx.reviewBusy = false;
    if (d.state === 'batch' && reviewRun) {
      reviewRun.run.update(`agent review: ${d.done} of ${d.of} part${d.of === 1 ? '' : 's'} read · ${d.found} finding${d.found === 1 ? '' : 's'} so far…`);
    } else if (d.state === 'done') {
      const line = d.stopped ? 'agent review stopped — Check deck… keeps what the last one found'
        : !d.ok ? `could not review the deck — ${d.error}`
        : `agent review: ${d.found ? `${d.found} finding${d.found === 1 ? '' : 's'}, in Check deck…` : 'nothing to improve'}`
          + (d.failed?.length ? ` · ${d.failed.length} part${d.failed.length === 1 ? '' : 's'} went unanswered` : '');
      if (reviewRun) reviewRun.run.done(line, 6000); else toast(line, TOAST.sentence);
      reviewRun = null;
      debugLog('review', line);
      if (d.ok) { await loadReview(); for (const fn of reviewListeners) fn(review); }
    }
  }
  /**
   * An ask to the A agent prepared elsewhere — a review finding's instruction,
   * a Check deck… judgement fix: an ordinary edit (one undo entry, one commit
   * under `message`), watched in the agent panel, which opens docked on it
   * the way Migrate's does. Answers whether it was sent.
   */
  async function askAgent({ prompt, slide, message, review = false, rule = null }) {
    if (!ctx.editAvailable) { toast(cannot('fixing it'), TOAST.normal); return false; }
    if (!ctx.editAgents.length) { toast('no agent CLI detected on the dev machine (claude, codex, bob, …)', TOAST.short); return false; }
    if (ctx.agentBusy) { toast(`${ctx.agentBusy.agent} is still working on the last ask`, TOAST.short); return false; }
    try {
      // a quick fix is held for the review view unless Settings turned that off (#907)
      const held = review && fixReviewOn();
      const sent = await postAgentJob(ctx.editBase + EDIT_ROUTES.postAgent.path,
        { prompt, slide, message, ...(held ? { review: true, rule } : {}), ...(ctx.preferredAgent && ctx.editAgents.some((a) => a.name === ctx.preferredAgent) ? { agent: ctx.preferredAgent } : {}) });
      if (!sent) return false;
      const { res, j } = sent;
      if (!res.ok) throw new Error(j.error || res.status);
      debugLog('agent', `${message ?? 'ask'} → ${j.agent}`);
      // progress lands as SSE 'agent' events, as for any ask; the reload follows the save
      rememberAgentOpen(true);
      if (!ctx.agentEl) toggleAgentAsk(); else ctx.paintAsks?.();
      return true;
    } catch (e) {
      toast(`could not ask for the fix: ${String(e.message || e)}`, TOAST.sentence);
      return false;
    }
  }
  /**
   * Check deck…'s Explain further: the same agent, asked read-only (the server's
   * `explain`), answering in the agent panel. Nothing is written, no undo entry,
   * no commit. `follow` is the fix the panel offers once the answer is in.
   * Answers whether it was sent.
   */
  async function explainAgent({ prompt, slide, message, follow = null }) {
    if (!ctx.editAvailable) { toast(cannot('explaining it'), TOAST.normal); return false; }
    if (!ctx.editAgents.length) { toast('no agent CLI detected on the dev machine (claude, codex, bob, …)', TOAST.short); return false; }
    if (ctx.agentBusy) { toast(`${ctx.agentBusy.agent} is still working on the last ask`, TOAST.short); return false; }
    try {
      const sent = await postAgentJob(ctx.editBase + EDIT_ROUTES.postAgent.path,
        { prompt, slide, message, explain: true, ...(follow ? { follow } : {}), ...(ctx.preferredAgent && ctx.editAgents.some((a) => a.name === ctx.preferredAgent) ? { agent: ctx.preferredAgent } : {}) });
      if (!sent) return false;
      const { res, j } = sent;
      if (!res.ok) throw new Error(j.error || res.status);
      debugLog('agent', `${message ?? 'explain'} → ${j.agent} (read-only)`);
      rememberAgentOpen(true);
      if (!ctx.agentEl) toggleAgentAsk(); else ctx.paintAsks?.();
      return true;
    } catch (e) {
      toast(`could not ask for the explanation: ${String(e.message || e)}`, TOAST.sentence);
      return false;
    }
  }
  /** `f` on an agent-review finding: its prepared instruction, as an A edit held for the review first (#907). */
  const fixFinding = (f) => askAgent({ prompt: f.prompt, slide: f.slide, message: `review: ${f.label} on slide ${f.slide}`, review: true, rule: f.rule ?? null });

  /**
   * A quick fix Check deck… offers for one of `decklight check`'s findings
   * (PRESENTING_EDITING): applied by the server (`POST /deck/edit/check/fix`,
   * cli/check-fixes.mjs) as one undo step and one commit, and recorded in the
   * agent panel's log as an entry by decklight. `ds-behind` is Migrate. The
   * answer is the route's, or null when nothing was done.
   */
  async function fixProblem({ rule, slide = null, ref = null, all = false, review = false, edits = null }) {
    if (!ctx.editAvailable) { toast(cannot('fixing it'), TOAST.normal); return null; }
    if (ctx.agentBusy) { toast(`${ctx.agentBusy.agent} is still working on the last ask`, TOAST.short); return null; }
    if (rule === 'ds-behind') return (await migrateDesignSystem(ref)) ? { ok: true } : null;
    try {
      const res = await writeFetch(ctx.editBase + EDIT_ROUTES.postCheckFix.path, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ rule, slide, ref, all, ...(edits ? { edits } : {}), ...(review && fixReviewOn() ? { review: true } : {}), ...(ctx.preferredAgent && ctx.editAgents.some((a) => a.name === ctx.preferredAgent) ? { agent: ctx.preferredAgent } : {}) }),
      });
      const j = await res.json().catch(() => ({}));
      // held for review (#907): nothing was written, the review opens on it
      if (res.ok && j.ok && j.held) {
        debugLog('check', `fix ${rule} held for review: ${j.said}`);
        fixReview.open(j.candidate.id);
        return j;
      }
      // the server's own entry is over by its answer: listed even if its event has not landed yet
      if (j.ask && !ctx.agentAsks.some((x) => x.id === j.ask.id)) { ctx.agentAsks.push(j.ask); ctx.paintAsks?.(); }
      if (!res.ok || !j.ok) throw new Error(j.error || res.status);
      debugLog('check', `fix ${rule}${slide ? ` on slide ${slide}` : all ? ' on every slide' : ''}: ${j.said}`);
      toast(j.changed ? `${j.said} — ${UNDO_CHORD} undoes · logged in the agent panel` : j.said, TOAST.normal);
      if (j.reload) location.reload();   // nothing in the deck changed, but what the page links did
      return j;
    } catch (e) {
      toast(`could not fix ${rule} — ${String(e.message || e)}`, TOAST.read);
      return null;
    }
  }
  return {
    get reviewRun() { return reviewRun; },
    get review() { return review; },
    reviewListeners,
    loadReview,
    reviewDeck,
    reviewEvent,
    askAgent,
    explainAgent,
    fixFinding,
    fixProblem,
  };
}
