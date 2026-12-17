// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { FACE_CORNERS, faceLayout, faceValue, parseFaceLayout } from '../../shared/face-layout.mjs';
import { pairCorners, parseTogether, screenPair } from '../../shared/together.mjs';
import { finishAuthorAnimations } from './print-visibility.js';
import { pageDesignSystems } from './design-system.js';

const corners = ['br', 'bl', 'tr', 'tl'];
const corner = (v) => corners.includes(v) ? v : Object.hasOwn(FACE_CORNERS, v) ? FACE_CORNERS[v] : null;
const name = (at) => Object.keys(FACE_CORNERS).find((key) => FACE_CORNERS[key] === at);
const positive = (v, fallback) => Number.isFinite(v) && v > 0 ? Math.round(v) || 1 : fallback;
export function faceAttribute(sec) {
  const slide = sec?.getAttribute('data-face');
  const template = sec?.getAttribute('data-ds-face');
  if (!slide || !template) return slide || template;
  // A beat-only override leaves the template in charge until that beat.
  const first = parseFaceLayout(slide).rules[0]?.from;
  if (!first) return template;
  const inherited = parseFaceLayout(template).rules.filter((r) => r.from < first).map((r) =>
    (r.from === 1 ? '' : r.from + ':') + (faceValue({ ...r, explicitZoom: r.zoom != null }) || 'corner'));
  return [...inherited, slide].join(' ');
}

// Each layer accepts either spelling. Resolve aliases before applying the next layer.
export function characterSettings(layers) {
  let position = 'br';
  const cfg = {};
  for (const layer of layers) {
    if (!layer) continue;
    for (const key of ['size', 'minSize', 'margin', 'cornerOrder', 'shape', 'ringColor', 'ringWidth', 'background', 'shadow']) {
      if (layer[key] !== undefined) cfg[key] = layer[key];
    }
    const p = layer.position ?? layer.corner;
    position = p === 'auto' ? p : corner(p) ?? position;
  }
  const size = positive(cfg.size, 220);
  const order = Array.isArray(cfg.cornerOrder) ? [...new Set(cfg.cornerOrder.map(corner).filter(Boolean))] : [];
  const defaultOrder = corner(position) ? [position, ...corners.filter((c) => c !== position)] : corners;
  return { size, position, order: order.length ? order : defaultOrder,
    minSize: Math.min(size, positive(cfg.minSize, Math.round(size / 2))),
    margin: Number.isFinite(cfg.margin) && cfg.margin >= 0 ? cfg.margin : 28,
    shape: cfg.shape, ringColor: cfg.ringColor, ringWidth: cfg.ringWidth, background: cfg.background, shadow: cfg.shadow };
}

/** The design-space box a medallion of `size` fills in corner `at`. */
const boxAt = (at, size, cfg, gap = 0) => {
  const left = at.endsWith('l') ? cfg.margin : 1280 - cfg.margin - size;
  const top = at.startsWith('t') ? cfg.margin : 720 - cfg.margin - size;
  return { left: left - gap, top: top - gap, right: left + size + gap, bottom: top + size + gap };
};

export function coveredAt(boxes, at, size, cfg) {
  const x = at.endsWith('l') ? cfg.margin : 1280 - cfg.margin - size;
  const y = at.startsWith('t') ? cfg.margin : 720 - cfg.margin - size;
  if (x < 0 || y < 0 || x + size > 1280 || y + size > 720) return 'the slide edge';
  const ring = Math.max(0, Number(cfg.ringWidth) || 0);
  return boxes.find((box) => {
    const r = ring ? { left: box.left - ring, top: box.top - ring, right: box.right + ring, bottom: box.bottom + ring } : box;
    if (r.right <= x || r.bottom <= y || r.left >= x + size || r.top >= y + size) return false;
    if (cfg.shape === 'square' || cfg.shape === 'rounded') return true;
    const dx = Math.max(r.left - x - size / 2, x + size / 2 - r.right, 0);
    const dy = Math.max(r.top - y - size / 2, y + size / 2 - r.bottom, 0);
    return dx * dx + dy * dy < (size / 2) ** 2;
  })?.what;
}

// Search all corners at full size first. If shrinking is necessary, try each
// integer diameter: moving a circle's centre as it shrinks isn't monotonic.
export function chooseFace(boxes, cfg, previous) {
  const order = [...cfg.order];
  if (order.includes(previous?.at)) order.unshift(...order.splice(order.indexOf(previous.at), 1));
  const firstHit = coveredAt(boxes, order[0], cfg.size, cfg);
  const reason = firstHit ? `${name(order[0])} covers ${firstHit}` : `${name(order[0])} is free`;
  if (previous?.size < cfg.size && previous.size >= cfg.minSize && previous.at === order[0] &&
      firstHit && !coveredAt(boxes, previous.at, previous.size, cfg)) {
    return { kind: 'corner', at: previous.at, size: previous.size, reason };
  }
  for (let size = Math.min(720, cfg.size); size >= cfg.minSize; size--) {
    for (const at of order) {
      if (!coveredAt(boxes, at, size, cfg)) return { kind: 'corner', at, size, reason };
    }
  }
  return { kind: 'hide', reason };
}

const ignore = 'aside.notes, aside.sources, aside.rehearse, aside.callouts, .slide-bg, .decklight-character, script, style, [hidden]';
const graphics = 'svg rect, svg path, svg circle, svg ellipse, svg line, svg polygon, svg polyline, svg text, svg image, svg use, img, canvas, video, tr, pre, code';

// Measure the expanded slide at authoring dimensions, with each build in its
// final position. Attribute each occupied box to the beat that reveals it.
function contentBoxes(section, record) {
  const stage = document.createElement('div');
  stage.className = 'decklight-stage';
  stage.style.cssText = 'position:absolute;inset:0 auto auto 0;width:1280px;height:720px;transform:none;pointer-events:none';
  const host = document.createElement('div');
  host.inert = true;
  host.style.cssText = 'position:absolute;inset:0;opacity:0;pointer-events:none;overflow:hidden';
  const sec = section.cloneNode(true);
  sec.classList.remove('decklight-face-page', 'leaving');
  sec.classList.add('active');
  sec.style.setProperty('animation', 'none', 'important');
  const start = new Map();
  const original = [...section.querySelectorAll('.build-step')];
  const clones = [...sec.querySelectorAll('.build-step')];
  const byElement = new Map(original.map((el, i) => [el, clones[i]]));
  record?.groups.forEach((group, g) => {
    for (const index of group) {
      const el = byElement.get(record.steps[index].el);
      if (el) start.set(el, g + 2);
    }
  });
  for (const el of clones) el.dataset.buildState = 'done';
  for (const el of sec.querySelectorAll(ignore + ', iframe, object, embed')) el.remove();
  for (const media of sec.querySelectorAll('audio,video')) media.removeAttribute('autoplay');
  stage.append(sec);
  host.append(stage);
  section.closest('.decklight').append(host);
  try {
    finishAuthorAnimations(sec);
    const page = sec.getBoundingClientRect();
    const boxes = [];
    function add(el, rects, what) {
      let beat = 1;
      for (let parent = el; parent && parent !== sec; parent = parent.parentElement) {
        beat = Math.max(beat, start.get(parent) ?? 1);
        const style = getComputedStyle(parent);
        if (style.display === 'none' || style.opacity === '0') return;
      }
      if (getComputedStyle(el).visibility === 'hidden') return;
      for (const r of rects) {
        if (!r.width && !r.height) continue;
        boxes.push({ left: r.left - page.left, right: r.right - page.left, top: r.top - page.top,
          bottom: r.bottom - page.top, beat, what });
      }
    }
    for (const el of sec.querySelectorAll(graphics)) {
      if (el.parentElement.closest('pre, code, tr, defs, symbol, mask, clipPath')) continue;
      const what = el.closest('svg') ? 'a diagram' : el.matches('tr') ? 'a table'
        : el.matches('pre, code') ? 'code' : el.matches('img') ? 'an image' : 'a graphic';
      add(el, el.getClientRects(), what);
    }
    const walker = document.createTreeWalker(sec, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.textContent.trim() || node.parentElement.closest('svg, pre, code, table')) continue;
      range.selectNodeContents(node);
      const excerpt = node.textContent.trim().replace(/\s+/g, ' ').replace(/[<>]/g, '').slice(0, 40);
      add(node.parentElement, range.getClientRects(), `text “${excerpt}”`);
    }
    return boxes;
  } finally { host.remove(); }
}

export function createFacePlacement(instance, config) {
  const systems = [...pageDesignSystems().values()].map((s) => s.character);
  let measured = new WeakMap();
  function settings(slide) {
    const style = instance._sections?.[slide - 1]?.style;
    const overrides = {};
    if (style?.length) {
      for (const [field, variable] of Object.entries({ size: 'size', margin: 'margin', ringWidth: 'ring-width',
        ringColor: 'ring', shape: 'shape', shadow: 'shadow', background: 'background' })) {
        const value = style.getPropertyValue('--character-' + variable).trim();
        if (!value) continue;
        if (['size', 'margin', 'ringWidth'].includes(field)) {
          if (/^\d+(?:\.\d+)?px$/.test(value)) overrides[field] = parseFloat(value);
        } else overrides[field] = value;
      }
    }
    return characterSettings([...systems, config.narration?.character, overrides]);
  }
  function measurement(i) {
    const sec = instance._sections[i];
    if (!measured.has(sec)) measured.set(sec, {
      boxes: contentBoxes(sec, instance._records[i]), choices: new Map(),
    });
    return measured.get(sec);
  }
  function automatic(i, beat, cfg, previous) {
    const { boxes, choices } = measurement(i);
    const key = JSON.stringify([beat, cfg.size, cfg.minSize, cfg.margin, cfg.order, cfg.shape, cfg.ringWidth, previous?.at, previous?.size]);
    if (!choices.has(key)) choices.set(key, chooseFace(boxes.filter((r) => r.beat <= beat), cfg, previous));
    return choices.get(key);
  }
  function authored(slide, beat, zoom = 1, cfg = settings(slide)) {
    return faceLayout(faceAttribute(instance._sections[slide - 1]), beat, zoom,
      cfg.position === 'auto' ? 'auto' : 'corner');
  }
  function resolve(slide, beat = 1, zoom = 1, draft) {
    const cfg = settings(slide);
    const target = draft ?? authored(slide, beat, zoom, cfg);
    if (target.kind !== 'auto') return target;
    // Replay the placement decisions in deck order. A jump directly to a beat
    // and a video worker starting at that slide get the same prior corner.
    let previous;
    for (let i = 0; i < slide; i++) {
      if (i !== slide - 1 && instance._sections[i].hasAttribute('data-hidden')) continue;
      const slideCfg = i === slide - 1 ? cfg : settings(i + 1);
      const last = i === slide - 1 ? beat : instance._records[i].groups.length + 1;
      for (let b = 1; b <= last; b++) {
        const rule = i === slide - 1 && b === beat ? target : authored(i + 1, b, 1, slideCfg);
        if (rule.kind === 'auto') {
          previous = { ...automatic(i, b, slideCfg, previous), zoom: rule.zoom, auto: true };
        } else previous = rule.kind === 'corner' ? { at: rule.at ?? corner(slideCfg.position) ?? slideCfg.order[0] } : null;
      }
    }
    return previous;
  }
  /**
   * Where the deck's two presenters stand on `beat` of `slide` when the deck
   * or the slide asks for both (SPEC DIALOGUE): one placement per voice of
   * `screenPair`, or null when whoever speaks is shown alone. `full`,
   * `overlay` and `hide` are for one presenter, so they win. Placed
   * automatically, a voice with no corner of its own keeps clear of the
   * slide's content and of the other one, from the slide's first beat on.
   */
  function pair(slide, beat = 1) {
    const sides = screenPair(config.narration);
    const sec = instance._sections?.[slide - 1];
    if (!sides || !sec) return null;
    const asked = parseTogether(sec.getAttribute('data-together'));
    if (!(asked.on ?? config.narration.together === true)) return null;
    const cfg = settings(slide);
    const rule = authored(slide, beat, 1, cfg);
    if (rule.kind !== 'corner' && rule.kind !== 'auto') return null;
    const wanted = sides.map((s) => asked.places[s.id] ?? s.place);
    const fixed = pairCorners(wanted[0] || rule.kind === 'auto' ? wanted : [{ at: rule.at ?? null, size: rule.size }, wanted[1]],
      corner(cfg.position) ?? cfg.order[0], cfg);
    const auto = wanted.map((w) => rule.kind === 'auto' && !w);
    let placed;
    for (let b = auto.some(Boolean) ? 1 : beat; b <= beat; b++) {
      const before = placed;
      placed = fixed.map((p, i) => (auto[i] ? null : { kind: 'corner', zoom: 1, ...p }));
      for (const i of [0, 1]) {
        if (!auto[i]) continue;
        const other = placed[1 - i];
        const boxes = measurement(slide - 1).boxes.filter((r) => r.beat <= b);
        if (other) boxes.push({ ...boxAt(other.at, other.size, cfg, cfg.margin), what: 'the other presenter' });
        const choice = chooseFace(boxes, { ...cfg, size: fixed[i].size, minSize: Math.min(cfg.minSize, fixed[i].size) }, before?.[i]);
        if (choice.kind === 'hide') { placed = null; break; }
        placed[i] = { ...choice, zoom: 1, auto: true };
      }
      if (!placed && b === beat) return null;
    }
    return placed;
  }
  /** What `decklight check` says of the two on one slide, or '' (null when it does not show both). */
  function pairWarning(slide) {
    const sides = screenPair(config.narration);
    const asked = parseTogether(instance._sections[slide - 1].getAttribute('data-together'));
    if (!sides || !(asked.on ?? config.narration.together === true)) return null;
    const cfg = settings(slide);
    const last = instance._records[slide - 1].groups.length + 1;
    const out = [];
    for (let b = 1; b <= last; b++) {
      const places = pair(slide, b);
      if (!places && authored(slide, b, 1, cfg).kind === 'auto') {
        out.push(resolve(slide, b).kind === 'hide' ? `beat ${b}: there is no room for a presenter, so nobody is shown`
          : `beat ${b}: there is room for one presenter only, so whoever speaks is shown alone`);
      } else if (places && b === last) {
        const content = measurement(slide - 1).boxes;
        places.forEach((p, i) => {
          const hit = !p.auto && coveredAt(content, p.at, p.size, cfg);
          if (hit) out.push(`${sides[i].name} covers ${hit}; try another corner for ${sides[i].name} in data-together, or data-together="off"`);
        });
      }
    }
    return out.join('. ');
  }
  function warning(slide, filmed = false) {
    const cfg = settings(slide);
    const last = instance._records[slide - 1].groups.length + 1;
    const messages = new Set();
    for (let b = 1; b <= last; b++) {
      const choice = resolve(slide, b);
      if (choice.auto && (choice.kind === 'hide' || choice.size < cfg.size)) {
        messages.add(`beat ${b}: auto ${choice.kind === 'hide' ? 'hid the narrator' : 'shrank the narrator to ' + choice.size + 'px'} (${choice.reason})`);
      } else if (b === last && choice.kind === 'corner' && !choice.auto) {
        const content = measurement(slide - 1).boxes.filter((r) => r.beat <= b);
        const size = (choice.size ?? cfg.size) * (filmed ? 1 : choice.zoom);
        const hit = coveredAt(content, choice.at ?? corner(cfg.position) ?? cfg.order[0], size, cfg);
        if (hit) {
          const suggested = chooseFace(content, { ...cfg, size, minSize: Math.min(size, cfg.minSize) });
          messages.add(`the narrator covers ${hit}; try data-face="${faceValue(suggested)}"`);
        }
      }
    }
    return [...messages].join('. ');
  }
  function invalidate() { measured = new WeakMap(); }
  // An image without intrinsic dimensions can reflow its slide after the
  // first preview. Only source slides invalidate the cached measurements.
  instance.root?.addEventListener('load', (event) => {
    const sec = event.target.closest?.('section');
    if (sec && measured.has(sec)) measured.delete(sec);
  }, true);
  instance.on('rescan', invalidate);
  document.fonts?.addEventListener('loadingdone', invalidate);
  return { settings, attribute: faceAttribute, resolve, pair, pairWarning, warning, systemCharacter: systems.some(Boolean) };
}
