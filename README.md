# Decklight

A presentation library for people who would rather write their slides than
fight them. A deck is one HTML file. The runtime is one JS file, one CSS file
and a theme, with no dependencies and no build step. It opens straight from
`file://`, it diffs cleanly in git, and an AI agent can read, write and verify
every byte of it.

It is live at [decklight.io](https://decklight.io). The two-minute version is
`demo/intro.html`, the whole journey (an empty folder to a published talk) is
`demo/showcase.html`, and the contract
everything is built against is [`SPEC.md`](SPEC.md), with the marketplace
and library half in [`PLATFORM.md`](PLATFORM.md).

## Why

I got tired of decks being binary blobs. You can't grep a Keynote file, you
can't code-review a PowerPoint, and when slide 12 has a contrast problem at
11pm, you're the one clicking around. I wanted a deck that is plain text end to
end, and a codebase where an agent can do most of the work because it can check
its own results: clipped content flags itself, every theme passes a
machine-checked contrast gate, and a headless render is the test.

That second half is also how this repo runs. Issues are triaged, reproduced,
specified and implemented by agents, and a human approves what ships.
[`CONTRIBUTING.md`](CONTRIBUTING.md) explains the loop if you're curious.

## Quick start

```sh
npx decklight@latest init "My Talk" --dir my-talk
```

The CLI requires Node.js 22 or later.

That writes a `deck.html` in `my-talk/` (slides plus a two-line configuration
block, nothing else) plus a
`.claude/skills/decklight/` skill and an `AGENTS.md`, so Claude Code (or any
agent that reads `AGENTS.md`) has the real authoring contract on hand instead of
guessing from Reveal.js memory. Then it asks whether to open the deck in write
mode: live reload, edits from the browser, an AI agent on `A`, and git
underneath: your work snapshotted as you go, committed when you press `K`.
Say yes. Leave out `--dir` to start the deck in the current directory. Add
`--starter full` for a reference deck instead of the two-slide starter: one
slide per feature (builds, notes, two columns, a table, code, math, a picture,
a chart, a diagram with connectors, chapters, sources), each under a comment
naming the SPEC section to read, so there is always a working slide to copy
from. Keep the
`@latest`: npx resolves it against the registry on every run, so you always
get the current release, whereas a bare `npx decklight` runs any decklight
already installed in the project or globally, however old.

Prefer npm's own scaffolding command? This does the same thing, naming the
deck after its folder ("My Talk"):

```sh
npm create decklight my-talk
```

After that you rarely need a command name:

```sh
decklight                 # in a folder: start a deck, or pick one to open
decklight talk.html       # open a deck: write mode, live reload, an AI agent on A
decklight talk.html --no-trust   # open one you did not write: no-trust mode
decklight https://github.com/you/talk  # clone a deck's repository and open it
decklight talk.pptx       # bring a PowerPoint, Keynote or Slides deck across
decklight talk.decklight  # play somebody else's deck, without trust
decklight bundle talk.html  # one self-contained file to send — the runtime embedded
decklight doctor          # what this machine can do, and how to get the rest
```

Type a command wrong and it tells you which one you meant. Or skip the scaffold
and write the HTML yourself: `decklight vscode` gives VS Code the completions and
snippets for it, and `decklight check` names a slip like `data-buld` with what
you meant. A deck you author is *data* (slides and a JSON
configuration block) and `decklight <deck>` adds the runtime as it serves it, in write mode and in `--no-trust`;
`bundle` embeds it when you hand the file over. This is the whole anatomy:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <script type="application/json" data-decklight-config>
  { "decklight": "0.12.0", "theme": "aurora", "transition": "fade" }
  </script>
</head>
<body>
  <div class="decklight">
    <section>
      <h2>A plain HTML slide</h2>
      <p>With an auto-detected subtitle</p>
      <ul data-build>
        <li>First point</li>
        <li>Second point, revealed on the next advance</li>
      </ul>
      <aside class="notes">Said before the first point. [click] Said as the first appears. [click] And as the second.</aside>
    </section>
  </div>
</body>
</html>
```

Nothing in that file executes. A deck that prefers to load the runtime
itself (`<script src="decklight/dist/decklight.js">` and a
`Decklight.init({ … })` call) is served exactly as written.

## What's in the box

- **Editing in the browser.** In write mode the slide is the editor, and
  small changes never need the HTML or an agent. Double-click any text to
  change it (`⌘B`, `⌘I`, `⌘E` and `⌘K` for bold, italic, code and a link); in
  a list `⏎` starts the next point, `⇥` nests it and `⌃⇧↑` / `⌃⇧↓` (Control-Shift
  on every platform) moves it,
  and in a table `⇥` walks the cells. The bar's **Add** puts a heading, text,
  a list, a quote, a table, code, two columns, a diagram or a chart on the
  slide, ready to type, and a new slide comes as a kind (title and bullets,
  two columns, a section title…). Select an element to move it
  (`⌃⇧↑` / `⌃⇧↓`, or drag its handle), duplicate it (`⌘D`) or remove it (`⌫`);
  a right-click has the rest, with a row for a table, a picture or a wire
  where one is selected. **Open in your editor** (the right-click menu, or
  the palette for the slide) opens the deck file in VS Code, Cursor, Zed or a
  command of your own at that element's or that slide's line, for the edit
  the browser does not offer; it asks once which editor, and Settings changes
  it (a command of your own is set at the terminal: `decklight config editor`). Drop a picture and drag its corners to size it, give
  it alt text, a caption, or make it the slide's background. A chart's
  numbers are a grid in the inspector's Data tab. In a diagram, drag a shape
  to move it, its corners to resize it, and from a dot on its side to another
  shape to connect them: the arrow stays attached when either moves, and
  guides line shapes up as you drag. `I` opens the inspector on whatever is
  selected, with Colors and Type tabs that save as you pick. Every edit lands
  in the file at once, and `⌘Z` (`Ctrl+Z`) takes it back. `decklight check`
  reports what an author or an agent would otherwise only see by looking:
  clipped slides, crowded ones, missing images, notes whose [click] count
  disagrees with the builds, a wire that names a shape its diagram lacks. In
  the deck, the palette's *Review: Check deck…* lists the same in one docked
  panel, each finding with its quick fix.
- **Chapters.** `data-module` marks chapters, and `G` shows the outline.
- **Builds.** `data-build` on a container makes each child a step. The layout
  never jumps.
- **Diagrams.** Inline SVG written with `var(--d-*)` tokens recolours with every
  theme and can draw itself in, an arrowhead riding the tip and a dashed line
  drawing dashed from its first frame.
- **Motion.** Slide transitions, Magic Move between slides, looping element
  effects. All of it respects reduced-motion.
- **Themes.** 46 themes in 2 packs, every one behind WCAG contrast gates. `T`
  picks one, `⌃T` generates a new one that passes the same gates.
- **Code and math.** highlight.js styled through theme tokens, LaTeX rendered
  to MathML with bundled Temml. No webfonts, no build step.
- **Charts.** `data-chart` plus a small JSON block gives you a theme-aware SVG
  chart: bar, line, area, pie, donut, scatter. A line can turn dashed at
  "now" and carry a shaded band, so a forecast, a learned range, a marked
  anomaly and a threshold are data too.
- **Terminals.** `decklight cast` records a real PTY session and the deck
  replays it, typing and streaming. Never a video.
- **Narration.** Text-to-speech reads your notes in sync with the builds, or you
  record your own voice one beat at a time. Captions and auto-advance come with
  it. The notes are the script, and a script's own markers work as written:
  `[pause]` holds a beat, `[long pause]` two, `[click]` cuts a beat, in any
  spelling. ElevenLabs v4 (the default model) acts on audio tags
  like `[whispers]` or `[laughs]`; any other voice leaves them out. Your agent
  can add those tags, or write terse notes for the ear, as sentences a person
  would say, and the notes editor shows before and after until you save.
  ElevenLabs voices are listed by language, and the voice library finds a
  native one for a translated deck. A synthesized recording tells you what it
  cost: clips reused against clips sent to the engine. A deck can assign each
  line to a different speaker with `@voice:` in the notes. Mix AI voices, recorded
  takes and a part you read live from **Who speaks** in the Narration panel.
- **Translation.** `decklight translate talk.html --to fr` generates a French
  deck beside the source. Use **Languages…** in write mode to see what needs
  updating and switch between versions. Each language has its own narration tracks.
- **A face for the voice.** `V` → Character: a 2D narrator whose lips follow
  the voice, or a talking head made from your photo (or from a few seconds of
  you filmed in the deck) lip-synced with Wav2Lip on your own machine, set up
  once with `decklight setup face …`. `decklight narrate <deck> --face`
  cuts the lip-sync into the recorded track, so it plays with nothing running.
  A dialogue can show two presenters at once. Film your own lines, trim the
  camera frame and replace a green or blue background.
- **Record from an iPhone.** In write mode on a Mac, open the recording card
  and choose **Pair iPhone**. Scan the code in Decklight Recorder on an iPhone
  on the same local network, then follow the script on your phone. The Mac needs
  FFmpeg. Use **Watch recording** to replay the take with sound in the card.
- **Video.** `decklight video` renders the deck to mp4, mov or webm, narrated
  by its track with subtitles in the file or beside it, and re-voices a slide
  whose notes moved. The same export is a palette row, which can voice the
  range with the live voice first.
- **Edit history.** Press `H` in write mode to preview individual undo and
  redo steps alongside saved versions. Press Enter twice on a step to go there.
  The steps are available in decks without Git.
- **Review.** Reviewers comment on slides, the review travels as a git branch,
  and a comment finds its slide again after the deck has moved. The author
  answers from inside the deck, and `I` shows what a slide is standing on:
  its sources, written from inside the deck too.
- **In and out.** PowerPoint, Keynote and Google Slides come in, with charts as
  data, SmartArt as diagrams, and what somebody drew (shapes, lines, groups,
  rotation) as the drawing it was. PDF and PowerPoint go out for whoever
  still asks, in the theme on screen.
- **Safe to receive.** A deck that runs code of its own is named before it
  opens, and asked about: trust its source and it opens in write mode, decline
  and it plays without trust under a CSP with that code stripped. `--no-trust`
  forces the safe mode; `publish` signs what it ships.
- **Design systems.** A company's tokens, art and slide templates, referenced
  by a deck from a marketplace and served into it, never copied: a slide names
  a template, fills its slots, and follows the system when it changes. A design
  system can also carry the brand itself: a palette of scales, its own themes
  drawn only from it, and roles (`text-accent`, `surface-card`) that each theme
  sets, so the deck is held to the brand and `T` recolours every role. A design
  system can also define drawing rules that `decklight check` reports by slide. *Look:
  Design systems…* and *Slide: Use slide template…* in the palette, in write mode.
- **Extensible without shipping code to the audience.** Themes, skills,
  speech engines and presenter plugins install from any git repo. Nothing
  executable travels inside a deck.

Every item above has a SPEC section behind it. The index at the top of
`SPEC.md` maps the names to the sections. The words themselves (write mode, bundle, cast,
narrate, template, library, gate) are defined once in
[`docs/GLOSSARY.md`](docs/GLOSSARY.md).

## The CLI

`decklight help` lists the commands, `decklight help <command>` prints its flags,
and `decklight --version` reports the installed build.

| Writing | |
|---|---|
| `init ["Title"]` | scaffold a deck and the agent skill, then open it in write mode (`--no-open` keeps the browser closed; `--starter full` writes one slide per feature to copy from) |
| `vscode [deck.html]` | write `.vscode/` beside a deck so VS Code helps you type it: every `data-*` attribute Decklight reads completes with its values and a line on what it does, and `dl-slide`, `dl-build`, `dl-notes`, `dl-diagram`, `dl-chart`, `dl-compare`, `dl-figure` and `dl-conversation` expand to the markup. An existing `settings.json` gains one key and keeps the rest (`init --vscode` does it for a new deck) |
| `skills [agent…]` | install the authoring, slide-writing and voiceover skills for Claude, Codex, OpenCode or IBM Bob. Write mode reports when an installed skill needs an update |
| `<deck.html \| url>` | the deck is the command. Write mode: live reload plus every bridge this machine can run, under one Ctrl-C (`--open` for the browser; a git URL clones the repo and opens the deck inside). In the browser editing is on: double-click text to edit it (`⌘B`, `⌘I`, `⌘E` for bold, italic and code while you do), drop a picture onto a slide, the bar's Layout for a layout, `S` for notes, `O` to rearrange slides; `Lock deck` in the palette turns changes off until you unlock |
| `check deck.html` | lint it headlessly: clipped slides, missing assets, [click] beats out of step with the builds, a misspelled attribute, build effect or configuration key with what was meant (`--json`; `--watch` checks again on every save, in a terminal beside your editor, until Ctrl-C) |
| `narrate deck.html` | the narration into a folder beside the deck: an engine reads the notes, or you do with `--mic`, one [click] beat at a time (`--slides 7` for one slide); `--face` gives the recorded track its lip-sync, so the character plays it with nothing running |
| `translate deck.html --to fr` | translate the slide text and speaker notes into French. `--status` reports what needs updating, and `--slides` limits the run to specific slides |
| `cast script.term.yaml` | record a terminal session in a real PTY (`cast refresh` re-runs, `cast export` writes asciicast) |

| Sharing | |
|---|---|
| `<deck> --no-trust` | open a deck you didn't write in no-trust mode: every edit route refuses, it is served under a CSP, and what it will execute is listed first (`--audit` prints that label and exits; a repository URL clones it first, into the same clone write mode uses). Comments (`M`) work here too; a `.decklight` is without trust by nature |
| `bundle deck.html` | one self-contained HTML file (`--all` merges a playlist, `--module` takes one chapter with its narration, `--sign`, `--deck`) |
| `publish deck.html` | bundle and push to GitHub Pages, Netlify, Vercel or a folder (`--audio` carries the narration inside the page) |
| `pdf deck.html` | one slide per page (`--notes`, `--handout`) |
| `pptx deck.html` | a PowerPoint file, every slide a picture, notes as notes |
| `video deck.html` | a narrated video in MP4, MOV or WebM, with optional subtitles. Choose `--render exact` (the default) or `--render live`, in the CLI or **Export a video…** in the palette. Use `--slides 5-9` for part of the deck and `--voiceover` to synthesize narration first. |
| `enhance deck.html --slides 3` | add ElevenLabs v4 audio tags to the notes with the prompt ElevenLabs publishes: your agent drafts, decklight checks no word changed (`--all`, `--dry-run`) |
| `enhance deck.html --spoken --slides 3` | write terse notes for the ear, as sentences a person would say: your agent rewrites, decklight checks every `[click]` and `[pause]` survived |
| `enhance deck.html --match-slide --slides 3` | reword the notes to agree with what the slide shows, its terms, numbers and order: checked like `--spoken` |
| `enhance deck.html --rewrite --slides 3` | say the same thing more clearly, nothing added or dropped: checked like `--spoken` |

| Keeping track | |
|---|---|
| `comments deck.html` | what reviewers said, resolved against the deck as it is now; `comments submit` sends a reviewer's comments back as a branch |
| `history deck.html` | what decklight committed and what is only on this machine |
| `restore deck.html` | put the deck back to any commit that touched it |
| `upgrade deck.html` | bring a bundled deck's inlined runtime up to this version (`--link` un-embeds it, so the deck is data again) |

| Bringing things in | |
|---|---|
| `import talk.pptx` | convert PowerPoint, Keynote or Google Slides (`--theme template` keeps its palette, `--shapes strict` draws only snapped diagrams) |
| `theme add\|remove\|list\|gate` | mark a marketplace theme for a deck to carry, or unmark it (`list` says which it carries); `gate` validates a theme file against the token contract, the gate a catalog runs |
| `marketplace add owner/repo` | register a catalog; it is cloned with your git credentials, then read from disk |
| `design-system add acme@acme-mkt talk.html` | reference a company's design system: its tokens, art and slide templates, served from the marketplace on this machine (`list`, `templates`, and `gate`, the gate a catalog runs) |
| `font add inter@type-mkt talk.html --use` | reference a typeface from a marketplace: its faces and licence travel with the deck and its bundle, offline; `--use` opens the deck in it (`list`, and `gate`, the gate a catalog runs) |
| `marketplace list` / `outdated` / `update <name>` | what each catalog offers; which are behind their source (asked, nothing fetched); and an update, which says what's new in the catalog and what it now has newer than what you installed (`nord@acme 1.0.0 → 1.1.0`, and the command that takes it). In write mode, `/` → **Marketplaces…** does all of it, and adds one, from the deck |
| `marketplace auto-check on\|off` | off until you turn it on: an edit server that starts asks whether a marketplace is behind (at most twice a day, nothing fetched), and the deck offers the update. It never takes one by itself. **O** on **Marketplaces…** is the same switch |
| `library add <kind> <name>` | install into your own library: a `plugin` (presenter chrome over any deck you open, with or without trust; `bundle` never carries it), a `skill`, an `importer`, a `transform`, an `engine`, a `voice` or an `agent` (`remove`, `list [kind]`) |
| `library gate <kind> <path>` | the marketplace admission gate for a `transform` or a `plugin` |

| Odds and ends | |
|---|---|
| `setup voice` / `setup face` | set up live narration, or a talking head, once; every deck you open uses it |
| `trust list` / `trust forget <deck>` | the decks whose script you said you trust, and forgetting one so the next open asks again |
| `associate` | make double-clicking a `.decklight` file open it without trust |
| `config editor` | show, set or clear the editor used by **Open in your editor** |
| `report-bug` | print the version and environment facts a bug report needs |
| `doctor` | what this machine can do (Chrome, ffmpeg, git, agents…) and the install line for what it can't |

The runtime has zero dependencies. highlight.js and Temml are bundled at build
time; `node-pty`, `js-yaml`, `sigstore` and Playwright are optional and used by
the CLI only.

## Keys

| Key | Action |
|---|---|
| `→` `←` `Space` | next / previous build or slide |
| `S` | this slide's speaker notes: editable in write mode, read-only under `--no-trust` |
| `⌥⏎` / `Alt+Enter` | speaker view: a second window with notes, next slide and timer (again: rehearse cue cards) |
| `T` | theme picker, `⌃T` generate a theme |
| `⎵` | play / pause the voice once one is chosen; otherwise it advances |
| `V` | everything about the voice: tracks, live voice, character, record, captions, speed |
| `M` | review comments: `⏎` jumps to the slide, `R` marks one done and again reopens it, `D` hides the done ones, `⌫` deletes one of yours; `⇧M` writes one |
| `K` | commit what you changed, with a message; `⌘Z` / `Ctrl+Z` undoes an edit; `⌘⏎` / `Ctrl+Enter` fullscreen, `⇧F` hides the arrows and slide number there and while the speaker view is open |
| `H` | the deck's history, every version previewed live, `⏎` restores one |
| `I` | the inspector: everything about this slide, or the selected shape's colours and type; its sources |
| `/` | command palette: every action at the root, named `Category: Action` (`Voice: AI voice…`), filtered by any words you type; *Preferences: Settings…* holds the knobs (clock, progress bar, captions, voice speed, the editing bar). `G` finds a slide, `O` rearranges them, `A` asks the agent |
| `?` | every key |

## Working from a checkout

```sh
git clone https://github.com/decklight/decklight && cd decklight
npm install          # also builds dist/
npm test             # unit tests
npm run verify       # build + headless render assertions, needs Chrome
```

A deck you author carries no runtime: `decklight <deck>` references
`dist/decklight.js`, `dist/decklight.css` and one theme file into it as they
serve it. To hand it over, `bundle`: one file, and nothing else to copy.

<p align="center">
  <img src="docs/architecture.svg" width="860" alt="Decklight architecture: one deck.html and a theme.css feed a zero-dependency browser runtime; the CLI, the deck server in its write and no-trust modes, and the tts bridge run beside it on localhost; a verification band of contrast gates, palette rules and headless render assertions holds everything to SPEC.md.">
</p>

Every commit needs a DCO sign-off (`git commit -s`). The rest of the process,
including how the agent loops work, is in [`CONTRIBUTING.md`](CONTRIBUTING.md).
To report a security problem, see [`SECURITY.md`](SECURITY.md); never open a public issue for one.

## License

[Apache 2.0](LICENSE).
