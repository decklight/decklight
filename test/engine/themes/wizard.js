// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// engine-render · themes · wizard
// test/engine.html loads this file for this mode only (the index beside it, modes.js);
// the hooks are described at the top of that page.

// The wizard (MARKETPLACE.md ENGINES#WIZARD) also needs an edit server to
// exist, so `wizard` stands one up in miniature: a ping that advertises one
// configurable engine, a GET that hands over a vetted schema covering every
// renderable field type, and a POST that rejects the first answers so the
// failure surface is exercised before the success one.
const FAKE_WIZARD_SCHEMA = {
  engine: 'elevenlabs', title: 'ElevenLabs',
  fields: [
    { name: 'apiKey', label: 'API key', type: 'secret', required: true },
    { name: 'voice', label: 'Voice', type: 'choice', options: ['Rachel', 'Adam'], required: false },
    { name: 'cache', label: 'Cache audio', type: 'boolean', default: true, required: false },
    { name: 'note', label: 'Note', type: 'text', required: false },
  ],
  validate: '/validate',
};
// What cli/wizard.mjs's provenance() derives for that schema (#232) — the
// asker in the registry's words and where the answers go. `bare@voices`
// below deliberately arrives WITHOUT this pair, to prove the refusal.
const FAKE_WIZARD_PROVENANCE = {
  askedBy: 'asked by elevenlabs@voices',
  sentTo: 'answers go to its own bridge on this machine (127.0.0.1:8787/validate), then ~/.decklight/credentials.json (0600)',
};
engineMode({
  // the checks, after init; `return` early only once the sink is written
  async run() {
    if (mode === 'wizard') {
      // The engine wizard (MARKETPLACE.md ENGINES#WIZARD) reached the way a
      // presenter reaches it: the palette's contextual Configure row. The
      // form is the REAL renderer mounting a server-vetted schema — the
      // regex tests in test/wizard.test.mjs prove the gate order in source;
      // this proves the thing actually comes up and round-trips answers.
      const W = '.decklight-editor';
      const statusLine = () => [...document.querySelectorAll(`${W} .narr-head`)].pop()?.textContent ?? '';
      await settle();                       // let /deck/ping resolve

      press('/');
      const row = [...document.querySelectorAll('.decklight-palette .pal-row')]
        .find((x) => /Configure ElevenLabs/.test(x.textContent));
      r.paletteRow = !!row;
      row?.click();
      await settle();                       // let the schema fetch resolve
      r.mounts = !!document.querySelector(W);
      r.paletteGone = !document.querySelector('.decklight-palette');
      // asked by QUALIFIED name, so two marketplaces sharing a bare name
      // cannot silently resolve to whichever answered first
      r.asksByQualifiedName = CALLS.get.some((u) => u.includes('/deck/edit/wizard?engine=elevenlabs%40voices'));

      // the provenance line (#232): who is asking (the registry's qualified
      // name, not the schema's own title) and where the answers go, standing
      // ABOVE the first input so it is read before anything can be typed
      const src = document.querySelector(`${W} .wiz-src`);
      r.provenanceShown = !!src && src.textContent.includes(FAKE_WIZARD_PROVENANCE.askedBy)
        && src.textContent.includes(FAKE_WIZARD_PROVENANCE.sentTo);
      r.provenanceAboveInputs = !!src && !!(src.compareDocumentPosition(
        document.querySelector(`${W} input, ${W} select`)) & Node.DOCUMENT_POSITION_FOLLOWING);

      // core rendered the schema: one typed control per field
      r.titleShown = /ElevenLabs/.test(document.querySelector(`${W} .narr-head`)?.textContent ?? '');
      const secret = document.querySelector(`${W} input[type="password"]`);
      r.secretIsPassword = !!secret;
      const sel = document.querySelector(`${W} select`);
      r.choiceIsSelect = !!sel && [...sel.options].map((o) => o.value).join(',') === 'Rachel,Adam';
      const box = document.querySelector(`${W} input[type="checkbox"]`);
      r.booleanIsCheckboxWithDefault = !!box && box.checked === true;
      r.requiredIsMarked = [...document.querySelectorAll(`${W} label span`)]
        .some((s) => s.textContent === 'API key *');

      // a rejection is SAID, distinctly from unreachable, and the form stays
      // up for a second try instead of eating the answers
      secret.value = 'sk-live-wrong';
      [...document.querySelectorAll(`${W} button`)].find((b) => b.textContent === 'save')?.click();
      await settle();
      r.rejectionSaid = /not accepted — that key did not authenticate/.test(statusLine());
      r.staysUpOnRejection = !!document.querySelector(W);

      // fix the key, submit by the advertised chord this time
      secret.value = 'sk-live-right';
      secret.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }));
      await settle();
      const posts = CALLS.post.filter((c) => c.u.includes('/deck/edit/wizard'));
      r.postsTypedAnswers = posts.length === 2 && posts[1].body.engine === 'elevenlabs'
        && posts[1].body.answers.apiKey === 'sk-live-right'
        && posts[1].body.answers.voice === 'Rachel'
        && posts[1].body.answers.cache === true;
      r.closesOnSuccess = !document.querySelector(W);

      // and the programmatic door, for drivers that cannot click a palette
      r.hasApi = typeof deck.wizard === 'function';
      await deck.wizard('elevenlabs@voices');
      await settle();
      r.apiMounts = !!document.querySelector(W);
      r.escapeCloses = escapeUntilClosed(W);

      // a schema that arrives WITHOUT provenance is refused, not rendered
      // bare (#232) — the stub answers `bare@voices` with the schema alone
      await deck.wizard('bare@voices');
      await settle();
      r.refusesWithoutProvenance = !document.querySelector(W);

      r.PASS = r.paletteRow && r.mounts && r.paletteGone && r.asksByQualifiedName
        && r.provenanceShown && r.provenanceAboveInputs
        && r.titleShown && r.secretIsPassword && r.choiceIsSelect
        && r.booleanIsCheckboxWithDefault && r.requiredIsMarked
        && r.rejectionSaid && r.staysUpOnRejection
        && r.postsTypedAnswers && r.closesOnSuccess
        && r.hasApi && r.apiMounts && r.escapeCloses
        && r.refusesWithoutProvenance;
    }
    return true;
  },
});
