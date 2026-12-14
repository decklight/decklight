// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · handover · exportvideo
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.
engineMode({
  // before the runtime loads: what the page's <head> carries for this deck
  head() {
    // The two shapes an added theme reaches a page in. A theme the deck MARKS
    // is linked by the server — inert, under its marketplace — and an older
    // `theme add` pasted a block into the deck, which still has to work. The
    // deck is put in LINK mode alongside them because that is the combination
    // that could go wrong — a deck whose themes come from a <link> must not
    // lose them the moment it gains an added one.
    // The exports are told the theme on screen (#547), so they run on a deck
    // that HAS one — linked, the way a data-only deck is served.
    if (HARNESS_MODE === 'exportvideo' || HARNESS_MODE === 'exportpptx' || HARNESS_MODE === 'exportmodule' || HARNESS_MODE === 'restore' || HARNESS_MODE === 'dslook'
        || HARNESS_MODE === 'historydetails' || HARNESS_MODE === 'decktheme') {
      document.head.insertAdjacentHTML('beforeend', '<link rel="stylesheet" href="../themes/aurora.css">');
    }
  },
  // before init, after slide 3 has taken this mode's LK markup
  lateSetup() {
    // exportvideo: three slides with something to say, and the voices the deck can play them in
    if (HARNESS_MODE === 'exportvideo') {
      [...document.querySelectorAll('.decklight > section')].slice(0, 3)
        .forEach((sec, i) => sec.insertAdjacentHTML('beforeend', `<aside class="notes"><p>What slide ${i + 1} says.</p></aside>`));
    }
  },
  // the options Decklight.init is given; the first test that holds wins
  options: () => (
    HARNESS_MODE === 'exportvideo'
      ? { narration: { files: [{ label: 'My voice', dir: 'voices/me', ext: 'wav' }, { label: 'voiceover', dir: 'voiceover' }, { label: 'Daniel · say', dir: 'voices/older' }] } }
    // the deck's own default font: a referenced package, by name
    : HARNESS_MODE === 'exportvideo'
      ? { narration: { character: { mode: 'viseme' } } }
    : undefined),
  // the checks, after init; `return` early only once the sink is written
  async run() {
    // PRESENTING: exporting to PowerPoint from inside the deck. The deck
    // cannot run Chrome, so the row asks the edit server — what this
    // asserts is the round trip: the row exists when a server does, it POSTs
    // to /deck/edit/export, and the ANSWER reaches the presenter as a message
    // naming the file (or saying why not). A row that fires and reports
    // nothing is indistinguishable from a broken one, which is the whole
    // reason the toast is part of the contract.
    // The video row opens a card that asks WHICH slides before it renders
    // anything — a range from the rows, or typed; digits typed at the card
    // land in its box. Choosing a range only chooses it: nothing is posted
    // until the Export button is pressed. A range that is not one stays in
    // the box with its reason.
    if (mode === 'exportvideo') {
      const Q = '.decklight-palette', ROW = '.pal-row';
      await settle();
      // a pick the render cannot see on its own — a fresh browser (#547)
      deck.theme('eclipse');
      const card = () => document.querySelector('.decklight-range .narr-card');
      const rows = () => [...document.querySelectorAll('.decklight-range .narr-row')].map((n) => n.textContent);
      const go = () => document.querySelector('.decklight-range .range-go');
      const settingRow = (name) => [...document.querySelectorAll('.decklight-range .range-setting')]
        .find((n) => n.querySelector('.range-setting-name')?.textContent === name)?.textContent ?? '';
      const link = (key) => document.querySelector(`.decklight-range .range-link[data-link="${key}"]`);
      const notes = () => [...document.querySelectorAll('.decklight-range .range-link-note')].map((n) => n.textContent);
      // the narration panel (the range card borrows its class)
      const PANEL = '.decklight-narr:not(.decklight-range)';
      const panelRow = (re) => [...document.querySelectorAll(PANEL + ' button')].find((n) => re.test(n.textContent));
      const selectVoice = (re) => {
        // picking a voice is using it: no second button
        [...document.querySelectorAll(PANEL + ' .nw-choice [role=radio]')].find((o) => re.test(o.textContent)).click();
      };
      // Change… on the card, a voice in the panel: a round trip, back on the card
      const speakWith = async (re) => {
        link('narrator').click();
        await settle();
        selectVoice(re);
        await settle();
        // an answer leaves the panel open for the other question; ‹ Back returns
        panelRow(/^‹ Back to the export/)?.click();
        await settle();
        await settle();
        await settle();
      };
      press('/');
      for (const ch of 'mp4') press(ch);
      r.rowIsThere = [...document.querySelectorAll(`${Q} ${ROW}`)].some((n) => /Export a video/.test(n.textContent));
      press('Enter');
      await settle();
      await settle();                       // the card waits on the tracks and the bridge
      r.asksWhichSlides = !!card() && /Slides/.test(card().querySelector('.rec-sect')?.textContent ?? '');
      // the button is where the card opens: one Enter exports what is already right
      r.opensOnTheButton = !!go()?.classList.contains('narr-sel') && /Export video · all slides/.test(go().textContent);
      const outputName = () => card()?.querySelector('.range-output')?.textContent;
      r.previewsWholeDeck = outputName() === 'course.mp4';
      r.offersRanges = rows().some((t) => /All slides/.test(t)) && rows().some((t) => /This slide/.test(t));
      // The narrator is not asked here: the card shows who speaks and who
      // is on screen IN THE DECK, and nobody has chosen yet. It never picks a
      // voice nobody picked (it used to open on the voiceover/ folder), and
      // it says the deck has voices and where one is chosen.
      const sections = () => [...card().querySelectorAll('.rec-sect')].map((n) => n.textContent);
      r.sectionsAreSlidesNarratorOptions = sections().join() === 'Slides,Narrator,Options';
      // nobody chosen is not nothing to choose: the card names what the deck has, and the way to pick
      r.narratorIsNobody = /^Narrator\s*No narration selected\s*Choose a voice… ›$/.test(link('narrator')?.textContent ?? '');
      r.saysTheDeckHasVoices = notes().some((t) => /3 saved voices in this deck · the video is silent until one is chosen/.test(t));
      r.noVoiceOrFaceToTurn = !settingRow('Voice') && !settingRow('Face') && !settingRow('Sound') && !link('preview');
      r.ownTakeNotOffered = !/voices\/beatsonly/.test(card()?.textContent ?? '');
      r.defaultsAreMp4Standard = /MP4/.test(settingRow('Format')) && /Standard/.test(settingRow('Quality'))
        && /None/.test(settingRow('Subtitles'));
      // Change… is a ROUND TRIP. Slides 2–3 and MOV are chosen first; the
      // card leaves for the panel, which says where it came from; and Esc,
      // or an answer, comes back to the same card with both still chosen.
      for (const ch of '2-3') press(ch);
      document.querySelector('.decklight-range input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await settle();
      press('ArrowUp');              // Subtitles
      press('ArrowUp');              // Render
      press('ArrowUp');              // Quality
      press('ArrowUp');              // Format
      press('ArrowRight');           // → MOV
      r.previewsChapterAndFormat = outputName() === 'course-02-consumers.mov';
      link('narrator').click();
      await settle();
      r.changeOpensThePanel = !card() && !!document.querySelector(PANEL)
        && !CALLS.post.some((c) => c.u.includes('/deck/edit/export'));
      r.panelSaysTheWayBack = !!panelRow(/^‹ Back to the export · slides 2–3/) && !panelRow(/^Export video…/);
      press('Escape');
      await settle();
      await settle();
      r.escComesBack = !document.querySelector(PANEL) && /Export video · slides 2–3/.test(go()?.textContent ?? '')
        && /MOV/.test(settingRow('Format')) && document.querySelector('.decklight-range input')?.value === '2-3';
      // your own voice, chosen on the way: back on the card, named as the
      // panel names it. Two of the three slides with notes are recorded, and
      // the card says which one the video would hold in silence, FOR THE
      // RANGE CHOSEN: slide 3 is in 2–3, and not in slide 1 alone.
      await speakWith(/^Myself/);
      r.followsMyVoice = /^Narrator\s*Myself · slides only\s*Change… ›$/.test(link('narrator')?.textContent ?? '')
        && /Export video · slides 2–3/.test(go()?.textContent ?? '') && /MOV/.test(settingRow('Format'));
      r.saysTheGap = /^Missing\s*slide 3 has notes and no recording · silent in the video\s*(Record them|Change)… ›$/.test(link('missing')?.textContent ?? '')
        && link('missing').classList.contains('range-link-warn');
      const box0 = document.querySelector('.decklight-range input');
      box0.value = '1';
      box0.dispatchEvent(new Event('input', { bubbles: true }));
      r.previewsCustomRange = outputName() === 'course-slides-1.mov';
      r.gapFollowsTheRange = /^Missing\s*none in these slides/.test(link('missing')?.textContent ?? '')
        && !link('missing').classList.contains('range-link-warn');
      [...document.querySelectorAll('.decklight-range .narr-row')].find((n) => /^All slides/.test(n.textContent))?.click();
      await settle();
      r.soundAndPreview = /With the narration/.test(settingRow('Sound')) && /slide \d+, as the video will have it/.test(link('preview')?.textContent ?? '');
      // a machine-voiced track from older notes is marked
      await speakWith(/^Daniel/);
      r.staleTrackMarked = /^Narrator\s*Daniel · AI voice · slides only/.test(link('narrator')?.textContent ?? '')
        && notes().some((t) => /recorded from older notes on 2 slides/.test(t)) && !link('missing');
      // the AI voice that needs a connection is saved with the deck first,
      // in a folder of its own rather than the say one, and the card says
      // what that sends before anything is spent. With a cartoon character
      // on screen in the deck, the video has it too.
      // Both answers in one visit: the voice, then who is on screen, the
      // panel open between them, and only ‹ Back goes back to the export.
      link('narrator').click();
      await settle();
      selectVoice(/^en_US-ryan-high/);
      await settle();
      r.answerKeepsThePanel = !!document.querySelector(PANEL) && !!panelRow(/^‹ Back to the export/);
      document.querySelector(PANEL + ' nav [data-view="Presenter"]').click();
      panelRow(/^A cartoon character/).click();
      await settle();
      r.secondAnswerToo = !!document.querySelector(PANEL) && deck.character.mode === 'viseme';
      panelRow(/^‹ Back to the export/).click();
      await settle();
      await settle();
      await settle();
      r.followsTheAiVoice = /^Narrator\s*en_US-ryan-high · AI voice · with a cartoon character/.test(link('narrator')?.textContent ?? '')
        && notes().some((t) => /Fix and export saves missing narration in voices\/en-us-ryan-high\/ · up to [\d,]+ characters on Piper/.test(t));
      // …and what the character needs is made, and said, rather than found missing mid-render
      r.saysTheLipSync = notes().some((t) => /Fix and export also updates the character's lip-sync/.test(t));
      // on a machine that cannot make it, said before the click, not found after it
      window.__noRhubarb = true;
      await speakWith(/^en_US-ryan-high/);
      r.saysItCannotMakeTheLipSync = notes().some((t) => /lip-sync is read from the voice, less exactly than Rhubarb would · Rhubarb is not installed/.test(t))
        && !notes().some((t) => /Fix and export also updates/.test(t));
      window.__noRhubarb = false;
      await speakWith(/^en_US-ryan-high/);
      r.previewInTheDeck = /Preview slide in deck/.test(link('preview')?.textContent ?? '');
      // a talking head plays in the deck and not in a video: said beside Preview, before the click
      deck.character.setMode('video');
      await speakWith(/^en_US-ryan-high/);
      r.headSaidBesidePreview = /The exported video will show slides only/.test(link('preview')?.textContent ?? '')
        && link('preview').classList.contains('range-link-warn');
      deck.character.setMode('viseme');
      await speakWith(/^en_US-ryan-high/);
      press('ArrowUp');              // back to MP4 and no subtitles, for the walk below
      press('ArrowUp');              // (past Render)
      press('ArrowUp');
      press('ArrowUp');
      press('ArrowRight');
      press('ArrowRight');
      [...document.querySelectorAll('.decklight-range .narr-row')].find((n) => /^All slides/.test(n.textContent))?.click();
      await settle();
      // The settings sit between the ranges and the button: ↑ reaches them
      // from the button, and ← → turn the one under the selection.
      // how it renders: frame by frame by default, live capture one choice away
      const selectedRender = () => card()?.querySelector('.range-setting-choices [aria-pressed="true"]')?.textContent ?? '';
      r.defaultsToExact = /^Exact/.test(selectedRender()) && /Live capture/.test(settingRow('Render'));
      press('ArrowRight');           // on the button, ← → change nothing
      r.arrowsLeaveRangesAlone = /MP4/.test(settingRow('Format')) && /With the narration/.test(settingRow('Sound'));
      press('ArrowUp');              // Subtitles
      press('ArrowRight');           // → in the video
      press('ArrowUp');              // Render
      press('ArrowRight');           // → Live capture
      r.canChooseLiveCapture = /^Live capture/.test(selectedRender());
      press('ArrowUp');              // Quality
      press('ArrowUp');              // Format
      press('ArrowRight');           // → MOV
      press('ArrowUp');              // Sound
      press('ArrowRight');           // → without sound, for this video only
      r.soundTurnsOff = /Without sound/.test(settingRow('Sound'));
      press('ArrowLeft');            // ← with the narration again
      press('ArrowRight');           // (a link does not turn: ← → leave it alone)
      press('ArrowLeft');
      r.arrowsTurnTheSettings = /In the video/.test(settingRow('Subtitles')) && /MOV/.test(settingRow('Format'))
        && /With the narration/.test(settingRow('Sound'));
      // a click on a range chooses it, and runs nothing
      [...document.querySelectorAll('.decklight-range .narr-row')].find((n) => /This slide/.test(n.textContent))?.click();
      await settle();
      r.clickChoosesOnly = !!card() && !CALLS.post.some((c) => c.u.includes('/deck/edit/export'))
        && /Export video · slide \d+/.test(go().textContent)
        && /This slide/.test(document.querySelector('.decklight-range .narr-row.narr-cur')?.textContent ?? '');
      for (const ch of '9-99') press(ch);
      const box = () => document.querySelector('.decklight-range input');
      r.typingFillsTheBox = box()?.value === '9-99';
      const enterInBox = () => box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      enterInBox();
      await settle();
      r.badRangeStaysOpen = !!card() && /not a range of this deck/.test(card().textContent);
      r.nothingPostedYet = !CALLS.post.some((c) => c.u.includes('/deck/edit/export'));
      box().value = '2-3';
      enterInBox();
      await settle();
      r.enterChoosesOnly = !!card() && !CALLS.post.some((c) => c.u.includes('/deck/edit/export'))
        && /Export video · slides 2–3/.test(go().textContent) && go().classList.contains('narr-sel');
      press('Enter');                // on the button now: export
      r.closesOnPick = !card();
      const said = () => [...document.querySelectorAll('.decklight-toast')].map((n) => n.textContent);
      r.saysWhatItRenders = said().some((t) => /exporting a video of slides 2–3/.test(t));
      await settle();
      const action = (label) => [...document.querySelectorAll('.toast-act')].find((b) => b.textContent === label);
      r.asksBeforeFixing = said().some((t) => /Missing audio on slides 2, 3/.test(t))
        && !!action('Export anyway') && !!action('Cancel') && !!action('Fix and export');
      action('Fix and export')?.click();
      window.__es.emit('export', { state: 'slide', kind: 'video', phase: 'voice', n: 1, of: 2 });
      r.saysWhereItIs = said().some((t) => /slides 2–3 — voicing 1 of 2/.test(t));
      window.__es.emit('export', { state: 'slide', kind: 'video', phase: 'render', n: 2, of: 2, awake: true, displayAwake: true });
      r.saysTheRenderPhase = said().some((t) => /slides 2–3 — rendering slide 2 of 2/.test(t));
      r.saysTheScreenStaysOn = said().some((t) => /keeping this computer awake and the screen on/.test(t));
      await settle();
      await settle();
      const sent = CALLS.post.filter((c) => c.u.includes('/deck/edit/export')).at(-1)?.body;
      r.postsTheRange = sent?.kind === 'video' && sent.fix && sent.slides === '2-3' && !('narration' in sent)
        && sent.synthesize?.engine === 'piper' && sent.synthesize.model === 'en_US-ryan-high'
        && sent.synthesize.voice === 'en_US-ryan-high' && sent.synthesize.dir === 'voices/en-us-ryan-high'
        && sent.format === 'mov' && sent.quality === 'standard' && sent.subtitles === 'embed'
        && sent.face === 'on' && sent.character === 'viseme'
        && sent.render === 'live';
      r.toldTheTheme = sent?.theme === 'eclipse';
      r.remembersTheFormat = /"format":"mov"/.test(localStorage.getItem('decklight:video-export') ?? '')
        && !/voice|face|sound/.test(localStorage.getItem('decklight:video-export') ?? '');
      r.answered = said().some((t) => /wrote course-02-consumers\.mov/.test(t) && /its voice is in voices\/en-us-ryan-high\//.test(t));
      deck.character.setMode('off');
      r.PASS = Object.entries(r).every(([k, v]) => k === 'PASS' || v === true);
    }
    return true;
  },
});
