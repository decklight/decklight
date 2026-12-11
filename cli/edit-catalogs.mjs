// Copyright 2026 Gilles Philippart
// SPDX-License-Identifier: Apache-2.0

import { existsSync } from 'node:fs';
import { SESSION_HEADER, readRunToken } from './session.mjs';
import { EDIT_ROUTES, routeKey } from '../shared/edit-routes.mjs';
import { BRIDGE_ADDR, CONFIGURED, PREREQUISITE, UNREACHABLE, configureEngine, forgetCredentials, provenance, validateSchema } from './wizard.mjs';

export function createCatalogs(srv) {
  const { session } = srv;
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
  return {
    configurableEngines,
    wizardSchemaRoute,
    wizardConfigureRoute,
    wizardForgetRoute,
  };
}

/** The engine wizard (ENGINES#WIZARD), on the route table. */
export function registerWizardRoutes(routes, { wizardSchemaRoute, wizardConfigureRoute, wizardForgetRoute }) {
  routes.set(routeKey(EDIT_ROUTES.getWizard), wizardSchemaRoute);
  routes.set(routeKey(EDIT_ROUTES.postWizard), wizardConfigureRoute);
  routes.set(routeKey(EDIT_ROUTES.postWizardForget), wizardForgetRoute);
}
