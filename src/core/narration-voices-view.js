// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Voices in this deck (SPEC DIALOGUE): the Narration panel's Who speaks, for a
// deck whose notes are a dialogue. It is one list: a row per voice of
// `narration.voices`, in its order, with who performs it and Change…, and a
// voice the notes name that nobody performs. Change… has three answers for
// that voice alone: an AI voice, my recording, I say it live. The first two
// write that voice's entry in the deck's configuration, through the edit
// server; the third is kept in this tab and never written. Under the voices,
// one line says how many lines are saved with the deck (the joined track,
// voices/dialogue), with Save all, which the edit server does in the
// background. Add a voice… and the way back to one voice are under More.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { recordedCount } from '../../shared/saved-lines.mjs';
import { deckVoices, hasAi, isVoiceId, notesVoices, performedBy } from '../../shared/voice-marks.mjs';
import { TOAST } from './durations.js';
import { workspaceButton, workspaceChoice, workspaceGroup, workspaceRow } from './narration-workspace.js';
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
  if (entry?.dir && hasAi(entry)) return `your recording (${entry.dir}) · ${entry.voice ?? entry.voiceId} · ${engineName(entry.engine)}`;
  if (entry?.dir) return /(?:^|\/)me$/.test(entry.dir) ? `your voice (${entry.dir})` : `a recording (${entry.dir})`;
  if (performedBy(entry) === 'ai') return `${entry.voice ?? entry.voiceId} · ${engineName(entry.engine)}`;
  return 'performed by nobody yet';
}

/** Who is on screen while a voice speaks, as its row says it. */
export function onScreenSaid(entry, list) {
  // no voice sets a presence: the deck shows what it always has (its
  // character, the default voice's, resting while another voice speaks)
  if (list && !list.some((v) => v.onScreen != null)) return null;
  if (entry?.onScreen === 'camera') return 'your camera on screen';
  if (entry?.onScreen && typeof entry.onScreen === 'object') return 'a character on screen';
  return 'nobody on screen';
}

/** What Save all can mend: everything but a take nobody has recorded yet. */
const rebuildable = (d) => !(d.why === 'take' || (d.why === 'missing' && !d.said));

/**
 * How many lines are saved with the deck, as the line under the voices says
 * it: `saved` of `total`, both counted in beats.
 */
export function savedSaid(saved, total) {
  if (!total) return 'This deck has no lines to say yet.';
  if (saved >= total) return `All ${total} line${total === 1 ? ' is' : 's are'} saved with the deck.`;
  return `${saved} of ${total} line${total === 1 ? '' : 's'} saved with the deck. The rest ${total - saved === 1 ? 'is' : 'are'} generated as you go.`;
}

/**
 * The view, for the studio's Who speaks. `ctx` is the panel's: `config`,
 * `editBase`, `instance`, `narrSets`, `isMine`, `knownOf`, `voiceName`,
 * `engineName`, `toast`, `rerender`, `openAiVoices` (the picker, for the voice
 * `{ id, name, entry }` alone), `live()`, the voice in the picker as `{ engine,
 * voice, voiceId, tone }` or null, `yourVoice()` / `setYourVoice(id)` (the
 * voice you say live, in this tab), `lines()` (`{ saved, total }` as the deck
 * in the browser reads it, or null before it has), `myDir()` (where a first
 * recording of yours goes) and `refreshSaved()` (the saved files changed).
 */
export function createVoicesView(ctx) {
  const { config, editBase, instance, toast } = ctx;
  let choosing = null;   // the voice whose performer is being chosen
  let adding = false;    // the id field of Add a voice… is open
  let leaving = false;   // One voice for the whole deck… asks once more
  let more = false;      // More is open
  let joined = null;     // the edit server's answer about the joined track, once asked
  let asking = false;    // a question about it is on its way
  let polling = null;    // the timer that follows a build
  let building = false;  // a build was seen running: when it ends, the saved files changed

  const voices = () => deckVoices(config.narration) ?? [];
  const readOnly = () => (editBase() == null ? 'Open the deck in write mode to change its voices.' : '');
  const yours = () => ctx.yourVoice?.() ?? null;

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
      config.narration = { ...(config.narration ?? {}) };
      for (const [key, value] of Object.entries(set)) {
        if (key === 'narration.labels' || key === 'narration.together') {
          const field = key.slice('narration.'.length);
          if (value) config.narration[field] = true; else delete config.narration[field];
          continue;
        }
        if (key === 'narration.voices') { for (const id of Object.keys(next)) delete next[id]; continue; }
        const id = key.slice('narration.voices.'.length);
        if (value === null) delete next[id]; else next[id] = value;
      }
      if (Object.keys(next).length) config.narration.voices = next; else delete config.narration.voices;
      joined = null;   // who performs a voice decides what is in step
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
    if (performer.dir) return { ...was, ...performer };
    const keep = {};
    if (was.name) keep.name = was.name;
    if (was.onScreen != null) keep.onScreen = was.onScreen;
    if (was.place != null) keep.place = was.place;
    return { ...keep, ...performer };
  }

  /**
   * The performers one voice can be given, under the first two answers: `ai`
   * (the AI voices saved with the deck, the one in the picker, the one it has)
   * and `mine` (your recordings, or the folder a first one goes to).
   */
  function choices(id) {
    const entry = voices().find((v) => v.id === id);
    const same = (p) => !!entry && ['dir', 'engine', 'voice', 'voiceId'].every((k) => (p[k] ?? null) === (entry[k] ?? null));
    const ai = [], mine = [];
    for (const t of ctx.narrSets.filter(ctx.isMine)) {
      mine.push({ name: ctx.voiceName(t), line: `Your recording (${t.dir})`, performer: { dir: t.dir } });
    }
    for (const t of ctx.narrSets) {
      const k = ctx.knownOf(t);
      if (ctx.isMine(t) || !k?.engine || !(k.voice || k.voiceId)) continue;
      ai.push({ name: ctx.voiceName(t), line: `${ctx.engineName(k.engine)} · saved with the deck`,
        performer: { engine: k.engine, ...(k.voice ? { voice: k.voice } : {}), ...(k.voiceId ? { voiceId: k.voiceId } : {}) } });
    }
    const live = ctx.live();
    if (live?.engine && live.voice) {
      ai.push({ name: live.voice, line: `${ctx.engineName(live.engine)} · the AI voice in the picker`,
        performer: { engine: live.engine, voice: live.voice, ...(live.voiceId ? { voiceId: live.voiceId } : {}), ...(live.tone ? { style: live.tone } : {}) } });
    }
    // who performs it now, when none of the above is it: kept as the choice that is on
    if (performedBy(entry) && ![...ai, ...mine].some((c) => same(c.performer))) {
      const now = { ...(entry.dir ? { dir: entry.dir } : {}), ...(entry.engine ? { engine: entry.engine } : {}),
        ...(entry.voice ? { voice: entry.voice } : {}), ...(entry.voiceId ? { voiceId: entry.voiceId } : {}), ...(entry.style ? { style: entry.style } : {}) };
      (entry.dir ? mine : ai).unshift({ name: entry.dir ? performerSaid(entry) : entry.voice ?? entry.voiceId,
        line: entry.dir ? 'As the deck has it' : `${ctx.engineName(entry.engine)} · as the deck has it`, performer: now });
    }
    // no recording of yours yet: the folder the first one goes to, recorded line by line from the slide's rows
    if (!mine.length) {
      const dir = ctx.myDir?.() ?? 'voices/me';
      mine.push({ name: 'My recording', line: `Record lines in ${dir}${hasAi(entry) ? ' · the AI voice says the rest' : ''}`, performer: { dir } });
    }
    // said live, the voice's performer in the deck is not what is heard here: none of these is on
    const on = (c) => yours() !== id && same(c.performer);
    return { ai: ai.map((c) => ({ ...c, checked: on(c) })), mine: mine.map((c) => ({ ...c, checked: on(c) })) };
  }

  /** Give voice `id` its performer, and go back to the voices of the deck: true when it was saved. */
  async function give(id, performer, said) {
    const name = voices().find((v) => v.id === id)?.name ?? id;
    if (!await save({ [`narration.voices.${id}`]: withPerformer(id, performer) }, `${name}: ${said}`)) return false;
    // it has a performer in the deck now: no longer said live
    if (yours() === id) ctx.setYourVoice?.(null);
    ctx.refreshSaved?.();
    choosing = null;
    return true;
  }

  function renderChoosing(body, id) {
    const name = voices().find((v) => v.id === id)?.name ?? id;
    const group = workspaceGroup(body, `Who performs ${name}`);
    const list = document.createElement('div');
    list.className = 'nw-choices';
    list.setAttribute('role', 'radiogroup');
    list.setAttribute('aria-label', `Who performs ${name}`);
    group.append(list);
    const heading = (text) => list.append(Object.assign(document.createElement('h3'), { textContent: text }));
    const offer = (c) => list.append(workspaceChoice({
      name: c.name, line: c.line, checked: c.checked, unavailable: readOnly(),
      pick: async () => {
        await give(id, c.performer, c.name);
        ctx.rerender();
      },
    }));
    const { ai, mine } = choices(id);
    heading('An AI voice');
    ai.forEach(offer);
    const moreAi = workspaceButton('More AI voices…', () => ctx.openAiVoices({ id, name, entry: voices().find((v) => v.id === id) }), readOnly());
    moreAi.className = 'nw-link';
    list.append(moreAi);
    heading('My recording');
    mine.forEach(offer);
    // …and for this presentation only: kept in this tab, never written into the deck
    if (ctx.setYourVoice) {
      heading('I say it live');
      list.append(workspaceChoice({
        name: 'I say it live', line: 'The narration shows each line and waits for →. For this presentation only: the deck and its saved lines are unchanged.',
        checked: yours() === id,
        pick: () => {
          ctx.setYourVoice(yours() === id ? null : id);
          toast(yours() === id ? `${name}: you say it live · the voice waits for → at its lines` : `${name}: said by its voice again`, TOAST.short);
          choosing = null;
          ctx.rerender();
        },
      }));
    }
    const back = workspaceButton('‹ Voices in this deck', () => { choosing = null; ctx.rerender(); });
    back.className = 'nw-link';
    group.append(back);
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

  /** Ask the edit server about the joined track; follow a build until it ends. */
  async function askJoined() {
    if (asking || editBase() == null) return;
    asking = true;
    try {
      const r = await deckFetch(editBase() + EDIT_ROUTES.getNarrationTracks.path);
      const j = await r.json();
      joined = j?.dialogue ?? { none: true };
    } catch { joined = { none: true }; }
    asking = false;
    clearTimeout(polling);
    const busy = !!(joined?.job?.running || joined?.lipsync?.running);
    if (busy) polling = setTimeout(askJoined, 1000);
    // a build that ended wrote files the deck now plays from
    if (joined?.job?.running) building = true;
    else if (building) { building = false; ctx.refreshSaved?.(); }
    ctx.rerender();
  }

  /** Save all: the lines out of step, in the background. */
  async function saveAll() {
    try {
      const r = await deckFetch(editBase() + EDIT_ROUTES.postNarrationDialogue.path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      const reply = await r.json().catch(() => ({}));
      if (!r.ok || reply.ok === false) throw new Error(reply.error ?? 'Could not save the lines.');
      joined = { ...(joined ?? {}), job: reply.job };
      building = true;
    } catch (e) { toast(e.message, TOAST.normal); }
    ctx.rerender();
    clearTimeout(polling);
    polling = setTimeout(askJoined, 600);
  }

  /** One line: how many lines are saved with the deck, and Save all when any is out of step. */
  function renderSaved(group) {
    const box = document.createElement('div');
    box.className = 'nw-saved';
    const line = document.createElement('p');
    box.append(line);
    group.append(box);
    const here = ctx.lines?.() ?? null;   // as the deck in the browser reads what is saved
    const note = (text) => box.append(Object.assign(document.createElement('small'), { textContent: text }));
    if (editBase() == null) {
      line.textContent = here ? savedSaid(here.saved, here.total) : 'Looking…';
      if (here && here.saved < here.total) note('Open the deck in write mode to save them: decklight narrate does it too.');
      return;
    }
    if (!joined) { line.textContent = 'Looking…'; askJoined(); return; }
    if (joined.none) { line.textContent = here ? savedSaid(here.saved, here.total) : 'The edit server did not say.'; return; }
    const job = joined.job;
    const out = joined.out ?? [];
    const fixable = out.filter(rebuildable);
    // every beat the server found out of step is one not saved; before a first build, none is
    const total = here?.total ?? out.length;
    const saved = joined.built ? Math.max(0, total - out.length) : 0;
    if (job?.running) line.textContent = `Saving the lines…${job.built ? ` ${job.built} so far` : ''}`;
    else if (job?.error) line.textContent = `The lines were not saved. ${job.error}`;
    else line.textContent = savedSaid(saved, total);
    const todo = joined.built ? fixable.length : total;
    if (job?.running || job?.error || todo) {
      box.append(workspaceButton(job?.running ? 'Saving…' : 'Save all', saveAll, job?.running ? 'The lines are being saved.' : readOnly()));
    }
    // …then the mouths of its characters, cut from the audio just built
    const lips = joined.lipsync;
    if (lips && !job?.running && (lips.running || lips.error)) {
      note(lips.running ? `Making its lip-sync: ${lips.done} of ${lips.total} files.` : `Lip-sync not made: ${lips.error}`);
    }
    const unfixed = out.length - fixable.length;
    if (unfixed) note(`${unfixed} line${unfixed === 1 ? ' needs' : 's need'} a recording first: Record, in the slide's rows.`);
  }

  /** The view itself, into the studio's body. */
  function render(body) {
    if (choosing) return renderChoosing(body, choosing);
    const list = voices();
    const group = workspaceGroup(body, 'Voices in this deck');
    const rows = document.createElement('div');
    rows.className = 'nw-choices nw-voices';
    group.append(rows);
    const parts = ctx.lines?.()?.parts;
    list.forEach((v, i) => {
      const live = yours() === v.id;
      const nobody = !performedBy(v) && !live;
      rows.append(workspaceRow({
        name: v.name + (i === 0 ? ' (default)' : ''),
        line: [live ? 'you, live · this presentation only' : performerSaid(v, ctx.engineName), onScreenSaid(v, list),
          parts && recordedCount(parts.filter((l) => l.said === v.id))].filter(Boolean).join(' · '), warn: nobody,
        actions: [workspaceButton(nobody ? 'Choose…' : 'Change…', () => { choosing = v.id; ctx.rerender(); })],
      }));
    });
    const fallback = list[0]?.name ?? 'the default voice';
    for (const id of voicesInNotes(instance._sections, list.map((v) => v.id))) {
      rows.append(workspaceRow({
        name: id, line: `written in the notes, performed by nobody (${fallback} reads it)`, warn: true,
        actions: [workspaceButton('Choose…', async () => {
          if (await save({ [`narration.voices.${id}`]: {} })) choosing = id;
          ctx.rerender();
        }, readOnly())],
      }));
    }
    renderSaved(group);
    // the rarer things: another voice, and the way back to one voice for the whole deck
    const fold = document.createElement('details');
    fold.className = 'nw-fold';
    fold.open = more || adding || leaving;
    fold.addEventListener('toggle', () => { more = fold.open; });
    fold.append(Object.assign(document.createElement('summary'), { textContent: 'More' }));
    renderAdd(fold);
    const one = workspaceButton(leaving ? `Take off the ${list.length} voices? The @voice: marks stay in the notes` : 'One voice for the whole deck…', async () => {
      if (!leaving) { leaving = true; ctx.rerender(); return; }
      leaving = false;
      await save({ 'narration.voices': null }, 'one voice for the whole deck');
      ctx.rerender();
    }, readOnly());
    one.className = 'nw-link';
    fold.append(one);
    group.append(fold);
  }

  return {
    render,
    give,
    save,
    readOnly,
    /** Is one voice's performer being chosen, which is all the view shows? */
    choosing: () => choosing != null,
    /** Does the deck have voices, so Who speaks is this view? */
    active: () => voices().length > 0,
    /** What Who speaks answers in the panel's header. */
    said: () => `${voices().length} voice${voices().length === 1 ? '' : 's'}`,
    /** Does the deck name the speaker in its captions (`narration.labels`)? */
    labels: () => config.narration?.labels === true,
    /** Why the captions' speaker names cannot be changed here, or ''. */
    labelsWhy: readOnly,
    /** Turn the speaker's name in captions on or off: written into the deck. */
    setLabels: (on) => save({ 'narration.labels': on ? true : null }, on ? 'captions name the speaker: Batchy: …' : 'captions say the words alone'),
    reset() { choosing = null; adding = false; leaving = false; more = false; joined = null; clearTimeout(polling); },
    /** Forget what the server said of the joined track, so the next render asks again (a take was kept). */
    refresh() { joined = null; ctx.refreshSaved?.(); },
  };
}
