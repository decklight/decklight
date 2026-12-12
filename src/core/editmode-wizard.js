// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

// The engine wizard (MARKETPLACE.md ENGINES#WIZARD): the form a marketplace
// declares for configuring one of its engines.
//
// A section of editmode.js until it was cut along its banners.

import { deckFetch } from './session.js';
import { EDIT_ROUTES } from '../../shared/edit-routes.mjs';
import { isImeKey } from './overlay.js';
import { TOAST } from './durations.js';

/**
 * The wizard overlay for one engine.
 * @param {import('./editmode-context.js').EditContext} ctx
 */
export function createWizard(ctx) {
  const { cannot, debugLog, overlays, root, toast } = ctx;
  // ── the engine wizard (MARKETPLACE.md ENGINES#WIZARD) ────────────────────
  //
  // Core renders; the plugin only declared. Everything below builds inputs from
  // a vetted schema with createElement and textContent — never innerHTML from
  // anything a catalog supplied — which is what makes "the wizard is write-mode
  // only" a rule core enforces rather than one a plugin's own markup would have
  // had to honour.
  let wizEl = null;
  function closeWizard() { wizEl?.remove(); wizEl = null; }

  async function openWizard(engine) {
    if (wizEl) { closeWizard(); return; }
    // The gate. In `--no-trust`, in a bundled deck, or on file:// with no author
    // server, there is nothing to post a credential TO — and a prompt that
    // collected one anyway would be a phishing form with a deck around it.
    if (!ctx.editAvailable) {
      toast(cannot('configuring an engine'), TOAST.normal);
      return;
    }
    let schema, prov;
    try {
      const r = await deckFetch(`${ctx.editBase}${EDIT_ROUTES.getWizard.path}?engine=${encodeURIComponent(engine)}`);
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j?.schema) { toast(j.error || `no wizard for ${engine}`, TOAST.normal); return; }
      // No provenance, no form (#232). Every string the schema itself puts on
      // screen — title, labels — was written by the plugin, so a card that
      // cannot say who is asking and where the answer goes in someone else's
      // words must not collect an answer at all.
      if (typeof j.from !== 'string' || !j.from
          || typeof j.provenance?.askedBy !== 'string' || typeof j.provenance?.sentTo !== 'string') {
        toast(`the server did not say who is asking for these answers — not prompting`, TOAST.normal);
        return;
      }
      schema = j.schema;
      prov = j.provenance;
    } catch { toast('the edit server did not answer', TOAST.short); return; }

    overlays.opening();
    wizEl = document.createElement('div');
    wizEl.className = 'decklight-narr decklight-editor';
    const card = document.createElement('div');
    card.className = 'narr-card';
    const head = document.createElement('div');
    head.className = 'narr-head';
    head.textContent = `${schema.title} — ⌘⏎ saves · Esc closes`;
    // The provenance line (#232), above the first input: the title above and
    // every label below are the plugin's own words, so core states who is
    // asking (the registry's qualified name) and where the answer goes before
    // anything can be typed. textContent like everything else here — this line
    // in particular must never render markup a catalog supplied.
    const src = document.createElement('div');
    src.className = 'wiz-src';
    const who = document.createElement('div');
    who.textContent = prov.askedBy;
    const dest = document.createElement('div');
    dest.textContent = prov.sentTo;
    src.append(who, dest);
    card.append(head, src);

    const inputs = new Map();
    for (const f of schema.fields) {
      const row = document.createElement('label');
      row.className = 'tr-actions';
      const name = document.createElement('span');
      name.textContent = f.required ? `${f.label} *` : f.label;
      let input;
      if (f.type === 'choice') {
        input = document.createElement('select');
        for (const o of f.options) {
          const opt = document.createElement('option');
          opt.value = o; opt.textContent = o;
          input.append(opt);
        }
        if (f.default) input.value = f.default;
      } else if (f.type === 'boolean') {
        input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = f.default === true;
      } else {
        input = document.createElement('input');
        // A secret is a password field so it is not read over a shoulder, not
        // captured by a screen recorder, and not autofilled from elsewhere.
        input.type = f.type === 'secret' ? 'password' : 'text';
        input.autocomplete = f.type === 'secret' ? 'off' : 'on';
        input.spellcheck = false;
        if (f.default !== undefined) input.value = String(f.default);
      }
      input.className = 'narr-input';
      inputs.set(f.name, { field: f, input });
      row.append(name, input);
      card.append(row);
    }

    const status = document.createElement('div');
    status.className = 'narr-head';
    const save = document.createElement('button');
    save.className = 'narr-prev-btn';
    save.textContent = 'save';
    const actions = document.createElement('div');
    actions.className = 'tr-actions';
    actions.append(save);
    card.append(actions, status);
    wizEl.append(card);
    root.append(wizEl);
    inputs.values().next().value?.input.focus();

    async function submit() {
      const answers = {};
      for (const [k, { field, input }] of inputs) {
        const v = field.type === 'boolean' ? input.checked : input.value;
        if (v !== '' && v !== undefined) answers[k] = v;
      }
      save.disabled = true;
      status.textContent = 'checking…';
      try {
        const r = await deckFetch(`${ctx.editBase}${EDIT_ROUTES.postWizard.path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ engine: schema.engine, answers }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
          // The two failures stay two on screen as well as on the wire: one
          // says try again later, the other says fix what you typed.
          // Three states on screen as well as on the wire (ENGINES#LIPSYNC):
          // one says wait, one says fix what you typed, and one says this
          // machine is missing something no answer here can supply.
          status.textContent = j.state === 'unreachable'
            ? `could not reach it — ${j.error ?? 'try again'}`
            : j.state === 'prerequisite'
              ? `not ready on this machine — ${j.error ?? 'something it needs is missing'}`
              : `not accepted — ${j.error ?? 'check the answers'}`;
          save.disabled = false;
          return;
        }
        // j.stored is redacted by the server; nothing here ever holds the value
        // again once it has been posted.
        debugLog('wizard', `${schema.engine} configured: ${JSON.stringify(j.stored)}`);
        closeWizard();
        toast(`${schema.title} configured`, TOAST.short);
      } catch (e) {
        status.textContent = `could not reach the edit server — ${String(e.message || e)}`;
        save.disabled = false;
      }
    }
    save.addEventListener('click', submit);
    wizEl.addEventListener('keydown', (e) => {
      if (isImeKey(e)) return;
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
    });
  }

  overlays.register({
    isOpen: () => !!wizEl,
    close: closeWizard,
    keydown: (e) => e.key === 'Escape' && (closeWizard(), true),
  });
  return {
    openWizard,
  };
}
