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

export function workspaceHeader(card, { slide, total, slideName, tab, choose, goto, controls }) {
  const head = document.createElement('header');
  head.className = 'nw-head';
  const title = document.createElement('strong');
  title.textContent = 'Narration';
  head.append(title, controls);
  const nav = document.createElement('nav');
  nav.setAttribute('aria-label', 'Narration views');
  for (const name of ['Script', 'Voice', 'Presenter']) {
    const button = workspaceButton(name, () => {
      choose(name);
      card.querySelector('nav [aria-pressed=true]')?.focus();
    });
    button.setAttribute('aria-pressed', String(tab === name));
    nav.append(button);
  }
  const location = document.createElement('div');
  location.className = 'nw-location';
  const back = workspaceButton('‹', () => goto(slide - 1), slide === 1 && 'First slide');
  const next = workspaceButton('›', () => goto(slide + 1), slide === total && 'Last slide');
  back.setAttribute('aria-label', 'Previous slide');
  next.setAttribute('aria-label', 'Next slide');
  const caption = document.createElement('span');
  caption.append('Slide ' + slide + ' of ' + total);
  const name = document.createElement('strong');
  name.textContent = slideName;
  caption.append(name);
  location.append(back, caption, next);
  card.append(head, location, nav);
  return head;
}
