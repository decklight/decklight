// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The commit chip, the slide number with its clipped-slide badge, and the
// commit window (K): what changed, what to call it, one button.
//
// A section of editmode.js until it was cut along its banners.

import { clipReport, clipSentence } from './overflow.js';
import { commitChipParts, commitChipText, commitChipTone } from './devmode.js';
import { closeOnBackdrop, isImeKey, mountOverlay } from './overlay.js';
import { deckFetch } from './session.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { aiIcon } from './aiicon.js';
import { thinking } from './thinking.js';
import { TOAST } from './durations.js';

/**
 * The commit chip, the slide number and the commit window.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createCommitWindow(ctx) {
  const { debugLog, instance, overlays, printMode, root, toast } = ctx;
  // ── the commit chip and the commit window (SPEC PRESENTING) ─────────────────
  // The deck no longer commits itself on a clock; a snapshot does the saving
  // and this does the asking. The chip is a statement, not a modal: it never
  // takes the keyboard, and clicking it (or K) opens the window where the
  // message is written. It is also the ONE place the state of the work is
  // read: on screen, quietly, the whole time the deck differs from its last
  // commit (what changed, and the key), louder once the server asks.
  let commitNow = null;   // last {dirty, lines, sinceMs, nag, canWrite, messages}
  let commitChip = null;
  document.addEventListener('fullscreenchange', () => { paintCommitChip(); paintSlideNum(); });
  // The slide you are on, top right, while editing is on (PRESENTING): the
  // number an author needs the whole time the file is theirs to change, in
  // the theme's accent, above the commit chip. It goes with the lock and
  // with fullscreen, which is a rehearsal.
  //
  // A clipped slide says so ON that number (PRESENTING_EDITING): the guardrail
  // marks it `data-overflow` and warns in a console nobody editing by hand has
  // open, and the Check deck panel is a place you go, not a thing you see. So
  // the badge rides the number, follows the attribute wherever it changes (an
  // edit in place, a refresh, the watch's own re-check, a reload), and a click
  // opens Check deck on that slide's row.
  let slideNum = null;
  let checkOpen = null;   // set by the engine: Check deck…, on a row
  function paintSlideNum() {
    const show = ctx.editAvailable && !printMode && !document.fullscreenElement;
    root.classList.toggle('has-slide-num', show);
    if (!show) { slideNum?.remove(); slideNum = null; return; }
    if (!slideNum) {
      slideNum = document.createElement('div');
      slideNum.className = 'decklight-slide-num';
      const n = document.createElement('span');
      n.className = 'sn-n';
      n.setAttribute('aria-hidden', 'true');
      slideNum.appendChild(n);
      root.appendChild(slideNum);
    }
    const at = instance.state.slide;
    slideNum.querySelector('.sn-n').textContent = `${at} / ${instance.state.totalSlides}`;
    paintClipBadge(instance._sections?.[at - 1], at);
  }
  /** The badge on the number: there while the slide on stage is clipped, gone once it fits. */
  function paintClipBadge(sec, at) {
    let badge = slideNum.querySelector('.sn-clip');
    if (!sec?.hasAttribute('data-overflow')) { badge?.remove(); return; }
    if (!badge) {
      badge = document.createElement('button');
      badge.type = 'button';
      badge.className = 'sn-clip';
      badge.textContent = 'clipped';
      // the amount moves while the slide stays clipped (a line typed, a font
      // landing): read it again whenever somebody is about to read it
      const fresh = () => describeClip(badge);
      badge.addEventListener('pointerenter', fresh);
      badge.addEventListener('focus', fresh);
      badge.addEventListener('click', (e) => {
        e.stopPropagation();
        checkOpen?.({ rule: 'overflow', slide: Number(badge.dataset.slide) });
      });
      slideNum.appendChild(badge);
    }
    badge.dataset.slide = String(at);
    describeClip(badge);
  }
  function describeClip(badge) {
    const n = Number(badge.dataset.slide);
    const said = clipSentence(clipReport(instance._sections?.[n - 1])) || 'clipped: content runs past its box';
    badge.title = `${said}. Click for Check deck`;
    badge.setAttribute('aria-label', `slide ${n} is ${said}. Open Check deck`);
  }
  instance.on('slide', paintSlideNum);
  // The guardrail's mark, wherever it is set or lifted: one attribute,
  // watched under the deck, so nothing that changes a slide has to know
  // the badge exists. (A data-overflow toggle is rare: it changes only when
  // a slide starts or stops clipping.)
  if (!printMode && typeof MutationObserver === 'function') {
    new MutationObserver((records) => {
      if (!slideNum) return;
      const on = instance._sections?.[instance.state.slide - 1];
      if (records.some((r) => r.target === on)) paintClipBadge(on, instance.state.slide);
    }).observe(root, { attributes: true, attributeFilter: ['data-overflow'], subtree: true });
  }
  function paintCommitChip() {
    const text = commitChipText(commitNow);
    // fullscreen is a rehearsal: nothing about git belongs on that screen
    const show = !!text && !document.fullscreenElement;
    root.classList.toggle('has-commit-chip', show);
    if (!show) { commitChip?.remove(); commitChip = null; return; }
    if (!commitChip) {
      commitChip = document.createElement('div');
      commitChip.className = 'decklight-commit-chip';
      commitChip.setAttribute('role', 'status');
      commitChip.setAttribute('aria-live', 'polite');
      commitChip.tabIndex = 0;
      const open = () => openCommit();
      commitChip.addEventListener('click', open);
      commitChip.addEventListener('keydown', (e) => {
        if (isImeKey(e)) return;
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
      });
      root.appendChild(commitChip);
    }
    // the slide counts first, each in its colour, then the sentence
    const parts = commitChipParts(commitNow);
    commitChip.textContent = '⌥ ';
    for (const s of parts.slides) {
      const c = document.createElement('span');
      c.className = `cc-sl cc-sl-${s.kind}`;
      c.textContent = s.text;
      commitChip.append(c, ' ');
    }
    commitChip.append(parts.slides.length ? `· ${parts.text}` : parts.text);
    commitChip.setAttribute('aria-label', text);
    commitChip.dataset.tone = commitChipTone(commitNow);
    commitChip.title = 'what has changed since the last commit — click or K to commit it; the work is snapshotted either way';
  }
  /** Ask the server what is uncommitted, then paint. */
  async function refreshCommit() {
    // `editAvailable`, not a truthy base: '' IS the base for a deck served over
    // http, where every fetch is same-origin — the flag is what says whether a
    // server answered (see the note on editBase above).
    if (!ctx.editAvailable) return null;
    try {
      const r = await deckFetch(ctx.editBase + EDIT_ROUTES.getCommit.path);
      const j = await r.json();
      if (j?.ok) { commitNow = j; paintCommitChip(); return j; }
    } catch { /* the chip simply says nothing */ }
    return null;
  }

  /**
   * The commit window: what changed, what to call it, and one button.
   *
   * A real overlay rather than a prompt() because the message is the point —
   * it wants room, a second look, and the option of asking the agent for a
   * first draft. With `--commit-messages` on, that draft is fetched the moment
   * the window opens, so the common case is: press K, read the sentence, press
   * ⌘⏎. The box is EDITABLE the whole time; a generated subject is a proposal.
   */
  let commitEl = null;
  let commitAsking = false;
  function closeCommit() { commitEl?.remove(); commitEl = null; commitAsking = false; }
  async function openCommit({ draft = null } = {}) {
    if (commitEl) return closeCommit();
    if (!ctx.editAvailable) { toast(ctx.cannot('committing'), TOAST.normal); return; }
    const state = (await refreshCommit()) ?? commitNow;
    if (!state?.canWrite) { toast('this session is not committing — open the deck with --git', TOAST.normal); return; }
    overlays.opening();
    commitEl = document.createElement('div');
    commitEl.className = 'decklight-narr decklight-commit';
    commitEl.innerHTML = '<div class="narr-card" role="dialog" aria-label="Commit"></div>';
    closeOnBackdrop(commitEl, closeCommit);
    mountOverlay(root, commitEl, { initial: '.commit-message, textarea' });
    const card = commitEl.querySelector('.narr-card');
    const el = (tag, cls, text) => {
      const e = document.createElement(tag);
      if (cls) e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    };
    // real buttons, one size: the window's own Enter (which commits) never
    // hears a key pressed on one, so Enter on Tag tags and on Push pushes
    const button = (cls, text) => {
      const b = el('button', `cm-btn ${cls}`, text);
      b.type = 'button';
      b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); });
      return b;
    };
    // a section: its name on the left of a rule, then its rows
    const section = (cls, name) => {
      const sec = el('div', `cm-sec ${cls}`);
      sec.append(el('div', 'cm-label', name));
      return sec;
    };
    // a typing surface: the deck must not advance under it, but ⌥⌘K still
    // reaches the deck so the shortcut that opened the window closes it
    // Esc closes the window from inside a box too: the deck's key handler
    // never hears a key typed into a field, so a box that swallows Esc is a
    // window that cannot be closed from the keyboard where the caret is
    const typing = (box, onSubmit) => box.addEventListener('keydown', (e) => {
      if (isImeKey(e)) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCommit(); return; }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onSubmit(); }
      if ((e.metaKey || e.ctrlKey) && e.altKey && e.code === 'KeyK') return;   // the commit chord: the deck's, to close
      e.stopPropagation();
    });

    // Three steps, in the order they happen, each a labelled section with its
    // one button at the same right edge: commit the work, tag a commit,
    // push them. Commit is the only filled button; it is the window's point.
    // The window is named for the branch the work lands on: the sections
    // already say what each step is.
    const head = el('div', 'narr-head', state.push?.branch ? `git · ${state.push.branch}` : 'git');
    const what = el('div', 'cm-what');
    // the same work in slides, each count in its colour (painted below)
    const slidesEl = el('div', 'cm-slides');
    slidesEl.hidden = true;
    const input = el('textarea', 'narr-input cm-input');
    input.rows = 3;
    input.placeholder = 'what changed, in one line…';
    // The agent's proposal when it is several commits: one row each, the
    // subject editable, where it lands beside it. Hidden until there is one.
    const planEl = el('div', 'cm-plan');
    planEl.hidden = true;
    const row = el('div', 'cm-line cm-actions');
    // Asked of the agent installed on this machine, and only when pressed —
    // so the button says, before it is pressed, where the changes will go. The
    // agent is named because it is a real program with a real provider behind
    // it: most pass what they are given on to their service. With no agent,
    // or a session started with --no-commit-messages, the button says so
    // rather than offering what the server can only refuse, and the reason
    // (which does not fit on a button) goes on the hint line when pressed.
    const who = state.describer;
    const write = button('cm-write cm-quiet', '');
    // the AI sparkle, then the words: textContent would take the icon away
    const writeLabel = (text) => write.replaceChildren(aiIcon(), text);
    writeLabel(who ? 'write it for me' : state.subjectsOff ? 'write it for me — off' : 'write it for me — no agent');
    if (!who) write.classList.add('cm-off');
    if (who) {
      write.title = `Sends the deck's uncommitted changes to ${who.name} (${who.label}), the agent installed`
        + ' on this machine, which may pass them to its provider. It proposes one commit, or several when the changes are separate ideas.';
    }
    const single = button('cm-single cm-quiet', 'as one commit');
    single.hidden = true;
    single.title = 'set the proposed commits aside and write one message for all of it';
    const go = button('cm-go cm-primary', 'Commit');
    // the message's own tools sit on its label line, where they act
    const msgHead = el('div', 'cm-line cm-msg-head');
    const msgTools = el('span', 'cm-tools');
    msgTools.append(single, write);
    msgHead.append(el('span', 'cm-sub', 'message'), msgTools);
    row.append(el('span', 'cm-keys', '⌘⏎'), go);
    // what only exists while there is something to commit
    const body = el('div', 'cm-body');
    body.append(msgHead, input, planEl, row);
    const secCommit = section('cm-sec-commit', 'commit');
    secCommit.append(what, slidesEl, body);

    // Tag and push: what happens to the work once it is committed. Both read
    // the status route's `tags` and `push`, and both work with nothing to
    // commit — tagging what is there, pushing what is not on the remote yet.
    const tagRow = el('div', 'cm-line cm-tagrow');
    const tagInput = el('input', 'narr-input cm-tag');
    tagInput.type = 'text';
    tagInput.placeholder = 'tag the last commit, e.g. v1.0';
    tagInput.setAttribute('aria-label', 'Tag name');
    const tagGo = button('cm-tag-go', 'Tag');
    const tagsNow = el('span', 'cm-tags');
    tagRow.append(tagInput, tagGo);
    const secTag = section('cm-sec-tag', 'tag');
    secTag.append(tagRow, tagsNow);
    const pushRow = el('div', 'cm-line cm-pushrow');
    const pushWhat = el('span', 'cm-push-what');
    const pushGo = button('cm-push-go', 'Push');
    pushRow.append(pushWhat, pushGo);
    const secPush = section('cm-sec-push', 'push');
    secPush.append(pushRow);

    const hint = el('div', 'rec-hint', 'Esc closes · the work is snapshotted either way');
    card.append(head, secCommit, secTag, secPush, hint);

    let now = state;
    const paintWhat = () => {
      const dirty = !!now.dirty;
      body.hidden = !dirty;
      slidesEl.hidden = true;
      if (!dirty) { planEl.hidden = true; what.textContent = 'nothing to commit — the deck matches its last commit'; return; }
      const n = Number(now.lines) || 0;
      const mins = Math.floor((Number(now.sinceMs) || 0) / 60000);
      // WHICH files: the sidecar rides the deck's commits (REVIEW), and a
      // resolve the author pressed R for is "1 line in talk.review.jsonl",
      // not a line in a deck that did not change
      const files = Array.isArray(now.files) && now.files.length ? now.files : [now.deck || 'the deck'];
      const where = files.length === 1 ? files[0] : `${files.slice(0, -1).join(', ')} and ${files[files.length - 1]}`;
      what.textContent = `${n ? `${n} line${n === 1 ? '' : 's'}` : 'changes'} in ${where}`
        + (mins >= 1 ? `, ${mins >= 60 ? `${Math.floor(mins / 60)}h` : `${mins}m`} old` : '');
      // and in slides, each count in its colour: changed, added, removed —
      // all three, a zero dimmed, so the line reads the same way every time
      const sl = now.slides;
      if (sl && (sl.changed || sl.added || sl.removed)) {
        const total = sl.changed + sl.added + sl.removed;
        slidesEl.textContent = '';
        slidesEl.append(el('span', 'cm-sl-head', `${total === 1 ? '1 slide' : `${total} slides`}`));
        for (const k of ['changed', 'added', 'removed']) {
          const c = el('span', `cm-sl cm-sl-${k}`, `${sl[k]} ${k}`);
          if (!sl[k]) c.classList.add('cm-sl-zero');
          slidesEl.append(c);
        }
        slidesEl.hidden = false;
      }
    };
    const paintTagsAndPush = () => {
      const tags = Array.isArray(now.tags) ? now.tags : [];
      // with Push tags off (Settings…) a tag made here is not going anywhere
      // on Push, and the window says so rather than letting it look sent
      tagsNow.textContent = tags.length ? `on it: ${tags.join(', ')}${ctx.pushTagsOn() ? '' : ' · not pushed'}` : '';
      tagsNow.hidden = !tags.length;
      const p = now.push;
      const n = Number(p?.ahead) || 0;
      // nothing to send: no commit ahead, a branch already there, and no tag
      // that Push would carry — the button is off rather than a no-op
      const idle = !!p && !p.blocked && !n && p.state !== 'no-upstream' && !(tags.length && ctx.pushTagsOn());
      pushGo.classList.toggle('cm-off', !p || !!p.blocked);
      pushGo.disabled = idle;
      if (!p) { pushWhat.textContent = 'git cannot say where this branch stands'; return; }
      if (p.blocked) { pushWhat.textContent = p.blocked; return; }
      const commits = `${n} commit${n === 1 ? '' : 's'}`;
      pushWhat.textContent = p.state === 'no-upstream'
        ? `${p.branch} is not on ${p.remote} yet${n ? ` · ↑${commits}` : ''}`
        : n ? `↑${commits} not on ${p.upstream}` : `up to date with ${p.upstream}`;
    };
    paintWhat();
    paintTagsAndPush();
    setTimeout(() => (now.dirty ? input : tagInput).focus(), 0);

    // The agent's draft. Never overwrites what you have already typed: it is a
    // proposal, and a proposal that eats your sentence is not one. While it is
    // being written the box says so where the subject will land, and the
    // button with it — moving, so a slow agent never reads as a stuck window.
    const placeholder = input.placeholder;
    const HINT = hint.textContent;
    const say = (text) => { hint.textContent = text; hint.classList.add('cm-why'); };
    // the commands in it are set as unbreakable runs: a flag split at its
    // hyphen across two lines is a command nobody can copy
    const explainWhyNot = () => {
      hint.textContent = '';
      const cmd = (t) => { const c = document.createElement('span'); c.className = 'cm-cmd'; c.textContent = t; return c; };
      if (state.subjectsOff) {
        hint.append('this session was started with ', cmd('--no-commit-messages'), ' — restart without it to have one written');
      } else {
        hint.append('no agent is installed on this machine to write one — ', cmd('decklight doctor'), ' lists the ones it can use');
      }
      hint.classList.add('cm-why');
    };
    let plan = null;   // { base, commits: [{ subject, units, take }], units } while several are proposed
    // the button says how many of the proposed commits a press makes: all of
    // them, some of them (an unticked one stays uncommitted), or none
    const planLabel = (p) => {
      const n = p.commits.length;
      const k = p.commits.filter((c) => c.take).length;
      return k === n ? (n === 1 ? 'Commit' : `Commit all ${n}`) : k ? `Commit ${k} of ${n}` : 'Commit';
    };
    const paintGo = () => {
      go.textContent = plan ? planLabel(plan) : 'Commit';
      go.disabled = !!plan && !plan.commits.some((c) => c.take);
    };
    // where a commit lands: its units' slides as one run ("slides 5-6"),
    // and any file that is not a slide (the sidecar) by its name
    const unitsWhere = (ids) => {
      const byId = new Map((plan?.units ?? []).map((u) => [u.id, u]));
      const units = ids.map((id) => byId.get(id)).filter(Boolean);
      const slides = [...new Set(units.flatMap((u) => u.slides ?? []))].sort((a, b) => a - b);
      const other = [...new Set(units.filter((u) => !u.slides?.length).map((u) => u.where).filter(Boolean))];
      const run = slides.every((n, i) => i === 0 || n === slides[i - 1] + 1);
      const said = !slides.length ? [] : slides.length === 1 ? [`slide ${slides[0]}`]
        : [run ? `slides ${slides[0]}-${slides[slides.length - 1]}` : `slides ${slides.join(', ')}`];
      return [...said, ...other].join(' · ');
    };
    const showPlan = (p) => {
      plan = p;
      planEl.textContent = '';
      planEl.hidden = !p;
      input.hidden = !!p;
      single.hidden = !p;
      if (!p) { paintGo(); return; }
      p.commits.forEach((c, i) => {
        const line = el('div', 'cm-plan-row');
        // ticked: this one is made now; unticked: it stays uncommitted, and
        // the window offers it again once the others have landed
        if (c.take === undefined) c.take = true;
        const pick = el('input', 'cm-plan-take');
        pick.type = 'checkbox';
        pick.checked = c.take;
        pick.title = 'commit this one now — untick it to leave it uncommitted';
        pick.setAttribute('aria-label', `Include commit ${i + 1}`);
        pick.addEventListener('change', () => {
          c.take = pick.checked;
          line.classList.toggle('cm-plan-off', !c.take);
          paintGo();
        });
        line.classList.toggle('cm-plan-off', !c.take);
        const box = el('input', 'narr-input cm-plan-subject');
        box.type = 'text';
        box.value = c.subject;
        box.placeholder = 'what this commit changed…';
        box.setAttribute('aria-label', `Commit ${i + 1} of ${p.commits.length}`);
        box.addEventListener('input', () => { c.subject = box.value; });
        typing(box, () => commit());
        line.append(pick, el('span', 'cm-plan-n', String(i + 1)), box, el('span', 'cm-plan-where', unitsWhere(c.units)));
        planEl.append(line);
      });
      paintGo();
      setTimeout(() => planEl.querySelector('input')?.focus(), 0);
    };
    // "one commit": the proposal set aside, its first subject offered in the box
    single.addEventListener('click', () => {
      const first = plan?.commits?.[0]?.subject ?? '';
      showPlan(null);
      if (first && !input.value.trim()) input.value = first;
      input.focus();
    });
    const ask = async () => {
      if (!who) { explainWhyNot(); return; }
      if (commitAsking) return;
      hint.textContent = HINT;
      hint.classList.remove('cm-why');
      commitAsking = true;
      write.classList.add('cm-thinking');
      const stop = thinking((text) => {
        write.textContent = text;
        input.placeholder = text;
      });
      try {
        const asked = await ctx.withFolderTrust(() => deckFetch(ctx.editBase + EDIT_ROUTES.postCommitPlan.path, { method: 'POST' }));
        if (!asked) throw new Error('no agent runs in this folder until you say yes');
        let { res: r, j } = asked;
        // a first commit cannot be cut against nothing: it is one subject
        if (j?.code === 'FIRST') {
          ({ res: r, j } = (await ctx.withFolderTrust(() => deckFetch(ctx.editBase + EDIT_ROUTES.postCommitSubject.path, { method: 'POST' })))
            ?? { res: r, j: { ok: false, error: 'no agent runs in this folder until you say yes' } });
          if (j?.ok) j = { ok: true, commits: j.subject ? [{ subject: j.subject, units: [] }] : [] };
        }
        if (!j?.ok) throw new Error(j?.error || `HTTP ${r.status}`);
        if (!commitEl) return;
        const commits = Array.isArray(j.commits) ? j.commits : [];
        if (j.unread) debugLog('git', `couldn't read the agent's answer: ${JSON.stringify(String(j.answer ?? ''))}`);
        if (commits.length > 1) {
          showPlan({ base: j.base, units: j.units ?? [], commits: commits.map((c) => ({ subject: String(c.subject ?? ''), units: c.units ?? [] })) });
          writeLabel('write it again');
        } else {
          showPlan(null);
          const subject = commits[0]?.subject;
          if (subject && !input.value.trim()) input.value = subject;
          // "nothing to say" is for a tree with nothing to describe; an answer
          // the server could not read says so (#908)
          if (subject) writeLabel('write it again'); else write.textContent = j.unread ? "couldn't read the agent's answer" : 'nothing to say about it';
        }
      } catch (e) {
        // the whole sentence, where there is room for it — a reason cut at forty
        // characters on a button is a reason nobody can act on
        if (commitEl) {
          write.textContent = "couldn't write one";
          say(String(e.message || e));
        }
      } finally {
        stop();
        write.classList.remove('cm-thinking');
        input.placeholder = placeholder;
        commitAsking = false;
      }
    };
    write.addEventListener('click', ask);
    // a reviewed fix drafted its own message (#907): offered, editable, not committed
    if (draft && state.dirty) { input.value = draft; input.rows = Math.min(8, Math.max(3, draft.split('\n').length)); }
    else if (state.messages && who && state.dirty) ask();   // drafted on open only with --commit-messages

    // After a commit the window stays when there is somewhere to push it —
    // commit, then push, is one visit — and closes when there is not.
    // A commit that left work out (unticked rows) keeps the window too, with
    // those rows offered again, re-cut against the new HEAD by the server.
    const landed = (j, text) => {
      commitNow = { ...j, nag: false };
      paintCommitChip();
      toast(text, TOAST.short);
      const more = !!j.dirty;
      if (!more && (!j.push || j.push.blocked)) { closeCommit(); return; }
      now = { ...now, ...j, dirty: more };
      input.value = '';
      paintWhat();
      showPlan(j.left ? { base: j.left.base, units: j.left.units ?? [], commits: j.left.commits.map((c) => ({ subject: String(c.subject ?? ''), units: c.units ?? [] })) } : null);
      if (more && !j.left) writeLabel('write it again');
      what.textContent = more ? `${text} · the rest is still uncommitted` : text;
      paintTagsAndPush();
      setTimeout(() => (more ? (planEl.querySelector('.cm-plan-subject') ?? input) : pushGo).focus(), 0);
    };
    const commit = async () => {
      if (!now.dirty) return;
      const several = plan;
      const message = input.value.trim();
      const taking = several ? several.commits.filter((c) => c.take) : [];
      if (several && !taking.length) return;
      if (several ? taking.some((c) => !c.subject.trim()) : !message) {
        (several ? [...planEl.querySelectorAll('.cm-plan-row:not(.cm-plan-off) .cm-plan-subject')].find((b) => !b.value.trim()) : input)?.focus();
        return;
      }
      go.textContent = 'committing…';
      try {
        const r = several
          ? await deckFetch(ctx.editBase + EDIT_ROUTES.postCommitSplit.path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ base: several.base, commits: several.commits.map((c) => ({ message: c.subject.trim(), units: c.units, skip: !c.take })) }),
          })
          : await deckFetch(ctx.editBase + EDIT_ROUTES.postCommit.path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ message }),
          });
        const j = await r.json();
        if (!j?.ok) {
          // the work moved while the agent was thinking: its plan is for other work
          if (j?.code === 'STALE') { showPlan(null); writeLabel('write it again'); }
          throw new Error(j?.error || `HTTP ${r.status}`);
        }
        if (!j.committed) { closeCommit(); toast('nothing to commit', TOAST.short); return; }
        debugLog('git', several ? `commit: ${j.count} commits` : `commit: ${j.subject}`);
        landed(j, several && j.count > 1 ? `committed ${j.count} — "${j.subjects[0]}" and ${j.count - 1} more` : `committed — "${j.subject}"`);
      } catch (e) {
        paintGo();
        say(`couldn't commit — ${String(e.message || e)}`);
      }
    };
    go.addEventListener('click', commit);
    typing(input, commit);

    const tag = async () => {
      const name = tagInput.value.trim();
      if (!name) { tagInput.focus(); return; }
      tagGo.textContent = 'tagging…';
      try {
        const r = await deckFetch(ctx.editBase + EDIT_ROUTES.postCommitTag.path, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }),
        });
        const j = await r.json();
        if (!j?.ok) throw new Error(j?.error || `HTTP ${r.status}`);
        now = { ...now, tags: j.tags, push: j.push };
        tagInput.value = '';
        paintTagsAndPush();
        toast(`tagged ${j.tag} — Push sends it with the branch`, TOAST.short);
        debugLog('git', `tag: ${j.tag}`);
      } catch (e) {
        say(`couldn't tag — ${String(e.message || e)}`);
      } finally { tagGo.textContent = 'Tag'; }
    };
    tagGo.addEventListener('click', tag);
    tagInput.addEventListener('keydown', (e) => {
      if (isImeKey(e)) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCommit(); return; }
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); tag(); return; }
      if ((e.metaKey || e.ctrlKey) && e.altKey && e.code === 'KeyK') return;   // the commit chord: the deck's, to close
      e.stopPropagation();
    });

    let pushingNow = false;
    const push = async () => {
      if (pushingNow) return;
      if (!now.push || now.push.blocked) { if (now.push?.blocked) say(now.push.blocked); return; }
      pushingNow = true;
      const stop = thinking((text) => { pushGo.textContent = text; }, { label: 'pushing' });
      try {
        const r = await deckFetch(ctx.editBase + EDIT_ROUTES.postCommitPush.path, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ tags: ctx.pushTagsOn() }),
        });
        const j = await r.json();
        if (!j?.ok) throw new Error(j?.error || `HTTP ${r.status}`);
        now = { ...now, tags: j.tags, push: j.push };
        paintTagsAndPush();
        toast(`pushed ${j.branch} to ${j.remote}${j.pushedTags === false ? ' · tags kept here' : ''}`, TOAST.short);
        debugLog('git', `push: ${j.branch} → ${j.remote}`);
      } catch (e) {
        say(`couldn't push — ${String(e.message || e)}`);
      } finally {
        stop();
        pushGo.textContent = 'Push';
        pushingNow = false;
      }
    };
    pushGo.addEventListener('click', push);

    overlaysCommit ??= overlays.register({
      isOpen: () => !!commitEl,
      close: closeCommit,
      keydown(e) {
        if (e.key === 'Escape') { closeCommit(); return true; }
        if (/^(input|textarea|button)$/i.test(e.target?.tagName ?? '')) return false;
        if (e.key === 'Enter') {
          const b = commitEl?.querySelector('.cm-go');
          if (b && !b.closest('[hidden]')) b.click();
          return true;
        }
        if (e.key === 'k' || e.key === 'K') { closeCommit(); return true; }
        return false;
      },
    });
  }
  let overlaysCommit = null;
  return {
    get commitNow() { return commitNow; }, set commitNow(v) { commitNow = v; },
    get checkOpen() { return checkOpen; }, set checkOpen(v) { checkOpen = v; },
    paintSlideNum,
    paintCommitChip,
    closeCommit,
    openCommit,
  };
}
