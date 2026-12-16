// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Voices in this deck (SPEC DIALOGUE): the Narration panel's Who speaks, for a
// deck whose notes are a dialogue. One row per voice of `narration.voices`, in
// its order, with who performs it and who is on screen for it; a voice the
// notes name that nobody performs; Add a voice…; and the way back to one
// voice for the whole deck. Change… and Choose… list the performers the panel
// already knows (your recordings, the AI voices saved with the deck, the AI
// voice in the picker) for that voice alone, and saving one writes that
// voice's entry in the deck's configuration, through the edit server. Under
// the voices, the joined track (voices/dialogue): what of it is out of date,
// and Rebuild, which the edit server does in the background.

import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { deckVoices, isVoiceId, notesVoices, performedBy } from '../../shared/voice-marks.mjs';
import { TOAST } from './durations.js';
import { workspaceButton, workspaceChoice, workspaceGroup, workspaceSegments } from './narration-workspace.js';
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
export function onScreenSaid(entry, list) {
  // no voice sets a presence: the deck shows what it always has (its
  // character, the default voice's, resting while another voice speaks)
  if (list && !list.some((v) => v.onScreen != null)) return null;
  if (entry?.onScreen === 'camera') return 'your camera on screen';
  if (entry?.onScreen && typeof entry.onScreen === 'object') return 'a character on screen';
  return 'nobody on screen';
}

/** Why one beat of the joined track is out of date, as its line says it. */
export function beatOutSaid(d) {
  const where = d.beat ? `slide ${d.slide}, beat ${d.beat}` : `slide ${d.slide}`;
  switch (d.why) {
    case 'missing': return `${where}: ${d.said ? 'not built yet' : 'not recorded'}`;
    case 'take': return `${where}: the notes changed since it was recorded`;
    case 'text': return `${where}: the notes changed`;
    case 'voice': return `${where}: the voice changed (${d.was} → ${d.now})`;
    case 'source': return `${where}: performed by someone else since`;
    default: return `${where}: out of date`;
  }
}

/** What Rebuild can mend: everything but a take nobody has recorded yet. */
const rebuildable = (d) => !(d.why === 'take' || (d.why === 'missing' && !d.said));

/**
 * The view, for the studio's Who speaks. `ctx` is the panel's: `config`,
 * `editBase`, `instance`, `narrSets`, `isMine`, `knownOf`, `voiceName`,
 * `engineName`, `toast`, `rerender`, `openAiVoices` (the picker, for the voice
 * `{ id, name, entry }` alone), and `live()`, the voice in the picker as `{ engine, voice, voiceId, tone }` or null.
 */
export function createVoicesView(ctx) {
  const { config, editBase, instance, toast } = ctx;
  let choosing = null;   // the voice whose performer is being chosen
  let adding = false;    // the id field of Add a voice… is open
  let leaving = false;   // One voice for the whole deck… asks once more
  let joined = null;     // the edit server's answer about the joined track, once asked
  let asking = false;    // a question about it is on its way
  let polling = null;    // the timer that follows a build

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
      config.narration = { ...(config.narration ?? {}) };
      for (const [key, value] of Object.entries(set)) {
        if (key === 'narration.labels') { if (value) config.narration.labels = true; else delete config.narration.labels; continue; }
        if (key === 'narration.voices') { for (const id of Object.keys(next)) delete next[id]; continue; }
        const id = key.slice('narration.voices.'.length);
        if (value === null) delete next[id]; else next[id] = value;
      }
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

  /** Give voice `id` its performer, and go back to the voices of the deck: true when it was saved. */
  async function give(id, performer, said) {
    const name = voices().find((v) => v.id === id)?.name ?? id;
    if (!await save({ [`narration.voices.${id}`]: withPerformer(id, performer) }, `${name}: ${said}`)) return false;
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
    for (const c of choices(id)) {
      list.append(workspaceChoice({
        name: c.name, line: c.line, checked: c.checked, unavailable: readOnly(),
        pick: async () => {
          await give(id, c.performer, c.name);
          ctx.rerender();
        },
      }));
    }
    const more = workspaceButton('More AI voices…', () => ctx.openAiVoices({ id, name, entry: voices().find((v) => v.id === id) }), readOnly());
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
    if (joined?.job?.running || joined?.lipsync?.running) polling = setTimeout(askJoined, 1000);
    ctx.rerender();
  }

  /** Rebuild: the beats out of step, in the background. */
  async function rebuild() {
    try {
      const r = await deckFetch(editBase() + EDIT_ROUTES.postNarrationDialogue.path, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
      });
      const reply = await r.json().catch(() => ({}));
      if (!r.ok || reply.ok === false) throw new Error(reply.error ?? 'Could not rebuild the joined track.');
      joined = { ...(joined ?? {}), job: reply.job };
    } catch (e) { toast(e.message, TOAST.normal); }
    ctx.rerender();
    clearTimeout(polling);
    polling = setTimeout(askJoined, 600);
  }

  /** The joined track: where it is, what is out of date, and Rebuild. */
  function renderJoined(body) {
    const group = workspaceGroup(body, 'The joined track');
    const line = document.createElement('p');
    line.className = 'nw-joined';
    group.append(line);
    if (editBase() == null) { line.textContent = 'Open the deck in write mode to build it: decklight narrate does it too.'; return; }
    if (!joined) { line.textContent = 'Looking…'; askJoined(); return; }
    if (joined.none) { line.textContent = 'The edit server did not say.'; return; }
    const job = joined.job;
    const out = joined.out ?? [];
    const fixable = out.filter(rebuildable);
    if (job?.running) line.textContent = `${joined.dir}/: building…${job.built ? ` ${job.built} beat${job.built === 1 ? '' : 's'} so far` : ''}`;
    else if (job?.error) line.textContent = `${joined.dir}/: not built. ${job.error}`;
    else if (!joined.built) line.textContent = `${joined.dir}/: not built yet. Every beat in its own voice, joined into one track the deck plays and exports.`;
    else if (!out.length) line.textContent = `${joined.dir}/: in step with the notes${joined.listed ? '' : ', but the deck does not play it yet'}.`;
    else line.textContent = `${joined.dir}/: ${out.length} beat${out.length === 1 ? '' : 's'} out of date.`;
    // …then the mouths of its characters, cut from the audio just built
    const lips = joined.lipsync;
    if (lips && !job?.running && (lips.running || lips.error)) {
      group.append(Object.assign(document.createElement('p'), { className: 'nw-joined',
        textContent: lips.running ? `Making its lip-sync: ${lips.done} of ${lips.total} files.` : `Lip-sync not made: ${lips.error}` }));
    }
    if (out.length && !job?.running) {
      const list = document.createElement('ul');
      list.className = 'nw-joined-out';
      for (const d of out.slice(0, 4)) {
        const li = document.createElement('li');
        li.textContent = beatOutSaid(d);
        list.append(li);
      }
      if (out.length > 4) list.append(Object.assign(document.createElement('li'), { textContent: `and ${out.length - 4} more` }));
      group.append(list);
    }
    const unfixed = out.length - fixable.length;
    const label = joined.built ? 'Rebuild' : 'Build';
    const go = workspaceButton(job?.running ? 'Building…' : label, rebuild,
      job?.running ? 'It is being built.' : readOnly() || (joined.built && !fixable.length && joined.listed ? 'Nothing Rebuild can mend is out of date.' : ''));
    group.append(go);
    if (unfixed) {
      const why = document.createElement('small');
      why.textContent = `${unfixed} beat${unfixed === 1 ? ' needs' : 's need'} a recording first: Record, then Rebuild.`;
      group.append(why);
    }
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
        line: [performerSaid(v, ctx.engineName), onScreenSaid(v, list)].filter(Boolean).join(' · '), warn: nobody,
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
    // who speaks, named in the captions, the subtitles and the transcript
    const labels = document.createElement('div');
    labels.className = 'nw-labels';
    labels.append(Object.assign(document.createElement('span'), { textContent: 'Name the speaker in captions' }),
      workspaceSegments('Name the speaker in captions', [[false, 'Off', readOnly()], [true, 'On', readOnly()]], config.narration?.labels === true,
        async (on) => {
          if (await save({ 'narration.labels': on ? true : null }, on ? 'captions name the speaker: Batchy: …' : 'captions say the words alone')) ctx.rerender();
        }));
    group.append(labels);
    // lines you say yourself, for this presentation only: never written into the deck
    if (ctx.setYourVoice) {
      const mine = document.createElement('div');
      mine.className = 'nw-yours';
      const said = ctx.yourVoice?.() ?? null;
      mine.append(Object.assign(document.createElement('span'), { textContent: 'Lines I say myself' }),
        workspaceSegments('Lines I say myself', [[null, 'None'], ...list.map((v) => [v.id, v.name])], said, (id) => {
          ctx.setYourVoice(id);
          toast(id ? 'the voice waits for → at your lines' : 'the voice says every line', TOAST.short);
          ctx.rerender();
        }),
        Object.assign(document.createElement('small'), { textContent: 'For this presentation only: the deck and its tracks are unchanged.' }));
      group.append(mine);
    }
    renderJoined(body);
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
    give,
    /** Is one voice's performer being chosen, which is all the view shows? */
    choosing: () => choosing != null,
    /** Does the deck have voices, so Who speaks is this view? */
    active: () => voices().length > 0,
    /** What Who speaks answers in the panel's header. */
    said: () => `${voices().length} voice${voices().length === 1 ? '' : 's'}`,
    reset() { choosing = null; adding = false; leaving = false; joined = null; clearTimeout(polling); },
    /** Forget what the server said of the joined track, so the next render asks again (a take was kept). */
    refresh() { joined = null; },
  };
}
