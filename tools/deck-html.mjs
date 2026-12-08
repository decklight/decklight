// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The editor, checks, video, and voiceover share the stage’s slide addresses.

import { parseHtmlTree } from '../shared/html-tokens.mjs';
import { decodeHtmlEntities, TEXT_ENTITIES } from '../shared/html-entities.mjs';
import { escapeHtml } from '../shared/escape.mjs';
import { PAUSE_MARK, CLICK_MARK, hasWords, notesMarks } from '../shared/sentences.mjs';

export { htmlTokens, RAW_TEXT_ELEMENTS } from '../shared/html-tokens.mjs';

/**
 * A section's `<aside class="notes">`. Capture group [1] is the inner HTML (what
 * voiceover pulls); the whole match is what edit tests for and replaces.
 */
export const NOTES_ASIDE = /<aside class="notes">([\s\S]*?)<\/aside>/;

/**
 * The deck's language: `<html lang>`, as written (`fr`, `pt-BR`), or null.
 * It is what the voice is asked to speak (SPEC PRESENTING_VOICE) and what
 * captions and lip-sync are cut for, so it is read here, once, from the file.
 */
export const deckLang = (html) => {
  const m = /<html\b[^>]*?\slang\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(String(html ?? ''));
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim() || null;
};

const SECTION = '<section';
const hasClass = (node, name) => readAttrs(node.attrs).class?.split(/\s+/).includes(name);

function* outsideTemplates(root) {
  const pending = [...root.children].reverse();
  while (pending.length) {
    const node = pending.pop();
    yield node;
    if (node.tag !== 'template' && node.tag !== 'section') {
      for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]);
    }
  }
}

/** Find the same direct stage children as the browser. Also accept source fragments. */
export function deckSections(html) {
  const tree = parseHtmlTree(html);
  const candidates = [...outsideTemplates(tree)];
  const deck = candidates.find((node) => hasClass(node, 'decklight'));
  const stage = deck?.children.find((node) => hasClass(node, 'decklight-stage')) ?? deck;
  const slides = (stage?.children ?? candidates).filter((node) => node.tag === 'section');
  return {
    slides,
    stage,
    parked: (stage?.comments ?? tree.comments).filter(({ start, end }) =>
      /<section\b/i.test(html.slice(start, end))),
  };
}

/** Read-only bodies, in the same order used for editing and narration. */
export const sectionBodies = (html) => deckSections(html).slides
  .map(({ start, outerEnd }) => html.slice(start + SECTION.length, outerEnd));

/**
 * Is a `sectionBodies` entry a hidden slide? `data-hidden` on the open tag
 * (DECK_ANATOMY). File-side tools that produce one THING per slide — a video
 * frame, a voiceover file, a PDF page — skip it; tools that NUMBER slides —
 * comments, review anchors, history — do not, because a hidden slide keeps
 * its number exactly as it does in PowerPoint.
 */
export const isHiddenSection = (body) => /^[^>]*\sdata-hidden(?=[\s=>\/])/.test(body);

/**
 * A section body begins with the rest of the open tag. Return its contents,
 * excluding that tag and the section's own closing tag.
 */
export const sectionInner = (body) => {
  const src = String(body ?? '');
  const open = firstSection(src);
  return open ? src.slice(open.openEnd - SECTION.length, open.end - SECTION.length) : '';
};

/**
 * `indexOf` / `lastIndexOf`, case-insensitively, WITHOUT lower-casing the
 * haystack first. `s.toLowerCase().indexOf(x)` looks equivalent and is not:
 * lower-casing can change a string's length (U+0130 İ becomes two code units),
 * after which every index it returns is off by one per such character, and a
 * slice of the original at that index lands inside the tag it was aiming at.
 * The needles here are ASCII tag names, so a case-insensitive regex is exact.
 */
const literal = (needle) => new RegExp(needle.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'), 'gi');
export function indexOfCI(s, needle, from = 0) {
  const re = literal(needle);
  re.lastIndex = from;
  const m = re.exec(s);
  return m ? m.index : -1;
}
export function lastIndexOfCI(s, needle) {
  let at = -1;
  for (const m of s.matchAll(literal(needle))) at = m.index;
  return at;
}

/**
 * A slide's own text, as the fingerprint that anchors review comments sees it
 * (SPEC REVIEW) — the file-reading twin of `slideBody` in src/core/finder.js.
 *
 * Asides are dropped before anything else: a comment is about what the audience
 * sees, so an author rewriting their own speaker notes must not orphan every
 * comment on the slide. Scripts and styles go for the same reason the DOM side
 * filters them — they are machinery, not content.
 *
 * The two sides do NOT have to agree about spacing, because `fingerprint`
 * removes whitespace rather than collapsing it. They do have to agree about
 * what counts as content, which is what this shares with its DOM twin.
 */
export const slideText = (sectionBody) => String(sectionBody ?? '')
  .replace(/<aside\b[\s\S]*?<\/aside>/gi, ' ')
  .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
  .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ')
  .trim();

/**
 * A slide's title as the finder and the comment list both name it: the first
 * heading, else its opening words. The file-reading twin of `slideTitle`.
 */
export const slideHeading = (sectionBody, i) => {
  const h = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(sectionBody);
  const fromHeading = h ? slideText(h[1]) : '';
  return fromHeading || slideText(sectionBody).slice(0, 60) || `slide ${i + 1}`;
};

/** How long a slide's name may run in a commit subject before it is cut. */
export const SLIDE_NAME_MAX = 40;

/** `s` cut at a word to `max` characters, with an ellipsis when it was cut. */
const clip = (s, max = SLIDE_NAME_MAX) => {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '');
  const word = cut.replace(/\s+\S*$/, '');
  return `${(word.length >= max / 2 ? word : cut).replace(/[\s,;:.–—-]+$/, '')}…`;
};

/**
 * What a commit subject calls a slide (PRESENTING_EDITING, git autocommit): its
 * heading in quotes, else a few words that describe it: a diagram's
 * `aria-label`, its opening words, or its layout. Never its number, which stops
 * being true the moment a slide is inserted above it, and leaves `git log`
 * pointing at the wrong slide a day later. `sectionBody` is a `sectionBodies`
 * entry, open tag's attributes and all.
 */
export const slideName = (sectionBody) => {
  const body = String(sectionBody ?? '');
  const inner = sectionInner(body);
  const h = /<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(inner);
  const heading = h ? slideText(h[1]) : '';
  if (heading) return `"${clip(heading)}"`;
  const label = /<(?:svg|figure|img)\b[^>]*?\s(?:aria-label|alt)="([^"]+)"/i.exec(inner);
  if (label && slideText(label[1])) return `the "${clip(slideText(label[1]), SLIDE_NAME_MAX - 8)}" diagram`;
  const words = slideText(inner.replace(/<svg\b[\s\S]*?<\/svg>/gi, ' ')).split(' ').slice(0, 6).join(' ');
  if (words) return `the slide "${clip(words, SLIDE_NAME_MAX - 10)}"`;
  const layout = /^[^>]*\sdata-layout="([a-z-]+)"/i.exec(body)?.[1];
  return layout ? `the ${layout} slide` : 'an empty slide';
};

/**
 * Several slides' names as one phrase: `"A"`, `"A" and "B"`, or `"A" and 2
 * other slides` when naming them all would crowd the subject out.
 */
export const slideNamesPhrase = (names) => {
  const ns = [...new Set(names.filter(Boolean))];
  if (ns.length <= 1) return ns[0] ?? '';
  if (ns.length === 2) return `${ns[0]} and ${ns[1]}`;
  return `${ns[0]} and ${ns.length - 1} other slides`;
};

/**
 * A trailing ` on <slides>` as subjects name them, the old numbered way or
 * by `slideNamesPhrase`, so a draft can swap where a fix landed for the slides
 * it actually landed on.
 */
const ONE_NAME = String.raw`(?:"[^"]*"|the slide "[^"]*"|the "[^"]*" diagram|the [a-z-]+ slide|an (?:empty|untitled) slide)`;
export const SLIDES_TAIL = new RegExp(String.raw`\s+on (?:slides? [\d, and]+|the deck|${ONE_NAME}(?: and (?:${ONE_NAME}|\d+ other slides))?)$`);

/**
 * Speaker-note HTML as plain text: tags out, entities back, whitespace flat.
 *
 * The runtime gets this for free from `textContent`; a tool reading the FILE
 * has to do it, and has to do it the same way or the two disagree about what a
 * segment says — an `&mdash;` the deck shows as a dash was once spoken, and
 * hashed, as the letters of its name.
 *
 * ⟨PAUSE⟩ (#560) goes too, by default — this is the text that is SPOKEN and
 * SHOWN. `{ marks: true }` keeps it, spaced as a word of its own, for the
 * callers to whom it is part of the take: the hash that decides a slide is
 * stale (a moved pause is a re-record, since a recording bakes it), the
 * synthesis core, and the `.txt` script written beside the audio.
 */
export const cleanNotes = (s, { marks = false } = {}) => decodeNoteEntities(readNotes(s)
  .replaceAll(CLICK_MARK, ' ')
  .replaceAll(PAUSE_MARK, marks ? ` ${PAUSE_MARK} ` : ' ')
  .replace(/<[^>]+>/g, ' '))
  .replace(/\s+/g, ' ')
  .trim();

/**
 * A slide's notes markup with every marker in its one canonical form, the way
 * the runtime reads them: brackets written as entities are brackets, and
 * `[pause]`, `<click>`, `<slow>…</slow>` and the rest are `⟨PAUSE⟩`,
 * `⟨CLICK⟩`, `⟨SLOW⟩…⟨/SLOW⟩` (shared/sentences.mjs `notesMarks`). Everything
 * that splits the raw file on a marker reads it through this first.
 */
export const readNotes = (s) => notesMarks(markBrackets(s));

/**
 * A marker's angle brackets written as entities — `&#10216;CLICK&#10217;`,
 * `&lang;PAUSE&rang;` — as the brackets themselves. The browser reads them that
 * way (`textContent` decodes), so a tool splitting the raw FILE on ⟨CLICK⟩ has
 * to as well, before it splits, or the two count different beats.
 */
export const markBrackets = (s) => String(s ?? '')
  .replace(/&(?:#10216|#x27e8|lang);/gi, '⟨')
  .replace(/&(?:#10217|#x27e9|rang);/gi, '⟩');

// The named entities prose in a note actually uses. A browser knows ~2,000;
// these are the ones an author (or an agent writing HTML) reaches for, and one
// not listed is left as written rather than guessed at.
const NAMED = {
  ...TEXT_ENTITIES,
  mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  laquo: '«', raquo: '»', lang: '⟨', rang: '⟩', larr: '←', rarr: '→', uarr: '↑',
  darr: '↓', harr: '↔', crarr: '↵', times: '×', middot: '·', bull: '•', deg: '°',
  copy: '©', reg: '®', trade: '™', eacute: 'é', egrave: 'è', agrave: 'à', ccedil: 'ç',
};

/**
 * Entities in note text decoded as a browser decodes them: numeric refs and
 * the named set above, in ONE pass — so `&amp;lt;` is `&lt;`, exactly like a
 * parser. Runs after tags are stripped, so escaped markup survives as text.
 */
export const decodeNoteEntities = (s) => decodeHtmlEntities(s, { named: NAMED, caseSensitive: true });

/**
 * A slide's notes split into the ⟨CLICK⟩ segments that become FILES, or null
 * when there are not enough to be worth segmenting.
 *
 * Lives here rather than in tools/voiceover.mjs — which cannot be imported at
 * all, it arg-parses and exits at load — so the runtime's
 * `segmentFileIndex` can be tested against the very function that names the
 * files it is predicting. Those two disagreeing is a silent bug: the runtime
 * keeps empty segments (segment k must line up with build step k) and this
 * drops them (it is naming files), so a ⟨CLICK⟩ at the start of a note shifts
 * every filename by one.
 *
 * An empty segment is dropped rather than recorded as silence — a ⟨CLICK⟩ at
 * the very start or end of a note is punctuation, not a beat. So is one that
 * is nothing but ⟨PAUSE⟩ or audio tags: a hold, or direction, with no words
 * has no take to be baked into (`hasWords`).
 */
export const notesSegments = (notes, { marks = false } = {}) => {
  const parts = readNotes(notes).split(CLICK_MARK)
    .map((part) => cleanNotes(part, { marks }))
    .filter((part) => hasWords(part));
  return parts.length > 1 ? parts : null;
};

/**
 * Locate slide n (1-based) for an offset-preserving rewrite. Each pair holds
 * the bytes before and including its opening "<section", then its own body.
 * The caller replaces parts[idx] and joins the original pieces back together.
 */
export function locateSlide(html, n) {
  const { slides } = deckSections(html);
  const node = slides[n - 1];
  if (!node) throw new Error('no slide ' + n + ' (deck has ' + slides.length + ')');
  const parts = [''];
  let at = 0;
  for (const slide of slides) {
    const bodyStart = slide.start + SECTION.length;
    parts.push(html.slice(at, bodyStart), html.slice(bodyStart, slide.outerEnd));
    at = slide.outerEnd;
  }
  parts.push(html.slice(at));
  return { parts, idx: 2 * n, start: node.start };
}

function firstSection(body) {
  return parseHtmlTree(SECTION + body).children[0];
}

/** Where a section body's own closing tag starts, or -1 if it has none. */
export function sectionCloseIndex(body) {
  const node = firstSection(body ?? '');
  return node?.end < node?.outerEnd ? node.end - SECTION.length : -1;
}

/**
 * One section's markup, re-indented to sit at `indent` in its new deck.
 *
 * A slide arrives with the indentation of the file it came from, and a deck is
 * a text file people read and diff — a block that lands four spaces out of
 * step is a diff nobody can review. Every line is shifted by the same amount,
 * so the section's own inner structure is preserved exactly.
 */
export function reindentSection(section, indent) {
  const lines = String(section).replace(/\s+$/, '').split('\n');
  // The section's own base indentation is NOT the first line's: a section read
  // out of a deck starts at `<section`, its leading whitespace having been the
  // previous line's. The closing tag sits at the base, and where there is none
  // to read, the shallowest line does.
  const closing = /^([ \t]*)<\/section>/.exec(lines[lines.length - 1])?.[1];
  const inner = lines.slice(1).filter((l) => l.trim());
  const own = closing ?? (inner.length
    ? inner.reduce((m, l) => {
      const w = /^[ \t]*/.exec(l)[0];
      return w.length < m.length ? w : m;
    }, /^[ \t]*/.exec(inner[0])[0])
    : '');
  return lines.map((l, i) => {
    if (i === 0) return indent + l.trimStart();
    return l.startsWith(own) ? indent + l.slice(own.length) : l;
  }).join('\n');
}

/**
 * A deck with `sections` inserted after slide `n` (0 puts them first).
 *
 * The sections are written as they arrive, only re-indented — a slide is
 * self-contained markup, which is what makes taking one from another deck a
 * paste rather than a merge.
 */
export function insertSectionsAfter(html, n, sections) {
  const list = sections.filter((x) => String(x ?? '').trim());
  if (!list.length) return html;
  if (n === 0) {
    const { slides, stage } = deckSections(html);
    if (!slides.length && stage && stage.end < stage.outerEnd) {
      const indent = /\n([ \t]*)$/.exec(html.slice(0, stage.start))?.[1] ?? '';
      const eol = html.includes('\r\n') ? '\r\n' : '\n';
      const block = list.map((sec) => reindentSection(sec, indent + '  ')).join('\n').replaceAll('\n', eol);
      const rest = html.slice(stage.openEnd);
      return html.slice(0, stage.openEnd) + eol + block + (/^\r?\n/.test(rest) ? '' : eol + indent) + rest;
    }
  }
  const { start, end, indent } = slideRange(html, n || 1);
  const block = list.map((sec) => reindentSection(sec, indent)).join('\n');
  if (n === 0) {
    const before = html.slice(0, start);
    const lineStart = before.lastIndexOf('\n') + 1;
    const prefix = before.slice(lineStart).trim() ? before + '\n' : before.slice(0, lineStart);
    return prefix + block + '\n' + indent + html.slice(start);
  }
  return html.slice(0, end) + '\n' + block + html.slice(end);
}

/**
 * Insert `fragment` right before the deck's LAST `</body>`. A bundled deck
 * inlines decklight.js, whose speaker-view popup template carries a literal
 * `</body>` that a first-match search would split mid-string, corrupting the
 * runtime. Returns null when there is no `</body>`, so each caller picks its
 * own fallback (bundle fails; shot appends).
 */
export function injectBeforeBodyEnd(html, fragment) {
  const at = lastIndexOfCI(html, '</body>');
  return at === -1 ? null : html.slice(0, at) + fragment + html.slice(at);
}

/** Raw source ranges of the direct element children, by the browser's child order. */
function childRanges(node, offset) {
  return (node?.children ?? []).map(({ tag, start, outerEnd }) => ({
    tag, start: start - offset, end: outerEnd - offset,
  }));
}

/** Top-level children of the body returned by locateSlide, with offsets into it. */
export function sectionChildRanges(seg) {
  const node = firstSection(seg);
  if (!node || (node.openEnd === SECTION.length + seg.length && !seg.endsWith('>'))) {
    throw new Error('malformed <section> tag');
  }
  return childRanges(node, SECTION.length);
}

/** Direct children of the element, with offsets into the original markup. */
export function elementChildRanges(el) {
  const node = parseHtmlTree(String(el ?? ''), { fragment: true }).children[0];
  return node?.start === 0 ? childRanges(node, 0) : [];
}

// ── what a slide carries (PRESENTING_EDITING, Moving) ─────────────────────

/**
 * What a slide carries rather than shows (DECK_ANATOMY): its notes, sources
 * and rehearsed time, and a script or a style. They stay where they are; an
 * element moves among the rest.
 */
export const carriedChild = (seg, r) => r.tag === 'script' || r.tag === 'style'
  || (r.tag === 'aside' && /^<aside\b[^>]*\bclass\s*=\s*["'][^"']*\b(?:notes|sources|rehearse)\b/i.test(seg.slice(r.start, r.end)));

/** A section body split into its open tag's attributes and everything after. */
export function splitOpenTag(body) {
  const src = String(body ?? '');
  let quote = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '>') {
      const attrs = src.slice(0, i).replace(/\/$/, '');
      return { attrs, close: src.slice(i - (src[i - 1] === '/' ? 1 : 0), i + 1), rest: src.slice(i + 1) };
    }
  }
  return { attrs: '', close: '>', rest: src };
}

/** `class="a" data-layout="split"` → `{ class: 'a', 'data-layout': 'split' }`. */
export function readAttrs(text) {
  const out = {};
  const re = /([:@\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  for (const m of String(text ?? '').matchAll(re)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  }
  return out;
}

export const writeAttrs = (attrs) => Object.entries(attrs)
  .map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${String(v).replace(/"/g, '&quot;')}"`))
  .join('');

/**
 * Rewrite slide `n`'s opening tag: every name in `clear` dropped, then `set`
 * written on. The slide's CONTENT is not touched — this is the tag only.
 *
 * Returns `{ html, replaced }`, where `replaced` is what the cleared names held
 * before, so the caller can say what it took away rather than only what it put.
 */
export function setSectionAttrs(html, n, { clear = [], clearIf = null, set = {} } = {}) {
  const { parts, idx } = locateSlide(String(html ?? ''), n);
  const { attrs, rest } = splitOpenTag(parts[idx]);
  const had = readAttrs(attrs);
  const replaced = {};
  for (const k of Object.keys(had)) {
    if (!clear.includes(k) && !clearIf?.(k)) continue;
    replaced[k] = had[k];
    delete had[k];
  }
  for (const [k, v] of Object.entries(set)) had[k] = v;
  parts[idx] = `${writeAttrs(had)}>${rest}`;
  return { html: parts.join(''), replaced };
}

// ── whole-slide operations: new · duplicate · delete · reorder ─────────────
// The slide bar's five verbs, as string transforms over the deck FILE rather
// than over a parsed DOM — the same reason every other file-side edit here is
// (SPEC DECK_ANATOMY): the file is what an author reads and diffs, so moving a
// slide has to hand back the bytes they typed, not a re-serialisation of them.
//
// Numbering is by SOURCE ORDER throughout. A hidden slide is a slide here,
// exactly as it is for comments, review anchors and history — `isHiddenSection`
// is for tools that produce one THING per slide, and none of these do.

/**
 * Slide `n`'s source range in the deck: `[start, end)`, spanning its
 * `<section` through its own `</section>`, plus the indentation the line it
 * opens on sits at.
 *
 * The two offsets are what makes a move a MOVE — the section's bytes are cut
 * and pasted rather than rebuilt, so duplicating a slide or swapping two of
 * them changes nothing whatever about the slides themselves.
 */
export function slideRange(html, n) {
  const src = String(html ?? '');
  const { slides } = deckSections(src);
  const slide = slides[n - 1];
  if (!slide) throw new Error('no slide ' + n + ' (deck has ' + slides.length + ')');
  const { start, end, outerEnd } = slide;
  if (end === outerEnd) throw new Error('slide ' + n + ': no </section> to work with');
  return { start, end: outerEnd, indent: /\n([ \t]*)$/.exec(src.slice(0, start))?.[1] ?? '' };
}

/**
 * The section a `new` slide inserts. Written at zero indentation and moved
 * into place by `reindentSection`, so it lands level with its neighbours in a
 * deck whose sections sit inside `<div class="decklight">` and in one whose
 * sections sit at the left margin alike.
 */
export const BLANK_SLIDE = `<section>
  <h2>New slide</h2>
  <p>Say something here.</p>
  <aside class="notes"></aside>
</section>`;

/** A deck with a blank slide inserted after slide `after`. */
export const insertBlankSlide = (html, after) =>
  insertSectionsAfter(String(html ?? ''), after, [BLANK_SLIDE]);

/**
 * A deck with slide `n` copied to sit right after itself.
 *
 * The copy is BYTE-IDENTICAL, not reindented: it is going in at the same
 * indentation it came out of, and a duplicate that differs from its original
 * by a space is a diff that says something happened when nothing did.
 */
export function duplicateSlide(html, n) {
  const src = String(html ?? '');
  const { start, end, indent } = slideRange(src, n);
  const copy = src.slice(start, end);
  return src.slice(0, end) + '\n' + indent + copy + src.slice(end);
}

/**
 * A deck with slide `n` removed — and with the line it sat on removed too.
 *
 * Cutting the section alone would leave its newline and its indentation
 * behind as a blank line that nobody typed, and the next `git diff` would
 * carry it. The newline taken is the one BEFORE the slide, so the newline
 * that ends the slide goes on ending whatever now follows it.
 */
export function deleteSlide(html, n) {
  const src = String(html ?? '');
  const { start, end } = slideRange(src, n);
  const before = /\n[ \t]*$/.exec(src.slice(0, start));
  if (before) return src.slice(0, before.index) + src.slice(end);
  // slide 1 of a deck that opens on it (no line above to take): drop the
  // break that followed it instead, so the next slide moves up to the top.
  const after = /^[ \t]*\n/.exec(src.slice(end));
  return src.slice(0, start) + src.slice(end + (after ? after[0].length : 0));
}

/**
 * A deck with slides `a` and `b` swapped, each landing at the OTHER'S
 * indentation (`reindentSection`) rather than carrying its own along.
 *
 * In the ordinary deck, where both sit at the same depth, that is a no-op and
 * the two sections are exchanged byte for byte. It matters for the deck it is
 * not: a slide pasted in at the wrong depth must not drag that depth up the
 * file with it every time somebody presses the reorder key.
 */
export function swapSlides(html, a, b) {
  const src = String(html ?? '');
  const [lo, hi] = a < b ? [a, b] : [b, a];
  if (lo === hi) return src;
  const first = slideRange(src, lo);
  const second = slideRange(src, hi);
  // The destination's own leading whitespace is already in the deck — it sits
  // before `start` — so the moved section is reindented and then has its FIRST
  // line's indentation taken off again, or every swap would push the pair one
  // level deeper than the one before it.
  const moved = (text, indent) => reindentSection(text, indent).replace(/^[ \t]*/, '');
  return src.slice(0, first.start)
    + moved(src.slice(second.start, second.end), first.indent)
    + src.slice(first.end, second.start)
    + moved(src.slice(first.start, first.end), second.indent)
    + src.slice(second.end);
}

/**
 * `markup` written at `indent`: every line but the first shifted by it, and
 * the lines inside a `<pre>` left exactly as they are, because there the
 * leading spaces are the code's own and a reindent would put them on screen.
 * A slide written on one line (`indent === null`) keeps the markup as given.
 */
function indentMarkup(markup, indent) {
  const lines = String(markup).replace(/^\s*\n|\s+$/g, '').split('\n');
  if (indent === null) return lines.join('\n');
  let inPre = 0;
  return lines.map((line, i) => {
    const out = i === 0 || inPre > 0 || !line.trim() ? line : indent + line;
    inPre += (line.match(/<pre\b/gi)?.length ?? 0) - (line.match(/<\/pre\s*>/gi)?.length ?? 0);
    return out;
  }).join('\n');
}

/**
 * A deck with `markup` (one element or several siblings, written at zero
 * indentation) inserted into slide `slide`, after top-level child `index`:
 * the same addressing the element-edit routes use (`sectionChildRanges`).
 *
 * `index === null` means "on the slide": the markup goes after the last
 * content child and BEFORE the asides, so whatever is added to a slide that
 * has speaker notes lands on the slide and not inside the notes, where the
 * audience would never see it (DECK_ANATOMY: notes, sources and rehearse are
 * all `<aside>` siblings at the end of a section). An explicit `index` is
 * the author's choice, even one that names an aside.
 *
 * The markup lands on its own line at the indentation of the child it
 * follows, its later lines shifted with it (`indentMarkup`), so a list or a
 * diagram reads in the file as if it had been typed there.
 *
 * Returns `{ html, index }`: the caller has to be able to tell the browser
 * which child the new element IS, since every element route addresses by
 * position and everything after the insertion has just shifted.
 */
export function insertElement(html, slide, index, markup) {
  const deck = String(html ?? '');
  const { parts, idx } = locateSlide(deck, slide);
  const seg = parts[idx];
  const ranges = sectionChildRanges(seg);
  // the whitespace a child's own line begins at, or null when it does not
  // begin a line (a slide written on one line stays on one line)
  const indentOf = (r) => (r ? /\n([ \t]*)$/.exec(seg.slice(0, r.start))?.[1] ?? null : null);

  if (index !== null && index !== undefined && !ranges[index]) {
    throw new Error(`slide ${slide}: no element at index ${index} (has ${ranges.length})`);
  }
  let at;         // offset in `seg` to insert at
  let position;   // the new element's child index once it is in
  if (index === null || index === undefined) {
    let k = ranges.length;
    while (k > 0 && ranges[k - 1].tag === 'aside') k--;
    position = k;
    at = k > 0 ? ranges[k - 1].end : seg.indexOf('>') + 1;
  } else {
    position = index + 1;
    at = ranges[index].end;
  }
  // a slide with no children to read it from: the section's own, plus two
  const sectionIndent = /\n([ \t]*)$/.exec(parts[idx - 1].slice(0, -SECTION.length))?.[1];
  const indent = indentOf(ranges[Math.max(0, position - 1)]) ?? indentOf(ranges[0])
    ?? (!ranges.length && sectionIndent !== undefined && seg.includes('\n') ? `${sectionIndent}  ` : null);
  const block = indentMarkup(markup, indent);
  parts[idx] = seg.slice(0, at) + (indent === null ? block : `\n${indent}${block}`) + seg.slice(at);
  return { html: parts.join(''), index: position };
}

/**
 * A deck with `<img src alt>` inserted into slide `slide`, after top-level
 * child `index`: `insertElement`, whose placement it keeps (`null` is after
 * the last content child and before the asides).
 */
export function insertImage(html, slide, index, { src = '', alt = '' } = {}) {
  return insertElement(html, slide, index, `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`);
}

/**
 * The whitespace node `at` (an offset into `seg`) begins its line at, or null
 * when something else stands before it on that line (a slide written on one
 * line stays on one line).
 */
const lineIndent = (seg, at) => /\n([ \t]*)$/.exec(seg.slice(0, at))?.[1] ?? null;

/**
 * Where the node at `path` below slide `slide`'s top-level child `index` is:
 * the slide's parts, its segment, and the node's `[start, end)` in it. A path
 * the file does not have throws.
 */
function nodeRange(html, slide, index, path = []) {
  const { parts, idx } = locateSlide(html, slide);
  const seg = parts[idx];
  const ranges = sectionChildRanges(seg);
  const top = ranges[index];
  if (!top) throw new Error(`slide ${slide}: no element at index ${index} (has ${ranges.length})`);
  let { tag, start, end } = top;
  for (const n of path) {
    const kid = elementChildRanges(seg.slice(start, end))[n];
    if (!kid) throw new Error(`slide ${slide} #${index}: no element at ${path.join('.')}`);
    tag = kid.tag;
    end = start + kid.end; start += kid.start;
  }
  return { parts, idx, seg, tag, start, end };
}

/**
 * A deck with `markup` (one element, written at zero indentation) put INSIDE
 * the node at `path` below slide `slide`'s top-level child `index` (`[]`: the
 * child itself), as its own child: after its element child `after`, first
 * with `after === -1`, last with `after` null (or past its last child). The
 * markup lands on its own line at its new siblings' indentation, or two
 * spaces in from the node's own when it has none, the way `insertElement`
 * writes onto a slide.
 *
 * Returns `{ html, path }`: where the new node is below `index`, since the
 * element routes address a node inside one by that path.
 */
/**
 * @param {string} html
 * @param {number} slide
 * @param {number} index
 * @param {{path?: number[], markup?: string, after?: number}} [options]
 */
export function insertInElement(html, slide, index, { path = [], markup, after = null } = {}) {
  const { parts, idx, seg, tag, start, end } = nodeRange(String(html ?? ''), slide, index, path);
  const kids = elementChildRanges(seg.slice(start, end)).map((k) => ({ start: start + k.start, end: start + k.end }));
  let at; let position; let text;
  if (!kids.length) {
    const own = lineIndent(seg, start);
    const indent = own === null ? null : `${own}  `;
    const close = seg.lastIndexOf('</', end - 1);
    if (close <= start) throw new Error(`slide ${slide} #${index}: nothing can go inside a <${tag}>`);
    position = 0;
    const block = indentMarkup(markup, indent);
    // the close tag keeps a line of its own when it had one
    const closeLine = /\n[ \t]*$/.exec(seg.slice(start, close));
    if (indent === null) { at = close; text = block; }
    else if (closeLine) { at = start + closeLine.index; text = `\n${indent}${block}`; }
    else { at = close; text = `\n${indent}${block}\n${own}`; }
  } else if (after === -1) {
    const indent = lineIndent(seg, kids[0].start);
    at = kids[0].start;
    position = 0;
    const block = indentMarkup(markup, indent);
    text = indent === null ? block : `${block}\n${indent}`;
  } else {
    const k = Number.isInteger(after) && after >= 0 && after < kids.length ? after : kids.length - 1;
    const indent = lineIndent(seg, kids[k].start);
    at = kids[k].end;
    position = k + 1;
    const block = indentMarkup(markup, indent);
    text = indent === null ? block : `\n${indent}${block}`;
  }
  parts[idx] = seg.slice(0, at) + text + seg.slice(at);
  return { html: parts.join(''), path: [...path, position] };
}

/**
 * A deck with slide `slide`'s top-level child `index` wrapped in a
 * `<div class="column">`, its lines two spaces further in (a `<pre>`'s own
 * lines kept as they are): what a column that is one bare block (a lone list,
 * a picture) needs before anything can go in it beside that block. The class
 * keeps the look the bare block had (COMPARISON_SLIDES): its blocks take the
 * column's whole width, where a plain `<div>`'s are sized to their content.
 */
export function wrapInDiv(html, slide, index) {
  const { parts, idx, seg, start, end } = nodeRange(String(html ?? ''), slide, index);
  const own = lineIndent(seg, start);
  const el = seg.slice(start, end);
  const wrapped = own === null ? `<div class="column">${el}</div>` : `<div class="column">\n${own}  ${indentMarkup(el, '  ')}\n${own}</div>`;
  parts[idx] = seg.slice(0, start) + wrapped + seg.slice(end);
  return parts.join('');
}
