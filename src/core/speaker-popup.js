// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The speaker view's popup (PRESENTING): its document, and the script that
// runs in it. speaker.js opens the window, installs the bridge on the deck,
// and writes this document into it with document.write — synchronous
// parsing, which the bridge handshake relies on.
//
// The popup is another window with no access to the bundle's modules, so its
// script is serialised: speakerPopupMain and the two helpers it shares with
// the deck (stepFontSize, speakerKeyAction, in speaker.js) are ordinary
// functions here, turned into text in one place, speakerPopupDocument. They
// reach the popup as arguments, not by name, so the minifier's renaming
// cannot break the link. Nothing in them may reach outside its own body.

import { escapeHtml } from '../../shared/escape.mjs';

/**
 * The popup's script. Runs in the popup window, never in the deck.
 * @param {{ FONT_SIZES: number[], fontPx: number }} cfg
 * @param {typeof import('./speaker.js').stepFontSize} stepFontSize
 * @param {typeof import('./speaker.js').speakerKeyAction} speakerKeyAction
 */
function speakerPopupMain(cfg, stepFontSize, speakerKeyAction) {
  const opener = window.opener;
  let api = null;
  const $ = (s) => document.querySelector(s);
  const start = Date.now();
  let t0 = start;
  setInterval(() => {
    const s = Math.floor((Date.now() - t0) / 1000);
    $('#timer').textContent = String(Math.floor(s/60)).padStart(2,'0') + ':' + String(s%60).padStart(2,'0');
  }, 500);
  $('#resetTimer').onclick = () => { t0 = Date.now(); };
  // ── rehearsal timings: seconds per slide while recording, saved on stop ──
  const rec = { on: false, since: 0, cur: null, spent: [] };
  const fmt = (s) => String(Math.floor(s/60)).padStart(2,'0') + ':' + String(Math.floor(s%60)).padStart(2,'0');
  let plan = [];
  const tick = () => {
    if (!rec.on || rec.cur == null) return;
    const live = rec.spent.slice(); live[rec.cur - 1] = (live[rec.cur - 1] || 0) + (Date.now() - rec.since) / 1000;
    const planned = plan[rec.cur - 1] || 0;
    const total = live.reduce((a, b) => a + (b || 0), 0);
    const plannedTotal = plan.reduce((a, b) => a + (b || 0), 0);
    const spent = live[rec.cur - 1] || 0;
    const over = planned && spent - planned > 5;
    $('#pace').textContent = 'slide ' + rec.cur + ' · ' + fmt(spent) + (planned ? ' / ' + fmt(planned) : '')
      + (over ? ' · ' + fmt(spent - planned) + ' over' : '') + ' · total ' + fmt(total) + (plannedTotal ? ' / ' + fmt(plannedTotal) : '');
    $('#pace').classList.toggle('over', !!over);
  };
  setInterval(tick, 500);
  const arrive = (slide) => {
    if (!rec.on) return;
    if (rec.cur != null) rec.spent[rec.cur - 1] = (rec.spent[rec.cur - 1] || 0) + (Date.now() - rec.since) / 1000;
    rec.cur = slide; rec.since = Date.now();
  };
  // Start/stop from the button, or from the deck's palette via
  // window.__decklightSpeakerRec (like __decklightSpeakerToggle for ⌥⏎).
  // start === true only ever starts: a palette row that opened this window
  // to begin a rehearsal must not stop one already running.
  const toggleRec = async (start) => {
    if (!rec.on) {
      rec.on = true; rec.spent = []; rec.cur = null; if (lastSt) arrive(lastSt.slide);
      $('#rec').classList.add('on'); $('#rec').textContent = '⏹ stop & save timings';
      $('#pace').textContent = 'recording — ⏹ stop & save when the run is over';
      return;
    }
    if (start === true) return;
    arrive(null); rec.on = false;
    $('#rec').classList.remove('on'); $('#rec').textContent = '⏱ rehearse timings';
    try {
      const where = api ? await api.saveTimings(rec.spent) : 'nowhere';
      $('#pace').textContent = where === 'deck' ? 'timings saved onto the deck' : where === 'browser' ? 'timings kept in this browser (no edit server to write the deck)' : 'timings not saved';
      $('#pace').classList.remove('over');
    } catch (e) { $('#pace').textContent = 'could not save timings: ' + String(e.message || e); }
  };
  $('#rec').onclick = () => toggleRec();
  window.__decklightSpeakerRec = toggleRec;
  $('#prev').onclick = () => api && api.prev();
  $('#next').onclick = () => api && api.next();
  // speak = full prose notes; rehearse = the deck's aside.rehearse cue cards
  // (same ⟨CLICK⟩ segmentation, a few words per segment). S toggles — from
  // this window or remotely via window.__decklightSpeakerToggle (the deck's ⌥⏎).
  let mode = 'speak', lastSt = null;
  window.__decklightSpeakerToggle = () => {
    mode = mode === 'speak' ? 'rehearse' : 'speak';
    document.body.classList.toggle('rehearse', mode === 'rehearse');
    $('#mode').textContent = mode;
    $('#mode').classList.toggle('on', mode === 'rehearse');
    if (lastSt) render(lastSt);
  };
  $('#mode').onclick = window.__decklightSpeakerToggle;
  // the script view: the deck's whole transcript in the notes pane. On from
  // the button, or from the deck's palette (Transcript…) through
  // window.__decklightSpeakerScript(true), which only ever turns it on.
  let script = false;
  window.__decklightSpeakerScript = (on) => {
    script = on === true ? true : !script;
    $('#script').classList.toggle('on', script);
    if (lastSt) render(lastSt);
  };
  $('#script').onclick = () => window.__decklightSpeakerScript();
  // Deck text goes in as text, never as markup: a slide title, a transcript
  // line, a build's label can all read as HTML (a talk about HTML, a shell
  // here-document), and this window shares the deck's origin.
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  // Notes are the author's markup (emphasis, lists, code), so they keep their
  // formatting, and only that: an element outside this list gives up its
  // tag and keeps its words, and every attribute but class goes.
  const NOTES_TAGS = new Set(['P', 'BR', 'EM', 'STRONG', 'B', 'I', 'U', 'S', 'CODE', 'PRE', 'KBD', 'SPAN', 'DIV',
    'UL', 'OL', 'LI', 'MARK', 'SMALL', 'SUB', 'SUP', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
  const NOTES_DROP = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'MATH']);
  const scrub = (root) => {
    for (const n of [...root.childNodes]) {
      if (n.nodeType === 3) continue;
      if (n.nodeType !== 1) { n.remove(); continue; }
      const tag = n.tagName.toUpperCase();
      if (NOTES_DROP.has(tag)) { n.remove(); continue; }
      scrub(n);
      if (!NOTES_TAGS.has(tag)) { n.replaceWith(...n.childNodes); continue; }
      for (const a of [...n.attributes]) if (a.name !== 'class') n.removeAttribute(a.name);
    }
  };
  const notesMarkup = (h) => {
    const t = document.createElement('template');
    t.innerHTML = h;
    scrub(t.content);
    return document.importNode(t.content, true);
  };
  function renderScript(st) {
    const data = (api && api.transcript ? api.transcript() : []).filter((d) => d.segs.length);
    const notes = $('#notes');
    notes.replaceChildren(...data.map((d) => {
      const slide = el('div', 'sc-slide' + (d.n === st.slide ? ' now' : ''));
      slide.dataset.n = String(d.n);
      const title = el('div', 'sc-title', d.n + ' · ' + d.title);
      title.onclick = () => api && api.goto(Number(d.n));
      slide.append(title, ...d.segs.map((g) => el('p', 'sc-seg', g)));
      return slide;
    }));
    if (!data.length) notes.append(el('p', '', 'this deck has no speaker notes'));
    const now = $('#notes .sc-slide.now');
    if (now) now.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  $('#qr').onclick = () => $('#qr').classList.toggle('big');
  // the notes' type size: A− / A+, or − / + from the keyboard; remembered on
  // the deck's side (api.saveFontSize) so the next speaker view opens at it
  const { FONT_SIZES } = cfg;
  let fontPx = cfg.fontPx;
  const applyFont = () => {
    document.body.style.setProperty('--notes-px', fontPx + 'px');
    $('#smaller').disabled = fontPx <= FONT_SIZES[0];
    $('#bigger').disabled = fontPx >= FONT_SIZES[FONT_SIZES.length - 1];
  };
  const resize = (dir) => {
    fontPx = stepFontSize(FONT_SIZES, fontPx, dir);
    applyFont();
    try { if (api && api.saveFontSize) api.saveFontSize(fontPx); } catch { /* a deck mid-reload: the size still holds here */ }
    const now = $('#notes .seg.now, #notes .sc-slide.now');
    if (now) now.scrollIntoView({ block: 'nearest' });
  };
  $('#smaller').onclick = () => resize(-1);
  $('#bigger').onclick = () => resize(1);
  applyFont();
  // The deck's keys, here too: a clicker types into this window at a lectern.
  // S here, or the same ⌥⏎ that opened this window: speak ⇄ rehearse.
  document.addEventListener('keydown', (e) => {
    const act = speakerKeyAction(e);
    if (act === 'toggle') { window.__decklightSpeakerToggle(); e.preventDefault(); }
    else if (act === 'bigger' || act === 'smaller') { resize(act === 'bigger' ? 1 : -1); e.preventDefault(); }
    else if (act === 'deck' && api) {
      if (api.press) api.press({ key: e.key, shiftKey: e.shiftKey });
      // a deck from before the bridge took keys: the arrows it always had
      else if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') (e.shiftKey && api.nextSlide ? api.nextSlide() : api.next());
      else if (e.key === 'ArrowLeft' || e.key === 'PageUp') (e.shiftKey && api.prevSlide ? api.prevSlide() : api.prev());
      e.preventDefault();
    }
  });
  let last = { slide: -1, step: -1, nextHash: '' };
  function render(st) {
    plan = st.timings || [];
    if (st.slide !== last.slide) arrive(st.slide);
    lastSt = st;
    $('#pos').textContent = 'slide ' + st.slide + ' / ' + st.totalSlides + ' · step ' + st.step + ' / ' + st.totalSteps;
    // CURRENT is what the audience sees: the slide at the step the deck is on,
    // not the slide fully built. Only the fragment changes, so the pane steps
    // through its builds in place instead of reloading.
    // A new url is the deck changed in place: both panes load it again.
    if (st.slide !== last.slide || st.step !== last.step || st.url !== last.url) $('#cur').src = st.url + '#/' + st.slide + '/' + st.step;
    if (st.nextHash !== last.nextHash || st.url !== last.url) $('#nxt').src = st.url + '#' + st.nextHash;
    last = { slide: st.slide, step: st.step, nextHash: st.nextHash, url: st.url };
    if (script) { renderScript(st); } else {
    const segs = (mode === 'rehearse' && st.rehearseSegments) ? st.rehearseSegments : st.notesSegments;
    // Splitting on ⟨CLICK⟩ can cut through a paragraph, leaving fragments
    // with dangling open tags that would swallow the following segments, so
    // each fragment is parsed on its own (balanced) in an inert template,
    // where nothing loads or runs, and only its formatting is kept.
    const notes = $('#notes');
    notes.replaceChildren();
    segs.forEach((s, i) => {
      const seg = el('span', 'seg' + (i < st.step ? ' said' : i === st.step ? ' now' : ''));
      seg.append(notesMarkup(s));
      notes.append(seg);
      if (i < segs.length - 1) notes.append(el('span', 'cue', 'CLICK'));
    });
    // Keep the live segment on screen as builds land: rehearse mode centers
    // the current cue; prose just scrolls when the segment would otherwise
    // be out of view.
    const now = $('#notes .seg.now');
    if (now) now.scrollIntoView({ block: mode === 'rehearse' ? 'center' : 'nearest', behavior: 'smooth' });
    }
    // a line you say yourself (DIALOGUE): while the narration waits for it,
    // on top of the notes, with who speaks once you press →
    const notesPane = $('#notes');
    notesPane.querySelector('.yours')?.remove();
    if (st.yourLine) {
      const box = el('div', 'yours');
      // a line you say yourself, or one of a recorded voice with no take, which nobody else reads (DIALOGUE)
      box.append(st.yourLine.missing ? `${st.yourLine.missing.toUpperCase()} · NOT RECORDED · → GOES ON` : 'YOUR LINE · → WHEN DONE', el('b', '', st.yourLine.words), st.yourLine.next ? 'then ' + st.yourLine.next : '');
      notesPane.prepend(box);
      notesPane.scrollTop = 0;
    }
    // Only set src once: reassigning it every render would refetch the QR on
    // every build step, and a flickering code is one nobody can scan.
    const qr = $('#qr');
    if (st.qr) {
      if (qr.getAttribute('src') !== st.qr) qr.setAttribute('src', st.qr);
      qr.hidden = false;
    } else {
      qr.hidden = true;
      qr.classList.remove('big');
    }
    $('#steps').replaceChildren(...st.labels.map((l, i) =>
      el('span', 'step' + (i === st.step - 1 ? ' now' : ''), (i + 1) + '. ' + l)));
  }
  // The opener assigns the bridge around the same moment this script runs
  // (document.write parsing is synchronous) — poll briefly instead of
  // deciding on a single racy read.
  // A lost deck is SAID, in the header, never shown as the slide it was on.
  const lost = (why) => { $('#lost').textContent = why; $('#lost').hidden = false; };
  const found = () => { $('#lost').hidden = true; };
  function connect(tries) {
    api = opener && !opener.closed && opener.__decklightBridge;
    if (api) { api.subscribe(render, window); render(api.getState()); return; }
    if (tries > 0) return setTimeout(() => connect(tries - 1), 100);
    lost('not connected to the deck window');
  }
  connect(30);
  // The deck reloaded (write mode reloads it whenever the file changes): its
  // new page installs a new bridge, and this window picks it up and goes on,
  // rather than staying on the slide it last heard about. On file://, a
  // reloaded deck is out of reach for good, and that is said instead.
  setInterval(() => {
    let b = null;
    try {
      if (!opener || opener.closed) { lost('the deck window was closed'); return; }
      b = opener.__decklightBridge;
    } catch { lost('the deck reloaded and this window cannot reach it: press S in the deck for a fresh one'); return; }
    if (!b) { lost('the deck is reloading…'); return; }
    if (b !== api) {
      api = b;
      try { api.subscribe(render, window); render(api.getState()); found(); } catch { lost('could not reconnect to the deck'); }
    } else found();
  }, 1000);
}

/**
 * The popup's whole document.
 * @param {object} o
 * @param {string} o.ar the deck's aspect ratio, as CSS ("1280 / 720")
 * @param {number} o.fontPx the notes' type size to open at
 * @param {number[]} o.FONT_SIZES
 * @param {Function} o.stepFontSize
 * @param {Function} o.speakerKeyAction
 * @returns {string}
 */
export function speakerPopupDocument({ ar, fontPx, FONT_SIZES, stepFontSize, speakerKeyAction }) {
  const cfg = JSON.stringify({ FONT_SIZES, fontPx });
  // the deck's width and height come from its config: text, as far as this document knows
  ar = escapeHtml(ar);
  return `<!doctype html><html><head><meta charset="utf-8">
<title>Decklight — speaker view</title>
<style>
  body { margin:0; background:#111; color:#eee; font:14px/1.5 -apple-system, system-ui, sans-serif;
         display:grid; grid-template-columns: 1.4fr 1fr; grid-template-rows:auto auto 1fr auto; gap:10px; padding:10px; height:100vh; box-sizing:border-box; }
  header { grid-column:1/3; display:flex; gap:16px; align-items:center; }
  /* the phone-remote QR (#39): parked at the end of the header, out of the
     way, and click-to-enlarge because a 72px code is hard to scan across a
     lectern. Enlarging dims the room with a giant box-shadow rather than
     adding a backdrop element. */
  #qr { margin-left:auto; width:72px; height:72px; background:#fff; padding:3px;
        border-radius:6px; cursor:zoom-in; image-rendering:pixelated; }
  #qr.big { position:fixed; top:50%; left:50%; transform:translate(-50%,-50%);
            width:min(70vw,70vh); height:min(70vw,70vh); z-index:10; cursor:zoom-out;
            box-shadow:0 0 0 100vmax rgba(0,0,0,.8); }
  #timer { font-size:22px; font-variant-numeric:tabular-nums; }
  .pace { font-variant-numeric:tabular-nums; opacity:.8; }
  .pace.over { color:#e5484d; opacity:1; }
  #rec.on { background:#e5484d; color:#fff; }
  #pos { color:#999; }
  button { background:#333; color:#eee; border:0; border-radius:6px; padding:6px 12px; cursor:pointer; }
  #lost { color:#ffb4b4; background:#4a1d1d; border-radius:6px; padding:3px 10px; font-size:12px; }
  #mode { margin-left:auto; text-transform:uppercase; font-size:11px; letter-spacing:.09em; }
  #mode.on { background:#5c4d00; color:#ffe38a; }
  /* rehearse mode: cue cards, not prose — one cue per line, same type size */
  body.rehearse aside { font-weight:600; }
  body.rehearse aside .seg { display:block; margin:.35em 0; }
  .thumbs { display:flex; flex-direction:column; gap:10px; min-height:0; align-items:start; }
  /* Panes keep the presentation's aspect ratio: width-driven, capped so a
     short window can't push the notes off screen. */
  .thumb { width:min(100%, calc(42vh * (${ar}))); aspect-ratio:${ar}; border:1px solid #333; border-radius:8px; overflow:hidden; position:relative; }
  .thumb .tag { position:absolute; top:6px; left:8px; z-index:2; background:#0009; padding:1px 8px; border-radius:4px; font-size:11px; }
  iframe { width:100%; height:100%; border:0; background:#000; }
  aside { grid-column:1/3; overflow:auto; background:#1b1b1b; border-radius:8px; padding:14px 16px; font-size:var(--notes-px, 16px); line-height:1.65; }
  /* A− / A+: the notes' type size, the rest of the view stays put */
  .size { display:inline-flex; }
  .size button { border-radius:0; padding:6px 10px; }
  .size button:first-child { border-radius:6px 0 0 6px; border-right:1px solid #222; }
  .size button:last-child { border-radius:0 6px 6px 0; }
  .size button:disabled { opacity:.4; cursor:default; }
  aside .seg { opacity:.45; }
  aside .seg.now { opacity:1; background:#2d2d00; outline:2px solid #665; border-radius:4px; }
  aside .seg.said { opacity:.8; }
  .cue { display:inline-block; background:#553; color:#ffc; font-size:max(11px, .65em); border-radius:4px; padding:0 6px; margin:0 4px; }
  .cue.tag { background:#354; color:#dfe; font-style:italic; }
  /* your line, while the narration waits for it (DIALOGUE) */
  .yours { border:2px solid #4a90c2; border-radius:8px; padding:8px 12px; margin-bottom:12px; color:#9ecbff; font-size:12px; }
  .yours b { display:block; font-size:var(--notes-px, 16px); color:#fff; margin:.2em 0; }
  /* the script view (SPEC PRESENTING_CHROME, the transcript): the whole deck's
     notes in the notes pane, the slide on screen lit and kept in view */
  #script.on { background:#173a5c; color:#cfe6ff; }
  .sc-slide { margin:0 0 1.1em; opacity:.6; }
  .sc-slide.now { opacity:1; }
  .sc-title { font-weight:700; cursor:pointer; color:#9ecbff; margin-bottom:.2em; }
  .sc-slide.now .sc-title { color:#ffe38a; }
  .sc-title:hover { text-decoration:underline; }
  .sc-seg { margin:.25em 0; }
  footer { grid-column:1/3; color:#888; font-size:12px; display:flex; gap:14px; overflow:auto; white-space:nowrap; }
  footer .step.now { color:#ffc; }
</style></head><body>
<header>
  <span id="timer">00:00</span>
  <button id="resetTimer">reset</button>
  <span id="pos"></span>
  <button id="prev" title="previous build (←); ⇧← the previous slide">◀ prev</button>
  <button id="next" title="next build (→); ⇧→ the next slide">next ▶</button>
  <button id="mode" title="S or ⌥⏎ toggles rehearse mode (cue cards instead of prose)">speak</button>
  <span id="lost" hidden></span>
  <span class="size" role="group" aria-label="notes text size"><button id="smaller" title="smaller notes text (−)" aria-label="smaller notes text">A−</button><button id="bigger" title="bigger notes text (+)" aria-label="bigger notes text">A+</button></span>
  <button id="script" title="the whole deck's notes, the slide on screen lit; a slide's title goes there">script</button>
  <button id="rec" title="record how long each slide takes, then save the timings onto the deck">⏱ rehearse timings</button>
  <span id="pace" class="pace"></span>
  <img id="qr" alt="scan to use your phone as a remote" title="scan to use your phone as a remote — click to enlarge" hidden>
</header>
<div class="thumbs">
  <div class="thumb"><span class="tag">current</span><iframe id="cur"></iframe></div>
</div>
<div class="thumbs">
  <div class="thumb"><span class="tag">next</span><iframe id="nxt"></iframe></div>
</div>
<aside id="notes"></aside>
<footer id="steps"></footer>
<script>
(${speakerPopupMain})(${cfg}, ${stepFontSize}, ${speakerKeyAction});
</script>
</body></html>`;
}
