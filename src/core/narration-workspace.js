// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Native controls keep editing a passage, changing a number, and choosing a
// voice out of the arrow-key navigation used by the older voice-library lists.
export function workspaceButton(label, click, unavailable) {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = label;
  el.disabled = !!unavailable;
  if (unavailable) el.title = unavailable;
  el.addEventListener('click', click);
  return el;
}

export function workspaceSelect(label, choices, value, change) {
  const field = document.createElement('label');
  field.textContent = label;
  const select = document.createElement('select');
  for (const [id, name, disabled] of choices) {
    const option = new Option(name, id);
    option.disabled = !!disabled;
    select.add(option);
  }
  select.value = value;
  select.addEventListener('change', () => change(select.value));
  field.append(select);
  return field;
}

export function workspaceGroup(parent, title, scope) {
  const group = document.createElement('section');
  const heading = document.createElement('h3');
  heading.textContent = title;
  if (scope) {
    const note = document.createElement('small');
    note.textContent = scope;
    heading.append(note);
  }
  group.append(heading);
  parent.append(group);
  return group;
}

/** One choice among several, shown as a row: its name, a line under it, and what you can do with it. */
export function workspaceChoice({ name, line, checked, pick, unavailable, warn, actions = [] }) {
  const row = document.createElement('div');
  row.className = 'nw-choice';
  const main = workspaceButton('', pick, unavailable);
  main.setAttribute('role', 'radio');
  main.setAttribute('aria-checked', String(!!checked));
  const title = document.createElement('span');
  title.textContent = name;
  main.append(title);
  if (line) {
    const sub = document.createElement('small');
    sub.textContent = line;
    if (warn) sub.className = 'nw-drift';
    main.append(sub);
  }
  row.append(main, ...actions);
  return row;
}

/** One of a list that is not a choice: what it is, a line about it, and what can be done with it. */
export function workspaceRow({ name, line, warn, actions = [] }) {
  const row = document.createElement('div');
  row.className = 'nw-choice nw-row';
  const main = document.createElement('div');
  main.className = 'nw-row-main';
  const title = document.createElement('span');
  title.textContent = name;
  main.append(title);
  if (line) {
    const sub = document.createElement('small');
    sub.textContent = line;
    if (warn) sub.className = 'nw-drift';
    main.append(sub);
  }
  row.append(main, ...actions);
  return row;
}

/** A few options side by side, one of them on. */
export function workspaceSegments(label, choices, value, change) {
  const group = document.createElement('div');
  group.className = 'nw-segments';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  for (const [id, name, unavailable] of choices) {
    const button = workspaceButton(name, () => change(id), unavailable);
    button.setAttribute('aria-pressed', String(id === value));
    group.append(button);
  }
  return group;
}

/**
 * The top of the panel: its name, the two answers every narration has (who
 * speaks, who is on screen), and the slide the rest of the panel is about.
 * An answer opens its choices in the panel; pressed again, it closes them.
 */
export function workspaceHeader(card, { slide, total, slideName, open, speaks, onScreen, choose, goto, controls, extra }) {
  const head = document.createElement('header');
  head.className = 'nw-head';
  const title = document.createElement('strong');
  title.textContent = 'Narration';
  head.append(title);
  if (extra) head.append(extra);
  head.append(controls);
  const nav = document.createElement('nav');
  nav.setAttribute('aria-label', 'Who speaks and who is on screen');
  for (const [view, label, value] of [['Voice', 'Who speaks', speaks], ['Presenter', 'Who is on screen', onScreen]]) {
    const button = workspaceButton('', () => {
      choose(open === view ? 'Script' : view);
      card.querySelector(`nav [data-view="${view}"]`)?.focus();
    });
    button.dataset.view = view;
    button.setAttribute('aria-expanded', String(open === view));
    const small = document.createElement('small');
    small.textContent = label;
    const answer = document.createElement('span');
    answer.textContent = value;
    button.append(small, answer);
    nav.append(button);
  }
  const location = document.createElement('div');
  location.className = 'nw-location';
  const back = workspaceButton('‹', () => goto(slide - 1), slide === 1 && 'First slide');
  const next = workspaceButton('›', () => goto(slide + 1), slide === total && 'Last slide');
  back.setAttribute('aria-label', 'Previous slide');
  next.setAttribute('aria-label', 'Next slide');
  const caption = document.createElement('span');
  const name = document.createElement('strong');
  name.textContent = slideName;
  caption.append(name, 'Slide ' + slide + ' of ' + total);
  location.append(back, caption, next);
  card.append(head, nav, location);
  return head;
}
