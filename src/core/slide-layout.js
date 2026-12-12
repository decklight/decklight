// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The passes that lay out one slide's own content, in the order sync() runs
// them: the pinned title and its subtitle, the split layouts (and the split
// trap), and the overflow guardrail that judges what they left. Plain
// functions of a section and the deck config: no deck state.

import { placeAllCallouts } from '../code/code.js';
import { fitCode } from '../code/fit.js';
import { fitConversations } from './conversation.js';
import { fitVisuals } from './fit-visual.js';
import { clipReport } from './overflow.js';

// Pinned-title default Y (design px from the stage top). Measured from the
// course's "The Single-Agent Limit" slide — the reference position chosen
// for the feature (SPEC PRESENTING).
const PIN_DEFAULT_Y = 99;
const PIN_GAP = 18; // breathing room between a pinned title and the content
const PIN_SUB_GAP = 6; // breathing room between a pinned title and its subtitle
const PINNABLE_CONTENT = 'ul, ol, svg, pre, table, .terminal, img, .columns';

/**
 * Pinned titles (SPEC PRESENTING): keep slide titles at one vertical position instead
 * of drifting with content height. The leading h1/h2 of each pinnable section
 * is absolutely positioned at --pin-y; --pin-space (pin Y + measured title
 * height + gap) becomes the section's padding-top so the remaining content
 * centers below the title and can never slide under it.
 *
 * Pinnable heuristic: a leading h1/h2 AND real content (list/svg/pre/table/
 * terminal/img/columns) outside the notes — title cards and quote/statement
 * slides stay centered. Per-slide overrides: data-pin (force), data-pin="none"
 * (opt out), data-pin="<number>" (custom Y). data-layout (PRESENTING layout cycling)
 * wins over data-pin: "pinned" forces the pin (a numeric data-pin still sets
 * the Y), "centered" and "top" lay out in flow; the split layouts keep the
 * deck's auto pin resolution for their header.
 */
/**
 * Out of the flow, so it sits nowhere above the title and cannot be the reason
 * the title is not at the top.
 *
 * Position ONLY, deliberately. Testing `display === 'none'` here looks like the
 * same idea and is a trap: every inactive slide is display:none, and Blink
 * reports that for its descendants too — so the heading itself read as
 * out-of-flow and got skipped, disabling pinning on every slide but the one on
 * screen. `position` resolves to its computed value in an unrendered subtree,
 * which is what makes it safe to ask here.
 *
 * `visibility:hidden` deliberately does not count either: it still takes up its
 * space, and a title below that space really is not leading.
 */
function outOfFlow(el) {
  const pos = getComputedStyle(el).position;
  return pos === 'absolute' || pos === 'fixed';
}


function leadingHeading(section) {
  for (const el of section.children) {
    if (el.matches('aside, script, style, .decklight-hero-logo, .slide-bg, .decklight-steps, nav.steps')) continue;
    // Heading first, BEFORE any position test: pinning is what makes a title
    // absolute, so asking "is this out of flow?" about the heading unpins it on
    // the next sync() and the whole thing oscillates.
    if (el.matches('h1, h2')) return el;
    // A decorative corner badge or watermark used to end the scan here,
    // silently dropping the slide out of pinned layout — so a deck's titles
    // jumped between the slides that had one and the slides that did not.
    // `.slide-bg` above is skipped for precisely this reason; this generalizes
    // it. What makes a heading "leading" is that it leads the FLOW, not that it
    // happens to be child zero.
    if (outOfFlow(el)) continue;
    return null; // real in-flow content before the title: not a leading heading
  }
  return null;
}

/**
 * Subtitle (SPEC DECK_ANATOMY/PRESENTING): the <p> immediately following a section's leading
 * heading is the slide's subtitle — one canonical look whether the slide is
 * pinned or centered. Opt out per slide with
 * data-subtitle="none"; an author-placed class="subtitle" is respected as-is.
 */
// The paragraphs marked here, told from an author's own class="subtitle": a
// slide changed in place (an element added above one, or moved, PRESENTING_EDITING)
// can leave a marked one no longer under the heading, and it goes back to
// being a paragraph, as a reload would have made it.
const autoSubtitles = new WeakSet();
function detectSubtitle(section, heading) {
  for (const p of section.querySelectorAll(':scope > p.subtitle')) {
    // an auto subtitle no longer after the title, or on a slide that says none, is a plain paragraph again
    if (autoSubtitles.has(p) && (p !== heading?.nextElementSibling || section.getAttribute('data-subtitle') === 'none')) { p.classList.remove('subtitle'); autoSubtitles.delete(p); }
  }
  if (!heading || section.getAttribute('data-subtitle') === 'none') return null;
  const next = heading.nextElementSibling;
  if (next && next.matches('p') && !next.hasAttribute('data-build')) {
    if (!next.classList.contains('subtitle')) { next.classList.add('subtitle'); autoSubtitles.add(next); }
    return next;
  }
  return section.querySelector(':scope > p.subtitle');
}

function deckPinY(config) {
  return config.pinTitles === true ? PIN_DEFAULT_Y
    : (typeof config.pinTitles === 'number' && isFinite(config.pinTitles)) ? config.pinTitles
    : null;
}

// The pin Y a section resolves to under AUTO layout (no data-layout override):
// data-pin first, then the deck config + pinnable heuristic. null = no pin.
export function autoPinY(sec, config) {
  const deckY = deckPinY(config);
  const attr = sec.getAttribute('data-pin');
  if (attr === 'none') return null;
  if (attr !== null && attr !== '') {
    const n = parseFloat(attr);
    return isFinite(n) ? n : (deckY ?? PIN_DEFAULT_Y);
  }
  if (attr === '') return deckY ?? PIN_DEFAULT_Y; // bare data-pin forces even when config is off
  if (deckY === null) return null;
  const hasContent = [...sec.querySelectorAll(PINNABLE_CONTENT)]
    .some((el) => !el.closest('aside') && !el.closest('.decklight-hero-logo') && !el.closest('nav.steps'));
  return hasContent ? deckY : null;
}

/** The pin Y a section resolves to under its data-layout, or null for none. */
export function pinYFor(sec, config) {
  const layout = sec.getAttribute('data-layout');
  // a slide template owns the slide's geometry (SPEC DESIGN_SYSTEMS):
  // no pin, not even the auto one an unknown value used to fall into
  if (sec.hasAttribute('data-template')) return null;
  if (layout === 'pinned') {
    const n = parseFloat(sec.getAttribute('data-pin'));
    return isFinite(n) ? n : (deckPinY(config) ?? PIN_DEFAULT_Y);
  }
  if (layout === 'centered' || layout === 'top') return null;
  return autoPinY(sec, config); // auto and the split layouts keep the deck's pin
}

export function setupPinnedTitles(sections, config) {
  // Three passes, not one loop. Measuring forces layout, and a read that
  // follows a write on ANOTHER section flushes style for the whole page — so
  // one loop that wrote, read, wrote, read cost up to two synchronous reflows
  // per slide, on every sync(), every font change and every L press. Writes
  // first, then every read, then the writes that depend on them: the browser
  // lays out once. Sections are absolutely positioned over the stage, so
  // measuring them all at once under .pin-measure changes nothing about any
  // one of them.
  const toMeasure = [];
  for (const sec of sections) {
    const heading = leadingHeading(sec);
    const y = pinYFor(sec, config);
    const subtitle = detectSubtitle(sec, heading);
    sec.querySelector(':scope > .pin-title')?.classList.remove('pin-title');
    sec.querySelector(':scope > .pin-subtitle')?.classList.remove('pin-subtitle');
    if (y === null || !heading) {
      sec.removeAttribute('data-pinned');
      sec.style.removeProperty('--pin-y');
      sec.style.removeProperty('--pin-sub-y');
      sec.style.removeProperty('--pin-space');
      continue;
    }
    heading.classList.add('pin-title');
    // The subtitle joins the pinned header block, directly under the title.
    subtitle?.classList.add('pin-subtitle');
    sec.setAttribute('data-pinned', '');
    sec.style.setProperty('--pin-y', y + 'px');
    // Inactive sections are display:none — measure under a momentary
    // display:flex + visibility:hidden (no paint happens within this task).
    sec.classList.add('pin-measure');
    toMeasure.push({ sec, heading, subtitle, y });
  }
  for (const m of toMeasure) {
    m.titleH = m.heading.offsetHeight || 0;
    m.subH = m.subtitle ? (m.subtitle.offsetHeight || 0) : 0;
  }
  for (const { sec, subtitle, y, titleH, subH } of toMeasure) {
    let headerBottom = y + titleH;
    if (subtitle) {
      sec.style.setProperty('--pin-sub-y', Math.round(headerBottom + PIN_SUB_GAP) + 'px');
      headerBottom += PIN_SUB_GAP + subH;
    }
    sec.classList.remove('pin-measure');
    sec.style.setProperty('--pin-space', Math.round(headerBottom + PIN_GAP) + 'px');
  }
}

/**
 * Split layouts (SPEC PRESENTING): a slide's content blocks — everything after the
 * title + subtitle header — lay out in two sides, first block left and the
 * second right ("split-flip" mirrors). A slide whose ONLY content block is a
 * list can't take sides; the engine marks it .split-columns instead and the
 * list itself splits across two CSS columns.
 *
 * A THIRD block is a footer, not a third column. The shape that asks for this
 * is the comparison slide — two columns and a note that applies to both — and
 * "first block left, everything else right" put that note inside the right
 * column, hanging under one side of a comparison it was about equally. Blocks
 * past the second span the full width and centre, below the columns.
 *
 * Three columns are deliberately NOT a shape here: grouping three items onto
 * one slide multiplies content-per-slide, which is the density problem the
 * authoring contract exists to discourage. Two and a footer, or another slide.
 */
export function splitContent(sec) {
  return [...sec.children].filter((el) =>
    !el.matches('h1, h2, .subtitle, aside, script, style, .decklight-hero-logo, .slide-bg, .decklight-steps, nav.steps'));
}

export function setupSplit(sections, slideNumber = (i) => i + 1, { quiet = false } = {}) {
  sections.forEach((sec, i) => {
    sec.querySelectorAll(':scope > .split-columns, :scope > .split-footer')
      .forEach((el) => el.classList.remove('split-columns', 'split-footer'));
    const layoutName = sec.getAttribute('data-layout') || '';
    if (!/^split/.test(layoutName) || sec.hasAttribute('data-template')) {
      sec.removeAttribute('data-split-conflict');
      return;
    }
    const content = splitContent(sec);
    checkSplitConflict(sec, content, slideNumber(i), quiet);
    if (content.length === 1 && content[0].matches('ul, ol')) {
      content[0].classList.add('split-columns');
      return;
    }
    for (const el of content.slice(2)) el.classList.add('split-footer');
  });
}

/**
 * The split trap (SPEC COMPARISON_SLIDES): a section carrying data-layout="split"
 * while a content block brings its OWN row flexbox has two layout systems
 * arguing — the split row's alignment defeats the pinned title's reserved
 * space, the columns shrink, the footer is pushed off the bottom. The overflow
 * guardrail catches the symptom; this names the cause. Mark (data-split-conflict,
 * assertable headlessly like data-overflow) and warn once, on the way in —
 * a computed display, so an inline style and a stylesheet class both count.
 * Column-direction flex is fine: it stacks, it does not take sides.
 */
function checkSplitConflict(sec, content, slideNo, quiet = false) {
  const conflict = content.some((el) => {
    const cs = getComputedStyle(el);
    return /flex$/.test(cs.display) && cs.flexDirection.startsWith('row');
  });
  const was = sec.hasAttribute('data-split-conflict');
  sec.toggleAttribute('data-split-conflict', conflict);
  if (conflict && !was && !quiet) {
    console.warn(`Decklight: slide ${slideNo} combines data-layout="split" with its own column flexbox — `
      + 'two layout systems fight; drop the data-layout or the flex shell (SPEC COMPARISON_SLIDES)');
  }
}

/**
 * Authoring guardrail: content that exceeds the slide silently flex-shrinks
 * into an overflow:auto box and reads as clipped. Warn (console) and mark
 * (data-overflow attribute) so both humans and headless probes can catch it.
 */
export function checkOverflow(section, slideNo, { quiet = false } = {}) {
  if (!section) return;
  // data-fit code is sized first, so the guardrail judges the fitted slide:
  // every re-check is a layout change the fit must follow (SPEC CODE_AND_MATH).
  // A line walk's callouts take their side first (a gutter is room the fit
  // leaves the code), then sit against the lines as the fit left them (#1182).
  placeAllCallouts(section);
  fitCode(section);
  placeAllCallouts(section);
  // a conversation (DECK_ANATOMY): held to the room left, scrolling to its newest turn; whole and shrunk in print
  fitConversations(section);
  // a wrapped diagram or picture, or one alone in a split column, shrinks into the room left when the slide is cut (#1183)
  fitVisuals(section);
  // Terminals scroll internally by design (SPEC TERMINAL_PLAYER scrollback viewport);
  // any other intentional scroller can opt out with data-scroll-ok (overflow.js clipReport).
  // Any box that hides its overflow counts, a template's slot included (#1183).
  // The mark names what is cut ("a diagram") and by how much, so `decklight
  // check` and `pdf` can say it without measuring anything themselves.
  const clip = clipReport(section);
  const was = section.hasAttribute('data-overflow');
  if (clip) {
    if (section.getAttribute('data-overflow') !== clip.what) section.setAttribute('data-overflow', clip.what);
    if (section.getAttribute('data-overflow-by') !== String(clip.by)) section.setAttribute('data-overflow-by', String(clip.by));
  } else {
    section.removeAttribute('data-overflow');
    section.removeAttribute('data-overflow-by');
  }
  // Only on the way IN. The check re-runs whenever the slide's content changes
  // size (watchOverflow), so warning on every pass would turn one clipped slide
  // into a console full of the same line.
  if (clip && !was && !quiet) {
    console.warn(`Decklight: slide ${slideNo} content overflows and is clipped: ${clip.what} runs ${clip.by}px past the bottom of `
      + `${clip.inSlide ? 'the slide' : 'the box that holds it'} — reduce content or font size`);
  }
}
