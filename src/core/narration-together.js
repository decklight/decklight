// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Who is on screen, in a deck with several voices (SPEC DIALOGUE): the part of
// the Narration panel's Who is on screen that says it voice by voice, and
// whether the two presenters share the screen. Each answer is written into
// the deck: a voice's `onScreen` and `place`, and `narration.together`.

import { FACE_CORNERS } from '../../shared/face-layout.mjs';
import { pairCorners, parsePlace, screenPair } from '../../shared/together.mjs';
import { deckVoices } from '../../shared/voice-marks.mjs';
import { workspaceGroup, workspaceSelect } from './narration-workspace.js';

const CORNERS = Object.entries(FACE_CORNERS).map(([name]) => [name, name[0].toUpperCase() + name.slice(1).replace('-', ' ')]);

// Saving a setting reloads the page, and the panel comes back with it: to
// this tab, when the choice was made here.
const backKey = () => 'decklight-narration-tab:' + location.pathname;
/** The panel's view to open after a reload one of these choices caused, once; else the usual one. */
export function viewAfterReload(usual) {
  try {
    const at = Number(sessionStorage.getItem(backKey()));
    sessionStorage.removeItem(backKey());
    return at && Date.now() - at < 10_000 ? 'workspace-presenter' : usual;
  } catch { return usual; }
}

/** Does the deck say who is on screen voice by voice? Then no one choice is made for the whole deck. */
export const screenByVoice = (narration) => (deckVoices(narration) ?? []).some((v) => v.onScreen != null);

/** Who is on screen, in a few words, in a deck that says it voice by voice. */
export function byVoiceSaid(narration) {
  const pair = screenPair(narration);
  return narration.together === true && pair ? `${pair[0].name} and ${pair[1].name}` : 'Whoever speaks';
}

/** A voice's entry with `set` over it; a field set to null is taken off. */
const withField = (entry, set) => Object.fromEntries(Object.entries({ ...entry, ...set }).filter(([, v]) => v != null));

/**
 * @param {HTMLElement} body
 * @param {object} ctx
 * @param {object} ctx.config
 * @param {string} ctx.readOnly why the deck cannot be written, or ''
 * @param {() => { position: string, order: string[], size: number, margin: number }} ctx.settings
 * @param {(set: object, said: string) => Promise<boolean>} ctx.save the config keys written, then the deck it made
 * @param {() => void} ctx.rerender
 */
export function renderOnScreenVoices(body, { config, readOnly, settings, save, rerender }) {
  const voices = deckVoices(config.narration) ?? [];
  if (voices.length < 2) return;
  const group = workspaceGroup(body, 'Who is on screen for each voice', 'Deck');
  group.classList.add('nw-onscreen');
  const pair = screenPair(config.narration);
  const together = config.narration.together === true && !!pair;
  const cfg = settings();
  const stands = pair && pairCorners(pair.map((s) => s.place), cfg.position === 'auto' ? cfg.order[0] : cfg.position, cfg);
  const write = async (set, said) => {
    try { sessionStorage.setItem(backKey(), String(Date.now())); } catch { /* the panel reopens on its first tab */ }
    await save(set, said);
    rerender();
  };
  const entryOf = (id) => config.narration.voices[id];
  for (const v of voices) {
    const row = document.createElement('div');
    row.className = 'nw-onscreen-row';
    const custom = v.onScreen && typeof v.onScreen === 'object';
    const now = v.onScreen === 'camera' ? 'camera' : custom ? 'character' : 'nobody';
    const who = workspaceSelect(v.name, [
      ['nobody', 'Nobody'],
      ['camera', 'My camera', !v.dir && now !== 'camera'],
      ['character', custom && v.onScreen.svg ? 'Its own character' : 'A cartoon character'],
    ], now, (value) => write({ [`narration.voices.${v.id}`]: withField(entryOf(v.id),
      { onScreen: value === 'nobody' ? null : value === 'camera' ? 'camera' : {} }),
    // with nobody for one of them, there are no two to show
    ...(value === 'nobody' && together ? { 'narration.together': null } : {}) },
    `${v.name}: ${{ nobody: 'nobody on screen', camera: 'your camera on screen', character: 'a character on screen' }[value]}`));
    who.querySelector('select').disabled = !!readOnly;
    row.append(who);
    const slot = together ? pair.findIndex((s) => s.id === v.id) : -1;
    if (slot >= 0) {
      const at = Object.keys(FACE_CORNERS).find((k) => FACE_CORNERS[k] === stands[slot].at);
      const size = parsePlace(entryOf(v.id).place)?.size;
      const place = workspaceSelect('Corner', CORNERS, at, (value) => {
        // the other one gives up a corner it was given, so the two never share it
        const other = pair[1 - slot];
        const set = { [`narration.voices.${v.id}`]: withField(entryOf(v.id), { place: size ? `${value} ${size}px` : value }) };
        if (other.place?.at === FACE_CORNERS[value]) set[`narration.voices.${other.id}`] = withField(entryOf(other.id), { place: null });
        return write(set, `${v.name}: ${value.replace('-', ' ')}`);
      });
      place.querySelector('select').setAttribute('aria-label', `Where ${v.name} stands`);
      place.querySelector('select').disabled = !!readOnly;
      row.append(place);
    }
    group.append(row);
  }
  const field = document.createElement('label');
  field.className = 'nw-together';
  const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: together, disabled: !!readOnly || !pair });
  box.addEventListener('change', () => write({ 'narration.together': box.checked ? true : null },
    box.checked ? `${pair[0].name} and ${pair[1].name} are both on screen` : 'whoever speaks is on screen, alone'));
  field.append(box, 'Show both at once');
  group.append(field);
  group.append(Object.assign(document.createElement('small'), {
    textContent: readOnly || (!pair ? 'Choose who is on screen for two of the voices first.'
      : together ? 'The one who speaks moves, the other one listens.' : 'Now, whoever speaks is on screen, alone.'),
  }));
}
