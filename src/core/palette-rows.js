// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The command palette's rows (/): every command the deck offers, as data.
//
// Each row is `{ label, cat, run }`, with an optional `hint` (its key),
// `alias` (the other words it is found by), `write` (it needs write mode)
// and `keepOpen`. A row is added here, not in engine.js: what it runs comes
// in as one object, so a row that uses a service already in it needs nothing
// else. Which rows a typed query leaves is palette.js; drawing them, and the
// keys, are engine.js.

import { UNDO_CHORD, REDO_CHORD, IS_MAC } from './undo-chord.js';
import { languageRows, languageHref } from './languages.js';

/**
 * The order categories are listed in when nothing is typed: where a
 * presenter goes first, then the slide in hand, then everything else. Every
 * command names one (`cat`) and the palette shows it as a prefix, the way
 * VS Code's command palette reads: `Voice: AI voice…`, `Share: Export to
 * PDF…`. All of them sit at the root; typing the category narrows to it.
 */
export const PALETTE_CATEGORIES = ['Running', 'Go to', 'Slide', 'Edit', 'Look', 'Voice', 'Language', 'Present', 'Review', 'Git', 'Share', 'Help', 'Preferences'];

/**
 * The rows, for the deck as it is right now: built each time the palette
 * opens, since which rows exist and what some are called depends on the
 * state (write mode, a selection, a job running).
 *
 * `c` is what the rows run (engine.js builds it). A service the editor
 * installs later is read off `c` each time, so a row picked after the
 * editor arrived runs the editor's; everything else is taken once, here.
 */
export function paletteCommands(c) {
  const {
    changeNarrRate, character, COMMIT_CHORD, currentHidden, cycleLayout, cycleTheme, deckCheck,
    deckHistory, fsChromeHidden, hasHiddenSlides, hud, instance, languages, MESSAGES_CHORD, narration,
    onboarding, openBundle, openFontPicker, openNarrPicker, openSettings, openSlideFinder, openTranscript,
    openVideoExport, PRESENT_CHORD, renderPalette, review, rollTheme, saveGeneratedTheme, setFinderQuery,
    setFsChrome, setHidden, showHidden, sources, SPEAKER_CHORD, speakerView, speakerWindow, themes,
    toggleAgentAsk, toggleBlackout, toggleCaptions, toggleClock, toggleDebug, toggleEditor,
    toggleFullscreen, toggleHelp, toggleInk, toggleMessages, toggleOverview, toggleProgress,
    toggleShowHidden,
  } = c;
  const has = (fn) => typeof fn === 'function';
  // ONE rule for write mode: a row that changes the file, or needs the edit
  // server to run, exists only while the deck can be written, and carries
  // the write tag. Before, some such rows were tagged "(dev)" without being
  // gated, so they showed in a read-only deck, and some were gated without
  // the tag, so they sat among the presenter's rows untagged.
  const write = (row) => c.editmode.available() && { ...row, write: true };
  const stoppable = c.editmode.running();
  const all = [
    // ── Running: only while a long job is, so it is the first row ───────
    // a video, a PDF, an agent's edit — stopped without stopping the server
    stoppable && { label: stoppable.label, cat: 'Running',
      alias: 'stop cancel abort halt kill interrupt quit end export render video agent running job',
      run: () => c.editmode.stopRunning() },
    // ── Go to ───────────────────────────────────────────────────────────
    { label: 'Find slide…', cat: 'Go to', hint: 'G', alias: 'search grep goto module chapter jump', run: () => { openSlideFinder(); if (c.palQuery) setFinderQuery(c.palQuery); } },
    { label: 'Go to slide…', cat: 'Go to', hint: '#', alias: 'goto jump number', keepOpen: true, run: () => { c.palQuery = 'goto '; renderPalette(); } },
    { label: 'Overview', cat: 'Go to', hint: 'O', alias: 'grid thumbnails all slides rearrange', run: toggleOverview },
    { label: 'First slide', cat: 'Go to', hint: 'Home', run: () => instance.goto(1, 0) },
    { label: 'Last slide', cat: 'Go to', hint: 'End', run: () => instance.goto(instance.state.totalSlides, 0) },
    // ── Slide: the one on screen ────────────────────────────────────────
    { label: c.editmode.available() ? 'Edit speaker notes…' : 'Speaker notes (read-only)…', cat: 'Slide', hint: c.editmode.available() ? 'S' : null, alias: 'edit mode notes write script read right-click background', run: toggleEditor },
    // the slide's own words, rewritten by a writing tool (cli/rewrite.mjs, PRESENTING_WRITING)
    write({ label: 'Tighten the slide text…', cat: 'Slide',
      alias: 'writing tighten shorten concise shorter fewer words slide text agent rewrite',
      run: () => c.editmode.openWriting({ tool: 'tighten' }) }),
    write({ label: 'Fix typos and grammar on the slide…', cat: 'Slide',
      alias: 'writing typos spelling grammar punctuation proofread slide text agent',
      run: () => c.editmode.openWriting({ tool: 'typos' }) }),
    write({ label: 'Match the slide text to the script…', cat: 'Slide',
      alias: 'writing match notes script agree terms claims slide text agent rewrite',
      run: () => c.editmode.openWriting({ tool: 'match' }) }),
    write({ label: 'Rewrite the slide text with an instruction…', cat: 'Slide',
      alias: 'writing custom instruction rewrite slide text agent british spelling tone',
      run: () => c.editmode.openWriting({ tool: 'custom' }) }),
    { label: 'Inspector', cat: 'Slide', hint: 'I',
      alias: 'inspect info information properties details facts sources references links provenance citation contrast box font',
      run: () => c.inspector?.open() },
    sources.canEdit() && {
      label: sources.has() ? 'Edit sources on this slide…' : 'Add sources to this slide…', cat: 'Slide', write: true,
      alias: 'sources references links reading provenance where citation cite',
      run: () => sources.edit() },
    // one row for every kind Add offers: the menu is where the kind is picked
    c.editmode.elementEditOn() && write({ label: 'Add to slide…', cat: 'Slide',
      alias: 'add insert new element heading title subheading text paragraph bullets list numbered ordered quote table code snippet columns two comparison diagram boxes chart graph picture image',
      run: () => c.addContent.open() }),
    // the same kinds every door to a new slide offers (chooseNewSlide): ⏎ takes Title and bullets
    write({ label: 'New slide…', cat: 'Slide', alias: 'add slide after this one insert blank create page kind bullets section title columns', run: () => c.editmode.chooseNewSlide() }),
    write({ label: 'Duplicate this slide', cat: 'Slide', alias: 'copy slide clone', run: () => c.editmode.slideOp('duplicate') }),
    write({ label: 'Move slide up', cat: 'Slide', alias: 'reorder earlier before swap', run: () => c.editmode.slideOp('up') }),
    write({ label: 'Move slide down', cat: 'Slide', alias: 'reorder later after swap', run: () => c.editmode.slideOp('down') }),
    write({ label: 'Delete this slide', cat: 'Slide', alias: 'remove slide drop', run: () => c.editmode.slideOp('delete') }),
    write({ label: `${currentHidden() ? 'Unhide' : 'Hide'} this slide`, cat: 'Slide', alias: 'hidden hide skip cut backup keep out of the talk unhide show', run: () => setHidden(instance.state.slide, !currentHidden()) }),
    write({ label: 'Slide layout…', cat: 'Slide', alias: 'layout picker template arrange pin centered top split columns', run: () => c.layoutPicker?.open() }),
    write({ label: 'Cycle slide layout', cat: 'Slide', alias: 'pin pinned centered top auto split columns two sides arrange', run: () => cycleLayout(1) }),
    // Two rows, not one row with a mode in it: one adds a slide, the other
    // rewrites one you wrote, and ⏎ should not depend on a keystroke you
    // may not have pressed.
    // the slide's <section> in the author's code editor; it writes nothing, so a locked deck has it too
    c.editmode.served() && !c.editmode.noTrust() && { label: 'Open this slide in your editor', cat: 'Slide', write: true,
      alias: 'open code editor vs code vscode cursor zed source html file line jump reveal edit by hand text editor',
      run: () => c.openInEditor.openSlide(instance.state.slide) },
    write({ label: 'Use slide template…', cat: 'Slide',
      alias: 'slide template slots convert switch insert slide divider section structure design system',
      run: () => c.slideTemplates.open() }),
    // ── Edit ────────────────────────────────────────────────────────────
    write({ label: 'Undo', cat: 'Edit', hint: UNDO_CHORD, alias: 'undo deck edit revert back history', run: () => deckHistory('undo') }),
    write({ label: 'Redo', cat: 'Edit', hint: REDO_CHORD, alias: 'redo deck edit forward history repeat', run: () => deckHistory('redo') }),
    write({ label: 'Ask agent…', cat: 'Edit', hint: 'A', alias: 'ai claude codex bob gemini prompt edit', run: toggleAgentAsk }),
    // the selected element, on the system clipboard as the file has it (clipboard.js)
    c.editmode.elementEditOn() && c.editbar.selected() && write({ label: 'Copy', cat: 'Edit', hint: IS_MAC ? '⌘C' : 'Ctrl+C',
      alias: 'copy element clipboard', run: () => c.clipboard.copy() }),
    c.editmode.elementEditOn() && c.editbar.selected() && write({ label: 'Cut', cat: 'Edit', hint: IS_MAC ? '⌘X' : 'Ctrl+X',
      alias: 'cut element clipboard move', run: () => c.clipboard.cut() }),
    c.editmode.elementEditOn() && write({ label: 'Paste', cat: 'Edit', hint: IS_MAC ? '⌘V' : 'Ctrl+V',
      alias: 'paste element clipboard from another deck', run: () => c.clipboard.paste() }),
    // the format painter, on whatever is selected while editing (style-clip.js)
    c.editmode.elementEditOn() && c.editbar.selected() && write({ label: 'Copy style', cat: 'Edit', hint: c.styleClip.keys.copy,
      alias: 'format painter copy formatting colours colors fill border font look match',
      run: () => c.styleClip.copy(c.editbar.selected()) }),
    c.editmode.elementEditOn() && c.editbar.selected() && c.styleClip.has() && write({ label: 'Paste style', cat: 'Edit', hint: c.styleClip.keys.paste,
      alias: 'format painter paste formatting apply colours colors fill border font look match same as',
      run: () => c.styleClip.paste(c.editbar.selected()) }),
    write({ label: 'Concept colors…', cat: 'Edit',
      alias: 'concept colours colors semantic diagram fill slot pin data-concept recurring same colour everywhere colour by meaning color by meaning legend idea shapes boxes attach group',
      run: () => c.conceptsEditor.open() }),
    // the steps still to come, dimmed or hidden while the bar is on (editbar.js)
    write({ label: c.editbar?.showWaiting() ? 'Hide steps still to come' : 'Show steps still to come', cat: 'Edit', hint: 'D',
      alias: 'waiting dimmed ghost upcoming audience preview pending builds steps ahead clicks play as presenting',
      run: () => c.editbar.toggleWaiting() }),
    write({ label: c.editbar?.hidden() ? 'Show the bar' : 'Hide the bar', cat: 'Edit',
      alias: 'editing bar toolbar hide show toggle chrome buttons', run: () => c.editbar.toggleHidden() }),
    // The lock is the one write row that stays while the deck is locked:
    // it is how you unlock it. So it asks served/no-trust, not available().
    c.editmode.served() && !c.editmode.noTrust() && { label: c.editmode.locked() ? 'Unlock deck' : 'Lock deck — nothing changes the file until you unlock it', cat: 'Edit', write: true,
      alias: 'lock unlock read only readonly protect freeze avoid changes by mistake editing off', run: () => c.editmode.toggleLock() },
    // ── Look ────────────────────────────────────────────────────────────
    { label: 'Theme…', cat: 'Look', hint: 'T', alias: 'colours colors palette', run: themes.openPicker },
    { label: 'Cycle theme', cat: 'Look', run: () => cycleTheme(1) },
    !themes.brandLocked() && { label: 'Generate a theme', cat: 'Look', hint: '⌃T', run: rollTheme },
    themes.hasGenerated() && { label: 'Save the generated theme…', cat: 'Look', hint: '⌃⇧T', run: () => saveGeneratedTheme() },
    // marketplace themes are listed only while authoring (THEME_BROWSE#UI)
    write({ label: 'Marketplace themes…', cat: 'Look', alias: 'browse marketplace install add mark third-party catalog', run: themes.browse }),
    { label: 'Font…', cat: 'Look', hint: '[ · ]', run: openFontPicker },
    write({ label: 'Design systems…', cat: 'Look',
      alias: 'design system brand kit company tokens layouts slots marketplace corporate identity style guide',
      run: () => c.designSystems.open() }),
    // never under --no-trust: write() needs a deck that can be written, and
    // the route sits behind the server's mode gate besides
    write({ label: 'Marketplaces…', cat: 'Look',
      alias: 'marketplace marketplaces catalogs add register update upgrade refresh outdated out of date check whats new what\'s new changes changelog repo repository git clone owner design systems themes fonts install source',
      run: () => c.marketplaces.open() }),
    // ── Voice ───────────────────────────────────────────────────────────
    // ⎵ is the verb and V the panel. The rows below the panel row open it
    // on one of its views, so they are found by what they are called; only
    // the panel row carries V, since V opens the panel, not those views.
    { label: `${narration.status().paused ? 'Resume' : narration.status().narrating ? 'Pause' : 'Play'} the voice`, cat: 'Voice',
      hint: '⎵', alias: 'play pause resume voice narration speak start stop', run: () => narration.playPause() },
    { label: 'Voice and narration…', cat: 'Voice', hint: 'V', alias: 'narration voice audio track picker panel', run: () => openNarrPicker('workspace') },
    { label: 'AI voice…', cat: 'Voice', alias: 'live voice tts synthesize tone gemini elevenlabs engine', run: () => openNarrPicker('voices') },
    { label: 'On screen…', cat: 'Voice', alias: 'character avatar lipsync face camera cartoon talking head visemes narrator', run: () => openNarrPicker('workspace-presenter') },
    // ── Language (TRANSLATION_SWITCH, TRANSLATE_PANEL) ───────────────────
    // the same deck in another language, at the same slide and step: a link
    // to a sibling file, in every mode
    ...languageRows(document, location.pathname).filter((r) => !r.here).map((r) => ({
      label: r.name, cat: 'Language', alias: `language translation switch ${r.lang}`,
      run: () => { location.href = languageHref(r, instance.state, location.search); },
    })),
    write({ label: 'Languages…', cat: 'Language',
      alias: 'translate translation translations language languages localize localise i18n french spanish german japanese add a language review reviewed read',
      run: () => languages.open() }),
    languages.behind().length > 0 && write({ label: 'Update translations', cat: 'Language',
      alias: 'translate behind stale out of date languages update', run: () => languages.updateBehind() }),
    narration.canPreviewFace() && { label: `${narration.writePreviewOn ? 'Hide' : 'Show'} who is on screen, while editing`, cat: 'Voice',
      alias: 'overlay placement preview write mode face character camera cartoon narrator where', run: narration.toggleWritePreview },
    { label: character.solo ? 'Bring the slides back' : 'Narrator fills the screen', cat: 'Voice', alias: 'character solo centre center stage narrator only fullscreen full screen avatar show only the character slides', run: () => narration.applySolo(!character.solo) },
    { label: 'Record this deck…', cat: 'Voice', alias: 'record narrate microphone mic voice wav offline batch teleprompter',
      run: () => openNarrPicker('record') },
    { label: `${narration.status().captionsOn ? 'Hide' : 'Show'} captions`, cat: 'Voice', hint: 'C', alias: 'captions on off cc subtitles closed caption', run: toggleCaptions },
    { label: 'Voice faster', cat: 'Voice', hint: '>', alias: 'speed rate playback', run: () => changeNarrRate(+0.25) },
    { label: 'Voice slower', cat: 'Voice', hint: '<', alias: 'speed rate playback', run: () => changeNarrRate(-0.25) },
    // each engine a registered marketplace declares a wizard for (ENGINES#WIZARD)
    ...c.editmode.wizards().map((w) => write({
      label: `Configure ${w.title}…`, cat: 'Voice',
      alias: 'engine wizard setup api key credential token marketplace',
      run: () => c.editmode.wizard(w.qualified),
    })),
    // the writing tools (src/core/writing.js): one picker asks which tool
    // and which slides; a tool's own row opens it on the slides step. The
    // agent drafts, decklight checks, the review decides (cli/enhance.mjs)
    write({ label: 'Writing tools…', cat: 'Voice',
      alias: 'writing rewrite enhance script notes voiceover agent tools picker',
      run: () => c.editmode.openWriting() }),
    write({ label: 'Rewrite the script…', cat: 'Voice',
      alias: 'rewrite reword clearer clarify smoother rephrase notes voiceover script selection build this slide module every',
      run: () => c.editmode.openWriting({ tool: 'rewrite' }) }),
    write({ label: 'Add audio tags to the script…', cat: 'Voice',
      alias: 'enhance elevenlabs v4 audio tags expressive emotion notes narration voice script improve direction this slide module every',
      run: () => c.editmode.openWriting({ tool: 'tags' }) }),
    write({ label: 'Write the script for the ear…', cat: 'Voice',
      alias: 'spoken conversational natural sentences rewrite notes voiceover script say aloud human speakable ear this slide module every',
      run: () => c.editmode.openWriting({ tool: 'spoken' }) }),
    write({ label: 'Match the script to the slide…', cat: 'Voice',
      alias: 'match agree align consistent slide text notes voiceover script rewrite terms what the slide says shows this slide module every',
      run: () => c.editmode.openWriting({ tool: 'match-slide' }) }),
    // ── Present ─────────────────────────────────────────────────────────
    { label: 'Speaker view — second window', cat: 'Present', hint: c.editmode.available() ? SPEAKER_CHORD : `S · ${SPEAKER_CHORD}`, alias: 'presenter view display timer next slide rehearse popup', run: speakerView },
    { label: 'Fullscreen', cat: 'Present', hint: 'F · ' + PRESENT_CHORD, run: () => toggleFullscreen() },
    { label: `${fsChromeHidden() ? 'Show' : 'Hide'} arrows and slide number in fullscreen and speaker view`, cat: 'Present', hint: '⇧F',
      alias: 'chevrons controls prev next counter page number chrome clean distraction free presenter second window', run: () => setFsChrome(!fsChromeHidden()) },
    { label: 'Blackout', cat: 'Present', hint: 'B', run: toggleBlackout },
    { label: hud.annotator?.tool === 'pen' ? 'Put the pen away' : 'Draw on the slide', cat: 'Present', hint: 'W', alias: 'pen ink annotate draw scribble marker highlight', run: () => toggleInk('pen') },
    { label: hud.annotator?.tool === 'laser' ? 'Put the laser pointer away' : 'Laser pointer', cat: 'Present', hint: '⇧W', alias: 'laser ink dot glow point at', run: () => toggleInk('laser') },
    // The clock lost K to the commit window and lives here, with no key.
    { label: `${hud.status().clockOn ? 'Hide' : 'Show'} the clock`, cat: 'Present', alias: 'clock on off time elapsed timer talk wall watch clock', run: toggleClock },
    { label: `${hud.status().progressOn ? 'Hide' : 'Show'} the progress bar`, cat: 'Present', alias: 'progress bar on off bottom edge position how far through shape of the talk', run: toggleProgress },
    // REHEARSAL_TIMINGS: the recorder lives in the speaker view; this opens
    // it (if it is not already) and starts the clock in one step.
    { label: 'Rehearse timings… (speaker view)', cat: 'Present', alias: 'rehearsal timing time each slide record pace plan stopwatch',
      run: () => { const w = speakerWindow(); w?.__decklightSpeakerRec?.(true); } },
    // HIDDEN_SLIDES: contextual, since a deck with nothing hidden has nothing to show
    (showHidden || hasHiddenSlides()) && { label: `${showHidden ? 'Skip' : 'Show'} hidden slides`, cat: 'Present',
      alias: 'all cut backup skipped unhide reveal present hidden ⊘', run: toggleShowHidden },
    { label: 'Transcript… (speaker view)', cat: 'Present', alias: 'notes script whole deck text spoken read', run: () => openTranscript() },
    { label: 'Download the transcript (.md)', cat: 'Share', alias: 'transcript notes script markdown download spoken text', run: () => instance.transcript.download('md') },
    { label: 'Download the transcript (.txt)', cat: 'Share', alias: 'transcript notes script text download spoken plain', run: () => instance.transcript.download('txt') },
    // ── Review ──────────────────────────────────────────────────────────
    { label: 'Comments…', cat: 'Review', hint: 'M', alias: 'feedback remarks reviewer notes critique review read', run: () => review.open() },
    { label: 'Leave a comment…', cat: 'Review', hint: '⇧M', alias: 'comment note remark feedback add write say', run: () => review.compose() },
    { label: 'Submit review…', cat: 'Review', alias: 'send review push comments submit feedback', run: () => review.submit() },
    { label: 'Check deck…', cat: 'Review', alias: 'lint check issues problems errors warnings crowded dense density overflow clipped validate verify report health fix',
      run: () => deckCheck.toggle() },
    // the agent reads the deck, read-only, and Check deck… lists what it found (cli/agent-review.mjs)
    write({ label: 'Review deck with agent…', cat: 'Review',
      alias: 'review improve critique feedback agent ai suggestions sources figures numbers voiceover notes titles diagram table better',
      run: () => { c.reviewOpenWanted = true; c.editmode.reviewDeck(); } }),
    // ── Git ─────────────────────────────────────────────────────────────
    // Not "version": that word is what somebody types to find out WHICH
    // decklight this is (Settings), and it landed here first.
    write({ label: 'History…', cat: 'Git', hint: 'H', alias: 'restore previous earlier rollback revert back git log commits unpushed push remote when changed', run: () => c.editmode.history.open() }),
    write({ label: 'Commit…', cat: 'Git', hint: 'K · ' + COMMIT_CHORD, alias: 'git save commit message history', run: () => c.editmode.commit.open() }),
    // ── Share ───────────────────────────────────────────────────────────
    // The print rows open a print VIEW in a tab: the same pages, not a file
    // anybody can be sent. The export rows write the file, by asking the
    // edit server to run the command, hence write mode only.
    write({ label: 'Export to PowerPoint…', cat: 'Share',
      alias: 'pptx powerpoint keynote google slides export file office send share hand over',
      run: () => c.editmode.exportDeck('pptx') }),
    write({ label: 'Export to PDF…', cat: 'Share',
      alias: 'pdf export file save send share hand over slides acrobat',
      run: () => c.editmode.exportDeck('pdf') }),
    write({ label: 'Export a PDF with notes…', cat: 'Share',
      alias: 'pdf notes script speaker one slide per page export file send rehearse',
      run: () => c.editmode.exportDeck('pdf-notes') }),
    write({ label: 'Export a PDF handout…', cat: 'Share',
      alias: 'pdf handout three per page audience note-taking export file send print',
      run: () => c.editmode.exportDeck('pdf-handout') }),
    // the file most often sent: the deck and everything it needs, in one HTML file
    write({ label: 'Bundle into one file…', cat: 'Share',
      alias: 'bundle standalone single file offline html send share email attach hand over export audio voice narration recorded track sound compressed small aac opus module chapter part',
      run: () => openBundle() }),
    // minutes rather than seconds, and usually of PART of the deck, so it asks which slides first
    write({ label: 'Export a video…', cat: 'Share',
      alias: 'video mp4 movie film render narrated voiceover export range chapter share upload youtube',
      run: () => openVideoExport() }),
    // a URL rather than a file, so it asks first: one press shows where it would go
    write({ label: 'Publish this deck…', cat: 'Share',
      alias: 'publish share url link web site pages gh-pages github deploy send hand over',
      run: () => c.editmode.publishDeck() }),
    { label: 'Print view (all slides, new tab)', cat: 'Share', alias: 'print pdf pages', run: () => window.open(location.pathname + '?print') },
    { label: 'Print with notes (one slide per page, new tab)', cat: 'Share', alias: 'pdf print speaker notes script handout pages', run: () => window.open(location.pathname + '?print=notes') },
    { label: 'Print handout (three per page, new tab)', cat: 'Share', alias: 'pdf print handout thumbnails audience note-taking lines', run: () => window.open(location.pathname + '?print=handout') },
    // ── Help ────────────────────────────────────────────────────────────
    { label: 'Keyboard help', cat: 'Help', hint: '?', alias: 'keys keyboard shortcuts', run: toggleHelp },
    { label: 'Messages', cat: 'Help', hint: '` · ' + MESSAGES_CHORD, alias: 'log toast notifications warnings why voice stopped history', run: toggleMessages },
    { label: 'Debug log', cat: 'Help', alias: 'console events state', run: toggleDebug },
    { label: 'Welcome to Decklight', cat: 'Help', alias: 'onboarding intro getting started first run tour what is this help me', run: onboarding.showWelcome },
    write({ label: 'Editing tour', cat: 'Help', alias: 'onboarding intro getting started first run tour how do I edit write mode gestures', run: onboarding.showEditingTour }),
    // ── Preferences ─────────────────────────────────────────────────────
    // `config` and `version` find it too; `version` is what somebody is
    // usually after in here.
    c.editmode.served() && !c.editmode.noTrust() && { label: 'Choose your code editor…', cat: 'Preferences', write: true,
      alias: 'code editor vs code vscode cursor zed open in editor visual editor command',
      run: () => c.openInEditor.choose() },
    { label: 'Settings…', cat: 'Preferences', alias: 'config configuration preferences options about version build release which version',
      run: openSettings },
    // a phrase found and replaced across the deck's file (find-replace.js, PRESENTING_EDITING); ⌘F stays the browser's
    write({ label: 'Find and replace…', cat: 'Slide', alias: 'find replace search substitute rename word phrase everywhere across the deck',
      run: () => c.findReplace.open() }),
    // the deck's own settings, saved in its file (deck-settings.js, PRESENTING_EDITING)
    write({ label: 'Deck settings…', cat: 'Preferences', alias: 'deck title transition slide numbers arrows pin titles logo narration pauses saved in the file',
      run: () => c.deckSettings.open() }),
  ].filter(Boolean).filter((row) => has(row.run));
  if (instance.state.totalSlides) return all;
  return all.filter(({ cat, label }) => ['Running', 'Look', 'Git', 'Help', 'Preferences'].includes(cat) || label === 'New slide…');
}
