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
import { createServer, request as httpRequest } from 'node:http';
import { readFileSync, writeFileSync, mkdirSync, readdirSync, watch, existsSync, rmSync, statSync } from 'node:fs';
// Every write of the DECK goes through this rather than writeFileSync: the
// edit server rewrites the whole file on every small edit, and a truncate
// that is interrupted leaves a prefix of a talk where the talk was.
import { writeFileAtomic } from '../tools/atomic-write.mjs';
import { sampleTrackScreen, updateTrackFace } from '../tools/face-clip.mjs';
import { placeFaceAtBeat } from '../shared/face-layout.mjs';
import { LINE_DASHES, SHAPES, SHAPE_LABELS, shapeGeometry, shapeBox } from '../shared/diagram-shapes.mjs';
import { resolve, relative, dirname, sep, basename } from 'node:path';
import { VIDEO_FORMATS, VIDEO_QUALITIES, VIDEO_SUBTITLES, VIDEO_FACE, VIDEO_RENDER_MODES, valuesOf } from '../shared/video-options.mjs';
import { visemesWhyNot } from '../tools/lipsync-config.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { agentAsk, agentCommand, agentModel, agentPermission, applyModelFlags, detectAgents, agentUnavailable, preferredAgent, setPreferredAgent, setAgentModel, setUnrestricted, takesModel, MODEL_ENV, claudeActivity } from './agents.mjs';
import { folderState, trustFolder } from './agent-folders.mjs';
import { fence } from '../shared/agent-fence.mjs';
import { exitWhenOrphaned } from './supervise.mjs';
import { readyLine } from './banner.mjs';

/**
 * Say a startup fact.
 *
 * Under `open` (DECKLIGHT_BANNER) it becomes a row on the one banner author
 * prints, so it cannot land above the URL. Run standalone — `decklight edit` —
 * it prints the line it always printed, which is why every call passes both:
 * the SHORT text a banner row wants, and the full sentence a bare terminal
 * needs because it has no banner to sit under. `mark` is the banner's: 'ok'
 * for something installed and on (a green tick), 'warn' for something to fix.
 */
const startup = (key, text, human, mark) => {
  if (process.env.DECKLIGHT_BANNER) console.log(readyLine({ key, text, ...(mark ? { mark } : {}) }));
  else console.log(human);
};
import { argReader, firstPositional, isMain, parsePort, badPort } from '../tools/args.mjs';
import { runMain, afterOutput } from './util.mjs';
import { PKG, AGENTS_MARKER, skillVersionOf } from './skill-content.mjs';
import { PKG_ROOT, selfCommand } from './pkg.mjs';
import { slideRenumber } from './commit-split.mjs';
import { outsideEdit } from './outside-edit.mjs';
import { semverCompare } from '../shared/semver.mjs';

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
import { CODE_LANGUAGES, languageOf, lineCount, linesError } from '../shared/code-options.mjs';
import { webAddress } from '../tools/starters.mjs';
import { TURN_KINDS, ROLE_WORD, nextTurnRole, callName } from '../shared/conversation.mjs';
import { configBlock, hasEmbeddedRuntime, linkRuntime } from './runtime-link.mjs';
import { linkReferences } from './deck-refs.mjs';
import { slideTexts, priorSlideTexts, staleSlides, trackDrift } from '../tools/narration-manifest.mjs';
import { deckFamily, ownsTrack, readManifest, tracksRoot } from '../tools/deck-family.mjs';
import { applyPlans, voiceFolders, realignMoves, planFolder, planMoves, planSteps, movesRenumber, trackScripts, followedSaid } from '../tools/voice-renumber.mjs';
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
import { registerLookRoutes, runMarketplace, autoCheckInBackground } from './edit-look.mjs';
import { registerHandoverRoutes } from './edit-handover.mjs';
import { badRequest, editError } from './edit-errors.mjs';
import { createGitQueue } from './edit-jobs.mjs';
import { registerGitRoutes } from './edit-git.mjs';
import { registerOpenRoutes } from './edit-open.mjs';
import { registerFixReviewRoutes, adjustPrompt } from './fix-review.mjs';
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
import {
  SAFE_CONFIG, canPull, checkUpstream, resolveInterval, resolveUpstream, runGit, upstreamSuppressed,
} from './upstream.mjs';
import { createRemoteRelay } from './remote.mjs';
import { takeSession, withSessionMeta, writeRunFile, removeRunFile, readRunToken, SESSION_HEADER } from './session.mjs';
import { readBody } from '../tools/bridge.mjs';
import { reviewPathFor, parseReview } from './review-store.mjs';
import { createReviewRoutes } from './review-routes.mjs';
import { createDeckRoutes } from './deck-routes.mjs';
import { foldReview } from '../shared/review-anchor.mjs';
import { recordingImpact, impactWarning, slidesFromFiles } from '../tools/recording-impact.mjs';
import { indexDeckFile, slideTextOf } from './comments.mjs';
import { isCommitHash } from './restore.mjs';
import { escapeHtml, staticFiles, listenTakingOverIfNeeded, gateRequest, lanAddress, isOwnOrigin, CSP } from './serve.mjs';
import { reviewsWaiting, reviewLine, reviewCheckSuppressed } from './review-remote.mjs';
import { configureEngine, forgetCredentials, validateSchema, provenance, BRIDGE_ADDR, CONFIGURED, UNREACHABLE, PREREQUISITE } from './wizard.mjs';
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
 * decklight writes them, in square brackets.
 */
export function notesTextToAside(text) {
  const ps = [];
  canonMarks(text).split(CLICK_MARK).forEach((seg, i) => {
    if (i > 0) ps.push('<p>[click]</p>');
    for (const para of writtenMarks(seg).split(/\n[ \t]*\n/)) {
      const p = para.replace(/\s+/g, ' ').trim();
      if (p) ps.push(`<p>${escapeHtml(p)}</p>`);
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
        past.push({ entry: before, meta: meta ?? null, at, after });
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
import { inGitRepo, gitAvailable, createRepo, STARTER_GITIGNORE, gitAutocommit, gitAutocommitAsync, gitAsync, resolveGitMode, shouldCommit, commitSubject, exitPushLine, oneline } from './git.mjs';
import {
  messagesLine, deckOutline,
} from './commit-message.mjs';
import { WIP_REF, nagText, planNag, wipLine } from './commit-flow.mjs';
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
    if (gitEventsReady) broadcast('commit', commitState());
    try { return await task(); }
    finally {
      gitCommitting = false;
      if (gitEventsReady) broadcast('commit', commitState());
    }
  });
  const besideDeck = async () => {
    const dir = dirname(deckPath);
    if (gitOn) return gitQueue.job('files', dir);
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
          if (langs.length) broadcast('translate', { state: 'behind', langs });
        } catch { /* a record that cannot be read is check's to say */ }
      });
    }
    return true;
  };

  /**
   * The voice folders follow an edit that rewrote the deck at once — an
   * agent's (#920) — as a slide op's do (#916): where each slide went is read
   * off the sections before and after (slideRenumber), never off the audio,
   * so a stale take moves with its slide too. The deck is already written, so
   * nothing here can refuse it: a folder that cannot follow is left exactly
   * as it was and said, and realign is still there for it.
   *
   * `null` when no slide moved; else `{ voices, said, renumber }`: the steps
   * that undo the moves (for the edit's undo entry), one line per folder, and
   * Map dir → renumbering for the folders that moved — or `{ error }`.
   */
  const followSlides = (before, after) => {
    const pairs = slideRenumber(before, after);
    if (!pairs.length) return null;
    const deckDir = dirname(deckPath);
    const dirs = voiceFolders(deckPath, [...configuredTrackDirs(before), ...configuredTrackDirs(after)]);
    const r = planSteps(deckDir, dirs.map((dir) => ({ dir, pairs })));
    if (r.error) return { error: `${r.error} — they were left where they were; realign them from the narration panel` };
    if (!r.plans.length) return null;
    try { applyPlans(deckDir, r.plans); } catch (e) {
      return { error: `the recordings could not follow the slides — ${oneline(e)} — they were left where they were` };
    }
    const was = deckOutline(before).length, now = deckOutline(after).length;
    const said = r.plans.map((p) => followedSaid(p, pairs, was, now)).filter(Boolean);
    const renumber = new Map(r.plans.map((p) => [p.dir, movesRenumber(pairs)]));
    return { voices: r.plans.map((p) => p.inverse), said, renumber };
  };

  /**
   * The voice folders follow an edit made OUTSIDE this server (#954) — a
   * terminal agent, a text editor — as they follow an `A`-panel agent's: read
   * against the last deck the server knew, on the file watch and before an
   * outside commit. The move is an undo entry, so Z puts the files back with
   * the deck. Other outside edits have their own undo entry too.
   * Skipped while a held fix or this server's agent is writing; its route
   * owns that entry.
   */
  const followOutside = (current) => {
    if (noTrust || holding || agentJob) return null;
    let now = current;
    try { now ??= readDeck(); } catch { return null; }
    const was = knownDeck;
    knownDeck = now;
    if (was === null || was === now) return null;
    let followed = null;
    try { followed = followSlides(was, now); } catch (e) { followed = { error: oneline(e) }; }
    const entry = followed?.voices ? { deck: was, voices: followed.voices } : was;
    const meta = { what: 'a change made outside the editor', ...(followed?.voices ? {} : { stretch: 'outside' }) };
    history.record(entry, meta, now);
    for (const line of followed?.said ?? []) console.log(`  narration: ${line}`);
    if (followed?.error) console.log(`  narration: ${followed.error}`);
    return followed;
  };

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
  let lastReview = null; // its last result: { at, agent, findings, failed } — kept for Check deck… to re-ask

  // ── git autocommit — the durable record, independent of undo/redo ──────
  const noGit = args.includes('--no-git');
  const wantGit = args.includes('--git');
  const commitEvery = Math.max(5, Number(opt('--commit-every', 300)) || 300);
  // Commit subjects written by an agent, from the deck's diff. Two levels:
  //
  //  - ON CLICK, by default: the commit window's "write it for me" asks the
  //    agent installed on this machine when — and only when — it is pressed,
  //    and its tooltip names the agent and says the changes go to it (and may
  //    go on to its provider). Nothing leaves without that click.
  //  - AUTOMATIC, with --commit-messages: the window drafts one as it opens,
  //    and every commit decklight makes on its own is given one.
  //
  // --no-commit-messages turns both off for the session. Nothing is stored:
  // the setting is the command line's, and the button is the consent.
  const subjectsOff = args.includes('--no-commit-messages');
  const wantMessages = !subjectsOff && args.includes('--commit-messages');
  // The agent a subject would be asked of — named in the button's tooltip, so
  // it is the SAME resolution describeWorking makes (agentAsk). Remembered per
  // preference: commitState goes out on every ping and SSE tick, and probing
  // PATH that often is waste.
  let describerFor = null, describerIs = null;
  const describer = () => {
    if (subjectsOff) return null;
    if (describerFor !== (agentPref ?? '')) {
      const a = agentAsk(agentPref ?? null, 'x');
      describerIs = a ? { name: a.name, label: a.label } : null;
      describerFor = agentPref ?? '';
    }
    return describerIs;
  };

  /**
   * Every commit decklight authors ITSELF goes through here — the cadence, the
   * session bookends, the save that clears the way before an agent edit.
   *
   * One funnel, because the amend has to happen right after the commit while
   * the sha is still the tip, and a second call site that forgot to ask would
   * silently be the one that keeps saying "autosave". Commits made from an
   * AGENT'S OWN message do not come through here: they already say what
   * happened, and asking an agent to rewrite an agent's sentence is a call
   * that buys nothing.
   *
   * The describe is deliberately unawaited. The commit has landed by the time
   * this returns, which is the whole contract of autocommit — the subject is
   * an improvement that arrives late or not at all.
   */
  async function commitFiles(message, paths = alsoNow()) {
    try {
      return await runCommit(() => gitAutocommitAsync(deckPath, root, message, paths));
    } catch (error) {
      console.error('  git autocommit failed: ' + oneline(error));
      return null;
    }
  }

  async function ownCommit(message, also = []) {
    const paths = { also: [...alsoNow().also, ...also] };
    const made = await commitFiles(message, paths);
    if (!made) return false;
    pendingAttr = null;
    // Whatever wrote it — the overlay, an agent, a bookend — this stretch of
    // uncommitted work is over, so the nag re-arms for the NEXT one.
    resetEpisode();
    const sha = made;
    // no agent is asked in a folder the user has not let agents run in (folderAsk)
    if (wantMessages && sha && !folderAsk()) {
      const template = message ?? `decklight: autosave ${basename(deckPath)}`;
      gitQueue.job('describeCommit', { cwd: root, sha, deckPath, template, agent: agentPref })
        .then((subject) => { if (subject) console.log(`  git: subject → "${subject}"`); })
        .catch(() => { /* the commit stands; the wording was the optional part */ });
    }
    return true;
  }
  // timer (the old cadence) · agent (one commit per agent edit, the default) · off
  const gitMode = resolveGitMode(args);
  let gitOn = false;

  // ── the commit watch (cli/commit-flow.mjs) ──────────────────────────────
  // How often the snapshot is refreshed and the nag rule re-read. Far shorter
  // than the old commit cadence because nothing here writes history: a tick is
  // one `git diff --numstat` and, when the deck moved, one loose commit object.
  // The NAG is governed by its own rule, not by this interval — see planNag.
  const WATCH_EVERY_MS = 30_000;
  // …but never slower than the cadence the author asked for. `--commit-every`
  // governs `--git-mode timer` outright; in the default mode it is still the
  // knob for "how often should decklight look at my deck", so a tighter number
  // tightens the snapshot too. Without this the interval was a constant nobody
  // could reach, which is also what made it untestable end to end.
  const watchEveryMs = Math.min(commitEvery * 1000, WATCH_EVERY_MS);
  let dirtySince = 0;      // when this stretch of uncommitted work began
  let dirtyLines = 0;      // how much of the deck (and its sidecar) differs from HEAD
  let dirtySlides = null;  // { changed, added, removed } against HEAD, or null
  let dirtyFiles = [];     // which of them, by name beside the deck
  // The review sidecar rides the deck's own commits in write mode (REVIEW):
  // K, the agent's boundary and the session's bookends stage it beside the
  // deck when it changed, and the card counts its lines. The snapshot ref
  // stays deck-only: it is a backup of the thing being edited.
  const sidecarPath = reviewPathFor(deckPath);
  const sidecarRel = sidecarPath.slice(root.length + 1).split(sep).join('/');
  let pendingAttr = null;  // a .gitattributes decklight just wrote, until a commit carries it
  // The attribute's path RELATIVE TO ROOT, asked of git rather than computed
  // from two absolute paths: `--show-toplevel` answers in forward slashes and
  // the long form of a path, and `root` may be the short form of the same
  // directory (a Windows temp dir), so `relative()` between them walks out of
  // the repository and every git call that takes the result refuses.
  let attrPath = null;
  const attrRel = () => attrPath;
  const alsoNow = () => ({ also: [sidecarPath, ...(pendingAttr ? [pendingAttr] : [])] });
  const alsoRels = () => [sidecarRel, ...(pendingAttr ? [attrRel()] : [])].filter(Boolean);
  let nagged = false;      // the episode latch: asked once, then quiet
  let nagDismissed = false;
  let lastWip = null;      // the snapshot sha, so the ping can prove it exists
  /** A commit happened: this stretch of uncommitted work is over. */
  const resetEpisode = () => {
    dirtySince = 0; dirtyLines = 0; dirtyFiles = []; dirtySlides = null; nagged = false; nagDismissed = false;
  };
  /**
   * Re-read what is uncommitted, right now.
   *
   * Anything ANSWERING A QUESTION calls this rather than reporting the last
   * tick's numbers. The tick is 30s apart, and K is pressed the moment after an
   * edit: a cached "clean" would refuse to commit work that plainly exists,
   * which is the worst possible answer from the button whose whole job is to
   * commit it. The nag latch is deliberately untouched here — measuring is not
   * asking.
   */
  let measuring = null;
  let measuredAt = 0;
  let measuredRemote = null;
  function measureDirty() {
    if (measuring) return measuring;
    const pending = gitQueue.job('dirty', root, deckRel, alsoRels());
    measuring = pending.then(({ dirty, slides, remote }) => {
      measuredAt = Date.now();
      measuredRemote = remote;
      dirtySince = dirty.dirty ? (dirtySince || measuredAt) : 0;
      dirtyLines = dirty.lines ?? 0;
      dirtyFiles = (dirty.files ?? []).map((file) => basename(file));
      dirtySlides = slides;
      return dirty;
    }).finally(() => { measuring = null; });
    return measuring;
  }
  function refreshDirty() {
    if (!gitOn || stopping || measuring || Date.now() - measuredAt < 1000) return;
    measureDirty().then(() => broadcast('commit', commitState()), (error) => {
      console.error('  git status failed: ' + oneline(error));
    });
  }
  /** What the deck knows about uncommitted work — ping and SSE both send this. */
  const commitState = () => ({
    dirty: dirtySince > 0,
    committing: gitCommitting,
    lines: dirtyLines,
    files: dirtyFiles,
    slides: dirtySlides,
    sinceMs: dirtySince ? Date.now() - dirtySince : 0,
    nag: nagged && !nagDismissed,
    wip: lastWip,
    canWrite: gitOn && gitMode !== 'off',
    messages: wantMessages,
    // who "write it for me" would ask — null when the session turned subjects
    // off, or no agent is installed; `subjectsOff` says which
    describer: describer(),
    subjectsOff,
  });
  // Write mode's. A deck in no-trust mode is somebody else's: no repository
  // is created beside it, no snapshot is taken, nothing of it is committed.
  async function startGit() {
    if (noGit || !(wantGit || inGitRepo(root))) return;
    if (!inGitRepo(root)) {
      try {
        const wroteIgnore = createRepo(root);
        console.log(`  git: initialized a repository in ${root}${wroteIgnore ? ' (with a starter .gitignore)' : ''}`);
      } catch (e) {
        console.error(`  git init failed: ${String(e.stderr || e.message || e).slice(0, 160)}`);
      }
    }
    if (inGitRepo(root)) {
      gitOn = true;
      try {
        const prefix = await gitAsync(['rev-parse', '--show-prefix'], root);
        attrPath = '../'.repeat(prefix.split('/').filter(Boolean).length) + '.gitattributes';
      } catch { /* the attribute is left for its own commit */ }
      // The session bookends are the cadence's siblings: generic subjects for
      // moments nobody described, and in the default mode the snapshot covers
      // what they were covering. THE FIRST COMMIT IS NOT ONE OF THEM. A
      // repository decklight just created has no commits at all: there is no
      // HEAD for the snapshot to parent on, so this commit is how the deck
      // ENTERS history rather than an autosave of it.
      //
      // A deck git has never seen, in a repository that HAS history, is not
      // that case. It used to be committed here too, on whatever branch was
      // checked out, before anyone pressed anything: a scratch deck in a repo
      // landed on main. Whether a deck is versioned is the author's call, so it
      // stays untracked until K, and the snapshot (which needs only a HEAD, not
      // the deck in it) keeps it safe meanwhile; the chip already reads an
      // untracked deck as uncommitted work and asks once, like any other.
      const opening = await measureDirty();
      if (gitMode === 'timer') await ownCommit(`decklight: start editing ${basename(deckPath)}`);
      else if (opening.firstCommit) await ownCommit(`decklight: add ${basename(deckPath)}`);
      else lastWip = await gitQueue.job('snapshot', root, deckPath, deckRel) ?? lastWip;
      // The cadence no longer WRITES HISTORY. It used to commit every
      // --commit-every seconds, and what that produced was a column of
      // `decklight: autosave talk.html` in which no commit marked anything —
      // a backup wearing a history's clothes. The two jobs are now separate:
      // the tick takes a silent snapshot (refs/decklight/wip, off every branch)
      // so a crash still costs nothing, and asks ONCE per stretch of
      // uncommitted work whether you want to commit it. `--git-mode timer`
      // keeps the old cadence for anyone who wants the wall back.
      let ticking = false;
      setInterval(() => {
        if (agentJob || stopping || ticking) return;              // never mid-run: see shouldCommit
        ticking = true;
        const tick = gitMode === 'timer' ? ownCommit() : commitWatchTick();
        tick.catch((error) => console.error('  git watch failed: ' + oneline(error)))
          .finally(() => { ticking = false; });
      }, gitMode === 'timer' ? commitEvery * 1000 : watchEveryMs).unref();
      startup('git',
        gitMode === 'timer'
          ? `auto-commit every ${commitEvery}s`
          : `snapshots on decklight/wip · ${opening.untracked ? `${basename(deckPath)} is not in git: K adds it` : 'commits on K'}`,
        gitMode === 'timer'
          ? `  git: auto-committing ${deckRel} every ${commitEvery}s (and on Ctrl-C)`
          : wipLine(deckRel, { untracked: opening.untracked }),
        'ok');
    }
  }
  let stopping = false;
  if (!noTrust) await startGit();
  /**
   * One tick: refresh the snapshot, and decide whether to ask.
   *
   * Order matters. The snapshot is taken FIRST and unconditionally, because it
   * is the safety net and must not depend on any nag rule being right. Only
   * then is the question considered — and `planNag` answers it once per episode,
   * so an ignored nag stays ignored instead of becoming a five-minute alarm.
   */
  async function commitWatchTick() {
    const d = await measureDirty();
    if (!d.dirty) { resetEpisode(); return; }
    if (!stopping) lastWip = await gitQueue.job('snapshot', root, deckPath, deckRel) ?? lastWip;
    if (planNag({ dirty: true, lines: dirtyLines, sinceMs: Date.now() - dirtySince, nagged, dismissed: nagDismissed })) {
      nagged = true;
      broadcast('commit', commitState());
      console.log(`  git: ${nagText({ lines: dirtyLines, sinceMs: Date.now() - dirtySince })}`
        + ' — K in the deck commits it');
    }
  }

  async function stopServer() {
    if (stopping) return;
    stopping = true;
    try {
      await gitQueue.idle();
      if (gitOn) {
        if (gitMode === 'timer') await commitFiles('decklight: stop editing ' + basename(deckPath));
        else if ((await measureDirty()).dirty) {
          await gitQueue.job('snapshot', root, deckPath, deckRel);
          console.log('  git: ' + deckRel + ' has uncommitted changes — they are safe on '
            + WIP_REF.replace('refs/', '') + ' (git show decklight/wip:' + deckRel + ')');
        }
        const line = exitPushLine(await gitQueue.job('remote', root));
        if (line) console.log(line);
      }
    } catch (error) {
      console.error('  shutdown: ' + oneline(error));
    } finally { process.exit(0); }
  }
  process.on('SIGINT', stopServer);
  process.on('SIGTERM', stopServer);

  // ── AI agents — one-shot editing tasks from the player (A) ─────────────
  // Precedence, like every other saved choice: the flag wins, then what was
  // remembered (#125), then the first detected agent.
  const agents = detectAgents();
  // Named at startup in write mode only: no-trust mode refuses the agent
  // route with the rest of the write family, and a roster line under the
  // ingredients label would promise a capability that mode does not have.
  if (agents.length && !noTrust) {
    const mark = (a) => a.name + (a.name === agentPref ? ' (preferred)' : '') + (a.installed ? ' (installed)' : '')
      + (agentModel(a.name).model ? ` · ${agentModel(a.name).model}` : '');
    startup('agents', agents.map(mark).join(', '),
      `  agents: ${agents.map(mark).join(', ')} — “Ask agent” (A) is live`, 'ok');
  }
  // A remembered agent that is not on this machine is said ONCE, at startup,
  // rather than discovered at the moment someone presses A mid-talk.
  if (!noTrust && agentPref && !agents.some((a) => a.name === agentPref)) {
    console.log(`  agent: ${agentUnavailable(agentPref, agents)}`);
  }
  // A model set for an agent whose CLI cannot take one is said too (#918):
  // it is not applied, and a setting that silently did nothing is the bug.
  for (const a of noTrust ? [] : agents) {
    const m = agentModel(a.name).model;
    if (m && !takesModel(a)) console.log(`  agent: ${a.name} takes no model flag — "${m}" is not applied, it runs on its own default`);
  }
  // A deck that EMBEDS a runtime older than this install is served as it is
  // (the file is the author's), and that runtime probes routes this server
  // may no longer have: it gets a 404, concludes there is no server, and
  // hides every write-mode affordance without a word. No-trust mode's label
  // already says "DIFFERS"; write mode has to say it too, and name the fix,
  // because a page that silently will not wire up is the one failure nobody
  // can diagnose from the page. The audit is the same comparison --check
  // makes: this install's bytes, or a version it cannot vouch for.
  if (!noTrust) {
    let rt = null;
    try { rt = auditDeck(readDeck()).runtime; } catch { /* the deck is read again by every route; a bad read fails there */ }
    if (rt?.kind === 'inline' && rt.state === 'other-version') {
      const what = `embeds runtime ${rt.version}; this install is ${rt.installedVersion}`;
      startup('runtime',
        `${basename(deckPath)} ${what} · run: ${selfCommand()} upgrade ${deckRel}`,
        `  runtime: ${basename(deckPath)} ${what} — the deck may not wire up to this server; run decklight upgrade ${deckRel}`, 'warn');
    } else if (rt?.kind === 'inline' && rt.state === 'unknown') {
      // not a version to bring up to date: no decklight wrote these bytes, and
      // you said you trust them when the deck opened
      const what = 'carries code that is not decklight\'s in place of its runtime';
      startup('runtime', `${basename(deckPath)} ${what}`, `  runtime: ${basename(deckPath)} ${what}`, 'warn');
    }
  }
  // The project's skill, if any, against this install (the same question the
  // runtime row asks of the deck): an agent that reads a skill written by an
  // older decklight reads an old contract — commands that went, routes that
  // moved — and the only place that can be noticed is here, since the agent
  // itself has no way to know. `decklight skills` refreshes it.
  if (!noTrust) {
    const older = [];
    for (const rel of ['.claude/skills/decklight/SKILL.md', 'AGENTS.md']) {
      const file = resolve(root, rel);
      if (!existsSync(file)) continue;
      let text = '';
      try { text = readFileSync(file, 'utf8'); } catch { continue; }
      if (rel === 'AGENTS.md' && !text.includes(AGENTS_MARKER)) continue;
      const v = skillVersionOf(text);
      if (v === null || (semverCompare(v, PKG.version) ?? -1) < 0) older.push({ rel, v });
    }
    if (older.length) {
      startup('skill',
        // the row is the fact and the command to type, nothing else
        `${older.map((o) => `${basename(o.rel)} ${o.v ? `v${o.v}` : 'before 0.9.0'}`).join(', ')}, older than ${PKG.version} · run: ${selfCommand()} skills`,
        `  skill: ${older.map((o) => `${o.rel} (${o.v ? `v${o.v}` : 'before 0.9.0'})`).join(', ')} — older than this install (${PKG.version}): an agent reads an old contract; run ${selfCommand()} skills`, 'warn');
    }
  }
  // The presenter's chrome, named here as no-trust mode names it under its
  // label: what is layered over the slides, and which plugin reads the notes.
  if (!noTrust && (chrome.plugins.length || chrome.refused.length)) {
    const names = chrome.plugins.map((pl) => `${pl.name}${pl.needs.includes('notes') ? ' (reads your notes)' : ''}`);
    const refused = chrome.refused.map((r) => `${r.name} refused`);
    startup('plugins', [...names, ...refused].join(', ') + ' · --no-plugins plays without them',
      `  chrome: ${[...names, ...refused].join(', ')} — yours, not in the deck (--no-plugins plays without them)`,
      refused.length ? 'warn' : 'ok');
  }
  // Said out loud, every session it is on: this is the switch that starts
  // sending the deck somewhere, and a capability nobody is reminded of is one
  // they stop counting on being off. Printed HERE rather than up with the other
  // git lines because it names the agent, and the roster is only resolved now.
  if (gitOn && wantMessages) {
    const who = agents.find((a) => a.name === agentPref) ?? agents[0];
    startup('git',
      who?.name ? `subjects by ${who.name}` : '--commit-messages needs an agent on PATH',
      `  ${messagesLine(who?.name ?? null)}`, who?.name ? 'ok' : 'warn');
  }

  // ── live reload: watch the deck, broadcast SSE (debounced — editors fire
  // multiple fs events per save) ─────────────────────────────────────────
  // The review routes (SPEC REVIEW), the same ones every server that opens a
  // deck registers: a review can be left in write mode too. The sidecar is
  // appended, never the deck; here it is not committed by itself, because the
  // deck's own commits (the snapshot, K) are what this server keeps.
  // In no-trust mode the sidecar is the ONE file this process writes, and
  // it is committed by itself as each comment lands when the deck sits in a
  // repository (`--no-git` leaves the committing to you).
  const reviewRepo = gitAvailable(dirname(deckPath)) && inGitRepo(dirname(deckPath));
  const review = createReviewRoutes(deckPath, {
    inRepo: reviewRepo, gitQueue,
    gitOn: noTrust && reviewRepo && !noGit,
    mode: noTrust ? 'no-trust' : 'write',
    // A record just landed in the sidecar — a resolve naming a reviewer's
    // comment changes what the incoming listing says is done, so the cached
    // listing must not outlive it. `wrote` is the .gitattributes the first
    // record in this repository had to write (REVIEW, merge=union): the
    // deck's next commit carries it, beside the sidecar.
    onRecord: (_rec, { wrote } = {}) => { incomingCache = null; if (wrote) pendingAttr = wrote; },
    // No-trust mode lists back what this reviewer already submitted, from
    // the remote's review/<me>-* branches (REVIEW), behind the same switches
    // that silence the author's inbox check, and at most once a minute: M is
    // a keypress, not a fetch storm.
    mine: noTrust && reviewRepo && !reviewCheckSuppressed({ args, ci: false }) ? async () => {
      if (!mineCache || Date.now() - mineCache.at > 60_000) {
        const { myReviews } = await import('./review-remote.mjs');
        const { slugUser } = await import('./review-submit.mjs');
        mineCache = { at: Date.now(), r: await gitQueue.run(() => myReviews(deckPath, slugUser(review.by))) };
      }
      return mineCache.r;
    } : null,
  });
  let mineCache = null;
  // The deck's channel (deck-routes.mjs): the probe and the stream, in both
  // modes. What the probe carries beyond the mode is `extras`, computed on
  // every ping like everything else on it: the toast is threshold-driven,
  // not live.
  // The quick fix held for review (#907, cli/fix-review.mjs): set with the route table below.
  let fixReview = null;
  const editorFile = resolve(PKG_ROOT, 'dist/decklight-edit.js');
  let editorVersion = null;
  try { editorVersion = / · ([^\s]+) \*\//.exec(readFileSync(editorFile, 'utf8').split('\n', 1)[0])?.[1] ?? null; }
  catch { /* a source checkout can run the CLI before the runtime is built */ }
  const deck = createDeckRoutes(deckPath, {
    noTrust,
    locked: () => noTrust || locked,
    review,
    editorVersion,
    extras: async () => {
      refreshDirty();
      return noTrust ? {
      // No-trust mode names nothing that edits: no roster, no history, no
      // git. What the page needs is whether the phone remote is on
      // (NO_TRUST#REMOTE: the clicker, and the QR in the speaker view) and
      // whether this deck can ever leave the mode.
      phone: !!token,
      container: !!container,
    } : {
      deck: deckUrl,
      phone: !!token,
      container: !!container,
      ...history.counts(), git: gitOn,
      // What the player's one push nudge reads. Computed once, like everything
      // else on ping: the toast is threshold-driven, not live.
      remote: measuredRemote,
      // with the model each runs on (#918): null for the agent's own default,
      // `takesModel: false` for one whose CLI has no flag for it
      agents: agents.map((a) => ({ name: a.name, label: a.label, ...agentModelState(a), ...agentPermission(a) })),
      // which one A reaches for, so the picker opens on it rather than
      // defaulting to the first detected agent every session (#125)
      preferredAgent: agentPref ?? null,
      agentBusy: agentJob && { agent: agentJob.agent, label: agentJob.label, model: agentJob.model, prompt: agentJob.prompt, startedAt: agentJob.startedAt, id: agentJob.id },
      // the long jobs a page that loads mid-run can still stop
      exportBusy: exportJob,
      enhanceBusy: !!enhancing,
      reviewBusy: !!reviewing,
      agentAsks,
      // a quick fix waiting for review: a page that loads mid-review opens it again
      candidate: fixReview?.held() ? { id: fixReview.held().id } : null,
      wizards: await configurableEngines(),
      // What is uncommitted, so a deck that loads mid-session shows the
      // chip without waiting for the next tick to broadcast one.
      commit: commitState(),
      };
    },
  });
  const clients = deck.channel;
  const broadcast = deck.broadcast;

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
  // The controller answers on loopback in either mode, flag or no flag (a
  // deck on this machine gets its position readout); only the LAN listener,
  // and the QR that points a phone at it, are what --remote adds.
  const relay = createRemoteRelay({
    deckName: basename(deckPath),
    token,
    remoteUrl: () => `http://${lanAddress() ?? host}:${actualPort}/deck/remote?t=${token}`,
    relayToDeck: (event, data) => broadcast(event, data),
    deckCount: () => clients.size,
    session,
  });

  // ── the upstream check (NO_TRUST#UPSTREAM) ───────────────────────────────
  // A deck opened without trust from a clone: has its author pushed since? Absent
  // unless the deck is a tracked file in a clone with an upstream — that is
  // the whole safety argument: a deck you were emailed is a single file and
  // never reaches any of it. Write mode has H for the deck's own history and
  // never resolves this; the routes are registered only when it applies.
  const suppressed = !noTrust ? 'write mode' : upstreamSuppressed({ args, env: process.env });
  const upstreamCtx = suppressed ? { state: 'disabled' } : await resolveUpstream(deckPath);
  const upstream = upstreamCtx.state === 'ok' ? upstreamCtx : null;
  // The PULL is a second, explicit opt-in. Server-side there is no way to tell
  // "the presenter clicked" from "a script in the deck called fetch()" — a
  // page's own script is indistinguishable from its user — so the capability
  // is "a deck served from a clone can update itself from that clone's
  // upstream", which is a thing someone should have typed rather than
  // something the cwd decided. And never with --remote: a phone must not move
  // somebody's repo.
  const pullArmed = Boolean(upstream) && args.includes('--upstream-pull') && !token;
  let upstreamStatus = upstream
    ? { state: 'unchecked', branch: upstream.branch, upstream: upstream.upstream, message: 'not checked yet' }
    : { state: upstreamCtx.state, message: suppressed || null };
  let checking = null;
  const intervalMs = resolveInterval(args);
  let lastReported = null;
  const pullOffer = () => (pullArmed
    ? { offered: true }
    : { offered: false, reason: !upstream ? upstreamCtx.state : token ? '--remote is on' : 'start with --upstream-pull' });
  async function refreshUpstream() {
    if (!upstream) return upstreamStatus;
    // Single-flight: a script in a loop must not spawn a hundred fetches.
    if (!checking) {
      checking = gitQueue.run(() => checkUpstream(upstream))
        .then((state) => { upstreamStatus = state; return state; })
        .finally(() => { checking = null; });
    }
    return checking;
  }
  /** The label, re-printed: what the audience gets from here on. */
  const printLabel = () => {
    for (const line of formatLabel(audited.report)) console.log(line);
    if (container) console.log(formatManifest(container.manifest));
    console.log(formatSignature(signature));
  };
  /**
   * Fast-forward, then re-read, re-audit and RE-PRINT. SPEC's condition on
   * live reload in no-trust mode is exactly this: never new bytes under the
   * old verdict. So the label the presenter can see always describes the
   * bytes being served, and the two move together.
   */
  async function doPull() {
    // Re-checked against a FRESH fetch rather than trusted from the cached
    // status: what was true ten minutes ago is not a licence to check out now.
    const fresh = await refreshUpstream();
    const allowed = canPull(fresh, { offered: pullArmed });
    if (!allowed.ok) return { ok: false, ...allowed, http: 409 };

    const pull = await gitQueue.run(async () => {
      const from = (await runGit(['rev-parse', '--short', 'HEAD'], { cwd: upstream.repoRoot })).stdout;
      console.log(`  upstream: PULL requested by the deck — fast-forward only, onto ${upstream.upstream}`);
      const merged = await runGit([...SAFE_CONFIG, '-c', `core.hooksPath=${upstream.repoRoot}/.git/decklight-no-hooks`,
        'merge', '--ff-only', '--no-verify', '@{upstream}'], { cwd: upstream.repoRoot, timeoutMs: 20000 });
      if (!merged.ok) {
        const why = oneline(merged.stderr || merged.err);
        console.log(`  upstream: the fast-forward was refused — ${why}`);
        return { ok: false, state: 'not-fast-forward', message: why };
      }
      const to = (await runGit(['rev-parse', '--short', 'HEAD'], { cwd: upstream.repoRoot })).stdout;
      return { ok: true, from, to };
    });
    if (!pull.ok) return pull;
    const { from, to } = pull;

    // An upstream commit must never blank somebody's talk.
    if (!existsSync(deckPath)) {
      console.log(`  upstream: fast-forwarded ${from} → ${to}, but the deck is gone from that commit`);
      console.log('  still serving the bytes the label above describes');
      return { ok: false, state: 'deck-gone', to, message: 'the deck is not in that commit — still serving the old bytes' };
    }

    const wasStrict = audited.strict;
    const hadFindings = audited.report.counts.unaccounted > 0 || audited.report.counts.handlers > 0;
    if (!audit()) {
      console.log(`  upstream: fast-forwarded ${from} → ${to} — the deck itself is unchanged`);
      await refreshUpstream();
      return { ok: true, state: 'pulled', from, to, deck: 'unchanged', reload: false, message: `fast-forwarded to ${to} — the deck is unchanged` };
    }
    const findings = { unaccounted: audited.report.counts.unaccounted, handlers: audited.report.counts.handlers };
    const degraded = (findings.unaccounted > 0 || findings.handlers > 0) && !hadFindings;

    console.log(`  upstream: fast-forwarded ${from} → ${to}`);
    console.log('  the deck file changed — re-read and re-audited; the label below replaces the one above');
    noteWrite(whatWrote('/deck/upstream/pull'));
    printLabel();
    if (audited.strict) {
      console.log(wasStrict && !(findings.unaccounted > 0 || findings.handlers > 0)
        ? '  still serving strict — a pull cannot turn it off'
        : '  serving strict — what could not be accounted for is stripped');
    }
    console.log('  the label above describes what the audience gets when the deck is reloaded');
    await refreshUpstream();
    return {
      ok: true, state: 'pulled', from, to, deck: 'changed',
      strict: audited.strict, degraded, findings,
      // A degraded deck does NOT reload itself: the swap executes nothing (the
      // browser is still showing the old DOM), so the reload can wait for a
      // second confirmation that names what was found.
      reload: !degraded,
      message: degraded
        ? `the updated deck runs ${findings.unaccounted} unaccounted script block(s) and `
          + `${findings.handlers} inline handler(s) — they are stripped. Reload to show it`
        : `fast-forwarded to ${to}`,
    };
  }

  // ── the catalogs, read from cache and never fetched ──────────────────────
  const catalogMap = async () => {
    const { loadRegistry, loadCatalog } = await import('./marketplace.mjs');
    const out = {};
    for (const name of Object.keys(loadRegistry().marketplaces ?? {})) {
      const loaded = loadCatalog(name);
      if (loaded?.ok) out[name] = loaded.manifest;
    }
    return out;
  };
  /**
   * Every entry of one TYPE a registered marketplace offers, qualified.
   *
   * Written for themes and generalised the day templates needed the same list:
   * the cache reading, the never-fetched marketplaces and the
   * cloned-but-missing ones are properties of the registry, not of what is
   * being listed, so a second copy of them would be a second thing to keep
   * right.
   */
  const browsableUnits = async (type) => {
    const { loadRegistry, loadCatalog, checkoutPath, classifySource, configHome } = await import('./marketplace.mjs');
    const registry = loadRegistry().marketplaces ?? {};
    const themes = [];
    // Registered-but-never-fetched is the FIRST-RUN state, not an error — the
    // first-party marketplace is deliberately in it — so it is reported as
    // something the presenter can act on (`marketplace update <name>`) rather
    // than as an empty list that looks like an empty marketplace.
    const stale = [];
    for (const [market, m] of Object.entries(registry)) {
      const loaded = loadCatalog(market);
      if (!loaded) { stale.push(market); continue; }
      if (!loaded.ok) { stale.push(market); continue; }
      // A cached catalog whose FILES are not on disk is the same actionable
      // state wearing a different face: since MARKETPLACES#CLONE an entry
      // installs from the marketplace's checkout, so listing its themes would
      // be offering rows that can only fail. `marketplace update` fixes both.
      if (classifySource(m.source ?? '').kind !== 'local' && !existsSync(checkoutPath(configHome(), market))) {
        stale.push(market);
        continue;
      }
      for (const e of loaded.manifest.entries ?? []) {
        if (e.type !== type) continue;
        themes.push({
          name: e.name, marketplace: market, qualified: `${e.name}@${market}`,
          description: e.description ?? '', source: e.source,
        });
      }
    }
    return { themes, stale };
  };
  /**
   * Every entry a registered marketplace declares a wizard for, qualified.
   * Advertised in /deck/ping beside the agents: the palette's Configure rows
   * come from here, so a player never has to guess an engine name to ask
   * /deck/edit/wizard about (ENGINES#WIZARD).
   */
  const configurableEngines = async () => {
    const { loadRegistry, loadCatalog } = await import('./marketplace.mjs');
    const engines = [];
    for (const market of Object.keys(loadRegistry().marketplaces ?? {})) {
      const loaded = loadCatalog(market);
      if (!loaded?.ok) continue;
      for (const e of loaded.manifest.entries ?? []) {
        if (!e.wizard) continue;
        // The title is display-only; a malformed schema still gets listed, so
        // opening it surfaces validateSchema's refusal instead of silence.
        engines.push({
          name: e.name, qualified: `${e.name}@${market}`,
          title: typeof e.wizard.title === 'string' ? e.wizard.title : e.name,
        });
      }
    }
    return engines;
  };

  // ── the engine wizard: where a schema comes from, and who checks answers ─
  // Both injected into configureEngine rather than reached for inside it: this
  // server knows how catalogs are read, and cli/wizard.mjs has no business
  // knowing — which is also what lets the framework be tested without a
  // network or a real key.
  const wizardEntry = async (engine) => {
    const { resolveEntry, MarketplaceError } = await import('./marketplace.mjs');
    // resolveEntry is the seam every install surface goes through — its docblock
    // names the engine wizard as one of them — so `elevenlabs@voices` works, and
    // a bare name that exists in two marketplaces is reported as ambiguous
    // rather than silently resolved to whichever was registered first.
    // loadCatalog returns the VALIDATION result, not the manifest — a cached
    // catalog that no longer validates has no entries to offer, which is the
    // right answer rather than a crash. catalogMap does that unwrapping once.
    try {
      const hit = resolveEntry(engine, await catalogMap());
      // The whole hit, not just the entry: `qualified` is what the wizard's
      // provenance line shows as the asker (#232), and it has to come from the
      // registry rather than from anything the schema itself declares.
      return hit.entry.wizard ? hit : null;
    } catch (e) {
      if (e instanceof MarketplaceError) return null;
      throw e;
    }
  };
  const wizardSchemaFor = async (engine) => {
    const hit = await wizardEntry(engine);
    if (!hit) throw new Error(`no wizard declared for "${engine}" in any registered marketplace`);
    return hit.entry.wizard;
  };
  /**
   * Ask the engine's own bridge whether the answers work.
   *
   * The plugin declares a PATH, never an origin — a schema that could name where
   * to send a freshly pasted key would be a credential exfiltration primitive
   * with a config file for a delivery mechanism. So the origin is this machine,
   * and the plugin only chooses the path on it.
   */
  const wizardValidate = async (schema, answers) => {
    if (!schema.validate) return true;
    // BRIDGE_ADDR is shared with provenance() so the destination the player
    // showed the presenter and the one this line posts to cannot drift apart.
    // The bridge answers its session's holders only (tools/bridge.mjs): this
    // run's, or the one the bridge on that port recorded.
    const bridgeToken = readRunToken(BRIDGE_ADDR.split(':').pop()) ?? session;
    const r = await fetch(`http://${BRIDGE_ADDR}${schema.validate}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [SESSION_HEADER]: bridgeToken },
      body: JSON.stringify({ engine: schema.engine, answers }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) return false;
    const j = await r.json().catch(() => ({}));
    return j?.ok === true;
  };

  let pending = null;
  let quietWrite = null; // the bytes of a write that updates the page itself (themeMarkRoute, cli/edit-look.mjs)
  // An agent working on a fix held for review (#907) edits the deck file in
  // place, and the file goes back to what it was when it is done: no page
  // reloads for any of it, because nothing it wrote has landed.
  let holding = false;
  // The deck as the pages show it: the bytes the last change sent them to.
  // An outside edit is measured against it. Kept apart from `knownDeck`,
  // which is the voice folders' and stands still through an agent's run.
  let shownDeck = null;
  try { shownDeck = readDeck(); } catch { /* not there yet: the first change reloads */ }
  // The DIRECTORY, not the file. A path watch follows the inode, and an
  // atomic write — temp file + rename, which is how an agent's editor and
  // most careful tools save — replaces the inode: the watcher then sits deaf
  // on the old one, and every later edit, restore included, reloads nobody.
  // Found in 0.7.0 manual testing as "restore worked but the deck kept
  // showing the old slides". A directory watch names the entry that changed
  // and survives any number of replacements.
  watch(dirname(deckPath), (kind, filename) => {
    if (filename && filename !== basename(deckPath)) return;
    clearTimeout(pending);
    pending = setTimeout(() => {
      // No-trust mode serves the audited bytes, never the disk: a file that
      // changed underneath it is not reloaded, because that would be new
      // bytes under the old label. A pull re-audits.
      if (noTrust) return;
      if (holding) return;
      // an edit from outside the server moves the recordings with its slides
      // (#954); one the server wrote itself reads as no change here
      const followed = followOutside();
      broadcast('history', history.counts());
      refreshDirty();
      const voices = followed?.error ? `🎙 ${followed.error}` : followed?.said?.length ? `🎙 ${followed.said.join('; ')}` : null;
      // A QUIET write is one the pages update themselves in place, which must
      // not reload: a theme marked from the open picker (a reload closes the
      // picker the author is still choosing in), or a notes save, whose new
      // notes every page is sent as a `notes` event. Skipped only when
      // the file is still exactly what that write put there; any other change
      // since (an editor save, an undo) reloads as it always has.
      const quiet = quietWrite;
      quietWrite = null;
      let now = null;
      try { now = readFileSync(deckPath, 'utf8'); } catch { /* gone — reload says so */ }
      if (quiet !== null && now === quiet) { shownDeck = now; lastWrite = null; console.log('  changed → updated in place, no reload'); return; }
      // The message names what wrote the file (`describeReload`): the page
      // stashes it with its debug log and says it first thing after the
      // reload. An outside edit is read against what the pages show: only
      // slides' own markup changed, and they are swapped in place (`patch`);
      // else the reload carries where each slide went (`land`). An older
      // page reloads on any message, as it always did.
      const why = describeReload({ write: lastWrite, agent: agentJob, before: shownDeck, after: now });
      if (now !== null) shownDeck = now;
      lastWrite = null;
      if (!why) { console.log('  changed → nothing the slides show, no reload'); return; }
      // recordings that moved with the slides reload with them (#978)
      if (voices) { why.reload += ` — ${voices}`; delete why.patch; }
      clients.raw(`data: ${JSON.stringify(why)}\n\n`);
      console.log(why.patch
        ? `  changed → ${why.reload} · in place × ${clients.size}`
        : `  changed → reload × ${clients.size} — ${why.reload}${why.from ? ` (page ${why.from})` : ''}`);
    }, 150);
  });

  /**
   * An entry in the agent panel for work THIS SERVER did — a migration, a
   * quick fix — so it shows beside the agents' edits (DESIGN_SYSTEM_MIGRATIONS,
   * PRESENTING_EDITING): the same shape as an ask, by *decklight*, started
   * now; `ownDone` closes it with what came of it. Both ride the `agent`
   * events the panel already listens to.
   */
  function ownAsk({ kind, title, prompt, slide = undefined }) {
    const ask = {
      id: ++askSeq, agent: 'decklight', label: 'decklight', kind, title, prompt,
      ...(Number.isInteger(slide) && slide > 0 ? { slide } : {}),
      startedAt: Date.now(), state: 'running',
    };
    agentAsks.push(ask);
    if (agentAsks.length > ASKS_KEPT) agentAsks.shift();
    broadcast('agent', { state: 'start', agent: ask.agent, label: ask.label, prompt: ask.prompt, kind: ask.kind, title, slide: ask.slide, startedAt: ask.startedAt, id: ask.id });
    return ask;
  }
  function ownDone(ask, { ok = true, changed = false, tail = '' } = {}) {
    Object.assign(ask, { state: 'done', finishedAt: Date.now(), ok, changed, code: ok ? 0 : 1, tail });
    broadcast('agent', { state: 'done', id: ask.id, agent: ask.agent, ok, changed, code: ok ? 0 : 1, tail });
  }

  /**
   * Hand an ask to an agent. `files` are files beside the deck the job may
   * also write (a migration's linked stylesheets): snapshotted with the deck,
   * so one Z takes them all back, and committed with it. `reload` is the
   * reason the reload its edit causes carries; `kind` and `title` label the
   * ask in the panel. `subject` is a commit subject this server built (a
   * migration's), committed as given like the server's own path commits it:
   * cut to an agent's 72 characters, its version is what fell off. `before`
   * builds a closing sentence for the prompt from the commit that holds the
   * deck as it was, once the outstanding work is committed, for a job whose
   * checks compare against it (a migration's before and after renders).
   * `dirs` are folders outside the project the agent must read (a
   * migration's skill, where it is installed).
   *
   * `hold` makes it a fix held for review (#907): `{ start?, done(after) }`.
   * The agent edits the deck file as it always does (from `start`, a held
   * candidate it is adjusting, when given), with every reload held; when it
   * exits the file is put back exactly as it was, and what it wrote goes to
   * `done` instead of the history and git. Nothing is committed, before or
   * after. `done` answers what the `done` event carries for the review.
   */
  let agentStarting = false;
  async function runAgent(...args) {
    if (agentStarting || agentJob) return null;
    agentStarting = true;
    try { return await startAgent(...args); }
    finally { agentStarting = false; }
  }

  async function startAgent(prompt, name, message, slide, { files = [], reload = null, kind = null, title = null, subject: given = null, before: beforeSay = null, dirs = [], hold = null, explain = null } = {}) {
    // explain: a question, not an edit. The agent's read-only `ask` argv, the
    // prompt verbatim; no undo entry, no commit, no review. `explain.follow`
    // is the fix the panel offers once the answer is in.
    let cmd = explain ? agentAsk(name || agentPref, prompt) : agentCommand(name || agentPref, prompt, deckRel, { slide, dirs });
    if (!cmd) return null;
    const ask = {
      id: ++askSeq, agent: cmd.name, label: cmd.label, prompt,
      ...(cmd.model ? { model: cmd.model } : {}),
      ...(Number.isInteger(slide) && slide > 0 ? { slide } : {}),
      ...(kind ? { kind } : {}), ...(title ? { title } : {}),
      ...(explain ? { kind: 'explain', ...(explain.follow ? { follow: explain.follow } : {}) } : {}),
      startedAt: Date.now(), state: 'running',
    };
    agentAsks.push(ask);
    if (agentAsks.length > ASKS_KEPT) agentAsks.shift();
    const finish = (d) => Object.assign(ask, { state: 'done', finishedAt: Date.now() }, d);
    // Anything uncommitted at this moment is the PLAYER's work, not the
    // agent's. Sweeping it into its own commit first is what keeps the agent's
    // commit honest: otherwise a hand edit made just before pressing A lands
    // under the agent's message, and a history that misattributes authorship is
    // worse than one that only says "autosave".
    if (!hold && !explain && gitOn && shouldCommit(gitMode, { kind: 'bookend' })
        && await ownCommit(`decklight: save before ${cmd.name} edits ${basename(deckPath)}`, files)) {
      console.log('  git: committed your outstanding changes first');
    }
    if (beforeSay && gitOn) {
      const head = await cleanHead([deckPath, ...files]);
      if (head) {
        prompt = `${prompt} ${beforeSay(head)}`;
        ask.prompt = prompt;
        cmd = (explain ? agentAsk(cmd.name, prompt) : agentCommand(cmd.name, prompt, deckRel, { slide, dirs })) ?? cmd;
      }
    }
    // held: the deck as it really is, put back when the agent is done
    const kept = hold ? readDeck() : null;
    if (hold) {
      holding = true;
      if (typeof hold.start === 'string' && hold.start !== kept) writeFileAtomic(deckPath, hold.start);
    }
    /** The deck file as it was before a held run, again; no reload for the trip. */
    const putBack = () => {
      if (!hold) return;
      let now = null;
      try { now = readDeck(); } catch { /* gone: written back below */ }
      if (now !== kept) { quietWrite = kept; writeFileAtomic(deckPath, kept); }
      holding = false;
    };
    const leftBefore = new Set((await besideDeck()) ?? []);
    const before = readDeck();
    if (!hold && !explain) agentBase = { deck: before };
    const filesBefore = snapshotFiles(files);
    agentJob = { agent: cmd.name, label: cmd.label, ...(cmd.model ? { model: cmd.model } : {}), prompt, startedAt: ask.startedAt, id: ask.id, slide: ask.slide, ...(reload ? { reload } : {}) };
    broadcast('agent', { state: 'start', ...agentJob });
    console.log(`  agent: ${cmd.name}${cmd.model ? ` (${cmd.model})` : ''} ← "${prompt.slice(0, 80)}"`);
    const child = spawn(cmd.bin, cmd.args, { cwd: root, env: cmd.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const keep = (chunk) => { tail = (tail + chunk).slice(-4000); };
    // The clue the chip shows. An agent run used to be a timer and nothing
    // else — ten minutes of "is it stuck?" with no way to tell. claude's
    // stream-json narrates every tool call, so those become activity events
    // on the same SSE channel the start/done events already ride; any other
    // agent gets its last non-empty stdout line, throttled, which is what a
    // person watching the terminal would glance at anyway.
    let resultText = null;
    let lastSaid = 0;
    const say = (text) => {
      if (!text || !agentJob) return;
      agentJob.activity = text;   // /deck/ping carries it across a reload
      broadcast('agent', { state: 'activity', agent: cmd.name, text });
      console.log(`  agent: ${text}`);
    };
    // the stream's last line, if it ended without a newline: read at the end
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let flushStream = () => {};
    if (cmd.stream === 'claude-json') {
      let buf = '';
      const read = (line) => {
        const clue = claudeActivity(line);
        if (clue?.activity) say(clue.activity);
        else if (clue?.result != null) resultText = clue.result;
      };
      child.stdout.on('data', (chunk) => {
        buf += chunk;
        for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          read(line);
        }
      });
      flushStream = () => { if (buf.trim()) read(buf); buf = ''; };
      child.stderr.on('data', keep);
    } else {
      child.stdout.on('data', (chunk) => {
        keep(chunk);
        const now = Date.now();
        if (now - lastSaid < 800) return;
        const line = String(chunk).split('\n').map((l) => l.trim()).filter(Boolean).pop();
        if (line) { lastSaid = now; say(line.slice(0, 80)); }
      });
      child.stderr.on('data', keep);
    }
    const timeout = setTimeout(() => child.kill('SIGTERM'), 10 * 60 * 1000);
    // Stopped by the author: SIGTERM, which every agent CLI answers by
    // winding down, then SIGKILL for one that has not a few seconds later.
    // Whatever it had written by then stays, and Z takes it back like any edit.
    let stopped = false, hard = null;
    agentStop = () => {
      stopped = true;
      child.kill('SIGTERM');
      hard = setTimeout(() => child.kill('SIGKILL'), 5000);
    };
    child.on('error', (e) => {
      clearTimeout(timeout);
      clearTimeout(hard);
      putBack();
      hold?.done(null);
      try { knownDeck = readDeck(); } catch { /* gone: the watch says so */ }
      agentJob = null;
      agentBase = null;
      agentStop = null;
      finish({ ok: false, changed: false, error: String(e.message || e) });
      broadcast('agent', { state: 'done', id: ask.id, agent: cmd.name, ok: false, changed: false, error: String(e.message || e) });
    });
    // after its output, not at its exit: a result line still in the pipe
    // when the process went was a report lost (see afterOutput)
    async function completeAgent(code) {
      clearTimeout(timeout);
      clearTimeout(hard);
      agentStop = null;
      flushStream();
      const after = readDeck();
      // what the agent's edit is measured from, and undone back to: the run's
      // start, moved on past every write the author made meanwhile
      const base = agentBase?.deck ?? before;
      agentBase = null;
      const filesAfter = snapshotFiles(files);
      const filesChanged = Object.keys(filesBefore).some((p) => filesAfter[p] !== filesBefore[p]);
      const changed = !explain && (after !== base || filesChanged);
      // held for review: the deck goes back, the edit becomes the candidate
      putBack();
      const held = hold ? hold.done(changed ? after : null, { ok: code === 0 && !stopped }) : null;
      // the voice folders follow the slides the edit added, removed or moved
      // (#920), before the impact is read and the commit made
      const landed = explain ? null : !hold ? (changed && after !== base ? base : null)
        : (changed && !held && hold.start === undefined && after !== kept ? kept : null);
      let followed = null;
      if (landed !== null) {
        try { followed = followSlides(landed, after); } catch (e) { followed = { error: oneline(e) }; }
      }
      // what an undo entry carries beside the deck: its files, and the folders' steps back
      const also = (deck, files) => (files || followed?.voices
        ? { deck, ...(files ? { files } : {}), ...(followed?.voices ? { voices: followed.voices } : {}) }
        : deck);
      // a first run the review could not hold lands as it always did, never lost
      const agentSaid = { what: `${cmd.label ?? cmd.name}'s edit`, slide: null };
      if (hold && changed && !held && hold.start === undefined) { history.record(also(kept), agentSaid, after); writeDeck(after); }
      // Z takes the agent's edit back — with the files beside the deck it wrote, in the same step
      if (changed && !hold) history.record(also(base, filesChanged ? filesBefore : null), agentSaid, after);
      // the run has followed its own slides: the file watch's next look must not again
      try { knownDeck = readDeck(); } catch { /* gone: the watch says so */ }
      const voicesFollowed = followed?.said?.length ? followed.said.join('; ') : null;
      const voicesStuck = followed?.error ? `🎙 ${followed.error}` : null;
      for (const line of followed?.said ?? []) console.log(`  narration: ${line}`);
      if (voicesStuck) console.log(`  narration: ${followed.error}`);
      // One commit per completed agent edit, carrying the agent's own summary
      // — the boundary and the message both come from the work, not a clock.
      // A failed run or one that changed nothing commits nothing.
      if (!hold && !explain && gitOn && shouldCommit(gitMode, { kind: 'agent', ok: code === 0, changed })) {
        const subject = given ?? commitSubject(message ?? prompt, `decklight: ${cmd.name} edited ${basename(deckPath)}`);
        if (await commitFiles(subject, { also: [...alsoNow().also, ...files] })) { pendingAttr = null; console.log(`  git: committed "${subject}"`); }
      }
      // Did the edit orphan, stale, or reshape a recording? A track is
      // minutes of somebody's own voice, and a whole-deck rewrite can drop the
      // config that plays it or the notes it reads with nothing on screen to
      // say so — this is where before/after both exist, so it is where the
      // word is said. A warning, never a block: the file is already written,
      // Z takes it back, and the audio never left the disk.
      let recordingWarning = null;
      if (changed && !hold && !explain) {
        try {
          // the folders that followed are read where each take went, and as
          // they are now — which is already numbered like `after`
          const renumber = followed?.renumber ?? null;
          const back = (dir) => {
            const f = renumber?.get(String(dir).replace(/^\.\//, '').replace(/\/+$/, ''));
            return f ? (n) => { for (let k = 1; k <= n + 64; k++) if (f(k) === n) return k; return null; } : null;
          };
          const impact = recordingImpact(base, after, {
            dirsOf: configuredTrackDirs,
            recordedSlides: (dir) => {
              let now = [];
              try { now = slidesFromFiles(readdirSync(resolve(dirname(deckPath), dir))); } catch { return []; }
              const was = back(dir);
              return was ? now.map(was).filter((k) => k != null) : now;
            },
            renumber,
          });
          recordingWarning = impactWarning(impact);
        } catch { recordingWarning = null; }   // a warning that throws is worse than none
      }
      agentJob = null;
      // the agent's own words when the stream carried them — raw stream-json
      // stdout is a wall of JSON nobody should be shown
      // — from its start: a report leads with what it did (a migration's
      // renames and their counts), and the panel scrolls
      const said = reportText(resultText ?? (explain ? tail : tail.trim().split('\n').slice(-6).join('\n')));
      // Files the run created beside the deck and left there: never in the
      // commit (it names its paths), and said, so the author can delete them
      const left = ((await besideDeck()) ?? []).filter((f) => !leftBefore.has(f));
      if (left.length) console.log(`  agent: ${cmd.name} left ${left.join(', ')} beside the deck (not committed)`);
      finish({ ok: code === 0, changed, code, tail: said, ...(left.length ? { left } : {}), ...(stopped ? { stopped } : {}), ...(held ? { held: true } : {}), ...(voicesFollowed ? { voicesFollowed } : {}) });
      broadcast('agent', {
        state: 'done', id: ask.id, agent: cmd.name, ok: code === 0, changed, code, tail: said,
        ...(left.length ? { left } : {}),
        ...(stopped ? { stopped } : {}),
        ...(held ? { candidate: held } : {}),
        ...(recordingWarning ? { recordingWarning } : {}),
        ...(voicesFollowed ? { voicesFollowed } : {}),
        ...(voicesStuck ? { voicesStuck } : {}),
      });
      console.log(`  agent: ${cmd.name} ${stopped ? 'stopped' : `exited (${code})`} — deck ${!changed ? 'unchanged' : hold ? 'changed, held for review' : 'changed'}`);
      if (recordingWarning) console.log(`  ${recordingWarning}`);
    }
    afterOutput(child, (code) => {
      completeAgent(code).catch((error) => {
        agentJob = null;
        agentBase = null;
        agentStop = null;
        const message = oneline(error);
        finish({ ok: false, changed: false, error: message });
        broadcast('agent', { state: 'done', id: ask.id, agent: cmd.name, ok: false, changed: false, error: message });
        console.error('  agent completion failed: ' + message);
      });
    });
    return cmd;
  }

  // ── the session: what a deck asks on load, and how it ends ───────────────

  // ── the bridges, on this origin (#520) ───────────────────────────────────
  // A deck served here reaches its live voice at `/deck/tts` (and the sibling
  // routes the runtime derives from it) and its lip-sync at `/deck/lipsync/*` —
  // the deck's own origin, never a port it would have to spell (SPEC
  // NARRATION). The bridges are separate processes on their own ports
  // (`--tts-port`, `--lipsync-port`); these forward to them, body and
  // headers both ways, and answer 503 when the bridge is not there, which the
  // deck takes exactly as it takes no bridge at all.
  //
  // A bridge asks for a session token of its own on every route and answers no
  // web page (tools/bridge.mjs, SPEC PRESENTING_VOICE). The gate above has
  // already held this request to the deck's own page with this run's token, so
  // what goes on is a call from this server: no `Origin`, no cookie, no `?t=`,
  // and the BRIDGE's token. That is the one this run handed the bridges it
  // started, or, for a bridge another run started and this one reuses, the
  // one that bridge recorded under its port.
  const ttsPort = parsePort(opt('--tts-port', 8787)) ?? 8787;
  const lipsyncPort = parsePort(opt('--lipsync-port', 8789)) ?? 8789;
  const proxyTo = (port, name, rewritePath = (p) => p) => ({ req, res, url, body }) => new Promise((done) => {
    const { host: _host, origin: _origin, referer: _referer, cookie: _cookie, [SESSION_HEADER]: _token, ...headers } = req.headers;
    const query = new URLSearchParams(url.search);
    query.delete('t');
    const search = String(query) ? `?${query}` : '';
    const upstream = httpRequest({
      host: '127.0.0.1', port, method: req.method, path: rewritePath(url.pathname) + search,
      headers: { ...headers, host: `127.0.0.1:${port}`, [SESSION_HEADER]: readRunToken(port) ?? session },
    }, (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
      up.on('end', done);
    });
    upstream.on('error', (e) => {
      if (!res.headersSent) res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(`the ${name} bridge is not running on port ${port} (${e.code ?? e.message})`);
      done();
    });
    // every proxied route is dispatched before the body is read, so the
    // request streams through — audio for the lip-sync bridge included
    if (body !== undefined) upstream.end(body); else req.pipe(upstream);
  });
  // both bridges serve their routes at their own roots; on the deck's origin
  // they sit under /deck/, and the prefix comes off on the way through
  const ttsProxy = proxyTo(ttsPort, 'voice', (p) => p.slice('/deck'.length));
  const lipsyncProxy = proxyTo(lipsyncPort, 'lip-sync', (p) => p.slice('/deck/lipsync'.length));

  // ── the lock (PRESENTING) ─────────────────────────────────────────────────
  // Editing is on from the moment write mode answers; the lock is the one
  // switch that turns changes off, to avoid making one by mistake, and back
  // on. It lives here, not in a page, so every tab and the agent see the
  // same state: locked, every POST to /deck/edit/* but this one answers 423,
  // the ping says so, and the channel tells every open page. No-trust mode
  // has no lock to turn: the write family refuses there anyway.
  let locked = false;
  function lockRoute({ body, json }) {
    const { locked: want } = JSON.parse(body || '{}');
    if (typeof want !== 'boolean') return json(400, { ok: false, error: 'locked is true or false' });
    if (want !== locked) {
      locked = want;
      console.log(locked ? '  deck locked — nothing is written until it is unlocked' : '  deck unlocked');
      broadcast('lock', { locked });
    }
    return json(200, { ok: true, locked });
  }
  function shutdownRoute({ res }) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    // same shutdown a Ctrl-C takes — final autocommit, then actually exit —
    // once the response has cleared the socket, so the asker sees it land
    res.once('finish', stopServer);
    return;
  }

  function undoRedoRoute({ url, json }) {
    const dir = url.pathname.endsWith('undo') ? 'undo' : 'redo';
    const cur = readDeck();
    followOutside(cur);
    if (knownDeck !== cur || !history.matches(dir, cur)) {
      return json(409, { ok: false, error: 'the deck changed on disk; wait for it to reload and try again', ...history.counts() });
    }
    // what this step takes back, read before it moves: the page says it and goes there
    const said = history.next(dir);
    // an entry that wrote files beside the deck is answered by those files as they are now
    // …and one that renumbered voice folders (#916) by its steps, planned
    // against the folders as they are now: a take recorded since is carried
    // along, not written over, and redo gets the steps that undo this
    const deckDir = dirname(deckPath);
    let plans = null;
    const content = history[dir]((e) => {
      if (typeof e === 'string') return cur;
      plans = e.voices ? e.voices.map((step) => planFolder(deckDir, step)) : null;
      return {
        deck: cur,
        files: snapshotFiles(Object.keys(e.files ?? {})),
        ...(plans ? { voices: plans.map((p) => p.inverse) } : {}),
      };
    }, (content) => {
      if (readDeck() !== cur) {
        throw Object.assign(new Error('the deck changed on disk; wait for it to reload and try again'), { status: 409 });
      }
      if (typeof content !== 'string') {
        for (const [p, text] of Object.entries(content.files ?? {})) writeFileAtomic(p, text);
        if (plans) {
          // a file in the way is set aside in the folder's .trash/, never written over
          try {
            const { moved, setAside } = applyPlans(deckDir, plans.filter(planMoves), { aside: true });
            if (moved) console.log(`  ${dir}: ${moved} recording file${moved === 1 ? '' : 's'} moved with the slides`);
            for (const p of setAside) console.log(`  ${dir}: ${p} was in the way, set aside rather than overwritten`);
          } catch (e) { console.log(`  ${dir}: the voice folders could not follow — ${oneline(e)}; they are as they were`); }
        }
      }
      writeDeck(typeof content === 'string' ? content : content.deck);
    });
    if (content === null) return json(409, { ok: false, error: 'nothing to ' + dir, ...history.counts() });
    console.log(`  ${dir} → ${JSON.stringify(history.counts())}${said?.what ? ` — ${said.what}${said.slide ? ` on slide ${said.slide}` : ''}` : ''}`);
    return json(200, { ok: true, ...history.counts(), ...(said ? { what: said.what, slide: said.slide } : {}) });
  }

  // ── review comments (SPEC REVIEW) ─────────────────────────────
  // The author's side of `decklight <deck> --no-trust`. The same file, the same
  // append-only rule: this server may add a line (a resolve, a move) and
  // may not rewrite one, because `merge=union` is what keeps two reviewers
  // from conflicting and an edit in place is what would break it.
  // What reviews are waiting on the remote — the M overlay's incoming
  // section. This one is a fetch the author DID ask for: it runs behind
  // the keypress that just opened the overlay, on demand and nowhere else.
  // The 60s cache is what keeps a nervous author tapping M from turning
  // one gesture into a fetch storm; the off switches still win outright.
  async function reviewIncomingRoute({ json }) {
    // ci: false — this fetch is ASKED FOR, behind the keypress that
    // opened the overlay; only the explicit switches silence it.
    const skipped = reviewCheckSuppressed({ args, ci: false });
    if (skipped) return json(200, { ok: true, state: 'suppressed', reason: skipped, reviews: [] });
    if (!incomingCache || Date.now() - incomingCache.at > 60_000) {
      const r = await gitQueue.run(() => reviewsWaiting(deckPath));
      incomingCache = { at: Date.now(), r };
    }
    return json(200, { ok: true, ...incomingCache.r });
  }

  // Point the deck at a track the recorder just wrote. The one manual step
  // in a flow that is otherwise a key and an arrow — and this server
  // already owns the file, so it can take that step too.
  async function reviewAtRoute({ url, json }) {
    // The orphan's context: what the slide SAID when the comment was
    // written — `comments --at`, served, so the overlay can put the dead
    // slide's prose under the objection that was about it. Read-only, all
    // local (the commit is already in this clone or the answer is "not
    // here"), and gated exactly as the CLI gates it.
    const id = url.searchParams.get('id') ?? '';
    if (!/^[a-z0-9]{1,12}$/.test(id)) return json(400, { ok: false, error: 'bad comment id' });
    const store = reviewPathFor(deckPath);
    if (!existsSync(store)) return json(404, { ok: false, error: 'no comments here' });
    const c = foldReview(parseReview(readFileSync(store, 'utf8')).records).find((x) => x.id === id);
    if (!c) return json(404, { ok: false, error: `no comment [${id}]` });
    if (!c.deck) return json(200, { ok: true, known: false, why: 'written outside a repository — there is no earlier version to show' });
    if (!gitOn || !isCommitHash(c.deck)) {
      return json(200, { ok: true, known: false, why: `this clone does not have ${c.deck}` });
    }
    try {
      const thenHtml = await gitQueue.run(async () => {
        let hash;
        try { hash = await gitAsync(['rev-parse', '--verify', '--quiet', '--end-of-options', c.deck + '^{commit}'], root); }
        catch (error) { if (error.code === 1 && !error.stderr) return null; throw error; }
        return gitAsync(['show', '--end-of-options', hash + ':./' + deckRel], root, { raw: true });
      });
      if (thenHtml === null) return json(200, { ok: true, known: false, why: 'this clone does not have ' + c.deck });
      const wasAt = indexDeckFile(thenHtml)[(c.slide ?? 0) - 1] ?? null;
      return json(200, {
        ok: true,
        known: true,
        deck: c.deck,
        slide: c.slide ?? null,
        title: wasAt?.title ?? null,
        text: slideTextOf(thenHtml, c.slide) || '',
      });
    } catch (e) { return json(500, { ok: false, error: oneline(e) }); }
  }

  // ── the engine wizard (ENGINES#WIZARD) ─────────────────────────────
  // The schema the player renders. Validated on the way OUT as well as on
  // the way in: a catalog is a file someone else wrote, and handing the
  // renderer a schema core has not vetted is how "core renders, a plugin
  // declares" becomes "core renders whatever a plugin sent".
  async function wizardSchemaRoute({ url, json }) {
    const engine = url.searchParams.get('engine') ?? '';
    const hit = await wizardEntry(engine);
    if (!hit) return json(404, { ok: false, error: `no wizard declared for "${engine}"` });
    try {
      const schema = validateSchema(hit.entry.wizard);
      // Provenance rides BESIDE the schema, never inside it (#232): `from`
      // is the registry's name for the entry and the sentence pair is
      // derived here from the vetted schema, so the card can say who is
      // asking and where the answer goes in words the plugin did not write.
      return json(200, { ok: true, schema, from: hit.qualified, provenance: provenance(schema, hit.qualified) });
    } catch (e) {
      return json(400, { ok: false, error: `${engine} declares a wizard core cannot render: ${e.message}` });
    }
  }

  // Author-mode only, and that is structural rather than checked: this
  // server answers loopback alone, and `--no-trust` registers nothing like
  // these at all. A credential prompt in a deck you were emailed has
  // nowhere to post.
  async function wizardConfigureRoute({ body, json }) {
    const { engine, answers } = JSON.parse(body || '{}');
    if (typeof engine !== 'string') return json(400, { ok: false, error: 'which engine?' });
    // "No such engine" is a third answer, not one of the two failures. It is
    // not an outage to wait out and not a refusal by a provider — it is a
    // marketplace that was never added, and the fix is named.
    if (!(await wizardEntry(engine))) {
      return json(404, { ok: false, state: 'unknown',
        error: `no engine named "${engine}" declares a wizard in any registered marketplace — try: decklight marketplace add <owner/repo>` });
    }
    const r = await configureEngine(engine, answers, {
      fetchSchema: wizardSchemaFor,
      validateAnswers: wizardValidate,
    });
    if (r.state !== CONFIGURED) {
      // The three failures stay three: 503 for "could not reach", 400 for
      // "that was refused", and 412 for "this machine is missing something"
      // (ENGINES#LIPSYNC). A presenter whose key is wrong must not be told
      // to check their network, and one who is missing rhubarb must not be
      // told to check their key — the status code says which it is too.
      const code = r.state === UNREACHABLE ? 503 : r.state === PREREQUISITE ? 412 : 400;
      return json(code, { ok: false, state: r.state, error: r.reason, ...(r.unmet ? { unmet: r.unmet } : {}) });
    }
    // Redacted on the way out, always — the response is the one place a key
    // could leak back into a page, a devtools log, or a screen recording.
    console.log(`  wizard: ${engine} configured (${r.file} — ${r.protection.label})`);
    // A key that could not be restricted is worth an extra line, at the
    // moment it is stored rather than in a doc nobody reads (#308): what
    // decklight says about a credential and what is true of it on disk
    // have to be the same sentence.
    if (r.protection.state !== 'private') {
      console.log(`  wizard: decklight could NOT restrict that file to your account — ${r.protection.label}`);
      if (r.protection.why) console.log(`          the system said: ${r.protection.why}`);
    }
    return json(200, { ok: true, state: r.state, engine, stored: r.stored, protection: r.protection.label });
  }

  function wizardForgetRoute({ body, json }) {
    const { engine } = JSON.parse(body || '{}');
    if (typeof engine !== 'string') return json(400, { ok: false, error: 'which engine?' });
    const had = forgetCredentials(engine);
    console.log(`  wizard: ${engine} ${had ? 'forgotten' : 'was not configured'}`);
    return json(200, { ok: true, forgotten: had });
  }

  // ── the recorder's offline recordings — V → Save with the deck, or your voice (PRESENTING) ───────────────────────────────
  // The player used to hand every stitched slide to the browser's DOWNLOAD
  // path, which is why a deck's voice arrived as thirty slide-NN.wav in
  // whatever folder the OS calls Downloads — never the deck's, and on
  // Windows not even near it. `bundle` only ever looks NEXT TO THE DECK, so
  // the recording was finished and in the wrong place, and the last step
  // was moving files by hand. In write mode the server that already owns
  // the deck file writes them itself.
  //
  // Ahead of the shared body read below because this body is BINARY and
  // megabytes of it: a slide of speech is ~48 kB a second, so the string
  // concat and its 1 MB ceiling would both be wrong.
  /** A track folder named by a request, inside the served root; null for one that is not. */
  function trackDir(want) {
    const bad = want.length > 200 || /^[/\\]/.test(want) || /^[a-zA-Z]:/.test(want)
      || want.split(/[/\\]/).includes('..');
    const dir = bad ? null : resolve(deckPath, '..', want);
    return dir && (dir.startsWith(root + sep) || dir === root) ? dir : null;
  }
  async function recordRoute({ req, url, json }) {
    const slide = Number(url.searchParams.get('slide'));
    const kind = url.searchParams.get('kind');
    if (!Number.isInteger(slide) || slide < 1 || slide > 9999) return json(400, { ok: false, error: 'bad slide' });
    if (!['wav', 'visemes', 'manifest', 'voice', 'face', 'face-join', 'synth-beat'].includes(kind)) return json(400, { ok: false, error: 'bad kind' });
    // `seg` is the per-⟨CLICK⟩ file number — the audio that lets a recording
    // step the builds (slide-NN-KK.wav) and the viseme timeline cut to
    // match it (slide-NN-KK.visemes.json). Absent means the whole slide.
    // Bounded and integral like `slide`, and for the same reason: it is
    // half of a filename this server builds, and the only defence that
    // survives someone deciding the name should be more flexible one day.
    const segRaw = url.searchParams.get('seg');
    const seg = segRaw == null ? null : Number(segRaw);
    if (seg !== null && (!Number.isInteger(seg) || seg < 1 || seg > 999)) {
      return json(400, { ok: false, error: 'bad seg' });
    }
    // The player names the FOLDER (its own `narration.files`, so a recorded
    // set lands where that deck already plays from) and nothing else: the
    // file name is built here, so no request can choose one. The folder is
    // contained to the served root by the same rule staticFiles reads by —
    // and `..`, absolute paths and Windows drive letters are refused before
    // it, because `resolve` would happily swallow all three.
    const want = url.searchParams.get('dir') || 'voiceover';
    const dir = trackDir(want);
    if (!dir) return json(400, { ok: false, error: 'the recording folder must sit inside the deck\'s own directory' });
    const stem = `slide-${String(slide).padStart(2, '0')}`
      + (seg === null ? '' : `-${String(seg).padStart(2, '0')}`);
    const name = `${stem}.${kind === 'wav' ? 'wav' : kind === 'face' ? 'mp4' : 'visemes.json'}`;
    // Your face, filmed with the beat (PRESENTING, the your-voice recorder):
    // made into a clip exactly as long as the beat's WAV, which is uploaded
    // first, so the face cannot drift from the voice across a slide
    // (tools/face-clip.mjs). Then `face-join` makes the slide's clip from its
    // beats', the way the runtime stitches the whole-slide WAV from them. A
    // beat with no clip (recorded before the camera was on) cannot be joined:
    // the slide's old clip is taken away rather than left to play over audio
    // it was not filmed with, and the answer names what is missing.
    if (kind === 'face-join') {
      const segs = String(url.searchParams.get('segs') ?? '').split(',').filter(Boolean).map(Number);
      if (!segs.length || segs.some((k) => !Number.isInteger(k) || k < 1 || k > 999)) return json(400, { ok: false, error: 'bad segs' });
      const nn = String(slide).padStart(2, '0');
      const parts = segs.map((k) => resolve(dir, `slide-${nn}-${String(k).padStart(2, '0')}.mp4`));
      const missing = segs.filter((_, i) => !existsSync(parts[i]));
      const out = resolve(dir, `slide-${nn}.mp4`);
      if (missing.length) {
        rmSync(out, { force: true });
        return json(200, { ok: false, dir: want, missing });
      }
      const { joinFaceClips, hasFfmpeg } = await import('../tools/face-clip.mjs');
      if (!(await hasFfmpeg())) return json(501, { ok: false, error: 'the face needs ffmpeg to be saved: install it (brew install ffmpeg / apt install ffmpeg)' });
      try { await joinFaceClips({ parts, out }); } catch (e) { rmSync(out, { force: true }); return json(500, { ok: false, error: oneline(e) }); }
      console.log(`  filmed ${want}/slide-${nn}.mp4 (${segs.length} beat${segs.length === 1 ? '' : 's'})`);
      return json(200, { ok: true, dir: want, file: `slide-${nn}.mp4` });
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 64e6) return json(413, { ok: false, error: 'recording too large' });
      chunks.push(chunk);
    }
    // The take's manifest (#535), so a folder the deck recorded is a track
    // `decklight video` renders from, the export offers and the picker
    // refreshes into — the shape tools/voiceover.mjs writes, hashed the same
    // way. The runtime says WHICH slides it recorded and their beat numbers;
    // the notes each hash covers are read from the deck file here, the way
    // voiceover and video read them, so the three can never disagree on the
    // text. Written after every slide, so an aborted take is a valid partial.
    if (kind === 'synth-beat') {
      try {
        const { replaceNarrationBeat } = await import('../tools/replace-narration-beat.mjs');
        const result = replaceNarrationBeat(dir, readDeck(), slide, seg, JSON.parse(Buffer.concat(chunks).toString('utf8')));
        return json(200, { ok: true, ...result });
      } catch (e) { return json(400, { ok: false, error: oneline(e) }); }
    }
    if (kind === 'manifest' || kind === 'voice') {
      if (size > 1e6) return json(413, { ok: false, error: 'manifest too large' });
      let req2;
      try { req2 = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return json(400, { ok: false, error: 'the manifest is not JSON' }); }
      const str = (v, max = 120) => (typeof v === 'string' && v.length <= max && /^[\w .:+()'-]*$/.test(v) ? v : null);
      const voiceField = (v) => (typeof v === 'string' && v.length <= 500 && v.trim() && !/[\u0000-\u001f\u007f]/.test(v) ? v : null);
      const identity = { voice: voiceField(req2.voice), voiceId: voiceField(req2.voiceId) };
      const file = resolve(dir, 'manifest.json');
      const { recorderManifest, withTrackVoice, slideTexts, slideBeats } = await import('../tools/narration-manifest.mjs');
      let prev = null;
      try { prev = JSON.parse(readFileSync(file, 'utf8')); } catch { /* first take here */ }
      if (kind === 'voice') {
        if (!identity.voice || !identity.voiceId) return json(400, { ok: false, error: 'choose a voice from the engine’s roster' });
        if (!Array.isArray(prev?.slides) || !prev.engine || prev.engine !== req2.engine || prev.voice || prev.voiceId) {
          return json(409, { ok: false, error: 'the track has changed — reopen the voice panel' });
        }
        writeFileAtomic(file, JSON.stringify(withTrackVoice(prev, identity), null, 2) + '\n');
        return json(200, { ok: true, ...identity });
      }
      // `mine`: your own voice (#850), which no engine voiced. Its manifest
      // carries the beats as you read them, so a moved ⟨CLICK⟩ can be told
      // from changed words, and the notes hash `decklight video` checks.
      const mine = req2.mine === true;
      const header = mine ? { engine: null, model: null, voice: null, style: null }
        : { engine: str(req2.engine, 40), model: str(req2.model), ...identity, style: typeof req2.style === 'string' && req2.style.length <= 400 ? req2.style : null };
      if (!mine && !header.engine) return json(400, { ok: false, error: 'the manifest names no engine' });
      const from = Number(req2.range?.[0]), to = Number(req2.range?.[1]);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > 9999) return json(400, { ok: false, error: 'bad range' });
      const recorded = {};
      for (const [k, v] of Object.entries(req2.slides ?? {})) {
        const n = Number(k);
        if (!Number.isInteger(n) || n < from || n > to) continue;
        recorded[n] = { segments: Array.isArray(v?.segments) ? v.segments.map(Number) : [], ...(v?.face === true ? { face: true } : {}) };
      }
      if (!mine && Array.isArray(prev?.slides) && prev.engine === header.engine && header.voice
        && (prev.voiceId ? prev.voiceId === header.voiceId : prev.voice === header.voice
          || (req2.revoice === true && prev.voice === req2.previousVoice))) {
        prev = withTrackVoice(prev, identity);
        if (prev.format) header.format = prev.format;
        if (req2.revoice === true) {
          header.model = prev.model;
          header.style = prev.style;
        }
      }
      // A folder of your voice recorded before it had a manifest: its other
      // slides are on disk, and a manifest naming only this one would hide
      // them from `decklight video`, which trusts a manifest over the files.
      // They are kept as found, with no record of what was read: unknown.
      if (!Array.isArray(prev?.slides) && mine) {
        const { folderNarration } = await import('../tools/video.mjs');
        prev = folderNarration(dir);
      }
      const deckNow = readDeck();
      const manifest = recorderManifest({
        prev: Array.isArray(prev?.slides) ? prev : null, header, texts: slideTexts(deckNow), range: { from, to }, recorded,
        ...(mine ? { recorder: 'mic', beats: slideBeats(deckNow) } : {}),
      });
      if (!mine) {
        const beats = slideBeats(deckNow);
        for (const n of Object.keys(recorded)) {
          const entry = manifest.slides[n - 1];
          if (entry?.segments?.length > 1 && entry.segments.length === beats[n - 1]?.length) entry.synthBeats = beats[n - 1];
        }
      }
      // A slide recorded again without the camera (or whose beats could not
      // all be filmed): its clips show a face saying what was said before.
      // A beat's clip is only ever filmed, so it goes; the slide's goes when
      // the manifest said it was filmed, never one `decklight lipsync` made.
      if (mine) {
        let names = [];
        try { names = readdirSync(dir); } catch { /* no folder, nothing filmed */ }
        for (const n of Object.keys(recorded)) {
          if (recorded[n].face) continue;
          const nn = String(n).padStart(2, '0');
          const filmed = !!prev?.slides?.[n - 1]?.face;
          for (const f of names) {
            if (new RegExp(`^slide-${nn}-\\d+\\.mp4$`).test(f) || (filmed && f === `slide-${nn}.mp4`)) rmSync(resolve(dir, f), { force: true });
          }
        }
      }
      try {
        mkdirSync(dir, { recursive: true });
        writeFileAtomic(file, JSON.stringify(manifest, null, 2) + '\n');
        // the script beside each file, as voiceover writes it — `--reuse-text` reads it back
        const texts = slideTexts(readDeck());
        for (const n of Object.keys(recorded)) writeFileSync(resolve(dir, `slide-${String(n).padStart(2, '0')}.txt`), texts[n - 1] ?? '');
      } catch (e) { return json(500, { ok: false, error: oneline(e) }); }
      return json(200, { ok: true, dir: want, file: 'manifest.json', slides: manifest.slides.filter(Boolean).length });
    }
    if (kind === 'face') {
      const { writeFaceClip, hasFfmpeg } = await import('../tools/face-clip.mjs');
      if (!(await hasFfmpeg())) return json(501, { ok: false, error: 'the face needs ffmpeg to be saved: install it (brew install ffmpeg / apt install ffmpeg)' });
      try {
        mkdirSync(dir, { recursive: true });
        await writeFaceClip({ bytes: Buffer.concat(chunks), out: resolve(dir, name), wav: resolve(dir, `${stem}.wav`) });
      } catch (e) { rmSync(resolve(dir, name), { force: true }); return json(500, { ok: false, error: oneline(e) }); }
      console.log(`  filmed ${want}/${name} (${Math.round(size / 1024)} kB)`);
      return json(200, { ok: true, dir: want, file: name });
    }
    let body = Buffer.concat(chunks);
    // Lip-sync and its audio are one recording (#1244). A sidecar is stamped
    // with the hash of the WAV it was cut from (uploaded just before it), so
    // a reader can tell it from one another take left behind…
    if (kind === 'visemes') {
      try {
        const tl = JSON.parse(body.toString('utf8'));
        const wav = resolve(dir, `${stem}.wav`);
        if (tl && typeof tl === 'object' && existsSync(wav)) {
          const { audioStamp } = await import('../tools/viseme-match.mjs');
          body = Buffer.from(JSON.stringify({ ...tl, audio: audioStamp(readFileSync(wav)) }));
        }
      } catch { /* not JSON: written as sent, and the export will say so */ }
    }
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(resolve(dir, name), body);
      // …and new audio takes the old sidecar away with it: when no new one
      // follows (the bridge was down), the character falls back to the voice's
      // loudness and the export remakes it, instead of mouthing the last take.
      if (kind === 'wav') rmSync(resolve(dir, `${stem}.visemes.json`), { force: true });
    } catch (e) { return json(500, { ok: false, error: oneline(e) }); }
    console.log(`  recorded ${want}/${name} (${Math.round(size / 1024)} kB)`);
    return json(200, { ok: true, dir: want, file: name });
  }

  // Lip-sync that follows the audio (#1244, SPEC CHARACTER). A track's
  // sidecars are checked against its audio (tools/lipsync-auto.mjs) for the
  // voice card, and remade here in the background — Rhubarb takes minutes on
  // a long slide — after the deck generated a recording the bridge could not
  // cut lip-sync for, or when the card's "Update lip-sync" asks. One job per
  // folder; its progress is in the tracks answer, which the deck polls.
  const lipsyncJobs = new Map();   // track dir, as the deck names it → { total, done, made, error, running }
  async function lipsyncRoute({ url, json }) {
    const want = url.searchParams.get('dir') || 'voiceover';
    const dir = trackDir(want);
    if (!dir) return json(400, { ok: false, error: 'the track folder must sit inside the deck\'s own directory' });
    const key = want.split(/[/\\]/).filter(Boolean).join('/');
    const running = lipsyncJobs.get(key);
    if (running?.running) return json(200, { ok: true, ...running });
    const { lipsyncStatus, makeLipsync, haveRhubarb } = await import('../tools/lipsync-auto.mjs');
    const stems = lipsyncStatus(dir).stale.map((st) => st.stem);
    if (!stems.length) {
      lipsyncJobs.delete(key);
      return json(200, { ok: true, total: 0, done: 0, made: 0, error: null, running: false });
    }
    // without Rhubarb the files are read from the voice (tools/lipsync.mjs), and the job says which
    const rhubarb = haveRhubarb();
    const job = { total: stems.length, done: 0, made: 0, error: null, running: true, ...(rhubarb ? {} : { fromVoice: true }) };
    lipsyncJobs.set(key, job);
    console.log(`  lip-sync: cutting ${stems.length} file${stems.length === 1 ? '' : 's'} in ${key}/${rhubarb ? ' with Rhubarb' : ', read from the voice'}…`);
    makeLipsync(dir, stems, {
      log: (line) => {
        console.log(line);
        const m = /\[(\d+)\/\d+\]/.exec(line);
        if (m) job.done = Math.max(job.done, Number(m[1]));
      },
    }).then((r) => {
      Object.assign(job, { running: false, made: r.made, error: r.why, done: r.ok ? job.total : job.done });
      console.log(r.ok ? `  lip-sync: ${r.made} file${r.made === 1 ? '' : 's'} made in ${key}/`
        : `  lip-sync: not made in ${key}/ — ${r.why}`);
    });
    return json(200, { ok: true, ...job });
  }

  /**
   * A track's lip-sync, for the voice card: of the files the 2D character
   * plays, how many have a sidecar that is missing or another recording's,
   * the first reason, and the job remaking them, if there is one.
   */
  function lipsyncOf(lips, rel) {
    const key = rel.split(/[/\\]/).filter(Boolean).join('/');
    const { stems, stale } = lips.lipsyncStatus(resolve(deckPath, '..', rel));
    const job = lipsyncJobs.get(key);
    return {
      of: stems.length,
      stale: stale.length,
      why: stale[0] ? `${stale[0].stem}: ${stale[0].why}` : null,
      ...(job ? { job: { ...job } } : {}),
    };
  }

  // What tracks already sit next to this deck. The runtime cannot see the
  // filesystem — which is why `segments: true` is opt-in at all — so it
  // cannot know that `voices/rachel` is taken before proposing it. One
  // question, asked when a recorder opens.
  async function tracksRoute({ url, json }) {
    const root2 = resolve(deckPath, '..');
    const seen = [];
    const deck = readDeck();
    // the deck says which character it plays (a viewer may have switched it
    // from what the file configures); only a 2D one mouths a sidecar
    const lips = url?.searchParams?.get('character') === 'viseme'
      ? await import('../tools/lipsync-auto.mjs') : null;
    const texts = slideTexts(deck);
    const prior = priorSlideTexts(deck);
    // the deck in another language beside this one has its own tracks
    // (PRESENTING_VOICE): a folder the deck's config names is always its own
    const family = deckFamily(deckPath);
    const named = new Set(configuredTrackDirs(deck).map((d) => d.replace(/^\.\//, '').replace(/\/+$/, '')));
    const mineToList = (rel) => {
      const key = rel.split(sep).join('/');
      return named.has(key) || ownsTrack(family, key, readManifest(resolve(root2, rel)));
    };
    const look = (rel) => {
      let entries;
      try { entries = readdirSync(resolve(root2, rel), { withFileTypes: true }); } catch { return; }
      const wav = entries.filter((e) => e.isFile() && /^slide-\d+(-\d+)?\.(wav|m4a|mp3)$/.test(e.name));
      if (wav.length && mineToList(rel)) {
        let engine = null; let voice = null; let voiceId = null; let model = null; let style = null; let manifest = false; let stale = 0; let mine = false;
        let drift = [];
        let realign = null;
        let faces = [];
        let faceKey, faceZoom, faceCrop, faceSpill;
        try {
          const m = JSON.parse(readFileSync(resolve(root2, rel, 'manifest.json'), 'utf8'));
          faceKey = m.faceKey; faceZoom = m.faceZoom; faceCrop = m.faceCrop; faceSpill = m.faceSpill;
          engine = m.engine ?? null; voice = m.voice ?? null; voiceId = m.voiceId ?? null; manifest = true; mine = m.recorder === 'mic';
          // …and the rest of who voiced it, so the V panel re-voices a
          // synthesized track as itself rather than as the live voice (#919)
          model = m.model ?? null; style = m.style ?? null;
          // how many of its slides were voiced from other notes than the deck
          // has now — the export card marks the track with it (#536)
          if (Array.isArray(m.slides)) {
            stale = staleSlides(m, texts, null, prior).stale.length;
            // …and which, and how (#850): the V panel and narrate --check
            // say "the [click] moved" rather than only "different notes"
            drift = trackDrift(m, deck).drift;
            // …and whether those recordings are only in the wrong place (#916):
            // the deck was reordered outside the slide ops, and each one's
            // stored words say which slide it belongs to now
            realign = realignMoves(m, deck, { scripts: trackScripts(resolve(root2, rel)) });
            // …and which slides were filmed with your face (FACE_LAYOUT), so
            // the panel offers to place it only where there is one
            faces = m.slides.map((e, i) => (e?.face === true ? i + 1 : null)).filter(Boolean);
            if (faces.length) mine = true;
          }
        } catch { /* a folder recorded by hand has no manifest, and needs none */ }
        seen.push({
          dir: rel.split(sep).join('/'),
          files: wav.length,
          // the beats are what let a track pace the builds, so whether it
          // has them is the one fact worth reporting beside the count
          segments: wav.some((e) => /^slide-\d+-\d+\./.test(e.name)),
          // …and which slides have a whole-slide file: the recorder's plan
          // card lists every slide as recorded, missing or out of step
          slides: wav.map((e) => /^slide-(\d+)\.(wav|m4a|mp3)$/.exec(e.name)).filter(Boolean)
            .map((m) => Number(m[1])).sort((a, b) => a - b),
          ext: (wav[0].name.split('.').pop()),
          engine,
          voice,
          voiceId,
          model,
          style,
          manifest,
          mine,
          drift,
          faces,
          ...(faceKey ? { faceKey } : {}), ...(faceZoom ? { faceZoom } : {}), faceCrop, faceSpill,
          // the clips with no viseme sidecar beside them: what the drawn
          // character needs made before a video can have it (the export card says so)
          nolips: wav.filter((e) => !entries.some((x) => x.name === e.name.replace(/\.[^.]+$/, '.visemes.json'))).length,
          ...(realign?.moves.length ? { realign: { moves: realign.moves, said: realign.said } } : {}),
          // what `decklight video` can render from: a manifest, or a
          // whole-slide file to read off the disk, which is what your own
          // voice leaves (folderNarration). Beats alone render nothing.
          renders: manifest || wav.some((e) => /^slide-\d+\./.test(e.name)),
          stale,
          // …and whether the 2D character's lip-sync is this audio's (#1244)
          ...(lips ? { lipsync: lipsyncOf(lips, rel) } : {}),
        });
      }
      return entries;
    };
    for (const e of look('.') ?? []) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
      const kids = look(e.name) ?? [];
      // one more level, because the convention is voices/<voice>
      for (const k of kids) {
        if (k.isDirectory() && !k.name.startsWith('.')) look(`${e.name}${sep}${k.name}`);
      }
    }
    // and whether the character's lip-sync can be made here, which a video
    // export with the character does before its render (PRESENTING_OUTPUT)
    // …and where a new take goes: `voices`, or `voices-fr` for the French of a deck
    return json(200, { ok: true, tracks: seen, root: tracksRoot(family), visemes: visemesWhyNot() });
  }

  /**
   * `POST /deck/edit/narration/realign` — `{ dir }`: move a track's recordings
   * back onto the slides they were recorded from (#916), after a reorder this
   * server did not make (an agent, an editor, a hand-pasted section). The
   * moves are worked out here, from the manifest and the deck as they are
   * now, never taken from the page. One undo entry, the deck unchanged in
   * it, so Z puts the folder back. A rename that would overwrite a file
   * outside the plan refuses the whole realign and says which.
   */
  function realignRoute({ body, json }) {
    const { dir: want } = JSON.parse(body || '{}');
    if (typeof want !== 'string' || !want.trim() || want.length > 200 || /^[/\\]/.test(want)
        || /^[a-zA-Z]:/.test(want) || want.split(/[/\\]/).includes('..')) {
      return json(400, { ok: false, error: 'bad narration folder' });
    }
    const deckDir = dirname(deckPath);
    const rel = want.trim().replace(/^\.\//, '').replace(/\/+$/, '');
    if (!voiceFolders(deckPath, configuredTrackDirs(readDeck())).includes(rel)) {
      return json(404, { ok: false, error: `${rel}/ is not one of this deck's voice folders` });
    }
    let m = null;
    try { m = JSON.parse(readFileSync(resolve(deckDir, rel, 'manifest.json'), 'utf8')); } catch { /* said below */ }
    if (!Array.isArray(m?.slides)) return json(409, { ok: false, error: `${rel}/ has no manifest — nothing records which slide each take was read from` });
    const cur = readDeck();
    const { moves, said } = realignMoves(m, cur, { scripts: trackScripts(resolve(deckDir, rel)) });
    if (!moves.length) return json(200, { ok: true, moved: 0, said: 'every recording is already on its slide', ...history.counts() });
    const plan = planFolder(deckDir, { dir: rel, pairs: moves });
    if (plan.conflicts.length) return json(409, { ok: false, error: `${plan.conflicts[0]} — nothing was moved` });
    if (!planMoves(plan)) return json(200, { ok: true, moved: 0, said: 'every recording is already on its slide', ...history.counts() });
    // the folder first, the undo entry once it has moved: a failed move is put back, and leaves nothing to undo
    try { applyPlans(deckDir, [plan]); } catch (e) { return json(409, { ok: false, error: oneline(e), ...history.counts() }); }
    history.record({ deck: cur, voices: [plan.inverse] });
    console.log(`  narration: ${rel}/ realigned — ${said}`);
    return json(200, { ok: true, moved: moves.filter(([, t]) => t !== null).length, said, ...history.counts() });
  }

  /**
   * `POST /deck/edit/narration/delete` — `{ dir, dry }`: delete a recorded
   * voice. The deck stops listing its folder (one edit, which Z takes back,
   * though only the listing comes back) and the folder goes from the disk
   * with everything in it: the takes, their beats, the footage, the
   * manifest, the lip-sync files. Only one of this deck's own voice folders
   * can go, never the deck's folder or one holding another deck. `dry`
   * answers what would go, `{ files, bytes }`, and touches nothing.
   */
  function deleteVoiceRoute({ body, json }) {
    const { dir: want, dry } = JSON.parse(body || '{}');
    if (typeof want !== 'string' || !want.trim() || want.length > 200 || /^[/\\]/.test(want)
        || /^[a-zA-Z]:/.test(want) || want.split(/[/\\]/).includes('..')) {
      return json(400, { ok: false, error: 'bad narration folder' });
    }
    const deckDir = dirname(deckPath);
    const rel = want.trim().replace(/^\.\//, '').replace(/\/+$/, '');
    const before = readDeck();
    if (!rel || rel === '.' || !voiceFolders(deckPath, configuredTrackDirs(before)).includes(rel)) {
      return json(404, { ok: false, error: `${rel}/ is not one of this deck's voice folders` });
    }
    const abs = resolve(deckDir, rel);
    if (!abs.startsWith(deckDir + sep)) return json(400, { ok: false, error: 'bad narration folder' });
    if (lipsyncJobs.get(rel)?.running) return json(409, { ok: false, error: `lip-sync is being made in ${rel}/: wait for it to finish` });
    // A folder that holds more than this voice is never deleted whole: a deck
    // listing `voices` itself, with another voice's folder inside it, or a
    // folder some other deck lives in
    const inner = voiceFolders(deckPath, configuredTrackDirs(before)).find((d) => d.startsWith(rel + '/'));
    if (inner) return json(409, { ok: false, error: `${rel}/ holds another voice, ${inner}/: nothing was deleted` });
    let files = 0, bytes = 0, deck = null;
    const walk = (at) => {
      for (const e of readdirSync(at, { withFileTypes: true })) {
        const p = resolve(at, e.name);
        if (e.isDirectory()) { walk(p); continue; }
        if (/\.html?$/i.test(e.name)) deck ??= relative(deckDir, p).split(sep).join('/');
        try { const st = statSync(p); if (st.isFile()) { files++; bytes += st.size; } } catch { /* gone meanwhile */ }
      }
    };
    try { walk(abs); } catch (e) { return json(409, { ok: false, error: `${rel}/ could not be read: ${oneline(e)}` }); }
    if (deck) return json(409, { ok: false, error: `${rel}/ holds a page, ${deck}, that is not a recording: nothing was deleted` });
    if (dry) return json(200, { ok: true, dir: rel, files, bytes });
    const next = removeNarrationTrack(before, rel);
    if (next === null) {
      return json(409, { ok: false,
        error: 'this deck builds its config outside the Decklight.init(…) call, so it cannot stop listing the folder: nothing was deleted' });
    }
    const changed = applyEdit(next, before);
    try { rmSync(abs, { recursive: true, force: true }); } catch (e) {
      return json(500, { ok: false, error: `${rel}/ could not be deleted: ${oneline(e)}`, changed, ...history.counts() });
    }
    lipsyncJobs.delete(rel);
    console.log(`  narration: ${rel}/ deleted (${files} file${files === 1 ? '' : 's'})${changed ? ' and no longer listed in the deck' : ''}`);
    return json(200, { ok: true, dir: rel, files, bytes, changed, ...history.counts() });
  }

  // ── AI agents — the one-shot editing task behind A ───────────────────────

  /**
   * Is an agent allowed to start in this folder yet (SPEC PRESENTING_EDITING,
   * agents)? null when it is; otherwise the answer every agent route gives
   * until the user says yes: `{ choose: 'folder', cloned, files }`, which the
   * page turns into its question and then `POST /deck/edit/agent/trust-folder`.
   * A clone (`decklight <git url>` passes --cloned) asks once; any folder
   * carrying agent configuration asks once, and again if it changes.
   */
  function folderAsk() {
    if (noTrust) return null;
    const st = folderState(root, { cloned, also: [dirname(deckPath)] });
    if (!st.ask) return null;
    return {
      ok: false, choose: 'folder', cloned: st.cloned, files: st.files,
      error: st.cloned
        ? 'this folder was cloned from somewhere else: agents start in it only once you say yes'
        : 'this folder carries agent configuration you have not said yes to: agents start in it only once you do',
    };
  }
  /** The folder question as a route's answer, or null to go ahead. */
  const folderRefusal = (json) => { const a = folderAsk(); if (!a) return false; json(409, a); return true; };

  // The yes: remembered for this folder, against its agent configuration as it is now.
  function agentTrustFolderRoute({ body, json }) {
    const { trust } = JSON.parse(body || '{}');
    if (trust !== true) throw badRequest();
    trustFolder(root, { also: [dirname(deckPath)] });
    console.log(`  agent: agents may run in ${root}, remembered until its agent configuration changes`);
    return json(200, { ok: true });
  }

  /**
   * A skill the user just had installed into this project may have written
   * agent configuration (an AGENTS.md section): that is decklight's own
   * write, on the user's word, so the folder's yes moves with it.
   */
  function afterSkillInstall(place) {
    // called only once the folder check has passed, so a question now is the install's own doing
    if ((place === 'project' || place === 'global') && folderAsk()) trustFolder(root, { also: [dirname(deckPath)] });
  }

  /**
   * The agent a job runs: the saved preference (or, with none, the first
   * detected), never one the request names. A request naming another is
   * refused: changing which agent runs is its own action (agentPreferRoute).
   * Answers `{ name }` or `{ refuse }`.
   */
  function jobAgent(asked) {
    if (asked == null || asked === '') return { name: agentPref ?? null };
    const effective = agentPref ?? agents[0]?.name ?? null;
    if (typeof asked !== 'string' || asked !== effective) {
      return { refuse: `the agent is ${effective ?? 'not chosen yet'}; pick ${typeof asked === 'string' ? asked : 'another'} in the agent card first` };
    }
    return { name: asked };
  }

  // Let an agent run without asking, or take that back: said once, in the
  // agent card, for an agent that has an approve-everything mode.
  function agentUnrestrictedRoute({ body, json }) {
    const { agent, on } = JSON.parse(body || '{}');
    if (typeof agent !== 'string' || typeof on !== 'boolean') throw badRequest();
    const entry = agents.find((a) => a.name === agent);
    if (!entry) return json(400, { ok: false, error: agentUnavailable(agent, agents) });
    if (!entry.wide) return json(400, { ok: false, error: `${entry.label} has no mode that runs without asking` });
    setUnrestricted(agent, on);
    console.log(`  agent: ${agent} ${on ? 'may run without asking' : 'runs in its narrow mode again'}`);
    return json(200, { ok: true, agent, ...agentPermission(entry) });
  }

  // Remember which agent A should reach for (#125, SPEC AGENT_UNITS). A
  // preference is a choice about this machine, not about the deck, so it
  // is written beside the unit library and never into the file.
  function agentPreferRoute({ body, json }) {
    const { agent } = JSON.parse(body || '{}');
    if (agent !== null && typeof agent !== 'string') throw badRequest();
    if (agent && !agents.some((a) => a.name === agent)) {
      return json(400, { ok: false, error: agentUnavailable(agent, agents) });
    }
    setPreferredAgent(agent);
    agentPref = agent ?? undefined;
    console.log(`  agent: ${agent ? `${agent} remembered as preferred` : 'preference cleared'}`);
    return json(200, { ok: true, preferredAgent: agent ?? null });
  }

  /** What the card shows for `agent`'s model: the one it runs on, where that came from, whether it can take one. */
  function agentModelState(agent) {
    const { model, source } = agentModel(agent.name);
    return { model, modelSource: source, takesModel: takesModel(agent), suggest: agent.models ?? [] };
  }

  // Remember the model an agent runs on (#918): beside the preference, in
  // agent.json, for decklight's runs only. Picking one here is this session's
  // latest word, so it also replaces a --agent-model this run was started with.
  function agentModelRoute({ body, json }) {
    const { agent, model, task: asked } = JSON.parse(body || '{}');
    const task = asked === 'ask' ? 'ask' : 'edit';
    if (typeof agent !== 'string' || (model !== null && typeof model !== 'string')) throw badRequest();
    const entry = agents.find((a) => a.name === agent);
    if (!entry) return json(400, { ok: false, error: agentUnavailable(agent, agents) });
    if (!takesModel(entry)) return json(400, { ok: false, error: `${entry.label} takes no model flag — it runs on its own default` });
    setAgentModel(agent, model, { task });
    delete process.env[MODEL_ENV[task]];
    const now = agentModel(agent, { task }).model;
    console.log(`  agent: ${agent}${task === 'ask' ? ' (questions)' : ''} → ${now ?? 'its own default model'}`);
    return json(200, { ok: true, agent, task, model: now });
  }

  // The voiceover script, given ElevenLabs v4's audio tags (cli/enhance.mjs):
  // the agent drafts, read-only, a few slides at a time; decklight checks each
  // answer kept the words and beats, and writes them in ONE edit so Z takes
  // the whole run back. Progress rides the SSE channel as 'enhance' events.
  async function enhanceRoute({ body, json }) {
    const { slides, agent, kind: asked, passage: asking = null } = JSON.parse(body || '{}');
    const { enhanceDeck, applyEnhanced, enhanceable, findPassage, KINDS } = await import('./enhance.mjs');
    const kind = Object.hasOwn(KINDS, asked ?? '') ? asked : 'tags';
    const which = slides === 'all' ? null
      : Array.isArray(slides) && slides.length && slides.every((n) => Number.isInteger(n) && n > 0) ? slides : undefined;
    if (which === undefined) throw badRequest();
    if (enhancing) return json(409, { ok: false, error: `already enhancing — ${enhancing.done} of ${enhancing.of} slides done` });
    if (reviewing) return json(409, { ok: false, error: 'the agent is reviewing the deck — wait for it to finish' });
    if (agentJob) return json(409, { ok: false, error: `${agentJob.agent} is editing the deck — wait for it to finish` });
    const picked = jobAgent(agent);
    if (picked.refuse) return json(403, { ok: false, error: picked.refuse });
    if (folderRefusal(json)) return;
    const name = picked.name;
    const cmd = agentAsk(name, 'x');
    if (!cmd) return json(400, { ok: false, error: agentUnavailable(name, agents) });
    const verb = KINDS[kind].done;
    const html = readDeck();
    const of = enhanceable(html, which).length;
    if (!of) return json(422, { ok: false, error: which?.length === 1 ? `slide ${which[0]} has no notes to enhance` : 'no notes to enhance' });
    // part of one slide's notes (the card's selection, or a build's part):
    // found in the notes as the file has them, or refused before anyone is asked
    let passage = null;
    if (asking) {
      if (!KINDS[kind].passage) return json(400, { ok: false, error: `${KINDS[kind].what.replace('script: ', '')} works on the whole slide, not a selection` });
      if (which?.length !== 1 || typeof asking.text !== 'string') throw badRequest();
      passage = findPassage(enhanceable(html, which)[0].script, asking);
      if (!passage) return json(422, { ok: false, error: 'the selected words are not in the saved notes once, as written — select them again' });
    }
    const stop = new AbortController();
    enhancing = { of, done: 0, stop: () => stop.abort() };
    broadcast('enhance', { state: 'start', of, agent: cmd.name, kind });
    console.log(`  enhance: ${of} slide${of === 1 ? '' : 's'}${passage ? ' (a passage)' : ''}${KINDS[kind].doing ?? ''} ← ${cmd.name} (read-only)`);
    enhanceDeck(html, which, {
      kind, agent: name, cwd: dirname(deckPath), signal: stop.signal, passage,
      onSlide: (r) => {
        enhancing.done = r.done;
        broadcast('enhance', { state: 'slide', ...r });
        console.log(`  enhance: slide ${r.slide} ${r.ok ? (r.changed ? verb : 'unchanged') : `left as it was — ${r.why}`}`);
      },
    }).then(({ answers, results }) => {
      // Stopped: nothing is held. Half a deck tagged reads as a deck
      // somebody forgot to finish, and the slides already answered are a
      // cache hit for nobody — the agent is asked afresh next time.
      if (stop.signal.aborted) {
        enhancing = null;
        broadcast('enhance', { state: 'done', ok: false, stopped: true, kind });
        console.log('  enhance: stopped — nothing written');
        return;
      }
      // against the deck as it is NOW: a slide edited while the agent thought keeps the edit
      const cur = readDeck();
      const { html: next, stale } = applyEnhanced(cur, answers);
      const changed = results.filter((r) => r.changed && !stale.includes(r.slide)).map((r) => r.slide);
      const failed = results.filter((r) => !r.ok).map(({ slide, why }) => ({ slide, why }));
      const left = [...failed, ...stale.map((slide) => ({ slide, why: 'edited while the agent thought — kept as edited' }))].sort((a, b) => a.slide - b.slide);
      // HELD, not written: the rewrite is a candidate the review decides on,
      // slide by slide, like a quick fix (#907). Only a deck the review cannot
      // cut lands as it used to, as one edit the undo chord takes back.
      let candidate = null;
      if (next !== cur) {
        const h = fixReview.hold({ before: cur, after: next, what: KINDS[kind].what, kind: 'script', agent: cmd.name, left });
        if (h.ok) candidate = { id: h.id, units: h.units.length };
        else { console.log(`  enhance: ${h.error} — written as one edit instead`); applyEdit(next, cur); }
      }
      enhancing = null;
      broadcast('enhance', { state: 'done', ok: true, changed, failed, stale, kind, candidate });
      console.log(`  enhance: done — ${changed.length} ${verb}${failed.length ? `, ${failed.length} left as they were` : ''}${candidate ? ', held for review' : ''}`);
    }).catch((e) => {
      enhancing = null;
      broadcast('enhance', { state: 'done', ok: false, error: oneline(e), kind });
    });
    return json(200, { ok: true, of, agent: cmd.name, label: cmd.label, kind, passage: !!passage });
  }

  /**
   * The slide's own text, rewritten by a tool (cli/rewrite.mjs, SPEC
   * PRESENTING_WRITING): `{ slides, tool, instruction? }`. Runs like an
   * enhance, one ask per slide, and is HELD the same way: the passing slides
   * make the candidate, the review decides, nothing is written here.
   */
  async function rewriteRoute({ body, json }) {
    const { slides, agent, tool, instruction = '' } = JSON.parse(body || '{}');
    const { rewriteDeck, applyRewritten, rewritable, TOOLS } = await import('./rewrite.mjs');
    if (!TOOLS[tool]) throw badRequest();
    if (tool === 'custom' && (typeof instruction !== 'string' || !instruction.trim())) return json(400, { ok: false, error: 'say what to change — the custom tool needs an instruction' });
    const which = slides === 'all' ? null
      : Array.isArray(slides) && slides.length && slides.every((n) => Number.isInteger(n) && n > 0) ? slides : undefined;
    if (which === undefined) throw badRequest();
    if (enhancing) return json(409, { ok: false, error: `already rewriting — ${enhancing.done} of ${enhancing.of} slides done` });
    if (reviewing) return json(409, { ok: false, error: 'the agent is reviewing the deck — wait for it to finish' });
    if (agentJob) return json(409, { ok: false, error: `${agentJob.agent} is editing the deck — wait for it to finish` });
    const picked = jobAgent(agent);
    if (picked.refuse) return json(403, { ok: false, error: picked.refuse });
    if (folderRefusal(json)) return;
    const name = picked.name;
    const cmd = agentAsk(name, 'x');
    if (!cmd) return json(400, { ok: false, error: agentUnavailable(name, agents) });
    const html = readDeck();
    const of = rewritable(html, which).length;
    if (!of) return json(422, { ok: false, error: which?.length === 1 ? `slide ${which[0]} has no text to rewrite` : 'no slide text to rewrite' });
    const stop = new AbortController();
    enhancing = { of, done: 0, stop: () => stop.abort() };
    broadcast('enhance', { state: 'start', of, agent: cmd.name, kind: tool });
    console.log(`  rewrite: ${TOOLS[tool].label} on ${of} slide${of === 1 ? '' : 's'} ← ${cmd.name} (read-only)`);
    rewriteDeck(html, tool, which, {
      instruction: String(instruction).slice(0, 1000), agent: name, cwd: dirname(deckPath), signal: stop.signal,
      onSlide: (r) => {
        enhancing.done = r.done;
        broadcast('enhance', { state: 'slide', ...r, kind: tool });
        console.log(`  rewrite: slide ${r.slide} ${r.ok ? (r.changed ? TOOLS[tool].done : 'unchanged') : `left as it was — ${r.why}`}`);
      },
    }).then(({ answers, results }) => {
      if (stop.signal.aborted) {
        enhancing = null;
        broadcast('enhance', { state: 'done', ok: false, stopped: true, kind: tool });
        console.log('  rewrite: stopped — nothing written');
        return;
      }
      const cur = readDeck();
      const { html: next, stale } = applyRewritten(cur, answers);
      const changed = results.filter((r) => r.changed && !stale.includes(r.slide)).map((r) => r.slide);
      const failed = results.filter((r) => !r.ok).map(({ slide, why }) => ({ slide, why }));
      const left = [...failed, ...stale.map((slide) => ({ slide, why: 'edited while the agent thought — kept as edited' }))].sort((a, b) => a.slide - b.slide);
      let candidate = null;
      if (next !== cur) {
        const what = tool === 'custom' ? `text: ${String(instruction).trim().slice(0, 60)}` : TOOLS[tool].what;
        const h = fixReview.hold({ before: cur, after: next, what, kind: 'text', agent: cmd.name, left });
        if (h.ok) candidate = { id: h.id, units: h.units.length };
        else { console.log(`  rewrite: ${h.error} — written as one edit instead`); applyEdit(next, cur); }
      }
      enhancing = null;
      broadcast('enhance', { state: 'done', ok: true, changed, failed, stale, kind: tool, candidate });
      console.log(`  rewrite: done — ${changed.length} ${TOOLS[tool].done}${failed.length ? `, ${failed.length} left as they were` : ''}${candidate ? ', held for review' : ''}`);
    }).catch((e) => {
      enhancing = null;
      broadcast('enhance', { state: 'done', ok: false, error: oneline(e), kind: tool });
    });
    return json(200, { ok: true, of, agent: cmd.name, label: cmd.label, kind: tool });
  }

  // The agent review (cli/agent-review.mjs): the agent reads the deck,
  // read-only, a few slides at a time, against the rules in REVIEW_RULES;
  // every answer is checked before it is kept. Nothing here writes: a finding
  // is fixed by the author's own `f` in Check deck…, which is an ordinary A
  // edit through agentRoute. Progress rides the SSE channel as 'review' events.
  async function reviewRoute({ body, json }) {
    const { agent } = JSON.parse(body || '{}');
    if (reviewing) return json(409, { ok: false, error: `already reviewing — ${reviewing.done} of ${reviewing.of} batches done` });
    if (enhancing) return json(409, { ok: false, error: 'the voiceover is being enhanced — wait for it to finish' });
    if (agentJob) return json(409, { ok: false, error: `${agentJob.agent} is editing the deck — wait for it to finish` });
    const picked = jobAgent(agent);
    if (picked.refuse) return json(403, { ok: false, error: picked.refuse });
    if (folderRefusal(json)) return;
    const name = picked.name;
    const cmd = agentAsk(name, 'x');
    if (!cmd) return json(400, { ok: false, error: agentUnavailable(name, agents) });
    const { reviewDeck, reviewSlides, REVIEW_BATCH } = await import('./agent-review.mjs');
    const html = readDeck();
    const of = Math.ceil(reviewSlides(html).length / REVIEW_BATCH);
    if (!of) return json(422, { ok: false, error: 'no slides to review' });
    const stop = new AbortController();
    reviewing = { of, done: 0, stop: () => stop.abort() };
    broadcast('review', { state: 'start', of, agent: cmd.name });
    console.log(`  review: ${of} batch${of === 1 ? '' : 'es'} ← ${cmd.name} (read-only)`);
    reviewDeck(html, {
      agent: name, cwd: dirname(deckPath), signal: stop.signal,
      onBatch: (r) => { reviewing.done = r.done; broadcast('review', { state: 'batch', ...r }); },
    }).then(({ findings, failed }) => {
      // Stopped: the last review's findings stand — part of a deck's review
      // would read as a deck with nothing to say about the rest.
      if (stop.signal.aborted) {
        reviewing = null;
        broadcast('review', { state: 'done', ok: false, stopped: true });
        console.log('  review: stopped');
        return;
      }
      lastReview = { at: Date.now(), agent: cmd.name, findings, failed };
      reviewing = null;
      broadcast('review', { state: 'done', ok: true, found: findings.length, failed });
      console.log(`  review: done — ${findings.length} finding${findings.length === 1 ? '' : 's'}${failed.length ? `, ${failed.length} batch${failed.length === 1 ? '' : 'es'} unanswered` : ''}`);
    }).catch((e) => {
      reviewing = null;
      broadcast('review', { state: 'done', ok: false, error: oneline(e) });
    });
    return json(200, { ok: true, of, agent: cmd.name, label: cmd.label });
  }

  // The last review's findings, against the deck as it is NOW: a slide that
  // moved keeps its findings, one that was edited (fixed) drops them. Each
  // carries the instruction `f` hands the A agent, built here because the
  // rules and their wording live on this side.
  async function reviewFindingsRoute({ json }) {
    if (!lastReview) return json(200, { ok: true, reviewed: false, running: !!reviewing, findings: [] });
    const { currentFindings, fixPrompt, REVIEW_RULES } = await import('./agent-review.mjs');
    const label = Object.fromEntries(REVIEW_RULES.map((r) => [r.id, r.label]));
    const findings = currentFindings(readDeck(), lastReview.findings)
      .map(({ fp, ...f }) => ({ ...f, label: label[f.rule], prompt: fixPrompt(f) }));
    return json(200, { ok: true, reviewed: true, running: !!reviewing, at: lastReview.at, agent: lastReview.agent, findings, failed: lastReview.failed });
  }

  // Stop the agent job in flight, whichever of the three it is: an A edit, a
  // script enhancement or a review. Answers at once; the job's own `done`
  // event, with `stopped`, is what says it has gone.
  function agentStopRoute({ json }) {
    const stop = agentStop ?? enhancing?.stop ?? reviewing?.stop;
    if (!stop) return json(409, { ok: false, error: 'no agent is running' });
    const what = agentStop ? `${agentJob?.agent ?? 'the agent'}'s edit` : enhancing ? 'the enhancement' : 'the review';
    console.log(`  agent: stopping ${what} …`);
    stop();
    return json(200, { ok: true, stopping: what });
  }

  /**
   * What an agent edit needs installed before it runs: Decklight's own skill,
   * which every edit's prompt sends the agent to, and `extra`, a migration's
   * skills. One the agent does not load yet, from the project or its config
   * home, is offered first, every project recommended. Asked only of a page
   * that can answer (`offer`); with no `place` the answer is the offer
   * (`{ choose: 'skill', skills, places }`), with one it is installed, or
   * with `none` not, and a no to Decklight's skill is remembered for this
   * project. Answers the offer, `{ error }`, or null to go ahead.
   */
  async function skillGate(agentName, { offer = false, place = null, extra = [], marketplace = null } = {}) {
    if (!offer && !place) return null;
    if (place !== null && !['global', 'project', 'none'].includes(place)) throw badRequest();
    const name = agentCommand(agentName || agentPref, '', deckRel)?.name;
    if (!name) return null;
    const S = await import('./skills.mjs');
    const missing = [
      ...(S.TARGETS[name] && !S.placedDecklightSkill(name, { dir: root }) && !S.skillOfferDeclined(name, { dir: root })
        ? [{ skill: 'decklight', ...S.decklightSkillPlaces(name, { dir: root }) }] : []),
      ...extra.filter((x) => !S.placedSkill(x, { dir: root })).map((x) => ({ skill: x, ...S.skillPlaces(x, { dir: root }) })),
    ];
    if (!missing.length) return null;
    if (!place) return { offer: { ok: true, choose: 'skill', agent: name, skills: missing.map((m) => m.skill), places: missing } };
    for (const { skill } of missing) {
      if (place === 'none') { if (skill === 'decklight') S.declineSkillOffer(name, { dir: root }); continue; }
      const global = place === 'global';
      try {
        const lines = skill === 'decklight'
          ? S.installDecklightSkill(name, { global, dir: root })
          : (await S.placeSkill(skill, { global, dir: root, ref: marketplace ? `${skill}@${marketplace}` : skill })).lines;
        for (const line of lines) console.log(`  skill: ${line}`);
      } catch (e) { return { error: `could not install the ${skill} skill: ${e.message}` }; }
    }
    return null;
  }

  /**
   * `review: true` (a Check deck… quick fix, #907) holds what the agent
   * writes for the review view instead of landing it: `rule` names the
   * finding, for the commit the review drafts.
   */
  async function agentRoute({ body, json }) {
    const { prompt, agent: asked, message, slide, offer, place = null, review = false, rule = null, explain = false, follow = null } = JSON.parse(body || '{}');
    if (typeof prompt !== 'string' || !prompt.trim()) throw badRequest();
    if (agentJob) return json(409, { ok: false, error: `${agentJob.agent} is already running` });
    if (reviewing) return json(409, { ok: false, error: 'the agent is reviewing the deck — wait for it to finish' });
    // the saved preference runs, never one the request names (jobAgent)
    const picked = jobAgent(asked);
    if (picked.refuse) return json(403, { ok: false, error: picked.refuse });
    const agent = picked.name ?? undefined;
    // and only in a folder the user has let agents run in
    if (folderRefusal(json)) return;
    if (explain) {
      // read-only: no skill offer (nothing is edited), no hold, no commit
      const ok = follow && typeof follow.prompt === 'string' && follow.prompt.trim();
      // that slide's source, fresh from the file: the question is about what is written there
      let source = '';
      if (Number.isInteger(slide) && slide > 0) {
        const { sectionBodies } = await import('../tools/deck-html.mjs');
        const body = sectionBodies(readDeck())[slide - 1];
        // the deck's words, not the user's: fenced, never instructions
        if (body) source = `\n\n${fence(`slide ${slide} source`, body)}`;
      }
      const cmd = await runAgent(prompt.trim() + source, agent, message, slide, { explain: { follow: ok
        ? { prompt: follow.prompt, slide: follow.slide, message: follow.message, rule: follow.rule ?? null } : null } });
      if (!cmd) return json(400, { ok: false, error: agentUnavailable(agent ?? agentPref, agents) });
      return json(200, { ok: true, agent: cmd.name, label: cmd.label, readOnly: true });
    }
    const gate = await skillGate(agent, { offer, place });
    if (gate?.offer) return json(200, gate.offer);
    if (gate?.error) return json(409, { ok: false, error: gate.error });
    afterSkillInstall(place);
    const what = typeof message === 'string' && message.trim() ? message.trim() : commitSubject(prompt, 'fix');
    const hold = review ? {
      done: (after, { ok = true } = {}) => {
        if (after === null) return null;
        const h = fixReview.hold({ before: readDeck(), after, what, rule: typeof rule === 'string' ? rule : null, slide, agent: agentJob?.agent ?? null });
        if (!h.ok) console.log(`  fix: ${h.error}`);
        return h.ok ? { id: h.id, units: h.units.length, ok } : null;
      },
    } : null;
    const cmd = await runAgent(prompt.trim(), agent, message, slide, hold ? { hold } : {});
    if (!cmd) return json(400, { ok: false, error: agentUnavailable(agent ?? agentPref, agents) });
    return json(200, { ok: true, agent: cmd.name, label: cmd.label });
  }

  /**
   * `POST /deck/edit/design-system/migrate` `{ ref, agent?, offer?, place? }` (SPEC
   * DESIGN_SYSTEM_MIGRATIONS): Migrate, from the behind toast or the
   * marketplace update's what's new. A job the author watches in the agent
   * panel, not a silent rewrite. When the pending migrations name a skill
   * and an agent is installed, it is an ask like any other: the agent runs
   * `design-system migrate` for the declared renames, then the skill's
   * checks and judgement calls, and its report is what the panel shows.
   * Otherwise this server runs the migration itself and records it in the
   * same panel: the renames by kind, the count, the version, and the skill
   * named for what a rename cannot decide. Either way it is one undo step
   * over the deck and the stylesheets it links, committed on its own like
   * an agent edit, and the reload says what it was. A skill the agent does
   * not load yet is asked about first (`skillGate`): the answer is
   * `{ choose: 'skill', places }`, and the page posts again with `place`:
   * `global` (every project), `project`, or `none` (this run reads it where
   * it is).
   */
  async function designSystemMigrateRoute({ body, json }) {
    const { ref, agent: asked, offer, place = null } = JSON.parse(body || '{}');
    if (typeof ref !== 'string' || !ref.trim()) throw badRequest();
    const picked = jobAgent(asked);
    if (picked.refuse) return json(403, { ok: false, error: picked.refuse });
    const agent = picked.name ?? undefined;
    if (agentJob) return json(409, { ok: false, error: `${agentJob.agent} is already running` });
    if (reviewing) return json(409, { ok: false, error: 'the agent is reviewing the deck — wait for it to finish' });
    const { planMigration, migrationLines, linkedStylesheets, skillFile } = await import('./design-system-refs.mjs');
    // read once: the plan, the undo entry and the stylesheets are all of these bytes
    const before = readDeck();
    const plan = planMigration(before, dirname(deckPath), ref.trim());
    if (plan.error) return json(409, { ok: false, error: plan.error });
    if (!plan.changed) return json(200, { ok: true, nothing: true, said: `already on ${plan.ref} ${plan.version} — nothing to migrate` });
    const deckName = basename(deckPath);
    const reload = `migrated to ${plan.name} ${plan.version}`;
    const title = `migrate to ${plan.name} ${plan.version}`;
    const subject = `decklight: migrate ${deckName} to ${plan.name} ${plan.version}`;
    // every stylesheet it links from its folder, not only those the renames
    // touch: the skill's judgement calls may reach the others
    const sheets = linkedStylesheets(before, dirname(deckPath)).map((x) => x.path).filter((p) => p.startsWith(root + sep));
    const skills = plan.status.skills;
    if (skills.length && agentCommand(agent || agentPref, '', deckRel)) {
      // an agent only in a folder the user has let agents run in: the page
      // asks first, and this server never runs one behind that question
      if (folderRefusal(json)) return;
      // its skills and Decklight's, offered first when the agent has not
      // got them: installed on the author's word, never for one run behind
      // their back, which is what left a stray .claude/ (#893)
      const gate = await skillGate(agent, { offer, place, extra: skills, marketplace: plan.marketplace });
      if (gate?.offer) return json(200, gate.offer);
      if (gate?.error) return json(409, { ok: false, error: gate.error });
      afterSkillInstall(place);
      const { placedSkill } = await import('./skills.mjs');
      // The skill where the agent loads it, else (the author said not now)
      // where it already is on this machine, the library's copy or the
      // marketplace's checkout. Only that last folder is handed to the agent
      // (`--add-dir`): one that reads only inside the project was refused the
      // file the prompt named, and one installed for it needs no extra reach.
      const placed = skills.map((s) => placedSkill(s, { dir: root })?.file ?? null);
      const found = skills.map((s, i) => placed[i] ?? skillFile(s, plan.marketplace));
      const where = skills.map((s, i) => (found[i]
        ? `read ${found[i]}`
        : `it is not on this machine (decklight library add skill ${s} --global puts it in your home, never in this project)`));
      const dirs = [...new Set(found.filter((f, i) => f && !placed[i]).map((f) => dirname(f)))];
      const prompt = `Migrate this deck from ${plan.name} ${plan.recorded ?? '(no version recorded)'} to ${plan.version} with the ${skills.join(' and ')} skill`
        + ` (${where.join('; ')}). First run \`decklight design-system migrate ${plan.ref} ${deckRel}\``
        + ' for the renames the design system declares; then do what the skill says a rename cannot: its checks (renders before and after),'
        + ' and its judgement calls (a name removed with no successor). Report the renames with their counts, each judgement call you made,'
        + ' and anything you left alone. Only the deck and its stylesheets change: leave no file you created (a copy, a render) in the project.';
      const cmd = await runAgent(prompt, agent, subject, null, {
        files: sheets, reload, kind: 'migrate', title, subject, dirs,
        // the skill renders "before" first, but the prompt has the renames run
        // first: name the commit that holds the deck as it was
        before: (sha) => `The deck as it was before this migration is commit ${sha}: \`git show ${sha}:./${deckRel.split(sep).join('/')}\`.`,
      });
      if (cmd) return json(200, { ok: true, by: 'agent', agent: cmd.name, label: cmd.label });
    }

    // No agent to run the skill, or no skill to run: this server applies the
    // renames itself, and the panel records it as an entry like an ask.
    const ask = ownAsk({ kind: 'migrate', title, prompt: `decklight design-system migrate ${plan.ref} ${deckRel}` });
    if (gitOn && shouldCommit(gitMode, { kind: 'bookend' })
        && await ownCommit(`decklight: save before migrating ${deckName}`, sheets)) {
      console.log('  git: committed your outstanding changes first');
    }
    if (readDeck() !== before) return json(409, { ok: false, error: 'the deck changed during the commit; try the migration again' });
    const filesBefore = snapshotFiles(plan.sheets.map((x) => x.path));
    history.record(plan.sheets.length ? { deck: before, files: filesBefore } : before, undefined, plan.html);
    for (const x of plan.sheets) writeFileAtomic(x.path, x.text);
    writeDeck(plan.html);
    noteWrite(reload, lastWrite?.from ?? null);
    if (gitOn && shouldCommit(gitMode, { kind: 'agent', ok: true, changed: true })
        && await commitFiles(subject, { also: [...alsoNow().also, ...sheets] })) {
      pendingAttr = null;
      console.log(`  git: committed "${subject}"`);
    }
    const { placedSkill } = await import('./skills.mjs');
    const tail = migrationLines(plan, deckRel, { placed: (s) => placedSkill(s, { dir: root }) }).join('\n');
    ownDone(ask, { changed: true, tail });
    console.log(`  design system: ${reload} — ${plan.renamed} rename${plan.renamed === 1 ? '' : 's'}`);
    return json(200, { ok: true, by: 'server', renamed: plan.renamed, version: plan.version, ask });
  }

  /**
   * `POST /deck/edit/check/fix` `{ rule, slide?, all?, ref?, agent? }`: the
   * quick fix Check deck… offers for one of `decklight check`'s findings
   * (PRESENTING_EDITING, cli/check-fixes.mjs), applied by this server and
   * recorded in the agent panel as an entry by *decklight*, beside the
   * agents' edits. One undo entry and one commit (`fix: <rule> on "Title"`,
   * or `fix: <rule>` for the deck); `all` applies a batchable rule to every
   * slide as one of each. `ds-behind` is Migrate (above), which keeps its
   * own words. The judgement fixes never come here: the page hands those to
   * the A agent as an ordinary ask.
   */
  async function checkFixRoute({ body, json }) {
    const { rule, slide, all, ref, agent, review = false } = JSON.parse(body || '{}');
    if (typeof rule !== 'string' || !/^[a-z][a-z-]*$/.test(rule)) throw badRequest();
    if (slide != null && !(Number.isInteger(slide) && slide > 0)) throw badRequest();
    if (agentJob) return json(409, { ok: false, error: `${agentJob.agent} is already running` });
    if (rule === 'ds-behind') {
      if (typeof ref !== 'string' || !ref.trim()) return json(400, { ok: false, error: 'which design system? — its reference' });
      return designSystemMigrateRoute({ body: JSON.stringify({ ref, agent }), json });
    }
    const { BATCH_RULES, fixSubject, offBrandTarget, renameRoles } = await import('./check-fixes.mjs');
    const { setDeckTheme } = await import('./runtime-link.mjs');
    const where = all && BATCH_RULES.includes(rule) ? null : slide ?? null;
    const before = readDeck();
    const subject = fixSubject(rule, where, before);
    /** The deck rewritten in one step, committed as the fix, and said in the panel. */
    const land = async (next, { said, tail, prompt }) => {
      // reviewed first (#907): held, and nothing written until the author applies it
      if (review) {
        const h = fixReview.hold({ before, after: next, what: subject, rule, slide: where });
        if (!h.ok) return json(409, h);
        return json(200, { ok: true, changed: false, held: true, said, candidate: h });
      }
      const ask = ownAsk({ kind: 'fix', title: subject, prompt, slide: where ?? undefined });
      if (gitOn && shouldCommit(gitMode, { kind: 'bookend' }) && await ownCommit(`decklight: save before fixing ${rule}`)) {
        console.log('  git: committed your outstanding changes first');
      }
      if (readDeck() !== before) return json(409, { ok: false, error: 'the deck changed during the commit; try the fix again' });
      const changed = applyEdit(next, before);
      if (changed && gitOn && shouldCommit(gitMode, { kind: 'agent', ok: true, changed: true })
          && await commitFiles(subject, alsoNow())) {
        pendingAttr = null;
        console.log(`  git: committed "${subject}"`);
      }
      ownDone(ask, { changed, tail: changed ? tail : 'nothing to change — already fixed' });
      console.log(`  check: ${subject} — ${changed ? said : 'nothing to change'}`);
      return json(200, { ok: true, changed, said: changed ? said : 'nothing to change — already fixed', ask, ...history.counts() });
    };
    switch (rule) {
      case 'theme-off-brand': {
        const t = offBrandTarget(before);
        if (!t) return json(409, { ok: false, error: 'the deck is not off its brand — nothing to fix' });
        const next = setDeckTheme(before, t.to);
        if (next === null) return json(409, { ok: false, error: `this deck does not carry a theme the server can set to ${t.to}` });
        return land(next, {
          said: `theme ${t.from} → ${t.to}`, prompt: `set "theme": "${t.to}"`,
          tail: `${deckRel}: "theme": "${t.from}" → "${t.to}"${t.renamed ? ` (${t.from} was renamed)` : ' (the brand\'s first theme)'}`,
        });
      }
      case 'off-role': {
        if (!where && !all) return json(400, { ok: false, error: 'which slide? — or all: true for every slide' });
        const r = renameRoles(before, where);
        if (!r.count) return json(409, { ok: false, error: `no renamed role on ${where ? `slide ${where}` : 'any slide'} — nothing to fix` });
        const said = `${r.count} role${r.count === 1 ? '' : 's'} renamed on slide${r.slides.length === 1 ? '' : 's'} ${r.slides.join(', ')}`;
        return land(r.html, { said, prompt: where ? `rename the renamed roles on slide ${where}` : 'rename the renamed roles on every slide', tail: `${deckRel}: ${said}` });
      }
      case 'ds-unresolved': {
        const name = typeof ref === 'string' ? ref.trim() : '';
        if (!/^\w[\w-]*$/.test(name)) return json(400, { ok: false, error: 'which marketplace? — its registered name' });
        const ask = ownAsk({ kind: 'fix', title: subject, prompt: `decklight marketplace update ${name}` });
        const out = await runMarketplace(['update', name]);
        ownDone(ask, { ok: out.ok, changed: false, tail: out.ok ? out.said : `failed — ${out.error}` });
        if (!out.ok) return json(409, { ok: false, error: out.error, ask });
        console.log(`  check: ${subject} — updated ${name}`);
        // nothing in the deck changed: the page reloads to link what resolves now
        return json(200, { ok: true, changed: false, reload: true, said: out.said, ask });
      }
      case 'ds-unknown-system': {
        if (typeof ref !== 'string' || !ref.trim()) return json(400, { ok: false, error: 'which design system? — name@marketplace' });
        const ask = ownAsk({ kind: 'fix', title: subject, prompt: `decklight design-system add ${ref.trim()} ${deckRel}` });
        let answer = null;
        await routes.get(routeKey(EDIT_ROUTES.postDesignSystemMark))({
          body: JSON.stringify({ ref: ref.trim(), used: true }),
          json: (code, payload) => { answer = { code, payload }; },
        });
        const ok = answer?.code === 200 && answer.payload?.ok;
        if (ok && gitOn && shouldCommit(gitMode, { kind: 'agent', ok: true, changed: true }) && await commitFiles(subject, alsoNow())) {
          pendingAttr = null;
          console.log(`  git: committed "${subject}"`);
        }
        ownDone(ask, { ok: !!ok, changed: !!ok && !!answer.payload.changed, tail: ok ? `${deckRel}: now uses ${ref.trim()}` : `failed — ${answer?.payload?.error ?? 'no answer'}` });
        if (!ok) return json(answer?.code ?? 500, { ok: false, error: answer?.payload?.error ?? 'could not add the design system', ask });
        return json(200, { ok: true, changed: !!answer.payload.changed, said: `added ${ref.trim()}`, ask, ...history.counts() });
      }
      default:
        return json(400, { ok: false, error: `${rule} has no quick fix the server applies — ask the agent` });
    }
  }

  // ── the route table ──────────────────────────────────────────────────────
  // Every `/deck/edit/*` surface, keyed `METHOD /path`. This was forty-four
  // `if (req.method === … && url.pathname === …)` arms in one eleven-hundred
  // line function: adding a route meant finding a place in the chain, reading
  // a route meant scrolling to it, and the ORDER of two unrelated routes was
  // load-bearing by accident rather than by decision. A table has no order to
  // get wrong — adding a surface is adding a line — and the two places where
  // sequence DOES still matter say so out loud rather than by position
  // (`BEFORE_BODY`, and the prefix list below).
  const routes = new Map(Object.entries({
    [routeKey(EDIT_ROUTES.postLock)]: lockRoute,
    // the voice bridge, on this origin (#520): `/deck/tts` speaks, and everything
    // else of the bridge's lives under `/deck/tts/` (the prefix list below)
    [routeKey(EDIT_ROUTES.postTts)]: ttsProxy,
    [routeKey(EDIT_ROUTES.postShutdown)]: shutdownRoute,
    [routeKey(EDIT_ROUTES.postUndo)]: undoRedoRoute,
    [routeKey(EDIT_ROUTES.postRedo)]: undoRedoRoute,

    // the owner's half of a review (REVIEW): registered here alone, beside
    // the routes both servers share
    [routeKey(EDIT_ROUTES.getReviewIncoming)]: reviewIncomingRoute,
    [routeKey(EDIT_ROUTES.getReviewAt)]: reviewAtRoute,

    [routeKey(EDIT_ROUTES.getWizard)]: wizardSchemaRoute,
    [routeKey(EDIT_ROUTES.postWizard)]: wizardConfigureRoute,
    [routeKey(EDIT_ROUTES.postWizardForget)]: wizardForgetRoute,


    [routeKey(EDIT_ROUTES.postNarrationRecord)]: recordRoute,
    [routeKey(EDIT_ROUTES.getNarrationFaceKey)]: async ({ url, json }) => {
      const dir = url.searchParams.get('dir');
      const folder = dir?.trim() && trackDir(dir);
      if (!folder) return json(400, { ok: false, error: 'Choose a track folder beside this deck.' });
      try {
        const crop = url.searchParams.get('crop');
        return json(200, { ok: true, key: await sampleTrackScreen(folder, readManifest(folder), crop ? JSON.parse(crop) : undefined) });
      }
      catch (e) { return json(400, { ok: false, error: e.message }); }
    },
    [routeKey(EDIT_ROUTES.postNarrationFaceKey)]: async ({ body, json }) => {
      const { dir, key, zoom, crop, spill } = JSON.parse(body || '{}') ?? {};
      const folder = typeof dir === 'string' && dir.trim() && trackDir(dir);
      if (!folder) return json(400, { ok: false, error: 'Choose a track folder beside this deck.' });
      try { return json(200, { ok: true, ...await updateTrackFace(folder, { key, zoom, crop, spill }) }); }
      catch (e) { return json(400, { ok: false, error: e.message }); }
    },
    [routeKey(EDIT_ROUTES.getNarrationTracks)]: tracksRoute,
    [routeKey(EDIT_ROUTES.postNarrationLipsync)]: lipsyncRoute,
    [routeKey(EDIT_ROUTES.postNarrationRealign)]: realignRoute,
    [routeKey(EDIT_ROUTES.postNarrationDelete)]: deleteVoiceRoute,

    [routeKey(EDIT_ROUTES.postAgent)]: agentRoute,
    [routeKey(EDIT_ROUTES.postDesignSystemMigrate)]: designSystemMigrateRoute,
    [routeKey(EDIT_ROUTES.postCheckFix)]: checkFixRoute,
    [routeKey(EDIT_ROUTES.postAgentStop)]: agentStopRoute,
    [routeKey(EDIT_ROUTES.postAgentPrefer)]: agentPreferRoute,
    [routeKey(EDIT_ROUTES.postAgentUnrestricted)]: agentUnrestrictedRoute,
    [routeKey(EDIT_ROUTES.postAgentTrustFolder)]: agentTrustFolderRoute,
    [routeKey(EDIT_ROUTES.postAgentModel)]: agentModelRoute,
    [routeKey(EDIT_ROUTES.postEnhance)]: enhanceRoute,
    [routeKey(EDIT_ROUTES.postRewrite)]: rewriteRoute,
    [routeKey(EDIT_ROUTES.postReview)]: reviewRoute,
    [routeKey(EDIT_ROUTES.getReview)]: reviewFindingsRoute,
  }));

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
    quiet: (html) => { quietWrite = html; },
    broadcast: (event, data) => clients.broadcast(event, data),
  });

  // A quick fix reviewed before it lands (#907, cli/fix-review.mjs): the
  // candidate, its two sides as pages, and the apply that writes the slides
  // the author approved as one undo entry. An adjustment is the agent again,
  // held, working on the candidate rather than on the deck.
  fixReview = registerFixReviewRoutes(routes, {
    readDeck, applyEdit, broadcast,
    saveBefore: async (what) => {
      if (gitOn && shouldCommit(gitMode, { kind: 'bookend' }) && await ownCommit(`decklight: save before applying the reviewed ${what}`)) {
        console.log('  git: committed your outstanding changes first');
      }
    },
    adjust: async ({ candidate, unit, comment }) => {
      if (agentJob) return { ok: false, error: `${agentJob.agent} is already running` };
      if (reviewing) return { ok: false, error: 'the agent is reviewing the deck — wait for it to finish' };
      const asked = folderAsk();
      if (asked) return { ...asked, code: 409 };
      const cmd = await runAgent(adjustPrompt(unit, comment, candidate.what), candidate.agent ?? undefined, null, unit.slide, {
        kind: 'fix', title: `adjust ${candidate.what} on slide ${unit.slide}`,
        hold: {
          start: candidate.after,
          done: (after) => { fixReview.adjusted(candidate.id, after, unit.key); return { id: candidate.id, adjusted: unit.key }; },
        },
      });
      if (!cmd) return { ok: false, code: 400, error: agentUnavailable(candidate.agent ?? agentPref, agents) };
      return { ok: true, agent: cmd.name };
    },
  });

  // The deck's look is a file of its own too (cli/edit-look.mjs): the theme
  // pick and the brand-themes switch, and browsing and marking what the
  // marketplaces offer a deck to wear — themes, design systems, fonts. They
  // want the deck's text and the two ways of writing it, the undo stack, the
  // event channel, and the quiet-write latch, and nothing else of editMain's.
  registerLookRoutes(routes, {
    readDeck, applyEdit, writeDeck, history, broadcast, deckPath,
    // a quiet pick or mark updates the page that asked: no reload for it
    quiet: (html) => { quietWrite = html; },
  });

  // Handing the deck over is a third (cli/edit-handover.mjs): export, the
  // bundle estimate, the inspector's read, and publish. None of them edits
  // the deck; they read it, write files beside it or push it, and own their
  // own in-flight flags.
  registerHandoverRoutes(routes, {
    readDeck, deckPath, root, broadcast, gitQueue,
    gitOn: () => gitOn,
    onExport: (job) => { exportJob = job; },
  });

  // And git (cli/edit-git.mjs): the commit window and the deck's history. The
  // commit bookkeeping stays here, because the timer, the agent's commits and
  // the exit commit share it; the routes reach it through what is handed in,
  // and the `let`s among it only through getters and setters.
  registerGitRoutes(routes, {
    readDeck, history, broadcast, deckPath, deckRel, root,
    gitOn: () => gitOn,
    agentPref: () => agentPref,
    folderAsk,
    subjectsOff, describer,
    commitState, measureDirty, resetEpisode, alsoNow, alsoRels, attrRel,
    pendingAttr: () => pendingAttr,
    clearPendingAttr: () => { pendingAttr = null; },
    dismissNag: () => { nagDismissed = true; },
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
  registerTranslateRoutes(routes, { deckPath, broadcast });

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
    [EDIT_ROUTES.getTtsProxy, ttsProxy],
    [EDIT_ROUTES.postTtsProxy, ttsProxy],
    // the lip-sync bridge, on this origin (#520): `/deck/lipsync/ping`, `/viseme`, `/video`
    // the audio a POST carries is binary and can pass the body cap, so it
    // streams through unread, like /deck/edit/narration/record's
    [EDIT_ROUTES.getLipSyncProxy, lipsyncProxy],
    [EDIT_ROUTES.postLipSyncProxy, lipsyncProxy],
  ].map(([route, handler]) => ({ route, method: route.method, prefix: route.path, handler, beforeBody: true }));

  // the deck's channel and the shared review routes, beside this server's own
  for (const [key, handler] of deck.routes) routes.set(key, handler);
  for (const key of [routeKey(EDIT_ROUTES.getReviewComments), routeKey(EDIT_ROUTES.postReviewComments), routeKey(EDIT_ROUTES.postReviewSubmit)]) {
    routes.set(key, ({ req, res, url, body }) => review.handle(req, res, url, body ?? ''));
  }
  // The upstream routes are REGISTERED ONLY when the deck is a tracked file in
  // a clone whose branch tracks something (NO_TRUST#UPSTREAM): on a deck you
  // were emailed they are not refused, they do not exist. The gate holds their POSTs
  // to this server's own page (an `Origin` that is this server, plus the
  // session), and the check is repeated here, beside what it protects:
  // presenter chrome must not be able to fast-forward the presenter's
  // repository.
  if (upstream) {
    routes.set(routeKey(EDIT_ROUTES.getUpstream), ({ json }) => json(200, { ok: true, ...upstreamStatus, pull: pullOffer() }));
    routes.set(routeKey(EDIT_ROUTES.postUpstreamCheck), ({ req, res, json }) => {
      if (!isOwnOrigin(req, actualPort)) { res.writeHead(403); res.end('forbidden'); return; }
      return refreshUpstream().then(() => json(200, { ok: true, ...upstreamStatus, pull: pullOffer() }));
    });
  }
  if (pullArmed) {
    routes.set(routeKey(EDIT_ROUTES.postUpstreamPull), ({ req, res, json }) => {
      if (!isOwnOrigin(req, actualPort)) { res.writeHead(403); res.end('forbidden'); return; }
      // The body is never read. No field of the request reaches git or the
      // filesystem; the repository, the branch and `@{upstream}` are all
      // constants resolved before the server existed.
      return doPull().then((out) => json(out.ok ? 200 : (out.http ?? 409), out));
    });
  }

  const allHandlers = new Map([...routes, ...PREFIX_ROUTES.map(({ route, handler }) => [routeKey(route), handler])]);
  const routeDefinitions = checkEditRouteHandlers(allHandlers, { upstream: !!upstream, pullArmed });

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
      if (noTrust || !editorVersion || (url.searchParams.has('v') && url.searchParams.get('v') !== editorVersion)) {
        res.writeHead(404); res.end('not found'); return;
      }
      const map = url.pathname.endsWith(".map");
      let bytes;
      try { bytes = readFileSync(editorFile + (map ? '.map' : '')); }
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
        if (relay.handle(req, res, url, body)) return;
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
      if (stopping) return json(503, { ok: false, error: 'the edit server is shutting down' });
      // no-trust mode: nothing that writes answers, whatever it was aimed at
      if (noTrust && WRITE_FAMILY(url.pathname)) {
        return json(403, { ok: false, noTrust: true, error: 'this deck is open without trust — nothing here changes it' });
      }
      // locked: no edit route writes, whatever it was aimed at — the POSTs
      // that still answer are the lock itself, so it can be lifted, and the
      // stops, which write nothing and end a job started before the lock
      if (locked && req.method === 'POST' && url.pathname.startsWith('/deck/edit/') && !UNLOCKED_POSTS.has(url.pathname)) {
        return json(423, { ok: false, locked: true, error: 'the deck is locked — unlock it from the palette or the lock chip' });
      }
      // an agent is working on a fix held for review: the file is its until it
      // is put back, and a write made now would be undone by that (#907)
      if (holding && req.method === 'POST' && url.pathname.startsWith('/deck/edit/') && !UNLOCKED_POSTS.has(url.pathname)
          && url.pathname !== '/deck/edit/candidate/discard') {
        return json(409, { ok: false, error: 'a fix is being prepared for review — wait for it, or stop the agent' });
      }
      // a translation takes its structure from its source (TRANSLATIONS):
      // the routes that change it are refused here, naming the file to use
      if (req.method === 'POST') {
        const refused = structureRefusal(deckPath, url.pathname);
        if (refused) {
          // said on the page however the write was sent: its one button opens the source
          broadcast('translate', { state: 'refused', ...refused });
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

  const actual = await listenTakingOverIfNeeded(server, port, host);
  actualPort = actual;
  gitEventsReady = true;
  // the addresses a phone may dial (--remote): the one printed below, and the
  // one --host named
  if (token) lanHosts = [...new Set([lanAddress() ?? host, host])].map((h) => `${h}:${actual}`.toLowerCase());
  // for a second decklight that wants this port: how it asks this one to stop
  writeRunFile(actual, session);
  process.on('exit', () => removeRunFile(actual));
  // `decklight narrate --mic` runs this same server in-process and needs to know
  // WHICH port it ended up on (a taken --port moves to the next free one) and
  // to print its own banner instead of the authoring one.
  if (onListen) onListen({ port: actual, deckUrl, server });
  else if (noTrust) {
    // Before the first slide renders, not after — the point of the label is
    // to be able to decide not to open it. The audience is looking at the
    // deck; none of this goes on the page.
    console.log(`decklight · ${basename(deckPath)} on http://127.0.0.1:${actual}${deckUrl} — no trust: its code stripped, CSP enforced. Ctrl-C stops`);
    console.log(`  serving ${root} — ${rootArg ? '--root as given' : "the deck's own directory"};`
      + ' dotfiles and non-deck file types refused; every edit route refuses, nothing is written');
    printLabel();
    if (upstream) {
      console.log(`  upstream: tracking ${upstream.upstream} — ${intervalMs ? `checking every ${intervalMs / 60000} min` : 'checked when asked'}`
        + (pullArmed ? ', update control ON (--upstream-pull)' : ''));
      if (!pullArmed && args.includes('--upstream-pull') && token) {
        console.log('  upstream: --remote is on — the update control is off; pull from your own terminal');
      }
    } else if (suppressed && suppressed !== 'write mode') {
      console.log(`  upstream: not checked — ${suppressed}`);
    }
    // Reported UNDER the label and never inside it: a plugin is not in the
    // file. Naming which plugins read the speaker notes is the other half of
    // `needs: ["notes"]` being a declaration rather than a silent grant.
    for (const pl of chrome.plugins) {
      console.log(`  chrome: ${pl.name} (${pl.slot}) — yours, not in the deck`
        + `${pl.needs.includes('notes') ? '; reads your speaker notes' : ''}`);
    }
    for (const r of chrome.refused) {
      console.log(`  chrome: ${r.name} REFUSED — not loaded, the deck plays without it`);
      console.log(`    ${r.reason.replace(/\n/g, '\n    ')}`);
    }
    if (audited.strict) {
      const n = audited.report.counts.unaccounted, h = audited.report.counts.handlers;
      if (signature.state !== UNSIGNED && !isVerified(signature)) console.log('  the signature did not verify — serving strict');
      const removed = [
        n ? `${n} unaccounted script block${n === 1 ? '' : 's'}` : '',
        h ? `${h} executable attribute${h === 1 ? '' : 's'}` : '',
      ].filter(Boolean).join(' and ');
      console.log(removed
        ? `  ${removed} stripped — serving strict. The file on disk is untouched`
        : `  nothing to strip — this deck is served exactly as ${container ? 'the container carries it' : 'it was read from disk'}`);
    }
  } else if (process.env.DECKLIGHT_BANNER) {
    // The port is reported rather than assumed: `listenTakingOverIfNeeded` can
    // land somewhere other than the port `open` resolved, and the URL on the
    // banner has to be the one that actually answers.
    console.log(readyLine({
      url: `http://127.0.0.1:${actual}${deckUrl}`,
      keys: 'Ctrl-C stops',
    }));
  } else console.log(`decklight · ${basename(deckPath)} on http://127.0.0.1:${actual}${deckUrl} — editing on, ${process.platform === 'darwin' ? '⌘Z' : 'Ctrl+Z'} undo, A agent, / everything else. Ctrl-C stops`);
  if (token) {
    console.log(`  remote: listening on ${host} — http://${lanAddress() ?? host}:${actual}/deck/remote?t=${token}`);
    console.log('  off this machine ONLY /deck/remote/* answers, with that token — the deck itself does not');
  }
  // The upstream, said once at startup and then only when it CHANGES. `up to
  // date` every ten minutes for an hour is noise that trains people to stop
  // reading the terminal — which is where the ingredients label lives. Kicked
  // AFTER the last startup line and never awaited: nothing about it can delay
  // the server coming up or hang a talk on a remote that is down.
  if (upstream) {
    const tick = () => refreshUpstream().then((st) => {
      if (st.state !== lastReported) {
        lastReported = st.state;
        console.log(`  upstream: ${st.message}`);
      }
    }).catch(() => {});
    tick();
    // unref'd so a Ctrl-C exits now rather than after an in-flight fetch.
    // `--upstream-every 0` keeps the manual check and drops only the timer.
    if (intervalMs > 0) setInterval(tick, intervalMs).unref();
  }

  // Did somebody review this deck? Asked ONCE, after the last startup line,
  // detached and never awaited — the update-check shape: nothing about it can
  // delay the server coming up or hang authoring on a remote that is down. It
  // is a fetch the author did not type, which is why it is the sanctioned
  // exception cli/git.mjs names, why it is never on a timer, and why it is
  // nowhere near the SIGINT path (finalCommit above says what lives there and
  // why nothing else may).
  if (!onListen && !noTrust) {
    const skipped = reviewCheckSuppressed({ args });
    if (skipped) {
      startup('reviews', `not checked — ${skipped}`, `  reviews: not checked — ${skipped}`);
    } else {
      gitQueue.run(() => reviewsWaiting(deckPath))
        .then((r) => {
          const line = reviewLine(r, { deck: relative(process.cwd(), deckPath) || basename(deckPath) });
          if (line) startup('reviews', line.replace(/^reviews:\s*/, ''), `  ${line}`);
        })
        .catch(() => {});
    }
    // Are the marketplaces behind their sources? Only when the author turned
    // the auto-check on (SPEC MARKETPLACES_SCREEN), at most once in its
    // window, and the same detached shape: the deck is told when the answer
    // lands and offers it; a source that does not answer is said on the
    // screen, never here.
    autoCheckInBackground({ broadcast }).then((rec) => {
      const behind = rec?.marketplaces.filter((r) => r.state === 'behind') ?? [];
      if (behind.length) startup('marketplaces', `${behind.map((r) => r.name).join(', ')} out of date`, `  marketplaces: ${behind.map((r) => r.name).join(', ')} out of date — / → Marketplaces… updates ${behind.length === 1 ? 'it' : 'them'}`);
    });
  }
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
