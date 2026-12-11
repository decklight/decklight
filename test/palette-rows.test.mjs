// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The command palette's rows, built with no deck on screen.
//
// The rows were inside engine.js's init(), where each closed over what it
// runs, so nothing could list them without booting a deck. They are data in
// src/core/palette-rows.js now, handed what they run as one object: this
// builds that object from stand-ins and reads the list the palette would
// show. What is checked is the list's shape and its one rule (a row that
// writes exists only in write mode, and says so), not what a row does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PALETTE_CATEGORIES, paletteCommands } from '../src/core/palette-rows.js';

// a page with one sibling language, as languageRows reads one
const link = (lang, href) => ({ getAttribute: (n) => ({ hreflang: lang, href }[n]) });
globalThis.document = {
  documentElement: { getAttribute: () => 'en' },
  querySelectorAll: () => [link('en', 'talk.html'), link('fr', 'talk.fr.html')],
  querySelector: () => null,
};
globalThis.location = { pathname: '/talk.html', search: '', href: 'http://127.0.0.1:1/talk.html' };

/** A service whose every method exists and answers nothing: enough for a row that only runs it later. */
const service = (own = {}) => new Proxy(own, { get: (t, k) => (k in t ? t[k] : () => undefined) });

/**
 * What engine.js hands the rows, with stand-ins. `write` is a deck the edit
 * server can change; `selected` an element selected while editing; `slides`
 * how many slides the deck has; `running` a long job.
 */
function context({ write = false, selected = false, slides = 12, running = null, locked = false, noTrust = false } = {}) {
  const ran = [];
  const fn = (name) => (...args) => { ran.push([name, ...args]); };
  const names = [
    'changeNarrRate', 'cycleLayout', 'cycleTheme', 'deckHistory',
    'openBundle', 'openFontPicker', 'openNarrPicker', 'openSettings', 'openSlideFinder', 'openTranscript', 'openVideoExport',
    'renderPalette', 'rollTheme', 'saveGeneratedTheme', 'setFinderQuery', 'setFsChrome', 'setHidden', 'speakerView',
    'speakerWindow', 'toggleAgentAsk', 'toggleBlackout', 'toggleCaptions', 'toggleClock', 'toggleDebug', 'toggleEditor',
    'toggleFullscreen', 'toggleHelp', 'toggleInk', 'toggleMessages', 'toggleOverview', 'toggleProgress', 'toggleShowHidden',
  ];
  return {
    ran,
    ...Object.fromEntries(names.map((n) => [n, fn(n)])),
    COMMIT_CHORD: 'Ctrl+Alt+K', MESSAGES_CHORD: 'Ctrl+`', PRESENT_CHORD: 'Ctrl+Enter', SPEAKER_CHORD: 'Alt+Enter',
    // asked while the list is built, for a row's name or whether it exists
    currentHidden: () => false, fsChromeHidden: () => false, hasHiddenSlides: () => false,
    showHidden: false,
    palQuery: '',
    reviewOpenWanted: false,
    instance: { state: { slide: 1, totalSlides: slides }, goto: fn('goto'), transcript: { download: fn('download') } },
    character: { solo: false },
    hud: { annotator: null, status: () => ({ clockOn: false, progressOn: true }) },
    narration: service({ status: () => ({ paused: false, narrating: false, captionsOn: false }), canPreviewFace: () => false, writePreviewOn: false }),
    themes: service({ brandLocked: () => false, hasGenerated: () => false }),
    sources: service({ canEdit: () => write && !locked, has: () => false }),
    languages: service({ behind: () => [] }),
    review: service(), deckCheck: service(), onboarding: service(),
    editmode: service({
      available: () => write && !locked,
      served: () => write, noTrust: () => noTrust, locked: () => locked,
      elementEditOn: () => write && !locked,
      running: () => running,
      wizards: () => (write ? [{ title: 'Acme voice', qualified: 'acme/voice' }] : []),
      stopRunning: fn('stopRunning'), slideOp: fn('slideOp'),
      commit: { open: fn('commit') }, history: { open: fn('history') },
    }),
    editbar: service({ selected: () => (selected ? { el: {} } : null), showWaiting: () => false, hidden: () => false }),
    styleClip: service({ keys: { copy: 'Ctrl+Alt+C', paste: 'Ctrl+Alt+V' }, has: () => selected }),
    inspector: service(), addContent: service(), layoutPicker: service(), openInEditor: service(), slideTemplates: service(),
    clipboard: service(), conceptsEditor: service(), designSystems: service(), marketplaces: service(),
    findReplace: service(), deckSettings: service(),
  };
}

const labels = (rows) => rows.map((r) => r.label);

test('every row has a label, a category the palette lists, and something to run', () => {
  for (const c of [context(), context({ write: true, selected: true, running: { label: 'Stop the PDF export' } })]) {
    const rows = paletteCommands(c);
    assert.ok(rows.length > 40, `${rows.length} rows`);
    for (const row of rows) {
      assert.equal(typeof row.label, 'string', JSON.stringify(row));
      assert.ok(row.label.trim(), 'a row has a name');
      assert.ok(PALETTE_CATEGORIES.includes(row.cat), `${row.label}: ${row.cat} is not a category`);
      assert.equal(typeof row.run, 'function', `${row.label} runs nothing`);
      for (const key of ['hint', 'alias']) if (row[key] != null) assert.equal(typeof row[key], 'string', `${row.label}: ${key}`);
    }
  }
});

test('no two rows share a name within a category', () => {
  const rows = paletteCommands(context({ write: true, selected: true, running: { label: 'Stop the PDF export' } }));
  const seen = new Set();
  for (const { cat, label } of rows) {
    assert.ok(!seen.has(`${cat}: ${label}`), `${cat}: ${label} is listed twice`);
    seen.add(`${cat}: ${label}`);
  }
});

test('a deck that cannot be written offers no row that writes', () => {
  const rows = paletteCommands(context());
  assert.deepEqual(labels(rows.filter((r) => r.write)), []);
  for (const gone of ['Undo', 'Commit…', 'Export to PDF…', 'New slide…', 'Publish this deck…', 'Deck settings…']) {
    assert.ok(!labels(rows).includes(gone), `${gone} is offered in a read-only deck`);
  }
  // …and what a reader has is still there
  for (const kept of ['Find slide…', 'Theme…', 'Fullscreen', 'Keyboard help', 'Settings…', 'Speaker notes (read-only)…', 'Print view (all slides, new tab)']) {
    assert.ok(labels(rows).includes(kept), `${kept} is missing from a read-only deck`);
  }
});

test('write mode adds the rows that write, each tagged', () => {
  const read = new Set(labels(paletteCommands(context())));
  const rows = paletteCommands(context({ write: true }));
  const added = rows.filter((r) => !read.has(r.label));
  assert.ok(added.length > 40, `${added.length} rows added`);
  for (const row of added) {
    // the notes row is the same row renamed, not one that writes
    if (row.label === 'Edit speaker notes…') continue;
    assert.equal(row.write, true, `${row.label} appears only in write mode and is not tagged`);
  }
  assert.ok(labels(rows).includes('Configure Acme voice…'), 'a marketplace engine with a wizard gets a row');
});

test('rows about the selection exist only with one', () => {
  const none = labels(paletteCommands(context({ write: true })));
  const one = labels(paletteCommands(context({ write: true, selected: true })));
  for (const row of ['Copy', 'Cut', 'Copy style', 'Paste style']) {
    assert.ok(!none.includes(row), `${row} with nothing selected`);
    assert.ok(one.includes(row), `${row} with an element selected`);
  }
  assert.ok(none.includes('Paste'), 'Paste needs no selection');
});

test('a locked deck keeps the rows that write nothing, and the one that unlocks it', () => {
  const rows = paletteCommands(context({ write: true, locked: true }));
  assert.deepEqual(labels(rows.filter((r) => r.write)).sort(), ['Choose your code editor…', 'Open this slide in your editor', 'Unlock deck']);
  // without trust there is no lock to turn and no editor to open
  assert.deepEqual(labels(paletteCommands(context({ write: true, locked: true, noTrust: true })).filter((r) => r.write)), []);
});

test('a running job is the first row, and stops it', () => {
  const c = context({ write: true, running: { label: 'Stop the PDF export' } });
  const [first] = paletteCommands(c);
  assert.deepEqual([first.cat, first.label], ['Running', 'Stop the PDF export']);
  first.run();
  assert.deepEqual(c.ran, [['stopRunning']]);
  assert.ok(!paletteCommands(context({ write: true })).some((r) => r.cat === 'Running'));
});

test('the other languages of the deck are rows; the one on screen is not', () => {
  const rows = paletteCommands(context()).filter((r) => r.cat === 'Language');
  assert.equal(rows.length, 1);
  assert.match(rows[0].alias, /\bfr\b/);
});

test('a deck with no slides offers only what needs none', () => {
  const rows = paletteCommands(context({ write: true, slides: 0 }));
  assert.ok(rows.length > 5);
  for (const { cat, label } of rows) {
    assert.ok(['Running', 'Look', 'Git', 'Help', 'Preferences'].includes(cat) || label === 'New slide…', `${cat}: ${label} needs a slide`);
  }
  assert.ok(labels(rows).includes('New slide…'));
});

test('a row reads what the editor installs when it runs, not when the list was built', () => {
  const c = context();
  const row = paletteCommands(c).find((r) => r.label === 'Inspector');
  // the editor arrives while the palette is open: the row opens the editor's inspector
  c.inspector = { open: () => { c.ran.push(['the editor\'s inspector']); } };
  row.run();
  assert.deepEqual(c.ran, [['the editor\'s inspector']]);
});

test('Go to slide… types its prefix into the palette and redraws it', () => {
  const c = context();
  const row = paletteCommands(c).find((r) => r.label === 'Go to slide…');
  assert.equal(row.keepOpen, true);
  row.run();
  assert.equal(c.palQuery, 'goto ');
  assert.deepEqual(c.ran, [['renderPalette']]);
});

test('Find slide… carries what was typed into the finder', () => {
  const c = context();
  const row = paletteCommands(c).find((r) => r.label === 'Find slide…');
  c.palQuery = 'pricing';
  row.run();
  assert.deepEqual(c.ran, [['openSlideFinder'], ['setFinderQuery', 'pricing']]);
});

test('engine.js hands the rows everything they name', () => {
  const core = new URL('../src/core/', import.meta.url);
  const rows = readFileSync(new URL('palette-rows.js', core), 'utf8');
  const engine = readFileSync(new URL('engine.js', core), 'utf8');
  const from = engine.indexOf('return paletteRowsFor({');
  assert.ok(from > 0, 'engine.js no longer calls the rows');
  const handed = engine.slice(from, engine.indexOf('\n    });', from));
  const wanted = new Set([...rows.matchAll(/\bc\.(\w+)/g)].map((m) => m[1]));
  const taken = /const \{\n([\s\S]*?)\n {2}\} = c;/.exec(rows);
  assert.ok(taken, 'the rows no longer destructure their context');
  for (const n of taken[1].split(/[\s,]+/).filter(Boolean)) wanted.add(n);
  assert.ok(wanted.size > 50);
  for (const name of wanted) {
    assert.match(handed, new RegExp(`(^|[\\s,])${name},|get ${name}\\(\\)`), `engine.js does not hand the rows ${name}`);
  }
});
