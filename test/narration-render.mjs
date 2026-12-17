#!/usr/bin/env node
// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

/**
 * Narration auto-advance, and what a failing voice bridge does to it.
 *
 * The voice is the clock: the deck advances when a segment finishes speaking.
 * So when the voice CANNOT be played, the deck must stop — advancing in silence
 * would walk the talk past slides nobody has heard — and it must say why, where
 * the presenter is actually looking.
 *
 * Three runs of test/narration.html (audio and bridge both mocked in-page):
 *   healthy — every sentence synthesizes: the deck walks itself to the last slide
 *   flaky   — the first sentence 429s: the deck HOLDS on slide 1, shows a message
 *             explaining it, and keeps that message in the log (I)
 *   dead    — every sentence 429s: same, and it never races ahead
 *   roster  — the bridge speaks its OWN voices (an ElevenLabs key knows none of
 *             the Gemini star names): the persisted voice is stale, so the deck
 *             takes the bridge's first, says it did, and remembers
 *   xss     — the bridge's roster names a voice WITH MARKUP (an ElevenLabs
 *             voice is named by whoever shared it): the N picker must render
 *             it as text, never parse it
 *   record  — ⇧V with an edit server up: every stitched slide goes THROUGH
 *             that server into a folder beside the deck, and nothing reaches
 *             the browser's download path (`&dir`: the deck already names a
 *             narration folder, so the recording lands in that one;
 *             `&nosrv`: nothing to write with, so the browser still gets them)
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { modeResults } from './harness.mjs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const here = path.dirname(fileURLToPath(import.meta.url));
const page = path.join(here, 'narration.html');

// The `record*` modes record the WHOLE deck before they can assert anything,
// and the download path they fall back to leaves a 5s revoke timer behind per
// file — pending virtual-time work that spends the budget without advancing
// the recording. Their own clock, so a slower runner does not turn "not
// finished yet" into a failure. Virtual, not wall: these runs still take under
// a second.
//
// A PREFIX, not `=== 'record'`. `recordseg` was added with an exact match still
// here, so the mode that records the MOST slides got the smallest budget — and
// it passed four runs out of five, which is the worst way for a test to be
// wrong: a real ceiling reported as a flake. Any mode that records the deck
// needs the recording budget, whatever else its name says.
//
// And `reccount` then did it again (#566): it records the deck TWICE — a
// first take and a second one over the same notes, up to 60s of virtual time
// each — and its name does not start with `record`, so it ran on 30s. It
// failed as "no results marker found" once a day or so, in CI and locally,
// and passed alone. A mode that records more than once is named here, not
// left to what its name happens to start with.
// Two takes, twice the recording budget.
const BUDGET = (m) => (m === 'reccount' ? 240_000 : m.startsWith('record') ? 120_000 : 30_000);

/** How long ONE mode may take on the wall clock before it is treated as stuck. */
const MODE_WALL_MS = Number(process.env.NARRATION_MODE_TIMEOUT_MS ?? 90_000);

/**
 * One mode: render the page, read its verdict.
 *
 * RETRIED ONCE if the child had to be killed for running too long (#323). This
 * harness spawns a fresh Chrome per mode — twenty cold starts — and on a
 * Windows runner one of them occasionally never returns: the page leaves work
 * pending, virtual time does not drain, and the dump sits there. It used to
 * take the whole harness with it and say only "KILLED after 180s", which is
 * indistinguishable from the harness having simply grown too slow and cost a
 * re-run to tell apart.
 *
 * The retry is loud, and it is exactly one. A stall that repeats is not
 * environmental and must fail — retrying until it works is how a real hang
 * becomes a green tick that takes twice as long.
 */
/** The stand-in for the deck server's proxy: argv[1] is the bridge's port, the token comes in the environment. */
const RELAY = `
const { createServer, request } = require('node:http');
const port = Number(process.argv[1]);
const token = process.env.DECKLIGHT_SESSION;
const page = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type',
  'access-control-expose-headers': 'x-tts-cost, x-tts-tokens, x-tts-cached, x-tts-take' };
const relay = createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, page); res.end(); return; }
  const { host, origin, referer, ...headers } = req.headers;
  const up = request({ host: '127.0.0.1', port, method: req.method, path: req.url,
    headers: { ...headers, host: '127.0.0.1:' + port, 'x-decklight-token': token } }, (r) => {
    res.writeHead(r.statusCode || 502, { ...r.headers, ...page });
    r.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) res.writeHead(503, page); res.end(); });
  req.pipe(up);
});
relay.listen(0, '127.0.0.1', () => console.log(relay.address().port));
process.on('SIGTERM', () => process.exit(0));
`;

/**
 * A REAL `decklight tts --engine say` for the one mode that asserts the
 * product rather than a stub. Resolves to { url, stop } or null when this
 * machine cannot speak (no say: everywhere but macOS, and a mac runner with
 * no voices) — the mode is then skipped, by name, not failed.
 *
 * A bridge answers no web page itself (tools/bridge.mjs, SPEC
 * PRESENTING_VOICE), and this page is opened from disk, so the harness stands
 * in for the deck server's proxy: `url` is a relay on another loopback port
 * that hands the bridge its session token, as `/deck/tts` does, and answers
 * the page.
 */
async function bootSayBridge() {
  if (process.platform !== 'darwin') return null;
  const CLI = fileURLToPath(new URL('../cli/decklight.mjs', import.meta.url));
  const token = randomBytes(24).toString('base64url');
  const child = spawn(process.execPath, [CLI, 'tts', '--engine', 'say', '--port', '0'],
    { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, XDG_CACHE_HOME: `${process.env.TMPDIR ?? '/tmp'}/dl-realsay-cache`, DECKLIGHT_SESSION: token } });
  let out = '';
  child.stdout.on('data', (c) => { out += c; });
  child.stderr.on('data', (c) => { out += c; });
  const url = await new Promise((resolve) => {
    const scan = setInterval(() => {
      const m = out.match(/tts bridge on (http:\/\/127\.0\.0\.1:\d+)/);
      if (m) { clearInterval(scan); resolve(m[1]); }
    }, 25);
    child.on('exit', () => { clearInterval(scan); resolve(null); });
    setTimeout(() => { clearInterval(scan); resolve(null); }, 20_000);
  });
  let relay = null;
  const stop = () => new Promise((ok) => {
    relay?.kill('SIGTERM');
    child.once('exit', ok);
    child.kill('SIGTERM');
    setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 3000).unref();
  });
  if (!url) { await stop(); return null; }
  // its own process: the page is rendered by a synchronous Chrome call, which
  // holds this one's event loop for the whole render
  relay = spawn(process.execPath, ['-e', RELAY, String(new URL(url).port)],
    { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, DECKLIGHT_SESSION: token } });
  const relayUrl = await new Promise((resolve) => {
    let said = '';
    relay.stdout.on('data', (c) => { said += c; const m = /^(\d+)$/m.exec(said); if (m) resolve(`http://127.0.0.1:${m[1]}`); });
    relay.on('exit', () => resolve(null));
  });
  if (!relayUrl) { await stop(); return null; }
  return { url: relayUrl, stop };
}

// One browser for every mode, a fresh page (and storage) for each (#1157).
const pageUrl = pathToFileURL(page).href;

async function run(mode, extra = '') {
  // modeResults never throws: no marker, a dead Chrome or the wall clock
  // running out all come back as a failed result (`crashed`), so the modes
  // after this one still run and the summary is still printed (#1156).
  const dump = (ctx) => modeResults(`${pageUrl}?mode=${mode}${extra}`,
    { budget: BUDGET(mode), timeout: MODE_WALL_MS, fileAccess: true, who: 'narration-render' }, 'NARRATION', ctx);
  const r = await dump(`mode=${mode}${extra}`);
  if (!r.hung) return r;
  console.log(`     ${mode}: no answer within ${MODE_WALL_MS / 1000}s — closed, retrying once`);
  stalled.push(mode);
  const again = await dump(`mode=${mode}${extra} (retry)`);
  if (!again.hung) return again;
  // Reported like any other verdict rather than as a Node stack: this is a
  // harness saying which mode hung, which is the whole answer somebody
  // needed and could not get from "KILLED after 180s".
  return {
    ...again,
    exception: `STUCK — no answer within ${MODE_WALL_MS / 1000}s, twice.`
      + ' Its virtual clock never drained; its page was closed both times.',
  };
}

let bad = 0;
const timings = [];
const stalled = [];
let slowest = 0;
// One mode, by name, for iterating on it: `node test/narration-render.mjs off`.
// The harness boots a browser PER MODE and there are 37 of them, so proving one
// assertion used to cost the whole suite — which is how a mode gets added
// without ever being watched fail.
const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));
const MODES = ['healthy', 'livecache', 'livetimeout', 'livetimeout&stop', 'pause', 'sentpause', 'pausemark', 'aliases', 'audiotags', 'audiotagsv4', 'voices', 'voices&write', 'voices&write&redo', 'voices&write&redo&turns', 'voices&screen', 'voices&camera', 'voices&together', 'voices&listen', 'voices&turns', 'voices&turns&screen', 'voices&turns&labels', 'voices&yours', 'voices&fresh', 'voices&saved', 'voices&saved&track', 'voices&notake', 'voices&nobridge', 'voices&nobridge&listed', 'reccount', 'pausedefaults', 'pausenav', 'flaky', 'dead', 'keys', 'modules', 'recorded', 'roster', 'xss', 'stalebridge', 'foreignport', 'askingbridge', 'enginebar', 'voicelangs', 'endoftalk', 'filmrow',
  'writeface', 'writeface&filmed', 'writeface&filmed&workspace', 'writeface&off', 'writeface&nosrv', 'writeface&empty', 'writeface&print', 'writeface&capture',
  'elevenlabsv3', 'engineback', 'enginegone', 'scroll', 'sayshelves', 'filter', 'segoverflow', 'switch', 'hint', 'hint&print', 'hint&capture', 'hint&midtalk', 'captions', 'captions&embedded', 'captions&dead', 'edited', 'manifest', 'expired',
  'segments', 'segfold', 'segmiss', 'segnav', 'beatpause', 'plainrec', 'plainpause', 'segpause', 'segpause&live', 'segmanifest', 'segsigned', 'bundledaudio', 'off',
  'trackvoice&case=named', 'trackvoice&case=beat', 'trackvoice&case=renamed', 'trackvoice&case=legacy', 'trackvoice&case=set', 'trackvoice&case=removed', 'trackvoice&case=delete',
  'record', 'record&flakethree', 'record&dead', 'record&default', 'record&dir', 'record&nosrv', 'recordseg', 'recordseg&badconfig', 'recordseg&pause', 'micwarn&record', 'micoffstep&record', 'realsay'];
for (const mode of (only.length ? MODES.filter((m) => only.includes(m) || only.includes(m.split('&')[0])) : MODES)) {
  const [m, ...flags] = mode.split('&');
  const extra = flags.join('&');
  let bridge = null;
  if (m === 'realsay') {
    bridge = await bootSayBridge();
    if (!bridge) { console.log(`skip realsay   no say bridge on this machine`); continue; }
  }
  // Timed, and printed even on success (#323). This harness boots a browser per
  // mode, so when it dies to its budget the useful question is WHICH mode was
  // slow — and the run that prompted this said only "KILLED after 180s", with
  // sixteen ok lines above it and no way to tell a hang from a harness that had
  // simply grown. A number per mode makes the next occurrence readable from the
  // log alone, and makes drift visible before it becomes a failure.
  const at = Date.now();
  const r = await run(m, (extra ? `&${extra}` : '') + (bridge ? `&bridge=${encodeURIComponent(bridge.url)}` : ''));
  if (bridge) await bridge.stop();
  const took = Date.now() - at;
  slowest = Math.max(slowest, took);
  timings.push([mode, took]);
  const ok = r.PASS === true;
  if (!ok) bad++;
  // A mode that never reported has none of the fields the lines below print.
  if (r.crashed) {
    console.log(`FAIL ${mode.padEnd(8)} · ${r.exception}`);
    continue;
  }
  if (m === 'trackvoice') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} ${JSON.stringify(r)}`);
    continue;
  }
  if (m === 'manifest' || m === 'expired') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} `
      + (r.expiredCase
        ? `played nothing=${r.playedNothing} held=${r.didNotAdvance}`
          + ` said expired=${r.saidExpired} named re-sign=${r.namedResign}`
        : `signed url verbatim=${r.playedSigned && r.keptTheQuery}`
          + ` · per-slide=${r.perSlideUrls} null slide quiet=${r.quietOnNullSlide}`)
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (m === 'hint') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} `
      + (r.capturing
        ? `a render: no pill=${r.hidden} · toast logged=${r.toastLogged} not drawn=${r.noToastDrawn} · no chevrons=${r.noChevrons}`
        : r.midTalk
        ? `opened mid-talk: no pill=${r.hidden}`
        : r.printing
        ? `no pill on paper=${r.hidden}`
        : `shown=${r.shown} names V=${r.namesTheKey} button=${r.isAButton}`
          + ` · click plays=${r.clickStartsVoice} gone=${r.goneAfterClick} remembered=${r.remembered}`
          + ` · logged once=${r.inLog && r.noDoubleToast}`)
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'keys') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} play: \` opens=${r.playOpens} closes=${r.playCloses} azerty(²)=${r.azertyOpens}`
      + ` · edit: bare ignored=${r.editIgnoresBareKey} ⌃\` opens=${r.editCtrlOpens} ⌥\` opens=${r.editAltOpens}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (m === 'writeface') {
    const { PASS, ...checks } = r;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode} ${JSON.stringify(checks)}`);
    continue;
  }
  if (mode === 'filmrow') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} film row=${r.filmRowShown} · video row points at it=${r.videoRowPointsAtFilming}`
      + ` · opens the camera card=${r.cameraCardOpens} · refusal said=${r.refusalSaid} · Esc closes=${r.escCloses}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'endoftalk') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} a talk run out: spoke=${r.spoke} off at the end=${r.offAtTheEnd} said so=${r.saidTheEnd}`
      + ` · P with nothing left: said so=${r.saidNothingLeft} stayed off=${r.stayedOff} asked nothing=${r.askedNothing}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'voicelangs') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} opens on the deck's language=${r.openedOnTheDecksLanguage} only Spanish=${r.onlySpanishVoices}`
      + ` language row=${r.languageRow} flavor names languages=${r.flavorNamesLanguages} languages listed=${r.languagesListed} all=${r.allLanguages}`
      + ` · library asked in Spanish=${r.libraryAskedInSpanish} listed=${r.libraryListed} first ⏎ arms=${r.firstPressArms}`
      + ` second adds=${r.secondPressAdds} then picked=${r.thenPickedLikeAnyVoice}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'xss') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} ${r.rows} rows · script did not run=${r.scriptDidNotRun}`
      + ` nothing parsed=${r.nothingParsed} name literal=${r.nameIsLiteralText} flavor literal=${r.flavorIsLiteralText}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'elevenlabsv3') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} tone step shown=${r.toneStepShown}`
      + ` · tones offered=${r.toneLabels?.length ?? 0} under ${(r.toneGroups ?? []).join('|')} · sent short v3 cue "${r.sentStyle}" (not the gemini prose)`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'segoverflow') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} ${r.asked} sentences asked for`
      + ` · spoke the first=${r.spokeFirst} and the surplus=${r.spokeSurplus}`
      + ` · still advanced=${r.movedOn} · warned in the log=${r.warned} (not toasted=${r.notToasted})`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'switch') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} live spoke=${r.liveWasSpeaking}`
      + ` · picker listed the track=${r.pickerListedTrack}`
      + ` · orphaned live chain did not advance=${r.stayedPut} · now recorded=${r.nowRecorded}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'scroll') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} ${r.rows} rows, card scrolls=${r.scrollable}`
      + ` · selection stayed in view=${r.visibleThroughout}${r.lostAt ? ` (lost at ↓${r.lostAt})` : ''}`
      + ` · list scrolled=${r.scrolled} · hover held still=${r.hoverHeldStill}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'pausedefaults') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} a deck that says nothing holds 1s before the slide turns=${r.slideHeldOneSecond}`
      + ` (${r.slideTurnTook}ms)`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'pausemark') {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} ⟨PAUSE⟩ held ${r.took}ms between the sentences (≈600=${r.heldTheMark})`
      + ` · both said=${r.saidBoth} · never spoken=${r.neverSpoken} · never captioned=${r.neverCaptioned}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'stalebridge' || mode === 'foreignport') {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} ${mode === 'stalebridge' ? 'an old decklight bridge: "predates the engine picker"' : 'another program on the voice port: says so, not "restart decklight"'}`
      + ` (predates=${r.saysPredates} anotherProgram=${r.saysAnotherProgram})` + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'askingbridge') {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} waiting for the engine list turns: ${JSON.stringify(r.frames)} · stops when it lands=${r.answerReplacesIt}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (m === 'voices' && r.nothingSaved !== undefined) {
    // a deck with voices, opened for the first time (#1397)
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} nothing chosen=${r.nothingSaved} · the voice is in play=${r.inPlayUnasked}`
      + (r.spaceStarts !== undefined ? ` · ⎵ starts it=${r.spaceStarts} · each line by its own voice=${r.eachByItsVoice} · one notice of what is generated=${r.saidOnce} · playing saves no choice=${r.nothingSavedByPlaying}`
        + ` · Play slide ready=${r.playSlideReady} · Sound off stops it and is saved as off=${r.soundOff} · ⎵ advances again=${r.spaceAdvances} · Sound on=${r.soundOn}` : '')
      + (r.playsTheJoinedTrack !== undefined ? ` · plays the joined track, unlisted=${r.playsTheJoinedTrack} · builds follow=${r.buildFollowed} · the bridge is never asked=${r.bridgeNeverAsked} · no notice=${r.noNotice}`
        + ` · the panel counts what is saved=${r.countsThem} (${r.savedLine}) · rows say saved=${r.rowsSaySaved}` : '')
      + (r.held !== undefined ? ` · holds at the line with no take=${r.held} · shows its words=${r.showsItsWords} · offers Record…=${r.offersRecord} · nobody else reads it=${r.nobodyReadsIt}`
        + ` · → goes on=${r.wentOn} · Batchy by its voice=${r.batchySaid} · rows=${JSON.stringify(r.chips)}` : '')
      + (r.savedLinePlays !== undefined ? ` · the saved line plays=${r.savedLinePlays} · the unsaved one stops with the reason=${r.stopsWithTheReason} · and the fix=${r.saysTheFix} · nothing asked=${r.nothingAsked}` : '')
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (m === 'voices') {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} the presenter's lines from its own takes, never asked=${r.presenterByPicker}`
      + ` · batchy's by its own engine, voice and style=${r.batchyByItsVoice} · the mark never said=${r.markNeverSaid}`
      + ` · Who speaks says 2 voices=${r.headerSaysTwo} · rows in config order=${r.rowsInOrder} · performers named=${r.saysPerformers}`
      + (r.listenPoses !== undefined ? ` · the deck's character listens while Batchy speaks=${r.listened} (${r.listenPoses.join(',')})` : '')
      + (r.pairSamples !== undefined ? ` · both on screen throughout=${r.bothAlways} (${r.pairSamples} looks, ${r.pairGaps} gaps) · each spoke=${r.eachSpoke} · only one mouth=${r.oneMouth} · apart=${r.apart} · masks of their own=${r.ownMasks} · off is alone=${r.offIsAlone} · gone with the voice=${r.bothGone}` : '')
      + (r.presences !== undefined ? ` · the presenter's presence=${r.nobodyForPresenter} · Batchy's own character=${r.batchyCharacter} · switched=${r.absentThenShown} · no flash=${r.noFlash} · handed back=${r.handedBack}` : '')
      + (r.redoRows !== undefined ? ` · each line redone by its voice=${r.rowsByVoice} (${JSON.stringify(r.redoRows)}) · asks first=${r.asksFirst} · cancel goes back=${r.cancelReturns} · a refusal is said=${r.saysRefusal} · one line asked for=${r.askedForOne}` : '')
      + (r.rebuilt !== undefined ? ` · one line of what is saved=${r.joinedSaysWhy} · Save all=${r.rebuilt} · then its lip-sync, as it goes=${r.lipsSaid && r.lipsDone} · Add a voice… under More=${r.underMore} · speaker names in the captions control=${r.labelsSwitch}` : '')
      + (r.addedOne !== undefined ? ` · a bad id refused=${r.refusesABadId} · added=${r.addedOne} · given a performer=${r.gavePerformer} · rows follow=${r.rowsFollow} · all taken off=${r.tookAllOff} · one voice again=${r.oneVoiceAgain}`
        + ` · More AI voices… names the voice=${r.pickHeadsSay} · back changes nothing=${r.backChangesNothing} · saved for it alone=${r.pickedForOne} · opens on its own engine=${r.opensOnItsOwn} · the live voice stands=${r.livePickStands}` : '')
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'enginebar') {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} the engine is a bar at the top=${r.barAboveTheFilter} names it=${r.barNamesIt}`
      + ` · opens the engines=${r.opensTheEngines} · ready first, then needs setup=${r.groupedReadyFirst}` + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'audiotags' || mode === 'audiotagsv4') {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} ${mode === 'audiotagsv4' ? 'a v4 voice is sent the tags as written' : 'any other voice is sent the words alone'}=${r.saidAsWanted}`
      + ` · [long pause] ${mode === 'audiotagsv4' ? `left to the voice, slide turned in ${r.took}ms` : `held ${r.took}ms (≈1200`}=${r.heldLong}${mode === 'audiotagsv4' ? '' : ')'} · never captioned=${r.neverCaptioned}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'aliases') {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} a <PAUSE> element and an escaped &lt;pause&gt; held ${r.took}ms (≈1200=${r.heldBoth}) · all said=${r.saidAll}`
      + ` · never spoken=${r.neverSpoken} · never captioned=${r.neverCaptioned}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'livecache') {
    console.log((ok ? 'ok   ' : 'FAIL ') + mode + ': played ' + r.played + ', retained ' + r.clips + ' clips / ' + r.bytes + ' bytes, revoked ' + r.revoked);
    continue;
  }
  if (mode.startsWith('livetimeout')) {
    console.log((ok ? 'ok   ' : 'FAIL ') + mode + ': ' + JSON.stringify(r));
    continue;
  }
  if (mode === 'reccount') {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} the done card counts this take: first run ${(r.first ?? []).slice(0, 3).join('/')}`
      + ` paid=${r.firstRunPaid}, second ${(r.second ?? []).slice(0, 3).join('/')} free=${r.secondRunFree}`
      + ` · reconciles=${r.reconciles} · engine named=${r.namedTheEngine}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'recordseg&pause') {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} ⇧V baked ⟨PAUSE⟩ into the beats that hold it=${r.bakedThePause}`
      + ` (beats ${(r.beatBytes ?? []).join('/')} B, slide ${r.slideBytes} B) · never spoken=${r.neverSpokeTheMarker}`
      + ` · visemes silent there too=${r.lipSyncedToThePause} (${(r.lipDurations ?? []).join('/')}s)`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'sentpause') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} breathed between sentences by default=${r.breathedByDefault}`
      + ` (${r.defaultTook}ms to slide 2) · "0" switched it off=${r.zeroMeansNoBreath} (${r.zeroTook}ms)`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'beatpause') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} held after the clip=${r.heldAfterClip}`
      + ` · advanced once the hold elapsed=${r.advancedAfterHold}`
      + ` · still ran itself to the end=${r.reachedTheEnd}`
      + ` · deck-wide narration.beatPause held too=${r.deckWideHeld && r.deckWideAdvanced}`
      + ` · a slide's "0" wins=${r.slideZeroWins}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'filter') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} box focused on open=${r.focusedOnOpen}`
      + ` · "fr" found the French voice=${r.bareFindsLang} and opened the fold it hid in=${r.foldOpened}`
      + ` · lang:fr dropped the names=${r.langOnly} · accent-blind=${r.accentBlind}`
      + ` · empty says so=${r.emptySays} · clearing refolds=${r.clearedRefolds}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'sayshelves') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} folded to ${r.rows} rows`
      + ` · install row on BEST=${r.installRowShown} (opens Settings=${r.installPosted})`
      + ` · novelty expands in place=${r.noveltyExpands} · other languages too=${r.othersExpand}`
      + ` · ▶ warmed only the visible rows=${r.warmedOnlyVisible && r.foldedStayedCold}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'engineback' || mode === 'enginegone') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} asked the bridge for the saved engine=${r.askedForTheEngine}`
      + (mode === 'engineback'
        ? ` · kept voice and engine=${r.keptBoth} · spoke as it=${r.spokeAs}`
        : ` · said the bridge refused=${r.saidSo} · spoke with the bridge's own=${r.spokeAs}`)
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'roster') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} stale voice ${r.savedBefore} → ${r.savedAfter}`
      + ` (swapped=${r.swapped} persisted=${r.persisted} said so=${r.saidSo} spoke as it=${r.spokeAs})`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (m === 'segmanifest' || m === 'segsigned') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} `
      + (r.unsignedSegments
        ? `unsigned segments on a signed manifest ignored=${r.ignoredThem}`
          + ` · whole slide instead=${r.playedTheWholeSlide} · did not pace itself=${r.didNotAdvance}`
        : `each segment's own signature, verbatim=${r.playedEachSigned && r.keptTheQuery}`
          + ` · whole-slide entry too=${r.wholeSlideToo} · ran to the end=${r.ranToTheEnd}`)
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (m === 'segments' || m === 'segfold') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} every beat spoke=${r.spokeEverySegment}`
      + ` · whole-slide inside a segmented track=${r.wholeSlideToo}`
      + ` · ran to the end on its own=${r.ranToTheEnd} · asked for ${r.asked?.length} files`
      + (m === 'segfold' ? ` · warned the counts disagree=${r.warnedOverflow}` : '')
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'segmiss') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} first segment gone → whole slide=${r.fellBackAtArrival}`
      + ` (and moved on=${r.wentOn})`
      + ` · gap mid-slide → held=${r.heldThere} named the file=${r.namedTheFile} once=${r.saidItOnce}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'segnav') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} → mid-beat advanced exactly once=${r.midClip}`
      + ` · in order=${r.inOrder} · nothing played twice=${r.stillNothingTwice}`
      + ` · still reached the end=${r.reachedTheEnd}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'realsay') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} a REAL say bridge · ${r.rowCount} rows · shelf=${r.hasShelf}`
      + ` · Samantha offered=${r.samantha} · other languages folded=${r.othersFolded}`
      + ` · ${r.betterBuilds} Enhanced/Premium builds, plain twins left=${JSON.stringify(r.plainTwinsLeft)}`
      + ` · repeated rows=${JSON.stringify(r.repeatedRows ?? [])}`
      + (ok ? '' : `\n           rows: ${(r.sample ?? []).join(' | ')}\n           groups: ${JSON.stringify(r.groups)}`)
      + (r.exception ? ` \u00b7 ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'off') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} a deck that SHIPS a track arrives silent=${r.offByDefault}`
      + ` · \u2334 advances while off=${r.spaceAdvancedWhileOff}`
      + ` · \u{1F507} row first=${r.offRowFirst} and current=${r.offRowIsCurrent}`
      + ` · picking hands \u2334 to the voice=${r.spaceStartsAfterPick} (spoke=${r.spokeOnSpace})`
      + ` · Off stops it=${r.offStopped} and gives \u2334 back=${r.spaceAdvancesAgain}`
      + ` · remembered=${r.persistedOff}`
      + (r.exception ? ` \u00b7 ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'segpause&live') {
    console.log(ok ? 'ok  ' : 'FAIL', mode, r);
    continue;
  }
  if (mode === 'plainpause' || mode === 'segpause') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} navigating while paused stays paused=`
      + (mode === 'plainpause' ? `${r.heldOnNav}` : `${r.heldOnBuild && r.heldOnSlide}`)
      + ` · ⎵ starts what is on screen, never the file left=`
      + (mode === 'plainpause' ? `${r.resumedHere}` : `${r.resumedTheBeat && r.resumedTheSlide}`)
      + (ok ? '' : ` · heard ${JSON.stringify(r.heard)}`)
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'plainrec') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} un-opted track unchanged:`
      + ` one file for the slide=${r.playedTheWholeSlide} · did not auto-advance=${r.didNotAdvance}`
      + ` · → did not restart it=${r.steppedWithoutRestarting}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (m === 'micoffstep') {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} a slide out of step, on the plan card:`
      + ` named both numbers=${r.namedBothNumbers} · titles quiet=${r.titlesAndQuotesQuiet} · Start held=${r.blocked && r.enterHeld}`
      + ` · anyway stays visible=${r.anywayStaysVisible} · skip records the rest=${r.skipRecordsTheRest}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (m === 'micwarn') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} opened by ?record with no server answering:`
      + ` warned BEFORE the first beat=${r.warned} · named the cause=${r.namedTheCause}`
      + ` · still lets you record anyway=${r.stillOffersToRecord}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'recordseg&badconfig') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} a deck that builds its config elsewhere:`
      + ` the refusal reaches the card=${r.explainedTheRefusal}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'recordseg') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(10)} ⇧V wrote a beat per ⟨CLICK⟩=${r.wroteABeatPerClick}`
      + ` (${(r.beats ?? []).join(' ')}) · none for a one-breath slide=${r.noBeatsForAOneBreathSlide}`
      + ` · card offers segments: true=${r.namedSegments}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'bundledaudio') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} played the carried copy=${r.playedTheCarriedCopy} (${r.first})`
      + ` · same bytes=${r.sameBytes} · an uncarried slide plays its path=${r.otherSlidePlaysItsPath}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'recorded') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} silent slide stays quiet=${r.quietOnSlideWithNoNotes}`
      + ` · missing file warns=${r.warnsOnMissingFile}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (m === 'record' && (extra === 'flakethree' || extra === 'dead')) {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(12)} `
      + (extra === 'flakethree'
        ? `slide 3 failed once: saved ${r.wavSlides?.join(',')} after ${r.threeCalls} asks`
        : `slide 3 failed every time: "${r.missed}" · offered "${r.retryRow}" · the retry saved only 3=${r.retrySavedThree}`)
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (m === 'record') {
    if (!ok) console.error('   ', JSON.stringify(r));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(12)} `
      + (r.authored
        ? `wrote ${r.slides?.join(',')} to ${r.dir}/ (right folder=${r.dirIsRight}, offered up front as "${r.folderField}", labelled "${r.label ?? ''}")`
          + ` · nothing downloaded=${r.wentToDisk}`
          + ` · card says where=${r.saidWhere} and how to play it=${r.namedTheConfig}`
        : `no server → downloaded ${r.slides?.join(',')} (posted nothing=${r.wentToDisk})`
          + ` · card says downloads=${r.saidWhere} and WHY=${r.saidWhyNotTheDeck}`)
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'pause') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} slide 1 held ${r.heldFor}ms for its beat (>=900=${r.held})`
      + ` · and the deck still reached ${r.slide}/${r.total} on its own=${r.reachedEnd}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'pausenav') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} still on 1 mid-beat=${r.stayedForTheBeat}`
      + ` · jumped to ${r.visited?.join('→')} (asked for 4=${r.wentWhereAsked},`
      + ` never fell through to 2=${r.neverJumpedToTwo})`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (m === 'captions') {
    console.log(r.embedded
      ? `${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} preview shows no bar=${!r.shown} · C changes nothing=${r.stillNone} · the deck's setting kept=${r.settingKept}`
      : r.dead
        ? `${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} voice off shows the step=${r.voiceOffShowsTheStep} · the bridge failed=${r.failed} · the bar came back=${r.backAfterFailure}`
      : `${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} shown=${r.shown} · stage scale ${r.scale} (<1 here=${r.stageIsSmallHere})`
      + ` · caption ${r.px}px follows it=${r.followsTheStage} · voice off shows the step=${r.voiceOffShowsTheStep}`
      + ` · follows the voice=${r.followsTheVoice} · back after stop=${r.backAfterStop}`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'edited') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} spoke both=${r.spokeBefore} · after the edit: new sentence=${r.speaksTheEdit}`
      + ` · neighbour not re-fetched=${r.keepsTheNeighbour} · old sentence never=${r.neverTheOldOne} · ${r.ttsCalls} tts calls`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  if (mode === 'modules') {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} M is review now=${r.mIsReviewNow} · finder lists slides=${r.listsSlides}`
      + ` modules=${r.listsModules} (marked=${r.moduleRowMarked}, current hidden=${r.hidesCurrentModule})`
      + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
    continue;
  }
  const detail = mode === 'healthy'
    ? ''
    : ` · stopped=${r.stopped} explained=${r.explained} window=${r.windowUp} log=${r.logUp}`;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${mode.padEnd(8)} slide ${r.slide}/${r.total} · ${r.ttsCalls} tts calls, ${r.failures} failed${detail}`
    + (r.exception ? ` · ${r.exception.split('\n')[0]}` : ''));
  if (r.lastMessage) console.log(`       message: "${r.lastMessage}"`);
}
// The cost report, printed always. `verify` caps this harness at a multiple of
// the per-harness budget precisely because its cost is a SUM over modes
// (test/verify.mjs), and the only way to see that sum growing — before it
// becomes a timeout on somebody's PR — is to print it.
const total = timings.reduce((a, [, ms]) => a + ms, 0);
console.log(`\nnarration-render: ${timings.length} modes in ${(total / 1000).toFixed(1)}s`);
// Said out loud even when the retry saved the run: a stall that stops being
// reported is a stall that stops being investigated, and #323 is open precisely
// because nobody could tell which mode it was.
if (stalled.length) console.log(`  STALLED and retried: ${stalled.join(', ')}`);
for (const [name, ms] of [...timings].sort((a, b) => b[1] - a[1]).slice(0, 3)) {
  console.log(`  slowest: ${name} ${(ms / 1000).toFixed(1)}s`);
}
if (bad) { console.error('narration-render: FAILED'); process.exit(1); }
console.log('narration-render: PASS');
