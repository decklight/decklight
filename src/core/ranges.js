// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// A slide range, picked — for the things that work on PART of a deck: the video
// export, and the two recorders. Both used to reach a range only from the
// command line (`decklight video --slides`, `decklight narrate --mic --slides`), which
// is exactly where somebody fixing slide 7 of a forty-slide talk is not.
//
// The spelling is the commands' own: '5-9', or '7' for one slide, and null for
// the whole deck. What the picker hands back is what `--slides` takes, so the
// edit server passes it straight through and the two can never disagree about
// what a range means.

import { mountOverlay, isImeKey, closeOnBackdrop, selectInList } from './overlay.js';

/**
 * '5-9' → { from: 5, to: 9 }, '7' → { from: 7, to: 7 }, null when it is not a
 * range of a deck this long. An en dash reads as the hyphen it was meant to be:
 * it is how the picker itself prints a range.
 */
export function parseRange(s, total) {
  const m = /^(\d+)(?:-(\d+))?$/.exec(String(s ?? '').trim().replace(/\s*[-–—]\s*/, '-'));
  if (!m) return null;
  const from = Number(m[1]);
  const to = m[2] ? Number(m[2]) : from;
  return from >= 1 && from <= to && to <= total ? { from, to } : null;
}

/** { from, to } → the `--slides` spelling, or null when it is the whole deck. */
export function rangeArg({ from, to }, total) {
  if (from === 1 && to === total) return null;
  return from === to ? String(from) : `${from}-${to}`;
}

/** How a `--slides` value reads on screen. */
export function rangeLabel(slides) {
  if (!slides) return 'all slides';
  const [a, b] = String(slides).split('-');
  return b ? `slides ${a}–${b}` : `slide ${a}`;
}

/**
 * The ranges worth one keystroke from where you are: the whole deck, this slide,
 * the chapter you are in (a multi-module deck's `data-module` markers), from here to
 * the end, and up to here. A choice that comes out the same as an earlier one is
 * dropped — on slide 1, "from here to the end" IS the whole deck.
 */
export function rangeChoices({ slide, total, chapters = [] }) {
  const out = [];
  const add = (label, from, to) => {
    const slides = rangeArg({ from, to }, total);
    if (!out.some((c) => c.slides === slides)) out.push({ label, slides });
  };
  add(`All slides — 1–${total}`, 1, total);
  add(`This slide — ${slide}`, slide, slide);
  const at = chapters.filter((c) => c.slide <= slide).at(-1);
  if (at) {
    const next = chapters.find((c) => c.slide > at.slide);
    const end = next ? next.slide - 1 : total;
    add(`This chapter — ${at.title} (${at.slide}–${end})`, at.slide, end);
  }
  if (slide < total) add(`From here to the end — ${slide}–${total}`, slide, total);
  if (slide > 1) add(`Up to here — 1–${slide}`, 1, slide);
  return out;
}

/**
 * The picker: the choices above as rows, and a last row with a box for any
 * other range. Built on the narration panel's card, because it opens from
 * inside that panel as often as from the palette and should look like it
 * belongs there.
 *
 * Plain, a range is the answer: picking one closes the card on it. With an
 * `action` (the video export's 'Export video'), the range is one answer among
 * several and the card ends in a button that runs it, as the recorder's card
 * ends in Start: a range row only chooses the scope, marked ✓, and nothing
 * runs until the button is pressed. The selection opens on that button, so the
 * common case (every answer already right) is still one Enter; Enter on a
 * range chooses it and moves on to the button.
 *
 * `settings`, when given, are further questions answered on the same card — the
 * video export's voice, format, quality and subtitles — as rows below the
 * ranges (above them, on a card with no action): ← → (or a click) turn the one
 * under the selection. They are not steps of their own: the answers are
 * usually already right, and a card you have to page through to reach the
 * slides is a card in the way. `onPick(slides, values)` gets each setting's
 * value by its key.
 *
 * A setting with a `run` and no options is a LINK: something the card shows
 * and does not decide (the video export's narrator, chosen in the narration
 * panel), with the name of where it is changed at its right (`go`). Enter or a
 * click closes the card and runs it with the card's state (`{ slides, values }`:
 * the range chosen and each setting's value), so whoever it leaves for can come
 * back to the same card. Its `value` may be a function of the range chosen,
 * said again whenever the range changes. A setting or a link may name its
 * `section`; the card puts a header where the section changes ('Options'
 * where none is named).
 *
 * Register it BEFORE the narration panel: overlays that overlap give the
 * keyboard to the one registered first, and this one opens on top.
 */
export function createRangePicker({ root, overlays }) {
  let el = null, rows = [], rowEls = [], sel = 0, input = null, note = null, want = null, settings = [];
  let chosen = -1, go = null, output = null;

  function close() { el?.remove(); el = null; want = null; settings = []; chosen = -1; go = null; output = null; }

  const values = () => Object.fromEntries(settings.map((s) => [s.key, s.options[s.index].value]));

  function refreshOutput() {
    if (!output || chosen < 0) return;
    output.textContent = rows[chosen].custom && !parseRange(input.value, want.total)
      ? '' : want.output(scopeNow(), values());
  }

  // Not the `hidden` attribute: .rec-line sets a display of its own, and an
  // author rule beats the attribute's.
  function say(text) {
    note.textContent = text;
    note.style.display = text ? '' : 'none';
  }

  function refreshSettings() {
    const selected = Object.fromEntries(settings.map((s) => [s.key, s.options[s.index]]));
    rows.forEach(({ setting }, i) => {
      if (!setting) return;
      const option = selected[setting.key];
      const display = setting.describe?.(selected, option);
      const row = rowEls[i];
      row.querySelector('.range-setting-name').textContent = display?.name ?? setting.name;
      const value = row.querySelector('.range-setting-value');
      if (setting.expanded) {
        [...value.children].forEach((button, j) => button.setAttribute('aria-pressed', String(j === setting.index)));
      } else value.textContent = display?.label ?? option.label;
      row.setAttribute('aria-disabled', String(!!display?.disabled));
    });
    refreshOutput();
  }

  function turn(i, by) {
    const s = rows[i]?.setting;
    if (!s || s.options.length < 2 || rowEls[i].getAttribute('aria-disabled') === 'true') return;
    s.index = (s.index + by + s.options.length) % s.options.length;
    refreshSettings();
  }

  function select(i, { focusBox = true } = {}) {
    sel = selectInList(rowEls, i, 'narr-sel');
    if (rows[sel].custom && focusBox) input.focus();
    else if (!rows[sel].custom && document.activeElement === input) input.blur();
  }

  /** The typed range as `--slides` spells it, or undefined (and the reason said) when it is not one. */
  function typedRange() {
    const typed = input.value.trim();
    const r = parseRange(typed, want.total);
    // A range that is not one stays in the box with the reason under it —
    // closing on it would throw away what was typed to say it was wrong.
    if (!r) {
      say(typed ? `${typed} is not a range of this deck — 1 to ${want.total}, like 2-5` : 'type a range first, like 2-5');
      input.focus();
      return undefined;
    }
    return rangeArg(r, want.total);
  }

  /** The range an action card has chosen, as `--slides` spells it: null for every slide, or for a typed one that is not a range yet. */
  function scopeNow() {
    const row = rows[chosen];
    if (!row) return null;
    if (!row.custom) return row.slides ?? null;
    const typed = parseRange(input.value, want.total);
    return typed ? rangeArg(typed, want.total) : null;
  }

  /** An action card's scope: marked on its row, and named on the button. */
  function choose(i) {
    chosen = i;
    rows.forEach((row, j) => {
      if (row.setting || row.go || row.link) return;
      rowEls[j].classList.toggle('narr-cur', j === i);
      rowEls[j].setAttribute('aria-checked', String(j === i));
    });
    const row = rows[i];
    const typed = row.custom && parseRange(input.value, want.total);
    const what = row.custom ? (typed ? rangeLabel(rangeArg(typed, want.total)) : 'slides…') : rangeLabel(row.slides);
    go.querySelector('.range-go-label').textContent = `${want.action} · ${what}`;
    refreshOutput();
    // a link whose words depend on the range says them again
    rows.forEach((r, j) => {
      if (typeof r.link?.value !== 'function') return;
      const said = r.link.value(scopeNow());
      rowEls[j].querySelector('.range-setting-value').textContent = said.text;
      rowEls[j].classList.toggle('range-link-warn', !!said.warn);
    });
  }

  function finish(slides) {
    const { onPick } = want;
    const answers = values();
    close();
    onPick(slides, answers);
  }

  function pick(i = sel) {
    const row = rows[i];
    if (!row || !want) return;
    // Enter on a setting turns it, like →: it is an answer to change, not a
    // way to start the export before the slides were even looked at.
    if (row.setting) { turn(i, 1); return; }
    // a link leaves the card for where its answer is made, with what the card held
    if (row.link) {
      const { run } = row.link;
      const state = { slides: scopeNow(), values: values() };
      close();
      run(state);
      return;
    }
    if (row.go) {
      const scope = rows[chosen];
      if (!scope.custom) { finish(scope.slides); return; }
      const slides = typedRange();
      if (slides === undefined) select(chosen, { focusBox: false });
      else finish(slides);
      return;
    }
    const slides = row.custom ? typedRange() : row.slides;
    if (slides === undefined) return;
    if (!want.action) { finish(slides); return; }
    // a scope chosen, not run: on to the button, one more Enter away
    choose(i);
    select(rows.length - 1, { focusBox: false });
  }

  function open({ title, lines = [], total, slide, chapters = [], current = null, settings: asked = [], action = null, output: outputName, onPick }) {
    if (el) close();
    want = { total, onPick, action, output: outputName };
    // in the order asked: a setting to turn, or a link to follow
    const settingRows = asked.filter((s) => s?.options?.length || typeof s?.run === 'function')
      .map((s) => (s.options?.length
        ? { setting: { ...s, index: Math.min(Math.max(0, s.index ?? 0), s.options.length - 1) } }
        : { link: s }));
    settings = settingRows.filter((r) => r.setting).map((r) => r.setting);
    const rangeRows = [...rangeChoices({ slide, total, chapters }), { label: 'Slides…', custom: true }];
    rows = action ? [...rangeRows, ...settingRows, { go: true }] : [...settingRows, ...rangeRows];
    el = document.createElement('div');
    el.className = 'decklight-narr decklight-range' + (action ? ' range-action' : '');
    const card = document.createElement('div');
    card.className = 'narr-card';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-label', title);
    const head = document.createElement('div');
    head.className = 'narr-head';
    head.textContent = title;
    card.append(head);
    for (const text of lines) {
      const line = document.createElement('div');
      line.className = 'rec-line';
      line.textContent = text;
      card.append(line);
    }
    // an action card is in sections, as the recorder's is: what, then how
    const section = (text) => {
      const h = document.createElement('div');
      h.className = 'rec-sect';
      h.textContent = text;
      card.append(h);
    };
    const isRange = (c) => !c.custom && !c.setting && !c.go && !c.link;
    const sectionOf = (c) => (c?.setting || c?.link ? (c.setting ?? c.link).section ?? 'Options' : null);
    const known = rows.some((c) => isRange(c) && c.slides === current);
    const lastSetting = rows.findLastIndex((c) => c.setting);
    rowEls = rows.map((row, i) => {
      if (action && i === 0) section('Slides');
      if (action && sectionOf(row) && sectionOf(row) !== sectionOf(rows[i - 1])) section(sectionOf(row));
      const r = document.createElement(row.go ? 'button' : 'div');
      if (row.go) {
        r.type = 'button';
        r.className = 'narr-row range-go';
        r.innerHTML = '<span class="range-go-label"></span> <span aria-hidden="true">→</span>';
        r.addEventListener('mouseenter', () => { if (document.activeElement !== input) select(i, { focusBox: false }); });
        r.addEventListener('click', () => pick(i));
        const foot = document.createElement('div');
        foot.className = 'rec-foot';
        const hint = document.createElement('span');
        hint.className = 'rec-hint';
        hint.textContent = 'Enter exports · Esc closes';
        foot.append(r, hint);
        go = r;
        note = document.createElement('div');
        note.className = 'rec-line rec-warn';
        if (outputName) {
          output = document.createElement('div');
          output.className = 'rec-line range-output';
          output.setAttribute('aria-live', 'polite');
          card.append(output);
        }
        card.append(note, foot);
        return r;
      }
      if (row.link) {
        // NARRATOR  My voice · with my camera ………… Change… ›
        r.className = 'narr-row range-setting range-link' + (row.link.warn ? ' range-link-warn' : '');
        if (row.link.key) r.dataset.link = row.link.key;
        const name = document.createElement('span');
        name.className = 'range-setting-name';
        name.textContent = row.link.name;
        const value = document.createElement('span');
        value.className = 'narr-row-label range-setting-value';
        value.textContent = typeof row.link.value === 'function' ? '' : row.link.value;
        const goes = document.createElement('span');
        goes.className = 'range-link-go';
        goes.textContent = `${row.link.go} ›`;
        r.append(name, value, goes);
        r.addEventListener('mouseenter', () => { if (document.activeElement !== input) select(i, { focusBox: false }); });
        r.addEventListener('click', () => { select(i, { focusBox: false }); pick(i); });
        card.append(r);
        // what the card must say about it before anything runs, under it
        for (const n of row.link.notes ?? []) {
          const line = document.createElement('div');
          line.className = 'rec-line range-link-note' + (n.warn ? ' rec-warn' : '');
          line.textContent = n.text;
          card.append(line);
        }
        return r;
      }
      if (row.setting) {
        r.className = 'narr-row range-setting' + (!action && i === lastSetting ? ' range-setting-last' : '');
        const name = document.createElement('span');
        name.className = 'range-setting-name';
        name.textContent = row.setting.name;
        const value = document.createElement('span');
        value.className = 'narr-row-label range-setting-value';
        if (row.setting.expanded) {
          value.classList.add('range-setting-choices');
          for (const [j, option] of row.setting.options.entries()) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = option.label;
            button.addEventListener('click', (e) => {
              e.stopPropagation();
              select(i, { focusBox: false });
              row.setting.index = j;
              refreshSettings();
            });
            value.append(button);
          }
        } else value.textContent = row.setting.options[row.setting.index].label;
        r.append(name, value);
        r.addEventListener('mouseenter', () => { if (document.activeElement !== input) select(i, { focusBox: false }); });
        r.addEventListener('click', () => { select(i, { focusBox: false }); turn(i, 1); });
        card.append(r);
        return r;
      }
      r.className = 'narr-row' + (row.custom ? ' range-custom' : '')
        + (!action && (row.custom ? current && !known : row.slides === current) ? ' narr-cur' : '');
      if (action) r.setAttribute('role', 'radio');
      const label = document.createElement('span');
      label.className = 'narr-row-label';
      label.textContent = row.label;
      r.append(label);
      if (row.custom) {
        input = document.createElement('input');
        input.type = 'text';
        input.inputMode = 'numeric';
        input.spellcheck = false;
        input.placeholder = `like 2-${Math.min(total, 5)}`;
        input.setAttribute('aria-label', 'slide range');
        if (current && !known) input.value = current;
        input.addEventListener('focus', () => { if (sel !== i) select(i, { focusBox: false }); });
        // typing a range is choosing it, on a card where choosing is not running
        input.addEventListener('input', () => { if (action) choose(i); });
        // The deck's keyboard stops at a text box (engine.js returns early for
        // one), so the box answers the keys that would otherwise go nowhere.
        input.addEventListener('keydown', (e) => {
          if (isImeKey(e)) return;
          if (e.key === 'Enter') { e.preventDefault(); pick(i); }
          else if (e.key === 'Escape') { e.preventDefault(); close(); }
          else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            select(sel + (e.key === 'ArrowDown' ? 1 : -1));
          } else say('');
        });
        r.append(input);
      }
      r.addEventListener('mouseenter', () => { if (document.activeElement !== input) select(i, { focusBox: false }); });
      r.addEventListener('click', (e) => {
        if (row.custom) {
          if (action) choose(i);
          if (e.target !== input) select(i);
          return;
        }
        select(i, { focusBox: false });
        pick(i);
      });
      card.append(r);
      return r;
    });
    refreshSettings();
    if (!action) {
      note = document.createElement('div');
      note.className = 'rec-line rec-warn';
      card.append(note);
      const hint = document.createElement('div');
      hint.className = 'rec-hint';
      hint.textContent = settings.length
        ? '↑↓ choose · ← → change a setting · Enter picks the slides · type a range, like 2-5 · Esc closes'
        : '↑↓ choose · Enter picks · type a range, like 2-5 · Esc closes';
      card.append(hint);
    }
    say('');
    el.append(card);
    closeOnBackdrop(el, close);
    mountOverlay(root, el, { initial: action ? '.range-go' : false });
    const at = rows.findIndex((c) => isRange(c) && c.slides === current);
    const scope = at >= 0 ? at : current ? rows.findIndex((c) => c.custom) : 0;
    if (action) {
      choose(scope);
      select(rows.length - 1, { focusBox: false });
    } else select(scope, { focusBox: false });
  }

  overlays.register({
    isOpen: () => !!el,
    close,
    keydown(e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        select(sel + (e.key === 'ArrowDown' ? 1 : -1), { focusBox: false });
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') turn(sel, e.key === 'ArrowRight' ? 1 : -1);
      else if ((e.key === 'Enter' || e.key === ' ') && e.target?.closest?.('.range-setting-choices button')) e.target.click();
      else if (e.key === 'Enter') pick();
      else if (e.key === 'Escape') close();
      // A digit starts a range: it lands in the box, and the box has the
      // keyboard from there. Consumed, so the browser does not type it twice.
      else if (/^[0-9-]$/.test(e.key)) {
        const box = rows.findIndex((c) => c.custom);
        select(box, { focusBox: false });
        input.value += e.key;
        if (want?.action) choose(box);
        input.focus();
        say('');
      }
      return true;
    },
  });

  return { open, close, isOpen: () => !!el };
}
