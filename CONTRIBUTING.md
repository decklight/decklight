# Contributing to Decklight

Thanks for your interest in contributing! Decklight is free and open source
under the [Apache License 2.0](LICENSE), and contributions of all kinds are
welcome: bug reports, themes, docs, and code.

A security problem is the exception: report it privately, as [`SECURITY.md`](SECURITY.md) says, and never as an issue.

## Development setup

Decklight is plain JavaScript (ESM) with no runtime dependencies.

- Node.js >= 22
- `npm install`: dev dependencies (esbuild, highlight.js, temml), and
  it builds `dist/` for you via the `prepare` script
- `npm test`: run the test suite (`node --test`)
- `npm run build`: bundle `src/index.js` → `dist/decklight.js`
- `npm run verify`: build, then the render/lint harnesses (needs Chrome)
- `npm run soak`: one end-to-end pass as a *user*, on macOS in CI for every PR and before a release by hand (below)
- `npm run test:impact`: which tests **this** change needs (below)

A new CLI command is one row in `cli/commands.mjs` (which module, which
exported main) plus its paragraph in the help text in the same file;
`test/commands.test.mjs` fails when the two disagree, or when a row names a
module or an export that does not exist.

### `npm run test:impact`: the edit-run loop

`npm run verify` runs its harnesses side by side, `VERIFY_JOBS` at a time
(half your cores, at most six; `VERIFY_JOBS=1` is the old serial run, output
streamed), each harness rendering every page in one headless browser of its
own. Three that measure the real clock (`record-render`,
`narration-render:record` and `perf-render`) run after the rest, alone. On a 12-thread Windows
laptop that is ~8 minutes, against ~19 serial. While you are iterating on one
subsystem, most of it is still waiting for harnesses that cannot see your
change.

```sh
npm run test:impact                 # what would run, against origin/main
npm run test:impact -- --run        # run it
npm run test:impact -- --since main # compare against another ref
npm run test:impact -- src/core/review.js   # ask about explicit paths
```

Editing `src/core/review.js` selects `review-render` alone: **15s instead of
11 minutes**. The map lives in `tools/test-impact.mjs`; add a rule when you add a
harness, and `test/test-impact.test.mjs` will tell you if the two lists drift.

Two things it deliberately does **not** do. It never picks unit tests: `npm test`
is ~48s because node runs the 85 files in parallel, 38 of them finish under
0.3s, and selecting a subset would save seconds while risking the one file that
mattered, so the unit suite always runs whole. And a path the map does not
recognise selects **every** harness, loudly: a picker that guesses "probably
nothing" on an unfamiliar path turns an unrun suite into a green line.

It is a developer shortcut, not a gate. CI runs everything, because the map is a
claim about the code and the full suite is what notices when the claim is wrong.

### `npm run soak`: the release gate

`npm test` and `npm run verify` both drive `cli/decklight.mjs` out of the working
tree, so neither can see a bug in the **package**. 0.3.0 shipped three that were
invisible from inside the repo: a raw `ENOENT` on any install path containing a
space, an ingredients label reporting `runtime … DIFFERS from this install's
build` on a deck decklight had just written, and a README quick start that
failed because `init` scaffolds an already-self-contained deck.

`npm run soak` is the missing shape. It runs `npm pack`, installs the tarball
into an empty project **whose path contains a space**, and drives the installed
`decklight` bin through one full journey: init, import, marketplace, write mode
(adding and editing slides over the HTTP API, and watching the commits land),
present, bundle, `--check`, and opening the result in a real browser (50 steps,
asserting
at each step, most importantly that every deck it produces reads `identical to
this install`).

`import` is a leg of its own because two of those three bugs lived there, and
`test/import-render.mjs` could not see either: it renders an imported deck from
the working tree, and neither bug was about rendering.

Beyond the journey it also covers the paths that are hard to reach any other
way: a **pinned transform** installed from a `file://` marketplace and actually
run by `bundle --transform`, with `UNIT_PINNING`'s two refusals (no pin, wrong
pin) asserted either side of it, and **`publish`** against a local bare repo, which
exercises the whole git plumbing offline and proves your working tree, index and
checked-out branch are untouched, and a **roster sweep**: every command answers
`--help` with exit 0, and a bad input is a refusal that names itself. That sweep
found two bugs on its first run (#294, #295), both of them one command sitting
quietly outside a convention everything else follows.

The **library** is walked end to end (#311): all six unit kinds install from
that same `file://` catalog, and each is then `list`ed and `remove`d, the two
verbs a user reaches for when something is wrong, and the ones only `add`
covered before. `extension check` runs as the marketplace's own admission gate,
asserting that the digest it prints is the same `sha256` the catalog entry pins,
and that a transform calling `fetch()` is refused by name. A **presenter
plugin** proves the boundary that has no package-level test anywhere else: it
installs into `~/.decklight/plugins/`, `--no-trust` layers it onto what it SERVES
while the file on disk keeps its mtime, and a bundle made a moment later carries
no byte of it. A **theme** is marked for the deck through the edit server
(`POST /deck/edit/theme/mark`), the one marketplace consumer the rest of the journey
skips, which writes a reference into the config block and never CSS; the leg
checks the served page links it from the marketplace and that `bundle --theme`
carries it, then takes the mark back with `Z`, which is both the route's own
claim and how the leg leaves the deck as the twenty steps after it expect it.
**`restore`** finally uses the history the author leg spent six steps building:
back to what `init` wrote, then forward again, asserting the old commit is still
there, since restoring writes a new commit rather than rewriting. And the
**agent skill** installed into the project has its front matter checked against
the installed package (its theme count has gone stale twice).

It also covers the two capabilities that need more than Node: **`cast`** records a
cast in a real PTY (after asserting that, without the optional deps, the refusal
names the package *and* the command that installs it), and **`video`** renders a
deck to an mp4 that `ffprobe`, not decklight, vouches for, **twice**: once
silent, once narrated. The narrated pass supplies its own `voiceover/` directory
(the seam `video --voiceover` leaves behind) so it needs no TTS engine, no key
and no network, and it asserts the thing that distinguishes the two: a narrated
slide holds for the audio's *real* duration plus the tail, and the film measures
around -23 dB where the silent one measures -91.

It is manual and deliberately in neither blessed suite: it takes a real `npm
install`, and skipping inside `npm test` would let "green" mean "not actually
run". With no Chrome, no network, no ffmpeg or no build toolchain for `node-pty`
it skips those steps **by name** and runs the rest; with no `git`/`npm` it skips
entirely and exits 0. `DECKLIGHT_SOAK_KEEP=1` leaves its temp dirs for a
post-mortem.

One leg reaches across releases: it installs a **published** decklight from npm,
scaffolds a deck with it, and upgrades that deck with the build under test: the
only check that `upgrade` does what it exists for, since everything else in the
repo tests one version against itself.

Once a release is on npm, `node tools/released-runtimes.mjs` adds its runtime's
hash to `cli/released-runtimes.json` (`--check` says whether one is missing).
That list is how the next version knows a deck bundled by this one is
decklight's and opens it without asking (SPEC `PRESENTING_MODES`); a release
left off it makes every deck it bundled ask on open.

It runs on macOS, Linux and (**written but never executed**) Windows: the
platform decisions live in `test/soak-platform.mjs`, pure over an injected
`platform` and covered by `npm test`, so the Windows branches are checked from
any machine even though no Windows machine has run them. A run on Windows says
so on its own banner rather than implying it is proven.

A full-fat run needs: Chrome, network, ffmpeg + ffprobe, and a C toolchain. It
takes about 77s with all of them, ~12s without Chrome and ffmpeg (the two video
legs are 55% of a full run: one Chrome launch per frame, and builds have frames
now).

### `npm run cross-engine`: the browsers the audience has

Every harness in `verify` drives Chrome, so for a long time nothing here checked
that a deck works in **Gecko or WebKit**, a strange gap for a product whose
promise is that you send someone one HTML file and they double-click it, in
whichever browser is already open. Safari is the default on every Mac and iPad
in the room.

`test/cross-engine.mjs` loads `demo/showcase.html` in Playwright's Firefox and
WebKit and makes eight assertions per engine, all about the deck being **usable**
rather than about pixels: it mounts, the welcome card dismisses, one slide is
active, `→` walks all 39 slides, slides build a step at a time, nothing clips its
frame, the URL agrees with the slide on screen, nothing throws. Three engines
will never agree pixel-for-pixel, and a diff that fails on antialiasing teaches
nobody anything.

Playwright is an **optional** dependency and its browsers are a separate
download, so the harness skips by name without them:

```sh
npm install --include=optional
npx playwright install firefox webkit
npm run cross-engine
```

`CROSS_ENGINE_STRICT=1` turns those skips into failures: CI sets it, because a
job that skipped silently would be a green tick for nothing at all. It runs on
Ubuntu, because this is about the *engine* and not the platform.

### `npm run e2e:edit`: write mode, read back from the file

The editing harnesses in `engine-render` run the page against a fake server:
they prove what the page sent and nothing about what the server then wrote
into the author's file. `test/edit-e2e.mjs` closes that gap. It starts the real
edit server on a scratch copy of a fixture deck, drives the page with
Playwright's real keyboard and mouse in the system Chrome, and after each
gesture reads the deck file: what was written, that nothing else changed, that
one gesture is one write and one undo takes it back. It covers typing in a
bullet list, a link, adding a table, a chart and a picture, a background
picture, moving an element, and a diagram's connectors.

It is part of `verify`, and like `cross-engine` it skips by name without
Playwright (`npm install --include=optional`). No browser download is needed:
it uses the Chrome every other harness uses. `EDIT_E2E_STRICT=1` turns the skip
into a failure, and the cross-engine job in CI, which has Playwright, runs it
that way.

### `perf-render`: how a long deck feels

Every other harness runs a deck of a few slides. `test/perf-render.mjs [N]`
builds one of N (200 by default) from a fixed seed
(`test/fixtures/big-deck.mjs`: bullets, columns, a diagram every fifth slide,
a chart and a code block every tenth, notes on all, builds on half), loads it on
the real clock and times the load, `goto(N)`, fifty `next()`, the overview
opening and closing, a `sync()` after an edit, and the heap after load and after
five overview cycles. Each measure is the median of three fresh pages, judged
against `BUDGETS` at the top of the file, which are about twice what CI
measured: they catch a tenfold regression, not a 10% one. A measure over budget
fails by name, with its number and its budget; `PERF_BUDGET=overviewOpenMs=5`
overrides one for a run. The table is printed and written to
`perf-results.json`, which CI keeps as an artifact.

### `engine-render`: where a new harness mode goes

`test/engine.html` is one page that `engine-render` opens once per mode
(`?mode=<name>`): the editor and presenter checks, 180 modes in ten groups. The
page is only a shell (the slides every mode starts from, the helpers, init, and
the code that reports). A mode's set-up and checks live in a file of its own:

```
test/engine/
  fetch-mock.js            the fake edit server every mode talks to
  <group>/modes.js         the group's index: each mode, and its file
  <group>/<mode>.js        a mode's set-up, its fixtures and its checks
```

The group is the folder, and it is the `engine-render:<group>` harness `verify`
runs the mode in: `themes`, `palette`, `narration`, `navigation`, `handover`,
`sources`, `typing`, `blocks`, `diagrams` or `builds`. A change to a mode's
file selects that group alone in `npm run test:impact`.

**To add a mode,** write its file in the group it belongs to and add one line
to that group's `modes.js`:

```js
// test/engine/diagrams/modes.js
engineModes('diagrams', {
  …
  wirecolour: 'wirecolour.js',
});
```

```js
// test/engine/diagrams/wirecolour.js
engineMode({
  setup() {           // before init: the slide this mode needs
    if (mode === 'wirecolour') document.querySelector('.decklight').insertAdjacentHTML('beforeend', '<section>…</section>');
  },
  async run() {       // after init: what it checks, into `r`
    if (mode === 'wirecolour') {
      r.oneWire = document.querySelectorAll('.cn-wire').length === 1;
      r.PASS = r.oneWire;
    }
    return true;
  },
});
```

Then `node test/engine-render.mjs wirecolour` runs it, and `verify` runs it
with the rest of its group. Nothing else needs editing: `engine-render`'s
mode list and `verify`'s groups are read off the indexes
(`test/engine-modes.mjs`), and `test/verify-harnesses.test.mjs` fails when an
index names a file that does not exist or a file is in no index.

A mode's file hands the page its hooks, every one optional, and the page calls
them in this order:

| hook | when |
|---|---|
| `head()` | before the runtime loads: what the deck's `<head>` carries |
| `setup()` | before init, once storage is primed: slides to add, stubs |
| `lateSetup()` | before init, after slide 3 has taken the mode's `LK` markup |
| `options()` | returns what `Decklight.init` is given (`{}` when it returns nothing) |
| `async run()` | after init: the checks, written into `r`; ends `return true` so the page reports `r` |

Modes that share their checks share a file, and each block keeps the
`mode === '…'` test it always had: `typing/listkeys.js` holds `listkeys`,
`tablekeys` and the rest of the list and table keys. A mode with `&` in the
index (`'skeys&nosrv'`) is the same file run with more in its query string.
The files are classic scripts, not modules: they share the page's globals
(`deck`, `r`, `press`, `settle`, `CALLS` and the rest), as the inline script
they came from did. A fixture only one file's modes use sits at the top of
that file; the fake server's answer for it stays in `fetch-mock.js`, which is
still one file for every mode.

### Which platforms `verify` is known to pass on

| platform | `npm test` | `npm run verify` |
|---|---|---|
| Linux (CI) | ✅ every PR | ✅ every PR, ~140s |
| Windows (CI) | ✅ every PR | ✅ every PR, ~5 min |
| macOS (hosted, `chrome-headless-shell`) | ✅ every PR | ✅ **15 of 17**, ~30s |
| macOS (self-hosted runner) | ✅ | ✅ **on demand**, all 17, ~155s |
| macOS (local) | ✅ | ✅ ~135s |
| macOS (GitHub-hosted runner) | ✅ | ❌ **cannot run headless Chrome at all** |

`verify · macos` runs on a self-hosted Mac and is **dispatched, not automatic**
(`gh workflow run CI --ref <branch>`): the runner is a laptop, and a job queued
against a sleeping one sits pending for hours and then fails. Ask for it before
a release, or after a change that touches rendering.

The last row is a fact about GitHub's runner, not about decklight or about macOS
(#309): the self-hosted row above it is the same operating system, passing.
Chrome finds its child processes over a Mach port registered in the session
bootstrap namespace, and a hosted macOS runner's session does not permit the
lookup, so no renderer ever spawns and every harness hangs until it is killed.
**Five flag variants were probed and all five fail identically**: with
`--no-sandbox`, without it, bare `--headless`, `--headless=new`, and with a
private `--user-data-dir`, so it is not a flag. `--version` answers fine, which
is why it looks like a working browser until something asks it to render. Making
it work with a real Chrome would mean a GUI session (`launchctl asuser`).

**One build does work there**: `chrome-headless-shell` (the old headless
implementation, headless by construction rather than by flag) dumps a DOM on
the hosted runner in **0.4s**, because it never goes through the multi-process
rendezvous the other two die in. Chromium proper fails like Chrome does.

That is what `verify · macos-hosted` drives, so macOS rendering is checked on
every PR without anyone's laptop, in ~30s, because old headless is markedly
faster than the full browser. **Two harnesses are skipped there, by name.** Old
headless refuses `fetch()` over `file://` whatever `--allow-file-access-from-
files` says, and both are about exactly that: `player-render` loads its cast
fixtures that way, and `shot-render` asserts that the danger it exists to
contain *is real*, which on this binary it is not. Both run on Linux on every
PR, and on Windows on every push to `main` (`verify · windows` is the slowest
job in CI and gates neither PRs nor the merge queue; `gh workflow run CI --ref
<branch>` asks for it early on a PR that touches rendering).

The two macOS jobs are complements, not alternatives: the hosted one catches a
layout or font regression on the PR that causes it, and the self-hosted one
drives the browser a presenter actually uses, on demand.

Attempting it was worth it anyway: Windows found `contrast` and `palette-rules`
resolving `themes/` through `new URL(…).pathname`, the trap #273 swept out of
`cli/` and `tools/`, wearing its Windows face (`D:\D:\a\decklight\themes`).
Both had never run anywhere but Ubuntu. The sweep that guards against it now
covers `test/` too.

`dist/` is build output and is **not** in git; it is derived from `src/`, so
versioning it would only buy unreviewable minified diffs and source/dist drift.
`npm install` builds it, `npm publish`/`npm pack` rebuild it, and CI rebuilds it
before both the npm release and the site deploy. It is still shipped in the npm
package (`package.json`'s `files`). If the demos under `demo/` come up blank in
a fresh checkout, you skipped `npm install`.

## The loops

An issue opened here is read, sorted, and worked on by a chain of agent loops.
Each one hands to the next through a **label**, and the labels are the only
controls: apply one by hand at any point to route, re-run, or skip a step.

```
                       issue opened
                            │
                    ┌───────▼────────┐
                    │  issue-analyzer│  is it a bug or a feature?
                    └───┬────────┬───┘
                 `bug`  │        │  `needs-spec`
                    ┌───▼──┐  ┌──▼────────────┐
                    │ bug- │  │ spec-refine   │  does it already exist?
                    │ repro│  │               │  draft the spec + mockups
                    └───┬──┘  └──┬────────────┘
      `repro-confirmed` │        │ `needs-po-review`
        / `cannot-repro`│        │
                        │     ┌──▼──────────────┐
                        │     │  YOU review it  │  edit the ticket freely
                        │     └──┬──────────────┘
                        └────────┤  you label `ready-to-dev`
                            ┌────▼────────┐
                            │ ready-to-dev│  implement, test, screenshot, PR
                            └────┬────────┘
                                 │ auto-merges on green
                    ┌────────────▼──────────┐
                    │ pr-babysitter         │  notices a stalled PR
                    └────────────┬──────────┘
                                 │ you label `fix-it`
                            ┌────▼───┐
                            │ pr-fix │  fixes what broke
                            └────────┘
```

**Nothing is built without a human.** Every path to `ready-to-dev` runs through
someone with write access applying that label: the loops before it only ever
research, propose, and gather evidence.

### issue-analyzer: triage

Every new issue gets read against the code and answered. It renders a verdict (
bug, feature, or question), applies the routing label, and starts the next loop.
Bug reports also get the checklist: which version, what error, is the repro
enough for someone else to follow, and which files are likely involved.

### bug-repro: evidence

A **`bug`** ticket gets tried, not just discussed: Claude builds current `main`,
follows the repro steps in a real browser, and reports what actually happened:
verbatim failing output, screenshots, and a hypothesis of the cause. The verdict
lands as `repro-confirmed` or `cannot-repro`. It never fixes anything; the fix is
your decision, taken with the evidence in the thread.

### spec-refine: the proposal

A **`needs-spec`** ticket gets turned into something reviewable. The loop asks
first whether the ask *already exists* (decklight is small; half of all asks are
a keypress away from something shipped), and if it doesn't, rewrites the ticket
in the house style (outcome, user flow, acceptance criteria, prior art with file
paths) and renders **mockups** of the proposed UI as real screenshots.

It ends at **`needs-po-review`**: the ticket is yours. Edit the body however you
like, then label `ready-to-dev` to queue the build, or leave your notes in a
comment and cycle `needs-spec` for another pass; the loop reads the thread and
revises rather than starting over.

### ready-to-dev: the build

A ticket labelled **`ready-to-dev`** is picked up automatically:

1. **Claude implements it** on `ticket/<n>`, having read `SPEC.md` first: a change
   that contradicts the spec is a change *to* it, and updates it in the same commit.
2. **`npm test` and `npm run verify` must pass.** `verify` drives a real headless
   browser; a test that would pass without the change is treated as a bug.
3. **It has to be seen.** The agent exercises the feature in a browser and
   screenshots it (`tools/shot.mjs`, whose `--drive` runs a snippet inside the page
   so the shot shows the *feature*, not the title slide). The driver is committed
   under `shots/` so a reviewer can see how it was exercised.
4. **A PR opens with those screenshots inline**, review requested from the Product
   Owner ([@gphilipp](https://github.com/gphilipp)).
5. **It merges itself.** Auto-merge is armed when the PR opens, so it lands as
   soon as CI goes green. A green suite says the code does what its tests say;
   only a picture says the feature is the one the ticket asked for, which is why
   the screenshots stay in the PR for him to look at, before or after it lands.

Write the ticket so step 3 is possible: the issue template asks *"how would you demo
it?"* precisely because that answer becomes the screenshot.

Kicking it off by hand: label an issue `ready-to-dev`, or run the workflow with an
issue number (`gh workflow run ready-to-dev.yml -f issue=42`).

Screenshots live on an orphan `shots` branch (evidence, never source) so a year of
PNGs never lands in the history everyone clones. Each loop keeps its own corner:
`issue-<n>/` for implementation shots, `spec-<n>/` for mockups, `bug-<n>/` for
repro evidence.

### pr-babysitter and pr-fix: after the PR opens

When a maintainer comments on or reviews an agent PR, and once a week for all of
them, **pr-babysitter** looks at the PR and comments when it is stuck: CI red (with the error, not just the fact), a conflict with `main`, or
review comments nobody answered. A quiet check costs nothing: no agent runs. It
only ever comments.

When a finding is worth acting on, label the PR **`fix-it`** and **pr-fix**
attempts it: it reproduces the failure on the branch, fixes the cause, and pushes
one signed-off commit. One label, one attempt: the label comes off afterwards,
so a wrong fix leaves the PR no worse than it was. It fixes the failure, never
the ticket, and never makes a test pass by weakening it.

> **Why the split?** The babysitter runs on a schedule, so nothing gates it, and
> the text it reads (comments, review threads, CI logs) is writable by anyone
> with a browser. Giving *that* trigger a shell and a push token would let a
> stranger's comment steer a commit into the repo. `fix-it` costs write access to
> apply. The schedule has no hands; the hands have no schedule.

### Tokens, pushes and release tags

The loops that change code (ready-to-dev, pr-fix, claude-rebase) never push
from the runner the agent worked on. The agent commits in a checkout that holds
no credentials. Its commits leave that job as a git bundle, and a second job, on
a fresh runner that ran no agent, clones the repository, takes the commits from
the bundle, checks each one for a sign-off, and pushes. Only commits cross
over: no git hook, git config or other file from the agent's checkout is ever
run where a token is present. A check after the agent step also fails the run,
and nothing is pushed, if the checkout's git hooks or git config changed while
the agent worked.

A token reaches git as an HTTP header, never inside a remote URL or a
command-line argument.

**`CI_NUDGE_PAT`** is the one long-lived token the loops use. It exists so that
their pushes and PRs start CI, which GitHub does not do for `GITHUB_TOKEN`. It
is read only by the jobs that push, never by a job an agent runs in. Keep it:

- a fine-grained token, limited to this repository alone;
- with **Contents** and **Pull requests** at read and write, and nothing else
  (no Actions, Administration, Environments, Secrets or Workflows);
- with an expiry date. Check the scope again each time you rotate it.

**Release tags.** A `v*.*.*` tag starts the npm release, so only maintainers
create, move or delete `v*` tags: a tag ruleset on the repository enforces it.
The publish job also runs in the `release` environment, which waits for a
maintainer's approval, so a tag on its own never ships a package.

**Third-party actions are pinned to a commit** (`owner/action@<full sha> # vX.Y.Z`),
because a tag can be moved by whoever owns the action and a commit cannot.
GitHub's own `actions/*` keep their major tag: they come from the same vendor
as the runner, so a pin there buys no trust the job does not already extend.
A CI step fails a workflow that names a third-party action by tag or branch,
and Dependabot opens one grouped PR a week to move the pins.

### Label reference

| Label | Meaning |
|---|---|
| `bug` | Triage says it's a defect; the repro loop tries it |
| `needs-spec` | Feature ask queued for spec refinement |
| `repro-confirmed` / `cannot-repro` | What the repro loop found |
| `needs-po-review` | A spec is drafted and waiting on the Product Owner |
| `ready-to-dev` | Spec'd and approved: the build loop implements it |
| `in-dev` | The build loop is working on it |
| `fix-it` | Ask the pr-fix loop to attempt a fix on this PR |

## Submitting changes

1. Fork the repo and create a branch.
2. Make your change, with tests where it makes sense.
3. Before pushing, run `npm run lint`, `npm run typecheck`, `npm test`, and `npm run build`.
4. Sign off every commit (see below) and open a pull request.

## Developer Certificate of Origin (DCO)

Contributions are accepted under the Apache License 2.0. Instead of a CLA,
this project uses the [Developer Certificate of Origin](https://developercertificate.org)
(DCO): by signing off a commit you certify that you wrote the change or
otherwise have the right to submit it under the project's open source license.

Every commit in a pull request must carry a `Signed-off-by:` line matching
the commit author. Git adds it for you with the `-s` flag:

```sh
git commit -s -m "Add aurora theme"
```

which appends:

```
Signed-off-by: Your Name <your.email@example.com>
```

A CI check enforces this on every pull request.

### Fixing a missing sign-off

- Last commit only: `git commit --amend -s --no-edit`
- Multiple commits: `git rebase --signoff origin/main`

then force-push your branch: `git push --force-with-lease`.

### DCO v1.1 text

```
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

## License

By contributing to Decklight, you agree that your contributions will be
licensed under the [Apache License 2.0](LICENSE).
