// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The narration panel, SPEC PRESENTING: V's panel in each of its views, the
// voice picker N opens, and the workspace following the deck. Part of the
// narration (createNarration, narration.js), which hands it the context
// below.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { FACE_ZOOM_MAX, FACE_ZOOM_MIN, faceValue } from '../../shared/face-layout.mjs';
import { TONES } from '../../shared/tone-cue.mjs';
import { TOAST } from './durations.js';
import { slideBody, slideTitle } from './finder.js';
import { screenByVoice, byVoiceSaid } from './narration-together.js';
import { workspaceButton, workspaceHeader, workspaceSelect } from './narration-workspace.js';
import { ELEVENLABS_LANGS, langName, liveLangNote, parseVoiceQuery, voiceMatches } from './narration.js';
import { closeOnBackdrop, isImeKey } from './overlay.js';
import { writePref } from './prefs.js';
import { deckFetch } from './session.js';
import { thinking } from './thinking.js';
import { UNDO_CHORD } from './undo-chord.js';

/**
 * @typedef {object} PanelContext
 * @property {*} addLibraryVoice
 * @property {*} adoptBridge
 * @property {*} answered
 * @property {*} applyCharacter
 * @property {*} applyLive
 * @property {*} armDeleteVoice
 * @property {*} armRevoice
 * @property {*} autoChoice
 * @property {*} beatNow
 * @property {*} busyStops (read live: a getter)
 * @property {*} camProbe (read live: a getter)
 * @property {*} CAPTION_SIZES
 * @property {*} captions
 * @property {*} cardFacts
 * @property {*} cardTags
 * @property {*} changeCaptionSize
 * @property {*} changeNarrRate
 * @property {*} chapters
 * @property {*} character
 * @property {*} charProbed (read and written: a live getter/setter)
 * @property {*} chooseTrackVoice
 * @property {*} commitNarrRow
 * @property {*} confirmDeleteVoice
 * @property {*} confirmRevoice
 * @property {*} CORNER_ORDER
 * @property {*} cornerSaid
 * @property {*} cropControls
 * @property {*} debugLog
 * @property {*} deckCorner
 * @property {*} deckLang
 * @property {*} dirKey
 * @property {*} donePanel
 * @property {*} driftOf
 * @property {*} oddOf
 * @property {*} driftWhy
 * @property {*} editBase
 * @property {*} editReady
 * @property {*} engineName
 * @property {*} ENGINES_URL
 * @property {*} exportVideo
 * @property {*} facePlacing
 * @property {*} filmedOf
 * @property {*} filmRow
 * @property {*} fixAct
 * @property {*} flushScript
 * @property {*} footageEdits
 * @property {*} forEngine
 * @property {*} instance
 * @property {*} isMine
 * @property {*} knownOf
 * @property {*} knownTracks (read live: a getter)
 * @property {*} langDefaulted (read and written: a live getter/setter)
 * @property {*} libArmed (read and written: a live getter/setter)
 * @property {*} libLang (read live: a getter)
 * @property {*} LIBRARY_URL
 * @property {*} libResult (read and written: a live getter/setter)
 * @property {*} libSearch (read and written: a live getter/setter)
 * @property {*} lipsFact
 * @property {*} lipsRow
 * @property {*} lipsStale
 * @property {*} LIVE_TRACK
 * @property {*} liveCaveat (read live: a getter)
 * @property {*} liveCfg (read live: a getter)
 * @property {*} liveDraft (read and written: a live getter/setter)
 * @property {*} liveEngine (read live: a getter)
 * @property {*} liveFound (read live: a getter)
 * @property {*} liveLang (read live: a getter)
 * @property {*} liveMenu (read and written: a live getter/setter)
 * @property {*} liveModel (read live: a getter)
 * @property {*} livePing (read and written: a live getter/setter)
 * @property {*} liveStylable (read live: a getter)
 * @property {*} liveVoices (read live: a getter)
 * @property {*} manifestFlavor
 * @property {*} micUnavailable (read live: a getter)
 * @property {*} missingTrackVoice
 * @property {*} MODEL_ENGINES
 * @property {*} narrating (read live: a getter)
 * @property {*} narrBack
 * @property {*} narrCardOf (read and written: a live getter/setter)
 * @property {*} narrConfirm (read and written: a live getter/setter)
 * @property {*} narrDelete (read and written: a live getter/setter)
 * @property {*} narrEl (read and written: a live getter/setter)
 * @property {*} narrExpanded
 * @property {*} narrFilter (read and written: a live getter/setter)
 * @property {*} narrFilterFocus (read and written: a live getter/setter)
 * @property {*} narrKnown
 * @property {*} narrLand (read and written: a live getter/setter)
 * @property {*} narrPaused (read live: a getter)
 * @property {*} narrRate (read live: a getter)
 * @property {*} narrReturn (read and written: a live getter/setter)
 * @property {*} narrRows (read and written: a live getter/setter)
 * @property {*} narrSel (read and written: a live getter/setter)
 * @property {*} narrSet (read and written: a live getter/setter)
 * @property {*} narrSets
 * @property {*} narrView (read and written: a live getter/setter)
 * @property {*} narrVoiceChoice (read and written: a live getter/setter)
 * @property {*} notesText
 * @property {*} nowSaid
 * @property {*} ON_SCREEN
 * @property {*} onBrowser
 * @property {*} onScreen
 * @property {*} onScreenRows
 * @property {*} openFacePlacement
 * @property {*} openLibrary
 * @property {*} openMicRecorder (read live: a getter)
 * @property {*} openVoiceCard
 * @property {*} openWriting
 * @property {*} persistNarr
 * @property {*} PING_URL
 * @property {*} picking
 * @property {*} placementEdits
 * @property {*} PREVIEW_DEFAULT
 * @property {*} previewAudio (read and written: a live getter/setter)
 * @property {*} previewBack (read and written: a live getter/setter)
 * @property {*} previewClip
 * @property {*} previewOf (read live: a getter)
 * @property {*} previewSlide
 * @property {*} previewText (read and written: a live getter/setter)
 * @property {*} probeLive
 * @property {*} rangePicker
 * @property {*} readFaceTrack
 * @property {*} realignTrack (read live: a getter)
 * @property {*} refreshWritePreview
 * @property {*} rememberTracks
 * @property {*} removePlaceHandle
 * @property {*} resizeWorkspace
 * @property {*} revoiceWhy
 * @property {*} root
 * @property {*} rosterHasLangs
 * @property {*} saveFace
 * @property {*} saveLiveRow
 * @property {*} saveTrackVoice
 * @property {*} SCREEN_SAID
 * @property {*} scriptEdits
 * @property {*} selectNarrRow
 * @property {*} showFaceKey
 * @property {*} showMyFace (read and written: a live getter/setter)
 * @property {*} showRecordedBeat
 * @property {*} sizeSaid
 * @property {*} slidesSaid
 * @property {*} stopBeat
 * @property {*} stopBusyRows
 * @property {*} stopNarration
 * @property {*} studio
 * @property {*} switchWorkspace
 * @property {*} syncCamera
 * @property {*} tagEls
 * @property {*} toast
 * @property {*} toggleCaptions
 * @property {*} toneCut
 * @property {*} toneStyle
 * @property {*} useVoice
 * @property {*} voiceChars
 * @property {*} voiceLine
 * @property {*} voiceName
 * @property {*} VOICES_INSTALL_URL
 * @property {*} voiceTail
 * @property {*} workspaceDock
 * @property {*} workspacePresenter
 * @property {*} workspaceRecordMenu
 * @property {*} workspaceScript
 * @property {*} workspaceTab (read and written: a live getter/setter)
 * @property {*} workspaceVoice
 */

/** @param {PanelContext} nx */
export function createPanel(nx) {
  const {
    CAPTION_SIZES, CORNER_ORDER, ENGINES_URL, LIBRARY_URL, LIVE_TRACK, MODEL_ENGINES, ON_SCREEN,
    PING_URL, PREVIEW_DEFAULT, SCREEN_SAID, VOICES_INSTALL_URL, addLibraryVoice, adoptBridge,
    answered, applyCharacter, applyLive, armDeleteVoice, armRevoice, autoChoice, beatNow, captions,
    cardFacts, cardTags, changeCaptionSize, changeNarrRate, chapters, character, chooseTrackVoice,
    commitNarrRow, confirmDeleteVoice, confirmRevoice, cornerSaid, cropControls, debugLog,
    deckCorner, deckLang, dirKey, donePanel, driftOf, oddOf, driftWhy, editBase, editReady, engineName,
    exportVideo, facePlacing, filmRow, filmedOf, fixAct, flushScript, footageEdits, forEngine,
    instance, isMine, knownOf, lipsFact, lipsRow, lipsStale, manifestFlavor, missingTrackVoice,
    narrBack, narrExpanded, narrKnown, narrSets, notesText, nowSaid, onBrowser, onScreen,
    onScreenRows, openFacePlacement, openLibrary, openVoiceCard, openWriting, persistNarr,
    placementEdits, previewClip, previewSlide, probeLive, rangePicker, readFaceTrack,
    refreshWritePreview, rememberTracks, removePlaceHandle, resizeWorkspace, revoiceWhy, root,
    rosterHasLangs, saveFace, saveLiveRow, saveTrackVoice, scriptEdits, selectNarrRow, showFaceKey,
    showRecordedBeat, sizeSaid, slidesSaid, stopBeat, stopBusyRows, stopNarration, studio,
    switchWorkspace, syncCamera, tagEls, toast, toggleCaptions, toneCut, toneStyle, useVoice,
    voiceChars, voiceLine, voiceName, voiceTail, workspaceDock, workspacePresenter,
    workspaceRecordMenu, workspaceScript, workspaceVoice,
  } = nx;
  function renderNarr(view) {
    const cameFrom = nx.narrView;
    nx.picking.at(view);
    const pick = nx.picking.now;   // the voice of the deck this picker chooses for, when it is not the live one
    const who = pick ? `a voice for ${pick.name}` : 'live voice';
    const chosen = !!pick || !!nx.narrSet?.live;   // is the voice marked ✓ one the deck has chosen?
    const customTone = nx.liveCfg.tone === 'Custom' ? nx.liveCfg.style : '';
    if (cameFrom === 'face' && view !== 'face') {
      facePlacing.narrFace = null;
      character.previewFace(null);
      refreshWritePreview();
    }
    // The same view again — an answer from the server or the bridge, or a
    // toggle — keeps the row you were on: a late answer that put the
    // highlight back on the current voice would send your next → to the
    // wrong card.
    const keepSel = cameFrom === view && (view === 'tracks' || view === 'card' || view === 'face') ? nx.narrSel : -1;
    nx.narrView = view;
    nx.narrEl.classList.toggle('narr-face-previewing', view === 'face' && !!facePlacing.narrFace?.track && facePlacing.writing);
    // ARRIVING here means you are looking for something, so the box takes the
    // keyboard. Re-rendering because you typed does not re-decide that — it is
    // already true, and re-deciding would fight the ArrowDown that just left.
    if (view === 'voices' && cameFrom !== 'voices') nx.narrFilterFocus = true;
    const card = nx.narrEl.querySelector('.narr-card');
    stopBusyRows();   // a row that was waiting is about to be replaced
    card.innerHTML = '';
    if (nx.workspaceTab) {
      const { slide, totalSlides: total } = instance.state;
      const section = instance._sections[slide - 1];
      const slideName = section ? slideTitle(section, slide - 1, slideBody(section)) : '';
      const inStudio = view === 'studio' || view === 'face';
      stopBeat();
      if (view !== 'face') removePlaceHandle();
      const exportIt = exportVideo();
      const extra = nx.narrReturn ? workspaceButton('‹ ' + nx.narrReturn.said, donePanel)
        : exportIt ? workspaceButton('Export video…', () => { closeNarrPicker(); exportIt(); }) : null;
      if (extra) extra.className = 'nw-export';
      const header = workspaceHeader(card, {
        slide, total, slideName, open: nx.workspaceTab, choose: switchWorkspace,
        speaks: studio.voicesView.active() ? studio.voicesView.said() + (nx.narrSet ? '' : ' · sound off')
          : nx.narrSet ? (nx.narrSet.live ? nx.liveCfg.voice ?? 'AI voice' : voiceName(nx.narrSet)) : 'Nobody',
        onScreen: screenByVoice(instance.config?.narration) ? byVoiceSaid(instance.config.narration) : SCREEN_SAID[view === 'face' && facePlacing.narrFace?.track ? 'camera' : onScreen()] ?? 'Nobody',
        goto: (n) => instance.goto(n, 0), controls: workspaceDock.controls(donePanel), extra,
      });
      workspaceDock.wireHeader(header);
      if (inStudio) {
        nx.narrRows = [];
        const body = document.createElement('div');
        body.className = 'nw-body';
        card.append(body);
        if (nx.workspaceTab === 'Presenter') workspacePresenter(body, slide);
        else if (nx.workspaceTab === 'Voice') workspaceVoice(body, slide);
        else workspaceScript(body, slide);
        if (studio.recordMenu) workspaceRecordMenu(card, slide);
        const player = document.createElement('footer');
        player.className = 'nw-player';
        player.append(workspaceButton(nx.previewOf === slide ? 'Stop' : 'Play slide', async () => {
          if (nx.previewOf != null) stopNarration('Preview stopped');
          else await previewSlide();
          if (nx.workspaceTab) renderNarr(nx.narrView);
        }, !nx.narrSet && (studio.voicesView.active() ? 'Sound is off: Sound on, beside this button' : 'Choose who speaks first')));
        // A deck with voices arrives with sound on (SPEC DIALOGUE): this is
        // where it is turned off, saved as `off`, which gives ⎵ back to
        // advancing; and on again.
        if (studio.voicesView.active()) {
          player.append(workspaceButton(nx.narrSet ? 'Sound off' : 'Sound on', () => {
            if (nx.narrSet) {
              const spoke = nx.narrating || nx.narrPaused;
              nx.narrSet = null;
              if (spoke) stopNarration('🔇 sound off · ⎵ advances the deck');
              else toast('🔇 sound off · ⎵ advances the deck');
            } else {
              nx.narrSet = LIVE_TRACK;
              toast('🔊 sound on · ⎵ plays the narration');
            }
            syncCamera();
            persistNarr();
            renderNarr(nx.narrView);
          }));
        }
        const record = workspaceButton('Record', () => {
          studio.recordMenu = !studio.recordMenu;
          if (studio.recordMenu) nx.camProbe().then(() => { if (nx.narrEl && studio.recordMenu && nx.workspaceTab) renderNarr(nx.narrView); });
          renderNarr(nx.narrView);
        });
        record.className = 'nw-record-button';
        record.setAttribute('aria-expanded', String(studio.recordMenu));
        player.append(record, Object.assign(document.createElement('span'), { className: 'nw-gap' }));
        // in a deck with voices the captions can name who speaks (`narration.labels`): written into the deck
        const names = studio.voicesView.active() && !studio.voicesView.labelsWhy()
          ? [['names', studio.voicesView.labels() ? '✓ Name the speaker' : 'Name the speaker']] : [];
        player.append(workspaceSelect('Captions', [['off', 'Captions off'], ...CAPTION_SIZES.map(([name], i) => [String(i), 'Captions ' + name]), ...names],
          captions.isOn() ? String(captions.sizeIndex()) : 'off', (v) => {
            if (v === 'names') {
              studio.voicesView.setLabels(!studio.voicesView.labels()).then(() => { if (nx.narrEl && nx.workspaceTab) renderNarr(nx.narrView); });
              return;
            }
            if (captions.isOn() !== (v !== 'off')) toggleCaptions();
            if (v !== 'off') changeCaptionSize(Number(v) - captions.sizeIndex());
            renderNarr(nx.narrView);
          }));
        player.append(workspaceSelect('Speed', [...new Set([0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, nx.narrRate])].sort((a,b) => a-b).map((v) => [String(v), v + '×']),
          String(nx.narrRate), (v) => { changeNarrRate(Number(v) - nx.narrRate); renderNarr(nx.narrView); }));
        card.append(player);
        return;
      }
      const back = workspaceButton('‹ Back', () => switchWorkspace(nx.workspaceTab));
      back.className = 'nw-back';
      card.append(back);
    }
    const head = document.createElement('div');
    head.className = 'narr-head';
    card.appendChild(head);
    nx.narrRows = [];
    if (view === 'tracks') {
      // ONE panel, two questions: WHO SPEAKS and WHO IS ON SCREEN. The first
      // used to be asked as how a voice arrives (recorded, live) before whose
      // it is, behind an "Add a voice" door with three more doors in it; the
      // second lived in three places under three names (Character, your face,
      // Solo). Now a voice is yours or an AI's, and whether it is saved with
      // the deck or needs a connection is a line under its name, with the
      // button that takes it from one to the other. A row that has a fix
      // carries it as a named button; the › at its right opens its card (→
      // too), and the row itself selects (⏎, a click).
      head.textContent = `narration · slide ${instance.state.slide}`;
      // opened from the export card: the way back to it, as it was left, at
      // the top, where it is still in sight after both answers in a tall panel
      if (nx.narrReturn) nx.narrRows.push({ text: `‹ ${nx.narrReturn.said}`, flavor: 'Esc', back: true, commit: donePanel });
      card.appendChild(Object.assign(document.createElement('div'), {
        className: 'narr-now', textContent: `speaking now: ${nowSaid()}`,
      }));
      // recordings that are only in the wrong place (#916): the deck was
      // reordered outside the slide ops, and the server read from each one's
      // words which slide it belongs to — offered, never done unasked
      for (const d of narrKnown.values()) {
        if (!d.realign?.moves?.length) continue;
        nx.narrRows.push({
          text: `↔ ${d.realign.said} — move them?`,
          flavor: `${d.dir}/ · ${UNDO_CHORD} puts them back`,
          commit: () => nx.realignTrack(d.dir),
        });
      }
      // SILENT first, and checked on a deck nobody has chosen for. It is the
      // state the deck arrives in, so it reads as the top of a list of
      // choices rather than an escape hatch at the bottom of one — and it is
      // the row that hands ⎵ back to the deck (see voiceInPlay).
      const WHO = 'who speaks';
      nx.narrRows.push({
        group: WHO,
        voice: true,
        text: 'Nobody',
        sub: { text: 'the deck is silent' },
        status: { text: narrSets.length || nx.liveFound ? '⎵ advances the deck' : '' },
        cur: !nx.narrSet,
        commit: () => {
          const spoke = nx.narrating || nx.narrPaused;
          nx.narrSet = null;
          syncCamera();
          persistNarr();
          answered();
          // stopNarration toasts and resets the character; with nothing
          // playing there is nothing to stop, so the row says so itself
          if (spoke) stopNarration('🔇 narration off');
          else toast('🔇 narration off');
        },
      });
      const trackRow = (t) => ({
        group: WHO,
        how: 'recorded',
        voice: true,
        text: voiceName(t),
        tags: [isMine(t) ? 'mine' : 'ai'],
        sub: voiceLine(t),
        acts: [fixAct(t)].filter(Boolean),
        cur: t === nx.narrSet,
        commit: () => useVoice(t),
        manage: () => openVoiceCard(t),
      });
      // Your own voice first, and there before it exists: the row is where
      // it gets recorded, which is what "Add a voice" used to be a door to.
      const mine = narrSets.filter((t) => isMine(t));
      for (const t of mine) {
        const voice = trackRow(t);
        voice.acts.push({ text: 'Record myself…', run: () => {
          closeNarrPicker();
          nx.openMicRecorder({ dir: dirKey(t.dir), label: t.label });
        } });
        nx.narrRows.push(voice);
        const count = filmedOf(t).length;
        if (count) {
          const k = knownOf(t);
          nx.narrRows.push({ group: WHO, sub: true, text: 'My face…',
            flavor: [nx.showMyFace ? 'shown with my voice' : 'hidden', `${count} slide${count === 1 ? '' : 's'} filmed`,
              k.faceKey ? 'green screen keyed out' : 'room background', `${k.faceZoom ?? 1}× in the corner`].join(' · '),
            commit: () => openFacePlacement('tracks', 'slide', t),
          });
        }
      }
      if (!mine.length) {
        const record = () => {
          const why = nx.micUnavailable();
          if (why) return toast(why, TOAST.read);
          closeNarrPicker();
          nx.openMicRecorder();
        };
        nx.narrRows.push({
          group: WHO,
          me: true,
          voice: true,
          text: 'Myself',
          tags: ['mine'],
          sub: { text: nx.micUnavailable() || 'not recorded yet · read the script into your microphone' },
          acts: [{ text: 'Record myself…', run: record }],
          commit: record,
        });
      }
      narrSets.filter((t) => !isMine(t)).forEach((t) => nx.narrRows.push(trackRow(t)));
      // The AI voice that is not saved: generated as you present. It is a
      // voice like the others; what sets it apart is said under its name
      // (needs a connection) with the button that ends it (Save with the
      // deck). Before a bridge has said what it speaks, its name would be a
      // guess, so the row says what it is and picking it goes to the roster.
      const named = !!(nx.liveEngine || nx.narrSet?.live || onBrowser());
      const save = saveLiveRow();
      nx.narrRows.push({
        group: WHO,
        how: 'live',
        voice: true,
        text: named ? nx.liveCfg.voice : 'An AI voice',
        tags: ['ai'],
        sub: { text: nx.liveEngine ? `${engineName(nx.liveEngine)}${onBrowser() ? '' : liveLangNote(nx.liveLang, deckLang())} · needs a connection while you present`
          : onBrowser() ? "the browser's own voice · no voice service running" : 'not connected yet · choose a voice' },
        acts: [
          { text: named ? 'Change…' : 'Choose…', run: () => renderNarr('voices') },
          // offered where it can be done; the card says why where it cannot
          ...(save.blocked ? [] : [{ text: 'Save with the deck', run: save.commit }]),
        ],
        cur: !!nx.narrSet?.live,
        commit: () => (named ? useVoice(LIVE_TRACK) : renderNarr('voices')),
        manage: () => openVoiceCard(LIVE_TRACK),
      });
      // The filmed presenter belongs to their voice. Other narrators have their own list.
      if (!character.camera) onScreenRows();
      // Hear and see the two answers together, on the slide in front of you
      nx.narrRows.push({
        text: `▶ Preview slide ${instance.state.slide}`,
        flavor: nx.narrSet ? 'as the audience gets it: the voice, and who is on screen · stops at the end of the slide' : '',
        blocked: nx.narrSet ? null : 'choose who speaks first',
        commit: () => (nx.narrSet ? previewSlide() : toast('choose who speaks first', TOAST.normal)),
      });
      // …and the way on, where a video can be made: it carries these two answers
      const exportIt = exportVideo();
      if (exportIt && !nx.narrReturn) {
        nx.narrRows.push({
          text: 'Export video…',
          flavor: 'with this narrator',
          commit: () => { closeNarrPicker(); exportIt(); },
        });
      }
      const OPTIONS = 'options';
      // The two knobs that used to be keys and nothing else. They stay keys —
      // C and < / > still work — but a panel that claims to hold everything
      // about the voice cannot leave them out of it. Drawn as the controls
      // they are: a switch, and a stepper that ← → turn.
      nx.narrRows.push({
        group: OPTIONS,
        text: 'Captions',
        flavor: 'the words on screen as they are spoken · C',
        switch: captions.isOn(),
        commit: () => { toggleCaptions(); renderNarr('tracks'); },
      });
      if (captions.isOn()) {
        // only while there are captions to size: a control for something
        // switched off is a question with no answer on screen
        const size = (d) => { changeCaptionSize(d); renderNarr('tracks'); };
        nx.narrRows.push({
          group: OPTIONS,
          text: 'Caption size',
          flavor: '← smaller · → larger',
          sub: true,
          stepper: { value: CAPTION_SIZES[captions.sizeIndex()][0], less: () => size(-1), more: () => size(1) },
          commit: () => size(captions.sizeIndex() === CAPTION_SIZES.length - 1 ? -captions.sizeIndex() : 1),
        });
      }
      const speed = (d) => { changeNarrRate(d); renderNarr('tracks'); };
      nx.narrRows.push({
        group: OPTIONS,
        text: 'Speed',
        flavor: '< slower · > faster',
        stepper: { value: `${nx.narrRate}×`, less: () => speed(-0.25), more: () => speed(0.25) },
        commit: () => speed(nx.narrRate >= 2 ? -1.75 : 0.25),
      });
      // The script the voice reads: given ElevenLabs v4's audio tags, or
      // written for the ear, or matched to the slide. It writes the deck, so it needs the edit server;
      // said in place.
      nx.narrRows.push({
        group: OPTIONS,
        text: 'Writing tools…',
        flavor: openWriting() ? 'improve the script: audio tags · write for the ear · match the slide' : '',
        blocked: openWriting() ? null : 'needs write mode — it writes the notes',
        commit: () => { const go = openWriting(); if (!go) { toast('the writing tools need write mode — they write the notes', TOAST.long); return; } closeNarrPicker(); go(); },
      });
    } else if (view === 'trackvoice' && nx.narrVoiceChoice) {
      const choice = nx.narrVoiceChoice;
      head.textContent = 'Which voice made this recording?';
      cardFacts(card, [
        ['voice', 'voice not recorded', true],
        ['choice', 'saved in the track’s manifest'],
        ...(choice.error ? [['could not set voice', choice.error, true]] : []),
      ]);
      nx.narrRows.push({ text: 'Cancel', flavor: 'Esc', commit: narrBack });
      if (!choice.voices && !choice.error) {
        nx.narrRows.push({ text: 'Loading voices…', blocked: true, commit: () => {} });
      }
      for (const picked of choice.voices ?? []) {
        nx.narrRows.push({
          text: picked.name, flavor: picked.flavor, blocked: choice.saving,
          commit: () => saveTrackVoice(choice, picked),
        });
      }
    } else if (view === 'card' && nx.narrConfirm?.line) {
      // one line of a dialogue, said again by the voice that performs it (SPEC DIALOGUE)
      const confirm = nx.narrConfirm;
      const { line } = confirm;
      head.textContent = `regenerate ${line.said} on slide ${line.slide} as ${line.name} (${line.voice})?`;
      cardTags(card, ['ai', 'recorded']);
      if (confirm.error) cardFacts(card, [['could not regenerate', confirm.error, true]]);
      nx.narrRows.push({
        text: `Regenerate ${line.said} on slide ${line.slide}`,
        busy: confirm.pending ? `saying ${line.said} again` : undefined,
        flavor: confirm.pending ? '' : `about ${line.chars.toLocaleString()} characters on ${line.engine} · ${line.alone ? 'the other lines keep their audio' : 'the slide’s other lines, not built yet, are built with it'}`,
        blocked: confirm.pending ? '' : null,
        commit: () => confirmRevoice(confirm),
      });
      nx.narrRows.push({ text: 'Cancel', flavor: 'Esc', commit: narrBack });
    } else if (view === 'card' && nx.narrConfirm) {
      // A regeneration is paid per character, so it asks once, inside the
      // card, with the figure — and Esc or Cancel leaves without spending anything.
      const confirm = nx.narrConfirm;
      const { t, slides } = confirm;
      const k = knownOf(t);
      const scope = confirm.beat ? 'beat ' + (confirm.beat.seg + 1) + ' on slide ' + slides[0] : slidesSaid(slides);
      head.textContent = `regenerate ${scope} as ${k?.voice ?? voiceName(t)}?`;
      cardTags(card, ['ai', 'recorded']);
      if (confirm.error) cardFacts(card, [['could not regenerate', confirm.error, true]]);
      nx.narrRows.push({
        text: `Regenerate ${scope}`,
        flavor: confirm.beat ? 'Only this passage is sent to the voice service. The other beat recordings are kept.' : `about ${voiceChars(slides).toLocaleString()} characters on ${k?.engine ? engineName(k.engine) : 'its engine'} · only ${slides.length === 1 ? 'that slide is' : 'those slides are'} replaced`,
        blocked: confirm.pending,
        commit: () => confirmRevoice(confirm),
      });
      nx.narrRows.push({
        text: 'Cancel',
        flavor: 'Esc',
        commit: () => { nx.narrConfirm = null; nx.narrSel = 0; renderNarr('card'); },
      });
    } else if (view === 'card' && nx.narrDelete) {
      // Deleting cannot be taken back, so it asks once, inside the card, with
      // what goes: Esc or Cancel leaves the files where they are.
      const del = nx.narrDelete;
      const where = `${dirKey(del.t.dir)}/`;
      head.textContent = `delete ${voiceName(del.t)}?`;
      cardTags(card, [isMine(del.t) ? 'mine' : 'ai', 'recorded']);
      cardFacts(card, [
        ['folder', where],
        del.files != null ? ['deletes', `${del.files} file${del.files === 1 ? '' : 's'} (${sizeSaid(del.bytes)}): every take, beat, footage and lip-sync file in it`] : null,
        ['deck', 'stops listing this voice'],
        ['undo', 'none for the files: they are deleted from the disk, not moved to the trash', true],
        del.error ? ['could not delete', del.error, true] : null,
      ].filter(Boolean));
      nx.narrRows.push({
        text: del.files != null ? `Delete ${del.files} file${del.files === 1 ? '' : 's'}` : 'Delete',
        flavor: del.error ? '' : `removes ${where} from the disk`,
        blocked: del.pending ? 'working…' : null,
        commit: () => confirmDeleteVoice(del),
      });
      nx.narrRows.push({
        text: 'Cancel',
        flavor: 'Esc',
        commit: () => { nx.narrDelete = null; nx.narrSel = 0; renderNarr('card'); },
      });
    } else if (view === 'card' && nx.narrCardOf === LIVE_TRACK) {
      head.textContent = nx.liveEngine || onBrowser() ? nx.liveCfg.voice : 'live voice';
      cardTags(card, ['ai', 'live']);
      cardFacts(card, [
        ['made with', nx.liveEngine ? `${engineName(nx.liveEngine)}, voice “${nx.liveCfg.voice}”`
          : onBrowser() ? "the browser's own voice" : 'no voice service has answered yet'],
        ['saved', 'not yet: it is generated each time you present'],
        ['needs', 'a connection to the voice service while you present'],
        ...(nx.narrSet?.live ? [['playing', 'this is the voice the deck plays']] : []),
      ]);
      nx.narrRows.push({
        text: 'Change voice…',
        flavor: nx.liveEngine ? nx.liveCfg.voice : 'pick an engine and a voice',
        commit: () => renderNarr('voices'),
      });
      if (nx.liveEngine && nx.liveStylable) {
        nx.narrRows.push({
          text: 'Change tone…',
          flavor: customTone || nx.liveCfg.tone,
          ellipsizeFlavor: !!customTone,
          title: customTone,
          commit: () => { nx.liveDraft = nx.liveCfg.voice; renderNarr('tones'); },
        });
      }
      nx.narrRows.push(saveLiveRow());
      voiceTail(LIVE_TRACK);
    } else if (view === 'card' && nx.narrCardOf) {
      const t = nx.narrCardOf;
      const k = knownOf(t);
      const mine = isMine(t);
      const drift = driftOf(t);
      const slides = drift.map((d) => d.slide);
      head.textContent = voiceName(t);
      cardTags(card, [mine ? 'mine' : 'ai', 'recorded']);
      const n = k?.slides?.length ?? k?.files;
      cardFacts(card, [
        ['made with', mine ? 'your microphone'
          : k?.engine ? `${engineName(k.engine)}${k.voice ? `, voice “${k.voice}”` : ''}`
            : t.manifest ? 'hosted elsewhere' : 'not recorded in the track'],
        ...(missingTrackVoice(k) ? [['voice', 'voice not recorded', true]] : []),
        ['saved in', t.manifest ? 'hosted, not in the deck folder' : `${dirKey(t.dir)}/, beside the deck`],
        ...(t.manifest ? [['signature', manifestFlavor(t)]] : []),
        ...(n != null ? [['covers', `${n} slide${n === 1 ? '' : 's'}`]] : []),
        drift.length
          ? ['out of date', `${slidesSaid(slides)}: ${driftWhy(t, drift)}`, true]
          : k ? ['freshness', 'up to date with the notes'] : null,
        lipsFact(t),
        ...(t === nx.narrSet ? [['playing', 'this is the voice the deck plays']] : []),
      ].filter(Boolean));
      // The fix, first, and only when there is one to make
      if (drift.length && mine) {
        nx.narrRows.push({
          text: `Re-record ${slidesSaid(slides)}`,
          flavor: 'only the slides that changed',
          blocked: nx.micUnavailable() || null,
          commit: () => {
            const why = nx.micUnavailable();
            if (why) return toast(why, TOAST.read);
            closeNarrPicker();
            nx.openMicRecorder({ dir: dirKey(t.dir), label: t.label, only: slides });
          },
        });
      } else if (drift.length) {
        const why = revoiceWhy(t);
        nx.narrRows.push({
          text: `Regenerate ${slidesSaid(slides)}`,
          flavor: why ? '' : missingTrackVoice(k) ? 'choose the track’s voice first'
            : `~${voiceChars(slides).toLocaleString()} characters · the same voice and style`,
          blocked: why,
          commit: () => (why ? toast(why, TOAST.read) : armRevoice(t, slides)),
        });
      }
      // Each clip that is not the length its words run, played from where it
      // starts: hearing it is the whole check (#1005)
      for (const o of oddOf(t).slice(0, 8)) {
        nx.narrRows.push({
          text: `Listen to slide ${o.slide}${o.beat ? `, beat ${o.beat}` : ''}`,
          flavor: `${o.seconds.toFixed(1)} s where its words run about ${o.expected.toFixed(1)} s · a phrase may be ${o.seconds > o.expected ? 'repeated' : 'missing'}`,
          commit: () => {
            instance.goto(o.slide, Math.max(0, o.beat - 1));
            useVoice(t, { play: true });
          },
        });
      }
      if (missingTrackVoice(k)) {
        nx.narrRows.push({
          text: 'Set the track’s voice…',
          flavor: 'saves the voice in the manifest without generating audio',
          commit: () => chooseTrackVoice(t),
        });
      }
      // …and the lip-sync's, which costs nothing but time: Rhubarb, here (#1244)
      if (lipsStale(t)) nx.narrRows.push(lipsRow(t));
      if (mine) {
        nx.narrRows.push({
          text: 'Record other slides…',
          flavor: 'the whole deck, a range, or this slide',
          commit: () => {
            const why = nx.micUnavailable();
            if (why) return toast(why, TOAST.read);
            closeNarrPicker();
            nx.openMicRecorder({ dir: dirKey(t.dir), label: t.label });
          },
        });
      } else if (!t.manifest && rangePicker) {
        const why = revoiceWhy(t);
        nx.narrRows.push({
          text: 'Regenerate other slides…',
          flavor: why ? '' : 'pick a range',
          blocked: why,
          commit: () => (why ? toast(why, TOAST.read) : rangePicker.open({
            title: 'regenerate which slides?',
            total: instance.state.totalSlides, slide: instance.state.slide, chapters: chapters(),
            current: null,
            onPick: (range) => {
              const m = /^(\d+)(?:-(\d+))?$/.exec(range ?? '');
              const from = m ? Number(m[1]) : 1;
              const to = m ? Number(m[2] ?? m[1]) : instance.state.totalSlides;
              const picked = [];
              for (let sl = from; sl <= to; sl++) if (notesText(sl)) picked.push(sl);
              if (picked.length && nx.narrEl) armRevoice(t, picked);
            },
          })),
        });
      }
      voiceTail(t);
      // the last row, and never the first one selected: it asks before it deletes
      // only where it can be done: a deck opened without its edit server has no files to delete
      if (!t.manifest && editBase() != null) {
        nx.narrRows.push({
          text: 'Delete this voice…',
          flavor: `removes ${dirKey(t.dir)}/ from the disk`,
          commit: () => armDeleteVoice(t),
        });
      }
    } else if (view === 'face' && facePlacing.narrFace) {
      // Where… (FACE_LAYOUT): where whoever is on screen shows. A slide's own
      // place is written to its data-face; the default corner, for every slide
      // without one, to the deck's config. Nothing is filmed again: it only
      // says how what you already have is shown. The deck previews the draft
      // as you change it, under the panel.
      const draft = facePlacing.narrFace;
      const { slide, scope, from } = draft;
      const isDefault = scope === 'deck';
      const now = onScreen();
      const filmed = filmedOf(draft.track);
      const whom = now === 'cartoon' ? 'the character' : now === 'head' ? 'the talking head' : now === 'camera' ? 'my camera' : 'the narrator';
      head.textContent = isDefault ? `where ${whom} shows · the default corner` : `where ${whom} shows · slide ${slide}`;
      if (draft.track) head.textContent = 'My face';
      character.previewFace(draft);
      refreshWritePreview();
      const change = (values) => {
        draft.placed = true;
        if (values.kind && draft.kind !== values.kind && !draft.explicitZoom) {
          draft.zoom = values.kind === 'corner' ? draft.cornerZoom : 1;
        }
        Object.assign(draft, values);
        renderNarr('face');
      };
      const sketch = Object.assign(document.createElement('div'), { className: 'narr-face-sketch' });
      sketch.setAttribute('role', 'group');
      sketch.setAttribute('aria-label', 'Slide placement preview');
      const previewButton = (label, className, selected, choose) => {
        const button = Object.assign(document.createElement('button'), { type: 'button', className, textContent: label });
        button.setAttribute('aria-pressed', String(selected));
        button.addEventListener('click', () => {
          choose();
          nx.narrEl?.querySelector(`button[aria-label="${button.getAttribute('aria-label')}"]`)?.focus();
        });
        return button;
      };
      const picked = autoChoice(card, draft);
      for (const at of CORNER_ORDER) {
        const corner = previewButton('', `narr-face-dot narr-face-at-${at}`,
          (picked ?? draft).kind === 'corner' && (picked ?? draft).at === at, () => change({ kind: 'corner', at }));
        corner.setAttribute('aria-label', cornerSaid(at));
        sketch.appendChild(corner);
      }
      if (draft.kind === 'full' || draft.kind === 'overlay') {
        const full = Object.assign(document.createElement('span'), {
          className: 'narr-face-full-preview', textContent: `${draft.zoom}×`,
        });
        full.style.setProperty('--preview-size', `${32 + 18 * draft.zoom}px`);
        sketch.appendChild(full);
      }
      card.appendChild(sketch);
      cardFacts(card, [
        ...(draft.track ? [['footage', filmed.includes(slide) ? 'filmed with this slide' : 'preview from slide ' + filmed[0]]] : []),
        ...(draft.byBeat ? [['now', 'it changes beat by beat; saving sets one place for the whole slide', true]] : []),
        ['saved', isDefault ? 'in the deck: every slide without a place of its own uses it'
          : 'in the deck, slide by slide · nothing is filmed or recorded again'],
        ...(character.solo ? [['but', 'the narrator fills the screen on every slide now, so a slide\'s own place waits', true]] : []),
      ]);
      if (draft.track) {
        const current = draft.cornerZoom;
        const toggleKey = async () => {
          if (draft.sampling) return;
          if (draft.faceKey) draft.faceKey = null;
          else {
            draft.sampling = true;
            try {
              const url = editBase() + `${EDIT_ROUTES.getNarrationFaceKey.path}?dir=` + encodeURIComponent(draft.track.dir)
                + '&crop=' + encodeURIComponent(JSON.stringify(draft.faceCrop));
              const response = await deckFetch(url);
              const result = await response.json();
              if (!response.ok || !result.ok) throw new Error(result.error || 'Could not sample the footage.');
              draft.faceKey = result.key;
            } catch (e) { if (facePlacing.narrFace === draft) toast(e.message, TOAST.sentence); }
            finally { draft.sampling = false; }
          }
          if (facePlacing.narrFace === draft && nx.narrEl) renderNarr('face');
        };
        const blocked = editBase() == null ? 'open the deck in write mode to change the recording' : null;
        nx.narrRows.push({ group: 'on every slide', text: 'Show my face', switch: nx.showMyFace, commit: () => {
          nx.showMyFace = !nx.showMyFace;
          writePref(showFaceKey, nx.showMyFace ? null : 'off');
          syncCamera();
          if (nx.narrating) showRecordedBeat();
          renderNarr('face');
        } });
        nx.narrRows.push({ group: 'on every slide', text: 'Green screen', switch: !!draft.faceKey, blocked,
          flavor: draft.faceKey ? 'keyed out' : 'sample from the footage', commit: toggleKey });
        if (draft.faceKey) nx.narrRows.push({ group: 'on every slide', text: 'Suppress colour spill', switch: draft.faceSpill, blocked,
          commit: () => { draft.faceSpill = !draft.faceSpill; renderNarr('face'); } });
        cropControls(card, draft.faceCrop, (crop) => {
          draft.faceCrop = crop;
          character.previewFace(draft);
          refreshWritePreview();
        });
        const size = (n) => {
          draft.cornerZoom = Math.min(FACE_ZOOM_MAX, Math.max(FACE_ZOOM_MIN, n));
          if (draft.kind === 'corner' && !draft.explicitZoom) draft.zoom = draft.cornerZoom;
          renderNarr('face');
        };
        nx.narrRows.push({ group: 'on every slide', text: 'Size in the corner', blocked,
          stepper: { value: current + '×', less: () => size(current - 0.25), more: () => size(current + 0.25) },
          commit: () => size(current === FACE_ZOOM_MAX ? FACE_ZOOM_MIN : current + 0.25) });
      }
      // Fill the screen, on every slide: what Solo was. A choice of this
      // browser, not of the deck, so it is a switch and saves nothing.
      if (!draft.track) nx.narrRows.push({
        group: 'on every slide',
        text: 'Fill the screen',
        flavor: 'the slides step aside for the narrator · in this browser, nothing is saved',
        switch: character.solo,
        commit: () => { character.setSolo(!character.solo); renderNarr('face'); },
      });
      if (!draft.track) nx.narrRows.push({
        group: 'on every slide',
        text: isDefault ? `A place for slide ${slide}…` : 'Default corner…',
        flavor: isDefault ? 'a place of its own for this slide' : `now: the ${cornerSaid(deckCorner())} corner, wherever a slide has no place of its own`,
        commit: () => openFacePlacement(from, isDefault ? 'slide' : 'deck'),
      });
      const blocked = editBase() == null ? 'needs write mode — it writes the deck' : null;
      const save = (slides, face, placement = true) => () => (blocked ? toast(blocked, TOAST.long) : saveFace(slides, face, placement));
      nx.narrRows.push({ text: 'Place automatically', cur: draft.kind === 'auto', commit: () => change({ kind: 'auto' }) });
      if (!isDefault) {
        const WHERE = `on slide ${slide}`;
        nx.narrRows.push({ group: WHERE, text: 'In the corner', cur: draft.kind === 'corner', commit: () => change({ kind: 'corner' }) });
        nx.narrRows.push({ group: WHERE, text: 'Full screen', flavor: 'the slide steps aside', cur: draft.kind === 'full', commit: () => change({ kind: 'full' }) });
        nx.narrRows.push({ group: WHERE, text: 'Over the slide', flavor: 'keep the whole slide behind the presenter',
          cur: draft.kind === 'overlay', commit: () => change({ kind: 'overlay' }) });
        if (draft.kind === 'overlay' || draft.kind === 'full' || (draft.kind === 'corner' && (draft.track || now === 'cartoon'))) {
          const zoom = (delta) => change({ zoom: Math.min(FACE_ZOOM_MAX, Math.max(FACE_ZOOM_MIN, draft.zoom + delta)), explicitZoom: true });
          const presets = Object.assign(document.createElement('div'), { className: 'narr-face-presets' });
          presets.setAttribute('role', 'group');
          presets.setAttribute('aria-label', 'Face zoom presets');
          for (const scale of [0.5, 0.75, 1, 1.5, 2, 3, FACE_ZOOM_MAX]) {
            const label = `${scale}×`;
            const preset = previewButton(label, '', draft.zoom === scale, () => change({ zoom: scale, explicitZoom: true }));
            preset.setAttribute('aria-label', label);
            presets.appendChild(preset);
          }
          card.appendChild(presets);
          nx.narrRows.push({
            group: WHERE, text: 'Zoom', sub: true, flavor: 'how close',
            stepper: { value: `${draft.zoom}×`, less: () => zoom(-0.25), more: () => zoom(0.25) },
            commit: () => zoom(draft.zoom >= FACE_ZOOM_MAX ? FACE_ZOOM_MIN - FACE_ZOOM_MAX : 0.25),
          });
        }
        nx.narrRows.push({ group: WHERE, text: 'Hidden', flavor: 'the voice plays on', cur: draft.kind === 'hide', commit: () => change({ kind: 'hide' }) });
      }
      nx.narrRows.push({
        text: isDefault ? 'Save as the default corner' : `Save for slide ${slide}`, blocked,
        commit: save([slide], faceValue(draft.kind === 'corner' && !draft.explicitZoom ? { ...draft, zoom: 1 } : draft), !draft.track || draft.placed),
      });
      if (!isDefault) {
        nx.narrRows.push({ text: 'Use the default corner on this slide', blocked, commit: save([slide], '') });
        if (filmed.length > 1) {
          nx.narrRows.push({
            text: 'Save for every filmed slide', flavor: `${filmed.length} slides`, blocked,
            commit: save(filmed, faceValue(draft.kind === 'corner' && !draft.explicitZoom ? { ...draft, zoom: 1 } : draft)),
          });
        }
      }
    } else if (view === 'charvideo') {
      head.textContent = 'a talking head of me · which portrait, made by which engine';
      const bi = character.bridgeInfo;
      for (const eng of bi?.engines?.video ?? []) {
        for (const p of (bi?.portraits?.length ? bi.portraits : ['default'])) {
          nx.narrRows.push({
            text: `${p} · ${eng}`,
            cur: character.mode === 'video' && character.engine === eng && character.portrait === p,
            commit: () => applyCharacter('video', { engine: eng, portrait: p }),
          });
        }
      }
      if (bi && 'film' in bi) nx.narrRows.push(filmRow(bi, 'a new portrait'));
    } else if (view === 'engines') {
      head.textContent = `${who} — which engine speaks`;
      // Asked fresh on every open. A presenter who just exported a key and
      // restarted the bridge must see that, not the answer from before they
      // fixed it — and the whole list is four probes on the Node side.
      if (!nx.liveMenu) {
        // A bridge that ANSWERS 404 is a different problem from one that does
        // not answer at all: it is running, it is older than this deck, and
        // telling its owner to start the thing they already started would send
        // them looking in the wrong place entirely.
        // …but only something that answers /ping as a decklight bridge is an
        // OLD bridge. A 404 from anything else is another program on the voice
        // port — telling its owner to restart decklight would send them
        // looking in exactly the wrong place.
        const isBridge = () => deckFetch(PING_URL).then((r) => (r.ok ? r.json() : null)).then((p) => p?.ok === true && !!p.engine).catch(() => false);
        deckFetch(forEngine(ENGINES_URL, nx.liveEngine))
          .then(async (r) => (r.ok ? r.json() : { stale: true, bridge: await isBridge() }))
          .then((j) => { nx.liveMenu = j?.stale ? (j.bridge ? 'stale' : 'foreign') : (j?.engines ?? []); })
          .catch(() => { nx.liveMenu = []; })
          .then(() => { if (nx.narrEl && nx.narrView === 'engines') renderNarr('engines'); });
      }
      if (!nx.liveMenu) nx.narrRows.push({ text: 'asking the bridge', busy: 'asking the bridge', cur: false, commit: () => {} });
      else if (nx.liveMenu === 'stale') {
        nx.narrRows.push({
          text: `⚡ ${nx.liveEngine ?? 'the bridge'} — and it cannot be changed from here`,
          flavor: 'this voice bridge predates the engine picker',
          blocked: 'restart it: decklight <deck>',
          cur: true,
          commit: () => {},
        });
      } else if (nx.liveMenu === 'foreign') {
        nx.narrRows.push({
          text: 'another program is answering on the voice bridge\'s port',
          flavor: 'not decklight — the bridge could not start there',
          blocked: 'stop that program, or restart decklight (it moves the bridge)',
          cur: false,
          commit: () => {},
        });
      } else if (!nx.liveMenu.length) {
        nx.narrRows.push({
          text: 'no voice bridge is answering',
          flavor: 'the engine list comes from it',
          // the deck never collects a key or a project (the menu's rule,
          // voiceover-server.mjs): it names the one command that sets the
          // voice up, in a terminal, and how to open the deck with it
          blocked: 'set one up once: decklight setup voice · then open the deck with decklight <deck.html>',
          cur: false,
          commit: () => {},
        });
      }
      // Ready engines first, then the ones that need setup — each group under
      // its own heading, so the one-line fixes stop breaking up the choice.
      (Array.isArray(nx.liveMenu) ? [...nx.liveMenu].sort((a, b) => (b.ready === true) - (a.ready === true)) : []).forEach((e) => nx.narrRows.push({
        group: e.ready ? 'ready' : 'needs setup',
        // No glyph: every row here is the same kind of thing, and the card's
        // own ✓ already marks the live one — a ⚡ beside it would say it twice.
        text: e.name,
        // Ready: the price note, which is the thing that actually decides this
        // for most people. Not ready: what is missing — never a price for
        // something that cannot speak.
        flavor: e.ready ? (e.cost ?? '') : (e.why ?? 'unavailable'),
        blocked: e.ready ? null : (e.fix ?? null),
        cur: !!e.current,
        commit: () => switchEngine(e),
      }));
    } else if (view === 'voices') {
      // A deck in another language opens on the voices that speak it: a deck
      // translated to Spanish wants a Spanish voice, and 23 English ones
      // above it is the list being unhelpful. Once per open; then it is yours.
      if (!nx.langDefaulted && rosterHasLangs()) {
        nx.langDefaulted = true;
        const dl = deckLang();
        if (dl && dl !== 'en' && !nx.narrFilter) nx.narrFilter = `lang:${dl}`;
      }
      // Parsed once, up here, because it decides the heading, the roster, and
      // whether the collapsed shelves stay collapsed.
      const terms = parseVoiceQuery(nx.narrFilter);
      const shown = terms.length
        ? nx.liveVoices.filter(([name, flavor, , langs]) => voiceMatches(name, flavor, terms, langs))
        : nx.liveVoices;
      const langTerm = terms.find((t) => t.lang !== undefined)?.lang ?? null;
      head.textContent = terms.length
        ? `${who} — ${shown.length} of ${nx.liveVoices.length} · ▶ previews`
        : `${who} — ${pick ? 'choose one' : 'pick a voice'} · ▶ previews`;
      // The engine sits ABOVE the voice and decides the whole roster, so it
      // belongs here rather than a level up: this is the screen where you
      // notice the names are not the ones you wanted. It is drawn as a BAR at
      // the top of the card (`bar`), not one more line among the voices —
      // it was one, and it got lost there. Still the first row, so ↑/↓ and ⏎
      // reach it like any other.
      nx.narrRows.push({
        bar: true,
        text: nx.liveEngine ?? 'no bridge',
        // the model where it is a real choice (eleven_v4, a Gemini model) — for
        // say, sapi and piper it is only the default VOICE, which the list below
        // already shows, and naming one voice up here would read as the pick
        flavor: MODEL_ENGINES.has(nx.liveEngine) && nx.liveModel ? nx.liveModel : '',
        cur: false,
        commit: () => renderNarr('engines'),
      });
      // A roster is ~184 names on a real Mac. The box is focused on open
      // because arriving here means you are looking for something.
      const fwrap = document.createElement('div');
      fwrap.className = 'narr-preview-row narr-filter-row';
      const filter = document.createElement('input');
      filter.className = 'narr-input narr-filter';
      filter.value = nx.narrFilter;
      filter.placeholder = 'Filter voices — try fr, or lang:fr';
      filter.setAttribute('aria-label', 'Filter voices by name or language');
      filter.addEventListener('input', () => {
        nx.narrFilter = filter.value;
        nx.narrFilterFocus = true;
        renderNarr('voices');
      });
      filter.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        if (e.key === 'Escape') {
          // Clear first, leave second: Escape on a filtered list means "show
          // me everything again" far more often than "close this".
          if (nx.narrFilter) { nx.narrFilter = ''; nx.narrFilterFocus = true; renderNarr('voices'); }
          else narrBack();
          e.preventDefault();
        } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
          // Hand the keyboard to the list. The filter stays as typed — this
          // is moving INTO the result, not dismissing the query.
          nx.narrFilterFocus = false;
          filter.blur();
          selectNarrRow(0, { scroll: true });
          e.preventDefault();
        }
        e.stopPropagation();
      });
      fwrap.appendChild(filter);
      card.appendChild(fwrap);
      // Which language — for an engine whose voices say (ElevenLabs). The
      // same `lang:` the filter takes, chosen from a list rather than typed.
      if (rosterHasLangs()) {
        nx.narrRows.push({
          text: `🌐 Language — ${langTerm ? langName(langTerm) : 'all'}`,
          flavor: langTerm && langTerm === deckLang() ? 'the deck\'s' : (deckLang() && deckLang() !== 'en' && !langTerm ? `the deck is ${langName(deckLang())}` : ''),
          toggle: true,
          commit: () => renderNarr('langs'),
        });
      }

      const wrap = document.createElement('div');
      wrap.className = 'narr-preview-row';
      const test = document.createElement('input');
      test.className = 'narr-input narr-preview-text';
      test.value = nx.previewText;
      test.placeholder = 'Preview sentence';
      test.setAttribute('aria-label', 'Preview sentence');
      test.addEventListener('input', () => { nx.previewText = test.value; });
      // onKey ignores inputs; only Escape needs wiring (back out of the view)
      test.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        if (e.key === 'Escape') { narrBack(); e.preventDefault(); }
        e.stopPropagation();
      });
      const reset = document.createElement('button');
      reset.type = 'button';
      reset.className = 'narr-prev-btn narr-reset-btn';
      reset.textContent = '↺';
      reset.title = 'restore the default sentence';
      reset.setAttribute('aria-label', 'restore the default preview sentence');
      reset.addEventListener('click', (e) => {
        e.stopPropagation();
        nx.previewText = PREVIEW_DEFAULT;
        test.value = PREVIEW_DEFAULT;
      });
      wrap.append(test, reset);
      card.appendChild(wrap);
      // The one actionable absence: a say roster with no best-tier voice is a
      // Mac whose finest voices are a free download away. The row lives ON
      // the shelf where they would appear — where somebody choosing actually
      // looks — not only in a startup line long scrolled off.
      if ((nx.liveEngine === 'say' || nx.liveEngine === 'sapi') && nx.liveCaveat && !nx.liveVoices.some(([, , g]) => g === 'best')) {
        nx.narrRows.push({
          text: nx.liveEngine === 'sapi' ? '⬇ Get natural voices — free download' : '⬇ Get Siri voices — free download',
          flavor: nx.liveEngine === 'sapi' ? 'opens Settings → Narrator' : 'opens System Settings',
          group: 'best',
          commit: () => {
            deckFetch(VOICES_INSTALL_URL, { method: 'POST' })
              .then((r) => r.json())
              .then((j) => { if (!j?.ok) throw new Error(j?.error || 'refused'); })
              .then(() => toast('System Settings opened — download a Siri voice, then restart decklight tts', TOAST.read))
              .catch(() => toast(nx.liveCaveat, TOAST.sentence));
          },
        });
      }
      // Two shelves fold to one row each: the novelty tail (robots and
      // personas) and every voice in another language. ~165 of a real Mac's
      // 184 rows — the reason "which voice is good here" was unanswerable.
      // Expanding is per-open (see narrExpanded); the toggle row is an
      // ordinary .narr-row, so selection stays in lockstep with narrRows.
      const COLLAPSIBLE = ['novelty', 'other languages'];
      const folded = new Set();
      shown.forEach(([name, flavor, group]) => {
        // A FILTER OPENS EVERY SHELF. ~165 of those 184 rows live behind the
        // two folded ones, so a match left inside a fold is a match the filter
        // failed to surface — which is the one job it has.
        if (!terms.length && group && COLLAPSIBLE.includes(group) && !narrExpanded.has(group)) {
          if (!folded.has(group)) {
            folded.add(group);
            const count = shown.filter(([, , g]) => g === group).length;
            nx.narrRows.push({
              text: `‣ ${group === 'novelty' ? 'novelty voices' : group} (${count})`,
              toggle: true,
              cur: false,
              commit: () => { narrExpanded.add(group); renderNarr('voices'); },
            });
          }
          return;
        }
        const langs = shown.find((v) => v[0] === name)?.[3];
        nx.narrRows.push({
          text: name,
          // ElevenLabs says which languages a voice speaks: "cloned · en es"
          flavor: Array.isArray(langs) && langs.length ? `${flavor ? `${flavor} · ` : ''}${langs.join(' ')}` : flavor,
          // the third element is optional and structured: a quality group the
          // engine vouches for. Engines that send pairs — every bridge before
          // this, gemini's star roster — group nothing and render as before.
          group: group ?? null,
          preview: { voice: name, style: '', prefetch: 'voices' },
          cur: chosen && nx.liveCfg.voice === name,
          // chirp and piper have no delivery-instruction channel, so there is
          // no tone to pick — committing the voice IS the whole choice
          commit: () => {
            nx.liveDraft = name;
            if (nx.liveStylable) return renderNarr('tones');
            applyLive(nx.liveEngine ?? 'plain', '');
          },
        });
      });
      if (terms.length && !shown.length) {
        nx.narrRows.push({
          text: langTerm && rosterHasLangs() ? `none of your voices speaks ${langName(langTerm)}` : 'no voice matches',
          flavor: 'Esc clears the filter · lang:fr narrows to a language',
          blocked: true,
          commit: () => {},   // a dead end, but ⏎ on it must not throw
        });
      }
      // The account's voices are mostly English; the native ones live in the
      // library. Offered below the roster, in the language chosen.
      if (nx.liveEngine === 'elevenlabs') {
        const lang = langTerm ?? (deckLang() !== 'en' ? deckLang() : null);
        nx.narrRows.push({
          text: `🔎 Find ${lang ? `${langName(lang)} ` : ''}voices in the ElevenLabs library…`,
          flavor: 'native voices other people share — hear each one free, add the one you want',
          toggle: true,
          commit: () => { openLibrary(lang); },
        });
      }
    } else if (view === 'langs') {
      head.textContent = `${who} — which language`;
      const counts = new Map();
      for (const v of nx.liveVoices) for (const c of (Array.isArray(v[3]) ? v[3] : [])) counts.set(c, (counts.get(c) ?? 0) + 1);
      const dl = deckLang();
      const cur = parseVoiceQuery(nx.narrFilter).find((t) => t.lang !== undefined)?.lang ?? null;
      const pick = (code) => {
        // the language is the filter's `lang:` term — every other word typed stays
        const rest = parseVoiceQuery(nx.narrFilter).filter((t) => t.lang === undefined).map((t) => t.any);
        nx.narrFilter = [...(code ? [`lang:${code}`] : []), ...rest].join(' ');
        renderNarr('voices');
      };
      nx.narrRows.push({ text: 'All languages', flavor: `${nx.liveVoices.length} voices`, cur: !cur, commit: () => pick(null) });
      // the deck's own language first, then what your voices speak, then the rest
      const order = [...new Set([...(dl ? [dl] : []), ...[...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a)), ...ELEVENLABS_LANGS])];
      for (const code of order) {
        const n = counts.get(code) ?? 0;
        nx.narrRows.push({
          text: `${langName(code)}${code === dl ? ' — the deck\'s' : ''}`,
          flavor: n ? `${n} of your voices` : 'none of yours yet — find some in the library',
          cur: cur === code,
          commit: () => (n ? pick(code) : openLibrary(code)),
        });
      }
    } else if (view === 'library') {
      const lang = nx.libLang;
      head.textContent = `ElevenLabs voice library${lang ? ` — ${langName(lang)}` : ''} · ▶ plays each voice's sample`;
      const swrap = document.createElement('div');
      swrap.className = 'narr-preview-row narr-filter-row';
      const box = document.createElement('input');
      box.className = 'narr-input narr-filter';
      box.value = nx.libSearch;
      box.placeholder = 'Search — narrator, warm, castilian… ⏎';
      box.setAttribute('aria-label', 'Search the ElevenLabs voice library');
      box.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        if (e.key === 'Enter') { nx.libSearch = box.value.trim(); nx.libResult = null; renderNarr('library'); e.preventDefault(); }
        else if (e.key === 'Escape') { narrBack(); e.preventDefault(); }
        else if (e.key === 'ArrowDown') { box.blur(); selectNarrRow(0, { scroll: true }); e.preventDefault(); }
        e.stopPropagation();
      });
      swrap.appendChild(box);
      card.appendChild(swrap);
      const key = `${lang ?? ''}|${nx.libSearch}`;
      if (!nx.libResult || nx.libResult.key !== key) {
        nx.libResult = { key, pending: true };
        const q = new URLSearchParams({ ...(lang ? { language: lang } : {}), ...(nx.libSearch ? { search: nx.libSearch } : {}) });
        deckFetch(forEngine(`${LIBRARY_URL}?${q}`, nx.liveEngine))
          .then(async (r) => ({ r, j: await r.json().catch(() => ({})) }))
          .then(({ r, j }) => {
            if (nx.libResult?.key !== key) return;
            nx.libResult = r.ok && j.ok ? { key, voices: j.voices ?? [] } : { key, error: j.error ?? `the bridge answered ${r.status}` };
          })
          .catch((e) => { if (nx.libResult?.key === key) nx.libResult = { key, error: `the voice bridge did not answer (${e.message ?? e})` }; })
          .then(() => { if (nx.narrEl && nx.narrView === 'library') renderNarr('library'); });
      }
      if (nx.libResult.pending) nx.narrRows.push({ text: 'asking ElevenLabs', busy: 'asking ElevenLabs', cur: false, commit: () => {} });
      else if (nx.libResult.error) nx.narrRows.push({ text: 'the library did not answer', flavor: nx.libResult.error, blocked: true, commit: () => {} });
      else if (!nx.libResult.voices.length) {
        nx.narrRows.push({ text: `no ${lang ? `${langName(lang)} ` : ''}voices${nx.libSearch ? ` for “${nx.libSearch}”` : ''}`, flavor: 'try fewer words', blocked: true, commit: () => {} });
      } else {
        const mine = new Set(nx.liveVoices.map((v) => v[0]));
        for (const v of nx.libResult.voices) {
          const armed = nx.libArmed === v.id;
          nx.narrRows.push({
            text: armed ? `⏎ again adds “${v.name}” to your ElevenLabs voices` : v.name,
            flavor: armed ? 'it uses one of your plan\'s voice slots · Esc leaves it' : (mine.has(v.name) ? `already yours · ${v.flavor}` : v.flavor),
            title: v.description,
            cur: armed,
            ...(v.preview ? { preview: { url: v.preview, voice: v.name } } : {}),
            commit: () => {
              if (mine.has(v.name)) { nx.liveDraft = v.name; return nx.liveStylable ? renderNarr('tones') : applyLive(nx.liveEngine ?? 'plain', ''); }
              if (!armed) { nx.libArmed = v.id; return renderNarr('library'); }
              addLibraryVoice(v);
            },
          });
        }
      }
    } else if (view === 'tones') {
      head.textContent = `${who} · ${nx.liveDraft ?? nx.liveCfg.voice} — pick a tone · ▶ previews`;
      TONES.forEach((t) => {
        const [label, , , group] = t;
        const styleText = toneStyle(t);
        nx.narrRows.push({
          text: label,
          group,
          preview: { voice: nx.liveDraft ?? nx.liveCfg.voice, style: styleText, prefetch: 'tones' },
          cur: chosen && nx.liveCfg.tone === label,
          commit: () => applyLive(label, styleText),
        });
      });
      const custom = nx.liveCfg.tone === 'Custom';
      nx.narrRows.push({
        text: 'Custom…',
        group: 'your own',
        flavor: customTone,
        ellipsizeFlavor: !!customTone,
        title: customTone,
        toneNote: customTone ? toneCut(customTone) : null,
        cur: chosen && custom,
        commit: () => renderNarr('custom'),
      });
    } else { // custom tone input
      head.textContent = `${who} · ${nx.liveDraft ?? nx.liveCfg.voice} — type the delivery instruction · ▶ previews`;
      const wrap = document.createElement('div');
      wrap.className = 'narr-preview-row';
      const input = document.createElement('input');
      input.className = 'narr-input';
      input.value = nx.liveCfg.style;
      input.placeholder = 'Read in a …';
      // onKey ignores events targeting inputs — commit/back live on the field
      input.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        if (e.key === 'Enter') { commitCustomTone(); e.preventDefault(); }
        else if (e.key === 'Escape') { narrBack(); e.preventDefault(); }
        e.stopPropagation();
      });
      // audition the typed instruction before committing it with Enter
      const prev = document.createElement('button');
      prev.type = 'button';
      prev.className = 'narr-prev-btn narr-reset-btn';
      prev.textContent = '▶';
      prev.title = 'preview this delivery instruction';
      prev.setAttribute('aria-label', 'preview this delivery instruction');
      prev.addEventListener('click', (e) => {
        e.stopPropagation();
        const style = input.value.trim();
        if (style) previewClip({ voice: nx.liveDraft ?? nx.liveCfg.voice, style }, prev);
      });
      wrap.append(input, prev);
      card.appendChild(wrap);
      setTimeout(() => { input.focus(); input.select(); }, 0);
      nx.narrRows = [];
      nx.narrSel = 0;
      return;
    }
    // Group separators: a labelled hairline wherever the quality group
    // changes, so "best" reads as a shelf rather than a suffix repeated down
    // the column. NOT a .narr-row and NOT in narrRows — selection walks
    // .narr-row elements in lockstep with narrRows, so a separator that
    // joined either would put the highlight on furniture.
    let lastGroup = null;
    nx.narrRows.forEach((row, i) => {
      if (row.group !== lastGroup) {
        lastGroup = row.group ?? null;
        if (row.group) {
          const sep = document.createElement('div');
          sep.className = 'narr-group';
          sep.textContent = row.group;
          // what the section means, said once beside its name (Recorded ·
          // saved with the deck, plays anywhere) rather than on every row
          if (row.hint) sep.appendChild(Object.assign(document.createElement('span'), { className: 'narr-group-hint', textContent: row.hint }));
          card.appendChild(sep);
        }
      }
      const el = document.createElement('div');
      if (row.bar) {
        // ENGINE  say · Voice 1 ………… change engine ›
        el.className = 'narr-row narr-engine-bar';
        const k = Object.assign(document.createElement('span'), { className: 'eb-k', textContent: 'engine' });
        const name = Object.assign(document.createElement('span'), { className: 'eb-name', textContent: row.text });
        const model = Object.assign(document.createElement('span'), { className: 'eb-model', textContent: row.flavor || '' });
        const go = Object.assign(document.createElement('span'), { className: 'eb-go', textContent: 'change engine ›' });
        el.title = 'the engine decides which voices exist — change it here';
        el.append(k, name, model, go);
        el.addEventListener('mouseenter', () => { nx.narrLand = null; selectNarrRow(i); });
        el.addEventListener('click', () => { selectNarrRow(i); commitNarrRow(); });
        // above the filter and the preview sentence: the first thing on the card
        card.insertBefore(el, head.nextSibling);
        return;
      }
      if (row.voice) {
        // ○ My voice [YOUR VOICE]                    [Re-record] [›]
        //   43 of 113 slides out of date
        // Three targets on one row (#919, and its redesign): the row selects
        // the voice, the named button fixes it, and › opens its card.
        el.className = 'narr-row narr-voice' + (row.cur ? ' narr-cur' : '') + (row.blocked ? ' narr-blocked' : '');
        if (row.screen) el.dataset.screen = row.screen;   // who is on screen: nobody, camera, cartoon or head
        el.setAttribute('role', 'option');
        el.setAttribute('aria-selected', String(!!row.cur));
        if (row.how) el.dataset.how = row.how;   // recorded (saved with the deck), or live (needs a connection)
        const pick = Object.assign(document.createElement('span'), { className: 'narr-pick' });
        pick.appendChild(Object.assign(document.createElement('span'), { className: 'narr-radio' }));
        const words = Object.assign(document.createElement('span'), { className: 'narr-words' });
        const name = Object.assign(document.createElement('span'), { className: 'narr-row-label' });
        name.appendChild(Object.assign(document.createElement('span'), { className: 'narr-name', textContent: row.text }));
        if (row.tags) name.append(...tagEls(row.tags));
        words.appendChild(name);
        if (row.sub?.text) {
          words.appendChild(Object.assign(document.createElement('span'), {
            className: 'narr-sub' + (row.sub.warn ? ' narr-sub-warn' : ''), textContent: row.sub.text,
          }));
        }
        pick.appendChild(words);
        el.appendChild(pick);
        const status = row.status?.text ?? '';
        if (status) el.appendChild(Object.assign(document.createElement('span'), { className: 'narr-status', textContent: status }));
        for (const a of row.acts ?? []) {
          const act = document.createElement('button');
          act.type = 'button';
          act.tabIndex = -1;   // the panel's keys reach the same thing: → opens the card, whose rows hold every one of them
          act.className = 'narr-act' + (a.warn ? ' narr-act-warn' : '');
          act.textContent = a.text;
          act.setAttribute('aria-label', `${a.text} ${row.text}`);
          act.addEventListener('click', (e) => { e.stopPropagation(); selectNarrRow(i); a.run(); });
          el.appendChild(act);
        }
        if (row.manage) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.tabIndex = -1;   // the panel's keys reach it: → on the row
          btn.className = 'narr-manage';
          btn.setAttribute('aria-label', `details for ${row.text}${row.sub?.text ? ` — ${row.sub.text}` : ''}`);
          btn.textContent = '›';
          btn.addEventListener('click', (e) => { e.stopPropagation(); selectNarrRow(i); row.manage(); });
          el.appendChild(btn);
        }
        el.addEventListener('mouseenter', () => { nx.narrLand = null; selectNarrRow(i); });
        el.addEventListener('click', () => { selectNarrRow(i); commitNarrRow(); });
        card.appendChild(el);
        return;
      }
      el.className = 'narr-row' + (row.cur ? ' narr-cur' : '')
        + (row.toggle ? ' narr-toggle' : '')
        + (row.sub === true ? ' narr-subrow' : '')
        + (row.back ? ' narr-back' : '')
        + (row.blocked || row.blocked === '' ? ' narr-blocked' : '');
      if (row.title) el.title = row.title;
      const label = document.createElement('span');
      label.className = 'narr-row-label';
      // Built as nodes, not innerHTML: a bridge's voice names and flavors are
      // somebody else's text (an ElevenLabs roster is named by whoever shared
      // the voices) — textContent escapes them by construction.
      label.textContent = row.text;
      if (row.tags) label.append(...tagEls(row.tags));
      // A row that is WAITING says so the way every wait in decklight does —
      // the ASCII `| / - \` turning, seconds after two (thinking.js) — until
      // the answer re-renders the view and stopBusyRows() ends it.
      if (row.busy) nx.busyStops.push(thinking((t) => { label.textContent = t; }, { label: row.busy }));
      if (row.flavor) {
        const flavor = document.createElement('span');
        flavor.className = 'narr-flavor';
        flavor.textContent = row.flavor;
        if (row.ellipsizeFlavor) {
          const summary = document.createElement('span');
          summary.className = 'narr-tone-summary';
          summary.append(...label.childNodes, flavor);
          label.appendChild(summary);
        } else {
          label.appendChild(flavor);
        }
      }
      if (row.toneNote) {
        label.appendChild(Object.assign(document.createElement('span'), {
          className: 'narr-flavor narr-tone-note', textContent: row.toneNote,
        }));
      }
      el.appendChild(label);
      // The fix gets its own line rather than joining the flavor: it is a
      // command to type, and a command wrapped into a sentence is a command
      // somebody mis-copies.
      if (row.blocked) {
        const fix = document.createElement('div');
        fix.className = 'narr-fix';
        fix.textContent = row.blocked;
        el.appendChild(fix);
      }
      if (row.switch !== undefined) {
        // a switch, drawn as one: on or off at a glance, ⏎ or a click flips it
        el.setAttribute('role', 'switch');
        el.setAttribute('aria-checked', String(!!row.switch));
        el.appendChild(Object.assign(document.createElement('span'), { className: 'narr-switch' + (row.switch ? ' narr-on' : '') }));
      }
      if (row.stepper) {
        // − value +: the buttons, or ← → on the row
        const box = Object.assign(document.createElement('span'), { className: 'narr-stepper' });
        const btn = (text, label, run) => {
          const b = Object.assign(document.createElement('button'), { type: 'button', tabIndex: -1, textContent: text });
          b.setAttribute('aria-label', label);
          b.addEventListener('click', (e) => { e.stopPropagation(); selectNarrRow(i); run(); });
          return b;
        };
        box.append(btn('−', `less ${row.text.toLowerCase()}`, row.stepper.less),
          Object.assign(document.createElement('span'), { className: 'narr-step-val', textContent: row.stepper.value }),
          btn('+', `more ${row.text.toLowerCase()}`, row.stepper.more));
        el.appendChild(box);
      }
      if (row.preview) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'narr-prev-btn';
        btn.textContent = '▶';
        btn.title = `preview ${row.preview.voice}`;
        btn.setAttribute('aria-label', `preview ${row.preview.voice}`);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          // a library voice's own sample, as ElevenLabs hosts it — free to play, no synthesis
          if (row.preview.url) {
            nx.previewAudio ??= new Audio();
            nx.previewAudio.src = row.preview.url;
            nx.previewAudio.play().catch(() => toast('the sample would not play', TOAST.short));
            return;
          }
          previewClip(row.preview, btn);
        });
        el.appendChild(btn);
      }
      el.addEventListener('mouseenter', () => { nx.narrLand = null; selectNarrRow(i); });
      el.addEventListener('click', () => { selectNarrRow(i); commitNarrRow(); });
      card.appendChild(el);
    });
    // Opening on the current row means opening SCROLLED to it — a saved voice
    // 90 rows down is otherwise a picker that looks like it forgot.
    const cur = nx.narrRows.findIndex((r) => r.cur);
    const land = nx.narrLand && view === 'tracks' ? nx.narrRows.findIndex(nx.narrLand) : -1;
    selectNarrRow(land >= 0 ? land : keepSel >= 0 && keepSel < nx.narrRows.length ? keepSel : Math.max(0, cur), { scroll: true });
    // Last, because selectNarrRow scrolls and a focus() before it would be
    // undone. The caret goes to the END: this input is rebuilt on every
    // keystroke, and a caret that reset to 0 would type the query backwards.
    if (nx.narrFilterFocus) {
      const box = card.querySelector('.narr-filter');
      if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
    }
  }
  /**
   * Ask the bridge to speak with a different engine.
   *
   * Remembered by THIS DECK, with its live voice (askBridge), and nowhere
   * else. `~/.config/decklight/tts.json` is what the CLI and the setup wizard
   * write, and it decides what the NEXT `decklight <deck>` starts with for
   * every deck; an experiment two minutes before a talk must not quietly
   * become every deck's default, so it is never written from here.
   *
   * A blocked engine is a dead end here on purpose (SPEC `NARRATION`): the row
   * says what is missing and where to fix it, and the fix is always something
   * you do in a terminal. A key or a project id typed into a deck — even one on
   * loopback — is a different thing from one exported in a shell, and a deck
   * under `--remote` is reachable from a phone.
   */
  async function switchEngine(e) {
    if (!e?.name) return;
    if (!e.ready) {
      return toast(e.fix ? `${e.name}: ${e.why} — ${e.fix}` : `${e.name}: ${e.why ?? 'unavailable'}`, TOAST.read);
    }
    if (e.current) return renderNarr('voices');
    try {
      // THIS tab's engine — asked for by name, switching nothing for any other
      // tab on the same bridge (askBridge says why)
      const panel = nx.narrEl;
      const pick = nx.picking.now;
      const r = await deckFetch(forEngine(PING_URL, e.name));
      const j = await r.json();
      if (!j.ok) return toast(`${e.name}: ${j.why ?? j.error}${j.fix ? ` — ${j.fix}` : ''}`, TOAST.read);
      if (!panel || panel !== nx.narrEl || pick !== nx.picking.now) return;
      // choosing for one voice of the deck: its roster, and the live voice's engine stands
      if (pick) { nx.picking.adopt(j); renderNarr('voices'); return; }
      // The roster just changed under us, so the cached /ping must not be
      // replayed — and adoptBridge re-picks the voice if the one we held is
      // not on the new engine.
      nx.livePing = Promise.resolve(adoptBridge(j));
      nx.liveMenu = null;
      debugLog('tts', `engine → ${j.engine} · ${j.model} · ${nx.liveVoices.length} voice(s)`);
      if (nx.narrSet?.live) persistNarr();
      toast(`⚡ engine: ${j.engine}${j.cost ? ` · ${j.cost}` : ''}`
        + (nx.narrSet?.live ? ' — this deck remembers it' : ' — pick a voice to keep it'), TOAST.normal);
      if (j.caveat) toast(j.caveat, TOAST.sentence);
      renderNarr('voices');
    } catch { toast(`${e.name}: the voice bridge did not answer`, TOAST.normal); }
  }
  function commitCustomTone() {
    const v = nx.narrEl?.querySelector('.narr-input')?.value.trim();
    if (v) applyLive('Custom', v);
  }
  function openNarrPicker(view, { back = null } = {}) {
    const workspace = view === 'workspace' || view === 'workspace-presenter' || view === 'workspace-voice';
    if (nx.narrEl && (view === undefined || (view === 'workspace' && nx.workspaceTab))) return donePanel(); // V toggles
    if (nx.narrEl && workspace !== !!nx.workspaceTab) closeNarrPicker();
    nx.narrReturn = back ?? nx.previewBack;
    nx.previewBack = null;
    if (!nx.narrEl) {
      nx.narrEl = document.createElement('div');
      nx.narrEl.className = 'decklight-narr';
      nx.narrEl.innerHTML = '<div class="narr-card" role="listbox" aria-label="Narration"></div>';
      closeOnBackdrop(nx.narrEl, donePanel);
      root.appendChild(nx.narrEl);
    }
    if (workspace) {
      // the slide's beats first; the two answers above them open on request
      nx.workspaceTab = view === 'workspace-presenter' ? 'Presenter' : view === 'workspace-voice' ? 'Voice' : 'Script';
      studio.recordMenu = false;
      root.classList.add('editing-narration');
      nx.narrEl.classList.add('decklight-dockable', 'decklight-narr-workspace');
      nx.narrEl.querySelector('.narr-card').setAttribute('role', 'region');
      nx.narrEl.addEventListener('click', (e) => e.stopPropagation());
      nx.narrEl.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        if (e.key !== 'Escape' || !e.target.closest('input, textarea, select')) return;
        if (nx.narrView !== 'studio' && nx.narrView !== 'face') return;
        e.preventDefault(); e.stopPropagation(); donePanel();
      });
      workspaceDock.reserveGutter();
      window.addEventListener('resize', resizeWorkspace);
      switchWorkspace(nx.workspaceTab);
      const owner = nx.narrEl;
      editReady().then(nx.knownTracks).then(async (tracks) => {
        rememberTracks(tracks);
        await Promise.all(narrSets.map(readFaceTrack));
        if (nx.narrEl !== owner) return;
        if (nx.narrView === 'studio' && !nx.narrEl.contains(document.activeElement?.closest?.('textarea'))) renderNarr('studio');
        if (nx.workspaceTab === 'Presenter' && nx.narrView === 'face') switchWorkspace('Presenter');
      });
      character.probe().then(() => { if (nx.narrEl === owner && nx.workspaceTab === 'Presenter' && nx.narrView === 'face') renderNarr('face'); });
      probeLive();
      return;
    }
    // Always the home view, even with no tracks configured. It used to skip
    // straight to the voice roster when the list was empty, which made sense
    // when the view WAS the list — but it now holds who speaks, who is on
    // screen, recording, captions and speed, and a deck with no track yet is
    // exactly the deck whose owner needs to find where a voice is recorded.
    // Two names are routes, not views. `record` (the palette's Record this
    // deck…): the card of your own voice when there is one, else the home
    // view on the row that records it. `screen` (the palette's On screen…):
    // the home view on the second question's answer.
    nx.narrLand = null;
    const route = () => {
      if (view === 'screen') { nx.narrLand = (r) => r.group === ON_SCREEN && r.cur; return 'tracks'; }
      if (view !== 'record') return view ?? 'tracks';
      const me = narrSets.find((t) => isMine(t));
      if (!me) { nx.narrLand = (r) => r.me === true; return 'tracks'; }
      nx.narrCardOf = me;
      return 'card';
    };
    nx.narrConfirm = null;
    renderNarr(route());
    // who voiced each track and which slides are out of step with the notes
    // (#850), from the server that can read their manifests; repainted only
    // if there is news, and only on the views that show it
    editReady().then(nx.knownTracks).then(async (tracks) => {
      const had = narrKnown.size;
      rememberTracks(tracks);
      await Promise.all(narrSets.map(readFaceTrack));
      syncCamera();
      if (!nx.narrEl || !(had || narrKnown.size)) return;
      if (view === 'record' && nx.narrView !== 'card' && nx.narrView !== 'tracks') return;
      if (view === 'record') renderNarr(route());
      else if (nx.narrView === 'tracks' || nx.narrView === 'card') renderNarr(nx.narrView);
    });
    // ask the bridge what it can speak, and repaint if the answer changes the
    // list under the user — but only while they are still looking at it
    probeLive().then((p) => {
      if (!p || !nx.narrEl) return;
      if (nx.narrView === 'voices' || nx.narrView === 'tracks' || (nx.narrView === 'card' && !nx.narrConfirm)) renderNarr(nx.narrView);
    });
  }
  function closeNarrPicker() {
    if (nx.workspaceTab) {
      root.classList.remove('editing-narration');
      workspaceDock.release();
      window.removeEventListener('resize', resizeWorkspace);
      nx.workspaceTab = null; studio.recordMenu = false;
      stopBeat(); removePlaceHandle();
      flushScript();
      scriptEdits.clear(); placementEdits.clear(); footageEdits.clear();
    }
    if (facePlacing.narrFace) {
      facePlacing.narrFace = null;
      character.previewFace(null);
      refreshWritePreview();
    }
    stopBusyRows();
    nx.narrEl?.remove();
    nx.narrEl = null;
    narrExpanded.clear();  // the collapsed shelves fold back for the next open
    nx.narrFilter = '';       // and the filter goes with them — same reasoning
    nx.narrFilterFocus = false;
    nx.langDefaulted = false;
    nx.libArmed = null;
    nx.charProbed = false; // next open re-probes the lipsync bridge
    nx.narrLand = null;
    nx.narrReturn = null;
    nx.narrConfirm = null; // nothing is spent behind a closed panel
    nx.narrDelete = null;
    nx.narrVoiceChoice = null;
    nx.picking.at(null);
  }

  function followWorkspace() {
    if (!nx.workspaceTab || !['face', 'studio'].includes(nx.narrView)) return;
    flushScript();
    switchWorkspace(nx.workspaceTab);
  }
  instance.on('slide', followWorkspace);
  instance.on('build', () => {
    if (nx.workspaceTab === 'Presenter' && nx.narrView === 'face' && facePlacing.narrFace?.beat !== instance.state.step + 1) followWorkspace();
    const beats = nx.workspaceTab === 'Script' && nx.narrView === 'studio' ? [...nx.narrEl.querySelectorAll('.nw-beat')] : [];
    beats.forEach((el, i) => el.classList.toggle('cur', i === beatNow(beats.length)));
  });

  return {
    renderNarr,
    openNarrPicker,
    closeNarrPicker,
    commitCustomTone,
  };
}
