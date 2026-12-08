// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * The inspector (`I`, PRESENTING): everything about the slide on screen, or
 * about the element selected on it.
 *
 * The facts were all computed somewhere already: the build records, the
 * overflow guardrail's marks, the speaker view's timings, the narration's
 * status, the review's comments, the sources aside, `decklight check`. They
 * were scattered across a debug line, a second window and a terminal, so the
 * question "what is going on with THIS slide" had no one place to be asked.
 *
 * Its Info tab reports and never edits. Each row is a fact, with a green ✓
 * when it is fine and a yellow ! when it wants a look, the way the terminal
 * banner marks its rows: short, no commentary. With an element selected in
 * write mode, the Colors and Type tabs are where it is restyled
 * (colorpicker.js), each pick saved in place as it is made, and a chart's
 * Data tab is where its numbers are typed (chartgrid.js).
 *
 * The tabs are a list, and a feature adds its own to it (`addTab`): a label,
 * when it can be chosen, and the pane it shows. A tab may show with nothing
 * selected, for what is the slide's; with one such tab the bar shows there
 * too, beside Info.
 *
 * The picker (the arrow-in-a-box button, DevTools' "select an element")
 * lights whatever is under the pointer, a diagram's shapes one by one
 * (pick.js), and a click makes it the element inspected.
 *
 * Docked, it is a reference open beside the slide. It follows the slide and
 * the selection, and arrow keys keep driving the deck.
 */

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { isImeKey } from './overlay.js';
import { pathFrom } from './colorpicker.js';
import { createDock } from './dock.js';
import { readJson } from './prefs.js';
import { notesSegments } from './speaker.js';
import { slideDensity } from './density.js';
import { clipReport } from './overflow.js';
import { slideTitle } from './finder.js';
import { conceptNameOf } from './concepts.js';
import { sourcesOf } from './sources.js';
import { authoredTop, authoredIndex, pageDesignSystems } from './design-system.js';
import { colorTargets, createColorEditor, brandRoles } from './colorpicker.js';
import { pickNode, createSpotlight } from './pick.js';
import { createChartGrid } from './chartgrid.js';
import {
  parseColor, contrastRatio, aaFloor, hex, tokenFor, stageBox, shareOf,
  fontLine, clock, effectiveBackground,
} from './inspect-facts.js';
import { deckFetch } from './session.js';

/**
 * The theme's own colour tokens (themes/*.css), tried first when naming a
 * colour: a heading is `--heading-color`, not whichever terminal colour
 * happens to share its hex. Any other token comes after, and the terminal
 * and syntax palettes last of all.
 */
const KNOWN_TOKENS = ['--fg', '--heading-color', '--accent', '--muted', '--link', '--bg', '--bg-accent',
  '--accent-contrast', '--d-text', '--d-accent', '--d-stroke', '--d-muted', '--code-fg', '--code-bg', '--block-bg'];
const LAST = /^--(ansi|hl|tm|term)-/;

export function createInspector({
  root, overlays, toast, copyText,
  instance, stage, editmode, editbar, review, narration, sources,
  concepts = () => null,
  brand = () => null,
  pictures = () => null,
  // a chart drawn again after its Data tab changed it, and its slide rescanned (the engine's)
  redrawChart = null,
}) {
  const dock = createDock({
    root,
    reflow: () => instance()._reflow?.(),
    getEl: () => el,
    closeLabel: 'close (I)',
    defaultMode: 'right',
    name: 'Inspector',
    open: () => { if (!el) open(); },
    close: () => { if (el) close(); },
  });
  let el = null;
  let onResize = null;
  let resizeTimer = null;
  let watch = null;
  // the selection, as editbar announced it; `focus` is the node being shown,
  // which a breadcrumb can move from the selected block to a node inside it
  let target = null;
  let focus = null;
  let subscribed = false;
  let lockHeard = false;
  // the tab chosen, by id; the editor Colors and Type share, for the node it was made for
  let tab = 'info';
  let editor = null;
  // the pane on screen, for a tab with a `key`, kept across repaints while
  // the tab and its key stay: `{ id, key, el, destroy }` (the Data tab's grid
  // also carries its chart and the element it was made for)
  let pane = null;
  let picking = false;
  const spot = createSpotlight(root);
  // what the server and the review said about a slide, kept until the slide
  // changes: the selection re-renders on every click and must not re-ask
  let fileFacts = { slide: 0, data: null };
  let comments = { slide: 0, data: undefined };
  let lastText = '';

  const inst = () => instance();
  const slideNo = () => inst().state.slide;
  const sectionAt = (n) => inst()._sections[n - 1];
  const isOpen = () => !!el;

  function close() {
    unhover();
    stopPicking();
    editor = null;
    dropPane();
    el?.remove();
    el = null;
    if (onResize) { window.removeEventListener('resize', onResize); onResize = null; }
    watch?.disconnect();
    watch = null;
    dock.release();
  }

  const focusOf = (t) => (t ? (t.node && t.top.contains(t.node) ? t.node : t.top) : null);

  /** `I` toggles it; the menu's Inspect, Colors… and Type… open it on a tab (`{ tab }`). */
  // the colour side a door asked for (Wire ▸ Width… opens Colors on Stroke), taken once
  let wantSide = null;
  function open({ tab: want = null, side = null } = {}) {
    wantSide = side;
    if (el && !want) { close(); return; }
    if (!subscribed && editbar()?.onSelect) {
      subscribed = true;
      editbar().onSelect((t) => {
        target = t;
        focus = focusOf(t);
        if (el) render();
      });
    }
    if (!lockHeard && editmode()?.onLockChange) {
      lockHeard = true;
      // the grid is writable or read-only by the lock: made again when it turns
      editmode().onLockChange(() => { if (!pane) return; dropPane(); if (el) render(); });
    }
    if (want) tab = want;
    if (el) { target = editbar()?.selected?.() ?? target; focus = focusOf(target); render(); return; }
    overlays.opening();
    target = editbar()?.selected?.() ?? null;
    focus = focusOf(target);
    el = document.createElement('div');
    el.className = 'decklight-narr decklight-dockable decklight-inspector';
    el.classList.add('dl-editor-region');
    el.setAttribute('role', 'complementary');
    el.setAttribute('aria-label', 'Inspector');
    el.tabIndex = -1;
    el.innerHTML = '<div class="narr-card"></div>';
    // a click in the panel is the panel's: a pick re-renders the button it
    // landed on away, and a click arriving at the slide from a detached node
    // reads as a click on nothing, which lets go of the selection (editbar.js)
    el.addEventListener('click', (e) => e.stopPropagation());
    root.appendChild(el);
    dock.reserveGutter();
    onResize = () => {
      dock.reserveGutter();
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (el) render(); }, 120);
    };
    window.addEventListener('resize', onResize);
    // the overflow guardrail measures AFTER a slide arrives (overflow.js), so
    // its verdict lands after the first paint here: hear it, and say it
    watch = new MutationObserver(() => { if (el) render(); });
    watch.observe(stage(), { subtree: true, attributes: true, attributeFilter: ['data-overflow', 'data-split-conflict'] });
    render();
  }

  // ----- the rows ------------------------------------------------------------

  /**
   * A row: `key`, `value`, an optional mark ('ok' ✓, 'warn' !), and an
   * optional `look`: the colour the value names, shown beside it
   * (`{ fill }`, `{ ring }`), or the text on its background (`{ ink, on }`).
   * An optional `act` makes the value a button: `{ title, run() }`.
   */
  const row = (key, value, mark = null, extra = null, look = null, act = null) => ({ key, value, mark, extra, look, act });

  function slideRows() {
    const n = slideNo();
    const sec = sectionAt(n);
    const rows = [];
    if (!sec) return rows;
    // the title first: it is how the slide is named everywhere else (the
    // finder, the overview, a comment), and what a copy of these facts needs
    // to say which slide they are about. Taken from the heading when there is
    // one, ! when there is none, since every list of slides then shows this
    // one by its opening words or its number.
    const heading = sec.querySelector('h1, h2, h3');
    rows.push(heading
      ? row('title', slideTitle(sec, n - 1, ''), null, heading.tagName.toLowerCase())
      : row('title', slideTitle(sec, n - 1, ''), 'warn', 'no heading'));
    const ds = sec.getAttribute('data-template');
    rows.push(row('layout', [sec.getAttribute('data-layout') || 'auto', ds].filter(Boolean).join(' · ')));

    // the slide's builds are the Builds tab's (builds-panel.js): one row a click, with its beat
    const steps = inst()._records[n - 1]?.groups.length ?? 0;   // the notes row below says when their clicks do not match

    // crowded past SLIDE_DENSITY: said here only when it is, the way a slide
    // with no heading is (the same count Check deck… and decklight check use)
    const dense = slideDensity(sec);
    if (dense.length) rows.push(row('density', 'crowded', 'warn', dense.join(' · ')));

    const notes = sec.querySelector(':scope > aside.notes');
    if (notes) {
      const words = (notes.textContent.match(/\S+/g) ?? []).length;
      const clicks = notesSegments(notes.innerHTML).length - 1;
      const off = clicks > 0 && clicks !== steps;
      rows.push(row('notes', `${words} word${words === 1 ? '' : 's'}${clicks ? ` · ${clicks} ⟨CLICK⟩` : ''}`,
        off ? 'warn' : null, off ? `${clicks} ⟨CLICK⟩ for ${steps} step${steps === 1 ? '' : 's'}` : null));
    } else rows.push(row('notes', 'none'));

    const planned = Number(sec.dataset.timing);
    const rehearsed = Number(readJson('decklight-timings:' + location.pathname)?.[n - 1]);
    const time = [
      planned > 0 && `planned ${clock(planned)}`,
      rehearsed > 0 && `rehearsed ${clock(rehearsed)}`,
    ].filter(Boolean);
    rows.push(row('time', time.length ? time.join(' · ') : 'not planned',
      planned > 0 && rehearsed > planned + 5 ? 'warn' : null));

    const clip = clippedBy(sec);
    if (sec.hasAttribute('data-split-conflict')) rows.push(row('fit', 'split layout fights a flex block', 'warn'));
    else if (sec.hasAttribute('data-overflow')) rows.push(row('fit', clip ? `clips by ${clip}px` : 'clips', 'warn'));
    else rows.push(row('fit', 'fits', 'ok'));

    const st = narration()?.status?.();
    if (st) {
      const voice = !st.hasTracks && !st.live ? 'no track'
        : st.track ? `${st.live ? 'live voice' : 'recorded'}${st.narrating ? (st.paused ? ' · paused' : ' · playing') : ''}`
        : 'off';
      rows.push(row('voice', voice));
    }

    if (comments.slide === n && comments.data) {
      const { open, resolved } = comments.data;
      rows.push(row('comments', open || resolved ? `${open} open · ${resolved} resolved` : 'none'));
    }

    const file = fileFacts.slide === n ? fileFacts.data : null;
    if (file) {
      rows.push(row('file', `${file.file} · lines ${span(file.lines)}`));
      for (const f of file.findings) rows.push(row('check', f.message, f.level === 'error' || f.level === 'warn' ? 'warn' : null));
    }
    return rows;
  }

  /** How far the slide's worst clipped box overflows, in deck px (the guardrail's own test). */
  function clippedBy(sec) { return clipReport(sec)?.by ?? 0; }

  const span = ([a, b]) => (a === b ? `${a}` : `${a}–${b}`);

  function elementRows() {
    const node = focus;
    const sec = node.closest('section');
    const rows = [];
    rows.push(row('element', describe(node), null,
      node === target.top ? `block ${target.index + 1}` : `inside block ${target.index + 1}`));

    const st = stage();
    const box = stageBox(node.getBoundingClientRect(), st.getBoundingClientRect(), inst()._scale);
    const sw = parseFloat(st.style.width) || inst().config.width;
    const sh = parseFloat(st.style.height) || inst().config.height;
    rows.push(row('box', `x ${box.x} y ${box.y} · ${box.w}×${box.h}`, null, `${shareOf(box, sw, sh)}% of the slide`));

    const cs = getComputedStyle(node);
    // a drawn shape's own paint: its fill and its stroke, by token where one holds it
    if (node instanceof SVGElement && !/^(svg|g|text|tspan)$/i.test(node.tagName)) {
      const paint = (v) => { const c = parseColor(v); return c && c[3] > 0 ? colourName(v, c) : 'none'; };
      const shown = (v) => { const c = parseColor(v); return c && c[3] > 0 ? v : null; };
      rows.push(row('fill', paint(cs.fill), null, null, shown(cs.fill) && { fill: cs.fill }));
      // the concept that colours it (SVG_DIAGRAMS), or how to give it one
      if (node.closest('svg') && /^(rect|circle|ellipse|polygon|path)$/i.test(node.tagName)) {
        const name = conceptNameOf(node);
        // the value goes where the concept is set: the deck's Concept colors list, or the Colors tab's Concept row
        const edit = concepts()?.edit;
        const act = name
          ? (edit && editmode()?.available?.() ? { title: `open Concept colors at “${name}”: its colour on every slide, and the shapes in it`, run: () => edit(name) } : null)
          : (styleTargets() ? { title: 'open the Colors tab, where its Concept row gives it one', run: () => { tab = 'colors'; render(); } } : null);
        rows.push(row('concept', name ?? 'none', null, name ? 'its colour is the concept’s, on every slide' : 'Colors tab → Concept gives it one',
          name && shown(cs.fill) ? { fill: cs.fill } : null, act));
      }
      const w = parseFloat(cs.strokeWidth);
      rows.push(row('stroke', paint(cs.stroke), null, paint(cs.stroke) !== 'none' && w ? `${+w.toFixed(2)} wide` : null,
        shown(cs.stroke) && { ring: cs.stroke }));
    }
    const text = (node.textContent ?? '').trim();
    if (text) {
      const svg = node instanceof SVGElement;
      const colour = svg && node.tagName !== 'svg' ? cs.fill : cs.color;
      const c = parseColor(colour);
      rows.push(row('type', fontLine(cs), null, c ? colourName(colour, c) : null, c && c[3] > 0 ? { fill: colour } : null));
      if (c) {
        // nothing opaque behind it: the theme's own --bg is the canvas
        const canvas = parseColor(getComputedStyle(root).getPropertyValue('--bg'));
        const seen = {};
        const bg = effectiveBackground(node, {
          styleOf: (n) => getComputedStyle(n), stop: root, seen,
          fallback: canvas && canvas[3] >= 1 ? canvas : [255, 255, 255, 1],
        });
        const ratio = contrastRatio(c, bg);
        const floor = aaFloor(parseFloat(cs.fontSize) || 0, cs.fontWeight);
        // cut, never rounded: 4.48 shown as "4.5:1 !" next to "AA wants 4.5" reads as a bug
        rows.push(row('contrast', `${(Math.floor(ratio * 10) / 10).toFixed(1)}:1`, ratio >= floor ? 'ok' : 'warn',
          `on ${seen.image ? '≈ ' : ''}${hex(bg)}${seen.image ? ' (gradient)' : ''} · AA wants ${floor}:1`,
          { ink: colour, on: hex(bg), weight: cs.fontWeight, family: cs.fontFamily }));
      }
    }

    rows.push(row('build', buildOf(node)));

    if (node.tagName === 'IMG') {
      const raw = node.getAttribute('src') ?? '';
      const src = raw.startsWith('data:') ? 'inline' : raw.split(/[?#]/)[0].split('/').pop() || 'inline';
      // in write mode the picture is changed here (PRESENTING_EDITING): its
      // alt text in place, and Replace… for another file at the same size
      const pics = pictures()?.editable?.() ? pictures() : null;
      const image = row('image', `${src} · ${node.naturalWidth}×${node.naturalHeight}`);
      if (pics) image.button = { label: 'Replace…', title: 'another picture in its place: its size and alt text stay', run: () => pics.replace(node) };
      rows.push(image);
      const alt = (node.getAttribute('alt') ?? '').trim();
      const altRow = row('alt', alt || 'missing', alt ? 'ok' : 'warn');
      if (pics) altRow.field = { value: alt, placeholder: 'what the picture shows', label: 'alt text', save: (v) => pics.setAlt(node, v) };
      rows.push(altRow);
    }
    const svgRoot = node.tagName === 'svg' ? node : null;
    if (svgRoot?.getAttribute('viewBox')) rows.push(row('viewBox', svgRoot.getAttribute('viewBox')));

    const r = node.getBoundingClientRect(), s = sec.getBoundingClientRect();
    const off = r.left < s.left - 1 || r.top < s.top - 1 || r.right > s.right + 1 || r.bottom > s.bottom + 1;
    const clips = node.scrollHeight > node.clientHeight + 2 && cs.overflowY !== 'visible';
    rows.push(clips ? row('fit', `clips by ${Math.round(node.scrollHeight - node.clientHeight)}px`, 'warn')
      : off ? row('fit', 'runs off the slide', 'warn') : row('fit', 'fits', 'ok'));

    const file = fileFacts.slide === slideNo() ? fileFacts.data : null;
    const block = file?.blocks?.[target.index];
    if (block) rows.push(row('file', `${file.file} · lines ${span(block.lines)}`));
    return rows;
  }

  /** `ul · 5 items`, `svg · 14 nodes`, `figure.diagram`. */
  function describe(node) {
    const tag = node.tagName.toLowerCase();
    const cls = typeof node.className === 'string' ? node.className : node.getAttribute('class') ?? '';
    const first = cls.split(/\s+/).find((c) => c && !c.startsWith('dl-'));
    const name = first ? `${tag}.${first}` : tag;
    if (tag === 'ul' || tag === 'ol') return `${name} · ${node.querySelectorAll(':scope > li').length} items`;
    if (tag === 'table') return `${name} · ${node.querySelectorAll('tr').length} rows`;
    if (tag === 'svg') return `${name} · ${node.querySelectorAll('*').length} nodes`;
    return name;
  }

  /** The token the colour is, or its hex: `var(--fg)` says it follows the theme. */
  function colourName(raw, c) {
    const cs = getComputedStyle(root);
    const tokens = [];
    for (const name of KNOWN_TOKENS) tokens.push([name, cs.getPropertyValue(name)]);
    const rest = [];
    for (let i = 0; i < cs.length; i++) {
      const name = cs[i];
      if (name.startsWith('--') && !KNOWN_TOKENS.includes(name)) rest.push([name, cs.getPropertyValue(name)]);
    }
    rest.sort((a, b) => LAST.test(a[0]) - LAST.test(b[0]));
    tokens.push(...rest);
    const token = tokenFor(raw, tokens);
    const value = c[3] < 1 ? `${hex(c)} at ${Math.round(c[3] * 100)}%` : hex(c);
    return token ? `var(${token}) · ${value}` : value;
  }

  /** Which build step shows it: its own, the steps inside it, or none. */
  function buildOf(node) {
    const rec = inst()._records[slideNo() - 1];
    if (!rec?.groups.length) return 'always';
    const inside = [];
    for (let g = 0; g < rec.groups.length; g++) {
      for (const i of rec.groups[g]) {
        const el_ = rec.steps[i]?.el;
        if (!el_) continue;
        if (el_ === node || el_.contains(node)) return `appears on step ${g + 1}`;
        if (node.contains(el_)) inside.push(g + 1);
      }
    }
    if (!inside.length) return 'always';
    const lo = Math.min(...inside), hi = Math.max(...inside);
    return lo === hi ? `holds step ${lo}` : `holds steps ${lo}–${hi}`;
  }

  // ----- painting ------------------------------------------------------------

  /** From the selected block down to the node clicked in it. */
  function crumbs() {
    const chain = [];
    const deepest = target.node && target.top.contains(target.node) ? target.node : target.top;
    for (let n = deepest; n; n = n.parentElement) {
      chain.unshift(n);
      if (n === target.top) break;
    }
    return chain;
  }

  function crumbLabel(n) {
    if (!n.children.length) {
      const t = (n.textContent ?? '').trim().replace(/\s+/g, ' ');
      if (t) return `"${t.length > 18 ? t.slice(0, 17) + '…' : t}"`;
    }
    return describe(n).split(' · ')[0];
  }

  function unhover() { if (!picking) spot.hide(); }

  /** Several selected (editbar.js): all of them, the primary first; null for one or none. */
  const manyNow = () => { const all = editbar()?.selectedAll?.() ?? []; return target && all.length > 1 ? all : null; };
  function header(card) {
    const head = document.createElement('div');
    head.className = 'narr-head ins-head';
    const title = document.createElement('span');
    title.className = 'ins-title dk-title';
    const n = slideNo();
    const sec = sectionAt(n);
    // the number quiet, the slide's name bright, the name the one that gives way to an ellipsis
    title.append(
      Object.assign(document.createElement('span'), { className: 'ins-root', textContent: `slide ${n} / ${inst().state.totalSlides} · ` }),
      Object.assign(document.createElement('span'), { className: 'ins-name', textContent: manyNow() ? `${manyNow().length} selected` : sec ? slideTitle(sec, n - 1, '') : '' }),
    );
    // with something selected, the path down to it on a line of its own,
    // where a deep one wraps instead of squeezing the node inspected
    let path = null;
    if (target && !manyNow()) {
      path = document.createElement('div');
      path.className = 'ins-path';
      crumbs().forEach((node, i) => {
        if (i) path.append(Object.assign(document.createElement('span'), { className: 'ins-sep', textContent: '›' }));
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ins-crumb' + (node === focus ? ' ins-on' : '');
        b.textContent = crumbLabel(node);
        b.addEventListener('mouseenter', () => spot.show(node, { dim: false }));
        b.addEventListener('mouseleave', unhover);
        // stopped here: the render below detaches this button, and a click that
        // reached the slide from a detached node would read as a click on
        // nothing, which lets go of the selection (editbar.js). A crumb is the
        // element inspected from then on: the selection moves to it.
        b.addEventListener('click', (e) => { e.stopPropagation(); unhover(); inspectNode(node); });
        path.append(b);
      });
    }
    head.append(title);
    const pick = document.createElement('button');
    pick.type = 'button';
    pick.className = 'dk-btn ins-pick' + (picking ? ' ins-on' : '');
    pick.title = 'select an element on the slide to inspect it';
    pick.setAttribute('aria-label', 'select an element to inspect');
    pick.setAttribute('aria-pressed', String(picking));
    pick.innerHTML = PICK_ICON;
    pick.addEventListener('click', (e) => { e.stopPropagation(); if (picking) stopPicking(); else startPicking(); });
    head.append(pick);
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'dk-btn ins-copy';
    copy.innerHTML = COPY_ICON;
    copy.title = 'copy these facts';
    copy.setAttribute('aria-label', 'copy');
    copy.addEventListener('click', () => copyText(lastText));
    head.append(copy);
    head.append(dock.controls(close));
    dock.wireHeader(head);
    card.append(head);
    if (path) card.append(path);
  }

  // ----- the Colors and Type tabs ---------------------------------------------

  /** Can the element shown be restyled here: write mode, editing on, and something to colour? */
  const styleTargets = () => (target && editmode()?.available?.() && editmode()?.elementEditOn?.() ? colorTargets(target.top, focus) : null);

  function tabsBar(shown, ctx) {
    const bar = document.createElement('div');
    bar.className = 'ins-tabs';
    bar.setAttribute('role', 'tablist');
    for (const t of shown) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ins-tab';
      b.dataset.tab = t.id;
      b.textContent = t.label;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(tab === t.id));
      const why = enabledOf(t, ctx);
      if (why !== true) { b.disabled = true; b.title = why; } else if (t.title) b.title = t.title;
      b.addEventListener('click', (e) => { e.stopPropagation(); tab = t.id; render(); });
      bar.append(b);
    }
    // HTML: the selected element's source, in the editor that shares this
    // panel's slot (dock.js). A tab here rather than a seventh panel found
    // only on the right-click menu (ROADMAP section 3); the editor's own
    // header has an Inspector tab that comes back.
    const em = editmode();
    if (target && target.index != null && em?.available?.() && em?.editContent && !manyNow()) {
      const h = document.createElement('button');
      h.type = 'button';
      h.className = 'ins-tab';
      h.dataset.tab = 'html';
      h.textContent = 'HTML';
      h.setAttribute('role', 'tab');
      h.setAttribute('aria-selected', 'false');
      h.title = 'edit this element as HTML, in this panel';
      h.addEventListener('click', (e) => { e.stopPropagation(); em.editContent(target); });
      bar.append(h);
    }
    return bar;
  }

  // ----- the tabs ---------------------------------------------------------------

  /**
   * The tabs, in the order the bar shows them. Each is
   * `{ id, label, title?, enabled(ctx), pane(ctx), key?(ctx), foot?,
   * showsWithoutSelection?, showsWithSelection?, keeps?, staysWhenDisabled? }`:
   * - `enabled` says true, or why not (the disabled button's title);
   * - `pane` gives `{ el, destroy? }`. With a `key` it is made once and kept
   *   across repaints while the tab and the key stay (destroyed when either
   *   changes, the panel closes, or the lock turns); without one it is asked
   *   for on every repaint;
   * - `showsWithoutSelection` puts it in the bar with nothing selected (the
   *   slide's own settings), `showsWithSelection: false` only then;
   * - `shows(ctx)`, when given, leaves it out of the bar while false (a tab
   *   that is write mode's alone, not offered disabled to a reader);
   * - `keeps` leaves its pane untouched by a repaint while it is on screen.
   * `ctx` is `{ target, focus, slide, sec, instance, editmode, toast, root, repaint }`.
   * Info is first and is the rows below (the slide's, or the element's).
   */
  const INFO = { id: 'info', label: 'Info', enabled: () => true, showsWithoutSelection: true };
  const tabs = [INFO];
  const enabledOf = (t, ctx) => { const v = t.enabled ? t.enabled(ctx) : true; return v === true ? true : (v || 'not here'); };
  // several selected: only what applies to all of them, their facts and their colours and type
  const SEVERAL_TABS = new Set(['info', 'colors', 'type']);
  const shownTabs = (ctx) => tabs.filter((t) => (target ? t.showsWithSelection !== false : t.showsWithoutSelection) && (!t.shows || t.shows(ctx))
    && (!manyNow() || SEVERAL_TABS.has(t.id)));
  const contextOf = (n) => ({
    target, focus, slide: n, sec: sectionAt(n), instance: inst(), editmode: editmode(), toast, root,
    repaint: () => render(),
  });
  function dropPane() {
    pane?.destroy?.();
    pane = null;
  }
  /** A feature's tab, added to the bar after `after` (a tab's id) or last. */
  function addTab(def, { after = null } = {}) {
    if (!def?.id || !def.label || typeof def.pane !== 'function') throw new Error('a tab needs an id, a label and a pane');
    if (tabs.some((t) => t.id === def.id)) throw new Error(`a tab ${def.id} is already there`);
    const at = after ? tabs.findIndex((t) => t.id === after) : -1;
    tabs.splice(at < 0 ? tabs.length : at + 1, 0, def);
    if (el) render();
  }
  // Colors and Type: the selected element restyled (colorpicker.js), one editor between them
  const restyleWhy = () => (styleTargets() ? true : editmode()?.available?.() ? 'nothing here to restyle' : 'restyling is write mode’s');
  for (const [id, label] of [['colors', 'Colors'], ['type', 'Type']]) {
    tabs.push({ id, label, enabled: restyleWhy, staysWhenDisabled: true, pane: () => ({ el: editorPane() }), foot: 'esc lets go of it' });
  }
  // Data: a chart's numbers, as a grid (read-only where nothing writes)
  tabs.push({
    id: 'data', label: 'Data', title: 'this chart’s numbers, as a grid',
    enabled: (ctx) => (chartOf(ctx.target) ? true : 'not a chart'),
    key: (ctx) => chartOf(ctx.target), keeps: true,
    // its foot is its own: what the keys do depends on whether there is a grid
    pane: (ctx) => chartPaneFor(chartOf(ctx.target)),
  });

  // ----- the Data tab -----------------------------------------------------------

  /** The charts an authored element holds, in document order, itself first. */
  const chartsIn = (top) => (top ? [...(top.matches?.('[data-chart]') ? [top] : []), ...top.querySelectorAll('[data-chart]')] : []);
  /**
   * The chart the selection is: the one it is in, or the only one in the
   * element selected. The Data tab's own is kept while it is still there:
   * drawing a chart again replaces the very shape that was clicked.
   */
  function chartOf(t) {
    if (!t?.top) return null;
    if (pane?.id === 'data' && pane.top === t.top && pane.chart.isConnected && t.top.contains(pane.chart)) return pane.chart;
    for (const n of [t.node, focus, t.clicked]) {
      const c = n?.isConnected ? n.closest?.('[data-chart]') : null;
      if (c && t.top.contains(c)) return c;
    }
    const all = chartsIn(t.top);
    return all.length === 1 ? all[0] : null;
  }
  /** The grid for the chart selected: the Data tab's pane, kept while it is this chart's (its key). */
  function chartPaneFor(chart) {
    const em = editmode();
    const grid = createChartGrid({
      chart, target, ordinal: chartsIn(target.top).indexOf(chart), editmode: em, toast,
      redraw: redrawChart ?? undefined,
      openHtml: em?.available?.() && em?.editContent && target.index != null ? (() => { const t = target; em.editContent(t); }) : null,
    });
    return { ...grid, top: target.top };
  }

  /** The editor for the node shown, made once per node and kept across repaints. */
  function editorPane() {
    if (!editor || editor.node !== focus) {
      const targets = styleTargets();
      if (!targets) {
        tab = 'info';
        return Object.assign(document.createElement('div'), { className: 'ins-none', textContent: 'nothing here to restyle' });
      }
      const { slide, index } = target;
      const ed = createColorEditor({
        root, targets, side: tab === 'type' ? 'type' : 'fill',
        // the deck's design systems' palettes follow the theme's (SPEC DESIGN_SYSTEMS)
        systems: [...pageDesignSystems().values()],
        // a deck held to its brand (SPEC BRAND_PALETTE): no Custom, and the swatches name their roles
        brand: (() => { const b = brand(); return b ? { locked: b.locked, theme: b.theme, roles: brandRoles([...pageDesignSystems().values()], b.theme) } : null; })(),
        // several selected: what is picked for the element itself goes on every one of them, one write (several.js)
        save: (edits) => {
          const many = manyNow();
          const own = edits.filter((ed) => !ed.path?.length);
          if (many && own.length === edits.length && editmode().several?.()) return editmode().several().style(many, own.map((ed) => ({ prop: ed.prop, value: ed.value })));
          // several shapes of one diagram: a pick on the primary shape's own paint goes on every one of them (SVG_DIAGRAMS)
          const sev = editmode().several?.();
          if (many && sev?.areShapes?.(many)) {
            const at = JSON.stringify(pathFrom(many[0].top, many[0].node));
            if (edits.every((ed) => JSON.stringify(ed.path) === at)) return sev.style(many, edits.map((ed) => ({ prop: ed.prop, value: ed.value })));
          }
          return editmode().saveStyles({ slide, index, edits });
        },
        onError: (m) => toast(`not saved: ${m}`, 6000),
        onDetach: (c) => editmode().detachConcept({ slide, index, path: c.path, tag: c.tag, el: c.el }),
        // the Concept row: the deck's concepts as chips, set in place (SVG_DIAGRAMS)
        concepts: editmode()?.available?.() && concepts() ? {
          names: () => concepts().names(),
          fill: (name) => concepts().fill?.(name) ?? null,
          set: (name) => concepts().set(targets.conceptAt.el, name),
          // the deck's Concept colors list, at this shape's concept: where its colour is pinned
          edit: concepts().edit ? (name) => concepts().edit(name) : null,
        } : null,
        onEscape: () => keydown({ key: 'Escape' }),
      });
      editor = { ...ed, node: focus };
    }
    editor.setSide(tab === 'type' ? 'type' : 'colors');
    if (wantSide && tab === 'colors') { editor.setSide(wantSide); wantSide = null; }
    // the inspector's own placement, so a bottom dock lays the editor out in columns
    editor.el.dataset.dock = el.dataset.dock ?? '';
    return editor.el;
  }

  /** Make `node` the element inspected: the selection moves to it where there is one, the panel follows. */
  function inspectNode(node) {
    if (editbar()?.selectNode?.(node, { exact: true })) return;
    // no selection to move (no write mode): the panel inspects it on its own
    const sec = node.closest('section');
    const top = sec ? authoredTop(sec, node) : null;
    if (!top) return;
    target = { sec, slide: inst()._sections.indexOf(sec) + 1, index: authoredIndex(sec, top), top, clicked: node, node };
    focus = node;
    render();
  }

  // ----- the picker -----------------------------------------------------------
  // DevTools' "select an element": while it is on, whatever is under the
  // pointer is lit, and a click inspects it and turns the picker off. The
  // click is the picker's alone, captured before the deck, the selection or a
  // build can hear it; Esc turns it off.

  const onSlideNow = (node) => {
    const sec = node?.closest?.('section');
    return sec && sec === sectionAt(slideNo()) && !node.closest('.decklight-narr, .decklight-ctxmenu, .decklight-palette, .decklight-editbar, .dl-handle') ? sec : null;
  };
  /** What the picker means under the pointer: a diagram's drawn node, else the element itself, inside an authored block. */
  function pickedAt(node) {
    const sec = onSlideNow(node);
    const top = sec ? authoredTop(sec, node) : null;
    if (!top) return null;
    const svgPick = pickNode(top, node);
    return svgPick !== top ? svgPick : node;
  }
  function onPickMove(e) {
    const node = pickedAt(e.target);
    if (node) spot.show(node, { dim: true }); else spot.hide();
  }
  function onPickClick(e) {
    if (el?.contains(e.target)) return;   // the panel's own buttons, the picker's included
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (e.type !== 'click') return;
    const node = pickedAt(e.target);
    stopPicking();
    if (node) { if (tab !== 'info' && tab !== 'data' && !styleTargets()) tab = 'info'; inspectNode(node); }
  }
  const PICK_EVENTS = ['pointerdown', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu'];
  function startPicking() {
    picking = true;
    root.classList.add('dl-picking');
    document.addEventListener('mousemove', onPickMove, true);
    for (const t of PICK_EVENTS) window.addEventListener(t, onPickClick, true);
    render();
  }
  function stopPicking() {
    if (!picking) return;
    picking = false;
    root.classList.remove('dl-picking');
    document.removeEventListener('mousemove', onPickMove, true);
    for (const t of PICK_EVENTS) window.removeEventListener(t, onPickClick, true);
    spot.hide();
    if (el) render();
  }

  function render() {
    if (!el) return;
    const n = slideNo();
    if (target && (!focus || !focus.isConnected || target.slide !== n)) { target = null; focus = null; }
    if (editor && editor.node !== focus) editor = null;
    const ctx = contextOf(n);
    const shown = shownTabs(ctx);
    let def = shown.find((t) => t.id === tab);
    // a tab that cannot be chosen now goes back to Info; Colors and Type say
    // so in their own pane once, and go back the next time
    if (!def || (!def.staysWhenDisabled && enabledOf(def, ctx) !== true)) { tab = 'info'; def = INFO; }
    const key = def.key ? def.key(ctx) : undefined;
    if (pane && (pane.id !== tab || pane.key !== key)) dropPane();
    const card = el.querySelector('.narr-card');
    // a kept pane on screen (the Data tab's grid, for this chart): left as it
    // is, so a cell keeps its caret through the repaints a redrawn chart sets
    // off (a rescan, the overflow guardrail's verdict)
    if (def.keeps && pane?.el.isConnected && card.contains(pane.el)) return;
    card.textContent = '';
    header(card);
    if (target || shown.length > 1) card.append(tabsBar(shown, ctx));
    if (def.pane) {
      if (def.key) {
        if (!pane) pane = { ...def.pane(ctx), id: tab, key };
        card.append(pane.el);
      } else card.append(def.pane(ctx).el);
      if (def.foot) card.append(dock.foot(def.foot, 'ins-foot'));
      return;
    }
    const rows = target ? elementRows() : slideRows();
    const grid = document.createElement('dl');
    grid.className = 'ins-rows';
    for (const r of rows) {
      const dt = Object.assign(document.createElement('dt'), { textContent: r.key });
      const dd = document.createElement('dd');
      if (r.mark) {
        dd.append(Object.assign(document.createElement('span'), {
          className: r.mark === 'ok' ? 'ins-ok' : 'ins-warn', textContent: r.mark === 'ok' ? '✓' : '!',
        }));
      }
      if (r.look) dd.append(lookOf(r.look));
      if (r.field) {
        // an empty one still says what it is short of, as the read-only row does
        if (!r.field.value) dd.append(Object.assign(document.createElement('span'), { className: 'ins-value', textContent: r.value }));
        dd.append(fieldOf(r.field));
      } else if (r.act) {
        const b = Object.assign(document.createElement('button'), { type: 'button', className: 'ins-value ins-act', textContent: r.value, title: r.act.title });
        b.addEventListener('click', (e) => { e.stopPropagation(); r.act.run(); });
        dd.append(b);
      } else dd.append(Object.assign(document.createElement('span'), { className: 'ins-value', textContent: r.value }));
      if (r.button) {
        const b = Object.assign(document.createElement('button'), { type: 'button', className: 'ins-btn', textContent: r.button.label, title: r.button.title });
        b.addEventListener('click', (e) => { e.stopPropagation(); r.button.run(); });
        dd.append(b);
      }
      if (r.extra) dd.append(Object.assign(document.createElement('span'), { className: 'ins-extra', textContent: r.extra }));
      dd.dataset.key = r.key;
      grid.append(dt, dd);
    }
    card.append(grid);
    let text = rows.map((r) => `${r.key}: ${r.mark === 'warn' ? '! ' : ''}${r.value}${r.extra ? ` (${r.extra})` : ''}`);
    if (!target) text = text.concat(sourcesSection(card, n));
    const where = target ? `slide ${n}, ${crumbs().map(crumbLabel).join(' › ')}` : `slide ${n}`;
    lastText = [where, ...text].join('\n');

    card.append(dock.foot([
      !target && editmode()?.available?.() && 'e edits sources',
      target ? 'esc lets go of it' : 'esc closes',
    ].filter(Boolean).join(' · '), 'ins-foot'));
    if (!target) fetchAsync(n);
  }

  /**
   * A value edited in place (`row.field`: `{ value, placeholder, label,
   * save(v) }`): ⏎ saves, Esc puts the value back, and its keys are its own,
   * so the deck and the panel hear neither. Leaving it with a change saves
   * too, as an inline text edit does.
   */
  function fieldOf(f) {
    const input = Object.assign(document.createElement('input'), { type: 'text', className: 'ins-field', value: f.value, placeholder: f.placeholder ?? '' });
    input.setAttribute('aria-label', f.label ?? 'value');
    input.spellcheck = true;
    let settled = false;
    const commit = () => {
      if (settled || input.value.trim() === f.value) return;
      settled = true;
      input.disabled = true;
      Promise.resolve(f.save(input.value)).finally(() => { input.disabled = false; settled = false; });
    };
    input.addEventListener('keydown', (e) => {
      if (isImeKey(e)) return;
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); commit(); input.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); settled = true; input.value = f.value; input.blur(); settled = false; }
    });
    input.addEventListener('blur', () => commit());
    return input;
  }

  /** What a colour row shows beside its value: a chip, a ring, or `Aa` in the text's colour on its background. */
  function lookOf(look) {
    const s = document.createElement('span');
    s.setAttribute('aria-hidden', 'true');
    if (look.ink) {
      s.className = 'ins-look ins-sample';
      s.textContent = 'Aa';
      Object.assign(s.style, { color: look.ink, background: look.on, fontWeight: look.weight, fontFamily: look.family });
    } else if (look.ring) {
      s.className = 'ins-look ins-ring';
      s.style.borderColor = look.ring;
    } else {
      s.className = 'ins-look ins-chip';
      s.style.background = look.fill;
    }
    return s;
  }

  /** The slide's sources (SLIDE_SOURCES), read here; `e` opens their editor. */
  function sourcesSection(card, n) {
    const data = sourcesOf(sectionAt(n));
    const group = Object.assign(document.createElement('div'), { className: 'narr-group', textContent: 'sources' });
    card.append(group);
    if (!data) {
      card.append(Object.assign(document.createElement('div'), { className: 'ins-none', textContent: 'none' }));
      return ['sources: none'];
    }
    const lines = [];
    if (data.facts.length) {
      const dl = document.createElement('dl');
      dl.className = 'ins-rows src-facts';
      for (const [k, v] of data.facts) {
        dl.append(Object.assign(document.createElement('dt'), { textContent: k }));
        dl.append(Object.assign(document.createElement('dd'), { textContent: v }));
        lines.push(`${k}: ${v}`);
      }
      card.append(dl);
    }
    for (const link of data.links) {
      // an <a>, not a div with a click handler: a link people may want to open
      // in a new tab, copy, or middle-click is a link
      const a = document.createElement('a');
      a.className = 'narr-row ins-link';
      a.href = link.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.append(Object.assign(document.createElement('span'), { className: 'narr-row-label', textContent: link.title }));
      if (link.note) a.append(Object.assign(document.createElement('span'), { className: 'narr-tag', textContent: link.note }));
      a.append(Object.assign(document.createElement('span'), { className: 'src-go', textContent: '↗' }));
      card.append(a);
      lines.push(`${link.title}: ${link.href}`);
    }
    return lines;
  }

  /** The two answers that need a round trip, once per slide. */
  function fetchAsync(n) {
    if (comments.slide !== n) {
      comments = { slide: n, data: undefined };
      Promise.resolve(review()?.countFor?.(n)).then((data) => {
        if (comments.slide !== n) return;
        comments.data = data ?? null;
        if (data && el && !target && slideNo() === n) render();
      }).catch(() => {});
    }
    const em = editmode();
    if (fileFacts.slide !== n && em?.available?.()) {
      fileFacts = { slide: n, data: null };
      deckFetch(`${em.base()}${EDIT_ROUTES.getInspect.path}?slide=${n}`)
        .then((r) => r.json())
        .then((j) => {
          if (fileFacts.slide !== n || !j?.ok) return;
          fileFacts.data = j;
          if (el && slideNo() === n) render();
        })
        .catch(() => {});
    }
  }

  /** The slide moved or a build stepped: show where the deck is now. */
  function onSlide() {
    if (el) render();
  }

  function keydown(e) {
    if (picking && e.key === 'Escape') { stopPicking(); return true; }
    if (e.key === 'Escape') {
      // a selection lets go first, which brings the panel back to the slide;
      // with nothing selected Esc closes
      if (target) { editbar()?.deselect?.(); return true; }
      close();
      return true;
    }
    if ((e.key === 'e' || e.key === 'E') && !target && editmode()?.available?.()) {
      close();
      sources().edit();
      return true;
    }
    // everything else is the deck's: the panel is a reference beside it
    return false;
  }

  overlays.register({ isOpen, close, keydown, modal: false, panel: true });

  // the copy button's icon: two sheets, in the frame's stroke (dock.js)
  const COPY_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true"><rect x="5.65" y="5.65" width="8.7" height="8.7" rx="1.6"/><path d="M10.4 3.4V3A1.4 1.4 0 0 0 9 1.6H3A1.4 1.4 0 0 0 1.6 3v6A1.4 1.4 0 0 0 3 10.4h.4"/></svg>';
  // the picker's icon: DevTools' own, a dashed box with an arrow into its corner
  const PICK_ICON = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">'
    + '<path d="M6.5 13.5h-4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v4" stroke-dasharray="2 1.6"/>'
    + '<path d="M8 8l6.5 2.4-2.8 1.1 2.3 2.3-.9.9-2.3-2.3-1.1 2.8z" fill="currentColor" stroke-linejoin="round"/></svg>';
  /** Something the panel shows changed under it (a concept attached): paint it again, the editor rebuilt. */
  function refresh() { if (!el) return; editor = null; dropPane(); render(); }
  return { open, close, isOpen, onSlide, refresh, addTab, text: () => lastText };
}
