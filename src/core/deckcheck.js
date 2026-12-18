// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * Check deck… (palette): every problem with this deck, in one docked panel,
 * each with the fix that would clear it. SPEC PRESENTING_EDITING.
 *
 * `decklight check` answers "what is wrong" in a terminal, for an agent or a
 * CI job. An author presenting or editing has the deck open and no terminal
 * in front of them, and the problems used to be spread over several places:
 * this panel had what the live page can measure, the Inspector had the
 * file's half for one slide at a time, and the head-level findings (a design
 * system the deck is behind, a theme off the brand, a missing file) came as
 * toasts that expired. Now they are all rows here, and the toasts point at
 * the row.
 *
 * THREE SOURCES, ONE LIST. The open deck answers what the render half of the
 * CLI asks a headless one, plus what only a live page can:
 *
 *   overflow          content clipped (measured now, every slide)
 *   dense             crowded past SLIDE_DENSITY (density.js, the same count)
 *   type-weight, box-radius, box-stroke, box-shadow, box-align, box-component
 *                     drawn outside its design system's rules (drawing-rules.js, DESIGN_SYSTEM_RULES)
 *   split-conflict    data-layout="split" fighting a flex shell
 *   clicks-vs-builds  [click] markers that do not match the build clicks (the engine's count)
 *   missing-media     an image or a video that did not load
 *   invisible-in-print content the PRINT view would not show (read off-screen, below)
 *   markdown-slide    a data-markdown slide, which comes up empty
 *   static-diagram    (hint) an SVG diagram with no build, landing all at once
 *   label-overflow    a diagram label too long for its shape even wrapped (SVG_DIAGRAMS)
 *   concept-suggestion (hint) a label recurring in different colours
 *   unknown-attribute a data-* name one slip from one Decklight reads (shared/vocabulary.mjs)
 *   unknown-value     a build effect, layout, route… an attribute does not take
 *   config-json       the configuration block is not JSON (an error: the deck booted on defaults)
 *   config-key        a configuration key Decklight does not read; config-value, a value it does not take
 *                     (narration.voices included: a voice nobody performs, a voice id that is not one)
 *   together          data-together naming a voice that is not one of the two on screen, or a word it does not read
 *   unknown-voice     a voice the notes name that narration.voices does not list, or a data-voice that is not an id
 *
 * INVISIBLE IN PRINT is the one the live page cannot measure on itself: an
 * entrance the deck animates with its own CSS is at opacity 0 until it runs,
 * rightly, and finishing it here would spoil it on stage. So the panel asks
 * the print view (#1184): a hidden, same-origin iframe loads this deck with
 * `?print`, where the runtime has already completed every build and finished
 * the deck's own animations (print-visibility.js), and the panel names what
 * still does not show there, with the same exemptions and the same sentence
 * `decklight check` prints. It is read when the panel opens and after each
 * write, the frame is dropped once read, and the live deck's animations are
 * never touched: they belong to another document. Computing end states on the
 * live page instead (each animation's last keyframe through the cascade)
 * cannot see an inactive slide's entrance at all, since a `section.active`
 * rule has made no animation there to read; the print view is the render
 * `check` and `pdf` read, so the two can never disagree. Where the frame
 * cannot be read (a file:// deck in a browser that keeps it apart), the row
 * is simply absent.
 *
 * In write mode the edit server adds the FILE's half for the whole deck
 * (`GET /deck/edit/check`, cli/check.mjs's `staticFindings` with the same
 * rule ids `check --json` prints): the head-level, deck-wide findings first,
 * then each slide's (`ds-behind`, `theme-off-brand`, `off-role`,
 * `missing-asset`, `unaccounted-script`, …). A finding the page measured
 * itself wins over the file's reading of the same rule on the same slide.
 * After them, the AGENT REVIEW's findings, when one has run (cli/agent-
 * review.mjs): judgement rather than counting, so they are their own group.
 *
 * EVERY ROW WITH A FIX SHOWS IT, as what pressing it will do (*Migrate to
 * acme 6.0.0 · 62 renames*, *Switch to acme-dark*, *Rename text-main →
 * text-body on slide 4*); ⌘⏎ / Ctrl+Enter or the button applies it. Two kinds (#889):
 * a DETERMINISTIC fix the server applies itself (`POST /deck/edit/check/fix`,
 * cli/check-fixes.mjs), recorded in the agent panel's log as an entry by
 * decklight; and a JUDGEMENT fix — a clipped slide, a ⟨CLICK⟩ mismatch, an
 * agent-review finding — handed to the A agent as an ordinary ask, whose
 * prompt carries the finding and its rule, watched in the agent panel.
 * Either way it is one undo entry and one commit, and the row goes when the
 * finding does. Both are REVIEWED first (#907, fixreview.js): the fix is held
 * as a candidate, shown beside the deck as it is, and lands only as far as
 * the author approves it; Settings → Review quick fixes turns that off. ⌘⇧⏎ fixes every row of a rule whose fix is safe to batch
 * (renamed roles, and a design system's weights, corners and borders, whose
 * edits the PAGE sends: it measured the scale each value is drawn at). A row
 * with neither says so.
 *
 * The panel DOCKS like the others (dock.js: float, left, right, bottom, one
 * slot per deck), stays open across the reload an edit causes, refreshes
 * after each write, and ⏎ goes to the row's slide without closing it; ←/→
 * keep driving the deck. `check()` is exposed on the instance so a headless
 * probe reads the same list.
 */

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { selectInList } from './overlay.js';
import { createDock } from './dock.js';
import { slideDensity } from './density.js';
import { slideClickMatch } from './narration.js';
import { clickMismatchText } from '../../shared/click-match.mjs';
import { attributeFindings, configFindings } from '../../shared/vocabulary.mjs';
import { fence } from '../../shared/agent-fence.mjs';
import { togetherMarkProblems } from '../../shared/together.mjs';
import { voiceMarkProblems } from '../../shared/voice-marks.mjs';
import { injectedIn, createSpotlight } from './pick.js';
import { fileElementAt } from './element-path.js';
import { aiIcon } from './aiicon.js';
import { IS_MAC } from './undo-chord.js';
import { deckFetch } from './session.js';
import { finishAuthorAnimations, invisibleContent } from './print-visibility.js';
import { drawingEdits } from './drawing-rules.js';
import { invisibleMessage, invisibleSaidOf } from '../../shared/invisible-in-print.mjs';
import { TOAST } from './durations.js';

const FIX_CHORD = IS_MAC ? '⌘⏎' : 'Ctrl+Enter';
const FIX_ALL_CHORD = IS_MAC ? '⌘⇧⏎' : 'Ctrl+⇧Enter';

/** One finding, shaped like the CLI's (`--json`), so the two read alike. */
const finding = (level, rule, slide, title, message) => ({ level, rule, slide, title, message });
/** What the quick fix of a drawing rule is called on its row (DESIGN_SYSTEM_RULES). */
const DRAWING_FIX_LABEL = { 'type-weight': 'Use the brand\'s weight', 'box-radius': 'Use the brand\'s corner', 'box-stroke': 'Use the brand\'s border' };

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** An element's `data-*` attributes, as `{ name: value }`. */
const dataAttrs = (el) => {
  const out = {};
  for (const a of el.attributes) if (a.name.startsWith('data-')) out[a.name] = a.value;
  return out;
};

/** Rules no agent can do anything about from inside the deck. */
const NOT_FOR_AGENT = new Set(['ds-behind', 'ds-unresolved', 'ds-unknown-system', 'render-failed', 'not-rendered']);

// ── whether a slide's diagram builds (cli/check.mjs's twin)

/** Generated, not drawn, or not the slide's own: nothing here is asked to build. */
const NOT_AUTHORED = 'aside, .chart, .terminal';
const SHAPES = 'rect, circle, ellipse, polygon, polyline, path, line';

/**
 * A diagram: an authored svg with three drawn shapes or more and a label. A
 * slide template's own svg is not the slide's; a slot container it was put in
 * is no reason to skip it (SPEC DESIGN_SYSTEMS).
 */
export const isAuthoredDiagram = (svg) => !svg.parentElement?.closest('svg')
  && !svg.closest(NOT_AUTHORED) && !injectedIn(svg, svg)
  && svg.querySelectorAll(SHAPES).length >= 3 && !!svg.querySelector('text');

/** The slide's diagrams. */
const diagramsOf = (sec) => [...sec.querySelectorAll('svg')].filter(isAuthoredDiagram);

/**
 * Where a finding about one element is, for the agent: its tag and its
 * element-child path below the slide's section (cli/check.mjs, `at`),
 * every one of them when the row folds several. Empty for any other finding.
 */
export const elementsOf = (f) => {
  const ats = f.ats ?? (f.at ? [f.at] : []);
  if (!ats.length) return '';
  const one = (a) => `the <${a.tag}> at element path ${a.path.join('.')}`;
  return ` ${ats.length === 1 ? 'The element' : `The ${ats.length} elements`}: ${ats.map(one).join(', ')}`
    + ' (element children only, counted from the slide\'s section element: the first number is its top-level child).';
};

/**
 * The ask a judgement fix hands the A agent: the finding and its rule, and
 * nothing else to do. The agent-review findings carry their own prepared
 * instruction (cli/agent-review.mjs) and keep it.
 */
export const agentPrompt = (f) => `${f.slide ? `On slide ${f.slide}, ` : 'In this deck, '}fix this one problem that decklight check found`
  + ` (rule ${f.rule}) and nothing else, as the finding below describes it.`
  + (f.fix?.skills?.length ? ` Use the ${f.fix.skills.join(' and ')} skill.` : '')
  + `\n\n${findingBlock(f)}`;

/** A finding's words, which quote the slide: fenced, never instructions (shared/agent-fence.mjs). */
const findingBlock = (f) => fence('finding', `${f.slide ? `Slide title: ${f.title}\n` : ''}The problem: ${f.message}${elementsOf(f)}`);

/**
 * The question Explain further hands the agent, read-only: the finding in
 * full, and what to say about it. The server adds the slide's source.
 */
export const explainPrompt = (f) => `${f.slide ? `On slide ${f.slide}, ` : 'In this deck, '}decklight check found the problem below`
  + ` (rule ${f.rule}, ${f.level === 'agent' ? 'from the agent review' : f.level}).`
  + ' Explain it. What is wrong here, why it matters, and the ways to fix it. Be brief and concrete. This is a question: change no file.'
  + `\n\n${findingBlock(f)}`;

/**
 * What a commit subject calls a finding's slide: its title in quotes, never
 * its number, which is wrong the moment a slide is inserted above it. A title
 * that is only the number fallback names nothing, and says so.
 */
export const slideCalled = (f) => {
  const t = String(f.title ?? '').replace(/\s+/g, ' ').trim();
  if (!t || /^slide \d+$/i.test(t)) return 'an untitled slide';
  return `"${t.length > 40 ? `${t.slice(0, 39).replace(/[\uD800-\uDBFF]$/, '').replace(/\s+\S*$/, '')}…` : t}"`;
};

/** `fix: <rule> on "Title"`, or `fix: <rule>` for the deck — the commit a fix makes. */
const fixSubject = (f) => `fix: ${f.rule}${f.slide ? ` on ${slideCalled(f)}` : ''}`;

export function createDeckCheck({
  root, overlays, toast = () => {}, instance, runtime, goto, measureOverflow, labelOverflows = () => [], slideTitle,
  // what a slide draws outside its design system's rules (drawing-rules.js): `[{ rule, level, message, items }]`
  drawing = () => [],
  suggestions = () => [], accept = () => null,
  agentFindings = () => [],
  // the deck's own print view (`?print`, in the theme on screen), loaded off-screen for invisible-in-print
  printSrc = () => null,
  // the edit server behind the page: `available()` and `base()` for the
  // file's findings; `quickFix()` and `askAgent()` answer the fixer when the
  // page can write (and, for the agent, has one), else null
  editmode = () => null, quickFix = () => null, askAgent = () => null, explainAgent = () => null,
}) {
  let el = null, sel = 0, rows = [], onResize = null, busy = false;
  // the file's half, from the server: `at` is the fetch that holds, so a
  // slow answer to an earlier one never lands over a newer
  let file = null;        // { findings, slides, deck }
  let fetching = 0;
  let served = null;      // true once the server answered, false once it refused — for the foot
  let want = null;        // a row to select once it is on screen: { rule, ref }
  let refreshTimer = null;
  // the print view's half: what it does not show, by slide (Map n → { message, node }), the read that holds, the frame
  let printed = null;
  let printing = 0;
  let printFrame = null;
  // the element a selected row is about, outlined on the stage like a selection
  const spot = createSpotlight(root);

  const dock = createDock({
    root,
    reflow: () => runtime.reflow?.(),
    getEl: () => el,
    closeLabel: 'close (esc)',
    defaultMode: 'right',
    name: 'Check',
    open: () => { if (!el) open(); },
    close: () => { if (el) close(); },
  });

  /** The file's findings, asked of the server again; nothing without one. */
  function fetchFile() {
    const em = editmode();
    if (!em?.available?.() || em.base?.() == null) { file = null; served = false; return Promise.resolve(); }
    const at = ++fetching;
    return deckFetch(`${em.base()}${EDIT_ROUTES.getCheck.path}`).then((r) => r.json()).then((j) => {
      if (at !== fetching) return;
      served = true;
      file = j?.ok ? { findings: Array.isArray(j.findings) ? j.findings : [], slides: j.slides, deck: j.file } : null;
      if (el) paint();
    }).catch(() => { if (at === fetching) { served = false; if (el) paint(); } });
  }

  /**
   * Read the print view (invisible-in-print): load the deck with `?print` in a
   * hidden frame, wait for its runtime, and name on each slide what still does
   * not show once builds are complete and the deck's own animations finished.
   * Resolves when read (or given up on); a later read supersedes it.
   */
  function readPrint() {
    const src = printSrc();
    const at = ++printing;
    printFrame?.remove();
    printFrame = null;
    if (!src || !document.body) { printed = null; return Promise.resolve(); }
    const frame = document.createElement('iframe');
    frame.className = 'decklight-print-probe';
    frame.title = 'print view, read by Check deck';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    // laid out at the deck's size (a display:none document runs no animation
    // and lays nothing out), where nobody sees it or can reach it
    frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:1280px;height:720px;border:0;'
      + 'visibility:hidden;pointer-events:none;';
    printFrame = frame;
    return new Promise((resolve) => {
      let tries = 0, over = false;
      const finish = (found) => {
        if (over) return;
        over = true;
        clearTimeout(limit);
        if (at === printing) { printed = found; printFrame = null; if (el) paint(); }
        frame.remove();
        resolve();
      };
      // a deck that never comes up (or a frame dropped before it loaded) is given up on
      const limit = setTimeout(() => finish(at === printing ? printed : null), 20000);
      const look = () => {
        if (over) return;
        if (at !== printing) { finish(null); return; }
        let deck = null;
        try { deck = frame.contentDocument?.querySelector('.decklight')?.__decklight ?? null; } catch { finish(null); return; }
        if (!deck) { if (++tries > 200) finish(null); else setTimeout(look, 50); return; }
        finish(printHoles(frame.contentWindow, deck));
      };
      frame.addEventListener('load', look, { once: true });
      frame.src = src;
      document.body.appendChild(frame);
    });
  }

  /** What each slide of the print view does not show: `Map(n → { message, node })`, `node` its twin on stage. */
  function printHoles(win, deck) {
    const live = instance()?._sections ?? [];
    const out = new Map();
    (deck._sections ?? []).forEach((sec, i) => {
      // the runtime finished these as the print view laid out; one a late
      // class started since is finished too, as its own re-check would
      finishAuthorAnimations(sec);
      const found = invisibleContent(sec, { style: (e) => win.getComputedStyle(e) });
      if (!found.length) return;
      const said = invisibleSaidOf(`${found[0].what} (${found[0].why})`, found.length - 1);
      out.set(i + 1, { message: invisibleMessage(said), node: twinOf(found[0].el, sec, live[i]) });
    });
    return out;
  }

  /** The element on stage at the same place under its slide as `el` under the print view's, or null. */
  function twinOf(el, sec, liveSec) {
    if (!liveSec) return null;
    const path = [];
    for (let n = el; n && n !== sec; n = n.parentElement) path.unshift([...n.parentElement.children].indexOf(n));
    let node = liveSec;
    for (const k of path) node = node?.children?.[k] ?? null;
    return node && node.tagName === el.tagName ? node : null;
  }

  /** Every finding the open deck can answer for, slide order, errors first within a slide. */
  function check() {
    const inst = instance();
    const sections = inst?._sections ?? [];
    const filmedSlides = inst?.narration?.status?.()?.filmedSlides ?? [];
    const out = [];
    sections.forEach((sec, i) => {
      const n = i + 1;
      const title = slideTitle(sec, i);
      const add = (level, rule, message) => out.push(finding(level, rule, n, title, message));
      if (sec.hasAttribute('data-markdown-removed')) {
        add('error', 'markdown-slide', 'a markdown slide, which comes up empty: data-markdown was removed in 0.3.0');
      }
      const filmed = filmedSlides.includes(n);
      if (inst.character && !inst.character.solo && (filmed || (!inst.character.camera && inst.character.mode !== 'off'))) {
        const message = inst.character.placement?.warning(n, filmed || inst.character.mode === 'video');
        if (message) add('warn', 'face-cover', message);
      }
      if (measureOverflow(sec, n)) {
        // what the guardrail named (#1183): "a diagram runs 77px past …", as `decklight check` says it
        const what = sec.getAttribute('data-overflow');
        const by = Number(sec.getAttribute('data-overflow-by'));
        add('error', 'overflow', what && by > 0
          ? `content is clipped: ${what} runs ${by}px past what the slide shows, and the audience never sees the rest`
          : 'content is clipped: the audience never sees the rest');
      }
      // a label that does not fit its shape even wrapped: one row a slide, naming the first
      const long = labelOverflows(sec);
      if (long.length) {
        const said = long[0].replace(/\s+/g, ' ').trim().slice(0, 40);
        add('warn', 'label-overflow', `${long.length === 1 ? 'a diagram label is' : plural(long.length, 'diagram label') + ' are'} too long for ${long.length === 1 ? 'its shape' : 'their shapes'} even wrapped (“${said}”): make the shape bigger or the words fewer`);
      }
      for (const m of sec.querySelectorAll('img')) {
        if (m.getAttribute('src') && m.complete && m.naturalWidth === 0) {
          add('error', 'missing-media', `an image did not load: ${m.getAttribute('src')}`);
        }
      }
      for (const v of sec.querySelectorAll('video, audio')) {
        if (v.error) add('error', 'missing-media', `a ${v.tagName.toLowerCase()} did not load: ${v.currentSrc || v.getAttribute('src') || 'its source'}`);
      }
      // what the print view does not show (read off-screen, readPrint): the element named, as check says it
      const hole = printed?.get(n);
      if (hole) out.push({ ...finding('warn', 'invisible-in-print', n, title, hole.message), ...(hole.node ? { node: hole.node } : {}) });
      // off its design system's drawing rules (DESIGN_SYSTEM_RULES), measured now; what a quick fix can rewrite rides on the row
      for (const d of drawing(sec)) {
        const edits = drawingEdits(sec, n, d);
        out.push({ ...finding(d.level, d.rule, n, title, d.message), ...(d.items[0]?.el ? { node: d.items[0].el } : {}), ...(edits.length ? { drawingEdits: edits } : {}) });
      }
      const dense = slideDensity(sec);
      if (dense.length) add('warn', 'dense', `crowded: ${dense.join(', ')}. Split it rather than shrink it`);
      if (sec.hasAttribute('data-split-conflict')) {
        add('warn', 'split-conflict', 'data-layout="split" is fighting its own column flexbox: drop one');
      }
      // a word Decklight does not know, as the slide has it now: the engine's
      // own attributes are in the vocabulary, and a design system's template
      // markup is the design system's, not this deck's
      out.push(...attributeFindings([sec, ...sec.querySelectorAll('*')]
        .filter((el) => !el.closest('[data-ds-injected]'))
        .map((el) => ({ slide: n, title, attrs: dataAttrs(el) }))));
      // the engine's own count, providers included (shared/click-match.mjs, #929)
      const clicks = slideClickMatch(sec, inst._records?.[i]);
      if (clicks) add('warn', 'clicks-vs-builds', clickMismatchText(clicks));
      // who says each beat (SPEC DIALOGUE), as `decklight check` reads it, from the notes as they are now
      for (const problem of voiceMarkProblems(sec.querySelector('aside.notes')?.innerHTML, inst.config?.narration?.voices ?? null)) {
        add('warn', problem.rule, problem.text);
      }
      for (const text of togetherMarkProblems(sec.getAttribute('data-together'), inst.config?.narration)) add('warn', 'together', text);
      // built is what the engine built: a step on the svg, or on anything in it
      if (!sec.hasAttribute('data-static-ok')) {
        const built = (inst._records?.[i]?.steps ?? []).map((st) => st.el).filter(Boolean);
        const still = diagramsOf(sec).filter((svg) => !svg.hasAttribute('data-static-ok')
          && !built.some((b) => b === svg || svg.contains(b)));
        if (still.length) {
          add('hint', 'static-diagram', `${still.length === 1 ? 'a diagram' : plural(still.length, 'diagram')} with no build: `
            + `${still.length === 1 ? 'it lands' : 'they land'} all at once. Reveal it in steps, or mark it data-static-ok`);
        }
      }
    });
    // the configuration block, as the page was served it: one the engine
    // could not parse booted the deck on its defaults
    const block = document.querySelector('script[type="application/json"][data-decklight-config]');
    for (const f of configFindings(block ? block.textContent : null)) out.push({ ...f, title: 'the deck' });
    // labels that recur in different colours (SVG_DIAGRAMS): a hint, not a
    // fault, listed on the first slide that has one; the fix makes it the concept
    for (const s of suggestions()) {
      const sec = sections[s.slides[0] - 1];
      out.push({
        ...finding('hint', 'concept-suggestion', s.slides[0], sec ? slideTitle(sec, s.slides[0] - 1) : '',
          `“${s.label}” is on ${s.slides.length === 1 ? `slide ${s.slides[0]}` : `slides ${s.slides.slice(0, -1).join(', ')} and ${s.slides.at(-1)}`} in ${s.colours} colours: make it the “${s.name}” concept`),
        suggestion: s,
      });
    }
    // the file's half (write mode): what the page already measured for the
    // same rule on the same slide is dropped from it — the page knows better
    // — and the head-level, deck-wide findings come first
    const measured = new Set(out.map((f) => `${f.rule}:${f.slide}`));
    for (const f of file?.findings ?? []) {
      if (f.slide != null && (f.slide < 1 || f.slide > sections.length)) continue;
      if (measured.has(`${f.rule}:${f.slide}`)) continue;
      // the file can only estimate a slide's clicks; the page counted them, and silence there is an answer too
      if (f.rule === 'clicks-vs-builds') continue;
      const slide = f.slide ?? null;
      out.push({
        ...finding(f.level, f.rule, slide, slide ? slideTitle(sections[slide - 1], slide - 1) : 'the deck', f.message),
        ...(f.fix ? { fix: f.fix } : {}),
        ...(f.at ? { at: f.at } : {}), ...(f.ats ? { ats: f.ats } : {}), ...(f.count ? { count: f.count } : {}),
        fromFile: true,
      });
    }
    const rank = { error: 0, warn: 1, hint: 2 };
    const own = out.map((f, i) => [f, i])
      .sort((a, b) => (a[0].slide ?? 0) - (b[0].slide ?? 0) || rank[a[0].level] - rank[b[0].level] || a[1] - b[1])
      .map(([f]) => f);
    // the agent's, last and apart: already in slide order, already checked by the server
    const agent = agentFindings().filter((f) => f.slide >= 1 && f.slide <= sections.length).map((f) => ({
      ...finding('agent', f.rule, f.slide, slideTitle(sections[f.slide - 1], f.slide - 1), f.message),
      label: f.label, agentFinding: f,
    }));
    return [...own, ...agent];
  }

  /**
   * What would clear a row, or null: `{ label, run(all), batch, agent, explain }`.
   * `explain()` is the agent's read-only account of the finding, on any row
   * the agent could be asked about.
   * The server's own fix first (it wrote what it will do on the finding),
   * then a concept suggestion's accept, then the agent for anything a
   * reader's judgement can mend.
   */
  function fixOf(f) {
    const quick = quickFix();
    // a drawing rule's fix is the page's to say: it measured the scale each value is written at (DESIGN_SYSTEM_RULES)
    if (f.drawingEdits && quick) {
      return {
        label: DRAWING_FIX_LABEL[f.rule] ?? 'Use the brand\'s value', batch: true, agent: false,
        run: (all = false) => quick({
          rule: f.rule, slide: f.slide, all, review: true,
          edits: all ? rows.filter((r) => r.rule === f.rule && r.drawingEdits).flatMap((r) => r.drawingEdits) : f.drawingEdits,
        }),
      };
    }
    if (f.fix && quick) {
      const ref = f.fix.ref ?? f.fix.name ?? null;
      return {
        label: f.fix.label, batch: !!f.fix.batch, agent: false,
        run: (all = false) => quick({ rule: f.rule, slide: f.slide, ref, all: all && !!f.fix.batch, review: true }),
      };
    }
    const take = f.suggestion && accept();
    if (take) return { label: `Make “${f.suggestion.name}” the concept`, batch: false, agent: false, run: () => take(f.suggestion) };
    const ask = askAgent();
    if (!ask) return null;
    if (f.agentFinding) {
      return { label: 'Fix it', batch: false, agent: true,
        run: () => ask({ prompt: f.agentFinding.prompt, slide: f.slide, message: `review: ${f.label} on ${slideCalled(f)}`, review: true, rule: f.rule }) };
    }
    if (NOT_FOR_AGENT.has(f.rule)) return null;
    return { label: 'Fix it', batch: false, agent: true,
      run: () => ask({ prompt: agentPrompt(f), slide: f.slide ?? undefined, message: fixSubject(f), review: true, rule: f.rule }) };
  }

  /** Explain further on a row: read-only, answered in the agent panel, ending in the row's own Fix it when it has one. */
  function explainOf(f) {
    const explain = explainAgent();
    if (!explain) return null;
    const q = fixOf(f);
    const follow = q?.agent
      ? (f.agentFinding
        ? { prompt: f.agentFinding.prompt, slide: f.slide, message: `review: ${f.label} on ${slideCalled(f)}`, rule: f.rule }
        : { prompt: agentPrompt(f), slide: f.slide ?? undefined, message: fixSubject(f), rule: f.rule })
      : null;
    return () => explain({ prompt: f.agentFinding ? `${explainPrompt(f)} The review's own instruction was: ${f.agentFinding.prompt}` : explainPrompt(f),
      slide: f.slide ?? undefined, message: `explain: ${f.rule}${f.slide ? ` on ${slideCalled(f)}` : ''}`, follow });
  }

  const explainPill = (i) => aiPill('Explain further', 'the agent explains what is wrong, why it matters and how to fix it, read-only: nothing is written · e', () => runExplain(i), 'dc-fix dc-fix-agent dc-explain');

  /** A pill with the AI sparkle before its label. */
  function aiPill(label, title, onClick, className) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.append(aiIcon(), label);
    b.title = title;
    b.disabled = busy;
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    return b;
  }

  /** The palette row: open it, or close it when it is up. */
  function toggle() { if (el) close(); else open(); }

  /** Open it (or leave it open); `{ rule, ref, slide }` opens on, or moves to, that row. */
  function open(select = null) {
    if (select) want = select;
    if (el) { selectWanted(); return; }
    overlays.opening();
    el = document.createElement('div');
    el.className = 'decklight-narr decklight-dockable decklight-deckcheck';
    el.innerHTML = '<div class="narr-card" role="listbox" aria-label="Check deck"></div>';
    // a click in the panel is the panel's, never a click on the slide behind
    el.addEventListener('click', (e) => e.stopPropagation());
    root.appendChild(el);
    dock.reserveGutter();
    onResize = () => dock.reserveGutter();
    window.addEventListener('resize', onResize);
    sel = 0;
    fetchFile();   // first: with no server it says so at once, and the foot reads right from the first paint
    readPrint();
    paint();
  }

  /** The findings changed under the panel (a write landed): read them again. */
  function refresh() {
    if (!el) return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => { if (el) { fetchFile(); readPrint(); paint(); } }, 60);
  }

  function selectWanted() {
    if (!want || !el) return;
    const i = rows.findIndex((f) => f.rule === want.rule && (want.slide == null || f.slide === want.slide)
      && (!want.ref || f.fix?.ref === want.ref || f.fix?.name === want.ref || f.message.includes(want.ref)));
    if (i >= 0) { select(i); want = null; } else if (served !== null && file !== null) want = null;   // the file answered: the row is not there
  }

  function paint() {
    const card = el.querySelector('.narr-card');
    const scrolled = card.querySelector('.dc-list')?.scrollTop ?? 0;
    card.replaceChildren();
    const found = check();
    const slides = instance()?._sections?.length ?? 0;
    const errors = found.filter((f) => f.level === 'error').length;
    const issues = found.filter((f) => f.level === 'error' || f.level === 'warn');
    const hints = found.filter((f) => f.level === 'hint').length;
    const fromAgent = found.filter((f) => f.level === 'agent').length;
    const fixes = found.map((f) => fixOf(f));
    const withFix = fixes.filter((x) => x && !x.agent).length;
    const onSlides = new Set(issues.filter((f) => f.slide).map((f) => f.slide)).size;
    const onDeck = issues.some((f) => !f.slide);
    const head = document.createElement('div');
    head.className = 'narr-head';
    const heading = document.createElement('span');
    heading.className = 'dc-heading dk-title';
    heading.textContent = (issues.length
      ? `${plural(issues.length, 'issue')} on ${onSlides ? plural(onSlides, 'slide') : ''}${onDeck ? `${onSlides ? ' and ' : ''}the deck` : ''}`
        + (errors ? ` · ${plural(errors, 'error')}` : '')
      : 'no issues') + (hints ? ` · ${plural(hints, 'suggestion')}` : '') + (fromAgent ? ` · ${fromAgent} from the agent` : '')
      + (withFix ? ` · ${withFix} with a fix` : '');
    head.append(heading, dock.controls(close));
    dock.wireHeader(head);
    card.appendChild(head);
    const list = document.createElement('div');
    list.className = 'dc-list';
    card.appendChild(list);
    rows = found;
    if (!issues.length) {
      const ok = document.createElement('div');
      ok.className = 'narr-row narr-fact dc-clean';
      ok.textContent = `no issues: ${plural(slides, 'slide')} checked${served ? ', file included' : ''}`;
      list.appendChild(ok);
    }
    found.forEach((f, i) => {
      if (f.level === 'agent' && (i === 0 || found[i - 1].level !== 'agent')) {
        const sub = document.createElement('div');
        sub.className = 'narr-group dc-agent-head';
        sub.textContent = `agent review · ${fromAgent}${askAgent() ? ` · ${FIX_CHORD} fixes one · e explains it` : ''}`;
        list.appendChild(sub);
      }
      const row = document.createElement('div');
      row.className = `narr-row dc-row dc-${f.level}${f.slide ? '' : ' dc-deck'}`;
      row.dataset.rule = f.rule;
      const mark = document.createElement('span');
      mark.className = 'dc-mark';
      mark.textContent = f.level === 'error' ? '✗' : f.level === 'hint' ? '+' : f.level === 'agent' ? '✦' : '!';
      const where = document.createElement('span');
      where.className = 'dc-where';
      where.textContent = f.slide ? `${f.slide}` : '—';
      where.title = f.slide ? f.title : 'the whole deck';
      const text = document.createElement('span');
      text.className = 'dc-text';
      const name = document.createElement('span');
      name.className = 'dc-title';
      name.textContent = f.title;
      const msg = document.createElement('span');
      msg.className = 'dc-msg';
      msg.textContent = f.message;
      text.append(name, msg);
      if (f.label) {
        const tag = document.createElement('span');
        tag.className = 'dc-rule';
        tag.textContent = f.label;
        text.append(tag);
      }
      // what pressing f does to this row, written on it — or that nothing would
      const q = fixes[i];
      const act = document.createElement('span');
      act.className = 'dc-act';
      const canExplain = !!explainOf(f);
      if (q) {
        let b;
        if (q.agent) b = aiPill(q.label, `the agent makes the fix: one edit, one undo entry, one commit, watched in the agent panel · ${FIX_CHORD}`, () => runFix(i), 'dc-fix dc-fix-agent');
        else {
          b = document.createElement('button');
          b.type = 'button';
          b.className = 'dc-fix';
          b.textContent = q.label;
          b.title = `applied by decklight, logged in the agent panel · ${FIX_CHORD}`;
          b.disabled = busy;
          b.addEventListener('click', (e) => { e.stopPropagation(); runFix(i); });
        }
        act.append(b);
        if (q.batch) {
          const all = document.createElement('button');
          all.type = 'button';
          all.className = 'dc-fix dc-fix-all';
          all.textContent = `every ${f.rule} (${FIX_ALL_CHORD})`;
          all.title = `the same fix on every slide with one, as one undo step`;
          all.disabled = busy;
          all.addEventListener('click', (e) => { e.stopPropagation(); runFix(i, true); });
          act.append(all);
        }
        if (q.agent && canExplain) act.append(explainPill(i));
      } else {
        act.className += ' dc-nofix';
        act.append('no quick fix');
        if (canExplain) act.append(explainPill(i));
      }
      text.append(act);
      row.append(mark, where, text);
      row.addEventListener('mouseenter', () => select(i));
      row.addEventListener('click', () => run(i));
      list.appendChild(row);
    });
    const foot = dock.foot(served
      ? `⏎ goes to the slide · ${FIX_CHORD} applies the row's fix${fixes.some((x) => x?.batch) ? ` · ${FIX_ALL_CHORD} every slide` : ''}${explainAgent() ? ' · e explains it' : ''} · the file's findings included`
      : served === false
        ? '⏎ goes to the slide · the file\'s own findings (missing files, scripts) need write mode: decklight check <deck> reads them too'
        : '⏎ goes to the slide · reading the file…', 'narr-foot dc-foot');
    card.appendChild(foot);
    list.scrollTop = scrolled;
    if (found.length) select(Math.min(sel, found.length - 1));
    selectWanted();
  }

  function select(i) {
    const list = el.querySelectorAll('.dc-row');
    if (list.length) sel = selectInList(list, i, 'narr-sel');
    outline(rows[sel]);
  }
  /** Outline the element a row is about, when it is on the slide showing; else nothing. */
  function outline(f) {
    const inst = instance();
    const here = f && f.slide === inst?.state?.slide;
    const node = here && f.node?.isConnected ? f.node
      : here && f.at ? fileElementAt(inst._sections?.[f.slide - 1], f.at.path, f.at.tag) : null;
    if (node) spot.show(node, { dim: false }); else spot.hide();
  }
  /** ⏎ or a click: to the slide, the panel staying put. */
  function run(i) {
    const f = rows[i];
    if (!f) return;
    select(i);
    if (f.slide) { goto(f.slide); outline(f); }
  }
  /** `f` on a row: its fix, on its slide; `all` for a batchable rule across the deck. */
  async function runFix(i, all = false) {
    const f = rows[i];
    const q = f ? fixOf(f) : null;
    if (!q) { toast(f ? `no quick fix for ${f.rule}${askAgent() ? '' : ' — the agent could, with an agent CLI on this machine'}` : 'nothing selected', TOAST.short); return false; }
    if (busy) { toast('a fix is still landing', TOAST.brief); return true; }
    if (all && !q.batch) { toast(`${f.rule} is fixed one slide at a time`, TOAST.short); return true; }
    if (f.slide) goto(f.slide);
    busy = true;
    paint();
    try { await q.run(all); } finally { busy = false; }
    // the write reloads the page a moment from now; until then, the list as it is
    if (el) refresh();
    return true;
  }
  /** `e` on a row: the agent explains it, read-only; the answer lands in the agent panel. */
  async function runExplain(i) {
    const f = rows[i];
    const go = f ? explainOf(f) : null;
    if (!go) { toast(f ? 'no agent CLI on this machine to explain it' : 'nothing selected', TOAST.short); return false; }
    if (busy) { toast('a fix is still landing', TOAST.brief); return true; }
    if (f.slide) goto(f.slide);
    busy = true;
    paint();
    try { await go(); } finally { busy = false; if (el) paint(); }
    return true;
  }
  function close() {
    if (!el) return;
    spot.hide();
    el.remove();
    el = null;
    printing += 1;   // a read still loading is dropped with its frame
    printFrame?.remove();
    printFrame = null;
    if (onResize) { window.removeEventListener('resize', onResize); onResize = null; }
    dock.release();
  }

  // A fix writes the file, so it is a deliberate chord (PRESENTING_EDITING):
  // ⌘⏎ / Ctrl+Enter the selected row, with ⇧ every slide with the same
  // finding (the engine hands ⌘⏎ to the open panel's `save`). Bare f used to
  // do it, in a panel the deck's keys pass through, so F could fix a row and
  // go fullscreen in one press. f and F now say where the fix went.
  function keydown(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return false;
    switch (e.key) {
      case 'ArrowDown': select(sel + 1); return true;
      case 'ArrowUp': select(sel - 1); return true;
      case 'Enter': run(sel); return true;
      case 'Escape': close(); return true;
      case 'f': case 'F': toast(`${FIX_CHORD} applies the row's fix${e.shiftKey ? `, ${FIX_ALL_CHORD} every slide` : ''}`, TOAST.short); return true;
      case 'e': runExplain(sel); return true;
      default: return false;   // the deck's: a panel beside the slide
    }
  }
  const save = (e) => { if (!rows[sel]) return false; runFix(sel, !!e?.shiftKey); return true; };

  overlays.register({ isOpen: () => !!el, close, keydown, save, modal: false, panel: true });

  return { open, toggle, close, check, refresh, readPrint, isOpen: () => !!el };
}
