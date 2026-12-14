// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// Who says a beat (SPEC DIALOGUE): the mark in the deck, the mark as typed,
// every writer of notes keeping it, and a deck without marks unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { notesVoices, typedVoice, typedMarks, draftVoices, voiceSentinel, isVoiceId, badVoiceIds } from '../shared/voice-marks.mjs';
import { notesDraft, notesSegsOf, notesDisplaySegsOf } from '../src/core/narration-notes.js';
import { writtenMarks } from '../shared/sentences.mjs';
import { notesTextToAside } from '../cli/edit.mjs';
import { cleanNotes, notesSegments } from '../tools/deck-html.mjs';
import { slideTexts } from '../tools/narration-manifest.mjs';
import { slideUnits, writeSlide } from '../cli/translate-core.mjs';
import { slideScript, enhanceProblem, spokenProblem } from '../cli/enhance.mjs';
import { staticFindings } from '../cli/check.mjs';
import { voiceMarkProblems } from '../shared/voice-marks.mjs';

const DIALOGUE = [
  '<p>So what does a broker do?</p>',
  '<p>[click]</p>',
  '<p data-voice="batchy">It keeps your messages.</p>',
  '<p>All of them.</p>',
  '<p>[click]</p>',
  '<p>Forever.</p>',
  '<p>[click]</p>',
  '<p data-voice="presenter">Thank you, Batchy.</p>',
].join('\n');
// the same notes with nobody named
const PLAIN = DIALOGUE.replace(/ data-voice="[^"]*"/g, '');

// a notes element as the runtime walks it, built from paragraphs `[text, voice?]`
const aside = (paras) => ({
  innerHTML: paras.map(([t, v]) => `<p${v ? ` data-voice="${v}"` : ''}>${t}</p>`).join(''),
  childNodes: paras.flatMap(([t, v]) => [{ nodeType: 3, data: '\n' }, {
    nodeType: 1, localName: 'p', getAttribute: (name) => (name === 'data-voice' ? v ?? null : null),
    childNodes: [{ nodeType: 3, data: t }],
  }]),
});
const DOM = aside([
  ['So what does a broker do?'], ['[click]'], ['It keeps your messages.', 'batchy'], ['All of them.'],
  ['[click]'], ['Forever.'], ['[click]'], ['Thank you, Batchy.', 'presenter'],
]);

test('a mark holds until the next one, across beats, and a slide starts on the default voice', () => {
  assert.deepEqual(notesVoices(DIALOGUE, { fallback: 'presenter' }).map((b) => b.voice),
    ['presenter', 'batchy', 'batchy', 'presenter']);
  assert.deepEqual(notesVoices(DIALOGUE).map((b) => b.voice), [null, 'batchy', 'batchy', 'presenter'],
    'with no default to name, the unmarked beats are nobody\'s in particular');
  assert.deepEqual(notesVoices(PLAIN).map((b) => b.voices), [[null], [null], [null], [null]]);
  assert.deepEqual(notesVoices(''), [{ voice: null, voices: [] }], 'one entry per segment, empties kept, as the runtime counts them');
});

test('a second voice inside a beat is seen, and the beat is its first voice\'s', () => {
  const [one, two] = notesVoices('<p>Question?</p><p data-voice="batchy">Answer.</p><p>[click]</p><p>More.</p>', { fallback: 'presenter' });
  assert.deepEqual(one, { voice: 'presenter', voices: ['presenter', 'batchy'] });
  assert.deepEqual(two, { voice: 'batchy', voices: ['batchy'] });
  // a mark that opens a beat with no words before it is the whole beat's
  assert.deepEqual(notesVoices('<p data-voice="batchy"></p><p>Hello.</p>')[0], { voice: 'batchy', voices: ['batchy'] });
});

test('a voice id is a lowercase word, and anything else names nobody', () => {
  assert.ok(isVoiceId('batchy') && isVoiceId('host-2'));
  assert.ok(!isVoiceId('Batchy') && !isVoiceId('2nd') && !isVoiceId('a b') && !isVoiceId(''));
  assert.equal(voiceSentinel('Bad Id'), '');
  assert.deepEqual(notesVoices('<p data-voice="Bad Id">Hello.</p>')[0].voices, [null]);
  assert.deepEqual(badVoiceIds('<p data-voice="Bad Id">a</p><p data-voice="ok">b</p>'), ['Bad Id']);
});

test('typed, a paragraph that starts @voice: is that voice\'s, and \\@ is the characters', () => {
  assert.deepEqual(typedVoice('@batchy: It keeps them.'), { voice: 'batchy', text: 'It keeps them.' });
  assert.deepEqual(typedVoice('@batchy:'), { voice: 'batchy', text: '' });
  assert.deepEqual(typedVoice('\\@batchy: said aloud'), { voice: null, text: '@batchy: said aloud' });
  assert.deepEqual(typedVoice('Mail @batchy: now'), { voice: null, text: 'Mail @batchy: now' }, 'only at the start');
  assert.deepEqual(typedVoice('@Batchy: hi'), { voice: null, text: '@Batchy: hi' }, 'not an id, so words');
  assert.deepEqual(typedMarks('@a: one\n\ntwo\n\n@b: three'), ['a', 'b']);
});

test('the notes editor shows a mark as @voice: and saving writes the same deck back', () => {
  const draft = writtenMarks(notesDraft(DOM));
  assert.equal(draft, 'So what does a broker do?\n\n[click]\n\n@batchy: It keeps your messages.\n\nAll of them.\n\n[click]\n\nForever.\n\n[click]\n\n@presenter: Thank you, Batchy.');
  assert.equal(notesTextToAside(draft).replace(/\n\s+/g, '\n'), DIALOGUE, 'open and save changes nothing');
});

test('a mark is never words: what is spoken, shown and hashed does not have it', () => {
  assert.deepEqual(notesSegsOf(DOM), ['So what does a broker do?', 'It keeps your messages. All of them.', 'Forever.', 'Thank you, Batchy.']);
  assert.deepEqual(notesDisplaySegsOf(DOM)[1], 'It keeps your messages.\n\nAll of them.');
  assert.equal(cleanNotes(DIALOGUE, { marks: true }), cleanNotes(PLAIN, { marks: true }));
  assert.deepEqual(notesSegments(DIALOGUE), notesSegments(PLAIN));
  const deck = (notes) => `<div class="decklight"><section><h2>A</h2><aside class="notes">${notes}</aside></section></div>`;
  assert.deepEqual(slideTexts(deck(DIALOGUE)), slideTexts(deck(PLAIN)), 'a single-voice track is not made stale by a mark');
});

test('a deck with no marks is written exactly as before', () => {
  assert.equal(notesTextToAside('One.\n\nTwo.\n\n[click]\n\nThree.'),
    '<p>One.</p>\n        <p>Two.</p>\n        <p>[click]</p>\n        <p>Three.</p>');
  const plainDom = aside([['One.'], ['[click]'], ['Two.']]);
  assert.equal(notesDraft(plainDom), 'One.\n\n⟨CLICK⟩\n\nTwo.');
  assert.equal(draftVoices('One.\n\nTwo.'), 'One.\n\nTwo.');
  assert.equal(slideScript(PLAIN), 'So what does a broker do?\n\n[click]\n\nIt keeps your messages.\n\nAll of them.\n\n[click]\n\nForever.\n\n[click]\n\nThank you, Batchy.');
});

test('words that only look like a mark stay words through the editor', () => {
  const literal = aside([['@john: is a handle, not a voice.']]);
  const draft = notesDraft(literal);
  assert.equal(draft, '\\@john: is a handle, not a voice.');
  assert.equal(notesTextToAside(draft), '<p>@john: is a handle, not a voice.</p>');
});

test('a translation keeps who speaks: the marks are carried, never translated', () => {
  const body = `<section>\n      <h2>Broker</h2>\n      <aside class="notes">\n${DIALOGUE}\n      </aside>\n    </section>`;
  const plain = body.replace(/ data-voice="[^"]*"/g, '');
  assert.deepEqual(slideUnits(body), slideUnits(plain), 'the units a translator is sent have no mark in them');
  const french = writeSlide(body, slideUnits(body).map((u) => `FR ${u.text.replace(/\n\n/g, '\n\nFR ')}`));
  const inner = /<aside class="notes">([\s\S]*?)<\/aside>/.exec(french)[1];
  assert.deepEqual(notesVoices(inner, { fallback: 'presenter' }).map((b) => b.voice), ['presenter', 'batchy', 'batchy', 'presenter']);
  assert.match(inner, /<p data-voice="batchy">FR It keeps your messages\.<\/p>\s+FR All of them\./);
  assert.equal(writeSlide(plain, slideUnits(plain).map((u) => u.text)).includes('<p'), false, 'a deck with no marks is written as text, as before');
  // a translator that merged two paragraphs: the voice left in force is restated
  const mixed = '<section><aside class="notes"><p>Question?</p><p data-voice="batchy">Answer.</p><p>[click]</p><p>More.</p></aside></section>';
  const merged = writeSlide(mixed, ['FR Question? Answer.', 'FR More.']);
  assert.deepEqual(notesVoices(/<aside class="notes">([\s\S]*?)<\/aside>/.exec(merged)[1]).map((b) => b.voice), [null, 'batchy']);
});

test('a writing tool sees the marks and may not change who speaks', () => {
  const script = slideScript(DIALOGUE);
  assert.match(script, /\n\n@batchy: It keeps your messages\.\n\nAll of them\./);
  assert.equal(enhanceProblem(script, script.replace('It keeps', '[sighs] It keeps').replace('@batchy: [sighs]', '@batchy: [sighs]')), null);
  assert.match(enhanceProblem(script, script.replace('@batchy: It keeps', '[sighs] @batchy: It keeps')), /who speaks in beat 2/);
  assert.match(spokenProblem(script, script.replace('@presenter: ', '')), /who speaks in beat 4/);
});

test('check: a voice the deck does not list, and a beat in two voices is not a problem', () => {
  const voices = { presenter: { dir: 'voices/me' }, batchy: { engine: 'piper' } };
  assert.deepEqual(voiceMarkProblems(DIALOGUE, voices), []);
  assert.deepEqual(voiceMarkProblems(PLAIN, null), [], 'a deck with no marks has nothing to report');
  assert.deepEqual(voiceMarkProblems('<p>Question?</p><p data-voice="batchy">Answer.</p>', voices), [], 'a beat in two voices is two turns');
  assert.deepEqual(voiceMarkProblems('<p data-voice="presenter">Hello.</p><p>More.</p>', voices), [], 'naming the default voice is not a second voice');
  const [unknown] = voiceMarkProblems('<p data-voice="hugo">Hello.</p>', voices);
  assert.equal(unknown.rule, 'unknown-voice');
  assert.match(unknown.text, /"hugo", which the deck's narration\.voices does not list: presenter says its beats/);
  assert.match(voiceMarkProblems('<p data-voice="hugo">Hello.</p>', null)[0].text, /the deck has no narration\.voices/);
  assert.match(voiceMarkProblems('<p data-voice="Bad Id">Hello.</p>', voices)[0].text, /is not a voice id/);

  const deck = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>T</title></head><body>\n<div class="decklight">\n  <section>\n    <h2>Broker</h2>\n    <ul data-build><li>a</li><li>b</li><li>c</li></ul>\n    <aside class="notes">${DIALOGUE}</aside>\n  </section>\n</div>\n</body></html>`;
  const found = staticFindings(deck, { dir: '/decks', exists: () => true }).filter((f) => /voice/.test(f.rule));
  assert.deepEqual(found.map((f) => [f.level, f.rule, f.slide]), [['warn', 'unknown-voice', 1], ['warn', 'unknown-voice', 1]],
    'with no narration.voices, each named voice is reported once on its slide');
  assert.deepEqual(staticFindings(deck.replace(/ data-voice="[^"]*"/g, ''), { dir: '/decks', exists: () => true }).filter((f) => /voice/.test(f.rule)), []);
});

test('turns: a mark inside a beat starts a turn, a pause goes with the turn around it, and a mark holds across beats', async () => {
  const { segmentTurns, voiceTags } = await import('../shared/voice-marks.mjs');
  const { readNotes } = await import('../tools/deck-html.mjs');
  const html = '<p>Question?</p><p data-voice="batchy">Answer. [pause] More.</p>[click]<p>Still Batchy.</p><p data-voice="presenter">Me.</p>';
  const turns = segmentTurns(readNotes(voiceTags(html)), { fallback: 'presenter' })
    .map((beat) => beat.map((t) => [t.voice, t.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()]));
  assert.deepEqual(turns, [
    [['presenter', 'Question?'], ['batchy', 'Answer. ⟨PAUSE⟩ More.']],
    [['batchy', 'Still Batchy.'], ['presenter', 'Me.']],
  ]);
  assert.deepEqual(segmentTurns('Plain words.', { fallback: 'presenter' }), [[{ voice: 'presenter', text: 'Plain words.' }]]);
});
