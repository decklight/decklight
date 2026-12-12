// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Hand-over: the exports (PPTX, PDF, video, bundle), stopping a long job, and
// the unmarked marketplace theme that is asked about before one leaves.
//
// Three sections of editmode.js until it was cut along its banners.

import { deckFetch } from './session.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { rangeLabel } from './ranges.js';
import { TOAST } from './durations.js';

/**
 * The export jobs and their progress, Stop, and the theme mark asked for at hand-over.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createHandover(ctx) {
  const { PAGE_ID, actionToast, debugLog, openTrackVoice, progress, renderTheme, toast } = ctx;
  function offerVideoRepair(report, retry, voice) {
    const slides = (list) => list.length > 5 ? `${list.length} slides`
      : `slide${list.length === 1 ? '' : 's'} ${list.join(', ')}`;
    const { missing, stale, lipsync, engine, audioSlides, canFix, metered, repairError, voiceUnknown } = report;
    const summary = [
      missing.length && `Missing audio on ${slides(missing)}.`,
      stale.length && `Older notes were used on ${slides(stale)}.`,
      lipsync.length && `${lipsync.length} lip-sync file${lipsync.length === 1 ? ' is' : 's are'} missing or out of date on ${slides([...new Set(lipsync.map((item) => item.slide))])}.`,
      voiceUnknown && 'The track’s voice was not recorded. Set it before regenerating.',
      audioSlides && !voiceUnknown && (engine
        ? `Fixing will voice ${audioSlides} slide${audioSlides === 1 ? '' : 's'} with ${engine}${metered ? ' and may incur charges' : ''}.`
        : 'Re-record these slides to update the audio.'),
      (lipsync.length || (audioSlides && engine && !voiceUnknown)) && 'Lip-sync takes a few seconds per audio file when needed.',
      repairError && `Repair stopped. ${repairError}`,
    ].filter(Boolean).join(' ');
    if (!actionToast) return toast(summary, TOAST.sentence);
    actionToast(summary, [
      ...(canFix ? [['Fix and export', () => { retry('fix'); }]] : []),
      ...(voiceUnknown && voice?.dir && openTrackVoice
        ? [['Set the track’s voice…', () => openTrackVoice(voice.dir, () => retry(null))]] : []),
      ['Export anyway', () => { retry('anyway'); }],
      ['Cancel', () => {}],
    ]);
  }


  // ── the hand-over exports (PRESENTING) ───────────────────────────────────
  //
  // `decklight pptx` and `decklight pdf` need Node and a headless Chrome, so
  // the deck cannot write these files itself — it asks the edit server to
  // run the command, the same door `A` uses for an agent, and what a row
  // writes is exactly what the command line writes.
  //
  // They take seconds per slide, so the row narrates: it says what it is doing
  // before anything happens, keeps saying it as the server reports each slide
  // over the SSE channel the agent chip already rides, and names the file at
  // the end. A silent wait reads as a dead row — which is why the progress
  // toast is one row rewritten rather than a toast per slide.
  const EXPORTS = {
    pptx: 'PowerPoint',
    pdf: 'PDF',
    'pdf-notes': 'PDF with notes',
    'pdf-handout': 'PDF handout',
    video: 'video',
    bundle: 'one file',
  };
  let exportRun = null;
  let exportRevision = 0;
  let exportNumber = 0;
  const exportKey = 'decklight-export:' + location.pathname;

  function rememberExport(id) {
    try {
      if (id) sessionStorage.setItem(exportKey, id);
      else sessionStorage.removeItem(exportKey);
    } catch { /* storage unavailable */ }
  }

  function showExport(job, attach = false) {
    if (job.state === 'pending') return;
    const done = job.state === 'done';
    if (!done) exportBusy = job;
    else if (!exportBusy?.id || exportBusy.id === job.id) exportBusy = null;
    if (!exportRun && attach) {
      const what = job.what ?? EXPORTS[job.kind];
      if (!what) return;
      const doing = `exporting to ${what}`;
      exportRun = { id: job.id, what, doing, kind: job.kind, recovering: true,
        run: progress(doing, job.kind === 'video' ? stopRunning : null) };
      rememberExport(job.id);
    }
    const current = exportRun;
    if (!current || (job.id && current.id !== job.id)) return;
    if (done) {
      if (job.result) finishExport(current, job.result);
      return;
    }
    const step = { voice: 'voicing', lipsync: 'updating lip-sync', render: 'rendering slide' }[job.phase] ?? 'slide';
    const where = job.state === 'slide' ? ` — ${step} ${job.n} of ${job.of}…` : '…';
    current.run.update(current.doing + where
      + (job.displayAwake ? ' · keeping this computer awake and the screen on until the export is done'
        : job.awake ? ' · keeping this computer awake until the export is done' : '')
      + (job.kind === 'bundle' ? '' : ` (${STOP_HOW})`));
  }

  async function syncExport() {
    const current = exportRun;
    let id = current?.id;
    try {
      id ||= sessionStorage.getItem(exportKey);
    } catch { /* storage unavailable */ }
    const revision = exportRevision;
    try {
      const response = await deckFetch(ctx.editBase + EDIT_ROUTES.getExportStatus.path + (id ? `?id=${encodeURIComponent(id)}` : ''),
        { cache: 'no-store' });
      if (!response.ok) return;
      const { job } = await response.json();
      if (current !== exportRun) return;
      if (revision !== exportRevision) {
        if (!current || current.recovering) syncExport();
        return;
      }
      if (job) {
        if (job.state === 'pending' && (current?.recovering || !current && id)) setTimeout(syncExport, 1000);
        showExport(job, !current && (job.state !== 'done' || !!id));
      } else if (current?.recovering) {
        current.run.done('export status is unavailable', 5200);
        exportRun = null;
        rememberExport(null);
        exportBusy = null;
      } else if (!current) {
        exportBusy = null;
        if (id) rememberExport(null);
      }
    } catch { /* the event stream will query again when it reconnects */ }
  }

  // ── stopping a long job (PRESENTING) ─────────────────────────────────────
  // A video is minutes, an agent run up to ten, and one started on the wrong
  // slides used to be a choice between waiting it out and killing the edit
  // server. The palette offers a Stop row while one runs — this page's, or
  // one another page (or this one, before a reload) started, which is what
  // the `…Busy` flags mirror from /deck/ping and the event stream.
  const STOP_HOW = '/ → Stop to stop it';
  let exportBusy = null;   // { kind, what } while the server exports
  let enhanceBusy = false; // …rewrites the script
  let reviewBusy = false;  // …reviews the deck
  /** The job a Stop row would stop, as `{ label, path, run }` (`run`: this page's progress row for it), or null when nothing runs. */
  function running() {
    // not `editAvailable`: that is false while the deck is locked, and a stop
    // writes nothing, so the server answers it locked or not
    if (!ctx.served || ctx.noTrust) return null;
    const ex = exportRun ?? exportBusy;
    if (ex && ex.kind !== 'bundle') {
      return { label: `Stop the ${ex.what} export`, path: EDIT_ROUTES.postExportStop.path, run: exportRun?.run };
    }
    if (ctx.agentBusy) return { label: `Stop ${ctx.agentBusy.agent}'s edit`, path: EDIT_ROUTES.postAgentStop.path };
    if (ctx.enhanceRun || enhanceBusy) return { label: 'Stop rewriting the script', path: EDIT_ROUTES.postAgentStop.path, run: ctx.enhanceRun?.run };
    if (ctx.reviewRun || reviewBusy) return { label: 'Stop the agent review', path: EDIT_ROUTES.postAgentStop.path, run: ctx.reviewRun?.run };
    return null;
  }
  async function stopRunning() {
    const job = running();
    if (!job) { toast('nothing is running'); return; }
    try {
      const r = await deckFetch(ctx.editBase + job.path, { method: 'POST' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || `the server said ${r.status}`);
      // The job's own row (or the agent's toast) says when it has stopped,
      // which can be before this answer lands; until then the row says the
      // stop was heard, since a render takes a moment to clear up.
      job.run?.update('stopping…');
      debugLog('stop', job.label);
    } catch (e) {
      toast(`could not stop it — ${e.message}`, TOAST.long);
    }
  }
  // what `audio` a bundle carries its narration as, when it is not as recorded
  const AUDIO_HOW = { aac: 'AAC', opus: 'Opus' };
  /**
   * How big the bundle would be (GET /deck/edit/export/estimate): the file without
   * its audio, and what each way of carrying the audio adds — of one chapter,
   * when `module` (its number) is given. Null when the server cannot say; the
   * reason is toasted, since bundling would hit it too.
   */
  async function bundleEstimate({ module = null } = {}) {
    try {
      // in the theme on screen, which is what the export will bundle in
      const { theme } = renderTheme() ?? {};
      const r = await deckFetch(ctx.editBase + `${EDIT_ROUTES.getExportEstimate.path}?kind=bundle` + (theme ? `&theme=${encodeURIComponent(theme)}` : '')
        + (module != null ? `&module=${module}` : ''));
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) throw new Error(j.error || `the server said ${r.status}`);
      return j;
    } catch (e) {
      toast(`could not bundle — ${e.message}`, TOAST.read);
      return null;
    }
  }
  // The voice picked on the export card, as the route spells it. No choice at
  // all sends none, which leaves the command's own default: a voiceover/ beside
  // the deck if there is one.
  const videoVoice = (voice) => (voice?.kind === 'recorded' ? { narration: voice.dir }
    : voice?.kind === 'live' ? { synthesize: { engine: voice.engine, model: voice.model, voice: voice.voice, style: voice.style, dir: voice.dir } }
      : voice?.kind === 'silent' ? { silent: true } : {});
  // ── an unmarked marketplace theme on screen at hand-over ─────────────────
  //
  // A file handed over in a theme the deck does not mark would be a file the
  // deck itself cannot reproduce (SPEC THEME_DISTRIBUTION), so the server
  // refuses with `{ unmarked }` and the row ARMS, the way publishing does:
  // choosing it again marks the theme and carries on. Nothing is written to
  // the deck without that second press. Marking rewrites the deck, and the
  // watcher reloads the page — so what was asked for is handed across the
  // reload in sessionStorage and resumed once the page is back.
  const RESUME_KEY = 'decklight-resume-handover:' + location.pathname;
  let markArmed = null; // { ref, theme, at }
  function armMark(ref, theme, run, { bundles = false } = {}) {
    markArmed = { ref, theme, at: Date.now() };
    // A bundle (or a publish, which bundles) leaves an unmarked theme out, so
    // that is what it says; a render needs the mark for the deck to have it.
    run.done(bundles
      ? `${ref} is not marked, so it would not be part of the bundle — choose this again to mark it and bundle`
      : `${ref} is not marked for this deck — choose this again to mark it and carry on`, 9000);
    debugLog('export', `${ref} unmarked — armed`);
  }
  /** True when this press is the confirmation: the mark is sent and the hand-over resumes after the reload. */
  function markConfirmed(theme, resume) {
    const armed = markArmed;
    if (!armed || armed.theme !== theme || Date.now() - armed.at > ctx.PUBLISH_ARM_MS) {
      markArmed = null;
      return false;
    }
    markArmed = null;
    (async () => {
      try { sessionStorage.setItem(RESUME_KEY, JSON.stringify({ ...resume, at: Date.now() })); } catch { /* no storage: marks, does not resume */ }
      try {
        const r = await deckFetch(ctx.editBase + EDIT_ROUTES.postThemeMark.path, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ref: armed.ref, marked: true }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok || !j.ok) throw new Error(j.error || `the server said ${r.status}`);
        toast(`${armed.ref} marked — carrying on once the deck reloads`, TOAST.long);
      } catch (e) {
        try { sessionStorage.removeItem(RESUME_KEY); } catch { /* nothing to clear */ }
        toast(`could not mark ${armed.ref} — ${e.message}`, TOAST.read);
      }
    })();
    return true;
  }
  /** After the reload a mark caused: pick the hand-over up where it stopped. */
  function resumeHandover() {
    let job = null;
    try {
      job = JSON.parse(sessionStorage.getItem(RESUME_KEY) || 'null');
      sessionStorage.removeItem(RESUME_KEY);
    } catch { return; }
    if (!job || Date.now() - job.at > 60000) return;
    if (job.publish) ctx.publishNow();
    else if (job.kind) exportDeck(job.kind, job.opts ?? {});
  }

  // What a bundle's card repeats of the notes `decklight bundle` prints after
  // the file: which chapter went in, and where the narration audio is.
  const BUNDLE_SAYS = /^(module \d+ of \d+:|narration audio:)/;
  async function exportDeck(kind, { slides = null, voice = null, format = null, quality = null, subtitles = null, render = null, face = null, character = null, audio = false, module = null, repair = null } = {}) {
    const what = EXPORTS[kind];
    if (!what) return;
    // The server refuses a second export too (one browser, one output path);
    // this is the same answer without the round trip.
    if (exportRun) { toast('already exporting — one at a time'); return; }
    // A video is of SOMETHING — a range, a voice — and takes minutes, so the row
    // says which slides it is rendering rather than just that it is busy.
    // In the theme on screen (#547). The render is a fresh browser that cannot
    // see this one's pick, so it is TOLD: without this it opened on the deck's
    // default — or on its first inline theme block. A theme with a name the
    // deck knows goes by name; one that lives only in this browser (a saved
    // custom theme, an unsaved roll) goes as its tokens.
    const { theme, gen } = renderTheme() ?? {};
    const opts = { slides, voice, format, quality, subtitles, render, face, character, audio, module, repair };
    if (markConfirmed(theme, { kind, opts })) return;
    const doing = kind === 'video'
      ? `${repair === 'fix' ? 'preparing' : 'exporting'} a video of ${rangeLabel(slides)}`
      : `exporting ${kind === 'bundle' && module != null ? `module ${module} ` : ''}to ${what}`
        + `${audio ? `, with the narration audio${AUDIO_HOW[audio] ? ` as ${AUDIO_HOW[audio]}` : ''}` : ''}`;
    // a bundle is seconds; anything else can be stopped, and says how
    const run = progress(`${doing} — this takes a moment…${kind === 'bundle' ? '' : ` (${STOP_HOW})`}`,
      kind === 'video' ? stopRunning : null);
    const id = `${PAGE_ID}-${++exportNumber}`;
    const current = { id, run, what, doing, kind, theme, opts, voice };
    exportRun = current;
    rememberExport(id);
    let j, status;
    try {
      const r = await deckFetch(ctx.editBase + `${EDIT_ROUTES.postExport.path}?id=` + id, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          kind,
          ...(theme ? { theme } : gen ? { gen } : {}),
          ...(kind === 'video' ? { slides, format, quality, subtitles, render, ...(face ? { face } : {}), ...(character ? { character } : {}), ...videoVoice(voice) } : {}),
          ...(repair === 'fix' ? { fix: true } : repair === 'anyway' ? { allowStale: true } : {}),
          ...(kind === 'bundle' && audio ? { audio } : {}),
          ...(kind === 'bundle' && module != null ? { module } : {}),
        }),
      });
      status = r.status;
      j = await r.json();
    } catch {
      if (exportRun !== current) return;
      current.recovering = true;
      run.update(`${doing} — checking export status…`);
      syncExport();
      return;
    }
    finishExport(current, j, status);
  }

  function finishExport(current, j, status) {
    if (exportRun !== current) return;
    const { run, what, kind, theme, opts, voice } = current;
    exportRun = null;
    rememberExport(null);
    try {
      if (j.unmarked) {
        armMark(j.unmarked, theme, run, { bundles: kind === 'bundle' });
        return;
      }
      if (j.preflight && opts) {
        run.close();
        offerVideoRepair(j.preflight, (choice) => exportDeck(kind, { ...opts, repair: choice }), voice);
        return;
      }
      if (j.stopped) {
        run.done(`stopped — no ${what} written${j.voiced ? ` · the slides already voiced are kept in ${j.voiced}/` : ''}`, j.voiced ? 6000 : undefined);
        debugLog('export', `${kind} stopped`);
        return;
      }
      if (!j.ok) throw new Error(j.error || `the server said ${status}`);
      const says = (j.notes ?? []).filter((n) => BUNDLE_SAYS.test(n));
      if (j.droppedFrames) says.push(`${j.droppedFrames} dropped or late frames`);
      run.done(`wrote ${j.file}${j.seconds ? ` (${j.seconds}s)` : ''}${j.subtitles ? ` · subtitles in ${j.subtitles}` : ''}`
        + `${j.voiced ? ` — its voice is in ${j.voiced}/` : ''}${says.map((n) => ` · ${n}`).join('')}`, says.length ? 9000 : undefined);
      debugLog('export', `${kind} → ${j.file}`);
    } catch (e) {
      run.done(`could not export to ${what} — ${e.message}`, 5200);
      debugLog('export', `${kind} failed: ${e.message}`);
    }
  }
  return {
    get exportRevision() { return exportRevision; }, set exportRevision(v) { exportRevision = v; },
    showExport,
    syncExport,
    STOP_HOW,
    get exportBusy() { return exportBusy; }, set exportBusy(v) { exportBusy = v; },
    get enhanceBusy() { return enhanceBusy; }, set enhanceBusy(v) { enhanceBusy = v; },
    get reviewBusy() { return reviewBusy; }, set reviewBusy(v) { reviewBusy = v; },
    running,
    stopRunning,
    bundleEstimate,
    get markArmed() { return markArmed; },
    armMark,
    markConfirmed,
    resumeHandover,
    exportDeck,
  };
}
