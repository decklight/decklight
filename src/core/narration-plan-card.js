// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The plan card, SPEC PRESENTING: the your-voice recorder's first card says
// what to record, how, where, and whether the microphone hears you. Part of
// the narration (createNarration, narration.js), which hands it the context
// below.

import { clickCause, clickCounts, clickCountsShort } from '../../shared/click-match.mjs';
import { escapeHtml } from '../../shared/escape.mjs';
import { slideBody, slideTitle } from './finder.js';
import { recordPlan, slideClickMatch } from './narration.js';
import { readJson, writeJson } from './prefs.js';
import { rangeLabel } from './ranges.js';

/**
 * @typedef {object} PlanCardContext
 * @property {*} buildSteps
 * @property {*} chapters
 * @property {*} closeMicRecorder
 * @property {*} COUNT_INS
 * @property {*} countInAsked (read and written: a live getter/setter)
 * @property {*} editBase
 * @property {*} editNotes
 * @property {*} editReady
 * @property {*} instance
 * @property {*} MIC_PREFS
 * @property {*} MIC_RATES
 * @property {*} micEl (read live: a getter)
 * @property {*} micEndFor
 * @property {*} micFrom (read and written: a live getter/setter)
 * @property {*} micList (read and written: a live getter/setter)
 * @property {*} micPlans (read and written: a live getter/setter)
 * @property {*} micPrefs
 * @property {*} micRedo (read and written: a live getter/setter)
 * @property {*} micTarget (read live: a getter)
 * @property {*} micTo (read and written: a live getter/setter)
 * @property {*} micView (read live: a getter)
 * @property {*} noServerReason
 * @property {*} notesDisplaySegs
 * @property {*} notesSegs
 * @property {*} notesText
 * @property {*} openMicRecorder
 * @property {*} printMode
 * @property {*} rangePicker
 * @property {*} recBeats
 * @property {*} recRange (read and written: a live getter/setter)
 * @property {*} renderMicCard
 * @property {*} slidesWithNotes
 * @property {*} takesAsked (read and written: a live getter/setter)
 * @property {*} takesThisVisit (read and written: a live getter/setter)
 */

/** @param {PlanCardContext} nx */
export function createPlanCard(nx) {
  const {
    COUNT_INS, MIC_PREFS, MIC_RATES, buildSteps, chapters, closeMicRecorder, editBase, editNotes,
    editReady, instance, micEndFor, micPrefs, noServerReason, notesDisplaySegs, notesSegs,
    notesText, openMicRecorder, printMode, rangePicker, recBeats, renderMicCard, slidesWithNotes,
  } = nx;
  // What to record, how, where, and whether the microphone hears you, in
  // that order — the questions a person asks before reading a deck aloud,
  // answered on one card. The scope (the whole deck, only what is missing or
  // out of step, this slide, a range) and the slide list are what the old
  // intro card lacked: it could count the beats but not say which slides were
  // already on disk, and it learned about a slide with builds and no [click]
  // one slide at a time, mid-take. The take, count-in and microphone choices
  // are the old card's, behind one summary line, each with its reason.
  let micHowOpen = false;     // the HOW section, expanded
  let micOnly = null;         // "only missing or changed": a Set of slides, or null
  let micTracks = [];         // the folders beside the deck, from the edit server
  let micProbed = false;      // …once the server answered (or there is none)
  let micDecide = new Map();  // an out-of-step slide's choice on this card: 'skip' or 'anyway' (#929)

  /** The slides in scope: slidesWithNotes(), narrowed by the "only…" scope. */
  function micScoped() {
    const list = slidesWithNotes();
    return micOnly ? list.filter((sl) => micOnly.has(sl)) : list;
  }
  /** The slides this recorder walks: the scope, less the out-of-step slides skipped on the card. */
  const micSlides = () => micScoped().filter((sl) => micDecide.get(sl) !== 'skip');
  /** This slide's [click] markers against its build clicks, by the live count: a mismatch, or null. */
  const micMismatch = (sl) => slideClickMatch(instance._sections?.[sl - 1], instance._records?.[sl - 1]);
  /**
   * The out-of-step slides this take would record, decided or not: from the
   * start slide on, or the start slide alone when the take ends there. Each
   * is listed on the card with the two numbers and its three ways on (#929).
   */
  function micOffStep() {
    const startSl = nx.micList[nx.micFrom.s] ?? 0;
    const endsThere = micEndFor(nx.micFrom) != null;
    return micScoped().filter((sl) => (endsThere ? sl === startSl : sl >= startSl))
      .map((sl) => ({ sl, m: micMismatch(sl) })).filter((x) => x.m);
  }
  /** …and those with no choice made yet: while there is one, nothing starts. */
  const micUndecided = () => micOffStep().filter((x) => !micDecide.has(x.sl));
  /**
   * The Out of step block: each slide whose [click] markers do not match its
   * build clicks, with the likely cause, and Fix the notes (the notes card on
   * that slide, write mode only), Skip it (the rest is recorded) or Record
   * anyway (a choice the slide's row keeps saying).
   */
  function offStepBlock() {
    const off = micOffStep();
    if (!off.length) return '';
    const fix = editNotes();
    const btn = (k, sl, label) => `<button type="button" tabindex="-1" data-off-${k}="${sl}">${label}</button>`;
    const rows = off.map(({ sl, m }) => {
      const chose = micDecide.get(sl);
      const cause = clickCause(m);
      const acts = chose
        ? `<span class="rec-off-chose">${chose === 'skip' ? 'skipped' : 'recording anyway'}</span>${btn('undo', sl, 'change')}`
        : `${fix ? btn('fix', sl, 'Fix the notes') : ''}${btn('skip', sl, 'Skip it')}${btn('anyway', sl, 'Record anyway')}`;
      return `<div class="rec-off${chose ? ' decided' : ''}" data-off="${sl}"><span class="rec-off-t">slide ${sl}: ${escapeHtml(clickCounts(m))}`
        + `${cause ? `<span class="rec-off-why"> · likely ${escapeHtml(cause)}</span>` : ''}</span><span class="rec-off-acts">${acts}</span></div>`;
    }).join('');
    const left = off.filter((x) => !micDecide.has(x.sl)).length;
    const why = left
      ? `Recorded as written, ${left === 1 ? 'this slide plays' : 'these slides play'} out of step with ${left === 1 ? 'its' : 'their'} builds, and the video shows ${left === 1 ? 'it' : 'each'} as one fully built still.`
      : '';
    const noFix = fix ? '' : ' Fixing the notes needs write mode: open the deck with <code>decklight &lt;deck&gt;</code>.';
    return `<div class="rec-sect">Out of step</div>
      <div class="rec-offstep" role="group" aria-label="slides whose [click] markers do not match their builds">${rows}</div>
      ${why || noFix ? `<div class="rec-line rec-off-hint">${why}${left ? noFix : ''}</div>` : ''}`;
  }
  function wireOffStep(card) {
    card.querySelectorAll('.rec-offstep button').forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        const { offFix, offSkip, offAnyway, offUndo } = b.dataset;
        if (offFix) { micFixNotes(Number(offFix)); return; }
        if (offSkip) micDecide.set(Number(offSkip), 'skip');
        else if (offAnyway) micDecide.set(Number(offAnyway), 'anyway');
        else if (offUndo) micDecide.delete(Number(offUndo));
        repaintIntro();
      });
    });
  }
  // Fix the notes is a round trip: the recorder closes, the notes card opens
  // on the slide, and the recorder comes back on the same scope and choices
  // when the card closes. A save reloads the deck, so the way back is kept
  // for the tab (and read again below, once the page has loaded).
  const MIC_RESUME_KEY = 'decklight-record-resume:' + location.pathname;
  function micFixNotes(sl) {
    const notes = editNotes();
    if (!notes) return;
    const back = {
      range: nx.recRange, only: micOnly ? [...micOnly] : null, decide: [...micDecide],
      dir: nx.micTarget?.why === 'asked' ? nx.micTarget.dir : null, label: nx.micTarget?.label ?? null, t: Date.now(),
    };
    try { sessionStorage.setItem(MIC_RESUME_KEY, JSON.stringify(back)); } catch { /* no storage: back without a reload only */ }
    closeMicRecorder();
    notes.open(sl);
    notes.onClose(() => micResume(back));
  }
  function micResume(fallback = null) {
    let back = fallback;
    try {
      back = JSON.parse(sessionStorage.getItem(MIC_RESUME_KEY) ?? 'null') ?? fallback;
      sessionStorage.removeItem(MIC_RESUME_KEY);
    } catch { /* no storage */ }
    // half an hour is a fix; anything older is a different sitting
    if (!back || Date.now() - back.t > 30 * 60000 || nx.micEl) return;
    nx.recRange = back.range ?? null;
    openMicRecorder({ dir: back.dir, label: back.label, only: back.only, decide: back.decide });
  }
  // deferred: editmode is built after this module, so it cannot be asked yet
  if (!printMode) {
    setTimeout(() => editReady().then(() => setTimeout(() => {
      let pending = false;
      try { pending = !!sessionStorage.getItem(MIC_RESUME_KEY); } catch { /* no storage */ }
      if (!pending) return;
      const notes = editNotes();
      if (!notes) { try { sessionStorage.removeItem(MIC_RESUME_KEY); } catch { /* no storage */ } return; }
      // the notes card the save reloaded is open again: the recorder waits for it
      if (notes.isOpen()) notes.onClose(() => micResume());
      else micResume();
    }, 0)));
  }
  /** The track already in the folder the take goes into, if any. */
  const micTrack = () => nx.micTarget?.clash ?? null;
  /** Every slide with notes, whatever the range says. */
  function micSpeaking() {
    const out = [];
    for (let sl = 1; sl <= instance.state.totalSlides; sl++) if (notesText(sl)) out.push(sl);
    return out;
  }
  /**
   * What that track is missing or has out of step: a slide with notes and no
   * whole-slide file there, or one whose notes or [click] split moved since it
   * was recorded (the server's drift, #850). Null with no track to compare.
   */
  function micStaleSet() {
    const t = micTrack();
    if (!t) return null;
    const have = new Set(t.slides ?? []);
    const moved = new Set((t.drift ?? []).map((d) => d.slide));
    return new Set(micSpeaking().filter((sl) => !have.has(sl) || moved.has(sl)));
  }
  /** The scope the card is in, read off the range and the set. */
  // the beats a take reads: in your part of a dialogue, the recorder's plan
  // marks the other voices' (`partner`), which are heard and not read
  const planOf = (sl) => (nx.planOf ? nx.planOf(sl) : recordPlan(notesSegs(sl), buildSteps(sl), notesDisplaySegs(sl)));
  const own = (plan) => plan.filter((b) => !b.partner);
  function micScope() {
    if (micOnly) return 'stale';
    if (!nx.recRange) return 'all';
    return nx.recRange === String(instance.state.slide) ? 'this' : 'range';
  }
  /**
   * The list and the plans again, after the scope or the folder changed. The
   * start point follows its slide when the slide is still listed; otherwise
   * it is the first slide that speaks (at the beat `--beats` named).
   */
  function micRelist() {
    const was = nx.micList[nx.micFrom.s];
    nx.micList = micSlides();
    nx.micPlans = nx.micList.map((sl) => planOf(sl));
    const speaks = Math.max(0, nx.micPlans.findIndex((p) => p.length));
    const k = nx.micList.indexOf(was);
    if (k < 0) {
      nx.micFrom = { s: speaks, i: recBeats ? recBeats.from - 1 : 0 };
      nx.micTo = recBeats ? recBeats.to : null;
    } else {
      if (k !== nx.micFrom.s) nx.micTo = null;
      nx.micFrom = { s: k, i: Math.min(nx.micFrom.i, Math.max(0, (nx.micPlans[k]?.length ?? 1) - 1)) };
    }
    // a beat's redo on the done card: the card opens on that beat alone
    if (nx.micRedo) {
      const r = nx.micList.indexOf(nx.micRedo.sl);
      const of = nx.micPlans[r]?.length ?? 0;
      if (r >= 0 && nx.micRedo.i < of) {
        nx.micFrom = { s: r, i: nx.micRedo.i };
        nx.micTo = nx.micRedo.i + 1 >= of ? null : nx.micRedo.i + 1;
      }
      nx.micRedo = null;
    }
  }
  /** What the plan card is rendered from, whichever change asked for it. */
  function micIntroData(extra = {}) {
    const beats = nx.micPlans.reduce((n, p) => n + own(p).length, 0);
    return {
      slides: nx.micList.length, beats, range: nx.recRange, target: nx.micTarget,
      warn: nx.micStartWarning ?? (micProbed && editBase() == null ? noServerReason() : null),
      ...extra,
    };
  }
  /** The scope chips: whole deck · only missing or changed · this slide · slides… */
  function scopeChips() {
    const here = instance.state.slide;
    const kind = micScope();
    const stale = micStaleSet();
    const all = micSpeaking().length;
    const chips = [['all', 'Whole deck']];
    if (stale && stale.size && stale.size < all) chips.push(['stale', `Only missing or changed · ${stale.size}`]);
    if (notesText(here)) chips.push(['this', `This slide · ${here}`]);
    if (rangePicker) chips.push(['range', kind === 'range' ? rangeLabel(nx.recRange) : 'Slides…']);
    return `<div class="rec-chips" role="group" aria-label="what to record">${chips.map(([k, label]) =>
      `<button type="button" tabindex="-1" data-scope="${k}" aria-pressed="${k === kind}" class="rec-chip${k === kind ? ' on' : ''}">${escapeHtml(label)}</button>`).join('')}</div>`;
  }
  function wireScope(card) {
    card.querySelectorAll('[data-scope]').forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        const k = b.dataset.scope;
        if (k === 'range') {
          rangePicker?.open({
            title: 'record which slides?',
            total: instance.state.totalSlides, slide: instance.state.slide, chapters: chapters(),
            current: nx.recRange,
            onPick: (slides) => { nx.recRange = slides; micOnly = null; if (nx.micEl && nx.micView === 'intro') repaintIntro(); },
          });
          return;
        }
        nx.recRange = k === 'this' ? String(instance.state.slide) : null;
        micOnly = k === 'stale' ? micStaleSet() : null;
        repaintIntro();
      });
    });
  }
  /** The card again from the current state: after a scope, a row, a ← → or the server's answer. */
  function repaintIntro() {
    micRelist();
    renderMicCard('intro', micIntroData());
  }
  /**
   * Every slide, one row each: its title, its beats, and what the folder
   * holds for it — recorded, missing, the notes or the [click] split moved
   * since, or builds with no [click] to pace them, which used to be said one
   * slide at a time once the take was running. A slide without notes is
   * listed, dimmed, so the numbering matches the deck. Clicking a row starts
   * the take there.
   */
  function slideRows() {
    const t = micTrack();
    const have = new Set(t?.slides ?? []);
    const drift = new Map((t?.drift ?? []).map((d) => [d.slide, d]));
    const startSl = nx.micList[nx.micFrom.s];
    const listed = new Set(nx.micList);
    const endAt = micEndFor(nx.micFrom);
    const ofStart = nx.micPlans[nx.micFrom.s]?.length ?? 0;
    const pill = nx.micFrom.i > 0 || endAt != null
      ? `start here · beat${(endAt ?? ofStart) > nx.micFrom.i + 1 ? `s ${nx.micFrom.i + 1}–${endAt ?? ofStart}` : ` ${nx.micFrom.i + 1}`}`
      : 'start here';
    let rows = '';
    for (let sl = 1; sl <= instance.state.totalSlides; sl++) {
      const sec = instance._sections?.[sl - 1];
      const title = sec ? slideTitle(sec, sl - 1, slideBody(sec)) : `slide ${sl}`;
      const notes = !!notesText(sl);
      const plan = notes ? planOf(sl) : [];
      const mine = own(plan).length;
      const builds = buildSteps(sl);
      let status = 'not recorded', tone = '';
      const off = notes ? micMismatch(sl) : null;
      if (!notes) [status, tone] = ['no notes · skipped', 'dim'];
      else if (!plan.length) [status, tone] = ['none of your part · skipped', 'dim'];
      else if (off && micDecide.get(sl) === 'skip') [status, tone] = ['skipped · out of step', 'dim'];
      else if (off && micDecide.get(sl) === 'anyway') [status, tone] = [`recording anyway · ${clickCountsShort(off)}`, 'warn'];
      else if (off) [status, tone] = [`out of step · ${clickCountsShort(off)}`, 'warn'];
      else if (drift.has(sl)) [status, tone] = [drift.get(sl).why === 'clicks' ? '[click] moved since recorded' : 'notes changed since recorded', 'warn'];
      else if (plan.length === 1 && builds > 0) [status, tone] = [`${builds} build${builds === 1 ? '' : 's'}, no [click] in the notes`, 'warn'];
      else if (have.has(sl)) [status, tone] = ['recorded', 'ok'];
      const can = notes && plan.length > 0 && listed.has(sl);
      const isStart = sl === startSl;
      rows += `<button type="button" tabindex="-1" data-slide="${sl}" class="rec-slide${isStart ? ' on' : ''}${can ? '' : ' off'}"${can ? '' : ' disabled'}>`
        + `<span class="rec-slide-n">${sl}</span><span class="rec-slide-t">${escapeHtml(title)}</span>`
        + `<span class="rec-slide-b">${notes && plan.length ? `${mine} beat${mine === 1 ? '' : 's'}` : ''}</span>`
        + `<span class="rec-slide-s${tone ? ` ${tone}` : ''}"${off ? ` title="${escapeHtml(clickCounts(off))}"` : ''}>${escapeHtml(status)}</span>`
        + `${isStart ? `<span class="rec-pill">${pill}</span>` : ''}</button>`;
    }
    return `<div class="rec-slides" role="group" aria-label="slides">${rows}</div>`;
  }
  function wireSlides(card) {
    card.querySelectorAll('.rec-slide[data-slide]').forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        const k = nx.micList.indexOf(Number(b.dataset.slide));
        if (k < 0) return;
        nx.micFrom = { s: k, i: 0 };
        nx.micTo = null;
        renderMicCard('intro', micIntroData());
      });
    });
  }
  /** `2 slides · 4 beats · about 1 min of reading`, from the start point on. */
  function micEstimate() {
    const plans = nx.micPlans.slice(nx.micFrom.s);
    const read = plans.flatMap((p, s) => own(s === 0 ? p.slice(nx.micFrom.i) : p));
    const beats = read.length;
    const words = read.reduce((n, b) => n + b.text.split(/\s+/).filter(Boolean).length, 0);
    const mins = Math.max(1, Math.round(words / 140));
    const slides = plans.filter((p) => p.length).length;
    return `${slides} slide${slides === 1 ? '' : 's'} · ${beats} beat${beats === 1 ? '' : 's'} · about ${mins} min of reading`;
  }
  /** The HOW section: one line that says the choices, and the choices behind it. */
  function howRow() {
    return `<button type="button" tabindex="-1" class="rec-how" aria-expanded="${micHowOpen}">`
      + `<span class="rec-chev${micHowOpen ? ' open' : ''}" aria-hidden="true">›</span>`
      + `<span class="rec-how-sum">${howSummary()}</span><span class="rec-how-act">${micHowOpen ? 'done' : 'change'}</span></button>`
      + (micHowOpen ? micOptsRow() : '');
  }
  function howSummary() {
    const { noise, rate, countIn: secs, takes } = micPrefs();
    return `${takes === 'beat' ? 'One take per beat' : 'One take per slide'} · ${secs ? `${secs} s count-in` : 'no count-in'}`
      + ` · noise suppression ${noise ? 'on' : 'off'} · ${rate / 1000} kHz`;
  }
  function wireHow(card) {
    const b = card.querySelector('.rec-how');
    if (!b) return;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => { micHowOpen = !micHowOpen; renderMicCard('intro', micIntroData()); });
  }
  /** The microphone's choices and the count-in, remembered for every deck, and the take, for this visit; each with its reason. */
  function micOptsRow() {
    const { noise, rate, countIn: secs, takes } = micPrefs();
    const seg = (name, value, label, on) => `<button type="button" tabindex="-1" data-${name}="${value}"`
      + ` aria-pressed="${on}" class="${on ? 'on' : ''}">${label}</button>`;
    return `<div class="rec-opts">
        <div class="rec-opt-k">Take</div>
        <div><span class="rec-seg" role="group" aria-label="one take per slide or per beat">${
  seg('takes', 'slide', 'per slide', takes === 'slide')}${seg('takes', 'beat', 'per beat', takes === 'beat')}</span>
          <div class="rec-opt-why rec-takes-says">${takesSays(takes)}</div></div>
        <div class="rec-opt-k">Count-in</div>
        <div><span class="rec-seg" role="group" aria-label="count-in before each take">${
  [...new Set([...COUNT_INS, secs])].map((c) => seg('count', c, c ? `${c} s` : 'off', c === secs)).join('')}</span>
          <div class="rec-opt-why rec-count-says">${countSays(secs)}</div></div>
        <div class="rec-opt-k">Noise suppression</div>
        <div><span class="rec-seg" role="group" aria-label="noise suppression">${
  seg('noise', 'on', 'on', noise)}${seg('noise', 'off', 'off', !noise)}</span>
          <div class="rec-opt-why rec-noise-says">${noiseSays(noise)}</div></div>
        <div class="rec-opt-k">Quality</div>
        <div><span class="rec-seg" role="group" aria-label="sample rate">${
  MIC_RATES.map((r) => seg('rate', r, `${r / 1000} kHz`, r === rate)).join('')}</span>
          <div class="rec-opt-why rec-rate-says">${rateSays(rate)}</div></div>
      </div>`;
  }
  /** What a take is, per slide or per beat, and what the keys do during one. */
  function takesSays(takes) {
    return takes === 'beat'
      ? 'Each beat is its own take, counted in and retaken on its own: <kbd>→</kbd> ends it and reveals the next build. <kbd>⌫</kbd> retakes the beat, twice quickly the one before it, <kbd>⇧</kbd><kbd>⌫</kbd> the whole slide, <kbd>←</kbd> goes back.'
      : 'Read the slide straight through: <kbd>→</kbd> at each [click] reveals the next build and cuts the file there while the recording runs on. <kbd>⌫</kbd> retakes only the beat you are reading, twice quickly the one before it, <kbd>⇧</kbd><kbd>⌫</kbd> the whole slide, <kbd>←</kbd> goes back a slide.';
  }
  /** What the count-in does: `Every take starts after a 3, 2, 1, and …`. */
  function countSays(n) {
    return n
      ? `Every take starts after a ${[...Array(n)].map((_, k) => n - k).join(', ')}, and nothing is captured while it counts, so the key you pressed is never in the take.`
      : 'A take starts on the key, so the keystroke may be heard at its head.';
  }
  const noiseSays = (noise) => (noise
    ? 'The browser cleans up the room. Off sounds truer with a good microphone somewhere quiet.'
    : 'The room as your microphone hears it: best with a good microphone somewhere quiet.');
  const rateSays = (rate) => (rate === 48000
    ? 'About 5.8 MB a minute, everything above 12 kHz kept. Pick it only if you will master the audio elsewhere.'
    : 'About 2.8 MB a minute, everything above 12 kHz left out: what every synthesized voice and the lip-sync use.');
  function wireMicOpts(card) {
    card.querySelectorAll('.rec-opts .rec-seg button').forEach((b) => {
      // never takes focus: Enter on the card starts the recording, and a
      // focused button would take that Enter as a click as well
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        const p = micPrefs();
        if (b.dataset.noise) p.noise = b.dataset.noise === 'on';
        if (b.dataset.rate) p.rate = Number(b.dataset.rate);
        // a click is newer than the URL's ?countdown or ?takes, so it wins from here on
        if (b.dataset.count) { p.countIn = Number(b.dataset.count); nx.countInAsked = null; }
        if (b.dataset.takes) { p.takes = nx.takesThisVisit = b.dataset.takes; nx.takesAsked = null; }
        // only a count-in click stores a count-in, so a ?countdown visit
        // stays one; the take is never stored (see TAKES), and a `takes` an
        // older recorder wrote is dropped here
        const stored = readJson(MIC_PREFS, {});
        writeJson(MIC_PREFS, {
          noise: p.noise, rate: p.rate, device: p.device, face: stored.face === true, camera: p.camera,
          countIn: b.dataset.count ? p.countIn : stored.countIn,
        });
        card.querySelectorAll('.rec-opts .rec-seg button').forEach((o) => {
          const on = o.dataset.noise ? (o.dataset.noise === 'on') === p.noise
            : o.dataset.takes ? o.dataset.takes === p.takes
              : o.dataset.count ? Number(o.dataset.count) === p.countIn : Number(o.dataset.rate) === p.rate;
          o.classList.toggle('on', on);
          o.setAttribute('aria-pressed', String(on));
        });
        const say = (sel, html) => { const el = card.querySelector(sel); if (el) el.innerHTML = html; };
        say('.rec-takes-says', takesSays(p.takes));
        say('.rec-count-says', countSays(p.countIn));
        say('.rec-noise-says', noiseSays(p.noise));
        say('.rec-rate-says', rateSays(p.rate));
        say('.rec-how-sum', howSummary());
      });
    });
  }

  return {
    micIntroData,
    repaintIntro,
    micUndecided,
    scopeChips,
    micEstimate,
    offStepBlock,
    slideRows,
    howRow,
    wireSlides,
    wireScope,
    wireOffStep,
    wireHow,
    wireMicOpts,
    micSlides,
    micMismatch,
    micRelist,
    get micTracks() { return micTracks; },
    set micTracks(v) { micTracks = v; },
    get micOnly() { return micOnly; },
    set micOnly(v) { micOnly = v; },
    get micDecide() { return micDecide; },
    set micDecide(v) { micDecide = v; },
    get micProbed() { return micProbed; },
    set micProbed(v) { micProbed = v; },
    get micHowOpen() { return micHowOpen; },
    set micHowOpen(v) { micHowOpen = v; },
  };
}
