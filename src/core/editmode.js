// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Everything the deck can only do while `decklight <deck>`'s edit server is serving
// it: live reload, the notes editor, asking an installed agent for an edit,
// undo/redo over the server's history, and the R dialog that puts the deck back
// to any commit.
//
// One capability, hanging off a single probe — /deck/ping, answered once at
// startup — and everything in it either posts to that server or refuses with
// the same "you are not in write mode" message. Nothing else in the engine
// needs to know the server exists; layout cycling, the one other thing that
// saves through it, asks available()/base().
//
// This file is the connection and the assembly: the probe, the event stream,
// edits in flight, undo and redo, and the object createEditMode answers with.
// Each feature that grew around the connection is a module beside this one
// (editmode-commit.js, -lock.js, -reload.js, -fixes.js, -agent.js, -notes.js,
// -element.js, -slideops.js, -content.js, -history.js, -wizard.js,
// -handover.js, -rewrite.js, -publish.js): a factory handed the one context
// built here (`ctx`, typed in editmode-context.js), which is the only way one
// module reaches another's state or functions.
//
// The phone remote is NOT here (NO_TRUST#REMOTE). It hangs off a second, smaller
// probe — wireRemote, below — because it belongs to a server with no
// edit surface at all, and a clicker should never have cost you one.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { probeDeckServer, markSessionEnded } from './editor-connection.js';
import { wireClicker } from './phone-clicker.js';
import { boundedFetch, pushToastText } from './devmode.js';
import { reopenPanel } from './dock.js';
import { fixReviewOn, askReviewOn } from './fixreview.js';
import { UNDO_CHORD, undoSaid } from './undo-chord.js';
import { createEditCommit } from './edit-commit.js';
import { fetchEditRoute } from './session.js';
import { sharedEventSource } from './shared-events.js';
import { createAgentChip, createAgentPanel } from './editmode-agent.js';
import { createCommitWindow } from './editmode-commit.js';
import { createContentEditor } from './editmode-content.js';
import { createElementMenu } from './editmode-element.js';
import { createFixGlue } from './editmode-fixes.js';
import { createHandover } from './editmode-handover.js';
import { createHistoryOverlay } from './editmode-history.js';
import { createLock } from './editmode-lock.js';
import { createNotesEditor } from './editmode-notes.js';
import { createPublishing } from './editmode-publish.js';
import { createReloadHandling } from './editmode-reload.js';
import { createAgentReview, createScriptRewrite } from './editmode-rewrite.js';
import { createSlideOps } from './editmode-slideops.js';
import { createWizard } from './editmode-wizard.js';
import { TOAST } from './durations.js';

/** Wire the dev-server features to a deck. */
export function createEditMode({
  root, config, params, printMode, toast, actionToast = null, progress, debugLog, debugReload = () => {}, overlays, instance, runtime,
  notesSegs, notesDraft = (sl) => notesSegs(sl).join('\n\n⟨CLICK⟩\n\n'), renderTheme = () => ({}), previewQuery = () => '?embedded',
  knownConcepts = () => [],
  captionsOn = () => false, toggleCaptions = null,
  choiceCard = null,
  speak = null,
  openTrackVoice = null, connection = null, present = null, upstream = null,
}) {
  // An error, said in full (PRESENTING_EDITING): every failure message here
  // used to be cut at sixty or eighty characters, mid-sentence, which is
  // usually just before the part that says what to do. Whitespace collapsed,
  // and a cap only against a whole page of server output.
  const errText = (e) => {
    const t = String(e?.message ?? e ?? '').replace(/\s+/g, ' ').trim();
    return t.length > 600 ? `${t.slice(0, 600)}…` : t;
  };

  // The one context every module of the editor is handed (EditContext,
  // editmode-context.js): this function's arguments, the connection's state,
  // and what each module answers with. A getter each, read when used, so a
  // `let` is its current value and a module created further down is reached
  // once it exists. A setter only where a module writes state it does not own.
  /** @type {import('./editmode-context.js').EditContext} */
  const ctx = {
    get actionToast() { return actionToast; },
    get addContent() { return elementMenu.addContent; }, set addContent(v) { elementMenu.addContent = v; },
    get agentAsks() { return agentAsks; },
    get agentBusy() { return agentBusy; },
    get agentDock() { return agentPanel.agentDock; },
    get agentEl() { return agentPanel.agentEl; },
    get armMark() { return handover.armMark; },
    get askAgent() { return agentReview.askAgent; },
    get buildEdit() { return elementMenu.buildEdit; }, set buildEdit(v) { elementMenu.buildEdit = v; },
    get bundleEstimate() { return handover.bundleEstimate; },
    get cannot() { return lock.cannot; },
    get canvas() { return elementMenu.canvas; }, set canvas(v) { elementMenu.canvas = v; },
    get captionsOn() { return captionsOn; },
    get checkOpen() { return commitWindow.checkOpen; }, set checkOpen(v) { commitWindow.checkOpen = v; },
    get choiceCard() { return choiceCard; },
    get chooseNewSlide() { return slideOps.chooseNewSlide; },
    get clipboardOps() { return elementMenu.clipboardOps; }, set clipboardOps(v) { elementMenu.clipboardOps = v; },
    get closeCommit() { return commitWindow.closeCommit; },
    get closeElementMenu() { return elementMenu.closeElementMenu; },
    get closeRestore() { return historyOverlay.closeRestore; },
    get commit() { return commit; },
    get commitDraftAfterReload() { return fixes.commitDraftAfterReload; },
    get commitNow() { return commitWindow.commitNow; }, set commitNow(v) { commitWindow.commitNow = v; },
    get commitRemove() { return elementMenu.commitRemove; },
    get conceptTarget() { return elementMenu.conceptTarget; },
    get conceptTools() { return elementMenu.conceptTools; }, set conceptTools(v) { elementMenu.conceptTools = v; },
    get conversationMenu() { return elementMenu.conversationMenu; }, set conversationMenu(v) { elementMenu.conversationMenu = v; },
    get cycleNotesQuiet() { return notes.cycleNotesQuiet; },
    get debugLog() { return debugLog; },
    get debugReload() { return debugReload; },
    get deckHistory() { return deckHistory; },
    get duplicateElement() { return elementMenu.duplicateElement; },
    get editAgents() { return editAgents; },
    get editAvailable() { return editAvailable; }, set editAvailable(v) { editAvailable = v; },
    get editBase() { return editBase; },
    get editConcepts() { return elementMenu.editConcepts; }, set editConcepts(v) { elementMenu.editConcepts = v; },
    get editEl() { return notes.editEl; },
    get editNotesFor() { return notes.editNotesFor; },
    get elementEditListeners() { return elementMenu.elementEditListeners; },
    get elementEditOn() { return elementMenu.elementEditOn; },
    get elementMove() { return elementMenu.elementMove; }, set elementMove(v) { elementMenu.elementMove = v; },
    get elementTargetOf() { return elementMenu.elementTargetOf; },
    get enhanceBusy() { return handover.enhanceBusy; }, set enhanceBusy(v) { handover.enhanceBusy = v; },
    get enhanceEnded() { return rewrite.enhanceEnded; },
    get enhanceEvent() { return rewrite.enhanceEvent; },
    get enhanceRun() { return rewrite.enhanceRun; },
    get enhanceScript() { return rewrite.enhanceScript; },
    get errText() { return errText; },
    get explainAgent() { return agentReview.explainAgent; },
    get exportBusy() { return handover.exportBusy; }, set exportBusy(v) { handover.exportBusy = v; },
    get exportDeck() { return handover.exportDeck; },
    get exportRevision() { return handover.exportRevision; }, set exportRevision(v) { handover.exportRevision = v; },
    get fileChanged() { return reloads.fileChanged; },
    get fixFinding() { return agentReview.fixFinding; },
    get fixProblem() { return agentReview.fixProblem; },
    get fixReview() { return fixes.fixReview; },
    get inspectHook() { return elementMenu.inspectHook; }, set inspectHook(v) { elementMenu.inspectHook = v; },
    get inspectorOpen() { return contentEditor.inspectorOpen; }, set inspectorOpen(v) { contentEditor.inspectorOpen = v; },
    get instance() { return instance; },
    get runtime() { return runtime; },
    get knownConcepts() { return knownConcepts; },
    get LIVE() { return slideOps.LIVE; },
    get loadReview() { return agentReview.loadReview; },
    get locked() { return locked; }, set locked(v) { locked = v; },
    get lockListeners() { return lock.lockListeners; },
    get markArmed() { return handover.markArmed; },
    get markConfirmed() { return handover.markConfirmed; },
    get menuEl() { return elementMenu.menuEl; },
    get menuRows() { return elementMenu.menuRows; },
    get menuSel() { return elementMenu.menuSel; },
    get menuTarget() { return elementMenu.menuTarget; },
    get migrateDesignSystem() { return agentPanel.migrateDesignSystem; },
    get moduleOf() { return rewrite.moduleOf; },
    get mountTypingCard() { return agentPanel.mountTypingCard; },
    get NEW_SLIDE_KINDS() { return slideOps.NEW_SLIDE_KINDS; },
    get notesClosed() { return notes.notesClosed; },
    get notesDock() { return notes.notesDock; },
    get notesDraft() { return notesDraft; },
    get notesPassage() { return notes.notesPassage; },
    get notesQuiet() { return notes.notesQuiet; },
    get notesQuietLabel() { return notes.notesQuietLabel; },
    get notesReadOnly() { return notes.notesReadOnly; },
    get notesRefresh() { return notes.notesRefresh; },
    get notesSave() { return notes.notesSave; },
    get noTrust() { return noTrust; },
    get offline() { return reloads.offline; },
    get OFFLINE_GRACE_MS() { return reloads.OFFLINE_GRACE_MS; },
    get offlineTimer() { return reloads.offlineTimer; }, set offlineTimer(v) { reloads.offlineTimer = v; },
    get openCommit() { return commitWindow.openCommit; },
    get openElementContentEditor() { return contentEditor.openElementContentEditor; },
    get openElementMenu() { return elementMenu.openElementMenu; },
    get openHistory() { return historyOverlay.openHistory; },
    get openInEditor() { return elementMenu.openInEditor; }, set openInEditor(v) { elementMenu.openInEditor = v; },
    get openTrackVoice() { return openTrackVoice; },
    get openWizard() { return wizard.openWizard; },
    get openWriting() { return rewrite.openWriting; },
    get overlays() { return overlays; },
    get PAGE_ID() { return PAGE_ID; },
    get paintAgentChip() { return agentChipOf.paintAgentChip; },
    get paintAsks() { return paintAsks; }, set paintAsks(v) { paintAsks = v; },
    get paintCommitChip() { return commitWindow.paintCommitChip; },
    get paintLockChip() { return lock.paintLockChip; },
    get paintSlideNum() { return commitWindow.paintSlideNum; },
    get patchNotes() { return notes.patchNotes; },
    get pictures() { return elementMenu.pictures; }, set pictures(v) { elementMenu.pictures = v; },
    get postAgentJob() { return agentPanel.postAgentJob; },
    get postConcept() { return elementMenu.postConcept; },
    get preferredAgent() { return preferredAgent; }, set preferredAgent(v) { preferredAgent = v; },
    get previewQuery() { return previewQuery; },
    get printMode() { return printMode; },
    get probed() { return probed; },
    get progress() { return progress; },
    get PUBLISH_ARM_MS() { return publishing.PUBLISH_ARM_MS; },
    get publishDeck() { return publishing.publishDeck; },
    get publishNow() { return publishing.publishNow; },
    get pushTagsOn() { return historyOverlay.pushTagsOn; },
    get reloadWhenSafe() { return reloads.reloadWhenSafe; },
    get rememberAgentOpen() { return agentPanel.rememberAgentOpen; },
    get renderTheme() { return renderTheme; },
    get reopenAgentAsk() { return agentPanel.reopenAgentAsk; },
    get reopenContentEditor() { return contentEditor.reopenContentEditor; },
    get reopenNotes() { return notes.reopenNotes; },
    get restoreRows() { return historyOverlay.restoreRows; },
    get resumeHandover() { return handover.resumeHandover; },
    get review() { return agentReview.review; },
    get reviewBusy() { return handover.reviewBusy; }, set reviewBusy(v) { handover.reviewBusy = v; },
    get reviewDeck() { return agentReview.reviewDeck; },
    get reviewEvent() { return agentReview.reviewEvent; },
    get reviewListeners() { return agentReview.reviewListeners; },
    get reviewRun() { return agentReview.reviewRun; },
    get root() { return root; },
    get running() { return handover.running; },
    get SAID_KEY() { return SAID_KEY; },
    get saveStyles() { return elementMenu.saveStyles; },
    get selectElementRow() { return elementMenu.selectElementRow; },
    get selectionOf() { return elementMenu.selectionOf; }, set selectionOf(v) { elementMenu.selectionOf = v; },
    get served() { return served; },
    get setLocked() { return lock.setLocked; },
    get setOffline() { return reloads.setOffline; },
    get setPushTags() { return historyOverlay.setPushTags; },
    get several() { return elementMenu.several; }, set several(v) { elementMenu.several = v; },
    get shapes() { return elementMenu.shapes; }, set shapes(v) { elementMenu.shapes = v; },
    get showExport() { return handover.showExport; },
    get slideAddedListeners() { return slideOps.slideAddedListeners; },
    get slideOp() { return slideOps.slideOp; },
    get slideRowsOf() { return elementMenu.slideRowsOf; }, set slideRowsOf(v) { elementMenu.slideRowsOf = v; },
    get speak() { return speak; },
    get STOP_HOW() { return handover.STOP_HOW; },
    get stopRunning() { return handover.stopRunning; },
    get styleClip() { return elementMenu.styleClip; }, set styleClip(v) { elementMenu.styleClip = v; },
    get syncEditing() { return elementMenu.syncEditing; },
    get syncExport() { return handover.syncExport; },
    get tableRows() { return elementMenu.tableRows; }, set tableRows(v) { elementMenu.tableRows = v; },
    get toast() { return toast; },
    get toggleAgentAsk() { return agentPanel.toggleAgentAsk; },
    get toggleAskReview() { return fixes.toggleAskReview; },
    get toggleCaptions() { return toggleCaptions; },
    get toggleEditor() { return notes.toggleEditor; },
    get toggleFixReview() { return fixes.toggleFixReview; },
    get toggleLock() { return lock.toggleLock; },
    get turnInto() { return elementMenu.turnInto; }, set turnInto(v) { elementMenu.turnInto = v; },
    get typingCard() { return agentPanel.typingCard; },
    get undoToast() { return elementMenu.undoToast; },
    get withFolderTrust() { return agentPanel.withFolderTrust; },
    get writeConcepts() { return elementMenu.writeConcepts; },
    get writeFetch() { return writeFetch; },
    get writesSettled() { return writesSettled; },
  };

  // ── write mode + live reload — SPEC PRESENTING ───────────────────────────────────
  // Served by the edit server: the deck subscribes to /deck/events and
  // reloads whenever the file changes on disk (any editor works — the
  // #/slide/step hash restores the position). S opens a notes editor whose
  // Save writes the current slide's aside back through the server. A deck
  // opened via file:// still probes the server at its default localhost port
  // (config.edit.url overrides), and learns only that one is running: it is
  // told where the deck that can be edited is. A basename guard keeps a
  // server that's serving a DIFFERENT deck out of it. Editing is the served
  // page's: every request carries the session token the server wrote into
  // that page (session.js), which a page from disk, another tab and a
  // plugin's frame do not have (SPEC PRESENTING_EDITING, cli/serve.mjs).
  let editAvailable = false;
  let locked = false;     // the deck's lock (PRESENTING): the server's state, mirrored here
  let served = false;     // a server answered the probe, with trust or without
  let noTrust = false;   // …and it was without trust
  let editBase = '';
  let editAgents = [];   // [{name, label, installed}] the dev machine can run
  let preferredAgent = null; // the one A reaches for, remembered server-side (#125)
  let editWizards = [];  // [{name, qualified, title}] engines a marketplace declares a wizard for
  let agentBusy = null;  // {agent, prompt, startedAt} while a one-shot runs
  // This session's asks, oldest first, each with the slide it was asked from
  // and what came of it — kept by the edit server (an agent's edit reloads
  // the page), mirrored here from /deck/ping and the 'agent' events.
  let agentAsks = [];
  let paintAsks = null;  // set while the agent card is open
  let pushToastShown = false;  // at most one push nudge per session, by construction
  const agentChipOf = createAgentChip(ctx);
  const commitWindow = createCommitWindow(ctx);

  // Resolves when the probe has finished asking — WIRED UP OR NOT. `available()`
  // is false for both "no server" and "have not asked yet", and a caller that
  // cannot tell those apart makes the wrong choice for the wrong reason: the
  // recorder read it 700ms after load and sent a whole take to the download
  // folder because the answer had not arrived, not because there was no server.
  let probeSettled;
  let probed = false;   // the probe has answered, either way
  const settled = new Promise((r) => { probeSettled = () => { probed = true; r(); }; });
  if (!printMode && !params.has('embedded')) {
    (async () => {
      // Even with a ping in hand, let the engine wire its tools first.
      const answer = await (connection ?? probeDeckServer({ config, toast, actionToast, debugLog }));
      if (answer?.ping.noTrust) {
        served = true;
        noTrust = true;
        present?.(answer.base, answer.ping);
        probeSettled();
        return;
      }
      if (answer) {
        const { base, ping: j } = answer;
        try {
          served = true;
          editBase = base;
          noteHistory(j);
          locked = j.locked === true;
          editAvailable = !locked;
          for (const fn of readyListeners) { try { fn(); } catch { /* a listener's own problem */ } }
          ctx.paintLockChip();
          ctx.syncEditing();   // editing is on from the moment write mode answers
          // The speaker view saves rehearsal timings through this (PRESENTING
          // REHEARSAL_TIMINGS); with no edit server it is undefined and the
          // timings stay in the browser instead.
          runtime.saveTimings = async (timings) => {
            const res = await writeFetch(editBase + EDIT_ROUTES.postTimings.path, {
              method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ timings }),
            });
            if (!res.ok) throw new Error(await res.text());
            debugLog('edit', `rehearsal timings saved — ${timings.length} slides`);
          };
          editAgents = Array.isArray(j.agents) ? j.agents : [];
          preferredAgent = typeof j.preferredAgent === 'string' ? j.preferredAgent : null;
          editWizards = Array.isArray(j.wizards) ? j.wizards : [];
          // Said once per session, and only when there is enough of it to be
          // worth interrupting for. A session that STARTS forty commits behind
          // hears it immediately rather than waiting for the next commit.
          const pushMsg = pushToastText(j.remote);
          if (pushMsg) { pushToastShown = true; toast(pushMsg, TOAST.long); }
          // What is uncommitted, as of this load: a deck reopened mid-session
          // shows the chip immediately instead of waiting for the next tick.
          if (j.commit) { ctx.commitNow = j.commit; ctx.paintCommitChip(); }
          agentBusy = j.agentBusy || null; // an agent may already be mid-run across a reload
          // …and so may an export, an enhancement or a review: the palette's
          // Stop row offers to stop it whether or not this page started it
          ctx.exportBusy = j.exportBusy || null;
          ctx.enhanceBusy = !!j.enhanceBusy;
          ctx.reviewBusy = !!j.reviewBusy;
          agentAsks = Array.isArray(j.agentAsks) ? j.agentAsks : [];
          if (agentBusy) toast(`${agentBusy.agent} is editing the deck…`, TOAST.brief);
          // The chip is restored too, with the SERVER's startedAt — a reload
          // mid-run is exactly when "is it still going?" is hardest to answer.
          ctx.paintAgentChip();
          ctx.reopenAgentAsk();   // a docked agent card open before the reload is open after it
          ctx.reopenNotes();      // …and the notes card a save reloaded, where the author was
          ctx.reopenContentEditor();   // …and the HTML editor, on the element its ⌘⏎ saved
          reopenPanel(root);       // …and whichever other panel held the slot (the inspector)
          const es = sharedEventSource(base + EDIT_ROUTES.getEvents.path);
          // the server says what wrote the file; the debug log keeps it across
          // the reload. An outside edit of slides alone is swapped in place.
          es.onmessage = (ev) => ctx.fileChanged(ev.data);
          es.addEventListener('history', (ev) => { try { noteHistory(JSON.parse(ev.data)); } catch { /* malformed event */ } });
          // the server gone (stopped, crashed, the laptop asleep): said at once,
          // because every save from here fails until it is back
          es.onerror = () => {
            if (markSessionEnded(es)) { ctx.reloadWhenSafe('the deck server was started again'); return; }
            if (!ctx.offline && !ctx.offlineTimer) ctx.offlineTimer = setTimeout(() => { ctx.offlineTimer = 0; ctx.setOffline(true); }, ctx.OFFLINE_GRACE_MS);
          };
          es.onopen = () => {
            clearTimeout(ctx.offlineTimer);
            ctx.offlineTimer = 0;
            if (ctx.offline) ctx.setOffline(false);
            ctx.syncExport();
          };
          // the lock turned, in this tab or another: every page follows
          es.addEventListener('lock', (ev) => {
            try { ctx.setLocked(JSON.parse(ev.data).locked === true); } catch { /* malformed */ }
          });
          // The phone remote is the server's in either mode (NO_TRUST#REMOTE):
          // with --remote, write mode gets the clicker and the QR too.
          wireClicker(instance, runtime, base, es, j);
          // A notes save is not a reload: every open view of the deck gets
          // the slide's new notes and puts them in place (narration, the
          // speaker view, a notes card left open in another tab)
          // the deck's theme, picked on another page: follow it, no reload
          es.addEventListener('theme', (ev) => {
            try {
              const d = JSON.parse(ev.data);
              if (d.from !== PAGE_ID && typeof d.theme === 'string') root.dispatchEvent(new CustomEvent('decklight:theme', { detail: { theme: d.theme } }));
            } catch { /* malformed: the next reload settles it */ }
          });
          // colours or type picked in another page's inspector, written in
          // place there: this page has the old ones, and reloads for the new
          es.addEventListener('styles', (ev) => {
            try { if (JSON.parse(ev.data).from !== PAGE_ID) ctx.reloadWhenSafe('colours or type picked in another tab'); } catch { /* malformed: the next reload settles it */ }
          });
          // text, code or a label saved in place on another page: this page
          // has the old words, and reloads for the new
          es.addEventListener('content', (ev) => {
            try { if (JSON.parse(ev.data).from !== PAGE_ID) ctx.reloadWhenSafe('text saved in another tab'); } catch { /* malformed: the next reload settles it */ }
          });
          // a build changed in place on another page (the Builds tab, Build ▸,
          // Animate ▸): this page counts the old steps, and reloads for the new
          es.addEventListener('builds', (ev) => {
            try { if (JSON.parse(ev.data).from !== PAGE_ID) ctx.reloadWhenSafe('builds changed in another tab'); } catch { /* malformed: the next reload settles it */ }
          });
          // a layout picked on another page: put it on the slide here, no reload
          es.addEventListener('layout', (ev) => {
            try {
              const d = JSON.parse(ev.data);
              if (d.from !== PAGE_ID) root.dispatchEvent(new CustomEvent('decklight:layout', { detail: { slide: d.slide, layout: d.layout } }));
            } catch { /* malformed: the next reload settles it */ }
          });
          // a slide's settings changed on another page (the Slide tab): put them on its slides here, no reload
          es.addEventListener('slide-attrs', (ev) => {
            try {
              const d = JSON.parse(ev.data);
              if (d.from !== PAGE_ID && Array.isArray(d.edits)) root.dispatchEvent(new CustomEvent('decklight:slide-attrs', { detail: { edits: d.edits } }));
            } catch { /* malformed: the next reload settles it */ }
          });
          // the deck's concept colours, pinned on another page: repaint here, no reload (#718)
          es.addEventListener('concepts', (ev) => {
            try {
              const d = JSON.parse(ev.data);
              if (d.from !== PAGE_ID && d.concepts && typeof d.concepts === 'object') root.dispatchEvent(new CustomEvent('decklight:concepts', { detail: { concepts: d.concepts } }));
            } catch { /* malformed: the next reload settles it */ }
          });
          // a quick fix under review was adjusted by the agent (#907)
          es.addEventListener('candidate', (ev) => {
            try { ctx.fixReview.update(JSON.parse(ev.data)); } catch { /* malformed: Esc and fix again */ }
          });
          es.addEventListener('notes', (ev) => {
            try { const { slide, aside, from } = JSON.parse(ev.data); ctx.patchNotes(slide, aside, from); } catch { /* malformed: the next reload settles it */ }
          });
          es.addEventListener('commit', (ev) => {
            try {
              ctx.commitNow = JSON.parse(ev.data);
              ctx.paintCommitChip();
              debugLog('git', `uncommitted: ${ctx.commitNow.lines} lines`);
            } catch { /* the chip keeps whatever it last knew */ }
          });
          es.addEventListener('agent', (ev) => {
            try {
              const d = JSON.parse(ev.data);
              const ask = agentAsks.find((a) => a.id != null && a.id === (d.id ?? agentBusy?.id));
              if (d.state === 'activity') {
                if (agentBusy) { agentBusy.activity = d.text; ctx.paintAgentChip(); }
                if (ask) ask.activity = d.text;
                debugLog('agent', `activity: ${d.text}`);
              } else if (d.state === 'start') {
                agentBusy = d;
                if (!ask) agentAsks.push({ ...d, state: 'running' });
                ctx.paintAgentChip();
                toast(`🤖 ${d.agent} is editing the deck…`, TOAST.short);
                debugLog('agent', `${d.agent} start: ${(d.prompt || '').slice(0, 80)}`);
              } else if (d.state === 'done') {
                agentBusy = null;
                if (ask) Object.assign(ask, d, { finishedAt: Date.now() });
                ctx.paintAgentChip();
                const status = d.ok ? '' : d.error ? ` — ${d.error}` : ` (exit ${d.code})`;
                // a fix held for review (#907): nothing landed, the review opens on it
                if (d.candidate) {
                  if (!d.candidate.adjusted) {
                    toast(`🤖 ${d.agent} proposed an edit — review it before it lands${status}`, TOAST.normal);
                    ctx.fixReview.open(d.candidate.id);
                  }
                } else toast(d.stopped ? `🤖 ${d.agent} stopped${d.changed ? ` — what it had written stays, ${UNDO_CHORD} undoes` : ' — no changes'}`
                  : d.changed ? `🤖 ${d.agent} edited the deck — ${UNDO_CHORD} undoes${status}`
                    : `🤖 ${d.agent} finished — no changes${status}`, d.stopped && d.changed ? 5200 : 3000);
                debugLog('agent', `${d.agent} done ok=${d.ok} changed=${d.changed}${status}`);
                // A recording the edit orphaned or staled — held longer and on
                // its own line, because it is the one thing here you might act
                // on and it is easy to miss behind the ordinary "edited" toast.
                // The voice folders that followed the slides it added, removed
                // or moved (#920), or could not, are said with it.
                const voiceLines = [d.voicesStuck, d.voicesFollowed && `🎙 ${d.voicesFollowed}`, d.recordingWarning]
                  .filter((l) => typeof l === 'string' && l);
                if (voiceLines.length) {
                  toast(voiceLines.join(' · '), TOAST.instructions);
                  for (const l of voiceLines) debugLog('agent', l);
                }
              }
              paintAsks?.();
            } catch { /* malformed event */ }
          });
          // A script enhancement, slide by slide (cli/enhance.mjs). Its last
          // event lands just before the reload its write causes, so the summary
          // is kept for the page that loads next as well as said here.
          es.addEventListener('enhance', (ev) => {
            try { ctx.enhanceEvent(JSON.parse(ev.data)); } catch { /* malformed event */ }
          });
          // The agent review (cli/agent-review.mjs): progress, then the findings, for Check deck…
          es.addEventListener('review', (ev) => {
            try { ctx.reviewEvent(JSON.parse(ev.data)); } catch { /* malformed event */ }
          });
          // The marketplace auto-check landed (MARKETPLACES_SCREEN): the deck offers what it found
          es.addEventListener('marketplaces', (ev) => {
            let d = {};
            try { d = JSON.parse(ev.data); } catch { /* malformed event */ }
            debugLog('marketplace', `auto-check: ${d.summary ?? 'answered'}`);
            for (const fn of marketplaceListeners) fn(d);
          });
          // Progress for a long export — the row that started it is still on
          // screen, so this rewrites that row rather than adding one per slide.
          es.addEventListener('export', (ev) => {
            try {
              const d = JSON.parse(ev.data);
              ctx.exportRevision++;
              ctx.showExport(d);
              debugLog('export', `${d.kind} ${d.state}${d.n ? ` ${d.n}/${d.of}` : ''}`);
            } catch { /* malformed event */ }
          });
          ctx.syncExport();
          debugLog('edit', `live reload connected${base ? ` (${base})` : ''}`
            + (editAgents.length ? ` · agents: ${editAgents.map((a) => a.name).join(', ')}` : ''));
          probeSettled();
          ctx.resumeHandover();
          sayAfterReload();
          // a quick fix waiting for review when this page loaded: back to it (#907)
          if (j.candidate?.id) ctx.fixReview.open(j.candidate.id);
          else ctx.commitDraftAfterReload();
          ctx.loadReview().then((r) => { for (const fn of ctx.reviewListeners) fn(r); });
          return;
        } catch { /* not served by the edit server */ }
      }
      probeSettled();   // asked everything, wired up nothing
    })();
  }
  const lock = createLock(ctx);
  const reloads = createReloadHandling(ctx);

  // ── edits in flight ──────────────────────────────────────────────────────
  // Undo queues behind a write that has not landed yet. Every gesture that edits
  // the deck answers asynchronously — a double-click save fetches the element's
  // source before it posts, a slide op waits on the server — and a Z pressed in
  // that window reached the server FIRST: "nothing to undo", and then the edit
  // landed anyway, un-undoable from where the author stood. Agent runs are not
  // tracked: they can take minutes, and Z must not wait on one.
  const inflight = new Set();
  // …and whoever shows the deck's state (Check deck…) hears that one landed,
  // so a list of problems is read again after the write that may have fixed one
  const writeListeners = new Set();
  function trackWrite(p) {
    inflight.add(p);
    const done = () => { inflight.delete(p); for (const fn of writeListeners) { try { fn(); } catch { /* a listener's own */ } } };
    p.then(done, done);
    return p;
  }
  /** Every write on its way has landed: what an undo waits for, so it cannot overtake one. */
  const writesSettled = () => (inflight.size ? Promise.allSettled([...inflight]) : Promise.resolve());
  // Bounded: a write queued behind a saturated socket pool would otherwise hold
  // Z hostage forever, and its own catch path (the "save failed" toast) would
  // never run — see boundedFetch.
  const writeFetch = (url, init) => {
    const p = boundedFetch(url, init);
    // every write's answer carries the undo stack's counts: kept, for the bar
    p.then((res) => res.clone().json().then(noteHistory, () => {}), () => {});
    return trackWrite(p);
  };
  // ── how much there is to undo and redo ───────────────────────────────────
  // The bar's Undo and Redo were never greyed out, so they offered to undo
  // when there was nothing to undo. The server says the counts with the ping,
  // every write and every undo; whoever shows them is told when they change.
  let histCounts = null;
  const histListeners = new Set();
  function noteHistory(j) {
    if (!j || !Number.isInteger(j.undo) || !Number.isInteger(j.redo)) return;
    if (histCounts && histCounts.undo === j.undo && histCounts.redo === j.redo) return;
    histCounts = { undo: j.undo, redo: j.redo };
    for (const fn of histListeners) { try { fn(histCounts); } catch { /* a listener's own */ } }
  }
  const fixes = createFixGlue(ctx);

  // undo/redo (Z / ⇧Z) — the dev server's edit history: layout picks, notes
  // saves, and agent runs all snapshot into ONE stack, wholly independent of
  // the git autocommits. The server writes the restored file; its watcher
  // then reloads every browser (the hash keeps the position).
  // an undo's words, kept across the reload it causes
  const SAID_KEY = 'decklight-undo-said:' + location.pathname;
  function sayAfterReload() {
    let kept = null;
    try { kept = JSON.parse(sessionStorage.getItem(SAID_KEY) || 'null'); sessionStorage.removeItem(SAID_KEY); } catch { /* nothing kept */ }
    if (kept?.said && Date.now() - kept.t < 10000) {
      // a removal says it with its Undo button, on the page the reload brought
      if (kept.undo) ctx.undoToast(kept.said); else toast(kept.said, TOAST.normal);
    }
  }
  async function deckHistory(dir) {
    if (!editAvailable) {
      toast(ctx.cannot(dir), TOAST.normal);
      return;
    }
    await writesSettled();
    try {
      const res = await fetchEditRoute(dir === 'undo' ? EDIT_ROUTES.postUndo : EDIT_ROUTES.postRedo, editBase);
      const j = await res.json().catch(() => ({}));
      noteHistory(j);
      if (!res.ok) { toast(j.error || `${dir} failed`); return; }
      // Said by what it took back, and on its slide: "Undid: notes on slide
      // 7", the deck going there. The file changed, so the page reloads; the
      // words are kept for the page that loads next, which says them again.
      const said = undoSaid(dir, j);
      if (Number.isInteger(j.slide) && j.slide >= 1 && j.slide <= instance.state.totalSlides && j.slide !== instance.state.slide) instance.goto(j.slide, 0);
      toast(said, TOAST.normal);
      try { sessionStorage.setItem(SAID_KEY, JSON.stringify({ said, t: Date.now() })); } catch { /* no storage: said here only */ }
      debugLog('edit', `${dir} → ${said} · ${j.undo} back, ${j.redo} forward`);
    } catch (e) {
      toast(e?.message || `${dir} failed — is the dev server still up?`, TOAST.normal);
    }
  }
  const agentPanel = createAgentPanel(ctx);
  const notes = createNotesEditor(ctx);
  const PAGE_ID = Math.random().toString(36).slice(2, 12);   // which page a notes save came from
  // the in-place writes made here, the way every page module makes one (edit-commit.js)
  const commit = createEditCommit({
    base: () => editBase, pageId: () => PAGE_ID, offline: () => ctx.offline,
    gitCommitting: () => ctx.commitNow?.committing === true,
    noteHistory: (j) => noteHistory(j), trackWrite: (p) => trackWrite(p), reloadWhenSafe: (why) => ctx.reloadWhenSafe(why),
  });
  const elementMenu = createElementMenu(ctx);
  const slideOps = createSlideOps(ctx);
  const contentEditor = createContentEditor(ctx);
  const historyOverlay = createHistoryOverlay(ctx);
  const wizard = createWizard(ctx);
  const handover = createHandover(ctx);
  const rewrite = createScriptRewrite(ctx);
  const agentReview = createAgentReview(ctx);
  // told when the marketplace auto-check a starting server ran lands
  const marketplaceListeners = new Set();
  const readyListeners = new Set();
  const publishing = createPublishing(ctx);

  return {
    deckHistory,
    /** The long job a Stop row would stop — `{ label }` — or null (the palette's Stop row). */
    running: () => { const j = ctx.running(); return j && { label: j.label }; },
    stopRunning: ctx.stopRunning,
    /** Settings… → Push tags: does Push send the annotated tags with the branch. */
    pushTags: ctx.pushTagsOn,
    setPushTags: ctx.setPushTags,
    notesQuiet: ctx.notesQuiet,
    notesQuietLabel: ctx.notesQuietLabel,
    cycleNotesQuiet: ctx.cycleNotesQuiet,
    /** Hold undo/redo until this write lands — the gestures in authoring.js post outside this module. */
    trackWrite,
    /** What there is to undo and redo, `{ undo, redo }`, or null before the server has said; and who wants to hear when it changes. */
    historyCounts: () => histCounts,
    noteHistory,
    onHistoryCounts: (fn) => { histListeners.add(fn); },
    /** Has the line to the edit server dropped? A failed save says so rather than a status code. */
    offline: () => ctx.offline,
    toggleEditor: ctx.toggleEditor,
    /** The notes card for another module: open it on a slide, ask if it is open, be told once it closes. */
    notesFor: { open: ctx.editNotesFor, isOpen: () => !!ctx.editEl, onClose: (fn) => { ctx.notesClosed.add(fn); } },
    toggleAgentAsk: ctx.toggleAgentAsk,
    /** Migrate the deck onto a design system's new version, watched in the agent panel. */
    migrateDesignSystem: ctx.migrateDesignSystem,
    /** E — arm/disarm the right-click element menu (#112). Refuses outside write mode. */
    /** Is editing on? The palette's own on/off label and the editing bar ask. */
    elementEditOn: () => ctx.elementEditOn,
    /** Be told when E turns editing on or off. */
    onElementEditChange: (fn) => { ctx.elementEditListeners.add(fn); },
    /** What a click addresses: `{ sec, slide, index, top, clicked }`, or null. */
    elementTargetOf: ctx.elementTargetOf,
    /** The element's HTML in the content editor (the inspector's HTML tab). */
    editContent: (t) => { if (t && t.index != null) ctx.openElementContentEditor(t); },
    /** The inspector's own door, so the content editor can go back to it. */
    setInspectorOpener(fn) { ctx.inspectorOpen = fn; },
    /** Check deck…, opened on a row: the clipped badge's way there. */
    setCheckOpener(fn) { ctx.checkOpen = fn; },
    /** The element menu, opened at a point by something other than a right-click: the bar's ⋯ handle and Slide ▾. */
    openElementMenuAt: (x, y, target, view = 'main', opts = {}) => { if (!ctx.elementEditOn) return; overlays.opening(); ctx.openElementMenu(x, y, target, view, opts); },
    /** Close the element menu: a row another module handed in (`opts.rows`) closes it before it acts. */
    closeMenu: () => ctx.closeElementMenu(),
    /** Remove the element a target names: ⌫ on a selection. */
    removeElement: (target) => ctx.commitRemove(target),
    /** Duplicate what a target selects: ⌘D on a selection, the menu's Duplicate. */
    duplicateElement: (target) => ctx.duplicateElement(target),
    /** The engine's door to the inspector: `fn(target, tab)` for the menu's Inspect, Colors… and Type…. */
    setInspect: (fn) => { ctx.inspectHook = fn; },
    /** A pick from the inspector's Colors or Type tab, written in place. */
    saveStyles: (body) => commit.track(ctx.saveStyles(body)),
    /** Take a shape's concept off (the Colors tab's notice): in place through the concept tools, else with a reload. */
    detachConcept: (t) => (ctx.conceptTools && t.el ? ctx.conceptTools.attach([t.el], null) : ctx.postConcept({ ...t, concept: null }, null)),
    /** Where a shape's concept lives in the file (`conceptTarget`), and the in-place batch write (`writeConcepts`). */
    conceptTarget: ctx.conceptTarget,
    writeConcepts: ctx.writeConcepts,
    /** The engine's concept tools (concept-tools.js): the menu's Concept ▸ writes through them. */
    setConceptTools: (t) => { ctx.conceptTools = t; },
    /** The engine's style clipboard (style-clip.js): the menu's Copy style and Paste style rows. */
    setStyleClip: (c) => { ctx.styleClip = c; },
    /** Moving things within a slide (element-move.js): the menu's Move rows; and the bar's keys and drag ask for it here. */
    setElementMove: (m) => { ctx.elementMove = m; },
    setBuildEdit: (b) => { ctx.buildEdit = b; },
    /** A node's build settings and the slide's order, changed in place (build-edit.js); null before the engine hands it in. */
    buildEdit: () => ctx.buildEdit,
    /** Several selected (several.js): its actions, and everything selected now (the primary first). */
    setSeveral: (actions, all) => { ctx.several = actions; ctx.selectionOf = all; },
    several: () => ctx.several,
    /** Open in your editor (open-in-editor.js): the element menu's and the slide menu's rows. */
    setOpenInEditor: (o) => { ctx.openInEditor = o; },
    elementMove: () => ctx.elementMove,
    /** The rows a right-click on a table's cell adds to the element menu: `fn(target, close)` → rows. */
    setTableRows: (fn) => { ctx.tableRows = fn; },
    setTurnInto: (t) => { ctx.turnInto = t; },
    setConversationMenu: (m) => { ctx.conversationMenu = m; },
    setClipboard: (c) => { ctx.clipboardOps = c; },
    /** The engine's picture tools (pictures.js): the element menu's picture rows and Slide ▸'s background rows. */
    setPictures: (p) => { ctx.pictures = p; },
    setSlideRows: (fn) => { ctx.slideRowsOf = fn; },
    /** The engine's diagram shapes (shapes.js): a shape's Duplicate, Shape ▸ and a wire's Wire ▸. */
    setShapes: (x) => { ctx.shapes = x; },
    setCanvas: (x) => { ctx.canvas = x; },
    /** The diagram's shapes (shapes.js), for the bar's keys: Move up / down on a shape is front and back. */
    shapes: () => ctx.shapes,
    /** Add and Duplicate in place (add-content.js): the menu's Duplicate and ⌘D on anything but a diagram's shape. */
    setAddContent: (a) => { ctx.addContent = a; },
    /** The door to the concept list (Concept colors…), opened on a concept: the submenu's Edit concepts…. */
    setEditConcepts: (fn) => { ctx.editConcepts = fn; },
    /** New / duplicate / delete / up / down on a slide (the current one by default), and `move` to a position — the palette's rows, the menu, the overview. */
    slideOp: ctx.slideOp,
    /** New slide's kinds, opened from any door: `{ x, y, slide, above, run }` (chooseNewSlide). */
    chooseNewSlide: ctx.chooseNewSlide,
    /** `fn({ slide, kind, placed, typeTitle })` after a new slide of a kind is written, in place (`placed`) or with a reload coming; `typeTitle` false from the overview. */
    onSlideAdded: (fn) => { ctx.slideAddedListeners.add(fn); },
    /** A reload that waits for whatever is typed (drafts.js): a write the page could not show in place. */
    reloadWhenSafe: (why) => ctx.reloadWhenSafe(why),
    /** Open an engine's wizard (ENGINES#WIZARD). Refuses outside write mode. */
    wizard: ctx.openWizard,
    /** What the server's ping said a wizard can configure — the palette's Configure rows. */
    wizards: () => editWizards.slice(),
    /** R, and what the headless overlay harness drives (it has no git server). */
    // ONE feature. Restoring is something you do FROM the history, not a
    // separate thing with its own overlay, its own list and its own name for a
    // commit — which is what it was, and the two had already started to differ.
    // `restore` stays as a name so anything holding a reference keeps
    // working; it opens the history, because that is where restoring lives now.
    // ONE KEY, and it answers the question that is live where you pressed it.
    // Authoring, that is "what have I changed, and what is unpushed". Presenting
    // — where there is no edit server and no /deck/edit/history/at to preview a commit with —
    // it is "has the author pushed anything since I cloned this".
    history: {
      open: () => noTrust ? upstream?.open() : ctx.openHistory(),
      close: () => { ctx.closeRestore(); upstream?.close(); },
      list: () => ctx.restoreRows.slice(),
    },
    restore: { open: ctx.openHistory, close: ctx.closeRestore, list: () => ctx.restoreRows.filter((row) => !row.step) },
    /** Can this page change the deck? False with no server and in no-trust mode. */
    available: () => editAvailable,
    /** Did a server answer at all, and in which mode? */
    served: () => served,
    noTrust: () => noTrust,
    /** Why this page cannot write right now — locked, without trust, or no server — for a toast. */
    cannot: ctx.cannot,
    /** The lock (PRESENTING): its state, flipping it, and being told. */
    locked: () => locked,
    toggleLock: ctx.toggleLock,
    onLockChange: (fn) => { ctx.lockListeners.add(fn); },
    /** Resolves once the probe has an answer either way — see `settled`. */
    settled: () => { if (printMode || params.has('embedded')) probeSettled(); return settled; },
    /** This page's id, so a write it made and the server echoes is told from another page's. */
    pageId: () => PAGE_ID,
    /** Has the probe answered yet, either way? A door pressed before it has waits rather than refuses. */
    probed: () => probed,
    /** Its origin ('' when the deck is served BY the edit server); null without trust. */
    base: () => (noTrust ? null : editBase),
    /** K: the commit window — what changed, what to call it, one button. */
    commit: { open: ctx.openCommit, close: ctx.closeCommit, state: () => ctx.commitNow },
    /** The palette's hand-over rows: 'pptx' | 'pdf' | 'pdf-notes' | 'pdf-handout'. */
    exportDeck: ctx.exportDeck,
    bundleEstimate: ctx.bundleEstimate,
    enhanceScript: ctx.enhanceScript,
    openWriting: ctx.openWriting,
    moduleOf: ctx.moduleOf,
    /** The agent review: run it, its findings that still hold, a fix for one, and a word when they change. */
    reviewDeck: ctx.reviewDeck,
    reviewFindings: () => ctx.review.findings,
    fixFinding: ctx.fixFinding,
    onReview: (fn) => { ctx.reviewListeners.add(fn); },
    /** Be told when the marketplace auto-check's answer lands (MARKETPLACES_SCREEN). */
    onMarketplaces: (fn) => { marketplaceListeners.add(fn); },
    /** Be told when the edit server has answered and write mode is up. */
    onReady: (fn) => { readyListeners.add(fn); if (editAvailable) fn(); },
    /** Check deck…'s fixes: the server's own (`fixProblem`), and an ask to the A agent (`askAgent`); which agents there are; a word when a write lands. */
    fixProblem: ctx.fixProblem,
    askAgent: ctx.askAgent,
    explainAgent: ctx.explainAgent,
    /** The review a quick fix opens (#907): its state for a probe, and Settings → Review quick fixes. */
    fixReview: ctx.fixReview,
    reviewFixes: fixReviewOn,
    reviewAsks: askReviewOn,
    toggleAskReview: ctx.toggleAskReview,
    toggleFixReview: ctx.toggleFixReview,
    agents: () => editAgents.slice(),
    onWrite: (fn) => { writeListeners.add(fn); },
    /** The Publish row: the first call asks and arms, the second publishes. */
    publishDeck: ctx.publishDeck,
  };
}
