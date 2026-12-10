// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { readJson } from './prefs.js';
import { notesSegments } from './speaker.js';
import { slideDensity } from './density.js';
import { clipReport } from './overflow.js';
import { slideTitle } from './finder.js';
import { clock } from './inspect-facts.js';

const row = (key, value, mark = null, extra = null) => ({ key, value, mark, extra });

export function slideFacts(sec, n, steps, voiceStatus) {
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

  const clip = clipReport(sec)?.by ?? 0;
  if (sec.hasAttribute('data-split-conflict')) rows.push(row('fit', 'split layout fights a flex block', 'warn'));
  else if (sec.hasAttribute('data-overflow')) rows.push(row('fit', clip ? `clips by ${clip}px` : 'clips', 'warn'));
  else rows.push(row('fit', 'fits', 'ok'));

  const st = voiceStatus;
  if (st) {
    const voice = !st.hasTracks && !st.live ? 'no track'
      : st.track ? `${st.live ? 'live voice' : 'recorded'}${st.narrating ? (st.paused ? ' · paused' : ' · playing') : ''}`
      : 'off';
    rows.push(row('voice', voice));
  }

  return rows;
}
