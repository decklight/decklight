// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The studio, SPEC PRESENTING: the narration panel's workspace beside the
// slide, its Script, Voice, Presenter and Record tabs, the beat player and
// the presenter handle dragged on the slide. Part of the narration
// (createNarration, narration.js), which hands it the context below.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import {
  FACE_ZOOM_MAX, FACE_ZOOM_MIN, faceValue, parseFaceLayout, validFaceZoom,
} from '../../shared/face-layout.mjs';
import { CLICK_MARK, canonMarks, hasWords, stripPauses, writtenMarks } from '../../shared/sentences.mjs';
import { TONES } from '../../shared/tone-cue.mjs';
import { lineSaid } from '../../shared/saved-lines.mjs';
import { beatPerformers, deckVoices, hasAi } from '../../shared/voice-marks.mjs';
import { TOAST } from './durations.js';
import {
  workspaceButton, workspaceChoice, workspaceGroup, workspaceSegments, workspaceSelect,
} from './narration-workspace.js';
import { notesWithBeat, recordPlan } from './narration.js';
import { notesTurnsOf } from './narration-notes.js';
import { renderOnScreenVoices, screenByVoice } from './narration-together.js';
import { createVoicesView } from './narration-voices-view.js';
import { readJson, writeJson, writePref } from './prefs.js';
import { deckFetch } from './session.js';

/**
 * @typedef {object} StudioContext
 * @property {*} armRevoice
 * @property {*} buildSteps
 * @property {*} camAvailable (read live: a getter)
 * @property {*} camProbe (read live: a getter)
 * @property {*} chapters
 * @property {*} character
 * @property {*} closeNarrPicker
 * @property {*} config
 * @property {*} CORNER_ORDER
 * @property {*} cornerSaid
 * @property {*} cropControls
 * @property {*} dirKey
 * @property {*} driftOf
 * @property {*} driftWhy
 * @property {*} editBase
 * @property {*} editReady
 * @property {*} engineName
 * @property {*} facePlacing
 * @property {*} filmedOf
 * @property {*} filmRow
 * @property {*} fixAct
 * @property {*} footageEdits
 * @property {*} instance
 * @property {*} isMine
 * @property {*} knownOf
 * @property {*} knownTracks (read live: a getter)
 * @property {*} LIVE_TRACK
 * @property {*} liveCfg (read live: a getter)
 * @property {*} liveEngine (read live: a getter)
 * @property {*} liveFound (read live: a getter)
 * @property {*} loadManifest
 * @property {*} MIC_PREFS (read live: a getter)
 * @property {*} micPrefs (read live: a getter)
 * @property {*} micUnavailable (read live: a getter)
 * @property {*} narrConfirm (read and written: a live getter/setter)
 * @property {*} narrEl (read live: a getter)
 * @property {*} narrSet (read and written: a live getter/setter)
 * @property {*} narrKnown
 * @property {*} savedLines
 * @property {*} slideLines
 * @property {*} narrSets
 * @property {*} narrView (read live: a getter)
 * @property {*} notesDraftOf
 * @property {*} notesSegs
 * @property {*} notesText
 * @property {*} onScreen
 * @property {*} openFacePlacement
 * @property {*} openMicRecorder (read live: a getter)
 * @property {*} openVoiceCard
 * @property {*} openWriting
 * @property {*} persistNarr
 * @property {*} pickPerformer
 * @property {*} placement
 * @property {*} placementEdits
 * @property {*} priorScripts
 * @property {*} rangePicker
 * @property {*} recorder (read live: a getter)
 * @property {*} refreshWritePreview
 * @property {*} rememberTracks
 * @property {*} renderNarr
 * @property {*} revoiceWhy
 * @property {*} root
 * @property {*} saveFace
 * @property {*} saveLiveRow
 * @property {*} scriptEdits
 * @property {*} showFaceKey
 * @property {*} showMyFace (read and written: a live getter/setter)
 * @property {*} slideFileUrl
 * @property {*} stitchSlideWav (read live: a getter)
 * @property {*} stopNarration
 * @property {*} syncCamera
 * @property {*} synthRecorder (read live: a getter)
 * @property {*} toast
 * @property {*} useVoice
 * @property {*} voiceLine
 * @property {*} voiceName
 * @property {*} workspaceTab (read and written: a live getter/setter)
 */

/** @param {StudioContext} nx */
export function createStudio(nx) {
  const {
    CORNER_ORDER, LIVE_TRACK, armRevoice, buildSteps, chapters, character, closeNarrPicker, config,
    cornerSaid, cropControls, dirKey, driftOf, driftWhy, editBase, editReady, engineName,
    facePlacing, filmRow, filmedOf, fixAct, footageEdits, instance, isMine, knownOf, loadManifest,
    narrKnown, narrSets, notesDraftOf, notesSegs, notesText, onScreen, openFacePlacement, openVoiceCard,
    openWriting, persistNarr, placement, placementEdits, priorScripts, rangePicker,
    refreshWritePreview, rememberTracks, renderNarr, revoiceWhy, root, saveFace, saveLiveRow,
    scriptEdits, showFaceKey, slideFileUrl, stopNarration, syncCamera, toast, useVoice, voiceLine,
    voiceName,
  } = nx;
  const sizeSaid = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB`
    : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1e3))} KB`);

  const workspaceTrack = () => nx.narrSet ?? narrSets.find((t) => filmedOf(t).includes(instance.state.slide))
    ?? narrSets.find(isMine) ?? narrSets[0] ?? null;

  function workspaceCamera() {
    if (filmedOf(nx.narrSet).length) return nx.narrSet;
    return narrSets.find((t) => filmedOf(t).includes(instance.state.slide)) ?? narrSets.find((t) => filmedOf(t).length);
  }

  // Voices in this deck (SPEC DIALOGUE): what Who speaks is for a deck with voices
  const voicesView = createVoicesView({
    config, editBase, instance, narrSets, isMine, knownOf, voiceName, engineName, toast,
    rerender: () => renderNarr('studio'),
    openAiVoices: nx.pickPerformer,
    yourVoice: nx.yourVoice, setYourVoice: nx.setYourVoice,
    // what is saved with the deck, as the deck in the browser plays it: asked for, then shown
    lines: () => {
      if (!savedSeen()) return null;
      const parts = [];
      let saved = 0, total = 0;
      for (let sl = 1; sl <= instance.state.totalSlides; sl++) {
        for (const beat of nx.slideLines(sl) ?? []) {
          if (!beat) continue;
          parts.push(...beat);
          total++;
          if (beat.every((line) => line.file?.from === 'joined')) saved++;
        }
      }
      return { saved, total, parts };
    },
    myDir: () => (nx.savedLines.joinedDir ?? 'voices/dialogue').replace(/dialogue$/, 'me'),
    refreshSaved: () => nx.savedLines.refresh(),
    live: () => (nx.liveFound && nx.liveEngine && nx.liveEngine !== 'browser'
      // a built-in tone is saved by its label, which each engine says its own way; a custom one as typed
      ? { engine: nx.liveEngine, voice: nx.liveCfg.voice, voiceId: nx.liveCfg.voiceId,
        tone: TONES.some(([label]) => label === nx.liveCfg.tone) ? nx.liveCfg.tone : nx.liveCfg.style } : null),
  });

  /**
   * Has what the deck has saved been read? Asks for it (again, after a build
   * or a kept take changed the files) and draws the panel again when the
   * answer is another one. 0 until the first answer.
   */
  let savedAsked = -1;
  function savedSeen() {
    const seen = nx.savedLines.version;
    if (savedAsked !== seen) {
      savedAsked = seen;
      nx.savedLines.load().then(() => {
        savedAsked = -1;
        if (nx.savedLines.version !== seen && nx.narrEl && nx.workspaceTab) renderNarr(nx.narrView);
      });
    }
    return seen;
  }

  // The Record button's own choices: open or not, and how much of the deck a take covers.
  let recordMenu = false, recordScope = 'this', recordVoice = null;
  const recordingVoice = (list) => list?.find((v) => v.id === recordVoice) ?? list?.find((v) => v.dir) ?? list?.[0];
  function recordingFolder(v) {
    if (v.dir) return v.dir;
    const root = (nx.savedLines.joinedDir ?? 'voices/dialogue').replace(/dialogue$/, '');
    const taken = (dir) => deckVoices(config.narration).some((other) => sameDir(other.dir, dir)) || narrKnown.has(dir);
    let dir = root + 'me';
    for (let i = 1; taken(dir); i++) dir = root + 'me-' + v.id + (i > 1 ? '-' + i : '');
    return dir;
  }
  const SCREEN_SAID = { camera: 'My camera', cartoon: 'Cartoon character', head: 'Talking head', nobody: 'Nobody' };

  function switchWorkspace(tab) {
    nx.narrConfirm = null;
    nx.workspaceTab = tab;
    if (tab === 'Presenter') {
      const camera = workspaceCamera();
      // a voice of the deck that the camera shows has its footage to place and clean up, whatever track is chosen
      const filmedVoice = deckVoices(config.narration)?.some((v) => v.onScreen === 'camera' || (v.dir && camera && sameDir(v.dir, camera.dir)));
      openFacePlacement('studio', 'slide', filmedVoice || (nx.showMyFace && (!nx.narrSet || nx.narrSet === camera)) ? camera : null);
    } else renderNarr('studio');
  }

  /**
   * Record from the panel. The panel stays where it is and the recorder takes
   * its place, so the slide being narrated is in view for the whole take.
   * `setup` opens the recorder's own card first (microphone, folder, count-in)
   * instead of starting at once.
   */
  async function workspaceRecord({ beat = null, scope = 'this', setup = false, into = null } = {}) {
    const sl = instance.state.slide;
    const back = nx.workspaceTab, panel = nx.narrEl;
    await editReady();
    rememberTracks(await nx.knownTracks());
    if (panel !== nx.narrEl || nx.workspaceTab !== back || sl !== instance.state.slide) return;
    const voice = workspaceTrack();
    const part = into?.voice ?? recordingVoice(deckVoices(config.narration));
    const t = into ?? (part ? { dir: recordingFolder(part), label: part.name } : isMine(voice) ? voice : narrSets.find(isMine));
    recordMenu = false;
    renderNarr(nx.narrView);
    nx.recorder.priorWorkspaceRange = nx.synthRecorder.recRange;
    const last = instance.state.totalSlides;
    nx.synthRecorder.recRange = scope === 'all' ? null : scope === 'rest' && sl < last ? `${sl}-${last}` : String(sl);
    nx.recorder.micRedo = beat == null ? null : { sl, i: beat };
    nx.openMicRecorder({
      dir: t?.dir, label: t?.label, voice: part?.id, only: scope === 'this' ? [sl] : null, workspace: back, autostart: !setup,
      again: !!knownOf(t)?.slides?.includes(sl),
    });
  }

  // One thing plays at a time in the panel: a beat, a slide, a voice heard on this slide.
  let beatPlayer = null;
  function stopBeat() {
    if (!beatPlayer) return;
    try { beatPlayer.audio.pause(); } catch { /* already gone */ }
    if (beatPlayer.btn.isConnected) beatPlayer.btn.textContent = '▶';
    beatPlayer = null;
  }
  function listenButton(label, url) {
    const btn = workspaceButton('▶', async () => {
      if (beatPlayer?.btn === btn) return stopBeat();
      stopBeat();
      const src = await url();
      if (!src) return toast('Nothing is recorded here yet.', TOAST.normal);
      const audio = new Audio(src);
      beatPlayer = { audio, btn };
      btn.textContent = '■';
      audio.addEventListener('ended', () => { if (beatPlayer?.audio === audio) stopBeat(); });
      audio.play().catch((e) => {
        if (beatPlayer?.audio === audio) stopBeat();
        toast('Could not play it: ' + String(e?.message ?? e), TOAST.long);
      });
    });
    btn.className = 'nw-listen';
    btn.setAttribute('aria-label', label);
    return btn;
  }
  async function savedSlideUrl(slide, t) {
    if (!t || t.live) return null;
    if (!t.manifest) return slideFileUrl(slide, t);
    try { return slideFileUrl(slide, t, await loadManifest(t.manifest)); } catch { return null; }
  }
  const savedBeatUrl = (slide, t, file, ext) => new URL(
    `${t.dir}/slide-${String(slide).padStart(2, '0')}-${String(file).padStart(2, '0')}.${ext}?t=${Date.now()}`, location.href).href;

  /** What the chosen voice holds for a slide, in a word: the chip on each beat. */
  function beatStatus(t, slide) {
    if (!t) return { text: 'no voice yet', kind: 'none' };
    if (t.live) return { text: 'spoken live', kind: 'ok' };
    const known = knownOf(t);
    if (known?.slides && !known.slides.includes(slide)) return { text: 'not recorded', kind: 'none' };
    const drift = driftOf(t).filter((d) => d.slide === slide);
    if (drift.length) return { text: 'out of date', kind: 'old', why: driftWhy(t, drift) };
    return { text: 'recorded', kind: 'ok' };
  }
  /**
   * What one beat of a deck with voices holds, line by line (SPEC DIALOGUE):
   * saved with the deck, recorded in its voice's own folder, said by you, to
   * record, or generated as it is said. Null before the deck's saved audio is
   * read, and for a deck with no voices.
   */
  function lineStatus(slide, i) {
    const lines = savedSeen() ? nx.slideLines(slide)?.[i] : null;
    if (!lines) return null;
    const mine = nx.yourVoice?.();
    const rest = lines.filter((l) => l.id !== mine);
    if (!rest.length) return { text: 'you say it live', kind: 'ok' };
    if (rest.some((l) => l.lack === 'take')) return { text: 'not recorded', kind: 'none', why: 'Nobody else reads it: the narration waits here, with Record…' };
    if (rest.every((l) => l.file?.from === 'joined')) return { text: 'saved', kind: 'ok', why: 'Saved with the deck: played from its file' };
    if (rest.every((l) => l.file)) return { text: 'recorded', kind: 'ok' };
    return { text: 'generated as you go', kind: 'none', why: 'Not saved with the deck yet: Who speaks → Save all' };
  }
  const beatNow = (count) => Math.min(instance.state.step, count - 1);

  /** A beat's words into the slide's notes. Throws with the reason when they cannot be saved. */
  async function saveBeatWords(slide, i, text) {
    const next = notesWithBeat(notesDraftOf(slide), i, text);
    if (next.why) throw new Error(next.why);
    if (!priorScripts.has(slide)) priorScripts.set(slide, notesSegs(slide).slice());
    const r = await deckFetch(editBase() + EDIT_ROUTES.postSlideNotes.path, { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slide, text: next.text }) });
    if (!r.ok) throw new Error(await r.text());
    if (scriptEdits.get(slide + '/' + i) === text) scriptEdits.delete(slide + '/' + i);
  }
  /**
   * Words typed and not yet saved are saved before the panel moves on: to
   * another slide, or closed. A box that is removed while it has the caret
   * never says it was left, so leaving the box cannot be the only way.
   */
  function flushScript() {
    if (editBase() == null) return;
    for (const [key, text] of [...scriptEdits]) {
      const [slide, i] = key.split('/').map(Number);
      saveBeatWords(slide, i, text).catch((e) => toast(`Slide ${slide}, beat ${i + 1} was not saved: ${e.message}`, TOAST.read));
    }
  }

  // ── a line by who says it (SPEC DIALOGUE) ──────────────────────────────────
  const sameDir = (a, b) => !!a && !!b && dirKey(a) === dirKey(b);
  /**
   * Do the slide's rows redo each line by its own voice? In a deck with
   * voices, unless the track chosen in Who speaks is a recording apart from
   * them (one voice for the whole deck), whose own lines are then redone.
   */
  const byVoice = (t, voices) => !!voices && (!t || !!t.live || !!knownOf(t)?.joined || voices.some((v) => sameDir(v.dir, t.dir)));
  /** The ways to redo beat `i` of a slide: one button, or one per turn of a beat in turns. */
  function lineActions(slide, i, take, speaker, voices) {
    const turns = notesTurnsOf(instance._sections[slide - 1].querySelector('aside.notes'), voices)[i];
    const name = (p) => p.entry.name ?? p.said;
    if (!turns) return [lineAction(slide, { i, take, p: speaker, said: 'beat ' + (i + 1), text: notesSegs(slide)[i] })];
    return turns.map((p, j) => lineAction(slide, { i, take, p, turn: j + 1, said: `beat ${i + 1}, turn ${j + 1}`, text: p.text, of: ` turn ${j + 1} (${name(p)})` }));
  }
  function lineAction(slide, { i, take, p, turn = null, said, text, of = '' }) {
    const { entry } = p;
    const name = entry.name ?? p.said;
    const offline = editBase() == null ? 'Open the deck in write mode to change its recordings.' : '';
    const beat = take.file ?? 1;
    const button = (label, run, why) => {
      const b = workspaceButton(label, run, why);
      b.setAttribute('aria-label', `${label.split(/[ …]/)[0]} ${said} (${name})`);
      return b;
    };
    const line = nx.slideLines(slide)?.[i]?.[(turn ?? 1) - 1];
    if (hasAi(entry) && !line?.recorded) {
      // a beat with a turn nobody has recorded cannot be put together yet
      const gap = turn && nx.synthRecorder.dialogueOut.find((d) => d.slide === slide && d.beat === beat && d.why === 'missing' && !d.said);
      const alone = joinedTrack()?.slides?.includes(slide) ?? false;
      const regenerate = button(`Regenerate${of}…`, () => {
        nx.narrConfirm = { slides: [slide], line: { slide, beat, turn, said, name, voice: entry.voice ?? entry.voiceId, engine: engineName(entry.engine), chars: stripPauses(text ?? '').length, alone } };
        renderNarr('card');
      }, offline || (gap ? `Record ${deckVoices(config.narration).find((v) => v.id === gap.voice)?.name ?? gap.voice}'s turn first` : ''));
      if (!entry.dir) return regenerate;
      const at = nx.recorder.partPlan(slide, entry.dir).findIndex((b) => b.seg === i && !b.partner && (b.turn ?? null) === turn);
      return [regenerate, at >= 0 && button('Record' + of,
        () => workspaceRecord({ beat: at, into: { dir: entry.dir, label: name, voice: entry } }), offline || nx.micUnavailable())];
    }
    if (!entry.dir) return null;   // nobody performs it
    const t = narrSets.find((x) => sameDir(x.dir, entry.dir)) ?? { dir: entry.dir, label: name, ext: 'wav', segments: true };
    const known = knownOf(t);
    if (known?.engine) {
      // a saved AI track performs it: said again in that folder, which rebuilds the joined one
      if (turn || !known.slides?.includes(slide) || known.ext !== 'wav') return null;
      const one = take.file != null && known.segments && notesSegs(slide).every(hasWords);
      return one ? button('Regenerate…', () => armRevoice(t, [slide], { file: take.file, seg: i }), offline || revoiceWhy(t))
        : take.file == null ? button('Regenerate…', () => armRevoice(t, [slide]), offline || revoiceWhy(t)) : null;
    }
    const at = nx.recorder.partPlan(slide, entry.dir).findIndex((b) => b.seg === i && !b.partner && (b.turn ?? null) === turn);
    if (at < 0) return null;
    return button((line?.recorded || known?.slides?.includes(slide) ? 'Retake' : 'Record') + of,
      () => workspaceRecord({ beat: at, into: { ...t, label: name, voice: entry } }), offline || nx.micUnavailable());
  }
  /** The joined track, as the edit server listed it, or null before one is built. */
  const joinedTrack = () => [...narrKnown.values()].find((k) => k.joined) ?? null;

  /** Say one line of an AI voice again, in the joined track: the server does it, and this waits for it. */
  async function regenerateLine(confirm) {
    const { slide, beat, turn, said } = confirm.line;
    const still = () => nx.narrEl && nx.narrConfirm === confirm;
    confirm.pending = true;
    confirm.error = null;
    renderNarr('card');
    try {
      const r = await deckFetch(editBase() + EDIT_ROUTES.postNarrationDialogue.path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slide, beat, ...(turn ? { turn } : {}) }),
      });
      const reply = await r.json().catch(() => ({}));
      if (!r.ok || !reply.ok) throw new Error(reply.error ?? 'Could not regenerate this line.');
      let { job } = reply;
      while (job?.running) {
        await new Promise((ok) => setTimeout(ok, 500));
        if (!still()) return;   // the panel moved on; the server finishes it
        const j = await deckFetch(editBase() + EDIT_ROUTES.getNarrationTracks.path).then((x) => x.json());
        job = j?.dialogue?.job;
      }
      if (job?.error) throw new Error(job.error);
      rememberTracks(await nx.knownTracks());
      voicesView.refresh();
      if (!still()) return;
      toast(`Regenerated ${said} on slide ${slide}`, TOAST.short);
      switchWorkspace('Script');
    } catch (e) {
      confirm.error = e.message;
    } finally {
      confirm.pending = false;
      if (still()) renderNarr('card');
    }
  }

  /**
   * The slide, one beat per row: its words (edited in place, saved when you
   * leave the box), what the chosen voice holds for it, a way to hear it and
   * the way to do it again.
   */
  function workspaceScript(body, slide) {
    const t = workspaceTrack();
    const raw = notesDraftOf(slide);
    const parts = raw.split(CLICK_MARK);
    const plan = recordPlan(notesSegs(slide), buildSteps(slide));
    const why = editBase() == null ? 'Open the deck in write mode to edit the script.' : '';
    const recorded = knownOf(t);
    const segmented = !!(recorded?.segments || t?.segments);
    const ext = t?.ext ?? recorded?.ext ?? 'wav';
    const held = !!t && !t.live && (recorded?.slides ? recorded.slides.includes(slide) : !!recorded || !!t.manifest);
    const canRetake = plan.length > 1 && recorded?.slides?.includes(slide) && segmented;
    const rules = parseFaceLayout(instance._sections[slide - 1].getAttribute('data-face')).rules;
    let status = beatStatus(t, slide);
    // who says each beat, in a deck with voices (SPEC DIALOGUE)
    const deckVoiceList = deckVoices(config.narration);
    const speakers = deckVoiceList && beatPerformers(instance._sections[slide - 1].querySelector('aside.notes')?.innerHTML ?? '', deckVoiceList);
    const own = byVoice(nx.narrSet, deckVoiceList);   // each line redone by the voice that says it
    const repaints = [];
    const list = document.createElement('ol');
    list.className = 'nw-beats';
    body.append(list);
    parts.forEach((part, i) => {
      const item = document.createElement('li');
      item.className = 'nw-beat';
      item.classList.toggle('cur', i === beatNow(parts.length));
      const key = slide + '/' + i;
      let original = writtenMarks(part.trim());
      const take = plan.findIndex((b) => b.seg === i);
      const number = workspaceButton(String(i + 1), () => instance.goto(slide, Math.min(i, buildSteps(slide))));
      number.className = 'nw-beat-n';
      number.setAttribute('aria-label', 'Show the slide at beat ' + (i + 1));
      const field = document.createElement('textarea');
      field.value = scriptEdits.get(key) ?? original;
      field.setAttribute('aria-label', 'Script for beat ' + (i + 1));
      field.placeholder = 'What you say here';
      field.readOnly = !!why;
      if (why) field.title = why;
      field.rows = 2;
      const chip = document.createElement('span');
      const paint = ({ text, kind, why: title }) => {
        chip.className = 'nw-chip ' + kind;
        chip.textContent = text;
        chip.title = title ?? '';
      };
      // in a deck with voices each line says what it holds, not what one track does
      const held1 = () => (own && lineStatus(slide, i)) || status;
      const repaint = () => paint(field.value === original ? held1() : { text: 'not saved yet', kind: 'old' });
      repaint();
      repaints.push(repaint);
      let saving = false;
      const save = async () => {
        if (saving || why || field.value === original) return;
        const latest = notesDraftOf(slide);
        if (writtenMarks((latest.split(CLICK_MARK)[i] ?? '').trim()) !== original) return toast('This beat changed elsewhere. Reopen Narration to review it.', TOAST.long);
        const text = field.value;
        saving = true;
        paint({ text: 'saving…', kind: 'none' });
        try {
          await saveBeatWords(slide, i, text);
          original = writtenMarks(canonMarks(text.trim()));
          rememberTracks(await nx.knownTracks());
          // the take no longer matches the words: every beat of the slide says so
          status = beatStatus(workspaceTrack(), slide);
          if (!held) paint({ text: 'words saved', kind: 'ok' });
          repaints.forEach((again) => { if (!held && again === repaint) return; again(); });
        } catch (e) {
          if (chip.isConnected) paint({ text: 'not saved', kind: 'old', why: e.message });
          toast(e.message, TOAST.long);
        } finally { saving = false; }
      };
      field.addEventListener('input', () => {
        if (field.value === original) scriptEdits.delete(key); else scriptEdits.set(key, field.value);
        repaint();
      });
      // leaving the box saves it; `change` covers a box left without a blur reaching it
      field.addEventListener('blur', save);
      field.addEventListener('change', save);
      const meta = document.createElement('div');
      meta.className = 'nw-beat-meta';
      meta.append(chip);
      const speaker = speakers?.[i];
      if (speaker) {
        const name = (id) => deckVoiceList.find((v) => v.id === id)?.name ?? id;
        const said = speaker.id === speaker.said ? name(speaker.id) : `${speaker.id}, read by ${name(speaker.said)}`;
        const who = Object.assign(document.createElement('small'), { className: 'nw-beat-voice', textContent: 'said by ' + said });
        if (speaker.id !== speaker.said) who.title = `Nobody performs ${speaker.id}: V → Who speaks → Choose…`;
        meta.append(who);
        const lines = own && savedSeen() && nx.slideLines(slide)?.[i];
        if (lines) {
          const status = (l) => l.id === nx.yourVoice?.() ? 'you say it live' : lineSaid(l);
          who.textContent = lines.map((l, j) => (lines.length > 1 ? `Turn ${j + 1} · ${name(l.said)}` : 'said by ' + said)
            + ' · ' + status(l)).join(' / ');
        }
      }
      const rule = rules.find((r) => r.from === i + 1);
      if (rule) meta.append(Object.assign(document.createElement('small'), { textContent: 'on screen · ' + (faceValue(rule) || 'corner') }));
      meta.append(Object.assign(document.createElement('span'), { className: 'nw-gap' }));
      if (held && take >= 0) {
        const file = plan[take].file;
        if (segmented && t.dir && file != null && plan.length > 1) {
          meta.append(listenButton('Listen to beat ' + (i + 1), () => savedBeatUrl(slide, t, file, ext)));
        } else if (plan.length === 1) meta.append(listenButton('Listen to this slide', () => savedSlideUrl(slide, t)));
      }
      if (own && take >= 0 && speaker) meta.append(...lineActions(slide, i, plan[take], speaker, deckVoiceList).flat().filter(Boolean));
      if (!own && canRetake && take >= 0 && !isMine(t) && recorded?.engine && ext === 'wav' && notesSegs(slide).every(hasWords)) {
        meta.append(workspaceButton('Regenerate…', () => armRevoice(t, [slide], { file: plan[take].file, seg: i }), revoiceWhy(t)));
      }
      if (!own && canRetake && take >= 0 && isMine(t)) meta.append(workspaceButton('Retake', () => workspaceRecord({ beat: take }), nx.micUnavailable()));
      item.append(number, field, meta);
      list.append(item);
    });
    const more = document.createElement('div');
    more.className = 'nw-more';
    if (t && !own && !isMine(t) && !t.live) more.append(workspaceButton('Regenerate slide…', () => armRevoice(t, [slide]), revoiceWhy(t)));
    if (openWriting()) more.append(workspaceButton('Writing tools…', () => { closeNarrPicker(); openWriting()?.(); }));
    if (more.childElementCount) body.append(more);
  }

  async function regenerateWorkspaceBeat(confirm, request) {
    const { t, slides: [slide], beat } = confirm;
    const words = notesSegs(slide)[beat.seg];
    const args = { words, before: priorScripts.get(slide) ?? notesSegs(slide) };
    const query = new URLSearchParams({ slide, seg: beat.file, kind: 'synth-beat', dir: dirKey(t.dir) });
    const post = async (payload) => {
      const r = await deckFetch(editBase() + `${EDIT_ROUTES.postNarrationRecord.path}?` + query, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload),
      });
      const reply = await r.json();
      if (!r.ok || !reply.ok) throw new Error(reply.error ?? 'Could not save this beat.');
      return reply;
    };
    const { hash } = await post(args);
    if (!nx.narrEl || nx.narrConfirm !== confirm) return;
    const take = await nx.stitchSlideWav(slide, nx.synthRecorder.recRun, request, beat.file);
    if (!nx.narrEl || nx.narrConfirm !== confirm) return;
    const wav = take?.segments.find((seg) => seg.file === beat.file)?.wav;
    if (!wav) throw new Error('The voice returned no audio for this beat.');
    const encoded = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(wav);
    });
    if (!nx.narrEl || nx.narrConfirm !== confirm) return;
    await post({ ...args, hash, wav: encoded });
    priorScripts.delete(slide);
    rememberTracks(await nx.knownTracks());
    toast('Regenerated beat ' + (beat.seg + 1) + ' on slide ' + slide, TOAST.short);
  }

  /**
   * Who speaks: nobody, your own voice, the AI voices saved with the deck and
   * the one that is generated as you present. Picking one is using it.
   */
  function workspaceVoice(body, slide) {
    // a dialogue: its voices are who speaks, each line in its own, and the
    // whole of this view (SPEC DIALOGUE). There is no second list of what the
    // deck plays with: it plays its voices, and Sound off is in the footer.
    if (voicesView.active()) { voicesView.render(body); return; }
    const list = document.createElement('div');
    list.className = 'nw-choices';
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', 'Who speaks');
    body.append(list);
    const heading = (text) => list.append(Object.assign(document.createElement('h3'), { textContent: text }));
    const record = () => { recordMenu = true; switchWorkspace('Script'); };
    list.append(workspaceChoice({
      name: 'Nobody', line: 'The deck is silent', checked: !nx.narrSet,
      pick: () => { stopNarration(); nx.narrSet = null; syncCamera(); persistNarr(); renderNarr('studio'); },
    }));
    const row = (t) => {
      const line = voiceLine(t);
      const actions = [listenButton('Listen to ' + voiceName(t) + ' on this slide', () => savedSlideUrl(slide, t))];
      if (driftOf(t).length) { const fix = fixAct(t); actions.push(workspaceButton(fix.text, fix.run)); }
      actions.push(workspaceButton('Manage…', () => openVoiceCard(t)));
      return workspaceChoice({ name: voiceName(t), line: line.text, warn: line.warn, checked: t === nx.narrSet, pick: () => useVoice(t), actions });
    };
    const mine = narrSets.filter(isMine);
    heading('Mine');
    if (!mine.length) {
      list.append(workspaceChoice({
        name: 'My voice', line: 'Not recorded yet · read the script into your microphone', checked: false, pick: record,
        actions: [workspaceButton('Record…', record, nx.micUnavailable())],
      }));
    }
    for (const t of mine) list.append(row(t));
    heading('AI voices');
    for (const t of narrSets) if (!isMine(t)) list.append(row(t));
    const save = saveLiveRow();
    list.append(workspaceChoice({
      name: nx.liveCfg.voice ?? 'AI voice',
      line: (nx.liveEngine ? engineName(nx.liveEngine) + ' · ' : '') + 'needs a connection while you present',
      checked: !!nx.narrSet?.live,
      pick: () => (nx.liveFound ? useVoice(LIVE_TRACK) : renderNarr('voices')),
      actions: [workspaceButton('Change…', () => renderNarr('voices')),
        ...(nx.narrSet?.live && !save.blocked ? [workspaceButton('Save with the deck…', save.commit)] : [])],
    }));
    const more = workspaceButton('More AI voices…', () => renderNarr('voices'));
    more.className = 'nw-link';
    list.append(more);
  }

  // The presenter on the slide, while its placement is edited: dragged to a
  // corner, and resized from the handle on its inner side.
  let placeEl = null;
  function removePlaceHandle() { placeEl?.remove(); placeEl = null; }
  function placeHandle(draft, update) {
    // the one that is showing: the cartoon and the filmed presenter are separate overlays
    const shown = () => [...root.querySelectorAll(':scope > .decklight-character')].find((c) => c.getBoundingClientRect().width > 0);
    let el = shown();
    if (!['corner', 'overlay'].includes(draft.kind) || editBase() == null) return removePlaceHandle();
    if (!placeEl) {
      placeEl = document.createElement('div');
      placeEl.className = 'nw-place';
      placeEl.append(Object.assign(document.createElement('span'), { className: 'nw-place-size', title: 'Drag to resize' }));
      root.append(placeEl);
    }
    const handle = placeEl;
    const fit = () => {
      if (placeEl !== handle) return;
      el = shown() ?? el;
      handle.hidden = !el?.isConnected;
      if (handle.hidden) return;
      const r = el.getBoundingClientRect(), o = root.getBoundingClientRect();
      Object.assign(handle.style, { left: r.left - o.left + 'px', top: r.top - o.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      handle.dataset.corner = draft.at;
      handle.title = draft.kind === 'corner' ? 'Drag to another corner' : '';
    };
    fit();
    setTimeout(fit, 320);   // the presenter eases into its place; the handle follows it there
    handle.onpointerdown = (down) => {
      down.preventDefault();
      if (!el) return;
      const sizing = down.target.classList.contains('nw-place-size');
      const o = root.getBoundingClientRect();
      const px = (name) => parseFloat(root.style.getPropertyValue(name)) || 0;
      const midX = o.left + px('--nw-left') + px('--nw-width') / 2, midY = o.top + px('--nw-top') + px('--nw-height') / 2;
      const box = el.getBoundingClientRect();
      const anchorX = draft.at.endsWith('l') ? box.left : box.right, anchorY = draft.at.startsWith('t') ? box.top : box.bottom;
      const reach = Math.hypot(down.clientX - anchorX, down.clientY - anchorY) || 1;
      const zoom = draft.zoom;
      handle.setPointerCapture?.(down.pointerId);
      handle.onpointermove = (move) => {
        if (sizing) {
          const next = Math.round(Math.min(FACE_ZOOM_MAX, Math.max(FACE_ZOOM_MIN,
            zoom * Math.hypot(move.clientX - anchorX, move.clientY - anchorY) / reach)) * 20) / 20;
          if (next === draft.zoom) return;
          draft.zoom = next; draft.explicitZoom = true;
        } else {
          if (draft.kind !== 'corner') return;
          const at = (move.clientY < midY ? 't' : 'b') + (move.clientX < midX ? 'l' : 'r');
          if (at === draft.at) return;
          draft.at = at;
        }
        update();
      };
      handle.onpointerup = handle.onpointercancel = () => {
        handle.onpointermove = null;
        if (draft === facePlacing.narrFace) renderNarr('face');
      };
    };
  }

  /** What the Record button opens: voice or voice and face, how much, then go. */
  function workspaceRecordMenu(card, slide) {
    const menu = workspaceGroup(card, 'Record');
    menu.className = 'nw-record';
    const blocked = nx.micUnavailable();
    if (blocked) {
      menu.append(Object.assign(document.createElement('p'), { textContent: blocked }));
      return;
    }
    const camera = nx.camAvailable();
    const face = camera && nx.micPrefs().face;
    const setFace = (on) => {
      nx.recorder.cameraAsked = null;   // a click is newer than ?camera
      writeJson(nx.MIC_PREFS, { ...readJson(nx.MIC_PREFS, {}), face: on });
      renderNarr(nx.narrView);
    };
    const voices = deckVoices(config.narration);
    if (voices) menu.append(workspaceSelect('Record the part of', voices.map((v) => [v.id, v.name]),
      recordingVoice(voices).id, (id) => { recordVoice = id; }));
    const how = document.createElement('div');
    how.className = 'nw-choices';
    how.setAttribute('role', 'radiogroup');
    how.setAttribute('aria-label', 'What to record');
    how.append(
      workspaceChoice({ name: 'My voice', line: 'Microphone only', checked: !face, pick: () => setFace(false) }),
      workspaceChoice({
        name: 'My voice and my face', line: camera ? 'Microphone and camera, filmed while you read' : 'No camera was found',
        checked: face, pick: () => setFace(true), unavailable: !camera && 'No camera was found',
      }));
    const empty = !notesText(slide) && 'This slide has no words yet';
    const scope = recordScope === 'this' && empty ? 'rest' : recordScope;
    const prefs = nx.micPrefs();
    const setup = document.createElement('p');
    setup.className = 'nw-how';
    setup.append((prefs.countIn ? prefs.countIn + ' s count-in' : 'No count-in') + ' · one take per ' + prefs.takes,
      workspaceButton('Microphone and setup…', () => workspaceRecord({ scope, setup: true })));
    const start = workspaceButton('Start recording', () => workspaceRecord({ scope }));
    start.className = 'nw-primary';
    menu.append(how,
      workspaceSegments('How much to record', [['this', 'This slide', empty], ['rest', 'From here on'], ['all', 'Whole deck']], scope,
        (id) => { recordScope = id; renderNarr(nx.narrView); }),
      setup, start);
  }

  function autoChoice(container, draft) {
    if (draft.kind !== 'auto') return;
    const picked = placement.resolve(draft.slide, draft.beat, draft.zoom, draft);
    const label = picked.kind === 'hide' ? 'Hidden' : cornerSaid(picked.at) + ' · ' + picked.size + 'px';
    const note = document.createElement('p');
    note.textContent = label + ' — ' + picked.reason;
    container.append(note);
    if (draft.scope === 'slide') container.append(workspaceButton('Use this placement', () =>
      saveFace([draft.slide], faceValue(picked), true, draft.byBeat ? draft.beat : null),
      editBase() == null ? 'Open the deck in write mode to save changes.' : ''));
    return picked;
  }

  function workspacePresenter(body, slide) {
    const t = workspaceCamera();
    const camera = !!t;
    const draft = facePlacing.narrFace;
    const voiced = screenByVoice(config.narration);
    const source = draft?.track ? 'camera' : voiced ? (deckVoices(config.narration).some((v) => v.onScreen && typeof v.onScreen === 'object') ? 'cartoon' : 'nobody') : onScreen();
    const bridge = character.bridgeInfo;
    const engines = bridge?.engines?.video ?? [];
    const choose = (value) => {
      if (camera) {
        nx.showMyFace = value === 'camera'; writePref(showFaceKey, nx.showMyFace ? null : 'off');
        if (value === 'camera' && nx.narrSet !== t) useVoice(t);
        syncCamera();
      }
      if (value === 'head') {
        if (engines.length * Math.max(1, bridge.portraits?.length ?? 0) > 1) return renderNarr('charvideo');
        character.setMode('video', { engine: engines[0], portrait: bridge.portraits?.[0] ?? 'default' });
      } else if (value !== 'camera') character.setMode(value === 'cartoon' ? 'viseme' : 'off');
      switchWorkspace('Presenter');
    };
    renderOnScreenVoices(body, {
      config, readOnly: voicesView.readOnly(), settings: () => character.placement.settings(slide), save: voicesView.save,
      showCamera: () => { nx.showMyFace = true; writePref(showFaceKey, null); syncCamera(); },
      rerender: () => { if (nx.workspaceTab === 'Presenter' && nx.narrView === 'face') renderNarr('face'); },
    });
    const who = document.createElement('div');
    who.className = 'nw-choices';
    who.setAttribute('role', 'radiogroup');
    who.setAttribute('aria-label', 'Who is on screen');
    const filmed = camera ? filmedOf(t).length : 0;
    const film = () => {
      nx.recorder.cameraAsked = null;
      writeJson(nx.MIC_PREFS, { ...readJson(nx.MIC_PREFS, {}), face: true });
      recordMenu = true;
      nx.camProbe().then(() => { if (nx.narrEl && recordMenu) renderNarr(nx.narrView); });
      switchWorkspace('Script');
    };
    who.append(
      workspaceChoice({ name: 'Nobody', line: 'Slides only', checked: source === 'nobody', pick: () => choose('nobody') }),
      workspaceChoice({
        name: 'My camera', checked: source === 'camera', pick: camera ? () => choose('camera') : film,
        line: camera ? `Filmed with ${voiceName(t)} · ${filmed} slide${filmed === 1 ? '' : 's'}` : 'Filmed while you record your own voice',
        actions: camera ? [] : [workspaceButton('Record…', film, nx.micUnavailable())],
      }),
      workspaceChoice({ name: 'A cartoon character', line: 'Its lips follow any voice', checked: source === 'cartoon', pick: () => choose('cartoon') }),
      workspaceChoice({
        name: 'A talking head of me', line: engines.length ? 'Made from a portrait' : 'Needs the lip-sync bridge',
        checked: source === 'head', pick: () => choose('head'), unavailable: !engines.length && 'Needs the lip-sync bridge',
      }));
    if (!voiced) body.append(who);
    if (character.solo && (source === 'cartoon' || source === 'head')) {
      body.append(workspaceButton('Use slide placement instead of full-screen solo', () => { character.setSolo(false); renderNarr('face'); }));
    }
    if (source === 'cartoon') {
      const art = workspaceGroup(body, 'Character artwork', 'Deck');
      const cfg = config.narration?.character ?? {};
      if (cfg.sprites) art.append('Deck sprite set');
      else {
        const choices = [['', 'Decklight character']];
        for (const svg of document.querySelectorAll('svg[id]')) {
          if (!/^[A-Za-z_][\w-]{0,127}$/.test(svg.id) || !svg.querySelector('[data-mouth]') || svg.closest('.decklight-character')) continue;
          choices.push(['#' + svg.id, svg.querySelector('title')?.textContent || svg.id]);
        }
        const custom = !!cfg.svg && !choices.some(([ref]) => ref === cfg.svg);
        if (custom) choices.push(['current', 'Configured deck artwork']);
        art.append(workspaceSelect('Artwork', choices, custom ? 'current' : cfg.svg ?? '', async (ref) => {
          if (ref === 'current') return;
          try {
            const r = await deckFetch(editBase() + EDIT_ROUTES.postConfig.path, { method: 'POST', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ set: { 'narration.character.svg': ref } }) });
            if (!r.ok) throw new Error('Could not save character artwork.');
            config.narration ??= {}; config.narration.character ??= {};
            config.narration.character.svg = ref;
            character.setArtwork(ref);
          } catch (e) { toast(e.message, TOAST.normal); }
          if (nx.workspaceTab === 'Presenter' && nx.narrView === 'face') renderNarr('face');
        }));
        art.querySelector('select').disabled = editBase() == null || choices.length === 1;
      }
    }
    if (source === 'head') body.append(workspaceButton('Choose portrait…', () => renderNarr('charvideo')));
    if (bridge?.film) body.append(workspaceButton('Make my portrait…', filmRow(bridge).commit));
    if (source === 'nobody' || !draft) { character.previewFace(null); refreshWritePreview(); removePlaceHandle(); return; }
    const disabled = editBase() == null ? 'Open the deck in write mode to save changes.' : draft.saving ? 'Saving changes' : draft.sampling ? 'Sampling the screen' : '';
    const group = workspaceGroup(body, 'Where I am', draft.byBeat ? 'Slide ' + slide + ' · from beat ' + draft.beat : 'Slide ' + slide);
    const update = () => {
      const { kind, zoom, explicitZoom, at, byBeat, faceKey, faceCrop, faceSpill, cornerZoom } = draft;
      placementEdits.set(draft.editKey, { kind, zoom, explicitZoom, at, byBeat });
      if (draft.track) footageEdits.set(draft.track.dir, { faceKey, faceCrop, faceSpill, cornerZoom });
      character.previewFace(draft);
      refreshWritePreview();
      placeHandle(draft, update);
    };
    const steps = buildSteps(slide);
    if (steps) group.append(workspaceSelect('Apply from', Array.from({ length: steps + 1 }, (_, step) =>
      [String(step), step ? 'Beat ' + (step + 1) : 'Start of slide']), String(draft.byBeat ? draft.beat - 1 : 0), (value) => {
      const step = Number(value);
      instance.goto(slide, step);
      openFacePlacement('studio', 'slide', draft.track);
      facePlacing.narrFace.byBeat = step > 0;
      renderNarr('face');
    }));
    const placements = [['auto', 'Auto'], ['corner', 'Corner'], ['overlay', 'Over the slide'], ['full', 'Only me'], ['hide', 'Hidden']];
    group.append(workspaceSegments('Layout', placements, draft.kind, (kind) => {
      draft.kind = kind;
      if (!draft.explicitZoom) draft.zoom = kind === 'corner' ? draft.cornerZoom : 1;
      renderNarr('face');
    }));
    autoChoice(group, draft);
    if (['corner', 'overlay'].includes(draft.kind) && !disabled) {
      group.append(Object.assign(document.createElement('p'), { className: 'nw-hint',
        textContent: draft.kind === 'corner' ? 'Drag the presenter on the slide to another corner, or its handle to resize.' : 'Drag the handle on the slide to resize.' }));
    }
    if (draft.kind === 'corner') group.append(workspaceSelect('Corner', CORNER_ORDER.map((id) => [id, cornerSaid(id)]), draft.at,
      (at) => { draft.at = at; update(); }));
    if (draft.kind !== 'hide' && draft.kind !== 'auto') {
      const label = document.createElement('label');
      const zoom = Object.assign(document.createElement('input'), { type: 'number', min: FACE_ZOOM_MIN, max: FACE_ZOOM_MAX, step: '0.05', value: draft.zoom });
      zoom.addEventListener('input', () => {
        if (validFaceZoom(zoom.valueAsNumber)) { draft.zoom = zoom.valueAsNumber; draft.explicitZoom = true; update(); }
      });
      zoom.addEventListener('change', () => { zoom.value = draft.zoom; });
      const slider = Object.assign(document.createElement('input'), { type: 'range', min: FACE_ZOOM_MIN, max: FACE_ZOOM_MAX, step: 0.05, value: draft.zoom });
      slider.setAttribute('aria-label', 'Presenter zoom');
      slider.addEventListener('input', () => { zoom.value = slider.value; zoom.dispatchEvent(new Event('input')); });
      zoom.addEventListener('input', () => { slider.value = draft.zoom; });
      label.append('Size (×)', zoom); group.append(label, slider);
    }
    const save = (slides, beat) => saveFace(slides, faceValue(draft.kind === 'corner' && !draft.explicitZoom ? { ...draft, zoom: 1 } : draft), true, beat);
    group.append(workspaceButton('Save placement', () => save([slide], draft.byBeat ? draft.beat : 1), disabled));
    if (rangePicker) group.append(workspaceButton('Use on other slides…', () => rangePicker.open({
      title: 'apply placement to which slides?', total: instance.state.totalSlides, slide, chapters: chapters(), current: String(slide),
      onPick: (range) => {
        if (draft !== facePlacing.narrFace) return;
        const [first, last] = range ? range.split('-').map(Number) : [1, instance.state.totalSlides];
        const list = Array.from({ length: (last ?? first) - first + 1 }, (_, i) => first + i);
        save(list, 1);
      },
    }), disabled));
    if (!draft.track) { update(); return; }   // the character, shown where it is being placed
    const footage = workspaceGroup(body, 'Clean up the footage', 'All filmed slides');
    if (!filmedOf(t).includes(slide)) footage.append(Object.assign(document.createElement('p'), { textContent: 'Previewing footage from slide ' + filmedOf(t)[0] }));
    const check = (text, on, change) => {
      const label = document.createElement('label');
      const input = Object.assign(document.createElement('input'), { type: 'checkbox', checked: on });
      input.addEventListener('change', () => change(input.checked));
      label.append(input, text); footage.append(label);
      return input;
    };
    const size = document.createElement('label');
    const cornerSize = Object.assign(document.createElement('input'), { type: 'number', min: FACE_ZOOM_MIN, max: FACE_ZOOM_MAX, step: 0.05, value: draft.cornerZoom });
    cornerSize.addEventListener('change', () => {
      if (validFaceZoom(cornerSize.valueAsNumber)) {
        draft.cornerZoom = cornerSize.valueAsNumber;
        if (draft.kind === 'corner' && !draft.explicitZoom) draft.zoom = draft.cornerZoom;
        renderNarr('face');
      } else cornerSize.value = draft.cornerZoom;
    });
    size.append('Default corner zoom (×)', cornerSize); footage.append(size);
    const key = check('Remove green or blue screen', !!draft.faceKey, async (enabled) => {
      if (!enabled) draft.faceKey = null;
      else {
        key.disabled = true;
        draft.sampling = true;
        try {
          const query = new URLSearchParams({ dir: draft.track.dir, crop: JSON.stringify(draft.faceCrop) });
          const r = await deckFetch(editBase() + `${EDIT_ROUTES.getNarrationFaceKey.path}?` + query);
          const result = await r.json();
          if (!r.ok || !result.key) throw new Error(result.error || 'Could not sample the screen.');
          draft.faceKey = result.key;
        } catch (e) { toast(e.message, TOAST.read); }
        finally { draft.sampling = false; }
      }
      if (draft === facePlacing.narrFace) renderNarr('face');
    });
    key.disabled = !!disabled || !!draft.sampling;
    if (draft.faceKey) check('Suppress colour spill', draft.faceSpill, (v) => { draft.faceSpill = v; update(); });
    cropControls(footage, draft.faceCrop, (v) => { draft.faceCrop = v; update(); });
    footage.append(workspaceButton('Save footage settings', () => saveFace([], '', false), disabled || (draft.sampling && 'Sampling the screen')));
    update();
  }

  return {
    switchWorkspace,
    regenerateWorkspaceBeat,
    regenerateLine,
    stopBeat,
    removePlaceHandle,
    SCREEN_SAID,
    workspacePresenter,
    workspaceVoice,
    workspaceScript,
    workspaceRecordMenu,
    voicesView,
    sizeSaid,
    autoChoice,
    flushScript,
    beatNow,
    get recordMenu() { return recordMenu; },
    set recordMenu(v) { recordMenu = v; },
  };
}
