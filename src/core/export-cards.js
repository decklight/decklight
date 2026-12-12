// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The export cards: the video export (PRESENTING_OUTPUT) and the bundle
// (DECK_ANATOMY), each asked on a card before the door every export uses
// (editmode's exportDeck).

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { VIDEO_FORMATS, VIDEO_QUALITIES, VIDEO_SUBTITLES, VIDEO_RENDER_MODES, videoFileName } from '../../shared/video-options.mjs';
import { narrationTracks } from './narration.js';
import { rangeLabel } from './ranges.js';
import { readPref, readJson, writePref, writeJson } from './prefs.js';
import { deckFetch } from './session.js';

/**
 * @param {object} o
 * @param {*} o.config the deck's config, for its narration tracks
 * @param {() => *} o.deck the instance: the slide on screen and the count
 * @param {*} o.narration narration.js
 * @param {() => *} o.editmode the editor's door, replaced when the editor installs
 * @param {*} o.rangePicker ranges.js
 * @param {*} o.choiceCard choice.js
 * @param {*} o.moduleNav playlist.js: the deck's chapters
 * @param {(which: string, opts?: object) => void} o.openNarrPicker the narration panel
 */
export function createExportCards({ config, deck, narration, editmode, rangePicker, choiceCard, moduleNav, openNarrPicker }) {
  // The video export (PRESENTING_OUTPUT): which slides, and how — format,
  // quality, subtitles — on one card, then the door every export uses. A range
  // chosen is only chosen: the Export button runs it, as Start runs the
  // recorder. The NARRATOR is not asked here: the video carries who speaks and
  // who is on screen in the deck, as the narration panel (V) holds them, and
  // the card shows that as one line with the way to change it. It used to ask
  // the voice again, in other words, and the face in a row of its own, and
  // which voice it opened on depended on a screen you were not looking at.
  // What is left to decide here is whether this one video has sound at all.
  const VIDEO_PREFS = 'decklight:video-export';
  const VIDEO_SOUND = [
    { value: 'on', label: 'With the narration' },
    { value: 'off', label: 'Without sound — this video only' },
  ];
  function videoPrefs() {
    return readJson(VIDEO_PREFS, {});
  }
  // `was` is the card as it was left for the narration panel ({ slides,
  // values }): coming back opens it on the same range and the same answers.
  async function openVideoExport(was = {}) {
    const [who, naming] = await Promise.all([
      narration.exportNarrator(),
      deckFetch(editmode().base() + EDIT_ROUTES.getExportVideoName.path)
        .then((r) => r.ok ? r.json() : null).catch(() => null),
    ]);
    const prefs = { ...videoPrefs(), ...(was.values ?? {}) };
    const at = (list, value, fallback) => Math.max(0, list.findIndex((o) => o.value === (value ?? fallback)));
    const NARRATOR = 'Narrator';
    // Change… is a round trip: the panel knows where it was opened from, and
    // answering it (or Esc) comes back here with the range still chosen
    const toPanel = (state) => openNarrPicker('workspace-voice', {
      back: { said: `Back to the export · ${rangeLabel(state.slides)}`, run: () => openVideoExport(state) },
    });
    rangePicker.open({
      title: 'export a video',
      action: 'Export video',
      output: (slides, { format }) => naming?.stem
        ? videoFileName(naming, slides, format) : 'Filename preview unavailable',
      total: deck().state.totalSlides, slide: deck().state.slide, chapters: moduleNav.markers(),
      current: was.slides ?? null,
      settings: [
        { section: NARRATOR, key: 'narrator', name: 'Narrator', value: who.said, go: who.go, run: toPanel, notes: who.notes },
        // slides with notes and no recording, in the range chosen: held in
        // silence, said before the render and not found after it
        who.missing && { section: NARRATOR, key: 'missing', name: 'Missing', value: who.missing,
          go: who.fix?.go ?? 'Change…', run: who.fix ? () => who.fix.run() : toPanel },
        !who.silent && { section: NARRATOR, key: 'preview', name: 'Preview', value: who.preview,
          go: 'Preview slide in deck', run: () => narration.previewSlide() },
        !who.silent && { section: NARRATOR, key: 'sound', name: 'Sound', options: VIDEO_SOUND, index: at(VIDEO_SOUND, was.values?.sound, 'on') },
        { key: 'format', name: 'Format', options: VIDEO_FORMATS, index: at(VIDEO_FORMATS, prefs.format, 'mp4') },
        { key: 'quality', name: 'Quality', options: VIDEO_QUALITIES, index: at(VIDEO_QUALITIES, prefs.quality, 'standard') },
        { key: 'render', name: 'Render', options: VIDEO_RENDER_MODES, expanded: true, index: at(VIDEO_RENDER_MODES, prefs.render, 'exact') },
        { key: 'subtitles', name: 'Subtitles', options: VIDEO_SUBTITLES, index: at(VIDEO_SUBTITLES, prefs.subtitles, 'none') },
      ],
      onPick: (slides, { sound, format, quality, subtitles, render }) => {
        // Remembered here and not per deck: a format is a habit of the person
        // exporting. The narrator is not remembered at all — it follows V —
        // and neither is "without sound", which is an answer about one video.
        writeJson(VIDEO_PREFS, { format, quality, subtitles, render });   // private mode: not remembered
        const mute = who.silent || sound === 'off';
        editmode().exportDeck('video', {
          slides, format, quality, subtitles, render,
          voice: mute ? { kind: 'silent' } : who.voice,
          // a face and a character are placed on narrated frames: none without the voice
          face: mute ? 'off' : who.face,
          character: mute ? 'off' : who.character,
        });
      },
    });
  }

  // The bundle (DECK_ANATOMY): a deck in chapters is asked first what goes in,
  // the whole deck or one chapter of it, as `decklight bundle --module` bundles
  // one (#840). The card opens on the chapter of the slide on screen, which is
  // the one a presenter about to ship "this module" means; a slide before the
  // first chapter opens it on the whole deck. The chapter goes to the server
  // as its number, never its title: --module takes both, but the number is the
  // one thing the card and the bundler count the same way.
  //
  // Then a deck with a recorded voice is asked what the file carries of it,
  // each answer with the size the file would come out at, so "small enough to
  // email?" is answered before anything is written. The answer is remembered
  // here, not per deck: it is a habit of the person sending. A deck with no
  // chapters and no recorded audio bundles straight away.
  const BUNDLE_AUDIO = 'decklight:bundle-audio';
  const slidesLabel = (n) => (n === 1 ? '1 slide' : `${n} slides`);
  const spanLabel = (from, to) => (from === to ? `slide ${from}` : `slides ${from}–${to}`);
  function openBundle() {
    const chapters = moduleNav.hasMarkers ? moduleNav.markers() : [];
    if (!chapters.length) return bundleAudio(null);
    const total = deck().state.totalSlides;
    const at = moduleNav.currentMarkerIndex(chapters);
    choiceCard.open({
      title: 'bundle into one file — the whole deck, or one module?',
      rows: [
        { value: 0, label: 'Whole deck', note: spanLabel(1, total), figure: slidesLabel(total) },
        ...chapters.map((c, i) => {
          const last = (chapters[i + 1]?.slide ?? total + 1) - 1;
          return { value: i + 1, label: c.title, note: `module ${i + 1} · ${spanLabel(c.slide, last)}`, figure: slidesLabel(last - c.slide + 1) };
        }),
      ],
      current: at >= 0 ? at + 1 : 0,
      onPick: (n) => bundleAudio(n || null),
    });
  }
  /** The bundle of `module` (a chapter's number, or null for the whole deck), and its audio. */
  async function bundleAudio(module) {
    const opts = module != null ? { module } : {};
    if (!narrationTracks(config.narration).length) return editmode().exportDeck('bundle', opts);
    const est = await editmode().bundleEstimate(opts);
    if (!est) return;
    if (!est.audio) return editmode().exportDeck('bundle', opts);
    const { base, audio: a } = est;
    const mb = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);
    const mins = a.seconds == null ? null : `${Math.floor(a.seconds / 60)}:${String(Math.round(a.seconds % 60)).padStart(2, '0')}`;
    const last = readPref(BUNDLE_AUDIO);
    choiceCard.open({
      title: `bundle ${module != null ? `module ${module} ` : ''}into one file — and the narration audio?`,
      lines: [`${a.files} recorded file${a.files === 1 ? '' : 's'}${mins ? `, ${mins} of voice` : ''}, ${mb(a.bytes)} in ${a.folders}`],
      rows: [
        { value: 'none', label: 'Leave it beside the deck', note: 'send the folder with the file', figure: mb(base) },
        { value: 'original', label: 'As recorded', note: 'nothing lost', figure: mb(base + a.original) },
        { value: 'aac', label: 'AAC, mono 32 kbps', note: 'plays in every browser', figure: a.aac == null ? '' : `≈ ${mb(base + a.aac)}`, blocked: a.aac == null ? a.why.aac : null },
        { value: 'opus', label: 'Opus, mono 24 kbps', note: 'smallest, Safari from 17', figure: a.opus == null ? '' : `≈ ${mb(base + a.opus)}`, blocked: a.opus == null ? a.why.opus : null },
      ],
      current: last ?? 'aac',
      onPick: (how) => {
        writePref(BUNDLE_AUDIO, how);   // private mode: not remembered
        editmode().exportDeck('bundle', how === 'none' ? opts : { ...opts, audio: how });
      },
    });
  }

  return { openVideoExport, openBundle };
}
