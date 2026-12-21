# Changelog

Compiled at release time from the merged PR titles — not updated per PR (see
`CLAUDE.md`). Sections cite SPEC and `MARKETPLACE.md` by mnemonic, never by
number. Each release also has a [GitHub release](https://github.com/decklight/decklight/releases)
carrying the same notes in prose.

## 0.12.0

98 commits landed on main after v0.11.0, including 97 merged pull requests.

### Write and present a dialogue

Give each speaker a voice under **Who speaks** and mark their lines with `@voice:` in the notes. Speakers can take turns within a single build. Use AI voices, record your own lines, or give yourself a part to read live. The deck waits for you to advance when your line comes up. Build one narration track for playback and video, and optionally show speaker names in captions, subtitles and the transcript. See SPEC `DIALOGUE`. [#1377](https://github.com/decklight/decklight/pull/1377) [#1384](https://github.com/decklight/decklight/pull/1384) [#1385](https://github.com/decklight/decklight/pull/1385) [#1387](https://github.com/decklight/decklight/pull/1387)

### Put two presenters on screen

A filmed presenter and an animated character can share a slide, each in their own position. Characters can use a listening pose while someone else speaks. The Narration workspace brings script, voice and on-screen controls together, with camera preview, edge cropping and green or blue screen removal. Decklight uses a matching recorded voice and filmed take for each line. See SPEC `DIALOGUE` and `FACE_LAYOUT`. [#1289](https://github.com/decklight/decklight/pull/1289) [#1290](https://github.com/decklight/decklight/pull/1290) [#1292](https://github.com/decklight/decklight/pull/1292) [#1400](https://github.com/decklight/decklight/pull/1400) [#1408](https://github.com/decklight/decklight/pull/1408)

### Record and review a take from your iPhone

In write mode on a Mac, choose **Pair iPhone** in the recording card and scan the code in Decklight Recorder on your iPhone. The phone shows the current script and captures your voice and face as the deck steps through the beats. Use **Watch recording** to replay the take with sound in the same card. Decklight automatically detects a green backdrop when it saves an iPhone take. The Mac needs FFmpeg, and both devices need to be on the same local network. See SPEC `PRESENTING_VOICE`. [#1414](https://github.com/decklight/decklight/pull/1414)

### Preview and revisit individual edits

In write mode, **History** (`H`) lists the current session’s undo and redo steps above saved versions. Preview a step to see the deck as that edit left it. Press Enter twice to undo or redo up to that step. The steps are available in decks without Git. See SPEC `HISTORY_STEPS`. [#1415](https://github.com/decklight/decklight/pull/1415)

### Check slides against design-system rules

A design system can define drawing rules. `decklight check` reports which slide and element exceed the system’s limits. A design system can also supply character styling and automatic placement defaults. See SPEC `DESIGN_SYSTEM_RULES` and `FACE_LAYOUT`. [#1298](https://github.com/decklight/decklight/pull/1298) [#1404](https://github.com/decklight/decklight/pull/1404)

### Export and present

Video exports use the deck or chapter name, time subtitles to the voice, and animate count-up figures in exact renders. Letter-by-letter titles can fade in with configurable easing and delay. Chapter labels can be enabled when they help the audience follow the talk. See SPEC `PRESENTING_OUTPUT` and `BUILDS`. [#1284](https://github.com/decklight/decklight/pull/1284) [#1287](https://github.com/decklight/decklight/pull/1287) [#1302](https://github.com/decklight/decklight/pull/1302) [#1306](https://github.com/decklight/decklight/pull/1306) [#1310](https://github.com/decklight/decklight/pull/1310) [#1314](https://github.com/decklight/decklight/pull/1314)

### Runtime and compatibility

The CLI now requires Node.js 22 or later. Deck viewers load the presenter runtime, and write mode loads the editor separately. The JavaScript API documents the public instance members. See SPEC `REPO_LAYOUT` and `JS_API`. [#1320](https://github.com/decklight/decklight/pull/1320) [#1333](https://github.com/decklight/decklight/pull/1333) [#1360](https://github.com/decklight/decklight/pull/1360)

<details>
<summary>All 97 merged pull requests</summary>

- test: keep the video stand-in on the screenshot path [#1281](https://github.com/decklight/decklight/pull/1281)
- motion: fade in each letter of a data-write title [#1284](https://github.com/decklight/decklight/pull/1284)
- check: ignore screen-reader copies when measuring slide clipping [#1285](https://github.com/decklight/decklight/pull/1285)
- motion: configure data-write easing and start delay [#1287](https://github.com/decklight/decklight/pull/1287)
- face: preview and key filmed presenters and keep the script under the camera [#1289](https://github.com/decklight/decklight/pull/1289)
- face: suppress colour spill, crop footage and place presenters over slides [#1290](https://github.com/decklight/decklight/pull/1290)
- narration: bring script, voice and presenter editing into one workspace [#1291](https://github.com/decklight/decklight/pull/1291)
- narration: one screen for the slide's beats, voice, presenter and recording [#1292](https://github.com/decklight/decklight/pull/1292)
- narration: let the deck's keys work while the panel is open [#1293](https://github.com/decklight/decklight/pull/1293)
- narration: delete a recorded voice and its files from the voice card [#1294](https://github.com/decklight/decklight/pull/1294)
- narration: Backspace redoes the beat, twice goes a beat back, Shift redoes the slide [#1295](https://github.com/decklight/decklight/pull/1295)
- Support design-system character styling and automatic placement [#1298](https://github.com/decklight/decklight/pull/1298)
- video: name exports after the deck and chapter [#1302](https://github.com/decklight/decklight/pull/1302)
- html: make slide numbering and edit addresses agree [#1304](https://github.com/decklight/decklight/pull/1304)
- video: animate counted figures on the exact export frame clock [#1306](https://github.com/decklight/decklight/pull/1306)
- Keep Decklight editing responsive and edits consistent [#1307](https://github.com/decklight/decklight/pull/1307)
- Improve Decklight editor input and accessibility [#1308](https://github.com/decklight/decklight/pull/1308)
- Make running chapter labels opt-in [#1310](https://github.com/decklight/decklight/pull/1310)
- Fix Decklight S5 edge cases [#1311](https://github.com/decklight/decklight/pull/1311)
- video: subtitles start with the voice and no longer drift [#1314](https://github.com/decklight/decklight/pull/1314)
- Add JavaScript lint and type checks to CI [#1313](https://github.com/decklight/decklight/pull/1313)
- structure: share browser and Node modules [#1315](https://github.com/decklight/decklight/pull/1315)
- edit: share the route contract and bound editor requests [#1317](https://github.com/decklight/decklight/pull/1317)
- narration: sentences end at the danda and other scripts' full stops [#1319](https://github.com/decklight/decklight/pull/1319)
- build: viewers load the presenter only, and the editor arrives as a second file in write mode [#1320](https://github.com/decklight/decklight/pull/1320)
- ports: a server asked for port 0 never settles on one a browser refuses [#1321](https://github.com/decklight/decklight/pull/1321)
- init: --help gives an --inline deck's real size, about 1.4 MB [#1322](https://github.com/decklight/decklight/pull/1322)
- bundle: a stylesheet link is found whatever order its attributes are in, and every relative URL left outside the bundle is named [#1323](https://github.com/decklight/decklight/pull/1323)
- bundle: an inlined stylesheet keeps its media, so a print sheet stays print-only [#1324](https://github.com/decklight/decklight/pull/1324)
- bundle: the command is a row of steps, each testable alone, and its output is unchanged [#1325](https://github.com/decklight/decklight/pull/1325)
- edit: editMain is the route table and the gates, and each section it held is a module of its own [#1326](https://github.com/decklight/decklight/pull/1326)
- edit: a section cannot write the deck without its undo entry, and the bridges test no longer reads this machine's run records [#1327](https://github.com/decklight/decklight/pull/1327)
- edit: the look's marks write the deck through writeRecorded, so only undo/redo holds the bare write [#1328](https://github.com/decklight/decklight/pull/1328)
- edit: browsableUnits, which nothing called, is gone, and edit-catalogs.mjs is linted for unused bindings again [#1329](https://github.com/decklight/decklight/pull/1329)
- edit: createEditMode is the connection and the assembly, and each feature around it is a module of its own [#1330](https://github.com/decklight/decklight/pull/1330)
- spec: JS_API says an underscore property on the instance is not API [#1331](https://github.com/decklight/decklight/pull/1331)
- palette: the commands are data in a module of their own, so a row is added without opening engine.js [#1332](https://github.com/decklight/decklight/pull/1332)
- spec: JS_API lists every public name the instance carries, and a test keeps it so [#1333](https://github.com/decklight/decklight/pull/1333)
- core: the speaker view, the phone remote and the slide-op hooks reach each other through a runtime object, not the public instance [#1334](https://github.com/decklight/decklight/pull/1334)
- core: the editor's tools and the engine's drivers leave the instance, and the harnesses reach them through a test hook [#1335](https://github.com/decklight/decklight/pull/1335)
- test: the instance carries JS_API and the engine's own state, and a test holds every other name to the runtime [#1336](https://github.com/decklight/decklight/pull/1336)
- core: the toasts and the message log leave engine.js for a module of their own [#1337](https://github.com/decklight/decklight/pull/1337)
- core: the slide finder leaves engine.js for a module of its own [#1338](https://github.com/decklight/decklight/pull/1338)
- core: the palette and the settings card leave engine.js as panels of their own [#1339](https://github.com/decklight/decklight/pull/1339)
- core: the touch chrome and the overview leave engine.js for modules of their own [#1340](https://github.com/decklight/decklight/pull/1340)
- core: the help card, the log panel and blackout leave engine.js for modules of their own [#1341](https://github.com/decklight/decklight/pull/1341)
- core: the pinned title, the split and the overflow measure leave engine.js for slide-layout.js [#1342](https://github.com/decklight/decklight/pull/1342)
- core: the video export and bundle cards leave engine.js for export-cards.js [#1343](https://github.com/decklight/decklight/pull/1343)
- core: pinch zoom leaves engine.js for zoom.js [#1344](https://github.com/decklight/decklight/pull/1344)
- core: the layout picker's variants leave engine.js for layout-variants.js [#1345](https://github.com/decklight/decklight/pull/1345)
- core: the deck's own keys leave engine.js for keys.js [#1346](https://github.com/decklight/decklight/pull/1346)
- core: the display ratio and the fit leave engine.js for display.js [#1347](https://github.com/decklight/decklight/pull/1347)
- core: the brand logo leaves engine.js for brand-logo.js [#1348](https://github.com/decklight/decklight/pull/1348)
- core: every toast's duration is a named constant [#1349](https://github.com/decklight/decklight/pull/1349)
- core: the speaker popup's page is a module of its own [#1351](https://github.com/decklight/decklight/pull/1351)
- core: markup built from outside text escapes by default [#1350](https://github.com/decklight/decklight/pull/1350)
- narration: closed captions leave createNarration for narration-captions.js [#1352](https://github.com/decklight/decklight/pull/1352)
- narration: the voice-over hint leaves createNarration for narration-hint.js [#1353](https://github.com/decklight/decklight/pull/1353)
- test: a run's temp files live in one directory, removed when the run ends [#1354](https://github.com/decklight/decklight/pull/1354)
- narration: the recorder card's microphone check leaves createNarration for narration-mic-check.js [#1355](https://github.com/decklight/decklight/pull/1355)
- narration: the rest of createNarration leaves for its parts, one context object each [#1357](https://github.com/decklight/decklight/pull/1357)
- edit: the voice folders following the slides leave editMain for edit-follow.mjs [#1358](https://github.com/decklight/decklight/pull/1358)
- build: the browser bundles carry the edit route table without the server's body schemas [#1359](https://github.com/decklight/decklight/pull/1359)
- build: decklight needs Node 22 or newer, and CI tests on 22 [#1360](https://github.com/decklight/decklight/pull/1360)
- verify: a harness mode that never reports fails alone, and the modes after it still run [#1361](https://github.com/decklight/decklight/pull/1361)
- verify: narration's livetimeout mode is no longer rerun and called stuck when it passes [#1362](https://github.com/decklight/decklight/pull/1362)
- verify: harnesses run side by side, each rendering its pages in one browser [#1363](https://github.com/decklight/decklight/pull/1363)
- edit-e2e: waits on what happened instead of sleeping, and a wait that runs out names it [#1364](https://github.com/decklight/decklight/pull/1364)
- cdp: a harness that has passed exits, even when a Chrome helper holds its stderr [#1365](https://github.com/decklight/decklight/pull/1365)
- verify: edit-e2e runs in the pool, and narration's record group needs no extra budget [#1366](https://github.com/decklight/decklight/pull/1366)
- test: engine-render's modes live one file each, in the group verify runs them in [#1367](https://github.com/decklight/decklight/pull/1367)
- ci: the duration notes say what a pooled verify takes on each runner [#1369](https://github.com/decklight/decklight/pull/1369)
- test: the chart grid, the inspector, the Options tab and five more editor modules each have a unit test [#1370](https://github.com/decklight/decklight/pull/1370)
- test: perf-render times a 200-slide deck's load, steps and overview against a budget [#1372](https://github.com/decklight/decklight/pull/1372)
- ci: the tests run on node 24 as well as the floor, and windows verify gates pull requests again [#1374](https://github.com/decklight/decklight/pull/1374)
- spec: a narration in several voices is specified, ahead of its build (#1375) [#1376](https://github.com/decklight/decklight/pull/1376)
- narration: a notes paragraph can name the voice that says it, typed @voice: (#1375) [#1377](https://github.com/decklight/decklight/pull/1377)
- narration: each beat of a dialogue is spoken live by its own voice, and V → Who speaks lists the deck's voices (#1375) [#1378](https://github.com/decklight/decklight/pull/1378)
- narration: a dialogue's joined track is built voice by voice, rebuilt where it moved, and checked by voice (#1375) [#1379](https://github.com/decklight/decklight/pull/1379)
- video: a deck in several voices exports from its joined track, and a translation copies its voices (#1375) [#1380](https://github.com/decklight/decklight/pull/1380)
- narration: whoever speaks in a dialogue is on screen: their filmed face, their character, or nobody (#1375) [#1381](https://github.com/decklight/decklight/pull/1381)
- character: a character listens while another voice of a dialogue speaks, with a pose of its own (#1375) [#1382](https://github.com/decklight/decklight/pull/1382)
- narration: recording your part of a dialogue records your beats and plays the other voices' lines between them (#1375) [#1383](https://github.com/decklight/decklight/pull/1383)
- narration: a voice mark inside a beat starts a turn, said by its voice live, in the joined track, the video and the recorder (#1375) [#1384](https://github.com/decklight/decklight/pull/1384)
- narration: "labels": true names each voice before its words in captions, subtitles and the transcript (#1375) [#1385](https://github.com/decklight/decklight/pull/1385)
- narration: a voice of a dialogue can be yours to say live: the narration shows your line and waits for → (#1386) [#1387](https://github.com/decklight/decklight/pull/1387)
- narration: the Narration panel names an AI voice's clips that are not the length of their words, and plays each from where it starts [#1388](https://github.com/decklight/decklight/pull/1388)
- narration: building the joined track also cuts the lip-sync of what it built (#1392) [#1394](https://github.com/decklight/decklight/pull/1394)
- narration: More AI voices… under one voice chooses for that voice alone (#1393) [#1395](https://github.com/decklight/decklight/pull/1395)
- narration: each line of a dialogue is redone by the voice that says it (#1391) [#1396](https://github.com/decklight/decklight/pull/1396)
- narration: a deck with voices plays on ⎵, and Who speaks is one list (#1397) [#1398](https://github.com/decklight/decklight/pull/1398)
- narration: two presenters on screen at once, each in its own placement or sharing one (#1399) [#1400](https://github.com/decklight/decklight/pull/1400)
- check: a design system states its drawing rules, and each slide is measured against them (#1403) [#1404](https://github.com/decklight/decklight/pull/1404)
- narration: use recorded voice and film line by line, including dialogue turns (#1407) [#1408](https://github.com/decklight/decklight/pull/1408)
- narration: keep the speaker's character after a filmed turn (#1409) [#1411](https://github.com/decklight/decklight/pull/1411)
- narration: pair an iPhone recorder and replay filmed takes [#1414](https://github.com/decklight/decklight/pull/1414)
- history: the undo steps are listed over the versions in History, each previewed as it left the deck and gone to with ⏎ ⏎ [#1415](https://github.com/decklight/decklight/pull/1415)

</details>

### Additional merge

- Merge commit from fork ([666a9e7d](https://github.com/decklight/decklight/commit/666a9e7d))

## 0.11.0

212 pull requests merged into `main` after v0.10.0, before the release PR.

### Translate a deck and keep its languages in sync

Use `decklight translate talk.html --to fr` or **Languages…** in write mode to translate slide text and speaker notes. Decklight tracks which passages need an update and preserves corrections made to translated text. The language picker moves between the source deck and its translations, and each language has its own narration tracks. See SPEC `TRANSLATIONS`. [#1274](https://github.com/decklight/decklight/pull/1274)

### Edit slides directly in the browser

Add and edit text, tables, charts, formulas, diagrams, pictures, video, and terminal recordings from the editing bar. Use the inspector to set slide backgrounds, transitions, and element options. The **Layout** picker previews the current slide in other layouts and design-system templates. Select several elements on a slide, copy elements between decks, and search the deck with find-and-replace. See SPEC `PRESENTING_EDITING`. [#993](https://github.com/decklight/decklight/pull/993) [#1071](https://github.com/decklight/decklight/pull/1071) [#1056](https://github.com/decklight/decklight/pull/1056) [#1238](https://github.com/decklight/decklight/pull/1238)

### Draw diagrams and edit the order of builds

Drag, resize, group, align, and label shapes in the deck. Connectors follow their shapes, and a token can travel along a connector on a click. The **Builds** tab shows what arrives on each click, pairs steps with narration beats, and lets you reorder steps. Titles can animate letter by letter, and a click can reveal several list items or table rows. See SPEC `SVG_DIAGRAMS` and `BUILDS`. [#999](https://github.com/decklight/decklight/pull/999) [#1176](https://github.com/decklight/decklight/pull/1176) [#1052](https://github.com/decklight/decklight/pull/1052) [#1199](https://github.com/decklight/decklight/pull/1199) [#1277](https://github.com/decklight/decklight/pull/1277)

### Record a voice, place a character, and export video

Record a slide as one take, then retake a beat when needed. Narration recordings follow their slides when a deck is rearranged. The voice panel brings narration and face placement together for presenting and video export. Live narration can fall back to the browser’s system voices. Video adds live capture alongside exact rendering, and exact rendering reuses completed slides. See SPEC `PRESENTING_VOICE` and `PRESENTING`. [#906](https://github.com/decklight/decklight/pull/906) [#912](https://github.com/decklight/decklight/pull/912) [#917](https://github.com/decklight/decklight/pull/917) [#1224](https://github.com/decklight/decklight/pull/1224) [#1237](https://github.com/decklight/decklight/pull/1237)

### Review writing and present more comfortably

Writing tools edit slide copy and speaker notes, with proposed changes reviewed in place before they are applied. Decklight installs separate slide-writing and voiceover skills for supported agents. Presenters can advance with a slide click, control blackout from a clicker, and enlarge notes in the speaker view. Touch controls and reduced-motion support also improved. See SPEC `PRESENTING_EDITING` and `PRESENTING`. [#931](https://github.com/decklight/decklight/pull/931) [#934](https://github.com/decklight/decklight/pull/934) [#1175](https://github.com/decklight/decklight/pull/1175) [#959](https://github.com/decklight/decklight/pull/959) [#967](https://github.com/decklight/decklight/pull/967) [#980](https://github.com/decklight/decklight/pull/980)

### Show data, code, and transcripts

Line charts can show a forecast as a dashed continuation, with shaded bands, markers, and thresholds. Code walkthroughs can show a callout beside each highlighted step. Count-up figures, step indicators, and transcripts of conversations with agents are available as slide content. [#1198](https://github.com/decklight/decklight/pull/1198) [#1193](https://github.com/decklight/decklight/pull/1193) [#1194](https://github.com/decklight/decklight/pull/1194) [#1197](https://github.com/decklight/decklight/pull/1197) [#1200](https://github.com/decklight/decklight/pull/1200)

### Packaging

The npm package ships the attribution file `NOTICE` alongside `LICENSE` and includes an install check for both. [#1279](https://github.com/decklight/decklight/pull/1279)

<details>
<summary>All 212 merged pull requests</summary>

- agents: the agent panel shows the agent's markdown formatted, and every palette row names its keys [#902](https://github.com/decklight/decklight/pull/902)
- cast: a failing script is reported as the script's error, not a decklight bug, and a malformed step is refused before anything runs [#904](https://github.com/decklight/decklight/pull/904)
- agents: an agent the deck starts can render it again, off open's leash and allowed to run npx decklight@latest [#905](https://github.com/decklight/decklight/pull/905)
- narration: with no bridge running, the live voice speaks through the browser's own system voices [#906](https://github.com/decklight/decklight/pull/906)
- check: a quick fix is reviewed side by side before it lands — approve, reject or adjust each slide, then apply as one undo entry and commit [#909](https://github.com/decklight/decklight/pull/909)
- commit-split: "write it for me" reads an agent's range (1-10 | …) and says when it couldn't read the answer [#910](https://github.com/decklight/decklight/pull/910)
- history: the preview walks every build, and its toggles say what they do [#911](https://github.com/decklight/decklight/pull/911)
- record: a slide is one take every visit, and any beat can be taken again [#912](https://github.com/decklight/decklight/pull/912)
- agents: an agent's report is read once its output has, not at its exit [#913](https://github.com/decklight/decklight/pull/913)
- video: a slide that moves is filmed moving — SMIL, CSS animations and build transitions play in the mp4 instead of freezing to a still [#915](https://github.com/decklight/decklight/pull/915)
- narration: inserting, deleting or moving a slide renumbers the voice folders, so recordings stay on their slides (#916) [#917](https://github.com/decklight/decklight/pull/917)
- agents: decklight's agent runs on a model you choose, remembered per agent, without touching your own Claude Code default [#921](https://github.com/decklight/decklight/pull/921)
- record: film your face with the recording, and place it per slide or beat in the deck and its video [#922](https://github.com/decklight/decklight/pull/922)
- narration: an agent edit that adds, removes or moves slides renumbers the voice folders too, and realign places stale recordings across an insert [#923](https://github.com/decklight/decklight/pull/923)
- narration: the V panel lists voices, and each voice's card is the fix — re-record your own, re-voice a synthesized one (#919) [#924](https://github.com/decklight/decklight/pull/924)
- narration: navigating while paused stays paused, and re-recording a beat-less slide no longer turns a track's segments off [#927](https://github.com/decklight/decklight/pull/927)
- record: warns before a take whose [click] markers don't match the slide's builds, and check counts them in the browser [#930](https://github.com/decklight/decklight/pull/930)
- narration: a script rewrite is held for review before it lands, and an A ask is too by default [#931](https://github.com/decklight/decklight/pull/931)
- narration: the review lists its slides, reads a script rewrite as text, and plays the proposed script in the live voice [#932](https://github.com/decklight/decklight/pull/932)
- narration: the writing tools have one home, a picker that asks which tool and which slides from every entry point [#933](https://github.com/decklight/decklight/pull/933)
- writing: four tools for the words on the slide, tighten, fix typos, match the script, custom, run by run and reviewed before they land [#934](https://github.com/decklight/decklight/pull/934)
- check: Explain further beside Fix it, read-only, and one sparkle icon on every AI action [#936](https://github.com/decklight/decklight/pull/936)
- density: a template's number, eyebrow and subtitle slots are not paragraphs, so module titles stop reading as crowded [#938](https://github.com/decklight/decklight/pull/938)
- overview: thumbnails keep their arrowheads, masks and clips, since each clone's svg ids are its own instead of resolving to the hidden stage copy [#939](https://github.com/decklight/decklight/pull/939)
- review: the slide's changed words are marked where they sit, down to the letter, and a punctuation-only change says so [#941](https://github.com/decklight/decklight/pull/941)
- review: a changed slide opens on the build where the change shows, and its builds step in place [#943](https://github.com/decklight/decklight/pull/943)
- review: ← → step builds and ⇧← ⇧→ step slides, in the review, presenting and the speaker view [#945](https://github.com/decklight/decklight/pull/945)
- writing: a script tool that rewords the notes to agree with what the slide shows [#946](https://github.com/decklight/decklight/pull/946)
- notes: the card shows the whole slide or only the build on screen, its part cut at the [click] lines [#947](https://github.com/decklight/decklight/pull/947)
- writing: Writing tools… in the notes card, with Rewrite and Match slide one click away, Rewrite on just the selected words [#948](https://github.com/decklight/decklight/pull/948)
- tts: elevenlabs narration defaults to eleven_v4_turbo, so a deck voiced with no setup answers sooner [#950](https://github.com/decklight/decklight/pull/950)
- edit: a reload waits for what is typed, a failed save keeps the words, and the page says when the server is gone [#951](https://github.com/decklight/decklight/pull/951)
- narration: voice tracks follow slides added, removed or moved by an edit from outside the server [#955](https://github.com/decklight/decklight/pull/955)
- review: ← → step only the builds a change shows, W walks every one [#957](https://github.com/decklight/decklight/pull/957)
- edit: esc never throws a draft away, and a dropped file that is not a picture no longer replaces the deck [#953](https://github.com/decklight/decklight/pull/953)
- edit: undoing an agent keeps the author's edits made while it ran, and undo says what it undid and goes to that slide [#952](https://github.com/decklight/decklight/pull/952)
- present: a click on the slide advances, a clicker's . blacks out, S is the speaker view, and ⌘K opens the palette [#959](https://github.com/decklight/decklight/pull/959)
- present: the speaker window obeys a clicker's keys, comes to the front when asked again, and reconnects after a reload [#960](https://github.com/decklight/decklight/pull/960)
- onboarding: ? and / on the welcome card open what they name, viewers get a short card, authors get the editing tour first, and the voice hint plays [#962](https://github.com/decklight/decklight/pull/962)
- edit: ⌘⏎ with nothing to save no longer goes fullscreen in write mode, and a check-panel fix is ⌘⏎, not a bare f [#963](https://github.com/decklight/decklight/pull/963)
- present: A− / A+ size the notes text in the speaker view and the notes card [#964](https://github.com/decklight/decklight/pull/964)
- dock: a floating panel dragged out of the browser opens in a window of its own [#966](https://github.com/decklight/decklight/pull/966)
- touch: a ⋯ menu for everything past next and back, a hint to turn the phone, finger-sized arrows, and no stray swipes [#967](https://github.com/decklight/decklight/pull/967)
- help: short groups, the writing keys only where the deck can be written, and the chords spelled for this machine [#968](https://github.com/decklight/decklight/pull/968)
- palette: group headings and plainer names, and the palette and finder take a paste, an accented letter and a phone's keyboard [#969](https://github.com/decklight/decklight/pull/969)
- help: the key groups are divs, so slide styles no longer restyle the help card [#972](https://github.com/decklight/decklight/pull/972)
- edit: a Build button on the editing bar with the current effect ticked, and Stop where you watch an agent run [#971](https://github.com/decklight/decklight/pull/971)
- builds: a draw step hides its fills until its click [#974](https://github.com/decklight/decklight/pull/974)
- git: commit subjects name a slide by its title, or a few words when it has none, never by its number [#976](https://github.com/decklight/decklight/pull/976)
- edit: editing text has its own look, every panel opens in the same place, and the panel the keyboard goes to is marked [#977](https://github.com/decklight/decklight/pull/977)
- chrome: one look for Decklight's own controls, presenter-only messages small, errors that look like errors, and one slide counter [#979](https://github.com/decklight/decklight/pull/979)
- edit: slide changes update the page in place, a delete has an Undo button, failures are said in full, and Undo greys out when there is nothing to undo [#978](https://github.com/decklight/decklight/pull/978)
- a11y: slide changes are announced, pickers and cards read as lists and dialogs, one focus ring, and matching-element animation respects reduced motion [#980](https://github.com/decklight/decklight/pull/980)
- svg: a shape waiting at scale(0) for its build keeps its own fill instead of taking the nested tone of the panel it starts from [#982](https://github.com/decklight/decklight/pull/982)
- ci: the Claude workflows run on Opus 5.5 instead of Fable 5 [#983](https://github.com/decklight/decklight/pull/983)
- ci: the babysitter, rebase and grooming loops wake on events instead of timers [#984](https://github.com/decklight/decklight/pull/984)
- ci: webkit launches again: the Playwright browser cache is keyed per runner image [#985](https://github.com/decklight/decklight/pull/985)
- edit: elements move within a slide, from the menu, with ⌥↑/⌥↓ and by dragging the handle [#992](https://github.com/decklight/decklight/pull/992)
- test: serve-runtime closes every connection, so a bigger runtime no longer hangs the file [#989](https://github.com/decklight/decklight/pull/989)
- edit: on a slide with a background picture or hero logo, an edit lands on the element clicked, not the one after it [#990](https://github.com/decklight/decklight/pull/990)
- edit: selected words become a link with ⌘K or the pill, and a link is edited or removed in place [#991](https://github.com/decklight/decklight/pull/991)
- edit: add headings, text, lists, quotes, tables, code, columns, diagrams and charts to a slide from the bar, ready to type [#993](https://github.com/decklight/decklight/pull/993)
- edit: lists and tables type like a document: Enter makes the next point, Tab nests it, Control-Shift-↑ / ↓ moves it, Tab walks a table's cells [#994](https://github.com/decklight/decklight/pull/994)
- edit: a picture is resized by its corners, its alt text edited and its file replaced in the inspector, captioned, or made the slide's background, all shown at once [#995](https://github.com/decklight/decklight/pull/995)
- edit: a chart's numbers are edited as a grid in the inspector's data tab, drawn at once and saved in place [#996](https://github.com/decklight/decklight/pull/996)
- edit: a diagram's shapes drag, resize, and are added and duplicated from the element menu [#997](https://github.com/decklight/decklight/pull/997)
- edit: a diagram's wires stay attached to the shapes they join, drawn from a dot, rerouted by a move, with guides that snap [#999](https://github.com/decklight/decklight/pull/999)
- test: write mode is driven against a real edit server and read back from the deck file [#1000](https://github.com/decklight/decklight/pull/1000)
- edit: one way to address an edit in the file, one way to post it from the page, one way to refresh a slide [#1001](https://github.com/decklight/decklight/pull/1001)
- edit: one short element menu for every element, and each action works the same from every door [#1002](https://github.com/decklight/decklight/pull/1002)
- docs: the README, the site, the glossary, the editing tour and the agent skill describe the editor as it now is [#1003](https://github.com/decklight/decklight/pull/1003)
- test: soak waits for the no-trust label's verdict on the runtime, not its heading [#1004](https://github.com/decklight/decklight/pull/1004)
- tts: a tone reaches ElevenLabs as a short cue cut at a word, and a cut tone is said [#1007](https://github.com/decklight/decklight/pull/1007)
- narration: the V panel says whose voice each one is and how it arrives, with the fix on the row [#1010](https://github.com/decklight/decklight/pull/1010)
- narration: captions can be made smaller or larger from the V panel [#1011](https://github.com/decklight/decklight/pull/1011)
- narration: after recording, your face is placed slide by slide from the V panel, in any corner, full screen at a zoom, or hidden [#1012](https://github.com/decklight/decklight/pull/1012)
- shapes: a wire's end, a move and a resize stop at the edge of the diagram, so nothing is written past the viewBox (#1013) [#1015](https://github.com/decklight/decklight/pull/1015)
- editor: a selected wire glows along its stroke instead of wearing a box, its ⋯ by the middle of the line (#1014) [#1016](https://github.com/decklight/decklight/pull/1016)
- publish: --audio carries the narration inside the published page, so a published talk speaks [#843](https://github.com/decklight/decklight/pull/843)
- code: data-fit sizes a code block to the room its slide gives it [#961](https://github.com/decklight/decklight/pull/961)
- tts: short sentences go at robust on ElevenLabs, and a take that is not its text's length is sampled again [#1008](https://github.com/decklight/decklight/pull/1008)
- edit: an outside save patches the changed slide in place and goes to it [#1019](https://github.com/decklight/decklight/pull/1019)
- panels: one frame for the six panels beside the slide, a docked panel resized by its edge, and the deck's chrome clear of the gutter [#1017](https://github.com/decklight/decklight/pull/1017)
- check: --watch re-runs the check each time the deck is saved [#1020](https://github.com/decklight/decklight/pull/1020)
- init: --starter full writes one slide per feature, each naming the SPEC section to read [#1023](https://github.com/decklight/decklight/pull/1023)
- edit: a clipped slide shows a badge on its number while you edit [#1018](https://github.com/decklight/decklight/pull/1018)
- edit: open a slide or an element in your code editor at its line [#1022](https://github.com/decklight/decklight/pull/1022)
- narration: eleven more live-voice tones, listed under presenting, moods and for a laugh [#1009](https://github.com/decklight/decklight/pull/1009)
- present: ⇧F hides the arrows and slide number while the speaker view is open, not only in fullscreen [#965](https://github.com/decklight/decklight/pull/965)
- check: a misspelled attribute, build effect or configuration key gets a finding with what was meant [#1021](https://github.com/decklight/decklight/pull/1021)
- vscode: typing data- in VS Code completes what Decklight reads, and dl- snippets write a slide, a build, a diagram [#1024](https://github.com/decklight/decklight/pull/1024)
- edit: the attribute writer can write a bare attribute, so a build's stay or a video's controls is written as its name alone [#1031](https://github.com/decklight/decklight/pull/1031)
- inspector: its tabs are a list a feature adds its own to, and the bar can show with nothing selected [#1032](https://github.com/decklight/decklight/pull/1032)
- slide: Hide this slide and Unhide this slide are rows of the Slide menus, not only the palette [#1037](https://github.com/decklight/decklight/pull/1037)
- inspector: a Slide tab sets the slide's chapter, transition, hidden and planned time in place [#1038](https://github.com/decklight/decklight/pull/1038)
- slide: a chapter set in the Slide tab reloads the deck to show it, and a typed field is never written twice [#1040](https://github.com/decklight/decklight/pull/1040)
- edit: a slide marked for math opens its title and plain text for typing, and says why a formula does not [#1034](https://github.com/decklight/decklight/pull/1034)
- inspector: the Slide tab sets the slide's background, its picture or video, fit, position and dim [#1041](https://github.com/decklight/decklight/pull/1041)
- edit: adding with a column selected lands inside that column, and the slide keeps its two columns [#1035](https://github.com/decklight/decklight/pull/1035)
- builds: a step still to come is dimmed and clickable in write mode, and Build ▸ writes the one attribute to what is selected [#1039](https://github.com/decklight/decklight/pull/1039)
- diagram: a wire or a line can be dashed or dotted, and a box rounded or a pill [#1036](https://github.com/decklight/decklight/pull/1036)
- check: two findings about two shapes read as two, each naming its element and quoting what it found (#1033) [#1045](https://github.com/decklight/decklight/pull/1045)
- inspector: a Builds tab lists the slide's clicks in play order, with the beat each one goes with, and a row steps the slide to it [#1044](https://github.com/decklight/decklight/pull/1044)
- edit: a formula opens as its TeX source, is typeset again on save, and says when it does not parse [#1042](https://github.com/decklight/decklight/pull/1042)
- inspector: the Slide tab sets the slide's morph, title pin, subtitle and narration pauses [#1043](https://github.com/decklight/decklight/pull/1043)
- present: a video on a slide stops when its slide is left, and plays on arrival only when it asked [#1049](https://github.com/decklight/decklight/pull/1049)
- builds: a step's effect, there from the start, one step or one an item, and Animate ▸, each set in place from the Builds tab or the menu [#1047](https://github.com/decklight/decklight/pull/1047)
- edit: a paste while typing brings the words and their emphasis, never the other app's font, size or colour [#1046](https://github.com/decklight/decklight/pull/1046)
- spec: PRESENTING_EDITING one sentence per line, verify groups one mode per line [#1053](https://github.com/decklight/decklight/pull/1053)
- diagram: add a diamond, hexagon, cylinder, document, note or cloud, each resizing in its form with wires stopping at its outline [#1048](https://github.com/decklight/decklight/pull/1048)
- deck: Deck settings… sets the deck's title, transition, slide numbers, arrows, pinning, logo and narration pauses in its file [#1050](https://github.com/decklight/decklight/pull/1050)
- builds: a Builds tab row is dragged to play elsewhere or dropped onto another to arrive with it, nothing on the slide moving [#1052](https://github.com/decklight/decklight/pull/1052)
- edit: highlight, strike through, superscript and subscript while typing, the highlight a tint of the theme's accent [#1054](https://github.com/decklight/decklight/pull/1054)
- edit: Find and replace… finds a phrase in the deck's text and replaces one match or all of them in one undo [#1056](https://github.com/decklight/decklight/pull/1056)
- builds: a stroke in a draw build is drawn in even stages and at a pace, set from the Builds tab [#1057](https://github.com/decklight/decklight/pull/1057)
- diagram: a label wraps to fit its shape, ⇧⏎ makes a line, a resize re-wraps it, and one that cannot fit is flagged [#1055](https://github.com/decklight/decklight/pull/1055)
- inspector: an Options tab sets a code block's language, line numbers, fit and line steps [#1051](https://github.com/decklight/decklight/pull/1051)
- tables: a column aligned, the header row turned on or off, and a column's width dragged at its edge, each one write [#1059](https://github.com/decklight/decklight/pull/1059)
- edit: Turn into ▸ makes a text block a heading, a quote or a list and back, its words and emphasis kept [#1058](https://github.com/decklight/decklight/pull/1058)
- edit: a picture on the clipboard pastes onto the slide as a dropped one does, its alt left empty for a name like image.png [#1061](https://github.com/decklight/decklight/pull/1061)
- inspector: a chart's Data tab sets its shape (wide, standard, square, tall) and its legend [#1062](https://github.com/decklight/decklight/pull/1062)
- edit: a block has side handles that set how wide it may be, and a diagram or a web page resizes from its corners like a picture [#1064](https://github.com/decklight/decklight/pull/1064)
- diagram: a shape goes to the front or the back, and the slide's builds play the same clicks as before [#1060](https://github.com/decklight/decklight/pull/1060)
- edit: Picture ▸ fits a picture whole or fills a frame, shows it from one of nine places, and rounds its corners [#1065](https://github.com/decklight/decklight/pull/1065)
- edit: a second click on a column selects the block in it, and that block moves, duplicates, builds and goes where it is [#1067](https://github.com/decklight/decklight/pull/1067)
- inspector: a scatter chart opens in the Data tab as x / y pairs per series, with its axis titles [#1066](https://github.com/decklight/decklight/pull/1066)
- character: the recorded-track check waits on nothing the harness clock can outrun, so recWarmsAheadOnce stops failing under load [#1068](https://github.com/decklight/decklight/pull/1068)
- diagram: a canvas's edges give the drawing more room or take empty room away, and Fit the canvas trims it to the drawing [#1069](https://github.com/decklight/decklight/pull/1069)
- edit: Add ▾ › Formula puts a formula on the slide, marks the slide for math in the same write, and opens its TeX [#1070](https://github.com/decklight/decklight/pull/1070)
- edit: ⇧-click selects several elements of a slide, and Remove, Duplicate, Move, Paste style, Colors and Type act on all of them as one undo [#1071](https://github.com/decklight/decklight/pull/1071)
- edit: words pasted from another app outside typing become a paragraph, or a list when they are several lines [#1073](https://github.com/decklight/decklight/pull/1073)
- diagram: restore the canvas and the recorded-track fix that #1071 undid [#1075](https://github.com/decklight/decklight/pull/1075)
- edit: copy, cut and paste an element, here or in another deck, cleaned on the way in [#1072](https://github.com/decklight/decklight/pull/1072)
- edit: Add ▾ › Video copies an mp4 or webm beside the deck and places it, and its Options set file, controls, loop, muted, play on arrival and poster [#1074](https://github.com/decklight/decklight/pull/1074)
- edit: several selected paragraphs turn into one list or one quote, in one write [#1076](https://github.com/decklight/decklight/pull/1076)
- edit: a right-click inside a selected column opens the menu on the block in it, the one its handle carries [#1080](https://github.com/decklight/decklight/pull/1080)
- builds: a point typed into a list whose build order was written plays right after the point before it, every other step where it was [#1081](https://github.com/decklight/decklight/pull/1081)
- edit: copy and paste a slide, with its notes, after a slide here or in another deck [#1077](https://github.com/decklight/decklight/pull/1077)
- builds: a draw stop is placed by clicking on the stroke where a stage should end [#1082](https://github.com/decklight/decklight/pull/1082)
- edit: a bare column wrapped to take a new block keeps its look, its blocks across the column's width [#1083](https://github.com/decklight/decklight/pull/1083)
- edit: Add ▾ › Terminal recording places one of the recordings beside the deck, and its Options set how it plays [#1084](https://github.com/decklight/decklight/pull/1084)
- edit: copy and cut several selected elements at once, pasted back in the slide's order [#1085](https://github.com/decklight/decklight/pull/1085)
- edit: Add ▾ › Web page frames an https address on the slide, and its Options and Check deck say where it is blank [#1086](https://github.com/decklight/decklight/pull/1086)
- themes: a generated theme keeps a highlight's muted words readable, with a lighter tint where it needs one [#1087](https://github.com/decklight/decklight/pull/1087)
- diagram: several shapes selected together move, nudge, line up, space evenly and size alike, and are recoloured, duplicated or removed as one [#1078](https://github.com/decklight/decklight/pull/1078)
- colors: a fill picked for a shape stays through the next repaint of its diagram [#1079](https://github.com/decklight/decklight/pull/1079)
- verify: the 88-mode authoring group is three groups by concern, and the builds group takes the Builds tab's, so none outgrows a runner's budget [#1088](https://github.com/decklight/decklight/pull/1088)
- diagram: a wire takes a label at its middle that follows it when its ends move or its route changes, and slides along it [#1063](https://github.com/decklight/decklight/pull/1063)
- docs: a research report on writing slide content and voiceover scripts, the basis for two writing skills [#1173](https://github.com/decklight/decklight/pull/1173)
- skills: two writing skills beside the authoring one, for what goes on a slide and for what is said over it [#1174](https://github.com/decklight/decklight/pull/1174)
- skills: codex, opencode and bob get the two writing skills too, as files their AGENTS.md section names [#1175](https://github.com/decklight/decklight/pull/1175)
- diagram: shapes are grouped and taken apart, a group is picked whole and then one level a click, and a <g> the author wrote can be selected whole or made a group (#1170) [#1176](https://github.com/decklight/decklight/pull/1176)
- builds: a row reads at the panel's docked width, its beat under what arrives and its tools under both [#1177](https://github.com/decklight/decklight/pull/1177)
- diagram: grouping in a diagram that builds keeps every click, "all at once" makes a group one step on its first member's click, and Ungroup keeps the clicks too (#1170) [#1178](https://github.com/decklight/decklight/pull/1178)
- code: a data-lines walk can end with every line lit, with no extra click (#1186) [#1191](https://github.com/decklight/decklight/pull/1191)
- code: data-fit="fill" grows short code into the room the slide gives it, up to --code-max-size, and still shrinks long code (#1185) [#1192](https://github.com/decklight/decklight/pull/1192)
- code: each line step can carry a callout beside the lines it lights, with no extra click (#1182) [#1193](https://github.com/decklight/decklight/pull/1193)
- figure: one oversized number with its label, sized by the theme and clamped to its column, that can count up when it arrives (#1181) [#1194](https://github.com/decklight/decklight/pull/1194)
- figure: the count harnesses keep motion on where the runner asks for reduced motion (#1181) [#1195](https://github.com/decklight/decklight/pull/1195)
- builds: rows of a table or points of a list can arrive on one click, from the Builds tab or Build ▸ (#1187) [#1196](https://github.com/decklight/decklight/pull/1196)
- deck: a run of slides shows where it is, step 3 of 7 with its group, drawn by the runtime so it renumbers itself (#1188) [#1197](https://github.com/decklight/decklight/pull/1197)
- charts: a line can turn dashed at now and carry a shaded band, with markers and a threshold, so a forecast is a chart block (#1189) [#1198](https://github.com/decklight/decklight/pull/1198)
- builds: a token travels along a wire that is already drawn, so a click can show a message moving from one node to the next (#1180) [#1199](https://github.com/decklight/decklight/pull/1199)
- conversation: turns between a user, an agent and its tools drawn as a transcript that builds one turn a click (#1179) [#1200](https://github.com/decklight/decklight/pull/1200)
- check: a diagram cut off by its template slot is reported, and a slot's lone diagram shrinks to fit under a two-line title (#1183) [#1201](https://github.com/decklight/decklight/pull/1201)
- print: a box a deck fades in with its own keyframes prints arrived, and check names what still prints invisible (#1184) [#1202](https://github.com/decklight/decklight/pull/1202)
- serve: a deck with no doctype is served and rendered in standards mode, so its table text takes the theme's colour (#1190) [#1203](https://github.com/decklight/decklight/pull/1203)
- charts: the Data tab sets where a line turns dashed, the now and threshold rules, and adds a band series (#1189) [#1204](https://github.com/decklight/decklight/pull/1204)
- code: a narrow stepped block keeps and prints every callout without covering its code (#1182) [#1205](https://github.com/decklight/decklight/pull/1205)
- fit: a diagram in a wrapper or a split column shrinks under a long title instead of being cut (#1183) [#1206](https://github.com/decklight/decklight/pull/1206)
- check: the Check deck panel names a slide whose content would print invisible (#1184) [#1207](https://github.com/decklight/decklight/pull/1207)
- render: a table takes its size from the slide and its cells set the smaller text, so it reads the same with or without a doctype (#1190) [#1208](https://github.com/decklight/decklight/pull/1208)
- skills: a slide's headline follows its job, so a build-up slide no longer gives its answer away (#1210) [#1212](https://github.com/decklight/decklight/pull/1212)
- overflow: a template frame's padded foot is no longer reported as clipped content (#1209) [#1211](https://github.com/decklight/decklight/pull/1211)
- draw: a rounded rect leaves no speck of stroke on a step not yet built (#1214) [#1215](https://github.com/decklight/decklight/pull/1215)
- editbar: hide the steps still to come in write mode, to step a slide as the audience sees it [#1217](https://github.com/decklight/decklight/pull/1217)
- video: lip-sync animated characters in exports [#1221](https://github.com/decklight/decklight/pull/1221)
- narration: keep note paragraphs in prompts and captions [#1222](https://github.com/decklight/decklight/pull/1222)
- character: the 2D character follows a slide's data-face, so it can fill the screen without a filmed face (#1218) [#1223](https://github.com/decklight/decklight/pull/1223)
- video: follow slide face placement for 2d characters [#1226](https://github.com/decklight/decklight/pull/1226)
- Describe the selected track in the video export face row [#1228](https://github.com/decklight/decklight/pull/1228)
- Show custom tone text on the live voice card [#1230](https://github.com/decklight/decklight/pull/1230)
- Add shared face and character placement controls [#1231](https://github.com/decklight/decklight/pull/1231)
- Preview face and character placement while editing [#1233](https://github.com/decklight/decklight/pull/1233)
- Keep face placement in sync while narration is paused [#1235](https://github.com/decklight/decklight/pull/1235)
- video: speed up exact rendering and add live capture [#1237](https://github.com/decklight/decklight/pull/1237)
- layout: Layout opens a picker of this slide in each template and layout, and can take a slide out of its template (#1133) [#1238](https://github.com/decklight/decklight/pull/1238)
- edit: tabs of a deck share one event stream, so six tabs no longer starve every editor read [#1242](https://github.com/decklight/decklight/pull/1242)
- layout: space on a tile opens a large preview of the slide in that template or layout [#1243](https://github.com/decklight/decklight/pull/1243)
- lipsync: a viseme file is checked against its audio, so a re-recorded slide never plays the old take's mouth [#1245](https://github.com/decklight/decklight/pull/1245)
- lipsync: recording audio for a 2D character cuts its lip-sync too, and the voice card offers to update stale lip-sync [#1246](https://github.com/decklight/decklight/pull/1246)
- narration: one panel asks who speaks and who is on screen, and the video export follows it [#1224](https://github.com/decklight/decklight/pull/1224)
- video: check narration before recording and clarify export progress [#1249](https://github.com/decklight/decklight/pull/1249)
- narration: preserve the voice used to record each track [#1252](https://github.com/decklight/decklight/pull/1252)
- video: a live capture that stalls stops with the slide and the cause instead of writing a frozen video [#1255](https://github.com/decklight/decklight/pull/1255)
- narration: a take retries failed sentences, and the done card names the slides it did not save [#1256](https://github.com/decklight/decklight/pull/1256)
- Keep Decklight awake during exports and restore status on reconnect [#1259](https://github.com/decklight/decklight/pull/1259)
- Run required Ubuntu render checks in parallel [#1260](https://github.com/decklight/decklight/pull/1260)
- Run Windows unit tests on two parallel runners [#1261](https://github.com/decklight/decklight/pull/1261)
- Spread required Ubuntu render checks across six shards [#1263](https://github.com/decklight/decklight/pull/1263)
- Keep displays awake during live video capture [#1264](https://github.com/decklight/decklight/pull/1264)
- narration: the voice is asked for the deck's language [#1268](https://github.com/decklight/decklight/pull/1268)
- Keep selected slide content over a full-screen narrator (#1266) [#1267](https://github.com/decklight/decklight/pull/1267)
- spec: draft of a deck in several languages (TRANSLATIONS) [#1269](https://github.com/decklight/decklight/pull/1269)
- narration: a deck in another language has its own tracks [#1270](https://github.com/decklight/decklight/pull/1270)
- narration: the browser's own voice is not said to be untold the deck's language [#1271](https://github.com/decklight/decklight/pull/1271)
- character: without Rhubarb, the 2D character's mouth is read from the voice, in the deck, the video and decklight lipsync [#1257](https://github.com/decklight/decklight/pull/1257)
- test: the suite passes on a Windows machine that has the optional tools installed [#1272](https://github.com/decklight/decklight/pull/1272)
- spec: translating a deck has a screen in write mode (TRANSLATE_PANEL, draft) [#1273](https://github.com/decklight/decklight/pull/1273)
- translate: a deck in several languages, from the command to the video [#1274](https://github.com/decklight/decklight/pull/1274)
- motion: animate titles from plain text [#1277](https://github.com/decklight/decklight/pull/1277)
- npm: ship the notice file [#1279](https://github.com/decklight/decklight/pull/1279)

</details>

## 0.10.0

Fifty-seven commits since 0.9.0, counting this one. 0.9.0 gave a deck a
design system, a marketplace and a voice. This release is about what happens
**the week after**: the design system ships a new major and the deck is
**told, once, and migrated** by your agent; the marketplace moves and **one
screen** says which catalogs are behind; and the voice is **yours**, recorded a
slide at a time with a count-in, re-recorded a beat at a time, and checked
against the notes it read. Under all three, **Check deck…** became the one
problems panel, each finding with the fix it would apply.

### Your own voice, recorded properly (SPEC `PRESENTING_VOICE`)

`decklight narrate --mic` (or `V` → Record this deck… → With your voice) was a
single card that asked everything at once. It is now three cards and a review.

The **plan card** lists every slide with what the folder already holds for it
(recorded, not recorded, notes or `[click]` moved since), scopes a take to the
whole deck, only what is missing or changed, this slide or a range, and checks
the microphone's level before the first slide rather than after it (#862). A
start-at row picks any beat of any slide, and an end stepper stops the take
there, so one fluffed sentence in the middle of a slide is redone on its own
and the beats either side are kept byte for byte (#855, #868; `--slides N
--beats k-l` from the command line).

A **take is a whole slide** by default: counted in once, read straight
through, `→` revealing the next build and cutting the beat file there while
the recording runs on. `--takes beat` keeps the old stop-and-count at every
`[click]` (#858). Every take is counted in, so the keystroke is never in the
audio; the count-in is 3 s, 1 s or off (`--countdown N`), `←` re-records the
slide before, and the card picks noise suppression and 48 kHz (#852, #857).
The **recording card** keeps the words largest and lays the take out around
them: REC and its clock, the level meter, the beats already read and when you
cut each, the beats to come (#872). **`E`** opens the beat's words in a box,
saves them to the deck's notes, and records the beat again (#863). The
**phone remote** ends and retakes a beat, so recording needs no keyboard at
all (#849). The **done card** is a review: every slide played back or redone,
and the deck pointed at the folder in one edit (#876).

Your voice records into **`voices/me`** by default, and recording again
refreshes it rather than proposing `voices/me-2` (#854). It **keeps the script
it read**: each slide's `[click]` split is written to the folder's manifest,
and `V` and **`decklight narrate --check`** say which slides' notes or split
moved on since, with the command that re-records them (#856). And it
**exports**: a folder with no manifest renders off the disk, and the video
card offers it as *My voice* (#853).

### A design system's next major (SPEC `DESIGN_SYSTEM_MIGRATIONS`, `DESIGN_SYSTEMS`)

A new SPEC section. A deck **records the version** of each design system it
took (`designSystemVersions`), and a package **declares what each major
renamed** (roles, tokens, classes, themes, and the skill that knows the rest),
checked by the admission gate under a new `migration` rule (#883). A deck
behind is told **once**, in one sentence everywhere: `check`'s `ds-behind`, a
toast in write mode, and *this deck is now behind* in what's new after a
marketplace update (#883, #891).

**Migrate** is offered on all three, and runs in the agent panel: with the
skill and an agent, the agent runs `design-system migrate` and then the
skill's judgement calls; without, the server applies the renames itself. One
commit, one undo for the deck and the stylesheets it links (#891). The agent's
report shows from its start, the commit keeps the version, and nothing is left
in the project (#895). A job that needs a **skill the agent lacks** offers to
install it first, for every project or this one, and Migrate still reaches
the skill where it is when you decline (#898).

A diagram on a templated slide is picked, labelled and recoloured in place,
no longer mistaken for the template's own decoration (#832).

### Marketplaces… (SPEC `MARKETPLACES_SCREEN`)

A new SPEC section. A marketplace **registers from inside the deck**, and the
pickers list it at once (#839). That card became **one screen** for every
catalog: `C` asks each source whether it moved (**`decklight marketplace
outdated`**, a `git ls-remote`, nothing fetched), `⏎` or `U` updates, and
**what's new** lists the entries added, gone and newer than what you installed
(#877). It reads as a list with a state pill per row (#878), and the add view
shows one example of each form and takes `--branch` (#879). An **opt-in check
when decklight starts** (`decklight marketplace auto-check on`, or `O` on the
screen) runs at most twice a day and offers what the open deck uses in one
toast; nothing is ever updated by itself (#896).

A GitHub repository is one catalog whether it was added by SSH URL or as
`owner/repo` (#870), and a second entry from a catalog the deck records in
SSH form keeps the deck's name for it (#875).

### Skills reach the agents (PLATFORM `UNITS#REST`)

`decklight library add skill` used to write a folder no agent reads. An
installed skill is now copied into `.claude/skills/`, listed in each
`AGENTS.md` that has the Decklight section, and named by the authoring skill
(#882). It is copied only into a project that already has an agent setup, so
no stray `.claude/` appears anywhere else (#885).

### Check deck…: one problems panel (SPEC `PRESENTING_EDITING`)

**Check deck…** docks like the other panels and lists **every** finding: the
page's measurements, the file's half (head-level and deck-wide findings
included, from the same rules as `check --json`) and the agent review's. Each
row says what its fix will do. Deterministic fixes (Migrate, the brand's
theme, a renamed role) are applied by the server; judgement fixes go to the
agent as an ordinary ask. Either way: one undo entry, one commit (#892).

### Editing

- A **long job can be stopped** without stopping the server: a video, PDF or
  PowerPoint export, an agent's edit, a script rewrite or a review. `/` →
  **Stop …** (SPEC `PRESENTING_OUTPUT`, #866).
- The video export card no longer starts the render on a range click; an
  **Export video** button does (#865).
- The **commit window** reads top to bottom, commit then tag then push, one
  button each (#871).
- A deck git has never seen **stays untracked until `K`**, instead of being
  committed to whatever branch is checked out at startup (#829).
- The notes card has a toolbar you can hit, an edit / changes switch, and the
  agent's rewrite saves itself with its changes open (#864).
- The Inspector opens **Concept colors…** from its colors and info tabs
  (SPEC `SVG_DIAGRAMS`, #867).
- The design systems picker: one `●` per row, a one-line description, and the
  selected row says what Space will do (#861).

### Bundle one chapter (SPEC `PRESENTING`)

**`decklight bundle --module`** bundles one `data-module` chapter, with its
narration renumbered to its slides rather than re-voiced (#828), and the
in-deck bundle card offers the same choice (#842).

### Runtime

- The arrows, slide number, toasts and the welcome and help cards **shrink
  with a small box**, down to half size, and never grow (#836).
- A `<line>`, `<polyline>` or `<rect>` on a hidden slide **draws** instead of
  fading on Chrome builds that refuse to measure it (`BUILD_ENTRANCES`, #833).
- The elapsed talk timer ticks on the talk's own seconds, never one behind
  (#887).
- The messages log's key is called **the tilde key** (#859).

### Smaller things

`decklight cast` ends a step stopped with Ctrl-C as exit 130, so a server can
be stopped on camera (`RECORDER_CLI`, #841), and a recording ends when the
shell does rather than 1.5 s later (#890). The startup banner waits for the
server's own URL instead of printing the planned one (#886). `decklight pdf`
refuses a dotfile deck with the reason rather than one blank page (#895).

### The showcase and the site

`demo/showcase.html` is **one talk, from an empty folder to a published
link**, in eleven slides of real recordings (#846), built on the material in
`demo/northwind/` (an invented company's design system) and
`demo/postmortem/` (the talk at every stage, and its casts) (#845). The
published talk is served at decklight.io/postmortem.

decklight.io leads with **five pillars** and shows instead of tells (#827).
The diagram and theme tiles are a live Decklight deck and the import tile a
real import (#830); the narration pillar is a recording of the showcase
narrating a slide, its builds stepping with the voice (#834, #835, #847). The
deploy publishes again after an apostrophe broke its shell quoting, and
`npm test` now runs `bash -n` on every workflow step (#837).

### Verification

`npm test` went from 3m35s to 2m00s on four cores: a server-ready timeout
nobody cleared kept 19 files idling after their last test (#884), and the cast
tests from 32 s to 6 s (#890). Two Windows flakes were found and fixed at the
cause rather than retried: the clock harness's one-second lag (#887) and the
banner's planned port (#886, with #873 making the failure say why). A
Ctrl-C test stops a one-process server so a busy machine cannot lose the
interrupt (#844). In CI, the merge queue re-checks the Ubuntu jobs only, and
`verify · windows` runs on `main` in three shards (`VERIFY_SHARD`), taking a
queued merge from 11 to 16 minutes to about 7 (#897).

## 0.9.0

Three hundred and thirteen commits since 0.8.1, and the release has a shape:
**the deck is the command** (`decklight talk.html`, one server, write mode by
default and `--no-trust` for a deck you did not write), and a deck is something
you **edit with the mouse**, down to one shape, wire or label inside a diagram,
**dress in a design system** with its templates, themes, fonts and the brand's own colours, **take slides
into**, **import real PowerPoint drawings into**, **export as video**, and
**narrate in a voice you can pace and direct, with a face, yours if you like**.
The runtime it plays with is a link, not a copy, and so is a theme, a design
system or a typeface from a marketplace. The command words this section opens
with, `author`, `present` and `review`, were retired before the tag: the
section *One command, one server* below says what replaced them.

### Edit the deck in front of you (SPEC `DECK_ANATOMY`)

`decklight author` (now `decklight <deck>`) grew an editor you drive with the mouse: pick an element,
change it, and the file on disk changes with it (#488). Double-click a code
block to edit it as plain source (#494). `Colors…` in the element menu recolors
a shape and the text on it — the theme's named palette by reference, or a
custom RGB/HSB color on its own tab (#543). `Z` waits for an edit still in
flight, so a double-click save can be undone (#493), and the content editor
fails within 8 seconds instead of hanging on "loading…" (#498).

The panels became **docks**: the agent ask and the notes editor sit beside the
slide — float, left, right or bottom, remembered per deck — and docked notes
follow the slide until they hold a draft (#545, #534). The sources panel docks
the way the comments panel does (#482).

`decklight` itself reads the room: the file is the command, a bare `decklight`
looks at the directory, and `init` hands off to `author` (#487). The CLI is
table-driven, the README is shorter, and 120 unit tests and seven fixed bugs
came with that pass (#485, #486). Hand `author` a git URL and it clones the
repository and opens the deck inside the clone (#514) — and the URL is a
command by itself, the way a `.html` file is: `decklight <repository url>`
(#583), finding a deck that is data (#584), and `present` and `review` open
the same one clone rather than making a second (#585); all three words were
since folded into `decklight <deck>` (below).

Undo is `⌘Z` on a Mac and `Ctrl+Z` elsewhere, beside `Z`, and `⇧` redoes
(#579). The commit window shows it is thinking while it drafts a subject
(#580), and "write one for me" asks only when pressed and names the agent the
changes go to (#593). The docked agent card stays open after `⌘⏎` and lists
this session's asks — the slide each came from, and what the agent said
(#597). `/` → **Settings…** says which build the deck is running, the stamp
`decklight --version` prints (#591). The history and template previews show
the deck again rather than a black box (#576), and each version in the theme
on screen (#589).

**`S` opens this slide's notes in the notes editor** — read-only without
trust — and the speaker view moved to **`⌥⏎` / `Alt+Enter`**,
PowerPoint's presenter-view chord (#601, #602).

### A deck is data, and the runtime is a link (SPEC `DECK_ANATOMY`)

A deck you author is now **slides plus a JSON config block** — the servers add
the runtime, `bundle` embeds it (#521). It **references** the runtime rather
than carrying a copy: `init` and `import` link it, `upgrade --link` un-embeds
an old one, and `present --check` names the version a deck was written for
(#519). Every server and every render plays a linked deck from the installed
package (#518), and `upgrade` takes a merged bundle as the deck it is (#484).

### Templates: take a slide from a deck you admire (SPEC `DECK_ANATOMY`)

Point at another deck, see its slides rendered **in your deck's theme**, and
take one (#464, #466, #474). What you take brings the rules that shape it
(#467) and can be applied as a *look* to a slide you already wrote (#468). Two
verbs on the row under the cursor, no selection to build first (#471), two
commands in place of the old modes (#475, #472), and a slide that teaches
markup is no longer flagged for the markup it teaches (#465).

### Sources: what a slide is standing on (SPEC `SLIDE_SOURCES`)

An `<aside class="sources">` records where a slide's claims come from, `I`
opens it (#476), and you can now write sources from inside the deck rather than
only read them (#477). The agent skeleton mentions them, so an agent writing
slides records them (#478).

### Review: comments you can answer (SPEC `REVIEW`)

The Comments panel writes as well as reads — a composer at its foot, pinned
while the list scrolls, for the slide on screen, following the deck when docked
(#550).

### Import: what PowerPoint actually drew (SPEC `DECK_IMPORT`)

`--shapes auto` is the default, and it draws a free-form arrangement: drawn
shapes, loose lines, rotation, outlines, and boxes that keep every word (#512,
#515). Hand-drawn geometry crosses as the path it is, pictures come through
inside a drawing, and a line attached to a shape lands where it was attached
(#513, #516). A grouped shape is placed through its group's frame, so a moved
or resized group lands where the slide shows it (#511). Boxes and arrows
somebody drew cross as a diagram rather than loose text (#460), and SmartArt
crosses — its words always, its shape when we can draw it (#458).

### Video: render the deck, with its voice (SPEC `PRESENTING`)

`decklight video` chooses mp4, mov or webm, a quality, and subtitles embedded
or beside the file — on the command line and from the export card (#507).
`Export a video…` can voice the range with the live voice first, or render it
silent (#506), and any range of slides can be exported from the palette (#502,
#501). A render now shows **only the deck**: frames load with `?capture`, so
the voice-over hint, toasts, the welcome card and the chevrons are never burned
in (#549). A narration recorded from older notes is named slide by slide and
refused unless `--allow-stale`, and the export card marks it (#540).

### Narration: a voice you can pace (SPEC `PRESENTING`)

Speaker notes carry **timing markers** that are never spoken, written the way
a script writes them — in square brackets (#594). `[pause]` holds a
let-it-sink-in beat where it stands — two beat pauses, the same live, in a
recording and in a render (#561) — and `[click]` cuts a beat. **Every spelling
a person writes is the marker they mean**: `[Pause]`, `<PAUSE>`, `<click>`,
the older `⟨PAUSE⟩` — as text, escaped, or as elements in the HTML — so a
script written for a human to read aloud goes into the notes as written
(#563). Notes read from the file decode entities the way the browser does,
which is what makes `&#10216;CLICK&#10217;` a beat and `&mdash;` a dash rather
than words (#562). A `[slow]…[/slow]` marker came and went within the cycle
(#564): with ElevenLabs v4 the default, `[slow]` is an audio tag like any
other, and decklight no longer paces the voice itself (#595).

**One synthesis core** now produces every machine-voiced track, so a video
re-voices a track's stale slides in its own voice instead of refusing (#556),
and a re-voiced slide is stamped under the header it is written with, so it
passes the render's own check (#558). The deck's synthesized recorder writes
its `manifest.json`, which makes the folder a track that `video`, the export
card and the picker can all use — and re-recording refreshes it instead of
minting a second one (#539). Its done card says what the take cost: clips
reused, clips sent to the engine, and the spend for this run (#566).

The live voice is remembered **with its engine**, so the next session asks the
bridge for that engine rather than losing the voice to the default roster
(#546). The clip cache is keyed by the sentence's text, so a window that did
not reload speaks an edited note (#538). Captions mean shown: when the voice
stops or fails, the bar goes back to the step's text rather than keeping the
last sentence or sitting empty (#544), and a finder or theme-picker preview
shows no caption bar at all (#525). macOS 27's `say` roster offers each voice
once, drops the plain twin of an Enhanced one, and still answers to a bare name
(#554). `voiceover` stopped running a local model on the notes — the notes are
the script (#495) — and refuses an option it does not take by name (#500).

### ElevenLabs v4, and notes that direct the voice (SPEC `PRESENTING`)

ElevenLabs speaks with **v4 by default** and acts on the notes' own audio tags
— `[whispers]`, `[laughs]` — which every other voice leaves out (#594). With
ElevenLabs a `[pause]` is held by the voice itself, and the agent skill teaches
how v4 is prompted (#596).

Your agent can now rewrite the notes, and decklight checks every answer
before a byte is written. **✨ Add audio tags** uses the prompt ElevenLabs
publishes and keeps every word (#599, `decklight enhance`). **🗣 Write it for
the ear** turns terse notes into sentences a person would say — "Fluffed a
line? Backspace retakes it." becomes "And if you fluff a line, just press
Backspace to take it again." — and keeps every `[click]` and `[pause]` (#613,
`enhance --spoken`). Each runs for this slide, its module or the whole deck;
in the notes editor, this slide lands in the box to read before it is saved
(#600), and **↺ reset** and **⇄ before / after** show what saving would change,
word by word (#615). Saving notes keeps their paragraphs (#598).

### The live voice: per tab, and in the deck's language (SPEC `PRESENTING`)

**Each tab names its engine** on every request, so one bridge speaks ElevenLabs
for one deck and the system voice for another, and no tab switches another's
voice (#606). The engine is a bar at the top of the voices card, the engine
list puts what is ready first (#605), and "asking the bridge" turns while it
waits (#604). A program squatting the voice port moves the bridge rather than
silencing it (#603). **ElevenLabs voices are listed by language**: the picker
opens on the deck's own language, shows what each voice speaks, and finds
native voices for a translated deck in the ElevenLabs voice library — sampled
free, added to your account only on a second `⏎` (#614). And the voice ends
with the talk: `P` with nothing left to say says so, and a talk that runs out
turns the voice off rather than staying "on" in silence (#611).

### A face for the voice (SPEC `PRESENTING`)

**Neural video you set up once and see**: `decklight lipsync … --save`
remembers a Wav2Lip setup that the server then starts on its own, the face is
sharp in the round overlay, and the medallion is never black (#607). The lips
follow what is **heard** — the audio output delay taken off, drift nudged by
rate within 15 ms (#608). A portrait can be **a short video of you**, looped
there and back under the new mouth (#609) — and **V → Character → Film
yourself** records it from the camera in the deck (#610). A track you recorded
in your own voice gets its talking head from the bridge too, with no clips to
pre-render (#612).

### A marketplace theme is a reference, not a copy (SPEC `THEME_DISTRIBUTION`)

`theme add` and Browse used to paste a whole theme into the deck. Now a deck
**marks** a theme: its config block gains `"markedThemes": ["acme@acme-themes"]`
and, once per marketplace, `"themeSources"` — where that catalog comes from,
so the reference means the same catalog on any machine whatever it is called
there, and one that only shares the name is refused rather than linked (#572).
Every server links a marked theme from the marketplace's files on this
machine, never the network, and re-checks it against the theme contract each
time; a theme this machine cannot show is named, with the
`decklight marketplace add …` that brings it. While authoring, every
registered marketplace is a pack under `T` — any theme previews and applies,
and **Space** marks it; a presented deck lists only what it marks. `bundle`
and `publish` inline every marked theme, `--theme` picks the one the file
opens on, and an export in an unmarked theme asks to mark it first. A file or
a URL goes into a personal marketplace, `~/.decklight/local`, and is marked
from there; `theme remove` unmarks (#572). A data deck still carrying a theme
0.8 pasted in is served and bundled with its own base theme again, instead of
with the pasted one as its only theme (#573).

**A shipped theme can be marked too**, so a bundle carries it beside the one it
opens on (#587). **Space** marks a theme without closing the picker (#582),
an unmarked one can be marked again (#586), one applied without marking is
listed once (#577), and marking says what it means — part of the bundle
(#592). `bundle` says in two lines what went into the file (#588), and
**Bundle into one file…** is a palette row: every marked theme in it, opening
on the theme on screen, asking first when that one is not marked (#590).

### Marketplace entries carry a version (SPEC `UNIT_VERSIONS`)

An entry of any kind may carry a semver `version`. Every `add` records what it
took, `marketplace list` shows `1.0.0 → 1.1.0` against what you installed, and
`marketplace update` names what is newer and the command that takes it —
never touching a deck (#617).

### Themes travel with the export (SPEC `THEMING`)

A deck opens on the theme its configuration names, and every export renders in
the theme on screen (#551). A custom or generated theme travels as `?gen=`,
since a fresh render has no `localStorage` to find it in (#552).

### Diagrams, drawing and charts (SPEC `SVG_DIAGRAMS`, `CHARTS`)

Line Draw behaves like Keynote's: the arrowhead rides the tip, `data-draw-stops`
grows one stroke across several builds (#523), the head is revealed to the
drawn length instead of popping onto the origin (#533), a staged stroke takes
`data-build-order` (#532), and a stroke with stops is paced by length — 300 px
a second — where a flat duration read as a swoosh (#528). A filled shape inside
a filled shape takes its panel's nested tone, and the theme gate checks fill on
fill (#542). An arrowhead is sized in strokes, so the shipped marker no longer
dwarfs its line (#499). A dashed stroke draws dashed from its first frame to
its last, revealed through a mask the engine makes for it, where it drew solid
and snapped to its dashes at the end (#738). Charts gained **scatter**, the one
whose x is a measurement rather than a category (#462).

### Hand-over: every file the deck can become (SPEC `PRESENTING`)

Export to PowerPoint from inside the deck (#455), and the file you hand over
holds the talk, not the backup slides (#456). Every file the deck can hand over
now comes from one door in the palette, and it says where the file went (#459).
Publish the deck from inside it — asked first, then done (#461).

### One command, one server (SPEC `PRESENTING`, `DECK_ANATOMY`)

The deck is the command: `decklight <deck | url>` opens it, and `author`,
`present` and `review` are retired (#670, #675). Behind it is **one server**
with two modes rather than two servers (#681): `/deck/*` is the deck's channel
in both (#676), the review family, the voice bridge under `/tts/` and every
route are named for what they do (#677, #678, #679), a slide's properties live
under `/edit/slide/*` and the recorder's under `/edit/narration/*` (#679), and
the server owns `/deck/` while every other path is a file beside the deck
(#680). The mode is the run's: no switch in the palette and no chip (#685),
after a spell where the session switched from the palette and the lock was
read-only mode (#682). `--read-only` was the other way in (#667), then became
**`--no-trust`**, named for what it does to the deck (#688): a deck that runs
code of its own asks whether its source is trusted, and remembers the answer
until its script changes (#687). One probe serves every deck, and the server
holds the editing lock (#669); the review routes are the one server's in both
modes (#668); a deck that embeds an older runtime is named at startup with the
upgrade to run (#683); a door pressed while the reloaded page is still asking
its server waits instead of refusing (#696). The banner is a row per thing
that is on, with a ✓ when it is installed, and a stale skill or runtime row
ends in the command to type (#723, #724); a skill older than the install is
named at startup and refreshed without `--force` (#719). `create-decklight`
runs `decklight@latest` and says why it exists in today's npm (#638, #649).

### Editing is on, and the bar names every door (SPEC `PRESENTING`)

Editing is on from the moment a deck opens in write mode, the lock is the one
switch, and `E` is retired (#686), after `E` first opened a bar that names
every door and a click selected an element (#660). A door that cannot write
says why: locked, without trust, or no server (#690). The bar has a grip, is
dragged anywhere and remembered per deck, double-click puts it back (#692),
hides and shows from the palette, and fullscreen hides it on its own (#693,
#694); `⌘⏎` / `Ctrl+Enter` is fullscreen, the present chord (#695). The commit
chip states what changed since the last commit the whole time and asks only
when the server decides to (#665), takes the top right with the clock under it
(#691), and hides in fullscreen too (#694); the commit window's *write them for
me* proposes several commits when the work is several ideas, and the window
tags HEAD and pushes (#727), with a settings row deciding whether Push sends
the tags (#731). `⌘B`, `⌘I` and `⌘E` emphasise a selection in place, and a pill
offers the same (#689). A layout pick is written in place with no reload per
keypress (#697), a theme pick in write mode is the deck's, written to the file
and followed by every page (#698), and a theme the deck marks is tagged ● and
comes first whoever opens it (#699). The overview rearranges the deck: drag a
slide to a new place, and each cell carries new, duplicate and delete (#661).
A double-click outside editing says the key rather than changing anything
(#673), the first write-mode load gets an editing tour of the four gestures
(#666), and with no query the palette lists the deck's doors, folded into
groups (#664). Esc closes every panel with one press, from wherever the focus
is, text boxes included (#733), and each docked panel claims only its own side
(#728). A text, code or label save is **written in place**: the page that
typed it keeps what it typed, a code block is rendered again from its new
source, the slide is rescanned and laid out again, and nothing reloads; every
other page of the deck reloads for the new words, and `Z` takes it back with
the ordinary reload (#742).

The notes are a **drawer** that saves itself, docked along the bottom and
written when you leave the box, the slide or the card (#663); a save updates
every page in place instead of reloading (#655), the card stays open across a
save with the caret where it was and an unsaved mark while the box differs from
the file (#651), `⌘⏎` saves it wherever the focus is, a save with nothing to
write says so, and `$1` in notes no longer corrupts the file (#650).

### A diagram's shapes, one by one (SPEC `SVG_DIAGRAMS`, `PRESENTING`)

Inside a diagram, a click selects the deepest shape, wire or label under the
pointer, not the whole drawing, and the element menu offers **Inspect**, the
one shape's removal, or the whole diagram's (#736). The shape under the pointer
glows and the stage around it dims, and since #739 it is boxed by a dashed line
in the theme's accent, the yellow of Eclipse. `I` opens the **inspector**, one
panel that says everything about the slide or the element selected on it and
docks like the others (#730); on a shape it carries a **Colors** tab and a
**Type** tab, saved as you pick with `Z` taking each back, and a picker that
hovers shapes the way DevTools does (#736). The colour card had grown a
**Stroke** side, the shape's border with its width beside it (#720), and a
**Type** side: size, weight, the theme's font role, italic and alignment
(#735). A label is edited in place, a double-click and a box laid over it in
its own type (#734). A diagram's **concept colours** are edited in write mode,
pinned from the palette, named from the menu, deck-wide at once (#722).

### Design systems: a company's look as a package (SPEC `DESIGN_SYSTEMS`)

A design system is a marketplace kind with a package format and an admission
gate, `decklight design-system check`, and a catalog kind to list them (#628).
A deck references one and every server serves it from the checkout, never the
network (#629); a slide names one of its **slide templates** and fills its
slots, and the engine expands the template in the DOM, never in the file
(#630, #711). A template slide edits like any other, the authored element at
its file index with its slot kept, and a picker puts a slide into a template,
switches, takes it out or inserts one (#631). A bundle carries its design
systems, the stylesheet with every `url()` inlined and the meta and templates
before the runtime, so a bundled deck expands offline (#632). The colour picker
offers a design system's palette after the theme's, and a pick keeps its colour
with a `var()` fallback (#633). `check` names every misused template and slot
before the talk, and the skill teaches agents to fill slots rather than copy a
template (#634). A stylesheet styles a slot box as
`[data-ds-injected][data-slot]`, so a rule meant for the box never lands on the
author's element (#635); the pickers open on a deck served by its author server
(#636); a catalog never fetched is said plainly (#637); a stylesheet that
paints the page, text or type is warned about, since the page is the theme's
(#639). Adding a design system brings its recommended themes and fonts and
offers its look, with `--no-recommended`, `--apply` and `design-system apply`
(#645); the theme picker lists what a design system recommends first, a ★
Recommended pack and a star wherever they appear (#640); a recommended theme or
font already in the deck is recorded at the catalog's version (#654). The
deck-template kind is gone, a design system's slide templates are what a slide
borrows now, and the word "layout" stays with `L` (#712, #711, #726). The Acme
divider's art bleeds (#710), as background art does on every deck: a 16:9 deck
on a 16:10 or 4:3 screen no longer shows bands where its background stops
(#647).

### The brand: a palette, its own themes, and roles (SPEC `BRAND_PALETTE`, `DESIGN_SYSTEM_ROLES`)

A design system can carry the brand itself. Its palette is a set of scales,
each colour ten weights, and its own themes are drawn only from it, gated for
contrast like any theme; a deck on it is **held to the brand**: the picker
lists the brand's themes, nothing generates one off the palette, *Colors…*
shows the palette by scale and offers no literal, Paste style lands a copied
colour on the nearest swatch, and `check` warns about a hand-written colour off
the palette (`off-palette-literal`); `"brandThemesOnly": false` lifts it (#766).
`decklight init` asks which design system a new deck is built on when a
registered marketplace offers one, and starts the deck on its look and its
first template (#814). A design system can declare **roles**
(`text-accent`, `surface-card`) that each of its themes sets and decklight's
contract is derived from: a deck on it names only its roles, `T` recolours
every one, *Colors…* lists the roles and nothing else, and `check` and the gate
hold slides and components to them (`off-role`, `component-off-role`) (#815).
Plain markup gets the brand's components, and slot names are conventional
across design systems (#817). `off-role` names a design system's own non-role
tokens too, an alias like `--cf-color-polar-default`, nearest the role its value
resolves to (#821); a role the contract maps to a diagram fill is that slot, so
nested tones, concepts and Paste style keep working on a roles deck, and what
the engine paints is the role (#822); and a locked deck never opens on a theme
outside its brand, `check` says so (`theme-off-brand`), and a role keeps a
value even under a foreign theme (#823).

### One pass to make it simpler (SPEC `PRESENTING`)

Late in the release, decklight was made smaller to learn without losing
anything. Every command sits at the palette's root under its category, one key
per action, and no bare letter writes the file (#775). The panels share one
slot with tabs, Settings holds the knobs, and onboarding is two cards (#779);
the log is one panel with two tabs, messages and events (#789); the inspector
gained an HTML tab, the element's source in the same slot (#791); the
transcript is read in the speaker view's script and exported from the palette
(#790); and ← → move the deck whenever a panel has the keyboard (#793). The CLI
folded too: `narrate` is one command for the deck's narration, by an engine or
by you (#782), `library` one command for everything installed into your library
(#781), `cast refresh` and `cast export` subcommands of `cast` (#778), `setup
voice|face` the way to the bridges, which leave the help (#788), and `theme`
gained `list` like `font` and `design-system`, from one table of what a deck
references (#795). The voice's settings are saved rather than passed as flags,
and startup asks nothing about it (#794); startup asks one git question
instead of two, `decklight <deck> --help` fits a screen (#773), and init's git
answer reaches the deck it opens (#772). The words settled: `check` is the deck
lint, the admission checks are `gate`, and a glossary defines each word once
(#785); the platform contract moved out of SPEC into `PLATFORM.md`, and
`PRESENTING` is eight subsections (#786). Presenter plugins show over your own
deck too, not only without trust (#784).

### Fonts travel with the deck (SPEC `FONTS`)

A typeface is a marketplace kind: referenced by a deck so its faces travel with
it and its bundle, offline, previewed live in *Font…*, and recommended by a
design system (#641).

### Review: a branch, and a tick that travels (SPEC `REVIEW`)

A review is a **branch**: a reviewer's records are commits on
`review/<me>-<date>`, never on her checkout (#708), and what she submitted stays
in front of her, `M` reads her own review branches back (#707). Comments are
one-way, the reply record is gone (#700); a reviewer's comment is resolved by a
record that travels, so she sees the tick (#704); `R` on a resolved comment of
your own reopens it (#701), `D` hides the comments marked done and shows them
again (#702), `⌫` deletes a comment of your own (#703), `K` commits the sidecar
with the deck (#705, #709), and the union attribute is written by decklight,
not assumed (#706).

### Smaller things

A merged deck's chapters lead the finder's list and fold their slides, so `G`
shows the outline (#480, #491). A deck over 1 MB previews and restores again,
and a preview that fails says why (#509). The captions bar follows the stage
scale down, so a preview is not buried under it (#492). `check` counts the
clicks a slide takes rather than its raw build steps (#531). The messages panel
names its key as a keycap (#510). `bundle --all` produces a multi-module deck,
which is what it was always called in the docs (#504). A new deck passes its own `check`:
the scaffold narrates every build — a `[click]` beat before the first point
and one per point — and the warning says what the count should be (#620). The
history's caption under the version preview is off by default, `C` or the CC
button shows it (#644), and `D` walks only the slides a version changed, added
or removed, a removed one shown from the version before (#732). A Display row
in the settings switches the deck between its own 16:9 and filling the screen
(#729). The agent ask names the slide on screen and lets the agent run
decklight's own CLI (#716). `bundle` puts the narration audio in the file only
when asked, as recorded, AAC or Opus, chosen with the size the file comes out
at (#657), and a deck whose configuration block names its tracks gets its
lip-sync sidecars and voice manifest inlined too (#658). `check`'s old slashed
`data-layout` warning no longer throws (#721).

**Copy style and Paste style** put one shape's look on another, HTML or SVG,
by role and in one undo (#762), and concepts are easy to find and attach: a
Concept row in *Colors…*, the look-alikes offered, a pick mode and suggestions
(#760), the *Concept ▸* submenu ending with *Edit concepts…* opened on the
shape's concept (#763). While editing, the slide number sits at the top right
in the theme's accent (#744), an element's menu is about the element and has no
notes row (#753), the inspector's Info tab leads with the slide's title (#746)
and shows colours where they are named, tabs above the switches, and type that
previews itself (#769). The notes card writes itself once the typing stops, the
quiet time a setting (#748), and ↺ goes back to the notes as the card opened
(#749). Each proposed commit has a tick, and an unticked one stays for later
(#757). ⏎ on a settings knob switches it in place (#745). In the history, `I`
shows the version's details under its preview (#751) and `C` its own notes as
closed captions (#761). The speaker view's CURRENT pane shows the slide at the
deck's step (#756); in fullscreen the letterbox bands are black and the slide
keeps the theme's canvas (#755); a pinch zooms the slide and nothing else
(#754). A second session's startup prints the same banner, its port row yellow,
bridges already running green, a dead service a red ✗ (#752). A skill older
than this install is offered up to date at startup (#747). `check` counts a
crowded slide and *Check deck…* lists the deck's issues (#759), the local agent
reads the deck and *Check deck…* lists where it could be better (#767), and a
diagram with no build is hinted (#768). The debug log survives a reload and
says why the page reloaded (#750), stamped at 0.000 (#771). Agents cite the part
of each source a slide uses and report what the deck stands on (#770). Chrome
on a Mac is a Mac, so ⌘Z undoes and the hints say ⌘ (#777). `narration.files`
has one documented shape (#780). `narrate --face` gives a recorded track its
lip-sync, with what `setup face` saved (#798). A docked panel is open again
after the reload a save causes, the HTML editor on its element (#807). An
ElevenLabs voice is found by the name before its tagline, so `--voice Chris`
finds Chris (#808). Taking over a session waits for its bridges to close, so
the new voice bridge keeps port 8787 (#813).

### Verification

`engine-render` and `narration-render` run as one harness per concern — eight
and five — so a failure names the concern rather than a file (#481). `verify`
is **32 harnesses**. Five narration modes that had been written into no group
were running nowhere; they are wired in, and a unit test now fails the moment a
mode is written into no group (#567). The release gate itself had not passed
since decks became data: `npm run soak` stopped at step 4 of 55, so the 51
steps behind it had not run through a release — every leg that still described
the old self-contained scaffold was brought to what this release ships, and it
is green end to end again (#567). `narration-render:record`'s occasional
"no results marker" was a budget, not a flake: the mode that records the deck
twice ran on a budget for none, and now has one for two takes (#574). The soak runs the three commands 0.8.0
shipped and nothing exercised (#457), `extension check` stops timing the
browser's startup in its kill budget (#470), and the build's dead terminal
fallback is gone — a warning there is now a failure (#469). Later in the
release the soak learnt seven journeys from the by-hand sheet, run against the
installed bin (#674), and runs on macOS, hosted for every PR and self-hosted on
dispatch (#713); the recording harness waits for its take as long as the
budget allows instead of failing the slow sixth of runs (#659), the
`bundledaudio` mode checks the carried blob without awaiting a read (#662), and
the `--remote` log line is waited for rather than read the instant the URL
appears (#684). The soak drives the current commands and passes again (#787),
reading a second session's port off the banner (#758); the look, hand-over and
git routes moved out of `edit.mjs` into modules of their own and are tested as
functions (#796, #799); the engine suggestion is checked against an empty
environment rather than the developer's (#804); and every CI action runs on
Node 24, ahead of GitHub retiring Node 20 (#809).

### Documentation

The README, the features deck and the site were brought back in line with what
ships four times over the release (#463, #473, #570, and once more before the
tag); the passes cover editing with the mouse, slides taken from another deck,
a data deck, the notes markers, video and sources, then ElevenLabs v4, notes
written for the ear, the talking head and the narration keys (`P` speaks, `V`
is the panel). The features deck gained a chapter on pacing the voice —
`[pause]`, `[click]` and every spelling of them, in notes you can hear (#569).
Write mode commits when you press `K`, and the README, `init`, the agent
skill, the server's own git question and `doctor` stopped promising every edit
auto-committed (#578, #581). The 0.9.0 sweep brought every mode by its name and
the keys of the week into the README, SPEC and the guides (#714), the site
caught up with the release (#715), the quick start is `npx decklight@latest
init` with `npm create decklight` beside it (#648), the deck-is-the-command
pass rewrote the README's command table, the site, SPEC, `MARKETPLACE.md` and
the demo, and the soak drives it (#671, #672), and the README, the site, SPEC
and the guides no longer use em dashes in their prose (#652). The last pass
before the tag says what a diagram's shapes can do now, and how a line draws
(#740). After the simplification pass, the reference lost the platform
contract and the skill got shorter (#783), the README, the site and the
glossary say what it left (#801), the site's hero leads with the four benefits
and the live deck is the proof (#802), and ROADMAP keeps only what is still
open (#792, #797, #800). The showcase speaks with ElevenLabs, its voices a
release asset the deploy keeps in step with the deck (#803, #805, #806). SPEC
says `recommendedThemes` once (#765), and the skill, README, site and glossary
say a design system can carry the brand and a brand deck colours through its
roles (#824). SPEC's `REPO_LAYOUT` names the tree that ships, and the skill's
description says a deck can be built on a design system (#826).

## 0.8.1

Two commits since 0.8.0. A patch release for one command that did not work.

### `decklight pptx` runs (SPEC `PRESENTING`)

0.8.0's PowerPoint export had never worked — not on a large deck, on **any**
deck, including the two-slide one `init` scaffolds. Every invocation stalled
for the full five-minute budget and then blamed the browser:

    decklight pptx: Google Chrome hung for 300s and was killed — Chrome did not
    finish rendering a slide — it is probably waiting on a resource it cannot reach

Chrome was fine. The export serves the deck from its own process, so that a
relative asset still resolves and the deck runs under `present`'s CSP, and then
launched Chrome with the **synchronous** exec: that holds the event loop for the
whole render, so the server never answers the browser it just started. Chrome
waited for a first byte that could not arrive until Chrome exited.
`runAsync` joins `tools/exec.mjs` — same timeout, same SIGKILL, the same error
naming the binary and why — and the export uses it. A two-slide deck exports in
about five seconds.

The reason a shipped command could be this broken with both suites green:
`pptx`'s unit tests pass a **stubbed** renderer, which is the right way to test
pagination, notes and refusals and leaves the real path uncovered; `verify` had
no pptx harness; and `soak` does not reach the command. **`pptx-render`** now
runs the real CLI on a real deck and asserts a picture per slide, each PNG with
actual pixels and different from its neighbours — a deck that never boots
writes the same blank frame N times and otherwise looks like a success — the
notes carried as notes, and every part readable by decklight's own OOXML
reader. `verify` is 24 harnesses.

### The site says what ships

decklight.io had drifted past three sentences a visitor would act on: the keys
under the live deck still named `N`, retired in 0.7.0; the footer said MIT
rather than Apache-2.0; and the description claimed 61 themes, the count from
before the homage packs left in 0.3.0 — which `test/doc-rot.test.mjs` exists to
catch and read straight past, because it allowed only "built-in" or "shipped"
between the number and the noun. It now allows any adjectives. The page also
gained 0.8.0's half of the story: importing the deck you already have, handing
a file back, hidden slides and rehearsal timings, and publishing anywhere —
with a terminal cast that is real `import` and `pptx` output, drops included.

## 0.8.0

24 commits since 0.7.0. The release for the deck you already have. 0.6.0 made a
deck's history readable and 0.7.0 added the other person; 0.8.0 answers the
question that came back every time somebody was asked what still keeps them in
PowerPoint, Keynote or Google Slides — six answers, and none of them is "write
it again".

### The deck comes across with its data (SPEC `DECK_IMPORT`)

A chart in a `.pptx` was arriving as a flat picture, and the values were in the
file the whole time: PowerPoint stores the numbers beside the rendering.
`decklight import` now reads them and writes a **`data-chart`** — the deck's own
chart element, themed, animated and editable as text — rather than a screenshot
of one. Categories, series and the chart's own title cross over; a type
decklight has no shape for is named on stderr with its slide number, like every
other drop.

**`--theme template`** derives the deck's theme from the file's own theme part
(`ppt/theme`): its palette, its heading and body fonts, gated through the same
contrast checks every shipped theme passes. The result is a deck that still
looks like the company's deck without carrying one byte of the company's
template. Without the flag `import` themes with `midnight`, exactly as before.

### And a file goes back out (SPEC `PRESENTING`)

**`decklight pptx deck.html`** writes a PowerPoint file: every slide a picture,
rendered at its own size with its builds complete, and every speaker note a real
note. It is **lossy on purpose** and `NON_GOALS` says so — the round-trip is not
coming — because the audience for this command is the people *around* a
decklight user, the ones who ask for "the file" and open it in whatever they
have.

`decklight pdf` grew the two variants the runtime could already render but the
CLI could not reach: **`--notes`**, one slide a page with its notes underneath,
which is the presenter's copy, and **`--handout`**, three a page in portrait
with ruled lines beside each for the audience to write on.

### Hidden slides (SPEC `DECK_ANATOMY` → `HIDDEN_SLIDES`)

`<section data-hidden>` is a slide that stays in the file and out of the talk —
the backup slide, the number you only pull out if someone asks. It **keeps its
number**, as in PowerPoint, so comments, review anchors and history stay in
step; presenting steps over it, a deep link onto it lands on the nearest shown
neighbour in the direction you were travelling, `pdf`, `video` and `voiceover`
produce nothing for it, and the overview shows it dimmed and badged so its
author can still find it. **`?all`** presents them too — never the default,
because hidden is hidden from the audience and the default is the audience. A
hidden slide in an imported `.pptx` arrives hidden rather than dropped.

### Rehearsal timings (SPEC `PRESENTING` → `REHEARSAL_TIMINGS`)

The speaker view now records how long each slide actually takes and writes the
result onto the sections as `data-timing`, through the author server, as one
undo entry. From then on it shows a pace line: this slide against its planned
time, the talk against its plan. With no author server the timing stays in that
browser, and the deck's own `data-timing` always outranks a browser's memory —
the file is the source of truth.

### A URL without a GitHub account (SPEC `PRESENTING`)

`decklight publish --target folder` writes everything `publish` would have
pushed — the bundled deck and every file beside it — into a directory instead,
and prints `--url` as the link. It is for any host that serves files: rsync it
to a box, sync it to S3, drop it on a company share. `gh-pages` is still the
default and still needs no credential; this is the target for the people who
cannot use it.

### Every one of them is a row in the palette

A feature reachable only from a query string or a CLI flag is a feature most
presenters never meet. `/` now carries the print variants, **Hidden slides
show / skip** (listed only when the deck has something hidden), **Hide / Unhide
this slide** in author mode — a real edit through `POST /edit/hidden`, one undo
entry — and **Rehearse timings…**, which opens the speaker view if it is closed
and starts the clock in one step.

### The voice stops paying twice (SPEC `PRESENTING`)

A sentence is now synthesized **once**: a disk cache under
`~/.cache/decklight/tts`, keyed by engine, voice and text, shared by the live
bridge and by `voiceover`, so re-presenting a deck or re-rendering a video costs
nothing and works offline for everything already heard.

The `say` roster stopped being a wall. A locale's plain voice steps aside when
that locale has a better build — but only for a **same-named** one, so Samantha
survives — and the picker opens with a **🔇 Off** row, because narration that
starts itself is narration nobody asked for. A wedged `say` is killed after 60 s
and named, instead of hanging the run forever.

### Elsewhere

`decklight pdf` was a `Cannot find module` in every INSTALLED copy — #444 had
it importing a constant from `src/`, which the package does not ship, and both
blessed suites drive the CLI out of the working tree and so could not see it.
`npm run soak`, the gate that installs the tarball, found it during this
release's own prep; a test now asserts the boundary rather than the instance.

`readBody` grows an opt-in cap and the phone remote uses it. Sixteen places that
could hang on a subprocess now go through one bounded `exec` that says what is
stuck. `localStorage` throws in exactly one place, with one test. Seven pure
functions leave narration's closure and become unit-testable, and the servers'
SIGTERM path, `stop()` and `npm run coverage` are real. `narration-render` is
five harnesses instead of one, and one of them talks to a real `say` bridge, so
the roster the product offers is asserted rather than assumed. Thirteen shipped
strings that still named the keys 0.7.0 retired are gone, with a test that keeps
them gone.

## 0.7.0

59 commits since 0.6.0. The release where a deck stops being something you write
alone. 0.6.0 made the deck's own history readable; 0.7.0 adds the other person —
a reviewer whose comments live in git and are read, answered and resolved from
inside the deck — and gives the voice one key instead of four.

### Review, from both ends (SPEC `REVIEW`)

`decklight review deck.html` opens somebody else's deck read-only and lets you
comment on it. Comments are **anchored to slides and carried by git** in a
`<deck>.review.jsonl` sidecar, never in the deck itself: a reviewer's opinion is
not an edit, and the file the author owns is the file the author wrote. Each
comment records which version of the deck it was written against, so one whose
slide has since moved is found anyway and one whose slide is gone is still
shown, with what that slide said at the time.

`decklight review submit` pushes them as a `review/<who>-<date>` branch — a
branch, not a patch, so the author hears it waiting the next time `author`
starts, and `--pr` opens the pull request. The compare URL is computed against
the branch the review was written on, never against main.

In the deck, **`M` reads and `⇧M` writes**. M lists everything grouped by who
said it, a heading per review branch and then your own, open comments first and
finished ones struck through inside their group; `⏎` jumps to a comment's slide
and the panel stays open, because closing it made every comment cost a keypress
to get back. `R` marks ONE comment done — immediately on somebody else's, armed
and confirmed on your own, because that resolve is appended to a file that
travels. Nothing is copied and nothing is merged: the mark is git config, and
the reviewer's file is untouched.

The panel **docks** beside the slide or under it rather than covering it, and
the slide reflows into what is left, because writing a comment about a slide you
cannot see was the whole difficulty.

### Your own voice (SPEC `NARRATION`)

`decklight record` reads you the deck's notes one ⟨CLICK⟩ beat at a time and
records you saying them, `→` ending a beat and revealing the next build. A track
is a **folder named after the voice that made it**, so several takes coexist and
the deck is pointed at one of them rather than at a filename convention.

A recorded track can now pace the builds, not just the slides: one file per beat
means step k is revealed when segment k ends, which is the build-synced pacing
the live voice already had, from a recording. `publish-voices` uploads and signs
those beats alongside the slides, and lip-sync gets a viseme sidecar per beat so
the mouth stops drifting.

### The deck breathes

Narration used to run sentences together at whatever pace the engine chose.
There is now a rhythm with three tiers and one rule for all of them: 0.25 s at a
full stop, 0.5 s between builds, 1 s before the slide turns — overridable per
slide with `data-narration-*-pause`, deck-wide through `Decklight.init`, and to
zero. The attribute always outranks the deck.

### One key for the voice (SPEC `PRESENTING`)

There were four: `V` toggled narration, `N` opened the picker, `⇧V` and `⇧R`
recorded. Two of them were about *doing* narration and two about *configuring*
it, and nothing in the naming said which.

Now **`⎵` plays, pauses and resumes**, and **`V` is the only key that configures
anything** — tracks, live voice, character, recording, captions, speed, all one
panel. `N`, `⇧V` and `⇧R` are gone; recording is a row in the panel rather than
a shortcut nobody found. `P` remains as `⎵`'s unconditional alias.

`⎵` **never starts a voice nobody chose**: on a deck that merely carries a track
it advances exactly as it always did, because a presenter walking their own
slides must not have the space bar taken by a voice they did not ask for. A unit
test parses the keymap, the palette and the help table and fails when they stop
agreeing, which is what stops that drift returning.

### A roster you can choose from

A `say` roster is 184 names on a Mac. They are now **ranked** best · good ·
average with the robots last, shelved under separators, and the ~165 in other
languages and the novelty tail fold to one row each — and a **filter** at the
top of the picker takes a name or a language: `fr` matches Amélie and Fred both,
`lang:fr` drops the names, and filtering opens every shelf so a match is never
left inside a fold. Previews warm only what is on screen, once per machine.

**Windows speaks through WinRT**, where its natural voices live, rather than the
SAPI voices that are all the old path could reach.

### Committing on your word (SPEC `PRESENTING`)

The cadence stopped committing. What it produced was a column of
`decklight: autosave talk.html` in which no commit marked anything — a backup
wearing a history's clothes. The two jobs are now separate: a **silent snapshot**
rides on `refs/decklight/wip`, a real commit object on no branch that `git log`
never shows and a push never carries, so a crash costs
`git show decklight/wip:deck.html` rather than an afternoon; and the **history**
is a commit you ask for. `K` (or `⌘K`) opens a window with the diff and a message
an agent has already drafted, `⌘⏎` commits. One nag per stretch of uncommitted
work, never a timer — an unanswered nag is an answer. `--git-mode timer` brings
the old cadence back.

### author says one thing

`decklight author` printed eight lines from three processes in whatever order
they woke up, so the URL you are meant to click landed wherever it landed —
routinely under the voice bridge's URL, which is also a URL and the wrong one.
It now prints **one banner**, a short row per service, and the deck's URL last
and highlighted. Children report a fact rather than printing a line; run on
their own they print exactly what they always did.

A **taken port is a sentence, not a stack trace**. An edit server whose port is
busy offers to take the session over or moves and says where. A **bridge never
moves**: the deck hardcodes `127.0.0.1:8787`, so a bridge on any other port is a
bridge nothing talks to — it stands aside for one already serving that port, or
declines and names who has it. Nothing is ever killed without a terminal to ask
on.

### Elsewhere

Adding a second deck to a repo that already had one no longer dies before the
server starts. A hung `git` costs a snapshot tick rather than the author server,
which used to take every headless render on the machine down with it. Live
reload survives the deck being atomically replaced. An agent chip says *what*
the agent is doing, not only for how long. `decklight voiceover` is a
first-class command. `decklight rec` is `decklight cast`. Media gets real byte
ranges. `npm run test:impact` runs only the harnesses a change can reach.

## 0.6.0

28 commits since 0.5.0. The release where the deck's history stopped being
something git knew about and decklight did not. 0.5.0 went looking on other
people's machines; 0.6.0 looks at the record decklight has been keeping all
along — and makes it something you can read, walk, and undo from inside the
deck.

### The durable record (SPEC `PRESENTING`)

`decklight history` is the readout: what decklight committed, which commits
exist nowhere but this machine, and what to type about it. It is a **read**,
which is why it is not `restore` — that one is the write, and its listing is a
means rather than an answer.

`H` opens the same history in the deck. One overlay, one list, one preview:
`⏎` restores the selected version and `R` is the same door, because folding
restore in means there is one place a version is looked at and one place it is
chosen rather than two that had already begun to differ. Every row carries what
that version **was** and what it **changed** — a slide count, and `+added` /
`−removed` — because a hash and a subject cannot tell "tightened the wording"
apart from "cut four slides". The preview has its own transport, so a version
is judged by walking it rather than by its first slide. And `⏎` **asks** before
it writes: restoring is recoverable, but recoverable is not the same as
intended, and the premise of a history is that you opened it to look.

**decklight knows about other machines now.** A remote is offered at `init`,
named while authoring, and reported on exit; unpushed work is called out in the
four places it matters. A pull that would move more than the deck says so
before it moves anything — a fast-forward updates the whole working tree, and
that blast radius should be stated rather than discovered. In **present** mode a
deck cloned from a repo can see its upstream and offer to pull it, `H` being the
door there too: a presented deck has no history to preview, but it has the
question the author's deck does not — *has the author pushed since I cloned
this?*

**`--commit-messages`** ends the wall of `decklight: autosave deck.html`: an
agent reads each commit's diff and writes the subject. The commit lands first
and the subject arrives as an amend, so a slow or missing agent costs a
generically-worded commit rather than a lost one. Opt-in, because a diff of your
deck goes to whichever agent CLI is installed.

### Voice

The speech engine is a choice you can make **from inside the deck** — `N` → live
voice → engine lists every engine with its price note and, for the ones this
machine cannot use, what is missing and the terminal command that fixes it. One
readiness check answers for both the picker and `decklight author`, so a picker
cannot offer what `author` would refuse.

And the system voice you pick is the one that speaks. `createNative` ignored the
per-sentence voice entirely, so all 184 macOS voices played the first one — while
the log printed the name you asked for, which is why it survived so long. A name
this machine cannot say is now an error rather than a silent fallback to the
system default.

`data-narration="hold"` lets a slide hold a beat before the voice moves on, and
a slide with more ⟨CLICK⟩ segments than build steps speaks all of them instead
of dropping the surplus in silence.

### Elsewhere

An agent chip says a job is still running, for as long as it is. The content
editor shows indented, highlighted HTML. An installed theme records which
catalog it came from. `⇧V` records next to the deck rather than into Downloads.
A marketplace can be pinned with `--branch <ref>` — **and it takes a tag**, which
is how a catalog stays on a version known to work.

### Fixed

- **Safari lost the URL.** WebKit caps history writes at 100 per 10 seconds and
  counts `pushState` and `replaceState` against the same budget, so a held arrow
  key left the URL on an earlier slide **permanently** — only a further
  navigation would have resynced it, and at the end of a deck there are none.
  Writes coalesce to one per settled position now, and are verified. Found by
  the cross-engine harness, which is the first thing here ever to drive a deck
  outside Blink.
- **Ports were probed by connecting, not binding.** A Windows reservation has
  nothing listening on it, so the probe called it free and the bind failed
  `EACCES`.
- **A dump that hung took the whole harness with it.** `--virtual-time-budget`
  bounds Chrome's clock, not the wall clock; every dump carries a real timeout
  now, and a stall names the mode it happened in.
- **The soak was not hermetic** — a stray `decklight author` on the default port
  could hang it, because the deck it renders shares a basename with what that
  server was editing.

### Also fixed

- **`narration: { files: 'voiceover', ext: 'wav' }` now works.** The string form
  dropped `ext`, so the documented way to play back a recording — the exact line
  the `⇧V` done card prints — resolved `.m4a` and reported a missing file. The
  vanishingly-unlikely inverse holds too: a deck that wrote `ext: 'wav'` while
  `.m4a` files sit on disk played before this and stops now.
- The features deck and the site describe this release: a slide for the durable
  record, the engine picker on the voice slide, a matching site trait.

### For contributors

The release hook fires on a tag push rather than on the word "tag" anywhere in a
command. `npm run soak` leaves a receipt naming the commit it passed on, and the
pre-release checklist quotes it back — *"did you run the soak"* is a question
answered from memory, and a commit hash is an answer. `notesSegments` moved to
`tools/deck-html.mjs` so the runtime's segment-file mapper is tested against the
actual file-namer rather than a description of it.

## 0.5.0

15 commits since 0.4.0. The release that went looking on other people's
machines. 0.4.0 brought the tests to Windows and found the code ran there;
0.5.0 asked the next question — does it *look* right there, and does it work in
the browser the audience actually has — and the answers cost three real bugs,
two of which nothing in the repo could have caught from Linux and Chrome.

### Fixed

- **A slide transition lasted 350 SECONDS, not 350ms.** `--transition-duration`
  was read with `parseFloat(…) * 1000` and the shipped default is `350ms`, so
  every section kept its `entering`, `leaving`, `tr-<name>` and `active-out`
  classes for five minutes and fifty seconds instead of clearing at 410ms — the
  deck spent a whole talk believing it was mid-move. auto-animate had the
  identical bug, hit it, and fixed it in place; the transition path kept its
  copy, because the fix was made where the bug was seen rather than where the
  decision lived. Both now call one `cssDurationMs` (SPEC `MOTION`) (#330)
- **`A` could not run an npm-installed agent on Windows.** Every agent installs
  from npm and npm installs a JS CLI there as a `.cmd` shim, which Node has
  refused to spawn without a shell since CVE-2024-27980 — so the agent was
  detected, offered in the palette, and then did nothing. The fix is not a
  shell: with one the arguments stop being arguments and become a command line
  for `cmd.exe`, and one of them is your prompt, where `%VAR%` expands before
  any escaping could apply. decklight resolves the shim back to the script it
  runs and spawns node on that, so argv stays argv on both platforms. An agent
  that is found but cannot be run is no longer offered at all (SPEC
  `AGENT_UNITS`) (#318)
- **A stored API key was unprotected on Windows, and the CLI said otherwise.**
  `credentials.json` was written `0600` — a number with no meaning there, so the
  file carried whatever ACL the profile handed it while the wizard printed
  `(0600)` anyway. Windows now gets an explicit ACL, and every sentence decklight
  prints about it is read BACK off the file: the wizard's line, the author
  server's log, and a new `stored credentials:` line in `report-bug`. Setting
  that ACL is three `icacls` steps, not the two the usual recipe gives — an
  entry that is already explicit survives `/inheritance:r` untouched, which only
  a Windows CI run could have shown (SPEC `ENGINES#WIZARD`) (#319, #320)
- **The system voice was unreachable, twice over** — the local-voice probe and
  the native engine each had a defect that hid the other (#316)

### Added

- **⟨CLICK⟩ segments narrate the builds they were written for.** A narrated
  slide used to render as one fully-built still, so a deck whose notes were
  already segmented for its builds lost that in the mp4 — the words for the
  fourth bullet played over a slide that had shown all six from the first frame.
  The sync rule already shipped in the live player; this is the recorded render
  finally mirroring it. `tools/voiceover.mjs` synthesises each segment on its own
  and CONCATENATES them into the per-slide file, so it is the same characters and
  the same TTS bill, and every existing consumer of that file is untouched. A
  marker count that does not match the build count warns naming the slide and
  renders the old way — a wrong sync baked into an mp4 is worse than no sync
  (SPEC `PRESENTING`) (#317)
- **decklight tells you when a newer one exists.** `npx decklight` reuses
  whatever tree npm already unpacked and does not re-resolve `latest`, so the
  first version someone runs is the version they keep. The check is never on the
  critical path: a command prints from a cache file it already has, and the
  refresh happens in a detached child nobody waits for. Silent under `CI`,
  `NO_UPDATE_NOTIFIER`, or when stderr is not a terminal (#315)

### Verified elsewhere

- **`npm run verify` runs on Windows every PR**, and found `contrast` and
  `palette-rules` resolving `themes/` through `new URL(…).pathname` — the trap
  #273 swept out of `cli/` and `tools/`, wearing its Windows face
  (`D:\D:\a\decklight\themes`). Both had never run anywhere but Ubuntu. All
  fifteen *rendering* harnesses passed unchanged, which is the real headline:
  what renders, renders (#322)
- **macOS renders on every PR too**, through `chrome-headless-shell` — the only
  Chrome build a GitHub-hosted macOS runner can start, and four times faster than
  the full browser. Chrome and Chromium both die there with
  `bootstrap_look_up …MachPortRendezvousServer`, on all five flag combinations
  probed, because that runner's session does not permit the lookup. The
  self-hosted Mac runs the real browser on demand, all seventeen in ~155s
  (#324, #325, #326, #327)
- **The deck is checked in Gecko and WebKit** (`npm run cross-engine`, Firefox +
  WebKit through Playwright, every PR). Sixteen assertions per engine about the
  deck being USABLE rather than pixel-identical — three engines will never agree
  on antialiasing. It found a Safari bug on its first run: after fast navigation
  the URL sticks on an earlier slide permanently, because WebKit rate-limits
  history writes and counts `replaceState` against the same budget (#328, open)
  (#329)
- **The soak walks the library, the chrome boundary and the history it builds**
  — 50 steps now. All six unit kinds install, then `list` and `remove`; the
  admission gate's printed digest is asserted to BE the `sha256` a catalog pins;
  a presenter plugin proves `present` layers it on while `bundle` carries no byte
  of it; `restore` finally uses the six steps of history the author leg spends
  building (#321)
- **Motion has a test file**, which is how the transition bug above was found:
  15 unit tests over the decisions (a duration read from CSS, a FLIP from two
  rectangles) and 8 more assertions per engine in the smoke test (#330)

## 0.4.0

20 commits since 0.3.0. The release that stopped taking its own word for it.
0.3.0 shipped marketplaces anyone could host — and a private one could be
registered and then never installed from, because the catalog was read with your
git credentials and its contents were fetched with none. Fixing that turned into
the theme: a journey test that installs the published package and walks it, a
platform that had never run the tests at all, and a video export that had been
throwing away the builds it was asked to show.

### Breaking

- **A marketplace is CLONED, not fetched a file at a time** (`MARKETPLACES#CLONE`,
  SPEC `MARKETPLACE_REGISTRY`). `owner/repo` is shorthand for a clone rather than
  for `raw.githubusercontent.com`, so it uses **your** git credentials and a
  private marketplace works the way `git clone` does in your terminal. The clone
  is kept at `~/.decklight/marketplaces/<name>/` and entries install from it, so
  installing touches no network and the manifest and the artifacts provably share
  one commit — printed by `marketplace list` as `@d19d7e8`. **A catalog cached by
  0.3.0 has no checkout until its next `marketplace update`**, and an install
  before that is a named refusal naming that command, never a silent fetch that
  would only have worked for a public repo (#288, #289, #290)
- **A silent slide builds as it goes** when filmed. Every capture used to be
  `#/<n>/999` — the last build — so a deck's builds never appeared in its video
  at all; the slide arrived finished. Each build step is now its own frame, held
  for `--hold`, so a filmed deck gets longer the more it builds. `--build-hold
  <s>` paces the build-up frames alone (#299, #301)

### Added

- **`npm run soak`** — the release gate this project did not have. It runs `npm
  pack`, installs the tarball into an empty project **whose path contains a
  space**, and drives the installed `decklight` through one user journey: create,
  import, marketplace (clone, pin, install), author (slides added by writing the
  file the way an agent does, edited over the HTTP API, commits watched as they
  land), present, bundle, transform, pdf, publish, validate, record, film, open.
  42 steps, ~70s. Everything it cannot do on a given machine skips **by name**
  (#291, #293, #296, #297, #298, #302)
- **Windows is tested.** `npm test` runs there on every PR — 948 tests, 64
  seconds. `tools/chrome.mjs` can find a browser there at all, which `pdf`,
  `video` and `shot` all needed (#303, #304, #305)
- `--build-hold <s>` for `decklight video` (#301)
- A clone failure names what is actually missing: `git credential fill` decides
  whether this machine has a credential for the host, so the setup instructions
  print when they apply and stay quiet when they do not (#290)

### Fixed

- **`npm test` ran zero tests on Windows** — `node --test test/*.test.mjs` needs a
  shell to expand that glob, and npm runs scripts through `cmd`/`pwsh`. It exited
  1 before the suite started, for as long as the script has existed, so any claim
  that decklight had been tested there was wrong (#306)
- A private catalog's 404 no longer asserts the manifest is missing — the two
  cases are indistinguishable to an unauthenticated fetch, and it now says so
  (#288)
- `decklight video --help` printed to stderr and exited 1, alone among 26
  commands (#294)
- `decklight present`'s refusals did not name themselves — a bare `deck not
  found:` in a terminal running several tools cannot be traced to what printed it
  (#295)
- `themeNameFrom()` split a path on `/` alone, so `theme check C:\themes\aurora.css`
  reported the whole path as the theme's name — and `theme add` would then have
  refused a perfectly good file (#305)
- `linuxFiles()`/`darwinFiles()` built Linux and macOS paths with the host's
  separator, describing a `.app` bundle at `C:\Users\…`; `onPath()` sent a
  backslash path looking down `$PATH` (#305)
- `resolveSource`'s `<url>/raw/HEAD/<rel>` was GitHub-shaped and wrong for GitLab,
  independent of auth — gone with the fetch it belonged to (#289)

### Testing

- `test/video-e2e.mjs` had been filming a **403 error page** since the render
  moved onto the loopback server: its fixture lived in a dot-prefixed directory,
  which the serving core refuses. Every assertion it made — file exists, ~2s
  long, h264 and aac streams — was true of that page, because none looked at the
  picture. It looks now (#300)
- The suite is portable: `PATH` is spelled `Path` on Windows, a `#!/bin/sh` stub
  is not executable there, `os.homedir()` does not read `$HOME`, and a directory
  cannot be removed while a process holds it. A `.gitattributes` keeps text LF on
  every platform (#305)

## 0.3.0

197 commits since 0.2.0. The release where a deck stops being something you
have to trust blindly: you can play someone else's deck safely, verify who
signed it, and install themes, engines and extensions from marketplaces anyone
can host — without third-party code ever executing in front of an audience.

### Breaking

- `decklight dev` is now `decklight author`; `dev` survives as a permanent
  hidden alias. `decklight edit` is **removed** and refuses out loud with the
  new command named — the `/edit/*` endpoint contract is byte-for-byte
  unchanged (#182)
- `--remote` and `--host` are gone from the author server; the phone remote
  lives on `present` (#204)
- Markdown slides are removed (#165)
- 16 homage and novelty themes are no longer built in — they install from the
  official marketplace (#216)

### Playing a deck you did not author

- `decklight present` — a read-only server with no `/edit/*` routes registered
  and a `Content-Security-Policy` sent as an HTTP header, which the document
  cannot override (#185)
- The ingredients label — the runtime hashed against the known-good build, every
  script block and executable attribute itemised as accounted or unaccounted,
  and never a safety verdict (#186, #253)
- `--strict` strips every block that is not the verified runtime and still
  presents faithfully; verification failure degrades to it and says so in the
  terminal, never on the audience-facing page (#187)
- Sigstore signing — `publish` signs by default, `bundle --sign` opts in, the
  detached sidecar is authoritative, and `present` names the signer (#188). A
  verified signature that names nobody no longer gates as verified (#259)
- `.decklight` — deck, signature and manifest in one file, verified before it
  renders, double-click landing in `present` on macOS, Windows and Linux
  (#189). Renamed to `.html` it still plays: the archive lives inside an HTML
  comment closed by the ZIP's own comment field
- The manifest's origin is never printed, because the signature does not cover
  it (#249)

### The marketplace

- `decklight marketplace add|list|update|remove` with `owner/repo`, a git URL or
  a local path; `.decklight/marketplace.json` is the manifest, and the
  first-party marketplace is registered on first run and never fetched until you
  browse (#183)
- Browse in the theme picker (`T`) — preview a marketplace theme live, Enter
  installs it through `theme add` into **Added** (#202, #203). Author mode only:
  a presented deck never touches the network for a theme
- Build-time transforms — extensions run in Node during `bundle` and return
  HTML, so nothing executable travels (#210, #211), with installed import
  adapters running through the same loader (#214)
- `decklight extension check` — lint, then run the submission behind a process
  boundary rather than in the checker's own (#213, #252); installs pin to the
  digest the catalog admitted (#242). The boundary grants its reads on the real
  path, so a submission checked from a symlinked directory — macOS `/tmp`, or
  any temp dir — is no longer refused for the checker's own path handling (#273)
- Presenter-library plugins — chrome from your own library, contained by a
  sandboxed frame, unable to touch slide content (#205)
- Templates, agent skills, import adapters (#206), publish targets beside
  gh-pages (#208), and voices that distribute as references only, so no
  likeness travels (#207)

### Engines on demand

- The wizard framework — core renders, a plugin only declares a schema; the
  prompt names its asker and its destination in words the plugin cannot write
  (#200, #201, #257). Keys land `0600` under `~/.decklight/`, never in a deck
  and never in a bundle of it, and the wizard never triggers in `present` or
  from `file://`
- TTS engines from a marketplace (#270), lipsync engines across a binary, a
  python venv and an API key, and an extensible `A` agent roster with the
  preferred agent remembered (#271)
- An engine declares what it needs from the machine, not just from you (#272)

### Authoring

- Element edit mode (`E`) — a right-click menu to remove, edit or animate any
  element on a slide (#266)
- Deck history (`R`) with live preview and the way back to any of it (#134,
  #136), and one git commit per agent edit carrying the agent's own message
  (#135, #142, #143)
- `decklight upgrade` brings a self-contained deck's runtime up to the installed
  version (#29)
- `decklight import` (PowerPoint, Keynote, Google Slides) (#155), `decklight
  pdf` (#150), `decklight video` (#42), `decklight publish` to gh-pages
- Background image and video slides with full-bleed layouts (#45), runtime LaTeX
  via Temml → MathML Core (#46), theme-aware SVG charts from inline JSON, and
  the ink overlay — `W` pen, shift-`W` laser (#44)
- `split` gains a shared top edge and a footer region (#160); content can no
  longer overflow up onto the pinned title (#153); the overflow guardrail stays
  live (#184) and keeps watching nodes that arrive after it arms (#251)
- `decklight init` offers a git repo, colored next steps, `--open`, and asks
  where the agent skill should go (#120)

### First run

- **A welcome card the first time a browser ever opens a deck, and one tip on
  every load after** — never both in the same load, because a card that has
  just explained `/` should not be followed by a toast explaining `/` (#282,
  closing #149 and #124)

### Narration

- Your own ElevenLabs voices (#148), with eleven_v3 audio tags directing the
  delivery behind an opt-in (#265)
- The voice the machine already has — macOS `say`, Windows SAPI — used when
  nothing else is configured (#156)
- Piper offers the voice download instead of failing on the first sentence
  (#159), with a command that actually runs (#157)
- Recorded narration from a private bucket through signed, expiring manifests
  (#152); a voiced deck says so, once (#151)
- The phone remote moved to `present`, where there is nothing to edit (#199)

### Themes

The graded set and the full `reveal-*` compat set — 46 — stay compiled in, so
`T` works offline. The 16 homage and novelty themes moved to
`decklight/decklight-plugins-official` and install like any third-party theme
(#216):

```sh
decklight theme add star-wars@decklight
```

`theme check` travels with a theme wherever it lives; `palette-rules` is a
curation bar for this project's own collection and stops at its edge.

### Security

A hardening pass across the new surface: the served root scoped to the deck's
directory with dotfiles and non-deck types refused (#254), the CSP set at one
seam (#247), `/edit/*` gated on `Origin` (#243), zip inflation capped (#246),
bridge-supplied voice names rendered as text rather than markup (#245), the
audited bytes served instead of re-read from disk (#248), a hostile
`.decklight` filename kept out of the macOS launcher shell (#241), and
`shot`/`video` rendering over loopback under the present CSP instead of
`file://` (#258).

### Fixed in the pre-release review

The tree was reviewed before tagging; two of the findings were live bugs rather
than untidiness.

- **`decklight import` could not run at all from an install path containing a
  space** — a URL `.pathname` is percent-encoded, so it read its own `themes/`
  as `…/My%20Name/…` and died on a raw ENOENT. Every Windows profile with a
  space in it. Two more of the same shape in `tools/video.mjs`, one of which
  made `node tools/video.mjs` silently do nothing (#275)
- **An imported deck reported its own runtime as untrustworthy.** `decklight
  present` printed `runtime 0.3.0 — DIFFERS from this install's build of 0.3.0`
  on a deck decklight had just written, because `import` inlined the runtime
  through a private copy of the transform that escaped `</script` but not
  `<!--`. The auditor now calls the same function the producers call, rather
  than reproducing it (#276)
- One HTML escape per side, correct in element text and in a double-quoted
  attribute, replacing four that escaped three different character sets under
  two names. `decklight init` now writes `&quot;` in a title containing quotes
  (#277)
- A command that fails prints `decklight <cmd>: <message>`, never a raw Node
  stack; the stack moves behind `DECKLIGHT_DEBUG` with a line saying it is a
  bug worth reporting (#278)

### Project

- SPEC sections are named and cited by mnemonic, never by chapter number (#166)
- The 3,600-line engine split into feature modules (#147); `src/core/` is now 18
- Every deck stamps the version it actually ships, and the build refuses on
  drift (#192)
- The agent loops — triage routing, spec-refine, bug-repro, pr-fix, the PR
  babysitter, greenlight, groom and rebase — with a merge queue gating
  `merge_group` and DCO enforced on every commit
- `engine.js`'s `init()` — 1,618 lines in one function — gave up six clusters
  to modules that can be tested without a browser: the overflow watch, module
  navigation, the finder's index, the debug ring buffer, layout cycling and the
  palette's query handling. Both of the overflow guardrail's shipped bugs were
  about *when* a slide gets measured, and both had reached a release because
  the only way to reach that code was to drive Chrome (#280)
- One package root and one runtime-inlining transform (#276); one failure
  convention, so a command main can be called in-process instead of taking the
  test runner down with it (#278). The suite went 843 → 909 tests
- The docs, the site and the decks were checked against the code and brought
  back in sync (#283). The agent skill's indexed description — the string
  agents match on — had gone stale at "62 built-in themes" for the second time
  in two releases, the site's terminal cast still demonstrated the removed
  `decklight edit`, and a showcase quiz was grading its audience against "62
  themes in 5 packs". Two doc-rot tests now compare every theme and pack count
  in a shipped file against `themes/` and `packs.json`, and refuse any file
  that invokes a removed command

## 0.2.0 — 2026-07-14

105 commits since 0.1.0, and the release narration became the headline: live
voice synthesized from speaker notes as you present, three TTS engines behind
one bridge, the voice as the clock for auto-advance, closed captions, a
lip-synced character overlay, `decklight init` scaffolding the agent skill
alongside the deck, `decklight dev` as the whole authoring loop, 62 themes on
one token contract, and the relicense to Apache 2.0 with a DCO gate. Full notes:
[decklight 0.2.0 — the deck presents itself](https://github.com/decklight/decklight/releases/tag/v0.2.0).

## 0.1.0 — 2026-07-10

The first public release: a decklight deck as one self-contained HTML file,
themed, keyboard-driven, and openable in any browser with no software. (v0.1.1
was tagged but never reached npm — its release run failed on tests fixed later.)
