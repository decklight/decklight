// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The engine harness's fake server (test/engine.html): fetch answers everything
// fast so nothing stays pending, and the routes a mode needs answer as the edit
// server would. Shared by every mode, as it was inline: not split per mode yet.
// What it answers with is the page's (CALLS, LK_SRC, FAKE_HISTORY…) or, for a
// fixture only one file's modes use, that file's.

    // No network in a harness: answer everything fast so nothing stays pending.
    // The restore overlay (R) is the exception — it only exists when an edit
    // server does, so that mode stands one up in miniature: enough of /deck/ping
    // and /deck/edit/history for the overlay to mount and list something real.
    window.fetch = async (url, init) => {
      const u = String(url);
      // a file's bytes (a picture, a video) are not JSON: recorded by name and type
      if (init?.method === 'POST') CALLS.post.push({ u, body: init.body instanceof Blob ? { file: init.body.name, type: init.headers?.['content-type'] } : JSON.parse(init.body ?? '{}') });
      else CALLS.get.push(u);
      if (HARNESS_MODE === 'emptydeck') {
        if (u.endsWith('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: false });
        if (u.endsWith('/deck/edit/slide') && init?.method === 'POST') {
          return json({ ok: true, slide: 1, total: 1, inPlace: true, section: '<section><h2>First slide</h2></section>', undo: 1 });
        }
      }
      if (HARNESS_MODE === 'decksettings' && init?.body instanceof Blob) return json({ ok: true, src: `assets/${init.body.name}`, bytes: init.body.size });
      // a slide's source (Copy slide reads it when the Slide menu opens or an
      // overview cell is chosen): answered here, before any mode's catch-all
      // for /deck/edit/slide takes the read for a slide op
      if (new URL(u, location.href).pathname.endsWith('/deck/edit/slide/source')) {   // not …/sources, the sources editor's
        const n = Number(new URL(u, location.href).searchParams.get('slide'));
        return json({ ok: true, html: `<section data-layout="centered"><h2>Slide ${n} as filed</h2><aside class="notes"><p>Its notes.</p></aside></section>` });
      }
      // every panel, one Esc each (escapeall): enough of each route for its
      // panel to open; anything else is a plain ok
      if (HARNESS_MODE === 'escapeall') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [{ name: 'claude', label: 'Claude Code' }] });
        if (u.includes('/deck/edit/history/changes')) return json({ ok: true, parent: null, stops: [], changed: 0, added: 0, removed: 0 });
        if (u.includes('/deck/edit/history/at')) return new Response('<!doctype html><p>old</p>', { headers: { 'content-type': 'text/html' } });
        if (u.includes('/deck/edit/history')) return json({ ok: true, entries: FAKE_HISTORY });
        if (u.includes('/deck/edit/commit') && (init?.method ?? 'GET') === 'GET') {
          return json({ ok: true, dirty: true, lines: 7, files: ['deck.html'], sinceMs: 0, nag: false, canWrite: true, messages: false,
            deck: 'engine.html', describer: null, subjectsOff: true, tags: [], push: null, slides: { changed: 1, added: 0, removed: 0 } });
        }
        if (u.includes('/deck/edit/design-system/browse')) return json({ ok: true, systems: [
          { name: 'acme', marketplace: 'acme-mkt', qualified: 'acme@acme-mkt', group: 'Acme', version: '1.2.0', description: 'Acme Brand', used: false }] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: '<h1>One</h1>' });
        if (u.includes('/deck/review/comments')) return json({ ok: true, records: [] });
        if (u.includes('/deck/edit/inspect')) return json({ ok: true, file: 'engine.html', lines: [1, 2], blocks: [], findings: [] });
        if (u.includes('/deck/edit/narration/tracks')) return json({ ok: true, tracks: [] });
        if (u.includes('/deck/edit/export/estimate')) return json({ ok: true, bytes: 1000 });
        if (u.includes('/deck/edit/theme/browse')) return json({ ok: true, themes: [] });
        return json({ ok: true });
      }
      // The steps over the versions (historysteps, PRESENTING_EDITING): three
      // steps, the newest undone, over the fake commits; `nogit` is a deck git
      // has no record of, which still has its steps.
      if (HARNESS_MODE === 'historysteps') {
        const nogit = /[?&]nogit\b/.test(location.search);
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 2, redo: 1, git: !nogit, agents: [] });
        if (u.includes('/deck/edit/steps/changes')) return json({ ok: true, parent: 'step:base', stops: [{ kind: 'changed', slide: 2, was: 2 }], changed: 1, added: 0, removed: 0 });
        if (u.includes('/deck/edit/steps/at')) return new Response('<!doctype html><p>a step</p>', { headers: { 'content-type': 'text/html' } });
        // `cold`: a server that started on uncommitted work, which has no steps for it
        if (u.includes('/deck/edit/steps') && /[?&]cold\b/.test(location.search)) {
          return json({ ok: true, base: false, baseCommitted: false, baseSlides: 5, dirty: true, undo: 0, redo: 0, steps: [] });
        }
        if (u.includes('/deck/edit/steps')) return json({ ok: true, base: true, baseCommitted: !nogit, baseSlides: 5, dirty: nogit ? null : true, undo: 2, redo: 1, steps: [
          { id: 3, what: 'colours', slide: 4, at: Date.now() - 5000, undone: true, committed: false, slides: 5 },
          { id: 2, what: 'notes', slide: 2, at: Date.now() - 90000, undone: false, committed: false, slides: 5 },
          { id: 1, what: '<b>layout</b>', slide: 1, at: Date.now() - 7200000, undone: false, committed: !nogit, slides: 5 },
        ] });
        if (u.includes('/deck/edit/history')) return nogit ? json({ ok: false, error: 'git is off for this session — there is no history' }, 409) : json({ ok: true, entries: FAKE_HISTORY });
        if (u.includes('/deck/edit/undo/to')) return json({ ok: true, dir: JSON.parse(init.body).id === 3 ? 'redo' : 'undo', moved: 1, undo: 1, redo: 2 });
      }
      if (HARNESS_MODE === 'restore' || HARNESS_MODE === 'historydetails' || HARNESS_MODE === 'historychanges'
        || HARNESS_MODE === 'historycaptions' || HARNESS_MODE === 'historybuilds') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/history/changes')) {
          const ref = new URL(u, location.href).searchParams.get('ref');
          window.__changesAsked = [...(window.__changesAsked ?? []), ref];
          const stops = {
            aaaaaaa: [{ kind: 'changed', slide: 2, was: 2 }, { kind: 'removed', was: 3 }, { kind: 'added', slide: 4 }],
            bbbbbbb: [],
          }[ref] ?? [{ kind: 'added', slide: 1 }];
          return json({ ok: true, ref, parent: ref === 'aaaaaaa' ? 'bbbbbbb' : ref === 'bbbbbbb' ? 'ccccccc' : null, stops,
            changed: stops.filter((x) => x.kind === 'changed').length, added: stops.filter((x) => x.kind === 'added').length,
            removed: stops.filter((x) => x.kind === 'removed').length });
        }
        if (u.includes('/deck/edit/history')) return json({ ok: true, entries: FAKE_HISTORY });
        if (u.includes('/deck/edit/restore')) return json({ ok: true, changed: true, short: 'aaaaaaa', undo: 1, redo: 0 });
      }
      // The commit window (K, and its ⌘K/⌃K alias) needs an edit server for
      // editAvailable, plus the two routes it actually calls. `messages:false`
      // so no agent is asked to draft a subject — the shortcut is what is under
      // test here, not the drafting.
      // the lock route answers in every write-mode harness: the bar's Lock
      // button and the chip post to it wherever the bar is on screen
      if (u.includes('/deck/edit/lock') && init?.method === 'POST') { const b = JSON.parse(init?.body ?? '{}'); return json({ ok: true, locked: b.locked === true }); }
      // the lock (lockmode): write mode, unlocked
      if (HARNESS_MODE === 'lockmode') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [], noTrust: false, locked: false });
        if (u.includes('/deck/edit/lock')) { const b = JSON.parse(init?.body ?? '{}'); return json({ ok: true, locked: b.locked === true }); }
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: '<h1>One</h1>' });
      }
      // the clipped badge (clipbadge): write mode, and a file with nothing of its own to add
      if (HARNESS_MODE === 'clipbadge') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [], noTrust: false, locked: false });
        if (u.includes('/deck/edit/check')) return json({ ok: true, findings: [], slides: 5, file: 'engine.html' });
      }
      // no-trust mode (notrustmode): the one probe says so, and nothing edits
      if (HARNESS_MODE === 'notrustmode') {
        if (u.includes('/deck/ping')) {
          const pathname = decodeURIComponent(location.pathname).replace(/^\/([a-z]):/i, (_, drive) => drive.toUpperCase() + ':');
          const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pathname));
          const fileIds = [Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')];
          return json({ ok: true, name: 'engine.html', fileIds, noTrust: true, locked: true, phone: false, container: false });
        }
      }
      if (HARNESS_MODE === 'commit') {
        if (u.includes('/deck/ping')) {
          return json({ ok: true, undo: 0, redo: 0, git: true, agents: [],
            commit: { dirty: true, lines: 7, files: ['deck.html', 'deck.review.jsonl'], sinceMs: 0, nag: false, canWrite: true, messages: false,
              slides: { changed: 2, added: 1, removed: 0 } } });
        }
        // The agent's proposal, held for a second so the wait can be watched:
        // one commit, or (window.__plan = 'several') three, the last of them
        // the review sidecar's.
        if (u.includes('/deck/edit/commit/plan')) {
          window.__planAsks = (window.__planAsks ?? 0) + 1;
          if (window.__plan === 'several') {
            return json({ ok: true, base: 'b1',
              units: [{ id: 1, where: 'slide 3', slides: [3] }, { id: 2, where: 'slide 4', slides: [4] }, { id: 3, where: 'slides 3-4', slides: [3, 4] }, { id: 4, where: 'deck.review.jsonl', slides: [] }],
              commits: [{ subject: 'shorten the agent slide', units: [1] }, { subject: 'recolour the tools box', units: [2, 3] },
                { subject: 'review: resolve 1 comment', units: [4] }] });
          }
          // an answer the server could not read (#908), or a tree with nothing to describe
          if (window.__plan === 'unread' || window.__plan === 'empty') {
            return json({ ok: true, base: 'b0', units: [{ id: 1, where: 'slide 3' }], commits: [{ subject: '', units: [1] }],
              ...(window.__plan === 'unread' ? { unread: true, answer: 'banana' } : {}) });
          }
          await new Promise((ok) => setTimeout(ok, 1500));
          return json({ ok: true, base: 'b0', units: [{ id: 1, where: 'slide 3' }], commits: [{ subject: 'split the crowded video slides', units: [1] }] });
        }
        const after = () => ({ undo: 0, redo: 0, dirty: false, lines: 0, sinceMs: 0, nag: false, canWrite: true,
          tags: window.__tags ?? [], push: window.__push ?? null });
        if (u.includes('/deck/edit/commit/split')) {
          window.__split = JSON.parse(init?.body ?? '{}');
          window.__splits = (window.__splits ?? 0) + 1;
          const taken = window.__split.commits.filter((c) => !c.skip);
          const left = window.__split.commits.filter((c) => c.skip);
          const subjects = taken.map((c) => c.message);
          // what was unticked comes back re-cut against the new HEAD, renumbered
          const more = left.length ? {
            dirty: true, lines: 4,
            left: { base: 'b2', units: left.map((c, i) => ({ id: i + 1, where: 'slide 4', slides: [4] })),
              commits: left.map((c, i) => ({ subject: c.message, units: [i + 1] })) },
          } : { left: null };
          return json({ ok: true, committed: true, count: subjects.length, subjects, subject: subjects.at(-1), ...after(), ...more });
        }
        if (u.includes('/deck/edit/commit/tag')) {
          window.__tagged = JSON.parse(init?.body ?? '{}').name;
          window.__tags = [window.__tagged];
          return json({ ok: true, tag: window.__tagged, tags: window.__tags, push: window.__push ?? null });
        }
        if (u.includes('/deck/edit/commit/push')) {
          window.__pushes = (window.__pushes ?? 0) + 1;
          window.__pushBody = JSON.parse(init?.body ?? '{}');
          await new Promise((ok) => setTimeout(ok, 400));
          window.__push = { ...window.__push, state: 'ok', ahead: 0, behind: 0, upstream: `${window.__push.remote}/${window.__push.branch}`, blocked: null };
          return json({ ok: true, pushed: true, remote: window.__push.remote, branch: window.__push.branch, pushedTags: window.__pushBody.tags !== false, tags: window.__tags ?? [], push: window.__push });
        }
        if (u.includes('/deck/edit/commit/subject')) {
          return json({ ok: true, subject: 'the first commit' });
        }
        if (u.includes('/deck/edit/commit') && (init?.method ?? 'GET') === 'GET') {
          return json({ ok: true, dirty: window.__clean !== true, lines: 7, files: ['deck.html', 'deck.review.jsonl'], sinceMs: 0, nag: false,
            canWrite: true, messages: window.__commitMessages === true, deck: 'engine.html',
            describer: window.__describer === undefined ? { name: 'claude', label: 'Claude Code' } : window.__describer,
            subjectsOff: window.__subjectsOff === true, tags: window.__tags ?? [], push: window.__push ?? null,
            slides: window.__clean === true ? null : { changed: 2, added: 1, removed: 0 } });
        }
        if (u.includes('/deck/edit/commit')) {
          window.__committed = JSON.parse(init?.body ?? '{}').message;
          return json({ ok: true, committed: true, subject: window.__committed, ...after() });
        }
      }
      // The hand-over rows (PRESENTING) are write-mode only, so this mode
      // stands up the two routes they use: a ping so editAvailable is true,
      // and the export itself. `exportfail` is the same deck with a server
      // that refuses, which is the branch that must not leave the row looking
      // like it silently did nothing.
      if (u.includes('/deck/edit/export/status') && HARNESS_MODE.startsWith('export')) {
        if (window.__exportDisconnected) throw new TypeError('Failed to fetch');
        return json({ ok: true, job: window.__exportJob ?? null });
      }
      if (HARNESS_MODE === 'exportreconnect') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/export?id=')) {
          const id = new URL(u, location.href).searchParams.get('id');
          window.__exportJob = { id, kind: 'pptx', what: 'PowerPoint', state: 'slide', n: 3, of: 5, awake: true };
          window.__exportDisconnected = true;
          throw new TypeError('Failed to fetch');
        }
      }
      if (HARNESS_MODE === 'exportpptx' || HARNESS_MODE === 'exportfail' || HARNESS_MODE === 'exportvideo' || HARNESS_MODE === 'exportmodule') {
        if (u.endsWith('/deck/edit/export/video-name')) {
          return json({ stem: 'course', total: 4, chapters: { '2-3': '02-consumers' } });
        }
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        // The video card's voices: a folder recorded by `say` (a manifest),
        // your own take (no manifest, rendered off the disk), and a piper bridge.
        if (HARNESS_MODE === 'exportvideo' && u.includes('/deck/edit/narration/tracks')) {
          return json({ ok: true, tracks: [
            // …of two of the deck's three slides with notes: the third is the gap the card names
            { dir: 'voices/me', files: 3, segments: false, ext: 'wav', engine: null, voice: null, manifest: false, renders: true, mine: true, slides: [1, 2], faces: [] },
            // only beats, no whole-slide file: nothing a render can play
            { dir: 'voices/beatsonly', files: 2, segments: true, ext: 'wav', engine: null, voice: null, manifest: false, renders: false },
            { dir: 'voiceover', files: 2, segments: false, ext: 'm4a', engine: 'say', voice: 'Samantha', manifest: true, stale: 0, slides: [1, 2, 3] },
            // voiced from notes the deck no longer has on two slides (#536): offered, marked
            { dir: 'voices/older', files: 4, segments: false, ext: 'm4a', engine: 'say', voice: 'Daniel', manifest: true, stale: 2, slides: [1, 2, 3] },
          // a machine without Rhubarb, when the test asks for one
          ], visemes: window.__noRhubarb ? 'Rhubarb is not installed' : null });
        }
        if (HARNESS_MODE === 'exportvideo' && u.endsWith('/ping')) {
          return json({ ok: true, engine: 'piper', model: 'en_US-ryan-high', stylable: false, voices: [['en_US-ryan-high', 'local']] });
        }
        // the bundle card's figures: 12 files, ten minutes of voice; this
        // machine's ffmpeg has AAC and no Opus, so Opus is shown blocked
        if (u.includes('/deck/edit/export/estimate')) {
          return json({ ok: true, base: 800000, audio: {
            files: 12, bytes: 40e6, seconds: 600, folders: 'voices/t/ (12)',
            original: 53e6, aac: 3.2e6, opus: null, why: { opus: 'needs ffmpeg with libopus' } } });
        }
        // one chapter (#840): named after it, and the notes `decklight bundle`
        // prints after it; a chapter the server will not bundle, refused
        if (HARNESS_MODE === 'exportmodule' && u.includes('/deck/edit/export')) {
          const { module } = JSON.parse(init?.body ?? '{}');
          if (window.__refuseModule) return json({ ok: false, error: `--module: no chapter "${module}" in this deck` }, 409);
          return json({ ok: true, kind: 'bundle', seconds: 0.4, ...(module === 2
            ? { file: 'deck-operations.html', notes: ['narration: inlined 1 voice manifest(s) — the audio stays in its bucket',
              'module 2 of 2: Operations — slides 4–4 of the deck, 1–1 in the bundle',
              'narration audio: 1 file(s) stay beside the deck, in voices/t/ (1) — ship them next to the bundle, or bundle with --audio [original|aac|opus] to carry them inside'] }
            : { file: 'deck-standalone.html', notes: [] }) });
        }
        if (u.includes('/deck/edit/export')) {
          const { kind, fix } = JSON.parse(init?.body ?? '{}');
          if (HARNESS_MODE === 'exportvideo' && !fix) {
            return json({ ok: false, preflight: {
              missing: [2, 3], stale: [], lipsync: [], audioSlides: 2, engine: 'piper', canFix: true,
            } }, 409);
          }
          return HARNESS_MODE === 'exportfail'
            ? json({ ok: false, error: 'no Chrome found — install one, or point $CHROME at it' }, 503)
            : json({ ok: true, kind, file: kind === 'pptx' ? 'deck.pptx' : kind === 'video' ? 'course-02-consumers.mov'
              : kind === 'bundle' ? 'deck-standalone.html' : 'deck.handout.pdf', seconds: 6.2,
              ...(kind === 'video' ? { voiced: 'voices/en-us-ryan-high' } : {}) });
        }
      }
      // The agent card's log (A, docked): the server keeps the session's asks
      // and /deck/ping hands them back, so a reload still shows them.
      if (HARNESS_MODE === 'agentlog') {
        if (u.includes('/deck/ping')) {
          return json({ ok: true, undo: 0, redo: 0, git: true, agents: [{ name: 'claude', label: 'Claude Code' }],
            agentAsks: [{ id: 1, agent: 'claude', prompt: 'make the title shorter', slide: 1, startedAt: Date.now() - 60000,
              state: 'done', ok: true, changed: true, tail: 'Shortened the title.' }] });
        }
        if (u.includes('/deck/edit/agent')) return json({ ok: true, agent: 'claude', label: 'Claude Code' });
      }
      // Design systems… (SPEC DESIGN_SYSTEMS): the edit server lists what the
      // registered marketplaces offer and what the deck uses; marking toggles it
      if (HARNESS_MODE === 'designsystems') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/design-system/browse')) {
          return json({ ok: true, cacheOnly: true, unfetched: ['decklight'], stale: ['old-mkt'], systems: [
            { name: 'acme', marketplace: 'acme-mkt', qualified: 'acme@acme-mkt', group: 'Acme', version: '1.2.0', description: 'Acme Brand', used: false },
            { name: 'globex', marketplace: 'acme-mkt', qualified: 'globex@acme-mkt', group: 'Acme', version: '2.0.0', description: 'Globex', used: true },
            { name: 'future', marketplace: 'acme-mkt', qualified: 'future@acme-mkt', group: 'Acme', missing: 'future@acme-mkt needs a newer decklight', used: false },
          ] });
        }
        if (u.includes('/deck/edit/design-system/mark')) {
          const body = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, ref: body.ref, used: body.used, changed: true, undo: 1, redo: 0 });
        }
      }
      // Marketplaces… (SPEC MARKETPLACES_SCREEN): the list is the cache's;
      // the check says acme is behind its source; an update answers with
      // what's new; and an add is nothing registered until the second ⏎ —
      // the first only says what would be cloned or read, a path that is not
      // a marketplace is refused in a sentence — after which every browse
      // route answers with what it offers
      if (HARNESS_MODE === 'marketplaces') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        const A1 = 'a'.repeat(40), B1 = 'b'.repeat(40);
        const acmeNews = { at: new Date().toISOString(), from: A1, to: B1, first: false,
          added: [{ type: 'theme', name: 'frost', version: '0.1.0' }], removed: [{ type: 'theme', name: 'old', version: null }],
          changed: [{ type: 'theme', name: 'nord', from: '1.0.0', to: '1.1.0' }] };
        const acmeNewer = [{ qualified: 'nord@acme', type: 'theme', from: '1.0.0', to: '1.1.0', how: 'decklight theme add nord@acme <deck>' }];
        if (u.includes('/deck/edit/marketplaces')) {
          const up = !!window.__mkUpdated;
          return json({ ok: true, cacheOnly: true, marketplaces: [
            { name: 'acme', source: 'acme/decklight-themes', ref: null, commit: up ? B1 : A1, firstParty: false, local: false, state: 'fetched',
              description: null, counts: { theme: 2 }, changes: up ? acmeNews : null, newer: up ? acmeNewer : [] },
            { name: 'decklight', source: 'decklight/decklight-plugins-official', ref: null, commit: null, firstParty: true, local: false, state: 'unfetched',
              description: null, counts: {}, changes: null, newer: [] },
            ...(window.__mkRegistered ? [{ name: 'northwind', source: '/talks/northwind', ref: null, commit: null, firstParty: false, local: true, state: 'fetched',
              description: null, counts: { 'design-system': 1, theme: 1, font: 1 }, changes: null, newer: [] }] : []),
          ] });
        }
        if (u.includes('/deck/edit/marketplace/check')) {
          return json({ ok: true, marketplaces: [
            { name: 'acme', source: 'acme/decklight-themes', ref: null, local: false, commit: window.__mkUpdated ? B1 : A1, remote: B1, error: null, state: window.__mkUpdated ? 'current' : 'behind' },
            { name: 'decklight', source: 'decklight/decklight-plugins-official', ref: null, local: false, commit: null, remote: null, error: null, state: 'unfetched' },
          ] });
        }
        if (u.includes('/deck/edit/marketplace/update')) {
          const body = JSON.parse(init?.body ?? '{}');
          if (body.name !== 'acme') return json({ ok: false, error: `${body.name}: git clone failed — offline?` }, 409);
          window.__mkUpdated = true;
          return json({ ok: true, name: 'acme', commit: B1, changes: acmeNews, counts: { theme: 2 }, newer: acmeNewer, said: 'updated acme — 2 entries' });
        }
        if (u.includes('/deck/edit/marketplace/add')) {
          const body = JSON.parse(init?.body ?? '{}');
          if (body.spec === './plain') return json({ ok: false, error: '/talks/plain has no .decklight/marketplace.json — is it a marketplace?' }, 400);
          // a remote with a branch: the plan names the ref it would clone at
          if (body.spec === 'acme/themes') {
            return json({ ok: true, confirm: true, plan: { spec: 'acme/themes', ref: body.ref ?? null, kind: 'github', url: 'https://github.com/acme/themes.git', path: null,
              does: `clone https://github.com/acme/themes.git${body.ref ? ` at ${body.ref}` : ''} with your git credentials on this machine`, registered: null } });
          }
          const plan = { spec: '/talks/northwind', ref: null, kind: 'local', url: null, path: '/talks/northwind', does: 'register /talks/northwind — read in place, nothing is fetched', registered: null };
          if (body.confirm !== true) return json({ ok: true, confirm: true, plan });
          window.__mkRegistered = true;
          return json({ ok: true, name: 'northwind', spec: plan.spec, refreshed: false, counts: { 'design-system': 1, theme: 1, font: 1 }, said: 'registered northwind from /talks/northwind — 3 entries' });
        }
        if (u.includes('/deck/edit/design-system/browse')) {
          return json({ ok: true, cacheOnly: true, unfetched: [], stale: [], systems: window.__mkRegistered
            ? [{ name: 'northwind', marketplace: 'northwind', qualified: 'northwind@northwind', group: 'Northwind', version: '1.0.0', description: 'Northwind Traders', used: false }] : [] });
        }
        if (u.includes('/deck/edit/theme/browse')) {
          return json({ ok: true, stale: [], themes: window.__mkRegistered ? [{ name: 'northwind-dark', marketplace: 'northwind', qualified: 'northwind-dark@northwind', title: 'Northwind', description: '' }] : [] });
        }
        if (u.includes('/deck/edit/font/browse')) return json({ ok: true, cacheOnly: true, stale: [], unfetched: [], fonts: [] });
      }
      // Check deck… (src/core/deckcheck.js): the file's half of the check for
      // the whole deck, each finding with the fix the server would apply; a
      // fix is recorded (window.__fixed) and answered as done; Migrate is the
      // server's own run. No agent on this machine: a judgement row has no fix.
      // The review of a held change (src/core/fixreview.js), opened on a
      // script candidate the harness hands it: the slide list, text mode, D, P.
      if (HARNESS_MODE === 'reviewpanel') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [{ name: 'claude', label: 'Claude Code' }] });
        if (u.includes('/deck/edit/candidate/discard')) { window.__discarded = JSON.parse(init?.body ?? '{}'); return json({ ok: true, discarded: true }); }
        if (u.includes('/deck/edit/candidate/apply')) { window.__applied = JSON.parse(init?.body ?? '{}'); return json({ ok: true, changed: true, said: 'applied 1 of 2 · 1 rejected', commit: { subject: 'script: written for the ear on slide 2', body: '' } }); }
        if (u.includes('/deck/edit/candidate')) return json({ ok: true, ...window.__candidate });
      }
      if (HARNESS_MODE === 'deckcheck') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [], agentAsks: window.__asks ?? [] });
        // a fix held for review (#907): the candidate, and its discard
        if (u.includes('/deck/edit/candidate/discard')) { window.__discarded = JSON.parse(init?.body ?? '{}'); return json({ ok: true, discarded: true }); }
        if (u.includes('/deck/edit/candidate')) return json({ ok: true, ...window.__candidate });
        if (u.includes('/deck/edit/check/fix') && window.__candidate) {
          (window.__fixed ??= []).push(JSON.parse(init?.body ?? '{}'));
          return json({ ok: true, changed: false, held: true, said: 'renamed', candidate: { ok: true, ...window.__candidate } });
        }
        if (u.includes('/deck/edit/check/fix')) {
          const body = JSON.parse(init?.body ?? '{}');
          (window.__fixed ??= []).push(body);
          const ask = { id: 90 + window.__fixed.length, agent: 'decklight', label: 'decklight', kind: 'fix', title: `fix: ${body.rule}`, prompt: 'x', startedAt: Date.now(), state: 'done', ok: true, changed: true, tail: 'done' };
          (window.__asks ??= []).push(ask);
          return json({ ok: true, changed: true, said: `fixed ${body.rule}`, ask, undo: 1, redo: 0 });
        }
        if (u.includes('/deck/edit/check')) return json({ ok: true, file: 'engine.html', slides: 10, findings: window.__fileFindings ?? [] });
        if (u.includes('/deck/edit/design-system/migrate')) {
          const body = JSON.parse(init?.body ?? '{}');
          window.__migrated = body;
          const ask = { id: 7, agent: 'decklight', label: 'decklight', kind: 'migrate', title: 'migrate to acme 3.0.0', prompt: `decklight design-system migrate ${body.ref} engine.html`, startedAt: Date.now(), state: 'done', ok: true, changed: true, tail: 'roles    text-main → text-body' };
          (window.__asks ??= []).push(ask);
          return json({ ok: true, by: 'server', renamed: 3, version: '3.0.0', ask });
        }
        if (u.includes('/deck/edit/inspect')) return json({ ok: true, file: 'engine.html', lines: [1, 2], blocks: [], findings: [] });
      }
      // The agent review (cli/agent-review.mjs): the POST answers how many parts
      // it will read, progress arrives as 'review' events, and the GET hands
      // back whatever findings the mode has put in window.__reviewFindings.
      if (HARNESS_MODE === 'agentreview') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [{ name: 'claude', label: 'Claude Code' }] });
        if (u.includes('/deck/edit/review') && init?.method === 'POST') return json({ ok: true, of: 1, agent: 'claude', label: 'Claude Code' });
        if (u.includes('/deck/edit/review')) {
          const findings = window.__reviewFindings ?? [];
          return json({ ok: true, reviewed: !!window.__reviewFindings, running: false, agent: 'claude', findings, failed: [] });
        }
        if (u.includes('/deck/edit/agent')) return json({ ok: true, agent: 'claude', label: 'Claude Code' });
      }
      // Enhance the voiceover script (cli/enhance.mjs): the route answers how many
      // slides it will ask about; the rest arrives as 'enhance' events.
      if (HARNESS_MODE === 'enhance') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [{ name: 'claude', label: 'Claude Code' }] });
        // the notes editor saves its box before a rewrite is asked for
        if (u.includes('/deck/edit/slide/notes')) return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
        // a rewrite held for review (#907): the candidate, and its discard
        if (u.includes('/deck/edit/candidate/discard')) { window.__discarded = JSON.parse(init?.body ?? '{}'); return json({ ok: true, discarded: true }); }
        if (u.includes('/deck/edit/candidate')) return json({ ok: true, ...window.__candidate });
        if (u.includes('/deck/edit/enhance') || u.includes('/deck/edit/rewrite')) {
          const body = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, of: body.slides === 'all' ? 3 : 1, agent: 'claude', label: 'Claude Code', kind: body.tool ?? body.kind });
        }
      }
      // S opens the notes editor, which needs an edit server behind it
      if (HARNESS_MODE === 'skeys' && !new URLSearchParams(location.search).has('nosrv') && u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
      // The Publish row (PRESENTING) is the one that reaches off the machine,
      // so it is two presses: the plan, shown, then the push. Both routes are
      // stood up here — and the plan is a GET on purpose, which is half of
      // what the assertions check.
      if (HARNESS_MODE === 'publish') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        // the longer path first: /deck/edit/publish is a prefix of /deck/edit/publish/plan
        if (u.includes('/deck/edit/publish/plan')) {
          return json({ ok: true, remote: 'origin', branch: 'gh-pages', bundled: false,
            url: 'https://acme.github.io/talks/', signing: true, why: null });
        }
        if (u.includes('/deck/edit/publish')) {
          return json({ ok: true, remote: 'origin', branch: 'gh-pages', commit: 'abc1234',
            url: 'https://acme.github.io/talks/' });
        }
      }
      // Insert-from-a-template (UNITS#REST): three routes, and the second one
      // is the interesting shape — a template read as a list of slides, each
      // saying what it points at that THIS deck will not have.
      if (HARNESS_MODE === 'sourcesedit') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/slide/sources')) {
          const b = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, changed: true, undo: 1, redo: 0,
            dropped: b.links.filter((l) => /^javascript:/i.test(l.href ?? '')).map((l) => l.href) });
        }
      }
      if (HARNESS_MODE === 'decktheme') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (/\/deck\/edit\/theme$/.test(u)) return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
      }
      if (HARNESS_MODE === 'browse') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (/\/deck\/edit\/theme$/.test(u)) return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/theme/browse')) return json(FAKE_BROWSE);
        if (u.includes('/deck/edit/theme/mark')) {
          const { ref, marked } = JSON.parse(init?.body ?? '{}');
          // The refusal is `theme add`'s own, verbatim — the picker is not
          // allowed to have a laxer opinion than the command line.
          return ref === 'broken@nord-pack'
            ? json({ error: 'broken fails the theme contract', problems: ['--fg is not defined'] }, 400)
            : json({ ok: true, ref, marked, changed: true, undo: 1 });
        }
      }
      // Element edit mode (E, then right-click a slide element — #112) needs
      // an edit server to exist at all, same as every other write-mode
      // feature here: enough of /deck/ping for editAvailable, plus the four
      // /deck/edit/element/* routes the menu's actions actually call.
      // Mouse editing (authoring.js): a double-click saves through the SOURCE
      // of the element and the content route, and the slide operations are one
      // POST each answering with the slide to land on.
      // the overview rearranging slides (overviewedit): the slide route, answering where to land
      if (HARNESS_MODE === 'overviewedit') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/slide')) {
          const b = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, slide: b.op === 'move' ? b.to : b.op === 'delete' ? b.slide : b.slide + 1, total: 5, undo: 1, redo: 0 });
        }
      }
      // `editbar` is the same server, driven from the bar and the selection
      // find and replace (findreplace): two matches the file has, a replace that answers its count,
      // and FR_DRIFT a deck that changed since the search
      if (HARNESS_MODE === 'findreplace') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/find')) {
          const q = new URL(u, location.href).searchParams.get('q') ?? '';
          return json(/quarter/i.test(q) ? { ok: true, count: 2, matches: [
            { id: '1:120', slide: 1, notes: false, before: 'this ', text: 'quarter', after: ' we grew' },
            { id: '2:340', slide: 2, notes: false, before: 'next ', text: 'quarter', after: '' },
          ] } : { ok: true, count: 0, matches: [] });
        }
        if (u.includes('/deck/edit/replace')) {
          const b = JSON.parse(init?.body ?? '{}');
          if (window.FR_DRIFT) return json({ ok: false, error: 'the deck has changed since the search: it now has 3 matches, not 2. Search again.', count: 3 }, 409);
          return json({ ok: true, changed: true, count: b.only ? b.only.length : 2, undo: 1, redo: 0 });
        }
      }
      // Deck settings… (decksettings): the file's settings as the server reads them, a save
      // answered as the file read again; DS_READONLY makes it a deck whose configuration is code
      if (HARNESS_MODE === 'decksettings') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/config')) {
          if (init?.method !== 'POST') {
            return json(window.DS_READONLY
              ? { ok: true, title: 'Talk', values: DS_VALUES, editable: false, why: 'its Decklight.init(…) is code, not plain data, so it is the author’s to edit' }
              : { ok: true, title: 'Talk', values: DS_VALUES, editable: true, why: null });
          }
          return json({ ok: true, changed: true, undo: 1, redo: 0 });
        }
        if (u.includes('/deck/edit/slide')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // the Slide tab's writes: a transition of "slide" is refused, to see a refusal said and put back
      if (HARNESS_MODE === 'slidesettings' || HARNESS_MODE === 'slidemorph') {
        if (u.includes('/deck/edit/slide/attr')) {
          const b = JSON.parse(init?.body ?? '{}');
          if (b.set?.['data-transition'] === 'slide') return json({ ok: false, error: 'refused here' }, 400);
          return json({ ok: true, changed: true, inPlace: b.quiet === true, undo: 1, redo: 0 });
        }
        if (u.includes('/deck/edit/slide/hidden')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      if (HARNESS_MODE === 'inspector' || HARNESS_MODE === 'inspectortabs' || HARNESS_MODE === 'slidesettings' || HARNESS_MODE === 'slidemorph') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/review/comments')) return json({ ok: true, records: [] });
        if (u.includes('/deck/edit/inspect')) {
          const n = Number(new URL(u, location.href).searchParams.get('slide'));
          return json({ ok: true, file: 'engine.html', lines: [20 + n, 21 + n],
            blocks: [{ tag: 'h2', lines: [20 + n, 20 + n] }, { tag: 'svg', lines: [30, 31] }, { tag: 'p', lines: [32, 32] }],
            findings: n === 1 ? [{ level: 'warn', rule: 'asset-missing', message: 'gone.png is not there' }] : [] });
        }
      }
      if (HARNESS_MODE === 'authoring' || HARNESS_MODE === 'bgindex' || HARNESS_MODE === 'emphasis' || HARNESS_MODE === 'pasteclean' || HARNESS_MODE === 'editbar' || HARNESS_MODE === 'palettecategories' || HARNESS_MODE === 'editingtour' || HARNESS_MODE === 'editingtourwelcome') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: '<h1>One</h1>' });
        if (u.includes('/deck/edit/element/remove')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/slide/layout')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
        // Slow on purpose: a real save reads the source, then writes. Undo must
        // queue behind a write still in flight, and these markers say when each
        // one actually landed.
        if (u.includes('/deck/edit/element/content')) {
          await new Promise((ok) => setTimeout(ok, 250));
          CALLS.post.push({ u: 'LANDED element content', body: {} });
          return json({ ok: true, changed: true, undo: 1, redo: 0 });
        }
        if (u.includes('/deck/edit/slide')) {
          const b = JSON.parse(init?.body ?? '{}');
          await new Promise((ok) => setTimeout(ok, 250));
          CALLS.post.push({ u: 'LANDED slide op', body: {} });
          return json({ ok: true, slide: b.op === 'delete' ? b.slide : b.slide + 1, total: 5, undo: 1, redo: 0 });
        }
        // the server says what each undo took back, and where (PRESENTING_EDITING)
        if (u.includes('/deck/edit/undo')) return json({ ok: true, undo: 0, redo: 1, what: 'notes', slide: 2 });
        if (u.includes('/deck/edit/redo')) return json({ ok: true, undo: 1, redo: 0 });
      }
      if (HARNESS_MODE === 'editor') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        // a long element: eighty lines, one of them four hundred characters —
        // the shape whose painted layer fell out of step with the textarea (#529)
        if (u.includes('/deck/edit/element/source')) {
          const lines = [];
          for (let i = 1; i <= 80; i++) lines.push(i === 7 ? `<text x="1" y="1">${'lorem ipsum '.repeat(34)}</text>` : `<rect x="${i}" y="${i}" width="10" height="10"/>`);
          return json({ ok: true, html: `<g>\n${lines.join('\n')}\n</g>` });
        }
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // links while editing (PRESENTING_EDITING): the slide's sources, by index,
      // and every content write kept for the mode to read back exactly
      if (HARNESS_MODE === 'links') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) {
          const i = Number(new URL(u, location.href).searchParams.get('index'));
          return json({ ok: true, html: ['<h2>Links</h2>', '<p class="lk-p">Read the guide today</p>',
            '<ul>\n  <li class="lk-li">See <a href="https://example.org/a">the docs</a> now</li>\n</ul>',
            '<h3 class="lk-h">A heading</h3>'][i] ?? '<p></p>' });
        }
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // ⌘⏎ saves the notes card from anywhere (#646): an edit server whose
      // notes route answers `changed` — false when the box matches the file
      // the card back open after a save's reload (#646): a slow save, so the
      // "saving…" mark can be seen, and the same no-op answer as notessave
      if (HARNESS_MODE === 'notesreopen' || HARNESS_MODE === 'notesreopenstale') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/slide/notes')) {
          const text = JSON.parse(init?.body ?? '{}').text;
          await new Promise((ok) => setTimeout(ok, 300));
          return json({ ok: true, changed: text !== 'Same as the file.', undo: 1, redo: 0 });
        }
      }
      // notes saved IN PLACE: no reload; every page is sent the new notes
      if (HARNESS_MODE === 'notesbuilds') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [{ name: 'claude', label: 'Claude Code' }] });
        if (u.includes('/deck/edit/enhance')) {
          const body = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, of: 1, agent: 'claude', label: 'Claude Code', kind: body.kind, passage: !!body.passage });
        }
      }
      if (HARNESS_MODE === 'notesinplace' || HARNESS_MODE === 'notesauto' || HARNESS_MODE === 'notesbuilds') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/slide/notes')) {
          // slowed when the mode asks, so the "autosaving…" mark can be seen
          if (window.__slowNotes) await new Promise((ok) => setTimeout(ok, window.__slowNotes));
          return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
        }
      }
      // Esc keeps drafts (esckeeps): an agent to ask, an element to edit
      if (HARNESS_MODE === 'esckeeps') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [{ name: 'claude', label: 'Claude Code' }] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: '<h1>One</h1>' });
      }
      // slide ops answered in place (slideinplace): the file's new count, the
      // undo stack's, and a new slide's own markup
      // the deck changed on disk (outsideedit): the server is only the ping; the
      // changes arrive on the stream, pushed by the mode
      if (HARNESS_MODE === 'outsideedit' && u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
      if (HARNESS_MODE === 'slideinplace') {
        window.__total ??= 4;
        window.__undo ??= 0;
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/undo')) { window.__undo = Math.max(0, window.__undo - 1); return json({ ok: true, undo: window.__undo, redo: 1, what: 'slide change', slide: null }); }
        if (u.includes('/deck/edit/slide')) {
          const b = JSON.parse(init?.body ?? '{}');
          window.__total += b.op === 'delete' ? -1 : (b.op === 'new' || b.op === 'duplicate') ? 1 : 0;
          window.__undo += 1;
          const show = { new: b.slide + 1, duplicate: b.slide + 1, delete: Math.min(b.slide, window.__total), up: b.slide - 1, down: b.slide + 1, move: b.to }[b.op];
          return json({ ok: true, slide: show, total: window.__total, inPlace: b.quiet === true, undo: window.__undo, redo: 0,
            ...(b.op === 'new' ? { section: '<section><h2>Fresh</h2><aside class="notes"></aside></section>' } : {}) });
        }
      }
      // moving things within a slide (movemenu, movekeys, movedrag, moveinplace,
      // movereselect): the move answers where the element is now, in place
      // when asked; a list item's typed words are saved first
      if (HARNESS_MODE.startsWith('move')) {
        window.__moves ??= 0;
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: '<ul class="mv-list"><li>one</li><li>two</li><li>three</li></ul>' });
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: ++window.__moves, redo: 0 });
        if (u.includes('/deck/edit/element/move')) {
          const b = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, changed: true, index: b.path ? b.index : b.to, path: b.path ? [...b.path.slice(0, -1), b.to] : null,
            inPlace: b.quiet === true, undo: ++window.__moves, redo: 0 });
        }
        if (u.includes('/deck/edit/element/build')) return json({ ok: true, changed: true, inPlace: JSON.parse(init?.body ?? '{}').quiet === true, undo: ++window.__moves, redo: 0 });
        // a block at depth (moveatdepth): removed and duplicated in place, by its path
        if (u.includes('/deck/edit/element/remove')) {
          const b = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, changed: true, inPlace: b.quiet === true, undo: ++window.__moves, redo: 0 });
        }
        if (u.includes('/deck/edit/element/duplicate')) {
          const b = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, changed: true, index: b.index, path: [...b.path.slice(0, -1), b.path.at(-1) + 1],
            html: '<p class="mv-lp">words</p>', inPlace: b.quiet === true, undo: ++window.__moves, redo: 0 });
        }
      }
      // Add ▾ (addmenu, addslidekinds): the insert route's answer, its markup
      // as tools/starters.mjs writes it, placed where the server places it;
      // the new element's source for the save that follows; and a new slide
      // of a kind, answered in place
      if (HARNESS_MODE === 'addmenu' || HARNESS_MODE === 'addslidekinds' || HARNESS_MODE === 'addpaste') {
        window.__total ??= 4;
        // a video's bytes, saved beside the deck (the asset route answers its path)
        if (u.includes('/deck/edit/asset') && init?.body instanceof Blob) {
          return json({ ok: true, src: `assets/${init.body.name}`, bytes: init.body.size, video: true, committed: false });
        }
        // the recordings beside the deck: none, until the test puts one there
        if (u.includes('/deck/edit/casts')) return json({ ok: true, casts: window.__casts ?? [] });
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: window.__lastInsert ?? '<p>x</p>' });
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: 2, redo: 0 });
        if (u.includes('/deck/edit/element/insert')) {
          const b = JSON.parse(init?.body ?? '{}');
          const COL = '<div>\n  <h3>Column</h3>\n  <ul>\n    <li>New point</li>\n    <li>Another point</li>\n  </ul>\n</div>';
          const MARKUP = {
            bullets: '<ul>\n  <li>New point</li>\n  <li>Another point</li>\n</ul>',
            code: '<pre><code class="language-js">// New code\nconst answer = 42;</code></pre>',
            formula: '<p>$$e^{i\\pi} + 1 = 0$$</p>',
            figure: '<div class="figure">\n  <p data-figure>42%</p>\n  <p>What the number counts</p>\n  <small>One line of context</small>\n</div>',
            conversation: '<div class="conversation" data-build>\n  <p data-role="user">A question the user asks</p>\n  <p data-role="agent" data-kind="tool-call">look_up("the question")</p>\n  <p data-role="tool" data-name="look_up">{ "answer": "what the tool found" }</p>\n  <p data-role="agent">The agent\'s answer</p>\n</div>',
            columns: `${COL}\n${COL}`,
            chart: '<div class="chart" data-chart="bar" data-title="New chart">\n  <script type="application/json">\n  { "labels": ["A", "B", "C"], "series": [ { "name": "Series", "data": [3, 5, 2] } ] }\n  <\/script>\n</div>',
            diagram: '<svg viewBox="0 0 640 200" width="640" data-build="draw" role="img" aria-label="New diagram">\n  <defs><marker id="dl-wire-1" markerWidth="6" markerHeight="4" refX="5" refY="2" orient="auto"><polygon points="0 0, 6 2, 0 4" style="fill: var(--d-stroke)"/></marker></defs>\n  <g><rect x="40" y="56" width="200" height="88" rx="10" style="fill: var(--d-fill-1); stroke: var(--d-stroke)" stroke-width="2"/><text x="140" y="106" text-anchor="middle">Box A</text></g>\n  <line x1="244" y1="100" x2="392" y2="100" stroke-width="2" style="stroke: var(--d-stroke)" marker-end="url(#dl-wire-1)"/>\n  <g><rect x="400" y="56" width="200" height="88" rx="10" style="fill: var(--d-fill-2); stroke: var(--d-stroke)" stroke-width="2"/><text x="500" y="106" text-anchor="middle">Box B</text></g>\n</svg>',
          };
          // words pasted from another app (addpaste): the block the server builds round them
          if (Array.isArray(b.words)) {
            MARKUP.text = `<p>${b.words[0]}</p>`;
            MARKUP.bullets = `<ul>\n${b.words.map((w) => `  <li>${w}</li>`).join('\n')}\n</ul>`;
          }
          // preload none here: the harness has no such file, and a clip loading
          // one would hold Chrome's virtual clock (the server writes metadata)
          if (b.kind === 'video') MARKUP.video = `<video src="${b.with?.src}" controls playsinline preload="none"></video>`;
          // about:blank here: the harness fetches no page (the server writes the address)
          if (b.kind === 'webpage') MARKUP.webpage = `<iframe src="about:blank" title="Web page: ${new URL(b.with?.url).host}" loading="lazy"></iframe>`;
          if (b.kind === 'terminal') MARKUP.terminal = `<div class="terminal" data-cast="${b.with?.cast}" data-mode="step"></div>`;
          if (!MARKUP[b.kind]) return json({ ok: false, error: `no kind "${b.kind}" to add` }, 400);
          const kids = [...document.querySelectorAll('.decklight-stage > section')[b.slide - 1].children];
          let k = kids.length;
          while (k > 0 && kids[k - 1].tagName === 'ASIDE') k--;
          const index = b.index === null ? k : b.index + 1;
          window.__lastInsert = MARKUP[b.kind];
          return json({ ok: true, index, count: b.kind === 'columns' ? 2 : 1, kind: b.kind, html: MARKUP[b.kind],
            ...(b.kind === 'columns' ? { layout: 'split' } : {}), ...(b.kind === 'formula' ? { section: { 'data-math': '' } } : {}),
            inPlace: b.quiet === true, undo: 1, redo: 0 });
        }
        if (u.includes('/deck/edit/slide')) {
          const b = JSON.parse(init?.body ?? '{}');
          window.__total += 1;
          const SECTIONS = {
            columns: '<section data-layout="split">\n  <h2>Slide title</h2>\n  <div><h3>Column</h3><ul><li>New point</li></ul></div>\n  <div><h3>Column</h3><ul><li>New point</li></ul></div>\n  <aside class="notes"></aside>\n</section>',
            blank: '<section>\n  <aside class="notes"></aside>\n</section>',
            'big-number': '<section>\n  <div class="figure">\n    <p data-figure>42%</p>\n    <p>What the number counts</p>\n    <small>One line of context</small>\n  </div>\n  <aside class="notes"></aside>\n</section>',
          };
          window.__lastInsert = '<h2>Slide title</h2>';
          return json({ ok: true, slide: b.slide + 1, total: window.__total, inPlace: b.quiet === true, undo: 1, redo: 0,
            section: SECTIONS[b.kind] ?? '<section><h2>New slide</h2><p>Say something here.</p><aside class="notes"></aside></section>' });
        }
      }
      // Add with a column selected (addcolumn): the server's landing rule as
      // tools/starters.mjs answers it on the fixture's split slides: inside
      // the column, after the block picked in it or at its end; two columns
      // there refused; a bare column wrapped (the page reloads onto it)
      if (HARNESS_MODE === 'addcolumn') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: '<p>New text</p>' });
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: 2, redo: 0 });
        if (u.includes('/deck/edit/element/insert')) {
          const b = JSON.parse(init?.body ?? '{}');
          if (b.kind === 'columns') return json({ ok: false, error: 'two columns do not go inside a column: slide 5 already has its pair, and a third column would drop underneath as a footer. Add a new slide in two columns instead (Slide ▾, New slide)' }, 409);
          const MARKUP = { text: '<p>New text</p>', heading: '<h3>Heading</h3>' };
          if (b.slide === 6) return json({ ok: true, index: b.index, path: [1], wrapped: true, count: 1, kind: b.kind, html: MARKUP[b.kind], inPlace: b.quiet === true, undo: 1, redo: 0 });
          const col = document.querySelectorAll('.decklight-stage > section')[b.slide - 1].children[b.index];
          const at = Array.isArray(b.path) && b.path.length ? b.path[0] + 1 : col.children.length;
          return json({ ok: true, index: b.index, path: [at], count: 1, kind: b.kind, html: MARKUP[b.kind], inPlace: b.quiet === true, undo: 1, redo: 0 });
        }
      }
      // Duplicate and the chords (dupkeys): the copy's markup as the server
      // answers it (a copy of the element, put right after it), in place
      if (HARNESS_MODE === 'dupkeys') {
        window.__dups ??= 0;
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/duplicate')) {
          const b = JSON.parse(init?.body ?? '{}');
          const nested = Array.isArray(b.path) && b.path.length > 0;
          return json({ ok: true, changed: true, index: nested ? b.index : b.index + 1, path: nested ? [...b.path.slice(0, -1), b.path.at(-1) + 1] : [],
            html: '<h1>One</h1>', inPlace: b.quiet === true, undo: ++window.__dups, redo: 0 });
        }
      }
      // a reload while something is typed (heldreload): notes that save in
      // place, and an HTML editor with a source to load
      if (HARNESS_MODE === 'heldreload') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/slide/notes')) return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: '<h1>One</h1>' });
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // an in-place save that fails (savefail): the server is away until the
      // mode says it is back
      if (HARNESS_MODE === 'savefail') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (!window.__serverBack && u.includes('/deck/edit/')) throw new TypeError('Failed to fetch');
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: '<h1>One</h1>' });
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // a save that fails: the drawer must keep what was typed rather than close on it
      if (HARNESS_MODE === 'notesautofail') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/slide/notes')) return json({ ok: false, error: 'disk full' }, 500);
      }
      if (HARNESS_MODE === 'notessave') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/slide/notes')) {
          const text = JSON.parse(init?.body ?? '{}').text;
          return json({ ok: true, changed: text !== 'Same as the file.', undo: 1, redo: 0 });
        }
      }
      if (HARNESS_MODE === 'typingdock') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true,
          agents: [{ name: 'claude', label: 'Claude Code', installed: true }] });
        if (u.includes('/deck/edit/slide/notes')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      if (LK_SRC !== null) {
        // several selected (multiselect): an element's own source, as the file has it
        if (HARNESS_MODE === 'multiselect' && u.includes('/deck/edit/element/source')) {
          const i = Number(new URL(u, location.href).searchParams.get('index'));
          const kid = [...document.querySelectorAll('.decklight-stage > section')[2].children][i];
          return json({ ok: true, html: kid ? kid.outerHTML.replace(/ class="([^"]*)"/, (m, c) => { const k = c.split(' ').filter((x) => x.startsWith('ms-')); return k.length ? ` class="${k.join(' ')}"` : ''; }) : '' });
        }
        if (HARNESS_MODE === 'multiselect' && u.includes('/deck/edit/element/join')) return json({ ok: true, changed: true, index: JSON.parse(init.body).items[0].index, undo: 1, redo: 0 });
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: LK_SRC });
        if (u.includes('/deck/edit/element/content')) { LK_SRC = JSON.parse(init.body).html; return json({ ok: true, changed: true, undo: 1, redo: 0 }); }
        if (u.includes('/deck/edit/element/effect')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/element/build')) return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
        // a token's step taken off the slide by its row's ✕ (buildsettings): the element at its path, removed
        if (HARNESS_MODE === 'buildsettings' && u.includes('/deck/edit/element/remove')) return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
        // several selected (multiselect): each batch answered as the server's batch transforms would
        if (HARNESS_MODE === 'multiselect' && /\/deck\/edit\/element\/(remove|duplicate|move|style)$/.test(u.split('?')[0])) {
          const b = JSON.parse(init.body);
          if (!Array.isArray(b.items)) return json({ ok: true, changed: true, undo: 1, redo: 0 });
          const kids = [...document.querySelectorAll('.decklight-stage > section')[2].children];
          const sorted = [...b.items].sort((x, y) => x.index - y.index);
          if (u.includes('/duplicate')) return json({ ok: true, changed: true, copies: sorted.map((it, k) => ({ index: it.index + k + 1, html: kids[it.index].outerHTML.replace(/ class="([^"]*)"/, (m, c) => ` class="${c.split(' ').filter((x) => x.startsWith('ms-')).join(' ')}"`) })), undo: 1, redo: 0 });
          if (u.includes('/move')) return json({ ok: true, changed: true, indices: sorted.map((it) => it.index + b.dir), undo: 1, redo: 0 });
          return json({ ok: true, changed: true, undo: 1, redo: 0 });
        }
        // the order route, as setSlideBuildOrder answers it: a key a click (a node of n steps taking n), none when it is the file's own order
        if (u.includes('/deck/edit/slide/builds')) {
          const { groups } = JSON.parse(init.body);   // (buildorder)
          const flat = groups.flat();
          const before = (a, b) => a.index !== b.index ? a.index < b.index
            : (() => { const p = a.path ?? [], q = b.path ?? []; for (let i = 0; i < Math.min(p.length, q.length); i++) if (p[i] !== q[i]) return p[i] < q[i]; return p.length < q.length; })();
          const asWritten = groups.every((g) => g.length === 1) && flat.every((n, i) => i === 0 || before(flat[i - 1], n));
          const orders = []; let key = 1;
          for (const g of groups) { for (const n of g) orders.push({ index: n.index, path: n.path ?? [], order: asWritten ? null : String(key) }); key += Math.max(...g.map((n) => n.count ?? 1)); }
          return json({ ok: true, changed: true, orders, inPlace: true, undo: 1, redo: 0 });
        }
      }
      if (HARNESS_MODE === 'mathedit') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: MX_SRC[+new URL(u, location.href).searchParams.get('index')] });
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      if (HARNESS_MODE === 'codeedit') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) {
          return json({ ok: true, html: '<pre data-lines="1|2"><code class="language-js">\nconst a = 1;\nconst b = 2;\n</code></pre>' });
        }
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // A design system's look (SPEC DESIGN_SYSTEMS, #642): an edit server
      // that adds one with its recommended theme and font, and applies its look
      if (HARNESS_MODE === 'dslook') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/design-system/browse')) {
          return json({ ok: true, cacheOnly: true, stale: [], unfetched: [], systems: [
            { name: 'acme', marketplace: 'acme-mkt', qualified: 'acme@acme-mkt', group: 'Acme', version: '1.2.0', description: 'Acme Brand', used: false },
          ] });
        }
        if (u.includes('/deck/edit/design-system/mark')) {
          return json({ ok: true, ref: 'acme@acme-mkt', used: true, changed: true, undo: 1, redo: 0,
            pulled: [{ kind: 'theme', rec: 'paper', ref: 'paper', status: 'add' }, { kind: 'font', rec: 'humanist', status: 'stack' }],
            look: { title: 'Acme', theme: 'paper', font: 'humanist', themeChanges: true, fontChanges: true, differs: true, phrase: 'theme paper, font humanist' } });
        }
        if (u.includes('/deck/edit/design-system/apply')) {
          return json({ ok: true, ref: 'acme@acme-mkt', changed: true, undo: 2, redo: 0,
            look: { title: 'Acme', theme: 'paper', font: 'humanist', themeChanges: true, fontChanges: true, differs: true, phrase: 'theme paper, font humanist' } });
        }
      }
      // Fonts while authoring (SPEC FONTS): an edit server whose marketplaces
      // offer one font package, which Space references from the deck
      if (HARNESS_MODE === 'fontswrite') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/font/browse')) {
          return json({ ok: true, cacheOnly: true, stale: [], unfetched: [], fonts: [
            { name: 'inter', marketplace: 'type-mkt', qualified: 'inter@type-mkt', group: 'Type', title: 'Inter', family: 'Inter',
              fallback: 'system-ui, sans-serif', stack: "'Inter', system-ui, sans-serif", role: 'body', used: false,
              faces: [{ url: 'decklight-font/type-mkt/inter/Inter-400.woff2', weight: 400, style: 'normal', format: 'woff2' }] },
            { name: 'broken', marketplace: 'type-mkt', qualified: 'broken@type-mkt', missing: 'it no longer passes the font check' },
          ] });
        }
        if (u.includes('/deck/edit/font/mark')) return json({ ok: true, ref: 'inter@type-mkt', used: true, changed: true, undo: 1, redo: 0 });
      }
      // Diagram labels typed in place (SVG_DIAGRAMS): the label route answers,
      // and refuses one word so the page is seen to put the label back
      if (HARNESS_MODE === 'labeledit') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/text')) {
          const b = JSON.parse(init?.body ?? '{}');
          if (b.text === 'refused' || b.lines?.[0] === 'refused') return json({ ok: false, error: 'the file\'s label is not the one the page showed — reload and try again' }, 409);
          return json({ ok: true, changed: true, undo: 1, redo: 0 });
        }
      }
      // A diagram's shapes (SVG_DIAGRAMS, shapes.js): the geometry write
      // answers (and refuses once on demand, for the page to put the shape
      // back), and the shape route hands back markup the way the server does
      if (HARNESS_MODE === 'shapedrag' || HARNESS_MODE === 'shapeadd') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/geometry')) {
          if (window.__refuseGeometry) { window.__refuseGeometry = false; return json({ ok: false, error: 'the page found <rect> at 4, the file has <circle> — reload and try again' }, 409); }
          return json({ ok: true, changed: true, undo: 1, redo: 0 });
        }
        if (u.includes('/deck/edit/element/shape')) {
          const b = JSON.parse(init?.body ?? '{}');
          const kids = [...document.querySelector('.sh-svg').children].filter((c) => !c.matches('.draw-head, .draw-mask'));
          if (b.op === 'duplicate') {
            return json({ ok: true, changed: true, defs: null, undo: 1, redo: 0, added: { path: [b.path[0] + 1],
              html: '<g transform="translate(16 16)"><rect x="60" y="110" width="180" height="70" style="fill: var(--d-fill-3)"/><text x="150" y="145" text-anchor="middle" font-size="24">Producer</text></g>' } });
          }
          const { x, y } = b.at ?? { x: 400, y: 150 };
          const html = {
            box: `<g><rect x="${x - 80}" y="${y - 30}" width="160" height="60" style="fill: var(--d-fill-1)"/><text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" font-size="24">Box</text></g>`,
            line: `<line x1="${x - 60}" y1="${y}" x2="${x + 60}" y2="${y}" stroke="#888" stroke-width="2" marker-end="url(#sh-arr)"/>`,
            label: `<text x="${x}" y="${y}" text-anchor="middle" font-size="24">Label</text>`,
            ellipse: `<ellipse cx="${x}" cy="${y}" rx="60" ry="30" style="fill: var(--d-fill-2)"/>`,
            diamond: `<g><polygon style="fill: var(--d-fill-1)" points="${x},${y - 30} ${x + 80},${y} ${x},${y + 30} ${x - 80},${y}" data-shape="diamond"/><text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central" font-size="24">Decision</text></g>`,
          }[b.kind];
          return json({ ok: true, changed: true, defs: null, undo: 1, redo: 0, added: { path: [kids.length], html } });
        }
        if (u.includes('/deck/edit/element/text')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // Connectors (SVG_DIAGRAMS, shapes.js / connectors.js): the geometry
      // and remove writes answer, and the connector route answers the way the
      // server does, the markup it would write handed back (window.__fakeConnector)
      if (['connectors', 'connectmenu', 'wirelabel', 'guides', 'connectdraw'].includes(HARNESS_MODE)) {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/text')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/element/geometry') || u.includes('/deck/edit/element/remove')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/element/connector')) return json({ ok: true, changed: true, undo: 1, redo: 0, ...window.__fakeConnector(JSON.parse(init?.body ?? '{}')) });
      }
      // front and back (SVG_DIAGRAMS): the order route answers where the server would put the node, and each step's key
      if (HARNESS_MODE === 'shapeorder') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/order')) {
          const b = JSON.parse(init?.body ?? '{}');
          const svg = document.querySelectorAll('.so-svg, .so-plain')[b.index - 1];
          const kids = [...svg.children].filter((c) => !c.matches('.draw-head, .draw-mask'));
          const drawn = kids.map((k, i) => ({ k, i })).filter(({ k }) => !/^(defs|title|desc)$/.test(k.tagName.toLowerCase()));
          const here = drawn.findIndex(({ i }) => i === b.path[0]);
          const want = b.to === 'front' ? drawn.length - 1 : b.to === 'back' ? 0 : here + (b.to === 'forward' ? 1 : -1);
          let key = 0;
          const orders = (b.groups ?? []).flatMap((g) => { key += 1; return g.map((n) => ({ index: n.index, path: n.path ?? [], order: String(key) })); });
          return json({ ok: true, changed: true, undo: 1, redo: 0, path: [drawn[want].i], orders });
        }
        if (u.includes('/deck/edit/element/')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // several shapes (SVG_DIAGRAMS): the writes answer, a duplicate of several with each copy where the server puts it
      if (HARNESS_MODE === 'severalshapes') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/shape')) {
          const b = JSON.parse(init?.body ?? '{}');
          const svg = document.querySelector('.ss-svg');
          const kids = [...svg.children].filter((c) => !c.matches('.draw-head, .draw-mask'));
          const sorted = [...b.paths].sort((x, y) => x.path[0] - y.path[0]);
          const added = b.paths.map((p) => {
            const k = sorted.findIndex((q) => q.path[0] === p.path[0]);
            const el = kids[p.path[0]].cloneNode(true);
            el.classList.add('ss-copy');
            el.setAttribute('transform', 'translate(16 16)');
            return { path: [p.path[0] + 1 + k], html: el.outerHTML };
          });
          return json({ ok: true, changed: true, undo: 1, redo: 0, added });
        }
        // a shape's source as the file has it: the live node, without the engine's marks
        if (u.includes('/deck/edit/element/source')) {
          const path = (new URL(u, location.href).searchParams.get('path') ?? '').split('.').filter(Boolean).map(Number);
          const svg = document.querySelector('.ss-svg');
          const node = path.reduce((el, i) => [...el.children].filter((c) => !c.matches('.draw-head, .draw-mask'))[i], svg);
          const c = node.cloneNode(true);
          c.classList?.remove('dl-shape-also');
          return json({ ok: true, html: c.outerHTML });
        }
        if (u.includes('/deck/edit/element/')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // groups (SVG_DIAGRAMS): the group route answers as the server would, an
      // ungroup with the members as the file would have them (the group's move
      // given to each); a duplicate puts the copy after the original
      if (HARNESS_MODE === 'shapegroup') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        const svg = document.querySelector('.sg-svg');
        const kidsOf = (el) => [...el.children].filter((c) => !c.matches('.draw-head, .draw-mask'));
        const at = (p) => p.reduce((el, i) => kidsOf(el)[i], svg);
        // a live node as the file has it: the engine's paint and the page's marks off
        const asFile = (n) => {
          const c = n.cloneNode(true);
          for (const el of [c, ...c.querySelectorAll('*')]) {
            el.classList?.remove('dl-glow', 'dl-shape-also', 'dl-wire-lit', 'dl-wire-selected');
            if (el.dataset?.nestFill !== undefined) { el.style.fill = el.dataset.nestFill; delete el.dataset.nestFill; }
          }
          return c;
        };
        if (u.includes('/deck/edit/element/group')) {
          const b = JSON.parse(init?.body ?? '{}');
          if (b.op === 'group') {
            const idx = b.paths.map((p) => p.path.at(-1)).sort((x, y) => x - y);
            return json({ ok: true, changed: true, undo: 1, redo: 0, path: [...b.paths[0].path.slice(0, -1), idx.at(-1) - (idx.length - 1)], markup: '<g data-group></g>' });
          }
          if (b.op === 'mark') return json({ ok: true, changed: true, undo: 1, redo: 0, path: b.path, markup: '<g data-group></g>' });
          const g = at(b.path);
          const m = /translate\(\s*(-?[\d.]+)[\s,]+(-?[\d.]+)/.exec(g.getAttribute('transform') ?? '');
          const dx = m ? Number(m[1]) : 0; const dy = m ? Number(m[2]) : 0;
          const members = kidsOf(g).map((k, i) => {
            const c = asFile(k);
            if (c.tagName.toLowerCase() === 'rect') { c.setAttribute('x', Number(c.getAttribute('x')) + dx); c.setAttribute('y', Number(c.getAttribute('y')) + dy); }
            else if (dx || dy) c.setAttribute('transform', `translate(${dx} ${dy})`);
            return { path: [...b.path.slice(0, -1), b.path.at(-1) + i], html: c.outerHTML, tag: c.tagName.toLowerCase() };
          });
          return json({ ok: true, changed: true, undo: 1, redo: 0, members, wires: [] });
        }
        if (u.includes('/deck/edit/element/shape')) {
          const b = JSON.parse(init?.body ?? '{}');
          const c = asFile(at(b.path));
          c.classList.add('sg-copy');
          c.setAttribute('transform', 'translate(16 16)');
          return json({ ok: true, changed: true, undo: 1, redo: 0, added: { path: [...b.path.slice(0, -1), b.path.at(-1) + 1], html: c.outerHTML } });
        }
        if (u.includes('/deck/edit/element/source')) {
          const path = (new URL(u, location.href).searchParams.get('path') ?? '').split('.').filter(Boolean).map(Number);
          return json({ ok: true, html: asFile(at(path)).outerHTML });
        }
        if (u.includes('/deck/edit/element/')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // groups in a diagram that builds: the group route freezes the clicks it
      // is sent (a key a click) and answers each step's key, as the server does
      if (HARNESS_MODE === 'groupbuild') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/group')) {
          const b = JSON.parse(init?.body ?? '{}');
          const svg = document.querySelector('.gb-svg');
          const kidsOf = (el) => [...el.children].filter((c) => !c.matches('.draw-head, .draw-mask'));
          const keys = new Map();
          const orders = (b.groups ?? []).flatMap((g, k) => g.map((n) => { keys.set((n.path ?? []).join('.'), String(k + 1)); return { index: n.index, path: n.path ?? [], order: String(k + 1) }; }));
          if (b.op === 'group') {
            const idx = b.paths.map((p) => p.path.at(-1)).sort((x, y) => x - y);
            return json({ ok: true, changed: true, undo: 1, redo: 0, orders, path: [idx.at(-1) - (idx.length - 1)], markup: '<g data-group data-build="fade">' });
          }
          const g = kidsOf(svg)[b.path[0]];
          const members = kidsOf(g).map((k, i) => {
            const c = k.cloneNode(true);
            c.classList.remove('build-step', 'dl-glow', 'dl-shape-also');
            for (const a of ['data-build-state', 'data-build-style']) c.removeAttribute(a);
            const key = keys.get(`${b.path[0]}.${i}`) ?? keys.get(String(b.path[0]));
            if (key) c.setAttribute('data-build-order', key);
            return { path: [b.path[0] + i], html: c.outerHTML, tag: c.tagName.toLowerCase() };
          });
          return json({ ok: true, changed: true, undo: 1, redo: 0, orders, members, wires: [] });
        }
        if (u.includes('/deck/edit/element/')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // a diagram's canvas (SVG_DIAGRAMS): its write answers
      if (HARNESS_MODE === 'canvas') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // more shapes (SVG_DIAGRAMS): a marked shape's resize is a geometry write
      if (HARNESS_MODE === 'shaperesize') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // Line ▸ and Corners ▸ (SVG_DIAGRAMS): the style route, asked to echo,
      // answers with the node as the file would have it (window.__lsFile)
      if (HARNESS_MODE === 'linestyle') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/style')) {
          const b = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, changed: true, undo: 1, redo: 0, ...(b.echo ? { nodes: window.__lsFile(b) } : {}) });
        }
        if (u.includes('/deck/edit/element/')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      if (HARNESS_MODE === 'inspectpick') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      if (HARNESS_MODE === 'brandthemes' || HARNESS_MODE === 'designroles' || HARNESS_MODE === 'brandoffconfig' || HARNESS_MODE === 'brandunlocked') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/theme/browse')) return json({ ok: true, themes: [] });
        if (u.includes('/deck/edit/')) return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
      }
      // pictures after the drop (PRESENTING_EDITING): the picture and
      // background routes answer as the server does, quiet and in place
      if (HARNESS_MODE.startsWith('picture')) {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/picture')) {
          const b = JSON.parse(init?.body ?? '{}');
          const p = b.path ?? [];
          return json({ ok: true, changed: true, inPlace: b.quiet === true, undo: 1, redo: 0,
            ...(b.caption !== undefined ? { caption: { figure: p, img: [...p, 0], figcaption: [...p, 1] } } : {}) });
        }
        if (u.includes('/deck/edit/slide/background')) {
          const b = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, changed: true, inPlace: b.quiet === true, undo: 1, redo: 0,
            src: b.take ? 'assets/taken.svg' : b.src, ...(b.take ? { removed: b.take.path } : {}) });
        }
        if (u.includes('/deck/edit/slide/attr')) return json({ ok: true, changed: true, inPlace: JSON.parse(init?.body ?? '{}').quiet === true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/element/style')) {
          const b = JSON.parse(init?.body ?? '{}');
          if (b.edits?.some((e) => e.value === '50%') && window.PF_REFUSE) return json({ ok: false, error: 'refused here' }, 400);
          return json({ ok: true, changed: true, inPlace: b.quiet === true, undo: 1, redo: 0 });
        }
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: '<figure>\n<img src="x.svg" alt="">\n<figcaption>Caption</figcaption>\n</figure>' });
        // a picture placed (picturepaste): where the server puts it, after the element asked for
        if (u.includes('/deck/edit/element/image')) {
          const b = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, index: b.index === null ? 3 : b.index + 1, path: [], undo: 1, redo: 0 });
        }
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: 2, redo: 0 });
      }
      // the Options tab for a terminal (terminaloptions): the file's terminal,
      // the recordings beside the deck, and the settings route
      if (HARNESS_MODE === 'terminaloptions') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: TO_FILE });
        if (u.includes('/deck/edit/casts')) return json({ ok: true, casts: [{ path: 'casts/demo.cast.json', bytes: 10 }, { path: 'casts/other.cast.json', bytes: 12 }] });
        if (u.includes('/deck/edit/element/options') && init?.method === 'POST') return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // the Options tab for a figure (figureoptions): the settings route,
      // refusing a start that is no number, as the server would
      if (HARNESS_MODE === 'figureoptions') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: FO_FILE });
        if (u.includes('/deck/edit/element/options') && init?.method === 'POST') return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      // the Options tab for a video (videooptions): the file's video, its
      // settings route, and a poster's upload
      if (HARNESS_MODE === 'videooptions') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: VO_FILE });
        if (u.includes('/deck/edit/asset') && init?.body instanceof Blob) return json({ ok: true, src: `assets/${init.body.name}`, bytes: init.body.size });
        if (u.includes('/deck/edit/element/options') && init?.method === 'POST') return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
      }
      // the Options tab (codeoptions): the file's code block, and a settings
      // route that refuses a line past the end, as the server would
      if (HARNESS_MODE === 'codeoptions') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: CO_FILE });
        if (u.includes('/deck/edit/element/options') && init?.method === 'POST') {
          const b = JSON.parse(init.body);
          if (/9/.test(b.set?.['data-lines'] ?? '')) return json({ ok: false, error: 'the block has 3 lines: 9 is past its end' }, 400);
          return json({ ok: true, changed: true, inPlace: b.quiet === true, undo: 1, redo: 0 });
        }
      }
      // the Data tab (chartdata): the file's two charts, as the server would
      // read them, and a content write that the next read sees
      if (HARNESS_MODE === 'chartdata') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: CD_FILE[Number(new URL(u, location.href).searchParams.get('index'))] });
        if (u.includes('/deck/edit/element/content') && init?.method === 'POST') {
          const b = JSON.parse(init.body);
          CD_FILE[b.index] = b.html;
          return json({ ok: true, changed: true, undo: 1, redo: 0 });
        }
      }
      if (HARNESS_MODE === 'colors' || HARNESS_MODE === 'dscolors' || HARNESS_MODE === 'copystyle') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/style')) {
          if (FAIL_NEXT_STYLE) { FAIL_NEXT_STYLE = false; return json({ ok: false, error: 'the page found <rect> at 1.0, the file has <circle> — reload and try again' }, 409); }
          return json({ ok: true, changed: true, undo: 1, redo: 0 });
        }
      }
      // Concept colours (SVG_DIAGRAMS, #718): the two writes answer, and
      // one of them fails on demand so the page's repaint is seen to go back
      if (HARNESS_MODE === 'concepts' || HARNESS_MODE === 'conceptsfind') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/concept')) return json({ ok: true, changed: true, count: JSON.parse(init?.body ?? '{}').items?.length ?? 1, inPlace: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/concepts')) {
          const b = JSON.parse(init?.body ?? '{}');
          if (b.concepts?.agent === 6) return json({ ok: false, error: 'the deck carries its configuration in a way this server cannot write' }, 409);
          return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
        }
      }
      // Editing a design-system slide (SPEC DESIGN_SYSTEMS): an edit server
      // that answers the element routes and the layout picker's write
      if (HARNESS_MODE === 'dsedit') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/remove')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/slide/template')) {
          const body = JSON.parse(init?.body ?? '{}');
          return json({ ok: true, changed: true, mode: 'switch', said: `now ${body.template} — content stays by slot name`, undo: 1, redo: 0 });
        }
      }
      // copy and paste a slide (slidepaste): a slide's source as the file has it, a paste answered in place
      if (HARNESS_MODE === 'slidepaste') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/slide') && init?.method === 'POST') {
          const b = JSON.parse(init?.body ?? '{}');
          const total = document.querySelectorAll('.decklight-stage > section').length;
          if (b.op === 'paste') return json({ ok: true, slide: b.slide + 1, total: total + 1, inPlace: b.quiet === true, section: b.section, dropped: [], missing: [], undo: 1, redo: 0 });
          return json({ ok: true, undo: 1, redo: 0 });
        }
      }
      // copy, cut and paste an element (elementpaste): each block's source as the file has it,
      // a paste answered with what the server cleaned (EP_SAYS: what it left out and missed)
      if (HARNESS_MODE === 'elementpaste') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) {
          const q = new URL(u, location.href).searchParams;
          const i = Number(q.get('index'));
          const live = document.querySelectorAll('.decklight-stage > section')[Number(q.get('slide')) - 1]?.children[i];
          return json({ ok: true, html: q.get('path') ? (EP_NODE[q.get('path')] ?? '') : (EP_SOURCE.find((x) => live && x.startsWith(`<${live.tagName.toLowerCase()} class="${live.classList[0]}"`)) ?? EP_SOURCE[i] ?? '') });
        }
        if (u.includes('/deck/edit/element/paste')) {
          const b = JSON.parse(init?.body ?? '{}');
          const index = b.index === null ? EP_SOURCE.length : b.index + 1;
          return json({ ok: true, index, path: [], wrapped: false, html: b.html.replace(/<script[\s\S]*?<\/script>/g, ''),
            dropped: window.EP_SAYS?.dropped ?? [], missing: window.EP_SAYS?.missing ?? [], undo: 1, redo: 0 });
        }
        if (u.includes('/deck/edit/element/')) return json({ ok: true, changed: true, undo: 1, redo: 0, index: 4, path: [0, 1], markup: '<g data-node="a-2"><rect x="30" y="30" width="40" height="20"/></g>', html: '' });
      }
      // a block resized (blockresize): its width and a diagram's answered as the server does
      if (HARNESS_MODE === 'blockresize') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/')) return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
      }
      // Turn into ▸ (turninto): each block's source as the file has it, a content write answered
      if (HARNESS_MODE === 'turninto') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) {
          const i = Number(new URL(u, location.href).searchParams.get('index'));
          return json({ ok: true, html: TI_SOURCE[i] ?? '' });
        }
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      if (HARNESS_MODE === 'contextmenu') {
        if (u.includes('/deck/ping')) return json({ ok: true, undo: 0, redo: 0, git: true, agents: [] });
        if (u.includes('/deck/edit/element/source')) return json({ ok: true, html: '<h1>One</h1>' });
        if (u.includes('/deck/edit/element/remove')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/element/content')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/element/effect')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/element/build')) return json({ ok: true, changed: true, inPlace: true, undo: 1, redo: 0 });
        if (u.includes('/deck/edit/slide/hidden')) return json({ ok: true, changed: true, undo: 1, redo: 0 });
      }
      if (HARNESS_MODE === 'wizard') {
        if (u.includes('/deck/ping')) {
          return json({ ok: true, undo: 0, redo: 0, git: true, agents: [],
            wizards: [{ name: 'elevenlabs', qualified: 'elevenlabs@voices', title: 'ElevenLabs' }] });
        }
        if (u.includes('/deck/edit/wizard')) {
          if (init?.method !== 'POST') {
            // an old or hostile server that hands over a schema with no
            // provenance — the player must refuse to prompt with it (#232)
            if (u.includes('bare')) return json({ ok: true, schema: FAKE_WIZARD_SCHEMA });
            return json({ ok: true, schema: FAKE_WIZARD_SCHEMA,
              from: 'elevenlabs@voices', provenance: FAKE_WIZARD_PROVENANCE });
          }
          // first answers rejected (the wrong-key path), second accepted
          return CALLS.post.filter((c) => c.u.includes('/deck/edit/wizard')).length <= 1
            ? json({ ok: false, state: 'rejected', error: 'that key did not authenticate' }, 400)
            : json({ ok: true, state: 'configured', stored: { apiKey: 'set (13 chars)', voice: 'Rachel', cache: true } });
        }
      }
      return new Response('', { status: 404 });
    };
    // what the server's connector route writes (cli/edit.mjs editConnector),
    // as far as these harnesses ask it: the markup read off the live wire
    // (the engine's attributes left out, the ids the file's), the op applied
    window.__fakeConnector = (b) => {
      const svg = document.querySelector('.cn-svg');
      const kids = (el) => [...el.children].filter((c) => !c.matches('.draw-head, .draw-mask, .travel-token'));
      const at = (p) => p.reduce((el, i) => kids(el)[i], svg);
      const nameOf = (n) => n.getAttribute('data-node') ?? (n.textContent.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') || n.tagName.toLowerCase());
      const write = (tag, attrs) => `<${tag}${[...attrs].map(([k, v]) => ` ${k}="${v}"`).join('')}/>`;
      if (b.op === 'add') {
        const from = nameOf(at(b.nodes.from.path)); const to = nameOf(at(b.nodes.to.path));
        const tag = b.route === 'elbow' ? 'polyline' : b.route === 'curve' ? 'path' : 'line';
        const attrs = new Map(Object.entries({
          class: 'cn-new', 'data-from': from, 'data-to': to, ...b.geometry,
          stroke: '#888', 'stroke-width': '6', 'marker-end': 'url(#cn-arr)',
          ...(tag === 'line' ? {} : { fill: 'none', 'data-route': b.route }),
        }));
        const html = write(tag, attrs);
        return { added: { path: [kids(svg).length], html }, wire: { path: [kids(svg).length], html }, defs: [], named: { from, to } };
      }
      const w = at(b.wire.path);
      let tag = w.tagName.toLowerCase();
      // a label on the wire (SVG_DIAGRAMS): the wire named, the label written last in the svg at the middle the page sent
      if (b.op === 'label') {
        const name = `${w.getAttribute('data-from')}-${w.getAttribute('data-to')}`;
        const html = `<text class="cn-label" data-on-wire="${name}" x="${b.at.x}" y="${b.at.y}" text-anchor="middle" dominant-baseline="central" font-size="22">${b.text}</text>`;
        return { wire: { path: b.wire.path, html: w.outerHTML }, added: { path: [kids(svg).length], html }, defs: [], named: { wire: name } };
      }
      // a token along the wire (BUILD_ENTRANCES, travel): the wire named, its step written last in the svg
      if (b.op === 'token') {
        const name = w.getAttribute('data-wire') ?? `${w.getAttribute('data-from')}-${w.getAttribute('data-to')}`;
        const html = `<g class="cn-token" data-build="travel" data-along-wire="${name}"></g>`;
        return { wire: { path: b.wire.path, html: w.outerHTML }, added: { path: [kids(svg).length], html }, defs: [], named: { wire: name } };
      }
      const a = new Map([...w.attributes].filter((x) => !/^(style|mask|data-build-|data-draw-)/.test(x.name))
        .map((x) => [x.name, x.name === 'class' ? x.value.split(/\s+/).filter((c) => /^c[nd]-/.test(c)).join(' ') : x.value.replace(/#svg\d+-/g, '#')]));
      let named = null; let defs = [];
      if (b.op === 'reconnect') { const n = nameOf(at(b.node.path)); a.set(`data-${b.end}`, n); named = { [b.end]: n }; }
      if (b.op === 'detach') a.delete(`data-${b.end}`);
      if (b.op === 'reverse') {
        const f = a.get('data-from'); const t = a.get('data-to');
        a.delete('data-from'); a.delete('data-to');
        if (t) a.set('data-from', t);
        if (f) a.set('data-to', f);
      }
      if (b.op === 'route') {
        if (b.geometry.d && tag !== 'path') { tag = 'path'; for (const k of ['x1', 'y1', 'x2', 'y2']) a.delete(k); a.set('fill', 'none'); }
        if (b.route === 'straight') a.delete('data-route'); else a.set('data-route', b.route);
      }
      if (b.op === 'arrows') {
        a.delete('marker-start');
        if (b.arrows === 'none') a.delete('marker-end'); else a.set('marker-end', 'url(#cn-arr)');
        if (b.arrows === 'both') {
          a.set('marker-start', 'url(#cn-arr-start)');
          defs = [{ path: [0, kids(kids(svg)[0]).length], created: false, html: '<marker id="cn-arr-start" markerWidth="6" markerHeight="4" refX="5" refY="2" orient="auto-start-reverse"><polygon points="0 0, 6 2, 0 4"/></marker>' }];
        }
      }
      for (const [k, v] of Object.entries(b.geometry ?? {})) a.set(k, String(v));
      return { wire: { path: b.wire.path, html: write(tag, a) }, defs, named };
    };
