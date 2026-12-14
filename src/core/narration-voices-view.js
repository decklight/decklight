// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Voices in this deck (SPEC DIALOGUE): the Narration panel's Who speaks, for a
// deck whose notes are a dialogue. One row per voice of `narration.voices`, in
// its order, with who performs it and who is on screen for it; a voice the
// notes name that nobody performs; Add a voice…; and the way back to one
// voice for the whole deck. Change… and Choose… list the performers the panel
// already knows (your recordings, the AI voices saved with the deck, the AI
// voice in the picker) for that voice alone, and saving one writes that
// voice's entry in the deck's configuration, through the edit server.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { deckVoices, isVoiceId, notesVoices, performedBy } from '../../shared/voice-marks.mjs';
import { TOAST } from './durations.js';
import { workspaceButton, workspaceChoice, workspaceGroup } from './narration-workspace.js';
import { deckFetch } from './session.js';

/** The voices the notes of `sections` name that `listed` (ids) does not, in slide order. */
export function voicesInNotes(sections, listed) {
  const known = new Set(listed);
  const out = [];
  for (const sec of sections ?? []) {
    const html = sec?.querySelector?.('aside.notes')?.innerHTML;
    if (!html) continue;
    for (const { voices } of notesVoices(html)) {
      for (const id of voices) if (id && !known.has(id)) { known.add(id); out.push(id); }
    }
  }
  return out;
}

/** Who performs a voice, as its row says it. */
export function performerSaid(entry, engineName = (e) => e) {
  if (entry?.dir) return /(?:^|\/)me$/.test(entry.dir) ? `your voice (${entry.dir})` : `a recording (${entry.dir})`;
  if (performedBy(entry) === 'ai') return `${entry.voice ?? entry.voiceId} · ${engineName(entry.engine)}`;
  return 'performed by nobody yet';
}

/** Who is on screen while a voice speaks, as its row says it. */
export function onScreenSaid(entry) {
  if (entry?.onScreen === 'camera') return 'your camera on screen';
  if (entry?.onScreen && typeof entry.onScreen === 'object') return 'a character on screen';
  return 'nobody on screen';
}

/**
 * The view, for the studio's Who speaks. `ctx` is the panel's: `config`,
 * `editBase`, `instance`, `narrSets`, `isMine`, `knownOf`, `voiceName`,
 * `engineName`, `toast`, `rerender`, `openAiVoices`, and `live()`, the voice
 * in the picker as `{ engine, voice, voiceId, tone }` or null.
 */
export function createVoicesView(ctx) {
  const { config, editBase, instance, toast } = ctx;
  let choosing = null;   // the voice whose performer is being chosen
  let adding = false;    // the id field of Add a voice… is open
  let leaving = false;   // One voice for the whole deck… asks once more

  const voices = () => deckVoices(config.narration) ?? [];
  const readOnly = () => (editBase() == null ? 'Open the deck in write mode to change its voices.' : '');

  /** Write one voice's entry (null takes it off), then show the deck it made. */
  async function save(set, said) {
    try {
      const r = await deckFetch(editBase() + EDIT_ROUTES.postConfig.path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ set }),
      });
      const reply = await r.json().catch(() => ({}));
      if (!r.ok || reply.ok === false) throw new Error(reply.error ?? 'Could not save the voices.');
      // the live voice reads `narration.voices` again when it is a new object
      const next = { ...(config.narration?.voices ?? {}) };
      for (const [key, value] of Object.entries(set)) {
        if (key === 'narration.voices') { for (const id of Object.keys(next)) delete next[id]; continue; }
        const id = key.slice('narration.voices.'.length);
        if (value === null) delete next[id]; else next[id] = value;
      }
      config.narration = { ...(config.narration ?? {}) };
      if (Object.keys(next).length) config.narration.voices = next; else delete config.narration.voices;
      if (said) toast(said, TOAST.short);
      return true;
    } catch (e) {
      toast(e.message, TOAST.normal);
      return false;
    }
  }

  /** A voice's entry as written in the deck, with `performer` in place of the one it had. */
  function withPerformer(id, performer) {
    const was = config.narration?.voices?.[id] ?? {};
    const keep = {};
    if (was.name) keep.name = was.name;
    if (was.onScreen != null) keep.onScreen = was.onScreen;
    return { ...keep, ...performer };
  }

  /** The performers one voice can be given, as choices. */
  function choices(id) {
    const list = [];
    const entry = voices().find((v) => v.id === id);
    const same = (p) => !!entry && ['dir', 'engine', 'voice', 'voiceId'].every((k) => (p[k] ?? null) === (entry[k] ?? null));
    list.push({ name: 'Nobody', line: 'The default voice reads its beats', performer: {} });
    for (const t of ctx.narrSets.filter(ctx.isMine)) {
      list.push({ name: ctx.voiceName(t), line: `Your recording (${t.dir})`, performer: { dir: t.dir } });
    }
    for (const t of ctx.narrSets) {
      const k = ctx.knownOf(t);
      if (ctx.isMine(t) || !k?.engine || !(k.voice || k.voiceId)) continue;
      list.push({ name: ctx.voiceName(t), line: `${ctx.engineName(k.engine)} · saved with the deck`,
        performer: { engine: k.engine, ...(k.voice ? { voice: k.voice } : {}), ...(k.voiceId ? { voiceId: k.voiceId } : {}) } });
    }
    const live = ctx.live();
    if (live?.engine && live.voice) {
      list.push({ name: live.voice, line: `${ctx.engineName(live.engine)} · the AI voice in the picker`,
        performer: { engine: live.engine, voice: live.voice, ...(live.voiceId ? { voiceId: live.voiceId } : {}), ...(live.tone ? { style: live.tone } : {}) } });
    }
    // who performs it now, when none of the above is it: kept as the choice that is on
    if (performedBy(entry) && !list.some((c) => Object.keys(c.performer).length && same(c.performer))) {
      const now = { ...(entry.dir ? { dir: entry.dir } : {}), ...(entry.engine ? { engine: entry.engine } : {}),
        ...(entry.voice ? { voice: entry.voice } : {}), ...(entry.voiceId ? { voiceId: entry.voiceId } : {}), ...(entry.style ? { style: entry.style } : {}) };
      list.splice(1, 0, { name: entry.dir ? performerSaid(entry) : entry.voice ?? entry.voiceId, line: entry.dir ? 'As the deck has it' : `${ctx.engineName(entry.engine)} · as the deck has it`, performer: now });
    }
    return list.map((c) => ({ ...c, checked: Object.keys(c.performer).length ? same(c.performer) : !performedBy(entry) }));
  }

  function renderChoosing(body, id) {
    const name = voices().find((v) => v.id === id)?.name ?? id;
    const group = workspaceGroup(body, `Who performs ${name}`);
    const list = document.createElement('div');
    list.className = 'nw-choices';
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', `Who performs ${name}`);
    group.append(list);
    for (const c of choices(id)) {
      list.append(workspaceChoice({
        name: c.name, line: c.line, checked: c.checked, unavailable: readOnly(),
        pick: async () => {
          if (await save({ [`narration.voices.${id}`]: withPerformer(id, c.performer) }, `${name}: ${c.name}`)) choosing = null;
          ctx.rerender();
        },
      }));
    }
    const more = workspaceButton('More AI voices…', ctx.openAiVoices);
    more.className = 'nw-link';
    const back = workspaceButton('‹ Voices in this deck', () => { choosing = null; ctx.rerender(); });
    back.className = 'nw-link';
    group.append(more, back);
  }

  function renderAdd(group) {
    if (!adding) {
      const add = workspaceButton('Add a voice…', () => { adding = true; ctx.rerender(); }, readOnly());
      add.className = 'nw-link';
      group.append(add);
      return;
    }
    const form = document.createElement('form');
    form.className = 'nw-add-voice';
    const field = Object.assign(document.createElement('input'), {
      type: 'text', placeholder: 'batchy', spellcheck: false, autocomplete: 'off',
    });
    field.setAttribute('aria-label', 'The new voice, as the notes name it (@batchy:)');
    const why = document.createElement('small');
    form.append(field, workspaceButton('Add', () => form.requestSubmit()), workspaceButton('Cancel', () => { adding = false; ctx.rerender(); }), why);
    form.onsubmit = async (e) => {
      e.preventDefault();
      const id = field.value.trim();
      if (!isVoiceId(id)) { why.textContent = 'A lowercase word, such as batchy'; return; }
      if (config.narration?.voices?.[id]) { why.textContent = `The deck has ${id} already`; return; }
      if (await save({ [`narration.voices.${id}`]: {} }, `added ${id}`)) { adding = false; choosing = id; }
      ctx.rerender();
    };
    group.append(form);
    setTimeout(() => field.focus(), 0);
  }

  /** The view itself, into the studio's body. */
  function render(body) {
    if (choosing) return renderChoosing(body, choosing);
    const list = voices();
    const group = workspaceGroup(body, 'Voices in this deck');
    const rows = document.createElement('div');
    rows.className = 'nw-choices nw-voices';
    group.append(rows);
    list.forEach((v, i) => {
      const nobody = !performedBy(v);
      rows.append(workspaceChoice({
        name: v.name + (i === 0 ? ' (default)' : ''),
        line: `${performerSaid(v, ctx.engineName)} · ${onScreenSaid(v)}`, warn: nobody,
        checked: false, pick: () => { choosing = v.id; ctx.rerender(); },
        actions: [workspaceButton(nobody ? 'Choose…' : 'Change…', () => { choosing = v.id; ctx.rerender(); }, readOnly())],
      }));
    });
    const fallback = list[0]?.name ?? 'the default voice';
    for (const id of voicesInNotes(instance._sections, list.map((v) => v.id))) {
      rows.append(workspaceChoice({
        name: id, line: `written in the notes, performed by nobody (${fallback} reads it)`, warn: true, checked: false,
        pick: () => {},
        actions: [workspaceButton('Choose…', async () => {
          if (await save({ [`narration.voices.${id}`]: {} })) choosing = id;
          ctx.rerender();
        }, readOnly())],
      }));
    }
    renderAdd(group);
    const one = workspaceButton(leaving ? `Take off the ${list.length} voices? The @voice: marks stay in the notes` : 'One voice for the whole deck…', async () => {
      if (!leaving) { leaving = true; ctx.rerender(); return; }
      leaving = false;
      await save({ 'narration.voices': null }, 'one voice for the whole deck');
      ctx.rerender();
    }, readOnly());
    one.className = 'nw-link';
    group.append(one);
  }

  return {
    render,
    /** Is one voice's performer being chosen, which is all the view shows? */
    choosing: () => choosing != null,
    /** Does the deck have voices, so Who speaks is this view? */
    active: () => voices().length > 0,
    /** What Who speaks answers in the panel's header. */
    said: () => `${voices().length} voice${voices().length === 1 ? '' : 's'}`,
    reset() { choosing = null; adding = false; leaving = false; },
  };
}
