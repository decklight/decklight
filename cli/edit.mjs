#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The live-editing deck server behind `decklight <deck>` (SPEC PRESENTING
// write mode). Not a command of its own anymore — the dispatcher refuses
// `edit` out loud — `open` spawns this module directly:
//
//   node cli/edit.mjs <deck.html> [--port 8788] [--git | --no-git]
//                     [--commit-every <seconds>] [--agent <name>] [--commit-messages]
//
// It binds 127.0.0.1 and nothing else. The phone remote used to be here behind
// `--remote`, which meant a clicker cost you an editing server on the LAN;
// `decklight <deck.html> --no-trust --remote` hosts it now, with no edit surface to widen
// (NO_TRUST#REMOTE). Both flags are refused out loud rather than ignored.
//
// Serves the current working directory over localhost (so decks that
// reference ../dist and ../themes just work), watches the deck file, and:
//
//   GET  /deck/ping            → { ok, deck, undo, redo, git, agents, agentBusy, wizards } for the deck's own page;
//                                { ok, name, session: false } for anyone else (a deck opened from disk, a second decklight)
//   GET  /deck/events          → SSE; `reload` on deck change, `agent` job status
//
// Every route below asks for the session token the deck page was served with
// (session.mjs; the gate is serve.mjs `gateRequest`, SPEC PRESENTING_EDITING).
//
//   POST /deck/edit/slide/notes           → { slide, text }           rewrite that slide's notes
//   POST /deck/edit/timings         → { timings: [{ slide, seconds }] }  rehearsed times onto the sections
//   POST /deck/edit/slide/layout          → { slide, layout }         write data-layout to the file
//   POST /deck/edit/slide/hidden          → { slide, hidden }         data-hidden on or off (HIDDEN_SLIDES)
//   POST /deck/edit/slide/face            → { slides, face }          data-face on each slide (FACE_LAYOUT)
//   POST /deck/edit/export          → { kind }   write the deck out as a file (the palette's hand-over rows)
//   POST /deck/edit/export/stop     → stop that export part-way: its children killed, nothing half-written left
//   GET  /deck/edit/publish/plan    → where publishing would put this deck, without putting it there
//   POST /deck/edit/publish         → bundle the deck and push it (the palette's Publish row)
//   GET  /deck/edit/export/estimate → ?kind=bundle&theme=  how big that file would be, before it is written
//   GET  /deck/edit/export/video-name → filename stem and chapter suffixes for the video card
//   GET  /deck/edit/element/source  → ?slide=&index=            an element's outerHTML, fresh from the file
//   POST /deck/edit/element/remove  → { slide, index }          delete that element
//   POST /deck/edit/element/content → { slide, index, html }    replace its outerHTML
//   POST /deck/edit/element/effect  → { slide, index, effect }  write data-build (null strips it)
//   POST /deck/edit/element/move    → { slide, index, to, path?, tag? }  move it (or a node inside it) to place `to`
//   POST /deck/edit/element/order   → { slide, index, path, tag, to, groups? }  a diagram's node to the front, forward, backward or back
//   POST /deck/edit/element/group   → { slide, index, op, paths? | path, tag }  a diagram's shapes grouped, a group taken apart, a <g> marked
//   POST /deck/edit/element/canvas  → { slide, index, path, viewBox, width?, height? }  a diagram's canvas: more room, or less
//   POST /deck/edit/element/duplicate → { slide, index, path?, tag? }  a copy of it (or of a node inside it) right after it
//   POST /deck/edit/element/picture → { slide, index, path?, width?, alt?, src?, caption? }  one picture's size, alt, file or caption
//   POST /deck/edit/element/options → { slide, index, path?, tag, set }  a code block's language, line numbers, fit, line steps
//   POST /deck/edit/element/turn    → { slide, index, path, tag, op, value? }  a conversation's turn: its role, its kind, one added after, one removed
//   POST /deck/edit/slide/background → { slide, src | null, take? }  the slide's background picture, or a picture made it
//   POST /deck/edit/undo            → step the deck file back through the edit history
//   POST /deck/edit/redo            → step it forward again
//   GET  /deck/edit/steps           → { steps, base } every step of that history, newest first, for the History panel
//   GET  /deck/edit/steps/at?id=    → the deck as that step left it, as a page (`base`: before them all)
//   GET  /deck/edit/steps/changes?id= → the slides that step changed, added and removed
//   POST /deck/edit/undo/to         → { id }  undo or redo as far as that step is
//   POST /deck/edit/agent           → { prompt, agent?, slide?, offer?, place? } one-shot AI agent edit, the skill offered first
//   GET  /deck/edit/candidate       → the quick fix held for review (#907): its changes, slide by slide
//   GET  /deck/edit/candidate/at    → ?id=&side=before|after  either side of it, as a page
//   POST /deck/edit/candidate/apply → { id, take, rejected }  the approved slides, one undo entry
//   POST /deck/edit/candidate/adjust → { id, key, comment }   one slide of it back to the agent
//   POST /deck/edit/candidate/discard → { id }  drop it; the deck was never touched
//   POST /deck/edit/agent/stop      → stop the agent job in flight: that edit, an enhancement or a review
//   POST /deck/edit/enhance         → { slides: [n…]|'all', agent?, kind? } audio tags ('tags'), written for the ear ('spoken') or matched to the slide ('match-slide'), held for review
//   POST /deck/edit/rewrite         → { slides: [n…]|'all', tool, instruction?, agent? } the slide's own text: tighten, typos, match, custom (cli/rewrite.mjs), held for review
//   POST /deck/edit/review          → { agent? } the agent reads the deck, read-only, for Check deck…'s agent review (writes nothing)
//   GET  /deck/edit/review          → the last review's findings that still hold, each with the prompt that fixes it
//   POST /deck/edit/shutdown        → final autocommit, then exit — same as Ctrl-C, so a
//                                port conflict can take over an old session cleanly
//
// Every mutation goes through ONE undo history — snapshots of the whole
// file, held in memory, capped. Undo/redo is deliberately independent of
// git: git commits (below) are the durable record, the history is the
// second-to-second "that ring entry was worse" loop, and neither consumes
// the other. An agent run snapshots before it starts, so Z takes an
// agent's edit back exactly like the player's own.
//
// Git: with --git (or when the deck already sits in a repository and
// --no-git wasn't passed) the server snapshots the deck silently on
// refs/decklight/wip and commits it when you say so (K) — an agent's own
// edit commits itself; --git-mode timer keeps the old commit-every-N-seconds
// cadence with a final commit on Ctrl-C. --git also creates the repository when none
// exists — seeded with a starter .gitignore (createRepo, below).
// `decklight <deck>` asks interactively before passing --git down.

import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { checkEditRouteHandlers, editBodyProblem } from './edit-route-contract.mjs';
import { createServer } from 'node:http';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
// Every write of the DECK goes through this rather than writeFileSync: the
// edit server rewrites the whole file on every small edit, and a truncate
// that is interrupted leaves a prefix of a talk where the talk was.
import { writeFileAtomic } from '../tools/atomic-write.mjs';
import { placeFaceAtBeat } from '../shared/face-layout.mjs';
import { LINE_DASHES, SHAPES, SHAPE_LABELS, shapeGeometry, shapeBox } from '../shared/diagram-shapes.mjs';
import { resolve, dirname, sep, basename } from 'node:path';
import { VIDEO_FORMATS, VIDEO_QUALITIES, VIDEO_SUBTITLES, VIDEO_FACE, VIDEO_RENDER_MODES, valuesOf } from '../shared/video-options.mjs';
import { execFileSync } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { applyModelFlags, preferredAgent } from './agents.mjs';
import { exitWhenOrphaned } from './supervise.mjs';
import { checkAfterStartup, printBanner, sayStartupChecks } from './edit-banner.mjs';
import { createGitCadence } from './edit-cadence.mjs';
import { createAgentRunner, registerAgentRoutes } from './edit-agents.mjs';
import { createReviewOwner, registerReviewOwnerRoutes } from './edit-review.mjs';
import { createLiveReload } from './edit-reload.mjs';
import { createPhoneAndUpstream, registerUpstreamRoutes, watchUpstream } from './edit-remote.mjs';
import { createCatalogs, registerWizardRoutes } from './edit-catalogs.mjs';
import { createBridges, registerBridgeRoutes } from './edit-bridges.mjs';
import { createLockAndUndo, registerLockRoutes } from './edit-lock.mjs';
import { createVoiceFollow } from './edit-follow.mjs';
import { createRecordings, registerRecordingRoutes } from './edit-recordings.mjs';
import { createIPhoneRecorder } from './iphone-recorder.mjs';
import { recordingPreview } from './recording-preview.mjs';

import { argReader, firstPositional, isMain, parsePort, badPort } from '../tools/args.mjs';
import { runMain } from './util.mjs';
import { outsideEdit } from './outside-edit.mjs';

// The flags that take a value, so the deck can be found past them. `--git-mode`
// was missing, so `edit.mjs --git-mode agent deck.html` refused a deck called
// "agent". (`decklight <deck>` builds this argv itself and was never affected.)
const VALUE_FLAGS = ['--port', '--commit-every', '--agent', '--agent-model', '--agent-ask-model', '--git-mode', '--tts-port', '--lipsync-port',
  '--host', '--root', '--branch', '--into', '--upstream-every'];
import { NOTES_ASIDE, locateSlide, sectionCloseIndex, sectionChildRanges, elementChildRanges, splitOpenTag, carriedChild, readAttrs } from '../tools/deck-html.mjs';
import { splitColumns, insertBlock } from '../tools/starters.mjs';
import { sanitizePasted } from './paste.mjs';
import { attributeEntry } from '../shared/vocabulary.mjs';
import {
  stale, checkPath, locateElement, nodeAt, openElement, attrList, attrOf, withAttr, withStyle, decodeText, withoutNodes,
} from './edit-address.mjs';
import { canonMarks, writtenMarks, CLICK_MARK } from '../shared/sentences.mjs';
import { typedVoice } from '../shared/voice-marks.mjs';
import { CODE_LANGUAGES, languageOf, lineCount, linesError } from '../shared/code-options.mjs';
import { webAddress } from '../tools/starters.mjs';
import { TURN_KINDS, ROLE_WORD, nextTurnRole, callName } from '../shared/conversation.mjs';
import { configBlock, hasEmbeddedRuntime, linkRuntime } from './runtime-link.mjs';
import { linkReferences } from './deck-refs.mjs';
// The routes that rewrite a slide, which took three of editMain's bindings and
// nothing else with them. The import back — edit-slides reaches here for the
// pure transforms — is a deliberate static cycle and not a dynamic one: this
// module ends in a top-level `await` (the isMain boot below), so a
// `await import('./edit-slides.mjs')` from inside editMain would wait on an
// evaluation that is waiting on IT, and the server would never come up.
// A static cycle has no such moment: both bodies are function declarations,
// hoisted before either runs, and nothing is read until a request arrives.
import { registerSlideRoutes, relativeSrc } from './edit-slides.mjs';
// The route groups split out after it, imported the same way and for the same
// reason: the deck's look (themes, design systems, fonts), and handing the
// deck over (export, publish, the inspector's read), and git (the commit
// window, the deck's history, restore).
import { registerLookRoutes } from './edit-look.mjs';
import { registerHandoverRoutes } from './edit-handover.mjs';
import { badRequest, editError } from './edit-errors.mjs';
import { createGitQueue } from './edit-jobs.mjs';
import { registerGitRoutes } from './edit-git.mjs';
import { registerOpenRoutes } from './edit-open.mjs';
import { registerFixReviewRoutes } from './fix-review.mjs';
// the boot-call locator audit and upgrade share — three commands, one answer
// about which <script> is the init call
import { classifyScripts, auditDeck, formatLabel, stripUnaccounted } from './audit.mjs';
// The no-trust mode's own ingredients (PRESENTING): the signature beside a
// deck, the .decklight container, the presenter's chrome, the upstream of a
// clone, and the phone remote. None of them writes.
import { randomBytes } from 'node:crypto';
import { verifyFile, verifyBytes, formatSignature, isVerified, UNSIGNED, TAMPERED, VERIFIED } from './sign.mjs';
import { isContainer, readContainer, formatManifest } from './deckfile.mjs';
import { loadLibrary, injectChrome } from './plugin.mjs';
import { takeSession, withSessionMeta, writeRunFile, removeRunFile } from './session.mjs';
import { readBody } from '../tools/bridge.mjs';
import { escapeHtml, staticFiles, listenTakingOverIfNeeded, gateRequest, lanAddress, isOwnOrigin, CSP } from './serve.mjs';
import { parseSteps, STEP_NAME_MAX } from '../shared/steps.mjs';
import { registerTranslateRoutes, structureRefusal, newlyBehind } from './edit-translate.mjs';

// The `/deck/edit/*` surface answers loopback only — but "loopback" is the wrong
// boundary for the threat (#222). The dangerous caller is not off-machine: it
// is the user's own browser, where any open tab can `fetch()` this port. Binding
// 127.0.0.1 does nothing about that, and a wildcard `access-control-allow-origin`
// actively invites it. So every request passes `gateRequest` (serve.mjs)
// before a handler is chosen: its `Host`, its `Origin`, and the per-run session
// token the deck page was served with (session.mjs). Nothing here grants CORS
// but the ping of a deck opened from disk, which learns only that a server is
// running (SPEC PRESENTING_EDITING).

// ── remote access & static serving: extracted to serve.mjs / remote.mjs ────
// (NO_TRUST in MARKETPLACE.md: `decklight <deck> --no-trust` reuses the same core
// with the /deck/edit/* routes ABSENT, not merely refused.) Re-exported here so
// existing importers — the tests, init.mjs — and SPEC citations keep working.
export { isLoopback, lanAddress, escapeHtml } from './serve.mjs';

/**
 * Click-separated plain text → the aside's inner HTML: one <p> per paragraph
 * — a blank line apart, as the author wrote them; saving never merges them —
 * and a `<p>[click]</p>` between beats. Every marker spelling is read
 * (`[click]`, `<click>`, `⟨CLICK⟩`…) and each is written back the one way
 * decklight writes them, in square brackets. A paragraph typed `@voice:` is
 * written as that voice's, `<p data-voice="voice">` (SPEC DIALOGUE).
 */
export function notesTextToAside(text) {
  const ps = [];
  canonMarks(text).split(CLICK_MARK).forEach((seg, i) => {
    if (i > 0) ps.push('<p>[click]</p>');
    for (const para of writtenMarks(seg).split(/\n[ \t]*\n/)) {
      const p = para.replace(/\s+/g, ' ').trim();
      if (!p) continue;
      const { voice, text: words } = typedVoice(p);
      ps.push(voice ? `<p data-voice="${voice}">${escapeHtml(words)}</p>` : `<p>${escapeHtml(words)}</p>`);
    }
  });
  return ps.join('\n        ');
}

function insertSlideAside(seg, aside) {
  const at = sectionCloseIndex(seg);
  return at < 0 ? seg : seg.slice(0, at) + '  ' + aside + '\n    ' + seg.slice(at);
}

/** Replace (or insert) slide N's <aside class="notes"> in the deck html. */
export function setSlideNotes(html, slide, asideInner) {
  const { parts, idx } = locateSlide(html, slide);
  const aside = `<aside class="notes">\n        ${asideInner}\n      </aside>`;
  const seg = parts[idx];
  parts[idx] = NOTES_ASIDE.test(seg)
    // FUNCTION replacers: the notes are the author's text, and a string
    // replacement would read `$1`, `$&`, `` $` `` and `$'` in it as patterns —
    // "$1M" spliced the slide's whole old notes in where it was typed (#646)
    ? seg.replace(NOTES_ASIDE, () => aside)
    : insertSlideAside(seg, aside);
  return parts.join('');
}

/**
 * A slide's sources as the aside's inner HTML (`SLIDE_SOURCES`), or `null`
 * when there is nothing left to write.
 *
 * Link hrefs are restricted to the schemes a reference can honestly be:
 * `javascript:` and `data:` are executable, and this aside travels — a slide
 * taken from a marketplace template carries its sources into your deck, so an
 * editor that will write an executable link is an editor that will eventually
 * write somebody else's.
 */
export function sourcesToAside({ facts = [], links = [] } = {}, dropped = []) {
  const clean = (u) => (/^(https?:|mailto:|#|\/|\.{0,2}\/)/i.test(String(u).trim()) ? String(u).trim() : null);
  const pairs = facts.filter(([k, v]) => String(k).trim() && String(v).trim());
  const refs = links.filter((l) => {
    if (!String(l?.title ?? '').trim()) return false;
    if (clean(l?.href)) return true;
    // a link that will not be written is a link the author has to hear about:
    // an empty row is just an empty row, a rejected scheme is a decision
    if (String(l?.href ?? '').trim()) dropped.push(String(l.href).trim());
    return false;
  });
  if (!pairs.length && !refs.length) return null;
  const dl = pairs.length
    ? `<dl>${pairs.map(([k, v]) => `<dt>${escapeHtml(k.trim())}</dt><dd>${escapeHtml(v.trim())}</dd>`).join('')}</dl>`
    : '';
  const ul = refs.length
    ? ['<ul>', ...refs.map((l) => `          <li><a href="${escapeHtml(clean(l.href))}">${escapeHtml(String(l.title).trim())}</a>`
      + `${String(l.note ?? '').trim() ? ` — ${escapeHtml(String(l.note).trim())}` : ''}</li>`), '        </ul>'].join('\n')
    : '';
  return [dl, ul].filter(Boolean).join('\n        ');
}

/** Replace, insert, or remove slide N's `<aside class="sources">`. */
export function setSlideSources(html, slide, asideInner) {
  const { parts, idx } = locateSlide(html, slide);
  const seg = parts[idx];
  const existing = /\n?\s*<aside class="sources">[\s\S]*?<\/aside>/;
  if (!asideInner) {
    parts[idx] = seg.replace(existing, '');
    return parts.join('');
  }
  const aside = `<aside class="sources">\n        ${asideInner}\n      </aside>`;
  parts[idx] = existing.test(seg)
    ? seg.replace(existing, () => `\n      ${aside}`)   // the author's text: never a replacement pattern (#646)
    : insertSlideAside(seg, aside);
  return parts.join('');
}

// the same ring the player cycles — the file is the source of truth now
/**
 * Is this deck already one file — nothing left for the bundler to flatten?
 *
 * `decklight bundle` asks exactly this and refuses when the answer is yes, so
 * the publish route asks it FIRST and passes `--no-bundle` rather than handing
 * a presenter a refusal about a flag. An init-scaffolded deck is this case,
 * which makes it the common one rather than the corner.
 */
export const alreadyOneFile = (html) =>
  !/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'][^"']*themes\/[\w-]+\.css["']/i.test(html)
  && /<style\b[^>]*\bdata-theme\b/i.test(html)
  // an imported deck with a derived theme embeds that theme and nothing else
  // (#520): the runtime is still to be bundled in
  && hasEmbeddedRuntime(html);

/**
 * The files the palette's hand-over rows can ask for (PRESENTING). Each is one
 * of decklight's own commands, named the way the deck names it to the presenter
 * — `what` IS the wording in the toast, so the row, the terminal line and the
 * message log all say the same words.
 */
export const EXPORT_KINDS = {
  pptx: { what: 'PowerPoint', variant: null },
  pdf: { what: 'PDF', variant: '' },
  'pdf-notes': { what: 'PDF with notes', variant: 'notes' },
  'pdf-handout': { what: 'PDF handout', variant: 'handout' },
  video: { what: 'video', variant: null },
  // the self-contained file `decklight bundle` writes — every marked theme in
  // it, opening on the theme on screen
  bundle: { what: 'one file', variant: null },
};

/**
 * The preview frame's failure, as a page rather than as a bare line of text.
 *
 * This frame is 700px of dark chrome inside the history dialog, and a
 * plain-text body rendered in it reads as a black rectangle — which is how
 * #508 looked to everyone who hit it. Styled here, in the server's own words,
 * so the panel needs no failure branch of its own: whatever went wrong is
 * legible in the place somebody is already looking.
 */
export function previewError(why) {
  return `<!doctype html><meta charset="utf-8"><title>preview unavailable</title>
<style>
  :root { color-scheme: dark light; }
  body { margin: 0; display: grid; place-items: center; min-height: 100vh;
    background: #16181d; color: #e8eaee; font: 14px/1.6 system-ui, sans-serif; }
  .box { max-width: 34em; padding: 24px; text-align: center; }
  h1 { margin: 0 0 6px; font-size: 15px; font-weight: 600; }
  p { margin: 0; opacity: .7; }
</style>
<div class="box"><h1>this version could not be previewed</h1><p>${escapeHtml(why)}</p></div>
`;
}

/**
 * What is wrong with a video export request, or null. Every field comes from a
 * page, so every one is checked before anything runs.
 *
 * - `slides` is the command's own `--slides` spelling; `format`, `quality` and
 *   `subtitles` its `--format`, `--quality` and `--subtitles`; `face: 'off'`
 *   its `--no-face`; `character` its `--character` (who is on screen in the
 *   deck, which a fresh browser cannot see).
 * - The voice is ONE of three: `narration` names a recorded folder (inside the
 *   deck's directory, holding a manifest or whole-slide audio — a render that cannot find its audio
 *   should refuse, not come out silent); `synthesize` asks for the live voice
 *   to be voiced into a folder first; `silent` is silence by name. None of them
 *   is the command's own default: a `voiceover/` beside the deck if there is one.
 * - A synthesized voice never lands on a take somebody recorded. A folder that
 *   already holds audio is refreshed only when its manifest says it was this
 *   engine and this voice; anything else — a manifest for another voice, or
 *   audio with no manifest at all, which is what your own voice leaves — refuses.
 */
export function videoExportProblem({ slides, narration, synthesize, silent, format, quality, subtitles, face, character, render, allowStale, fix } = {}, deckDir) {
  if (allowStale != null && typeof allowStale !== 'boolean') return 'allowStale is yes or no';
  if (fix != null && typeof fix !== 'boolean') return 'fix is yes or no';
  if (fix && allowStale) return 'choose either fixing the track or exporting as it is';
  if (character != null && !['viseme', 'off'].includes(character)) return 'character must be viseme, off';
  // the card's rows and the command's flags read one list (src/core/video-options.js)
  for (const [field, value, list] of [['format', format, VIDEO_FORMATS], ['quality', quality, VIDEO_QUALITIES], ['subtitles', subtitles, VIDEO_SUBTITLES], ['face', face, VIDEO_FACE], ['render', render, VIDEO_RENDER_MODES]]) {
    if (value != null && !valuesOf(list).includes(value)) return `${field} must be ${valuesOf(list).join(', ')}`;
  }
  if (slides != null && slides !== '' && !(typeof slides === 'string' && /^\d+(?:-\d+)?$/.test(slides))) {
    return 'slides must be a-b or a single slide number';
  }
  const given = [narration, synthesize, silent].filter((v) => v != null && v !== '' && v !== false);
  if (given.length > 1) return 'one voice at a time — a recorded track, a synthesized one, or silence';
  if (synthesize != null) {
    if (typeof synthesize !== 'object') return 'synthesize names an engine, a voice and a folder';
    const { engine, model, voice, style, dir } = synthesize;
    if (typeof engine !== 'string' || !/^[a-z][a-z0-9-]{0,40}$/.test(engine)) return 'name the engine to synthesize with';
    for (const [field, value, max] of [['model', model, 200], ['voice', voice, 200], ['style', style, 2000]]) {
      if (value != null && (typeof value !== 'string' || value.length > max || /\p{Cc}/u.test(value))) {
        return `the ${field} is not one this server will pass on`;
      }
    }
    const bad = folderProblem(dir, deckDir, 'the synthesized voice');
    if (bad) return bad;
    const at = resolve(deckDir, dir);
    let audio = [];
    try { audio = readdirSync(at).filter((f) => /^slide-\d+(-\d+)?\.(wav|m4a|mp3)$/.test(f)); } catch { /* a new folder */ }
    if (audio.length) {
      let m = null;
      try { m = JSON.parse(readFileSync(resolve(at, 'manifest.json'), 'utf8')); } catch { /* recorded by hand */ }
      if (!m || m.engine !== engine || (m.voice ?? null) !== (voice ?? null)) {
        return `${dir}/ already holds ${m?.voice ? `${m.voice}'s recording` : 'a recording'} — synthesizing into it would replace it`;
      }
    }
    return null;
  }
  if (narration == null || narration === '') return null;
  const bad = folderProblem(narration, deckDir, 'the narration');
  if (bad) return bad;
  // An existing folder may have lost all its recordings. Preflight reports
  // that the same way it reports a partly missing track.
  try { readdirSync(resolve(deckDir, narration)); } catch {
    return `no recorded narration in ${narration}/ — record the deck first (V → My voice → Record…)`;
  }
  return null;
}

/** A folder named by a page: relative, inside the deck's own directory. */
function folderProblem(dir, deckDir, what) {
  if (typeof dir !== 'string' || !dir || dir.length > 200 || /^[a-z][a-z0-9+.-]*:/i.test(dir)) {
    return `${what} is a folder beside the deck, not a URL`;
  }
  const at = resolve(deckDir, dir);
  if (!at.startsWith(resolve(deckDir) + sep)) return `${what} folder must be inside the deck's folder (${dir})`;
  return null;
}

export const LAYOUTS = ['auto', 'centered', 'pinned', 'top', 'split', 'split-flip'];

/** Set (or, for 'auto', remove) slide N's data-layout attribute in the deck html. */
export function setSlideLayout(html, slide, name) {
  if (!LAYOUTS.includes(name)) throw badRequest(`unknown layout "${name}"`);
  const { parts, idx } = locateSlide(html, slide);
  const seg = parts[idx];
  const gt = seg.indexOf('>');
  if (gt < 0) throw badRequest(`slide ${slide}: malformed <section> tag`);
  let head = seg.slice(0, gt).replace(/\s+data-layout=("[^"]*"|'[^']*')/, '');
  if (name !== 'auto') head += ` data-layout="${name}"`;
  parts[idx] = head + seg.slice(gt);
  return parts.join('');
}

/**
 * Write a rehearsed time onto a slide: `data-timing="42"` (seconds, whole).
 * `null` or 0 removes it. The attribute is the deck's memory of a rehearsal
 * (PRESENTING REHEARSAL_TIMINGS) and travels with the file, so the next
 * speaker view can show planned against actual.
 */
export function setSlideTiming(html, slide, seconds) {
  const { parts, idx } = locateSlide(html, slide);
  const seg = parts[idx];
  const gt = seg.indexOf('>');
  if (gt < 0) throw badRequest(`slide ${slide}: malformed <section> tag`);
  let head = seg.slice(0, gt).replace(/\s+data-timing=("[^"]*"|'[^']*')/, '');
  const n = Math.round(Number(seconds));
  if (Number.isFinite(n) && n > 0) head += ` data-timing="${n}"`;
  parts[idx] = head + seg.slice(gt);
  return parts.join('');
}

/**
 * Hide a slide from the talk, or show it again: `data-hidden` on the section
 * (DECK_ANATOMY HIDDEN_SLIDES). The slide keeps its number and its place in
 * the file — only the audience loses it. Same door as layout and timings.
 */
export function setSlideHidden(html, slide, hidden) {
  const { parts, idx } = locateSlide(html, slide);
  const seg = parts[idx];
  const gt = seg.indexOf('>');
  if (gt < 0) throw badRequest(`slide ${slide}: malformed <section> tag`);
  let head = seg.slice(0, gt).replace(/\s+data-hidden(?:=("[^"]*"|'[^']*'))?(?=[\s>\/]|$)/, '');
  if (hidden) head += ' data-hidden';
  parts[idx] = head + seg.slice(gt);
  return parts.join('');
}

/**
 * Where the filmed face shows on a slide (FACE_LAYOUT): `data-face` on the
 * section, written from the V panel's Where…. An empty value is the
 * default corner, which is no attribute at all.
 */
export function setSlideFace(html, slide, face, atBeat = null) {
  const { parts, idx } = locateSlide(html, slide);
  const seg = parts[idx];
  const gt = seg.indexOf('>');
  if (gt < 0) throw badRequest(`slide ${slide}: malformed <section> tag`);
  const attr = /\s+data-face(?:=("[^"]*"|'[^']*'|[^\s>]*))?(?=[\s>\/]|$)/;
  const opening = seg.slice(0, gt);
  if (atBeat != null) {
    const old = attr.exec(opening)?.[1]?.replace(/^["']|["']$/g, '') ?? '';
    face = placeFaceAtBeat(old, atBeat, face);
  }
  let head = opening.replace(attr, '');
  if (face) head += ` data-face="${face}"`;
  parts[idx] = head + seg.slice(gt);
  return parts.join('');
}

/** Remove slide N's element at raw child index `index` (title included). */
export function removeSlideElement(html, slide, index) {
  const e = openElement(html, slide, index);
  e.el = '';
  return e.html();
}

/**
 * Remove ONE element inside slide N's element `index` (PRESENTING, a shape
 * selected inside a diagram): the node at `path`, addressed and checked the
 * way every element edit addresses one (cli/edit-address.mjs). `[]` is
 * refused, since that is the whole element and removeSlideElement's job. A
 * node alone on its line takes the line with it, so the file is left without
 * a blank one. A diagram node with connectors (a `data-node` in what goes)
 * takes the wires that name it along, in the same write (SVG_DIAGRAMS).
 */
export function removeNestedElement(html, slide, index, { path, tag }) {
  return removeNestedElements(html, slide, index, [{ path, tag }]);
}

/** What removing the node at `path` takes out of `e`: its range, and its connectors' (offsets into `e.el`). */
function removalRanges(e, path, tag) {
  checkPath(path, { nested: true });
  const at = e.at(path, tag);
  // a node's connectors go with it (SVG_DIAGRAMS): a wire left naming a node
  // that is gone would be drawn where the file last put it, joined to nothing
  const ranges = [[at.start, at.end]];
  const names = nodeNamesIn(e.src(at));
  // the wires going with it, and the node itself when it is one: their labels go too
  const wires = new Set(wireNamesIn(e.src(at)));
  if (names.length && at.svg) {
    for (const n of drawnNodes(e.src(at.svg))) {
      const s = at.svg.start + n.start; const end = at.svg.start + n.end;
      if (!WIRE_TAGS.has(n.tag) || (s >= at.start && end <= at.end)) continue;
      if (names.includes(attrOf(n.attrs, 'data-from')) || names.includes(attrOf(n.attrs, 'data-to'))) {
        ranges.push([s, end]);
        const w = attrOf(n.attrs, 'data-wire');
        if (w) wires.add(w);
      }
    }
  }
  if (wires.size && at.svg) {
    for (const n of drawnNodes(e.src(at.svg))) {
      const s = at.svg.start + n.start; const end = at.svg.start + n.end;
      if (n.tag === 'text' && wires.has(attrOf(n.attrs, 'data-on-wire')) && !(s >= at.start && end <= at.end)) ranges.push([s, end]);
    }
  }
  return ranges;
}

/**
 * Several nodes inside slide N's element `index` removed in ONE write
 * (several shapes of a diagram, SVG_DIAGRAMS): each `{ path, tag }` as
 * removeNestedElement addresses one, every path read in the file as it is
 * before any goes, their connectors with them, and a node inside another
 * that goes taken with it, never twice.
 */
export function removeNestedElements(html, slide, index, nodes) {
  if (!Array.isArray(nodes) || !nodes.length || nodes.length > 200) throw badRequest('bad nodes');
  const e = openElement(html, slide, index);
  const all = nodes.flatMap((n) => removalRanges(e, n?.path, n?.tag ?? null)).sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  // one range a node: what another holds goes with it
  const kept = [];
  for (const r of all) if (!kept.some((k) => r[0] >= k[0] && r[1] <= k[1])) kept.push(r);
  e.el = withoutNodes(e.el, kept);
  return e.html();
}

/**
 * The colours a page may ask this server to write (PRESENTING, element edit
 * mode): a theme token by reference — `var(--d-fill-3)`, so the deck stays
 * theme-aware — a design system's token with ONE hex fallback,
 * `var(--acme-blue, #0056f9)` (SPEC DESIGN_SYSTEMS: the colour survives the
 * design system going missing), or a literal hex colour. Nothing else — no
 * nested var(), no other characters: the value lands inside a style
 * attribute, and a style attribute is markup.
 */
const STYLE_VALUE = /^(?:var\(--[a-z][a-z0-9-]{0,40}(?:,\s?#[0-9a-f]{3,8})?\)|#[0-9a-f]{3,8})$/i;
const STYLE_PROPS = new Set(['fill', 'color', 'background-color', 'stroke', 'border-color']);
// a stroke's width (#717): a number in px, unitless on a shape the way SVG
// reads it, `px` on a box the way CSS does — never anything that is not one
const WIDTH_PROPS = new Set(['stroke-width', 'border-width']);
const WIDTH_VALUE = /^(?:\d{1,2}(?:\.\d{1,2})?)(?:px)?$/;
// the colour card's Type side: the size in px (deck units: the stage is
// scaled, not the text), a weight in hundreds, one of the theme's three font
// roles by reference (never a family name, so the type follows `T` and a
// deck's marked fonts), and where a line sits. Each a closed shape.
const TYPE_VALUES = {
  'font-size': /^(?:[1-9]\d{0,2}(?:\.\d)?)px$/,
  'font-weight': /^[1-9]00$/,
  'font-family': /^var\(--font-(?:heading|body|mono)\)$/,
  'font-style': /^(?:normal|italic)$/,
  'text-anchor': /^(?:start|middle|end)$/,
  'text-align': /^(?:left|center|right)$/,
};
// a line's style (SVG_DIAGRAMS): Line ▸ solid, dashed, dotted. Closed values,
// written inline so a `draw` build keeps the dashes as it draws (BUILD_AUTHORING:
// a dash set by a class would draw solid, then snap); the attribute of the
// same name goes when one is written, so the file never says two things
const LINE_VALUES = {
  'stroke-dasharray': new RegExp(`^(?:${Object.values(LINE_DASHES).join('|')})$`),
  'stroke-linecap': /^(?:butt|round|square)$/,
};
// how wide a block may be (a side handle's drag, PRESENTING_EDITING): whole
// px in deck units, 40 to 4096, and nothing else
const BLOCK_VALUES = { 'max-width': /^(?:[4-9]\d|[1-9]\d{2}|[1-3]\d{3}|40[0-8]\d|409[0-6])px$/ };
// how a picture sits in its frame (Picture ▸ Fit, Position, Rounded corners):
// a frame of one of four shapes, filled or shown whole, nine places, three roundings
const PLACE = '(?:top|bottom|center)(?: (?:left|right|center))?|left|right';
const PICTURE_VALUES = {
  'object-fit': /^(?:cover|contain)$/,
  'aspect-ratio': /^(?:16 \/ 9|4 \/ 3|3 \/ 2|1 \/ 1)$/,
  'object-position': new RegExp(`^(?:${PLACE})$`),
  'border-radius': /^(?:8px|16px|50%)$/,
};
const kindOf = (prop) => (STYLE_PROPS.has(prop) ? 'colour' : WIDTH_PROPS.has(prop) ? 'width'
  : Object.hasOwn(TYPE_VALUES, prop) ? prop.replace('-', ' ') : Object.hasOwn(LINE_VALUES, prop) ? 'line style'
    : Object.hasOwn(BLOCK_VALUES, prop) ? 'block width' : Object.hasOwn(PICTURE_VALUES, prop) ? 'picture fit' : null);
const valueShape = (prop) => (STYLE_PROPS.has(prop) ? STYLE_VALUE : WIDTH_PROPS.has(prop) ? WIDTH_VALUE : TYPE_VALUES[prop] ?? LINE_VALUES[prop] ?? BLOCK_VALUES[prop] ?? PICTURE_VALUES[prop]);

/**
 * Set style properties on elements INSIDE slide N's element `index` — a shape
 * in a diagram and the text on it, in one edit (so `Z` takes both back).
 *
 * Each edit is `{ path, tag, prop, value }`: `path` is the element's
 * child-index path below the slide's top-level element (`[]` is that element
 * itself), counted over the FILE's elements, and `tag` is what the page found
 * there — the live DOM is not the file (the engine adds nodes of its own), so
 * a path that lands on a different tag is refused rather than recoloured.
 * Only the open tag's `style` attribute is touched, textually: every other
 * attribute — `viewBox` and its capitals included — survives byte for byte.
 * A `value` of null takes the declaration back off, and a `style` left empty
 * goes with it. A slot token picked on a nested box still takes its panel's
 * tone (SVG_DIAGRAMS): the pick names the colour family, the engine keeps it
 * legible where it sits — `data-nest="off"` in the markup is the opt-out.
 */
export function setElementStyles(html, slide, index, edits) {
  if (!Array.isArray(edits) || !edits.length || edits.length > 400) throw badRequest('bad edits');
  const e = openElement(html, slide, index);
  // each edit re-walks from the top: the one before it changed the offsets
  for (const ed of edits) {
    checkPath(ed?.path);
    const kind = kindOf(ed.prop);
    if (!kind) throw badRequest(`not a property this server writes: ${String(ed.prop).slice(0, 40)}`);
    if (ed.value !== null && (typeof ed.value !== 'string' || !valueShape(ed.prop).test(ed.value))) throw badRequest(`not a ${kind} this server writes: ${String(ed.value).slice(0, 40)}`);
    e.edit(ed.path, ed.tag, (attrs) => {
      const styled = withStyle(attrs, ed.prop, ed.value);
      return Object.hasOwn(LINE_VALUES, ed.prop) ? withAttr(styled, ed.prop, null) : styled;
    });
  }
  return e.html();
}

/** The markup of the nodes `edits` addressed in slide N's element `index`, once each: what a page puts back in place of a drawn stroke. */
export function editedNodes(html, slide, index, edits) {
  const e = openElement(html, slide, index);
  const seen = new Map();
  for (const ed of edits ?? []) {
    const key = JSON.stringify(ed.path);
    if (!seen.has(key)) seen.set(key, { path: ed.path, html: e.src(e.at(ed.path, ed.tag ?? null)) });
  }
  return [...seen.values()];
}

/**
 * Set or remove ONE attribute on an element below slide N's child `index`,
 * addressed the way setElementStyles addresses one (`path` below the
 * element, `tag` as the page saw it). What this server writes this way is a
 * closed set — `data-concept` (SVG_DIAGRAMS, #718) — with a value that is a
 * name and nothing else; null takes the attribute off.
 */
const ATTR_NAMES = new Set(['data-concept']);
const ATTR_VALUE = /^[a-z][a-z0-9-]{0,40}$/i;
export function setElementAttr(html, slide, index, { path, tag, name, value }) {
  checkPath(path);
  if (!ATTR_NAMES.has(name)) throw badRequest(`not an attribute this server writes: ${name}`);
  if (value !== null && (typeof value !== 'string' || !ATTR_VALUE.test(value))) throw badRequest(`not a name: ${String(value).slice(0, 40)}`);
  const e = openElement(html, slide, index);
  e.edit(path, tag, (attrs) => withAttr(attrs, name, value));
  return e.html();
}

const sameWords = (a, b) => String(a).replace(/\s+/g, ' ').trim() === String(b).replace(/\s+/g, ' ').trim();

/**
 * Replace the words of ONE diagram label (SVG_DIAGRAMS): the `<text>` or
 * `<tspan>` at `path` below slide N's element `index`, addressed the way
 * setElementStyles addresses a shape. Only what is between its tags changes,
 * and only when that is words: a `<text>` holding `<tspan>` lines is refused,
 * since each line is its own label. `was` is what the page showed there, and
 * a file that says something else is stale (a 409), not overwritten. The
 * whitespace the file has around the words is kept, and `<`, `>` and `&` are
 * escaped on the way in, so the markup around the label survives byte for
 * byte. One line, because SVG text does not wrap.
 */
const LABEL_TAGS = new Set(['text', 'tspan']);
export function setElementText(html, slide, index, { path, tag, was, text }) {
  checkPath(path);
  if (typeof text !== 'string' || text.length > 400 || /[\u0000-\u001f\u007f]/.test(text)) throw badRequest('a label is one line of at most 400 characters');
  if (typeof was !== 'string') throw badRequest();
  const e = openElement(html, slide, index);
  const at = e.at(path, tag);
  if (!LABEL_TAGS.has(at.found)) throw badRequest(`not a diagram label: <${at.found}>`);
  const { attrs, close, rest } = splitOpenTag(e.src(at));
  const closeAt = rest.toLowerCase().lastIndexOf(`</${at.found}`);
  if (close.endsWith('/>') || closeAt < 0) throw badRequest(`<${at.found}> has no words to edit`);
  const inner = rest.slice(0, closeAt);
  if (/<(?!!--)/.test(inner)) throw badRequest(`this <${at.found}> holds other elements — edit one line at a time`);
  if (!sameWords(decodeText(inner.replace(/<!--[\s\S]*?-->/g, '')), was)) {
    throw stale(`slide ${slide} #${index}: the file's label is not the one the page showed — reload and try again`);
  }
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lead = /^\s*/.exec(inner)[0]; const trail = /\s*$/.exec(inner)[0];
  const words = inner.trim() ? lead + escaped + trail : escaped;
  e.splice(at.start, at.end, attrs + close + words + rest.slice(closeAt));
  return e.html();
}

/**
 * A label's lines (SVG_DIAGRAMS, labels that wrap): ONE `<text>` at `path`
 * written as `lines`, its words as the page broke them to fit the shape it
 * is on (only a page can measure text; the file keeps explicit lines, so the
 * diagram renders the same with no runtime). One line is plain words; more
 * are positioned `<tspan>` lines, each at the text's `x` and a `dy` in `em`,
 * the block centred on the text's `y`. The `<text>` must hold words or such
 * lines and nothing else: a `<tspan>` with no position is a run inside one
 * line (bold, code), edited with the words around it, not here. `was` is the
 * page's reading (its lines joined by line breaks); a file that says other
 * words is stale.
 */
export const LINE_HEIGHT_EM = 1.2;
const MAX_LINES = 12;
export function setElementLines(html, slide, index, { path, tag = 'text', was, lines }) {
  checkPath(path);
  if (!Array.isArray(lines) || !lines.length || lines.length > MAX_LINES
    || lines.some((l) => typeof l !== 'string' || !l.trim() || /[\u0000-\u001f\u007f]/.test(l))
    || lines.join(' ').length > 400) throw badRequest(`a label is 1 to ${MAX_LINES} lines of words, at most 400 characters in all`);
  if (typeof was !== 'string') throw badRequest();
  const e = openElement(html, slide, index);
  const at = e.at(path, tag);
  if (at.found !== 'text') throw badRequest(`lines are written to a diagram's <text>, not a <${at.found}>`);
  const { attrs, close, rest } = splitOpenTag(e.src(at));
  const closeAt = rest.toLowerCase().lastIndexOf('</text');
  if (close.endsWith('/>') || closeAt < 0) throw badRequest('this <text> has no words to edit');
  const inner = rest.slice(0, closeAt).replace(/<!--[\s\S]*?-->/g, '');
  const now = labelLinesOf(inner);
  if (!now) throw badRequest('this <text> holds runs or other elements: edit its words one line at a time');
  if (!sameWords(now.join(' '), was.replace(/\n/g, ' '))) {
    throw stale(`slide ${slide} #${index}: the file's label is not the one the page showed — reload and try again`);
  }
  const esc = (t) => t.replace(/\s+/g, ' ').trim().replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  let words;
  if (lines.length === 1) {
    // back to one line: plain words, the whitespace the file had around plain words kept
    const plain = !/</.test(inner);
    const raw = rest.slice(0, closeAt);
    words = plain && raw.trim() ? /^\s*/.exec(raw)[0] + esc(lines[0]) + /\s*$/.exec(raw)[0] : esc(lines[0]);
  } else {
    const x = attrOf(attrs, 'x');
    if (x === null || !COORD.test(x.trim())) throw badRequest('a label of several lines needs the x it is written at');
    const first = formatCoord(-((lines.length - 1) * LINE_HEIGHT_EM) / 2);
    words = lines.map((l, i) => `<tspan x="${x.trim()}" dy="${i ? LINE_HEIGHT_EM : first}em">${esc(l)}</tspan>`).join('');
  }
  e.splice(at.start, at.end, attrs + close + words + rest.slice(closeAt));
  return e.html();
}

/**
 * What a `<text>`'s inner markup says as lines: its words as one line, or the
 * words of each positioned `<tspan>` (one with `x`, `y` or `dy`) when that is
 * all it holds. Null for anything else: a run without a position, another
 * element, words beside the lines.
 */
export function labelLinesOf(inner) {
  const src = String(inner ?? '').replace(/<!--[\s\S]*?-->/g, '');
  if (!/</.test(src)) return [decodeText(src).replace(/\s+/g, ' ').trim()];
  const out = [];
  const re = /<tspan\b([^>]*)>([^<]*)<\/tspan\s*>/giy;
  let at = 0;
  for (;;) {
    const gap = /^\s*/.exec(src.slice(at))[0].length;
    at += gap;
    if (at >= src.length) break;
    re.lastIndex = at;
    const m = re.exec(src);
    if (!m) return null;
    const head = `<tspan${m[1]}`;
    if (attrOf(head, 'x') === null && attrOf(head, 'y') === null && attrOf(head, 'dy') === null) return null;
    out.push(decodeText(m[2]).replace(/\s+/g, ' ').trim());
    at = re.lastIndex;
  }
  return out.length ? out : null;
}

/** Replace slide N's element at raw child index `index` with `outerHtml` verbatim. */
export function setSlideElementHtml(html, slide, index, outerHtml) {
  const e = openElement(html, slide, index);
  e.el = outerHtml;
  return e.html();
}

// ── moving an element within its slide (PRESENTING_EDITING, Moving) ────────

/** A move the slide's own shape rules out (an end of the list, the asides): a 409 said as a sentence. */
const refusedMove = (message) => Object.assign(new Error(message), { code: 'REFUSED' });

/**
 * `text` with child `from` of `ranges` moved to position `to` among them, the
 * text between them left where it was. When every one of them begins its own
 * line, a child takes its line's indentation with it: whole lines move, so a
 * child indented its own way keeps it. Otherwise (a slide written on one line,
 * a first child sharing the `<section>`'s line) only the children move and the
 * whitespace stays put, so a one-line slide stays one line.
 */
function reorderChildren(text, ranges, from, to) {
  const indentOf = (r) => /\n([ \t]*)$/.exec(text.slice(0, r.start))?.[1];
  const ownLines = ranges.every((r) => indentOf(r) !== undefined);
  const units = ranges.map((r) => ({ start: ownLines ? r.start - indentOf(r).length : r.start, end: r.end }));
  const order = units.map((u) => text.slice(u.start, u.end));
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  let out = text.slice(0, units[0].start);
  units.forEach((u, i) => { out += order[i] + (i + 1 < units.length ? text.slice(u.end, units[i + 1].start) : ''); });
  return out + text.slice(units.at(-1).end);
}

/**
 * Slide `slide` with element `index` (raw child position, title included, as
 * every element route addresses one) moved to position `to` among the slide's
 * CONTENT children, the ones it shows: its notes, sources and rehearsed time
 * stay where they are (last), so a move reaches neither them nor past them.
 * With `path` (and the `tag` the page saw there) the node at that path inside
 * the element moves among its OWN siblings instead, `to` counted among them:
 * a list item up or down its list.
 *
 * Returns `{ html, index, path }`: where the element is now, since every
 * element route addresses by position and the move has just changed it. A
 * path or a tag the file does not have is a STALE error (409), an end of the
 * list or an aside a REFUSED one (409, said as a sentence).
 */
export function moveSlideElement(html, slide, index, { to, path = null, tag = null } = {}) {
  const { parts, idx } = locateSlide(String(html ?? ''), slide);
  const seg = parts[idx];
  const ranges = sectionChildRanges(seg);
  const r = ranges[index];
  if (!r) throw stale(`slide ${slide}: the file has no element at ${index} (it has ${ranges.length}) — reload and try again`);
  if (!Number.isInteger(to) || to < 0) throw badRequest('bad position');
  if (path?.length) {
    const el = seg.slice(r.start, r.end);
    const { parent } = nodeAt(el, path, { slide, index, tag });
    // the node's siblings: its parent's children, offsets into `el`
    const siblings = elementChildRanges(el.slice(parent.start, parent.end)).map((k) => ({ ...k, start: parent.start + k.start, end: parent.start + k.end }));
    const from = path.at(-1);
    if (to >= siblings.length) throw refusedMove(`it is already the last of ${siblings.length}`);
    if (to === from) throw refusedMove(`it is already ${from === 0 ? 'the first' : from === siblings.length - 1 ? 'the last' : 'there'}`);
    parts[idx] = seg.slice(0, r.start) + reorderChildren(el, siblings, from, to) + seg.slice(r.end);
    return { html: parts.join(''), index, path: [...path.slice(0, -1), to] };
  }
  if (tag && r.tag !== String(tag).toLowerCase()) throw stale(`slide ${slide}: the page found <${tag}> at ${index}, the file has <${r.tag}> — reload and try again`);
  if (carriedChild(seg, r)) throw refusedMove(`the slide's ${r.tag === 'aside' ? 'notes and sources stay' : `<${r.tag}> stays`} where it is: only what the slide shows moves`);
  const content = ranges.map((x, i) => ({ ...x, raw: i })).filter((x) => !carriedChild(seg, x));
  const from = content.findIndex((x) => x.raw === index);
  if (to >= content.length) throw refusedMove(content.length === 1 ? 'it is the only thing on the slide' : 'the notes and sources stay last: it is already as far down as it goes');
  if (to === from) throw refusedMove(`it is already ${from === 0 ? 'first on the slide' : from === content.length - 1 ? 'last on the slide' : 'there'}`);
  parts[idx] = reorderChildren(seg, content, from, to);
  return { html: parts.join(''), index: content[to].raw, path: null };
}

// ── several elements at once (PRESENTING_EDITING, selecting several) ───────
// A selection of several top-level elements of one slide is changed in ONE
// edit, so one undo takes it all back. Indices shift with every write, so
// each batch works from the end of the slide back (remove, duplicate) or
// counts the slide's content again after each step (move).

/** `items` (`[{ index, tag? }]`) checked against the file: each a different element, with the tag the page saw. Sorted by index. */
function batchOf(html, slide, items) {
  if (!Array.isArray(items) || !items.length || items.length > 64) throw badRequest('items are the elements selected, one to 64');
  const { parts, idx } = locateSlide(String(html ?? ''), slide);
  const ranges = sectionChildRanges(parts[idx]);
  const seen = new Set();
  for (const it of items) {
    if (!it || !Number.isInteger(it.index) || it.index < 0) throw badRequest('bad item');
    if (it.tag != null && typeof it.tag !== 'string') throw badRequest('bad tag');
    if (seen.has(it.index)) throw badRequest(`element ${it.index} is named twice`);
    seen.add(it.index);
    const r = ranges[it.index];
    if (!r) throw stale(`slide ${slide}: the file has no element at ${it.index} (it has ${ranges.length}) — reload and try again`);
    if (it.tag && r.tag !== String(it.tag).toLowerCase()) throw stale(`slide ${slide}: the page found <${it.tag}> at ${it.index}, the file has <${r.tag}> — reload and try again`);
  }
  return [...items].sort((a, b) => a.index - b.index);
}

/** Several elements of slide N taken off, in one edit, each index naming what the page saw. */
export function removeSlideElements(html, slide, items) {
  const sorted = batchOf(html, slide, items);
  const { parts, idx } = locateSlide(String(html), slide);
  const ranges = sectionChildRanges(parts[idx]);
  // each with its line when it stood alone on one, so the slide is left without a blank one
  parts[idx] = withoutNodes(parts[idx], sorted.map((it) => [ranges[it.index].start, ranges[it.index].end]));
  return parts.join('');
}

/**
 * Several elements of slide N each copied right after itself, in one edit.
 * Returns `{ html, copies: [{ index, markup }] }`, the copies in slide order
 * where they are now: the k-th original (from the top) moved down by the k-1
 * copies before it, and its copy right after it.
 */
export function duplicateSlideElements(html, slide, items) {
  const sorted = batchOf(html, slide, items);
  let out = html;
  const markups = [];
  for (const it of [...sorted].reverse()) {
    const done = duplicateSlideElement(out, slide, it.index, { tag: it.tag ?? null });
    out = done.html;
    markups.unshift(done.markup);
  }
  return { html: out, copies: sorted.map((it, k) => ({ index: it.index + k + 1, markup: markups[k] })) };
}

/**
 * Several elements of slide N moved one place up (`dir` -1) or down (+1)
 * together, in one edit: each steps past the element beside it that is not
 * selected, so a block keeps together and a gap between two closes up as
 * they reach it. Refused when the first (up) or last (down) is already at
 * that end of what the slide shows. Returns `{ html, indices }`, where each
 * one is now, in slide order.
 */
export function moveSlideElements(html, slide, items, dir) {
  if (dir !== -1 && dir !== 1) throw badRequest('dir is -1 (up) or 1 (down)');
  batchOf(html, slide, items);
  const contentOf = (h) => {
    const { parts, idx } = locateSlide(String(h), slide);
    const seg = parts[idx];
    return sectionChildRanges(seg).map((x, i) => ({ ...x, raw: i })).filter((x) => !carriedChild(seg, x)).map((x) => x.raw);
  };
  const content = contentOf(html);
  let at = items.map((it) => content.indexOf(it.index));
  if (at.some((p) => p < 0)) throw refusedMove('only what the slide shows moves: its notes and sources stay where they are');
  at.sort((a, b) => a - b);
  if (dir === -1 ? at[0] === 0 : at.at(-1) === content.length - 1) {
    throw refusedMove(dir === -1 ? 'the first of them is already first on the slide' : 'the last of them is already as far down as it goes');
  }
  let out = html;
  for (const p of dir === -1 ? at : [...at].reverse()) {
    const now = contentOf(out);
    out = moveSlideElement(out, slide, now[p], { to: p + dir }).html;
  }
  const after = contentOf(out);
  at = at.map((p) => after[p + dir]);
  return { html: out, indices: at };
}

/**
 * Several elements of slide N joined into one (Turn into ▸ with several
 * selected): `markup`, the joined block the page made from their sources,
 * goes where the first of them stands, at its indent (the markup's later
 * lines indented from its first), and the others are taken out with their
 * lines. One edit. Returns `{ html, index }`, where the joined block is.
 */
export function joinSlideElements(html, slide, items, markup) {
  if (typeof markup !== 'string' || !markup.trim() || markup.length > 200_000) throw badRequest('the joined block is its markup');
  const sorted = batchOf(html, slide, items);
  if (sorted.length < 2) throw badRequest('joining takes two elements or more');
  const { parts, idx } = locateSlide(String(html), slide);
  const seg = parts[idx];
  const ranges = sectionChildRanges(seg);
  const first = ranges[sorted[0].index];
  const lead = /\n([ \t]*)$/.exec(seg.slice(0, first.start))?.[1] ?? '';
  const block = markup.trim().split('\n').map((l, i) => (i && l ? lead + l : l)).join('\n');
  // the others out first: each lies after the first, so its offsets hold
  const rest = withoutNodes(seg, sorted.slice(1).map((it) => [ranges[it.index].start, ranges[it.index].end]));
  parts[idx] = rest.slice(0, first.start) + block + rest.slice(first.end);
  return { html: parts.join(''), index: sorted[0].index };
}

// ── front and back (SVG_DIAGRAMS) ─────────────────────────────────────────

/** What a diagram holds that is not drawn: never moved past by front and back, and never counted. */
const NOT_PAINTED = new Set(['defs', 'title', 'desc', 'style', 'metadata', 'script']);
export const ORDER_MOVES = ['front', 'forward', 'backward', 'back'];

/**
 * A node of a diagram brought to the front, forward one, backward one or
 * sent to the back (`to`) among its drawn siblings: what covers what is the
 * order they are written in. Its `<defs>`, `<title>` and the like are not
 * drawn and stay where they are. The node moves textually with its line
 * (moveSlideElement). Returns `{ html, path }`, the path it is at now.
 * Refused: a node outside a diagram, a move it is already at the end for.
 */
export function setDiagramOrder(html, slide, index, { path, tag = null, to }) {
  if (!ORDER_MOVES.includes(to)) throw badRequest(`front, forward, backward or back, not: ${String(to).slice(0, 20)}`);
  checkPath(path);
  if (!path?.length) throw badRequest('front and back is for a node inside a diagram');
  const e = openElement(html, slide, index);
  const at = e.at(path, tag);
  if (!at.inSvg || at.found === 'svg') throw badRequest(`front and back is for a node inside a diagram, not a <${at.found}>`);
  const parentPath = path.slice(0, -1);
  const parent = parentPath.length ? e.at(parentPath) : { start: 0, end: e.el.length };
  const kids = elementChildRanges(e.el.slice(parent.start, parent.end));
  const from = path.at(-1);
  if (NOT_PAINTED.has(kids[from]?.tag)) throw badRequest(`a <${kids[from]?.tag}> is not drawn: it has no front or back`);
  const drawn = kids.map((k, i) => ({ ...k, i })).filter((k) => !NOT_PAINTED.has(k.tag));
  const here = drawn.findIndex((k) => k.i === from);
  const want = to === 'front' ? drawn.length - 1 : to === 'back' ? 0 : here + (to === 'forward' ? 1 : -1);
  if (want < 0 || want >= drawn.length || want === here) throw refusedMove(`it is already ${want > here || to === 'front' || to === 'forward' ? 'at the front' : 'at the back'}`);
  const moved = moveSlideElement(html, slide, index, { to: drawn[want].i, path, tag });
  return { html: moved.html, path: moved.path };
}

// ── groups (SVG_DIAGRAMS) ────────────────────────────────────────────────────
// A group is a `<g data-group>` in a diagram, holding two or more drawn
// things. Write mode's Group wraps several shapes in one, Ungroup puts a
// group's members back where it stood, and "Make it a group" marks a `<g>`
// the author wrote. The `<g>` carries no paint: its members keep their own.

export const GROUP_OPS = EDIT_ROUTES.postElementGroup.fields.op;
/** What a group's `<g>` may carry and still come apart with nothing lost: its move, its mark, its name. */
const GROUP_OWN = new Set(['transform', 'data-group', 'data-node', 'data-build', 'data-build-self', 'data-build-order', 'data-build-stay']);
/** Does this diagram build: a `data-build` on it or in it, or a stroke drawn in stages? */
const buildsIn = (svgSrc) => /\sdata-(?:build|draw-stops)(?=[\s=/>])/i.test(svgSrc);
const NOT_FROZEN = 'this diagram builds, and the slide\'s clicks were not sent with the change: reload the page and try again';
/** Does a node with these attributes build its children one by one (builds.js isContainer, over the file)? */
const buildsChildren = (tag, attrs, kids) => attrOf(attrs, 'data-build') !== null && attrOf(attrs, 'data-build-self') === null
  && (tag === 'svg' || ((tag === 'g' || tag === 'div') && kids.filter((k) => !NOT_PAINTED.has(k.tag)).length >= 2));
const ONLY_SPACE = /^[ \t]*$/;

/**
 * What a group's `<g>` at `at` holds, put back as its siblings would stand:
 * each member moved by the group's translate (`dx`, `dy`) in its own
 * coordinates (shiftSource, as a build step's are), or by its own
 * `transform` when it has one, so nothing moves on screen; then one level
 * of indentation taken off, `lead` being the group's. Comments between the
 * members stay. Returns `{ src, members }`: the text and each member's
 * markup, in order.
 */
function ungroupedSource(src, lead, dx, dy, adjust = (m) => m) {
  const { attrs, close } = splitOpenTag(src);
  const open = attrs.length + close.length;
  const kids = elementChildRanges(src);
  const shift = (s) => {
    if (!dx && !dy) return s;
    const head = splitOpenTag(s);
    const t = attrOf(head.attrs, 'transform');
    // a member that is rotated or scaled takes the move in front of its own transform: exact
    if (t !== null) { const at = translateOf(t); return withAttr(head.attrs, 'transform', withTranslate(t, at.x + dx, at.y + dy) || null) + head.close + head.rest; }
    try { return shiftSource(s, dx, dy, { step: true }); } catch { return shiftSource(s, dx, dy); }
  };
  const members = kids.map((k) => (NOT_PAINTED.has(k.tag) ? src.slice(k.start, k.end) : shift(adjust(src.slice(k.start, k.end)))));
  let inner = src.slice(open, src.lastIndexOf('</'));
  for (let i = kids.length - 1; i >= 0; i--) inner = inner.slice(0, kids[i].start - open) + members[i] + inner.slice(kids[i].end - open);
  const first = kids[0] ? src.slice(src.lastIndexOf('\n', kids[0].start - 1) + 1, kids[0].start) : '';
  const own = ONLY_SPACE.test(lead) && kids.every((k) => { const nl = src.lastIndexOf('\n', k.start - 1); return nl >= 0 && ONLY_SPACE.test(src.slice(nl + 1, k.start)); });
  if (!own) return { src: inner.trim(), members };
  // one level of indentation off: what the first member stands at past the group's
  const step = first.startsWith(lead) ? first.slice(lead.length) : '';
  const lines = inner.split('\n').map((l) => (step && l.startsWith(lead + step) ? lead + l.slice(lead.length + step.length) : l));
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines.at(-1).trim()) lines.pop();
  if (lines.length) lines[0] = lines[0].slice(lead.length);
  return { src: lines.join('\n'), members: members.map((m) => (step ? m.split('\n').map((l, i) => (i && l.startsWith(lead + step) ? lead + l.slice(lead.length + step.length) : l)).join('\n') : m)) };
}

/** Where a wire's end is (`which`: 'from' its start, 'to' its end), in the svg's coordinates, or null. */
function wireEnd(n, which) {
  const a = n.attrs; const t = translateOf(attrOf(a, 'transform'));
  const off = (p) => (p ? { x: n.at.x + t.x + p.x, y: n.at.y + t.y + p.y } : null);
  if (n.tag === 'line') return off(which === 'from' ? { x: num(a, 'x1'), y: num(a, 'y1') } : { x: num(a, 'x2'), y: num(a, 'y2') });
  const nums = String(attrOf(a, n.tag === 'path' ? 'd' : 'points') ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  if (nums.length < 2) return null;
  return off(which === 'from' ? { x: nums[0], y: nums[1] } : { x: nums.at(-2), y: nums.at(-1) });
}

/**
 * Group, Ungroup and "Make it a group" in a diagram (SVG_DIAGRAMS, groups),
 * each one write:
 *
 *   `group`   the nodes at `paths` (`[{ path, tag }]`, two or more, siblings
 *             in the file) wrapped in one `<g data-group>` standing where the
 *             frontmost of them stood, their order kept. A node between them
 *             that is not one ends up behind the group.
 *   `ungroup` the `<g>` at `path` taken apart: its members put back where it
 *             stood, in their order, its translate given to each (nothing
 *             moves). A `<g>` with another transform, or with paint or a
 *             name of its own its members would lose, is refused. A wire
 *             joined to the group itself (its `data-node`) is joined to the
 *             member nearest where it meets the group, that member named
 *             when it is not, so no wire is left naming a node that is gone.
 *   `mark`    the `<g>` at `path` (one the author wrote) given `data-group`.
 *
 * In a diagram that builds, the caller freezes the slide's play order first
 * (`frozen`; refused without it) and the clicks are kept: a group made in a
 * container that builds its children takes the container's `data-build`, so
 * its members stay steps (builds.js isBuildingGroup); Ungroup gives a group
 * that was one step's key, effect or stay to each member. Returns `{ html, path, markup }` (the group's path
 * and markup) for group and mark; `{ html, members: [{ path, html }], wires }`
 * for ungroup, `wires` the new ends of each wire that was joined to the
 * group, in the file's order.
 */
export function groupDiagramNodes(html, slide, index, { op, paths = null, path = null, tag = null, frozen = false }) {
  if (!GROUP_OPS.includes(op)) throw badRequest(`group, ungroup or mark, not: ${String(op).slice(0, 20)}`);
  const e = openElement(html, slide, index);
  if (op === 'group') {
    if (!Array.isArray(paths) || paths.length > 100) throw badRequest('bad paths');
    if (paths.length < 2) throw refusedMove('a group is two shapes or more: ⇧-click another to add it');
    const ats = paths.map((p) => { checkPath(p?.path, { nested: true }); return { ...e.at(p.path, p.tag ?? null), path: p.path }; });
    for (const a of ats) if (!a.inSvg || !DIAGRAM_NODES.has(a.found) || a.found === 'tspan') throw badRequest(`a group is made of a diagram's shapes, not a <${a.found}>`);
    if (new Set(ats.map((a) => a.path.slice(0, -1).join('.'))).size !== 1) throw refusedMove('these do not stand side by side in the file (one is inside a group or a box of its own): group shapes that share a parent');
    if (new Set(ats.map((a) => a.path.at(-1))).size !== ats.length) throw badRequest('the same shape twice');
    if (buildsIn(e.src(ats[0].svg)) && !frozen) throw refusedMove(NOT_FROZEN);
    const sorted = [...ats].sort((a, b) => a.start - b.start);
    const front = sorted.at(-1);
    const lead = e.lead(front);
    const own = sorted.every((a) => ONLY_SPACE.test(e.lead(a)));
    // one level in: the step from the parent's indentation to the front member's, else two spaces
    const parentLead = e.lead(front.parent);
    const step = own && lead.startsWith(parentLead) && lead.length > parentLead.length ? lead.slice(parentLead.length) : '  ';
    // in a container that builds its children one by one, the group builds its members the same way,
    // so each keeps its step (builds.js isBuildingGroup); every one of them there from the start, so is it
    const parentSrc = e.src(front.parent);
    const parentAttrs = splitOpenTag(parentSrc).attrs;
    let open = '<g data-group';
    if (buildsChildren(front.parent.tag, parentAttrs, elementChildRanges(parentSrc))) {
      const stays = sorted.every((a) => attrOf(splitOpenTag(e.src(a)).attrs, 'data-build-stay') !== null);
      const effect = attrOf(parentAttrs, 'data-build');
      open += stays ? ' data-build-stay' : effect ? ` data-build="${escapeHtml(effect)}"` : ' data-build';
    }
    open += '>';
    const markup = own
      ? `${open}\n${sorted.map((a) => `${lead}${step}${e.src(a).replace(/\n/g, `\n${step}`)}`).join('\n')}\n${lead}</g>`
      : `${open}${sorted.map((a) => e.src(a)).join('')}</g>`;
    e.splice(front.start, front.end, markup);
    e.el = withoutNodes(e.el, sorted.slice(0, -1).map((a) => [a.start, a.end]));
    return { html: e.html(), path: [...front.path.slice(0, -1), front.path.at(-1) - (sorted.length - 1)], markup };
  }
  checkPath(path, { nested: true });
  let at = e.at(path, tag);
  if (at.found !== 'g' || !at.inSvg) throw badRequest(`${op === 'mark' ? 'Make it a group' : 'Ungroup'} is for a group in a diagram, not a <${at.found}>`);
  if (op === 'mark') {
    if (attrOf(splitOpenTag(e.src(at)).attrs, 'data-group') !== null) throw refusedMove('it is a group already');
    e.edit(path, 'g', (a) => withAttr(a, 'data-group', true));
    return { html: e.html(), path, markup: e.src(e.at(path, 'g')) };
  }
  if (buildsIn(e.src(at.svg)) && !frozen) throw refusedMove(NOT_FROZEN);
  const { attrs } = splitOpenTag(e.src(at));
  const extra = attrList(attrs).find((a) => !GROUP_OWN.has(a.name));
  if (extra) throw refusedMove(`this group carries ${extra.written}${extra.raw === null ? '' : `="${extra.value.slice(0, 40)}"`}, which its shapes would lose: take it off in the HTML first, or keep the group`);
  const transform = attrOf(attrs, 'transform');
  if (transform !== null && transform.trim() && !/^\s*translate\([^)]*\)\s*$/i.test(transform)) throw refusedMove(`this group is ${transform.trim().slice(0, 40)}: only a group that was moved comes apart, its move given to each shape`);
  if (!elementChildRanges(e.src(at)).length) throw refusedMove('this group holds nothing');
  const { x: dx, y: dy } = translateOf(transform);
  // a wire joined to the group: joined to the member nearest where it meets it
  const name = attrOf(attrs, 'data-node');
  const svgDepth = at.chain.indexOf(at.svg);
  const svgPath = path.slice(0, svgDepth);
  const wires = [];
  if (name) {
    const drawn = drawnNodes(e.src(at.svg));
    const gRel = at.start - at.svg.start;
    const gNode = drawn.find((n) => n.start === gRel);
    const kids = drawn.filter((n) => n.path.length === gNode.path.length + 1 && n.start > gNode.start && n.end <= gNode.end);
    // a member's middle in the svg's space: its own, or the first shape's inside it (a box group)
    const middle = (k) => middleOf(k) ?? drawn.filter((n) => n.start >= k.start && n.end <= k.end && !WIRE_TAGS.has(n.tag) && n.tag !== 'text').map(middleOf).find(Boolean)
      ?? drawn.filter((n) => n.start >= k.start && n.end <= k.end).map(middleOf).find(Boolean) ?? null;
    const shapes = kids.filter((k) => !WIRE_TAGS.has(k.tag) || k.tag === 'path').map((k) => ({ ...k, middle: middle(k) })).filter((k) => k.middle);
    if (!shapes.length) throw refusedMove('a wire is joined to this group and it holds no shape to join it to instead: remove the wire first');
    const taken = new Set(nodeNamesIn(e.src(at.svg)));
    const named = new Map();   // a member's path below the svg → the name it has now
    const nameOf = (k) => {
      const key = k.path.join('.');
      if (named.has(key)) return named.get(key);
      const own = attrOf(k.attrs, 'data-node');
      const n = own ?? uniqueName(slugNode(wordsOf(k.src) || 'node'), taken);
      taken.add(n);
      named.set(key, n);
      if (own === null) e.edit([...svgPath, ...k.path], k.tag, (a) => withAttr(a, 'data-node', n));
      return n;
    };
    const attached = drawn.filter((n) => WIRE_TAGS.has(n.tag) && !(n.start >= gNode.start && n.end <= gNode.end)
      && (attrOf(n.attrs, 'data-from') === name || attrOf(n.attrs, 'data-to') === name));
    for (const w of attached) {
      const ends = {};
      for (const end of ['from', 'to']) {
        if (attrOf(w.attrs, `data-${end}`) !== name) continue;
        const p = wireEnd(w, end);
        ends[end] = nameOf(nearest(shapes, p) ?? shapes[0]);
      }
      e.edit([...svgPath, ...w.path], w.tag, (a) => Object.entries(ends).reduce((h, [end, n]) => withAttr(h, `data-${end}`, n), a));
      wires.push({ from: ends.from ?? attrOf(w.attrs, 'data-from'), to: ends.to ?? attrOf(w.attrs, 'data-to') });
    }
    at = e.at(path, 'g');
  }
  // its builds kept (BUILD_SEMANTICS): members that were steps keep their keys (the order was
  // frozen first); a group that was one step gives each member its key, so they still arrive
  // together; its own effect and "there from the start" go to each member
  const building = buildsIn(e.src(at.svg));
  const stepsInside = buildsChildren('g', attrs, elementChildRanges(e.src(at)));
  const key = attrOf(attrs, 'data-build-order');
  const effect = attrOf(attrs, 'data-build');
  const parentEffect = attrOf(splitOpenTag(e.src(at.parent)).attrs, 'data-build');
  const stays = attrOf(attrs, 'data-build-stay') !== null;
  const adjust = (m) => {
    if (!building) return m;
    const h = splitOpenTag(m);
    let a = h.attrs;
    if (stays) a = withAttr(a, 'data-build-stay', true);
    else if (!stepsInside && key !== null) a = withAttr(a, 'data-build-order', key);
    if (effect && effect !== parentEffect && attrOf(a, 'data-build') === null) a = withAttr(a, 'data-build', effect);
    return a + h.close + h.rest;
  };
  const out = ungroupedSource(e.src(at), e.lead(at), dx, dy, adjust);
  e.splice(at.start, at.end, out.src);
  const kidsAt = elementChildRanges(`<g>${out.members.join('')}</g>`);
  return {
    html: e.html(),
    members: out.members.map((m, i) => ({ path: [...path.slice(0, -1), path.at(-1) + i], html: m, tag: kidsAt[i]?.tag ?? null })),
    wires,
  };
}

// ── a diagram's canvas (SVG_DIAGRAMS) ────────────────────────────────────────

/**
 * A diagram's canvas made bigger or smaller (SVG_DIAGRAMS, the canvas): the
 * `<svg>` at `path` below slide N's element `index` given `viewBox` `{ x, y,
 * w, h }`, the room the drawing has, and, when the page sends them, the
 * `width` (and `height`) it is drawn at on the slide, so more room does not
 * shrink what is drawn. Only those attributes change, each where it stands,
 * `viewBox` keeping the casing the file wrote it in. Numbers only: a size is
 * positive, and the canvas never smaller than 1 unit.
 */
export function setDiagramCanvas(html, slide, index, { path = [], tag = 'svg', viewBox, width = null, height = null }) {
  checkPath(path);
  const v = viewBox ?? {};
  const [x, y, w, h] = ['x', 'y', 'w', 'h'].map((k) => coordOf(v[k]));
  if (![x, y, w, h].every(Number.isFinite) || w < 1 || h < 1) throw badRequest('a canvas is x, y, a width and a height, the sizes at least 1');
  const size = (n, what) => {
    if (n === null || n === undefined) return null;
    const c = coordOf(n);
    if (!Number.isFinite(c) || c < 1 || c > 4096) throw badRequest(`not a ${what} on the slide: ${String(n).slice(0, 20)}`);
    return formatCoord(c);
  };
  const wOn = size(width, 'width'); const hOn = size(height, 'height');
  const e = openElement(html, slide, index);
  e.edit(path, tag, (attrs, at) => {
    if (at.found !== 'svg') throw badRequest(`a canvas is a diagram's <svg>, not a <${at.found}>`);
    if (/\sdata-chart\b/i.test(attrs)) throw badRequest('a chart draws itself from its data');
    const value = [x, y, w, h].map(formatCoord).join(' ');
    // the name as the file wrote it (`viewBox`, or `viewbox`), and `viewBox` when it had none
    let out = attrOf(attrs, 'viewbox') !== null ? withAttr(attrs, 'viewbox', value) : withAttr(attrs, 'viewBox', value);
    if (wOn !== null) out = withAttr(out, 'width', wOn);
    if (hOn !== null) out = withAttr(out, 'height', hOn);
    return out;
  });
  return e.html();
}

// ── a diagram's shapes: moved, resized, added, duplicated (SVG_DIAGRAMS) ────
// Write mode drags a box, pulls a handle, adds a shape from the element menu
// and duplicates one. The page shows each at once; these are what the file
// gets. Like the colour card's writes they are addressed by the FILE's path
// below the slide's element and the tag the page saw there (a mismatch is a
// 409, never a guess), and they change the file textually: one attribute
// where it stands, or one node's markup inserted on its own line at the
// indentation its neighbours have, so every other byte of the diagram stays.

/** Attributes a move or a resize writes, and the ones that can never be negative. */
const GEOMETRY_ATTRS = new Set(['x', 'y', 'width', 'height', 'cx', 'cy', 'r', 'rx', 'ry', 'x1', 'y1', 'x2', 'y2', 'transform', 'd', 'points', 'data-along']);
/** The attributes that are a shape of their own, and the only tags that may carry them. */
const SHAPE_DATA = { d: new Set(['path']), points: new Set(['polyline', 'polygon']) };
const NON_NEGATIVE = new Set(['width', 'height', 'r', 'rx', 'ry']);
/** What a `null` takes off: a box's rounded corners. */
const CORNER_ATTRS = new Set(['rx', 'ry']);
/** The drawn nodes of a diagram that have a geometry to write (a label's line moves with it). */
const DIAGRAM_NODES = new Set(['rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'path', 'text', 'tspan', 'image', 'use', 'g', 'foreignobject']);
/** A coordinate as a page may send it: a number, at most one decimal written. */
const COORD = /^-?\d{1,6}(?:\.\d+)?$/;
const MAX_COORD = 100000;

/** `v` as a coordinate, or NaN: a finite number (or the text of one) within reach of any diagram. */
function coordOf(v) {
  const n = typeof v === 'number' ? v : (typeof v === 'string' && COORD.test(v.trim()) ? Number(v) : NaN);
  return Number.isFinite(n) && Math.abs(n) <= MAX_COORD ? n : NaN;
}
/** A coordinate as the file gets it: rounded to one decimal, no trailing `.0`, never `-0`. */
export const formatCoord = (n) => {
  const r = Math.round(n * 10) / 10;
  return String(Object.is(r, -0) ? 0 : r);
};

const LEADING_TRANSLATE = /^\s*translate\(\s*([^)]*)\)\s*/i;
const TRANSLATE_VALUE = /^translate\(\s*(-?\d{1,6}(?:\.\d+)?)(?:\s*[\s,]\s*(-?\d{1,6}(?:\.\d+)?))?\s*\)$/;

/** The leading `translate()` of a `transform`, `{ x, y }` (0, 0 when it has none). */
export function translateOf(transform) {
  const m = LEADING_TRANSLATE.exec(String(transform ?? ''));
  if (!m) return { x: 0, y: 0 };
  const [a = 0, b = 0] = m[1].split(/[\s,]+/).filter(Boolean).map(Number);
  return { x: Number.isFinite(a) ? a : 0, y: Number.isFinite(b) ? b : 0 };
}

/**
 * `transform` with its leading `translate()` made `translate(x y)`: replaced
 * where there is one (its comma kept when it had one), put in front of the
 * rest when there is none, so a `rotate()` or a `scale()` the author wrote is
 * never lost. A move back to (0, 0) takes the translate off; '' is no
 * transform left at all.
 */
export function withTranslate(transform, x, y) {
  const t = String(transform ?? '');
  const m = LEADING_TRANSLATE.exec(t);
  const rest = (m ? t.slice(m[0].length) : t).trim();
  const sep = m && m[1].includes(',') ? ', ' : ' ';
  const tr = x === 0 && y === 0 ? '' : `translate(${formatCoord(x)}${sep}${formatCoord(y)})`;
  return [tr, rest].filter(Boolean).join(' ');
}

// A wire's own geometry (SVG_DIAGRAMS, connectors): path data and a list of
// points, each in a closed shape. Path data is absolute M, L, H, V, C, Q and
// Z with numbers only (no arcs, no relative commands, no exponents), and is
// written back in one canonical spelling, `M 10 20 L 30 40`, the spelling
// the page routes in, so the file and the page agree byte for byte.
const PATH_ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, Q: 4, Z: 0 };
const MAX_PATH_COMMANDS = 200;
const MAX_POINTS = 500;

/** Path data in its canonical spelling, or a refusal saying what it cannot be. */
export function pathDataValue(value) {
  const src = String(value ?? '').trim();
  if (src.length > 6000 || !/^[MLHVCQZ\s\d.,-]*$/.test(src)) throw badRequest(`path data is absolute M, L, H, V, C, Q and Z with numbers: ${src.slice(0, 40)}`);
  const tokens = src.match(/[MLHVCQZ]|-?\d+(?:\.\d+)?/g) ?? [];
  if (tokens.join('').length !== src.replace(/[\s,]/g, '').length) throw badRequest(`not path data: ${src.slice(0, 40)}`);
  if (tokens[0] !== 'M') throw badRequest('path data starts with M');
  const out = [];
  let cmd = null; let args = [];
  const flush = () => {
    if (!cmd) return;
    const n = PATH_ARGS[cmd];
    if (n === 0) { if (args.length) throw badRequest('Z takes no numbers'); out.push('Z'); return; }
    if (!args.length || args.length % n) throw badRequest(`${cmd} takes ${n} number${n === 1 ? '' : 's'} at a time`);
    for (let i = 0; i < args.length; i += n) out.push(`${cmd} ${args.slice(i, i + n).map(formatCoord).join(' ')}`);
  };
  for (const t of tokens) {
    if (t in PATH_ARGS) { flush(); cmd = t; args = []; continue; }
    const n = coordOf(t);
    if (!Number.isFinite(n)) throw badRequest(`not a coordinate: ${t.slice(0, 20)}`);
    args.push(n);
  }
  flush();
  if (out.length > MAX_PATH_COMMANDS) throw badRequest('too long a path');
  return out.join(' ');
}

/** A list of points in its canonical spelling, `x,y x,y`, or a refusal. */
export function pointsValue(value) {
  const nums = String(value ?? '').trim().split(/[\s,]+/).filter(Boolean);
  if (nums.length < 4 || nums.length % 2 || nums.length > 2 * MAX_POINTS) throw badRequest('points are pairs of numbers, two pairs at least');
  const n = nums.map(coordOf);
  if (n.some((v) => !Number.isFinite(v))) throw badRequest(`not a list of coordinates: ${String(value).slice(0, 40)}`);
  const out = [];
  for (let i = 0; i < n.length; i += 2) out.push(`${formatCoord(n[i])},${formatCoord(n[i + 1])}`);
  return out.join(' ');
}

/** One geometry value as the file gets it, or a refusal naming what was sent. */
function geometryValue(attr, value) {
  if (attr === 'd') return pathDataValue(value);
  // where a wire's label sits along it (SVG_DIAGRAMS): a fraction of its length
  if (attr === 'data-along') {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 1) throw badRequest(`a label sits 0 to 1 along its wire, not: ${String(value).slice(0, 20)}`);
    return String(Math.round(n * 1000) / 1000);
  }
  if (attr === 'points') return pointsValue(value);
  if (attr === 'transform') {
    const m = TRANSLATE_VALUE.exec(String(value ?? '').trim());
    const x = m ? coordOf(m[1]) : NaN; const y = m ? coordOf(m[2] ?? '0') : NaN;
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw badRequest(`a move is written as translate(x y), not: ${String(value).slice(0, 40)}`);
    return { x, y };
  }
  const n = coordOf(value);
  if (!Number.isFinite(n)) throw badRequest(`not a coordinate: ${String(value).slice(0, 40)}`);
  if (NON_NEGATIVE.has(attr) && n < 0) throw badRequest(`${attr} cannot be negative`);
  return formatCoord(n);
}

/**
 * Move or resize nodes of a diagram (SVG_DIAGRAMS): slide N's element
 * `index`, each edit `{ path, tag, attr, value }` addressed the way
 * setElementStyles addresses one, all of them ONE write (so `Z` takes a box
 * and the label that moved with it back in one press). `attr` is one of a
 * closed set, `x` `y` `width` `height` `cx` `cy` `r` `rx` `ry` `x1` `y1` `x2`
 * `y2` (a number, written to at most one decimal; a size never negative) or
 * `transform`, whose value is `translate(x y)`: the translate the node is to
 * have, which REPLACES a leading translate the file has and is put in front
 * of whatever else the transform says (a `rotate()` survives the move), and
 * `translate(0 0)` takes it off again. A connector's own geometry is `d` on a
 * path (pathDataValue) or `points` on a polyline or a polygon (pointsValue),
 * so a move re-routes the wires it drags along in the same write. Only nodes
 * inside an `<svg>` are written, and only the one attribute's text changes.
 * An edit `{ path, tag: 'text', was, lines }` writes a label's lines instead
 * (setElementLines): a resize that re-wraps the label on the shape it resized.
 */
export function setElementGeometry(html, slide, index, edits) {
  // several shapes moved together, their wires and labels with them, are one write (SVG_DIAGRAMS)
  if (!Array.isArray(edits) || !edits.length || edits.length > 600) throw badRequest('bad edits');
  let e = openElement(html, slide, index);
  for (const ed of edits) {
    // a label re-wrapped by the resize of its shape: its lines, in the same write (SVG_DIAGRAMS)
    if (ed && Array.isArray(ed.lines)) {
      e = openElement(setElementLines(e.html(), slide, index, { path: ed.path, tag: ed.tag ?? 'text', was: ed.was, lines: ed.lines }), slide, index);
      continue;
    }
    if (!GEOMETRY_ATTRS.has(ed?.attr)) throw badRequest(`not an attribute this server moves: ${String(ed?.attr).slice(0, 40)}`);
    // a box's corners squared again (Corners ▸ square): its rx and ry taken off
    if (ed.value === null && CORNER_ATTRS.has(ed.attr)) {
      e.edit(ed.path, ed.tag, (attrs, at) => {
        if (!at.inSvg || at.found !== 'rect') throw badRequest(`only a box's corners are squared, not a <${at.found}>'s`);
        return withAttr(attrs, ed.attr, null);
      });
      continue;
    }
    const value = geometryValue(ed.attr, ed.value);
    e.edit(ed.path, ed.tag, (attrs, at) => {
      if (!at.inSvg || !DIAGRAM_NODES.has(at.found)) throw badRequest(`not a node of a diagram: <${at.found}>`);
      if (SHAPE_DATA[ed.attr] && !SHAPE_DATA[ed.attr].has(at.found)) throw badRequest(`a <${at.found}> has no ${ed.attr}`);
      return ed.attr === 'transform' ? withAttr(attrs, 'transform', withTranslate(attrOf(attrs, 'transform'), value.x, value.y) || null)
        : withAttr(attrs, ed.attr, value);
    });
  }
  return e.html();
}

// ── a copy, moved by a step ──────────────────────────────────────────────────

/** A list of numbers (`x="10 20"`), each moved by `d`; null when it is not one. */
function shiftList(v, d) {
  if (v === null) return formatCoord(d);
  const nums = String(v).trim().split(/[\s,]+/);
  if (!nums.length || nums.some((n) => !COORD.test(n))) return null;
  return nums.map((n) => formatCoord(Number(n) + d)).join(' ');
}

/** `points` moved by (dx, dy), pair by pair; null when it is not a list of numbers. */
export function shiftPoints(points, dx, dy) {
  const nums = String(points ?? '').trim().split(/[\s,]+/).filter(Boolean);
  if (!nums.length || nums.length % 2 || nums.some((n) => !COORD.test(n))) return null;
  const out = [];
  for (let i = 0; i < nums.length; i += 2) out.push(`${formatCoord(Number(nums[i]) + dx)},${formatCoord(Number(nums[i + 1]) + dy)}`);
  return out.join(' ');
}

/**
 * A path's `d` moved by (dx, dy): every ABSOLUTE coordinate shifted (an arc's
 * radii and flags, and relative commands, are not positions), the first
 * moveto included even when it is relative, since it is taken from the
 * origin. Null when `d` holds something this does not read.
 */
export function shiftPathData(d, dx, dy) {
  const src = String(d ?? '');
  if (!/^\s*[mM]/.test(src)) return null;
  // per command, which of its numbers are x (1) and y (2) when absolute
  const ROLE = { M: [1, 2], L: [1, 2], T: [1, 2], H: [1], V: [2], C: [1, 2, 1, 2, 1, 2], S: [1, 2, 1, 2], Q: [1, 2, 1, 2], A: [0, 0, 0, 0, 0, 1, 2], Z: [] };
  let cmd = null; let k = 0; let first = true; let bad = false;
  // each number replaced where it stands, so the path keeps its own spacing
  const out = src.replace(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g, (t) => {
    if (/^[a-zA-Z]$/.test(t)) {
      if (!(t.toUpperCase() in ROLE)) bad = true;
      cmd = t; k = 0;
      return t;
    }
    const roles = cmd && ROLE[cmd.toUpperCase()];
    if (!roles?.length) { bad = true; return t; }
    const role = roles[k % roles.length];
    const absolute = cmd === cmd.toUpperCase() || (first && cmd === 'm' && k < 2);
    k++;
    if (k >= 2 && /^m$/i.test(cmd)) first = false;
    const by = !absolute ? 0 : role === 1 ? dx : role === 2 ? dy : 0;
    return by ? formatCoord(Number(t) + by) : t;
  });
  return bad || /[^\s\d.,eE+\-a-zA-Z]/.test(src) ? null : out;
}

/**
 * A node's source moved by (dx, dy), in the geometry it already uses: `x`/`y`
 * on a rect, text, image, use; `cx`/`cy` on a circle or an ellipse; the two
 * ends of a line; a leading translate on a group, a path, a polygon. A BUILD
 * STEP owns its transform (the build's CSS sets it while it plays, and a
 * transform it writes would be overridden), so one that would move by a
 * translate moves what it holds instead: a group's children each by their
 * own geometry, a polygon's points, a path's coordinates.
 */
function shiftSource(src, dx, dy, { step = false } = {}) {
  const tag = /^<([a-zA-Z][\w:-]*)/.exec(src)?.[1]?.toLowerCase();
  const { attrs, close, rest } = splitOpenTag(src);
  const set = (head, pairs) => pairs.reduce((h, [name, d]) => {
    const moved = shiftList(attrOf(h, name), d);
    if (moved === null) throw badRequest(`<${tag}> has a ${name} this cannot move`);
    return withAttr(h, name, moved);
  }, head);
  const translate = (head) => {
    const t = attrOf(head, 'transform');
    const { x, y } = translateOf(t);
    return withAttr(head, 'transform', withTranslate(t, x + dx, y + dy) || null);
  };
  if (['rect', 'image', 'use', 'foreignobject'].includes(tag)) return set(attrs, [['x', dx], ['y', dy]]) + close + rest;
  if (tag === 'circle' || tag === 'ellipse') return set(attrs, [['cx', dx], ['cy', dy]]) + close + rest;
  if (tag === 'line') return set(attrs, [['x1', dx], ['y1', dy], ['x2', dx], ['y2', dy]]) + close + rest;
  if (tag === 'text' || tag === 'tspan') {
    // a label's lines that are placed themselves move with it
    const inner = rest.replace(/<tspan\b[^>]*>/gi, (open) => {
      let o = open;
      for (const [name, d] of [['x', dx], ['y', dy]]) {
        if (attrOf(o, name) === null) continue;
        const moved = shiftList(attrOf(o, name), d);
        if (moved === null) throw badRequest(`a line of this label has a ${name} this cannot move`);
        o = withAttr(o, name, moved);
      }
      return o;
    });
    return set(attrs, [['x', dx], ['y', dy]]) + close + inner;
  }
  if (!step) return translate(attrs) + close + rest;
  if (tag === 'polygon' || tag === 'polyline') {
    const pts = shiftPoints(attrOf(attrs, 'points'), dx, dy);
    if (pts === null) throw badRequest(`<${tag}> has points this cannot move`);
    return withAttr(attrs, 'points', pts) + close + rest;
  }
  if (tag === 'path') {
    const d = shiftPathData(attrOf(attrs, 'd'), dx, dy);
    if (d === null) throw badRequest('<path> has a d this cannot move');
    return withAttr(attrs, 'd', d) + close + rest;
  }
  if (tag === 'g' || tag === 'a') {
    let out = src;
    // from the last child back, so the offsets before each are still good
    for (const kid of elementChildRanges(src).reverse()) {
      out = out.slice(0, kid.start) + shiftSource(out.slice(kid.start, kid.end), dx, dy) + out.slice(kid.end);
    }
    return out;
  }
  throw badRequest(`<${tag}> cannot be moved`);
}

/** A copy's markup with every `id` taken off: two nodes with one id would be one target for every `url(#…)`. */
const withoutIds = (src) => src.replace(/<[a-zA-Z][^<>]*>/g, (open) => attrList(open.replace(/\/?>$/, '')).filter((a) => a.name === 'id')
  .reverse().reduce((o, a) => o.slice(0, a.start) + o.slice(a.end), open));

// ── the markup the server owns for each kind of new shape ───────────────────

/** An svg's coordinate box: its viewBox, else its width and height, else 800 × 450. */
function viewBoxOf(svgAttrs) {
  const vb = String(attrOf(svgAttrs, 'viewbox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) return { x: vb[0], y: vb[1], w: vb[2], h: vb[3] };
  const w = parseFloat(attrOf(svgAttrs, 'width')); const h = parseFloat(attrOf(svgAttrs, 'height'));
  return { x: 0, y: 0, w: w > 0 ? w : 800, h: h > 0 ? h : 450 };
}

const NOT_DRAWN = new Set(['defs', 'marker', 'mask', 'clippath', 'pattern', 'symbol', 'lineargradient', 'radialgradient', 'filter', 'style', 'title', 'desc', 'metadata', 'animate', 'animatemotion', 'animatetransform', 'set']);

/** Every node an svg's source draws, in paint order: `{ tag, attrs, src, start, end, path, at }`, `at` the translate it sits under. */
function drawnNodes(svgSrc) {
  const out = [];
  const walk = (src, base, path, at) => {
    elementChildRanges(src).forEach((k, i) => {
      const s = src.slice(k.start, k.end);
      const tag = k.tag;
      if (NOT_DRAWN.has(tag)) return;
      const { attrs } = splitOpenTag(s);
      const t = translateOf(attrOf(attrs, 'transform'));
      const node = { tag, attrs, src: s, start: base + k.start, end: base + k.end, path: [...path, i], at };
      out.push(node);
      if (tag === 'g' || tag === 'a') walk(s, base + k.start, [...path, i], { x: at.x + t.x, y: at.y + t.y });
    });
  };
  walk(svgSrc, 0, [], { x: 0, y: 0 });
  return out;
}

const num = (attrs, name, dflt = 0) => { const v = parseFloat(attrOf(attrs, name)); return Number.isFinite(v) ? v : dflt; };
/** Where a node's middle is, in the svg's coordinates (its group translates added). */
function middleOf(n) {
  const a = n.attrs; const t = translateOf(attrOf(a, 'transform'));
  const at = { x: n.at.x + t.x, y: n.at.y + t.y };
  switch (n.tag) {
    case 'rect': case 'image': case 'use': return { x: at.x + num(a, 'x') + num(a, 'width') / 2, y: at.y + num(a, 'y') + num(a, 'height') / 2 };
    case 'circle': case 'ellipse': return { x: at.x + num(a, 'cx'), y: at.y + num(a, 'cy') };
    case 'line': return { x: at.x + (num(a, 'x1') + num(a, 'x2')) / 2, y: at.y + (num(a, 'y1') + num(a, 'y2')) / 2 };
    case 'text': return { x: at.x + num(a, 'x'), y: at.y + num(a, 'y') };
    case 'polygon': case 'path': {
      const b = shapeBox(n.tag === 'path' ? 'd' : 'points', attrOf(a, n.tag === 'path' ? 'd' : 'points'));
      return b ? { x: at.x + b.x + b.w / 2, y: at.y + b.y + b.h / 2 } : null;
    }
    default: return null;
  }
}
/** The node of `list` nearest `at` (the last one when there is no `at`), or null. */
function nearest(list, at) {
  if (!list.length) return null;
  if (!at) return list.at(-1);
  let best = null; let d = Infinity;
  for (const n of list) {
    const m = n.middle ?? middleOf(n);
    if (!m) continue;
    const e = Math.hypot(m.x - at.x, m.y - at.y);
    if (e < d) { d = e; best = n; }
  }
  return best ?? list.at(-1);
}

/** Attributes not copied from a model onto a new shape: who it is, where it is, which build and concept it belongs to. */
const NOT_COPIED = /^(?:id|transform|x|y|x1|y1|x2|y2|cx|cy|dx|dy|points|d|data-build.*|data-concept|data-draw-.*|data-ds-.*|data-nest-fill|data-node|data-from|data-to|data-route|aria-.*|role)$/;
/**
 * An open tag for `tag` written like `modelAttrs`: its attributes that are
 * look, not place, in its order, with `place` (where the new node is) put
 * where the model has those attributes and after them otherwise; a `place`
 * value of null leaves the model's out.
 */
function openTag(tag, modelAttrs, place) {
  let head = `<${tag}`;
  const used = new Set();
  for (const a of modelAttrs ? attrList(modelAttrs) : []) {
    if (a.name in place) {
      used.add(a.name);
      if (place[a.name] !== null) head += ` ${a.written}="${escapeHtml(place[a.name])}"`;
      continue;
    }
    if (NOT_COPIED.test(a.name)) continue;
    head += a.raw === null ? ` ${a.written}` : ` ${a.written}=${a.raw}`;
  }
  for (const [k, v] of Object.entries(place)) if (!used.has(k) && v !== null && v !== undefined) head += ` ${k}="${escapeHtml(v)}"`;
  return head;
}

const ARROW_ID = 'dl-arrow';
/** The shipped arrowhead (SVG_DIAGRAMS, Arrowheads), in the diagram's ink. */
const arrowMarker = (id, orient = 'auto') => `<marker id="${id}" markerWidth="6" markerHeight="4" refX="5" refY="2" orient="${orient}"><polygon points="0 0, 6 2, 0 4" style="fill: var(--d-stroke)"/></marker>`;

/** Every `<marker>` an svg's source defines: `{ id, orient }`. */
function markersIn(svgSrc) {
  return [...svgSrc.matchAll(/<marker\b[^>]*>/gi)].map((m) => {
    const head = m[0].replace(/\/?>$/, '');
    return { id: attrOf(head, 'id'), orient: String(attrOf(head, 'orient') ?? '').trim() };
  }).filter((m) => m.id);
}

/**
 * The arrowhead a wire in this svg ends in, as `url(#id)`: `prefer` (the
 * model's own) when there is one, else the marker another wire of the
 * diagram ends in, else the first the svg defines, else the shipped one,
 * added to its `<defs>` (`defs` says where). `start` asks for a head at a
 * wire's START: a marker oriented `auto-start-reverse` (the shipped one so
 * oriented when the svg has none), so it points away from the line.
 */
function arrowheadFor(svgSrc, lay, path, { prefer = null, start = false } = {}) {
  const markers = markersIn(svgSrc);
  let id = null;
  if (start) id = markers.find((m) => m.orient === 'auto-start-reverse')?.id ?? null;
  else {
    if (prefer) return { svgSrc, defs: null, marker: prefer };
    const used = /\smarker-end\s*=\s*["']\s*url\(\s*#([^)'"\s]+)\s*\)/i.exec(svgSrc)?.[1];
    id = (used && markers.some((m) => m.id === used) ? used : null) ?? markers[0]?.id ?? null;
  }
  if (id) return { svgSrc, defs: null, marker: `url(#${id})` };
  const taken = new Set([...svgSrc.matchAll(/\sid\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]));
  const base = start ? `${ARROW_ID}-start` : ARROW_ID;
  id = base;
  for (let k = 2; taken.has(id); k++) id = `${base}-${k}`;
  const out = withMarker(svgSrc, arrowMarker(id, start ? 'auto-start-reverse' : 'auto'), lay, path);
  return { svgSrc: out.svgSrc, defs: out.defs, marker: `url(#${id})` };
}

/** `markup` put last in the svg, on a line of its own at its siblings' indentation: the svg's source, and the new child's index. */
function appendToSvg(svgSrc, markup, lay, svgIndent) {
  const kids = elementChildRanges(svgSrc);
  const last = kids.at(-1);
  const where = last ? last.end : svgSrc.toLowerCase().lastIndexOf('</svg');
  const lead = lay.lines ? `\n${lay.indent}` : '';
  const trail = !last && lay.lines ? `\n${svgIndent}` : '';
  return { svgSrc: svgSrc.slice(0, where) + lead + markup + trail + svgSrc.slice(where), index: kids.length };
}

/** The indentation of the line the svg at `at` starts on, read in the slide (the svg may be the element itself). */
const svgIndentOf = (e, at) => /^[ \t]*/.exec(e.lead(at))[0];

/** How the svg's children are laid out: on their own lines (and how far in), or all on one. */
function layoutOf(svgSrc, svgLineIndent) {
  const kids = elementChildRanges(svgSrc);
  const indentAt = (at) => {
    const ls = svgSrc.lastIndexOf('\n', at - 1);
    const lead = svgSrc.slice(ls + 1, at);
    return ls >= 0 && /^[ \t]*$/.test(lead) ? lead : null;
  };
  const kid = kids.find((k) => indentAt(k.start) !== null);
  const indent = kid ? indentAt(kid.start) : null;
  const lines = indent !== null;
  const unit = lines && indent.startsWith(svgLineIndent) && indent.length > svgLineIndent.length ? indent.slice(svgLineIndent.length) : '  ';
  return { kids, lines, indent: lines ? indent : `${svgLineIndent}  `, unit };
}

/**
 * Add a shape to a diagram (SVG_DIAGRAMS): the `<svg>` at `path` below slide
 * N's element `index` gets, as its last child, one of four kinds whose markup
 * this server owns, centred on `at` (the svg's own coordinates; its viewBox
 * centre without one):
 *
 *   box      a group of a rect and a centred label, the way the nearest box
 *            in this diagram is written when it has one (its look, not its
 *            place, its concept or its build), else in theme tokens only
 *   ellipse  likewise from the nearest ellipse
 *   label    a text, from the nearest label
 *   line     a line ending in an arrowhead: the marker the svg already
 *            defines, or the shipped one added to its `<defs>`
 *   diamond, hexagon, cylinder, document, note, cloud
 *            a group of one shape marked `data-shape` (its geometry from
 *            shapeGeometry, shared/diagram-shapes.mjs) and a centred label,
 *            the look and the size of the nearest of its kind, else of the
 *            nearest box, else theme tokens
 *
 * Returns `{ html, added: { path, html }, defs }`: the deck, the new node's
 * path and markup (the page puts the same node on the slide), and, when an
 * arrowhead had to be added, where (`{ path, html, created }`: a new
 * `<defs>`, or a marker appended to the one there).
 */
export const SHAPE_KINDS = ['box', 'ellipse', 'label', 'line', ...Object.keys(SHAPES)];
export function addDiagramShape(html, slide, index, { path, tag = 'svg', kind, at = null }) {
  if (!SHAPE_KINDS.includes(kind)) throw badRequest(`not a shape this server adds: ${String(kind).slice(0, 20)}`);
  if (at !== null && (typeof at !== 'object' || !Number.isFinite(coordOf(at.x)) || !Number.isFinite(coordOf(at.y)))) throw badRequest('bad position');
  const e = openElement(html, slide, index);
  const node = e.at(path, tag);
  if (node.found !== 'svg') throw badRequest(`shapes are added to a diagram's <svg>, not a <${node.found}>`);
  let svgSrc = e.src(node);
  const { attrs: svgAttrs, close: svgClose } = splitOpenTag(svgSrc);
  if (svgClose.endsWith('/>')) throw badRequest('this <svg> is empty and self-closed: give it a closing tag first');
  if (/\sdata-chart\b/i.test(svgAttrs)) throw badRequest('a chart draws itself from its data');
  const vb = viewBoxOf(svgAttrs);
  const c = at ? { x: coordOf(at.x), y: coordOf(at.y) } : { x: vb.x + vb.w / 2, y: vb.y + vb.h / 2 };
  const f = formatCoord;
  // the svg's own indentation, read in the slide (the svg may be the element itself)
  const svgIndent = svgIndentOf(e, node);
  const lay = layoutOf(svgSrc, svgIndent);
  const drawn = drawnNodes(svgSrc);
  const inner = lay.lines ? `\n${lay.indent}${lay.unit}` : '';
  const outer = lay.lines ? `\n${lay.indent}` : '';
  let markup;
  let defs = null;
  // a box group: one shape and its labels; `which` says what the shape must be
  const boxGroups = (which) => drawn.filter((n) => n.tag === 'g').map((g) => {
    const kids = drawnNodes(g.src).filter((k) => k.path.length === 1);
    const shapes = kids.filter((k) => k.tag !== 'text'); const texts = kids.filter((k) => k.tag === 'text');
    if (shapes.length !== 1 || !texts.length || !which(shapes[0])) return null;
    const rect = { ...shapes[0], at: { x: 0, y: 0 } };
    const m = middleOf(rect);
    if (!m) return null;
    const t = translateOf(attrOf(g.attrs, 'transform'));
    return { g, rect, text: texts[0], middle: { x: g.at.x + t.x + m.x, y: g.at.y + t.y + m.y }, local: m };
  }).filter(Boolean);
  const isBox = (k) => k.tag === 'rect';
  if (Object.hasOwn(SHAPES, kind)) {
    // the nearest of its kind gives its look and its size; else the nearest box its look, its size kept to its height
    const own = nearest(boxGroups((k) => attrOf(k.attrs, 'data-shape') === kind), at && c);
    const model = own ?? nearest(boxGroups(isBox), at && c);
    const sized = own ? shapeBox(SHAPES[kind] === 'path' ? 'd' : 'points', attrOf(own.rect.attrs, SHAPES[kind] === 'path' ? 'd' : 'points')) : null;
    const w = sized?.w ?? (model ? num(model.rect.attrs, 'width', 160) : Math.round(vb.w * 0.2));
    const h = sized?.h ?? (model ? num(model.rect.attrs, 'height', 64) : Math.round(w * 0.5));
    const geom = shapeGeometry(kind, { x: c.x - w / 2, y: c.y - h / 2, w, h });
    const drop = { x: null, y: null, width: null, height: null, rx: null, ry: null, points: null, d: null };
    const shape = model
      ? openTag(geom.tag, model.rect.attrs, { ...drop, 'data-shape': kind, [geom.attr]: geom.value })
      : openTag(geom.tag, null, { 'data-shape': kind, [geom.attr]: geom.value, style: 'fill: var(--d-fill-1); stroke: var(--d-stroke)', 'stroke-width': '2' });
    const label = labelModel(drawn, c);
    const text = model
      ? openTag('text', model.text.attrs, { x: f(c.x), y: f(c.y) })
      : openTag('text', label?.attrs ?? null, { x: f(c.x), y: f(c.y), 'text-anchor': 'middle', 'dominant-baseline': 'central',
        ...(label ? {} : { 'font-size': f(Math.max(8, Math.round(h * 0.3))), style: 'fill: var(--d-text)' }) });
    const g = model ? openTag('g', model.g.attrs, {}) : '<g';
    markup = `${g}>${inner}${shape}/>${inner}${text}>${SHAPE_LABELS[kind]}</text>${outer}</g>`;
  } else if (kind === 'box') {
    // a box is a group holding one rect and its labels
    const boxes = boxGroups(isBox);
    const model = nearest(boxes, at && c);
    const w = model ? num(model.rect.attrs, 'width', 160) : Math.round(vb.w * 0.2);
    const h = model ? num(model.rect.attrs, 'height', 64) : Math.round(w * 0.4);
    const rect = model
      ? openTag('rect', model.rect.attrs, { x: f(c.x - w / 2), y: f(c.y - h / 2), width: f(w), height: f(h) })
      : openTag('rect', null, { x: f(c.x - w / 2), y: f(c.y - h / 2), width: f(w), height: f(h), rx: f(Math.round(h * 0.15)),
        style: 'fill: var(--d-fill-1); stroke: var(--d-stroke)', 'stroke-width': '2' });
    // the label sits where the model's sits on its box: its centre, usually
    const off = model ? { x: num(model.text.attrs, 'x') - model.local.x, y: num(model.text.attrs, 'y') - model.local.y } : { x: 0, y: 0 };
    const label = labelModel(drawn, c);
    const text = model
      ? openTag('text', model.text.attrs, { x: f(c.x + off.x), y: f(c.y + off.y) })
      : openTag('text', label?.attrs ?? null, { x: f(c.x), y: f(c.y), 'text-anchor': 'middle', 'dominant-baseline': 'central',
        ...(label ? {} : { 'font-size': f(Math.max(8, Math.round(h * 0.3))), style: 'fill: var(--d-text)' }) });
    const g = model ? openTag('g', model.g.attrs, {}) : '<g';
    markup = `${g}>${inner}${rect}/>${inner}${text}>Box</text>${outer}</g>`;
  } else if (kind === 'ellipse') {
    const model = nearest(drawn.filter((n) => n.tag === 'ellipse'), at && c);
    const rx = model ? num(model.attrs, 'rx', 70) : Math.round(vb.w * 0.09);
    const ry = model ? num(model.attrs, 'ry', 40) : Math.round(rx * 0.6);
    markup = (model ? openTag('ellipse', model.attrs, { cx: f(c.x), cy: f(c.y), rx: f(rx), ry: f(ry) })
      : openTag('ellipse', null, { cx: f(c.x), cy: f(c.y), rx: f(rx), ry: f(ry), style: 'fill: var(--d-fill-2); stroke: var(--d-stroke)', 'stroke-width': '2' })) + '/>';
  } else if (kind === 'label') {
    const model = labelModel(drawn, c);
    markup = `${model ? openTag('text', model.attrs, { x: f(c.x), y: f(c.y) })
      : openTag('text', null, { x: f(c.x), y: f(c.y), 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': f(Math.max(8, Math.round(vb.w * 0.025))), style: 'fill: var(--d-text)' })}>Label</text>`;
  } else {
    const model = nearest(drawn.filter((n) => n.tag === 'line'), at && c);
    const half = model ? Math.max(10, Math.hypot(num(model.attrs, 'x2') - num(model.attrs, 'x1'), num(model.attrs, 'y2') - num(model.attrs, 'y1')) / 2) : Math.round(vb.w * 0.075);
    // the arrowhead the diagram already has, else the shipped one in its <defs>
    let marker;
    ({ svgSrc, defs, marker } = arrowheadFor(svgSrc, lay, path, { prefer: model && attrOf(model.attrs, 'marker-end') }));
    markup = `${model ? openTag('line', model.attrs, { x1: f(c.x - half), y1: f(c.y), x2: f(c.x + half), y2: f(c.y), 'marker-end': marker })
      : openTag('line', null, { x1: f(c.x - half), y1: f(c.y), x2: f(c.x + half), y2: f(c.y), 'stroke-width': '2', style: 'stroke: var(--d-stroke)', 'marker-end': marker })}/>`;
  }
  // a diagram whose builds were frozen (front and back stamps every step) plays
  // its steps by key: a new one takes the next, so it arrives last, not mid-order
  if (/\sdata-build-order\s*=/i.test(svgSrc)) {
    const { parts, idx } = locateSlide(html, slide);
    const keys = [...parts[idx].matchAll(/\sdata-build-order\s*=\s*["']?(\d+)/gi)].map((m) => Number(m[1]));
    const head = /^<[a-z]+/i.exec(markup)[0];
    markup = `${head} data-build-order="${Math.max(0, ...keys) + 1}"${markup.slice(head.length)}`;
  }
  // last in the svg, on a line of its own at its siblings' indentation
  let at2;
  ({ svgSrc, index: at2 } = appendToSvg(svgSrc, markup, lay, svgIndent));
  e.splice(node.start, node.end, svgSrc);
  return { html: e.html(), added: { path: [...path, at2], html: markup }, defs };
}

/** The label a new one is written like: the nearest text, its look kept. */
function labelModel(drawn, c) {
  return nearest(drawn.filter((n) => n.tag === 'text'), c);
}

/** `svgSrc` with `marker` in its `<defs>` (one made first when it has none), and where it went. */
function withMarker(svgSrc, marker, lay, path) {
  const kids = elementChildRanges(svgSrc);
  const i = kids.findIndex((k) => k.tag === 'defs');
  if (i >= 0) {
    const k = kids[i];
    const d = svgSrc.slice(k.start, k.end);
    const { attrs, close } = splitOpenTag(d);
    if (close.endsWith('/>')) {
      const full = `${attrs}>${marker}</defs>`;
      return { svgSrc: svgSrc.slice(0, k.start) + full + svgSrc.slice(k.end), defs: { path: [...path, i], html: full, created: true, replaced: true } };
    }
    const n = elementChildRanges(d).length;
    const at = d.toLowerCase().lastIndexOf('</defs');
    const multi = /\n[ \t]*$/.test(d.slice(0, at));
    const ins = multi ? `${lay.unit}${marker}\n${lay.indent}` : marker;
    const into = multi ? d.slice(0, at) + ins + d.slice(at) : d.slice(0, at) + marker + d.slice(at);
    return { svgSrc: svgSrc.slice(0, k.start) + into + svgSrc.slice(k.end), defs: { path: [...path, i, n], html: marker, created: false } };
  }
  const full = `<defs>${marker}</defs>`;
  const first = kids[0];
  const at = first ? first.start : svgSrc.toLowerCase().lastIndexOf('</svg');
  const sep = lay.lines ? `\n${lay.indent}` : '';
  const ins = first ? full + sep : sep + full;
  return { svgSrc: svgSrc.slice(0, at) + ins + svgSrc.slice(at), defs: { path: [...path, 0], html: full, created: true } };
}

/**
 * Duplicate one node of a diagram (SVG_DIAGRAMS): the node at `path` below
 * slide N's element `index` is copied from the FILE, its ids taken off,
 * moved by `by` (`{ dx, dy }` in its own coordinates; a fiftieth of the
 * viewBox's width down and right without one) the way shiftSource moves a
 * node, and put right after it, on its own line when it stands on one. Its
 * node names are made its own (ownNames), so a copied pair of boxes and the
 * connector between them is a second pair joined by a second connector.
 * Returns `{ html, added: { path, html } }`.
 */
/**
 * Several nodes of a diagram duplicated in ONE write (SVG_DIAGRAMS), each as
 * duplicateDiagramNode duplicates one, right after itself: the last in the
 * file first, so each path still names what the page saw. Returns `{ html,
 * added: [{ path, html }] }`, in the order asked, each copy where it ends up.
 */
export function duplicateDiagramNodes(html, slide, index, nodes, { by = null } = {}) {
  if (!Array.isArray(nodes) || !nodes.length || nodes.length > 100) throw badRequest('bad nodes');
  for (const n of nodes) checkPath(n?.path);
  const later = (a, b) => { for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return b[i] - a[i]; return b.length - a.length; };
  const order = nodes.map((n, i) => ({ ...n, i })).sort((a, b) => later(a.path, b.path));
  let out = html;
  const added = [];
  for (const n of order) {
    const d = duplicateDiagramNode(out, slide, index, { path: n.path, tag: n.tag ?? null, by });
    out = d.html;
    added[n.i] = d.added;
  }
  // a copy put in before another's moves it one along among its siblings
  const final = added.map((a, i) => {
    const p = [...a.path];
    for (const m of nodes) {
      const q = m.path;
      if (m === nodes[i] || q.length !== p.length || q.slice(0, -1).join('.') !== p.slice(0, -1).join('.')) continue;
      if (q.at(-1) < nodes[i].path.at(-1)) p[p.length - 1] += 1;
    }
    return { path: p, html: a.html };
  });
  return { html: out, added: final };
}

export function duplicateDiagramNode(html, slide, index, { path, tag = null, by = null }) {
  checkPath(path, { nested: true });
  if (by !== null && (typeof by !== 'object' || !Number.isFinite(coordOf(by.dx)) || !Number.isFinite(coordOf(by.dy)))) throw badRequest('bad step');
  const e = openElement(html, slide, index);
  const at = e.at(path, tag);
  if (!at.inSvg || !DIAGRAM_NODES.has(at.found) || at.found === 'tspan') throw badRequest(`not a node of a diagram: <${at.found}>`);
  const step = by ? null : Math.max(4, Math.round(viewBoxOf(splitOpenTag(e.src(at.svg)).attrs).w / 50));
  const dx = by ? coordOf(by.dx) : step; const dy = by ? coordOf(by.dy) : step;
  const isStep = attrOf(splitOpenTag(e.src(at.parent)).attrs, 'data-build') !== null;
  const copy = ownNames(shiftSource(withoutIds(e.src(at)), dx, dy, { step: isStep }), e.src(at.svg));
  // on its own line when the original stands on one
  const lead = e.lead(at);
  e.splice(at.end, at.end, /^[ \t]*$/.test(lead) ? `\n${lead}${copy}` : copy);
  return { html: e.html(), added: { path: [...path.slice(0, -1), path.at(-1) + 1], html: copy } };
}

/**
 * A copy's markup without the ids the page would then have twice: every `id`
 * on an HTML element, and on an `<svg>` itself, goes; the ids INSIDE an svg
 * stay, since the engine scopes each diagram's ids to it (namespaceSvgIds)
 * and a copied diagram's arrowheads and gradients need their own.
 */
export function withoutPageIds(src) {
  return src.split(/(<svg\b[^>]*>[\s\S]*?<\/svg>)/i).map((part, i) => {
    if (!(i % 2)) return withoutIds(part);
    const gt = part.indexOf('>') + 1;
    return withoutIds(part.slice(0, gt)) + part.slice(gt);
  }).join('');
}

/**
 * Duplicate one element of slide N (PRESENTING_EDITING, Duplicate): element
 * `index`, or with `path` the node there below it (outside a diagram: a
 * diagram's node is duplicateDiagramNode's), copied from the FILE and put
 * right after it, on its own line(s) when it stands on its own. The copy
 * loses its ids (withoutPageIds) and its `data-node` names are made its own
 * (ownNames), so a copied diagram is a second diagram, not a second view of
 * the first. The slide's notes, a script or a style are not what it shows:
 * refused. Returns `{ html, index, path, markup }`: where the copy is, and
 * what it is.
 */
export function duplicateSlideElement(html, slide, index, { path = null, tag = null } = {}) {
  const nested = Array.isArray(path) && path.length > 0;
  if (path !== null) checkPath(path);
  const { seg, r } = locateElement(html, slide, index);
  if (!nested) {
    if (tag && r.tag !== String(tag).toLowerCase()) throw stale(`slide ${slide}: the page found <${tag}> at ${index}, the file has <${r.tag}> — reload and try again`);
    if (carriedChild(seg, r)) throw refusedMove(`the slide's ${r.tag === 'aside' ? 'notes and sources are' : `<${r.tag}> is`} not something it shows: nothing to duplicate`);
    // COMPARISON_SLIDES: a split slide has one pair, and a copy would be a third column
    if (splitColumns(seg)?.includes(index)) throw refusedMove('a column is not duplicated: a split slide has two columns, and a copy would make a third, which drops underneath as a footer. Duplicate what is inside the column instead');
  }
  const e = openElement(html, slide, index);
  const at = e.at(nested ? path : [], nested ? tag : null);
  if (nested && at.inSvg) throw badRequest('a node of a diagram is duplicated by the shape route');
  const copy = ownNames(withoutPageIds(e.src(at)), seg);
  // on its own line(s) when the original stands on its own
  const lead = e.lead(at);
  e.splice(at.end, at.end, /^[ \t]*$/.test(lead) ? `\n${lead}${copy}` : copy);
  return nested
    ? { html: e.html(), index, path: [...path.slice(0, -1), path.at(-1) + 1], markup: copy }
    : { html: e.html(), index: index + 1, path: [], markup: copy };
}

// ── connectors: wires that stay attached (SVG_DIAGRAMS) ─────────────────────
// A shape or a box group names itself `data-node`, a wire says which nodes it
// joins with `data-from` / `data-to` and how with `data-route`, and keeps real
// coordinates (the runtime routes it again at load: src/core/connectors.js).
// The page measures and routes, since only it can measure a label; the server
// validates every value it is sent and owns the markup: the names, the
// arrowheads, the element a wire becomes when it bends.

const WIRE_TAGS = new Set(['line', 'path', 'polyline']);
const NODE_TAGS = new Set(['g', 'rect', 'circle', 'ellipse', 'polygon', 'path', 'image', 'use', 'text', 'foreignobject']);
export const CONNECTOR_OPS = EDIT_ROUTES.postElementConnector.fields.op;
export const CONNECTOR_ROUTES = EDIT_ROUTES.postElementConnector.fields['route?'];
export const CONNECTOR_ARROWS = EDIT_ROUTES.postElementConnector.fields['arrows?'];
const LINE_GEOMETRY = ['x1', 'y1', 'x2', 'y2'];

/** The open tags of a source, each `{ head, close }` replaceable by a function of them. */
const eachOpenTag = (src, fn) => src.replace(/<[a-zA-Z][^<>]*>/g, (open) => {
  const close = /\/?>$/.exec(open)[0];
  return fn(open.slice(0, -close.length), close);
});
/** The node names a source uses, in order. */
function nodeNamesIn(src) {
  const out = [];
  eachOpenTag(src, (head) => { const n = attrOf(head, 'data-node'); if (n) out.push(n); return head; });
  return out;
}
/** A node's name from its words: lowercase, dashes between, a letter first, 32 characters at most. */
export function slugNode(label) {
  const s = String(label ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 32).replace(/-+$/, '');
  return /^[a-z]/.test(s) ? s : s ? `n-${s}`.slice(0, 32) : 'node';
}
/** `base`, or `base-2`, `base-3`… : the first `taken` does not have. */
function uniqueName(base, taken) {
  if (!taken.has(base)) return base;
  const stem = base.replace(/-\d+$/, '') || base;
  let k = 2;
  while (taken.has(`${stem}-${k}`)) k++;
  return `${stem}-${k}`;
}
/** The wire names a source uses (`data-wire`), in order. */
function wireNamesIn(src) {
  const out = [];
  eachOpenTag(src, (head) => { const n = attrOf(head, 'data-wire'); if (n) out.push(n); return head; });
  return out;
}

/**
 * A label on a wire (SVG_DIAGRAMS, a label on a wire): the wire named
 * `data-wire` when it is not, and a `<text data-on-wire>` naming it
 * appended last in its svg at `req.at`, the page's measure of its middle.
 */
function labelWire(e, { wPath, tag, svgPath, head, ends }, req) {
  const text = typeof req.text === 'string' ? req.text.replace(/\s+/g, ' ').trim() : '';
  if (!text || text.length > 120 || /[\u0000-\u001f\u007f]/.test(text)) throw badRequest('a wire\'s label is one line of at most 120 characters');
  const x = coordOf(req.at?.x); const y = coordOf(req.at?.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw badRequest('bad position');
  let svg = e.at(svgPath, 'svg');
  let name = attrOf(head, 'data-wire');
  if (name && new RegExp(`\\sdata-on-wire\\s*=\\s*["']${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`).test(e.src(svg))) throw badRequest('this wire has a label: double-click it to change its words');
  if (!name) {
    name = uniqueName(slugNode([ends.from, ends.to].filter(Boolean).join(' ') || 'wire'), new Set(wireNamesIn(e.src(svg))));
    e.edit(wPath, tag, (a) => withAttr(a, 'data-wire', name));
    svg = e.at(svgPath, 'svg');
  }
  let svgSrc = e.src(svg);
  const lay = layoutOf(svgSrc, svgIndentOf(e, svg));
  const drawn = drawnNodes(svgSrc);
  const c = { x, y };
  // the look of the diagram's other wire labels, else of its labels, else tokens and a halo
  const model = nearest(drawn.filter((n) => n.tag === 'text' && attrOf(n.attrs, 'data-on-wire') !== null), c);
  const place = { 'data-on-wire': name, x: formatCoord(x), y: formatCoord(y), 'text-anchor': 'middle', 'dominant-baseline': 'central', 'data-along': null };
  const markup = `${model ? openTag('text', model.attrs, place)
    : openTag('text', labelModel(drawn, c)?.attrs ?? null, { ...place, style: 'fill: var(--d-text); paint-order: stroke; stroke: var(--bg); stroke-width: 6px; stroke-linejoin: round' })}>${escapeHtml(text)}</text>`;
  let at;
  ({ svgSrc, index: at } = appendToSvg(svgSrc, markup, lay, svgIndentOf(e, svg)));
  e.splice(svg.start, svg.end, svgSrc);
  return { wire: { path: wPath, html: e.src(e.at(wPath, tag)) }, added: { path: [...svgPath, at], html: markup }, defs: [], named: { wire: name } };
}

/**
 * A token along a wire (BUILD_ENTRANCES, travel; Wire ▸ Send a token along
 * it): the wire named `data-wire` when it is not, and a build step
 * `<g data-build="travel" data-along-wire>` naming it appended last in its
 * svg, so it plays on a click of its own after the diagram's others. An
 * empty `<g>`: the token is the runtime's, drawn from the wire as it runs.
 */
function tokenWire(e, { wPath, tag, svgPath, head, ends }) {
  let svg = e.at(svgPath, 'svg');
  if (/\sdata-chart\b/i.test(splitOpenTag(e.src(svg)).attrs)) throw badRequest('a chart draws itself from its data');
  let name = attrOf(head, 'data-wire');
  if (!name) {
    name = uniqueName(slugNode([ends.from, ends.to].filter(Boolean).join(' ') || 'wire'), new Set(wireNamesIn(e.src(svg))));
    e.edit(wPath, tag, (a) => withAttr(a, 'data-wire', name));
    svg = e.at(svgPath, 'svg');
  }
  let svgSrc = e.src(svg);
  const lay = layoutOf(svgSrc, svgIndentOf(e, svg));
  const markup = `${openTag('g', null, { 'data-build': 'travel', 'data-along-wire': name })}></g>`;
  let at;
  ({ svgSrc, index: at } = appendToSvg(svgSrc, markup, lay, svgIndentOf(e, svg)));
  e.splice(svg.start, svg.end, svgSrc);
  return { wire: { path: wPath, html: e.src(e.at(wPath, tag)) }, added: { path: [...svgPath, at], html: markup }, defs: [], named: { wire: name } };
}

/** What a node says: the words of its own text, or of the first label inside it. */
function wordsOf(src) {
  const t = /<text\b[^>]*>([\s\S]*?)<\/text>/i.exec(src);
  return t ? decodeText(t[1].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim() : '';
}

/**
 * A copy's node names made its own (Duplicate): each `data-node` renamed to
 * one `svgSrc` does not have, the copy's wires following their nodes; a
 * wire's end on a node outside the copy is let go, its coordinates kept, so
 * a copy is never joined to its original's neighbours. A copied wire's
 * `data-wire` name is made its own too, its label following it, so a label
 * never rides on two wires.
 */
function ownNames(copy, svgSrc) {
  const taken = new Set(nodeNamesIn(svgSrc));
  const renamed = new Map();
  for (const name of nodeNamesIn(copy)) {
    const n = uniqueName(name, taken);
    taken.add(n);
    renamed.set(name, n);
  }
  const wiresTaken = new Set(wireNamesIn(svgSrc));
  const wires = new Map();
  for (const name of wireNamesIn(copy)) {
    const n = uniqueName(name, wiresTaken);
    wiresTaken.add(n);
    wires.set(name, n);
  }
  if (!renamed.size && !wires.size && !/\sdata-(?:from|to)\s*=/i.test(copy)) return copy;
  return eachOpenTag(copy, (head, close) => {
    let h = head;
    const own = attrOf(h, 'data-node');
    if (own !== null && renamed.has(own)) h = withAttr(h, 'data-node', renamed.get(own));
    for (const a of ['data-from', 'data-to']) {
      const v = attrOf(h, a);
      if (v !== null) h = withAttr(h, a, renamed.get(v) ?? null);
    }
    for (const a of ['data-wire', 'data-on-wire']) {
      const v = attrOf(h, a);
      if (v !== null && wires.has(v)) h = withAttr(h, a, wires.get(v));
    }
    return h + close;
  });
}

/**
 * An element pasted onto slide N (PRESENTING_EDITING, the clipboard): `markup`
 * is what a copy took from a deck's file, this one's or another's, and
 * anything else a web page put on the clipboard. It is cleaned first
 * (sanitizePasted: nothing that runs is ever written), loses its page ids
 * (withoutPageIds) and has its diagrams' node names made its own on this
 * slide (ownNames), then lands where a new block does (insertBlock): after
 * top-level child `index`, or the node at `path` below it, inside a column
 * when that is where the selection is, or last on the slide with `index`
 * null. A slide that follows a design-system template takes its content in
 * its slots: refused (409). Returns `{ html, index, path, wrapped, markup,
 * dropped }`: where it is, what the file got, and what was left out.
 */
export function pasteSlideElement(html, slide, { index = null, path = null, markup }) {
  if (typeof markup !== 'string' || !markup.trim()) throw Object.assign(new Error('nothing to paste'), { status: 400 });
  const { html: clean, dropped } = sanitizePasted(markup);
  if (!/<[a-zA-Z]/.test(clean)) {
    throw Object.assign(new Error(`nothing left to paste${dropped.length ? `: ${dropped.join(', ')} ${dropped.length === 1 ? 'was' : 'were'} left out` : ''}`), { status: 400 });
  }
  const { parts, idx } = locateSlide(html, slide);
  const seg = parts[idx];
  const template = readAttrs(splitOpenTag(seg).attrs)['data-template'];
  if (template) {
    throw Object.assign(new Error(`slide ${slide} follows the "${template}" slide template: what it says goes in the template's slots, so nothing is pasted beside them. Paste on a plain slide, or take this one out of the template first`), { status: 409 });
  }
  const copy = ownNames(withoutPageIds(clean.trim()), seg);
  const out = insertBlock(html, slide, index, copy, { path });
  return { html: out.html, index: out.index, path: out.path, wrapped: out.wrapped, markup: copy, dropped };
}

/** A wire's geometry as a `<tag>` is written with it, each value in its closed shape: `{ attr: value }`, or a refusal. */
function connectorGeometry(tag, geometry) {
  if (!geometry || typeof geometry !== 'object' || Array.isArray(geometry)) throw badRequest('a connector is written with its geometry');
  const want = tag === 'line' ? LINE_GEOMETRY : tag === 'path' ? ['d'] : ['points'];
  const keys = Object.keys(geometry);
  if (keys.length !== want.length || !want.every((k) => keys.includes(k))) throw badRequest(`a <${tag}> wire is written with ${want.join(', ')}`);
  return Object.fromEntries(want.map((k) => [k, geometryValue(k, geometry[k])]));
}
/** The element a wire is once routed: a line that bends becomes a path, and so does a polyline that curves. */
const tagForRoute = (tag, route) => ((tag === 'line' && route !== 'straight') || (tag === 'polyline' && route === 'curve') ? 'path' : tag);
/** A wire's source as a `<to>`: its tags renamed, the geometry of what it was taken off, and unfilled (a bent path would fill). */
function retag(src, to) {
  const from = /^<([a-zA-Z][\w:-]*)/.exec(src)[1];
  if (from.toLowerCase() === to) return src;
  const { attrs, close, rest } = splitOpenTag(src);
  let head = `<${to}${attrs.slice(1 + from.length)}`;
  for (const a of [...LINE_GEOMETRY, 'points', 'd']) head = withAttr(head, a, null);
  if (attrOf(head, 'fill') === null && !/(?:^|;)\s*fill\s*:/i.test(attrOf(head, 'style') ?? '')) head = withAttr(head, 'fill', 'none');
  return head + close + rest.replace(new RegExp(`</${from}(\\s*>)$`, 'i'), `</${to}$1`);
}

/**
 * Add or change a connector (SVG_DIAGRAMS), slide N's element `index`, as
 * ONE write. Every request names its nodes and its wire the way the colour
 * card names a shape (`{ path, tag }`, the FILE's element-child path below
 * the element, a mismatch a 409) and sends the geometry the page routed:
 * `{ x1, y1, x2, y2 }` for a line, `{ d }` for a path, `{ points }` for a
 * polyline, each value in the geometry route's closed shapes.
 *
 *   add        `{ path, nodes: { from, to }, geometry }`: a line from node
 *              `from` to node `to` (each `{ path, tag, label }`; not top-level
 *              fields, since `from` is the page a quiet write names) last in the svg at
 *              `path`, written like the diagram's other wires (their look,
 *              never their place or their build), else in theme tokens,
 *              ending in the arrowhead the svg has, else the shipped one
 *   reconnect  `{ wire, end, node, geometry }`: `end` ('from' or 'to') on
 *              `node`; a hand-drawn line becomes attached this way
 *   detach     `{ wire, end, geometry }`: that end let go where it is
 *   route      `{ wire, route, geometry }`: straight, elbow or curve; a line
 *              that bends becomes a `<path>`
 *   arrows     `{ wire, arrows }`: none, end, or both ends (a start head
 *              is a marker oriented `auto-start-reverse`)
 *   reverse    `{ wire, geometry }`: from and to swapped, the geometry run
 *              the other way, so the arrowhead points the other way
 *   label      `{ wire, text, at }`: a label put on the wire, at `at` (its
 *              middle, as the page measured it): a `<text data-on-wire>`
 *              naming the wire, which is given a `data-wire` name when it
 *              has none (from the nodes it joins), last in the svg so it is
 *              drawn over the line; written like the diagram's other wire
 *              labels, else in theme tokens with a halo of the slide's
 *              background. One label a wire: a second is refused.
 *
 * A node without a `data-node` is given one, from its words (a group's
 * label, else the `label` the page read beside it), slugged and unique in
 * the svg. Returns `{ html, wire: { path, html }, defs: [...], named }`
 * (`added` for `add`): the wire's markup as the file has it, and each
 * arrowhead definition added, in order, the way addDiagramShape says one.
 */
export function editConnector(html, slide, index, req) {
  const { op } = req ?? {};
  if (!CONNECTOR_OPS.includes(op)) throw badRequest(`not a connector edit: ${String(op).slice(0, 20)}`);
  const e = openElement(html, slide, index);
  const loc = e.at;
  const setAttrs = (p, tag, fn) => e.edit(p, tag, fn);
  const ref = (n, what) => {
    if (!n || typeof n !== 'object' || !Array.isArray(n.path)) throw badRequest(`which ${what}?`);
    return n;
  };
  /** The name of a node of the svg at `svgPath`, given one when it has none. */
  const nameNode = (n, svgPath) => {
    ref(n, 'node');
    const svg = loc(svgPath, 'svg');
    const at = loc(n.path, n.tag ?? null);
    if (!NODE_TAGS.has(at.found)) throw badRequest(`a connector joins shapes and boxes, not a <${at.found}>`);
    if (!at.svg || at.svg.start !== svg.start || n.path.length <= svgPath.length) throw badRequest('a connector joins nodes of its own diagram');
    const head = splitOpenTag(e.src(at)).attrs;
    if (attrOf(head, 'data-from') !== null || attrOf(head, 'data-to') !== null) throw badRequest('a connector joins shapes, not another connector');
    const own = attrOf(head, 'data-node');
    if (own) return own;
    const said = wordsOf(e.src(at)) || (typeof n.label === 'string' ? n.label.slice(0, 80) : '');
    const name = uniqueName(slugNode(said || (at.found === 'g' || at.found === 'rect' ? 'box' : at.found)), new Set(nodeNamesIn(e.src(svg))));
    setAttrs(n.path, at.found, (a) => withAttr(a, 'data-node', name));
    return name;
  };
  const finish = (out) => ({ html: e.html(), ...out });

  if (op === 'add') {
    const svgPath = ref(req, 'diagram').path;
    let svg = loc(svgPath, req.tag ?? 'svg');
    if (svg.found !== 'svg') throw badRequest(`a connector is added to a diagram's <svg>, not a <${svg.found}>`);
    if (/\sdata-chart\b/i.test(splitOpenTag(e.src(svg)).attrs)) throw badRequest('a chart draws itself from its data');
    const ends = req.nodes ?? {};
    ref(ends.from, 'node'); ref(ends.to, 'node');
    if (JSON.stringify(ends.from.path) === JSON.stringify(ends.to.path)) throw badRequest('a connector joins two different nodes');
    const route = req.route ?? 'straight';
    if (!CONNECTOR_ROUTES.includes(route)) throw badRequest('a route is straight, elbow or curve');
    const tag = route === 'elbow' ? 'polyline' : route === 'curve' ? 'path' : 'line';
    const geom = connectorGeometry(tag, req.geometry);
    const from = nameNode(ends.from, svgPath);
    const to = nameNode(ends.to, svgPath);
    svg = loc(svgPath, 'svg');
    let svgSrc = e.src(svg);
    const svgIndent = svgIndentOf(e, svg);
    const lay = layoutOf(svgSrc, svgIndent);
    // written like the diagram's connectors, else its wires: their look, never their place
    const lines = drawnNodes(svgSrc).filter((n) => n.tag === 'line');
    const model = lines.findLast((n) => attrOf(n.attrs, 'data-from') !== null || attrOf(n.attrs, 'data-to') !== null) ?? lines.at(-1) ?? null;
    let defs; let marker;
    ({ svgSrc, defs, marker } = arrowheadFor(svgSrc, lay, svgPath, { prefer: model && attrOf(model.attrs, 'marker-end') }));
    const place = { 'data-from': from, 'data-to': to, 'data-route': route === 'straight' ? null : route, ...geom, 'marker-end': marker };
    const attrs = model && tag !== 'line'
      ? splitOpenTag(retag(openTag('line', model.attrs, {}) + '/>', tag)).attrs
      : model?.attrs;
    const defaults = model ? {} : { ...(tag === 'line' ? {} : { fill: 'none' }), 'stroke-width': '2', style: 'stroke: var(--d-stroke)' };
    const markup = `${openTag(tag, attrs, { ...place, ...defaults })}/>`;
    let at;
    ({ svgSrc, index: at } = appendToSvg(svgSrc, markup, lay, svgIndent));
    e.splice(svg.start, svg.end, svgSrc);
    return finish({ added: { path: [...svgPath, at], html: markup }, wire: { path: [...svgPath, at], html: markup }, defs: defs ? [defs] : [], named: { from, to } });
  }

  const w = ref(req.wire, 'wire');
  let wPath = w.path;
  const wAt = loc(wPath, w.tag ?? null);
  if (!wAt.inSvg || !WIRE_TAGS.has(wAt.found)) throw badRequest(`not a wire: <${wAt.found}>`);
  const svgPath = wPath.slice(0, wAt.chain.map((c) => c.tag).lastIndexOf('svg'));
  let tag = wAt.found;
  const head0 = splitOpenTag(e.src(wAt)).attrs;
  const ends = { from: attrOf(head0, 'data-from'), to: attrOf(head0, 'data-to') };
  if (op === 'label') return finish(labelWire(e, { wPath, tag, svgPath, head: head0, ends }, req));
  if (op === 'token') return finish(tokenWire(e, { wPath, tag, svgPath, head: head0, ends }));
  if ((op === 'reconnect' || op === 'detach') && !['from', 'to'].includes(req.end)) throw badRequest('which end: from or to?');
  if (op === 'route' && !CONNECTOR_ROUTES.includes(req.route)) throw badRequest(`a route is straight, elbow or curve, not: ${String(req.route).slice(0, 20)}`);
  if (op === 'arrows' && !CONNECTOR_ARROWS.includes(req.arrows)) throw badRequest(`arrows are none, end or both, not: ${String(req.arrows).slice(0, 20)}`);
  const toTag = op === 'route' ? tagForRoute(tag, req.route) : tag;
  const geom = op === 'arrows' ? null : connectorGeometry(toTag, req.geometry);
  let named = null;
  if (op === 'reconnect') {
    named = nameNode(req.node, svgPath);
    if (ends[req.end === 'from' ? 'to' : 'from'] === named) throw badRequest('both ends of a connector on one node');
  }
  const edit = (fn) => setAttrs(wPath, tag, fn);
  if (op === 'reconnect') edit((a) => withAttr(a, `data-${req.end}`, named));
  if (op === 'detach') {
    edit((a) => {
      const h = withAttr(a, `data-${req.end}`, null);
      return attrOf(h, 'data-from') === null && attrOf(h, 'data-to') === null ? withAttr(h, 'data-route', null) : h;
    });
  }
  if (op === 'reverse') edit((a) => withAttr(withAttr(a, 'data-from', ends.to), 'data-to', ends.from));
  if (op === 'route') {
    if (toTag !== tag) {
      const at = loc(wPath, tag);
      e.splice(at.start, at.end, retag(e.src(at), toTag));
      tag = toTag;
    }
    edit((a) => withAttr(a, 'data-route', req.route === 'straight' ? null : req.route));
  }
  if (geom) edit((a) => Object.entries(geom).reduce((h, [k, v]) => withAttr(h, k, v), a));
  const defs = [];
  if (op === 'arrows') {
    const head = splitOpenTag(e.src(loc(wPath, tag))).attrs;
    const svg = loc(svgPath, 'svg');
    let svgSrc = e.src(svg);
    const lay = layoutOf(svgSrc, svgIndentOf(e, svg));
    let end = null; let start = null; let d = null;
    if (req.arrows !== 'none') {
      ({ svgSrc, defs: d, marker: end } = arrowheadFor(svgSrc, lay, svgPath, { prefer: attrOf(head, 'marker-end') }));
      if (d) defs.push(d);
    }
    if (req.arrows === 'both') {
      start = attrOf(head, 'marker-start');
      if (!start) {
        ({ svgSrc, defs: d, marker: start } = arrowheadFor(svgSrc, lay, svgPath, { start: true }));
        if (d) defs.push(d);
      }
    }
    e.splice(svg.start, svg.end, svgSrc);
    // a <defs> made first in the svg moves everything after it one along
    if (defs.some((x) => x.created && !x.replaced) && wPath.length > svgPath.length) {
      wPath = [...wPath.slice(0, svgPath.length), wPath[svgPath.length] + 1, ...wPath.slice(svgPath.length + 1)];
    }
    edit((a) => withAttr(withAttr(a, 'marker-end', end), 'marker-start', start));
  }
  const at = loc(wPath, tag);
  return finish({ wire: { path: wPath, html: e.src(at) }, defs, named: named ? { [req.end]: named } : null });
}

// The spec's 7 entrance styles (MOTION), plus 'none' — an explicit, instant
// build step, distinct from having no data-build attribute at all: one more
// advance still reveals the element, it just has no animation.
/**
 * Skip one JS string literal starting at `i` (which is its quote). Returns the
 * index of the closing quote, or the end of the text if it never closes.
 *
 * The whole reason the walkers below are walkers and not regexes: a config
 * carrying `{ alt: "Acme (Inc)" }` or `{ title: "a } b" }` closes nothing, and
 * a regex counting brackets reads both as structure. `cli/audit.mjs` learned
 * this first (isBootCall); this is the same rule applied to the object.
 */
function skipString(text, i) {
  const q = text[i];
  for (i++; i < text.length && text[i] !== q; i++) if (text[i] === '\\') i++;
  return i;
}

/**
 * Skip one JS comment starting at `i` (which is its `/`). Returns the index of
 * the comment's last character, or `i` unchanged when this `/` is not a
 * comment at all (division, a lone slash in whatever).
 *
 * The walkers below skip strings and skipped nothing else — so a deck whose
 * boot call carried a commented-out earlier track (`// narration: { files:
 * 'old' }` — exactly what an author leaves behind) had that key
 * FOUND, the splice landed inside the comment, and the UI said ✓ while the
 * deck played nothing. An unbalanced `)` in a comment likewise ended
 * initArgument's span early, and a splice into a truncated span corrupts the
 * file rather than missing it.
 */
function skipComment(text, i) {
  if (text[i] !== '/') return i;
  if (text[i + 1] === '/') {
    const nl = text.indexOf('\n', i + 2);
    return nl === -1 ? text.length : nl;
  }
  if (text[i + 1] === '*') {
    const end = text.indexOf('*/', i + 2);
    return end === -1 ? text.length : end + 1;
  }
  return i;
}

/**
 * The `Decklight.init(…)` argument in `html`: where it starts and ends.
 *
 * Located through the same classifier `audit` and `upgrade` use, so all three
 * agree on which `<script>` is the boot call rather than each finding its own.
 * Returns null when the deck has no boot call at all.
 */
export function initArgument(html) {
  const boot = classifyScripts(html).find((b) => b.kind === 'boot');
  if (!boot) return null;
  const inner = html.slice(boot.start, boot.end);
  const m = /Decklight\s*\.\s*init\s*\(/.exec(inner);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  let depth = 0;
  for (let i = open; i < inner.length; i++) {
    const c = inner[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(inner, i); continue; }
    if (c === '/') { const j = skipComment(inner, i); if (j !== i) { i = j; continue; } }
    if (c === '(') depth++;
    else if (c === ')' && --depth === 0) {
      return { start: boot.start + open + 1, end: boot.start + i };
    }
  }
  return null;
}

/**
 * Where a TOP-LEVEL key's value sits inside an object literal, or null.
 *
 * Depth-aware and string-aware: a `narration:` nested inside `character: {…}`
 * is not this object's key, and `{ note: "narration: off" }` is not a key at
 * all. Both are things a plausible deck contains.
 */
function objectKey(obj, key) {
  const re = new RegExp(`^${key}\\s*:`);
  let depth = 0;
  for (let i = 0; i < obj.length; i++) {
    const c = obj[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(obj, i); continue; }
    if (c === '/') { const j = skipComment(obj, i); if (j !== i) { i = j; continue; } }
    if (c === '{' || c === '[' || c === '(') { depth++; continue; }
    if (c === '}' || c === ']' || c === ')') { depth--; continue; }
    if (depth !== 1) continue;
    // The boundary is checked against the PREVIOUS character, not folded into
    // the regex: `^` matches the start of every slice, so the old
    // `(^|[{,\\s])` form let `mynarration:` match at its own `n`.
    if (i > 0 && !/[{,\s]/.test(obj[i - 1])) continue;
    const m = re.exec(obj.slice(i, i + key.length + 2));
    if (!m) continue;
    // the value runs to the comma or closing brace at THIS depth
    let j = i + m[0].length;
    let d = 0;
    for (; j < obj.length; j++) {
      const v = obj[j];
      if (v === '"' || v === "'" || v === '`') { j = skipString(obj, j); continue; }
      if (v === '/') { const k2 = skipComment(obj, j); if (k2 !== j) { j = k2; continue; } }
      if (v === '{' || v === '[' || v === '(') d++;
      else if (v === '}' || v === ']' || v === ')') { if (d === 0) break; d--; }
      else if (v === ',' && d === 0) break;
    }
    return { from: i, to: j, valueFrom: i + m[0].length };
  }
  return null;
}

/**
 * The span of each top-level element of an array literal, `[` … `]` included
 * in the input. String- and depth-aware for the same reason everything else
 * here is: `[{ label: 'a, b' }]` is one element, not two.
 */
function arrayEntries(arr) {
  const out = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < arr.length; i++) {
    const c = arr[i];
    if (c === '"' || c === "'" || c === '`') { i = skipString(arr, i); continue; }
    if (c === '/') { const j = skipComment(arr, i); if (j !== i) { i = j; continue; } }
    if (c === '{' || c === '[' || c === '(') {
      if (depth === 1 && start === -1) start = i;
      depth++;
      continue;
    }
    if (c === '}' || c === ']' || c === ')') {
      depth--;
      if (depth === 1 && start !== -1) { out.push({ from: start, to: i + 1 }); start = -1; }
      continue;
    }
    if (depth === 1 && start === -1 && !/[\s,]/.test(c)) start = i;
    if (depth === 1 && start !== -1 && c === ',') { out.push({ from: start, to: i }); start = -1; }
  }
  if (start !== -1) out.push({ from: start, to: arr.lastIndexOf(']') });
  return out;
}

/**
 * An entry literal with `track`'s keys written into it and every other key
 * left exactly as it was typed (#926). Each key is set in place where the
 * entry already has it, and appended where it does not — so `segments: true`,
 * a label, a comment, anything the author added by hand, survives an update
 * that did not mention it.
 */
function mergeLiteral(entry, track) {
  let out = entry;
  for (const [k, v] of Object.entries(track)) {
    if (v === undefined || v === null) continue;
    const val = narrationLiteral({ [k]: v }).slice(2 + k.length + 2, -2);
    const span = objectKey(out, k);
    if (span) {
      const old = out.slice(span.valueFrom, span.to);
      out = out.slice(0, span.valueFrom) + ` ${val}${/\s*$/.exec(old)[0]}` + out.slice(span.to);
    } else {
      const close = out.lastIndexOf('}');
      const head = out.slice(0, close).replace(/[\s,]*$/, '');
      out = `${head}${head.endsWith('{') ? ' ' : ', '}${k}: ${val} ${out.slice(close)}`;
    }
  }
  return out;
}

/** `{ files: 'voiceover', ext: 'wav', segments: true }`, as a person writes it. */
export function narrationLiteral(cfg) {
  const parts = [];
  for (const [k, v] of Object.entries(cfg)) {
    if (v === undefined || v === null) continue;
    parts.push(`${k}: ${typeof v === 'string' ? `'${v.replace(/'/g, "\\'")}'` : v}`);
  }
  return `{ ${parts.join(', ')} }`;
}

/**
 * Point the deck's own config at a track that was just recorded.
 *
 * The recorder writes the files and then had to ask you to paste a config line
 * into the deck by hand — the one manual step in a flow that is otherwise a
 * key and an arrow. The edit server already owns this file (it writes notes,
 * layouts and element edits), so it can write this too, through the same
 * applyEdit door: Z undoes it, live-reload shows it.
 *
 * Returns the new HTML, or **null when the config is not a literal at the call
 * site** — `const cfg = {…}; Decklight.init(cfg)` has nothing here to edit, and
 * guessing which `cfg` is meant, in which scope, is how an editor corrupts a
 * file. That deck keeps the printed line and is told why.
 */
/**
 * Add a recorded track to the deck's `narration.files`, or update it in place.
 *
 * ADD, not replace. A deck can carry as many tracks as you have voices — four
 * cloned ones, the system voice, two takes of your own — and `N` is the
 * switcher. Replacing the key (which is what this did when it only knew how to
 * write one) threw the others away the first time somebody recorded a second
 * voice, which is exactly when a multi-track deck exists.
 *
 * A track already listed under the same `dir` is UPDATED rather than added
 * twice: re-recording into a folder should refresh what the deck says about
 * it, not leave the picker showing the same folder twice.
 *
 * The one-string form (`files: 'voiceover'`, with `ext`/`segments` beside it)
 * becomes a one-element list carrying those same keys — the shape
 * `narrationTracks()` already normalises it to internally, so the deck plays
 * identically before and after.
 *
 * Returns the new HTML, or null when there is no literal here to edit.
 */
/**
 * The local track directories a deck's `narration.files` names, in order.
 *
 * A directory track is a folder of recorded audio; a `manifest`/cloud entry
 * has no local `dir` and is not one. Uses the same init walkers upsert does,
 * so it reads exactly the config the deck actually runs — the `files: 'x'`
 * one-string form counts too. Returns `[]` for a deck with no narration, a
 * config built outside the call, or a manifest-only track.
 */
export function configuredTrackDirs(html) {
  // A deck as data (#520): the configuration is JSON, and reads as such.
  const block = configBlock(html);
  if (block) {
    const files = block.config?.narration?.files;
    if (typeof files === 'string') return [files];
    if (!Array.isArray(files)) return [];
    return files.flatMap((e) => (typeof e === 'string' ? [e] : e && typeof e === 'object' && e.dir && !e.manifest ? [e.dir] : []));
  }
  const arg = initArgument(html);
  if (!arg) return [];
  const raw = html.slice(arg.start, arg.end);
  const open = raw.indexOf('{');
  if (open === -1 || raw.slice(0, open).trim()) return [];
  const obj = raw.slice(open, raw.lastIndexOf('}') + 1);
  const narr = objectKey(obj, 'narration');
  if (!narr) return [];
  const nval = obj.slice(narr.valueFrom, narr.to).trim();
  if (!nval.startsWith('{')) return [];
  const files = objectKey(nval, 'files');
  if (!files) return [];
  const fval = nval.slice(files.valueFrom, files.to).trim();
  const dirs = [];
  if (fval.startsWith('[')) {
    for (const e of arrayEntries(fval)) {
      const entry = fval.slice(e.from, e.to);
      // a `dir` names a folder; a `manifest` entry is cloud and has none
      const m = /\bdir\s*:\s*(['"`])([^'"`]*)\1/.exec(entry);
      if (m && !/\bmanifest\s*:/.test(entry)) dirs.push(m[2]);
    }
  } else {
    // the one-string form: files: 'voiceover'
    const m = /^(['"`])([^'"`]*)\1$/.exec(fval);
    if (m) dirs.push(m[2]);
  }
  return dirs;
}

export function upsertNarrationTrack(html, track) {
  // A deck as data (#520): the block is parsed, changed and written back as
  // JSON — its own formatting goes, its every key survives. Null when the
  // block is not JSON: an editor that guesses at broken data corrupts it.
  const block = configBlock(html);
  if (block) {
    if (!block.config) return null;
    const cfg = block.config;
    if (cfg.narration !== undefined && (typeof cfg.narration !== 'object' || cfg.narration === null || Array.isArray(cfg.narration))) return null;
    const narr = cfg.narration ?? (cfg.narration = {});
    const entry = Object.fromEntries(Object.entries(track).filter(([, v]) => v !== undefined && v !== null));
    let list;
    if (Array.isArray(narr.files)) list = narr.files;
    else if (typeof narr.files === 'string') {
      // the one-string form becomes the first entry, ext/segments moving into it
      const kept = { label: narr.files, dir: narr.files };
      for (const k of ['ext', 'segments']) if (narr[k] !== undefined) { kept[k] = narr[k]; delete narr[k]; }
      list = [kept];
    } else list = [];
    const same = list.findIndex((e) => (typeof e === 'string' ? e : e?.dir) === track.dir);
    // MERGED into, never replaced (#926): a key the update does not mention —
    // `segments`, a label, anything added by hand — is not a key to delete
    const was = list[same];
    if (same >= 0) list[same] = was && typeof was === 'object' ? { ...was, ...entry } : entry;
    else list.push(entry);
    narr.files = list;
    const indent = /(?:^|\n)([ \t]*)[^\n]*$/.exec(html.slice(0, block.start))?.[1] ?? '';
    const json = JSON.stringify(cfg, null, 2).split('\n').map((l) => indent + l).join('\n');
    return `${html.slice(0, block.innerStart)}\n${json}\n${indent}${html.slice(block.innerEnd)}`;
  }
  const arg = initArgument(html);
  if (!arg) return null;
  const raw = html.slice(arg.start, arg.end);
  const splice = (from, to, text) => html.slice(0, from) + text + html.slice(to);
  const one = narrationLiteral(track);

  // no config object at the call site at all
  if (!raw.trim()) return splice(arg.start, arg.end, `{ narration: { files: [${one}] } }`);
  const open = raw.indexOf('{');
  if (open === -1 || raw.slice(0, open).trim()) return null;
  const close = raw.lastIndexOf('}');
  if (close < open) return null;
  const obj = raw.slice(open, close + 1);
  const at = arg.start + open;

  const narr = objectKey(obj, 'narration');
  if (!narr) {
    const inner = obj.slice(1, -1);
    const body = inner.trim()
      ? `{ narration: { files: [${one}] },${inner.replace(/^\s*\n?/, inner.includes('\n') ? '\n' : ' ')}}`
      : `{ narration: { files: [${one}] } }`;
    return splice(at, arg.start + close + 1, body);
  }

  const nval = obj.slice(narr.valueFrom, narr.to).trim();
  const nvalAt = at + narr.valueFrom + (obj.slice(narr.valueFrom, narr.to).length - obj.slice(narr.valueFrom, narr.to).trimStart().length);
  if (!nval.startsWith('{')) return null;   // narration built elsewhere

  const files = objectKey(nval, 'files');
  if (!files) {
    const inner = nval.slice(1, -1);
    const body = inner.trim() ? `{ files: [${one}],${inner.replace(/^\s*/, ' ')}}` : `{ files: [${one}] }`;
    return splice(nvalAt, nvalAt + nval.length, body);
  }

  const fval = nval.slice(files.valueFrom, files.to).trim();
  const fvalStart = nvalAt + nval.indexOf(fval, files.valueFrom);

  // already a list: update the entry naming this folder, else append
  if (fval.startsWith('[')) {
    const entries = arrayEntries(fval);
    const same = entries.find((e) => {
      const m = /\bdir\s*:\s*(['"`])([^'"`]*)\1/.exec(fval.slice(e.from, e.to));
      return m && m[2] === track.dir;
    });
    if (same) return splice(fvalStart + same.from, fvalStart + same.to, mergeLiteral(fval.slice(same.from, same.to), track));
    const closeAt = fval.lastIndexOf(']');
    const body = entries.length ? `,\n    ${one}\n  ` : one;
    return splice(fvalStart + closeAt, fvalStart + closeAt, body);
  }

  // the one-string form: carry it across as the first entry, keys and all
  const m = /^(['"`])([^'"`]*)\1$/.exec(fval);
  if (!m) return null;
  const kept = { label: m[2], dir: m[2] };
  for (const k of ['ext', 'segments']) {
    const found = objectKey(nval, k);
    if (!found) continue;
    const v = nval.slice(found.valueFrom, found.to).trim();
    kept[k] = v === 'true' ? true : v === 'false' ? false : v.replace(/^['"`]|['"`]$/g, '');
  }
  const list = kept.dir === track.dir ? [narrationLiteral({ ...kept, ...track })] : [narrationLiteral(kept), one];
  // the sibling ext/segments moved INTO the entry they described, so they must
  // not stay behind saying it about every track
  const rest = [];
  for (const span of ['liveUrl', 'character', 'engine', 'voice', 'style']
    .map((key) => objectKey(nval, key)).filter(Boolean)) {
    rest.push(nval.slice(span.from, span.to).trim().replace(/,$/, ''));
  }
  const body = `{ files: [\n    ${list.join(',\n    ')}\n  ]${rest.length ? `, ${rest.join(', ')}` : ''} }`;
  return splice(nvalAt, nvalAt + nval.length, body);
}

/**
 * The deck with the track whose folder is `dir` taken out of
 * `narration.files`, every other entry and key left as it was. The deck
 * itself when it does not list that folder; null when its config cannot be
 * edited here (built outside the call, or a block that is not JSON).
 */
export function removeNarrationTrack(html, dir) {
  const norm = (d) => String(d ?? '').trim().replace(/^\.\//, '').replace(/\/+$/, '');
  const want = norm(dir);
  const block = configBlock(html);
  if (block) {
    if (!block.config) return null;
    const narr = block.config.narration;
    if (!narr || typeof narr !== 'object' || Array.isArray(narr)) return html;
    if (typeof narr.files === 'string') {
      if (norm(narr.files) !== want) return html;
      delete narr.files; delete narr.ext; delete narr.segments;
    } else if (Array.isArray(narr.files)) {
      const kept = narr.files.filter((e) => norm(typeof e === 'string' ? e : e?.manifest ? null : e?.dir) !== want);
      if (kept.length === narr.files.length) return html;
      narr.files = kept;
    } else return html;
    const indent = /(?:^|\n)([ \t]*)[^\n]*$/.exec(html.slice(0, block.start))?.[1] ?? '';
    const json = JSON.stringify(block.config, null, 2).split('\n').map((l) => indent + l).join('\n');
    return `${html.slice(0, block.innerStart)}\n${json}\n${indent}${html.slice(block.innerEnd)}`;
  }
  const arg = initArgument(html);
  if (!arg) return html;
  const raw = html.slice(arg.start, arg.end);
  const open = raw.indexOf('{');
  if (open === -1 || raw.slice(0, open).trim()) return configuredTrackDirs(html).map(norm).includes(want) ? null : html;
  const obj = raw.slice(open, raw.lastIndexOf('}') + 1);
  const at = arg.start + open;
  const narr = objectKey(obj, 'narration');
  if (!narr) return html;
  const nraw = obj.slice(narr.valueFrom, narr.to);
  const nval = nraw.trim();
  if (!nval.startsWith('{')) return null;
  const nvalAt = at + narr.valueFrom + (nraw.length - nraw.trimStart().length);
  const files = objectKey(nval, 'files');
  if (!files) return html;
  const fraw = nval.slice(files.valueFrom, files.to);
  const fval = fraw.trim();
  const fvalStart = nvalAt + files.valueFrom + (fraw.length - fraw.trimStart().length);
  const splice = (from, to, text) => html.slice(0, from) + text + html.slice(to);
  if (fval.startsWith('[')) {
    // every top-level entry, bare strings too (arrayEntries splits objects only)
    const entries = [];
    let depth = 0, from = -1;
    for (let i = 0; i < fval.length; i++) {
      const c = fval[i];
      if (depth === 1 && from === -1 && !/[\s,\]]/.test(c)) from = i;
      if (c === '"' || c === "'" || c === '`') { i = skipString(fval, i); continue; }
      if (c === '/') { const j = skipComment(fval, i); if (j !== i) { i = j; continue; } }
      if (c === '{' || c === '[' || c === '(') { depth++; continue; }
      if (c === '}' || c === ']' || c === ')') {
        depth--;
        if (depth === 0 && from !== -1) { entries.push({ from, to: fval.slice(0, i).trimEnd().length }); from = -1; }
        continue;
      }
      if (depth === 1 && c === ',' && from !== -1) { entries.push({ from, to: fval.slice(0, i).trimEnd().length }); from = -1; }
    }
    const i = entries.findIndex((e) => {
      const entry = fval.slice(e.from, e.to).trim();
      const str = /^(['"`])([^'"`]*)\1$/.exec(entry);
      if (str) return norm(str[2]) === want;
      const m = /\bdir\s*:\s*(['"`])([^'"`]*)\1/.exec(entry);
      return !!m && !/\bmanifest\s*:/.test(entry) && norm(m[2]) === want;
    });
    if (i === -1) return html;
    // the entry and the comma that tied it to its neighbour: the one after it, or the last one's before it
    const cut = [i > 0 && i === entries.length - 1 ? entries[i - 1].to : entries[i].from,
      i < entries.length - 1 ? entries[i + 1].from : entries[i].to];
    return splice(fvalStart + cut[0], fvalStart + cut[1], '');
  }
  const m = /^(['"`])([^'"`]*)\1$/.exec(fval);
  if (!m || norm(m[2]) !== want) return html;
  return splice(fvalStart, fvalStart + fval.length, '[]');
}

export const BUILD_EFFECTS = ['fade', 'fade-up', 'fade-down', 'zoom', 'pop', 'draw', 'highlight', 'none'];

/**
 * Set the build/entrance effect of slide N's element `index`, or of the node
 * at `path` below it (a point of a list, a block inside a column; `[]` is the
 * element), or — when `effect` is `null` — take `data-build` off entirely (the
 * menu's separate "remove effect" action). The attribute is changed where it
 * stands, so a bare `data-build` (the default build) is replaced, not joined
 * by a second one the first would win over, and removed by null.
 */
export function setSlideElementBuild(html, slide, index, effect, { path = [], tag = null } = {}) {
  if (effect !== null && !BUILD_EFFECTS.includes(effect)) throw badRequest(`unknown build effect "${effect}"`);
  checkPath(path);
  const e = openElement(html, slide, index);
  e.edit(path, tag, (attrs) => withAttr(attrs, 'data-build', effect));
  return e.html();
}

/** The looping animations an element can carry (`data-animate`, the vocabulary's list). */
export const ANIMATIONS = Object.freeze([...attributeEntry('data-animate').values]);

/**
 * The build settings of ONE node (PRESENTING_EDITING, the Builds tab): slide
 * N's element `index`, or the node at `path` below it. Each field left out is
 * left alone, so one write changes what the tab changed and nothing else:
 *   effect   a BUILD_EFFECTS name (`data-build="…"`), '' for the bare
 *            default build (`data-build`), null for no build
 *   stay     true: there from the start (`data-build-stay`, bare); false: not
 *   self     true: the list, table or group is one step (`data-build-self`,
 *            bare); false: one step an item
 *   animate  an ANIMATIONS name (`data-animate`), null for none
 *   drawStops  a stroke's stages (`data-draw-stops`): fractions of its length,
 *            rising, the last 1 (`0.333 0.667 1`), or null to draw it at once
 *   drawSpeed  its pace in path units a second (`data-draw-speed`, DRAW_SPEED),
 *            or null for the default
 *   travelMs   a token's trip along its wire, in ms (`data-travel-ms`,
 *            TRAVEL_MS), or null for the deck's pace (BUILD_ENTRANCES, travel)
 *   arrive     what the token does at the wire's end (`data-arrive`, ARRIVALS):
 *            'fade' is the default and is written as no attribute
 *   repeat     true: it keeps travelling while its step is current
 *            (`data-travel-repeat`, bare); false: once
 * Every attribute is changed where it stands, a bare one replaced, never
 * joined by a second. A path the file does not have is stale.
 */
/** The pace a staged stroke can be given, in path units a second. */
export const DRAW_SPEED = Object.freeze({ min: 20, max: 5000 });
/** A travelling token's pace (BUILD_ENTRANCES, travel), in ms: the runtime's own bounds (src/core/travel.js). */
export const TRAVEL_MS = Object.freeze({ min: 100, max: 20000 });
/** How a travelling token arrives (`data-arrive`, the vocabulary's list): the default first. */
export const ARRIVALS = Object.freeze([...attributeEntry('data-arrive').values]);

export function setElementBuildAttrs(html, slide, index, { path = [], tag = null, effect, stay, self, animate, drawStops, drawSpeed, travelMs, arrive, repeat } = {}) {
  checkPath(path);
  if (effect !== undefined && effect !== null && effect !== '' && !BUILD_EFFECTS.includes(effect)) throw badRequest(`unknown build effect "${effect}"`);
  for (const [k, v] of [['stay', stay], ['self', self]]) if (v !== undefined && typeof v !== 'boolean') throw badRequest(`${k} is true or false`);
  if (animate !== undefined && animate !== null && !ANIMATIONS.includes(animate)) throw badRequest(`unknown animation "${animate}"`);
  if (drawStops !== undefined && drawStops !== null) {
    const f = typeof drawStops === 'string' ? drawStops.trim().split(/\s+/).map(Number) : [];
    if (!f.length || f.length > 32 || f.some((x) => !(x > 0 && x <= 1)) || f.some((x, i) => i && x <= f[i - 1]) || f.at(-1) !== 1) {
      throw badRequest('a stroke\'s stages are fractions of its length, rising, the last 1');
    }
  }
  if (drawSpeed !== undefined && drawSpeed !== null
      && (typeof drawSpeed !== 'number' || !Number.isFinite(drawSpeed) || drawSpeed < DRAW_SPEED.min || drawSpeed > DRAW_SPEED.max)) {
    throw badRequest(`a stroke's pace is ${DRAW_SPEED.min} to ${DRAW_SPEED.max} path units a second, or null`);
  }
  if (travelMs !== undefined && travelMs !== null
      && (typeof travelMs !== 'number' || !Number.isFinite(travelMs) || travelMs < TRAVEL_MS.min || travelMs > TRAVEL_MS.max)) {
    throw badRequest(`a token's trip takes ${TRAVEL_MS.min} to ${TRAVEL_MS.max} ms, or null`);
  }
  if (arrive !== undefined && arrive !== null && !ARRIVALS.includes(arrive)) throw badRequest(`a token arrives ${ARRIVALS.join(', ')}, not "${String(arrive).slice(0, 20)}"`);
  if (repeat !== undefined && typeof repeat !== 'boolean') throw badRequest('repeat is true or false');
  if ([effect, stay, self, animate, drawStops, drawSpeed, travelMs, arrive, repeat].every((v) => v === undefined)) throw badRequest('nothing to set');
  const e = openElement(html, slide, index);
  // a diagram's group made one step ("all at once", SVG_DIAGRAMS): it plays on its first member's click,
  // the key its members had (Group froze them); made one step an item again, they play on their own
  let groupKey = null;
  if (self === true && path.length) {
    const g = e.src(e.at(path, tag));
    const head = splitOpenTag(g).attrs;
    if (/^<g\b/i.test(g) && attrOf(head, 'data-group') !== null && attrOf(head, 'data-build-order') === null) {
      const keys = elementChildRanges(g).map((k) => Number.parseInt(attrOf(splitOpenTag(g.slice(k.start, k.end)).attrs, 'data-build-order') ?? '', 10)).filter(Number.isFinite);
      if (keys.length) groupKey = String(Math.min(...keys));
    }
  }
  e.edit(path, tag, (attrs) => {
    let a = attrs;
    if (effect !== undefined) a = withAttr(a, 'data-build', effect === '' ? true : effect);
    if (stay !== undefined) a = withAttr(a, 'data-build-stay', stay ? true : null);
    if (self !== undefined) a = withAttr(a, 'data-build-self', self ? true : null);
    if (groupKey !== null) a = withAttr(a, 'data-build-order', groupKey);
    if (animate !== undefined) a = withAttr(a, 'data-animate', animate);
    if (drawStops !== undefined) a = withAttr(a, 'data-draw-stops', drawStops === null ? null : drawStops.trim().split(/\s+/).join(' '));
    if (drawSpeed !== undefined) a = withAttr(a, 'data-draw-speed', drawSpeed === null ? null : String(Math.round(drawSpeed)));
    if (travelMs !== undefined) a = withAttr(a, 'data-travel-ms', travelMs === null ? null : String(Math.round(travelMs)));
    if (arrive !== undefined) a = withAttr(a, 'data-arrive', arrive === null || arrive === ARRIVALS[0] ? null : arrive);
    if (repeat !== undefined) a = withAttr(a, 'data-travel-repeat', repeat ? true : null);
    return a;
  });
  return e.html();
}

/** Does node `a` come before node `b` in the file (an element's index, then its path below it; an ancestor first)? */
const fileBefore = (a, b) => {
  if (a.index !== b.index) return a.index < b.index;
  for (let i = 0; i < Math.min(a.path.length, b.path.length); i++) if (a.path[i] !== b.path[i]) return a.path[i] < b.path[i];
  return a.path.length < b.path.length;
};

/**
 * Slide N's build order (PRESENTING_EDITING, the Builds tab; SVG_DIAGRAMS'
 * front and back), as the author arranged it: `groups` is the slide's clicks
 * in the order they are to play, each a list of the nodes that arrive on it,
 * `{ index, path?, tag?, count? }` (a node addressed as every element edit
 * addresses one; `count` the steps it brings, a code block's lines or a
 * stroke's stages, 1 when left out). Every step of the slide is to be named:
 * an order key competes with the document position of a step that has none.
 *
 * Each node is stamped `data-build-order` with its click's key, the keys
 * counting up from 1, nodes on one click sharing theirs (equal explicit keys
 * arrive together, BUILD_SEMANTICS) and a node of several steps taking a key
 * a step. When the order asked for is the file's own (one node a click, each
 * after the one before it), every `data-build-order` named is taken off
 * instead, so a deck put back as it was says nothing about its order.
 * Returns `{ html, orders }`: the deck, and each node's order as written
 * (`order` a string, or null where it was taken off) for a page to show.
 * `freeze` stamps every node even when the order is the file's own: what
 * front and back needs before it moves a node (setDiagramOrder), since the
 * order the file's positions give is about to change.
 */
export function setSlideBuildOrder(html, slide, groups, { freeze = false } = {}) {
  if (!Array.isArray(groups) || !groups.length || groups.some((g) => !Array.isArray(g) || !g.length)) throw badRequest('groups are lists of the nodes each click brings');
  const flat = groups.flat();
  if (flat.length > 512) throw badRequest('too many steps');
  for (const n of flat) {
    if (!n || !Number.isInteger(n.index) || n.index < 0) throw badRequest('bad node');
    checkPath(n.path ?? []);
    if (n.tag != null && typeof n.tag !== 'string') throw badRequest('bad tag');
    if (n.count !== undefined && (!Number.isInteger(n.count) || n.count < 1 || n.count > 256)) throw badRequest('bad count');
  }
  const seen = new Set();
  for (const n of flat) {
    const k = `${n.index}:${(n.path ?? []).join('.')}`;
    if (seen.has(k)) throw badRequest(`a node is named twice: #${n.index}${n.path?.length ? ` › ${n.path.join('.')}` : ''}`);
    seen.add(k);
  }
  const at = (n) => ({ index: n.index, path: n.path ?? [] });
  const asWritten = !freeze && groups.every((g) => g.length === 1) && flat.every((n, i) => i === 0 || fileBefore(at(flat[i - 1]), at(n)));
  const orders = [];
  let out = html;
  let key = 1;
  for (const g of groups) {
    for (const n of g) {
      const order = asWritten ? null : String(key);
      const e = openElement(out, slide, n.index);
      e.edit(n.path ?? [], n.tag ?? null, (attrs) => withAttr(attrs, 'data-build-order', order));
      out = e.html();
      orders.push({ index: n.index, path: n.path ?? [], order });
    }
    key += Math.max(...g.map((n) => n.count ?? 1));
  }
  return { html: out, orders };
}

// ── pictures after the drop (PRESENTING_EDITING) ─────────────────────────
// A dropped picture is an `<img>`, and these are what can be done to it
// without the HTML: its size, its alt text, the file it points at, a caption
// around it, and the slide's own background. Each is a closed shape, written
// textually into the one open tag (or the one section tag) it is about, so
// the author's bytes around it survive.

/** The bounds of a picture's written width, in deck units (the stage is scaled, not the picture). */
export const PICTURE_WIDTH = Object.freeze({ min: 16, max: 4096 });
/** What a corner handle sizes by its width: a picture, a diagram, a framed web page. */
const SIZED = new Set(['img', 'svg', 'iframe']);

/**
 * Change ONE picture: the `<img>` at `path` below slide N's element `index`
 * (`[]` when the picture is the element). Each field left out is left alone:
 *   width    a whole number of deck units in PICTURE_WIDTH, or null for the
 *            picture's natural size. Written as the `width` attribute, which
 *            every theme's `max-width: 100%` still caps and the stage scales
 *            with the slide; a `height` attribute and an inline width or
 *            height would fight it (stretch it, or win), so they go.
 *   alt      any string, escaped; '' says the picture is decoration.
 *   src      a relative path beside the deck (relativeSrc), nothing else.
 *   caption  a string: the picture is wrapped in a `<figure>` with that
 *            `<figcaption>`, unless it is in one already.
 * Anything but an `<img>` there is refused, and a path that lands elsewhere
 * is stale.
 */
export function setElementPicture(html, slide, index, { path = [], tag = 'img', width, alt, src, caption } = {}) {
  if (width !== undefined && width !== null
      && (typeof width !== 'number' || !Number.isFinite(width) || Math.round(width) < PICTURE_WIDTH.min || Math.round(width) > PICTURE_WIDTH.max)) {
    throw badRequest(`a picture's width is a number of deck units from ${PICTURE_WIDTH.min} to ${PICTURE_WIDTH.max}, or null for its own size`);
  }
  if (alt !== undefined && (typeof alt !== 'string' || alt.length > 2000)) throw badRequest('alt text is a string of at most 2000 characters');
  if (src !== undefined && !relativeSrc(src)) throw badRequest('an image src must be a relative path beside the deck');
  if (caption !== undefined && (typeof caption !== 'string' || caption.length > 400 || /[\u0000-\u001f\u007f]/.test(caption))) throw badRequest('a caption is one line of at most 400 characters');
  if (width === undefined && alt === undefined && src === undefined && caption === undefined) throw badRequest('nothing to change on the picture');
  const e = openElement(html, slide, index);
  const at = e.at(path, tag);
  // a diagram and a framed web page are sized the way a picture is, by its
  // width alone; the rest (alt, a new file, a caption) is a picture's
  if (!SIZED.has(at.found)) throw badRequest(`not a picture: <${at.found}>`);
  if (at.found !== 'img' && (alt !== undefined || src !== undefined || caption !== undefined)) throw badRequest(`a <${at.found}> takes a width, nothing else of a picture's`);
  let { attrs, close, rest } = splitOpenTag(e.src(at));
  if (width !== undefined) {
    attrs = withAttr(withAttr(attrs, 'height', null), 'width', width === null ? null : Math.round(width));
    attrs = withStyle(withStyle(attrs, 'width', null), 'height', null);
  }
  if (alt !== undefined) attrs = withAttr(attrs, 'alt', alt);
  if (src !== undefined) attrs = withAttr(attrs, 'src', src);
  let node = attrs + close + rest;
  if (caption !== undefined) {
    if (at.parent?.tag === 'figure') throw badRequest('this picture has a caption already: it is in a <figure>');
    const words = escapeHtml(caption);
    // the figure opens where the picture's line did, one step in for what it holds
    const lead = e.lead(at);
    node = /^[ \t]*$/.test(lead)
      ? `<figure>\n${lead}  ${node}\n${lead}  <figcaption>${words}</figcaption>\n${lead}</figure>`
      : `<figure>${node}<figcaption>${words}</figcaption></figure>`;
  }
  e.splice(at.start, at.end, node);
  return e.html();
}

/** What a turn edit may do (Turn ▸, DECK_ANATOMY): its role, its kind, a turn after it, or it gone. */
export const TURN_OPS = ['role', 'kind', 'add', 'remove'];

/**
 * One turn of a conversation (`<div class="conversation">`, DECK_ANATOMY), at
 * `path` below slide N's element `index` (the conversation itself, or a column
 * holding it), changed in ONE edit:
 *   role    `value` a word (user, agent, tool, system or the author's own), written as `data-role`
 *   kind    `value` speech, thought or tool-call: `data-kind`, none for speech
 *   add     a turn after it, at its indentation: whoever speaks next (nextTurnRole),
 *           a tool's answer named after the call it answers; answers the new turn's `path`
 *   remove  it out of the conversation; the last turn stays (remove the conversation instead)
 * A path that is not a turn of a conversation is refused, as a stale one is.
 */
export function setConversationTurn(html, slide, index, { path = [], tag = 'p', op, value = null } = {}) {
  if (!TURN_OPS.includes(op)) throw badRequest(`a turn's edit is ${TURN_OPS.join(', ')}`);
  checkPath(path, { nested: true });
  if (op === 'role' && !(typeof value === 'string' && ROLE_WORD.test(value))) throw badRequest('a role is one word, like user, agent, tool or system');
  if (op === 'kind' && !TURN_KINDS.includes(value)) throw badRequest(`a turn's kind is ${TURN_KINDS.join(', ')}`);
  const e = openElement(html, slide, index);
  const at = e.at(path, tag);
  const holder = e.at(path.slice(0, -1));
  const holderAttrs = splitOpenTag(e.el.slice(holder.start, holder.end)).attrs;
  if (!/^<div\b/i.test(holderAttrs) || !/(^|\s)conversation(\s|$)/.test(attrOf(holderAttrs, 'class') ?? '')) {
    throw stale(`slide ${slide} #${index}: the file has no conversation turn at ${path.join('.')} — reload and try again`);
  }
  if (op === 'role') { e.edit(path, tag, (attrs) => withAttr(attrs, 'data-role', value)); return { html: e.html(), path }; }
  if (op === 'kind') { e.edit(path, tag, (attrs) => withAttr(attrs, 'data-kind', value === 'speech' ? null : value)); return { html: e.html(), path }; }
  const turns = elementChildRanges(e.el.slice(holder.start, holder.end)).filter((r) => !['aside', 'script', 'style', 'template'].includes(r.tag));
  if (op === 'remove') {
    if (turns.length <= 1) throw badRequest('a conversation keeps one turn: remove the conversation instead');
    e.el = withoutNodes(e.el, [[at.start, at.end]]);
    return { html: e.html(), path };
  }
  // add: whoever speaks next, at the turn's own indentation
  const { attrs, rest } = splitOpenTag(e.src(at));
  const role = attrOf(attrs, 'data-role') ?? '';
  const kind = attrOf(attrs, 'data-kind');
  const next = nextTurnRole(role, kind);
  const named = next === 'tool' ? callName(decodeText(rest.replace(/<\/[a-z][\w-]*>\s*$/i, '').replace(/<[^>]*>/g, ''))) : null;
  const turn = `<p data-role="${escapeHtml(next)}"${named ? ` data-name="${escapeHtml(named)}"` : ''}>New turn</p>`;
  const lead = e.lead(at);
  e.splice(at.end, at.end, /^[ \t]*$/.test(lead) ? `\n${lead}${turn}` : turn);
  return { html: e.html(), path: [...path.slice(0, -1), path.at(-1) + 1] };
}

/**
 * The settings an element's Options tab writes (PRESENTING_EDITING), a closed
 * set per tag. A code block's (CODE_AND_MATH): its language (the `language-`
 * class of its `<code>`), line numbers (bare), its fit (`data-fit` bare, or
 * `"fill"`, CODE_AND_MATH), its line
 * steps (`data-lines`), whether the walk ends with every line lit
 * (`data-lines-end="all"`), each step's callout (`data-callouts`, #1182) and
 * whether earlier callouts stay (`data-callouts-keep`, bare).
 */
export const ELEMENT_OPTIONS = {
  pre: ['language', 'data-lines-numbers', 'data-fit', 'data-lines', 'data-lines-end', 'data-callouts', 'data-callouts-keep'],
  // a video on a slide (DECK_ANATOMY): its file, its toggles (bare), its poster
  video: ['src', 'controls', 'loop', 'muted', 'autoplay', 'poster'],
  // a terminal (TERMINAL_PLAYER): a `<div class="terminal">`, its recording and how it plays
  div: ['data-cast', 'data-mode', 'data-title', 'data-rows', 'data-type-speed', 'data-type-sound', 'data-poster'],
  // a framed web page: its address (https only) and the title a screen reader says
  iframe: ['src', 'title'],
  // a figure's value (DECK_ANATOMY): whether it counts up as it arrives, and from where
  p: ['data-count', 'data-count-from'],
};
const OPTION_HOLDER = { pre: 'a code block', video: 'a video', div: 'a terminal', iframe: 'a web page', p: 'a figure' };
/** A terminal's settings, each its one shape (TERMINAL_PLAYER); null takes one off. */
const TERMINAL_SHAPES = {
  'data-cast': [(v) => relativeSrc(v) && /\.cast(\.json)?$/i.test(v), 'a recording is a .cast.json (or .cast) beside the deck, given by its relative path'],
  'data-mode': [(v) => v === 'step' || v === 'play', 'a terminal plays step (a command a click) or play (by itself)'],
  'data-title': [(v) => typeof v === 'string' && v.length <= 80 && !/[\u0000-\u001f]/.test(v), 'a title is one line of at most 80 characters'],
  'data-rows': [(v) => /^\d+$/.test(String(v)) && Number(v) >= 4 && Number(v) <= 60, 'rows is a whole number from 4 to 60'],
  'data-type-speed': [(v) => /^\d+$/.test(String(v)) && Number(v) >= 1 && Number(v) <= 10, 'typing speed is 1 (slow) to 10 (fast)'],
  'data-type-sound': [(v) => ['thocky', 'creamy', 'clacky', 'off'].includes(v), 'a typing sound is thocky, creamy, clacky or off'],
  'data-poster': [(v) => /^\d+$/.test(String(v)) && Number(v) >= 0 && Number(v) <= 99, 'a poster is how many steps show before it plays, 0 to 99'],
};
const BARE_OPTIONS = new Set(['data-lines-numbers', 'data-callouts-keep', 'controls', 'loop', 'muted', 'autoplay', 'data-count']);
/** Where a figure's count starts: a plain number, as the runtime reads it (figure.js countFrom). */
const COUNT_FROM = /^-?\d{1,12}(?:\.\d{1,6})?$/;

/**
 * Slide N's element `index` (or the node at `path` inside it) given the
 * settings in `set` (`{ name: value | null }`, null taking one off), each
 * checked against its tag's closed set, in ONE edit. A code block's language
 * is one the runtime highlights or '' (plain), its toggles `true` or null,
 * and its steps lines the block has: a line past its end is refused, in words.
 */
export function setElementOptions(html, slide, index, { path = [], tag = 'pre', set } = {}) {
  const names = ELEMENT_OPTIONS[String(tag)];
  if (!names) throw badRequest(`no settings are written for <${tag}>`);
  if (!set || typeof set !== 'object' || Array.isArray(set) || !Object.keys(set).length) throw badRequest('nothing to change');
  for (const [k, v] of Object.entries(set)) {
    if (!names.includes(k)) throw badRequest(`${OPTION_HOLDER[tag]} has no setting ${JSON.stringify(k).slice(0, 40)}`);
    if (BARE_OPTIONS.has(k) && v !== true && v !== null) throw badRequest(`${k} is on (true) or off (null)`);
    if (tag === 'iframe' && k === 'src' && !webAddress(v)) throw badRequest('a web page is an https address (https://example.com/page)');
    if (tag === 'iframe' && k === 'title' && !(typeof v === 'string' && v.trim() && v.length <= 120 && !/[\u0000-\u001f]/.test(v))) throw badRequest('a web page keeps a title, one line of at most 120 characters: a screen reader says it');
    if (tag === 'video' && k === 'src' && !(relativeSrc(v) && /\.(mp4|webm)$/i.test(v))) throw badRequest('a video is an mp4 or a webm beside the deck, given by its relative path');
    if (k === 'poster' && v !== null && !(relativeSrc(v) && /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(v))) throw badRequest('a poster is a picture beside the deck, given by its relative path, or null for none');
    if (tag === 'div' && v !== null && !TERMINAL_SHAPES[k][0](v)) throw badRequest(TERMINAL_SHAPES[k][1]);
    if (tag === 'div' && k === 'data-cast' && v === null) throw badRequest('a terminal keeps its recording: remove the terminal instead');
    if (k === 'language' && v !== null && v !== '' && !CODE_LANGUAGES.some(([l]) => l === v)) throw badRequest(`not a language the runtime highlights: ${String(v).slice(0, 40)}`);
    if (k === 'data-lines' && v !== null && (typeof v !== 'string' || v.length > 400)) throw badRequest('data-lines is its steps, like 1-2|4, or null');
    if (k === 'data-fit' && v !== true && v !== 'fill' && v !== null) throw badRequest('a fit is shrink (true), fill ("fill") or off (null)');
    if (k === 'data-lines-end' && v !== null && v !== 'all') throw badRequest('a line walk ends lit (all) or on its last step (null)');
    if (k === 'data-count-from' && v !== null && !COUNT_FROM.test(String(v))) throw badRequest('a count starts from a plain number, like 0, 50 or 1.5, or null for 0');
    if (k === 'data-callouts' && v !== null && !(typeof v === 'string' && v.length <= 2000 && !/[\u0000-\u001f]/.test(v))) throw badRequest('data-callouts is a label a step, like The model|The tools, or null');
  }
  const e = openElement(html, slide, index);
  const at = e.at(path, tag);
  if (tag === 'iframe') {
    e.edit(path, tag, (attrs) => Object.entries(set).reduce((a, [n, v]) => withAttr(a, n, v), attrs));
    return e.html();
  }
  if (tag === 'p') {
    if (attrOf(splitOpenTag(e.src(at)).attrs, 'data-figure') === null) throw badRequest('only a figure\'s value (data-figure) has these settings');
    e.edit(path, tag, (attrs) => Object.entries(set).reduce((a, [n, v]) => withAttr(a, n, v === null || v === true ? v : String(v)), attrs));
    return e.html();
  }
  if (tag === 'div') {
    if (!/(^|\s)terminal(\s|$)/.test(attrOf(splitOpenTag(e.src(at)).attrs, 'class') ?? '')) throw badRequest('only a terminal has these settings');
    e.edit(path, tag, (attrs) => Object.entries(set).reduce((a, [n, v]) => withAttr(a, n, v === null ? null : String(v)), attrs));
    return e.html();
  }
  if (tag === 'video') {
    // one that plays on arrival is muted: a browser refuses to start one with sound
    const had = splitOpenTag(e.src(at)).attrs;
    const on = (k) => (Object.hasOwn(set, k) ? set[k] === true : attrOf(had, k) !== null);
    if (on('autoplay') && !on('muted')) throw badRequest('a video that plays when its slide arrives is muted: a browser will not start one with sound');
    e.edit(path, tag, (attrs) => Object.entries(set).reduce((a, [n, v]) => withAttr(a, n, v), attrs));
    return e.html();
  }
  const kids = elementChildRanges(e.src(at));
  const k = kids.findIndex((r) => r.tag === 'code');
  if (k < 0) throw badRequest('this code block has no <code> in the file');
  const codeAt = e.at([...path, k], 'code');
  if (typeof set['data-lines'] === 'string') {
    const total = lineCount(decodeText(splitOpenTag(e.src(codeAt)).rest.replace(/<\/code>\s*$/i, '')));
    const why = linesError(set['data-lines'], total);
    if (why) throw badRequest(why);
  }
  // the <code> first: it is inside the <pre>, so the <pre>'s edit moves nothing it needs
  if (Object.hasOwn(set, 'language')) {
    e.edit([...path, k], 'code', (attrs) => {
      const had = (attrOf(attrs, 'class') ?? '').split(/\s+/).filter(Boolean);
      const at0 = had.findIndex((c) => c.startsWith('language-'));
      // the name the file has stays when it already means this language (js, not javascript)
      if (at0 >= 0 && languageOf(had[at0].slice(9)) === (set.language ?? '')) return attrs;
      const rest = had.filter((c) => !c.startsWith('language-'));
      const cls = set.language ? [...rest.slice(0, Math.max(at0, 0)), `language-${set.language}`, ...rest.slice(Math.max(at0, 0))] : rest;
      return withAttr(attrs, 'class', cls.length ? cls.join(' ') : null);
    });
  }
  const own = Object.entries(set).filter(([n]) => n !== 'language');
  if (own.length) e.edit(path, tag, (attrs) => own.reduce((a, [n, v]) => withAttr(a, n, v === '' ? null : v), attrs));
  return e.html();
}

/** The background attributes that mean nothing once a slide has no background media. */
const BACKGROUND_TUNING = ['data-background-size', 'data-background-position', 'data-background-dim'];

/**
 * Slide N's background picture (DECK_ANATOMY, background media):
 * `data-background-image` set to `src` (a relative path beside the deck) in
 * its own place on the `<section>` tag, or added; null takes it off, and with
 * it the size, position and dim that tuned it, unless a background video is
 * still there to be tuned.
 */
export function setSlideBackground(html, slide, src) {
  if (src !== null && !relativeSrc(src)) throw badRequest('a background src must be a relative path beside the deck');
  const { parts, idx } = locateSlide(html, slide);
  const { attrs: had, close, rest } = splitOpenTag(parts[idx]);
  let attrs = withAttr(had, 'data-background-image', src);
  if (src === null && attrOf(attrs, 'data-background-video') === null) {
    for (const name of BACKGROUND_TUNING) attrs = withAttr(attrs, name, null);
  }
  parts[idx] = attrs + close + rest;
  return parts.join('');
}

/**
 * "Use as slide background": the picture at `path` below slide N's element
 * `index` leaves the slide's content and becomes its background, in ONE edit.
 * Its `src` is the file's, and must be a path beside the deck (a data: URI or
 * a link is refused: a background is a file the deck carries). A `<figure>`
 * the picture leaves empty goes with it; one with a caption keeps the caption.
 * Returns `{ html, src, removed }`: `removed` is the path that went (`[]` for
 * the element itself).
 */
export function pictureToBackground(html, slide, index, { path = [], tag = 'img' } = {}) {
  const e = openElement(html, slide, index);
  const at = e.at(path, tag);
  if (at.found !== 'img') throw badRequest(`not a picture: <${at.found}>`);
  const src = attrOf(splitOpenTag(e.src(at)).attrs, 'src');
  if (!relativeSrc(src)) throw badRequest('only a picture beside the deck can become its background (this one is inline or a link)');
  const removed = at.parent?.tag === 'figure' && elementChildRanges(e.src(at.parent)).length === 1 ? path.slice(0, -1) : path;
  const out = removed.length ? removeNestedElement(html, slide, index, { path: removed }) : removeSlideElement(html, slide, index);
  return { html: setSlideBackground(out, slide, src), src, removed };
}

/**
 * What a slide's settings write (the inspector's Slide tab, PRESENTING_EDITING):
 * each `<section>` attribute the vocabulary lists (DECK_ANATOMY) that has no
 * route of its own, with the one shape of value it takes. `true` is the
 * attribute written bare, null takes it off; anything else is refused. Left
 * out, because a route of their own writes them: `data-layout`,
 * `data-template`, `data-hidden` (HIDDEN_SLIDES), `data-background-image`
 * and `data-face`.
 */
const SLIDE_NUMBER = /^\d{1,4}(?:\.\d{1,3})?$/;
const seconds = (max) => (v) => typeof v === 'string' && SLIDE_NUMBER.test(v) && Number(v) <= max;
const bareOnly = (v) => v === true;
const oneOf = (...vs) => (v) => vs.includes(v);
const POSITION_WORD = '(?:left|center|right|top|bottom|\\d{1,3}%)';
/** Words on one line, trimmed, 1 to `max` characters. */
const oneLine = (v, max) => v.trim() === v && v.length >= 1 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const SLIDE_ATTRS = {
  // a chapter's name: words on one line, bounded
  'data-module': (v) => typeof v === 'string' && v.trim() === v && v.length >= 1 && v.length <= 120 && !/[\u0000-\u001f\u007f]/.test(v),
  // a run of slides (DECK_ANATOMY, #1188): its groups, a slide's group, its count and where it ends
  'data-steps': (v) => typeof v === 'string' && oneLine(v, 600) && parseSteps(v).length >= 1,
  'data-step': (v) => typeof v === 'string' && oneLine(v, STEP_NAME_MAX),
  'data-steps-count': bareOnly,
  'data-steps-end': bareOnly,
  'data-transition': oneOf('none', 'fade', 'slide', 'scale', 'flip'),
  'data-auto-animate': bareOnly,
  // planned seconds, whole (setSlideTiming writes the same)
  'data-timing': (v) => typeof v === 'string' && /^[1-9]\d{0,4}$/.test(v),
  'data-pin': (v) => v === true || v === 'none' || seconds(2000)(v),
  'data-subtitle': oneOf('none'),
  'data-background-video': (v) => typeof v === 'string' && relativeSrc(v),
  'data-background-poster': (v) => typeof v === 'string' && relativeSrc(v),
  'data-background-size': oneOf('cover', 'contain'),
  'data-background-position': (v) => typeof v === 'string' && new RegExp(`^${POSITION_WORD}(?: ${POSITION_WORD})?$`).test(v),
  'data-background-dim': (v) => typeof v === 'string' && /^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/.test(v),
  'data-logo': (v) => v === true || seconds(2000)(v),
  'data-math': bareOnly,
  'data-static-ok': bareOnly,
  'data-dense-ok': bareOnly,
  'data-narration': oneOf('hold'),
  'data-narration-pause': seconds(60),
  'data-narration-beat-pause': seconds(60),
  'data-narration-sentence-pause': seconds(60),
  'data-video-hold': seconds(600),
};
export const SLIDE_ATTR_NAMES = Object.freeze(Object.keys(SLIDE_ATTRS));

/**
 * Slide N's `<section>` with each attribute of `set` (`{ name: value }`)
 * written in its own place, its quote kept (withAttr), or added last: a
 * string is its value, `true` writes it bare, null takes it off. Every name
 * and value is checked first (SLIDE_ATTRS), so a refusal writes nothing.
 */
export function setSlideAttrs(html, slide, set) {
  if (!set || typeof set !== 'object' || Array.isArray(set)) throw badRequest('bad set');
  const entries = Object.entries(set);
  if (!entries.length || entries.length > SLIDE_ATTR_NAMES.length) throw badRequest('bad set');
  for (const [name, value] of entries) {
    const ok = Object.hasOwn(SLIDE_ATTRS, name) ? SLIDE_ATTRS[name] : null;
    if (!ok) throw badRequest(`not a slide attribute this server writes: ${String(name).slice(0, 40)}`);
    if (value !== null && !ok(value)) throw badRequest(`not a value ${name} takes: ${String(value).slice(0, 40)}`);
  }
  const { parts, idx } = locateSlide(html, slide);
  const { attrs: had, close, rest } = splitOpenTag(parts[idx]);
  parts[idx] = entries.reduce((a, [name, value]) => withAttr(a, name, value), had) + close + rest;
  return parts.join('');
}

/**
 * The edit history: whole-file snapshots, in memory, capped. record() the
 * content a mutation is about to replace; undo()/redo() take the CURRENT
 * file content (which may include edits made outside the server — those
 * land on the opposite stack, so nothing is silently lost) and return what
 * to write, or null when the stack is empty.
 */
/**
 * What a write route did, in the words the page's debug log shows beside a
 * reload (PRESENTING, debug log). The reload message names it, so a page that
 * comes back can say WHY it went — "notes saved · this tab" rather than a
 * bare reload, which is the one thing a log wiped by the reload cannot say.
 */
const WRITE_LABELS = {
  '/deck/edit/slide/notes': 'notes saved',
  '/deck/edit/slide/sources': 'sources saved',
  '/deck/edit/timings': 'rehearsal timings saved',
  '/deck/edit/slide/layout': 'layout picked',
  '/deck/edit/slide/template': 'template switched',
  '/deck/edit/slide/hidden': 'slide hidden or shown',
  '/deck/edit/slide/attr': 'slide settings changed',
  '/deck/edit/config': 'deck settings changed',
  '/deck/edit/replace': 'text replaced',
  '/deck/edit/element/paste': 'element pasted',
  '/deck/edit/slide/face': 'face placed',
  '/deck/edit/slide': 'slides rearranged',
  '/deck/edit/narration': 'narration track saved',
  '/deck/edit/narration/record': 'narration recorded',
  '/deck/edit/narration/delete': 'narration voice deleted',
  '/deck/edit/narration/dialogue': 'joined track built',
  '/deck/edit/element/remove': 'element removed',
  '/deck/edit/element/content': 'element content saved',
  '/deck/edit/element/effect': 'build effect set',
  '/deck/edit/element/build': 'build changed',
  '/deck/edit/element/move': 'element moved',
  '/deck/edit/element/order': 'diagram order changed',
  '/deck/edit/element/group': 'diagram shapes grouped',
  '/deck/edit/element/duplicate': 'element duplicated',
  '/deck/edit/element/join': 'elements joined into one',
  '/deck/edit/element/style': 'colours saved',
  '/deck/edit/element/concept': 'concept set',
  '/deck/edit/element/text': 'text saved',
  '/deck/edit/element/geometry': 'diagram shapes moved',
  '/deck/edit/element/canvas': 'diagram canvas changed',
  '/deck/edit/element/shape': 'diagram shape added',
  '/deck/edit/element/connector': 'connector saved',
  '/deck/edit/element/image': 'image placed',
  '/deck/edit/element/insert': 'element added',
  '/deck/edit/element/picture': 'picture changed',
  '/deck/edit/element/options': 'element settings changed',
  '/deck/edit/element/turn': 'conversation turn changed',
  '/deck/edit/slide/background': 'slide background set',
  '/deck/edit/slide/builds': 'build order set',
  '/deck/edit/concepts': 'concept colours saved',
  '/deck/edit/asset': 'asset added',
  '/deck/edit/undo': 'undo',
  '/deck/edit/undo/to': 'went to a step in History',
  '/deck/edit/redo': 'redo',
  '/deck/edit/restore': 'restored from git',
  '/deck/edit/theme': 'theme picked',
  '/deck/edit/brand-themes': 'brand themes set',
  '/deck/edit/theme/add': 'theme added',
  '/deck/edit/theme/mark': 'theme marked',
  '/deck/edit/font/mark': 'font marked',
  '/deck/edit/design-system/apply': 'design system applied',
  '/deck/edit/design-system/mark': 'design system marked',
  '/deck/edit/design-system/migrate': 'design system migrated',
  '/deck/edit/check/fix': 'problem fixed',
  '/deck/edit/candidate/apply': 'reviewed fix applied',
  '/deck/edit/enhance': 'script enhanced',
  '/deck/edit/wizard': 'engine set up',
  '/deck/upstream/pull': 'git pull',
};
export function whatWrote(pathname) {
  return WRITE_LABELS[pathname] ?? `${String(pathname ?? '').replace(/^\/deck\/(edit\/)?/, '').replace(/\//g, ' ') || 'the deck'} written`;
}

/**
 * What the agent panel shows of an agent's report: all of it up to `max`,
 * and past that its start and its end with what was cut said between them.
 * A report leads with what it did, so the start is never the part to lose.
 */
export function reportText(text, max = 4000) {
  const s = String(text ?? '').trim();
  if (s.length <= max) return s;
  const end = Math.floor(max / 4);
  return `${s.slice(0, max - end).trimEnd()}\n…\n${s.slice(-end).trimStart()}`;
}

/**
 * The reason a reload carries. A write of the server's own within the last
 * moments is that write; the file changing while an agent runs is the
 * agent's; anything else changed on disk by a hand this server never saw —
 * an editor, git, a tool — and, given the bytes the pages show and the bytes
 * now, says which slides and how (null when nothing a page shows changed).
 * The page shows it as the first line after the reload, with "this tab" or
 * "another tab" when the write said which page.
 */
export const RELOAD_WRITE_WINDOW_MS = 2000;
export function describeReload({ write = null, agent = null, now = Date.now(), before = null, after = null } = {}) {
  if (write && now - write.at <= RELOAD_WRITE_WINDOW_MS) return { reload: write.what, from: write.from ?? null };
  // a job that names its own reason says it (a migration: "migrated to acme 6.0.0")
  if (agent) return { reload: agent.reload ?? `${agent.agent}'s edit`, from: null };
  // An outside edit, read against the bytes the pages show (cli/outside-edit.mjs):
  // said slide by slide, the changed slides' markup when the pages can swap
  // them in place, and where each slide went. `reload` stays the reason, so
  // an older page, which reloads on any message, still does.
  if (typeof before === 'string' && typeof after === 'string') {
    const o = outsideEdit(before, after);
    if (!o) return null;
    return { reload: o.said, from: null, ...(o.patch ? { patch: o.patch } : {}), land: o.land };
  }
  return { reload: 'changed on disk — an editor, git, or a tool outside this server', from: null };
}

/**
 * Undo and redo, as snapshots of the deck. An entry is the deck's text, or
 * `{ deck, files: { <path>: text } }` for one step that also wrote files
 * beside it (a migration renames in the stylesheets the deck links), so one
 * Z puts them all back. `current` may be a function of the entry being
 * taken, for the caller to snapshot exactly the files that entry names.
 */
/**
 * Each entry also carries what it was, `{ what, slide }`, so an undo can say
 * what it took back and the page can go to it (PRESENTING_EDITING). `describe`
 * names an entry recorded without one (the route doing the writing, below).
 *
 * A STRETCH is several writes that are one change to the person making them:
 * the notes card saves itself at every pause in the typing, and one undo per
 * pause took a paragraph back a phrase at a time. A record whose `stretch`
 * matches the newest entry's, made within `STRETCH_MS` of the last one and
 * straight on from what that one wrote (`after`), joins it instead of adding
 * one: the entry keeps the text from before the stretch began.
 */
export const STRETCH_MS = 60_000;
export const HISTORY_MAX_BYTES = 256 * 1024 * 1024;
const snapshotText = (entry) => typeof entry === 'string' ? entry : entry?.deck;

export function createHistory(limit = 200, { describe = () => null, clock = Date.now, maxBytes = HISTORY_MAX_BYTES } = {}) {
  const past = [];
  const future = [];
  let seq = 0;      // every step's own number: what the History panel names one by
  // Where the last commit stands among the steps (HISTORY_STEPS): the step the
  // deck stood on when it was last seen to be what git holds, `'base'` for the
  // deck before them all, null when no commit is known to hold any of it (a
  // session that began with uncommitted work, or no git). ONE mark, read
  // against the line of steps, not a flag on each: a flag went stale the
  // moment a step was undone past a commit and committed again.
  let held = null;
  let sizes = new Map();
  function intern(entry) {
    const text = (value) => {
      if (typeof value !== 'string') return value;
      const saved = sizes.get(value);
      if (saved) return saved.text;
      sizes.set(value, { text: value, bytes: Buffer.byteLength(value) });
      return value;
    };
    if (typeof entry !== 'object' || entry === null) return text(entry);
    return {
      ...entry, deck: text(entry.deck),
      ...(entry.files ? { files: Object.fromEntries(Object.entries(entry.files).map(([name, value]) => [name, text(value)])) } : {}),
    };
  }
  const now = (current, entry) => (typeof current === 'function' ? current(entry) : current);
  function trim() {
    const next = new Map();
    const refs = new Map();
    let bytes = 0;
    function texts(item) {
      return [snapshotText(item.entry), item.after, ...Object.values(item.entry?.files ?? {})]
        .filter((text) => typeof text === 'string');
    }
    for (const item of [...past, ...future]) {
      for (const text of texts(item)) {
        if (!refs.has(text)) {
          const size = sizes.get(text) ?? { text, bytes: Buffer.byteLength(text) };
          next.set(text, size);
          bytes += size.bytes;
        }
        refs.set(text, (refs.get(text) ?? 0) + 1);
      }
    }
    while (past.length + future.length > limit || bytes > maxBytes) {
      const dropped = past.length ? past.shift() : future.shift();
      // the commit's own step dropped: the deck before the steps left IS the
      // commit; dropped from under a commit at the start, it is past it
      held = held === dropped.id ? 'base' : held === 'base' ? null : held;
      for (const text of texts(dropped)) {
        const left = refs.get(text) - 1;
        if (left) refs.set(text, left);
        else { bytes -= next.get(text).bytes; next.delete(text); refs.delete(text); }
      }
    }
    sizes = next;
  }
  function move(from, to, current, apply = () => {}) {
    const item = from.at(-1);
    if (!item) return null;
    const inverse = now(current, item.entry);
    apply(item.entry);
    from.pop();
    to.push({ ...item, entry: intern(inverse), after: snapshotText(item.entry) });
    trim();
    return item.entry;
  }
  // The steps in the order they were made: the ones the deck stands on, then
  // the undone ones, the next to be redone first.
  const timeline = () => [...past, ...[...future].reverse()];
  // The deck before step `k` of that line: what a step that stands recorded,
  // and what an undone one was taken back to.
  const beforeStep = (line, k) => (k < past.length ? snapshotText(line[k].entry) : line[k].after);
  return {
    record(before, meta = describe(), after = undefined) {
      before = intern(before);
      after = intern(after);
      const at = clock();
      const top = past.at(-1);
      if (meta?.stretch && top?.meta?.stretch === meta.stretch && !future.length
        && at - top.at <= STRETCH_MS && typeof before === 'string' && before === top.after) {
        top.at = at;
        top.after = after;
      } else {
        // the commit stood on a step this edit drops: what it still holds of
        // the steps left is every one the deck stands on
        if (future.some((item) => item.id === held)) held = past.at(-1)?.id ?? 'base';
        past.push({ id: ++seq, entry: before, meta: meta ?? null, at, after });
      }
      future.length = 0;
      trim();
    },
    undo: (current, apply) => move(past, future, current, apply),
    redo: (current, apply) => move(future, past, current, apply),
    matches(dir, current) {
      const entry = (dir === 'redo' ? future : past).at(-1);
      return entry?.after === undefined || entry.after === current;
    },
    /** What the next undo (or redo) takes back, or null when it was not said. */
    next(dir) {
      const meta = (dir === 'redo' ? future : past).at(-1)?.meta;
      return meta ? { what: meta.what ?? null, slide: meta.slide ?? null } : null;
    },
    counts() { return { undo: past.length, redo: future.length }; },
    /**
     * Every step there is, newest first, for the History panel
     * (PRESENTING_EDITING): the undone ones, which a redo puts back, then the
     * ones the deck stands on. `committed` is a step the last commit holds, undone or not.
     */
    steps() {
      const line = timeline();
      const at = held === null ? -2 : held === 'base' ? -1 : line.findIndex((item) => item.id === held);
      return line.map((item, k) => ({
        id: item.id, what: item.meta?.what ?? null, slide: item.meta?.slide ?? null, at: item.at,
        undone: k >= past.length, committed: k <= at,
      })).reverse();
    },
    /** Does the last commit hold the deck as it was before every step? False when none is known to. */
    baseCommitted: () => held !== null,
    /**
     * The deck around one step: `after` it and `before` it, and `parent`, the
     * step before it (`'base'` for the oldest). `'base'` itself is the deck
     * before any of them. `current` is the deck now, which is what the newest
     * step that still stands left. Null for a step this history no longer has.
     */
    stepAt(id, current) {
      const line = timeline();
      if (id === 'base') {
        return { before: null, after: line.length ? beforeStep(line, 0) : current, parent: null };
      }
      const k = line.findIndex((item) => item.id === id);
      if (k < 0) return null;
      const after = k >= past.length ? snapshotText(line[k].entry) : k === past.length - 1 ? current : beforeStep(line, k + 1);
      return { before: beforeStep(line, k), after, parent: k ? line[k - 1].id : 'base' };
    },
    /** How far the deck is from standing just after a step: undos below zero, redos above, null for one not here. */
    distance(id) {
      if (id === 'base') return 0 - past.length;
      const k = timeline().findIndex((item) => item.id === id);
      return k < 0 ? null : k - (past.length - 1);
    },
    /** The newest step's number, whether it stands or not: what `markCommitted` is told to stop at. */
    newest: () => seq,
    /**
     * A commit holds the deck as it is now: the step it stands on is where the
     * commit stands. `upTo` is the newest step there was when the deck was
     * read, for a reading that took a while: a step made since is not in it.
     */
    markCommitted(upTo = seq) { held = past.findLast((item) => item.id <= upTo)?.id ?? 'base'; },
  };
}

/**
 * What an undo names, by the route that wrote it: "Undid: notes on slide 7".
 * Short nouns, not the reload's past tense ("notes saved"); a route not
 * named here says what the reload says.
 */
const UNDO_LABELS = {
  '/deck/edit/slide/notes': 'notes',
  '/deck/edit/slide/sources': 'sources',
  '/deck/edit/timings': 'rehearsal timings',
  '/deck/edit/slide/layout': 'layout',
  '/deck/edit/slide/template': 'template',
  '/deck/edit/slide/hidden': 'hiding the slide',
  '/deck/edit/slide/attr': 'slide settings',
  '/deck/edit/config': 'deck settings',
  '/deck/edit/replace': 'find and replace',
  '/deck/edit/element/paste': 'pasted element',
  '/deck/edit/slide/face': 'face placement',
  '/deck/edit/slide': 'slide change',
  '/deck/edit/element/remove': 'removed element',
  '/deck/edit/element/content': 'text edit',
  '/deck/edit/element/effect': 'build effect',
  '/deck/edit/element/build': 'build',
  '/deck/edit/element/move': 'move',
  '/deck/edit/element/order': 'front and back',
  '/deck/edit/element/group': 'group',
  '/deck/edit/element/duplicate': 'duplicate',
  '/deck/edit/element/join': 'joined into one',
  '/deck/edit/element/style': 'colours',
  '/deck/edit/element/concept': 'concept',
  '/deck/edit/element/text': 'label edit',
  '/deck/edit/element/geometry': 'move in a diagram',
  '/deck/edit/element/canvas': 'diagram canvas',
  '/deck/edit/element/shape': 'new shape in a diagram',
  '/deck/edit/element/connector': 'connector',
  '/deck/edit/element/image': 'picture',
  '/deck/edit/element/insert': 'added element',
  '/deck/edit/element/picture': 'picture',
  '/deck/edit/element/options': 'settings',
  '/deck/edit/element/turn': 'conversation turn',
  '/deck/edit/slide/background': 'slide background',
  '/deck/edit/slide/builds': 'build order',
  '/deck/edit/concepts': 'concept colours',
  '/deck/edit/restore': 'restore from git',
  '/deck/edit/theme': 'theme',
  '/deck/edit/check/fix': 'quick fix',
  '/deck/edit/candidate/apply': 'reviewed fix',
};
/**
 * The `{ what, slide, stretch }` of a write, from its route and its JSON body:
 * the slide it names, when it names one, and for a notes save the stretch it
 * belongs to (one slide, one page).
 */
export function undoMeta(route, body = '') {
  let b = null;
  try { b = body ? JSON.parse(body) : null; } catch { /* not json */ }
  const slide = Number.isInteger(b?.slide) && b.slide > 0 ? b.slide : null;
  const what = UNDO_LABELS[route] ?? whatWrote(route);
  const stretch = route === '/deck/edit/slide/notes' && slide ? `notes:${slide}:${typeof b?.from === 'string' ? b.from : ''}` : null;
  return { what, slide, ...(stretch ? { stretch } : {}) };
}


// ── git: the durable record (the history above is the fast loop) ──────────
// The plumbing lives in git.mjs now; imported for editMain's use below and
// re-exported so long-standing importers (init, the tests) keep finding it
// where edit grew it.
import { inGitRepo, createRepo, STARTER_GITIGNORE, gitAutocommit, gitAsync, shouldCommit } from './git.mjs';
export { inGitRepo, createRepo, STARTER_GITIGNORE, gitAutocommit };

/** Who the author is, from git's own answer — see cli/review-routes.mjs. */
function reviewerName(cwd = process.cwd()) {
  const cfg = (key) => {
    try { return execFileSync('git', ['config', key], { cwd, encoding: 'utf8' }).trim(); } catch { return ''; }
  };
  const name = cfg('user.name');
  const email = cfg('user.email');
  return (name && email) ? `${name} <${email}>` : (name || email || '');
}


/** `decklight <deck> --no-trust --help`: the no-trust mode's own flags. */
const READ_ONLY_USAGE = `usage: decklight <deck.html|deck.decklight|repository url> --no-trust [--port 8788] [--strict]
                        [--root <dir>] [--remote] [--host <addr>] [--audit]
                        [--no-plugins] [--branch <ref>] [--into <dir>]

  opens a deck in no-trust mode — the safe way in for one you did not write,
  and the only mode a .decklight container opens in. The deck is served from
  its own directory, under a Content-Security-Policy header, with every file
  type a deck cannot use and every dotfile refused; every route that writes
  refuses, and nothing is written. The mode is the run's: it is decided here,
  when the deck is opened, and never from the page.

  A .decklight container (bundle --deck) is unwrapped in memory and treated
  exactly like the deck it wraps: same audit, same policy, same strict rule. Its
  signature is verified and its manifest is printed as what it is — the
  container's own claim about itself, next to the one thing that was checked.
  The manifest's origin (repo and commit) is never printed: the signature
  covers the deck alone, so even on a verified container the origin is whatever
  the packer wrote, and a provenance line nobody vouches for does not belong
  one skim away from a verified identity. It stays in the manifest for tooling
  to read.

  A repository URL (https://github.com/you/talk, git@…, …/talk.git; #path
  picks a deck inside) is cloned to ./<repo> — or the clone already there,
  whichever command made it, is opened — and the deck in it played. The
  clone's upstream is what H checks for the author's newer pushes.

  --branch R the branch or tag to clone (a repository URL)
  --into D   where to clone it (default: ./<repo name>)
  --port N   port to bind; a taken port offers to take over that session
             (on a TTY) or moves on to the next free one            [8788]
  --strict   serve with every script block that is not the runtime removed,
             along with every inline on*= handler, javascript: URL and srcdoc
             document. The removal happens on the way out — the file on disk
             is never touched. Turns itself on when the label finds something.
  --root D   serve D instead of the deck's directory, for a SOURCE deck that
             reaches up for its runtime (demo/talk.html loading
             ../dist/decklight.js). The deck must live under D, and everything
             under D that passes the dotfile and file-type rules becomes
             fetchable by the deck's own script — which is why widening the
             root is a flag you type, never something the cwd decides.
  --remote   also listen on the LAN for the phone remote. Off this machine ONLY
             /deck/remote/* answers, and only with the per-run token the printed URL
             and its QR carry — the deck itself, and every file beside it, stay
             unreachable from the LAN whether or not this flag is passed.
  --host A   the address --remote binds                            [0.0.0.0]
  --audit    print the ingredients label and exit — no server. Exits non-zero
             if the deck runs any script that is not the runtime — a block or
             an executable attribute — so CI can gate on a deck before it is
             forwarded or published.
  --no-plugins  play without your own chrome, whatever is installed.
  --upstream-every N  minutes between upstream checks; 0 turns the check off  [10]
  --no-upstream     never look at the upstream — no git, no network
  --upstream-pull   register the update control the deck's H overlay drives.
                    OFF by default: with it on, any script in the deck can
                    fast-forward the clone the deck was served from.

  Your presenter plugins (decklight library add plugin) are layered on at serve time from
  ~/.decklight/plugins/ — a timer, a teleprompter, a confidence monitor. They
  are YOURS: the deck on disk is untouched, nothing is written into it, and the
  same file played on a machine without them is identical slides and no
  warning. Each one renders inside a sandboxed frame with an opaque origin, so
  it draws chrome and cannot reach the slides — a plugin that asks for slide
  content is refused by name, because a deck has to stay a deterministic
  artifact or two people presenting the same file present different decks.

  A plugin is never part of the ingredients label: the label counts what is in
  the file, the chrome is listed under it as what it is. Loading one registers
  no route and does not widen the policy below by a single source.

  Every no-trust start prints the ingredients label: which runtime is
  embedded and whether its bytes are the ones this install ships, how many
  inert data blocks the runtime will read, and — named, with line numbers —
  every script block that will execute and is NOT accounted for, plus every
  executable attribute (an inline on*= handler, a javascript: or
  data:text/html URL, an inline srcdoc document — the vectors 'unsafe-inline'
  below would otherwise let run unnamed). It is an inventory, not a verdict:
  there is no "safe" here, because the scan is a heuristic over a file someone
  may have edited and a green check would promise more than it can keep.

  A deck with a detached signature beside it (talk.html.sig) is verified BEFORE
  it renders, and the terminal names who signed it — an identity you can judge,
  not a check mark. Sigstore keyless, so there are no keys: the certificate was
  minted for one signature against the signer's OIDC identity and expired
  minutes later; the transparency log is what keeps it checkable. A deck with no
  sidecar is not an alarm — most decks are unsigned, and treating that as a
  finding would train you to ignore the one that matters. Verifying needs the
  sigstore client and the network; when it cannot be done here, that is said as
  its own state and never as a pass.

  When the label finds an unaccounted block — or a signature does not verify,
  or cannot be checked here — strict mode turns ITSELF on and says so in the
  terminal. It does not ask, and there is no --force to turn it
  back off: ten minutes before a talk is the worst possible moment for a
  refusal, and an escape hatch would be reached for exactly then — so the deck
  always plays, and the part nobody can account for is the part that doesn't.
  Removed blocks are named in the terminal, never on the audience's screen.

  What survives strict is what a deck needs to render itself: the runtime, the
  Decklight.init call, JSON data blocks and templates. Builds, layouts, themes,
  charts and background media are markup, CSS and attributes — never at risk. A
  clean deck under --strict is byte-identical to the same deck without it.

  Every response carries this Content-Security-Policy as an HTTP header, which
  the deck cannot override the way it could a <meta> tag:

    ${CSP.replace(/; /g, ';\n    ')}

  Recorded narration from a bucket and external background video still play —
  that is what the https: sources in media-src/connect-src are for. Live voice
  does not: synthesis needs the local bridge, which is a write-mode engine and
  is refused from here.

  Read the policy honestly: script-src carries 'unsafe-inline' because a
  bundled deck IS inline script, so this does not stop a deck from running
  code. It stops that code from reaching anywhere it shouldn't.`;

// `client` is the sigstore client — injectable so a test can drive the
// signature states of `--no-trust --audit` without the network; `undefined`
// means "go load the real one".
export async function editMain(args, { onListen = null, client } = {}) {
  // /deck/review/incoming's answer, briefly remembered (see the route).
  let incomingCache = null;
  const wantsHelp = args.includes('--help') || args.includes('-h');
  if (wantsHelp && args.includes('--no-trust')) { console.log(READ_ONLY_USAGE); return 0; }
  if (wantsHelp || !args.filter((a) => !a.startsWith('-')).length) {
    console.log(`usage: node cli/edit.mjs <deck.html> [--no-trust] [--port 8788] [--git | --no-git]
                      [--commit-every <seconds>] [--agent <name>] [--commit-messages]
  serves the cwd, live-reloads the deck on change, and accepts edits from the
  player: notes (right-click a slide's background), per-slide layout (L/⇧L),
  element edit mode (E, then right-click an element), undo/redo (Z/⇧Z), agent asks (A)
  a taken --port offers to take over that session (on a TTY) or moves on to
  the next free one
  --no-trust      the same server in no-trust mode: the deck is served from
                   its own directory under a CSP header, the ingredients label
                   runs first, and every edit route refuses
                   (--no-trust --help for that mode's flags)
  --remote         also listen on the LAN for the phone remote (either mode)
  --git            keep the deck in git (creates the repo if needed): a silent
                   snapshot on refs/decklight/wip, and K commits when you say so
  --no-git         never touch git (default outside a repository)
  --commit-every N cadence in seconds, timer mode only                    [300]
  --git-mode M     agent  one commit per agent edit, plus whatever K commits
                   timer  the old five-minute cadence, bookends included
                   off    never commit                                  [agent]
  --agent <name>   preferred AI agent for A (default: first one detected)
  --agent-model <id>  the model that agent runs on, this run only (the remembered one
                   otherwise; set it from A's card). Also DECKLIGHT_AGENT_MODEL
  --agent-ask-model <id>  the model for its quick questions (commit subjects, the
                   commit plan, enhance) when it should differ. DECKLIGHT_AGENT_ASK_MODEL
  the server binds 127.0.0.1 unless --remote asks for the LAN`);
    return;
  }
  const { opt } = argReader(args);

  // DECLARED HERE, not down with the rest of the agent wiring, because
  // `ownCommit` closes over it and editMain CALLS ownCommit synchronously —
  // the opening commit, taken when git has never seen this deck. Left where it
  // reads better, that call ran while this binding was still in its temporal
  // dead zone and `decklight <deck>` died on a ReferenceError before the
  // server ever came up. It needed both halves to show: a deck git does not
  // know, and commit-messages on (only that path reads `agentPref`), which is
  // why adding a SECOND deck to a repo was the way to find it.
  let agentPref = opt('--agent') ?? preferredAgent();
  // `decklight <git url>` cloned this folder: an agent's first run here asks
  // (folderAsk). Declared here for the same reason: ownCommit reads it.
  const cloned = args.includes('--cloned');
  // this run's model (#918): into the env every agent spawn resolves it from
  applyModelFlags(opt);
  const port = parsePort(opt('--port', 8788));
  if (port === null) { console.error(`decklight: ${badPort('--port', opt('--port'))}`); process.exitCode = 1; return; }
  const fail = (msg) => { console.error(`decklight: ${msg}`); process.exitCode = 1; return 1; };

  // What the modules this server is assembled from (cli/edit-cadence.mjs, cli/edit-agents.mjs, cli/edit-banner.mjs, cli/edit-review.mjs, cli/edit-reload.mjs, cli/edit-remote.mjs, cli/edit-catalogs.mjs, cli/edit-bridges.mjs, cli/edit-lock.mjs, cli/edit-recordings.mjs, cli/edit-follow.mjs)
  // reach of it: read when used, so a `let` is always its current value.
  const srv = {
    get actual() { return actual; },
    get actualPort() { return actualPort; },
    get agentAsks() { return agentAsks; },
    get agentBase() { return agentBase; }, set agentBase(v) { agentBase = v; },
    get agentJob() { return agentJob; }, set agentJob(v) { agentJob = v; },
    get writeHeld() { return writeHeld; },
    get writeRecorded() { return writeRecorded; },
    get agentModelRoute() { return agentRunner.agentModelRoute; },
    get agentModelState() { return agentRunner.agentModelState; },
    get agentPref() { return agentPref; }, set agentPref(v) { agentPref = v; },
    get agentPreferRoute() { return agentRunner.agentPreferRoute; },
    get agentRoute() { return agentRunner.agentRoute; },
    get agents() { return agentRunner.agents; },
    get agentStop() { return agentStop; }, set agentStop(v) { agentStop = v; },
    get agentStopRoute() { return agentRunner.agentStopRoute; },
    get agentTrustFolderRoute() { return agentRunner.agentTrustFolderRoute; },
    get agentUnrestrictedRoute() { return agentRunner.agentUnrestrictedRoute; },
    get alsoNow() { return gitCadence.alsoNow; },
    get alsoRels() { return gitCadence.alsoRels; },
    get applyEdit() { return applyEdit; },
    get args() { return args; },
    get ASKS_KEPT() { return ASKS_KEPT; },
    get askSeq() { return askSeq; }, set askSeq(v) { askSeq = v; },
    get attrRel() { return gitCadence.attrRel; },
    get audit() { return audit; },
    get audited() { return audited; },
    get besideDeck() { return besideDeck; },
    get broadcast() { return liveReload.broadcast; },
    get checkFixRoute() { return agentRunner.checkFixRoute; },
    get chrome() { return chrome; },
    get cleanHead() { return cleanHead; },
    get clients() { return liveReload.clients; },
    get cloned() { return cloned; },
    get commitFiles() { return gitCadence.commitFiles; },
    get commitState() { return gitCadence.commitState; },
    get configurableEngines() { return catalogs.configurableEngines; },
    get container() { return container; },
    get deck() { return liveReload.deck; },
    get deckPath() { return deckPath; },
    get deckRel() { return deckRel; },
    get deckUrl() { return deckUrl; },
    get deleteVoiceRoute() { return recordings.deleteVoiceRoute; },
    get describer() { return gitCadence.describer; },
    get designSystemMigrateRoute() { return agentRunner.designSystemMigrateRoute; },
    get doPull() { return phoneAndUpstream.doPull; },
    get editorFile() { return liveReload.editorFile; },
    get editorVersion() { return liveReload.editorVersion; },
    get enhanceRoute() { return agentRunner.enhanceRoute; },
    get enhancing() { return enhancing; }, set enhancing(v) { enhancing = v; },
    get exportJob() { return exportJob; },
    get fixReview() { return fixReview; },
    get folderAsk() { return agentRunner.folderAsk; },
    get followOutside() { return followOutside; },
    get followSlides() { return followSlides; },
    get gitCommitting() { return gitCommitting; },
    get gitMode() { return gitCadence.gitMode; },
    get gitOn() { return gitCadence.gitOn; },
    get gitQueue() { return gitQueue; },
    get history() { return history; },
    get holding() { return liveReload.holding; }, set holding(v) { liveReload.holding = v; },
    get host() { return host; },
    get incomingCache() { return incomingCache; }, set incomingCache(v) { incomingCache = v; },
    get intervalMs() { return phoneAndUpstream.intervalMs; },
    get knownDeck() { return knownDeck; }, set knownDeck(v) { knownDeck = v; },
    get lastReported() { return phoneAndUpstream.lastReported; }, set lastReported(v) { phoneAndUpstream.lastReported = v; },
    get lastReview() { return lastReview; }, set lastReview(v) { lastReview = v; },
    get lastWrite() { return lastWrite; }, set lastWrite(v) { lastWrite = v; },
    get lipsyncProxy() { return bridges.lipsyncProxy; },
    get lipsyncRoute() { return recordings.lipsyncRoute; },
    get locked() { return lockAndUndo.locked; },
    get lockRoute() { return lockAndUndo.lockRoute; },
    get measureDirty() { return gitCadence.measureDirty; },
    get measuredRemote() { return gitCadence.measuredRemote; },
    get nagDismissed() { return gitCadence.nagDismissed; }, set nagDismissed(v) { gitCadence.nagDismissed = v; },
    get noGit() { return gitCadence.noGit; },
    get noteWrite() { return noteWrite; },
    get noTrust() { return noTrust; },
    get onListen() { return onListen; },
    get opt() { return opt; },
    get ownCommit() { return gitCadence.ownCommit; },
    get pendingAttr() { return gitCadence.pendingAttr; }, set pendingAttr(v) { gitCadence.pendingAttr = v; },
    get printLabel() { return phoneAndUpstream.printLabel; },
    get pullArmed() { return phoneAndUpstream.pullArmed; },
    get pullOffer() { return phoneAndUpstream.pullOffer; },
    get quietWrite() { return liveReload.quietWrite; }, set quietWrite(v) { liveReload.quietWrite = v; },
    get readDeck() { return readDeck; },
    get realignRoute() { return recordings.realignRoute; },
    get recordRoute() { return recordings.recordRoute; },
    get refreshDirty() { return gitCadence.refreshDirty; },
    get refreshUpstream() { return phoneAndUpstream.refreshUpstream; },
    get relay() { return phoneAndUpstream.relay; },
    get resetEpisode() { return gitCadence.resetEpisode; },
    get review() { return reviewOwner.review; },
    get reviewAtRoute() { return reviewOwner.reviewAtRoute; },
    get reviewFindingsRoute() { return agentRunner.reviewFindingsRoute; },
    get reviewIncomingRoute() { return reviewOwner.reviewIncomingRoute; },
    get reviewing() { return reviewing; }, set reviewing(v) { reviewing = v; },
    get reviewRoute() { return agentRunner.reviewRoute; },
    get rewriteRoute() { return agentRunner.rewriteRoute; },
    get root() { return root; },
    get rootArg() { return rootArg; },
    get routes() { return routes; },
    get runAgent() { return agentRunner.runAgent; },
    get runCommit() { return runCommit; },
    get server() { return server; },
    get session() { return session; },
    get shutdownRoute() { return lockAndUndo.shutdownRoute; },
    get signature() { return signature; },
    get snapshotFiles() { return snapshotFiles; },
    get stopping() { return gitCadence.stopping; },
    get stopServer() { return gitCadence.stopServer; },
    get subjectsOff() { return gitCadence.subjectsOff; },
    get suppressed() { return phoneAndUpstream.suppressed; },
    get token() { return token; },
    get trackDir() { return recordings.trackDir; },
    get tracksRoute() { return recordings.tracksRoute; },
    get ttsProxy() { return bridges.ttsProxy; },
    get undoRedoRoute() { return lockAndUndo.undoRedoRoute; },
    get upstream() { return phoneAndUpstream.upstream; },
    get upstreamStatus() { return phoneAndUpstream.upstreamStatus; },
    get wantMessages() { return gitCadence.wantMessages; },
    get wizardConfigureRoute() { return catalogs.wizardConfigureRoute; },
    get wizardForgetRoute() { return catalogs.wizardForgetRoute; },
    get wizardSchemaRoute() { return catalogs.wizardSchemaRoute; },
    get writeDeck() { return writeDeck; },
  };

  // ── the mode (PRESENTING) ─────────────────────────────────────────────────
  // One server, two modes. Write mode is the default: the deck is served from
  // disk, live-reloaded, and every /deck/edit/* route writes it. Read-only
  // mode (`--no-trust`, and always for a .decklight container) serves the
  // bytes the ingredients label described, under the CSP, with the
  // presenter's chrome layered on, and refuses every route that writes —
  // /deck/edit/*, the bridges, the review owner's half — by name. The mode is
  // the run's: decided here, from the flag, and never from the page — a page
  // that could grant itself write access would make the flag worth nothing
  // for the deck it exists for, the one you did not write.
  const deckArg = firstPositional(args, VALUE_FLAGS);
  const deckPath = resolve(process.cwd(), deckArg);
  if (!existsSync(deckPath)) return fail(`deck not found: ${deckPath}`);
  // A .decklight is the same deck with its signature and manifest stapled on
  // (DECK_FILE), unwrapped here and treated exactly like the HTML it wraps —
  // same audit, same CSP, same strict rule. Nothing is written to unwrap it:
  // the payload is a slice of the bytes already read. It never leaves
  // no-trust mode: there is no file to edit in place.
  let container = null;
  if (isContainer(deckPath)) {
    try { container = readContainer(deckPath); } catch (e) { return fail(e.message); }
  }
  const noTrust = args.includes('--no-trust') || !!container;

  // --remote widens the LISTENER and nothing else (NO_TRUST#REMOTE), in either
  // mode: off this machine only /deck/remote/* answers, with the per-run
  // token, and the deck itself and every file beside it stay unreachable from
  // the LAN whether or not the flag is passed. allowRemote is the classifier.
  const remote = args.includes('--remote') || opt('--host') !== undefined;
  const host = remote ? opt('--host', '0.0.0.0') : '127.0.0.1';
  const token = remote ? randomBytes(16).toString('base64url') : null;
  // The session (session.mjs, SPEC PRESENTING_EDITING): minted per run,
  // written into the deck page as it is served and never into the file, and
  // asked for on every route. It is not the phone's token: that one is typed
  // into a URL and scanned off a screen, and opens the clicker and nothing else.
  // Under `decklight <deck>` it is the run's, handed to the bridges too
  // (SPEC PRESENTING_VOICE); run on its own, this server mints it.
  const session = takeSession();

  // The served root. In write mode it is the cwd, as it always was: a source
  // deck reaches up for its runtime (`demo/talk.html` loading
  // `../dist/decklight.js`) and the author chose where to stand. In no-trust
  // mode it is the deck's OWN directory, never the cwd: everything under the
  // root is fetchable by the deck's own script same-origin, and with
  // `connect-src https:` open, fetchable means exfiltratable — a root
  // inherited from wherever the command happened to run (a project checkout,
  // $HOME via file association) would hand a hostile deck whatever lived
  // there. `--root` widens it, by a flag you typed and printed at startup.
  const rootArg = opt('--root');
  const root = noTrust
    ? (rootArg ? resolve(process.cwd(), rootArg) : dirname(deckPath))
    : process.cwd();
  if (!deckPath.startsWith(root + sep)) {
    return fail(noTrust ? 'deck must live under --root' : 'deck must live under the current directory');
  }
  const deckUrl = '/' + deckPath.slice(root.length + 1).split(sep).join('/');
  const deckRel = deckUrl.slice(1);

  // ── the no-trust mode's ingredients (PRESENTING) ─────────────────────────
  // The audit runs because it is the way in: a standalone `verify` is a step
  // people skip, so folding it into the command you already use means it runs
  // every time, at no extra effort. It reads the bytes, names what will
  // execute, and decides strict — the startup block, reusable, because a
  // pull (NO_TRUST#UPSTREAM) re-runs it: never new bytes under an old verdict.
  const readAndAudit = () => {
    const bytes = container ? readContainer(deckPath).payload : readFileSync(deckPath);
    // a linked decklight.js is read the way this server would serve it (on disk first)
    const rep = auditDeck(bytes.toString('utf8'), { deckPath: container ? null : deckPath });
    return {
      payload: bytes,
      report: rep,
      strict: args.includes('--strict') || rep.counts.unaccounted > 0 || rep.counts.handlers > 0,
    };
  };
  // The signature, if the deck came with one (INTEGRITY#SIGNING). Costs nothing
  // when there is no sidecar — the common case returns without touching the
  // network — and the audit runs either way, because the two answer different
  // questions: a signature says WHO vouched for these bytes, the label says
  // what the bytes will do. A signed deck can still run something nobody
  // should, and the label is what would name it. Verified once, at startup:
  // it is a sidecar for the file as published, and a deck that changed since
  // has already invalidated whatever the old one attested.
  const verifySignature = async () => {
    if (!container) return verifyFile(deckPath, { client });
    let sig = container.signature
      ? await verifyBytes(container.payload, container.signature, { client })
      : { state: TAMPERED, reason: 'the container carries no signature' };
    // The manifest is the container's own label. When it does not describe
    // the deck it is stapled to, something rewrote one half — the same
    // conclusion as a signature that does not verify, so the same state.
    if (!container.digestOk && sig.state === VERIFIED) {
      sig = { state: TAMPERED, reason: 'the manifest digest does not match the payload' };
    }
    return sig;
  };
  // MUTABLE: a pull may replace all of it. The bytes, the label and `strict`
  // move together or not at all. Empty in write mode, which never reads it.
  let audited = null;
  let signature = { state: UNSIGNED };
  /** Enter (or re-enter) no-trust mode: read, audit, decide strict. Says whether the deck itself changed. */
  const audit = () => {
    const before = audited?.payload ?? null;
    const next = readAndAudit();
    const unverified = signature.state !== UNSIGNED && !isVerified(signature);
    // STRICT RATCHETS within a session: a pull may turn it on and can never
    // turn it off. A deck that could clear its own strict flag by pulling
    // could disarm the one mitigation no-trust mode applies unasked.
    audited = { ...next, strict: next.strict || unverified || (audited?.strict ?? false) };
    return before === null || !next.payload.equals(before);
  };
  if (noTrust) {
    signature = await verifySignature();
    audit();
  }

  // `--audit` prints the ingredients label and exits; `--check` still answers,
  // unadvertised, from before `check` came to mean the deck lint alone
  if (args.includes('--audit') || args.includes('--check')) {
    // No server. The label, the manifest, the signature — and an exit code CI
    // can gate on: non-zero means "this deck executes something I could not
    // account for", or "it carries a signature I could not stand behind" —
    // not "this deck is malicious", which is a call no exit code should make.
    // `unchecked` counts: a gate that passes when it could not evaluate the
    // claim is not a gate.
    if (!noTrust) { signature = await verifySignature(); audit(); }
    for (const line of formatLabel(audited.report, { indent: '' })) console.log(line);
    if (container) console.log(formatManifest(container.manifest, { indent: '' }));
    if (signature.state !== UNSIGNED) console.log(formatSignature(signature, { indent: '' }));
    return audited.report.counts.unaccounted || audited.report.counts.handlers
      || (signature.state !== UNSIGNED && !isVerified(signature)) ? 1 : 0;
  }

  // The presenter's own chrome (NO_TRUST#PLUGINS) — a timer, a teleprompter,
  // a confidence monitor. It is loaded from ~/.decklight/plugins/, which is
  // the presenter's library and not the deck's: the installer is the
  // risk-bearer and nothing here travels. Loaded after `auditDeck` has read
  // the bytes, so a plugin is never counted as an unaccounted script block in
  // the label (the label describes the file; a plugin is not in the file),
  // and injected after `stripUnaccounted`, so strict never strips the chrome
  // as if the deck had smuggled it in. BOTH modes: it used to be no-trust
  // only, so presenting your own deck with your own timer meant opening it
  // without trust (ROADMAP section 5). The chrome is the presenter's, and a
  // presenter is often the author. `--no-plugins` turns it off in either.
  const chrome = args.includes('--no-plugins') ? { plugins: [], refused: [] } : loadLibrary();
  // Consulted per request rather than decided once: after a pull `strict`
  // may have ratcheted on, and the bytes served have to follow the verdict
  // printed for them.
  // `file` is the page's own path, so a decklight.js it links is read where it would be served from
  const strip = (text, file = deckPath) => (audited?.strict ? stripUnaccounted(text, { deckPath: container && file === deckPath ? null : file }).html : text);
  // Only the deck gets chrome. Every OTHER html file under the root still
  // gets the strict rewrite — strict that stopped at one file would be walked
  // around by a second page under the same root, and the deck can reach one
  // (the theme picker, the slide finder and the speaker view all boot
  // documents into same-origin iframes). Those same iframes are why the
  // chrome is deck-only: presenter chrome belongs to the document the
  // presenter is looking at, and the shim removes itself if framed anyway.
  const rewrite = (text, file) => {
    const out = strip(text, file);
    return file === deckPath ? withSessionMeta(injectChrome(out, chrome.plugins), session) : out;
  };
  // The deck served from memory below goes through the same seam a file
  // does: a deck that is only data (#520) gets the runtime referenced on its
  // way out, and the audit above described the bytes WITHOUT it — which is
  // the point. `staticFiles` does this for every other page itself.
  const serveAudited = (text) => linkReferences(linkRuntime(rewrite(text, deckPath)), { dir: dirname(deckPath), deck: basename(deckPath) });
  // The deck itself, in no-trust mode, is served from MEMORY — container and
  // plain HTML alike — from the bytes the audit read and the signature
  // covered. The label, the signature verdict and `strict` were all decided
  // against those bytes and printed as a verdict; re-reading the file per
  // request would let a deck edited on disk AFTER that moment ride out under
  // it (#235). For a container this also avoids the one write this mode does
  // not make — unpacking to a temp file that would sit somewhere after the
  // talk. A pull re-audits and re-prints.
  const servePayload = (req, res) => {
    if (req.method !== 'GET') return false;
    const body = Buffer.from(serveAudited(audited.payload.toString('utf8')), 'utf8');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
    res.end(body);
    return true;
  };
  // Is this URL the deck? Matched on the RESOLVED path, exactly as staticFiles
  // would resolve it, so a percent-encoded spelling of the same file cannot
  // slip past this route into the per-request disk read below it.
  const isDeck = (url) => {
    if (url.pathname === '/') return true;
    let rel;
    try { rel = decodeURIComponent(url.pathname); } catch { return false; }
    return resolve(root, '.' + rel) === deckPath;
  };

  // every entry says what wrote it: the route in flight (`writing`, below)
  const history = createHistory(200, {
    describe: () => { const ctx = writing.getStore(); return ctx?.route ? undoMeta(ctx.route, ctx.body) : null; },
  });
  const readDeck = () => readFileSync(deckPath, 'utf8');
  /** Files beside the deck as they are now, `{ path: text }` — for an undo entry that covers them. */
  const snapshotFiles = (paths) => Object.fromEntries(paths.flatMap((p) => { try { return [[p, readFileSync(p, 'utf8')]]; } catch { return []; } }));
  /**
   * What is beside the deck that no commit holds, relative to its folder: the
   * untracked files git does not ignore, or with no git the folder's entries.
   * Read before and after an agent run, so what the run left can be named.
   */
  const gitQueue = createGitQueue();
  let gitEventsReady = false;
  let gitCommitting = false;
  const runCommit = (task) => gitQueue.run(async () => {
    gitCommitting = true;
    if (gitEventsReady) srv.broadcast('commit', srv.commitState());
    try { return await task(); }
    finally {
      gitCommitting = false;
      if (gitEventsReady) srv.broadcast('commit', srv.commitState());
    }
  });
  const besideDeck = async () => {
    const dir = dirname(deckPath);
    if (srv.gitOn) return gitQueue.job('files', dir);
    try { return readdirSync(dir, { withFileTypes: true }).map((e) => e.name + (e.isDirectory() ? '/' : '')).sort(); } catch { return null; }
  };
  /** HEAD's short sha when it holds `paths` exactly as they are on disk, else null. */
  const cleanHead = (paths) => gitQueue.run(async () => {
    try {
      if (await gitAsync(['status', '--porcelain', '--', ...paths], root)) return null;
      return await gitAsync(['rev-parse', '--short', 'HEAD'], root) || null;
    } catch { return null; }
  });
  /**
   * The one door every mutation goes through: snapshot, then write — so Z
   * always works. Answers whether anything actually changed.
   *
   * Takes a TRANSFORM, `applyEdit((html) => setSlideNotes(html, …))`, so the
   * deck is read exactly ONCE. It used to take the finished html with the
   * current file as a default argument, which meant every call site spelled
   * `applyEdit(setX(readDeck(), …))` — one read to transform, a second for the
   * snapshot. Two reads is not just wasted work: they are two different reads,
   * and an edit landing between them wrote the second one's bytes back over
   * the first one's, with the undo entry recording a file that never existed.
   *
   * A route that has ALREADY read the deck — the template ones need it for
   * their own answer — passes the finished html and that same read as
   * `before`, which is the same single read spelled the other way round.
   */
  // Which route is writing, for the reload's reason: set around every
  // handler (below), read by `writeDeck` — async-safe, so two requests in
  // flight each name their own.
  const writing = new AsyncLocalStorage();
  let lastWrite = null;   // { at, what, from } — the server's latest write of the deck, for the watcher
  const noteWrite = (what, from = null) => { lastWrite = { at: Date.now(), what, from }; };
  // The deck as this server last read or wrote it: what an edit from outside
  // the server is measured against when the voice folders follow it (#954).
  // Not git HEAD — an outside edit can land between two commits, or two of
  // them between two reloads.
  let knownDeck = null;
  try { knownDeck = readDeck(); } catch { /* not there yet: the first edit is not a move */ }
  /**
   * The deck file swapped for a held run and put back after it (cli/edit-agents.mjs):
   * not an edit — no undo entry, no reason, no reload — so not `writeDeck`, but
   * here beside it, so every write of the deck file is in this file.
   */
  const writeHeld = (text) => writeFileAtomic(deckPath, text);
  /** The one write of the deck file: atomic, and remembered for the reload it causes. */
  const writeDeck = (next) => {
    writeFileAtomic(deckPath, next);
    knownDeck = next;
    // an agent running: this server's own write is the author's, and the
    // agent's undo point moves past it (see `agentBase`)
    if (agentBase) agentBase.deck = next;
    const ctx = writing.getStore();
    let from = null;
    if (ctx?.body) { try { const f = JSON.parse(ctx.body).from; if (typeof f === 'string') from = f.slice(0, 64); } catch { /* not json, or no page named */ } }
    noteWrite(whatWrote(ctx?.route), from);
  };
  /**
   * A whole deck landed with its undo entry, for a section that already holds
   * both (cli/edit-agents.mjs: an agent's edit the review could not hold, a
   * design-system migration; cli/edit-look.mjs: a mark): the entry first,
   * then `beside` — the files written beside the deck in the same step —
   * then the one write. A section is handed this, never `writeDeck`, so it
   * cannot write the deck and leave Z with nothing to take back.
   */
  const writeRecorded = (entry, said, after, beside = null) => {
    history.record(entry, said, after);
    if (beside) beside();
    writeDeck(after);
  };
  // `also` rides into the undo entry beside the deck: `{ voices }`, the voice
  // folders a slide op renumbered (#916), which Z moves back with it
  const applyEdit = (change, before = readDeck(), also = null) => {
    if (knownDeck !== before) followOutside(before);
    const next = typeof change === 'function' ? change(before) : change;
    if (next === before) return false;
    writeDeck(next);
    history.record(also ? { deck: before, ...also } : before, undefined, next);
    // a save to a source that puts a language behind says so, once per
    // language until it is caught up (TRANSLATE_PANEL); nothing is translated
    if (/"languages"\s*:/.test(next)) {
      setImmediate(() => {
        try {
          const langs = newlyBehind(deckPath, before, next);
          if (langs.length) srv.broadcast('translate', { state: 'behind', langs });
        } catch { /* a record that cannot be read is check's to say */ }
      });
    }
    return true;
  };

  // The voice folders follow the slides, after this server's edits and
  // outside ones (cli/edit-follow.mjs).
  const { followSlides, followOutside } = createVoiceFollow(srv);

  // Declared before the git block below, which reads it to hold the cadence
  // back while a job is in flight.
  let agentJob = null; // { name, prompt, startedAt } — strictly one at a time
  // The deck an agent's edit is undone back to. It starts as the deck when
  // the run began, and every write THIS server makes meanwhile (the author
  // typing notes, fixing a word) moves it on: the agent writes the file
  // itself, so the last write that was not the agent's is the nearest thing
  // to "just before the agent wrote". Undoing the agent used to put the deck
  // back to the start of the run, and the author's own edits went with it.
  let agentBase = null;
  let agentStop = null; // stops it (POST /deck/edit/agent/stop) — set while it runs
  // The asks of this session, oldest first, with what came of each — what the
  // docked agent panel shows. An agent's edit reloads every browser, so the
  // log lives HERE, not in the page, and rides /deck/ping across the reload.
  const agentAsks = [];
  const ASKS_KEPT = 20;
  let askSeq = 0;
  let enhancing = null;  // a script enhancement in flight: { of, done, stop } — one at a time
  let reviewing = null;  // an agent review in flight: { of, done, stop } — one at a time
  let exportJob = null;  // an export in flight, { kind, what }: cli/edit-handover.mjs says when
  let lastReview = null;
  const gitCadence = await createGitCadence(srv);
  const agentRunner = createAgentRunner(srv);
  sayStartupChecks(srv);
  const reviewOwner = createReviewOwner(srv);
  // The deck's channel (deck-routes.mjs): the probe and the stream, in both
  // modes. What the probe carries beyond the mode is `extras`, computed on
  // every ping like everything else on it: the toast is threshold-driven,
  // not live.
  // The quick fix held for review (#907, cli/fix-review.mjs): set with the route table below.
  let fixReview = null;
  const liveReload = createLiveReload(srv);

  // ── the phone remote (NO_TRUST#REMOTE) ───────────────────────────────────
  // The relay: controller page, QR, readout channel, the phone's taps onto the
  // deck's stream. These are the only paths the gate lets through from off
  // this machine, and not one of them writes anything — the phone asks the
  // deck to move, it never edits. The controller page is served by this
  // server at the address the phone dialled, so its calls are same-origin and
  // nothing here grants CORS: a tab on this machine that is not the deck's
  // cannot click the deck forward, nor read the QR that carries the token.
  let actualPort = null;
  let lanHosts = [];
  const phoneAndUpstream = await createPhoneAndUpstream(srv);
  const catalogs = createCatalogs(srv);
  const bridges = createBridges(srv);
  const lockAndUndo = createLockAndUndo(srv);
  const recordings = createRecordings(srv);
  const iphoneRecorder = process.platform === 'darwin' && !noTrust
    ? createIPhoneRecorder({ deck: basename(deckPath, '.html') }) : null;

  // ── the route table ──────────────────────────────────────────────────────
  // Every `/deck/edit/*` surface, keyed `METHOD /path`. This was forty-four
  // `if (req.method === … && url.pathname === …)` arms in one eleven-hundred
  // line function: adding a route meant finding a place in the chain, reading
  // a route meant scrolling to it, and the ORDER of two unrelated routes was
  // load-bearing by accident rather than by decision. A table has no order to
  // get wrong — adding a surface is adding a line — and the two places where
  // sequence DOES still matter say so out loud rather than by position
  // (`BEFORE_BODY`, and the prefix list below).
  const routes = new Map();
  registerLockRoutes(routes, lockAndUndo);
  registerBridgeRoutes(routes, bridges);
  registerReviewOwnerRoutes(routes, reviewOwner);
  registerWizardRoutes(routes, catalogs);
  registerRecordingRoutes(routes, recordings);
  routes.set(routeKey(EDIT_ROUTES.getNarrationIPhone), ({ json }) => json(200, { ok: true, available: !!iphoneRecorder }));
  routes.set(routeKey(EDIT_ROUTES.postNarrationIPhone), (ctx) => {
    if (!iphoneRecorder || !isOwnOrigin(ctx.req, actualPort)) {
      return ctx.json(403, { ok: false, error: 'Open the recording screen on the Mac running Decklight.' });
    }
    return iphoneRecorder.route(ctx);
  });
  routes.set(routeKey(EDIT_ROUTES.postNarrationReplay), (ctx) => {
    if (!isOwnOrigin(ctx.req, actualPort)) return ctx.json(403, { ok: false, error: 'Open the recording card to review this take.' });
    return recordingPreview(ctx, deckPath);
  });
  registerAgentRoutes(routes, agentRunner);

  // The slide mutations are a file of their own (cli/edit-slides.mjs): thirteen
  // routes of one shape — read the deck, run a pure transform over it, put the
  // result through applyEdit — that between them want four of editMain's
  // bindings and none of the rest. Handed those four explicitly, they can be
  // called from a test with a temp deck and no socket at all. `deckPath` is the
  // odd one: /deck/edit/asset saves a dropped image beside the deck, so it needs to
  // know where the deck is and not only what it says.
  registerSlideRoutes(routes, {
    readDeck, applyEdit, history, deckPath,
    // a notes save updates every page in place: no reload for that write
    quiet: (html) => { srv.quietWrite = html; },
    broadcast: (event, data) => srv.clients.broadcast(event, data),
  });

  // A quick fix reviewed before it lands (#907, cli/fix-review.mjs): the
  // candidate, its two sides as pages, and the apply that writes the slides
  // the author approved as one undo entry. An adjustment is the agent again,
  // held, working on the candidate rather than on the deck.
  fixReview = registerFixReviewRoutes(routes, {
    readDeck, applyEdit, broadcast: srv.broadcast,
    saveBefore: async (what) => {
      if (srv.gitOn && shouldCommit(srv.gitMode, { kind: 'bookend' }) && await srv.ownCommit(`decklight: save before applying the reviewed ${what}`)) {
        console.log('  git: committed your outstanding changes first');
      }
    },
    adjust: agentRunner.adjustHeld,
  });

  // The deck's look is a file of its own too (cli/edit-look.mjs): the theme
  // pick and the brand-themes switch, and browsing and marking what the
  // marketplaces offer a deck to wear — themes, design systems, fonts. They
  // want the deck's text and the two ways of writing it, the undo stack, the
  // event channel, and the quiet-write latch, and nothing else of editMain's.
  registerLookRoutes(routes, {
    readDeck, applyEdit, writeRecorded, history, broadcast: srv.broadcast, deckPath,
    // a quiet pick or mark updates the page that asked: no reload for it
    quiet: (html) => { srv.quietWrite = html; },
  });

  // Handing the deck over is a third (cli/edit-handover.mjs): export, the
  // bundle estimate, the inspector's read, and publish. None of them edits
  // the deck; they read it, write files beside it or push it, and own their
  // own in-flight flags.
  registerHandoverRoutes(routes, {
    readDeck, deckPath, root, broadcast: srv.broadcast, gitQueue,
    gitOn: () => srv.gitOn,
    onExport: (job) => { exportJob = job; },
  });

  // And git (cli/edit-git.mjs): the commit window and the deck's history. The
  // commit bookkeeping stays here, because the timer, the agent's commits and
  // the exit commit share it; the routes reach it through what is handed in,
  // and the `let`s among it only through getters and setters.
  registerGitRoutes(routes, {
    readDeck, history, broadcast: srv.broadcast, deckPath, deckRel, root,
    gitOn: () => srv.gitOn,
    agentPref: () => agentPref,
    folderAsk: srv.folderAsk,
    subjectsOff: srv.subjectsOff, describer: srv.describer,
    commitState: srv.commitState, measureDirty: srv.measureDirty, resetEpisode: srv.resetEpisode, alsoNow: srv.alsoNow, alsoRels: srv.alsoRels, attrRel: srv.attrRel,
    pendingAttr: () => srv.pendingAttr,
    clearPendingAttr: () => { srv.pendingAttr = null; },
    dismissNag: () => { srv.nagDismissed = true; },
    followOutside, gitQueue, runCommit,
    writeRestored: (before, after) => applyEdit(after, before),
  });

  // And the way out to the author's own editor (cli/edit-open.mjs): a slide
  // or an element opened in it at its line. The command is the author's saved
  // choice, never the request's, and only this server's own page may ask.
  registerOpenRoutes(routes, {
    readDeck, deckPath,
    ownOrigin: (req) => isOwnOrigin(req, actualPort),
  });

  // And its languages (cli/edit-translate.mjs, TRANSLATE_PANEL): what is
  // behind, and a run of decklight translate, as a child process
  registerTranslateRoutes(routes, { deckPath, broadcast: srv.broadcast });

  // The routes that run BEFORE the shared body read, and the only reason the
  // dispatcher below has a sequence at all. `/deck/edit/narration/record`'s body is BINARY and
  // megabytes of it — a slide of speech is ~48 kB a second — so the string
  // concat and its 1 MB ceiling would both be wrong, and it reads the stream
  // itself under its own 64 MB limit. `/deck/edit/asset` is the same case with a
  // different payload — an image dropped on the stage, read under its own
  // 25 MB limit, or a video put on a slide, streamed to disk under 200 MB. The other three carry no body, and never had one read for them.
  const BEFORE_BODY = new Set([
    routeKey(EDIT_ROUTES.postTts),
    routeKey(EDIT_ROUTES.postNarrationRecord), routeKey(EDIT_ROUTES.postAsset),
    routeKey(EDIT_ROUTES.postShutdown), routeKey(EDIT_ROUTES.postUndo), routeKey(EDIT_ROUTES.postRedo),
  ]);

  // Prefix routes, tried IN ORDER once the exact table has missed and before
  // the static fallback — the one dispatch rule a Map cannot express. Every
  // `/deck/edit/*` path is exact today, so the list is empty; it is declared so the
  // first route that needs a prefix has somewhere to go other than the bottom
  // of the dispatcher, where the chain used to grow.
  const PREFIX_ROUTES = [   // [route, handler]
    // the voice bridge's own routes, on this origin: /tts/ping, /tts/engines,
    // /tts/voices… — forwarded as they are, since the bridge serves the same
    // paths itself. Nothing of the bridge's sits at the root, where it would
    // shadow a file beside the deck (`voices/` is the narration's folder).
    [EDIT_ROUTES.getTtsProxy, srv.ttsProxy],
    [EDIT_ROUTES.postTtsProxy, srv.ttsProxy],
    // the lip-sync bridge, on this origin (#520): `/deck/lipsync/ping`, `/viseme`, `/video`
    // the audio a POST carries is binary and can pass the body cap, so it
    // streams through unread, like /deck/edit/narration/record's
    [EDIT_ROUTES.getLipSyncProxy, srv.lipsyncProxy],
    [EDIT_ROUTES.postLipSyncProxy, srv.lipsyncProxy],
  ].map(([route, handler]) => ({ route, method: route.method, prefix: route.path, handler, beforeBody: true }));

  // the deck's channel and the shared review routes, beside this server's own
  for (const [key, handler] of srv.deck.routes) routes.set(key, handler);
  for (const key of [routeKey(EDIT_ROUTES.getReviewComments), routeKey(EDIT_ROUTES.postReviewComments), routeKey(EDIT_ROUTES.postReviewSubmit)]) {
    routes.set(key, ({ req, res, url, body }) => srv.review.handle(req, res, url, body ?? ''));
  }
  registerUpstreamRoutes(srv);

  const allHandlers = new Map([...routes, ...PREFIX_ROUTES.map(({ route, handler }) => [routeKey(route), handler])]);
  const routeDefinitions = checkEditRouteHandlers(allHandlers, { upstream: !!srv.upstream, pullArmed: srv.pullArmed });

  // What no-trust mode refuses, by name: everything that writes the deck or
  // reaches a bridge, and the review owner's half. A deck opened without trust used to be
  // served by a process in which none of this was registered; now it is one
  // server, and the refusal is the mode's — a 403 that says which mode would
  // answer, rather than a 405 that pretends the route is unknown.
  const WRITE_FAMILY = (pathname) => pathname.startsWith('/deck/edit/')
    || pathname === '/deck/tts' || pathname.startsWith('/deck/tts/') || pathname.startsWith('/deck/lipsync/')
    || pathname === '/deck/review/incoming' || pathname === '/deck/review/at';

  // What a locked deck still answers: the lock, the stops, and opening the
  // deck in your editor, which writes nothing (cli/edit-open.mjs).
  const UNLOCKED_POSTS = new Set(['/deck/edit/lock', '/deck/edit/export/stop', '/deck/edit/agent/stop', '/deck/edit/open', '/deck/edit/editor']);

  // Two static servers for one root, chosen per request by the mode. Write
  // mode serves the cwd with the deck at "/" and an author's exotic asset as
  // octet-stream. No-trust mode refuses every extension the MIME table does
  // not name (a file beside a travelled deck that is none of them — `id_rsa`,
  // a `.pem`, a database — is only ever fetched to be exfiltrated), rewrites
  // every html page on its way out (strict, then the chrome), and has no
  // index: "/" is the deck, answered from memory before this is consulted.
  // write mode: the deck gets the presenter's chrome too, every other page none
  const files = staticFiles(root, { index: deckUrl, html: (text, file) => (file === deckPath ? withSessionMeta(injectChrome(text, chrome.plugins), session) : text) });
  const auditedFiles = staticFiles(root, { html: rewrite, knownTypesOnly: true });
  const server = createServer(async (req, res) => {
    // No-trust mode: the policy on EVERY response this server writes — the
    // deck and its assets, but also the 403/404/405 pages, the control-
    // channel JSON and SSE, and the remote controller. Set before anything
    // runs, and writeHead merges it under whatever a route names itself, so
    // "every response carries the header" holds by construction.
    if (noTrust) res.setHeader('content-security-policy', CSP);
    // The gate (serve.mjs `gateRequest`), before anything runs: before the
    // body is read, before any file is written, before an agent is spawned.
    // Off this machine only /deck/remote/* answers, with the phone's token.
    // On it, the request must name this server in `Host`, come from this
    // server's own page or from no page at all, and, for every route, carry
    // the session token. A refusal grants no CORS, so the page that was
    // refused cannot read why.
    const gate = gateRequest(req, {
      port: actualPort, session, remote: token, lanHosts,
      routed: (method, pathname) => routes.has(`${method} ${pathname}`)
        || pathname === '/deck/remote' || pathname.startsWith('/deck/remote/')
        || PREFIX_ROUTES.some((r) => r.method === method && pathname.startsWith(r.prefix)),
    });
    if (!gate.ok) {
      res.writeHead(gate.status, { 'content-type': 'text/plain' });
      res.end(gate.message);
      return;
    }
    const { url } = gate;
    const CORS = gate.cors;
    if (req.method === 'GET' && ['/decklight-edit.js', '/decklight-edit.js.map'].includes(url.pathname)) {
      if (noTrust || !srv.editorVersion || (url.searchParams.has('v') && url.searchParams.get('v') !== srv.editorVersion)) {
        res.writeHead(404); res.end('not found'); return;
      }
      const map = url.pathname.endsWith(".map");
      let bytes;
      try { bytes = readFileSync(srv.editorFile + (map ? '.map' : '')); }
      catch { res.writeHead(404); res.end('not found'); return; }
      res.writeHead(200, { 'content-type': map ? 'application/json' : 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' });
      res.end(bytes); return;
    }
    // The phone remote: a body past 4 KB is a probe, not a request — the
    // socket is destroyed and the E2BIG never becomes a response.
    if (url.pathname === '/deck/remote' || url.pathname.startsWith('/deck/remote/')) {
      let body = '';
      if (req.method === 'POST') {
        try { body = (await readBody(req, { max: 4096 })).toString(); } catch { return; }
      }
      try {
        if (srv.relay.handle(req, res, url, body)) return;
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'bad payload' }));
        return;
      }
      res.writeHead(405); res.end('method not allowed');
      return;
    }
    const json = (code, obj, headers = {}) => {
      res.writeHead(code, { ...CORS, ...headers, 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    try {
      if (srv.stopping) return json(503, { ok: false, error: 'the edit server is shutting down' });
      // no-trust mode: nothing that writes answers, whatever it was aimed at
      if (noTrust && WRITE_FAMILY(url.pathname)) {
        return json(403, { ok: false, noTrust: true, error: 'this deck is open without trust — nothing here changes it' });
      }
      // locked: no edit route writes, whatever it was aimed at — the POSTs
      // that still answer are the lock itself, so it can be lifted, and the
      // stops, which write nothing and end a job started before the lock
      if (srv.locked && req.method === 'POST' && url.pathname.startsWith('/deck/edit/') && !UNLOCKED_POSTS.has(url.pathname)) {
        return json(423, { ok: false, locked: true, error: 'the deck is locked — unlock it from the palette or the lock chip' });
      }
      // an agent is working on a fix held for review: the file is its until it
      // is put back, and a write made now would be undone by that (#907)
      if (srv.holding && req.method === 'POST' && url.pathname.startsWith('/deck/edit/') && !UNLOCKED_POSTS.has(url.pathname)
          && url.pathname !== '/deck/edit/candidate/discard') {
        return json(409, { ok: false, error: 'a fix is being prepared for review — wait for it, or stop the agent' });
      }
      // a translation takes its structure from its source (TRANSLATIONS):
      // the routes that change it are refused here, naming the file to use
      if (req.method === 'POST') {
        const refused = structureRefusal(deckPath, url.pathname);
        if (refused) {
          // said on the page however the write was sent: its one button opens the source
          srv.broadcast('translate', { state: 'refused', ...refused });
          return json(409, { ok: false, translation: true, ...refused });
        }
      }
      const key = `${req.method} ${url.pathname}`;
      const prefixed = routes.has(key) ? null
        : PREFIX_ROUTES.find((r) => r.method === req.method && url.pathname.startsWith(r.prefix));
      const handler = routes.get(key) ?? prefixed?.handler;
      if (handler && (BEFORE_BODY.has(key) || prefixed?.beforeBody)) {
        return await writing.run({ route: url.pathname, body: '' }, () => handler({ req, res, url, json, CORS, session: gate.session }));
      }
      // Read for every POST, matched or not — an oversized body is refused
      // whatever it was aimed at, exactly as the chain refused it.
      let body = '';
      if (req.method === 'POST') {
        body = (await readBody(req, { max: 1_000_000, destroyOnLimit: false })).toString('utf8');
        if (handler) {
          const fields = routeDefinitions.get(key)?.fields;
          if (body || fields) {
            let payload;
            try { payload = JSON.parse(body || '{}'); }
            catch { throw badRequest('the request body is not JSON'); }
            if (payload === null) throw badRequest();
            const problem = editBodyProblem(fields, payload);
            if (problem) throw badRequest(problem);
          }
        }
      }
      if (handler) return await writing.run({ route: url.pathname, body }, () => handler({ req, res, url, body, json, CORS, session: gate.session }));
      // ── the deck and the files beside it ──────────────────────────────
      // No-trust mode answers the deck's own path from the audited bytes
      // (servePayload above). For a container that also means the URL a
      // person sees is the file they double-clicked — serving the raw archive
      // bytes there would hand a browser something it cannot render.
      if (noTrust) {
        if (isDeck(url)) {
          if (servePayload(req, res)) return;
          res.writeHead(405); res.end('method not allowed'); return;
        }
        if (auditedFiles(req, res, url)) return;
        res.writeHead(405); res.end('method not allowed'); return;
      }
      if (files(req, res, url)) return;
      res.writeHead(405);
      res.end();
    } catch (e) {
      const { status, body } = editError(e);
      if (status >= 500) {
        console.error('  edit error [' + req.method + ' ' + url.pathname + ']: ' + body.error);
        if (process.env.DECKLIGHT_DEBUG && e?.stack) console.error(e.stack);
      }
      if (!res.headersSent) return json(status, body, status === 413 ? { connection: 'close' } : {});
      res.end();
    }
  });

  server.once('close', () => iphoneRecorder?.close());
  const actual = await listenTakingOverIfNeeded(server, port, host);
  actualPort = actual;
  gitEventsReady = true;
  // the addresses a phone may dial (--remote): the one printed below, and the
  // one --host named
  if (token) lanHosts = [...new Set([lanAddress() ?? host, host])].map((h) => `${h}:${actual}`.toLowerCase());
  // for a second decklight that wants this port: how it asks this one to stop
  writeRunFile(actual, session);
  process.on('exit', () => removeRunFile(actual));
  printBanner(srv);
  watchUpstream(srv);
  checkAfterStartup(srv);
  return { port: actual, deckUrl, host, server };
}


if (isMain(import.meta.url)) {
  // `open` spawns this module directly, so the leash the dispatcher used to
  // arm is armed here — a no-op unless a supervising parent set it up.
  exitWhenOrphaned();
  // Through the one error boundary: a throw used to surface as an unhandled
  // rejection with a raw stack, in a child whose parent's banner had scrolled by.
  const code = await runMain('open', () => editMain(process.argv.slice(2)));
  // editMain sets process.exitCode itself on a refusal and resolves to the
  // server otherwise, so only a failure runMain reported is written here
  if (code === 1) process.exitCode = 1;
}
